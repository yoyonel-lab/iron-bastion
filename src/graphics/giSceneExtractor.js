import * as THREE from 'three';
import { SUN_DIR, clamp, smoothstep } from '../core/math.js';
import { getAmazonRiverBounds } from '../core/waterSurface.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';
import { buildTriangleBvh, TRI_FLAG_SOLID, TRI_FLAG_EMISSIVE } from '../core/triangleBvh.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';
import { wrapCorridorZ } from './giBinary.js';
import { BIOME_LIGHTING_PALETTE, SURFACE_HEX } from './palette.js';

export { wrapCorridorZ };

const PORTAL_KINDS = new Set(['oilrig', 'bridge', 'junglearch']);

function hexToLinearRgb(hex) {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

/**
 * Single Source of Truth (SSOT) biome lighting parameters synced 1:1 with `src/graphics/environment.js`:
 * - Sun direction (`SUN_DIR`), linear sun color & intensity (`2.4`)
 * - Rayleigh/Mie sky dome palette (`zenith`, `midSky`, `horizon`, `abyss`, `haloTint`)
 * - Hemisphere sky/ground colors & diffuse water/floor bounce colors (incl. S3 river vs jungle banks)
 */
export const BIOME_GI_SSOT = Object.freeze({
  1: Object.freeze({
    name: 'Iron Bastion (Ocean)',
    sunDir: [SUN_DIR.x, SUN_DIR.y, SUN_DIR.z],
    sunColor: hexToLinearRgb(BIOME_LIGHTING_PALETTE[1].sun),
    sunIntensity: 2.4,
    skyZenith: [0.09, 0.29, 0.58],
    skyMid: [0.3, 0.54, 0.78],
    skyHorizon: [0.58, 0.66, 0.77],
    skyAbyss: [0.11, 0.24, 0.36],
    haloTint: [1.0, 0.74, 0.42],
    hemiSky: hexToLinearRgb(BIOME_LIGHTING_PALETTE[1].hemiSky),
    hemiGround: hexToLinearRgb(BIOME_LIGHTING_PALETTE[1].hemiGround),
    waterLit: [0.15, 0.38, 0.54],
    waterShadow: [0.06, 0.16, 0.24],
    isJungle: false,
  }),
  2: Object.freeze({
    name: 'Red Canyon (Goliath)',
    sunDir: [SUN_DIR.x, SUN_DIR.y, SUN_DIR.z],
    sunColor: hexToLinearRgb(BIOME_LIGHTING_PALETTE[2].sun),
    sunIntensity: 2.4,
    skyZenith: [0.06, 0.25, 0.57],
    skyMid: [0.32, 0.53, 0.79],
    skyHorizon: [0.84, 0.63, 0.46],
    skyAbyss: [0.34, 0.23, 0.14],
    haloTint: [1.0, 0.74, 0.42],
    hemiSky: hexToLinearRgb(BIOME_LIGHTING_PALETTE[2].hemiSky),
    hemiGround: hexToLinearRgb(BIOME_LIGHTING_PALETTE[2].hemiGround),
    waterLit: [0.42, 0.27, 0.15],
    waterShadow: [0.16, 0.1, 0.06],
    isJungle: false,
  }),
  3: Object.freeze({
    name: 'Guiana Amazon (Mecha-Boa)',
    sunDir: [SUN_DIR.x, SUN_DIR.y, SUN_DIR.z],
    sunColor: hexToLinearRgb(BIOME_LIGHTING_PALETTE[3].sun),
    sunIntensity: 2.4,
    skyZenith: [0.03, 0.26, 0.76],
    skyMid: [0.11, 0.49, 0.92],
    skyHorizon: [0.44, 0.77, 0.98],
    skyAbyss: [0.07, 0.22, 0.24],
    haloTint: [1.0, 0.92, 0.72],
    hemiSky: hexToLinearRgb(BIOME_LIGHTING_PALETTE[3].hemiSky),
    hemiGround: hexToLinearRgb(BIOME_LIGHTING_PALETTE[3].hemiGround),
    waterLit: [0.09, 0.26, 0.2],
    waterShadow: [0.04, 0.11, 0.09],
    landLit: [0.22, 0.44, 0.13],
    landShadow: [0.08, 0.18, 0.06],
    isJungle: true,
  }),
});

/** Evaluates the procedural sky dome radiance matching `src/graphics/environment.js:203-230`. */
export function evalSkyRadiance(dx, dy, dz, biome) {
  const y = clamp(dy, -0.2, 1.0);
  const posY = Math.max(y, 0.0);
  const tMid = smoothstep(0.0, 0.26, posY);
  const tZen = smoothstep(0.2, 0.85, posY);

  let r = biome.skyHorizon[0] + (biome.skyMid[0] - biome.skyHorizon[0]) * tMid;
  let g = biome.skyHorizon[1] + (biome.skyMid[1] - biome.skyHorizon[1]) * tMid;
  let b = biome.skyHorizon[2] + (biome.skyMid[2] - biome.skyHorizon[2]) * tMid;
  r += (biome.skyZenith[0] - r) * tZen;
  g += (biome.skyZenith[1] - g) * tZen;
  b += (biome.skyZenith[2] - b) * tZen;

  const sunDot = Math.max(0, dx * biome.sunDir[0] + dy * biome.sunDir[1] + dz * biome.sunDir[2]);
  const mie = Math.pow(sunDot, 12.0) * 0.34 + Math.pow(sunDot, 140.0) * 0.38;
  r = Math.min(0.96, r + biome.haloTint[0] * mie);
  g = Math.min(0.96, g + biome.haloTint[1] * mie);
  b = Math.min(0.96, b + biome.haloTint[2] * mie);

  if (y <= 0.01) {
    const tAb = smoothstep(0.0, -0.25, y);
    r += (biome.skyAbyss[0] - r) * tAb;
    g += (biome.skyAbyss[1] - g) * tAb;
    b += (biome.skyAbyss[2] - b) * tAb;
  }
  return [r, g, b];
}

const _riverBounds = { center: 0, halfWidth: 15.5 };

/** Evaluates the diffuse water/river/jungle-bank ground plane radiance at `(x, z)`. */
export function evalFloorRadiance(x, z, biome, shadowed) {
  const wc = shadowed ? biome.waterShadow : biome.waterLit;
  if (!biome.isJungle) return wc;
  const { center: riverCenter, halfWidth: riverHalfW } = getAmazonRiverBounds(z, _riverBounds);
  const landMask = smoothstep(riverHalfW - 1.1, riverHalfW + 2.2, Math.abs(x - riverCenter));
  const lc = shadowed ? biome.landShadow : biome.landLit;
  return [
    wc[0] + (lc[0] - wc[0]) * landMask,
    wc[1] + (lc[1] - wc[1]) * landMask,
    wc[2] + (lc[2] - wc[2]) * landMask,
  ];
}

const HEX_NAME_MAP = new Map(Object.entries(SURFACE_HEX).map(([k, v]) => [v, k]));

function classifyMaterial(mat) {
  if (!mat) return null;
  const isBasic = Boolean(mat.isMeshBasicMaterial);
  const c = mat.color;
  const isHdrEmissive = isBasic && c && (c.r > 1.05 || c.g > 1.05 || c.b > 1.05);
  if (isHdrEmissive) {
    return {
      flags: TRI_FLAG_EMISSIVE,
      albedo: [0, 0, 0],
      emissive: [c.r, c.g, c.b],
      metalness: 0,
      matTag: `hdr:${c.r.toFixed(1)},${c.g.toFixed(1)},${c.b.toFixed(1)}`,
    };
  }
  if (!isOpaqueCasterMaterial({ isMesh: true, geometry: { attributes: { position: true } }, material: mat })) {
    return null;
  }
  const hex = c ? c.getHex() : 0x808080;
  const em = mat.emissive;
  const emI = mat.emissiveIntensity ?? 1.0;
  return {
    flags: TRI_FLAG_SOLID,
    albedo: c ? [c.r, c.g, c.b] : [0.5, 0.5, 0.5],
    emissive: em ? [em.r * emI, em.g * emI, em.b * emI] : [0, 0, 0],
    metalness: mat.metalness ?? 0,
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

const _va = new THREE.Vector3();
const _vb = new THREE.Vector3();
const _vc = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _fn = new THREE.Vector3();
const _mSlot = new THREE.Matrix4();
const _mWorld = new THREE.Matrix4();
const _mShift = new THREE.Matrix4();

function createEmissiveAccum() {
  return {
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
  };
}

function addEmissiveTri(em, va, vb, vc, area) {
  em.area += area;
  em.cx += ((va.x + vb.x + vc.x) / 3) * area;
  em.cy += ((va.y + vb.y + vc.y) / 3) * area;
  em.cz += ((va.z + vb.z + vc.z) / 3) * area;
  em.minX = Math.min(em.minX, va.x, vb.x, vc.x);
  em.minY = Math.min(em.minY, va.y, vb.y, vc.y);
  em.minZ = Math.min(em.minZ, va.z, vb.z, vc.z);
  em.maxX = Math.max(em.maxX, va.x, vb.x, vc.x);
  em.maxY = Math.max(em.maxY, va.y, vb.y, vc.y);
  em.maxZ = Math.max(em.maxZ, va.z, vb.z, vc.z);
}

function pushTriangleRecord(acc, matInfo, kindId, matId) {
  acc.v0.push(_va.x, _va.y, _va.z);
  acc.v1.push(_vb.x, _vb.y, _vb.z);
  acc.v2.push(_vc.x, _vc.y, _vc.z);
  acc.norm.push(_fn.x, _fn.y, _fn.z);
  acc.albedo.push(matInfo.albedo[0], matInfo.albedo[1], matInfo.albedo[2]);
  acc.emissive.push(matInfo.emissive[0], matInfo.emissive[1], matInfo.emissive[2]);
  acc.metalness.push(matInfo.metalness);
  acc.flags.push(matInfo.flags);
  acc.kindId.push(kindId);
  acc.matId.push(matId);
}

function readTriIndex(idx, slot) {
  return idx ? idx.getX(slot) : slot;
}

function finalizeEmissiveEmitter(acc, em, matInfo, kindId, matId) {
  if (!em || em.area <= 1e-4) return;
  const radius = Math.max(0.35, 0.5 * Math.hypot(em.maxX - em.minX, em.maxY - em.minY, em.maxZ - em.minZ));
  acc.emissiveEmitters.push({
    x: em.cx / em.area,
    y: em.cy / em.area,
    z: em.cz / em.area,
    radius,
    area: em.area,
    r: matInfo.emissive[0],
    g: matInfo.emissive[1],
    b: matInfo.emissive[2],
    kind: acc.kindNames[kindId],
    matTag: acc.matNames[matId],
  });
}

function appendMeshTriangles(acc, geo, mat4, matInfo, kindId, matId) {
  const pos = geo.attributes?.position;
  if (!pos || pos.count < 3) return;
  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  const flip = mat4.determinant() < 0;
  const o1 = flip ? 2 : 1;
  const o2 = flip ? 1 : 2;
  const em = matInfo.flags & TRI_FLAG_EMISSIVE ? createEmissiveAccum() : null;

  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    _va.fromBufferAttribute(pos, readTriIndex(idx, base)).applyMatrix4(mat4);
    _vb.fromBufferAttribute(pos, readTriIndex(idx, base + o1)).applyMatrix4(mat4);
    _vc.fromBufferAttribute(pos, readTriIndex(idx, base + o2)).applyMatrix4(mat4);
    _e1.subVectors(_vb, _va);
    _e2.subVectors(_vc, _va);
    _fn.crossVectors(_e1, _e2);
    const area2 = _fn.length();
    if (area2 < 1e-8) continue;
    _fn.multiplyScalar(1 / area2);

    pushTriangleRecord(acc, matInfo, kindId, matId);
    if (em) addEmissiveTri(em, _va, _vb, _vc, area2 * 0.5);
  }
  finalizeEmissiveEmitter(acc, em, matInfo, kindId, matId);
}

function collectGroupMeshes(root) {
  root.updateMatrixWorld(true);
  const out = [];
  root.traverse((child) => {
    if (!child.isMesh || !child.geometry?.attributes?.position) return;
    const mat = Array.isArray(child.material) ? child.material[0] : child.material;
    const matInfo = classifyMaterial(mat);
    if (!matInfo) return;
    out.push({ geo: child.geometry, localMat: child.matrixWorld.clone(), matInfo });
  });
  return out;
}

function computeSlotCanonicalMat(
  slot,
  { floorY = 0, zOffset = 0, forceZeroY = false, canonicalPos = null, useSlotY = false }
) {
  const m = slot.mesh;
  const srcPos = canonicalPos || slot.currPos || m.position;
  const zCanon = wrapCorridorZ(srcPos.z - zOffset);
  const yRel = forceZeroY ? 0 : useSlotY ? srcPos.y : srcPos.y - floorY;
  const x = srcPos.x;
  _mSlot.compose(new THREE.Vector3(x, yRel, zCanon), m.quaternion, m.scale);
  return { mat4: _mSlot.clone(), x, yRel, zCanon };
}

function shouldSkipExtractedSlot(slot, opts, canonicalPos) {
  if (!slot?.mesh || slot.kind === 'waterfall') return true;
  if (opts.excludeCleared && slot.approachCleared) return true;
  if (opts.visibleOnly && !slot.mesh.visible) return true;
  if (opts.arenaOnly) {
    const laneX = Math.abs(slot.baseX ?? canonicalPos?.x ?? slot.currPos?.x ?? slot.mesh.position.x);
    if (laneX < ARENA_CLEAR_HALF_X) return true;
  }
  return false;
}

function ghostShiftsForZ(zCanon, ghostMargin) {
  const shifts = [0];
  if (zCanon < CORRIDOR_MIN_Z + ghostMargin) shifts.push(CORRIDOR_SPAN);
  if (zCanon > CORRIDOR_MAX_Z - ghostMargin) shifts.push(-CORRIDOR_SPAN);
  return shifts;
}

function extractPortalDescriptor(slot, x, zCanon) {
  const ud = slot.mesh?.userData || {};
  if (slot.kind === 'oilrig') {
    return {
      kind: 'oilrig',
      x,
      z: zCanon,
      halfZ: (ud.legSpanZ || 9.9) + 2.6,
      deckY: ud.deckY || 16.1,
      spanX: ud.legSpanX || 13.86,
    };
  }
  return {
    kind: slot.kind,
    x,
    z: zCanon,
    halfZ: ud.deckHalfZ || 3.6,
    deckY: ud.deckY || 14.5,
    spanX: ud.pierSpanX || 17.5,
  };
}

function collectHeroSlotParts(mesh) {
  const savedPos = mesh.position.clone();
  const savedQuat = mesh.quaternion.clone();
  const savedScale = mesh.scale.clone();
  mesh.position.set(0, 0, 0);
  mesh.quaternion.identity();
  mesh.scale.set(1, 1, 1);
  const collected = collectGroupMeshes(mesh);
  mesh.position.copy(savedPos);
  mesh.quaternion.copy(savedQuat);
  mesh.scale.copy(savedScale);
  mesh.updateMatrixWorld(true);
  return collected;
}

function appendSlotWrappedParts(acc, parts, mat4, zCanon, ghostMargin, kindId, includeGhostWraps = true) {
  let count = 0;
  const shifts = includeGhostWraps ? ghostShiftsForZ(zCanon, ghostMargin) : [0];
  for (const dz of shifts) {
    _mShift.makeTranslation(0, 0, dz);
    for (let p = 0; p < parts.length; p++) {
      const part = parts[p];
      const matId = internTag(acc.matNames, acc.matMap, part.matInfo.matTag);
      _mWorld.multiplyMatrices(_mShift, mat4).multiply(part.localMat);
      appendMeshTriangles(acc, part.geo, _mWorld, part.matInfo, kindId, matId);
      count++;
    }
  }
  return count;
}

function countFlaggedTris(flags) {
  let solidTriangles = 0;
  let emissiveTriangles = 0;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] & TRI_FLAG_SOLID) solidTriangles++;
    if (flags[i] & TRI_FLAG_EMISSIVE) emissiveTriangles++;
  }
  return { solidTriangles, emissiveTriangles };
}

