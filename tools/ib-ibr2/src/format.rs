//! Binary `IBR2` v2 replay codec, gzip envelope unpacker, CRC32, and tick bitflags.
//!
//! ## Binary Layout (`IBR2` v2)
//! - **Header (`32` bytes, little-endian)**:
//!   - `0..4`: `magic` (`0x3252_4249`, ASCII `"IBR2"`)
//!   - `4`: `version` (`2`), `5`: `header_flags`, `6`: `start_level` (`1..=3`), `7`: `tick_hz` (`60`)
//!   - `8..12`: `seed` (`u32`), `12..16`: `total_ticks` (`u32`), `16..20`: `build_hash` (`u32`)
//!   - `20..24`: `meta_len` (`u32`, `<= 16_384`), `24..28`: `crc32` over `[32..]`, `28..32`: `reserved` (`0`)
//! - **Metadata (`meta_len` bytes)**: UTF-8 JSON object (`<= IBR2_MAX_META_DEPTH` nesting,
//!   `<= IBR2_MAX_META_KEYS` items per container, prototype-pollution keys stripped).
//! - **SoA Tick Streams (`total_ticks × 8` bytes)**:
//!   `sx_hi`, `sx_lo`, `sy_hi`, `sy_lo` (16-bit big-endian wrapping delta planes),
//!   `boost` (`u8`), `brake` (`u8`), `flags_hi`, `flags_lo` (raw big-endian `u16` planes).

use std::io::Read;

use flate2::read::GzDecoder;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::error::Ibr2Error;

/// Little-endian `u32` representation of ASCII `"IBR2"` (`0x3252_4249`).
pub const IBR2_MAGIC: u32 = 0x3252_4249;
/// Supported `IBR2` binary format version (`2`).
pub const IBR2_VERSION: u8 = 2;
/// Fixed simulation tick rate in Hz (`60`).
pub const IBR2_TICK_HZ: u8 = 60;
/// Fixed `IBR2` binary header size in bytes (`32`).
pub const IBR2_HEADER_BYTES: usize = 32;
/// Uncompressed Structure-of-Arrays (SoA) footprint per simulation tick in bytes (`8`).
pub const IBR2_BYTES_PER_TICK: usize = 8;
/// Maximum allowed UTF-8 JSON metadata block size in bytes (`16 KiB`).
pub const IBR2_MAX_META_BYTES: usize = 16_384;
/// Maximum allowed simulation length in ticks (`2` hours at `60` Hz = `432_000` ticks).
pub const IBR2_MAX_TICKS: u32 = 60 * 60 * 60 * 2;
/// Hard ceiling on uncompressed `IBR2` payload size in bytes (`16 MiB`).
pub const IBR2_MAX_DECOMPRESSED_BYTES: usize = 16 * 1024 * 1024;
/// Maximum imported replay file size enforced by the web client (`4 MiB`).
pub const IBR2_MAX_IMPORT_BYTES: usize = 4 * 1024 * 1024;
/// Maximum JSON metadata object/array nesting depth (`6`).
pub const IBR2_MAX_META_DEPTH: usize = 6;
/// Maximum number of keys per JSON object or elements per JSON array in metadata (`64`).
pub const IBR2_MAX_META_KEYS: usize = 64;
/// Signed 16-bit full-scale denominator used to dequantize steering axes to `[-1.0, 1.0]`.
pub const AXIS_SCALE: f64 = 32_767.0;
/// Unsigned 8-bit full-scale denominator used to dequantize `boost`/`brake` to `[0.0, 1.0]`.
pub const UNIT_SCALE: f64 = 255.0;

/// Header flag bit indicating mobile debris budget mode (`0x01`).
pub const IBR2_HEADER_FLAG_MOBILE_DEBRIS: u8 = 1 << 0;
/// Header flag bit indicating the run jumped directly to the boss encounter (`0x02`).
pub const IBR2_HEADER_FLAG_JUMP_TO_BOSS: u8 = 1 << 1;
/// Header flag bit indicating fixed visual simulation step mode (`0x04`).
pub const IBR2_HEADER_FLAG_FIXED_VISUAL_STEP: u8 = 1 << 2;
/// Bitmask of all defined `IBR2` header flag bits (`0x07`).
pub const IBR2_HEADER_FLAG_MASK: u8 = 0x7;

