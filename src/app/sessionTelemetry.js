// @ts-check
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { auditTransitionLedger } from '../core/transitionContract.js';
import { SESSION_STATE, getSessionCaps } from '../core/sessionFsm.js';
import { isCoarsePointer } from '../core/device.js';
import { createPerfAccumulator, summarizeBootMetrics } from '../core/telemetryHistogram.js';
import {
  parseBrowserInfo,
  parsePlatformInfo,
  inferAppleDeviceModel,
  formatCpuArch,
} from '../core/hardwareHints.js';
import { randomHex } from '../core/replayFormat.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '']);
const REF_PATTERN = /^[a-zA-Z0-9_-]{1,24}$/;
/** Minimum elapsed time between non-forced telemetry beacons (ms). */
const MIN_BEACON_INTERVAL_MS = 1500;
/** Default delay after boot ready before sending the initial `boot_ready` beacon (ms). */
const DEFAULT_BOOT_DELAY_MS = 1800;
/** Upper dt bound counted toward active gameplay duration to exclude background tab pauses (ms). */
const MAX_PLAYING_FRAME_DT_MS = 1000;
/** Bytes per mebibyte conversion divisor for JS heap reporting. */
const BYTES_PER_MIB = 1048576;
/** Milliseconds per second conversion factor. */
const MS_PER_SEC = 1000;
/** Maximum length stored for `errors.lastError` (chars). */
const MAX_ERROR_MSG_LEN = 160;
/** Minimum short-edge screen dimension classifying a coarse-pointer device as `'tablet'` (px). */
const TABLET_MIN_SCREEN_PX = 600;
const num = (/** @type {any} */ v, fb = 0) => Number(v) || fb;
const trunc = (/** @type {any} */ v, /** @type {number} */ n) =>
  typeof v === 'string'
    ? v
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, n)
    : '';
const generateSessionId = (c = globalThis.crypto) =>
  typeof c?.randomUUID === 'function' ? c.randomUUID() : `ib_${randomHex(12, c)}`.slice(0, 32);

/**
 * Validates and trims an optional `?ref=` campaign/attribution tag (`[a-zA-Z0-9_-]{1,24}`).
 *
 * @param {any} raw Raw query string value.
 * @returns {string} Sanitized ref tag or `''`.
 */
export const sanitizeRefTag = (raw) => (typeof raw === 'string' && REF_PATTERN.test(raw.trim()) ? raw.trim() : '');

/**
 * Determines whether anonymous session telemetry is enabled for the current environment.
 * Respects user opt-out, disables during capture/replay/reveal/webdriver runs unless `?telemetry=1`,
 * and suppresses automatic beacons on `file:` or loopback hosts.
 *
 * @param {{ settings?: Record<string, any> | null, win?: any, nav?: any, urlParams?: URLSearchParams | null }} [opts] Environment descriptors.
 * @returns {boolean} `true` if telemetry collection/beacons are permitted.
 */
export function shouldEnableTelemetry({
  settings,
  win = globalThis.window,
  nav = globalThis.navigator,
  urlParams = null,
} = {}) {
  if (settings?.telemetry === false || urlParams?.get?.('noTelemetry') === '1') return false;
  if (urlParams?.get?.('capture') === '1' || urlParams?.get?.('replay') || urlParams?.get?.('reveal'))
    return false;
  const forced = urlParams?.get?.('telemetry') === '1';
  if (nav?.webdriver && !forced) return false;
  return (
    forced ||
    ((win?.location?.protocol ?? '') !== 'file:' &&
      !LOCAL_HOSTS.has((win?.location?.hostname ?? '').toLowerCase()))
  );
}

