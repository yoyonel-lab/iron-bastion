"""Blender 5.3.0 Level Editor (Phase 2/3): JSON-First v1 & v2 Bishop spline import/export, forks & Live-Sync."""

import json
import math
import os
import re
import secrets
import stat
import time
from pathlib import Path

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, IntProperty, StringProperty

from . import blender_compat, corridor_math, gizmos_corridor

PROPS_COL = "IB_Level_Props"
RINGS_COL = "IB_Level_Rings"
WAVES_COL = "IB_Level_Waves"
RAIL_COL = "IB_Level_Rail"
SEGMENTS_COL = "IB_Level_Segments"
CORRIDOR_SPLINE_OBJ = "IB_Corridor_Spline"
LEVEL_FILENAME_RE = re.compile(r"^(?:sector_\d{2}|index)\.json\Z")
BRANCH_ID_RE = re.compile(r"^[a-zA-Z0-9_-]+\Z")
MAX_CORRIDOR_SPLINE_POINTS = 64
_O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)

PROP_KIND_TO_ASSET = {
    "oilrig": ("scenery", "oilrig"),
    "bastion": ("scenery", "radar_bastion"),
    "seastack": ("scenery", "sea_stack"),
    "canyoncliff": ("scenery", "canyon_cliff"),
    "butte": ("scenery", "canyon_butte"),
    "bridge": ("scenery", "canyon_bridge"),
    "boulder": ("scenery", "canyon_boulder"),
    "junglebank": ("scenery", "jungle_bank"),
    "carbet": ("scenery", "jungle_carbet"),
    "raft": ("scenery", "jungle_raft"),
    "islet": ("scenery", "jungle_islet"),
    "snag": ("scenery", "jungle_snags"),
    "lilies": ("scenery", "jungle_lily"),
    "junglearch": ("scenery", "jungle_arch"),
    "waterfall": ("scenery", "waterfall"),
}

PROP_PROXY_SIZES = {
    "oilrig": (16.0, 14.0, 14.0, (0.88, 0.52, 0.14, 1.0)),
    "bastion": (10.0, 10.0, 18.0, (0.55, 0.62, 0.72, 1.0)),
    "seastack": (8.0, 8.0, 15.0, (0.38, 0.44, 0.48, 1.0)),
    "canyoncliff": (14.0, 18.0, 26.0, (0.76, 0.36, 0.22, 1.0)),
    "butte": (9.0, 9.0, 18.0, (0.82, 0.44, 0.26, 1.0)),
    "bridge": (36.0, 7.2, 15.0, (0.64, 0.66, 0.68, 1.0)),
    "boulder": (6.0, 6.0, 4.5, (0.52, 0.4, 0.32, 1.0)),
    "junglebank": (12.0, 12.0, 16.0, (0.18, 0.56, 0.28, 1.0)),
    "carbet": (8.0, 8.0, 6.5, (0.68, 0.5, 0.3, 1.0)),
    "raft": (4.5, 7.0, 2.8, (0.62, 0.46, 0.26, 1.0)),
    "islet": (10.0, 10.0, 10.0, (0.24, 0.62, 0.32, 1.0)),
    "snag": (5.0, 5.0, 11.0, (0.42, 0.34, 0.24, 1.0)),
    "lilies": (3.2, 3.2, 0.5, (0.28, 0.74, 0.36, 1.0)),
    "junglearch": (32.0, 8.0, 17.0, (0.26, 0.64, 0.34, 1.0)),
    "waterfall": (52.0, 14.0, 14.0, (0.22, 0.78, 0.96, 1.0)),
}

BIOME_ITEMS = [
    ("ocean", "Ocean (S1)", "Offshore sea-stacks, oil rigs & radar bastions"),
    ("canyon", "Red Canyon (S2)", "Sandstone cliffs, desert buttes & river bridges"),
    ("jungle", "Guiana Jungle (S3)", "Emerald canopy, carbets, arches & waterfall"),
]

BOSS_ITEMS = [
    ("iron_bastion", "Iron Bastion", "Ocean carrier dreadnought"),
    ("canyon_goliath", "Canyon Goliath", "Aerial red canyon cruiser"),
    ("mecha_boa", "Mecha-Boa", "Serpentine apex leviathan"),
]

PROP_ITEMS = [(k, k.replace("_", " ").title(), f"Add {k} prop") for k in PROP_KIND_TO_ASSET]

ENEMY_ITEMS = [
    ("xfoil", "X-Foil", "S1 agile fighter"),
    ("interceptor", "Interceptor", "S2 fast dart"),
    ("gunship", "Gunship", "S2 heavy spread"),
    ("wasp", "Wasp", "S3 canopy diver"),
    ("frigate", "Frigate", "S1 heavy cruiser"),
]


def resolve_repo_root(scene=None):
    """Resolve repository root from env, scene property, or addon path."""
    for env_key in ("IRON_BASTION_REPO_ROOT", "IB_ROOT"):
        env_root = os.environ.get(env_key, "").strip()
        if env_root and (Path(env_root) / "assets" / "studio" / "levels").exists():
            return Path(env_root).resolve()
    if scene:
        for prop in ("ib_level_repo_root", "ib_asset_repo_root"):
            raw = getattr(scene, prop, "")
            if raw:
                cand = Path(raw).expanduser()
                if (cand / "assets" / "studio" / "levels").exists():
                    return cand.resolve()
    here = Path(__file__).resolve()
    for p in (here.parent.parent.parent, Path.cwd()):
        if (p / "assets" / "studio" / "levels").exists():
            return p.resolve()
    return Path.cwd().resolve()


def _levels_dir(scene=None):
    d = resolve_repo_root(scene) / "assets" / "studio" / "levels"
    d.mkdir(parents=True, exist_ok=True)
    return d


def resolve_confined_level_path(levels_dir, filename):
    """Resolve `levels_dir/<filename>` strictly confined to `sector_NN.json` or `index.json` without symlinks."""
    if not isinstance(filename, str) or not LEVEL_FILENAME_RE.match(filename):
        raise ValueError(f"Disallowed level filename: {filename!r}")
    raw_dir = Path(levels_dir)
    real_root = os.path.realpath(str(raw_dir))
    raw_cand = os.path.join(str(raw_dir), filename)
    if os.path.islink(raw_cand):
        raise ValueError(f"Refusing symlink level file: {filename}")
    cand = os.path.join(real_root, filename)
    if os.path.islink(cand):
        raise ValueError(f"Refusing symlink level file: {filename}")
    real_cand = os.path.realpath(cand)
    if not real_cand.startswith(real_root + os.sep):
        raise ValueError(f"Level path escaped confinement: {filename}")
    return real_cand


def _read_confined_json(levels_dir, filename):
    target = resolve_confined_level_path(levels_dir, filename)
    fd = os.open(target, os.O_RDONLY | _O_NOFOLLOW)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise ValueError(f"Refusing non-regular level file: {filename}")
    with os.fdopen(fd, "r", encoding="utf-8") as fh:
        return json.load(fh), Path(target)


def _write_confined_json(levels_dir, filename, payload):
    target = resolve_confined_level_path(levels_dir, filename)
    if os.path.lexists(target):
        st = os.lstat(target)
        if not stat.S_ISREG(st.st_mode):
            raise ValueError(f"Refusing non-regular level file: {filename}")
    data = json.dumps(payload, indent=2) + "\n"
    tmp_path = f"{target}.tmp-{os.getpid()}-{secrets.token_hex(6)}"
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | _O_NOFOLLOW, 0o644)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            os.close(fd)
            fd = None
            raise ValueError(f"Refusing non-regular temp level file: {filename}")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fd = None
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)
    except BaseException:
        if fd is not None:
            os.close(fd)
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise
    return Path(target)


def _is_finite_num(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _clamp(value, lo, hi):
    return max(lo, min(hi, float(value)))


def _clamp_point_attrs(attrs):
    roll_deg = _clamp(attrs.get("rollDeg", 0.0), -60.0, 60.0)
    half_width = _clamp(attrs.get("halfWidth", 26.0), 8.0, 80.0)
    min_y = _clamp(attrs.get("minY", 2.2), 0.5, 40.0)
    max_y = _clamp(attrs.get("maxY", 20.5), min_y + 2.01, 80.0)
    speed_mul = _clamp(attrs.get("speedMul", 1.0), 0.4, 2.0)
    return {
        "rollDeg": round(roll_deg, 4),
        "halfWidth": round(half_width, 4),
        "minY": round(min_y, 4),
        "maxY": round(max_y, 4),
        "speedMul": round(speed_mul, 4),
    }


def _collect_branch_deltas(segments):
    out = {}
    for seg in segments or []:
        if not isinstance(seg, dict) or seg.get("kind") != "branch_split":
            continue
        start_s = float(seg.get("startS", 0.0))
        reconv_s = float(seg.get("reconvergeS", seg.get("endS", start_s + 1.0)))
        branches = seg.get("branches")
        if not isinstance(branches, dict):
            continue
        for b_id, b_def in branches.items():
            if not _is_safe_branch_id(b_id) or not isinstance(b_def, dict):
                continue
            out[b_id] = corridor_math.compile_branch_delta(b_id, b_def, start_s, reconv_s)
    return out


def _is_safe_branch_id(branch_id):
    return (
        isinstance(branch_id, str)
        and bool(branch_id.strip())
        and len(branch_id) <= 64
        and branch_id not in corridor_math.DANGEROUS_BRANCH_KEYS
        and bool(BRANCH_ID_RE.match(branch_id))
    )


def _gates_cover_u0(gates):
    return any(g["uRange"][0] <= 0.0 <= g["uRange"][1] for g in gates)


def _get_corridor_spline_obj():
    col = bpy.data.collections.get(RAIL_COL)
    if col is None:
        return None
    obj = col.objects.get(CORRIDOR_SPLINE_OBJ)
    if obj and obj.type == "CURVE" and obj.data.splines:
        return obj
    for cand in col.objects:
        if cand.get("ib_item_type") == "corridor_spline" and cand.type == "CURVE" and cand.data.splines:
            return cand
    return None


def _spawn_corridor_spline_object(col, corridor_spline):
    cdata = bpy.data.curves.new(name=CORRIDOR_SPLINE_OBJ, type="CURVE")
    cdata.dimensions = "3D"
    cdata.bevel_depth = 0.35
    spline = cdata.splines.new("BEZIER")
    pts = corridor_spline.get("points") or []
    if len(pts) > 1:
        spline.bezier_points.add(len(pts) - 1)
    attrs_list = []
    for i, pt in enumerate(pts):
        bp = spline.bezier_points[i]
        bp.handle_left_type = "FREE"
        bp.handle_right_type = "FREE"
        bp.co = blender_compat.three_to_blender(pt["co"])
        bp.handle_left = blender_compat.three_to_blender(pt["handleLeft"])
        bp.handle_right = blender_compat.three_to_blender(pt["handleRight"])
        attrs_list.append(_clamp_point_attrs(pt))
    obj = bpy.data.objects.new(CORRIDOR_SPLINE_OBJ, cdata)
    obj.color = (0.22, 0.85, 1.0, 1.0)
    obj.data.materials.append(_ensure_mat("IB_Mat_CorridorSpline", (0.22, 0.85, 1.0, 1.0)))
    obj["ib_item_type"] = "corridor_spline"
    obj["ib_corridor_point_attrs_json"] = json.dumps(attrs_list)
    obj["ib_corridor_lut_steps"] = int(
        _clamp(corridor_spline.get("lutStepsPerSeg", corridor_math.DEFAULT_CORRIDOR_LUT_STEPS), 8, 256)
    )
    obj["ib_corridor_frame_mode"] = str(corridor_spline.get("frameMode", corridor_math.BISHOP_FRAME_MODE))
    col.objects.link(obj)
    return obj


def _read_corridor_spline_from_scene():
    obj = _get_corridor_spline_obj()
    if obj is None:
        return None
    sp = obj.data.splines[0]
    if sp.type != "BEZIER" or len(sp.bezier_points) < 2:
        return None
    try:
        raw_attrs = json.loads(obj.get("ib_corridor_point_attrs_json", "[]"))
    except (TypeError, ValueError):
        raw_attrs = []
    mat_w = obj.matrix_world
    points = []
    for i, bp in enumerate(sp.bezier_points):
        co = blender_compat.blender_to_three(mat_w @ bp.co)
        hl = blender_compat.blender_to_three(mat_w @ bp.handle_left)
        hr = blender_compat.blender_to_three(mat_w @ bp.handle_right)
        attrs = _clamp_point_attrs(
            raw_attrs[i] if i < len(raw_attrs) and isinstance(raw_attrs[i], dict) else {}
        )
        points.append(
            {
                "co": [round(v, 5) for v in co],
                "handleLeft": [round(v, 5) for v in hl],
                "handleRight": [round(v, 5) for v in hr],
                **attrs,
            }
        )
    return {
        "lutStepsPerSeg": int(
            _clamp(obj.get("ib_corridor_lut_steps", corridor_math.DEFAULT_CORRIDOR_LUT_STEPS), 8, 256)
        ),
        "frameMode": str(obj.get("ib_corridor_frame_mode", corridor_math.BISHOP_FRAME_MODE)),
        "points": points,
    }


def _spawn_segment_marker(col, compiled, idx, seg):
    seg_id = str(seg.get("id", f"seg_{idx:02d}"))
    kind = str(seg.get("kind", "corridor"))
    start_s = float(seg.get("startS", 0.0))
    end_s = float(seg.get("reconvergeS", seg.get("endS", start_s + 1.0)))
    fr = corridor_math.evaluate_corridor_spline(compiled, start_s)
    obj = bpy.data.objects.new(f"IB_Seg_{idx:02d}_{seg_id}", None)
    obj.empty_display_type = "PLAIN_AXES" if kind == "corridor" else "CUBE"
    obj.empty_display_size = 4.5 if kind == "branch_split" else 3.2
    obj.location = blender_compat.three_to_blender((fr["px"], fr["py"], fr["pz"]))
    obj["ib_item_type"] = "segment"
    obj["ib_segment_order"] = int(idx)
    obj["ib_segment_id"] = seg_id
    obj["ib_segment_kind"] = kind
    obj["ib_segment_start_s"] = start_s
    obj["ib_segment_end_s"] = end_s
    obj["ib_segment_json"] = json.dumps(seg)
    col.objects.link(obj)
    return obj


def _rebuild_segment_markers(compiled, segments):
    _clear_col(SEGMENTS_COL)
    seg_col = _get_or_create_col(SEGMENTS_COL)
    for idx, seg in enumerate(segments):
        _spawn_segment_marker(seg_col, compiled, idx, seg)
    return seg_col


def _sanitize_branch_split_segment(seg, start_s, total_len, strict_gates=False):
    reconv_s = _clamp(seg.get("reconvergeS", seg.get("endS", start_s + 100.0)), start_s + 1.0, total_len)
    lead_s = max(
        corridor_math.MIN_BRANCH_TELEGRAPH_LEAD_S,
        float(seg.get("telegraphLeadS", corridor_math.MIN_BRANCH_TELEGRAPH_LEAD_S)),
    )
    raw_branches = seg.get("branches") if isinstance(seg.get("branches"), dict) else {}
    branches = {}
    for b_id, b_def in raw_branches.items():
        if not _is_safe_branch_id(b_id) or not isinstance(b_def, dict):
            continue
        if len(branches) >= 6:
            break
        branches[b_id] = b_def
    gates = []
    for g in seg.get("gates") or []:
        if not isinstance(g, dict):
            continue
        b_id = g.get("branchId")
        if not _is_safe_branch_id(b_id) or b_id not in branches:
            continue
        ur = g.get("uRange")
        if not isinstance(ur, (list, tuple)) or len(ur) != 2:
            continue
        if not _is_finite_num(ur[0]) or not _is_finite_num(ur[1]):
            continue
        u0, u1 = float(ur[0]), float(ur[1])
        if u0 >= u1:
            continue
        entry = {"branchId": b_id, "uRange": [u0, u1]}
        vr = g.get("vRange")
        if (
            isinstance(vr, (list, tuple))
            and len(vr) == 2
            and _is_finite_num(vr[0])
            and _is_finite_num(vr[1])
        ):
            v0, v1 = float(vr[0]), float(vr[1])
            if v0 < v1:
                entry["vRange"] = [v0, v1]
        if g.get("label"):
            entry["label"] = str(g["label"])[:256]
        gates.append(entry)
    if (strict_gates or gates) and len(gates) != 2:
        raise ValueError("branch_split requires exactly 2 gates (binary fork)")
    if len(gates) == 2 and not _gates_cover_u0(gates):
        raise ValueError("branch_split gates must cover u=0")
    default_bid = seg.get("defaultBranchId")
    if not _is_safe_branch_id(default_bid) or default_bid not in branches:
        default_bid = gates[0]["branchId"] if gates else next(iter(branches.keys()), "")
    out = {
        "id": str(seg.get("id", "split"))[:64],
        "kind": "branch_split",
        "startS": round(start_s, 4),
        "reconvergeS": round(reconv_s, 4),
        "telegraphLeadS": round(lead_s, 4),
        "defaultBranchId": default_bid,
        "gates": gates,
        "branches": branches,
    }
    return out, reconv_s


def _read_segments_from_scene(total_len, strict_gates=False):
    col = bpy.data.collections.get(SEGMENTS_COL)
    raw_list = []
    if col:
        for obj in col.objects:
            if obj.get("ib_item_type") != "segment":
                continue
            raw_json = obj.get("ib_segment_json")
            try:
                seg = json.loads(raw_json) if raw_json else {}
            except (TypeError, ValueError):
                seg = {}
            if not isinstance(seg, dict):
                seg = {}
            seg.setdefault("id", str(obj.get("ib_segment_id", obj.name)))
            seg.setdefault("kind", str(obj.get("ib_segment_kind", "corridor")))
            seg.setdefault("startS", float(obj.get("ib_segment_start_s", 0.0)))
            if seg["kind"] == "branch_split":
                seg.setdefault("reconvergeS", float(obj.get("ib_segment_end_s", seg["startS"] + 100.0)))
            else:
                seg.setdefault("endS", float(obj.get("ib_segment_end_s", seg["startS"] + 100.0)))
            raw_list.append((float(seg["startS"]), int(obj.get("ib_segment_order", 0)), seg))

    raw_list.sort(key=lambda item: (item[0], item[1]))
    sanitized = []
    prev_end = 0.0
    for _, _, seg in raw_list:
        start_s = max(prev_end, float(seg.get("startS", prev_end)))
        if start_s >= total_len - 1.0:
            continue
        if seg.get("kind") == "branch_split":
            out, end_s = _sanitize_branch_split_segment(seg, start_s, total_len, strict_gates=strict_gates)
        else:
            end_s = _clamp(seg.get("endS", start_s + 100.0), start_s + 1.0, total_len)
            out = dict(seg)
            out["id"] = str(seg.get("id", "corridor"))[:64]
            out["kind"] = "corridor"
            out["startS"] = round(start_s, 4)
            out["endS"] = round(end_s, 4)
        sanitized.append(out)
        prev_end = end_s
    return sanitized


_syncing_v2_point_props = False


def _sync_v2_point_props(scene, point_index=None):
    global _syncing_v2_point_props
    if _syncing_v2_point_props:
        return
    cs = _read_corridor_spline_from_scene()
    if not cs or not cs["points"]:
        return
    idx = int(getattr(scene, "ib_v2_point_index", 0) if point_index is None else point_index)
    idx = max(0, min(MAX_CORRIDOR_SPLINE_POINTS - 1, len(cs["points"]) - 1, idx))
    pt = cs["points"][idx]
    _syncing_v2_point_props = True
    try:
        if scene.ib_v2_point_index != idx:
            scene.ib_v2_point_index = idx
        scene.ib_v2_floor_y = float(pt["co"][1])
        scene.ib_v2_roll_deg = float(pt["rollDeg"])
        scene.ib_v2_half_width = float(pt["halfWidth"])
        scene.ib_v2_speed_mul = float(pt["speedMul"])
    finally:
        _syncing_v2_point_props = False


def _on_v2_point_index_update(self, _context):
    _sync_v2_point_props(self)


def _refresh_v2_guides_from_scene(scene=None):
    cs = _read_corridor_spline_from_scene()
    if not cs:
        return None
    compiled = corridor_math.compile_corridor_spline(cs)
    total_len = compiled["totalLength"]
    segments = _read_segments_from_scene(total_len)
    ba = {}
    if scene is not None:
        anchor_s = _clamp(getattr(scene, "ib_level_anchor_s", total_len), 1.0, total_len)
        cull_s = max(0.0, float(getattr(scene, "ib_level_cull_s", 180.0)))
        ba = {"anchorS": anchor_s, "backdropCullS": cull_s, "backdropCullZ": -cull_s}
    gizmos_corridor.build_corridor_v2_guides(cs, segments, ba)
    return compiled, cs, segments


def _get_or_create_col(name):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def _clear_col(name):
    col = bpy.data.collections.get(name)
    if col is None:
        return
    for obj in list(col.objects):
        data = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if data and getattr(data, "users", 0) == 0:
            if isinstance(data, bpy.types.Mesh):
                bpy.data.meshes.remove(data)
            elif isinstance(data, bpy.types.Curve):
                bpy.data.curves.remove(data)


def _ensure_mat(name, rgba):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat.node_tree else None
    if bsdf:
        bsdf.inputs["Base Color"].default_value = rgba
    mat.diffuse_color = rgba
    return mat


def _make_box_mesh(name, sx, sy, sz):
    hx, hy, hz = sx * 0.5, sy * 0.5, sz
    verts = [
        (-hx, -hy, 0.0),
        (hx, -hy, 0.0),
        (hx, hy, 0.0),
        (-hx, hy, 0.0),
        (-hx, -hy, hz),
        (hx, -hy, hz),
        (hx, hy, hz),
        (-hx, hy, hz),
    ]
    faces = [
        (0, 1, 2, 3),
        (4, 7, 6, 5),
        (0, 4, 5, 1),
        (1, 5, 6, 2),
        (2, 6, 7, 3),
        (3, 7, 4, 0),
    ]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    return mesh


def _make_torus_proxy_mesh(name, radius=3.6, segs=24):
    verts = []
    edges = []
    for i in range(segs):
        a = (i / segs) * math.tau
        verts.append((math.cos(a) * radius, 0.0, math.sin(a) * radius))
        edges.append((i, (i + 1) % segs))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, edges, [])
    mesh.update()
    return mesh


