#!/usr/bin/env node
/**
 * Offline Precomputed GI Asset Baker (`task gi:bake` / `task gi:bake -- --check`).
 * Instantiates the real Three.js sector geometries (S1, S2, S3), builds Option A triangle BVHs,
 * bakes 1-bounce & 2-bounce `5×4×32` curvilinear Ambient Cubes + `256×1` `uGiSliceLut` in `RGBA16F`,
 * and writes `assets/gi/sectors.gi.bin` (~186 KiB raw) for 0-ms CPU runtime loading.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { extractSectorTriangleScene, wrapCorridorZ } from '../src/graphics/giSceneExtractor.js';
import { buildCurvilinearProbeLattice, bakeGiProbeVolume } from '../src/graphics/giProbeBaker.js';
import {
  GI_REGIME_NAMES,
  getGiProfileForLevel,
  computeGiSourceHash,
  packGiVolumeHalfFloat,
  packGiSliceLutHalfFloat,
  encodePrebakedGiBinary,
  parsePrebakedGiBinary,
} from '../src/graphics/giBinary.js';
import { pickGiPhaseAnchorPair } from '../src/graphics/giSystem.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_PATH = path.join(ROOT, 'assets/gi/sectors.gi.bin');

function buildCanonicalSectors() {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  return [
    { level: 1, floorY: 0, sceneryList: spawnCorridorScenery(new THREE.Group(), mats) },
    { level: 2, floorY: 0, sceneryList: spawnCanyonScenery(new THREE.Group(), mats) },
    { level: 3, floorY: 14, sceneryList: spawnJungleScenery(new THREE.Group(), mats) },
  ];
}

function bakeSingleVariant(spec, regime, bakedAnchorZ, bakedAnchorAltZ) {
  const t0 = performance.now();
  const arenaOnly = regime === 'arena';
  const bvhScene = extractSectorTriangleScene(spec.sceneryList, {
    level: spec.level,
    floorY: spec.floorY,
    arenaOnly,
  });
  const lattice = buildCurvilinearProbeLattice(bvhScene, {
    resolveTriangles: true,
    profile: getGiProfileForLevel(spec.level),
  });
  const baked1B = bakeGiProbeVolume(lattice, bvhScene, { rays: 64, bounces: 1 });
  const baked2B = bakeGiProbeVolume(lattice, bvhScene, { rays: 64, bounces: 2 });

  return {
    entry: {
      level: spec.level,
      regime,
      floorY: spec.floorY,
      profile: lattice.profile,
      bakedAnchorZ,
      bakedAnchorAltZ,
      stats: {
        probeCount: baked2B.stats.probeCount,
        relocatedCount: baked2B.stats.relocatedCount,
        backfaceBadCount: baked2B.stats.backfaceBadCount,
        solidTriCount: bvhScene.stats.solidTriangles,
        emissiveEmitterCount: bvhScene.emissiveEmitters.length,
      },
      sliceLutHalf: packGiSliceLutHalfFloat(baked2B.sliceLutData),
      vol1bHalf: packGiVolumeHalfFloat(baked1B.cubes),
      vol2bHalf: packGiVolumeHalfFloat(baked2B.cubes),
    },
    row: {
      sector: `S${spec.level}:${regime}`,
      solidTris: bvhScene.stats.solidTriangles,
      emitters: bvhScene.emissiveEmitters.length,
      reloc: baked2B.stats.relocatedCount,
      bfBad: baked2B.stats.backfaceBadCount,
      anchorZ: +bakedAnchorZ.toFixed(2),
      anchorAltZ: +bakedAnchorAltZ.toFixed(2),
      offlineBakeMs: +(performance.now() - t0).toFixed(1),
    },
  };
}

function bakeAllSectors(sectorSpecs) {
  const sourceHash = computeGiSourceHash(sectorSpecs);
  const encodedSectors = [];
  const summary = [];

  for (const spec of sectorSpecs) {
    const [anchorSlot, anchorSlotAlt] = pickGiPhaseAnchorPair(spec.sceneryList);
    const bakedAnchorZ = anchorSlot ? wrapCorridorZ(anchorSlot.currPos.z) : 0;
    const bakedAnchorAltZ = anchorSlotAlt ? wrapCorridorZ(anchorSlotAlt.currPos.z) : 0;
    for (const regime of GI_REGIME_NAMES) {
      const { entry, row } = bakeSingleVariant(spec, regime, bakedAnchorZ, bakedAnchorAltZ);
      encodedSectors.push(entry);
      summary.push(row);
    }
  }

  return { bytes: encodePrebakedGiBinary(encodedSectors, sourceHash), sourceHash, summary };
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const sectorSpecs = buildCanonicalSectors();
  const expectedHash = computeGiSourceHash(sectorSpecs);

  if (checkOnly) {
    if (!fs.existsSync(OUT_PATH)) {
      console.error(`Missing prebaked GI asset: ${OUT_PATH}. Run 'task gi:bake'.`);
      process.exit(1);
    }
    const parsed = parsePrebakedGiBinary(fs.readFileSync(OUT_PATH));
    if (parsed.sourceHash !== expectedHash || parsed.sectors.size !== 3 || parsed.variants.size !== 6) {
      console.error(
        `Stale prebaked GI asset (hash 0x${parsed.sourceHash.toString(16)} != 0x${expectedHash.toString(16)}). Run 'task gi:bake'.`
      );
      process.exit(1);
    }
    console.log(
      `Prebaked GI asset verified OK -> assets/gi/sectors.gi.bin (IBGI v${parsed.version}, ${parsed.variants.size} variants, ${(parsed.byteLength / 1024).toFixed(1)} KiB, hash=0x${expectedHash.toString(16)})`
    );
    return;
  }

  const { bytes, sourceHash, summary } = bakeAllSectors(sectorSpecs);
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, bytes);
  console.table(summary);
  console.log(
    `Prebaked GI asset written -> assets/gi/sectors.gi.bin (${(bytes.byteLength / 1024).toFixed(1)} KiB, hash=0x${sourceHash.toString(16)})`
  );
}

main();
