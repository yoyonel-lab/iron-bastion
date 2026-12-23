#!/usr/bin/env python3
"""Build-time PBR texture packer for Iron Bastion (Poly Haven CC0 -> WebP ORMH)."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

from PIL import Image, ImageStat

REPO_ROOT = Path(__file__).resolve().parent.parent
SRC_ROOT = REPO_ROOT / "assets-src" / "textures"
OUT_ROOT = REPO_ROOT / "assets" / "textures"
GITHUB_MIRROR_URL = (
    "https://github.com/yoyonel-lab/iron-bastion/releases/download/"
    "assets-src-v1/assets-src-textures-v1.tar.zst"
)
GITHUB_MIRROR_SHA256 = "41caa77246369ee0d784ca56a0583338c748190dce15f4519e3e75ec4554484a"
_MIRROR_EXTRACTED = False

MANIFEST_PATH = OUT_ROOT / "pbr-manifest.json"
EXPECTED_PACK_SUFFIXES = (
    "_albedo.webp",
    "_albedo-lite.webp",
    "_normal.webp",
    "_normal-lite.webp",
    "_ormh-lite.webp",
)

TEXTURE_SETS = [
    {
        "out_prefix": "rock_s1",
        "polyhaven_id": "rock_boulder_dry",
        "sector": 1,
        "hi_size": 1024,
        "lo_size": 256,
        "ormh_size": 512,
        "albedo_target_luma": 160,
        "albedo_desaturate": 0.10,
        "albedo_contrast": 1.18,
        "albedo_tint": (0.96, 0.99, 1.04),
        "albedo_cavity_ao_pow": 0.30,
        "quality_albedo": 86,
        "quality_normal": 92,
        "quality_ormh": 88,
    },
    {
        "out_prefix": "rock_s1_dark",
        "polyhaven_id": "marble_cliff_03",
        "sector": 1,
        "hi_size": 1024,
        "lo_size": 256,
        "ormh_size": 512,
        "albedo_target_luma": 142,
        "albedo_desaturate": 0.68,
        "albedo_contrast": 1.22,
        "albedo_tint": (0.90, 0.96, 1.06),
        "albedo_cavity_ao_pow": 0.28,
        "quality_albedo": 86,
        "quality_normal": 92,
        "quality_ormh": 88,
    },
    {
        "out_prefix": "oilrig_s1",
        "polyhaven_id": "metal_plate",
        "sector": 1,
        "hi_size": 512,
        "lo_size": 256,
        "albedo_target_luma": 185,
        "albedo_desaturate": 0.25,
        "albedo_blend_white": 0.30,
        "quality_albedo": 86,
        "quality_normal": 92,
        "quality_ormh": 88,
    },
    {
        "out_prefix": "rock_s2",
        "polyhaven_id": "dark_rock_02",
        "sector": 2,
        "hi_size": 1024,
        "lo_size": 256,
        "ormh_size": 512,
        "albedo_target_luma": 142,
        "albedo_desaturate": 0.0,
        "albedo_contrast": 1.16,
        "albedo_tint": (1.28, 0.96, 0.78),
        "albedo_cavity_ao_pow": 0.25,
        "quality_albedo": 86,
        "quality_normal": 92,
        "quality_ormh": 88,
    },
    {
        "out_prefix": "bark_s3",
        "polyhaven_id": "tree_bark_03",
        "sector": 3,
        "hi_size": 1024,
        "lo_size": 256,
        "ormh_size": 512,
        "albedo_target_luma": 146,
        "albedo_desaturate": 0.0,
        "albedo_contrast": 1.12,
        "albedo_cavity_ao_pow": 0.22,
        "quality_albedo": 86,
        "quality_normal": 92,
        "quality_ormh": 88,
    },
    {
        "out_prefix": "mossrock_s3",
        "polyhaven_id": "aerial_rocks_02",
        "sector": 3,
        "hi_size": 1024,
        "lo_size": 256,
        "ormh_size": 512,
        "albedo_target_luma": 146,
        "albedo_desaturate": 0.0,
        "albedo_contrast": 1.12,
        "albedo_cavity_ao_pow": 0.22,
        "quality_albedo": 86,
        "quality_normal": 92,
        "quality_ormh": 88,
    },
    {
        "out_prefix": "tinroof_s3",
        "polyhaven_id": "corrugated_iron_02",
        "sector": 3,
        "hi_size": 1024,
        "lo_size": 256,
        "ormh_size": 512,
        "albedo_target_luma": 134,
        "albedo_desaturate": 0.08,
        "albedo_contrast": 1.15,
        "albedo_tint": (1.06, 0.96, 0.86),
        "albedo_cavity_ao_pow": 0.22,
        "roughness_floor": 205,
        "quality_albedo": 86,
        "quality_normal": 92,
        "quality_ormh": 88,
    },
    {
        "out_prefix": "wood_s3",
        "polyhaven_id": "old_planks_02",
        "sector": 3,
        "hi_size": 1024,
        "lo_size": 256,
        "ormh_size": 512,
        "albedo_target_luma": 136,
        "albedo_desaturate": 0.05,
        "albedo_contrast": 1.14,
        "albedo_tint": (1.04, 0.98, 0.90),
        "albedo_cavity_ao_pow": 0.24,
        "quality_albedo": 86,
        "quality_normal": 92,
        "quality_ormh": 88,
    },
    {
        "out_prefix": "bridge_s2",
        "polyhaven_id": "cracked_concrete_wall",
        "sector": 2,
        "hi_size": 512,
        "lo_size": 256,
        "albedo_target_luma": 158,
        "albedo_desaturate": 0.0,
        "quality_albedo": 86,
        "quality_normal": 92,
        "quality_ormh": 88,
    },
]


def _open_https(url: str, timeout: int):
    if not url.startswith("https://"):
        raise ValueError(f"Only https:// URLs are permitted: {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "iron-bastion-pbr-baker/1.0"})  # noqa: S310
    return urllib.request.urlopen(req, timeout=timeout)  # noqa: S310


def fetch_json(url: str) -> dict:
    """Fetch and decode a UTF-8 JSON payload over HTTPS.

    Uses `_open_https` (rejects non-`https://` URLs) with a 30s timeout.

    Args:
        url: HTTPS endpoint returning a JSON object.

    Returns:
        Parsed JSON object.

    Raises:
        ValueError: If `url` does not start with `https://`.
    """
    with _open_https(url, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _is_valid_image(path: Path) -> bool:
    if not path.exists() or path.stat().st_size <= 1024:
        return False
    try:
        with Image.open(path) as im:
            im.verify()
        return True
    except OSError:
        return False


def download_file(url: str, dest: Path) -> None:
    """Download an image from HTTPS to `dest` unless a valid image already exists.

    Skips the network request if `dest` is > 1024 bytes and passes `Image.verify()`.

    Args:
        url: HTTPS image URL.
        dest: Target local path (parent directories are created automatically).
    """
    if _is_valid_image(dest):
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    with _open_https(url, timeout=60) as resp:
        dest.write_bytes(resp.read())


def ensure_mirror_sources() -> None:
    """Download and SHA-256-verify the immutable GitHub Release mirror `assets-src-v1`."""
    global _MIRROR_EXTRACTED
    if _MIRROR_EXTRACTED:
        return
    SRC_ROOT.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix=".tar.zst", delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        with _open_https(GITHUB_MIRROR_URL, timeout=120) as resp:
            data = resp.read()
        digest = hashlib.sha256(data).hexdigest()
        if digest != GITHUB_MIRROR_SHA256:
            raise RuntimeError(f"Mirror SHA-256 mismatch: got {digest}, expected {GITHUB_MIRROR_SHA256}")
        tmp_path.write_bytes(data)
        subprocess.run(
            ["tar", "--zstd", "-xf", str(tmp_path), "-C", str(SRC_ROOT)],
            check=True,
        )
        _MIRROR_EXTRACTED = True
    finally:
        tmp_path.unlink(missing_ok=True)


def ensure_polyhaven_sources(ph_id: str) -> dict[str, Path]:
    """Ensure the four 1k Poly Haven source maps exist locally for `ph_id`.

    Resolution order:
    1. Reuse valid cached PNGs under `assets-src/textures/<ph_id>/`.
    2. If `--from-mirror` is passed in `sys.argv`, extract the SHA-256-verified
       GitHub Release archive (`assets-src-v1`) instead of hitting the API.
    3. Otherwise fetch URLs from Poly Haven API; on any failure, fall back to
       the verified mirror archive before re-raising.

    Args:
        ph_id: Poly Haven asset identifier (e.g. `rock_boulder_dry`).

    Returns:
        Mapping of `diff`, `nor_gl`, `arm`, `disp` to verified local PNG paths.

    Raises:
        RuntimeError: If an expected 1k map URL is missing from the API response.
    """
    src_dir = SRC_ROOT / ph_id
    paths = {
        "diff": src_dir / f"{ph_id}_diff_1k.png",
        "nor_gl": src_dir / f"{ph_id}_nor_gl_1k.png",
        "arm": src_dir / f"{ph_id}_arm_1k.png",
        "disp": src_dir / f"{ph_id}_disp_1k.png",
    }
    if all(_is_valid_image(p) for p in paths.values()):
        return paths
    if "--from-mirror" in sys.argv:
        ensure_mirror_sources()
        if all(_is_valid_image(p) for p in paths.values()):
            return paths
    try:
        files = fetch_json(f"https://api.polyhaven.com/files/{ph_id}")
        mapping = {"diff": "Diffuse", "nor_gl": "nor_gl", "arm": "arm", "disp": "Displacement"}
        for key, api_key in mapping.items():
            node = files.get(api_key, {}).get("1k", {})
            url = (node.get("png") or node.get("jpg") or {}).get("url")
            if not url:
                raise RuntimeError(f"Missing 1k {api_key} URL for Poly Haven asset {ph_id}")
            download_file(url, paths[key])
    except Exception:
        ensure_mirror_sources()
        if not all(_is_valid_image(p) for p in paths.values()):
            raise
    return paths


def normalize_albedo(
    img: Image.Image,
    target_luma: float,
    desaturate: float = 0.0,
    blend_white: float = 0.0,
    contrast: float = 1.0,
    tint: tuple[float, float, float] | None = None,
    cavity_ao: Image.Image | None = None,
    cavity_ao_pow: float = 0.0,
) -> Image.Image:
    """Lift dark physically-calibrated scans so material.color tinting stays readable under AgX."""
    from PIL import ImageEnhance, ImageStat

    out = img
    if desaturate > 0.0:
        out = ImageEnhance.Color(out).enhance(max(0.0, 1.0 - desaturate))
    mean_luma = sum(ImageStat.Stat(out.convert("L")).mean) or 128.0
    gain = min(2.4, max(0.85, target_luma / mean_luma))
    out = ImageEnhance.Brightness(out).enhance(gain)
    if contrast != 1.0:
        out = ImageEnhance.Contrast(out).enhance(contrast)
    if tint is not None or (cavity_ao is not None and cavity_ao_pow > 0.0):
        tr, tg, tb = tint if tint is not None else (1.0, 1.0, 1.0)
        r_ch, g_ch, b_ch = out.split()
        if cavity_ao is not None and cavity_ao_pow > 0.0:
            ao_lut = [((v / 255.0) ** cavity_ao_pow) for v in range(256)]
            ao_px = cavity_ao.resize(out.size).load()
            r_px, g_px, b_px = r_ch.load(), g_ch.load(), b_ch.load()
            w, h = out.size
            for y in range(h):
                for x in range(w):
                    c = ao_lut[ao_px[x, y]]
                    r_px[x, y] = min(255, int(r_px[x, y] * tr * c))
                    g_px[x, y] = min(255, int(g_px[x, y] * tg * c))
                    b_px[x, y] = min(255, int(b_px[x, y] * tb * c))
            out = Image.merge("RGB", (r_ch, g_ch, b_ch))
        else:
            r_ch = r_ch.point(lambda p: min(255, int(p * tr)))
            g_ch = g_ch.point(lambda p: min(255, int(p * tg)))
            b_ch = b_ch.point(lambda p: min(255, int(p * tb)))
            out = Image.merge("RGB", (r_ch, g_ch, b_ch))
    if blend_white > 0.0:
        out = Image.blend(out, Image.new("RGB", out.size, (255, 255, 255)), min(0.95, blend_white))
    return out


def load_displacement_u8(path: Path) -> Image.Image:
    """Convert 16-bit (I;16) or 8-bit displacement PNGs to normalized full-range 8-bit L."""
    im = Image.open(path)
    src = im if im.mode.startswith("I") else im.convert("L")
    lo, hi = src.getextrema()
    span = max(1, hi - lo)
    scale = 248.0 / span
    offset = 4.0 - lo * scale
    out = src.point(lambda p: p * scale + offset)
    return out.convert("L") if out.mode != "L" else out


def pack_set(spec: dict) -> None:
    """Bake one Poly Haven CC0 material into runtime WebP albedo, normal, and ORMH maps.

    Outputs 5 files under `assets/textures/`: full & `-lite` albedo/normal maps,
    plus a single RGBA `<prefix>_ormh-lite.webp` packing:
    - R: ambient occlusion (`arm.r`)
    - G: roughness (`arm.g`, optionally clamped to `roughness_floor`)
    - B: constant `255` (full mask; metalness stays controlled by shader scalars)
    - A: normalized 8-bit displacement height (`alpha_quality=100` to avoid collapse)

    Validates the written ORMH alpha channel after encoding and raises if the
    height dynamic range collapsed (`hi - lo < 64` or `stddev < 8.0`).

    Args:
        spec: Entry from `TEXTURE_SETS` defining asset ID, sizes, qualities, and
            albedo normalization parameters.

    Raises:
        RuntimeError: If the encoded ORMH lacks alpha or its height channel collapsed.
    """
    ph_id = spec["polyhaven_id"]
    prefix = spec["out_prefix"]
    paths = ensure_polyhaven_sources(ph_id)
    OUT_ROOT.mkdir(parents=True, exist_ok=True)

    norm = Image.open(paths["nor_gl"]).convert("RGB")
    arm = Image.open(paths["arm"]).convert("RGB")
    disp = load_displacement_u8(paths["disp"])

    ao_ch, rough_ch, _ = arm.split()
    roughness_floor = spec.get("roughness_floor", 0)
    if roughness_floor > 0:
        rough_ch = rough_ch.point(lambda p: max(roughness_floor, p))
    diff = normalize_albedo(
        Image.open(paths["diff"]).convert("RGB"),
        spec.get("albedo_target_luma", 160),
        spec.get("albedo_desaturate", 0.0),
        spec.get("albedo_blend_white", 0.0),
        spec.get("albedo_contrast", 1.0),
        spec.get("albedo_tint"),
        ao_ch,
        spec.get("albedo_cavity_ao_pow", 0.0),
    )
    metal_full = Image.new("L", arm.size, 255)
    ormh = Image.merge("RGBA", (ao_ch, rough_ch, metal_full, disp))

    resample = Image.Resampling.LANCZOS
    for suffix, sz in (("", spec["hi_size"]), ("-lite", spec["lo_size"])):
        diff.resize((sz, sz), resample).save(
            OUT_ROOT / f"{prefix}_albedo{suffix}.webp",
            format="WEBP",
            quality=spec["quality_albedo"],
            method=6,
        )
        norm.resize((sz, sz), resample).save(
            OUT_ROOT / f"{prefix}_normal{suffix}.webp",
            format="WEBP",
            quality=spec["quality_normal"],
            method=6,
        )
    ormh_sz = spec.get("ormh_size", spec["lo_size"])
    ormh_path = OUT_ROOT / f"{prefix}_ormh-lite.webp"
    ormh.resize((ormh_sz, ormh_sz), resample).save(
        ormh_path,
        format="WEBP",
        quality=spec["quality_ormh"],
        alpha_quality=100,
        method=6,
    )
    with Image.open(ormh_path) as chk:
        if chk.mode != "RGBA":
            raise RuntimeError(f"{ormh_path.name} missing alpha height channel (mode={chk.mode})")
        h_ch = chk.split()[3]
        lo, hi = h_ch.getextrema()
        std = ImageStat.Stat(h_ch).stddev[0]
        if hi - lo < 64 or std < 8.0:
            raise RuntimeError(f"{ormh_path.name} height channel collapsed ({lo}..{hi}, std={std:.1f})")

    sizes = [f"{p.name}={p.stat().st_size / 1024:.1f}KB" for p in sorted(OUT_ROOT.glob(f"{prefix}_*.webp"))]
    print(f"[textures:bake] {prefix} ({ph_id} CC0): " + ", ".join(sizes))


def write_pbr_manifest(out_root: Path = OUT_ROOT, manifest_path: Path = MANIFEST_PATH) -> Path:
    """Deterministically generate `assets/textures/pbr-manifest.json` from TEXTURE_SETS & on-disk WebP files."""
    packs = []
    for spec in sorted(TEXTURE_SETS, key=lambda s: s["out_prefix"]):
        prefix = spec["out_prefix"]
        files = []
        for suffix in sorted(EXPECTED_PACK_SUFFIXES):
            fp = out_root / f"{prefix}{suffix}"
            if not fp.is_file():
                raise FileNotFoundError(f"Missing baked PBR texture for manifest: assets/textures/{fp.name}")
            raw = fp.read_bytes()
            files.append(
                {
                    "bytes": len(raw),
                    "path": f"assets/textures/{fp.name}",
                    "sha256": hashlib.sha256(raw).hexdigest(),
                }
            )
        packs.append(
            {
                "files": files,
                "polyhavenId": spec["polyhaven_id"],
                "prefix": prefix,
                "sector": spec["sector"],
                "sizes": {"hi": spec["hi_size"], "lo": spec["lo_size"]},
            }
        )
    payload = {"packs": packs, "schemaVersion": 1}
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"[textures:manifest] wrote {manifest_path.relative_to(REPO_ROOT)} ({len(packs)} packs)")
    return manifest_path


def main() -> None:
    """CLI entry point for baking PBR texture packs and regenerating `pbr-manifest.json`.

    Supported `sys.argv` flags:
    - `--only=<p1,p2>`: bake only the named `out_prefix` entries from `TEXTURE_SETS`.
    - `--manifest-only`: skip baking and only rewrite `pbr-manifest.json`.
    - `--from-mirror`: passed through to `ensure_polyhaven_sources` to bypass API calls.

    Raises:
        ValueError: If `--only` references an unknown `out_prefix`.
    """
    os.chdir(REPO_ROOT)
    only_arg = next((a for a in sys.argv[1:] if a.startswith("--only=")), None)
    if "--manifest-only" not in sys.argv:
        if only_arg is not None:
            only_prefixes = {p.strip() for p in only_arg.split("=", 1)[1].split(",") if p.strip()}
            known = {s["out_prefix"] for s in TEXTURE_SETS}
            unknown = sorted(only_prefixes - known)
            if unknown:
                raise ValueError(f"Unknown --only prefix(es): {', '.join(unknown)}")
            selected = [s for s in TEXTURE_SETS if s["out_prefix"] in only_prefixes]
        else:
            selected = TEXTURE_SETS
        for spec in selected:
            pack_set(spec)
    write_pbr_manifest()


if __name__ == "__main__":
    main()
