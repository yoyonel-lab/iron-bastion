#!/usr/bin/env python3
"""Exact pixel-level oracle: RMSE, PSNR, 8x8 windowed SSIM, max delta, diff-map, side-by-side PNG."""
import json
import math
import sys
from pathlib import Path
from PIL import Image, ImageDraw


def compute_ssim_windowed(luma_a, luma_b, w, h, block=8):
    c1 = (0.01 * 255.0) ** 2
    c2 = (0.03 * 255.0) ** 2
    total = 0.0
    count = 0
    for by in range(0, h - block + 1, block):
        for bx in range(0, w - block + 1, block):
            sa = sb = saa = sbb = sab = 0.0
            n = block * block
            for dy in range(block):
                row = (by + dy) * w + bx
                for dx in range(block):
                    a = luma_a[row + dx]
                    b = luma_b[row + dx]
                    sa += a
                    sb += b
                    saa += a * a
                    sbb += b * b
                    sab += a * b
            ma = sa / n
            mb = sb / n
            va = max(0.0, saa / n - ma * ma)
            vb = max(0.0, sbb / n - mb * mb)
            cov = sab / n - ma * mb
            num = (2.0 * ma * mb + c1) * (2.0 * cov + c2)
            den = (ma * ma + mb * mb + c1) * (va + vb + c2)
            total += num / den if den > 0 else 1.0
            count += 1
    return total / count if count > 0 else 1.0


def compare_pair(live_path, replay_path, diff_out, side_out, label):
    im_a = Image.open(live_path).convert("RGB")
    im_b = Image.open(replay_path).convert("RGB")
    size_match = im_a.size == im_b.size
    if not size_match:
        im_b = im_b.resize(im_a.size, Image.Resampling.BILINEAR)
    w, h = im_a.size
    ba = im_a.tobytes()
    bb = im_b.tobytes()
    n_pix = w * h
    n_chan = n_pix * 3

    sq_sum = 0.0
    max_delta = 0
    changed_gt0 = 0
    changed_gt2 = 0
    diff_bytes = bytearray(n_chan)
    luma_a = [0.0] * n_pix
    luma_b = [0.0] * n_pix

    for i in range(n_pix):
        o = i * 3
        ar, ag, ab = ba[o], ba[o + 1], ba[o + 2]
        br, bg, bb_ = bb[o], bb[o + 1], bb[o + 2]
        dr = abs(ar - br)
        dg = abs(ag - bg)
        db = abs(ab - bb_)
        sq_sum += dr * dr + dg * dg + db * db
        m = dr if dr >= dg and dr >= db else (dg if dg >= db else db)
        if m > max_delta:
            max_delta = m
        if m > 0:
            changed_gt0 += 1
        if m > 2:
            changed_gt2 += 1
        # 10x amplified diff map (green-yellow-red energy)
        diff_bytes[o] = min(255, m * 12)
        diff_bytes[o + 1] = min(255, dr * 4 + dg * 8)
        diff_bytes[o + 2] = min(255, db * 10)
        luma_a[i] = 0.299 * ar + 0.587 * ag + 0.114 * ab
        luma_b[i] = 0.299 * br + 0.587 * bg + 0.114 * bb_

    rmse = math.sqrt(sq_sum / n_chan)
    psnr = 99.99 if rmse == 0.0 else 20.0 * math.log10(255.0 / rmse)
    ssim = compute_ssim_windowed(luma_a, luma_b, w, h, 8)

    im_diff = Image.frombytes("RGB", (w, h), bytes(diff_bytes))
    im_diff.save(diff_out)

    # Side-by-side: LIVE | REPLAY | DIFF x12 (downscaled cleanly to 3x 640x360 = 1920x388)
    tw = min(640, w)
    th = max(1, round(h * (tw / w)))
    header_h = 28
    canvas = Image.new("RGB", (tw * 3, th + header_h), (12, 16, 24))
    canvas.paste(im_a.resize((tw, th), Image.Resampling.LANCZOS), (0, header_h))
    canvas.paste(im_b.resize((tw, th), Image.Resampling.LANCZOS), (tw, header_h))
    canvas.paste(im_diff.resize((tw, th), Image.Resampling.LANCZOS), (tw * 2, header_h))
    draw = ImageDraw.Draw(canvas)
    draw.text((8, 6), f"{label} | LIVE ({w}x{h})", fill=(100, 240, 180))
    draw.text((tw + 8, 6), f"REPLAY | RMSE={rmse:.4f} SSIM={ssim:.6f}", fill=(120, 210, 255))
    draw.text((tw * 2 + 8, 6), f"DIFF x12 | max={max_delta} >2:{(changed_gt2/n_pix*100):.3f}%", fill=(255, 160, 100))
    canvas.save(side_out)

    return {
        "label": label,
        "width": w,
        "height": h,
        "sizeMatch": size_match,
        "rmse": round(rmse, 6),
        "psnr": round(psnr, 3),
        "ssim": round(ssim, 6),
        "maxDelta": int(max_delta),
        "changedPctGt0": round((changed_gt0 / n_pix) * 100.0, 4),
        "changedPctGt2": round((changed_gt2 / n_pix) * 100.0, 4),
        "diffPng": str(diff_out),
        "sideBySidePng": str(side_out),
    }


def main():
    spec_path = Path(sys.argv[1])
    pairs = json.loads(spec_path.read_text(encoding="utf-8"))
    results = []
    for p in pairs:
        results.append(
            compare_pair(
                p["livePng"],
                p["replayPng"],
                p["diffPng"],
                p["sideBySidePng"],
                p["label"],
            )
        )
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
