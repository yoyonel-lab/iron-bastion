// @ts-check
import { isLocalOrLanHost } from './debugGate.js';

export const STUDIO_PROTOCOL_VERSION = 1;
export const STUDIO_DEFAULT_HOST = '127.0.0.1';
export const STUDIO_DEFAULT_PORT = 4174;
export const STUDIO_CACHE_REL_DIR = '.cache/studio';
export const STUDIO_DEFAULT_FILM_HEIGHT_MM = 24;
export const STUDIO_DEFAULT_SENSOR_WIDTH_MM = 36;
export const STUDIO_LEVEL_PATCH_MAX_BYTES = 512 * 1024;
export const STUDIO_LEVEL_PATCH_HEAVY_BYTES = 64 * 1024;
export const STUDIO_LEVEL_PATCH_HEAVY_MAX_PER_SEC = 6;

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
  MATERIAL_PATCH: 'material.patch',
  LEVEL_PATCH: 'level.patch',
  BIOME_PATCH: 'biome.patch',
  CINEMATIC_SCRUB: 'cinematic.scrub',
  FX_PATCH: 'fx.patch',
  FX_RESET: 'fx.reset',
  FX_TRIGGER: 'fx.trigger',
  FX_TIMESCALE: 'fx.timeScale',
  FX_FXAA_SPLIT: 'fx.fxaaSplit',
  UI_PATCH: 'ui.patch',
  VIEWPORT_CAPTURE: 'viewport.capture',
  OPEN_ENTITY: 'studio.open_entity',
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

const ent = (category, sector, meshPrefix, maxTris, extra = {}) =>
  Object.freeze({
    category,
    sector,
    meshPrefix,
    maxTris,
    uv2Required: extra.uv2Required ?? true,
    ...(extra.uv2Meshes ? { uv2Meshes: Object.freeze(extra.uv2Meshes) } : {}),
    uv2Exempt: Object.freeze(extra.uv2Exempt ?? []),
    requiredEmpties: Object.freeze(extra.requiredEmpties ?? []),
    requiredAttrs: Object.freeze(extra.requiredAttrs ?? ['aAoUv']),
    ...(extra.enemyKind ? { enemyKind: extra.enemyKind } : {}),
    ...(extra.bossKey ? { bossKey: extra.bossKey } : {}),
    ...(extra.sceneryListKey ? { sceneryListKey: extra.sceneryListKey } : {}),
    ...(extra.sceneryKind ? { sceneryKind: extra.sceneryKind } : {}),
    ...(extra.sceneryProp ? { sceneryProp: extra.sceneryProp } : {}),
    ...(extra.ringPool ? { ringPool: true } : {}),
    ...(extra.namedOnly ? { namedOnly: true } : {}),
    ...(extra.wildlifeSceneName ? { wildlifeSceneName: extra.wildlifeSceneName } : {}),
  });

const ENEMY_ATTRS = ['aPartId', 'aAoUv'];

