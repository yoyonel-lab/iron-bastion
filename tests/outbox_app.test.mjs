import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock } from './helpers/mocks.mjs';
import { SIM_EVENT, createOutbox } from '../src/core/outbox.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import {
  createDebugApi,
  DEBUG_API_GATE_SPEC,
  isLocalOrLanHost,
  shouldExposeDebugApi,
} from '../src/app/debugApi.js';

test('createOutbox maintains ring buffer FIFO semantics, overflow drops, and clear()', () => {
  const ob = createOutbox(3);
  ob.emit(SIM_EVENT.AUDIO_INIT);
  ob.emit(SIM_EVENT.AUDIO_UI_CLICK, 880);
  ob.emit(SIM_EVENT.EXPOSURE_PULSE, 0.25);
  ob.emit(SIM_EVENT.FOG_NEAR, 64); // overflows oldest AUDIO_INIT
  assert.equal(ob.size, 3);
  assert.equal(ob.dropped, 1);

  const drained = [];
  ob.drain((e) => drained.push([e.type, e.a]));
  assert.deepEqual(drained, [
    [SIM_EVENT.AUDIO_UI_CLICK, 880],
    [SIM_EVENT.EXPOSURE_PULSE, 0.25],
    [SIM_EVENT.FOG_NEAR, 64],
  ]);
  assert.equal(ob.size, 0);

  ob.emit(SIM_EVENT.AUDIO_BOOST);
  assert.equal(ob.size, 1);
  ob.clear();
  assert.equal(ob.size, 0);
});

