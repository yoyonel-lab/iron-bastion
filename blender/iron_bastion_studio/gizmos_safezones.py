"""Camera-parented UI safe-zones, widget wireframe guides, and HUD snapshot backdrop for Blender 5.3.0."""

import contextlib
import json
import math
import os

import bpy
from mathutils import Vector

from . import blender_compat

SAFEZONE_COLLECTION_NAME = "IB_UI_SafeZones"
HUD_BACKDROP_IMAGE_NAME = "IB_HUD_Snapshot"
UI_CAMERA_NAME = "IB_UI_Camera"
UI_BOSS_OBJ_NAME = "IB_UI_Stage_Boss"
ALLOWED_UI_FILES = ("hud_layout.json", "theme.json", "screens.json")
ASPECT_PRESETS = {
    "16:9": (1920, 1080, "desktop_16_9"),
    "20:9": (2400, 1080, "mobile_20_9"),
}
BOSS_STAGE_SPECS = {
    "ocean": ("assets-src/blender/bosses/iron_bastion.blend", "IB_iron_bastion"),
    "canyon": ("assets-src/blender/bosses/canyon_goliath.blend", "IB_canyon_goliath"),
    "amazon": ("assets-src/blender/bosses/mecha_boa.blend", "IB_mecha_boa"),
}
SAFEZONE_DIST = 1.2

_FALLBACK_HUD_LAYOUT = {
    "schemaVersion": 1,
    "safeMargins": {"actionSafe": 0.9, "titleSafe": 0.8},
    "desktop_16_9": {
        "vitals": {"x": 0.02, "y": 0.03, "w": 0.22, "h": 0.14, "label": "VITALS / SHIELD", "color": "#38d6ff", "visible": True},
        "score": {"x": 0.78, "y": 0.03, "w": 0.2, "h": 0.11, "label": "SCORE / COMBO", "color": "#8debff", "visible": True},
        "bossBar": {"x": 0.27, "y": 0.03, "w": 0.46, "h": 0.1, "label": "BOSS BAR", "color": "#ff7a3d", "visible": True},
        "comms": {"x": 0.02, "y": 0.78, "w": 0.34, "h": 0.18, "label": "COMMS", "color": "#3be8a8", "visible": True},
        "hints": {"x": 0.38, "y": 0.91, "w": 0.24, "h": 0.06, "label": "HINTS", "color": "#b9c9db", "visible": True},
        "reticle": {"x": 0.45, "y": 0.42, "w": 0.1, "h": 0.16, "label": "RETICLE", "color": "#38d6ff", "visible": True},
        "airframe": {"x": 0.8, "y": 0.76, "w": 0.18, "h": 0.2, "label": "AIRFRAME", "color": "#ffb020", "visible": True},
        "banners": {"x": 0.28, "y": 0.16, "w": 0.44, "h": 0.1, "label": "BANNERS", "color": "#ff4d5e", "visible": True},
    },
    "mobile_20_9": {
        "vitals": {"x": 0.03, "y": 0.04, "w": 0.28, "h": 0.18, "label": "VITALS / SHIELD", "color": "#38d6ff", "visible": True},
        "score": {"x": 0.72, "y": 0.04, "w": 0.25, "h": 0.14, "label": "SCORE / COMBO", "color": "#8debff", "visible": True},
        "bossBar": {"x": 0.32, "y": 0.04, "w": 0.38, "h": 0.12, "label": "BOSS BAR", "color": "#ff7a3d", "visible": True},
        "comms": {"x": 0.25, "y": 0.74, "w": 0.5, "h": 0.2, "label": "COMMS", "color": "#3be8a8", "visible": True},
        "hints": {"x": 0.35, "y": 0.92, "w": 0.3, "h": 0.06, "label": "HINTS", "color": "#b9c9db", "visible": False},
        "reticle": {"x": 0.44, "y": 0.4, "w": 0.12, "h": 0.2, "label": "RETICLE", "color": "#38d6ff", "visible": True},
        "airframe": {"x": 0.78, "y": 0.22, "w": 0.19, "h": 0.22, "label": "AIRFRAME", "color": "#ffb020", "visible": True},
        "banners": {"x": 0.26, "y": 0.18, "w": 0.48, "h": 0.12, "label": "BANNERS", "color": "#ff4d5e", "visible": True},
        "touchLeft": {"x": 0.02, "y": 0.55, "w": 0.22, "h": 0.42, "label": "TOUCH STICK", "color": "#3be8a8", "visible": True},
        "touchRight": {"x": 0.76, "y": 0.52, "w": 0.22, "h": 0.45, "label": "TOUCH ACTIONS", "color": "#ffb020", "visible": True},
    },
}


