//! CLI entrypoint for the Iron Bastion 5-axis AGY transcript post-mortem analyzer.
//!
//! Discovers local Antigravity `transcript.jsonl` logs (or reads an explicit file),
//! delegates 5-axis scoring and topological coherence coupling to [`ib_postmortem`],
//! and emits Markdown or JSON reports to stdout and an optional output path.

#![forbid(unsafe_code)]

use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::SystemTime;

use serde_json::Value;

use ib_postmortem::{
    HistoryOutput, PostmortemReport, aggregate_sessions, analyze_transcript,
    format_history_markdown, format_postmortem_markdown,
};

/// Default path to the pre-prompt topological coherence snapshot JSON.
const DEFAULT_COHERENCE_PRE: &str = "/tmp/iron-bastion-coherence-pre.json";
/// Default maximum number of active sessions aggregated in `--history` mode.
const DEFAULT_HISTORY_LIMIT: usize = 15;
/// Prefix window (64 KiB) scanned in each `transcript.jsonl` when matching the repo hint.
const REPO_HINT_SCAN_BYTES: usize = 65_536;
/// POSIX-style exit code returned when CLI argument parsing fails.
const CLI_USAGE_EXIT_CODE: u8 = 2;

/// Parsed command-line options for `ib-postmortem`.
#[derive(Debug)]
struct CliOpts {
    /// Explicit path to a single `transcript.jsonl` file (`--file` or positional arg).
    file: Option<String>,
    /// Session ID prefix filter under `brain_dir` (`--id`).
    id: Option<String>,
    /// Optional output file path where the rendered report is also written (`--out`).
    out: Option<String>,
    /// Emit structured JSON instead of Markdown (`--json`).
    json: bool,
    /// Aggregate metrics across multiple workspace sessions (`--history` / `--all`).
    history: bool,
    /// Maximum number of active sessions to include in `--history` mode (`--limit`).
    limit: usize,
    /// Root directory holding Antigravity session folders (`--brain-dir` or `$AGY_BRAIN_DIR`).
    brain_dir: PathBuf,
    /// Force topological coherence diff computation even without an existing pre-snapshot.
    with_coherence: bool,
    /// Path to the pre-prompt coherence snapshot JSON (`--coherence-pre`).
    coherence_pre: String,
    /// Path to a pre-computed coherence diff JSON file (`--coherence-diff`).
    coherence_diff_path: Option<String>,
    /// Workspace root override used to locate `scripts/coherence_graph.mjs` (`--root`).
    root: Option<String>,
    /// Print CLI usage help and exit immediately (`-h` / `--help`).
    show_help: bool,
}

/// Resolves the Antigravity brain root from `$AGY_BRAIN_DIR` or `$HOME/.gemini/antigravity-cli/brain`.
fn default_brain_dir() -> PathBuf {
    if let Ok(val) = env::var("AGY_BRAIN_DIR")
        && !val.is_empty()
    {
        return PathBuf::from(val);
    }
    let home = env::var("HOME").unwrap_or_else(|_| ".".to_owned());
    PathBuf::from(home)
        .join(".gemini")
        .join("antigravity-cli")
        .join("brain")
}

/// Parses command-line arguments into [`CliOpts`].
///
/// Invalid `--limit` values silently fall back to [`DEFAULT_HISTORY_LIMIT`] (clamped to `>= 1`)
/// to preserve parity with `scripts/postmortem.mjs`.
///
/// # Errors
///
/// Returns an error message if a flag requires a value that is missing, an unknown `-` flag is
/// passed, or more than one positional path argument is supplied.
fn parse_args(args: &[String]) -> Result<CliOpts, String> {
    let mut file = None;
    let mut id = None;
    let mut out = None;
    let mut json = false;
    let mut history = false;
    let mut limit = DEFAULT_HISTORY_LIMIT;
    let mut brain_dir = None;
    let mut with_coherence = false;
    let mut coherence_pre = DEFAULT_COHERENCE_PRE.to_owned();
    let mut coherence_diff_path = None;
    let mut root = None;
    let mut show_help = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => show_help = true,
            "--json" => json = true,
            "--all" | "--history" => history = true,
            "--with-coherence" => with_coherence = true,
            "--file" => {
                i += 1;
                file = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --file".to_owned())?
                        .clone(),
                );
            }
            "--id" => {
                i += 1;
                id = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --id".to_owned())?
                        .clone(),
                );
            }
            "--out" => {
                i += 1;
                out = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --out".to_owned())?
                        .clone(),
                );
            }
            "--limit" => {
                i += 1;
                let v = args
                    .get(i)
                    .ok_or_else(|| "missing value for --limit".to_owned())?;
                limit = v.parse::<usize>().unwrap_or(DEFAULT_HISTORY_LIMIT).max(1);
            }
            "--brain-dir" => {
                i += 1;
                brain_dir = Some(PathBuf::from(
                    args.get(i)
                        .ok_or_else(|| "missing value for --brain-dir".to_owned())?,
                ));
            }
            "--coherence-pre" => {
                i += 1;
                coherence_pre = args
                    .get(i)
                    .ok_or_else(|| "missing value for --coherence-pre".to_owned())?
                    .clone();
            }
            "--coherence-diff" => {
                i += 1;
                coherence_diff_path = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --coherence-diff".to_owned())?
                        .clone(),
                );
            }
            "--root" => {
                i += 1;
                root = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --root".to_owned())?
                        .clone(),
                );
            }
            arg if arg.starts_with('-') => return Err(format!("unknown flag '{arg}'")),
            pos if file.is_none() => file = Some(pos.to_owned()),
            extra => return Err(format!("unexpected positional argument '{extra}'")),
        }
        i += 1;
    }

    Ok(CliOpts {
        file,
        id,
        out,
        json,
        history,
        limit,
        brain_dir: brain_dir.unwrap_or_else(default_brain_dir),
        with_coherence,
        coherence_pre,
        coherence_diff_path,
        root,
        show_help,
    })
}

