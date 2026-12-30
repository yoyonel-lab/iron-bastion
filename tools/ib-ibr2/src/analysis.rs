//! Domain telemetry aggregation, stick kinematics, checkpoint verification, and formatters.
//!
//! Produces [`ReplayAnalysis`] reports paritaire with the JS reference inspectors
//! (`scripts/inspect_ibr2.mjs` and `ibr2_domain_analysis.mjs`), offering both strict
//! (`--check` via [`analyze_replay`]) and tolerant (`--summary`/`--domain`/`--json` via
//! [`inspect_replay`]) checkpoint validation modes.

use serde::Serialize;
use serde_json::Value;

use crate::checkpoint::{SectorCheckpoint, base64_to_checkpoint_bytes, decode_sector_checkpoint};
use crate::error::Ibr2Error;
use crate::format::{
    IBR2_BYTES_PER_TICK, IBR2_HEADER_BYTES, IBR2_TICK_HZ, LifecycleFlagCounts, UnpackedReplay,
    dequantize_axis, live_flag, scan_lifecycle_flags,
};

/// Floating-point rounding epsilon added before truncating centiseconds in [`format_timestamp`].
const CS_ROUND_EPS: f64 = 1e-6;
/// Kibibyte divisor (`1024.0`) used when formatting byte sizes in [`format_domain_summary`].
const BYTES_PER_KIB: f64 = 1024.0;

/// Maps a sector number (`1..=4`) to its canonical display name (`"S?"` otherwise).
#[must_use]
pub fn sector_name(level: u8) -> &'static str {
    match level {
        1 => "S1 Orbital",
        2 => "S2 Canyon",
        3 => "S3 Amazon",
        4 => "S4 Reunion",
        _ => "S?",
    }
}

/// Formats a simulation `tick` count into `MM:SS.cc` using `tick_hz` (defaults to `60` Hz if `0`).
#[must_use]
pub fn format_timestamp(tick: u32, tick_hz: u8) -> String {
    let hz = f64::from(if tick_hz > 0 { tick_hz } else { IBR2_TICK_HZ });
    let sec_total = f64::from(tick) / hz;
    let mins = (sec_total / 60.0).floor() as u32;
    let secs = (sec_total % 60.0).floor() as u32;
    let cs = ((sec_total - sec_total.floor()) * 100.0 + CS_ROUND_EPS).floor() as u32;
    format!("{mins:02}:{secs:02}.{:02}", cs.min(99))
}

/// Formats a `u32` value as a zero-padded lowercase `0x` hexadecimal string (`0x00000000`).
#[must_use]
pub fn format_hex32(val: u32) -> String {
    format!("0x{val:08x}")
}

/// Origin metadata describing where the analyzed replay payload was loaded from.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    /// Source category (e.g. `"file"`).
    pub kind: String,
    /// Display path or identifier of the replay source.
    pub path: String,
}

/// Human- and JSON-friendly summary of the 32-byte `IBR2` replay header.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderSummary {
    /// Constant signature string (`"IBR2"`).
    pub magic: &'static str,
    /// Format version (`2`).
    pub version: u8,
    /// Deterministic PRNG run seed.
    pub seed: u32,
    /// Lowercase hex string of `seed`.
    pub seed_hex: String,
    /// Starting sector level (`1..=4`).
    pub start_level: u8,
    /// Canonical starting sector label from [`sector_name`].
    pub sector_name: &'static str,
    /// Simulation tick frequency in Hz (`60`).
    pub tick_hz: u8,
    /// Total recorded simulation ticks.
    pub total_ticks: u32,
    /// Total replay duration in seconds (`total_ticks / tick_hz`).
    pub duration_sec: f64,
    /// Formatted `MM:SS.cc` duration string.
    pub duration: String,
    /// 32-bit FNV-1a build tag hash.
    pub build_hash: u32,
    /// Lowercase hex string of `build_hash`.
    pub build_hash_hex: String,
    /// Debris budget mode (`"mobile"` or `"desktop"`).
    pub debris_budget_mode: &'static str,
    /// Whether the run started with boss jump enabled.
    pub jump_to_boss: bool,
    /// Whether fixed visual stepping was enabled.
    pub fixed_visual_step: bool,
}

