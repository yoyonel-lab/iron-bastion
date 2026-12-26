//! Pure-Rust atomic CD poller library for o2switch deployments and RPi4 host telemetry.
//!
//! Provides configuration loading, SHA-256 digesting, Linux host metric collection
//! (`/proc`, `/sys`, `df`), status JSON cache/wire budgeting (`<= 96 KiB`),
//! timeout-enforced subprocess execution, PID lockfiles, and POSIX path/quoting helpers.

#![forbid(unsafe_code)]

use std::env;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value, json};

/// Maximum number of deployment entries retained in `history` inside `cd_status.json`.
pub const HISTORY_MAX: usize = 20;
/// Maximum character length of a full subprocess failure `detail` log tail.
pub const LOG_TAIL_MAX_CHARS: usize = 4096;
/// Maximum character length of per-entry `logTail` strings stored in `history`.
pub const HISTORY_LOG_TAIL_MAX_CHARS: usize = 1024;
/// Maximum serialized UTF-8 byte budget for the remote `cd_status.json` wire payload (96 KiB).
pub const STATUS_MAX_JSON_BYTES: usize = 96 * 1024;

const DEFAULT_REPO: &str = "yoyonel-lab/iron-bastion";
const DEFAULT_WORKFLOW: &str = "ci-cd";
const DEFAULT_SSH_HOST: &str = "o2switch";
const DEFAULT_REMOTE_PUBLIC_HTML: &str = "public_html/iron-bastion";
const DEFAULT_REMOTE_RELEASES_DIR: &str = "iron-bastion-releases";
const DEFAULT_BASE_URL: &str = "https://2026-pydbsrt.fr/iron-bastion/";
const DEFAULT_KEEP_RELEASES: usize = 5;
const DEFAULT_RSYNC_BWLIMIT_KBPS: &str = "20000";
const DEFAULT_HEARTBEAT_INTERVAL_SEC: u64 = 600;
const DEFAULT_CMD_TIMEOUT_SEC: u64 = 300;
const SECONDS_PER_DAY: u64 = 86_400;
const POLLER_SHA_PREFIX_LEN: usize = 12;
const STATUS_SCHEMA_VERSION: u64 = 1;
const CMD_POLL_INTERVAL_MS: u64 = 25;
const HTTP_CURL_MAX_TIME_SEC: &str = "10";

/// Runtime configuration for the CD poller, resolved from environment variables and defaults.
#[derive(Debug, Clone)]
pub struct PollerConfig {
    /// GitHub `owner/name` repository slug polled for green CI runs (`IB_CD_REPO`).
    pub repo: String,
    /// GitHub Actions workflow name required on `main` (`IB_CD_WORKFLOW`).
    pub workflow_name: String,
    /// SSH host alias for the target o2switch server (`IB_CD_SSH_HOST`).
    pub ssh_host: String,
    /// Remote symlink path serving the active webroot (`IB_CD_REMOTE_PUBLIC_HTML`).
    pub remote_public_html: String,
    /// Remote off-webroot directory holding timestamped release folders (`IB_CD_REMOTE_RELEASES_DIR`).
    pub remote_releases_dir: String,
    /// Public HTTPS base URL used for live smoke checks and commit statuses (`IB_CD_BASE_URL`).
    pub base_url: String,
    /// Minimum number of recent release directories retained after pruning (`IB_CD_KEEP_RELEASES`, clamped `>= 1`).
    pub keep_releases: usize,
    /// Bandwidth limit passed to `rsync --bwlimit` in KiB/s (`IB_CD_RSYNC_BWLIMIT_KBPS`).
    pub rsync_bwlimit_kbps: String,
    /// Maximum age in seconds before an idle `"ok"` heartbeat is pushed (`IB_CD_HEARTBEAT_INTERVAL_SEC`).
    pub heartbeat_interval_sec: u64,
    /// Default subprocess timeout in seconds for `gh`, `git`, `ssh`, and `rsync` (`IB_CD_CMD_TIMEOUT_SEC`).
    pub cmd_timeout_sec: u64,
    /// User home directory resolved from `HOME` (falls back to `.`).
    pub home_dir: PathBuf,
    /// Local poller working root (`$HOME/iron-bastion-cd`).
    pub base_dir: PathBuf,
    /// Local shallow git checkout directory (`$HOME/iron-bastion-cd/repo`).
    pub repo_dir: PathBuf,
    /// Persistent state directory (`$HOME/.local/state/iron-bastion-cd`).
    pub state_dir: PathBuf,
    /// File storing the last successfully deployed commit SHA (`last_sha.txt`).
    pub state_file: PathBuf,
    /// Local JSON cache of the last pushed `cd_status.json` payload plus internal `_` keys.
    pub status_cache_file: PathBuf,
    /// Exclusive PID lockfile path (prefers `XDG_RUNTIME_DIR` when available).
    pub lock_file: PathBuf,
}

