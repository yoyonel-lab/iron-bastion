// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as THREE from 'three';

import {
  validateLevelDefinition,
  validateLevelPatchPayload,
  LEVEL_SCHEMA_VERSION,
  LEVEL_LIMITS,
} from '../src/core/levelSchema.js';
import {
  compileBezierCurve,
  evaluateBezierCurve,
  ensureV2RuntimeLoaded,
  getAllLevels,
  getBiomeForLevel,
  getBossArchetype,
  getBossBackdropCullZForLevel,
  getCompiledBezierCurve,
  registerLevel,
  getLevelCount,
  resolveLevelFromHash,
  getNextLevelId,
  patchLevel,
  loadLevelFromUrl,
  loadLevelsFromIndexUrl,
  resetBuiltinLevels,
  getLevel,
} from '../src/gameplay/levelLoader.js';
import {
  loadAndValidateStudioLevels,
  renderBuiltinLevelsModule,
  resolveConfinedLevelFile,
} from '../scripts/compile_studio_levels.mjs';
import { BUILTIN_LEVELS, BUILTIN_LEVEL_HASHES } from '../src/core/levelsBuiltin.js';
import { stepEnemyMotion } from '../src/gameplay/patterns.js';
import { resolveSectorEntitySpec } from '../src/app/sectorEntitiesRegistry.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createDebugApi } from '../src/app/debugApi.js';
import { createMissionDirector } from '../src/gameplay/missionDirector.js';
import { createGameState } from '../src/gameplay/state.js';
import { createSectorController } from '../src/gameplay/sector.js';
import { createSectorCheckpointRuntime } from '../src/gameplay/sectorCheckpointRuntime.js';
import { buildWorldEntities } from '../src/app/sectorLifecycle.js';
import { GAME_STATE } from '../src/core/gameFsm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LEVELS_DIR = path.join(ROOT, 'assets/studio/levels');

test('1. validateLevelDefinition & validateLevelPatchPayload on disk S1-S3 and invalid cases', () => {
  // Read valid S1-S3 JSON files
  for (let id = 1; id <= 3; id++) {
    const filePath = path.join(LEVELS_DIR, `sector_0${id}.json`);
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    const res = validateLevelDefinition(parsed);
    assert.equal(res.ok, true, `sector_0${id}.json should be valid: ${res.errors?.join(', ')}`);
    assert.equal(res.value.id, id);
  }

  // Invalid schemaVersion / biome / bossArchetype / missing bezierCurveId
  const invalid1 = {
    schemaVersion: 999,
    id: 1,
    key: 'test',
    name: 'Test',
    biome: 'ocean',
    bossArchetype: 'iron_bastion',
    waves: [],
    props: [],
  };
  const res1 = validateLevelDefinition(invalid1);
  assert.equal(res1.ok, false);
  assert.ok(res1.errors.some((e) => e.includes('schemaVersion')));

  const invalid2 = {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 1,
    key: 'test',
    name: 'Test',
    biome: 'invalid_biome',
    bossArchetype: 'iron_bastion',
    waves: [],
    props: [],
  };
  const res2 = validateLevelDefinition(invalid2);
  assert.equal(res2.ok, false);
  assert.ok(res2.errors.some((e) => e.includes('biome')));

  const invalid3 = {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 1,
    key: 'test',
    name: 'Test',
    biome: 'ocean',
    bossArchetype: 'bad_boss',
    waves: [],
    props: [],
  };
  const res3 = validateLevelDefinition(invalid3);
  assert.equal(res3.ok, false);
  assert.ok(res3.errors.some((e) => e.includes('bossArchetype')));

  // Test patch validation (`validateLevelPatchPayload`)
  const patchResValid = validateLevelPatchPayload({ levelId: 1, waves: [] });
  assert.equal(patchResValid.ok, true);

  const teleportValid = validateLevelPatchPayload({ action: 'teleport', z: -100, levelId: 2 });
  assert.equal(teleportValid.ok, true);

  const patchResInvalid = validateLevelPatchPayload({ levelId: 999 });
  assert.equal(patchResInvalid.ok, false);
});

