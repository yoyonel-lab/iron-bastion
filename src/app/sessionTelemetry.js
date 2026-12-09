import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { SESSION_STATE, getSessionCaps } from '../core/sessionFsm.js';
import { isCoarsePointer } from '../core/device.js';
import { createPerfAccumulator, summarizeBootMetrics } from '../core/telemetryHistogram.js';
import {
  parseBrowserInfo,
  parsePlatformInfo,
  inferAppleDeviceModel,
  formatCpuArch,
} from '../core/hardwareHints.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '']);
const REF_PATTERN = /^[a-zA-Z0-9_-]{1,24}$/;
const MIN_BEACON_INTERVAL_MS = 1500;
const BOOT_FLUSH_DELAY_MS = 1800;

function truncate(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function randomHexToken(byteLen, cryptoObj = globalThis.crypto) {
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const bytes = new Uint8Array(byteLen);
    cryptoObj.getRandomValues(bytes);
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
    return out;
  }
  const ts = Date.now().toString(36);
  const r1 = Math.floor(Math.random() * 1e12).toString(36);
  const r2 = Math.floor(Math.random() * 1e12).toString(36);
  return `ib_${ts}_${r1}${r2}`.slice(0, Math.max(16, byteLen * 2));
}

function generateSessionId(cryptoObj = globalThis.crypto) {
  if (typeof cryptoObj?.randomUUID === 'function') return cryptoObj.randomUUID();
  return `ib_${randomHexToken(12, cryptoObj)}`.slice(0, 32);
}

/** Sanitizes the optional `?ref=<tag>` URL parameter used to label test cohorts. */
export function sanitizeRefTag(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim();
  return REF_PATTERN.test(cleaned) ? cleaned : '';
}

/** Determines whether anonymous telemetry should run in this browsing context. */
export function shouldEnableTelemetry({
  settings,
  win = globalThis.window,
  nav = globalThis.navigator,
  urlParams = null,
} = {}) {
  if (settings?.telemetry === false) return false;
  if (urlParams?.get?.('noTelemetry') === '1') return false;
  if (urlParams?.get?.('capture') === '1' || urlParams?.get?.('replay') || urlParams?.get?.('reveal')) {
    return false;
  }
  const forced = urlParams?.get?.('telemetry') === '1';
  if (nav?.webdriver && !forced) return false;
  if (forced) return true;
  const proto = win?.location?.protocol ?? '';
  const host = (win?.location?.hostname ?? '').toLowerCase();
  if (proto === 'file:' || LOCAL_HOSTS.has(host)) return false;
  return true;
}

function resolveDeviceType(win, nav) {
  const coarse = isCoarsePointer(win);
  const uaMobile = Boolean(nav?.userAgentData?.mobile) || /Mobile|Android|iPhone/i.test(nav?.userAgent || '');
  const minSide = Math.min(win?.screen?.width || 0, win?.screen?.height || 0);
  if (coarse || uaMobile) return minSide >= 600 ? 'tablet' : 'mobile';
  return 'desktop';
}

function readWebGlProfile(renderer) {
  const gl = renderer?.getContext?.();
  const profile = {
    gpuVendor: '',
    gpuRenderer: '',
    hasGpuTimer: false,
    hasParallelCompile: false,
    maxTextureSize: 0,
    glMaxSamples: 0,
    glAnisoMax: 0,
    glFloatRt: false,
  };
  if (!gl) return profile;
  try {
    const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
    if (dbg) {
      profile.gpuVendor = truncate(String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || ''), 80);
      profile.gpuRenderer = truncate(String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || ''), 120);
    }
    if (!profile.gpuRenderer) profile.gpuRenderer = truncate(String(gl.getParameter(gl.RENDERER) || ''), 120);
    if (!profile.gpuVendor) profile.gpuVendor = truncate(String(gl.getParameter(gl.VENDOR) || ''), 80);
    profile.hasGpuTimer = Boolean(gl.getExtension?.('EXT_disjoint_timer_query_webgl2'));
    profile.hasParallelCompile = Boolean(gl.getExtension?.('KHR_parallel_shader_compile'));
    profile.maxTextureSize = Number(gl.getParameter?.(gl.MAX_TEXTURE_SIZE)) || 0;
    profile.glMaxSamples = Number(gl.getParameter?.(gl.MAX_SAMPLES)) || 0;
    const aniso = gl.getExtension?.('EXT_texture_filter_anisotropic');
    if (aniso) profile.glAnisoMax = Number(gl.getParameter?.(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 0;
    profile.glFloatRt = Boolean(gl.getExtension?.('EXT_color_buffer_float'));
  } catch {}
  return profile;
}

