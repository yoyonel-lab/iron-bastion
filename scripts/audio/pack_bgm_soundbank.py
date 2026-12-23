#!/usr/bin/env python3
"""Pack Iron Bastion BGM instrument patches from FluidR3_GM.sf2 into IBSF v1.

Extracts the 13 curated patches into a compact, sample-exact IMA-ADPCM binary pack:
`assets/audio/bgm-bank.ibsf.bin` (IBSF v1).

Why IMA-ADPCM (4-bit) with native SF2 loop points?
- 100% sample-exact loopStart/loopEnd across Chrome, Firefox/Gecko, Safari, Brave & Node
  (zero Opus/AAC codec pre-skip drift or loop-seam clicks).
- ~350-420 KB total raw (~300 KB Brotli) for all 13 orchestral/percussion patches.
- Pure 35-LOC JS decoder (~3 ms decode), zero external runtime dependencies.

License: FluidR3_GM.sf2 by Frank Wen is MIT-licensed.
"""

from __future__ import annotations

import struct
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SF2 = Path("/usr/share/sounds/sf2/FluidR3_GM.sf2")
DEFAULT_OUT = REPO_ROOT / "assets/audio/bgm-bank.ibsf.bin"

IBSF_KINDS = [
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
]
KIND_TO_ID = {k: i for i, k in enumerate(IBSF_KINDS)}

IMA_INDEX_TABLE = (
    -1,
    -1,
    -1,
    -1,
    2,
    4,
    6,
    8,
    -1,
    -1,
    -1,
    -1,
    2,
    4,
    6,
    8,
)
IMA_STEP_TABLE = (
    7,
    8,
    9,
    10,
    11,
    12,
    13,
    14,
    16,
    17,
    19,
    21,
    23,
    25,
    28,
    31,
    34,
    37,
    41,
    45,
    50,
    55,
    60,
    66,
    73,
    80,
    88,
    97,
    107,
    118,
    130,
    143,
    157,
    173,
    190,
    209,
    230,
    253,
    279,
    307,
    337,
    371,
    408,
    449,
    494,
    544,
    598,
    658,
    724,
    796,
    876,
    963,
    1060,
    1166,
    1282,
    1411,
    1552,
    1707,
    1878,
    2066,
    2272,
    2499,
    2749,
    3024,
    3327,
    3660,
    4026,
    4428,
    4871,
    5358,
    5894,
    6484,
    7132,
    7845,
    8630,
    9493,
    10442,
    11487,
    12635,
    13899,
    15289,
    16818,
    18500,
    20350,
    22385,
    24623,
    27086,
    29794,
    32767,
)

# SoundFont 2.01 generator opcodes & sample types
SF2_GEN_INSTRUMENT = 41
SF2_GEN_KEY_RANGE = 43
SF2_GEN_COARSE_TUNE = 51
SF2_GEN_FINE_TUNE = 52
SF2_GEN_SAMPLE_ID = 53
SF2_GEN_SAMPLE_MODES = 54
SF2_GEN_OVERRIDING_ROOT_KEY = 58
SF2_SAMPLE_TYPES_MONO_OR_LEFT = (1, 4)
MIN_LOOP_SAMPLES = 32

# Signed PCM16 & IMA-ADPCM bounds
PCM16_MIN = -32768
PCM16_MAX = 32767
SILENCE_PEAK_THRESHOLD = 64
IMA_MAX_STEP_INDEX = 88

# IBSF v1 binary container layout
IBSF_MAGIC = b"IBSF"
IBSF_VERSION = 1
IBSF_HEADER_SIZE = 12
IBSF_ENTRY_SIZE = 32


def iter_riff_chunks(buf: bytes, start: int, end: int):
    """Yield `(chunk_id, data_start, data_end)` tuples for RIFF chunks in `buf[start:end]`.

    Honors RIFF's 2-byte word alignment padding (`sz & 1`) between chunks.
    """
    pos = start
    while pos + 8 <= end:
        cid = buf[pos : pos + 4]
        sz = struct.unpack_from("<I", buf, pos + 4)[0]
        yield cid, pos + 8, pos + 8 + sz
        pos += 8 + sz + (sz & 1)


