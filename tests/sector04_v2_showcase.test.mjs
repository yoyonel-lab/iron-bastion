// @ts-check
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { CMD, createCommandBus } from '../src/core/commandBus.js';
import { MIN_BRANCH_TELEGRAPH_LEAD_S, compileCorridorSpline } from '../src/core/corridorSpline.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { LEVEL_SCHEMA_VERSION_V2, validateLevelDefinition } from '../src/core/levelSchema.js';
import { FIXED_DT } from '../src/core/math.js';
import { S4_STUDIO_LEVEL_URL, V2_RAIL_DEMO_LEVEL_ID, buildV2RailDemoLevel } from '../src/core/v2DemoLevel.js';
import { createAppController } from '../src/app/appController.js';
import { wireGameplayAndInputs } from '../src/app/gameplayWiring.js';
import {
  ensureV2DemoLevelRegistered,
  ensureV2ForkBeacons,
  getLastS4LoadSource,
  launchReplayMode,
} from '../src/app/replayWiring.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { getLevel, registerLevel, resetBuiltinLevels } from '../src/gameplay/levelLoader.js';
import { updateSceneryVisuals } from '../src/graphics/sceneVisualSystems.js';
import { createDomMock } from './helpers/mocks.mjs';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEVELS_DIR = path.join(REPO_ROOT, 'assets', 'studio', 'levels');

const EXPECTED_S1_S3_SHA256 = Object.freeze({
  'sector_01.json': 'ca9ad982fab5ae75cd4d34cdb16581edc6334e2b718507e1f6d59b59caf6f4b0',
  'sector_02.json': 'fec78b35838af7c73ad906961056102d1c4acc4211e587d575473f2058392a3c',
  'sector_03.json': 'fb4e737a4d984c4fea3617d8dbbd24fa9a971c7ad6efc8a7a8bb7578acf108e2',
});

const readJson = (file) => JSON.parse(fs.readFileSync(path.join(LEVELS_DIR, file), 'utf8'));

function detectFrozenSlot(scenery, prevZByIdx) {
  let frozen = false;
  for (let i = 0; i < scenery.length; i++) {
    const slot = scenery[i];
    if (slot.v2Culled || slot.approachCleared) {
      prevZByIdx.delete(i);
      continue;
    }
    const prevZ = prevZByIdx.get(i);
    if (prevZ !== undefined && Math.abs(slot.currPos.z - prevZ) < 1e-6) frozen = true;
    prevZByIdx.set(i, slot.currPos.z);
  }
  return frozen;
}

function resolvePilotTargetU(s, tick, fork1Side, fork2Side) {
  if (s >= 450 && s < 710) return fork1Side === 'left' ? -10.5 : 10.5;
  if (s >= 1360 && s < 1650) return fork2Side === 'left' ? -10.5 : 10.5;
  return Math.sin(tick * 0.04) * 2.5;
}

function stepPilotTick(g, tick, fork1Side, fork2Side) {
  const s = g.state.worldScrollZ;
  const targetU = resolvePilotTargetU(s, tick, fork1Side, fork2Side);
  const floor = g.state.v2Rail?.frame ? g.state.v2Rail.frame.floorY : 0;
  const baseV = (s < 1240 ? fork1Side : fork2Side) === 'left' ? 7.5 : 5.4;
  g.state.terrainInvulnTimer = 0;
  Object.assign(g.state.tickInput, {
    active: true,
    sx: Math.max(-1, Math.min(1, (targetU - g.kin.shipPos.x) * 0.16)),
    sy: Math.max(-1, Math.min(1, (floor + baseV - g.kin.shipPos.y) * 0.18)),
    bank: 0,
    boost: 0,
    brake: 0,
  });
  g.sim.savePrevState();
  g.sim.stepPhysics(FIXED_DT);
  const hit = g.state.terrainInvulnTimer > 0;
  g.sim.outbox.clear();
  return hit;
}