def _load_asset_collection(repo_root, sub_dir, entity_id):
    """Load the real multi-part `IB_<entity_id>` asset collection from `assets-src/blender/` (cached in bpy.data)."""
    col_name = f"IB_{entity_id}"
    existing = bpy.data.collections.get(col_name)
    if existing is not None:
        return existing
    blend_path = repo_root / "assets-src" / "blender" / sub_dir / f"{entity_id}.blend"
    if not blend_path.exists():
        return None
    try:
        with bpy.data.libraries.load(str(blend_path), link=False) as (data_from, data_to):
            if col_name in data_from.collections:
                data_to.collections = [col_name]
        if data_to.collections and data_to.collections[0] is not None:
            return data_to.collections[0]
    except Exception:
        return None
    return None


def _load_asset_mesh_template(repo_root, prop_kind):
    """Fallback proxy mesh when a `.blend` asset collection is unavailable."""
    tpl_key = f"IB_PropTpl_{prop_kind}"
    existing = bpy.data.meshes.get(tpl_key)
    if existing is not None:
        return existing
    sx, sy, sz, rgba = PROP_PROXY_SIZES.get(prop_kind, (8.0, 8.0, 10.0, (0.6, 0.6, 0.65, 1.0)))
    mesh = _make_box_mesh(tpl_key, sx, sy, sz)
    mesh.materials.append(_ensure_mat(f"IB_Mat_Prop_{prop_kind}", rgba))
    return mesh


def _load_custom_props_registry(repo_root):
    reg_path = Path(repo_root) / "assets" / "studio" / "entities" / "custom_props.json"
    if not reg_path.exists():
        return []
    try:
        doc = json.loads(reg_path.read_text(encoding="utf-8"))
        return list(doc.get("props", []))
    except Exception:
        return []


def _dynamic_prop_items(self, context):
    items = list(PROP_ITEMS)
    try:
        repo_root = (
            resolve_repo_root(context.scene) if context and getattr(context, "scene", None) else Path.cwd()
        )
        for entry in _load_custom_props_registry(repo_root):
            if not isinstance(entry, dict):
                continue
            cid = str(entry.get("id", "")).strip()
            if cid.startswith("custom:"):
                items.append((cid, str(entry.get("label", cid)), f"Custom prop {cid}"))
    except (OSError, ValueError, TypeError, AttributeError, RecursionError):
        pass
    return items


def _spawn_prop_object(col, repo_root, prop, idx, compiled=None, branch_deltas=None):
    kind = str(prop.get("kind", "oilrig"))
    asset_col = None
    if kind.startswith("custom:"):
        slug = kind.split(":", 1)[1]
        asset_col = _load_asset_collection(repo_root, "custom", slug)
    else:
        asset_info = PROP_KIND_TO_ASSET.get(kind)
        asset_col = _load_asset_collection(repo_root, asset_info[0], asset_info[1]) if asset_info else None
    if asset_col is not None:
        obj = bpy.data.objects.new(f"IB_Prop_{kind}_{idx:03d}", None)
        obj.instance_type = "COLLECTION"
        obj.instance_collection = asset_col
        obj.empty_display_size = 1.0
    else:
        mesh = _load_asset_mesh_template(repo_root, kind)
        obj = bpy.data.objects.new(f"IB_Prop_{kind}_{idx:03d}", mesh)

    base_rot_y = float(prop.get("rotY", 0.0))
    has_rail = (
        compiled is not None
        and isinstance(prop.get("s"), (int, float))
        and isinstance(prop.get("u"), (int, float))
    )
    if has_rail:
        s_val = float(prop["s"])
        u_val = float(prop["u"])
        v_val = float(prop.get("v", 0.0))
        branch_id = str(prop.get("branchId", "") or "")
        gtw = bool(prop.get("groundToWater", False))
        delta = (branch_deltas or {}).get(branch_id) if branch_id else None
        (wx, wy, wz), yaw = corridor_math.rail_local_to_world_three(compiled, s_val, u_val, v_val, delta, gtw)
        loc = blender_compat.three_to_blender((wx, wy, wz))
        obj.location = loc
        obj.rotation_euler = (0.0, 0.0, base_rot_y + yaw)
        obj["ib_prop_rail_s"] = s_val
        obj["ib_prop_rail_u"] = u_val
        obj["ib_prop_rail_v"] = v_val
        obj["ib_prop_branch_id"] = branch_id
        obj["ib_prop_exclusive_branch"] = bool(prop.get("exclusiveBranch", False))
        obj["ib_prop_ground_to_water"] = gtw
        obj["ib_prop_base_rot_y"] = base_rot_y
        obj["ib_prop_cached_bl_loc_json"] = json.dumps([float(loc[0]), float(loc[1]), float(loc[2])])
    else:
        loc = blender_compat.three_to_blender(
            (float(prop.get("x", 0.0)), float(prop.get("y", 0.0)), float(prop.get("z", -80.0)))
        )
        obj.location = loc
        obj.rotation_euler = (0.0, 0.0, base_rot_y)

    sc = float(prop.get("scale", 1.0))
    obj.scale = (sc, sc, sc)
    obj["ib_item_type"] = "prop"
    obj["ib_prop_kind"] = kind
    if prop.get("variant") is not None:
        obj["ib_prop_variant"] = json.dumps(prop["variant"])
    if isinstance(prop.get("meta"), dict):
        obj["ib_prop_meta_json"] = json.dumps(prop["meta"])
    col.objects.link(obj)
    return obj


def _spawn_ring_object(col, ring, idx, repo_root=None, compiled=None):
    asset_col = _load_asset_collection(repo_root, "scenery", "gring") if repo_root else None
    if asset_col is not None:
        obj = bpy.data.objects.new(f"IB_Ring_{idx:02d}", None)
        obj.instance_type = "COLLECTION"
        obj.instance_collection = asset_col
        obj.empty_display_size = 1.0
    else:
        mesh = bpy.data.meshes.get("IB_RingTpl") or _make_torus_proxy_mesh("IB_RingTpl")
        obj = bpy.data.objects.new(f"IB_Ring_{idx:02d}", mesh)
    has_rail = (
        compiled is not None
        and isinstance(ring.get("atS"), (int, float))
        and not isinstance(ring.get("atS"), bool)
        and isinstance(ring.get("u"), (int, float))
        and not isinstance(ring.get("u"), bool)
    )
    if has_rail:
        r_s = float(ring["atS"])
        r_u = float(ring["u"])
        r_v = float(ring.get("v", 8.0))
        w_three, yaw = corridor_math.rail_local_to_world_three(compiled, r_s, r_u, r_v)
        obj.location = blender_compat.three_to_blender(w_three)
        obj.rotation_euler = (0.0, 0.0, yaw)
        obj["ib_ring_rail_s"] = r_s
        obj["ib_ring_rail_u"] = r_u
        obj["ib_ring_rail_v"] = r_v
    else:
        obj.location = blender_compat.three_to_blender(
            (float(ring.get("x", 0.0)), float(ring.get("y", 8.0)), float(ring.get("z", -155.0)))
        )
    obj.color = (1.0, 0.82, 0.16, 1.0) if ring.get("isUpgrade") else (0.18, 0.92, 1.0, 1.0)
    obj["ib_item_type"] = "ring"
    obj["ib_ring_upgrade"] = bool(ring.get("isUpgrade", False))
    obj["ib_ring_rel_floor"] = bool(ring.get("relativeToFloor", True))
    col.objects.link(obj)
    return obj


