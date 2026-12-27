"""Blender 5.3.0 `IB UI` IDE panel: 1:1 ISO biome staging, Deep Flight theme, WCAG AA, HUD layout & live backdrop."""

import contextlib
import json
import os
import threading
import urllib.error
import urllib.request

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, FloatVectorProperty, IntProperty, StringProperty

from . import gizmos_safezones

ASPECT_ITEMS = (
    ("16:9", "16:9 Desktop", "1920x1080 Desktop safe-zones"),
    ("20:9", "20:9 Mobile", "2400x1080 Mobile safe-zones"),
)
BIOME_ITEMS = (
    ("ocean", "Ocean (S1)", "Secteur 1 Ocean Bastion"),
    ("canyon", "Canyon (S2)", "Secteur 2 Red Canyon"),
    ("amazon", "Amazon (S3)", "Secteur 3 Guiana Amazon"),
)
PREVIEW_STATE_ITEMS = (
    ("TITLE", "Title", "Ecran titre"),
    ("CORRIDOR", "Corridor", "HUD en vol couloir"),
    ("BOSS", "Boss", "HUD combat Boss"),
    ("PAUSE", "Pause", "Menu pause"),
    ("MOBILE", "Mobile", "Viewport mobile 20:9"),
)
VALID_PREVIEW_STATES = tuple(item[0] for item in PREVIEW_STATE_ITEMS)

_COLOR_PROP_MAP = (
    ("ib_ui_col_cyan", "--cyan", "#38d6ff", "Cyan"),
    ("ib_ui_col_cyan2", "--cyan2", "#8debff", "Cyan2"),
    ("ib_ui_col_green", "--green", "#3be8a8", "Green"),
    ("ib_ui_col_amber", "--amber", "#ffb020", "Amber"),
    ("ib_ui_col_red", "--red", "#ff4d5e", "Red"),
    ("ib_ui_col_hostile", "--hostile", "#ff7a3d", "Hostile"),
    ("ib_ui_col_ink", "--ink", "#eaf4ff", "Ink"),
    ("ib_ui_col_bg0", "--bg0", "#04070d", "BG0"),
)
_COLOR_TOKEN_TO_PROP = {tok: prop for prop, tok, _def, _lbl in _COLOR_PROP_MAP}

_updating_ui_props = False
_latest_measured_widgets = {}
_render_debounce_pending = False
_render_gen_seq = 0
_active_render_gen = 0
_bg_queue_lock = threading.Lock()
_bg_render_queue = []


def hex_to_srgb_tuple(hex_str, fallback=(0.22, 0.84, 1.0)):
    """Parse `#rrggbb` / `#rgb` string into exact sRGB `(r, g, b)` floats in `[0.0, 1.0]`."""
    if isinstance(hex_str, str):
        s = hex_str.strip().lstrip("#")
        if len(s) == 3:
            s = "".join(ch * 2 for ch in s)
        if len(s) == 6:
            try:
                return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)
            except ValueError:
                pass
    return fallback


def srgb_tuple_to_hex(rgb):
    """Format sRGB `(r, g, b)` floats in `[0.0, 1.0]` to lowercase `#rrggbb`."""
    r = max(0, min(255, round(float(rgb[0]) * 255.0)))
    g = max(0, min(255, round(float(rgb[1]) * 255.0)))
    b = max(0, min(255, round(float(rgb[2]) * 255.0)))
    return f"#{r:02x}{g:02x}{b:02x}"


def _parse_float(val, default):
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return float(val)
    if isinstance(val, str):
        with contextlib.suppress(ValueError):
            return float(val.strip().lower().removesuffix("px"))
    return float(default)


def _parse_int(val, default):
    return round(_parse_float(val, default))


def get_repo_root(context=None):
    scene = getattr(context, "scene", None) if context else getattr(bpy.context, "scene", None)
    for attr in ("ib_asset_repo_root", "ib_level_repo_root"):
        val = getattr(scene, attr, "") if scene else ""
        if val and os.path.isdir(val):
            return os.path.abspath(val)
    for env_k in ("IB_ROOT", "IRON_BASTION_REPO_ROOT"):
        val = os.environ.get(env_k, "").strip()
        if val and os.path.isdir(val):
            return os.path.abspath(val)
    here = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    return here if os.path.isdir(os.path.join(here, "assets", "studio", "ui")) else ""


def _read_confined_json(repo_root, filename):
    path = gizmos_safezones.resolve_confined_ui_json(repo_root, filename)
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError(f"Expected JSON object in {filename}")
    return data


def _clamp_port(raw):
    try:
        p = int(raw)
    except (TypeError, ValueError):
        p = 4174
    return max(1024, min(65535, p))


def _resolve_bridge_creds(scene):
    from . import get_client

    client = get_client()
    token = (
        (getattr(client, "token", "") if client else "")
        or os.environ.get("IB_STUDIO_TOKEN", "").strip()
        or os.environ.get("STUDIO_BRIDGE_TOKEN", "").strip()
    )
    port = _clamp_port(getattr(scene, "ib_bridge_port", 4174) if scene else 4174)
    connected = bool(client and client.is_connected())
    return port, token, connected


def _bridge_http_json_raw(port, token, method, url_path, body=None, timeout=15.0):
    url = f"http://127.0.0.1:{_clamp_port(port)}{url_path}"
    headers = {"Content-Type": "application/json"}
    if token:
        headers["X-Studio-Token"] = token
    data_bytes = json.dumps(body).encode("utf-8") if body is not None else (b"{}" if method == "POST" else None)
    req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            parsed = json.loads(raw) if raw.strip() else {}
            return resp.status, (parsed if isinstance(parsed, dict) else {"data": parsed})
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw.strip() else {}
        except ValueError:
            parsed = {"error": raw or str(err)}
        return err.code, (parsed if isinstance(parsed, dict) else {"error": str(parsed)})
    except (urllib.error.URLError, OSError, TimeoutError, ValueError) as exc:
        return 0, {"error": str(exc)}