impl PollerConfig {
    /// Builds a [`PollerConfig`] from `IB_CD_*`, `HOME`, and `XDG_RUNTIME_DIR` environment variables.
    pub fn from_env() -> Self {
        let home_dir = env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        let base_dir = home_dir.join("iron-bastion-cd");
        let repo_dir = base_dir.join("repo");
        let state_dir = home_dir.join(".local/state/iron-bastion-cd");
        let state_file = state_dir.join("last_sha.txt");
        let status_cache_file = state_dir.join("cd_status.json");
        let lock_file = match env::var("XDG_RUNTIME_DIR") {
            Ok(rt) if !rt.is_empty() && Path::new(&rt).is_dir() => {
                PathBuf::from(rt).join("iron-bastion-deploy.lock")
            }
            _ => state_dir.join("deploy.lock"),
        };

        Self {
            repo: env_or("IB_CD_REPO", DEFAULT_REPO),
            workflow_name: env_or("IB_CD_WORKFLOW", DEFAULT_WORKFLOW),
            ssh_host: env_or("IB_CD_SSH_HOST", DEFAULT_SSH_HOST),
            remote_public_html: env_or("IB_CD_REMOTE_PUBLIC_HTML", DEFAULT_REMOTE_PUBLIC_HTML),
            remote_releases_dir: env_or("IB_CD_REMOTE_RELEASES_DIR", DEFAULT_REMOTE_RELEASES_DIR),
            base_url: env_or("IB_CD_BASE_URL", DEFAULT_BASE_URL),
            keep_releases: env::var("IB_CD_KEEP_RELEASES")
                .ok()
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(DEFAULT_KEEP_RELEASES)
                .max(1),
            rsync_bwlimit_kbps: env_or("IB_CD_RSYNC_BWLIMIT_KBPS", DEFAULT_RSYNC_BWLIMIT_KBPS),
            heartbeat_interval_sec: env::var("IB_CD_HEARTBEAT_INTERVAL_SEC")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(DEFAULT_HEARTBEAT_INTERVAL_SEC),
            cmd_timeout_sec: env::var("IB_CD_CMD_TIMEOUT_SEC")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(DEFAULT_CMD_TIMEOUT_SEC),
            home_dir,
            base_dir,
            repo_dir,
            state_dir,
            state_file,
            status_cache_file,
            lock_file,
        }
    }
}

fn env_or(key: &str, default: &str) -> String {
    env::var(key)
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default.to_owned())
}

/// Returns the current Unix timestamp in seconds (or `0` if the system clock precedes `UNIX_EPOCH`).
pub fn now_epoch_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    (year, m as u32, d as u32)
}

