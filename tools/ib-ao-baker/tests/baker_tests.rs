//! Integration tests for `ib-ao-baker` BVH, AO baking, bent normals, and WebP encoding.

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::io::Cursor;

use ib_ao_baker::{
    AoModelDefaults, BakerError, IBAO_MAGIC, IBAO_VERSION, TriangleBvh,
    build_cosine_hemisphere_dirs, decode_bake_batch, encode_grayscale_webp_lossless,
    encode_octahedral_i16, flip_vertical_l8, run_bake_batch,
};
use image_webp::WebPDecoder;

fn push_id(buf: &mut Vec<u8>, id: &str) {
    buf.extend_from_slice(&(id.len() as u16).to_le_bytes());
    buf.extend_from_slice(id.as_bytes());
}

fn push_vec3(buf: &mut Vec<u8>, v: [f32; 3]) {
    for c in v {
        buf.extend_from_slice(&c.to_le_bytes());
    }
}

fn build_test_ibao(raw_only: bool) -> Vec<u8> {
    let mut buf = Vec::new();
    buf.extend_from_slice(&IBAO_MAGIC);
    buf.extend_from_slice(&IBAO_VERSION.to_le_bytes());
    buf.extend_from_slice(&1u32.to_le_bytes()); // atlas_count
    buf.extend_from_slice(&(u32::from(raw_only)).to_le_bytes()); // flags

    let defaults = AoModelDefaults {
        contact_dist: 1.8,
        broad_weight: 2.1,
        contact_weight: 2.8,
        ray_bias: 0.04,
        hemi_floor: 0.78,
        min_ao: 0.12,
        dilate_passes: 4,
    };
    buf.extend_from_slice(&defaults.contact_dist.to_le_bytes());
    buf.extend_from_slice(&defaults.broad_weight.to_le_bytes());
    buf.extend_from_slice(&defaults.contact_weight.to_le_bytes());
    buf.extend_from_slice(&defaults.ray_bias.to_le_bytes());
    buf.extend_from_slice(&defaults.hemi_floor.to_le_bytes());
    buf.extend_from_slice(&defaults.min_ao.to_le_bytes());
    buf.extend_from_slice(&defaults.dilate_passes.to_le_bytes());
    buf.extend_from_slice(&0u32.to_le_bytes()); // reserved

    push_id(&mut buf, "test_atlas");
    buf.extend_from_slice(&32u32.to_le_bytes()); // atlas_size
    buf.extend_from_slice(&1u32.to_le_bytes()); // member_count

    push_id(&mut buf, "test_member");
    buf.extend_from_slice(&32u32.to_le_bytes()); // pack_size
    buf.extend_from_slice(&0u32.to_le_bytes()); // dst_x0
    buf.extend_from_slice(&0u32.to_le_bytes()); // dst_y0
    buf.extend_from_slice(&64u32.to_le_bytes()); // n_rays
    buf.extend_from_slice(&5.0f32.to_le_bytes()); // max_dist
    buf.push(1); // has_ground_plane
    buf.extend_from_slice(&0.0f32.to_le_bytes()); // ground_y
    buf.extend_from_slice(&0.4f32.to_le_bytes()); // ground_strength
    buf.extend_from_slice(&1u32.to_le_bytes()); // bvh_count
    buf.extend_from_slice(&2u32.to_le_bytes()); // tri_count
    buf.extend_from_slice(&1u32.to_le_bytes()); // extra_occluder_count
    buf.extend_from_slice(&2u32.to_le_bytes()); // chart_count

    // Tri 0: floor quad part 1 at y=0 (occluded by extra blocker right above it)
    buf.extend_from_slice(&0u32.to_le_bytes());
    push_vec3(&mut buf, [-1.0, 0.0, -1.0]);
    push_vec3(&mut buf, [1.0, 0.0, -1.0]);
    push_vec3(&mut buf, [1.0, 0.0, 1.0]);
    push_vec3(&mut buf, [0.0, 1.0, 0.0]);
    push_vec3(&mut buf, [0.0, 1.0, 0.0]);
    push_vec3(&mut buf, [0.0, 1.0, 0.0]);
    push_vec3(&mut buf, [0.0, 1.0, 0.0]);

    // Tri 1: open unoccluded plate at x=20
    buf.extend_from_slice(&0u32.to_le_bytes());
    push_vec3(&mut buf, [19.0, 2.0, -1.0]);
    push_vec3(&mut buf, [21.0, 2.0, -1.0]);
    push_vec3(&mut buf, [21.0, 2.0, 1.0]);
    push_vec3(&mut buf, [0.0, 1.0, 0.0]);
    push_vec3(&mut buf, [0.0, 1.0, 0.0]);
    push_vec3(&mut buf, [0.0, 1.0, 0.0]);
    push_vec3(&mut buf, [0.0, 1.0, 0.0]);

    // Extra occluder directly above Tri 0 at y=0.35
    buf.extend_from_slice(&0u32.to_le_bytes());
    push_vec3(&mut buf, [-1.5, 0.35, -1.5]);
    push_vec3(&mut buf, [1.5, 0.35, -1.5]);
    push_vec3(&mut buf, [0.0, 0.35, 1.5]);
    push_vec3(&mut buf, [0.0, -1.0, 0.0]);

    // Chart 1 -> Tri 0 mapped to [2..12, 2..12]
    buf.extend_from_slice(&1u16.to_le_bytes());
    buf.extend_from_slice(&1u32.to_le_bytes());
    buf.extend_from_slice(&0u32.to_le_bytes());
    push_vec3(&mut buf, [2.0, 2.0, 12.0]);
    push_vec3(&mut buf, [2.0, 12.0, 12.0]);

    // Chart 2 -> Tri 1 mapped to [18..28, 18..28]
    buf.extend_from_slice(&2u16.to_le_bytes());
    buf.extend_from_slice(&1u32.to_le_bytes());
    buf.extend_from_slice(&1u32.to_le_bytes());
    push_vec3(&mut buf, [18.0, 18.0, 28.0]);
    push_vec3(&mut buf, [18.0, 28.0, 28.0]);

    buf
}

