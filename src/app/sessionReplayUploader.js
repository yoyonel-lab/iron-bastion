import { createSessionRecorder } from '../core/sessionRecorder.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { installDeterministicRng } from '../core/rng.js';
import { resolveSteerInput } from '../input/steer.js';

export const MAX_REPLAY_UPLOAD_BYTES = 64 * 1024;
export const MAX_RUNS_PER_SESSION = 20;

function generateRunSeed(cryptoObj = globalThis.crypto) {
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return buf[0] || 0xc0ffee;
  }
  return (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0 || 0xc0ffee;
}

/**
 * Asynchronously compresses a UTF-8 JSON string using native browser `CompressionStream('gzip')`.
 * Falls back cleanly to raw UTF-8 bytes when `CompressionStream` is unavailable.
 */
export async function compressReplayJson(jsonStr, CompressionStreamImpl = globalThis.CompressionStream) {
  const rawBytes = new TextEncoder().encode(jsonStr);
  if (typeof CompressionStreamImpl !== 'function' || typeof Blob !== 'function') {
    return { bytes: rawBytes, encoding: 'json', contentType: 'application/json' };
  }
  try {
    const stream = new Blob([rawBytes]).stream().pipeThrough(new CompressionStreamImpl('gzip'));
    const ab = await new Response(stream).arrayBuffer();
    return { bytes: new Uint8Array(ab), encoding: 'gzip', contentType: 'application/gzip' };
  } catch {
    return { bytes: rawBytes, encoding: 'json', contentType: 'application/json' };
  }
}

function buildUploadHeaders({ sessionId, writeKey, runIndex, payload, encoding, contentType }) {
  return {
    'Content-Type': contentType,
    'X-IB-Session-Id': String(sessionId),
    'X-IB-Write-Key': String(writeKey),
    'X-IB-Run-Index': String(runIndex | 0),
    'X-IB-Encoding': encoding,
    'X-IB-Total-Ticks': String(payload.totalTicks | 0),
    'X-IB-Keyframes': String(payload.events.length | 0),
    'X-IB-Seed': String(payload.seed >>> 0),
    'X-IB-Has-Error': payload.meta.hasError ? '1' : '0',
    'X-IB-Outcome': String(payload.meta.outcome).slice(0, 24),
    'X-IB-Git-Sha': String(payload.meta.gitSha).slice(0, 16),
    'X-IB-App-Version': String(payload.meta.appVersion).slice(0, 32),
  };
}

/**
 * Exhaustive asynchronous gameplay session recorder & uploader.
 * - Zero heap allocations in `recordPhysicsTick()` (hot 60Hz path)
 * - Installs deterministic Mulberry32 seed on every human run for bit-for-bit local replay
 * - Compresses & uploads off the hot path via `CompressionStream('gzip')` + `fetch(..., { keepalive: true })`
 */
