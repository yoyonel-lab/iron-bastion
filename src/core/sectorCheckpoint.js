// @ts-check
import { GAME_STATE } from './gameFsm.js';
import { toUint8View } from './replayFormat.js';

/** Compact 192-byte binary sector-boundary mini-checkpoint codec (see docs/specs/ibr2_sector_checkpoint.ksy). */
/** Binary format magic byte (`0xc1`) stored at byte offset `0`. */
export const SECTOR_CHECKPOINT_MAGIC = 0xc1;

/** Fixed binary payload length in bytes (`192`, divisible by 3 so base64 encoding has zero `=` padding). */
export const SECTOR_CHECKPOINT_BYTES = 192;

/** Exact base64 character length (`256`) of an encoded 192-byte sector checkpoint. */
export const SECTOR_CHECKPOINT_B64_LEN = (SECTOR_CHECKPOINT_BYTES / 3) * 4;
const CHECKPOINT_B64_RE = /^[A-Za-z0-9+/]{256}$/;
const MAX_CHECKPOINT_TICK = 60 * 60 * 60 * 2;
const MAX_CHECKPOINT_XFADE_MS = 60000;

/** Ordered FSM states indexed by byte `2` (`0..3`) in the binary checkpoint header. */
export const CHECKPOINT_FSM_STATES = Object.freeze([
  GAME_STATE.STAGE_INTRO,
  GAME_STATE.STAGE_WARP,
  GAME_STATE.CORRIDOR_PLAY,
  GAME_STATE.BOSS_COMBAT,
]);

/** Ordered BGM track keys indexed by byte `6` (`0..6`, where `0` denotes silent/`null`). */
export const CHECKPOINT_BGM_TRACKS = Object.freeze([
  null,
  'phase1',
  'boss1',
  'level2',
  'boss2',
  'level3',
  'boss3',
]);

/** Bitmask flags packed into byte `5` of the 192-byte sector checkpoint header. */
export const CHECKPOINT_FLAG = Object.freeze({
  WAS_BOOSTING: 1 << 0,
  WAS_BRAKING: 1 << 1,
  RMB_HELD: 1 << 2,
  REPLAY_PREV_LOCK: 1 << 3,
  ROLL_DIR_POS: 1 << 4,
  ROLL_BUF_DIR_POS: 1 << 5,
  BGM_PLAYING: 1 << 6,
  BGM_IS_BOSS: 1 << 7,
});

// [offset, key, defaultVal, min, max, label?]
/** @type {Array<[number, string, number, number, number]>} */
const F64_FIELDS = [
  [24, 'simTime', 0, 0, 86400],
  [32, 'worldScrollZ', 0, -1e7, 1e7],
  [40, 'worldSpeed', 72, 0, 1000],
  [48, 'shipPosX', 0, -200, 200],
  [56, 'shipPosY', 6.5, -200, 200],
  [64, 'shipVelX', 0, -500, 500],
  [72, 'shipVelY', 0, -500, 500],
];

/** @type {Array<[number, string, number, number, number]>} */
const F32_FIELDS = [
  [88, 'shield', 100, 0, 200],
  [92, 'boost', 100, 0, 200],
  [96, 'biomeMix', 0, 0, 1],
  [100, 'jungleMix', 0, 0, 1],
  [104, 'pitch', 0, -6.3, 6.3],
  [108, 'pitchVel', 0, -100, 100],
  [112, 'yaw', 0, -6.3, 6.3],
  [116, 'yawVel', 0, -100, 100],
  [120, 'bank', 0, -6.3, 6.3],
  [124, 'bankVel', 0, -100, 100],
  [128, 'rollAngle', 0, -100, 100],
  [132, 'rollTimer', 0, -5, 60],
  [136, 'rollCooldown', 0, -5, 60],
  [140, 'fireCooldown', 0, -5, 60],
  [144, 'trauma', 0, 0, 10],
  [148, 'traumaTime', 0, 0, 86400],
];

/** @type {Array<[number, string]>} */
const U16_STATS = [
  [168, 'enemiesSpawned'],
  [170, 'enemiesKilled'],
  [172, 'ringsSpawned'],
  [174, 'ringsCollected'],
];
/** @type {Array<[number, string]>} */
const U8_STATS = [
  [176, 'barbettesDestroyed'],
  [177, 'gensDestroyed'],
  [178, 'bossesDefeated'],
  [179, 'bombsUsed'],
  [180, 'deaths'],
];
/** @type {Array<[number, string, number]>} */
const MS_TIMERS = [
  [182, 'rollDuration', 0.42],
  [184, 'rollBufferTimer', 0],
  [186, 'fireHoldTime', 0],
  [188, 'rmbHoldTime', 0],
  [190, 'phaseInvulnTimer', 0],
];

const clampInt = (v, max) => {
  const n = Math.round(Number(v) || 0);
  return n < 0 ? 0 : n > max ? max : n;
};
const secToMsU16 = (sec) => clampInt(Math.max(0, Number(sec) || 0) * 1000, 65535);

