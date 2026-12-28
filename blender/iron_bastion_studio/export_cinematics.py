"""JSON-First Cinematics exporter & validator for Iron Bastion Studio Phase 4 (#230).

Handles strict path confinement, structured Blender timeline marker round-tripping,
ADR-0018 dwell-time enforcement, and sampling `IB_Cinema_Cam` / actors into schema v1 JSON.
"""

import json
import math
import os
import re
import tempfile

from . import blender_compat

CINEMATIC_SCHEMA_VERSION = 1
CINEMATICS_REL_DIR = os.path.join("assets", "studio", "cinematics")
SEQ_ID_RE = re.compile(r"^[a-z0-9_]{2,64}$")
BGM_RE = re.compile(r"^[a-z0-9_.-]{1,64}$", re.IGNORECASE)
HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
SECTOR_TO_BIOME = {0: "ocean", 1: "ocean", 2: "canyon", 3: "amazon"}

VALID_MODES = frozenset(("SPRING_PROFILE", "SPLINE_KEYFRAMES"))
VALID_COORD_SPACES = frozenset(("WORLD", "RELATIVE_SHIP", "RELATIVE_BOSS"))
VALID_INTERP_MODES = frozenset(("LINEAR", "SMOOTHERSTEP", "CATMULL_ROM"))
VALID_MARKER_EVENTS = frozenset(
    (
        "COMMS_PUSH",
        "SECTOR_BANNER",
        "TRANSITION_VEIL",
        "EXPOSURE_PULSE",
        "DESATURATE",
        "FOG_NEAR",
        "AUDIO_STINGER",
        "AUDIO_CROSSFADE_BGM",
        "AUDIO_FANFARE",
        "AUDIO_WATER_SPLASH",
        "TIME_SCALE",
    )
)

# Mirrors src/core/transitionContract.js MIN_TRANSITION_DWELL_SEC (ADR-0018).
MIN_TRANSITION_DWELL_SEC = {
    "STAGE_INTRO": 0.5,
    "BOSS_APPROACH": 2.9,
    "BOSS_REVEAL": 2.2,
    "BOSS_DEFEATED": 2.7,
    "STAGE_WARP": 1.7,
    "DYING_DIVE": 0.01,
    "DYING_DETONATE": 0.55,
}

MIN_FLOOR_CLEARANCE = 2.2
MIN_SHIP_CLEARANCE = 7.5
MAX_KEYFRAMES = 256
MAX_MARKERS = 128
MAX_ACTOR_KEYS = 256


def _is_finite(val):
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val))


def _clamp(val, lo, hi):
    return max(lo, min(hi, float(val)))


def _round_vec(vec, digits=4):
    return [round(float(c), digits) for c in vec]


def _parse_float(raw, default=0.0):
    try:
        val = float(raw)
        return val if math.isfinite(val) else default
    except (TypeError, ValueError):
        return default


def _clean_field(raw):
    return str(raw).replace("|", "/").replace("\r", " ").replace("\n", " ").strip()


def _clean_hex_color(raw, default="#ffffff"):
    s = _clean_field(raw)
    return s if HEX_COLOR_RE.match(s) else default


def resolve_confined_cinematics_dir(repo_root):
    """Returns realpath of `assets/studio/cinematics`, rejecting symlinks along the path."""
    if not repo_root or not isinstance(repo_root, str):
        raise ValueError("Invalid repo_root")
    root_real = os.path.realpath(repo_root)
    cur = root_real
    for part in ("assets", "studio", "cinematics"):
        nxt = os.path.join(cur, part)
        if os.path.islink(nxt):
            raise ValueError(f"Symlink rejected in cinematics path: {part}")
        cur = nxt
    cin_real = os.path.realpath(cur)
    if not cin_real.startswith(root_real + os.sep):
        raise ValueError("Cinematics directory escapes repo root")
    return cin_real