def _bridge_http_json(scene, method, url_path, body=None, timeout=15.0):
    port, token, _ = _resolve_bridge_creds(scene)
    return _bridge_http_json_raw(port, token, method, url_path, body=body, timeout=timeout)


def collect_theme_tokens_from_scene(scene):
    """Collect edited Deep Flight theme CSS custom properties from scene properties."""
    tokens = {tok: srgb_tuple_to_hex(getattr(scene, prop)) for prop, tok, _def, _lbl in _COLOR_PROP_MAP}
    tokens["--hud-bg-alpha"] = f"{float(scene.ib_ui_hud_bg_alpha):.2f}"
    tokens["--ui-panel-alpha"] = f"{float(scene.ib_ui_panel_alpha):.2f}"
    tokens["--hud-blur"] = f"{int(scene.ib_ui_hud_blur)}px"
    tokens["--cut"] = f"{int(scene.ib_ui_cut)}px"
    tokens["--ui-scale"] = f"{float(scene.ib_ui_scale):.2f}"
    return tokens


def collect_hud_vars_from_scene(scene):
    """Collect edited HUD layout CSS custom properties from scene properties."""
    return {
        "--hud-pad-x": f"{int(scene.ib_ui_pad_x)}px",
        "--hud-pad-y": f"{int(scene.ib_ui_pad_y)}px",
        "--hud-scale": f"{float(scene.ib_ui_hud_scale):.2f}",
        "--reticle-scale": f"{float(scene.ib_ui_reticle_scale):.2f}",
        "--reticle-opacity": f"{float(scene.ib_ui_reticle_opacity):.2f}",
        "--airframe-scale": f"{float(scene.ib_ui_airframe_scale):.2f}",
        "--banner-top": f"{int(scene.ib_ui_banner_top)}px",
    }


def _apply_theme_tokens_to_scene(scene, tokens):
    if not isinstance(tokens, dict):
        return
    for tok, prop in _COLOR_TOKEN_TO_PROP.items():
        if tok in tokens:
            setattr(scene, prop, hex_to_srgb_tuple(tokens[tok], getattr(scene, prop)))
    if "--hud-bg-alpha" in tokens:
        scene.ib_ui_hud_bg_alpha = max(0.0, min(1.0, _parse_float(tokens["--hud-bg-alpha"], 0.22)))
    if "--ui-panel-alpha" in tokens:
        scene.ib_ui_panel_alpha = max(0.1, min(1.0, _parse_float(tokens["--ui-panel-alpha"], 0.66)))
    if "--hud-blur" in tokens:
        scene.ib_ui_hud_blur = max(0, min(20, _parse_int(tokens["--hud-blur"], 5)))
    if "--cut" in tokens:
        scene.ib_ui_cut = max(0, min(28, _parse_int(tokens["--cut"], 14)))
    if "--ui-scale" in tokens:
        scene.ib_ui_scale = max(0.75, min(1.4, _parse_float(tokens["--ui-scale"], 1.0)))


def _apply_hud_vars_to_scene(scene, css_vars):
    if not isinstance(css_vars, dict):
        return
    if "--hud-pad-x" in css_vars:
        scene.ib_ui_pad_x = max(4, min(64, _parse_int(css_vars["--hud-pad-x"], 20)))
    if "--hud-pad-y" in css_vars:
        scene.ib_ui_pad_y = max(4, min(48, _parse_int(css_vars["--hud-pad-y"], 20)))
    if "--hud-scale" in css_vars:
        scene.ib_ui_hud_scale = max(0.7, min(1.4, _parse_float(css_vars["--hud-scale"], 1.0)))
    if "--reticle-scale" in css_vars:
        scene.ib_ui_reticle_scale = max(0.6, min(1.6, _parse_float(css_vars["--reticle-scale"], 1.0)))
    if "--reticle-opacity" in css_vars:
        scene.ib_ui_reticle_opacity = max(0.1, min(1.0, _parse_float(css_vars["--reticle-opacity"], 1.0)))
    if "--airframe-scale" in css_vars:
        scene.ib_ui_airframe_scale = max(0.6, min(1.5, _parse_float(css_vars["--airframe-scale"], 1.0)))
    if "--banner-top" in css_vars:
        scene.ib_ui_banner_top = max(24, min(200, _parse_int(css_vars["--banner-top"], 98)))


def load_ui_jsons_into_scene(scene, repo_root):
    """Populate all `ib_ui_*` scene properties from `theme.json` and `hud_layout.json` without echo."""
    global _updating_ui_props
    root = repo_root or get_repo_root()
    if not root:
        return False
    loaded = False
    _updating_ui_props = True
    try:
        with contextlib.suppress(OSError, ValueError):
            theme = _read_confined_json(root, "theme.json")
            _apply_theme_tokens_to_scene(scene, theme.get("tokens"))
            loaded = True
        with contextlib.suppress(OSError, ValueError):
            hud = _read_confined_json(root, "hud_layout.json")
            _apply_hud_vars_to_scene(scene, hud.get("cssVars"))
            loaded = True
    finally:
        _updating_ui_props = False
    return loaded


def _update_wcag_fields(scene, data):
    worst = data.get("wcagWorstRatio")
    if worst is None and isinstance(data.get("wcag"), dict):
        worst = data["wcag"].get("worstRatio")
    pass_aa = data.get("wcagPassAA")
    if pass_aa is None and isinstance(data.get("wcag"), dict):
        pass_aa = data["wcag"].get("passAA")
    if worst is not None:
        ratio = float(worst)
        passed = bool(pass_aa) if pass_aa is not None else (ratio >= 4.5)
        scene.ib_ui_wcag_pass = passed
        scene.ib_ui_wcag_summary = f"WCAG AA {'PASS' if passed else 'FAIL'} ({ratio:.2f}:1)"