test('2. compile_studio_levels.mjs loadAndValidateStudioLevels matches BUILTIN_LEVELS and hashes', async () => {
  const { levels, hashes, v1Count, v2Count } = loadAndValidateStudioLevels(LEVELS_DIR);
  assert.ok(levels.length >= 3);
  assert.equal(levels.length, BUILTIN_LEVELS.length);
  assert.ok(v1Count >= 3);
  assert.equal(v2Count, 0);
  for (let i = 0; i < levels.length; i++) {
    assert.equal(levels[i].id, BUILTIN_LEVELS[i].id);
    assert.equal(hashes[levels[i].id], BUILTIN_LEVEL_HASHES[levels[i].id]);
  }
  // Exact 0-byte regression on v1 builtin runtime payload & hashes
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-levels-v1-'));
  try {
    const modPath = path.join(tmpDir, 'levelsBuiltin.mjs');
    fs.writeFileSync(modPath, renderBuiltinLevelsModule({ levels, hashes }), 'utf8');
    const mod = await import(pathToFileURL(modPath).href);
    assert.deepEqual(mod.BUILTIN_LEVEL_HASHES, BUILTIN_LEVEL_HASHES);
    assert.deepEqual(mod.BUILTIN_LEVELS, BUILTIN_LEVELS);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2b. compile_studio_levels.mjs rejects path traversal/symlinks & round-trips v2 levels', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-levels-v2-'));
  const outsideFile = path.join(os.tmpdir(), `ib-outside-${Date.now()}.json`);
  try {
    fs.writeFileSync(outsideFile, '{}', 'utf8');
    const symPath = path.join(tmpDir, 'sym_level.json');
    fs.symlinkSync(outsideFile, symPath);
    assert.throws(() => resolveConfinedLevelFile(tmpDir, '../escape.json'), /Unsafe level filename/);
    assert.throws(() => resolveConfinedLevelFile(tmpDir, '..hidden.json'), /Unsafe level filename/);
    assert.throws(() => resolveConfinedLevelFile(tmpDir, 'sub/nested.json'), /Unsafe level filename/);
    assert.throws(() => resolveConfinedLevelFile(tmpDir, 'sym_level.json'), /symlinked level file/);

    const v2Def = {
      schemaVersion: 2,
      id: 4,
      key: 's4_v2',
      name: 'S4 V2 TEST',
      biome: 'canyon',
      bossArchetype: 'canyon_goliath',
      corridorSpline: {
        lutStepsPerSeg: 16,
        points: [
          { co: [0, 0, 0], handleLeft: [0, 0, 40], handleRight: [0, 0, -40] },
          { co: [20, 6, -800], handleLeft: [10, 3, -600], handleRight: [30, 9, -1000] },
        ],
      },
      segments: [{ id: 'seg1', kind: 'corridor', startS: 0, endS: 700, waves: [], rings: [] }],
      bossArena: { anchorS: 700, backdropCullS: 170, clearHalfX: 40 },
      scenery: {
        props: [
          {
            kind: 'butte',
            s: 200,
            u: -22,
            v: 0,
            scale: 1.3,
            branchId: 'north',
            exclusiveBranch: true,
            groundToWater: false,
          },
        ],
      },
      waves: [],
      rings: [],
      bezierCurves: [],
    };
    const v2Path = path.join(tmpDir, 'sector_04.json');
    fs.writeFileSync(v2Path, JSON.stringify(v2Def), 'utf8');
    // Build a minimal 3-level temp dir with 1 v2 level to test loadAndValidateStudioLevels + renderBuiltinLevelsModule
    const { levels } = loadAndValidateStudioLevels(LEVELS_DIR);
    for (const l of levels) {
      fs.writeFileSync(path.join(tmpDir, `sector_0${l.id}.json`), JSON.stringify(l), 'utf8');
    }
    fs.writeFileSync(
      path.join(tmpDir, 'index.json'),
      JSON.stringify({
        schemaVersion: 1,
        levels: [
          { id: 1, file: 'sector_01.json', builtin: true },
          { id: 2, file: 'sector_02.json', builtin: true },
          { id: 3, file: 'sector_03.json', builtin: true },
          { id: 4, file: 'sector_04.json', builtin: true },
        ],
      }),
      'utf8'
    );
    const loaded = loadAndValidateStudioLevels(tmpDir);
    assert.equal(loaded.v1Count, 3);
    assert.equal(loaded.v2Count, 1);
    const rendered = renderBuiltinLevelsModule(loaded);
    const modPath = path.join(tmpDir, 'levelsBuiltin.mjs');
    fs.writeFileSync(modPath, rendered, 'utf8');
    const mod = await import(pathToFileURL(modPath).href);
    const s4 = mod.getBuiltinLevel(4);
    assert.equal(s4.schemaVersion, 2);
    assert.equal(s4.corridorSpline.points.length, 2);
    assert.equal(s4.segments[0].endS, 700);
    assert.equal(s4.scenery.props[0].s, 200);
    assert.equal(s4.scenery.props[0].branchId, 'north');
    assert.equal(s4.scenery.props[0].exclusiveBranch, true);
    assert.equal(s4.scenery.props[0].groundToWater, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  }
});

test('3. compileBezierCurve & evaluateBezierCurve & stepEnemyMotion behavior', () => {
  const curveDef = {
    id: 'test_curve',
    durationSec: 5,
    points: [
      { co: [0, 5, 0], handleLeft: [-1, 5, 0], handleRight: [1, 5, 0] },
      { co: [10, 10, -50], handleLeft: [9, 10, -45], handleRight: [11, 10, -55] },
    ],
  };

  const compiled = compileBezierCurve(curveDef, 32);
  assert.equal(compiled.id, 'test_curve');
  assert.ok(compiled.totalLength > 0);

  // Endpoints u=0 and u=1 exact match
  const pos0 = { x: 0, y: 0, z: 0 };
  const tan0 = { x: 0, y: 0, z: 0 };
  const pos1 = { x: 0, y: 0, z: 0 };
  const tan1 = { x: 0, y: 0, z: 0 };

  evaluateBezierCurve(compiled, 0, pos0, tan0);
  assert.equal(pos0.x, 0);
  assert.equal(pos0.y, 5);
  assert.equal(pos0.z, 0);

  evaluateBezierCurve(compiled, 1, pos1, tan1);
  assert.equal(pos1.x, 10);
  assert.equal(pos1.y, 10);
  assert.equal(pos1.z, -50);

  // Constant arc-length speed: dist(u=0..0.25) approx dist(u=0.25..0.5) within 1%
  const pA = { x: 0, y: 0, z: 0 };
  const pB = { x: 0, y: 0, z: 0 };
  const pC = { x: 0, y: 0, z: 0 };
  evaluateBezierCurve(compiled, 0, pA);
  evaluateBezierCurve(compiled, 0.25, pB);
  evaluateBezierCurve(compiled, 0.5, pC);

  const dist1 = Math.hypot(pB.x - pA.x, pB.y - pA.y, pB.z - pA.z);
  const dist2 = Math.hypot(pC.x - pB.x, pC.y - pB.y, pC.z - pB.z);
  const diffRatio = Math.abs(dist1 - dist2) / ((dist1 + dist2) / 2);
  assert.ok(diffRatio < 0.01, `Arc length steps should be uniform within 1%: diffRatio=${diffRatio}`);

  // 100% deterministic float64 equality across runs
  const compiled2 = compileBezierCurve(curveDef, 32);
  assert.deepEqual(compiled.lut, compiled2.lut);
  assert.deepEqual(compiled.ctrl, compiled2.ctrl);
});

