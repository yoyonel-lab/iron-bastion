import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock } from './helpers/mocks.mjs';
import { CMD, createCommandBus } from '../src/core/commandBus.js';
import { isAzertyLocale, detectAzertyLayout } from '../src/core/keyboardLayout.js';
import { createUiShell, START_BTNS, END_BTNS, PAUSE_BTNS } from '../src/ui/uiShell.js';
import { createAppController } from '../src/app/appController.js';
import { createProfilerProvider } from '../src/app/profilerProvider.js';
import { createDebugApi } from '../src/app/debugApi.js';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';

test('createCommandBus dispatches primary handlers, listeners, and unsubscribes cleanly', () => {
  const bus = createCommandBus();
  assert.equal(bus.hasHandler(CMD.MISSION_START), false);
  assert.equal(bus.dispatch(CMD.MISSION_START, false), undefined);

  const log = [];
  const offHandler = bus.handle(CMD.MISSION_START, (opts) => {
    log.push(['primary', opts]);
    return 'started';
  });
  const offListener = bus.on(CMD.MISSION_START, (opts, res) => {
    log.push(['listener', opts, res]);
  });

  assert.equal(bus.hasHandler(CMD.MISSION_START), true);
  assert.equal(bus.dispatch(CMD.MISSION_START, { startLevel: 2 }), 'started');
  assert.deepEqual(log, [
    ['primary', { startLevel: 2 }],
    ['listener', { startLevel: 2 }, 'started'],
  ]);

  // Invalid registrations return safe no-op unsubscribers
  const noop1 = bus.handle(CMD.PAUSE_TOGGLE, null);
  const noop2 = bus.on(CMD.PAUSE_TOGGLE, null);
  assert.equal(typeof noop1, 'function');
  assert.equal(typeof noop2, 'function');
  noop1();
  noop2();

  offListener();
  offListener(); // idempotent
  offHandler();
  assert.equal(bus.hasHandler(CMD.MISSION_START), false);
  assert.equal(bus.dispatch(CMD.MISSION_START, false), undefined);
});

test('keyboardLayout detects AZERTY via Keyboard API, locale fallback, and rejection fallback', async () => {
  assert.equal(isAzertyLocale({ language: 'fr-FR' }), true);
  assert.equal(isAzertyLocale({ language: 'en-US' }), false);

  const seen = [];
  await detectAzertyLayout({ keyboard: { getLayoutMap: () => Promise.resolve(new Map([['KeyW', 'z']])) } }, (az) =>
    seen.push(az)
  );
  await detectAzertyLayout({ keyboard: { getLayoutMap: () => Promise.resolve(new Map([['KeyW', 'w']])) } }, (az) =>
    seen.push(az)
  );
  await detectAzertyLayout(
    { language: 'fr-BE', keyboard: { getLayoutMap: () => Promise.reject(new Error('blocked')) } },
    (az) => seen.push(az)
  );
  await detectAzertyLayout({ language: 'fr-FR' }, (az) => seen.push(az));
  await detectAzertyLayout({ language: 'en-US' }, (az) => seen.push(az));
  assert.deepEqual(seen, [true, false, true, true]);
});

