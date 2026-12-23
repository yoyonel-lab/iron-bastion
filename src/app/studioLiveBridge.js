// @ts-check
import { shouldExposeDebugApi } from '../core/debugGate.js';
import {
  STUDIO_MSG_TYPE,
  STUDIO_ROLE,
  createStudioMessage,
  fovDegToFocalMm,
  normalizeCameraSyncPayload,
  resolveStudioBridgeUrl,
  validateStudioMessage,
} from '../core/studioContracts.js';

const RECONNECT_MIN_MS = 800;
const RECONNECT_MAX_MS = 5000;

/** Extracts a Three.js camera pose + target suitable for `camera.sync`. */
export function extractGameCameraPayload(camera, orbitControls = null) {
  if (!camera?.position) return null;
  const p = camera.position;
  let tx = p.x;
  let ty = p.y;
  let tz = p.z - 20;
  if (orbitControls?.enabled && orbitControls?.target) {
    tx = orbitControls.target.x;
    ty = orbitControls.target.y;
    tz = orbitControls.target.z;
  } else if (typeof camera.getWorldDirection === 'function') {
    const dir = {
      x: 0,
      y: 0,
      z: -1,
      set(x, y, z) {
        this.x = x;
        this.y = y;
        this.z = z;
        return this;
      },
    };
    try {
      camera.getWorldDirection(dir);
      tx = p.x + dir.x * 20;
      ty = p.y + dir.y * 20;
      tz = p.z + dir.z * 20;
    } catch {
      /* fallback forward -Z */
    }
  }
  const fovDeg = Number.isFinite(camera.fov) ? camera.fov : 60;
  return {
    pos: [p.x, p.y, p.z],
    target: [tx, ty, tz],
    fovDeg,
    focalMm: fovDegToFocalMm(fovDeg),
    rollRad: camera.rotation?.z || 0,
    space: 'three',
    source: STUDIO_ROLE.GAME,
  };
}

/** Applies a normalized `camera.sync` pose onto the live Three.js camera + orbit target. */
export function applyCameraSyncToGame(api, pose) {
  const cam = api?.camera;
  if (!cam?.position || !pose) return false;
  const fsmState = api.getFsmState?.() ?? api.state?.fsm?.current ?? null;
  if ((fsmState === 'CORRIDOR_PLAY' || fsmState === 'BOSS_COMBAT') && typeof api.togglePhotoMode === 'function') {
    api.togglePhotoMode();
  }
  cam.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
  const oc = api.orbitControls;
  if (oc?.target?.set) {
    oc.target.set(pose.target[0], pose.target[1], pose.target[2]);
  }
  if (typeof cam.lookAt === 'function') cam.lookAt(pose.target[0], pose.target[1], pose.target[2]);
  if (Number.isFinite(pose.fovDeg) && Math.abs((cam.fov || 60) - pose.fovDeg) > 1e-3) {
    cam.fov = pose.fovDeg;
    cam.updateProjectionMatrix?.();
  }
  if (oc && typeof oc.update === 'function') {
    const prevDamp = oc.enableDamping;
    oc.enableDamping = false;
    oc.update();
    oc.enableDamping = prevDamp;
  }
  api.getLoopRef?.()?.requestPausedRender?.();
  return true;
}

/**
 * Dev-only lazy WebSocket Live-Sync bridge connecting Iron Bastion runtime to `scripts/studio_bridge.mjs`.
 * Never statically imported in production boot; gated by `shouldExposeDebugApi()` + `?studio=1`.
 * @param {{ api?: any, urlParams?: URLSearchParams | null, loc?: any, WebSocketCtor?: any, onPatch?: ((msg: any) => void) | null }} [opts]
 */
