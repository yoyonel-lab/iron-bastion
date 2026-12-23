//! Parallel raytraced ambient occlusion baking, bent-normal encoding, and WebP output.
//!
//! For each [`MemberJob`], builds per-bucket [`TriangleBvh`] acceleration structures,
//! rasterizes UV charts into texel barycentric samples, traces cosine-weighted hemisphere
//! rays with Interleaved Gradient Noise (IGN) per-texel rotation, denoises within chart
//! islands, dilates gutters, computes octahedral `i16` vertex bent normals, and writes
//! composited `L8` `.raw` or vertically flipped lossless `.webp` atlases atomically.

use std::fs;
use std::path::Path;

use image_webp::{ColorType, WebPEncoder};
use rayon::ThreadPoolBuilder;
use rayon::prelude::*;
use serde::Serialize;

use crate::bvh::TriangleBvh;
use crate::error::BakerError;
use crate::protocol::{AoModelDefaults, AtlasJob, BakeBatch, GroundPlane, MemberJob};

/// Jimenez 2014 Interleaved Gradient Noise output multiplier.
const IGN_OUT_SCALE: f64 = 52.9829189;
/// Jimenez 2014 Interleaved Gradient Noise X frequency coefficient.
const IGN_X_COEFF: f64 = 0.06711056;
/// Jimenez 2014 Interleaved Gradient Noise Y frequency coefficient.
const IGN_Y_COEFF: f64 = 0.00583715;
/// Minimum downward ray `dy` threshold for analytical ground-plane hits (avoids grazing blowup).
const GROUND_RAY_MIN_DY: f64 = -0.02;
/// `|ny|` threshold switching the tangent-frame up reference from `+Y` to `+X`.
const TANGENT_UP_THRESHOLD: f64 = 0.9;
/// Minimum doubled triangle area in texel space before skipping degenerate UV triangles.
const MIN_UV_TRI_AREA2: f64 = 1e-6;
/// Conservative barycentric edge slack used during texel rasterization near UV seams.
const RASTER_EDGE_TOLERANCE: f64 = -0.06;
/// Center-texel weight in the 3×3 chart-isolated denoising kernel.
const DENOISE_CENTER_WEIGHT: f64 = 2.0;
/// Diagonal-neighbor weight in the 3×3 chart-isolated denoising kernel.
const DENOISE_DIAG_WEIGHT: f64 = 0.5;
/// Quantization scale (`1000` units/world-unit) before hashing vertex position/normal.
const VERTEX_QUANT_SCALE: f64 = 1000.0;
/// 64-bit FNV-1a offset basis used by `ign_vertex`.
const FNV1A_64_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
/// 64-bit FNV-1a prime used by `ign_vertex`.
const FNV1A_64_PRIME: u64 = 0x0100_0000_01b3;
/// MurmurHash3 64-bit fmix avalanche multiplier used by `ign_vertex`.
const MURMUR_AVALANCHE_MUL: u64 = 0xff51_afd7_ed55_8ccd;
/// Bitmask extracting the low 16 bits of the vertex hash.
const HASH_LOW16_MASK: u64 = 0xffff;
/// Divisor normalizing a 16-bit hash into `[0, 1)`.
const HASH_LOW16_SCALE: f64 = 65_536.0;
/// Minimum L1 norm below which [`encode_octahedral_i16`] falls back to `[1, 0]`.
const OCT_ZERO_LEN_EPS: f64 = 1e-8;
/// Signed 16-bit quantization scale (`i16::MAX`) for octahedral normal encoding.
const OCT_I16_SCALE: f64 = 32_767.0;
/// Minimum vertex normal magnitude before falling back to face normal in bent-normal tracing.
const NORMAL_ZERO_LEN_EPS: f64 = 1e-6;
/// Minimum accumulated bent-normal magnitude before falling back to the surface normal.
const BENT_ZERO_LEN_EPS: f64 = 1e-5;
/// Sentinel value marking unrasterized texels prior to gutter dilation.
const UNBAKED_SENTINEL: f32 = -1.0;
/// Target number of atlas rows processed per Rayon chunk during texel raytracing.
const AO_CHUNK_ROWS: usize = 4;
/// Minimum number of texels per Rayon chunk during texel raytracing.
const MIN_AO_CHUNK_PIXELS: usize = 256;
/// Encoded byte size per vertex octahedral bent normal (`2 × i16` little-endian).
const BENT_BYTES_PER_VERTEX: usize = 4;
/// Encoded byte size per triangle of octahedral bent normals (`3 × 4` bytes).
const BENT_BYTES_PER_TRI: usize = 12;
/// Number of triangles processed per Rayon chunk during bent-normal baking.
const BENT_CHUNK_TRIS: usize = 64;
/// Maximum WebP image width/height supported by the WebP bitstream specification.
const MAX_WEBP_DIM: u32 = 16_384;