def load_sf2(path: Path):
    """Parse a SoundFont 2 (`RIFF`/`sfbk`) binary into unpacked preset, instrument, and sample tables.

    Raises:
        ValueError: If the file lacks the `RIFF` / `sfbk` header signatures.
    """
    data = path.read_bytes()
    if data[:4] != b"RIFF" or data[8:12] != b"sfbk":
        raise ValueError(f"Not a valid SF2 file: {path}")
    chunks: dict[tuple[bytes, bytes], tuple[int, int]] = {}
    for cid, s, e in iter_riff_chunks(data, 12, len(data)):
        if cid == b"LIST":
            ltype = data[s : s + 4]
            for c2, s2, e2 in iter_riff_chunks(data, s + 4, e):
                chunks[(ltype, c2)] = (s2, e2)

    def read_recs(key: tuple[bytes, bytes], fmt: str):
        s, e = chunks[key]
        sz = struct.calcsize(fmt)
        return [struct.unpack_from(fmt, data, p) for p in range(s, e, sz)]

    return {
        "data": data,
        "smpl_start": chunks[(b"sdta", b"smpl")][0],
        "phdrs": read_recs((b"pdta", b"phdr"), "<20sHHHIII"),
        "pbags": read_recs((b"pdta", b"pbag"), "<HH"),
        "pgens": read_recs((b"pdta", b"pgen"), "<Hh"),
        "insts": read_recs((b"pdta", b"inst"), "<20sH"),
        "ibags": read_recs((b"pdta", b"ibag"), "<HH"),
        "igens": read_recs((b"pdta", b"igen"), "<Hh"),
        "shdrs": read_recs((b"pdta", b"shdr"), "<20sIIIIIBbHH"),
    }


def extract_preset_zones(sf2, bank: int, preset: int):
    """Extract mono/left sample zones for one SF2 `(bank, preset)` with effective tuning in cents.

    Applies preset and instrument global-zone defaults before local overrides, skips
    right-channel stereo duplicates (`*R`), and converts sample/loop indices from
    global `smpl` offsets to zone-relative offsets.
    """
    phdrs, pbags, pgens = sf2["phdrs"], sf2["pbags"], sf2["pgens"]
    insts, ibags, igens, shdrs = sf2["insts"], sf2["ibags"], sf2["igens"], sf2["shdrs"]
    results = []
    seen_inst = set()

    for i in range(len(phdrs) - 1):
        p_preset, p_bank, bag0 = phdrs[i][1], phdrs[i][2], phdrs[i][3]
        if p_bank != bank or p_preset != preset:
            continue
        bag1 = phdrs[i + 1][3]
        p_glob: dict[int, int] = {}
        for b in range(bag0, bag1):
            gens = dict(pgens[pbags[b][0] : pbags[b + 1][0]])
            if SF2_GEN_INSTRUMENT not in gens:
                p_glob = gens
                continue
            iid = gens[SF2_GEN_INSTRUMENT]
            if iid in seen_inst:
                continue
            seen_inst.add(iid)
            p_ct = gens.get(SF2_GEN_COARSE_TUNE, p_glob.get(SF2_GEN_COARSE_TUNE, 0))
            p_ft = gens.get(SF2_GEN_FINE_TUNE, p_glob.get(SF2_GEN_FINE_TUNE, 0))
            ib0, ib1 = insts[iid][1], insts[iid + 1][1]
            i_glob: dict[int, int] = {}
            for ib in range(ib0, ib1):
                ig = dict(igens[ibags[ib][0] : ibags[ib + 1][0]])
                if SF2_GEN_SAMPLE_ID not in ig:
                    i_glob = ig
                    continue
                sh = shdrs[ig[SF2_GEN_SAMPLE_ID]]
                # Prefer mono (1) or left channel (4); skip right channel duplicates (2)
                if sh[9] not in SF2_SAMPLE_TYPES_MONO_OR_LEFT:
                    continue
                sname = sh[0].split(b"\0")[0].decode("latin1").strip()
                if sname.endswith("R"):
                    continue
                kr_raw = ig.get(SF2_GEN_KEY_RANGE, i_glob.get(SF2_GEN_KEY_RANGE, 0x7F00))
                k_lo, k_hi = kr_raw & 0xFF, (kr_raw >> 8) & 0xFF
                root = ig.get(SF2_GEN_OVERRIDING_ROOT_KEY, i_glob.get(SF2_GEN_OVERRIDING_ROOT_KEY, sh[6]))
                ct = ig.get(SF2_GEN_COARSE_TUNE, i_glob.get(SF2_GEN_COARSE_TUNE, 0)) + p_ct
                ft = ig.get(SF2_GEN_FINE_TUNE, i_glob.get(SF2_GEN_FINE_TUNE, 0)) + p_ft + sh[7]
                eff_root_cents = round((root - ct) * 100 - ft)
                loop_mode = ig.get(SF2_GEN_SAMPLE_MODES, i_glob.get(SF2_GEN_SAMPLE_MODES, 0))
                s_start, s_end, l_start, l_end, sr = sh[1], sh[2], sh[3], sh[4], sh[5]
                results.append(
                    {
                        "name": sname,
                        "key_lo": k_lo,
                        "key_hi": k_hi,
                        "root_cents": eff_root_cents,
                        "looped": (loop_mode & 1) == 1 and l_end > l_start + MIN_LOOP_SAMPLES,
                        "sr": sr,
                        "s_start": s_start,
                        "s_end": s_end,
                        "loop_start": l_start - s_start,
                        "loop_end": l_end - s_start,
                    }
                )
    return results


