//! 192-byte binary sector-boundary mini-checkpoint decoder and strict validator.
//!
//! Matches `src/core/sectorCheckpoint.js`: decodes 256-character unpadded base64 payloads into
//! 192-byte little-endian binary records, validates magic (`0xc1`), FSM/BGM indices, tick/time
//! ceilings, and finite bounds across all kinematics and trauma floats (`104..=156`, `181..192`
//! reserved padding).

use serde::Serialize;

use crate::error::Ibr2Error;
use crate::format::IBR2_MAX_TICKS;

/// Magic byte at offset `0` identifying a binary sector checkpoint (`0xc1`).
pub const SECTOR_CHECKPOINT_MAGIC: u8 = 0xc1;
/// Exact fixed size of a decoded binary sector checkpoint in bytes (`192`).
pub const SECTOR_CHECKPOINT_BYTES: usize = 192;
/// Exact unpadded base64 string length representing [`SECTOR_CHECKPOINT_BYTES`] (`256` chars).
pub const SECTOR_CHECKPOINT_B64_LEN: usize = 256;

/// Maximum permitted BGM crossfade duration in milliseconds (`60 s`).
const MAX_CHECKPOINT_XFADE_MS: u32 = 60_000;
/// Minimum valid sector level (`S1`).
const MIN_SECTOR_LEVEL: u8 = 1;
/// Maximum valid sector level (`S3`).
const MAX_SECTOR_LEVEL: u8 = 3;
/// Minimum valid weapon upgrade tier (`1`).
const MIN_WEAPON_TIER: u8 = 1;
/// Maximum valid weapon upgrade tier (`3`).
const MAX_WEAPON_TIER: u8 = 3;
/// Maximum simulation timestamp in seconds (`24 h`, matching replay bounds).
const MAX_CHECKPOINT_SIM_TIME_SEC: f64 = 86_400.0;
/// Symmetric bound on `worldScrollZ` in world units.
const MAX_WORLD_SCROLL_Z: f64 = 1e7;
/// Upper bound on forward `worldSpeed` in world units/second.
const MAX_WORLD_SPEED: f64 = 1_000.0;
/// Symmetric bound on player `shipPosX`/`shipPosY` coordinates.
const MAX_SHIP_POS: f64 = 200.0;
/// Symmetric bound on player `shipVelX`/`shipVelY` velocities.
const MAX_SHIP_VEL: f64 = 500.0;
/// Upper bound on `shield` and `boost` gauges (`0..=200`).
const MAX_SHIELD_BOOST: f32 = 200.0;
/// Bitmask for the 7-bit ship part detachment flags (`bits 0..7`).
const DETACHED_MASK_7BIT: u8 = 0x7f;
/// Number of ship part HP bytes stored at offset `160..167`.
const SHIP_PART_COUNT: usize = 7;

/// Byte offsets inside the 192-byte checkpoint structure.
const OFF_MAGIC: usize = 0;
const OFF_LEVEL: usize = 1;
const OFF_FSM_IDX: usize = 2;
const OFF_BOMBS: usize = 3;
const OFF_WEAPON_TIER: usize = 4;
const OFF_FLAGS: usize = 5;
const OFF_BGM_TRACK: usize = 6;
const OFF_DETACHED_MASK: usize = 7;
const OFF_TICK: usize = 8;
const OFF_SCORE: usize = 12;
const OFF_RNG_STATE: usize = 16;
const OFF_VFX_RNG_STATE: usize = 20;
const OFF_SIM_TIME: usize = 24;
const OFF_WORLD_SCROLL_Z: usize = 32;
const OFF_WORLD_SPEED: usize = 40;
const OFF_SHIP_POS_X: usize = 48;
const OFF_SHIP_POS_Y: usize = 56;
const OFF_SHIP_VEL_X: usize = 64;
const OFF_SHIP_VEL_Y: usize = 72;
const OFF_BGM_TRACK_START: usize = 80;
const OFF_SHIELD: usize = 88;
const OFF_BOOST: usize = 92;
const OFF_BIOME_MIX: usize = 96;
const OFF_JUNGLE_MIX: usize = 100;
const OFF_XFADE_REM: usize = 152;
const OFF_XFADE_DUR_MS: usize = 156;
const OFF_SHIP_PART_HP: usize = 160;
const OFF_MIN_SHIELD: usize = 167;
const OFF_ENEMIES_SPAWNED: usize = 168;
const OFF_ENEMIES_KILLED: usize = 170;
const OFF_RINGS_SPAWNED: usize = 172;
const OFF_RINGS_COLLECTED: usize = 174;
const OFF_BARBETTES_DESTROYED: usize = 176;
const OFF_GENS_DESTROYED: usize = 177;
const OFF_BOSSES_DEFEATED: usize = 178;
const OFF_BOMBS_USED: usize = 179;
const OFF_DEATHS: usize = 180;

