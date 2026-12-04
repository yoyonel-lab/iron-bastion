#!/usr/bin/env node
/**
 * Option A GI Baker & Real Three.js Triangle BVH Audit (`task gi:bench:bvh`):
 * - Instantiates the REAL Three.js sector scenery (S1/S2/S3) with REAL SSOT materials & emissives
 * - Builds flat Triangle BVHs over all opaque PBR + HDR emissive meshes (incl. periodic 355m wrap)
 * - Audits fine sub-part penetrations missed by ST4D AABB hitboxes (`C8_NO_TRI` vs `C8_TRI_ZERO_BLOCK`)
 * - Scores C0 (4x3 straight), C8_NO_TRI (hitbox-only lattice on real triangles), and C8_TRI_ZERO_BLOCK
 *   against real Three.js Triangle BVH Ground Truth (`SMAPE_Y`, `P95_Y`, `SMAPE_C`, `LeakP`, `BF_Bloq`,
 *   `OutΩ`, `Pop95`, `PopMax`, `J_v2`) + measures BVH build & 2-bounce bake wall-clock time.
 */
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodeSt4dTelemetryBinary } from '../docs/.vitepress/theme/utils/st4dTelemetryCodec.js';
import * as THREE from 'three';
import { anyHitBvh, nearestTriangleBvh } from '../src/core/triangleBvh.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { CORRIDOR_MIN_Z, CORRIDOR_SPAN, spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { extractSectorTriangleScene, wrapCorridorZ } from '../src/graphics/giSceneExtractor.js';
import {
  GI_GRID_NZ,
  buildCurvilinearProbeLattice,
  auditLatticeAgainstTriangles,
  bakeGiProbeVolume,
  traceAmbientCubeBvh,
  buildFibonacciSphereDirs,
  buildTrilinearSliceLocator,
} from '../src/graphics/giProbeBaker.js';
import { decodeTelemetryRun } from '../docs/.vitepress/theme/utils/st4dModel.js';

const GT_DIRS_48 = buildFibonacciSphereDirs(48);

function periodicDeltaZ(a, b) {
  let d = a - b;
  if (d > CORRIDOR_SPAN * 0.5) d -= CORRIDOR_SPAN;
  else if (d < -CORRIDOR_SPAN * 0.5) d += CORRIDOR_SPAN;
  return d;
}

function rgbToYCoCg(r, g, b) {
  const co = r - b;
  const tmp = b + co * 0.5;
  const cg = g - tmp;
  return [tmp + cg * 0.5, co, cg];
}

function cubeYCoCgSmape(pred18, gt18) {
  let sumY = 0;
  let sumC = 0;
  for (let f = 0; f < 6; f++) {
    const o = f * 3;
    const [py, pco, pcg] = rgbToYCoCg(pred18[o], pred18[o + 1], pred18[o + 2]);
    const [gy, gco, gcg] = rgbToYCoCg(gt18[o], gt18[o + 1], gt18[o + 2]);
    sumY += Math.abs(py - gy) / (Math.abs(py) + Math.abs(gy) + 0.04);
    sumC += Math.hypot(pco - gco, pcg - gcg) / (Math.hypot(pco, pcg) + Math.hypot(gco, gcg) + 0.06);
  }
  return { smapeY: (sumY / 6) * 100, smapeC: (sumC / 6) * 100 };
}

function cubeMeanLum(c18) {
  let s = 0;
  for (let f = 0; f < 6; f++) s += 0.2126 * c18[f * 3] + 0.7152 * c18[f * 3 + 1] + 0.0722 * c18[f * 3 + 2];
  return s / 6;
}

function segmentOccludedBvh(ax, ay, az, bx, by, bz, bvh) {
  const dz = periodicDeltaZ(bz, az);
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.05) return false;
  return anyHitBvh(bvh, ax, ay, az, dx / len, dy / len, dz / len, len - 0.04, true);
}

