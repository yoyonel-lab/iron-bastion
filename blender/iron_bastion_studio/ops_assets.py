"""Assets 3D live authoring, registry-driven validation, and rollback operators for Iron Bastion Studio."""

import json
import re
import time
from pathlib import Path

import bpy
from bpy.props import EnumProperty, StringProperty

_ENTITY_ID_RE = re.compile(r"^[a-z0-9_]+$")
_REGISTRY_PATH = Path(__file__).with_name("entity_registry.json")


def load_entity_registry():
    """Load the single declarative entity registry packaged with the Studio extension."""
    data = json.loads(_REGISTRY_PATH.read_text(encoding="utf-8"))
    return data.get("entities", {})


ENTITY_REGISTRY = load_entity_registry()


def _entity_enum_items():
    return [(eid, spec.get("label", eid), f"Target entity {eid}") for eid, spec in ENTITY_REGISTRY.items()]


def resolve_confined_live_glb(repo_root, entity_id):
    """Resolve and strictly confine `<repo_root>/.cache/studio/live/<entity_id>.glb` inside live dir."""
    if (
        not isinstance(entity_id, str)
        or not _ENTITY_ID_RE.fullmatch(entity_id)
        or entity_id not in ENTITY_REGISTRY
    ):
        raise ValueError(f"Unknown or disallowed entity_id: {entity_id!r}")
    live_dir = (Path(repo_root).resolve() / ".cache" / "studio" / "live").resolve()
    out_glb = (live_dir / f"{entity_id}.glb").resolve()
    if not out_glb.is_relative_to(live_dir) or out_glb.parent != live_dir:
        raise ValueError(f"Output path escapes live cache directory: {out_glb}")
    return out_glb


def validate_active_entity(context, entity_id):
    """Validate active scene meshes, UV2 layers, and required empties against the registry."""
    if entity_id not in ENTITY_REGISTRY:
        return (
            False,
            {"ok": False, "entityId": entity_id, "meshes": [], "totalTris": 0},
            [f"Unknown entity: {entity_id}"],
        )

    spec = ENTITY_REGISTRY[entity_id]
    uv2_exempt = set(spec.get("uv2Exempt", []))
    required_empties = set(spec.get("requiredEmpties", []))
    scene = context.scene
    meshes = []
    total_tris = 0
    uv2_ok = True
    errors = []

    for obj in scene.objects:
        if obj.type == "MESH":
            meshes.append(obj.name)
            mesh = obj.data
            base_name = obj.name.split(".")[0]
            if base_name not in uv2_exempt and len(mesh.uv_layers) < 2:
                uv2_ok = False
                errors.append(f"Mesh {obj.name} lacks UVMap_AO (uv_layers < 2)")
            mesh.calc_loop_triangles()
            total_tris += len(mesh.loop_triangles)

    empties_ok = True
    if required_empties:
        existing = {obj.name for obj in scene.objects if obj.type == "EMPTY"}
        missing = sorted(required_empties - existing)
        if missing:
            empties_ok = False
            errors.append(f"Missing required Empties: {missing}")

    ok = len(meshes) > 0 and uv2_ok and empties_ok
    summary = {
        "ok": ok,
        "entityId": entity_id,
        "meshes": meshes,
        "totalTris": total_tris,
        "uv2Ok": uv2_ok,
        "emptiesOk": empties_ok,
    }
    return ok, summary, errors


def export_entity_glb(context, entity_id, out_path):
    """Safely export scene to GLB using RNA-supported properties."""
    _ = (context, entity_id)
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    op_rna = bpy.ops.export_scene.gltf.get_rna_type()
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
    kwargs = {k: v for k, v in raw_kwargs.items() if k in op_rna.properties}

    bpy.ops.export_scene.gltf(**kwargs)
    return out_path


class IB_OT_ValidateAsset(bpy.types.Operator):
    """Operator validating meshes, UV2 maps, and required empties."""

    bl_idname = "ib_studio.validate_asset"
    bl_label = "Validate Asset"
    bl_description = "Validate meshes, UV2 maps, and required Empties for active entity"

    def execute(self, context):
        """Run validation and update scene status."""
        scene = context.scene
        entity_id = getattr(scene, "ib_asset_entity_id", "arwing_mk4")
        ok, summary, errors = validate_active_entity(context, entity_id)
        if ok:
            msg = f"Validation OK: {len(summary['meshes'])} meshes, {summary['totalTris']} tris"
            scene.ib_asset_status = msg
            self.report({"INFO"}, msg)
        else:
            msg = f"Validation FAILED: {'; '.join(errors)}"
            scene.ib_asset_status = msg
            self.report({"ERROR"}, msg)
        return {"FINISHED"}


