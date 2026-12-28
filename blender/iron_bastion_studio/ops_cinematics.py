"""Blender 5.3.0 Cinematics & Timeline Studio (`IB Cinematics` N-Panel) for Phase 4 (#230).

Provides:
- `IB_Cinematics` collection with `IB_Cinema_Cam` (vertical 36x24 sensor + TRACK_TO + roll driver),
  `IB_Cinema_Target`, `IB_Actor_Arwing`, `IB_Actor_Boss`.
- Articulated preview rigs: `IB_Rig_Arwing`, `IB_Rig_Boss_Turrets` (S1/S2),
  `IB_Rig_MechaBoa_Spine` (S3, 30 vertebrae + Head/Jaws), S3 `jungle_wildlife` flock.
- Safety bounds gizmos (`IB_Safety_Floor_2_2m`, `IB_Safety_Ship_7_5m`) with live RED/CYAN coloring
  and exact `applyCameraSafetyBounds` clamping (`2.2m` floor / `7.5m` ship).
- Full S1-S3 `SPRING_PROFILE` & `SPLINE_KEYFRAMES` sampling into F-Curves + NLA Actions + Timeline Markers.
- Pure-stdlib VSE marker/tempo audio synthesis (`.cache/studio/audio/<seq_id>_markers.wav`).
- Throttled live scrubbing (`cinematic.scrub`) over Studio Bridge WebSocket (`>= 16ms` interval).
"""

import array
import contextlib
import json
import math
import os
import time
import wave

import bpy
from bpy.props import BoolProperty, EnumProperty, StringProperty
from mathutils import Euler, Quaternion, Vector

from . import biome_preview_stage, blender_compat, export_cinematics, ops_biome

CINEMA_COL_NAME = "IB_Cinematics"
BOA_COL_NAME = "IB_Cinematics_Boa"
CAM_NAME = "IB_Cinema_Cam"
TARGET_NAME = "IB_Cinema_Target"
ROLL_DRIVER_EMPTY_NAME = "IB_Cinema_RollCtrl"
ARWING_ACTOR_NAME = "IB_Actor_Arwing"
BOSS_ACTOR_NAME = "IB_Actor_Boss"
ARWING_RIG_NAME = "IB_Rig_Arwing"
TURRET_RIG_NAME = "IB_Rig_Boss_Turrets"
BOA_RIG_NAME = "IB_Rig_MechaBoa_Spine"
WILDLIFE_NAME = "IB_S3_Wildlife_Preview"
SAFETY_FLOOR_NAME = "IB_Safety_Floor_2_2m"
SAFETY_SHIP_NAME = "IB_Safety_Ship_7_5m"
VSE_STRIP_NAME = "IB_Cinema_Audio"

SECTOR_TO_BIOME = {0: "ocean", 1: "ocean", 2: "canyon", 3: "amazon"}
BOSS_BEAM_HIDDEN_NAMES = frozenset(
    (
        "canyon_goliath_m42",
        "canyon_goliath_m43",
        "canyon_goliath_m44",
    )
)
BOSS_COL_NAMES = frozenset(("IB_iron_bastion", "IB_canyon_goliath", "IB_mecha_boa"))
S2_ARENA_CLIFF_POS = ((-24.0, 95.0), (-24.0, 155.0), (24.0, 95.0), (24.0, 155.0))
BOSS_SPECS = {
    1: ("assets-src/blender/bosses/iron_bastion.blend", "IB_iron_bastion"),
    2: ("assets-src/blender/bosses/canyon_goliath.blend", "IB_canyon_goliath"),
    3: ("assets-src/blender/bosses/mecha_boa.blend", "IB_mecha_boa"),
}
ARWING_SPEC = ("assets-src/blender/ships/arwing_mk4.blend", "IB_arwing_mk4")
WILDLIFE_SPEC = ("assets-src/blender/scenery/jungle_wildlife.blend", "IB_jungle_wildlife")

SEQUENCE_ENUM_ITEMS = [
    ("s1_boss_reveal", "S1 Boss Reveal (Iron Bastion)", "Sector 1 boss reveal spring profile"),
    ("s1_boss_reveal_hero_spline", "S1 Boss Reveal Hero Spline", "Sector 1 custom Catmull-Rom spline"),
    ("s1_boss_approach", "S1 Boss Approach", "Sector 1 boss approach transition"),
    ("s2_boss_reveal", "S2 Boss Reveal (Canyon Goliath)", "Sector 2 boss reveal spring profile"),
    ("s2_boss_approach", "S2 Boss Approach", "Sector 2 boss approach transition"),
    ("s3_boss_reveal", "S3 Boss Reveal (Mecha-Boa)", "Sector 3 boss reveal spring profile"),
    ("s3_boss_approach", "S3 Boss Approach", "Sector 3 boss approach transition"),
    ("stage_intro", "Stage Intro", "Global stage intro transition"),
    ("stage_warp", "Stage Warp", "Global inter-sector warp"),
    ("boss_defeated", "Boss Defeated", "Global boss defeat cinematic"),
    ("dying_dive", "Dying Dive", "Global ship death dive"),
    ("dying_detonate", "Dying Detonate", "Global ship detonation"),
    ("game_over", "Game Over", "Global game over ambient orbit"),
    ("victory", "Victory", "Global campaign victory orbit"),
]

MARKER_ENUM_ITEMS = [
    ("COMMS_PUSH", "COMMS_PUSH", "Radio dialogue toast"),
    ("SECTOR_BANNER", "SECTOR_BANNER", "HUD sector banner"),
    ("TRANSITION_VEIL", "TRANSITION_VEIL", "Full-screen fade veil"),
    ("EXPOSURE_PULSE", "EXPOSURE_PULSE", "HDR exposure pulse"),
    ("DESATURATE", "DESATURATE", "Color desaturation pulse"),
    ("FOG_NEAR", "FOG_NEAR", "Fog near distance override"),
    ("AUDIO_STINGER", "AUDIO_STINGER", "Audio stinger cue"),
    ("AUDIO_CROSSFADE_BGM", "AUDIO_CROSSFADE_BGM", "Crossfade BGM track"),
    ("AUDIO_FANFARE", "AUDIO_FANFARE", "Victory/clear fanfare"),
    ("AUDIO_WATER_SPLASH", "AUDIO_WATER_SPLASH", "Water splash SFX"),
    ("TIME_SCALE", "TIME_SCALE", "Simulation time scale"),
]

MARKER_DEFAULT_NAMES = {
    "COMMS_PUSH": "COMMS_PUSH|PEPPY // VETERAN|Keep your wings steady!|#ffbe4d",
    "SECTOR_BANNER": "SECTOR_BANNER|SECTOR CLEARED|SECTOR 02",
    "TRANSITION_VEIL": "TRANSITION_VEIL|#ffffff|0.85",
    "EXPOSURE_PULSE": "EXPOSURE_PULSE|0.14",
    "DESATURATE": "DESATURATE|0.55",
    "FOG_NEAR": "FOG_NEAR|76",
    "AUDIO_STINGER": "AUDIO_STINGER|approach",
    "AUDIO_CROSSFADE_BGM": "AUDIO_CROSSFADE_BGM|boss1.mid|0.8",
    "AUDIO_FANFARE": "AUDIO_FANFARE|0",
    "AUDIO_WATER_SPLASH": "AUDIO_WATER_SPLASH|0.0|6|1.5",
    "TIME_SCALE": "TIME_SCALE|0.55",
}

MARKER_TONE_HZ = {
    "COMMS_PUSH": 880.0,
    "SECTOR_BANNER": 523.25,
    "TRANSITION_VEIL": 330.0,
    "EXPOSURE_PULSE": 660.0,
    "DESATURATE": 262.0,
    "FOG_NEAR": 220.0,
    "AUDIO_STINGER": 440.0,
    "AUDIO_CROSSFADE_BGM": 392.0,
    "AUDIO_FANFARE": 784.0,
    "AUDIO_WATER_SPLASH": 180.0,
    "TIME_SCALE": 587.33,
}

# Mirrors src/core/cameraSpecs.js constants.
CHASE_BASE_Y = 8.8
CHASE_BASE_Z = 13.5
CHASE_LOOK_Y = 7.4
CHASE_LOOK_Z = -52.0
CHASE_FOCAL = 20.0
MAX_LATERAL_ABS = 38.0
MIN_FLOOR_CLEARANCE = 2.2
MIN_SHIP_CLEARANCE = 7.5
MIN_FOCAL_MM = 14.0
MAX_FOCAL_MM = 48.0

_Q_THREE_TO_BLENDER = Quaternion((1.0, 0.0, 0.0), math.pi * 0.5)
_Q_THREE_TO_BLENDER_INV = _Q_THREE_TO_BLENDER.conjugated()

_last_scrub_ts = 0.0
_suppress_scrub = False
_last_safety_state = {}


def _three_euler_to_blender_quat(rot_xyz):
    """Converts Three.js XYZ Euler radians to Blender Z-up quaternion (w, x, y, z)."""
    q_three = Euler((float(rot_xyz[0]), float(rot_xyz[1]), float(rot_xyz[2])), "XYZ").to_quaternion()
    return (_Q_THREE_TO_BLENDER @ q_three @ _Q_THREE_TO_BLENDER_INV).normalized()


def _three_quat_to_blender_quat(q_xyzw):
    """Converts Three.js quaternion (x, y, z, w) to Blender Z-up quaternion (w, x, y, z)."""
    q_three = Quaternion((float(q_xyzw[3]), float(q_xyzw[0]), float(q_xyzw[1]), float(q_xyzw[2])))
    return (_Q_THREE_TO_BLENDER @ q_three @ _Q_THREE_TO_BLENDER_INV).normalized()


def _load_iso_track(repo_root, seq_id):
    """Loads `assets/studio/cinematics/iso_tracks/<seq_id>.json` with strict path confinement."""
    if not isinstance(seq_id, str) or not export_cinematics.SEQ_ID_RE.match(seq_id):
        return None
    try:
        cin_dir = export_cinematics.resolve_confined_cinematics_dir(repo_root)
    except (OSError, ValueError):
        return None
    iso_dir = os.path.join(cin_dir, "iso_tracks")
    if os.path.islink(iso_dir) or not os.path.isdir(iso_dir):
        return None
    iso_real = os.path.realpath(iso_dir)
    if not iso_real.startswith(cin_dir + os.sep):
        return None
    candidate = os.path.join(iso_real, f"{seq_id}.json")
    if os.path.islink(candidate) or not os.path.isfile(candidate):
        return None
    real_target = os.path.realpath(candidate)
    if not real_target.startswith(iso_real + os.sep):
        return None
    with open(real_target, encoding="utf-8") as fh:
        return json.load(fh)


def get_repo_root():
    env_root = os.environ.get("IB_ROOT", "").strip()
    if env_root:
        return env_root
    scene = getattr(bpy.context, "scene", None)
    if scene and getattr(scene, "ib_asset_repo_root", ""):
        return scene.ib_asset_repo_root
    return os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def _clamp(v, lo, hi):
    return max(lo, min(hi, float(v)))


def _lerp(a, b, t):
    return a + (b - a) * t


def _smootherstep(e0, e1, x):
    t = _clamp((x - e0) / max(e1 - e0, 1e-6), 0.0, 1.0)
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


def _catmull_rom_1d(p0, p1, p2, p3, u):
    u2 = u * u
    u3 = u2 * u
    return 0.5 * (
        2.0 * p1
        + (-p0 + p2) * u
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * u3
    )


def _eval_scalar(interp, p0, p1, p2, p3, u):
    if interp == "CATMULL_ROM":
        return _catmull_rom_1d(p0, p1, p2, p3, u)
    if interp == "SMOOTHERSTEP":
        return _lerp(p1, p2, _smootherstep(0.0, 1.0, u))
    return _lerp(p1, p2, u)


def _ensure_collection(scene, name=CINEMA_COL_NAME):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        scene.collection.children.link(col)
    elif col.name not in scene.collection.children:
        scene.collection.children.link(col)
    return col


def _link_to_col(obj, col):
    if obj.name not in col.objects:
        col.objects.link(obj)


def _remove_obj(name):
    obj = bpy.data.objects.get(name)
    if obj is not None:
        bpy.data.objects.remove(obj, do_unlink=True)


def _set_obj_display_color(obj, rgba):
    obj.color = rgba
    if obj.type == "MESH" and obj.data.materials:
        mat = obj.data.materials[0]
        if mat and mat.use_nodes and mat.node_tree:
            bsdf = mat.node_tree.nodes.get("Principled BSDF")
            if bsdf and "Base Color" in bsdf.inputs:
                bsdf.inputs["Base Color"].default_value = rgba
            if bsdf and "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = rgba


