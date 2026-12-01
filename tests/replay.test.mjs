import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXED_DT } from '../src/core/math.js';
import {
  createPrng,
  nextGameplayRandom,
  nextVfxRandom,
  installDeterministicRng,
  clearDeterministicRng,
} from '../src/core/rng.js';
import {
  REPLAY_SCHEMA,
  REPLAY_FLAG,
  DEFAULT_HUMAN_PROFILE,
  createReplayPlayer,
  validateHumanReplay,
  compressStickTimeline,
  formatReplaySummary,
} from '../src/core/replay.js';
import { createReplayController, isSafeReplayPath } from '../src/app/replayController.js';
import { createBootSplash } from '../src/app/bootSplash.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { SIM_EVENT, createOutbox } from '../src/core/outbox.js';
import { createGameLoop } from '../src/app/loop.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';

test('PRNG helpers are deterministic when installed and fall back to Math.random when cleared', () => {
  const a = createPrng(42);
  const b = createPrng(42);
  for (let i = 0; i < 10; i++) {
    const va = a();
    assert.equal(va, b());
    assert.ok(va >= 0 && va < 1);
  }
  const st = { rng: null, vfxRng: null };
  assert.ok(nextGameplayRandom(st) >= 0 && nextGameplayRandom(st) < 1);
  assert.ok(nextVfxRandom(st) >= 0 && nextVfxRandom(st) < 1);
  assert.equal(installDeterministicRng(st, 1337), 1337);
  const g1 = nextGameplayRandom(st);
  const v1 = nextVfxRandom(st);
  assert.notEqual(g1, v1);
  installDeterministicRng(st, 1337);
  assert.equal(nextGameplayRandom(st), g1);
  assert.equal(nextVfxRandom(st), v1);
  clearDeterministicRng(st);
  assert.equal(st.rng, null);
  assert.equal(st.vfxRng, null);
});

test('Gameplay simulation is bit-for-bit invariant across MOBILE vs ULTRA debris presets under same seed', () => {
  function runWithPreset(preset) {
    const g = createHeadlessGame({ seed: 2026, settings: { preset } });
    g.sim.startMission({ startLevel: 1 });
    g.sim.skipTransition();
    const events = [
      [0, 0, 0, REPLAY_FLAG.FIRE],
      [40, -60, 20, REPLAY_FLAG.FIRE],
      [90, 60, -10, REPLAY_FLAG.FIRE | REPLAY_FLAG.LOCK],
      [120, 40, 10, REPLAY_FLAG.FIRE | REPLAY_FLAG.ROLL_L],
      [121, 38, 10, REPLAY_FLAG.FIRE],
      [180, 0, 0, REPLAY_FLAG.FIRE | REPLAY_FLAG.BOMB],
      [181, 0, 0, REPLAY_FLAG.FIRE],
      [240, 0, 0, 0],
    ];
    const player = createReplayPlayer({ schema: REPLAY_SCHEMA, totalTicks: 240, events });
    for (let t = 0; t < 240; t++) {
      player.applyTick(g.keys, g.state, g.sim);
      g.sim.savePrevState();
      g.sim.stepPhysics(FIXED_DT);
    }
    return {
      score: g.state.score,
      shield: g.state.shield,
      ship: [g.kin.shipPos.x, g.kin.shipPos.y, g.kin.shipPos.z],
      runStats: { ...g.state.runStats },
      status: player.getStatus(),
    };
  }

  const mob = runWithPreset('MOBILE');
  const ult = runWithPreset('ULTRA');
  assert.deepEqual(mob, ult);
  assert.equal(mob.status.done, true);
  assert.equal(mob.status.progress, 1);
  assert.ok(mob.runStats.enemiesSpawned >= 2);
  assert.ok(mob.runStats.ringsSpawned >= 1);
  assert.equal(mob.runStats.bombsUsed, 1);
  assert.ok(mob.runStats.enemiesKilled >= 1);
});

