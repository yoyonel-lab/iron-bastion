"""Render 4 canonical Material Preview views (3/4 Hero, Front XZ, Side YZ, Top XY) for all 31 .blend entities."""

import argparse
import json
import math
import sys
import time
from pathlib import Path

import bpy
from mathutils import Vector

_REPO_ROOT = Path(__file__).resolve().parents[2]
_REGISTRY_PATH = _REPO_ROOT / "blender" / "iron_bastion_studio" / "entity_registry.json"


def parse_args():
    """Parse CLI arguments passed after `--`."""
    parser = argparse.ArgumentParser(
        description="Multi-view Material Preview audit for all 31 Studio .blend files."
    )
    parser.add_argument("--blend-dir", default="assets-src/blender", help="Source .blend directory")
    parser.add_argument("--out-dir", required=True, help="Output directory for raw 4-view PNGs + audit JSON")
    parser.add_argument("--entity", default="", help="Optional comma-separated entity filter")
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    return parser.parse_args(argv)


def _compute_bounds(mesh_objs):
    mins = Vector((float("inf"), float("inf"), float("inf")))
    maxs = Vector((float("-inf"), float("-inf"), float("-inf")))
    for obj in mesh_objs:
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            mins.x, mins.y, mins.z = min(mins.x, wc.x), min(mins.y, wc.y), min(mins.z, wc.z)
            maxs.x, maxs.y, maxs.z = max(maxs.x, wc.x), max(maxs.y, wc.y), max(maxs.z, wc.z)
    center = (mins + maxs) * 0.5
    extent = maxs - mins
    radius = max(extent.length * 0.5, 0.8)
    return center, extent, radius


def _aim_camera(cam_obj, cam_pos: Vector, target: Vector, up_axis="Y"):
    cam_obj.location = cam_pos
    direction = (target - cam_pos).normalized()
    cam_obj.rotation_euler = direction.to_track_quat("-Z", up_axis).to_euler()


