import {
  IBR2_MAX_CLOUD_UPLOAD_BYTES,
  IBR2_MAX_IMPORT_BYTES,
  SIM_COMPAT_VERSION,
  compressReplayBinary,
  encodeReplayBinary,
} from '../core/replayFormat.js';

export const PLAYER_TOKEN_STORAGE_KEY = 'ib_player_token';
export const REPLAY_OUTBOX_STORAGE_KEY = 'ib_replay_outbox_v1';
export const MIN_INTERRUPTED_UPLOAD_TICKS = 600; // 10s @ 60 Hz minimum for background pagehide/hidden enqueue

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '']);
const PLAYER_TOKEN_RE = /^[a-zA-Z0-9_-]{32,128}$/;
const REPLAY_ID_RE = /^[a-f0-9]{16,32}$/;
const RUN_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const MAX_OUTBOX_ITEMS = 6;
const MAX_OUTBOX_TOTAL_B64 = 900_000;
const MAX_ATTEMPTS = 8;
const BOOT_FLUSH_DELAY_MS = 2200;

function randomHex(byteLen, cryptoObj = globalThis.crypto) {
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const buf = new Uint8Array(byteLen);
    cryptoObj.getRandomValues(buf);
    let out = '';
    for (let i = 0; i < buf.length; i++) out += buf[i].toString(16).padStart(2, '0');
    return out;
  }
  let out = '';
  while (out.length < byteLen * 2) {
    out += Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, '0');
  }
  return out.slice(0, byteLen * 2);
}

/** Generates a safe server-compatible run identifier (`^[a-zA-Z0-9_-]{8,64}$`). */
export function generateRunId(cryptoObj = globalThis.crypto) {
  const ts = Date.now().toString(36);
  return `run_${ts}_${randomHex(8, cryptoObj)}`.slice(0, 48);
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.byteLength)));
  }
  return btoa(bin);
}