function flyRouteCombination(g, scenery, fork1Side, fork2Side) {
  g.sim.startMission({ startLevel: V2_RAIL_DEMO_LEVEL_ID, jumpToBoss: false });
  g.state.phaseInvulnTimer = g.state.terrainInvulnTimer = g.state.invulnTimer = 0;
  g.state.fireHeld = true;
  let terrainHits = 0;
  let ghostFrozen = false;
  const prevZByIdx = new Map();

  for (let tick = 0; tick < 2600; tick++) {
    if (stepPilotTick(g, tick, fork1Side, fork2Side)) terrainHits++;
    updateSceneryVisuals(scenery, 0.5, g.state.simTime, g.camera, g.state, g.arenas, FIXED_DT, false, {
      scrollZ: g.state.worldScrollZ,
      biomeMix: 1,
      jungleMix: 0,
      swellTime: g.state.simTime,
      swellHeight: 1,
    });
    if (g.state.fsm.current === GAME_STATE.CORRIDOR_PLAY && detectFrozenSlot(scenery, prevZByIdx)) {
      ghostFrozen = true;
    }
    if (g.state.fsm.current === GAME_STATE.BOSS_APPROACH) break;
  }
  return {
    endFsm: g.state.fsm.current,
    terrainHits,
    ghostFrozen,
    choices: g.state.v2Rail?.branchChoices.map((c) => c.branchId) || [],
    score: g.state.score,
  };
}

test('S4 sector_04.json v2 schema, index parity, altitude relief, curves & S1..S3 SHA-256 lock', () => {
  for (const [file, expectedHash] of Object.entries(EXPECTED_S1_S3_SHA256)) {
    const raw = fs.readFileSync(path.join(LEVELS_DIR, file));
    const actual = crypto.createHash('sha256').update(raw).digest('hex');
    assert.equal(actual, expectedHash, `${file} must remain bit-exact`);
  }

  const s4 = readJson('sector_04.json');
  const idx = readJson('index.json');
  const idxEntry = idx.levels.find((row) => row.id === 4);
  assert.ok(idxEntry, 'index.json must declare Sector 4');
  assert.equal(idxEntry.name, s4.name);
  assert.equal(idxEntry.builtin, false);

  const val = validateLevelDefinition(s4);
  assert.equal(val.ok, true, `sector_04.json validation failed: ${val.errors.join(', ')}`);
  assert.equal(val.value.schemaVersion, LEVEL_SCHEMA_VERSION_V2);
  assert.deepEqual(val.value.hashes, ['#level4', '#s4', '#boss4']);
  assert.equal(val.value.campaignChain, false);
  assert.ok(val.value.corridorSpline.points.length <= 12);

  const spline = compileCorridorSpline(val.value.corridorSpline);
  assert.ok(spline.maxFloorY > spline.minFloorY + 4, 'S4 trunk must feature continuous altitude relief');
  assert.ok(
    val.value.bossArena.anchorS + 250 <= spline.totalLength,
    `Expected >=250 m margin before spline end, got ${spline.totalLength - val.value.bossArena.anchorS}`
  );

  const forks = val.value.segments.filter((seg) => seg.kind === 'branch_split');
  assert.ok(forks.length >= 2, `Expected >=2 branch_split forks, got ${forks.length}`);
  for (const fk of forks) {
    assert.ok(fk.telegraphLeadS >= MIN_BRANCH_TELEGRAPH_LEAD_S);
    assert.ok(fk.gates.some((g) => g.uRange[0] <= 0 && g.uRange[1] >= 0));
  }

  const curveIds = val.value.bezierCurves.map((c) => c.id);
  assert.ok(curveIds.includes('s4_s_swoop_l') && curveIds.includes('s4_s_swoop_r'));

  // Exact single-source parity with offline fallback builder
  assert.deepEqual(s4, buildV2RailDemoLevel());
});

test('S4 headless 60 Hz playthrough covers all 4 route combinations with 0 collisions and 0 ghosts', () => {
  resetBuiltinLevels();
  const s4 = readJson('sector_04.json');
  const reg = registerLevel(s4, validateLevelDefinition);
  assert.equal(reg.ok, true);

  const extraSceneryLists = {};
  const g = createHeadlessGame({ seed: 202604, extraSceneryLists });
  const scenery = spawnCanyonScenery(g.dynamicGroup, g.mats, reg.level);
  extraSceneryLists[V2_RAIL_DEMO_LEVEL_ID] = scenery;

  const combos = [
    ['left', 'left', ['high_ridge', 'upper_skyway']],
    ['left', 'right', ['high_ridge', 'lower_trench']],
    ['right', 'left', ['low_gorge', 'upper_skyway']],
    ['right', 'right', ['low_gorge', 'lower_trench']],
  ];
  for (const [f1, f2, expectedChoices] of combos) {
    const res = flyRouteCombination(g, scenery, f1, f2);
    assert.equal(res.endFsm, GAME_STATE.BOSS_APPROACH, `${f1}+${f2} must reach BOSS_APPROACH`);
    assert.equal(res.terrainHits, 0, `${f1}+${f2} must incur 0 terrain collisions`);
    assert.equal(res.ghostFrozen, false, `${f1}+${f2} must have 0 ghost scenery props`);
    assert.deepEqual(res.choices, expectedChoices, `${f1}+${f2} route mismatch`);
  }
  resetBuiltinLevels();
});

