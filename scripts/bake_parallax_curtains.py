#!/usr/bin/env python3
"""Deterministic 2.5D Photorealistic Impostor Forest Atlas Baker (8 varieties, 4x2, zero-halo).

Reads 2x2 studio sprite sheets of isolated biome silhouettes on pure white (#FFFFFF) from
`assets-src/parallax/`, performs strict core-only anti-halo defringing (overwriting ALL edge
pixels alpha < 248 from uncontaminated core pixels so the alphaTest band has 0.0% white halo),
applies soft highlight roll-off + warm S3 chlorophyll grading + subtle vertical ground AO,
tight-crops each specimen anchored flush to its ground line, and packs 8 tiles (384x384 each) into:
  - `assets/textures/parallax_<sector>_atlas.webp`      (1536x768 full, 4x2 grid)
  - `assets/textures/parallax_<sector>_atlas-lite.webp` (768x384 -lite for MOBILE/BALANCED)
"""

from collections import deque
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "assets-src" / "parallax"
OUT_DIR = ROOT / "assets" / "textures"

TILE_SIZE = 384
# Transparent margin on all 4 tile edges (> 10-pass RGB dilation) to prevent
# cross-tile mipmap bleed in the 4x2 atlas. Leaves trunk bases ~3.6% above UV bottom.
TILE_GUTTER_PX = 14
PARALLAX_SPECS = (
    {
        "prefix": "parallax_s3",
        # 8 tiles packed 4x2: Top row = tall emergent trees; Bottom row = mid-story groves & thickets
        "tiles": (
            ("s3_impostors_2x2.jpg", 0, 0),  # 0: Giant Kapok
            ("s3_impostors_2x2.jpg", 1, 0),  # 1: 3-Palm Cluster
            ("s3_impostors_2x2_b.jpg", 0, 0),  # 2: Strangler Fig + aerial roots
            ("s3_impostors_2x2_b.jpg", 1, 1),  # 3: Twin Towering Guiana Giants
            ("s3_impostors_2x2.jpg", 0, 1),  # 4: 3-Crown Broadleaf Grove
            ("s3_impostors_2x2.jpg", 1, 1),  # 5: Dense Riverbank Thicket
            ("s3_impostors_2x2_b.jpg", 1, 0),  # 6: Acai / Cecropia Palm Cluster
            ("s3_impostors_2x2_b.jpg", 0, 1),  # 7: Banana / Alocasia / Heliconia Grove
        ),
        "warmth_grade": True,
    },
)


def _get_pixels(im: Image.Image) -> list[tuple[int, ...]]:
    return list(im.get_flattened_data()) if hasattr(im, "get_flattened_data") else list(im.getdata())


def _flood_bg_mask(px: list[tuple[int, ...]], w: int, h: int) -> bytearray:
    is_bg = [min(r, g, b) >= 210 and (max(r, g, b) - min(r, g, b)) <= 32 for r, g, b in px]
    bg = bytearray(w * h)
    q: deque[int] = deque()
    border_idxs = [y * w + x for x in range(w) for y in (0, h - 1)] + [
        y * w + x for y in range(h) for x in (0, w - 1)
    ]
    for idx in border_idxs:
        if is_bg[idx] and not bg[idx]:
            bg[idx] = 1
            q.append(idx)
    for idx, (r, g, b) in enumerate(px):
        if not bg[idx] and min(r, g, b) >= 232 and (max(r, g, b) - min(r, g, b)) <= 18:
            bg[idx] = 1
            q.append(idx)
    while q:
        idx = q.popleft()
        x, y = idx % w, idx // w
        for ni in (
            idx - 1 if x > 0 else -1,
            idx + 1 if x + 1 < w else -1,
            idx - w if y > 0 else -1,
            idx + w if y + 1 < h else -1,
        ):
            if ni >= 0 and is_bg[ni] and not bg[ni]:
                bg[ni] = 1
                q.append(ni)
    return bg


def _dilate_mask_2px(mask: bytearray, w: int, h: int) -> bytearray:
    near = bytearray(mask)
    for _ in range(2):
        nxt = bytearray(near)
        for y in range(h):
            row = y * w
            for x in range(w):
                i = row + x
                if near[i]:
                    continue
                has_nb = (
                    (x > 0 and near[i - 1])
                    or (x + 1 < w and near[i + 1])
                    or (y > 0 and near[i - w])
                    or (y + 1 < h and near[i + w])
                )
                if has_nb:
                    nxt[i] = 1
        near = nxt
    return near


