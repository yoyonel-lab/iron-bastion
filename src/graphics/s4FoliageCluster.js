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
 * Summarizes a non-empty bucket of canopy trees into one cluster HLOD placement.
 * @param {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} list
 * @param {number} gx
 * @param {number} gz
 * @param {number} cellSizeM
 */
function summarizeClusterBucket(list, gx, gz, cellSizeM) {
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
    };
  }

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
    if (t.x - rx < minX) minX = t.x - rx;
    if (t.x + rx > maxX) maxX = t.x + rx;
    if (t.z - rz < minZ) minZ = t.z - rz;
    if (t.z + rz > maxZ) maxZ = t.z + rz;
    if (t.y < minY) minY = t.y;
    const top = t.y + t.sy * 1.05;
    if (top > maxTop) maxTop = top;
    sumX += t.x;
    sumY += t.y;
    sumZ += t.z;
    sumTint += t.tint;
  }

  const inv = 1 / count;
  const avgY = sumY * inv;
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const spanY = Math.max(maxTop - minY, 22);
  const sx = Math.min(spanX * 0.48, cellSizeM * 0.68);
  const sz = Math.min(spanZ * 0.48, cellSizeM * 0.68);
  const sy = Math.min(spanY * 1.25, Math.max(sx, sz) * 1.15);
  return {
    x: sumX * inv,
    y: minY + (avgY - minY) * 0.35,
    z: sumZ * inv,
    sx,
    sy,
    sz,
    ry,
    tint: sumTint * inv,
    count,
  };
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
  const clusters = [];
  for (const bucket of buckets.values()) {
    clusters.push(summarizeClusterBucket(bucket.list, bucket.gx, bucket.gz, cellSizeM));
  }
  return clusters;
}
