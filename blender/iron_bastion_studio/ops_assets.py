"""Assets 3D live authoring, registry-driven validation, and rollback operators for Iron Bastion Studio."""

import json
import os
import re
import time
from pathlib import Path

import bpy
from bpy.app.handlers import persistent
from bpy.props import BoolProperty, EnumProperty, StringProperty

_ENTITY_ID_RE = re.compile(r"^[a-z0-9_]+$")
_CUSTOM_PROP_ID_RE = re.compile(r"^custom:([a-z0-9_]{1,48})$")
_REGISTRY_PATH = Path(__file__).with_name("entity_registry.json")
_UV2_GRID = 32
_UV2_SHRINK = 0.015
_MAX_OVERLAP_SAMPLE = 50
_AUTO_PUSH_DEBOUNCE_S = 0.75

_SESSION_STATE = {
    "repo_root": "",
    "bridge_host": "",
    "bridge_port": 0,
    "auto_push_on_save": None,
    "pending_entity_id": "",
    "last_auto_push_ts": 0.0,
    "in_auto_push": False,
}


def load_entity_registry():
    """Load the single declarative entity registry packaged with the Studio extension."""
    data = json.loads(_REGISTRY_PATH.read_text(encoding="utf-8"))
    return data.get("entities", {})


ENTITY_REGISTRY = load_entity_registry()


def _entity_enum_items():
    return [(eid, spec.get("label", eid), f"Target entity {eid}") for eid, spec in ENTITY_REGISTRY.items()]


def detect_repo_root(scene=None):
    """Resolve repository root from scene prop, session cache, env `IB_ROOT`, or `.blend` parents."""
    for cand in (
        getattr(scene, "ib_asset_repo_root", "").strip() if scene else "",
        _SESSION_STATE.get("repo_root", "").strip(),
        os.environ.get("IB_ROOT", "").strip(),
    ):
        if cand and (Path(cand) / "Taskfile.yml").exists():
            return str(Path(cand).resolve())
    starts = []
    if bpy.data.filepath:
        starts.append(Path(bpy.data.filepath).resolve())
    starts.append(Path.cwd())
    starts.append(Path(__file__).resolve())
    for start in starts:
        for parent in (start, *start.parents):
            if (parent / "Taskfile.yml").exists():
                return str(parent.resolve())
    return ""


def _load_custom_props(repo_root):
    reg_path = Path(repo_root).resolve() / "assets" / "studio" / "entities" / "custom_props.json"
    if not reg_path.exists():
        return []
    try:
        doc = json.loads(reg_path.read_text(encoding="utf-8"))
        return doc.get("props", []) if isinstance(doc, dict) else []
    except (OSError, json.JSONDecodeError):
        return []


def resolve_entity_blend_path(repo_root, entity_id):
    """Resolve and strictly confine `<repo_root>/assets-src/blender/<category>/<entity_id>.blend`."""
    blend_root = (Path(repo_root).resolve() / "assets-src" / "blender").resolve()
    if isinstance(entity_id, str) and _ENTITY_ID_RE.fullmatch(entity_id) and entity_id in ENTITY_REGISTRY:
        category = str(ENTITY_REGISTRY[entity_id].get("category", "")).strip()
        if not category or not _ENTITY_ID_RE.fullmatch(category):
            raise ValueError(f"Invalid category for {entity_id!r}: {category!r}")
        target = (blend_root / category / f"{entity_id}.blend").resolve()
    elif isinstance(entity_id, str) and _CUSTOM_PROP_ID_RE.fullmatch(entity_id):
        hit = next((p for p in _load_custom_props(repo_root) if isinstance(p, dict) and p.get("id") == entity_id), None)
        if not hit:
            raise ValueError(f"Unregistered custom prop: {entity_id!r}")
        slug = entity_id.split(":", 1)[1]
        rel = hit.get("blend") or f"assets-src/blender/custom/{slug}.blend"
        target = (Path(repo_root).resolve() / rel).resolve()
    else:
        raise ValueError(f"Unknown or disallowed entity_id: {entity_id!r}")
    if not target.is_relative_to(blend_root) or target.suffix != ".blend":
        raise ValueError(f"Blend path escapes assets-src/blender: {target}")
    return target


