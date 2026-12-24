"""Seed Blender 5.3.0 scenes from procedural GLB exports for Iron Bastion Phase 0.5."""

import argparse
import sys
from pathlib import Path

import bpy


def parse_args():
    """Parse CLI arguments passed after `--`."""
    parser = argparse.ArgumentParser(description="Seed Blender scenes from GLB assets.")
    parser.add_argument("--seed-dir", default=".cache/studio/seeds", help="Source GLB directory")
    parser.add_argument("--out-dir", default="assets-src/blender", help="Output .blend directory")
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    return parser.parse_args(argv)


def seed_scene(entity_id: str, glb_path: Path, out_blend: Path) -> bool:
    """Import a seed GLB into a clean Blender scene and save as compressed `.blend`."""
    print(f"Seeding {entity_id} from {glb_path} -> {out_blend}")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if not glb_path.exists():
        print(f"ERROR: Source GLB not found at {glb_path}")
        return False

    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH" and obj.data.uv_layers:
            obj.data.uv_layers[0].name = "UVMap"
            if len(obj.data.uv_layers) >= 2:
                obj.data.uv_layers[1].name = "UVMap_AO"

    bpy.context.scene["ib_entity_id"] = entity_id
    cam_data = bpy.data.cameras.new(name="IB_Studio_Cam_Data")
    cam_obj = bpy.data.objects.new(name="IB_Studio_Cam", object_data=cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = (0, -12, 4)
    cam_obj.rotation_euler = (1.15, 0, 0)
    bpy.context.scene.camera = cam_obj

    light_data = bpy.data.lights.new(name="IB_Studio_Sun", type="SUN")
    light_obj = bpy.data.objects.new(name="IB_Studio_Sun", object_data=light_data)
    bpy.context.collection.objects.link(light_obj)
    light_obj.location = (5, -5, 10)

    out_blend.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend), compress=True)
    print(f"Successfully saved {out_blend}")
    return True


def main():
    """Run seed generation for Phase 0.5 spike assets."""
    args = parse_args()
    seed_dir = Path(args.seed_dir)
    out_dir = Path(args.out_dir)
    targets = [
        ("arwing_mk4", seed_dir / "arwing_mk4.glb", out_dir / "ships" / "arwing_mk4.blend"),
        ("radar_bastion", seed_dir / "radar_bastion.glb", out_dir / "scenery" / "radar_bastion.blend"),
    ]
    if not all(seed_scene(eid, glb_p, blend_p) for eid, glb_p, blend_p in targets):
        sys.exit(1)


if __name__ == "__main__":
    main()
