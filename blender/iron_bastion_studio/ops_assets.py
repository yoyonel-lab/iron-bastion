"""Assets 3D live authoring, registry-driven validation, and rollback operators for Iron Bastion Studio."""

import json
import re
import time
from pathlib import Path

import bpy
from bpy.props import EnumProperty, StringProperty

_ENTITY_ID_RE = re.compile(r"^[a-z0-9_]+$")
_REGISTRY_PATH = Path(__file__).with_name("entity_registry.json")
_UV2_GRID = 32
_UV2_SHRINK = 0.015
_MAX_OVERLAP_SAMPLE = 50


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


def _mesh_requires_uv2(base_name, spec):
    """Return True when `base_name` must carry UV2 `UVMap_AO` according to registry rules."""
    if spec.get("uv2Required", True) is False:
        return False
    uv2_meshes = spec.get("uv2Meshes")
    if isinstance(uv2_meshes, list):
        return base_name in uv2_meshes
    return base_name not in set(spec.get("uv2Exempt", []))


def _shrink_tri_2d(a, b, c):
    cx = (a[0] + b[0] + c[0]) / 3.0
    cy = (a[1] + b[1] + c[1]) / 3.0
    k = 1.0 - _UV2_SHRINK
    return (
        (cx + (a[0] - cx) * k, cy + (a[1] - cy) * k),
        (cx + (b[0] - cx) * k, cy + (b[1] - cy) * k),
        (cx + (c[0] - cx) * k, cy + (c[1] - cy) * k),
    )


def _tris_overlap_2d(t1, t2):
    """Separating Axis Theorem test for two 2D triangles."""
    for tri in (t1, t2):
        for i in range(3):
            p1, p2 = tri[i], tri[(i + 1) % 3]
            nx, ny = -(p2[1] - p1[1]), p2[0] - p1[0]
            if nx * nx + ny * ny < 1e-18:
                continue
            d1 = [nx * q[0] + ny * q[1] for q in t1]
            d2 = [nx * q[0] + ny * q[1] for q in t2]
            if max(d1) <= min(d2) or max(d2) <= min(d1):
                return False
    return True


def count_uv2_overlaps(mesh):
    """Count non-adjacent triangle overlap pairs on UV layer 1 (`UVMap_AO`)."""
    if len(mesh.uv_layers) < 2:
        return 0
    uv_data = mesh.uv_layers[1].data
    verts = mesh.vertices
    mesh.calc_loop_triangles()
    entries = []
    grid = {}
    for tri in mesh.loop_triangles:
        l0, l1, l2 = tri.loops
        p0, p1, p2 = uv_data[l0].uv, uv_data[l1].uv, uv_data[l2].uv
        a, b, c = (p0.x, p0.y), (p1.x, p1.y), (p2.x, p2.y)
        area2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        if abs(area2) < 1e-10:
            continue
        st = _shrink_tri_2d(a, b, c)
        min_x = min(st[0][0], st[1][0], st[2][0])
        max_x = max(st[0][0], st[1][0], st[2][0])
        min_y = min(st[0][1], st[1][1], st[2][1])
        max_y = max(st[0][1], st[1][1], st[2][1])
        v3_keys = {
            (round(verts[vi].co.x * 1000), round(verts[vi].co.y * 1000), round(verts[vi].co.z * 1000))
            for vi in tri.vertices
        }
        idx = len(entries)
        entries.append((st, (min_x, min_y, max_x, max_y), v3_keys))
        gx0, gx1 = int(min_x * _UV2_GRID), int(max_x * _UV2_GRID)
        gy0, gy1 = int(min_y * _UV2_GRID), int(max_y * _UV2_GRID)
        for gx in range(gx0, gx1 + 1):
            for gy in range(gy0, gy1 + 1):
                grid.setdefault((gx, gy), []).append(idx)

    seen_pairs = set()
    overlaps = 0
    for cell in grid.values():
        if len(cell) < 2:
            continue
        for i_pos in range(len(cell)):
            ia = cell[i_pos]
            ta, ba, va = entries[ia]
            for j_pos in range(i_pos + 1, len(cell)):
                ib = cell[j_pos]
                pair = (ia, ib) if ia < ib else (ib, ia)
                if pair in seen_pairs:
                    continue
                seen_pairs.add(pair)
                tb, bb, vb = entries[ib]
                if va & vb:
                    continue
                if ba[2] <= bb[0] or bb[2] <= ba[0] or ba[3] <= bb[1] or bb[3] <= ba[1]:
                    continue
                if _tris_overlap_2d(ta, tb):
                    overlaps += 1
                    if overlaps >= _MAX_OVERLAP_SAMPLE:
                        return overlaps
    return overlaps