def resolve_confined_ui_json(repo_root, filename):
    """Resolve `assets/studio/ui/<filename>` with strict allowlist, realpath confinement, and symlink rejection."""
    if not isinstance(filename, str) or filename not in ALLOWED_UI_FILES:
        raise ValueError(f"Disallowed UI JSON filename: {filename!r}")
    if not repo_root or not os.path.isdir(repo_root):
        raise ValueError("Invalid repository root path")
    raw_ui_dir = os.path.join(repo_root, "assets", "studio", "ui")
    if os.path.islink(raw_ui_dir):
        raise ValueError("Refusing symlink UI directory")
    repo_real = os.path.realpath(repo_root)
    ui_dir = os.path.realpath(raw_ui_dir)
    if ui_dir != os.path.join(repo_real, "assets", "studio", "ui"):
        raise ValueError("UI directory escaped repository root")
    target_path = os.path.join(ui_dir, filename)
    if os.path.islink(target_path):
        raise ValueError(f"Refusing symlink target: {filename}")
    target_real = os.path.realpath(target_path)
    if not target_real.startswith(ui_dir + os.sep):
        raise ValueError(f"Path escaped assets/studio/ui confinement: {filename}")
    return target_real


def resolve_confined_live_png(repo_root, filename="hud_snapshot.png"):
    """Resolve a PNG strictly inside `<repo_root>/.cache/studio/live/` rejecting symlinks and traversal."""
    if not isinstance(filename, str) or not filename.strip() or "\x00" in filename:
        raise ValueError(f"Invalid live PNG filename: {filename!r}")
    if not filename.lower().endswith(".png"):
        raise ValueError(f"Live backdrop must be a .png file: {filename!r}")
    if not repo_root or not os.path.isdir(repo_root):
        raise ValueError("Invalid repository root path")
    raw_live_dir = os.path.join(repo_root, ".cache", "studio", "live")
    if os.path.islink(raw_live_dir):
        raise ValueError("Refusing symlink live cache directory")
    repo_real = os.path.realpath(repo_root)
    live_dir = os.path.realpath(raw_live_dir)
    if live_dir != os.path.join(repo_real, ".cache", "studio", "live"):
        raise ValueError("Live cache directory escaped repository root")
    candidate = filename if os.path.isabs(filename) else os.path.join(live_dir, filename)
    if os.path.islink(candidate):
        raise ValueError(f"Refusing symlink target: {filename!r}")
    target_real = os.path.realpath(candidate)
    if not target_real.startswith(live_dir + os.sep):
        raise ValueError(f"Path escaped .cache/studio/live confinement: {filename!r}")
    return target_real


def load_hud_layout(repo_root):
    """Load `assets/studio/ui/hud_layout.json` via confined lookup with canonical fallback dict."""
    if repo_root and os.path.isdir(repo_root):
        try:
            path = resolve_confined_ui_json(repo_root, "hud_layout.json")
            if os.path.isfile(path):
                with open(path, encoding="utf-8") as fh:
                    data = json.load(fh)
                if isinstance(data, dict):
                    return data
        except (OSError, ValueError) as exc:
            print(f"[IronBastionStudio] Warning: fallback HUD layout used ({exc})")
    return _FALLBACK_HUD_LAYOUT


