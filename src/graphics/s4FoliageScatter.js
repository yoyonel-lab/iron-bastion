// @ts-check
/**
 * Scale-invariant deterministic vegetation scatterers for Sector 04 (1× through 5×+).
 * Uses physical-meter jittered grids and an O(1) spatial hash bucket map for palm spacing
 * — zero hardcoded shoreline curves, zero fixed bounds clamps, and zero instance caps.
 * @module graphics/s4FoliageScatter
 */
import { DEFAULT_S4_TERRAIN_BOUNDS } from './s4TerrainQuadtree.js';

/**
 * Checks whether `(x, z)` sits inside the central beach/cirque flight corridor.
 * Corridor Z thresholds scale proportionally to `bounds.halfZ`.
 * @param {number} x
 * @param {number} z
 * @param {number} beachClearHalf
 * @param {number} canyonClearHalf
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 */
export function isInFlightCorridor(x, z, beachClearHalf, canyonClearHalf, bounds = DEFAULT_S4_TERRAIN_BOUNDS) {
  const beachZ = bounds.halfZ * (475 / 1200);
  const canyonZ = bounds.halfZ * (40 / 1200);
  if (z > beachZ) return Math.abs(x) < beachClearHalf;
  if (z > canyonZ) return Math.abs(x) < canyonClearHalf;
  return false;
}

/**
 * Creates a lightweight O(1) 2D spatial hash for linear-time minimum-distance checks.
 * Uses integer bucket keys `(cx + 32768) * 65536 + (cz + 32768)` (zero string allocations).
 * @param {number} cellSize
 */
function createSpatialHash(cellSize) {
  /** @type {Map<number, Array<{x:number,z:number}>>} */
  const buckets = new Map();
  const inv = 1 / cellSize;
  const keyOf = (cx, cz) => (cx + 32768) * 65536 + (cz + 32768);

  const isTooClose = (x, z, minDist2) => {
    const cx = Math.floor(x * inv);
    const cz = Math.floor(z * inv);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = buckets.get(keyOf(cx + dx, cz + dz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const ox = list[i].x - x;
          const oz = list[i].z - z;
          if (ox * ox + oz * oz < minDist2) return true;
        }
      }
    }
    return false;
  };

  const insert = (p) => {
    const k = keyOf(Math.floor(p.x * inv), Math.floor(p.z * inv));
    let list = buckets.get(k);
    if (!list) {
      list = [];
      buckets.set(k, list);
    }
    list.push(p);
  };

  return { isTooClose, insert };
}

/**
 * Generates randomized palm transform matching Far Cry 6 height, girth, yaw, and lean rules.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {boolean} isHeroEdge
 * @param {boolean} isYoung
 * @param {() => number} rng
 */
function createPalmPlacement(x, y, z, isHeroEdge, isYoung, rng) {
  let height;
  if (isYoung) height = 4.5 + rng() * 4.0;
  else if (isHeroEdge) height = 13.0 + rng() * 8.2;
  else height = 10.6 + rng() * 10.8;
  const girth = height * (isYoung ? 1.05 + rng() * 0.2 : 0.9 + rng() * 0.22);
  const toCenterYaw = x > 0 ? Math.PI * 0.86 : Math.PI * 0.14;
  const oceanYaw = Math.PI * 0.5 + (rng() - 0.5) * 1.15;
  const ry = rng() < 0.62 ? oceanYaw : toCenterYaw + (rng() - 0.5) * 0.75;
  const lean = rng() < 0.85 ? 0.01 + rng() * 0.06 : 0.09 + rng() * 0.06;
  return { x, y: y - 0.35, z, sx: girth, sy: height, sz: girth, ry, lean, tint: rng() };
}

/**
 * Places 1–2 grove companions and an occasional young sapling around a primary tall palm.
 * @param {number} jx
 * @param {number} jz
 * @param {boolean} isHeroEdge
 * @param {() => number} rng
 * @param {(x: number, z: number, hero: boolean, young: boolean) => boolean} tryPlace
 */
function placePalmGrove(jx, jz, isHeroEdge, rng, tryPlace) {
  const companions = 1 + (rng() < 0.48 ? 1 : 0);
  for (let m = 0; m < companions; m++) {
    const ang = rng() * Math.PI * 2;
    const dist = 4.2 + rng() * 10.5;
    tryPlace(jx + Math.cos(ang) * dist, jz + Math.sin(ang) * dist, isHeroEdge, false);
  }
  if (rng() < 0.34) {
    const ang = rng() * Math.PI * 2;
    const dist = 2.6 + rng() * 5.8;
    tryPlace(jx + Math.cos(ang) * dist, jz + Math.sin(ang) * dist, false, true);
  }
}

