//! Integration tests for `ib-soundbank` SF2 parsing, ADPCM coding, IBSF v1, and WAV export.

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::PathBuf;

use ib_soundbank::{
    IBSF_KINDS, IBSF_MAGIC, IBSF_VERSION, apply_fadeout, build_curated_zones, decode_ibsf_zones,
    decode_ima_adpcm, downsample_linear, encode_ibsf, encode_ima_adpcm, encode_wav_pcm16, load_sf2,
    normalize_pcm, render_ibsf_to_wav_dir, synth_procedural_wav_bank,
};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .expect("workspace lives at <repo>/tools/ib-soundbank")
        .to_path_buf()
}

#[test]
fn unit_ima_adpcm_roundtrip_and_wav_header() {
    let pcm: Vec<i16> = (0..128)
        .map(|i| (((i as f64) * 0.25).sin() * 12000.0) as i16)
        .collect();
    let norm = normalize_pcm(&pcm, 0.88);
    let faded = apply_fadeout(&norm, 16);
    assert_eq!(faded[faded.len() - 1], 0);
    let ds = downsample_linear(&faded, 44100, 22050);
    assert_eq!(ds.len(), 64);

    let adpcm = encode_ima_adpcm(&pcm);
    let decoded = decode_ima_adpcm(&adpcm, pcm.len()).unwrap();
    assert_eq!(decoded.len(), pcm.len());
    assert_eq!(decoded[0], pcm[0]);

    let wav = encode_wav_pcm16(&decoded, 22050);
    assert_eq!(&wav[..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    assert_eq!(wav.len(), 44 + decoded.len() * 2);
}

#[test]
fn unit_ibsf_fixture_decode_and_wav_render() {
    let ibsf_path = repo_root().join("assets/audio/bgm-bank.ibsf.bin");
    let raw = fs::read(&ibsf_path).unwrap();
    assert_eq!(&raw[..4], IBSF_MAGIC);
    let zones = decode_ibsf_zones(&raw).unwrap();
    assert_eq!(zones.len(), 28);

    let tmp_dir = std::env::temp_dir().join("ib-soundbank-test-wav");
    let _ = fs::remove_dir_all(&tmp_dir);
    let count = render_ibsf_to_wav_dir(&raw, &tmp_dir).unwrap();
    assert_eq!(count, 28);
    let proc_count = synth_procedural_wav_bank(&tmp_dir.join("proc"), 22050).unwrap();
    assert_eq!(proc_count, 5);
    let _ = fs::remove_dir_all(&tmp_dir);
}

#[test]
fn unit_rejects_malformed_sf2_and_ibsf() {
    assert!(load_sf2(b"NOT_RIFF").is_err());
    assert!(decode_ibsf_zones(b"IBSF").is_err());
    let mut bad_ver = [0u8; 12];
    bad_ver[..4].copy_from_slice(IBSF_MAGIC);
    bad_ver[4..6].copy_from_slice(&(IBSF_VERSION + 1).to_le_bytes());
    assert!(decode_ibsf_zones(&bad_ver).is_err());
    assert!(decode_ima_adpcm(&[0, 0], 10).is_err());
}

#[test]
fn parity_sf2_matches_committed_ibsf_byte_for_byte() {
    let sf2_path = PathBuf::from("/usr/share/sounds/sf2/FluidR3_GM.sf2");
    if !sf2_path.is_file() {
        return;
    }
    let sf2_raw = fs::read(&sf2_path).unwrap();
    let sf2 = load_sf2(&sf2_raw).unwrap();
    let zones = build_curated_zones(&sf2).unwrap();
    let encoded = encode_ibsf(&zones);
    let committed = fs::read(repo_root().join("assets/audio/bgm-bank.ibsf.bin")).unwrap();
    assert_eq!(
        encoded.len(),
        committed.len(),
        "IBSF byte length must match committed asset"
    );
    assert_eq!(
        encoded, committed,
        "IBSF binary must be bit-for-bit identical"
    );
}

#[test]
fn issue_240_downsample_single_sample_and_ibsf_zone_bounds() {
    // len <= 1 and 2 <= len <= ratio must never panic with OOB
    assert_eq!(downsample_linear(&[1234], 48_000, 24_000), vec![1234]);
    assert_eq!(
        downsample_linear(&[100, 200], 48_000, 24_000),
        vec![100, 200]
    );
    assert_eq!(
        downsample_linear(&[100, 200, 300], 48_000, 16_000),
        vec![100, 300]
    );

    let mut bad_offset = vec![0u8; 8 + 32 + 8];
    bad_offset[0..4].copy_from_slice(IBSF_MAGIC);
    bad_offset[4..6].copy_from_slice(&IBSF_VERSION.to_le_bytes());
    bad_offset[6..8].copy_from_slice(&1u16.to_le_bytes());
    bad_offset[8] = 0; // valid kind_id
    bad_offset[16..20].copy_from_slice(&22_050u32.to_le_bytes()); // sr
    bad_offset[20..24].copy_from_slice(&16u32.to_le_bytes()); // num_samples
    bad_offset[32..36].copy_from_slice(&4u32.to_le_bytes()); // data_offset < table_end (40)
    bad_offset[36..40].copy_from_slice(&8u32.to_le_bytes()); // data_bytes
    assert!(decode_ibsf_zones(&bad_offset).is_err());

    let mut bad_kind = bad_offset.clone();
    bad_kind[8] = IBSF_KINDS.len() as u8; // out-of-range kind_id
    bad_kind[32..36].copy_from_slice(&40u32.to_le_bytes()); // valid offset
    assert!(decode_ibsf_zones(&bad_kind).is_err());
}