/// Formats a Unix timestamp in seconds as an ISO-8601 UTC string (`YYYY-MM-DDTHH:MM:SSZ`).
pub fn format_utc_iso(epoch_sec: u64) -> String {
    let days = (epoch_sec / SECONDS_PER_DAY) as i64;
    let rem = epoch_sec % SECONDS_PER_DAY;
    let h = rem / 3600;
    let m = (rem % 3600) / 60;
    let s = rem % 60;
    let (y, mon, d) = civil_from_days(days);
    format!("{y:04}-{mon:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

/// Formats a Unix timestamp in seconds as a compact release directory ID (`YYYYMMDDTHHMMSSZ`).
pub fn format_release_id(epoch_sec: u64) -> String {
    let days = (epoch_sec / SECONDS_PER_DAY) as i64;
    let rem = epoch_sec % SECONDS_PER_DAY;
    let h = rem / 3600;
    let m = (rem % 3600) / 60;
    let s = rem % 60;
    let (y, mon, d) = civil_from_days(days);
    format!("{y:04}{mon:02}{d:02}T{h:02}{m:02}{s:02}Z")
}

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/// Computes the lowercase 64-character SHA-256 hex digest of `data` in pure Rust (FIPS 180-4).
pub fn sha256_hex(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64) * 8;
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for &chunk in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (dst, &word) in w.iter_mut().zip(chunk.as_chunks::<4>().0) {
            *dst = u32::from_be_bytes(word);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = String::with_capacity(64);
    for word in h {
        use std::fmt::Write;
        let _ = write!(out, "{word:08x}");
    }
    out
}

/// Truncates `text` to at most `max_chars` Unicode scalar values, keeping the trailing tail.
///
/// When truncation occurs and `max_chars` exceeds the prefix length, prepends `...(truncated)\n`.
pub fn cap_tail(text: &str, max_chars: usize) -> String {
    let char_count = text.chars().count();
    if char_count <= max_chars {
        return text.to_owned();
    }
    let prefix = "...(truncated)\n";
    let prefix_chars = prefix.chars().count();
    if max_chars <= prefix_chars {
        return text.chars().skip(char_count - max_chars).collect();
    }
    let keep = max_chars - prefix_chars;
    let tail: String = text.chars().skip(char_count - keep).collect();
    format!("{prefix}{tail}")
}

/// Collects Linux host telemetry (`load1m`, `cpuTempC`, `ramUsedPct`, `diskUsedPct`) near `home_dir`.
///
/// Missing `/proc` or `/sys` entries are silently omitted so non-Linux or container hosts degrade gracefully.
pub fn collect_host_metrics(home_dir: &Path) -> Map<String, Value> {
    let mut metrics = Map::new();

    if let Ok(raw) = fs::read_to_string("/proc/loadavg")
        && let Some(first) = raw.split_whitespace().next()
        && let Ok(val) = first.parse::<f64>()
    {
        metrics.insert("load1m".to_owned(), json!((val * 100.0).round() / 100.0));
    }

    if let Ok(raw) = fs::read_to_string("/sys/class/thermal/thermal_zone0/temp")
        && let Ok(mc) = raw.trim().parse::<f64>()
    {
        let c = ((mc / 1000.0) * 10.0).round() / 10.0;
        metrics.insert("cpuTempC".to_owned(), json!(c));
    }

    if let Ok(raw) = fs::read_to_string("/proc/meminfo") {
        let mut total: Option<f64> = None;
        let mut avail: Option<f64> = None;
        let mut free: Option<f64> = None;
        for line in raw.lines() {
            if let Some((k, v)) = line.split_once(':') {
                let num = v
                    .split_whitespace()
                    .next()
                    .and_then(|s| s.parse::<f64>().ok());
                match k.trim() {
                    "MemTotal" => total = num,
                    "MemAvailable" => avail = num,
                    "MemFree" => free = num,
                    _ => {}
                }
            }
        }
        if let (Some(t), Some(a)) = (total, avail.or(free))
            && t > 0.0
        {
            let pct = (((t - a) / t) * 1000.0).round() / 10.0;
            metrics.insert("ramUsedPct".to_owned(), json!(pct));
        }
    }

    if let Ok(out) = Command::new("df").arg("-Pk").arg(home_dir).output()
        && out.status.success()
    {
        let text = String::from_utf8_lossy(&out.stdout);
        if let Some(line) = text.lines().nth(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() >= 4
                && let (Ok(used), Ok(avail)) = (cols[2].parse::<f64>(), cols[3].parse::<f64>())
                && used + avail > 0.0
            {
                let pct = ((used / (used + avail)) * 1000.0).round() / 10.0;
                metrics.insert("diskUsedPct".to_owned(), json!(pct));
            }
        }
    }

    metrics
}

/// Collects poller runtime metadata (`hostname`, `runtime`, `runtimeVersion`, `pollerSha256`, `heartbeatIntervalSec`).
pub fn collect_poller_meta(heartbeat_interval_sec: u64) -> Map<String, Value> {
    let hostname = fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .or_else(|| env::var("HOSTNAME").ok())
        .unwrap_or_else(|| "unknown".to_owned());

    let sha_short = env::current_exe()
        .ok()
        .and_then(|p| fs::read(p).ok())
        .map(|b| sha256_hex(&b)[..POLLER_SHA_PREFIX_LEN].to_owned())
        .unwrap_or_default();

    let mut meta = Map::new();
    meta.insert("hostname".to_owned(), json!(hostname));
    meta.insert("runtime".to_owned(), json!("rust"));
    meta.insert(
        "runtimeVersion".to_owned(),
        json!(format!("Rust {}", env!("CARGO_PKG_VERSION"))),
    );
    meta.insert("pollerSha256".to_owned(), json!(sha_short));
    meta.insert(
        "heartbeatIntervalSec".to_owned(),
        json!(heartbeat_interval_sec),
    );
    meta
}

/// Loads the local `cd_status.json` cache, returning an empty map if missing or malformed.
pub fn load_status_cache(path: &Path) -> Map<String, Value> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Map::new();
    };
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

/// Atomically writes `payload` as pretty-printed JSON to `path` via a `.json.tmp` sibling file.
///
/// # Errors
///
/// Returns an error message if creating parent directories, encoding JSON, writing the temporary file,
/// or renaming it into place fails.
pub fn save_status_cache(path: &Path, payload: &Map<String, Value>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create {}: {e}", parent.display()))?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(payload)
        .map_err(|e| format!("failed to encode cache JSON: {e}"))?;
    fs::write(&tmp, format!("{text}\n"))
        .map_err(|e| format!("failed to write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| {
        format!(
            "failed to rename {} -> {}: {e}",
            tmp.display(),
            path.display()
        )
    })?;
    Ok(())
}

/// Serializes `payload` as compact single-line JSON with trailing newline, stripping `_`-prefixed internal keys.
pub fn wire_json_text(payload: &Map<String, Value>) -> String {
    let mut wire = Map::new();
    for (k, v) in payload {
        if !k.starts_with('_') {
            wire.insert(k.clone(), v.clone());
        }
    }
    let serialized = serde_json::to_string(&wire).unwrap_or_else(|_| "{}".to_owned());
    format!("{serialized}\n")
}

/// Trims `history` entries so the serialized wire payload stays within [`STATUS_MAX_JSON_BYTES`] (96 KiB).
///
/// First strips `logTail` from oldest history items, then pops oldest entries until under budget.
pub fn enforce_status_byte_budget(payload: &mut Map<String, Value>) {
    if wire_json_text(payload).len() <= STATUS_MAX_JSON_BYTES {
        return;
    }
    let hist_len = payload
        .get("history")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    for idx in (0..hist_len).rev() {
        if let Some(Value::Array(arr)) = payload.get_mut("history")
            && let Some(Value::Object(obj)) = arr.get_mut(idx)
        {
            obj.remove("logTail");
        }
        if wire_json_text(payload).len() <= STATUS_MAX_JSON_BYTES {
            return;
        }
    }
    loop {
        let len = payload
            .get("history")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        if len == 0 || wire_json_text(payload).len() <= STATUS_MAX_JSON_BYTES {
            break;
        }
        if let Some(Value::Array(arr)) = payload.get_mut("history") {
            arr.pop();
        }
    }
}

/// Returns `true` if a status heartbeat should be pushed based on status health or elapsed `interval_sec`.
///
/// Always pushes when `_lastPushEpoch` is missing, previous `status` is not `"ok"`, or elapsed seconds `>= interval_sec`.
pub fn should_send_heartbeat(cache: &Map<String, Value>, now_ts: u64, interval_sec: u64) -> bool {
    let Some(last_sent) = cache.get("_lastPushEpoch").and_then(Value::as_f64) else {
        return true;
    };
    if cache.get("status").and_then(Value::as_str) != Some("ok") {
        return true;
    }
    (now_ts as f64 - last_sent) >= interval_sec as f64
}

/// Parameters passed to [`build_status_payload`] for constructing a `cd_status.json` snapshot.
#[derive(Debug, Clone, Copy)]
pub struct StatusArgs<'a> {
    /// Overall poller status string (`"ok"` or `"error"`).
    pub status: &'a str,
    /// Current Unix timestamp in seconds used for `lastTickUtc`.
    pub epoch_sec: u64,
    /// Configured heartbeat interval in seconds embedded in `poller.heartbeatIntervalSec`.
    pub heartbeat_interval_sec: u64,
    /// Home directory path passed to [`collect_host_metrics`] for disk usage (`df -Pk`).
    pub home_dir: &'a Path,
    /// Latest green GitHub Actions run JSON object, if available.
    pub latest_run: Option<&'a Value>,
    /// Newly completed deployment attempt entry to prepend to `history` (capped at [`HISTORY_MAX`]).
    pub deploy_entry: Option<&'a Map<String, Value>>,
    /// Structured error object recorded in `lastError`; cleared to `null` when `status == "ok"` and omitted.
    pub error_info: Option<&'a Value>,
}