def ensure_active_camera(scene, floor_z=0.0, boss_mode=False, force_iso=False):
    """Return active scene camera or configure `IB_UI_Camera` matching exact `CHASE_CAMERA_SPEC`."""
    if scene is None:
        raise ValueError("No active scene")
    if not force_iso and scene.camera is not None and scene.camera.type == "CAMERA":
        return scene.camera
    cam = bpy.data.objects.get(UI_CAMERA_NAME)
    if cam is None or cam.type != "CAMERA":
        cam_data = bpy.data.cameras.new(UI_CAMERA_NAME)
        cam = bpy.data.objects.new(UI_CAMERA_NAME, cam_data)
    cam.data.lens_unit = "MILLIMETERS"
    cam.data.sensor_fit = "VERTICAL"
    cam.data.sensor_width = 36.0
    cam.data.sensor_height = 24.0
    cam.data.lens = 20.0
    cam.data.clip_start = 0.3
    cam.data.clip_end = 620.0
    cam.data.passepartout_alpha = 0.92
    pos_three = (0.0, float(floor_z) + 8.8, 13.5)
    look_z = -58.0 if boss_mode else -52.0
    tgt_three = (0.0, float(floor_z) + 7.4, look_z)
    loc = Vector(blender_compat.three_to_blender(pos_three))
    tgt = Vector(blender_compat.three_to_blender(tgt_three))
    cam.location = loc
    cam.rotation_mode = "QUATERNION"
    cam.rotation_quaternion = (tgt - loc).to_track_quat("-Z", "Y")
    if cam.name not in scene.collection.objects:
        scene.collection.objects.link(cam)
    scene.camera = cam
    return cam


def _sync_ui_boss_instance(scene, repo_root, biome_key, preview_state):
    from . import biome_preview_stage

    existing = bpy.data.objects.get(UI_BOSS_OBJ_NAME)
    if existing is not None:
        bpy.data.objects.remove(existing, do_unlink=True)
    if preview_state != "BOSS":
        return False
    spec = BOSS_STAGE_SPECS.get(biome_key)
    if not spec or not repo_root:
        return False
    rel_path, col_name = spec
    linked = biome_preview_stage._link_asset_collection(os.path.join(repo_root, rel_path), col_name)
    if linked is None:
        return False
    floor_z = biome_preview_stage.get_biome_floor_z(biome_key)
    stage_col = bpy.data.collections.get(biome_preview_stage.LABO_STAGE_COL_NAME) or scene.collection
    inst = bpy.data.objects.new(UI_BOSS_OBJ_NAME, None)
    inst.instance_type = "COLLECTION"
    inst.instance_collection = linked
    inst.location = (0.0, 68.0, floor_z + 8.0)
    inst.scale = (1.0, 1.0, 1.0)
    stage_col.objects.link(inst)
    return True


def sync_camera_aspect_resolution(scene, aspect_preset="16:9"):
    """Synchronize `scene.render.resolution_{x,y}` to `1920x1080` (`16:9`) or `2400x1080` (`20:9`)."""
    if scene is None or aspect_preset not in ASPECT_PRESETS:
        return None
    res_x, res_y, layout_key = ASPECT_PRESETS[aspect_preset]
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.pixel_aspect_x = 1.0
    scene.render.pixel_aspect_y = 1.0
    return res_x, res_y, layout_key


def frame_camera_beside_npanel(context=None):
    """Hide viewport gizmos and frame active camera strictly left of the `IB UI` N-Panel."""
    wm = getattr(bpy.context, "window_manager", None)
    for win in getattr(wm, "windows", ()):
        screen = getattr(win, "screen", None)
        if screen is None:
            continue
        for area in screen.areas:
            if area.type != "VIEW_3D":
                continue
            sp = area.spaces.active
            sp.show_region_ui = True
            sp.show_region_toolbar = False
            sp.show_gizmo = False
            r3d = sp.region_3d
            r3d.view_perspective = "CAMERA"
            for reg in area.regions:
                if reg.type == "UI":
                    with contextlib.suppress(Exception):
                        reg.active_panel_category = "IB UI"
            win_reg = next((r for r in area.regions if r.type == "WINDOW"), None)
            ui_w = next((r.width for r in area.regions if r.type == "UI" and r.width > 1), 0)
            if win_reg is not None:
                with (
                    contextlib.suppress(RuntimeError),
                    bpy.context.temp_override(window=win, area=area, region=win_reg),
                ):
                    bpy.ops.view3d.view_center_camera()
                win_w = max(1, win_reg.width)
                overlaps_ui = ui_w > 0 and win_w >= (area.width - 8)
                avail_w = max(320, (win_w - ui_w) if overlaps_ui else win_w)
                scale = (avail_w * 0.90) / float(win_w)
                z0 = float(r3d.view_camera_zoom)
                zfac0 = ((math.sqrt(2.0) + z0 / 50.0) ** 2) / 4.0
                zfac1 = max(0.05, zfac0 * scale)
                r3d.view_camera_zoom = (math.sqrt(4.0 * zfac1) - math.sqrt(2.0)) * 50.0
                if overlaps_ui:
                    cam_px_w = avail_w * 0.90
                    r3d.view_camera_offset = ((ui_w * 0.5) / max(1.0, cam_px_w), 0.0)
                else:
                    r3d.view_camera_offset = (0.0, 0.0)
            area.tag_redraw()


