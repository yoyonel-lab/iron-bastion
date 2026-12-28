import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { flushMicrotasks } from './helpers/asyncWait.mjs';
import { DatabaseSync } from 'node:sqlite';

import {
  FRAME_BUCKET_COUNT,
  bucketIndexForMs,
  percentileFromBuckets,
  createPerfAccumulator,
  summarizeBootMetrics,
} from '../src/core/telemetryHistogram.js';
import {
  sanitizeRefTag,
  shouldEnableTelemetry,
  detectHardwareProfile,
  enrichHighEntropyHints,
  createSessionTelemetry,
} from '../src/app/sessionTelemetry.js';
import {
  parseBrowserInfo,
  parsePlatformInfo,
  inferAppleDeviceModel,
  formatCpuArch,
} from '../src/core/hardwareHints.js';
import { GAME_STATE, createFsmState, forceGameState } from '../src/core/gameFsm.js';
import { SESSION_STATE, forceSessionState } from '../src/core/sessionFsm.js';
import { defaultSettings } from '../src/core/settings.js';
import {
  queryTelemetrySessions,
  summarizeTelemetrySessions,
  formatTelemetryReport,
} from '../scripts/telemetry_report.mjs';

function makeMockRenderer({ withDebugExt = true, withTimer = true } = {}) {
  const listeners = new Map();
  const gl = {
    RENDERER: 0x1f01,
    VENDOR: 0x1f00,
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_SAMPLES: 0x8d57,
    getExtension: (name) => {
      if (name === 'WEBGL_debug_renderer_info' && withDebugExt) {
        return { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 };
      }
      if (name === 'EXT_disjoint_timer_query_webgl2') return withTimer ? {} : null;
      if (name === 'EXT_texture_filter_anisotropic') return { MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff };
      if (name === 'EXT_color_buffer_float') return {};
      if (name === 'KHR_parallel_shader_compile') return null;
      return null;
    },
    getParameter: (p) => {
      if (p === 0x9245) return 'ARM';
      if (p === 0x9246) return 'Mali-G610 MC4';
      if (p === 0x1f00) return 'WebKit';
      if (p === 0x1f01) return 'WebKit WebGL';
      if (p === 0x0d33) return 16384;
      if (p === 0x8d57) return 4;
      if (p === 0x84ff) return 16;
      return '';
    },
  };
  return {
    getContext: () => gl,
    info: { render: { calls: 42, triangles: 18500 } },
    domElement: {
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      removeEventListener: (ev) => listeners.delete(ev),
      dispatch: (ev) => listeners.get(ev)?.({ type: ev }),
    },
  };
}

function makeEnv({
  host = '2026-pydbsrt.fr',
  coarse = true,
  ua = 'Mozilla/5.0 (Linux; Android 15; Mobile) Chrome/130',
} = {}) {
  const winListeners = new Map();
  const docListeners = new Map();
  let now = 1000;
  const sent = [];
  const fetched = [];

  const win = {
    innerWidth: 844,
    innerHeight: 390,
    devicePixelRatio: 2.5,
    screen: { width: 390, height: 844 },
    location: { protocol: 'https:', hostname: host, search: '' },
    matchMedia: (q) => ({ matches: coarse && q.includes('coarse') }),
    crypto: { randomUUID: () => 'sess_test_12345678' },
    addEventListener: (ev, fn) => winListeners.set(ev, fn),
    removeEventListener: (ev) => winListeners.delete(ev),
    dispatch: (ev, payload = {}) => winListeners.get(ev)?.({ type: ev, ...payload }),
  };
  const doc = {
    visibilityState: 'visible',
    addEventListener: (ev, fn) => docListeners.set(ev, fn),
    removeEventListener: (ev) => docListeners.delete(ev),
    dispatch: (ev) => docListeners.get(ev)?.({ type: ev }),
  };
  const nav = {
    userAgent: ua,
    hardwareConcurrency: 8,
    deviceMemory: 8,
    webdriver: false,
    userAgentData: {
      mobile: coarse,
      platform: coarse ? 'Android' : 'Linux',
      getHighEntropyValues: async () => ({
        model: '23090RA98G',
        platform: 'Android',
        platformVersion: '15.0',
        architecture: 'arm',
        bitness: '64',
      }),
    },
    connection: { effectiveType: '4g', rtt: 45 },
    getBattery: async () => ({ level: 0.82, charging: true }),
    sendBeacon: (url, blob) => {
      sent.push({ url, blob });
      return true;
    },
  };
  const perf = { now: () => now, memory: { usedJSHeapSize: 64 * 1024 * 1024 } };
  const fetchFn = (url, init) => {
    fetched.push({ url, init });
    return Promise.resolve({ ok: true });
  };

  return {
    win,
    doc,
    nav,
    perf,
    fetchFn,
    sent,
    fetched,
    advanceMs: (ms) => {
      now += ms;
    },
  };
}