def _apply_render_result(scene, repo_root, data):
    if not isinstance(data, dict):
        return False
    raw_preset = data.get("aspectPreset")
    preset = raw_preset if raw_preset in gizmos_safezones.ASPECT_PRESETS else scene.ib_ui_aspect_preset
    gizmos_safezones.sync_camera_aspect_resolution(scene, preset)
    measured = data.get("measuredWidgets")
    if isinstance(measured, dict) and measured:
        _latest_measured_widgets[preset] = measured
    _update_wcag_fields(scene, data)

    ok = False
    with contextlib.suppress(ValueError):
        ok, _ = gizmos_safezones.apply_hud_backdrop(
            bpy.context,
            repo_root=repo_root,
            alpha=scene.ib_ui_backdrop_alpha,
            visible=scene.ib_ui_show_hud_backdrop,
        )
    if scene.ib_ui_show_safezones:
        gizmos_safezones.apply_safezones(
            bpy.context,
            aspect_preset=preset,
            repo_root=repo_root,
            widgets_override=_latest_measured_widgets.get(preset),
            visible=True,
        )
    rev = data.get("rev", "—")
    ms = data.get("renderMs")
    ms_txt = f" {ms}ms" if ms is not None else ""
    scene.ib_ui_status = f"HUD 1:1 OK ({preset} rev {rev}{ms_txt})" if ok else f"HUD Snapshot absent ({preset})"
    _tag_view3d_redraw()
    return ok


def _set_backdrop_attrs(scene, alpha=None, visible=None):
    cam = scene.camera if scene and scene.camera and scene.camera.type == "CAMERA" else None
    if cam is None:
        return
    for slot in gizmos_safezones._find_hud_backdrop_slots(cam.data):
        if alpha is not None:
            slot.alpha = max(0.0, min(1.0, float(alpha)))
        if visible is not None:
            slot.show_background_image = bool(visible)


def _apply_bg_render_timer():
    batch = []
    with _bg_queue_lock:
        if _bg_render_queue:
            batch = list(_bg_render_queue)
            _bg_render_queue.clear()
        still_busy = _active_render_gen != 0
    if batch:
        scene = getattr(bpy.context, "scene", None)
        if scene is not None:
            root, status, data = batch[-1]
            if status == 200 and isinstance(data, dict):
                _apply_render_result(scene, root, data)
            else:
                scene.ib_ui_status = f"HUD render err ({status}: {data.get('error', 'offline')})"
                _tag_view3d_redraw()
    return 0.05 if still_busy else None


def _run_bg_render_worker(gen, port, token, repo_root, payload):
    global _active_render_gen
    try:
        status, data = _bridge_http_json_raw(port, token, "POST", "/studio/ui/render", body=payload, timeout=20.0)
        with _bg_queue_lock:
            if _active_render_gen == gen:
                _bg_render_queue.append((repo_root, status, data))
    finally:
        with _bg_queue_lock:
            if _active_render_gen == gen:
                _active_render_gen = 0


def _invalidate_bg_render():
    """Cancel pending debounced render and invalidate any in-flight bg worker."""
    global _render_debounce_pending, _active_render_gen
    _render_debounce_pending = False
    if bpy.app.timers.is_registered(_debounced_render_timer):
        bpy.app.timers.unregister(_debounced_render_timer)
    with _bg_queue_lock:
        _active_render_gen = 0
        _bg_render_queue.clear()


def _debounced_render_timer():
    global _render_debounce_pending, _render_gen_seq, _active_render_gen
    _render_debounce_pending = False
    scene = getattr(bpy.context, "scene", None)
    if scene is None:
        return None
    port, token, connected = _resolve_bridge_creds(scene)
    if not token and not connected:
        return None
    with _bg_queue_lock:
        busy = _active_render_gen != 0
    if busy:
        _render_debounce_pending = True
        return 0.12
    payload = {
        "tokens": collect_theme_tokens_from_scene(scene),
        "hudCssVars": collect_hud_vars_from_scene(scene),
        "previewState": scene.ib_ui_preview_state,
        "aspectPreset": scene.ib_ui_aspect_preset,
        "highContrast": bool(scene.ib_ui_high_contrast),
    }
    repo_root = get_repo_root()
    with _bg_queue_lock:
        _render_gen_seq += 1
        gen = _render_gen_seq
        _active_render_gen = gen
    threading.Thread(
        target=_run_bg_render_worker,
        args=(gen, port, token, repo_root, payload),
        daemon=True,
    ).start()
    if not bpy.app.timers.is_registered(_apply_bg_render_timer):
        bpy.app.timers.register(_apply_bg_render_timer, first_interval=0.05)
    return None


def schedule_live_hud_render(context=None, delay_s=0.15):
    """Debounce a background `POST /studio/ui/render` call when bridge credentials or WS are active."""
    global _render_debounce_pending
    scene = getattr(context, "scene", None) if context else getattr(bpy.context, "scene", None)
    if scene is None:
        return False
    _port, token, connected = _resolve_bridge_creds(scene)
    if not token and not connected:
        return False
    if _render_debounce_pending or bpy.app.timers.is_registered(_debounced_render_timer):
        return True
    _render_debounce_pending = True
    bpy.app.timers.register(_debounced_render_timer, first_interval=max(0.02, float(delay_s)))
    return True


def _sync_state_aspect_preset(context, scene, pstate, root):
    """Align aspect preset (`MOBILE` -> `20:9`, non-`MOBILE` -> `16:9`), boss staging & safe-zones."""
    if pstate == "MOBILE" and scene.ib_ui_aspect_preset != "20:9":
        scene.ib_ui_aspect_preset = "20:9"
    elif pstate != "MOBILE" and scene.ib_ui_aspect_preset == "20:9":
        scene.ib_ui_aspect_preset = "16:9"
    gizmos_safezones.sync_camera_aspect_resolution(scene, scene.ib_ui_aspect_preset)
    from . import biome_preview_stage

    bkey = getattr(scene, "ib_ui_biome_key", "ocean")
    if bpy.data.objects.get("IB_Labo_Arwing") is not None or bpy.data.objects.get(gizmos_safezones.UI_BOSS_OBJ_NAME):
        gizmos_safezones._sync_ui_boss_instance(scene, root, bkey, pstate)
        floor_z = biome_preview_stage.get_biome_floor_z(bkey)
        gizmos_safezones.ensure_active_camera(scene, floor_z=floor_z, boss_mode=(pstate == "BOSS"), force_iso=True)
    if scene.ib_ui_show_safezones:
        preset = scene.ib_ui_aspect_preset
        gizmos_safezones.apply_safezones(
            context,
            aspect_preset=preset,
            repo_root=root,
            widgets_override=_latest_measured_widgets.get(preset),
            visible=True,
        )


