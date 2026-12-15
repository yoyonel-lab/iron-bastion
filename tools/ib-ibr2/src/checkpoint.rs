use serde::Serialize;

use crate::error::Ibr2Error;
use crate::format::IBR2_MAX_TICKS;

pub const SECTOR_CHECKPOINT_MAGIC: u8 = 0xc1;
pub const SECTOR_CHECKPOINT_BYTES: usize = 192;
pub const SECTOR_CHECKPOINT_B64_LEN: usize = 256;
const MAX_CHECKPOINT_XFADE_MS: u32 = 60_000;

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRunStats {
    pub min_shield: u8,
    pub enemies_spawned: u16,
    pub enemies_killed: u16,
    pub rings_spawned: u16,
    pub rings_collected: u16,
    pub barbettes_destroyed: u8,
    pub gens_destroyed: u8,
    pub bosses_defeated: u8,
    pub bombs_used: u8,
    pub deaths: u8,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointBgm {
    pub track_key: Option<&'static str>,
    pub level: u8,
    pub is_boss: bool,
    pub playing: bool,
    pub track_start_sim_time: f64,
    pub xfade_until_sim_time: f64,
    pub xfade_dur_sec: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectorCheckpoint {
    pub tick: u32,
    pub level: u8,
    pub fsm_state: &'static str,
    pub bombs: u8,
    pub weapon_tier: u8,
    pub score: u32,
    pub rng_state: u32,
    pub vfx_rng_state: u32,
    pub sim_time: f64,
    pub world_scroll_z: f64,
    pub world_speed: f64,
    pub ship_pos_x: f64,
    pub ship_pos_y: f64,
    pub ship_vel_x: f64,
    pub ship_vel_y: f64,
    pub shield: f32,
    pub boost: f32,
    pub biome_mix: f32,
    pub jungle_mix: f32,
    pub was_boosting: bool,
    pub was_braking: bool,
    pub rmb_held: bool,
    pub replay_prev_lock: bool,
    pub roll_dir: i8,
    pub roll_buffer_dir: i8,
    pub ship_detached_mask: u8,
    pub ship_part_hp: [u8; 7],
    pub run_stats: CheckpointRunStats,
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

/// Decodes and validates a 192-byte sector-boundary mini-checkpoint (0 NaN/Infinity/OOB).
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
    if bytes[0] != SECTOR_CHECKPOINT_MAGIC {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid magic 0x{:02x}", bytes[0]),
        });
    }
    let level = bytes[1];
    let fsm_state =
        *FSM_STATES
            .get(usize::from(bytes[2]))
            .ok_or_else(|| Ibr2Error::InvalidCheckpoint {
                sector: sector.to_owned(),
                reason: format!("invalid fsmIdx {}", bytes[2]),
            })?;
    if !(1..=3).contains(&level) {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid level {level}"),
        });
    }
    let weapon_tier = bytes[4];
    if !(1..=3).contains(&weapon_tier) {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("invalid weaponTier {weapon_tier}"),
        });
    }
    let track_key =
        *BGM_TRACKS
            .get(usize::from(bytes[6]))
            .ok_or_else(|| Ibr2Error::InvalidCheckpoint {
                sector: sector.to_owned(),
                reason: format!("invalid BGM track index {}", bytes[6]),
            })?;

    let tick = read_u32_le(bytes, 8);
    if tick > IBR2_MAX_TICKS {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("tick {tick} out of bounds"),
        });
    }
    let xfade_dur_ms = read_u32_le(bytes, 156);
    if xfade_dur_ms > MAX_CHECKPOINT_XFADE_MS {
        return Err(Ibr2Error::InvalidCheckpoint {
            sector: sector.to_owned(),
            reason: format!("bgmXfadeDurMs {xfade_dur_ms} out of bounds"),
        });
    }

    let sim_time = read_f64_checked(sector, bytes, 24, 0.0, 86_400.0, "simTime")?;
    let world_scroll_z = read_f64_checked(sector, bytes, 32, -1e7, 1e7, "worldScrollZ")?;
    let world_speed = read_f64_checked(sector, bytes, 40, 0.0, 1_000.0, "worldSpeed")?;
    let ship_pos_x = read_f64_checked(sector, bytes, 48, -200.0, 200.0, "shipPosX")?;
    let ship_pos_y = read_f64_checked(sector, bytes, 56, -200.0, 200.0, "shipPosY")?;
    let ship_vel_x = read_f64_checked(sector, bytes, 64, -500.0, 500.0, "shipVelX")?;
    let ship_vel_y = read_f64_checked(sector, bytes, 72, -500.0, 500.0, "shipVelY")?;
    let track_start_sim_time =
        read_f64_checked(sector, bytes, 80, 0.0, 86_400.0, "bgmTrackStartSimTime")?;

    let shield = read_f32_checked(sector, bytes, 88, 0.0, 200.0, "shield")?;
    let boost = read_f32_checked(sector, bytes, 92, 0.0, 200.0, "boost")?;
    let biome_mix = read_f32_checked(sector, bytes, 96, 0.0, 1.0, "biomeMix")?;
    let jungle_mix = read_f32_checked(sector, bytes, 100, 0.0, 1.0, "jungleMix")?;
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
        (152, 0.0, 60.0, "bgmXfadeRemSec"),
    ];
    let mut xfade_rem = 0.0f32;
    for (off, min, max, label) in f32_checks {
        let v = read_f32_checked(sector, bytes, off, min, max, label)?;
        if off == 152 {
            xfade_rem = v;
        }
    }

    let flags = bytes[5];
    let mut ship_part_hp = [0u8; 7];
    ship_part_hp.copy_from_slice(&bytes[160..167]);

    Ok(SectorCheckpoint {
        tick,
        level,
        fsm_state,
        bombs: bytes[3],
        weapon_tier,
        score: read_u32_le(bytes, 12),
        rng_state: read_u32_le(bytes, 16),
        vfx_rng_state: read_u32_le(bytes, 20),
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
        ship_detached_mask: bytes[7] & 0x7f,
        ship_part_hp,
        run_stats: CheckpointRunStats {
            min_shield: bytes[167],
            enemies_spawned: read_u16_le(bytes, 168),
            enemies_killed: read_u16_le(bytes, 170),
            rings_spawned: read_u16_le(bytes, 172),
            rings_collected: read_u16_le(bytes, 174),
            barbettes_destroyed: bytes[176],
            gens_destroyed: bytes[177],
            bosses_defeated: bytes[178],
            bombs_used: bytes[179],
            deaths: bytes[180],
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