test('telemetryHistogram buckets, quantiles, accumulator, and boot summary', () => {
  assert.equal(bucketIndexForMs(6), 0);
  assert.equal(bucketIndexForMs(16.6), 3);
  assert.equal(bucketIndexForMs(60), 8);
  assert.equal(bucketIndexForMs(250), FRAME_BUCKET_COUNT - 1);

  assert.equal(percentileFromBuckets(new Uint32Array(FRAME_BUCKET_COUNT), 0, 0.99), 0);

  const acc = createPerfAccumulator();
  const empty = acc.summarize();
  assert.equal(empty.frames, 0);
  assert.equal(empty.fpsAvg, 0);
  assert.equal(empty.gpuAvgMs, null);
  assert.equal(empty.buckets.length, FRAME_BUCKET_COUNT);

  // Ignore invalid frame deltas
  acc.recordFrame(0);
  acc.recordFrame(-5);
  acc.recordFrame(9000);
  assert.equal(acc.getFrames(), 0);

  // Record 98 steady 60Hz frames + 1 spike 60ms + 1 spike 110ms
  for (let i = 0; i < 98; i++) {
    acc.recordFrame(16.6, 1.2, 0.8, 1.1, 4.5, 40, 20000);
  }
  acc.recordFrame(60, 4.0, 1.0, 2.0, 12.0, 44, 22000);
  acc.recordFrame(110, 5.5, 1.2, 2.5, null, 46, 23000);

  const s = acc.summarize();
  assert.equal(s.frames, 100);
  assert.ok(s.fpsAvg > 50 && s.fpsAvg < 60);
  assert.ok(s.fpsMedian >= 55 && s.fpsMedian <= 65);
  assert.ok(s.fpsLow1 < 25);
  assert.ok(s.fpsLow01 <= s.fpsLow1);
  assert.equal(s.spikes50ms, 2);
  assert.equal(s.spikes100ms, 1);
  assert.equal(s.maxDtMs, 110);
  assert.ok(s.cpuSimAvgMs > 1 && s.cpuSimMaxMs === 5.5);
  assert.ok(s.gpuAvgMs > 4 && s.gpuMaxMs === 12);
  assert.ok(s.drawCallsAvg >= 40 && s.trianglesAvg >= 20000);

  acc.reset();
  assert.equal(acc.getFrames(), 0);

  assert.equal(summarizeBootMetrics(null), null);
  const boot = summarizeBootMetrics({
    gfxStartMs: 100,
    gfxEndMs: 589.4,
    worldStartMs: 600,
    worldEndMs: 850.2,
    menuRevealedMs: 3057.3,
    wave2CompileEndMs: 4200.6,
  });
  assert.deepEqual(boot, {
    gfxMs: 489.4,
    worldMs: 250.2,
    menuRevealedMs: 3057.3,
    wave2CompileEndMs: 4200.6,
  });
});

test('regression: telemetryHistogram validates MAX_FRAME_DT_MS=5000 inclusive upper bound in recordFrame and isValidMs', () => {
  const acc = createPerfAccumulator();
  acc.recordFrame(5000, 5000, 5000, 5000, 5000);
  let snap = acc.summarize();
  assert.equal(snap.frames, 1);
  assert.equal(snap.maxDtMs, 5000);
  assert.equal(snap.cpuSimMaxMs, 5000);
  assert.equal(snap.cpuPrepAvgMs, 5000);
  assert.equal(snap.cpuSubAvgMs, 5000);
  assert.equal(snap.gpuMaxMs, 5000);

  acc.recordFrame(5000.1, 10, 10, 10, 10);
  snap = acc.summarize();
  assert.equal(snap.frames, 1);

  acc.recordFrame(16, 5000.1, 5000.1, 5000.1, 5000.1);
  snap = acc.summarize();
  assert.equal(snap.frames, 2);
  assert.equal(snap.cpuSimMaxMs, 5000);
  assert.equal(snap.gpuMaxMs, 5000);
});

test('sanitizeRefTag & shouldEnableTelemetry respect env, webdriver, query flags, and opt-out', () => {
  assert.equal(sanitizeRefTag('alex_42-mob'), 'alex_42-mob');
  assert.equal(sanitizeRefTag('bad tag!'), '');
  assert.equal(sanitizeRefTag('a'.repeat(30)), '');

  const prodWin = { location: { protocol: 'https:', hostname: '2026-pydbsrt.fr' } };
  const localWin = { location: { protocol: 'http:', hostname: '127.0.0.1' } };
  const okNav = { webdriver: false };
  const botNav = { webdriver: true };

  assert.equal(shouldEnableTelemetry({ settings: { telemetry: true }, win: prodWin, nav: okNav }), true);
  assert.equal(shouldEnableTelemetry({ settings: { telemetry: false }, win: prodWin, nav: okNav }), false);
  assert.equal(shouldEnableTelemetry({ settings: { telemetry: true }, win: localWin, nav: okNav }), false);
  assert.equal(shouldEnableTelemetry({ settings: { telemetry: true }, win: prodWin, nav: botNav }), false);
  assert.equal(
    shouldEnableTelemetry({
      settings: { telemetry: true },
      win: localWin,
      nav: botNav,
      urlParams: new URLSearchParams('telemetry=1'),
    }),
    true
  );
  assert.equal(
    shouldEnableTelemetry({
      settings: { telemetry: true },
      win: prodWin,
      nav: okNav,
      urlParams: new URLSearchParams('noTelemetry=1'),
    }),
    false
  );
  assert.equal(
    shouldEnableTelemetry({
      settings: { telemetry: true },
      win: prodWin,
      nav: okNav,
      urlParams: new URLSearchParams('replay=replays/campaign.ibr2'),
    }),
    false
  );
});

