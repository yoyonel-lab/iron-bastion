// @ts-check
/**
 * Zero-GC 4-level hierarchical Quadtree for Sector 04 foliage streaming.
 * Aligns a 16×16 (256 leaf, 341 total flat node) grid directly to S4_TERRAIN_HALF_X/Z
 * with exact per-cell tightened 3D AABBs, iterative DFS frustum culling,
 * conservative LOD distance bounds (dMin / dMax), and 256-bit mask dirty-skip
 * partial GPU buffer uploads (`gl.bufferSubData` on active prefix only).
 * @module graphics/s4FoliageQuadtree
 */
import * as THREE from 'three';
import {
  S4_TERRAIN_HALF_X,
  S4_TERRAIN_HALF_Z,
  S4_TERRAIN_SIZE_X,
  S4_TERRAIN_SIZE_Z,
} from './s4TerrainQuadtree.js';

export const FOLIAGE_QT_GRID = 16;
export const FOLIAGE_QT_CELLS = FOLIAGE_QT_GRID * FOLIAGE_QT_GRID; // 256
export const FOLIAGE_QT_NODES = 1 + 4 + 16 + 64 + FOLIAGE_QT_CELLS; // 341
export const FOLIAGE_QT_MASK_WORDS = 8; // 8 × 32 = 256 leaf cells

const _scratchBox = new THREE.Box3();
const _dfsStack = new Int32Array(2048);
const _nextMask = new Uint32Array(128);
const _sortOrder = new Int32Array(4096);
const _defaultSelectStats = { visibleCells: 0, culledSubtrees: 0, culledCells: 0 };
const DEFAULT_FOLIAGE_BOUNDS = {
  halfX: S4_TERRAIN_HALF_X,
  halfZ: S4_TERRAIN_HALF_Z,
  sizeX: S4_TERRAIN_SIZE_X,
  sizeZ: S4_TERRAIN_SIZE_Z,
};

/**
 * Selects a power-of-2 foliage grid resolution keeping physical cell sizes bounded
 * as islands scale (`16` for ≤2800 m, `32` for ≤5600 m, `64` for >5600 m at `targetCellM=175`).
 * @param {number} sizeX
 * @param {number} sizeZ
 * @param {number} [targetCellM=175]
 * @returns {16 | 32 | 64}
 */
export function resolveFoliageGridSize(sizeX, sizeZ, targetCellM = 175) {
  const maxSpan = Math.max(sizeX, sizeZ);
  if (maxSpan <= targetCellM * 16) return 16;
  if (maxSpan <= targetCellM * 32) return 32;
  return 64;
}

/**
 * Clamps an integer cell index into `[0, grid - 1]`.
 * @param {number} v
 * @param {number} grid
 */
function clampCell(v, grid) {
  return v < 0 ? 0 : v >= grid ? grid - 1 : v;
}

/**
 * Distance from point `(px, py, pz)` to closest point on an axis-aligned box.
 * @param {number} px
 * @param {number} py
 * @param {number} pz
 * @param {number} minX
 * @param {number} minY
 * @param {number} minZ
 * @param {number} maxX
 * @param {number} maxY
 * @param {number} maxZ
 */
