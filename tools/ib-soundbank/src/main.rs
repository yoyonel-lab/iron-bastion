//! CLI frontend for `ib-soundbank`: packs SF2 into IBSF v1, renders WAVs, and verifies archives.

#![forbid(unsafe_code)]

use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

use ib_soundbank::{
    IBSF_FLAG_LOOPED, SoundbankError, build_curated_zones, decode_ibsf_zones, decode_ima_adpcm,
    load_sf2, render_ibsf_to_wav_dir, synth_procedural_wav_bank, write_ibsf,
};

const DEFAULT_SF2: &str = "/usr/share/sounds/sf2/FluidR3_GM.sf2";
const DEFAULT_OUT: &str = "assets/audio/bgm-bank.ibsf.bin";
const DEFAULT_SAMPLE_RATE: u32 = 22_050;
const EXIT_USAGE: u8 = 2;

#[derive(Debug)]
enum Mode {
    Pack {
        sf2_path: PathBuf,
        out_path: PathBuf,
        quiet: bool,
    },
    RenderWav {
        ibsf_path: PathBuf,
        wav_dir: PathBuf,
    },
    ProceduralWav {
        wav_dir: PathBuf,
        sample_rate: u32,
    },
    Verify {
        ibsf_path: PathBuf,
    },
}

#[derive(Debug)]
struct CliOpts {
    mode: Mode,
    show_help: bool,
}

fn parse_args(args: &[String]) -> Result<CliOpts, String> {
    let mut sf2_path: Option<PathBuf> = None;
    let mut out_path: Option<PathBuf> = None;
    let mut wav_dir: Option<PathBuf> = None;
    let mut verify_path: Option<PathBuf> = None;
    let mut procedural = false;
    let mut sample_rate: u32 = DEFAULT_SAMPLE_RATE;
    let mut quiet = false;
    let mut positional: Vec<String> = Vec::new();
    let mut show_help = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => show_help = true,
            "-q" | "--quiet" => quiet = true,
            "--procedural" => procedural = true,
            "--sf2" => {
                i += 1;
                let Some(v) = args.get(i) else {
                    return Err("missing value for --sf2".to_owned());
                };
                sf2_path = Some(PathBuf::from(v));
            }
            "--out" => {
                i += 1;
                let Some(v) = args.get(i) else {
                    return Err("missing value for --out".to_owned());
                };
                out_path = Some(PathBuf::from(v));
            }
            "--wav-dir" => {
                i += 1;
                let Some(v) = args.get(i) else {
                    return Err("missing value for --wav-dir".to_owned());
                };
                wav_dir = Some(PathBuf::from(v));
            }
            "--verify" => {
                i += 1;
                let Some(v) = args.get(i) else {
                    return Err("missing value for --verify".to_owned());
                };
                verify_path = Some(PathBuf::from(v));
            }
            "--sample-rate" => {
                i += 1;
                let Some(v) = args.get(i) else {
                    return Err("missing value for --sample-rate".to_owned());
                };
                sample_rate = v
                    .parse::<u32>()
                    .map_err(|_| format!("invalid --sample-rate '{v}'"))?;
                if sample_rate == 0 {
                    return Err("--sample-rate must be > 0".to_owned());
                }
            }
            arg if arg.starts_with('-') => return Err(format!("unknown flag '{arg}'")),
            pos => positional.push(pos.to_owned()),
        }
        i += 1;
    }

    if show_help {
        return Ok(CliOpts {
            mode: Mode::Pack {
                sf2_path: PathBuf::from(DEFAULT_SF2),
                out_path: PathBuf::from(DEFAULT_OUT),
                quiet,
            },
            show_help: true,
        });
    }

    if let Some(ibsf_path) = verify_path {
        return Ok(CliOpts {
            mode: Mode::Verify { ibsf_path },
            show_help: false,
        });
    }

    if let Some(dir) = wav_dir {
        if procedural {
            return Ok(CliOpts {
                mode: Mode::ProceduralWav {
                    wav_dir: dir,
                    sample_rate,
                },
                show_help: false,
            });
        }
        let ibsf_path = out_path
            .or_else(|| positional.first().map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from(DEFAULT_OUT));
        return Ok(CliOpts {
            mode: Mode::RenderWav {
                ibsf_path,
                wav_dir: dir,
            },
            show_help: false,
        });
    }

    let resolved_sf2 = sf2_path
        .or_else(|| positional.first().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from(DEFAULT_SF2));
    let resolved_out = out_path
        .or_else(|| positional.get(1).map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from(DEFAULT_OUT));

    Ok(CliOpts {
        mode: Mode::Pack {
            sf2_path: resolved_sf2,
            out_path: resolved_out,
            quiet,
        },
        show_help: false,
    })
}