test('detectHardwareProfile and enrichHighEntropyHints gather GPU, device, and UA hints safely', async () => {
  const env = makeEnv({ coarse: true });
  const renderer = makeMockRenderer({ withDebugExt: true, withTimer: true });
  const postfx = {
    getInternalSize: () => ({ width: 548, height: 254 }),
    gpuTimesMs: { scene: 2, bloom: 1, grade: 0.5 },
  };
  const hw = detectHardwareProfile({ renderer, postfx, win: env.win, nav: env.nav });
  assert.equal(hw.gpuVendor, 'ARM');
  assert.equal(hw.gpuRenderer, 'Mali-G610 MC4');
  assert.equal(hw.hasGpuTimer, true);
  assert.equal(hw.deviceType, 'mobile');
  assert.equal(hw.browser, 'Chrome');
  assert.equal(hw.fboW, 548);
  assert.equal(hw.cpuCores, 8);
  assert.equal(hw.deviceMemoryGb, 8);

  await enrichHighEntropyHints(hw, env.nav);
  assert.equal(hw.deviceModel, '23090RA98G');
  assert.equal(hw.platformVersion, '15.0');
  assert.equal(hw.cpuArch, 'arm64');
  assert.equal(hw.glMaxSamples, 4);
  assert.equal(hw.glAnisoMax, 16);
  assert.equal(hw.glFloatRt, true);
  assert.equal(hw.netType, '4g');
  assert.equal(hw.netRttMs, 45);
  assert.equal(hw.batteryPct, 82);
  assert.equal(hw.batteryCharging, true);

  // Pure hardwareHints coverage: Brave detection, iOS model inference, platform versions, CPU arch
  assert.deepEqual(parseBrowserInfo('Mozilla/5.0 Chrome/131.0', { brave: {} }, ''), {
    browser: 'Brave',
    browserVersion: '131.0',
  });
  assert.deepEqual(parseBrowserInfo('Mozilla/5.0 Chrome/131.0', {}, 'Brave'), {
    browser: 'Brave',
    browserVersion: '131.0',
  });
  assert.deepEqual(parseBrowserInfo('Mozilla/5.0 Version/18.1 Safari/605', null, ''), {
    browser: 'Safari',
    browserVersion: '18.1',
  });
  assert.deepEqual(parseBrowserInfo('', { brave: {} }, ''), { browser: 'Brave', browserVersion: '' });
  assert.deepEqual(parsePlatformInfo('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1)'), {
    platform: 'iOS',
    platformVersion: '18.1',
  });
  assert.deepEqual(parsePlatformInfo('Mozilla/5.0 (Linux; Android)'), {
    platform: 'Android',
    platformVersion: '',
  });
  assert.deepEqual(parsePlatformInfo('Mozilla/5.0 (iPad)'), { platform: 'iOS', platformVersion: '' });
  assert.deepEqual(parsePlatformInfo('Mozilla/5.0 (Macintosh; Mac OS X 15_1)'), {
    platform: 'macOS',
    platformVersion: '15.1',
  });
  assert.equal(inferAppleDeviceModel(393, 852, 3, 'iOS'), 'iPhone 14 Pro/15/16');
  assert.equal(inferAppleDeviceModel(820, 1180, 2, 'iOS'), 'iPad (820x1180@2x)');
  assert.equal(inferAppleDeviceModel(360, 780, 3, 'iOS'), 'iPhone (360x780@3x)');
  assert.equal(inferAppleDeviceModel(0, 0, 1, 'iOS'), '');
  assert.equal(inferAppleDeviceModel(393, 852, 3, 'Android'), '');
  assert.equal(formatCpuArch('x86', '64'), 'x86_64');
  assert.equal(formatCpuArch('riscv', '64'), 'riscv_64');
  assert.equal(formatCpuArch('arm', ''), 'arm');
  assert.equal(formatCpuArch('', '64'), '');

  // Fallback without debug ext & browser/platform/tablet parsing branches
  const uaCases = [
    ['Mozilla/5.0 (Windows NT 10.0) Edg/130', 'Edge', 'Windows'],
    ['Mozilla/5.0 (Linux) OPR/110', 'Opera', 'Linux'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) FxiOS/120', 'Firefox', 'iOS'],
    ['Mozilla/5.0 (Linux; Android 14) SamsungBrowser/25', 'Samsung', 'Android'],
    ['CustomAgent/1.0', 'Other', 'Other'],
    ['', 'unknown', 'unknown'],
  ];
  for (const [ua, browser, platform] of uaCases) {
    const h = detectHardwareProfile({
      renderer: null,
      postfx: null,
      win: {
        innerWidth: 768,
        innerHeight: 1024,
        screen: { width: 768, height: 1024 },
        matchMedia: () => ({ matches: true }),
      },
      nav: { userAgent: ua },
    });
    assert.equal(h.browser, browser);
    assert.equal(h.platform, platform);
    assert.equal(h.deviceType, 'tablet');
    assert.equal(h.orientation, 'portrait');
  }

  const deskEnv = makeEnv({ coarse: false, ua: 'Mozilla/5.0 (Macintosh; Mac OS X) Safari/605' });
  const hwDesk = detectHardwareProfile({
    renderer: makeMockRenderer({ withDebugExt: false, withTimer: false }),
    postfx: null,
    win: deskEnv.win,
    nav: { userAgent: deskEnv.nav.userAgent },
  });
  assert.equal(hwDesk.deviceType, 'desktop');
  assert.equal(hwDesk.gpuRenderer, 'WebKit WebGL');
  assert.equal(hwDesk.browser, 'Safari');
  assert.equal(hwDesk.platform, 'macOS');
  await enrichHighEntropyHints(hwDesk, {});
});