def read_pcm_mono(sf2, s_start: int, s_end: int) -> list[int]:
    """Read signed 16-bit little-endian mono PCM samples `[s_start:s_end)` from `sdta/smpl`."""
    count = s_end - s_start
    byte_off = sf2["smpl_start"] + s_start * 2
    return list(struct.unpack_from(f"<{count}h", sf2["data"], byte_off))


def downsample_linear(samples: list[int], src_sr: int, dst_sr: int) -> list[int]:
    """Downsample PCM samples using linear interpolation, returning input unchanged if `dst_sr >= src_sr`."""
    if dst_sr >= src_sr:
        return samples
    ratio = src_sr / dst_sr
    out_len = max(2, int(len(samples) / ratio))
    out = [0] * out_len
    n_minus_1 = len(samples) - 1
    for i in range(out_len):
        pos = i * ratio
        idx = int(pos)
        frac = pos - idx
        s0 = samples[idx]
        s1 = samples[idx + 1] if idx < n_minus_1 else s0
        out[i] = max(PCM16_MIN, min(PCM16_MAX, round(s0 + (s1 - s0) * frac)))
    return out


def normalize_pcm(samples: list[int], target_peak: float = 0.88) -> list[int]:
    """Peak-normalize PCM16 samples to `target_peak` of full scale unless near-silent (`peak < SILENCE_PEAK_THRESHOLD`)."""
    peak = max((abs(s) for s in samples), default=0)
    if peak < SILENCE_PEAK_THRESHOLD:
        return samples
    scale = (target_peak * float(PCM16_MAX)) / peak
    return [max(PCM16_MIN, min(PCM16_MAX, round(s * scale))) for s in samples]


def apply_fadeout(samples: list[int], fade_samples: int) -> list[int]:
    """Apply a quadratic fade-out over the last `fade_samples` samples (returns a copy)."""
    n = len(samples)
    f = min(fade_samples, n)
    if f <= 1:
        return samples
    out = samples[:]
    start = n - f
    for i in range(f):
        t = 1.0 - (i / (f - 1))
        out[start + i] = round(out[start + i] * (t * t))
    return out