#[derive(Debug, Clone, Copy)]
struct TexelSample {
    tri_idx: u32,
    w0: f64,
    w1: f64,
    w2: f64,
}

/// Per-member bake summary emitted inside [`AtlasBakeReport`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberBakeReport {
    /// Entity identifier matching [`MemberJob::entity_id`].
    pub id: String,
    /// Number of member texels covered by at least one UV chart triangle before dilation.
    pub active_pixels: usize,
    /// Base64-encoded little-endian `[i16; 2]` octahedral bent normals (`12` bytes per input triangle).
    pub bent_oct_b64: String,
}

/// Per-atlas bake summary emitted inside [`BakeReport`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AtlasBakeReport {
    /// Atlas identifier matching [`AtlasJob::id`].
    pub id: String,
    /// Output filename relative to the batch output directory (`{id}_ao.raw` or `{id}_ao.webp`).
    pub file: String,
    /// Exact byte length written atomically to disk.
    pub bytes_written: usize,
    /// Per-member bake summaries in atlas member order.
    pub members: Vec<MemberBakeReport>,
}

/// Top-level JSON-serializable report returned by [`run_bake_batch`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BakeReport {
    /// Whether raw `L8` `.raw` files were written instead of lossless `.webp`.
    pub raw_only: bool,
    /// Effective Rayon worker thread count used for the batch.
    pub jobs: usize,
    /// Per-atlas bake reports in batch order.
    pub atlases: Vec<AtlasBakeReport>,
}

struct BakedMember {
    id: String,
    pack_size: usize,
    dst_x0: usize,
    dst_y0: usize,
    active_pixels: usize,
    bytes: Vec<u8>,
    bent_oct_b64: String,
}

/// Generates `n_rays` cosine-weighted unit hemisphere directions in tangent space (`+Z` normal).
///
/// Uses a golden-angle Fibonacci spiral so any prefix/count produces uniform low-discrepancy
/// coverage across the unit hemisphere.
pub fn build_cosine_hemisphere_dirs(n_rays: u32) -> Vec<[f32; 3]> {
    let n = n_rays as usize;
    let phi = std::f64::consts::PI * (3.0 - 5.0_f64.sqrt());
    let mut dirs = Vec::with_capacity(n);
    let nf = f64::from(n_rays);
    for i in 0..n {
        let fi = i as f64;
        let u = (fi + 0.5) / nf;
        let r = u.sqrt();
        let theta = fi * phi;
        let z = (1.0 - u).max(0.0).sqrt();
        dirs.push([(r * theta.cos()) as f32, (r * theta.sin()) as f32, z as f32]);
    }
    dirs
}

#[inline]
fn ign(x: usize, y: usize) -> f64 {
    let v = IGN_OUT_SCALE * ((IGN_X_COEFF * (x as f64) + IGN_Y_COEFF * (y as f64)) % 1.0);
    v - v.floor()
}

#[inline]
fn trace_ground_occlusion(
    oy: f64,
    dy: f64,
    max_dist: f64,
    ground_plane: Option<GroundPlane>,
) -> f64 {
    let Some(gp) = ground_plane else {
        return 0.0;
    };
    let gpy = f64::from(gp.y);
    if dy >= GROUND_RAY_MIN_DY || oy <= gpy {
        return 0.0;
    }
    let t_ground = (gpy - oy) / dy;
    if t_ground >= max_dist {
        return 0.0;
    }
    let fall = 1.0 - t_ground / max_dist;
    f64::from(gp.strength) * fall * fall
}

#[inline]
fn eval_baked_ao_from_sums(
    occ_broad: f64,
    occ_contact: f64,
    ny: f64,
    n_rays: f64,
    defaults: &AoModelDefaults,
) -> f32 {
    let struct_ao = (-((occ_broad / n_rays) * f64::from(defaults.broad_weight)
        + (occ_contact / n_rays) * f64::from(defaults.contact_weight)))
    .exp();
    let hemi_floor = f64::from(defaults.hemi_floor);
    let hemi_ao = hemi_floor + (1.0 - hemi_floor) * (ny * 0.5 + 0.5);
    (struct_ao * hemi_ao)
        .max(f64::from(defaults.min_ao))
        .min(1.0) as f32
}

struct TraceCtx<'a> {
    member: &'a MemberJob,
    hemi_dirs: &'a [[f32; 3]],
    defaults: &'a AoModelDefaults,
}

