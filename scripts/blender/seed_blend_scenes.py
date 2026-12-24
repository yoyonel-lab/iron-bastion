"""Seed Blender 5.3.0 scenes & Blender Asset Browser catalog from procedural GLB exports."""

import argparse
import json
import math
import sys
import time
import uuid
from pathlib import Path

import bpy
from mathutils import Vector

_REPO_ROOT = Path(__file__).resolve().parents[2]
_REGISTRY_PATH = _REPO_ROOT / "blender" / "iron_bastion_studio" / "entity_registry.json"
_CATALOG_NS = uuid.UUID("7f3b9f50-5e1b-4c6e-91c2-49820461a101")

_CATALOG_DEFS = (
    ("ships", 0, "Iron Bastion/Ships", "Ships"),
    ("enemies", 1, "Iron Bastion/Enemies/Sector 1", "Enemies-S1"),
    ("enemies", 2, "Iron Bastion/Enemies/Sector 2", "Enemies-S2"),
    ("enemies", 3, "Iron Bastion/Enemies/Sector 3", "Enemies-S3"),
    ("bosses", 1, "Iron Bastion/Bosses/Sector 1", "Bosses-S1"),
    ("bosses", 2, "Iron Bastion/Bosses/Sector 2", "Bosses-S2"),
    ("bosses", 3, "Iron Bastion/Bosses/Sector 3", "Bosses-S3"),
    ("scenery", 1, "Iron Bastion/Scenery/Sector 1", "Scenery-S1"),
    ("scenery", 2, "Iron Bastion/Scenery/Sector 2", "Scenery-S2"),
    ("scenery", 3, "Iron Bastion/Scenery/Sector 3", "Scenery-S3"),
)


def _catalog_uuid(cat_path: str) -> str:
    return str(uuid.uuid5(_CATALOG_NS, cat_path))


def _resolve_catalog_uuid(spec: dict) -> str:
    category = spec.get("category", "scenery")
    sector = int(spec.get("sector", 0))
    for cat, sec, path_str, _simple in _CATALOG_DEFS:
        if cat == category and sec == sector:
            return _catalog_uuid(path_str)
    return _catalog_uuid("Iron Bastion/Ships")