/// Per-tick 16-bit input and lifecycle bitflags stored in `DecodedReplay::flags`.
pub mod live_flag {
    /// Primary weapon fire held (`bit 0`).
    pub const FIRE: u16 = 1 << 0;
    /// Target lock / charged beam held (`bit 1`).
    pub const LOCK: u16 = 1 << 1;
    /// Barrel roll left triggered/held (`bit 2`).
    pub const ROLL_L: u16 = 1 << 2;
    /// Barrel roll right triggered/held (`bit 3`).
    pub const ROLL_R: u16 = 1 << 3;
    /// Smart bomb input (`bit 4`).
    pub const BOMB: u16 = 1 << 4;
    /// Auto-fire toggle active (`bit 5`).
    pub const AUTO_FIRE: u16 = 1 << 5;
    /// Sector intro/warp transition skipped (`bit 6`).
    pub const SKIP_TRANSITION: u16 = 1 << 6;
    /// Left wing bank input held (`bit 7`).
    pub const BANK_L: u16 = 1 << 7;
    /// Right wing bank input held (`bit 8`).
    pub const BANK_R: u16 = 1 << 8;
    /// Sector retry triggered (`bit 9`).
    pub const RETRY_SECTOR: u16 = 1 << 9;
    /// Debug jump-to-boss shortcut triggered (`bit 10`).
    pub const BOSS_DEBUG_JUMP: u16 = 1 << 10;
    /// All active inputs cancelled on this tick (`bit 11`).
    pub const CANCEL_INPUTS: u16 = 1 << 11;
}
/// Bitmask covering all 12 defined [`live_flag`] bits (`0x0fff`).
pub const LIVE_FLAG_MASK: u16 = 0x0fff;

/// IEEE-802.3 reflected CRC32 polynomial (`0xedb8_8320`).
const CRC32_POLYNOMIAL: u32 = 0xedb8_8320;
/// 32-bit FNV-1a offset basis used by [`hash_build_tag`].
const FNV1A_32_OFFSET_BASIS: u32 = 0x811c_9dc5;
/// 32-bit FNV-1a prime used by [`hash_build_tag`].
const FNV1A_32_PRIME: u32 = 0x0100_0193;
/// Symmetric clamp bound for signed 16-bit steering axes (`32_767`, clamping `i16::MIN` to `-1.0`).
const AXIS_CLAMP_MAX: i32 = 32_767;
/// RFC 1952 gzip 2-byte magic signature (`0x1f, 0x8b`).
const GZIP_MAGIC: [u8; 2] = [0x1f, 0x8b];
/// Minimum valid starting sector level (`S1`).
const MIN_START_LEVEL: u8 = 1;
/// Maximum valid starting sector level (`S3`).
const MAX_START_LEVEL: u8 = 3;

/// Header byte offsets within the 32-byte `IBR2` v2 header.
const HDR_OFF_VERSION: usize = 4;
const HDR_OFF_FLAGS: usize = 5;
const HDR_OFF_START_LEVEL: usize = 6;
const HDR_OFF_TICK_HZ: usize = 7;
const HDR_OFF_SEED: usize = 8;
const HDR_OFF_TOTAL_TICKS: usize = 12;
const HDR_OFF_BUILD_HASH: usize = 16;
const HDR_OFF_META_LEN: usize = 20;
const HDR_OFF_CRC32: usize = 24;
const HDR_OFF_RESERVED: usize = 28;

const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if (c & 1) != 0 {
                CRC32_POLYNOMIAL ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
};

