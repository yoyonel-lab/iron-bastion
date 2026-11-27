import * as THREE from 'three';
import { ST4D_VIEW, projectPoint } from './st4dModel.js';
import { createMaterialLibrary } from '../../../../src/graphics/materials.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z, CORRIDOR_SPAN, spawnCorridorScenery } from '../../../../src/entities/scenery.js';
import { spawnCanyonScenery } from '../../../../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../../../../src/entities/jungleScenery.js';
import { extractSectorTriangleScene } from '../../../../src/graphics/giSceneExtractor.js';
import { buildCurvilinearProbeLattice, auditLatticeAgainstTriangles } from '../../../../src/graphics/giProbeBaker.js';
import { TRI_FLAG_SOLID } from '../../../../src/core/triangleBvh.js';

const { timeUnitsPerSecond: TS, hw: HW, hh: HH } = ST4D_VIEW;

let _sharedMats = null;
const _sectorGiCache = new Map();

function getHeadlessNullTextures() {
  return {
    rockMap: null,
    rockNormalMap: null,
    rockHeightMap: null,
    rockOrmhMap: null,
    armorMap: null,
    armorNormalMap: null,
    armorHeightMap: null,
    armorOrmhMap: null,
    armorRoughMap: null,
    oceanNormalMap: null,
    oceanFoamMap: null,
    foliageMap: null,
    foliageNormalMap: null,
    foliageHeightMap: null,
    foliageOrmhMap: null,
    barkMap: null,
    barkOrmhMap: null,
    boaScaleMap: null,
    boaScaleNormalMap: null,
    boaScaleHeightMap: null,
    boaScaleOrmhMap: null,
  };
}

function getSectorOptionAData(level) {
  const lvl = level || 1;
  if (_sectorGiCache.has(lvl)) return _sectorGiCache.get(lvl);

  if (!_sharedMats) _sharedMats = createMaterialLibrary(getHeadlessNullTextures(), { value: 0 });
  const root = new THREE.Group();
  const list =
    lvl === 1
      ? spawnCorridorScenery(root, _sharedMats)
      : lvl === 2
        ? spawnCanyonScenery(root, _sharedMats)
        : spawnJungleScenery(root, _sharedMats, null, null);
  const bvhScene = extractSectorTriangleScene(list, { level: lvl, floorY: lvl === 3 ? 14.0 : 0 });
  const lattice = buildCurvilinearProbeLattice(bvhScene, { resolveTriangles: true });
  const audit = auditLatticeAgainstTriangles(lattice, bvhScene, { rays: 24 });

  // Count canonical BVH leaves overlapping Ω (|x| <= 28, y <= 23, cz in [-310, +45))
  const omegaLeaves = collectCanonicalOmegaBvhLeaves(bvhScene.bvh);
  const canonicalEmitters = bvhScene.emissiveEmitters.filter(
    (e) => e.z >= CORRIDOR_MIN_Z && e.z < CORRIDOR_MAX_Z
  );

  const entry = { bvhScene, lattice, audit, omegaLeaves, canonicalEmitters };
  _sectorGiCache.set(lvl, entry);
  return entry;
}

function wrapS(s) {
  return ((s % CORRIDOR_SPAN) + CORRIDOR_SPAN) % CORRIDOR_SPAN;
}

function scrollToTimeAndFrame(p1Frames, targetS) {
  let lo = 0;
  let hi = p1Frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((p1Frames[mid].scrollZ ?? 0) < targetS) lo = mid + 1;
    else hi = mid;
  }
  const i1 = Math.min(p1Frames.length - 1, Math.max(1, lo));
  const f0 = p1Frames[i1 - 1];
  const f1 = p1Frames[i1];
  const s0 = f0.scrollZ ?? 0;
  const s1 = f1.scrollZ ?? s0;
  const u = s1 > s0 ? Math.min(1, Math.max(0, (targetS - s0) / (s1 - s0))) : 0;
  return {
    t: f0.t + (f1.t - f0.t) * u,
    floorY: (f0.floorY || 0) + ((f1.floorY || 0) - (f0.floorY || 0)) * u,
    fr: u < 0.5 ? f0 : f1,
  };
}