/// Prints CLI flags and usage information to stdout.
fn print_help() {
    println!(
        "ib-postmortem — Pure-Rust 5-axis AGY transcript post-mortem analyzer\n\
         \n\
         USAGE:\n\
           ib-postmortem [OPTIONS]\n\
         \n\
         OPTIONS:\n\
           --file <PATH>           Analyze a specific transcript.jsonl file\n\
           --id <PREFIX>           Select session ID prefix under brain dir\n\
           --history | --all       Aggregate across workspace sessions\n\
           --limit <N>             Max sessions in --history (default: {DEFAULT_HISTORY_LIMIT})\n\
           --brain-dir <DIR>       Override AGY brain root\n\
           --json                  Output structured JSON\n\
           --out <PATH>            Write report to file\n\
           --with-coherence        Attach topological coherence coupling\n\
           --coherence-pre <PATH>  Pre-prompt coherence snapshot path\n\
           --coherence-diff <PATH> Pre-computed coherence diff JSON path\n\
           --root <DIR>            Workspace root for repo hint / coherence\n\
           -h, --help              Show this help"
    );
}

/// Reads a newline-delimited JSON transcript (`transcript.jsonl`), skipping blank or malformed lines.
///
/// Malformed lines (such as a partially flushed trailing record) are silently ignored; read I/O
/// errors after opening stop iteration early for parity with streaming transcript tailing.
///
/// # Errors
///
/// Returns an error if `path` cannot be opened.
fn parse_jsonl_file(path: &Path) -> Result<Vec<Value>, String> {
    let file =
        fs::File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    let reader = BufReader::new(file);
    let mut records = Vec::new();
    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            records.push(val);
        }
    }
    Ok(records)
}

/// Metadata for a discovered Antigravity session transcript on disk.
#[derive(Debug)]
struct TranscriptFile {
    /// Session folder name (UUID or identifier) under `brain_dir`.
    id: String,
    /// Full path to `.system_generated/logs/transcript.jsonl`.
    path: PathBuf,
    /// File modification timestamp used to sort newest sessions first.
    mtime: SystemTime,
}

/// Discovers non-empty workspace transcripts under `brain_dir`, sorted newest first.
///
/// When `repo_hint` is non-empty, inspects the first [`REPO_HINT_SCAN_BYTES`] bytes of each
/// transcript for `repo_hint`, `"iron-bastion"`, or `"Iron Bastion"`.
fn discover_repo_transcripts(brain_dir: &Path, repo_hint: &str) -> Vec<TranscriptFile> {
    let Ok(entries) = fs::read_dir(brain_dir) else {
        return Vec::new();
    };
    let mut hits = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().into_owned();
        let tp = entry
            .path()
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        let Ok(meta) = fs::metadata(&tp) else {
            continue;
        };
        if meta.len() == 0 {
            continue;
        }
        if !repo_hint.is_empty() {
            let Ok(mut f) = fs::File::open(&tp) else {
                continue;
            };
            let mut buf = vec![0u8; REPO_HINT_SCAN_BYTES];
            let n = f.read(&mut buf).unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]);
            if !head.contains(repo_hint)
                && !head.contains("iron-bastion")
                && !head.contains("Iron Bastion")
            {
                continue;
            }
        }
        hits.push(TranscriptFile {
            id,
            path: tp,
            mtime: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        });
    }
    hits.sort_by_key(|a| std::cmp::Reverse(a.mtime));
    hits
}

