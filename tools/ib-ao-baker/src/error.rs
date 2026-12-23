//! Error definitions for `IBAO` protocol decoding, baking, and atlas I/O.

use std::fmt;

/// Errors raised while decoding `IBAO` batches, baking atlases, or writing outputs.
#[derive(Debug)]
pub enum BakerError {
    /// Filesystem or standard-input I/O failure.
    Io {
        /// File path or `"<stdin>"` associated with the failed operation.
        path: String,
        /// Underlying OS I/O error.
        source: std::io::Error,
    },
    /// Binary `IBAO` payload ended before reading the expected field.
    Truncated {
        /// Protocol field or section being decoded when EOF occurred.
        context: &'static str,
        /// Number of bytes required by the field.
        need: usize,
        /// Number of unread bytes left in the payload.
        remaining: usize,
    },
    /// Four-byte file signature did not match `IBAO`.
    InvalidMagic {
        /// Actual 4-byte magic sequence encountered at offset 0.
        got: [u8; 4],
    },
    /// Protocol version number is not supported by this baker.
    UnsupportedVersion {
        /// Unsupported `IBAO` version header value.
        got: u32,
    },
    /// Length-prefixed identifier contained non-UTF-8 bytes.
    InvalidUtf8 {
        /// Identifier field name where UTF-8 validation failed.
        context: &'static str,
    },
    /// Numeric field or item count exceeded the protocol safety limit.
    OutOfBounds {
        /// Name of the out-of-range protocol field.
        field: &'static str,
        /// Actual parsed value.
        value: usize,
        /// Inclusive upper bound enforced by the protocol.
        limit: usize,
    },
    /// Field failed domain validation (non-finite float, invalid flag, path traversal, or overflow).
    InvalidValue {
        /// Name of the invalid field.
        field: &'static str,
        /// Human-readable validation failure reason.
        reason: &'static str,
    },
    /// Payload contained unconsumed bytes after the final atlas record.
    TrailingBytes {
        /// Number of unconsumed trailing bytes.
        remaining: usize,
    },
    /// Lossless WebP encoder rejected the image buffer or parameters.
    WebpEncode(String),
    /// Rayon custom thread pool construction failed.
    ThreadPool(String),
    /// JSON serialization of the bake report failed.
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