def _make_unlit_wire_material(name, rgba):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.name = "Principled BSDF"
    bsdf.inputs["Base Color"].default_value = rgba
    bsdf.inputs["Alpha"].default_value = 0.30
    if "Roughness" in bsdf.inputs:
        bsdf.inputs["Roughness"].default_value = 1.0
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = rgba
        bsdf.inputs["Emission Strength"].default_value = 1.8
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED"
    return mat


def _iter_action_fcurves(action):
    if action is None:
        return []
    fcurves = getattr(action, "fcurves", None)
    if fcurves is not None:
        return list(fcurves)
    out = []
    for layer in getattr(action, "layers", ()):
        for strip in getattr(layer, "strips", ()):
            for cbag in getattr(strip, "channelbags", ()):
                out.extend(getattr(cbag, "fcurves", ()))
    return out


def _get_or_create_camera_rig(scene):
    """Creates `IB_Cinema_Cam` (vertical 36x24, TRACK_TO target, roll driver) and `IB_Cinema_Target`."""
    col = _ensure_collection(scene)
    tgt_obj = bpy.data.objects.get(TARGET_NAME)
    if tgt_obj is None:
        tgt_obj = bpy.data.objects.new(TARGET_NAME, None)
        tgt_obj.empty_display_type = "SPHERE"
        tgt_obj.empty_display_size = 1.4
        _link_to_col(tgt_obj, col)

    cam_obj = bpy.data.objects.get(CAM_NAME)
    if cam_obj is None or cam_obj.type != "CAMERA":
        cam_data = bpy.data.cameras.new(CAM_NAME)
        cam_obj = bpy.data.objects.new(CAM_NAME, cam_data)
        _link_to_col(cam_obj, col)

    cam_data = cam_obj.data
    cam_data.sensor_fit = "VERTICAL"
    cam_data.sensor_width = 36.0
    cam_data.sensor_height = 24.0
    cam_data.clip_start = 0.3
    cam_data.clip_end = 620.0
    cam_data.lens = 24.0
    cam_data.passepartout_alpha = 0.96
    if "ib_cinema_roll_rad" not in cam_obj:
        cam_obj["ib_cinema_roll_rad"] = 0.0

    roll_ctrl = bpy.data.objects.get(ROLL_DRIVER_EMPTY_NAME)
    if roll_ctrl is None:
        roll_ctrl = bpy.data.objects.new(ROLL_DRIVER_EMPTY_NAME, None)
        roll_ctrl.empty_display_type = "PLAIN_AXES"
        roll_ctrl.empty_display_size = 0.3
        roll_ctrl.hide_render = True
        _link_to_col(roll_ctrl, col)
    roll_ctrl.hide_viewport = False
    # Drive local Z roll from custom property (no Python eval expression needed).
    roll_ctrl.rotation_mode = "XYZ"
    if not (roll_ctrl.animation_data and roll_ctrl.animation_data.drivers):
        fcurve = roll_ctrl.driver_add("rotation_euler", 2)
        drv = fcurve.driver
        drv.type = "AVERAGE"
        var = drv.variables.new()
        var.name = "roll"
        var.type = "SINGLE_PROP"
        var.targets[0].id = cam_obj
        var.targets[0].data_path = '["ib_cinema_roll_rad"]'

    track = cam_obj.constraints.get("IB_TrackTo")
    if track is None:
        track = cam_obj.constraints.new(type="TRACK_TO")
        track.name = "IB_TrackTo"
    track.target = tgt_obj
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"

    roll_con = cam_obj.constraints.get("IB_RollOffset")
    if roll_con is None:
        roll_con = cam_obj.constraints.new(type="COPY_ROTATION")
        roll_con.name = "IB_RollOffset"
    roll_con.target = roll_ctrl
    roll_con.use_x = False
    roll_con.use_y = False
    roll_con.use_z = True
    roll_con.target_space = "LOCAL"
    roll_con.owner_space = "LOCAL"
    roll_con.mix_mode = "AFTER"

    return cam_obj, tgt_obj


def _hide_boss_beam_meshes(col):
    """Hides rest-invisible boss laser beam & `ibHiddenRest` meshes inside a boss collection."""
    if col is None:
        return 0
    hidden = 0
    for obj in col.objects:
        is_hidden_rest = bool(obj.get("ibHiddenRest", False)) or bool(
            obj.data and obj.data.get("ibHiddenRest", False)
        )
        is_named_beam = obj.name in BOSS_BEAM_HIDDEN_NAMES
        is_long_beam = (
            obj.type == "MESH"
            and max(float(d) for d in obj.dimensions) > 40.0
            and abs(float(obj.location.y)) > 25.0
        )
        if is_hidden_rest or is_named_beam or is_long_beam:
            with contextlib.suppress(AttributeError, RuntimeError):
                obj.hide_viewport = True
                obj.hide_render = True
                hidden += 1
    for child in col.children:
        hidden += _hide_boss_beam_meshes(child)
    return hidden


def _purge_boa_collection():
    """Removes `IB_Cinematics_Boa` and all appended Boa objects/orphan data cleanly."""
    boa_col = bpy.data.collections.get(BOA_COL_NAME)
    if boa_col is None:
        return
    orphan_meshes = []
    orphan_mats = []
    for obj in list(boa_col.objects):
        _detach_and_purge_action(obj)
        if obj.type == "MESH" and obj.data is not None:
            orphan_meshes.append(obj.data)
            for mat in obj.data.materials:
                if mat is not None:
                    orphan_mats.append(mat)
        bpy.data.objects.remove(obj, do_unlink=True)
    for mesh in set(orphan_meshes):
        if mesh.users == 0:
            bpy.data.meshes.remove(mesh)
    for mat in set(orphan_mats):
        if mat.users == 0:
            bpy.data.materials.remove(mat)
    bpy.data.collections.remove(boa_col)


def _spawn_appended_boa(col, boss_obj, repo_root, warnings=None):
    """Appends `mecha_boa.blend` objects into `IB_Cinematics_Boa` under `boss_obj` for animation."""
    _purge_boa_collection()
    abs_path = os.path.join(repo_root, BOSS_SPECS[3][0])
    if not os.path.isfile(abs_path):
        if warnings is not None:
            warnings.append("mecha_boa.blend missing for appended rig")
        return {}
    boa_col = bpy.data.collections.new(BOA_COL_NAME)
    col.children.link(boa_col)
    before_cols = set(bpy.data.collections)
    before_objs = set(bpy.data.objects)
    with bpy.data.libraries.load(abs_path, link=False) as (df, dt):
        if "IB_mecha_boa" in df.collections:
            dt.collections = ["IB_mecha_boa"]
    new_cols = [c for c in bpy.data.collections if c not in before_cols]
    new_objs = [o for o in bpy.data.objects if o not in before_objs and o.library is None]
    kept_objs = []
    for obj in new_objs:
        if obj.type in ("CAMERA", "LIGHT") or obj.name.startswith("IB_Studio_"):
            data = obj.data
            bpy.data.objects.remove(obj, do_unlink=True)
            if data is not None and data.users == 0:
                if isinstance(data, bpy.types.Camera):
                    bpy.data.cameras.remove(data)
                elif isinstance(data, bpy.types.Light):
                    bpy.data.lights.remove(data)
            continue
        for c in list(obj.users_collection):
            c.objects.unlink(obj)
        boa_col.objects.link(obj)
        kept_objs.append(obj)
    for tc in new_cols:
        if tc is not boa_col and tc.users == 0:
            bpy.data.collections.remove(tc)
        elif tc is not boa_col:
            with contextlib.suppress(RuntimeError):
                bpy.data.collections.remove(tc)
    kept_set = set(kept_objs)
    for obj in kept_objs:
        if obj.parent is None or obj.parent not in kept_set:
            obj.parent = boss_obj
            obj.matrix_parent_inverse.identity()
            obj.location = (0.0, 0.0, 0.0)
            obj.rotation_mode = "QUATERNION"
            obj.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
            obj.scale = (1.0, 1.0, 1.0)
    _hide_boss_beam_meshes(boa_col)
    boa_nodes = {}
    for obj in kept_objs:
        if obj.name == "boa_head" or obj.name.startswith("boa_seg_"):
            boa_nodes[obj.name] = obj
    return boa_nodes


def _detach_and_purge_action(id_block):
    """Detaches active action from `id_block` and removes it if orphaned (users == 0)."""
    ad = getattr(id_block, "animation_data", None)
    if ad is None or ad.action is None:
        return
    old_act = ad.action
    ad.action = None
    if old_act.users == 0:
        bpy.data.actions.remove(old_act)


def _remove_nla_strip(obj, action_name):
    """Removes an existing NLA strip named `action_name` on its dedicated track if present."""
    ad = getattr(obj, "animation_data", None)
    if ad is None:
        return
    for track in list(ad.nla_tracks):
        if track.name not in (action_name, "IB_Cinematics"):
            continue
        existing = next((s for s in track.strips if s.name == action_name), None)
        if existing is not None:
            track.strips.remove(existing)


def _ensure_action_channelbag(id_block, action_name):
    """Creates/reuses an exact-name action (zero `.001` leaks) and returns `(action, fcurves)`."""
    ad = id_block.animation_data or id_block.animation_data_create()
    existing = bpy.data.actions.get(action_name)
    if ad.action is not None and ad.action is not existing:
        _detach_and_purge_action(id_block)
    if existing is not None:
        ad.action = None
        if existing.users == 0:
            bpy.data.actions.remove(existing)
    action = bpy.data.actions.new(name=action_name)
    ad.action = action
    if hasattr(action, "fcurves"):
        return action, action.fcurves
    id_type = getattr(id_block, "id_type", "OBJECT")
    slot = action.slots.new(id_type=id_type, name=getattr(id_block, "name", action_name))
    if hasattr(ad, "action_slot"):
        ad.action_slot = slot
    layer = action.layers.new("Layer")
    strip = layer.strips.new(type="KEYFRAME")
    return action, strip.channelbag(slot, ensure=True).fcurves


def _bulk_set_fcurve(fcurves, data_path, index, frames, values):
    """Bulk-populates a single F-Curve via `foreach_set('co', ...)` for fast baking."""
    n = len(frames)
    if n == 0:
        return None
    fc = fcurves.find(data_path, index=index)
    if fc is None:
        fc = fcurves.new(data_path=data_path, index=index)
    else:
        fc.keyframe_points.clear()
    fc.keyframe_points.add(n)
    flat = [0.0] * (n * 2)
    flat[0::2] = [float(f) for f in frames]
    flat[1::2] = [float(v) for v in values]
    fc.keyframe_points.foreach_set("co", flat)
    fc.update()
    return fc


def _spawn_actor_empty_or_linked(col, obj_name, repo_root, rel_blend, col_name, fallback_size=3.0, warnings=None):
    existing = bpy.data.objects.get(obj_name)
    if existing is not None:
        _link_to_col(existing, col)
        if col_name in BOSS_COL_NAMES:
            _hide_boss_beam_meshes(existing.instance_collection)
        return existing
    linked = None
    link_err = None
    abs_path = os.path.join(repo_root, rel_blend)
    if os.path.isfile(abs_path):
        try:
            linked = biome_preview_stage._link_asset_collection(abs_path, col_name)
        except Exception as exc:
            link_err = str(exc)
    if linked is not None and col_name in BOSS_COL_NAMES:
        _hide_boss_beam_meshes(linked)
    if linked is not None:
        obj = bpy.data.objects.new(obj_name, None)
        obj.instance_type = "COLLECTION"
        obj.instance_collection = linked
    else:
        msg = f"proxy fallback for {obj_name}" + (f": {link_err}" if link_err else " (blend missing)")
        if warnings is not None:
            warnings.append(msg)
        mesh = bpy.data.meshes.new(f"{obj_name}_Mesh")
        s = fallback_size * 0.5
        verts = [(-s, -s, -s), (s, -s, -s), (s, s, -s), (-s, s, -s), (-s, -s, s), (s, -s, s), (s, s, s), (-s, s, s)]
        faces = [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (2, 3, 7, 6), (1, 2, 6, 5), (0, 3, 7, 4)]
        mesh.from_pydata(verts, [], faces)
        obj = bpy.data.objects.new(obj_name, mesh)
    _link_to_col(obj, col)
    return obj