/// Resolves an optional topological coherence diff JSON payload for the current session.
///
/// Prefers `--coherence-diff` when readable; otherwise invokes `node scripts/coherence_graph.mjs`
/// if `--with-coherence` is set or `--coherence-pre` exists on disk. Returns `None` on failure.
fn resolve_coherence_diff(opts: &CliOpts) -> Option<Value> {
    if let Some(diff_path) = &opts.coherence_diff_path
        && let Ok(raw) = fs::read_to_string(diff_path)
        && let Ok(val) = serde_json::from_str::<Value>(&raw)
    {
        return Some(val);
    }
    let has_pre = Path::new(&opts.coherence_pre).is_file();
    if !opts.with_coherence && !has_pre {
        return None;
    }
    let root_dir = opts
        .root
        .as_deref()
        .map(PathBuf::from)
        .or_else(|| env::current_dir().ok())?;
    let script = root_dir.join("scripts/coherence_graph.mjs");
    if !script.is_file() {
        return None;
    }
    let mut cmd = Command::new("node");
    cmd.arg(&script).arg("diff").arg("--json");
    if has_pre {
        cmd.arg("--base").arg(&opts.coherence_pre);
    } else {
        cmd.arg("--base").arg("HEAD");
    }
    cmd.arg("--root").arg(&root_dir);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let val = serde_json::from_slice::<Value>(&out.stdout).ok()?;
    val.get("diff").cloned().or(Some(val))
}

/// Prints `content` to stdout and optionally persists it to `out_path`, creating parent dirs.
///
/// # Errors
///
/// Returns an error if parent directory creation or writing `out_path` fails.
fn write_output(out_path: Option<&str>, content: &str) -> Result<(), String> {
    if let Some(p) = out_path {
        let path = Path::new(p);
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create dir {}: {e}", parent.display()))?;
        }
        fs::write(path, content).map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    }
    println!("{content}");
    Ok(())
}

/// Executes the requested analysis mode (`--file`, `--history`, `--id`, or latest session).
///
/// # Errors
///
/// Returns an error if no matching transcripts are found, transcript reading fails, JSON
/// serialization fails, or writing `--out` fails.
fn run(opts: CliOpts) -> Result<(), String> {
    let coherence_diff = resolve_coherence_diff(&opts);

    if let Some(file_path) = &opts.file {
        let p = Path::new(file_path);
        let session_id = p
            .parent()
            .and_then(|d| d.file_name())
            .and_then(|n| n.to_str())
            .unwrap_or("unknown");
        let records = parse_jsonl_file(p)?;
        let report = analyze_transcript(&records, session_id, coherence_diff.as_ref());
        let output = if opts.json {
            serde_json::to_string_pretty(&report).map_err(|e| format!("JSON encode error: {e}"))?
        } else {
            format_postmortem_markdown(&report)
        };
        return write_output(opts.out.as_deref(), &output);
    }

    let repo_hint = env::current_dir()
        .ok()
        .and_then(|d| d.file_name().map(|n| n.to_string_lossy().into_owned()))
        .unwrap_or_default();
    let found = discover_repo_transcripts(&opts.brain_dir, &repo_hint);
    if found.is_empty() {
        return Err(format!(
            "No Antigravity transcript.jsonl found for workspace in {}",
            opts.brain_dir.display()
        ));
    }

    if opts.history {
        let mut reports: Vec<PostmortemReport> = Vec::new();
        for f in &found {
            let records = parse_jsonl_file(&f.path)?;
            let rep = analyze_transcript(&records, &f.id, None);
            if rep.summary.cycle_count > 0 {
                reports.push(rep);
                if reports.len() >= opts.limit {
                    break;
                }
            }
        }
        let agg = aggregate_sessions(&reports);
        let output = if opts.json {
            serde_json::to_string_pretty(&HistoryOutput { agg, reports })
                .map_err(|e| format!("JSON encode error: {e}"))?
        } else {
            format_history_markdown(&agg, &reports)
        };
        return write_output(opts.out.as_deref(), &output);
    }

    let target = match &opts.id {
        Some(prefix) => found
            .iter()
            .find(|f| f.id.starts_with(prefix))
            .ok_or_else(|| {
                format!(
                    "Session \"{prefix}\" not found in {}",
                    opts.brain_dir.display()
                )
            })?,
        None => &found[0],
    };

    let records = parse_jsonl_file(&target.path)?;
    let report = analyze_transcript(&records, &target.id, coherence_diff.as_ref());
    let output = if opts.json {
        serde_json::to_string_pretty(&report).map_err(|e| format!("JSON encode error: {e}"))?
    } else {
        format_postmortem_markdown(&report)
    };
    write_output(opts.out.as_deref(), &output)
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let opts = match parse_args(&args) {
        Ok(o) => o,
        Err(msg) => {
            eprintln!("ib-postmortem: {msg}");
            return ExitCode::from(CLI_USAGE_EXIT_CODE);
        }
    };
    if opts.show_help {
        print_help();
        return ExitCode::SUCCESS;
    }
    if let Err(err) = run(opts) {
        eprintln!("{err}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
