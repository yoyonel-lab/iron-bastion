//! Integration tests for `ib-poller` status payloads, locking, and POSIX helpers.

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::io::{BufRead, BufReader};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use ib_poller::{
    HISTORY_LOG_TAIL_MAX_CHARS, HISTORY_MAX, STATUS_MAX_JSON_BYTES, StatusArgs, acquire_lock,
    build_status_payload, cap_tail, format_release_id, format_utc_iso, load_status_cache,
    posix_relpath, run_cmd, save_status_cache, sha256_hex, shell_quote, should_send_heartbeat,
    wire_json_text,
};

#[test]
fn unit_sha256_and_utc_formatting() {
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(format_utc_iso(1_765_404_000), "2025-12-10T22:00:00Z");
    assert_eq!(format_release_id(1_765_404_000), "20251210T220000Z");
    assert_eq!(
        posix_relpath("iron-bastion-releases/r1", "public_html"),
        "../iron-bastion-releases/r1"
    );
    assert_eq!(shell_quote("a'b"), "'a'\"'\"'b'");
}

#[test]
fn unit_heartbeat_payload_history_cap_and_byte_budget() {
    let tmp = std::env::temp_dir().join("ib-poller-test");
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).unwrap();
    let cache_path = tmp.join("cd_status.json");

    // 1. Heartbeat gating
    let empty = Map::new();
    assert!(should_send_heartbeat(&empty, 1000, 600));
    let mut ok_recent = Map::new();
    ok_recent.insert("status".into(), json!("ok"));
    ok_recent.insert("_lastPushEpoch".into(), json!(900));
    assert!(!should_send_heartbeat(&ok_recent, 1000, 600));
    ok_recent.insert("_lastPushEpoch".into(), json!(300));
    assert!(should_send_heartbeat(&ok_recent, 1000, 600));
    let mut err_recent = Map::new();
    err_recent.insert("status".into(), json!("error"));
    err_recent.insert("_lastPushEpoch".into(), json!(995));
    assert!(should_send_heartbeat(&err_recent, 1000, 600));

    // 2. Payload + 20-entry history cap + clearing lastError on ok
    let mut cache = Map::new();
    cache.insert("status".into(), json!("error"));
    cache.insert("lastError".into(), json!({ "message": "old" }));
    let hist: Vec<Value> = (0..25)
        .map(|i| json!({ "releaseId": format!("r{i}"), "status": "ok" }))
        .collect();
    cache.insert("history".into(), Value::Array(hist));

    let mut entry = Map::new();
    entry.insert("releaseId".into(), json!("rNew"));
    entry.insert("version".into(), json!("0.24.0"));
    entry.insert("commitSha".into(), json!("abc1234"));
    entry.insert("status".into(), json!("ok"));
    entry.insert("logTail".into(), json!("X".repeat(2500)));

    let green = json!({ "id": 42, "head_sha": "abc1234", "updated_at": "2026-12-19T16:00:00Z" });
    let mut payload = build_status_payload(
        &cache,
        StatusArgs {
            status: "ok",
            epoch_sec: 1_765_404_000,
            heartbeat_interval_sec: 600,
            home_dir: &tmp,
            latest_run: Some(&green),
            deploy_entry: Some(&entry),
            error_info: None,
        },
    );
    assert_eq!(payload.get("schemaVersion").unwrap(), &json!(1));
    assert_eq!(payload.get("status").unwrap(), &json!("ok"));
    assert_eq!(payload.get("lastError").unwrap(), &Value::Null);
    let out_hist = payload.get("history").unwrap().as_array().unwrap();
    assert_eq!(out_hist.len(), HISTORY_MAX);
    assert_eq!(out_hist[0]["releaseId"], json!("rNew"));
    assert!(out_hist[0]["logTail"].as_str().unwrap().chars().count() <= HISTORY_LOG_TAIL_MAX_CHARS);

    // 3. Wire strip _lastPushEpoch + cache roundtrip
    payload.insert("_lastPushEpoch".into(), json!(1_765_404_000));
    let wire = wire_json_text(&payload);
    assert!(!wire.contains("_lastPushEpoch"));
    save_status_cache(&cache_path, &payload).unwrap();
    let loaded = load_status_cache(&cache_path);
    assert_eq!(loaded.get("_lastPushEpoch").unwrap(), &json!(1_765_404_000));

    // 4. Byte budget cap <= 96 KiB
    let mut huge_cache = Map::new();
    let huge_hist: Vec<Value> = (0..20)
        .map(|_| json!({ "status": "error", "errorMessage": "Z".repeat(8000), "logTail": "L".repeat(1024) }))
        .collect();
    huge_cache.insert("history".into(), Value::Array(huge_hist));
    let trimmed = build_status_payload(
        &huge_cache,
        StatusArgs {
            status: "ok",
            epoch_sec: 1_765_404_000,
            heartbeat_interval_sec: 600,
            home_dir: &tmp,
            latest_run: None,
            deploy_entry: None,
            error_info: None,
        },
    );
    assert!(wire_json_text(&trimmed).len() <= STATUS_MAX_JSON_BYTES);
    assert!(trimmed["history"].as_array().unwrap().len() < 20);

    // 5. Tail cap & lockfile guard
    let capped = cap_tail(&"A".repeat(5000), 1024);
    assert!(capped.starts_with("...(truncated)\n"));
    assert!(capped.chars().count() <= 1024);

    let lock_path = PathBuf::from(&tmp).join("deploy.lock");
    {
        let _g1 = acquire_lock(&lock_path).unwrap();
        assert!(acquire_lock(&lock_path).is_none());
    }
    assert!(acquire_lock(&lock_path).is_some());

    // 6. run_cmd captures stderr on failure
    let fail = run_cmd(
        "sh",
        &["-c", "echo boom_err >&2; exit 2"],
        None,
        true,
        5,
        None,
    )
    .unwrap_err();
    assert!(fail.detail.contains("returncode: 2"));
    assert!(fail.detail.contains("boom_err"));

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn issue_240_write_file_atomic_overwrites_and_preserves_on_error() {
    let tmp = std::env::temp_dir().join(format!("ib-poller-atomic-{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    let target = tmp.join("last_sha.txt");

    ib_poller::write_file_atomic(&target, "sha_old\n").unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "sha_old\n");
    assert!(!target.with_extension("tmp").exists());

    ib_poller::write_file_atomic(&target, "sha_new\n").unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "sha_new\n");

    // Failing write into a directory-named target preserves existing directory / returns Err
    let dir_target = tmp.join("cannot_rename_over_dir");
    fs::create_dir_all(&dir_target).unwrap();
    assert!(ib_poller::write_file_atomic(&dir_target, "bad\n").is_err());

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn lot4_run_cmd_drains_large_stdout_fast_and_enforces_timeout() {
    // 1. >128 KiB stdout must drain concurrently without 64 KiB OS pipe deadlock
    let t0 = Instant::now();
    let big = run_cmd(
        "sh",
        &["-c", "head -c 131072 /dev/zero | tr '\\0' 'A'"],
        None,
        true,
        10,
        None,
    )
    .unwrap();
    assert_eq!(big.len(), 131_072);
    assert!(t0.elapsed() < Duration::from_secs(5));

    // 2. Fast trivial command wakes via pipe EOF immediately (no 25ms sleep polling floor)
    let t_fast = Instant::now();
    let ok = run_cmd("sh", &["-c", "printf fast_ok"], None, true, 5, None).unwrap();
    assert_eq!(ok, "fast_ok");
    assert!(t_fast.elapsed() < Duration::from_secs(2));

    // 3. Hanging subprocess hits 1s timeout cleanly and returns CmdFailure
    let t_to = Instant::now();
    let err = run_cmd("sh", &["-c", "exec sleep 30"], None, true, 1, None).unwrap_err();
    assert!(err.short_msg.contains("timed out after 1s"));
    assert!(t_to.elapsed() < Duration::from_secs(4));
}

#[test]
fn lot4_daemon_exits_cleanly_on_sigterm_interrupting_interval_wait() {
    let tmp = std::env::temp_dir().join(format!("ib-poller-sigterm-{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    let bin_dir = tmp.join("bin");
    let runtime_dir = tmp.join("run");
    fs::create_dir_all(&bin_dir).unwrap();
    fs::create_dir_all(&runtime_dir).unwrap();

    // Stub gh (fails immediately -> emits POLL ERROR) and ssh (succeeds -> writes cd_status.json)
    let write_stub = |name: &str, body: &str| {
        let p = bin_dir.join(name);
        fs::write(&p, body).unwrap();
        let mut perms = fs::metadata(&p).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&p, perms).unwrap();
    };
    write_stub("gh", "#!/bin/sh\nexit 1\n");
    write_stub("ssh", "#!/bin/sh\ncat >/dev/null\nexit 0\n");

    let base_path = std::env::var("PATH").unwrap_or_default();
    let path_env = format!("{}:{base_path}", bin_dir.display());
    let mut child = Command::new(env!("CARGO_BIN_EXE_ib-poller"))
        .args(["--daemon", "--interval", "30"])
        .env("HOME", &tmp)
        .env("XDG_RUNTIME_DIR", &runtime_dir)
        .env("PATH", path_env)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();

    let stderr = child.stderr.take().unwrap();
    let mut reader = BufReader::new(stderr);
    let mut first_line = String::new();
    let n = reader.read_line(&mut first_line).unwrap();
    assert!(
        n > 0 && first_line.contains("POLL ERROR"),
        "got: {first_line}"
    );

    // Wait until tick 1 finishes writing cd_status.json & releases lock -> daemon is now sleeping 30s
    let status_file = tmp.join(".local/state/iron-bastion-cd/cd_status.json");
    let lock_file = runtime_dir.join("iron-bastion-deploy.lock");
    let (_tx, rx) = mpsc::channel::<()>();
    let wait_start = Instant::now();
    while (!status_file.exists() || lock_file.exists())
        && wait_start.elapsed() < Duration::from_secs(5)
    {
        let _ = rx.recv_timeout(Duration::from_millis(10));
    }
    assert!(status_file.exists(), "tick 1 did not emit cd_status.json");

    // Send real SIGTERM; graceful handler must interrupt 30s wait immediately and exit 0
    let t_term = Instant::now();
    let kill_status = Command::new("kill")
        .args(["-TERM", &child.id().to_string()])
        .status()
        .unwrap();
    assert!(kill_status.success());

    let exit_status = child.wait().unwrap();
    let shutdown_elapsed = t_term.elapsed();
    assert_eq!(
        exit_status.code(),
        Some(0),
        "expected clean ExitCode::SUCCESS on SIGTERM, got {exit_status:?}"
    );
    assert!(
        shutdown_elapsed < Duration::from_secs(2),
        "SIGTERM took too long ({shutdown_elapsed:?}) — interval wait was not interrupted"
    );
    assert!(!lock_file.exists(), "lockfile leaked after SIGTERM");

    let _ = fs::remove_dir_all(&tmp);
}
