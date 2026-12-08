#!/usr/bin/env python3
"""
Build-time (pre-computed, outside browser runtime) asset builder for Iron Bastion's
seamless 360-degree dual-layer photographic cumulus panoramas:
  - Inputs (versioned build-time sources, never shipped to prod `dist/`):
      `assets-src/clouds/cloud_raw_01.jpg .. cloud_raw_06.jpg`
  - Outputs (versioned runtime WebP atlases copied to `dist/assets/clouds/`):
      `assets/clouds/sky-clouds-pano.webp` (2048x512 RGBA8, BALANCED/HIGH/ULTRA)
      `assets/clouds/sky-clouds-pano-lite.webp` (1024x256 RGBA8, MOBILE/PERFORMANCE)

Pipeline per source cumulus photo:
  1. Chroma-difference sky keying + residual blue sky decontamination.
  2. Tight non-transparent `getbbox()` auto-crop (eliminates empty horizon gap above bridges/cliffs).
  3. Periodic 360-degree wrap compositing onto Band 0 (Far Hero Horizon Wall) and Band 1 (Mid Deck).
  4. Vertical strip edge guards + 6-pass periodic RGB dilation into `alpha == 0` for halo-free mipmaps.
  5. WebP encoding via `cwebp` (`-q 90 -alpha_q 95` full / `-q 88 -alpha_q 94` lite).

Usage:
  task clouds:build
  python3 scripts/build_cloud_pano.py [--inputs-dir assets-src/clouds] [--out-dir assets/clouds]
"""

import argparse
import glob
import os
import subprocess
import tempfile
from PIL import Image


def clamp01(v: float) -> float:
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def extract_clean_cloud(img_path: str, target_w: int, target_h: int) -> Image.Image:
    src = Image.open(img_path).convert("RGB").resize((target_w, target_h), Image.Resampling.LANCZOS)
    px = src.load()

    rs, gs, bs = [], [], []
    for y in range(target_h):
        for x in range(target_w):
            if x < 8 or x >= target_w - 8 or y < 8 or y >= target_h - 8:
                r, g, b = px[x, y]
                rs.append(r)
                gs.append(g)
                bs.append(b)
    rs.sort()
    gs.sort()
    bs.sort()
    mid = len(rs) // 2
    sr, sg, sb = rs[mid] / 255.0, gs[mid] / 255.0, bs[mid] / 255.0
    belly_tol = 0.20

    out = Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
    opx = out.load()

    for y in range(target_h):
        by = min(y, target_h - 1 - y)
        border_y = clamp01((by - 2) / 6.0)
        for x in range(target_w):
            bx = min(x, target_w - 1 - x)
            border_f = border_y * clamp01((bx - 2) / 6.0)
            r, g, b = px[x, y]
            rf, gf, bf = r / 255.0, g / 255.0, b / 255.0

            chroma_metric = (bf - rf) * 0.72 + (bf - gf) * 0.28
            sky_metric = (sb - sr) * 0.72 + (sb - sg) * 0.28
            a = clamp01((sky_metric - chroma_metric) / max(sky_metric - belly_tol * 0.88, 0.12))
            if a < 0.035:
                a = 0.0
            else:
                a = clamp01((a - 0.035) / 0.965)
            a = (a**0.90) * border_f
            if a <= 0.004:
                opx[x, y] = (0, 0, 0, 0)
                continue

            inv_a = 1.0 / max(a, 0.12)
            fr = clamp01((rf - (1.0 - a) * sr) * inv_a)
            fg = clamp01((gf - (1.0 - a) * sg) * inv_a)
            fb = clamp01((bf - (1.0 - a) * sb) * inv_a)

            neutral = max(fr, fg)
            blue_cap = neutral + 0.05 * (a * a)
            if fb > blue_cap:
                fb = fb * (0.25 * a) + blue_cap * (1.0 - 0.25 * a)

            opx[x, y] = (
                int(round(clamp01(fr) * 255)),
                int(round(clamp01(fg) * 255)),
                int(round(clamp01(fb) * 255)),
                int(round(clamp01(a) * 255)),
            )

    bbox = out.getbbox()
    if bbox:
        pad = 4
        out = out.crop(
            (
                max(0, bbox[0] - pad),
                max(0, bbox[1] - pad),
                min(target_w, bbox[2] + pad),
                min(target_h, bbox[3] + pad),
            )
        )
    return out