def _spawn_bezier_curve_object(col, curve_def):
    cid = str(curve_def.get("id", "curve_01"))
    cdata = bpy.data.curves.new(name=f"IB_Curve_{cid}", type="CURVE")
    cdata.dimensions = "3D"
    cdata.bevel_depth = 0.25
    spline = cdata.splines.new("BEZIER")
    pts = curve_def.get("points") or []
    if len(pts) > 1:
        spline.bezier_points.add(len(pts) - 1)
    for i, pt in enumerate(pts):
        bp = spline.bezier_points[i]
        bp.handle_left_type = "FREE"
        bp.handle_right_type = "FREE"
        bp.co = blender_compat.three_to_blender(pt["co"])
        bp.handle_left = blender_compat.three_to_blender(pt["handleLeft"])
        bp.handle_right = blender_compat.three_to_blender(pt["handleRight"])
    spline.use_cyclic_u = bool(curve_def.get("closed", False))
    obj = bpy.data.objects.new(f"IB_Curve_{cid}", cdata)
    obj.color = (1.0, 0.36, 0.82, 1.0)
    obj.data.materials.append(_ensure_mat("IB_Mat_BezierCurve", (1.0, 0.36, 0.82, 1.0)))
    obj["ib_item_type"] = "bezier_curve"
    obj["ib_curve_id"] = cid
    obj["ib_curve_duration_s"] = float(curve_def.get("durationSec", 4.0))
    obj["ib_curve_rel_floor"] = bool(curve_def.get("relativeToFloor", False))
    col.objects.link(obj)
    return obj


def _spawn_wave_enemy_marker(col, wave_idx, enemy_idx, en, rel_floor=False):
    obj = bpy.data.objects.new(f"IB_W{wave_idx:02d}_{en.get('kind', 'xfoil')}_{enemy_idx:02d}", None)
    obj.empty_display_type = "CONE"
    obj.empty_display_size = 2.2
    obj.location = blender_compat.three_to_blender(
        (float(en.get("x", 0.0)), float(en.get("y", 10.0)), float(en.get("z", -140.0)))
    )
    obj["ib_item_type"] = "wave_enemy"
    obj["ib_wave_index"] = int(wave_idx)
    obj["ib_enemy_kind"] = str(en.get("kind", "xfoil"))
    obj["ib_enemy_pattern"] = str(en.get("pattern", "weave"))
    obj["ib_enemy_pattern_offset"] = float(en.get("patternOffset", 0.0))
    obj["ib_wave_rel_floor"] = bool(rel_floor)
    if en.get("bezierCurveId"):
        obj["ib_bezier_curve_id"] = str(en["bezierCurveId"])
    col.objects.link(obj)
    return obj


def _load_v2_into_scene(context, level_doc, repo_root, props_col, rings_col, waves_col):
    scene = context.scene
    scene.ib_level_schema_version = "2"
    rail_col = _get_or_create_col(RAIL_COL)
    corridor_spline = level_doc.get("corridorSpline") or {}
    _spawn_corridor_spline_object(rail_col, corridor_spline)
    compiled = corridor_math.compile_corridor_spline(corridor_spline)
    segments = list(level_doc.get("segments") or [])
    branch_deltas = _collect_branch_deltas(segments)
    _rebuild_segment_markers(compiled, segments)

    for i, prop in enumerate((level_doc.get("scenery") or {}).get("props", [])):
        _spawn_prop_object(props_col, repo_root, prop, i, compiled=compiled, branch_deltas=branch_deltas)
    for i, ring in enumerate(level_doc.get("rings", [])):
        _spawn_ring_object(rings_col, ring, i, repo_root=repo_root, compiled=compiled)
    for curve in level_doc.get("bezierCurves", []):
        _spawn_bezier_curve_object(waves_col, curve)

    ba = level_doc.get("bossArena") or {}
    raw_anchor = ba.get("anchorS")
    anchor_s = (
        float(raw_anchor)
        if isinstance(raw_anchor, (int, float)) and not isinstance(raw_anchor, bool) and raw_anchor > 0
        else compiled["totalLength"]
    )
    raw_cull_s = ba.get("backdropCullS")
    raw_cull_z = ba.get("backdropCullZ")
    fallback_cull = (
        abs(float(raw_cull_z))
        if isinstance(raw_cull_z, (int, float)) and not isinstance(raw_cull_z, bool)
        else 180.0
    )
    cull_s = (
        float(raw_cull_s)
        if isinstance(raw_cull_s, (int, float)) and not isinstance(raw_cull_s, bool)
        else fallback_cull
    )
    scene.ib_level_anchor_s = _clamp(anchor_s, 1.0, compiled["totalLength"])
    scene.ib_level_cull_s = max(1.0, cull_s)
    scene.ib_level_cull_z = -max(1.0, cull_s)
    gizmos_corridor.build_corridor_v2_guides(corridor_spline, segments, ba)
    _sync_v2_point_props(scene, 0)
    scene.ib_level_status = (
        f"Loaded S{scene.ib_level_id:02d} v2: {compiled['totalLength']:.0f}m, "
        f"{len(segments)} segs, {len(props_col.objects)} props"
    )


def _validate_level_doc_shape(level_doc):
    if not isinstance(level_doc, dict):
        raise ValueError("Level document must be a JSON object")
    lid = level_doc.get("id", 1)
    if isinstance(lid, bool) or not isinstance(lid, int):
        raise ValueError("Level 'id' must be a finite integer")
    if (
        "scenery" in level_doc
        and level_doc["scenery"] is not None
        and not isinstance(level_doc["scenery"], dict)
    ):
        raise ValueError("Level 'scenery' must be an object")
    if (
        "bossArena" in level_doc
        and level_doc["bossArena"] is not None
        and not isinstance(level_doc["bossArena"], dict)
    ):
        raise ValueError("Level 'bossArena' must be an object")
    sv = level_doc.get("schemaVersion", 1)
    if not _is_finite_num(sv):
        raise ValueError("Level 'schemaVersion' must be a finite number")
    if int(sv) == 2:
        cs = level_doc.get("corridorSpline")
        if not isinstance(cs, dict):
            raise ValueError("v2 level requires 'corridorSpline' object")
        pts = cs.get("points")
        if not isinstance(pts, list) or len(pts) < 2:
            raise ValueError("v2 corridorSpline.points must be a list with >= 2 points")
        for i, pt in enumerate(pts):
            if not isinstance(pt, dict):
                raise ValueError(f"v2 corridorSpline.points[{i}] must be an object")
            for key in ("co", "handleLeft", "handleRight"):
                vec = pt.get(key)
                if (
                    not isinstance(vec, (list, tuple))
                    or len(vec) != 3
                    or not all(_is_finite_num(v) for v in vec)
                ):
                    raise ValueError(f"v2 corridorSpline.points[{i}].{key} must be 3 finite numbers")


def load_level_into_scene(context, level_doc, source_path=None):
    """Populate the Blender 3D scene from a Level Schema v1 or v2 dictionary."""
    _validate_level_doc_shape(level_doc)
    scene = context.scene
    repo_root = resolve_repo_root(scene)

    for col_name in (PROPS_COL, RINGS_COL, WAVES_COL, RAIL_COL, SEGMENTS_COL):
        _clear_col(col_name)
    props_col = _get_or_create_col(PROPS_COL)
    rings_col = _get_or_create_col(RINGS_COL)
    waves_col = _get_or_create_col(WAVES_COL)

    scene["ib_level_meta_json"] = json.dumps(level_doc)
    scene.ib_level_id = int(level_doc.get("id", 1))
    scene.ib_level_name = str(level_doc.get("name", f"SECTOR {scene.ib_level_id:02d}"))
    scene.ib_level_biome = str(level_doc.get("biome", "ocean"))
    scene.ib_level_boss = str(level_doc.get("bossArchetype", "iron_bastion"))
    scene.ib_level_cull_z = float((level_doc.get("bossArena") or {}).get("backdropCullZ", -180.0))
    if source_path:
        scene.ib_level_file = str(source_path)

    if int(level_doc.get("schemaVersion", 1)) == 2 and isinstance(level_doc.get("corridorSpline"), dict):
        _load_v2_into_scene(context, level_doc, repo_root, props_col, rings_col, waves_col)
    else:
        scene.ib_level_schema_version = "1"
        gizmos_corridor.build_corridor_guides(
            level_doc.get("corridor"), level_doc.get("bossArena"), level_doc.get("waterfall")
        )
        for i, prop in enumerate((level_doc.get("scenery") or {}).get("props", [])):
            _spawn_prop_object(props_col, repo_root, prop, i)
        for i, ring in enumerate(level_doc.get("rings", [])):
            _spawn_ring_object(rings_col, ring, i, repo_root=repo_root)
        for curve in level_doc.get("bezierCurves", []):
            _spawn_bezier_curve_object(waves_col, curve)
        for w_idx, wave in enumerate(level_doc.get("waves", [])):
            rel_floor = bool(wave.get("relativeToFloor", False))
            for e_idx, en in enumerate(wave.get("enemies", [])):
                _spawn_wave_enemy_marker(waves_col, w_idx, e_idx, en, rel_floor)
        scene.ib_level_status = (
            f"Loaded S{scene.ib_level_id:02d}: "
            f"{len(props_col.objects)} props, {len(rings_col.objects)} rings, "
            f"{len(level_doc.get('bezierCurves', []))} curves"
        )

    from . import ops_materials

    ops_materials.set_viewport_material_preview(context)
    return level_doc


def _read_prop_extras(obj, entry):
    if "ib_prop_variant" in obj:
        try:
            entry["variant"] = json.loads(obj["ib_prop_variant"])
        except (TypeError, ValueError):
            entry["variant"] = obj["ib_prop_variant"]
    if "ib_prop_meta_json" in obj:
        try:
            entry["meta"] = json.loads(obj["ib_prop_meta_json"])
        except (TypeError, ValueError):
            pass


def _serialize_v2_props(compiled, branch_deltas):
    props = []
    props_col = bpy.data.collections.get(PROPS_COL)
    if not props_col:
        return props
    for obj in props_col.objects:
        if obj.get("ib_item_type") != "prop":
            continue
        branch_id = str(obj.get("ib_prop_branch_id", "") or "")
        excl = bool(obj.get("ib_prop_exclusive_branch", False))
        gtw = bool(obj.get("ib_prop_ground_to_water", False))
        delta = branch_deltas.get(branch_id) if branch_id else None
        has_rail = "ib_prop_rail_s" in obj and "ib_prop_rail_u" in obj
        unmoved = False
        if has_rail and "ib_prop_cached_bl_loc_json" in obj:
            try:
                cached = json.loads(obj["ib_prop_cached_bl_loc_json"])
                dx = float(obj.location[0]) - float(cached[0])
                dy = float(obj.location[1]) - float(cached[1])
                dz = float(obj.location[2]) - float(cached[2])
                unmoved = math.sqrt(dx * dx + dy * dy + dz * dz) <= 1e-3
            except (TypeError, ValueError, IndexError):
                unmoved = False
        if unmoved:
            s_val = float(obj["ib_prop_rail_s"])
            u_val = float(obj["ib_prop_rail_u"])
            v_val = float(obj.get("ib_prop_rail_v", 0.0))
            rot_y = float(obj.get("ib_prop_base_rot_y", obj.rotation_euler[2]))
        else:
            wx, wy, wz = blender_compat.blender_to_three(obj.location)
            s_val, u_val, v_val = corridor_math.world_three_to_rail_local(compiled, wx, wy, wz, delta, gtw)
            _, yaw = corridor_math.rail_local_to_world_three(compiled, s_val, u_val, v_val, delta, gtw)
            rot_y = float(obj.rotation_euler[2]) - yaw if has_rail else float(obj.rotation_euler[2])
        entry = {
            "kind": str(obj.get("ib_prop_kind", "oilrig")),
            "s": round(s_val, 5),
            "u": round(u_val, 5),
            "v": round(v_val, 5),
            "scale": round(float(obj.scale[0]), 6),
            "rotY": round(rot_y, 6),
        }
        if branch_id:
            entry["branchId"] = branch_id
        if excl:
            entry["exclusiveBranch"] = True
        if gtw:
            entry["groundToWater"] = True
        _read_prop_extras(obj, entry)
        props.append(entry)
    return props


def _serialize_v2_scene(context, base):
    scene = context.scene
    corridor_spline = _read_corridor_spline_from_scene()
    if corridor_spline is None:
        corridor_spline = base.get("corridorSpline") or {
            "lutStepsPerSeg": corridor_math.DEFAULT_CORRIDOR_LUT_STEPS,
            "frameMode": corridor_math.BISHOP_FRAME_MODE,
            "points": [
                {"co": [0.0, 0.0, 0.0], "handleLeft": [0.0, 0.0, 120.0], "handleRight": [0.0, 0.0, -120.0]},
                {
                    "co": [0.0, 0.0, -1200.0],
                    "handleLeft": [0.0, 0.0, -1080.0],
                    "handleRight": [0.0, 0.0, -1320.0],
                },
            ],
        }
    compiled = corridor_math.compile_corridor_spline(corridor_spline)
    total_len = compiled["totalLength"]
    segments = _read_segments_from_scene(total_len, strict_gates=True)
    branch_deltas = _collect_branch_deltas(segments)
    props = _serialize_v2_props(compiled, branch_deltas)

    lvl_id = int(getattr(scene, "ib_level_id", base.get("id", 4)))
    biome = str(getattr(scene, "ib_level_biome", base.get("biome", "canyon")))
    boss_arch = str(getattr(scene, "ib_level_boss", base.get("bossArchetype", "canyon_goliath")))
    name = str(getattr(scene, "ib_level_name", base.get("name", f"SECTOR {lvl_id:02d}")))
    anchor_s = _clamp(
        getattr(scene, "ib_level_anchor_s", base.get("bossArena", {}).get("anchorS", total_len)),
        1.0,
        total_len,
    )
    cull_s = max(
        0.0, float(getattr(scene, "ib_level_cull_s", base.get("bossArena", {}).get("backdropCullS", 180.0)))
    )

    boss_arena = dict(base.get("bossArena") or {})
    boss_arena["anchorS"] = round(anchor_s, 4)
    boss_arena["backdropCullS"] = round(cull_s, 4)
    boss_arena["backdropCullZ"] = round(-cull_s, 4)
    boss_arena.setdefault("clearHalfX", 44)
    boss_arena.setdefault("anchoredApproach", True)
    boss_arena.setdefault("anchoredBoss", boss_arch != "mecha_boa")
    boss_arena.setdefault("hasBackdrop", biome == "jungle")
    boss_arena.setdefault(
        "coreHp", 320 if boss_arch == "mecha_boa" else 280 if boss_arch == "canyon_goliath" else 220
    )

    bezier_curves = _read_bezier_curves_from_scene()
    return {
        "schemaVersion": 2,
        "id": lvl_id,
        "key": base.get("key") or f"s{lvl_id}",
        "name": name,
        "biome": biome,
        "bossArchetype": boss_arch,
        "campaignChain": bool(base.get("campaignChain", False)),
        "hashes": base.get("hashes") or [f"#level{lvl_id}", f"#s{lvl_id}", f"#boss{lvl_id}"],
        "corridor": base.get("corridor") or dict(gizmos_corridor.DEFAULT_CORRIDOR, spanZ=355),
        "pacing": dict(base.get("pacing") or {"phase1DurationSec": 48}),
        "bossArena": boss_arena,
        "waterfall": base.get("waterfall"),
        "entryComms": base.get("entryComms"),
        "initialEncounter": base.get("initialEncounter"),
        "corridorSpline": corridor_spline,
        "segments": segments,
        "bezierCurves": bezier_curves,
        "waves": base.get("waves") or [],
        "rings": base.get("rings") or [],
        "scenery": {"props": props},
    }


