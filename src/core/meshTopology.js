// @ts-check
/**
 * Pure topological & geometric watertight (Closed 2-Manifold) evaluator.
 *
 * Zero Three.js runtime dependency (accepts BufferGeometry-like objects or `{ positions, indices }`).
 * Pipeline:
 *   - Stage 0 O(V + F): integer cell vertex welding (`round(coord / eps)`) + degenerate triangle sanitation
 *                       Note: cell-grid quantization welds exact duplicates (e.g. creased normals / UV seams)
 *                       deterministically; real merge distance lies in `[0, sqrt(3) * eps]` depending on cell offset.
 *   - Stage 1 O(F): half-edge manifold audit (boundary loops dM, non-manifold edges, 1-ring pinch vertices,
 *                   winding conflicts [note: deg>=3 edges inevitably induce >=1 conflict by pigeonhole],
 *                   edge-connected shells, Euler chi, genus g, signed volume V_signed)
 *   - Stage 2 O(F log F): delegated to `./meshSelfIntersection.js` (dual-tree BVH tri-tri intersection)
 */
import { detectSelfIntersections } from './meshSelfIntersection.js';

export const TOPOLOGY_CLASS = Object.freeze({
  STRICT_CLOSED_2_MANIFOLD: 'STRICT_CLOSED_2_MANIFOLD',
  TERRAIN_SKIRT_OPEN_BOTTOM: 'TERRAIN_SKIRT_OPEN_BOTTOM',
  OPEN_MANIFOLD_SHEET: 'OPEN_MANIFOLD_SHEET',
});

const DEFAULT_EPSILON = 1e-4;
const DEFAULT_AREA_EPS = 1e-7;
const ZERO_VOL_EPS = 1e-9;

function extractMeshArrays(input) {
  if (!input) return { positions: [], indices: null, rawVertices: 0, rawTris: 0 };
  const posAttr = input.attributes?.position;
  const positions = posAttr ? posAttr.array : input.positions || [];
  const rawVertices = posAttr ? posAttr.count : Math.floor((positions?.length || 0) / 3);
  const idxObj = input.index !== undefined ? input.index : input.indices;
  const indices = idxObj ? (idxObj.array ?? idxObj) : null;
  const rawTris = Math.floor((indices ? indices.length : rawVertices) / 3);
  return { positions, indices, rawVertices, rawTris };
}

/**
 * Integer-cell spatial welding (`round(coord / epsilon)`):
 * - Bit-identical duplicated vertices (creased normals, UV seams, static merges) always weld into 1 vertex.
 * - Because welding uses a uniform cell grid rather than Euclidean radius clustering, merge distance ranges
 *   from `0` (adjacent cells across a boundary) up to `sqrt(3) * epsilon` (cell diagonal).
 */
function weldVertices(positions, rawVertices, epsilon) {
  const invEps = 1 / epsilon;
  const weldMap = new Map();
  const weldedCoords = [];
  const remap = new Int32Array(rawVertices);
  let invalidVertices = 0;

  for (let i = 0; i < rawVertices; i++) {
    const o = i * 3;
    const x = positions[o];
    const y = positions[o + 1];
    const z = positions[o + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      remap[i] = -1;
      invalidVertices++;
      continue;
    }
    const key = `${Math.round(x * invEps) || 0},${Math.round(y * invEps) || 0},${Math.round(z * invEps) || 0}`;
    let wid = weldMap.get(key);
    if (wid === undefined) {
      wid = weldedCoords.length / 3;
      weldMap.set(key, wid);
      weldedCoords.push(x, y, z);
    }
    remap[i] = wid;
  }

  const weldedPos = Float64Array.from(weldedCoords);
  return { weldedPos, weldedVertexCount: weldedPos.length / 3, remap, invalidVertices };
}