class IB_OT_ExportPushMesh(bpy.types.Operator):
    """Operator validating, exporting GLB, and broadcasting mesh.reload."""

    bl_idname = "ib_studio.export_push_mesh"
    bl_label = "Export & Push Mesh"
    bl_description = "Validate, export GLB, and push live reload to Iron Bastion"

    def execute(self, context):
        """Export active entity GLB into confined live dir and push reload event when connected."""
        scene = context.scene
        entity_id = getattr(scene, "ib_asset_entity_id", "arwing_mk4")
        ok, summary, errors = validate_active_entity(context, entity_id)
        if not ok:
            msg = f"Export blocked by validation: {'; '.join(errors)}"
            scene.ib_asset_status = msg
            self.report({"ERROR"}, msg)
            return {"CANCELLED"}

        repo_str = getattr(scene, "ib_asset_repo_root", "").strip()
        if not repo_str:
            blend_p = Path(bpy.data.filepath).resolve() if bpy.data.filepath else Path.cwd()
            for cand in (blend_p, *blend_p.parents):
                if (cand / "Taskfile.yml").exists():
                    repo_str = str(cand)
                    break
        try:
            out_glb = resolve_confined_live_glb(repo_str or ".", entity_id)
            export_entity_glb(context, entity_id, out_glb)
        except (RuntimeError, OSError, ValueError) as e:
            msg = f"GLB export error: {e}"
            scene.ib_asset_status = msg
            self.report({"ERROR"}, msg)
            return {"CANCELLED"}

        from . import get_client

        client = get_client()
        rev = int(time.time() * 1000)
        url = f"http://{client.host}:{client.port}/live/{entity_id}.glb?rev={rev}"
        if client.token:
            url = f"{url}&token={client.token}"

        if client.is_connected():
            client.send_message("mesh.reload", {"entityId": entity_id, "url": url, "rev": rev})
            msg = f"Pushed {entity_id}.glb ({summary['totalTris']} tris, rev {rev})"
            self.report({"INFO"}, msg)
        else:
            msg = f"Exported locally (Offline): {entity_id}.glb ({summary['totalTris']} tris)"
            self.report({"WARNING"}, msg)

        scene.ib_asset_status = msg
        return {"FINISHED"}


class IB_OT_RollbackMesh(bpy.types.Operator):
    """Operator restoring the runtime procedural mesh for the selected entity."""

    bl_idname = "ib_studio.rollback_mesh"
    bl_label = "Rollback Procedural"
    bl_description = "Restore original procedural geometry in Iron Bastion for active entity"

    def execute(self, context):
        """Broadcast a rollback request over the live Studio bridge."""
        scene = context.scene
        entity_id = getattr(scene, "ib_asset_entity_id", "arwing_mk4")
        if entity_id not in ENTITY_REGISTRY:
            scene.ib_asset_status = f"Rollback blocked: unknown entity {entity_id}"
            return {"CANCELLED"}
        from . import get_client

        client = get_client()
        if not client.is_connected():
            scene.ib_asset_status = "Rollback skipped (Offline)"
            self.report({"WARNING"}, scene.ib_asset_status)
            return {"CANCELLED"}
        client.send_message("mesh.reload", {"entityId": entity_id, "rollback": True})
        scene.ib_asset_status = f"Rollback requested ({entity_id})"
        self.report({"INFO"}, scene.ib_asset_status)
        return {"FINISHED"}


CLASSES = (
    IB_OT_ValidateAsset,
    IB_OT_ExportPushMesh,
    IB_OT_RollbackMesh,
)


def register_props():
    """Register scene properties for the 3D Assets live panel."""
    bpy.types.Scene.ib_asset_entity_id = EnumProperty(
        name="Entity ID",
        items=_entity_enum_items(),
        default="arwing_mk4",
        description="Registered Iron Bastion entity identifier",
    )
    bpy.types.Scene.ib_asset_repo_root = StringProperty(
        name="Repo Root",
        default="",
        description="Local repository root path (auto-detected from .blend when empty)",
    )
    bpy.types.Scene.ib_asset_status = StringProperty(
        name="Status",
        default="Ready",
        description="Asset validation and export status",
    )


def unregister_props():
    """Remove scene properties registered by this module."""
    for prop in ("ib_asset_entity_id", "ib_asset_repo_root", "ib_asset_status"):
        if hasattr(bpy.types.Scene, prop):
            delattr(bpy.types.Scene, prop)


def draw_assets_panel(layout, context, connected):
    """Draw the Assets 3D (Live) section inside the N-Panel."""
    _ = connected
    scene = context.scene
    box = layout.box()
    box.label(text="Assets 3D (Live)", icon="MESH_DATA")
    box.prop(scene, "ib_asset_entity_id", text="Entity")
    box.prop(scene, "ib_asset_repo_root", text="Repo Root")

    row = box.row(align=True)
    row.operator("ib_studio.validate_asset", icon="CHECKMARK")
    row.operator("ib_studio.export_push_mesh", icon="EXPORT")
    box.operator("ib_studio.rollback_mesh", icon="LOOP_BACK")

    status = getattr(scene, "ib_asset_status", "Ready")
    box.label(text=f"Status: {status}", icon="INFO")
