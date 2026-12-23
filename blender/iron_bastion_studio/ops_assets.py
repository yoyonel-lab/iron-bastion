"""Assets 3D live authoring and validation operators for Iron Bastion Studio."""

import time
from pathlib import Path

import bpy
from bpy.props import StringProperty


def validate_active_entity(context, entity_id):
    """Validate active scene meshes, UV2 layers, and required empties."""
    scene = context.scene
    meshes = []
    total_tris = 0
    uv2_ok = True
    errors = []

    uv2_exempt = {"arwing_hdrCyanMat", "bastion_dish"}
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
    if entity_id == "arwing_mk4":
        required = {"anchor_muzzleCenter", "rcs_BOOST_L"}
        existing = {obj.name for obj in scene.objects if obj.type == "EMPTY"}
        missing = required - existing
        if missing:
            empties_ok = False
            errors.append(f"Missing required Empties: {list(missing)}")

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
        """Export active entity GLB and push reload event when connected."""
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
        repo_root = Path(repo_str or ".")
        out_glb = repo_root / ".cache" / "studio" / "live" / f"{entity_id}.glb"
        try:
            export_entity_glb(context, entity_id, out_glb)
        except (RuntimeError, OSError, ValueError) as e:
            msg = f"GLB export error: {e}"
            scene.ib_asset_status = msg
            self.report({"ERROR"}, msg)
            return {"CANCELLED"}

        # Send via live client if connected
        from . import get_client

        client = get_client()
        rev = int(time.time() * 1000)
        host = client.host
        port = client.port
        url = f"http://{host}:{port}/live/{entity_id}.glb?rev={rev}"

        if client.is_connected():
            client.send_message("mesh.reload", {"entityId": entity_id, "url": url, "rev": rev})
            msg = f"Pushed {entity_id}.glb ({summary['totalTris']} tris, rev {rev})"
            self.report({"INFO"}, msg)
        else:
            msg = f"Exported locally (Offline): {entity_id}.glb ({summary['totalTris']} tris)"
            self.report({"WARNING"}, msg)

        scene.ib_asset_status = msg
        return {"FINISHED"}


CLASSES = (
    IB_OT_ValidateAsset,
    IB_OT_ExportPushMesh,
)


def register_props():
    """Register scene properties for the 3D Assets live panel."""
    bpy.types.Scene.ib_asset_entity_id = StringProperty(
        name="Entity ID",
        default="arwing_mk4",
        description="Target Iron Bastion entity identifier",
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

    status = getattr(scene, "ib_asset_status", "Ready")
    box.label(text=f"Status: {status}", icon="INFO")
