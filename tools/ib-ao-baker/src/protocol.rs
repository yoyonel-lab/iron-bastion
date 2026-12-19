use crate::error::BakerError;

pub const IBAO_MAGIC: [u8; 4] = *b"IBAO";
pub const IBAO_VERSION: u32 = 1;
pub const IBAO_FLAG_RAW_ONLY: u32 = 1;

pub const MAX_ATLASES: usize = 512;
pub const MAX_MEMBERS_PER_ATLAS: usize = 256;
pub const MAX_ATLAS_SIZE: usize = 4096;
pub const MAX_RAYS: usize = 4096;
pub const MAX_BVHS_PER_MEMBER: usize = 256;
pub const MAX_TRIS_PER_MEMBER: usize = 2_000_000;
pub const MAX_CHARTS_PER_MEMBER: usize = 500_000;
pub const MAX_DILATE_PASSES: usize = 64;
pub const MAX_ID_LEN: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AoModelDefaults {
    pub contact_dist: f32,
    pub broad_weight: f32,
    pub contact_weight: f32,
    pub ray_bias: f32,
    pub hemi_floor: f32,
    pub min_ao: f32,
    pub dilate_passes: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GroundPlane {
    pub y: f32,
    pub strength: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InputTri {
    pub bvh_id: u32,
    pub p: [[f32; 3]; 3],
    pub n: [[f32; 3]; 3],
    pub fn_norm: [f32; 3],
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OccluderTri {
    pub bvh_id: u32,
    pub p: [[f32; 3]; 3],
    pub fn_norm: [f32; 3],
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ChartTri {
    pub tri_idx: u32,
    pub px: [f32; 3],
    pub py: [f32; 3],
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChartJob {
    pub chart_id: u16,
    pub tris: Vec<ChartTri>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MemberJob {
    pub entity_id: String,
    pub pack_size: u32,
    pub dst_x0: u32,
    pub dst_y0: u32,
    pub n_rays: u32,
    pub max_dist: f32,
    pub ground_plane: Option<GroundPlane>,
    pub bvh_count: u32,
    pub tris: Vec<InputTri>,
    pub extra_occluders: Vec<OccluderTri>,
    pub charts: Vec<ChartJob>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AtlasJob {
    pub id: String,
    pub size: u32,
    pub members: Vec<MemberJob>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BakeBatch {
    pub raw_only: bool,
    pub defaults: AoModelDefaults,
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

    let mut tris = Vec::with_capacity(tri_n.min(65_536));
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

    let mut extra_occluders = Vec::with_capacity(extra_n.min(65_536));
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

    let mut charts = Vec::with_capacity(chart_n.min(16_384));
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
        let mut c_tris = Vec::with_capacity(c_tri_n.min(4096));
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
