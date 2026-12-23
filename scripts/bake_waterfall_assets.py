#!/usr/bin/env python3
"""Deterministic S3 Waterfall VFX & Tepui Gorge 2.5D Backdrop Baker.

Reads photorealistic sources from `assets-src/parallax/`:
  - `s3_tepui_gorge.jpg`        (Guiana Highlands panorama -> sky cutout + core-only defringe)
  - `s3_waterfall_vfx_2x2.jpg`  (2x2 VFX sheet -> R=streaks, G=foam, B=mist puff, A=veil)

Outputs in `assets/textures/` (100% lazy-loaded on Sector 3 entry, 0 KB boot):
  - `waterfall_s3_fx.webp`       (512x512 RGBA, exact=True, A in [ALPHA_FLOOR..255])
  - `waterfall_s3_fx-lite.webp`  (256x256 RGBA, exact=True, A in [ALPHA_FLOOR..255])
  - `gorge_s3_backdrop.webp`     (1024x576 RGBA, exact=True, 0% sky halo)
  - `gorge_s3_backdrop-lite.webp`(512x288 RGBA, exact=True, 0% sky halo)
"""

from __future__ import annotations

import argparse
import math
from collections import deque
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "assets-src" / "parallax"
OUT_DIR = ROOT / "assets" / "textures"

# Floor >= 36 guarantees lossy WebP exact=True round-trip stays >= 32 (zero RGB zeroing).
ALPHA_FLOOR = 36
MIN_ALPHA_ROUNDTRIP = 32
QUAD_INSET = 10

GORGE_CORE_ERODE_PX = 2
GORGE_DEFRINGE_PASSES = 16
GORGE_VARIANTS = (
    ((1024, 576), "", 86),
    ((512, 288), "-lite", 82),
)

FX_BLACK_FLOOR_MIST = 14
FX_BLACK_FLOOR_FLOW = 8
FX_SEAMLESS_OVERLAP_X = 0.20
FX_SEAMLESS_OVERLAP_Y = 0.22
FX_MIST_VIGNETTE_START = 0.50
FX_MIST_VIGNETTE_END = 0.90
FX_VARIANTS = (
    ((512, 512), "", 88),
    ((256, 256), "-lite", 82),
)

SKY_TRANSPARENT_ALPHA = 16
SKY_OPAQUE_ALPHA = 240
SKY_CUTOUT_PCT_RANGE = (15.0, 60.0)


