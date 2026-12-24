// @ts-check
import * as THREE from 'three';
import { SUN_DIR, clamp, smoothstep } from '../core/math.js';
import { getAmazonRiverBounds } from '../core/waterSurface.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';
import { buildTriangleBvh, TRI_FLAG_SOLID, TRI_FLAG_EMISSIVE } from '../core/triangleBvh.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../core/worldSpecs.js';
import { wrapCorridorZ } from './giBinary.js';
import { BIOME_LIGHTING_PALETTE, SURFACE_HEX } from './palette.js';

/** Re-exported corridor Z periodic wrapper (`[CORRIDOR_MIN_Z, CORRIDOR_MAX_Z)`). */
export { wrapCorridorZ };

const PORTAL_KINDS = new Set(['oilrig', 'bridge', 'junglearch']);
const HEX_NAME_MAP = new Map(Object.entries(SURFACE_HEX).map(([k, v]) => [v, k]));
const _riverBounds = { center: 0, halfWidth: 15.5 };
const [_va, _vb, _vc, _e1, _e2, _fn] = Array.from({ length: 6 }, () => new THREE.Vector3());
const [_mSlot, _mWorld, _mShift] = Array.from({ length: 3 }, () => new THREE.Matrix4());
const _tmpPos = new THREE.Vector3();

const hexRgb = (hex) => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
const mkBiome = (lvl, name, c, extra) => {
  const p = BIOME_LIGHTING_PALETTE[lvl];
  const s = (i) => [c[i], c[i + 1], c[i + 2]];
  const b = { name, sunDir: [SUN_DIR.x, SUN_DIR.y, SUN_DIR.z], sunColor: hexRgb(p.sun), sunIntensity: 2.4 };
  Object.assign(b, { skyZenith: s(0), skyMid: s(3), skyHorizon: s(6), skyAbyss: s(9), haloTint: s(12) });
  Object.assign(
    b,
    {
      hemiSky: hexRgb(p.hemiSky),
      hemiGround: hexRgb(p.hemiGround),
      waterLit: s(15),
      waterShadow: s(18),
      isJungle: false,
    },
    extra
  );
  return Object.freeze(b);
};
/**
 * Single Source of Truth (SSOT) lighting, sky-dome, water/land floor, and sun parameters per biome (`1 | 2 | 3`)
 * shared between the offline GI BVH baker and runtime verification.
 * @type {Readonly<{ 1: Readonly<Record<string, any>>, 2: Readonly<Record<string, any>>, 3: Readonly<Record<string, any>> }>}
 */
export const BIOME_GI_SSOT = Object.freeze({
  1: mkBiome(
    1,
    'Iron Bastion (Ocean)',
    [
      0.09, 0.29, 0.58, 0.3, 0.54, 0.78, 0.58, 0.66, 0.77, 0.11, 0.24, 0.36, 1.0, 0.74, 0.42, 0.15, 0.38, 0.54,
      0.06, 0.16, 0.24,
    ]
  ),
  2: mkBiome(
    2,
    'Red Canyon (Goliath)',
    [
      0.06, 0.25, 0.57, 0.32, 0.53, 0.79, 0.84, 0.63, 0.46, 0.34, 0.23, 0.14, 1.0, 0.74, 0.42, 0.42, 0.27, 0.15,
      0.16, 0.1, 0.06,
    ]
  ),
  3: mkBiome(
    3,
    'Guiana Amazon (Mecha-Boa)',
    [
      0.03, 0.26, 0.76, 0.11, 0.49, 0.92, 0.44, 0.77, 0.98, 0.07, 0.22, 0.24, 1.0, 0.92, 0.72, 0.09, 0.26, 0.2,
      0.04, 0.11, 0.09,
    ],
    { landLit: [0.22, 0.44, 0.13], landShadow: [0.08, 0.18, 0.06], isJungle: true }
  ),
});

/**
 * Evaluates procedural sky/horizon/abyss radiance along unit ray `(dx, dy, dz)` for a `BIOME_GI_SSOT` entry.
 * Mirrors the procedural sky gradient & Mie sun halo in `environment.js`.
 * @param {number} dx - Ray direction X.
 * @param {number} dy - Ray direction Y.
 * @param {number} dz - Ray direction Z.
 * @param {Readonly<Record<string, any>>} b - Biome GI descriptor from `BIOME_GI_SSOT`.
 * @returns {number[]} Linear RGB radiance `[r, g, b]`.
 */