function buildStraightC0Lattice() {
  const nx = 4;
  const ny = 3;
  const nz = GI_GRID_NZ;
  const halfW = 22.0;
  const yLvls = [2.6, 9.5, 19.5];
  const zSlices = new Float32Array(nz);
  const sliceGrids = [];
  const probes = [];
  for (let iz = 0; iz < nz; iz++) {
    const z = CORRIDOR_MIN_Z + ((iz + 0.5) / nz) * CORRIDOR_SPAN;
    zSlices[iz] = z;
    sliceGrids.push({ cx: 0, halfW, deckY: 14.5, yLvls });
    for (let ix = 0; ix < nx; ix++) {
      const x = ((ix / (nx - 1)) * 2 - 1) * halfW;
      for (let iy = 0; iy < ny; iy++) {
        probes.push({ iz, ix, iy, x, y: yLvls[iy], z, gx: x, gy: yLvls[iy], gz: z, relocated: false });
      }
    }
  }
  return {
    nx,
    ny,
    nz,
    zSlices,
    sliceGrids,
    probes,
    relocatedCount: 0,
    vramKib: +((nx * ny * nz * 6 * 8) / 1024).toFixed(1),
    locate: buildTrilinearSliceLocator(zSlices, sliceGrids, nx, ny),
  };
}

function sampleRealTriTestPoints(bvhScene) {
  const { bvh, portals } = bvhScene;
  const pts = [];
  let seed = 1337;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const isNearPortal = (z) => portals.some((p) => Math.abs(periodicDeltaZ(z, p.z)) < p.halfZ + 12.0);
  let nP = 0;
  let nO = 0;
  let tries = 0;
  while ((nP < 180 || nO < 140) && tries < 30000) {
    tries++;
    const x = -26 + rand() * 52;
    const y = 2.2 + rand() * 18.3;
    const z = CORRIDOR_MIN_Z + rand() * CORRIDOR_SPAN;
    const nearTri = nearestTriangleBvh(bvh, x, y, z, 0.55, true);
    if (nearTri) continue;
    const nearP = isNearPortal(z);
    if (nearP && nP >= 180) continue;
    if (!nearP && nO >= 140) continue;
    const gt = traceAmbientCubeBvh(x, y, z, bvhScene, { dirs: GT_DIRS_48 });
    if (gt.backfaceRatio > 0.1) continue;
    if (nearP) nP++;
    else nO++;
    pts.push({ x, y, z, near: nearP, gt: gt.cube });
  }
  return pts;
}

function buildFlightPathGt(runFrames, bvhScene) {
  const p1 = runFrames.filter((f) => f.phase === 1);
  if (!p1.length) return [];
  const s0 = p1[0].scrollZ ?? 0;
  const out = [];
  for (let i = 0; i < p1.length; i += 2) {
    const fr = p1[i];
    if ((fr.scrollZ ?? 0) > s0 + CORRIDOR_SPAN * 1.25) break;
    const x = fr.ship.x;
    const y = Math.max(2.2, Math.min(20.5, fr.ship.y - (fr.floorY || 0)));
    const z = wrapCorridorZ(-(fr.scrollZ ?? 0));
    const gt = traceAmbientCubeBvh(x, y, z, bvhScene, { dirs: GT_DIRS_48 }).cube;
    out.push({ x, y, z, gt });
  }
  return out;
}

function evalTemporalPopping(lattice, cubes, flightGT) {
  const pred = new Float32Array(18);
  const deltas = [];
  let prevErr = null;
  for (const fp of flightGT) {
    const neigh = lattice.locate(fp.x, fp.y, fp.z);
    pred.fill(0);
    for (let k = 0; k < 8; k++) {
      const [pi, alpha] = neigh[k];
      if (alpha <= 1e-5) continue;
      const base = pi * 18;
      for (let c = 0; c < 18; c++) pred[c] += cubes[base + c] * alpha;
    }
    const lumErr = cubeMeanLum(pred) - cubeMeanLum(fp.gt);
    if (prevErr !== null) deltas.push(Math.abs(lumErr - prevErr));
    prevErr = lumErr;
  }
  deltas.sort((a, b) => a - b);
  return {
    pop95: (deltas[Math.floor(deltas.length * 0.95)] || 0) * 100,
    popMax: (deltas[deltas.length - 1] || 0) * 100,
  };
}

