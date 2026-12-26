"""Render S1/S2/S3 Iron Bastion Biome Studio scene in Cycles Path-Traced GI HQ (headless).

Usage (via Taskfile):
  task blender:biome:render BIOME=amazon SAMPLES=64 RES_X=1280 RES_Y=720
"""

import argparse
import json
import os
import sys
import tempfile
import time

import bpy

ALLOWED_BIOMES = ("ocean", "canyon", "amazon")


def _parse_args(argv):
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Iron Bastion Biome Cycles HQ Render")
    parser.add_argument("--repo-root", required=True)
    parser.add_argument("--biome", default="amazon", choices=ALLOWED_BIOMES)
    parser.add_argument("--samples", type=int, default=64)
    parser.add_argument("--res-x", type=int, default=1280)
    parser.add_argument("--res-y", type=int, default=720)
    parser.add_argument("--out", required=True)
    return parser.parse_args(argv)


def _confine_output_path(repo_root, raw_out):
    real_root = os.path.realpath(repo_root)
    real_tmp = os.path.realpath(tempfile.gettempdir())
    resolved = os.path.realpath(os.path.abspath(raw_out))
    allowed = (real_root, real_tmp)
    if not any(resolved == base or resolved.startswith(base + os.sep) for base in allowed):
        raise ValueError(f"Output path outside repo root or tempdir: {raw_out}")
    return resolved


def main():
    """Load target S1/S2/S3 biome, configure Cycles HQ, and render still PNG."""
    args = _parse_args(sys.argv)
    repo_root = os.path.realpath(args.repo_root)
    out_path = _confine_output_path(repo_root, args.out)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)

    blender_dir = os.path.join(repo_root, "blender")
    if blender_dir not in sys.path:
        sys.path.insert(0, blender_dir)

    import iron_bastion_studio

    iron_bastion_studio.register()
    scene = bpy.context.scene
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

    scene.ib_asset_repo_root = repo_root
    if hasattr(scene, "ib_level_repo_root"):
        scene.ib_level_repo_root = repo_root
    scene.ib_biome_key = args.biome
    scene.ib_biome_labo_stage = True

    ok, msg = iron_bastion_studio.ops_biome.load_biome_json_into_scene(scene, args.biome, repo_root)
    if not ok:
        raise RuntimeError(f"Failed to load biome {args.biome}: {msg}")

    iron_bastion_studio.biome_preview_stage.ensure_labo_camera(scene, activate_viewport=False)
    cfg = iron_bastion_studio.biome_preview_stage.configure_cycles_hq(
        scene, samples=args.samples, res_x=args.res_x, res_y=args.res_y
    )
    scene.render.filepath = out_path

    t0 = time.perf_counter()
    bpy.ops.render.render(write_still=True)
    elapsed_s = round(time.perf_counter() - t0, 2)

    if not os.path.isfile(out_path) or os.path.getsize(out_path) == 0:
        raise RuntimeError(f"Cycles render produced empty or missing file: {out_path}")

    print(
        "[biome-render] "
        + json.dumps(
            {
                "biome": args.biome,
                "out": out_path,
                "bytes": os.path.getsize(out_path),
                "samples": cfg["samples"],
                "transparent_max_bounces": cfg["transparent_max_bounces"],
                "res": list(cfg["res"]),
                "elapsed_s": elapsed_s,
            }
        ),
        flush=True,
    )


if __name__ == "__main__":
    main()