test('createOutboxConsumer dispatches all simulation events to audio, haptics, comms, postfx, and DOM', () => {
  createDomMock();
  const log = [];
  const pulses = [];
  const fogs = [];
  const sound = new Proxy(
    {},
    {
      get:
        (_, prop) =>
        (...args) =>
          log.push(['sound.' + String(prop), ...args]),
    }
  );
  const haptics = new Proxy(
    {},
    {
      get:
        (_, prop) =>
        (...args) =>
          log.push(['haptics.' + String(prop), ...args]),
    }
  );
  const comms = { pushComms: (...args) => log.push(['comms.pushComms', ...args]) };
  const desats = [];
  const consumer = createOutboxConsumer({
    sound,
    comms,
    haptics,
    onExposurePulse: (d) => pulses.push(d),
    onDesaturate: (d) => desats.push(d),
    onFogNear: (n) => fogs.push(n),
  });

  const ob = createOutbox(64);
  ob.emit(SIM_EVENT.AUDIO_INIT);
  ob.emit(SIM_EVENT.AUDIO_RESET_BGM);
  ob.emit(SIM_EVENT.AUDIO_UI_CLICK, 760);
  ob.emit(SIM_EVENT.AUDIO_THRUST, 1, 0);
  ob.emit(SIM_EVENT.AUDIO_BOOST);
  ob.emit(SIM_EVENT.AUDIO_BRAKE);
  ob.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 1, 3);
  ob.emit(SIM_EVENT.AUDIO_LASER, 3, -0.5);
  ob.emit(SIM_EVENT.AUDIO_HOMING);
  ob.emit(SIM_EVENT.AUDIO_ENEMY_FIRE, 0.2, 25);
  ob.emit(SIM_EVENT.AUDIO_EXPLOSION, 0.1, 12, 0, 0, 'boss');
  ob.emit(SIM_EVENT.AUDIO_NOVA_BOMB);
  ob.emit(SIM_EVENT.AUDIO_DEFLECT);
  ob.emit(SIM_EVENT.AUDIO_DAMAGE);
  ob.emit(SIM_EVENT.AUDIO_HIT, 1, 0.2, 15);
  ob.emit(SIM_EVENT.AUDIO_LOW_SHIELD);
  ob.emit(SIM_EVENT.AUDIO_LOCK_CHIRP);
  ob.emit(SIM_EVENT.AUDIO_RING_CHIME, 1);
  ob.emit(SIM_EVENT.AUDIO_FLYBY, -0.4, 1);
  ob.emit(SIM_EVENT.AUDIO_FANFARE, 1);
  ob.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.8);
  ob.emit(SIM_EVENT.AUDIO_STINGER, 0, 0, 0, 0, 'approach');
  ob.emit(SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE);
  ob.emit(SIM_EVENT.AUDIO_BOSS_BEAM_FIRE);
  ob.emit(SIM_EVENT.AUDIO_SILENCE_ENGINE);
  ob.emit(SIM_EVENT.AUDIO_PART_SHEAR, -0.72, 1);
  ob.emit(SIM_EVENT.AUDIO_PART_REPAIR);
  ob.emit(SIM_EVENT.HAPTIC_EXPLOSION);
  ob.emit(SIM_EVENT.HAPTIC_BOMB);
  ob.emit(SIM_EVENT.HAPTIC_DAMAGE);
  ob.emit(SIM_EVENT.HAPTIC_IMPACT);
  ob.emit(SIM_EVENT.HAPTIC_SHEAR);
  ob.emit(SIM_EVENT.HAPTIC_LOCK);
  ob.emit(SIM_EVENT.COMMS_PUSH, 360, 4.0, 0, 0, 'FOX', 'Copy', '#fff');
  ob.emit(SIM_EVENT.EXPOSURE_PULSE, 0.45);
  ob.emit(SIM_EVENT.DESATURATE, 0.56);
  ob.emit(SIM_EVENT.FOG_NEAR, 64);
  ob.emit(SIM_EVENT.DAMAGE_VIGNETTE, 1);
  ob.emit(SIM_EVENT.MISSION_UI_START);
  consumer.flush(ob);
  assert.equal(document.getElementById('hud').classList.contains('visible'), true);
  ob.emit(SIM_EVENT.MISSION_UI_END, 1, 0, 1200, 3);
  ob.emit(SIM_EVENT.MISSION_UI_END, 0, 2, 500, 2);
  ob.emit(SIM_EVENT.TRANSITION_VEIL, 0.6, 0, 0, 0, '#050a12');
  ob.emit(SIM_EVENT.TRANSITION_VEIL, 0.0, 0, 0, 0, '');
  ob.emit(SIM_EVENT.SECTOR_BANNER, 1, 0, 0, 0, 'SECTOR CLEARED', 'SECTOR 02 // RED CANYON');
  consumer.flush(ob);
  assert.equal(document.getElementById('sector-banner').classList.contains('active'), true);
  assert.equal(document.getElementById('hud').classList.contains('in-transition'), true);
  assert.equal(document.getElementById('sector-eyebrow').textContent, 'SECTOR TRANSITION');
  assert.equal(document.getElementById('sector-title').textContent, 'SECTOR 02');
  assert.equal(document.getElementById('sector-name').textContent, 'RED CANYON');
  assert.ok(document.getElementById('sector-desc').textContent.includes('Crosswinds'));
  ob.emit(SIM_EVENT.SECTOR_BANNER, 0);
  consumer.flush(ob);

  assert.equal(log.length, 34);
  assert.deepEqual(pulses, [0.45]);
  assert.deepEqual(desats, [0.56]);
  assert.deepEqual(fogs, [64]);
  assert.equal(document.getElementById('hud').classList.contains('visible'), false);
  assert.equal(document.getElementById('hud').classList.contains('in-transition'), false);
  assert.equal(document.getElementById('end-screen').classList.contains('active'), true);
  assert.equal(document.getElementById('end-screen').classList.contains('defeat'), true);
  assert.equal(document.getElementById('sector-banner').classList.contains('active'), false);
  // Unknown event & null doc branches fail cleanly
  const noopConsumer = createOutboxConsumer({ doc: null });
  noopConsumer.handle({ type: 9999 });
  noopConsumer.handle({ type: SIM_EVENT.MISSION_UI_END, a: 1, b: 0, c: 0, d: 1 });
  noopConsumer.handle({ type: SIM_EVENT.SECTOR_BANNER, a: 1 });
  noopConsumer.handle({ type: SIM_EVENT.TRANSITION_VEIL, a: 0 });
  noopConsumer.flush(null);
});