/// Extracted metadata fields from the optional JSON metadata object.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaSummary {
    /// Semantic build version string (defaults to `"?"` when absent).
    pub build_version: String,
    /// Short Git commit hash (defaults to `"dev"` when absent).
    pub commit_short: String,
    /// ISO-8601 recording timestamp (defaults to `"n/a"` when absent).
    pub recorded_at: String,
    /// Input device label (defaults to `"n/a"` when absent).
    pub input_device: String,
    /// Recorded final run score if present as an integer in metadata.
    pub final_score: Option<i64>,
    /// Final FSM state string at run end if present in metadata.
    pub end_fsm: Option<String>,
}

/// CRC32 integrity verification status reported inside [`StorageSummary`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Crc32Status {
    /// Whether CRC32 verification was performed (`true`).
    pub verified: bool,
    /// Whether the computed CRC32 matched the header checksum (`true`).
    pub valid: bool,
    /// Lowercase hex string of the verified CRC32 checksum.
    pub hex: String,
}

/// Byte footprint, gzip compression ratio, and integrity metadata for a replay container.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageSummary {
    /// Input payload size in bytes (compressed if gzip, otherwise equal to `raw_bytes`).
    pub packed_bytes: usize,
    /// Uncompressed raw `IBR2` payload size in bytes.
    pub raw_bytes: usize,
    /// Header size in bytes (`32`).
    pub header_bytes: usize,
    /// Metadata JSON block size in bytes.
    pub meta_bytes: usize,
    /// Structure-of-Arrays tick payload size in bytes (`total_ticks * 8`).
    pub soa_bytes: usize,
    /// `true` when the input container was RFC 1952 gzip-compressed.
    pub was_gzip: bool,
    /// Expansion ratio `raw_bytes / packed_bytes` (`1.0` if `packed_bytes == 0`).
    pub compression_ratio: f64,
    /// Average packed container bytes per tick (`0.0` if `total_ticks == 0`).
    pub bytes_per_tick_packed: f64,
    /// Average uncompressed bytes per tick (`0.0` if `total_ticks == 0`).
    pub bytes_per_tick_raw: f64,
    /// CRC32 checksum verification status.
    pub crc32: Crc32Status,
}

/// Min/max/RMS statistics for a single normalized steering axis in `[-1.0, 1.0]`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AxisRange {
    /// Minimum sample value observed (`0.0` if empty).
    pub min: f64,
    /// Maximum sample value observed (`0.0` if empty).
    pub max: f64,
    /// Root-mean-square sample magnitude (`0.0` if empty).
    pub rms: f64,
}

/// Steering excursion and discrete deflection velocity metrics across a replay.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StickMetrics {
    /// Horizontal steering axis range (`[-1.0, 1.0]`).
    pub steer_x: AxisRange,
    /// Vertical steering axis range (`[-1.0, 1.0]`).
    pub steer_y: AxisRange,
    /// Peak per-axis X deflection speed in normalized units per second.
    pub peak_speed_x: f64,
    /// Peak per-axis Y deflection speed in normalized units per second.
    pub peak_speed_y: f64,
    /// Peak 2D Euclidean deflection speed (`hypot(dx, dy)`) in units per second.
    pub peak_speed: f64,
    /// 1-based tick index where `peak_speed` occurred (`0` if fewer than 2 ticks).
    pub peak_speed_tick: usize,
}

/// Rising-edge action counts extracted from the per-tick `flags` bitfield.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionCounts {
    /// Rising-edge left barrel roll activations.
    pub roll_l: u32,
    /// Rising-edge right barrel roll activations.
    pub roll_r: u32,
    /// Sum of `roll_l + roll_r`.
    pub rolls_total: u32,
    /// Rising-edge smart bomb activations.
    pub bombs: u32,
    /// Falling-edge lock releases not preceded on the same tick by reset flags (`CANCEL_INPUTS`,
    /// `RETRY_SECTOR`, `BOSS_DEBUG_JUMP`).
    pub lock_releases: u32,
    /// Rising-edge sector retry triggers.
    pub retry_sector: u32,
    /// Rising-edge transition skip triggers.
    pub skip_transition: u32,
    /// Rising-edge debug boss jump triggers.
    pub boss_debug_jump: u32,
}