def _ensure_actors(scene, sector, repo_root, warnings=None):
    col = _ensure_collection(scene)
    arwing = _spawn_actor_empty_or_linked(
        col, ARWING_ACTOR_NAME, repo_root, ARWING_SPEC[0], ARWING_SPEC[1], 3.2, warnings=warnings
    )
    b_sec = sector if sector in BOSS_SPECS else 1
    old_boss = bpy.data.objects.get(BOSS_ACTOR_NAME)
    if b_sec == 3:
        if old_boss is not None and (
            int(old_boss.get("ib_boss_sector", -1)) != 3 or old_boss.instance_type == "COLLECTION"
        ):
            _detach_and_purge_action(old_boss)
            _remove_obj(BOSS_ACTOR_NAME)
            old_boss = None
        if old_boss is None:
            boss = bpy.data.objects.new(BOSS_ACTOR_NAME, None)
            _link_to_col(boss, col)
        else:
            boss = old_boss
            _link_to_col(boss, col)
        boss["ib_boss_sector"] = 3
        return arwing, boss
    _purge_boa_collection()
    b_rel, b_col = BOSS_SPECS[b_sec]
    if old_boss is not None and int(old_boss.get("ib_boss_sector", -1)) != b_sec:
        _detach_and_purge_action(old_boss)
        _remove_obj(BOSS_ACTOR_NAME)
    boss = _spawn_actor_empty_or_linked(
        col, BOSS_ACTOR_NAME, repo_root, b_rel, b_col, 14.0, warnings=warnings
    )
    boss["ib_boss_sector"] = b_sec
    return arwing, boss


def ensure_wildlife_preview(scene, repo_root, warnings=None):
    """Spawns/updates S3 Amazon `jungle_wildlife` flock preview inside `IB_Cinematics`."""
    col = _ensure_collection(scene)
    existing = bpy.data.objects.get(WILDLIFE_NAME)
    if existing is not None:
        return existing
    floor_z = biome_preview_stage.get_biome_floor_z("amazon")
    obj = _spawn_actor_empty_or_linked(
        col, WILDLIFE_NAME, repo_root, WILDLIFE_SPEC[0], WILDLIFE_SPEC[1], 1.5, warnings=warnings
    )
    obj.location = (6.0, 22.0, floor_z + 11.0)
    return obj


def _clear_rig_if_present(name):
    obj = bpy.data.objects.get(name)
    if obj is not None:
        _detach_and_purge_action(obj)
        data = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if data and data.users == 0 and isinstance(data, bpy.types.Armature):
            bpy.data.armatures.remove(data)


def _create_bone(edit_bones, name, head, tail, parent=None):
    b = edit_bones.new(name)
    b.head = head
    b.tail = tail
    if parent is not None:
        b.parent = parent
    return b


def _add_limit_rot(pose_bone, rx=0.5, ry=0.5, rz=0.5):
    con = pose_bone.constraints.new("LIMIT_ROTATION")
    con.owner_space = "LOCAL"
    con.use_limit_x = True
    con.min_x = -rx
    con.max_x = rx
    con.use_limit_y = True
    con.min_y = -ry
    con.max_y = ry
    con.use_limit_z = True
    con.min_z = -rz
    con.max_z = rz
    return con