def _on_biome_key_changed(_self, context):
    if _updating_ui_props:
        return
    scene = context.scene
    root = get_repo_root(context)
    info = gizmos_safezones.stage_iso_ui_world(
        context,
        repo_root=root,
        biome_key=scene.ib_ui_biome_key,
        preview_state=scene.ib_ui_preview_state,
        activate_viewport=True,
    )
    if scene.ib_ui_show_hud_backdrop:
        with contextlib.suppress(ValueError):
            gizmos_safezones.apply_hud_backdrop(
                context, repo_root=root, alpha=scene.ib_ui_backdrop_alpha, visible=True
            )
    if scene.ib_ui_show_safezones:
        preset = scene.ib_ui_aspect_preset
        gizmos_safezones.apply_safezones(
            context,
            aspect_preset=preset,
            repo_root=root,
            widgets_override=_latest_measured_widgets.get(preset),
            visible=True,
        )
    scene.ib_ui_status = f"Stage 1:1 {info['biomeKey']} (vFOV {info['fovDeg']}°)"


def _on_preview_state_changed(_self, context):
    global _updating_ui_props
    if _updating_ui_props:
        return
    from . import get_client

    scene = context.scene
    state = scene.ib_ui_preview_state
    _updating_ui_props = True
    try:
        _sync_state_aspect_preset(context, scene, state, get_repo_root(context))
    finally:
        _updating_ui_props = False
    _tag_view3d_redraw()
    client = get_client()
    if client and client.is_connected():
        client.send_message(
            "ui.patch",
            {"scope": "state", "previewState": state, "mobileViewport": state == "MOBILE"},
        )
    schedule_live_hud_render(context)


def _on_aspect_preset_changed(_self, context):
    if _updating_ui_props:
        return
    from . import get_client

    scene = context.scene
    preset = scene.ib_ui_aspect_preset
    gizmos_safezones.sync_camera_aspect_resolution(scene, preset)
    if scene.ib_ui_show_safezones:
        gizmos_safezones.apply_safezones(
            context,
            aspect_preset=preset,
            repo_root=get_repo_root(context),
            widgets_override=_latest_measured_widgets.get(preset),
            visible=True,
        )
    client = get_client()
    if client and client.is_connected():
        client.send_message("ui.patch", {"scope": "hud", "aspectPreset": preset})
    schedule_live_hud_render(context)


def _on_show_safezones_changed(_self, context):
    if _updating_ui_props:
        return
    scene = context.scene
    preset = scene.ib_ui_aspect_preset
    if scene.ib_ui_show_safezones:
        info = gizmos_safezones.apply_safezones(
            context,
            aspect_preset=preset,
            repo_root=get_repo_root(context),
            widgets_override=_latest_measured_widgets.get(preset),
            visible=True,
        )
        scene.ib_ui_status = f"Safe-zones {info['aspectPreset']} ({info['zoneCount']} zones)"
    else:
        col = bpy.data.collections.get(gizmos_safezones.SAFEZONE_COLLECTION_NAME)
        if col is not None:
            col.hide_viewport = True
        scene.ib_ui_status = "Safe-zones masquees"


def _on_show_backdrop_changed(_self, context):
    if _updating_ui_props:
        return
    _set_backdrop_attrs(context.scene, visible=context.scene.ib_ui_show_hud_backdrop)


def _on_backdrop_alpha_changed(_self, context):
    if _updating_ui_props:
        return
    _set_backdrop_attrs(context.scene, alpha=context.scene.ib_ui_backdrop_alpha)


def _on_theme_prop_changed(_self, context):
    if _updating_ui_props:
        return
    from . import get_client

    scene = context.scene
    client = get_client()
    if client and client.is_connected():
        client.send_message("ui.patch", {"scope": "theme", "tokens": collect_theme_tokens_from_scene(scene)})
    schedule_live_hud_render(context)


def _on_hud_prop_changed(_self, context):
    if _updating_ui_props:
        return
    from . import get_client

    scene = context.scene
    client = get_client()
    if client and client.is_connected():
        client.send_message(
            "ui.patch",
            {
                "scope": "hud",
                "cssVars": collect_hud_vars_from_scene(scene),
                "aspectPreset": scene.ib_ui_aspect_preset,
            },
        )
    schedule_live_hud_render(context)


class IB_OT_UIStageWorld(bpy.types.Operator):
    bl_idname = "ib_studio.ui_stage_world"
    bl_label = "Stage 1:1"
    bl_description = "Mettre en scene le biome 1:1, l'Arwing, le Boss (si etat BOSS) et la camera Chase 61.9°"

    def execute(self, context):
        scene = context.scene
        root = get_repo_root(context)
        info = gizmos_safezones.stage_iso_ui_world(
            context,
            repo_root=root,
            biome_key=scene.ib_ui_biome_key,
            preview_state=scene.ib_ui_preview_state,
            activate_viewport=True,
        )
        if scene.ib_ui_show_hud_backdrop:
            with contextlib.suppress(ValueError):
                gizmos_safezones.apply_hud_backdrop(
                    context, repo_root=root, alpha=scene.ib_ui_backdrop_alpha, visible=True
                )
        if scene.ib_ui_show_safezones:
            preset = scene.ib_ui_aspect_preset
            gizmos_safezones.apply_safezones(
                context,
                aspect_preset=preset,
                repo_root=root,
                widgets_override=_latest_measured_widgets.get(preset),
                visible=True,
            )
        scene.ib_ui_status = f"Stage 1:1 {info['biomeKey']} (vFOV {info['fovDeg']}°)"
        return {"FINISHED"}


