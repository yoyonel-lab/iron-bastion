//! Parallel BVH-raytraced ambient occlusion (AO) atlas baker and lossless WebP encoder.
//!
//! Reads binary `IBAO` v1 batch payloads, builds SAH triangle BVHs per entity member,
//! samples cosine-weighted hemisphere AO with Interleaved Gradient Noise (IGN) rotation,
//! bakes octahedral `i16` vertex bent normals, and writes `L8` `.raw` or lossless `.webp`
//! atlases atomically.

#![forbid(unsafe_code)]

/// Parallel AO raytracing, chart rasterization, denoising, dilation, and WebP encoding.
pub mod baker;
/// SAH-partitioned triangle BVH and Möller-Trumbore ray intersection.
pub mod bvh;
/// Error types returned during `IBAO` decoding, WebP encoding, and batch execution.
pub mod error;
/// Binary `IBAO` v1 wire protocol parser, job structures, and safety bounds.
pub mod protocol;

pub use baker::{
    AtlasBakeReport, BakeReport, MemberBakeReport, bake_atlas_bytes, build_cosine_hemisphere_dirs,
    encode_grayscale_webp_lossless, encode_octahedral_i16, flip_vertical_l8, run_bake_batch,
};
pub use bvh::TriangleBvh;
pub use error::BakerError;
pub use protocol::{
    AoModelDefaults, AtlasJob, BakeBatch, ChartJob, ChartTri, GroundPlane, IBAO_FLAG_RAW_ONLY,
    IBAO_MAGIC, IBAO_VERSION, InputTri, MemberJob, OccluderTri, decode_bake_batch,
};