def resolve_confined_cinematic_json(repo_root, seq_id):
    """Validates `seq_id` and returns confined realpath to `assets/studio/cinematics/<seq_id>.json`."""
    if not isinstance(seq_id, str) or not SEQ_ID_RE.match(seq_id):
        raise ValueError(f"Invalid cinematic sequence id: {seq_id!r}")
    cin_dir = resolve_confined_cinematics_dir(repo_root)
    candidate = os.path.join(cin_dir, f"{seq_id}.json")
    if os.path.islink(candidate):
        raise ValueError(f"Symlink rejected for cinematic JSON: {seq_id}")
    real_target = os.path.realpath(candidate)
    if not real_target.startswith(cin_dir + os.sep):
        raise ValueError(f"Path traversal rejected for cinematic JSON: {seq_id!r}")
    return real_target


def resolve_confined_audio_wav(repo_root, seq_id):
    """Returns confined path `.cache/studio/audio/<seq_id>_markers.wav` (never `/tmp`, no symlinks)."""
    if not isinstance(seq_id, str) or not SEQ_ID_RE.match(seq_id):
        raise ValueError(f"Invalid cinematic sequence id: {seq_id!r}")
    root_real = os.path.realpath(repo_root)
    cur = root_real
    for part in (".cache", "studio", "audio"):
        nxt = os.path.join(cur, part)
        if os.path.islink(nxt):
            raise ValueError(f"Symlink rejected in audio cache path: {part}")
        cur = nxt
    os.makedirs(cur, exist_ok=True)
    audio_dir = os.path.realpath(cur)
    if not audio_dir.startswith(root_real + os.sep):
        raise ValueError("Audio cache directory escapes repo root")
    target = os.path.join(audio_dir, f"{seq_id}_markers.wav")
    if os.path.islink(target):
        raise ValueError(f"Symlink rejected for audio cache file: {seq_id}")
    target_real = os.path.realpath(target)
    if not target_real.startswith(audio_dir + os.sep):
        raise ValueError("Audio WAV path escapes cache directory")
    return target_real


def parse_marker_name(name):
    """Parses structured Blender timeline marker name into `{ event, payload }` or `None`."""
    if not isinstance(name, str) or not name.strip():
        return None
    parts = [p.strip() for p in name.split("|")]
    ev = parts[0].upper()
    if ev not in VALID_MARKER_EVENTS:
        return None
    args = parts[1:]
    payload = {}
    if ev == "COMMS_PUSH":
        payload = {
            "speaker": _clean_field(args[0])[:80] if len(args) >= 1 else "PEPPY // VETERAN",
            "text": _clean_field(args[1])[:240] if len(args) >= 2 else "",
            "color": _clean_hex_color(args[2], "#ffbe4d") if len(args) >= 3 and args[2] else "#ffbe4d",
            "freq": _parse_float(args[3], 320.0) if len(args) >= 4 else 320.0,
            "duration": _parse_float(args[4], 3.0) if len(args) >= 5 else 3.0,
        }
    elif ev == "SECTOR_BANNER":
        payload = {
            "eyebrow": _clean_field(args[0])[:80] if len(args) >= 1 else "SECTOR CLEARED",
            "title": _clean_field(args[1])[:80] if len(args) >= 2 else "SECTOR 02",
        }
        if len(args) >= 3 and args[2].lower() in ("0", "false", "hide"):
            payload["visible"] = False
    elif ev == "TRANSITION_VEIL":
        payload = {
            "color": _clean_hex_color(args[0], "#ffffff") if len(args) >= 1 and args[0] else "#ffffff",
            "opacity": _clamp(_parse_float(args[1], 1.0) if len(args) >= 2 else 1.0, 0.0, 1.0),
        }
    elif ev in ("EXPOSURE_PULSE", "DESATURATE", "FOG_NEAR", "TIME_SCALE"):
        payload = {"value": _parse_float(args[0], 0.0) if args else 0.0}
    elif ev == "AUDIO_STINGER":
        st_name = args[0] if args else "approach"
        payload = {"name": st_name if BGM_RE.match(st_name) else "approach"}
    elif ev == "AUDIO_CROSSFADE_BGM":
        tr_name = args[0] if args else "boss1.mid"
        payload = {
            "track": tr_name if BGM_RE.match(tr_name) else "boss1.mid",
            "fadeSec": _clamp(_parse_float(args[1], 0.8) if len(args) >= 2 else 0.8, 0.0, 10.0),
        }
    elif ev == "AUDIO_FANFARE":
        payload = {"kind": int(_parse_float(args[0], 0.0)) if args else 0}
    elif ev == "AUDIO_WATER_SPLASH":
        payload = {
            "pan": _clamp(_parse_float(args[0], 0.0) if len(args) >= 1 else 0.0, -1.0, 1.0),
            "variant": int(_parse_float(args[1], 6.0)) if len(args) >= 2 else 6,
            "intensity": _clamp(_parse_float(args[2], 1.5) if len(args) >= 3 else 1.5, 0.0, 5.0),
        }
    return {"event": ev, "payload": payload}


