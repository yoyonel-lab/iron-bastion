// @ts-check
import {
  IBR2_MAX_CLOUD_UPLOAD_BYTES,
  IBR2_MAX_IMPORT_BYTES,
  KEEPALIVE_MAX_RAW_BYTES,
  MIN_INTERRUPTED_UPLOAD_TICKS,
  SIM_COMPAT_VERSION,
  base64ToBytes,
  bytesToBase64,
  compressReplayBinary,
  encodeReplayBinary,
  generateRunId,
  randomHex,
} from '../core/replayFormat.js';

/** Re-exported cloud replay size/duration constants and unique run-ID generator. */
export { KEEPALIVE_MAX_RAW_BYTES, MIN_INTERRUPTED_UPLOAD_TICKS, generateRunId };
/** `localStorage` key storing the persistent anonymous 64-hex-char player identity token. */
export const PLAYER_TOKEN_STORAGE_KEY = 'ib_player_token';
/** `localStorage` key storing the write-ahead JSON queue of pending IBR2 uploads. */
export const REPLAY_OUTBOX_STORAGE_KEY = 'ib_replay_outbox_v1';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '']);
const [PLAYER_TOKEN_RE, REPLAY_ID_RE, RUN_ID_RE] = [
  /^[a-zA-Z0-9_-]{32,128}$/,
  /^[a-f0-9]{16,32}$/,
  /^[a-zA-Z0-9_-]{8,64}$/,
];
const [MAX_OUTBOX_ITEMS, MAX_OUTBOX_TOTAL_B64, MAX_ATTEMPTS, BOOT_FLUSH_DELAY_MS] = [6, 900_000, 8, 2200];
/** Maximum replays returned per `listMyReplays` API query. */
const REPLAY_LIST_MAX_LIMIT = 20;
/** Canonical tick rate for duration estimation in run summaries (Hz). */
const DEFAULT_TICK_HZ = 60;
/** Milliseconds per second conversion factor. */
const MS_PER_SEC = 1000;
/** HTTP 413 Payload Too Large status code returned on oversized replay uploads/downloads. */
const HTTP_PAYLOAD_TOO_LARGE = 413;

/**
 * Reads an existing validated player token from `storage`, or generates and persists a new
 * 64-hex-char token on first launch.
 *
 * @param {{ storage?: Storage | null, cryptoObj?: Crypto }} [opts] Optional storage and crypto overrides.
 * @returns {string} Player identity token.
 */
export function getOrCreatePlayerToken({ storage = globalThis.localStorage, cryptoObj = globalThis.crypto } = {}) {
  try {
    const ex = storage?.getItem?.(PLAYER_TOKEN_STORAGE_KEY);
    if (typeof ex === 'string' && PLAYER_TOKEN_RE.test(ex.trim())) return ex.trim();
  } catch {}
  const token = randomHex(32, cryptoObj);
  try {
    storage?.setItem?.(PLAYER_TOKEN_STORAGE_KEY, token);
  } catch {}
  return token;
}

/**
 * Determines whether automatic replay cloud sync/upload is enabled for the current environment.
 * Respects user opt-out, disables during capture/replay/reveal/webdriver runs unless `?replayCloud=1`,
 * and suppresses automatic uploads on `file:` or loopback hosts.
 *
 * @param {{ settings?: Record<string, any> | null, win?: any, nav?: any, urlParams?: URLSearchParams | null }} [opts] Environment descriptors.
 * @returns {boolean} `true` if automatic cloud uploads are permitted.
 */
export function shouldEnableReplayCloud({
  settings,
  win = globalThis.window,
  nav = globalThis.navigator,
  urlParams = null,
} = {}) {
  if (settings?.replayCloud === false || urlParams?.get?.('noReplayCloud') === '1') return false;
  if (urlParams?.get?.('capture') === '1' || urlParams?.get?.('replay') || urlParams?.get?.('reveal'))
    return false;
  const forced = urlParams?.get?.('replayCloud') === '1';
  if (nav?.webdriver && !forced) return false;
  return (
    forced ||
    ((win?.location?.protocol ?? '') !== 'file:' &&
      !LOCAL_HOSTS.has((win?.location?.hostname ?? '').toLowerCase()))
  );
}

