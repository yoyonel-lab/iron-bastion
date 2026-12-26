"""Blender 5.3.0 Level Editor (Phase 2): JSON-First S1-S3 import/export, S4+ generator, Bézier waves & Live-Sync."""

import json
import math
import os
import time
from pathlib import Path

import bpy
from bpy.props import EnumProperty, FloatProperty, IntProperty, StringProperty

from . import blender_compat, gizmos_corridor

PROPS_COL = "IB_Level_Props"
RINGS_COL = "IB_Level_Rings"
WAVES_COL = "IB_Level_Waves"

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
        repo_root = resolve_repo_root(context.scene) if context and getattr(context, "scene", None) else Path.cwd()
        for entry in _load_custom_props_registry(repo_root):
            cid = str(entry.get("id", "")).strip()
            if cid.startswith("custom:"):
                items.append((cid, str(entry.get("label", cid)), f"Custom prop {cid}"))
    except Exception:
        pass
    return items


def _spawn_prop_object(col, repo_root, prop, idx):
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
    loc = blender_compat.three_to_blender(
        (float(prop.get("x", 0.0)), float(prop.get("y", 0.0)), float(prop.get("z", -80.0)))
    )
    obj.location = loc
    sc = float(prop.get("scale", 1.0))
    obj.scale = (sc, sc, sc)
    obj.rotation_euler = (0.0, 0.0, float(prop.get("rotY", 0.0)))
    obj["ib_item_type"] = "prop"
    obj["ib_prop_kind"] = kind
    if prop.get("variant") is not None:
        obj["ib_prop_variant"] = json.dumps(prop["variant"])
    if isinstance(prop.get("meta"), dict):
        obj["ib_prop_meta_json"] = json.dumps(prop["meta"])
    col.objects.link(obj)
    return obj


def _spawn_ring_object(col, ring, idx, repo_root=None):
    asset_col = _load_asset_collection(repo_root, "scenery", "gring") if repo_root else None
    if asset_col is not None:
        obj = bpy.data.objects.new(f"IB_Ring_{idx:02d}", None)
        obj.instance_type = "COLLECTION"
        obj.instance_collection = asset_col
        obj.empty_display_size = 1.0
    else:
        mesh = bpy.data.meshes.get("IB_RingTpl") or _make_torus_proxy_mesh("IB_RingTpl")
        obj = bpy.data.objects.new(f"IB_Ring_{idx:02d}", mesh)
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


def load_level_into_scene(context, level_doc, source_path=None):
    """Populate the Blender 3D scene from a Level Schema v1 dictionary."""
    scene = context.scene
    repo_root = resolve_repo_root(scene)

    for col_name in (PROPS_COL, RINGS_COL, WAVES_COL):
        _clear_col(col_name)
    props_col = _get_or_create_col(PROPS_COL)
    rings_col = _get_or_create_col(RINGS_COL)
    waves_col = _get_or_create_col(WAVES_COL)

    gizmos_corridor.build_corridor_guides(
        level_doc.get("corridor"), level_doc.get("bossArena"), level_doc.get("waterfall")
    )

    for i, prop in enumerate(level_doc.get("scenery", {}).get("props", [])):
        _spawn_prop_object(props_col, repo_root, prop, i)
    for i, ring in enumerate(level_doc.get("rings", [])):
        _spawn_ring_object(rings_col, ring, i, repo_root=repo_root)
    for curve in level_doc.get("bezierCurves", []):
        _spawn_bezier_curve_object(waves_col, curve)
    for w_idx, wave in enumerate(level_doc.get("waves", [])):
        rel_floor = bool(wave.get("relativeToFloor", False))
        for e_idx, en in enumerate(wave.get("enemies", [])):
            _spawn_wave_enemy_marker(waves_col, w_idx, e_idx, en, rel_floor)

    scene["ib_level_meta_json"] = json.dumps(level_doc)
    scene.ib_level_id = int(level_doc.get("id", 1))
    scene.ib_level_name = str(level_doc.get("name", f"SECTOR {scene.ib_level_id:02d}"))
    scene.ib_level_biome = str(level_doc.get("biome", "ocean"))
    scene.ib_level_boss = str(level_doc.get("bossArchetype", "iron_bastion"))
    scene.ib_level_cull_z = float(level_doc.get("bossArena", {}).get("backdropCullZ", -180.0))
    if source_path:
        scene.ib_level_file = str(source_path)
    from . import ops_materials

    ops_materials.set_viewport_material_preview(context)
    scene.ib_level_status = (
        f"Loaded S{scene.ib_level_id:02d}: "
        f"{len(props_col.objects)} props, {len(rings_col.objects)} rings, "
        f"{len(level_doc.get('bezierCurves', []))} curves"
    )
    return level_doc


