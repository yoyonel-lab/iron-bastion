//! Pure-Rust SF2 to IBSF v1 IMA-ADPCM soundbank packer and WAV pre-renderer.
//!
//! Parses SoundFont 2 (`RIFF`/`sfbk`) sample headers and preset/instrument bags, extracts the
//! 28 curated Iron Bastion BGM zones, downsamples and peak-normalizes mono 16-bit PCM, encodes
//! 4-bit IMA-ADPCM payloads into the little-endian `IBSF` v1 binary format, and optionally
//! renders 16-bit mono PCM WAV files (decoded from IBSF or synthesized procedurally).

#![forbid(unsafe_code)]

use std::error::Error;
use std::fmt;
use std::fs;
use std::path::Path;

use rayon::prelude::*;

/// Four-byte magic identifier at the start of every IBSF container (`b"IBSF"`).
pub const IBSF_MAGIC: &[u8; 4] = b"IBSF";
/// Supported IBSF binary format version (`1`).
pub const IBSF_VERSION: u16 = 1;
/// Size in bytes of the fixed IBSF file header (`magic[4] + version[2] + zone_count[2] + reserved[4]`).
pub const IBSF_HEADER_BYTES: usize = 12;
/// Size in bytes of each zone descriptor record in the IBSF zone table.
pub const IBSF_ENTRY_BYTES: usize = 32;
/// Zone flag bit (`0x01`) indicating the zone loops between `loop_start` and `loop_end`.
pub const IBSF_FLAG_LOOPED: u8 = 1;
/// Zone flag bit (`0x02`) indicating an unpitched percussion zone.
pub const IBSF_FLAG_PERCUSSION: u8 = 2;

/// Ordered table of canonical instrument/percussion names indexed by `kind_id` (`0..13`).
pub const IBSF_KINDS: [&str; 13] = [
    "trumpet",
    "strings",
    "lead_strings",
    "bass",
    "timpani",
    "snare",
    "snare_ghost",
    "bongo_lo",
    "bongo_hi",
    "shaker",
    "dkc_pad",
    "marimba",
    "pan_flute",
];

const RIFF_HEADER_BYTES: usize = 12;
const RIFF_CHUNK_HEADER_BYTES: usize = 8;
const SF2_PHDR_BYTES: usize = 38;
const SF2_PBAG_BYTES: usize = 4;
const SF2_PGEN_BYTES: usize = 4;
const SF2_INST_BYTES: usize = 22;
const SF2_IBAG_BYTES: usize = 4;
const SF2_IGEN_BYTES: usize = 4;
const SF2_SHDR_BYTES: usize = 46;
const SF2_NAME_BYTES: usize = 20;

const SF2_GEN_INSTRUMENT: u16 = 41;
const SF2_GEN_KEY_RANGE: u16 = 43;
const SF2_GEN_COARSE_TUNE: u16 = 51;
const SF2_GEN_FINE_TUNE: u16 = 52;
const SF2_GEN_SAMPLE_ID: u16 = 53;
const SF2_GEN_SAMPLE_MODES: u16 = 54;
const SF2_GEN_OVERRIDING_ROOT_KEY: u16 = 58;
const SF2_SAMPLE_TYPE_MONO: u16 = 1;
const SF2_SAMPLE_TYPE_LEFT: u16 = 4;
const SF2_DEFAULT_KEY_RANGE: u16 = 0x7F00;
const SF2_MIN_LOOP_SAMPLES: u32 = 32;
const SEMITONE_CENTS: i32 = 100;

const PCM_I16_MIN_F64: f64 = -32_768.0;
const PCM_I16_MAX_F64: f64 = 32_767.0;
const PCM_I16_MIN_I32: i32 = -32_768;
const PCM_I16_MAX_I32: i32 = 32_767;
const MIN_NORMALIZE_PEAK: i32 = 64;

const IMA_ADPCM_HEADER_BYTES: usize = 4;
const IMA_STEP_INDEX_MAX: i32 = 88;

const CURATED_ZONE_COUNT: usize = 28;
const CURATED_TARGET_PEAK: f64 = 0.88;
const CURATED_FADEOUT_SEC: f64 = 0.08;
const LOOP_TAIL_GUARD_SAMPLES: usize = 8;

const WAV_HEADER_BYTES: usize = 44;
const WAV_RIFF_SIZE_OVERHEAD: u32 = 36;
const WAV_FMT_CHUNK_BYTES: u32 = 16;
const WAV_FORMAT_PCM: u16 = 1;
const WAV_CHANNELS_MONO: u16 = 1;
const WAV_BITS_PER_SAMPLE: u16 = 16;
const WAV_BLOCK_ALIGN_MONO16: u16 = 2;

const PROCEDURAL_DECAY_RATE: f64 = 6.0;
const PROCEDURAL_HARMONIC2_GAIN: f64 = 0.35;
const PROCEDURAL_AMP: f64 = 24_000.0;

const IMA_INDEX_TABLE: [i32; 16] = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const IMA_STEP_TABLE: [i32; 89] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

/// Errors returned while parsing SF2/IBSF binaries, encoding ADPCM, or reading/writing files.
#[derive(Debug)]
pub enum SoundbankError {
    /// Filesystem I/O failure associated with `path`.
    Io {
        /// Display path involved in the failing filesystem operation.
        path: String,
        /// Underlying OS I/O error.
        source: std::io::Error,
    },
    /// Structural, magic/version, or bounds error in SF2, IBSF, or IMA-ADPCM data.
    Format(String),
}

impl fmt::Display for SoundbankError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io { path, source } => write!(f, "I/O error on '{path}': {source}"),
            Self::Format(msg) => write!(f, "{msg}"),
        }
    }
}

impl Error for SoundbankError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            Self::Format(_) => None,
        }
    }
}

/// Metadata for a single mono or left-channel zone extracted from an SF2 preset.
#[derive(Debug, Clone)]
pub struct Sf2ZoneMeta {
    /// Sample header name (`shdr.achSampleName`, trimmed Latin-1).
    pub name: String,
    /// Lowest MIDI key number (`0..=127`) mapped to this zone.
    pub key_lo: u8,
    /// Highest MIDI key number (`0..=127`) mapped to this zone.
    pub key_hi: u8,
    /// Effective root pitch in cents (`(overridingRootKey - coarseTune) * 100 - fineTune`).
    pub root_cents: i16,
    /// Whether SF2 `sampleModes` bit 0 is set and loop length exceeds 32 samples.
    pub looped: bool,
    /// Sample rate in Hz from the SF2 sample header.
    pub sr: u32,
    /// Start sample index inside the SF2 `sdta/smpl` chunk.
    pub s_start: u32,
    /// Exclusive end sample index inside the SF2 `sdta/smpl` chunk.
    pub s_end: u32,
    /// Loop start offset in samples relative to `s_start`.
    pub loop_start: u32,
    /// Loop end offset in samples relative to `s_start`.
    pub loop_end: u32,
}