fn print_help() {
    println!(
        "ib-soundbank — Pure-Rust SF2 -> IBSF v1 IMA-ADPCM packer & WAV pre-renderer\n\
         \n\
         USAGE:\n\
           ib-soundbank [OPTIONS] [SF2_PATH] [OUT_PATH]\n\
         \n\
         OPTIONS:\n\
           --sf2 <PATH>         Input SoundFont2 path (default: /usr/share/sounds/sf2/FluidR3_GM.sf2)\n\
           --out <PATH>         Output IBSF v1 path (default: assets/audio/bgm-bank.ibsf.bin)\n\
           --wav-dir <DIR>      Decode IBSF zones into 16-bit mono WAV files in <DIR>\n\
           --procedural         With --wav-dir, synthesize procedural DSP WAVs without SF2\n\
           --sample-rate <HZ>   Sample rate for --procedural (default: 22050)\n\
           --verify <IBSF>      Validate IBSF v1 binary & decode all ADPCM zones\n\
           -q, --quiet          Suppress per-zone table output\n\
           -h, --help           Show this help"
    );
}

fn run_cli(opts: CliOpts) -> Result<(), SoundbankError> {
    match opts.mode {
        Mode::Pack {
            sf2_path,
            out_path,
            quiet,
        } => {
            let raw = fs::read(&sf2_path).map_err(|source| SoundbankError::Io {
                path: sf2_path.display().to_string(),
                source,
            })?;
            let sf2 = load_sf2(&raw)?;
            let zones = build_curated_zones(&sf2)?;
            let total_bytes = write_ibsf(&zones, &out_path)?;
            if !quiet {
                for z in &zones {
                    let loop_str = if (z.flags & IBSF_FLAG_LOOPED) != 0 {
                        format!("loop={}..{}", z.loop_start, z.loop_end)
                    } else {
                        "oneshot".to_owned()
                    };
                    println!(
                        "  {:12} [{:3}-{:3}] root={:5.2} sr={:5} len={:6} ({:.2}s) {:18} {:6}B  <- {}",
                        z.kind,
                        z.key_lo,
                        z.key_hi,
                        f64::from(z.root_cents) / 100.0,
                        z.sr,
                        z.num_samples,
                        f64::from(z.num_samples) / f64::from(z.sr),
                        loop_str,
                        z.adpcm.len(),
                        z.src_name
                    );
                }
            }
            println!(
                "Wrote {} ({} zones, {} B / {:.1} KB)",
                out_path.display(),
                zones.len(),
                total_bytes,
                total_bytes as f64 / 1024.0
            );
        }
        Mode::RenderWav { ibsf_path, wav_dir } => {
            let raw = fs::read(&ibsf_path).map_err(|source| SoundbankError::Io {
                path: ibsf_path.display().to_string(),
                source,
            })?;
            let count = render_ibsf_to_wav_dir(&raw, &wav_dir)?;
            println!("Rendered {count} WAV files to {}", wav_dir.display());
        }
        Mode::ProceduralWav {
            wav_dir,
            sample_rate,
        } => {
            let count = synth_procedural_wav_bank(&wav_dir, sample_rate)?;
            println!(
                "Synthesized {count} procedural WAV files @ {sample_rate} Hz to {}",
                wav_dir.display()
            );
        }
        Mode::Verify { ibsf_path } => {
            let raw = fs::read(&ibsf_path).map_err(|source| SoundbankError::Io {
                path: ibsf_path.display().to_string(),
                source,
            })?;
            let zones = decode_ibsf_zones(&raw)?;
            for z in &zones {
                let slice = &raw[z.data_offset as usize..(z.data_offset + z.data_bytes) as usize];
                let pcm = decode_ima_adpcm(slice, z.num_samples as usize)?;
                if pcm.len() != z.num_samples as usize {
                    return Err(SoundbankError::Format(
                        "Decoded sample count mismatch".to_owned(),
                    ));
                }
            }
            println!(
                "Verified {} ({} zones, {} B)",
                ibsf_path.display(),
                zones.len(),
                raw.len()
            );
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let opts = match parse_args(&args) {
        Ok(o) => o,
        Err(msg) => {
            eprintln!("ib-soundbank: {msg}");
            return ExitCode::from(EXIT_USAGE);
        }
    };
    if opts.show_help {
        print_help();
        return ExitCode::SUCCESS;
    }
    if let Err(err) = run_cli(opts) {
        eprintln!("ib-soundbank: {err}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