def stage_iso_ui_world(context, repo_root="", biome_key="ocean", preview_state="CORRIDOR", activate_viewport=True):
    """Stage 1:1 ISO gameplay biome, Arwing at cruise altitude, optional Boss, and `61.93°` Chase Camera."""
    from . import biome_preview_stage, ops_biome

    scene = context.scene
    for obj in list(bpy.data.objects):
        if obj.name in ("Cube", "Light", "Camera"):
            bpy.data.objects.remove(obj, do_unlink=True)

    aspect_preset = "20:9" if preview_state == "MOBILE" else getattr(scene, "ib_ui_aspect_preset", "16:9")
    if aspect_preset not in ASPECT_PRESETS:
        aspect_preset = "16:9"
    sync_camera_aspect_resolution(scene, aspect_preset)

    bkey = biome_key if biome_key in ("ocean", "canyon", "amazon") else "ocean"
    scene.ib_biome_key = bkey
    scene.ib_biome_labo_stage = True
    ops_biome.load_biome_json_into_scene(scene, bkey, repo_root)
    biome_preview_stage.configure_eevee_realtime(scene)

    floor_z = biome_preview_stage.get_biome_floor_z(bkey)
    arwing = bpy.data.objects.get("IB_Labo_Arwing")
    if arwing is not None:
        arwing.location = (0.0, 0.0, floor_z + 6.5)
        arwing.scale = (0.68, 0.68, 0.68)

    rails = bpy.data.objects.get("IB_Corridor_Rails")
    if rails is not None:
        rails.hide_viewport = True
        rails.hide_render = True

    boss_spawned = _sync_ui_boss_instance(scene, repo_root, bkey, preview_state)
    cam = ensure_active_camera(scene, floor_z=floor_z, boss_mode=(preview_state == "BOSS"), force_iso=True)

    if activate_viewport:
        for scr in getattr(bpy.data, "screens", None) or []:
            for area in scr.areas:
                if area.type != "VIEW_3D":
                    continue
                sp = area.spaces.active
                sp.shading.type = "RENDERED"
                sp.shading.use_scene_world = True
                sp.shading.use_scene_lights = True
                sp.overlay.show_floor = False
                sp.overlay.show_axis_x = False
                sp.overlay.show_axis_y = False
                sp.overlay.show_extras = False
                sp.overlay.show_relationship_lines = False
                sp.overlay.show_cursor = False
                sp.region_3d.view_perspective = "CAMERA"
                sp.show_region_ui = True
                sp.show_region_toolbar = False
                sp.show_gizmo = False
                area.tag_redraw()

    if context.view_layer:
        context.view_layer.update()
    return {
        "biomeKey": bkey,
        "floorZ": floor_z,
        "cameraName": cam.name,
        "fovDeg": round(blender_compat.focal_mm_to_fov_deg(cam.data.lens, cam.data.sensor_height), 2),
        "bossSpawned": boss_spawned,
    }


def compute_frustum_plane_size(cam_data, aspect, dist=SAFEZONE_DIST):
    """Compute exact `(plane_w, plane_h)` at local `-Z = -dist` matching Blender `sensor_fit`."""
    asp = max(0.1, float(aspect))
    lens = max(1.0, float(getattr(cam_data, "lens", 35.0)))
    sw = float(getattr(cam_data, "sensor_width", 36.0))
    sh = float(getattr(cam_data, "sensor_height", 24.0))
    fit = str(getattr(cam_data, "sensor_fit", "AUTO"))
    eff_h = blender_compat.effective_vertical_sensor_mm(fit, sw, sh, asp)
    plane_h = float(dist) * eff_h / lens
    plane_w = plane_h * asp
    return plane_w, plane_h