/**
 * Populates organic scale-invariant coconut palm groves across full island `bounds`.
 * Scans a deterministic physical-meter jittered grid (`SP = 24 m`) with an O(1) `12 m`
 * spatial hash, placing 1–2 grove companions + occasional young saplings around tall palms.
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 * @param {Array<{x:number,y:number,z:number,r:number}>} contactAoCollector
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 */
export function scatterCoconutPalms(sampleHeight, rng, contactAoCollector, bounds = DEFAULT_S4_TERRAIN_BOUNDS) {
  /** @type {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,lean:number,tint:number}>} */
  const palms = [];
  const hash = createSpatialHash(12);
  const heroEdgeZ = bounds.halfZ * (300 / 1200);

  const tryPlace = (x, z, isHeroEdge, isYoung) => {
    if (isInFlightCorridor(x, z, 18.0, 30.0, bounds)) return false;
    const h = sampleHeight(x, z);
    const minY = isYoung ? 4.2 : 2.9;
    if (!h || h.y < minY || h.y > 17.5 || h.ny < 0.7) return false;
    const minDist2 = isYoung ? 6.2 : isHeroEdge ? 14 : 11;
    if (hash.isTooClose(x, z, minDist2)) return false;
    const p = createPalmPlacement(x, h.y, z, isHeroEdge, isYoung, rng);
    palms.push(p);
    hash.insert(p);
    if (h.y < 12.0 && !isYoung) {
      contactAoCollector.push({ x, y: h.y, z, r: 3.8 + rng() * 2.4 });
    }
    return true;
  };

  const SP = 54;
  const xStart = -bounds.halfX + SP * 0.5;
  const xEnd = bounds.halfX - SP * 0.5;
  const zStart = -bounds.halfZ + SP * 0.5;
  const zEnd = bounds.halfZ - SP * 0.5;

  for (let z = zStart; z <= zEnd; z += SP) {
    for (let x = xStart; x <= xEnd; x += SP) {
      const jx = x + (rng() - 0.5) * SP * 0.78;
      const jz = z + (rng() - 0.5) * SP * 0.78;
      const isHeroEdge = Math.abs(jx) < 75 && jz > heroEdgeZ;
      if (!tryPlace(jx, jz, isHeroEdge, false)) continue;
      placePalmGrove(jx, jz, isHeroEdge, rng, tryPlace);
    }
  }
  return palms;
}

/**
 * Populates dense overlapping coastal fern/broadleaf bush clusters hugging palm roots,
 * rock outcrops, and a scale-invariant `18 m` coastal back-berm physical grid.
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 * @param {Array<{x:number,y:number,z:number}>} palms
 * @param {Array<{x:number,y:number,z:number,sx:number}>} rockAnchors
 * @param {Array<{x:number,y:number,z:number,r:number}>} contactAoCollector
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 */
export function scatterCoastalBushes(
  sampleHeight,
  rng,
  palms,
  rockAnchors,
  contactAoCollector,
  bounds = DEFAULT_S4_TERRAIN_BOUNDS
) {
  /** @type {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} */
  const bushes = [];
  const tryPlace = (x, z, scaleMin, scaleMax, addAo, nearAnchor) => {
    const h = sampleHeight(x, z);
    const minY = nearAnchor ? 5.0 : 5.2;
    if (!h || h.y < minY || h.y > 19.0 || h.ny < 0.62) return false;
    if (isInFlightCorridor(x, z, 20.0, 26.0, bounds)) return false;
    const s = (scaleMin + rng() * (scaleMax - scaleMin)) * 1.42;
    bushes.push({
      x,
      y: h.y - 0.22,
      z,
      sx: s * (0.95 + rng() * 0.38),
      sy: s * (0.78 + rng() * 0.44),
      sz: s * (0.95 + rng() * 0.38),
      ry: rng() * Math.PI * 2,
      tint: rng(),
    });
    if (addAo && h.y < 10.5) {
      contactAoCollector.push({ x, y: h.y, z, r: s * 1.45 });
    }
    return true;
  };

  for (let i = 0; i < palms.length; i++) {
    const p = palms[i];
    const count = i % 3 === 0 ? 2 : 1;
    for (let j = 0; j < count; j++) {
      const ang = rng() * Math.PI * 2;
      const dist = 0.8 + rng() * 4.2;
      tryPlace(p.x + Math.cos(ang) * dist, p.z + Math.sin(ang) * dist, 1.9, 3.8, j === 0 && i % 2 === 0, true);
    }
  }

  for (let i = 0; i < rockAnchors.length; i++) {
    const r = rockAnchors[i];
    const ang = rng() * Math.PI * 2;
    const dist = Math.min(5.0, r.sx * (0.75 + rng() * 0.65) + 0.6);
    tryPlace(r.x + Math.cos(ang) * dist, r.z + Math.sin(ang) * dist, 1.5, 3.0, i % 3 === 0, true);
  }

  const SP = 38;
  const xStart = -bounds.halfX + SP * 0.5;
  const xEnd = bounds.halfX - SP * 0.5;
  const zStart = -bounds.halfZ + SP * 0.5;
  const zEnd = bounds.halfZ - SP * 0.5;
  let cellIdx = 0;
  for (let z = zStart; z <= zEnd; z += SP) {
    for (let x = xStart; x <= xEnd; x += SP) {
      const jx = x + (rng() - 0.5) * SP * 0.82;
      const jz = z + (rng() - 0.5) * SP * 0.82;
      if (tryPlace(jx, jz, 2.3, 4.9, cellIdx % 5 === 0, false)) cellIdx++;
    }
  }
  return bushes;
}