export function evalSkyRadiance(dx, dy, dz, b) {
  const y = clamp(dy, -0.2, 1.0);
  const posY = Math.max(y, 0.0);
  const [tMid, tZen] = [smoothstep(0.0, 0.26, posY), smoothstep(0.2, 0.85, posY)];
  const sunDot = Math.max(0, dx * b.sunDir[0] + dy * b.sunDir[1] + dz * b.sunDir[2]);
  const mie = Math.pow(sunDot, 12.0) * 0.34 + Math.pow(sunDot, 140.0) * 0.38;
  const tAb = y <= 0.01 ? smoothstep(0.0, -0.25, y) : 0;
  return [0, 1, 2].map((i) => {
    let v = b.skyHorizon[i] + (b.skyMid[i] - b.skyHorizon[i]) * tMid;
    v = Math.min(0.96, v + (b.skyZenith[i] - v) * tZen + b.haloTint[i] * mie);
    return tAb ? v + (b.skyAbyss[i] - v) * tAb : v;
  });
}
/**
 * Evaluates water or Amazon riverbank floor radiance at `(x, z)` under sunlit or shadowed state.
 * @param {number} x - World X coordinate (`m`).
 * @param {number} z - Canonical corridor Z coordinate (`m`).
 * @param {Readonly<Record<string, any>>} biome - Biome GI descriptor from `BIOME_GI_SSOT`.
 * @param {boolean} shadowed - True if sun visibility is occluded at `(x, 0, z)`.
 * @returns {number[]} Linear RGB floor bounce radiance `[r, g, b]`.
 */