class IB_OT_UIRenderLiveHud(bpy.types.Operator):
    bl_idname = "ib_studio.ui_render_live_hud"
    bl_label = "Render Live HUD"
    bl_description = "Demander au bridge un rendu PNG transparent DOM/CSS 1:1 et le monter en fond camera"

    def execute(self, context):
        _invalidate_bg_render()
        scene = context.scene
        root = get_repo_root(context)
        payload = {
            "tokens": collect_theme_tokens_from_scene(scene),
            "hudCssVars": collect_hud_vars_from_scene(scene),
            "previewState": scene.ib_ui_preview_state,
            "aspectPreset": scene.ib_ui_aspect_preset,
            "highContrast": bool(scene.ib_ui_high_contrast),
        }
        status, data = _bridge_http_json(scene, "POST", "/studio/ui/render", body=payload, timeout=8.0)
        if status != 200:
            err = data.get("error", f"HTTP {status}")
            scene.ib_ui_status = f"Render HUD indisponible ({err})"
            self.report({"WARNING"}, scene.ib_ui_status)
            return {"CANCELLED"}
        _apply_render_result(scene, root, data)
        return {"FINISHED"}


class IB_OT_UISaveJson(bpy.types.Operator):
    bl_idname = "ib_studio.ui_save_json"
    bl_label = "Save JSON"
    bl_description = "Sauvegarder theme.json + hud_layout.json et recompiler styles/tokens.css via le bridge"

    def execute(self, context):
        _invalidate_bg_render()
        scene = context.scene
        root = get_repo_root(context)
        try:
            theme = _read_confined_json(root, "theme.json")
            hud_layout = _read_confined_json(root, "hud_layout.json")
            screens = _read_confined_json(root, "screens.json")
        except (OSError, ValueError) as exc:
            scene.ib_ui_status = f"Lecture JSON echouee: {exc}"
            self.report({"ERROR"}, scene.ib_ui_status)
            return {"CANCELLED"}
        theme.setdefault("tokens", {}).update(collect_theme_tokens_from_scene(scene))
        hud_layout.setdefault("cssVars", {}).update(collect_hud_vars_from_scene(scene))
        status, data = _bridge_http_json(
            scene,
            "POST",
            "/studio/ui/save",
            body={"theme": theme, "hudLayout": hud_layout, "screens": screens},
            timeout=15.0,
        )
        if status == 422:
            worst = data.get("worstRatio", "?")
            scene.ib_ui_wcag_pass = False
            scene.ib_ui_wcag_summary = f"WCAG AA FAIL ({worst}:1)"
            scene.ib_ui_status = f"Bloque WCAG AA ({worst}:1 < 4.5:1)"
            self.report({"ERROR"}, scene.ib_ui_status)
            return {"CANCELLED"}
        if status != 200:
            err = data.get("error", f"HTTP {status}")
            scene.ib_ui_status = f"Sauvegarde refusee ({err})"
            self.report({"WARNING"}, scene.ib_ui_status)
            return {"CANCELLED"}
        _update_wcag_fields(scene, data)
        scene.ib_ui_status = "JSON + tokens.css sauvegardes"
        return {"FINISHED"}


class IB_OT_UIRollbackJson(bpy.types.Operator):
    bl_idname = "ib_studio.ui_rollback_json"
    bl_label = "Rollback"
    bl_description = "Restaurer la derniere sauvegarde theme.json / hud_layout.json via le bridge"

    def execute(self, context):
        _invalidate_bg_render()
        scene = context.scene
        root = get_repo_root(context)
        status, data = _bridge_http_json(scene, "POST", "/studio/ui/rollback", body={}, timeout=15.0)
        if status != 200:
            err = data.get("error", f"HTTP {status}")
            scene.ib_ui_status = f"Rollback impossible ({err})"
            self.report({"WARNING"}, scene.ib_ui_status)
            return {"CANCELLED"}
        load_ui_jsons_into_scene(scene, root)
        scene.ib_ui_status = "Rollback JSON OK"
        schedule_live_hud_render(context, delay_s=0.05)
        return {"FINISHED"}


class IB_OT_UIResetDefaults(bpy.types.Operator):
    bl_idname = "ib_studio.ui_reset_defaults"
    bl_label = "Reset"
    bl_description = "Recharger les valeurs JSON SSOT sur disque et reinitialiser l'apercu live"

    def execute(self, context):
        from . import get_client

        _invalidate_bg_render()
        scene = context.scene
        load_ui_jsons_into_scene(scene, get_repo_root(context))
        client = get_client()
        if client and client.is_connected():
            client.send_message("ui.patch", {"scope": "reset", "targetScope": "all"})
        scene.ib_ui_status = "Valeurs SSOT rechargees"
        schedule_live_hud_render(context, delay_s=0.05)
        return {"FINISHED"}


class IB_OT_UIApplySafeZones(bpy.types.Operator):
    bl_idname = "ib_studio.ui_apply_safezones"
    bl_label = "Apply Safe-Zones"
    bl_description = "Appliquer la resolution et les guides HUD Safe-Zones pour le preset actif"

    def execute(self, context):
        global _updating_ui_props
        from . import get_client

        scene = context.scene
        preset = scene.ib_ui_aspect_preset
        info = gizmos_safezones.apply_safezones(
            context,
            aspect_preset=preset,
            repo_root=get_repo_root(context),
            widgets_override=_latest_measured_widgets.get(preset),
            visible=True,
        )
        _updating_ui_props = True
        try:
            scene.ib_ui_show_safezones = True
        finally:
            _updating_ui_props = False
        scene.ib_ui_status = f"Safe-zones {preset} OK ({info['resX']}x{info['resY']}, {info['zoneCount']} zones)"
        client = get_client()
        if client and client.is_connected():
            client.send_message("ui.patch", {"scope": "hud", "aspectPreset": preset})
        return {"FINISHED"}