def format_marker_name(marker_dict):
    """Formats `{ event, payload }` into a compact structured Blender timeline marker name."""
    ev = _clean_field((marker_dict or {}).get("event", "")).upper()
    p = (marker_dict or {}).get("payload") or {}
    if ev == "COMMS_PUSH":
        speaker = _clean_field(p.get("speaker", "PEPPY // VETERAN"))
        text = _clean_field(p.get("text", ""))
        color = _clean_hex_color(p.get("color", "#ffbe4d"), "#ffbe4d")
        freq = round(_parse_float(p.get("freq", 320.0), 320.0), 3)
        duration = round(_parse_float(p.get("duration", 3.0), 3.0), 3)
        return f"COMMS_PUSH|{speaker}|{text}|{color}|{freq}|{duration}"
    if ev == "SECTOR_BANNER":
        eyebrow = _clean_field(p.get("eyebrow", "SECTOR CLEARED"))
        title = _clean_field(p.get("title", "SECTOR 02"))
        suffix = "|false" if p.get("visible") is False else ""
        return f"SECTOR_BANNER|{eyebrow}|{title}{suffix}"
    if ev == "TRANSITION_VEIL":
        color = _clean_hex_color(p.get("color", "#ffffff"), "#ffffff")
        opacity = round(_parse_float(p.get("opacity", 1.0), 1.0), 3)
        return f"TRANSITION_VEIL|{color}|{opacity}"
    if ev in ("EXPOSURE_PULSE", "DESATURATE", "FOG_NEAR", "TIME_SCALE"):
        return f"{ev}|{round(_parse_float(p.get('value', 0.0), 0.0), 3)}"
    if ev == "AUDIO_STINGER":
        name = _clean_field(p.get("name", "approach"))
        return f"AUDIO_STINGER|{name if BGM_RE.match(name) else 'approach'}"
    if ev == "AUDIO_CROSSFADE_BGM":
        fade = round(_parse_float(p.get("fadeSec", 0.8), 0.8), 3)
        track = _clean_field(p.get("track", "boss1.mid"))
        return f"AUDIO_CROSSFADE_BGM|{track if BGM_RE.match(track) else 'boss1.mid'}|{fade}"
    if ev == "AUDIO_FANFARE":
        return f"AUDIO_FANFARE|{int(_parse_float(p.get('kind', 0), 0))}"
    if ev == "AUDIO_WATER_SPLASH":
        pan = round(_parse_float(p.get("pan", 0.0), 0.0), 3)
        var = int(_parse_float(p.get("variant", 6), 6))
        inten = round(_parse_float(p.get("intensity", 1.5), 1.5), 3)
        return f"AUDIO_WATER_SPLASH|{pan}|{var}|{inten}"
    return ev


def _validate_dwell(fsm_state, duration_sec):
    min_dwell = MIN_TRANSITION_DWELL_SEC.get(fsm_state)
    if min_dwell is not None and duration_sec < min_dwell:
        raise ValueError(
            f"ADR-0018 violation: {fsm_state} duration {duration_sec:.3f}s < min dwell {min_dwell:.3f}s"
        )


def _sample_frames(frame_start, frame_end, max_samples):
    span = max(1, frame_end - frame_start)
    if span + 1 <= max_samples:
        return list(range(frame_start, frame_end + 1))
    step = span / float(max_samples - 1)
    frames = sorted({frame_start + round(i * step) for i in range(max_samples)})
    if frames[-1] != frame_end:
        frames[-1] = frame_end
    return frames


def _blender_rot_to_three(rot_euler):
    """Approximate Euler Z-up -> Y-up mapping for lightweight actor tracks."""
    return _round_vec((float(rot_euler[0]), float(rot_euler[2]), -float(rot_euler[1])), 4)


