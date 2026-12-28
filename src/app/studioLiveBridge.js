// @ts-check
import { shouldExposeDebugApi } from '../core/debugGate.js';
import { FSM_DURATIONS, GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import {
  STUDIO_MSG_TYPE,
  STUDIO_ROLE,
  computeCameraRollRad,
  computeCameraUpFromRoll,
  createStudioMessage,
  fovDegToFocalMm,
  isAllowedStudioEntityId,
  normalizeCameraSyncPayload,
  resolveStudioBridgeToken,
  resolveStudioBridgeUrl,
  validateMaterialPatchPayload,
  validateStudioMeshReloadUrl,
  validateStudioMessage,
} from '../core/studioContracts.js';
import { validateLevelDefinition, validateLevelPatchPayload } from '../core/levelSchema.js';
import { hotRebuildV2RailRuntime } from '../gameplay/studioV2RailHotRebuild.js';
import { applyBiomePatchToRegistry, validateBiomePatchPayload } from '../core/studioBiomePatch.js';
import { resetBiomeRegistry } from '../core/biomeRegistry.js';
import {
  validateFxFxaaSplitPayload,
  validateFxPatchPayload,
  validateFxResetPayload,
  validateFxTimeScalePayload,
  validateFxTriggerPayload,
} from '../core/studioVfxPatch.js';
import { createStudioFxSandbox } from './studioFxSandbox.js';
import { validateUiPatchPayload } from '../core/uiSchema.js';
import { validateCinematicScrubPayload } from '../core/cinematicSchema.js';

const RECONNECT_MIN_MS = 800;
const RECONNECT_MAX_MS = 5000;
const ROLL_EPS = 1e-4;

/**
 * Extracts world up vector `[ux, uy, uz]` from a Three.js camera quaternion (`q * (0,1,0)`).
 * @param {any} camera
 * @returns {[number, number, number] | null}
 */
function extractCameraWorldUp(camera) {
  const q = camera?.quaternion;
  if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y) || !Number.isFinite(q.z) || !Number.isFinite(q.w)) {
    return null;
  }
  return [2 * (q.x * q.y - q.w * q.z), 1 - 2 * (q.x * q.x + q.z * q.z), 2 * (q.y * q.z + q.w * q.x)];
}

/** Extracts a Three.js camera pose + target + true roll suitable for `camera.sync`. */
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
  const worldUp = extractCameraWorldUp(camera);
  const rollRad = worldUp
    ? computeCameraRollRad([tx - p.x, ty - p.y, tz - p.z], worldUp)
    : Number.isFinite(camera.rotation?.z)
      ? camera.rotation.z
      : 0;
  return {
    pos: [p.x, p.y, p.z],
    target: [tx, ty, tz],
    fovDeg,
    focalMm: fovDegToFocalMm(fovDeg),
    rollRad,
    space: 'three',
    source: STUDIO_ROLE.GAME,
  };
}

/**
 * Installs a reversible `orbitControls.update` guard so dutch-angle roll (`rollRad != 0`)
 * is preserved across paused render frames until the user manually orbits or the bridge disposes.
 * @param {any} oc
 * @param {any} cam
 */
function ensureRollGuard(oc, cam) {
  if (!oc || typeof oc.update !== 'function' || oc._ibStudioOrigUpdate) return;
  const origUpdate = oc.update.bind(oc);
  const onStart = () => {
    oc._ibStudioRollLocked = false;
    cam?.up?.set?.(0, 1, 0);
  };
  oc._ibStudioOrigUpdate = origUpdate;
  oc._ibStudioOnStart = onStart;
  oc._ibStudioRollLocked = false;
  oc.addEventListener?.('start', onStart);
  oc.update = (...args) => (oc._ibStudioRollLocked ? false : origUpdate(...args));
}

/** @param {any} oc @param {any} cam */
function restoreRollGuard(oc, cam) {
  if (!oc?._ibStudioOrigUpdate) return;
  oc.removeEventListener?.('start', oc._ibStudioOnStart);
  oc.update = oc._ibStudioOrigUpdate;
  delete oc._ibStudioOrigUpdate;
  delete oc._ibStudioOnStart;
  delete oc._ibStudioRollLocked;
  cam?.up?.set?.(0, 1, 0);
}

/**
 * Applies a normalized `camera.sync` pose onto the live Three.js camera + orbit target,
 * preserving full vertical `fovDeg` and `rollRad`. Returns `{ applied, enteredPhoto }`.
 */
