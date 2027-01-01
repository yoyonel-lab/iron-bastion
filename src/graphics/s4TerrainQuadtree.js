// @ts-check
/**
 * Zero-GC hierarchical CDLOD Quadtree for Sector 04 Réunion volcanic terrain.
 * Implements Filip Strugar's CDLOD selection with exact bottom-up min/max AABBs,
 * hierarchical frustum culling, continuous 2:1 morph ranges, and O(1) height sampling.
 * Fully scale-invariant across 1× (2800×2400 m) through 5×+ (14000×12000 m) worlds.
 * @module graphics/s4TerrainQuadtree
 */
import * as THREE from 'three';

export const S4_TERRAIN_HALF_X = 1400;
export const S4_TERRAIN_HALF_Z = 1200;
export const S4_TERRAIN_SIZE_X = S4_TERRAIN_HALF_X * 2;
export const S4_TERRAIN_SIZE_Z = S4_TERRAIN_HALF_Z * 2;
export const S4_TERRAIN_H_MIN = -32;
export const S4_TERRAIN_H_MAX = 620;
export const S4_TERRAIN_H_SPAN = S4_TERRAIN_H_MAX - S4_TERRAIN_H_MIN;

export const DEFAULT_S4_TERRAIN_BOUNDS = Object.freeze({
  halfX: S4_TERRAIN_HALF_X,
  halfZ: S4_TERRAIN_HALF_Z,
  sizeX: S4_TERRAIN_SIZE_X,
  sizeZ: S4_TERRAIN_SIZE_Z,
});

/** Even patch grid resolution required for exact 2:1 CDLOD vertex geomorphing. */
export const CDLOD_PATCH_GRID = 16;
export const CDLOD_PATCH_TRIS = CDLOD_PATCH_GRID * CDLOD_PATCH_GRID * 2 + CDLOD_PATCH_GRID * 4 * 2;
export const CDLOD_MAX_DEPTH = 5;
export const CDLOD_MAX_INSTANCES = 192;
export const CDLOD_MORPH_START_RATIO = 0.72;
export const CDLOD_MORPH_END_RATIO = 0.96;

/** Strict Filip Strugar non-overlap LOD selection ranges for LOD 0..5 (meters, local terrain space). */
export const CDLOD_LOD_RANGES = Object.freeze([240, 740, 1740, 3800, 8200, 18000]);
const CDLOD_EXTENDED_RANGES = Object.freeze([38000, 80000, 165000]);
const BASE_HALF_DIAG = Math.hypot(S4_TERRAIN_HALF_X, S4_TERRAIN_HALF_Z);
const BASE_OCEAN_OUTER_RINGS = Object.freeze([620, 860, 1180, 1580, 2050, 2600, 3250, 4050, 5000, 6200]);

/** Crisp debug palette matching shader tint & 3D AABB wireframe lines (LOD 0..5). */
export const CDLOD_LOD_COLORS = Object.freeze([
  [1.0, 0.22, 0.22], // LOD 0: #ff3838 red
  [1.0, 0.62, 0.1], // LOD 1: #ff9f1a orange
  [1.0, 0.83, 0.16], // LOD 2: #ffd32a yellow
  [0.04, 0.91, 0.51], // LOD 3: #0be881 green
  [0.0, 0.85, 0.84], // LOD 4: #00d8d6 cyan
  [0.34, 0.37, 0.81], // LOD 5: #575fcf indigo
]);

const _scratchBox = new THREE.Box3();
const _stack = new Int32Array(512);

/**
 * Resolves CDLOD quadtree max depth keeping LOD0 leaf node size close to `targetLod0NodeM`.
 * Returns `5` for 1× (`2800×2400 m`) and `7` for 5× (`14000×12000 m`), clamped to `[5, 8]`.
 * @param {number} sizeX
 * @param {number} sizeZ
 * @param {number} [targetLod0NodeM=90]
 */
export function resolveCdlodMaxDepth(sizeX, sizeZ, targetLod0NodeM = 90) {
  return Math.max(5, Math.min(8, Math.round(Math.log2(Math.max(sizeX, sizeZ) / targetLod0NodeM))));
}

/**
 * Builds CDLOD selection ranges for levels `0..maxDepth`, matching `CDLOD_LOD_RANGES`
 * exactly for `0..5` and expanding smoothly for `6..8` (`38000`, `80000`, `165000`).
 * @param {number} [maxDepth=CDLOD_MAX_DEPTH]
 */
export function buildCdlodLodRanges(maxDepth = CDLOD_MAX_DEPTH) {
  const depth = Math.max(0, maxDepth | 0);
  const full = [...CDLOD_LOD_RANGES, ...CDLOD_EXTENDED_RANGES];
  while (full.length <= depth) {
    full.push(Math.round(full[full.length - 1] * 2.1));
  }
  return full.slice(0, depth + 1);
}

