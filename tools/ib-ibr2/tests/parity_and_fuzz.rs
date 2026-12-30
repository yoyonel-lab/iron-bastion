//! Integration parity and fuzz/corruption tests for `ib-ibr2`.

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::Command;

use flate2::Compression;
use flate2::write::GzEncoder;
use serde_json::{Map, Value};

use ib_ibr2::{
    DecodedReplay, IBR2_HEADER_BYTES, IBR2_MAGIC, IBR2_MAX_DECOMPRESSED_BYTES, IBR2_MAX_TICKS,
    IBR2_TICK_HZ, IBR2_VERSION, Ibr2Error, SECTOR_CHECKPOINT_BYTES, SECTOR_CHECKPOINT_MAGIC,
    analyze_replay, compute_crc32, decode_replay_binary, decode_sector_checkpoint,
    encode_replay_binary, format_short_summary, hash_build_tag, inspect_replay,
    scan_lifecycle_flags, unpack_ibr2_bytes,
};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .expect("workspace lives at <repo>/tools/ib-ibr2")
        .to_path_buf()
}

fn fixture_paths() -> Vec<(&'static str, PathBuf)> {
    let root = repo_root();
    ["campaign", "sector1", "sector2", "sector3"]
        .into_iter()
        .map(|name| (name, root.join("replays").join(format!("{name}.ibr2"))))
        .collect()
}

fn assert_close(a: f64, b: f64, eps: f64, label: &str) {
    assert!(
        (a - b).abs() <= eps,
        "{label}: rust={a} vs js={b} (diff={}, eps={eps})",
        (a - b).abs()
    );
}

#[test]
fn unit_crc32_and_hash_build_tag_match_spec() {
    assert_eq!(compute_crc32(b"123456789"), 0xcbf4_3926);
    assert_eq!(compute_crc32(b""), 0x0000_0000);
    assert_eq!(hash_build_tag(""), 0);
    // FNV-1a 32-bit of "st4d-ref" (verified against replays/campaign.ibr2 header)
    assert_eq!(hash_build_tag("st4d-ref"), 0x7625_bbba);
}

#[test]
fn unit_roundtrip_delta16_extremes_and_strict_encoder_guards() {
    let mut meta = Map::new();
    // Unsorted keys + float value to verify semantic roundtrip integrity
    meta.insert("zRatio".to_owned(), serde_json::json!(1.5));
    meta.insert(
        "buildVersion".to_owned(),
        Value::String("0.26.0".to_owned()),
    );
    meta.insert(
        "commitShort".to_owned(),
        Value::String("abc1234".to_owned()),
    );
    let rec = DecodedReplay {
        version: IBR2_VERSION,
        header_flags: 0x05, // MOBILE_DEBRIS | FIXED_VISUAL_STEP
        seed: 0xdead_beef,
        start_level: 2,
        tick_hz: IBR2_TICK_HZ,
        total_ticks: 6,
        build_hash: hash_build_tag("abc1234"),
        meta_len: 0,
        crc32: 0,
        debris_budget_mode: "mobile",
        jump_to_boss: false,
        fixed_visual_step: true,
        meta,
        sx: vec![0, i16::MAX, i16::MIN, -1, 32_767, -32_767],
        sy: vec![-32_768, 32_767, 0, 1234, -1234, 0],
        boost: vec![0, 1, 128, 255, 0, 42],
        brake: vec![255, 0, 0, 10, 20, 30],
        flags: vec![0x0001, 0x0040, 0x0400, 0x0200, 0x0640, 0x0fff],
    };

    let raw = encode_replay_binary(&rec).expect("encode valid replay");
    let dec = decode_replay_binary(&raw).expect("decode valid replay");
    assert_eq!(dec.seed, rec.seed);
    assert_eq!(dec.start_level, 2);
    assert_eq!(dec.debris_budget_mode, "mobile");
    assert!(!dec.jump_to_boss);
    assert!(dec.fixed_visual_step);
    assert_eq!(dec.meta.get("zRatio").and_then(Value::as_f64), Some(1.5));
    assert_eq!(dec.sx, rec.sx);
    assert_eq!(dec.sy, rec.sy);
    assert_eq!(dec.boost, rec.boost);
    assert_eq!(dec.brake, rec.brake);
    assert_eq!(dec.flags, rec.flags);

    // Strict encoder rejects invalid header invariants (matches decoder policy)
    let mut s4_rec = rec.clone();
    s4_rec.start_level = 4;
    let s4_raw = encode_replay_binary(&s4_rec).expect("start_level=4 must encode");
    let s4_dec = decode_replay_binary(&s4_raw).expect("start_level=4 must decode");
    assert_eq!(s4_dec.start_level, 4);

    let mut bad_level = rec.clone();
    bad_level.start_level = 5;
    assert!(matches!(
        encode_replay_binary(&bad_level),
        Err(Ibr2Error::InvalidStartLevel { got: 5 })
    ));
    let mut bad_hz = rec.clone();
    bad_hz.tick_hz = 120;
    assert!(matches!(
        encode_replay_binary(&bad_hz),
        Err(Ibr2Error::InvalidTickHz { got: 120 })
    ));
    let mut bad_flags = rec.clone();
    bad_flags.header_flags = 0x80;
    assert!(matches!(
        encode_replay_binary(&bad_flags),
        Err(Ibr2Error::InvalidHeaderFlags { got: 0x80 })
    ));

    let lc = scan_lifecycle_flags(&dec.flags);
    assert_eq!(lc.skip_ticks, 3); // 0x0040, 0x0640, 0x0fff
    assert_eq!(lc.debug_jump_ticks, 3); // 0x0400, 0x0640, 0x0fff
    assert_eq!(lc.retry_ticks, 3); // 0x0200, 0x0640, 0x0fff
}