class IB_OT_UIClearSafeZones(bpy.types.Operator):
    bl_idname = "ib_studio.ui_clear_safezones"
    bl_label = "Clear Safe-Zones"
    bl_description = "Supprimer les guides Safe-Zones et le fond HUD de la camera active"

    def execute(self, context):
        global _updating_ui_props
        scene = context.scene
        gizmos_safezones.clear_safezones()
        gizmos_safezones.clear_hud_backdrop(context)
        _updating_ui_props = True
        try:
            scene.ib_ui_show_safezones = False
        finally:
            _updating_ui_props = False
        scene.ib_ui_status = "Safe-zones & backdrop nettoyes"
        return {"FINISHED"}


class IB_OT_UIRequestHudSnapshot(bpy.types.Operator):
    bl_idname = "ib_studio.ui_request_hud_snapshot"
    bl_label = "Request HUD Snapshot"
    bl_description = "Demander une capture PNG transparente du HUD au jeu WebGL2 connecte"

    def execute(self, context):
        from . import get_client

        scene = context.scene
        client = get_client()
        if not client or not client.is_connected():
            scene.ib_ui_status = "Hors ligne (connecter le bridge)"
            self.report({"WARNING"}, "Bridge non connecte")
            return {"CANCELLED"}
        preset = scene.ib_ui_aspect_preset
        client.send_message("ui.patch", {"scope": "hud_snapshot_request", "aspectPreset": preset})
        scene.ib_ui_status = f"Capture HUD demandee ({preset})..."
        return {"FINISHED"}


class IB_OT_UILoadHudBackdrop(bpy.types.Operator):
    bl_idname = "ib_studio.ui_load_hud_backdrop"
    bl_label = "Reload Backdrop"
    bl_description = "Charger .cache/studio/live/hud_snapshot.png sur la camera active"

    def execute(self, context):
        scene = context.scene
        try:
            ok, detail = gizmos_safezones.apply_hud_backdrop(
                context,
                repo_root=get_repo_root(context),
                alpha=scene.ib_ui_backdrop_alpha,
                visible=scene.ib_ui_show_hud_backdrop,
            )
        except ValueError as exc:
            scene.ib_ui_status = f"Backdrop bloque: {exc}"
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        if not ok:
            scene.ib_ui_status = f"Backdrop absent ({detail})"
            self.report({"WARNING"}, detail)
            return {"CANCELLED"}
        scene.ib_ui_status = "HUD Backdrop charge"
        return {"FINISHED"}


class IB_OT_UISetScreenState(bpy.types.Operator):
    bl_idname = "ib_studio.ui_set_screen_state"
    bl_label = "Sync Screen State"
    bl_description = "Synchroniser l'etat d'ecran preview dans le jeu WebGL2 (MOBILE bascule en 20:9)"

    def execute(self, context):
        global _updating_ui_props
        from . import get_client

        scene = context.scene
        state = scene.ib_ui_preview_state
        is_mobile = state == "MOBILE"
        _updating_ui_props = True
        try:
            _sync_state_aspect_preset(context, scene, state, get_repo_root(context))
        finally:
            _updating_ui_props = False
        _tag_view3d_redraw()
        client = get_client()
        if not client or not client.is_connected():
            scene.ib_ui_status = f"Etat local {state} (hors ligne)"
            self.report({"WARNING"}, "Bridge non connecte")
            return {"CANCELLED"}
        client.send_message(
            "ui.patch",
            {"scope": "state", "previewState": state, "mobileViewport": is_mobile},
        )
        scene.ib_ui_status = f"Screen State pousse: {state}"
        return {"FINISHED"}


