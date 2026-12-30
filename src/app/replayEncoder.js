// @ts-check
import { MS_PER_SEC } from '../core/time.js';
import {
  IBR2_MAX_IMPORT_BYTES,
  LAST_REPLAY_STORAGE_KEY,
  LIVE_FLAG,
  SIM_COMPAT_VERSION,
  base64ToBytes,
  bytesToBase64,
  compressReplayBinary,
  decodeReplayBinary,
  decompressReplayBinary,
  encodeReplayBinary,
  hasSavedLocalReplay,
} from '../core/replayFormat.js';
import { summarizeTransitionAuditForMeta } from '../core/transitionContract.js';
import { sanitizeReplayEvents } from '../core/replayMarkers.js';
import { stampReplaySeasonMeta } from '../core/ibr2SeasonContract.js';

/** Re-exported `localStorage` key for the latest saved IBR2 replay. */
export { LAST_REPLAY_STORAGE_KEY };

/** Default pre-allocated SoA ring capacity (ticks; 120s at 60 Hz). */
export const INITIAL_CAPACITY = 7200;

/** Floor on initial SoA typed-array capacity (ticks). */
const MIN_SOA_CAPACITY = 64;
/** Canonical fixed simulation tick rate encoded in IBR2 payloads (Hz). */
const DEFAULT_TICK_HZ = 60;
/** GZIP header magic bytes (`0x1F 0x8B`) used to detect already-compressed local payloads. */
const GZIP_MAGIC_B0 = 0x1f;
const GZIP_MAGIC_B1 = 0x8b;

/**
 * Decodes a stored base64 IBR2 string strictly within `IBR2_MAX_IMPORT_BYTES`.
 *
 * @param {string} b64 Base64-encoded IBR2 payload.
 * @returns {Uint8Array} Decoded binary bytes.
 * @throws {Error} When input is missing, invalid base64, or exceeds the size limit.
 */
export function decodeB64Strict(b64) {
  const bytes = base64ToBytes(b64, IBR2_MAX_IMPORT_BYTES);
  if (!bytes) throw new Error('Stored IBR2 base64 payload missing or exceeds safety limit');
  return bytes;
}

/**
 * @typedef {Object} SoaInputStore
 * @property {(vx: number, vy: number, vb: number, vbr: number, vf: number) => void} push Appends one quantized tick sample (doubling capacity on overflow).
 * @property {() => void} reset Resets length to 0 without deallocating typed buffers.
 * @property {() => number} getLength Returns recorded tick count.
 * @property {() => number} getCapacity Returns current typed-array capacity (ticks).
 * @property {() => { totalTicks: number, sx: Int16Array, sy: Int16Array, boost: Uint8Array, brake: Uint8Array, flags: Uint16Array }} snapshotViews Returns subarray views over the recorded prefix.
 */

/**
 * Creates a Struct-of-Arrays (SoA) typed-array store for per-tick quantized player inputs.
 * Avoids per-tick object allocations during live recording; doubles backing buffers on growth.
 *
 * @param {number} [initialCap] Initial capacity in ticks (clamped to `>= 64`).
 * @returns {SoaInputStore} SoA input buffer store.
 */
export function createSoaStore(initialCap = INITIAL_CAPACITY) {
  let cap = Math.max(MIN_SOA_CAPACITY, initialCap | 0);
  let len = 0;
  let sx = new Int16Array(cap);
  let sy = new Int16Array(cap);
  let boost = new Uint8Array(cap);
  let brake = new Uint8Array(cap);
  let flags = new Uint16Array(cap);
  /**
   * @template {Int16Array | Uint8Array | Uint16Array} T
   * @param {T} a
   * @param {new (length: number) => T} C
   * @returns {T}
   */
  const grow = (a, C) => {
    const n = new C(cap);
    n.set(/** @type {any} */ (a));
    return n;
  };
  return {
    push(vx, vy, vb, vbr, vf) {
      if (len >= cap) {
        cap *= 2;
        sx = grow(sx, Int16Array);
        sy = grow(sy, Int16Array);
        boost = grow(boost, Uint8Array);
        brake = grow(brake, Uint8Array);
        flags = grow(flags, Uint16Array);
      }
      sx[len] = vx;
      sy[len] = vy;
      boost[len] = vb;
      brake[len] = vbr;
      flags[len] = vf;
      len++;
    },
    reset: () => (len = 0),
    getLength: () => len,
    getCapacity: () => cap,
    snapshotViews: () => ({
      totalTicks: len,
      sx: sx.subarray(0, len),
      sy: sy.subarray(0, len),
      boost: boost.subarray(0, len),
      brake: brake.subarray(0, len),
      flags: flags.subarray(0, len),
    }),
  };
}

/**
 * Synchronously validates a pre-decoded IBR2 object or decodes a raw `ArrayBuffer`/view.
 *
 * @param {any} payload Decoded IBR2 replay object or raw uncompressed binary buffer.
 * @returns {any} Validated decoded IBR2 payload.
 * @throws {Error} On missing or unsupported payload.
 */