def serialize_scene_to_level_doc(context):
    """Serialize Blender collections (`IB_Level_Props`, `IB_Level_Rings`, `IB_Level_Waves`) to Level Schema v1."""
    scene = context.scene
    base = {}
    if "ib_level_meta_json" in scene:
        try:
            base = json.loads(scene["ib_level_meta_json"])
        except Exception:
            base = {}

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
            if "ib_prop_variant" in obj:
                try:
                    entry["variant"] = json.loads(obj["ib_prop_variant"])
                except Exception:
                    entry["variant"] = obj["ib_prop_variant"]
            if "ib_prop_meta_json" in obj:
                try:
                    entry["meta"] = json.loads(obj["ib_prop_meta_json"])
                except Exception:
                    pass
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
                    w_idx, {"index": w_idx, "relativeToFloor": bool(obj.get("ib_wave_rel_floor", False)), "enemies": []}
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
    boss_arena.setdefault("coreHp", 320 if boss_arch == "mecha_boa" else 280 if boss_arch == "canyon_goliath" else 220)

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
            {"kind": "seastack", "x": -36, "y": 0, "z": -32, "scale": 1.38, "rotY": 0.4, "variant": "tallHeadland"},
            {"kind": "seastack", "x": 38, "y": 0, "z": -110, "scale": 1.38, "rotY": 1.2, "variant": "shortReef"},
            {"kind": "seastack", "x": -38, "y": 0, "z": -175, "scale": 1.38, "rotY": 2.1, "variant": "tallMonolith"},
            {"kind": "seastack", "x": 36, "y": 0, "z": -258, "scale": 1.38, "rotY": 3.0, "variant": "shortUndercut"},
        ]
        enemy_main, enemy_alt = "xfoil", "frigate"
    elif biome == "jungle":
        props = [
            {"kind": "junglebank", "x": -29, "y": 0, "z": -30, "scale": 1.38, "rotY": 0.4, "variant": "inner_0"},
            {"kind": "junglebank", "x": 29, "y": 0, "z": -68, "scale": 1.38, "rotY": 1.1, "variant": "inner_1"},
            {"kind": "junglebank", "x": -30, "y": 0, "z": -120, "scale": 1.42, "rotY": 2.0, "variant": "inner_0"},
            {"kind": "junglebank", "x": 30, "y": 0, "z": -174, "scale": 1.42, "rotY": 2.7, "variant": "inner_1"},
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
                {"co": [-18.0, 15.0, -148.0], "handleLeft": [-22.0, 16.0, -162.0], "handleRight": [-10.0, 13.0, -124.0]},
                {"co": [14.0, 7.2, -74.0], "handleLeft": [2.0, 9.0, -96.0], "handleRight": [20.0, 6.2, -48.0]},
                {"co": [-8.0, 12.5, 16.0], "handleLeft": [6.0, 10.5, -10.0], "handleRight": [-14.0, 13.5, 30.0]},
            ],
        },
        {
            "id": f"s{sector_id}_s_swoop_r",
            "closed": False,
            "durationSec": 4.2,
            "relativeToFloor": False,
            "points": [
                {"co": [18.0, 15.0, -148.0], "handleLeft": [22.0, 16.0, -162.0], "handleRight": [10.0, 13.0, -124.0]},
                {"co": [-14.0, 7.2, -74.0], "handleLeft": [-2.0, 9.0, -96.0], "handleRight": [-20.0, 6.2, -48.0]},
                {"co": [8.0, 12.5, 16.0], "handleLeft": [-6.0, 10.5, -10.0], "handleRight": [14.0, 13.5, 30.0]},
            ],
        },
    ]

    waves = [
        {
            "index": 0,
            "relativeToFloor": False,
            "enemies": [
                {"kind": enemy_main, "x": -18, "y": 15, "z": -148, "patternOffset": 0, "pattern": "bezier", "bezierCurveId": curves[0]["id"]},
                {"kind": enemy_main, "x": 18, "y": 15, "z": -148, "patternOffset": 0.5, "pattern": "bezier", "bezierCurveId": curves[1]["id"]},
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
                {"kind": enemy_main, "x": 12, "y": 13.5, "z": -138, "patternOffset": 1.2, "pattern": "corkscrew"},
            ],
        },
        {
            "index": 2,
            "relativeToFloor": False,
            "enemies": [
                {"kind": enemy_main, "x": -18, "y": 15, "z": -148, "patternOffset": 0, "pattern": "bezier", "bezierCurveId": curves[0]["id"]},
                {"kind": enemy_main, "x": 18, "y": 15, "z": -148, "patternOffset": 0, "pattern": "bezier", "bezierCurveId": curves[1]["id"]},
                {"kind": enemy_alt, "x": 0, "y": 10.0, "z": -152, "patternOffset": 1.5, "pattern": "weave"},
            ],
        },
        {
            "index": 3,
            "relativeToFloor": False,
            "enemies": [
                {"kind": enemy_main, "x": -14, "y": 8.0, "z": -136, "patternOffset": 0, "pattern": "corkscrew"},
                {"kind": enemy_main, "x": 0, "y": 14.0, "z": -144, "patternOffset": 0.9, "pattern": "corkscrew"},
                {"kind": enemy_main, "x": 14, "y": 8.0, "z": -136, "patternOffset": 1.8, "pattern": "corkscrew"},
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
                {"kind": enemy_main, "x": -18, "y": 15, "z": -148, "patternOffset": 0, "pattern": "bezier", "bezierCurveId": curves[0]["id"]},
                {"kind": enemy_main, "x": 18, "y": 15, "z": -148, "patternOffset": 0, "pattern": "bezier", "bezierCurveId": curves[1]["id"]},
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
        "corridor": {"boundX": 26, "minY": 2.2, "maxY": 20.5, "minZ": -310, "maxZ": 45, "spanZ": 355, "plateauY": 0},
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


def _update_levels_index(levels_dir, doc):
    index_path = levels_dir / "index.json"
    if index_path.exists():
        idx = json.loads(index_path.read_text(encoding="utf-8"))
    else:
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
    index_path.write_text(json.dumps(idx, indent=2) + "\n", encoding="utf-8")


def _next_free_sector_id(levels_dir):
    index_path = levels_dir / "index.json"
    max_id = 3
    if index_path.exists():
        idx = json.loads(index_path.read_text(encoding="utf-8"))
        for e in idx.get("levels", []):
            max_id = max(max_id, int(e.get("id", 3)))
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
        fpath = ldir / f"sector_{sid:02d}.json"
        if not fpath.exists():
            self.report({"ERROR"}, f"Missing level JSON: {fpath}")
            return {"CANCELLED"}
        doc = json.loads(fpath.read_text(encoding="utf-8"))
        load_level_into_scene(context, doc, source_path=fpath)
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
        prop = {"kind": scene.ib_level_add_prop_kind, "x": tx, "y": max(0.0, ty), "z": tz, "scale": 1.3, "rotY": 0.0}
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
        ring = {"x": tx, "y": max(3.5, ty if ty > 1.0 else 8.5), "z": tz if tz < -10 else -155.0, "isUpgrade": True}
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
                {"co": [-16.0, 14.0, -145.0], "handleLeft": [-20.0, 15.0, -160.0], "handleRight": [-8.0, 12.0, -120.0]},
                {"co": [12.0, 8.0, -70.0], "handleLeft": [0.0, 9.0, -90.0], "handleRight": [18.0, 7.0, -45.0]},
                {"co": [-6.0, 12.0, 15.0], "handleLeft": [4.0, 11.0, -10.0], "handleRight": [-12.0, 13.0, 30.0]},
            ],
        }
        _spawn_bezier_curve_object(col, curve_def)
        w_idx = max(
            [int(o.get("ib_wave_index", -1)) for o in col.objects if o.get("ib_item_type") == "wave_enemy"] + [-1]
        ) + 1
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
        doc = build_new_sector_template(sid, biome=scene.ib_level_biome, boss_arch=scene.ib_level_boss)
        out_path = ldir / f"sector_{sid:02d}.json"
        out_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
        _update_levels_index(ldir, doc)
        load_level_into_scene(context, doc, source_path=out_path)
        scene.ib_level_status = f"Created S{sid:02d} -> {out_path.name}"
        self.report({"INFO"}, scene.ib_level_status)
        return {"FINISHED"}


class IB_OT_LevelExportJson(bpy.types.Operator):
    bl_idname = "ib_studio.level_export_json"
    bl_label = "Export Sector JSON"
    bl_description = "Export current Blender corridor scene to assets/studio/levels/sector_0N.json"

    def execute(self, context):
        scene = context.scene
        ldir = _levels_dir(scene)
        doc = serialize_scene_to_level_doc(context)
        out_path = ldir / f"sector_{int(doc['id']):02d}.json"
        out_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
        _update_levels_index(ldir, doc)
        scene["ib_level_meta_json"] = json.dumps(doc)
        scene.ib_level_file = str(out_path)
        scene.ib_level_status = (
            f"Exported {out_path.name} ({len(doc['scenery']['props'])} props, {len(doc['bezierCurves'])} curves)"
        )
        self.report({"INFO"}, scene.ib_level_status)
        return {"FINISHED"}


class IB_OT_LevelPushLive(bpy.types.Operator):
    bl_idname = "ib_studio.level_push_live"
    bl_label = "Push Level Live"
    bl_description = "Push current Blender level layout & Bézier curves live to Iron Bastion via level.patch"

    def execute(self, context):
        from . import get_client

        client = get_client()
        if not client.is_connected():
            self.report({"WARNING"}, "Not connected to Studio Bridge")
            return {"CANCELLED"}
        doc = serialize_scene_to_level_doc(context)
        msg_id = f"lvl-push-{int(time.time() * 1000)}"
        sent = client.send_message("level.patch", {"action": "replace", "level": doc}, msg_id=msg_id)
        if not sent:
            context.scene.ib_level_status = f"Live Push failed S{int(doc['id']):02d} (socket error)"
            self.report({"ERROR"}, context.scene.ib_level_status)
            return {"CANCELLED"}
        context.scene["ib_level_pending_id"] = msg_id
        context.scene.ib_level_status = f"Sent live S{int(doc['id']):02d} ({len(doc['scenery']['props'])} props, awaiting ACK)"
        self.report({"INFO"}, context.scene.ib_level_status)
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
        scene.ib_level_status = f"Teleport sent S{int(scene.ib_level_id):02d} -> Z={target_z:.1f}m (awaiting ACK)"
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
        slug = _re.sub(r"[^a-z0-9_]", "_", getattr(scene, "ib_custom_prop_slug", "").strip().lower()).strip("_")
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

        ops_assets.export_entity_glb(context, f"custom:{slug}", glb_path, include_materials=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path), copy=True, compress=True)
        for bak in (blend_path.with_suffix(".blend1"), blend_path.with_suffix(".blend2")):
            if bak.exists():
                bak.unlink()
        reg_path = ent_dir / "custom_props.json"
        doc = json.loads(reg_path.read_text(encoding="utf-8")) if reg_path.exists() else {"schemaVersion": 1, "props": []}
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
    """Draw the Phase 2 Level Design Studio section in the Iron Bastion N-Panel."""
    scene = context.scene
    box = layout.box()
    box.label(text="Level Editor (Phase 2 — Live)", icon="WORLD_DATA")

    row = box.row(align=True)
    row.prop(scene, "ib_level_id", text="Sector")
    row.operator("ib_studio.level_load", text="Load", icon="FILE_FOLDER")
    row.operator("ib_studio.level_toggle_guides", text="Guides", icon="GRID")

    box.prop(scene, "ib_level_name", text="Name")
    row_cfg = box.row(align=True)
    row_cfg.prop(scene, "ib_level_biome", text="")
    row_cfg.prop(scene, "ib_level_boss", text="")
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
    io_row.operator("ib_studio.level_export_json", text="Export JSON", icon="EXPORT")

    live_row = box.row(align=True)
    live_row.enabled = connected
    live_row.operator("ib_studio.level_push_live", text="Push Live", icon="PLAY")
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
    IB_OT_LevelExportJson,
    IB_OT_LevelPushLive,
    IB_OT_LevelTeleportZ,
    IB_OT_RegisterCustomProp,
)