def paste_wrapped(
    canvas: Image.Image,
    sprite: Image.Image,
    cx: float,
    bottom_y: int,
    flip_x: bool = False,
    opacity: float = 1.0,
    tint: tuple[float, float, float] = (1.0, 1.0, 1.0),
) -> Image.Image:
    cw, ch = canvas.size
    sp = sprite.transpose(Image.Transpose.FLIP_LEFT_RIGHT) if flip_x else sprite.copy()
    if opacity < 0.999 or tint != (1.0, 1.0, 1.0):
        spx = sp.load()
        sw, sh = sp.size
        tr, tg, tb = tint
        for y in range(sh):
            for x in range(sw):
                r, g, b, a = spx[x, y]
                if a > 0:
                    spx[x, y] = (
                        min(255, int(r * tr)),
                        min(255, int(g * tg)),
                        min(255, int(b * tb)),
                        min(255, int(a * opacity)),
                    )

    sw, sh = sp.size
    x0 = int(round(cx - sw * 0.5))
    y0 = int(round(bottom_y - sh))
    for shift in (-cw, 0, cw):
        px = x0 + shift
        if px + sw <= 0 or px >= cw:
            continue
        layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        layer.paste(sp, (px, y0))
        canvas = Image.alpha_composite(canvas, layer)
    return canvas


def dilate_rgb_into_transparent(img: Image.Image, passes: int = 6) -> Image.Image:
    w, h = img.size
    px = img.load()
    buf = [[px[x, y] for x in range(w)] for y in range(h)]
    filled = [[px[x, y][3] > 10 for x in range(w)] for y in range(h)]
    for _ in range(passes):
        nbuf = [row[:] for row in buf]
        nfill = [row[:] for row in filled]
        for y in range(h):
            for x in range(w):
                if filled[y][x]:
                    continue
                ar = ag = ab = cnt = 0
                for dy in (-1, 0, 1):
                    ny = y + dy
                    if 0 <= ny < h:
                        for dx in (-1, 0, 1):
                            nx = (x + dx) % w
                            if filled[ny][nx]:
                                c = buf[ny][nx]
                                ar += c[0]
                                ag += c[1]
                                ab += c[2]
                                cnt += 1
                if cnt > 0:
                    nbuf[y][x] = (ar // cnt, ag // cnt, ab // cnt, buf[y][x][3])
                    nfill[y][x] = True
        buf = nbuf
        filled = nfill
    for y in range(h):
        for x in range(w):
            px[x, y] = buf[y][x]
    return img


def apply_strip_vertical_guards(strip: Image.Image) -> Image.Image:
    w, h = strip.size
    px = strip.load()
    for y in range(h):
        top_f = clamp01((y - 2) / 10.0)
        bot_f = clamp01(((h - 1 - y) - 2) / 10.0)
        f = top_f * bot_f
        if f >= 0.999:
            continue
        for x in range(w):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, int(round(a * f)))
    return strip


def resolve_source_images(inputs_dir: str) -> list[str]:
    candidates = sorted(
        p
        for ext in ("*.jpg", "*.jpeg", "*.png", "*.webp")
        for p in glob.glob(os.path.join(inputs_dir, ext))
    )
    if len(candidates) < 6:
        raise SystemExit(
            f"Expected at least 6 cumulus source images in '{inputs_dir}', found {len(candidates)}."
        )
    return candidates[:6]


