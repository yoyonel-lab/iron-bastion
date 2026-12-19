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

export { LAST_REPLAY_STORAGE_KEY };

export const INITIAL_CAPACITY = 7200;

export function decodeB64Strict(b64) {
  const bytes = base64ToBytes(b64, IBR2_MAX_IMPORT_BYTES);
  if (!bytes) throw new Error('Stored IBR2 base64 payload missing or exceeds safety limit');
  return bytes;
}

export function createSoaStore(initialCap = INITIAL_CAPACITY) {
  let cap = Math.max(64, initialCap | 0);
  let len = 0;
  let sx = new Int16Array(cap);
  let sy = new Int16Array(cap);
  let boost = new Uint8Array(cap);
  let brake = new Uint8Array(cap);
  let flags = new Uint16Array(cap);
  const grow = (a, C) => {
    const n = new C(cap);
    n.set(a);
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

export function decodeSyncOrDecoded(payload) {
  if (!payload) throw new Error('Missing replay payload');
  if (payload.format === 'IBR2' && payload.sx && payload.sy && payload.flags) return payload;
  if (payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) return decodeReplayBinary(payload);
  throw new Error('Unsupported replay payload (expected IBR2 decoded object or binary buffer)');
}

export const decodeReplayBytes = async (bytes) =>
  bytes?.format === 'IBR2' && bytes.sx && bytes.sy && bytes.flags ? bytes : decompressReplayBinary(bytes);

export function buildLocalSummary(payload) {
  if (!payload || (payload.totalTicks ?? 0) <= 0) return null;
  const meta = payload.meta || {};
  const totalTicks = payload.totalTicks || 0;
  const runId = typeof meta.runId === 'string' ? meta.runId : '';
  const base = {
    id: runId || 'local:last',
    run_id: runId,
    local: true,
    seed: payload.seed || 0,
    sector_id: payload.startLevel || 1,
  };
  const stats = {
    total_ticks: totalTicks,
    duration_ms: Math.round((totalTicks * 1000) / (payload.tickHz || 60)),
    score: Number(meta.finalScore) || 0,
  };
  const ver = { outcome: String(meta.endFsm || 'LOCAL').toUpperCase(), sim_version: Number(meta.simVersion) || 1 };
  return Object.assign(base, stats, ver, {
    app_version: String(meta.buildVersion || ''),
    git_sha: String(meta.commitShort || ''),
    created_at: meta.recordedAt || '',
  });
}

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

export function createReplayPersistenceOps({
  r,
  state,
  sim,
  store,
  checkpoints,
  isReplayMode,
  hasLiveRecording,
  maybeCaptureSectorBoundary,
}) {
  function exportRecording() {
    if (r.mode === 'record') maybeCaptureSectorBoundary(r.tick);
    const scp = checkpoints.exportBase64Map();
    const transitionAudit = summarizeTransitionAuditForMeta(sim?.getTransitionAudit?.() ?? null);
    const meta = {
      ...r.recordedMeta,
      simVersion: r.recordedMeta.simVersion ?? SIM_COMPAT_VERSION,
      finalScore: state.score,
      endFsm: state.fsm?.current || null,
    };
    if (r.currentRunId) meta.runId = r.currentRunId;
    if (transitionAudit) meta.transitionAudit = transitionAudit;
    if (scp) meta.sectorCheckpoints = scp;
    return {
      format: 'IBR2',
      seed: r.seed,
      startLevel: r.startLevel,
      jumpToBoss: r.jumpToBoss,
      debrisBudgetMode: r.debrisBudgetMode,
      fixedVisualStep: r.fixedVisualStep,
      tickHz: 60,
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
        compressedBytes: raw.byteLength >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? raw : null,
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
    if (r.mode !== 'recording' && r.mode !== 'replay') {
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