/// Computes IEEE-802.3 CRC32 (bit-identical to `computeCrc32` in `src/core/replayFormat.js`).
#[must_use]
pub fn compute_crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        crc = CRC32_TABLE[((crc ^ u32::from(b)) & 0xff) as usize] ^ (crc >> 8);
    }
    !crc
}

/// Computes the 32-bit FNV-1a hash matching `hashBuildTag` in `src/core/replayFormat.js`.
///
/// Returns `0` for an empty `tag`. Iterates UTF-16 code units masked to `& 0xff` to stay
/// bit-identical with JS `charCodeAt(i) & 0xff`.
#[must_use]
pub fn hash_build_tag(tag: &str) -> u32 {
    if tag.is_empty() {
        return 0;
    }
    let mut h = FNV1A_32_OFFSET_BASIS;
    for ch in tag.encode_utf16() {
        h = (h ^ u32::from(ch & 0xff)).wrapping_mul(FNV1A_32_PRIME);
    }
    h
}

/// Dequantizes a signed 16-bit steering axis sample into `[-1.0, 1.0]`.
///
/// Clamps `q` to `[-32_767, 32_767]` before dividing by [`AXIS_SCALE`] and normalizes `-0.0`
/// to `+0.0`.
#[must_use]
pub fn dequantize_axis(q: i16) -> f64 {
    let clamped = i32::from(q).clamp(-AXIS_CLAMP_MAX, AXIS_CLAMP_MAX);
    let val = f64::from(clamped) / AXIS_SCALE;
    if val == 0.0 { 0.0 } else { val }
}

/// Dequantizes an unsigned 8-bit `boost` or `brake` sample into `[0.0, 1.0]`.
#[must_use]
pub fn dequantize_unit(q: u8) -> f64 {
    f64::from(q) / UNIT_SCALE
}

/// Returns `true` if `bytes` begins with the RFC 1952 gzip magic header (`0x1f 0x8b`).
#[must_use]
pub fn is_gzip_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= GZIP_MAGIC.len() && bytes[0] == GZIP_MAGIC[0] && bytes[1] == GZIP_MAGIC[1]
}

/// Decompresses an RFC 1952 gzip payload (or passes raw bytes through) up to `max_bytes`.
///
/// Returns `(payload, was_gzip)`.
///
/// # Errors
/// Returns [`Ibr2Error::PayloadTooLarge`] if `input.len() > max_bytes` or the decompressed
/// stream exceeds `max_bytes` (anti-zip-bomb guard), or [`Ibr2Error::GzipDecompress`] if the
/// gzip stream is corrupt.
pub fn gunzip_bytes(input: &[u8], max_bytes: usize) -> Result<(Vec<u8>, bool), Ibr2Error> {
    if input.len() > max_bytes {
        return Err(Ibr2Error::PayloadTooLarge { limit: max_bytes });
    }
    if !is_gzip_bytes(input) {
        return Ok((input.to_vec(), false));
    }
    let decoder = GzDecoder::new(input);
    let mut out = Vec::new();
    let limit = (max_bytes as u64).saturating_add(1);
    decoder
        .take(limit)
        .read_to_end(&mut out)
        .map_err(|e| Ibr2Error::GzipDecompress(e.to_string()))?;
    if out.len() > max_bytes {
        return Err(Ibr2Error::PayloadTooLarge { limit: max_bytes });
    }
    Ok((out, true))
}

