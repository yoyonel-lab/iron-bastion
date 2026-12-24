"""Headless GLB validation and export script for Iron Bastion Phase 0.5."""

import argparse
import json
import sys
from pathlib import Path

import bpy

_REPO_ROOT = Path(__file__).resolve().parents[2]
_REGISTRY_PATH = _REPO_ROOT / "blender" / "iron_bastion_studio" / "entity_registry.json"


def load_entity_registry():
    """Load the single declarative entity registry shared with the Blender add-on."""
    return json.loads(_REGISTRY_PATH.read_text(encoding="utf-8")).get("entities", {})


def parse_args():
    """Parse CLI arguments passed after `--`."""
    parser = argparse.ArgumentParser(description="Validate and export GLB from Blender.")
    parser.add_argument("--entity", required=True, help="Entity ID (e.g. arwing_mk4, radar_bastion)")
    parser.add_argument("--out", required=True, help="Output GLB file path")
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    return parser.parse_args(argv)


def validate_and_export():
    """Validate scene meshes, UV2 layers, and Empties against the shared registry, then export GLB."""
    args = parse_args()
    entity_id = args.entity
    out_path = Path(args.out)
    registry = load_entity_registry()
    if entity_id not in registry:
        print(json.dumps({"ok": False, "error": f"Unknown entity_id: {entity_id}"}, indent=2))
        sys.exit(1)

    spec = registry[entity_id]
    uv2_exempt = set(spec.get("uv2Exempt", []))
    required_empties = set(spec.get("requiredEmpties", []))

    meshes = []
    total_tris = 0
    uv2_ok = True

    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            mesh = obj.data
            meshes.append(obj.name)
            base_name = obj.name.split(".")[0]
            if base_name not in uv2_exempt and len(mesh.uv_layers) < 2:
                uv2_ok = False
            mesh.calc_loop_triangles()
            total_tris += len(mesh.loop_triangles)

    empties_ok = True
    missing_empties = []
    if required_empties:
        existing = {obj.name for obj in bpy.context.scene.objects if obj.type == "EMPTY"}
        missing = sorted(required_empties - existing)
        if missing:
            empties_ok = False
            missing_empties = missing

    ok = len(meshes) > 0 and uv2_ok and empties_ok
    summary = {
        "ok": ok,
        "entityId": entity_id,
        "meshes": meshes,
        "totalTris": total_tris,
        "uv2Ok": uv2_ok,
        "emptiesOk": empties_ok,
        "missingEmpties": missing_empties,
    }
    print(json.dumps(summary, indent=2))
    if not ok:
        sys.exit(1)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    props = bpy.ops.export_scene.gltf.get_rna_type().properties
    raw_kwargs = {
        "filepath": str(out_path),
        "export_format": "GLB",
        "export_apply": True,
        "export_texcoords": True,
        "export_normals": True,
        "export_vertex_color": "MATERIAL",
        "export_all_vertex_colors": True,
        "export_attributes": True,
        "export_extras": True,
        "export_yup": True,
    }
    bpy.ops.export_scene.gltf(**{k: v for k, v in raw_kwargs.items() if k in props})
    print(f"Exported GLB successfully to {out_path}")


if __name__ == "__main__":
    validate_and_export()