#[test]
fn parity_all_four_real_fixtures_field_by_field_against_node() {
    let root = repo_root();
    let bin_path = env!("CARGO_BIN_EXE_ib-ibr2");

    for (name, path) in fixture_paths() {
        let packed = fs::read(&path).expect("read fixture .ibr2");
        let unpacked = unpack_ibr2_bytes(&packed).expect("unpack fixture");
        let rust_analysis =
            analyze_replay(&unpacked, "file", &format!("replays/{name}.ibr2")).expect("analyze");

        // Run Node SSOT `unpackIbr2Bytes` + `analyzeIbr2Replay`
        let js_snippet = r#"
import fs from 'node:fs';
import { unpackIbr2Bytes } from './scripts/lib/leveldb_ibr2.mjs';
import { analyzeIbr2Replay } from './scripts/lib/ibr2_domain_analysis.mjs';
import { scanReplayLifecycleFlags } from './src/core/replayFormat.js';
const p = process.argv[1];
const packed = fs.readFileSync(p);
const u = unpackIbr2Bytes(packed);
const a = analyzeIbr2Replay({ ...u, packedBytes: packed.byteLength, source: 'file', sourcePath: p });
a.telemetry.lifecycle = scanReplayLifecycleFlags(u.decoded.flags, u.decoded.totalTicks);
console.log(JSON.stringify(a));
"#;
        let node_out = Command::new("node")
            .current_dir(&root)
            .args([
                "--input-type=module",
                "-e",
                js_snippet,
                &format!("replays/{name}.ibr2"),
            ])
            .output()
            .expect("spawn node SSOT");
        assert!(
            node_out.status.success(),
            "node SSOT failed for {name}: {}",
            String::from_utf8_lossy(&node_out.stderr)
        );
        let js: Value = serde_json::from_slice(&node_out.stdout).expect("parse node analysis JSON");

        // Compare CLI `--json` output directly against Node SSOT
        let cli_out = Command::new(bin_path)
            .current_dir(&root)
            .args(["--json", &format!("replays/{name}.ibr2")])
            .output()
            .expect("spawn ib-ibr2 --json");
        assert!(
            cli_out.status.success(),
            "ib-ibr2 --json failed for {name}: {}",
            String::from_utf8_lossy(&cli_out.stderr)
        );
        let rs: Value = serde_json::from_slice(&cli_out.stdout).expect("parse ib-ibr2 JSON");

        // Header exact parity
        for key in [
            "magic",
            "version",
            "seed",
            "seedHex",
            "startLevel",
            "sectorName",
            "tickHz",
            "totalTicks",
            "duration",
            "buildHash",
            "buildHashHex",
            "debrisBudgetMode",
            "jumpToBoss",
            "fixedVisualStep",
        ] {
            assert_eq!(rs["header"][key], js["header"][key], "{name} header.{key}");
        }
        assert_close(
            rs["header"]["durationSec"].as_f64().unwrap(),
            js["header"]["durationSec"].as_f64().unwrap(),
            1e-12,
            &format!("{name} durationSec"),
        );

        // Meta exact parity
        for key in [
            "buildVersion",
            "commitShort",
            "recordedAt",
            "inputDevice",
            "finalScore",
            "endFsm",
        ] {
            assert_eq!(rs["meta"][key], js["meta"][key], "{name} meta.{key}");
        }

        // Storage exact parity
        for key in [
            "packedBytes",
            "rawBytes",
            "headerBytes",
            "metaBytes",
            "soaBytes",
            "wasGzip",
        ] {
            assert_eq!(
                rs["storage"][key], js["storage"][key],
                "{name} storage.{key}"
            );
        }
        assert_eq!(
            rs["storage"]["crc32"], js["storage"]["crc32"],
            "{name} crc32"
        );

        // Telemetry counts & lifecycle exact parity
        assert_eq!(
            rs["telemetry"]["counts"], js["telemetry"]["counts"],
            "{name} telemetry.counts"
        );
        assert_eq!(
            rs["telemetry"]["lifecycle"], js["telemetry"]["lifecycle"],
            "{name} telemetry.lifecycle"
        );
        for key in [
            "firePct",
            "autoFirePct",
            "lockPct",
            "boostPct",
            "brakePct",
            "bankLPct",
            "bankRPct",
            "cancelInputsPct",
        ] {
            assert_close(
                rs["telemetry"][key].as_f64().unwrap(),
                js["telemetry"][key].as_f64().unwrap(),
                1e-12,
                &format!("{name} telemetry.{key}"),
            );
        }
        assert_eq!(
            rs["telemetry"]["stick"]["peakSpeedTick"], js["telemetry"]["stick"]["peakSpeedTick"],
            "{name} peakSpeedTick"
        );
        for key in ["peakSpeed", "peakSpeedX", "peakSpeedY"] {
            assert_close(
                rs["telemetry"]["stick"][key].as_f64().unwrap(),
                js["telemetry"]["stick"][key].as_f64().unwrap(),
                1e-10,
                &format!("{name} stick.{key}"),
            );
        }
        for axis in ["steerX", "steerY"] {
            for stat in ["min", "max", "rms"] {
                assert_close(
                    rs["telemetry"]["stick"][axis][stat].as_f64().unwrap(),
                    js["telemetry"]["stick"][axis][stat].as_f64().unwrap(),
                    1e-12,
                    &format!("{name} stick.{axis}.{stat}"),
                );
            }
        }

        // Checkpoints exact parity
        let rs_cps = rs["checkpoints"].as_array().unwrap();
        let js_cps = js["checkpoints"].as_array().unwrap();
        assert_eq!(rs_cps.len(), js_cps.len(), "{name} checkpoints len");
        for (idx, (rc, jc)) in rs_cps.iter().zip(js_cps.iter()).enumerate() {
            for key in [
                "sector",
                "level",
                "sectorName",
                "tick",
                "timestamp",
                "fsmState",
                "score",
                "minShield",
                "bombs",
                "weaponTier",
                "detachedMask",
            ] {
                assert_eq!(rc[key], jc[key], "{name} cp[{idx}].{key}");
            }
            assert_eq!(
                rc["bgmTrackKey"], jc["bgm"]["trackKey"],
                "{name} cp[{idx}].bgm"
            );
            assert_eq!(
                rc["rngHex"], jc["prng"]["rngHex"],
                "{name} cp[{idx}].rngHex"
            );
            assert_eq!(
                rc["vfxRngHex"], jc["prng"]["vfxRngHex"],
                "{name} cp[{idx}].vfxRngHex"
            );
            assert_eq!(
                rc["enemiesKilled"], jc["runStats"]["enemiesKilled"],
                "{name} cp[{idx}].enemiesKilled"
            );
            assert_eq!(
                rc["enemiesSpawned"], jc["runStats"]["enemiesSpawned"],
                "{name} cp[{idx}].enemiesSpawned"
            );
        }

        // Human summary line-by-line parity with `node scripts/inspect_ibr2.mjs --view none`
        let tmp_dir = std::env::temp_dir().join(format!("ib-ibr2-parity-{name}"));
        let inspect_out = Command::new("node")
            .current_dir(&root)
            .args([
                "scripts/inspect_ibr2.mjs",
                "--file",
                &format!("replays/{name}.ibr2"),
                "--view",
                "none",
                "--out-dir",
                &tmp_dir.to_string_lossy(),
            ])
            .output()
            .expect("spawn inspect_ibr2.mjs");
        assert!(inspect_out.status.success());
        let js_summary = String::from_utf8_lossy(&inspect_out.stdout);
        let rs_summary = format_short_summary(&rust_analysis);
        let js_lines: Vec<&str> = js_summary.lines().take(5).collect();
        let rs_lines: Vec<&str> = rs_summary.lines().take(5).collect();
        assert_eq!(
            rs_lines, js_lines,
            "{name} summary first 5 lines must match inspect_ibr2.mjs verbatim"
        );
    }
}