def capture_session_state(scene=None, pending_entity_id=""):
    """Snapshot transient Studio UI settings before `open_mainfile` replaces `bpy.context.scene`."""
    if scene is not None:
        repo_root = detect_repo_root(scene)
        if repo_root:
            _SESSION_STATE["repo_root"] = repo_root
        _SESSION_STATE["bridge_host"] = getattr(scene, "ib_bridge_host", "127.0.0.1")
        _SESSION_STATE["bridge_port"] = int(getattr(scene, "ib_bridge_port", 4174))
        _SESSION_STATE["auto_push_on_save"] = bool(getattr(scene, "ib_asset_auto_push_on_save", False))
    if pending_entity_id:
        _SESSION_STATE["pending_entity_id"] = pending_entity_id


def restore_session_state(scene=None):
    """Re-apply preserved Studio bridge/repo/entity properties onto the newly loaded scene."""
    if scene is None:
        return
    repo_root = _SESSION_STATE.get("repo_root") or detect_repo_root(scene)
    if repo_root:
        scene.ib_asset_repo_root = repo_root
    host = _SESSION_STATE.get("bridge_host") or os.environ.get("IB_STUDIO_HOST", "")
    if host and hasattr(scene, "ib_bridge_host"):
        scene.ib_bridge_host = host
    port = _SESSION_STATE.get("bridge_port") or int(os.environ.get("IB_STUDIO_PORT", "0") or 0)
    if 1024 <= port <= 65535 and hasattr(scene, "ib_bridge_port"):
        scene.ib_bridge_port = port
    auto_push = _SESSION_STATE.get("auto_push_on_save")
    if auto_push is None:
        auto_push = _default_auto_push_on_save()
    if hasattr(scene, "ib_asset_auto_push_on_save"):
        scene.ib_asset_auto_push_on_save = bool(auto_push)
    pending = _SESSION_STATE.pop("pending_entity_id", "") if "pending_entity_id" in _SESSION_STATE else ""
    _SESSION_STATE["pending_entity_id"] = ""
    eid = pending or scene.get("ib_entity_id") or ""
    if eid in ENTITY_REGISTRY and hasattr(scene, "ib_asset_entity_id"):
        scene.ib_asset_entity_id = eid
        scene.ib_asset_status = f"Loaded {eid}.blend"


def load_entity_blend_in_window(context, entity_id, force=False):
    """Open `<entity_id>.blend` in the current Blender window while keeping the WS bridge alive."""
    scene = getattr(context, "scene", None)
    is_custom = isinstance(entity_id, str) and bool(_CUSTOM_PROP_ID_RE.fullmatch(entity_id))
    if entity_id not in ENTITY_REGISTRY and not is_custom:
        return False, f"Unknown entity: {entity_id}"
    if bpy.data.is_dirty and not force:
        msg = "Unsaved changes — save (Ctrl+S) or retry with Force"
        if scene is not None:
            scene.ib_asset_status = msg
        return False, msg
    repo_root = detect_repo_root(scene)
    if not repo_root:
        msg = "Repo root not found (set Repo Root or IB_ROOT)"
        if scene is not None:
            scene.ib_asset_status = msg
        return False, msg
    try:
        blend_path = resolve_entity_blend_path(repo_root, entity_id)
    except ValueError as err:
        if scene is not None:
            scene.ib_asset_status = str(err)
        return False, str(err)
    if not blend_path.exists():
        msg = f"Missing blend file: {blend_path.name}"
        if scene is not None:
            scene.ib_asset_status = msg
        return False, msg

    capture_session_state(scene, pending_entity_id=entity_id)
    _SESSION_STATE["repo_root"] = repo_root
    bpy.ops.wm.open_mainfile(filepath=str(blend_path), load_ui=False)
    return True, str(blend_path)