export const STUDIO_ENTITY_SPECS = Object.freeze({
  arwing_mk4: ent('ships', 0, 'arwing_', 14000, {
    uv2Exempt: [
      'arwing_hdrCyanMat',
      'arwing_pilotVisor',
      'arwing_glassMat',
      'arwing_rudder_L',
      'arwing_rudder_R',
      'arwing_aileron_L',
      'arwing_aileron_R',
    ],
    requiredEmpties: ['anchor_muzzleCenter', 'rcs_BOOST_L'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  xfoil: ent('enemies', 1, 'xfoil_', 800, {
    enemyKind: 'xfoil',
    uv2Exempt: ['xfoil_m01', 'xfoil_m02'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  frigate: ent('enemies', 1, 'frigate_', 1000, {
    enemyKind: 'frigate',
    uv2Exempt: ['frigate_m02'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  skimmer: ent('enemies', 1, 'skimmer_', 600, {
    enemyKind: 'skimmer',
    uv2Exempt: ['skimmer_m01'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  crawler: ent('enemies', 2, 'crawler_', 700, {
    enemyKind: 'crawler',
    uv2Exempt: ['crawler_m02'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  interceptor: ent('enemies', 2, 'interceptor_', 600, {
    enemyKind: 'interceptor',
    uv2Exempt: ['interceptor_m01', 'interceptor_m02'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  gunship: ent('enemies', 2, 'gunship_', 1200, {
    enemyKind: 'gunship',
    uv2Exempt: ['gunship_m02', 'gunship_m03', 'gunship_m04'],
    requiredEmpties: ['pivot_anim'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  wasp: ent('enemies', 3, 'wasp_', 1800, {
    enemyKind: 'wasp',
    uv2Exempt: ['wasp_m01', 'wasp_m03', 'wasp_m07'],
    requiredEmpties: ['pivot_anim'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  piranha: ent('enemies', 3, 'piranha_', 1400, {
    enemyKind: 'piranha',
    uv2Exempt: ['piranha_m04'],
    requiredEmpties: ['pivot_anim'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  cayman: ent('enemies', 3, 'cayman_', 2800, {
    enemyKind: 'cayman',
    uv2Exempt: ['cayman_m00', 'cayman_m07'],
    requiredEmpties: ['pivot_anim'],
    requiredAttrs: ENEMY_ATTRS,
  }),
  iron_bastion: ent('bosses', 1, 'iron_bastion_', 12000, {
    bossKey: 'boss',
    uv2Meshes: ['iron_bastion_m00', 'iron_bastion_m02', 'iron_bastion_m03'],
    requiredEmpties: ['wp_core', 'wp_shieldGen_0'],
  }),
  canyon_goliath: ent('bosses', 2, 'canyon_goliath_', 18000, {
    bossKey: 'canyonBoss',
    uv2Meshes: [
      'canyon_goliath_m00',
      'canyon_goliath_m01',
      'canyon_goliath_m02',
      'canyon_goliath_m03',
      'canyon_goliath_m40',
    ],
    requiredEmpties: ['wp_core', 'wp_shieldGen_0'],
  }),
  mecha_boa: ent('bosses', 3, 'mecha_boa_', 15000, {
    bossKey: 'boaBoss',
    uv2Meshes: [
      'mecha_boa_m00',
      'mecha_boa_m01',
      'mecha_boa_m02',
      'mecha_boa_m08',
      'mecha_boa_m14',
      'mecha_boa_m47',
      'mecha_boa_m48',
      'mecha_boa_m49',
    ],
    requiredEmpties: ['wp_head', 'wp_shieldGen_0'],
  }),
  oilrig: ent('scenery', 1, 'oilrig_', 5000, {
    sceneryListKey: 'sceneryList',
    sceneryKind: 'oilrig',
    uv2Exempt: ['oilrig_m01', 'oilrig_m02'],
    requiredEmpties: ['anchor_deckY', 'anchor_legSpan'],
  }),
  radar_bastion: ent('scenery', 1, 'bastion_', 2500, {
    sceneryListKey: 'sceneryList',
    sceneryKind: 'bastion',
    namedOnly: true,
    uv2Exempt: ['bastion_dish'],
  }),
  sea_stack: ent('scenery', 1, 'seastack_', 1800, {
    sceneryListKey: 'sceneryList',
    sceneryKind: 'seastack',
    uv2Exempt: ['seastack_m01'],
  }),
  gring: ent('scenery', 1, 'gring_', 4500, {
    ringPool: true,
    uv2Required: false,
    requiredAttrs: [],
  }),
  canyon_cliff: ent('scenery', 2, 'canyon_cliff_', 2200, {
    sceneryListKey: 'canyonSceneryList',
    sceneryKind: 'canyoncliff',
    uv2Exempt: ['canyon_cliff_m01'],
  }),
  canyon_butte: ent('scenery', 2, 'canyon_butte_', 1800, {
    sceneryListKey: 'canyonSceneryList',
    sceneryKind: 'butte',
    uv2Exempt: ['canyon_butte_m01'],
  }),
  canyon_bridge: ent('scenery', 2, 'canyon_bridge_', 1800, {
    sceneryListKey: 'canyonSceneryList',
    sceneryKind: 'bridge',
    uv2Exempt: ['canyon_bridge_m03', 'canyon_bridge_m04'],
    requiredEmpties: ['anchor_deckY'],
  }),
  canyon_boulder: ent('scenery', 2, 'canyon_boulder_', 1200, {
    sceneryListKey: 'canyonSceneryList',
    sceneryKind: 'boulder',
    uv2Exempt: ['canyon_boulder_m01'],
  }),
  jungle_bank: ent('scenery', 3, 'jungle_bank_', 3200, {
    sceneryListKey: 'jungleSceneryList',
    sceneryKind: 'junglebank',
  }),
  jungle_islet: ent('scenery', 3, 'jungle_islet_', 2800, {
    sceneryListKey: 'jungleSceneryList',
    sceneryKind: 'islet',
    uv2Exempt: ['jungle_islet_m06'],
  }),
  jungle_carbet: ent('scenery', 3, 'jungle_carbet_', 2800, {
    sceneryListKey: 'jungleSceneryList',
    sceneryKind: 'carbet',
    uv2Exempt: ['jungle_carbet_m06', 'jungle_carbet_m07'],
  }),
  jungle_raft: ent('scenery', 3, 'jungle_raft_', 1200, {
    sceneryListKey: 'jungleSceneryList',
    sceneryKind: 'raft',
    uv2Exempt: ['jungle_raft_m03'],
  }),
  jungle_snags: ent('scenery', 3, 'jungle_snags_', 1200, {
    sceneryListKey: 'jungleSceneryList',
    sceneryKind: 'snag',
    uv2Exempt: ['jungle_snags_m01'],
  }),
  jungle_treehouse: ent('scenery', 3, 'jungle_treehouse_', 3600, {
    sceneryListKey: 'jungleSceneryList',
    sceneryKind: 'treehouse',
    uv2Required: false,
    requiredAttrs: [],
  }),
  jungle_lily: ent('scenery', 3, 'jungle_lily_', 1600, {
    sceneryListKey: 'jungleSceneryList',
    sceneryKind: 'lily',
    uv2Required: false,
    requiredAttrs: [],
  }),
  jungle_arch: ent('scenery', 3, 'jungle_arch_', 2400, {
    sceneryListKey: 'jungleSceneryList',
    sceneryKind: 'junglearch',
    uv2Exempt: ['jungle_arch_m04', 'jungle_arch_m05'],
    requiredEmpties: ['anchor_deckY'],
  }),
  waterfall: ent('scenery', 3, 'waterfall_', 4200, {
    sceneryListKey: 'jungleSceneryList',
    sceneryKind: 'waterfall',
    uv2Exempt: ['waterfall_m00', 'waterfall_m05', 'waterfall_m06', 'waterfall_m07'],
    requiredEmpties: ['anchor_plateauY'],
  }),
  boss_backdrop: ent('scenery', 3, 'boss_backdrop_', 12000, {
    sceneryListKey: 'jungleSceneryList',
    sceneryProp: 'bossBackdrop',
    uv2Required: false,
    requiredAttrs: [],
  }),
  jungle_wildlife: ent('scenery', 3, 'jungle_wildlife_', 600, {
    wildlifeSceneName: 's3-jungle-wildlife',
    uv2Required: false,
    requiredAttrs: [],
  }),
});

/** Ordered frozen list of all 32 registered Studio entity IDs. */
export const STUDIO_ENTITY_IDS = Object.freeze(Object.keys(STUDIO_ENTITY_SPECS));

const CUSTOM_PROP_ID_RE = /^(?:[a-z0-9_]{1,64}|custom:[a-z0-9_]{1,48})$/;
const SAFE_BLEND_REL_RE = /^assets-src\/blender\/[a-z0-9_]+\/[a-z0-9_]+\.blend$/;

/** @param {unknown} entityId @returns {entityId is keyof typeof STUDIO_ENTITY_SPECS} */
export function isAllowedStudioEntityId(entityId) {
  return typeof entityId === 'string' && Object.hasOwn(STUDIO_ENTITY_SPECS, entityId);
}

/**
 * Resolves the canonical relative `.blend` path for any allowlisted Studio entity
 * (32 built-in entities or explicitly registered custom props from `custom_props.json`).
 * Returns `null` for unknown IDs or any unsafe/traversal path.
 *
 * @param {unknown} entityId
 * @param {Array<{ id?: string, blend?: string, blendRelPath?: string }> | null} [customProps]
 * @returns {string | null}
 */
export function resolveStudioEntityBlendRelPath(entityId, customProps = null) {
  if (typeof entityId !== 'string' || !CUSTOM_PROP_ID_RE.test(entityId)) return null;
  if (isAllowedStudioEntityId(entityId)) {
    const spec = STUDIO_ENTITY_SPECS[entityId];
    return `assets-src/blender/${spec.category}/${entityId}.blend`;
  }
  if (!Array.isArray(customProps)) return null;
  const hit = customProps.find((p) => p && p.id === entityId);
  if (!hit) return null;
  const slug = entityId.startsWith('custom:') ? entityId.slice('custom:'.length) : entityId;
  const rawRel =
    typeof hit.blend === 'string' && hit.blend.length > 0
      ? hit.blend
      : typeof hit.blendRelPath === 'string' && hit.blendRelPath.length > 0
        ? hit.blendRelPath
        : `assets-src/blender/custom/${slug}.blend`;
  return SAFE_BLEND_REL_RE.test(rawRel) ? rawRel : null;
}

/**
 * Validates a `studio.open_entity` WebSocket or HTTP payload against the strict allowlist.
 * @param {unknown} raw
 * @param {Array<{ id?: string, blend?: string, blendRelPath?: string }> | null} [customProps]
 * @returns {{ ok: boolean, value: { entityId: string, force: boolean, blendRelPath: string } | null, error: string | null }}
 */
export function validateOpenEntityPayload(raw, customProps = null) {
  if (!raw || typeof raw !== 'object') return { ok: false, value: null, error: 'open_entity_not_object' };
  const p = /** @type {Record<string, unknown>} */ (raw);
  const blendRelPath = resolveStudioEntityBlendRelPath(p.entityId, customProps);
  if (!blendRelPath) return { ok: false, value: null, error: 'open_entity_unknown_entity' };
  return {
    ok: true,
    value: { entityId: /** @type {string} */ (p.entityId), force: Boolean(p.force), blendRelPath },
    error: null,
  };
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

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const MAT_NAME_RE = /^[a-zA-Z0-9_.-]{1,64}$/;
const LIVERY_KEY_RE = /^[A-Z0-9_]{2,32}$/;

const VALID_FINISHES = new Set(['MATTE', 'SATIN', 'METALLIC']);
/** @type {Array<[string, number, number]>} */
const MAT_NUM_RANGES = [
  ['roughness', 0, 1],
  ['metalness', 0, 1],
  ['emissiveIntensity', 0, 8],
  ['bumpScale', 0, 4],
];

function parseMatIdentityFields(p, out) {
  if (p.matName !== undefined && p.matName !== '') {
    if (typeof p.matName !== 'string' || !MAT_NAME_RE.test(p.matName)) return 'material_patch_invalid_mat';
    out.matName = p.matName;
  }
  if (p.reset === true) out.reset = true;
  if (p.livery !== undefined && p.livery !== '') {
    if (typeof p.livery !== 'string' || !LIVERY_KEY_RE.test(p.livery)) return 'material_patch_invalid_livery';
    out.livery = p.livery;
  }
  if (p.finish !== undefined && p.finish !== '') {
    if (!VALID_FINISHES.has(/** @type {string} */ (p.finish))) return 'material_patch_invalid_finish';
    out.finish = p.finish;
  }
  return null;
}

function parseMatPbrFields(p, out) {
  for (const ck of ['baseColor', 'emissiveColor']) {
    if (p[ck] === undefined || p[ck] === '') continue;
    if (typeof p[ck] !== 'string' || !HEX_COLOR_RE.test(p[ck])) return `material_patch_invalid_${ck}`;
    out[ck] = p[ck].toLowerCase();
  }
  for (const [k, lo, hi] of MAT_NUM_RANGES) {
    if (p[k] === undefined) continue;
    if (!isFiniteNum(p[k])) return `material_patch_invalid_${k}`;
    out[k] = Math.max(lo, Math.min(hi, p[k]));
  }
  return null;
}

/**
 * Validates and normalizes a `material.patch` payload for live PBR tweaking & Arwing liveries.
 * @param {unknown} raw
 * @returns {{ ok: boolean, value: Record<string, any> | null, error: string | null }}
 */
export function validateMaterialPatchPayload(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, value: null, error: 'material_patch_not_object' };
  const p = /** @type {Record<string, unknown>} */ (raw);
  if (!isAllowedStudioEntityId(p.entityId)) {
    return { ok: false, value: null, error: 'material_patch_unknown_entity' };
  }
  /** @type {Record<string, any>} */
  const out = { entityId: p.entityId };
  const err = parseMatIdentityFields(p, out) || parseMatPbrFields(p, out);
  if (err) return { ok: false, value: null, error: err };
  const keyCount = Object.keys(out).length;
  if (keyCount <= 1 || (keyCount === 2 && out.matName)) {
    return { ok: false, value: null, error: 'material_patch_empty' };
  }
  return { ok: true, value: out, error: null };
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