test('createReplayPlayer drives lock-on release, right roll, boost/brake, pre-start idle, and reset', () => {
  const g = createHeadlessGame({ seed: 99 });
  g.sim.startMission({ startLevel: 1 });
  g.sim.skipTransition();
  const events = [
    [2, 0, 0, REPLAY_FLAG.BOOST | REPLAY_FLAG.LOCK],
    [20, 50, -30, REPLAY_FLAG.BRAKE | REPLAY_FLAG.ROLL_R],
    [21, 50, -30, REPLAY_FLAG.FIRE | REPLAY_FLAG.LOCK],
  ];
  const player = createReplayPlayer({ schema: REPLAY_SCHEMA, totalTicks: 30, events });
  g.keys.add('KeyA');
  assert.equal(player.applyTick(g.keys, g.state, g.sim), true);
  assert.equal(g.keys.size, 0);
  assert.equal(g.state.padX, 0);

  let active = true;
  while (active) {
    active = player.applyTick(g.keys, g.state, g.sim);
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
  }
  assert.equal(player.applyTick(g.keys, g.state, g.sim), false);
  assert.equal(g.state.fireHeld, false);
  assert.equal(g.state.rmbHeld, false);
  player.reset();
  assert.equal(player.getStatus().tick, 0);
  assert.equal(player.getStatus().done, false);

  // Also cover empty replay edge case
  const empty = createReplayPlayer({ schema: REPLAY_SCHEMA, totalTicks: 0, events: [] });
  assert.equal(empty.getStatus().done, true);
  assert.equal(empty.getStatus().progress, 1);
  assert.equal(empty.applyTick(g.keys, g.state, g.sim), false);
});

test('validateHumanReplay accepts smooth human timeline and rejects superhuman violations', () => {
  const good = {
    schema: REPLAY_SCHEMA,
    mode: 'sector1',
    seed: 1337,
    fixedDt: FIXED_DT,
    totalTicks: 180,
    humanProfile: DEFAULT_HUMAN_PROFILE,
    events: [
      [0, 0, 0, REPLAY_FLAG.FIRE],
      [30, 80, 0, REPLAY_FLAG.FIRE | REPLAY_FLAG.LOCK],
      [50, 80, 30, REPLAY_FLAG.FIRE | REPLAY_FLAG.ROLL_L],
      [51, 80, 30, REPLAY_FLAG.FIRE],
      [95, -50, 0, REPLAY_FLAG.FIRE | REPLAY_FLAG.ROLL_R],
      [96, -50, 0, REPLAY_FLAG.FIRE],
      [150, 0, 0, REPLAY_FLAG.FIRE | REPLAY_FLAG.BOMB],
      [151, 0, 0, 0],
    ],
    expected: {
      score: 12000,
      enemiesKilled: 35,
      enemiesSpawned: 35,
      ringsCollected: 6,
      ringsSpawned: 6,
      bossesDefeated: 1,
      gensDestroyed: 3,
      barbettesDestroyed: 4,
      deaths: 0,
      minShield: 100,
      bombsUsed: 1,
    },
  };
  const okRes = validateHumanReplay(good);
  assert.equal(okRes.ok, true, `Unexpected violations: ${okRes.violations}`);
  assert.equal(okRes.metrics.lockCount, 1);
  assert.equal(okRes.metrics.rollCount, 2);
  assert.equal(okRes.metrics.bombsUsed, 1);
  const md = formatReplaySummary(good, okRes);
  assert.ok(md.includes('PASS') && md.includes('35/35') && md.includes('6/6'));

  // Superhuman violations: teleport stick + fast reversals + short lock + rapid roll spam
  const bad = {
    schema: REPLAY_SCHEMA,
    totalTicks: 60,
    events: [
      [0, -100, 0, REPLAY_FLAG.LOCK | REPLAY_FLAG.ROLL_L],
      [2, 100, 0, REPLAY_FLAG.ROLL_R],
      [4, -100, 0, 0],
      [6, 100, 0, 0],
      [8, -100, 0, 0],
      [10, 100, 0, 0],
      [12, -100, 0, 0],
    ],
  };
  const badRes = validateHumanReplay(bad);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.violations.some((v) => v.startsWith('stick_rate_exceeded')));
  assert.ok(badRes.violations.some((v) => v.startsWith('reversal_hz_exceeded')));
  assert.ok(badRes.violations.some((v) => v.startsWith('lock_hold_short')));
  assert.ok(badRes.violations.some((v) => v.startsWith('roll_gap_short')));

  // Structural validation errors
  assert.equal(validateHumanReplay(null).ok, false);
  assert.equal(validateHumanReplay({ schema: REPLAY_SCHEMA, totalTicks: 10, events: [] }).ok, false);
  assert.equal(validateHumanReplay({ schema: REPLAY_SCHEMA, totalTicks: 0, events: [[0, 0, 0, 0]] }).ok, false);
  assert.equal(validateHumanReplay({ schema: REPLAY_SCHEMA, totalTicks: 10, events: [[0, 0]] }).ok, false);
  assert.equal(
    validateHumanReplay({
      schema: REPLAY_SCHEMA,
      totalTicks: 10,
      events: [
        [5, 0, 0, 0],
        [5, 0, 0, 0],
      ],
    }).ok,
    false
  );
  assert.equal(validateHumanReplay({ schema: REPLAY_SCHEMA, totalTicks: 10, events: [[0, 150, 0, 0]] }).ok, false);
  assert.equal(
    validateHumanReplay({ schema: REPLAY_SCHEMA, totalTicks: 10, events: [[0, 0, 0, 1024]] }).ok,
    false
  );
});

