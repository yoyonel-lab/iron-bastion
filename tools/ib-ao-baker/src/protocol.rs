//! Binary `IBAO` v1 wire protocol parser and validation limits.
//!
//! All integer and floating-point fields are little-endian. Strings are `u16` byte-length
//! prefixed UTF-8 identifiers rejected if empty, longer than [`MAX_ID_LEN`](crate::protocol::MAX_ID_LEN),
//! or containing path traversal tokens (`/`, `\`, `..`).
//!
//! ## Wire Layout
//! 1. Header (`16` bytes): `magic` (`"IBAO"`), `version` (`1`), `atlas_count` (`u32`), `flags` (`u32`).
//! 2. [`AoModelDefaults`] (`32` bytes): 6 `f32` model parameters, `dilate_passes` (`u32`), reserved (`u32`).
//! 3. `atlas_count` × [`AtlasJob`] records, each containing `id`, `size`, and `member_count` × [`MemberJob`].

use crate::error::BakerError;

/// Four-byte `IBAO` binary batch signature.
pub const IBAO_MAGIC: [u8; 4] = *b"IBAO";
/// Supported `IBAO` wire protocol version (`1`).
pub const IBAO_VERSION: u32 = 1;
/// Header flag requesting raw `L8` `.raw` atlas output instead of lossless `.webp`.
pub const IBAO_FLAG_RAW_ONLY: u32 = 1;

/// Maximum number of atlases allowed in a single `IBAO` batch.
pub const MAX_ATLASES: usize = 512;
/// Maximum number of entity members packed into one atlas.
pub const MAX_MEMBERS_PER_ATLAS: usize = 256;
/// Maximum square atlas resolution in texels (`4096 × 4096`).
pub const MAX_ATLAS_SIZE: usize = 4096;
/// Maximum hemisphere ray count per texel or vertex.
pub const MAX_RAYS: usize = 4096;
/// Maximum number of independent BVH buckets inside one member.
pub const MAX_BVHS_PER_MEMBER: usize = 256;
/// Maximum number of mesh triangles or extra occluders per member.
pub const MAX_TRIS_PER_MEMBER: usize = 2_000_000;
/// Maximum number of UV charts per member.
pub const MAX_CHARTS_PER_MEMBER: usize = 500_000;
/// Maximum number of 3×3 gutter dilation passes per baked member.
pub const MAX_DILATE_PASSES: usize = 64;
/// Maximum byte length for UTF-8 atlas or entity identifiers.
pub const MAX_ID_LEN: usize = 256;

/// Preallocation cap for triangle and occluder vectors before bounds/EOF validation.
const PREALLOC_TRI_CAP: usize = 65_536;
/// Preallocation cap for chart vectors before bounds/EOF validation.
const PREALLOC_CHART_CAP: usize = 16_384;
/// Preallocation cap for per-chart triangle vectors before bounds/EOF validation.
const PREALLOC_CHART_TRI_CAP: usize = 4096;

/// Global ambient occlusion shading and post-process defaults shared across a batch.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AoModelDefaults {
    /// World-space distance threshold separating tight contact occlusion from broad occlusion (`> 0`).
    pub contact_dist: f32,
    /// Exponential attenuation weight applied to normalized broad occlusion sum.
    pub broad_weight: f32,
    /// Exponential attenuation weight applied to normalized close-contact occlusion sum.
    pub contact_weight: f32,
    /// Surface-normal origin offset along face normal to avoid self-shadowing acne.
    pub ray_bias: f32,
    /// Minimum sky-hemisphere factor when surface normal points straight down (`[0, 1]`).
    pub hemi_floor: f32,
    /// Lower clamp on the final baked AO factor (`[0, 1]`).
    pub min_ao: f32,
    /// Number of 8-neighbor gutter dilation passes applied after chart denoising (`<= MAX_DILATE_PASSES`).
    pub dilate_passes: u32,
}

/// Analytical infinite horizontal ground-plane occluder below an entity.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GroundPlane {
    /// World-space Y elevation of the ground plane.
    pub y: f32,
    /// Occlusion multiplier applied when a downward ray hits the ground within `max_dist`.
    pub strength: f32,
}