def write_asset_catalog(out_dir: Path) -> Path:
    """Write deterministic Blender Asset Browser `blender_assets.cats.txt` (VERSION 1)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    cat_path = out_dir / "blender_assets.cats.txt"
    lines = [
        "# Iron Bastion Studio — Blender Asset Browser Catalog Definition",
        "# Generated deterministically by scripts/blender/seed_blend_scenes.py",
        "",
        "VERSION 1",
        "",
    ]
    for _cat, _sec, path_str, simple in _CATALOG_DEFS:
        lines.append(f"{_catalog_uuid(path_str)}:{path_str}:{simple}")
    cat_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return cat_path


def load_entity_registry() -> dict:
    """Load the single declarative entity registry."""
    return json.loads(_REGISTRY_PATH.read_text(encoding="utf-8")).get("entities", {})


def parse_args():
    """Parse CLI arguments passed after `--`."""
    parser = argparse.ArgumentParser(description="Seed Blender scenes from GLB assets.")
    parser.add_argument("--seed-dir", default=".cache/studio/seeds", help="Source GLB directory")
    parser.add_argument("--out-dir", default="assets-src/blender", help="Output .blend directory")
    parser.add_argument("--all", action="store_true", help="Seed all 31 registered entities")
    parser.add_argument("--category", default="", help="Seed one category (ships|enemies|bosses|scenery)")
    parser.add_argument("--entity", default="", help="Comma-separated entity IDs to seed")
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    return parser.parse_args(argv)


def _frame_studio_camera(cam_obj, mesh_objs):
    """Frame `IB_Studio_Cam` cleanly to the entity bounding box."""
    if not mesh_objs:
        cam_obj.location = (0.0, -12.0, 4.0)
        cam_obj.rotation_euler = (1.15, 0.0, 0.0)
        return
    mins = Vector((float("inf"), float("inf"), float("inf")))
    maxs = Vector((float("-inf"), float("-inf"), float("-inf")))
    for obj in mesh_objs:
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            mins.x, mins.y, mins.z = min(mins.x, wc.x), min(mins.y, wc.y), min(mins.z, wc.z)
            maxs.x, maxs.y, maxs.z = max(maxs.x, wc.x), max(maxs.y, wc.y), max(maxs.z, wc.z)
    center = (mins + maxs) * 0.5
    radius = max((maxs - mins).length * 0.5, 1.5)
    dist = radius * 2.4
    cam_pos = center + Vector((dist * 0.55, -dist * 0.95, dist * 0.42))
    cam_obj.location = cam_pos
    direction = (center - cam_pos).normalized()
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    cam_obj.data.clip_end = max(500.0, dist * 10.0)


def _mark_entity_asset_collection(entity_id: str, spec: dict, imported_objs: list):
    """Wrap entity objects into a marked Blender Asset Browser collection with stable catalog UUID."""
    asset_col = bpy.data.collections.new(name=f"IB_{entity_id}")
    bpy.context.scene.collection.children.link(asset_col)
    for obj in imported_objs:
        if obj.name not in asset_col.objects:
            asset_col.objects.link(obj)
        if obj.name in bpy.context.scene.collection.objects:
            bpy.context.scene.collection.objects.unlink(obj)
    asset_col.asset_mark()
    if asset_col.asset_data is not None:
        asset_col.asset_data.catalog_id = _resolve_catalog_uuid(spec)
        asset_col.asset_data.description = f"{spec.get('label', entity_id)} — Iron Bastion Studio Asset"
        for tag in (
            "iron-bastion",
            spec.get("category", "asset"),
            f"sector-{spec.get('sector', 0)}",
            entity_id,
        ):
            asset_col.asset_data.tags.new(tag)
    asset_col.asset_generate_preview()
    deadline = time.monotonic() + 8.0
    while bpy.app.is_job_running("RENDER_PREVIEW") and time.monotonic() < deadline:
        time.sleep(0.05)


def seed_scene(entity_id: str, spec: dict, glb_path: Path, out_blend: Path) -> bool:
    """Import a seed GLB into a clean Blender scene, mark as Asset, and save compressed `.blend`."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if not glb_path.exists():
        print(f"ERROR: Source GLB not found at {glb_path}")
        return False

    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    imported_objs = list(bpy.context.scene.objects)
    mesh_objs = []
    for obj in imported_objs:
        if obj.type == "MESH":
            mesh_objs.append(obj)
            if obj.data.uv_layers:
                obj.data.uv_layers[0].name = "UVMap"
                if len(obj.data.uv_layers) >= 2:
                    obj.data.uv_layers[1].name = "UVMap_AO"

    _mark_entity_asset_collection(entity_id, spec, imported_objs)

    bpy.context.scene["ib_entity_id"] = entity_id
    bpy.context.scene["ib_category"] = spec.get("category", "")
    bpy.context.scene["ib_sector"] = int(spec.get("sector", 0))

    cam_data = bpy.data.cameras.new(name="IB_Studio_Cam_Data")
    cam_obj = bpy.data.objects.new(name="IB_Studio_Cam", object_data=cam_data)
    bpy.context.collection.objects.link(cam_obj)
    _frame_studio_camera(cam_obj, mesh_objs)
    bpy.context.scene.camera = cam_obj

    light_data = bpy.data.lights.new(name="IB_Studio_Sun", type="SUN")
    light_obj = bpy.data.objects.new(name="IB_Studio_Sun", object_data=light_data)
    bpy.context.collection.objects.link(light_obj)
    light_obj.location = (5.0, -5.0, 10.0)
    light_obj.rotation_euler = (math.radians(45.0), 0.0, math.radians(30.0))

    # Guarantee zero packed external images/textures inside Git `.blend` files
    for img in list(bpy.data.images):
        if img.packed_file is not None:
            img.unpack(method="REMOVE")

    out_blend.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend), compress=True)
    for bak in (out_blend.with_suffix(".blend1"), out_blend.with_suffix(".blend2")):
        if bak.exists():
            bak.unlink()
    size_kb = out_blend.stat().st_size / 1024.0
    print(f"[seed-blend] {entity_id:18s} -> {out_blend} ({size_kb:.1f} KB, {len(mesh_objs)} meshes)")
    return True


def main():
    """Run seed generation for selected (or all 31) Studio assets + Asset Browser catalog."""
    args = parse_args()
    seed_dir = Path(args.seed_dir)
    out_dir = Path(args.out_dir)
    registry = load_entity_registry()

    if args.entity:
        ids = [s.strip() for s in args.entity.split(",") if s.strip()]
    elif args.category:
        ids = [eid for eid, spec in registry.items() if spec.get("category") == args.category]
    elif args.all:
        ids = list(registry.keys())
    else:
        ids = ["arwing_mk4", "radar_bastion"]

    cat_file = write_asset_catalog(out_dir)
    print(f"[seed-blend] Wrote Asset Browser catalog -> {cat_file}")

    total_bytes = 0
    for eid in ids:
        if eid not in registry:
            print(f"ERROR: Unknown entity_id {eid!r}")
            sys.exit(1)
        spec = registry[eid]
        cat = spec["category"]
        glb_p = seed_dir / f"{eid}.glb"
        blend_p = out_dir / cat / f"{eid}.blend"
        if not seed_scene(eid, spec, glb_p, blend_p):
            sys.exit(1)
        total_bytes += blend_p.stat().st_size

    print(
        f"[seed-blend] TOTAL: {len(ids)} .blend files, {total_bytes / 1024.0:.1f} KB ({total_bytes / (1024.0 * 1024.0):.2f} MB)"
    )


if __name__ == "__main__":
    main()
