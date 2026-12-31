// @ts-check
/**
 * Zero-GC hierarchical CDLOD Quadtree for Sector 04 Réunion volcanic terrain.
 * Implements Filip Strugar's CDLOD selection with exact bottom-up min/max AABBs,
 * hierarchical frustum culling, continuous 2:1 morph ranges, and O(1) height sampling.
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

/** Even patch grid resolution required for exact 2:1 CDLOD vertex geomorphing. */
export const CDLOD_PATCH_GRID = 16;
export const CDLOD_PATCH_TRIS = CDLOD_PATCH_GRID * CDLOD_PATCH_GRID * 2 + CDLOD_PATCH_GRID * 4 * 2;
export const CDLOD_MAX_DEPTH = 5;
export const CDLOD_MAX_INSTANCES = 192;
export const CDLOD_MORPH_START_RATIO = 0.72;
export const CDLOD_MORPH_END_RATIO = 0.96;

/** Strict Filip Strugar non-overlap LOD selection ranges for LOD 0..5 (meters, local terrain space). */
export const CDLOD_LOD_RANGES = Object.freeze([240, 740, 1740, 3800, 8200, 18000]);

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
const _stack = new Int32Array(256);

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
 * Row `0` maps to `z = -S4_TERRAIN_HALF_Z`, matching `flipY = false` GPU sampling identically.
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
 * Replaces slow Three.js triangle Raycaster on 40k GLB faces.
 * @param {Float32Array} heightGrid
 * @param {number} gridSize
 */