test('compressStickTimeline reduces smooth ramps while preserving flags and pulses verbatim', () => {
  assert.deepEqual(compressStickTimeline([]), []);
  const frames = [];
  for (let t = 0; t < 60; t++) {
    const sx = t <= 30 ? t / 30 : 1 - (t - 30) / 30;
    const sy = Math.sin((t / 60) * Math.PI) * 0.5;
    let flags = t >= 10 && t < 40 ? REPLAY_FLAG.FIRE : 0;
    if (t === 20) flags |= REPLAY_FLAG.ROLL_L;
    frames.push({ sx, sy, flags });
  }
  const compressed = compressStickTimeline(frames, 1);
  assert.ok(compressed.length < frames.length / 2, `Expected >2x compression, got ${compressed.length}/60`);
  assert.ok(compressed.some((ev) => ev[0] === 20 && (ev[3] & REPLAY_FLAG.ROLL_L) !== 0));
  const audit = validateHumanReplay({ schema: REPLAY_SCHEMA, totalTicks: frames.length, events: compressed });
  assert.equal(audit.ok, true, `Compressed replay failed human audit: ${audit.violations}`);
});

test('Boss barbettes and shield generators track runStats and reset fireCooldown deterministically', () => {
  const g1 = createHeadlessGame({ seed: 555 });
  const g2 = createHeadlessGame({ seed: 555 });
  g1.sim.startMission({ startLevel: 2, jumpToBoss: true });
  g2.sim.startMission({ startLevel: 2, jumpToBoss: true });
  assert.deepEqual(
    g1.canyonBoss.barbettes.map((b) => b.fireCooldown),
    g2.canyonBoss.barbettes.map((b) => b.fireCooldown)
  );
  assert.equal(g1.canyonBoss.barbettes[0].fireCooldown, 1.4);

  // Trigger barrel roll and verify buffer path via sim.triggerBarrelRoll
  assert.equal(g1.sim.triggerBarrelRoll(1), true);
  assert.equal(g1.sim.triggerBarrelRoll(-1), false);
  assert.ok(g1.state.rollBufferTimer > 0);
});

