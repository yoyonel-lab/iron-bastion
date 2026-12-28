import math
import os
import traceback

import bpy
from bpy.props import BoolProperty, FloatProperty, IntProperty, StringProperty

from . import blender_compat, ops_assets, ops_biome, ops_cinematics, ops_fx, ops_hitboxes, ops_level, ops_materials, ops_ui
from .live_client import StudioLiveClient

_live_client = None
_last_pushed_pose = None
_last_timer_error = None
_auto_connect_attempted = False


def _env_bridge_config():
    host = os.environ.get("IB_STUDIO_HOST", "").strip() or "127.0.0.1"
    raw_port = os.environ.get("IB_STUDIO_PORT") or os.environ.get("STUDIO_BRIDGE_PORT") or ""
    try:
        port = int(raw_port)
    except ValueError:
        port = 4174
    if not (1024 <= port <= 65535):
        port = 4174
    token = os.environ.get("IB_STUDIO_TOKEN") or os.environ.get("STUDIO_BRIDGE_TOKEN") or ""
    return host, port, token


def get_client():
    global _live_client
    if _live_client is None:
        scene = getattr(bpy.context, "scene", None)
        env_host, env_port, env_token = _env_bridge_config()
        host = getattr(scene, "ib_bridge_host", env_host) if scene else env_host
        port = getattr(scene, "ib_bridge_port", env_port) if scene else env_port
        _live_client = StudioLiveClient(host, port, token=env_token)
    return _live_client


def maybe_auto_connect(force=False):
    """Auto-connect to the local Studio bridge when `IB_STUDIO_AUTO_CONNECT=1` is set."""
    global _auto_connect_attempted
    if os.environ.get("IB_STUDIO_AUTO_CONNECT") != "1":
        return False
    if _auto_connect_attempted and not force:
        return get_client().is_connected()
    _auto_connect_attempted = True
    host, port, token = _env_bridge_config()
    scene = getattr(bpy.context, "scene", None)
    if scene is not None:
        if hasattr(scene, "ib_bridge_host"):
            scene.ib_bridge_host = host
        if hasattr(scene, "ib_bridge_port"):
            scene.ib_bridge_port = port
        if hasattr(scene, "ib_asset_auto_push_on_save"):
            scene.ib_asset_auto_push_on_save = True
        repo_root = os.environ.get("IB_ROOT", "").strip()
        if repo_root and hasattr(scene, "ib_asset_repo_root"):
            scene.ib_asset_repo_root = repo_root
        ops_assets.capture_session_state(scene)
    client = get_client()
    client.host = host
    client.port = port
    if token:
        client.token = token
    if client.is_connected():
        return True
    return client.connect()


class IB_OT_Connect(bpy.types.Operator):
    bl_idname = "ib_studio.connect"
    bl_label = "Connect / Disconnect"
    bl_description = "Connect or disconnect from Iron Bastion Studio Bridge"

    def execute(self, context):
        global _last_timer_error
        _last_timer_error = None
        client = get_client()
        client.host = context.scene.ib_bridge_host
        client.port = context.scene.ib_bridge_port
        if client.is_connected():
            client.disconnect()
            self.report({"INFO"}, "Disconnected from Iron Bastion Studio Bridge")
        elif client.connect():
            self.report({"INFO"}, f"Connected to Studio Bridge at {client.host}:{client.port}")
        else:
            self.report({"WARNING"}, f"Failed to connect to Studio Bridge at {client.host}:{client.port}")
        return {"FINISHED"}


class IB_OT_Ping(bpy.types.Operator):
    bl_idname = "ib_studio.ping"
    bl_label = "Ping Studio"
    bl_description = "Send ping to studio bridge and measure RTT"

    def execute(self, context):
        client = get_client()
        if not client.is_connected():
            self.report({"WARNING"}, "Not connected to Studio Bridge")
            return {"CANCELLED"}
        client.ping(seq=1)
        self.report({"INFO"}, "Ping sent")
        return {"FINISHED"}