test('createSessionTelemetry records gameplay lifecycle, flushes beacons, handles errors and opt-out', async () => {
  const env = makeEnv({ coarse: true });
  const renderer = makeMockRenderer();
  const postfx = {
    getInternalSize: () => ({ width: 548, height: 254 }),
    gpuTimesMs: { scene: 3.2, bloom: 0.8, grade: 0.5 },
  };
  const sound = {
    getStats: () => ({ state: 'running', sampleRate: 48000, latencyMs: 14.2, peakVoices: 11, droppedVoices: 0 }),
  };
  const state = {
    fsm: createFsmState(),
    attractMode: true,
    started: false,
    level: 1,
    score: 0,
    touchX: 0,
    touchY: 0,
    padX: 0,
    padY: 0,
    runStats: { enemiesKilled: 0, bossesDefeated: 0, deaths: 0 },
  };
  const settings = { ...defaultSettings, preset: 'MOBILE', resScale: 65, telemetry: true };
  const splash = { marks: { gfxStartMs: 50, gfxEndMs: 540, menuRevealedMs: 2800, wave2CompileEndMs: 3900 } };

  const tel = createSessionTelemetry({
    state,
    settings,
    renderer,
    postfx,
    sound,
    splash,
    urlParams: new URLSearchParams('ref=alex'),
    getVersionInfo: () => ({ version: '0.5.0', commitShort: '3cb47f7', releaseId: '20261126T170000Z' }),
    win: env.win,
    doc: env.doc,
    nav: env.nav,
    perf: env.perf,
    fetchFn: env.fetchFn,
  });

  assert.equal(tel.isEnabled(), true);
  assert.equal(tel.sessionId, 'sess_test_12345678');

  // Attract-mode frames before Play
  tel.recordFrame(16.7, { lastSimCpuMs: 0.9, lastPrepCpuMs: 0.7, lastSubCpuMs: 1.0 });
  const attractPayload = tel.buildPayload('boot_ready');
  assert.equal(attractPayload.perf.scope, 'attract');
  assert.equal(attractPayload.session.lastOutcome, 'ATTRACT_ONLY');
  assert.equal(attractPayload.ref, 'alex');
  assert.deepEqual(attractPayload.build, {
    appVersion: '0.5.0',
    gitSha: '3cb47f7',
    releaseId: '20261126T170000Z',
  });

  // Start real run + simulate gameplay, dynamic resScale drop, sector advance, photo mode, game_over, victory
  tel.noteBootReady();
  tel.noteRunStart({ retry: false, isTouch: true });
  tel.noteRunStart({ retry: true, isTouch: false });
  tel.noteInputMode('touch');
  tel.noteInputMode('keyboard');
  tel.noteInputMode('gamepad');
  tel.noteUiOpen('photo');
  tel.noteUiOpen('settings');
  state.attractMode = false;
  state.started = true;
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  state.score = 12450;
  state.touchX = 0.5;
  state.padX = 0.25;
  state.runStats.enemiesKilled = 14;

  for (let i = 0; i < 10; i++) {
    env.advanceMs(16.7);
    tel.recordFrame(16.7, { lastSimCpuMs: 1.1, lastPrepCpuMs: 0.8, lastSubCpuMs: 1.2 });
  }
  settings.resScale = 60;
  env.advanceMs(60);
  tel.recordFrame(60, { lastSimCpuMs: 2.4, lastPrepCpuMs: 1.0, lastSubCpuMs: 1.5 });

  // Advance to sector 2 (triggers milestone flush)
  env.advanceMs(2000);
  state.level = 2;
  tel.recordFrame(16.7, { lastSimCpuMs: 1.0, lastPrepCpuMs: 0.8, lastSubCpuMs: 1.1 });

  // Open photo mode, hit GAME_OVER, then VICTORY
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);
  tel.recordFrame(16.7, { lastSimCpuMs: 0.2, lastPrepCpuMs: 0.5, lastSubCpuMs: 0.8 });
  forceGameState(state, GAME_STATE.GAME_OVER);
  tel.recordFrame(16.7, { lastSimCpuMs: 0.2, lastPrepCpuMs: 0.5, lastSubCpuMs: 0.8 });
  forceGameState(state, GAME_STATE.VICTORY);
  tel.recordFrame(16.7, { lastSimCpuMs: 0.2, lastPrepCpuMs: 0.5, lastSubCpuMs: 0.8 });

  // Simulate error, webgl context lost, visibility hidden, pagehide
  env.win.dispatch('keydown');
  env.win.dispatch('error', { message: 'boom test' });
  env.win.dispatch('unhandledrejection', { reason: new Error('rej') });
  renderer.domElement.dispatch('webglcontextlost');
  env.doc.visibilityState = 'hidden';
  env.doc.dispatch('visibilitychange');
  env.win.dispatch('pagehide');

  const finalPayload = tel.buildPayload('final');
  assert.equal(finalPayload.perf.scope, 'gameplay');
  assert.equal(finalPayload.perf.frames, 12);
  assert.equal(finalPayload.perf.spikes50ms, 1);
  assert.equal(finalPayload.config.resScaleMin, 60);
  assert.equal(finalPayload.config.resScaleDrops, 1);
  assert.equal(finalPayload.session.runsStarted, 1);
  assert.equal(finalPayload.session.retries, 1);
  assert.equal(finalPayload.session.maxLevel, 2);
  assert.equal(finalPayload.session.bestScore, 12450);
  assert.equal(finalPayload.session.lastOutcome, 'VICTORY');
  assert.equal(finalPayload.session.photoOpened, 2);
  assert.equal(finalPayload.session.settingsOpened, 1);
  assert.ok(finalPayload.session.inputs.includes('touch'));
  assert.ok(finalPayload.session.inputs.includes('keyboard'));
  assert.ok(finalPayload.session.inputs.includes('gamepad'));
  assert.equal(finalPayload.errors.jsErrors, 2);
  assert.equal(finalPayload.errors.webglContextLost, 1);
  assert.equal(finalPayload.errors.lastError, 'boom test');
  assert.ok(tel.getBeaconsSent() >= 4);

  // Throttled non-forced flush returns false
  assert.equal(tel.flush('throttled'), false);

  // Fallback to fetch when sendBeacon returns false (same-origin for WAF cookie parity)
  env.nav.sendBeacon = () => false;
  env.advanceMs(3000);
  assert.equal(tel.flush('fallback_fetch'), true);
  assert.equal(env.fetched.length, 1);
  assert.equal(env.fetched[0].init.credentials, 'same-origin');

  // Fallback sessionId without crypto.randomUUID + disabled env path
  const noCryptoEnv = makeEnv({ host: 'localhost', coarse: false });
  noCryptoEnv.win.crypto = {};
  const disabledTel = createSessionTelemetry({
    state,
    settings,
    renderer,
    postfx: { gpuTimesMs: { scene: null, bloom: null, grade: null } },
    win: noCryptoEnv.win,
    doc: noCryptoEnv.doc,
    nav: noCryptoEnv.nav,
  });
  assert.equal(disabledTel.isEnabled(), false);
  assert.ok(disabledTel.sessionId.startsWith('ib_'));
  disabledTel.recordFrame(16.7, {});
  disabledTel.noteBootReady();
  disabledTel.dispose();

  // Opt-out disables subsequent flushes
  settings.telemetry = false;
  assert.equal(tel.isEnabled(), false);
  assert.equal(tel.flush('ignored', { force: true }), false);

  tel.dispose();
});