test('createReplayController validates paths, loads replays, drives loop.stepDeterministicFrame, and resets cleanly', async () => {
  assert.equal(isSafeReplayPath('replays/sector1.replay.json'), true);
  assert.equal(isSafeReplayPath('../secret.json'), false);
  assert.equal(isSafeReplayPath('/etc/passwd.json'), false);
  assert.equal(isSafeReplayPath('https://evil.test/x.json'), false);
  assert.equal(isSafeReplayPath(''), false);

  const g = createHeadlessGame({ seed: 777 });
  let hudUpdates = 0;
  let renders = 0;
  const loop = createGameLoop({
    state: g.state,
    kin: g.kin,
    arwing: g.arwing,
    camera: g.camera,
    orbitControls: g.orbitControls,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    speedLines: g.speedLines,
    arenas: g.arenas,
    skyUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    oceanUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    renderer: { info: { reset() {} } },
    postfx: {
      getCinematicPass: () => ({ uniforms: { uTime: { value: 0 } } }),
      render: () => renders++,
      pollGpuQueries() {},
    },
    sim: g.sim,
    hud: { updateHud: () => hudUpdates++ },
  });

  const payload = {
    schema: REPLAY_SCHEMA,
    mode: 'unit_mini',
    startLevel: 1,
    seed: 1234,
    fixedDt: FIXED_DT,
    totalTicks: 10,
    expected: { score: 0 },
    events: [
      [0, 0, 0, REPLAY_FLAG.FIRE],
      [9, 20, 0, REPLAY_FLAG.FIRE],
    ],
  };

  let fetchedUrl = null;
  const ctrl = createReplayController({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    scene: g.scene,
    setBeforePhysicsStep: (fn) => loop.setBeforePhysicsStep(fn),
    fetchImpl: async (u) => {
      fetchedUrl = u;
      return { ok: true, status: 200, json: async () => payload };
    },
  });

  assert.equal(ctrl.getStatus().loaded, false);
  assert.equal(ctrl.isActive(), false);
  assert.throws(() => ctrl.loadReplay(null));
  await assert.rejects(() => ctrl.loadReplayFromUrl('../bad.json'));

  g.state.autoFire = true;
  g.state.touchX = 0.75;
  const res = await ctrl.loadReplayFromUrl('replays/mini.replay.json');
  assert.equal(fetchedUrl, 'replays/mini.replay.json');
  assert.equal(res.ok, true);
  assert.equal(ctrl.isActive(), true);
  assert.equal(g.state.autoFire, false);
  assert.equal(g.state.touchX, 0);

  loop.stepDeterministicFrame(5, false);
  assert.equal(renders, 0);
  loop.stepDeterministicFrame(5, true);
  assert.equal(renders, 1);
  assert.equal(hudUpdates, 1);
  assert.equal(ctrl.isActive(), false);
  assert.equal(ctrl.getStatus().done, true);
  assert.equal(g.state.autoFire, true);

  // One extra live tick freezes finalActual at exact end-of-replay boundary
  const frozenScore = ctrl.getStatus().actual.score;
  loop.stepDeterministicFrame(1, false);
  g.state.score = frozenScore + 9999;
  assert.equal(ctrl.getStatus().actual.score, frozenScore);

  ctrl.stopReplay();
  ctrl.onBeforePhysicsStep();
  assert.equal(g.state.rng, null);
  const noFetchCtrl = createReplayController({ state: g.state, keys: g.keys, sim: g.sim, fetchImpl: null });
  await assert.rejects(() => noFetchCtrl.loadReplayFromUrl('replays/mini.replay.json'));
  const minimal = noFetchCtrl.loadReplay({ schema: REPLAY_SCHEMA, totalTicks: 2, events: [[0, 0, 0, 0]] });
  assert.equal(minimal.mode, 'custom');
  noFetchCtrl.stopReplay();
  const badFetchCtrl = createReplayController({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    fetchImpl: async () => ({ ok: false, status: 404 }),
  });
  await assert.rejects(() => badFetchCtrl.loadReplayFromUrl('replays/missing.replay.json'));

  // playReplayCut: caches fetched replay JSON, silently fast-forwards startTick with clearOutbox, and loops on endTick
  let fetchCount = 0;
  let clearCount = 0;
  let seekedCount = 0;
  const cutCtrl = createReplayController({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    scene: g.scene,
    clearOutbox: () => {
      clearCount++;
      g.sim.outbox?.clear?.();
    },
    onCutSeeked: () => {
      seekedCount++;
    },
    setBeforePhysicsStep: (fn) => loop.setBeforePhysicsStep(fn),
    fetchImpl: async () => {
      fetchCount++;
      return { ok: true, status: 200, json: async () => payload };
    },
  });
  const cut1 = await cutCtrl.playReplayCut('replays/cut.replay.json', { startTick: 3, endTick: 6, loop: true });
  assert.equal(cut1.startTick, 3);
  assert.equal(cut1.endTick, 6);
  assert.equal(fetchCount, 1);
  assert.ok(clearCount >= 3);
  assert.equal(seekedCount, 1);
  assert.equal(cutCtrl.getStatus().tick, 3);
  // Step across endTick=6 -> loops cleanly back to startTick=3
  loop.stepDeterministicFrame(4, false);
  assert.equal(cutCtrl.isActive(), true);
  assert.equal(cutCtrl.getStatus().tick, 3);
  assert.equal(seekedCount, 2);
  // Second cut on same URL reuses cache (fetchCount stays 1) and stops cleanly when loop=false
  await cutCtrl.playReplayCut('replays/cut.replay.json', { startTick: 2, endTick: 4, loop: false });
  assert.equal(fetchCount, 1);
  loop.stepDeterministicFrame(3, false);
  assert.equal(cutCtrl.isActive(), false);
  cutCtrl.stopReplay();
});