test('S4 dynamic loading: fetch-first with offline fallback & async CMD.MISSION_START only for S4+', async () => {
  resetBuiltinLevels();
  const s4 = readJson('sector_04.json');
  let fetchedUrl = '';
  const mockFetch = async (url) => {
    fetchedUrl = String(url);
    return { ok: true, json: async () => s4 };
  };
  const idFetched = await ensureV2DemoLevelRegistered({ fetchImpl: mockFetch });
  assert.equal(idFetched, V2_RAIL_DEMO_LEVEL_ID);
  assert.equal(fetchedUrl, S4_STUDIO_LEVEL_URL);
  assert.equal(getLastS4LoadSource(), 'json');
  assert.equal(getLevel(V2_RAIL_DEMO_LEVEL_ID)?.schemaVersion, 2);

  resetBuiltinLevels();
  const origWarnS4 = console.warn;
  const s4Warns = [];
  console.warn = (...args) => s4Warns.push(args.join(' '));
  let idFallback;
  try {
    idFallback = await ensureV2DemoLevelRegistered({
      fetchImpl: async () => {
        throw new Error('offline');
      },
    });
  } finally {
    console.warn = origWarnS4;
  }
  assert.equal(idFallback, V2_RAIL_DEMO_LEVEL_ID);
  assert.equal(getLastS4LoadSource(), 'mirror');
  assert.ok(
    s4Warns.some((w) => w.includes('S4 fallback')),
    'offline fallback must log a warning'
  );
  assert.equal(getLevel(V2_RAIL_DEMO_LEVEL_ID)?.schemaVersion, 2);

  // AppController keeps S1-S3 sync and awaits ensureLevelLoaded for S4+
  const bus = createCommandBus();
  const calls = [];
  const loaded = [];
  createAppController({
    commandBus: bus,
    state: {},
    keys: {},
    sim: { startMission: (o) => calls.push(o) },
    world: {},
    audio: {},
    photo: {},
    uiShell: {},
    ensureLevelLoaded: (o) => {
      if (o?.startLevel >= 4) {
        return Promise.resolve().then(() => loaded.push(o.startLevel));
      }
      return null;
    },
  });
  bus.dispatch(CMD.MISSION_START, { startLevel: 1 });
  assert.equal(calls.length, 1, 'S1 must launch synchronously without microtask deferral');
  const p4 = bus.dispatch(CMD.MISSION_START, { startLevel: 4 });
  assert.equal(calls.length, 1, 'S4 waits for lazy load before calling sim.startMission');
  await p4;
  assert.deepEqual(loaded, [4]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { startLevel: 4 });

  // Stale async S4 load superseded by S1 launch, ABORT, RETRY, or load failure must NOT start stale mission
  let resolveStale;
  let rejectLoad;
  const raceBus = createCommandBus();
  const raceCalls = [];
  let retries = 0;
  const synced = [];
  const origWarnApp = console.warn;
  console.warn = () => {};
  createAppController({
    commandBus: raceBus,
    state: {},
    keys: {},
    sim: { startMission: (o) => raceCalls.push(o), retrySector: () => retries++ },
    world: {},
    audio: {},
    photo: {},
    uiShell: { syncStartScreen: () => synced.push(true) },
    ensureLevelLoaded: (o) => {
      if (o?.startLevel === 4) return new Promise((r) => (resolveStale = r));
      if (o?.startLevel === 5) return new Promise((_, rej) => (rejectLoad = rej));
      return null;
    },
  });
  try {
    const staleP = raceBus.dispatch(CMD.MISSION_START, { startLevel: 4 });
    raceBus.dispatch(CMD.MISSION_START, { startLevel: 1 });
    resolveStale();
    await staleP;
    assert.deepEqual(raceCalls, [{ startLevel: 1 }], 'Stale S4 promise must be cancelled by newer S1 start');

    const abortP = raceBus.dispatch(CMD.MISSION_START, { startLevel: 4 });
    raceBus.dispatch(CMD.MISSION_ABORT);
    resolveStale();
    await abortP;
    assert.equal(raceCalls.length, 1, 'CMD.MISSION_ABORT must cancel in-flight S4 load');

    const retryP = raceBus.dispatch(CMD.MISSION_START, { startLevel: 4 });
    raceBus.dispatch(CMD.MISSION_RETRY);
    resolveStale();
    await retryP;
    assert.equal(retries, 1);
    assert.equal(raceCalls.length, 1, 'CMD.MISSION_RETRY must cancel in-flight S4 load');

    const failP = raceBus.dispatch(CMD.MISSION_START, { startLevel: 5 });
    rejectLoad(new Error('network_down'));
    await failP;
    assert.equal(raceCalls.length, 1, 'Rejected level load must not invoke sim.startMission');
    assert.ok(synced.length >= 2, 'MIN-3: rejected load must refresh start screen UI');
  } finally {
    console.warn = origWarnApp;
  }

  resetBuiltinLevels();
});

