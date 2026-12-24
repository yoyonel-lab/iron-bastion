// @ts-check
import { isLocalOrLanHost } from './debugGate.js';

export const STUDIO_PROTOCOL_VERSION = 1;
export const STUDIO_DEFAULT_HOST = '127.0.0.1';
export const STUDIO_DEFAULT_PORT = 4174;
export const STUDIO_CACHE_REL_DIR = '.cache/studio';
export const STUDIO_DEFAULT_FILM_HEIGHT_MM = 24;
export const STUDIO_DEFAULT_SENSOR_WIDTH_MM = 36;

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
  return [pos[0] || 0, pos[2] || 0, -pos[1] || 0];
}

/** Converts Three.js Y-up (-Z forward, +X right) coords to Blender Z-up (+Y forward, +X right). */
export function threePosToBlender(pos) {
  return [pos[0] || 0, -pos[2] || 0, pos[1] || 0];
}

/**
 * Computes effective vertical sensor height (mm) matching Blender's `sensor_fit` rules
 * (`AUTO`, `HORIZONTAL`, `VERTICAL`) for a given render aspect ratio (`width / height`).
 */
export function effectiveVerticalSensorMm(
  sensorFit = 'VERTICAL',
  sensorWidthMm = STUDIO_DEFAULT_SENSOR_WIDTH_MM,
  sensorHeightMm = STUDIO_DEFAULT_FILM_HEIGHT_MM,
  aspect = 16 / 9
) {
  const sw = Math.max(1, isFiniteNum(sensorWidthMm) ? sensorWidthMm : STUDIO_DEFAULT_SENSOR_WIDTH_MM);
  const sh = Math.max(1, isFiniteNum(sensorHeightMm) ? sensorHeightMm : STUDIO_DEFAULT_FILM_HEIGHT_MM);
  const asp = Math.max(0.1, isFiniteNum(aspect) ? aspect : 16 / 9);
  if (sensorFit === 'VERTICAL') return sh;
  if (sensorFit === 'HORIZONTAL') return sw / asp;
  return asp >= 1 ? sw / asp : sw;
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

/** @param {[number, number, number]} forwardThree */
function computeReferenceBasis(forwardThree) {
  const fx = forwardThree[0];
  const fy = forwardThree[1];
  const fz = forwardThree[2];
  const fLen = Math.hypot(fx, fy, fz);
  if (fLen <= 1e-6) return null;
  const nx = fx / fLen;
  const ny = fy / fLen;
  const nz = fz / fLen;
  // R0 = normalize(F x (0, 1, 0)) = normalize((-nz, 0, nx))
  const rLen = Math.hypot(nz, nx);
  if (rLen <= 1e-5) return null;
  const rx = -nz / rLen;
  const rz = nx / rLen;
  // U0 = R0 x F
  const ux = -rz * ny;
  const uy = rz * nx - rx * nz;
  const uz = rx * ny;
  return { r0: [rx, 0, rz], u0: [ux, uy, uz] };
}

/**
 * Computes camera roll (radians, right-handed around local +Z = -forward) in Three.js Y-up space
 * from a forward direction vector and the camera's world up vector.
 */
export function computeCameraRollRad(forwardThree, upThree) {
  const basis = computeReferenceBasis(forwardThree);
  if (!basis) return 0;
  const uLen = Math.hypot(upThree[0], upThree[1], upThree[2]);
  if (uLen <= 1e-6) return 0;
  const ux = upThree[0] / uLen;
  const uy = upThree[1] / uLen;
  const uz = upThree[2] / uLen;
  const { r0, u0 } = basis;
  const dotU0 = ux * u0[0] + uy * u0[1] + uz * u0[2];
  const dotR0 = ux * r0[0] + uy * r0[1] + uz * r0[2];
  return Math.atan2(-dotR0, dotU0);
}

/**
 * Computes the unit world up vector in Three.js Y-up space corresponding to a forward vector and `rollRad`.
 * @returns {[number, number, number]}
 */
export function computeCameraUpFromRoll(forwardThree, rollRad = 0) {
  const r = isFiniteNum(rollRad) ? rollRad : 0;
  if (Math.abs(r) <= 1e-6) return [0, 1, 0];
  const basis = computeReferenceBasis(forwardThree);
  if (!basis) return [0, 1, 0];
  const c = Math.cos(r);
  const s = Math.sin(r);
  const { r0, u0 } = basis;
  return [u0[0] * c - r0[0] * s, u0[1] * c - r0[1] * s, u0[2] * c - r0[2] * s];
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

/** @param {Record<string, unknown>} p */
function resolveOptics(p) {
  if (isFiniteNum(p.fovDeg)) {
    const fovDeg = Math.max(5, Math.min(165, p.fovDeg));
    return { fovDeg, focalMm: fovDegToFocalMm(fovDeg) };
  }
  const focalMm = isFiniteNum(p.focalMm) ? Math.max(8, Math.min(250, p.focalMm)) : 24;
  return { fovDeg: focalMmToFovDeg(focalMm), focalMm };
}

/**
 * Validates and normalizes a `camera.sync` payload (always in Three.js Y-up coordinates on the wire).
 * `fovDeg` is the canonical vertical FOV truth when supplied; `focalMm` is derived on 24 mm vertical film if absent.
 */
export function normalizeCameraSyncPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const p = /** @type {Record<string, unknown>} */ (payload);
  if (!isVec3Tuple(p.pos) || !isVec3Tuple(p.target)) return null;
  const isBl = p.space === 'blender';
  const pos = isBl ? blenderPosToThree(p.pos) : [p.pos[0], p.pos[1], p.pos[2]];
  const target = isBl ? blenderPosToThree(p.target) : [p.target[0], p.target[1], p.target[2]];
  const { fovDeg, focalMm } = resolveOptics(p);
  let rollRad = isFiniteNum(p.rollRad) ? p.rollRad : 0;
  if (!isFiniteNum(p.rollRad) && isVec3Tuple(p.up)) {
    const upThree = isBl ? blenderPosToThree(p.up) : p.up;
    rollRad = computeCameraRollRad([target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]], upThree);
  }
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

export const STUDIO_ENTITY_SPECS = Object.freeze({
  arwing_mk4: Object.freeze({
    category: 'ships',
    meshPrefix: 'arwing_',
    uv2Exempt: Object.freeze(['arwing_hdrCyanMat']),
    requiredEmpties: Object.freeze(['anchor_muzzleCenter', 'rcs_BOOST_L']),
    requiredAttrs: Object.freeze(['aPartId', 'aAoUv']),
  }),
  radar_bastion: Object.freeze({
    category: 'scenery',
    sceneryKind: 'bastion',
    meshPrefix: 'bastion_',
    uv2Exempt: Object.freeze(['bastion_dish']),
    requiredEmpties: Object.freeze([]),
    requiredAttrs: Object.freeze(['aAoUv']),
  }),
});

/** @param {unknown} entityId @returns {entityId is keyof typeof STUDIO_ENTITY_SPECS} */
export function isAllowedStudioEntityId(entityId) {
  return typeof entityId === 'string' && Object.hasOwn(STUDIO_ENTITY_SPECS, entityId);
}

/**
 * Validates that a `mesh.reload` URL strictly targets the connected local Studio Bridge's
 * `/live/<entityId>.glb` endpoint (same host+port, HTTP(S) only, allowlisted entityId).
 * Prevents SSRF / untrusted remote GLB loading from the live bridge.
 *
 * @param {unknown} rawUrl
 * @param {string} bridgeWsUrl
 * @param {unknown} entityId
 * @returns {boolean}
 */
export function validateStudioMeshReloadUrl(rawUrl, bridgeWsUrl, entityId) {
  if (!isAllowedStudioEntityId(entityId) || typeof rawUrl !== 'string') return false;
  try {
    const assetUrl = new URL(rawUrl);
    const bridgeUrl = new URL(bridgeWsUrl);
    if (assetUrl.protocol !== 'http:' && assetUrl.protocol !== 'https:') return false;
    if (assetUrl.host !== bridgeUrl.host) return false;
    return assetUrl.pathname === `/live/${entityId}.glb`;
  } catch {
    return false;
  }
}

/** Resolves optional per-session Studio auth token from URL query params (`?studioToken=...`). */
export function resolveStudioBridgeToken(urlParams) {
  const raw = urlParams?.get?.('studioToken');
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Resolves the dev-only Studio WebSocket URL from query params + current location (local/LAN hosts only). */
export function resolveStudioBridgeUrl(urlParams, loc = null) {
  const paramHost = urlParams?.get?.('studioHost')?.trim() || '';
  const locHost = loc?.hostname?.trim() || '';
  const host =
    (paramHost && isLocalOrLanHost(paramHost) ? paramHost : '') ||
    (locHost && isLocalOrLanHost(locHost) ? locHost : '') ||
    STUDIO_DEFAULT_HOST;
  const rawPort = Number.parseInt(urlParams?.get?.('studioPort') || '', 10);
  const port = Number.isFinite(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : STUDIO_DEFAULT_PORT;
  const proto = loc?.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${host}:${port}`;
}