/// Aggregated player input duty cycles, edge action counts, and stick kinematics.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySummary {
    /// Percentage of ticks with primary fire held (`0.0..=100.0`).
    pub fire_pct: f64,
    /// Percentage of ticks with auto-fire active (`0.0..=100.0`).
    pub auto_fire_pct: f64,
    /// Percentage of ticks with lock held (`0.0..=100.0`).
    pub lock_pct: f64,
    /// Percentage of ticks with `boost > 0` (`0.0..=100.0`).
    pub boost_pct: f64,
    /// Percentage of ticks with `brake > 0` (`0.0..=100.0`).
    pub brake_pct: f64,
    /// Percentage of ticks with left bank held (`0.0..=100.0`).
    pub bank_l_pct: f64,
    /// Percentage of ticks with right bank held (`0.0..=100.0`).
    pub bank_r_pct: f64,
    /// Percentage of ticks with input cancellation active (`0.0..=100.0`).
    pub cancel_inputs_pct: f64,
    /// Rising-edge action and falling-edge lock-release counts.
    pub counts: ActionCounts,
    /// Level-triggered lifecycle flag tick counts.
    pub lifecycle: LifecycleFlagCounts,
    /// Normalized steering axis ranges and peak deflection velocities.
    pub stick: StickMetrics,
    /// Input device label copied from metadata.
    pub input_device: String,
    /// Debris budget mode copied from header flags (`"mobile"` or `"desktop"`).
    pub debris_budget_mode: &'static str,
}

/// Compact summary of a decoded 192-byte sector-boundary checkpoint.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointSummary {
    /// Sector key parsed from `meta.sectorCheckpoints`.
    pub sector: u8,
    /// Sector level stored inside the binary checkpoint (`1..=4`).
    pub level: u8,
    /// Canonical sector display name from [`sector_name`].
    pub sector_name: &'static str,
    /// Checkpoint tick index.
    pub tick: u32,
    /// Formatted `MM:SS.cc` timestamp at `tick`.
    pub timestamp: String,
    /// Active FSM state at checkpoint capture.
    pub fsm_state: &'static str,
    /// Cumulative score at checkpoint capture.
    pub score: u32,
    /// Shield gauge at checkpoint capture.
    pub shield: f32,
    /// Minimum shield recorded up to this checkpoint.
    pub min_shield: u8,
    /// Boost gauge at checkpoint capture.
    pub boost: f32,
    /// Remaining smart bombs at checkpoint capture.
    pub bombs: u8,
    /// Active weapon tier (`1..=3`).
    pub weapon_tier: u8,
    /// 7-bit detached ship part mask (`0` when intact).
    pub detached_mask: u8,
    /// Cumulative enemies destroyed.
    pub enemies_killed: u16,
    /// Cumulative enemies spawned.
    pub enemies_spawned: u16,
    /// Active BGM track key (`None` if silent).
    pub bgm_track_key: Option<&'static str>,
    /// Lowercase hex representation of the gameplay PRNG state.
    pub rng_hex: String,
    /// Lowercase hex representation of the VFX PRNG state.
    pub vfx_rng_hex: String,
}

/// Non-fatal checkpoint decoding error recorded during tolerant [`inspect_replay`] runs.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointError {
    /// Sector key from `meta.sectorCheckpoints`.
    pub sector: String,
    /// Human-readable validation error message.
    pub error: String,
}

/// Complete JSON-serializable replay inspection and validation report.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayAnalysis {
    /// Origin kind and display path.
    pub source: SourceInfo,
    /// Decoded header summary.
    pub header: HeaderSummary,
    /// Extracted metadata summary.
    pub meta: MetaSummary,
    /// Container size, gzip ratio, and CRC32 verification status.
    pub storage: StorageSummary,
    /// Input duty cycles, edge counts, and stick kinematics.
    pub telemetry: TelemetrySummary,
    /// Validated sector checkpoints ordered by sector key.
    pub checkpoints: Vec<CheckpointSummary>,
    /// Checkpoint validation errors collected in tolerant mode (omitted from JSON when empty).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub checkpoint_errors: Vec<CheckpointError>,
}

fn meta_str<'a>(meta: &'a serde_json::Map<String, Value>, key: &str, default: &'a str) -> String {
    match meta.get(key) {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => default.to_owned(),
    }
}