def _build_arwing_rig(scene, col, arwing_obj, frame_start, frame_end):
    _clear_rig_if_present(ARWING_RIG_NAME)
    arm_data = bpy.data.armatures.new(ARWING_RIG_NAME)
    arm_obj = bpy.data.objects.new(ARWING_RIG_NAME, arm_data)
    _link_to_col(arm_obj, col)
    arm_obj.parent = arwing_obj
    arm_obj.show_in_front = True

    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    try:
        eb = arm_data.edit_bones
        root = _create_bone(eb, "Root", (0.0, -1.0, 0.0), (0.0, 1.5, 0.0))
        wing_l = _create_bone(eb, "Wing_L", (-0.5, 0.0, 0.0), (-2.8, -0.6, -0.2), root)
        wing_r = _create_bone(eb, "Wing_R", (0.5, 0.0, 0.0), (2.8, -0.6, -0.2), root)
        _create_bone(eb, "Aileron_L", (-1.5, -0.4, -0.1), (-2.7, -1.1, -0.1), wing_l)
        _create_bone(eb, "Aileron_R", (1.5, -0.4, -0.1), (2.7, -1.1, -0.1), wing_r)
        _create_bone(eb, "Rudder_L", (-0.6, -0.6, 0.0), (-0.8, -1.6, 1.1), root)
        _create_bone(eb, "Rudder_R", (0.6, -0.6, 0.0), (0.8, -1.6, 1.1), root)
    finally:
        bpy.ops.object.mode_set(mode="OBJECT")

    pb = arm_obj.pose.bones
    for bname, lim in (
        ("Wing_L", (0.25, 0.45, 0.2)),
        ("Wing_R", (0.25, 0.45, 0.2)),
        ("Aileron_L", (0.55, 0.2, 0.2)),
        ("Aileron_R", (0.55, 0.2, 0.2)),
        ("Rudder_L", (0.2, 0.2, 0.45)),
        ("Rudder_R", (0.2, 0.2, 0.45)),
    ):
        _add_limit_rot(pb[bname], *lim)
        pb[bname].rotation_mode = "XYZ"

    # Subtle flap/aileron banking animation across timeline via bulk F-Curves.
    step = max(1, (frame_end - frame_start) // 12)
    frames = list(range(frame_start, frame_end + 1, step))
    span = max(1, frame_end - frame_start)
    ail_l = [0.18 * math.sin(((f - frame_start) / span) * math.tau) for f in frames]
    ail_r = [-v for v in ail_l]
    rud = [0.12 * math.cos(((f - frame_start) / span) * math.tau) for f in frames]
    zeros = [0.0] * len(frames)
    _action, fcurves = _ensure_action_channelbag(arm_obj, f"{ARWING_RIG_NAME}_Action")
    for bname, vals in (
        ("Aileron_L", (ail_l, zeros, zeros)),
        ("Aileron_R", (ail_r, zeros, zeros)),
        ("Rudder_L", (zeros, zeros, rud)),
        ("Rudder_R", (zeros, zeros, rud)),
    ):
        for idx in range(3):
            _bulk_set_fcurve(fcurves, f'pose.bones["{bname}"].rotation_euler', idx, frames, vals[idx])
    return arm_obj


def _build_boss_turrets_rig(col, boss_obj, arwing_obj):
    _clear_rig_if_present(TURRET_RIG_NAME)
    arm_data = bpy.data.armatures.new(TURRET_RIG_NAME)
    arm_obj = bpy.data.objects.new(TURRET_RIG_NAME, arm_data)
    _link_to_col(arm_obj, col)
    arm_obj.parent = boss_obj
    arm_obj.show_in_front = True

    offsets = [(-6.0, -3.0, 5.5), (6.0, -3.0, 5.5), (-9.0, 2.0, 4.0), (9.0, 2.0, 4.0)]
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    try:
        eb = arm_data.edit_bones
        root = _create_bone(eb, "Root", (0.0, 0.0, 0.0), (0.0, 0.0, 4.0))
        for i, (ox, oy, oz) in enumerate(offsets):
            _create_bone(eb, f"Turret_{i}", (ox, oy, oz), (ox, oy - 2.2, oz), root)
    finally:
        bpy.ops.object.mode_set(mode="OBJECT")

    pb = arm_obj.pose.bones
    for i in range(4):
        bone = pb[f"Turret_{i}"]
        trk = bone.constraints.new("TRACK_TO")
        trk.target = arwing_obj
        trk.track_axis = "TRACK_Y"
        trk.up_axis = "UP_Z"
        _add_limit_rot(bone, 0.65, 0.4, 1.05)
    return arm_obj


def _build_mecha_boa_spine_rig(col, boss_obj, frame_start, frame_end):
    _clear_rig_if_present(BOA_RIG_NAME)
    arm_data = bpy.data.armatures.new(BOA_RIG_NAME)
    arm_obj = bpy.data.objects.new(BOA_RIG_NAME, arm_data)
    _link_to_col(arm_obj, col)
    arm_obj.parent = boss_obj
    arm_obj.show_in_front = True

    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    try:
        eb = arm_data.edit_bones
        prev = None
        for i in range(30):
            y0 = i * 1.4
            y1 = (i + 1) * 1.4
            prev = _create_bone(eb, f"Vertebra_{i:02d}", (0.0, y0, 6.0), (0.0, y1, 6.0), prev)
        head = _create_bone(eb, "Head", (0.0, -3.2, 6.0), (0.0, 0.0, 6.0), eb["Vertebra_00"])
        _create_bone(eb, "Jaw_Upper", (0.0, -3.2, 6.6), (0.0, -6.0, 7.2), head)
        _create_bone(eb, "Jaw_Lower", (0.0, -3.2, 5.4), (0.0, -6.0, 4.6), head)
    finally:
        bpy.ops.object.mode_set(mode="OBJECT")

    pb = arm_obj.pose.bones
    for i in range(30):
        b = pb[f"Vertebra_{i:02d}"]
        b.rotation_mode = "XYZ"
        _add_limit_rot(b, 0.45, 0.35, 0.55)
    for bname in ("Head", "Jaw_Upper", "Jaw_Lower"):
        pb[bname].rotation_mode = "XYZ"
        _add_limit_rot(pb[bname], 0.55, 0.35, 0.45)

    step = max(1, (frame_end - frame_start) // 16)
    frames = list(range(frame_start, frame_end + 1, step))
    span = max(1, frame_end - frame_start)
    us = [(f - frame_start) / span for f in frames]
    zeros = [0.0] * len(frames)
    _action, fcurves = _ensure_action_channelbag(arm_obj, f"{BOA_RIG_NAME}_Action")
    for i in range(30):
        angs = [0.16 * math.sin(u * math.tau * 1.5 - i * 0.35) for u in us]
        dp = f'pose.bones["Vertebra_{i:02d}"].rotation_euler'
        _bulk_set_fcurve(fcurves, dp, 0, frames, zeros)
        _bulk_set_fcurve(fcurves, dp, 1, frames, zeros)
        _bulk_set_fcurve(fcurves, dp, 2, frames, angs)
    jaw_up = [0.22 * (0.5 + 0.5 * math.sin(u * math.tau * 2.0)) for u in us]
    jaw_lo = [-v for v in jaw_up]
    for bname, xs in (("Jaw_Upper", jaw_up), ("Jaw_Lower", jaw_lo)):
        dp = f'pose.bones["{bname}"].rotation_euler'
        _bulk_set_fcurve(fcurves, dp, 0, frames, xs)
        _bulk_set_fcurve(fcurves, dp, 1, frames, zeros)
        _bulk_set_fcurve(fcurves, dp, 2, frames, zeros)
    return arm_obj


def build_articulated_rigs(scene, sector, repo_root, warnings=None):
    """Builds articulated preview rigs matching the active sector (S1/S2 turrets, S3 Mecha-Boa 30 vertebrae)."""
    col = _ensure_collection(scene)
    arwing, boss = _ensure_actors(scene, sector, repo_root, warnings=warnings)
    f0, f1 = int(scene.frame_start), max(int(scene.frame_start) + 1, int(scene.frame_end))
    _build_arwing_rig(scene, col, arwing, f0, f1)
    if sector == 3:
        _clear_rig_if_present(TURRET_RIG_NAME)
        _build_mecha_boa_spine_rig(col, boss, f0, f1)
        ensure_wildlife_preview(scene, repo_root, warnings=warnings)
    else:
        _clear_rig_if_present(BOA_RIG_NAME)
        _remove_obj(WILDLIFE_NAME)
        _build_boss_turrets_rig(col, boss, arwing)


def _build_wire_sphere_rings_mesh(name, radius, segs=48):
    """Builds a 0-face 3-ring orthogonal wireframe sphere (XY, XZ, YZ) so actors stay 100% visible."""
    mesh = bpy.data.meshes.new(name)
    verts = []
    edges = []
    for plane in range(3):
        base = len(verts)
        for i in range(segs):
            a = (i / float(segs)) * math.tau
            ca, sa = math.cos(a) * radius, math.sin(a) * radius
            if plane == 0:
                verts.append((ca, sa, 0.0))
            elif plane == 1:
                verts.append((ca, 0.0, sa))
            else:
                verts.append((0.0, ca, sa))
            edges.append((base + i, base + ((i + 1) % segs)))
    mesh.from_pydata(verts, edges, [])
    return mesh


def ensure_safety_gizmos(scene, floor_z=0.0):
    """Creates edge-only wireframe `IB_Safety_Floor_2_2m` and `IB_Safety_Ship_7_5m` gizmos (0 blocking faces)."""
    col = _ensure_collection(scene)
    safe_rgba = (0.12, 0.92, 0.85, 0.75)

    floor_obj = bpy.data.objects.get(SAFETY_FLOOR_NAME)
    if floor_obj is None:
        mesh = bpy.data.meshes.new(SAFETY_FLOOR_NAME)
        verts = [
            (-44.0, -40.0, 0.0),
            (44.0, -40.0, 0.0),
            (44.0, 150.0, 0.0),
            (-44.0, 150.0, 0.0),
            (-44.0, 55.0, 0.0),
            (44.0, 55.0, 0.0),
            (0.0, -40.0, 0.0),
            (0.0, 150.0, 0.0),
        ]
        edges = [(0, 1), (1, 2), (2, 3), (3, 0), (4, 5), (6, 7)]
        mesh.from_pydata(verts, edges, [])
        floor_obj = bpy.data.objects.new(SAFETY_FLOOR_NAME, mesh)
        floor_obj.hide_render = True
        floor_obj.hide_select = True
        floor_obj.color = safe_rgba
        _link_to_col(floor_obj, col)
    floor_obj.display_type = "WIRE"
    floor_obj.location = (0.0, 0.0, floor_z + MIN_FLOOR_CLEARANCE)

    ship_obj = bpy.data.objects.get(SAFETY_SHIP_NAME)
    if ship_obj is None:
        mesh = _build_wire_sphere_rings_mesh(SAFETY_SHIP_NAME, MIN_SHIP_CLEARANCE, segs=48)
        ship_obj = bpy.data.objects.new(SAFETY_SHIP_NAME, mesh)
        ship_obj.hide_render = True
        ship_obj.hide_select = True
        ship_obj.color = safe_rgba
        _link_to_col(ship_obj, col)
    ship_obj.display_type = "WIRE"
    arwing = bpy.data.objects.get(ARWING_ACTOR_NAME)
    if arwing is not None:
        ship_obj.parent = arwing
        ship_obj.matrix_parent_inverse.identity()
        ship_obj.location = (0.0, 0.0, 0.0)
    visible = bool(getattr(scene, "ib_cinema_show_safety", False))
    floor_obj.hide_viewport = not visible
    ship_obj.hide_viewport = not visible
    return floor_obj, ship_obj


def check_camera_safety(scene):
    """Evaluates `IB_Cinema_Cam` clearance vs `2.2m` floor & `7.5m` ship sphere; colors gizmos."""
    cam_obj = bpy.data.objects.get(CAM_NAME) or scene.camera
    if cam_obj is None:
        return {"ok": True, "floorClearanceM": 99.0, "shipClearanceM": 99.0, "floorViolation": False, "shipViolation": False}
    sector = int(getattr(scene, "ib_cinema_sector", 1) or 1)
    floor_z = biome_preview_stage.get_biome_floor_z(SECTOR_TO_BIOME.get(sector, "ocean"))
    cam_pos = cam_obj.matrix_world.translation
    floor_clr = float(cam_pos.z - floor_z)
    floor_viol = floor_clr < MIN_FLOOR_CLEARANCE - 1e-4

    arwing = bpy.data.objects.get(ARWING_ACTOR_NAME)
    if arwing is not None:
        ship_clr = float((cam_pos - arwing.matrix_world.translation).length)
    else:
        ship_clr = 99.0
    ship_viol = ship_clr < MIN_SHIP_CLEARANCE - 1e-4
    ok = not (floor_viol or ship_viol)

    safe_col = (0.12, 0.92, 0.85, 0.30)
    red_col = (1.0, 0.14, 0.14, 0.85)
    f_obj = bpy.data.objects.get(SAFETY_FLOOR_NAME)
    s_obj = bpy.data.objects.get(SAFETY_SHIP_NAME)
    f_ptr = f_obj.as_pointer() if f_obj is not None else 0
    s_ptr = s_obj.as_pointer() if s_obj is not None else 0
    if f_obj is not None and (
        _last_safety_state.get("floor_viol") != floor_viol or _last_safety_state.get("f_ptr") != f_ptr
    ):
        _set_obj_display_color(f_obj, red_col if floor_viol else safe_col)
    if s_obj is not None and (
        _last_safety_state.get("ship_viol") != ship_viol or _last_safety_state.get("s_ptr") != s_ptr
    ):
        _set_obj_display_color(s_obj, red_col if ship_viol else safe_col)

    status = (
        f"SAFE (floor {floor_clr:.2f}m / ship {ship_clr:.2f}m)"
        if ok
        else f"VIOLATION! (floor {floor_clr:.2f}m / ship {ship_clr:.2f}m)"
    )
    if hasattr(scene, "ib_cinema_safety_status") and (
        _last_safety_state.get("status") != status or scene.ib_cinema_safety_status != status
    ):
        scene.ib_cinema_safety_status = status
    _last_safety_state.update(
        {"floor_viol": floor_viol, "ship_viol": ship_viol, "status": status, "f_ptr": f_ptr, "s_ptr": s_ptr}
    )
    return {
        "ok": ok,
        "floorClearanceM": round(floor_clr, 3),
        "shipClearanceM": round(ship_clr, 3),
        "floorViolation": floor_viol,
        "shipViolation": ship_viol,
    }


def apply_camera_safety_bounds_three(
    cam_pos,
    ship_pos,
    base_floor,
    prefer_sign=1.0,
    enforce_floor=True,
    enforce_ship=True,
    min_floor=MIN_FLOOR_CLEARANCE,
    min_ship=MIN_SHIP_CLEARANCE,
):
    """Exact Python mirror of `applyCameraSafetyBounds` in `src/core/cameraSpecs.js`."""
    cx, cy, cz = float(cam_pos[0]), float(cam_pos[1]), float(cam_pos[2])
    if enforce_floor:
        eff_floor = max(MIN_FLOOR_CLEARANCE, float(min_floor) if math.isfinite(float(min_floor)) else MIN_FLOOR_CLEARANCE)
        cy = max(cy, base_floor + eff_floor)
    if enforce_ship and ship_pos is not None:
        sx, sy, sz = float(ship_pos[0]), float(ship_pos[1]), float(ship_pos[2])
        dx, dy, dz = cx - sx, cy - sy, cz - sz
        min_d = max(MIN_SHIP_CLEARANCE, float(min_ship) if math.isfinite(float(min_ship)) else MIN_SHIP_CLEARANCE)
        if dx * dx + dy * dy + dz * dz < min_d * min_d:
            sign = (1.0 if dx >= 0 else -1.0) if abs(dx) > 0.5 else (1.0 if prefer_sign >= 0 else -1.0)
            rad_xz = math.sqrt(max(0.0, min_d * min_d - dy * dy - dz * dz))
            cx = _clamp(sx + sign * max(abs(dx), rad_xz), -MAX_LATERAL_ABS, MAX_LATERAL_ABS)
            ndx = cx - sx
            if ndx * ndx + dy * dy + dz * dz < min_d * min_d:
                cz = max(cz, sz + math.sqrt(max(0.0, min_d * min_d - ndx * ndx - dy * dy)))
    return (cx, cy, cz)


def _eval_actor_track(track, t, default_pos=(0.0, 0.0, 0.0), default_rot=(0.0, 0.0, 0.0)):
    if not track:
        return default_pos, default_rot
    if len(track) == 1 or t <= track[0]["t"]:
        return tuple(track[0]["pos"]), tuple(track[0].get("rot") or default_rot)
    if t >= track[-1]["t"]:
        return tuple(track[-1]["pos"]), tuple(track[-1].get("rot") or default_rot)
    for i in range(len(track) - 1):
        a, b = track[i], track[i + 1]
        if a["t"] <= t <= b["t"]:
            u = (t - a["t"]) / max(1e-6, b["t"] - a["t"])
            pos = tuple(_lerp(a["pos"][k], b["pos"][k], u) for k in range(3))
            ra = a.get("rot") or default_rot
            rb = b.get("rot") or default_rot
            rot = tuple(_lerp(ra[k], rb[k], u) for k in range(3))
            return pos, rot
    return tuple(track[-1]["pos"]), tuple(track[-1].get("rot") or default_rot)


def _eval_spring_profile_pose(doc, t, base_floor, ship_pos, boss_pos):
    fsm = doc.get("fsmState", "BOSS_REVEAL")
    dur = max(0.01, float(doc.get("durationSec", 2.3)))
    u = _clamp(t / dur, 0.0, 1.0)
    p = doc.get("springProfile") or {}
    sx, sy, sz = ship_pos
    bz = boss_pos[2]

    # Default chase pose
    cx, cy, cz = sx * 0.56, base_floor + CHASE_BASE_Y, CHASE_BASE_Z
    lx, ly, lz = sx * 0.42, base_floor + CHASE_LOOK_Y, CHASE_LOOK_Z
    focal, roll = CHASE_FOCAL, 0.0

    if fsm == "BOSS_REVEAL":
        z_in = _smootherstep(0.0, 0.28, u)
        weight = z_in * (1.0 - _smootherstep(0.56, 0.9, u))
        weight_lat = 1.0 - _smootherstep(0.7, 0.96, u)
        weight_entry = 1.0 - z_in
        drift = math.sin(_clamp((u - 0.08) / 0.72, 0.0, 1.0) * math.pi) * weight
        off_x = float(p.get("offsetX", 16.5))
        margin = MIN_SHIP_CLEARANCE + 3.0
        flank_x = _clamp(max(off_x, sx + margin) if off_x >= 0 else min(off_x, sx - margin), -MAX_LATERAL_ABS, MAX_LATERAL_ABS)
        cx = _lerp(cx, _clamp(flank_x + float(p.get("driftX", 4.5)) * drift, -MAX_LATERAL_ABS, MAX_LATERAL_ABS), weight_lat)
        cy = _lerp(_lerp(cy, base_floor + float(p.get("approachY", 7.4)), weight_entry), base_floor + float(p.get("offsetY", 6.2)), weight)
        cz = _lerp(_lerp(cz, float(p.get("approachZ", 1.5)), weight_entry), float(p.get("camZ", -14.5)), weight)
        look_w = max(weight, weight_lat * 0.75)
        lx = _lerp(lx, 0.0, look_w)
        ly = _lerp(ly, base_floor + float(p.get("lookY", 12.2)), look_w)
        lz_min = float(p.get("lookZMin", -125.0))
        lz_max = float(p.get("lookZMax", -66.0))
        lz = _lerp(lz, _clamp(bz, lz_min, lz_max), max(look_w, 0.45))
        focal = _lerp(_lerp(CHASE_FOCAL, float(p.get("approachFocal", 25.5)), weight_entry), float(p.get("focalPeak", 35.0)), weight)
    elif fsm == "BOSS_APPROACH":
        w_lat = _smootherstep(0.35, 0.85, u)
        w_fwd = _smootherstep(0.62, 1.0, u)
        off_x = float(p.get("offsetX", 16.5))
        margin = MIN_SHIP_CLEARANCE + 3.0
        flank_x = _clamp(max(off_x, sx + margin) if off_x >= 0 else min(off_x, sx - margin), -MAX_LATERAL_ABS, MAX_LATERAL_ABS)
        cx = _lerp(cx, flank_x, w_lat)
        cy = _lerp(cy, base_floor + float(p.get("approachY", 7.4)), w_lat)
        cz = _lerp(cz, float(p.get("approachZ", 1.5)), w_fwd)
        look_w = 0.72 * w_lat
        lx = _lerp(lx, 0.0, look_w)
        ly = _lerp(ly, base_floor + float(p.get("lookY", 12.2)), look_w)
        lz = _lerp(lz, bz, look_w)
        focal = _lerp(focal, float(p.get("approachFocal", 25.5)), w_lat)
    elif fsm == "DYING_DIVE" or fsm == "DYING_DETONATE":
        cx, cy, cz = sx * 0.35, max(base_floor + 7.5, sy + 3.2), 18.5
        lx, ly, lz, focal = sx, sy, sz, 24.0
    elif fsm == "GAME_OVER":
        sway = math.sin(t * 0.22) * 0.45
        cx, cy, cz = sx * 0.35 + sway, max(base_floor + 8.5, sy + 4.5), 19.0
        lx, ly, lz, focal = sx * 0.6, base_floor + 2.8, sz - 8.0, 23.0
    elif fsm == "VICTORY":
        sway = math.sin(t * 0.25) * 3.5
        cx, cy, cz = sway, base_floor + 11.2, 19.0
        lx, ly, lz, focal = sway * 0.3, base_floor + 6.0, -52.0, 22.0

    cx, cy, cz = apply_camera_safety_bounds_three((cx, cy, cz), ship_pos, base_floor)
    return (cx, cy, cz), (lx, ly, lz), _clamp(focal, MIN_FOCAL_MM, MAX_FOCAL_MM), roll


def _eval_spline_pose(doc, t, base_floor, ship_pos, boss_pos):
    kfs = doc.get("keyframes") or []
    if len(kfs) < 2:
        return _eval_spring_profile_pose(doc, t, base_floor, ship_pos, boss_pos)
    last = len(kfs) - 1
    idx = 0
    if t >= kfs[last]["t"]:
        idx = last - 1
    elif t > kfs[0]["t"]:
        for i in range(last):
            if kfs[i]["t"] <= t <= kfs[i + 1]["t"]:
                idx = i
                break
    k0 = kfs[idx - 1 if idx > 0 else 0]
    k1 = kfs[idx]
    k2 = kfs[idx + 1]
    k3 = kfs[idx + 2 if idx + 2 < len(kfs) else last]
    span = max(1e-6, k2["t"] - k1["t"])
    u = _clamp((t - k1["t"]) / span, 0.0, 1.0)
    interp = k1.get("interp", "LINEAR")

    space = doc.get("coordSpace", "WORLD")
    ox = ship_pos[0] if space == "RELATIVE_SHIP" else 0.0
    oy = ship_pos[1] if space == "RELATIVE_SHIP" else (base_floor if space == "RELATIVE_BOSS" else 0.0)
    oz = ship_pos[2] if space == "RELATIVE_SHIP" else (boss_pos[2] if space == "RELATIVE_BOSS" else 0.0)

    cam = tuple(ox + _eval_scalar(interp, k0["pos"][i], k1["pos"][i], k2["pos"][i], k3["pos"][i], u) if i == 0 else (oy + _eval_scalar(interp, k0["pos"][i], k1["pos"][i], k2["pos"][i], k3["pos"][i], u) if i == 1 else oz + _eval_scalar(interp, k0["pos"][i], k1["pos"][i], k2["pos"][i], k3["pos"][i], u)) for i in range(3))
    look = tuple(ox + _eval_scalar(interp, k0["look"][i], k1["look"][i], k2["look"][i], k3["look"][i], u) if i == 0 else (oy + _eval_scalar(interp, k0["look"][i], k1["look"][i], k2["look"][i], k3["look"][i], u) if i == 1 else oz + _eval_scalar(interp, k0["look"][i], k1["look"][i], k2["look"][i], k3["look"][i], u)) for i in range(3))
    focal = _clamp(_eval_scalar(interp, k0["focalMm"], k1["focalMm"], k2["focalMm"], k3["focalMm"], u), MIN_FOCAL_MM, MAX_FOCAL_MM)
    roll = _clamp(_eval_scalar(interp, k0["rollRad"], k1["rollRad"], k2["rollRad"], k3["rollRad"], u), -0.8, 0.8)
    sb = doc.get("safetyBounds") or {}
    eff_floor = bool(sb.get("enforceFloor", True))
    eff_ship = bool(sb.get("enforceShip", True))
    if eff_floor or eff_ship:
        cam = apply_camera_safety_bounds_three(
            cam,
            ship_pos,
            base_floor,
            enforce_floor=eff_floor,
            enforce_ship=eff_ship,
            min_floor=float(sb.get("minFloorClearance", MIN_FLOOR_CLEARANCE)),
            min_ship=float(sb.get("minShipClearance", MIN_SHIP_CLEARANCE)),
        )
    return cam, look, focal, roll


def _write_marker_wav(wav_path, doc, duration_sec):
    sr = 22050
    dur = _clamp(float(duration_sec), 0.2, 60.0)
    n_samples = max(sr // 2, int(round(dur * sr)))
    pulse_step = int(sr * 0.5)
    pulse_len = int(sr * 0.04)
    pulse_decay = sr * 0.012
    tone_spans = []
    for mk in doc.get("markers") or []:
        t = _clamp(float(mk.get("t", 0.0)), 0.0, dur)
        freq = MARKER_TONE_HZ.get(str(mk.get("event", "")).upper(), 440.0)
        start = min(n_samples - 1, int(round(t * sr)))
        tone_len = min(int(sr * 0.12), n_samples - start)
        if tone_len > 0:
            tone_spans.append((start, start + tone_len, tone_len, freq))

    chunk_size = 4096
    with wave.open(wav_path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        for base in range(0, n_samples, chunk_size):
            count = min(chunk_size, n_samples - base)
            pcm_chunk = array.array("h", [0] * count)
            active_tones = [ts for ts in tone_spans if ts[1] > base and ts[0] < base + count]
            for off in range(count):
                idx = base + off
                sample = 0.0
                p_off = idx % pulse_step
                if p_off < pulse_len:
                    sample += 0.14 * math.exp(-p_off / pulse_decay) * math.sin(math.tau * 110.0 * p_off / sr)
                for ts_start, ts_end, ts_len, freq in active_tones:
                    if ts_start <= idx < ts_end:
                        i = idx - ts_start
                        sample += 0.45 * math.sin(math.pi * i / max(1, ts_len)) * math.sin(math.tau * freq * i / sr)
                pcm_chunk[off] = int(_clamp(sample, -0.98, 0.98) * 32767.0)
            wf.writeframes(pcm_chunk.tobytes())


def sync_vse_audio_track(scene, doc, repo_root):
    """Synthesizes `.cache/studio/audio/<seq_id>_markers.wav` and mounts it on VSE channel 1."""
    seq_id = str(doc.get("id", "s1_boss_reveal"))
    dur = max(0.2, float(doc.get("durationSec", 2.3)))
    wav_path = export_cinematics.resolve_confined_audio_wav(repo_root, seq_id)
    _write_marker_wav(wav_path, doc, dur)

    se = scene.sequence_editor or scene.sequence_editor_create()
    strips = getattr(se, "strips", None)
    if strips is None:
        strips = getattr(se, "sequences", None)
    if strips is None:
        return wav_path
    old = strips.get(VSE_STRIP_NAME)
    if old is not None:
        strips.remove(old)
    strip = strips.new_sound(name=VSE_STRIP_NAME, filepath=wav_path, channel=1, frame_start=0)
    strip.volume = 0.85
    with contextlib.suppress(AttributeError):
        strip.show_waveform = True
    wm = getattr(bpy.context, "window_manager", None)
    if wm is not None:
        for win in wm.windows:
            ws = getattr(win, "workspace", None)
            if ws is not None and hasattr(ws, "sequencer_scene") and ws.sequencer_scene is None:
                with contextlib.suppress(AttributeError, RuntimeError):
                    ws.sequencer_scene = scene
    return wav_path


def _store_nla_action(obj, action_name, frame_start):
    ad = obj.animation_data
    if ad is None or ad.action is None:
        return
    _remove_nla_strip(obj, action_name)
    existing = bpy.data.actions.get(action_name)
    if existing is not None and existing is not ad.action and existing.users == 0:
        bpy.data.actions.remove(existing)
    if ad.action.name != action_name:
        ad.action.name = action_name
    track = next((t for t in ad.nla_tracks if t.name == action_name), None)
    if track is None:
        track = ad.nla_tracks.new()
        track.name = action_name
    track.mute = True
    strip = track.strips.new(action_name, frame_start, ad.action)
    strip.mute = True


def _clear_object_animation(obj):
    _detach_and_purge_action(obj)
    if obj.type == "CAMERA":
        _detach_and_purge_action(obj.data)


def _cull_cinema_boss_arena_props(sector=1):
    """Hides corridor rails & foreground center obstacles while keeping lateral canyon/gorge cliffs visible 1:1."""
    rails = bpy.data.objects.get(biome_preview_stage.CORRIDOR_RAILS_NAME)
    if rails is not None:
        rails.hide_viewport = True
        rails.hide_render = True
    labo_col = bpy.data.collections.get(biome_preview_stage.LABO_STAGE_COL_NAME)
    if labo_col is None:
        return
    blockers = ("arwing", "oilrig", "canyon_bridge", "jungle_arch", "sea_stack", "carbet", "raft", "snag", "lily", "rail")
    keep = ("water", "gorge", "parallax", "backdrop", "sun", "light", "sky")
    cliff_idx = 0
    for obj in list(labo_col.objects):
        low = obj.name.lower()
        inst_col = getattr(obj, "instance_collection", None)
        cname = inst_col.name.lower() if inst_col else ""
        if any(k in low for k in keep):
            continue
        if sector == 2 and ("canyon_cliff" in cname or "canyon_cliff" in low):
            # Frame red canyon cliffs on arena flanks (+/-24m, y=95/155) matching WebGL2 boss arena 1:1.
            cx, cy = S2_ARENA_CLIFF_POS[cliff_idx % len(S2_ARENA_CLIFF_POS)]
            cliff_idx += 1
            obj.location.x = cx
            obj.location.y = cy
            obj.hide_viewport = False
            obj.hide_render = False
            continue
        if sector == 1 and ("sea_stack" in cname or "sea_stack" in low):
            if abs(float(obj.location.x)) >= 30.0:
                obj.hide_viewport = False
                obj.hide_render = False
                continue
        loc = obj.matrix_world.translation
        in_arena_center = abs(loc.x) < 26.0 and -20.0 <= loc.y <= 115.0
        is_blocker = any(b in low for b in blockers)
        if is_blocker or in_arena_center:
            obj.hide_viewport = True
            obj.hide_render = True


def _ensure_stage_for_sector(scene, sector, repo_root, warnings=None):
    bkey = SECTOR_TO_BIOME.get(sector, "ocean")
    if hasattr(scene, "ib_biome_key"):
        scene.ib_biome_key = bkey
    if hasattr(scene, "ib_biome_labo_stage"):
        scene.ib_biome_labo_stage = True
    try:
        ops_biome.load_biome_json_into_scene(scene, bkey, repo_root)
    except Exception as exc:
        msg = f"biome load failed ({bkey}): {exc}"
        if warnings is not None:
            warnings.append(msg)
        if hasattr(scene, "ib_cinema_status"):
            scene.ib_cinema_status = f"WARN: {msg}"
    _cull_cinema_boss_arena_props(sector=sector)


def focus_cinematics_workspace(context, show_vse=False, show_rigs=False):
    """Ensures clean 1:1 Camera viewport (zero rails/empties clutter), `IB Cinematics` tab, Timeline & VSE."""
    if os.environ.get("IB_STUDIO_HEADLESS_CAPTURE") == "1":
        with contextlib.suppress(AttributeError, RuntimeError):
            context.preferences.system.use_region_overlap = False
    wm = getattr(context, "window_manager", None)
    if wm is None:
        return
    for win in wm.windows:
        ws = getattr(win, "workspace", None)
        if show_vse and ws is not None and hasattr(ws, "sequencer_scene"):
            with contextlib.suppress(AttributeError, RuntimeError):
                ws.sequencer_scene = context.scene
        screen = getattr(win, "screen", None)
        if screen is None:
            continue
        for m in context.scene.timeline_markers:
            m.select = True
        tall_tl = max(
            (a for a in screen.areas if a.type in ("DOPESHEET_EDITOR", "SEQUENCE_EDITOR")),
            key=lambda a: a.height,
            default=None,
        )
        for area in screen.areas:
            if area.type == "VIEW_3D":
                sp = getattr(area.spaces, "active", None)
                if sp is not None:
                    sp.show_region_ui = True
                    sp.shading.type = "MATERIAL"
                    ov = getattr(sp, "overlay", None)
                    if ov is not None:
                        for attr, val in (
                            ("show_floor", False),
                            ("show_axis_x", False),
                            ("show_axis_y", False),
                            ("show_extras", False),
                            ("show_relationship_lines", False),
                            ("show_object_origins", False),
                            ("show_cursor", False),
                            ("show_bones", bool(show_rigs)),
                        ):
                            with contextlib.suppress(AttributeError):
                                setattr(ov, attr, val)
                    if hasattr(sp, "region_3d"):
                        sp.region_3d.view_perspective = "CAMERA"
                        sp.region_3d.view_camera_zoom = 24.0
                win_reg = next((r for r in area.regions if r.type == "WINDOW"), None)
                if win_reg is not None:
                    with (
                        contextlib.suppress(RuntimeError, AttributeError),
                        context.temp_override(window=win, area=area, region=win_reg),
                    ):
                        bpy.ops.view3d.view_center_camera()
                for reg in area.regions:
                    if reg.type == "UI":
                        with contextlib.suppress(AttributeError, RuntimeError):
                            reg.active_panel_category = "IB Cinematics"
                area.tag_redraw()
            elif area is tall_tl:
                target_type = "SEQUENCE_EDITOR" if show_vse else "DOPESHEET_EDITOR"
                if show_vse and ws is not None and hasattr(ws, "sequencer_scene"):
                    with contextlib.suppress(AttributeError, RuntimeError):
                        ws.sequencer_scene = context.scene
                if area.type != target_type:
                    area.type = target_type
                    with contextlib.suppress(AttributeError, TypeError, RuntimeError):
                        area.ui_type = target_type
                sp = getattr(area.spaces, "active", None)
                if sp is not None:
                    if target_type == "DOPESHEET_EDITOR":
                        with contextlib.suppress(AttributeError, TypeError):
                            sp.mode = "TIMELINE"
                        with contextlib.suppress(AttributeError):
                            sp.show_markers = True
                        if hasattr(sp, "dopesheet"):
                            with contextlib.suppress(AttributeError):
                                sp.dopesheet.show_only_selected = False
                    else:
                        with contextlib.suppress(AttributeError, TypeError):
                            sp.view_type = "SEQUENCER"
                        with contextlib.suppress(AttributeError):
                            sp.show_markers = True
                        with contextlib.suppress(AttributeError):
                            sp.show_strip_offset = False
                        se = context.scene.sequence_editor
                        strips = (getattr(se, "strips", None) or getattr(se, "sequences", None)) if se else None
                        if strips is not None:
                            for st in strips:
                                st.select = True
                win_reg = next((r for r in area.regions if r.type == "WINDOW"), None)
                if win_reg is not None:
                    with (
                        contextlib.suppress(RuntimeError, AttributeError),
                        context.temp_override(window=win, area=area, region=win_reg),
                    ):
                        if target_type == "SEQUENCE_EDITOR":
                            bpy.ops.sequencer.view_all()
                            bpy.ops.sequencer.view_selected()
                        else:
                            bpy.ops.action.view_all()
                area.tag_redraw()


def _bake_sequence_fcurves(cam_obj, tgt_obj, arwing, boss, seq_id, samples, has_nonzero_roll):
    """Bulk-writes camera, target, and actor F-Curves via `foreach_set` with zero `.001` action leaks."""
    frames = [item[0] for item in samples]
    cam_locs = [[], [], []]
    tgt_locs = [[], [], []]
    cam_lens = []
    cam_rolls = []
    cam_quats = [[], [], [], []]
    arw_locs = [[], [], []]
    arw_rots = [[], [], []]
    boss_locs = [[], [], []]
    boss_rots = [[], [], []]

    prev_quat = None
    for _f, cam_p, look_p, focal_mm, roll_rad, ship_w, ship_r, boss_w, boss_r in samples:
        cam_bl = Vector(blender_compat.three_to_blender(cam_p))
        tgt_bl = Vector(blender_compat.three_to_blender(look_p))
        arw_bl = blender_compat.three_to_blender(ship_w)
        arw_eu = (float(ship_r[0]), -float(ship_r[2]), float(ship_r[1]))
        boss_bl = blender_compat.three_to_blender(boss_w)
        boss_eu = (float(boss_r[0]), -float(boss_r[2]), float(boss_r[1]))
        for idx in range(3):
            cam_locs[idx].append(cam_bl[idx])
            tgt_locs[idx].append(tgt_bl[idx])
            arw_locs[idx].append(arw_bl[idx])
            arw_rots[idx].append(arw_eu[idx])
            boss_locs[idx].append(boss_bl[idx])
            boss_rots[idx].append(boss_eu[idx])
        cam_lens.append(focal_mm)
        cam_rolls.append(roll_rad)
        if has_nonzero_roll:
            direction = tgt_bl - cam_bl
            if direction.length > 1e-5:
                up_axis = "Z" if abs(direction.normalized().y) > 0.999 else "Y"
                q = direction.to_track_quat("-Z", up_axis) @ Quaternion((0.0, 0.0, 1.0), roll_rad)
                if prev_quat is not None and prev_quat.dot(q) < 0.0:
                    q.negate()
                prev_quat = q.copy()
            else:
                q = prev_quat if prev_quat is not None else Quaternion()
            for idx in range(4):
                cam_quats[idx].append(q[idx])

    cam_action_name = f"IB_Cam_{seq_id}"
    _remove_nla_strip(cam_obj, cam_action_name)
    _cam_act, cam_fc = _ensure_action_channelbag(cam_obj, cam_action_name)
    _lens_act, lens_fc = _ensure_action_channelbag(cam_obj.data, f"{CAM_NAME}_Lens_Action")
    _tgt_act, tgt_fc = _ensure_action_channelbag(tgt_obj, f"{TARGET_NAME}_Action")
    _arw_act, arw_fc = _ensure_action_channelbag(arwing, f"{ARWING_ACTOR_NAME}_Action")
    _boss_act, boss_fc = _ensure_action_channelbag(boss, f"{BOSS_ACTOR_NAME}_Action")

    for idx in range(3):
        _bulk_set_fcurve(cam_fc, "location", idx, frames, cam_locs[idx])
        _bulk_set_fcurve(tgt_fc, "location", idx, frames, tgt_locs[idx])
        _bulk_set_fcurve(arw_fc, "location", idx, frames, arw_locs[idx])
        _bulk_set_fcurve(arw_fc, "rotation_euler", idx, frames, arw_rots[idx])
        _bulk_set_fcurve(boss_fc, "location", idx, frames, boss_locs[idx])
        _bulk_set_fcurve(boss_fc, "rotation_euler", idx, frames, boss_rots[idx])
    _bulk_set_fcurve(cam_fc, '["ib_cinema_roll_rad"]', 0, frames, cam_rolls)
    _bulk_set_fcurve(lens_fc, "lens", 0, frames, cam_lens)
    arwing.rotation_mode = "XYZ"
    boss.rotation_mode = "XYZ"
    if has_nonzero_roll:
        cam_obj.rotation_mode = "QUATERNION"
        for idx in range(4):
            _bulk_set_fcurve(cam_fc, "rotation_quaternion", idx, frames, cam_quats[idx])


def _bake_boa_iso_fcurves(frames_data, frames, boa_nodes):
    """Bulk-bakes Mecha-Boa head, 16 spine segments, and girth scale F-Curves."""
    if not boa_nodes or not frames_data or "boaHead" not in frames_data[0]:
        return
    head_obj = boa_nodes.get("boa_head")
    if head_obj is not None:
        head_locs = [[], [], []]
        head_quats = [[], [], [], []]
        prev_q = None
        for fd in frames_data:
            bh = fd["boaHead"]
            hl = blender_compat.three_to_blender(bh[0:3])
            hq = _three_quat_to_blender_quat(bh[3:7])
            if prev_q is not None and prev_q.dot(hq) < 0.0:
                hq.negate()
            prev_q = hq.copy()
            for idx in range(3):
                head_locs[idx].append(hl[idx])
            for idx in range(4):
                head_quats[idx].append(hq[idx])
        head_obj.rotation_mode = "QUATERNION"
        _h_act, h_fc = _ensure_action_channelbag(head_obj, "IB_Boa_head_Action")
        for idx in range(3):
            _bulk_set_fcurve(h_fc, "location", idx, frames, head_locs[idx])
        for idx in range(4):
            _bulk_set_fcurve(h_fc, "rotation_quaternion", idx, frames, head_quats[idx])

    seg_count = len(frames_data[0].get("boaSegs") or ())
    for si in range(seg_count):
        seg_obj = boa_nodes.get(f"boa_seg_{si:02d}")
        if seg_obj is None:
            continue
        girth_obj = boa_nodes.get(f"boa_seg_{si:02d}_girth")
        s_locs = [[], [], []]
        s_quats = [[], [], [], []]
        g_scales = [[], [], []]
        has_girth = girth_obj is not None and len(frames_data[0]["boaSegs"][si]) >= 10
        prev_q = None
        for fd in frames_data:
            seg = fd["boaSegs"][si]
            sl = blender_compat.three_to_blender(seg[0:3])
            sq = _three_quat_to_blender_quat(seg[3:7])
            if prev_q is not None and prev_q.dot(sq) < 0.0:
                sq.negate()
            prev_q = sq.copy()
            for idx in range(3):
                s_locs[idx].append(sl[idx])
            for idx in range(4):
                s_quats[idx].append(sq[idx])
            if has_girth:
                # Three.js (sx, sy, sz) = (g, g, 1) -> Blender Z-up (sx, sz, sy) = (g, 1, g)
                g_scales[0].append(float(seg[7]))
                g_scales[1].append(float(seg[9]))
                g_scales[2].append(float(seg[8]))
        seg_obj.rotation_mode = "QUATERNION"
        seg_obj.scale = (1.0, 1.0, 1.0)
        _s_act, s_fc = _ensure_action_channelbag(seg_obj, f"IB_Boa_seg_{si:02d}_Action")
        for idx in range(3):
            _bulk_set_fcurve(s_fc, "location", idx, frames, s_locs[idx])
        for idx in range(4):
            _bulk_set_fcurve(s_fc, "rotation_quaternion", idx, frames, s_quats[idx])
        if has_girth:
            _g_act, g_fc = _ensure_action_channelbag(girth_obj, f"IB_Boa_seg_{si:02d}_girth_Action")
            for idx in range(3):
                _bulk_set_fcurve(g_fc, "scale", idx, frames, g_scales[idx])


def _bake_iso_track_fcurves(cam_obj, tgt_obj, arwing, boss, seq_id, iso_track, floor_z, boa_nodes=None):
    """Bulk-bakes deterministic 60 Hz ISO reference tracks into Blender Timeline F-Curves."""
    frames_data = iso_track.get("frames") or []
    frame_start = int(iso_track.get("frameStart", 0))
    frames = [frame_start + i for i in range(len(frames_data))]
    y_shift = float(floor_z) - float(iso_track.get("baseFloor", 0.0))

    cam_locs = [[], [], []]
    tgt_locs = [[], [], []]
    cam_lens = []
    cam_rolls = []
    arw_locs = [[], [], []]
    arw_quats = [[], [], [], []]
    boss_locs = [[], [], []]
    boss_quats = [[], [], [], []]
    boss_scales = []
    prev_arw_q = None
    prev_boss_q = None

    for fd in frames_data:
        c = fd["cam"]
        a = fd["arwing"]
        b = fd["boss"]
        cam_bl = blender_compat.three_to_blender((c[0], c[1] + y_shift, c[2]))
        tgt_bl = blender_compat.three_to_blender((c[3], c[4] + y_shift, c[5]))
        arw_bl = blender_compat.three_to_blender((a[0], a[1] + y_shift, a[2]))
        boss_bl = blender_compat.three_to_blender((b[0], b[1] + y_shift, b[2]))
        aq = _three_euler_to_blender_quat(a[3:6])
        bq = _three_euler_to_blender_quat(b[3:6])
        if prev_arw_q is not None and prev_arw_q.dot(aq) < 0.0:
            aq.negate()
        prev_arw_q = aq.copy()
        if prev_boss_q is not None and prev_boss_q.dot(bq) < 0.0:
            bq.negate()
        prev_boss_q = bq.copy()
        for idx in range(3):
            cam_locs[idx].append(cam_bl[idx])
            tgt_locs[idx].append(tgt_bl[idx])
            arw_locs[idx].append(arw_bl[idx])
            boss_locs[idx].append(boss_bl[idx])
        for idx in range(4):
            arw_quats[idx].append(aq[idx])
            boss_quats[idx].append(bq[idx])
        boss_scales.append(float(fd.get("bossScale", 1.0)))
        cam_lens.append(blender_compat.fov_deg_to_focal_mm(float(c[6]), 24.0))
        cam_rolls.append(float(c[7]))

    cam_action_name = f"IB_Cam_{seq_id}"
    _remove_nla_strip(cam_obj, cam_action_name)
    _cam_act, cam_fc = _ensure_action_channelbag(cam_obj, cam_action_name)
    _lens_act, lens_fc = _ensure_action_channelbag(cam_obj.data, f"{CAM_NAME}_Lens_Action")
    _tgt_act, tgt_fc = _ensure_action_channelbag(tgt_obj, f"{TARGET_NAME}_Action")
    _arw_act, arw_fc = _ensure_action_channelbag(arwing, f"{ARWING_ACTOR_NAME}_Action")
    _boss_act, boss_fc = _ensure_action_channelbag(boss, f"{BOSS_ACTOR_NAME}_Action")

    cam_obj.rotation_mode = "QUATERNION"
    cam_obj.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
    arwing.rotation_mode = "QUATERNION"
    boss.rotation_mode = "QUATERNION"
    boss.scale = (boss_scales[0], boss_scales[0], boss_scales[0]) if boss_scales else (1.0, 1.0, 1.0)

    for idx in range(3):
        _bulk_set_fcurve(cam_fc, "location", idx, frames, cam_locs[idx])
        _bulk_set_fcurve(tgt_fc, "location", idx, frames, tgt_locs[idx])
        _bulk_set_fcurve(arw_fc, "location", idx, frames, arw_locs[idx])
        _bulk_set_fcurve(boss_fc, "location", idx, frames, boss_locs[idx])
        _bulk_set_fcurve(boss_fc, "scale", idx, frames, boss_scales)
    for idx in range(4):
        _bulk_set_fcurve(arw_fc, "rotation_quaternion", idx, frames, arw_quats[idx])
        _bulk_set_fcurve(boss_fc, "rotation_quaternion", idx, frames, boss_quats[idx])
    _bulk_set_fcurve(cam_fc, '["ib_cinema_roll_rad"]', 0, frames, cam_rolls)
    _bulk_set_fcurve(lens_fc, "lens", 0, frames, cam_lens)
    _bake_boa_iso_fcurves(frames_data, frames, boa_nodes)


def load_cinematic_sequence(context, seq_id, repo_root=None, load_stage=True, build_rigs=True, sync_audio=True):
    """Loads a JSON-First cinematic sequence into Blender Timeline, F-Curves, NLA, markers & VSE."""
    global _suppress_scrub
    root = repo_root or get_repo_root()
    scene = context.scene
    doc = export_cinematics.load_cinematic_json(root, seq_id)
    sector = int(doc.get("sector", 1))
    b_sector = sector if sector in (1, 2, 3) else 1
    floor_z = biome_preview_stage.get_biome_floor_z(SECTOR_TO_BIOME.get(b_sector, "ocean"))
    duration = float(doc.get("durationSec", 2.3))
    fps = 60
    frame_end = max(1, round(duration * fps))
    warnings = []

    _suppress_scrub = True
    try:
        scene.render.fps = fps
        scene.render.fps_base = 1.0
        scene.frame_start = 0
        scene.frame_end = frame_end
        scene.ib_cinema_seq_id = seq_id if any(it[0] == seq_id for it in SEQUENCE_ENUM_ITEMS) else scene.ib_cinema_seq_id
        scene.ib_cinema_active_id = seq_id
        scene.ib_cinema_sector = sector
        scene.ib_cinema_fsm_state = str(doc.get("fsmState", "BOSS_REVEAL"))
        scene.ib_cinema_coord_space = str(doc.get("coordSpace", "WORLD"))
        scene.ib_cinema_mode = str(doc.get("mode", "SPRING_PROFILE"))

        if load_stage:
            _ensure_stage_for_sector(scene, b_sector, root, warnings=warnings)
        cam_obj, tgt_obj = _get_or_create_camera_rig(scene)
        arwing, boss = _ensure_actors(scene, b_sector, root, warnings=warnings)
        boa_nodes = {}
        if b_sector == 3:
            boa_nodes = _spawn_appended_boa(_ensure_collection(scene), boss, root, warnings=warnings)
        ensure_safety_gizmos(scene, floor_z=floor_z)

        _clear_object_animation(cam_obj)
        _clear_object_animation(tgt_obj)
        _clear_object_animation(arwing)
        _clear_object_animation(boss)

        iso_track = _load_iso_track(root, seq_id) if doc.get("mode") == "SPRING_PROFILE" else None
        if iso_track is not None and iso_track.get("frames"):
            frame_start = int(iso_track.get("frameStart", 0))
            frame_end = int(iso_track.get("frameEnd", len(iso_track["frames"]) - 1))
            scene.frame_start = frame_start
            scene.frame_end = frame_end
            for cname in ("IB_TrackTo", "IB_RollOffset"):
                con = cam_obj.constraints.get(cname)
                if con is not None:
                    con.mute = False
            roll_ctrl = bpy.data.objects.get(ROLL_DRIVER_EMPTY_NAME)
            if roll_ctrl is not None:
                roll_ctrl.hide_viewport = False
            _bake_iso_track_fcurves(cam_obj, tgt_obj, arwing, boss, seq_id, iso_track, floor_z, boa_nodes=boa_nodes)
            _store_nla_action(cam_obj, f"IB_Cam_{seq_id}", frame_start)
        else:
            actors = doc.get("actors") or {}
            arw_track = actors.get("arwing") or []
            boss_track = actors.get("boss") or []
            sample_step = 1 if frame_end <= 180 else max(2, frame_end // 120)
            sample_frames = list(range(0, frame_end + 1, sample_step))
            if sample_frames[-1] != frame_end:
                sample_frames.append(frame_end)

            samples = []
            for f in sample_frames:
                t = f / float(fps)
                ship_p, ship_r = _eval_actor_track(arw_track, t, (0.0, 6.5, 0.0))
                boss_p, boss_r = _eval_actor_track(boss_track, t, (0.0, 0.0, -86.0))
                ship_w = (ship_p[0], ship_p[1] + floor_z, ship_p[2])
                boss_w = (boss_p[0], boss_p[1] + floor_z, boss_p[2])
                if doc.get("mode") == "SPLINE_KEYFRAMES":
                    cam_p, look_p, focal_mm, roll_rad = _eval_spline_pose(doc, t, floor_z, ship_w, boss_w)
                else:
                    cam_p, look_p, focal_mm, roll_rad = _eval_spring_profile_pose(doc, t, floor_z, ship_w, boss_w)
                samples.append((f, cam_p, look_p, focal_mm, float(roll_rad), ship_w, ship_r, boss_w, boss_r))

            has_nonzero_roll = any(abs(item[4]) > 1e-5 for item in samples)
            track_con = cam_obj.constraints.get("IB_TrackTo")
            roll_con = cam_obj.constraints.get("IB_RollOffset")
            if track_con is not None:
                track_con.mute = has_nonzero_roll
            if roll_con is not None:
                roll_con.mute = has_nonzero_roll
            roll_ctrl = bpy.data.objects.get(ROLL_DRIVER_EMPTY_NAME)
            if roll_ctrl is not None:
                roll_ctrl.hide_viewport = False

            _bake_sequence_fcurves(cam_obj, tgt_obj, arwing, boss, seq_id, samples, has_nonzero_roll)
            _store_nla_action(cam_obj, f"IB_Cam_{seq_id}", 0)

        scene.timeline_markers.clear()
        for mk in doc.get("markers") or []:
            mf = max(0, min(frame_end, int(round(float(mk.get("t", 0.0)) * fps))))
            scene.timeline_markers.new(name=export_cinematics.format_marker_name(mk), frame=mf)

        if build_rigs:
            build_articulated_rigs(scene, b_sector, root, warnings=warnings)
        if sync_audio:
            sync_vse_audio_track(scene, doc, root)

        scene.camera = cam_obj
        scene.frame_set(0)
        if context.view_layer:
            context.view_layer.update()
        safety = check_camera_safety(scene)
        status = f"Loaded {seq_id} ({len(doc.get('markers') or [])} mk, {frame_end}f)"
        if warnings:
            status = f"{status} | WARN: {'; '.join(warnings[:2])}"
        scene.ib_cinema_status = status
        return {"doc": doc, "safety": safety, "frameEnd": frame_end}
    finally:
        _suppress_scrub = False


def get_cinema_camera_pose(scene):
    """Returns Three.js Y-up pose dict for `IB_Cinema_Cam`."""
    cam_obj = bpy.data.objects.get(CAM_NAME) or scene.camera
    tgt_obj = bpy.data.objects.get(TARGET_NAME)
    if cam_obj is None:
        return {"pos": [0.0, 8.8, 13.5], "target": [0.0, 7.4, -52.0], "focalMm": 24.0, "rollRad": 0.0}
    pos = list(blender_compat.blender_to_three(cam_obj.matrix_world.translation))
    if tgt_obj is not None:
        tgt = list(blender_compat.blender_to_three(tgt_obj.matrix_world.translation))
    else:
        fwd = (cam_obj.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))).normalized()
        ft = blender_compat.blender_to_three(fwd)
        tgt = [pos[0] + ft[0] * 20.0, pos[1] + ft[1] * 20.0, pos[2] + ft[2] * 20.0]
    focal = _clamp(float(cam_obj.data.lens), MIN_FOCAL_MM, MAX_FOCAL_MM)
    roll = _clamp(float(cam_obj.get("ib_cinema_roll_rad", 0.0)), -0.8, 0.8)
    return {
        "pos": [round(v, 3) for v in pos],
        "target": [round(v, 3) for v in tgt],
        "focalMm": round(focal, 3),
        "fovDeg": round(blender_compat.focal_mm_to_fov_deg(focal, 24.0), 3),
        "rollRad": round(roll, 4),
    }


def build_scrub_payload(scene, action="scrub", sequence_doc=None):
    """Builds a validated `cinematic.scrub` WebSocket payload."""
    seq_id = str(getattr(scene, "ib_cinema_active_id", "") or getattr(scene, "ib_cinema_seq_id", "s1_boss_reveal"))
    raw_attr = getattr(scene, "ib_cinema_sector", 1)
    raw_sec = 1 if raw_attr is None else int(raw_attr)
    sector = raw_sec if raw_sec in (0, 1, 2, 3) else 1
    fps = 60
    frame = max(0, int(scene.frame_current))
    payload = {
        "action": action,
        "sequenceId": seq_id,
        "sector": sector,
        "fsmState": str(getattr(scene, "ib_cinema_fsm_state", "BOSS_REVEAL")),
        "frame": frame,
        "fps": fps,
        "t": round(frame / float(fps), 4),
        "pose": get_cinema_camera_pose(scene),
    }
    if action == "patch" and sequence_doc is not None:
        payload["sequence"] = sequence_doc
    return payload


def _send_scrub(scene, action="scrub", sequence_doc=None):
    from . import get_client

    client = get_client()
    if not client.is_connected():
        return False
    payload = build_scrub_payload(scene, action=action, sequence_doc=sequence_doc)
    client.send_message("cinematic.scrub", payload)
    return True


def _on_frame_change(scene, _depsgraph=None):
    global _last_scrub_ts
    if _suppress_scrub:
        return
    if not getattr(scene, "ib_cinema_live_scrub", False):
        return
    now = time.monotonic()
    if now - _last_scrub_ts < 0.016:
        return
    _last_scrub_ts = now
    check_camera_safety(scene)
    with contextlib.suppress(Exception):
        _send_scrub(scene, action="scrub")


def _update_show_safety(self, _context):
    vis = bool(self.ib_cinema_show_safety)
    for name in (SAFETY_FLOOR_NAME, SAFETY_SHIP_NAME):
        obj = bpy.data.objects.get(name)
        if obj is not None:
            obj.hide_viewport = not vis


class IB_OT_CinemaLoadSequence(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_load_sequence"
    bl_label = "Load Sequence"
    bl_description = "Load selected cinematic sequence into Timeline, NLA, rigs & VSE audio"

    def execute(self, context):
        seq_id = context.scene.ib_cinema_seq_id
        try:
            res = load_cinematic_sequence(context, seq_id, get_repo_root(), load_stage=True)
        except Exception as exc:
            context.scene.ib_cinema_status = f"Load Error: {exc}"
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        self.report({"INFO"}, f"Loaded {seq_id} ({res['frameEnd']} frames)")
        return {"FINISHED"}


class IB_OT_CinemaImportAll(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_import_all"
    bl_label = "Import All (S1-S3)"
    bl_description = "Import all sequences from index.json as named NLA Actions (IB_Cam_<id>)"

    def execute(self, context):
        try:
            root = get_repo_root()
            idx = export_cinematics.load_cinematic_index(root)
            seqs = idx.get("sequences") or []
            prev_id = context.scene.ib_cinema_active_id or "s1_boss_reveal"
            count = 0
            for entry in seqs:
                sid = entry.get("id")
                if not sid:
                    continue
                load_cinematic_sequence(context, sid, root, load_stage=False, build_rigs=False, sync_audio=False)
                count += 1
            if prev_id and any(s.get("id") == prev_id for s in seqs):
                load_cinematic_sequence(context, prev_id, root, load_stage=True, build_rigs=True, sync_audio=True)
            context.scene.ib_cinema_status = f"Imported {count} sequences into NLA"
            self.report({"INFO"}, f"Imported {count} cinematic Actions")
            return {"FINISHED"}
        except Exception as exc:
            context.scene.ib_cinema_status = f"Import Error: {exc}"
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}


class IB_OT_CinemaAddMarker(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_add_marker"
    bl_label = "Add Marker at Frame"
    bl_description = "Insert a structured SIM_EVENT marker at the current frame"

    def execute(self, context):
        scene = context.scene
        ev = scene.ib_cinema_marker_event
        name = MARKER_DEFAULT_NAMES.get(ev, ev)
        scene.timeline_markers.new(name=name, frame=scene.frame_current)
        scene.ib_cinema_status = f"Added {ev} @ f{scene.frame_current}"
        self.report({"INFO"}, scene.ib_cinema_status)
        return {"FINISHED"}


class IB_OT_CinemaClampSafety(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_clamp_safety"
    bl_label = "Clamp Safety (2.2m / 7.5m)"
    bl_description = "Enforce applyCameraSafetyBounds on IB_Cinema_Cam at current frame"

    def execute(self, context):
        scene = context.scene
        cam_obj = bpy.data.objects.get(CAM_NAME)
        if cam_obj is None:
            self.report({"WARNING"}, "No IB_Cinema_Cam found")
            return {"CANCELLED"}
        sector = int(getattr(scene, "ib_cinema_sector", 1) or 1)
        floor_z = biome_preview_stage.get_biome_floor_z(SECTOR_TO_BIOME.get(sector, "ocean"))
        arwing = bpy.data.objects.get(ARWING_ACTOR_NAME)
        ship_three = blender_compat.blender_to_three(arwing.matrix_world.translation) if arwing else None
        cam_three = blender_compat.blender_to_three(cam_obj.matrix_world.translation)
        sb = {}
        seq_id = getattr(scene, "ib_cinema_active_id", "") or getattr(scene, "ib_cinema_seq_id", "")
        if seq_id:
            with contextlib.suppress(FileNotFoundError, ValueError, OSError):
                doc = export_cinematics.load_cinematic_json(get_repo_root(), seq_id)
                sb = doc.get("safetyBounds") or {}
        clamped_three = apply_camera_safety_bounds_three(
            cam_three,
            ship_three,
            floor_z,
            enforce_floor=bool(sb.get("enforceFloor", True)),
            enforce_ship=bool(sb.get("enforceShip", True)),
            min_floor=float(sb.get("minFloorClearance", MIN_FLOOR_CLEARANCE)),
            min_ship=float(sb.get("minShipClearance", MIN_SHIP_CLEARANCE)),
        )
        cam_obj.location = blender_compat.three_to_blender(clamped_three)
        cam_obj.keyframe_insert(data_path="location", frame=scene.frame_current)
        if context.view_layer:
            context.view_layer.update()
        res = check_camera_safety(scene)
        scene.ib_cinema_status = f"Clamped OK (floor {res['floorClearanceM']:.2f}m / ship {res['shipClearanceM']:.2f}m)"
        self.report({"INFO"}, scene.ib_cinema_status)
        return {"FINISHED"}


class IB_OT_CinemaSyncVseAudio(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_sync_vse_audio"
    bl_label = "Sync VSE Audio"
    bl_description = "Synthesize marker audio WAV and sync it onto VSE channel 1"

    def execute(self, context):
        scene = context.scene
        try:
            root = get_repo_root()
            seq_id = scene.ib_cinema_active_id or scene.ib_cinema_seq_id
            fps = int(getattr(scene.render, "fps", 60) or 60)
            if fps != 60:
                fps = 60
            frame_start = int(scene.frame_start)
            frame_end = int(scene.frame_end)
            if frame_end <= frame_start:
                raise ValueError(f"Invalid timeline frame range: [{frame_start}, {frame_end}]")
            dur = round((frame_end - frame_start) / float(fps), 4)
            markers = export_cinematics._read_markers_from_scene(scene, fps, frame_start, dur)
            doc = {"id": seq_id, "durationSec": dur, "markers": markers}
            wav = sync_vse_audio_track(scene, doc, root)
            scene.ib_cinema_status = f"VSE Audio OK ({os.path.basename(wav)})"
            self.report({"INFO"}, scene.ib_cinema_status)
            return {"FINISHED"}
        except Exception as exc:
            scene.ib_cinema_status = f"Audio Sync Error: {exc}"
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}


class IB_OT_CinemaScrubLive(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_scrub_live"
    bl_label = "Push Live Frame"
    bl_description = "Push current timeline frame & IB_Cinema_Cam pose to WebGL2 immediately"

    def execute(self, context):
        if _send_scrub(context.scene, action="scrub"):
            context.scene.ib_cinema_status = f"Scrub sent @ f{context.scene.frame_current}"
            return {"FINISHED"}
        context.scene.ib_cinema_status = "Bridge offline"
        self.report({"WARNING"}, "Not connected to Studio Bridge")
        return {"CANCELLED"}


class IB_OT_CinemaPushSplineLive(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_push_spline_live"
    bl_label = "Push Spline Live"
    bl_description = "Export current Timeline as SPLINE_KEYFRAMES and patch WebGL2 live"

    def execute(self, context):
        scene = context.scene
        root = get_repo_root()
        seq_id = scene.ib_cinema_active_id or scene.ib_cinema_seq_id
        base_doc = None
        with contextlib.suppress(FileNotFoundError, ValueError):
            base_doc = export_cinematics.load_cinematic_json(root, seq_id)
        try:
            doc = export_cinematics.sample_timeline_to_cinematic_doc(context, seq_id, base_doc=base_doc, force_spline=True)
        except Exception as exc:
            scene.ib_cinema_status = f"Export Error: {exc}"
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        if _send_scrub(scene, action="patch", sequence_doc=doc):
            scene.ib_cinema_status = f"Spline pushed live ({len(doc.get('keyframes') or [])} kf)"
            return {"FINISHED"}
        scene.ib_cinema_status = "Bridge offline"
        self.report({"WARNING"}, "Not connected to Studio Bridge")
        return {"CANCELLED"}


class IB_OT_CinemaSaveJson(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_save_json"
    bl_label = "Save JSON"
    bl_description = "Save current Timeline as schema v1 JSON in assets/studio/cinematics/"

    convert_to_spline: BoolProperty(
        name="Convert to Spline",
        description="Convert SPRING_PROFILE sequence into SPLINE_KEYFRAMES on save",
        default=False,
    )

    def execute(self, context):
        scene = context.scene
        root = get_repo_root()
        seq_id = scene.ib_cinema_active_id or scene.ib_cinema_seq_id
        base_doc = None
        with contextlib.suppress(FileNotFoundError, ValueError):
            base_doc = export_cinematics.load_cinematic_json(root, seq_id)
        try:
            doc = export_cinematics.sample_timeline_to_cinematic_doc(
                context, seq_id, base_doc=base_doc, force_spline=self.convert_to_spline
            )
            out_path = export_cinematics.write_cinematic_json(root, seq_id, doc)
        except Exception as exc:
            scene.ib_cinema_status = f"Save Error: {exc}"
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        scene.ib_cinema_status = f"Saved {os.path.basename(out_path)}"
        self.report({"INFO"}, scene.ib_cinema_status)
        return {"FINISHED"}


class IB_OT_CinemaResetLive(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_reset_live"
    bl_label = "Reset Live"
    bl_description = "Reset WebGL2 cinematics back to default SPRING_PROFILE sequences"

    def execute(self, context):
        if _send_scrub(context.scene, action="reset"):
            context.scene.ib_cinema_status = "Reset sent to WebGL2"
            return {"FINISHED"}
        context.scene.ib_cinema_status = "Bridge offline"
        self.report({"WARNING"}, "Not connected to Studio Bridge")
        return {"CANCELLED"}


class IB_OT_CinemaBuildRigs(bpy.types.Operator):
    bl_idname = "ib_studio.cinema_build_rigs"
    bl_label = "Rebuild Articulated Rigs"
    bl_description = "Rebuild Arwing, Boss Turrets (S1/S2) or Mecha-Boa 30-bone Spine (S3)"

    def execute(self, context):
        scene = context.scene
        sec = int(getattr(scene, "ib_cinema_sector", 1) or 1)
        build_articulated_rigs(scene, sec if sec in (1, 2, 3) else 1, get_repo_root())
        scene.ib_cinema_status = f"Rigs rebuilt (S{sec if sec in (1, 2, 3) else 1})"
        return {"FINISHED"}


class IB_PT_Cinematics(bpy.types.Panel):
    bl_label = "IB Cinematics"
    bl_idname = "IB_PT_Cinematics"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "IB Cinematics"

    def draw(self, context):
        layout = self.layout
        scene = context.scene

        box = layout.box()
        box.label(text=scene.ib_cinema_status, icon="SEQUENCE")
        box.prop(scene, "ib_cinema_seq_id", text="Sequence")
        row = box.row(align=True)
        row.operator("ib_studio.cinema_load_sequence", icon="IMPORT")
        row.operator("ib_studio.cinema_import_all", icon="NLA")

        scrub = layout.box()
        t_sec = scene.frame_current / 60.0
        scrub.label(text=f"Frame {scene.frame_current} / {scene.frame_end} ({t_sec:.2f}s @60fps)", icon="TIME")
        scrub.prop(scene, "ib_cinema_live_scrub", text="Live Scrub (<20ms)")
        row = scrub.row(align=True)
        row.operator("ib_studio.cinema_scrub_live", icon="PLAY")
        row.operator("ib_studio.cinema_push_spline_live", icon="EXPORT")
        scrub.operator("ib_studio.cinema_reset_live", icon="LOOP_BACK")

        saf = layout.box()
        saf.label(text=scene.ib_cinema_safety_status, icon="CHECKMARK" if "SAFE" in scene.ib_cinema_safety_status else "ERROR")
        row = saf.row(align=True)
        row.prop(scene, "ib_cinema_show_safety", text="Gizmos")
        row.operator("ib_studio.cinema_clamp_safety", icon="MOD_SOLIDIFY")

        mk = layout.box()
        mk.label(text=f"Markers ({len(scene.timeline_markers)})", icon="MARKER_HLT")
        mk.prop(scene, "ib_cinema_marker_event", text="Event")
        mk.operator("ib_studio.cinema_add_marker", icon="ADD")

        tools = layout.box()
        tools.label(text="Rigs, Audio & Export", icon="ARMATURE_DATA")
        row = tools.row(align=True)
        row.operator("ib_studio.cinema_build_rigs", icon="POSE_HLT")
        row.operator("ib_studio.cinema_sync_vse_audio", icon="SOUND")
        tools.operator("ib_studio.cinema_save_json", icon="FILE_TICK")


CLASSES = (
    IB_OT_CinemaLoadSequence,
    IB_OT_CinemaImportAll,
    IB_OT_CinemaAddMarker,
    IB_OT_CinemaClampSafety,
    IB_OT_CinemaSyncVseAudio,
    IB_OT_CinemaScrubLive,
    IB_OT_CinemaPushSplineLive,
    IB_OT_CinemaSaveJson,
    IB_OT_CinemaResetLive,
    IB_OT_CinemaBuildRigs,
    IB_PT_Cinematics,
)


def register_props():
    bpy.types.Scene.ib_cinema_seq_id = EnumProperty(
        name="Sequence",
        items=SEQUENCE_ENUM_ITEMS,
        default="s1_boss_reveal",
    )
    bpy.types.Scene.ib_cinema_active_id = StringProperty(default="s1_boss_reveal", name="Active Sequence ID")
    bpy.types.Scene.ib_cinema_sector = bpy.props.IntProperty(default=1, min=0, max=3, name="Sector")
    bpy.types.Scene.ib_cinema_fsm_state = StringProperty(default="BOSS_REVEAL", name="FSM State")
    bpy.types.Scene.ib_cinema_coord_space = StringProperty(default="WORLD", name="Coord Space")
    bpy.types.Scene.ib_cinema_mode = StringProperty(default="SPRING_PROFILE", name="Mode")
    bpy.types.Scene.ib_cinema_status = StringProperty(default="Cinematics ready", name="Status")
    bpy.types.Scene.ib_cinema_safety_status = StringProperty(default="SAFE", name="Safety Status")
    bpy.types.Scene.ib_cinema_live_scrub = BoolProperty(default=False, name="Live Scrub")
    bpy.types.Scene.ib_cinema_show_safety = BoolProperty(
        default=False, name="Show Safety Gizmos", update=_update_show_safety
    )
    bpy.types.Scene.ib_cinema_marker_event = EnumProperty(
        name="Marker Event",
        items=MARKER_ENUM_ITEMS,
        default="COMMS_PUSH",
    )
    if _on_frame_change not in bpy.app.handlers.frame_change_post:
        bpy.app.handlers.frame_change_post.append(_on_frame_change)


def unregister_props():
    global _last_scrub_ts, _suppress_scrub
    _last_scrub_ts = 0.0
    _suppress_scrub = False
    _last_safety_state.clear()
    if _on_frame_change in bpy.app.handlers.frame_change_post:
        bpy.app.handlers.frame_change_post.remove(_on_frame_change)
    for attr in (
        "ib_cinema_marker_event",
        "ib_cinema_show_safety",
        "ib_cinema_live_scrub",
        "ib_cinema_safety_status",
        "ib_cinema_status",
        "ib_cinema_mode",
        "ib_cinema_coord_space",
        "ib_cinema_fsm_state",
        "ib_cinema_sector",
        "ib_cinema_active_id",
        "ib_cinema_seq_id",
    ):
        if hasattr(bpy.types.Scene, attr):
            delattr(bpy.types.Scene, attr)