/** Captures synchronous hardware, viewport, WebGL2, network, and browser capability metadata. */
export function detectHardwareProfile({
  renderer,
  postfx,
  win = globalThis.window,
  nav = globalThis.navigator,
} = {}) {
  const ua = typeof nav?.userAgent === 'string' ? nav.userAgent : '';
  const glInfo = readWebGlProfile(renderer);
  const gp = postfx?.getGpuProfile?.() || null;
  const fbo = postfx?.getInternalSize?.() || { width: 0, height: 0 };
  const vw = Math.round(win?.innerWidth || 0);
  const vh = Math.round(win?.innerHeight || 0);
  const sw = Math.round(win?.screen?.width || 0);
  const sh = Math.round(win?.screen?.height || 0);
  const dpr = Math.round((win?.devicePixelRatio || 1) * 100) / 100;
  const platFallback = parsePlatformInfo(ua);
  const platform = truncate(nav?.userAgentData?.platform || platFallback.platform, 40);
  const { browser, browserVersion } = parseBrowserInfo(ua, nav, glInfo.gpuRenderer);
  const conn = nav?.connection;
  return {
    ...glInfo,
    gpuProfileId: truncate(String(gp?.id || ''), 24),
    gpuProfileArch: truncate(String(gp?.architecture || ''), 16),
    gpuProfileSource: truncate(String(gp?.source || ''), 16),
    hasMultisampledRtt: Boolean(gp?.hasMultisampledRTT),
    deviceType: resolveDeviceType(win, nav),
    platform,
    platformVersion: truncate(platFallback.platformVersion, 24),
    deviceModel: inferAppleDeviceModel(sw, sh, dpr, platform),
    browser,
    browserVersion: truncate(browserVersion, 20),
    cpuArch: '',
    screenW: sw,
    screenH: sh,
    viewportW: vw,
    viewportH: vh,
    dpr,
    fboW: Math.round(fbo.width || 0),
    fboH: Math.round(fbo.height || 0),
    orientation: vh > vw ? 'portrait' : 'landscape',
    cpuCores: Number(nav?.hardwareConcurrency) || 0,
    deviceMemoryGb: Number(nav?.deviceMemory) || null,
    coarsePointer: isCoarsePointer(win),
    netType: truncate(String(conn?.effectiveType || ''), 12),
    netRttMs: typeof conn?.rtt === 'number' && Number.isFinite(conn.rtt) ? Math.round(conn.rtt) : null,
    batteryPct: null,
    batteryCharging: null,
    jsHeapMb: null,
  };
}

async function applyBatteryHints(profile, nav) {
  if (typeof nav?.getBattery !== 'function') return;
  try {
    const bat = await nav.getBattery();
    if (typeof bat?.level === 'number' && Number.isFinite(bat.level)) {
      profile.batteryPct = Math.round(bat.level * 100);
      profile.batteryCharging = Boolean(bat.charging);
    }
  } catch {}
}