/// Bakeable mesh triangle with vertex positions, interpolated vertex normals, and face normal.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InputTri {
    /// Zero-based BVH bucket index within the owning [`MemberJob`] (`< bvh_count`).
    pub bvh_id: u32,
    /// Triangle vertex positions `[v0, v1, v2]` in bake space.
    pub p: [[f32; 3]; 3],
    /// Triangle vertex normals `[n0, n1, n2]` used to construct the tangent frame.
    pub n: [[f32; 3]; 3],
    /// Geometric face normal used to apply `ray_bias` along the surface.
    pub fn_norm: [f32; 3],
}

/// Non-baked blocker triangle included in a BVH bucket solely to cast occlusion.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OccluderTri {
    /// Zero-based BVH bucket index within the owning [`MemberJob`] (`< bvh_count`).
    pub bvh_id: u32,
    /// Occluder vertex positions `[v0, v1, v2]` in bake space.
    pub p: [[f32; 3]; 3],
    /// Geometric face normal of the occluder triangle.
    pub fn_norm: [f32; 3],
}

/// Single UV-chart triangle mapped into texel coordinates of a [`MemberJob`] sub-rect.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ChartTri {
    /// Index into the parent [`MemberJob::tris`] array (`< tris.len()`).
    pub tri_idx: u32,
    /// X coordinates of the three vertices in member texel space (`[0, pack_size]`).
    pub px: [f32; 3],
    /// Y coordinates of the three vertices in member texel space (`[0, pack_size]`).
    pub py: [f32; 3],
}

/// Contiguous UV chart island whose texels are denoised together without bleeding across seams.
#[derive(Debug, Clone, PartialEq)]
pub struct ChartJob {
    /// Nonzero chart identifier written into the per-texel chart mask (`!= 0`).
    pub chart_id: u16,
    /// Triangles belonging to this UV chart island.
    pub tris: Vec<ChartTri>,
}

/// Single entity bake task placed at `(dst_x0, dst_y0)` inside a parent [`AtlasJob`].
#[derive(Debug, Clone, PartialEq)]
pub struct MemberJob {
    /// Entity identifier returned verbatim in [`crate::MemberBakeReport::id`].
    pub entity_id: String,
    /// Square tile width and height in texels allocated inside the atlas (`> 0`, `<= atlas.size`).
    pub pack_size: u32,
    /// Left pixel offset of this member's tile inside the parent atlas.
    pub dst_x0: u32,
    /// Top pixel offset of this member's tile inside the parent atlas.
    pub dst_y0: u32,
    /// Number of cosine-weighted hemisphere rays traced per active texel and vertex (`1..=MAX_RAYS`).
    pub n_rays: u32,
    /// Maximum ray distance in bake units (`> 0`).
    pub max_dist: f32,
    /// Optional analytical ground plane evaluated when BVH rays miss geometry.
    pub ground_plane: Option<GroundPlane>,
    /// Number of isolated BVH acceleration buckets built for this member (`1..=MAX_BVHS_PER_MEMBER`).
    pub bvh_count: u32,
    /// Bakeable mesh triangles (also inserted into their respective `bvh_id` BVH).
    pub tris: Vec<InputTri>,
    /// Additional occlusion-only triangles that are not rasterized into texels.
    pub extra_occluders: Vec<OccluderTri>,
    /// UV chart islands driving texel rasterization and chart-isolated denoising.
    pub charts: Vec<ChartJob>,
}

/// Output square AO atlas composed of one or more non-overlapping [`MemberJob`] tiles.
#[derive(Debug, Clone, PartialEq)]
pub struct AtlasJob {
    /// Atlas filename stem (`{id}_ao.webp` or `{id}_ao.raw`).
    pub id: String,
    /// Square atlas dimensions in texels (`1..=MAX_ATLAS_SIZE`).
    pub size: u32,
    /// Member entity jobs composited into this atlas.
    pub members: Vec<MemberJob>,
}