def encode_ima_adpcm(samples: list[int]) -> bytes:
    """Encode signed PCM16 samples into 4-bit IMA-ADPCM bytes with a 4-byte state header.

    Header layout: `<hBB` (`initial_predictor`, `initial_step_index=0`, `reserved=0`).
    Remaining samples are packed two 4-bit nibbles per byte (low nibble first).
    Returns `b""` for empty input.
    """
    if not samples:
        return b""
    predictor = samples[0]
    step_idx = 0
    out = bytearray(struct.pack("<hBB", predictor, step_idx, 0))
    nibbles = []
    for s in samples[1:]:
        step = IMA_STEP_TABLE[step_idx]
        diff = s - predictor
        nib = 0
        if diff < 0:
            nib = 8
            diff = -diff
        delta = step >> 3
        if diff >= step:
            nib |= 4
            diff -= step
            delta += step
        step >>= 1
        if diff >= step:
            nib |= 2
            diff -= step
            delta += step
        step >>= 1
        if diff >= step:
            nib |= 1
            delta += step
        if nib & 8:
            predictor -= delta
        else:
            predictor += delta
        predictor = max(PCM16_MIN, min(PCM16_MAX, predictor))
        step_idx = max(0, min(IMA_MAX_STEP_INDEX, step_idx + IMA_INDEX_TABLE[nib]))
        nibbles.append(nib)
    for i in range(0, len(nibbles), 2):
        lo = nibbles[i]
        hi = nibbles[i + 1] if i + 1 < len(nibbles) else 0
        out.append(lo | (hi << 4))
    return bytes(out)


def pick_zone(zones, match_fn):
    """Return the first zone matching `match_fn`, raising `RuntimeError` if none matches."""
    for z in zones:
        if match_fn(z):
            return z
    raise RuntimeError("Curated SF2 zone not found")


