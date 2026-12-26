//! Pure-Rust atomic CD poller CLI and RPi4 status daemon for Iron Bastion.
//!
//! Polls GitHub Actions for completed green `main` runs, downloads CI artifacts,
//! deploys releases atomically over SSH/`rsync` to an off-webroot directory on o2switch,
//! runs live HTTP smoke checks with automatic symlink rollback on failure,
//! and pushes `cd_status.json` (`0600`, off-webroot `iron-bastion-data/`) heartbeats.

#![forbid(unsafe_code)]

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use ib_poller::{
    CmdFailure, PollerConfig, StatusArgs, acquire_lock, build_status_payload, format_release_id,
    format_utc_iso, http_status, load_status_cache, now_epoch_sec, posix_relpath, run_cmd,
    save_status_cache, shell_quote, should_send_heartbeat, wire_json_text, write_file_atomic,
};

const DEFAULT_DAEMON_INTERVAL_SEC: u64 = 60;
const SSH_CONNECT_TIMEOUT_OPT: &str = "ConnectTimeout=15";
const STATUS_PUSH_TIMEOUT_SEC: u64 = 30;
const GH_RUNS_PER_PAGE: usize = 30;
const COMMIT_STATUS_DESC_MAX_CHARS: usize = 135;
const SHORT_SHA_LEN: usize = 7;
const ERROR_MSG_MAX_CHARS: usize = 300;
const EXIT_USAGE: u8 = 2;

const HTTP_OK: u16 = 200;
const HTTP_UNAUTHORIZED: u16 = 401;
const HTTP_FORBIDDEN: u16 = 403;
const HTTP_NOT_FOUND: u16 = 404;
const HTTP_METHOD_NOT_ALLOWED: u16 = 405;

#[derive(Debug)]
struct CliOpts {
    force: bool,
    heartbeat_only: bool,
    status_json: bool,
    daemon: bool,
    interval_sec: u64,
    max_ticks: Option<usize>,
    show_help: bool,
}

fn parse_args(args: &[String]) -> Result<CliOpts, String> {
    let mut force = false;
    let mut heartbeat_only = false;
    let mut status_json = false;
    let mut daemon = false;
    let mut interval_sec = DEFAULT_DAEMON_INTERVAL_SEC;
    let mut max_ticks: Option<usize> = None;
    let mut show_help = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => show_help = true,
            "--force" => force = true,
            "--heartbeat-only" => heartbeat_only = true,
            "--status-json" => status_json = true,
            "--daemon" => daemon = true,
            "--interval" => {
                i += 1;
                let v = args
                    .get(i)
                    .ok_or_else(|| "missing value for --interval".to_owned())?;
                interval_sec = v
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --interval '{v}'"))?
                    .max(1);
            }
            "--max-ticks" => {
                i += 1;
                let v = args
                    .get(i)
                    .ok_or_else(|| "missing value for --max-ticks".to_owned())?;
                max_ticks = Some(
                    v.parse::<usize>()
                        .map_err(|_| format!("invalid --max-ticks '{v}'"))?,
                );
            }
            arg => return Err(format!("unknown argument '{arg}'")),
        }
        i += 1;
    }

    Ok(CliOpts {
        force,
        heartbeat_only,
        status_json,
        daemon,
        interval_sec,
        max_ticks,
        show_help,
    })
}

fn print_help() {
    println!(
        "ib-poller — Pure-Rust atomic o2switch CD poller & RPi4 status daemon (< 10 MB RSS)\n\
         \n\
         USAGE:\n\
           ib-poller [OPTIONS]\n\
         \n\
         OPTIONS:\n\
           --force             Force re-deploy of latest green main CI run\n\
           --heartbeat-only    Push status heartbeat without polling GitHub\n\
           --status-json       Collect host/poller telemetry JSON locally & print to stdout\n\
           --daemon            Run continuously in polling loop (default: oneshot)\n\
           --interval <SEC>    Daemon sleep interval in seconds (default: 60)\n\
           --max-ticks <N>     Stop daemon after N ticks (for testing)\n\
           -h, --help          Show this help"
    );
}