/**
 * Computes scale-invariant camera, fog, sky, foliage streaming, and ocean ring distances
 * from terrain `bounds` (exact 1× parity when `bounds === DEFAULT_S4_TERRAIN_BOUNDS`).
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 */
export function resolveS4ViewRanges(bounds = DEFAULT_S4_TERRAIN_BOUNDS) {
  const scale = Math.max(1, Math.hypot(bounds.halfX, bounds.halfZ) / BASE_HALF_DIAG);
  return {
    scale,
    cameraFar: Math.round(6400 * scale),
    fogNear: Math.round(680 * scale),
    fogFar: Math.round(5600 * scale),
    skyScale: Number((9.5 * scale).toFixed(2)),
    clusterStreamMax: Math.round(5600 * scale),
    oceanOuterRings: BASE_OCEAN_OUTER_RINGS.map((r) => Math.round(r * scale)),
  };
}

/**
 * Decodes lossless RG8 16-bit height byte pair into meters.
 * @param {number} rByte 0..255 high byte
 * @param {number} gByte 0..255 low byte
 * @returns {number}
 */
export function decodeS4HeightBytes(rByte, gByte) {
  const u16 = ((rByte & 255) << 8) | (gByte & 255);
  return S4_TERRAIN_H_MIN + (u16 / 65535) * S4_TERRAIN_H_SPAN;
}

/**
 * Decodes a top-down RGBA pixel buffer (from `s4_island_height.webp`) into a compact
 * Float32Array elevation grid (`dstSize × dstSize`) for fast CPU sampling & Quadtree AABBs.
 * Row `0` maps to `z = -halfZ`, matching `flipY = false` GPU sampling identically.
 * @param {Uint8ClampedArray | Uint8Array} rgba
 * @param {number} srcWidth
 * @param {number} srcHeight
 * @param {number} [dstSize=256]
 */
export function decodeHeightGridFromRgba(rgba, srcWidth, srcHeight, dstSize = 256) {
  const size = Math.max(8, dstSize | 0);
  const grid = new Float32Array(size * size);
  const maxSx = srcWidth - 1;
  const maxSy = srcHeight - 1;
  const invD = 1 / (size - 1);
  for (let iy = 0; iy < size; iy++) {
    const sy = Math.min(maxSy, Math.round(iy * invD * maxSy));
    const rowOff = sy * srcWidth;
    const dstOff = iy * size;
    for (let ix = 0; ix < size; ix++) {
      const sx = Math.min(maxSx, Math.round(ix * invD * maxSx));
      const p = (rowOff + sx) * 4;
      grid[dstOff + ix] = decodeS4HeightBytes(rgba[p], rgba[p + 1]);
    }
  }
  return { grid, size };
}

/**
 * Fast O(1) bilinear height & upward normal sampler against the decoded Float32 elevation grid.
 * @param {Float32Array} heightGrid
 * @param {number} gridSize
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 */
export function createHeightSampler(heightGrid, gridSize, bounds = DEFAULT_S4_TERRAIN_BOUNDS) {
  const maxIdx = gridSize - 1;
  const dxM = bounds.sizeX / maxIdx;
  const dzM = bounds.sizeZ / maxIdx;
  const at = (ix, iz) => {
    const cx = ix < 0 ? 0 : ix > maxIdx ? maxIdx : ix;
    const cz = iz < 0 ? 0 : iz > maxIdx ? maxIdx : iz;
    return heightGrid[cz * gridSize + cx];
  };
  /** @param {number} x @param {number} z */
  return (x, z) => {
    const u = (x + bounds.halfX) / bounds.sizeX;
    const v = (z + bounds.halfZ) / bounds.sizeZ;
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const fx = u * maxIdx;
    const fz = v * maxIdx;
    const i0 = Math.min(maxIdx - 1, Math.floor(fx));
    const j0 = Math.min(maxIdx - 1, Math.floor(fz));
    const tx = fx - i0;
    const tz = fz - j0;
    const h00 = at(i0, j0);
    const h10 = at(i0 + 1, j0);
    const h01 = at(i0, j0 + 1);
    const h11 = at(i0 + 1, j0 + 1);
    const y = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
    const dhdx = (at(i0 + 1, j0) - at(i0 - 1, j0)) / (2 * dxM);
    const dhdz = (at(i0, j0 + 1) - at(i0, j0 - 1)) / (2 * dzM);
    const ny = 1 / Math.sqrt(dhdx * dhdx + dhdz * dhdz + 1);
    return { y, ny };
  };
}

/**
 * Computes exact (minY, maxY) over a local terrain rectangle inside `heightGrid`.
 * @param {Float32Array} grid
 * @param {number} size
 * @param {number} minX
 * @param {number} minZ
 * @param {number} maxX
 * @param {number} maxZ
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} bounds
 */
