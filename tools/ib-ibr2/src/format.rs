use std::io::Read;

use flate2::read::GzDecoder;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::error::Ibr2Error;

pub const IBR2_MAGIC: u32 = 0x3252_4249;
pub const IBR2_VERSION: u8 = 2;
pub const IBR2_TICK_HZ: u8 = 60;
pub const IBR2_HEADER_BYTES: usize = 32;
pub const IBR2_BYTES_PER_TICK: usize = 8;
pub const IBR2_MAX_META_BYTES: usize = 16_384;
pub const IBR2_MAX_TICKS: u32 = 60 * 60 * 60 * 2;
pub const IBR2_MAX_DECOMPRESSED_BYTES: usize = 16 * 1024 * 1024;
pub const IBR2_MAX_IMPORT_BYTES: usize = 4 * 1024 * 1024;
pub const IBR2_MAX_META_DEPTH: usize = 6;
pub const IBR2_MAX_META_KEYS: usize = 64;
pub const AXIS_SCALE: f64 = 32_767.0;
pub const UNIT_SCALE: f64 = 255.0;

pub const IBR2_HEADER_FLAG_MOBILE_DEBRIS: u8 = 1 << 0;
pub const IBR2_HEADER_FLAG_JUMP_TO_BOSS: u8 = 1 << 1;
pub const IBR2_HEADER_FLAG_FIXED_VISUAL_STEP: u8 = 1 << 2;
pub const IBR2_HEADER_FLAG_MASK: u8 = 0x7;

pub mod live_flag {
    pub const FIRE: u16 = 1 << 0;
    pub const LOCK: u16 = 1 << 1;
    pub const ROLL_L: u16 = 1 << 2;
    pub const ROLL_R: u16 = 1 << 3;
    pub const BOMB: u16 = 1 << 4;
    pub const AUTO_FIRE: u16 = 1 << 5;
    pub const SKIP_TRANSITION: u16 = 1 << 6;
    pub const BANK_L: u16 = 1 << 7;
    pub const BANK_R: u16 = 1 << 8;
    pub const RETRY_SECTOR: u16 = 1 << 9;
    pub const BOSS_DEBUG_JUMP: u16 = 1 << 10;
    pub const CANCEL_INPUTS: u16 = 1 << 11;
}
pub const LIVE_FLAG_MASK: u16 = 0x0fff;

const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if (c & 1) != 0 {
                0xedb8_8320 ^ (c >> 1)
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

/// FNV-1a 32-bit hash matching `hashBuildTag` in `src/core/replayFormat.js`.
#[must_use]
pub fn hash_build_tag(tag: &str) -> u32 {
    if tag.is_empty() {
        return 0;
    }
    let mut h = 0x811c_9dc5u32;
    for ch in tag.encode_utf16() {
        h = (h ^ u32::from(ch & 0xff)).wrapping_mul(0x0100_0193);
    }
    h
}

#[must_use]
pub fn dequantize_axis(q: i16) -> f64 {
    let clamped = i32::from(q).clamp(-32_767, 32_767);
    let val = f64::from(clamped) / AXIS_SCALE;
    if val == 0.0 { 0.0 } else { val }
}

#[must_use]
pub fn dequantize_unit(q: u8) -> f64 {
    f64::from(q) / UNIT_SCALE
}

#[must_use]
pub fn is_gzip_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b
}

/// Bounded RFC 1952 gzip decompression with strict anti-zip-bomb ceiling.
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

#[derive(Debug, Clone)]
pub struct DecodedReplay {
    pub version: u8,
    pub header_flags: u8,
    pub seed: u32,
    pub start_level: u8,
    pub tick_hz: u8,
    pub total_ticks: u32,
    pub build_hash: u32,
    pub meta_len: usize,
    pub crc32: u32,
    pub debris_budget_mode: &'static str,
    pub jump_to_boss: bool,
    pub fixed_visual_step: bool,
    pub meta: Map<String, Value>,
    pub sx: Vec<i16>,
    pub sy: Vec<i16>,
    pub boost: Vec<u8>,
    pub brake: Vec<u8>,
    pub flags: Vec<u16>,
}

#[derive(Debug, Clone)]
pub struct UnpackedReplay {
    pub raw: Vec<u8>,
    pub decoded: DecodedReplay,
    pub packed_bytes: usize,
    pub was_gzip: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleFlagCounts {
    pub skip_ticks: u32,
    pub debug_jump_ticks: u32,
    pub retry_ticks: u32,
}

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

/// Decodes and strictly validates raw (uncompressed) `IBR2` bytes without panicking on any input.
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
    let version = bytes[4];
    if version != IBR2_VERSION {
        return Err(Ibr2Error::UnsupportedVersion { got: version });
    }
    let header_flags = bytes[5];
    if (header_flags & !IBR2_HEADER_FLAG_MASK) != 0 {
        return Err(Ibr2Error::InvalidHeaderFlags { got: header_flags });
    }
    let start_level = bytes[6];
    if !(1..=3).contains(&start_level) {
        return Err(Ibr2Error::InvalidStartLevel { got: start_level });
    }
    let tick_hz = bytes[7];
    if tick_hz != IBR2_TICK_HZ {
        return Err(Ibr2Error::InvalidTickHz { got: tick_hz });
    }

    let seed = read_u32_le(bytes, 8)?;
    let total_ticks = read_u32_le(bytes, 12)?;
    let build_hash = read_u32_le(bytes, 16)?;
    let meta_len_u32 = read_u32_le(bytes, 20)?;
    let expected_crc = read_u32_le(bytes, 24)?;
    let reserved = read_u32_le(bytes, 28)?;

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

/// Auto-detects gzip vs raw IBR2, decompresses with 16 MiB cap, and decodes.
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

/// Encodes a `DecodedReplay` into valid raw `IBR2` bytes using strict header invariants.
///
/// Note: `meta` JSON key order and float formatting follow `serde_json` (`BTreeMap`) rather than
/// JS `JSON.stringify` insertion order, so re-encoding a decoded JS replay is semantically equal
/// but not guaranteed byte-identical when `meta` keys are unsorted or contain floats.
pub fn encode_replay_binary(rec: &DecodedReplay) -> Result<Vec<u8>, Ibr2Error> {
    let n = rec.total_ticks as usize;
    if (rec.header_flags & !IBR2_HEADER_FLAG_MASK) != 0 {
        return Err(Ibr2Error::InvalidHeaderFlags {
            got: rec.header_flags,
        });
    }
    if !(1..=3).contains(&rec.start_level) {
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
    out[0..4].copy_from_slice(&IBR2_MAGIC.to_le_bytes());
    out[4] = IBR2_VERSION;
    out[5] = rec.header_flags;
    out[6] = rec.start_level;
    out[7] = rec.tick_hz;
    out[8..12].copy_from_slice(&rec.seed.to_le_bytes());
    out[12..16].copy_from_slice(&rec.total_ticks.to_le_bytes());
    out[16..20].copy_from_slice(&rec.build_hash.to_le_bytes());
    out[20..24].copy_from_slice(&(meta_bytes.len() as u32).to_le_bytes());
    out[24..28].copy_from_slice(&crc.to_le_bytes());
    out[28..32].copy_from_slice(&0u32.to_le_bytes());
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