def build_panoramas(inputs_dir: str, out_dir: str) -> None:
    sources = resolve_source_images(inputs_dir)
    os.makedirs(out_dir, exist_ok=True)
    base_clouds = [extract_clean_cloud(p, 520, 390) for p in sources]
    w_full, h_band = 2048, 256

    # Band 0 (top): Hero Far Cumulus Horizon Wall resting down to y=234..246
    far_band = Image.new("RGBA", (w_full, h_band), (0, 0, 0, 0))
    back_specs = [
        (2, 0.05, 244, 410, 148, False, 0.86, (0.94, 0.96, 1.00)),
        (1, 0.18, 246, 310, 206, False, 0.88, (0.95, 0.97, 1.00)),
        (0, 0.31, 242, 375, 146, True, 0.84, (0.94, 0.96, 1.00)),
        (5, 0.44, 246, 345, 182, False, 0.88, (0.95, 0.97, 1.00)),
        (2, 0.58, 244, 415, 150, True, 0.85, (0.94, 0.96, 1.00)),
        (1, 0.72, 246, 320, 204, True, 0.88, (0.95, 0.97, 1.00)),
        (5, 0.86, 244, 355, 178, False, 0.86, (0.94, 0.96, 1.00)),
        (0, 0.96, 242, 370, 142, False, 0.84, (0.95, 0.97, 1.00)),
    ]
    for idx, xn, by, sw, sh, fl, op, tint in back_specs:
        sp = base_clouds[idx].resize((sw, sh), Image.Resampling.LANCZOS)
        far_band = paste_wrapped(far_band, sp, xn * w_full, by, flip_x=fl, opacity=op, tint=tint)

    front_specs = [
        (5, 0.09, 246, 330, 174, True, 0.96, (1.00, 1.00, 0.99)),
        (0, 0.24, 238, 360, 138, False, 0.97, (1.00, 1.00, 0.99)),
        (1, 0.39, 246, 295, 198, False, 0.98, (1.00, 1.00, 0.99)),
        (2, 0.52, 236, 390, 142, False, 0.96, (1.00, 1.00, 0.99)),
        (5, 0.65, 246, 325, 176, False, 0.97, (1.00, 1.00, 0.99)),
        (0, 0.79, 234, 365, 136, True, 0.96, (1.00, 1.00, 0.99)),
        (1, 0.92, 246, 290, 194, True, 0.97, (1.00, 1.00, 0.99)),
    ]
    for idx, xn, by, sw, sh, fl, op, tint in front_specs:
        sp = base_clouds[idx].resize((sw, sh), Image.Resampling.LANCZOS)
        far_band = paste_wrapped(far_band, sp, xn * w_full, by, flip_x=fl, opacity=op, tint=tint)

    far_band = dilate_rgb_into_transparent(apply_strip_vertical_guards(far_band), passes=6)

    # Band 1 (bottom): Mid/High Floating Cumulus & Windswept Deck
    mid_band = Image.new("RGBA", (w_full, h_band), (0, 0, 0, 0))
    mid_specs = [
        (4, 0.06, 212, 265, 98, False, 0.88, (1.00, 1.00, 1.00)),
        (3, 0.21, 202, 228, 138, False, 0.90, (1.00, 1.00, 1.00)),
        (4, 0.36, 220, 275, 96, True, 0.86, (1.00, 1.00, 1.00)),
        (0, 0.50, 214, 260, 104, False, 0.84, (1.00, 1.00, 1.00)),
        (3, 0.65, 200, 224, 138, True, 0.90, (1.00, 1.00, 1.00)),
        (4, 0.79, 216, 270, 98, False, 0.86, (1.00, 1.00, 1.00)),
        (3, 0.92, 208, 220, 132, False, 0.88, (1.00, 1.00, 1.00)),
    ]
    for idx, xn, by, sw, sh, fl, op, tint in mid_specs:
        sp = base_clouds[idx].resize((sw, sh), Image.Resampling.LANCZOS)
        mid_band = paste_wrapped(mid_band, sp, xn * w_full, by, flip_x=fl, opacity=op, tint=tint)

    mid_band = dilate_rgb_into_transparent(apply_strip_vertical_guards(mid_band), passes=6)

    atlas = Image.new("RGBA", (w_full, h_band * 2), (0, 0, 0, 0))
    atlas.paste(far_band, (0, 0))
    atlas.paste(mid_band, (0, h_band))

    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_hi = os.path.join(tmp_dir, "sky_clouds_pano_2048x512.png")
        atlas.save(tmp_hi)
        out_hi = os.path.join(out_dir, "sky-clouds-pano.webp")
        subprocess.run(
            ["cwebp", "-q", "90", "-alpha_q", "95", "-m", "6", tmp_hi, "-o", out_hi],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        atlas_lo = atlas.resize((1024, 256), Image.Resampling.LANCZOS)
        tmp_lo = os.path.join(tmp_dir, "sky_clouds_pano_1024x256.png")
        atlas_lo.save(tmp_lo)
        out_lo = os.path.join(out_dir, "sky-clouds-pano-lite.webp")
        subprocess.run(
            ["cwebp", "-q", "88", "-alpha_q", "94", "-m", "6", tmp_lo, "-o", out_lo],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    print(f"Built {out_hi}: 2048x512 ({os.path.getsize(out_hi) / 1024:.1f} KB)")
    print(f"Built {out_lo}: 1024x256 ({os.path.getsize(out_lo) / 1024:.1f} KB)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Iron Bastion 360-deg cloud panorama WebPs.")
    parser.add_argument(
        "--inputs-dir",
        default="assets-src/clouds",
        help="Directory containing 6 cumulus source photos (default: assets-src/clouds).",
    )
    parser.add_argument("--out-dir", default="assets/clouds", help="Output directory (default: assets/clouds).")
    args = parser.parse_args()
    build_panoramas(args.inputs_dir, args.out_dir)


if __name__ == "__main__":
    main()