def _hex_to_rgba(hex_str, alpha=0.95):
    if isinstance(hex_str, str):
        s = hex_str.strip().lstrip("#")
        if len(s) == 3:
            s = "".join(ch * 2 for ch in s)
        if len(s) >= 6:
            try:
                return (
                    int(s[0:2], 16) / 255.0,
                    int(s[2:4], 16) / 255.0,
                    int(s[4:6], 16) / 255.0,
                    float(alpha),
                )
            except ValueError:
                pass
    return (0.22, 0.84, 1.0, float(alpha))


def _get_or_create_collection(name, scene):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        scene.collection.children.link(col)
    elif col.name not in scene.collection.children:
        scene.collection.children.link(col)
    return col


def _build_rect_wire(col, cam, name, nx, ny, nw, nh, plane_w, plane_h, dist, rgba, show_name=False):
    x0 = (nx - 0.5) * plane_w
    x1 = (nx + nw - 0.5) * plane_w
    y0 = (0.5 - ny) * plane_h
    y1 = (0.5 - (ny + nh)) * plane_h
    z = -float(dist)
    verts = [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)]
    edges = [(0, 1), (1, 2), (2, 3), (3, 0)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, edges, [])
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    obj.parent = cam
    obj.display_type = "WIRE"
    obj.color = rgba
    obj.hide_render = True
    obj.show_name = bool(show_name)
    obj["ib_safezone"] = True
    col.objects.link(obj)
    return obj


def clear_safezones():
    """Remove `IB_UI_SafeZones` objects, unreferenced meshes, and collection cleanly."""
    col = bpy.data.collections.get(SAFEZONE_COLLECTION_NAME)
    if col is None:
        return 0
    removed = 0
    for obj in list(col.objects):
        data = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        removed += 1
        if data and getattr(data, "users", 0) == 0 and isinstance(data, bpy.types.Mesh):
            bpy.data.meshes.remove(data)
    bpy.data.collections.remove(col)
    return removed


def apply_safezones(
    context,
    aspect_preset="16:9",
    repo_root="",
    hud_layout=None,
    widgets_override=None,
    visible=True,
):
    """Build camera-parented safe-zone and HUD widget wireframes matching the aspect preset."""
    if aspect_preset not in ASPECT_PRESETS:
        raise ValueError(f"Invalid aspect preset: {aspect_preset!r}")
    scene = context.scene
    res_x, res_y, layout_key = ASPECT_PRESETS[aspect_preset]
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.pixel_aspect_x = 1.0
    scene.render.pixel_aspect_y = 1.0

    cam = ensure_active_camera(scene)
    aspect = float(res_x) / float(res_y)
    plane_w, plane_h = compute_frustum_plane_size(cam.data, aspect, dist=SAFEZONE_DIST)
    layout = hud_layout if isinstance(hud_layout, dict) else load_hud_layout(repo_root)

    clear_safezones()
    col = _get_or_create_collection(SAFEZONE_COLLECTION_NAME, scene)
    created = []

    created.append(
        _build_rect_wire(
            col, cam, "IB_SZ_Frame", 0.0, 0.0, 1.0, 1.0, plane_w, plane_h, SAFEZONE_DIST, (0.92, 0.96, 1.0, 0.9)
        )
    )
    margins = layout.get("safeMargins") if isinstance(layout.get("safeMargins"), dict) else {}
    action_safe = max(0.1, min(1.0, float(margins.get("actionSafe", 0.9))))
    title_safe = max(0.1, min(1.0, float(margins.get("titleSafe", 0.8))))
    for name, frac, rgba in (
        ("IB_SZ_ActionSafe", action_safe, (0.23, 0.91, 0.66, 0.85)),
        ("IB_SZ_TitleSafe", title_safe, (1.0, 0.69, 0.12, 0.85)),
    ):
        pad = (1.0 - frac) * 0.5
        created.append(
            _build_rect_wire(col, cam, name, pad, pad, frac, frac, plane_w, plane_h, SAFEZONE_DIST, rgba)
        )

    if isinstance(widgets_override, dict) and len(widgets_override) > 0:
        widgets = widgets_override
    else:
        widgets = layout.get(layout_key) if isinstance(layout.get(layout_key), dict) else {}
    for wid, rect in widgets.items():
        if not isinstance(rect, dict) or rect.get("visible", True) is False:
            continue
        nx = float(rect.get("x", 0.0))
        ny = float(rect.get("y", 0.0))
        nw = float(rect.get("w", 0.1))
        nh = float(rect.get("h", 0.1))
        rgba = _hex_to_rgba(rect.get("color", "#38d6ff"), 0.95)
        created.append(
            _build_rect_wire(
                col, cam, f"IB_SZ_{wid}", nx, ny, nw, nh, plane_w, plane_h, SAFEZONE_DIST, rgba, show_name=True
            )
        )

    col.hide_viewport = not bool(visible)
    if visible:
        for scr in getattr(bpy.data, "screens", None) or []:
            for area in scr.areas:
                if area.type == "VIEW_3D":
                    sp = area.spaces.active
                    sp.overlay.show_overlays = True
                    area.tag_redraw()
    if context.view_layer:
        context.view_layer.update()
    return {
        "aspectPreset": aspect_preset,
        "resX": res_x,
        "resY": res_y,
        "zoneCount": len(created),
        "cameraName": cam.name,
    }


