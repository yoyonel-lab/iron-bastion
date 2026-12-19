#![forbid(unsafe_code)]

pub mod baker;
pub mod bvh;
pub mod error;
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