test('createBootSplash drives progress stages, reveals menu, and yields cleanly', async () => {
  const classes = new Map();
  const makeEl = (id) => {
    const cls = new Set();
    classes.set(id, cls);
    return {
      style: {},
      textContent: '',
      attrs: {},
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
    };
  };
  const els = {
    'splash-screen': makeEl('splash-screen'),
    'splash-bar-fill': makeEl('splash-bar-fill'),
    'splash-status': makeEl('splash-status'),
    'splash-pct': makeEl('splash-pct'),
    'start-screen': makeEl('start-screen'),
  };
  const win = {};
  const perfMarks = [];
  const splash = createBootSplash({
    doc: { getElementById: (id) => els[id] || null },
    perf: { now: () => 42.34, mark: (k) => perfMarks.push(k) },
    win,
  });

  splash.setStage(50, 'Loading sectors', 'worldStartMs');
  assert.equal(els['splash-bar-fill'].style.transform, 'scaleX(0.500)');
  assert.equal(els['splash-status'].textContent, 'Loading sectors');
  assert.equal(els['splash-pct'].textContent, '50%');
  assert.equal(win.__BOOT_METRICS__.worldStartMs, 42.3);
  assert.ok(perfMarks.includes('ib:worldStartMs'));
  await splash.yieldToPaint();

  assert.equal(splash.isDismissed(), false);
  splash.revealStartMenu();
  assert.equal(splash.isDismissed(), true);
  assert.equal(classes.get('start-screen').has('active'), true);
  assert.equal(classes.get('splash-screen').has('hidden'), true);
  splash.dismissImmediate();

  const instantSplash = createBootSplash({
    doc: { getElementById: (id) => els[id] || null },
    perf: null,
    win: null,
  });
  instantSplash.setStage(120, '', null);
  instantSplash.dismissImmediate();
  assert.equal(classes.get('splash-screen').has('instant'), true);

  // Null DOM / default arg branches + requestAnimationFrame yield branch
  const origRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  try {
    const bare = createBootSplash();
    bare.setStage(-5, 'Boot');
    await bare.yieldToPaint();
    bare.revealStartMenu();
    bare.dismissImmediate();
    assert.equal(bare.isDismissed(), true);
  } finally {
    globalThis.requestAnimationFrame = origRaf;
  }
});

test('Attract-mode replay loops silently, filters UI/audio outbox events, and stops cleanly on player start', () => {
  const g = createHeadlessGame({ seed: 999 });
  let audioCalls = 0;
  let commsCalls = 0;
  let exposureCalls = 0;
  let uiStartHidden = false;
  const outbox = createOutbox(32);
  const consumer = createOutboxConsumer({
    audioEngine: {
      processOutboxEvent: () => {
        audioCalls++;
        return true;
      },
    },
    comms: { pushComms: () => commsCalls++ },
    doc: {
      getElementById: (id) =>
        id === 'start-screen' ? { classList: { remove: () => (uiStartHidden = true) } } : null,
    },
    isAttractMode: () => Boolean(g.state.attractMode),
    onExposurePulse: () => exposureCalls++,
  });

  let beforeStep = null;
  let missionStarts = 0;
  const rawStart = (opts) => {
    missionStarts++;
    g.sim.startMission(opts);
  };
  const ctrl = createReplayController({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    startMissionImpl: rawStart,
    scene: g.scene,
    flushOutbox: () => consumer.flush(g.sim.outbox),
    setBeforePhysicsStep: (fn) => (beforeStep = fn),
  });

  const mini = {
    schema: REPLAY_SCHEMA,
    mode: 'attract_mini',
    startLevel: 1,
    seed: 123,
    totalTicks: 2,
    events: [
      [0, 85, -65, REPLAY_FLAG.FIRE | REPLAY_FLAG.BOOST | REPLAY_FLAG.LOCK],
      [1, 85, -65, REPLAY_FLAG.FIRE | REPLAY_FLAG.BOOST | REPLAY_FLAG.LOCK],
    ],
  };
  const loaded = ctrl.loadReplay(mini, { attractMode: true, loop: true });
  assert.equal(loaded.attractMode, true);
  assert.equal(ctrl.isAttractMode(), true);
  assert.equal(g.state.attractMode, true);
  assert.equal(missionStarts, 1);

  exposureCalls = 0;
  outbox.emit(SIM_EVENT.MISSION_UI_START);
  outbox.emit(SIM_EVENT.COMMS_PUSH, 1, 1, 0, 0, 'FOX', 'hi', '#fff');
  outbox.emit(SIM_EVENT.EXPOSURE_PULSE, 0.2);
  consumer.flush(outbox);
  assert.equal(audioCalls, 0);
  assert.equal(commsCalls, 0);
  assert.equal(uiStartHidden, false);
  assert.equal(exposureCalls, 1);

  // Step 1 tick mid-maneuver -> verify non-zero stick/boost/fire/lock injected
  beforeStep();
  assert.equal(g.state.padX, 0.85);
  assert.equal(g.state.padY, -0.65);
  assert.equal(g.state.padBoost, 1);
  assert.equal(g.state.fireHeld, true);
  assert.equal(g.state.rmbHeld, true);

  // Step 2nd tick -> loops back to tick 0 seamlessly
  beforeStep();
  assert.equal(missionStarts, 2);
  assert.equal(ctrl.isAttractMode(), true);

  // Step 1 tick into new loop so stick is non-zero again, then stopReplay must zero ALL inputs
  beforeStep();
  assert.equal(g.state.padX, 0.85);
  ctrl.stopReplay();
  assert.equal(ctrl.isAttractMode(), false);
  assert.equal(g.state.attractMode, false);
  assert.equal(g.state.padX, 0);
  assert.equal(g.state.padY, 0);
  assert.equal(g.state.padBoost, 0);
  assert.equal(g.state.padBrake, 0);
  assert.equal(g.state.fireHeld, false);
  assert.equal(g.state.rmbHeld, false);
});