/// Decoded `IBR2` v2 replay header, sanitized metadata, and per-tick input streams.
#[derive(Debug, Clone)]
pub struct DecodedReplay {
    /// Format version byte (`2`).
    pub version: u8,
    /// Bitfield of [`IBR2_HEADER_FLAG_MOBILE_DEBRIS`], [`IBR2_HEADER_FLAG_JUMP_TO_BOSS`], and
    /// [`IBR2_HEADER_FLAG_FIXED_VISUAL_STEP`].
    pub header_flags: u8,
    /// Deterministic PRNG run seed (`u32`).
    pub seed: u32,
    /// Starting sector index (`1..=3`).
    pub start_level: u8,
    /// Simulation tick frequency in Hz (`60`).
    pub tick_hz: u8,
    /// Total recorded simulation ticks (`<= IBR2_MAX_TICKS`).
    pub total_ticks: u32,
    /// 32-bit FNV-1a hash of the commit/build tag from [`hash_build_tag`].
    pub build_hash: u32,
    /// Byte length of the raw UTF-8 JSON metadata block (`<= IBR2_MAX_META_BYTES`).
    pub meta_len: usize,
    /// Header CRC32 checksum computed over `[IBR2_HEADER_BYTES..]`.
    pub crc32: u32,
    /// Derived debris budget label (`"mobile"` or `"desktop"`).
    pub debris_budget_mode: &'static str,
    /// Whether the replay starts with a debug/direct jump to boss.
    pub jump_to_boss: bool,
    /// Whether fixed visual stepping was enabled during capture.
    pub fixed_visual_step: bool,
    /// Sanitized JSON metadata object (`Map::new()` when `meta_len == 0`).
    pub meta: Map<String, Value>,
    /// Quantized X steering stream (`total_ticks` entries, `[-32768, 32767]`).
    pub sx: Vec<i16>,
    /// Quantized Y steering stream (`total_ticks` entries, `[-32768, 32767]`).
    pub sy: Vec<i16>,
    /// Quantized boost throttle stream (`total_ticks` entries, `0..=255`).
    pub boost: Vec<u8>,
    /// Quantized brake throttle stream (`total_ticks` entries, `0..=255`).
    pub brake: Vec<u8>,
    /// Per-tick [`live_flag`] bitmasks (`total_ticks` entries).
    pub flags: Vec<u16>,
}

/// Container holding both the raw `IBR2` bytes and the decoded replay state.
#[derive(Debug, Clone)]
pub struct UnpackedReplay {
    /// Uncompressed raw `IBR2` byte buffer.
    pub raw: Vec<u8>,
    /// Decoded header, metadata, and input streams.
    pub decoded: DecodedReplay,
    /// Original byte size before optional gzip decompression.
    pub packed_bytes: usize,
    /// `true` if the input payload was RFC 1952 gzip-compressed.
    pub was_gzip: bool,
}

/// Total tick counts (level-based, not edge-triggered) for lifecycle control flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleFlagCounts {
    /// Number of ticks with [`live_flag::SKIP_TRANSITION`] set.
    pub skip_ticks: u32,
    /// Number of ticks with [`live_flag::BOSS_DEBUG_JUMP`] set.
    pub debug_jump_ticks: u32,
    /// Number of ticks with [`live_flag::RETRY_SECTOR`] set.
    pub retry_ticks: u32,
}

/// Counts per-tick occurrences of lifecycle flags across a `flags` stream.
#[must_use]
pub fn scan_lifecycle_flags(flags: &[u16]) -> LifecycleFlagCounts {
    let mut skip_ticks = 0u32;
    let mut debug_jump_ticks = 0u32;
    let mut retry_ticks = 0u32;
    for &f in flags {
        if (f & live_flag::SKIP_TRANSITION) != 0 {
            skip_ticks += 1;
        }
        if (f & live_flag::BOSS_DEBUG_JUMP) != 0 {
            debug_jump_ticks += 1;
        }
        if (f & live_flag::RETRY_SECTOR) != 0 {
            retry_ticks += 1;
        }
    }
    LifecycleFlagCounts {
        skip_ticks,
        debug_jump_ticks,
        retry_ticks,
    }
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, Ibr2Error> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or(Ibr2Error::TruncatedHeader { got: bytes.len() })?;
    let arr: [u8; 4] = slice
        .try_into()
        .map_err(|_| Ibr2Error::TruncatedHeader { got: bytes.len() })?;
    Ok(u32::from_le_bytes(arr))
}

fn is_dangerous_meta_key(k: &str) -> bool {
    matches!(k, "__proto__" | "constructor" | "prototype")
}

