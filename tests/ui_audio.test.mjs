import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createDomMock, createAudioContextMock } from './helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import { createSettingsStore } from '../src/core/settingsStore.js';
import { createDynamicResScaler } from '../src/app/dynamicResScaler.js';
import { createProfilerProvider } from '../src/app/profilerProvider.js';
import { applyGraphicSettings } from '../src/graphics/GraphicEngine.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { createComms } from '../src/ui/comms.js';
import { createHudController } from '../src/ui/hud.js';
import { initSettingsAndProfiler } from '../src/ui/settingsPanel.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';

test('SoundEngine synthesizes SFX, comms voices, and 16-bar BGM cleanly', async () => {
  createDomMock();
  globalThis.window.AudioContext = createAudioContextMock();
  const sfx = new SoundEngine({ ...defaultSettings });
  await sfx.ensureLevel2Scores();
  sfx.init();
  assert.ok(sfx.ctx !== null);

  sfx.setThrust(1.0, false);
  sfx.setThrust(0.0, true);
  sfx.playBoost();
  sfx.playBrake();
  sfx.playLaser(1, 0);
  sfx.playLaser(2, -0.5);
  sfx.playLaser(3, 0.5);
  sfx.playHit(true, 0.2);
  sfx.playEnemyFire(-0.3);
  sfx.playLockChirp();
  sfx.playHomingRelease();
  sfx.playNovaBomb();
  sfx.playBarrelRoll();
  sfx.playDeflect();
  sfx.playDopplerFlyby(0.4, true);
  sfx.playExplosion('small', 0);
  sfx.playExplosion('medium', 0.2);
  sfx.playExplosion('boss', -0.2);
  sfx.playRingChime(true);
  sfx.playDamage();
  sfx.playPartShear(-0.72, false);
  sfx.playPartShear(0.72, true);
  sfx.playPartRepair();
  sfx.playLowShieldAlert();
  sfx.playUiClick();
  sfx.playFanfare(true);
  sfx.playFanfare(false);
  sfx.playCommsChirp('FALCO');
  sfx.playVoiceBleep(380);
  sfx.playBossBeamCharge();
  sfx.playBossBeamFire();
  sfx.setBgmEq(-3, 2, 4);
  sfx.setTrackState(0, { mute: true, gain: 0.5, pan: -0.4 }, false);
  sfx.setTrackState(0, { mute: false, gain: 1.0, pan: 0.2 }, true);
  sfx.setTrackState(0, { mute: false, gain: 0.9, pan: -0.2 }, 'level2');
  sfx.setTrackState(0, { mute: false, gain: 0.9, pan: 0.2 }, 'boss2');
  sfx.ctx.currentTime += 0.25;
  sfx.updateBGM(true, false, 1);
  sfx.ctx.currentTime += 0.6;
  sfx.updateBGM(true, false, 1);
  sfx.ctx.currentTime += 0.25;
  sfx.updateBGM(true, true, 1);
  sfx.ctx.currentTime += 0.25;
  sfx.updateBGM(true, false, 2);
  sfx.ctx.currentTime += 0.25;
  sfx.updateBGM(true, true, 2);
  sfx.silenceEngine();
  sfx.resetBgm();

  assert.equal(sfx.ctx.options.latencyHint, 'interactive');
  assert.ok(sfx.sharedVibLfo !== null);
  const mobSfx = new SoundEngine({ ...defaultSettings, preset: 'MOBILE' });
  assert.equal(mobSfx.getStats().state, 'uninit');
  mobSfx.init();
  assert.equal(mobSfx.ctx.options.latencyHint, 'balanced');
  mobSfx.setThrust(0.5, false);
  mobSfx.updateBGM(true, false);
  mobSfx.updateBGM(true, true);

  createDomMock({ coarse: true });
  globalThis.window.AudioContext = createAudioContextMock();
  const coarseHigh = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });
  coarseHigh.init();
  assert.equal(coarseHigh.ctx.options.latencyHint, 'balanced');
  createDomMock({ coarse: false });
  globalThis.window.AudioContext = createAudioContextMock();

  // Verify L3/B3 shaker uses noiseBuffer (not undefined noiseBuf) and full durSec polyphony tracking
  let shakerStarted = false;
  const origCreateBufSrc = sfx.ctx.createBufferSource.bind(sfx.ctx);
  sfx.ctx.createBufferSource = () => {
    const node = origCreateBufSrc();
    const origStart = node.start;
    node.start = () => {
      if (node.buffer === sfx.noiseBuffer) shakerStarted = true;
      origStart();
    };
    return node;
  };
  sfx._scheduleDkcShaker(sfx.bgmGain, sfx.ctx.currentTime, 0.8);
  assert.equal(shakerStarted, true);
  sfx.bgmVoiceEndTimes.length = 0;
  sfx._scheduleMidiEvent({ kind: 'dkc_pad', mute: false, gain: 1.0, pan: 0 }, sfx.ctx.currentTime, 60, 1.4, 0.7);
  assert.ok(sfx.bgmVoiceEndTimes[0] >= sfx.ctx.currentTime + 1.39);

  assert.equal(sfx.toggleBgm(), false);
  assert.equal(sfx.toggleMute(), false);

  // Visibility suspend/resume + convolver disconnect/reconnect + suspended voice guard
  sfx.settings.sfxReverbMix = 0;
  sfx.applyVolumes();
  assert.equal(sfx.convolverConnected, false);
  sfx.settings.sfxReverbMix = 0.22;
  sfx.toggleMute();
  sfx.applyVolumes();
  assert.equal(sfx.convolverConnected, true);

  document.visibilityState = 'hidden';
  document.dispatchEvent({ type: 'visibilitychange' });
  sfx.ctx.state = 'suspended';
  sfx.playCommsChirp('FOX');
  document.visibilityState = 'visible';
  document.dispatchEvent({ type: 'visibilitychange' });
  sfx.ctx.state = 'running';
  sfx.init();

  // Voice budget cap & getStats() profiling
  sfx.sfxGain.gain.value = 1;
  sfx.settings.audioMaxVoices = 2;
  sfx.voiceEndTimes.length = 0;
  sfx.droppedVoices = 0;
  sfx.playLaser(1, 0);
  sfx.playLaser(1, 0);
  sfx.playLaser(1, 0);
  const aStats = sfx.getStats();
  assert.equal(aStats.state, 'running');
  assert.equal(aStats.sampleRate, 48000);
  assert.equal(aStats.activeVoices, 2);
  assert.equal(aStats.droppedVoices, 1);
  assert.ok(aStats.peakVoices >= 2);
});