class IB_OT_PushCamera(bpy.types.Operator):
    bl_idname = "ib_studio.push_camera"
    bl_label = "Push Camera"
    bl_description = "Push active Blender camera pose to Iron Bastion"

    def execute(self, context):
        client = get_client()
        if not client.is_connected():
            self.report({"WARNING"}, "Not connected to Studio Bridge")
            return {"CANCELLED"}
        client.send_message("camera.sync", blender_compat.get_active_camera_pose(context))
        self.report({"INFO"}, "Camera pose pushed to Iron Bastion")
        return {"FINISHED"}


class IB_OT_PullCamera(bpy.types.Operator):
    bl_idname = "ib_studio.pull_camera"
    bl_label = "Pull Camera"
    bl_description = "Request active camera pose from Iron Bastion"

    def execute(self, context):
        client = get_client()
        if not client.is_connected():
            self.report({"WARNING"}, "Not connected to Studio Bridge")
            return {"CANCELLED"}
        client.send_message("camera.request", {"from": "blender"})
        self.report({"INFO"}, "Camera request sent to Iron Bastion")
        return {"FINISHED"}


class IB_PT_StudioMain(bpy.types.Panel):
    bl_label = "Iron Bastion Studio"
    bl_idname = "IB_PT_StudioMain"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Iron Bastion"

    def draw(self, context):
        layout = self.layout
        scene = context.scene
        client = get_client()
        connected = client.is_connected()
        stats = client.get_stats()

        global _last_timer_error
        if _last_timer_error:
            err_box = layout.box()
            err_box.alert = True
            err_box.label(text="Sync Error (see console)", icon="ERROR")

        box = layout.box()
        box.label(
            text=f"Status: {'LIVE' if connected else 'OFFLINE'}", icon="WORLD" if connected else "BLANK1"
        )
        box.prop(scene, "ib_bridge_host", text="Host")
        box.prop(scene, "ib_bridge_port", text="Port")
        box.operator("ib_studio.connect", icon="LINKED" if not connected else "UNLINKED")

        if connected:
            rtt = f"{stats['rtt_ms']:.1f} ms" if stats["rtt_ms"] is not None else "—"
            row = box.row(align=True)
            row.operator("ib_studio.ping", icon="TIME")
            row.label(text=f"RTT: {rtt} | TX:{stats['sent']} RX:{stats['received']}")

            cam_box = layout.box()
            cam_box.label(text="Camera Sync (Live)", icon="CAMERA_DATA")
            cam_box.prop(scene, "ib_auto_sync_camera", text="Auto-Sync Camera")
            cam_box.prop(scene, "ib_sync_interval_s", text="Sync Interval")
            row = cam_box.row(align=True)
            row.operator("ib_studio.push_camera", icon="EXPORT")
            row.operator("ib_studio.pull_camera", icon="IMPORT")

        ops_assets.draw_assets_panel(layout, context, connected)
        ops_materials.draw_materials_panel(layout, context, connected)
        ops_hitboxes.draw_hitboxes_panel(layout, context)
        ops_level.draw_level_editor_panel(layout, context, connected)


def _is_vec3(v):
    return (
        isinstance(v, (list, tuple))
        and len(v) == 3
        and all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in v)
    )


def _handle_open_entity_msg(client, msg, payload):
    eid = str(payload.get("entityId", "")).strip()
    force = bool(payload.get("force", False))
    ok, detail = ops_assets.load_entity_blend_in_window(bpy.context, eid, force=force)
    if ok:
        client.send_message(
            "ack",
            {"action": "studio.open_entity", "entityId": eid, "switched": True},
            msg_id=msg.get("id"),
        )
    else:
        client.send_message(
            "error",
            {"code": "open_entity_blocked", "entityId": eid, "reason": detail},
            msg_id=msg.get("id"),
        )


_fx_game_connected = False