test('4. Dynamic multi-sector S4+, registerLevel, resolveLevelFromHash, patchLevel, fetch mocks, and reset', async () => {
  resetBuiltinLevels();
  const initialCount = getLevelCount();

  const s4Def = {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 4,
    key: 'sector4',
    name: 'Sector 4',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    title: 'Sector 4 Canyon Test',
    campaignChain: true,
    scenery: { props: [] },
    bezierCurves: [
      {
        id: 'canyon_flyby',
        durationSec: 4.0,
        points: [
          { co: [0, 10, 0], handleLeft: [-1, 10, 0], handleRight: [1, 10, 0] },
          { co: [5, 15, -100], handleLeft: [4, 15, -90], handleRight: [6, 15, -110] },
        ],
      },
    ],
    waves: [
      {
        enemies: [{ kind: 'wasp', x: 0, y: 5, z: -50, pattern: 'bezier', bezierCurveId: 'canyon_flyby' }],
      },
    ],
    rings: [],
  };

  const reg = registerLevel(s4Def);
  assert.equal(reg.ok, true, `registerLevel s4 failed: ${reg.errors.join(', ')}`);
  assert.equal(getLevelCount(), initialCount + 1);
  assert.equal(getLevel(4)?.key, 'sector4');
  assert.equal(resolveLevelFromHash('#level4')?.levelId, 4);
  assert.equal(resolveLevelFromHash('#boss4')?.levelId, 4);
  assert.equal(getNextLevelId(3), 4);

  const curve = getCompiledBezierCurve(4, 'canyon_flyby');
  assert.ok(curve && curve.totalLength > 0);
  const slot = {
    kind: 'wasp',
    pattern: 'bezier',
    bezierCurve: curve,
    age: 0,
    floorY: 0,
    baseX: 0,
    baseY: 10,
    patternOffset: 0,
    currPos: { x: 0, y: 10, z: 0 },
  };
  for (let i = 0; i < 60; i++) {
    slot.age += 1 / 60;
    stepEnemyMotion(slot, 1 / 60);
  }
  assert.ok(slot.currPos.z < -20 && slot.currPos.z > -35);

  const patched = patchLevel(4, { bossArena: { backdropCullZ: -155 } });
  assert.equal(patched.ok, true);
  assert.equal(getLevel(4)?.bossArena?.backdropCullZ, -155);

  // Test loadLevelFromUrl & loadLevelsFromIndexUrl with mock fetch
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (url.toString().includes('index.json')) {
        return {
          ok: true,
          json: async () => ({ schemaVersion: 1, levels: [{ id: 4, file: 'sector_04.json' }] }),
        };
      }
      if (url.toString().includes('sector_04.json')) {
        return {
          ok: true,
          text: async () => JSON.stringify(s4Def),
          json: async () => s4Def,
        };
      }
      return { ok: false, status: 404 };
    };

    const resSingle = await loadLevelFromUrl('assets/studio/levels/sector_04.json', globalThis.fetch);
    assert.equal(resSingle.ok, true);
    const resIndex = await loadLevelsFromIndexUrl('assets/studio/levels/index.json', globalThis.fetch);
    assert.ok(resIndex.loaded.includes(4));
  } finally {
    globalThis.fetch = originalFetch;
  }

  resetBuiltinLevels();
  assert.equal(getLevelCount(), 3); // back to S1-S3
});