test('S4 single-flight registration, conditional ?replay=last S4 loading & beacon failure backoff/reset', async () => {
  resetBuiltinLevels();
  const s4 = readJson('sector_04.json');
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  let resolveFetch;
  const fetchGate = new Promise((r) => {
    resolveFetch = () => r({ ok: true, json: async () => s4 });
  });
  globalThis.fetch = () => {
    fetchCalls++;
    return fetchGate;
  };
  try {
    const p1 = ensureV2DemoLevelRegistered();
    const p2 = ensureV2DemoLevelRegistered();
    assert.equal(p1, p2, 'concurrent default calls must share one single-flight promise');
    resolveFetch();
    const [id1, id2] = await Promise.all([p1, p2]);
    assert.equal(id1, V2_RAIL_DEMO_LEVEL_ID);
    assert.equal(id2, V2_RAIL_DEMO_LEVEL_ID);
    assert.equal(fetchCalls, 1, 'concurrent calls must perform exactly 1 fetch');

    // ?replay=last with sector_id 1 must NOT register S4; sector_id 4 MUST register S4
    for (const [sectorId, expectS4] of [
      [1, false],
      [4, true],
    ]) {
      resetBuiltinLevels();
      let lastFetch = 0;
      globalThis.fetch = async () => {
        lastFetch++;
        return { ok: true, json: async () => s4 };
      };
      const mockRec = {
        readLastReplaySummary: async () => ({ sector_id: sectorId }),
        replayLastRun: async () => ({ ok: true }),
      };
      const mockB = {
        splash: { dismissImmediate() {}, revealStartMenu() {} },
        refs: { ensureReplayRecorder: async () => mockRec, replayRecorder: mockRec, loop: { start() {} } },
        exposeDebugApi: async () => {},
        audio: { ensureAllScores: async () => {} },
        mountReplayBar: async () => {},
      };
      await launchReplayMode(mockB, 'last', true);
      assert.equal(Boolean(getLevel(4)), expectS4, `sector_id=${sectorId} S4 registered mismatch`);
      assert.equal(lastFetch, expectS4 ? 1 : 0);
    }
  } finally {
    globalThis.fetch = origFetch;
    resetBuiltinLevels();
  }

  // Beacon transient import failure sets backoff timer, skips during backoff, recovers on mission restart reset
  const fakeGroup = { visible: false };
  const fakeScene = { add() {} };
  const bBeacon = { refs: {}, gfx: { scene: fakeScene } };
  let tries = 0;
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    await ensureV2ForkBeacons(bBeacon, async () => {
      tries++;
      throw new Error('transient');
    });
    assert.equal(tries, 1);
    assert.equal(bBeacon.refs._v2FbF, 1);
    assert.ok(bBeacon.refs._v2FbNextAt > Date.now());
    // During active backoff window, returns null without retrying
    const skipped = ensureV2ForkBeacons(bBeacon, async () => {
      tries++;
      return { createV2ForkBeacons: () => ({ group: fakeGroup }) };
    });
    assert.equal(skipped, null);
    assert.equal(tries, 1);
    // Simulate onMissionStart reset -> retries and succeeds immediately
    bBeacon.refs._v2FbF = 0;
    bBeacon.refs._v2FbNextAt = 0;
    await ensureV2ForkBeacons(bBeacon, async () => {
      tries++;
      return { createV2ForkBeacons: () => ({ group: fakeGroup }) };
    });
    assert.equal(tries, 2);
    assert.equal(bBeacon.refs.v2ForkBeacons?.group, fakeGroup);
  } finally {
    console.warn = origWarn;
  }
});