fn sanitize_meta_value(val: Value, depth: usize) -> Result<Value, Ibr2Error> {
    if depth > IBR2_MAX_META_DEPTH {
        return Err(Ibr2Error::MetaDepthExceeded);
    }
    match val {
        Value::Array(items) => {
            if items.len() > IBR2_MAX_META_KEYS {
                return Err(Ibr2Error::MetaContainerTooLarge {
                    kind: "array",
                    len: items.len(),
                });
            }
            let mut clean = Vec::with_capacity(items.len());
            for item in items {
                clean.push(sanitize_meta_value(item, depth + 1)?);
            }
            Ok(Value::Array(clean))
        }
        Value::Object(map) => {
            if map.len() > IBR2_MAX_META_KEYS {
                return Err(Ibr2Error::MetaContainerTooLarge {
                    kind: "object",
                    len: map.len(),
                });
            }
            let mut clean = Map::with_capacity(map.len());
            for (k, v) in map {
                if !is_dangerous_meta_key(&k) {
                    clean.insert(k, sanitize_meta_value(v, depth + 1)?);
                }
            }
            Ok(Value::Object(clean))
        }
        primitive => Ok(primitive),
    }
}

fn read_16_planes_delta(hi: &[u8], lo: &[u8]) -> Vec<i16> {
    let mut out = Vec::with_capacity(hi.len());
    let mut prev = 0u16;
    for (&h, &l) in hi.iter().zip(lo.iter()) {
        let delta = u16::from_be_bytes([h, l]);
        prev = prev.wrapping_add(delta);
        out.push(prev as i16);
    }
    out
}

fn read_16_planes_raw(hi: &[u8], lo: &[u8]) -> Vec<u16> {
    let mut out = Vec::with_capacity(hi.len());
    for (&h, &l) in hi.iter().zip(lo.iter()) {
        out.push(u16::from_be_bytes([h, l]));
    }
    out
}

fn slice_checked(bytes: &[u8], offset: usize, len: usize) -> Result<&[u8], Ibr2Error> {
    let end = offset.checked_add(len).ok_or(Ibr2Error::LengthMismatch {
        got: bytes.len(),
        expected: usize::MAX,
    })?;
    bytes.get(offset..end).ok_or(Ibr2Error::LengthMismatch {
        got: bytes.len(),
        expected: end,
    })
}