/// Processed and IMA-ADPCM-encoded zone ready for serialization into an IBSF v1 container.
#[derive(Debug, Clone)]
pub struct PackedZone {
    /// Canonical instrument/percussion name matching [`IBSF_KINDS`].
    pub kind: &'static str,
    /// Index into [`IBSF_KINDS`] written into the IBSF zone table.
    pub kind_id: u8,
    /// Lowest MIDI key number (`0..=127`) mapped to this zone.
    pub key_lo: u8,
    /// Highest MIDI key number (`0..=127`) mapped to this zone.
    pub key_hi: u8,
    /// Bitmask combining [`IBSF_FLAG_LOOPED`] (`1`) and [`IBSF_FLAG_PERCUSSION`] (`2`).
    pub flags: u8,
    /// Effective root pitch in cents (see [`Sf2ZoneMeta::root_cents`]).
    pub root_cents: i16,
    /// Playback gain multiplier scaled by `1000` (e.g., `920` = `0.92`).
    pub gain_x1000: u16,
    /// Output sample rate in Hz after optional linear downsampling.
    pub sr: u32,
    /// Total number of decoded PCM samples contained in `adpcm`.
    pub num_samples: u32,
    /// Loop start offset in samples (`0` when unlooped).
    pub loop_start: u32,
    /// Loop end offset in samples (`0` when unlooped).
    pub loop_end: u32,
    /// IMA-ADPCM encoded payload (4-byte header `[predictor_i16_le, step_idx_u8, 0]` + packed nibbles).
    pub adpcm: Vec<u8>,
    /// Original SF2 sample header name used to populate this zone.
    pub src_name: String,
}

/// Zone entry parsed from a serialized IBSF v1 byte buffer.
#[derive(Debug, Clone)]
pub struct DecodedIbsfZone {
    /// Index into [`IBSF_KINDS`] (`0..13`).
    pub kind_id: u8,
    /// Lowest MIDI key number (`0..=127`).
    pub key_lo: u8,
    /// Highest MIDI key number (`0..=127`).
    pub key_hi: u8,
    /// Bitmask combining [`IBSF_FLAG_LOOPED`] (`1`) and [`IBSF_FLAG_PERCUSSION`] (`2`).
    pub flags: u8,
    /// Effective root pitch in cents.
    pub root_cents: i16,
    /// Playback gain multiplier scaled by `1000`.
    pub gain_x1000: u16,
    /// Sample rate in Hz.
    pub sr: u32,
    /// Total PCM sample count to decode from `adpcm`.
    pub num_samples: u32,
    /// Loop start offset in samples (`0` when unlooped).
    pub loop_start: u32,
    /// Loop end offset in samples (`0` when unlooped).
    pub loop_end: u32,
    /// Byte offset of this zone's IMA-ADPCM block from the start of the IBSF buffer.
    pub data_offset: u32,
    /// Unpadded byte length of this zone's IMA-ADPCM block.
    pub data_bytes: u32,
}

#[derive(Debug)]
struct Phdr {
    preset: u16,
    bank: u16,
    bag_ndx: u16,
}

#[derive(Debug)]
struct Inst {
    bag_ndx: u16,
}

#[derive(Debug)]
struct Shdr {
    name: String,
    start: u32,
    end: u32,
    loop_start: u32,
    loop_end: u32,
    sample_rate: u32,
    original_pitch: u8,
    pitch_correction: i8,
    sample_type: u16,
}

/// Parsed SoundFont 2 (`RIFF`/`sfbk`) directory tables borrowing the underlying `smpl` PCM slice.
#[derive(Debug)]
pub struct Sf2Data<'a> {
    raw: &'a [u8],
    smpl_range: (usize, usize),
    phdrs: Vec<Phdr>,
    pbag_gen_ndx: Vec<u16>,
    pgens: Vec<(u16, i16)>,
    insts: Vec<Inst>,
    ibag_gen_ndx: Vec<u16>,
    igens: Vec<(u16, i16)>,
    shdrs: Vec<Shdr>,
}

