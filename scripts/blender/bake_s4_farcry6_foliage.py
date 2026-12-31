"""Fast deterministic 1024x1024 botanical foliage atlas generator for Sector 04 (Lot 4).

Outputs two crisp WebPs into `assets/studio/textures/`:
  - `s4_foliage_albedo.webp` (RGBA, sRGB, 16 px per-quadrant alpha-bleed dilation, `cwebp -exact`)
  - `s4_foliage_normal.webp` (RGB: tangent normal X,Y in R,G; SSS translucency mask in B)

Quadrant layout (`flipY = false` in Three.js; textures appear upright in image viewers):
  - Quad (0,0) top-left:     Coconut Palm Pinnate Frond (stem base bottom-center, tip top-center)
  - Quad (1,0) top-right:    Tropical Coastal Fern / Vacoa Frond Cluster
  - Quad (0,1) bottom-left:  Lush Tropical Broadleaf Canopy & Coastal Bush Cluster
  - Quad (1,1) bottom-right: Fine Feathery Coastal Dune Grass Fan

Usage:
  python3 scripts/blender/bake_s4_farcry6_foliage.py
"""

from __future__ import annotations

import math
import os
import random
import shutil
import subprocess
import time
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

TILE_SS = 1024  # 2x supersample per 512x512 quadrant for razor-sharp slender leaflets
TILE_SZ = 512
ATLAS_SZ = 1024
DILATE_PX = 16