export function createHeightSampler(heightGrid, gridSize) {
  const maxIdx = gridSize - 1;
  const dxM = S4_TERRAIN_SIZE_X / maxIdx;
  const dzM = S4_TERRAIN_SIZE_Z / maxIdx;
  const at = (ix, iz) => {
    const cx = ix < 0 ? 0 : ix > maxIdx ? maxIdx : ix;
    const cz = iz < 0 ? 0 : iz > maxIdx ? maxIdx : iz;
    return heightGrid[cz * gridSize + cx];
  };
  /** @param {number} x @param {number} z */
  return (x, z) => {
    const u = (x + S4_TERRAIN_HALF_X) / S4_TERRAIN_SIZE_X;
    const v = (z + S4_TERRAIN_HALF_Z) / S4_TERRAIN_SIZE_Z;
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
 */
function sampleRectBounds(grid, size, minX, minZ, maxX, maxZ) {
  const maxIdx = size - 1;
  const x0 = Math.max(0, Math.floor(((minX + S4_TERRAIN_HALF_X) / S4_TERRAIN_SIZE_X) * maxIdx));
  const x1 = Math.min(maxIdx, Math.ceil(((maxX + S4_TERRAIN_HALF_X) / S4_TERRAIN_SIZE_X) * maxIdx));
  const z0 = Math.max(0, Math.floor(((minZ + S4_TERRAIN_HALF_Z) / S4_TERRAIN_SIZE_Z) * maxIdx));
  const z1 = Math.min(maxIdx, Math.ceil(((maxZ + S4_TERRAIN_HALF_Z) / S4_TERRAIN_SIZE_Z) * maxIdx));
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
  // Small safety pad prevents borderline culling against bilinear/morph curvature
  return { minY: minY - 2, maxY: maxY + 2 };
}

/**
 * Builds a flat hierarchical CDLOD Quadtree with bottom-up tightened (minY, maxY) AABBs.
 * @param {Float32Array} heightFloat32
 * @param {number} gridSize
 * @param {number} [maxDepth=CDLOD_MAX_DEPTH]
 */
export function buildQuadtreeFromHeightGrid(heightFloat32, gridSize, maxDepth = CDLOD_MAX_DEPTH) {
  /**
   * @type {Array<{
   *   cx: number, cz: number, minX: number, minZ: number,
   *   sizeX: number, sizeZ: number, halfX: number, halfZ: number,
   *   minY: number, maxY: number, lod: number, childIdx: number, subtreeCount: number
   * }>}
   */
  const nodes = [];

  const allocNode = (minX, minZ, sizeX, sizeZ, lod) => {
    const halfX = sizeX * 0.5;
    const halfZ = sizeZ * 0.5;
    const idx = nodes.length;
    nodes.push({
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
    });
    if (lod === 0) {
      const b = sampleRectBounds(heightFloat32, gridSize, minX, minZ, minX + sizeX, minZ + sizeZ);
      nodes[idx].minY = b.minY;
      nodes[idx].maxY = b.maxY;
      return idx;
    }
    const cLod = lod - 1;
    const firstChild = nodes.length;
    nodes[idx].childIdx = firstChild;
    // Pre-reserve 4 contiguous slots so child indices are always childIdx + 0..3
    for (let k = 0; k < 4; k++) {
      nodes.push({
        cx: 0,
        cz: 0,
        minX: 0,
        minZ: 0,
        sizeX: 0,
        sizeZ: 0,
        halfX: 0,
        halfZ: 0,
        minY: 0,
        maxY: 0,
        lod: cLod,
        childIdx: -1,
        subtreeCount: 1,
      });
    }
    const buildChild = (slotIdx, cMinX, cMinZ) => {
      const cHalfX = halfX * 0.5;
      const cHalfZ = halfZ * 0.5;
      const c = nodes[slotIdx];
      c.minX = cMinX;
      c.minZ = cMinZ;
      c.sizeX = halfX;
      c.sizeZ = halfZ;
      c.halfX = cHalfX;
      c.halfZ = cHalfZ;
      c.cx = cMinX + cHalfX;
      c.cz = cMinZ + cHalfZ;
      c.lod = cLod;
      if (cLod === 0) {
        const b = sampleRectBounds(heightFloat32, gridSize, cMinX, cMinZ, cMinX + halfX, cMinZ + halfZ);
        c.minY = b.minY;
        c.maxY = b.maxY;
        c.childIdx = -1;
        c.subtreeCount = 1;
      } else {
        const gcStart = nodes.length;
        c.childIdx = gcStart;
        for (let k = 0; k < 4; k++) {
          nodes.push({
            cx: 0,
            cz: 0,
            minX: 0,
            minZ: 0,
            sizeX: 0,
            sizeZ: 0,
            halfX: 0,
            halfZ: 0,
            minY: 0,
            maxY: 0,
            lod: cLod - 1,
            childIdx: -1,
            subtreeCount: 1,
          });
        }
        buildSub(slotIdx, gcStart, cMinX, cMinZ, halfX, halfZ, cLod);
      }
    };
    const buildSub = (pIdx, fcIdx, pMinX, pMinZ, pSizeX, pSizeZ, pLod) => {
      const pHalfX = pSizeX * 0.5;
      const pHalfZ = pSizeZ * 0.5;
      const pChildLod = pLod - 1;
      const coords = [
        [pMinX, pMinZ],
        [pMinX + pHalfX, pMinZ],
        [pMinX, pMinZ + pHalfZ],
        [pMinX + pHalfX, pMinZ + pHalfZ],
      ];
      let minY = Infinity;
      let maxY = -Infinity;
      let sub = 1;
      for (let k = 0; k < 4; k++) {
        const cIdx = fcIdx + k;
        const c = nodes[cIdx];
        const cx0 = coords[k][0];
        const cz0 = coords[k][1];
        c.minX = cx0;
        c.minZ = cz0;
        c.sizeX = pHalfX;
        c.sizeZ = pHalfZ;
        c.halfX = pHalfX * 0.5;
        c.halfZ = pHalfZ * 0.5;
        c.cx = cx0 + c.halfX;
        c.cz = cz0 + c.halfZ;
        c.lod = pChildLod;
        if (pChildLod === 0) {
          const b = sampleRectBounds(heightFloat32, gridSize, cx0, cz0, cx0 + pHalfX, cz0 + pHalfZ);
          c.minY = b.minY;
          c.maxY = b.maxY;
          c.childIdx = -1;
          c.subtreeCount = 1;
        } else {
          const gcStart = nodes.length;
          c.childIdx = gcStart;
          for (let g = 0; g < 4; g++) {
            nodes.push({
              cx: 0,
              cz: 0,
              minX: 0,
              minZ: 0,
              sizeX: 0,
              sizeZ: 0,
              halfX: 0,
              halfZ: 0,
              minY: 0,
              maxY: 0,
              lod: pChildLod - 1,
              childIdx: -1,
              subtreeCount: 1,
            });
          }
          buildSub(cIdx, gcStart, cx0, cz0, pHalfX, pHalfZ, pChildLod);
        }
        if (c.minY < minY) minY = c.minY;
        if (c.maxY > maxY) maxY = c.maxY;
        sub += c.subtreeCount;
      }
      nodes[pIdx].minY = minY;
      nodes[pIdx].maxY = maxY;
      nodes[pIdx].subtreeCount = sub;
    };
    buildChild(firstChild + 0, minX, minZ);
    buildChild(firstChild + 1, minX + halfX, minZ);
    buildChild(firstChild + 2, minX, minZ + halfZ);
    buildChild(firstChild + 3, minX + halfX, minZ + halfZ);
    let minY = Infinity;
    let maxY = -Infinity;
    let sub = 1;
    for (let k = 0; k < 4; k++) {
      const c = nodes[firstChild + k];
      if (c.minY < minY) minY = c.minY;
      if (c.maxY > maxY) maxY = c.maxY;
      sub += c.subtreeCount;
    }
    nodes[idx].minY = minY;
    nodes[idx].maxY = maxY;
    nodes[idx].subtreeCount = sub;
    return idx;
  };

  allocNode(-S4_TERRAIN_HALF_X, -S4_TERRAIN_HALF_Z, S4_TERRAIN_SIZE_X, S4_TERRAIN_SIZE_Z, maxDepth);
  return {
    nodes,
    totalNodes: nodes.length,
    maxDepth,
    heightGrid: heightFloat32,
    gridSize,
  };
}

/**
 * Allocates a reusable stats object for zero-GC per-frame CDLOD selection.
 */
export function createQuadtreeStats() {
  return {
    activeCount: 0,
    totalNodes: 0,
    culledSubtrees: 0,
    culledNodes: 0,
    tris: 0,
    byLod: new Int32Array(CDLOD_MAX_DEPTH + 1),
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
 */
function writeNodeSlot(outList, active, n) {
  const range = CDLOD_LOD_RANGES[n.lod] ?? CDLOD_LOD_RANGES[CDLOD_LOD_RANGES.length - 1];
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
 * Selects visible CDLOD nodes for the current camera position & local frustum (zero allocations).
 * @param {ReturnType<typeof buildQuadtreeFromHeightGrid>} tree
 * @param {number} camLocalX
 * @param {number} camLocalY
 * @param {number} camLocalZ
 * @param {{ intersectsBox: (box: THREE.Box3) => boolean } | null} frustumLocal
 * @param {Array<{ cx: number, cz: number, minX: number, minZ: number, sizeX: number, sizeZ: number, minY: number, maxY: number, lod: number, morphStart: number, morphEnd: number }>} outList
 * @param {ReturnType<typeof createQuadtreeStats>} stats
 * @param {number} [maxInstances=CDLOD_MAX_INSTANCES]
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
  maxInstances = CDLOD_MAX_INSTANCES
) {
  const nodes = tree.nodes;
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

    if (frustumLocal) {
      _scratchBox.min.set(n.minX, n.minY, n.minZ);
      _scratchBox.max.set(maxX, n.maxY, maxZ);
      if (!frustumLocal.intersectsBox(_scratchBox)) {
        culledSubtrees++;
        culledNodes += n.subtreeCount;
        continue;
      }
    }

    const canSplit = n.lod > 0 && n.childIdx >= 0 && sp + 4 <= _stack.length && active + sp + 4 <= maxInstances;

    let shouldSplit = false;
    if (canSplit) {
      const d = distToBox(camLocalX, camLocalY, camLocalZ, n.minX, n.minY, n.minZ, maxX, n.maxY, maxZ);
      shouldSplit = d < CDLOD_LOD_RANGES[n.lod - 1];
    }

    if (shouldSplit) {
      // Push children onto stack (iterative DFS, zero recursion/GC)
      _stack[sp++] = n.childIdx + 3;
      _stack[sp++] = n.childIdx + 2;
      _stack[sp++] = n.childIdx + 1;
      _stack[sp++] = n.childIdx + 0;
    } else if (active < maxInstances) {
      writeNodeSlot(outList, active, n);
      byLod[n.lod]++;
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
