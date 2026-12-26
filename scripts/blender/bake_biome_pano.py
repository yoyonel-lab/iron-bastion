"""Blender 5.3.0 Headless 360° Equirectangular Biome Panorama Baker (Phase 3 #229).

Builds a real 3D Blender Cycles volcanic/biome ridge silhouette scene (overlapping jagged basalt
caldera mountains with subtle glowing lava rim vents + atmospheric depth haze) and a seamless
360° dual-band fBm volumetric cloud sky panorama:
  1. `<cache_dir>/<biome>_horizon.png` (`1024x256`, RGBA equirectangular 360° horizon band)
  2. `<cache_dir>/<biome>_clouds.png`  (`1024x512`, RGBA dual-band 360° cloud sky: top=far, bottom=mid)
"""

import argparse
import json
import math
import os
import re
import sys

import bpy

BIOME_KEY_RE = re.compile(r"^[a-z][a-z0-9_-]{1,23}$")


def parse_args():
    """Parse CLI arguments passed after Blender's `--` separator."""
    argv = sys.argv
    argv = argv[argv.index("--") + 1 :] if "--" in argv else []
    p = argparse.ArgumentParser(description="Bake 360° Blender biome panoramas")
    p.add_argument("--biome", default="ocean", help="Biome key in assets/studio/biomes/<key>.json")
    p.add_argument("--root", required=True, help="Absolute repository root")
    p.add_argument(
        "--out-dir", default="", help="Intermediate PNG directory (default: .cache/studio/bake_pano)"
    )
    p.add_argument("--samples", type=int, default=8, help="Cycles CPU samples")
    return p.parse_args(argv)


def _clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _make_basalt_material(name, base_rgba, glow_strength=0.0):
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = base_rgba
    bsdf.inputs["Roughness"].default_value = 0.92
    if glow_strength > 0.0 and "Emission Color" in bsdf.inputs:
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 0.08
        noise.inputs["Detail"].default_value = 5.0
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.52
        ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
        ramp.color_ramp.elements[1].position = 0.78
        ramp.color_ramp.elements[1].color = (1.0, 0.22, 0.03, 1.0)
        nt.links.new(tc.outputs["Object"], noise.inputs["Vector"])
        nt.links.new(tc.outputs["Object"], sep.inputs["Vector"])
        nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = glow_strength
    nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])
    return mat


