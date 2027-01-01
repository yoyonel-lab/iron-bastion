// @ts-check
/**
 * Pure, deterministic, scale-invariant spatial clustering for Sector 04 far rainforest canopy HLOD.
 * Groups canopy trees into physical-meter cells (`cellSizeM = 85 m` by default) so one multi-tree
 * billboard card (`S4_Cirque_Canopy_Cluster_LOD2`) stands in for `~7–9` trees beyond `1,520 m`.
 * @module graphics/s4FoliageCluster
 */

export const S4_CANOPY_CLUSTER_CELL_M = 85;

/**
 * Deterministic unsigned 32-bit cell hash mapped to `[0, 2π)`.
 * @param {number} gx
 * @param {number} gz
 */
function deterministicCellYaw(gx, gz) {
  const h = (Math.imul(gx, 73856093) ^ Math.imul(gz, 19349663)) >>> 0;
  return (h / 4294967296) * Math.PI * 2;
}

/**
 * Computes axis-aligned bounds and averages for a multi-tree bucket.
 * @param {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} list
 */
function computeBucketBounds(list) {
  const count = list.length;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let minY = Infinity;
  let maxTop = -Infinity;
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let sumTint = 0;
  for (let i = 0; i < count; i++) {
    const t = list[i];
    const rx = t.sx * 0.85;
    const rz = t.sz * 0.85;
    minX = Math.min(minX, t.x - rx);
    maxX = Math.max(maxX, t.x + rx);
    minZ = Math.min(minZ, t.z - rz);
    maxZ = Math.max(maxZ, t.z + rz);
    minY = Math.min(minY, t.y);
    maxTop = Math.max(maxTop, t.y + t.sy * 1.05);
    sumX += t.x;
    sumY += t.y;
    sumZ += t.z;
    sumTint += t.tint;
  }
  const inv = 1 / count;
  return {
    minY,
    avgY: sumY * inv,
    spanX: maxX - minX,
    spanZ: maxZ - minZ,
    spanY: Math.max(maxTop - minY, 22),
    cx: sumX * inv,
    cz: sumZ * inv,
    tint: sumTint * inv,
  };
}

/**
 * Summarizes a non-empty bucket of canopy trees into one cluster HLOD placement.
 * @param {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} list
 * @param {number} gx
 * @param {number} gz
 * @param {number} cellSizeM
 * @param {boolean} [applyDensity=false]
 */
function summarizeClusterBucket(list, gx, gz, cellSizeM, applyDensity = false) {
  const count = list.length;
  const ry = deterministicCellYaw(gx, gz);
  if (count === 1) {
    const t = list[0];
    return {
      x: t.x,
      y: t.y,
      z: t.z,
      sx: t.sx * 1.15,
      sy: t.sy * 1.45,
      sz: t.sz * 1.15,
      ry,
      tint: t.tint,
      count: 1,
      ...(applyDensity ? { densityFactor: 0.65 } : {}),
    };
  }
  const b = computeBucketBounds(list);
  const baseSx = Math.min(b.spanX * 0.48, cellSizeM * 0.68);
  const baseSz = Math.min(b.spanZ * 0.48, cellSizeM * 0.68);
  const baseSy = Math.min(b.spanY * 1.25, Math.max(baseSx, baseSz) * 1.15);
  const densityFactor = Math.max(0.65, Math.min(1.18, Math.sqrt(count / 7)));
  return {
    x: b.cx,
    y: b.minY + (b.avgY - b.minY) * 0.35,
    z: b.cz,
    sx: applyDensity ? baseSx * densityFactor : baseSx,
    sy: applyDensity ? baseSy * (0.82 + 0.18 * densityFactor) : baseSy,
    sz: applyDensity ? baseSz * densityFactor : baseSz,
    ry,
    tint: b.tint,
    count,
    ...(applyDensity ? { densityFactor } : {}),
  };
}

/**
 * Buckets canopy trees by deterministic physical-meter cells.
 * @param {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} trees
 * @param {number} cellSizeM
 */
function bucketCanopyTrees(trees, cellSizeM) {
  if (!Number.isFinite(cellSizeM) || cellSizeM <= 0) {
    throw new RangeError(`buildCanopyClusters requires finite positive cellSizeM, got ${cellSizeM}`);
  }
  /** @type {Map<string, { gx: number, gz: number, list: typeof trees }>} */
  const buckets = new Map();
  for (let i = 0; i < trees.length; i++) {
    const t = trees[i];
    const gx = Math.floor(t.x / cellSizeM);
    const gz = Math.floor(t.z / cellSizeM);
    const key = `${gx},${gz}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { gx, gz, list: [] };
      buckets.set(key, bucket);
    }
    bucket.list.push(t);
  }
  return buckets;
}

/**
 * Partitions canopy trees into density-scaled HLOD clusters (`count >= minClusterCount`)
 * and isolated `soloTrees` (`count < minClusterCount`) so sparse ridges never render fake 7-tree blobs.
 *
 * @param {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} trees
 * @param {number} [cellSizeM=S4_CANOPY_CLUSTER_CELL_M]
 * @param {number} [minClusterCount=3]
 */
export function partitionCanopyClusters(trees, cellSizeM = S4_CANOPY_CLUSTER_CELL_M, minClusterCount = 3) {
  const buckets = bucketCanopyTrees(trees, cellSizeM);
  const clusters = [];
  const soloTrees = [];
  for (const bucket of buckets.values()) {
    if (bucket.list.length < minClusterCount) {
      for (let i = 0; i < bucket.list.length; i++) soloTrees.push(bucket.list[i]);
    } else {
      clusters.push(summarizeClusterBucket(bucket.list, bucket.gx, bucket.gz, cellSizeM, true));
    }
  }
  return { clusters, soloTrees };
}

/**
 * Groups canopy trees into deterministic physical-meter HLOD cluster placements.
 * Works identically for any island world extent (`2800×2400`, `8400×7200`, etc.).
 *
 * @param {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} trees
 * @param {number} [cellSizeM=S4_CANOPY_CLUSTER_CELL_M]
 * @returns {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number,count:number}>}
 */
export function buildCanopyClusters(trees, cellSizeM = S4_CANOPY_CLUSTER_CELL_M) {
  const buckets = bucketCanopyTrees(trees, cellSizeM);
  const clusters = [];
  for (const bucket of buckets.values()) {
    clusters.push(summarizeClusterBucket(bucket.list, bucket.gx, bucket.gz, cellSizeM, false));
  }
  return clusters;
}