fn summarize_axis(vals: &[f32]) -> AxisRange {
    if vals.is_empty() {
        return AxisRange {
            min: 0.0,
            max: 0.0,
            rms: 0.0,
        };
    }
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    let mut sq = 0.0f64;
    for &vf in vals {
        let v = f64::from(vf);
        if v < min {
            min = v;
        }
        if v > max {
            max = v;
        }
        sq += v * v;
    }
    AxisRange {
        min,
        max,
        rms: (sq / vals.len() as f64).sqrt(),
    }
}

fn compute_stick_metrics(sx: &[i16], sy: &[i16], tick_hz: u8) -> StickMetrics {
    // Match `Float32Array` quantization used in `extractStreams` (`ibr2_domain_analysis.mjs`).
    let steer_x: Vec<f32> = sx.iter().map(|&q| dequantize_axis(q) as f32).collect();
    let steer_y: Vec<f32> = sy.iter().map(|&q| dequantize_axis(q) as f32).collect();
    let hz = f64::from(tick_hz);
    let mut peak_speed_x = 0.0f64;
    let mut peak_speed_y = 0.0f64;
    let mut peak_speed = 0.0f64;
    let mut peak_speed_tick = 0usize;

    for i in 1..steer_x.len() {
        let dx = (f64::from(steer_x[i]) - f64::from(steer_x[i - 1])).abs() * hz;
        let dy = (f64::from(steer_y[i]) - f64::from(steer_y[i - 1])).abs() * hz;
        let speed = dx.hypot(dy);
        if dx > peak_speed_x {
            peak_speed_x = dx;
        }
        if dy > peak_speed_y {
            peak_speed_y = dy;
        }
        if speed > peak_speed {
            peak_speed = speed;
            peak_speed_tick = i;
        }
    }

    StickMetrics {
        steer_x: summarize_axis(&steer_x),
        steer_y: summarize_axis(&steer_y),
        peak_speed_x,
        peak_speed_y,
        peak_speed,
        peak_speed_tick,
    }
}

fn decode_and_verify_checkpoints(
    meta: &serde_json::Map<String, Value>,
    total_ticks: u32,
    tick_hz: u8,
    strict: bool,
) -> Result<(Vec<CheckpointSummary>, Vec<CheckpointError>), Ibr2Error> {
    let Some(Value::Object(cp_map)) = meta.get("sectorCheckpoints") else {
        return Ok((Vec::new(), Vec::new()));
    };
    let mut entries: Vec<(u8, String, Option<String>)> = Vec::new();
    let mut errors: Vec<CheckpointError> = Vec::new();
    for (k, v) in cp_map {
        let sector = match k.parse::<u8>() {
            Ok(s) => s,
            Err(_) => {
                let err = Ibr2Error::InvalidCheckpoint {
                    sector: k.clone(),
                    reason: "sector key is not an integer".to_owned(),
                };
                if strict {
                    return Err(err);
                }
                errors.push(CheckpointError {
                    sector: k.clone(),
                    error: err.to_string(),
                });
                continue;
            }
        };
        match v.as_str() {
            Some(b64) => entries.push((sector, k.clone(), Some(b64.to_owned()))),
            None => {
                let err = Ibr2Error::InvalidCheckpoint {
                    sector: k.clone(),
                    reason: "checkpoint value is not a base64 string".to_owned(),
                };
                if strict {
                    return Err(err);
                }
                errors.push(CheckpointError {
                    sector: k.clone(),
                    error: err.to_string(),
                });
            }
        }
    }
    entries.sort_by_key(|(s, _, _)| *s);

    let mut out = Vec::with_capacity(entries.len());
    let mut prev_tick: Option<u32> = None;
    for (sector, key, maybe_b64) in entries {
        let Some(b64) = maybe_b64 else {
            continue;
        };
        let cp: SectorCheckpoint = match base64_to_checkpoint_bytes(&key, &b64)
            .and_then(|raw_cp| decode_sector_checkpoint(&key, &raw_cp))
        {
            Ok(c) => c,
            Err(err) => {
                if strict {
                    return Err(err);
                }
                errors.push(CheckpointError {
                    sector: key,
                    error: err.to_string(),
                });
                continue;
            }
        };
        if cp.tick > total_ticks {
            let err = Ibr2Error::CheckpointTickOutOfBounds {
                sector,
                tick: cp.tick,
                total_ticks,
            };
            if strict {
                return Err(err);
            }
            errors.push(CheckpointError {
                sector: key,
                error: err.to_string(),
            });
            continue;
        }
        if let Some(prev) = prev_tick
            && cp.tick < prev
        {
            let err = Ibr2Error::NonMonotonicCheckpoint {
                sector,
                tick: cp.tick,
                prev_tick: prev,
            };
            if strict {
                return Err(err);
            }
            errors.push(CheckpointError {
                sector: key,
                error: err.to_string(),
            });
            continue;
        }
        prev_tick = Some(cp.tick);
        out.push(CheckpointSummary {
            sector,
            level: cp.level,
            sector_name: sector_name(cp.level),
            tick: cp.tick,
            timestamp: format_timestamp(cp.tick, tick_hz),
            fsm_state: cp.fsm_state,
            score: cp.score,
            shield: cp.shield,
            min_shield: cp.run_stats.min_shield,
            boost: cp.boost,
            bombs: cp.bombs,
            weapon_tier: cp.weapon_tier,
            detached_mask: cp.ship_detached_mask,
            enemies_killed: cp.run_stats.enemies_killed,
            enemies_spawned: cp.run_stats.enemies_spawned,
            bgm_track_key: cp.bgm.track_key,
            rng_hex: format_hex32(cp.rng_state),
            vfx_rng_hex: format_hex32(cp.vfx_rng_state),
        });
    }
    Ok((out, errors))
}