test('createUiShell binds all menu/HUD buttons into CommandBus, cycles focus, and updates pills', () => {
  createDomMock();
  const bus = createCommandBus();
  const dispatched = [];
  for (const id of Object.values(CMD)) {
    bus.handle(id, (payload) => {
      dispatched.push([id, payload]);
      return true;
    });
  }

  for (const id of [
    ...START_BTNS,
    ...END_BTNS,
    ...PAUSE_BTNS,
    'btn-photo-hud',
    'btn-st4d-debug',
    'btn-analysis',
    'input-mode-pill',
    'bgm-pill',
    'sfx-pill',
    'comms-box',
  ]) {
    const el = document.getElementById(id);
    el.id = id;
    el.click = () => el.dispatchEvent({ type: 'click' });
  }
  document.getElementById('btn-next-sector').dataset.nextLevel = '3';

  let startSynced = 0;
  let audioSynced = 0;
  let inputSynced = 0;
  const shell = createUiShell({
    commandBus: bus,
    settingsPanel: { isProfilerOpen: () => true, isSettingsOpen: () => false, attachPauseMenu() {} },
    isShadowInspectorOpen: () => true,
    isGiInspectorOpen: () => false,
    doc: document,
    nav: { language: 'fr-FR' },
  });
  shell.attachStartScreen({
    getSelectedLaunchOpts: () => ({ startLevel: 2 }),
    syncAll: () => startSynced++,
    syncAudioChips: () => audioSynced++,
    syncInputChip: () => inputSynced++,
    handleStartNavKey: () => true,
  });
  shell.attachPauseMenu({
    isOpen: () => true,
    isPaused: () => true,
    handleDialogKeydown: () => true,
    cycleTab: (d) => d,
  });

  // AZERTY control labels applied synchronously for fr-FR locale
  assert.ok(document.getElementById('ctrl-steer-kbd').textContent.includes('AZERTY'));

  // Button clicks dispatch typed commands
  document.getElementById('btn-play').click();
  document.getElementById('btn-start-level3').click();
  document.getElementById('btn-retry-sector').click();
  document.getElementById('btn-mission-select').click();
  document.getElementById('btn-next-sector').click();
  document.getElementById('btn-photo-hud').click();
  document.getElementById('btn-st4d-debug').click();
  document.getElementById('btn-analysis').click();
  document.getElementById('input-mode-pill').click();
  document.getElementById('bgm-pill').click();
  document.getElementById('sfx-pill').click();
  document.getElementById('comms-box').click();

  assert.deepEqual(dispatched, [
    [CMD.MISSION_START, { startLevel: 2 }],
    [CMD.MISSION_START, { startLevel: 3 }],
    [CMD.MISSION_RETRY, undefined],
    [CMD.MISSION_ABORT, undefined],
    [CMD.MISSION_NEXT_SECTOR, 3],
    [CMD.PHOTO_TOGGLE, undefined],
    [CMD.DEBUG_TOGGLE_ST4D, undefined],
    [CMD.DEBUG_TOGGLE_ANALYSIS, undefined],
    [CMD.INPUT_TOGGLE_MOUSE_AIM, undefined],
    [CMD.AUDIO_TOGGLE_BGM, undefined],
    [CMD.AUDIO_TOGGLE_MUTE, undefined],
    [CMD.COMMS_DISMISS, undefined],
  ]);

  // Focus cycling & activation
  const first = shell.cycleFocus('start', 1);
  assert.equal(first.id, 'btn-play');
  const second = shell.cycleFocus('start', 1);
  assert.equal(second.id, 'btn-start-level1');
  assert.equal(shell.activateFocusedButton('start'), true);
  assert.equal(shell.cycleFocus('unknown', 1), null);
  assert.equal(shell.activateFocusedButton('unknown'), false);

  // Pills, gamepad profile (including <kbd> replaceChildren DOM path) & st4d class sync
  const gpRef = document.getElementById('ctrl-gamepad-ref');
  let kbdNodes = [];
  gpRef.replaceChildren = (...nodes) => {
    kbdNodes = nodes;
    gpRef.textContent = nodes.map((n) => n.textContent).join(' · ');
  };
  shell.syncGamepadProfile('playstation', true);
  assert.equal(kbdNodes.length, 3);
  assert.ok(gpRef.textContent.includes('L1 R1 L2 R2'));
  assert.equal(document.getElementById('ctrl-gamepad-adapter-hint').classList.contains('is-hidden'), false);
  delete gpRef.replaceChildren;
  shell.syncGamepadProfile('playstation', false);
  assert.ok(gpRef.textContent.includes('L1 R1 L2 R2'));
  assert.equal(document.getElementById('ctrl-gamepad-adapter-hint').classList.contains('is-hidden'), true);
  shell.syncAudioPills({ bgmEnabled: false, muted: true });
  assert.equal(document.getElementById('bgm-pill').textContent, 'BGM: OFF');
  assert.equal(document.getElementById('sfx-pill').textContent, 'SFX: OFF');
  assert.equal(audioSynced, 1);

  shell.syncInputModePill(true);
  assert.equal(document.getElementById('input-mode-pill').textContent, 'MODE: MOUSE AIM');
  assert.equal(inputSynced, 3);

  // Gamepad continuous scroll targets active modal/screen scroll container
  const pauseBody = { scrollTop: 10 };
  const repBody = { scrollTop: 0 };
  const startEl = document.getElementById('start-screen');
  startEl.scrollTop = 5;
  const origQs = document.querySelector;
  document.querySelector = (sel) =>
    sel === '#settings-drawer .pause-body' ? pauseBody : sel === '.my-rep-body' ? repBody : null;
  assert.equal(shell.scrollMenuGamepad(45), true);
  assert.equal(pauseBody.scrollTop, 55);
  assert.equal(shell.scrollMenuGamepad(0), false);
  shell.attachReplaysModal({ isOpen: () => true });
  assert.equal(shell.scrollMenuGamepad(20), true);
  assert.equal(repBody.scrollTop, 20);
  shell.attachReplaysModal(null);

  // Issue #100: SHIP 3D hangar orbit routes on ship tab, yields to panel scroll when scrolled past preview
  const prevPause = shell.pauseMenu;
  let activeTab = 'graphics';
  const orbitLog = [];
  shell.attachPauseMenu({ isOpen: () => true, isPaused: () => true, getActiveTab: () => activeTab });
  shell.attachShipPreview({
    isActive: () => true,
    orbitGamepad: (rx, ry, z, dt) => (orbitLog.push([rx, ry, z, dt]), true),
  });
  assert.equal(shell.orbitShipPreviewGamepad(0.5, 0.2, 0, 0.05), false);
  activeTab = 'ship';
  pauseBody.scrollTop = 0;
  pauseBody.scrollHeight = 760;
  pauseBody.clientHeight = 520;
  assert.equal(shell.orbitShipPreviewGamepad(0.5, 0.2, -0.3, 0.05), true);
  assert.equal(orbitLog.length, 1);
  pauseBody.scrollTop = 180;
  assert.equal(shell.orbitShipPreviewGamepad(0, -0.8, 0, 0.05), false);
  assert.equal(shell.orbitShipPreviewGamepad(0.2, -0.8, 0, 0.05), false); // slight diagonal drift still yields to scroll
  assert.equal(shell.orbitShipPreviewGamepad(0.6, 0, 0, 0.05), true);
  assert.equal(orbitLog.length, 2);
  shell.attachShipPreview(null);
  shell.attachPauseMenu(prevPause);
  document.querySelector = origQs;

  shell.setSt4dOpen(true);
  assert.equal(document.body.classList.contains('st4d-open'), true);
  shell.syncStartScreen();
  assert.equal(startSynced, 1);

  assert.equal(shell.isProfilerOpen(), true);
  assert.equal(shell.isModalOpen(), true);
  assert.equal(shell.isPauseOpen(), true);
  assert.equal(shell.isGamePaused(), true);
  assert.equal(shell.isShadowInspectorOpen(), true);
  assert.equal(shell.isGiInspectorOpen(), false);
  assert.equal(shell.handleDialogKeydown({}), true);
  assert.equal(shell.handleStartNavKey({}), true);
  assert.equal(shell.navigateStartGamepad(1, 0), null);
  assert.equal(shell.activateStartGamepad(), false);
  assert.equal(shell.navigatePauseGamepad(0, 1), false);
  assert.equal(shell.activatePauseGamepad(), false);
  assert.equal(shell.backPauseGamepad(), false);
  assert.equal(shell.dismissComms(), false);
  assert.equal(shell.cyclePauseTab(1), 1);
  assert.deepEqual(shell.getSelectedMissionOpts(), { startLevel: 2 });
});