/// Builds the full status JSON map from cached history and current tick telemetry, enforcing [`STATUS_MAX_JSON_BYTES`].
pub fn build_status_payload(
    cache: &Map<String, Value>,
    args: StatusArgs<'_>,
) -> Map<String, Value> {
    let StatusArgs {
        status,
        epoch_sec,
        heartbeat_interval_sec,
        home_dir,
        latest_run,
        deploy_entry,
        error_info,
    } = args;
    let mut history: Vec<Value> = cache
        .get("history")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut last_deploy = cache.get("lastDeploy").cloned().unwrap_or(Value::Null);

    if let Some(entry) = deploy_entry {
        if entry.get("status").and_then(Value::as_str) == Some("ok") {
            last_deploy = Value::Object(entry.clone());
        }
        let mut hist_entry = entry.clone();
        if let Some(tail) = hist_entry.get("logTail").and_then(Value::as_str) {
            hist_entry.insert(
                "logTail".to_owned(),
                Value::String(cap_tail(tail, HISTORY_LOG_TAIL_MAX_CHARS)),
            );
        }
        history.insert(0, Value::Object(hist_entry));
        history.truncate(HISTORY_MAX);
    }

    let last_error = if let Some(err) = error_info {
        err.clone()
    } else if status == "ok" {
        Value::Null
    } else {
        cache.get("lastError").cloned().unwrap_or(Value::Null)
    };

    let mut payload = Map::new();
    payload.insert("schemaVersion".to_owned(), json!(STATUS_SCHEMA_VERSION));
    payload.insert("status".to_owned(), json!(status));
    payload.insert("lastTickUtc".to_owned(), json!(format_utc_iso(epoch_sec)));
    payload.insert(
        "poller".to_owned(),
        Value::Object(collect_poller_meta(heartbeat_interval_sec)),
    );
    payload.insert(
        "host".to_owned(),
        Value::Object(collect_host_metrics(home_dir)),
    );
    payload.insert("lastDeploy".to_owned(), last_deploy);
    payload.insert("lastError".to_owned(), last_error);
    payload.insert("history".to_owned(), Value::Array(history));

    if let Some(run) = latest_run {
        let run_id = run
            .get("id")
            .map(|v| match v {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            })
            .unwrap_or_default();
        let sha = run
            .get("head_sha")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let updated_at = run
            .get("updated_at")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        payload.insert(
            "latestGreenRun".to_owned(),
            json!({
                "runId": run_id,
                "commitSha": sha,
                "updatedAt": updated_at,
            }),
        );
    } else if let Some(prev_green) = cache.get("latestGreenRun")
        && prev_green.is_object()
    {
        payload.insert("latestGreenRun".to_owned(), prev_green.clone());
    }

    enforce_status_byte_budget(&mut payload);
    payload
}