function readWebGlProfile(renderer) {
  const gl = renderer?.getContext?.();
  const p = {
    gpuVendor: '',
    gpuRenderer: '',
    hasGpuTimer: false,
    hasParallelCompile: false,
    maxTextureSize: 0,
    glMaxSamples: 0,
    glAnisoMax: 0,
    glFloatRt: false,
  };
  if (!gl) return p;
  try {
    const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
    if (dbg) {
      p.gpuVendor = trunc(String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || ''), 80);
      p.gpuRenderer = trunc(String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || ''), 120);
    }
    p.gpuRenderer ||= trunc(String(gl.getParameter(gl.RENDERER) || ''), 120);
    p.gpuVendor ||= trunc(String(gl.getParameter(gl.VENDOR) || ''), 80);
    p.hasGpuTimer = Boolean(gl.getExtension?.('EXT_disjoint_timer_query_webgl2'));
    p.hasParallelCompile = Boolean(gl.getExtension?.('KHR_parallel_shader_compile'));
    p.maxTextureSize = num(gl.getParameter?.(gl.MAX_TEXTURE_SIZE));
    p.glMaxSamples = num(gl.getParameter?.(gl.MAX_SAMPLES));
    const aniso = gl.getExtension?.('EXT_texture_filter_anisotropic');
    if (aniso) p.glAnisoMax = num(gl.getParameter?.(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT));
    p.glFloatRt = Boolean(gl.getExtension?.('EXT_color_buffer_float'));
  } catch {}
  return p;
}