def _read_bezier_curves_from_scene():
    bezier_curves = []
    waves_col = bpy.data.collections.get(WAVES_COL)
    if not waves_col:
        return bezier_curves
    for obj in waves_col.objects:
        if obj.get("ib_item_type") != "bezier_curve" or obj.type != "CURVE" or not obj.data.splines:
            continue
        sp = obj.data.splines[0]
        if sp.type == "BEZIER" and len(sp.bezier_points) >= 2:
            mat_w = obj.matrix_world
            pts = []
            for bp in sp.bezier_points:
                co_b = mat_w @ bp.co
                hl_b = mat_w @ bp.handle_left
                hr_b = mat_w @ bp.handle_right
                pts.append(
                    {
                        "co": [round(v, 5) for v in blender_compat.blender_to_three(co_b)],
                        "handleLeft": [round(v, 5) for v in blender_compat.blender_to_three(hl_b)],
                        "handleRight": [round(v, 5) for v in blender_compat.blender_to_three(hr_b)],
                    }
                )
            bezier_curves.append(
                {
                    "id": str(obj.get("ib_curve_id", obj.name)),
                    "closed": bool(sp.use_cyclic_u),
                    "durationSec": float(obj.get("ib_curve_duration_s", 4.0)),
                    "relativeToFloor": bool(obj.get("ib_curve_rel_floor", False)),
                    "points": pts,
                }
            )
    return bezier_curves


def serialize_scene_to_level_doc(context):
    """Serialize Blender collections to Level Schema v1 or v2."""
    scene = context.scene
    base = {}
    if "ib_level_meta_json" in scene:
        try:
            base = json.loads(scene["ib_level_meta_json"])
        except (TypeError, ValueError):
            base = {}

    if str(getattr(scene, "ib_level_schema_version", "1")) == "2":
        return _serialize_v2_scene(context, base)

    lvl_id = int(getattr(scene, "ib_level_id", base.get("id", 1)))
    biome = str(getattr(scene, "ib_level_biome", base.get("biome", "ocean")))
    boss_arch = str(getattr(scene, "ib_level_boss", base.get("bossArchetype", "iron_bastion")))
    name = str(getattr(scene, "ib_level_name", base.get("name", f"SECTOR {lvl_id:02d}")))
    cull_z = float(getattr(scene, "ib_level_cull_z", base.get("bossArena", {}).get("backdropCullZ", -180.0)))

    props = []
    props_col = bpy.data.collections.get(PROPS_COL)
    if props_col:
        for obj in props_col.objects:
            if obj.get("ib_item_type") != "prop":
                continue
            tx, ty, tz = blender_compat.blender_to_three(obj.location)
            entry = {
                "kind": str(obj.get("ib_prop_kind", "oilrig")),
                "x": round(tx, 6),
                "y": round(ty, 6),
                "z": round(tz, 6),
                "scale": round(float(obj.scale[0]), 6),
                "rotY": round(float(obj.rotation_euler[2]), 6),
            }
            _read_prop_extras(obj, entry)
            props.append(entry)

    rings = []
    rings_col = bpy.data.collections.get(RINGS_COL)
    if rings_col:
        for obj in rings_col.objects:
            if obj.get("ib_item_type") != "ring":
                continue
            tx, ty, tz = blender_compat.blender_to_three(obj.location)
            rings.append(
                {
                    "x": round(tx, 6),
                    "y": round(ty, 6),
                    "z": round(tz, 6),
                    "isUpgrade": bool(obj.get("ib_ring_upgrade", False)),
                    "relativeToFloor": bool(obj.get("ib_ring_rel_floor", True)),
                }
            )

    bezier_curves = []
    wave_buckets = {}
    waves_col = bpy.data.collections.get(WAVES_COL)
    if waves_col:
        for obj in waves_col.objects:
            itype = obj.get("ib_item_type")
            if itype == "bezier_curve" and obj.type == "CURVE" and obj.data.splines:
                sp = obj.data.splines[0]
                if sp.type == "BEZIER" and len(sp.bezier_points) >= 2:
                    mat_w = obj.matrix_world
                    pts = []
                    for bp in sp.bezier_points:
                        co_b = mat_w @ bp.co
                        hl_b = mat_w @ bp.handle_left
                        hr_b = mat_w @ bp.handle_right
                        pts.append(
                            {
                                "co": [round(v, 5) for v in blender_compat.blender_to_three(co_b)],
                                "handleLeft": [round(v, 5) for v in blender_compat.blender_to_three(hl_b)],
                                "handleRight": [round(v, 5) for v in blender_compat.blender_to_three(hr_b)],
                            }
                        )
                    bezier_curves.append(
                        {
                            "id": str(obj.get("ib_curve_id", obj.name)),
                            "closed": bool(sp.use_cyclic_u),
                            "durationSec": float(obj.get("ib_curve_duration_s", 4.0)),
                            "relativeToFloor": bool(obj.get("ib_curve_rel_floor", False)),
                            "points": pts,
                        }
                    )
            elif itype == "wave_enemy":
                w_idx = int(obj.get("ib_wave_index", 0))
                tx, ty, tz = blender_compat.blender_to_three(obj.location)
                en = {
                    "kind": str(obj.get("ib_enemy_kind", "xfoil")),
                    "x": round(tx, 6),
                    "y": round(ty, 6),
                    "z": round(tz, 6),
                    "patternOffset": float(obj.get("ib_enemy_pattern_offset", 0.0)),
                    "pattern": str(obj.get("ib_enemy_pattern", "weave")),
                }
                if obj.get("ib_bezier_curve_id"):
                    en["bezierCurveId"] = str(obj["ib_bezier_curve_id"])
                bucket = wave_buckets.setdefault(
                    w_idx,
                    {
                        "index": w_idx,
                        "relativeToFloor": bool(obj.get("ib_wave_rel_floor", False)),
                        "enemies": [],
                    },
                )
                bucket["enemies"].append(en)

    base_waves = base.get("waves", [])
    waves = []
    if wave_buckets:
        for w_idx in sorted(wave_buckets.keys()):
            w_out = wave_buckets[w_idx]
            if w_idx < len(base_waves) and isinstance(base_waves[w_idx].get("comms"), dict):
                w_out["comms"] = base_waves[w_idx]["comms"]
            waves.append(w_out)
    elif base_waves:
        waves = base_waves

    boss_arena = dict(base.get("bossArena") or {})
    boss_arena["backdropCullZ"] = cull_z
    boss_arena.setdefault("clearHalfX", 42)
    boss_arena.setdefault("anchoredApproach", True)
    boss_arena.setdefault("anchoredBoss", boss_arch != "mecha_boa")
    boss_arena.setdefault("hasBackdrop", biome == "jungle")
    boss_arena.setdefault(
        "coreHp", 320 if boss_arch == "mecha_boa" else 280 if boss_arch == "canyon_goliath" else 220
    )

    doc = {
        "schemaVersion": 1,
        "id": lvl_id,
        "key": base.get("key") or f"s{lvl_id}",
        "name": name,
        "biome": biome,
        "bossArchetype": boss_arch,
        "campaignChain": bool(base.get("campaignChain", False)),
        "hashes": base.get("hashes") or [f"#level{lvl_id}", f"#s{lvl_id}", f"#boss{lvl_id}"],
        "corridor": base.get("corridor") or dict(gizmos_corridor.DEFAULT_CORRIDOR, spanZ=355),
        "pacing": dict(
            base.get("pacing")
            or {
                "phase1DurationSec": 48,
                "waveStartSec": 2.2,
                "waveIntervalSec": 4.0,
                "maxWaves": len(waves),
                "ringStartSec": 6.0,
                "ringIntervalSec": 8.0,
                "maxRings": len(rings),
                "approachLeadSec": 3.0,
            }
        ),
        "bossArena": boss_arena,
        "waterfall": base.get("waterfall"),
        "entryComms": base.get("entryComms"),
        "initialEncounter": base.get("initialEncounter"),
        "bezierCurves": bezier_curves,
        "waves": waves,
        "rings": rings,
        "scenery": {"props": props},
    }
    doc["pacing"]["maxWaves"] = max(1, len(waves))
    doc["pacing"]["maxRings"] = len(rings)
    return doc


def build_new_sector_template(sector_id, biome="canyon", boss_arch="canyon_goliath", name=None):
    """Generate a rich, playable Sector S4+ JSON-First template with Bézier waves, props, G-Rings & Boss Arena."""
    title = name or f"SECTOR {sector_id:02d} // STUDIO GAUNTLET"
    if biome == "ocean":
        props = [
            {"kind": "oilrig", "x": 0, "y": 0, "z": -78, "scale": 1.32, "rotY": 0, "variant": 0},
            {"kind": "oilrig", "x": -14, "y": 0, "z": -186, "scale": 1.32, "rotY": 0, "variant": 1},
            {"kind": "oilrig", "x": 14, "y": 0, "z": -284, "scale": 1.32, "rotY": 0, "variant": 2},
            {"kind": "bastion", "x": -34, "y": 0, "z": -56, "scale": 1.35, "rotY": 0},
            {"kind": "bastion", "x": 35, "y": 0, "z": -144, "scale": 1.35, "rotY": 0},
            {"kind": "bastion", "x": -35, "y": 0, "z": -236, "scale": 1.35, "rotY": 0},
            {
                "kind": "seastack",
                "x": -36,
                "y": 0,
                "z": -32,
                "scale": 1.38,
                "rotY": 0.4,
                "variant": "tallHeadland",
            },
            {
                "kind": "seastack",
                "x": 38,
                "y": 0,
                "z": -110,
                "scale": 1.38,
                "rotY": 1.2,
                "variant": "shortReef",
            },
            {
                "kind": "seastack",
                "x": -38,
                "y": 0,
                "z": -175,
                "scale": 1.38,
                "rotY": 2.1,
                "variant": "tallMonolith",
            },
            {
                "kind": "seastack",
                "x": 36,
                "y": 0,
                "z": -258,
                "scale": 1.38,
                "rotY": 3.0,
                "variant": "shortUndercut",
            },
        ]
        enemy_main, enemy_alt = "xfoil", "frigate"
    elif biome == "jungle":
        props = [
            {
                "kind": "junglebank",
                "x": -29,
                "y": 0,
                "z": -30,
                "scale": 1.38,
                "rotY": 0.4,
                "variant": "inner_0",
            },
            {
                "kind": "junglebank",
                "x": 29,
                "y": 0,
                "z": -68,
                "scale": 1.38,
                "rotY": 1.1,
                "variant": "inner_1",
            },
            {
                "kind": "junglebank",
                "x": -30,
                "y": 0,
                "z": -120,
                "scale": 1.42,
                "rotY": 2.0,
                "variant": "inner_0",
            },
            {
                "kind": "junglebank",
                "x": 30,
                "y": 0,
                "z": -174,
                "scale": 1.42,
                "rotY": 2.7,
                "variant": "inner_1",
            },
            {"kind": "carbet", "x": -21, "y": 0, "z": -84, "scale": 1.2, "rotY": 0.22},
            {"kind": "carbet", "x": 21, "y": 0, "z": -210, "scale": 1.2, "rotY": 2.92},
            {"kind": "junglearch", "x": 0, "y": 0, "z": -118, "scale": 1.0, "rotY": 0},
            {"kind": "junglearch", "x": 0, "y": 0, "z": -254, "scale": 1.0, "rotY": 0},
            {"kind": "islet", "x": -16, "y": 0, "z": -155, "scale": 1.18, "rotY": 0.8},
            {"kind": "snag", "x": 14, "y": 0, "z": -230, "scale": 1.16, "rotY": 1.5},
        ]
        enemy_main, enemy_alt = "wasp", "cayman"
    else:
        props = [
            {"kind": "canyoncliff", "x": -44, "y": 0, "z": -28, "scale": 1.45, "rotY": 0.3, "variant": 0},
            {"kind": "canyoncliff", "x": 45, "y": 0, "z": -64, "scale": 1.45, "rotY": 1.0, "variant": 1},
            {"kind": "canyoncliff", "x": -46, "y": 0, "z": -108, "scale": 1.45, "rotY": 1.7, "variant": 2},
            {"kind": "canyoncliff", "x": 44, "y": 0, "z": -154, "scale": 1.45, "rotY": 2.4, "variant": 0},
            {"kind": "canyoncliff", "x": -45, "y": 0, "z": -204, "scale": 1.45, "rotY": 3.1, "variant": 1},
            {"kind": "canyoncliff", "x": 46, "y": 0, "z": -258, "scale": 1.45, "rotY": 3.8, "variant": 2},
            {"kind": "butte", "x": -23, "y": 0, "z": -48, "scale": 1.38, "rotY": 0.5, "variant": "tall"},
            {"kind": "butte", "x": 24, "y": 0, "z": -132, "scale": 1.38, "rotY": 1.4, "variant": "short"},
            {"kind": "butte", "x": -22, "y": 0, "z": -212, "scale": 1.38, "rotY": 2.2, "variant": "tall"},
            {"kind": "butte", "x": 23, "y": 0, "z": -286, "scale": 1.38, "rotY": 3.0, "variant": "short"},
            {"kind": "bridge", "x": 0, "y": 0, "z": -106, "scale": 1.0, "rotY": 0},
            {"kind": "bridge", "x": 0, "y": 0, "z": -242, "scale": 1.0, "rotY": 0},
            {"kind": "boulder", "x": -13, "y": 0, "z": -74, "scale": 1.45, "rotY": 0},
            {"kind": "boulder", "x": 14, "y": 0, "z": -180, "scale": 1.45, "rotY": 0},
        ]
        enemy_main, enemy_alt = "interceptor", "gunship"

    curves = [
        {
            "id": f"s{sector_id}_s_swoop_l",
            "closed": False,
            "durationSec": 4.2,
            "relativeToFloor": False,
            "points": [
                {
                    "co": [-18.0, 15.0, -148.0],
                    "handleLeft": [-22.0, 16.0, -162.0],
                    "handleRight": [-10.0, 13.0, -124.0],
                },
                {
                    "co": [14.0, 7.2, -74.0],
                    "handleLeft": [2.0, 9.0, -96.0],
                    "handleRight": [20.0, 6.2, -48.0],
                },
                {
                    "co": [-8.0, 12.5, 16.0],
                    "handleLeft": [6.0, 10.5, -10.0],
                    "handleRight": [-14.0, 13.5, 30.0],
                },
            ],
        },
        {
            "id": f"s{sector_id}_s_swoop_r",
            "closed": False,
            "durationSec": 4.2,
            "relativeToFloor": False,
            "points": [
                {
                    "co": [18.0, 15.0, -148.0],
                    "handleLeft": [22.0, 16.0, -162.0],
                    "handleRight": [10.0, 13.0, -124.0],
                },
                {
                    "co": [-14.0, 7.2, -74.0],
                    "handleLeft": [-2.0, 9.0, -96.0],
                    "handleRight": [-20.0, 6.2, -48.0],
                },
                {
                    "co": [8.0, 12.5, 16.0],
                    "handleLeft": [-6.0, 10.5, -10.0],
                    "handleRight": [14.0, 13.5, 30.0],
                },
            ],
        },
    ]

    waves = [
        {
            "index": 0,
            "relativeToFloor": False,
            "enemies": [
                {
                    "kind": enemy_main,
                    "x": -18,
                    "y": 15,
                    "z": -148,
                    "patternOffset": 0,
                    "pattern": "bezier",
                    "bezierCurveId": curves[0]["id"],
                },
                {
                    "kind": enemy_main,
                    "x": 18,
                    "y": 15,
                    "z": -148,
                    "patternOffset": 0.5,
                    "pattern": "bezier",
                    "bezierCurveId": curves[1]["id"],
                },
            ],
            "comms": {
                "freq": 360,
                "duration": 4.2,
                "speaker": "FOX // LEADER",
                "msg": f"Blender Studio Sector {sector_id:02d} live! Watch the Bézier swoop formation!",
                "color": "#57e6ff",
            },
        },
        {
            "index": 1,
            "relativeToFloor": False,
            "enemies": [
                {"kind": enemy_alt, "x": -10, "y": 11.5, "z": -146, "patternOffset": 0, "pattern": "strafe"},
                {
                    "kind": enemy_main,
                    "x": 12,
                    "y": 13.5,
                    "z": -138,
                    "patternOffset": 1.2,
                    "pattern": "corkscrew",
                },
            ],
        },
        {
            "index": 2,
            "relativeToFloor": False,
            "enemies": [
                {
                    "kind": enemy_main,
                    "x": -18,
                    "y": 15,
                    "z": -148,
                    "patternOffset": 0,
                    "pattern": "bezier",
                    "bezierCurveId": curves[0]["id"],
                },
                {
                    "kind": enemy_main,
                    "x": 18,
                    "y": 15,
                    "z": -148,
                    "patternOffset": 0,
                    "pattern": "bezier",
                    "bezierCurveId": curves[1]["id"],
                },
                {"kind": enemy_alt, "x": 0, "y": 10.0, "z": -152, "patternOffset": 1.5, "pattern": "weave"},
            ],
        },
        {
            "index": 3,
            "relativeToFloor": False,
            "enemies": [
                {
                    "kind": enemy_main,
                    "x": -14,
                    "y": 8.0,
                    "z": -136,
                    "patternOffset": 0,
                    "pattern": "corkscrew",
                },
                {
                    "kind": enemy_main,
                    "x": 0,
                    "y": 14.0,
                    "z": -144,
                    "patternOffset": 0.9,
                    "pattern": "corkscrew",
                },
                {
                    "kind": enemy_main,
                    "x": 14,
                    "y": 8.0,
                    "z": -136,
                    "patternOffset": 1.8,
                    "pattern": "corkscrew",
                },
            ],
        },
        {
            "index": 4,
            "relativeToFloor": False,
            "enemies": [
                {"kind": enemy_alt, "x": -11, "y": 12.0, "z": -148, "patternOffset": 0, "pattern": "strafe"},
                {"kind": enemy_alt, "x": 11, "y": 14.0, "z": -154, "patternOffset": 2.4, "pattern": "strafe"},
            ],
        },
        {
            "index": 5,
            "relativeToFloor": False,
            "enemies": [
                {
                    "kind": enemy_main,
                    "x": -18,
                    "y": 15,
                    "z": -148,
                    "patternOffset": 0,
                    "pattern": "bezier",
                    "bezierCurveId": curves[0]["id"],
                },
                {
                    "kind": enemy_main,
                    "x": 18,
                    "y": 15,
                    "z": -148,
                    "patternOffset": 0,
                    "pattern": "bezier",
                    "bezierCurveId": curves[1]["id"],
                },
            ],
        },
    ]

    rings = [
        {"x": -9.5, "y": 7.5, "z": -155, "isUpgrade": True, "relativeToFloor": True},
        {"x": 9.5, "y": 11.5, "z": -155, "isUpgrade": False, "relativeToFloor": True},
        {"x": 0.0, "y": 8.8, "z": -155, "isUpgrade": True, "relativeToFloor": True},
        {"x": -10.0, "y": 13.0, "z": -155, "isUpgrade": False, "relativeToFloor": True},
    ]

    return {
        "schemaVersion": 1,
        "id": sector_id,
        "key": f"s{sector_id}",
        "name": title,
        "biome": biome,
        "bossArchetype": boss_arch,
        "campaignChain": False,
        "hashes": [f"#level{sector_id}", f"#s{sector_id}", f"#boss{sector_id}"],
        "corridor": {
            "boundX": 26,
            "minY": 2.2,
            "maxY": 20.5,
            "minZ": -310,
            "maxZ": 45,
            "spanZ": 355,
            "plateauY": 0,
        },
        "pacing": {
            "phase1DurationSec": 34,
            "waveStartSec": 2.0,
            "waveIntervalSec": 4.2,
            "maxWaves": len(waves),
            "ringStartSec": 5.5,
            "ringIntervalSec": 7.5,
            "maxRings": len(rings),
            "approachLeadSec": 3.0,
        },
        "bossArena": {
            "backdropCullZ": -140 if boss_arch == "mecha_boa" else -180,
            "clearHalfX": 42,
            "anchoredApproach": True,
            "anchoredBoss": boss_arch != "mecha_boa",
            "hasBackdrop": biome == "jungle",
            "coreHp": 260,
            "introSpeaker": f"S{sector_id:02d} COMMANDER",
            "introMsg": f"Sector {sector_id:02d} custom dreadnought online! Prepare for combat!",
            "defeatSpeaker": f"S{sector_id:02d} COMMANDER",
            "defeatMsg": f"Sector {sector_id:02d} core breached! Studio sector cleared!",
        },
        "waterfall": None,
        "entryComms": {
            "freq": 360,
            "duration": 4.5,
            "speaker": "FOX // LEADER",
            "msg": f"Entering {title} — custom Blender Studio sector!",
            "color": "#57e6ff",
            "ringY": 7.0,
        },
        "initialEncounter": {
            "useWaveIndex": 0,
            "waveCursorStart": 1,
            "ring": {"x": 0, "y": 7.2, "z": -60, "isUpgrade": True},
            "startComms": {
                "freq": 360,
                "duration": 4.4,
                "speaker": "FOX // LEADER",
                "msg": f"Launching {title} — custom Bézier squadrons inbound!",
                "color": "#57e6ff",
            },
        },
        "bezierCurves": curves,
        "waves": waves,
        "rings": rings,
        "scenery": {"props": props},
    }