export function decodeSyncOrDecoded(payload) {
  if (!payload) throw new Error('Missing replay payload');
  if (payload.format === 'IBR2' && payload.sx && payload.sy && payload.flags) return payload;
  if (payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) return decodeReplayBinary(payload);
  throw new Error('Unsupported replay payload (expected IBR2 decoded object or binary buffer)');
}

/**
 * Asynchronously decompresses and decodes raw (or gzip-wrapped) IBR2 replay bytes,
 * passing through an already-decoded IBR2 object unchanged.
 *
 * @param {any} bytes Raw bytes, `ArrayBuffer`, or pre-decoded IBR2 object.
 * @returns {Promise<any>} Decoded IBR2 payload.
 */
export const decodeReplayBytes = async (bytes) =>
  bytes?.format === 'IBR2' && bytes.sx && bytes.sy && bytes.flags ? bytes : decompressReplayBinary(bytes);

/**
 * Builds a My Replays list summary record from a decoded local IBR2 payload.
 *
 * @param {any} payload Decoded IBR2 replay object.
 * @returns {Record<string, any> | null} Summary record or `null` when empty.
 */
export function buildLocalSummary(payload) {
  if (!payload || (payload.totalTicks ?? 0) <= 0) return null;
  const meta = payload.meta || {};
  const totalTicks = payload.totalTicks || 0;
  const runId = typeof meta.runId === 'string' ? meta.runId : '';
  const resolvedSectorId =
    meta.levelSchemaVersion === 2 && Number.isInteger(meta.levelId) ? meta.levelId : payload.startLevel || 1;
  const base = {
    id: runId || 'local:last',
    run_id: runId,
    local: true,
    seed: payload.seed || 0,
    sector_id: resolvedSectorId,
  };
  const stats = {
    total_ticks: totalTicks,
    duration_ms: Math.round((totalTicks * MS_PER_SEC) / (payload.tickHz || DEFAULT_TICK_HZ)),
    score: Number(meta.finalScore) || 0,
  };
  const ver = { outcome: String(meta.endFsm || 'LOCAL').toUpperCase(), sim_version: Number(meta.simVersion) || 1 };
  return Object.assign(base, stats, ver, {
    app_version: String(meta.buildVersion || ''),
    git_sha: String(meta.commitShort || ''),
    created_at: meta.recordedAt || '',
  });
}

/**
 * Packs live ship action/bank states into the 16-bit `LIVE_FLAG` bitmask for one tick.
 *
 * @param {Record<string, any>} state Mutable gameplay state (`fireHeld`, `rmbHeld`, `autoFire`).
 * @param {number} rollDir Barrel roll trigger direction (`1` left, `-1` right, `0` none).
 * @param {boolean} bombPulse Whether a Nova Bomb fired on this tick.
 * @param {number} bank Wing bank state (`1` left, `-1` right, `0` level).
 * @returns {number} Packed `LIVE_FLAG` bitmask.
 */
export function packDriverFlags(state, rollDir, bombPulse, bank) {
  let f = 0;
  if (state.fireHeld) f |= LIVE_FLAG.FIRE;
  if (state.rmbHeld) f |= LIVE_FLAG.LOCK;
  if (state.autoFire) f |= LIVE_FLAG.AUTO_FIRE;
  if (rollDir > 0) f |= LIVE_FLAG.ROLL_L;
  else if (rollDir < 0) f |= LIVE_FLAG.ROLL_R;
  if (bombPulse) f |= LIVE_FLAG.BOMB;
  if (bank > 0) f |= LIVE_FLAG.BANK_L;
  else if (bank < 0) f |= LIVE_FLAG.BANK_R;
  return f;
}

/**
 * Creates export, compression, `localStorage` persistence, and summary helpers bound to a
 * `replayRecorder` state bag and SoA store.
 *
 * @param {{ r: Record<string, any>, state: Record<string, any>, sim: any, store: SoaInputStore, checkpoints: any, isReplayMode: () => boolean, hasLiveRecording: () => boolean, maybeCaptureSectorBoundary: (ticks: number) => void, getLiveEvents?: (() => Array<any>) | null }} ctx Recorder internals.
 * @returns {Record<string, any>} Replay persistence operations.
 */