/// Decodes and strictly validates raw (uncompressed) `IBR2` bytes without panicking.
///
/// Enforces exact 32-byte header invariants, length arithmetic, IEEE-802.3 CRC32 verification,
/// UTF-8 JSON object parsing, prototype-pollution key stripping, and SoA stream unpacking.
///
/// # Errors
/// Returns [`Ibr2Error::PayloadTooLarge`], [`Ibr2Error::TruncatedHeader`],
/// [`Ibr2Error::InvalidMagic`], [`Ibr2Error::UnsupportedVersion`],
/// [`Ibr2Error::InvalidHeaderFlags`], [`Ibr2Error::InvalidStartLevel`],
/// [`Ibr2Error::InvalidTickHz`], [`Ibr2Error::InvalidReserved`],
/// [`Ibr2Error::MetaTooLarge`], [`Ibr2Error::TotalTicksOutOfBounds`],
/// [`Ibr2Error::LengthMismatch`], [`Ibr2Error::Crc32Mismatch`],
/// [`Ibr2Error::InvalidMetaUtf8`], [`Ibr2Error::InvalidMetaJson`],
/// [`Ibr2Error::MetaNotObject`], [`Ibr2Error::MetaDepthExceeded`], or
/// [`Ibr2Error::MetaContainerTooLarge`] on any format or integrity violation.
pub fn decode_replay_binary(bytes: &[u8]) -> Result<DecodedReplay, Ibr2Error> {
    if bytes.len() > IBR2_MAX_DECOMPRESSED_BYTES {
        return Err(Ibr2Error::PayloadTooLarge {
            limit: IBR2_MAX_DECOMPRESSED_BYTES,
        });
    }
    if bytes.len() < IBR2_HEADER_BYTES {
        return Err(Ibr2Error::TruncatedHeader { got: bytes.len() });
    }

    let magic = read_u32_le(bytes, 0)?;
    if magic != IBR2_MAGIC {
        return Err(Ibr2Error::InvalidMagic { got: magic });
    }
    let version = bytes[HDR_OFF_VERSION];
    if version != IBR2_VERSION {
        return Err(Ibr2Error::UnsupportedVersion { got: version });
    }
    let header_flags = bytes[HDR_OFF_FLAGS];
    if (header_flags & !IBR2_HEADER_FLAG_MASK) != 0 {
        return Err(Ibr2Error::InvalidHeaderFlags { got: header_flags });
    }
    let start_level = bytes[HDR_OFF_START_LEVEL];
    if !(MIN_START_LEVEL..=MAX_START_LEVEL).contains(&start_level) {
        return Err(Ibr2Error::InvalidStartLevel { got: start_level });
    }
    let tick_hz = bytes[HDR_OFF_TICK_HZ];
    if tick_hz != IBR2_TICK_HZ {
        return Err(Ibr2Error::InvalidTickHz { got: tick_hz });
    }

    let seed = read_u32_le(bytes, HDR_OFF_SEED)?;
    let total_ticks = read_u32_le(bytes, HDR_OFF_TOTAL_TICKS)?;
    let build_hash = read_u32_le(bytes, HDR_OFF_BUILD_HASH)?;
    let meta_len_u32 = read_u32_le(bytes, HDR_OFF_META_LEN)?;
    let expected_crc = read_u32_le(bytes, HDR_OFF_CRC32)?;
    let reserved = read_u32_le(bytes, HDR_OFF_RESERVED)?;

    if reserved != 0 {
        return Err(Ibr2Error::InvalidReserved { got: reserved });
    }
    let meta_len = meta_len_u32 as usize;
    if meta_len > IBR2_MAX_META_BYTES {
        return Err(Ibr2Error::MetaTooLarge { got: meta_len_u32 });
    }
    if total_ticks > IBR2_MAX_TICKS {
        return Err(Ibr2Error::TotalTicksOutOfBounds { got: total_ticks });
    }

    let n = total_ticks as usize;
    let soa_bytes = n
        .checked_mul(IBR2_BYTES_PER_TICK)
        .ok_or(Ibr2Error::TotalTicksOutOfBounds { got: total_ticks })?;
    let expected_len = IBR2_HEADER_BYTES
        .checked_add(meta_len)
        .and_then(|v| v.checked_add(soa_bytes))
        .ok_or(Ibr2Error::TotalTicksOutOfBounds { got: total_ticks })?;
    if bytes.len() != expected_len {
        return Err(Ibr2Error::LengthMismatch {
            got: bytes.len(),
            expected: expected_len,
        });
    }

    let payload = slice_checked(bytes, IBR2_HEADER_BYTES, bytes.len() - IBR2_HEADER_BYTES)?;
    let actual_crc = compute_crc32(payload);
    if actual_crc != expected_crc {
        return Err(Ibr2Error::Crc32Mismatch {
            got: actual_crc,
            expected: expected_crc,
        });
    }

    let meta = if meta_len > 0 {
        let meta_slice = slice_checked(bytes, IBR2_HEADER_BYTES, meta_len)?;
        let meta_str = std::str::from_utf8(meta_slice)
            .map_err(|e| Ibr2Error::InvalidMetaUtf8(e.to_string()))?;
        let parsed: Value = serde_json::from_str(meta_str)
            .map_err(|e| Ibr2Error::InvalidMetaJson(e.to_string()))?;
        if !parsed.is_object() {
            return Err(Ibr2Error::MetaNotObject);
        }
        match sanitize_meta_value(parsed, 0)? {
            Value::Object(m) => m,
            _ => return Err(Ibr2Error::MetaNotObject),
        }
    } else {
        Map::new()
    };

    let off = IBR2_HEADER_BYTES + meta_len;
    let sx_hi = slice_checked(bytes, off, n)?;
    let sx_lo = slice_checked(bytes, off + n, n)?;
    let sy_hi = slice_checked(bytes, off + 2 * n, n)?;
    let sy_lo = slice_checked(bytes, off + 3 * n, n)?;
    let boost = slice_checked(bytes, off + 4 * n, n)?.to_vec();
    let brake = slice_checked(bytes, off + 5 * n, n)?.to_vec();
    let flg_hi = slice_checked(bytes, off + 6 * n, n)?;
    let flg_lo = slice_checked(bytes, off + 7 * n, n)?;

    Ok(DecodedReplay {
        version,
        header_flags,
        seed,
        start_level,
        tick_hz,
        total_ticks,
        build_hash,
        meta_len,
        crc32: expected_crc,
        debris_budget_mode: if (header_flags & IBR2_HEADER_FLAG_MOBILE_DEBRIS) != 0 {
            "mobile"
        } else {
            "desktop"
        },
        jump_to_boss: (header_flags & IBR2_HEADER_FLAG_JUMP_TO_BOSS) != 0,
        fixed_visual_step: (header_flags & IBR2_HEADER_FLAG_FIXED_VISUAL_STEP) != 0,
        meta,
        sx: read_16_planes_delta(sx_hi, sx_lo),
        sy: read_16_planes_delta(sy_hi, sy_lo),
        boost,
        brake,
        flags: read_16_planes_raw(flg_hi, flg_lo),
    })
}