fn read_u16_le(buf: &[u8], off: usize) -> Result<u16, SoundbankError> {
    let slice = buf
        .get(off..off + 2)
        .ok_or_else(|| SoundbankError::Format("unexpected EOF reading u16".to_owned()))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_i16_le(buf: &[u8], off: usize) -> Result<i16, SoundbankError> {
    let slice = buf
        .get(off..off + 2)
        .ok_or_else(|| SoundbankError::Format("unexpected EOF reading i16".to_owned()))?;
    Ok(i16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Result<u32, SoundbankError> {
    let slice = buf
        .get(off..off + 4)
        .ok_or_else(|| SoundbankError::Format("unexpected EOF reading u32".to_owned()))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn decode_latin1_trimmed(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    let s: String = bytes[..end].iter().map(|&b| char::from(b)).collect();
    s.trim().to_owned()
}

fn iter_riff_chunks(buf: &[u8], start: usize, end: usize) -> Vec<([u8; 4], usize, usize)> {
    let mut chunks = Vec::new();
    let mut pos = start;
    while pos + RIFF_CHUNK_HEADER_BYTES <= end {
        let cid = [buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]];
        let sz =
            u32::from_le_bytes([buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]]) as usize;
        let payload_start = pos + RIFF_CHUNK_HEADER_BYTES;
        let Some(payload_end) = payload_start.checked_add(sz) else {
            break;
        };
        if payload_end > end {
            break;
        }
        chunks.push((cid, payload_start, payload_end));
        let pad = sz & 1;
        let Some(next) = payload_end.checked_add(pad) else {
            break;
        };
        pos = next;
    }
    chunks
}

/// Parses a SoundFont 2 (`RIFF`/`sfbk`) binary buffer into [`Sf2Data`].
///
/// Validates the RIFF header and indexes `sdta/smpl` along with all seven required `pdta` sub-chunks.
///
/// # Errors
///
/// Returns [`SoundbankError::Format`] if the buffer is not a valid `RIFF`/`sfbk` container,
/// is missing any required `sdta`/`pdta` chunk, or ends unexpectedly inside a record.
pub fn load_sf2(data: &[u8]) -> Result<Sf2Data<'_>, SoundbankError> {
    if data.len() < RIFF_HEADER_BYTES || &data[..4] != b"RIFF" || &data[8..12] != b"sfbk" {
        return Err(SoundbankError::Format(
            "Not a valid SF2 RIFF/sfbk file".to_owned(),
        ));
    }

    let mut smpl_range: Option<(usize, usize)> = None;
    let mut phdr_range: Option<(usize, usize)> = None;
    let mut pbag_range: Option<(usize, usize)> = None;
    let mut pgen_range: Option<(usize, usize)> = None;
    let mut inst_range: Option<(usize, usize)> = None;
    let mut ibag_range: Option<(usize, usize)> = None;
    let mut igen_range: Option<(usize, usize)> = None;
    let mut shdr_range: Option<(usize, usize)> = None;

    for (cid, s, e) in iter_riff_chunks(data, RIFF_HEADER_BYTES, data.len()) {
        if &cid == b"LIST" && s + 4 <= e {
            let ltype = [data[s], data[s + 1], data[s + 2], data[s + 3]];
            for (c2, s2, e2) in iter_riff_chunks(data, s + 4, e) {
                match (&ltype, &c2) {
                    (b"sdta", b"smpl") => smpl_range = Some((s2, e2)),
                    (b"pdta", b"phdr") => phdr_range = Some((s2, e2)),
                    (b"pdta", b"pbag") => pbag_range = Some((s2, e2)),
                    (b"pdta", b"pgen") => pgen_range = Some((s2, e2)),
                    (b"pdta", b"inst") => inst_range = Some((s2, e2)),
                    (b"pdta", b"ibag") => ibag_range = Some((s2, e2)),
                    (b"pdta", b"igen") => igen_range = Some((s2, e2)),
                    (b"pdta", b"shdr") => shdr_range = Some((s2, e2)),
                    _ => {}
                }
            }
        }
    }

    let smpl_range = smpl_range
        .ok_or_else(|| SoundbankError::Format("SF2 missing sdta/smpl chunk".to_owned()))?;
    let (ps, pe) = phdr_range
        .ok_or_else(|| SoundbankError::Format("SF2 missing pdta/phdr chunk".to_owned()))?;
    let (pbs, pbe) = pbag_range
        .ok_or_else(|| SoundbankError::Format("SF2 missing pdta/pbag chunk".to_owned()))?;
    let (pgs, pge) = pgen_range
        .ok_or_else(|| SoundbankError::Format("SF2 missing pdta/pgen chunk".to_owned()))?;
    let (is_, ie) = inst_range
        .ok_or_else(|| SoundbankError::Format("SF2 missing pdta/inst chunk".to_owned()))?;
    let (ibs, ibe) = ibag_range
        .ok_or_else(|| SoundbankError::Format("SF2 missing pdta/ibag chunk".to_owned()))?;
    let (igs, ige) = igen_range
        .ok_or_else(|| SoundbankError::Format("SF2 missing pdta/igen chunk".to_owned()))?;
    let (ss, se) = shdr_range
        .ok_or_else(|| SoundbankError::Format("SF2 missing pdta/shdr chunk".to_owned()))?;

    let mut phdrs = Vec::with_capacity((pe - ps) / SF2_PHDR_BYTES);
    for p in (ps..pe).step_by(SF2_PHDR_BYTES) {
        if p + SF2_PHDR_BYTES > pe {
            break;
        }
        phdrs.push(Phdr {
            preset: read_u16_le(data, p + SF2_NAME_BYTES)?,
            bank: read_u16_le(data, p + SF2_NAME_BYTES + 2)?,
            bag_ndx: read_u16_le(data, p + SF2_NAME_BYTES + 4)?,
        });
    }

    let mut pbag_gen_ndx = Vec::with_capacity((pbe - pbs) / SF2_PBAG_BYTES);
    for p in (pbs..pbe).step_by(SF2_PBAG_BYTES) {
        if p + SF2_PBAG_BYTES > pbe {
            break;
        }
        pbag_gen_ndx.push(read_u16_le(data, p)?);
    }

    let mut pgens = Vec::with_capacity((pge - pgs) / SF2_PGEN_BYTES);
    for p in (pgs..pge).step_by(SF2_PGEN_BYTES) {
        if p + SF2_PGEN_BYTES > pge {
            break;
        }
        pgens.push((read_u16_le(data, p)?, read_i16_le(data, p + 2)?));
    }

    let mut insts = Vec::with_capacity((ie - is_) / SF2_INST_BYTES);
    for p in (is_..ie).step_by(SF2_INST_BYTES) {
        if p + SF2_INST_BYTES > ie {
            break;
        }
        insts.push(Inst {
            bag_ndx: read_u16_le(data, p + SF2_NAME_BYTES)?,
        });
    }

    let mut ibag_gen_ndx = Vec::with_capacity((ibe - ibs) / SF2_IBAG_BYTES);
    for p in (ibs..ibe).step_by(SF2_IBAG_BYTES) {
        if p + SF2_IBAG_BYTES > ibe {
            break;
        }
        ibag_gen_ndx.push(read_u16_le(data, p)?);
    }

    let mut igens = Vec::with_capacity((ige - igs) / SF2_IGEN_BYTES);
    for p in (igs..ige).step_by(SF2_IGEN_BYTES) {
        if p + SF2_IGEN_BYTES > ige {
            break;
        }
        igens.push((read_u16_le(data, p)?, read_i16_le(data, p + 2)?));
    }

    let mut shdrs = Vec::with_capacity((se - ss) / SF2_SHDR_BYTES);
    for p in (ss..se).step_by(SF2_SHDR_BYTES) {
        if p + SF2_SHDR_BYTES > se {
            break;
        }
        let pitch_corr_byte = data[p + 41];
        shdrs.push(Shdr {
            name: decode_latin1_trimmed(&data[p..p + SF2_NAME_BYTES]),
            start: read_u32_le(data, p + SF2_NAME_BYTES)?,
            end: read_u32_le(data, p + 24)?,
            loop_start: read_u32_le(data, p + 28)?,
            loop_end: read_u32_le(data, p + 32)?,
            sample_rate: read_u32_le(data, p + 36)?,
            original_pitch: data[p + 40],
            pitch_correction: i8::from_le_bytes([pitch_corr_byte]),
            sample_type: read_u16_le(data, p + 44)?,
        });
    }

    Ok(Sf2Data {
        raw: data,
        smpl_range,
        phdrs,
        pbag_gen_ndx,
        pgens,
        insts,
        ibag_gen_ndx,
        igens,
        shdrs,
    })
}

fn find_gen(gens: &[(u16, i16)], oper: u16) -> Option<i16> {
    gens.iter()
        .rev()
        .find(|&&(op, _)| op == oper)
        .map(|&(_, amt)| amt)
}

/// Extracts all mono and left-channel zones for a given MIDI `(bank, preset)` pair.
///
/// Resolves preset/instrument global zones, `keyRange`, `overridingRootKey`, `coarseTune`,
/// `fineTune`, and `sampleModes`, skipping right-channel stereo mates (`sample_type == 2` or trailing `'R'`).
pub fn extract_preset_zones(sf2: &Sf2Data<'_>, bank: u16, preset: u16) -> Vec<Sf2ZoneMeta> {
    let mut results = Vec::new();
    let mut seen_inst = Vec::new();

    if sf2.phdrs.len() < 2 {
        return results;
    }

    for i in 0..sf2.phdrs.len() - 1 {
        let ph = &sf2.phdrs[i];
        if ph.bank != bank || ph.preset != preset {
            continue;
        }
        let bag0 = ph.bag_ndx as usize;
        let bag1 = sf2.phdrs[i + 1].bag_ndx as usize;
        if bag1 > sf2.pbag_gen_ndx.len().saturating_sub(1) || bag0 > bag1 {
            continue;
        }

        let mut p_glob: &[(u16, i16)] = &[];
        for b in bag0..bag1 {
            let g0 = sf2.pbag_gen_ndx[b] as usize;
            let g1 = sf2.pbag_gen_ndx[b + 1] as usize;
            if g1 > sf2.pgens.len() || g0 > g1 {
                continue;
            }
            let gens = &sf2.pgens[g0..g1];
            let Some(iid_raw) = find_gen(gens, SF2_GEN_INSTRUMENT) else {
                p_glob = gens;
                continue;
            };
            let iid = iid_raw as u16 as usize;
            if seen_inst.contains(&iid) || iid + 1 >= sf2.insts.len() {
                continue;
            }
            seen_inst.push(iid);

            let p_ct = find_gen(gens, SF2_GEN_COARSE_TUNE)
                .or_else(|| find_gen(p_glob, SF2_GEN_COARSE_TUNE))
                .unwrap_or(0) as i32;
            let p_ft = find_gen(gens, SF2_GEN_FINE_TUNE)
                .or_else(|| find_gen(p_glob, SF2_GEN_FINE_TUNE))
                .unwrap_or(0) as i32;
            let ib0 = sf2.insts[iid].bag_ndx as usize;
            let ib1 = sf2.insts[iid + 1].bag_ndx as usize;
            if ib1 > sf2.ibag_gen_ndx.len().saturating_sub(1) || ib0 > ib1 {
                continue;
            }

            let mut i_glob: &[(u16, i16)] = &[];
            for ib in ib0..ib1 {
                let ig0 = sf2.ibag_gen_ndx[ib] as usize;
                let ig1 = sf2.ibag_gen_ndx[ib + 1] as usize;
                if ig1 > sf2.igens.len() || ig0 > ig1 {
                    continue;
                }
                let ig = &sf2.igens[ig0..ig1];
                let Some(sid_raw) = find_gen(ig, SF2_GEN_SAMPLE_ID) else {
                    i_glob = ig;
                    continue;
                };
                let sid = sid_raw as u16 as usize;
                let Some(sh) = sf2.shdrs.get(sid) else {
                    continue;
                };
                if sh.sample_type != SF2_SAMPLE_TYPE_MONO && sh.sample_type != SF2_SAMPLE_TYPE_LEFT
                {
                    continue;
                }
                if sh.name.ends_with('R') {
                    continue;
                }
                let kr_raw = find_gen(ig, SF2_GEN_KEY_RANGE)
                    .or_else(|| find_gen(i_glob, SF2_GEN_KEY_RANGE))
                    .unwrap_or(SF2_DEFAULT_KEY_RANGE as i16) as u16;
                let k_lo = (kr_raw & 0xFF) as u8;
                let k_hi = ((kr_raw >> 8) & 0xFF) as u8;
                let root = find_gen(ig, SF2_GEN_OVERRIDING_ROOT_KEY)
                    .or_else(|| find_gen(i_glob, SF2_GEN_OVERRIDING_ROOT_KEY))
                    .map(|v| v as i32)
                    .unwrap_or(sh.original_pitch as i32);
                let ct = find_gen(ig, SF2_GEN_COARSE_TUNE)
                    .or_else(|| find_gen(i_glob, SF2_GEN_COARSE_TUNE))
                    .unwrap_or(0) as i32
                    + p_ct;
                let ft = find_gen(ig, SF2_GEN_FINE_TUNE)
                    .or_else(|| find_gen(i_glob, SF2_GEN_FINE_TUNE))
                    .unwrap_or(0) as i32
                    + p_ft
                    + sh.pitch_correction as i32;
                let eff_root_cents = ((root - ct) * SEMITONE_CENTS - ft) as i16;
                let loop_mode = find_gen(ig, SF2_GEN_SAMPLE_MODES)
                    .or_else(|| find_gen(i_glob, SF2_GEN_SAMPLE_MODES))
                    .unwrap_or(0);
                let looped =
                    (loop_mode & 1) == 1 && sh.loop_end > sh.loop_start + SF2_MIN_LOOP_SAMPLES;
                results.push(Sf2ZoneMeta {
                    name: sh.name.clone(),
                    key_lo: k_lo,
                    key_hi: k_hi,
                    root_cents: eff_root_cents,
                    looped,
                    sr: sh.sample_rate,
                    s_start: sh.start,
                    s_end: sh.end,
                    loop_start: sh.loop_start.saturating_sub(sh.start),
                    loop_end: sh.loop_end.saturating_sub(sh.start),
                });
            }
        }
    }
    results
}

fn read_pcm_mono(sf2: &Sf2Data<'_>, s_start: u32, s_end: u32) -> Result<Vec<i16>, SoundbankError> {
    let start_off = sf2.smpl_range.0 + (s_start as usize) * 2;
    let end_off = sf2.smpl_range.0 + (s_end as usize) * 2;
    if end_off > sf2.smpl_range.1 || start_off > end_off {
        return Err(SoundbankError::Format(format!(
            "SF2 PCM slice out of bounds: {s_start}..{s_end}"
        )));
    }
    let slice = &sf2.raw[start_off..end_off];
    let mut out = Vec::with_capacity(slice.len() / 2);
    for &pair in slice.as_chunks::<2>().0 {
        out.push(i16::from_le_bytes(pair));
    }
    Ok(out)
}

/// Linearly downsamples mono 16-bit PCM from `src_sr` Hz to `dst_sr` Hz.
///
/// Returns an unmodified copy when `dst_sr >= src_sr` or `samples.len() <= 1`.
/// Uses IEEE round-ties-to-even to match Python/NumPy rounding parity.
pub fn downsample_linear(samples: &[i16], src_sr: u32, dst_sr: u32) -> Vec<i16> {
    if dst_sr >= src_sr || samples.len() <= 1 {
        return samples.to_vec();
    }
    let ratio = src_sr as f64 / dst_sr as f64;
    let out_len = ((samples.len() as f64 / ratio) as usize).max(2);
    let mut out = Vec::with_capacity(out_len);
    let n_minus_1 = samples.len() - 1;
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = (pos as usize).min(n_minus_1);
        let frac = pos - idx as f64;
        let s0 = samples[idx] as f64;
        let s1 = if idx < n_minus_1 {
            samples[idx + 1] as f64
        } else {
            s0
        };
        let v = (s0 + (s1 - s0) * frac)
            .round_ties_even()
            .clamp(PCM_I16_MIN_F64, PCM_I16_MAX_F64);
        out.push(v as i16);
    }
    out
}