export function evalFloorRadiance(x, z, biome, shadowed) {
  const wc = shadowed ? biome.waterShadow : biome.waterLit;
  if (!biome.isJungle) return wc;
  const { center, halfWidth } = getAmazonRiverBounds(z, _riverBounds);
  const t = smoothstep(halfWidth - 1.1, halfWidth + 2.2, Math.abs(x - center));
  const lc = shadowed ? biome.landShadow : biome.landLit;
  return [wc[0] + (lc[0] - wc[0]) * t, wc[1] + (lc[1] - wc[1]) * t, wc[2] + (lc[2] - wc[2]) * t];
}
function classifyMaterial(mat) {
  if (!mat) return null;
  const c = mat.color;
  if (mat.isMeshBasicMaterial && c && (c.r > 1.05 || c.g > 1.05 || c.b > 1.05)) {
    const matTag = `hdr:${c.r.toFixed(1)},${c.g.toFixed(1)},${c.b.toFixed(1)}`;
    return { flags: TRI_FLAG_EMISSIVE, albedo: [0, 0, 0], emissive: [c.r, c.g, c.b], metalness: 0, matTag };
  }
  if (!isOpaqueCasterMaterial({ isMesh: true, geometry: { attributes: { position: true } }, material: mat }))
    return null;
  const [hex, em, emI] = [c ? c.getHex() : 0x808080, mat.emissive, mat.emissiveIntensity ?? 1.0];
  const albedo = c ? [c.r, c.g, c.b] : [0.5, 0.5, 0.5];
  const emissive = em ? [em.r * emI, em.g * emI, em.b * emI] : [0, 0, 0];
  return {
    flags: TRI_FLAG_SOLID,
    albedo,
    emissive,
    metalness: mat.metalness ?? 0,
    vertexColors: Boolean(mat.vertexColors),
    matTag: HEX_NAME_MAP.get(hex) || `0x${hex.toString(16)}`,
  };
}
function internTag(list, map, tag) {
  let id = map.get(tag);
  if (id === undefined) {
    id = list.length;
    list.push(tag);
    map.set(tag, id);
  }
  return id;
}
const addEmissiveTri = (em, a, b, c, area) => {
  em.area += area;
  em.cx += ((a.x + b.x + c.x) / 3) * area;
  em.cy += ((a.y + b.y + c.y) / 3) * area;
  em.cz += ((a.z + b.z + c.z) / 3) * area;
  em.minX = Math.min(em.minX, a.x, b.x, c.x);
  em.minY = Math.min(em.minY, a.y, b.y, c.y);
  em.minZ = Math.min(em.minZ, a.z, b.z, c.z);
  em.maxX = Math.max(em.maxX, a.x, b.x, c.x);
  em.maxY = Math.max(em.maxY, a.y, b.y, c.y);
  em.maxZ = Math.max(em.maxZ, a.z, b.z, c.z);
};
const pushEmitterIfValid = (acc, em, m, kindId, matId) => {
  if (!em || em.area <= 1e-4) return;
  const radius = Math.max(0.35, 0.5 * Math.hypot(em.maxX - em.minX, em.maxY - em.minY, em.maxZ - em.minZ));
  const e = { x: em.cx / em.area, y: em.cy / em.area, z: em.cz / em.area, radius, area: em.area };
  Object.assign(e, {
    r: m.emissive[0],
    g: m.emissive[1],
    b: m.emissive[2],
    kind: acc.kindNames[kindId],
    matTag: acc.matNames[matId],
  });
  acc.emissiveEmitters.push(e);
};
const readIdx = (idx, s) => (idx ? idx.getX(s) : s);
function pushTriAlbedo(acc, m, col, i0, i1, i2) {
  if (!col) {
    acc.albedo.push(m.albedo[0], m.albedo[1], m.albedo[2]);
    return;
  }
  const r = (col.getX(i0) + col.getX(i1) + col.getX(i2)) / 3;
  const g = (col.getY(i0) + col.getY(i1) + col.getY(i2)) / 3;
  const b = (col.getZ(i0) + col.getZ(i1) + col.getZ(i2)) / 3;
  acc.albedo.push(m.albedo[0] * r, m.albedo[1] * g, m.albedo[2] * b);
}
function appendMeshTriangles(acc, geo, mat4, m, kindId, matId) {
  const pos = geo.attributes?.position;
  if (!pos || pos.count < 3) return;
  const idx = geo.index;
  const col = m.vertexColors ? geo.attributes?.color : null;
  const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
  const [o1, o2] = mat4.determinant() < 0 ? [2, 1] : [1, 2];
  const em =
    m.flags & TRI_FLAG_EMISSIVE
      ? {
          area: 0,
          cx: 0,
          cy: 0,
          cz: 0,
          minX: Infinity,
          minY: Infinity,
          minZ: Infinity,
          maxX: -Infinity,
          maxY: -Infinity,
          maxZ: -Infinity,
        }
      : null;
  for (let t = 0; t < triCount; t++) {
    const b = t * 3;
    const [i0, i1, i2] = [readIdx(idx, b), readIdx(idx, b + o1), readIdx(idx, b + o2)];
    _va.fromBufferAttribute(pos, i0).applyMatrix4(mat4);
    _vb.fromBufferAttribute(pos, i1).applyMatrix4(mat4);
    _vc.fromBufferAttribute(pos, i2).applyMatrix4(mat4);
    _fn.crossVectors(_e1.subVectors(_vb, _va), _e2.subVectors(_vc, _va));
    const area2 = _fn.length();
    if (area2 < 1e-8) continue;
    _fn.multiplyScalar(1 / area2);
    acc.v0.push(_va.x, _va.y, _va.z);
    acc.v1.push(_vb.x, _vb.y, _vb.z);
    acc.v2.push(_vc.x, _vc.y, _vc.z);
    acc.norm.push(_fn.x, _fn.y, _fn.z);
    pushTriAlbedo(acc, m, col, i0, i1, i2);
    acc.emissive.push(...m.emissive);
    acc.metalness.push(m.metalness);
    acc.flags.push(m.flags);
    acc.kindId.push(kindId);
    acc.matId.push(matId);
    if (em) addEmissiveTri(em, _va, _vb, _vc, area2 * 0.5);
  }
  pushEmitterIfValid(acc, em, m, kindId, matId);
}
function collectGroupMeshes(root) {
  root.updateMatrixWorld(true);
  const out = [];
  root.traverse((ch) => {
    if (!ch.isMesh || !ch.geometry?.attributes?.position) return;
    const matInfo = classifyMaterial(Array.isArray(ch.material) ? ch.material[0] : ch.material);
    if (matInfo) out.push({ geo: ch.geometry, localMat: ch.matrixWorld.clone(), matInfo });
  });
  return out;
}
function collectHeroSlotParts(mesh) {
  const [p, q, s] = [mesh.position.clone(), mesh.quaternion.clone(), mesh.scale.clone()];
  mesh.position.set(0, 0, 0);
  mesh.quaternion.identity();
  mesh.scale.set(1, 1, 1);
  try {
    return collectGroupMeshes(mesh);
  } finally {
    mesh.position.copy(p);
    mesh.quaternion.copy(q);
    mesh.scale.copy(s);
    mesh.updateMatrixWorld(true);
  }
}
const shouldSkipSlot = (slot, o, cPos) =>
  !slot?.mesh ||
  slot.kind === 'waterfall' ||
  (o.excludeCleared && slot.approachCleared) ||
  (o.visibleOnly && !slot.mesh.visible) ||
  (o.arenaOnly && Math.abs(slot.baseX ?? cPos?.x ?? slot.currPos?.x ?? slot.mesh.position.x) < ARENA_CLEAR_HALF_X);
