//! Error definitions for `IBR2` container unpacking, binary decoding, and checkpoint validation.

use std::fmt;

/// Errors returned during `IBR2` decompression, binary parsing, encoding, and checkpoint checks.
#[derive(Debug)]
pub enum Ibr2Error {
    /// Filesystem read failure.
    Io {
        /// File path associated with the failed read.
        path: String,
        /// Underlying OS I/O error.
        source: std::io::Error,
    },
    /// Compressed or decompressed payload exceeded the configured byte ceiling.
    PayloadTooLarge {
        /// Inclusive byte limit that was exceeded.
        limit: usize,
    },
    /// Input buffer was shorter than the mandatory 32-byte `IBR2` header.
    TruncatedHeader {
        /// Actual number of bytes present.
        got: usize,
    },
    /// Four-byte little-endian magic header did not match `IBR2` (`0x3252_4249`).
    InvalidMagic {
        /// Actual little-endian `u32` read at offset 0.
        got: u32,
    },
    /// Replay format version byte is not supported (`expected 2`).
    UnsupportedVersion {
        /// Actual version byte at offset 4.
        got: u8,
    },
    /// Header flags byte contained unknown bits outside `IBR2_HEADER_FLAG_MASK`.
    InvalidHeaderFlags {
        /// Actual header flags byte at offset 5.
        got: u8,
    },
    /// Header reserved `u32` field (bytes `28..32`) was nonzero.
    InvalidReserved {
        /// Nonzero reserved field value.
        got: u32,
    },
    /// Starting sector level was outside `1..=3`.
    InvalidStartLevel {
        /// Out-of-range start level byte at offset 6.
        got: u8,
    },
    /// Simulation tick rate differed from `IBR2_TICK_HZ` (`60` Hz).
    InvalidTickHz {
        /// Actual tick rate byte at offset 7.
        got: u8,
    },
    /// JSON metadata byte length exceeded `IBR2_MAX_META_BYTES` (`16_384`).
    MetaTooLarge {
        /// Declared metadata byte length.
        got: u32,
    },
    /// Total tick count exceeded `IBR2_MAX_TICKS` or overflowed byte-length calculation.
    TotalTicksOutOfBounds {
        /// Declared tick count.
        got: u32,
    },
    /// Actual byte length (or encoded stream length) did not match expected layout size.
    LengthMismatch {
        /// Actual byte or sample length.
        got: usize,
        /// Expected byte or sample length.
        expected: usize,
    },
    /// IEEE-802.3 CRC32 over `[header_end..]` did not match the header checksum.
    Crc32Mismatch {
        /// Computed CRC32 checksum.
        got: u32,
        /// Stored CRC32 checksum in header bytes `24..28`.
        expected: u32,
    },
    /// RFC 1952 gzip decompression failed.
    GzipDecompress(String),
    /// Metadata slice was not valid UTF-8.
    InvalidMetaUtf8(String),
    /// Metadata JSON parsing or serialization failed.
    InvalidMetaJson(String),
    /// Top-level metadata JSON value was not a JSON object.
    MetaNotObject,
    /// Metadata JSON nesting exceeded `IBR2_MAX_META_DEPTH`.
    MetaDepthExceeded,
    /// A JSON array or object inside metadata exceeded `IBR2_MAX_META_KEYS` items.
    MetaContainerTooLarge {
        /// Container kind (`"array"` or `"object"`).
        kind: &'static str,
        /// Number of items or keys present.
        len: usize,
    },
    /// Embedded 192-byte sector checkpoint failed base64, magic, or range validation.
    InvalidCheckpoint {
        /// Sector key string from `meta.sectorCheckpoints`.
        sector: String,
        /// Validation failure description.
        reason: String,
    },
    /// Sector checkpoint tick regressed below the preceding sector checkpoint tick.
    NonMonotonicCheckpoint {
        /// Sector number whose checkpoint tick regressed.
        sector: u8,
        /// Tick recorded in this sector checkpoint.
        tick: u32,
        /// Tick recorded in the previous sector checkpoint.
        prev_tick: u32,
    },
    /// Sector checkpoint tick exceeded `total_ticks` of the enclosing replay.
    CheckpointTickOutOfBounds {
        /// Sector number of the out-of-range checkpoint.
        sector: u8,
        /// Tick recorded in the checkpoint.
        tick: u32,
        /// Total ticks declared in the replay header.
        total_ticks: u32,
    },
}

impl fmt::Display for Ibr2Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io { path, source } => write!(f, "I/O error ({path}): {source}"),
            Self::PayloadTooLarge { limit } => {
                write!(f, "IBR2 payload exceeds safety limit ({limit} bytes)")
            }
            Self::TruncatedHeader { got } => {
                write!(
                    f,
                    "IBR2 payload truncated (header: got {got} bytes, need 32)"
                )
            }
            Self::InvalidMagic { got } => write!(f, "Invalid IBR2 magic: 0x{got:08x}"),
            Self::UnsupportedVersion { got } => write!(f, "Unsupported IBR2 version: {got}"),
            Self::InvalidHeaderFlags { got } => write!(f, "Invalid IBR2 headerFlags: 0x{got:x}"),
            Self::InvalidReserved { got } => write!(f, "Invalid IBR2 reserved field: {got}"),
            Self::InvalidStartLevel { got } => write!(f, "Invalid IBR2 startLevel: {got}"),
            Self::InvalidTickHz { got } => write!(f, "Invalid IBR2 tickHz: {got}"),
            Self::MetaTooLarge { got } => write!(f, "IBR2 metadata too large: {got}"),
            Self::TotalTicksOutOfBounds { got } => {
                write!(f, "IBR2 totalTicks out of bounds: {got}")
            }
            Self::LengthMismatch { got, expected } => {
                write!(f, "IBR2 length mismatch: got {got}, expected {expected}")
            }
            Self::Crc32Mismatch { got, expected } => {
                write!(
                    f,
                    "IBR2 CRC32 mismatch: got 0x{got:08x}, expected 0x{expected:08x}"
                )
            }
            Self::GzipDecompress(msg) => write!(f, "IBR2 gzip decompression failed: {msg}"),
            Self::InvalidMetaUtf8(msg) => write!(f, "Invalid IBR2 metadata UTF-8: {msg}"),
            Self::InvalidMetaJson(msg) => write!(f, "Invalid IBR2 metadata JSON: {msg}"),
            Self::MetaNotObject => write!(f, "Invalid IBR2 metadata: expected JSON object"),
            Self::MetaDepthExceeded => write!(f, "IBR2 metadata nesting depth exceeded"),
            Self::MetaContainerTooLarge { kind, len } => {
                write!(f, "IBR2 metadata {kind} too large ({len} items)")
            }
            Self::InvalidCheckpoint { sector, reason } => {
                write!(f, "Invalid sector checkpoint S{sector}: {reason}")
            }
            Self::NonMonotonicCheckpoint {
                sector,
                tick,
                prev_tick,
            } => write!(
                f,
                "Non-monotonic sector checkpoint S{sector}: tick {tick} < previous {prev_tick}"
            ),
            Self::CheckpointTickOutOfBounds {
                sector,
                tick,
                total_ticks,
            } => write!(
                f,
                "Sector checkpoint S{sector} tick {tick} exceeds totalTicks {total_ticks}"
            ),
        }
    }
}

impl std::error::Error for Ibr2Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}