test('createSessionTelemetry fires delayed boot_ready timer and handles no-transport fallback', async (t) => {
  const env = makeEnv({ coarse: false });
  const state = { fsm: createFsmState(), attractMode: true, started: false, level: 1, score: 0 };
  const settings = { ...defaultSettings, telemetry: true };
  const tel = createSessionTelemetry({
    state,
    settings,
    renderer: makeMockRenderer(),
    postfx: { gpuTimesMs: { scene: null, bloom: null, grade: null } },
    sound: null,
    bootDelayMs: 5,
    win: env.win,
    doc: env.doc,
    nav: env.nav,
    perf: env.perf,
    fetchFn: null,
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    tel.noteBootReady();
    t.mock.timers.tick(25);
    await flushMicrotasks();
  } finally {
    t.mock.timers.reset();
  }
  assert.equal(tel.getBeaconsSent(), 1);
  assert.equal(tel.buildPayload('no_audio').audio, null);

  // Schedule boot timer and cancel via dispose()
  tel.noteBootReady();
  tel.dispose();

  // No sendBeacon & no fetchFn returns false cleanly
  env.nav.sendBeacon = null;
  assert.equal(tel.flush('no_transport', { force: true }), false);

  // Error resilience: throwing WebGL getExtension, throwing sendBeacon, rejecting fetch & hints
  const throwingGl = {
    getExtension: () => {
      throw new Error('gl_err');
    },
    getParameter: () => 0,
  };
  const errHw = detectHardwareProfile({
    renderer: { getContext: () => throwingGl },
    postfx: null,
    win: env.win,
    nav: {
      userAgent: 'Mozilla/5.0 Chrome/120',
      userAgentData: {
        getHighEntropyValues: () => Promise.reject(new Error('denied')),
      },
    },
  });
  await enrichHighEntropyHints(errHw, {
    userAgentData: { getHighEntropyValues: () => Promise.reject(new Error('denied')) },
  });
  assert.equal(errHw.gpuRenderer, '');

  const throwEnv = makeEnv({ host: '2026-pydbsrt.fr' });
  throwEnv.nav.sendBeacon = () => {
    throw new Error('beacon_err');
  };
  const telThrow = createSessionTelemetry({
    state,
    settings: { ...defaultSettings, telemetry: true },
    renderer: { getContext: () => throwingGl, domElement: null },
    postfx: { gpuTimesMs: { scene: 1.5, bloom: null, grade: null } },
    win: throwEnv.win,
    doc: throwEnv.doc,
    nav: throwEnv.nav,
    perf: null,
    fetchFn: () => Promise.reject(new Error('net_err')),
  });
  assert.equal(telThrow.flush('err_fallback', { force: true }), true);
  throwEnv.win.dispatch('error', {});
  throwEnv.win.dispatch('unhandledrejection', {});
  telThrow.dispose();
});

test('telemetry_report CLI queries, summarizes, and formats SQLite sessions cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-tel-test-'));
  const dbPath = path.join(tmpDir, 'telemetry.sqlite');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE sessions (
        session_id TEXT PRIMARY KEY, last_seen_at TEXT, ref TEXT, device_type TEXT,
        platform TEXT, device_model TEXT, gpu_renderer TEXT, preset_current TEXT,
        res_scale_min INTEGER, boot_menu_ms REAL, frames INTEGER, fps_avg REAL,
        fps_low1 REAL, spikes_50ms INTEGER, playing_sec REAL, runs_started INTEGER,
        max_level INTEGER, last_outcome TEXT, audio_dropped_voices INTEGER,
        js_errors INTEGER, webgl_context_lost INTEGER,
        app_version TEXT, git_sha TEXT, release_id TEXT
      );
    `);
    const nowIso = new Date().toISOString().slice(0, 19) + 'Z';
    const ins = db.prepare(`
      INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    ins.run(
      's1',
      nowIso,
      'alex',
      'mobile',
      'Android',
      'Pixel 8',
      'Mali-G715',
      'MOBILE',
      65,
      2900,
      1800,
      58.4,
      44.2,
      2,
      125.0,
      2,
      2,
      'GAME_OVER',
      0,
      0,
      0,
      '0.5.0',
      '3cb47f7',
      '20261126T170000Z'
    );
    ins.run(
      's2',
      nowIso,
      '',
      'desktop',
      'Linux',
      '',
      'Intel Iris Xe',
      'HIGH',
      100,
      1100,
      3600,
      60.0,
      56.8,
      0,
      210.0,
      1,
      3,
      'VICTORY',
      0,
      0,
      0,
      '0.5.1',
      'abc1234',
      '20261126T180000Z'
    );
    db.close();

    const all = queryTelemetrySessions(dbPath, { days: 7 });
    assert.equal(all.length, 2);
    const onlyAlex = queryTelemetrySessions(dbPath, { days: 7, ref: 'alex', device: 'mobile', ver: '0.5.0' });
    assert.equal(onlyAlex.length, 1);

    const summary = summarizeTelemetrySessions(all);
    assert.equal(summary.kpis.sessions, 2);
    assert.equal(summary.kpis.mobile, 1);
    assert.equal(summary.kpis.desktop, 1);
    assert.equal(summary.hardware.length, 2);
    assert.equal(summary.versions.length, 2);

    const txt = formatTelemetryReport(all, summary);
    assert.match(txt, /IRON BASTION TELEMETRY REPORT/);
    assert.match(txt, /BUILD \/ VERSION BREAKDOWN/);
    assert.match(txt, /v0\.5\.0/);
    assert.match(txt, /Mali-G715/);
    assert.match(txt, /Intel Iris Xe/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('telemetry captures GPU profile and AA/bloom/GI/water config fields and migration 005 applies cleanly', async () => {
  const env = makeEnv({ coarse: true });
  const renderer = makeMockRenderer({ withDebugExt: true, withTimer: false });
  const postfx = {
    getInternalSize: () => ({ width: 1102, height: 419 }),
    getGpuProfile: () => ({
      id: 'TBDR_MOBILE',
      architecture: 'tbdr',
      source: 'renderer',
      hasMultisampledRTT: false,
      policy: { maxAnisotropy: 1 },
    }),
    getEffectiveMsaa: () => 0,
    getBloomMode: () => 'kawase',
    gpuTimesMs: { scene: null, bloom: null, grade: null },
  };
  const settings = {
    telemetry: true,
    preset: 'HIGH',
    resScale: 100,
    dprCap: '1.35',
    msaa: 0,
    fxaa: true,
    specularAA: true,
    giMode: 2,
    waterReflectionMode: 2,
    staticShadowMode: 2,
    fpsFloor: 60,
    autoFire: true,
  };
  const tel = createSessionTelemetry({
    state: { fsm: { current: 'ATTRACT' } },
    settings,
    renderer,
    postfx,
    win: env.win,
    nav: env.nav,
    doc: env.doc,
    urlParams: new URLSearchParams('ref=qa'),
  });
  const payload = tel.buildPayload('test');
  assert.match(payload.writeKey, /^[a-zA-Z0-9_-]{16,64}$/, 'Session payload must include a valid writeKey');
  assert.equal(payload.hardware.gpuProfileId, 'TBDR_MOBILE');
  assert.equal(payload.hardware.gpuProfileArch, 'tbdr');
  assert.equal(payload.hardware.gpuProfileSource, 'renderer');
  assert.equal(payload.hardware.hasMultisampledRtt, false);
  assert.equal(payload.config.effectiveMsaa, 0);
  assert.equal(payload.config.fxaa, true);
  assert.equal(payload.config.specularAA, true);
  assert.equal(payload.config.bloomMode, 'kawase');
  assert.equal(payload.config.anisoActive, 1);
  assert.equal(payload.config.giMode, 2);
  assert.equal(payload.config.waterReflMode, 2);

  // Verify SQLite migrations 001..005 apply cleanly end-to-end
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const migDir = path.resolve(process.cwd(), 'api/migrations');
  const files = fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of files) {
    db.exec(fs.readFileSync(path.join(migDir, f), 'utf8'));
  }
  const cols = db
    .prepare('PRAGMA table_info(sessions)')
    .all()
    .map((r) => r.name);
  for (const col of [
    'gpu_profile_id',
    'gpu_profile_arch',
    'gpu_profile_source',
    'has_multisampled_rtt',
    'effective_msaa',
    'fxaa',
    'specular_aa',
    'bloom_mode',
    'aniso_active',
    'gi_mode',
    'water_refl_mode',
    'write_key_hash',
  ]) {
    assert.ok(cols.includes(col), `Expected migration column ${col}`);
  }
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((r) => r.name);
  assert.ok(tables.includes('dash_sessions'), 'Expected migration 006 dash_sessions table');
  assert.ok(tables.includes('replays'), 'Expected migration 007 replays table');
  const replayCols = db
    .prepare('PRAGMA table_info(replays)')
    .all()
    .map((r) => r.name);
  for (const col of [
    'id',
    'run_id',
    'session_id',
    'player_hash',
    'sha256',
    'file_relpath',
    'size_bytes',
    'app_version',
    'sim_version',
    'sector_id',
    'score',
    'duration_ms',
    'gpu_profile',
    'created_at',
    'expires_at',
  ]) {
    assert.ok(replayCols.includes(col), `Expected migration 007 replays.${col} column`);
  }
  for (const col of [
    'run_mode',
    'transition_valid',
    'transition_masks',
    'skipped_ticks',
    'debug_jump_ticks',
    'transition_anomalies',
  ]) {
    assert.ok(replayCols.includes(col), `Expected migration 009 replays.${col} column`);
  }
  for (const col of [
    'transition_masks',
    'transition_anomalies',
    'skipped_transitions',
    'last_transition_anomaly',
  ]) {
    assert.ok(cols.includes(col), `Expected migration 009 sessions.${col} column`);
  }
  const rateCols = db
    .prepare('PRAGMA table_info(rate_limit)')
    .all()
    .map((r) => r.name);
  assert.ok(rateCols.includes('expires_at'), 'Expected migration 006 rate_limit.expires_at column');

  // Invariant: IB_LATEST_SCHEMA_VERSION in api/src/migrator.php MUST match max migration file number
  const maxMigVer = Math.max(...files.map((f) => Number.parseInt(f.slice(0, 3), 10)));
  const migratorSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/src/migrator.php'), 'utf8');
  const mConst = migratorSrc.match(/const\s+IB_LATEST_SCHEMA_VERSION\s*=\s*(\d+)\s*;/);
  assert.ok(mConst, 'IB_LATEST_SCHEMA_VERSION constant missing in api/src/migrator.php');
  assert.equal(
    Number.parseInt(mConst[1], 10),
    maxMigVer,
    `IB_LATEST_SCHEMA_VERSION (${mConst[1]}) must match highest migration (${maxMigVer})`
  );
  db.close();
});