test('createAppController routes every CMD.* to sim, audio, photo, uiShell, and lazy debug tools', async () => {
  const bus = createCommandBus();
  const { state, keys } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  state.userPaused = true;

  const log = [];
  const sim = {
    startMission: (opts) => log.push(['start', opts]),
    retrySector: () => log.push(['retry']),
  };
  const world = {
    arenas: { releaseAll: () => log.push(['releaseAll']) },
    boss: { root: { visible: true } },
    canyonBoss: { root: { visible: true } },
    boaBoss: { root: { visible: true } },
  };
  let bgm = true;
  let muted = false;
  const audio = {
    silenceEngine: () => log.push(['silence']),
    playUiClick: (f) => log.push(['click', f]),
    toggleBgm: () => {
      bgm = !bgm;
      return bgm;
    },
    toggleMute: () => {
      muted = !muted;
      return !muted;
    },
  };
  const photo = {
    togglePhotoMode: () => log.push(['photo.toggle']),
    focusPhotoSubject: (s) => log.push(['photo.focus', s]),
    togglePhotoUi: () => log.push(['photo.ui']),
  };
  const uiShell = {
    comms: { dismissComms: () => (log.push(['comms.dismiss']), true) },
    endScreen: { hide: () => log.push(['end.hide']) },
    sectorBanner: { showTitleScreen: () => log.push(['title.show']) },
    settingsPanel: {
      toggleProfiler: (f) => log.push(['prof', f]),
      toggleSettings: (f) => log.push(['set', f]),
    },
    pauseMenu: {
      togglePause: (f) => log.push(['pause', f]),
      cycleTab: (d) => log.push(['tab', d]),
      handleDialogKeydown: () => true,
    },
    syncStartScreen: () => log.push(['start.sync']),
    syncAudioPills: (p) => log.push(['pills', p]),
    syncInputModePill: (m) => log.push(['inputPill', m]),
    setSt4dOpen: (on) => log.push(['st4d.open', on]),
    handleDialogKeydown: () => true,
    handleStartNavKey: () => true,
    cyclePauseTab: (d) => log.push(['tab', d]),
  };

  const dbg = {
    refs: { st4d: null, analysis: null, shadowInspector: null, giInspectorPanel: null },
    ensureVramAudit: () => log.push(['vram']),
    ensureSt4dDebug: () =>
      Promise.resolve({ setEnabled: (v) => (log.push(['st4d.en', v]), v) }).then((o) => {
        dbg.refs.st4d = { toggle: () => false };
        return o;
      }),
    ensureAnalysisOverlay: () =>
      Promise.resolve({ setEnabled: (v) => log.push(['an.en', v]) }).then((o) => {
        dbg.refs.analysis = { toggle: () => false, getSnapshot: () => ({ ok: true }) };
        return o;
      }),
    ensureShadowTools: () =>
      Promise.resolve({ shadowInspector: { setOpen: (v) => log.push(['sh.open', v]), toggle: () => false } }).then(
        (r) => {
          dbg.refs.shadowInspector = r.shadowInspector;
          return r;
        }
      ),
    ensureGiTools: () =>
      Promise.resolve({
        giInspectorPanel: { setOpen: (v) => log.push(['gi.open', v]), toggle: () => false },
      }).then((r) => {
        dbg.refs.giInspectorPanel = r.giInspectorPanel;
        return r;
      }),
  };

  const app = createAppController({
    commandBus: bus,
    state,
    keys,
    sim,
    world,
    audio,
    photo,
    uiShell,
    dbg,
    clearTransientInputs: () => log.push(['clearInputs']),
  });

  bus.dispatch(CMD.MISSION_START, false);
  bus.dispatch(CMD.MISSION_RETRY);
  bus.dispatch(CMD.MISSION_NEXT_SECTOR, 3);
  bus.dispatch(CMD.PAUSE_TOGGLE, true);
  bus.dispatch(CMD.SETTINGS_TOGGLE, false);
  bus.dispatch(CMD.PHOTO_TOGGLE);
  bus.dispatch(CMD.PHOTO_NEXT_TARGET);
  bus.dispatch(CMD.PHOTO_RESET_VIEW);
  bus.dispatch(CMD.PHOTO_TOGGLE_CHROME);
  bus.dispatch(CMD.AUDIO_TOGGLE_BGM);
  bus.dispatch(CMD.AUDIO_TOGGLE_MUTE);
  bus.dispatch(CMD.INPUT_TOGGLE_MOUSE_AIM);
  assert.equal(bus.dispatch(CMD.COMMS_DISMISS), true);
  bus.dispatch(CMD.DEBUG_TOGGLE_PROFILER, true);
  bus.dispatch(CMD.UI_PAUSE_CYCLE_TAB, 1);
  assert.equal(bus.dispatch(CMD.UI_DIALOG_KEY, {}), true);
  assert.equal(bus.dispatch(CMD.UI_START_NAV_KEY, {}), true);

  // Lazy debug tool open then loaded toggle
  assert.equal(bus.dispatch(CMD.DEBUG_TOGGLE_SHADOWS, false), false);
  assert.equal(bus.dispatch(CMD.DEBUG_TOGGLE_GI, false), false);
  bus.dispatch(CMD.DEBUG_TOGGLE_ST4D);
  bus.dispatch(CMD.DEBUG_TOGGLE_ANALYSIS);
  bus.dispatch(CMD.DEBUG_TOGGLE_SHADOWS);
  bus.dispatch(CMD.DEBUG_TOGGLE_GI);
  await Promise.resolve();
  await Promise.resolve();
  bus.dispatch(CMD.DEBUG_TOGGLE_ST4D);
  bus.dispatch(CMD.DEBUG_TOGGLE_ANALYSIS);
  bus.dispatch(CMD.DEBUG_TOGGLE_SHADOWS);
  bus.dispatch(CMD.DEBUG_TOGGLE_SHADOWS, false);
  bus.dispatch(CMD.DEBUG_TOGGLE_GI);
  bus.dispatch(CMD.DEBUG_TOGGLE_GI, false);
  assert.deepEqual(app.getAnalysisSnapshot(), { ok: true });
  assert.equal(app.getPauseMenu(), uiShell.pauseMenu);

  // Abort mission returns to TITLE and hides bosses
  bus.dispatch(CMD.MISSION_ABORT);
  assert.equal(state.fsm.current, GAME_STATE.TITLE);
  assert.equal(state.userPaused, false);
  assert.equal(world.boss.root.visible, false);
  assert.equal(world.canyonBoss.root.visible, false);
  assert.equal(world.boaBoss.root.visible, false);
});