function evalPointBvh(pt, lattice, cubes, bvh, pred) {
  const neigh = lattice.locate(pt.x, pt.y, pt.z);
  pred.fill(0);
  let ptLeak = 0;
  for (let k = 0; k < 8; k++) {
    const [pi, alpha] = neigh[k];
    if (alpha <= 1e-5) continue;
    const base = pi * 18;
    const pr = lattice.probes[pi];
    for (let c = 0; c < 18; c++) pred[c] += cubes[base + c] * alpha;
    if (segmentOccludedBvh(pt.x, pt.y, pt.z, pr.x, pr.y, pr.z, bvh)) ptLeak += alpha;
  }
  const { smapeY, smapeC } = cubeYCoCgSmape(pred, pt.gt);
  return { smapeY, smapeC, ptLeak };
}

function scoreLatticeOnRealTriangles(name, lattice, bvhScene, testPts, flightGT, bounces = 1) {
  const audit = auditLatticeAgainstTriangles(lattice, bvhScene, { rays: 48 });
  const baked = bakeGiProbeVolume(lattice, bvhScene, { rays: 48, bounces });
  const cubes = baked.cubes;
  const pred = new Float32Array(18);
  let syP = 0;
  let scP = 0;
  let leakP = 0;
  let cntP = 0;
  let syG = 0;
  const errYP = [];

  for (const pt of testPts) {
    const { smapeY, smapeC, ptLeak } = evalPointBvh(pt, lattice, cubes, bvhScene.bvh, pred);
    syG += smapeY;
    if (pt.near) {
      syP += smapeY;
      scP += smapeC;
      leakP += ptLeak;
      errYP.push(smapeY);
      cntP++;
    }
  }

  const { pop95, popMax } = evalTemporalPopping(lattice, cubes, flightGT);
  errYP.sort((a, b) => a - b);
  const smapeYP = syP / cntP;
  const p95YP = errYP[Math.floor(errYP.length * 0.95)];
  const smapeCP = scP / cntP;
  const smapeYG = syG / testPts.length;
  const leakPPct = (leakP / cntP) * 100;
  const bfBloqPct = (Math.max(audit.blockedCount, audit.backfaceBadCount) / audit.total) * 100;
  const outPct = (audit.outsideOmegaCount / audit.total) * 100;

  const J =
    smapeYP * 1.4 +
    p95YP * 0.45 +
    smapeCP * 0.6 +
    smapeYG * 0.5 +
    leakPPct * 1.8 +
    bfBloqPct * 2.5 +
    outPct * 0.8 +
    pop95 * 1.5 +
    popMax * 0.4;

  return {
    row: {
      name,
      vram: lattice.vramKib ?? baked.stats.vramKib,
      reloc: audit.relocatedCount,
      minClrM: audit.minClearanceM,
      SMAPE_Y: +smapeYP.toFixed(1),
      P95_Y: +p95YP.toFixed(1),
      SMAPE_C: +smapeCP.toFixed(1),
      LeakP: +leakPPct.toFixed(1),
      BF_Bloq: +bfBloqPct.toFixed(1),
      OutΩ: +outPct.toFixed(1),
      Pop95: +pop95.toFixed(2),
      J_v2: +J.toFixed(1),
      bakeMs: baked.stats.bakeMs,
      emMax: baked.stats.maxEmissiveContrib,
    },
    audit,
    cubes,
    bakeStats: baked.stats,
  };
}