const FSM_STATES: [&str; 4] = ["STAGE_INTRO", "STAGE_WARP", "CORRIDOR_PLAY", "BOSS_COMBAT"];
const BGM_TRACKS: [Option<&str>; 7] = [
    None,
    Some("phase1"),
    Some("boss1"),
    Some("level2"),
    Some("boss2"),
    Some("level3"),
    Some("boss3"),
];

const FLAG_WAS_BOOSTING: u8 = 1 << 0;
const FLAG_WAS_BRAKING: u8 = 1 << 1;
const FLAG_RMB_HELD: u8 = 1 << 2;
const FLAG_REPLAY_PREV_LOCK: u8 = 1 << 3;
const FLAG_ROLL_DIR_POS: u8 = 1 << 4;
const FLAG_ROLL_BUF_DIR_POS: u8 = 1 << 5;
const FLAG_BGM_PLAYING: u8 = 1 << 6;
const FLAG_BGM_IS_BOSS: u8 = 1 << 7;

/// Cumulative combat and survival counters captured at a sector checkpoint.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRunStats {
    /// Lowest integer shield value observed prior to the checkpoint (`0..=255`).
    pub min_shield: u8,
    /// Total enemies spawned so far in the run.
    pub enemies_spawned: u16,
    /// Total enemies destroyed so far in the run.
    pub enemies_killed: u16,
    /// Total rings spawned so far in the run.
    pub rings_spawned: u16,
    /// Total rings collected so far in the run.
    pub rings_collected: u16,
    /// Total boss/corridor barbettes destroyed (`u8`).
    pub barbettes_destroyed: u8,
    /// Total generators destroyed (`u8`).
    pub gens_destroyed: u8,
    /// Total bosses defeated (`u8`).
    pub bosses_defeated: u8,
    /// Total smart bombs consumed (`u8`).
    pub bombs_used: u8,
    /// Total player deaths recorded (`u8`).
    pub deaths: u8,
}

/// Background music playback and crossfade state captured at a sector checkpoint.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointBgm {
    /// Active music track key (`None` when silent, or `"phase1"`..`"boss3"`).
    pub track_key: Option<&'static str>,
    /// Sector level associated with the checkpoint (`1..=3`).
    pub level: u8,
    /// Whether the active track is a boss theme.
    pub is_boss: bool,
    /// Whether BGM playback was active at the checkpoint tick.
    pub playing: bool,
    /// Simulation timestamp in seconds when the current track started (`[0, 86_400]`).
    pub track_start_sim_time: f64,
    /// Simulation timestamp in seconds when the active crossfade finishes (`0.0` if inactive).
    pub xfade_until_sim_time: f64,
    /// Configured crossfade duration in seconds (`<= 60.0`).
    pub xfade_dur_sec: f64,
}