test('5. Exhaustive schema error paths, Bézier edge cases, and loader fallbacks', async () => {
  resetBuiltinLevels();
  // Schema error coverage: non-object, bad curves, bad props, bad enemies, bad waves, bad rings, bad patches
  assert.equal(validateLevelDefinition(null).ok, false);
  const badDef = {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 0,
    key: 'BAD KEY',
    name: '',
    biome: 'ocean',
    bossArchetype: 'iron_bastion',
    bezierCurves: [
      null,
      { id: '', durationSec: -1, points: [{ co: [0, 0, 0] }] },
      { id: 'c1', durationSec: 2, points: [null, { co: [1, 2], handleLeft: [0], handleRight: 'bad' }] },
    ],
    scenery: {
      props: [null, { kind: 'bad_prop', x: NaN, y: NaN, z: 0, scale: -1, rotY: NaN }],
    },
    waves: [
      null,
      {
        enemies: [
          null,
          { kind: 'bad_enemy', x: NaN, y: 0, z: 0, pattern: 'bad_pat', patternOffset: NaN },
          { kind: 'xfoil', x: 0, y: 5, z: -50, pattern: 'bezier', bezierCurveId: 'missing_curve' },
        ],
      },
    ],
    rings: [null, { x: NaN, y: 0, z: 0 }],
    initialEncounter: { enemies: ['bad'] },
  };
  const badRes = validateLevelDefinition(badDef);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.length >= 10);
  assert.equal(validateLevelDefinition({ ...badDef, rings: 'not-array', scenery: {} }).ok, false);

  assert.equal(validateLevelPatchPayload(null).ok, false);
  assert.equal(validateLevelPatchPayload({ action: 'unknown' }).ok, false);
  assert.equal(validateLevelPatchPayload({ action: 'teleport', z: NaN }).ok, false);
  assert.equal(validateLevelPatchPayload({ action: 'teleport', z: -10, levelId: 0 }).error, 'invalid_level_id');
  assert.equal(validateLevelPatchPayload({ action: 'replace', level: badDef }).ok, false);
  assert.equal(
    validateLevelPatchPayload({
      action: 'patch',
      levelId: 1,
      props: 'bad',
      waves: 'bad',
      rings: 'bad',
      bezierCurves: 'bad',
      teleportZ: NaN,
    }).ok,
    false
  );
  const stripped = validateLevelPatchPayload({
    action: 'patch',
    levelId: 1,
    props: 'bad',
    waves: 'bad',
    rings: 'bad',
    bezierCurves: 'bad',
  });
  assert.equal(stripped.ok, true);
  assert.equal(stripped.value?.props, undefined);
  assert.equal(
    validateLevelPatchPayload({
      action: 'patch',
      levelId: 1,
      props: [],
      waves: [],
      rings: [],
      bezierCurves: [],
      bossArena: { backdropCullZ: -170 },
      teleportZ: -50,
    }).ok,
    true
  );

  // Degenerate zero-length & closed Bézier curves
  const zeroCurve = compileBezierCurve({
    id: 'zero',
    durationSec: 0,
    closed: true,
    points: [
      { co: [2, 3, -4], handleLeft: [2, 3, -4], handleRight: [2, 3, -4] },
      { co: [2, 3, -4], handleLeft: [2, 3, -4], handleRight: [2, 3, -4] },
    ],
  });
  const zp = { x: 0, y: 0, z: 0 };
  const zt = { x: 0, y: 0, z: 0 };
  evaluateBezierCurve(zeroCurve, 0.5, zp, zt);
  assert.deepEqual(zp, { x: 2, y: 3, z: -4 });

  const closedCurve = compileBezierCurve({
    id: 'loop',
    durationSec: 4,
    closed: true,
    relativeToFloor: true,
    points: [
      { co: [0, 5, -20], handleLeft: [-4, 5, -20], handleRight: [4, 5, -20] },
      { co: [8, 8, -40], handleLeft: [8, 8, -30], handleRight: [8, 8, -50] },
      { co: [-8, 8, -40], handleLeft: [-8, 8, -50], handleRight: [-8, 8, -30] },
    ],
  });
  assert.equal(closedCurve.segCount, 3);
  evaluateBezierCurve(closedCurve, 0.9, zp, zt);
  assert.ok(Number.isFinite(zp.x) && Number.isFinite(zt.z));

  // Registry helpers, patchLevel branches, hash resolution, fallback lookups, and fetch errors
  assert.equal(getAllLevels().length, 3);
  assert.equal(patchLevel(99, { props: [] }).ok, false);
  assert.equal(
    patchLevel(1, {
      bezierCurves: [
        {
          id: 's1_c',
          durationSec: 3,
          points: [
            { co: [0, 5, -20], handleLeft: [0, 5, -15], handleRight: [0, 5, -25] },
            { co: [5, 8, -80], handleLeft: [5, 8, -75], handleRight: [5, 8, -85] },
          ],
        },
      ],
      waves: [{ enemies: [{ kind: 'xfoil', x: 0, y: 8, z: -50, pattern: 'bezier', bezierCurveId: 's1_c' }] }],
      rings: [{ x: 0, y: 8, z: -40, isUpgrade: true }],
      props: [{ kind: 'oilrig', x: 0, y: 0, z: -60, scale: 1, rotY: 0 }],
    }).ok,
    true
  );
  assert.ok(getCompiledBezierCurve(1, 's1_c'));
  assert.equal(getCompiledBezierCurve(99, 'nope'), null);

  // Non-chained S4 should not auto-advance from S3
  const s4NoChain = {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 4,
    key: 's4_custom',
    name: 'S4',
    biome: 'jungle',
    bossArchetype: 'mecha_boa',
    scenery: { props: [] },
    waves: [{ enemies: [{ kind: 'xfoil', x: 0, y: 8, z: -50 }] }],
    rings: [],
  };
  assert.equal(registerLevel(s4NoChain).ok, true);
  assert.equal(getNextLevelId(3), 0);
  assert.equal(resolveLevelFromHash('').levelId, 1);
  assert.equal(resolveLevelFromHash('#canyon').levelId, 2);
  assert.equal(resolveLevelFromHash('#unknown_hash').levelId, 1);
  assert.equal(getBiomeForLevel(99), 'ocean');
  assert.equal(getBossArchetype(99), 'iron_bastion');
  assert.equal(getBossBackdropCullZForLevel(99), -180);

  // Fetch error paths
  assert.equal((await loadLevelFromUrl('x', /** @type {any} */ (null))).ok, false);
  assert.deepEqual((await loadLevelsFromIndexUrl('x', /** @type {any} */ (null))).errors, ['fetch_unavailable']);
  const failFetch = /** @type {any} */ (async () => ({ ok: false, status: 500 }));
  assert.equal((await loadLevelFromUrl('x', failFetch)).errors[0], 'http_500');
  assert.equal((await loadLevelsFromIndexUrl('x', failFetch)).errors[0], 'http_500');
  const mixedFetch = /** @type {any} */ (
    async (u) => {
      if (String(u).includes('index.json')) {
        return {
          ok: true,
          json: async () => ({
            levels: [
              { id: 1, file: 'sector_01.json', builtin: true },
              { id: 9, file: 'broken.json', builtin: false },
            ],
          }),
        };
      }
      return { ok: false, status: 404 };
    }
  );
  const mixRes = await loadLevelsFromIndexUrl('assets/studio/levels/index.json', mixedFetch);
  assert.equal(mixRes.errors.length, 1);
  resetBuiltinLevels();
});