test('createProfilerProvider aggregates renderer, postfx, shadows, water, VRAM, and audio snapshots', () => {
  const { state } = createGameState();
  forceGameState(state, GAME_STATE.BOSS_COMBAT);
  let shadowEnabled = true;
  let planarActive = true;
  const provider = createProfilerProvider({
    renderer: { info: { render: { calls: 80, triangles: 12000 }, memory: { geometries: 40, textures: 12 } } },
    postfx: {
      getInternalSize: () => ({ width: 1280, height: 720 }),
      gpuTimesMs: { offscreen: 2.1, scene: 1.5, bloom: null, grade: 0.4 },
    },
    arenas: {
      getStats: () => ({ projActive: 4, projCap: 180, enemyActive: 2, enemyCap: 24, fbActive: 1, fbCap: 40 }),
    },
    state,
    sound: {
      getStats: () => ({
        state: 'running',
        sampleRate: 48000,
        latencyMs: 12,
        activeVoices: 4,
        maxVoices: 32,
        peakVoices: 9,
        droppedVoices: 0,
        duckActive: true,
      }),
    },
    staticShadows: {
      getStats: () => ({
        enabled: shadowEnabled,
        frameDrawCalls: 2,
        frameTriangles: 320,
        frameObjects: 2,
        lastBakeMode: 'periodic-355m',
        bakesTotal: 3,
        lastBakeDrawCalls: 6,
        lastBakeTriangles: 4200,
        lastBakeInstances: 14,
        width: 1024,
        height: 2048,
        depth24: false,
        pcf: 1,
        bossShadowActive: true,
        bossShadowMapSize: 512,
        bossShadowMs: 0.25,
        vramKB: 4096,
        lastBakeMs: 0.8,
      }),
    },
    waterReflections: {
      getStats: () => ({ planarActive, lastDrawCalls: 5, lastPassMs: 0.6, width: 512, height: 256, interval: 2 }),
    },
    waterPenetration: {
      getStats: () => ({
        debrisSubmergedActive: 2,
        arwingSubmergedVisible: true,
        wingPenetrationL: 0.4,
        wingPenetrationR: 0.1,
      }),
    },
    auditVram: () => ({
      totalMB: 24.5,
      rtMB: 12.0,
      texMB: 9.0,
      geoMB: 3.5,
      shaders: { total: 18, duplicateCount: 1 },
      warnings: ['test'],
    }),
  });

  const snap = provider.read(2000, {
    lastSimCpuMs: 0.7,
    lastPrepCpuMs: 0.5,
    lastSubCpuMs: 1.8,
    lastWorkCpuMs: 3.4,
  });
  assert.equal(snap.res, '1280×720');
  assert.equal(snap.draw, '80 / 12000');
  assert.equal(snap.fsm, 'BOSS_COMBAT');
  assert.equal(snap.cpuWork, '3.40 ms (Σ 3.00)');
  assert.equal(snap.gpuOff, '2.10 ms');
  assert.equal(snap.gpuBloom, 'N/A (no timer ext)');
  assert.equal(snap.gpuTot, '4.00 ms (24%)');
  assert.equal(snap.headroom, '+12.7ms · ~250fps GPU');
  assert.ok(snap.vram.includes('24.5 MB'));
  assert.ok(snap.vram.includes('(1dup)'));
  assert.ok(snap.shBake.includes('355m #3'));
  assert.ok(snap.wRefl.includes('1/2'));
  assert.ok(snap.wPen.includes('sub:3'));
  assert.ok(snap.audLat.includes('[DUCK]'));

  shadowEnabled = false;
  planarActive = false;
  const snapOff = provider.read(2200, { lastSimCpuMs: 0.5, lastPrepCpuMs: 0.4, lastSubCpuMs: 1.2 });
  assert.equal(snapOff.shFrame, 'OFF');
  assert.equal(snapOff.wRefl, 'OFF');

  // Exercise alternate shadow/audio/VRAM/fallback branches
  const altProvider = createProfilerProvider({
    renderer: { info: { render: { calls: 10, triangles: 200 }, memory: null } },
    postfx: {
      getInternalSize: () => ({ width: 640, height: 360 }),
      gpuTimesMs: { scene: 0.5, bloom: 0.2, grade: 0.1 },
    },
    state,
    sound: {
      getStats: () => ({
        state: 'uninit',
        sampleRate: 0,
        latencyMs: 0,
        activeVoices: 0,
        maxVoices: 16,
        peakVoices: 0,
        droppedVoices: 0,
        duckActive: false,
      }),
    },
    staticShadows: {
      getStats: () => ({
        enabled: true,
        lastBakeMode: 'arena-oneshot',
        bakesTotal: 1,
        lastBakeDrawCalls: 2,
        lastBakeTriangles: 400,
        lastBakeInstances: 2,
        width: 512,
        height: 512,
        depth24: true,
        pcf: 2,
        bossShadowActive: false,
      }),
    },
    waterReflections: { getStats: () => ({ planarActive: true, width: 256, height: 128, interval: 1 }) },
    auditVram: () => ({
      totalMB: 10,
      rtMB: 4,
      texMB: 4,
      geoMB: 2,
      counts: { programs: 0 },
      warnings: [],
    }),
  });
  // CPU bottleneck when cpuTot > gpuTotMs and fallback when lastWorkCpuMs is omitted
  const altSnap = altProvider.read(3000, { lastSimCpuMs: 0.5, lastPrepCpuMs: 0.5, lastSubCpuMs: 1.0 });
  assert.equal(altSnap.mem, null);
  assert.equal(altSnap.arena, null);
  assert.equal(altSnap.cpuWork, '2.00 ms');
  assert.equal(altSnap.gpuOff, 'N/A (no timer ext)');
  assert.equal(altSnap.gpuTot, '0.80 ms (5%)');
  assert.equal(altSnap.headroom, '+14.7ms · ~500fps CPU');
  assert.ok(altSnap.shBake.includes('arena #1'));
  assert.ok(altSnap.shCfg.includes('D24 8-tap'));
  assert.equal(altSnap.audLat, '--');
  assert.ok(altSnap.vram.includes('· OK'));

  // Minimal provider with all optional probes omitted + pcf 0 / none bake mode
  const minProvider = createProfilerProvider({
    renderer: { info: { render: { calls: 1, triangles: 3 } } },
    postfx: { getInternalSize: () => ({ width: 320, height: 180 }), gpuTimesMs: {} },
    state,
    sound: { getStats: () => null },
    staticShadows: {
      getStats: () => ({
        enabled: true,
        lastBakeMode: 'none',
        bakesTotal: 0,
        lastBakeDrawCalls: 0,
        lastBakeTriangles: 0,
        lastBakeInstances: 0,
        width: 256,
        height: 256,
        depth24: false,
        pcf: 0,
        bossShadowActive: false,
      }),
    },
    auditVram: () => null,
  });
  const minSnap = minProvider.read(4000, { lastSimCpuMs: 0, lastPrepCpuMs: 0, lastSubCpuMs: 0 });
  assert.equal(minSnap.audState, null);
  assert.equal(minSnap.wRefl, null);
  assert.equal(minSnap.wPen, null);
  assert.equal(minSnap.gpuOff, 'N/A (no timer ext)');
  assert.equal(minSnap.gpuTot, 'N/A (no timer ext)');
  assert.equal(minSnap.headroom, '--');
  assert.ok(minSnap.shCfg.includes('1-tap'));

  // No timer ext (all null) with non-zero CPU -> CPU headroom + negative sign when over 16.67ms
  const noTimerSnap = minProvider.read(4100, { lastSimCpuMs: 10, lastPrepCpuMs: 5, lastSubCpuMs: 5 });
  assert.equal(noTimerSnap.gpuOff, 'N/A (no timer ext)');
  assert.equal(noTimerSnap.gpuTot, 'N/A (no timer ext)');
  assert.equal(noTimerSnap.headroom, '-3.3ms · ~50fps CPU');

  // Guard NaN GPU/CPU inputs and signed negative-zero boundary (bMs = 16.70 -> +0.0ms)
  const edgeProvider = createProfilerProvider({
    renderer: { info: { render: { calls: 1, triangles: 3 } } },
    postfx: {
      getInternalSize: () => ({ width: 320, height: 180 }),
      gpuTimesMs: { offscreen: Number.NaN, scene: 16.7, bloom: null, grade: Number.POSITIVE_INFINITY },
    },
    state,
  });
  const edgeSnap = edgeProvider.read(4200, {
    lastSimCpuMs: Number.NaN,
    lastPrepCpuMs: 0,
    lastSubCpuMs: 0,
  });
  assert.equal(edgeSnap.cpuSim, '0.00 ms');
  assert.equal(edgeSnap.gpuOff, 'N/A (no timer ext)');
  assert.equal(edgeSnap.gpuGrade, 'N/A (no timer ext)');
  assert.equal(edgeSnap.gpuTot, '16.70 ms (100%)');
  assert.equal(edgeSnap.headroom, '+0.0ms · ~60fps GPU');
});