/// Top-level decoded `IBAO` batch payload passed to [`crate::run_bake_batch`].
#[derive(Debug, Clone, PartialEq)]
pub struct BakeBatch {
    /// Whether `IBAO_FLAG_RAW_ONLY` was set in the header (`true` writes `.raw` instead of `.webp`).
    pub raw_only: bool,
    /// Shared AO attenuation and post-process configuration.
    pub defaults: AoModelDefaults,
    /// Atlases to bake in this batch.
    pub atlases: Vec<AtlasJob>,
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }

    fn take(&mut self, n: usize, context: &'static str) -> Result<&'a [u8], BakerError> {
        let rem = self.remaining();
        if rem < n {
            return Err(BakerError::Truncated {
                context,
                need: n,
                remaining: rem,
            });
        }
        let end = self.pos + n;
        let slice = self.data.get(self.pos..end).ok_or(BakerError::Truncated {
            context,
            need: n,
            remaining: rem,
        })?;
        self.pos = end;
        Ok(slice)
    }

    fn read_u8(&mut self, context: &'static str) -> Result<u8, BakerError> {
        let s = self.take(1, context)?;
        s.first().copied().ok_or(BakerError::Truncated {
            context,
            need: 1,
            remaining: 0,
        })
    }

    fn read_u16(&mut self, context: &'static str) -> Result<u16, BakerError> {
        let s = self.take(2, context)?;
        let arr: [u8; 2] = s.try_into().map_err(|_| BakerError::Truncated {
            context,
            need: 2,
            remaining: s.len(),
        })?;
        Ok(u16::from_le_bytes(arr))
    }

    fn read_u32(&mut self, context: &'static str) -> Result<u32, BakerError> {
        let s = self.take(4, context)?;
        let arr: [u8; 4] = s.try_into().map_err(|_| BakerError::Truncated {
            context,
            need: 4,
            remaining: s.len(),
        })?;
        Ok(u32::from_le_bytes(arr))
    }

    fn read_f32(&mut self, field: &'static str) -> Result<f32, BakerError> {
        let s = self.take(4, field)?;
        let arr: [u8; 4] = s.try_into().map_err(|_| BakerError::Truncated {
            context: field,
            need: 4,
            remaining: s.len(),
        })?;
        let val = f32::from_le_bytes(arr);
        if !val.is_finite() {
            return Err(BakerError::InvalidValue {
                field,
                reason: "expected finite f32",
            });
        }
        Ok(val)
    }

    fn read_vec3(&mut self, field: &'static str) -> Result<[f32; 3], BakerError> {
        Ok([
            self.read_f32(field)?,
            self.read_f32(field)?,
            self.read_f32(field)?,
        ])
    }

    fn read_id(&mut self, context: &'static str) -> Result<String, BakerError> {
        let len = usize::from(self.read_u16(context)?);
        if len == 0 || len > MAX_ID_LEN {
            return Err(BakerError::OutOfBounds {
                field: context,
                value: len,
                limit: MAX_ID_LEN,
            });
        }
        let raw = self.take(len, context)?;
        let s = std::str::from_utf8(raw).map_err(|_| BakerError::InvalidUtf8 { context })?;
        if s.contains('/') || s.contains('\\') || s.contains("..") {
            return Err(BakerError::InvalidValue {
                field: context,
                reason: "identifier cannot contain path separators or '..'",
            });
        }
        Ok(s.to_owned())
    }
}

fn check_limit(field: &'static str, value: usize, limit: usize) -> Result<usize, BakerError> {
    if value > limit {
        return Err(BakerError::OutOfBounds {
            field,
            value,
            limit,
        });
    }
    Ok(value)
}

fn parse_defaults(r: &mut Reader<'_>) -> Result<AoModelDefaults, BakerError> {
    let contact_dist = r.read_f32("defaults.contact_dist")?;
    let broad_weight = r.read_f32("defaults.broad_weight")?;
    let contact_weight = r.read_f32("defaults.contact_weight")?;
    let ray_bias = r.read_f32("defaults.ray_bias")?;
    let hemi_floor = r.read_f32("defaults.hemi_floor")?;
    let min_ao = r.read_f32("defaults.min_ao")?;
    let dilate_passes = r.read_u32("defaults.dilate_passes")?;
    let _reserved = r.read_u32("defaults.reserved")?;

    if contact_dist <= 0.0 {
        return Err(BakerError::InvalidValue {
            field: "defaults.contact_dist",
            reason: "must be > 0",
        });
    }
    check_limit(
        "defaults.dilate_passes",
        dilate_passes as usize,
        MAX_DILATE_PASSES,
    )?;

    Ok(AoModelDefaults {
        contact_dist,
        broad_weight,
        contact_weight,
        ray_bias,
        hemi_floor,
        min_ao,
        dilate_passes,
    })
}