/// Peak-normalizes mono 16-bit PCM so its absolute maximum reaches `target_peak` of full scale.
///
/// Samples whose peak amplitude is below `64` are returned unchanged to avoid amplifying near-silence.
pub fn normalize_pcm(samples: &[i16], target_peak: f64) -> Vec<i16> {
    let peak = samples.iter().map(|&s| (s as i32).abs()).max().unwrap_or(0);
    if peak < MIN_NORMALIZE_PEAK {
        return samples.to_vec();
    }
    let scale = (target_peak * PCM_I16_MAX_F64) / peak as f64;
    samples
        .iter()
        .map(|&s| {
            ((s as f64) * scale)
                .round_ties_even()
                .clamp(PCM_I16_MIN_F64, PCM_I16_MAX_F64) as i16
        })
        .collect()
}

/// Applies a quadratic `(1 - i / (f - 1))^2` fade-out across the final `fade_samples` samples.
pub fn apply_fadeout(samples: &[i16], fade_samples: usize) -> Vec<i16> {
    let n = samples.len();
    let f = fade_samples.min(n);
    if f <= 1 {
        return samples.to_vec();
    }
    let mut out = samples.to_vec();
    let start = n - f;
    for i in 0..f {
        let t = 1.0 - (i as f64 / (f - 1) as f64);
        out[start + i] = ((out[start + i] as f64) * (t * t)).round_ties_even() as i16;
    }
    out
}

