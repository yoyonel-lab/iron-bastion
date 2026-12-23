#!/usr/bin/env python3
"""Deterministic S3 Botanical Foliage Card Atlas Baker (1024^2 full + 512^2 -lite RGBA WebP).

Generates a 2x2 RGBA botanical card atlas for Sector 3 (Amazonia) using analytic leaf SDF
shading (folded midrib lighting, soft feathered pinnate veins, chlorophyll mottling, and RGB
color-bleed dilation under alpha=0 for fringe-free mipmaps):
  - T0 (top-left):     Single sculpted hero tropical broadleaf (Philodendron/Heliconia)
  - T1 (top-right):    Airy 7-leaf tropical stem spray (fanned alternating leaves)
  - T2 (bottom-left):  Fine-bladed airy riverbank reeds & marsh sedges (genuine base gaps)
  - T3 (bottom-right): Forked rainforest canopy branchlet (24 lush layered leaves)
"""

from __future__ import annotations

import math
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT_FULL = ROOT / "assets/textures/foliage_s3_atlas.webp"
OUT_LITE = ROOT / "assets/textures/foliage_s3_atlas-lite.webp"

HI = 2048
TILE = HI // 2


def _clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, v))


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _smoothstep(e0: float, e1: float, x: float) -> float:
    t = _clamp((x - e0) / max(1e-6, e1 - e0))
    return t * t * (3.0 - 2.0 * t)


def _render_leaf_sprite(
    width: int,
    height: int,
    c_base: tuple[int, int, int],
    c_mid: tuple[int, int, int],
    c_tip: tuple[int, int, int],
    bend: float = 0.08,
    vein_count: int = 8,
    seed: int = 1,
) -> Image.Image:
    """Renders one photographic-organic tropical leaf via analytic SDF + soft folded shading."""
    w = max(24, int(width))
    h = max(36, int(height))
    buf = bytearray(w * h * 4)
    inv_w = 2.0 / max(1, w - 1)
    inv_h = 1.0 / max(1, h - 1)
    ph = seed * 1.73
    vein_rgb = (
        min(255, int(c_tip[0] * 1.18 + 26)),
        min(255, int(c_tip[1] * 1.16 + 24)),
        min(255, int(c_tip[2] * 1.08 + 10)),
    )

    for py in range(h):
        v = 1.0 - py * inv_h
        if v <= 0.002 or v >= 0.998:
            continue
        half_w = math.sin(math.pow(v, 0.66) * math.pi) * (0.94 - 0.06 * v * v)
        half_w *= 1.0 + 0.018 * math.sin(v * 15.0 + ph)
        if half_w <= 0.002:
            continue
        cx = bend * (v * v - 0.35 * v)
        if v < 0.52:
            t_col = v / 0.52
            br = _lerp(c_base[0], c_mid[0], t_col)
            bg = _lerp(c_base[1], c_mid[1], t_col)
            bb = _lerp(c_base[2], c_mid[2], t_col)
        else:
            t_col = (v - 0.52) / 0.48
            br = _lerp(c_mid[0], c_tip[0], t_col)
            bg = _lerp(c_mid[1], c_tip[1], t_col)
            bb = _lerp(c_mid[2], c_tip[2], t_col)

        row_off = py * w * 4
        for px in range(w):
            u = (px * inv_w - 1.0) - cx
            au = abs(u)
            edge_dist = half_w - au
            if edge_dist <= -0.025:
                continue
            alpha = _clamp((edge_dist + 0.025) * 28.0)
            if alpha <= 0.004:
                continue
            un = u / max(0.05, half_w)

            fold = 0.87 + 0.23 * _smoothstep(-0.22, 0.28, un)
            cup = 0.84 + 0.16 * (1.0 - un * un * 0.65)
            mottle = (
                0.93
                + 0.05 * math.sin(un * 6.5 + v * 11.0 + ph) * math.cos(v * 9.5 - un * 5.0 + ph * 0.6)
                + 0.03 * math.sin(un * 15.0 - v * 21.0 + ph * 1.3)
            )

            midrib_w = 0.032 * (1.0 - 0.62 * v) + 0.008
            midrib = math.exp(-((au / midrib_w) ** 2)) * (0.32 * (1.0 - 0.25 * v))
            vp = (v - 0.11 * math.pow(abs(un), 1.35)) * vein_count
            vf = vp - math.floor(vp)
            vd = min(vf, 1.0 - vf)
            vein = math.exp(-((vd / 0.11) ** 2)) * 0.13 * (1.0 - abs(un) * 0.55) * _smoothstep(0.05, 0.22, v)
            vein_mix = _clamp(midrib + vein, 0.0, 0.36)

            shade = fold * cup * mottle
            r = _lerp(br * shade, vein_rgb[0], vein_mix)
            g = _lerp(bg * shade, vein_rgb[1], vein_mix)
            b = _lerp(bb * shade, vein_rgb[2], vein_mix)

            idx = row_off + px * 4
            buf[idx] = int(_clamp(r, 0, 255))
            buf[idx + 1] = int(_clamp(g, 0, 255))
            buf[idx + 2] = int(_clamp(b, 0, 255))
            buf[idx + 3] = int(_clamp(alpha * 255.0, 0, 255))

    return Image.frombytes("RGBA", (w, h), bytes(buf))