function addLineSegments(group, verts, colorHex, opacity, clipPlanes, applyAbDimming, abUniforms) {
  if (verts.length < 6) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  const mat = applyAbDimming(
    new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      depthWrite: false,
      clippingPlanes: clipPlanes,
    }),
    abUniforms
  );
  group.add(new THREE.LineSegments(geo, mat));
}

function collectCanonicalOmegaBvhLeaves(bvh) {
  const leaves = [];
  const { nodeCount, isLeaf, bounds } = bvh;
  for (let i = 0; i < nodeCount; i++) {
    if (!isLeaf[i]) continue;
    const o = i * 6;
    const minX = bounds[o];
    const minY = bounds[o + 1];
    const minZ = bounds[o + 2];
    const maxX = bounds[o + 3];
    const maxY = bounds[o + 4];
    const maxZ = bounds[o + 5];
    const cz = 0.5 * (minZ + maxZ);
    if (cz < CORRIDOR_MIN_Z || cz >= CORRIDOR_MAX_Z) continue;
    if (maxX < -28 || minX > 28 || minY > 23.5) continue;
    leaves.push([minX, minY, minZ, maxX, maxY, maxZ]);
  }
  return leaves;
}

function pushBoxWireframeEdges(verts, x0, y0, z0, x1, y1, z1) {
  // 12 AABB edges (24 vertices)
  verts.push(
    x0, y0, z0, x1, y0, z0,
    x1, y0, z0, x1, y0, z1,
    x1, y0, z1, x0, y0, z1,
    x0, y0, z1, x0, y0, z0,
    x0, y1, z0, x1, y1, z0,
    x1, y1, z0, x1, y1, z1,
    x1, y1, z1, x0, y1, z1,
    x0, y1, z1, x0, y1, z0,
    x0, y0, z0, x0, y1, z0,
    x1, y0, z0, x1, y1, z0,
    x1, y0, z1, x1, y1, z1,
    x0, y0, z1, x0, y1, z1
  );
}