/// Encodes mono 16-bit PCM into a 4-byte header (`predictor_i16_le`, `step_idx_u8`, `0`) plus packed 4-bit IMA-ADPCM nibbles.
///
/// Low nibble carries the even sample delta and high nibble carries the odd sample delta.
pub fn encode_ima_adpcm(samples: &[i16]) -> Vec<u8> {
    if samples.is_empty() {
        return Vec::new();
    }
    let mut predictor = samples[0] as i32;
    let mut step_idx: i32 = 0;
    let mut out = Vec::with_capacity(IMA_ADPCM_HEADER_BYTES + samples.len().div_ceil(2));
    out.extend_from_slice(&(predictor as i16).to_le_bytes());
    out.push(step_idx as u8);
    out.push(0);

    let mut pending_lo: Option<u8> = None;
    for &s in &samples[1..] {
        let mut step = IMA_STEP_TABLE[step_idx as usize];
        let mut diff = s as i32 - predictor;
        let mut nib: u8 = 0;
        if diff < 0 {
            nib = 8;
            diff = -diff;
        }
        let mut delta = step >> 3;
        if diff >= step {
            nib |= 4;
            diff -= step;
            delta += step;
        }
        step >>= 1;
        if diff >= step {
            nib |= 2;
            diff -= step;
            delta += step;
        }
        step >>= 1;
        if diff >= step {
            nib |= 1;
            delta += step;
        }
        if (nib & 8) != 0 {
            predictor -= delta;
        } else {
            predictor += delta;
        }
        predictor = predictor.clamp(PCM_I16_MIN_I32, PCM_I16_MAX_I32);
        step_idx = (step_idx + IMA_INDEX_TABLE[nib as usize]).clamp(0, IMA_STEP_INDEX_MAX);
        if let Some(lo) = pending_lo.take() {
            out.push(lo | (nib << 4));
        } else {
            pending_lo = Some(nib);
        }
    }
    if let Some(lo) = pending_lo {
        out.push(lo);
    }
    out
}

/// Decodes `num_samples` mono 16-bit PCM samples from an IMA-ADPCM block written by [`encode_ima_adpcm`].
///
/// # Errors
///
/// Returns [`SoundbankError::Format`] if `num_samples > 0` and `data` is shorter than the 4-byte header
/// or runs out of nibble bytes before `num_samples` are produced.
pub fn decode_ima_adpcm(data: &[u8], num_samples: usize) -> Result<Vec<i16>, SoundbankError> {
    if num_samples == 0 {
        return Ok(Vec::new());
    }
    if data.len() < IMA_ADPCM_HEADER_BYTES {
        return Err(SoundbankError::Format(
            "Truncated IMA-ADPCM header (< 4 bytes)".to_owned(),
        ));
    }
    let mut predictor = i16::from_le_bytes([data[0], data[1]]) as i32;
    let mut step_idx = (data[2] as i32).clamp(0, IMA_STEP_INDEX_MAX);
    let mut out = Vec::with_capacity(num_samples);
    out.push(predictor as i16);

    let payload = &data[IMA_ADPCM_HEADER_BYTES..];
    for i in 1..num_samples {
        let byte_idx = (i - 1) / 2;
        let Some(&b) = payload.get(byte_idx) else {
            return Err(SoundbankError::Format(
                "Truncated IMA-ADPCM nibble stream".to_owned(),
            ));
        };
        let nib = if ((i - 1) & 1) == 0 {
            b & 0x0F
        } else {
            (b >> 4) & 0x0F
        };
        let step = IMA_STEP_TABLE[step_idx as usize];
        let mut diff = step >> 3;
        if (nib & 4) != 0 {
            diff += step;
        }
        if (nib & 2) != 0 {
            diff += step >> 1;
        }
        if (nib & 1) != 0 {
            diff += step >> 2;
        }
        if (nib & 8) != 0 {
            predictor -= diff;
        } else {
            predictor += diff;
        }
        predictor = predictor.clamp(PCM_I16_MIN_I32, PCM_I16_MAX_I32);
        step_idx = (step_idx + IMA_INDEX_TABLE[nib as usize]).clamp(0, IMA_STEP_INDEX_MAX);
        out.push(predictor as i16);
    }
    Ok(out)
}