export function createStudioLiveBridge({
  api = null,
  urlParams = null,
  loc = globalThis.location,
  WebSocketCtor = globalThis.WebSocket,
  onPatch = null,
} = {}) {
  if (!shouldExposeDebugApi(loc)) return null;
  if (typeof WebSocketCtor !== 'function') return null;

  const url = resolveStudioBridgeUrl(urlParams, loc);
  const stats = {
    url,
    connected: false,
    reconnects: 0,
    rxCount: 0,
    txCount: 0,
    lastRttMs: null,
    lastMsgType: null,
  };

  let ws = null;
  let closed = false;
  let retryMs = RECONNECT_MIN_MS;
  let retryTimer = null;

  const send = (type, payload = {}, id = null) => {
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(createStudioMessage(type, STUDIO_ROLE.GAME, payload, id)));
    stats.txCount += 1;
    return true;
  };

  const pushCamera = () => {
    const pose = extractGameCameraPayload(api?.camera, api?.orbitControls);
    return pose ? send(STUDIO_MSG_TYPE.CAMERA_SYNC, pose) : false;
  };

  const pushSnapshot = () =>
    send(STUDIO_MSG_TYPE.STATE_SNAPSHOT, {
      level: api?.state?.level ?? 1,
      phase: api?.state?.fsm?.activePhase ?? 1,
      fsmState: api?.fsm?.getState?.() ?? null,
      camera: extractGameCameraPayload(api?.camera, api?.orbitControls),
    });

  const handleMessage = (rawText) => {
    let parsed;
    try {
      parsed = JSON.parse(String(rawText));
    } catch {
      return;
    }
    const res = validateStudioMessage(parsed);
    if (!res.ok) return;
    const msg = res.value;
    stats.rxCount += 1;
    stats.lastMsgType = msg.type;
    if (msg.type === STUDIO_MSG_TYPE.PING) {
      send(STUDIO_MSG_TYPE.PONG, { seq: msg.payload?.seq ?? 0, sentAt: msg.payload?.sentAt ?? msg.ts }, msg.id);
      return;
    }
    if (msg.type === STUDIO_MSG_TYPE.PONG && Number.isFinite(msg.payload?.sentAt)) {
      stats.lastRttMs = Math.max(0, Date.now() - Number(msg.payload.sentAt));
      return;
    }
    if (msg.type === STUDIO_MSG_TYPE.CAMERA_REQUEST) {
      pushCamera();
      return;
    }
    if (msg.type === STUDIO_MSG_TYPE.CAMERA_SYNC && msg.role !== STUDIO_ROLE.GAME) {
      const pose = normalizeCameraSyncPayload(msg.payload);
      if (pose) applyCameraSyncToGame(api, pose);
      return;
    }
    onPatch?.(msg);
  };

  const scheduleReconnect = () => {
    if (closed || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      stats.reconnects += 1;
      connect();
    }, retryMs);
    retryMs = Math.min(RECONNECT_MAX_MS, Math.round(retryMs * 1.5));
  };

  const connect = () => {
    if (closed) return;
    try {
      ws = new WebSocketCtor(url);
    } catch {
      scheduleReconnect();
      return;
    }
    ws.onopen = () => {
      stats.connected = true;
      retryMs = RECONNECT_MIN_MS;
      send(STUDIO_MSG_TYPE.HELLO, {
        clientVersion: 'phase0',
        capabilities: ['camera.sync', 'state.snapshot', 'ping'],
      });
      pushSnapshot();
    };
    ws.onmessage = (ev) => handleMessage(ev?.data ?? '');
    ws.onclose = () => {
      stats.connected = false;
      ws = null;
      scheduleReconnect();
    };
    ws.onerror = () => {
      /* onclose triggers reconnect */
    };
  };

  connect();

  return {
    send,
    pushCamera,
    pushSnapshot,
    ping: (seq = 1) => send(STUDIO_MSG_TYPE.PING, { seq, sentAt: Date.now() }),
    getStats: () => ({ ...stats }),
    dispose() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      try {
        ws?.close?.();
      } catch {
        /* ignore */
      }
      ws = null;
      stats.connected = false;
    },
  };
}