test('6. Multi-sector registry, custom canyon/jungle scenery, debugApi Phase 2 methods, and missionDirector S4+', () => {
  resetBuiltinLevels();
  const baseMat = new THREE.MeshBasicMaterial();
  const canyonMats = /** @type {any} */ ({
    canyonRockMat: baseMat,
    canyonButteMat: baseMat,
    canyonBridgeMat: baseMat,
    canyonBridgeStoneMat: baseMat,
    canyonBridgeYellowMat: baseMat,
    canyonBoulderMat: baseMat,
    oilRigMat: baseMat,
    yellowModuleMat: baseMat,
    riverFoamMat: baseMat,
    hdrStrobeMat: baseMat,
  });
  const canyonGroup = new THREE.Group();
  const cCustom = spawnCanyonScenery(canyonGroup, canyonMats, {
    scenery: {
      props: [
        { kind: 'bridge', z: -60, scale: 1.2, rotY: 0.2 },
        { kind: 'canyoncliff', x: -20, z: -80 },
        { kind: 'butte', x: 15, z: -90, variant: 'tall' },
        { kind: 'butte', x: -15, z: -100, variant: 'short' },
        { kind: 'boulder', x: 5, z: -50 },
      ],
    },
  });
  assert.equal(cCustom.length, 5);
  assert.equal(spawnCanyonScenery(new THREE.Group(), canyonMats, null).length, 0);

  const jungleMats = /** @type {any} */ ({
    jungleBarkMat: baseMat,
    jungleCanopyMat: baseMat,
    jungleRockMat: baseMat,
    jungleMossMat: baseMat,
    jungleWoodMat: baseMat,
    jungleThatchMat: baseMat,
    jungleStoneMat: baseMat,
    jungleGoldMat: baseMat,
    jungleLilyMat: baseMat,
    jungleFlowerMat: baseMat,
    jungleRopeMat: baseMat,
    jungleFoliageCardMat: baseMat,
    waterfallRockMat: baseMat,
    waterfallCanopyDeepMat: baseMat,
    waterfallCanopyMidMat: baseMat,
    waterfallCanopySunMat: baseMat,
    riverFoamMat: baseMat,
  });
  const mockGpu = { getOrCreateMaterial: (_k, fn) => fn() };
  const jCustom = spawnJungleScenery(new THREE.Group(), jungleMats, null, mockGpu, {
    corridor: {},
    bossArena: { hasBackdrop: false },
    waterfall: { startZ: -200 },
    scenery: {
      props: [
        { kind: 'junglearch', z: -80, scale: 1.1, rotY: 0.1 },
        { kind: 'junglebank', x: -20, z: -60 },
        { kind: 'unknown_jungle_kind', x: 10, z: -70 },
      ],
    },
  });
  assert.equal(jCustom.length, 4);
  assert.equal(jCustom.bossBackdrop, undefined);
  assert.equal(spawnJungleScenery(new THREE.Group(), jungleMats, null, null, null).length, 0);

  // resolveSectorEntitySpec for S4 (canyon), S5 (jungle), S6 (ocean), and unknown
  assert.equal(resolveSectorEntitySpec(99), null);
  for (const [id, biome, bossArchetype] of [
    [4, 'canyon', 'canyon_goliath'],
    [5, 'jungle', 'mecha_boa'],
    [6, 'ocean', 'iron_bastion'],
  ]) {
    registerLevel({
      schemaVersion: LEVEL_SCHEMA_VERSION,
      id,
      key: `s${id}`,
      name: `S${id}`,
      biome,
      bossArchetype,
      scenery: { props: [] },
      waves: [{ enemies: [{ kind: 'xfoil', x: 0, y: 8, z: -50 }] }],
      rings: [],
    });
    const spec = resolveSectorEntitySpec(Number(id));
    assert.ok(spec && spec.level === id);
    const dummyList = /** @type {any} */ ([]);
    dummyList.bossBackdrop = new THREE.Group();
    const sh = spec.buildShadowRegistration(
      dummyList,
      { carrierHull: new THREE.Group(), root: new THREE.Group() },
      baseMat
    );
    const shNoOcean = spec.buildShadowRegistration(
      dummyList,
      { carrierHull: new THREE.Group(), root: new THREE.Group() },
      null
    );
    const rf = spec.buildReflectionRegistration(dummyList, baseMat);
    const rfNoOcean = spec.buildReflectionRegistration(dummyList, null);
    assert.equal(sh.level, id);
    assert.equal(shNoOcean.level, id);
    assert.equal(rf.level, id);
    assert.equal(rfNoOcean.level, id);
    spec.hydrateTextures?.({});
    assert.ok(
      Array.isArray(
        spec.spawnScenery(new THREE.Group(), biome === 'canyon' ? canyonMats : jungleMats, baseMat, null)
      )
    );
  }

  // Debug API Phase 2 methods
  let rebuilt = 0;
  let pausedRenders = 0;
  let teleZ = 0;
  const dbg = createDebugApi({
    state: { level: 1, shipDamage: {} },
    kin: {},
    arwing: {},
    boss: { root: new THREE.Group() },
    canyonBoss: { root: new THREE.Group() },
    boaBoss: { root: new THREE.Group() },
    arenas: { allEnemySlots: [] },
    sceneryList: [],
    canyonSceneryList: [],
    jungleSceneryList: [],
    extraSceneryLists: { 4: [] },
    hydrateSector: (lvl) => lvl === 4,
    rebuildSectorScenery: (lvl) => (lvl === 4 ? ((rebuilt += 1), true) : false),
    camera: new THREE.PerspectiveCamera(),
    orbitControls: {},
    settings: {},
    postfx: {},
    renderer: {},
    touch: {},
    gamepad: {},
    haptics: {},
    sim: {
      enterSector: () => {},
      enterLevel2: () => {},
      enterLevel3: () => {},
      teleportToZ: (z) => {
        teleZ = z;
      },
      resetAllCorridorScenery: () => {},
      syncSceneryVisibility: () => {},
      enterPhase2Boss: () => {},
      startBossReveal: () => {},
      startMission: () => {},
      retrySector: () => {},
      skipTransition: () => {},
      triggerNovaBomb: () => {},
      damageShipPart: () => [],
      repairShipParts: () => [],
      stepPhysics: () => {},
    },
    photo: { togglePhotoMode: () => {} },
    getLoopRef: () => ({ requestPausedRender: () => (pausedRenders += 1), getStats: () => ({}) }),
    flushOutbox: () => {},
  });
  dbg.enterSector(4);
  dbg.teleportToZ(-125);
  assert.equal(teleZ, -125);
  assert.equal(dbg.hydrateSector(4), true);
  assert.equal(dbg.rebuildSectorScenery(4), true);
  assert.equal(dbg.rebuildSectorScenery(99), false);
  assert.equal(rebuilt, 1);
  assert.ok(pausedRenders >= 2);

  // MissionDirector S4+ extraSceneryLists, S3 jumpToBoss waterfall branch, and fallback defeat comms
  const { state, kin } = createGameState();
  const fsm = { dispatch: () => {}, recordBossSubPhase: () => {} };
  const outbox = { emit: () => {} };
  const mkBoss = () => ({
    root: new THREE.Group(),
    bridgeCoreGroup: new THREE.Group(),
    subPhase: 'A',
    coreHp: 100,
    reset: () => {},
    isAerial: false,
    isSerpentine: false,
  });
  const boss = mkBoss();
  const extraList = /** @type {any} */ ([{ mesh: new THREE.Group() }]);
  extraList.bossBackdrop = new THREE.Group();
  const md = createMissionDirector({
    state,
    kin,
    fsm,
    boss,
    canyonBoss: mkBoss(),
    boaBoss: mkBoss(),
    arenas: {
      enemyPoolList: [{ activeCount: 0, activeIndices: [], slots: [], releaseAll: () => {} }],
      ringPoolList: [{ releaseAll: () => {} }],
      projectilePool: { releaseAll: () => {} },
      releaseAll: () => {},
    },
    canyonSceneryList: [],
    jungleSceneryList: [],
    extraSceneryLists: { 4: extraList },
    orbitControls: { enabled: false },
    outbox,
    director: { cancel: () => {}, start: () => {} },
    sector: {
      applyBiomeTargets: () => {},
      resetJungleCorridor: () => {},
      setFlightAltitude: () => {},
      syncSceneryVisibility: () => {},
      resetAllCorridorScenery: () => {},
      prepareBossArenaScenery: () => {},
    },
    bossSys: { resetBossBeam: () => {}, spawnBoss: () => {}, prepareBossReveal: () => {} },
    combat: {
      spawnFireball: () => {},
      resetInternalState: () => {},
      spawnRing: () => {},
      spawnWave: () => {},
      spawnEnemy: () => {},
    },
    getActiveBoss: () => boss,
    resolveLocationHash: () => '',
  });
  md.enterSector(4);
  md.startBossReveal(3);
  state.level = 99;
  md.triggerBossVictory();
  assert.equal(boss.subPhase, 'SINKING');

  resetBuiltinLevels();
});