def register_props():
    bpy.types.Scene.ib_level_id = IntProperty(default=1, min=1, max=99, name="Sector ID")
    bpy.types.Scene.ib_level_name = StringProperty(default="SECTOR 01 // IRON BASTION", name="Sector Name")
    bpy.types.Scene.ib_level_biome = EnumProperty(items=BIOME_ITEMS, default="ocean", name="Biome")
    bpy.types.Scene.ib_level_boss = EnumProperty(items=BOSS_ITEMS, default="iron_bastion", name="Boss Archetype")
    bpy.types.Scene.ib_level_cull_z = FloatProperty(default=-180.0, min=-400.0, max=0.0, name="Boss Backdrop Cull Z")
    bpy.types.Scene.ib_level_add_prop_kind = EnumProperty(items=_dynamic_prop_items, name="Prop Kind")
    bpy.types.Scene.ib_custom_prop_slug = StringProperty(default="", name="Custom Prop ID")
    bpy.types.Scene.ib_level_add_enemy_kind = EnumProperty(items=ENEMY_ITEMS, default="interceptor", name="Enemy Kind")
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
        "ib_level_cull_z",
        "ib_level_boss",
        "ib_level_biome",
        "ib_level_name",
        "ib_level_id",
    ):
        if hasattr(bpy.types.Scene, prop):
            delattr(bpy.types.Scene, prop)