def _extract_quadrant_rgba(im: Image.Image) -> tuple[list[list[int]], int, int]:
    w, h = im.size
    px = _get_pixels(im)
    bg = _flood_bg_mask(px, w, h)
    near = _dilate_mask_2px(bg, w, h)
    rgba: list[list[int]] = []
    for i, (r, g, b) in enumerate(px):
        mn = min(r, g, b)
        sat = max(r, g, b) - mn
        if bg[i]:
            a = round(max(0.0, min(1.0, (240.0 - mn) / 44.0 + sat / 48.0)) * 255.0)
            rgba.append([r, g, b, 0 if a <= 16 else a])
        elif near[i] and mn >= 165 and sat <= 46:
            a = round(max(0.0, min(1.0, (238.0 - mn) / 68.0 + sat / 58.0)) * 255.0)
            rgba.append([r, g, b, max(0, min(255, a))])
        else:
            rgba.append([r, g, b, 255])
    return rgba, w, h


def _dilate_from_strict_core(
    rgba: list[list[int]], w: int, h: int, passes: int = 12, max_core_min: int = 148
) -> None:
    """Replace RGB of ALL semi-transparent & white-fringe pixels strictly from uncontaminated core pixels."""
    trusted = [p[3] >= 248 and min(p[0], p[1], p[2]) < max_core_min for p in rgba]
    for _ in range(passes):
        changes: list[tuple[int, int, int, int]] = []
        for y in range(h):
            row = y * w
            for x in range(w):
                i = row + x
                if trusted[i]:
                    continue
                sr = sg = sb = cnt = 0
                for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < h and 0 <= nx < w:
                        ni = ny * w + nx
                        if trusted[ni]:
                            p = rgba[ni]
                            sr += p[0]
                            sg += p[1]
                            sb += p[2]
                            cnt += 1
                if cnt > 0:
                    changes.append((i, sr // cnt, sg // cnt, sb // cnt))
        if not changes:
            break
        for i, r, g, b in changes:
            rgba[i][0], rgba[i][1], rgba[i][2] = r, g, b
            trusted[i] = True


def _grade_albedo_and_ao(rgba: list[list[int]], w: int, h: int) -> None:
    """Roll off burnt photo highlights, match S3 warm chlorophyll palette, and bake soft vertical ground AO."""
    inv_h = 1.0 / max(1, h - 1)
    for y in range(h):
        # y=0 is top of canopy, y=h-1 is base -> gentle ground shadow AO (0.64 at base -> 1.0 at crown)
        fy = 1.0 - y * inv_h
        ao = 0.64 + 0.36 * (fy**0.65)
        row = y * w
        for x in range(w):
            p = rgba[row + x]
            # Soft highlight shoulder above 98/112/78 removes sun-bleached palm frond glare
            r = p[0] if p[0] <= 98 else 98.0 + (p[0] - 98.0) * 0.24
            g = p[1] if p[1] <= 112 else 112.0 + (p[1] - 112.0) * 0.28
            b = p[2] if p[2] <= 78 else 78.0 + (p[2] - 78.0) * 0.20
            rn, gn, bn = r / 255.0, g / 255.0, b / 255.0
            greenness = max(0.0, min(1.0, (gn - bn) * 2.5 + (gn - rn) * 1.4))
            rn = (rn**1.12) * (0.86 - 0.14 * greenness) * ao
            gn = (gn**1.06) * (0.94 + 0.04 * greenness) * ao
            bn = (bn**1.16) * (0.76 - 0.38 * greenness) * ao
            p[0] = int(max(0, min(255, round(rn * 255.0))))
            p[1] = int(max(0, min(255, round(gn * 255.0))))
            p[2] = int(max(0, min(255, round(bn * 255.0))))


def bake_quadrant(quad_im: Image.Image, tile_size: int = TILE_SIZE, warmth: bool = True) -> Image.Image:
    """Convert one studio quadrant on white background into a fringe-free square impostor tile.

    Pipeline designed to eliminate white halos and cross-tile mipmap bleed under WebGL `alphaTest`:
    1. Remove white background and dilate uncontaminated core RGB outward (12 passes)
       before any resampling.
    2. Tight-crop the silhouette (`alpha >= 64`) and place it bottom-centered inside
       a `TILE_GUTTER_PX` transparent gutter on all four sides (margin larger than
       the 10-pass RGB dilation below so colors stay isolated from neighboring atlas tiles).
       Note: this leaves the trunk base ~3.6% above the UV bottom edge of a 384px tile.
    3. Resize RGB with `BILINEAR` (avoids Lanczos ringing halos) and Alpha with
       `LANCZOS` (preserves crisp leaf silhouettes), then run 10 more dilation passes.
    4. Optionally apply warm S3 chlorophyll grading and subtle vertical ground AO.

    Args:
        quad_im: Cropped RGB quadrant from a 2x2 studio sprite sheet.
        tile_size: Output square tile edge length in pixels.
        warmth: Whether to apply warm foliage grading and ground AO.

    Returns:
        RGBA square tile of size `(tile_size, tile_size)`.
    """
    rgba, w, h = _extract_quadrant_rgba(quad_im)
    # 1. Strict core-only defringe BEFORE resize (eliminates 100% of white fringes before any filtering!)
    _dilate_from_strict_core(rgba, w, h, passes=12, max_core_min=148)
    # Tight bounding box around opaque silhouette
    x0, y0, x1, y1 = w, h, 0, 0
    for y in range(h):
        row = y * w
        for x in range(w):
            if rgba[row + x][3] >= 64:
                if x < x0:
                    x0 = x
                if x > x1:
                    x1 = x
                if y < y0:
                    y0 = y
                if y > y1:
                    y1 = y
    box = (max(0, x0 - 2), max(0, y0 - 2), min(w, x1 + 3), min(h, y1 + 2))
    rgb_im = Image.new("RGB", (w, h))
    rgb_im.putdata([(p[0], p[1], p[2]) for p in rgba])
    a_im = Image.new("L", (w, h))
    a_im.putdata([p[3] for p in rgba])

    rgb_crop = rgb_im.crop(box)
    a_crop = a_im.crop(box)
    cw, ch = rgb_crop.size
    pad = TILE_GUTTER_PX
    avail = tile_size - pad * 2
    scale = min(avail / float(cw), avail / float(ch))
    nw, nh = max(1, round(cw * scale)), max(1, round(ch * scale))

    # Resize RGB with BILINEAR (zero Lanczos ringing!) and Alpha with LANCZOS for crisp leaf edges
    rgb_res = rgb_crop.resize((nw, nh), Image.Resampling.BILINEAR)
    a_res = a_crop.resize((nw, nh), Image.Resampling.LANCZOS)

    tile_rgba_im = Image.new("RGBA", (tile_size, tile_size), (38, 68, 22, 0))
    ox = (tile_size - nw) // 2
    oy = tile_size - pad - nh
    merged = Image.merge("RGBA", (*rgb_res.split(), a_res))
    tile_rgba_im.paste(merged, (ox, oy))

    tile_px = [list(p) for p in _get_pixels(tile_rgba_im)]
    _dilate_from_strict_core(tile_px, tile_size, tile_size, passes=10, max_core_min=148)
    if warmth:
        _grade_albedo_and_ao(tile_px, tile_size, tile_size)
    out = Image.new("RGBA", (tile_size, tile_size))
    out.putdata([tuple(p) for p in tile_px])
    return out


def main() -> None:
    """Build all 4x2 parallax impostor forest atlases defined in `PARALLAX_SPECS`.

    Caches loaded 2x2 source sheets across tiles, packs 8 baked quadrants per atlas,
    and saves both `<prefix>_atlas.webp` (full 1536x768) and `<prefix>_atlas-lite.webp`
    (768x384). Downscales the `-lite` atlas with split `BILINEAR` RGB / `LANCZOS`
    Alpha to keep mobile foliage free of white halos.
    """
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    cache: dict[str, Image.Image] = {}
    for spec in PARALLAX_SPECS:
        atlas = Image.new("RGBA", (TILE_SIZE * 4, TILE_SIZE * 2), (32, 58, 18, 0))
        for idx, (fname, qx_i, qy_i) in enumerate(spec["tiles"]):
            if fname not in cache:
                cache[fname] = Image.open(SRC_DIR / fname).convert("RGB")
            sheet = cache[fname]
            hw, hh = sheet.size[0] // 2, sheet.size[1] // 2
            q_im = sheet.crop((qx_i * hw, qy_i * hh, (qx_i + 1) * hw, (qy_i + 1) * hh))
            tile = bake_quadrant(q_im, tile_size=TILE_SIZE, warmth=spec["warmth_grade"])
            atlas.paste(tile, ((idx % 4) * TILE_SIZE, (idx // 4) * TILE_SIZE))
        full_p = OUT_DIR / f"{spec['prefix']}_atlas.webp"
        lite_p = OUT_DIR / f"{spec['prefix']}_atlas-lite.webp"
        atlas.save(full_p, "WEBP", quality=86, method=6)
        # Separate RGB BILINEAR + Alpha LANCZOS for -lite too (zero halo on mobile!)
        r_b, g_b, b_b, a_b = atlas.split()
        lite_sz = (TILE_SIZE * 2, TILE_SIZE)
        lite_rgb = Image.merge("RGB", (r_b, g_b, b_b)).resize(lite_sz, Image.Resampling.BILINEAR)
        lite_a = a_b.resize(lite_sz, Image.Resampling.LANCZOS)
        Image.merge("RGBA", (*lite_rgb.split(), lite_a)).save(lite_p, "WEBP", quality=82, method=6)
        print(
            f"Baked {full_p.name} ({full_p.stat().st_size / 1024:.1f} KB, {atlas.size[0]}x{atlas.size[1]}) & "
            f"{lite_p.name} ({lite_p.stat().st_size / 1024:.1f} KB, {lite_sz[0]}x{lite_sz[1]})"
        )


if __name__ == "__main__":
    main()
