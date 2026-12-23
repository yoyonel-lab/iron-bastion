// @ts-check

export const STUDIO_PROTOCOL_VERSION = 1;
export const STUDIO_DEFAULT_HOST = '127.0.0.1';
export const STUDIO_DEFAULT_PORT = 4174;
export const STUDIO_CACHE_REL_DIR = '.cache/studio';
export const STUDIO_DEFAULT_FILM_HEIGHT_MM = 24;

export const STUDIO_ROLE = Object.freeze({
  BLENDER: 'blender',
  GAME: 'game',
  BRIDGE: 'bridge',
  CLI: 'cli',
});

export const STUDIO_MSG_TYPE = Object.freeze({
  HELLO: 'hello',
  ACK: 'ack',
  PING: 'ping',
  PONG: 'pong',
  ERROR: 'error',
  CAMERA_SYNC: 'camera.sync',
  CAMERA_REQUEST: 'camera.request',
  STATE_SNAPSHOT: 'state.snapshot',
  MESH_RELOAD: 'mesh.reload',
  LEVEL_PATCH: 'level.patch',
  BIOME_PATCH: 'biome.patch',
  CINEMATIC_SCRUB: 'cinematic.scrub',
  FX_PATCH: 'fx.patch',
  FX_TRIGGER: 'fx.trigger',
  UI_PATCH: 'ui.patch',
  VIEWPORT_CAPTURE: 'viewport.capture',
});

const VALID_ROLES = new Set(/** @type {string[]} */ (Object.values(STUDIO_ROLE)));
const VALID_TYPES = new Set(/** @type {string[]} */ (Object.values(STUDIO_MSG_TYPE)));
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

/** @param {unknown} v @returns {v is number} */
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** @param {unknown} v @returns {v is [number, number, number]} */
export function isVec3Tuple(v) {
  return Array.isArray(v) && v.length === 3 && isFiniteNum(v[0]) && isFiniteNum(v[1]) && isFiniteNum(v[2]);
}

/** Converts Blender Z-up (+Y forward, +X right) coords to Three.js Y-up (-Z forward, +X right). */
export function blenderPosToThree(pos) {
  return [pos[0], pos[2], -pos[1]];
}

/** Converts Three.js Y-up (-Z forward, +X right) coords to Blender Z-up (+Y forward, +X right). */
export function threePosToBlender(pos) {
  return [pos[0], -pos[2], pos[1]];
}

/** Converts camera focal length (mm) to vertical FOV in degrees. */
export function focalMmToFovDeg(focalMm, filmHeightMm = STUDIO_DEFAULT_FILM_HEIGHT_MM) {
  const f = Math.max(1, isFiniteNum(focalMm) ? focalMm : 24);
  const h = Math.max(1, isFiniteNum(filmHeightMm) ? filmHeightMm : STUDIO_DEFAULT_FILM_HEIGHT_MM);
  return 2 * Math.atan(h / (2 * f)) * RAD_TO_DEG;
}

/** Converts vertical FOV (degrees) to camera focal length in mm. */
export function fovDegToFocalMm(fovDeg, filmHeightMm = STUDIO_DEFAULT_FILM_HEIGHT_MM) {
  const clamped = Math.max(5, Math.min(165, isFiniteNum(fovDeg) ? fovDeg : 60));
  const h = Math.max(1, isFiniteNum(filmHeightMm) ? filmHeightMm : STUDIO_DEFAULT_FILM_HEIGHT_MM);
  return h / (2 * Math.tan((clamped * DEG_TO_RAD) / 2));
}

/** Builds a protocol-compliant Studio WebSocket message envelope. */
export function createStudioMessage(type, role, payload = {}, id = null) {
  const msg = {
    v: STUDIO_PROTOCOL_VERSION,
    type,
    role,
    ts: Date.now(),
    payload: payload && typeof payload === 'object' ? payload : {},
  };
  if (id) msg.id = String(id);
  return msg;
}

/** Validates an incoming Studio envelope. Returns `{ ok, value, error }`. */
export function validateStudioMessage(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, value: null, error: 'envelope_not_object' };
  const msg = /** @type {Record<string, unknown>} */ (raw);
  if (msg.v !== STUDIO_PROTOCOL_VERSION) return { ok: false, value: null, error: 'unsupported_version' };
  if (typeof msg.type !== 'string' || !VALID_TYPES.has(msg.type)) {
    return { ok: false, value: null, error: 'unknown_type' };
  }
  if (typeof msg.role !== 'string' || !VALID_ROLES.has(msg.role)) {
    return { ok: false, value: null, error: 'unknown_role' };
  }
  if (msg.payload != null && typeof msg.payload !== 'object') {
    return { ok: false, value: null, error: 'invalid_payload' };
  }
  return { ok: true, value: msg, error: null };
}

/** Validates and normalizes a `camera.sync` payload (always in Three.js Y-up coordinates on the wire). */
export function normalizeCameraSyncPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const p = /** @type {Record<string, unknown>} */ (payload);
  if (!isVec3Tuple(p.pos) || !isVec3Tuple(p.target)) return null;
  const space = p.space === 'blender' ? 'blender' : 'three';
  const pos = space === 'blender' ? blenderPosToThree(p.pos) : [p.pos[0], p.pos[1], p.pos[2]];
  const target = space === 'blender' ? blenderPosToThree(p.target) : [p.target[0], p.target[1], p.target[2]];
  const focalMm = isFiniteNum(p.focalMm)
    ? Math.max(8, Math.min(250, p.focalMm))
    : isFiniteNum(p.fovDeg)
      ? fovDegToFocalMm(p.fovDeg)
      : 24;
  const fovDeg = isFiniteNum(p.fovDeg) ? Math.max(5, Math.min(165, p.fovDeg)) : focalMmToFovDeg(focalMm);
  const rollRad = isFiniteNum(p.rollRad) ? p.rollRad : 0;
  return {
    pos,
    target,
    focalMm,
    fovDeg,
    rollRad,
    space: 'three',
    source: p.source === STUDIO_ROLE.BLENDER ? STUDIO_ROLE.BLENDER : STUDIO_ROLE.GAME,
  };
}

/** Resolves the dev-only Studio WebSocket URL from query params + current location. */
export function resolveStudioBridgeUrl(urlParams, loc = null) {
  const host = urlParams?.get?.('studioHost') || loc?.hostname || STUDIO_DEFAULT_HOST;
  const rawPort = Number.parseInt(urlParams?.get?.('studioPort') || '', 10);
  const port = Number.isFinite(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : STUDIO_DEFAULT_PORT;
  const proto = loc?.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${host}:${port}`;
}