fn push_cd_status(cfg: &PollerConfig, payload: &Map<String, Value>) -> bool {
    let body = wire_json_text(payload);
    let remote_cmd = "set -euo pipefail; \
        DATA_PARENT=$(dirname \"$(readlink -f public_html 2>/dev/null || echo \"${HOME}/public_html\")\"); \
        DATA_DIR=\"${DATA_PARENT}/iron-bastion-data\"; \
        (umask 077 && mkdir -p \"${DATA_DIR}\"); \
        umask 077; cat > \"${DATA_DIR}/cd_status.json.tmp\"; \
        chmod 600 \"${DATA_DIR}/cd_status.json.tmp\"; \
        mv -f \"${DATA_DIR}/cd_status.json.tmp\" \"${DATA_DIR}/cd_status.json\"";
    match run_cmd(
        "ssh",
        &[
            "-o",
            "BatchMode=yes",
            "-o",
            SSH_CONNECT_TIMEOUT_OPT,
            &cfg.ssh_host,
            remote_cmd,
        ],
        None,
        true,
        STATUS_PUSH_TIMEOUT_SEC,
        Some(&body),
    ) {
        Ok(_) => true,
        Err(err) => {
            eprintln!(
                "WARN: unable to push cd_status.json to {}: {}",
                cfg.ssh_host, err.short_msg
            );
            false
        }
    }
}

fn emit_status(
    cfg: &PollerConfig,
    cache: &Map<String, Value>,
    status: &str,
    latest_run: Option<&Value>,
    deploy_entry: Option<&Map<String, Value>>,
    error_info: Option<&Value>,
) {
    let epoch = now_epoch_sec();
    let mut payload = build_status_payload(
        cache,
        StatusArgs {
            status,
            epoch_sec: epoch,
            heartbeat_interval_sec: cfg.heartbeat_interval_sec,
            home_dir: &cfg.home_dir,
            latest_run,
            deploy_entry,
            error_info,
        },
    );
    if push_cd_status(cfg, &payload) {
        payload.insert("_lastPushEpoch".to_owned(), json!(epoch));
    }
    if let Err(e) = save_status_cache(&cfg.status_cache_file, &payload) {
        eprintln!("WARN: {e}");
    }
}

fn gh_json(cfg: &PollerConfig, endpoint: &str) -> Result<Value, CmdFailure> {
    let out = run_cmd(
        "gh",
        &["api", endpoint],
        None,
        true,
        cfg.cmd_timeout_sec,
        None,
    )?;
    serde_json::from_str::<Value>(&out).map_err(|e| CmdFailure {
        short_msg: format!("gh api JSON parse error: {e}"),
        detail: format!("endpoint: {endpoint}\nparse error: {e}"),
    })
}

fn post_commit_status(cfg: &PollerConfig, sha: &str, state: &str, description: &str) {
    let desc_capped: String = description
        .chars()
        .take(COMMIT_STATUS_DESC_MAX_CHARS)
        .collect();
    let endpoint = format!("repos/{}/statuses/{sha}", cfg.repo);
    let f_state = format!("state={state}");
    let f_ctx = "context=o2switch-deploy (RPi4)";
    let f_desc = format!("description={desc_capped}");
    let f_url = format!("target_url={}", cfg.base_url);
    if let Err(err) = run_cmd(
        "gh",
        &[
            "api", "-X", "POST", &endpoint, "-f", &f_state, "-f", f_ctx, "-f", &f_desc, "-f",
            &f_url,
        ],
        None,
        true,
        cfg.cmd_timeout_sec,
        None,
    ) {
        let short_sha: String = sha.chars().take(SHORT_SHA_LEN).collect();
        eprintln!(
            "WARN: unable to post commit status for {short_sha}: {}",
            err.short_msg
        );
    }
}

fn find_latest_green_main_run(cfg: &PollerConfig) -> Result<Option<Value>, CmdFailure> {
    let endpoint = format!(
        "repos/{}/actions/runs?branch=main&status=completed&per_page={GH_RUNS_PER_PAGE}",
        cfg.repo
    );
    let data = gh_json(cfg, &endpoint)?;
    if let Some(runs) = data.get("workflow_runs").and_then(Value::as_array) {
        for r in runs {
            let name_ok = r.get("name").and_then(Value::as_str) == Some(cfg.workflow_name.as_str());
            let conc_ok = r.get("conclusion").and_then(Value::as_str) == Some("success");
            if name_ok && conc_ok {
                return Ok(Some(r.clone()));
            }
        }
    }
    Ok(None)
}