/**
 * Collects synchronous WebGL2 capabilities, GPU profile classification, screen/viewport metrics,
 * UA/browser metadata, and network hints for the telemetry hardware payload.
 *
 * @param {{ renderer?: any, postfx?: any, win?: any, nav?: any }} [opts] Renderer and browser globals.
 * @returns {Record<string, any>} Mutable hardware profile object (later enriched asynchronously).
 */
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
  const [vw, vh, sw, sh] = [win?.innerWidth, win?.innerHeight, win?.screen?.width, win?.screen?.height].map((v) =>
    Math.round(v || 0)
  );
  const dpr = Math.round((win?.devicePixelRatio || 1) * 100) / 100;
  const plat = parsePlatformInfo(ua);
  const platform = trunc(nav?.userAgentData?.platform || plat.platform, 40);
  const { browser, browserVersion } = parseBrowserInfo(ua, nav, glInfo.gpuRenderer);
  const mobile = isCoarsePointer(win) || Boolean(nav?.userAgentData?.mobile) || /Mobile|Android|iPhone/i.test(ua);
  const conn = nav?.connection;
  return {
    ...glInfo,
    gpuProfileId: trunc(String(gp?.id || ''), 24),
    gpuProfileArch: trunc(String(gp?.architecture || ''), 16),
    gpuProfileSource: trunc(String(gp?.source || ''), 16),
    hasMultisampledRtt: Boolean(gp?.hasMultisampledRTT),
    deviceType: mobile ? (Math.min(sw, sh) >= TABLET_MIN_SCREEN_PX ? 'tablet' : 'mobile') : 'desktop',
    platform,
    platformVersion: trunc(plat.platformVersion, 24),
    deviceModel: inferAppleDeviceModel(sw, sh, dpr, platform),
    browser,
    browserVersion: trunc(browserVersion, 20),
    cpuArch: '',
    screenW: sw,
    screenH: sh,
    viewportW: vw,
    viewportH: vh,
    dpr,
    fboW: Math.round(fbo.width || 0),
    fboH: Math.round(fbo.height || 0),
    orientation: vh > vw ? 'portrait' : 'landscape',
    cpuCores: num(nav?.hardwareConcurrency),
    deviceMemoryGb: num(nav?.deviceMemory) || null,
    coarsePointer: isCoarsePointer(win),
    netType: trunc(String(conn?.effectiveType || ''), 12),
    netRttMs: typeof conn?.rtt === 'number' && Number.isFinite(conn.rtt) ? Math.round(conn.rtt) : null,
    /** @type {number | null} */
    batteryPct: null,
    /** @type {boolean | null} */
    batteryCharging: null,
    /** @type {number | null} */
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

/**
 * Asynchronously enriches `profile` with `navigator.userAgentData.getHighEntropyValues`
 * (`model`, `platform`, `platformVersion`, `cpuArch`) and `navigator.getBattery()` when available.
 *
 * @param {Record<string, any>} profile Mutable profile returned by `detectHardwareProfile`.
 * @param {any} [nav] Navigator object override.
 * @returns {Promise<Record<string, any>>} Enriched profile reference.
 */
export async function enrichHighEntropyHints(profile, nav = globalThis.navigator) {
  const fn = nav?.userAgentData?.getHighEntropyValues;
  if (typeof fn === 'function') {
    try {
      const h = await fn.call(nav.userAgentData, [
        'model',
        'platform',
        'platformVersion',
        'architecture',
        'bitness',
      ]);
      if (h?.model) profile.deviceModel = trunc(String(h.model), 64);
      if (h?.platform) profile.platform = trunc(String(h.platform), 40);
      if (h?.platformVersion) profile.platformVersion = trunc(String(h.platformVersion), 24);
      const arch = formatCpuArch(h?.architecture, h?.bitness);
      if (arch) profile.cpuArch = trunc(arch, 20);
    } catch {}
  }
  await applyBatteryHints(profile, nav);
  return profile;
}

const isReplaySession = (state) => {
  const cur = state?.session?.current;
  return Boolean(
    cur &&
    (getSessionCaps(cur).isReplay ||
      (cur === SESSION_STATE.PHOTO_INSPECT && getSessionCaps(state.session.returnSession).isReplay))
  );
};

function isGameplayActive(state) {
  if (!state || state.attractMode || isReplaySession(state)) return false;
  const c = getStateCaps(state.fsm?.current);
  return Boolean(c.started && !c.ended && !c.simFrozen);
}

const calcGpuMs = (g) =>
  !g || g.scene === null || !Number.isFinite(g.scene)
    ? null
    : g.scene + (Number.isFinite(g.bloom) ? g.bloom : 0) + (Number.isFinite(g.grade) ? g.grade : 0);

function sendJsonPayload(endpoint, jsonStr, nav, fetchFn) {
  try {
    if (
      typeof nav?.sendBeacon === 'function' &&
      typeof Blob === 'function' &&
      nav.sendBeacon(endpoint, new Blob([jsonStr], { type: 'application/json' }))
    )
      return true;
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
 * Creates the session telemetry collector tracking frame/GPU histograms (separating active gameplay
 * from attract/menu frames), gameplay milestones, transition anomalies, JS/WebGL errors, and
 * rate-limited `sendBeacon`/`keepalive` POST flushes to `api/telemetry.php`.
 *
 * @param {Record<string, any>} [cfg] Simulation state, settings, graphics, audio, splash, and transport overrides.
 * @returns {Record<string, any>} Session telemetry controller API.
 */
export function createSessionTelemetry(cfg = {}) {
  const {
    state,
    settings,
    renderer,
    postfx,
    sound = null,
    splash = null,
    urlParams = null,
    getVersionInfo = null,
  } = cfg;
  const {
    endpoint = './api/telemetry.php',
    bootDelayMs = DEFAULT_BOOT_DELAY_MS,
    win = globalThis.window,
    doc = globalThis.document,
  } = cfg;
  const { nav = globalThis.navigator, perf = globalThis.performance, fetchFn = globalThis.fetch } = cfg;
  const allowedByEnv = shouldEnableTelemetry({ settings, win, nav, urlParams });
  const cryptoObj = win?.crypto || globalThis.crypto;
  const [sessionId, writeKey, ref] = [
    generateSessionId(cryptoObj),
    randomHex(16, cryptoObj),
    sanitizeRefTag(urlParams?.get?.('ref') || ''),
  ];
  const nowMs = () => (perf?.now ? perf.now() : Date.now());
  const startedAtMs = nowMs();
  const hardware = detectHardwareProfile({ renderer, postfx, win, nav });
  const [playAcc, menuAcc] = [createPerfAccumulator(), createPerfAccumulator()];
  const [presetInit, resScaleInit] = [trunc(String(settings?.preset || 'HIGH'), 24), num(settings?.resScale, 100)];
  /** @type {Record<string, any>} */
  const st = {
    playingSec: 0,
    runsStarted: 0,
    retries: 0,
    maxLevel: 0,
    maxPhase: 0,
    maxFsmState: GAME_STATE.TITLE,
    bestScore: 0,
    lastScore: 0,
    lastOutcome: 'NONE',
    firstPlayClickMs: null,
    kills: 0,
    bosses: 0,
    deaths: 0,
    resScaleMin: resScaleInit,
    lastResScale: resScaleInit,
    resScaleDrops: 0,
    touch: false,
    keyboard: false,
    gamepad: false,
    photoOpened: 0,
    settingsOpened: 0,
    jsErrors: 0,
    webglContextLost: 0,
    lastError: '',
    prevFsm: state.fsm.current,
    lastFlushMs: -MIN_BEACON_INTERVAL_MS,
    beaconsSent: 0,
    bootTimer: null,
  };
  const isActive = () => allowedByEnv && settings.telemetry !== false;

  function noteRunStart({ retry = false, isTouch = false } = {}) {
    st.firstPlayClickMs ??= Math.round(nowMs() - startedAtMs);
    if (retry) st.retries++;
    else st.runsStarted++;
    if (isTouch) st.touch = true;
    st.lastOutcome = 'PLAYING';
    if (st.bootTimer !== null) {
      clearTimeout(st.bootTimer);
      st.bootTimer = null;
      flush('run_start');
    }
  }

  function trackGameplayProgress(curFsm) {
    const [lvl, ph] = [num(state.level, 1), num(state.fsm.activePhase, 1)];
    if (lvl > st.maxLevel) {
      const adv = st.maxLevel > 0;
      st.maxLevel = lvl;
      if (adv) flush('sector_advance');
    }
    if (lvl === st.maxLevel && ph > st.maxPhase) st.maxPhase = ph;
    st.maxFsmState = curFsm;
    st.lastScore = Math.round(num(state.score));
    if (st.lastScore > st.bestScore) st.bestScore = st.lastScore;
    if (state.touchX !== 0 || state.touchY !== 0) st.touch = true;
    if (state.padX !== 0 || state.padY !== 0) st.gamepad = true;
    const rs = state.runStats;
    if (rs) {
      st.kills = Math.max(st.kills, num(rs.enemiesKilled));
      st.bosses = Math.max(st.bosses, num(rs.bossesDefeated));
      st.deaths = Math.max(st.deaths, num(rs.deaths));
    }
  }

  function onFsmChange(curFsm) {
    if (curFsm === st.prevFsm) return;
    st.prevFsm = curFsm;
    if (curFsm === GAME_STATE.PAUSED_PHOTO) return void st.photoOpened++;
    if (state.attractMode || isReplaySession(state)) return;
    if (curFsm === GAME_STATE.GAME_OVER || curFsm === GAME_STATE.VICTORY) {
      st.lastOutcome = curFsm;
      flush(curFsm === GAME_STATE.GAME_OVER ? 'game_over' : 'victory', { force: true });
    }
  }

  function recordFrame(dtMs, ls) {
    if (!isActive()) return;
    const r = renderer?.info?.render;
    const curFsm = state.fsm.current;
    const active = isGameplayActive(state);
    (active ? playAcc : menuAcc).recordFrame(
      dtMs,
      ls.lastSimCpuMs ?? 0,
      ls.lastPrepCpuMs ?? 0,
      ls.lastSubCpuMs ?? 0,
      calcGpuMs(postfx?.gpuTimesMs),
      r?.calls ?? 0,
      r?.triangles ?? 0
    );
    if (active) {
      if (dtMs > 0 && dtMs < MAX_PLAYING_FRAME_DT_MS) st.playingSec += dtMs / MS_PER_SEC;
      const sc = num(settings.resScale, 100);
      if (sc < st.resScaleMin) st.resScaleMin = sc;
      if (sc < st.lastResScale) st.resScaleDrops++;
      st.lastResScale = sc;
      trackGameplayProgress(curFsm);
    }
    onFsmChange(curFsm);
  }

  function buildPayload(reason = 'update') {
    const fbo = postfx?.getInternalSize?.();
    if (fbo?.width > 0) ((hardware.fboW = Math.round(fbo.width)), (hardware.fboH = Math.round(fbo.height)));
    const heapBytes = /** @type {any} */ (perf)?.memory?.usedJSHeapSize;
    if (typeof heapBytes === 'number' && heapBytes > 0)
      hardware.jsHeapMb = Math.round((heapBytes / BYTES_PER_MIB) * 10) / 10;
    const usePlay = playAcc.getFrames() > 0;
    const boot = summarizeBootMetrics(splash?.marks || win?.__BOOT_METRICS__);
    if (boot && st.firstPlayClickMs !== null) boot.firstPlayClickMs = st.firstPlayClickMs;
    const [ver, aud] = [getVersionInfo?.() || null, sound?.getStats?.()];
    return {
      v: 1,
      sessionId,
      writeKey,
      reason: trunc(String(reason), 24),
      ref,
      build: {
        appVersion: trunc(String(ver?.version && ver.version !== 'dev' ? ver.version : ''), 32),
        gitSha: trunc(String(ver?.commitShort || ''), 16),
        releaseId: trunc(String(ver?.releaseId || ''), 32),
      },
      hardware,
      config: {
        presetInit,
        presetCurrent: trunc(String(settings.preset || 'HIGH'), 24),
        resScaleInit,
        resScaleCurrent: num(settings.resScale, 100),
        resScaleMin: st.resScaleMin,
        resScaleDrops: st.resScaleDrops,
        dprCap: trunc(String(settings.dprCap || '1.0'), 8),
        msaa: num(settings.msaa),
        effectiveMsaa: postfx?.getEffectiveMsaa?.() ?? num(settings.msaa),
        fxaa: Boolean(settings.fxaa),
        specularAA: settings.specularAA !== false,
        bloomMode: trunc(String(postfx?.getBloomMode?.() || ''), 16),
        anisoActive: postfx?.getGpuProfile?.()?.policy?.maxAnisotropy ?? 1,
        giMode: num(settings.giMode),
        waterReflMode: num(settings.waterReflectionMode),
        shipReflMode: num(settings.shipReflectionMode),
        staticShadowMode: num(settings.staticShadowMode),
        fpsFloor: num(settings.fpsFloor),
        fpsCap: num(settings.fpsCap),
        autoFire: Boolean(settings.autoFire),
      },
      boot,
      perf: { scope: usePlay ? 'gameplay' : 'attract', ...(usePlay ? playAcc.summarize() : menuAcc.summarize()) },
      session: (() => {
        const ta = state?.fsm?.ledger
          ? auditTransitionLedger(state.fsm.ledger, {
              endState: state.fsm.current,
              endLevel: state.level || 1,
            })
          : null;
        return {
          pageSec: Math.max(0, Math.round((nowMs() - startedAtMs) / 100) / 10),
          playingSec: Math.round(st.playingSec * 10) / 10,
          runsStarted: st.runsStarted,
          retries: st.retries,
          maxLevel: st.maxLevel,
          maxPhase: st.maxPhase,
          maxFsmState: trunc(String(st.maxFsmState), 24),
          bestScore: st.bestScore,
          lastScore: st.lastScore,
          lastOutcome: st.runsStarted === 0 && st.retries === 0 ? 'ATTRACT_ONLY' : st.lastOutcome,
          inputs: ['touch', 'keyboard', 'gamepad'].filter((k) => st[k]),
          photoOpened: st.photoOpened,
          settingsOpened: st.settingsOpened,
          enemiesKilled: st.kills,
          bossesDefeated: st.bosses,
          deaths: st.deaths,
          transitionMasks: trunc(String(ta?.masksHex || ''), 16),
          transitionAnomalies: ta?.anomalyCount || 0,
          skippedTransitions: ta?.skippedCount || 0,
          lastTransitionAnomaly: trunc(String(ta?.anomalies?.[0]?.code || ''), 32),
        };
      })(),
      audio: aud
        ? {
            state: trunc(String(aud.state || ''), 24),
            sampleRate: num(aud.sampleRate),
            latencyMs: num(aud.latencyMs),
            peakVoices: num(aud.peakVoices),
            droppedVoices: num(aud.droppedVoices),
          }
        : null,
      errors: { jsErrors: st.jsErrors, webglContextLost: st.webglContextLost, lastError: st.lastError },
    };
  }

  function flush(reason = 'update', { force = false } = {}) {
    if (!isActive()) return false;
    const t = nowMs();
    if (!force && t - st.lastFlushMs < MIN_BEACON_INTERVAL_MS) return false;
    st.lastFlushMs = t;
    const ok = sendJsonPayload(endpoint, JSON.stringify(buildPayload(reason)), nav, fetchFn);
    if (ok) st.beaconsSent++;
    return ok;
  }

  const noteErr = (/** @type {any} */ msg) => (
    st.jsErrors++,
    (st.lastError ||= trunc(String(msg), MAX_ERROR_MSG_LEN))
  );
  /** @type {Array<[any, string, (ev?: any) => any, AddEventListenerOptions?]>} */
  const handlers = [
    [doc, 'visibilitychange', () => doc.visibilityState === 'hidden' && flush('hidden', { force: true })],
    [win, 'pagehide', () => flush('pagehide', { force: true })],
    [
      win,
      'keydown',
      () => !state.attractMode && !isReplaySession(state) && state.started && (st.keyboard = true),
      { passive: true },
    ],
    [win, 'error', (ev) => noteErr(ev?.message || 'window_error')],
    [win, 'unhandledrejection', (ev) => noteErr(ev?.reason?.message || 'unhandled_rejection')],
    [
      renderer?.domElement,
      'webglcontextlost',
      () => (st.webglContextLost++, (st.lastError ||= 'webglcontextlost'), flush('webgl_lost', { force: true })),
    ],
  ];
  if (allowedByEnv) for (const [t, ev, fn, opts] of handlers) t?.addEventListener?.(ev, fn, opts);

  return {
    sessionId,
    isEnabled: isActive,
    recordFrame,
    noteRunStart,
    buildPayload,
    flush,
    getBeaconsSent: () => st.beaconsSent,
    getUploadContext: () => ({
      sessionId,
      writeKey,
      deviceType: hardware.deviceType || '',
      gpuProfile: hardware.gpuProfileId || '',
      telemetryActive: isActive(),
    }),
    noteBootReady: () => {
      if (!isActive()) return;
      enrichHighEntropyHints(hardware, nav).catch(() => {});
      if (st.bootTimer !== null) clearTimeout(st.bootTimer);
      st.bootTimer = setTimeout(() => ((st.bootTimer = null), flush('boot_ready', { force: true })), bootDelayMs);
    },
    noteInputMode: (/** @type {string} */ m) => {
      if (m === 'touch' || m === 'keyboard' || m === 'gamepad') st[m] = true;
    },
    noteUiOpen: (/** @type {string} */ k) => {
      if (k === 'photo') st.photoOpened++;
      else if (k === 'settings') st.settingsOpened++;
    },
    dispose: () => {
      if (st.bootTimer !== null) clearTimeout(st.bootTimer);
      st.bootTimer = null;
      for (const [t, ev, fn] of handlers) t?.removeEventListener?.(ev, fn);
    },
  };
}