#[derive(Debug, Clone, Copy)]
struct ZoneSpec {
    kind: &'static str,
    kind_id: u8,
    k_lo: u8,
    k_hi: u8,
    gain: f64,
    keep_loop: bool,
    target_sr: Option<u32>,
    max_sec: Option<f64>,
    bank: u16,
    preset: u16,
    sample_name: &'static str,
}

fn kind_id_of(kind: &str) -> u8 {
    IBSF_KINDS.iter().position(|&k| k == kind).unwrap_or(0) as u8
}

fn curated_specs() -> Vec<ZoneSpec> {
    let mut specs = Vec::with_capacity(CURATED_ZONE_COUNT);
    let mut push = |kind: &'static str,
                    k_lo: u8,
                    k_hi: u8,
                    gain: f64,
                    keep_loop: bool,
                    target_sr: Option<u32>,
                    max_sec: Option<f64>,
                    bank: u16,
                    preset: u16,
                    sample_name: &'static str| {
        specs.push(ZoneSpec {
            kind,
            kind_id: kind_id_of(kind),
            k_lo,
            k_hi,
            gain,
            keep_loop,
            target_sr,
            max_sec,
            bank,
            preset,
            sample_name,
        });
    };

    // Trumpet: 6 zones
    push("trumpet", 0, 66, 0.92, true, None, None, 0, 56, "tp_e3");
    push("trumpet", 67, 71, 0.92, true, None, None, 0, 56, "tp_g3");
    push("trumpet", 72, 75, 0.92, true, None, None, 0, 56, "tp_c4");
    push("trumpet", 76, 83, 0.92, true, None, None, 0, 56, "tp_g4");
    push("trumpet", 84, 90, 0.92, true, None, None, 0, 56, "tp_e5");
    push("trumpet", 91, 127, 0.90, true, None, None, 0, 56, "tp_c6");

    // Strings: 5 zones
    push(
        "strings",
        0,
        54,
        0.85,
        true,
        None,
        None,
        0,
        48,
        "Strings B3L",
    );
    push(
        "strings",
        55,
        64,
        0.85,
        true,
        None,
        None,
        0,
        48,
        "Strings C#5L",
    );
    push(
        "strings",
        65,
        71,
        0.85,
        true,
        None,
        None,
        0,
        48,
        "Strings A#5L",
    );
    push(
        "strings",
        72,
        77,
        0.85,
        true,
        None,
        None,
        0,
        48,
        "Strings C#6L",
    );
    push(
        "strings",
        78,
        127,
        0.85,
        true,
        None,
        None,
        0,
        48,
        "Strings G6 L",
    );

    // Fingered Bass: 3 zones
    push(
        "bass",
        0,
        32,
        1.05,
        false,
        None,
        Some(1.05),
        0,
        33,
        "Finger Bass EO",
    );
    push(
        "bass",
        33,
        39,
        1.05,
        false,
        None,
        Some(1.05),
        0,
        33,
        "Finger Bass A1",
    );
    push(
        "bass",
        40,
        127,
        1.05,
        false,
        None,
        Some(1.05),
        0,
        33,
        "Finger Bass GO",
    );

    // Timpani: 2 zones
    push(
        "timpani",
        0,
        41,
        1.05,
        false,
        Some(22050),
        Some(1.15),
        0,
        47,
        "Timpani 2(L)",
    );
    push(
        "timpani",
        42,
        127,
        1.05,
        false,
        Some(22050),
        Some(1.15),
        0,
        47,
        "Timpani 3(L)",
    );

    // Marimba: 3 zones
    push(
        "marimba",
        0,
        66,
        0.95,
        false,
        Some(22050),
        Some(0.65),
        0,
        12,
        "Marimba C 5(L)",
    );
    push(
        "marimba",
        67,
        78,
        0.95,
        false,
        Some(22050),
        Some(0.65),
        0,
        12,
        "Marimba C 6(L)",
    );
    push(
        "marimba",
        79,
        127,
        0.95,
        false,
        Some(22050),
        Some(0.65),
        0,
        12,
        "Marimba C 7(L)",
    );

    // Pan Flute: 3 zones
    push(
        "pan_flute",
        0,
        74,
        0.92,
        true,
        None,
        None,
        0,
        75,
        "pan flute c6(L)",
    );
    push(
        "pan_flute",
        75,
        81,
        0.92,
        true,
        None,
        None,
        0,
        75,
        "pan flute f#6(L)",
    );
    push(
        "pan_flute",
        82,
        127,
        0.92,
        true,
        None,
        None,
        0,
        75,
        "pan flute c7(L)",
    );

    // Pad: 1 zone
    push(
        "dkc_pad",
        0,
        127,
        0.78,
        true,
        None,
        None,
        0,
        89,
        "Alien Strings(L)",
    );

    // Percussion: 5 zones
    push(
        "snare",
        0,
        127,
        1.00,
        false,
        Some(32000),
        Some(0.42),
        128,
        0,
        "Std Snr 1(L)",
    );
    push(
        "snare_ghost",
        0,
        127,
        0.85,
        false,
        Some(32000),
        Some(0.30),
        128,
        0,
        "Std Snr 2(L)",
    );
    push(
        "bongo_hi",
        0,
        127,
        0.95,
        false,
        Some(32000),
        Some(0.28),
        128,
        0,
        "Bongo Rim(L)",
    );
    push(
        "bongo_lo",
        0,
        127,
        0.98,
        false,
        Some(32000),
        Some(0.36),
        128,
        0,
        "Low Bongo(L)",
    );
    push(
        "shaker",
        0,
        127,
        0.82,
        false,
        Some(32000),
        Some(0.22),
        128,
        0,
        "Small Shaker (L)",
    );

    specs
}