test('createSessionTelemetry excludes replay playback sessions from gameplay metrics, inputs, and outcomes', () => {
  const env = makeEnv({ coarse: false });
  const renderer = makeMockRenderer();
  const postfx = {
    getInternalSize: () => ({ width: 1280, height: 720 }),
    gpuTimesMs: { scene: 2.0, bloom: 0.5, grade: 0.3 },
  };
  const state = {
    fsm: createFsmState(),
    attractMode: false,
    started: true,
    level: 1,
    score: 2200,
    touchX: 0.4,
    touchY: 0,
    padX: 0.3,
    padY: 0,
    runStats: { enemiesKilled: 12, bossesDefeated: 1, deaths: 1 },
  };
  forceSessionState(state, SESSION_STATE.REPLAY_PLAY);
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const tel = createSessionTelemetry({
    state,
    settings: { ...defaultSettings, telemetry: true },
    renderer,
    postfx,
    win: env.win,
    doc: env.doc,
    nav: env.nav,
    perf: env.perf,
    fetchFn: env.fetchFn,
  });

  // Watch replay across corridor, photo mode (entered from replay), GAME_OVER, and VICTORY
  for (let i = 0; i < 30; i++) {
    env.advanceMs(16.7);
    tel.recordFrame(16.7, { lastSimCpuMs: 0.5, lastPrepCpuMs: 0.4, lastSubCpuMs: 0.6 });
  }
  env.win.dispatch('keydown');

  forceSessionState(state, SESSION_STATE.PHOTO_INSPECT, { returnSession: SESSION_STATE.REPLAY_PLAY });
  tel.recordFrame(16.7, { lastSimCpuMs: 0.2, lastPrepCpuMs: 0.3, lastSubCpuMs: 0.4 });

  forceSessionState(state, SESSION_STATE.REPLAY_PLAY);
  forceGameState(state, GAME_STATE.GAME_OVER);
  tel.recordFrame(16.7, { lastSimCpuMs: 0.2, lastPrepCpuMs: 0.3, lastSubCpuMs: 0.4 });
  forceGameState(state, GAME_STATE.VICTORY);
  tel.recordFrame(16.7, { lastSimCpuMs: 0.2, lastPrepCpuMs: 0.3, lastSubCpuMs: 0.4 });

  const replayOnlyPayload = tel.buildPayload('hidden');
  assert.equal(replayOnlyPayload.perf.scope, 'attract', 'Replay playback must not claim gameplay perf scope');
  assert.equal(replayOnlyPayload.session.playingSec, 0, 'Replay playback must not add playingSec');
  assert.equal(replayOnlyPayload.session.runsStarted, 0);
  assert.equal(replayOnlyPayload.session.bestScore, 0);
  assert.equal(replayOnlyPayload.session.lastScore, 0);
  assert.equal(replayOnlyPayload.session.maxLevel, 0);
  assert.equal(replayOnlyPayload.session.maxPhase, 0);
  assert.equal(replayOnlyPayload.session.lastOutcome, 'ATTRACT_ONLY');
  assert.deepEqual(replayOnlyPayload.session.inputs, []);
  assert.equal(replayOnlyPayload.session.enemiesKilled, 0);
  assert.equal(replayOnlyPayload.session.bossesDefeated, 0);
  assert.equal(replayOnlyPayload.session.deaths, 0);
  assert.equal(tel.getBeaconsSent(), 0, 'Replay GAME_OVER/VICTORY must not fire gameplay milestone beacons');

  // Now play a real live mission, then watch another replay — live stats must remain uncontaminated
  forceSessionState(state, SESSION_STATE.LIVE_PLAY);
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  tel.noteRunStart({ retry: false, isTouch: false });
  state.score = 500;
  state.touchX = 0;
  state.padX = 0;
  state.runStats = { enemiesKilled: 4, bossesDefeated: 0, deaths: 0 };
  for (let i = 0; i < 10; i++) {
    env.advanceMs(16.7);
    tel.recordFrame(16.7, { lastSimCpuMs: 0.6, lastPrepCpuMs: 0.5, lastSubCpuMs: 0.7 });
  }
  env.win.dispatch('keydown');

  forceSessionState(state, SESSION_STATE.REPLAY_PLAY);
  state.score = 99999;
  state.level = 3;
  state.runStats = { enemiesKilled: 50, bossesDefeated: 3, deaths: 2 };
  forceGameState(state, GAME_STATE.VICTORY);
  tel.recordFrame(16.7, { lastSimCpuMs: 0.2, lastPrepCpuMs: 0.3, lastSubCpuMs: 0.4 });

  const afterLiveAndReplay = tel.buildPayload('final');
  assert.equal(afterLiveAndReplay.perf.scope, 'gameplay');
  assert.equal(afterLiveAndReplay.session.runsStarted, 1);
  assert.equal(afterLiveAndReplay.session.bestScore, 500);
  assert.equal(afterLiveAndReplay.session.maxLevel, 1);
  assert.equal(afterLiveAndReplay.session.enemiesKilled, 4);
  assert.equal(afterLiveAndReplay.session.bossesDefeated, 0);
  assert.equal(afterLiveAndReplay.session.deaths, 0);
  assert.equal(afterLiveAndReplay.session.lastOutcome, 'PLAYING');
  assert.deepEqual(afterLiveAndReplay.session.inputs, ['keyboard']);
  tel.dispose();
});