def _flat_data(im: Image.Image) -> list:
    return list(im.get_flattened_data()) if hasattr(im, "get_flattened_data") else list(im.getdata())


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    t = max(0.0, min(1.0, (x - edge0) / max(1e-6, edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def _is_sky_pixel(r: int, g: int, b: int, y: int, h: int) -> bool:
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    if y < int(h * 0.28):
        return lum >= 194.0 and r >= 170 and g >= 198 and b >= 210 and (g - b) <= 16
    # Near horizon (distant misty tepuis): stricter bright-sky bar stops above hazy valley mesas.
    return lum >= 216.0 and r >= 208 and g >= 216 and b >= 214 and (g - b) <= 16


def _flood_upper_sky_mask(px: list[tuple[int, ...]], w: int, h: int) -> bytearray:
    """Flood-fills upper sky from y=0 + upper crown sky holes, preserving hazy valley tepuis."""
    max_sky_y = int(h * 0.45)
    crown_hole_y = int(h * 0.34)
    is_sky = [False] * (w * h)
    for y in range(max_sky_y):
        row = y * w
        for x in range(w):
            r, g, b = px[row + x]
            if _is_sky_pixel(r, g, b, y, h):
                is_sky[row + x] = True

    sky = bytearray(w * h)
    q: deque[int] = deque()
    for x in range(w):
        if is_sky[x] and not sky[x]:
            sky[x] = 1
            q.append(x)
    # Seed bright sky pockets enclosed inside thin emergent upper tree branches only.
    for y in range(crown_hole_y):
        row = y * w
        for x in range(w):
            idx = row + x
            if sky[idx] or not is_sky[idx]:
                continue
            r, g, b = px[idx]
            if min(r, g, b) >= 218 and (max(r, g, b) - min(r, g, b)) <= 24:
                sky[idx] = 1
                q.append(idx)
    while q:
        idx = q.popleft()
        x, y = idx % w, idx // w
        for ni in (
            idx - 1 if x > 0 else -1,
            idx + 1 if x + 1 < w else -1,
            idx - w if y > 0 else -1,
            idx + w if y + 1 < max_sky_y else -1,
        ):
            if ni >= 0 and is_sky[ni] and not sky[ni]:
                sky[ni] = 1
                q.append(ni)
    return sky


def _dilate_mask(mask: bytearray, w: int, h: int, passes: int) -> bytearray:
    cur = bytearray(mask)
    for _ in range(passes):
        nxt = bytearray(cur)
        for y in range(h):
            row = y * w
            for x in range(w):
                i = row + x
                if cur[i]:
                    continue
                if (
                    (x > 0 and cur[i - 1])
                    or (x + 1 < w and cur[i + 1])
                    or (y > 0 and cur[i - w])
                    or (y + 1 < h and cur[i + w])
                ):
                    nxt[i] = 1
        cur = nxt
    return cur


def _build_gorge_alpha(px: list[tuple[int, ...]], sky: bytearray, w: int, h: int) -> list[int]:
    """Soft 2px anti-aliased edge alpha along sky boundary while keeping valleys 100% opaque."""
    near1 = _dilate_mask(sky, w, h, 1)
    near2 = _dilate_mask(near1, w, h, 1)
    alpha = [255] * (w * h)
    for i, (r, g, b) in enumerate(px):
        if sky[i]:
            alpha[i] = 0
        elif near2[i]:
            lum = 0.299 * r + 0.587 * g + 0.114 * b
            if near1[i] and lum >= 168.0:
                alpha[i] = round((1.0 - _smoothstep(168.0, 224.0, lum)) * 255.0)
            elif lum >= 186.0:
                alpha[i] = round((1.0 - _smoothstep(186.0, 232.0, lum)) * 255.0)
    return alpha


def _avg_trusted_neighbors(
    out: list[tuple[int, int, int]], trusted: list[bool], x: int, y: int, w: int, h: int
) -> tuple[int, int, int] | None:
    sr = sg = sb = cnt = 0
    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        ty, tx = y + dy, x + dx
        if 0 <= ty < h and 0 <= tx < w:
            ti = ty * w + tx
            if trusted[ti]:
                p = out[ti]
                sr += p[0]
                sg += p[1]
                sb += p[2]
                cnt += 1
    return (sr // cnt, sg // cnt, sb // cnt) if cnt > 0 else None


def _find_trusted_frontier(trusted: list[bool], w: int, h: int) -> list[int]:
    frontier: list[int] = []
    for y in range(h):
        row = y * w
        for x in range(w):
            i = row + x
            if not trusted[i]:
                continue
            has_untrusted = (
                (x > 0 and not trusted[i - 1])
                or (x + 1 < w and not trusted[i + 1])
                or (y > 0 and not trusted[i - w])
                or (y + 1 < h and not trusted[i + w])
            )
            if has_untrusted:
                frontier.append(i)
    return frontier


def _defringe_from_strict_core(
    rgb_px: list[tuple[int, int, int]],
    alpha: list[int],
    sky: bytearray,
    w: int,
    h: int,
    erode_px: int = 2,
    max_passes: int = 18,
) -> list[tuple[int, int, int]]:
    """Overwrites RGB of all sky & boundary pixels strictly from uncontaminated opaque core."""
    contaminated = _dilate_mask(sky, w, h, erode_px)
    out = list(rgb_px)
    trusted = [alpha[i] >= 250 and not contaminated[i] for i in range(w * h)]
    frontier = _find_trusted_frontier(trusted, w, h)

    for _ in range(max_passes):
        updates: dict[int, tuple[int, int, int]] = {}
        for src_i in frontier:
            sx, sy = src_i % w, src_i // w
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                ny, nx = sy + dy, sx + dx
                if not (0 <= ny < h and 0 <= nx < w):
                    continue
                ni = ny * w + nx
                if trusted[ni] or ni in updates:
                    continue
                avg = _avg_trusted_neighbors(out, trusted, nx, ny, w, h)
                if avg is not None:
                    updates[ni] = avg
        if not updates:
            break
        frontier = list(updates.keys())
        for ni, col in updates.items():
            out[ni] = col
            trusted[ni] = True
    return out


def _grade_gorge_s3(rgb_px: list[tuple[int, int, int]]) -> list[tuple[int, int, int]]:
    """Gentle S3 Amazonia warm chlorophyll balance while preserving hazy distant valley depth."""
    out: list[tuple[int, int, int]] = []
    for r, g, b in rgb_px:
        rn, gn, bn = r / 255.0, g / 255.0, b / 255.0
        lum = 0.299 * rn + 0.587 * gn + 0.114 * bn
        # Preserve atmospheric haze on distant bright mesas; grade foreground foliage/cliffs gently
        fg = 1.0 - _smoothstep(0.55, 0.80, lum)
        green = max(0.0, min(1.0, (gn - bn) * 2.2 + (gn - rn) * 1.1))
        rn *= 1.0 - 0.08 * fg * green
        gn *= 1.0 + 0.02 * fg * green
        bn *= 1.0 - 0.14 * fg * green
        out.append(
            (
                int(max(0, min(255, round(rn * 255.0)))),
                int(max(0, min(255, round(gn * 255.0)))),
                int(max(0, min(255, round(bn * 255.0)))),
            )
        )
    return out


def _save_gorge_variant(
    rgb_src: Image.Image, alpha_src: Image.Image, size: tuple[int, int], out_path: Path, q: int
) -> Image.Image:
    """Resizes RGB (BILINEAR, zero ringing) + Alpha (LANCZOS), re-defringes at target res, saves WebP."""
    rgb_r = rgb_src.resize(size, Image.Resampling.BILINEAR)
    a_r = alpha_src.resize(size, Image.Resampling.LANCZOS)
    w, h = size
    a_px = _flat_data(a_r)
    sky_r = bytearray(1 if a < 220 else 0 for a in a_px)
    rgb_clean = _defringe_from_strict_core(_flat_data(rgb_r), a_px, sky_r, w, h, erode_px=1, max_passes=10)
    rgb_clean = _grade_gorge_s3(rgb_clean)
    merged = Image.new("RGBA", size)
    merged.putdata([(rgb_clean[i][0], rgb_clean[i][1], rgb_clean[i][2], a_px[i]) for i in range(w * h)])
    merged.save(out_path, "WEBP", quality=q, method=6, exact=True)
    return merged


def _emit_gorge_preview(full_path: Path, preview_dir: Path) -> None:
    preview_dir.mkdir(parents=True, exist_ok=True)
    rt = Image.open(full_path).convert("RGBA")
    w, h = rt.size
    a_ch = rt.getchannel("A")
    plate = Image.new("RGB", (w, h * 3))
    dark = Image.new("RGBA", (w, h), (20, 24, 32, 255))
    dark.alpha_composite(rt)
    sky = Image.new("RGBA", (w, h), (132, 186, 218, 255))
    sky.alpha_composite(rt)
    plate.paste(dark.convert("RGB"), (0, 0))
    plate.paste(sky.convert("RGB"), (0, h))
    plate.paste(Image.merge("RGB", (a_ch, a_ch, a_ch)), (0, h * 2))
    out_p = preview_dir / "gorge_cutout_check.png"
    plate.save(out_p)
    print(f"Saved preview plate: {out_p}")


def bake_gorge(preview_dir: Path | None = None) -> None:
    """Cut out the sky from the tepui gorge panorama and export full/lite WebP backdrops.

    Flood-fills the upper sky mask from `assets-src/parallax/s3_tepui_gorge.jpg`,
    builds a soft alpha cutout, defringes edge RGB using only uncontaminated core
    pixels (`GORGE_CORE_ERODE_PX`, `GORGE_DEFRINGE_PASSES`), and writes the variants
    defined in `GORGE_VARIANTS`.

    Args:
        preview_dir: Optional directory where a 3-panel cutout diagnostic PNG
            (`gorge_cutout_check.png`) is written.
    """
    src_path = SRC_DIR / "s3_tepui_gorge.jpg"
    im = Image.open(src_path).convert("RGB")
    w, h = im.size
    px = _flat_data(im)
    sky = _flood_upper_sky_mask(px, w, h)
    alpha = _build_gorge_alpha(px, sky, w, h)
    rgb_clean = _defringe_from_strict_core(
        px, alpha, sky, w, h, erode_px=GORGE_CORE_ERODE_PX, max_passes=GORGE_DEFRINGE_PASSES
    )

    rgb_im = Image.new("RGB", (w, h))
    rgb_im.putdata(rgb_clean)
    alpha_im = Image.new("L", (w, h))
    alpha_im.putdata(alpha)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for sz, suffix, q in GORGE_VARIANTS:
        out_p = OUT_DIR / f"gorge_s3_backdrop{suffix}.webp"
        _save_gorge_variant(rgb_im, alpha_im, sz, out_p, q=q)
        print(f"Baked {out_p.name} ({out_p.stat().st_size / 1024:.1f} KB, {sz[0]}x{sz[1]})")
    if preview_dir:
        _emit_gorge_preview(OUT_DIR / "gorge_s3_backdrop.webp", preview_dir)


def _normalize_gray(img: Image.Image, black_floor: int = 8) -> tuple[list[int], int, int]:
    w, h = img.size
    raw = _flat_data(img)
    hi = max(raw) if raw else 255
    span = max(1, hi - black_floor)
    norm = [int(max(0, min(255, round((v - black_floor) * 255.0 / span)))) for v in raw]
    return norm, w, h


def _fold_seamless_x(arr: list[int], w: int, h: int, ov_frac: float) -> tuple[list[int], int, int]:
    """C1 overlap-fold in X: out[0] joins seamlessly to out[nw-1] with zero seam discontinuity."""
    ov = max(8, int(w * ov_frac))
    nw = w - ov
    out = [0] * (nw * h)
    weights = [0.5 - 0.5 * math.cos(math.pi * x / ov) for x in range(ov)]
    for y in range(h):
        src_r = y * w
        dst_r = y * nw
        for x in range(ov):
            t = weights[x]
            out[dst_r + x] = round(arr[src_r + nw + x] * (1.0 - t) + arr[src_r + x] * t)
        for x in range(ov, nw):
            out[dst_r + x] = arr[src_r + x]
    return out, nw, h


def _fold_seamless_y(arr: list[int], w: int, h: int, ov_frac: float) -> tuple[list[int], int, int]:
    """C1 overlap-fold in Y: out[0] joins seamlessly to out[nh-1] for continuous vertical flow."""
    ov = max(8, int(h * ov_frac))
    nh = h - ov
    out = [0] * (w * nh)
    for y in range(ov):
        t = 0.5 - 0.5 * math.cos(math.pi * y / ov)
        src_a = (nh + y) * w
        src_b = y * w
        dst_r = y * w
        for x in range(w):
            out[dst_r + x] = round(arr[src_a + x] * (1.0 - t) + arr[src_b + x] * t)
    for y in range(ov, nh):
        src_r = y * w
        dst_r = y * w
        out[dst_r : dst_r + w] = arr[src_r : src_r + w]
    return out, w, nh


def _apply_radial_puff_mask(arr: list[int], w: int, h: int) -> list[int]:
    """Smooth radial vignette to 0 near quad edges so GPU mist billboards never clip."""
    cx, cy = (w - 1) * 0.5, (h - 1) * 0.5
    inv_r = 1.0 / max(1.0, min(cx, cy))
    out = [0] * (w * h)
    for y in range(h):
        dy = (y - cy) * inv_r
        row = y * w
        for x in range(w):
            dx = (x - cx) * inv_r
            r = math.hypot(dx, dy)
            mask = 1.0 - _smoothstep(FX_MIST_VIGNETTE_START, FX_MIST_VIGNETTE_END, r)
            out[row + x] = round(arr[row + x] * mask)
    return out


def _bake_fx_channel(
    quad: Image.Image, size: tuple[int, int], *, seamless: bool, radial: bool
) -> Image.Image:
    floor = FX_BLACK_FLOOR_MIST if radial else FX_BLACK_FLOOR_FLOW
    arr, w, h = _normalize_gray(quad, black_floor=floor)
    if seamless:
        arr, w, h = _fold_seamless_x(arr, w, h, FX_SEAMLESS_OVERLAP_X)
        arr, w, h = _fold_seamless_y(arr, w, h, FX_SEAMLESS_OVERLAP_Y)
    if radial:
        arr = _apply_radial_puff_mask(arr, w, h)
    ch = Image.new("L", (w, h))
    ch.putdata(arr)
    return ch.resize(size, Image.Resampling.LANCZOS)


def _remap_alpha_floor(ch: Image.Image) -> Image.Image:
    scale = (255 - ALPHA_FLOOR) / 255.0
    out = Image.new("L", ch.size)
    out.putdata([max(ALPHA_FLOOR, min(255, ALPHA_FLOOR + round(v * scale))) for v in _flat_data(ch)])
    return out


def _tile2x2(ch: Image.Image) -> Image.Image:
    w, h = ch.size
    out = Image.new("L", (w * 2, h * 2))
    for oy in (0, h):
        for ox in (0, w):
            out.paste(ch, (ox, oy))
    return out


def _emit_fx_preview(fx_path: Path, preview_dir: Path) -> None:
    preview_dir.mkdir(parents=True, exist_ok=True)
    rt = Image.open(fx_path).convert("RGBA")
    r_ch, g_ch, b_ch, a_ch = rt.split()
    a_unpacked = Image.new("L", a_ch.size)
    span = 255.0 - ALPHA_FLOOR
    a_unpacked.putdata(
        [int(max(0, min(255, round((v - ALPHA_FLOOR) * 255.0 / span)))) for v in _flat_data(a_ch)]
    )

    sheet = Image.new("L", (1024, 1024))
    sheet.paste(_tile2x2(r_ch).resize((512, 512), Image.Resampling.BILINEAR), (0, 0))
    sheet.paste(_tile2x2(g_ch).resize((512, 512), Image.Resampling.BILINEAR), (512, 0))
    sheet.paste(b_ch.resize((512, 512), Image.Resampling.BILINEAR), (0, 512))
    sheet.paste(_tile2x2(a_unpacked).resize((512, 512), Image.Resampling.BILINEAR), (512, 512))
    out_p = preview_dir / "fx_channels_check.png"
    sheet.save(out_p)
    print(f"Saved preview plate: {out_p}")


def bake_waterfall(preview_dir: Path | None = None) -> None:
    """Pack the 2x2 waterfall VFX sheet into seamless RGBA WebP textures (full & lite).

    Slices `s3_waterfall_vfx_2x2.jpg` with a `QUAD_INSET` margin to drop grid borders,
    then encodes each quadrant into one RGBA channel with `exact=True`:
    - R: streaks (seamless X/Y overlap-fold)
    - G: foam (seamless X/Y overlap-fold)
    - B: mist puff (radial vignette so billboards never clip edges)
    - A: veil (seamless X/Y, remapped to `[ALPHA_FLOOR..255]` so WebP keeps RGB intact)

    Outputs the variants defined in `FX_VARIANTS`.

    Args:
        preview_dir: Optional directory where a 2x2 channel verification sheet
            (`fx_channels_check.png`) is written.
    """
    src_path = SRC_DIR / "s3_waterfall_vfx_2x2.jpg"
    im = Image.open(src_path).convert("RGB")
    w, h = im.size
    hw, hh = w // 2, h // 2
    m = QUAD_INSET
    quads = (
        im.crop((m, m, hw - m, hh - m)).convert("L"),
        im.crop((hw + m, m, w - m, hh - m)).convert("L"),
        im.crop((m, hh + m, hw - m, h - m)).convert("L"),
        im.crop((hw + m, hh + m, w - m, h - m)).convert("L"),
    )

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for sz, suffix, q in FX_VARIANTS:
        ch_r = _bake_fx_channel(quads[0], sz, seamless=True, radial=False)
        ch_g = _bake_fx_channel(quads[1], sz, seamless=True, radial=False)
        ch_b = _bake_fx_channel(quads[2], sz, seamless=False, radial=True)
        ch_a = _remap_alpha_floor(_bake_fx_channel(quads[3], sz, seamless=True, radial=False))
        out_p = OUT_DIR / f"waterfall_s3_fx{suffix}.webp"
        Image.merge("RGBA", (ch_r, ch_g, ch_b, ch_a)).save(out_p, "WEBP", quality=q, method=6, exact=True)
        print(f"Baked {out_p.name} ({out_p.stat().st_size / 1024:.1f} KB, {sz[0]}x{sz[1]})")

    if preview_dir:
        _emit_fx_preview(OUT_DIR / "waterfall_s3_fx.webp", preview_dir)


def verify_roundtrip() -> None:
    """Re-open exported WebP files and assert alpha-floor and sky-cutout invariants.

    Checks that:
    - Waterfall FX textures preserve `min(alpha) >= MIN_ALPHA_ROUNDTRIP` after WebP compression.
    - Gorge backdrops have transparent sky share within `SKY_CUTOUT_PCT_RANGE`.

    Raises:
        RuntimeError: If any exported WebP violates its alpha or sky-cutout guard.
    """
    for name in (
        "waterfall_s3_fx.webp",
        "waterfall_s3_fx-lite.webp",
        "gorge_s3_backdrop.webp",
        "gorge_s3_backdrop-lite.webp",
    ):
        p = OUT_DIR / name
        im = Image.open(p).convert("RGBA")
        r, g, b, a = im.split()
        kb = p.stat().st_size / 1024.0
        if "fx" in name:
            a_min = a.getextrema()[0]
            if a_min < MIN_ALPHA_ROUNDTRIP:
                raise RuntimeError(f"{name}: alpha floor breached ({a_min} < {MIN_ALPHA_ROUNDTRIP})")
            print(
                f"OK {name} ({kb:.1f} KB, {im.size[0]}x{im.size[1]}) "
                f"R={r.getextrema()} G={g.getextrema()} B={b.getextrema()} A={a.getextrema()}"
            )
        else:
            a_px = _flat_data(a)
            trans_pct = 100.0 * sum(1 for v in a_px if v < SKY_TRANSPARENT_ALPHA) / len(a_px)
            opaque_pct = 100.0 * sum(1 for v in a_px if v >= SKY_OPAQUE_ALPHA) / len(a_px)
            lo_pct, hi_pct = SKY_CUTOUT_PCT_RANGE
            if not (lo_pct <= trans_pct <= hi_pct):
                raise RuntimeError(f"{name}: unexpected sky cutout {trans_pct:.1f}%")
            print(
                f"OK {name} ({kb:.1f} KB, {im.size[0]}x{im.size[1]}) "
                f"A={a.getextrema()} sky={trans_pct:.1f}% opaque={opaque_pct:.1f}%"
            )


def main() -> None:
    """CLI entry point baking S3 gorge and waterfall assets, then verifying outputs.

    Accepts optional `--preview-dir <path>` to emit diagnostic PNG plates alongside
    the exported WebP textures.
    """
    parser = argparse.ArgumentParser(
        description="Bake S3 waterfall FX RGBA and tepui gorge 2.5D WebP assets."
    )
    parser.add_argument("--preview-dir", type=Path, default=None)
    args = parser.parse_args()
    bake_gorge(args.preview_dir)
    bake_waterfall(args.preview_dir)
    verify_roundtrip()


if __name__ == "__main__":
    main()