/// Computes a strict domain analysis with inline 192 B checkpoint and monotonicity validation.
///
/// Used by CLI `--check`: aborts on the first corrupt, out-of-bounds, or non-monotonic
/// sector checkpoint inside `meta.sectorCheckpoints`.
///
/// # Errors
/// Returns [`Ibr2Error::InvalidCheckpoint`], [`Ibr2Error::CheckpointTickOutOfBounds`], or
/// [`Ibr2Error::NonMonotonicCheckpoint`] when any embedded checkpoint fails validation.
pub fn analyze_replay(
    unpacked: &UnpackedReplay,
    source_kind: &str,
    source_path: &str,
) -> Result<ReplayAnalysis, Ibr2Error> {
    analyze_replay_inner(unpacked, source_kind, source_path, true)
}

/// Computes a tolerant replay inspection matching Node `decodeInlineCheckpoints`.
///
/// Corrupt or out-of-bounds sector checkpoints are appended to
/// [`ReplayAnalysis::checkpoint_errors`] instead of failing the call (used by `--summary`,
/// `--domain`, and `--json`).
///
/// # Errors
/// Currently infallible for valid [`UnpackedReplay`] inputs; returns `Result` for symmetry
/// with [`analyze_replay`].
pub fn inspect_replay(
    unpacked: &UnpackedReplay,
    source_kind: &str,
    source_path: &str,
) -> Result<ReplayAnalysis, Ibr2Error> {
    analyze_replay_inner(unpacked, source_kind, source_path, false)
}