def _build_volcanic_horizon_scene(scene, biome_doc):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 2
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 256
    scene.render.resolution_percentage = 100

    cam_data = bpy.data.cameras.new("IB_Pano_Cam")
    cam_data.type = "PANO"
    if hasattr(cam_data, "panorama_type"):
        cam_data.panorama_type = "EQUIRECTANGULAR"
    elif hasattr(cam_data, "cycles"):
        cam_data.cycles.panorama_type = "EQUIRECTANGULAR"
    cam_data.latitude_min = math.radians(-2.0)
    cam_data.latitude_max = math.radians(20.0)
    cam_data.longitude_min = -math.pi
    cam_data.longitude_max = math.pi
    cam_obj = bpy.data.objects.new("IB_Pano_Cam", cam_data)
    cam_obj.location = (0.0, 0.0, 3.0)
    cam_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    lig = biome_doc.get("lighting", {})
    sun_hex = int(lig.get("sun", 0xFF8C42))
    sun_rgb = (((sun_hex >> 16) & 255) / 255.0, ((sun_hex >> 8) & 255) / 255.0, (sun_hex & 255) / 255.0)
    sun_data = bpy.data.lights.new("IB_Pano_Sun", type="SUN")
    sun_data.energy = 1.6
    sun_data.color = sun_rgb
    sun_obj = bpy.data.objects.new("IB_Pano_Sun", sun_data)
    sun_obj.rotation_euler = (math.radians(74.0), 0.0, math.radians(-35.0))
    scene.collection.objects.link(sun_obj)

    mat_far = _make_basalt_material("IB_Volcanic_Far", (0.14, 0.07, 0.06, 1.0), glow_strength=0.0)
    mat_near = _make_basalt_material("IB_Volcanic_Near", (0.05, 0.035, 0.04, 1.0), glow_strength=0.9)

    # Continuous jagged far & near mountain ridge rings (no gaps, real organic silhouette)
    for ring_idx, (rad, base_h, amp_h, mat) in enumerate(
        (
            (220.0, 26.0, 22.0, mat_far),
            (155.0, 14.0, 12.0, mat_near),
        )
    ):
        segs = 96
        verts = []
        faces = []
        for i in range(segs):
            az = (i / segs) * math.tau
            jitter = (_hash3(i, ring_idx, 22903) - 0.5) * 0.14
            ridge = (
                math.sin(az * 3.0 + ring_idx * 1.4) * 0.42
                + math.sin(az * 7.0 - ring_idx * 2.1) * 0.28
                + math.cos(az * 13.0 + 0.8) * 0.16
                + math.sin(az * 23.0 - 0.5) * 0.09
                + jitter
            )
            h = max(6.0, base_h + amp_h * (0.5 + 0.5 * ridge))
            # Flatten a few caldera summits
            if ring_idx == 0 and h > base_h + amp_h * 0.78:
                h = base_h + amp_h * 0.76
            x = math.sin(az) * rad
            y = math.cos(az) * rad
            verts.append((x, y, -12.0))
            verts.append((x * 0.96, y * 0.96, h))
        for i in range(segs):
            nxt = (i + 1) % segs
            v0, v1 = i * 2, i * 2 + 1
            v2, v3 = nxt * 2, nxt * 2 + 1
            faces.append((v0, v2, v3, v1))
        mesh = bpy.data.meshes.new(f"IB_VolcanicRidge_{ring_idx}")
        mesh.from_pydata(verts, [], faces)
        mesh.update()
        obj = bpy.data.objects.new(f"IB_VolcanicRidge_{ring_idx}", mesh)
        obj.data.materials.append(mat)
        scene.collection.objects.link(obj)


def _hash3(ix, iy, iz):
    n = math.sin(ix * 127.1 + iy * 311.7 + iz * 74.7) * 43758.5453123
    return n - math.floor(n)


def _vnoise3(x, y, z):
    ix, iy, iz = math.floor(x), math.floor(y), math.floor(z)
    fx, fy, fz = x - ix, y - iy, z - iz
    ux, uy, uz = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy), fz * fz * (3 - 2 * fz)
    c000 = _hash3(ix, iy, iz)
    c100 = _hash3(ix + 1, iy, iz)
    c010 = _hash3(ix, iy + 1, iz)
    c110 = _hash3(ix + 1, iy + 1, iz)
    c001 = _hash3(ix, iy, iz + 1)
    c101 = _hash3(ix + 1, iy, iz + 1)
    c011 = _hash3(ix, iy + 1, iz + 1)
    c111 = _hash3(ix + 1, iy + 1, iz + 1)
    x00 = c000 + (c100 - c000) * ux
    x10 = c010 + (c110 - c010) * ux
    x01 = c001 + (c101 - c001) * ux
    x11 = c011 + (c111 - c011) * ux
    y0 = x00 + (x10 - x00) * uy
    y1 = x01 + (x11 - x01) * uy
    return y0 + (y1 - y0) * uz


def _fbm_ring(cx, cy, lv, seed):
    val = 0.0
    amp = 0.52
    freq = 2.6
    for _ in range(4):
        val += amp * _vnoise3(cx * freq + seed, cy * freq - seed * 0.7, lv * freq * 1.45 + seed * 0.3)
        freq *= 2.05
        amp *= 0.48
    return val