function buildCanonicalRealMeshGeo(tris, bindings, scaleZ) {
  const { bx, by } = bindings;
  const cx = 0.5 * (bx.min + bx.max);
  const w2 = 0.5 * (bx.max - bx.min) || 26;
  const cy = 0.5 * (by.min + by.max);
  const h2 = 0.5 * (by.max - by.min) || 9.15;
  const mapX = (x) => ((x - cx) / w2) * HW;
  const mapY = (y) => ((y - cy) / h2) * HH;

  const pos = [];
  const col = [];
  const cTmp = new THREE.Color();
  for (let i = 0; i < tris.count; i++) {
    if (!(tris.flags[i] & TRI_FLAG_SOLID)) continue;
    const o = i * 3;
    const ax = tris.v0[o];
    const ay = tris.v0[o + 1];
    const az = tris.v0[o + 2];
    const bx0 = tris.v1[o];
    const by0 = tris.v1[o + 1];
    const bz0 = tris.v1[o + 2];
    const cx0 = tris.v2[o];
    const cy0 = tris.v2[o + 1];
    const cz0 = tris.v2[o + 2];
    const centX = (ax + bx0 + cx0) / 3;
    const centZ = (az + bz0 + cz0) / 3;
    if (centZ < CORRIDOR_MIN_Z || centZ >= CORRIDOR_MAX_Z) continue;
    if (Math.abs(centX) > 34) continue;

    // Swap v1/v2 because mapping wz = -z * scaleZ flips handedness along Z
    pos.push(
      mapX(ax), mapY(ay), -az * scaleZ,
      mapX(cx0), mapY(cy0), -cz0 * scaleZ,
      mapX(bx0), mapY(by0), -bz0 * scaleZ
    );
    // Boost dark linear albedos slightly for crisp readability in the dark ST4D viewport
    cTmp.setRGB(tris.albedo[o], tris.albedo[o + 1], tris.albedo[o + 2]).convertLinearToSRGB();
    const r = Math.min(1, cTmp.r * 0.85 + 0.12);
    const g = Math.min(1, cTmp.g * 0.85 + 0.14);
    const b = Math.min(1, cTmp.b * 0.85 + 0.18);
    col.push(r, g, b, r, g, b, r, g, b);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

function scrollToTimeExtrap(p1Frames, targetS, cruiseSpeed) {
  const fFirst = p1Frames[0];
  const fLast = p1Frames[p1Frames.length - 1];
  const sFirst = fFirst.scrollZ ?? 0;
  const sLast = fLast.scrollZ ?? sFirst;
  if (targetS <= sFirst) return fFirst.t + (targetS - sFirst) / cruiseSpeed;
  if (targetS >= sLast) return fLast.t + (targetS - sLast) / cruiseSpeed;
  return scrollToTimeAndFrame(p1Frames, targetS).t;
}

function estimateCruiseSpeed(p1Frames) {
  const n = Math.min(p1Frames.length - 1, 20);
  if (n < 1) return 72.0;
  const ds = (p1Frames[n].scrollZ ?? 0) - (p1Frames[0].scrollZ ?? 0);
  const dt = p1Frames[n].t - p1Frames[0].t;
  return dt > 0.01 && ds > 0.1 ? ds / dt : 72.0;
}

function buildBvhDebugLayer({
  data,
  p1Frames,
  repere,
  bindings,
  clipPlanes,
  abUniforms,
  applyAbDimming,
}) {
  const group = new THREE.Group();
  group.name = 'giBvhDebug';
  const sMin = p1Frames[0].scrollZ ?? 0;
  const sMax = p1Frames[p1Frames.length - 1].scrollZ ?? sMin;
  const t0 = p1Frames[0].t;
  const tEnd = p1Frames[p1Frames.length - 1].t;
  const cruiseSpeed = estimateCruiseSpeed(p1Frames);
  const baseScaleZ = TS / cruiseSpeed;

  const p1ClipPlanes = [
    ...clipPlanes,
    new THREE.Plane(new THREE.Vector3(0, 0, 1), -(t0 * TS - 0.05)),
    new THREE.Plane(new THREE.Vector3(0, 0, -1), tEnd * TS + 0.05),
  ];

  const minCycle = Math.floor((sMin - 60) / CORRIDOR_SPAN);
  const maxCycle = Math.floor((sMax + 60) / CORRIDOR_SPAN);

  // 1. Real Three.js triangle meshes (1 single InstancedMesh aligned per-cycle via exact scrollZ->t)
  if (repere === 'plane') {
    const triGeo = buildCanonicalRealMeshGeo(data.bvhScene.bvh.tris, bindings, baseScaleZ);
    const cycleTransforms = [];
    for (let cyc = minCycle; cyc <= maxCycle; cyc++) {
      const cycS = cyc * CORRIDOR_SPAN;
      const tA = scrollToTimeExtrap(p1Frames, cycS, cruiseSpeed);
      const tB = scrollToTimeExtrap(p1Frames, cycS + CORRIDOR_SPAN, cruiseSpeed);
      const cycScaleZ = ((tB - tA) * TS) / CORRIDOR_SPAN;
      cycleTransforms.push({ cycS, wzOff: tA * TS, zRatio: cycScaleZ / baseScaleZ });
    }
    if (triGeo.attributes.position.count > 0 && cycleTransforms.length > 0) {
      const mat = applyAbDimming(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          vertexColors: true,
          roughness: 0.72,
          metalness: 0.15,
          transparent: true,
          opacity: 0.42,
          side: THREE.DoubleSide,
          depthWrite: false,
          clippingPlanes: p1ClipPlanes,
        }),
        abUniforms
      );
      const inst = new THREE.InstancedMesh(triGeo, mat, cycleTransforms.length);
      const m4 = new THREE.Matrix4();
      for (let i = 0; i < cycleTransforms.length; i++) {
        const ct = cycleTransforms[i];
        m4.makeScale(1, 1, ct.zRatio);
        m4.setPosition(0, 0, ct.wzOff);
        inst.setMatrixAt(i, m4);
      }
      inst.instanceMatrix.needsUpdate = true;
      group.add(inst);
    }

    // 2. BVH Leaf AABBs overlapping Ω (exact scrollZ->t per leaf edge, zero drift during braking)
    const { bx, by } = bindings;
    const cx = 0.5 * (bx.min + bx.max);
    const w2 = 0.5 * (bx.max - bx.min) || 26;
    const cy = 0.5 * (by.min + by.max);
    const h2 = 0.5 * (by.max - by.min) || 9.15;
    const mapX = (x) => ((x - cx) / w2) * HW;
    const mapY = (y) => ((y - cy) / h2) * HH;
    const leafVerts = [];
    for (let i = 0; i < cycleTransforms.length; i++) {
      const cycS = cycleTransforms[i].cycS;
      for (let k = 0; k < data.omegaLeaves.length; k++) {
        const b = data.omegaLeaves[k];
        const sA = cycS - b[5];
        const sB = cycS - b[2];
        if (sB < sMin - 5 || sA > sMax + 5) continue;
        const zA = scrollToTimeExtrap(p1Frames, sA, cruiseSpeed) * TS;
        const zB = scrollToTimeExtrap(p1Frames, sB, cruiseSpeed) * TS;
        pushBoxWireframeEdges(leafVerts, mapX(b[0]), mapY(b[1]), zA, mapX(b[3]), mapY(b[4]), zB);
      }
    }
    addLineSegments(group, leafVerts, 0x34d399, 0.34, p1ClipPlanes, applyAbDimming, abUniforms);
  }

  // 3. Real HDR Emissive Emitters (hdrFlare, hdrStrobe, cabinLantern)
  const emRendered = [];
  for (let cyc = Math.floor(sMin / CORRIDOR_SPAN); cyc <= Math.floor(sMax / CORRIDOR_SPAN); cyc++) {
    for (let i = 0; i < data.canonicalEmitters.length; i++) {
      const em = data.canonicalEmitters[i];
      const absS = cyc * CORRIDOR_SPAN + wrapS(-em.z);
      if (absS < sMin || absS > sMax) continue;
      const sample = scrollToTimeAndFrame(p1Frames, absS);
      const p = projectPoint(em.x, sample.floorY + em.y, 0, sample.fr, repere, bindings);
      if (!p) continue;
      const maxC = Math.max(em.r, em.g, em.b, 1e-4);
      emRendered.push({
        wx: p.nx * HW,
        wy: p.ny * HH,
        wz: sample.t * TS,
        r: Math.max(0.55, Math.min(1.4, em.radius * 0.65)),
        cr: em.r / maxC,
        cg: em.g / maxC,
        cb: em.b / maxC,
      });
    }
  }

  if (emRendered.length) {
    const coreGeo = new THREE.SphereGeometry(1, 10, 8);
    const coreMat = applyAbDimming(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
        side: THREE.DoubleSide,
        clippingPlanes: clipPlanes,
      }),
      abUniforms
    );
    const haloGeo = new THREE.SphereGeometry(1, 10, 8);
    const haloMat = applyAbDimming(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
        side: THREE.DoubleSide,
        clippingPlanes: clipPlanes,
      }),
      abUniforms
    );
    const coreInst = new THREE.InstancedMesh(coreGeo, coreMat, emRendered.length);
    const haloInst = new THREE.InstancedMesh(haloGeo, haloMat, emRendered.length);
    const m4 = new THREE.Matrix4();
    const col = new THREE.Color();
    for (let i = 0; i < emRendered.length; i++) {
      const e = emRendered[i];
      col.setRGB(e.cr, e.cg, e.cb);
      m4.makeScale(e.r, e.r, e.r);
      m4.setPosition(e.wx, e.wy, e.wz);
      coreInst.setMatrixAt(i, m4);
      coreInst.setColorAt(i, col);
      m4.makeScale(e.r * 2.5, e.r * 2.5, e.r * 2.5);
      m4.setPosition(e.wx, e.wy, e.wz);
      haloInst.setMatrixAt(i, m4);
      haloInst.setColorAt(i, col);
    }
    coreInst.instanceMatrix.needsUpdate = true;
    if (coreInst.instanceColor) coreInst.instanceColor.needsUpdate = true;
    haloInst.instanceMatrix.needsUpdate = true;
    if (haloInst.instanceColor) haloInst.instanceColor.needsUpdate = true;
    group.add(coreInst, haloInst);
  }

  return group;
}