fn analyze_replay_inner(
    unpacked: &UnpackedReplay,
    source_kind: &str,
    source_path: &str,
    strict_checkpoints: bool,
) -> Result<ReplayAnalysis, Ibr2Error> {
    let d = &unpacked.decoded;
    let n = d.total_ticks as usize;
    let tick_hz = d.tick_hz;

    let mut fire = 0u32;
    let mut auto_fire = 0u32;
    let mut lock = 0u32;
    let mut boost = 0u32;
    let mut brake = 0u32;
    let mut bank_l = 0u32;
    let mut bank_r = 0u32;
    let mut cancel = 0u32;

    let mut roll_l = 0u32;
    let mut roll_r = 0u32;
    let mut bombs = 0u32;
    let mut lock_releases = 0u32;
    let mut retry_sector = 0u32;
    let mut skip_transition = 0u32;
    let mut boss_debug_jump = 0u32;

    let mut prev_f = 0u16;
    let mut lock_active = false;
    let reset_mask =
        live_flag::CANCEL_INPUTS | live_flag::RETRY_SECTOR | live_flag::BOSS_DEBUG_JUMP;

    for i in 0..n {
        let f = d.flags[i];
        if (f & live_flag::FIRE) != 0 {
            fire += 1;
        }
        if (f & live_flag::AUTO_FIRE) != 0 {
            auto_fire += 1;
        }
        if (f & live_flag::LOCK) != 0 {
            lock += 1;
        }
        if d.boost[i] > 0 {
            boost += 1;
        }
        if d.brake[i] > 0 {
            brake += 1;
        }
        if (f & live_flag::BANK_L) != 0 {
            bank_l += 1;
        }
        if (f & live_flag::BANK_R) != 0 {
            bank_r += 1;
        }
        if (f & live_flag::CANCEL_INPUTS) != 0 {
            cancel += 1;
        }

        let rising = f & !prev_f;
        if (rising & live_flag::BOMB) != 0 {
            bombs += 1;
        }
        if (rising & live_flag::ROLL_L) != 0 {
            roll_l += 1;
        }
        if (rising & live_flag::ROLL_R) != 0 {
            roll_r += 1;
        }
        if (rising & live_flag::RETRY_SECTOR) != 0 {
            retry_sector += 1;
        }
        if (rising & live_flag::SKIP_TRANSITION) != 0 {
            skip_transition += 1;
        }
        if (rising & live_flag::BOSS_DEBUG_JUMP) != 0 {
            boss_debug_jump += 1;
        }

        if (f & reset_mask) != 0 {
            lock_active = false;
        }
        let lock_now = (f & live_flag::LOCK) != 0;
        if !lock_now && lock_active {
            lock_releases += 1;
        }
        lock_active = lock_now;
        prev_f = f;
    }

    let pct = |v: u32| -> f64 {
        if n > 0 {
            (f64::from(v) / n as f64) * 100.0
        } else {
            0.0
        }
    };

    let raw_bytes = unpacked.raw.len();
    let packed_bytes = unpacked.packed_bytes;
    let soa_bytes = n * IBR2_BYTES_PER_TICK;
    let input_device = meta_str(&d.meta, "inputDevice", "n/a");
    let (checkpoints, checkpoint_errors) =
        decode_and_verify_checkpoints(&d.meta, d.total_ticks, tick_hz, strict_checkpoints)?;

    Ok(ReplayAnalysis {
        source: SourceInfo {
            kind: source_kind.to_owned(),
            path: source_path.to_owned(),
        },
        header: HeaderSummary {
            magic: "IBR2",
            version: d.version,
            seed: d.seed,
            seed_hex: format_hex32(d.seed),
            start_level: d.start_level,
            sector_name: sector_name(d.start_level),
            tick_hz,
            total_ticks: d.total_ticks,
            duration_sec: f64::from(d.total_ticks) / f64::from(tick_hz),
            duration: format_timestamp(d.total_ticks, tick_hz),
            build_hash: d.build_hash,
            build_hash_hex: format_hex32(d.build_hash),
            debris_budget_mode: d.debris_budget_mode,
            jump_to_boss: d.jump_to_boss,
            fixed_visual_step: d.fixed_visual_step,
        },
        meta: MetaSummary {
            build_version: meta_str(&d.meta, "buildVersion", "?"),
            commit_short: meta_str(&d.meta, "commitShort", "dev"),
            recorded_at: meta_str(&d.meta, "recordedAt", "n/a"),
            input_device: input_device.clone(),
            final_score: d.meta.get("finalScore").and_then(Value::as_i64),
            end_fsm: d
                .meta
                .get("endFsm")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
        },
        storage: StorageSummary {
            packed_bytes,
            raw_bytes,
            header_bytes: IBR2_HEADER_BYTES,
            meta_bytes: d.meta_len,
            soa_bytes,
            was_gzip: unpacked.was_gzip,
            compression_ratio: if packed_bytes > 0 {
                raw_bytes as f64 / packed_bytes as f64
            } else {
                1.0
            },
            bytes_per_tick_packed: if n > 0 {
                packed_bytes as f64 / n as f64
            } else {
                0.0
            },
            bytes_per_tick_raw: if n > 0 {
                raw_bytes as f64 / n as f64
            } else {
                0.0
            },
            crc32: Crc32Status {
                verified: true,
                valid: true,
                hex: format_hex32(d.crc32),
            },
        },
        telemetry: TelemetrySummary {
            fire_pct: pct(fire),
            auto_fire_pct: pct(auto_fire),
            lock_pct: pct(lock),
            boost_pct: pct(boost),
            brake_pct: pct(brake),
            bank_l_pct: pct(bank_l),
            bank_r_pct: pct(bank_r),
            cancel_inputs_pct: pct(cancel),
            counts: ActionCounts {
                roll_l,
                roll_r,
                rolls_total: roll_l + roll_r,
                bombs,
                lock_releases,
                retry_sector,
                skip_transition,
                boss_debug_jump,
            },
            lifecycle: scan_lifecycle_flags(&d.flags),
            stick: compute_stick_metrics(&d.sx, &d.sy, tick_hz),
            input_device,
            debris_budget_mode: d.debris_budget_mode,
        },
        checkpoints,
        checkpoint_errors,
    })
}