fn ensure_repo_at_sha(cfg: &PollerConfig, sha: &str) -> Result<(), CmdFailure> {
    if !cfg.repo_dir.join(".git").is_dir() {
        let repo_dir_str = cfg.repo_dir.to_string_lossy().into_owned();
        run_cmd(
            "gh",
            &[
                "repo",
                "clone",
                &cfg.repo,
                &repo_dir_str,
                "--",
                "--depth",
                "1",
                "--branch",
                "main",
            ],
            None,
            false,
            cfg.cmd_timeout_sec,
            None,
        )?;
    }
    run_cmd(
        "git",
        &["fetch", "--depth", "1", "origin", sha],
        Some(&cfg.repo_dir),
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;
    run_cmd(
        "git",
        &["checkout", "--force", sha],
        Some(&cfg.repo_dir),
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;
    let actual = run_cmd(
        "git",
        &["rev-parse", "HEAD"],
        Some(&cfg.repo_dir),
        true,
        cfg.cmd_timeout_sec,
        None,
    )?;
    if actual.trim() != sha {
        return Err(CmdFailure {
            short_msg: format!(
                "Checkout SHA mismatch: expected {sha}, got {}",
                actual.trim()
            ),
            detail: format!(
                "Checkout SHA mismatch: expected {sha}, got {}",
                actual.trim()
            ),
        });
    }
    Ok(())
}

fn build_version_payload(
    cfg: &PollerConfig,
    sha: &str,
    release_id: &str,
    deployed_at: &str,
) -> Result<Value, CmdFailure> {
    let pkg_raw =
        fs::read_to_string(cfg.repo_dir.join("package.json")).map_err(|e| CmdFailure {
            short_msg: format!("failed to read package.json: {e}"),
            detail: format!("failed to read package.json: {e}"),
        })?;
    let pkg: Value = serde_json::from_str(&pkg_raw).map_err(|e| CmdFailure {
        short_msg: format!("invalid package.json: {e}"),
        detail: format!("invalid package.json: {e}"),
    })?;
    let commit_date = run_cmd(
        "git",
        &["show", "-s", "--format=%cI", sha],
        Some(&cfg.repo_dir),
        true,
        cfg.cmd_timeout_sec,
        None,
    )?
    .trim()
    .to_owned();
    let short_sha: String = sha.chars().take(SHORT_SHA_LEN).collect();
    let desc = run_cmd(
        "git",
        &["describe", "--tags", "--always"],
        Some(&cfg.repo_dir),
        true,
        cfg.cmd_timeout_sec,
        None,
    )
    .map(|s| s.trim().to_owned())
    .unwrap_or_else(|_| short_sha.clone());

    Ok(json!({
        "name": pkg.get("name").and_then(Value::as_str).unwrap_or("iron-bastion"),
        "version": pkg.get("version").and_then(Value::as_str).unwrap_or("0.0.0"),
        "env": "production",
        "releaseId": release_id,
        "deployedAt": deployed_at,
        "commitSha": sha,
        "commitShort": short_sha,
        "commitDate": commit_date,
        "branch": "main",
        "gitDescribe": desc,
        "dirty": false,
    }))
}

fn verify_live_http(
    base_url: &str,
    expected_sha: &str,
    main_js_path: &str,
    main_css_path: &str,
) -> Result<String, CmdFailure> {
    let checks = [
        ("index", base_url.to_owned(), HTTP_OK),
        ("bgm", format!("{base_url}bgm.html"), HTTP_OK),
        ("main.js", format!("{base_url}{main_js_path}"), HTTP_OK),
        ("main.css", format!("{base_url}{main_css_path}"), HTTP_OK),
        (
            "replay",
            format!("{base_url}replays/campaign.ibr2"),
            HTTP_OK,
        ),
        (
            "replay_deny",
            format!("{base_url}api/forbidden.ibr2"),
            HTTP_FORBIDDEN,
        ),
        ("gi", format!("{base_url}assets/gi/sectors.gi.bin"), HTTP_OK),
        ("docs", format!("{base_url}docs/"), HTTP_OK),
        (
            "docs_st4d",
            format!("{base_url}docs/data/st4d.telemetry.bin"),
            HTTP_OK,
        ),
        (
            "docs_bench",
            format!("{base_url}docs/data/benchmarks-history.bin"),
            HTTP_OK,
        ),
        ("version", format!("{base_url}version.json"), HTTP_OK),
        (
            "api",
            format!("{base_url}api/telemetry.php"),
            HTTP_METHOD_NOT_ALLOWED,
        ),
        (
            "replays",
            format!("{base_url}api/replays.php"),
            HTTP_UNAUTHORIZED,
        ),
        (
            "dash",
            format!("{base_url}api/dashboard.php"),
            HTTP_UNAUTHORIZED,
        ),
        (
            "dash.js",
            format!("{base_url}api/assets/dashboard.js"),
            HTTP_OK,
        ),
        (
            "dash.css",
            format!("{base_url}api/assets/dashboard.css"),
            HTTP_OK,
        ),
        (
            "wa.css",
            format!("{base_url}vendor/webawesome/styles/webawesome.css"),
            HTTP_OK,
        ),
        ("src", format!("{base_url}api/src/db.php"), HTTP_FORBIDDEN),
        (
            "views",
            format!("{base_url}api/views/dashboard.php"),
            HTTP_FORBIDDEN,
        ),
        (
            "mig",
            format!("{base_url}api/migrations/001_initial_schema.sql"),
            HTTP_FORBIDDEN,
        ),
        (
            "runner",
            format!("{base_url}api/migrate.php"),
            HTTP_FORBIDDEN,
        ),
    ];

    let mut summary = Vec::with_capacity(checks.len());
    for (key, url, want) in &checks {
        let (code, body) = http_status(url).map_err(|e| CmdFailure {
            short_msg: e.clone(),
            detail: e,
        })?;
        summary.push(format!("{key}={code}"));
        if code != *want {
            let msg = format!("HTTP check failed for {key}: got {code}, expected {want}");
            return Err(CmdFailure {
                short_msg: msg.clone(),
                detail: msg,
            });
        }
        if *key == "version" {
            let v: Value = serde_json::from_slice(&body).map_err(|e| CmdFailure {
                short_msg: format!("invalid prod version.json: {e}"),
                detail: format!("invalid prod version.json: {e}"),
            })?;
            let got_sha = v.get("commitSha").and_then(Value::as_str).unwrap_or("");
            if got_sha != expected_sha {
                let msg = format!("Prod version.json SHA mismatch: {got_sha} != {expected_sha}");
                return Err(CmdFailure {
                    short_msg: msg.clone(),
                    detail: msg,
                });
            }
        }
    }
    let summary_str = summary.join(", ");
    println!("Verified -> {base_url} ({summary_str})");
    Ok(summary_str)
}

#[derive(Debug)]
struct TempDirGuard {
    path: PathBuf,
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn create_temp_dir() -> Result<TempDirGuard, CmdFailure> {
    let ts = now_epoch_sec();
    let pid = std::process::id();
    let path = env::temp_dir().join(format!("ib-deploy-{ts}-{pid}"));
    fs::create_dir_all(&path).map_err(|e| CmdFailure {
        short_msg: format!("tempdir error: {e}"),
        detail: format!("tempdir error: {e}"),
    })?;
    Ok(TempDirGuard { path })
}

fn deploy_run(
    cfg: &PollerConfig,
    run_info: &Value,
    stage: &mut String,
) -> Result<Map<String, Value>, CmdFailure> {
    let t0 = Instant::now();
    let run_id = run_info
        .get("id")
        .map(|v| match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    let sha = run_info
        .get("head_sha")
        .and_then(Value::as_str)
        .unwrap_or("");
    let short_sha: String = sha.chars().take(SHORT_SHA_LEN).collect();
    let epoch = now_epoch_sec();
    let release_id = format_release_id(epoch);
    let deployed_at = format_utc_iso(epoch);
    let remote_release = format!("{}/{release_id}", cfg.remote_releases_dir);
    let parent_pub = Path::new(&cfg.remote_public_html)
        .parent()
        .and_then(|p| p.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(".");
    let rel_target = posix_relpath(&remote_release, parent_pub);
    let legacy_webroot_releases = format!("{}.releases", cfg.remote_public_html);

    println!("Deploying main@{short_sha} (CI run {run_id}) -> {remote_release}");
    *stage = "git_checkout".to_owned();
    ensure_repo_at_sha(cfg, sha)?;

    *stage = "ssh_check".to_owned();
    run_cmd(
        "ssh",
        &[
            "-o",
            "BatchMode=yes",
            "-o",
            SSH_CONNECT_TIMEOUT_OPT,
            &cfg.ssh_host,
            "true",
        ],
        None,
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;

    let tmp = create_temp_dir()?;
    *stage = "download_artifacts".to_owned();
    let docs_dir = tmp.path.join("docs-dist");
    let game_dir = tmp.path.join("game-dist");
    fs::create_dir_all(&docs_dir).map_err(|e| CmdFailure {
        short_msg: format!("mkdir docs-dist: {e}"),
        detail: format!("mkdir docs-dist: {e}"),
    })?;
    fs::create_dir_all(&game_dir).map_err(|e| CmdFailure {
        short_msg: format!("mkdir game-dist: {e}"),
        detail: format!("mkdir game-dist: {e}"),
    })?;

    let docs_str = docs_dir.to_string_lossy().into_owned();
    run_cmd(
        "gh",
        &[
            "run",
            "download",
            &run_id,
            "-R",
            &cfg.repo,
            "-n",
            "docs-dist",
            "-D",
            &docs_str,
        ],
        None,
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;
    if !docs_dir.join("index.html").is_file() {
        return Err(CmdFailure {
            short_msg: "Downloaded docs-dist artifact missing index.html".to_owned(),
            detail: "Downloaded docs-dist artifact missing index.html".to_owned(),
        });
    }

    let game_str = game_dir.to_string_lossy().into_owned();
    run_cmd(
        "gh",
        &[
            "run",
            "download",
            &run_id,
            "-R",
            &cfg.repo,
            "-n",
            "game-dist",
            "-D",
            &game_str,
        ],
        None,
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;
    let manifest_path = game_dir.join("manifest.json");
    if !game_dir.join("index.html").is_file() || !manifest_path.is_file() {
        return Err(CmdFailure {
            short_msg: "Downloaded game-dist artifact missing index.html or manifest.json"
                .to_owned(),
            detail: "Downloaded game-dist artifact missing index.html or manifest.json".to_owned(),
        });
    }
    let manifest_raw = fs::read_to_string(&manifest_path).map_err(|e| CmdFailure {
        short_msg: format!("read manifest.json: {e}"),
        detail: format!("read manifest.json: {e}"),
    })?;
    let manifest: Value = serde_json::from_str(&manifest_raw).map_err(|e| CmdFailure {
        short_msg: format!("parse manifest.json: {e}"),
        detail: format!("parse manifest.json: {e}"),
    })?;
    let main_js_path = manifest
        .get("entries")
        .and_then(|e| e.get("mainJs"))
        .and_then(Value::as_str)
        .unwrap_or("src/main.js")
        .to_owned();
    let main_css_path = manifest
        .get("entries")
        .and_then(|e| e.get("css"))
        .and_then(Value::as_str)
        .unwrap_or("styles/main.css")
        .to_owned();

    let version_payload = build_version_payload(cfg, sha, &release_id, &deployed_at)?;
    let version_file = tmp.path.join("version.json");
    let version_str = serde_json::to_string_pretty(&version_payload).unwrap_or_default();
    fs::write(&version_file, format!("{version_str}\n")).map_err(|e| CmdFailure {
        short_msg: format!("write version.json: {e}"),
        detail: format!("write version.json: {e}"),
    })?;

    *stage = "rsync".to_owned();
    let mkdir_cmd = format!(
        "mkdir -p {}",
        shell_quote(&format!("{remote_release}/docs"))
    );
    run_cmd(
        "ssh",
        &[
            "-o",
            "BatchMode=yes",
            "-o",
            SSH_CONNECT_TIMEOUT_OPT,
            &cfg.ssh_host,
            &mkdir_cmd,
        ],
        None,
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;

    let bwlimit = format!("--bwlimit={}", cfg.rsync_bwlimit_kbps);
    let game_src = format!("{game_str}/");
    let game_dst = format!("{}:{remote_release}/", cfg.ssh_host);
    run_cmd(
        "rsync",
        &[
            "-az",
            "--delete",
            &bwlimit,
            "--exclude=/docs",
            "--exclude=/version.json",
            &game_src,
            &game_dst,
        ],
        None,
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;
    let docs_src = format!("{docs_str}/");
    let docs_dst = format!("{}:{remote_release}/docs/", cfg.ssh_host);
    run_cmd(
        "rsync",
        &["-az", "--delete", &bwlimit, &docs_src, &docs_dst],
        None,
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;
    let ver_src = version_file.to_string_lossy().into_owned();
    let ver_dst = format!("{}:{remote_release}/version.json", cfg.ssh_host);
    run_cmd(
        "rsync",
        &["-az", &bwlimit, &ver_src, &ver_dst],
        None,
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;

    *stage = "switch_release".to_owned();
    let readlink_cmd = format!(
        "if [ -L {pub_q} ]; then readlink {pub_q}; fi",
        pub_q = shell_quote(&cfg.remote_public_html)
    );
    let prev_link_target = run_cmd(
        "ssh",
        &[
            "-o",
            "BatchMode=yes",
            "-o",
            SSH_CONNECT_TIMEOUT_OPT,
            &cfg.ssh_host,
            &readlink_cmd,
        ],
        None,
        true,
        cfg.cmd_timeout_sec,
        None,
    )?
    .trim()
    .to_owned();

    let next_link = format!("{}.next", cfg.remote_public_html);
    let switch_cmd = format!(
        "set -euo pipefail; \
         DATA_PARENT=$(dirname \"$(readlink -f public_html 2>/dev/null || echo \"${{HOME}}/public_html\")\"); \
         (umask 077 && mkdir -p \"${{DATA_PARENT}}/iron-bastion-data/replays\"); \
         chmod 700 \"${{DATA_PARENT}}/iron-bastion-data\" \"${{DATA_PARENT}}/iron-bastion-data/replays\" || true; \
         if [ -f {mig_q} ]; then php {mig_q} up; fi; \
         touch {rel_q}; \
         rm -rf {next_q}; \
         ln -sfn {target_q} {next_q}; \
         mv -Tf {next_q} {pub_q}; \
         pkill -TERM -u \"${{USER}}\" lsphp >/dev/null 2>&1 || true",
        mig_q = shell_quote(&format!("{remote_release}/api/migrate.php")),
        rel_q = shell_quote(&remote_release),
        next_q = shell_quote(&next_link),
        target_q = shell_quote(&rel_target),
        pub_q = shell_quote(&cfg.remote_public_html),
    );
    run_cmd(
        "ssh",
        &[
            "-o",
            "BatchMode=yes",
            "-o",
            SSH_CONNECT_TIMEOUT_OPT,
            &cfg.ssh_host,
            &switch_cmd,
        ],
        None,
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;

    *stage = "verify_http".to_owned();
    let smoke_summary = match verify_live_http(&cfg.base_url, sha, &main_js_path, &main_css_path) {
        Ok(s) => s,
        Err(err) => {
            if !prev_link_target.is_empty() && prev_link_target != rel_target {
                eprintln!(
                    "Post-swap HTTP check failed — rolling back {rel_target} -> {prev_link_target}"
                );
                let rollback_cmd = format!(
                    "set -euo pipefail; \
                     rm -rf {next_q}; \
                     ln -sfn {prev_q} {next_q}; \
                     mv -Tf {next_q} {pub_q}; \
                     pkill -TERM -u \"${{USER}}\" lsphp >/dev/null 2>&1 || true",
                    next_q = shell_quote(&next_link),
                    prev_q = shell_quote(&prev_link_target),
                    pub_q = shell_quote(&cfg.remote_public_html),
                );
                let _ = run_cmd(
                    "ssh",
                    &[
                        "-o",
                        "BatchMode=yes",
                        "-o",
                        SSH_CONNECT_TIMEOUT_OPT,
                        &cfg.ssh_host,
                        &rollback_cmd,
                    ],
                    None,
                    false,
                    cfg.cmd_timeout_sec,
                    None,
                );
            }
            return Err(err);
        }
    };

    *stage = "prune".to_owned();
    let cleanup_legacy = if cfg.remote_releases_dir != legacy_webroot_releases {
        format!(
            "; if [ -d {leg_q} ]; then rm -rf {leg_q}; fi",
            leg_q = shell_quote(&legacy_webroot_releases)
        )
    } else {
        String::new()
    };
    let prune_cmd = format!(
        "set -euo pipefail; \
         (ls -1dr {dir_q}/* 2>/dev/null | grep -vxF {rel_q} || true) \
         | tail -n +{keep} | xargs -r rm -rf{cleanup_legacy}",
        dir_q = shell_quote(&cfg.remote_releases_dir),
        rel_q = shell_quote(&remote_release),
        keep = cfg.keep_releases,
    );
    run_cmd(
        "ssh",
        &[
            "-o",
            "BatchMode=yes",
            "-o",
            SSH_CONNECT_TIMEOUT_OPT,
            &cfg.ssh_host,
            &prune_cmd,
        ],
        None,
        false,
        cfg.cmd_timeout_sec,
        None,
    )?;

    if cfg.remote_releases_dir != legacy_webroot_releases {
        let legacy_url = format!("{}.releases/", cfg.base_url.trim_end_matches('/'));
        let (legacy_code, _) = http_status(&legacy_url).map_err(|e| CmdFailure {
            short_msg: e.clone(),
            detail: e,
        })?;
        println!("Off-webroot check -> {legacy_url} (HTTP {legacy_code})");
        if legacy_code != HTTP_FORBIDDEN && legacy_code != HTTP_NOT_FOUND {
            let msg = format!(
                "Legacy webroot releases URL still exposed: {legacy_url} returned HTTP {legacy_code}"
            );
            return Err(CmdFailure {
                short_msg: msg.clone(),
                detail: msg,
            });
        }
    }

    let _ = write_file_atomic(&cfg.state_file, &format!("{sha}\n"));
    post_commit_status(
        cfg,
        sha,
        "success",
        &format!("Atomic deploy {release_id} verified HTTP 200"),
    );
    let duration_sec = (t0.elapsed().as_secs_f64() * 10.0).round() / 10.0;
    println!("Deploy complete: main@{short_sha} ({release_id}) in {duration_sec:.1}s");

    let mut entry = Map::new();
    entry.insert("releaseId".to_owned(), json!(release_id));
    entry.insert(
        "version".to_owned(),
        json!(
            version_payload
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or("")
        ),
    );
    entry.insert("commitSha".to_owned(), json!(sha));
    entry.insert("ciRunId".to_owned(), json!(run_id));
    entry.insert("deployedAtUtc".to_owned(), json!(deployed_at));
    entry.insert("durationSec".to_owned(), json!(duration_sec));
    entry.insert("status".to_owned(), json!("ok"));
    entry.insert("smokeSummary".to_owned(), json!(smoke_summary));
    Ok(entry)
}

fn run_tick(cfg: &PollerConfig, opts: &CliOpts) -> Result<(), ()> {
    let _lock = match acquire_lock(&cfg.lock_file) {
        Some(g) => g,
        None => return Ok(()),
    };
    let cache = load_status_cache(&cfg.status_cache_file);
    if opts.heartbeat_only {
        emit_status(cfg, &cache, "ok", None, None, None);
        return Ok(());
    }

    let latest = match find_latest_green_main_run(cfg) {
        Ok(r) => r,
        Err(err) => {
            eprintln!("POLL ERROR: {}", err.short_msg);
            let err_info = json!({
                "atUtc": format_utc_iso(now_epoch_sec()),
                "commitSha": "",
                "ciRunId": "",
                "stage": "github_poll",
                "message": err.short_msg.chars().take(ERROR_MSG_MAX_CHARS).collect::<String>(),
                "logTail": err.detail,
            });
            emit_status(cfg, &cache, "error", None, None, Some(&err_info));
            return Err(());
        }
    };

    let last_sha = fs::read_to_string(&cfg.state_file)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let latest_sha = latest
        .as_ref()
        .and_then(|r| r.get("head_sha").and_then(Value::as_str))
        .unwrap_or("");

    if latest.is_none() || (!opts.force && latest_sha == last_sha) {
        if should_send_heartbeat(&cache, now_epoch_sec(), cfg.heartbeat_interval_sec) {
            emit_status(cfg, &cache, "ok", latest.as_ref(), None, None);
        }
        return Ok(());
    }

    let Some(latest_val) = latest.as_ref() else {
        return Ok(());
    };
    let sha = latest_sha;
    let short_sha: String = sha.chars().take(SHORT_SHA_LEN).collect();
    let run_id = latest_val
        .get("id")
        .map(|v| match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .unwrap_or_default();

    let mut stage = "init".to_owned();
    let t0 = Instant::now();
    match deploy_run(cfg, latest_val, &mut stage) {
        Ok(entry) => {
            emit_status(cfg, &cache, "ok", Some(latest_val), Some(&entry), None);
            Ok(())
        }
        Err(err) => {
            let duration_sec = (t0.elapsed().as_secs_f64() * 10.0).round() / 10.0;
            eprintln!("DEPLOY ERROR for {short_sha}: {}", err.short_msg);
            post_commit_status(
                cfg,
                sha,
                "failure",
                &format!("RPi4 deploy failed at stage={stage}"),
            );
            let err_msg: String = err.short_msg.chars().take(ERROR_MSG_MAX_CHARS).collect();
            let now_iso = format_utc_iso(now_epoch_sec());
            let mut dep_entry = Map::new();
            dep_entry.insert("releaseId".to_owned(), json!(""));
            dep_entry.insert("version".to_owned(), json!(""));
            dep_entry.insert("commitSha".to_owned(), json!(sha));
            dep_entry.insert("ciRunId".to_owned(), json!(run_id));
            dep_entry.insert("deployedAtUtc".to_owned(), json!(now_iso));
            dep_entry.insert("durationSec".to_owned(), json!(duration_sec));
            dep_entry.insert("status".to_owned(), json!("error"));
            dep_entry.insert("stage".to_owned(), json!(stage));
            dep_entry.insert("errorMessage".to_owned(), json!(err_msg));
            dep_entry.insert("logTail".to_owned(), json!(err.detail));

            let err_info = json!({
                "atUtc": now_iso,
                "commitSha": sha,
                "ciRunId": run_id,
                "stage": stage,
                "message": err_msg,
                "logTail": err.detail,
            });
            emit_status(
                cfg,
                &cache,
                "error",
                Some(latest_val),
                Some(&dep_entry),
                Some(&err_info),
            );
            Err(())
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let opts = match parse_args(&args) {
        Ok(o) => o,
        Err(msg) => {
            eprintln!("ib-poller: {msg}");
            return ExitCode::from(EXIT_USAGE);
        }
    };
    if opts.show_help {
        print_help();
        return ExitCode::SUCCESS;
    }

    let cfg = PollerConfig::from_env();
    if opts.status_json {
        let cache = load_status_cache(&cfg.status_cache_file);
        let payload = build_status_payload(
            &cache,
            StatusArgs {
                status: "ok",
                epoch_sec: now_epoch_sec(),
                heartbeat_interval_sec: cfg.heartbeat_interval_sec,
                home_dir: &cfg.home_dir,
                latest_run: None,
                deploy_entry: None,
                error_info: None,
            },
        );
        match serde_json::to_string_pretty(&payload) {
            Ok(s) => {
                println!("{s}");
                return ExitCode::SUCCESS;
            }
            Err(e) => {
                eprintln!("ib-poller: JSON encode error: {e}");
                return ExitCode::FAILURE;
            }
        }
    }

    if !opts.daemon {
        return match run_tick(&cfg, &opts) {
            Ok(()) => ExitCode::SUCCESS,
            Err(()) => ExitCode::FAILURE,
        };
    }

    let (shutdown_tx, shutdown_rx) = mpsc::sync_channel::<()>(1);
    if let Err(err) = ctrlc::set_handler(move || {
        let _ = shutdown_tx.try_send(());
    }) {
        eprintln!("ib-poller: failed to install signal handler: {err}");
        return ExitCode::FAILURE;
    }

    let interval = Duration::from_secs(opts.interval_sec);
    let mut ticks = 0usize;
    loop {
        if matches!(
            shutdown_rx.try_recv(),
            Ok(()) | Err(mpsc::TryRecvError::Disconnected)
        ) {
            break;
        }
        let _ = run_tick(&cfg, &opts);
        ticks += 1;
        if let Some(max) = opts.max_ticks
            && ticks >= max
        {
            break;
        }
        match shutdown_rx.recv_timeout(interval) {
            Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    ExitCode::SUCCESS
}