test('SoundEngine C2: steal-oldest voice policy, devicechange listener, and MOBILE <-> DESKTOP graph rebuild', () => {
  createDomMock();
  globalThis.window.AudioContext = createAudioContextMock();
  const listeners = new Map();
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          addEventListener: (ev, fn) => listeners.set(ev, fn),
        },
      },
    });

    const sfx = new SoundEngine({
      preset: 'HIGH',
      volMaster: 0.9,
      volBgm: 0.7,
      volSfx: 0.9,
      audioDucking: true,
      audioSpatial: true,
      audioReverb: true,
      audioMaxVoices: 2,
    });
    sfx.init();
    assert.equal(sfx.syncPresetGraph(), false);
    assert.equal(listeners.has('devicechange'), true);

    sfx.ctx.state = 'suspended';
    listeners.get('devicechange')();
    assert.equal(sfx.audioDeviceChanges, 1);
    sfx.ctx.state = 'running';

    // Steal-oldest: non-critical steals oldest non-critical; critical steals oldest critical; non-critical drops when all critical
    sfx.voiceEndTimes.length = 0;
    sfx._voiceMeta.length = 0;
    sfx.droppedVoices = 0;
    sfx.stolenVoices = 0;
    sfx.playLaser(1, 0);
    assert.equal(sfx._voiceMeta[0].gainNode, null);
    sfx.playLaser(1, 0);
    const stealableBus = sfx._voiceMeta[1].gainNode;
    assert.ok(stealableBus);
    sfx.playLaser(1, 0);
    assert.equal(sfx.stolenVoices, 1);
    assert.equal(stealableBus.gain.value, 0);

    // Evicting a bus-less voice frees tracking slot + increments droppedVoices without counting an audible steal
    sfx.voiceEndTimes.length = 0;
    sfx._voiceMeta.length = 0;
    sfx.droppedVoices = 0;
    sfx.stolenVoices = 0;
    sfx.voiceEndTimes.push(sfx.ctx.currentTime + 1, sfx.ctx.currentTime + 1);
    sfx._voiceMeta.push({ critical: false, gainNode: null }, { critical: false, gainNode: null });
    assert.equal(sfx._tryStealOldestVoice(sfx.ctx.currentTime, false), true);
    assert.equal(sfx.stolenVoices, 0);
    assert.equal(sfx.droppedVoices, 1);

    sfx.voiceEndTimes.length = 0;
    sfx._voiceMeta.length = 0;
    sfx.droppedVoices = 0;
    sfx.stolenVoices = 0;
    sfx.playBossBeamCharge();
    sfx.playBossBeamCharge();
    sfx.playLaser(1, 0);
    assert.equal(sfx.droppedVoices, 1);
    assert.equal(sfx.stolenVoices, 0);
    sfx.playBossBeamCharge();
    assert.equal(sfx.stolenVoices, 1);

    // syncPresetGraph() rebuilds graph only when crossing MOBILE <-> DESKTOP boundary
    sfx.settings.preset = 'MOBILE';
    assert.equal(sfx.syncPresetGraph(), true);
    assert.equal(sfx._graphPreset, 'MOBILE');
    assert.equal(sfx.syncPresetGraph(), false);
    sfx.settings.preset = 'BALANCED';
    assert.equal(sfx.syncPresetGraph(), true);
    assert.equal(sfx._graphPreset, 'DESKTOP');
  } finally {
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    else delete globalThis.navigator;
  }
});