test('7. PR #247 review regressions (R247-01..04): teleportZ bounds/O(1), rebuild GPU dispose, quotas, S4+ plateau restore', () => {
  resetBuiltinLevels();

  // R247-01: extreme finite teleportZ rejected by schema & safe O(1) modular wrap in sector.teleportToZ
  assert.equal(validateLevelPatchPayload({ action: 'patch', levelId: 1, teleportZ: -1e308 }).ok, false);
  assert.equal(validateLevelPatchPayload({ action: 'patch', levelId: 1, teleportZ: 5000 }).ok, false);
  const { state, kin } = createGameState();
  state.level = 1;
  const dummyMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  dummyMesh.position.set(0, 0, -40);
  const s1List = [
    {
      kind: 'oilrig',
      mesh: dummyMesh,
      currPos: new THREE.Vector3(0, 0, -40),
      prevPos: new THREE.Vector3(0, 0, -40),
    },
  ];
  const sec = createSectorController({
    state,
    kin,
    fsm: { dispatch: () => {} },
    scene: new THREE.Scene(),
    sceneryList: s1List,
    canyonSceneryList: [],
    jungleSceneryList: [],
    outbox: { emit: () => {} },
    env: { applyBiomeTargets: () => {} },
    spawnEnemy: () => {},
    spawnRing: () => {},
  });
  sec.teleportToZ(NaN);
  assert.equal(state.worldScrollZ, 0);
  sec.teleportToZ(-1e308);
  assert.equal(state.worldScrollZ, 2500);
  assert.ok(Number.isFinite(s1List[0].currPos.z));

  // R247-03: cardinality quotas reject oversized payloads before LUT compilation
  const tooManyProps = Array.from({ length: LEVEL_LIMITS.maxProps + 1 }, () => ({ kind: 'oilrig', x: 0, z: -20 }));
  assert.equal(
    validateLevelPatchPayload({ action: 'patch', levelId: 1, props: tooManyProps }).error,
    'quota_exceeded:props'
  );
  const hugeCurve = {
    id: 'big',
    durationSec: 4,
    points: Array.from({ length: LEVEL_LIMITS.maxPointsPerCurve + 1 }, (_, i) => ({
      co: [0, 5, -i],
      handleLeft: [0, 5, -i],
      handleRight: [0, 5, -i],
    })),
  };
  const overDef = {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 7,
    key: 'over7',
    name: 'X'.repeat(500),
    biome: 'ocean',
    bossArchetype: 'iron_bastion',
    bezierCurves: [hugeCurve],
    scenery: { props: tooManyProps },
    waves: Array.from({ length: LEVEL_LIMITS.maxWaves + 1 }, () => ({
      enemies: [{ kind: 'xfoil', x: 0, y: 5, z: -20 }],
    })),
    rings: Array.from({ length: LEVEL_LIMITS.maxRings + 1 }, () => ({ x: 0, y: 5, z: -20 })),
  };
  const overRes = validateLevelDefinition(overDef);
  assert.equal(overRes.ok, false);
  assert.ok(overRes.errors.includes('scenery.props:quota'));
  assert.ok(overRes.errors.includes('waves'));
  assert.ok(overRes.errors.includes('rings'));
  const manyCurves = Array.from({ length: LEVEL_LIMITS.maxCurves + 1 }, (_, i) => ({
    id: `c${i}`,
    durationSec: 2,
    points: [
      { co: [0, 5, 0], handleLeft: [0, 5, 0], handleRight: [0, 5, 0] },
      { co: [1, 5, -10], handleLeft: [1, 5, -10], handleRight: [1, 5, -10] },
    ],
  }));
  assert.equal(
    validateLevelDefinition({
      ...overDef,
      bezierCurves: manyCurves,
      scenery: { props: [] },
      waves: [{ enemies: [] }],
      rings: [],
    }).ok,
    false
  );
  const tooManyEnemies = Array.from({ length: 10 }, () => ({
    enemies: Array.from({ length: 30 }, () => ({ kind: 'xfoil', x: 0, y: 5, z: -20 })),
  }));
  const teRes = validateLevelDefinition({
    ...overDef,
    bezierCurves: [],
    scenery: { props: [] },
    waves: tooManyEnemies,
    rings: [],
  });
  assert.equal(teRes.ok, false);
  assert.ok(teRes.errors.includes('waves.totalEnemies'));

  // R247-04: checkpoint restore on S4+ with jungle plateauY & waterfall + extra backdrop hidden
  registerLevel({
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 4,
    key: 's4_jungle',
    name: 'S4 Jungle',
    biome: 'jungle',
    bossArchetype: 'mecha_boa',
    corridor: { plateauY: 12.5 },
    waterfall: { startZ: -900, dropHeight: 12.5 },
    scenery: { props: [] },
    waves: [{ enemies: [{ kind: 'xfoil', x: 0, y: 8, z: -50 }] }],
    rings: [],
  });
  const cpState = createGameState();
  cpState.state.level = 4;
  cpState.state.fsm = {
    current: GAME_STATE.CORRIDOR_PLAY,
    prev: GAME_STATE.TITLE,
    stateTime: 0,
    activePhase: 1,
    returnState: null,
  };
  cpState.state.rngState = 12345;
  cpState.state.vfxRngState = 54321;
  let resetJungleFloor = -1;
  const s4Backdrop = new THREE.Group();
  s4Backdrop.visible = true;
  const cpRt = createSectorCheckpointRuntime({
    state: cpState.state,
    kin: cpState.kin,
    boss: { root: new THREE.Group() },
    canyonBoss: { root: new THREE.Group() },
    boaBoss: { root: new THREE.Group() },
    arenas: { resetDeterministic: () => {} },
    jungleSceneryList: [],
    extraSceneryLists: { 4: Object.assign([], { bossBackdrop: s4Backdrop }) },
    outbox: { clear: () => {} },
    physicsEngine: { resetShipParts: () => {} },
    director: { cancel: () => {} },
    sector: {
      resetAllCorridorScenery: () => {},
      applyBiomeTargets: () => {},
      resetJungleCorridor: (fy) => {
        resetJungleFloor = fy;
      },
      syncSceneryVisibility: () => {},
    },
    combat: { resetInternalState: () => {}, getDamageVfxTimer: () => 0, setDamageVfxTimer: () => {} },
    savePrevState: () => {},
  });
  const bytes = cpRt.capture({ tick: 100 });
  cpRt.restore(bytes);
  assert.equal(resetJungleFloor, 12.5);
  assert.equal(s4Backdrop.visible, false);

  // R247-02: rebuildSectorScenery disposes old InstancedMesh & exclusive non-cached geometries, never process-cached AO geos
  const baseMat = new THREE.MeshBasicMaterial();
  const mats = new Proxy({}, { get: () => baseMat });
  const scene = new THREE.Scene();
  const world = buildWorldEntities({
    scene,
    materials: mats,
    textures: mats,
    gfx: {
      gpuResourceManager: { tagResource: () => {} },
      staticShadows: { registerSectorCasters: () => {} },
      waterReflections: { registerArwingProxy: () => {}, registerSectorProxies: () => {} },
      shipReflections: { bindArwing: () => {} },
      precomputedGi: { registerSector: () => {} },
      bindArwingBakedAo: () => {},
      bindS1EnemiesBakedAo: () => {},
      bindS2EnemiesBakedAo: () => {},
      bindS3EnemiesBakedAo: () => {},
    },
    deferSectors: true,
  });
  let disposedInstanced = 0;
  let disposedExclusiveGeo = 0;
  let disposedCachedAoGeo = 0;
  const exclusiveGeo = new THREE.BoxGeometry(1, 1, 1);
  exclusiveGeo.dispose = () => {
    disposedExclusiveGeo += 1;
  };
  const cachedAoGeo = new THREE.BoxGeometry(1, 1, 1);
  cachedAoGeo.userData = { aoEntityId: 's1_oil_rig' };
  cachedAoGeo.dispose = () => {
    disposedCachedAoGeo += 1;
  };
  const exMesh = new THREE.Mesh(exclusiveGeo, baseMat);
  const aoMesh = new THREE.Mesh(cachedAoGeo, baseMat);
  world.sceneryList.push({ mesh: exMesh }, { mesh: aoMesh });
  for (const im of world.sceneryList.instancedMeshes || []) {
    const orig = im.dispose.bind(im);
    im.dispose = () => {
      disposedInstanced += 1;
      orig();
    };
  }
  assert.equal(world.rebuildSectorScenery(1), true);
  assert.ok(disposedInstanced > 0, 'Expected old InstancedMesh buffers disposed on rebuild');
  assert.equal(disposedExclusiveGeo, 1, 'Expected exclusive non-cached geometry disposed');
  assert.equal(disposedCachedAoGeo, 0, 'Process-cached AO geometry must NOT be disposed');

  resetBuiltinLevels();
});