export function createSessionReplayRecorder({
  state,
  keys,
  settings,
  telemetry,
  isReplayActive = () => false,
  getVersionInfo = () => null,
  endpoint = './api/replay.php',
  win = globalThis.window,
  doc = globalThis.document,
  fetchFn = globalThis.fetch,
  CompressionStreamImpl = globalThis.CompressionStream,
} = {}) {
  const recorder = createSessionRecorder();
  const uploadedKey = new Map();

  let runCounter = 0;
  let prevFsm = state?.fsm?.current ?? GAME_STATE.TITLE;
  let prevLevel = 0;
  let uploadsStarted = 0;

  function isAllowed() {
    return Boolean(telemetry?.isEnabled?.()) && !isReplayActive();
  }

  function buildMeta(outcome) {
    const ver = getVersionInfo?.() || null;
    const appVersion = ver?.version && ver.version !== 'dev' ? ver.version : '';
    return {
      sessionId: telemetry?.sessionId || '',
      outcome,
      appVersion,
      gitSha: ver?.commitShort || '',
      releaseId: ver?.releaseId || '',
      preset: String(settings?.preset || 'HIGH'),
    };
  }

  function uploadCurrentRun(outcome = 'PARTIAL', { finish = false } = {}) {
    if (!telemetry?.isEnabled?.()) return Promise.resolve(false);
    const stats = recorder.getStats();
    if (stats.tick <= 0 || stats.kfCount <= 0) return Promise.resolve(false);
    if (finish) recorder.finishRun(outcome);

    const payload = recorder.buildReplayPayload(buildMeta(outcome));
    if (!payload) return Promise.resolve(false);

    const dedupeVal = `${payload.totalTicks}:${outcome}`;
    if (uploadedKey.get(stats.runIndex) === dedupeVal) return Promise.resolve(false);
    uploadedKey.set(stats.runIndex, dedupeVal);

    if (typeof fetchFn !== 'function') return Promise.resolve(false);
    const jsonStr = JSON.stringify(payload);
    uploadsStarted++;

    return compressReplayJson(jsonStr, CompressionStreamImpl)
      .then(({ bytes, encoding, contentType }) => {
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_REPLAY_UPLOAD_BYTES) return false;
        const headers = buildUploadHeaders({
          sessionId: telemetry.sessionId,
          writeKey: telemetry.getWriteKey?.() || '',
          runIndex: stats.runIndex,
          payload,
          encoding,
          contentType,
        });
        return fetchFn(endpoint, {
          method: 'POST',
          headers,
          body: bytes,
          keepalive: true,
          credentials: 'omit',
        })
          .then(() => true)
          .catch(() => false);
      })
      .catch(() => false);
  }

  function onRunStart({ startLevel = 1, retry = false } = {}) {
    if (isReplayActive()) return null;
    // Flush any previous unfinished run before starting a new one
    if (recorder.getStats().active && recorder.getStats().tick > 0) {
      uploadCurrentRun(retry ? 'RETRY' : 'RESTART', { finish: true });
    }
    const seed = generateRunSeed(win?.crypto || globalThis.crypto);
    installDeterministicRng(state, seed);
    if (!isAllowed() || runCounter >= MAX_RUNS_PER_SESSION) return seed;

    const idx = runCounter++;
    recorder.beginRun({ seed, startLevel, runIndex: idx, retry });
    state.replayPulseMask = 0;
    prevFsm = state?.fsm?.current ?? GAME_STATE.TITLE;
    prevLevel = startLevel;
    return seed;
  }

  function recordPhysicsTick() {
    if (!isAllowed() || state.attractMode) return;
    const curFsm = state.fsm.current;
    const caps = getStateCaps(curFsm);

    if (caps.started && !caps.ended && !caps.simFrozen) {
      const steer = resolveSteerInput(keys, state);
      const boost = Boolean(state.padBoost || keys?.has?.('ShiftLeft') || keys?.has?.('ShiftRight'));
      const brake = Boolean(state.padBrake || keys?.has?.('ControlLeft') || keys?.has?.('ControlRight'));
      const pulses = state.replayPulseMask || 0;
      state.replayPulseMask = 0;

      recorder.recordTick({
        sx: steer.x,
        sy: steer.y,
        fire: Boolean(state.fireHeld || state.autoFire),
        boost,
        brake,
        lock: Boolean(state.rmbHeld),
        pulses,
        worldScrollZ: state.worldScrollZ,
        score: state.score,
        shield: state.shield,
        fsm: curFsm,
      });

      const lvl = state.level || 1;
      if (lvl > prevLevel) {
        prevLevel = lvl;
        recorder.noteMarker('sector_advance', `S${lvl}`);
        uploadCurrentRun('PLAYING', { finish: false });
      }
    }

    if (curFsm !== prevFsm) {
      prevFsm = curFsm;
      if (curFsm === GAME_STATE.GAME_OVER) {
        recorder.noteMarker('game_over', `score=${Math.round(state.score)}`);
        uploadCurrentRun('GAME_OVER', { finish: true });
      } else if (curFsm === GAME_STATE.VICTORY) {
        recorder.noteMarker('victory', `score=${Math.round(state.score)}`);
        uploadCurrentRun('VICTORY', { finish: true });
      } else if (curFsm === GAME_STATE.PAUSED_PHOTO) {
        recorder.noteMarker('photo', '');
      }
    }
  }

  function noteMarker(kind, detail = '') {
    recorder.noteMarker(kind, detail);
    if (kind === 'js_error' || kind === 'webgl_lost') {
      uploadCurrentRun('ERROR', { finish: false });
    }
  }

  const onVisibilityChange = () => {
    if (doc?.visibilityState === 'hidden' && recorder.getStats().active) {
      uploadCurrentRun('HIDDEN', { finish: false });
    }
  };
  const onPageHide = () => {
    if (recorder.getStats().active) {
      uploadCurrentRun('PAGEHIDE', { finish: false });
    }
  };
  const onWindowError = (ev) => noteMarker('js_error', String(ev?.message || 'window_error'));
  const onUnhandledRejection = (ev) =>
    noteMarker('js_error', String(ev?.reason?.message || 'unhandled_rejection'));

  doc?.addEventListener?.('visibilitychange', onVisibilityChange);
  win?.addEventListener?.('pagehide', onPageHide);
  win?.addEventListener?.('error', onWindowError);
  win?.addEventListener?.('unhandledrejection', onUnhandledRejection);

  function dispose() {
    doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
    win?.removeEventListener?.('pagehide', onPageHide);
    win?.removeEventListener?.('error', onWindowError);
    win?.removeEventListener?.('unhandledrejection', onUnhandledRejection);
  }

  return {
    onRunStart,
    recordPhysicsTick,
    noteMarker,
    uploadCurrentRun,
    getStats: () => recorder.getStats(),
    getUploadsStarted: () => uploadsStarted,
    dispose,
  };
}