test('SoundEngine B2: prewarmBuffers avoids AudioContext, initializes score buses lazily, and defers convolver buffer safely', async (t) => {
  createDomMock();
  globalThis.window.AudioContext = createAudioContextMock();
  const sfx = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });
  sfx.prewarmBuffers(48000);
  assert.equal(sfx.ctx, null);
  assert.ok(sfx._prebaked?.noise instanceof Float32Array);
  assert.equal(sfx._prebaked.irChannels?.length, 2);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    sfx.init();
    assert.equal(sfx.phase1State._busesReady, true);
    assert.equal(sfx.level2State._busesReady, undefined);
    assert.equal(sfx.convolverConnected, true);

    // Lazy score loading + lazy bus creation triggers on sector 2 switch
    assert.equal(sfx._level2ScoresLoaded, false);
    sfx.updateBGM(true, false, 2);
    await sfx.ensureLevel2Scores();
    assert.equal(sfx._level2ScoresLoaded, true);
    assert.ok(sfx.level2State.score.tracks.length > 0);
    sfx.updateBGM(true, false, 2);
    assert.equal(sfx.level2State._busesReady, true);

    // Deferred convolver IR buffer attaches asynchronously after init()
    t.mock.timers.tick(50);
    assert.ok(sfx.convolver.buffer !== null);
  } finally {
    t.mock.timers.reset();
  }

  // Teardown cancels pending timer safely without throwing
  sfx._teardownContext();
  assert.equal(sfx.phase1State._busesReady, false);
  assert.equal(sfx.level2State._busesReady, false);
});