test('createDebugApi freezes contract, wraps simulation commands with outbox flush, and exposes stages', async () => {
  const simCalls = [];
  let flushes = 0;
  const sim = {
    enterLevel2: () => simCalls.push('enterLevel2'),
    enterLevel3: () => simCalls.push('enterLevel3'),
    enterPhase2Boss: (lvl) => simCalls.push(['enterPhase2Boss', lvl]),
    startMission: (opt) => simCalls.push(['startMission', opt]),
    retrySector: () => simCalls.push('retrySector'),
    skipTransition: () => simCalls.push('skipTransition'),
    triggerNovaBomb: () => simCalls.push('triggerNovaBomb'),
    stepPhysics: (dt) => simCalls.push(['stepPhysics', dt]),
    fsm: { getHistory: () => [{ from: 'TITLE', to: 'STAGE_INTRO' }] },
  };
  const api = createDebugApi({
    state: { fsm: { current: 'STAGE_INTRO' } },
    kin: {},
    arwing: {},
    boss: {},
    canyonBoss: {},
    boaBoss: {},
    arenas: { allEnemySlots: [], getStats: () => ({ enemyCap: 10 }) },
    sceneryList: [],
    canyonSceneryList: [],
    jungleSceneryList: [],
    camera: {},
    orbitControls: {},
    settings: {},
    postfx: {},
    renderer: { info: { render: { calls: 42 }, memory: { geometries: 12, textures: 4 } } },
    setAoDebug: () => simCalls.push('setAoDebug'),
    getAoStats: () => ({ bake: { vertsBaked: 10 } }),
    setShadowDebug: () => simCalls.push('setShadowDebug'),
    getStaticShadowStats: () => ({ bakesTotal: 1 }),
    setWaterReflDebug: () => simCalls.push('setWaterReflDebug'),
    getWaterReflectionStats: () => ({ mode: 3, planarActive: true }),
    setWireframe: (v) => simCalls.push(['setWireframe', Boolean(v)]),
    getWireframe: () => simCalls.some((c) => Array.isArray(c) && c[0] === 'setWireframe' && c[1]),
    sound: {},
    touch: {},
    gamepad: {},
    haptics: {},
    sim,
    photo: { togglePhotoMode() {} },
    uiPanelRef: { applySettingsToEngine() {}, toggleProfiler() {}, toggleSettings() {} },
    getLoopRef: () => ({
      getStats: () => ({ frameCount: 7 }),
      stepDeterministicFrame: (n) => simCalls.push(['stepDet', n]),
      stop: () => simCalls.push('stopLoop'),
      start: () => simCalls.push('startLoop'),
    }),
    replay: {
      loadReplay: () => ({ ok: true }),
      loadReplayFromUrl: () => Promise.resolve({ ok: true }),
      stopReplay: () => simCalls.push('stopReplay'),
      getStatus: () => ({ active: false }),
    },
    getVersionInfo: () => ({ version: '0.5.0', commitShort: '3cb47f7' }),
    flushOutbox: () => flushes++,
  });

  assert.equal(Object.isFrozen(api), true);
  assert.equal(api.getFsmState(), 'STAGE_INTRO');
  assert.equal(api.getFsmHistory().length, 1);
  assert.equal(api.getBenchmarkStages().length, 6);
  assert.equal(api.getDrawCalls(), 42);
  assert.deepEqual(api.getLoopStats(), { frameCount: 7 });
  assert.equal(api.getMemoryInfo().geometries, 12);
  assert.deepEqual(api.getAoStats(), { bake: { vertsBaked: 10 } });
  api.setAoDebug(true);
  assert.deepEqual(api.getStaticShadowStats(), { bakesTotal: 1 });
  api.setShadowDebug(true);
  assert.deepEqual(api.getWaterReflectionStats(), { mode: 3, planarActive: true });
  api.setWaterReflDebug(true);
  assert.equal(api.getWireframe(), false);
  api.setWireframe(true);
  assert.equal(api.getWireframe(), true);

  api.startMission(false);
  api.enterLevel2();
  api.enterLevel3();
  api.enterPhase2Boss(2);
  api.retrySector();
  api.skipTransition();
  api.triggerNovaBomb();
  api.stepPhysics(1 / 60);
  assert.deepEqual(api.loadReplay({}), { ok: true });
  assert.ok(api.loadReplayFromUrl('replays/sector1.ibr2'));
  api.stopReplay();
  assert.deepEqual(api.getReplayStatus(), { active: false });
  assert.deepEqual(api.getVersionInfo(), { version: '0.5.0', commitShort: '3cb47f7' });
  api.stepDeterministicFrame(2, false);
  api.stopLoop();
  api.startLoop();
  assert.equal(simCalls.length, 16);
  assert.equal(flushes, 8);

  const bareApi = createDebugApi({
    state: {},
    arenas: { allEnemySlots: [] },
    renderer: { info: {} },
    photo: {},
    uiPanelRef: {},
    getLoopRef: () => ({}),
    sim,
  });
  assert.equal(bareApi.getWireframe(), false);
  bareApi.setWireframe(true);
  assert.equal(bareApi.getAoStats(), null);
  assert.equal(bareApi.getStaticShadowStats(), null);
  assert.equal(bareApi.debugClock, null);
  assert.equal(bareApi.shadowDebugger, null);
  assert.equal(bareApi.shadowInspector, null);
  assert.equal(bareApi.st4dDebug, null);
  assert.equal(bareApi.auditVram(), null);
  assert.equal(await bareApi.ensureVramAudit(), null);
  assert.equal(await bareApi.ensureShadowTools(), true);
  bareApi.setShadowDebug(false);
  assert.equal(bareApi.getWaterReflectionStats(), null);
  assert.equal(bareApi.getVersionInfo(), null);
  bareApi.setWaterReflDebug(false);

  const lazyApi = createDebugApi({
    state: {},
    arenas: { allEnemySlots: [] },
    renderer: { info: {} },
    photo: {},
    uiPanelRef: {},
    getLoopRef: () => ({}),
    sim,
    getDebugClock: () => ({ id: 'clk' }),
    getShadowDebugger: () => ({ id: 'sdbg' }),
    getShadowInspector: () => ({ id: 'sinsp' }),
    getSt4dDebug: () => ({ id: 'st4d' }),
    auditVram: () => ({ totalMB: 12 }),
    ensureVramAudit: async () => ({ totalMB: 12 }),
    ensureShadowTools: async () => ({ ok: true }),
  });
  assert.deepEqual(lazyApi.debugClock, { id: 'clk' });
  assert.deepEqual(lazyApi.shadowDebugger, { id: 'sdbg' });
  assert.deepEqual(lazyApi.shadowInspector, { id: 'sinsp' });
  assert.deepEqual(lazyApi.st4dDebug, { id: 'st4d' });
  assert.deepEqual(lazyApi.auditVram(), { totalMB: 12 });
  assert.deepEqual(await lazyApi.ensureVramAudit(), { totalMB: 12 });
  assert.deepEqual(await lazyApi.ensureShadowTools(), { ok: true });
});