function distToBox(px, py, pz, minX, minY, minZ, maxX, maxY, maxZ) {
  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dy = py < minY ? minY - py : py > maxY ? py - maxY : 0;
  const dz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Distance from point `(px, py, pz)` to farthest corner of an axis-aligned box.
 * @param {number} px
 * @param {number} py
 * @param {number} pz
 * @param {number} minX
 * @param {number} minY
 * @param {number} minZ
 * @param {number} maxX
 * @param {number} maxY
 * @param {number} maxZ
 */
function distToBoxFarthest(px, py, pz, minX, minY, minZ, maxX, maxY, maxZ) {
  const dx = Math.max(Math.abs(px - minX), Math.abs(px - maxX));
  const dy = Math.max(Math.abs(py - minY), Math.abs(py - maxY));
  const dz = Math.max(Math.abs(pz - minZ), Math.abs(pz - maxZ));
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Expands a single AABB slot in-place from a source node index.
 * @param {ReturnType<typeof allocHierarchyArrays>} h
 * @param {number} dst
 * @param {number} src
 */
function expandBoundsFromNode(h, dst, src) {
  if (h.nodeMinX[src] < h.nodeMinX[dst]) h.nodeMinX[dst] = h.nodeMinX[src];
  if (h.nodeMinY[src] < h.nodeMinY[dst]) h.nodeMinY[dst] = h.nodeMinY[src];
  if (h.nodeMinZ[src] < h.nodeMinZ[dst]) h.nodeMinZ[dst] = h.nodeMinZ[src];
  if (h.nodeMaxX[src] > h.nodeMaxX[dst]) h.nodeMaxX[dst] = h.nodeMaxX[src];
  if (h.nodeMaxY[src] > h.nodeMaxY[dst]) h.nodeMaxY[dst] = h.nodeMaxY[src];
  if (h.nodeMaxZ[src] > h.nodeMaxZ[dst]) h.nodeMaxZ[dst] = h.nodeMaxZ[src];
}

/**
 * Allocates flat typed arrays for a `totalNodes`-node quadtree hierarchy.
 * @param {number} totalNodes
 */
function allocHierarchyArrays(totalNodes) {
  const nodeFirstChild = new Int32Array(totalNodes);
  const nodeLeafCell = new Int32Array(totalNodes);
  nodeFirstChild.fill(-1);
  nodeLeafCell.fill(-1);
  return {
    nodeMinX: new Float32Array(totalNodes),
    nodeMinY: new Float32Array(totalNodes),
    nodeMinZ: new Float32Array(totalNodes),
    nodeMaxX: new Float32Array(totalNodes),
    nodeMaxY: new Float32Array(totalNodes),
    nodeMaxZ: new Float32Array(totalNodes),
    nodeTotalCount: new Int32Array(totalNodes),
    nodeNonEmptyLeaves: new Int32Array(totalNodes),
    nodeFirstChild,
    nodeLeafCell,
  };
}

/**
 * Propagates tightened leaf cell bounds bottom-up into the flat quadtree hierarchy.
 * @param {Float32Array} leafMinX
 * @param {Float32Array} leafMinY
 * @param {Float32Array} leafMinZ
 * @param {Float32Array} leafMaxX
 * @param {Float32Array} leafMaxY
 * @param {Float32Array} leafMaxZ
 * @param {Int32Array} cellCount
 * @param {number} grid
 * @param {number} totalNodes
 */
function buildFlatHierarchy(
  leafMinX,
  leafMinY,
  leafMinZ,
  leafMaxX,
  leafMaxY,
  leafMaxZ,
  cellCount,
  grid,
  totalNodes
) {
  const h = allocHierarchyArrays(totalNodes);
  let nextFree = 1;

  const mergeChildren = (nIdx, fc) => {
    h.nodeMinX[nIdx] = Infinity;
    h.nodeMinY[nIdx] = Infinity;
    h.nodeMinZ[nIdx] = Infinity;
    h.nodeMaxX[nIdx] = -Infinity;
    h.nodeMaxY[nIdx] = -Infinity;
    h.nodeMaxZ[nIdx] = -Infinity;
    let total = 0;
    let nonEmpty = 0;
    for (let k = 0; k < 4; k++) {
      const ci = fc + k;
      if (h.nodeTotalCount[ci] === 0) continue;
      total += h.nodeTotalCount[ci];
      nonEmpty += h.nodeNonEmptyLeaves[ci];
      expandBoundsFromNode(h, nIdx, ci);
    }
    h.nodeTotalCount[nIdx] = total;
    h.nodeNonEmptyLeaves[nIdx] = nonEmpty;
  };

  const fillNode = (nIdx, gx0, gz0, span) => {
    if (span === 1) {
      const c = gz0 * grid + gx0;
      const cnt = cellCount[c];
      h.nodeLeafCell[nIdx] = c;
      h.nodeTotalCount[nIdx] = cnt;
      h.nodeNonEmptyLeaves[nIdx] = cnt > 0 ? 1 : 0;
      if (cnt > 0) {
        h.nodeMinX[nIdx] = leafMinX[c];
        h.nodeMinY[nIdx] = leafMinY[c];
        h.nodeMinZ[nIdx] = leafMinZ[c];
        h.nodeMaxX[nIdx] = leafMaxX[c];
        h.nodeMaxY[nIdx] = leafMaxY[c];
        h.nodeMaxZ[nIdx] = leafMaxZ[c];
      }
      return;
    }
    const half = span >> 1;
    const fc = nextFree;
    nextFree += 4;
    h.nodeFirstChild[nIdx] = fc;
    fillNode(fc + 0, gx0, gz0, half);
    fillNode(fc + 1, gx0 + half, gz0, half);
    fillNode(fc + 2, gx0, gz0 + half, half);
    fillNode(fc + 3, gx0 + half, gz0 + half, half);
    mergeChildren(nIdx, fc);
  };

  fillNode(0, 0, 0, grid);
  return h;
}

/**
 * Counts populated bits in two 32-bit cell mask words.
 * @param {number} word
 */
function popcount32(word) {
  let v = word | 0;
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

/**
 * Creates a reusable dirty-check bitmask state object for `compactLayerToInstancedMesh`.
 * @param {number} [maskWords=FOLIAGE_QT_MASK_WORDS] Number of 32-bit words (`(grid * grid) >>> 5`).
 */
export function createLayerBitmask(maskWords = FOLIAGE_QT_MASK_WORDS) {
  return {
    words: new Uint32Array(maskWords),
    initialized: false,
    activeCount: 0,
    uploaded: false,
  };
}

/**
 * Counts total populated cell bits inside a layer bitmask.
 * @param {Uint32Array} words
 */
export function countMaskBits(words) {
  let total = 0;
  for (let i = 0; i < words.length; i++) total += popcount32(words[i]);
  return total;
}

/**
 * Checks whether the first `wordCount` words of two bitmasks are identical.
 * @param {Uint32Array} a
 * @param {Uint32Array} b
 * @param {number} wordCount
 */
function masksEqual(a, b, wordCount) {
  for (let i = 0; i < wordCount; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Expands leaf cell `c` AABB using padded item bounds.
 * @param {{ minX: Float32Array, minY: Float32Array, minZ: Float32Array, maxX: Float32Array, maxY: Float32Array, maxZ: Float32Array }} lb
 * @param {number} c
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} padDown
 * @param {number} padUp
 * @param {number} padXZ
 */
function expandLeafBox(lb, c, x, y, z, padDown, padUp, padXZ) {
  if (x - padXZ < lb.minX[c]) lb.minX[c] = x - padXZ;
  if (y - padDown < lb.minY[c]) lb.minY[c] = y - padDown;
  if (z - padXZ < lb.minZ[c]) lb.minZ[c] = z - padXZ;
  if (x + padXZ > lb.maxX[c]) lb.maxX[c] = x + padXZ;
  if (y + padUp > lb.maxY[c]) lb.maxY[c] = y + padUp;
  if (z + padXZ > lb.maxZ[c]) lb.maxZ[c] = z + padXZ;
}

/**
 * Builds a contiguous, cell-packed 4-level spatial foliage layer (`16×16 = 256` leaves, `341` nodes).
 *
 * @template {{ x: number, y: number, z: number }} T
 * @param {T[]} items Source foliage instances in local island coordinates.
 * @param {(item: T, matOut: Float32Array, matOff: number, colOut: Float32Array, colOff: number, colAltOut: Float32Array | null, colAltOff: number) => void} writeMatrixAndColor
 * @param {number} [cellPadY=0] Vertical crown height padding added to each item's AABB maxY (meters).
 * @param {number} [cellPadXZ=0] Horizontal crown radius padding added to each item's AABB XZ (meters).
 * @param {boolean} [hasAltColors=false] Allocate a second parallel RGB source array (e.g. palm fronds vs trunk).
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds] Optional world XZ domain bounds for scale-invariant islands.
 */
export function buildFoliageSpatialLayer(
  items,
  writeMatrixAndColor,
  cellPadY = 0,
  cellPadXZ = 0,
  hasAltColors = false,
  bounds = DEFAULT_FOLIAGE_BOUNDS
) {
  const grid = resolveFoliageGridSize(bounds.sizeX, bounds.sizeZ);
  const cellTotal = grid * grid;
  const maskWords = cellTotal >>> 5;
  const totalNodes = (4 * cellTotal - 1) / 3;
  const n = items.length;
  const cellCount = new Int32Array(cellTotal);
  const cellOffset = new Int32Array(cellTotal);
  const cursor = new Int32Array(cellTotal);
  const itemCells = new Int32Array(n);

  const halfX = bounds.halfX;
  const halfZ = bounds.halfZ;
  const invSizeX = grid / bounds.sizeX;
  const invSizeZ = grid / bounds.sizeZ;
  for (let i = 0; i < n; i++) {
    const it = items[i];
    const cx = clampCell(Math.floor((it.x + halfX) * invSizeX), grid);
    const cz = clampCell(Math.floor((it.z + halfZ) * invSizeZ), grid);
    const c = cz * grid + cx;
    itemCells[i] = c;
    cellCount[c]++;
  }

  let running = 0;
  const nonEmptyMask = new Uint32Array(maskWords);
  for (let c = 0; c < cellTotal; c++) {
    cellOffset[c] = running;
    cursor[c] = running;
    running += cellCount[c];
    if (cellCount[c] > 0) nonEmptyMask[c >>> 5] |= 1 << (c & 31);
  }

  const srcMatrices = new Float32Array(n * 16);
  const srcColors = new Float32Array(n * 3);
  const srcColorsAlt = hasAltColors ? new Float32Array(n * 3) : null;
  const lb = {
    minX: new Float32Array(cellTotal).fill(Infinity),
    minY: new Float32Array(cellTotal).fill(Infinity),
    minZ: new Float32Array(cellTotal).fill(Infinity),
    maxX: new Float32Array(cellTotal).fill(-Infinity),
    maxY: new Float32Array(cellTotal).fill(-Infinity),
    maxZ: new Float32Array(cellTotal).fill(-Infinity),
  };
  const padDown = cellPadY > 0 ? 1 : 0;

  for (let i = 0; i < n; i++) {
    const it = items[i];
    const c = itemCells[i];
    const dst = cursor[c]++;
    writeMatrixAndColor(it, srcMatrices, dst * 16, srcColors, dst * 3, srcColorsAlt, dst * 3);
    expandLeafBox(lb, c, it.x, it.y, it.z, padDown, cellPadY, cellPadXZ);
  }

  const hierarchy = buildFlatHierarchy(
    lb.minX,
    lb.minY,
    lb.minZ,
    lb.maxX,
    lb.maxY,
    lb.maxZ,
    cellCount,
    grid,
    totalNodes
  );
  return {
    gridSize: grid,
    cellTotal,
    maskWords,
    totalItems: n,
    totalNodes,
    nonEmptyCells: hierarchy.nodeNonEmptyLeaves[0],
    nonEmptyMask,
    cellOffset,
    cellCount,
    srcMatrices,
    srcColors,
    srcColorsAlt,
    ...hierarchy,
  };
}

/**
 * Pushes non-empty children of `fc` onto `_dfsStack` and returns the updated stack pointer.
 * @param {Int32Array} nodeTotalCount
 * @param {number} fc
 * @param {number} sp
 */
function pushNonEmptyChildren(nodeTotalCount, fc, sp) {
  for (let k = 3; k >= 0; k--) {
    if (nodeTotalCount[fc + k] > 0) _dfsStack[sp++] = fc + k;
  }
  return sp;
}

/**
 * Sifts element `root` down in a max-heap over `order[0..heapSize)` keyed by `dMin[order[i]]`.
 * @param {Int32Array} order
 * @param {Float32Array} dMin
 * @param {number} root
 * @param {number} heapSize
 */
function siftDownDMin(order, dMin, root, heapSize) {
  let i = root;
  const key = order[i];
  const keyDist = dMin[key];
  while (true) {
    let child = (i << 1) + 1;
    if (child >= heapSize) break;
    if (child + 1 < heapSize && dMin[order[child + 1]] > dMin[order[child]]) child++;
    if (dMin[order[child]] <= keyDist) break;
    order[i] = order[child];
    i = child;
  }
  order[i] = key;
}

/**
 * Zero-GC ascending front-to-back sort of matched visible cell slots by `dMin`.
 * Uses insertion sort for `count <= 32` and iterative heapsort for `count > 32`.
 * @param {Int32Array} order
 * @param {Float32Array} dMin
 * @param {number} count
 */
function sortMatchedOrderByDMin(order, dMin, count) {
  if (count <= 1) return;
  if (count <= 32) {
    for (let i = 1; i < count; i++) {
      const key = order[i];
      const keyDist = dMin[key];
      let j = i - 1;
      while (j >= 0 && dMin[order[j]] > keyDist) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = key;
    }
    return;
  }
  for (let i = (count >> 1) - 1; i >= 0; i--) siftDownDMin(order, dMin, i, count);
  for (let end = count - 1; end > 0; end--) {
    const maxSlot = order[0];
    order[0] = order[end];
    order[end] = maxSlot;
    siftDownDMin(order, dMin, 0, end);
  }
}

/**
 * Performs zero-GC iterative DFS frustum culling across the 341-node foliage quadtree.
 * Outputs visible non-empty leaf cell indices and exact `[dMin, dMax]` AABB distances.
 *
 * @param {ReturnType<typeof buildFoliageSpatialLayer>} tree
 * @param {number} camLocalX
 * @param {number} camLocalY
 * @param {number} camLocalZ
 * @param {{ intersectsBox: (box: THREE.Box3) => boolean } | null} frustumLocal
 * @param {Int32Array} outCellIndices Capacity >= 256.
 * @param {Float32Array} outCellDMin Capacity >= 256.
 * @param {Float32Array} outCellDMax Capacity >= 256.
 * @param {{ visibleCells: number, culledSubtrees: number, culledCells: number }} [outStats]
 * @returns {{ visibleCells: number, culledSubtrees: number, culledCells: number }}
 */
export function selectFoliageCells(
  tree,
  camLocalX,
  camLocalY,
  camLocalZ,
  frustumLocal,
  outCellIndices,
  outCellDMin,
  outCellDMax,
  outStats = _defaultSelectStats
) {
  let visibleCells = 0;
  let culledSubtrees = 0;
  let culledCells = 0;
  const { nodeMinX, nodeMinY, nodeMinZ, nodeMaxX, nodeMaxY, nodeMaxZ } = tree;
  let sp = tree.nodeTotalCount[0] > 0 ? 1 : 0;
  _dfsStack[0] = 0;

  while (sp > 0) {
    const nIdx = _dfsStack[--sp];
    const x0 = nodeMinX[nIdx],
      y0 = nodeMinY[nIdx],
      z0 = nodeMinZ[nIdx];
    const x1 = nodeMaxX[nIdx],
      y1 = nodeMaxY[nIdx],
      z1 = nodeMaxZ[nIdx];
    if (frustumLocal) {
      _scratchBox.min.set(x0, y0, z0);
      _scratchBox.max.set(x1, y1, z1);
      if (!frustumLocal.intersectsBox(_scratchBox)) {
        culledSubtrees++;
        culledCells += tree.nodeNonEmptyLeaves[nIdx];
        continue;
      }
    }
    const fc = tree.nodeFirstChild[nIdx];
    if (fc >= 0) {
      sp = pushNonEmptyChildren(tree.nodeTotalCount, fc, sp);
      continue;
    }
    outCellIndices[visibleCells] = tree.nodeLeafCell[nIdx];
    outCellDMin[visibleCells] = distToBox(camLocalX, camLocalY, camLocalZ, x0, y0, z0, x1, y1, z1);
    outCellDMax[visibleCells] = distToBoxFarthest(camLocalX, camLocalY, camLocalZ, x0, y0, z0, x1, y1, z1);
    visibleCells++;
  }

  outStats.visibleCells = visibleCells;
  outStats.culledSubtrees = culledSubtrees;
  outStats.culledCells = culledCells;
  return outStats;
}

/**
 * Flags a single InstancedBufferAttribute for partial GPU upload (`gl.bufferSubData` on active prefix).
 * @param {THREE.InstancedBufferAttribute | null} attr
 * @param {number} floatCount
 */
function markPartialUpload(attr, floatCount) {
  if (!attr || floatCount <= 0) return;
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, floatCount);
  attr.needsUpdate = true;
}

/**
 * Copies visible cells matching `[minRange, maxRange]` into a single target InstancedMesh.
 * @param {ReturnType<typeof buildFoliageSpatialLayer>} layer
 * @param {THREE.InstancedMesh} inst
 * @param {Float32Array} colSrc
 * @param {Int32Array} visIndices
 * @param {Float32Array} visDMin
 * @param {Float32Array} visDMax
 * @param {number} visCount
 * @param {number} minRange
 * @param {number} maxRange
 */
function copyCellsToMesh(layer, inst, colSrc, visIndices, visDMin, visDMax, visCount, minRange, maxRange) {
  const matDst = /** @type {Float32Array} */ (inst.instanceMatrix.array);
  const colAttr = inst.instanceColor;
  const colDst = colAttr ? /** @type {Float32Array} */ (colAttr.array) : null;
  let matchCount = 0;
  for (let k = 0; k < visCount; k++) {
    if (visDMax[k] < minRange || visDMin[k] > maxRange) continue;
    _sortOrder[matchCount++] = k;
  }
  sortMatchedOrderByDMin(_sortOrder, visDMin, matchCount);
  const maxCap = inst.instanceMatrix.count;
  let writeCount = 0;
  for (let m = 0; m < matchCount; m++) {
    if (writeCount >= maxCap) break;
    const c = visIndices[_sortOrder[m]];
    const off = layer.cellOffset[c];
    const cnt = layer.cellCount[c];
    if (cnt <= 0) continue;
    const take = Math.min(cnt, maxCap - writeCount);
    matDst.set(layer.srcMatrices.subarray(off * 16, (off + take) * 16), writeCount * 16);
    if (colDst) colDst.set(colSrc.subarray(off * 3, (off + take) * 3), writeCount * 3);
    writeCount += take;
  }
  inst.count = writeCount;
  inst.visible = writeCount > 0;
  inst.frustumCulled = false;
  markPartialUpload(inst.instanceMatrix, writeCount * 16);
  markPartialUpload(colAttr, writeCount * 3);
  return writeCount;
}

/**
 * Copies contiguous slices of cells matching `[minRange, maxRange]` into target InstancedMesh(es),
 * skipping all CPU copies and GPU uploads when the 256-bit cell visibility mask is unchanged.
 *
 * @param {ReturnType<typeof buildFoliageSpatialLayer>} layer
 * @param {Int32Array} visIndices
 * @param {Float32Array} visDMin
 * @param {Float32Array} visDMax
 * @param {number} visCount
 * @param {number} minRange
 * @param {number} maxRange
 * @param {THREE.InstancedMesh[]} targetMeshes
 * @param {{ words: Uint32Array, initialized: boolean, activeCount: number, uploaded: boolean }} prevMask
 * @param {(Float32Array | null)[]} [colorSources] Optional per-target color source arrays.
 * @returns {{ words: Uint32Array, initialized: boolean, activeCount: number, uploaded: boolean }}
 */
export function compactLayerToInstancedMesh(
  layer,
  visIndices,
  visDMin,
  visDMax,
  visCount,
  minRange,
  maxRange,
  targetMeshes,
  prevMask,
  colorSources
) {
  const wordCount = layer.maskWords ?? prevMask.words.length;
  for (let i = 0; i < wordCount; i++) _nextMask[i] = 0;
  for (let k = 0; k < visCount; k++) {
    if (visDMax[k] < minRange || visDMin[k] > maxRange) continue;
    const c = visIndices[k];
    _nextMask[c >>> 5] |= 1 << (c & 31);
  }
  if (prevMask.initialized && masksEqual(_nextMask, prevMask.words, wordCount)) {
    prevMask.uploaded = false;
    return prevMask;
  }
  let activeCount = 0;
  for (let m = 0; m < targetMeshes.length; m++) {
    const colSrc = colorSources?.[m] ?? (m === 0 ? layer.srcColors : layer.srcColorsAlt || layer.srcColors);
    activeCount = copyCellsToMesh(
      layer,
      targetMeshes[m],
      colSrc,
      visIndices,
      visDMin,
      visDMax,
      visCount,
      minRange,
      maxRange
    );
  }
  for (let i = 0; i < wordCount; i++) prevMask.words[i] = _nextMask[i];
  prevMask.initialized = true;
  prevMask.activeCount = activeCount;
  prevMask.uploaded = true;
  return prevMask;
}