def _find_hud_backdrop_slots(cam_data):
    slots = []
    for bg in cam_data.background_images:
        if bg.image is not None and bg.image.name == HUD_BACKDROP_IMAGE_NAME:
            slots.append(bg)
    return slots


def apply_hud_backdrop(context, repo_root="", image_path=None, alpha=1.0, visible=True):
    """Load/reload confined `.cache/studio/live/hud_snapshot.png` as a single camera background slot."""
    target_path = resolve_confined_live_png(repo_root, image_path if image_path is not None else "hud_snapshot.png")
    if not os.path.isfile(target_path):
        return False, "hud_snapshot_missing"

    cam = ensure_active_camera(context.scene)
    img = bpy.data.images.get(HUD_BACKDROP_IMAGE_NAME)
    if img is None:
        img = bpy.data.images.load(target_path, check_existing=False)
        img.name = HUD_BACKDROP_IMAGE_NAME
    else:
        img.filepath = target_path
        img.reload()
    if hasattr(img, "colorspace_settings"):
        img.colorspace_settings.name = "sRGB"
    # Touch image buffer so Blender uploads pixels to GPU before camera-view redraw
    _ = getattr(img, "size", None)

    cam_data = cam.data
    cam_data.show_background_images = True
    matches = _find_hud_backdrop_slots(cam_data)
    if matches:
        slot = matches[0]
        for dup in matches[1:]:
            cam_data.background_images.remove(dup)
    else:
        slot = cam_data.background_images.new()

    slot.source = "IMAGE"
    slot.image = img
    slot.alpha = max(0.0, min(1.0, float(alpha)))
    slot.display_depth = "FRONT"
    slot.frame_method = "FIT"
    slot.show_background_image = bool(visible)
    if context.view_layer:
        context.view_layer.update()
    return True, target_path


def clear_hud_backdrop(context):
    """Remove all `IB_HUD_Snapshot` camera background image slots cleanly."""
    scene = context.scene
    cams = []
    if scene and scene.camera and scene.camera.type == "CAMERA":
        cams.append(scene.camera)
    ui_cam = bpy.data.objects.get("IB_UI_Camera")
    if ui_cam and ui_cam.type == "CAMERA" and ui_cam not in cams:
        cams.append(ui_cam)
    removed = 0
    for cam in cams:
        for slot in _find_hud_backdrop_slots(cam.data):
            cam.data.background_images.remove(slot)
            removed += 1
        if len(cam.data.background_images) == 0:
            cam.data.show_background_images = False
    img = bpy.data.images.get(HUD_BACKDROP_IMAGE_NAME)
    if img is not None and getattr(img, "users", 0) == 0:
        bpy.data.images.remove(img)
    return removed