def _sync_fx_game_flag(scene, connected, status_on_drop=None):
    global _fx_game_connected
    prev = _fx_game_connected
    _fx_game_connected = bool(connected)
    if scene and hasattr(scene, "ib_fx_game_connected"):
        scene.ib_fx_game_connected = _fx_game_connected
        if _fx_game_connected and scene.ib_fx_status in (
            "FX Studio pret",
            "Ouverture navigateur WebGL2...",
            "Jeu WebGL2 deconnecte",
        ):
            scene.ib_fx_status = "Jeu WebGL2 LIVE"
        elif prev and not _fx_game_connected and status_on_drop:
            scene.ib_fx_status = status_on_drop


def _timer_pump():
    global _last_pushed_pose, _last_timer_error
    interval = 0.033
    try:
        scene = getattr(bpy.context, "scene", None)
        if scene and hasattr(scene, "ib_sync_interval_s"):
            interval = max(0.016, min(2.0, float(scene.ib_sync_interval_s)))

        if not _auto_connect_attempted and os.environ.get("IB_STUDIO_AUTO_CONNECT") == "1":
            maybe_auto_connect()

        client = get_client()
        if not client.is_connected():
            _sync_fx_game_flag(scene, False)
        else:
            if scene and hasattr(scene, "ib_fx_game_connected"):
                scene.ib_fx_game_connected = _fx_game_connected
            for msg in client.poll_incoming():
                m_type = msg.get("type")
                payload = msg.get("payload") or {}
                if m_type == "ack" and isinstance(payload.get("peers"), dict):
                    try:
                        has_game = int(payload["peers"].get("game", 0) or 0) > 0
                    except (TypeError, ValueError):
                        has_game = False
                    _sync_fx_game_flag(scene, has_game, status_on_drop="Jeu WebGL2 deconnecte")
                if msg.get("role") == "game":
                    _sync_fx_game_flag(scene, True)
                if m_type == "studio.open_entity" and msg.get("role") != "blender":
                    _handle_open_entity_msg(client, msg, payload)
                    scene = getattr(bpy.context, "scene", None)
                    break
                if m_type == "camera.sync" and msg.get("role") != "blender":
                    pos, target = payload.get("pos"), payload.get("target")
                    if _is_vec3(pos) and _is_vec3(target):
                        blender_compat.apply_camera_pose(
                            bpy.context,
                            pos,
                            target,
                            focal_mm=payload.get("focalMm", 24.0),
                            fov_deg=payload.get("fovDeg"),
                            roll_rad=payload.get("rollRad", 0.0),
                        )
                elif m_type == "camera.request":
                    client.send_message("camera.sync", blender_compat.get_active_camera_pose(bpy.context))
                elif m_type == "ui.patch" and scene:
                    ops_ui.handle_incoming_ui_patch(scene, payload, ops_ui.get_repo_root())
                elif m_type == "ack" and payload.get("action") == "ui.patch" and scene:
                    if not str(getattr(scene, "ib_ui_status", "")).startswith("HUD 1:1 OK"):
                        scene.ib_ui_status = f"UI OK ({payload.get('scope', 'patch')})"
                elif m_type == "ack" and payload.get("action") == "biome.patch" and scene:
                    scene.ib_biome_status = (
                        f"Live Biome OK ({payload.get('biomeKey', '?')} {payload.get('applyMs', '—')}ms)"
                    )
                elif m_type == "ack" and payload.get("action") == "cinematic.scrub" and scene:
                    mode_tag = payload.get("mode", "scrub")
                    ms_tag = f" {payload.get('applyMs')}ms" if payload.get("applyMs") is not None else ""
                    scene.ib_cinema_status = f"Live {mode_tag} OK (f{payload.get('frame', 0)}{ms_tag})"
                elif m_type == "ack" and str(payload.get("action", "")).startswith("fx.") and scene:
                    act = payload.get("action")
                    if act == "fx.patch":
                        scene.ib_fx_status = f"FX OK ({payload.get('applyMs', '—')}ms)"
                    elif act == "fx.reset":
                        scene.ib_fx_status = f"Reset FX OK ({payload.get('applyMs', '—')}ms)"
                    elif act == "fx.trigger":
                        scene.ib_fx_status = (
                            f"Sandbox OK: {payload.get('effect', '?')} ({payload.get('timeScale', 1.0)}x)"
                        )
                    elif act == "fx.timeScale":
                        scene.ib_fx_status = f"Ralenti OK ({payload.get('timeScale', 1.0)}x)"
                    elif act == "fx.fxaaSplit":
                        scene.ib_fx_status = f"FXAA {payload.get('fxaaMode', 'on').upper()} OK"
                elif m_type == "ack" and payload.get("action") == "material.patch" and scene:
                    scene.ib_mat_status = (
                        f"Live Mat OK ({payload.get('livery') or payload.get('updated', 1)})"
                    )
                elif m_type == "ack" and payload.get("swapped") and scene:
                    scene.ib_asset_status = f"Live Swap OK (rev {payload.get('rev', '—')})"
                elif m_type == "ack" and payload.get("action") in ("replace", "patch", "teleport") and scene:
                    pending_id = scene.get("ib_level_pending_id")
                    if pending_id and msg.get("id") and msg.get("id") != pending_id:
                        continue
                    scene["ib_level_pending_id"] = ""
                    act = payload.get("action")
                    apply_ms = payload.get("applyMs")
                    ms_tag = f" {apply_ms}ms" if apply_ms is not None else ""
                    if act == "teleport":
                        coord = f"S={payload.get('s')}" if "s" in payload else f"Z={payload.get('z', 0)}"
                        scene.ib_level_status = (
                            f"Live Teleport OK (S{payload.get('levelId', '?')} {coord}{ms_tag})"
                        )
                    else:
                        segs = payload.get("segments")
                        seg_tag = f", {segs} segs" if segs is not None else ""
                        scene.ib_level_status = (
                            f"Live Level OK (S{payload.get('levelId', '?')}, "
                            f"{payload.get('props', '—')} props{seg_tag}{ms_tag})"
                        )
                elif m_type == "error" and scene:
                    code = str(payload.get("code", "rejected"))
                    reason = payload.get("reason")
                    detail = f"{code} ({reason})" if reason else code
                    pending_id = scene.get("ib_level_pending_id")
                    if (pending_id and msg.get("id") == pending_id) or code.startswith("level_"):
                        scene["ib_level_pending_id"] = ""
                        scene.ib_level_status = f"Live Error: {detail}"
                    elif code.startswith("mesh_"):
                        scene.ib_asset_status = f"Live Error: {detail}"
                    elif code.startswith("material_"):
                        scene.ib_mat_status = f"Live Error: {detail}"
                    elif code.startswith("biome_"):
                        scene.ib_biome_status = f"Live Error: {detail}"
                    elif code.startswith("fx_"):
                        scene.ib_fx_status = f"Live Error: {detail}"
                    elif code.startswith("ui_"):
                        scene.ib_ui_status = f"Live Error: {detail}"
                    elif code.startswith("cinematic_"):
                        scene.ib_cinema_status = f"Live Error: {detail}"
            if scene:
                ops_biome.sync_sun_lamp_live(scene, client)
            if scene and getattr(scene, "ib_auto_sync_camera", False):
                pose = blender_compat.get_active_camera_pose(bpy.context)
                key = (
                    tuple(round(v, 3) for v in pose["pos"]),
                    tuple(round(v, 3) for v in pose["target"]),
                    round(pose["focalMm"], 2),
                    round(pose.get("fovDeg", 24.0), 2),
                    round(pose.get("rollRad", 0.0), 3),
                )
                if key != _last_pushed_pose:
                    _last_pushed_pose = key
                    client.send_message("camera.sync", pose)
    except Exception as exc:
        err_str = str(exc)
        if err_str != _last_timer_error:
            _last_timer_error = err_str
            print(f"[IronBastionStudio] Timer pump error: {exc}")
            traceback.print_exc()
    return interval