/// Extracts, trims, normalizes, and ADPCM-encodes the 28 curated Iron Bastion BGM zones in parallel.
///
/// Looped zones are truncated to `loop_end + 8` guard samples; unlooped one-shots are optionally
/// downsampled and faded out over the final 80 ms before `0.88` peak normalization.
///
/// # Errors
///
/// Returns [`SoundbankError::Format`] if any curated sample name is missing from its preset
/// or if its PCM slice lies outside the SF2 `sdta/smpl` bounds.
pub fn build_curated_zones(sf2: &Sf2Data<'_>) -> Result<Vec<PackedZone>, SoundbankError> {
    let presets = [
        ((0u16, 56u16), extract_preset_zones(sf2, 0, 56)),
        ((0, 48), extract_preset_zones(sf2, 0, 48)),
        ((0, 33), extract_preset_zones(sf2, 0, 33)),
        ((0, 47), extract_preset_zones(sf2, 0, 47)),
        ((0, 12), extract_preset_zones(sf2, 0, 12)),
        ((0, 75), extract_preset_zones(sf2, 0, 75)),
        ((0, 89), extract_preset_zones(sf2, 0, 89)),
        ((128, 0), extract_preset_zones(sf2, 128, 0)),
    ];

    let specs = curated_specs();
    let mut matched: Vec<(ZoneSpec, Sf2ZoneMeta)> = Vec::with_capacity(specs.len());
    for spec in specs {
        let zones = presets
            .iter()
            .find(|((b, p), _)| *b == spec.bank && *p == spec.preset)
            .map(|(_, z)| z.as_slice())
            .unwrap_or(&[]);
        let found = zones
            .iter()
            .find(|z| z.name == spec.sample_name)
            .cloned()
            .ok_or_else(|| {
                SoundbankError::Format(format!(
                    "Curated SF2 zone '{}' not found in bank={} preset={}",
                    spec.sample_name, spec.bank, spec.preset
                ))
            })?;
        matched.push((spec, found));
    }

    let packed: Result<Vec<PackedZone>, SoundbankError> = matched
        .into_par_iter()
        .map(|(spec, z)| {
            let mut pcm = read_pcm_mono(sf2, z.s_start, z.s_end)?;
            let mut sr = z.sr;
            let looped = spec.keep_loop && z.looped;
            let loop_start = if looped { z.loop_start } else { 0 };
            let mut loop_end = if looped { z.loop_end } else { 0 };

            if looped {
                let keep_len = pcm.len().min((loop_end as usize) + LOOP_TAIL_GUARD_SAMPLES);
                pcm.truncate(keep_len);
                if !pcm.is_empty() {
                    loop_end = loop_end.min((pcm.len() - 1) as u32);
                }
            } else {
                if let Some(target_sr) = spec.target_sr
                    && target_sr < sr
                {
                    pcm = downsample_linear(&pcm, sr, target_sr);
                    sr = target_sr;
                }
                if let Some(max_sec) = spec.max_sec {
                    let max_len = (sr as f64 * max_sec) as usize;
                    if pcm.len() > max_len {
                        let fade_samples = (sr as f64 * CURATED_FADEOUT_SEC) as usize;
                        pcm = apply_fadeout(&pcm[..max_len], fade_samples);
                    }
                }
            }

            let pcm = normalize_pcm(&pcm, CURATED_TARGET_PEAK);
            let adpcm = encode_ima_adpcm(&pcm);
            let is_perc = matches!(
                spec.kind,
                "snare" | "snare_ghost" | "bongo_hi" | "bongo_lo" | "shaker"
            );
            let flags = if looped { IBSF_FLAG_LOOPED } else { 0 }
                | if is_perc { IBSF_FLAG_PERCUSSION } else { 0 };

            Ok(PackedZone {
                kind: spec.kind,
                kind_id: spec.kind_id,
                key_lo: spec.k_lo,
                key_hi: spec.k_hi,
                flags,
                root_cents: z.root_cents,
                gain_x1000: (spec.gain * 1000.0).round_ties_even() as u16,
                sr,
                num_samples: pcm.len() as u32,
                loop_start,
                loop_end,
                adpcm,
                src_name: z.name,
            })
        })
        .collect();

    packed
}

/// Serializes `zones` into an IBSF v1 byte buffer (`12`-byte header, `32`-byte entries, 4-byte-aligned ADPCM data).
pub fn encode_ibsf(zones: &[PackedZone]) -> Vec<u8> {
    let table_end = IBSF_HEADER_BYTES + zones.len() * IBSF_ENTRY_BYTES;
    let mut out =
        Vec::with_capacity(table_end + zones.iter().map(|z| z.adpcm.len() + 4).sum::<usize>());
    out.extend_from_slice(IBSF_MAGIC);
    out.extend_from_slice(&IBSF_VERSION.to_le_bytes());
    out.extend_from_slice(&(zones.len() as u16).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    let mut payload = Vec::new();
    for z in zones {
        let offset = (table_end + payload.len()) as u32;
        payload.extend_from_slice(&z.adpcm);
        while (payload.len() & 3) != 0 {
            payload.push(0);
        }
        out.push(z.kind_id);
        out.push(z.key_lo);
        out.push(z.key_hi);
        out.push(z.flags);
        out.extend_from_slice(&z.root_cents.to_le_bytes());
        out.extend_from_slice(&z.gain_x1000.to_le_bytes());
        out.extend_from_slice(&z.sr.to_le_bytes());
        out.extend_from_slice(&z.num_samples.to_le_bytes());
        out.extend_from_slice(&z.loop_start.to_le_bytes());
        out.extend_from_slice(&z.loop_end.to_le_bytes());
        out.extend_from_slice(&offset.to_le_bytes());
        out.extend_from_slice(&(z.adpcm.len() as u32).to_le_bytes());
    }
    out.extend_from_slice(&payload);
    out
}

/// Encodes `zones` via [`encode_ibsf`] and writes the resulting IBSF v1 file to `out_path`, returning byte count.
///
/// # Errors
///
/// Returns [`SoundbankError::Io`] if creating parent directories or writing `out_path` fails.
pub fn write_ibsf(zones: &[PackedZone], out_path: &Path) -> Result<usize, SoundbankError> {
    let bytes = encode_ibsf(zones);
    if let Some(parent) = out_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent).map_err(|source| SoundbankError::Io {
            path: parent.display().to_string(),
            source,
        })?;
    }
    fs::write(out_path, &bytes).map_err(|source| SoundbankError::Io {
        path: out_path.display().to_string(),
        source,
    })?;
    Ok(bytes.len())
}