def build_new_v2_sector_template(sector_id, biome="canyon", boss_arch="canyon_goliath", name=None):
    """Generate a rich, valid `schemaVersion: 2` sector template with 3D Bishop S-bend & branch fork."""
    title = name or f"SECTOR {sector_id:02d} // BISHOP STUDIO V2"
    corridor_spline = {
        "lutStepsPerSeg": corridor_math.DEFAULT_CORRIDOR_LUT_STEPS,
        "frameMode": corridor_math.BISHOP_FRAME_MODE,
        "points": [
            {
                "co": [0.0, 0.0, 0.0],
                "handleLeft": [0.0, 0.0, 140.0],
                "handleRight": [0.0, 0.0, -140.0],
                "rollDeg": 0.0,
                "halfWidth": 24.0,
                "minY": 2.4,
                "maxY": 20.5,
                "speedMul": 1.0,
            },
            {
                "co": [130.0, 8.0, -520.0],
                "handleLeft": [65.0, 4.0, -330.0],
                "handleRight": [190.0, 12.0, -710.0],
                "rollDeg": -12.0,
                "halfWidth": 22.0,
                "minY": 2.4,
                "maxY": 20.5,
                "speedMul": 1.04,
            },
            {
                "co": [30.0, 14.0, -1100.0],
                "handleLeft": [130.0, 13.0, -880.0],
                "handleRight": [-45.0, 12.0, -1260.0],
                "rollDeg": 9.0,
                "halfWidth": 23.0,
                "minY": 2.4,
                "maxY": 21.0,
                "speedMul": 1.0,
            },
            {
                "co": [-95.0, 6.0, -1540.0],
                "handleLeft": [-80.0, 9.0, -1400.0],
                "handleRight": [-95.0, 3.0, -1670.0],
                "rollDeg": 12.0,
                "halfWidth": 22.0,
                "minY": 2.4,
                "maxY": 20.5,
                "speedMul": 1.05,
            },
            {
                "co": [0.0, 0.0, -1920.0],
                "handleLeft": [-20.0, 2.0, -1780.0],
                "handleRight": [0.0, 0.0, -2060.0],
                "rollDeg": 0.0,
                "halfWidth": 26.0,
                "minY": 2.4,
                "maxY": 20.5,
                "speedMul": 1.0,
            },
            {
                "co": [0.0, 0.0, -2420.0],
                "handleLeft": [0.0, 0.0, -2250.0],
                "handleRight": [0.0, 0.0, -2580.0],
                "rollDeg": 0.0,
                "halfWidth": 26.0,
                "minY": 2.4,
                "maxY": 20.5,
                "speedMul": 1.0,
            },
        ],
    }
    props = [
        {
            "kind": "canyoncliff",
            "s": 120.0,
            "u": -46.0,
            "v": 0.0,
            "scale": 1.45,
            "rotY": 0.0,
            "variant": 0,
            "groundToWater": True,
        },
        {
            "kind": "canyoncliff",
            "s": 240.0,
            "u": 46.0,
            "v": 0.0,
            "scale": 1.45,
            "rotY": 0.0,
            "variant": 1,
            "groundToWater": True,
        },
        {"kind": "bridge", "s": 360.0, "u": 0.0, "v": 0.0, "scale": 1.0, "rotY": 0.0, "groundToWater": True},
        {
            "kind": "bridge",
            "s": 1020.0,
            "u": 0.0,
            "v": 0.0,
            "scale": 1.5,
            "rotY": 0.0,
            "branchId": "high_ridge",
            "exclusiveBranch": True,
            "groundToWater": True,
        },
        {
            "kind": "boulder",
            "s": 940.0,
            "u": -9.5,
            "v": 0.0,
            "scale": 1.3,
            "rotY": 0.0,
            "branchId": "low_gorge",
            "groundToWater": True,
        },
        {
            "kind": "boulder",
            "s": 1120.0,
            "u": 9.5,
            "v": 0.0,
            "scale": 1.3,
            "rotY": 0.0,
            "branchId": "low_gorge",
            "groundToWater": True,
        },
        {
            "kind": "butte",
            "s": 1520.0,
            "u": 34.0,
            "v": 0.0,
            "scale": 1.35,
            "rotY": 0.4,
            "variant": "tall",
            "groundToWater": True,
        },
    ]
    return {
        "schemaVersion": 2,
        "id": int(sector_id),
        "key": f"s{int(sector_id)}_v2_studio",
        "name": title,
        "biome": biome,
        "bossArchetype": boss_arch,
        "campaignChain": False,
        "hashes": [f"#level{sector_id}", f"#s{sector_id}", f"#boss{sector_id}"],
        "corridor": {
            "boundX": 26,
            "minY": 2.2,
            "maxY": 20.5,
            "minZ": -310,
            "maxZ": 45,
            "spanZ": 355,
            "plateauY": 0,
        },
        "pacing": {"phase1DurationSec": 48},
        "corridorSpline": corridor_spline,
        "segments": [
            {
                "id": "act1_entry",
                "kind": "corridor",
                "startS": 0.0,
                "endS": 680.0,
                "pacing": {"waveLeadSec": 1.0, "maxDurationSec": 22},
                "waves": [
                    {
                        "atS": 180.0,
                        "enemies": [
                            {"kind": "interceptor", "u": -7.0, "v": 8.5, "ds": 125.0, "pattern": "weave"},
                            {
                                "kind": "interceptor",
                                "u": 7.0,
                                "v": 9.0,
                                "ds": 134.0,
                                "pattern": "weave",
                                "patternOffset": 1.5,
                            },
                        ],
                    }
                ],
                "rings": [{"atS": 320.0, "u": 0.0, "v": 7.8, "isUpgrade": True}],
            },
            {
                "id": "act2_fork",
                "kind": "branch_split",
                "startS": 680.0,
                "reconvergeS": 1360.0,
                "telegraphLeadS": 340.0,
                "defaultBranchId": "high_ridge",
                "gates": [
                    {"branchId": "high_ridge", "uRange": [-26.0, 0.0], "label": "LEFT // HIGH RIDGE (+1500)"},
                    {"branchId": "low_gorge", "uRange": [0.0, 26.0], "label": "RIGHT // LOW GORGE (1.22X)"},
                ],
                "branches": {
                    "high_ridge": {
                        "splineDelta": [
                            {"f": 0.14, "du": -22.0, "dv": 11.0, "dRollDeg": -10.0, "dHalfWidth": -6.0},
                            {"f": 0.5, "du": -24.0, "dv": 13.0, "dRollDeg": -8.0, "dHalfWidth": -6.0},
                            {"f": 0.86, "du": -22.0, "dv": 11.0, "dRollDeg": -8.0, "dHalfWidth": -6.0},
                        ],
                        "waves": [],
                        "rings": [{"atS": 1020.0, "u": 0.0, "v": 7.5, "isUpgrade": True}],
                        "speedMul": 1.0,
                        "rewardBonus": 1500,
                    },
                    "low_gorge": {
                        "splineDelta": [
                            {"f": 0.14, "du": 22.0, "dv": 0.0, "dRollDeg": 10.0, "dHalfWidth": -5.0},
                            {"f": 0.5, "du": 24.0, "dv": 0.0, "dRollDeg": 9.0, "dHalfWidth": -5.0},
                            {"f": 0.86, "du": 22.0, "dv": 0.0, "dRollDeg": 8.0, "dHalfWidth": -5.0},
                        ],
                        "waves": [],
                        "rings": [{"atS": 1020.0, "u": 0.0, "v": 5.5, "isUpgrade": False}],
                        "speedMul": 1.22,
                        "rewardBonus": 0,
                    },
                },
            },
            {
                "id": "act3_approach",
                "kind": "corridor",
                "startS": 1360.0,
                "endS": 1980.0,
                "waves": [],
                "rings": [{"atS": 1580.0, "u": 0.0, "v": 7.5, "isUpgrade": True}],
            },
        ],
        "bossArena": {
            "anchorS": 1980.0,
            "backdropCullS": 180.0,
            "backdropCullZ": -180.0,
            "clearHalfX": 44,
            "anchoredApproach": True,
            "anchoredBoss": boss_arch != "mecha_boa",
            "hasBackdrop": biome == "jungle",
            "coreHp": 260,
        },
        "waterfall": None,
        "entryComms": {
            "freq": 380,
            "duration": 4.2,
            "speaker": "FOX // LEADER",
            "msg": f"Entering {title} — Bishop 3D rail & fork!",
            "color": "#57e6ff",
        },
        "initialEncounter": None,
        "bezierCurves": [],
        "waves": [],
        "rings": [],
        "scenery": {"props": props},
    }