function readOutbox(storage) {
  if (!storage?.getItem) return [];
  try {
    const parsed = JSON.parse(storage.getItem(REPLAY_OUTBOX_STORAGE_KEY) || 'null');
    return Array.isArray(parsed)
      ? parsed.filter(
          (it) =>
            it &&
            typeof it === 'object' &&
            typeof it.runId === 'string' &&
            RUN_ID_RE.test(it.runId) &&
            typeof it.bytesB64 === 'string' &&
            it.bytesB64.length > 0
        )
      : [];
  } catch {
    return [];
  }
}

function writeOutbox(storage, items) {
  if (!storage?.setItem) return false;
  const list = items.slice(-MAX_OUTBOX_ITEMS);
  let total = list.reduce((a, it) => a + (it.bytesB64?.length || 0), 0);
  while (list.length > 1 && total > MAX_OUTBOX_TOTAL_B64) total -= list.shift()?.bytesB64?.length || 0;
  if (!list.length) {
    try {
      if (typeof storage.removeItem === 'function') {
        storage.removeItem(REPLAY_OUTBOX_STORAGE_KEY);
        return true;
      }
      storage.setItem(REPLAY_OUTBOX_STORAGE_KEY, '[]');
      return true;
    } catch {
      return false;
    }
  }
  for (let cand = list; cand.length > 0; cand = cand.slice(1)) {
    try {
      storage.setItem(REPLAY_OUTBOX_STORAGE_KEY, JSON.stringify(cand));
      return true;
    } catch {}
  }
  return false;
}

/**
 * @param {Record<string, any>} entry
 * @param {Uint8Array} bytes
 * @param {string} token
 * @returns {FormData}
 */
function buildUploadForm(entry, bytes, token) {
  const form = new FormData();
  form.set('player_token', token);
  form.set('run_id', entry.runId);
  for (const [k, f] of [
    ['sessionId', 'session_id'],
    ['writeKey', 'write_key'],
    ['deviceType', 'device_type'],
    ['gpuProfile', 'gpu_profile'],
  ])
    if (entry[k]) form.set(f, entry[k]);
  form.set(
    'replay',
    new Blob([/** @type {any} */ (bytes)], { type: 'application/octet-stream' }),
    `${entry.runId}.ibr2`
  );
  return form;
}

const isRetryable = (s) => s === 0 || s === 408 || s === 429 || s >= 500;
const hasBytes = (b) => b instanceof Uint8Array && b.byteLength > 0;

function buildSummary(rec, runId) {
  const [m, ticks] = [rec?.meta || {}, rec?.totalTicks || 0];
  return {
    run_id: runId,
    seed: rec?.seed || 0,
    sector_id: rec?.startLevel || 1,
    total_ticks: ticks,
    duration_ms: Math.round((ticks * MS_PER_SEC) / (rec?.tickHz || DEFAULT_TICK_HZ)),
    score: Number(m.finalScore) || 0,
    outcome: String(m.endFsm || 'UNKNOWN').toUpperCase(),
    sim_version: Number(m.simVersion) || SIM_COMPAT_VERSION,
    app_version: String(m.buildVersion || ''),
    git_sha: String(m.commitShort || ''),
    created_at: m.recordedAt || new Date().toISOString(),
  };
}

/**
 * Creates the replay cloud sync client backed by a quota-bounded `localStorage` write-ahead
 * outbox, hybrid `fetch(..., { keepalive: true })` exit checkpoints, and `api/replays.php` CRUD.
 *
 * @param {Record<string, any>} [cfg] Client options (`settings`, `endpoint`, `getUploadContext`, `getActiveRunId`, `urlParams`, `bootDelayMs`, `win`, `nav`, `storage`, `fetchFn`, `onSyncStatusChange`).
 * @returns {Record<string, any>} Cloud replay client API.
 */