export function applyCameraSyncToGame(api, pose) {
  const cam = api?.camera;
  if (!cam?.position || !pose) return { applied: false, enteredPhoto: false };
  const fsmState = api.getFsmState?.() ?? api.state?.fsm?.current ?? null;
  let enteredPhoto = false;
  if (
    fsmState &&
    getStateCaps(fsmState).cameraMode !== 'PHOTO_ORBIT' &&
    typeof api.togglePhotoMode === 'function'
  ) {
    enteredPhoto = Boolean(api.togglePhotoMode());
  }
  cam.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
  const oc = api.orbitControls;
  if (oc?.target?.set) {
    oc.target.set(pose.target[0], pose.target[1], pose.target[2]);
  }
  const hasRoll = Math.abs(pose.rollRad || 0) > ROLL_EPS;
  if (oc) ensureRollGuard(oc, cam);
  if (oc && typeof oc.update === 'function') {
    oc._ibStudioRollLocked = false;
    const prevDamp = oc.enableDamping;
    oc.enableDamping = false;
    oc.update();
    oc.enableDamping = prevDamp;
  }
  const up = computeCameraUpFromRoll(
    [pose.target[0] - pose.pos[0], pose.target[1] - pose.pos[1], pose.target[2] - pose.pos[2]],
    pose.rollRad || 0
  );
  cam.up?.set?.(up[0], up[1], up[2]);
  if (typeof cam.lookAt === 'function') cam.lookAt(pose.target[0], pose.target[1], pose.target[2]);
  if (oc) oc._ibStudioRollLocked = hasRoll;
  if (Number.isFinite(pose.fovDeg) && Math.abs((cam.fov || 60) - pose.fovDeg) > 1e-3) {
    cam.fov = pose.fovDeg;
    cam.updateProjectionMatrix?.();
  }
  api.getLoopRef?.()?.requestPausedRender?.();
  return { applied: true, enteredPhoto };
}

function snapshotOrigPbr(mat) {
  if (!mat.userData) mat.userData = {};
  if (mat.userData._ibOrigPbr) return mat.userData._ibOrigPbr;
  mat.userData._ibOrigPbr = {
    color: mat.color?.isColor ? mat.color.getHex() : null,
    emissive: mat.emissive?.isColor ? mat.emissive.getHex() : null,
    roughness: mat.roughness,
    metalness: mat.metalness,
    emissiveIntensity: mat.emissiveIntensity,
    normalScaleX: mat.normalScale?.x ?? null,
    normalScaleY: mat.normalScale?.y ?? null,
    bumpScale: mat.bumpScale,
  };
  return mat.userData._ibOrigPbr;
}

function restoreOrigPbr(mat, o) {
  if (o.color !== null) mat.color?.setHex?.(o.color);
  if (o.emissive !== null) mat.emissive?.setHex?.(o.emissive);
  for (const k of ['roughness', 'metalness', 'emissiveIntensity', 'bumpScale']) {
    if (o[k] !== undefined) mat[k] = o[k];
  }
  if (o.normalScaleX !== null) mat.normalScale?.set?.(o.normalScaleX, o.normalScaleY);
}

function applyPbrFields(mat, p) {
  if (p.baseColor) mat.color?.set?.(p.baseColor);
  if (p.emissiveColor) mat.emissive?.set?.(p.emissiveColor);
  for (const k of ['roughness', 'metalness', 'emissiveIntensity']) {
    if (p[k] !== undefined && k in mat) mat[k] = p[k];
  }
  if (p.emissiveIntensity > 0 && mat.emissive?.isColor && mat.emissive.getHex() === 0 && mat.color?.isColor) {
    mat.emissive.copy(mat.color);
  }
  if (p.bumpScale !== undefined) {
    mat.normalScale?.set?.(p.bumpScale, p.bumpScale);
    if ('bumpScale' in mat) mat.bumpScale = p.bumpScale;
  }
}

function patchSingleMaterial(mat, p) {
  if (!mat) return false;
  const orig = snapshotOrigPbr(mat);
  if (p.reset) restoreOrigPbr(mat, orig);
  else applyPbrFields(mat, p);
  return true;
}

function pushMatchedMeshMaterials(seen, mesh, matchTarget, matName, cleanFilter) {
  const mList = Array.isArray(mesh?.material) ? mesh.material : [mesh?.material];
  for (const m of mList) {
    if (m && (matchTarget || m.name === matName || m.name === cleanFilter)) seen.add(m);
  }
}