fn trace_texel_ao(
    bvh: &TriangleBvh,
    ctx: &TraceCtx<'_>,
    sample: TexelSample,
    ix: usize,
    iy: usize,
    stack: &mut Vec<(u32, f32)>,
) -> f32 {
    let (member, hemi_dirs, defaults) = (ctx.member, ctx.hemi_dirs, ctx.defaults);
    let Some(tri) = member.tris.get(sample.tri_idx as usize) else {
        return 1.0;
    };
    let (w0, w1, w2) = (sample.w0, sample.w1, sample.w2);
    let wx =
        f64::from(tri.p[0][0]) * w0 + f64::from(tri.p[1][0]) * w1 + f64::from(tri.p[2][0]) * w2;
    let wy =
        f64::from(tri.p[0][1]) * w0 + f64::from(tri.p[1][1]) * w1 + f64::from(tri.p[2][1]) * w2;
    let wz =
        f64::from(tri.p[0][2]) * w0 + f64::from(tri.p[1][2]) * w1 + f64::from(tri.p[2][2]) * w2;

    let mut nx =
        f64::from(tri.n[0][0]) * w0 + f64::from(tri.n[1][0]) * w1 + f64::from(tri.n[2][0]) * w2;
    let mut ny =
        f64::from(tri.n[0][1]) * w0 + f64::from(tri.n[1][1]) * w1 + f64::from(tri.n[2][1]) * w2;
    let mut nz =
        f64::from(tri.n[0][2]) * w0 + f64::from(tri.n[1][2]) * w1 + f64::from(tri.n[2][2]) * w2;
    let n_len = nx.hypot(ny).hypot(nz);
    if n_len > 0.0 {
        nx /= n_len;
        ny /= n_len;
        nz /= n_len;
    }

    let (up_x, up_y) = if ny.abs() < TANGENT_UP_THRESHOLD {
        (0.0_f64, 1.0_f64)
    } else {
        (1.0_f64, 0.0_f64)
    };
    let mut tx = up_y * nz;
    let mut ty = -up_x * nz;
    let mut tz = up_x * ny - up_y * nx;
    let t_len = tx.hypot(ty).hypot(tz);
    if t_len > 0.0 {
        tx /= t_len;
        ty /= t_len;
        tz /= t_len;
    }
    let bx = ny * tz - nz * ty;
    let by = nz * tx - nx * tz;
    let bz = nx * ty - ny * tx;

    let rot = ign(ix, iy) * std::f64::consts::PI * 2.0;
    let (cr, sr) = (rot.cos(), rot.sin());
    let ray_bias = f64::from(defaults.ray_bias);
    let ox = wx + f64::from(tri.fn_norm[0]) * ray_bias;
    let oy = wy + f64::from(tri.fn_norm[1]) * ray_bias;
    let oz = wz + f64::from(tri.fn_norm[2]) * ray_bias;
    let origin_f32 = [ox as f32, oy as f32, oz as f32];

    let max_dist_f32 = member.max_dist;
    let max_dist = f64::from(max_dist_f32);
    let contact_dist = f64::from(defaults.contact_dist);
    let mut occ_broad = 0.0_f64;
    let mut occ_contact = 0.0_f64;

    for dir in hemi_dirs {
        let (lx0, ly0, lz) = (f64::from(dir[0]), f64::from(dir[1]), f64::from(dir[2]));
        let lx = lx0 * cr - ly0 * sr;
        let ly = lx0 * sr + ly0 * cr;
        let dx = tx * lx + bx * ly + nx * lz;
        let dy = ty * lx + by * ly + ny * lz;
        let dz = tz * lx + bz * ly + nz * lz;

        if let Some(hit_t) = bvh.raycast_t(
            origin_f32,
            [dx as f32, dy as f32, dz as f32],
            max_dist_f32,
            stack,
        ) {
            let t = f64::from(hit_t);
            let fall = 1.0 - t / max_dist;
            occ_broad += fall * fall.sqrt();
            if t < contact_dist {
                let tight = 1.0 - t / contact_dist;
                occ_contact += tight * tight;
            }
        } else {
            occ_broad += trace_ground_occlusion(oy, dy, max_dist, member.ground_plane);
        }
    }

    eval_baked_ao_from_sums(occ_broad, occ_contact, ny, hemi_dirs.len() as f64, defaults)
}