def _clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else min(v, hi)


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _lerp_rgb(c0: tuple[int, int, int], c1: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = _clamp(t)
    return (
        round(_lerp(c0[0], c1[0], t)),
        round(_lerp(c0[1], c1[1], t)),
        round(_lerp(c0[2], c1[2], t)),
    )


def _normal_rgb(nx: float, ny: float, sss: float) -> tuple[int, int, int, int]:
    nz = math.sqrt(max(0.05, 1.0 - min(0.95, nx * nx + ny * ny)))
    inv = 1.0 / math.sqrt(nx * nx + ny * ny + nz * nz)
    r = round(_clamp((nx * inv) * 0.5 + 0.5) * 255)
    g = round(_clamp((ny * inv) * 0.5 + 0.5) * 255)
    b = round(_clamp(sss) * 255)
    return (r, g, b, 255)


def _poly_quad(
    draw_a: ImageDraw.ImageDraw,
    draw_n: ImageDraw.ImageDraw,
    pts: list[tuple[float, float]],
    rgb: tuple[int, int, int],
    nrgba: tuple[int, int, int, int],
    alpha: int = 255,
) -> None:
    draw_a.polygon(pts, fill=(rgb[0], rgb[1], rgb[2], alpha))
    draw_n.polygon(pts, fill=nrgba)


def _leaflet_poly(
    bx: float,
    by: float,
    angle: float,
    length: float,
    max_w: float,
    droop: float,
    segs: int = 7,
) -> tuple[list[tuple[float, float]], list[tuple[float, float]]]:
    dx = math.cos(angle)
    dy = math.sin(angle)
    px = -dy
    py = dx
    left: list[tuple[float, float]] = []
    right: list[tuple[float, float]] = []
    spine: list[tuple[float, float]] = []
    for i in range(segs + 1):
        t = i / segs
        # Natural lance-shaped coconut leaflet envelope: narrow base, full mid-blade, sharp tip
        w = max_w * math.sin(math.pow(t, 0.72) * math.pi)
        curve = droop * t * t * length
        cx = bx + dx * length * t
        cy = by + dy * length * t + curve
        spine.append((cx, cy))
        left.append((cx + px * w, cy + py * w))
        right.append((cx - px * w, cy - py * w))
    return left + list(reversed(right)), spine


def bake_palm_frond() -> tuple[Image.Image, Image.Image]:
    """Quad (0,0): Coconut palm pinnate frond (30 pairs of slender arching leaflets)."""
    rng = random.Random(101)  # noqa: S311
    s = TILE_SS
    alb = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    nrm = Image.new("RGBA", (s, s), (128, 128, 160, 255))
    da = ImageDraw.Draw(alb)
    dn = ImageDraw.Draw(nrm)

    def rachis_pt(t: float) -> tuple[float, float]:
        # Stem base near bottom-center (0.5, 0.985), arching tip near top-center (0.5, 0.025)
        x = s * (0.5 + 0.022 * math.sin(t * math.pi * 1.05))
        y = s * _lerp(0.985, 0.025, t)
        return x, y

    pairs = 30
    for i in range(pairs):
        t = _lerp(0.065, 0.955, i / (pairs - 1))
        rx, ry = rachis_pt(t)
        # Organic plume width envelope: shorter at base & tip, broad lush mid-frond
        env = math.sin(math.pow(t, 0.78) * math.pi)
        env = 0.24 + 0.76 * env
        for side in (-1, 1):
            jitter_len = rng.uniform(0.90, 1.08)
            jitter_ang = rng.uniform(-0.045, 0.045)
            # Slight occasional split/gap near lower half
            gap_shift = rng.uniform(-3.0, 3.0)
            length = s * 0.43 * env * jitter_len
            max_w = s * _lerp(0.0145, 0.0082, t) * rng.uniform(0.88, 1.12)
            # Angle sweeps outward and subtly forward toward frond tip
            base_elev = _lerp(-0.42, -1.06, math.pow(t, 0.92)) + jitter_ang
            ang = base_elev if side > 0 else (math.pi - base_elev)
            droop = _lerp(0.24, 0.05, t)
            poly, spine = _leaflet_poly(
                rx + side * s * 0.004,
                ry + gap_shift,
                ang,
                length,
                max_w,
                droop,
                segs=7,
            )
            # Rich olive-emerald base -> sunlit warm lime tip; occasional golden-dry lower leaflet
            dry_chance = (1.0 - t) * 0.14
            is_dry = rng.random() < dry_chance
            if is_dry:
                c_base = (82, 92, 34)
                c_tip = (146, 138, 52)
            else:
                v_shift = rng.randint(-10, 12)
                c_base = (
                    int(_clamp(38 + v_shift, 18, 85)),
                    int(_clamp(84 + v_shift, 48, 132)),
                    int(_clamp(22 + v_shift // 2, 10, 48)),
                )
                c_tip = (
                    int(_clamp(102 + v_shift, 68, 152)),
                    int(_clamp(146 + v_shift, 106, 188)),
                    int(_clamp(38 + v_shift // 2, 18, 66)),
                )
            mid_col = _lerp_rgb(c_base, c_tip, rng.uniform(0.35, 0.72))
            # Curved V-fold normal across rachis + per-leaflet pillow gradient + high SSS
            nx = side * _lerp(0.42, 0.22, t) + rng.uniform(-0.06, 0.06)
            ny = -0.20 + t * 0.18 + rng.uniform(-0.05, 0.05)
            sss = _lerp(0.68, 0.94, env * 0.65 + rng.uniform(0.0, 0.35))
            _poly_quad(da, dn, poly, mid_col, _normal_rgb(nx, ny, sss))

            # Sunlit tip shading overlay on outer 45% of leaflet
            tip_pts = poly[3:12]
            if len(tip_pts) >= 3:
                tip_col = _lerp_rgb(mid_col, c_tip, 0.78)
                tip_n = _normal_rgb(nx * 0.85, ny - 0.10, min(0.96, sss + 0.08))
                _poly_quad(da, dn, tip_pts, tip_col, tip_n)

            # Subtle brighter central vein down each leaflet
            vein_col = _lerp_rgb(mid_col, (162, 186, 76), 0.44)
            da.line(
                spine[:6], fill=(vein_col[0], vein_col[1], vein_col[2], 255), width=max(1, int(max_w * 0.24))
            )

    # Central tapered yellow-green rachis spine (drawn on top with lower SSS = 0.25)
    spine_steps = 28
    left_r: list[tuple[float, float]] = []
    right_r: list[tuple[float, float]] = []
    for i in range(spine_steps + 1):
        t = i / spine_steps
        rx, ry = rachis_pt(t)
        rw = s * _lerp(0.0155, 0.0022, math.pow(t, 0.72))
        left_r.append((rx - rw, ry))
        right_r.append((rx + rw, ry))
    rachis_poly = left_r + list(reversed(right_r))
    _poly_quad(da, dn, rachis_poly, (92, 114, 38), _normal_rgb(0.0, -0.18, 0.25))
    # Bright sunlit center ridge highlight on rachis
    da.line(
        [rachis_pt(i / 24) for i in range(25)],
        fill=(138, 158, 62, 255),
        width=5,
    )

    return alb.resize((TILE_SZ, TILE_SZ), Image.Resampling.LANCZOS), nrm.resize(
        (TILE_SZ, TILE_SZ), Image.Resampling.LANCZOS
    )


def bake_fern_cluster() -> tuple[Image.Image, Image.Image]:
    """Quad (1,0): Lush tropical coastal sword-fern / vacoa frond cluster (9 overlapping fronds)."""
    rng = random.Random(202)  # noqa: S311
    s = TILE_SS
    alb = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    nrm = Image.new("RGBA", (s, s), (128, 128, 175, 255))
    da = ImageDraw.Draw(alb)
    dn = ImageDraw.Draw(nrm)

    fronds = [
        # (base_dx, base_angle_rad, len_frac, width_frac, bend, depth_layer)
        (-0.08, -2.50, 0.72, 0.115, 0.22, 0.0),
        (0.08, -0.64, 0.73, 0.115, -0.22, 0.0),
        (-0.05, -2.20, 0.84, 0.125, 0.16, 0.25),
        (0.05, -0.94, 0.84, 0.125, -0.16, 0.25),
        (-0.03, -1.92, 0.90, 0.130, 0.10, 0.50),
        (0.03, -1.22, 0.90, 0.130, -0.10, 0.50),
        (-0.01, -1.68, 0.93, 0.125, 0.04, 0.75),
        (0.01, -1.46, 0.91, 0.120, -0.04, 0.75),
        (0.00, -1.57, 0.74, 0.130, 0.02, 1.0),
    ]
    for bdx, ang0, len_f, w_f, bend, layer in fronds:
        bx = s * (0.5 + bdx)
        by = s * 0.975
        flen = s * len_f
        pairs = 18
        pts_stem: list[tuple[float, float]] = []
        for i in range(pairs):
            t = _lerp(0.09, 0.96, i / (pairs - 1))
            ang = ang0 + bend * t * t
            sx = bx + math.cos(ang) * flen * t
            sy = by + math.sin(ang) * flen * t
            pts_stem.append((sx, sy))
            env = math.sin(math.pow(t, 0.70) * math.pi)
            plen = s * w_f * (0.28 + 0.78 * env) * rng.uniform(0.90, 1.08)
            pw = s * 0.019 * (0.52 + 0.48 * env)
            shade = _clamp(0.28 + 0.52 * t + 0.22 * layer + rng.uniform(-0.06, 0.08))
            col = _lerp_rgb((22, 54, 16), (112, 158, 42), shade)
            for side in (-1, 1):
                pang = ang + side * (1.28 - 0.34 * t) + rng.uniform(-0.06, 0.06)
                poly, spine = _leaflet_poly(sx, sy, pang, plen, pw, 0.08 * side, segs=4)
                nx = math.cos(pang) * 0.35 + bdx * 1.4
                ny = math.sin(pang) * 0.28 - 0.12
                sss = _lerp(0.45, 0.92, shade)
                _poly_quad(da, dn, poly, col, _normal_rgb(nx, ny, sss))
                vcol = _lerp_rgb(col, (148, 178, 68), 0.38)
                da.line(spine[:4], fill=(vcol[0], vcol[1], vcol[2], 255), width=2)
        if len(pts_stem) >= 2:
            scol = _lerp_rgb((34, 52, 18), (82, 108, 34), 0.45 * layer)
            da.line([(bx, by), *pts_stem], fill=(scol[0], scol[1], scol[2], 255), width=5)
            dn.line([(bx, by), *pts_stem], fill=_normal_rgb(0.0, -0.15, 0.28), width=5)

    return alb.resize((TILE_SZ, TILE_SZ), Image.Resampling.LANCZOS), nrm.resize(
        (TILE_SZ, TILE_SZ), Image.Resampling.LANCZOS
    )


def _draw_broad_leaf(
    da: ImageDraw.ImageDraw,
    dn: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    ang: float,
    length: float,
    width: float,
    rgb: tuple[int, int, int],
    nrgba: tuple[int, int, int, int],
) -> None:
    dx = math.cos(ang)
    dy = math.sin(ang)
    px = -dy
    py = dx
    segs = 6
    left: list[tuple[float, float]] = []
    right: list[tuple[float, float]] = []
    spine: list[tuple[float, float]] = []
    for i in range(segs + 1):
        t = i / segs
        # Tropical broadleaf with rounded belly & pointed drip tip
        w = width * math.sin(math.pow(t, 0.62) * math.pi) * (1.0 - 0.18 * t * t)
        lx = cx + dx * length * t
        ly = cy + dy * length * t
        spine.append((lx, ly))
        left.append((lx + px * w, ly + py * w))
        right.append((lx - px * w, ly - py * w))
    poly = left + list(reversed(right))
    _poly_quad(da, dn, poly, rgb, nrgba)
    vcol = _lerp_rgb(rgb, (164, 192, 82), 0.36)
    da.line(spine[:6], fill=(vcol[0], vcol[1], vcol[2], 255), width=max(1, int(width * 0.11)))


def bake_broadleaf_cluster() -> tuple[Image.Image, Image.Image]:
    """Quad (0,1): Lush organic tropical broadleaf canopy & coastal bush cluster (58 leaves)."""
    rng = random.Random(303)  # noqa: S311
    s = TILE_SS
    alb = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    nrm = Image.new("RGBA", (s, s), (128, 128, 155, 255))
    da = ImageDraw.Draw(alb)
    dn = ImageDraw.Draw(nrm)

    cx0 = s * 0.50
    cy0 = s * 0.55

    # Thin interior woody twigs radiating organically
    for _ in range(7):
        ang = rng.uniform(-2.75, -0.35)
        r = s * rng.uniform(0.24, 0.38)
        da.line(
            [(cx0, s * 0.78), (cx0 + math.cos(ang) * r, cy0 + math.sin(ang) * r * 0.85)],
            fill=(54, 42, 26, 255),
            width=7,
        )

    # 3 organic depth layers -> full irregular leaf silhouette (NOT a square or circle!)
    layers = [
        (22, (0.14, 0.32), (18, 48, 14), (36, 78, 22), 0.42),
        (20, (0.10, 0.35), (34, 84, 22), (68, 124, 30), 0.62),
        (16, (0.04, 0.30), (62, 118, 28), (114, 162, 44), 0.84),
    ]
    for count, (rmin, rmax), c_lo, c_hi, sss_base in layers:
        for i in range(count):
            # Asymmetric multi-lobed organic silhouette
            a = (i / count) * math.tau + rng.uniform(-0.22, 0.22)
            lobe = 0.86 + 0.19 * math.sin(a * 3.0 + 0.7) + 0.10 * math.cos(a * 5.0 - 0.4)
            rad = s * rng.uniform(rmin, rmax) * lobe
            ox = cx0 + math.cos(a) * rad
            oy = cy0 + math.sin(a) * rad * 0.90
            # Slightly taller upper crown, wider lower skirts
            if oy < s * 0.20:
                oy = s * 0.20 + rng.uniform(0.0, s * 0.04)
            if oy > s * 0.83:
                oy = s * 0.83 - rng.uniform(0.0, s * 0.04)
            leaf_ang = a + rng.uniform(-0.48, 0.48)
            leaf_len = s * rng.uniform(0.115, 0.175)
            leaf_w = leaf_len * rng.uniform(0.30, 0.44)
            shade = _clamp(rng.uniform(0.1, 0.95) + (0.25 if oy < cy0 else -0.10))
            col = _lerp_rgb(c_lo, c_hi, shade)
            nx = _clamp((ox - cx0) / (s * 0.45), -0.75, 0.75) * 0.62
            ny = _clamp((oy - cy0) / (s * 0.45), -0.75, 0.75) * 0.55 - 0.15
            sss = _clamp(sss_base + rng.uniform(-0.10, 0.10), 0.38, 0.88)
            _draw_broad_leaf(da, dn, ox, oy, leaf_ang, leaf_len, leaf_w, col, _normal_rgb(nx, ny, sss))

    return alb.resize((TILE_SZ, TILE_SZ), Image.Resampling.LANCZOS), nrm.resize(
        (TILE_SZ, TILE_SZ), Image.Resampling.LANCZOS
    )


def bake_dune_grass() -> tuple[Image.Image, Image.Image]:
    """Quad (1,1): Fine feathery coastal dune grass fan (44 slender arching blades)."""
    rng = random.Random(404)  # noqa: S311
    s = TILE_SS
    alb = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    nrm = Image.new("RGBA", (s, s), (128, 128, 185, 255))
    da = ImageDraw.Draw(alb)
    dn = ImageDraw.Draw(nrm)

    blades = 44
    for i in range(blades):
        u = i / (blades - 1)
        bx = s * (_lerp(0.20, 0.80, u) + rng.uniform(-0.02, 0.02))
        by = s * 0.992
        # Fan outward gracefully from central upright blades to sweeping side blades
        spread = (u - 0.5) * 2.0  # -1..1
        height = s * rng.uniform(0.46, 0.90) * (1.0 - 0.24 * abs(spread))
        lean = spread * s * rng.uniform(0.16, 0.36) + rng.uniform(-0.05, 0.05) * s
        base_w = s * rng.uniform(0.0055, 0.0110)
        is_dry = rng.random() < 0.32
        c_root = (42, 48, 22) if not is_dry else (66, 56, 26)
        c_mid = (84, 118, 38) if not is_dry else (136, 124, 52)
        c_tip = (138, 162, 62) if not is_dry else (194, 174, 88)

        segs = 9
        left: list[tuple[float, float]] = []
        right: list[tuple[float, float]] = []
        mid_pts: list[tuple[float, float]] = []
        for k in range(segs + 1):
            t = k / segs
            cx = bx + lean * (t * t)
            cy = by - height * (t - 0.14 * abs(spread) * t * t * t)
            # Slender grass blade tapering smoothly to a fine needle tip
            w = base_w * math.pow(1.0 - t, 0.88)
            mid_pts.append((cx, cy))
            left.append((cx - w, cy))
            right.append((cx + w, cy))

        # Lower half (darker root -> olive mid)
        lo_poly = left[:5] + list(reversed(right[:5]))
        # Upper half (bright sunlit sage/golden tip)
        hi_poly = left[4:] + list(reversed(right[4:]))
        nx = spread * 0.45 + rng.uniform(-0.08, 0.08)
        ny = -0.25 + rng.uniform(-0.08, 0.08)
        _poly_quad(da, dn, lo_poly, _lerp_rgb(c_root, c_mid, 0.65), _normal_rgb(nx, ny, 0.68))
        _poly_quad(da, dn, hi_poly, _lerp_rgb(c_mid, c_tip, 0.72), _normal_rgb(nx * 0.8, ny - 0.12, 0.94))

        # Delicate coastal grass seed plume on ~20% of tall blades
        if height > s * 0.74 and rng.random() < 0.25:
            tx, ty = mid_pts[-2]
            for p in range(4):
                px = tx + rng.uniform(-8, 8)
                py = ty - p * 8 + rng.uniform(-3, 3)
                da.ellipse((px - 3, py - 5, px + 3, py + 5), fill=(196, 182, 114, 240))
                dn.ellipse((px - 3, py - 5, px + 3, py + 5), fill=_normal_rgb(nx, -0.3, 0.92))

    return alb.resize((TILE_SZ, TILE_SZ), Image.Resampling.LANCZOS), nrm.resize(
        (TILE_SZ, TILE_SZ), Image.Resampling.LANCZOS
    )


def dilate_alpha_bleed(tile: Image.Image, iterations: int = DILATE_PX) -> Image.Image:
    """Fast C-speed Pillow per-quadrant RGB color dilation into alpha == 0 pixels.

    Preserves the exact original alpha channel while flooding nearest valid foliage RGB
    outward by `iterations` px so WebGL hardware mipmaps never produce dark/white halos.
    """
    r, g, b, a = tile.split()
    curr_rgb = Image.merge("RGB", (r, g, b))
    # Consider any pixel with alpha >= 16 a valid source color
    curr_mask = a.point(lambda v: 255 if v >= 16 else 0)
    dirs_a = ((1, 0), (-1, 0), (0, 1), (0, -1))
    dirs_b = ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1))
    for i in range(iterations):
        dirs = dirs_a if i % 2 == 0 else dirs_b
        for dx, dy in dirs:
            sh_rgb = ImageChops.offset(curr_rgb, dx, dy)
            sh_mask = ImageChops.offset(curr_mask, dx, dy)
            fill = ImageChops.subtract(sh_mask, curr_mask)
            curr_rgb = Image.composite(sh_rgb, curr_rgb, fill)
            curr_mask = ImageChops.lighter(curr_mask, sh_mask)
    rr, gg, bb = curr_rgb.split()
    return Image.merge("RGBA", (rr, gg, bb, a))


def _encode_webp(png_path: Path, webp_path: Path, quality: int, exact: bool) -> int:
    cwebp = shutil.which("cwebp")
    if cwebp:
        cmd = [cwebp, "-quiet", "-m", "6", "-q", str(quality)]
        if exact:
            cmd.append("-exact")
        cmd.extend([str(png_path), "-o", str(webp_path)])
        subprocess.run(cmd, check=True)
    else:
        img = Image.open(png_path)
        img.save(webp_path, format="WEBP", quality=quality, method=6)
    return webp_path.stat().st_size


def main() -> None:
    """Bake and export the Sector 04 foliage albedo and normal atlases."""
    t0 = time.perf_counter()
    root = Path(__file__).resolve().parents[2]
    out_dir = root / "assets" / "studio" / "textures"
    out_dir.mkdir(parents=True, exist_ok=True)

    quads = [
        ((0, 0), bake_palm_frond()),
        ((TILE_SZ, 0), bake_fern_cluster()),
        ((0, TILE_SZ), bake_broadleaf_cluster()),
        ((TILE_SZ, TILE_SZ), bake_dune_grass()),
    ]

    albedo_atlas = Image.new("RGBA", (ATLAS_SZ, ATLAS_SZ), (0, 0, 0, 0))
    normal_atlas = Image.new("RGB", (ATLAS_SZ, ATLAS_SZ), (128, 128, 165))

    for (ox, oy), (q_alb, q_nrm) in quads:
        # Per-quadrant alpha bleed prevents cross-quadrant color contamination
        q_alb_bled = dilate_alpha_bleed(q_alb, DILATE_PX)
        albedo_atlas.paste(q_alb_bled, (ox, oy))
        normal_atlas.paste(q_nrm.convert("RGB"), (ox, oy))

    tmp_alb = out_dir / "_tmp_s4_foliage_albedo.png"
    tmp_nrm = out_dir / "_tmp_s4_foliage_normal.png"
    out_alb = out_dir / "s4_foliage_albedo.webp"
    out_nrm = out_dir / "s4_foliage_normal.webp"

    albedo_atlas.save(tmp_alb, format="PNG")
    normal_atlas.save(tmp_nrm, format="PNG")
    try:
        alb_bytes = _encode_webp(tmp_alb, out_alb, quality=88, exact=True)
        nrm_bytes = _encode_webp(tmp_nrm, out_nrm, quality=88, exact=False)
    finally:
        for p in (tmp_alb, tmp_nrm):
            if p.exists():
                os.remove(p)

    dt = time.perf_counter() - t0
    print(
        f"Baked S4 Far Cry 6 foliage atlas in {dt:.2f}s:\n"
        f"  {out_alb.relative_to(root)}: {alb_bytes / 1024:.1f} KB\n"
        f"  {out_nrm.relative_to(root)}: {nrm_bytes / 1024:.1f} KB\n"
        f"  Total: {(alb_bytes + nrm_bytes) / 1024:.1f} KB"
    )


if __name__ == "__main__":
    main()