function readFinite(view, is64, offset, min, max, label) {
  const val = is64 ? view.getFloat64(offset, true) : view.getFloat32(offset, true);
  if (!Number.isFinite(val) || val < min || val > max)
    throw new Error(`Invalid sector checkpoint ${label}: ${val}`);
  return val;
}

function packFlags(snap) {
  const F = CHECKPOINT_FLAG;
  return (
    (snap.wasBoosting ? F.WAS_BOOSTING : 0) |
    (snap.wasBraking ? F.WAS_BRAKING : 0) |
    (snap.rmbHeld ? F.RMB_HELD : 0) |
    (snap.replayPrevLock ? F.REPLAY_PREV_LOCK : 0) |
    ((snap.rollDir ?? 1) >= 0 ? F.ROLL_DIR_POS : 0) |
    ((snap.rollBufferDir ?? 1) >= 0 ? F.ROLL_BUF_DIR_POS : 0) |
    (snap.bgm?.playing ? F.BGM_PLAYING : 0) |
    (snap.bgm?.isBoss ? F.BGM_IS_BOSS : 0)
  );
}

/**
 * Encodes a sector-boundary snapshot into an exact 192-byte Uint8Array (< 200 B).
 * @param {Record<string, any>} snap Simulation state snapshot at a sector boundary.
 * @returns {Uint8Array}
 */
export function encodeSectorCheckpoint(snap) {
  if (!snap || typeof snap !== 'object') throw new Error('Invalid sector checkpoint snapshot');
  const level = Math.max(1, Math.min(255, Math.floor(Number(snap.level) || 1)));
  const fsmIdx = CHECKPOINT_FSM_STATES.indexOf(snap.fsmState);
  if (fsmIdx < 0) throw new Error(`Unsupported checkpoint FSM state: ${snap.fsmState}`);

  const out = new Uint8Array(SECTOR_CHECKPOINT_BYTES);
  const view = new DataView(out.buffer);
  out[0] = SECTOR_CHECKPOINT_MAGIC;
  out[1] = level;
  out[2] = fsmIdx;
  out[3] = clampInt(snap.bombs ?? 3, 255);
  out[4] = Math.max(1, clampInt(snap.weaponTier ?? 1, 3));
  out[5] = packFlags(snap);
  out[6] = Math.max(0, CHECKPOINT_BGM_TRACKS.indexOf(snap.bgm?.trackKey ?? null));
  out[7] = (snap.shipDetachedMask || 0) & 0x7f;
  view.setUint32(8, (snap.tick || 0) >>> 0, true);
  view.setUint32(12, Math.max(0, snap.score | 0) >>> 0, true);
  view.setUint32(16, (snap.rngState || 0) >>> 0, true);
  view.setUint32(20, (snap.vfxRngState || 0) >>> 0, true);

  for (const [off, k, def] of F64_FIELDS) {
    const v = snap[k];
    view.setFloat64(off, Number.isFinite(v) ? v : def, true);
  }
  view.setFloat64(80, Number.isFinite(snap.bgm?.trackStartSimTime) ? snap.bgm.trackStartSimTime : 0, true);
  for (const [off, k, def] of F32_FIELDS) {
    const v = snap[k];
    view.setFloat32(off, Number.isFinite(v) ? v : def, true);
  }
  const simT = snap.simTime || 0;
  view.setFloat32(152, snap.bgm?.xfadeUntilSimTime > simT ? snap.bgm.xfadeUntilSimTime - simT : 0, true);
  view.setUint32(156, Math.round(Math.max(0, Number(snap.bgm?.xfadeDurSec) || 0) * 1000) >>> 0, true);

  const hpArr = snap.shipPartHp || [100, 54, 54, 38, 38, 22, 22];
  for (let i = 0; i < 7; i++) out[160 + i] = clampInt(hpArr[i], 255);
  const rs = snap.runStats || {};
  out[167] = clampInt(rs.minShield ?? 100, 255);
  for (const [off, k] of U16_STATS) view.setUint16(off, clampInt(rs[k], 65535), true);
  for (const [off, k] of U8_STATS) out[off] = clampInt(rs[k], 255);
  out[181] = clampInt(Math.round(Math.max(0, Number(snap.damageVfxTimer) || 0) * 60), 255);
  for (const [off, k, def] of MS_TIMERS) view.setUint16(off, secToMsU16(snap[k] ?? def), true);
  return out;
}

function readCheckedBytes(input) {
  let bytes = null;
  try {
    bytes = toUint8View(input);
  } catch {}
  if (!bytes || bytes.byteLength !== SECTOR_CHECKPOINT_BYTES) {
    throw new Error(`Invalid sector checkpoint size: expected ${SECTOR_CHECKPOINT_BYTES} bytes`);
  }
  if (bytes[0] !== SECTOR_CHECKPOINT_MAGIC) {
    throw new Error(`Invalid sector checkpoint magic: 0x${bytes[0].toString(16)}`);
  }
  return bytes;
}