fn rasterize_member_samples(member: &MemberJob) -> (Vec<Option<TexelSample>>, Vec<u16>, usize) {
    let size = member.pack_size as usize;
    let total = size * size;
    let mut samples = vec![None; total];
    let mut chart_ids = vec![0u16; total];
    let mut active_pixels = 0usize;
    let max_coord = (size as isize) - 1;

    for ch in &member.charts {
        for ct in &ch.tris {
            let px = [
                f64::from(ct.px[0]),
                f64::from(ct.px[1]),
                f64::from(ct.px[2]),
            ];
            let py = [
                f64::from(ct.py[0]),
                f64::from(ct.py[1]),
                f64::from(ct.py[2]),
            ];
            let denom = (py[1] - py[2]) * (px[0] - px[2]) + (px[2] - px[1]) * (py[0] - py[2]);
            if denom.abs() < MIN_UV_TRI_AREA2 {
                continue;
            }
            let inv_den = 1.0 / denom;
            let min_px = px[0].min(px[1]).min(px[2]);
            let max_px = px[0].max(px[1]).max(px[2]);
            let min_py = py[0].min(py[1]).min(py[2]);
            let max_py = py[0].max(py[1]).max(py[2]);

            let x0 = ((min_px.floor() as isize) - 1).clamp(0, max_coord) as usize;
            let x1 = ((max_px.ceil() as isize) + 1).clamp(-1, max_coord);
            let y0 = ((min_py.floor() as isize) - 1).clamp(0, max_coord) as usize;
            let y1 = ((max_py.ceil() as isize) + 1).clamp(-1, max_coord);
            if x1 < (x0 as isize) || y1 < (y0 as isize) {
                continue;
            }
            let x1 = x1 as usize;
            let y1 = y1 as usize;

            for iy in y0..=y1 {
                let sy = (iy as f64) + 0.5;
                let row = iy * size;
                for ix in x0..=x1 {
                    let sx = (ix as f64) + 0.5;
                    let mut w0 =
                        ((py[1] - py[2]) * (sx - px[2]) + (px[2] - px[1]) * (sy - py[2])) * inv_den;
                    let mut w1 =
                        ((py[2] - py[0]) * (sx - px[2]) + (px[0] - px[2]) * (sy - py[2])) * inv_den;
                    let mut w2 = 1.0 - w0 - w1;
                    if w0 < RASTER_EDGE_TOLERANCE
                        || w1 < RASTER_EDGE_TOLERANCE
                        || w2 < RASTER_EDGE_TOLERANCE
                    {
                        continue;
                    }
                    let idx = row + ix;
                    let Some(cid_slot) = chart_ids.get_mut(idx) else {
                        continue;
                    };
                    if *cid_slot != 0 && (w0 < 0.0 || w1 < 0.0 || w2 < 0.0) {
                        continue;
                    }
                    w0 = w0.max(0.0);
                    w1 = w1.max(0.0);
                    w2 = w2.max(0.0);
                    let ws = w0 + w1 + w2;
                    let ws = if ws == 0.0 { 1.0 } else { ws };
                    if let Some(slot) = samples.get_mut(idx) {
                        *slot = Some(TexelSample {
                            tri_idx: ct.tri_idx,
                            w0: w0 / ws,
                            w1: w1 / ws,
                            w2: w2 / ws,
                        });
                    }
                    if *cid_slot == 0 {
                        active_pixels += 1;
                    }
                    *cid_slot = ch.chart_id;
                }
            }
        }
    }

    (samples, chart_ids, active_pixels)
}

fn denoise_within_charts(ao_buf: &[f32], chart_ids: &[u16], size: usize) -> Vec<f32> {
    let mut out = ao_buf.to_vec();
    if size < 3 {
        return out;
    }
    for y in 1..(size - 1) {
        for x in 1..(size - 1) {
            let idx = y * size + x;
            let cid = chart_ids.get(idx).copied().unwrap_or(0);
            if cid == 0 {
                continue;
            }
            let center = f64::from(ao_buf.get(idx).copied().unwrap_or(0.0));
            let mut sum = center * DENOISE_CENTER_WEIGHT;
            let mut w_sum = DENOISE_CENTER_WEIGHT;
            for dy in -1_isize..=1 {
                for dx in -1_isize..=1 {
                    if dx == 0 && dy == 0 {
                        continue;
                    }
                    let ni = ((y as isize + dy) as usize) * size + ((x as isize + dx) as usize);
                    if chart_ids.get(ni).copied().unwrap_or(0) != cid {
                        continue;
                    }
                    let w = if dx != 0 && dy != 0 {
                        DENOISE_DIAG_WEIGHT
                    } else {
                        1.0
                    };
                    sum += f64::from(ao_buf.get(ni).copied().unwrap_or(0.0)) * w;
                    w_sum += w;
                }
            }
            if let Some(dst) = out.get_mut(idx) {
                *dst = (sum / w_sum) as f32;
            }
        }
    }
    out
}