#[test]
fn corruption_truncation_bitflip_and_header_guards_never_panic() {
    let (_, s1_path) = &fixture_paths()[1];
    let packed = fs::read(s1_path).expect("read sector1.ibr2");
    let unpacked = unpack_ibr2_bytes(&packed).expect("unpack sector1");
    let raw = &unpacked.raw;

    // 1. Every prefix truncation of raw header & sampled payload offsets must cleanly return Err
    for cut in 0..=IBR2_HEADER_BYTES {
        assert!(decode_replay_binary(&raw[..cut]).is_err());
    }
    for step in [1, 7, 64, 512, 4096, raw.len() - 1] {
        assert!(decode_replay_binary(&raw[..step]).is_err());
    }

    // 2. Single-bit flips across all 4 fixtures: every payload byte is covered by CRC32
    //    and every header byte is strictly validated or length/CRC-coupled, so flips must fail.
    for (name, path) in fixture_paths() {
        let fix_unpacked =
            unpack_ibr2_bytes(&fs::read(&path).expect("read fixture")).expect("unpack");
        let fix_raw = &fix_unpacked.raw;
        for pos in (0..fix_raw.len()).step_by(251) {
            let mut mutated = fix_raw.clone();
            mutated[pos] ^= 0x01;
            assert!(
                decode_replay_binary(&mutated).is_err(),
                "{name}: bit flip at offset {pos} must be rejected"
            );
        }
    }

    // 3. Explicit header invariant rejections
    let mut bad = raw.clone();
    bad[0] ^= 0xff;
    assert!(matches!(
        decode_replay_binary(&bad),
        Err(Ibr2Error::InvalidMagic { .. })
    ));

    let mut bad = raw.clone();
    bad[4] = 99;
    assert!(matches!(
        decode_replay_binary(&bad),
        Err(Ibr2Error::UnsupportedVersion { got: 99 })
    ));

    let mut bad = raw.clone();
    bad[5] = 0x80;
    assert!(matches!(
        decode_replay_binary(&bad),
        Err(Ibr2Error::InvalidHeaderFlags { got: 0x80 })
    ));

    let mut bad = raw.clone();
    bad[6] = 5;
    assert!(matches!(
        decode_replay_binary(&bad),
        Err(Ibr2Error::InvalidStartLevel { got: 5 })
    ));

    let mut bad = raw.clone();
    bad[7] = 120;
    assert!(matches!(
        decode_replay_binary(&bad),
        Err(Ibr2Error::InvalidTickHz { got: 120 })
    ));

    let mut bad = raw.clone();
    bad[28] = 1;
    assert!(matches!(
        decode_replay_binary(&bad),
        Err(Ibr2Error::InvalidReserved { got: 1 })
    ));

    let mut bad = raw.clone();
    bad[12..16].copy_from_slice(&(IBR2_MAX_TICKS + 1).to_le_bytes());
    assert!(matches!(
        decode_replay_binary(&bad),
        Err(Ibr2Error::TotalTicksOutOfBounds { .. })
    ));
}