def _default_auto_push_on_save():
    return os.environ.get("IB_STUDIO_AUTO_CONNECT") == "1" or os.environ.get("IB_STUDIO_WORKBENCH") == "1"


def export_and_push_active_entity(context):
    """Validate, export active entity GLB into confined live dir, and broadcast `mesh.reload`."""
    scene = context.scene
    entity_id = getattr(scene, "ib_asset_entity_id", "arwing_mk4")
    ok, summary, errors = validate_active_entity(context, entity_id)
    if not ok:
        msg = f"Export blocked by validation: {'; '.join(errors)}"
        scene.ib_asset_status = msg
        return False, "ERROR", msg

    repo_str = detect_repo_root(scene)
    try:
        out_glb = resolve_confined_live_glb(repo_str or ".", entity_id)
        export_entity_glb(context, entity_id, out_glb)
    except (RuntimeError, OSError, ValueError) as err:
        msg = f"GLB export error: {err}"
        scene.ib_asset_status = msg
        return False, "ERROR", msg

    from . import get_client

    client = get_client()
    rev = int(time.time() * 1000)
    url = f"http://{client.host}:{client.port}/live/{entity_id}.glb?rev={rev}"
    if client.token:
        url = f"{url}&token={client.token}"

    if client.is_connected():
        client.send_message("mesh.reload", {"entityId": entity_id, "url": url, "rev": rev})
        msg = f"Pushed {entity_id}.glb ({summary['totalTris']} tris, rev {rev})"
        level = "INFO"
    else:
        msg = f"Exported locally (Offline): {entity_id}.glb ({summary['totalTris']} tris)"
        level = "WARNING"

    scene.ib_asset_status = msg
    return True, level, msg


def trigger_auto_push_on_save(context=None, bypass_debounce=False):
    """Run debounced anti-loop auto-validate & push after `Ctrl+S` when opted in."""
    if _SESSION_STATE["in_auto_push"]:
        return False, "reentrant_skipped"
    now = time.monotonic()
    if not bypass_debounce and (now - _SESSION_STATE["last_auto_push_ts"]) < _AUTO_PUSH_DEBOUNCE_S:
        return False, "debounced"
    ctx = context or bpy.context
    scene = getattr(ctx, "scene", None)
    if scene is None or not getattr(scene, "ib_asset_auto_push_on_save", False):
        return False, "disabled"
    _SESSION_STATE["in_auto_push"] = True
    _SESSION_STATE["last_auto_push_ts"] = now
    try:
        ok, _lvl, msg = export_and_push_active_entity(ctx)
        return ok, msg
    finally:
        _SESSION_STATE["in_auto_push"] = False


def _deferred_auto_push_timer():
    trigger_auto_push_on_save(bpy.context)
    return None


@persistent
def _on_save_post(_filepath):
    """Blender `save_post` handler: schedule debounced Validate + Export & Push on `Ctrl+S`."""
    scene = getattr(bpy.context, "scene", None)
    if scene is None or not getattr(scene, "ib_asset_auto_push_on_save", False):
        return
    if _SESSION_STATE["in_auto_push"]:
        return
    if (time.monotonic() - _SESSION_STATE["last_auto_push_ts"]) < _AUTO_PUSH_DEBOUNCE_S:
        return
    if not bpy.app.timers.is_registered(_deferred_auto_push_timer):
        bpy.app.timers.register(_deferred_auto_push_timer, first_interval=0.05)


@persistent
def _on_load_post(_filepath):
    """Blender `load_post` handler: restore Studio session props and switch viewports to Material Preview."""
    from . import ops_materials

    scene = getattr(bpy.context, "scene", None)
    restore_session_state(scene)
    ops_materials.set_viewport_material_preview(bpy.context)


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


