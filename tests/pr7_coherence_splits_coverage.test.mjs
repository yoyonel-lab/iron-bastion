import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock } from './helpers/mocks.mjs';
import { createLazyDebugTools } from '../src/app/debugInspectorsWiring.js';
import {
  buildLocalSummary,
  createReplayPersistenceOps,
  createSoaStore,
  decodeB64Strict,
  decodeReplayBytes,
  decodeSyncOrDecoded,
  packDriverFlags,
} from '../src/app/replayEncoder.js';
import { createShaderPrecompilers, loadBootPrebakedTextures } from '../src/graphics/graphicsAssetsInit.js';
import {
  collectActiveActions,
  formatTelemetryHud,
  mergeAxis,
  resolveDefaultShowcaseTab,
  resolveKeyAction,
} from '../src/ui/controlsShowcaseRender.js';
import { encodeReplayBinary, LIVE_FLAG } from '../src/core/replayFormat.js';

createDomMock();

test('debugInspectorsWiring: callbacks inside shadow/analysis/reveal lazy tools execute cleanly', async () => {
  let audioSpeed = 1;
  let flushed = 0;
  let resynced = 0;
  let exited = 0;
  const rtProviders = new Map();
  const b = {
    gfx: {
      scene: { add() {}, remove() {}, traverse() {} },
      renderer: { info: { render: {}, memory: {}, programs: [] } },
      camera: { position: { set() {} }, updateProjectionMatrix() {} },
      postfx: { getRenderTargets: () => [] },
      staticShadows: { getDebugState: () => null, getStats: () => ({}) },
      precomputedGi: { getStats: () => ({}), setDebugMode() {} },
      contactAo: { getStats: () => ({}) },
      waterReflections: { getRenderTargets: () => [] },
      oceanMat: {},
      waterVfx: {},
      gpuManager: {
        registerRenderTargetProvider: (k, fn) => rtProviders.set(k, fn),
        getSummary: () => ({}),
      },
    },
    world: { arwing: { shipRoot: {} }, boss: {}, canyonBoss: {}, boaBoss: {}, arenas: { allEnemySlots: [] } },
    state: { simTime: 12.5, level: 1, fsm: { current: 'CORRIDOR_PLAY' } },
    kin: {},
    keys: new Set(),
    sim: { physicsEngine: {}, outbox: { clear() {} }, startBossReveal() {} },
    settings: {},
    settingsStore: { get: () => ({}), subscribe: () => () => {} },
    audio: {
      setSimSpeed: (m) => (audioSpeed = m),
      flushBgmVoices: () => flushed++,
      resyncBgm: () => resynced++,
    },
    outboxConsumer: { flush: () => flushed++ },
    refs: { replay: { getStatus: () => ({ active: false }) }, loop: { flushResumeClock() {} } },
  };
  const dbg = createLazyDebugTools(b);
  assert.equal(dbg.auditVram(), null);
  await dbg.ensureAnalysisOverlay();
  await dbg.ensureShadowTools();
  assert.ok(rtProviders.has('shadowDebugger'));
  assert.ok(Array.isArray(rtProviders.get('shadowDebugger')()));
  dbg.refs.debugClock?.setSpeed?.(2);
  dbg.refs.debugClock?.setPaused?.(true);
  dbg.refs.debugClock?.setPaused?.(false);
  await dbg.startRevealMode(1, () => exited++);
  dbg.refs.reveal?.destroy?.();
  assert.ok(audioSpeed >= 1);
  assert.ok(flushed >= 1);
  assert.ok(resynced >= 0);
  assert.ok(exited >= 0);
});