export function createReplayCloudClient(cfg = {}) {
  const {
    settings = null,
    endpoint = './api/replays.php',
    getUploadContext = () => null,
    getActiveRunId = () => '',
  } = cfg;
  const {
    urlParams = null,
    bootDelayMs = BOOT_FLUSH_DELAY_MS,
    win = globalThis.window,
    nav = globalThis.navigator,
  } = cfg;
  const { storage = globalThis.localStorage, fetchFn = globalThis.fetch, onSyncStatusChange = null } = cfg;
  const cryptoObj = win?.crypto || globalThis.crypto;
  /** @type {Set<string>} */
  const inFlight = new Set();
  /** @type {Map<string, any>} */
  const scheduled = new Map();
  /** @type {string | null} */
  let cachedToken = null;
  let flushing = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let bootTimer = null;
  let disposed = false;
  /** @type {{ status: string, pending: number, lastReplay: any, [k: string]: any }} */
  let lastSync = { status: 'idle', pending: readOutbox(storage).length, lastReplay: null };

  const resolveToken = () => (cachedToken ||= getOrCreatePlayerToken({ storage, cryptoObj }));
  const isAuto = () => shouldEnableReplayCloud({ settings, win, nav, urlParams });
  const isApi = () => (win?.location?.protocol ?? '') !== 'file:' && typeof fetchFn === 'function';
  const emitSync = (status, extra = {}) => {
    lastSync = {
      status,
      pending: readOutbox(storage).length,
      lastReplay: extra.replay ?? lastSync.lastReplay,
      ...extra,
    };
    onSyncStatusChange?.(lastSync);
  };
  const enqueueEntry = (e) =>
    writeOutbox(storage, [...readOutbox(storage).filter((it) => it.runId !== e.runId), e]);
  const removeEntry = (id) =>
    writeOutbox(
      storage,
      readOutbox(storage).filter((it) => it.runId !== id)
    );
  const safeId = (id, rec) =>
    typeof id === 'string' && RUN_ID_RE.test(id)
      ? id
      : typeof rec?.meta?.runId === 'string' && RUN_ID_RE.test(rec.meta.runId)
        ? rec.meta.runId
        : generateRunId(cryptoObj);

  function buildEntry(rec, runId, bytes) {
    const ctx = getUploadContext?.() || {};
    return {
      runId,
      createdAt: Date.now(),
      attempts: 1,
      sessionId: ctx.telemetryActive && ctx.sessionId ? ctx.sessionId : '',
      writeKey: ctx.telemetryActive && ctx.writeKey ? ctx.writeKey : '',
      deviceType: ctx.deviceType || '',
      gpuProfile: ctx.gpuProfile || rec?.meta?.gpuProfile || '',
      summary: buildSummary(rec, runId),
      bytesB64: bytesToBase64(bytes),
    };
  }

  async function postEntry(entry, bytes) {
    if (!isApi()) return { ok: false, retryable: true, status: 0, error: 'fetch_unavailable' };
    if (nav?.onLine === false) return { ok: false, retryable: true, status: 0, error: 'offline' };
    if (bytes.byteLength > IBR2_MAX_CLOUD_UPLOAD_BYTES)
      return { ok: false, retryable: false, status: HTTP_PAYLOAD_TOO_LARGE, error: 'payload_too_large' };
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        body: buildUploadForm(entry, bytes, resolveToken()),
        credentials: 'same-origin',
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok)
        return { ok: true, status: res.status, replay: json.replay || null, created: Boolean(json.created) };
      return {
        ok: false,
        retryable: isRetryable(res.status),
        status: res.status,
        error: json?.error || `http_${res.status}`,
      };
    } catch {
      return { ok: false, retryable: true, status: 0, error: 'network_error' };
    }
  }

  const bumpEntryAttempt = (id) =>
    writeOutbox(
      storage,
      readOutbox(storage).map((it) => (it.runId === id ? { ...it, attempts: (it.attempts || 1) + 1 } : it))
    );

  function sendKeepalive(entry, bytes) {
    if (!isApi() || nav?.onLine === false) return false;
    if (!hasBytes(bytes) || bytes.byteLength > KEEPALIVE_MAX_RAW_BYTES) return false;
    try {
      const p = fetchFn(endpoint, {
        method: 'POST',
        body: buildUploadForm(entry, bytes, resolveToken()),
        credentials: 'same-origin',
        keepalive: true,
      });
      if (typeof p?.then === 'function')
        p.then((res) => (res?.ok ? removeEntry(entry.runId) : bumpEntryAttempt(entry.runId))).catch(() =>
          bumpEntryAttempt(entry.runId)
        );
      return true;
    } catch {
      return false;
    }
  }

  async function checkpointAsync({ recording = null, runId = null, minTicks = 1, bypassAutoCheck = false } = {}) {
    if (!bypassAutoCheck && !isAuto()) return { ok: false, skipped: true, reason: 'disabled' };
    if (!recording || (recording.totalTicks ?? 0) < Math.max(1, minTicks | 0))
      return { ok: false, skipped: true, reason: 'too_short' };
    const id = safeId(runId, recording);
    let bytes;
    try {
      bytes = await compressReplayBinary(recording).catch(() => encodeReplayBinary(recording));
    } catch {
      return { ok: false, error: 'encode_failed' };
    }
    return enqueueSync({
      recording,
      compressedBytes: bytes,
      runId: id,
      minTicks,
      bypassAutoCheck,
      keepalive: false,
    });
  }

  function enqueueSync({
    recording = null,
    compressedBytes = null,
    runId = null,
    minTicks = 1,
    bypassAutoCheck = false,
    keepalive = false,
  } = {}) {
    if (!bypassAutoCheck && !isAuto()) return { ok: false, skipped: true, reason: 'disabled' };
    if (!recording && !hasBytes(compressedBytes)) return { ok: false, skipped: true, reason: 'empty' };
    if (recording && (recording.totalTicks ?? 0) < Math.max(1, minTicks | 0))
      return { ok: false, skipped: true, reason: 'too_short' };
    const id = safeId(runId, recording);
    let bytes;
    try {
      bytes = hasBytes(compressedBytes) ? compressedBytes : encodeReplayBinary(recording);
    } catch {
      return { ok: false, error: 'encode_failed' };
    }
    if (bytes.byteLength > IBR2_MAX_CLOUD_UPLOAD_BYTES)
      return { ok: false, skipped: true, reason: 'raw_exceeds_limit' };
    const entry = buildEntry(recording, id, bytes);
    const queued = enqueueEntry(entry);
    const keepaliveSent = keepalive ? sendKeepalive(entry, bytes) : false;
    return { ok: queued || keepaliveSent, queued, keepaliveSent, runId: id, bytes: bytes.byteLength };
  }

  /** @param {{ recording?: any, compressedBytes?: Uint8Array | null, runId?: string | null, bypassAutoCheck?: boolean }} [opts] */
  async function uploadNow({ recording, compressedBytes = null, runId = null, bypassAutoCheck = false } = {}) {
    if (!bypassAutoCheck && !isAuto()) return { ok: false, skipped: true, reason: 'disabled' };
    if ((!recording && !compressedBytes) || (recording && (recording.totalTicks ?? 0) <= 0))
      return { ok: false, skipped: true, reason: 'empty' };
    const id = safeId(runId, recording);
    inFlight.add(id);
    try {
      emitSync('uploading', { runId: id });
      let bytes;
      try {
        bytes = hasBytes(compressedBytes)
          ? compressedBytes
          : await compressReplayBinary(recording).catch(() => encodeReplayBinary(recording));
      } catch {
        emitSync('error', { runId: id, error: 'encode_failed' });
        return { ok: false, error: 'encode_failed' };
      }
      if (bytes.byteLength > IBR2_MAX_CLOUD_UPLOAD_BYTES) {
        scheduled.delete(id);
        removeEntry(id);
        emitSync('rejected', { runId: id, error: 'payload_too_large' });
        return { ok: false, status: HTTP_PAYLOAD_TOO_LARGE, error: 'payload_too_large' };
      }
      const entry = buildEntry(recording, id, bytes);
      enqueueEntry(entry);
      scheduled.delete(id);
      const res = await postEntry(entry, bytes);
      if (res.ok) return (removeEntry(id), emitSync('synced', { runId: id, replay: res.replay }), res);
      if (res.retryable)
        return (
          emitSync('queued', { runId: id, error: res.error, offline: res.status === 0 }),
          { ...res, queued: true }
        );
      removeEntry(id);
      emitSync('rejected', { runId: id, error: res.error });
      return res;
    } finally {
      scheduled.delete(id);
      inFlight.delete(id);
    }
  }

  function scheduleRunUpload(opts = {}) {
    if (!opts.bypassAutoCheck && !isAuto())
      return Promise.resolve({ ok: false, skipped: true, reason: 'disabled' });
    const id = safeId(opts.runId, opts.recording);
    const next = { ...opts, runId: id };
    scheduled.set(id, next);
    return new Promise((resolve) => {
      const run = () =>
        disposed
          ? (scheduled.delete(id), resolve({ ok: false, skipped: true, reason: 'disposed' }))
          : uploadNow(next).then(resolve, () => resolve({ ok: false, error: 'unexpected' }));
      if (typeof win?.requestIdleCallback === 'function') win.requestIdleCallback(run, { timeout: 120 });
      else setTimeout(run, 0);
    });
  }

  async function drainQueue(queue, activeRunId) {
    const nextQueue = [];
    let flushed = 0;
    let deferred = 0;
    let lastOffline = true;
    for (let i = 0; i < queue.length; i++) {
      const it = queue[i];
      if ((activeRunId && it.runId === activeRunId) || inFlight.has(it.runId) || scheduled.has(it.runId)) {
        nextQueue.push(it);
        deferred++;
        continue;
      }
      const bytes = base64ToBytes(it.bytesB64, IBR2_MAX_CLOUD_UPLOAD_BYTES);
      if (!bytes) continue;
      const res = await postEntry(it, bytes);
      if (res.ok) {
        flushed++;
        continue;
      }
      if (res.retryable && (it.attempts || 0) < MAX_ATTEMPTS) {
        lastOffline = res.status === 0;
        nextQueue.push({ ...it, attempts: (it.attempts || 0) + 1 }, ...queue.slice(i + 1));
        break;
      }
    }
    return { flushed, deferred, nextQueue, lastOffline };
  }

  async function flushOutbox({ force = false } = {}) {
    const queue = readOutbox(storage);
    if (flushing || disposed) return { ok: true, flushed: 0, remaining: queue.length };
    if (!force && !isAuto()) return { ok: false, skipped: true, remaining: queue.length };
    if (nav?.onLine === false) return { ok: false, offline: true, remaining: queue.length };
    if (!queue.length) return { ok: true, flushed: 0, remaining: 0 };
    flushing = true;
    try {
      const activeRunId = typeof getActiveRunId === 'function' ? String(getActiveRunId() || '') : '';
      const { flushed, deferred, nextQueue, lastOffline } = await drainQueue(queue, activeRunId);
      writeOutbox(storage, nextQueue);
      if (!nextQueue.length) emitSync('synced');
      else if (deferred < nextQueue.length) emitSync('queued', { offline: lastOffline });
      return { ok: true, flushed, deferred, remaining: nextQueue.length };
    } finally {
      flushing = false;
    }
  }

  const listPendingOutbox = () =>
    readOutbox(storage).map((it) => ({ id: it.runId, run_id: it.runId, pending: true, ...(it.summary || {}) }));

  async function listMyReplays({ limit = REPLAY_LIST_MAX_LIMIT, offset = 0 } = {}) {
    const pending = listPendingOutbox();
    /**
     * @param {string} error
     * @param {Record<string, any>} [extra]
     */
    const fail = (error, extra = {}) => ({
      ok: false,
      offline: true,
      replays: [],
      pending,
      total: 0,
      error,
      ...extra,
    });
    if (!isApi()) return fail('unavailable');
    if (nav?.onLine === false) return fail('offline');
    try {
      const res = await fetchFn(
        `${endpoint}?action=list&limit=${Math.max(1, Math.min(REPLAY_LIST_MAX_LIMIT, limit | 0))}&offset=${Math.max(0, offset | 0)}`,
        {
          method: 'GET',
          headers: { 'X-IB-Player-Token': resolveToken() },
          credentials: 'same-origin',
        }
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && Array.isArray(json.replays))
        return {
          ok: true,
          offline: false,
          replays: json.replays,
          pending,
          total: Number(json.total) || json.replays.length,
        };
      return fail(json?.error || `http_${res.status}`, {
        offline: res.status === 404 || res.status >= 500,
        status: res.status,
      });
    } catch {
      return fail('network_error');
    }
  }

  async function downloadReplay(id, { scope = 'player' } = {}) {
    const cleanId = typeof id === 'string' ? id.trim().toLowerCase() : '';
    if (!REPLAY_ID_RE.test(cleanId)) return { ok: false, status: 400, error: 'invalid_id' };
    if (!isApi()) return { ok: false, status: 0, error: 'unavailable' };
    try {
      const res = await fetchFn(`${endpoint}?action=download&id=${encodeURIComponent(cleanId)}`, {
        method: 'GET',
        credentials: 'same-origin',
        ...(scope === 'admin' ? {} : { headers: { 'X-IB-Player-Token': resolveToken() } }),
      });
      if (!res.ok)
        return {
          ok: false,
          status: res.status,
          error: (await res.json().catch(() => null))?.error || `http_${res.status}`,
        };
      const buf = await res.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > IBR2_MAX_IMPORT_BYTES)
        return { ok: false, status: HTTP_PAYLOAD_TOO_LARGE, error: 'payload_size_out_of_bounds' };
      const sv = Number.parseInt(res.headers?.get?.('X-IB-Replay-Sim-Version') || '', 10);
      return {
        ok: true,
        status: res.status,
        id: cleanId,
        bytes: new Uint8Array(buf),
        simVersion: Number.isInteger(sv) && sv > 0 ? sv : null,
        sha256: res.headers?.get?.('X-IB-Replay-Sha256') || '',
      };
    } catch {
      return { ok: false, status: 0, error: 'network_error' };
    }
  }

  async function deleteReplay(id, { pendingRunId = null } = {}) {
    const cleanId = typeof id === 'string' ? id.trim().toLowerCase() : '';
    if (pendingRunId) {
      removeEntry(pendingRunId);
      emitSync(readOutbox(storage).length ? 'queued' : 'idle');
      if (!REPLAY_ID_RE.test(cleanId)) return { ok: true, localOnly: true, runId: pendingRunId };
    }
    if (!REPLAY_ID_RE.test(cleanId)) return { ok: false, status: 400, error: 'invalid_id' };
    if (!isApi()) return { ok: false, status: 0, error: 'unavailable' };
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-IB-Player-Token': resolveToken() },
        body: new URLSearchParams({ action: 'player_delete', id: cleanId }).toString(),
        credentials: 'same-origin',
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok)
        return {
          ok: true,
          status: res.status,
          id: cleanId,
          softDeleted: Boolean(json.soft_deleted),
          playerDeletedAt: json.player_deleted_at || null,
        };
      return { ok: false, status: res.status, error: json?.error || `http_${res.status}` };
    } catch {
      return { ok: false, status: 0, error: 'network_error' };
    }
  }

  const onOnline = () => flushOutbox().catch(() => {});
  win?.addEventListener?.('online', onOnline);

  return {
    getPlayerToken: resolveToken,
    isAutoUploadEnabled: isAuto,
    getSyncState: () => ({ ...lastSync, pending: readOutbox(storage).length }),
    enqueueSync,
    checkpointAsync,
    flushPendingSync: (opts = {}) => {
      let n = 0;
      const keepalive = Boolean(opts?.keepalive);
      for (const [id, o] of scheduled) if (enqueueSync({ ...o, runId: id, keepalive }).ok) n++;
      return n;
    },
    uploadNow,
    scheduleRunUpload,
    flushOutbox,
    listPendingOutbox,
    readPendingOutboxBytes: (id) => {
      const h = readOutbox(storage).find((it) => it.runId === id);
      return h ? base64ToBytes(h.bytesB64, IBR2_MAX_CLOUD_UPLOAD_BYTES) : null;
    },
    removePendingOutbox: (id) => {
      if (!id) return false;
      const queue = readOutbox(storage);
      const next = queue.filter((it) => it.runId !== id);
      if (next.length === queue.length) return false;
      if (!writeOutbox(storage, next)) return false;
      emitSync(next.length ? 'queued' : 'idle');
      return true;
    },
    listMyReplays,
    downloadReplay,
    deleteReplay,
    noteBootReady: () => {
      if (disposed || !isAuto() || !readOutbox(storage).length) return;
      if (bootTimer !== null) clearTimeout(bootTimer);
      bootTimer = setTimeout(() => ((bootTimer = null), flushOutbox().catch(() => {})), bootDelayMs);
    },
    dispose: () => {
      disposed = true;
      scheduled.clear();
      if (bootTimer !== null) clearTimeout(bootTimer);
      bootTimer = null;
      win?.removeEventListener?.('online', onOnline);
    },
  };
}