export function createReplayPersistenceOps({
  r,
  state,
  sim,
  store,
  checkpoints,
  isReplayMode,
  hasLiveRecording,
  maybeCaptureSectorBoundary,
  getLiveEvents = null,
}) {
  function exportRecording() {
    if (r.mode === 'record' || r.mode === 'record_ended') maybeCaptureSectorBoundary(r.tick);
    const scp = checkpoints.exportBase64Map();
    const transitionAudit = summarizeTransitionAuditForMeta(sim?.getTransitionAudit?.() ?? null);
    /** @type {Record<string, any>} */
    const meta = {
      ...r.recordedMeta,
      simVersion: r.recordedMeta.simVersion ?? SIM_COMPAT_VERSION,
      finalScore: state.score,
      endFsm: state.fsm?.current || null,
    };
    stampReplaySeasonMeta(meta, null, r.startLevel);
    if (r.currentRunId) meta.runId = r.currentRunId;
    if (transitionAudit) meta.transitionAudit = transitionAudit;
    if (scp) meta.sectorCheckpoints = scp;
    const rawEvents = getLiveEvents?.();
    if (Array.isArray(rawEvents) && rawEvents.length > 0) {
      const cleanEvents = sanitizeReplayEvents(rawEvents, store.getLength());
      if (cleanEvents.length > 0) meta.events = cleanEvents;
    }
    return {
      format: 'IBR2',
      seed: r.seed,
      startLevel: r.startLevel,
      jumpToBoss: r.jumpToBoss,
      debrisBudgetMode: r.debrisBudgetMode,
      fixedVisualStep: r.fixedVisualStep,
      tickHz: DEFAULT_TICK_HZ,
      meta,
      ...store.snapshotViews(),
    };
  }

  const snapshotRecordingCopy = () => {
    const rec = exportRecording();
    return {
      ...rec,
      meta: { ...rec.meta },
      sx: rec.sx.slice(),
      sy: rec.sy.slice(),
      boost: rec.boost.slice(),
      brake: rec.brake.slice(),
      flags: rec.flags.slice(),
    };
  };
  const exportCurrentPayload = () => {
    if (!isReplayMode()) return exportRecording();
    const scp = checkpoints.exportBase64Map();
    return { ...r.replayData, meta: { ...(r.replayData.meta || {}), ...(scp ? { sectorCheckpoints: scp } : {}) } };
  };
  const exportBinary = () => encodeReplayBinary(exportCurrentPayload());
  const exportCompressed = () => compressReplayBinary(exportCurrentPayload());

  function writeStorageBytes(storage, bytes) {
    try {
      storage.setItem(LAST_REPLAY_STORAGE_KEY, bytesToBase64(bytes));
      return { ok: true, bytes: bytes.byteLength, ticks: store.getLength() };
    } catch {
      return { ok: false, reason: 'storage_error' };
    }
  }

  function saveLastReplay({ storage = globalThis.localStorage, syncOnly = false } = {}) {
    if (!storage || !store.getLength())
      return syncOnly ? { ok: false, reason: 'empty' } : Promise.resolve({ ok: false, reason: 'empty' });
    if (syncOnly) return writeStorageBytes(storage, exportBinary());
    return exportCompressed()
      .then((gz) => writeStorageBytes(storage, gz))
      .catch(() => writeStorageBytes(storage, exportBinary()));
  }

  async function exportLastReplayBytes({ storage = globalThis.localStorage } = {}) {
    if (isReplayMode() || store.getLength() > 0) {
      const ticks = isReplayMode() ? r.replayData.totalTicks || 0 : store.getLength();
      return {
        bytes: await exportCompressed().catch(() => exportBinary()),
        filename: `iron-bastion-${r.seed || 0}-${ticks}t.ibr2`,
      };
    }
    const b64 = storage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    if (!b64) return null;
    const rawBytes = decodeB64Strict(b64);
    const d = await decompressReplayBinary(rawBytes);
    return { bytes: rawBytes, filename: `iron-bastion-${d.seed || 0}-${d.totalTicks || 0}t.ibr2` };
  }

  async function readLastReplaySummary({ storage = globalThis.localStorage } = {}) {
    if (hasLiveRecording()) return buildLocalSummary(exportRecording());
    const b64 = storage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    if (b64)
      try {
        const s = buildLocalSummary(await decompressReplayBinary(decodeB64Strict(b64)));
        if (s) return s;
      } catch {}
    return isReplayMode() ? buildLocalSummary(r.replayData) : null;
  }

  async function readLastReplayForUpload({ storage = globalThis.localStorage } = {}) {
    if (hasLiveRecording())
      return { recording: snapshotRecordingCopy(), compressedBytes: null, runId: r.currentRunId || null };
    const b64 = storage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    if (!b64) return null;
    try {
      const raw = decodeB64Strict(b64);
      const dec = await decompressReplayBinary(raw);
      return {
        recording: dec,
        compressedBytes: raw.byteLength >= 2 && raw[0] === GZIP_MAGIC_B0 && raw[1] === GZIP_MAGIC_B1 ? raw : null,
        runId: dec?.meta?.runId || null,
      };
    } catch {
      return null;
    }
  }

  function clearLastReplay({ storage = globalThis.localStorage } = {}) {
    try {
      storage?.removeItem?.(LAST_REPLAY_STORAGE_KEY);
    } catch {}
    if (r.mode !== 'record' && r.mode !== 'record_ended' && r.mode !== 'replay') {
      store.reset();
      r.currentRunId = null;
      if (r.mode === 'replay_done') ((r.replayData = null), (r.mode = 'idle'));
    }
  }

  const hasRecordedRun = () => store.getLength() > 0 || isReplayMode();
  const hasLastReplay = (storage = globalThis.localStorage) => hasRecordedRun() || hasSavedLocalReplay(storage);

  return {
    exportRecording,
    snapshotRecordingCopy,
    exportBinary,
    exportCompressed,
    saveLastReplay,
    exportLastReplayBytes,
    readLastReplaySummary,
    readLastReplayForUpload,
    clearLastReplay,
    hasRecordedRun,
    hasLastReplay,
  };
}