function collectMatchedMaterials(targetMap, matName) {
  const seen = new Set();
  const cleanFilter = matName ? matName.replace(/^mat_/, '').replace(/\.\d{3}$/, '') : '';
  for (const [tName, meshes] of targetMap.entries()) {
    const matchTarget = !cleanFilter || tName === cleanFilter || `mat_${tName}` === matName;
    for (const mesh of meshes) pushMatchedMeshMaterials(seen, mesh, matchTarget, matName, cleanFilter);
  }
  return Array.from(seen);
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
  const authToken = resolveStudioBridgeToken(urlParams);
  const syncStaticMatrices = () => api?.markStaticSubtreeDirty?.();
  /** @type {Map<string, number>} */
  const meshReloadGen = new Map();
  const stats = {
    url,
    connected: false,
    reconnects: 0,
    rxCount: 0,
    txCount: 0,
    lastRttMs: null,
    lastMsgType: null,
    lastLevelApplyMs: null,
    lastLevelPatchApplyMs: null,
    lastLevelTeleportApplyMs: null,
    lastCinematicScrub: null,
  };

  let ws = null;
  let closed = false;
  let retryMs = RECONNECT_MIN_MS;
  let retryTimer = null;
  let autoEnteredPhoto = false;
  let fxStageEntered = false;
  let cineStageEntered = false;
  let cineScrubReceived = false;
  let cineResetGen = 0;
  let lastCinePreset = null;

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
      fsmState: api?.getFsmState?.() ?? api?.fsm?.getState?.() ?? null,
      camera: extractGameCameraPayload(api?.camera, api?.orbitControls),
    });

  const bumpReloadGen = (entityId) => {
    const gen = (meshReloadGen.get(entityId) || 0) + 1;
    meshReloadGen.set(entityId, gen);
    return gen;
  };

  const handleMeshReload = (msg) => {
    const payload = msg.payload || {};
    const entityId = String(payload.entityId || '');
    if (payload.rollback && !payload.url && isAllowedStudioEntityId(entityId)) {
      if (msg.role !== STUDIO_ROLE.BLENDER) {
        send(STUDIO_MSG_TYPE.ERROR, { code: 'mesh_reload_untrusted', entityId }, msg.id);
        return true;
      }
      bumpReloadGen(entityId);
      import('../entities/meshOverrideLoader.js')
        .then(({ collectEntityMeshTargets, restoreProceduralEntity }) => {
          const resRollback = restoreProceduralEntity(collectEntityMeshTargets(api, entityId));
          syncStaticMatrices();
          api?.getLoopRef?.()?.requestPausedRender?.();
          send(STUDIO_MSG_TYPE.ACK, { entityId, rollback: true, ...resRollback }, msg.id);
        })
        .catch((err) =>
          send(
            STUDIO_MSG_TYPE.ERROR,
            { code: 'mesh_rollback_failed', entityId, message: err?.message || String(err) },
            msg.id
          )
        );
      return true;
    }
    if (!payload.entityId || !payload.url) return false;
    const glbUrl = String(payload.url);
    if (msg.role !== STUDIO_ROLE.BLENDER || !validateStudioMeshReloadUrl(glbUrl, url, entityId)) {
      send(STUDIO_MSG_TYPE.ERROR, { code: 'mesh_reload_untrusted', entityId }, msg.id);
      return true;
    }
    const gen = bumpReloadGen(entityId);
    const rev = payload.rev ?? gen;
    const parsedUrl = new URL(glbUrl);
    if (authToken && !parsedUrl.searchParams.has('token')) parsedUrl.searchParams.set('token', authToken);
    import('../entities/meshOverrideLoader.js')
      .then(async ({ collectEntityMeshTargets, loadAndApplyGlbOverride }) => {
        const targets = collectEntityMeshTargets(api, entityId);
        const result = await loadAndApplyGlbOverride(parsedUrl.toString(), targets, {
          shouldApply: () => meshReloadGen.get(entityId) === gen,
        });
        if (!result.stale) {
          syncStaticMatrices();
          api?.getLoopRef?.()?.requestPausedRender?.();
        }
        send(STUDIO_MSG_TYPE.ACK, { entityId, rev, ...result }, msg.id);
      })
      .catch((err) =>
        send(
          STUDIO_MSG_TYPE.ERROR,
          { code: 'mesh_reload_failed', entityId, rev, message: err?.message || String(err) },
          msg.id
        )
      );
    return true;
  };

  const hotRebuildV2Rail = (lid, opts = undefined) => {
    if (typeof api?.hotRebuildV2Rail === 'function') return api.hotRebuildV2Rail(lid, opts);
    if (!api?.state || api.state.level !== lid) return false;
    const hadV2 = Boolean(api.state.v2Rail);
    const active = hotRebuildV2RailRuntime(api.state, api.kin, api.getLevel?.(lid), opts);
    api.syncLiveV2Scene?.(lid, hadV2);
    return active;
  };

  const teleportToS = (targetS) => {
    if (!Number.isFinite(targetS)) return;
    if (typeof api?.teleportToS === 'function') return void api.teleportToS(targetS);
    const st = api?.state;
    const lvlDef = st ? api?.getLevel?.(st.level) : null;
    const spline = st?.v2Rail?.spline ?? lvlDef?.compiledCorridorSpline;
    if (st && (st.v2Rail || (lvlDef?.schemaVersion === 2 && spline))) {
      const s = Math.max(0, Math.min(spline.totalLength, targetS));
      st.worldScrollZ = st.prevWorldScrollZ = s;
      hotRebuildV2Rail(st.level, { resetProgress: true });
      return;
    }
    api?.teleportToZ?.(-targetS);
  };

  const applyLevelReplace = (p, msg) => {
    const t0 = performance.now();
    const reg = api?.registerLevel?.(p.level, validateLevelDefinition);
    if (reg && !reg.ok) {
      send(STUDIO_MSG_TYPE.ERROR, { code: 'level_register_failed', errors: reg.errors }, msg.id);
      return true;
    }
    const lid = p.level.id;
    api?.hydrateSector?.(lid);
    api?.rebuildSectorScenery?.(lid);
    if (api?.state?.level !== lid) api?.enterSector?.(lid);
    else hotRebuildV2Rail(lid);
    syncStaticMatrices();
    api?.getLoopRef?.()?.requestPausedRender?.();
    const applyMs = +(performance.now() - t0).toFixed(2);
    stats.lastLevelApplyMs = applyMs;
    stats.lastLevelPatchApplyMs = applyMs;
    send(
      STUDIO_MSG_TYPE.ACK,
      {
        action: 'replace',
        levelId: lid,
        schemaVersion: p.level.schemaVersion ?? 1,
        props: p.level.scenery.props.length,
        waves: p.level.waves.length,
        curves: p.level.bezierCurves.length,
        segments: p.level.segments?.length ?? 0,
        applyMs,
      },
      msg.id
    );
    return true;
  };

  const handleMaterialPatch = (msg) => {
    const trusted = msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI;
    const checked = trusted
      ? validateMaterialPatchPayload(msg.payload)
      : { ok: false, value: null, error: 'material_patch_untrusted' };
    if (!checked.ok || !checked.value) {
      send(STUDIO_MSG_TYPE.ERROR, { code: checked.error || 'material_patch_rejected' }, msg.id);
      return true;
    }
    const p = checked.value;
    if (p.entityId === 'arwing_mk4' && (p.livery || p.finish)) {
      const livPayload = {
        ...(p.livery ? { shipLivery: p.livery } : {}),
        ...(p.finish ? { shipFinish: p.finish } : {}),
      };
      api?.arwing?.applyLivery?.(livPayload);
      api?.getLoopRef?.()?.requestPausedRender?.();
      send(
        STUDIO_MSG_TYPE.ACK,
        { action: 'material.patch', entityId: p.entityId, livery: p.livery ?? null, finish: p.finish ?? null },
        msg.id
      );
      return true;
    }
    import('../entities/meshOverrideLoader.js')
      .then(({ collectEntityMeshTargets }) => {
        const targets = collectEntityMeshTargets(api, p.entityId);
        const mats = collectMatchedMaterials(targets, p.matName);
        let updated = 0;
        for (const m of mats) {
          if (patchSingleMaterial(m, p)) updated += 1;
        }
        api?.getLoopRef?.()?.requestPausedRender?.();
        send(
          STUDIO_MSG_TYPE.ACK,
          { action: 'material.patch', entityId: p.entityId, matName: p.matName ?? null, updated },
          msg.id
        );
      })
      .catch((err) =>
        send(
          STUDIO_MSG_TYPE.ERROR,
          { code: 'material_patch_failed', entityId: p.entityId, message: err?.message || String(err) },
          msg.id
        )
      );
    return true;
  };

  const applyLevelTeleport = (p, msg) => {
    const t0 = performance.now();
    if (p.levelId && api?.state?.level !== p.levelId) api?.enterSector?.(p.levelId);
    if (Number.isFinite(p.s)) teleportToS(p.s);
    else if (api?.state?.v2Rail) teleportToS(Math.max(0, -p.z));
    else api?.teleportToZ?.(p.z);
    api?.getLoopRef?.()?.requestPausedRender?.();
    const applyMs = +(performance.now() - t0).toFixed(2);
    stats.lastLevelApplyMs = applyMs;
    stats.lastLevelTeleportApplyMs = applyMs;
    send(
      STUDIO_MSG_TYPE.ACK,
      {
        action: 'teleport',
        levelId: api?.state?.level ?? p.levelId,
        ...(Number.isFinite(p.s) ? { s: p.s } : {}),
        z: p.z,
        applyMs,
      },
      msg.id
    );
    return true;
  };

  const applyLevelPartialPatch = (p, msg) => {
    const t0 = performance.now();
    const res = api?.patchLevel?.(p.levelId, p, validateLevelDefinition);
    if (res && !res.ok) {
      send(STUDIO_MSG_TYPE.ERROR, { code: 'level_patch_failed', errors: res.errors }, msg.id);
      return true;
    }
    if (p.props) api?.rebuildSectorScenery?.(p.levelId);
    const hasTeleportS = Number.isFinite(p.teleportS);
    const hasTeleportZ = Number.isFinite(p.teleportZ);
    if ((hasTeleportS || hasTeleportZ) && api?.state?.level !== p.levelId) api?.enterSector?.(p.levelId);
    if (hasTeleportS) teleportToS(p.teleportS);
    else {
      if (p.corridorSpline || p.segments || p.bossArena || p.props) hotRebuildV2Rail(p.levelId);
      if (hasTeleportZ) {
        if (api?.state?.v2Rail) teleportToS(Math.max(0, -p.teleportZ));
        else api?.teleportToZ?.(p.teleportZ);
      }
    }
    syncStaticMatrices();
    api?.getLoopRef?.()?.requestPausedRender?.();
    const applyMs = +(performance.now() - t0).toFixed(2);
    stats.lastLevelApplyMs = applyMs;
    stats.lastLevelPatchApplyMs = applyMs;
    send(
      STUDIO_MSG_TYPE.ACK,
      {
        action: 'patch',
        levelId: p.levelId,
        schemaVersion: res?.level?.schemaVersion ?? 1,
        applyMs,
      },
      msg.id
    );
    return true;
  };

  const handleLevelPatch = (msg) => {
    const trusted = msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI;
    const checked = trusted
      ? validateLevelPatchPayload(msg.payload)
      : { ok: false, value: null, error: 'level_patch_untrusted' };
    if (!checked.ok || !checked.value) {
      send(STUDIO_MSG_TYPE.ERROR, { code: checked.error || 'level_patch_rejected' }, msg.id);
      return true;
    }
    const p = checked.value;
    if (p.action === 'teleport') return applyLevelTeleport(p, msg);
    if (p.action === 'replace') return applyLevelReplace(p, msg);
    return applyLevelPartialPatch(p, msg);
  };

  const applyBiomeDisplayOpts = (display) => {
    if (!display || !api?.settings) return;
    if (display.cloudMode !== undefined) {
      api.settings.cloudMode = display.cloudMode;
      api.volumetricClouds?.syncSettings?.(api.settings);
    }
    if (display.shadowStrength !== undefined) api.settings.staticShadowStrength = display.shadowStrength;
    if (display.shadowMode !== undefined) {
      api.settings.staticShadows = display.shadowMode > 0;
      api.staticShadows?.syncSettings?.(api.settings);
      api.setShadowDebug?.(display.shadowMode === 2);
    } else if (display.shadowStrength !== undefined) {
      api.staticShadows?.syncSettings?.(api.settings);
    }
  };

  const applyBiomeMode = (p) => {
    if (p.syncSector && api?.state?.level !== p.syncSector) {
      api?.enterSector?.(p.syncSector);
      api?.stepDeterministicFrame?.(2, true, false);
    }
    if (p.mode === 'reset') {
      resetBiomeRegistry();
      api?.setActiveBiomeOverride?.(null);
      api?.refreshActiveBiome?.({ reBakePmrem: true, swellHeight: 1.0, swellFoam: 1.0 });
      return;
    }
    if (p.mode === 'replace') {
      api?.setActiveBiomeOverride?.(p.biomeKey);
      api?.applyLiveBiomeSpec?.(p.biomeSpec, { reBakePmrem: true });
      return;
    }
    if (p.mode === 'patch') {
      api?.setActiveBiomeOverride?.(p.biomeKey);
      const updated = applyBiomePatchToRegistry(p.biomeKey, p.patch);
      api?.refreshActiveBiome?.({
        reBakePmrem: p.reBakePmrem,
        spec: updated,
        swellHeight: p.patch?.water?.swellHeight,
        swellFoam: p.patch?.water?.swellFoam,
      });
    }
  };

  const handleBiomePatch = (msg) => {
    const trusted = msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI;
    if (!trusted) {
      send(STUDIO_MSG_TYPE.ERROR, { code: 'biome_patch_untrusted' }, msg.id);
      return true;
    }
    const t0 = performance.now();
    const checked = validateBiomePatchPayload(msg.payload);
    if (!checked.ok || !checked.value) {
      send(STUDIO_MSG_TYPE.ERROR, { code: checked.error || 'biome_patch_rejected' }, msg.id);
      return true;
    }
    const p = checked.value;
    applyBiomeMode(p);
    applyBiomeDisplayOpts(p.display);
    syncStaticMatrices();
    api?.getLoopRef?.()?.requestPausedRender?.();
    send(
      STUDIO_MSG_TYPE.ACK,
      { action: 'biome.patch', biomeKey: p.biomeKey, mode: p.mode, applyMs: +(performance.now() - t0).toFixed(2) },
      msg.id
    );
    return true;
  };

  const dispatchControlMessage = (msg) => {
    if (msg.type === STUDIO_MSG_TYPE.PING) {
      send(STUDIO_MSG_TYPE.PONG, { seq: msg.payload?.seq ?? 0, sentAt: msg.payload?.sentAt ?? msg.ts }, msg.id);
      return true;
    }
    if (msg.type === STUDIO_MSG_TYPE.PONG && Number.isFinite(msg.payload?.sentAt)) {
      stats.lastRttMs = Math.max(0, Date.now() - Number(msg.payload.sentAt));
      return true;
    }
    if (msg.type === STUDIO_MSG_TYPE.CAMERA_REQUEST) {
      pushCamera();
      return true;
    }
    if (msg.type === STUDIO_MSG_TYPE.CAMERA_SYNC && msg.role !== STUDIO_ROLE.GAME) {
      const pose = normalizeCameraSyncPayload(msg.payload);
      if (pose && applyCameraSyncToGame(api, pose).enteredPhoto) autoEnteredPhoto = true;
      return true;
    }
    return false;
  };

  const fxSandbox = createStudioFxSandbox(api);

  const FX_ROUTES = {
    [STUDIO_MSG_TYPE.FX_PATCH]: [validateFxPatchPayload, (v) => fxSandbox.applyPatch(v), 'fx_patch_rejected'],
    [STUDIO_MSG_TYPE.FX_RESET]: [
      validateFxResetPayload,
      (v) => fxSandbox.applyReset(v.scope),
      'fx_reset_rejected',
    ],
    [STUDIO_MSG_TYPE.FX_TRIGGER]: [
      validateFxTriggerPayload,
      (v) => fxSandbox.triggerEffect(v),
      'fx_trigger_rejected',
    ],
    [STUDIO_MSG_TYPE.FX_TIMESCALE]: [
      validateFxTimeScalePayload,
      (v) => fxSandbox.applyTimeScale(v.timeScale),
      'fx_timescale_rejected',
    ],
    [STUDIO_MSG_TYPE.FX_FXAA_SPLIT]: [
      validateFxFxaaSplitPayload,
      (v) => fxSandbox.applyFxaaSplit(v),
      'fx_fxaa_rejected',
    ],
  };

  const handleFxMessage = (msg) => {
    const route = FX_ROUTES[msg.type];
    if (!route) return false;
    if (msg.role !== STUDIO_ROLE.BLENDER && msg.role !== STUDIO_ROLE.CLI) {
      send(STUDIO_MSG_TYPE.ERROR, { code: 'fx_untrusted' }, msg.id);
      return true;
    }
    const [validate, apply, fallbackErr] = route;
    const checked = validate(msg.payload);
    if (!checked.ok) {
      send(STUDIO_MSG_TYPE.ERROR, { code: checked.error || fallbackErr }, msg.id);
      return true;
    }
    send(STUDIO_MSG_TYPE.ACK, { action: msg.type, ...apply(checked.value) }, msg.id);
    return true;
  };

  const handleUiMessage = (msg) => {
    if (msg.type !== STUDIO_MSG_TYPE.UI_PATCH) return false;
    const checked = validateUiPatchPayload(msg.payload);
    if (!checked.ok) {
      send(STUDIO_MSG_TYPE.ERROR, { code: checked.error || 'ui_patch_rejected' }, msg.id);
      return true;
    }
    onPatch?.({ ...msg, payload: checked.value });
    send(STUDIO_MSG_TYPE.ACK, { action: STUDIO_MSG_TYPE.UI_PATCH, scope: checked.value.scope }, msg.id);
    return true;
  };

  const resolveCinePresetAndTick = (fsmState, sector, t) => {
    const isBoss =
      fsmState === GAME_STATE.BOSS_APPROACH ||
      fsmState === GAME_STATE.BOSS_REVEAL ||
      fsmState === GAME_STATE.BOSS_COMBAT ||
      fsmState === GAME_STATE.BOSS_DEFEATED;
    const presetId = isBoss ? `s${sector}_boss_entry` : sector === 3 ? 's3_waterfall' : `s${sector}_corridor`;
    const approachDur = FSM_DURATIONS[GAME_STATE.BOSS_APPROACH];
    const revealEnd = approachDur + FSM_DURATIONS[GAME_STATE.BOSS_REVEAL];
    const offsetSec =
      fsmState === GAME_STATE.BOSS_REVEAL
        ? approachDur
        : fsmState === GAME_STATE.BOSS_COMBAT || fsmState === GAME_STATE.BOSS_DEFEATED
          ? revealEnd
          : 0;
    return { presetId, tick: Math.max(0, Math.round((offsetSec + t) * 60)) };
  };

  const applyKinPoseForScrub = (pose) => {
    const cam = api?.camera;
    const kin = api?.kin;
    if (!cam?.position || !pose) return;
    cam.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
    const up = computeCameraUpFromRoll(
      [pose.target[0] - pose.pos[0], pose.target[1] - pose.pos[1], pose.target[2] - pose.pos[2]],
      pose.rollRad || 0
    );
    cam.up?.set?.(up[0], up[1], up[2]);
    if (typeof cam.lookAt === 'function') cam.lookAt(pose.target[0], pose.target[1], pose.target[2]);
    if (Number.isFinite(pose.fovDeg)) {
      cam.fov = pose.fovDeg;
      cam.updateProjectionMatrix?.();
    }
    if (kin?.camPos && kin?.camPrevPos) {
      kin.camPos.set(pose.pos[0], pose.pos[1], pose.pos[2]);
      kin.camPrevPos.copy(kin.camPos);
    }
    if (kin?.camQuat && kin?.camPrevQuat && cam.quaternion) {
      kin.camQuat.copy(cam.quaternion);
      kin.camPrevQuat.copy(cam.quaternion);
    }
    if (kin && Number.isFinite(pose.focalMm)) {
      kin.focal = kin.prevFocal = pose.focalMm;
    }
  };

  const applyScrubClockAndPose = (clock, p, t, frame, fsmState, sector) => {
    cineScrubReceived = true;
    dismissFxStudioOverlays();
    if (api?.sessionFsm && api.getSessionState?.() !== 'LIVE_PLAY') {
      api.sessionFsm.dispatch?.('LAUNCH_MISSION');
    }
    const { presetId, tick } = resolveCinePresetAndTick(fsmState, sector, t);
    if (clock && typeof clock.loadPreset === 'function') {
      if (lastCinePreset !== presetId) {
        clock.loadPreset(presetId, { startPaused: true, initialTick: tick });
        lastCinePreset = presetId;
      } else {
        clock.seekToTick?.(tick);
      }
    }
    if (api?.state?.fsm) api.state.fsm.stateTime = t;
    if (p.pose) {
      const pose = normalizeCameraSyncPayload({ ...p.pose, source: STUDIO_ROLE.BLENDER });
      if (pose) applyKinPoseForScrub(pose);
    }
    api?.getLoopRef?.()?.renderCurrentFrame?.();
    api?.getLoopRef?.()?.requestPausedRender?.();
    return { frame, t, presetId, tick };
  };

  const handleCinematicScrub = (msg) => {
    if (msg.role !== STUDIO_ROLE.BLENDER && msg.role !== STUDIO_ROLE.CLI) {
      send(STUDIO_MSG_TYPE.ERROR, { code: 'cinematic_scrub_untrusted' }, msg.id);
      return true;
    }
    const t0 = performance.now();
    const checked = validateCinematicScrubPayload(msg.payload);
    if (!checked.ok || !checked.value) {
      send(STUDIO_MSG_TYPE.ERROR, { code: checked.error || 'cinematic_scrub_rejected' }, msg.id);
      return true;
    }
    const p = checked.value;
    const sector = p.sector ?? api?.state?.level ?? 1;
    const fsmState = p.fsmState ?? api?.getFsmState?.() ?? GAME_STATE.BOSS_REVEAL;
    const seqId = p.sequenceId ?? p.sequence?.id ?? null;
    if (p.action === 'patch') {
      api?.cinematics?.setCinematicOverride?.(p.sequence, true);
      api?.getLoopRef?.()?.requestPausedRender?.();
      send(
        STUDIO_MSG_TYPE.ACK,
        {
          action: 'cinematic.scrub',
          mode: 'patch',
          sequenceId: seqId,
          sector,
          fsmState,
          frame: 0,
          t: 0,
          applyMs: +(performance.now() - t0).toFixed(2),
        },
        msg.id
      );
      return true;
    }
    if (p.action === 'reset') {
      cineResetGen += 1;
      api?.cinematics?.clearAllCinematicOverrides?.();
      lastCinePreset = null;
      api?.getLoopRef?.()?.requestPausedRender?.();
      send(
        STUDIO_MSG_TYPE.ACK,
        {
          action: 'cinematic.scrub',
          mode: 'reset',
          sequenceId: seqId,
          sector,
          fsmState,
          frame: 0,
          t: 0,
          applyMs: +(performance.now() - t0).toFixed(2),
        },
        msg.id
      );
      return true;
    }
    const t = Number.isFinite(p.t) ? p.t : Number.isFinite(p.frame) ? p.frame / p.fps : 0;
    const frame = Number.isFinite(p.frame) ? Math.round(p.frame) : Math.round(t * p.fps);
    const finish = (clock) => {
      const applied = applyScrubClockAndPose(clock, p, t, frame, fsmState, sector);
      const applyMs = +(performance.now() - t0).toFixed(2);
      stats.lastCinematicScrub = {
        mode: p.action,
        sequenceId: seqId,
        sector,
        fsmState,
        frame,
        t,
        tick: applied.tick,
        applyMs,
      };
      send(
        STUDIO_MSG_TYPE.ACK,
        {
          action: 'cinematic.scrub',
          mode: p.action,
          sequenceId: seqId,
          presetId: applied.presetId,
          sector,
          fsmState,
          frame,
          t,
          applyMs,
        },
        msg.id
      );
    };
    const existingClock = api?.debugClock;
    if (existingClock || typeof api?.ensureDebugClock !== 'function') finish(existingClock || null);
    else {
      const gen = cineResetGen;
      Promise.resolve(api.ensureDebugClock())
        .then((clock) => {
          if (closed || gen !== cineResetGen) return;
          finish(clock);
        })
        .catch(() => {
          if (closed || gen !== cineResetGen) return;
          send(STUDIO_MSG_TYPE.ERROR, { code: 'cinematic_clock_unavailable' }, msg.id);
        });
    }
    return true;
  };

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
    if (dispatchControlMessage(msg)) return;
    if (msg.type === STUDIO_MSG_TYPE.MESH_RELOAD && handleMeshReload(msg)) return;
    if (msg.type === STUDIO_MSG_TYPE.MATERIAL_PATCH && handleMaterialPatch(msg)) return;
    if (msg.type === STUDIO_MSG_TYPE.LEVEL_PATCH && handleLevelPatch(msg)) return;
    if (msg.type === STUDIO_MSG_TYPE.BIOME_PATCH && handleBiomePatch(msg)) return;
    if (msg.type === STUDIO_MSG_TYPE.CINEMATIC_SCRUB && handleCinematicScrub(msg)) return;
    if (handleFxMessage(msg)) return;
    if (handleUiMessage(msg)) return;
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

  function dismissFxStudioOverlays() {
    const doc = globalThis.document;
    if (!doc || typeof doc.getElementById !== 'function') return;
    doc.getElementById('splash-screen')?.classList.add('instant', 'hidden');
    doc.getElementById('start-screen')?.classList.remove('active');
    doc.getElementById('hud')?.classList.add('visible');
  }

  function getFsmStateSafe(api) {
    return typeof api?.getFsmState === 'function' ? api.getFsmState() : null;
  }

  function enterFxStudioStage(api) {
    const cur = getFsmStateSafe(api);
    if (cur !== GAME_STATE.PAUSED_PHOTO && cur !== GAME_STATE.CORRIDOR_PLAY) {
      api.startMission?.({ startLevel: 1 });
      dismissFxStudioOverlays();
      api.stepDeterministicFrame?.(90, true, true);
    }
    const enteredPhoto =
      getFsmStateSafe(api) !== GAME_STATE.PAUSED_PHOTO && typeof api.togglePhotoMode === 'function';
    if (enteredPhoto) api.togglePhotoMode();
    api.renderCurrentFrame?.();
    return enteredPhoto;
  }

  function enterCinematicStudioStage(api) {
    dismissFxStudioOverlays();
    const gen = cineResetGen;
    const ready = (clock) => {
      if (closed || gen !== cineResetGen || cineScrubReceived) return;
      if (api?.sessionFsm && api.getSessionState?.() !== 'LIVE_PLAY') {
        api.sessionFsm.dispatch?.('LAUNCH_MISSION');
      }
      if (clock?.loadPreset) {
        clock.loadPreset('s1_boss_entry', { startPaused: true, initialTick: 180 });
        lastCinePreset = 's1_boss_entry';
      } else {
        api?.startBossReveal?.(1);
      }
      api?.renderCurrentFrame?.();
    };
    if (api?.debugClock) ready(api.debugClock);
    else if (typeof api?.ensureDebugClock === 'function') {
      Promise.resolve(api.ensureDebugClock())
        .then(ready)
        .catch((err) => console.warn('[studio] debugClock init failed:', err?.message || err));
    } else ready(null);
  }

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
      const helloPayload = {
        clientVersion: 'phase5',
        capabilities: [
          'camera.sync',
          'state.snapshot',
          'ping',
          'mesh.reload',
          'material.patch',
          'level.patch',
          'biome.patch',
          'cinematic.scrub',
          'fx.patch',
          'fx.reset',
          'fx.trigger',
          'fx.timeScale',
          'fx.fxaaSplit',
          'ui.patch',
        ],
      };
      if (authToken) helloPayload.token = authToken;
      send(STUDIO_MSG_TYPE.HELLO, helloPayload);
      if (urlParams?.get?.('fxStudio') === '1' && !fxStageEntered) {
        fxStageEntered = true;
        if (enterFxStudioStage(api)) autoEnteredPhoto = true;
      }
      if (urlParams?.get?.('cinematicStudio') === '1' && !cineStageEntered) {
        cineStageEntered = true;
        enterCinematicStudioStage(api);
      }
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
    sendUiPatch: (scope, data = {}) => send(STUDIO_MSG_TYPE.UI_PATCH, { scope, ...data }),
    pushCamera,
    pushSnapshot,
    ping: (seq = 1) => send(STUDIO_MSG_TYPE.PING, { seq, sentAt: Date.now() }),
    getStats: () => ({ ...stats }),
    getFxState: () => fxSandbox.getState(),
    hotRebuildV2Rail,
    teleportToS,
    handleMessage,
    dispose() {
      closed = true;
      cineResetGen += 1;
      fxSandbox.dispose();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      restoreRollGuard(api?.orbitControls, api?.camera);
      if (autoEnteredPhoto) {
        autoEnteredPhoto = false;
        if (getFsmStateSafe(api) === GAME_STATE.PAUSED_PHOTO && typeof api.togglePhotoMode === 'function') {
          api.togglePhotoMode();
        }
      }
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