/// Formats a compact multi-line human summary matching `scripts/inspect_ibr2.mjs --view none`.
#[must_use]
pub fn format_short_summary(a: &ReplayAnalysis) -> String {
    let score = a
        .meta
        .final_score
        .map_or_else(|| "n/a".to_owned(), |s| s.to_string());
    let end_fsm = a.meta.end_fsm.as_deref().unwrap_or("n/a");
    let enc = if a.storage.was_gzip { "gzip" } else { "raw" };
    let mut lines = vec![
        "=== Iron Bastion IBR2 Inspector ===".to_owned(),
        format!("Source      : {} ({})", a.source.kind, a.source.path),
        format!(
            "Payload     : {} B packed -> {} B raw IBR2 ({enc})",
            a.storage.packed_bytes, a.storage.raw_bytes
        ),
        format!(
            "Run         : seed={} | S{} | {} ticks ({:.2}s @ {}Hz) | score={score} | end={end_fsm}",
            a.header.seed,
            a.header.start_level,
            a.header.total_ticks,
            a.header.duration_sec,
            a.header.tick_hz
        ),
        format!(
            "Build/Date  : v{} ({}) | {} | input={}",
            a.meta.build_version, a.meta.commit_short, a.meta.recorded_at, a.meta.input_device
        ),
        format!(
            "Integrity   : CRC32 OK ({}) | buildHash={} | checkpoints={}",
            a.storage.crc32.hex,
            a.header.build_hash_hex,
            a.checkpoints.len()
        ),
    ];
    if !a.checkpoints.is_empty() {
        let cps: Vec<String> = a
            .checkpoints
            .iter()
            .map(|c| format!("S{}@t={} (score={})", c.sector, c.tick, c.score))
            .collect();
        lines.push(format!("Checkpoints : {}", cps.join(", ")));
    }
    if !a.checkpoint_errors.is_empty() {
        let errs: Vec<String> = a
            .checkpoint_errors
            .iter()
            .map(|e| format!("S{}: {}", e.sector, e.error))
            .collect();
        lines.push(format!("CP Warnings : {}", errs.join("; ")));
    }
    lines.join("\n")
}

