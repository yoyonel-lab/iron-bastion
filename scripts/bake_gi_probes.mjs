#!/usr/bin/env node
/**
 * High-quality offline Precomputed GI Probe Baker (`task gi:bake`).
 * Headlessly builds the canonical S1 Ocean, S2 Red Canyon, and S3 Guiana Amazon scenery,
 * traces 64 stratified Fibonacci rays/face x 2 bounces across all 7 canonical volumes
 * (384 probes each), and writes `assets/gi/probes.v1.bin` (~126 KiB raw) with an anti-drift
 * scenery hash lock.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

import { createDomMock } from '../tests/helpers/mocks.mjs';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { GI_HIGH_CONFIG, bakeGiProbeVolume, buildCanonicalBossExtraBoxes } from '../src/core/giProbeBaker.js';
import {
  CANONICAL_GI_VOLUME_SPECS,
  computeGiSceneryHash,
  encodeGiProbeBundle,
  makeGiVolumeKey,
} from '../src/core/giProbeBinary.js';

const OUT_PATH = path.resolve(process.env.GI_BIN_OUT || 'assets/gi/probes.v2.bin');

function extractCanonicalSlots(sceneryList) {
  const out = [];
  for (let i = 0; i < sceneryList.length; i++) {
    const s = sceneryList[i];
    if (!s?.mesh) continue;
    const pos = s.currPos || s.mesh.position;
    const ud = s.mesh.userData || {};
    out.push({
      kind: s.kind,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      scale: s.mesh.scale?.x || 1,
      height: ud.height,
      radius: ud.radius,
      approachCleared: false,
    });
  }
  return out;
}

function buildCanonicalSlotsByLevel() {
  createDomMock();
  const tex = buildTextures();
  const mats = createMaterialLibrary(tex, { value: 0.016 });
  const group = new THREE.Group();
  const s1 = spawnCorridorScenery(group, mats);
  const s2 = spawnCanyonScenery(group, mats);
  const s3 = spawnJungleScenery(group, mats);
  return {
    1: extractCanonicalSlots(s1),
    2: extractCanonicalSlots(s2),
    3: extractCanonicalSlots(s3),
  };
}

function filterSlotsForVolume(slots, { level, periodic, waterY }) {
  return slots.map((s) => {
    const isBossCulled =
      !periodic && ((s.z > -140 && Math.abs(s.x) < 42) || s.z < -180 || s.z > 14 || s.kind === 'waterfall');
    if (isBossCulled) return { ...s, approachCleared: true };
    if (level === 3 && !periodic) return { ...s, y: 0 };
    if (level === 3 && periodic) return { ...s, y: waterY };
    return s;
  });
}

function summarizeIrradiance(floatData) {
  let sumLum = 0;
  let maxLum = 0;
  const count = floatData.length / 4;
  for (let i = 0; i < floatData.length; i += 4) {
    const lum = floatData[i] * 0.2126 + floatData[i + 1] * 0.7152 + floatData[i + 2] * 0.0722;
    sumLum += lum;
    if (lum > maxLum) maxLum = lum;
  }
  return {
    meanLum: Math.round((sumLum / Math.max(1, count)) * 1000) / 1000,
    maxLum: Math.round(maxLum * 1000) / 1000,
  };
}

function main() {
  const tAll = performance.now();
  const slotsByLevel = buildCanonicalSlotsByLevel();
  const sceneryHash = computeGiSceneryHash(slotsByLevel, GI_HIGH_CONFIG);

  const entries = [];
  const rows = [];
  for (const spec of CANONICAL_GI_VOLUME_SPECS) {
    const t0 = performance.now();
    const volSlots = filterSlotsForVolume(slotsByLevel[spec.level], spec);
    const extraBoxes = spec.periodic ? [] : buildCanonicalBossExtraBoxes(spec.level);
    const baked = bakeGiProbeVolume({
      level: spec.level,
      periodic: spec.periodic,
      waterY: spec.waterY,
      slots: volSlots,
      extraBoxes,
      quality: 'high',
    });
    const bakeMs = Math.round((performance.now() - t0) * 10) / 10;
    const lum = summarizeIrradiance(baked.floatData);
    entries.push(baked);
    rows.push({
      key: makeGiVolumeKey(spec.level, spec.periodic, spec.waterY),
      label: spec.label,
      boxes: baked.boxCount,
      emissives: baked.emissiveCount,
      relocated: baked.relocatedCount,
      inpainted: baked.inpaintedCount,
      minClearanceM: baked.minClearanceM,
      zSpacingMinM: baked.zSpacingMinM,
      zSpacingMaxM: baked.zSpacingMaxM,
      bakeMs,
      ...lum,
    });
  }

  const bin = encodeGiProbeBundle({
    sceneryHash,
    raysPerFace: GI_HIGH_CONFIG.raysPerFace,
    bounces: GI_HIGH_CONFIG.bounces,
    entries,
  });
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, bin);

  const totalMs = Math.round((performance.now() - tAll) * 10) / 10;
  console.log(
    JSON.stringify(
      {
        outPath: path.relative(process.cwd(), OUT_PATH),
        bytes: bin.byteLength,
        kib: Math.round((bin.byteLength / 1024) * 100) / 100,
        sceneryHash: `0x${sceneryHash.toString(16).padStart(8, '0')}`,
        raysPerFace: GI_HIGH_CONFIG.raysPerFace,
        bounces: GI_HIGH_CONFIG.bounces,
        totalMs,
        volumes: rows,
      },
      null,
      2
    )
  );
}

main();