class IB_OT_LoadEntityBlend(bpy.types.Operator):
    """Operator loading any of the 31 entity .blend files in the same Blender window."""

    bl_idname = "ib_studio.load_entity_blend"
    bl_label = "Load"
    bl_description = "Load selected entity .blend in current window (keeps Live-Sync connected)"

    entity_id: StringProperty(name="Entity ID", default="")
    force: BoolProperty(name="Force", default=False)

    def execute(self, context):
        """Open target entity `.blend` in Material Preview while preserving WS connection."""
        scene = context.scene
        eid = self.entity_id.strip() or getattr(scene, "ib_asset_entity_id", "arwing_mk4")
        ok, detail = load_entity_blend_in_window(context, eid, force=self.force)
        if not ok:
            self.report({"WARNING"}, detail)
            return {"CANCELLED"}
        self.report({"INFO"}, f"Loaded {eid}.blend")
        return {"FINISHED"}


class IB_OT_ExportPushMesh(bpy.types.Operator):
    """Operator validating, exporting GLB, and broadcasting mesh.reload."""

    bl_idname = "ib_studio.export_push_mesh"
    bl_label = "Export & Push Mesh"
    bl_description = "Validate, export GLB, and push live reload to Iron Bastion"

    def execute(self, context):
        """Export active entity GLB into confined live dir and push reload event when connected."""
        ok, level, msg = export_and_push_active_entity(context)
        self.report({level}, msg)
        return {"FINISHED"} if ok else {"CANCELLED"}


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
    IB_OT_LoadEntityBlend,
    IB_OT_ValidateAsset,
    IB_OT_ExportPushMesh,
    IB_OT_RollbackMesh,
)


def register_props():
    """Register scene properties and persistent load/save handlers for the 3D Assets live panel."""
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
    bpy.types.Scene.ib_asset_auto_push_on_save = BoolProperty(
        name="Auto-Push on Ctrl+S",
        default=_default_auto_push_on_save(),
        description="Automatically validate, export GLB, and push live mesh reload on Ctrl+S",
    )
    if _on_save_post not in bpy.app.handlers.save_post:
        bpy.app.handlers.save_post.append(_on_save_post)
    if _on_load_post not in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.append(_on_load_post)


def unregister_props():
    """Remove scene properties and handlers registered by this module."""
    if _on_save_post in bpy.app.handlers.save_post:
        bpy.app.handlers.save_post.remove(_on_save_post)
    if _on_load_post in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.remove(_on_load_post)
    if bpy.app.timers.is_registered(_deferred_auto_push_timer):
        bpy.app.timers.unregister(_deferred_auto_push_timer)
    for prop in (
        "ib_asset_entity_id",
        "ib_asset_repo_root",
        "ib_asset_status",
        "ib_asset_auto_push_on_save",
    ):
        if hasattr(bpy.types.Scene, prop):
            delattr(bpy.types.Scene, prop)


def draw_assets_panel(layout, context, connected):
    """Draw the Assets 3D (Live) section inside the N-Panel."""
    _ = connected
    scene = context.scene
    box = layout.box()
    box.label(text="Assets 3D (Live)", icon="MESH_DATA")
    ent_row = box.row(align=True)
    ent_row.prop(scene, "ib_asset_entity_id", text="Entity")
    ent_row.operator("ib_studio.load_entity_blend", text="Load", icon="FILE_FOLDER")
    box.prop(scene, "ib_asset_auto_push_on_save", text="Auto-Push on Ctrl+S")
    box.prop(scene, "ib_asset_repo_root", text="Repo Root")

    row = box.row(align=True)
    row.operator("ib_studio.validate_asset", icon="CHECKMARK")
    row.operator("ib_studio.export_push_mesh", icon="EXPORT")
    box.operator("ib_studio.rollback_mesh", icon="LOOP_BACK")

    status = getattr(scene, "ib_asset_status", "Ready")
    box.label(text=f"Status: {status}", icon="INFO")