function extractBatchSlots(acc, portals, batch, opts) {
  const instParts = batch.mode === 'instanced' ? collectGroupMeshes(batch.templateGroup) : null;
  let meshInstances = 0;
  for (const slot of batch.slots || []) {
    const canonicalPos = opts.canonicalPosMap ? opts.canonicalPosMap.get(slot) || null : null;
    if (shouldSkipExtractedSlot(slot, opts.filterOpts, canonicalPos)) continue;
    const { mat4, x, zCanon } = computeSlotCanonicalMat(slot, {
      floorY: opts.floorY,
      zOffset: opts.zOffset,
      forceZeroY: opts.forceZeroY,
      canonicalPos,
      useSlotY: opts.useSlotY,
    });
    const kindId = internTag(acc.kindNames, acc.kindMap, slot.kind || 'scenery');
    if (PORTAL_KINDS.has(slot.kind)) portals.push(extractPortalDescriptor(slot, x, zCanon));
    const parts = batch.mode === 'heroHorizon' ? collectHeroSlotParts(slot.mesh) : instParts;
    meshInstances += appendSlotWrappedParts(
      acc,
      parts,
      mat4,
      zCanon,
      opts.ghostMargin,
      kindId,
      opts.includeGhostWraps
    );
  }
  return meshInstances;
}