/// Error details returned when a subprocess invoked via [`run_cmd`] fails or times out.
#[derive(Debug)]
pub struct CmdFailure {
    /// Bounded diagnostic log tail (capped at [`LOG_TAIL_MAX_CHARS`]) including command, exit code/timeout, and output.
    pub detail: String,
    /// Single-line summary of the failure suitable for stderr logs and GitHub commit status messages.
    pub short_msg: String,
}

/// Runs `program` with `args`, enforcing `timeout_sec` (clamped `>= 1`s) and optional stdin/stdout capture.
///
/// # Errors
///
/// Returns [`CmdFailure`] if spawning fails, polling/output collection fails, the child exceeds `timeout_sec`
/// (killed via `SIGKILL`), or the process exits with a non-zero status code.
pub fn run_cmd(
    program: &str,
    args: &[&str],
    cwd: Option<&Path>,
    capture: bool,
    timeout_sec: u64,
    input_text: Option<&str>,
) -> Result<String, CmdFailure> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    if input_text.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }

    let mut child = cmd.spawn().map_err(|e| CmdFailure {
        short_msg: format!("{program} spawn error: {e}"),
        detail: format!("cmd: {program} {}\nspawn error: {e}", args.join(" ")),
    })?;

    if let Some(text) = input_text
        && let Some(mut stdin) = child.stdin.take()
    {
        let _ = stdin.write_all(text.as_bytes());
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let (out_tx, out_rx) = mpsc::sync_channel::<Vec<u8>>(1);
    let (err_tx, err_rx) = mpsc::sync_channel::<Vec<u8>>(1);
    let (eof_tx, eof_rx) = mpsc::channel::<()>();
    let eof_out = eof_tx.clone();
    let eof_err = eof_tx;

    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        let _ = out_tx.send(buf);
        drop(eof_out);
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        let _ = err_tx.send(buf);
        drop(eof_err);
    });

    let start = Instant::now();
    let deadline = Duration::from_secs(timeout_sec.max(1));
    let mut timed_out = false;
    let mut status = None;

    if let Err(mpsc::RecvTimeoutError::Timeout) = eof_rx.recv_timeout(deadline) {
        timed_out = true;
        let _ = child.kill();
    }

    if !timed_out {
        let (_park_tx, park_rx) = mpsc::channel::<()>();
        loop {
            match child.try_wait() {
                Ok(Some(st)) => {
                    status = Some(st);
                    break;
                }
                Ok(None) => {
                    let Some(remaining) = deadline.checked_sub(start.elapsed()) else {
                        timed_out = true;
                        let _ = child.kill();
                        break;
                    };
                    let step = remaining.min(Duration::from_millis(CMD_POLL_INTERVAL_MS));
                    let _ = park_rx.recv_timeout(step);
                }
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(CmdFailure {
                        short_msg: format!("{program} wait error: {e}"),
                        detail: format!("cmd: {program} {}\nwait error: {e}", args.join(" ")),
                    });
                }
            }
        }
    }

    let exit_status = match status {
        Some(st) => st,
        None => child.wait().map_err(|e| CmdFailure {
            short_msg: format!("{program} output error: {e}"),
            detail: format!("cmd: {program} {}\noutput error: {e}", args.join(" ")),
        })?,
    };

    let (out_bytes, err_bytes) = if timed_out {
        let drain_grace = Duration::from_millis(200);
        (
            out_rx.recv_timeout(drain_grace).unwrap_or_default(),
            err_rx.recv_timeout(drain_grace).unwrap_or_default(),
        )
    } else {
        let _ = out_handle.join();
        let _ = err_handle.join();
        (
            out_rx.recv().unwrap_or_default(),
            err_rx.recv().unwrap_or_default(),
        )
    };

    let stdout = String::from_utf8_lossy(&out_bytes).into_owned();
    let stderr = String::from_utf8_lossy(&err_bytes).into_owned();

    if !capture {
        if !stdout.is_empty() {
            print!("{stdout}");
        }
        if !stderr.is_empty() {
            eprint!("{stderr}");
        }
    }

    if timed_out {
        let mut parts = vec![
            format!("cmd: {program} {}", args.join(" ")),
            format!("timeout: {timeout_sec}s"),
        ];
        if !stdout.trim().is_empty() {
            parts.push(format!("--- stdout ---\n{}", stdout.trim()));
        }
        if !stderr.trim().is_empty() {
            parts.push(format!("--- stderr ---\n{}", stderr.trim()));
        }
        return Err(CmdFailure {
            short_msg: format!("{program} timed out after {timeout_sec}s"),
            detail: cap_tail(&parts.join("\n"), LOG_TAIL_MAX_CHARS),
        });
    }

    if !exit_status.success() {
        let code = exit_status.code().unwrap_or(-1);
        let mut parts = vec![
            format!("cmd: {program} {}", args.join(" ")),
            format!("returncode: {code}"),
        ];
        if !stdout.trim().is_empty() {
            parts.push(format!("--- stdout ---\n{}", stdout.trim()));
        }
        if !stderr.trim().is_empty() {
            parts.push(format!("--- stderr ---\n{}", stderr.trim()));
        }
        return Err(CmdFailure {
            short_msg: format!("{program} exited with code {code}"),
            detail: cap_tail(&parts.join("\n"), LOG_TAIL_MAX_CHARS),
        });
    }

    Ok(stdout)
}

