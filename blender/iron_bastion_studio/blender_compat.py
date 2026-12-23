import math

import bpy
from mathutils import Vector


def get_blender_version():
    return tuple(bpy.app.version)


def is_blender_5_or_newer():
    return bpy.app.version >= (5, 0, 0)


def has_gltf_io():
    return hasattr(bpy.ops.import_scene, "gltf") and hasattr(bpy.ops.export_scene, "gltf")


def three_to_blender(p):
    """Three.js Y-up (-Z fwd, +X right) -> Blender Z-up (+Y fwd, +X right)."""
    return (float(p[0]), float(-p[2]), float(p[1]))


def blender_to_three(p):
    """Blender Z-up (+Y fwd, +X right) -> Three.js Y-up (-Z fwd, +X right)."""
    return (float(p[0]), float(p[2]), float(-p[1]))


def focal_mm_to_fov_deg(focal_mm, film_height_mm=24.0):
    f = max(1.0, float(focal_mm))
    h = max(1.0, float(film_height_mm))
    return math.degrees(2.0 * math.atan(h / (2.0 * f)))


def fov_deg_to_focal_mm(fov_deg, film_height_mm=24.0):
    clamped = max(5.0, min(165.0, float(fov_deg)))
    h = max(1.0, float(film_height_mm))
    return h / (2.0 * math.tan(math.radians(clamped * 0.5)))


def get_active_camera_pose(context):
    scene = context.scene
    cam_obj = scene.camera if scene else None
    focal_mm = 24.0

    if cam_obj and cam_obj.type == "CAMERA":
        focal_mm = float(getattr(cam_obj.data, "lens", 24.0))
        loc = cam_obj.matrix_world.translation
        pos_three = blender_to_three((loc.x, loc.y, loc.z))
        fwd_bl = (cam_obj.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))).normalized()
        fwd_three = blender_to_three((fwd_bl.x, fwd_bl.y, fwd_bl.z))
        target_three = (
            pos_three[0] + fwd_three[0] * 20.0,
            pos_three[1] + fwd_three[1] * 20.0,
            pos_three[2] + fwd_three[2] * 20.0,
        )
    else:
        pos_three = (0.0, 8.8, 13.5)
        target_three = (0.0, 7.4, -52.0)

    return {
        "pos": list(pos_three),
        "target": list(target_three),
        "focalMm": focal_mm,
        "fovDeg": focal_mm_to_fov_deg(focal_mm),
        "space": "three",
        "source": "blender",
    }


def apply_camera_pose(context, pos_three, target_three, focal_mm=24.0):
    scene = context.scene
    cam_obj = scene.camera
    if not cam_obj or cam_obj.type != "CAMERA":
        cam_obj = bpy.data.objects.get("IB_Studio_Cam")
        if not cam_obj:
            cam_data = bpy.data.cameras.new("IB_Studio_Cam_Data")
            cam_obj = bpy.data.objects.new("IB_Studio_Cam", cam_data)
            scene.collection.objects.link(cam_obj)
        scene.camera = cam_obj

    cam_data = cam_obj.data
    cam_data.sensor_fit = "VERTICAL"
    cam_data.sensor_height = 24.0
    cam_data.lens = max(8.0, min(250.0, float(focal_mm)))

    loc = Vector(three_to_blender(pos_three))
    tgt = Vector(three_to_blender(target_three))
    cam_obj.location = loc
    direction = tgt - loc
    if direction.length > 1e-4:
        cam_obj.rotation_mode = "XYZ"
        cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    if context.view_layer:
        context.view_layer.update()
    return cam_obj