/// Full decoded state of a 192-byte sector-boundary mini-checkpoint.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectorCheckpoint {
    /// Simulation tick index at checkpoint capture (`<= IBR2_MAX_TICKS`).
    pub tick: u32,
    /// Active sector level (`1..=3`).
    pub level: u8,
    /// Active game FSM state (`"STAGE_INTRO"`, `"STAGE_WARP"`, `"CORRIDOR_PLAY"`, or `"BOSS_COMBAT"`).
    pub fsm_state: &'static str,
    /// Remaining smart bombs (`u8`).
    pub bombs: u8,
    /// Active primary weapon tier (`1..=3`).
    pub weapon_tier: u8,
    /// Current score at checkpoint capture.
    pub score: u32,
    /// Deterministic gameplay PRNG state (`u32`).
    pub rng_state: u32,
    /// Deterministic VFX PRNG state (`u32`).
    pub vfx_rng_state: u32,
    /// Elapsed simulation time in seconds (`[0, 86_400]`).
    pub sim_time: f64,
    /// World corridor scroll Z coordinate (`[-1e7, 1e7]`).
    pub world_scroll_z: f64,
    /// Current corridor scroll speed (`[0, 1000]`).
    pub world_speed: f64,
    /// Player ship X position in corridor space (`[-200, 200]`).
    pub ship_pos_x: f64,
    /// Player ship Y position in corridor space (`[-200, 200]`).
    pub ship_pos_y: f64,
    /// Player ship X velocity (`[-500, 500]`).
    pub ship_vel_x: f64,
    /// Player ship Y velocity (`[-500, 500]`).
    pub ship_vel_y: f64,
    /// Current shield gauge (`[0, 200]`).
    pub shield: f32,
    /// Current boost gauge (`[0, 200]`).
    pub boost: f32,
    /// Canyon/corridor biome blend factor (`[0, 1]`).
    pub biome_mix: f32,
    /// Amazon jungle biome blend factor (`[0, 1]`).
    pub jungle_mix: f32,
    /// Whether boost was active on the preceding tick.
    pub was_boosting: bool,
    /// Whether brake was active on the preceding tick.
    pub was_braking: bool,
    /// Whether right mouse / lock button was held.
    pub rmb_held: bool,
    /// Previous-tick lock state for edge detection during replay resume.
    pub replay_prev_lock: bool,
    /// Active barrel roll direction (`1` or `-1`).
    pub roll_dir: i8,
    /// Buffered barrel roll direction (`1` or `-1`).
    pub roll_buffer_dir: i8,
    /// 7-bit bitmask of detached ship parts (`0..=0x7f`).
    pub ship_detached_mask: u8,
    /// Hit points for each of the 7 detachable ship parts.
    pub ship_part_hp: [u8; 7],
    /// Cumulative combat and survival statistics.
    pub run_stats: CheckpointRunStats,
    /// BGM playback and crossfade state.
    pub bgm: CheckpointBgm,
}

fn b64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Decodes a strict 256-char base64 checkpoint string (`^[A-Za-z0-9+/]{256}$`) into 192 bytes.
///
/// # Errors
/// Returns [`Ibr2Error::InvalidCheckpoint`] if `b64.len() != SECTOR_CHECKPOINT_B64_LEN` or if
/// any character outside standard unpadded base64 (`A-Z`, `a-z`, `0-9`, `+`, `/`) is present.
pub fn base64_to_checkpoint_bytes(
    sector: &str,
    b64: &str,
) -> Result<[u8; SECTOR_CHECKPOINT_BYTES], Ibr2Error> {
    let raw = b64.as_bytes();
    if raw.len() != SECTOR_CHECKPOINT_B64_LEN {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!(
                "expected {SECTOR_CHECKPOINT_B64_LEN} base64 chars, got {}",
                raw.len()
            ),
        });
    }
    let mut out = [0u8; SECTOR_CHECKPOINT_BYTES];
    for (idx, chunk) in raw.as_chunks::<4>().0.iter().enumerate() {
        let a = b64_val(chunk[0]).ok_or_else(|| Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: "invalid base64 character".to_owned(),
        })?;
        let b = b64_val(chunk[1]).ok_or_else(|| Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: "invalid base64 character".to_owned(),
        })?;
        let c = b64_val(chunk[2]).ok_or_else(|| Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: "invalid base64 character".to_owned(),
        })?;
        let d = b64_val(chunk[3]).ok_or_else(|| Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: "invalid base64 character".to_owned(),
        })?;
        let o = idx * 3;
        out[o] = (a << 2) | (b >> 4);
        out[o + 1] = (b << 4) | (c >> 2);
        out[o + 2] = (c << 6) | d;
    }
    Ok(out)
}

fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

fn read_f64_checked(
    sector: &str,
    bytes: &[u8],
    off: usize,
    min: f64,
    max: f64,
    label: &str,
) -> Result<f64, Ibr2Error> {
    let val = f64::from_le_bytes([
        bytes[off],
        bytes[off + 1],
        bytes[off + 2],
        bytes[off + 3],
        bytes[off + 4],
        bytes[off + 5],
        bytes[off + 6],
        bytes[off + 7],
    ]);
    if !val.is_finite() || val < min || val > max {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid {label}: {val}"),
        });
    }
    Ok(val)
}

fn read_f32_checked(
    sector: &str,
    bytes: &[u8],
    off: usize,
    min: f32,
    max: f32,
    label: &str,
) -> Result<f32, Ibr2Error> {
    let val = f32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]);
    if !val.is_finite() || val < min || val > max {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid {label}: {val}"),
        });
    }
    Ok(val)
}