/// RAII guard for an exclusive PID lockfile; removes the lockfile automatically on drop.
#[derive(Debug)]
pub struct LockGuard {
    path: PathBuf,
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

/// Atomically acquires an exclusive PID lockfile via `O_CREAT | O_EXCL`, reclaiming stale Linux `/proc/<pid>` locks.
///
/// Returns `None` if another live process currently holds the lock or if creation fails after one stale cleanup retry.
pub fn acquire_lock(lock_file: &Path) -> Option<LockGuard> {
    if let Some(parent) = lock_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    for attempt in 0..2 {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(lock_file)
        {
            Ok(mut f) => {
                let _ = writeln!(f, "{}", std::process::id());
                return Some(LockGuard {
                    path: lock_file.to_path_buf(),
                });
            }
            Err(_) if attempt == 0 => {
                // Check for stale PID lockfile (Linux /proc/<pid>)
                if let Ok(pid_str) = fs::read_to_string(lock_file)
                    && let Ok(pid) = pid_str.trim().parse::<u32>()
                    && !Path::new(&format!("/proc/{pid}")).exists()
                {
                    let _ = fs::remove_file(lock_file);
                    continue;
                }
                return None;
            }
            Err(_) => return None,
        }
    }
    None
}

/// Performs an HTTP/HTTPS GET via `curl` (10s timeout) and returns `(status_code, response_body)`.
///
/// # Errors
///
/// Returns an error string if `url` does not start with `http://` or `https://`, if `curl` fails to execute
/// or exits non-zero, or if the trailing HTTP status line cannot be parsed.
pub fn http_status(url: &str) -> Result<(u16, Vec<u8>), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err(format!("Unsupported URL scheme: {url}"));
    }
    let out = Command::new("curl")
        .args([
            "-sS",
            "--max-time",
            HTTP_CURL_MAX_TIME_SEC,
            "-o",
            "-",
            "-w",
            "\n%{http_code}",
            url,
        ])
        .output()
        .map_err(|e| format!("curl exec error on {url}: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("curl failed on {url}: {}", err.trim()));
    }
    let bytes = out.stdout;
    let Some(nl_pos) = bytes.iter().rposition(|&b| b == b'\n') else {
        return Err(format!("unexpected curl output format for {url}"));
    };
    let code_str = String::from_utf8_lossy(&bytes[nl_pos + 1..]);
    let code = code_str
        .trim()
        .parse::<u16>()
        .map_err(|_| format!("invalid HTTP status '{code_str}' for {url}"))?;
    Ok((code, bytes[..nl_pos].to_vec()))
}