def _update_levels_index(levels_dir, doc):
    try:
        idx, _ = _read_confined_json(levels_dir, "index.json")
    except FileNotFoundError:
        idx = {"schemaVersion": 1, "levels": []}
    fname = f"sector_{int(doc['id']):02d}.json"
    entries = [e for e in idx.get("levels", []) if int(e.get("id", -1)) != int(doc["id"])]
    entries.append(
        {
            "id": int(doc["id"]),
            "key": doc["key"],
            "name": doc["name"],
            "biome": doc["biome"],
            "bossArchetype": doc["bossArchetype"],
            "file": fname,
            "builtin": int(doc["id"]) <= 3,
        }
    )
    entries.sort(key=lambda e: int(e["id"]))
    idx["levels"] = entries
    _write_confined_json(levels_dir, "index.json", idx)


def _next_free_sector_id(levels_dir):
    max_id = 3
    try:
        idx, _ = _read_confined_json(levels_dir, "index.json")
        for e in idx.get("levels", []):
            max_id = max(max_id, int(e.get("id", 3)))
    except FileNotFoundError:
        pass
    return max_id + 1


class IB_OT_LevelLoad(bpy.types.Operator):
    bl_idname = "ib_studio.level_load"
    bl_label = "Load Sector JSON"
    bl_description = "Load sector_0N.json into the Blender 3D corridor viewport"

    sector_id: IntProperty(default=0, min=0, max=99)

    def execute(self, context):
        scene = context.scene
        sid = self.sector_id if self.sector_id > 0 else int(scene.ib_level_id)
        ldir = _levels_dir(scene)
        fname = f"sector_{sid:02d}.json"
        try:
            doc, fpath = _read_confined_json(ldir, fname)
        except (FileNotFoundError, ValueError) as exc:
            self.report({"ERROR"}, f"Cannot load level JSON ({fname}): {exc}")
            return {"CANCELLED"}
        try:
            load_level_into_scene(context, doc, source_path=fpath)
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            self.report({"ERROR"}, f"Invalid level JSON ({fname}): {exc}")
            return {"CANCELLED"}
        self.report({"INFO"}, scene.ib_level_status)
        return {"FINISHED"}


class IB_OT_LevelToggleGuides(bpy.types.Operator):
    bl_idname = "ib_studio.level_toggle_guides"
    bl_label = "Toggle Corridor Guides"
    bl_description = "Show/hide 3D corridor cage, BOSS_BACKDROP_CULL_Z plane & ARENA_CLEAR_HALF_X lanes"

    def execute(self, context):
        vis = gizmos_corridor.toggle_corridor_guides()
        context.scene.ib_level_status = f"Guides: {'ON' if vis else 'OFF'}"
        return {"FINISHED"}


class IB_OT_LevelAddProp(bpy.types.Operator):
    bl_idname = "ib_studio.level_add_prop"
    bl_label = "Add Prop"
    bl_description = "Place a corridor prop at the Blender 3D cursor"

    def execute(self, context):
        scene = context.scene
        repo_root = resolve_repo_root(scene)
        col = _get_or_create_col(PROPS_COL)
        tx, ty, tz = blender_compat.blender_to_three(scene.cursor.location)
        if abs(tz) < 1.0:
            tz = -90.0
        prop = {
            "kind": scene.ib_level_add_prop_kind,
            "x": tx,
            "y": max(0.0, ty),
            "z": tz,
            "scale": 1.3,
            "rotY": 0.0,
        }
        obj = _spawn_prop_object(col, repo_root, prop, len(col.objects))
        scene.ib_level_status = f"Added prop {obj.name} at Z={tz:.1f}"
        return {"FINISHED"}


class IB_OT_LevelAddRing(bpy.types.Operator):
    bl_idname = "ib_studio.level_add_ring"
    bl_label = "Add G-Ring"
    bl_description = "Place a G-Ring gate at the Blender 3D cursor"

    def execute(self, context):
        scene = context.scene
        col = _get_or_create_col(RINGS_COL)
        tx, ty, tz = blender_compat.blender_to_three(scene.cursor.location)
        ring = {
            "x": tx,
            "y": max(3.5, ty if ty > 1.0 else 8.5),
            "z": tz if tz < -10 else -155.0,
            "isUpgrade": True,
        }
        obj = _spawn_ring_object(col, ring, len(col.objects))
        scene.ib_level_status = f"Added G-Ring {obj.name}"
        return {"FINISHED"}


class IB_OT_LevelAddBezierWave(bpy.types.Operator):
    bl_idname = "ib_studio.level_add_bezier_wave"
    bl_label = "Add Bézier Wave"
    bl_description = "Create a 3D Bézier trajectory curve and linked wave enemy"

    def execute(self, context):
        scene = context.scene
        col = _get_or_create_col(WAVES_COL)
        existing_curves = [o for o in col.objects if o.get("ib_item_type") == "bezier_curve"]
        cid = f"s{int(scene.ib_level_id)}_curve_{len(existing_curves) + 1:02d}"
        curve_def = {
            "id": cid,
            "closed": False,
            "durationSec": 4.2,
            "relativeToFloor": False,
            "points": [
                {
                    "co": [-16.0, 14.0, -145.0],
                    "handleLeft": [-20.0, 15.0, -160.0],
                    "handleRight": [-8.0, 12.0, -120.0],
                },
                {
                    "co": [12.0, 8.0, -70.0],
                    "handleLeft": [0.0, 9.0, -90.0],
                    "handleRight": [18.0, 7.0, -45.0],
                },
                {
                    "co": [-6.0, 12.0, 15.0],
                    "handleLeft": [4.0, 11.0, -10.0],
                    "handleRight": [-12.0, 13.0, 30.0],
                },
            ],
        }
        _spawn_bezier_curve_object(col, curve_def)
        w_idx = (
            max(
                [
                    int(o.get("ib_wave_index", -1))
                    for o in col.objects
                    if o.get("ib_item_type") == "wave_enemy"
                ]
                + [-1]
            )
            + 1
        )
        en = {
            "kind": scene.ib_level_add_enemy_kind,
            "x": -16.0,
            "y": 14.0,
            "z": -145.0,
            "pattern": "bezier",
            "bezierCurveId": cid,
            "patternOffset": 0.0,
        }
        _spawn_wave_enemy_marker(col, w_idx, 0, en, False)
        scene.ib_level_status = f"Added Bézier wave #{w_idx} ({cid})"
        return {"FINISHED"}


class IB_OT_LevelNewSector(bpy.types.Operator):
    bl_idname = "ib_studio.level_new_sector"
    bl_label = "New Sector S4+"
    bl_description = "1-click generator creating a playable Sector S4+ JSON + loading it into Blender"

    sector_id: IntProperty(default=0, min=0, max=99)

    def execute(self, context):
        scene = context.scene
        ldir = _levels_dir(scene)
        sid = self.sector_id if self.sector_id >= 4 else _next_free_sector_id(ldir)
        if sid > 99:
            self.report({"ERROR"}, "Sector ID limit (99) reached")
            return {"CANCELLED"}
        doc = build_new_sector_template(sid, biome=scene.ib_level_biome, boss_arch=scene.ib_level_boss)
        fname = f"sector_{sid:02d}.json"
        out_path = _write_confined_json(ldir, fname, doc)
        _update_levels_index(ldir, doc)
        load_level_into_scene(context, doc, source_path=out_path)
        scene.ib_level_status = f"Created S{sid:02d} -> {out_path.name}"
        self.report({"INFO"}, scene.ib_level_status)
        return {"FINISHED"}


class IB_OT_LevelNewV2Sector(bpy.types.Operator):
    bl_idname = "ib_studio.level_new_v2_sector"
    bl_label = "New S4+ v2 (Bishop)"
    bl_description = "Create a schemaVersion 2 Bishop spline sector with branch fork & load it"

    sector_id: IntProperty(default=4, min=0, max=99)
    write_disk: BoolProperty(default=True)

    def execute(self, context):
        scene = context.scene
        ldir = _levels_dir(scene)
        sid = self.sector_id if self.sector_id >= 4 else _next_free_sector_id(ldir)
        if sid > 99:
            self.report({"ERROR"}, "Sector ID limit (99) reached")
            return {"CANCELLED"}
        doc = build_new_v2_sector_template(sid, biome=scene.ib_level_biome, boss_arch=scene.ib_level_boss)
        out_path = None
        if self.write_disk:
            fname = f"sector_{sid:02d}.json"
            out_path = _write_confined_json(ldir, fname, doc)
            _update_levels_index(ldir, doc)
        load_level_into_scene(context, doc, source_path=out_path)
        suffix = f" -> {out_path.name}" if out_path else " (memory)"
        scene.ib_level_status = f"Created v2 S{sid:02d}{suffix}"
        self.report({"INFO"}, scene.ib_level_status)
        return {"FINISHED"}


class IB_OT_LevelV2AddSplinePoint(bpy.types.Operator):
    bl_idname = "ib_studio.level_v2_add_spline_point"
    bl_label = "Add v2 Spline Point"
    bl_description = "Append a new Bishop corridor Bézier control point along the end tangent"

    advance_s: FloatProperty(default=360.0, min=20.0, max=2000.0)
    dx: FloatProperty(default=0.0)
    dy: FloatProperty(default=0.0)
    roll_deg: FloatProperty(default=0.0, min=-60.0, max=60.0)
    half_width: FloatProperty(default=24.0, min=8.0, max=80.0)
    speed_mul: FloatProperty(default=1.0, min=0.4, max=2.0)

    def execute(self, context):
        scene = context.scene
        obj = _get_corridor_spline_obj()
        if obj is None:
            self.report({"ERROR"}, "No IB_Corridor_Spline found in scene")
            return {"CANCELLED"}
        sp = obj.data.splines[0]
        if len(sp.bezier_points) >= MAX_CORRIDOR_SPLINE_POINTS:
            scene.ib_level_status = f"Spline point limit ({MAX_CORRIDOR_SPLINE_POINTS}) reached"
            self.report({"WARNING"}, scene.ib_level_status)
            return {"CANCELLED"}
        last_bp = sp.bezier_points[-1]
        last_co = blender_compat.blender_to_three(obj.matrix_world @ last_bp.co)
        last_hr = blender_compat.blender_to_three(obj.matrix_world @ last_bp.handle_right)
        tx = last_hr[0] - last_co[0]
        ty = last_hr[1] - last_co[1]
        tz = last_hr[2] - last_co[2]
        t_len = math.sqrt(tx * tx + ty * ty + tz * tz)
        if t_len < 1e-6:
            tx, ty, tz = 0.0, 0.0, -1.0
        else:
            tx, ty, tz = tx / t_len, ty / t_len, tz / t_len
        new_co = (
            last_co[0] + tx * self.advance_s + self.dx,
            last_co[1] + ty * self.advance_s + self.dy,
            last_co[2] + tz * self.advance_s,
        )
        handle_len = min(160.0, self.advance_s * 0.35)
        new_hl = (new_co[0] - tx * handle_len, new_co[1] - ty * handle_len, new_co[2] - tz * handle_len)
        new_hr = (new_co[0] + tx * handle_len, new_co[1] + ty * handle_len, new_co[2] + tz * handle_len)

        sp.bezier_points.add(1)
        bp = sp.bezier_points[-1]
        bp.handle_left_type = "FREE"
        bp.handle_right_type = "FREE"
        inv_m = obj.matrix_world.inverted()
        from mathutils import Vector

        bp.co = inv_m @ Vector(blender_compat.three_to_blender(new_co))
        bp.handle_left = inv_m @ Vector(blender_compat.three_to_blender(new_hl))
        bp.handle_right = inv_m @ Vector(blender_compat.three_to_blender(new_hr))

        try:
            attrs_list = json.loads(obj.get("ib_corridor_point_attrs_json", "[]"))
        except (TypeError, ValueError):
            attrs_list = []
        attrs_list.append(
            _clamp_point_attrs(
                {
                    "rollDeg": self.roll_deg,
                    "halfWidth": self.half_width,
                    "minY": 2.4,
                    "maxY": 20.5,
                    "speedMul": self.speed_mul,
                }
            )
        )
        obj["ib_corridor_point_attrs_json"] = json.dumps(attrs_list)
        _refresh_v2_guides_from_scene(scene)
        _sync_v2_point_props(scene, len(sp.bezier_points) - 1)
        scene.ib_level_status = f"Added spline pt #{len(sp.bezier_points) - 1} (+{self.advance_s:.0f}m)"
        return {"FINISHED"}


def _apply_point_profile_attrs(cur, op, scene, use_scene):
    for prop_name, key, min_val in (
        ("roll_deg", "rollDeg", -9000.0),
        ("half_width", "halfWidth", 0.0),
        ("min_y", "minY", 0.0),
        ("max_y", "maxY", 0.0),
        ("speed_mul", "speedMul", 0.0),
    ):
        val = float(getattr(op, prop_name))
        if val > min_val:
            cur[key] = val
        elif use_scene and prop_name in ("roll_deg", "half_width", "speed_mul"):
            cur[key] = float(getattr(scene, f"ib_v2_{prop_name}"))
    return _clamp_point_attrs(cur)


class IB_OT_LevelV2EditPointProfile(bpy.types.Operator):
    bl_idname = "ib_studio.level_v2_edit_point_profile"
    bl_label = "Apply Point Profile"
    bl_description = "Edit position and Bishop profile attributes of a corridor spline control point"

    point_index: IntProperty(default=-1, min=-1, max=63)
    dx: FloatProperty(default=0.0)
    dy: FloatProperty(default=0.0)
    dz: FloatProperty(default=0.0)
    floor_y: FloatProperty(default=-9999.0)
    roll_deg: FloatProperty(default=-9999.0)
    half_width: FloatProperty(default=-1.0)
    min_y: FloatProperty(default=-1.0)
    max_y: FloatProperty(default=-1.0)
    speed_mul: FloatProperty(default=-1.0)
    push_live: BoolProperty(default=False)

    def execute(self, context):
        scene = context.scene
        obj = _get_corridor_spline_obj()
        if obj is None:
            self.report({"ERROR"}, "No IB_Corridor_Spline found in scene")
            return {"CANCELLED"}
        sp = obj.data.splines[0]
        use_scene = self.point_index < 0
        idx = max(
            0, min(len(sp.bezier_points) - 1, int(scene.ib_v2_point_index if use_scene else self.point_index))
        )
        bp = sp.bezier_points[idx]

        co_t = blender_compat.blender_to_three(obj.matrix_world @ bp.co)
        delta_y = self.dy
        if delta_y == 0.0 and self.floor_y > -9000.0:
            delta_y = float(self.floor_y) - co_t[1]
        elif delta_y == 0.0 and use_scene:
            delta_y = float(scene.ib_v2_floor_y) - co_t[1]
        if self.dx != 0.0 or delta_y != 0.0 or self.dz != 0.0:
            from mathutils import Vector

            delta_bl = obj.matrix_world.inverted().to_3x3() @ Vector(
                blender_compat.three_to_blender((self.dx, delta_y, self.dz))
            )
            bp.co = bp.co + delta_bl
            bp.handle_left = bp.handle_left + delta_bl
            bp.handle_right = bp.handle_right + delta_bl

        try:
            attrs_list = json.loads(obj.get("ib_corridor_point_attrs_json", "[]"))
        except (TypeError, ValueError):
            attrs_list = []
        while len(attrs_list) < len(sp.bezier_points):
            attrs_list.append(_clamp_point_attrs({}))
        attrs_list[idx] = _apply_point_profile_attrs(dict(attrs_list[idx]), self, scene, use_scene)
        obj["ib_corridor_point_attrs_json"] = json.dumps(attrs_list)

        _refresh_v2_guides_from_scene(scene)
        _sync_v2_point_props(scene, idx)
        scene.ib_level_status = (
            f"Updated pt #{idx}: roll={attrs_list[idx]['rollDeg']}° "
            f"hw={attrs_list[idx]['halfWidth']}m spd={attrs_list[idx]['speedMul']}x"
        )
        if self.push_live:
            bpy.ops.ib_studio.level_push_live(patch_only=True)
        return {"FINISHED"}