fn parse_member(r: &mut Reader<'_>, atlas_size: u32) -> Result<MemberJob, BakerError> {
    let entity_id = r.read_id("member.entity_id")?;
    let pack_size = r.read_u32("member.pack_size")?;
    let dst_x0 = r.read_u32("member.dst_x0")?;
    let dst_y0 = r.read_u32("member.dst_y0")?;
    let n_rays = r.read_u32("member.n_rays")?;
    let max_dist = r.read_f32("member.max_dist")?;
    let has_gp = r.read_u8("member.has_ground_plane")?;
    let gp_y = r.read_f32("member.ground_y")?;
    let gp_strength = r.read_f32("member.ground_strength")?;
    let bvh_count = r.read_u32("member.bvh_count")?;
    let tri_count = r.read_u32("member.tri_count")?;
    let extra_count = r.read_u32("member.extra_occluder_count")?;
    let chart_count = r.read_u32("member.chart_count")?;

    if pack_size == 0 || pack_size > atlas_size {
        return Err(BakerError::OutOfBounds {
            field: "member.pack_size",
            value: pack_size as usize,
            limit: atlas_size as usize,
        });
    }
    let end_x = dst_x0
        .checked_add(pack_size)
        .ok_or(BakerError::InvalidValue {
            field: "member.dst_x0",
            reason: "integer overflow",
        })?;
    let end_y = dst_y0
        .checked_add(pack_size)
        .ok_or(BakerError::InvalidValue {
            field: "member.dst_y0",
            reason: "integer overflow",
        })?;
    if end_x > atlas_size || end_y > atlas_size {
        return Err(BakerError::InvalidValue {
            field: "member.subRect",
            reason: "subRect exceeds atlas bounds",
        });
    }
    if n_rays == 0 || (n_rays as usize) > MAX_RAYS {
        return Err(BakerError::OutOfBounds {
            field: "member.n_rays",
            value: n_rays as usize,
            limit: MAX_RAYS,
        });
    }
    if max_dist <= 0.0 {
        return Err(BakerError::InvalidValue {
            field: "member.max_dist",
            reason: "must be > 0",
        });
    }
    if has_gp > 1 {
        return Err(BakerError::InvalidValue {
            field: "member.has_ground_plane",
            reason: "must be 0 or 1",
        });
    }
    if bvh_count == 0 || (bvh_count as usize) > MAX_BVHS_PER_MEMBER {
        return Err(BakerError::OutOfBounds {
            field: "member.bvh_count",
            value: bvh_count as usize,
            limit: MAX_BVHS_PER_MEMBER,
        });
    }
    let tri_n = check_limit("member.tri_count", tri_count as usize, MAX_TRIS_PER_MEMBER)?;
    let extra_n = check_limit(
        "member.extra_occluder_count",
        extra_count as usize,
        MAX_TRIS_PER_MEMBER,
    )?;
    let chart_n = check_limit(
        "member.chart_count",
        chart_count as usize,
        MAX_CHARTS_PER_MEMBER,
    )?;

    let mut tris = Vec::with_capacity(tri_n.min(PREALLOC_TRI_CAP));
    for _ in 0..tri_n {
        let bvh_id = r.read_u32("tri.bvh_id")?;
        if bvh_id >= bvh_count {
            return Err(BakerError::OutOfBounds {
                field: "tri.bvh_id",
                value: bvh_id as usize,
                limit: (bvh_count - 1) as usize,
            });
        }
        let p = [
            r.read_vec3("tri.p0")?,
            r.read_vec3("tri.p1")?,
            r.read_vec3("tri.p2")?,
        ];
        let n = [
            r.read_vec3("tri.n0")?,
            r.read_vec3("tri.n1")?,
            r.read_vec3("tri.n2")?,
        ];
        let fn_norm = r.read_vec3("tri.fn_norm")?;
        tris.push(InputTri {
            bvh_id,
            p,
            n,
            fn_norm,
        });
    }

    let mut extra_occluders = Vec::with_capacity(extra_n.min(PREALLOC_TRI_CAP));
    for _ in 0..extra_n {
        let bvh_id = r.read_u32("occluder.bvh_id")?;
        if bvh_id >= bvh_count {
            return Err(BakerError::OutOfBounds {
                field: "occluder.bvh_id",
                value: bvh_id as usize,
                limit: (bvh_count - 1) as usize,
            });
        }
        let p = [
            r.read_vec3("occluder.p0")?,
            r.read_vec3("occluder.p1")?,
            r.read_vec3("occluder.p2")?,
        ];
        let fn_norm = r.read_vec3("occluder.fn_norm")?;
        extra_occluders.push(OccluderTri { bvh_id, p, fn_norm });
    }

    let mut charts = Vec::with_capacity(chart_n.min(PREALLOC_CHART_CAP));
    for _ in 0..chart_n {
        let chart_id = r.read_u16("chart.id")?;
        if chart_id == 0 {
            return Err(BakerError::InvalidValue {
                field: "chart.id",
                reason: "chart_id must be nonzero",
            });
        }
        let c_tri_n = check_limit(
            "chart.tri_count",
            r.read_u32("chart.tri_count")? as usize,
            MAX_TRIS_PER_MEMBER,
        )?;
        let mut c_tris = Vec::with_capacity(c_tri_n.min(PREALLOC_CHART_TRI_CAP));
        for _ in 0..c_tri_n {
            let tri_idx = r.read_u32("chart_tri.tri_idx")?;
            if tri_idx >= tri_count {
                return Err(BakerError::OutOfBounds {
                    field: "chart_tri.tri_idx",
                    value: tri_idx as usize,
                    limit: (tri_count.saturating_sub(1)) as usize,
                });
            }
            let px = r.read_vec3("chart_tri.px")?;
            let py = r.read_vec3("chart_tri.py")?;
            c_tris.push(ChartTri { tri_idx, px, py });
        }
        charts.push(ChartJob {
            chart_id,
            tris: c_tris,
        });
    }

    Ok(MemberJob {
        entity_id,
        pack_size,
        dst_x0,
        dst_y0,
        n_rays,
        max_dist,
        ground_plane: if has_gp == 1 {
            Some(GroundPlane {
                y: gp_y,
                strength: gp_strength,
            })
        } else {
            None
        },
        bvh_count,
        tris,
        extra_occluders,
        charts,
    })
}