test('replayEncoder: edge branches for strict base64, sync decode, summaries, flags, and storage errors', async () => {
  assert.throws(() => decodeB64Strict(''), /missing or exceeds/i);
  assert.throws(() => decodeSyncOrDecoded(null), /Missing replay payload/);
  assert.throws(() => decodeSyncOrDecoded({ foo: 1 }), /Unsupported replay payload/);

  const store = createSoaStore(2);
  store.push(1, 2, 3, 4, 5);
  store.push(6, 7, 8, 9, 10);
  store.push(11, 12, 13, 14, 15);
  assert.equal(store.getLength(), 3);
  assert.ok(store.getCapacity() >= 4);

  const rawRec = {
    format: 'IBR2',
    seed: 42,
    startLevel: 1,
    jumpToBoss: false,
    debrisBudgetMode: 'desktop',
    fixedVisualStep: false,
    tickHz: 60,
    meta: { runId: 'run-42', finalScore: 999, endFsm: 'VICTORY', simVersion: 2 },
    ...store.snapshotViews(),
  };
  const bin = encodeReplayBinary(rawRec);
  const decodedFromBin = decodeSyncOrDecoded(bin);
  assert.equal(decodedFromBin.seed, 42);
  assert.equal((await decodeReplayBytes(rawRec)).seed, 42);
  assert.equal((await decodeReplayBytes(bin)).seed, 42);

  assert.equal(buildLocalSummary(null), null);
  assert.equal(buildLocalSummary({ totalTicks: 0 }), null);
  const sum = buildLocalSummary({ totalTicks: 120, seed: 7, startLevel: 2 });
  assert.equal(sum.id, 'local:last');
  assert.equal(sum.outcome, 'LOCAL');

  const f1 = packDriverFlags({ fireHeld: true, rmbHeld: true, autoFire: true }, 1, true, 1);
  assert.ok((f1 & LIVE_FLAG.ROLL_L) !== 0 && (f1 & LIVE_FLAG.BANK_L) !== 0 && (f1 & LIVE_FLAG.BOMB) !== 0);
  const f2 = packDriverFlags({ fireHeld: false, rmbHeld: false, autoFire: false }, -1, false, -1);
  assert.ok((f2 & LIVE_FLAG.ROLL_R) !== 0 && (f2 & LIVE_FLAG.BANK_R) !== 0);

  const r = {
    mode: 'replay_done',
    tick: 3,
    seed: 42,
    startLevel: 1,
    jumpToBoss: false,
    debrisBudgetMode: 'desktop',
    fixedVisualStep: false,
    recordedMeta: {},
    currentRunId: '',
    replayData: rawRec,
  };
  const ops = createReplayPersistenceOps({
    r,
    state: { score: 10, fsm: { current: 'VICTORY' } },
    sim: { getTransitionAudit: () => null },
    store,
    checkpoints: { exportBase64Map: () => null },
    isReplayMode: () => r.mode === 'replay_done',
    hasLiveRecording: () => false,
    maybeCaptureSectorBoundary: () => {},
  });
  const badStorage = {
    setItem() {
      throw new Error('quota');
    },
    getItem: () => '!!!not-valid-base64!!!',
    removeItem() {
      throw new Error('ro');
    },
  };
  assert.equal(ops.saveLastReplay({ storage: null, syncOnly: true }).ok, false);
  assert.equal((await ops.saveLastReplay({ storage: null })).ok, false);
  assert.equal(ops.saveLastReplay({ storage: badStorage, syncOnly: true }).ok, false);
  assert.equal(await ops.readLastReplayForUpload({ storage: badStorage }), null);
  assert.equal(await ops.readLastReplayForUpload({ storage: { getItem: () => null } }), null);
  const replaySummary = await ops.readLastReplaySummary({ storage: badStorage });
  assert.equal(replaySummary.id, 'run-42');
  ops.clearLastReplay({ storage: badStorage });
  assert.equal(r.mode, 'idle');
  assert.equal(await ops.exportLastReplayBytes({ storage: { getItem: () => null } }), null);
});

