//! CLI entrypoint for the `ib-ao-baker` offline ambient occlusion atlas baker.
//!
//! Reads an `IBAO` v1 binary batch from `--in` (or stdin `-`), executes parallel raytraced
//! baking into `--out-dir`, and prints a JSON [`ib_ao_baker::BakeReport`] to stdout.

#![forbid(unsafe_code)]

use std::env;
use std::fs;
use std::io::{self, Read};
use std::path::PathBuf;
use std::process::ExitCode;

use ib_ao_baker::{BakerError, decode_bake_batch, run_bake_batch};

/// Process exit code for invalid CLI arguments or missing flag values.
const EXIT_USAGE_ERROR: u8 = 2;
/// Default output directory for baked `_ao.raw` and `_ao.webp` atlas files.
const DEFAULT_OUT_DIR: &str = "assets/ao";

#[derive(Debug)]
struct CliOpts {
    input: String,
    out_dir: PathBuf,
    raw_override: Option<bool>,
    jobs: Option<usize>,
    show_help: bool,
}

fn parse_args(args: &[String]) -> Result<CliOpts, String> {
    let mut input: Option<String> = None;
    let mut out_dir: Option<PathBuf> = None;
    let mut raw_override: Option<bool> = None;
    let mut jobs: Option<usize> = None;
    let mut show_help = false;

    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "-h" | "--help" => show_help = true,
            "--raw" => raw_override = Some(true),
            "--webp" => raw_override = Some(false),
            "--in" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    return Err("missing value for --in".to_owned());
                };
                input = Some(val.clone());
            }
            "--out-dir" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    return Err("missing value for --out-dir".to_owned());
                };
                out_dir = Some(PathBuf::from(val));
            }
            "--jobs" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    return Err("missing value for --jobs".to_owned());
                };
                let parsed = val
                    .parse::<usize>()
                    .map_err(|_| format!("invalid --jobs value '{val}'"))?;
                if parsed == 0 {
                    return Err("--jobs must be >= 1".to_owned());
                }
                jobs = Some(parsed);
            }
            other if other.starts_with("--in=") => input = Some(other[5..].to_owned()),
            other if other.starts_with("--out-dir=") => {
                out_dir = Some(PathBuf::from(&other[10..]));
            }
            other if other.starts_with("--jobs=") => {
                let val = &other[7..];
                let parsed = val
                    .parse::<usize>()
                    .map_err(|_| format!("invalid --jobs value '{val}'"))?;
                if parsed == 0 {
                    return Err("--jobs must be >= 1".to_owned());
                }
                jobs = Some(parsed);
            }
            other if other.starts_with('-') => {
                return Err(format!("unknown flag '{other}'"));
            }
            other => {
                if input.is_none() {
                    input = Some(other.to_owned());
                } else {
                    return Err(format!("unexpected positional argument '{other}'"));
                }
            }
        }
        i += 1;
    }

    Ok(CliOpts {
        input: input.unwrap_or_else(|| "-".to_owned()),
        out_dir: out_dir.unwrap_or_else(|| PathBuf::from(DEFAULT_OUT_DIR)),
        raw_override,
        jobs,
        show_help,
    })
}

fn read_input(path: &str) -> Result<Vec<u8>, BakerError> {
    if path == "-" {
        let mut buf = Vec::new();
        io::stdin()
            .read_to_end(&mut buf)
            .map_err(|source| BakerError::Io {
                path: "<stdin>".to_owned(),
                source,
            })?;
        return Ok(buf);
    }
    fs::read(path).map_err(|source| BakerError::Io {
        path: path.to_owned(),
        source,
    })
}

fn run(opts: &CliOpts) -> Result<(), BakerError> {
    let raw_bytes = read_input(&opts.input)?;
    let batch = decode_bake_batch(&raw_bytes)?;
    let report = run_bake_batch(&batch, &opts.out_dir, opts.raw_override, opts.jobs)?;
    let json = serde_json::to_string(&report).map_err(|e| BakerError::Json(e.to_string()))?;
    println!("{json}");
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let opts = match parse_args(&args) {
        Ok(o) => o,
        Err(msg) => {
            eprintln!("ib-ao-baker: {msg}");
            return ExitCode::from(EXIT_USAGE_ERROR);
        }
    };
    if opts.show_help {
        println!(
            "Usage: ib-ao-baker [--in <file|->] [--out-dir <dir>] [--raw|--webp] [--jobs <n>]"
        );
        return ExitCode::SUCCESS;
    }
    match run(&opts) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("ib-ao-baker: {err}");
            ExitCode::FAILURE
        }
    }
}