def validate_active_entity(context, entity_id, check_uv2_overlap=True):
    """Validate active scene meshes, tri budget, UV2 layers/overlaps, and required empties."""
    if entity_id not in ENTITY_REGISTRY:
        return (
            False,
            {"ok": False, "entityId": entity_id, "meshes": [], "totalTris": 0},
            [f"Unknown entity: {entity_id}"],
        )

    spec = ENTITY_REGISTRY[entity_id]
    required_empties = set(spec.get("requiredEmpties", []))
    max_tris = spec.get("maxTris")
    scene = context.scene
    meshes = []
    total_tris = 0
    uv2_ok = True
    uv2_overlap_pairs = 0
    errors = []

    for obj in scene.objects:
        if obj.type != "MESH" or obj.get("ib_hitbox_obb"):
            continue
        meshes.append(obj.name)
        mesh = obj.data
        base_name = obj.name.split(".")[0]
        if _mesh_requires_uv2(base_name, spec):
            if len(mesh.uv_layers) < 2:
                uv2_ok = False
                errors.append(f"Mesh {obj.name} lacks UVMap_AO (uv_layers < 2)")
            elif check_uv2_overlap:
                ov = count_uv2_overlaps(mesh)
                uv2_overlap_pairs += ov
                if ov > 0:
                    uv2_ok = False
                    errors.append(f"Mesh {obj.name} has {ov} overlapping UVMap_AO tri pairs")
        mesh.calc_loop_triangles()
        total_tris += len(mesh.loop_triangles)

    budget_ok = True
    if isinstance(max_tris, int) and total_tris > max_tris:
        budget_ok = False
        errors.append(f"Triangle budget exceeded: {total_tris} > {max_tris}")

    empties_ok = True
    missing_empties = []
    if required_empties:
        existing = {obj.name for obj in scene.objects if obj.type == "EMPTY"}
        missing_empties = sorted(required_empties - existing)
        if missing_empties:
            empties_ok = False
            errors.append(f"Missing required Empties: {missing_empties}")

    if not meshes:
        errors.append("Scene contains 0 mesh objects")

    ok = len(meshes) > 0 and uv2_ok and budget_ok and empties_ok
    summary = {
        "ok": ok,
        "entityId": entity_id,
        "meshes": meshes,
        "totalTris": total_tris,
        "maxTris": max_tris,
        "budgetOk": budget_ok,
        "uv2Ok": uv2_ok,
        "uv2OverlapPairs": uv2_overlap_pairs,
        "emptiesOk": empties_ok,
        "missingEmpties": missing_empties,
    }
    return ok, summary, errors


def export_entity_glb(context, entity_id, out_path, include_materials=False):
    """Safely export scene to GLB using RNA-supported properties (placeholder mats avoid texture bloat)."""
    _ = (context, entity_id)
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    op_rna = bpy.ops.export_scene.gltf.get_rna_type()
    obb_col = bpy.data.collections.get("IB_Hitbox_OBB")
    hidden_obbs = []
    if obb_col:
        for o in obb_col.objects:
            hidden_obbs.append((o, o.hide_viewport, o.hide_render))
            o.hide_viewport = True
            o.hide_render = True
    raw_kwargs = {
        "filepath": str(out_path),
        "export_format": "GLB",
        "export_apply": True,
        "export_texcoords": True,
        "export_normals": True,
        "export_materials": "EXPORT" if include_materials else "PLACEHOLDER",
        "export_vertex_color": "ACTIVE",
        "export_all_vertex_colors": True,
        "export_attributes": True,
        "export_extras": True,
        "export_yup": True,
        "use_visible": True,
    }
    kwargs = {k: v for k, v in raw_kwargs.items() if k in op_rna.properties}

    try:
        bpy.ops.export_scene.gltf(**kwargs)
    finally:
        for o, hv, hr in hidden_obbs:
            o.hide_viewport = hv
            o.hide_render = hr
    return out_path


class IB_OT_ValidateAsset(bpy.types.Operator):
    """Operator validating meshes, tri budgets, UV2 maps/overlaps, and required empties."""

    bl_idname = "ib_studio.validate_asset"
    bl_label = "Validate Asset"
    bl_description = "Validate meshes, triangle budget, UV2 maps, and required Empties for active entity"

    def execute(self, context):
        """Run validation and update scene status."""
        scene = context.scene
        entity_id = getattr(scene, "ib_asset_entity_id", "arwing_mk4")
        ok, summary, errors = validate_active_entity(context, entity_id)
        if ok:
            cap = f"/{summary['maxTris']}" if summary.get("maxTris") else ""
            msg = f"Validation OK: {len(summary['meshes'])} meshes, {summary['totalTris']}{cap} tris"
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