/// Decodes and validates a 192-byte sector-boundary mini-checkpoint (`0` NaN/Infinity/OOB).
///
/// Validates header magic, level (`1..=3`), weapon tier (`1..=3`), FSM and BGM indices,
/// tick and crossfade ceilings, and all `f64`/`f32` kinematics & trauma ranges (`104..=156`
/// are validated even though only `xfade_rem` is surfaced in [`SectorCheckpoint`]).
///
/// # Errors
/// Returns [`Ibr2Error::InvalidCheckpoint`] if the buffer length is not `192`, the magic byte
/// is not `0xc1`, any enum index is out of range, or any numeric field is non-finite or
/// outside its physical domain bounds.
pub fn decode_sector_checkpoint(sector: &str, bytes: &[u8]) -> Result<SectorCheckpoint, Ibr2Error> {
    if bytes.len() != SECTOR_CHECKPOINT_BYTES {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!(
                "expected {SECTOR_CHECKPOINT_BYTES} bytes, got {}",
                bytes.len()
            ),
        });
    }
    if bytes[OFF_MAGIC] != SECTOR_CHECKPOINT_MAGIC {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid magic 0x{:02x}", bytes[OFF_MAGIC]),
        });
    }
    let level = bytes[OFF_LEVEL];
    let fsm_state = *FSM_STATES
        .get(usize::from(bytes[OFF_FSM_IDX]))
        .ok_or_else(|| Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid fsmIdx {}", bytes[OFF_FSM_IDX]),
        })?;
    if !(MIN_SECTOR_LEVEL..=MAX_SECTOR_LEVEL).contains(&level) {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid level {level}"),
        });
    }
    let weapon_tier = bytes[OFF_WEAPON_TIER];
    if !(MIN_WEAPON_TIER..=MAX_WEAPON_TIER).contains(&weapon_tier) {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid weaponTier {weapon_tier}"),
        });
    }
    let track_key = *BGM_TRACKS
        .get(usize::from(bytes[OFF_BGM_TRACK]))
        .ok_or_else(|| Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid BGM track index {}", bytes[OFF_BGM_TRACK]),
        })?;

    let tick = read_u32_le(bytes, OFF_TICK);
    if tick > IBR2_MAX_TICKS {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("tick {tick} out of bounds"),
        });
    }
    let xfade_dur_ms = read_u32_le(bytes, OFF_XFADE_DUR_MS);
    if xfade_dur_ms > MAX_CHECKPOINT_XFADE_MS {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("bgmXfadeDurMs {xfade_dur_ms} out of bounds"),
        });
    }

    let sim_time = read_f64_checked(
        sector,
        bytes,
        OFF_SIM_TIME,
        0.0,
        MAX_CHECKPOINT_SIM_TIME_SEC,
        "simTime",
    )?;
    let world_scroll_z = read_f64_checked(
        sector,
        bytes,
        OFF_WORLD_SCROLL_Z,
        -MAX_WORLD_SCROLL_Z,
        MAX_WORLD_SCROLL_Z,
        "worldScrollZ",
    )?;
    let world_speed = read_f64_checked(
        sector,
        bytes,
        OFF_WORLD_SPEED,
        0.0,
        MAX_WORLD_SPEED,
        "worldSpeed",
    )?;
    let ship_pos_x = read_f64_checked(
        sector,
        bytes,
        OFF_SHIP_POS_X,
        -MAX_SHIP_POS,
        MAX_SHIP_POS,
        "shipPosX",
    )?;
    let ship_pos_y = read_f64_checked(
        sector,
        bytes,
        OFF_SHIP_POS_Y,
        -MAX_SHIP_POS,
        MAX_SHIP_POS,
        "shipPosY",
    )?;
    let ship_vel_x = read_f64_checked(
        sector,
        bytes,
        OFF_SHIP_VEL_X,
        -MAX_SHIP_VEL,
        MAX_SHIP_VEL,
        "shipVelX",
    )?;
    let ship_vel_y = read_f64_checked(
        sector,
        bytes,
        OFF_SHIP_VEL_Y,
        -MAX_SHIP_VEL,
        MAX_SHIP_VEL,
        "shipVelY",
    )?;
    let track_start_sim_time = read_f64_checked(
        sector,
        bytes,
        OFF_BGM_TRACK_START,
        0.0,
        MAX_CHECKPOINT_SIM_TIME_SEC,
        "bgmTrackStartSimTime",
    )?;

    let shield = read_f32_checked(sector, bytes, OFF_SHIELD, 0.0, MAX_SHIELD_BOOST, "shield")?;
    let boost = read_f32_checked(sector, bytes, OFF_BOOST, 0.0, MAX_SHIELD_BOOST, "boost")?;
    let biome_mix = read_f32_checked(sector, bytes, OFF_BIOME_MIX, 0.0, 1.0, "biomeMix")?;
    let jungle_mix = read_f32_checked(sector, bytes, OFF_JUNGLE_MIX, 0.0, 1.0, "jungleMix")?;
    // Validate remaining F32 kinematics & trauma bounds (exact parity with sectorCheckpoint.js)
    let f32_checks: [(usize, f32, f32, &str); 13] = [
        (104, -6.3, 6.3, "pitch"),
        (108, -100.0, 100.0, "pitchVel"),
        (112, -6.3, 6.3, "yaw"),
        (116, -100.0, 100.0, "yawVel"),
        (120, -6.3, 6.3, "bank"),
        (124, -100.0, 100.0, "bankVel"),
        (128, -100.0, 100.0, "rollAngle"),
        (132, -5.0, 60.0, "rollTimer"),
        (136, -5.0, 60.0, "rollCooldown"),
        (140, -5.0, 60.0, "fireCooldown"),
        (144, 0.0, 10.0, "trauma"),
        (148, 0.0, 86_400.0, "traumaTime"),
        (OFF_XFADE_REM, 0.0, 60.0, "bgmXfadeRemSec"),
    ];
    let mut xfade_rem = 0.0f32;
    for (off, min, max, label) in f32_checks {
        let v = read_f32_checked(sector, bytes, off, min, max, label)?;
        if off == OFF_XFADE_REM {
            xfade_rem = v;
        }
    }

    let flags = bytes[OFF_FLAGS];
    let mut ship_part_hp = [0u8; SHIP_PART_COUNT];
    ship_part_hp.copy_from_slice(&bytes[OFF_SHIP_PART_HP..OFF_SHIP_PART_HP + SHIP_PART_COUNT]);

    Ok(SectorCheckpoint {
        tick,
        level,
        fsm_state,
        bombs: bytes[OFF_BOMBS],
        weapon_tier,
        score: read_u32_le(bytes, OFF_SCORE),
        rng_state: read_u32_le(bytes, OFF_RNG_STATE),
        vfx_rng_state: read_u32_le(bytes, OFF_VFX_RNG_STATE),
        sim_time,
        world_scroll_z,
        world_speed,
        ship_pos_x,
        ship_pos_y,
        ship_vel_x,
        ship_vel_y,
        shield,
        boost,
        biome_mix,
        jungle_mix,
        was_boosting: (flags & FLAG_WAS_BOOSTING) != 0,
        was_braking: (flags & FLAG_WAS_BRAKING) != 0,
        rmb_held: (flags & FLAG_RMB_HELD) != 0,
        replay_prev_lock: (flags & FLAG_REPLAY_PREV_LOCK) != 0,
        roll_dir: if (flags & FLAG_ROLL_DIR_POS) != 0 {
            1
        } else {
            -1
        },
        roll_buffer_dir: if (flags & FLAG_ROLL_BUF_DIR_POS) != 0 {
            1
        } else {
            -1
        },
        ship_detached_mask: bytes[OFF_DETACHED_MASK] & DETACHED_MASK_7BIT,
        ship_part_hp,
        run_stats: CheckpointRunStats {
            min_shield: bytes[OFF_MIN_SHIELD],
            enemies_spawned: read_u16_le(bytes, OFF_ENEMIES_SPAWNED),
            enemies_killed: read_u16_le(bytes, OFF_ENEMIES_KILLED),
            rings_spawned: read_u16_le(bytes, OFF_RINGS_SPAWNED),
            rings_collected: read_u16_le(bytes, OFF_RINGS_COLLECTED),
            barbettes_destroyed: bytes[OFF_BARBETTES_DESTROYED],
            gens_destroyed: bytes[OFF_GENS_DESTROYED],
            bosses_defeated: bytes[OFF_BOSSES_DEFEATED],
            bombs_used: bytes[OFF_BOMBS_USED],
            deaths: bytes[OFF_DEATHS],
        },
        bgm: CheckpointBgm {
            track_key,
            level,
            is_boss: (flags & FLAG_BGM_IS_BOSS) != 0,
            playing: (flags & FLAG_BGM_PLAYING) != 0,
            track_start_sim_time,
            xfade_until_sim_time: if xfade_rem > 0.0 {
                sim_time + f64::from(xfade_rem)
            } else {
                0.0
            },
            xfade_dur_sec: f64::from(xfade_dur_ms) / 1000.0,
        },
    })
}