fn dilate_gutters(buf: Vec<f32>, chart_ids: &[u16], size: usize, passes: u32) -> Vec<f32> {
    let mut cur = buf;
    let mut mask: Vec<u8> = chart_ids.iter().map(|&c| u8::from(c != 0)).collect();
    let mut next = cur.clone();
    let mut next_mask = mask.clone();

    for _ in 0..passes {
        next.copy_from_slice(&cur);
        next_mask.copy_from_slice(&mask);
        for y in 0..size {
            for x in 0..size {
                let idx = y * size + x;
                if mask.get(idx).copied().unwrap_or(1) != 0 {
                    continue;
                }
                let mut sum = 0.0_f64;
                let mut cnt = 0_u32;
                for dy in -1_isize..=1 {
                    let ny = (y as isize) + dy;
                    if ny < 0 || ny >= (size as isize) {
                        continue;
                    }
                    for dx in -1_isize..=1 {
                        let nx = (x as isize) + dx;
                        if nx < 0 || nx >= (size as isize) {
                            continue;
                        }
                        let ni = (ny as usize) * size + (nx as usize);
                        if mask.get(ni).copied().unwrap_or(0) == 0 {
                            continue;
                        }
                        sum += f64::from(cur.get(ni).copied().unwrap_or(0.0));
                        cnt += 1;
                    }
                }
                if cnt > 0
                    && let (Some(n_val), Some(n_mask)) = (next.get_mut(idx), next_mask.get_mut(idx))
                {
                    *n_val = (sum / f64::from(cnt)) as f32;
                    *n_mask = 1;
                }
            }
        }
        std::mem::swap(&mut cur, &mut next);
        std::mem::swap(&mut mask, &mut next_mask);
    }

    cur
}

fn build_member_bvhs(member: &MemberJob) -> Vec<TriangleBvh> {
    let bvh_count = member.bvh_count as usize;
    let mut buckets: Vec<Vec<[[f32; 3]; 3]>> = vec![Vec::new(); bvh_count];
    for tri in &member.tris {
        if let Some(bucket) = buckets.get_mut(tri.bvh_id as usize) {
            bucket.push(tri.p);
        }
    }
    for occ in &member.extra_occluders {
        if let Some(bucket) = buckets.get_mut(occ.bvh_id as usize) {
            bucket.push(occ.p);
        }
    }
    buckets
        .into_par_iter()
        .map(|raw| TriangleBvh::build(&raw))
        .collect()
}

#[inline]
fn ign_vertex(p: [f32; 3], n: [f32; 3]) -> f64 {
    let q = |v: f32| -> u64 { (f64::from(v) * VERTEX_QUANT_SCALE).round() as i64 as u64 };
    let mut h: u64 = FNV1A_64_OFFSET_BASIS;
    for val in [p[0], p[1], p[2], n[0], n[1], n[2]] {
        h ^= q(val);
        h = h.wrapping_mul(FNV1A_64_PRIME);
    }
    h ^= h >> 33;
    h = h.wrapping_mul(MURMUR_AVALANCHE_MUL);
    h ^= h >> 33;
    ((h & HASH_LOW16_MASK) as f64) / HASH_LOW16_SCALE
}

/// Quantizes a 3D direction vector via octahedral projection into signed `i16` coordinates.
///
/// Output components lie in `[-32767, 32767]` and never return `[0, 0]` (snaps to `[1, 0]`
/// on degenerate or zero-length vectors so `[0, 0]` remains usable as an unset sentinel).
pub fn encode_octahedral_i16(n: [f64; 3]) -> [i16; 2] {
    let l1 = n[0].abs() + n[1].abs() + n[2].abs();
    if l1 <= OCT_ZERO_LEN_EPS {
        return [1, 0];
    }
    let mut x = n[0] / l1;
    let mut y = n[1] / l1;
    if n[2] < 0.0 {
        let sx = if x >= 0.0 { 1.0 } else { -1.0 };
        let sy = if y >= 0.0 { 1.0 } else { -1.0 };
        let ox = (1.0 - y.abs()) * sx;
        let oy = (1.0 - x.abs()) * sy;
        x = ox;
        y = oy;
    }
    let mut ix = (x * OCT_I16_SCALE)
        .round()
        .clamp(-OCT_I16_SCALE, OCT_I16_SCALE) as i16;
    let iy = (y * OCT_I16_SCALE)
        .round()
        .clamp(-OCT_I16_SCALE, OCT_I16_SCALE) as i16;
    if ix == 0 && iy == 0 {
        ix = 1;
    }
    [ix, iy]
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk.first().copied().unwrap_or(0);
        let b1 = chunk.get(1).copied().unwrap_or(0);
        let b2 = chunk.get(2).copied().unwrap_or(0);
        let n = (u32::from(b0) << 16) | (u32::from(b1) << 8) | u32::from(b2);
        let idx0 = ((n >> 18) & 0x3f) as usize;
        let idx1 = ((n >> 12) & 0x3f) as usize;
        let idx2 = ((n >> 6) & 0x3f) as usize;
        let idx3 = (n & 0x3f) as usize;
        out.push(char::from(TABLE.get(idx0).copied().unwrap_or(b'A')));
        out.push(char::from(TABLE.get(idx1).copied().unwrap_or(b'A')));
        out.push(if chunk.len() > 1 {
            char::from(TABLE.get(idx2).copied().unwrap_or(b'A'))
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            char::from(TABLE.get(idx3).copied().unwrap_or(b'A'))
        } else {
            '='
        });
    }
    out
}