classes = (
    IB_OT_Connect,
    IB_OT_Ping,
    IB_OT_PushCamera,
    IB_OT_PullCamera,
    IB_PT_StudioMain,
)


def register():
    for cls in classes:
        bpy.utils.register_class(cls)
    for cls in ops_assets.CLASSES:
        bpy.utils.register_class(cls)
    for cls in ops_materials.CLASSES:
        bpy.utils.register_class(cls)
    for cls in ops_hitboxes.CLASSES:
        bpy.utils.register_class(cls)
    for cls in ops_level.CLASSES:
        bpy.utils.register_class(cls)
    for cls in ops_biome.CLASSES:
        bpy.utils.register_class(cls)
    for cls in ops_fx.CLASSES:
        bpy.utils.register_class(cls)
    for cls in ops_ui.CLASSES:
        bpy.utils.register_class(cls)
    for cls in ops_cinematics.CLASSES:
        bpy.utils.register_class(cls)
    env_host, env_port, _ = _env_bridge_config()
    bpy.types.Scene.ib_bridge_host = StringProperty(default=env_host, name="Host")
    bpy.types.Scene.ib_bridge_port = IntProperty(default=env_port, min=1024, max=65535, name="Port")
    bpy.types.Scene.ib_auto_sync_camera = BoolProperty(default=False, name="Auto-Sync Camera")
    bpy.types.Scene.ib_sync_interval_s = FloatProperty(
        default=0.033, min=0.016, max=2.0, name="Sync Interval (s)"
    )
    ops_assets.register_props()
    ops_materials.register_props()
    ops_hitboxes.register_props()
    ops_level.register_props()
    ops_biome.register_props()
    ops_fx.register_props()
    ops_ui.register_props()
    ops_cinematics.register_props()
    if not bpy.app.timers.is_registered(_timer_pump):
        bpy.app.timers.register(_timer_pump, first_interval=0.1, persistent=True)


