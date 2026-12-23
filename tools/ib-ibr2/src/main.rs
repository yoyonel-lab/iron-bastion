//! CLI inspector and validator for Iron Bastion `IBR2` binary replay files.
//!
//! Supports `--summary` (default), `--domain`, `--json`, `--check` (strict CRC32, bounds,
//! and sector checkpoint monotonicity), and `--view <MODE>`. Exits `0` on success, `1` on
//! validation/I/O errors, and `2` on CLI argument errors.

#![forbid(unsafe_code)]

use std::env;
use std::fs;
use std::path::Path;
use std::process::ExitCode;

use ib_ibr2::{
    Ibr2Error, analyze_replay, format_domain_summary, format_short_summary, inspect_replay,
    unpack_ibr2_bytes,
};

/// Process exit code for I/O, decode, validation, or JSON serialization failures.
const EXIT_RUNTIME_ERROR: u8 = 1;
/// Process exit code for invalid CLI flags or missing replay path arguments.
const EXIT_USAGE_ERROR: u8 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OutputMode {
    Summary,
    Domain,
    Json,
    Check,
}

#[derive(Debug)]
struct CliOpts {
    files: Vec<String>,
    mode: OutputMode,
    show_help: bool,
}

fn parse_args(args: &[String]) -> Result<CliOpts, String> {
    let mut files = Vec::new();
    let mut mode = OutputMode::Summary;
    let mut show_help = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => show_help = true,
            "--json" => mode = OutputMode::Json,
            "--domain" => mode = OutputMode::Domain,
            "--summary" => mode = OutputMode::Summary,
            "--check" => mode = OutputMode::Check,
            "--file" => {
                i += 1;
                let Some(path) = args.get(i) else {
                    return Err("missing value for --file".to_owned());
                };
                files.push(path.clone());
            }
            "--view" => {
                i += 1;
                let Some(v) = args.get(i) else {
                    return Err("missing value for --view".to_owned());
                };
                mode = match v.as_str() {
                    "none" | "summary" => OutputMode::Summary,
                    "domain" => OutputMode::Domain,
                    "json" => OutputMode::Json,
                    "check" => OutputMode::Check,
                    other => {
                        return Err(format!(
                            "unknown --view '{other}' (expected: summary|none|domain|json|check)"
                        ));
                    }
                };
            }
            arg if arg.starts_with('-') => return Err(format!("unknown flag '{arg}'")),
            positional => files.push(positional.to_owned()),
        }
        i += 1;
    }

    Ok(CliOpts {
        files,
        mode,
        show_help,
    })
}

fn print_help() {
    println!(
        "ib-ibr2 — Pure-Rust Iron Bastion IBR2 binary replay parser & validator\n\
         \n\
         USAGE:\n\
           ib-ibr2 [OPTIONS] [--file] <PATH>...\n\
         \n\
         OPTIONS:\n\
           --file <PATH>       Replay .ibr2 path (repeatable or positional)\n\
           --summary           Human summary (default, parity with inspect_ibr2 --view none)\n\
           --domain            Detailed domain tree (parity with inspect_ibr2 --view domain)\n\
           --json              Structured JSON output\n\
           --check             Validate one or more .ibr2 files (strict CRC32/bounds/checkpoints)\n\
           --view <MODE>       summary | none | domain | json | check\n\
           -h, --help          Show this help"
    );
}

fn display_path(path: &str) -> String {
    let p = Path::new(path);
    if let Ok(cwd) = env::current_dir()
        && let Ok(rel) = p.strip_prefix(&cwd)
    {
        return rel.to_string_lossy().into_owned();
    }
    path.to_owned()
}

fn inspect_file(path: &str, strict: bool) -> Result<ib_ibr2::ReplayAnalysis, Ibr2Error> {
    let bytes = fs::read(path).map_err(|source| Ibr2Error::Io {
        path: path.to_owned(),
        source,
    })?;
    let unpacked = unpack_ibr2_bytes(&bytes)?;
    let disp = display_path(path);
    if strict {
        analyze_replay(&unpacked, "file", &disp)
    } else {
        inspect_replay(&unpacked, "file", &disp)
    }
}

fn main() -> ExitCode {
    let raw_args: Vec<String> = env::args().skip(1).collect();
    let opts = match parse_args(&raw_args) {
        Ok(o) => o,
        Err(msg) => {
            eprintln!("error: {msg}");
            return ExitCode::from(EXIT_USAGE_ERROR);
        }
    };
    if opts.show_help {
        print_help();
        return ExitCode::SUCCESS;
    }
    if opts.files.is_empty() {
        eprintln!("error: missing replay path (see --help)");
        return ExitCode::from(EXIT_USAGE_ERROR);
    }

    let strict = opts.mode == OutputMode::Check;
    let mut analyses = Vec::with_capacity(opts.files.len());
    for path in &opts.files {
        match inspect_file(path, strict) {
            Ok(a) => analyses.push(a),
            Err(err) => {
                eprintln!("FAIL {path}: {err}");
                return ExitCode::from(EXIT_RUNTIME_ERROR);
            }
        }
    }

    match opts.mode {
        OutputMode::Json => {
            let serialized = if analyses.len() == 1 {
                serde_json::to_string_pretty(&analyses[0])
            } else {
                serde_json::to_string_pretty(&analyses)
            };
            match serialized {
                Ok(out) => println!("{out}"),
                Err(err) => {
                    eprintln!("error: JSON serialization failed: {err}");
                    return ExitCode::from(EXIT_RUNTIME_ERROR);
                }
            }
        }
        OutputMode::Summary => {
            for (i, a) in analyses.iter().enumerate() {
                if i > 0 {
                    println!();
                }
                println!("{}", format_short_summary(a));
            }
        }
        OutputMode::Domain => {
            for (i, a) in analyses.iter().enumerate() {
                if i > 0 {
                    println!();
                }
                println!("{}", format_domain_summary(a));
            }
        }
        OutputMode::Check => {
            for a in &analyses {
                println!(
                    "OK {} | seed={} | S{} | {} ticks ({:.2}s) | CRC32={} | cps={}",
                    a.source.path,
                    a.header.seed,
                    a.header.start_level,
                    a.header.total_ticks,
                    a.header.duration_sec,
                    a.storage.crc32.hex,
                    a.checkpoints.len()
                );
            }
        }
    }

    ExitCode::SUCCESS
}
