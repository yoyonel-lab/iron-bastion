import bpy
from bpy.props import BoolProperty, FloatProperty, IntProperty, StringProperty

from . import blender_compat
from .live_client import StudioLiveClient

bl_info = {
    "name": "Iron Bastion Studio",
    "author": "Iron Bastion Team",
    "version": (0, 1, 0),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar > Iron Bastion",
    "description": "Live-Sync & Authoring Studio for Iron Bastion",
    "category": "Development",
}

_live_client = None
_last_pushed_pose = None


def get_client():
    global _live_client
    if _live_client is None:
        scene = getattr(bpy.context, "scene", None)
        host = getattr(scene, "ib_bridge_host", "127.0.0.1") if scene else "127.0.0.1"
        port = getattr(scene, "ib_bridge_port", 4174) if scene else 4174
        _live_client = StudioLiveClient(host, port)
    return _live_client


class IBStudioSettings(bpy.types.PropertyGroup):
    bridge_host: StringProperty(name="Host", default="127.0.0.1", description="Studio Bridge WebSocket Host")
    bridge_port: IntProperty(
        name="Port", default=4174, min=1024, max=65535, description="Studio Bridge WebSocket Port"
    )
    auto_sync_camera: BoolProperty(
        name="Auto-Sync Camera", default=False, description="Automatically push Blender camera changes"
    )
    sync_interval_s: FloatProperty(name="Sync Interval (s)", default=0.033, min=0.016, max=2.0)


class IB_OT_Connect(bpy.types.Operator):
    bl_idname = "ib_studio.connect"
    bl_label = "Connect / Disconnect"
    bl_description = "Connect or disconnect from Iron Bastion Studio Bridge"

    def execute(self, context):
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

        box = layout.box()
        box.label(text=f"Status: {'LIVE' if connected else 'OFFLINE'}", icon="WORLD" if connected else "BLANK1")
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
            row = cam_box.row(align=True)
            row.operator("ib_studio.push_camera", icon="EXPORT")
            row.operator("ib_studio.pull_camera", icon="IMPORT")

        rm = layout.box()
        rm.label(text="Studio Modules (Roadmap)", icon="PRESET")
        for label in ("3D Assets (Phase 0.5/1)", "Level Editor (Phase 2)", "Biomes (Phase 3)", "Cinematics (Phase 4)", "FX & Post-FX (Phase 5)"):
            rm.label(text=label, icon="DOT")


def _timer_pump():
    global _last_pushed_pose
    client = get_client()
    if client.is_connected():
        for msg in client.poll_incoming():
            m_type = msg.get("type")
            payload = msg.get("payload") or {}
            if m_type == "camera.sync" and msg.get("role") != "blender":
                pos, target = payload.get("pos"), payload.get("target")
                if pos and target:
                    blender_compat.apply_camera_pose(bpy.context, pos, target, payload.get("focalMm", 24.0))
            elif m_type == "camera.request":
                client.send_message("camera.sync", blender_compat.get_active_camera_pose(bpy.context))
        scene = getattr(bpy.context, "scene", None)
        if scene and getattr(scene, "ib_auto_sync_camera", False):
            pose = blender_compat.get_active_camera_pose(bpy.context)
            key = (tuple(round(v, 3) for v in pose["pos"]), tuple(round(v, 3) for v in pose["target"]), round(pose["focalMm"], 2))
            if key != _last_pushed_pose:
                _last_pushed_pose = key
                client.send_message("camera.sync", pose)
    return 0.033


classes = (
    IBStudioSettings,
    IB_OT_Connect,
    IB_OT_Ping,
    IB_OT_PushCamera,
    IB_OT_PullCamera,
    IB_PT_StudioMain,
)


def register():
    for cls in classes:
        bpy.utils.register_class(cls)
    bpy.types.Scene.ib_bridge_host = StringProperty(default="127.0.0.1")
    bpy.types.Scene.ib_bridge_port = IntProperty(default=4174, min=1024, max=65535)
    bpy.types.Scene.ib_auto_sync_camera = BoolProperty(default=False)
    if not bpy.app.timers.is_registered(_timer_pump):
        bpy.app.timers.register(_timer_pump, first_interval=0.1)


def unregister():
    if bpy.app.timers.is_registered(_timer_pump):
        bpy.app.timers.unregister(_timer_pump)
    global _live_client, _last_pushed_pose
    if _live_client:
        _live_client.disconnect()
        _live_client = None
    _last_pushed_pose = None
    if hasattr(bpy.types.Scene, "ib_auto_sync_camera"):
        del bpy.types.Scene.ib_auto_sync_camera
    if hasattr(bpy.types.Scene, "ib_bridge_port"):
        del bpy.types.Scene.ib_bridge_port
    if hasattr(bpy.types.Scene, "ib_bridge_host"):
        del bpy.types.Scene.ib_bridge_host
    for cls in reversed(classes):
        if getattr(cls, "is_registered", False):
            bpy.utils.unregister_class(cls)