#[test]
fn gzip_zip_bomb_and_corrupt_streams_rejected_bounded() {
    // Craft a 17 MiB zero-filled gzip bomb (~17 KB compressed, > 16 MiB decompressed)
    let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
    let zeros = vec![0u8; 1024 * 1024];
    for _ in 0..17 {
        enc.write_all(&zeros).expect("write zeros");
    }
    let bomb = enc.finish().expect("finish gzip");
    assert!(bomb.len() < 128 * 1024, "bomb should compress small");
    let err = unpack_ibr2_bytes(&bomb).expect_err("zip bomb must be rejected");
    assert!(matches!(
        err,
        Ibr2Error::PayloadTooLarge {
            limit: IBR2_MAX_DECOMPRESSED_BYTES
        }
    ));

    // Truncated/corrupt gzip header
    assert!(unpack_ibr2_bytes(&[0x1f, 0x8b, 0x08, 0x00]).is_err());
    assert!(unpack_ibr2_bytes(&[0x1f, 0x8b, 0xff, 0xff, 0xde, 0xad]).is_err());
}

#[test]
fn meta_sanitization_and_depth_limits_match_js_ssot() {
    let build_raw_with_meta = |meta_bytes: &[u8]| -> Vec<u8> {
        let mut out = vec![0u8; IBR2_HEADER_BYTES + meta_bytes.len()];
        out[IBR2_HEADER_BYTES..].copy_from_slice(meta_bytes);
        let crc = compute_crc32(&out[IBR2_HEADER_BYTES..]);
        out[0..4].copy_from_slice(&IBR2_MAGIC.to_le_bytes());
        out[4] = IBR2_VERSION;
        out[5] = 0;
        out[6] = 1;
        out[7] = IBR2_TICK_HZ;
        out[8..12].copy_from_slice(&1u32.to_le_bytes());
        out[12..16].copy_from_slice(&0u32.to_le_bytes());
        out[20..24].copy_from_slice(&(meta_bytes.len() as u32).to_le_bytes());
        out[24..28].copy_from_slice(&crc.to_le_bytes());
        out
    };

    // Dangerous keys stripped
    let raw = build_raw_with_meta(
        br#"{"__proto__":{"polluted":true},"constructor":{},"prototype":1,"ok":42}"#,
    );
    let dec = decode_replay_binary(&raw).expect("dangerous keys stripped cleanly");
    assert!(!dec.meta.contains_key("__proto__"));
    assert!(!dec.meta.contains_key("constructor"));
    assert!(!dec.meta.contains_key("prototype"));
    assert_eq!(dec.meta.get("ok").and_then(Value::as_i64), Some(42));

    // Nesting depth > 6 rejected
    let deep = build_raw_with_meta(br#"{"a":{"b":{"c":{"d":{"e":{"f":{"g":1}}}}}}}"#);
    assert!(matches!(
        decode_replay_binary(&deep),
        Err(Ibr2Error::MetaDepthExceeded)
    ));

    // Non-object root JSON rejected
    let arr = build_raw_with_meta(br#"[1,2,3]"#);
    assert!(matches!(
        decode_replay_binary(&arr),
        Err(Ibr2Error::MetaNotObject)
    ));

    // Invalid UTF-8 rejected
    let bad_utf8 = build_raw_with_meta(&[0x7b, 0xff, 0xfe, 0x7d]);
    assert!(matches!(
        decode_replay_binary(&bad_utf8),
        Err(Ibr2Error::InvalidMetaUtf8(_))
    ));
}

#[test]
fn checkpoint_nan_oob_and_non_monotonic_rejected() {
    let mut cp = [0u8; SECTOR_CHECKPOINT_BYTES];
    cp[0] = SECTOR_CHECKPOINT_MAGIC;
    cp[1] = 2;
    cp[2] = 0;
    cp[4] = 1;
    // Inject NaN into simTime (offset 24)
    cp[24..32].copy_from_slice(&f64::NAN.to_le_bytes());
    assert!(decode_sector_checkpoint("2", &cp).is_err());

    // Inject +Inf into shield (offset 88)
    cp[24..32].copy_from_slice(&10.0f64.to_le_bytes());
    cp[88..92].copy_from_slice(&f32::INFINITY.to_le_bytes());
    assert!(decode_sector_checkpoint("2", &cp).is_err());

    // Swap S2 and S3 checkpoints on real campaign replay -> NonMonotonicCheckpoint
    let (_, camp_path) = &fixture_paths()[0];
    let packed = fs::read(camp_path).expect("read campaign.ibr2");
    let mut unpacked = unpack_ibr2_bytes(&packed).expect("unpack campaign");
    if let Some(Value::Object(cps)) = unpacked.decoded.meta.get_mut("sectorCheckpoints") {
        let s2 = cps.get("2").cloned().unwrap();
        let s3 = cps.get("3").cloned().unwrap();
        cps.insert("2".to_owned(), s3);
        cps.insert("3".to_owned(), s2);
    }
    let err = analyze_replay(&unpacked, "file", "swapped.ibr2")
        .expect_err("swapped checkpoints must fail strict monotonicity check");
    assert!(matches!(err, Ibr2Error::NonMonotonicCheckpoint { .. }));

    // Inspector mode (`inspect_replay` / `--summary` / `--json`) stays tolerant like Node:
    // keeps valid S2 entry and reports S3 monotonicity issue in `checkpoint_errors` (exit 0).
    let inspected = inspect_replay(&unpacked, "file", "swapped.ibr2")
        .expect("tolerant inspector must not abort on non-monotonic checkpoint");
    assert_eq!(inspected.checkpoints.len(), 1);
    assert_eq!(inspected.checkpoint_errors.len(), 1);
    assert_eq!(inspected.checkpoint_errors[0].sector, "3");

    // CLI contract: `--check` fails (exit 1) while `--json` succeeds (exit 0) with checkpointErrors
    let bin_path = env!("CARGO_BIN_EXE_ib-ibr2");
    let raw_corrupt = encode_replay_binary(&unpacked.decoded).expect("re-encode swapped");
    let tmp_file = std::env::temp_dir().join("ib-ibr2-swapped-cp.ibr2");
    fs::write(&tmp_file, &raw_corrupt).expect("write temp corrupt replay");
    let check_out = Command::new(bin_path)
        .args(["--check", &tmp_file.to_string_lossy()])
        .output()
        .expect("run ib-ibr2 --check");
    assert!(!check_out.status.success(), "--check must exit non-zero");
    let json_out = Command::new(bin_path)
        .args(["--json", &tmp_file.to_string_lossy()])
        .output()
        .expect("run ib-ibr2 --json");
    assert!(json_out.status.success(), "--json inspector must exit 0");
    let parsed: Value = serde_json::from_slice(&json_out.stdout).expect("parse inspector JSON");
    assert_eq!(parsed["checkpointErrors"].as_array().map(Vec::len), Some(1));
    let _ = fs::remove_file(&tmp_file);
}

#[test]
fn robustness_500_deterministic_random_buffers_never_panic() {
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let mut next_u64 = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };

    for i in 0..500usize {
        let len = (next_u64() as usize) % 256;
        let mut buf = Vec::with_capacity(len);
        for _ in 0..len {
            buf.push((next_u64() & 0xff) as u8);
        }
        // Occasionally stamp IBR2 or gzip magic prefix to stress deeper branches
        if i % 3 == 0 && buf.len() >= 4 {
            buf[0..4].copy_from_slice(&IBR2_MAGIC.to_le_bytes());
        } else if i % 3 == 1 && buf.len() >= 2 {
            buf[0] = 0x1f;
            buf[1] = 0x8b;
        }
        let _ = unpack_ibr2_bytes(&buf);
    }
}

#[test]
fn issue_240_encode_rejects_oversized_channel_and_reports_actual_len() {
    let rec = DecodedReplay {
        version: IBR2_VERSION,
        header_flags: 0,
        seed: 1,
        start_level: 1,
        tick_hz: IBR2_TICK_HZ,
        total_ticks: 2,
        build_hash: 0,
        meta_len: 0,
        crc32: 0,
        debris_budget_mode: "desktop",
        jump_to_boss: false,
        fixed_visual_step: false,
        meta: Map::new(),
        sx: vec![0, 0],
        sy: vec![0, 0, 0], // length 3 != expected 2
        boost: vec![0, 0],
        brake: vec![0, 0],
        flags: vec![0, 0],
    };
    let err = encode_replay_binary(&rec).unwrap_err();
    assert!(matches!(
        err,
        Ibr2Error::LengthMismatch {
            got: 3,
            expected: 2
        }
    ));
}