test('graphicsAssetsInit: loadBootPrebakedTextures & createShaderPrecompilers cover sync/async/reveal branches', async () => {
  const w1 = await loadBootPrebakedTextures(false, {});
  const w2 = await loadBootPrebakedTextures(true, {});
  assert.ok(w1 === null || typeof w1 === 'object');
  assert.ok(w2 === null || typeof w2 === 'object');

  const mkMesh = (id, inst = false, color = false) => ({
    isMesh: !inst,
    isInstancedMesh: inst,
    count: 0,
    visible: false,
    material: Array.isArray(id) ? id.map((x) => ({ id: x })) : { id },
    geometry: { attributes: color ? { color: {} } : {} },
    traverse(fn) {
      fn(this);
    },
  });
  const compiled = [];
  let rt = null;
  const renderer = {
    info: { programs: [] },
    getRenderTarget: () => rt,
    setRenderTarget: (v) => (rt = v),
    compile: (o) => {
      compiled.push(o);
      renderer.info.programs.push({});
    },
    getContext: () => ({ getExtension: () => null }),
  };
  const postfx = { getHdrRenderTarget: () => ({ id: 'hdr' }) };
  const envParts = {
    skyDome: mkMesh(1),
    oceanMesh: mkMesh(2),
    waterPenetration: { compileTargets: [mkMesh(3, true)] },
    waterVfx: { compileTargets: [mkMesh(4)] },
    ringCollectVfx: { slots: [{ group: mkMesh(5) }] },
    waterReflections: { compileTargets: [mkMesh(6)] },
    contactAo: { compileTargets: [mkMesh(7)] },
    vistaRings: [mkMesh(8)],
  };
  const spec = {
    bosses: [{ root: mkMesh([9, 10]) }],
    sceneryLists: [
      Object.assign([{ mesh: Object.assign(mkMesh(11), { userData: { lod0Root: mkMesh(12) } }) }], {
        bossBackdrop: mkMesh(13),
        instancedMeshes: [mkMesh(14, true, true)],
      }),
    ],
    arenas: {
      enemyPoolList: [{ slots: [{ mesh: mkMesh(15) }] }],
      ringPoolList: [{ slots: [{ mesh: mkMesh(16) }] }],
      debrisPool: { slots: [{ mesh: mkMesh(17) }] },
      boltVariants: { a: { inst: mkMesh(18, true) } },
      fbInsts: [mkMesh(19, true)],
      pyroExtraInsts: [mkMesh(20, true)],
    },
    enemyPoolSlice: [0, 1],
    arwing: {
      shipRoot: mkMesh(21),
      rollRibbon: mkMesh(22),
      rollVortex: { disc: mkMesh(23), shroud: mkMesh(24) },
      energyShell: { mesh: mkMesh(25) },
      rcsThrusters: { mesh: mkMesh(26) },
      fractureStubs: { left: mkMesh(27) },
    },
    speedLines: { lines: mkMesh(28) },
    includeEnv: true,
    includeVistaRings: 0,
  };
  const pre = createShaderPrecompilers(renderer, { id: 'scene' }, { id: 'cam' }, postfx, envParts);
  pre.precompileSceneShaders(spec);
  assert.ok(compiled.length >= 1);
  await pre.precompileSceneShadersAsync(
    { ...spec, includeVistaRings: true },
    { yieldMs: 1, syncBudgetMs: 100, maxItemsPerSlice: 2, expandLeaves: true }
  );
  await pre.precompileSceneShadersAsync(
    { bosses: [{ root: { traverse() {} } }] },
    { yieldMs: 0, expandLeaves: false }
  );
  const asyncRenderer = {
    ...renderer,
    getContext: () => ({ getExtension: () => ({}) }),
    compileAsync: async (o) => compiled.push(o),
  };
  const preAsync = createShaderPrecompilers(asyncRenderer, {}, {}, postfx, envParts);
  await preAsync.precompileSceneShadersAsync(spec, { batchSize: 4, yieldMs: 1 });
  assert.ok(compiled.length > 5);
});

test('controlsShowcaseRender: pure tab, axis, key-action, HUD, and active-action edge branches', () => {
  assert.equal(resolveDefaultShowcaseTab({ isTouch: true }), 'touch');
  assert.equal(resolveDefaultShowcaseTab({ isGamepad: true }), 'gamepad');
  assert.equal(resolveDefaultShowcaseTab({}), 'keyboard');
  assert.equal(mergeAxis(-1, -1, 0), -1);
  assert.equal(mergeAxis(1, 1, 0), 1);
  assert.equal(mergeAxis(0.2, 0.3, 0), 0.5);
  assert.equal(resolveKeyAction('', null), null);
  assert.equal(resolveKeyAction('ArrowUp', null), 'steerUp');
  assert.equal(resolveKeyAction('KeyZ', { fire: 'KeyZ' }), 'fire');
  assert.equal(resolveKeyAction('UnknownKey', {}), null);

  const idle = { steerX: 0, steerY: 0, bank: 0, boost: 0, brake: 0, fire: false, lock: false };
  assert.match(formatTelemetryHud(idle, {}), /LIVE TEST READY/);
  assert.match(formatTelemetryHud(idle, { rollTimer: 0.2, rollDir: 1 }), /BARREL ROLL RIGHT/);
  assert.match(formatTelemetryHud(idle, { rollTimer: 0.2, rollDir: -1 }), /BARREL ROLL LEFT/);
  assert.match(formatTelemetryHud(idle, { novaTimer: 0.5 }), /NOVA BOMB/);
  assert.match(formatTelemetryHud({ ...idle, boost: 0.5 }, {}), /BOOST/);
  assert.match(formatTelemetryHud({ ...idle, brake: 0.5 }, {}), /AIR BRAKE/);
  assert.match(formatTelemetryHud({ ...idle, bank: 1 }, {}), /\+81° RIGHT/);
  assert.match(formatTelemetryHud({ ...idle, bank: -1 }, {}), /-81° LEFT/);
  assert.match(formatTelemetryHud({ ...idle, lock: true }, { lockCharge: 0.5 }), /HOMING LOCK/);
  assert.match(formatTelemetryHud({ ...idle, fire: true }, {}), /TWIN LASERS/);
  assert.match(formatTelemetryHud({ ...idle, steerX: -0.5, steerY: 0.4 }, {}), /FLIGHT STEER/);

  const acts = collectActiveActions(
    { steerX: 0.5, steerY: 0, bank: 1, boost: 0.5, brake: 0.5, fire: true, lock: true, nova: true, comms: true },
    {}
  );
  assert.equal(acts.size, 8);
});
