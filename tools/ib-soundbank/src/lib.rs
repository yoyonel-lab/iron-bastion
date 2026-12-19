#![forbid(unsafe_code)]

use std::error::Error;
use std::fmt;
use std::fs;
use std::path::Path;

use rayon::prelude::*;

pub const IBSF_MAGIC: &[u8; 4] = b"IBSF";
pub const IBSF_VERSION: u16 = 1;
pub const IBSF_HEADER_BYTES: usize = 12;
pub const IBSF_ENTRY_BYTES: usize = 32;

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

const IMA_INDEX_TABLE: [i32; 16] = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const IMA_STEP_TABLE: [i32; 89] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

#[derive(Debug)]
pub enum SoundbankError {
    Io {
        path: String,
        source: std::io::Error,
    },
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

#[derive(Debug, Clone)]
pub struct Sf2ZoneMeta {
    pub name: String,
    pub key_lo: u8,
    pub key_hi: u8,
    pub root_cents: i16,
    pub looped: bool,
    pub sr: u32,
    pub s_start: u32,
    pub s_end: u32,
    pub loop_start: u32,
    pub loop_end: u32,
}

#[derive(Debug, Clone)]
pub struct PackedZone {
    pub kind: &'static str,
    pub kind_id: u8,
    pub key_lo: u8,
    pub key_hi: u8,
    pub flags: u8,
    pub root_cents: i16,
    pub gain_x1000: u16,
    pub sr: u32,
    pub num_samples: u32,
    pub loop_start: u32,
    pub loop_end: u32,
    pub adpcm: Vec<u8>,
    pub src_name: String,
}

#[derive(Debug, Clone)]
pub struct DecodedIbsfZone {
    pub kind_id: u8,
    pub key_lo: u8,
    pub key_hi: u8,
    pub flags: u8,
    pub root_cents: i16,
    pub gain_x1000: u16,
    pub sr: u32,
    pub num_samples: u32,
    pub loop_start: u32,
    pub loop_end: u32,
    pub data_offset: u32,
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
    while pos + 8 <= end {
        let cid = [buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]];
        let sz =
            u32::from_le_bytes([buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]]) as usize;
        let payload_start = pos + 8;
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

pub fn load_sf2(data: &[u8]) -> Result<Sf2Data<'_>, SoundbankError> {
    if data.len() < 12 || &data[..4] != b"RIFF" || &data[8..12] != b"sfbk" {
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

    for (cid, s, e) in iter_riff_chunks(data, 12, data.len()) {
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

    let mut phdrs = Vec::with_capacity((pe - ps) / 38);
    for p in (ps..pe).step_by(38) {
        if p + 38 > pe {
            break;
        }
        phdrs.push(Phdr {
            preset: read_u16_le(data, p + 20)?,
            bank: read_u16_le(data, p + 22)?,
            bag_ndx: read_u16_le(data, p + 24)?,
        });
    }

    let mut pbag_gen_ndx = Vec::with_capacity((pbe - pbs) / 4);
    for p in (pbs..pbe).step_by(4) {
        if p + 4 > pbe {
            break;
        }
        pbag_gen_ndx.push(read_u16_le(data, p)?);
    }

    let mut pgens = Vec::with_capacity((pge - pgs) / 4);
    for p in (pgs..pge).step_by(4) {
        if p + 4 > pge {
            break;
        }
        pgens.push((read_u16_le(data, p)?, read_i16_le(data, p + 2)?));
    }

    let mut insts = Vec::with_capacity((ie - is_) / 22);
    for p in (is_..ie).step_by(22) {
        if p + 22 > ie {
            break;
        }
        insts.push(Inst {
            bag_ndx: read_u16_le(data, p + 20)?,
        });
    }

    let mut ibag_gen_ndx = Vec::with_capacity((ibe - ibs) / 4);
    for p in (ibs..ibe).step_by(4) {
        if p + 4 > ibe {
            break;
        }
        ibag_gen_ndx.push(read_u16_le(data, p)?);
    }

    let mut igens = Vec::with_capacity((ige - igs) / 4);
    for p in (igs..ige).step_by(4) {
        if p + 4 > ige {
            break;
        }
        igens.push((read_u16_le(data, p)?, read_i16_le(data, p + 2)?));
    }

    let mut shdrs = Vec::with_capacity((se - ss) / 46);
    for p in (ss..se).step_by(46) {
        if p + 46 > se {
            break;
        }
        let pitch_corr_byte = data[p + 41];
        shdrs.push(Shdr {
            name: decode_latin1_trimmed(&data[p..p + 20]),
            start: read_u32_le(data, p + 20)?,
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
            let Some(iid_raw) = find_gen(gens, 41) else {
                p_glob = gens;
                continue;
            };
            let iid = iid_raw as u16 as usize;
            if seen_inst.contains(&iid) || iid + 1 >= sf2.insts.len() {
                continue;
            }
            seen_inst.push(iid);

            let p_ct = find_gen(gens, 51)
                .or_else(|| find_gen(p_glob, 51))
                .unwrap_or(0) as i32;
            let p_ft = find_gen(gens, 52)
                .or_else(|| find_gen(p_glob, 52))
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
                let Some(sid_raw) = find_gen(ig, 53) else {
                    i_glob = ig;
                    continue;
                };
                let sid = sid_raw as u16 as usize;
                let Some(sh) = sf2.shdrs.get(sid) else {
                    continue;
                };
                if sh.sample_type != 1 && sh.sample_type != 4 {
                    continue;
                }
                if sh.name.ends_with('R') {
                    continue;
                }
                let kr_raw = find_gen(ig, 43)
                    .or_else(|| find_gen(i_glob, 43))
                    .unwrap_or(0x7F00) as u16;
                let k_lo = (kr_raw & 0xFF) as u8;
                let k_hi = ((kr_raw >> 8) & 0xFF) as u8;
                let root = find_gen(ig, 58)
                    .or_else(|| find_gen(i_glob, 58))
                    .map(|v| v as i32)
                    .unwrap_or(sh.original_pitch as i32);
                let ct = find_gen(ig, 51)
                    .or_else(|| find_gen(i_glob, 51))
                    .unwrap_or(0) as i32
                    + p_ct;
                let ft = find_gen(ig, 52)
                    .or_else(|| find_gen(i_glob, 52))
                    .unwrap_or(0) as i32
                    + p_ft
                    + sh.pitch_correction as i32;
                let eff_root_cents = ((root - ct) * 100 - ft) as i16;
                let loop_mode = find_gen(ig, 54)
                    .or_else(|| find_gen(i_glob, 54))
                    .unwrap_or(0);
                let looped = (loop_mode & 1) == 1 && sh.loop_end > sh.loop_start + 32;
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

pub fn downsample_linear(samples: &[i16], src_sr: u32, dst_sr: u32) -> Vec<i16> {
    if dst_sr >= src_sr || samples.is_empty() {
        return samples.to_vec();
    }
    let ratio = src_sr as f64 / dst_sr as f64;
    let out_len = ((samples.len() as f64 / ratio) as usize).max(2);
    let mut out = Vec::with_capacity(out_len);
    let n_minus_1 = samples.len() - 1;
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = pos as usize;
        let frac = pos - idx as f64;
        let s0 = samples[idx] as f64;
        let s1 = if idx < n_minus_1 {
            samples[idx + 1] as f64
        } else {
            s0
        };
        let v = (s0 + (s1 - s0) * frac)
            .round_ties_even()
            .clamp(-32768.0, 32767.0);
        out.push(v as i16);
    }
    out
}

pub fn normalize_pcm(samples: &[i16], target_peak: f64) -> Vec<i16> {
    let peak = samples.iter().map(|&s| (s as i32).abs()).max().unwrap_or(0);
    if peak < 64 {
        return samples.to_vec();
    }
    let scale = (target_peak * 32767.0) / peak as f64;
    samples
        .iter()
        .map(|&s| {
            ((s as f64) * scale)
                .round_ties_even()
                .clamp(-32768.0, 32767.0) as i16
        })
        .collect()
}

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

pub fn encode_ima_adpcm(samples: &[i16]) -> Vec<u8> {
    if samples.is_empty() {
        return Vec::new();
    }
    let mut predictor = samples[0] as i32;
    let mut step_idx: i32 = 0;
    let mut out = Vec::with_capacity(4 + samples.len().div_ceil(2));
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
        predictor = predictor.clamp(-32768, 32767);
        step_idx = (step_idx + IMA_INDEX_TABLE[nib as usize]).clamp(0, 88);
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

pub fn decode_ima_adpcm(data: &[u8], num_samples: usize) -> Result<Vec<i16>, SoundbankError> {
    if num_samples == 0 {
        return Ok(Vec::new());
    }
    if data.len() < 4 {
        return Err(SoundbankError::Format(
            "Truncated IMA-ADPCM header (< 4 bytes)".to_owned(),
        ));
    }
    let mut predictor = i16::from_le_bytes([data[0], data[1]]) as i32;
    let mut step_idx = (data[2] as i32).clamp(0, 88);
    let mut out = Vec::with_capacity(num_samples);
    out.push(predictor as i16);

    let payload = &data[4..];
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
        predictor = predictor.clamp(-32768, 32767);
        step_idx = (step_idx + IMA_INDEX_TABLE[nib as usize]).clamp(0, 88);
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
    let mut specs = Vec::with_capacity(28);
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
                let keep_len = pcm.len().min((loop_end as usize) + 8);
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
                        let fade_samples = (sr as f64 * 0.08) as usize;
                        pcm = apply_fadeout(&pcm[..max_len], fade_samples);
                    }
                }
            }

            let pcm = normalize_pcm(&pcm, 0.88);
            let adpcm = encode_ima_adpcm(&pcm);
            let is_perc = matches!(
                spec.kind,
                "snare" | "snare_ghost" | "bongo_hi" | "bongo_lo" | "shaker"
            );
            let flags = (u8::from(looped)) | (if is_perc { 2 } else { 0 });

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
        if z.sr == 0 || z.num_samples == 0 || z.data_bytes < 4 || end > bytes.len() {
            return Err(SoundbankError::Format(format!("Invalid IBSF zone #{i}")));
        }
        zones.push(z);
    }
    Ok(zones)
}

pub fn encode_wav_pcm16(samples: &[i16], sample_rate: u32) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let riff_size = 36 + data_bytes;
    let byte_rate = sample_rate * 2;
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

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
                let env = (-t * 6.0).exp();
                let sig = (2.0 * std::f64::consts::PI * freq * t).sin()
                    + 0.35 * (4.0 * std::f64::consts::PI * freq * t).sin();
                let sample = (sig * env * 24000.0)
                    .round_ties_even()
                    .clamp(-32768.0, 32767.0);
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
