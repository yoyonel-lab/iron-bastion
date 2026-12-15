use std::fmt;

#[derive(Debug)]
pub enum Ibr2Error {
    Io {
        path: String,
        source: std::io::Error,
    },
    PayloadTooLarge {
        limit: usize,
    },
    TruncatedHeader {
        got: usize,
    },
    InvalidMagic {
        got: u32,
    },
    UnsupportedVersion {
        got: u8,
    },
    InvalidHeaderFlags {
        got: u8,
    },
    InvalidReserved {
        got: u32,
    },
    InvalidStartLevel {
        got: u8,
    },
    InvalidTickHz {
        got: u8,
    },
    MetaTooLarge {
        got: u32,
    },
    TotalTicksOutOfBounds {
        got: u32,
    },
    LengthMismatch {
        got: usize,
        expected: usize,
    },
    Crc32Mismatch {
        got: u32,
        expected: u32,
    },
    GzipDecompress(String),
    InvalidMetaUtf8(String),
    InvalidMetaJson(String),
    MetaNotObject,
    MetaDepthExceeded,
    MetaContainerTooLarge {
        kind: &'static str,
        len: usize,
    },
    InvalidCheckpoint {
        sector: String,
        reason: String,
    },
    NonMonotonicCheckpoint {
        sector: u8,
        tick: u32,
        prev_tick: u32,
    },
    CheckpointTickOutOfBounds {
        sector: u8,
        tick: u32,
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