def unregister():
    global _last_timer_error, _auto_connect_attempted, _fx_game_connected
    _last_timer_error = None
    _auto_connect_attempted = False
    _fx_game_connected = False
    if bpy.app.timers.is_registered(_timer_pump):
        bpy.app.timers.unregister(_timer_pump)
    global _live_client, _last_pushed_pose
    if _live_client:
        _live_client.disconnect()
        _live_client = None
    _last_pushed_pose = None
    ops_cinematics.unregister_props()
    for cls in reversed(ops_cinematics.CLASSES):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
    ops_ui.unregister_props()
    for cls in reversed(ops_ui.CLASSES):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
    ops_fx.unregister_props()
    for cls in reversed(ops_fx.CLASSES):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
    ops_biome.unregister_props()
    for cls in reversed(ops_biome.CLASSES):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
    ops_level.unregister_props()
    for cls in reversed(ops_level.CLASSES):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
    ops_hitboxes.unregister_props()
    for cls in reversed(ops_hitboxes.CLASSES):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
    ops_materials.unregister_props()
    for cls in reversed(ops_materials.CLASSES):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
    ops_assets.unregister_props()
    for cls in reversed(ops_assets.CLASSES):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
    if hasattr(bpy.types.Scene, "ib_sync_interval_s"):
        del bpy.types.Scene.ib_sync_interval_s
    if hasattr(bpy.types.Scene, "ib_auto_sync_camera"):
        del bpy.types.Scene.ib_auto_sync_camera
    if hasattr(bpy.types.Scene, "ib_bridge_port"):
        del bpy.types.Scene.ib_bridge_port
    if hasattr(bpy.types.Scene, "ib_bridge_host"):
        del bpy.types.Scene.ib_bridge_host
    for cls in reversed(classes):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
