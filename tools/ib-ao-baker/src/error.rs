use std::fmt;

#[derive(Debug)]
pub enum BakerError {
    Io {
        path: String,
        source: std::io::Error,
    },
    Truncated {
        context: &'static str,
        need: usize,
        remaining: usize,
    },
    InvalidMagic {
        got: [u8; 4],
    },
    UnsupportedVersion {
        got: u32,
    },
    InvalidUtf8 {
        context: &'static str,
    },
    OutOfBounds {
        field: &'static str,
        value: usize,
        limit: usize,
    },
    InvalidValue {
        field: &'static str,
        reason: &'static str,
    },
    TrailingBytes {
        remaining: usize,
    },
    WebpEncode(String),
    ThreadPool(String),
    Json(String),
}

impl fmt::Display for BakerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io { path, source } => write!(f, "I/O error ({path}): {source}"),
            Self::Truncated {
                context,
                need,
                remaining,
            } => write!(
                f,
                "IBAO truncated while reading {context}: need {need} bytes, remaining {remaining}"
            ),
            Self::InvalidMagic { got } => {
                write!(
                    f,
                    "Invalid IBAO magic: [{:#04x}, {:#04x}, {:#04x}, {:#04x}] (expected IBAO)",
                    got[0], got[1], got[2], got[3]
                )
            }
            Self::UnsupportedVersion { got } => {
                write!(f, "Unsupported IBAO protocol version: {got}")
            }
            Self::InvalidUtf8 { context } => {
                write!(f, "Invalid UTF-8 in {context}")
            }
            Self::OutOfBounds {
                field,
                value,
                limit,
            } => write!(f, "IBAO field '{field}' out of bounds: {value} > {limit}"),
            Self::InvalidValue { field, reason } => {
                write!(f, "Invalid IBAO field '{field}': {reason}")
            }
            Self::TrailingBytes { remaining } => {
                write!(f, "Unexpected {remaining} trailing bytes in IBAO payload")
            }
            Self::WebpEncode(msg) => write!(f, "WebP encode error: {msg}"),
            Self::ThreadPool(msg) => write!(f, "Rayon thread pool error: {msg}"),
            Self::Json(msg) => write!(f, "JSON serialization error: {msg}"),
        }
    }
}

impl std::error::Error for BakerError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}