/** Asynchronously enriches model/OS/CPU arch/battery via browser APIs when supported. */
export async function enrichHighEntropyHints(profile, nav = globalThis.navigator) {
  const fn = nav?.userAgentData?.getHighEntropyValues;
  if (typeof fn === 'function') {
    try {
      const hints = await fn.call(nav.userAgentData, [
        'model',
        'platform',
        'platformVersion',
        'architecture',
        'bitness',
      ]);
      if (hints?.model) profile.deviceModel = truncate(String(hints.model), 64);
      if (hints?.platform) profile.platform = truncate(String(hints.platform), 40);
      if (hints?.platformVersion) profile.platformVersion = truncate(String(hints.platformVersion), 24);
      const arch = formatCpuArch(hints?.architecture, hints?.bitness);
      if (arch) profile.cpuArch = truncate(arch, 20);
    } catch {}
  }
  await applyBatteryHints(profile, nav);
  return profile;
}

function readGpuFrameTotalMs(postfx) {
  const g = postfx?.gpuTimesMs;
  if (!g || g.scene === null || !Number.isFinite(g.scene)) return null;
  const bloom = g.bloom !== null && Number.isFinite(g.bloom) ? g.bloom : 0;
  const grade = g.grade !== null && Number.isFinite(g.grade) ? g.grade : 0;
  return g.scene + bloom + grade;
}

function readAudioSnapshot(sound) {
  const s = sound?.getStats?.();
  if (!s) return null;
  return {
    state: truncate(String(s.state || ''), 24),
    sampleRate: Number(s.sampleRate) || 0,
    latencyMs: Number(s.latencyMs) || 0,
    peakVoices: Number(s.peakVoices) || 0,
    droppedVoices: Number(s.droppedVoices) || 0,
  };
}

function isReplaySessionState(state) {
  const cur = state?.session?.current;
  if (!cur) return false;
  if (getSessionCaps(cur).isReplay) return true;
  return cur === SESSION_STATE.PHOTO_INSPECT && Boolean(getSessionCaps(state.session.returnSession).isReplay);
}

function isGameplayActive(state) {
  if (!state || state.attractMode || isReplaySessionState(state)) return false;
  const caps = getStateCaps(state.fsm?.current);
  return Boolean(caps.started && !caps.ended && !caps.simFrozen);
}

function sendJsonPayload(endpoint, jsonStr, nav, fetchFn) {
  try {
    if (typeof nav?.sendBeacon === 'function' && typeof Blob === 'function') {
      const ok = nav.sendBeacon(endpoint, new Blob([jsonStr], { type: 'application/json' }));
      if (ok) return true;
    }
  } catch {}
  if (typeof fetchFn === 'function') {
    try {
      fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: jsonStr,
        keepalive: true,
        credentials: 'same-origin',
      }).catch(() => {});
      return true;
    } catch {}
  }
  return false;
}

/**
 * Anonymous session profiling & gameplay telemetry collector.
 * Hot path (`recordFrame`) performs zero heap allocations; beacons fire only on lifecycle milestones.
 */