class IB_OT_LevelV2SplitSegment(bpy.types.Operator):
    bl_idname = "ib_studio.level_v2_split_segment"
    bl_label = "Split Corridor Act"
    bl_description = "Split the corridor segment containing split_s into two contiguous acts"

    split_s: FloatProperty(default=-1.0)

    def execute(self, context):
        scene = context.scene
        cs = _read_corridor_spline_from_scene()
        if not cs:
            self.report({"ERROR"}, "No IB_Corridor_Spline found in scene")
            return {"CANCELLED"}
        compiled = corridor_math.compile_corridor_spline(cs)
        try:
            segments = _read_segments_from_scene(compiled["totalLength"])
        except ValueError as exc:
            scene.ib_level_status = f"Invalid segment: {exc}"
            self.report({"ERROR"}, scene.ib_level_status)
            return {"CANCELLED"}
        target_s = float(scene.ib_v2_seek_s if self.split_s < 0.0 else self.split_s)
        updated = []
        did_split = False
        for seg in segments:
            if (
                not did_split
                and seg.get("kind") == "corridor"
                and seg["startS"] + 10.0 < target_s < seg["endS"] - 10.0
            ):
                base_id = seg["id"][:58]
                seg_a = dict(seg, id=f"{base_id}_a", endS=round(target_s, 4))
                seg_b = dict(seg, id=f"{base_id}_b", startS=round(target_s, 4))
                updated.extend([seg_a, seg_b])
                did_split = True
            else:
                updated.append(seg)
        if not did_split:
            self.report({"WARNING"}, f"No corridor segment strictly contains S={target_s:.1f}m")
            return {"CANCELLED"}
        _rebuild_segment_markers(compiled, updated)
        _refresh_v2_guides_from_scene(scene)
        scene.ib_level_status = f"Split segment at S={target_s:.1f}m ({len(updated)} segs)"
        return {"FINISHED"}


class IB_OT_LevelV2AddBranchSplit(bpy.types.Operator):
    bl_idname = "ib_studio.level_v2_add_branch_split"
    bl_label = "Add Branch Fork"
    bl_description = "Insert a branch_split segment enforcing telegraphLeadS >= 315m and u = 0 boundary"

    segment_id: StringProperty(default="fork_split")
    start_s: FloatProperty(default=680.0, min=0.0)
    reconverge_s: FloatProperty(default=1360.0, min=10.0)
    telegraph_lead_s: FloatProperty(default=340.0, min=0.0)
    left_branch_id: StringProperty(default="left_route")
    right_branch_id: StringProperty(default="right_route")
    left_du: FloatProperty(default=-22.0)
    left_dv: FloatProperty(default=10.0)
    right_du: FloatProperty(default=22.0)
    right_dv: FloatProperty(default=0.0)
    d_roll_deg: FloatProperty(default=8.0)
    d_half_width: FloatProperty(default=-6.0)
    push_live: BoolProperty(default=False)

    def execute(self, context):
        scene = context.scene
        cs = _read_corridor_spline_from_scene()
        if not cs:
            self.report({"ERROR"}, "No IB_Corridor_Spline found in scene")
            return {"CANCELLED"}
        compiled = corridor_math.compile_corridor_spline(cs)
        total_len = compiled["totalLength"]
        s0 = _clamp(self.start_s, 0.0, total_len - 20.0)
        s1 = _clamp(self.reconverge_s, s0 + 20.0, total_len)
        lead_s = max(corridor_math.MIN_BRANCH_TELEGRAPH_LEAD_S, float(self.telegraph_lead_s))

        left_id = self.left_branch_id.strip()[:64]
        right_id = self.right_branch_id.strip()[:64]
        if not _is_safe_branch_id(left_id) or not _is_safe_branch_id(right_id) or left_id == right_id:
            self.report({"ERROR"}, "Invalid or duplicate branch IDs")
            return {"CANCELLED"}

        fr_start = corridor_math.evaluate_corridor_spline(compiled, s0)
        hw = max(12.0, float(fr_start["halfWidth"]))
        fork_seg = {
            "id": str(self.segment_id or "fork_split").strip()[:64],
            "kind": "branch_split",
            "startS": round(s0, 4),
            "reconvergeS": round(s1, 4),
            "telegraphLeadS": round(lead_s, 4),
            "defaultBranchId": left_id,
            "gates": [
                {"branchId": left_id, "uRange": [round(-hw, 3), 0.0], "label": left_id.upper()},
                {"branchId": right_id, "uRange": [0.0, round(hw, 3)], "label": right_id.upper()},
            ],
            "branches": {
                left_id: {
                    "splineDelta": [
                        {
                            "f": 0.15,
                            "du": self.left_du * 0.9,
                            "dv": self.left_dv * 0.9,
                            "dRollDeg": -self.d_roll_deg,
                            "dHalfWidth": self.d_half_width,
                        },
                        {
                            "f": 0.5,
                            "du": self.left_du,
                            "dv": self.left_dv,
                            "dRollDeg": -self.d_roll_deg,
                            "dHalfWidth": self.d_half_width,
                        },
                        {
                            "f": 0.85,
                            "du": self.left_du * 0.9,
                            "dv": self.left_dv * 0.9,
                            "dRollDeg": -self.d_roll_deg,
                            "dHalfWidth": self.d_half_width,
                        },
                    ],
                    "waves": [],
                    "rings": [],
                    "speedMul": 1.0,
                    "rewardBonus": 1000,
                },
                right_id: {
                    "splineDelta": [
                        {
                            "f": 0.15,
                            "du": self.right_du * 0.9,
                            "dv": self.right_dv * 0.9,
                            "dRollDeg": self.d_roll_deg,
                            "dHalfWidth": self.d_half_width,
                        },
                        {
                            "f": 0.5,
                            "du": self.right_du,
                            "dv": self.right_dv,
                            "dRollDeg": self.d_roll_deg,
                            "dHalfWidth": self.d_half_width,
                        },
                        {
                            "f": 0.85,
                            "du": self.right_du * 0.9,
                            "dv": self.right_dv * 0.9,
                            "dRollDeg": self.d_roll_deg,
                            "dHalfWidth": self.d_half_width,
                        },
                    ],
                    "waves": [],
                    "rings": [],
                    "speedMul": 1.15,
                    "rewardBonus": 0,
                },
            },
        }

        try:
            segments = _read_segments_from_scene(total_len)
        except ValueError as exc:
            scene.ib_level_status = f"Invalid segment: {exc}"
            self.report({"ERROR"}, scene.ib_level_status)
            return {"CANCELLED"}
        updated = []
        for seg in segments:
            seg_start = float(seg["startS"])
            seg_end = float(seg.get("reconvergeS", seg.get("endS", seg_start)))
            if seg_end <= s0 or seg_start >= s1:
                updated.append(seg)
            elif seg.get("kind") == "corridor":
                if seg_start < s0 - 1.0:
                    updated.append(dict(seg, id=f"{seg['id'][:56]}_pre", endS=round(s0, 4)))
                if seg_end > s1 + 1.0:
                    updated.append(dict(seg, id=f"{seg['id'][:55]}_post", startS=round(s1, 4)))
        existing_ids = {str(s.get("id", "")) for s in updated}
        base_fid = fork_seg["id"]
        suffix = 2
        while fork_seg["id"] in existing_ids:
            fork_seg["id"] = f"{base_fid[:58]}_{suffix}"
            suffix += 1
        updated.append(fork_seg)
        updated.sort(key=lambda s: float(s["startS"]))
        _rebuild_segment_markers(compiled, updated)
        _refresh_v2_guides_from_scene(scene)
        scene.ib_level_status = f"Added fork '{fork_seg['id']}' [{s0:.0f}..{s1:.0f}m, lead={lead_s:.0f}m]"
        if self.push_live:
            bpy.ops.ib_studio.level_push_live(patch_only=True)
        return {"FINISHED"}


class IB_OT_LevelV2EditBranchDelta(bpy.types.Operator):
    bl_idname = "ib_studio.level_v2_edit_branch_delta"
    bl_label = "Edit Branch Delta"
    bl_description = "Edit splineDelta offsets for a branch inside a branch_split segment"

    segment_id: StringProperty(default="")
    branch_id: StringProperty(default="")
    du: FloatProperty(default=0.0)
    dv: FloatProperty(default=0.0)
    d_roll_deg: FloatProperty(default=0.0)
    d_half_width: FloatProperty(default=0.0)
    speed_mul: FloatProperty(default=1.0, min=0.5, max=2.0)
    push_live: BoolProperty(default=False)

    def execute(self, context):
        scene = context.scene
        cs = _read_corridor_spline_from_scene()
        if not cs:
            self.report({"ERROR"}, "No IB_Corridor_Spline found in scene")
            return {"CANCELLED"}
        compiled = corridor_math.compile_corridor_spline(cs)
        try:
            segments = _read_segments_from_scene(compiled["totalLength"])
        except ValueError as exc:
            scene.ib_level_status = f"Invalid segment: {exc}"
            self.report({"ERROR"}, scene.ib_level_status)
            return {"CANCELLED"}
        target_seg = None
        for seg in segments:
            if seg.get("kind") != "branch_split":
                continue
            if not self.segment_id or seg.get("id") == self.segment_id:
                target_seg = seg
                break
        if target_seg is None:
            self.report({"ERROR"}, "No matching branch_split segment found")
            return {"CANCELLED"}
        branches = target_seg.get("branches") or {}
        bid = self.branch_id or next(iter(branches.keys()), "")
        if not _is_safe_branch_id(bid) or bid not in branches:
            self.report({"ERROR"}, f"Branch not found: {bid!r}")
            return {"CANCELLED"}
        branches[bid]["speedMul"] = round(_clamp(self.speed_mul, 0.5, 2.0), 4)
        branches[bid]["splineDelta"] = [
            {
                "f": 0.15,
                "du": round(self.du * 0.9, 4),
                "dv": round(self.dv * 0.9, 4),
                "dRollDeg": round(self.d_roll_deg, 4),
                "dHalfWidth": round(self.d_half_width, 4),
            },
            {
                "f": 0.5,
                "du": round(self.du, 4),
                "dv": round(self.dv, 4),
                "dRollDeg": round(self.d_roll_deg, 4),
                "dHalfWidth": round(self.d_half_width, 4),
            },
            {
                "f": 0.85,
                "du": round(self.du * 0.9, 4),
                "dv": round(self.dv * 0.9, 4),
                "dRollDeg": round(self.d_roll_deg, 4),
                "dHalfWidth": round(self.d_half_width, 4),
            },
        ]
        _rebuild_segment_markers(compiled, segments)
        _refresh_v2_guides_from_scene(scene)
        scene.ib_level_status = (
            f"Updated branch {target_seg['id']}.{bid} (du={self.du:.1f}, dv={self.dv:.1f})"
        )
        if self.push_live:
            bpy.ops.ib_studio.level_push_live(patch_only=True)
        return {"FINISHED"}


class IB_OT_LevelV2RefreshGuides(bpy.types.Operator):
    bl_idname = "ib_studio.level_v2_refresh_guides"
    bl_label = "Refresh Corridor Guides"
    bl_description = "Rebuild IB_Level_Guides from current scene corridor spline, segments & boss arena"

    def execute(self, context):
        scene = context.scene
        if str(getattr(scene, "ib_level_schema_version", "1")) == "2":
            try:
                res = _refresh_v2_guides_from_scene(scene)
            except ValueError as exc:
                scene.ib_level_status = f"Invalid v2 guides: {exc}"
                self.report({"ERROR"}, scene.ib_level_status)
                return {"CANCELLED"}
            if res is None:
                self.report({"ERROR"}, "No IB_Corridor_Spline found in scene")
                return {"CANCELLED"}
            scene.ib_level_status = "Refreshed v2 Bishop guides"
        else:
            doc = serialize_scene_to_level_doc(context)
            gizmos_corridor.build_corridor_guides(
                doc.get("corridor"), doc.get("bossArena"), doc.get("waterfall")
            )
            scene.ib_level_status = "Refreshed v1 corridor guides"
        return {"FINISHED"}


class IB_OT_LevelExportJson(bpy.types.Operator):
    bl_idname = "ib_studio.level_export_json"
    bl_label = "Export Sector JSON"
    bl_description = "Export current Blender corridor scene to assets/studio/levels/sector_0N.json"

    def execute(self, context):
        scene = context.scene
        ldir = _levels_dir(scene)
        try:
            doc = serialize_scene_to_level_doc(context)
            fname = f"sector_{int(doc['id']):02d}.json"
            out_path = _write_confined_json(ldir, fname, doc)
            _update_levels_index(ldir, doc)
        except ValueError as exc:
            scene.ib_level_status = f"Export error: {exc}"
            self.report({"ERROR"}, scene.ib_level_status)
            return {"CANCELLED"}
        scene["ib_level_meta_json"] = json.dumps(doc)
        scene.ib_level_file = str(out_path)
        extra = (
            f"{len(doc.get('segments', []))} segs"
            if doc.get("schemaVersion") == 2
            else f"{len(doc['bezierCurves'])} curves"
        )
        scene.ib_level_status = f"Exported {out_path.name} ({len(doc['scenery']['props'])} props, {extra})"
        self.report({"INFO"}, scene.ib_level_status)
        return {"FINISHED"}


class IB_OT_LevelPushLive(bpy.types.Operator):
    bl_idname = "ib_studio.level_push_live"
    bl_label = "Push Level Live"
    bl_description = "Push current Blender level layout & splines live to Iron Bastion via level.patch"

    patch_only: BoolProperty(default=False)

    def execute(self, context):
        from . import get_client

        client = get_client()
        if not client.is_connected():
            self.report({"WARNING"}, "Not connected to Studio Bridge")
            return {"CANCELLED"}
        try:
            doc = serialize_scene_to_level_doc(context)
        except ValueError as exc:
            context.scene.ib_level_status = f"Live Push error: {exc}"
            self.report({"ERROR"}, context.scene.ib_level_status)
            return {"CANCELLED"}
        msg_id = f"lvl-push-{int(time.time() * 1000)}"
        if self.patch_only and doc.get("schemaVersion") == 2:
            payload = {
                "action": "patch",
                "levelId": int(doc["id"]),
                "corridorSpline": doc["corridorSpline"],
                "segments": doc["segments"],
                "bossArena": doc["bossArena"],
                "props": doc["scenery"]["props"],
            }
        else:
            payload = {"action": "replace", "level": doc}
        sent = client.send_message("level.patch", payload, msg_id=msg_id)
        if not sent:
            context.scene.ib_level_status = f"Live Push failed S{int(doc['id']):02d} (socket error)"
            self.report({"ERROR"}, context.scene.ib_level_status)
            return {"CANCELLED"}
        context.scene["ib_level_pending_id"] = msg_id
        mode = "patch" if payload["action"] == "patch" else "replace"
        context.scene.ib_level_status = (
            f"Sent live {mode} S{int(doc['id']):02d} ({len(doc['scenery']['props'])} props, awaiting ACK)"
        )
        self.report({"INFO"}, context.scene.ib_level_status)
        return {"FINISHED"}


