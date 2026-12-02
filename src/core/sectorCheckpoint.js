import { GAME_STATE } from './gameFsm.js';

/**
 * Compact fixed-size binary sector-boundary mini-checkpoint codec (`192 B < 200 B`).
 * Pure foundational module (zero DOM, zero Three.js, zero higher-layer imports).
 *
 * Binary layout (little-endian, 192 bytes):
 *   [0..23]    Header & integer carry-over scalars (24 B):
 *     0        magicVer (Uint8 = 0xC1: 'C' checkpoint v1)
 *     1        level (Uint8: 1..3)
 *     2        fsmStateId (Uint8: index in CHECKPOINT_FSM_STATES)
 *     3        bombs (Uint8)
 *     4        weaponTier (Uint8: 1..3)
 *     5        flags (Uint8 bitmask: wasBoosting, wasBraking, rmbHeld, replayPrevLock,
 *                     rollDirPos, rollBufferDirPos, bgmPlaying, bgmIsBoss)
 *     6        bgmTrackId (Uint8: index in CHECKPOINT_BGM_TRACKS)
 *     7        shipDetachedMask (Uint8: 7-bit mask for core..wing_tip_r)
 *     8..11    tick (Uint32 LE)
 *     12..15   score (Uint32 LE)
 *     16..19   rngState (Uint32 LE)
 *     20..23   vfxRngState (Uint32 LE)
 *   [24..87]   Float64 bit-exact critical scalars (64 B):
 *     24..31   simTime
 *     32..39   worldScrollZ
 *     40..47   worldSpeed
 *     48..55   shipPosX
 *     56..63   shipPosY
 *     64..71   shipVelX
 *     72..79   shipVelY
 *     80..87   bgmTrackStartSimTime
 *   [88..159]  Float32 kinematics, timers, biome mix & BGM xfade (72 B):
 *     88..91   shield
 *     92..95   boost
 *     96..99   biomeMix
 *     100..103 jungleMix
 *     104..107 pitch
 *     108..111 pitchVel
 *     112..115 yaw
 *     116..119 yawVel
 *     120..123 bank
 *     124..127 bankVel
 *     128..131 rollAngle
 *     132..135 rollTimer
 *     136..139 rollCooldown
 *     140..143 fireCooldown
 *     144..147 trauma
 *     148..151 traumaTime
 *     152..155 bgmXfadeRemSec (Float32 LE, s)
 *     156..159 bgmXfadeDurMs (Uint32 LE, ms; decoded / 1000)
 *   [160..191] Ship part HP, runStats & phase timers (32 B, see docs/specs/ibr2_sector_checkpoint.ksy):
 *     160..166 shipPartHp[0..6] (7 x Uint8)
 *     167      minShield (Uint8)
 *     168..175 enemiesSpawned, enemiesKilled, ringsSpawned, ringsCollected (4 x Uint16 LE)
 *     176..180 barbettesDestroyed, gensDestroyed, bossesDefeated, bombsUsed, deaths (5 x Uint8)
 *     181      damageVfxTimerTicks (Uint8 = round(sec * 60); decoded / 60)
 *     182..183 rollDurationMs (Uint16 LE)
 *     184..185 rollBufferTimerMs (Uint16 LE)
 *     186..187 fireHoldTimeMs (Uint16 LE)
 *     188..189 rmbHoldTimeMs (Uint16 LE)
 *     190..191 phaseInvulnMs (Uint16 LE)
 */

export const SECTOR_CHECKPOINT_MAGIC = 0xc1;
export const SECTOR_CHECKPOINT_BYTES = 192;
export const SECTOR_CHECKPOINT_B64_LEN = (SECTOR_CHECKPOINT_BYTES / 3) * 4;
const CHECKPOINT_B64_RE = /^[A-Za-z0-9+/]{256}$/;
const MAX_CHECKPOINT_TICK = 60 * 60 * 60 * 2; // 2h @ 60Hz (matches IBR2_MAX_TICKS)
const MAX_CHECKPOINT_XFADE_MS = 60000;

function readFiniteF64(view, offset, min, max, label) {
  const val = view.getFloat64(offset, true);
  if (!Number.isFinite(val) || val < min || val > max) {
    throw new Error(`Invalid sector checkpoint ${label}: ${val}`);
  }
  return val;
}

function readFiniteF32(view, offset, min, max, label) {
  const val = view.getFloat32(offset, true);
  if (!Number.isFinite(val) || val < min || val > max) {
    throw new Error(`Invalid sector checkpoint ${label}: ${val}`);
  }
  return val;
}

export const CHECKPOINT_FSM_STATES = Object.freeze([
  GAME_STATE.STAGE_INTRO,
  GAME_STATE.STAGE_WARP,
  GAME_STATE.CORRIDOR_PLAY,
  GAME_STATE.BOSS_COMBAT,
]);