test('createSessionTelemetry calcGpuMs sums offscreen with scene+bloom+grade and tStr rejects objects', () => {
  const env = makeEnv({ coarse: false });
  const renderer = makeMockRenderer();
  const postfx = {
    getInternalSize: () => ({ width: 1280, height: 720 }),
    gpuTimesMs: { offscreen: 1.25, scene: 2.0, bloom: 0.5, grade: 0.25 },
  };
  const state = {
    fsm: createFsmState(),
    attractMode: false,
    started: true,
    level: 1,
    score: 0,
    runStats: { enemiesKilled: 0, bossesDefeated: 0, deaths: 0 },
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const tel = createSessionTelemetry({
    state,
    settings: { ...defaultSettings, preset: 'HIGH', telemetry: true, dprCap: /** @type {any} */ ({ bad: true }) },
    renderer,
    postfx,
    sound: null,
    win: env.win,
    doc: env.doc,
    nav: env.nav,
    perf: env.perf,
    fetchFn: env.fetchFn,
  });
  tel.recordFrame(16.7, { lastSimCpuMs: 0.5, lastPrepCpuMs: 0.5, lastSubCpuMs: 0.5 });
  const payload = tel.buildPayload('milestone');
  assert.equal(payload.perf.gpuAvgMs, 4);
  assert.equal(payload.config.dprCap, '');
  tel.dispose();
});