def _paste_leaf(
    canvas: Image.Image,
    bx: float,
    by: float,
    length: float,
    width: float,
    angle_deg: float,
    cols: tuple[tuple[int, int, int], tuple[int, int, int], tuple[int, int, int]],
    bend: float = 0.08,
    veins: int = 8,
    seed: int = 1,
) -> None:
    """Pastes a rotated leaf sprite anchored at its base `(bx, by)`."""
    sprite = _render_leaf_sprite(int(width), int(length), cols[0], cols[1], cols[2], bend, veins, seed)
    pad = int(max(width, length) * 1.35) + 16
    holder = Image.new("RGBA", (pad * 2, pad * 2), (0, 0, 0, 0))
    holder.paste(sprite, (pad - sprite.width // 2, pad - sprite.height + 6))
    rot = holder.rotate(-angle_deg, resample=Image.Resampling.BICUBIC, expand=False)
    ox = round(bx - pad)
    oy = round(by - pad)
    canvas.alpha_composite(rot, (ox, oy))


def _draw_quad_curve(
    draw: ImageDraw.ImageDraw,
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    w0: float,
    w1: float,
    color: tuple[int, int, int, int],
    steps: int = 24,
) -> None:
    prev = p0
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1.0 - t
        pt = (
            mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
            mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
        )
        draw.line([prev, pt], fill=color, width=max(1, round(_lerp(w0, w1, t))))
        prev = pt


def _build_tile_t0_hero_leaf() -> Image.Image:
    """T0 (0,0): Single lush sculpted tropical broadleaf (Philodendron/Heliconia)."""
    tile = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(tile)
    _draw_quad_curve(draw, (512, 1014), (508, 945), (512, 850), 22, 14, (34, 48, 18, 255), 14)
    _paste_leaf(
        tile,
        bx=512,
        by=912,
        length=865,
        width=680,
        angle_deg=0.0,
        cols=((24, 54, 15), (52, 98, 26), (104, 148, 42)),
        bend=0.05,
        veins=10,
        seed=11,
    )
    return tile


def _build_tile_t1_stem_spray() -> Image.Image:
    """T1 (1,0): Natural 7-leaf tropical stem spray fanned across tile."""
    tile = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(tile)
    _draw_quad_curve(draw, (512, 1012), (496, 630), (518, 215), 15, 7, (36, 44, 18, 255), 24)
    leaves = [
        (505, 868, 355, 228, -56, ((18, 42, 11), (36, 74, 19), (66, 110, 28)), -0.09, 21),
        (515, 822, 360, 232, 54, ((20, 46, 12), (40, 80, 21), (72, 116, 30)), 0.09, 22),
        (500, 678, 385, 245, -48, ((24, 54, 14), (48, 94, 24), (86, 134, 36)), -0.07, 23),
        (514, 632, 380, 242, 46, ((26, 58, 15), (54, 102, 26), (94, 142, 39)), 0.07, 24),
        (504, 478, 345, 222, -36, ((32, 68, 18), (66, 116, 31), (112, 158, 46)), -0.06, 25),
        (516, 440, 338, 218, 35, ((36, 74, 20), (72, 124, 34), (120, 166, 50)), 0.06, 26),
        (516, 312, 310, 198, 2, ((42, 84, 22), (84, 138, 39), (138, 182, 58)), 0.03, 27),
    ]
    for x, y, ln, wd, ang, cols, bnd, sd in leaves:
        rad = math.radians(ang)
        px = x + math.sin(rad) * 32
        py = y - math.cos(rad) * 32
        draw.line([(x, y), (px, py)], fill=(38, 48, 19, 255), width=8)
        _paste_leaf(tile, px, py, ln, wd, ang, cols, bnd, 7, sd)
    return tile


def _build_tile_t2_reeds() -> Image.Image:
    """T2 (0,1): Airy tapered riverbank reeds & marsh sedges with open gaps to base."""
    tile = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
    rng = random.Random(313)  # noqa: S311
    draw = ImageDraw.Draw(tile)
    groups = [135, 315, 512, 705, 885]

    def _blade_pt(t: float, bx0: float, by0: float, blean: float, bh: float) -> tuple[float, float]:
        mt = 1.0 - t
        cx = bx0 + blean * 0.36
        cy = by0 - bh * 0.54
        return (
            mt * mt * bx0 + 2 * mt * t * cx + t * t * (bx0 + blean),
            mt * mt * by0 + 2 * mt * t * cy + t * t * (by0 - bh),
        )

    for pass_idx in range(2):
        for gx in groups:
            blade_count = 9 if pass_idx == 0 else 8
            for _ in range(blade_count):
                x0 = gx + rng.uniform(-72, 72)
                y0 = 1022.0
                h = rng.uniform(470, 910)
                lean = ((x0 - gx) / 60.0) * 105.0 + rng.uniform(-145, 145)
                bw = rng.uniform(16, 28) if pass_idx == 0 else rng.uniform(12, 22)
                c0 = (16, 36, 10) if pass_idx == 0 else (24, 52, 14)
                c1 = (54, 92, 24) if pass_idx == 0 else (98, 142, 42)
                c2 = (96, 134, 40) if pass_idx == 0 else (142, 178, 64)
                segs = 14
                for s in range(segs):
                    t0 = s / segs
                    t1 = (s + 1) / segs
                    tm = 0.5 * (t0 + t1)
                    pa = _blade_pt(t0, x0, y0, lean, h)
                    pb = _blade_pt(t1, x0, y0, lean, h)
                    wa = bw * (1.0 - t0 * 0.92) * 0.5
                    wb = bw * (1.0 - t1 * 0.92) * 0.5
                    if tm < 0.55:
                        u = tm / 0.55
                        col = (
                            int(_lerp(c0[0], c1[0], u)),
                            int(_lerp(c0[1], c1[1], u)),
                            int(_lerp(c0[2], c1[2], u)),
                            255,
                        )
                    else:
                        u = (tm - 0.55) / 0.45
                        col = (
                            int(_lerp(c1[0], c2[0], u)),
                            int(_lerp(c1[1], c2[1], u)),
                            int(_lerp(c1[2], c2[2], u)),
                            255,
                        )
                    poly = [
                        (pa[0] - wa, pa[1]),
                        (pa[0] + wa, pa[1]),
                        (pb[0] + wb, pb[1]),
                        (pb[0] - wb, pb[1]),
                    ]
                    draw.polygon(poly, fill=col)
    return tile


def _build_tile_t3_canopy_branch() -> Image.Image:
    """T3 (1,1): Forked rainforest canopy branchlet with 24 lush layered leaves."""
    tile = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
    rng = random.Random(414)  # noqa: S311
    draw = ImageDraw.Draw(tile)
    twigs = [
        ((512, 990), (470, 625), (235, 225)),
        ((512, 990), (520, 560), (515, 105)),
        ((512, 990), (565, 620), (795, 240)),
        ((485, 690), (295, 565), (125, 445)),
        ((540, 665), (730, 540), (900, 425)),
    ]
    for p0, p1, p2 in twigs:
        _draw_quad_curve(draw, p0, p1, p2, 14, 5, (38, 34, 20, 255), 22)

    nodes = [
        (335, 545, 245, 152, -62, 0),
        (690, 535, 248, 154, 60, 0),
        (415, 455, 255, 158, -45, 0),
        (615, 450, 252, 156, 44, 0),
        (512, 530, 245, 150, -12, 0),
        (512, 400, 248, 152, 14, 0),
        (265, 575, 235, 146, -74, 0),
        (760, 565, 235, 146, 72, 0),
        (228, 475, 235, 145, -72, 1),
        (795, 465, 235, 145, 70, 1),
        (308, 352, 248, 152, -50, 1),
        (720, 348, 245, 150, 48, 1),
        (432, 315, 242, 148, -26, 1),
        (595, 312, 242, 148, 26, 1),
        (395, 645, 240, 148, -56, 1),
        (632, 635, 240, 148, 54, 1),
        (275, 278, 228, 140, -38, 2),
        (750, 282, 228, 140, 38, 2),
        (462, 235, 225, 138, -16, 2),
        (565, 235, 225, 138, 16, 2),
        (515, 185, 215, 134, 2, 2),
        (185, 440, 215, 132, -78, 2),
        (840, 432, 215, 132, 76, 2),
        (512, 348, 228, 140, -4, 2),
    ]
    pal = (
        ((15, 34, 9), (28, 60, 16), (44, 86, 23)),
        ((22, 50, 13), (46, 88, 24), (78, 124, 34)),
        ((34, 72, 19), (70, 120, 32), (118, 166, 48)),
    )
    for idx, (x, y, ln, wd, ang, tier) in enumerate(nodes):
        _paste_leaf(
            tile,
            bx=x + rng.uniform(-12, 12),
            by=y + rng.uniform(-12, 12),
            length=ln,
            width=wd,
            angle_deg=ang + rng.uniform(-7, 7),
            cols=pal[tier],
            bend=rng.uniform(-0.09, 0.09),
            veins=6,
            seed=100 + idx,
        )
    return tile


def _apply_rgb_bleed(img: Image.Image, passes: int = 8) -> Image.Image:
    """Dilates opaque leaf RGB colors into alpha=0 neighbors for halo-free mipmap filtering."""
    r, g, b, a = img.split()
    bg = Image.new("RGB", img.size, (26, 56, 16))
    rgb = Image.merge("RGB", (r, g, b))
    mask = a.point(lambda v: 255 if v >= 24 else 0)
    bleed = bg.copy()
    bleed.paste(rgb, mask=mask)
    for _ in range(passes):
        expanded = bleed.filter(ImageFilter.MaxFilter(3))
        bleed = Image.composite(rgb, expanded, mask)
    br, bg_ch, bb = bleed.split()
    return Image.merge("RGBA", (br, bg_ch, bb, a))


def _tile_coverage(img: Image.Image) -> list[float]:
    w, h = img.size
    hw, hh = w // 2, h // 2
    alpha = img.getchannel("A")
    cov = []
    for qy in range(2):
        for qx in range(2):
            crop = alpha.crop((qx * hw, qy * hh, (qx + 1) * hw, (qy + 1) * hh))
            hist = crop.histogram()
            opaque = sum(hist[112:])
            cov.append(round((opaque / (hw * hh)) * 100.0, 1))
    return cov


def main() -> None:
    """Assemble and export the S3 botanical foliage atlas in full (1024^2) and lite (512^2) WebP.

    Renders the four procedural leaf tiles (T0..T3) onto a 2048^2 RGBA master canvas,
    downscales with Lanczos, applies RGB color-bleed dilation under transparent pixels
    (more passes on full than lite) to prevent dark/white mipmap fringes, writes
    `foliage_s3_atlas.webp` and `foliage_s3_atlas-lite.webp`, and prints per-tile
    opaque coverage (`alpha >= 112`).
    """
    hi = Image.new("RGBA", (HI, HI), (0, 0, 0, 0))
    hi.paste(_build_tile_t0_hero_leaf(), (0, 0))
    hi.paste(_build_tile_t1_stem_spray(), (TILE, 0))
    hi.paste(_build_tile_t2_reeds(), (0, TILE))
    hi.paste(_build_tile_t3_canopy_branch(), (TILE, TILE))

    full = _apply_rgb_bleed(hi.resize((1024, 1024), Image.Resampling.LANCZOS), passes=6)
    lite = _apply_rgb_bleed(hi.resize((512, 512), Image.Resampling.LANCZOS), passes=4)

    OUT_FULL.parent.mkdir(parents=True, exist_ok=True)
    full.save(OUT_FULL, format="WEBP", quality=90, method=6)
    lite.save(OUT_LITE, format="WEBP", quality=88, method=6)

    cov = _tile_coverage(full)
    print(
        f"Baked {OUT_FULL.name} ({OUT_FULL.stat().st_size / 1024:.1f} KB, 1024^2) & "
        f"{OUT_LITE.name} ({OUT_LITE.stat().st_size / 1024:.1f} KB, 512^2) | "
        f"coverage T0={cov[0]}% T1={cov[1]}% T2={cov[2]}% T3={cov[3]}%"
    )


if __name__ == "__main__":
    main()