export function createSessionTelemetry({
  state,
  settings,
  renderer,
  postfx,
  sound = null,
  splash = null,
  urlParams = null,
  getVersionInfo = null,
  endpoint = './api/telemetry.php',
  bootDelayMs = BOOT_FLUSH_DELAY_MS,
  win = globalThis.window,
  doc = globalThis.document,
  nav = globalThis.navigator,
  perf = globalThis.performance,
  fetchFn = globalThis.fetch,
} = {}) {
  const allowedByEnv = shouldEnableTelemetry({ settings, win, nav, urlParams });
  const cryptoObj = win?.crypto || globalThis.crypto;
  const sessionId = generateSessionId(cryptoObj);
  const writeKey = randomHexToken(16, cryptoObj);
  const ref = sanitizeRefTag(urlParams?.get?.('ref') || '');
  const startedAtMs = perf?.now ? perf.now() : Date.now();
  const hardware = detectHardwareProfile({ renderer, postfx, win, nav });

  const playAcc = createPerfAccumulator();
  const menuAcc = createPerfAccumulator();

  let playingSec = 0;
  let runsStarted = 0;
  let retries = 0;
  let maxLevel = 0;
  let maxPhase = 0;
  let maxFsmState = GAME_STATE.TITLE;
  let bestScore = 0;
  let lastScore = 0;
  let lastOutcome = 'NONE';
  let firstPlayClickMs = null;
  let liveEnemiesKilled = 0;
  let liveBossesDefeated = 0;
  let liveDeaths = 0;

  const presetInit = truncate(String(settings?.preset || 'HIGH'), 24);
  const resScaleInit = Number(settings?.resScale) || 100;
  let resScaleMin = resScaleInit;
  let lastResScale = resScaleInit;
  let resScaleDrops = 0;

  let inputTouch = false;
  let inputKeyboard = false;
  let inputGamepad = false;
  let photoOpened = 0;
  let settingsOpened = 0;
  let jsErrors = 0;
  let webglContextLost = 0;
  let lastError = '';

  let prevFsm = state.fsm.current;
  let lastFlushMs = -MIN_BEACON_INTERVAL_MS;
  let beaconsSent = 0;
  let bootTimer = null;

  function nowMs() {
    return perf?.now ? perf.now() : Date.now();
  }

  function isActive() {
    return allowedByEnv && settings.telemetry !== false;
  }

  function noteInputMode(mode) {
    if (mode === 'touch') inputTouch = true;
    else if (mode === 'keyboard') inputKeyboard = true;
    else if (mode === 'gamepad') inputGamepad = true;
  }

  function noteUiOpen(kind) {
    if (kind === 'photo') photoOpened++;
    else if (kind === 'settings') settingsOpened++;
  }

  function noteRunStart({ retry = false, isTouch = false } = {}) {
    if (firstPlayClickMs === null) firstPlayClickMs = Math.round(nowMs() - startedAtMs);
    if (retry) retries++;
    else runsStarted++;
    if (isTouch) inputTouch = true;
    lastOutcome = 'PLAYING';
    if (bootTimer !== null) {
      clearTimeout(bootTimer);
      bootTimer = null;
      flush('run_start');
    }
  }

  function trackDynamicResScale() {
    const cur = Number(settings.resScale) || 100;
    if (cur < resScaleMin) resScaleMin = cur;
    if (cur < lastResScale) resScaleDrops++;
    lastResScale = cur;
  }

  function trackGameplayProgress(curFsm) {
    const lvl = Number(state.level) || 1;
    const ph = Number(state.fsm.activePhase) || 1;
    if (lvl > maxLevel) {
      const advanced = maxLevel > 0;
      maxLevel = lvl;
      if (advanced) flush('sector_advance');
    }
    if (lvl === maxLevel && ph > maxPhase) maxPhase = ph;
    maxFsmState = curFsm;
    const score = Math.round(Number(state.score) || 0);
    lastScore = score;
    if (score > bestScore) bestScore = score;

    if (state.touchX !== 0 || state.touchY !== 0) inputTouch = true;
    if (state.padX !== 0 || state.padY !== 0) inputGamepad = true;
    const rs = state.runStats;
    if (rs) {
      const kills = Number(rs.enemiesKilled) || 0;
      const bosses = Number(rs.bossesDefeated) || 0;
      const d = Number(rs.deaths) || 0;
      if (kills > liveEnemiesKilled) liveEnemiesKilled = kills;
      if (bosses > liveBossesDefeated) liveBossesDefeated = bosses;
      if (d > liveDeaths) liveDeaths = d;
    }
  }

  function detectFsmMilestones(curFsm) {
    if (curFsm === prevFsm) return;
    prevFsm = curFsm;
    if (curFsm === GAME_STATE.PAUSED_PHOTO) {
      photoOpened++;
      return;
    }
    if (state.attractMode || isReplaySessionState(state)) return;
    if (curFsm === GAME_STATE.GAME_OVER) {
      lastOutcome = 'GAME_OVER';
      flush('game_over', { force: true });
    } else if (curFsm === GAME_STATE.VICTORY) {
      lastOutcome = 'VICTORY';
      flush('victory', { force: true });
    }
  }

  function recordFrame(dtMs, loopStats) {
    if (!isActive()) return;
    const simMs = loopStats.lastSimCpuMs ?? 0;
    const prepMs = loopStats.lastPrepCpuMs ?? 0;
    const subMs = loopStats.lastSubCpuMs ?? 0;
    const gpuMs = readGpuFrameTotalMs(postfx);
    const calls = renderer?.info?.render?.calls ?? 0;
    const tris = renderer?.info?.render?.triangles ?? 0;

    const curFsm = state.fsm.current;
    if (isGameplayActive(state)) {
      if (dtMs > 0 && dtMs < 1000) playingSec += dtMs / 1000;
      playAcc.recordFrame(dtMs, simMs, prepMs, subMs, gpuMs, calls, tris);
      trackDynamicResScale();
      trackGameplayProgress(curFsm);
    } else {
      menuAcc.recordFrame(dtMs, simMs, prepMs, subMs, gpuMs, calls, tris);
    }
    detectFsmMilestones(curFsm);
  }

  function collectInputList() {
    const out = [];
    if (inputTouch) out.push('touch');
    if (inputKeyboard) out.push('keyboard');
    if (inputGamepad) out.push('gamepad');
    return out;
  }

  function buildPayload(reason = 'update') {
    const fbo = postfx?.getInternalSize?.();
    if (fbo && fbo.width > 0) {
      hardware.fboW = Math.round(fbo.width);
      hardware.fboH = Math.round(fbo.height);
    }
    const heapBytes = perf?.memory?.usedJSHeapSize;
    if (typeof heapBytes === 'number' && heapBytes > 0) {
      hardware.jsHeapMb = Math.round((heapBytes / (1024 * 1024)) * 10) / 10;
    }
    const usePlay = playAcc.getFrames() > 0;
    const perfSummary = usePlay ? playAcc.summarize() : menuAcc.summarize();
    const boot = summarizeBootMetrics(splash?.marks || win?.__BOOT_METRICS__);
    if (boot && firstPlayClickMs !== null) boot.firstPlayClickMs = firstPlayClickMs;
    const pageSec = Math.max(0, Math.round((nowMs() - startedAtMs) / 100) / 10);
    const ver = getVersionInfo?.() || null;
    const resolvedAppVer = ver?.version && ver.version !== 'dev' ? ver.version : '';

    return {
      v: 1,
      sessionId,
      writeKey,
      reason: truncate(String(reason), 24),
      ref,
      build: {
        appVersion: truncate(String(resolvedAppVer), 32),
        gitSha: truncate(String(ver?.commitShort || ''), 16),
        releaseId: truncate(String(ver?.releaseId || ''), 32),
      },
      hardware,
      config: {
        presetInit,
        presetCurrent: truncate(String(settings.preset || 'HIGH'), 24),
        resScaleInit,
        resScaleCurrent: Number(settings.resScale) || 100,
        resScaleMin,
        resScaleDrops,
        dprCap: truncate(String(settings.dprCap || '1.0'), 8),
        msaa: Number(settings.msaa) || 0,
        effectiveMsaa: postfx?.getEffectiveMsaa?.() ?? (Number(settings.msaa) || 0),
        fxaa: Boolean(settings.fxaa),
        specularAA: settings.specularAA !== false,
        bloomMode: truncate(String(postfx?.getBloomMode?.() || ''), 16),
        anisoActive: postfx?.getGpuProfile?.()?.policy?.maxAnisotropy ?? 1,
        giMode: Number(settings.giMode) || 0,
        waterReflMode: Number(settings.waterReflectionMode) || 0,
        shipReflMode: Number(settings.shipReflectionMode) || 0,
        staticShadowMode: Number(settings.staticShadowMode) || 0,
        fpsFloor: Number(settings.fpsFloor) || 0,
        fpsCap: Number(settings.fpsCap) || 0,
        autoFire: Boolean(settings.autoFire),
      },
      boot,
      perf: {
        scope: usePlay ? 'gameplay' : 'attract',
        ...perfSummary,
      },
      session: {
        pageSec,
        playingSec: Math.round(playingSec * 10) / 10,
        runsStarted,
        retries,
        maxLevel,
        maxPhase,
        maxFsmState: truncate(String(maxFsmState), 24),
        bestScore,
        lastScore,
        lastOutcome: runsStarted === 0 && retries === 0 ? 'ATTRACT_ONLY' : lastOutcome,
        inputs: collectInputList(),
        photoOpened,
        settingsOpened,
        enemiesKilled: liveEnemiesKilled,
        bossesDefeated: liveBossesDefeated,
        deaths: liveDeaths,
      },
      audio: readAudioSnapshot(sound),
      errors: {
        jsErrors,
        webglContextLost,
        lastError,
      },
    };
  }

  function flush(reason = 'update', { force = false } = {}) {
    if (!isActive()) return false;
    const t = nowMs();
    if (!force && t - lastFlushMs < MIN_BEACON_INTERVAL_MS) return false;
    lastFlushMs = t;
    const payload = buildPayload(reason);
    const ok = sendJsonPayload(endpoint, JSON.stringify(payload), nav, fetchFn);
    if (ok) beaconsSent++;
    return ok;
  }

  function noteBootReady() {
    if (!isActive()) return;
    enrichHighEntropyHints(hardware, nav).catch(() => {});
    if (bootTimer !== null) clearTimeout(bootTimer);
    bootTimer = setTimeout(() => {
      bootTimer = null;
      flush('boot_ready', { force: true });
    }, bootDelayMs);
  }

  const onVisibilityChange = () => {
    if (doc.visibilityState === 'hidden') flush('hidden', { force: true });
  };
  const onPageHide = () => flush('pagehide', { force: true });
  const onKeyDown = () => {
    if (!state.attractMode && !isReplaySessionState(state) && state.started) inputKeyboard = true;
  };
  const onWindowError = (ev) => {
    jsErrors++;
    if (!lastError) lastError = truncate(String(ev?.message || 'window_error'), 160);
  };
  const onUnhandledRejection = (ev) => {
    jsErrors++;
    if (!lastError) lastError = truncate(String(ev?.reason?.message || 'unhandled_rejection'), 160);
  };
  const onContextLost = () => {
    webglContextLost++;
    if (!lastError) lastError = 'webglcontextlost';
    flush('webgl_lost', { force: true });
  };

  if (allowedByEnv) {
    doc?.addEventListener?.('visibilitychange', onVisibilityChange);
    win?.addEventListener?.('pagehide', onPageHide);
    win?.addEventListener?.('keydown', onKeyDown, { passive: true });
    win?.addEventListener?.('error', onWindowError);
    win?.addEventListener?.('unhandledrejection', onUnhandledRejection);
    renderer?.domElement?.addEventListener?.('webglcontextlost', onContextLost);
  }

  function dispose() {
    if (bootTimer !== null) {
      clearTimeout(bootTimer);
      bootTimer = null;
    }
    doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
    win?.removeEventListener?.('pagehide', onPageHide);
    win?.removeEventListener?.('keydown', onKeyDown);
    win?.removeEventListener?.('error', onWindowError);
    win?.removeEventListener?.('unhandledrejection', onUnhandledRejection);
    renderer?.domElement?.removeEventListener?.('webglcontextlost', onContextLost);
  }

  function getUploadContext() {
    return {
      sessionId,
      writeKey,
      deviceType: hardware.deviceType || '',
      gpuProfile: hardware.gpuProfileId || '',
      telemetryActive: isActive(),
    };
  }

  return {
    sessionId,
    isEnabled: isActive,
    getUploadContext,
    recordFrame,
    noteBootReady,
    noteRunStart,
    noteInputMode,
    noteUiOpen,
    buildPayload,
    flush,
    dispose,
    getBeaconsSent: () => beaconsSent,
  };
}