function base64ToBytes(b64, maxBytes = IBR2_MAX_IMPORT_BYTES) {
  if (typeof b64 !== 'string' || b64.length === 0) return null;
  if (b64.length > Math.ceil((maxBytes * 4) / 3) + 16) return null;
  try {
    const bin = atob(b64);
    if (bin.length > maxBytes) return null;
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * Returns or lazily creates the 256-bit opaque client token stored in `localStorage` (`ib_player_token`).
 * Zero cookies, zero IP persistence (ADR-0012 Option 1B).
 */
export function getOrCreatePlayerToken({ storage = globalThis.localStorage, cryptoObj = globalThis.crypto } = {}) {
  try {
    const existing = storage?.getItem?.(PLAYER_TOKEN_STORAGE_KEY);
    if (typeof existing === 'string' && PLAYER_TOKEN_RE.test(existing.trim())) {
      return existing.trim();
    }
  } catch {}
  const token = randomHex(32, cryptoObj);
  try {
    storage?.setItem?.(PLAYER_TOKEN_STORAGE_KEY, token);
  } catch {}
  return token;
}

/** Determines whether background auto-upload to cloud replays should run in this context. */
export function shouldEnableReplayCloud({
  settings,
  win = globalThis.window,
  nav = globalThis.navigator,
  urlParams = null,
} = {}) {
  if (settings?.replayCloud === false) return false;
  if (urlParams?.get?.('noReplayCloud') === '1') return false;
  if (urlParams?.get?.('capture') === '1' || urlParams?.get?.('replay') || urlParams?.get?.('reveal')) {
    return false;
  }
  const forced = urlParams?.get?.('replayCloud') === '1';
  if (nav?.webdriver && !forced) return false;
  if (forced) return true;
  const proto = win?.location?.protocol ?? '';
  const host = (win?.location?.hostname ?? '').toLowerCase();
  if (proto === 'file:' || LOCAL_HOSTS.has(host)) return false;
  return true;
}

function readOutbox(storage) {
  if (!storage?.getItem) return [];
  try {
    const raw = storage.getItem(REPLAY_OUTBOX_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.runId === 'string' &&
        RUN_ID_RE.test(item.runId) &&
        typeof item.bytesB64 === 'string' &&
        item.bytesB64.length > 0
    );
  } catch {
    return [];
  }
}

function trimOutbox(items) {
  const list = items.slice(-MAX_OUTBOX_ITEMS);
  let total = list.reduce((acc, it) => acc + (it.bytesB64?.length || 0), 0);
  while (list.length > 1 && total > MAX_OUTBOX_TOTAL_B64) {
    const dropped = list.shift();
    total -= dropped?.bytesB64?.length || 0;
  }
  return list;
}

function writeOutbox(storage, items) {
  if (!storage?.setItem) return false;
  const trimmed = trimOutbox(items);
  if (trimmed.length === 0) {
    try {
      storage.removeItem?.(REPLAY_OUTBOX_STORAGE_KEY);
    } catch {}
    return true;
  }
  let candidate = trimmed;
  while (candidate.length > 0) {
    try {
      storage.setItem(REPLAY_OUTBOX_STORAGE_KEY, JSON.stringify(candidate));
      return true;
    } catch {
      candidate = candidate.slice(1);
    }
  }
  return false;
}

function buildUploadForm(entry, bytes, playerToken) {
  const form = new FormData();
  form.set('player_token', playerToken);
  form.set('run_id', entry.runId);
  if (entry.sessionId) form.set('session_id', entry.sessionId);
  if (entry.writeKey) form.set('write_key', entry.writeKey);
  if (entry.deviceType) form.set('device_type', entry.deviceType);
  if (entry.gpuProfile) form.set('gpu_profile', entry.gpuProfile);
  form.set('replay', new Blob([bytes], { type: 'application/octet-stream' }), `${entry.runId}.ibr2`);
  return form;
}

function isRetryableStatus(status) {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

async function encodeAndCompressRun(recording, preCompressedBytes) {
  if (preCompressedBytes instanceof Uint8Array && preCompressedBytes.byteLength > 0) {
    return preCompressedBytes;
  }
  try {
    return await compressReplayBinary(recording);
  } catch {
    return encodeReplayBinary(recording);
  }
}

function scheduleDeferred(fn, win) {
  if (typeof win?.requestIdleCallback === 'function') {
    win.requestIdleCallback(() => fn(), { timeout: 120 });
    return;
  }
  setTimeout(fn, 0);
}

/**
 * Client-side IBR2 cloud replay service (ADR-0012 Lot 2):
 * - Non-blocking end-of-run gzip encode + `multipart/form-data` upload.
 * - Offline-tolerant `localStorage` outbox with FIFO quota & retry on boot/`online`.
 * - Player-isolated history listing (`X-IB-Player-Token`) & owner/admin binary download.
 */
export function createReplayCloudClient({
  settings = null,
  endpoint = './api/replays.php',
  getUploadContext = () => null,
  getActiveRunId = () => '',
  urlParams = null,
  bootDelayMs = BOOT_FLUSH_DELAY_MS,
  win = globalThis.window,
  nav = globalThis.navigator,
  storage = globalThis.localStorage,
  fetchFn = globalThis.fetch,
  onSyncStatusChange = null,
} = {}) {
  const cryptoObj = win?.crypto || globalThis.crypto;
  const inFlightRunIds = new Set();
  const pendingScheduled = new Map();
  let cachedToken = null;
  let flushing = false;
  let bootTimer = null;
  let disposed = false;
  let lastSyncState = { status: 'idle', pending: readOutbox(storage).length, lastReplay: null };

  const resolveToken = () => {
    if (!cachedToken) cachedToken = getOrCreatePlayerToken({ storage, cryptoObj });
    return cachedToken;
  };

  const isAutoUploadEnabled = () => shouldEnableReplayCloud({ settings, win, nav, urlParams });
  const isApiAllowed = () => (win?.location?.protocol ?? '') !== 'file:' && typeof fetchFn === 'function';

  function emitSync(status, extra = {}) {
    const pending = readOutbox(storage).length;
    lastSyncState = { status, pending, lastReplay: extra.replay ?? lastSyncState.lastReplay, ...extra };
    onSyncStatusChange?.(lastSyncState);
  }

  function enqueueEntry(entry) {
    const items = readOutbox(storage).filter((it) => it.runId !== entry.runId);
    items.push(entry);
    writeOutbox(storage, items);
  }

  function removeEntry(runId) {
    const items = readOutbox(storage).filter((it) => it.runId !== runId);
    writeOutbox(storage, items);
  }

  async function postEntry(entry, bytes) {
    if (!isApiAllowed()) return { ok: false, retryable: true, status: 0, error: 'fetch_unavailable' };
    if (nav && nav.onLine === false) return { ok: false, retryable: true, status: 0, error: 'offline' };
    if (bytes.byteLength > IBR2_MAX_CLOUD_UPLOAD_BYTES) {
      return { ok: false, retryable: false, status: 413, error: 'payload_too_large' };
    }
    const form = buildUploadForm(entry, bytes, resolveToken());
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        body: form,
        credentials: 'same-origin',
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        return { ok: true, status: res.status, replay: json.replay || null, created: Boolean(json.created) };
      }
      return {
        ok: false,
        retryable: isRetryableStatus(res.status),
        status: res.status,
        error: json?.error || `http_${res.status}`,
      };
    } catch {
      return { ok: false, retryable: true, status: 0, error: 'network_error' };
    }
  }

  function buildSummary(recording, runId) {
    const meta = recording?.meta || {};
    const totalTicks = recording?.totalTicks || 0;
    return {
      run_id: runId,
      seed: recording?.seed || 0,
      sector_id: recording?.startLevel || 1,
      total_ticks: totalTicks,
      duration_ms: Math.round((totalTicks * 1000) / (recording?.tickHz || 60)),
      score: Number(meta.finalScore) || 0,
      outcome: String(meta.endFsm || 'UNKNOWN').toUpperCase(),
      sim_version: Number(meta.simVersion) || SIM_COMPAT_VERSION,
      app_version: String(meta.buildVersion || ''),
      git_sha: String(meta.commitShort || ''),
      created_at: meta.recordedAt || new Date().toISOString(),
    };
  }

  function buildOutboxEntry(recording, safeRunId, bytes) {
    const ctx = getUploadContext?.() || {};
    return {
      runId: safeRunId,
      createdAt: Date.now(),
      attempts: 1,
      sessionId: ctx.telemetryActive && ctx.sessionId ? ctx.sessionId : '',
      writeKey: ctx.telemetryActive && ctx.writeKey ? ctx.writeKey : '',
      deviceType: ctx.deviceType || '',
      gpuProfile: ctx.gpuProfile || recording?.meta?.gpuProfile || '',
      summary: buildSummary(recording, safeRunId),
      bytesB64: bytesToBase64(bytes),
    };
  }

  function resolveSafeRunId(runId, recording) {
    if (typeof runId === 'string' && RUN_ID_RE.test(runId)) return runId;
    const metaId = recording?.meta?.runId;
    if (typeof metaId === 'string' && RUN_ID_RE.test(metaId)) return metaId;
    return generateRunId(cryptoObj);
  }

  /**
   * Synchronously persists a raw (or pre-compressed) IBR2 run into the localStorage outbox.
   * Used both as a write-ahead checkpoint before deferred gzip+POST (prevents loss on fast tab close)
   * and on `pagehide` / `visibilitychange(hidden)` for interrupted live runs (`>= minTicks`).
   */
  function enqueueSync({
    recording = null,
    compressedBytes = null,
    runId = null,
    minTicks = 1,
    bypassAutoCheck = false,
  } = {}) {
    if (!bypassAutoCheck && !isAutoUploadEnabled()) return { ok: false, skipped: true, reason: 'disabled' };
    if (!recording && !(compressedBytes instanceof Uint8Array && compressedBytes.byteLength > 0)) {
      return { ok: false, skipped: true, reason: 'empty' };
    }
    const ticks = recording?.totalTicks ?? 0;
    if (recording && ticks < Math.max(1, minTicks | 0)) {
      return { ok: false, skipped: true, reason: 'too_short' };
    }
    const safeRunId = resolveSafeRunId(runId, recording);
    let bytes;
    try {
      bytes =
        compressedBytes instanceof Uint8Array && compressedBytes.byteLength > 0
          ? compressedBytes
          : encodeReplayBinary(recording);
    } catch {
      return { ok: false, error: 'encode_failed' };
    }
    if (bytes.byteLength > IBR2_MAX_CLOUD_UPLOAD_BYTES) {
      return { ok: false, skipped: true, reason: 'raw_exceeds_limit' };
    }
    const entry = buildOutboxEntry(recording, safeRunId, bytes);
    enqueueEntry(entry);
    return { ok: true, queued: true, runId: safeRunId, bytes: bytes.byteLength };
  }

  /**
   * Synchronously checkpoints any deferred `scheduleRunUpload()` runs still waiting for idle/gzip.
   * Call on `pagehide` / `visibilitychange(hidden)` so closing the tab immediately after Game Over
   * or Victory persists the replay into the outbox without blocking the end-of-run render frame.
   */
  function flushPendingSync() {
    let saved = 0;
    for (const [runId, opts] of pendingScheduled.entries()) {
      const res = enqueueSync({ ...opts, runId });
      if (res.ok) saved++;
    }
    return saved;
  }

  async function uploadNow({ recording, compressedBytes = null, runId = null, bypassAutoCheck = false } = {}) {
    if (!bypassAutoCheck && !isAutoUploadEnabled()) return { ok: false, skipped: true, reason: 'disabled' };
    if ((!recording && !compressedBytes) || (recording && (recording.totalTicks ?? 0) <= 0)) {
      return { ok: false, skipped: true, reason: 'empty' };
    }

    const safeRunId = resolveSafeRunId(runId, recording);
    inFlightRunIds.add(safeRunId);
    try {
      emitSync('uploading', { runId: safeRunId });
      let bytes;
      try {
        bytes = await encodeAndCompressRun(recording, compressedBytes);
      } catch {
        emitSync('error', { runId: safeRunId, error: 'encode_failed' });
        return { ok: false, error: 'encode_failed' };
      }

      if (bytes.byteLength > IBR2_MAX_CLOUD_UPLOAD_BYTES) {
        pendingScheduled.delete(safeRunId);
        removeEntry(safeRunId);
        emitSync('rejected', { runId: safeRunId, error: 'payload_too_large' });
        return { ok: false, status: 413, error: 'payload_too_large' };
      }

      // Write-ahead outbox persistence BEFORE HTTP POST so fast tab-close/reload mid-flight never loses the run
      const entry = buildOutboxEntry(recording, safeRunId, bytes);
      enqueueEntry(entry);
      pendingScheduled.delete(safeRunId);

      const res = await postEntry(entry, bytes);
      if (res.ok) {
        removeEntry(safeRunId);
        emitSync('synced', { runId: safeRunId, replay: res.replay });
        return res;
      }
      if (res.retryable) {
        emitSync('queued', { runId: safeRunId, error: res.error, offline: res.status === 0 });
        return { ...res, queued: true };
      }
      removeEntry(safeRunId);
      emitSync('rejected', { runId: safeRunId, error: res.error });
      return res;
    } finally {
      pendingScheduled.delete(safeRunId);
      inFlightRunIds.delete(safeRunId);
    }
  }

  /**
   * Schedules an asynchronous, zero-freeze upload after the current frame paints.
   * Tracks the immutable snapshot until gzip+outbox write-ahead completes so `flushPendingSync()`
   * on `pagehide`/`hidden` can synchronously persist it if the tab closes before idle fires.
   */
  function scheduleRunUpload(opts = {}) {
    if (!opts.bypassAutoCheck && !isAutoUploadEnabled()) {
      return Promise.resolve({ ok: false, skipped: true, reason: 'disabled' });
    }
    const safeRunId = resolveSafeRunId(opts.runId, opts.recording);
    const nextOpts = { ...opts, runId: safeRunId };
    pendingScheduled.set(safeRunId, nextOpts);
    return new Promise((resolve) => {
      scheduleDeferred(() => {
        if (disposed) {
          pendingScheduled.delete(safeRunId);
          resolve({ ok: false, skipped: true, reason: 'disposed' });
          return;
        }
        uploadNow(nextOpts).then(resolve, () => resolve({ ok: false, error: 'unexpected' }));
      }, win);
    });
  }

  function isRunDeferred(runId, activeRunId) {
    return Boolean(
      (activeRunId && runId === activeRunId) || inFlightRunIds.has(runId) || pendingScheduled.has(runId)
    );
  }

  async function drainQueueItems(queue, activeRunId = '') {
    const nextQueue = [];
    let flushed = 0;
    let deferred = 0;
    let lastOffline = true;
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (isRunDeferred(item.runId, activeRunId)) {
        nextQueue.push(item);
        deferred++;
        continue;
      }
      const bytes = base64ToBytes(item.bytesB64, IBR2_MAX_CLOUD_UPLOAD_BYTES);
      if (!bytes) continue;
      const res = await postEntry(item, bytes);
      if (res.ok) {
        flushed++;
        continue;
      }
      if (res.retryable && (item.attempts || 0) < MAX_ATTEMPTS) {
        lastOffline = res.status === 0;
        nextQueue.push({ ...item, attempts: (item.attempts || 0) + 1 }, ...queue.slice(i + 1));
        break;
      }
    }
    return { flushed, deferred, nextQueue, lastOffline };
  }

  async function flushOutbox({ force = false } = {}) {
    if (flushing || disposed) return { ok: true, flushed: 0, remaining: readOutbox(storage).length };
    if (!force && !isAutoUploadEnabled())
      return { ok: false, skipped: true, remaining: readOutbox(storage).length };
    if (nav && nav.onLine === false) return { ok: false, offline: true, remaining: readOutbox(storage).length };

    const queue = readOutbox(storage);
    if (queue.length === 0) return { ok: true, flushed: 0, remaining: 0 };

    const activeRunId = typeof getActiveRunId === 'function' ? String(getActiveRunId() || '') : '';
    flushing = true;
    try {
      const { flushed, deferred, nextQueue, lastOffline } = await drainQueueItems(queue, activeRunId);
      writeOutbox(storage, nextQueue);
      if (nextQueue.length === 0) {
        emitSync('synced');
      } else if (deferred < nextQueue.length) {
        emitSync('queued', { offline: lastOffline });
      }
      return { ok: true, flushed, deferred, remaining: nextQueue.length };
    } finally {
      flushing = false;
    }
  }

  function listPendingOutbox() {
    return readOutbox(storage).map((item) => ({
      id: item.runId,
      run_id: item.runId,
      pending: true,
      ...(item.summary || {}),
    }));
  }

  function readPendingOutboxBytes(runId) {
    const hit = readOutbox(storage).find((it) => it.runId === runId);
    return hit ? base64ToBytes(hit.bytesB64, IBR2_MAX_CLOUD_UPLOAD_BYTES) : null;
  }

  async function listMyReplays({ limit = 20, offset = 0 } = {}) {
    const pending = listPendingOutbox();
    if (!isApiAllowed()) return { ok: false, offline: true, replays: [], pending, total: 0, error: 'unavailable' };
    if (nav && nav.onLine === false) {
      return { ok: false, offline: true, replays: [], pending, total: 0, error: 'offline' };
    }
    const cap = Math.max(1, Math.min(20, limit | 0));
    const off = Math.max(0, offset | 0);
    const url = `${endpoint}?action=list&limit=${cap}&offset=${off}`;
    try {
      const res = await fetchFn(url, {
        method: 'GET',
        headers: { 'X-IB-Player-Token': resolveToken() },
        credentials: 'same-origin',
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && Array.isArray(json.replays)) {
        return {
          ok: true,
          offline: false,
          replays: json.replays,
          pending,
          total: Number(json.total) || json.replays.length,
        };
      }
      return {
        ok: false,
        offline: res.status === 404 || res.status >= 500,
        status: res.status,
        replays: [],
        pending,
        total: 0,
        error: json?.error || `http_${res.status}`,
      };
    } catch {
      return { ok: false, offline: true, replays: [], pending, total: 0, error: 'network_error' };
    }
  }

  async function downloadReplay(id, { scope = 'player' } = {}) {
    const cleanId = typeof id === 'string' ? id.trim().toLowerCase() : '';
    if (!REPLAY_ID_RE.test(cleanId)) return { ok: false, status: 400, error: 'invalid_id' };
    if (!isApiAllowed()) return { ok: false, status: 0, error: 'unavailable' };

    const isAdmin = scope === 'admin';
    const url = `${endpoint}?action=download&id=${encodeURIComponent(cleanId)}`;
    const fetchOpts = isAdmin
      ? { method: 'GET', credentials: 'same-origin' }
      : { method: 'GET', headers: { 'X-IB-Player-Token': resolveToken() }, credentials: 'same-origin' };
    try {
      const res = await fetchFn(url, fetchOpts);
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        return { ok: false, status: res.status, error: json?.error || `http_${res.status}` };
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength === 0 || buf.byteLength > IBR2_MAX_IMPORT_BYTES) {
        return { ok: false, status: 413, error: 'payload_size_out_of_bounds' };
      }
      const simVerHeader = Number.parseInt(res.headers?.get?.('X-IB-Replay-Sim-Version') || '', 10);
      return {
        ok: true,
        status: res.status,
        id: cleanId,
        bytes: new Uint8Array(buf),
        simVersion: Number.isInteger(simVerHeader) && simVerHeader > 0 ? simVerHeader : null,
        sha256: res.headers?.get?.('X-IB-Replay-Sha256') || '',
      };
    } catch {
      return { ok: false, status: 0, error: 'network_error' };
    }
  }

  async function deleteReplay(id, { pendingRunId = null } = {}) {
    if (pendingRunId) {
      removeEntry(pendingRunId);
      emitSync(readOutbox(storage).length === 0 ? 'idle' : 'queued');
      if (!id || !REPLAY_ID_RE.test(String(id).trim().toLowerCase())) {
        return { ok: true, localOnly: true, runId: pendingRunId };
      }
    }
    const cleanId = typeof id === 'string' ? id.trim().toLowerCase() : '';
    if (!REPLAY_ID_RE.test(cleanId)) return { ok: false, status: 400, error: 'invalid_id' };
    if (!isApiAllowed()) return { ok: false, status: 0, error: 'unavailable' };
    try {
      const body = new URLSearchParams({ action: 'player_delete', id: cleanId });
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-IB-Player-Token': resolveToken(),
        },
        body: body.toString(),
        credentials: 'same-origin',
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        return {
          ok: true,
          status: res.status,
          id: cleanId,
          softDeleted: Boolean(json.soft_deleted),
          playerDeletedAt: json.player_deleted_at || null,
        };
      }
      return { ok: false, status: res.status, error: json?.error || `http_${res.status}` };
    } catch {
      return { ok: false, status: 0, error: 'network_error' };
    }
  }

  const onOnline = () => {
    flushOutbox().catch(() => {});
  };
  win?.addEventListener?.('online', onOnline);

  function noteBootReady() {
    if (disposed || !isAutoUploadEnabled()) return;
    if (readOutbox(storage).length === 0) return;
    if (bootTimer !== null) clearTimeout(bootTimer);
    bootTimer = setTimeout(() => {
      bootTimer = null;
      flushOutbox().catch(() => {});
    }, bootDelayMs);
  }

  function dispose() {
    disposed = true;
    pendingScheduled.clear();
    if (bootTimer !== null) {
      clearTimeout(bootTimer);
      bootTimer = null;
    }
    win?.removeEventListener?.('online', onOnline);
  }

  return {
    getPlayerToken: resolveToken,
    isAutoUploadEnabled,
    getSyncState: () => ({ ...lastSyncState, pending: readOutbox(storage).length }),
    enqueueSync,
    flushPendingSync,
    uploadNow,
    scheduleRunUpload,
    flushOutbox,
    listPendingOutbox,
    readPendingOutboxBytes,
    removePendingOutbox: (runId) => {
      if (!runId) return;
      removeEntry(runId);
      emitSync(readOutbox(storage).length === 0 ? 'idle' : 'queued');
    },
    listMyReplays,
    downloadReplay,
    deleteReplay,
    noteBootReady,
    dispose,
  };
}