def build_curated_zones(sf2):
    """Curated 28-zone selection balancing orchestral fidelity and ~360 KB total size."""
    p_trumpet = extract_preset_zones(sf2, 0, 56)
    p_strings = extract_preset_zones(sf2, 0, 48)
    p_bass = extract_preset_zones(sf2, 0, 33)
    p_timpani = extract_preset_zones(sf2, 0, 47)
    p_marimba = extract_preset_zones(sf2, 0, 12)
    p_flute = extract_preset_zones(sf2, 0, 75)
    p_pad = extract_preset_zones(sf2, 0, 89)
    p_drums = extract_preset_zones(sf2, 128, 0)

    specs = [
        # Trumpet: all 6 native FluidR3 zones (compact 0.4s looped brass, exact loops preserved!)
        ("trumpet", 0, 66, 0.92, True, None, None, pick_zone(p_trumpet, lambda z: z["name"] == "tp_e3")),
        ("trumpet", 67, 71, 0.92, True, None, None, pick_zone(p_trumpet, lambda z: z["name"] == "tp_g3")),
        ("trumpet", 72, 75, 0.92, True, None, None, pick_zone(p_trumpet, lambda z: z["name"] == "tp_c4")),
        ("trumpet", 76, 83, 0.92, True, None, None, pick_zone(p_trumpet, lambda z: z["name"] == "tp_g4")),
        ("trumpet", 84, 90, 0.92, True, None, None, pick_zone(p_trumpet, lambda z: z["name"] == "tp_e5")),
        ("trumpet", 91, 127, 0.90, True, None, None, pick_zone(p_trumpet, lambda z: z["name"] == "tp_c6")),
        # Strings (shared by strings & lead_strings): 5 crisp looped sections across G3..B6 (native 32 kHz loops!)
        (
            "strings",
            0,
            54,
            0.85,
            True,
            None,
            None,
            pick_zone(p_strings, lambda z: z["name"] == "Strings B3L"),
        ),
        (
            "strings",
            55,
            64,
            0.85,
            True,
            None,
            None,
            pick_zone(p_strings, lambda z: z["name"] == "Strings C#5L"),
        ),
        (
            "strings",
            65,
            71,
            0.85,
            True,
            None,
            None,
            pick_zone(p_strings, lambda z: z["name"] == "Strings A#5L"),
        ),
        (
            "strings",
            72,
            77,
            0.85,
            True,
            None,
            None,
            pick_zone(p_strings, lambda z: z["name"] == "Strings C#6L"),
        ),
        (
            "strings",
            78,
            127,
            0.85,
            True,
            None,
            None,
            pick_zone(p_strings, lambda z: z["name"] == "Strings G6 L"),
        ),
        # Fingered Bass: 3 zones @ 22050 Hz, 1.05s punchy decay (covers MIDI 25..50 cleanly)
        ("bass", 0, 32, 1.05, False, None, 1.05, pick_zone(p_bass, lambda z: z["name"] == "Finger Bass EO")),
        ("bass", 33, 39, 1.05, False, None, 1.05, pick_zone(p_bass, lambda z: z["name"] == "Finger Bass A1")),
        (
            "bass",
            40,
            127,
            1.05,
            False,
            None,
            1.05,
            pick_zone(p_bass, lambda z: z["name"] == "Finger Bass GO"),
        ),
        # Timpani: 2 zones @ 22050 Hz, 1.15s resonant decay
        (
            "timpani",
            0,
            41,
            1.05,
            False,
            22050,
            1.15,
            pick_zone(p_timpani, lambda z: z["name"] == "Timpani 2(L)"),
        ),
        (
            "timpani",
            42,
            127,
            1.05,
            False,
            22050,
            1.15,
            pick_zone(p_timpani, lambda z: z["name"] == "Timpani 3(L)"),
        ),
        # Marimba (Level 3 / Boss 3): 3 zones @ 22050 Hz, 0.65s woody decay
        (
            "marimba",
            0,
            66,
            0.95,
            False,
            22050,
            0.65,
            pick_zone(p_marimba, lambda z: z["name"] == "Marimba C 5(L)"),
        ),
        (
            "marimba",
            67,
            78,
            0.95,
            False,
            22050,
            0.65,
            pick_zone(p_marimba, lambda z: z["name"] == "Marimba C 6(L)"),
        ),
        (
            "marimba",
            79,
            127,
            0.95,
            False,
            22050,
            0.65,
            pick_zone(p_marimba, lambda z: z["name"] == "Marimba C 7(L)"),
        ),
        # Pan Flute (Level 3 / Boss 3): 3 zones native looped
        (
            "pan_flute",
            0,
            74,
            0.92,
            True,
            None,
            None,
            pick_zone(p_flute, lambda z: z["name"] == "pan flute c6(L)"),
        ),
        (
            "pan_flute",
            75,
            81,
            0.92,
            True,
            None,
            None,
            pick_zone(p_flute, lambda z: z["name"] == "pan flute f#6(L)"),
        ),
        (
            "pan_flute",
            82,
            127,
            0.92,
            True,
            None,
            None,
            pick_zone(p_flute, lambda z: z["name"] == "pan flute c7(L)"),
        ),
        # Warm Pad (Level 3): 1 rich looped stereo-left synth pad
        (
            "dkc_pad",
            0,
            127,
            0.78,
            True,
            None,
            None,
            pick_zone(p_pad, lambda z: z["name"] == "Alien Strings(L)"),
        ),
        # Percussion (Bank 128 Standard Kit @ 32000 Hz crisp transients)
        (
            "snare",
            0,
            127,
            1.00,
            False,
            32000,
            0.42,
            pick_zone(p_drums, lambda z: z["name"] == "Std Snr 1(L)"),
        ),
        (
            "snare_ghost",
            0,
            127,
            0.85,
            False,
            32000,
            0.30,
            pick_zone(p_drums, lambda z: z["name"] == "Std Snr 2(L)"),
        ),
        (
            "bongo_hi",
            0,
            127,
            0.95,
            False,
            32000,
            0.28,
            pick_zone(p_drums, lambda z: z["name"] == "Bongo Rim(L)"),
        ),
        (
            "bongo_lo",
            0,
            127,
            0.98,
            False,
            32000,
            0.36,
            pick_zone(p_drums, lambda z: z["name"] == "Low Bongo(L)"),
        ),
        (
            "shaker",
            0,
            127,
            0.82,
            False,
            32000,
            0.22,
            pick_zone(p_drums, lambda z: z["name"] == "Small Shaker (L)"),
        ),
    ]

    packed = []
    for kind, k_lo, k_hi, gain, keep_loop, target_sr, max_sec, z in specs:
        pcm = read_pcm_mono(sf2, z["s_start"], z["s_end"])
        sr = z["sr"]
        looped = bool(keep_loop and z["looped"])
        loop_start = z["loop_start"] if looped else 0
        loop_end = z["loop_end"] if looped else 0

        if looped:
            # Trim dead samples past loop_end + 8 guard samples, preserving exact loop points
            pcm = pcm[: min(len(pcm), loop_end + 8)]
            loop_end = min(loop_end, len(pcm) - 1)
        else:
            if target_sr and target_sr < sr:
                pcm = downsample_linear(pcm, sr, target_sr)
                sr = target_sr
            if max_sec is not None:
                max_len = int(sr * max_sec)
                if len(pcm) > max_len:
                    pcm = apply_fadeout(pcm[:max_len], int(sr * 0.08))

        pcm = normalize_pcm(pcm, target_peak=0.88)
        adpcm = encode_ima_adpcm(pcm)
        is_perc = kind in ("snare", "snare_ghost", "bongo_hi", "bongo_lo", "shaker")
        flags = (1 if looped else 0) | (2 if is_perc else 0)
        packed.append(
            {
                "kind": kind,
                "kind_id": KIND_TO_ID[kind],
                "key_lo": k_lo,
                "key_hi": k_hi,
                "flags": flags,
                "root_cents": z["root_cents"],
                "gain_x1000": round(gain * 1000),
                "sr": sr,
                "num_samples": len(pcm),
                "loop_start": loop_start,
                "loop_end": loop_end,
                "adpcm": adpcm,
                "src_name": z["name"],
            }
        )
    return packed