test('createDebugApi delegates cleanly to appController, settingsStore, and optional debug facades', async () => {
  const { state, kin } = createGameState();
  const calls = [];
  const api = createDebugApi({
    state,
    kin,
    arwing: {},
    boss: { root: {} },
    canyonBoss: { root: {} },
    boaBoss: { root: {} },
    arenas: { allEnemySlots: [], getStats: () => ({ projActive: 0 }) },
    sceneryList: [],
    canyonSceneryList: [],
    jungleSceneryList: [],
    camera: {},
    orbitControls: {},
    settings: { preset: 'HIGH' },
    postfx: {},
    renderer: { info: { render: { calls: 12 }, memory: { geometries: 4, textures: 2 } } },
    setAoDebug: (v) => calls.push(['ao', v]),
    getAoStats: () => ({ ao: 1 }),
    setGiDebug: (v) => calls.push(['gi', v]),
    getGiStats: () => ({ gi: 1 }),
    setShadowDebug: (v) => calls.push(['sh', v]),
    getStaticShadowStats: () => ({ sh: 1 }),
    setWaterReflDebug: (v) => calls.push(['wr', v]),
    getWaterReflectionStats: () => ({ wr: 1 }),
    setWaterPenDebug: (v) => calls.push(['wp', v]),
    waterPenetration: { getStats: () => ({ wp: 1 }) },
    getDebugClock: () => ({ clock: true }),
    getShadowDebugger: () => ({ sd: true }),
    getShadowInspector: () => ({ si: true }),
    getGiInspector: () => ({ gii: true }),
    getGiInspectorPanel: () => ({ gip: true }),
    getSt4dDebug: () => ({ st4d: true }),
    auditVram: () => ({ totalMB: 1 }),
    sound: {},
    touch: {},
    gamepad: {},
    haptics: {},
    sim: {
      fsm: { getHistory: () => ['TITLE'] },
      startMission: () => calls.push(['start']),
      retrySector: () => calls.push(['retry']),
      skipTransition: () => calls.push(['skip']),
      triggerNovaBomb: () => calls.push(['nova']),
      enterLevel2: () => calls.push(['l2']),
      enterLevel3: () => calls.push(['l3']),
      enterPhase2Boss: () => calls.push(['p2']),
      startBossReveal: () => calls.push(['rev']),
      damageShipPart: () => ['L'],
      repairShipParts: () => ['L'],
      damageEnemyPart: () => ['W'],
      shatterEnemy: () => true,
      stepPhysics: () => calls.push(['step']),
    },
    photo: { togglePhotoMode: () => calls.push(['photo']) },
    settingsStore: { commit: (opts) => calls.push(['commit', opts]) },
    appController: {
      togglePause: (f) => calls.push(['pause', f]),
      getPauseMenu: () => ({ open: false }),
      returnToMissionSelect: () => calls.push(['title']),
      toggleProfiler: (f) => calls.push(['prof', f]),
      toggleSettings: (f) => calls.push(['set', f]),
      toggleSt4dDebug: (f) => calls.push(['st4d', f]),
      toggleAnalysis: (f) => calls.push(['an', f]),
      toggleGiInspector: (f) => calls.push(['giPanel', f]),
      toggleShadowInspector: (f) => calls.push(['shadowInspector', f]),
      getAnalysisSnapshot: () => ({ snap: 1 }),
    },
    getLoopRef: () => ({
      getStats: () => ({ fps: 60 }),
      stepDeterministicFrame: () => true,
      renderCurrentFrame: () => {},
      requestPausedRender: () => true,
      stop: () => {},
      start: () => {},
    }),
    replay: {
      loadReplay: () => true,
      loadReplayFromUrl: () => true,
      playReplayCut: () => true,
      stopReplay: () => true,
      getStatus: () => ({ active: false }),
    },
  });

  api.applySettings(true);
  api.togglePause(true);
  assert.deepEqual(api.getPauseMenu(), { open: false });
  api.returnToMissionSelect();
  api.toggleProfiler(true);
  api.toggleSettings(true);
  api.toggleSt4dDebug(true);
  api.toggleAnalysisOverlay(true);
  api.toggleGiInspector(true);
  assert.deepEqual(calls.pop(), ['giPanel', true]);
  api.toggleShadowInspector(false);
  assert.deepEqual(calls.pop(), ['shadowInspector', false]);
  assert.deepEqual(api.getAnalysisSnapshot(), { snap: 1 });
  api.setAoDebug(true);
  assert.deepEqual(api.getAoStats(), { ao: 1 });
  api.setGiDebug(1);
  assert.deepEqual(api.getGiStats(), { gi: 1 });
  api.setShadowDebug(true);
  assert.deepEqual(api.getStaticShadowStats(), { sh: 1 });
  api.setWaterReflDebug(true);
  assert.deepEqual(api.getWaterReflectionStats(), { wr: 1 });
  api.setWaterPenDebug(true);
  assert.deepEqual(api.getWaterPenetrationStats(), { wp: 1 });
  assert.deepEqual(api.debugClock, { clock: true });
  assert.deepEqual(api.shadowDebugger, { sd: true });
  assert.deepEqual(api.shadowInspector, { si: true });
  assert.deepEqual(api.giInspector, { gii: true });
  assert.deepEqual(api.giInspectorPanel, { gip: true });
  assert.deepEqual(api.st4dDebug, { st4d: true });
  assert.deepEqual(api.auditVram(), { totalMB: 1 });
  assert.deepEqual(await api.ensureVramAudit(), { totalMB: 1 });
  assert.equal(await api.ensureShadowTools(), true);
  assert.equal(await api.ensureGiTools(), true);
  assert.equal(api.getDrawCalls(), 12);
  assert.equal(api.getMemoryInfo().geometries, 4);
  assert.equal(api.getFsmState(), 'TITLE');
  assert.deepEqual(api.getFsmHistory(), ['TITLE']);
  assert.equal(api.getVersionInfo(), null);
  assert.ok(api.getBenchmarkReplayCuts().length >= 6);
  assert.ok(api.getBenchmarkStages().length >= 6);
  assert.deepEqual(api.getReplayStatus(), { active: false });
  assert.equal(api.loadReplay(), true);
  assert.equal(api.loadReplayFromUrl(), true);
  assert.equal(api.playReplayCut(), true);
  assert.equal(api.stopReplay(), true);
  assert.equal(api.stepDeterministicFrame(), true);
  api.renderCurrentFrame();
  assert.equal(api.requestPausedRender(), true);
  api.stopLoop();
  api.startLoop();
  assert.deepEqual(api.getLoopStats(), { fps: 60 });
  api.enterLevel2();
  api.enterLevel3();
  api.enterPhase2Boss();
  api.startBossReveal();
  api.startMission();
  api.retrySector();
  api.skipTransition();
  api.triggerNovaBomb();
  assert.deepEqual(api.damageShipPart(), ['L']);
  assert.deepEqual(api.repairShipParts(), ['L']);
  assert.deepEqual(api.damageEnemyPart(), ['W']);
  assert.equal(api.shatterEnemy(), true);
  assert.ok(calls.some(([k]) => k === 'commit'));
});