fn trace_vertex_bent_normal(
    bvh: &TriangleBvh,
    ctx: &TraceCtx<'_>,
    pos: [f32; 3],
    v_norm: [f32; 3],
    fn_norm: [f32; 3],
    stack: &mut Vec<(u32, f32)>,
) -> [i16; 2] {
    let (member, hemi_dirs, defaults) = (ctx.member, ctx.hemi_dirs, ctx.defaults);
    let mut nx = f64::from(v_norm[0]);
    let mut ny = f64::from(v_norm[1]);
    let mut nz = f64::from(v_norm[2]);
    let mut n_len = nx.hypot(ny).hypot(nz);
    if n_len <= NORMAL_ZERO_LEN_EPS {
        nx = f64::from(fn_norm[0]);
        ny = f64::from(fn_norm[1]);
        nz = f64::from(fn_norm[2]);
        n_len = nx.hypot(ny).hypot(nz);
    }
    if n_len > 0.0 {
        nx /= n_len;
        ny /= n_len;
        nz /= n_len;
    } else {
        nx = 0.0;
        ny = 1.0;
        nz = 0.0;
    }

    let (up_x, up_y) = if ny.abs() < TANGENT_UP_THRESHOLD {
        (0.0_f64, 1.0_f64)
    } else {
        (1.0_f64, 0.0_f64)
    };
    let mut tx = up_y * nz;
    let mut ty = -up_x * nz;
    let mut tz = up_x * ny - up_y * nx;
    let t_len = tx.hypot(ty).hypot(tz);
    if t_len > 0.0 {
        tx /= t_len;
        ty /= t_len;
        tz /= t_len;
    }
    let bx = ny * tz - nz * ty;
    let by = nz * tx - nx * tz;
    let bz = nx * ty - ny * tx;

    let rot = ign_vertex(pos, [nx as f32, ny as f32, nz as f32]) * std::f64::consts::PI * 2.0;
    let (cr, sr) = (rot.cos(), rot.sin());
    let ray_bias = f64::from(defaults.ray_bias);
    let ox = f64::from(pos[0]) + nx * ray_bias;
    let oy = f64::from(pos[1]) + ny * ray_bias;
    let oz = f64::from(pos[2]) + nz * ray_bias;
    let origin_f32 = [ox as f32, oy as f32, oz as f32];

    let max_dist_f32 = member.max_dist;
    let max_dist = f64::from(max_dist_f32);
    let mut acc_x = 0.0_f64;
    let mut acc_y = 0.0_f64;
    let mut acc_z = 0.0_f64;

    for dir in hemi_dirs {
        let (lx0, ly0, lz) = (f64::from(dir[0]), f64::from(dir[1]), f64::from(dir[2]));
        let lx = lx0 * cr - ly0 * sr;
        let ly = lx0 * sr + ly0 * cr;
        let dx = tx * lx + bx * ly + nx * lz;
        let dy = ty * lx + by * ly + ny * lz;
        let dz = tz * lx + bz * ly + nz * lz;

        let occ = if let Some(hit_t) = bvh.raycast_t(
            origin_f32,
            [dx as f32, dy as f32, dz as f32],
            max_dist_f32,
            stack,
        ) {
            let fall = 1.0 - f64::from(hit_t) / max_dist;
            (fall * fall.sqrt()).clamp(0.0, 1.0)
        } else {
            trace_ground_occlusion(oy, dy, max_dist, member.ground_plane).clamp(0.0, 1.0)
        };
        let trans = 1.0 - occ;
        acc_x += dx * trans;
        acc_y += dy * trans;
        acc_z += dz * trans;
    }

    let b_len = acc_x.hypot(acc_y).hypot(acc_z);
    let bent = if b_len > BENT_ZERO_LEN_EPS {
        [acc_x / b_len, acc_y / b_len, acc_z / b_len]
    } else {
        [nx, ny, nz]
    };
    encode_octahedral_i16(bent)
}