/**
 * Builds the Option A `C8_TRI_ZERO_BLOCK` 5×4×32 volumetric GI probe lattice + optional
 * real Three.js triangle mesh / BVH leaf / HDR emissive debug layer inside Ω (S1, S2, S3).
 */
export function buildGiProbesDraftLayer({
  level = 1,
  frames,
  repere,
  bindings,
  clipPlanes,
  abUniforms = null,
  applyAbDimming,
}) {
  const group = new THREE.Group();
  group.name = 'giProbes';
  const bvhEmpty = new THREE.Group();
  bvhEmpty.name = 'giBvhDebug';
  const counts = {
    total: 0,
    axis: 0,
    inner: 0,
    outer: 0,
    top: 0,
    relocated: 0,
    near: 0,
    blocked: 0,
    backfaceBad: 0,
    minClearanceM: 0,
    solidTris: 0,
    bvhLeaves: 0,
    emitters: 0,
  };

  const p1Frames = frames.filter((f) => f.phase === 1);
  if (p1Frames.length < 2) return { group, bvhDebugGroup: bvhEmpty, counts };

  const data = getSectorOptionAData(level);
  const { lattice, audit, bvhScene, omegaLeaves, canonicalEmitters } = data;
  const periodProbes = lattice.probes;
  const offendingSet = new Set(audit.offendingProbes.map((p) => `${p.iz}:${p.ix}:${p.iy}`));

  // Tally canonical 1-period (355m = 640 probes) type breakdown from real Option A BVH audit
  counts.total = periodProbes.length;
  counts.near = audit.nearCount;
  counts.blocked = audit.blockedCount;
  counts.backfaceBad = audit.backfaceBadCount;
  counts.minClearanceM = audit.minClearanceM;
  counts.solidTris = bvhScene.stats.solidTriangles;
  counts.bvhLeaves = omegaLeaves.length;
  counts.emitters = canonicalEmitters.length;
  for (const pr of periodProbes) {
    const isBad = offendingSet.has(`${pr.iz}:${pr.ix}:${pr.iy}`);
    if (isBad) continue;
    if (pr.relocated) counts.relocated++;
    else if (pr.ix === 2 && pr.iy === 1) counts.axis++;
    else if (pr.iy === 3) counts.top++;
    else if (pr.ix === 0 || pr.ix === 4) counts.outer++;
    else counts.inner++;
  }

  const sMin = p1Frames[0].scrollZ ?? 0;
  const sMax = p1Frames[p1Frames.length - 1].scrollZ ?? sMin;
  const minCycle = Math.floor(sMin / CORRIDOR_SPAN);
  const maxCycle = Math.floor(sMax / CORRIDOR_SPAN);

  const rendered = [];
  const axisVerts = [];
  const innerVerts = [];
  const outerVerts = [];
  const topVerts = [];
  const relocVerts = [];
  const prevPts = new Map();

  for (let cyc = minCycle; cyc <= maxCycle; cyc++) {
    for (let i = 0; i < periodProbes.length; i++) {
      const pr = periodProbes[i];
      const absS = cyc * CORRIDOR_SPAN + wrapS(-pr.z);
      if (absS < sMin || absS > sMax) continue;
      const sample = scrollToTimeAndFrame(p1Frames, absS);
      const p = projectPoint(pr.x, sample.floorY + pr.y, 0, sample.fr, repere, bindings);
      if (!p) continue;
      const wx = p.nx * HW;
      const wy = p.ny * HH;
      const wz = sample.t * TS;

      const isAxis = pr.ix === 2 && pr.iy === 1;
      const isTop = pr.iy === 3;
      const isOuter = pr.ix === 0 || pr.ix === 4;
      const isBad = offendingSet.has(`${pr.iz}:${pr.ix}:${pr.iy}`);

      let color = isTop ? 0xc084fc : isOuter ? 0x22d3ee : 0x4ade80;
      let r = 0.28;
      if (isAxis) {
        color = 0xfde047;
        r = 0.42;
      }
      if (pr.relocated) {
        color = 0xf97316;
        r = 0.44;
        const absGs = cyc * CORRIDOR_SPAN + wrapS(-pr.gz);
        if (absGs >= sMin && absGs <= sMax) {
          const gSample = scrollToTimeAndFrame(p1Frames, absGs);
          const gp = projectPoint(pr.gx, gSample.floorY + pr.gy, 0, gSample.fr, repere, bindings);
          if (gp) relocVerts.push(gp.nx * HW, gp.ny * HH, gSample.t * TS, wx, wy, wz);
        }
      }
      if (isBad) {
        color = 0xef4444;
        r = 0.54;
      }
      rendered.push({ wx, wy, wz, r, color });

      const key = `${pr.ix}:${pr.iy}`;
      const prev = prevPts.get(key);
      if (prev) {
        const dst = isAxis ? axisVerts : isTop ? topVerts : isOuter ? outerVerts : innerVerts;
        dst.push(prev[0], prev[1], prev[2], wx, wy, wz);
      }
      prevPts.set(key, [wx, wy, wz]);
    }
  }

  if (rendered.length) {
    const geo = new THREE.SphereGeometry(1, 10, 8);
    const mat = applyAbDimming(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.3,
        metalness: 0.1,
        emissive: 0x111827,
        emissiveIntensity: 0.4,
        clippingPlanes: clipPlanes,
      }),
      abUniforms
    );
    const inst = new THREE.InstancedMesh(geo, mat, rendered.length);
    const m4 = new THREE.Matrix4();
    const c = new THREE.Color();
    for (let i = 0; i < rendered.length; i++) {
      const pr = rendered[i];
      m4.makeScale(pr.r, pr.r, pr.r);
      m4.setPosition(pr.wx, pr.wy, pr.wz);
      inst.setMatrixAt(i, m4);
      inst.setColorAt(i, c.setHex(pr.color));
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    group.add(inst);
  }

  addLineSegments(group, axisVerts, 0xfde047, 0.85, clipPlanes, applyAbDimming, abUniforms);
  addLineSegments(group, innerVerts, 0x4ade80, 0.22, clipPlanes, applyAbDimming, abUniforms);
  addLineSegments(group, outerVerts, 0x22d3ee, 0.18, clipPlanes, applyAbDimming, abUniforms);
  addLineSegments(group, topVerts, 0xc084fc, 0.16, clipPlanes, applyAbDimming, abUniforms);
  addLineSegments(group, relocVerts, 0xf97316, 0.95, clipPlanes, applyAbDimming, abUniforms);

  const bvhDebugGroup = buildBvhDebugLayer({
    data,
    p1Frames,
    repere,
    bindings,
    clipPlanes,
    abUniforms,
    applyAbDimming,
  });

  return { group, bvhDebugGroup, counts };
}