function readTailFields(bytes, view) {
  const runStats = { minShield: bytes[167] };
  for (const [off, k] of U16_STATS) runStats[k] = view.getUint16(off, true);
  for (const [off, k] of U8_STATS) runStats[k] = bytes[off];
  const out = { shipPartHp: Array.from(bytes.subarray(160, 167)), runStats, damageVfxTimer: bytes[181] / 60 };
  for (const [off, k] of MS_TIMERS) out[k] = view.getUint16(off, true) / 1000;
  return out;
}

/**
 * Decodes and strictly validates a 192-byte sector-boundary mini-checkpoint (zero NaN/Infinity).
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Raw 192-byte checkpoint payload.
 * @returns {Record<string, any>} Decoded snapshot fields including nested `bgm`, `shipPartHp`, and `runStats`.
 */
export function decodeSectorCheckpoint(input) {
  const bytes = readCheckedBytes(input);
  const level = bytes[1];
  const fsmState = CHECKPOINT_FSM_STATES[bytes[2]];
  if (level < 1 || level > 99 || !fsmState) {
    throw new Error(`Invalid sector checkpoint header (level=${level}, fsmIdx=${bytes[2]})`);
  }
  const weaponTier = bytes[4];
  if (weaponTier < 1 || weaponTier > 3) throw new Error(`Invalid sector checkpoint weaponTier: ${weaponTier}`);
  if (bytes[6] >= CHECKPOINT_BGM_TRACKS.length) {
    throw new Error(`Invalid sector checkpoint BGM track index: ${bytes[6]}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tick = view.getUint32(8, true);
  if (tick > MAX_CHECKPOINT_TICK) throw new Error(`Invalid sector checkpoint tick: ${tick}`);
  const xfadeDurMs = view.getUint32(156, true);
  if (xfadeDurMs > MAX_CHECKPOINT_XFADE_MS)
    throw new Error(`Invalid sector checkpoint bgmXfadeDurMs: ${xfadeDurMs}`);

  const scalars = {};
  for (const [off, k, , min, max] of F64_FIELDS) scalars[k] = readFinite(view, true, off, min, max, k);
  const trackStartSimTime = readFinite(view, true, 80, 0, 86400, 'bgmTrackStartSimTime');
  for (const [off, k, , min, max] of F32_FIELDS) scalars[k] = readFinite(view, false, off, min, max, k);
  const xfadeRem = readFinite(view, false, 152, 0, 60, 'bgmXfadeRemSec');
  const flags = bytes[5];
  const F = CHECKPOINT_FLAG;

  return {
    tick,
    level,
    fsmState,
    bombs: bytes[3],
    weaponTier,
    score: view.getUint32(12, true),
    rngState: view.getUint32(16, true),
    vfxRngState: view.getUint32(20, true),
    ...scalars,
    wasBoosting: (flags & F.WAS_BOOSTING) !== 0,
    wasBraking: (flags & F.WAS_BRAKING) !== 0,
    rmbHeld: (flags & F.RMB_HELD) !== 0,
    replayPrevLock: (flags & F.REPLAY_PREV_LOCK) !== 0,
    rollDir: (flags & F.ROLL_DIR_POS) !== 0 ? 1 : -1,
    rollBufferDir: (flags & F.ROLL_BUF_DIR_POS) !== 0 ? 1 : -1,
    shipDetachedMask: bytes[7] & 0x7f,
    bgm: {
      trackKey: CHECKPOINT_BGM_TRACKS[bytes[6]],
      level,
      isBoss: (flags & F.BGM_IS_BOSS) !== 0,
      playing: (flags & F.BGM_PLAYING) !== 0,
      trackStartSimTime,
      xfadeUntilSimTime: xfadeRem > 0 ? scalars.simTime + xfadeRem : 0,
      xfadeDurSec: xfadeDurMs / 1000,
    },
    ...readTailFields(bytes, view),
  };
}

/**
 * Encodes a 192-byte checkpoint to a compact base64 string for `IBR2.meta.sectorCheckpoints`.
 * @param {Uint8Array} bytes 192-byte binary checkpoint buffer.
 * @returns {string} 256-character base64 string.
 */
export function checkpointBytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/**
 * Decodes a strict 256-char base64-encoded 192-byte checkpoint string back into a Uint8Array.
 * @param {string} b64 256-character unpadded base64 checkpoint string.
 * @returns {Uint8Array}
 */
export function base64ToCheckpointBytes(b64) {
  if (typeof b64 !== 'string' || !CHECKPOINT_B64_RE.test(b64)) {
    throw new Error(`Invalid sector checkpoint base64 payload (expected ${SECTOR_CHECKPOINT_B64_LEN} chars)`);
  }
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