/// Auto-detects gzip vs raw `IBR2`, decompresses up to [`IBR2_MAX_DECOMPRESSED_BYTES`], and decodes.
///
/// # Errors
/// Propagates any decompression error from [`gunzip_bytes`] or binary validation error from
/// [`decode_replay_binary`].
pub fn unpack_ibr2_bytes(input: &[u8]) -> Result<UnpackedReplay, Ibr2Error> {
    let (raw, was_gzip) = gunzip_bytes(input, IBR2_MAX_DECOMPRESSED_BYTES)?;
    let decoded = decode_replay_binary(&raw)?;
    Ok(UnpackedReplay {
        raw,
        decoded,
        packed_bytes: input.len(),
        was_gzip,
    })
}

/// Encodes a [`DecodedReplay`] into valid raw `IBR2` v2 bytes using strict header invariants.
///
/// Recomputes `meta_len` and `crc32` from `rec.meta` and the encoded SoA payload (`rec.meta_len`
/// and `rec.crc32` fields on the input struct are ignored). Note that `meta` JSON key order and
/// float formatting follow `serde_json` (`BTreeMap`) rather than JS `JSON.stringify` insertion
/// order, so re-encoding a decoded JS replay is semantically equal but not guaranteed
/// byte-identical when `meta` keys are unsorted or contain floats.
///
/// # Errors
/// Returns [`Ibr2Error::InvalidHeaderFlags`], [`Ibr2Error::InvalidStartLevel`],
/// [`Ibr2Error::InvalidTickHz`], [`Ibr2Error::TotalTicksOutOfBounds`],
/// [`Ibr2Error::LengthMismatch`] (if any stream is shorter than `total_ticks`),
/// [`Ibr2Error::InvalidMetaJson`], or [`Ibr2Error::MetaTooLarge`].
pub fn encode_replay_binary(rec: &DecodedReplay) -> Result<Vec<u8>, Ibr2Error> {
    let n = rec.total_ticks as usize;
    if (rec.header_flags & !IBR2_HEADER_FLAG_MASK) != 0 {
        return Err(Ibr2Error::InvalidHeaderFlags {
            got: rec.header_flags,
        });
    }
    if !(MIN_START_LEVEL..=MAX_START_LEVEL).contains(&rec.start_level) {
        return Err(Ibr2Error::InvalidStartLevel {
            got: rec.start_level,
        });
    }
    if rec.tick_hz != IBR2_TICK_HZ {
        return Err(Ibr2Error::InvalidTickHz { got: rec.tick_hz });
    }
    if rec.total_ticks > IBR2_MAX_TICKS {
        return Err(Ibr2Error::TotalTicksOutOfBounds {
            got: rec.total_ticks,
        });
    }
    if rec.sx.len() < n
        || rec.sy.len() < n
        || rec.boost.len() < n
        || rec.brake.len() < n
        || rec.flags.len() < n
    {
        return Err(Ibr2Error::LengthMismatch {
            got: rec.sx.len(),
            expected: n,
        });
    }
    let meta_bytes = if rec.meta.is_empty() {
        Vec::new()
    } else {
        serde_json::to_vec(&rec.meta).map_err(|e| Ibr2Error::InvalidMetaJson(e.to_string()))?
    };
    if meta_bytes.len() > IBR2_MAX_META_BYTES {
        return Err(Ibr2Error::MetaTooLarge {
            got: meta_bytes.len() as u32,
        });
    }

    let total_bytes = IBR2_HEADER_BYTES + meta_bytes.len() + n * IBR2_BYTES_PER_TICK;
    let mut out = vec![0u8; total_bytes];
    out[IBR2_HEADER_BYTES..IBR2_HEADER_BYTES + meta_bytes.len()].copy_from_slice(&meta_bytes);

    let mut off = IBR2_HEADER_BYTES + meta_bytes.len();
    write_16_planes_delta(&mut out, off, &rec.sx[..n]);
    off += 2 * n;
    write_16_planes_delta(&mut out, off, &rec.sy[..n]);
    off += 2 * n;
    out[off..off + n].copy_from_slice(&rec.boost[..n]);
    off += n;
    out[off..off + n].copy_from_slice(&rec.brake[..n]);
    off += n;
    write_16_planes_raw(&mut out, off, &rec.flags[..n]);

    let crc = compute_crc32(&out[IBR2_HEADER_BYTES..]);
    out[0..HDR_OFF_VERSION].copy_from_slice(&IBR2_MAGIC.to_le_bytes());
    out[HDR_OFF_VERSION] = IBR2_VERSION;
    out[HDR_OFF_FLAGS] = rec.header_flags;
    out[HDR_OFF_START_LEVEL] = rec.start_level;
    out[HDR_OFF_TICK_HZ] = rec.tick_hz;
    out[HDR_OFF_SEED..HDR_OFF_TOTAL_TICKS].copy_from_slice(&rec.seed.to_le_bytes());
    out[HDR_OFF_TOTAL_TICKS..HDR_OFF_BUILD_HASH].copy_from_slice(&rec.total_ticks.to_le_bytes());
    out[HDR_OFF_BUILD_HASH..HDR_OFF_META_LEN].copy_from_slice(&rec.build_hash.to_le_bytes());
    out[HDR_OFF_META_LEN..HDR_OFF_CRC32].copy_from_slice(&(meta_bytes.len() as u32).to_le_bytes());
    out[HDR_OFF_CRC32..HDR_OFF_RESERVED].copy_from_slice(&crc.to_le_bytes());
    out[HDR_OFF_RESERVED..IBR2_HEADER_BYTES].copy_from_slice(&0u32.to_le_bytes());
    Ok(out)
}

fn write_16_planes_delta(out: &mut [u8], offset: usize, vals: &[i16]) {
    let n = vals.len();
    let mut prev = 0u16;
    for (i, &v) in vals.iter().enumerate() {
        let cur = v as u16;
        let delta = cur.wrapping_sub(prev);
        let [hi, lo] = delta.to_be_bytes();
        out[offset + i] = hi;
        out[offset + n + i] = lo;
        prev = cur;
    }
}

fn write_16_planes_raw(out: &mut [u8], offset: usize, vals: &[u16]) {
    let n = vals.len();
    for (i, &v) in vals.iter().enumerate() {
        let [hi, lo] = v.to_be_bytes();
        out[offset + i] = hi;
        out[offset + n + i] = lo;
    }
}