#[test]
fn bvh_ray_triangle_hit_miss_and_deep_tree() {
    let empty = TriangleBvh::build(&[]);
    assert_eq!(empty.node_count(), 0);
    let mut stack = Vec::new();
    assert_eq!(
        empty.raycast_t([0.0, 1.0, 0.0], [0.0, -1.0, 0.0], 10.0, &mut stack),
        None
    );

    let bvh = TriangleBvh::build(&[[[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [0.0, 0.0, 2.0]]]);
    let hit = bvh
        .raycast_t([0.5, 1.5, 0.5], [0.0, -1.0, 0.0], 5.0, &mut stack)
        .expect("ray should hit triangle");
    assert!((hit - 1.5).abs() < 1e-5);

    // Beyond max_t -> miss
    assert_eq!(
        bvh.raycast_t([0.5, 1.5, 0.5], [0.0, -1.0, 0.0], 1.0, &mut stack),
        None
    );
    // Self-hit within 1e-4 -> ignored
    assert_eq!(
        bvh.raycast_t([0.5, 5e-5, 0.5], [0.0, -1.0, 0.0], 5.0, &mut stack),
        None
    );
    // Parallel ray -> miss
    assert_eq!(
        bvh.raycast_t([0.5, 1.0, 0.5], [1.0, 0.0, 0.0], 5.0, &mut stack),
        None
    );

    // 256 identical-centroid triangles (deep split safety)
    let many = vec![[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]; 256];
    let deep_bvh = TriangleBvh::build(&many);
    let deep_hit = deep_bvh.raycast_t([0.2, 2.0, 0.2], [0.0, -1.0, 0.0], 5.0, &mut stack);
    assert!(deep_hit.is_some());
}

#[test]
fn cosine_hemisphere_dirs_unit_upper_hemisphere() {
    let dirs = build_cosine_hemisphere_dirs(64);
    assert_eq!(dirs.len(), 64);
    for d in dirs {
        let len = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
        assert!((len - 1.0).abs() < 1e-5, "non-unit dir: {len}");
        assert!(d[2] >= 0.0, "negative hemisphere z: {}", d[2]);
    }
}

#[test]
fn determinism_and_webp_roundtrip_and_occlusion() {
    let payload = build_test_ibao(false);
    let batch = decode_bake_batch(&payload).expect("valid IBAO");

    let tmp_base = std::env::temp_dir().join(format!("ib-ao-baker-test-{}", std::process::id()));
    let d1 = tmp_base.join("j1");
    let d4 = tmp_base.join("j4");
    let draw = tmp_base.join("raw");
    let _ = fs::remove_dir_all(&tmp_base);

    let r1 = run_bake_batch(&batch, &d1, Some(false), Some(1)).expect("bake j1 webp");
    let r4 = run_bake_batch(&batch, &d4, Some(false), Some(4)).expect("bake j4 webp");
    let rraw = run_bake_batch(&batch, &draw, Some(true), Some(2)).expect("bake raw");

    assert_eq!(r1.atlases[0].bytes_written, r4.atlases[0].bytes_written);
    assert_eq!(
        r1.atlases[0].members[0].bent_oct_b64, r4.atlases[0].members[0].bent_oct_b64,
        "jobs=1 vs jobs=4 bent normals must be bit-exact"
    );
    // 2 triangles * 3 vertices * 4 bytes = 24 raw bytes -> 32 base64 chars
    assert_eq!(r1.atlases[0].members[0].bent_oct_b64.len(), 32);
    let webp1 = fs::read(d1.join("test_atlas_ao.webp")).unwrap();
    let webp4 = fs::read(d4.join("test_atlas_ao.webp")).unwrap();
    assert_eq!(webp1, webp4, "jobs=1 vs jobs=4 WebP must be bit-exact");

    let raw_bytes = fs::read(draw.join("test_atlas_ao.raw")).unwrap();
    assert_eq!(raw_bytes.len(), 32 * 32);
    assert!(rraw.atlases[0].members[0].active_pixels > 0);

    // Occluded chart (x=8, y=4) must be darker than unoccluded chart (x=24, y=20)
    let occ_px = raw_bytes[4 * 32 + 8];
    let open_px = raw_bytes[20 * 32 + 24];
    assert!(
        occ_px < open_px,
        "occluded texel ({occ_px}) must be darker than open texel ({open_px})"
    );

    // Lossless WebP decode round-trip must match flipped raw bytes bit-for-bit
    let mut decoder = WebPDecoder::new(Cursor::new(&webp1)).expect("valid WebP");
    let (w, h) = decoder.dimensions();
    assert_eq!((w, h), (32, 32));
    let mut decoded = vec![0u8; decoder.output_buffer_size().unwrap()];
    decoder.read_image(&mut decoded).expect("decode WebP");
    let expected_flipped = flip_vertical_l8(&raw_bytes, 32).unwrap();
    let stride = if decoder.has_alpha() { 4 } else { 3 };
    assert!(!decoder.is_lossy());
    let decoded_l: Vec<u8> = decoded.chunks_exact(stride).map(|c| c[0]).collect();
    assert_eq!(
        decoded_l, expected_flipped,
        "lossless WebP round-trip exact"
    );

    let _ = fs::remove_dir_all(&tmp_base);
}

#[test]
fn malformed_inputs_return_err_without_panics() {
    assert!(matches!(
        decode_bake_batch(b""),
        Err(BakerError::Truncated { .. })
    ));
    assert!(matches!(
        decode_bake_batch(b"NOPE\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00"),
        Err(BakerError::InvalidMagic { .. })
    ));

    let mut bad_ver = build_test_ibao(true);
    bad_ver[4..8].copy_from_slice(&99u32.to_le_bytes());
    assert!(matches!(
        decode_bake_batch(&bad_ver),
        Err(BakerError::UnsupportedVersion { got: 99 })
    ));

    let valid = build_test_ibao(true);
    for cut in [10, 20, 48, valid.len() - 1] {
        assert!(decode_bake_batch(&valid[..cut]).is_err());
    }

    let mut with_trailing = valid.clone();
    with_trailing.push(0xAA);
    assert!(matches!(
        decode_bake_batch(&with_trailing),
        Err(BakerError::TrailingBytes { remaining: 1 })
    ));

    // NaN float in defaults.contact_dist
    let mut with_nan = valid.clone();
    with_nan[16..20].copy_from_slice(&f32::NAN.to_le_bytes());
    assert!(matches!(
        decode_bake_batch(&with_nan),
        Err(BakerError::InvalidValue { .. })
    ));

    // WebP size validation without panic
    assert!(encode_grayscale_webp_lossless(&[0u8; 4], 0).is_err());
    assert!(encode_grayscale_webp_lossless(&[0u8; 3], 2).is_err());
}

fn decode_octahedral_i16(ix: i16, iy: i16) -> [f64; 3] {
    let x = f64::from(ix) / 32767.0;
    let y = f64::from(iy) / 32767.0;
    let z = 1.0 - x.abs() - y.abs();
    let t = (-z).max(0.0);
    let vx = x + if x >= 0.0 { -t } else { t };
    let vy = y + if y >= 0.0 { -t } else { t };
    let len = vx.hypot(vy).hypot(z);
    [vx / len, vy / len, z / len]
}

#[test]
fn octahedral_i16_roundtrip_and_sentinel_guard() {
    let dirs = [
        [0.0, 0.0, 1.0],
        [0.0, 0.0, -1.0],
        [0.0, 1.0, 0.0],
        [1.0, 0.0, 0.0],
        [-0.577_35, 0.577_35, -0.577_35],
        [0.3, -0.4, 0.866_025],
    ];
    for d in dirs {
        let oct = encode_octahedral_i16(d);
        assert_ne!(oct, [0, 0], "sentinel (0,0) must never be emitted");
        let rec = decode_octahedral_i16(oct[0], oct[1]);
        let dot = d[0] * rec[0] + d[1] * rec[1] + d[2] * rec[2];
        assert!(
            dot > 0.9999,
            "octahedral roundtrip error for {d:?}: dot={dot}"
        );
    }
}