/**
 * Extracts the complete real Three.js triangle geometry, SSOT material albedos, and HDR emissive
 * emitters for a periodic sector (`sceneryList.shadowBatches`) into a flat Triangle BVH.
 */
export function extractSectorTriangleScene(
  sceneryList,
  {
    level = 1,
    floorY = 0,
    ghostMargin = 55,
    zOffset = 0,
    forceZeroY = false,
    useSlotY = false,
    arenaOnly = false,
    excludeCleared = false,
    visibleOnly = false,
    canonicalPosMap = null,
    includeGhostWraps = true,
  } = {}
) {
  const t0 = performance.now();
  const extractOpts = {
    floorY,
    ghostMargin,
    zOffset,
    forceZeroY,
    useSlotY,
    canonicalPosMap,
    includeGhostWraps,
    filterOpts: { arenaOnly, excludeCleared, visibleOnly },
  };
  const acc = {
    v0: [],
    v1: [],
    v2: [],
    norm: [],
    albedo: [],
    emissive: [],
    metalness: [],
    flags: [],
    kindId: [],
    matId: [],
    kindNames: [],
    matNames: [],
    kindMap: new Map(),
    matMap: new Map(),
    emissiveEmitters: [],
  };
  const portals = [];
  let meshInstances = 0;

  for (const batch of sceneryList?.shadowBatches || []) {
    meshInstances += extractBatchSlots(acc, portals, batch, extractOpts);
  }

  const count = acc.flags.length;
  const { solidTriangles, emissiveTriangles } = countFlaggedTris(acc.flags);
  const tris = {
    count,
    v0: new Float32Array(acc.v0),
    v1: new Float32Array(acc.v1),
    v2: new Float32Array(acc.v2),
    norm: new Float32Array(acc.norm),
    albedo: new Float32Array(acc.albedo),
    emissive: new Float32Array(acc.emissive),
    metalness: new Float32Array(acc.metalness),
    flags: new Uint8Array(acc.flags),
    kindId: new Uint16Array(acc.kindId),
    matId: new Uint16Array(acc.matId),
    kindNames: acc.kindNames,
    matNames: acc.matNames,
  };
  const bvh = buildTriangleBvh(tris);
  portals.sort((a, b) => a.z - b.z);

  return {
    level,
    biome: BIOME_GI_SSOT[level] || BIOME_GI_SSOT[1],
    bvh,
    emissiveEmitters: acc.emissiveEmitters,
    portals,
    stats: {
      totalTriangles: count,
      solidTriangles,
      emissiveTriangles,
      emissiveEmitters: acc.emissiveEmitters.length,
      meshInstances,
      bvhNodes: bvh.nodeCount,
      buildMs: +(performance.now() - t0).toFixed(2),
    },
  };
}