fn bake_member(member: &MemberJob, defaults: &AoModelDefaults) -> BakedMember {
    let size = member.pack_size as usize;
    let bvhs = build_member_bvhs(member);
    let hemi_dirs = build_cosine_hemisphere_dirs(member.n_rays);
    let (samples, chart_ids, active_pixels) = rasterize_member_samples(member);

    let ctx = TraceCtx {
        member,
        hemi_dirs: &hemi_dirs,
        defaults,
    };
    let mut ao_buf = vec![UNBAKED_SENTINEL; size * size];
    let chunk_px = (size * AO_CHUNK_ROWS).max(MIN_AO_CHUNK_PIXELS);
    ao_buf.par_chunks_mut(chunk_px).enumerate().for_each_init(
        Vec::new,
        |stack, (chunk_idx, out_slice)| {
            let base = chunk_idx * chunk_px;
            let Some(sample_slice) = samples.get(base..base + out_slice.len()) else {
                return;
            };
            for (local_i, (dst, opt)) in out_slice.iter_mut().zip(sample_slice.iter()).enumerate() {
                let Some(sample) = *opt else {
                    continue;
                };
                let idx = base + local_i;
                let bvh_id = member
                    .tris
                    .get(sample.tri_idx as usize)
                    .map_or(0, |t| t.bvh_id as usize);
                *dst = if let Some(bvh) = bvhs.get(bvh_id) {
                    trace_texel_ao(bvh, &ctx, sample, idx % size, idx / size, stack)
                } else {
                    1.0_f32
                };
            }
        },
    );

    let denoised = denoise_within_charts(&ao_buf, &chart_ids, size);
    let final_buf = dilate_gutters(denoised, &chart_ids, size, defaults.dilate_passes);
    let bytes: Vec<u8> = final_buf
        .into_iter()
        .map(|v| {
            if v < 0.0 {
                255
            } else {
                (f64::from(v) * 255.0).round().clamp(0.0, 255.0) as u8
            }
        })
        .collect();

    let mut tri_bent_bytes = vec![0u8; member.tris.len() * BENT_BYTES_PER_TRI];
    tri_bent_bytes
        .par_chunks_mut(BENT_BYTES_PER_TRI * BENT_CHUNK_TRIS)
        .enumerate()
        .for_each_init(Vec::new, |stack, (chunk_idx, out_bytes)| {
            let tri_start = chunk_idx * BENT_CHUNK_TRIS;
            for (local_t, dst12) in out_bytes
                .as_chunks_mut::<BENT_BYTES_PER_TRI>()
                .0
                .iter_mut()
                .enumerate()
            {
                let Some(tri) = member.tris.get(tri_start + local_t) else {
                    continue;
                };
                let bvh = bvhs.get(tri.bvh_id as usize);
                for (k, slot4) in dst12
                    .as_chunks_mut::<BENT_BYTES_PER_VERTEX>()
                    .0
                    .iter_mut()
                    .enumerate()
                {
                    let oct = if let (Some(bvh_ref), Some(&pos), Some(&v_norm)) =
                        (bvh, tri.p.get(k), tri.n.get(k))
                    {
                        trace_vertex_bent_normal(bvh_ref, &ctx, pos, v_norm, tri.fn_norm, stack)
                    } else {
                        encode_octahedral_i16([0.0, 1.0, 0.0])
                    };
                    let b0 = oct[0].to_le_bytes();
                    let b1 = oct[1].to_le_bytes();
                    *slot4 = [b0[0], b0[1], b1[0], b1[1]];
                }
            }
        });
    let bent_oct_b64 = encode_base64(&tri_bent_bytes);

    BakedMember {
        id: member.entity_id.clone(),
        pack_size: size,
        dst_x0: member.dst_x0 as usize,
        dst_y0: member.dst_y0 as usize,
        active_pixels,
        bytes,
        bent_oct_b64,
    }
}

/// Vertically flips a square `L8` grayscale image buffer in-memory.
///
/// Used before WebP encoding so bottom-up UV texel buffers match WebP's top-down row order.
///
/// # Errors
/// Returns [`BakerError::InvalidValue`] if `size * size` overflows `usize` or
/// `bytes.len() != size * size`.
pub fn flip_vertical_l8(bytes: &[u8], size: usize) -> Result<Vec<u8>, BakerError> {
    let expected = size.checked_mul(size).ok_or(BakerError::InvalidValue {
        field: "size",
        reason: "dimension overflow",
    })?;
    if bytes.len() != expected {
        return Err(BakerError::InvalidValue {
            field: "bytes",
            reason: "buffer length does not match size * size",
        });
    }
    let mut flipped = vec![0u8; expected];
    for y in 0..size {
        let src_row = (size - 1 - y) * size;
        let dst_row = y * size;
        if let (Some(src), Some(dst)) = (
            bytes.get(src_row..src_row + size),
            flipped.get_mut(dst_row..dst_row + size),
        ) {
            dst.copy_from_slice(src);
        }
    }
    Ok(flipped)
}

/// Encodes a square `L8` grayscale buffer into a lossless WebP bitstream.
///
/// Automatically flips rows vertically via [`flip_vertical_l8`] so WebGL bottom-up
/// textures decode upright in WebP viewers and browsers.
///
/// # Errors
/// Returns [`BakerError::OutOfBounds`] when `size == 0` or `size > 16_384`,
/// [`BakerError::InvalidValue`] when `bytes.len() != size * size`, or
/// [`BakerError::WebpEncode`] if the underlying encoder rejects the input.
pub fn encode_grayscale_webp_lossless(bytes: &[u8], size: u32) -> Result<Vec<u8>, BakerError> {
    if size == 0 || size > MAX_WEBP_DIM {
        return Err(BakerError::OutOfBounds {
            field: "webp.size",
            value: size as usize,
            limit: MAX_WEBP_DIM as usize,
        });
    }
    let flipped = flip_vertical_l8(bytes, size as usize)?;
    let mut out = Vec::with_capacity(flipped.len() / 2);
    WebPEncoder::new(&mut out)
        .encode(&flipped, size, size, ColorType::L8)
        .map_err(|e| BakerError::WebpEncode(e.to_string()))?;
    Ok(out)
}