const portalDesc = (slot, x, z) => {
  const ud = slot.mesh?.userData || {};
  return slot.kind === 'oilrig'
    ? {
        kind: 'oilrig',
        x,
        z,
        halfZ: (ud.legSpanZ || 9.9) + 2.6,
        deckY: ud.deckY || 16.1,
        spanX: ud.legSpanX || 13.86,
      }
    : { kind: slot.kind, x, z, halfZ: ud.deckHalfZ || 3.6, deckY: ud.deckY || 14.5, spanX: ud.pierSpanX || 17.5 };
};
function appendWrappedParts(acc, parts, mat4, zCanon, o, kindId) {
  const shifts = [0];
  if (o.includeGhostWraps) {
    if (zCanon < CORRIDOR_MIN_Z + o.ghostMargin) shifts.push(CORRIDOR_SPAN);
    if (zCanon > CORRIDOR_MAX_Z - o.ghostMargin) shifts.push(-CORRIDOR_SPAN);
  }
  let n = 0;
  for (const dz of shifts) {
    _mShift.makeTranslation(0, 0, dz);
    for (const part of parts) {
      const matId = internTag(acc.matNames, acc.matMap, part.matInfo.matTag);
      const wm = _mWorld.multiplyMatrices(_mShift, mat4).multiply(part.localMat);
      appendMeshTriangles(acc, part.geo, wm, part.matInfo, kindId, matId);
      n++;
    }
  }
  return n;
}
function resolveSlotParts(batch, slot, m, instParts) {
  if (batch.mode === 'heroHorizon') return collectHeroSlotParts(m);
  if (!slot.partMats) return instParts;
  if (slot.partMats.length < instParts.length) {
    console.warn(
      `[giSceneExtractor] partMats length too short (${slot.partMats.length} < ${instParts.length}) on ${slot.kind}`
    );
  }
  return [
    ...instParts.map((p, i) => ({ ...p, localMat: slot.partMats[i] || p.localMat })),
    ...collectHeroSlotParts(m),
  ];
}
function extractBatchSlots(acc, portals, batch, o) {
  const instParts = batch.mode === 'instanced' ? collectGroupMeshes(batch.templateGroup) : null;
  let meshInstances = 0;
  for (const slot of batch.slots || []) {
    const cPos = o.canonicalPosMap?.get(slot) || null;
    if (shouldSkipSlot(slot, o, cPos)) continue;
    const m = slot.mesh;
    const src = cPos || slot.currPos || m.position;
    const zCanon = wrapCorridorZ(src.z - o.zOffset);
    const yRel = o.forceZeroY ? 0 : o.useSlotY ? src.y : src.y - o.floorY;
    const mat4 = _mSlot.compose(_tmpPos.set(src.x, yRel, zCanon), m.quaternion, m.scale).clone();
    const kindId = internTag(acc.kindNames, acc.kindMap, slot.kind || 'scenery');
    if (PORTAL_KINDS.has(slot.kind)) portals.push(portalDesc(slot, src.x, zCanon));
    const parts = resolveSlotParts(batch, slot, m, instParts);
    meshInstances += appendWrappedParts(acc, parts, mat4, zCanon, o, kindId);
  }
  return meshInstances;
}