export const CHECKPOINT_BGM_TRACKS = Object.freeze([
  null,
  'phase1',
  'boss1',
  'level2',
  'boss2',
  'level3',
  'boss3',
]);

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

function clampU8(v) {
  const n = Math.round(Number(v) || 0);
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

function clampU16(v) {
  const n = Math.round(Number(v) || 0);
  return n < 0 ? 0 : n > 65535 ? 65535 : n;
}

function secToMsU16(sec) {
  return clampU16(Math.max(0, Number(sec) || 0) * 1000);
}

function packFlags(snap) {
  let f = 0;
  if (snap.wasBoosting) f |= CHECKPOINT_FLAG.WAS_BOOSTING;
  if (snap.wasBraking) f |= CHECKPOINT_FLAG.WAS_BRAKING;
  if (snap.rmbHeld) f |= CHECKPOINT_FLAG.RMB_HELD;
  if (snap.replayPrevLock) f |= CHECKPOINT_FLAG.REPLAY_PREV_LOCK;
  if ((snap.rollDir ?? 1) >= 0) f |= CHECKPOINT_FLAG.ROLL_DIR_POS;
  if ((snap.rollBufferDir ?? 1) >= 0) f |= CHECKPOINT_FLAG.ROLL_BUF_DIR_POS;
  if (snap.bgm?.playing) f |= CHECKPOINT_FLAG.BGM_PLAYING;
  if (snap.bgm?.isBoss) f |= CHECKPOINT_FLAG.BGM_IS_BOSS;
  return f;
}

function writeF64Scalars(view, snap) {
  view.setFloat64(24, snap.simTime || 0, true);
  view.setFloat64(32, snap.worldScrollZ || 0, true);
  view.setFloat64(40, snap.worldSpeed ?? 72, true);
  view.setFloat64(48, snap.shipPosX || 0, true);
  view.setFloat64(56, snap.shipPosY ?? 6.5, true);
  view.setFloat64(64, snap.shipVelX || 0, true);
  view.setFloat64(72, snap.shipVelY || 0, true);
  view.setFloat64(80, snap.bgm?.trackStartSimTime || 0, true);
}

function writeF32Scalars(view, snap) {
  const simT = snap.simTime || 0;
  const xfadeRem = snap.bgm?.xfadeUntilSimTime > simT ? snap.bgm.xfadeUntilSimTime - simT : 0;
  view.setFloat32(88, snap.shield ?? 100, true);
  view.setFloat32(92, snap.boost ?? 100, true);
  view.setFloat32(96, snap.biomeMix || 0, true);
  view.setFloat32(100, snap.jungleMix || 0, true);
  view.setFloat32(104, snap.pitch || 0, true);
  view.setFloat32(108, snap.pitchVel || 0, true);
  view.setFloat32(112, snap.yaw || 0, true);
  view.setFloat32(116, snap.yawVel || 0, true);
  view.setFloat32(120, snap.bank || 0, true);
  view.setFloat32(124, snap.bankVel || 0, true);
  view.setFloat32(128, snap.rollAngle || 0, true);
  view.setFloat32(132, snap.rollTimer || 0, true);
  view.setFloat32(136, snap.rollCooldown || 0, true);
  view.setFloat32(140, snap.fireCooldown || 0, true);
  view.setFloat32(144, snap.trauma || 0, true);
  view.setFloat32(148, snap.traumaTime || 0, true);
  view.setFloat32(152, xfadeRem, true);
  view.setUint32(156, Math.round(Math.max(0, Number(snap.bgm?.xfadeDurSec) || 0) * 1000) >>> 0, true);
}

function writeTailStats(out, view, snap) {
  const hpArr = snap.shipPartHp || [100, 54, 54, 38, 38, 22, 22];
  for (let i = 0; i < 7; i++) out[160 + i] = clampU8(hpArr[i]);
  const rs = snap.runStats || {};
  out[167] = clampU8(rs.minShield ?? 100);
  view.setUint16(168, clampU16(rs.enemiesSpawned), true);
  view.setUint16(170, clampU16(rs.enemiesKilled), true);
  view.setUint16(172, clampU16(rs.ringsSpawned), true);
  view.setUint16(174, clampU16(rs.ringsCollected), true);
  out[176] = clampU8(rs.barbettesDestroyed);
  out[177] = clampU8(rs.gensDestroyed);
  out[178] = clampU8(rs.bossesDefeated);
  out[179] = clampU8(rs.bombsUsed);
  out[180] = clampU8(rs.deaths);
  out[181] = clampU8(Math.round(Math.max(0, Number(snap.damageVfxTimer) || 0) * 60));
  view.setUint16(182, secToMsU16(snap.rollDuration ?? 0.42), true);
  view.setUint16(184, secToMsU16(snap.rollBufferTimer), true);
  view.setUint16(186, secToMsU16(snap.fireHoldTime), true);
  view.setUint16(188, secToMsU16(snap.rmbHoldTime), true);
  view.setUint16(190, secToMsU16(snap.phaseInvulnTimer), true);
}

/** Encodes a sector-boundary snapshot into an exact 192-byte Uint8Array (< 200 B). */
export function encodeSectorCheckpoint(snap) {
  if (!snap || typeof snap !== 'object') throw new Error('Invalid sector checkpoint snapshot');
  const level = snap.level === 2 || snap.level === 3 ? snap.level : 1;
  const fsmIdx = CHECKPOINT_FSM_STATES.indexOf(snap.fsmState);
  if (fsmIdx < 0) throw new Error(`Unsupported checkpoint FSM state: ${snap.fsmState}`);
  const trackIdx = Math.max(0, CHECKPOINT_BGM_TRACKS.indexOf(snap.bgm?.trackKey ?? null));

  const out = new Uint8Array(SECTOR_CHECKPOINT_BYTES);
  const view = new DataView(out.buffer);
  out[0] = SECTOR_CHECKPOINT_MAGIC;
  out[1] = level;
  out[2] = fsmIdx;
  out[3] = clampU8(snap.bombs ?? 3);
  out[4] = clampU8(snap.weaponTier ?? 1);
  out[5] = packFlags(snap);
  out[6] = trackIdx;
  out[7] = (snap.shipDetachedMask || 0) & 0x7f;
  view.setUint32(8, (snap.tick || 0) >>> 0, true);
  view.setUint32(12, Math.max(0, snap.score | 0) >>> 0, true);
  view.setUint32(16, (snap.rngState || 0) >>> 0, true);
  view.setUint32(20, (snap.vfxRngState || 0) >>> 0, true);

  writeF64Scalars(view, snap);
  writeF32Scalars(view, snap);
  writeTailStats(out, view, snap);
  return out;
}

function readTailStats(bytes, view) {
  const shipPartHp = [bytes[160], bytes[161], bytes[162], bytes[163], bytes[164], bytes[165], bytes[166]];
  const runStats = {
    enemiesSpawned: view.getUint16(168, true),
    enemiesKilled: view.getUint16(170, true),
    ringsSpawned: view.getUint16(172, true),
    ringsCollected: view.getUint16(174, true),
    barbettesDestroyed: bytes[176],
    gensDestroyed: bytes[177],
    bossesDefeated: bytes[178],
    bombsUsed: bytes[179],
    deaths: bytes[180],
    minShield: bytes[167],
  };
  return {
    shipPartHp,
    runStats,
    damageVfxTimer: bytes[181] / 60,
    rollDuration: view.getUint16(182, true) / 1000,
    rollBufferTimer: view.getUint16(184, true) / 1000,
    fireHoldTime: view.getUint16(186, true) / 1000,
    rmbHoldTime: view.getUint16(188, true) / 1000,
    phaseInvulnTimer: view.getUint16(190, true) / 1000,
  };
}

function readValidatedF64Scalars(view) {
  return {
    simTime: readFiniteF64(view, 24, 0, 86400, 'simTime'),
    worldScrollZ: readFiniteF64(view, 32, -1e7, 1e7, 'worldScrollZ'),
    worldSpeed: readFiniteF64(view, 40, 0, 1000, 'worldSpeed'),
    shipPosX: readFiniteF64(view, 48, -200, 200, 'shipPosX'),
    shipPosY: readFiniteF64(view, 56, -200, 200, 'shipPosY'),
    shipVelX: readFiniteF64(view, 64, -500, 500, 'shipVelX'),
    shipVelY: readFiniteF64(view, 72, -500, 500, 'shipVelY'),
    trackStartSimTime: readFiniteF64(view, 80, 0, 86400, 'bgmTrackStartSimTime'),
  };
}

function readValidatedF32Scalars(view) {
  const xfadeDurMs = view.getUint32(156, true);
  if (xfadeDurMs > MAX_CHECKPOINT_XFADE_MS) {
    throw new Error(`Invalid sector checkpoint bgmXfadeDurMs: ${xfadeDurMs}`);
  }
  return {
    shield: readFiniteF32(view, 88, 0, 200, 'shield'),
    boost: readFiniteF32(view, 92, 0, 200, 'boost'),
    biomeMix: readFiniteF32(view, 96, 0, 1, 'biomeMix'),
    jungleMix: readFiniteF32(view, 100, 0, 1, 'jungleMix'),
    pitch: readFiniteF32(view, 104, -6.3, 6.3, 'pitch'),
    pitchVel: readFiniteF32(view, 108, -100, 100, 'pitchVel'),
    yaw: readFiniteF32(view, 112, -6.3, 6.3, 'yaw'),
    yawVel: readFiniteF32(view, 116, -100, 100, 'yawVel'),
    bank: readFiniteF32(view, 120, -6.3, 6.3, 'bank'),
    bankVel: readFiniteF32(view, 124, -100, 100, 'bankVel'),
    rollAngle: readFiniteF32(view, 128, -100, 100, 'rollAngle'),
    rollTimer: readFiniteF32(view, 132, -5, 60, 'rollTimer'),
    rollCooldown: readFiniteF32(view, 136, -5, 60, 'rollCooldown'),
    fireCooldown: readFiniteF32(view, 140, -5, 60, 'fireCooldown'),
    trauma: readFiniteF32(view, 144, 0, 10, 'trauma'),
    traumaTime: readFiniteF32(view, 148, 0, 86400, 'traumaTime'),
    xfadeRem: readFiniteF32(view, 152, 0, 60, 'bgmXfadeRemSec'),
    xfadeDurSec: xfadeDurMs / 1000,
  };
}

/** Decodes and strictly validates a 192-byte sector-boundary mini-checkpoint (zero NaN/Infinity). */
export function decodeSectorCheckpoint(input) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : null;
  if (!bytes || bytes.byteLength !== SECTOR_CHECKPOINT_BYTES) {
    throw new Error(`Invalid sector checkpoint size: expected ${SECTOR_CHECKPOINT_BYTES} bytes`);
  }
  if (bytes[0] !== SECTOR_CHECKPOINT_MAGIC) {
    throw new Error(`Invalid sector checkpoint magic: 0x${bytes[0].toString(16)}`);
  }
  const level = bytes[1];
  const fsmState = CHECKPOINT_FSM_STATES[bytes[2]];
  if (level < 1 || level > 3 || !fsmState) {
    throw new Error(`Invalid sector checkpoint header (level=${level}, fsmIdx=${bytes[2]})`);
  }
  const weaponTier = bytes[4];
  if (weaponTier < 1 || weaponTier > 3) {
    throw new Error(`Invalid sector checkpoint weaponTier: ${weaponTier}`);
  }
  const trackKey = CHECKPOINT_BGM_TRACKS[bytes[6]];
  if (bytes[6] >= CHECKPOINT_BGM_TRACKS.length) {
    throw new Error(`Invalid sector checkpoint BGM track index: ${bytes[6]}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tick = view.getUint32(8, true);
  if (tick > MAX_CHECKPOINT_TICK) {
    throw new Error(`Invalid sector checkpoint tick: ${tick}`);
  }
  const flags = bytes[5];
  const { trackStartSimTime, ...f64 } = readValidatedF64Scalars(view);
  const { xfadeRem, xfadeDurSec, ...f32 } = readValidatedF32Scalars(view);
  const tail = readTailStats(bytes, view);

  return {
    tick,
    level,
    fsmState,
    bombs: bytes[3],
    weaponTier,
    score: view.getUint32(12, true),
    rngState: view.getUint32(16, true),
    vfxRngState: view.getUint32(20, true),
    ...f64,
    ...f32,
    wasBoosting: (flags & CHECKPOINT_FLAG.WAS_BOOSTING) !== 0,
    wasBraking: (flags & CHECKPOINT_FLAG.WAS_BRAKING) !== 0,
    rmbHeld: (flags & CHECKPOINT_FLAG.RMB_HELD) !== 0,
    replayPrevLock: (flags & CHECKPOINT_FLAG.REPLAY_PREV_LOCK) !== 0,
    rollDir: (flags & CHECKPOINT_FLAG.ROLL_DIR_POS) !== 0 ? 1 : -1,
    rollBufferDir: (flags & CHECKPOINT_FLAG.ROLL_BUF_DIR_POS) !== 0 ? 1 : -1,
    shipDetachedMask: bytes[7] & 0x7f,
    bgm: {
      trackKey,
      level,
      isBoss: (flags & CHECKPOINT_FLAG.BGM_IS_BOSS) !== 0,
      playing: (flags & CHECKPOINT_FLAG.BGM_PLAYING) !== 0,
      trackStartSimTime,
      xfadeUntilSimTime: xfadeRem > 0 ? f64.simTime + xfadeRem : 0,
      xfadeDurSec,
    },
    ...tail,
  };
}

/** Encodes a 192-byte checkpoint to a compact base64 string for `IBR2.meta.sectorCheckpoints`. */
export function checkpointBytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** Decodes a strict 256-char base64-encoded 192-byte checkpoint string back into a Uint8Array. */
export function base64ToCheckpointBytes(b64) {
  if (typeof b64 !== 'string' || !CHECKPOINT_B64_RE.test(b64)) {
    throw new Error(`Invalid sector checkpoint base64 payload (expected ${SECTOR_CHECKPOINT_B64_LEN} chars)`);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