class IB_PT_StudioUI(bpy.types.Panel):
    bl_label = "UI & Safe-Zones"
    bl_idname = "IB_PT_StudioUI"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "IB UI"

    def draw(self, context):
        from . import get_client

        layout = self.layout
        scene = context.scene
        client = get_client()
        connected = bool(client and client.is_connected())

        # 1. Scène 3D & État (1:1 ISO)
        stage_box = layout.box()
        stage_box.label(
            text=f"1:1 {'Live' if connected else 'Offline'} · {scene.ib_ui_status}",
            icon="WORLD" if connected else "UNLINKED",
        )
        row = stage_box.row(align=True)
        row.prop(scene, "ib_ui_biome_key", text="")
        row.operator("ib_studio.ui_stage_world", text="Stage 1:1", icon="SCENE_DATA")
        row = stage_box.row(align=True)
        row.prop(scene, "ib_ui_preview_state", text="")
        row.operator("ib_studio.ui_set_screen_state", text="Sync", icon="LINKED")
        row.prop(scene, "ib_ui_aspect_preset", expand=True)
        row = stage_box.row(align=True)
        row.prop(scene, "ib_ui_show_hud_backdrop", text="HUD 1:1")
        row.prop(scene, "ib_ui_backdrop_alpha", text="Alpha", slider=True)
        row.operator("ib_studio.ui_render_live_hud", text="Render", icon="RENDER_STILL")
        row = stage_box.row(align=True)
        row.prop(scene, "ib_ui_show_safezones", text="Safe-Zones")
        row.operator("ib_studio.ui_apply_safezones", text="Apply", icon="CHECKMARK")
        row.operator("ib_studio.ui_clear_safezones", text="", icon="TRASH")

        # 2. Thème Deep Flight & WCAG
        theme_box = layout.box()
        theme_box.label(text="Thème & WCAG", icon="COLOR")
        row = theme_box.row(align=True)
        wcag_cell = row.row(align=True)
        wcag_cell.alert = not scene.ib_ui_wcag_pass
        wcag_cell.label(
            text=scene.ib_ui_wcag_summary,
            icon="CHECKMARK" if scene.ib_ui_wcag_pass else "ERROR",
        )
        row.prop(scene, "ib_ui_high_contrast", text="HC", toggle=True)
        short_lbl = {"Cyan2": "Cy2", "Green": "Grn", "Amber": "Amb", "Hostile": "Host"}
        grid = theme_box.grid_flow(row_major=True, columns=4, even_columns=True, align=True)
        for prop_name, _tok, _def, lbl in _COLOR_PROP_MAP:
            grid.prop(scene, prop_name, text=short_lbl.get(lbl, lbl))
        row = theme_box.row(align=True)
        row.prop(scene, "ib_ui_hud_bg_alpha", text="HUD Alpha", slider=True)
        row.prop(scene, "ib_ui_panel_alpha", text="Panel Alpha", slider=True)
        row = theme_box.row(align=True)
        row.prop(scene, "ib_ui_hud_blur", text="Blur", slider=True)
        row.prop(scene, "ib_ui_cut", text="Cut", slider=True)
        row.prop(scene, "ib_ui_scale", text="UI Scale", slider=True)

        # 3. Layout HUD
        hud_box = layout.box()
        hud_box.label(text="Layout HUD", icon="FULLSCREEN_ENTER")
        row = hud_box.row(align=True)
        row.prop(scene, "ib_ui_pad_x", text="Pad X", slider=True)
        row.prop(scene, "ib_ui_pad_y", text="Pad Y", slider=True)
        row = hud_box.row(align=True)
        row.prop(scene, "ib_ui_hud_scale", text="HUD Scale", slider=True)
        row.prop(scene, "ib_ui_airframe_scale", text="Airframe", slider=True)
        row = hud_box.row(align=True)
        row.prop(scene, "ib_ui_reticle_scale", text="Reticle", slider=True)
        row.prop(scene, "ib_ui_reticle_opacity", text="Ret Alpha", slider=True)
        row.prop(scene, "ib_ui_banner_top", text="Banner Y", slider=True)

        # 4. Persistance SSOT
        ssot_box = layout.box()
        row = ssot_box.row(align=True)
        row.operator("ib_studio.ui_save_json", text="Save", icon="EXPORT")
        row.operator("ib_studio.ui_rollback_json", text="Rollback", icon="LOOP_BACK")
        row.operator("ib_studio.ui_reset_defaults", text="Reset", icon="FILE_REFRESH")


def _tag_view3d_redraw():
    wm = getattr(bpy.context, "window_manager", None)
    for win in getattr(wm, "windows", ()):
        screen = getattr(win, "screen", None)
        if screen is None:
            continue
        for area in getattr(screen, "areas", ()):
            if area.type == "VIEW_3D":
                area.tag_redraw()


def handle_incoming_ui_patch(scene, payload, repo_root=""):
    """Handle incoming WS `ui.patch` messages without triggering re-entrant echo sends."""
    global _updating_ui_props
    if scene is None or not isinstance(payload, dict):
        return False
    scope = payload.get("scope")
    root = repo_root or get_repo_root()
    _updating_ui_props = True
    try:
        if scope == "hud_snapshot_ready":
            raw_preset = payload.get("aspectPreset")
            preset = raw_preset if raw_preset in gizmos_safezones.ASPECT_PRESETS else scene.ib_ui_aspect_preset
            gizmos_safezones.sync_camera_aspect_resolution(scene, preset)
            measured = payload.get("measuredWidgets")
            if isinstance(measured, dict) and measured:
                _latest_measured_widgets[preset] = measured
            _update_wcag_fields(scene, payload)
            rev = payload.get("rev", "—")
            ok = False
            with contextlib.suppress(ValueError):
                ok, _ = gizmos_safezones.apply_hud_backdrop(
                    bpy.context,
                    repo_root=root,
                    alpha=scene.ib_ui_backdrop_alpha,
                    visible=scene.ib_ui_show_hud_backdrop,
                )
            if scene.ib_ui_show_safezones:
                gizmos_safezones.apply_safezones(
                    bpy.context,
                    aspect_preset=preset,
                    repo_root=root,
                    widgets_override=_latest_measured_widgets.get(preset),
                    visible=True,
                )
            scene.ib_ui_status = f"HUD Backdrop OK ({preset} rev {rev})" if ok else f"HUD Snapshot absent ({preset})"
            if ok:
                _tag_view3d_redraw()
            return ok
        if scope == "theme":
            _apply_theme_tokens_to_scene(scene, payload.get("tokens"))
            scene.ib_ui_status = "Theme sync"
            _tag_view3d_redraw()
            return True
        if scope == "hud":
            changed = False
            if isinstance(payload.get("cssVars"), dict):
                _apply_hud_vars_to_scene(scene, payload["cssVars"])
                changed = True
            preset = payload.get("aspectPreset")
            if preset in gizmos_safezones.ASPECT_PRESETS:
                scene.ib_ui_aspect_preset = preset
                changed = True
            if changed:
                if scene.ib_ui_show_safezones:
                    p = scene.ib_ui_aspect_preset
                    gizmos_safezones.apply_safezones(
                        bpy.context,
                        aspect_preset=p,
                        repo_root=root,
                        widgets_override=_latest_measured_widgets.get(p),
                        visible=True,
                    )
                scene.ib_ui_status = f"Preset sync: {scene.ib_ui_aspect_preset}"
                _tag_view3d_redraw()
            return changed
        if scope == "state":
            pstate = payload.get("previewState")
            if pstate in VALID_PREVIEW_STATES:
                scene.ib_ui_preview_state = pstate
                _sync_state_aspect_preset(bpy.context, scene, pstate, root)
                scene.ib_ui_status = f"Screen State sync: {pstate}"
                _tag_view3d_redraw()
                return True
    finally:
        _updating_ui_props = False
    return False