def _read_markers_from_scene(scene, fps, frame_start, duration_sec):
    markers = []
    for mk in sorted(scene.timeline_markers, key=lambda m: (m.frame, m.name)):
        parsed = parse_marker_name(mk.name)
        if parsed is None:
            continue
        t = _clamp((float(mk.frame) - float(frame_start)) / float(fps), 0.0, duration_sec)
        markers.append({"t": round(t, 4), "event": parsed["event"], "payload": parsed["payload"]})
        if len(markers) >= MAX_MARKERS:
            break
    return markers


def _sample_actor_tracks(scene, context, frames, frame_start, fps, floor_z=0.0):
    import bpy

    actor_objs = {
        "arwing": bpy.data.objects.get("IB_Actor_Arwing"),
        "boss": bpy.data.objects.get("IB_Actor_Boss"),
    }
    tracks = {k: [] for k, obj in actor_objs.items() if obj is not None}
    if not tracks:
        return {}
    # Sub-sample actors cleanly to keep JSON compact (<= 48 keys per actor).
    actor_frames = _sample_frames(frames[0], frames[-1], min(48, MAX_ACTOR_KEYS))
    for f in actor_frames:
        scene.frame_set(f)
        if context.view_layer:
            context.view_layer.update()
        t = round(max(0.0, (float(f) - float(frame_start)) / float(fps)), 4)
        for key, obj in actor_objs.items():
            if obj is None:
                continue
            pos = blender_compat.blender_to_three(obj.matrix_world.translation)
            pos = (pos[0], pos[1] - float(floor_z), pos[2])
            rot = _blender_rot_to_three(obj.rotation_euler)
            tracks[key].append({"t": t, "pos": _round_vec(pos, 3), "rot": rot})
    return tracks


def _build_sample_frames(frame_start, frame_end, fps, duration_sec, base, mode):
    """Builds sampled frame list combining uniform coverage with base spline keyframe timestamps."""
    target_max = min(MAX_KEYFRAMES, 96)
    frames = set(_sample_frames(frame_start, frame_end, target_max))
    base_kfs = base.get("keyframes") if mode == "SPLINE_KEYFRAMES" else None
    base_dur = _parse_float(base.get("durationSec"), duration_sec)
    dur_close = base_dur > 0.0 and 0.5 <= (duration_sec / base_dur) <= 2.0
    if isinstance(base_kfs, list) and dur_close:
        for kf in base_kfs:
            if isinstance(kf, dict) and _is_finite(kf.get("t")):
                f = round(frame_start + _clamp(kf["t"], 0.0, duration_sec) * float(fps))
                frames.add(max(frame_start, min(frame_end, f)))
    sorted_frames = sorted(frames)
    if len(sorted_frames) > MAX_KEYFRAMES:
        step = (len(sorted_frames) - 1) / float(MAX_KEYFRAMES - 1)
        sorted_frames = sorted({sorted_frames[round(i * step)] for i in range(MAX_KEYFRAMES)})
        sorted_frames[0] = frame_start
        sorted_frames[-1] = frame_end
    return sorted_frames


def _apply_coord_space(cam_pos, look_pos, coord_space, floor_z):
    """Transforms Three.js world camera/look positions into the requested `coord_space`."""
    import bpy

    if coord_space == "RELATIVE_BOSS":
        boss_obj = bpy.data.objects.get("IB_Actor_Boss")
        bz = (
            blender_compat.blender_to_three(boss_obj.matrix_world.translation)[2]
            if boss_obj is not None
            else 0.0
        )
        return (cam_pos[0], cam_pos[1] - floor_z, cam_pos[2] - bz), (
            look_pos[0],
            look_pos[1] - floor_z,
            look_pos[2] - bz,
        )
    if coord_space == "RELATIVE_SHIP":
        ship_obj = bpy.data.objects.get("IB_Actor_Arwing")
        if ship_obj is not None:
            spos = blender_compat.blender_to_three(ship_obj.matrix_world.translation)
            return (cam_pos[0] - spos[0], cam_pos[1] - spos[1], cam_pos[2] - spos[2]), (
                look_pos[0] - spos[0],
                look_pos[1] - spos[1],
                look_pos[2] - spos[2],
            )
    return cam_pos, look_pos