/// Quotes `s` using POSIX single-quote escaping safe for remote `ssh` shell commands.
pub fn shell_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for ch in s.chars() {
        if ch == '\'' {
            out.push_str("'\"'\"'");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

/// Computes a relative POSIX path from `start` directory to `target` without touching the filesystem.
pub fn posix_relpath(target: &str, start: &str) -> String {
    let target_parts: Vec<&str> = target
        .split('/')
        .filter(|p| !p.is_empty() && *p != ".")
        .collect();
    let start_parts: Vec<&str> = start
        .split('/')
        .filter(|p| !p.is_empty() && *p != ".")
        .collect();
    let mut common = 0;
    while common < target_parts.len()
        && common < start_parts.len()
        && target_parts[common] == start_parts[common]
    {
        common += 1;
    }
    let mut out = vec![".."; start_parts.len() - common];
    for part in &target_parts[common..] {
        out.push(*part);
    }
    if out.is_empty() {
        ".".to_owned()
    } else {
        out.join("/")
    }
}

/// Atomically writes `content` to `path` via a sibling `.tmp` file and `fs::rename`.
///
/// Ensures parent directories exist before writing so an interrupted write never leaves
/// a partially written target file behind.
pub fn write_file_atomic(path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, content)?;
    fs::rename(&tmp, path)
}