test('createComms, createHudController, and initSettingsAndProfiler update DOM', () => {
  const { presetBtns } = createDomMock();
  const sound = {
    playCommsChirp() {},
    playVoiceBleep() {},
    applyVolumes() {},
    getStats: () => ({
      state: 'running',
      sampleRate: 48000,
      latencyMs: 10,
      activeVoices: 3,
      maxVoices: 32,
      peakVoices: 8,
      droppedVoices: 0,
      duckActive: true,
    }),
  };
  const comms = createComms(sound);
  comms.updateComms(0.05);
  comms.pushComms('IRON COMMANDER', 'Hi');
  comms.updateComms(0.5);
  comms.pushComms('FOX // LEADER', 'Test message', '#57e6ff', 360, 0.2);
  comms.updateComms(0.05);
  comms.updateComms(0.25);
  assert.equal(document.getElementById('comms-box').classList.contains('active'), false);

  const mat = new THREE.MeshBasicMaterial();
  const boss = createIronBastionBoss({
    darkDeckMat: mat,
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    foamCollarMat: mat,
  });
  const settings = { ...defaultSettings, fpsFloor: 120 };
  const reliefSharedScale = { value: 0.016 };
  const renderer = {
    toneMappingExposure: 1,
    info: { render: { calls: 10, triangles: 200 }, memory: { geometries: 50, textures: 10 } },
  };
  const scene = { environmentIntensity: 0.62 };
  const postfx = {
    getInternalSize: () => ({ width: 1280, height: 720 }),
    getBloomPass: () => ({ strength: 0.26 }),
    getCinematicPass: () => ({
      uniforms: { uGrainIntensity: { value: 0.048 }, uChromaticAberration: { value: 0.0012 } },
    }),
    gpuTimesMs: { offscreen: 0.6, scene: 1.2, bloom: 0.4, grade: 0.3 },
    buildComposer() {},
    resizeRenderer() {},
  };

  let applied = 0;
  let aoSynced = 0;
  let aoDebugFlag = false;
  const settingsStore = createSettingsStore(settings);
  settingsStore.subscribe('graphics', (cfg, meta) =>
    applyGraphicSettings({
      settings: cfg,
      renderer,
      scene,
      reliefSharedScale,
      syncAo: () => {
        aoSynced++;
      },
      postfx,
      rebuildTarget: meta.rebuildTarget,
    })
  );
  settingsStore.subscribe('audio', () => sound.applyVolumes());
  settingsStore.subscribe('all', () => {
    applied++;
  });
  let aaDebugMode = 0;
  let wireframeFlag = false;
  const panel = initSettingsAndProfiler({
    settingsStore,
    setAoDebug: (v) => {
      aoDebugFlag = Boolean(v);
    },
    getAoDebug: () => aoDebugFlag,
    setAaDebug: (m) => {
      aaDebugMode = m;
    },
    getAaDebug: () => aaDebugMode,
    setWireframe: (v) => {
      wireframeFlag = Boolean(v);
    },
    getWireframe: () => wireframeFlag,
  });
  panel.toggleProfiler(true);
  panel.toggleSettings(true);
  document.getElementById('btn-profiler').dispatchEvent({ type: 'click' });
  document.getElementById('btn-close-prof').dispatchEvent({ type: 'click' });
  document.getElementById('btn-settings').dispatchEvent({ type: 'click' });
  document.getElementById('btn-close-set').dispatchEvent({ type: 'click' });
  panel.toggleProfiler(true);
  presetBtns[3].dispatchEvent({ type: 'click' });
  assert.equal(settings.preset, 'PERFORMANCE');
  document.getElementById('set-res-scale').dispatchEvent({ type: 'input', target: { value: '85' } });
  settingsStore.patch({ msaa: 2 }, { markCustom: true });
  document.getElementById('set-ao-mode').dispatchEvent({ type: 'change', target: { value: '0' } });
  assert.equal(document.getElementById('val-ao-mode').textContent, 'Off');
  document.getElementById('set-ao-mode').dispatchEvent({ type: 'change', target: { value: '9' } });
  assert.equal(document.getElementById('val-ao-mode').textContent, 'Full');
  document.getElementById('set-ao-mode').dispatchEvent({ type: 'change', target: { value: '1' } });
  document.getElementById('set-ao-int').dispatchEvent({ type: 'input', target: { value: '1.25' } });
  document.getElementById('set-ao-debug').dispatchEvent({ type: 'change', target: { value: '1' } });
  assert.equal(aoDebugFlag, true);
  assert.equal(document.getElementById('val-ao-debug').textContent, 'Debug');
  document.getElementById('set-ao-debug').dispatchEvent({ type: 'change', target: { value: '0' } });
  assert.equal(aoDebugFlag, false);
  assert.equal(document.getElementById('val-ao-debug').textContent, 'Off');
  document.getElementById('set-aa-debug').dispatchEvent({ type: 'change', target: { value: '2' } });
  assert.equal(aaDebugMode, 2);
  assert.equal(document.getElementById('val-aa-debug').textContent, 'Split A/B');
  document.getElementById('set-aa-debug').dispatchEvent({ type: 'change', target: { value: '0' } });
  assert.equal(aaDebugMode, 0);
  assert.equal(document.getElementById('val-aa-debug').textContent, 'Off');
  document.getElementById('set-wireframe-debug').dispatchEvent({ type: 'change', target: { value: '1' } });
  assert.equal(wireframeFlag, true);
  assert.equal(document.getElementById('val-wireframe-debug').textContent, 'Wireframe');
  document.getElementById('set-wireframe-debug').dispatchEvent({ type: 'change', target: { value: '0' } });
  assert.equal(wireframeFlag, false);
  assert.equal(document.getElementById('val-wireframe-debug').textContent, 'Off');
  assert.equal(settings.resScale, 85);
  assert.equal(settings.msaa, 2);
  assert.equal(settings.aoMode, 1);
  assert.equal(settings.aoIntensity, 1.25);
  assert.equal(document.getElementById('val-ao-mode').textContent, 'Baked');
  assert.equal(document.getElementById('val-ao-int').textContent, '1.25');
  assert.ok(aoSynced > 0);

  const presetBefore = settings.preset;
  document.getElementById('set-touch-scale').dispatchEvent({ type: 'input', target: { value: '1.2' } });
  document.getElementById('set-touch-opacity').dispatchEvent({ type: 'input', target: { value: '0.5' } });
  settingsStore.patch({ touchLeftHanded: true, haptics: false, autoFire: false });
  assert.equal(settings.touchScale, 1.2);
  assert.equal(settings.touchOpacity, 0.5);
  assert.equal(settings.touchLeftHanded, true);
  assert.equal(settings.haptics, false);
  assert.equal(settings.autoFire, false);
  assert.equal(settings.preset, presetBefore);

  document.getElementById('set-sfx-sub').dispatchEvent({ type: 'input', target: { value: '1.2' } });
  document.getElementById('set-sfx-rev').dispatchEvent({ type: 'input', target: { value: '0.3' } });
  document.getElementById('set-sfx-del').dispatchEvent({ type: 'input', target: { value: '0.2' } });
  settingsStore.patch({ audioSpatial: false, audioDucking: false });
  document.getElementById('set-aud-voices').dispatchEvent({ type: 'change', target: { value: '48' } });
  assert.equal(settings.sfxSubGain, 1.2);
  assert.equal(settings.sfxReverbMix, 0.3);
  assert.equal(settings.sfxDelayMix, 0.2);
  assert.equal(settings.audioSpatial, false);
  assert.equal(settings.audioDucking, false);
  assert.equal(settings.audioMaxVoices, 48);
  assert.equal(applied > 0, true);

  const state = {
    phaseTimer: 10,
    phase1Duration: 50,
    shield: 25,
    boost: 80,
    weaponTier: 1,
    bombs: 2,
    score: 1500,
    lockedTarget: { alive: true, genId: 1, isBossGen: true, gen: boss.shieldGens[0] },
    lockedTargetGen: 1,
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  let mockShadowStats = {
    enabled: true,
    width: 1024,
    height: 2048,
    depth24: false,
    pcf: 1,
    bakesTotal: 1,
    lastBakeMode: 'periodic-355m',
    lastBakeDrawCalls: 4,
    lastBakeTriangles: 6500,
    lastBakeInstances: 22,
    lastBakeMs: 0.4,
    frameDrawCalls: 0,
    frameTriangles: 0,
    frameObjects: 0,
    vramKB: 6144,
    bossShadowActive: false,
    bossShadowMapSize: 256,
    bossShadowMs: 0,
  };
  const mockArenas = {
    getStats: () => ({ projActive: 2, projCap: 180, enemyActive: 1, enemyCap: 24, fbActive: 0, fbCap: 40 }),
  };
  const profilerProvider = createProfilerProvider({
    renderer,
    postfx,
    arenas: mockArenas,
    state,
    sound,
    staticShadows: { getStats: () => mockShadowStats },
    auditVram: () => ({
      totalMB: 24.5,
      rtMB: 14.0,
      texMB: 8.5,
      geoMB: 2.0,
      warnings: [],
    }),
  });
  const hud = createHudController({
    state,
    boss,
    arenas: mockArenas,
    camera: new THREE.PerspectiveCamera(),
    settings,
    profilerProvider,
    isProfilerOpen: panel.isProfilerOpen,
  });

  const hist = new Float64Array(120);
  hist[0] = 25;
  hud.updateHud(performance.now() + 500, {
    frameHistoryMs: hist,
    frameCount: 1,
    lastSimCpuMs: 0.5,
    lastPrepCpuMs: 0.2,
    lastSubCpuMs: 1.5,
    lastWorkCpuMs: 2.6,
  });
  assert.equal(document.getElementById('weapon-tier').textContent, 'SINGLE');
  assert.equal(document.getElementById('boss-bar').style.transform, 'scaleX(0.200)');
  assert.equal(document.getElementById('shield-bar').style.transform, 'scaleX(0.250)');
  assert.equal(document.getElementById('boost-bar').style.transform, 'scaleX(0.800)');
  assert.equal(document.getElementById('prof-res').textContent, '1280\u00d7720');
  assert.equal(document.getElementById('prof-fsm').textContent, 'CORRIDOR_PLAY');
  assert.equal(document.getElementById('prof-cpu-work').textContent, '2.60 ms (Σ 2.20)');
  assert.equal(document.getElementById('prof-gpu-off').textContent, '0.60 ms');
  assert.equal(document.getElementById('prof-gpu-tot').textContent, '2.50 ms (15%)');
  assert.equal(document.getElementById('prof-headroom').textContent, '+14.2ms · ~400fps GPU');
  assert.equal(document.getElementById('prof-aud-state').textContent, 'running @ 48.0kHz');
  assert.equal(document.getElementById('prof-aud-voices').textContent, '3 / 32');
  assert.equal(document.getElementById('prof-sh-frame').textContent, '0 DC / 0t / 0 obj');
  assert.ok(document.getElementById('prof-sh-bake').textContent.includes('355m #1'));
  assert.ok(document.getElementById('prof-sh-cfg').textContent.includes('1024x2048 D16 4-tap'));

  forceGameState(state, GAME_STATE.BOSS_COMBAT);
  boss.subPhase = 'A';
  state.weaponTier = 2;
  state.lockedTarget = { alive: true, genId: 1, isBossCore: true };
  mockShadowStats = {
    ...mockShadowStats,
    lastBakeMode: 'arena-oneshot',
    lastBakeTriangles: 540,
    depth24: true,
    pcf: 2,
    frameDrawCalls: 1,
    frameTriangles: 180,
    frameObjects: 1,
    bossShadowActive: true,
    bossShadowMapSize: 512,
    bossShadowMs: 0.15,
  };
  hud.updateHud(performance.now() + 800, {
    frameHistoryMs: hist,
    frameCount: 1,
    lastSimCpuMs: 0.5,
    lastPrepCpuMs: 0.2,
    lastSubCpuMs: 1.5,
  });
  assert.equal(document.getElementById('weapon-tier').textContent, 'TWIN');
  assert.equal(document.getElementById('prof-sh-frame').textContent, '1 DC / 180t / 1 obj');

  boss.subPhase = 'B';
  state.weaponTier = 3;
  state.lockedTarget = null;
  mockShadowStats = { ...mockShadowStats, enabled: false };
  hud.updateHud(performance.now() + 1100, {
    frameHistoryMs: hist,
    frameCount: 1,
    lastSimCpuMs: 0.5,
    lastPrepCpuMs: 0.2,
    lastSubCpuMs: 1.5,
  });

  // Honest 1% Low: 2 worst 100ms spikes in 120 frames must NEVER be discarded
  const spikeHist = new Float64Array(120).fill(16.67);
  spikeHist[40] = 100;
  spikeHist[95] = 100;
  const spikeStats = {
    frameHistoryMs: spikeHist,
    frameCount: 120,
    lastSimCpuMs: 0.5,
    lastPrepCpuMs: 0.2,
    lastSubCpuMs: 1.5,
  };
  hud.updateHud(performance.now() + 1450, spikeStats);
  assert.equal(spikeStats.lastLow1Fps, 10);
  assert.equal(spikeStats.lastMaxDtMs, 100);
  assert.equal(document.getElementById('tel-low').textContent, '1% 10');
  assert.equal(document.getElementById('weapon-tier').textContent, 'HYPER LASER');
  assert.equal(document.getElementById('prof-sh-frame').textContent, 'OFF');

  // Exercise level 2/3 boss selection, plateau tag, bossApproach HUD, and fpsFloor auto-scaler
  const canyonBoss = createIronBastionBoss({
    darkDeckMat: mat,
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    foamCollarMat: mat,
  });
  const boaBoss = createIronBastionBoss({
    darkDeckMat: mat,
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    foamCollarMat: mat,
  });
  const hudFull = createHudController({
    state,
    boss,
    canyonBoss,
    boaBoss,
    arenas: null,
    camera: new THREE.PerspectiveCamera(),
    renderer,
    postfx,
    settings: { ...defaultSettings, fpsFloor: 120, resScale: 80 },
    sound: null,
    applySettingsToEngine: panel.applySettingsToEngine,
    isProfilerOpen: panel.isProfilerOpen,
  });
  state.level = 3;
  state.plateauY = 14;
  forceGameState(state, GAME_STATE.BOSS_APPROACH);
  hist[0] = 35;
  hudFull.updateHud(performance.now() + 2500, {
    frameHistoryMs: hist,
    frameCount: 1,
    lastSimCpuMs: 0.5,
    lastPrepCpuMs: 0.2,
    lastSubCpuMs: 1.5,
  });
  assert.ok(document.getElementById('boss-label').textContent.includes('INCOMING'));
  forceGameState(state, GAME_STATE.BOSS_COMBAT);
  hudFull.updateHud(performance.now() + 3000, {
    frameHistoryMs: hist,
    frameCount: 1,
    lastSimCpuMs: 0.5,
    lastPrepCpuMs: 0.2,
    lastSubCpuMs: 1.5,
  });
  state.level = 2;
  hudFull.updateHud(performance.now() + 3500, {
    frameHistoryMs: hist,
    frameCount: 1,
    lastSimCpuMs: 0.5,
    lastPrepCpuMs: 0.2,
    lastSubCpuMs: 1.5,
  });

  // Bidirectional dynamic res scaler scales down under load and recovers when FPS exceeds floor+2
  const bidirSettings = { ...defaultSettings, preset: 'HIGH', fpsFloor: 60, resScale: 80, resCeiling: 100 };
  const bidirStore = createSettingsStore(bidirSettings);
  const bidirScaler = createDynamicResScaler({ settingsStore: bidirStore });
  const sunLight = { castShadow: true };
  let shadowSynced = 0;
  let waterDbg = 0;
  let waterReflSynced = 0;
  let shadowOpened = 0;
  let st4dOpened = 0;
  let analysisOpened = 0;
  const skyUniforms = { uSunDiscScale: { value: 1.0 } };
  bidirStore.subscribe('graphics', (cfg, meta) =>
    applyGraphicSettings({
      settings: cfg,
      renderer: { ...renderer, shadowMap: { enabled: true } },
      scene,
      reliefSharedScale,
      skyUniforms,
      syncStaticShadows: () => shadowSynced++,
      syncWaterReflections: () => waterReflSynced++,
      postfx,
      sunLight,
      rebuildTarget: meta.rebuildTarget,
    })
  );
  const bidirPanel = initSettingsAndProfiler({
    settingsStore: bidirStore,
    setWaterDebug: (mode) => {
      waterDbg = mode;
    },
    getWaterDebug: () => waterDbg,
  });
  bidirPanel.toggleShadowInspector = () => shadowOpened++;
  bidirPanel.toggleSt4dDebug = () => st4dOpened++;
  bidirPanel.toggleAnalysis = () => analysisOpened++;
  presetBtns[0].dispatchEvent({ type: 'click' }); // ULTRA -> static shadow synced
  assert.ok(shadowSynced >= 1);
  assert.ok(waterReflSynced >= 1);
  document.getElementById('btn-dbg-profiler').dispatchEvent({ type: 'click' });
  document.getElementById('btn-dbg-st4d').dispatchEvent({ type: 'click' });
  document.getElementById('btn-dbg-analysis').dispatchEvent({ type: 'click' });
  document.getElementById('btn-dbg-shadows').dispatchEvent({ type: 'click' });
  assert.equal(shadowOpened, 1);
  assert.equal(st4dOpened, 1);
  assert.equal(analysisOpened, 1);
  document.getElementById('set-water-debug').value = '2';
  document.getElementById('set-water-debug').dispatchEvent({ type: 'change', target: { value: '2' } });
  assert.equal(waterDbg, 2);
  assert.equal(document.getElementById('val-water-debug').textContent, 'Penetration');
  document.getElementById('set-water-debug').dispatchEvent({ type: 'change', target: { value: 'invalid' } });
  assert.equal(waterDbg, 0);
  assert.equal(document.getElementById('val-water-debug').textContent, 'Off');
  document.getElementById('set-sun-mode').dispatchEvent({ type: 'change', target: { value: '0' } });
  assert.equal(bidirSettings.sunMode, 0);
  assert.equal(skyUniforms.uSunDiscScale.value, 0.0);
  assert.equal(document.getElementById('val-sun-mode').textContent, 'Off');
  document.getElementById('set-sun-mode').dispatchEvent({ type: 'change', target: { value: '2' } });
  assert.equal(bidirSettings.sunMode, 2);
  assert.equal(skyUniforms.uSunDiscScale.value, 1.0);
  assert.equal(document.getElementById('val-sun-mode').textContent, 'Disc + Flare');
  bidirStore.patch({ telemetry: false });
  assert.equal(bidirSettings.telemetry, false);

  const hudBidir = createHudController({
    state,
    boss,
    canyonBoss,
    boaBoss,
    arenas: null,
    camera: new THREE.PerspectiveCamera(),
    renderer,
    postfx,
    settings: bidirSettings,
    sound: null,
    onFpsSample: (fps, canScale) => bidirScaler.step(fps, canScale),
    isProfilerOpen: bidirPanel.isProfilerOpen,
  });
  bidirSettings.resScale = 80;
  bidirSettings.resCeiling = 100;
  bidirSettings.fpsFloor = 60;
  hist[0] = 8; // 125 FPS >= 62 -> scales UP after cooldown clears
  const baseT = performance.now() + 5000;
  hudBidir.updateHud(baseT, {
    frameHistoryMs: hist,
    frameCount: 1,
    lastSimCpuMs: 0.2,
    lastPrepCpuMs: 0.1,
    lastSubCpuMs: 0.5,
  });
  assert.equal(bidirSettings.resScale, 85);
});

test('HUD airframe silhouette tracks part states and degradation badges with zero reflow', async () => {
  createDomMock();
  const { createShipDamageState, applyShipPartDamage, repairShipParts } =
    await import('../src/gameplay/shipDamage.js');
  const mat = new THREE.MeshBasicMaterial();
  const boss = createIronBastionBoss({
    darkDeckMat: mat,
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    foamCollarMat: mat,
  });
  const state = {
    phaseTimer: 5,
    phase1Duration: 50,
    shield: 100,
    boost: 100,
    weaponTier: 2,
    bombs: 3,
    score: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    shipDamage: createShipDamageState(),
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const hud = createHudController({
    state,
    boss,
    arenas: null,
    camera: new THREE.PerspectiveCamera(),
    renderer: { info: { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } } },
    postfx: {
      getInternalSize: () => ({ width: 1280, height: 720 }),
      gpuTimesMs: { scene: null, bloom: null, grade: null },
    },
    settings: { ...defaultSettings, fpsFloor: 0 },
    sound: null,
    applySettingsToEngine() {},
    isProfilerOpen: () => false,
  });
  const hist = new Float64Array(120);
  hist[0] = 16.6;
  const tick = (t) =>
    hud.updateHud(t, {
      frameHistoryMs: hist,
      frameCount: 1,
      lastSimCpuMs: 0.2,
      lastPrepCpuMs: 0.1,
      lastSubCpuMs: 0.5,
    });

  // Intact -> NOMINAL
  tick(performance.now() + 10);
  assert.equal(document.getElementById('airframe-pct').textContent, '100%');
  assert.equal(document.getElementById('airframe-status').textContent, 'NOMINAL');
  assert.equal(document.getElementById('af-wing_tip_r').classList.contains('af-intact'), true);

  // Core worn (<65% then <30%) -> HULL WORN then CORE CRIT
  state.shipDamage.parts.core.hp = 50;
  state.shipDamage.perf.integrityPct = 80;
  tick(performance.now() + 20);
  assert.equal(document.getElementById('af-core').classList.contains('af-worn'), true);
  assert.equal(document.getElementById('airframe-status').textContent, 'HULL WORN');

  state.shipDamage.parts.core.hp = 20;
  tick(performance.now() + 30);
  assert.equal(document.getElementById('af-core').classList.contains('af-crit'), true);
  assert.equal(document.getElementById('airframe-status').textContent, 'CORE CRIT');

  // Shear right wingtip -> DRIFT R + af-lost
  applyShipPartDamage(state.shipDamage, { partId: 'wing_tip_r', amount: 30, impactType: 'terrain' });
  tick(performance.now() + 40);
  assert.equal(document.getElementById('af-wing_tip_r').classList.contains('af-lost'), true);
  assert.ok(document.getElementById('airframe-status').textContent.includes('DRIFT R'));

  // Shear left G-Diffuser -> DRIFT L + G-DIFF -1
  applyShipPartDamage(state.shipDamage, { partId: 'gdiff_l', amount: 60, impactType: 'boss_physical' });
  tick(performance.now() + 50);
  assert.equal(document.getElementById('af-gdiff_l').classList.contains('af-lost'), true);
  assert.ok(document.getElementById('airframe-status').textContent.includes('DRIFT L'));
  assert.ok(document.getElementById('airframe-status').textContent.includes('G-DIFF -1'));

  // Shear right G-Diffuser too -> G-DIFF -2 + af-crit severity
  applyShipPartDamage(state.shipDamage, { partId: 'gdiff_r', amount: 60, impactType: 'boss_physical' });
  tick(performance.now() + 60);
  assert.equal(document.getElementById('airframe-status').classList.contains('af-crit'), true);
  assert.ok(document.getElementById('airframe-status').textContent.includes('G-DIFF -2'));

  // Repair restores parts
  repairShipParts(state.shipDamage, 6, 100);
  tick(performance.now() + 70);
  assert.equal(document.getElementById('af-gdiff_l').classList.contains('af-intact'), true);
});