test('createReplayController: pauseOnFinish freezes simulation at final tick and triggers onFinish', () => {
  const g = createHeadlessGame();
  g.state.autoFire = true;
  let beforeStep = null;
  let finishStatus = null;
  const ctrl = createReplayController({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    setBeforePhysicsStep: (fn) => {
      beforeStep = fn;
    },
  });
  const mini = {
    schema: REPLAY_SCHEMA,
    mode: 'embed-test',
    seed: 0x1234,
    startLevel: 1,
    totalTicks: 2,
    events: [
      [0, 50, 0, REPLAY_FLAG.FIRE],
      [1, 0, 0, 0],
    ],
  };
  ctrl.loadReplay(mini, {
    pauseOnFinish: true,
    onFinish: (st) => {
      finishStatus = st;
    },
  });
  assert.equal(g.state.debugClockPaused, false);
  assert.equal(ctrl.isActive(), true);

  // Tick 0 -> active
  beforeStep();
  assert.equal(ctrl.isActive(), true);
  assert.equal(g.state.debugClockPaused, false);

  // Tick 1 (final tick) -> sets pendingSnapshot, still allows final stepPhysics before freeze
  beforeStep();
  assert.equal(ctrl.isActive(), false);
  assert.equal(g.state.autoFire, false);

  // Next pre-step -> finalizes snapshot, freezes debugClockPaused, detaches hook, fires onFinish
  beforeStep();
  assert.equal(g.state.debugClockPaused, true);
  assert.equal(g.state.autoFire, false);
  assert.equal(beforeStep, null);
  assert.ok(finishStatus);
  assert.equal(finishStatus.done, true);
  assert.equal(finishStatus.tick, 2);
});

test('Deploy script ships production dist/ bundle (incl. replays/*.replay.json) and gitleaks ignores artifacts/', async () => {
  const { readFileSync } = await import('node:fs');
  const deploySh = readFileSync(new URL('../scripts/deploy_o2switch.sh', import.meta.url), 'utf8');
  for (const required of [
    'scripts/build_prod.mjs',
    '"${REPO_ROOT}/dist/"',
    'replays/campaign.replay.json',
    'assets/gi/sectors.gi.bin',
  ]) {
    assert.ok(deploySh.includes(required), `deploy_o2switch.sh missing required prod bundle rule: ${required}`);
  }
  const buildProdJs = readFileSync(new URL('../scripts/build_prod.mjs', import.meta.url), 'utf8');
  for (const required of ["'index.html'", "'bgm.html'", "'.htaccess'", "'.replay.json'", "'assets'", "'api'"]) {
    assert.ok(buildProdJs.includes(required), `build_prod.mjs missing required runtime asset copy: ${required}`);
  }
  const gitleaks = readFileSync(new URL('../.gitleaks.toml', import.meta.url), 'utf8');
  assert.ok(gitleaks.includes('^artifacts/'), '.gitleaks.toml must exclude gitignored local artifacts/');
});