def _resolve_doc_metadata(scene, base, duration_sec, force_spline):
    """Resolves validated `fsm_state`, `sector`, `coord_space`, and `mode` from `base` and `scene`."""
    fsm_state = str(base.get("fsmState") or getattr(scene, "ib_cinema_fsm_state", "BOSS_REVEAL"))
    _validate_dwell(fsm_state, duration_sec)
    sector = int(base.get("sector", getattr(scene, "ib_cinema_sector", 1)))
    if not (0 <= sector <= 3):
        sector = 1
    coord_space = str(base.get("coordSpace") or getattr(scene, "ib_cinema_coord_space", "WORLD"))
    if coord_space not in VALID_COORD_SPACES:
        coord_space = "WORLD"
    mode = "SPLINE_KEYFRAMES" if force_spline else str(base.get("mode", "SPLINE_KEYFRAMES"))
    if mode not in VALID_MODES:
        mode = "SPLINE_KEYFRAMES"
    return fsm_state, sector, coord_space, mode


def sample_timeline_to_cinematic_doc(context, seq_id, base_doc=None, force_spline=True):
    """Samples `IB_Cinema_Cam` / `IB_Cinema_Target` / actors / markers into a schema v1 dict."""
    import bpy

    if not isinstance(seq_id, str) or not SEQ_ID_RE.match(seq_id):
        raise ValueError(f"Invalid cinematic sequence id: {seq_id!r}")
    scene = context.scene
    fps = 60
    frame_start = int(scene.frame_start)
    frame_end = int(scene.frame_end)
    if frame_end <= frame_start:
        raise ValueError(f"Invalid timeline frame range: [{frame_start}, {frame_end}]")
    duration_sec = round((frame_end - frame_start) / float(fps), 4)

    base = base_doc if isinstance(base_doc, dict) else {}
    fsm_state, sector, coord_space, mode = _resolve_doc_metadata(scene, base, duration_sec, force_spline)

    cam_obj = bpy.data.objects.get("IB_Cinema_Cam") or scene.camera
    tgt_obj = bpy.data.objects.get("IB_Cinema_Target")
    if cam_obj is None or cam_obj.type != "CAMERA":
        raise ValueError("Missing IB_Cinema_Cam camera object")

    from . import biome_preview_stage

    floor_z = biome_preview_stage.get_biome_floor_z(SECTOR_TO_BIOME.get(sector, "ocean"))
    saved_frame = scene.frame_current
    frames = _build_sample_frames(frame_start, frame_end, fps, duration_sec, base, mode)
    keyframes = []
    markers = _read_markers_from_scene(scene, fps, frame_start, duration_sec)
    try:
        for f in frames:
            scene.frame_set(f)
            if context.view_layer:
                context.view_layer.update()
            t = round(_clamp((float(f) - float(frame_start)) / float(fps), 0.0, duration_sec), 4)
            cam_pos = blender_compat.blender_to_three(cam_obj.matrix_world.translation)
            if tgt_obj is not None:
                look_pos = blender_compat.blender_to_three(tgt_obj.matrix_world.translation)
            else:
                pose = blender_compat.get_active_camera_pose(context)
                look_pos = tuple(pose["target"])
            cam_pos, look_pos = _apply_coord_space(cam_pos, look_pos, coord_space, floor_z)
            focal_mm = round(_clamp(float(cam_obj.data.lens), 14.0, 48.0), 3)
            raw_roll = cam_obj.get("ib_cinema_roll_rad", 0.0)
            roll_rad = round(_clamp(float(raw_roll) if _is_finite(raw_roll) else 0.0, -0.8, 0.8), 4)
            interp = "CATMULL_ROM" if f != frame_end else "SMOOTHERSTEP"
            keyframes.append(
                {
                    "t": t,
                    "pos": _round_vec(cam_pos, 3),
                    "look": _round_vec(look_pos, 3),
                    "focalMm": focal_mm,
                    "rollRad": roll_rad,
                    "interp": interp,
                }
            )
        actors = _sample_actor_tracks(scene, context, frames, frame_start, fps, floor_z=floor_z)
    finally:
        scene.frame_set(saved_frame)
        if context.view_layer:
            context.view_layer.update()

    safety_raw = base.get("safetyBounds") or {}
    safety = {
        "minFloorClearance": max(MIN_FLOOR_CLEARANCE, _parse_float(safety_raw.get("minFloorClearance"), 2.2)),
        "minShipClearance": max(MIN_SHIP_CLEARANCE, _parse_float(safety_raw.get("minShipClearance"), 7.5)),
        "enforceFloor": bool(safety_raw.get("enforceFloor", True)),
        "enforceShip": bool(safety_raw.get("enforceShip", True)),
    }

    doc = {
        "schemaVersion": CINEMATIC_SCHEMA_VERSION,
        "id": seq_id,
        "sector": sector,
        "fsmState": fsm_state,
        "durationSec": duration_sec,
        "fps": 60,
        "mode": mode,
        "coordSpace": coord_space,
        "safetyBounds": safety,
    }
    if mode == "SPLINE_KEYFRAMES":
        doc["keyframes"] = keyframes
    else:
        doc["springProfile"] = dict(base.get("springProfile") or {})
    doc["markers"] = markers
    if actors:
        doc["actors"] = actors
    elif isinstance(base.get("actors"), dict):
        doc["actors"] = base["actors"]
    if isinstance(base.get("audio"), dict):
        doc["audio"] = base["audio"]
    return doc