const ACC_KEYS =
  'v0 v1 v2 norm albedo emissive metalness flags kindId matId kindNames matNames emissiveEmitters'.split(' ');

/**
 * Extracts all opaque shadow-casting triangles and HDR emissive emitters from `sceneryList.shadowBatches`,
 * wraps them periodically along Z with optional ghost margins (`±CORRIDOR_SPAN`), and builds a triangle BVH.
 * @param {any} sceneryList - Sector scenery descriptor containing `shadowBatches`.
 * @param {{
 *   level?: number,
 *   floorY?: number,
 *   ghostMargin?: number,
 *   zOffset?: number,
 *   forceZeroY?: boolean,
 *   useSlotY?: boolean,
 *   arenaOnly?: boolean,
 *   excludeCleared?: boolean,
 *   visibleOnly?: boolean,
 *   canonicalPosMap?: Map<any, { x: number, y: number, z: number }> | null,
 *   includeGhostWraps?: boolean,
 * }} [rawOpts={}] - Extraction & coordinate normalization options.
 * @returns {{
 *   level: number,
 *   biome: Readonly<Record<string, any>>,
 *   bvh: ReturnType<typeof buildTriangleBvh>,
 *   emissiveEmitters: Array<Record<string, any>>,
 *   portals: Array<{ kind: string, x: number, z: number, halfZ: number, deckY: number, spanX: number }>,
 *   stats: Record<string, number>,
 * }} Extracted BVH scene, portals sorted by Z, emitters, and build stats.
 */
export function extractSectorTriangleScene(sceneryList, rawOpts = {}) {
  const t0 = performance.now();
  const o = { level: 1, floorY: 0, ghostMargin: 55, zOffset: 0, forceZeroY: false, useSlotY: false };
  Object.assign(
    o,
    {
      arenaOnly: false,
      excludeCleared: false,
      visibleOnly: false,
      canonicalPosMap: null,
      includeGhostWraps: true,
    },
    rawOpts
  );
  const acc = Object.fromEntries(ACC_KEYS.map((k) => [k, []]));
  Object.assign(acc, { kindMap: new Map(), matMap: new Map() });
  const portals = [];
  let meshInstances = 0;
  for (const batch of sceneryList?.shadowBatches || []) meshInstances += extractBatchSlots(acc, portals, batch, o);
  let [solidTriangles, emissiveTriangles] = [0, 0];
  for (const f of acc.flags) {
    if (f & TRI_FLAG_SOLID) solidTriangles++;
    if (f & TRI_FLAG_EMISSIVE) emissiveTriangles++;
  }
  /**
   * @typedef {import('../core/triangleBvh.js').QueryableTriangleSoup & {
   *   albedo: Float32Array,
   *   emissive: Float32Array,
   *   metalness: Float32Array,
   *   kindId: Uint16Array,
   *   matId: Uint16Array,
   *   kindNames: string[],
   *   matNames: string[]
   * }} GiTriangleSoup
   */
  /** @type {GiTriangleSoup} */
  const tris = {
    v0: new Float32Array(acc.v0),
    v1: new Float32Array(acc.v1),
    v2: new Float32Array(acc.v2),
    norm: new Float32Array(acc.norm),
    albedo: new Float32Array(acc.albedo),
    emissive: new Float32Array(acc.emissive),
    metalness: new Float32Array(acc.metalness),
    count: acc.flags.length,
    flags: new Uint8Array(acc.flags),
    kindId: new Uint16Array(acc.kindId),
    matId: new Uint16Array(acc.matId),
    kindNames: acc.kindNames,
    matNames: acc.matNames,
  };
  const bvh = buildTriangleBvh(tris);
  portals.sort((a, b) => a.z - b.z);
  const stats = {
    totalTriangles: acc.flags.length,
    solidTriangles,
    emissiveTriangles,
    emissiveEmitters: acc.emissiveEmitters.length,
  };
  Object.assign(stats, { meshInstances, bvhNodes: bvh.nodeCount, buildMs: +(performance.now() - t0).toFixed(2) });
  return {
    level: o.level,
    biome: BIOME_GI_SSOT[o.level] || BIOME_GI_SSOT[1],
    bvh,
    emissiveEmitters: acc.emissiveEmitters,
    portals,
    stats,
  };
}