function sanitizeTriangles(weldedPos, remap, indices, rawTris, areaEps) {
  const triA = new Int32Array(rawTris);
  const triB = new Int32Array(rawTris);
  const triC = new Int32Array(rawTris);
  const triOrig = new Int32Array(rawTris);
  const minCrossSq = 4 * areaEps * areaEps;
  let validTris = 0;
  let degenerateTris = 0;

  for (let t = 0; t < rawTris; t++) {
    const base = t * 3;
    const a = remap[indices ? indices[base] : base];
    const b = remap[indices ? indices[base + 1] : base + 1];
    const c = remap[indices ? indices[base + 2] : base + 2];
    if (a < 0 || b < 0 || c < 0 || a === b || b === c || c === a) {
      degenerateTris++;
      continue;
    }
    const oa = a * 3;
    const ob = b * 3;
    const oc = c * 3;
    const e1x = weldedPos[ob] - weldedPos[oa];
    const e1y = weldedPos[ob + 1] - weldedPos[oa + 1];
    const e1z = weldedPos[ob + 2] - weldedPos[oa + 2];
    const e2x = weldedPos[oc] - weldedPos[oa];
    const e2y = weldedPos[oc + 1] - weldedPos[oa + 1];
    const e2z = weldedPos[oc + 2] - weldedPos[oa + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const crSq = cx * cx + cy * cy + cz * cz;
    if (!Number.isFinite(crSq) || crSq < minCrossSq) {
      degenerateTris++;
      continue;
    }
    triA[validTris] = a;
    triB[validTris] = b;
    triC[validTris] = c;
    triOrig[validTris] = t;
    validTris++;
  }

  return {
    validTris,
    degenerateTris,
    triA: triA.subarray(0, validTris),
    triB: triB.subarray(0, validTris),
    triC: triC.subarray(0, validTris),
    triOrig: triOrig.subarray(0, validTris),
  };
}

function addHalfEdge(g, u, v, ti, stride) {
  const dirKey = u * stride + v;
  const prevDir = g.dirCount.get(dirKey) || 0;
  g.dirCount.set(dirKey, prevDir + 1);
  if (prevDir === 0) {
    g.dirFirstTri.set(dirKey, ti);
  } else {
    g.windingConflictTriFlags[ti] = 1;
    const first = g.dirFirstTri.get(dirKey);
    if (first !== undefined) g.windingConflictTriFlags[first] = 1;
  }

  const lo = u < v ? u : v;
  const hi = u < v ? v : u;
  const uKey = lo * stride + hi;
  let eid = g.undirMap.get(uKey);
  if (eid === undefined) {
    eid = g.edgeU.length;
    g.undirMap.set(uKey, eid);
    g.edgeU.push(lo);
    g.edgeV.push(hi);
    g.edgeCount.push(1);
    g.edgeFace0.push(ti);
    g.edgeFace1.push(-1);
    g.edgeDirU.push(u);
    g.edgeDirV.push(v);
    return eid;
  }
  const c = g.edgeCount[eid];
  g.edgeCount[eid] = c + 1;
  if (c === 1) {
    g.edgeFace1[eid] = ti;
  } else {
    let extra = g.extraFaces.get(eid);
    if (!extra) {
      extra = [];
      g.extraFaces.set(eid, extra);
    }
    extra.push(ti);
  }
  return eid;
}

function buildHalfEdgeGraph(triA, triB, triC, weldedVertexCount) {
  const validTris = triA.length;
  const stride = Math.max(1, weldedVertexCount);
  const g = {
    stride,
    undirMap: new Map(),
    dirCount: new Map(),
    dirFirstTri: new Map(),
    edgeU: /** @type {number[]} */ ([]),
    edgeV: /** @type {number[]} */ ([]),
    edgeDirU: /** @type {number[]} */ ([]),
    edgeDirV: /** @type {number[]} */ ([]),
    edgeCount: /** @type {number[]} */ ([]),
    edgeFace0: /** @type {number[]} */ ([]),
    edgeFace1: /** @type {number[]} */ ([]),
    extraFaces: /** @type {Map<number, number[]>} */ (new Map()),
    triEdges: new Int32Array(validTris * 3),
    windingConflictTriFlags: new Uint8Array(validTris),
  };

  for (let t = 0; t < validTris; t++) {
    const a = triA[t];
    const b = triB[t];
    const c = triC[t];
    const o = t * 3;
    g.triEdges[o] = addHalfEdge(g, a, b, t, stride);
    g.triEdges[o + 1] = addHalfEdge(g, b, c, t, stride);
    g.triEdges[o + 2] = addHalfEdge(g, c, a, t, stride);
  }

  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  let windingConflicts = 0;
  for (let eid = 0; eid < g.edgeCount.length; eid++) {
    const c = g.edgeCount[eid];
    if (c === 1) boundaryEdges++;
    else if (c > 2) nonManifoldEdges++;
  }
  for (const count of g.dirCount.values()) {
    if (count > 1) windingConflicts += count - 1;
  }
  return { ...g, edgeTotal: g.edgeCount.length, boundaryEdges, nonManifoldEdges, windingConflicts };
}

function accumulateLoopVertex(acc, weldedPos, v) {
  const o = v * 3;
  const x = weldedPos[o];
  const y = weldedPos[o + 1];
  const z = weldedPos[o + 2];
  acc.minX = Math.min(acc.minX, x);
  acc.minY = Math.min(acc.minY, y);
  acc.minZ = Math.min(acc.minZ, z);
  acc.maxX = Math.max(acc.maxX, x);
  acc.maxY = Math.max(acc.maxY, y);
  acc.maxZ = Math.max(acc.maxZ, z);
  acc.sumX += x;
  acc.sumY += y;
  acc.sumZ += z;
  acc.vertCount++;
}

function pickNextBoundaryEdge(outAdj, visited, v) {
  const nextList = outAdj.get(v);
  if (!nextList) return -1;
  for (let i = 0; i < nextList.length; i++) {
    if (!visited[nextList[i]]) return nextList[i];
  }
  return -1;
}

/**
 * Heuristic localization of a boundary loop starting at `startEid` (arbitrary branch choice at pinched boundary
 * vertices; exact boundary counts rely on `boundaryEdges` / `boundaryEdgesAboveCutoff`, not loop segmentation).
 */
function traceBoundaryLoop(graph, outAdj, visited, startEid, weldedPos) {
  const startV = graph.edgeDirU[startEid];
  let curEid = startEid;
  let curV = startV;
  let edgeCount = 0;
  const acc = {
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
    sumX: 0,
    sumY: 0,
    sumZ: 0,
    vertCount: 0,
  };

  while (curEid !== -1) {
    visited[curEid] = 1;
    edgeCount++;
    accumulateLoopVertex(acc, weldedPos, graph.edgeDirU[curEid]);
    curV = graph.edgeDirV[curEid];
    curEid = curV === startV ? -1 : pickNextBoundaryEdge(outAdj, visited, curV);
  }

  const isClosed = curV === startV;
  if (!isClosed) accumulateLoopVertex(acc, weldedPos, curV);
  return {
    edgeCount,
    isClosed,
    minX: acc.minX,
    minY: acc.minY,
    minZ: acc.minZ,
    maxX: acc.maxX,
    maxY: acc.maxY,
    maxZ: acc.maxZ,
    centroid: [acc.sumX / acc.vertCount, acc.sumY / acc.vertCount, acc.sumZ / acc.vertCount],
  };
}

function indexBoundaryEdges(graph, weldedPos, groundCutoff) {
  const outAdj = /** @type {Map<number, number[]>} */ (new Map());
  const boundaryEids = [];
  let boundaryEdgesAboveCutoff = 0;
  let maxBoundaryY = -Infinity;

  for (let eid = 0; eid < graph.edgeTotal; eid++) {
    if (graph.edgeCount[eid] !== 1) continue;
    boundaryEids.push(eid);
    const u = graph.edgeDirU[eid];
    const v = graph.edgeDirV[eid];
    const list = outAdj.get(u);
    if (list) list.push(eid);
    else outAdj.set(u, [eid]);
    const topY = Math.max(weldedPos[u * 3 + 1], weldedPos[v * 3 + 1]);
    if (topY > maxBoundaryY) maxBoundaryY = topY;
    if (groundCutoff !== null && topY > groundCutoff) boundaryEdgesAboveCutoff++;
  }
  return { outAdj, boundaryEids, boundaryEdgesAboveCutoff, maxBoundaryY };
}

function extractBoundaryLoops(graph, weldedPos, groundCutoff) {
  const { outAdj, boundaryEids, boundaryEdgesAboveCutoff, maxBoundaryY } = indexBoundaryEdges(
    graph,
    weldedPos,
    groundCutoff
  );
  const visited = new Uint8Array(graph.edgeTotal);
  const loops = [];
  for (let i = 0; i < boundaryEids.length; i++) {
    const eid = boundaryEids[i];
    if (!visited[eid]) loops.push(traceBoundaryLoop(graph, outAdj, visited, eid, weldedPos));
  }
  loops.sort((a, b) => b.edgeCount - a.edgeCount || b.maxY - a.maxY);
  return {
    boundaryLoops: loops,
    boundaryEdgesAboveCutoff,
    maxBoundaryY: boundaryEids.length > 0 ? maxBoundaryY : null,
  };
}

function ufFind(parent, x) {
  let r = x;
  while (parent[r] !== r) {
    parent[r] = parent[parent[r]];
    r = parent[r];
  }
  return r;
}

function linkFanNeighbor(neighborOwner, parent, w, localIdx) {
  const prev = neighborOwner.get(w);
  if (prev === undefined) {
    neighborOwner.set(w, localIdx);
    return 0;
  }
  const ra = ufFind(parent, prev);
  const rb = ufFind(parent, localIdx);
  if (ra === rb) return 0;
  parent[ra] = rb;
  return 1;
}

function isPinchVertex(v, headFace, nextNode, nodeTri, triA, triB, triC, neighborOwner) {
  let count = 0;
  for (let cur = headFace; cur !== -1; cur = nextNode[cur]) count++;
  if (count <= 1) return false;

  const parent = new Int32Array(count);
  for (let i = 0; i < count; i++) parent[i] = i;
  neighborOwner.clear();

  let localIdx = 0;
  let components = count;
  for (let cur = headFace; cur !== -1; cur = nextNode[cur], localIdx++) {
    const t = nodeTri[cur];
    const a = triA[t];
    const b = triB[t];
    const c = triC[t];
    components -= linkFanNeighbor(neighborOwner, parent, a === v ? b : a, localIdx);
    components -= linkFanNeighbor(neighborOwner, parent, c === v ? b : c, localIdx);
  }
  return components > 1;
}

function findPinchVertices(triA, triB, triC, weldedVertexCount) {
  const validTris = triA.length;
  const head = new Int32Array(weldedVertexCount).fill(-1);
  const nextNode = new Int32Array(validTris * 3);
  const nodeTri = new Int32Array(validTris * 3);
  let ptr = 0;

  for (let t = 0; t < validTris; t++) {
    const verts = [triA[t], triB[t], triC[t]];
    for (let k = 0; k < 3; k++) {
      const v = verts[k];
      nodeTri[ptr] = t;
      nextNode[ptr] = head[v];
      head[v] = ptr++;
    }
  }

  const pinchIds = [];
  const neighborOwner = new Map();
  let usedVertices = 0;
  for (let v = 0; v < weldedVertexCount; v++) {
    if (head[v] === -1) continue;
    usedVertices++;
    if (isPinchVertex(v, head[v], nextNode, nodeTri, triA, triB, triC, neighborOwner)) pinchIds.push(v);
  }
  return { pinchIds, usedVertices };
}

function enqueueFace(f, faceShell, shellId, queue) {
  if (f >= 0 && faceShell[f] === -1) {
    faceShell[f] = shellId;
    queue.push(f);
  }
}

function enqueueEdgeNeighbors(graph, eid, faceShell, shellId, queue) {
  enqueueFace(graph.edgeFace0[eid], faceShell, shellId, queue);
  enqueueFace(graph.edgeFace1[eid], faceShell, shellId, queue);
  if (graph.edgeCount[eid] <= 2) return;
  const extra = graph.extraFaces.get(eid);
  if (!extra) return;
  for (let i = 0; i < extra.length; i++) enqueueFace(extra[i], faceShell, shellId, queue);
}

function triSignedVol6(weldedPos, a, b, c, ox, oy, oz) {
  const oa = a * 3;
  const ob = b * 3;
  const oc = c * 3;
  const ax = weldedPos[oa] - ox;
  const ay = weldedPos[oa + 1] - oy;
  const az = weldedPos[oa + 2] - oz;
  const bx = weldedPos[ob] - ox;
  const by = weldedPos[ob + 1] - oy;
  const bz = weldedPos[ob + 2] - oz;
  const cx = weldedPos[oc] - ox;
  const cy = weldedPos[oc + 1] - oy;
  const cz = weldedPos[oc + 2] - oz;
  return ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
}

function stampOnce(stamp, idx, shellId) {
  if (stamp[idx] === shellId) return 0;
  stamp[idx] = shellId;
  return 1;
}

function recordShellVertex(vertStamp, isPinchVert, v, shellId, acc) {
  if (!stampOnce(vertStamp, v, shellId)) return;
  acc.vCount++;
  if (isPinchVert[v]) acc.pinchVertices++;
}

function recordShellEdge(graph, edgeStamp, eid, shellId, acc) {
  if (!stampOnce(edgeStamp, eid, shellId)) return;
  acc.eCount++;
  const ec = graph.edgeCount[eid];
  if (ec === 1) acc.boundaryEdges++;
  else if (ec > 2) acc.nonManifoldEdges++;
}

function traceShell(seed, shellId, ctx) {
  const { triA, triB, triC, weldedPos, graph, faceShell, vertStamp, edgeStamp, isPinchVert } = ctx;
  faceShell[seed] = shellId;
  const queue = [seed];
  const ox = weldedPos[triA[seed] * 3];
  const oy = weldedPos[triA[seed] * 3 + 1];
  const oz = weldedPos[triA[seed] * 3 + 2];
  const acc = {
    vCount: 0,
    eCount: 0,
    boundaryEdges: 0,
    nonManifoldEdges: 0,
    pinchVertices: 0,
    windingConflictFaces: 0,
    vol6: 0,
  };

  for (let qHead = 0; qHead < queue.length; qHead++) {
    const t = queue[qHead];
    const a = triA[t];
    const b = triB[t];
    const c = triC[t];
    recordShellVertex(vertStamp, isPinchVert, a, shellId, acc);
    recordShellVertex(vertStamp, isPinchVert, b, shellId, acc);
    recordShellVertex(vertStamp, isPinchVert, c, shellId, acc);
    acc.windingConflictFaces += graph.windingConflictTriFlags[t];
    acc.vol6 += triSignedVol6(weldedPos, a, b, c, ox, oy, oz);
    const eo = t * 3;
    for (let k = 0; k < 3; k++) {
      const eid = graph.triEdges[eo + k];
      recordShellEdge(graph, edgeStamp, eid, shellId, acc);
      enqueueEdgeNeighbors(graph, eid, faceShell, shellId, queue);
    }
  }

  const faceCount = queue.length;
  const euler = acc.vCount - acc.eCount + faceCount;
  const isClosed = acc.boundaryEdges === 0;
  const isClosedOrientable = isClosed && acc.nonManifoldEdges === 0 && acc.windingConflictFaces === 0;
  const isClosedManifold = isClosedOrientable && acc.pinchVertices === 0;
  const genus = isClosedManifold && (2 - euler) % 2 === 0 && 2 - euler >= 0 ? (2 - euler) / 2 : null;
  const signedVolume = isClosed ? acc.vol6 / 6 : 0;
  return {
    queue,
    shell: {
      id: shellId,
      vertices: acc.vCount,
      edges: acc.eCount,
      faces: faceCount,
      boundaryEdges: acc.boundaryEdges,
      nonManifoldEdges: acc.nonManifoldEdges,
      pinchVertices: acc.pinchVertices,
      euler,
      genus,
      isClosed,
      signedVolume,
      isInverted: isClosedOrientable && signedVolume < -ZERO_VOL_EPS,
      isZeroVolume: isClosedOrientable && Math.abs(signedVolume) <= ZERO_VOL_EPS,
    },
  };
}

function extractShells(triA, triB, triC, weldedPos, graph, pinchIds) {
  const validTris = triA.length;
  const faceShell = new Int32Array(validTris).fill(-1);
  const isPinchVert = new Uint8Array(weldedPos.length / 3);
  for (let i = 0; i < pinchIds.length; i++) isPinchVert[pinchIds[i]] = 1;
  const ctx = {
    triA,
    triB,
    triC,
    weldedPos,
    graph,
    faceShell,
    vertStamp: new Int32Array(weldedPos.length / 3).fill(-1),
    edgeStamp: new Int32Array(graph.edgeTotal).fill(-1),
    isPinchVert,
  };
  const shells = [];
  const invertedTriFlags = new Uint8Array(validTris);
  let invertedShells = 0;
  let zeroVolumeShells = 0;
  let totalSignedVolume = 0;

  for (let seed = 0; seed < validTris; seed++) {
    if (faceShell[seed] !== -1) continue;
    const { queue, shell } = traceShell(seed, shells.length, ctx);
    if (shell.isClosed) totalSignedVolume += shell.signedVolume;
    if (shell.isInverted) {
      invertedShells++;
      for (let i = 0; i < queue.length; i++) invertedTriFlags[queue[i]] = 1;
    }
    if (shell.isZeroVolume) zeroVolumeShells++;
    shells.push(shell);
  }
  return { shells, invertedShells, zeroVolumeShells, totalSignedVolume, invertedTriFlags };
}

function buildOverlayBuffers(graph, weldedPos, pinchIds, triOrig, invertedTriFlags, selfHitFlags) {
  const bCoords = [];
  const nmCoords = [];
  for (let eid = 0; eid < graph.edgeTotal; eid++) {
    const c = graph.edgeCount[eid];
    if (c !== 1 && c <= 2) continue;
    const ou = graph.edgeU[eid] * 3;
    const ov = graph.edgeV[eid] * 3;
    const target = c === 1 ? bCoords : nmCoords;
    target.push(
      weldedPos[ou],
      weldedPos[ou + 1],
      weldedPos[ou + 2],
      weldedPos[ov],
      weldedPos[ov + 1],
      weldedPos[ov + 2]
    );
  }
  const pinchCoords = new Float32Array(pinchIds.length * 3);
  for (let i = 0; i < pinchIds.length; i++) {
    const ov = pinchIds[i] * 3;
    pinchCoords[i * 3] = weldedPos[ov];
    pinchCoords[i * 3 + 1] = weldedPos[ov + 1];
    pinchCoords[i * 3 + 2] = weldedPos[ov + 2];
  }
  const windingTris = [];
  const selfTris = [];
  for (let t = 0; t < triOrig.length; t++) {
    if (graph.windingConflictTriFlags[t] || invertedTriFlags[t]) windingTris.push(triOrig[t]);
    if (selfHitFlags && selfHitFlags[t]) selfTris.push(triOrig[t]);
  }
  return {
    boundaryEdgeCoords: Float32Array.from(bCoords),
    nonManifoldEdgeCoords: Float32Array.from(nmCoords),
    pinchVertexCoords: pinchCoords,
    windingConflictTriIndices: Int32Array.from(windingTris),
    selfIntersectingTriIndices: Int32Array.from(selfTris),
  };
}

function buildEmptyReport(
  rawVertices,
  weldedVertices,
  invalidVertices,
  rawTris,
  degenerateTris,
  checkSelfIntersections,
  collectGeometry
) {
  return {
    rawVertices,
    weldedVertices,
    usedVertices: 0,
    invalidVertices,
    rawTris,
    validTris: 0,
    degenerateTris,
    edgeCount: 0,
    groundCutoff: null,
    boundaryEdges: 0,
    boundaryEdgesAboveCutoff: 0,
    maxBoundaryY: null,
    boundaryLoops: [],
    nonManifoldEdges: 0,
    pinchVertices: 0,
    windingConflicts: 0,
    shellCount: 0,
    shells: [],
    euler: 0,
    genus: null,
    signedVolume: 0,
    invertedShells: 0,
    zeroVolumeShells: 0,
    isClosed: false,
    isManifold: true,
    isOriented: true,
    isWatertight: false,
    selfIntersectionChecked: checkSelfIntersections,
    selfIntersectingPairs: 0,
    selfIntersectionCrossingPairs: 0,
    selfIntersectionCoplanarPairs: 0,
    selfIntersectingTris: 0,
    overlay: collectGeometry
      ? {
          boundaryEdgeCoords: new Float32Array(0),
          nonManifoldEdgeCoords: new Float32Array(0),
          pinchVertexCoords: new Float32Array(0),
          windingConflictTriIndices: new Int32Array(0),
          selfIntersectingTriIndices: new Int32Array(0),
        }
      : null,
  };
}

/**
 * Analyzes topological & geometric watertightness of a triangle mesh.
 * @param {any} input BufferGeometry-like object or `{ positions, indices }`
 * @param {object} [options]
 * @param {number} [options.epsilon=1e-4] Spatial welding tolerance (meters)
 * @param {number} [options.areaEps=1e-7] Minimum valid triangle area (m^2)
 * @param {boolean} [options.checkSelfIntersections=true] Run Stage 2 BVH tri-tri self-intersection pass
 * @param {number | null} [options.groundCutoff=null] Optional Y elevation threshold for open-bottom skirts
 * @param {boolean} [options.collectGeometry=false] Emit flat typed buffers for 3D debug overlays
 */
export function analyzeMeshTopology(
  input,
  {
    epsilon = DEFAULT_EPSILON,
    areaEps = DEFAULT_AREA_EPS,
    checkSelfIntersections = true,
    groundCutoff = null,
    collectGeometry = false,
  } = {}
) {
  const { positions, indices, rawVertices, rawTris } = extractMeshArrays(input);
  const w = weldVertices(positions, rawVertices, epsilon);
  const s = sanitizeTriangles(w.weldedPos, w.remap, indices, rawTris, areaEps);
  if (s.validTris === 0) {
    return buildEmptyReport(
      rawVertices,
      w.weldedVertexCount,
      w.invalidVertices,
      rawTris,
      s.degenerateTris,
      checkSelfIntersections,
      collectGeometry
    );
  }

  const graph = buildHalfEdgeGraph(s.triA, s.triB, s.triC, w.weldedVertexCount);
  const boundary = extractBoundaryLoops(graph, w.weldedPos, groundCutoff);
  const { pinchIds, usedVertices } = findPinchVertices(s.triA, s.triB, s.triC, w.weldedVertexCount);
  const shellData = extractShells(s.triA, s.triB, s.triC, w.weldedPos, graph, pinchIds);
  const selfData = checkSelfIntersections
    ? detectSelfIntersections(s.triA, s.triB, s.triC, w.weldedPos, epsilon)
    : null;

  const isClosed = graph.boundaryEdges === 0;
  const isManifold = graph.nonManifoldEdges === 0 && pinchIds.length === 0;
  const isOriented =
    graph.windingConflicts === 0 && shellData.invertedShells === 0 && shellData.zeroVolumeShells === 0;

  return {
    rawVertices,
    weldedVertices: w.weldedVertexCount,
    usedVertices,
    invalidVertices: w.invalidVertices,
    rawTris,
    validTris: s.validTris,
    degenerateTris: s.degenerateTris,
    edgeCount: graph.edgeTotal,
    groundCutoff,
    boundaryEdges: graph.boundaryEdges,
    boundaryEdgesAboveCutoff: boundary.boundaryEdgesAboveCutoff,
    maxBoundaryY: boundary.maxBoundaryY,
    boundaryLoops: boundary.boundaryLoops,
    nonManifoldEdges: graph.nonManifoldEdges,
    pinchVertices: pinchIds.length,
    windingConflicts: graph.windingConflicts,
    shellCount: shellData.shells.length,
    shells: shellData.shells,
    euler: usedVertices - graph.edgeTotal + s.validTris,
    genus: shellData.shells.length === 1 ? shellData.shells[0].genus : null,
    signedVolume: shellData.totalSignedVolume,
    invertedShells: shellData.invertedShells,
    zeroVolumeShells: shellData.zeroVolumeShells,
    isClosed,
    isManifold,
    isOriented,
    isWatertight: isClosed && isManifold && isOriented,
    selfIntersectionChecked: checkSelfIntersections,
    selfIntersectingPairs: selfData ? selfData.crossingPairs + selfData.coplanarPairs : 0,
    selfIntersectionCrossingPairs: selfData ? selfData.crossingPairs : 0,
    selfIntersectionCoplanarPairs: selfData ? selfData.coplanarPairs : 0,
    selfIntersectingTris: selfData ? selfData.intersectingTris : 0,
    overlay: collectGeometry
      ? buildOverlayBuffers(
          graph,
          w.weldedPos,
          pinchIds,
          s.triOrig,
          shellData.invertedTriFlags,
          selfData ? selfData.triHitFlags : null
        )
      : null,
  };
}

/**
 * Evaluates a topology report against an asset-class policy (3-class declarative registry).
 * @param {ReturnType<typeof analyzeMeshTopology>} report
 * @param {{ assetClass: string, groundCutoff?: number | null }} policy
 */
export function evaluateTopologyPolicy(report, { assetClass, groundCutoff = null }) {
  const checks = [
    [report.validTris === 0, 'empty_mesh'],
    [report.degenerateTris > 0, `degenerateTris=${report.degenerateTris}`],
    [report.nonManifoldEdges > 0, `nonManifoldEdges=${report.nonManifoldEdges}`],
    [report.pinchVertices > 0, `pinchVertices=${report.pinchVertices}`],
    [report.windingConflicts > 0, `windingConflicts=${report.windingConflicts}`],
  ];

  if (assetClass === TOPOLOGY_CLASS.STRICT_CLOSED_2_MANIFOLD) {
    checks.push(
      [report.boundaryEdges > 0, `boundaryEdges=${report.boundaryEdges}`],
      [report.invertedShells > 0, `invertedShells=${report.invertedShells}`],
      [report.zeroVolumeShells > 0, `zeroVolumeShells=${report.zeroVolumeShells}`]
    );
  } else if (assetClass === TOPOLOGY_CLASS.TERRAIN_SKIRT_OPEN_BOTTOM) {
    const effectiveCutoff = groundCutoff !== null ? groundCutoff : (report.groundCutoff ?? null);
    const hasMatchingCutoff = effectiveCutoff !== null && report.groundCutoff === effectiveCutoff;
    const above = hasMatchingCutoff ? report.boundaryEdgesAboveCutoff : report.boundaryEdges;
    checks.push(
      [report.invertedShells > 0, `invertedShells=${report.invertedShells}`],
      [above > 0, `boundaryEdgesAboveCutoff=${above}`]
    );
  }

  const violations = checks.filter(([bad]) => bad).map(([, msg]) => String(msg));
  const topologicalPass = violations.length === 0;
  const geometricPass = !report.selfIntersectionChecked || report.selfIntersectingPairs === 0;
  return {
    assetClass,
    topologicalPass,
    geometricPass,
    pass: topologicalPass && geometricPass,
    violations,
  };
}