test('MIN-4: gameplayWiring rejects unavailable S5+ level load instead of swallowing error', async () => {
  createDomMock();
  resetBuiltinLevels();
  const origFetch = globalThis.fetch;
  const origWarn = console.warn;
  const warnings = [];
  const started = [];
  let syncedCount = 0;
  const bus = createCommandBus();
  const b = {
    state: {},
    keys: {},
    gfx: {
      renderer: { domElement: { addEventListener() {} } },
      setExposurePulse() {},
      setDesaturate() {},
      setFogNear() {},
    },
    world: { arenas: {}, arwing: null },
    sim: { startMission: (o) => started.push(o), outbox: { clear() {} } },
    audio: {},
    comms: {},
    haptics: {},
    commandBus: bus,
    sessionFsm: { isReplaySession: () => false },
    clearInputs: () => {},
    replayCloud: { scheduleRunUpload: async () => {} },
    refs: {},
    settings: {},
    settingsStore: { subscribe() {} },
    uiShell: { syncStartScreen: () => syncedCount++ },
  };
  let outboxHooks = null;
  wireGameplayAndInputs(
    b,
    { uiShell: b.uiShell, endScreen: {}, sectorBanner: {}, photoOverlay: {}, dbg: { refs: {} } },
    {
      createOutboxConsumer: (cfg) => ((outboxHooks = cfg), { flush() {}, flushSilentBgm() {} }),
      createProfilerProvider: () => ({}),
      createPhotoController: () => ({ exitPhotoMode() {}, stepKeyboardOrbit() {} }),
      createTouchControls: () => ({ isEnabled: () => false, setGamepadOverride() {} }),
      createGamepadController: () => ({
        isActive: () => false,
        getFamily: () => 'xbox',
        isGenericAdapter: () => false,
        resetInputNotified() {},
        poll() {},
      }),
      createLazyReplaySessionActions: () => ({ exitReplay() {} }),
    }
  );
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await bus.dispatch(CMD.MISSION_START, { startLevel: 5 });
    assert.equal(started.length, 0, 'S5+ must NOT start when index load fails / level missing');
    assert.equal(syncedCount, 1, 'rejected S5+ load must refresh start screen UI');
    assert.ok(
      warnings.some((w) => w.includes('level load:')),
      'rejected S5+ load must warn via appController'
    );
    // Cover req < 4 sync start, req === 4 lazy S4 start, hash-derived req, and S5+ successful load
    await bus.dispatch(CMD.MISSION_START, { startLevel: 1 });
    assert.equal(started.length, 1);
    await bus.dispatch(CMD.MISSION_START, { startLevel: 4 });
    assert.equal(started.length, 2);
    const s5Def = { ...buildV2RailDemoLevel(), id: 5, key: 's5', name: 'SECTOR 05 // TEST' };
    globalThis.fetch = async (url) =>
      String(url).includes('index.json')
        ? { ok: true, json: async () => ({ levels: [{ id: 5, file: 'sector_05.json' }] }) }
        : { ok: true, json: async () => s5Def };
    globalThis.window.location.hash = '#level5';
    await bus.dispatch(CMD.MISSION_START, {});
    assert.equal(started.length, 3);
    globalThis.window.location.hash = '';
    await bus.dispatch(CMD.MISSION_START, {});
    assert.equal(started.length, 4);
    b.refs._v2FbF = 2;
    b.refs._v2FbNextAt = Date.now() + 9999;
    outboxHooks?.onMissionStart?.();
    assert.equal(b.refs._v2FbF, 0);
    assert.equal(b.refs._v2FbNextAt, 0);
  } finally {
    globalThis.window.location.hash = '';
    globalThis.fetch = origFetch;
    console.warn = origWarn;
    resetBuiltinLevels();
  }
});