def _configure_render_scene(scene, center: Vector, radius: float):
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 480
    scene.render.resolution_y = 270
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    if hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = 4
    if hasattr(scene.eevee, "use_raytracing"):
        scene.eevee.use_raytracing = False

    # Fast procedural daylight sky+horizon gradient (no per-file Nishita LUT rebuild)
    world = scene.world or bpy.data.worlds.new("IB_Audit_World")
    scene.world = world
    nt = world.node_tree
    if nt is None:
        world.use_nodes = True
        nt = world.node_tree
    nt.nodes.clear()
    out_w = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 1.35
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.18, 0.24, 0.34, 1.0)
    mid = ramp.color_ramp.elements.new(0.48)
    mid.color = (0.62, 0.72, 0.84, 1.0)
    ramp.color_ramp.elements[-1].position = 0.82
    ramp.color_ramp.elements[-1].color = (0.28, 0.52, 0.88, 1.0)
    map_r = nt.nodes.new("ShaderNodeMapRange")
    map_r.inputs["From Min"].default_value = -0.35
    map_r.inputs["From Max"].default_value = 0.75
    nt.links.new(tex_coord.outputs["Generated"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], map_r.inputs["Value"])
    nt.links.new(map_r.outputs["Result"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out_w.inputs["Surface"])

    # Soft fill sun to guarantee readable dark/underside faces
    sun_fill = bpy.data.lights.new("IB_Audit_Fill", type="SUN")
    sun_fill.energy = 1.8
    fill_obj = bpy.data.objects.new("IB_Audit_Fill", sun_fill)
    scene.collection.objects.link(fill_obj)
    fill_obj.rotation_euler = (math.radians(55.0), 0.0, math.radians(-140.0))

    cam = scene.camera
    if cam is None:
        cam_data = bpy.data.cameras.new("IB_Audit_Cam")
        cam = bpy.data.objects.new("IB_Audit_Cam", cam_data)
        scene.collection.objects.link(cam)
        scene.camera = cam
    cam.data.clip_start = max(0.05, radius * 0.01)
    cam.data.clip_end = max(500.0, radius * 25.0)
    return cam


def render_entity_views(entity_id: str, spec: dict, blend_path: Path, out_dir: Path) -> dict:
    """Open `.blend`, audit geometry/textures, and render 4 canonical views (3/4, Front, Side YZ, Top XY)."""
    bpy.ops.wm.open_mainfile(filepath=str(blend_path))
    scene = bpy.context.scene
    mesh_objs = [o for o in scene.objects if o.type == "MESH" and not o.get("ib_hitbox_obb")]
    total_tris = 0
    uv2_meshes = 0
    for obj in mesh_objs:
        obj.data.calc_loop_triangles()
        total_tris += len(obj.data.loop_triangles)
        if len(obj.data.uv_layers) >= 2:
            uv2_meshes += 1

    imgs = [i for i in bpy.data.images if i.filepath]
    packed = [i.name for i in imgs if i.packed_file is not None]
    missing = [i.filepath for i in imgs if not Path(bpy.path.abspath(i.filepath)).exists()]

    visible_meshes = [o for o in mesh_objs if not o.hide_render] or mesh_objs
    center, extent, radius = _compute_bounds(visible_meshes)
    cam = _configure_render_scene(scene, center, radius)

    dist_persp = radius * 2.45
    ortho_scale = max(extent.x, extent.y, extent.z, 1.0) * 1.45

    views = [
        (
            "hero",
            "PERSP",
            center + Vector((dist_persp * 0.62, -dist_persp * 0.88, dist_persp * 0.45)),
            center,
            "Y",
        ),
        ("front_xz", "ORTHO", center + Vector((0.0, dist_persp * 1.6, 0.0)), center, "Y"),
        ("side_yz", "ORTHO", center + Vector((dist_persp * 1.6, 0.0, 0.0)), center, "Y"),
        ("top_xy", "ORTHO", center + Vector((0.0, -0.001, dist_persp * 1.6)), center, "Y"),
    ]
    # Extra cockpit/frame close-up view for Arwing MK-IV (1:1 twin of Three.js camera offsets)
    if entity_id == "arwing_mk4":
        views.append(("cockpit_closeup", "PERSP", Vector((2.35, 2.55, 1.45)), Vector((0.0, 0.35, 0.15)), "Y"))
        views.append(
            ("rear_frame_closeup", "PERSP", Vector((-2.45, -2.95, 1.65)), Vector((0.0, -0.25, 0.15)), "Y")
        )

    rendered = {}
    for v_name, cam_type, pos, tgt, up_ax in views:
        cam.data.type = cam_type
        if cam_type == "ORTHO":
            cam.data.ortho_scale = ortho_scale
        else:
            cam.data.lens = 38.0
        _aim_camera(cam, pos, tgt, up_ax)
        out_png = out_dir / f"{entity_id}__{v_name}.png"
        scene.render.filepath = str(out_png)
        bpy.ops.render.render(write_still=True)
        rendered[v_name] = str(out_png)

    return {
        "entityId": entity_id,
        "category": spec["category"],
        "sector": spec["sector"],
        "blendKB": round(blend_path.stat().st_size / 1024.0, 1),
        "blendMeshes": len(mesh_objs),
        "blendTris": total_tris,
        "uv2Meshes": uv2_meshes,
        "materials": len(bpy.data.materials),
        "externalTextures": len(imgs),
        "packedTextures": len(packed),
        "missingTextures": len(missing),
        "views": rendered,
    }


def main():
    """Run multi-view Material Preview audit across selected or all 31 `.blend` entities."""
    args = parse_args()
    t0 = time.monotonic()
    blend_dir = Path(args.blend_dir).resolve()
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    registry = json.loads(_REGISTRY_PATH.read_text(encoding="utf-8")).get("entities", {})
    ids = [s.strip() for s in args.entity.split(",") if s.strip()] if args.entity else list(registry.keys())

    rows = []
    for eid in ids:
        spec = registry[eid]
        bp = blend_dir / spec["category"] / f"{eid}.blend"
        row = render_entity_views(eid, spec, bp, out_dir)
        rows.append(row)
        print(
            f"[multiview] {eid:18s} meshes={row['blendMeshes']:2d} tris={row['blendTris']:5d} tex={row['externalTextures']:2d} packed={row['packedTextures']} missing={row['missingTextures']}"
        )

    summary = {
        "ok": all(r["packedTextures"] == 0 and r["missingTextures"] == 0 for r in rows),
        "count": len(rows),
        "elapsedSec": round(time.monotonic() - t0, 1),
        "entities": rows,
    }
    (out_dir / "multiview_audit.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(f"[multiview] DONE {len(rows)} entities in {summary['elapsedSec']}s")
    if not summary["ok"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
