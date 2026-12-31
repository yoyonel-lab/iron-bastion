"""Phase 1A V2 procedural generator for the Sector 04 volcanic island (.blend + .glb + EEVEE previews).

Art Direction: 100% Photorealistic Île de la Réunion (AgX / PolyHaven PBR)
- Inspired by Piton des Neiges, Cirque de Mafate, Rempart de Langevin, Cap Méchant & Étang-Salé
- High-resolution NumPy-vectorized eroded volcanic massif (288x288 grid, ~165k tris, watertight manifold)
- Multi-octave domain-warped ridged multifractal ridges, branching hydraulic ravines & terraced lava cliffs
- Multi-layer BOX-triplanar PBR shader driven by existing PolyHaven 1K textures (assets-src/textures/)
- Exact TerrainMask vertex attribute (R=foliage, G=black_sand_bay, B=high_volcanic_ash, A=ravine_crevice_ao)
- Game-ready decimated LOD0 copy (~23k tris) in Export_LOD0 collection -> s4_island_macro.glb
- Physical Nishita sky, raking golden-hour sun, dark Indian Ocean Fresnel glints, marine aerial haze & wispy mist

Usage:
  ./scripts/blender/run_blender.sh --fs-tmp --background --factory-startup --python-exit-code 1 \
    --python "$PWD/scripts/blender/gen_s4_volcanic_island.py" -- \
    --root "$PWD" --out-dir "$PWD/.cache/studio/s4_island_proto"
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector

# ---------------------------------------------------------------------------
# Color helpers
# ---------------------------------------------------------------------------


def srgb_to_linear(c: float) -> float:
    """Convert a clamped sRGB channel value to linear space."""
    c = max(0.0, min(1.0, c))
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_lin(hex_str: str) -> tuple[float, float, float]:
    """Convert a hex color string to a linear RGB tuple."""
    h = hex_str.lstrip("#")
    return (
        srgb_to_linear(int(h[0:2], 16) / 255.0),
        srgb_to_linear(int(h[2:4], 16) / 255.0),
        srgb_to_linear(int(h[4:6], 16) / 255.0),
    )


def np_smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    """Evaluate vectorized Hermite smoothstep interpolation."""
    t = np.clip((x - e0) / (e1 - e0 + 1e-12), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


# ---------------------------------------------------------------------------
# Fast vectorized 2D value noise / fBM / domain-warped ridged multifractal
# ---------------------------------------------------------------------------


def np_hash2(ix: np.ndarray, iy: np.ndarray, seed: int) -> np.ndarray:
    """Compute a deterministic 2D integer hash normalized to [0, 1]."""
    with np.errstate(over="ignore"):
        n = (
            ix.astype(np.uint32) * np.uint32(374761393)
            + iy.astype(np.uint32) * np.uint32(668265263)
            + np.uint32(seed) * np.uint32(1442695041)
        )
        n = (n ^ (n >> np.uint32(13))) * np.uint32(1274126177)
        n = n ^ (n >> np.uint32(16))
    return n.astype(np.float32) * (1.0 / 4294967295.0)


def np_noise2(x: np.ndarray, y: np.ndarray, seed: int) -> np.ndarray:
    """Sample C2-continuous 2D value noise with quintic smoothing."""
    ix = np.floor(x).astype(np.int32)
    iy = np.floor(y).astype(np.int32)
    fx = (x - ix).astype(np.float32)
    fy = (y - iy).astype(np.float32)
    # Quintic smoothstep for C2-continuous normals (no grid crease artifacts)
    ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0)
    a = np_hash2(ix, iy, seed)
    b = np_hash2(ix + 1, iy, seed)
    c = np_hash2(ix, iy + 1, seed)
    d = np_hash2(ix + 1, iy + 1, seed)
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy


def np_fbm2(
    x: np.ndarray,
    y: np.ndarray,
    octaves: int = 5,
    seed: int = 1337,
    lacunarity: float = 2.04,
    gain: float = 0.5,
) -> np.ndarray:
    """Evaluate rotated multi-octave 2D fractal Brownian motion."""
    val = np.zeros_like(x, dtype=np.float32)
    amp = 0.5
    freq = 1.0
    norm = 0.0
    for i in range(octaves):
        # Rotate octaves subtly to eliminate axis-aligned grid artifacts
        c = math.cos(i * 0.57)
        s = math.sin(i * 0.57)
        rx = (x * c - y * s) * freq
        ry = (x * s + y * c) * freq
        val += amp * np_noise2(rx, ry, seed + i * 97)
        norm += amp
        freq *= lacunarity
        amp *= gain
    return val / norm


def np_ridged_mf2(
    x: np.ndarray,
    y: np.ndarray,
    octaves: int = 6,
    seed: int = 4242,
    sharpness: float = 2.2,
    lacunarity: float = 2.09,
    gain: float = 0.52,
) -> np.ndarray:
    """Evaluate rotated multi-octave 2D ridged multifractal noise."""
    val = np.zeros_like(x, dtype=np.float32)
    amp = 0.55
    freq = 1.0
    norm = 0.0
    weight = np.ones_like(x, dtype=np.float32)
    for i in range(octaves):
        c = math.cos(i * 0.63 + 0.2)
        s = math.sin(i * 0.63 + 0.2)
        rx = (x * c - y * s) * freq
        ry = (x * s + y * c) * freq
        n = np_noise2(rx, ry, seed + i * 131)
        r = 1.0 - np.abs(n * 2.0 - 1.0)
        r = np.power(np.clip(r, 0.0, 1.0), sharpness) * weight
        weight = np.clip(r * 1.65, 0.14, 1.0)
        val += r * amp
        norm += amp
        freq *= lacunarity
        amp *= gain
    return val / norm


def box_blur_2d(arr: np.ndarray, radius: int) -> np.ndarray:
    """Fast separable box blur using cumulative sums (zero SciPy dependency)."""
    k = 2 * radius + 1
    p = np.pad(arr, ((0, 0), (radius, radius)), mode="edge")
    cs = np.cumsum(p, axis=1, dtype=np.float64)
    out = (cs[:, k - 1 :] - np.pad(cs[:, :-k], ((0, 0), (1, 0)))) / k
    p2 = np.pad(out, ((radius, radius), (0, 0)), mode="edge")
    cs2 = np.cumsum(p2, axis=0, dtype=np.float64)
    out2 = (cs2[k - 1 :, :] - np.pad(cs2[:-k, :], ((1, 0), (0, 0)))) / k
    return out2.astype(np.float32)


# ---------------------------------------------------------------------------
# Réunion Island geological heightfield (NumPy vectorized, 288x288)
# ---------------------------------------------------------------------------

GRID_N = 288
HALF_X = 1400.0  # Total mesh width 2800 m (UV domain X in [-1400, +1400])
HALF_Y = 1200.0  # Total mesh depth 2400 m (UV domain Y in [-1200, +1200])
PEAK_X, PEAK_Y = 110.0, 290.0
SEC_PEAK_X, SEC_PEAK_Y = -430.0, 240.0
EAST_PEAK_X, EAST_PEAK_Y = 580.0, 150.0


def compute_coastline_radius(theta: np.ndarray, cx: np.ndarray, sy: np.ndarray) -> np.ndarray:
    """Organic Réunion-inspired volcanic coastline (~2500 m x ~2100 m)."""
    base = 1.0 / np.sqrt((cx / 1225.0) ** 2 + (sy / 1005.0) ** 2)
    lobes = (
        78.0 * np.cos(2.0 * theta - 0.42)
        + 64.0 * np.sin(3.0 * theta + 0.30)
        + 46.0 * np.cos(5.0 * theta - 1.15)
        + 28.0 * np.sin(7.0 * theta + 0.85)
        + 55.0 * (np_fbm2(cx * 2.2 + 3.1, sy * 2.2 - 1.7, octaves=4, seed=77) - 0.5) * 2.0
    )
    # Wide unmistakable crescent volcanic beach bay (Étang-Salé) carved along -Y (glTF +Z)
    ang_diff = np.arctan2(np.sin(theta + math.pi * 0.5), np.cos(theta + math.pi * 0.5))
    bay_bite = 265.0 * np.exp(-((ang_diff / 0.44) ** 2))
    # Cap Méchant-style rugged basalt headlands framing the entry bay
    headland_w = 125.0 * np.exp(-(((ang_diff + 0.62) / 0.21) ** 2))
    headland_e = 115.0 * np.exp(-(((ang_diff - 0.60) / 0.20) ** 2))
    return np.clip(base + lobes - bay_bite + headland_w + headland_e, 560.0, 1320.0)


def generate_reunion_heightfield(grid_n: int = GRID_N) -> dict[str, np.ndarray]:
    """Compute realistic eroded Réunion elevation field & packed RGBA terrain masks."""
    xs = np.linspace(-HALF_X, HALF_X, grid_n, dtype=np.float32)
    ys = np.linspace(-HALF_Y, HALF_Y, grid_n, dtype=np.float32)
    X, Y = np.meshgrid(xs, ys)  # shape (grid_n, grid_n), [iy, ix]

    # Polar coordinates from island center
    dx_c = X
    dy_c = Y - 40.0
    theta = np.arctan2(dy_c, dx_c)
    r_c = np.hypot(dx_c, dy_c)
    r_coast = compute_coastline_radius(theta, np.cos(theta), np.sin(theta))
    u = r_c / r_coast

    # Domain warping for realistic curved volcanic ridge chains & winding ravines
    warp_x = (np_fbm2(X * 0.0014 + 4.1, Y * 0.0014 - 2.3, octaves=4, seed=101) - 0.5) * 310.0
    warp_y = (np_fbm2(X * 0.0014 - 1.7, Y * 0.0014 + 5.2, octaves=4, seed=207) - 0.5) * 310.0
    WX = X + warp_x
    WY = Y + warp_y

    # Multi-scale sharpened ridged multifractal (razor-sharp Mafate knife-edge arêtes)
    ridge_macro = np_ridged_mf2(WX * 0.00155, WY * 0.00155, octaves=6, seed=313, sharpness=2.2)
    ridge_mid = np_ridged_mf2(WX * 0.0038 + 3.0, WY * 0.0038 - 1.5, octaves=5, seed=509, sharpness=2.3)
    ridge_fine = np_ridged_mf2(X * 0.0095 - 2.1, Y * 0.0095 + 4.0, octaves=4, seed=821, sharpness=2.0)
    macro_fbm = np_fbm2(X * 0.0021, Y * 0.0021, octaves=4, seed=641)

    # Land envelope (drops cleanly into underwater bathymetry beyond shoreline)
    land_env = 1.0 - np_smoothstep(0.76, 1.015, u)
    shelf_drop = -28.0 * np_smoothstep(0.955, 1.13, u)

    # --- 1. Main Piton des Neiges volcanic massif (~605 m) ---
    px = X - PEAK_X
    py = Y - PEAK_Y
    pr = np.hypot(px, py)
    pang = np.arctan2(py, px)

    # Radial hydraulic ravine carving radiating off the main peak
    p_ang_warp = pang + (macro_fbm - 0.5) * 0.42 + (ridge_mid - 0.5) * 0.16
    radial_ravines = np_ridged_mf2(
        np.cos(p_ang_warp) * 4.6 + pr * 0.0012,
        np.sin(p_ang_warp) * 4.6 + pr * 0.0012,
        octaves=5,
        seed=907,
        sharpness=2.25,
    )
    # Inverse V-shaped drainage gullies (deep crisp channels between sharp ridges)
    gully_carve = np.power(np.clip(1.0 - radial_ravines, 0.0, 1.0), 1.75)

    cone_norm = np.clip(pr / 980.0, 0.0, 1.3)
    main_massif = 585.0 * np.power(np.maximum(0.0, 1.0 - cone_norm * 0.88), 1.55)
    # Sharpen massif into radiating knife-edge arêtes
    main_massif += (ridge_macro - 0.28) * 185.0 * np.exp(-((pr / 740.0) ** 1.6))
    main_massif -= (
        gully_carve * 96.0 * np_smoothstep(85.0, 260.0, pr) * np.exp(-(((pr - 380.0) / 460.0) ** 2))
    )

    # Realistic natural collapsed volcanic caldera bowl / jagged rim at main peak
    rim_ring = np.exp(-(((pr - 122.0) / 38.0) ** 2)) * (52.0 + 48.0 * ridge_mid)
    crater_mask = 1.0 - np_smoothstep(52.0, 122.0, pr)
    main_massif += rim_ring - crater_mask * 92.0

    # --- 2. Secondary West-Northwest Piton (Gros Morne / Grand Bénare, ~465 m) ---
    sx = X - SEC_PEAK_X
    sy = Y - SEC_PEAK_Y
    sr = np.hypot(sx, sy)
    sec_massif = 445.0 * np.power(np.maximum(0.0, 1.0 - np.clip(sr / 760.0, 0.0, 1.0)), 1.50)
    sec_massif += (ridge_macro - 0.25) * 135.0 * np.exp(-((sr / 480.0) ** 1.6))

    # --- 3. East flanking shield peak (~390 m) ---
    ex = X - EAST_PEAK_X
    ey = Y - EAST_PEAK_Y
    er = np.hypot(ex, ey)
    east_massif = 385.0 * np.power(np.maximum(0.0, 1.0 - np.clip(er / 690.0, 0.0, 1.0)), 1.48)
    east_massif += (ridge_macro - 0.26) * 120.0 * np.exp(-((er / 440.0) ** 1.6))

    # Broad volcanic shield plateau (planèzes sloping gently then plunging at coastal cliffs)
    plateau = (210.0 + 75.0 * macro_fbm + 55.0 * ridge_macro) * np.power(
        np.maximum(0.0, 1.0 - np.clip(u * 0.96, 0.0, 1.0)), 0.62
    )

    # Smooth-max blend of major volcanic massifs (preserves dramatic ridges, avoids flat seams)
    k = 0.032
    stack = np.stack([plateau, main_massif, sec_massif, east_massif], axis=0)
    m_max = np.max(stack, axis=0)
    h = m_max + np.log(np.sum(np.exp(np.clip((stack - m_max) * k, -30.0, 0.0)), axis=0)) / k

    # --- 4. Towering Rempart Walls flanking the -Y Mafate-style arrival cirque ---
    lx_target = -485.0 - 110.0 * np.sin((Y + 180.0) * 0.0042)
    l_span = np_smoothstep(-680.0, -450.0, Y) * (1.0 - np_smoothstep(180.0, 420.0, Y))
    l_wall = np.exp(-((np.abs(X - lx_target) / 145.0) ** 2.1)) * l_span * (260.0 + 145.0 * ridge_mid)

    rx_target = 465.0 + 95.0 * np.sin((Y + 150.0) * 0.0040)
    r_span = np_smoothstep(-660.0, -420.0, Y) * (1.0 - np_smoothstep(220.0, 460.0, Y))
    r_wall = np.exp(-((np.abs(X - rx_target) / 140.0) ** 2.1)) * r_span * (245.0 + 135.0 * ridge_mid)
    h = np.maximum(h, np.maximum(l_wall, r_wall))

    # --- 5. Global dendritic ravine erosion & sharp high-frequency rock crags ---
    dendritic_gully = np.power(np.clip(1.0 - ridge_mid, 0.0, 1.0), 1.85)
    h -= dendritic_gully * 64.0 * land_env * np_smoothstep(18.0, 140.0, h)
    h += (ridge_fine - 0.36) * 26.0 * land_env * np_smoothstep(8.0, 80.0, h)

    # --- 6. Dramatic amphitheater Cirque opening directly to -Y arrival bay ---
    pass_x = X - 38.0 * np.sin((Y + 240.0) * 0.0052)
    cirque_w = 290.0 + 85.0 * np.sin(np.clip((Y + 520.0) / 680.0, 0.0, 1.0) * math.pi)
    cirque_in_y = np_smoothstep(-760.0, -470.0, Y) * (1.0 - np_smoothstep(15.0, 260.0, Y))
    cirque_carve = np.exp(-((np.abs(pass_x / cirque_w)) ** 2.6)) * cirque_in_y
    cirque_floor = (
        6.0
        + 105.0 * np_smoothstep(-540.0, 180.0, Y)
        + 26.0 * (ridge_macro - 0.35)
        - 16.0 * np.exp(-((pass_x / 95.0) ** 2))  # natural river gorge incision on cirque floor
    )
    h = h * (1.0 - cirque_carve * 0.88) + np.minimum(h, cirque_floor) * (cirque_carve * 0.88)

    # --- 7. Wide unmistakable crescent volcanic beach bay (Étang-Salé) at front -Y (glTF +Z) ---
    # Width ~780 m, gentle coastal beach shelf ~165 m deep (z = -2 m -> +8.5 m) before jungle/cirque rises
    bay_cx, bay_cy = 0.0, -685.0
    bay_dx = (X - bay_cx) / 480.0
    bay_dy = (Y - bay_cy) / 340.0
    bay_wobble = (macro_fbm - 0.5) * 0.06 + (ridge_fine - 0.45) * 0.025
    arc_offset = 0.34 * (bay_dx * bay_dx)
    # Lateral envelope keeps ~780 m wide crescent smoothly framed by basalt headlands
    bay_lat = 1.0 - np_smoothstep(0.72, 1.06, np.abs(bay_dx))
    bay_y_env = np_smoothstep(-0.75, -0.25, bay_dy) * (
        1.0 - np_smoothstep(0.58 + arc_offset * 0.35, 1.06 + arc_offset * 0.35, bay_dy)
    )
    bay_mask = bay_lat * bay_y_env
    # Gentle curved sandy beach grade: shoreline at rel_dy ~0.0 (y ~ -685), dry beach up to rel_dy ~0.50 (y ~ -515)
    rel_dy = (bay_dy + bay_wobble * 0.4) - arc_offset
    beach_t = np.clip((rel_dy + 0.02) / 0.52, 0.0, 1.0)
    # Monotonic swash ramp (+0.75 m within ~10 m inland) prevents S1 0.49 m Gerstner crests poking through dry sand
    swash_lift = 0.75 * np_smoothstep(-0.015, 0.065, rel_dy)
    beach_grade = -0.35 + beach_t * 8.4 + swash_lift
    beach_grade += np.where(rel_dy < -0.02, (rel_dy + 0.02) * 32.0, 0.0)
    beach_grade += np.where(rel_dy > 0.50, (rel_dy - 0.50) * 58.0, 0.0)
    # Organic coastal sand-dune micro-relief ONLY on dry upper beach (strictly above wave-crest zone!)
    dune_fbm_a = np_fbm2(X * 0.0085 + 2.7, Y * 0.0115 - 1.3, octaves=4, seed=941)
    dune_fbm_b = np_fbm2(X * 0.021 - 4.1, Y * 0.028 + 3.4, octaves=3, seed=977)
    dune_env = np_smoothstep(0.22, 0.54, beach_t) * (1.0 - np_smoothstep(0.88, 1.04, rel_dy))
    dune_relief = ((dune_fbm_a - 0.48) * 1.9 + (dune_fbm_b - 0.5) * 0.75) * dune_env
    beach_grade += 0.9 * (macro_fbm - 0.5) * np_smoothstep(0.14, 0.36, beach_t) + dune_relief
    h = h * (1.0 - bay_mask) + beach_grade * bay_mask

    # Sheer Cap Méchant basalt headland cliffs flanking the wide crescent volcanic beach (compact support -> zero +0.27 m floor bleed into bay!)
    for hx, hy, amp, rx_h, ry_h in (
        (-575.0, -565.0, 178.0, 215.0, 225.0),
        (565.0, -550.0, 165.0, 210.0, 215.0),
    ):
        hd = np.hypot((X - hx) / rx_h, (Y - hy) / ry_h)
        head_m = np.exp(-(hd**1.85)) * (1.0 - np_smoothstep(1.55, 2.15, hd))
        head_h = head_m * amp * (0.85 + 0.35 * ridge_mid)
        h = np.where(head_m > 1e-4, np.maximum(h, head_h), h)

    # --- 8. Pure organic ridged basalt relief (ZERO horizontal terracing / periodic contour steps!) ---
    h += (ridge_mid - 0.45) * 14.0 * land_env * np_smoothstep(14.0, 90.0, h) * (1.0 - bay_mask * 0.95)

    # --- 9. Smooth dramatic coastal cliff plunge into Indian Ocean (zero corrugated vertical pleats!) ---
    edge_drop = np_smoothstep(0.76, 1.02, u)
    cliff_fade = 1.0 - bay_mask * 0.98
    h *= 1.0 - edge_drop * cliff_fade * 0.95
    u_shelf = np_smoothstep(0.92, 1.06, u) * (1.0 - np_smoothstep(0.18, 0.55, bay_mask))
    h = h * (1.0 - u_shelf) + np.minimum(h, shelf_drop) * u_shelf
    # Keep shallow curved bay floor dipping smoothly below sea level (SMOOTH blend — ZERO np.where guillotine sawtooth!)
    bay_sea = bay_lat * np_smoothstep(-0.04, -0.32, rel_dy)
    bay_sea_w = np_smoothstep(0.0, 0.35, bay_sea)
    h = h * (1.0 - bay_sea_w) + np.minimum(h, -0.35 - bay_sea * 8.5) * bay_sea_w
    # Anti-pleat coastal cliff smoothing (eliminates jagged vertical decimation ribs on steep headlands)
    h_coast_smooth = box_blur_2d(h, max(2, round(3 * (grid_n / float(GRID_N)))))
    coast_pleat_mask = (
        np_smoothstep(0.68, 0.96, u)
        * cliff_fade
        * np_smoothstep(-5.0, 25.0, h)
        * (1.0 - np_smoothstep(130.0, 210.0, h))
    )
    h = h * (1.0 - coast_pleat_mask * 0.72) + h_coast_smooth * (coast_pleat_mask * 0.72)

    # Gentle clamping of underwater skirt base
    h = np.clip(h, -28.0, 650.0)

    # Guarantee outer border rows plunge deep underwater for clean manifold skirt
    border = np.zeros_like(h, dtype=bool)
    border[0, :] = True
    border[-1, :] = True
    border[:, 0] = True
    border[:, -1] = True
    h[border] = -24.0

    # --- Normalize peak height precisely into dramatic 585..615 m Réunion target ---
    max_z = float(np.max(h))
    if max_z > 10.0:
        scale = 602.0 / max_z
        h = np.where(h > 0.0, h * scale, h)

    # --- Exact surface gradients, slope, and multi-scale ravine crevice AO ---
    dx_m = (2.0 * HALF_X) / (grid_n - 1)
    dy_m = (2.0 * HALF_Y) / (grid_n - 1)
    dz_dy, dz_dx = np.gradient(h, dy_m, dx_m)
    inv_len = 1.0 / np.sqrt(dz_dx * dz_dx + dz_dy * dz_dy + 1.0)
    # Blender Z-up normal -> Three.js Y-up normal: (x, y, z)_B -> (x, z, -y)_T
    nx_b = -dz_dx * inv_len
    ny_b = -dz_dy * inv_len
    nz_b = inv_len  # 1.0 flat -> 0.0 vertical cliff
    nz = nz_b

    # Multi-scale Laplacian curvature (radius scaled to grid_n for parity between mesh & 1024^2 map)
    r_scale = grid_n / float(GRID_N)
    curv_fine = h - box_blur_2d(h, max(1, round(2 * r_scale)))
    curv_mid = h - box_blur_2d(h, max(2, round(6 * r_scale)))
    curv_macro = h - box_blur_2d(h, max(4, round(14 * r_scale)))
    curv_score = np.clip(
        0.52 + curv_fine * 0.022 + curv_mid * 0.011 + curv_macro * 0.005,
        0.0,
        1.0,
    )
    # Ravine crevice AO (dedicated Phase-1 Baked AO stored in mask A!)
    crevice_ao = np.clip(0.30 + 0.70 * curv_score * (0.45 + 0.55 * np.power(nz, 0.55)), 0.16, 1.0)

    # --- V3 Baked RGBA Mask Contract ---
    # G = Sunlit volcanic beach sand (cleanly dominates z in [-1.5, +9.5] m inside bay crescent, ZERO grass!)
    in_beach_bay = np_smoothstep(0.18, 0.52, bay_lat) * (1.0 - np_smoothstep(0.58, 0.76, rel_dy))
    beach_elev = np_smoothstep(-3.0, -1.3, h) * (1.0 - np_smoothstep(8.8, 12.2, h))
    beach_slope = np_smoothstep(0.72, 0.88, nz)
    mask_beach = np.clip(in_beach_bay * beach_elev * beach_slope, 0.0, 1.0)
    # Sharpen pure beach dominance where sand clearly sits inside crescent
    mask_beach = np_smoothstep(0.18, 0.55, mask_beach)

    # B = Coastal wet sand / shallow reef shelf (B = 1.0 for z in [-0.6, +2.4] m along shoreline!)
    wet_band = np_smoothstep(-1.4, -0.5, h) * (1.0 - np_smoothstep(2.1, 3.6, h))
    shallow_shelf = np_smoothstep(-6.5, -1.2, h) * (1.0 - np_smoothstep(-0.2, 0.6, h)) * 0.85
    mask_wet_shelf = np.clip(
        np.maximum(wet_band, shallow_shelf)
        * np_smoothstep(0.15, 0.50, bay_lat + 0.25 * (1.0 - np_smoothstep(0.8, 1.05, u))),
        0.0,
        1.0,
    )

    # Mask R = Lush tropical Réunion rainforest canopy (STRICTLY 0.0 on the volcanic beach!)
    ash_noise = (macro_fbm - 0.5) * 85.0 + (ridge_fine - 0.4) * 55.0
    mask_ash = np_smoothstep(415.0, 535.0, h + ash_noise)
    mask_ash = np.maximum(mask_ash, crater_mask * 0.95 * np_smoothstep(385.0, 470.0, h))
    ridge_expose = np_smoothstep(0.66, 0.90, curv_score) * np_smoothstep(335.0, 450.0, h)
    mask_ash = np.clip(np.maximum(mask_ash, ridge_expose * 0.78), 0.0, 1.0)

    slope_veg = np_smoothstep(0.32, 0.62, nz)
    elev_veg = np_smoothstep(7.5, 14.0, h) * (1.0 - np_smoothstep(395.0, 510.0, h + (macro_fbm - 0.5) * 75.0))
    veg_patch = np.clip(
        0.76 + 0.55 * (np_fbm2(X * 0.0055, Y * 0.0055, octaves=4, seed=111) - 0.40), 0.25, 1.0
    )
    mask_foliage = np.clip(
        slope_veg * elev_veg * veg_patch * (1.0 - mask_beach) * (1.0 - mask_ash * 0.90), 0.0, 1.0
    )
    ravine_lush = (
        (1.0 - curv_score)
        * np_smoothstep(8.5, 20.0, h)
        * (1.0 - np_smoothstep(370.0, 460.0, h))
        * np_smoothstep(0.24, 0.48, nz)
    )
    mask_foliage = np.clip(np.maximum(mask_foliage, ravine_lush * 0.95) * (1.0 - mask_beach), 0.0, 1.0)

    return {
        "X": X,
        "Y": Y,
        "Z": h.astype(np.float32),
        "nx_t": nx_b.astype(np.float32),
        "ny_t": nz_b.astype(np.float32),
        "nz_t": (-ny_b).astype(np.float32),
        "nz": nz.astype(np.float32),
        "mask_foliage": mask_foliage.astype(np.float32),
        "mask_bay": mask_beach.astype(np.float32),
        "mask_wet_shelf": mask_wet_shelf.astype(np.float32),
        "mask_ash": mask_ash.astype(np.float32),
        "mask_ao": crevice_ao.astype(np.float32),
        "crater_mask": crater_mask.astype(np.float32),
        "bay_mask": bay_mask.astype(np.float32),
    }


# ---------------------------------------------------------------------------
# Blender utilities & relative texture loading
# ---------------------------------------------------------------------------


def ensure_collection(name: str, parent: bpy.types.Collection | None = None) -> bpy.types.Collection:
    """Return an existing Blender collection or create and link it."""
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        target = parent if parent is not None else bpy.context.scene.collection
        target.children.link(col)
    return col


def ensure_node_tree(mat: bpy.types.Material) -> bpy.types.NodeTree:
    """Return the shader node tree for the given material."""
    return mat.node_tree


def load_tex_image(tex_path: Path, blend_dir: Path, colorspace: str = "sRGB") -> bpy.types.Image:
    """Load an external texture image with a relative filepath when possible."""
    if not tex_path.exists():
        raise FileNotFoundError(f"Missing PolyHaven texture: {tex_path}")
    img = bpy.data.images.load(str(tex_path), check_existing=True)
    img.colorspace_settings.name = colorspace
    # Convert to clean repo-relative path (no machine-local absolute paths in .blend)
    try:
        rel = os.path.relpath(str(tex_path.resolve()), str(blend_dir.resolve()))
        img.filepath = "//" + rel.replace("\\", "/")
    except ValueError:
        pass
    return img


def look_at(obj: bpy.types.Object, target: tuple[float, float, float]) -> None:
    """Orient an object so its -Z axis points at target."""
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


# ---------------------------------------------------------------------------
# 1. Build closed manifold S4_Island_Master + decimated S4_Island_LOD0
# ---------------------------------------------------------------------------


def build_island_meshes(
    hf: dict[str, np.ndarray],
    col_master: bpy.types.Collection,
    col_lod0: bpy.types.Collection,
) -> tuple[bpy.types.Object, bpy.types.Object, dict]:
    """Build closed manifold master and decimated LOD0 island meshes."""
    X, Y, Z = hf["X"], hf["Y"], hf["Z"]
    r_m = hf["mask_foliage"]
    g_m = hf["mask_bay"]
    b_m = hf["mask_ash"]
    a_m = hf["mask_ao"]

    n = GRID_N
    n_grid = n * n
    skirt_z = -32.0

    # Build top grid vertices (n*n) + perimeter skirt base vertices (4*(n-1)) + bottom center (1)
    top_verts = np.stack([X, Y, Z], axis=-1).reshape(-1, 3)

    # Ordered perimeter indices (counter-clockwise looking down from +Z)
    perim_idx = (
        [ix for ix in range(n - 1)]
        + [iy * n + (n - 1) for iy in range(n - 1)]
        + [(n - 1) * n + ix for ix in range(n - 1, 0, -1)]
        + [iy * n for iy in range(n - 1, 0, -1)]
    )
    n_perim = len(perim_idx)
    skirt_verts = top_verts[perim_idx].copy()
    skirt_verts[:, 2] = skirt_z
    bottom_center = np.array([[0.0, 0.0, skirt_z]], dtype=np.float32)

    all_verts = np.concatenate([top_verts, skirt_verts, bottom_center], axis=0)
    skirt_start = n_grid
    bottom_idx = n_grid + n_perim

    # Vectorized top grid quads
    iy_g, ix_g = np.meshgrid(
        np.arange(n - 1, dtype=np.int32), np.arange(n - 1, dtype=np.int32), indexing="ij"
    )
    v00 = (iy_g * n + ix_g).ravel()
    v10 = v00 + 1
    v11 = v00 + n + 1
    v01 = v00 + n
    top_faces = np.stack([v00, v10, v11, v01], axis=-1)

    # Skirt quad faces (outward-facing normal)
    skirt_faces = []
    bottom_faces = []
    for k in range(n_perim):
        kn = (k + 1) % n_perim
        t0, t1 = perim_idx[k], perim_idx[kn]
        s0, s1 = skirt_start + k, skirt_start + kn
        skirt_faces.append((t1, t0, s0, s1))
        bottom_faces.append((bottom_idx, s1, s0))

    faces = top_faces.tolist() + skirt_faces + bottom_faces

    mesh = bpy.data.meshes.new("S4_Island_Master_Mesh")
    mesh.from_pydata(all_verts.tolist(), [], faces)
    mesh.update(calc_edges=True)

    # Smooth shading across all polygons
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))

    # UVMap (planar normalized)
    uv_layer = mesh.uv_layers.new(name="UVMap")
    uv_coords = np.empty((len(all_verts), 2), dtype=np.float32)
    uv_coords[:, 0] = (all_verts[:, 0] + HALF_X) / (2.0 * HALF_X)
    uv_coords[:, 1] = (all_verts[:, 1] + HALF_Y) / (2.0 * HALF_Y)
    loop_vi = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get("vertex_index", loop_vi)
    uv_layer.data.foreach_set("uv", uv_coords[loop_vi].ravel())

    # Pack TerrainMask RGBA vertex attribute (domain POINT for clean interpolation + decimation)
    v_mask = np.zeros((len(all_verts), 4), dtype=np.float32)
    v_mask[:n_grid, 0] = r_m.ravel()
    v_mask[:n_grid, 1] = g_m.ravel()
    v_mask[:n_grid, 2] = b_m.ravel()
    v_mask[:n_grid, 3] = a_m.ravel()
    v_mask[n_grid:, 3] = 0.2

    t_attr = mesh.color_attributes.new(name="TerrainMask", type="FLOAT_COLOR", domain="POINT")
    t_attr.data.foreach_set("color", v_mask.ravel())

    # Audit manifold integrity via bmesh
    bm_chk = bmesh.new()
    bm_chk.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm_chk, faces=bm_chk.faces)
    non_manifold_edges = sum(1 for e in bm_chk.edges if not e.is_manifold)
    boundary_edges = sum(1 for e in bm_chk.edges if e.is_boundary)
    bm_chk.to_mesh(mesh)
    bm_chk.free()

    mesh.calc_loop_triangles()
    master_obj = bpy.data.objects.new("S4_Island_Master", mesh)
    col_master.objects.link(master_obj)

    # Game-ready decimated LOD0 copy (~23k tris) in Export_LOD0
    # Keep col_lod0 visible during depsgraph evaluation so DECIMATE actually applies!
    col_lod0.hide_viewport = False
    lod_mesh = mesh.copy()
    lod_mesh.name = "S4_Island_LOD0_Mesh"
    lod_obj = bpy.data.objects.new("S4_Island_LOD0", lod_mesh)
    col_lod0.objects.link(lod_obj)
    dec = lod_obj.modifiers.new("Decimate_LOD0", type="DECIMATE")
    dec.ratio = 0.24
    dec.use_collapse_triangulate = True
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = lod_obj.evaluated_get(depsgraph)
    new_lod_mesh = bpy.data.meshes.new_from_object(eval_obj)
    new_lod_mesh.name = "S4_Island_LOD0_BakedMesh"
    lod_obj.modifiers.clear()
    lod_obj.data = new_lod_mesh
    bpy.data.meshes.remove(lod_mesh)
    new_lod_mesh.polygons.foreach_set("use_smooth", [True] * len(new_lod_mesh.polygons))
    new_lod_mesh.calc_loop_triangles()

    audit = {
        "master_tris": len(mesh.loop_triangles),
        "master_verts": len(mesh.vertices),
        "lod0_tris": len(new_lod_mesh.loop_triangles),
        "lod0_verts": len(new_lod_mesh.vertices),
        "non_manifold_edges": non_manifold_edges,
        "boundary_edges": boundary_edges,
        "min_z_m": round(float(np.min(Z)), 2),
        "max_z_m": round(float(np.max(Z)), 2),
        "span_x_m": round(float(2.0 * HALF_X), 1),
        "span_y_m": round(float(2.0 * HALF_Y), 1),
    }
    return master_obj, lod_obj, audit


def _sample_hf_bilinear(arr: np.ndarray, qx: np.ndarray, qy: np.ndarray) -> np.ndarray:
    """Bilinearly samples a (GRID_N, GRID_N) heightfield array over [-HALF_X,HALF_X] x [-HALF_Y,HALF_Y]."""
    gn = arr.shape[0]
    fx = np.clip((qx + HALF_X) / (2.0 * HALF_X) * (gn - 1), 0.0, gn - 1.0001)
    fy = np.clip((qy + HALF_Y) / (2.0 * HALF_Y) * (gn - 1), 0.0, gn - 1.0001)
    ix = np.floor(fx).astype(np.int32)
    iy = np.floor(fy).astype(np.int32)
    tx = (fx - ix).astype(np.float32)
    ty = (fy - iy).astype(np.float32)
    a = arr[iy, ix]
    b = arr[iy, ix + 1]
    c = arr[iy + 1, ix]
    d = arr[iy + 1, ix + 1]
    return (a * (1.0 - tx) + b * tx) * (1.0 - ty) + (c * (1.0 - tx) + d * tx) * ty


def _create_terrain_grid_object(
    name: str,
    hf: dict[str, np.ndarray],
    x0: float,
    x1: float,
    y0: float,
    y1: float,
    nx: int,
    ny: int,
    col: bpy.types.Collection,
    skirt_depth: float = 6.0,
    close_bottom: bool = False,
) -> tuple[bpy.types.Object, int]:
    """Builds a clean regular-grid terrain mesh with global smooth normals & downward anti-crack skirt."""
    xs = np.linspace(x0, x1, nx, dtype=np.float32)
    ys = np.linspace(y0, y1, ny, dtype=np.float32)
    GX, GY = np.meshgrid(xs, ys)
    GZ = _sample_hf_bilinear(hf["Z"], GX, GY)

    # Exact global smooth normals converted back to Blender Z-up: (nx_t, -nz_t, ny_t)
    nbx = _sample_hf_bilinear(hf["nx_t"], GX, GY)
    nby = -_sample_hf_bilinear(hf["nz_t"], GX, GY)
    nbz = _sample_hf_bilinear(hf["ny_t"], GX, GY)
    nlen = np.maximum(np.sqrt(nbx * nbx + nby * nby + nbz * nbz), 1e-6)
    top_norms = np.stack([nbx / nlen, nby / nlen, nbz / nlen], axis=-1).reshape(-1, 3)

    top_verts = np.stack([GX, GY, GZ], axis=-1).reshape(-1, 3)
    n_grid = nx * ny

    # Ordered perimeter CCW looking down from +Z
    perim_idx = (
        [ix for ix in range(nx - 1)]
        + [iy * nx + (nx - 1) for iy in range(ny - 1)]
        + [(ny - 1) * nx + ix for ix in range(nx - 1, 0, -1)]
        + [iy * nx for iy in range(ny - 1, 0, -1)]
    )
    n_perim = len(perim_idx)
    skirt_verts = top_verts[perim_idx].copy()
    skirt_norms = top_norms[perim_idx].copy()
    if close_bottom:
        skirt_z = -32.0
        skirt_verts[:, 2] = skirt_z
        bottom_center = np.array([[0.5 * (x0 + x1), 0.5 * (y0 + y1), skirt_z]], dtype=np.float32)
        all_verts = np.concatenate([top_verts, skirt_verts, bottom_center], axis=0)
        all_norms = np.concatenate(
            [top_norms, skirt_norms, np.array([[0.0, 0.0, -1.0]], dtype=np.float32)], axis=0
        )
    else:
        skirt_verts[:, 2] -= skirt_depth
        all_verts = np.concatenate([top_verts, skirt_verts], axis=0)
        all_norms = np.concatenate([top_norms, skirt_norms], axis=0)

    iy_g, ix_g = np.meshgrid(
        np.arange(ny - 1, dtype=np.int32), np.arange(nx - 1, dtype=np.int32), indexing="ij"
    )
    v00 = (iy_g * nx + ix_g).ravel()
    v10 = v00 + 1
    v11 = v00 + nx + 1
    v01 = v00 + nx
    faces = np.stack([v00, v10, v11, v01], axis=-1).tolist()

    skirt_start = n_grid
    bottom_idx = n_grid + n_perim
    for k in range(n_perim):
        kn = (k + 1) % n_perim
        t0, t1 = perim_idx[k], perim_idx[kn]
        s0, s1 = skirt_start + k, skirt_start + kn
        faces.append((t1, t0, s0, s1))
        if close_bottom:
            faces.append((bottom_idx, s1, s0))

    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    mesh.from_pydata(all_verts.tolist(), [], faces)
    mesh.update(calc_edges=True)
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))

    # Global planar UVMap (shared across LOD_Far + all 16 chunks)
    uv_layer = mesh.uv_layers.new(name="UVMap")
    uv_coords = np.empty((len(all_verts), 2), dtype=np.float32)
    uv_coords[:, 0] = (all_verts[:, 0] + HALF_X) / (2.0 * HALF_X)
    uv_coords[:, 1] = (all_verts[:, 1] + HALF_Y) / (2.0 * HALF_Y)
    loop_vi = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get("vertex_index", loop_vi)
    uv_layer.data.foreach_set("uv", uv_coords[loop_vi].ravel())

    # Apply exact global heightfield normals across chunk seams (zero lighting crease!)
    mesh.normals_split_custom_set_from_vertices(all_norms.tolist())
    mesh.calc_loop_triangles()

    obj = bpy.data.objects.new(name, mesh)
    col.objects.link(obj)
    return obj, len(mesh.loop_triangles)


def build_chunked_export_meshes(
    hf: dict[str, np.ndarray],
    col_chunks: bpy.types.Collection,
    mat: bpy.types.Material,
) -> tuple[list[bpy.types.Object], dict]:
    """Builds 1 clean 65x65 LOD_Far mesh + 16 spatial terrain chunks (S4_Chunk_r{0..3}_c{0..3})."""
    col_chunks.hide_viewport = False
    objs: list[bpy.types.Object] = []

    lod_far, lod_far_tris = _create_terrain_grid_object(
        "S4_Island_LOD_Far",
        hf,
        -HALF_X,
        HALF_X,
        -HALF_Y,
        HALF_Y,
        65,
        65,
        col_chunks,
        skirt_depth=8.0,
        close_bottom=True,
    )
    lod_far.data.materials.append(mat)
    objs.append(lod_far)

    chunk_tris = 0
    chunk_meta = []
    # r=0..3 along Blender Y (front bay is r=0, Y∈[-1200,-600]; back peak/slope is r=3)
    # c=0..3 along Blender X (west c=0 -> east c=3)
    x_edges = np.linspace(-HALF_X, HALF_X, 5, dtype=np.float32)
    y_edges = np.linspace(-HALF_Y, HALF_Y, 5, dtype=np.float32)
    for r in range(4):
        for c in range(4):
            # Hero bay/cirque center chunks get 45x45, front flanks 33x33, outer back 25x25
            if r in (0, 1) and c in (1, 2):
                res = 45
            elif r in (0, 1):
                res = 33
            else:
                res = 25
            cname = f"S4_Chunk_r{r}_c{c}"
            c_obj, tris = _create_terrain_grid_object(
                cname,
                hf,
                float(x_edges[c]),
                float(x_edges[c + 1]),
                float(y_edges[r]),
                float(y_edges[r + 1]),
                res,
                res,
                col_chunks,
                skirt_depth=6.0,
                close_bottom=False,
            )
            c_obj.data.materials.append(mat)
            objs.append(c_obj)
            chunk_tris += tris
            chunk_meta.append({"name": cname, "res": res, "tris": tris})

    return objs, {
        "lod_far_tris": lod_far_tris,
        "chunk_count": len(chunk_meta),
        "chunk_total_tris": chunk_tris,
        "chunks": chunk_meta,
    }


# ---------------------------------------------------------------------------
# 2. Natural coastal basalt rock outcrops (realistic wave-cut reefs, zero arches)
# ---------------------------------------------------------------------------


def build_coastal_basalt_outcrops(
    hf: dict[str, np.ndarray],
    col: bpy.types.Collection,
    mat_basalt: bpy.types.Material,
) -> int:
    """Scatter jagged dark wave-cut volcanic basalt reef rocks around headlands."""
    rng = np.random.default_rng(202604)
    # Placed deliberately off Cap Méchant West/East headlands & bay edges
    specs = [
        # (x, y, rx, ry, h, yaw)
        (-380, -645, 28, 19, 14, 0.4),
        (-435, -625, 36, 24, 21, 1.1),
        (-485, -660, 22, 16, 11, 2.3),
        (-330, -685, 19, 12, 7, 0.8),
        (-575, -615, 32, 22, 17, 1.9),
        (-640, -545, 24, 18, 12, 0.2),
        (365, -630, 26, 18, 15, 2.1),
        (420, -650, 34, 22, 22, 0.6),
        (475, -615, 25, 17, 13, 1.4),
        (315, -678, 18, 11, 6, 2.8),
        (565, -595, 30, 21, 16, 0.9),
        (-255, -710, 14, 9, 4.5, 1.7),
        (240, -695, 15, 10, 5.0, 2.5),
        (-715, -470, 29, 20, 14, 0.3),
        (670, -490, 28, 19, 13, 1.8),
    ]
    total_tris = 0
    for idx, (cx, cy, rx, ry, rz, yaw) in enumerate(specs):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.0)
        phase = float(rng.uniform(0.0, 20.0))
        for v in bm.verts:
            nx, ny, nz = v.co.x, v.co.y, v.co.z
            # Flatten underside, craggy angular wave-cut basalt faces
            if nz < -0.1:
                nz *= 0.85
            crag = 0.26 * math.sin(nx * 4.7 + phase) * math.cos(ny * 4.1 - phase)
            crag += 0.16 * math.sin(nx * 9.3 + ny * 8.1 + nz * 6.5)
            crag += 0.08 * math.cos(ny * 13.7 - nz * 7.2 + nx * 5.4)
            f = 1.0 + crag
            # Taper flat-ish wave-cut crest slightly
            top_flat = 0.82 if nz > 0.55 else 1.0
            v.co.x = nx * rx * f
            v.co.y = ny * ry * f
            v.co.z = nz * rz * f * top_flat
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new(f"Basalt_Outcrop_{idx:02d}_Mesh")
        bm.to_mesh(mesh)
        bm.free()
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
        # Ensure TerrainMask exists with neutral AO
        attr = mesh.color_attributes.new(name="TerrainMask", type="FLOAT_COLOR", domain="POINT")
        cols = np.tile(np.array([0.0, 0.0, 0.25, 0.72], dtype=np.float32), (len(mesh.vertices), 1))
        attr.data.foreach_set("color", cols.ravel())
        mesh.calc_loop_triangles()
        total_tris += len(mesh.loop_triangles)
        obj = bpy.data.objects.new(f"Basalt_Outcrop_{idx:02d}", mesh)
        obj.location = (cx, cy, -2.5)
        obj.rotation_euler = (0.0, 0.0, yaw)
        obj.data.materials.append(mat_basalt)
        col.objects.link(obj)
    return total_tris


# ---------------------------------------------------------------------------
# 3. Photorealistic Multi-Layer PolyHaven PBR Material (BOX triplanar + Haze)
# ---------------------------------------------------------------------------


def add_triplanar_tex(
    nt: bpy.types.NodeTree,
    img: bpy.types.Image,
    vec_socket: bpy.types.NodeSocket,
    scale: float,
    offset: tuple[float, float, float] = (0.0, 0.0, 0.0),
    loc: tuple[float, float] = (0, 0),
) -> bpy.types.ShaderNodeTexImage:
    """Create a box-projected triplanar image texture node with mapping."""
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.location = (loc[0] - 260, loc[1])
    mp.inputs["Location"].default_value = offset
    mp.inputs["Scale"].default_value = (scale, scale, scale)
    nt.links.new(vec_socket, mp.inputs["Vector"])

    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.location = loc
    tex.image = img
    tex.projection = "BOX"
    tex.projection_blend = 0.25
    nt.links.new(mp.outputs["Vector"], tex.inputs["Vector"])
    return tex


def add_aerial_haze_mix(
    nt: bpy.types.NodeTree,
    in_color_socket: bpy.types.NodeSocket,
    out_loc: tuple[float, float],
    haze_color: tuple[float, float, float] = (0.31, 0.44, 0.60),
    near_m: float = 550.0,
    far_m: float = 5400.0,
    height_falloff_m: float = 340.0,
    max_haze: float = 0.68,
) -> bpy.types.NodeSocket:
    """Distance + altitude attenuated marine aerial perspective (Indian Ocean haze)."""
    cam = nt.nodes.new("ShaderNodeCameraData")
    cam.location = (out_loc[0] - 580, out_loc[1] - 260)

    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.location = (out_loc[0] - 380, out_loc[1] - 240)
    mr.clamp = True
    mr.inputs["From Min"].default_value = near_m
    mr.inputs["From Max"].default_value = far_m
    mr.inputs["To Min"].default_value = 0.0
    mr.inputs["To Max"].default_value = max_haze
    nt.links.new(cam.outputs["View Z Depth"], mr.inputs["Value"])

    # Gentle exponential-like curve so nearby cliffs stay crisp
    pw = nt.nodes.new("ShaderNodeMath")
    pw.operation = "POWER"
    pw.location = (out_loc[0] - 200, out_loc[1] - 240)
    nt.links.new(mr.outputs["Result"], pw.inputs[0])
    pw.inputs[1].default_value = 1.25

    # Attenuate haze with elevation so peaks pierce above marine mist
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    geom.location = (out_loc[0] - 580, out_loc[1] - 430)
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    sep.location = (out_loc[0] - 400, out_loc[1] - 430)
    nt.links.new(geom.outputs["Position"], sep.inputs["Vector"])

    hmr = nt.nodes.new("ShaderNodeMapRange")
    hmr.location = (out_loc[0] - 200, out_loc[1] - 430)
    hmr.clamp = True
    hmr.inputs["From Min"].default_value = 0.0
    hmr.inputs["From Max"].default_value = height_falloff_m * 1.8
    hmr.inputs["To Min"].default_value = 1.0
    hmr.inputs["To Max"].default_value = 0.28
    nt.links.new(sep.outputs["Z"], hmr.inputs["Value"])

    fac = nt.nodes.new("ShaderNodeMath")
    fac.operation = "MULTIPLY"
    fac.use_clamp = True
    fac.location = (out_loc[0] - 20, out_loc[1] - 310)
    nt.links.new(pw.outputs["Value"], fac.inputs[0])
    nt.links.new(hmr.outputs["Result"], fac.inputs[1])

    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.location = (out_loc[0] + 160, out_loc[1])
    mix.inputs["B"].default_value = (*haze_color, 1.0)
    nt.links.new(fac.outputs["Value"], mix.inputs["Factor"])
    nt.links.new(in_color_socket, mix.inputs["A"])
    return mix.outputs["Result"]


def build_island_photoreal_material(
    root: Path, blend_dir: Path
) -> tuple[bpy.types.Material, bpy.types.Material]:
    """Build photorealistic multi-layer island and rock materials."""
    tex_root = root / "assets-src" / "textures"

    def load_set(folder: str):
        p = tex_root / folder
        return (
            load_tex_image(p / f"{folder}_diff_1k.png", blend_dir, "sRGB"),
            load_tex_image(p / f"{folder}_nor_gl_1k.png", blend_dir, "Non-Color"),
            load_tex_image(p / f"{folder}_arm_1k.png", blend_dir, "Non-Color"),
        )

    dark_diff, dark_nor, dark_arm = load_set("dark_rock_02")
    cliff_diff, cliff_nor, cliff_arm = load_set("cliff_side")
    aer_diff, aer_nor, _aer_arm = load_set("aerial_rocks_02")
    _, sand_nor, sand_arm = load_set("rock_face_03")

    mat = bpy.data.materials.new("Mat_S4_Island_Photoreal")
    nt = ensure_node_tree(mat)
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (2200, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (1860, 0)
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.42
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # World-space coordinates for distortion-free triplanar tiling across terrain & rocks
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    geom.location = (-1800, 0)
    world_pos = geom.outputs["Position"]
    sep_pos = nt.nodes.new("ShaderNodeSeparateXYZ")
    sep_pos.location = (-1560, -760)
    nt.links.new(world_pos, sep_pos.inputs["Vector"])

    # TerrainMask vertex color attribute (R=foliage, G=bay_sand, B=high_ash, A=crevice_ao)
    tmask = nt.nodes.new("ShaderNodeVertexColor")
    tmask.layer_name = "TerrainMask"
    tmask.location = (-1560, 620)
    sep_mask = nt.nodes.new("ShaderNodeSeparateColor")
    sep_mask.location = (-1320, 620)
    nt.links.new(tmask.outputs["Color"], sep_mask.inputs["Color"])

    # Macro anti-tiling breakup noise
    anti_tile = nt.nodes.new("ShaderNodeTexNoise")
    anti_tile.location = (-1520, 260)
    anti_tile.inputs["Scale"].default_value = 0.0038
    anti_tile.inputs["Detail"].default_value = 4.0
    anti_tile.inputs["Roughness"].default_value = 0.62
    nt.links.new(world_pos, anti_tile.inputs["Vector"])

    # --- LAYER 1: Dark Basalt Cliffs & Remparts (2-scale dark_rock_02) ---
    d_diff_lo = add_triplanar_tex(nt, dark_diff, world_pos, 0.0055, (0.0, 0.0, 0.0), (-920, 420))
    d_diff_hi = add_triplanar_tex(nt, dark_diff, world_pos, 0.023, (3.7, 1.9, 0.4), (-920, 180))
    mix_d_diff = nt.nodes.new("ShaderNodeMix")
    mix_d_diff.data_type = "RGBA"
    mix_d_diff.location = (-600, 340)
    nt.links.new(anti_tile.outputs["Fac"], mix_d_diff.inputs["Factor"])
    nt.links.new(d_diff_lo.outputs["Color"], mix_d_diff.inputs["A"])
    nt.links.new(d_diff_hi.outputs["Color"], mix_d_diff.inputs["B"])

    # Cool & darken to authentic dark Réunion volcanic basalt under AgX (zero tan sandstone)
    basalt_hsv = nt.nodes.new("ShaderNodeHueSaturation")
    basalt_hsv.location = (-360, 340)
    basalt_hsv.inputs["Saturation"].default_value = 0.42
    basalt_hsv.inputs["Value"].default_value = 0.44
    nt.links.new(mix_d_diff.outputs["Result"], basalt_hsv.inputs["Color"])

    d_arm = add_triplanar_tex(nt, dark_arm, world_pos, 0.012, (1.2, 0.3, 0.0), (-920, -40))
    d_arm_sep = nt.nodes.new("ShaderNodeSeparateColor")
    d_arm_sep.location = (-600, -40)
    nt.links.new(d_arm.outputs["Color"], d_arm_sep.inputs["Color"])
    d_nor = add_triplanar_tex(nt, dark_nor, world_pos, 0.018, (0.0, 0.0, 0.0), (-920, -280))

    # --- LAYER 2: Stratified Cliffs (cliff_side, desaturated dark volcanic slate!) + Upper Ash ---
    c_diff = add_triplanar_tex(nt, cliff_diff, world_pos, 0.011, (2.1, 4.3, 0.0), (-920, -560))
    c_hsv = nt.nodes.new("ShaderNodeHueSaturation")
    c_hsv.location = (-600, -560)
    c_hsv.inputs["Saturation"].default_value = 0.38
    c_hsv.inputs["Value"].default_value = 0.48
    nt.links.new(c_diff.outputs["Color"], c_hsv.inputs["Color"])
    c_arm = add_triplanar_tex(nt, cliff_arm, world_pos, 0.014, (2.1, 4.3, 0.0), (-920, -800))
    c_arm_sep = nt.nodes.new("ShaderNodeSeparateColor")
    c_arm_sep.location = (-600, -800)
    nt.links.new(c_arm.outputs["Color"], c_arm_sep.inputs["Color"])
    c_nor = add_triplanar_tex(nt, cliff_nor, world_pos, 0.018, (2.1, 4.3, 0.0), (-920, -1040))

    # Organic 3D rock variation noise (zero horizontal strata banding)
    strata_n = nt.nodes.new("ShaderNodeTexNoise")
    strata_n.location = (-920, -1260)
    strata_n.inputs["Scale"].default_value = 0.012
    strata_n.inputs["Detail"].default_value = 6.0
    nt.links.new(world_pos, strata_n.inputs["Vector"])

    # Blend cliff_side strata softly onto dark basalt walls (organic volcanic rock, zero sedimentary stripes)
    rock_col = nt.nodes.new("ShaderNodeMix")
    rock_col.data_type = "RGBA"
    rock_col.location = (-120, 260)
    cliff_fac = nt.nodes.new("ShaderNodeMapRange")
    cliff_fac.location = (-360, 120)
    cliff_fac.clamp = True
    cliff_fac.inputs["From Min"].default_value = 0.28
    cliff_fac.inputs["From Max"].default_value = 0.78
    cliff_fac.inputs["To Min"].default_value = 0.05
    cliff_fac.inputs["To Max"].default_value = 0.38
    nt.links.new(strata_n.outputs["Fac"], cliff_fac.inputs["Value"])
    nt.links.new(cliff_fac.outputs["Result"], rock_col.inputs["Factor"])
    nt.links.new(basalt_hsv.outputs["Color"], rock_col.inputs["A"])
    nt.links.new(c_hsv.outputs["Color"], rock_col.inputs["B"])

    # Upper volcanic scoria/ash (aerial_rocks_02 darkened to cold volcanic basalt-charcoal)
    a_diff = add_triplanar_tex(nt, aer_diff, world_pos, 0.009, (5.5, 2.2, 0.0), (-560, 860))
    a_hsv = nt.nodes.new("ShaderNodeHueSaturation")
    a_hsv.location = (-260, 860)
    a_hsv.inputs["Hue"].default_value = 0.50
    a_hsv.inputs["Saturation"].default_value = 0.45
    a_hsv.inputs["Value"].default_value = 0.34
    nt.links.new(a_diff.outputs["Color"], a_hsv.inputs["Color"])
    a_nor = add_triplanar_tex(nt, aer_nor, world_pos, 0.020, (5.5, 2.2, 0.0), (-560, 620))

    rock_ash = nt.nodes.new("ShaderNodeMix")
    rock_ash.data_type = "RGBA"
    rock_ash.location = (120, 320)
    nt.links.new(sep_mask.outputs["Blue"], rock_ash.inputs["Factor"])
    nt.links.new(rock_col.outputs["Result"], rock_ash.inputs["A"])
    nt.links.new(a_hsv.outputs["Color"], rock_ash.inputs["B"])

    # --- LAYER 3: Lush Photorealistic Tropical Réunion Rainforest Canopy ---
    can_macro = nt.nodes.new("ShaderNodeTexNoise")
    can_macro.location = (-1180, 1280)
    can_macro.inputs["Scale"].default_value = 0.011
    can_macro.inputs["Detail"].default_value = 6.0
    can_macro.inputs["Roughness"].default_value = 0.68
    nt.links.new(world_pos, can_macro.inputs["Vector"])

    can_fine = nt.nodes.new("ShaderNodeTexNoise")
    can_fine.location = (-1180, 1060)
    can_fine.inputs["Scale"].default_value = 0.115
    can_fine.inputs["Detail"].default_value = 9.0
    can_fine.inputs["Roughness"].default_value = 0.74
    nt.links.new(world_pos, can_fine.inputs["Vector"])

    can_clump = nt.nodes.new("ShaderNodeTexVoronoi")
    can_clump.location = (-1180, 840)
    can_clump.inputs["Scale"].default_value = 0.13
    nt.links.new(world_pos, can_clump.inputs["Vector"])

    can_fac = nt.nodes.new("ShaderNodeMix")
    can_fac.data_type = "FLOAT"
    can_fac.location = (-900, 1180)
    can_fac.inputs["Factor"].default_value = 0.48
    nt.links.new(can_macro.outputs["Fac"], can_fac.inputs["A"])
    nt.links.new(can_fine.outputs["Fac"], can_fac.inputs["B"])

    # Deep velvety photographic tropical rainforest palette (rich emerald/olive, ZERO neon!)
    can_ramp = nt.nodes.new("ShaderNodeValToRGB")
    can_ramp.location = (-660, 1200)
    cr = can_ramp.color_ramp
    cr.elements[0].position = 0.22
    cr.elements[0].color = (*hex_lin("#0d1c0d"), 1.0)  # deep shaded ravine viridian
    cr.elements[1].position = 0.80
    cr.elements[1].color = (*hex_lin("#3d5c24"), 1.0)  # sunlit warm olive-moss crowns
    e1 = cr.elements.new(0.45)
    e1.color = (*hex_lin("#193316"), 1.0)  # dense Réunion forest green
    e2 = cr.elements.new(0.65)
    e2.color = (*hex_lin("#29481d"), 1.0)  # vibrant natural canopy
    nt.links.new(can_fac.outputs["Result"], can_ramp.inputs["Fac"])

    # Organic canopy breakup edge without weakening dense forest cover
    veg_edge = nt.nodes.new("ShaderNodeMapRange")
    veg_edge.location = (-360, 1080)
    veg_edge.clamp = True
    veg_edge.inputs["From Min"].default_value = 0.28
    veg_edge.inputs["From Max"].default_value = 0.72
    veg_edge.inputs["To Min"].default_value = 0.68
    veg_edge.inputs["To Max"].default_value = 1.25
    nt.links.new(can_macro.outputs["Fac"], veg_edge.inputs["Value"])

    veg_mul = nt.nodes.new("ShaderNodeMath")
    veg_mul.operation = "MULTIPLY"
    veg_mul.location = (-220, 1080)
    nt.links.new(sep_mask.outputs["Red"], veg_mul.inputs[0])
    nt.links.new(veg_edge.outputs["Result"], veg_mul.inputs[1])

    veg_mr = nt.nodes.new("ShaderNodeMapRange")
    veg_mr.location = (-60, 1080)
    veg_mr.clamp = True
    veg_mr.inputs["From Min"].default_value = 0.22
    veg_mr.inputs["From Max"].default_value = 0.56
    veg_mr.inputs["To Min"].default_value = 0.0
    veg_mr.inputs["To Max"].default_value = 1.0
    nt.links.new(veg_mul.outputs["Value"], veg_mr.inputs["Value"])

    rock_veg = nt.nodes.new("ShaderNodeMix")
    rock_veg.data_type = "RGBA"
    rock_veg.location = (380, 420)
    nt.links.new(veg_mr.outputs["Result"], rock_veg.inputs["Factor"])
    nt.links.new(rock_ash.outputs["Result"], rock_veg.inputs["A"])
    nt.links.new(can_ramp.outputs["Color"], rock_veg.inputs["B"])

    # --- LAYER 4: Volcanic Black Sand Beach (wet glossy shoreline z=0..2.2m) ---
    wet_mr = nt.nodes.new("ShaderNodeMapRange")
    wet_mr.location = (-200, -560)
    wet_mr.clamp = True
    wet_mr.inputs["From Min"].default_value = 0.1
    wet_mr.inputs["From Max"].default_value = 2.6
    wet_mr.inputs["To Min"].default_value = 1.0
    wet_mr.inputs["To Max"].default_value = 0.0
    nt.links.new(sep_pos.outputs["Z"], wet_mr.inputs["Value"])

    sand_col = nt.nodes.new("ShaderNodeMix")
    sand_col.data_type = "RGBA"
    sand_col.location = (60, -560)
    sand_col.inputs["A"].default_value = (*hex_lin("#1c1e22"), 1.0)  # dry dark volcanic sand
    sand_col.inputs["B"].default_value = (*hex_lin("#0b0d10"), 1.0)  # wet swash black sand
    nt.links.new(wet_mr.outputs["Result"], sand_col.inputs["Factor"])

    s_nor = add_triplanar_tex(nt, sand_nor, world_pos, 0.095, (0.3, 0.7, 0.0), (-560, -1380))
    add_triplanar_tex(nt, sand_arm, world_pos, 0.095, (0.3, 0.7, 0.0), (-560, -1620))

    # Blend black sand beach on TerrainMask.G
    sand_mix = nt.nodes.new("ShaderNodeMix")
    sand_mix.data_type = "RGBA"
    sand_mix.location = (640, 320)
    nt.links.new(sep_mask.outputs["Green"], sand_mix.inputs["Factor"])
    nt.links.new(rock_veg.outputs["Result"], sand_mix.inputs["A"])
    nt.links.new(sand_col.outputs["Result"], sand_mix.inputs["B"])

    # --- Apply Geometric Ravine Crevice AO (TerrainMask.A) ---
    ao_mr = nt.nodes.new("ShaderNodeMapRange")
    ao_mr.location = (640, 620)
    ao_mr.clamp = True
    ao_mr.inputs["From Min"].default_value = 0.16
    ao_mr.inputs["From Max"].default_value = 1.0
    ao_mr.inputs["To Min"].default_value = 0.34
    ao_mr.inputs["To Max"].default_value = 1.06
    nt.links.new(tmask.outputs["Alpha"], ao_mr.inputs["Value"])

    ao_mul = nt.nodes.new("ShaderNodeMix")
    ao_mul.data_type = "RGBA"
    ao_mul.blend_type = "MULTIPLY"
    ao_mul.location = (920, 340)
    ao_mul.inputs["Factor"].default_value = 1.0
    nt.links.new(sand_mix.outputs["Result"], ao_mul.inputs["A"])
    nt.links.new(ao_mr.outputs["Result"], ao_mul.inputs["B"])

    # --- Apply Marine Aerial Perspective Distance Haze (subtle, crisp AgX contrast) ---
    hazed_col = add_aerial_haze_mix(
        nt,
        ao_mul.outputs["Result"],
        (1320, 340),
        haze_color=hex_lin("#587ea0"),
        near_m=1100.0,
        far_m=6400.0,
        height_falloff_m=280.0,
        max_haze=0.40,
    )
    nt.links.new(hazed_col, bsdf.inputs["Base Color"])

    # --- Roughness blending (rock ARM.G, matte foliage 0.88, wet sand 0.12 -> dry 0.85) ---
    rock_rough = nt.nodes.new("ShaderNodeMix")
    rock_rough.data_type = "FLOAT"
    rock_rough.location = (180, -180)
    nt.links.new(cliff_fac.outputs["Result"], rock_rough.inputs["Factor"])
    nt.links.new(d_arm_sep.outputs["Green"], rock_rough.inputs["A"])
    nt.links.new(c_arm_sep.outputs["Green"], rock_rough.inputs["B"])

    rv_rough = nt.nodes.new("ShaderNodeMix")
    rv_rough.data_type = "FLOAT"
    rv_rough.location = (420, -180)
    nt.links.new(veg_mr.outputs["Result"], rv_rough.inputs["Factor"])
    nt.links.new(rock_rough.outputs["Result"], rv_rough.inputs["A"])
    rv_rough.inputs["B"].default_value = 0.88

    sand_rough = nt.nodes.new("ShaderNodeMix")
    sand_rough.data_type = "FLOAT"
    sand_rough.location = (420, -400)
    nt.links.new(wet_mr.outputs["Result"], sand_rough.inputs["Factor"])
    sand_rough.inputs["A"].default_value = 0.85
    sand_rough.inputs["B"].default_value = 0.11

    final_rough = nt.nodes.new("ShaderNodeMix")
    final_rough.data_type = "FLOAT"
    final_rough.location = (920, -220)
    nt.links.new(sep_mask.outputs["Green"], final_rough.inputs["Factor"])
    nt.links.new(rv_rough.outputs["Result"], final_rough.inputs["A"])
    nt.links.new(sand_rough.outputs["Result"], final_rough.inputs["B"])
    nt.links.new(final_rough.outputs["Result"], bsdf.inputs["Roughness"])

    # --- Normal & Micro-Bump blending (PolyHaven rock normals + corrugated canopy bump) ---
    n_rock_mix = nt.nodes.new("ShaderNodeMix")
    n_rock_mix.data_type = "RGBA"
    n_rock_mix.location = (180, -760)
    nt.links.new(cliff_fac.outputs["Result"], n_rock_mix.inputs["Factor"])
    nt.links.new(d_nor.outputs["Color"], n_rock_mix.inputs["A"])
    nt.links.new(c_nor.outputs["Color"], n_rock_mix.inputs["B"])

    n_ash_mix = nt.nodes.new("ShaderNodeMix")
    n_ash_mix.data_type = "RGBA"
    n_ash_mix.location = (420, -760)
    nt.links.new(sep_mask.outputs["Blue"], n_ash_mix.inputs["Factor"])
    nt.links.new(n_rock_mix.outputs["Result"], n_ash_mix.inputs["A"])
    nt.links.new(a_nor.outputs["Color"], n_ash_mix.inputs["B"])

    n_sand_mix = nt.nodes.new("ShaderNodeMix")
    n_sand_mix.data_type = "RGBA"
    n_sand_mix.location = (660, -760)
    nt.links.new(sep_mask.outputs["Green"], n_sand_mix.inputs["Factor"])
    nt.links.new(n_ash_mix.outputs["Result"], n_sand_mix.inputs["A"])
    nt.links.new(s_nor.outputs["Color"], n_sand_mix.inputs["B"])

    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.location = (940, -760)
    nm.inputs["Strength"].default_value = 1.35
    nt.links.new(n_sand_mix.outputs["Result"], nm.inputs["Color"])

    # Canopy corrugated treetop micro-bump layered over rock normal map
    can_bump_h = nt.nodes.new("ShaderNodeMix")
    can_bump_h.data_type = "FLOAT"
    can_bump_h.location = (660, -1040)
    can_bump_h.inputs["Factor"].default_value = 0.52
    nt.links.new(can_fine.outputs["Fac"], can_bump_h.inputs["A"])
    nt.links.new(can_clump.outputs["Distance"], can_bump_h.inputs["B"])

    bump_str = nt.nodes.new("ShaderNodeMix")
    bump_str.data_type = "FLOAT"
    bump_str.location = (940, -1040)
    nt.links.new(veg_mr.outputs["Result"], bump_str.inputs["Factor"])
    bump_str.inputs["A"].default_value = 0.22  # crisp rock strata micro-relief
    bump_str.inputs["B"].default_value = 0.95  # deep corrugated rainforest canopy

    bump = nt.nodes.new("ShaderNodeBump")
    bump.location = (1280, -820)
    bump.inputs["Distance"].default_value = 3.2
    nt.links.new(bump_str.outputs["Result"], bump.inputs["Strength"])
    nt.links.new(can_bump_h.outputs["Result"], bump.inputs["Height"])
    nt.links.new(nm.outputs["Normal"], bump.inputs["Normal"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    # Dedicated wet basalt rock material for coastal outcrops
    mat_rock = bpy.data.materials.new("Mat_S4_Coastal_Basalt")
    rnt = ensure_node_tree(mat_rock)
    rnt.nodes.clear()
    rout = rnt.nodes.new("ShaderNodeOutputMaterial")
    rout.location = (920, 0)
    rbsdf = rnt.nodes.new("ShaderNodeBsdfPrincipled")
    rbsdf.location = (600, 0)
    rnt.links.new(rbsdf.outputs["BSDF"], rout.inputs["Surface"])

    rg = rnt.nodes.new("ShaderNodeNewGeometry")
    rg.location = (-780, 0)
    rd = add_triplanar_tex(rnt, dark_diff, rg.outputs["Position"], 0.045, (0, 0, 0), (-360, 180))
    rh = rnt.nodes.new("ShaderNodeHueSaturation")
    rh.location = (-60, 180)
    rh.inputs["Value"].default_value = 0.42
    rh.inputs["Saturation"].default_value = 0.72
    rnt.links.new(rd.outputs["Color"], rh.inputs["Color"])
    r_haze = add_aerial_haze_mix(rnt, rh.outputs["Color"], (200, 180), haze_color=hex_lin("#86acc6"))
    rnt.links.new(r_haze, rbsdf.inputs["Base Color"])
    rn = add_triplanar_tex(rnt, dark_nor, rg.outputs["Position"], 0.045, (0, 0, 0), (-360, -140))
    rnm = rnt.nodes.new("ShaderNodeNormalMap")
    rnm.location = (180, -140)
    rnm.inputs["Strength"].default_value = 1.2
    rnt.links.new(rn.outputs["Color"], rnm.inputs["Color"])
    rnt.links.new(rnm.outputs["Normal"], rbsdf.inputs["Normal"])
    rbsdf.inputs["Roughness"].default_value = 0.34  # damp wave-splashed coastal basalt

    return mat, mat_rock


# ---------------------------------------------------------------------------
# 4. Indian Ocean, delicate surf foam, Nishita sky & subtle wispy mist ribbons
# ---------------------------------------------------------------------------


def build_wispy_mist_ribbon(
    name: str,
    location: tuple[float, float, float],
    scale: tuple[float, float, float],
    rot_z: float,
    opacity: float,
    col: bpy.types.Collection,
) -> None:
    """Thin alpha-faded procedural noise mist ribbon (zero solid spheres)."""
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=12, y_segments=6, size=1.0)
    for v in bm.verts:
        # Gentle organic arch / curl
        v.co.z += 0.14 * math.sin(v.co.x * 2.1) * (1.0 - abs(v.co.y))
    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))

    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.scale = scale
    obj.rotation_euler = (math.radians(8.0), 0.0, rot_z)
    obj.visible_shadow = False
    col.objects.link(obj)

    mat = bpy.data.materials.new(f"Mat_{name}")
    nt = ensure_node_tree(mat)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (820, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (500, 0)
    bsdf.inputs["Base Color"].default_value = (*hex_lin("#e8eff5"), 1.0)
    bsdf.inputs["Roughness"].default_value = 0.96
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.0
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.location = (-780, 0)
    # Radial feather mask centered on plane so edges fade cleanly to zero
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.location = (-560, 180)
    mp.inputs["Location"].default_value = (-1.0, -1.0, 0.0)
    mp.inputs["Scale"].default_value = (2.0, 2.0, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    grad = nt.nodes.new("ShaderNodeTexGradient")
    grad.gradient_type = "QUADRATIC_SPHERE"
    grad.location = (-340, 180)
    nt.links.new(mp.outputs["Vector"], grad.inputs["Vector"])

    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.location = (-340, -100)
    noise.inputs["Scale"].default_value = 3.8
    noise.inputs["Detail"].default_value = 7.0
    noise.inputs["Roughness"].default_value = 0.68
    nt.links.new(tc.outputs["Generated"], noise.inputs["Vector"])

    nramp = nt.nodes.new("ShaderNodeMapRange")
    nramp.location = (-100, -100)
    nramp.clamp = True
    nramp.inputs["From Min"].default_value = 0.42
    nramp.inputs["From Max"].default_value = 0.82
    nramp.inputs["To Min"].default_value = 0.0
    nramp.inputs["To Max"].default_value = opacity
    nt.links.new(noise.outputs["Fac"], nramp.inputs["Value"])

    mul = nt.nodes.new("ShaderNodeMath")
    mul.operation = "MULTIPLY"
    mul.location = (180, 20)
    nt.links.new(grad.outputs["Fac"], mul.inputs[0])
    nt.links.new(nramp.outputs["Result"], mul.inputs[1])
    nt.links.new(mul.outputs["Value"], bsdf.inputs["Alpha"])

    obj.data.materials.append(mat)


def build_preview_env(col: bpy.types.Collection) -> None:
    """Create the preview ocean disc, sky, and lighting environment."""
    # 1. Realistic Indian Ocean circular sea disc (radius 58 km -> kisses horizon cleanly in aerial view!)
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, cap_ends=True, radius=58000.0, segments=96)
    mesh = bpy.data.meshes.new("Preview_Ocean_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    ocean = bpy.data.objects.new("Preview_Ocean", mesh)
    ocean.location = (0.0, 0.0, 0.0)
    col.objects.link(ocean)

    mat = bpy.data.materials.new("Mat_Indian_Ocean")
    nt = ensure_node_tree(mat)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (1180, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (860, 0)
    bsdf.inputs["Roughness"].default_value = 0.16
    bsdf.inputs["IOR"].default_value = 1.333
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.38
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    geom.location = (-960, 0)
    pos = geom.outputs["Position"]

    # Deep slate-jade nearshore transitioning cleanly to deep sapphire-navy Indian Ocean
    dist = nt.nodes.new("ShaderNodeVectorMath")
    dist.operation = "DISTANCE"
    dist.location = (-680, 220)
    dist.inputs[1].default_value = (0.0, -560.0, 0.0)
    nt.links.new(pos, dist.inputs[0])

    d_mr = nt.nodes.new("ShaderNodeMapRange")
    d_mr.location = (-440, 220)
    d_mr.clamp = True
    d_mr.inputs["From Min"].default_value = 140.0
    d_mr.inputs["From Max"].default_value = 1050.0
    d_mr.inputs["To Min"].default_value = 0.0
    d_mr.inputs["To Max"].default_value = 1.0
    nt.links.new(dist.outputs["Value"], d_mr.inputs["Value"])

    wcol = nt.nodes.new("ShaderNodeMix")
    wcol.data_type = "RGBA"
    wcol.location = (-160, 220)
    wcol.inputs["A"].default_value = (*hex_lin("#083340"), 1.0)  # deep coastal slate-jade
    wcol.inputs["B"].default_value = (*hex_lin("#03101e"), 1.0)  # deep Indian Ocean navy
    nt.links.new(d_mr.outputs["Result"], wcol.inputs["Factor"])

    # Gentle distant horizon mist
    hazed_water = add_aerial_haze_mix(
        nt,
        wcol.outputs["Result"],
        (260, 220),
        haze_color=hex_lin("#3d6588"),
        near_m=1800.0,
        far_m=12000.0,
        height_falloff_m=200.0,
        max_haze=0.45,
    )
    nt.links.new(hazed_water, bsdf.inputs["Base Color"])

    # Multi-scale trade-wind swell + crisp cross-chop ripples (prevents milky mirror look!)
    mp1 = nt.nodes.new("ShaderNodeMapping")
    mp1.location = (-680, -140)
    mp1.inputs["Scale"].default_value = (0.032, 0.095, 0.1)
    mp1.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(24.0))
    nt.links.new(pos, mp1.inputs["Vector"])

    swell = nt.nodes.new("ShaderNodeTexNoise")
    swell.location = (-440, -140)
    swell.inputs["Scale"].default_value = 1.0
    swell.inputs["Detail"].default_value = 8.0
    swell.inputs["Roughness"].default_value = 0.62
    nt.links.new(mp1.outputs["Vector"], swell.inputs["Vector"])

    ripples = nt.nodes.new("ShaderNodeTexNoise")
    ripples.location = (-440, -380)
    ripples.inputs["Scale"].default_value = 0.42
    ripples.inputs["Detail"].default_value = 7.0
    ripples.inputs["Roughness"].default_value = 0.66
    nt.links.new(pos, ripples.inputs["Vector"])

    wmix = nt.nodes.new("ShaderNodeMix")
    wmix.data_type = "FLOAT"
    wmix.location = (-160, -240)
    wmix.inputs["Factor"].default_value = 0.46
    nt.links.new(swell.outputs["Fac"], wmix.inputs["A"])
    nt.links.new(ripples.outputs["Fac"], wmix.inputs["B"])

    bump = nt.nodes.new("ShaderNodeBump")
    bump.location = (220, -240)
    bump.inputs["Strength"].default_value = 0.68
    bump.inputs["Distance"].default_value = 1.8
    nt.links.new(wmix.outputs["Result"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    ocean.data.materials.append(mat)

    # 2. Delicate broken white surf foam arc tightly hugging the curved crescent bay
    fbm = bmesh.new()
    segs = 64
    inner_pts = []
    outer_pts = []
    for i in range(segs + 1):
        t = i / segs
        x = -380.0 + 760.0 * t
        bay_dx = x / 410.0
        curve_y = -685.0 + 265.0 * (0.04 + 0.42 * bay_dx * bay_dx) + 8.0 * math.sin(t * 21.0)
        w = 22.0 + 10.0 * math.sin(t * 17.0)
        inner_pts.append(fbm.verts.new((x, curve_y + w * 0.45, 0.24)))
        outer_pts.append(fbm.verts.new((x, curve_y - w * 0.65, 0.16)))
    for i in range(segs):
        fbm.faces.new((inner_pts[i], outer_pts[i], outer_pts[i + 1], inner_pts[i + 1]))
    fmesh = bpy.data.meshes.new("Preview_Surf_Foam_Mesh")
    fbm.to_mesh(fmesh)
    fbm.free()
    fuv = fmesh.uv_layers.new(name="UVMap")
    fv_uv = []
    for poly in fmesh.polygons:
        for li in poly.loop_indices:
            vi = fmesh.loops[li].vertex_index
            co = fmesh.vertices[vi].co
            u = (co.x + 380.0) / 760.0
            v = 1.0 if (vi % 2 == 0) else 0.0
            fv_uv.extend((u, v))
    fuv.data.foreach_set("uv", fv_uv)

    foam_obj = bpy.data.objects.new("Preview_Surf_Foam", fmesh)
    foam_obj.visible_shadow = False
    col.objects.link(foam_obj)
    fmat = bpy.data.materials.new("Mat_Surf_Foam")
    fnt = ensure_node_tree(fmat)
    fnt.nodes.clear()
    fout = fnt.nodes.new("ShaderNodeOutputMaterial")
    fout.location = (640, 0)
    fbsdf = fnt.nodes.new("ShaderNodeBsdfPrincipled")
    fbsdf.location = (320, 0)
    fbsdf.inputs["Base Color"].default_value = (*hex_lin("#dce7ec"), 1.0)
    fbsdf.inputs["Roughness"].default_value = 0.72
    fnt.links.new(fbsdf.outputs["BSDF"], fout.inputs["Surface"])

    ftc = fnt.nodes.new("ShaderNodeTexCoord")
    ftc.location = (-580, 0)
    fnoise = fnt.nodes.new("ShaderNodeTexNoise")
    fnoise.location = (-340, 0)
    fnoise.inputs["Scale"].default_value = 0.075
    fnoise.inputs["Detail"].default_value = 7.0
    fnt.links.new(ftc.outputs["Object"], fnoise.inputs["Vector"])
    framp = fnt.nodes.new("ShaderNodeMapRange")
    framp.location = (-80, 0)
    framp.clamp = True
    framp.inputs["From Min"].default_value = 0.44
    framp.inputs["From Max"].default_value = 0.74
    framp.inputs["To Min"].default_value = 0.0
    framp.inputs["To Max"].default_value = 0.75
    fnt.links.new(fnoise.outputs["Fac"], framp.inputs["Value"])
    fnt.links.new(framp.outputs["Result"], fbsdf.inputs["Alpha"])
    foam_obj.data.materials.append(fmat)

    # 3. Subtle wispy trade-wind mist ribbons hugging mid-altitude remparts & faint caldera vapor
    build_wispy_mist_ribbon(
        "Mist_Rempart_West", (-380, -60, 325), (275, 105, 48), math.radians(28), 0.46, col
    )
    build_wispy_mist_ribbon("Mist_Rempart_East", (405, 10, 345), (260, 96, 44), math.radians(-22), 0.42, col)
    build_wispy_mist_ribbon("Mist_Cirque_Back", (10, 210, 390), (310, 115, 52), math.radians(8), 0.40, col)
    build_wispy_mist_ribbon("Mist_Caldera_Wisp", (135, 315, 650), (165, 82, 60), math.radians(-35), 0.30, col)

    # 4. Golden-late-afternoon tropical Sun (dramatic 18° raking West-Southwest cross-light!)
    sun_elev = math.radians(18.0)
    sun_az = math.radians(-148.0)
    sun_dir = Vector(
        (
            math.cos(sun_elev) * math.cos(sun_az),
            math.cos(sun_elev) * math.sin(sun_az),
            math.sin(sun_elev),
        )
    )
    sun_data = bpy.data.lights.new("Tropical_Sun", type="SUN")
    sun_data.color = (1.0, 0.87, 0.68)
    sun_data.energy = 6.4
    sun_data.angle = math.radians(0.95)
    sun_obj = bpy.data.objects.new("Tropical_Sun", sun_data)
    sun_obj.location = tuple(sun_dir * 2500.0)
    look_at(sun_obj, (0.0, 0.0, 180.0))
    col.objects.link(sun_obj)

    # 5. Physical Multiple-Scattering Sky (calibrated low strength -> rich blue sky, crisp clouds, zero blowout!)
    world = bpy.context.scene.world
    if world is None:
        world = bpy.data.worlds.new("Reunion_World")
        bpy.context.scene.world = world
    wnt = ensure_node_tree(world)
    wnt.nodes.clear()
    wout = wnt.nodes.new("ShaderNodeOutputWorld")
    wout.location = (520, 0)
    bg = wnt.nodes.new("ShaderNodeBackground")
    bg.location = (240, 0)
    bg.inputs["Strength"].default_value = 0.14
    wnt.links.new(bg.outputs["Background"], wout.inputs["Surface"])

    sky = wnt.nodes.new("ShaderNodeTexSky")
    sky.location = (-80, 0)
    sky.sky_type = "MULTIPLE_SCATTERING"
    sky.sun_disc = False
    sky.sun_elevation = sun_elev
    sky.sun_rotation = math.radians(118.0)
    if hasattr(sky, "air_density"):
        sky.air_density = 1.15
    if hasattr(sky, "dust_density"):
        sky.dust_density = 0.85
    if hasattr(sky, "ozone_density"):
        sky.ozone_density = 1.65
    wnt.links.new(sky.outputs["Color"], bg.inputs["Color"])


# ---------------------------------------------------------------------------
# 5. Cameras, EEVEE settings & orchestration
# ---------------------------------------------------------------------------


CAMERA_SPECS = [
    ("Cam_01_Horizon_3500m", "01_horizon_3500m.png", (0.0, -3500.0, 28.0), (0.0, 100.0, 240.0), 24.0),
    ("Cam_02_Coast_1000m", "02_coast_1000m.png", (-260.0, -1350.0, 75.0), (20.0, -40.0, 175.0), 24.0),
    ("Cam_03_Aerial_2200m", "03_aerial_2200m.png", (-1550.0, -1750.0, 820.0), (40.0, 60.0, 190.0), 24.0),
    ("Cam_04_EntryGorge_450m", "04_entry_gorge_450m.png", (0.0, -780.0, 42.0), (0.0, 200.0, 145.0), 22.0),
]

DETAIL_CAM_SPEC = (
    "Cam_05_Detail_CliffBay",
    "05_detail_cliff_bay.png",
    (-155.0, -790.0, 56.0),
    (-410.0, -480.0, 82.0),
    28.0,
)


def setup_cameras(col: bpy.types.Collection) -> list[tuple[bpy.types.Object, str]]:
    """Create and aim preview cameras from configured camera specs."""
    cams = []
    for cam_name, filename, pos, aim, lens in [*CAMERA_SPECS, DETAIL_CAM_SPEC]:
        cdata = bpy.data.cameras.new(cam_name)
        cdata.lens = lens
        cdata.clip_start = 1.0
        cdata.clip_end = 60000.0
        cobj = bpy.data.objects.new(cam_name, cdata)
        cobj.location = pos
        look_at(cobj, aim)
        col.objects.link(cobj)
        cams.append((cobj, filename))
    return cams


def configure_eevee(scene: bpy.types.Scene) -> None:
    """Configure EEVEE render settings and color management."""
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 960
    scene.render.resolution_y = 540
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    if hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = 16
    if hasattr(scene.eevee, "use_raytracing"):
        scene.eevee.use_raytracing = False
    if hasattr(scene.eevee, "shadow_ray_count"):
        scene.eevee.shadow_ray_count = 2
    if hasattr(scene.eevee, "shadow_step_count"):
        scene.eevee.shadow_step_count = 6
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except (AttributeError, RuntimeError, TypeError, ValueError):
        scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = -0.30


def configure_viewports() -> None:
    """Configure 3D viewport clip distance and material shading."""
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                for space in area.spaces:
                    if space.type == "VIEW_3D":
                        space.clip_end = 60000.0
                        space.shading.type = "MATERIAL"


def save_rgba_array_to_webp(
    arr: np.ndarray,
    png_path: Path,
    webp_path: Path,
    quality: int = 88,
    exact: bool = False,
    lossless: bool = False,
) -> int:
    """Writes float32 RGBA array [H, W, 4] (row 0 = bottom Blender -Y) via Blender Image -> cwebp."""
    import shutil
    import subprocess

    h, w, _ = arr.shape
    img = bpy.data.images.new(name=png_path.stem, width=w, height=h, alpha=True, float_buffer=False)
    img.colorspace_settings.name = "Non-Color"
    # Linear raw bytes packed into Blender pixels (flip_y=False in Three.js matches glTF UV v_gltf = 1 - v_blender!)
    img.pixels.foreach_set(np.clip(arr, 0.0, 1.0).astype(np.float32).ravel())
    img.filepath_raw = str(png_path)
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)

    cwebp_bin = shutil.which("cwebp")
    if cwebp_bin:
        cmd = [cwebp_bin, "-quiet"]
        if lossless:
            cmd.extend(["-lossless", "-z", "6"])
        else:
            cmd.extend(["-q", str(quality), "-alpha_q", "96", "-m", "4"])
        if exact:
            cmd.append("-exact")
        cmd.extend([str(png_path), "-o", str(webp_path)])
        subprocess.run(cmd, check=True)
        return webp_path.stat().st_size
    shutil.copy2(png_path, webp_path.with_suffix(".png"))
    return png_path.stat().st_size


def bake_fast_numpy_maps(root: Path, out_dir: Path, map_n: int = 1024) -> dict:
    """Fast vectorized NumPy bake (< 3 s) of 1024² normal (Three.js Y-up) & RGBA TerrainMask WebPs."""
    t0 = time.perf_counter()
    hf_hi = generate_reunion_heightfield(map_n)
    tex_dir = root / "assets" / "studio" / "textures"
    tex_dir.mkdir(parents=True, exist_ok=True)

    # Normal map in Three.js Y-up object space: (nx_t, ny_t, nz_t) -> [0, 1]
    norm_rgba = np.ones((map_n, map_n, 4), dtype=np.float32)
    norm_rgba[..., 0] = hf_hi["nx_t"] * 0.5 + 0.5
    norm_rgba[..., 1] = hf_hi["ny_t"] * 0.5 + 0.5
    norm_rgba[..., 2] = hf_hi["nz_t"] * 0.5 + 0.5

    # RGBA Mask: R=rainforest, G=volcanic beach sand, B=wet sand / shallow reef shelf, A=ravine crevice AO
    mask_rgba = np.empty((map_n, map_n, 4), dtype=np.float32)
    mask_rgba[..., 0] = hf_hi["mask_foliage"]
    mask_rgba[..., 1] = hf_hi["mask_bay"]
    mask_rgba[..., 2] = hf_hi["mask_wet_shelf"]
    mask_rgba[..., 3] = hf_hi["mask_ao"]

    # 16-bit lossless RG8 heightmap: R=hi byte, G=lo byte, domain [-32.0, +620.0] m
    h_min = -32.0
    h_max = 620.0
    h_norm = np.clip((hf_hi["Z"] - h_min) / (h_max - h_min), 0.0, 1.0)
    u16 = np.round(h_norm * 65535.0).astype(np.uint16)
    height_rgba = np.zeros((map_n, map_n, 4), dtype=np.float32)
    height_rgba[..., 0] = (u16 >> 8).astype(np.float32) / 255.0
    height_rgba[..., 1] = (u16 & 255).astype(np.float32) / 255.0
    height_rgba[..., 3] = 1.0

    norm_png = out_dir / "s4_island_normal.png"
    mask_png = out_dir / "s4_island_mask.png"
    height_png = out_dir / "s4_island_height.png"
    norm_webp = tex_dir / "s4_island_normal.webp"
    mask_webp = tex_dir / "s4_island_mask.webp"
    height_webp = tex_dir / "s4_island_height.webp"

    norm_bytes = save_rgba_array_to_webp(norm_rgba, norm_png, norm_webp, exact=True, lossless=True)
    mask_bytes = save_rgba_array_to_webp(mask_rgba, mask_png, mask_webp, exact=True, lossless=True)
    height_bytes = save_rgba_array_to_webp(height_rgba, height_png, height_webp, exact=True, lossless=True)

    # Sample centerline terrain profile along X=0 (for guaranteed clip-free Three.js corridor spline!)
    mid_ix = map_n // 2
    profile = []
    for y_b in [-825, -775, -725, -675, -625, -575, -525, -475, -400, -300, -200, -100, 0, 100, 200, 300]:
        iy = round((y_b + HALF_Y) / (2.0 * HALF_Y) * (map_n - 1))
        iy = max(0, min(map_n - 1, iy))
        # Local Three.js z = -y_b
        profile.append(
            {
                "y_blender": y_b,
                "z_three_local": -y_b,
                "h_m": round(float(hf_hi["Z"][iy, mid_ix]), 2),
                "beach_g": round(float(hf_hi["mask_bay"][iy, mid_ix]), 2),
                "wet_b": round(float(hf_hi["mask_wet_shelf"][iy, mid_ix]), 2),
                "forest_r": round(float(hf_hi["mask_foliage"][iy, mid_ix]), 2),
            }
        )

    beach_px = int(np.sum(hf_hi["mask_bay"] > 0.5))
    beach_area_m2 = beach_px * ((2.0 * HALF_X / map_n) * (2.0 * HALF_Y / map_n))
    return {
        "map_size": map_n,
        "bake_time_s": round(time.perf_counter() - t0, 2),
        "normal_webp": str(norm_webp),
        "normal_bytes": norm_bytes,
        "mask_webp": str(mask_webp),
        "mask_bytes": mask_bytes,
        "height_webp": str(height_webp),
        "height_bytes": height_bytes,
        "h_min": h_min,
        "h_max": h_max,
        "beach_area_m2": round(beach_area_m2, 0),
        "beach_center_profile": profile,
    }


def parse_args() -> argparse.Namespace:
    """Parse CLI arguments passed after the Blender separator."""
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=os.getcwd())
    parser.add_argument("--out-dir", default="")
    parser.add_argument("--skip-renders", action="store_true")
    parser.add_argument("--map-size", type=int, default=1024)
    return parser.parse_args(argv)


def main() -> None:
    """Generate the Sector 04 volcanic island scene, textures, GLB, and previews."""
    t0 = time.perf_counter()
    args = parse_args()
    root = Path(args.root).resolve()
    out_dir = Path(args.out_dir).resolve() if args.out_dir else root / ".cache" / "studio" / "s4_island_proto"
    out_dir.mkdir(parents=True, exist_ok=True)
    blend_path = root / "assets-src" / "blender" / "scenery" / "s4_volcanic_island.blend"
    blend_path.parent.mkdir(parents=True, exist_ok=True)
    glb_dir = root / "assets" / "studio" / "meshes"
    glb_dir.mkdir(parents=True, exist_ok=True)
    glb_path = glb_dir / "s4_island_macro.glb"

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0

    col_master = ensure_collection("Island_Master")
    col_lod0 = ensure_collection("Export_LOD0")
    col_chunks = ensure_collection("Export_Chunks")
    col_outcrops = ensure_collection("Coastal_Outcrops")
    col_env = ensure_collection("Preview_Env")

    # Hide export collections from rendering so master high-res renders cleanly
    col_lod0.hide_render = True
    col_lod0.hide_viewport = True
    col_chunks.hide_render = True
    col_chunks.hide_viewport = True

    t_hf = time.perf_counter()
    hf = generate_reunion_heightfield(GRID_N)
    hf_time = round(time.perf_counter() - t_hf, 2)

    master_obj, lod_obj, mesh_audit = build_island_meshes(hf, col_master, col_lod0)
    mat_island, mat_rock = build_island_photoreal_material(root, blend_path.parent)
    master_obj.data.materials.append(mat_island)
    lod_obj.data.materials.append(mat_island)

    chunk_objs, chunk_audit = build_chunked_export_meshes(hf, col_chunks, mat_island)
    mesh_audit["chunked_export"] = chunk_audit

    outcrop_tris = build_coastal_basalt_outcrops(hf, col_outcrops, mat_rock)
    build_preview_env(col_env)
    cams = setup_cameras(col_env)
    scene.camera = cams[0][0]

    configure_eevee(scene)
    configure_viewports()

    # Fast NumPy 1024² normal + RGBA mask WebP bake (exact Three.js Y-up coords!)
    bake_stats = bake_fast_numpy_maps(root, out_dir, map_n=args.map_size)

    # Save lean .blend (relative texture links -> zero machine-local paths)
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    blend_bytes = blend_path.stat().st_size

    # Export 2-tier chunked GLB (S4_Island_LOD_Far + 16 S4_Chunk_r*_c* with global smooth normals & skirts)
    col_chunks.hide_viewport = False
    bpy.ops.object.select_all(action="DESELECT")
    for obj in chunk_objs:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=str(glb_path),
        use_selection=True,
        export_format="GLB",
        export_apply=True,
        export_normals=True,
        export_materials="PLACEHOLDER",
        export_draco_mesh_compression_enable=False,
    )
    col_chunks.hide_viewport = True
    glb_bytes = glb_path.stat().st_size

    # Optional EEVEE renders (skipped in fast WebGL2 iteration mode)
    render_times = {}
    render_total = 0.0
    if not args.skip_renders:
        t_ren0 = time.perf_counter()
        for cobj, filename in cams:
            tc0 = time.perf_counter()
            scene.camera = cobj
            scene.render.filepath = str(out_dir / filename)
            bpy.ops.render.render(write_still=True)
            render_times[filename] = round(time.perf_counter() - tc0, 2)
        render_total = round(time.perf_counter() - t_ren0, 2)

    stats = {
        "blend_path": str(blend_path),
        "blend_bytes": blend_bytes,
        "glb_path": str(glb_path),
        "glb_bytes": glb_bytes,
        "heightfield_time_s": hf_time,
        "bake": bake_stats,
        "mesh_audit": mesh_audit,
        "coastal_outcrop_tris": outcrop_tris,
        "render_times_s": render_times,
        "render_total_s": render_total,
        "total_time_s": round(time.perf_counter() - t0, 2),
    }
    stats_path = out_dir / "stats.json"
    stats_path.write_text(json.dumps(stats, indent=2), encoding="utf-8")
    print("S4_ISLAND_V3_DONE", json.dumps(stats))


if __name__ == "__main__":
    main()