/// Decodes and strictly validates an `IBAO` v1 binary batch payload.
///
/// Rejects non-finite floats, zero or out-of-bounds dimensions, sub-rect overflows,
/// invalid BVH/triangle indices, zero `chart_id`s, path-traversal characters in IDs,
/// and unexpected trailing bytes.
///
/// # Errors
/// Returns [`BakerError::InvalidMagic`], [`BakerError::UnsupportedVersion`],
/// [`BakerError::Truncated`], [`BakerError::InvalidUtf8`], [`BakerError::OutOfBounds`],
/// [`BakerError::InvalidValue`], or [`BakerError::TrailingBytes`] if the payload is
/// malformed or violates protocol limits.
pub fn decode_bake_batch(bytes: &[u8]) -> Result<BakeBatch, BakerError> {
    let mut r = Reader::new(bytes);
    let magic_slice = r.take(4, "header.magic")?;
    let magic: [u8; 4] = magic_slice.try_into().map_err(|_| BakerError::Truncated {
        context: "header.magic",
        need: 4,
        remaining: magic_slice.len(),
    })?;
    if magic != IBAO_MAGIC {
        return Err(BakerError::InvalidMagic { got: magic });
    }
    let version = r.read_u32("header.version")?;
    if version != IBAO_VERSION {
        return Err(BakerError::UnsupportedVersion { got: version });
    }
    let atlas_count = check_limit(
        "header.atlas_count",
        r.read_u32("header.atlas_count")? as usize,
        MAX_ATLASES,
    )?;
    let flags = r.read_u32("header.flags")?;
    if (flags & !IBAO_FLAG_RAW_ONLY) != 0 {
        return Err(BakerError::InvalidValue {
            field: "header.flags",
            reason: "unknown flag bits set",
        });
    }

    let defaults = parse_defaults(&mut r)?;
    let mut atlases = Vec::with_capacity(atlas_count);
    for _ in 0..atlas_count {
        let id = r.read_id("atlas.id")?;
        let size = r.read_u32("atlas.size")?;
        if size == 0 || (size as usize) > MAX_ATLAS_SIZE {
            return Err(BakerError::OutOfBounds {
                field: "atlas.size",
                value: size as usize,
                limit: MAX_ATLAS_SIZE,
            });
        }
        let member_count = check_limit(
            "atlas.member_count",
            r.read_u32("atlas.member_count")? as usize,
            MAX_MEMBERS_PER_ATLAS,
        )?;
        let mut members = Vec::with_capacity(member_count);
        for _ in 0..member_count {
            members.push(parse_member(&mut r, size)?);
        }
        atlases.push(AtlasJob { id, size, members });
    }

    if r.remaining() != 0 {
        return Err(BakerError::TrailingBytes {
            remaining: r.remaining(),
        });
    }

    Ok(BakeBatch {
        raw_only: (flags & IBAO_FLAG_RAW_ONLY) != 0,
        defaults,
        atlases,
    })
}