CLASSES = (
    IB_OT_UIStageWorld,
    IB_OT_UIRenderLiveHud,
    IB_OT_UISaveJson,
    IB_OT_UIRollbackJson,
    IB_OT_UIResetDefaults,
    IB_OT_UIApplySafeZones,
    IB_OT_UIClearSafeZones,
    IB_OT_UIRequestHudSnapshot,
    IB_OT_UILoadHudBackdrop,
    IB_OT_UISetScreenState,
    IB_PT_StudioUI,
)


def _make_color_prop(default_hex, label):
    return lambda: FloatVectorProperty(
        name=label,
        subtype="COLOR_GAMMA",
        size=3,
        min=0.0,
        max=1.0,
        default=hex_to_srgb_tuple(default_hex),
        update=_on_theme_prop_changed,
    )


_SCENE_PROPS = (
    (
        "ib_ui_biome_key",
        lambda: EnumProperty(
            items=BIOME_ITEMS,
            default="ocean",
            name="UI Biome",
            update=_on_biome_key_changed,
        ),
    ),
    (
        "ib_ui_aspect_preset",
        lambda: EnumProperty(
            items=ASPECT_ITEMS,
            default="16:9",
            name="Aspect Preset",
            update=_on_aspect_preset_changed,
        ),
    ),
    (
        "ib_ui_show_safezones",
        lambda: BoolProperty(
            default=False,
            name="Show Safe-Zones",
            update=_on_show_safezones_changed,
        ),
    ),
    (
        "ib_ui_show_hud_backdrop",
        lambda: BoolProperty(
            default=True,
            name="Show HUD Backdrop",
            update=_on_show_backdrop_changed,
        ),
    ),
    (
        "ib_ui_backdrop_alpha",
        lambda: FloatProperty(
            default=1.0,
            min=0.0,
            max=1.0,
            precision=2,
            name="Backdrop Alpha",
            update=_on_backdrop_alpha_changed,
        ),
    ),
    (
        "ib_ui_preview_state",
        lambda: EnumProperty(
            items=PREVIEW_STATE_ITEMS,
            default="CORRIDOR",
            name="Preview State",
            update=_on_preview_state_changed,
        ),
    ),
    *((prop, _make_color_prop(def_hex, lbl)) for prop, _tok, def_hex, lbl in _COLOR_PROP_MAP),
    (
        "ib_ui_hud_bg_alpha",
        lambda: FloatProperty(
            default=0.22,
            min=0.0,
            max=1.0,
            precision=2,
            name="HUD BG Alpha",
            update=_on_theme_prop_changed,
        ),
    ),
    (
        "ib_ui_panel_alpha",
        lambda: FloatProperty(
            default=0.66,
            min=0.1,
            max=1.0,
            precision=2,
            name="Panel Alpha",
            update=_on_theme_prop_changed,
        ),
    ),
    (
        "ib_ui_hud_blur",
        lambda: IntProperty(default=5, min=0, max=20, name="HUD Blur", update=_on_theme_prop_changed),
    ),
    (
        "ib_ui_cut",
        lambda: IntProperty(default=14, min=0, max=28, name="Cut", update=_on_theme_prop_changed),
    ),
    (
        "ib_ui_scale",
        lambda: FloatProperty(
            default=1.0, min=0.75, max=1.4, precision=2, name="UI Scale", update=_on_theme_prop_changed
        ),
    ),
    (
        "ib_ui_high_contrast",
        lambda: BoolProperty(default=False, name="High Contrast", update=_on_theme_prop_changed),
    ),
    (
        "ib_ui_wcag_summary",
        lambda: StringProperty(default="WCAG AA PASS (6.22:1)", name="WCAG Summary"),
    ),
    (
        "ib_ui_wcag_pass",
        lambda: BoolProperty(default=True, name="WCAG Pass"),
    ),
    (
        "ib_ui_pad_x",
        lambda: IntProperty(default=20, min=4, max=64, name="HUD Pad X", update=_on_hud_prop_changed),
    ),
    (
        "ib_ui_pad_y",
        lambda: IntProperty(default=20, min=4, max=48, name="HUD Pad Y", update=_on_hud_prop_changed),
    ),
    (
        "ib_ui_hud_scale",
        lambda: FloatProperty(
            default=1.0, min=0.7, max=1.4, precision=2, name="HUD Scale", update=_on_hud_prop_changed
        ),
    ),
    (
        "ib_ui_reticle_scale",
        lambda: FloatProperty(
            default=1.0, min=0.6, max=1.6, precision=2, name="Reticle Scale", update=_on_hud_prop_changed
        ),
    ),
    (
        "ib_ui_reticle_opacity",
        lambda: FloatProperty(
            default=1.0, min=0.1, max=1.0, precision=2, name="Reticle Opacity", update=_on_hud_prop_changed
        ),
    ),
    (
        "ib_ui_airframe_scale",
        lambda: FloatProperty(
            default=1.0, min=0.6, max=1.5, precision=2, name="Airframe Scale", update=_on_hud_prop_changed
        ),
    ),
    (
        "ib_ui_banner_top",
        lambda: IntProperty(default=98, min=24, max=200, name="Banner Top", update=_on_hud_prop_changed),
    ),
    (
        "ib_ui_status",
        lambda: StringProperty(default="UI Studio 1:1 pret", name="UI Status"),
    ),
)


def register_props():
    for name, factory in _SCENE_PROPS:
        setattr(bpy.types.Scene, name, factory())


def unregister_props():
    global _updating_ui_props, _render_debounce_pending, _render_gen_seq, _active_render_gen
    for fn in (_debounced_render_timer, _apply_bg_render_timer):
        if bpy.app.timers.is_registered(fn):
            bpy.app.timers.unregister(fn)
    _updating_ui_props = False
    _render_debounce_pending = False
    _latest_measured_widgets.clear()
    with _bg_queue_lock:
        _render_gen_seq += 1
        _active_render_gen = 0
        _bg_render_queue.clear()
    for name, _ in reversed(_SCENE_PROPS):
        if hasattr(bpy.types.Scene, name):
            delattr(bpy.types.Scene, name)