def write_ibsf(zones, out_path: Path):
    """Serialize packed zones into an `IBSF v1` binary bank with 4-byte-aligned payloads.

    Binary layout:
    - 12-byte header: `<4sHHI` (`IBSF_MAGIC`, `IBSF_VERSION`, `zone_count`, `reserved=0`).
    - 32-byte entry per zone: `<BBBBhHIIIIII` metadata + byte offset/length.
    - Concatenated ADPCM payloads, each zero-padded to a 4-byte boundary.

    Returns:
        Total file size written in bytes.
    """
    table_end = IBSF_HEADER_SIZE + len(zones) * IBSF_ENTRY_SIZE
    out = bytearray(struct.pack("<4sHHI", IBSF_MAGIC, IBSF_VERSION, len(zones), 0))
    payload = bytearray()

    for z in zones:
        offset = table_end + len(payload)
        adpcm = z["adpcm"]
        payload.extend(adpcm)
        # 4-byte align each zone payload
        while len(payload) & 3:
            payload.append(0)
        out.extend(
            struct.pack(
                "<BBBBhHIIIIII",
                z["kind_id"],
                z["key_lo"],
                z["key_hi"],
                z["flags"],
                z["root_cents"],
                z["gain_x1000"],
                z["sr"],
                z["num_samples"],
                z["loop_start"],
                z["loop_end"],
                offset,
                len(adpcm),
            )
        )
    out.extend(payload)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(out)
    return len(out)


def main():
    """CLI entry point packing `[sf2_path] [out_path]` into `assets/audio/bgm-bank.ibsf.bin` and printing a zone table."""
    sf2_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SF2
    out_path = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUT
    sf2 = load_sf2(sf2_path)
    zones = build_curated_zones(sf2)
    total_bytes = write_ibsf(zones, out_path)
    for z in zones:
        loop_str = f"loop={z['loop_start']}..{z['loop_end']}" if (z["flags"] & 1) else "oneshot"
        print(
            f"  {z['kind']:12s} [{z['key_lo']:3d}-{z['key_hi']:3d}] root={z['root_cents'] / 100:5.2f} "
            f"sr={z['sr']:5d} len={z['num_samples']:6d} ({z['num_samples'] / z['sr']:.2f}s) "
            f"{loop_str:18s} {len(z['adpcm']):6d}B  <- {z['src_name']}"
        )
    print(f"Wrote {out_path} ({len(zones)} zones, {total_bytes} B / {total_bytes / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