test('8. Lot 1 v2 lazy isolation: invalid schemaVersion rejected, v2_runtime_not_loaded guard, ensureV2RuntimeLoaded registers core+runtime', async () => {
  const { getV2RailRuntime, getV2SplineCore, registerV2RailRuntime, registerV2SplineCore } =
    await import('../src/core/v2RailBridge.js');
  const badSchema = registerLevel({
    schemaVersion: 99,
    id: 50,
    key: 'bad_schema',
    name: 'Bad Schema',
    biome: 'ocean',
    bossArchetype: 'iron_bastion',
    scenery: { props: [] },
    waves: [{ enemies: [{ kind: 'xfoil', x: 0, y: 8, z: -50 }] }],
    rings: [],
  });
  assert.equal(badSchema.ok, false);
  assert.ok(badSchema.errors.includes('invalid_schema_version'));

  await ensureV2RuntimeLoaded();
  assert.ok(getV2SplineCore(), 'ensureV2RuntimeLoaded must register v2 spline core');
  assert.ok(getV2RailRuntime(), 'ensureV2RuntimeLoaded must register v2 rail runtime');

  const prevCore = getV2SplineCore();
  const prevRuntime = getV2RailRuntime();
  const v2Sample = {
    schemaVersion: 2,
    id: 51,
    key: 'v2_unloaded',
    name: 'V2 Unloaded',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    corridorSpline: {
      points: [
        { co: [0, 0, 0], handleLeft: [0, 0, 20], handleRight: [0, 0, -20] },
        { co: [0, 0, -400], handleLeft: [0, 0, -380], handleRight: [0, 0, -420] },
      ],
    },
    segments: [{ id: 'seg0', kind: 'corridor', startS: 0, endS: 400 }],
    scenery: { props: [] },
    waves: [],
    rings: [],
  };
  try {
    registerV2SplineCore(null);
    const guardCore = registerLevel(v2Sample);
    assert.equal(guardCore.ok, false);
    assert.deepEqual(guardCore.errors, ['v2_runtime_not_loaded']);

    registerV2SplineCore(prevCore);
    registerV2RailRuntime(null);
    const guardRuntime = registerLevel(v2Sample);
    assert.equal(guardRuntime.ok, false);
    assert.deepEqual(guardRuntime.errors, ['v2_runtime_not_loaded']);
  } finally {
    registerV2SplineCore(prevCore);
    registerV2RailRuntime(prevRuntime);
    resetBuiltinLevels();
  }
});
