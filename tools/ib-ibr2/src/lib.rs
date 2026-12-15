#![forbid(unsafe_code)]

pub mod analysis;
pub mod checkpoint;
pub mod error;
pub mod format;

pub use analysis::{
    CheckpointError, ReplayAnalysis, analyze_replay, format_domain_summary, format_short_summary,
    inspect_replay,
};
pub use checkpoint::{
    SECTOR_CHECKPOINT_B64_LEN, SECTOR_CHECKPOINT_BYTES, SECTOR_CHECKPOINT_MAGIC, SectorCheckpoint,
    base64_to_checkpoint_bytes, decode_sector_checkpoint,
};
pub use error::Ibr2Error;
pub use format::{
    DecodedReplay, IBR2_BYTES_PER_TICK, IBR2_HEADER_BYTES, IBR2_HEADER_FLAG_MASK, IBR2_MAGIC,
    IBR2_MAX_DECOMPRESSED_BYTES, IBR2_MAX_IMPORT_BYTES, IBR2_MAX_META_BYTES, IBR2_MAX_META_DEPTH,
    IBR2_MAX_META_KEYS, IBR2_MAX_TICKS, IBR2_TICK_HZ, IBR2_VERSION, LIVE_FLAG_MASK,
    LifecycleFlagCounts, UnpackedReplay, compute_crc32, decode_replay_binary, dequantize_axis,
    dequantize_unit, encode_replay_binary, gunzip_bytes, hash_build_tag, is_gzip_bytes,
    scan_lifecycle_flags, unpack_ibr2_bytes,
};