function createHeadlessNullTextures() {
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

function measureBounce2Delta(cubes1, cubes2) {
  let sumLumDelta = 0;
  let maxLumDelta = 0;
  const n = cubes1.length / 18;
  for (let i = 0; i < n; i++) {
    const c1 = cubes1.subarray(i * 18, i * 18 + 18);
    const c2 = cubes2.subarray(i * 18, i * 18 + 18);
    const d = Math.abs(cubeMeanLum(c2) - cubeMeanLum(c1));
    sumLumDelta += d;
    if (d > maxLumDelta) maxLumDelta = d;
  }
  return {
    meanLumDeltaPct: +((sumLumDelta / n) * 100).toFixed(2),
    maxLumDeltaPct: +(maxLumDelta * 100).toFixed(2),
  };
}

function buildSectorScenery(level, mats) {
  const root = new THREE.Group();
  if (level === 1) return { list: spawnCorridorScenery(root, mats), floorY: 0 };
  if (level === 2) return { list: spawnCanyonScenery(root, mats), floorY: 0 };
  return { list: spawnJungleScenery(root, mats, null, null), floorY: 14.0 };
}

function main() {
  const jsonOut = process.argv.includes('--json');
  const mats = createMaterialLibrary(createHeadlessNullTextures(), { value: 0 });
  const tData = decodeSt4dTelemetryBinary(
    gunzipSync(fs.readFileSync(path.resolve('docs/public/data/st4d.telemetry.bin')))
  );
  const report = [];

  for (const run of tData.runs) {
    const { list, floorY } = buildSectorScenery(run.level, mats);
    const bvhScene = extractSectorTriangleScene(list, { level: run.level, floorY });
    const frames = decodeTelemetryRun(run, tData.kindList, tData.obsKindList);
    const testPts = sampleRealTriTestPoints(bvhScene);
    const flightGT = buildFlightPathGt(frames, bvhScene);

    const c0Lat = buildStraightC0Lattice();
    const c8NoTri = buildCurvilinearProbeLattice(bvhScene, { resolveTriangles: false });
    const c8Tri = buildCurvilinearProbeLattice(bvhScene, { resolveTriangles: true });

    const rC0 = scoreLatticeOnRealTriangles('C0: 4x3 droite unif', c0Lat, bvhScene, testPts, flightGT, 1);
    const rNoTri = scoreLatticeOnRealTriangles(
      'C8_NO_TRI (sans audit BVH)',
      c8NoTri,
      bvhScene,
      testPts,
      flightGT,
      1
    );
    const rTri1 = scoreLatticeOnRealTriangles(
      'C8_TRI_ZERO_BLOCK (1-bounce)',
      c8Tri,
      bvhScene,
      testPts,
      flightGT,
      1
    );
    const b2 = bakeGiProbeVolume(c8Tri, bvhScene, { rays: 48, bounces: 2 });
    const b2Delta = measureBounce2Delta(rTri1.cubes, b2.cubes);

    const entry = {
      level: run.level,
      label: run.label,
      bvhStats: bvhScene.stats,
      bounce2: { bakeMs: b2.stats.bakeMs, ...b2Delta },
      offendingBeforeBvhResolve: rNoTri.audit.offendingProbes,
      offendingAfterBvhResolve: rTri1.audit.offendingProbes,
      rows: [rC0.row, rNoTri.row, rTri1.row],
    };
    report.push(entry);

    if (!jsonOut) {
      const s = bvhScene.stats;
      console.log(
        `\n=== ${run.label} | solidTris=${s.solidTriangles} emissiveTris=${s.emissiveTriangles} emitters=${s.emissiveEmitters} bvhNodes=${s.bvhNodes} build=${s.buildMs}ms ===`
      );
      console.table(entry.rows);
      console.log(
        `  2-bounce radiosity: bake=${b2.stats.bakeMs}ms | mean ΔLum=${b2Delta.meanLumDeltaPct}% max ΔLum=${b2Delta.maxLumDeltaPct}%`
      );
      console.log(
        `  Fine sub-part penetrations BEFORE BVH resolve: ${rNoTri.audit.offendingProbes.length} (blocked=${rNoTri.audit.blockedCount}, bfBad=${rNoTri.audit.backfaceBadCount})`
      );
      for (const p of rNoTri.audit.offendingProbes.slice(0, 8)) {
        console.log(
          `    - probe(${p.iz},${p.ix},${p.iy}) @ (${p.x},${p.y},${p.z}) dist=${p.dist}m bf=${p.backfaceRatio} -> ${p.hitKind} / ${p.hitMat}`
        );
      }
      console.log(
        `  Fine sub-part penetrations AFTER  BVH resolve: ${rTri1.audit.offendingProbes.length} (blocked=${rTri1.audit.blockedCount}, bfBad=${rTri1.audit.backfaceBadCount}, minClearance=${rTri1.audit.minClearanceM}m)`
      );
    }
  }
  if (jsonOut) console.log(JSON.stringify(report, null, 2));
}

main();