def _atomic_write_json(target_path, data):
    dir_name = os.path.dirname(target_path)
    os.makedirs(dir_name, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".ib_cine_", suffix=".tmp", dir=dir_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
            fh.write("\n")
        os.replace(tmp_path, target_path)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def load_cinematic_index(repo_root):
    """Loads `assets/studio/cinematics/index.json` via confined path check."""
    cin_dir = resolve_confined_cinematics_dir(repo_root)
    idx_path = os.path.join(cin_dir, "index.json")
    if os.path.islink(idx_path):
        raise ValueError("Symlink rejected for cinematics index.json")
    real_idx = os.path.realpath(idx_path)
    if not real_idx.startswith(cin_dir + os.sep):
        raise ValueError("Index path escapes cinematics dir")
    with open(real_idx, encoding="utf-8") as fh:
        return json.load(fh)


def load_cinematic_json(repo_root, seq_id):
    """Loads `assets/studio/cinematics/<seq_id>.json` via confined path check."""
    target = resolve_confined_cinematic_json(repo_root, seq_id)
    if not os.path.isfile(target):
        raise FileNotFoundError(f"Cinematic JSON not found: {seq_id}")
    with open(target, encoding="utf-8") as fh:
        return json.load(fh)


def write_cinematic_json(repo_root, seq_id, doc):
    """Atomically writes confined cinematic JSON and registers it in `index.json` if new."""
    fsm_state = str(doc.get("fsmState", ""))
    duration_sec = _parse_float(doc.get("durationSec"), 0.0)
    _validate_dwell(fsm_state, duration_sec)
    target = resolve_confined_cinematic_json(repo_root, seq_id)
    _atomic_write_json(target, doc)

    cin_dir = resolve_confined_cinematics_dir(repo_root)
    idx_path = os.path.join(cin_dir, "index.json")
    if os.path.isfile(idx_path) and not os.path.islink(idx_path):
        idx_doc = load_cinematic_index(repo_root)
        seqs = list(idx_doc.get("sequences") or [])
        existing = next((s for s in seqs if s.get("id") == seq_id), None)
        new_sector = int(doc.get("sector", 0))
        new_mode = str(doc.get("mode", "SPLINE_KEYFRAMES"))
        if existing is None:
            seqs.append(
                {
                    "id": seq_id,
                    "file": f"{seq_id}.json",
                    "sector": new_sector,
                    "fsmState": fsm_state,
                    "mode": new_mode,
                    "isDefault": False,
                }
            )
            idx_doc["sequences"] = seqs
            _atomic_write_json(idx_path, idx_doc)
        else:
            updated = False
            for key, val in (("sector", new_sector), ("fsmState", fsm_state), ("mode", new_mode)):
                if existing.get(key) != val:
                    existing[key] = val
                    updated = True
            if updated:
                idx_doc["sequences"] = seqs
                _atomic_write_json(idx_path, idx_doc)
    return target