def _render_cloud_pano_image(biome_doc, out_png_path):
    """Generates a seamless 360° dual-band fBm ash/ember cumulus cloud panorama (`1024x512` RGBA)."""
    w, h = 1024, 512
    img = bpy.data.images.new("IB_CloudPano", width=w, height=h, alpha=True)
    cld = biome_doc.get("clouds", {})
    lit = cld.get("panoLit", [1.0, 0.68, 0.36])
    mid = cld.get("panoMid", [0.44, 0.18, 0.13])
    shd = cld.get("panoShadow", [0.10, 0.05, 0.07])

    cos_t = [math.cos((x / float(w)) * math.tau) for x in range(w)]
    sin_t = [math.sin((x / float(w)) * math.tau) for x in range(w)]
    pixels = [0.0] * (w * h * 4)
    half_h = h // 2
    for y in range(h):
        band = 1 if y >= half_h else 0
        lv = ((y - half_h) if band == 1 else y) / float(max(1, half_h - 1))
        # Flat cumulus base rising to billowing tops
        base_fade = min(1.0, lv / 0.16)
        top_fade = min(1.0, (1.0 - lv) / 0.24)
        v_env = (base_fade * base_fade * (3 - 2 * base_fade)) * (top_fade * top_fade * (3 - 2 * top_fade))
        seed = 3.7 if band == 1 else 11.3
        row_off = y * w * 4
        for x in range(w):
            n = _fbm_ring(cos_t[x], sin_t[x], lv, seed)
            dens = n * v_env
            alpha = max(0.0, min(1.0, (dens - 0.36) / 0.36))
            if alpha <= 0.003:
                continue
            shade = max(0.0, min(1.0, lv * 0.65 + (n - 0.35) * 0.7))
            if shade < 0.5:
                t = shade * 2.0
                r = shd[0] + (mid[0] - shd[0]) * t
                g = shd[1] + (mid[1] - shd[1]) * t
                b = shd[2] + (mid[2] - shd[2]) * t
            else:
                t = (shade - 0.5) * 2.0
                r = mid[0] + (min(1.0, lit[0]) - mid[0]) * t
                g = mid[1] + (min(1.0, lit[1]) - mid[1]) * t
                b = mid[2] + (min(1.0, lit[2]) - mid[2]) * t
            idx = row_off + x * 4
            pixels[idx] = max(0.0, min(1.0, r))
            pixels[idx + 1] = max(0.0, min(1.0, g))
            pixels[idx + 2] = max(0.0, min(1.0, b))
            pixels[idx + 3] = alpha

    img.pixels.foreach_set(pixels)
    img.filepath_raw = out_png_path
    img.file_format = "PNG"
    try:
        img.save()
    finally:
        bpy.data.images.remove(img)


def main():
    """Render 360° equirectangular horizon & dual-band cloud PNGs for the requested biome."""
    args = parse_args()
    if not BIOME_KEY_RE.match(args.biome):
        raise SystemExit(f"Invalid biome key: {args.biome}")
    root = os.path.realpath(args.root)
    biomes_dir = os.path.realpath(os.path.join(root, "assets", "studio", "biomes"))
    biome_json = os.path.realpath(os.path.join(biomes_dir, f"{args.biome}.json"))
    if os.path.dirname(biome_json) != biomes_dir or not os.path.isfile(biome_json):
        raise SystemExit(f"Missing or confined biome JSON: {args.biome}")
    with open(biome_json, encoding="utf-8") as fh:
        biome_doc = json.load(fh)

    out_dir = (
        os.path.abspath(args.out_dir) if args.out_dir else os.path.join(root, ".cache", "studio", "bake_pano")
    )
    os.makedirs(out_dir, exist_ok=True)
    horizon_png = os.path.join(out_dir, f"{args.biome}_horizon.png")
    clouds_png = os.path.join(out_dir, f"{args.biome}_clouds.png")

    _clear_scene()
    scene = bpy.context.scene
    _build_volcanic_horizon_scene(scene, biome_doc)
    scene.cycles.samples = max(4, int(args.samples))
    scene.render.filepath = horizon_png
    bpy.ops.render.render(write_still=True)
    _render_cloud_pano_image(biome_doc, clouds_png)
    print(f"[bake_biome_pano] Rendered {horizon_png} and {clouds_png} OK")


if __name__ == "__main__":
    main()