function sampleRectBounds(grid, size, minX, minZ, maxX, maxZ, bounds) {
  const maxIdx = size - 1;
  const x0 = Math.max(0, Math.floor(((minX + bounds.halfX) / bounds.sizeX) * maxIdx));
  const x1 = Math.min(maxIdx, Math.ceil(((maxX + bounds.halfX) / bounds.sizeX) * maxIdx));
  const z0 = Math.max(0, Math.floor(((minZ + bounds.halfZ) / bounds.sizeZ) * maxIdx));
  const z1 = Math.min(maxIdx, Math.ceil(((maxZ + bounds.halfZ) / bounds.sizeZ) * maxIdx));
  let minY = Infinity;
  let maxY = -Infinity;
  for (let iz = z0; iz <= z1; iz++) {
    const off = iz * size;
    for (let ix = x0; ix <= x1; ix++) {
      const h = grid[off + ix];
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
  }
  if (!Number.isFinite(minY)) return { minY: S4_TERRAIN_H_MIN, maxY: S4_TERRAIN_H_MAX };
  const padY = bounds.sizeX > DEFAULT_S4_TERRAIN_BOUNDS.sizeX * 1.1 ? 11 : 2;
  return { minY: minY - padY, maxY: maxY + padY };
}

/**
 * Creates a blank quadtree node record for contiguous pre-reserved child slots.
 * @param {number} minX @param {number} minZ @param {number} sizeX @param {number} sizeZ @param {number} lod
 */
function createEmptyNode(minX, minZ, sizeX, sizeZ, lod) {
  const halfX = sizeX * 0.5;
  const halfZ = sizeZ * 0.5;
  return {
    cx: minX + halfX,
    cz: minZ + halfZ,
    minX,
    minZ,
    sizeX,
    sizeZ,
    halfX,
    halfZ,
    minY: S4_TERRAIN_H_MIN,
    maxY: S4_TERRAIN_H_MAX,
    lod,
    childIdx: -1,
    subtreeCount: 1,
  };
}

/**
 * Builds a flat hierarchical CDLOD Quadtree with bottom-up tightened (minY, maxY) AABBs.
 * @param {Float32Array} heightFloat32
 * @param {number} gridSize
 * @param {number} [maxDepth=CDLOD_MAX_DEPTH]
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 */
export function buildQuadtreeFromHeightGrid(
  heightFloat32,
  gridSize,
  maxDepth = CDLOD_MAX_DEPTH,
  bounds = DEFAULT_S4_TERRAIN_BOUNDS
) {
  /** @type {Array<ReturnType<typeof createEmptyNode>>} */
  const nodes = [];
  const lodRanges = buildCdlodLodRanges(maxDepth);

  const populate = (idx, minX, minZ, sizeX, sizeZ, lod) => {
    const n = nodes[idx];
    const halfX = sizeX * 0.5;
    const halfZ = sizeZ * 0.5;
    n.minX = minX;
    n.minZ = minZ;
    n.sizeX = sizeX;
    n.sizeZ = sizeZ;
    n.halfX = halfX;
    n.halfZ = halfZ;
    n.cx = minX + halfX;
    n.cz = minZ + halfZ;
    n.lod = lod;
    if (lod === 0) {
      const b = sampleRectBounds(heightFloat32, gridSize, minX, minZ, minX + sizeX, minZ + sizeZ, bounds);
      n.minY = b.minY;
      n.maxY = b.maxY;
      return;
    }
    const firstChild = nodes.length;
    n.childIdx = firstChild;
    const cLod = lod - 1;
    for (let k = 0; k < 4; k++) nodes.push(createEmptyNode(0, 0, 0, 0, cLod));

    let minY = Infinity;
    let maxY = -Infinity;
    let sub = 1;
    for (let k = 0; k < 4; k++) {
      const cx0 = minX + (k & 1 ? halfX : 0);
      const cz0 = minZ + (k & 2 ? halfZ : 0);
      populate(firstChild + k, cx0, cz0, halfX, halfZ, cLod);
      const c = nodes[firstChild + k];
      if (c.minY < minY) minY = c.minY;
      if (c.maxY > maxY) maxY = c.maxY;
      sub += c.subtreeCount;
    }
    n.minY = minY;
    n.maxY = maxY;
    n.subtreeCount = sub;
  };

  nodes.push(createEmptyNode(-bounds.halfX, -bounds.halfZ, bounds.sizeX, bounds.sizeZ, maxDepth));
  populate(0, -bounds.halfX, -bounds.halfZ, bounds.sizeX, bounds.sizeZ, maxDepth);

  return {
    nodes,
    totalNodes: nodes.length,
    maxDepth,
    bounds,
    lodRanges,
    heightGrid: heightFloat32,
    gridSize,
  };
}

/**
 * Allocates a reusable stats object for zero-GC per-frame CDLOD selection.
 * @param {number} [maxDepth=CDLOD_MAX_DEPTH]
 */
export function createQuadtreeStats(maxDepth = CDLOD_MAX_DEPTH) {
  return {
    activeCount: 0,
    totalNodes: 0,
    culledSubtrees: 0,
    culledNodes: 0,
    tris: 0,
    byLod: new Int32Array(Math.max(0, maxDepth | 0) + 1),
  };
}

/**
 * Distance from point `(px, py, pz)` to closest point on axis-aligned box.
 */
function distToBox(px, py, pz, minX, minY, minZ, maxX, maxY, maxZ) {
  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dy = py < minY ? minY - py : py > maxY ? py - maxY : 0;
  const dz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Writes a visible quadtree node into `outList[active]`, reusing existing slot objects.
 * @param {Array<{ cx: number, cz: number, minX: number, minZ: number, sizeX: number, sizeZ: number, minY: number, maxY: number, lod: number, morphStart: number, morphEnd: number }>} outList
 * @param {number} active
 * @param {{ cx: number, cz: number, minX: number, minZ: number, sizeX: number, sizeZ: number, minY: number, maxY: number, lod: number }} n
 * @param {readonly number[]} lodRanges
 */
function writeNodeSlot(outList, active, n, lodRanges) {
  const range = lodRanges[n.lod] ?? lodRanges[lodRanges.length - 1];
  let slot = outList[active];
  if (!slot) {
    slot = {
      cx: 0,
      cz: 0,
      minX: 0,
      minZ: 0,
      sizeX: 0,
      sizeZ: 0,
      minY: 0,
      maxY: 0,
      lod: 0,
      morphStart: 0,
      morphEnd: 0,
    };
    outList[active] = slot;
  }
  slot.cx = n.cx;
  slot.cz = n.cz;
  slot.minX = n.minX;
  slot.minZ = n.minZ;
  slot.sizeX = n.sizeX;
  slot.sizeZ = n.sizeZ;
  slot.minY = n.minY;
  slot.maxY = n.maxY;
  slot.lod = n.lod;
  slot.morphStart = range * CDLOD_MORPH_START_RATIO;
  slot.morphEnd = range * CDLOD_MORPH_END_RATIO;
}

/**
 * Checks whether a quadtree node is culled by elevation floor or local view frustum.
 * @param {{ minX: number, minY: number, minZ: number, maxY: number }} n
 * @param {number} maxX
 * @param {number} maxZ
 * @param {{ intersectsBox: (box: THREE.Box3) => boolean } | null} frustumLocal
 * @param {number} minMaxY
 */
function isNodeCulled(n, maxX, maxZ, frustumLocal, minMaxY) {
  if (n.maxY < minMaxY) return true;
  if (!frustumLocal) return false;
  _scratchBox.min.set(n.minX, n.minY, n.minZ);
  _scratchBox.max.set(maxX, n.maxY, maxZ);
  return !frustumLocal.intersectsBox(_scratchBox);
}

/**
 * Selects visible CDLOD nodes for the current camera position & local frustum (zero allocations).
 * @param {ReturnType<typeof buildQuadtreeFromHeightGrid>} tree
 * @param {number} camLocalX
 * @param {number} camLocalY
 * @param {number} camLocalZ
 * @param {{ intersectsBox: (box: THREE.Box3) => boolean } | null} frustumLocal
 * @param {Array<{ cx: number, cz: number, minX: number, minZ: number, sizeX: number, sizeZ: number, minY: number, maxY: number, lod: number, morphStart: number, morphEnd: number }>} outList
 * @param {ReturnType<typeof createQuadtreeStats>} stats
 * @param {number} [maxInstances=CDLOD_MAX_INSTANCES]
 * @param {number} [minMaxY=-Infinity] Optional elevation floor; subtrees with `maxY < minMaxY` are culled.
 * @returns {number} active node count written into `outList[0..count-1]`
 */
export function selectQuadtreeNodes(
  tree,
  camLocalX,
  camLocalY,
  camLocalZ,
  frustumLocal,
  outList,
  stats,
  maxInstances = CDLOD_MAX_INSTANCES,
  minMaxY = -Infinity
) {
  const nodes = tree.nodes;
  const lodRanges = tree.lodRanges || CDLOD_LOD_RANGES;
  let active = 0;
  let culledSubtrees = 0;
  let culledNodes = 0;
  const byLod = stats.byLod;
  for (let i = 0; i < byLod.length; i++) byLod[i] = 0;

  let sp = 0;
  _stack[sp++] = 0;

  while (sp > 0) {
    const nIdx = _stack[--sp];
    const n = nodes[nIdx];
    const maxX = n.minX + n.sizeX;
    const maxZ = n.minZ + n.sizeZ;

    if (isNodeCulled(n, maxX, maxZ, frustumLocal, minMaxY)) {
      culledSubtrees++;
      culledNodes += n.subtreeCount;
      continue;
    }

    const canSplit = n.lod > 0 && n.childIdx >= 0 && sp + 4 <= _stack.length && active + sp + 4 <= maxInstances;
    const shouldSplit =
      canSplit &&
      distToBox(camLocalX, camLocalY, camLocalZ, n.minX, n.minY, n.minZ, maxX, n.maxY, maxZ) <
        lodRanges[n.lod - 1];

    if (shouldSplit) {
      _stack[sp++] = n.childIdx + 3;
      _stack[sp++] = n.childIdx + 2;
      _stack[sp++] = n.childIdx + 1;
      _stack[sp++] = n.childIdx + 0;
    } else if (active < maxInstances) {
      writeNodeSlot(outList, active, n, lodRanges);
      if (n.lod < byLod.length) byLod[n.lod]++;
      active++;
    }
  }

  stats.activeCount = active;
  stats.totalNodes = tree.totalNodes;
  stats.culledSubtrees = culledSubtrees;
  stats.culledNodes = culledNodes;
  stats.tris = active * CDLOD_PATCH_TRIS;
  return active;
}

function stampSingleAoTarget(maskData, width, height, cx, cz, rx, rz) {
  if (rx <= 0 || rz <= 0) return;
  const x0 = Math.max(0, Math.floor(cx - rx));
  const x1 = Math.min(width - 1, Math.ceil(cx + rx));
  const z0 = Math.max(0, Math.floor(cz - rz));
  const z1 = Math.min(height - 1, Math.ceil(cz + rz));
  for (let pz = z0; pz <= z1; pz++) {
    const dz = (pz - cz) / rz;
    for (let px = x0; px <= x1; px++) {
      const d = Math.hypot((px - cx) / rx, dz);
      if (d >= 1) continue;
      const falloff = (1 - d) * (1 - d);
      const aoMul = 1 - 0.58 * falloff;
      const idx = (pz * width + px) * 4 + 3;
      maskData[idx] = Math.min(maskData[idx], Math.round(maskData[idx] * aoMul));
    }
  }
}

/**
 * Stamps radial ground contact AO directly into `uIslandMask.a` (in-place, zero draw calls).
 * @param {Uint8Array | Uint8ClampedArray} maskData
 * @param {number} width
 * @param {number} height
 * @param {Array<{ x: number, y?: number, z: number, r: number }>} aoEntries
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 */
export function stampContactAoIntoMask(maskData, width, height, aoEntries, bounds = DEFAULT_S4_TERRAIN_BOUNDS) {
  if (!maskData || width <= 0 || height <= 0 || !aoEntries?.length) return 0;
  const scaleX = width / bounds.sizeX;
  const scaleZ = height / bounds.sizeZ;
  for (let i = 0; i < aoEntries.length; i++) {
    const ao = aoEntries[i];
    const cx = ((ao.x + bounds.halfX) / bounds.sizeX) * (width - 1);
    const cz = ((ao.z + bounds.halfZ) / bounds.sizeZ) * (height - 1);
    stampSingleAoTarget(maskData, width, height, cx, cz, ao.r * 0.92 * scaleX, ao.r * 0.92 * scaleZ);
  }
  return aoEntries.length;
}

/**
 * Computes physical heightfield texel spacing and LOD0 leaf vertex spacing in meters.
 * Used as a scale-invariant guardrail across 1× through 5×+ terrain configurations.
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 * @param {number} [heightGridSize=1024]
 * @param {number} [maxDepth]
 * @param {{ enabled?: boolean, l0TexelM?: number } | null} [clipmapSpec=null]
 */
export function computeS4HeightTexelSpacingM(
  bounds = DEFAULT_S4_TERRAIN_BOUNDS,
  heightGridSize = 1024,
  maxDepth = resolveCdlodMaxDepth(bounds.sizeX, bounds.sizeZ),
  clipmapSpec = null
) {
  const denom = Math.max(1, heightGridSize - 1);
  const leavesPerAxis = 2 ** maxDepth;
  const heightTexelX = bounds.sizeX / denom;
  const heightTexelZ = bounds.sizeZ / denom;
  const clipmapEnabled = Boolean(clipmapSpec?.enabled);
  const effectiveTexel = clipmapEnabled && Number.isFinite(clipmapSpec?.l0TexelM) ? clipmapSpec.l0TexelM : null;
  return {
    heightTexelX,
    heightTexelZ,
    leafVertexX: bounds.sizeX / (leavesPerAxis * CDLOD_PATCH_GRID),
    leafVertexZ: bounds.sizeZ / (leavesPerAxis * CDLOD_PATCH_GRID),
    maxDepth,
    clipmapEnabled,
    effectiveTexelX: effectiveTexel ?? heightTexelX,
    effectiveTexelZ: effectiveTexel ?? heightTexelZ,
  };
}

/** @param {number} v */
function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** @param {number} a @param {number} b @param {number} t */
function mixNum(a, b, t) {
  return a + (b - a) * t;
}

/** @param {number} e0 @param {number} e1 @param {number} x */
function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** @param {number} c */
function linearToSrgbByte(c) {
  const x = clamp01(c);
  const s = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  return Math.round(clamp01(s) * 255);
}

/**
 * @param {Float32Array} grid
 * @param {number} gridSize
 * @param {number} maxIdx
 * @param {number} ix
 * @param {number} iz
 */
function heightAtClamped(grid, gridSize, maxIdx, ix, iz) {
  const cx = ix < 0 ? 0 : ix > maxIdx ? maxIdx : ix;
  const cz = iz < 0 ? 0 : iz > maxIdx ? maxIdx : iz;
  return grid[cz * gridSize + cx];
}

/**
 * @param {Uint8Array | Uint8ClampedArray} data
 * @param {number} width
 * @param {number} height
 * @param {number} u
 * @param {number} v
 * @param {Float32Array} out
 */
function sampleMaskBilinear(data, width, height, u, v, out) {
  const fx = clamp01(u) * (width - 1);
  const fy = clamp01(v) * (height - 1);
  const x0 = Math.min(width - 1, Math.floor(fx));
  const y0 = Math.min(height - 1, Math.floor(fy));
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const p00 = (y0 * width + x0) * 4;
  const p10 = (y0 * width + x1) * 4;
  const p01 = (y1 * width + x0) * 4;
  const p11 = (y1 * width + x1) * 4;
  const inv = 1 / 255;
  for (let c = 0; c < 4; c++) {
    const top = data[p00 + c] + (data[p10 + c] - data[p00 + c]) * tx;
    const bot = data[p01 + c] + (data[p11 + c] - data[p01 + c]) * tx;
    out[c] = (top + (bot - top) * ty) * inv;
  }
}

/**
 * @param {Uint8Array | Uint8ClampedArray} data
 * @param {number} size
 * @param {number} u
 * @param {number} v
 * @param {Float32Array} out
 */
function sampleTileableRgba(data, size, u, v, out) {
  const fu = (u - Math.floor(u)) * size - 0.5;
  const fv = (v - Math.floor(v)) * size - 0.5;
  const x0 = Math.floor(fu);
  const y0 = Math.floor(fv);
  const tx = fu - x0;
  const ty = fv - y0;
  const ix0 = ((x0 % size) + size) % size;
  const ix1 = (ix0 + 1) % size;
  const iy0 = ((y0 % size) + size) % size;
  const iy1 = (iy0 + 1) % size;
  const p00 = (iy0 * size + ix0) * 4;
  const p10 = (iy0 * size + ix1) * 4;
  const p01 = (iy1 * size + ix0) * 4;
  const p11 = (iy1 * size + ix1) * 4;
  const inv = 1 / 255;
  for (let c = 0; c < 3; c++) {
    const top = data[p00 + c] + (data[p10 + c] - data[p00 + c]) * tx;
    const bot = data[p01 + c] + (data[p11 + c] - data[p01 + c]) * tx;
    out[c] = (top + (bot - top) * ty) * inv;
  }
}

/**
 * @param {Float32Array} outRgb
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @param {number} t
 */
function mixRgbInto(outRgb, r, g, b, t) {
  outRgb[0] = outRgb[0] + (r - outRgb[0]) * t;
  outRgb[1] = outRgb[1] + (g - outRgb[1]) * t;
  outRgb[2] = outRgb[2] + (b - outRgb[2]) * t;
}

/**
 * Evaluates linear basalt cliff & tropical rainforest blend matching `ISLAND_FRAG_MAP`.
 * @param {Float32Array} outRgb
 * @param {number} elev
 * @param {number} slopeUp
 * @param {number} nMacro
 * @param {number} nMid
 * @param {number} nFine
 * @param {number} detABlue
 * @param {number} maskA
 * @param {number} forestMask
 */
function evalMacroCliffForest(outRgb, elev, slopeUp, nMacro, nMid, nFine, detABlue, maskA, forestMask) {
  const cMidT = smoothstep(0.18, 0.8, nMacro * 0.55 + nMid * 0.45);
  let cr = mixNum(0.022, 0.056, cMidT);
  let cg = mixNum(0.023, 0.052, cMidT);
  let cb = mixNum(0.026, 0.048, cMidT);
  const cWarmT = smoothstep(0.55, 0.9, detABlue * 0.6 + nFine * 0.4) * 0.52;
  const cScale = mixNum(0.74, 1.18, nFine);
  cr = mixNum(cr, 0.095, cWarmT) * cScale;
  cg = mixNum(cg, 0.076, cWarmT) * cScale;
  cb = mixNum(cb, 0.06, cWarmT) * cScale;

  const mossT =
    smoothstep(0.45, 0.7, slopeUp) * (1 - smoothstep(260.0, 410.0, elev)) * smoothstep(0.52, 0.82, nMid) * 0.42;
  cr = mixNum(cr, 0.026, mossT);
  cg = mixNum(cg, 0.064, mossT);
  cb = mixNum(cb, 0.018, mossT);

  const ashT = smoothstep(385.0, 525.0, elev + (nMacro - 0.5) * 70.0) * 0.6;
  const ashScale = 0.82 + 0.34 * nFine;
  cr = mixNum(cr, 0.052 * ashScale, ashT);
  cg = mixNum(cg, 0.047 * ashScale, ashT);
  cb = mixNum(cb, 0.044 * ashScale, ashT);

  const fPatch = clamp01(nMid * 0.55 + nFine * 0.45);
  const fMidT = smoothstep(0.2, 0.72, fPatch);
  const fSunT = smoothstep(0.55, 0.88, nMacro * 0.5 + nFine * 0.5) * 0.58;
  const fShade = mixNum(0.84, 1.2, smoothstep(0.3, 0.85, maskA));
  const fr = mixNum(mixNum(0.014, 0.036, fMidT), 0.084, fSunT) * fShade;
  const fg = mixNum(mixNum(0.04, 0.098, fMidT), 0.148, fSunT) * fShade;
  const fb = mixNum(mixNum(0.012, 0.024, fMidT), 0.034, fSunT) * fShade;

  outRgb[0] = mixNum(cr, fr, forestMask);
  outRgb[1] = mixNum(cg, fg, forestMask);
  outRgb[2] = mixNum(cb, fb, forestMask);
}

/**
 * Evaluates linear beach sand, berm turf & volcanic shoreline wet-surf tint matching `ISLAND_FRAG_MAP`.
 * @param {Float32Array} outRgb
 * @param {number} wx
 * @param {number} elev
 * @param {number} nMacro
 * @param {number} nMid
 * @param {number} nFine
 * @param {number} nGrain
 * @param {number} mBeach
 * @param {number} mWetShelf
 * @param {number} forestMask
 */
function evalMacroBeachAndSurf(outRgb, wx, elev, nMacro, nMid, nFine, nGrain, mBeach, mWetShelf, forestMask) {
  const duneShade = smoothstep(0.18, 0.8, 0.5);
  const warmT = smoothstep(0.08, 0.6, duneShade * 0.82 + nMacro * 0.18);
  const crestT = smoothstep(0.48, 0.9, duneShade * 0.84 + nFine * 0.16) * 0.92;
  let sr = mixNum(mixNum(0.19, 0.39, warmT), 0.49, crestT);
  let sg = mixNum(mixNum(0.14, 0.3, warmT), 0.39, crestT);
  let sb = mixNum(mixNum(0.085, 0.185, warmT), 0.245, crestT);

  const gritT = Math.min(0.52, smoothstep(265.0, 420.0, Math.abs(wx)) * (0.45 + 0.55 * nFine) * 0.52);
  sr = mixNum(sr, 0.085, gritT);
  sg = mixNum(sg, 0.072, gritT);
  sb = mixNum(sb, 0.06, gritT);

  const bermNoise = nMacro * 0.42 + nMid * 0.36 + 0.11;
  const bermBand =
    smoothstep(3.2, 6.2, elev + (bermNoise - 0.5) * 3.8) *
    (1 - smoothstep(9.8, 12.2, elev + (nMacro - 0.5) * 2.0));
  const bermTurf = clamp01(bermBand * smoothstep(0.3, 0.68, bermNoise) * mBeach) * 0.9;
  const turfT = smoothstep(0.26, 0.74, nMid * 0.58 + nFine * 0.42);
  sr = mixNum(sr, mixNum(0.11, 0.16, turfT), bermTurf);
  sg = mixNum(sg, mixNum(0.17, 0.115, turfT), bermTurf);
  sb = mixNum(sb, mixNum(0.045, 0.068, turfT), bermTurf);

  const wetElev = elev + ((nMacro - 0.5) * 0.95 + (nMid - 0.5) * 0.4) * 0.42;
  const wetRaw = (1 - smoothstep(0.55, 1.25, wetElev)) * smoothstep(-0.6, 0.04, elev);
  const wetZone = clamp01(Math.max(mWetShelf * (1 - smoothstep(0.75, 1.35, wetElev)), wetRaw) * mBeach) * 0.92;
  const puddleT = smoothstep(0.26, 0.78, 0.275 + nFine * 0.45) * 0.55 + nGrain * 0.45;
  sr = mixNum(sr, mixNum(0.068, 0.092, puddleT), wetZone);
  sg = mixNum(sg, mixNum(0.052, 0.072, puddleT), wetZone);
  sb = mixNum(sb, mixNum(0.038, 0.052, puddleT), wetZone);

  const mBeachBlend = clamp01(mBeach * (1 - smoothstep(8.2, 11.2, elev + (bermNoise - 0.5) * 3.8) * forestMask));
  mixRgbInto(outRgb, sr, sg, sb, mBeachBlend);

  const shoreW = elev + (nMid - 0.5) * 1.15 + (nFine - 0.5) * 0.45;
  const rockSurf = (1 - smoothstep(-0.2, 2.2, shoreW)) * smoothstep(-1.4, 0.2, elev) * (1 - mBeachBlend);
  const surfT = smoothstep(0.35, 0.8, nFine * 0.6 + nMid * 0.4);
  const surfMix = Math.min(0.72, Math.max(0, rockSurf * 0.72));
  mixRgbInto(outRgb, mixNum(0.09, 0.24, surfT), mixNum(0.14, 0.3, surfT), mixNum(0.16, 0.32, surfT), surfMix);
}

/**
 * Bakes a 1-tap sRGB RGBA8 macro albedo texture (`outSize × outSize`, `flipY = false`) matching
 * `ISLAND_FRAG_MAP` (including stamped contact AO in `maskData.a`) for fast distant terrain rendering.
 * @param {Float32Array} heightGrid
 * @param {number} gridSize
 * @param {Uint8Array | Uint8ClampedArray} maskData
 * @param {number} maskW
 * @param {number} maskH
 * @param {Uint8Array | Uint8ClampedArray} detailData
 * @param {number} detailSize
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 * @param {number} [outSize=512]
 * @returns {Uint8Array}
 */
export function bakeS4MacroAlbedoPixels(
  heightGrid,
  gridSize,
  maskData,
  maskW,
  maskH,
  detailData,
  detailSize,
  bounds = DEFAULT_S4_TERRAIN_BOUNDS,
  outSize = 512
) {
  const out = new Uint8Array(outSize * outSize * 4);
  const maxIdx = gridSize - 1;
  const dxM = bounds.sizeX / maxIdx;
  const dzM = bounds.sizeZ / maxIdx;
  const mask = new Float32Array(4);
  const detA = new Float32Array(3);
  const detB = new Float32Array(3);
  const rgb = new Float32Array(3);

  for (let py = 0; py < outSize; py++) {
    const v = (py + 0.5) / outSize;
    const wz = -bounds.halfZ + v * bounds.sizeZ;
    const fz = v * maxIdx;
    const j0 = Math.min(maxIdx - 1, Math.max(0, Math.floor(fz)));
    const tz = fz - j0;
    const rowOff = py * outSize;

    for (let px = 0; px < outSize; px++) {
      const u = (px + 0.5) / outSize;
      const wx = -bounds.halfX + u * bounds.sizeX;
      const fx = u * maxIdx;
      const i0 = Math.min(maxIdx - 1, Math.max(0, Math.floor(fx)));
      const tx = fx - i0;

      const h00 = heightAtClamped(heightGrid, gridSize, maxIdx, i0, j0);
      const h10 = heightAtClamped(heightGrid, gridSize, maxIdx, i0 + 1, j0);
      const h01 = heightAtClamped(heightGrid, gridSize, maxIdx, i0, j0 + 1);
      const h11 = heightAtClamped(heightGrid, gridSize, maxIdx, i0 + 1, j0 + 1);
      const elev = mixNum(mixNum(h00, h10, tx), mixNum(h01, h11, tx), tz);
      const dhdx =
        (heightAtClamped(heightGrid, gridSize, maxIdx, i0 + 1, j0) -
          heightAtClamped(heightGrid, gridSize, maxIdx, i0 - 1, j0)) /
        (2 * dxM);
      const dhdz =
        (heightAtClamped(heightGrid, gridSize, maxIdx, i0, j0 + 1) -
          heightAtClamped(heightGrid, gridSize, maxIdx, i0, j0 - 1)) /
        (2 * dzM);
      const slopeUp = 1 / Math.hypot(dhdx, 1, dhdz);

      sampleMaskBilinear(maskData, maskW, maskH, u, v, mask);
      const steepMask = smoothstep(0.42, 0.78, slopeUp);
      const uvBaseX = mixNum(wx * 0.72 + wz * 0.69, wx, steepMask);
      const uvBaseY = mixNum(elev * 0.92 + wx * 0.35, wz, steepMask);
      sampleTileableRgba(detailData, detailSize, uvBaseX * 0.0022, uvBaseY * 0.0022, detA);
      sampleTileableRgba(
        detailData,
        detailSize,
        uvBaseX * 0.0175 + detA[0] * 0.14,
        uvBaseY * 0.0175 - detA[1] * 0.14,
        detB
      );

      const nMacro = detA[0];
      const nMid = detA[1] * 0.55 + detB[0] * 0.45;
      const nFine = detB[1];
      const nGrain = detB[2];
      const mBeach = mask[1] * smoothstep(0.72, 0.88, slopeUp);
      const elevVeg =
        smoothstep(7.5, 15.0, elev + (nMid - 0.5) * 4.5) *
        (1 - smoothstep(375.0, 505.0, elev + (nMacro - 0.5) * 85.0));
      const slopeVeg = smoothstep(0.64, 0.84, slopeUp + (nMid - 0.5) * 0.12);
      const forestMask = clamp01(elevVeg * slopeVeg * (1 - mBeach));

      evalMacroCliffForest(rgb, elev, slopeUp, nMacro, nMid, nFine, detA[2], mask[3], forestMask);
      evalMacroBeachAndSurf(rgb, wx, elev, nMacro, nMid, nFine, nGrain, mBeach, mask[2], forestMask);

      const mAo = mixNum(0.48, 1.0, mask[3]);
      const p = (rowOff + px) * 4;
      out[p] = linearToSrgbByte(rgb[0] * mAo);
      out[p + 1] = linearToSrgbByte(rgb[1] * mAo);
      out[p + 2] = linearToSrgbByte(rgb[2] * mAo);
      out[p + 3] = 255;
    }
  }
  return out;
}