class IB_OT_LevelTeleportS(bpy.types.Operator):
    bl_idname = "ib_studio.level_teleport_s"
    bl_label = "Seek Arc-Length S"
    bl_description = "Teleport live Iron Bastion v2 rail cursor to arc-length S"

    s_override: FloatProperty(default=-1.0)

    def execute(self, context):
        from . import get_client

        client = get_client()
        if not client.is_connected():
            self.report({"WARNING"}, "Not connected to Studio Bridge")
            return {"CANCELLED"}
        scene = context.scene
        target_s = float(scene.ib_v2_seek_s if self.s_override < 0.0 else self.s_override)
        target_s = _clamp(target_s, 0.0, 20000.0)
        msg_id = f"lvl-tps-{int(time.time() * 1000)}"
        sent = client.send_message(
            "level.patch",
            {"action": "teleport", "levelId": int(scene.ib_level_id), "s": round(target_s, 3)},
            msg_id=msg_id,
        )
        if not sent:
            scene.ib_level_status = f"Seek S failed S{int(scene.ib_level_id):02d} (socket error)"
            self.report({"ERROR"}, scene.ib_level_status)
            return {"CANCELLED"}
        scene["ib_level_pending_id"] = msg_id
        scene.ib_level_status = (
            f"Seek S sent S{int(scene.ib_level_id):02d} -> S={target_s:.1f}m (awaiting ACK)"
        )
        self.report({"INFO"}, scene.ib_level_status)
        return {"FINISHED"}


class IB_OT_LevelTeleportZ(bpy.types.Operator):
    bl_idname = "ib_studio.level_teleport_z"
    bl_label = "Teleport Game to Blender Z"
    bl_description = "Teleport live Iron Bastion corridor scroll to Blender active object or 3D cursor Z"

    z_override: FloatProperty(default=9999.0)

    def execute(self, context):
        from . import get_client

        client = get_client()
        if not client.is_connected():
            self.report({"WARNING"}, "Not connected to Studio Bridge")
            return {"CANCELLED"}
        scene = context.scene
        if abs(self.z_override) < 5000.0:
            target_z = float(self.z_override)
        else:
            obj = getattr(context, "active_object", None)
            src = obj.location if obj is not None else scene.cursor.location
            _, _, target_z = blender_compat.blender_to_three(src)
        target_z = max(-2400.0, min(100.0, float(target_z)))
        msg_id = f"lvl-tp-{int(time.time() * 1000)}"
        sent = client.send_message(
            "level.patch",
            {"action": "teleport", "levelId": int(scene.ib_level_id), "z": round(target_z, 3)},
            msg_id=msg_id,
        )
        if not sent:
            scene.ib_level_status = f"Teleport failed S{int(scene.ib_level_id):02d} (socket error)"
            self.report({"ERROR"}, scene.ib_level_status)
            return {"CANCELLED"}
        scene["ib_level_pending_id"] = msg_id
        scene.ib_level_status = (
            f"Teleport sent S{int(scene.ib_level_id):02d} -> Z={target_z:.1f}m (awaiting ACK)"
        )
        self.report({"INFO"}, scene.ib_level_status)
        return {"FINISHED"}


class IB_OT_RegisterCustomProp(bpy.types.Operator):
    """Export active Blender scene as a `custom:<slug>` GLB prop and register it without editing JS."""

    bl_idname = "ib_studio.register_custom_prop"
    bl_label = "Register Custom Prop"
    bl_description = "Export active scene to assets/studio/entities/<slug>.glb and register custom:<slug>"

    def execute(self, context):
        import re as _re

        scene = context.scene
        slug = _re.sub(r"[^a-z0-9_]", "_", getattr(scene, "ib_custom_prop_slug", "").strip().lower()).strip(
            "_"
        )
        if not slug:
            scene.ib_level_status = "Custom prop slug required (a-z, 0-9, _)"
            return {"CANCELLED"}
        repo_root = resolve_repo_root(scene)
        ent_dir = repo_root / "assets" / "studio" / "entities"
        ent_dir.mkdir(parents=True, exist_ok=True)
        glb_path = ent_dir / f"{slug}.glb"
        blend_dir = repo_root / "assets-src" / "blender" / "custom"
        blend_dir.mkdir(parents=True, exist_ok=True)
        blend_path = blend_dir / f"{slug}.blend"
        from . import ops_assets

        try:
            ops_assets.export_entity_glb(context, f"custom:{slug}", glb_path, include_materials=True)
            bpy.ops.wm.save_as_mainfile(filepath=str(blend_path), copy=True, compress=True)
        except Exception as exc:
            scene.ib_level_status = f"Custom prop export failed: {exc}"
            self.report({"ERROR"}, scene.ib_level_status)
            return {"CANCELLED"}
        for bak in (blend_path.with_suffix(".blend1"), blend_path.with_suffix(".blend2")):
            if bak.exists():
                bak.unlink()
        reg_path = ent_dir / "custom_props.json"
        doc = (
            json.loads(reg_path.read_text(encoding="utf-8"))
            if reg_path.exists()
            else {"schemaVersion": 1, "props": []}
        )
        cid = f"custom:{slug}"
        props = [p for p in doc.get("props", []) if p.get("id") != cid]
        props.append(
            {
                "id": cid,
                "label": f"Custom: {slug}",
                "glb": f"assets/studio/entities/{slug}.glb",
                "blend": f"assets-src/blender/custom/{slug}.blend",
                "defaultScale": 1.0,
                "obsClass": "heavy_structure",
            }
        )
        doc["props"] = props
        reg_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
        scene.ib_level_status = f"Registered {cid} -> {glb_path.name}"
        self.report({"INFO"}, scene.ib_level_status)
        return {"FINISHED"}


def draw_level_editor_panel(layout, context, connected):
    """Draw the Level Design Studio section (v1 / v2 Live) in the Iron Bastion N-Panel."""
    scene = context.scene
    schema_v = str(getattr(scene, "ib_level_schema_version", "1"))
    box = layout.box()
    box.label(text=f"Level Editor (v1 / v2 Live) [v{schema_v}]", icon="WORLD_DATA")

    row = box.row(align=True)
    row.prop(scene, "ib_level_id", text="Sector")
    row.operator("ib_studio.level_load", text="Load", icon="FILE_FOLDER")
    row.operator("ib_studio.level_toggle_guides", text="Guides", icon="GRID")

    box.prop(scene, "ib_level_name", text="Name")
    row_cfg = box.row(align=True)
    row_cfg.prop(scene, "ib_level_biome", text="")
    row_cfg.prop(scene, "ib_level_boss", text="")
    if schema_v == "2":
        row_b = box.row(align=True)
        row_b.prop(scene, "ib_level_anchor_s", text="Anchor S")
        row_b.prop(scene, "ib_level_cull_s", text="Cull S")
    else:
        box.prop(scene, "ib_level_cull_z", text="Boss Cull Z")

    add_row = box.row(align=True)
    add_row.prop(scene, "ib_level_add_prop_kind", text="")
    add_row.operator("ib_studio.level_add_prop", text="+Prop", icon="ADD")

    cust_row = box.row(align=True)
    cust_row.prop(scene, "ib_custom_prop_slug", text="Custom")
    cust_row.operator("ib_studio.register_custom_prop", text="Register", icon="ASSET_MANAGER")

    wave_row = box.row(align=True)
    wave_row.prop(scene, "ib_level_add_enemy_kind", text="")
    wave_row.operator("ib_studio.level_add_bezier_wave", text="+Bézier", icon="CURVE_BEZCURVE")
    wave_row.operator("ib_studio.level_add_ring", text="+Ring", icon="MESH_TORUS")

    io_row = box.row(align=True)
    io_row.operator("ib_studio.level_new_sector", text="New S4+", icon="FILE_NEW")
    io_row.operator("ib_studio.level_new_v2_sector", text="+New S4+ v2", icon="CURVE_PATH")
    io_row.operator("ib_studio.level_export_json", text="Export JSON", icon="EXPORT")

    if schema_v == "2":
        v2_box = box.box()
        v2_box.label(text="Bishop 3D Rail (v2)", icon="CURVE_BEZCURVE")
        p_row = v2_box.row(align=True)
        p_row.prop(scene, "ib_v2_point_index", text="Pt")
        p_row.prop(scene, "ib_v2_floor_y", text="Floor Y")
        pr_row = v2_box.row(align=True)
        pr_row.prop(scene, "ib_v2_roll_deg", text="Roll°")
        pr_row.prop(scene, "ib_v2_half_width", text="HalfW")
        pr_row.prop(scene, "ib_v2_speed_mul", text="Spd x")
        op_row = v2_box.row(align=True)
        op_row.operator("ib_studio.level_v2_edit_point_profile", text="Apply Profile", icon="CHECKMARK")
        op_row.operator("ib_studio.level_v2_add_spline_point", text="+Point", icon="ADD")
        seg_row = v2_box.row(align=True)
        seg_row.operator("ib_studio.level_v2_split_segment", text="Split Act", icon="MOD_EXPLODE")
        seg_row.operator("ib_studio.level_v2_add_branch_split", text="+Branch Fork", icon="PLUGIN")
        seg_row.operator("ib_studio.level_v2_refresh_guides", text="Refresh", icon="FILE_REFRESH")
        seek_row = v2_box.row(align=True)
        seek_row.prop(scene, "ib_v2_seek_s", text="Seek S")
        seek_op = seek_row.operator("ib_studio.level_teleport_s", text="Seek", icon="TRACKING")
        seek_op.s_override = -1.0

    live_row = box.row(align=True)
    live_row.enabled = connected
    push_rep = live_row.operator("ib_studio.level_push_live", text="Push Live", icon="PLAY")
    push_rep.patch_only = False
    if schema_v == "2":
        push_pat = live_row.operator("ib_studio.level_push_live", text="Patch Live", icon="FILE_REFRESH")
        push_pat.patch_only = True
    live_row.operator("ib_studio.level_teleport_z", text="Teleport Z", icon="TRACKING")

    if getattr(scene, "ib_level_status", ""):
        box.label(text=scene.ib_level_status, icon="INFO")


CLASSES = (
    IB_OT_LevelLoad,
    IB_OT_LevelToggleGuides,
    IB_OT_LevelAddProp,
    IB_OT_LevelAddRing,
    IB_OT_LevelAddBezierWave,
    IB_OT_LevelNewSector,
    IB_OT_LevelNewV2Sector,
    IB_OT_LevelV2AddSplinePoint,
    IB_OT_LevelV2EditPointProfile,
    IB_OT_LevelV2SplitSegment,
    IB_OT_LevelV2AddBranchSplit,
    IB_OT_LevelV2EditBranchDelta,
    IB_OT_LevelV2RefreshGuides,
    IB_OT_LevelExportJson,
    IB_OT_LevelPushLive,
    IB_OT_LevelTeleportZ,
    IB_OT_LevelTeleportS,
    IB_OT_RegisterCustomProp,
)


def register_props():
    bpy.types.Scene.ib_level_id = IntProperty(default=1, min=1, max=99, name="Sector ID")
    bpy.types.Scene.ib_level_name = StringProperty(default="SECTOR 01 // IRON BASTION", name="Sector Name")
    bpy.types.Scene.ib_level_biome = EnumProperty(items=BIOME_ITEMS, default="ocean", name="Biome")
    bpy.types.Scene.ib_level_boss = EnumProperty(
        items=BOSS_ITEMS, default="iron_bastion", name="Boss Archetype"
    )
    bpy.types.Scene.ib_level_cull_z = FloatProperty(
        default=-180.0, min=-400.0, max=0.0, name="Boss Backdrop Cull Z"
    )
    bpy.types.Scene.ib_level_schema_version = EnumProperty(
        items=[("1", "v1", "Legacy straight corridor schema v1"), ("2", "v2", "Bishop 3D rail schema v2")],
        default="1",
        name="Schema Version",
    )
    bpy.types.Scene.ib_level_anchor_s = FloatProperty(
        default=1980.0, min=1.0, max=20000.0, name="Boss Anchor S"
    )
    bpy.types.Scene.ib_level_cull_s = FloatProperty(default=180.0, min=1.0, max=2000.0, name="Boss Cull S")
    bpy.types.Scene.ib_v2_point_index = IntProperty(
        default=0, min=0, max=63, name="Point Index", update=_on_v2_point_index_update
    )
    bpy.types.Scene.ib_v2_floor_y = FloatProperty(default=0.0, min=-200.0, max=400.0, name="Floor Y")
    bpy.types.Scene.ib_v2_roll_deg = FloatProperty(default=0.0, min=-60.0, max=60.0, name="Roll Deg")
    bpy.types.Scene.ib_v2_half_width = FloatProperty(default=24.0, min=8.0, max=80.0, name="Half Width")
    bpy.types.Scene.ib_v2_speed_mul = FloatProperty(default=1.0, min=0.4, max=2.0, name="Speed Multiplier")
    bpy.types.Scene.ib_v2_seek_s = FloatProperty(default=0.0, min=0.0, max=20000.0, name="Seek S")
    bpy.types.Scene.ib_level_add_prop_kind = EnumProperty(items=_dynamic_prop_items, name="Prop Kind")
    bpy.types.Scene.ib_custom_prop_slug = StringProperty(default="", name="Custom Prop ID")
    bpy.types.Scene.ib_level_add_enemy_kind = EnumProperty(
        items=ENEMY_ITEMS, default="interceptor", name="Enemy Kind"
    )
    bpy.types.Scene.ib_level_file = StringProperty(default="", name="Level JSON Path")
    bpy.types.Scene.ib_level_repo_root = StringProperty(default="", name="Repo Root Override")
    bpy.types.Scene.ib_level_status = StringProperty(default="", name="Level Status")


def unregister_props():
    for prop in (
        "ib_level_status",
        "ib_level_repo_root",
        "ib_level_file",
        "ib_level_add_enemy_kind",
        "ib_level_add_prop_kind",
        "ib_custom_prop_slug",
        "ib_v2_seek_s",
        "ib_v2_speed_mul",
        "ib_v2_half_width",
        "ib_v2_roll_deg",
        "ib_v2_floor_y",
        "ib_v2_point_index",
        "ib_level_cull_s",
        "ib_level_anchor_s",
        "ib_level_schema_version",
        "ib_level_cull_z",
        "ib_level_boss",
        "ib_level_biome",
        "ib_level_name",
        "ib_level_id",
    ):
        if hasattr(bpy.types.Scene, prop):
            delattr(bpy.types.Scene, prop)