fn composite_atlas(atlas: &AtlasJob, baked: Vec<BakedMember>) -> (Vec<u8>, Vec<MemberBakeReport>) {
    let size = atlas.size as usize;
    let mut out_bytes = vec![255u8; size * size];
    let mut member_reports = Vec::with_capacity(baked.len());

    for m in baked {
        let ps = m.pack_size;
        for y in 0..ps {
            let src_off = y * ps;
            let dst_off = (m.dst_y0 + y) * size + m.dst_x0;
            if let (Some(src), Some(dst)) = (
                m.bytes.get(src_off..src_off + ps),
                out_bytes.get_mut(dst_off..dst_off + ps),
            ) {
                dst.copy_from_slice(src);
            }
        }
        member_reports.push(MemberBakeReport {
            id: m.id,
            active_pixels: m.active_pixels,
            bent_oct_b64: m.bent_oct_b64,
        });
    }

    (out_bytes, member_reports)
}

fn write_atomic(out_path: &Path, data: &[u8]) -> Result<(), BakerError> {
    let parent = out_path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|source| BakerError::Io {
        path: parent.display().to_string(),
        source,
    })?;
    let file_name = out_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("atlas");
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}", std::process::id()));
    fs::write(&tmp_path, data).map_err(|source| BakerError::Io {
        path: tmp_path.display().to_string(),
        source,
    })?;
    if let Err(source) = fs::rename(&tmp_path, out_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(BakerError::Io {
            path: out_path.display().to_string(),
            source,
        });
    }
    Ok(())
}

/// Bakes all members of `atlas` in parallel and composites them into an `L8` byte buffer.
///
/// Unoccupied atlas pixels remain `255` (unoccluded). Returns the `size * size` grayscale
/// buffer alongside per-member [`MemberBakeReport`] entries (including octahedral bent normals).
pub fn bake_atlas_bytes(
    atlas: &AtlasJob,
    defaults: &AoModelDefaults,
) -> (Vec<u8>, Vec<MemberBakeReport>) {
    let baked: Vec<BakedMember> = atlas
        .members
        .par_iter()
        .map(|m| bake_member(m, defaults))
        .collect();
    composite_atlas(atlas, baked)
}

/// Executes an entire [`BakeBatch`], writing each atlas atomically to `out_dir`.
///
/// `raw_override` overrides [`BakeBatch::raw_only`] when `Some(bool)`. When `jobs` is
/// `Some(n)` (`n >= 1`), runs inside an isolated Rayon pool of `n` threads; otherwise uses
/// the global Rayon pool.
///
/// # Errors
/// Returns [`BakerError::ThreadPool`] if custom Rayon pool initialization fails,
/// [`BakerError::WebpEncode`] / [`BakerError::OutOfBounds`] on WebP encoding errors,
/// or [`BakerError::Io`] if directory creation or atomic file writes fail.
pub fn run_bake_batch(
    batch: &BakeBatch,
    out_dir: &Path,
    raw_override: Option<bool>,
    jobs: Option<usize>,
) -> Result<BakeReport, BakerError> {
    let raw_only = raw_override.unwrap_or(batch.raw_only);
    let effective_jobs = jobs
        .filter(|&j| j >= 1)
        .unwrap_or_else(|| std::thread::available_parallelism().map_or(1, usize::from));

    let execute = || -> Result<Vec<AtlasBakeReport>, BakerError> {
        batch
            .atlases
            .par_iter()
            .map(|atlas| {
                let (bytes, members) = bake_atlas_bytes(atlas, &batch.defaults);
                let (file, encoded) = if raw_only {
                    (format!("{}_ao.raw", atlas.id), bytes)
                } else {
                    (
                        format!("{}_ao.webp", atlas.id),
                        encode_grayscale_webp_lossless(&bytes, atlas.size)?,
                    )
                };
                let out_path = out_dir.join(&file);
                write_atomic(&out_path, &encoded)?;
                Ok(AtlasBakeReport {
                    id: atlas.id.clone(),
                    file,
                    bytes_written: encoded.len(),
                    members,
                })
            })
            .collect()
    };

    let atlases = if let Some(n_threads) = jobs.filter(|&j| j >= 1) {
        let pool = ThreadPoolBuilder::new()
            .num_threads(n_threads)
            .build()
            .map_err(|e| BakerError::ThreadPool(e.to_string()))?;
        pool.install(execute)?
    } else {
        execute()?
    };

    Ok(BakeReport {
        raw_only,
        jobs: effective_jobs,
        atlases,
    })
}
