import math

import bpy
from mathutils import Quaternion, Vector


def get_blender_version():
    return tuple(bpy.app.version)


def is_blender_5_or_newer():
    return bpy.app.version >= (5, 0, 0)


def has_gltf_io():
    return hasattr(bpy.ops.import_scene, "gltf") and hasattr(
        bpy.ops.export_scene, "gltf"
    )


def three_to_blender(p):
    """Three.js Y-up (-Z fwd, +X right) -> Blender Z-up (+Y fwd, +X right)."""
    return (float(p[0]), float(-p[2]), float(p[1]))


def blender_to_three(p):
    """Blender Z-up (+Y fwd, +X right) -> Three.js Y-up (-Z fwd, +X right)."""
    return (float(p[0]), float(p[2]), float(-p[1]))


def effective_vertical_sensor_mm(
    sensor_fit="VERTICAL",
    sensor_width_mm=36.0,
    sensor_height_mm=24.0,
    aspect=16.0 / 9.0,
):
    sw = max(1.0, float(sensor_width_mm))
    sh = max(1.0, float(sensor_height_mm))
    asp = max(0.1, float(aspect))
    fit = str(sensor_fit).upper()
    if fit == "VERTICAL":
        return sh
    elif fit == "HORIZONTAL":
        return sw / asp
    else:  # AUTO
        return (sw / asp) if asp >= 1.0 else sw


def focal_mm_to_fov_deg(focal_mm, film_height_mm=24.0):
    f = max(1.0, float(focal_mm))
    h = max(1.0, float(film_height_mm))
    return math.degrees(2.0 * math.atan(h / (2.0 * f)))


def fov_deg_to_focal_mm(fov_deg, film_height_mm=24.0):
    clamped = max(5.0, min(165.0, float(fov_deg)))
    h = max(1.0, float(film_height_mm))
    return h / (2.0 * math.tan(math.radians(clamped * 0.5)))


def compute_camera_roll_rad(forward_three, up_three):
    """Compute Three.js camera roll from forward and up vectors."""
    f = Vector(forward_three).normalized()
    world_up = Vector((0.0, 1.0, 0.0))
    cross_f_up = f.cross(world_up)
    if cross_f_up.length < 1e-6:
        world_up = Vector((0.0, 0.0, 1.0))
        cross_f_up = f.cross(world_up)
    r0 = cross_f_up.normalized()
    u0 = r0.cross(f).normalized()
    u = Vector(up_three).normalized()
    dot_u_r0 = u.dot(r0)
    dot_u_u0 = u.dot(u0)
    roll_rad = math.atan2(-dot_u_r0, dot_u_u0)
    return float(roll_rad)


def compute_camera_up_from_roll(forward_three, roll_rad=0.0):
    f = Vector(forward_three).normalized()
    world_up = Vector((0.0, 1.0, 0.0))
    cross_f_up = f.cross(world_up)
    if cross_f_up.length < 1e-6:
        world_up = Vector((0.0, 0.0, 1.0))
        cross_f_up = f.cross(world_up)
    r0 = cross_f_up.normalized()
    u0 = r0.cross(f).normalized()
    r = float(roll_rad)
    u = u0 * math.cos(r) - r0 * math.sin(r)
    return (float(u.x), float(u.y), float(u.z))


def get_active_camera_pose(context):
    scene = context.scene
    cam_obj = scene.camera if scene else None
    focal_mm = 24.0
    aspect = 16.0 / 9.0

    if scene and scene.render:
        rx = float(scene.render.resolution_x)
        ry = float(scene.render.resolution_y)
        pax = float(scene.render.pixel_aspect_x)
        pay = float(scene.render.pixel_aspect_y)
        if ry > 0.0:
            aspect = (rx * pax) / (ry * pay)

    if cam_obj and cam_obj.type == "CAMERA":
        cam_data = cam_obj.data
        focal_mm = float(getattr(cam_data, "lens", 24.0))
        sw_mm = float(getattr(cam_data, "sensor_width", 36.0))
        sh_mm = float(getattr(cam_data, "sensor_height", 24.0))
        s_fit = str(getattr(cam_data, "sensor_fit", "AUTO"))
        eff_h = effective_vertical_sensor_mm(s_fit, sw_mm, sh_mm, aspect)
        fov_deg = focal_mm_to_fov_deg(focal_mm, eff_h)

        loc = cam_obj.matrix_world.translation
        pos_three = blender_to_three((loc.x, loc.y, loc.z))

        mat3 = cam_obj.matrix_world.to_3x3()
        fwd_bl = (mat3 @ Vector((0.0, 0.0, -1.0))).normalized()
        up_bl = (mat3 @ Vector((0.0, 1.0, 0.0))).normalized()
        fwd_three = blender_to_three((fwd_bl.x, fwd_bl.y, fwd_bl.z))
        up_three = blender_to_three((up_bl.x, up_bl.y, up_bl.z))
        roll_rad = compute_camera_roll_rad(fwd_three, up_three)

        target_three = (
            pos_three[0] + fwd_three[0] * 20.0,
            pos_three[1] + fwd_three[1] * 20.0,
            pos_three[2] + fwd_three[2] * 20.0,
        )
    else:
        eff_h = effective_vertical_sensor_mm("AUTO", 36.0, 24.0, aspect)
        fov_deg = focal_mm_to_fov_deg(focal_mm, eff_h)
        pos_three = (0.0, 8.8, 13.5)
        target_three = (0.0, 7.4, -52.0)
        roll_rad = 0.0

    return {
        "pos": list(pos_three),
        "target": list(target_three),
        "focalMm": focal_mm,
        "fovDeg": fov_deg,
        "rollRad": roll_rad,
        "space": "three",
        "source": "blender",
    }


def apply_camera_pose(
    context, pos_three, target_three, focal_mm=24.0, fov_deg=None, roll_rad=0.0
):
    scene = context.scene
    if not scene:
        raise ValueError("No active scene context")

    studio_cam = bpy.data.objects.get("IB_Studio_Cam")
    if not studio_cam:
        cam_data = bpy.data.cameras.new("IB_Studio_Cam")
        studio_cam = bpy.data.objects.new("IB_Studio_Cam", cam_data)

    if scene.camera != studio_cam:
        if scene.camera and scene.camera.name != "IB_Studio_Cam":
            scene["ib_prev_camera"] = scene.camera.name
        scene.camera = studio_cam

    if studio_cam.name not in scene.collection.objects:
        scene.collection.objects.link(studio_cam)

    cam_data = studio_cam.data
    cam_data.sensor_fit = "VERTICAL"
    cam_data.sensor_width = 36.0
    cam_data.sensor_height = 24.0

    if isinstance(fov_deg, (int, float)) and math.isfinite(fov_deg):
        cam_data.lens = max(
            8.0, min(250.0, fov_deg_to_focal_mm(fov_deg, 24.0))
        )
    else:
        cam_data.lens = max(8.0, min(250.0, float(focal_mm)))

    loc = Vector(three_to_blender(pos_three))
    tgt = Vector(three_to_blender(target_three))
    studio_cam.location = loc

    direction = tgt - loc
    if direction.length > 1e-4:
        base_quat = direction.to_track_quat("-Z", "Y")
        r_val = (
            float(roll_rad) if math.isfinite(float(roll_rad)) else 0.0
        )
        roll_quat = Quaternion((0.0, 0.0, 1.0), r_val)
        studio_cam.rotation_mode = "QUATERNION"
        studio_cam.rotation_quaternion = base_quat @ roll_quat

    if context.view_layer:
        context.view_layer.update()
    return studio_cam