test('createAppController.toggleProfiler invalidates paused render on open, after VRAM audit, and swallows audit rejection', async () => {
  const bus = createCommandBus();
  const { state, keys } = createGameState();
  let profOpen = false;
  let visualInvalidations = 0;
  let resolveAudit = null;
  let rejectAudit = null;
  const dbg = {
    refs: {},
    ensureVramAudit: () =>
      new Promise((res, rej) => {
        resolveAudit = res;
        rejectAudit = rej;
      }),
  };
  const uiShell = {
    isProfilerOpen: () => profOpen,
    settingsPanel: {
      toggleProfiler: (f) => {
        profOpen = typeof f === 'boolean' ? f : !profOpen;
        return profOpen;
      },
    },
  };
  const app = createAppController({
    commandBus: bus,
    state,
    keys,
    sim: {},
    world: {},
    audio: {},
    photo: {},
    uiShell,
    dbg,
    onVisualChange: () => visualInvalidations++,
  });

  // Opening triggers 1 sync invalidation + 1 after VRAM audit resolves while open
  assert.equal(app.toggleProfiler(true), true);
  assert.equal(visualInvalidations, 1);
  resolveAudit({ ok: true });
  await Promise.resolve();
  assert.equal(visualInvalidations, 2);

  // Closing does NOT trigger invalidation
  assert.equal(app.toggleProfiler(false), false);
  assert.equal(visualInvalidations, 2);

  // Closing before audit resolves suppresses post-resolve invalidation
  assert.equal(app.toggleProfiler(true), true);
  assert.equal(visualInvalidations, 3);
  assert.equal(app.toggleProfiler(false), false);
  resolveAudit({ ok: true });
  await Promise.resolve();
  assert.equal(visualInvalidations, 3);

  // Rejected ensureVramAudit must NOT cause unhandled rejection
  assert.equal(app.toggleProfiler(true), true);
  assert.equal(visualInvalidations, 4);
  rejectAudit(new Error('vram_load_failed'));
  await Promise.resolve();
  assert.equal(visualInvalidations, 4);
});