/// Parses and validates an IBSF v1 header and zone table without decoding ADPCM audio payloads.
///
/// # Errors
///
/// Returns [`SoundbankError::Format`] if the magic/version is invalid, the buffer is truncated,
/// or any zone has `sr == 0`, `num_samples == 0`, `data_bytes < 4`, or an out-of-bounds data slice.
pub fn decode_ibsf_zones(bytes: &[u8]) -> Result<Vec<DecodedIbsfZone>, SoundbankError> {
    if bytes.len() < IBSF_HEADER_BYTES {
        return Err(SoundbankError::Format("IBSF buffer too small".to_owned()));
    }
    if &bytes[..4] != IBSF_MAGIC {
        return Err(SoundbankError::Format("Invalid IBSF magic".to_owned()));
    }
    let version = read_u16_le(bytes, 4)?;
    if version != IBSF_VERSION {
        return Err(SoundbankError::Format(format!(
            "Unsupported IBSF version {version}"
        )));
    }
    let zone_count = read_u16_le(bytes, 6)? as usize;
    let table_end = IBSF_HEADER_BYTES + zone_count * IBSF_ENTRY_BYTES;
    if bytes.len() < table_end {
        return Err(SoundbankError::Format(
            "Truncated IBSF zone table".to_owned(),
        ));
    }
    let mut zones = Vec::with_capacity(zone_count);
    for i in 0..zone_count {
        let off = IBSF_HEADER_BYTES + i * IBSF_ENTRY_BYTES;
        let z = DecodedIbsfZone {
            kind_id: bytes[off],
            key_lo: bytes[off + 1],
            key_hi: bytes[off + 2],
            flags: bytes[off + 3],
            root_cents: read_i16_le(bytes, off + 4)?,
            gain_x1000: read_u16_le(bytes, off + 6)?,
            sr: read_u32_le(bytes, off + 8)?,
            num_samples: read_u32_le(bytes, off + 12)?,
            loop_start: read_u32_le(bytes, off + 16)?,
            loop_end: read_u32_le(bytes, off + 20)?,
            data_offset: read_u32_le(bytes, off + 24)?,
            data_bytes: read_u32_le(bytes, off + 28)?,
        };
        let end = (z.data_offset as usize).saturating_add(z.data_bytes as usize);
        if z.kind_id as usize >= IBSF_KINDS.len()
            || (z.data_offset as usize) < table_end
            || z.sr == 0
            || z.num_samples == 0
            || z.data_bytes < IMA_ADPCM_HEADER_BYTES as u32
            || end > bytes.len()
        {
            return Err(SoundbankError::Format(format!("Invalid IBSF zone #{i}")));
        }
        zones.push(z);
    }
    Ok(zones)
}

/// Wraps mono 16-bit PCM samples into a canonical 44-byte RIFF/WAVE file buffer at `sample_rate` Hz.
pub fn encode_wav_pcm16(samples: &[i16], sample_rate: u32) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let riff_size = WAV_RIFF_SIZE_OVERHEAD + data_bytes;
    let byte_rate = sample_rate * u32::from(WAV_BLOCK_ALIGN_MONO16);
    let mut out = Vec::with_capacity(WAV_HEADER_BYTES + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&WAV_FMT_CHUNK_BYTES.to_le_bytes());
    out.extend_from_slice(&WAV_FORMAT_PCM.to_le_bytes());
    out.extend_from_slice(&WAV_CHANNELS_MONO.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&WAV_BLOCK_ALIGN_MONO16.to_le_bytes());
    out.extend_from_slice(&WAV_BITS_PER_SAMPLE.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

/// Decodes every zone in `ibsf_bytes` in parallel and writes `<idx>_<kind>_<lo>_<hi>.wav` into `out_dir`.
///
/// # Errors
///
/// Returns [`SoundbankError::Format`] if IBSF or ADPCM decoding fails, or [`SoundbankError::Io`] on directory/file write errors.
pub fn render_ibsf_to_wav_dir(ibsf_bytes: &[u8], out_dir: &Path) -> Result<usize, SoundbankError> {
    let zones = decode_ibsf_zones(ibsf_bytes)?;
    fs::create_dir_all(out_dir).map_err(|source| SoundbankError::Io {
        path: out_dir.display().to_string(),
        source,
    })?;

    let rendered: Result<Vec<(String, Vec<u8>)>, SoundbankError> = zones
        .par_iter()
        .enumerate()
        .map(|(idx, z)| {
            let slice =
                &ibsf_bytes[z.data_offset as usize..(z.data_offset + z.data_bytes) as usize];
            let pcm = decode_ima_adpcm(slice, z.num_samples as usize)?;
            let wav = encode_wav_pcm16(&pcm, z.sr);
            let kind = IBSF_KINDS
                .get(z.kind_id as usize)
                .copied()
                .unwrap_or("unknown");
            let fname = format!("{idx:02}_{kind}_{}_{}.wav", z.key_lo, z.key_hi);
            Ok((fname, wav))
        })
        .collect();

    let files = rendered?;
    for (fname, wav) in &files {
        let path = out_dir.join(fname);
        fs::write(&path, wav).map_err(|source| SoundbankError::Io {
            path: path.display().to_string(),
            source,
        })?;
    }
    Ok(files.len())
}

/// Synthesizes 5 procedural exponentially decaying 16-bit mono WAV probes into `out_dir` at `sample_rate` Hz.
///
/// # Errors
///
/// Returns [`SoundbankError::Io`] if creating `out_dir` or writing any output WAV file fails.
pub fn synth_procedural_wav_bank(
    out_dir: &Path,
    sample_rate: u32,
) -> Result<usize, SoundbankError> {
    fs::create_dir_all(out_dir).map_err(|source| SoundbankError::Io {
        path: out_dir.display().to_string(),
        source,
    })?;
    let freqs: [(&str, f64, f64); 5] = [
        ("trumpet_c5", 523.25, 0.35),
        ("strings_a4", 440.00, 0.45),
        ("bass_e2", 82.41, 0.40),
        ("marimba_c6", 1046.50, 0.30),
        ("snare_hit", 180.00, 0.25),
    ];
    let rendered: Vec<(&str, Vec<u8>)> = freqs
        .par_iter()
        .map(|&(name, freq, dur)| {
            let n = (sample_rate as f64 * dur) as usize;
            let mut pcm = Vec::with_capacity(n);
            for i in 0..n {
                let t = i as f64 / sample_rate as f64;
                let env = (-t * PROCEDURAL_DECAY_RATE).exp();
                let sig = (2.0 * std::f64::consts::PI * freq * t).sin()
                    + PROCEDURAL_HARMONIC2_GAIN * (4.0 * std::f64::consts::PI * freq * t).sin();
                let sample = (sig * env * PROCEDURAL_AMP)
                    .round_ties_even()
                    .clamp(PCM_I16_MIN_F64, PCM_I16_MAX_F64);
                pcm.push(sample as i16);
            }
            (name, encode_wav_pcm16(&pcm, sample_rate))
        })
        .collect();

    for (name, wav) in &rendered {
        let path = out_dir.join(format!("{name}.wav"));
        fs::write(&path, wav).map_err(|source| SoundbankError::Io {
            path: path.display().to_string(),
            source,
        })?;
    }
    Ok(rendered.len())
}