/// Formats a detailed domain inspection tree matching `scripts/inspect_ibr2.mjs --view domain`.
#[must_use]
pub fn format_domain_summary(a: &ReplayAnalysis) -> String {
    let score = a
        .meta
        .final_score
        .map_or_else(|| "n/a".to_owned(), |s| s.to_string());
    let end_fsm = a.meta.end_fsm.as_deref().unwrap_or("n/a");
    let enc = if a.storage.was_gzip { "gzip" } else { "raw" };
    let c = &a.telemetry.counts;
    let st = &a.telemetry.stick;
    let mut lines = vec![
        format!(
            "Iron Bastion IBR2 v{} — Domain Inspector (Rust)",
            a.header.version
        ),
        "├─ Conteneur & Intégrité".to_owned(),
        format!("│  ├─ Source   : {} ({})", a.source.kind, a.source.path),
        format!(
            "│  ├─ Payload  : {} o ({:.1} Ko) packed -> {} o ({:.1} Ko) raw ({enc}, ratio {:.2}×)",
            a.storage.packed_bytes,
            a.storage.packed_bytes as f64 / BYTES_PER_KIB,
            a.storage.raw_bytes,
            a.storage.raw_bytes as f64 / BYTES_PER_KIB,
            a.storage.compression_ratio
        ),
        format!(
            "│  ├─ Densité  : {:.2} o/tick packed ({:.2} o/tick raw) | {}o hdr + {}o meta + {}o SoA",
            a.storage.bytes_per_tick_packed,
            a.storage.bytes_per_tick_raw,
            a.storage.header_bytes,
            a.storage.meta_bytes,
            a.storage.soa_bytes
        ),
        format!(
            "│  └─ Intégrité: CRC32 ✓ ({}) | buildHash={}",
            a.storage.crc32.hex, a.header.build_hash_hex
        ),
        "├─ Session & Déterminisme".to_owned(),
        format!(
            "│  ├─ Run      : seed={} ({}) | {} | {} ticks ({} @ {}Hz)",
            a.header.seed,
            a.header.seed_hex,
            a.header.sector_name,
            a.header.total_ticks,
            a.header.duration,
            a.header.tick_hz
        ),
        format!(
            "│  ├─ Issue    : score={score} | end={end_fsm} | build=v{} ({})",
            a.meta.build_version, a.meta.commit_short
        ),
        format!(
            "│  └─ Contexte : date={} | input={} | debris={} | jumpBoss={} | fixedStep={}",
            a.meta.recorded_at,
            a.meta.input_device,
            a.header.debris_budget_mode,
            u8::from(a.header.jump_to_boss),
            u8::from(a.header.fixed_visual_step)
        ),
        "├─ Profil Combat & Télémétrie".to_owned(),
        format!(
            "│  ├─ Ratios   : FIRE {:.1}% | LOCK {:.1}% | BOOST {:.1}% | BRAKE {:.1}% | AUTO {:.1}%",
            a.telemetry.fire_pct,
            a.telemetry.lock_pct,
            a.telemetry.boost_pct,
            a.telemetry.brake_pct,
            a.telemetry.auto_fire_pct
        ),
        format!(
            "│  ├─ Actions  : ROLL L={} R={} (tot={}) | BOMB={} | LOCK_REL={} | RETRY={} | SKIP={}",
            c.roll_l,
            c.roll_r,
            c.rolls_total,
            c.bombs,
            c.lock_releases,
            c.retry_sector,
            c.skip_transition
        ),
        format!(
            "│  └─ Stick    : peak={:.1} u/s (@t={}, vx={:.1}, vy={:.1}) | X[{:.2}..{:.2} rms={:.2}] Y[{:.2}..{:.2} rms={:.2}]",
            st.peak_speed,
            st.peak_speed_tick,
            st.peak_speed_x,
            st.peak_speed_y,
            st.steer_x.min,
            st.steer_x.max,
            st.steer_x.rms,
            st.steer_y.min,
            st.steer_y.max,
            st.steer_y.rms
        ),
        format!("└─ Checkpoints Secteur 192 o ({})", a.checkpoints.len()),
    ];
    let total_cp_rows = a.checkpoints.len() + a.checkpoint_errors.len();
    for (idx, cp) in a.checkpoints.iter().enumerate() {
        let branch = if idx + 1 == total_cp_rows {
            "└─"
        } else {
            "├─"
        };
        let state_str = if cp.detached_mask == 0 {
            "intact"
        } else {
            "damaged"
        };
        lines.push(format!(
            "   {branch} {} @ {} (t={}) | score={} | shield={:.0} (min {}) | tier={} | bombs={} | kills={}/{} | BGM={} | {state_str}",
            cp.sector_name,
            cp.timestamp,
            cp.tick,
            cp.score,
            cp.shield,
            cp.min_shield,
            cp.weapon_tier,
            cp.bombs,
            cp.enemies_killed,
            cp.enemies_spawned,
            cp.bgm_track_key.unwrap_or("none")
        ));
    }
    for (idx, err) in a.checkpoint_errors.iter().enumerate() {
        let branch = if a.checkpoints.len() + idx + 1 == total_cp_rows {
            "└─"
        } else {
            "├─"
        };
        lines.push(format!("   {branch} S{} [ERROR] {}", err.sector, err.error));
    }
    lines.join("\n")
}