test('shouldExposeDebugApi gates window.__IRON_BASTION__ on public production hosts unless explicit flag set', () => {
  assert.ok(Object.isFrozen(DEBUG_API_GATE_SPEC));
  assert.ok(DEBUG_API_GATE_SPEC.truthyQueryFlags.includes('wireframe'));
  assert.equal(shouldExposeDebugApi(null), false);
  assert.equal(isLocalOrLanHost(''), false);

  // Public production host locked down by default
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '' }), false);
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '?telemetry=1&ref=prod' }), false);
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '?debug=0&replay=' }), false);
  assert.equal(shouldExposeDebugApi({ hostname: '172.32.0.1', search: '' }), false);
  assert.equal(shouldExposeDebugApi({ hostname: '172.15.0.1', search: '' }), false);

  // Loopback & RFC1918 LAN hosts (dev / Docker / ADB Wi-Fi) allowed
  const lanHosts = [
    [192, 168, 1, 42].join('.'),
    [10, 0, 0, 5].join('.'),
    [172, 16, 0, 9].join('.'),
    [172, 31, 255, 1].join('.'),
  ];
  for (const host of ['localhost', '127.0.0.1', '::1', '[::1]', 'dev.local', 'ib.localhost', ...lanHosts]) {
    assert.equal(shouldExposeDebugApi({ hostname: host, search: '' }), true, `Expected ${host} allowed`);
  }

  // Explicit query flags unlock production host for diagnostics/replays
  for (const flag of DEBUG_API_GATE_SPEC.truthyQueryFlags) {
    assert.equal(
      shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: `?${flag}=1` }),
      true,
      `Expected ?${flag}=1 to unlock debug API`
    );
  }
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '?replay=last' }), true);
  assert.equal(
    shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '?replay=cloud:abc123&scope=admin' }),
    true
  );
});