/**
 * Populates feathery coastal dune grass tufts scaling directly from valid coastal anchors
 * (`1–2` tufts per eligible anchor where `y in [5.0, 12.5]`, `ny >= 0.68`, zero fixed cap).
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 * @param {Array<{x:number,y:number,z:number}>} anchors
 */
export function scatterDuneGrass(sampleHeight, rng, anchors) {
  /** @type {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} */
  const grass = [];
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const tufts = rng() < 0.25 ? 2 : 1;
    for (let t = 0; t < tufts; t++) {
      const ang = rng() * Math.PI * 2;
      const dist = 0.6 + rng() * 4.4;
      const x = a.x + Math.cos(ang) * dist;
      const z = a.z + Math.sin(ang) * dist;
      const h = sampleHeight(x, z);
      if (!h || h.y < 5.0 || h.y > 12.5 || h.ny < 0.68) continue;
      const s = 1.25 + rng() * 1.45;
      grass.push({
        x,
        y: h.y - 0.1,
        z,
        sx: s * (0.9 + rng() * 0.35),
        sy: s * (0.82 + rng() * 0.52),
        sz: s * (0.9 + rng() * 0.35),
        ry: rng() * Math.PI * 2,
        tint: rng(),
      });
    }
  }
  return grass;
}

/**
 * Populates puffy 3D rainforest canopy trees using a deterministic scale-invariant
 * physical-meter jittered grid (`26 m` spacing) across full island `bounds`.
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 */
export function scatterCirqueCanopy(sampleHeight, rng, bounds = DEFAULT_S4_TERRAIN_BOUNDS) {
  /** @type {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} */
  const trees = [];
  const SP = 26;
  const xStart = -bounds.halfX + SP * 0.5;
  const xEnd = bounds.halfX - SP * 0.5;
  const zStart = -bounds.halfZ + SP * 0.5;
  const zEnd = bounds.halfZ - SP * 0.5;
  for (let z = zStart; z <= zEnd; z += SP) {
    for (let x = xStart; x <= xEnd; x += SP) {
      const jx = x + (rng() - 0.5) * SP * 0.72;
      const jz = z + (rng() - 0.5) * SP * 0.72;
      if (isInFlightCorridor(jx, jz, 24.0, 34.0, bounds)) continue;
      const h = sampleHeight(jx, jz);
      if (!h || h.y < 9.0 || h.y > 220.0 || h.ny < 0.56) continue;
      const s = (11.5 + rng() * 12.5) * 1.38;
      trees.push({
        x: jx,
        y: h.y - s * 0.22,
        z: jz,
        sx: s * (0.95 + rng() * 0.42),
        sy: s * (0.68 + rng() * 0.34),
        sz: s * (0.95 + rng() * 0.42),
        ry: rng() * Math.PI * 2,
        tint: rng(),
      });
    }
  }
  return trees;
}
