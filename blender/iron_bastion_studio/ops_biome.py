"""IB_Biome_Studio (Phase 3 #229): Live 3D visualization & editing of Iron Bastion's 3 biomes
(S1 Ocean, S2 Red Canyon, S3 Guiana Amazon) — live Sky Gradient World + Water/Land+Water corridor
preview in Blender, IB_Studio_Sun with synced real-time static shadows, Labo-ISO Clouds/Shadows
controls, PBR Rock/Cliff palette sliders, and Terres+Eaux Bezier/islet -> R8 128x256 LUT.
"""

import base64
import json
import math
import os
import re
import subprocess
import sys
import time

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, FloatVectorProperty, StringProperty
from mathutils import Vector

BIOME_DIR_REL = os.path.join("assets", "studio", "biomes")
BIOME_KEY_RE = re.compile(r"^[a-z][a-z0-9_-]{1,23}$")


def resolve_confined_biome_json(repo_root, biome_key):
    """Validates `biome_key` and returns the realpath inside `assets/studio/biomes/`, or `None`."""
    if not isinstance(biome_key, str) or not BIOME_KEY_RE.match(biome_key):
        return None
    base_dir = os.path.realpath(os.path.join(repo_root, BIOME_DIR_REL))
    candidate = os.path.realpath(os.path.join(base_dir, f"{biome_key}.json"))
    if os.path.dirname(candidate) != base_dir or not candidate.startswith(base_dir + os.sep):
        return None
    return candidate


SUN_OBJ_NAME = "IB_Studio_Sun"
PREVIEW_COL_NAME = "IB_Biome_Preview"
WATER_PLANE_NAME = "IB_Biome_WaterFloor"
CORRIDOR_RAILS_NAME = "IB_Corridor_Rails"
LW_COLLECTION_NAME = "IB_LandWater_Guides"
RIVER_CURVE_NAME = "IB_River_Channel"
ISLET_MESH_NAME = "IB_Islet_01"
LW_PREVIEW_IMG_NAME = "IB_LandWater_Preview"

SECTOR_BY_BIOME = {"ocean": 1, "canyon": 2, "amazon": 3}

LUT_W = 128
LUT_H = 256
LUT_MIN_X = -120.0
LUT_MAX_X = 120.0
LUT_MIN_Z = -310.0
LUT_SPAN_Z = 360.0

_suppress_live_push = False
_last_push_ts = 0.0
_last_sun_dir = None


def _get_repo_root(context=None):
    scene = getattr(context, "scene", None) or getattr(bpy.context, "scene", None)
    root = getattr(scene, "ib_asset_repo_root", "").strip() if scene else ""
    if root and os.path.isdir(root):
        return root
    env_root = os.environ.get("IB_ROOT", "").strip()
    if env_root and os.path.isdir(env_root):
        return env_root
    return os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def _hex_to_rgb01(hx):
    val = int(hx) & 0xFFFFFF
    return (((val >> 16) & 255) / 255.0, ((val >> 8) & 255) / 255.0, (val & 255) / 255.0)


def _rgb01_to_hex(rgb):
    r = max(0, min(255, round(float(rgb[0]) * 255.0)))
    g = max(0, min(255, round(float(rgb[1]) * 255.0)))
    b = max(0, min(255, round(float(rgb[2]) * 255.0)))
    return (r << 16) | (g << 8) | b


def blender_sun_dir_to_three(sun_obj):
    """Converts Blender SUN lamp forward (-Z emission -> +Z toward sun) from Z-up to Three.js Y-up unit vector."""
    if sun_obj is None:
        return [0.4915, 0.3128, -0.8127]
    rot = sun_obj.rotation_euler.to_matrix() if sun_obj.parent is None else sun_obj.matrix_world.to_3x3()
    toward_sun_b = (rot @ Vector((0.0, 0.0, 1.0))).normalized()
    tx, ty, tz = float(toward_sun_b.x), float(toward_sun_b.z), float(-toward_sun_b.y)
    length = math.sqrt(tx * tx + ty * ty + tz * tz)
    if length <= 1e-6:
        return [0.4915, 0.3128, -0.8127]
    return [round(tx / length, 5), round(ty / length, 5), round(tz / length, 5)]


def three_sun_dir_to_blender_euler(sun_dir):
    """Converts Three.js Y-up toward-sun direction into Blender SUN lamp Euler XYZ rotation."""
    sx, sy, sz = float(sun_dir[0]), float(sun_dir[1]), float(sun_dir[2])
    vec = Vector((sx, -sz, sy))
    if vec.length <= 1e-6:
        vec = Vector((0.4915, 0.8127, 0.3128))
    vec.normalize()
    return vec.to_track_quat("Z", "Y").to_euler("XYZ")


def ensure_studio_sun_lamp(scene, sun_dir=None, sun_hex=0xFFCF94, energy=2.4):
    """Creates or updates the live `IB_Studio_Sun` SUN lamp in Blender."""
    obj = bpy.data.objects.get(SUN_OBJ_NAME)
    if obj is None or obj.type != "LIGHT":
        light_data = bpy.data.lights.new(name=SUN_OBJ_NAME, type="SUN")
        obj = bpy.data.objects.new(name=SUN_OBJ_NAME, object_data=light_data)
        scene.collection.objects.link(obj)
    obj.data.type = "SUN"
    obj.data.energy = float(energy)
    obj.data.color = _hex_to_rgb01(sun_hex)
    obj.location = (0.0, 40.0, 42.0)
    if sun_dir is not None:
        obj.rotation_euler = three_sun_dir_to_blender_euler(sun_dir)
    return obj


def _sync_blender_world_preview(scene):
    """Builds/updates a live 3-stop Sky Gradient World shader in Blender matching Horizon/Mid/Zenith."""
    world = scene.world
    if world is None:
        world = bpy.data.worlds.new("IB_Biome_World")
        scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    if nt is None:
        return
    ramp = nt.nodes.get("IB_Sky_Ramp")
    bg = nt.nodes.get("IB_Sky_BG")
    if ramp is None or bg is None:
        nt.nodes.clear()
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.name = "IB_Sky_Ramp"
        ramp.color_ramp.elements[0].position = 0.0
        ramp.color_ramp.elements[1].position = 0.82
        ramp.color_ramp.elements.new(0.24)
        bg = nt.nodes.new("ShaderNodeBackground")
        bg.name = "IB_Sky_BG"
        out = nt.nodes.new("ShaderNodeOutputWorld")
        nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
        nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
        nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    hz = scene.ib_biome_sky_horizon
    md = scene.ib_biome_sky_mid
    zn = scene.ib_biome_sky_zenith
    els = ramp.color_ramp.elements
    els[0].color = (float(hz[0]), float(hz[1]), float(hz[2]), 1.0)
    if len(els) >= 3:
        els[1].color = (float(md[0]), float(md[1]), float(md[2]), 1.0)
        els[2].color = (float(zn[0]), float(zn[1]), float(zn[2]), 1.0)
    bg.inputs["Strength"].default_value = 1.15


def _ensure_preview_collection(scene):
    col = bpy.data.collections.get(PREVIEW_COL_NAME)
    if col is None:
        col = bpy.data.collections.new(PREVIEW_COL_NAME)
        scene.collection.children.link(col)
    return col


def _update_water_preview_image(scene, lut_bytes=None):
    """Generates/updates a 128x256 RGBA texture previewing water + Amazon/LUT riverbanks in Blender."""
    img = bpy.data.images.get(LW_PREVIEW_IMG_NAME)
    if img is None or img.size[0] != LUT_W or img.size[1] != LUT_H:
        if img is not None:
            bpy.data.images.remove(img)
        img = bpy.data.images.new(LW_PREVIEW_IMG_NAME, width=LUT_W, height=LUT_H, alpha=False)
    wr, wg, wb = [float(c) for c in scene.ib_biome_water_color]
    lr, lg, lb = (0.12, 0.34, 0.11)
    is_amazon = getattr(scene, "ib_biome_key", "ocean") == "amazon"
    px = [0.0] * (LUT_W * LUT_H * 4)
    idx = 0
    for iy in range(LUT_H):
        v = iy / max(1, LUT_H - 1)
        z_world = LUT_MIN_Z + v * LUT_SPAN_Z
        rc = math.sin(z_world * 0.017) * 14.0 + math.cos(z_world * 0.031) * 5.0
        rhw = 18.0 + 4.0 * math.sin(z_world * 0.023)
        for ix in range(LUT_W):
            u = ix / max(1, LUT_W - 1)
            if lut_bytes is not None:
                wm = lut_bytes[iy * LUT_W + ix] / 255.0
            elif is_amazon:
                x = LUT_MIN_X + u * (LUT_MAX_X - LUT_MIN_X)
                bd = abs(x - rc)
                t = max(0.0, min(1.0, (bd - (rhw - 1.1)) / 3.3))
                wm = 1.0 - (t * t * (3.0 - 2.0 * t))
            else:
                wm = 1.0
            px[idx] = lr + (wr - lr) * wm
            px[idx + 1] = lg + (wg - lg) * wm
            px[idx + 2] = lb + (wb - lb) * wm
            px[idx + 3] = 1.0
            idx += 4
    img.pixels.foreach_set(px)
    img.pack()
    return img


def ensure_biome_preview_stage(scene, lut_bytes=None):
    """Creates/updates live Blender 3D corridor water/riverbank floor & corridor bounds."""
    col = _ensure_preview_collection(scene)
    floor_z = 14.0 if getattr(scene, "ib_biome_key", "ocean") == "amazon" else 0.0
    plane = bpy.data.objects.get(WATER_PLANE_NAME)
    if plane is None:
        mesh = bpy.data.meshes.new(WATER_PLANE_NAME)
        # Three (x, y, z) -> Blender (x, -z, y): z in [-310, 50] => y_b in [-50, 310]
        verts = [
            (LUT_MIN_X, -50.0, 0.0),
            (LUT_MAX_X, -50.0, 0.0),
            (LUT_MAX_X, 310.0, 0.0),
            (LUT_MIN_X, 310.0, 0.0),
        ]
        mesh.from_pydata(verts, [], [(0, 1, 2, 3)])
        uv = mesh.uv_layers.new(name="UVMap")
        # y_b=310 corresponds to z_world=-310 (v=0); y_b=-50 to z_world=+50 (v=1)
        uv_coords = [(0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0)]
        for i, loop in enumerate(uv.data):
            loop.uv = uv_coords[i]
        plane = bpy.data.objects.new(WATER_PLANE_NAME, mesh)
        col.objects.link(plane)
    plane.location = (0.0, 0.0, floor_z)

    mat = bpy.data.materials.get("IB_Biome_WaterPreviewMat")
    if mat is None:
        mat = bpy.data.materials.new("IB_Biome_WaterPreviewMat")
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = nt.nodes.get("Principled BSDF")
        tex_node = nt.nodes.new("ShaderNodeTexImage")
        tex_node.name = "IB_Water_Tex"
        nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 0.22
        bsdf.inputs["Specular IOR Level"].default_value = 0.8
    img = _update_water_preview_image(scene, lut_bytes=lut_bytes)
    tex_node = mat.node_tree.nodes.get("IB_Water_Tex")
    if tex_node is not None:
        tex_node.image = img
    if plane.data.materials:
        plane.data.materials[0] = mat
    else:
        plane.data.materials.append(mat)

    rails = bpy.data.objects.get(CORRIDOR_RAILS_NAME)
    if rails is None:
        rm = bpy.data.meshes.new(CORRIDOR_RAILS_NAME)
        rv = [(-26.0, -45.0, 0.4), (-26.0, 310.0, 0.4), (26.0, -45.0, 0.4), (26.0, 310.0, 0.4)]
        rm.from_pydata(rv, [(0, 1), (2, 3), (0, 2), (1, 3)], [])
        rails = bpy.data.objects.new(CORRIDOR_RAILS_NAME, rm)
        rails.display_type = "WIRE"
        col.objects.link(rails)
    rails.location = (0.0, 0.0, floor_z)
    return plane


def _enable_material_world_preview():
    screens = getattr(bpy.data, "screens", None) or []
    for scr in screens:
        for area in scr.areas:
            if area.type == "VIEW_3D":
                sp = area.spaces.active
                sp.shading.type = "MATERIAL"
                sp.shading.use_scene_world = True
                sp.shading.use_scene_lights = True
                area.tag_redraw()


def _list_biome_items(_self, context):
    root = _get_repo_root(context)
    idx_path = os.path.join(root, BIOME_DIR_REL, "index.json")
    items = []
    if os.path.isfile(idx_path):
        try:
            with open(idx_path, encoding="utf-8") as fh:
                doc = json.load(fh)
            for ent in doc.get("biomes", []):
                k = str(ent.get("key", "")).strip()
                if k:
                    items.append((k, str(ent.get("name", k)), f"Biome {k}"))
        except Exception:
            pass
    if not items:
        items = [
            ("ocean", "Ocean Bastion (S1)", "Sector 1 Ocean"),
            ("canyon", "Red Canyon (S2)", "Sector 2 Canyon"),
            ("amazon", "Guiana Amazon (S3)", "Sector 3 Amazon"),
        ]
    return items


def build_biome_patch_from_scene(scene, include_sector=False):
    """Builds a validated `biome.patch` payload dictionary from Blender scene properties + Sun lamp."""
    sun_obj = bpy.data.objects.get(SUN_OBJ_NAME)
    sun_dir = blender_sun_dir_to_three(sun_obj) if sun_obj else None
    key = getattr(scene, "ib_biome_key", "ocean")
    patch = {
        "lighting": {
            "fog": _rgb01_to_hex(scene.ib_biome_fog_color),
            "sun": _rgb01_to_hex(scene.ib_biome_sun_color),
            "hemiSky": _rgb01_to_hex(scene.ib_biome_hemi_sky),
            "hemiGround": _rgb01_to_hex(scene.ib_biome_hemi_ground),
            "sunIntensity": round(float(scene.ib_biome_sun_intensity), 3),
            "hemiIntensity": round(float(scene.ib_biome_hemi_intensity), 3),
            "fogNear": round(float(scene.ib_biome_fog_near), 2),
            "fogFar": round(float(scene.ib_biome_fog_far), 2),
            "sunDir": sun_dir,
        },
        "sky": {
            "zenith": [round(float(c), 4) for c in scene.ib_biome_sky_zenith],
            "mid": [round(float(c), 4) for c in scene.ib_biome_sky_mid],
            "horizon": [round(float(c), 4) for c in scene.ib_biome_sky_horizon],
            "mieScale": round(float(scene.ib_biome_mie_scale), 3),
        },
        "clouds": {
            "cirrusAlpha": round(float(scene.ib_biome_cirrus_alpha), 3),
            "shadowAltitude": round(float(scene.ib_biome_cloud_alt), 1),
        },
        "water": {
            "baseColor": _rgb01_to_hex(scene.ib_biome_water_color),
            "riverMix": round(float(scene.ib_biome_river_mix), 3),
            "swellHeight": round(float(scene.ib_biome_swell_height), 3),
            "swellFoam": round(float(scene.ib_biome_swell_foam), 3),
            "normalAmp": round(float(scene.ib_biome_normal_amp), 3),
            "mistDensity": round(float(scene.ib_biome_mist_density), 3),
            "mistColor": _rgb01_to_hex(scene.ib_biome_mist_color),
        },
        "surfacePalette": {
            "rock": _rgb01_to_hex(scene.ib_biome_pbr_rock),
            "canyonCliff": _rgb01_to_hex(scene.ib_biome_pbr_cliff),
        },
    }
    payload = {
        "biomeKey": key,
        "patch": patch,
        "reBakePmrem": False,
        "display": {
            "cloudMode": int(getattr(scene, "ib_biome_cloud_mode", "2")),
            "shadowMode": int(getattr(scene, "ib_biome_shadow_mode", "1")),
            "shadowStrength": round(float(getattr(scene, "ib_biome_shadow_strength", 0.72)), 3),
        },
    }
    if include_sector and getattr(scene, "ib_biome_sync_sector", True) and key in SECTOR_BY_BIOME:
        payload["syncSector"] = SECTOR_BY_BIOME[key]
    return payload


def push_biome_patch_live(scene, client, force=False, include_sector=False):
    """Throttled (<16 ms) live push of `biome.patch` over the Studio WebSocket bridge."""
    global _last_push_ts
    sun_obj = bpy.data.objects.get(SUN_OBJ_NAME)
    if sun_obj is not None:
        sun_obj.data.energy = float(scene.ib_biome_sun_intensity)
        sun_obj.data.color = tuple(float(c) for c in scene.ib_biome_sun_color)
    _sync_blender_world_preview(scene)
    if bpy.data.objects.get(WATER_PLANE_NAME) is not None:
        _update_water_preview_image(scene)
    if client is None or not client.is_connected():
        return False
    now = time.monotonic()
    if not force and (now - _last_push_ts) < 0.014:
        return False
    _last_push_ts = now
    payload = build_biome_patch_from_scene(scene, include_sector=include_sector)
    client.send_message("biome.patch", payload)
    return True


def sync_sun_lamp_live(scene, client):
    """Detects live `IB_Studio_Sun` orientation edits in Blender Viewport and pushes `sunDir` (<16 ms)."""
    global _last_sun_dir
    if not getattr(scene, "ib_biome_live_sync", False):
        return False
    sun_obj = bpy.data.objects.get(SUN_OBJ_NAME)
    if sun_obj is None or client is None or not client.is_connected():
        return False
    sun_dir = tuple(round(v, 4) for v in blender_sun_dir_to_three(sun_obj))
    if _last_sun_dir is None:
        _last_sun_dir = sun_dir
        return False
    if sun_dir != _last_sun_dir:
        _last_sun_dir = sun_dir
        client.send_message(
            "biome.patch",
            {
                "biomeKey": getattr(scene, "ib_biome_key", "ocean"),
                "patch": {"lighting": {"sunDir": list(sun_dir)}},
            },
        )
        return True
    return False


def _on_biome_prop_changed(_self, context):
    if _suppress_live_push:
        return
    scene = getattr(context, "scene", None)
    if scene is None:
        return
    _sync_blender_world_preview(scene)
    if not getattr(scene, "ib_biome_live_sync", False):
        return
    from . import get_client

    push_biome_patch_live(scene, get_client(), force=False)


def _on_display_prop_changed(_self, context):
    if _suppress_live_push:
        return
    scene = getattr(context, "scene", None)
    if scene is None:
        return
    from . import get_client

    client = get_client()
    if client is None or not client.is_connected():
        return
    client.send_message(
        "biome.patch",
        {
            "biomeKey": getattr(scene, "ib_biome_key", "ocean"),
            "display": {
                "cloudMode": int(getattr(scene, "ib_biome_cloud_mode", "2")),
                "shadowMode": int(getattr(scene, "ib_biome_shadow_mode", "1")),
                "shadowStrength": round(float(getattr(scene, "ib_biome_shadow_strength", 0.72)), 3),
            },
        },
    )


def load_biome_json_into_scene(scene, biome_key, repo_root):
    """Loads `assets/studio/biomes/<biome_key>.json` into Blender sliders, Sun lamp & 3D preview."""
    global _suppress_live_push, _last_sun_dir
    path = resolve_confined_biome_json(repo_root, biome_key)
    if path is None or not os.path.isfile(path):
        return False, f"Missing or invalid biome: {biome_key}"
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    lig = doc.get("lighting", {})
    sky = doc.get("sky", {})
    pano = sky.get("pano", {})
    cld = doc.get("clouds", {})
    wat = doc.get("water", {})
    mist = wat.get("mist", {})
    pal = doc.get("surfacePalette", {})
    _suppress_live_push = True
    try:
        scene.ib_biome_fog_color = _hex_to_rgb01(lig.get("fog", 0x98A6BE))
        scene.ib_biome_sun_color = _hex_to_rgb01(lig.get("sun", 0xFFCF94))
        scene.ib_biome_hemi_sky = _hex_to_rgb01(lig.get("hemiSky", 0x8BB6E0))
        scene.ib_biome_hemi_ground = _hex_to_rgb01(lig.get("hemiGround", 0x223A4E))
        scene.ib_biome_sun_intensity = float(lig.get("sunIntensity", 2.4))
        scene.ib_biome_hemi_intensity = float(lig.get("hemiIntensity", 0.55))
        scene.ib_biome_fog_near = float(lig.get("fogNear", 95.0))
        scene.ib_biome_fog_far = float(lig.get("fogFar", 315.0))
        scene.ib_biome_sky_zenith = tuple(float(c) for c in pano.get("zenith", [0.008, 0.085, 0.38]))
        scene.ib_biome_sky_mid = tuple(float(c) for c in pano.get("mid", [0.035, 0.24, 0.64]))
        scene.ib_biome_sky_horizon = tuple(float(c) for c in pano.get("horizon", [0.24, 0.5, 0.74]))
        scene.ib_biome_mie_scale = float(pano.get("mieScale", 0.2))
        scene.ib_biome_cirrus_alpha = float(cld.get("cirrusAlpha", 0.34))
        scene.ib_biome_cloud_alt = float(cld.get("shadowAltitude", 95.0))
        scene.ib_biome_water_color = _hex_to_rgb01(wat.get("baseColor", 0x214B66))
        scene.ib_biome_river_mix = float(wat.get("riverMix", 0.0))
        scene.ib_biome_swell_height = 1.0
        scene.ib_biome_swell_foam = 1.0
        scene.ib_biome_normal_amp = float(wat.get("normalAmp", 0.46))
        scene.ib_biome_mist_density = float(mist.get("density", 0.0))
        scene.ib_biome_mist_color = _hex_to_rgb01(mist.get("color", 0xD4E6D8))
        scene.ib_biome_pbr_rock = _hex_to_rgb01(pal.get("rock", 0x9AA4AF))
        scene.ib_biome_pbr_cliff = _hex_to_rgb01(pal.get("canyonCliff", 0xC26E42))
    finally:
        _suppress_live_push = False
    sun_dir = lig.get("sunDir") or [0.4915, 0.3128, -0.8127]
    sun_obj = ensure_studio_sun_lamp(
        scene, sun_dir=sun_dir, sun_hex=lig.get("sun", 0xFFCF94), energy=lig.get("sunIntensity", 2.4)
    )
    _last_sun_dir = tuple(round(v, 4) for v in blender_sun_dir_to_three(sun_obj))
    _sync_blender_world_preview(scene)
    ensure_biome_preview_stage(scene)
    _enable_material_world_preview()
    return True, f"Loaded {biome_key}.json"


def _ensure_landwater_collection(scene):
    col = bpy.data.collections.get(LW_COLLECTION_NAME)
    if col is None:
        col = bpy.data.collections.new(LW_COLLECTION_NAME)
        scene.collection.children.link(col)
    return col


def create_land_water_guides(scene):
    """Creates editable Blender Bezier river channel & islet mesh guides for Terres+Eaux LUT."""
    col = _ensure_landwater_collection(scene)
    floor_z = 14.0 if getattr(scene, "ib_biome_key", "ocean") == "amazon" else 0.0
    curve_obj = bpy.data.objects.get(RIVER_CURVE_NAME)
    if curve_obj is None:
        cdata = bpy.data.curves.new(name=RIVER_CURVE_NAME, type="CURVE")
        cdata.dimensions = "3D"
        cdata.bevel_depth = 2.0
        spline = cdata.splines.new("BEZIER")
        pts = [
            (0.0, 0.0, floor_z),
            (18.0, 90.0, floor_z),
            (-16.0, 180.0, floor_z),
            (12.0, 270.0, floor_z),
            (0.0, 310.0, floor_z),
        ]
        spline.bezier_points.add(len(pts) - 1)
        for i, co in enumerate(pts):
            bp = spline.bezier_points[i]
            bp.co = co
            bp.handle_left_type = "AUTO"
            bp.handle_right_type = "AUTO"
        curve_obj = bpy.data.objects.new(RIVER_CURVE_NAME, cdata)
        col.objects.link(curve_obj)

    islet_obj = bpy.data.objects.get(ISLET_MESH_NAME)
    if islet_obj is None:
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=16, radius=9.0, depth=4.0, location=(2.0, 110.0, floor_z + 2.0)
        )
        islet_obj = bpy.context.active_object
        islet_obj.name = ISLET_MESH_NAME
        for c in list(islet_obj.users_collection):
            c.objects.unlink(islet_obj)
        col.objects.link(islet_obj)
    return curve_obj, islet_obj


def _sample_bezier_polyline(curve_obj, samples_per_seg=16):
    if curve_obj is None or curve_obj.type != "CURVE" or not curve_obj.data.splines:
        return []
    mat = curve_obj.matrix_world
    pts = []
    for sp in curve_obj.data.splines:
        if sp.type == "BEZIER" and len(sp.bezier_points) >= 2:
            bps = sp.bezier_points
            for i in range(len(bps) - 1):
                p0 = mat @ bps[i].co
                p1 = mat @ bps[i].handle_right
                p2 = mat @ bps[i + 1].handle_left
                p3 = mat @ bps[i + 1].co
                for s in range(samples_per_seg):
                    t = s / float(samples_per_seg)
                    mt = 1.0 - t
                    p = (mt**3) * p0 + 3.0 * (mt**2) * t * p1 + 3.0 * mt * (t**2) * p2 + (t**3) * p3
                    pts.append((float(p.x), float(-p.y)))
            last = mat @ bps[-1].co
            pts.append((float(last.x), float(-last.y)))
        elif sp.type == "POLY" and len(sp.points) >= 2:
            for pt in sp.points:
                w = mat @ pt.co.xyz
                pts.append((float(w.x), float(-w.y)))
    return pts


def _collect_islet_circles(col):
    circles = []
    if col is None:
        return circles
    for obj in col.objects:
        if obj.type != "MESH" or obj.name.startswith("IB_River"):
            continue
        bb = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
        xs = [p.x for p in bb]
        zs = [-p.y for p in bb]
        cx = 0.5 * (min(xs) + max(xs))
        cz = 0.5 * (min(zs) + max(zs))
        rad = max(2.0, 0.5 * max(max(xs) - min(xs), max(zs) - min(zs)))
        circles.append((cx, cz, rad))
    return circles


def compile_land_water_lut_from_scene(scene, width=LUT_W, height=LUT_H):
    """Compiles Blender `IB_LandWater_Guides` river curves & islets into a 128x256 R8 Land+Water LUT."""
    col = bpy.data.collections.get(LW_COLLECTION_NAME)
    river_half_w = max(4.0, float(getattr(scene, "ib_biome_river_half_width", 18.0)))
    curves = [o for o in (col.objects if col else []) if o.type == "CURVE"]
    polylines = [_sample_bezier_polyline(c) for c in curves]
    polylines = [pl for pl in polylines if len(pl) >= 2]
    islets = _collect_islet_circles(col)

    buf = bytearray(width * height)
    water_count = 0
    for iy in range(height):
        z_world = LUT_MIN_Z + (iy / max(1, height - 1)) * LUT_SPAN_Z
        for ix in range(width):
            x = LUT_MIN_X + (ix / max(1, width - 1)) * (LUT_MAX_X - LUT_MIN_X)
            if polylines:
                min_d = 1e9
                for pl in polylines:
                    for px, pz in pl:
                        d = math.hypot(x - px, z_world - pz)
                        if d < min_d:
                            min_d = d
                t = max(0.0, min(1.0, (min_d - (river_half_w - 2.0)) / 5.0))
                water = 1.0 - (t * t * (3.0 - 2.0 * t))
            else:
                water = 1.0
            for cx, cz, rad in islets:
                d_isl = math.hypot(x - cx, z_world - cz)
                if d_isl < rad + 2.5:
                    ti = max(0.0, min(1.0, (d_isl - (rad - 1.5)) / 4.0))
                    water = min(water, ti * ti * (3.0 - 2.0 * ti))
            v = max(0, min(255, int(round(water * 255.0))))
            buf[iy * width + ix] = v
            if v >= 128:
                water_count += 1
    return {
        "width": width,
        "height": height,
        "minX": LUT_MIN_X,
        "maxX": LUT_MAX_X,
        "minZ": LUT_MIN_Z,
        "spanZ": LUT_SPAN_Z,
        "dataBase64": base64.b64encode(bytes(buf)).decode("ascii"),
        "rawBytes": bytes(buf),
        "waterPct": round(100.0 * water_count / max(1, width * height), 2),
    }


compile_land_water_lut = compile_land_water_lut_from_scene


def _select_and_load_biome(context, biome_key):
    scene = context.scene
    scene.ib_biome_key = biome_key
    ok, msg = load_biome_json_into_scene(scene, biome_key, _get_repo_root(context))
    scene.ib_biome_status = msg
    if ok:
        from . import get_client

        push_biome_patch_live(scene, get_client(), force=True, include_sector=True)
    return ok, msg


class IB_OT_BiomeSelect(bpy.types.Operator):
    bl_idname = "ib_studio.biome_select"
    bl_label = "Select Biome"
    bl_description = (
        "1-click switch to Ocean (S1), Red Canyon (S2), or Guiana Amazon (S3) in Blender & WebGL2"
    )

    biome_key: StringProperty(name="Biome Key", default="ocean")

    def execute(self, context):
        ok, msg = _select_and_load_biome(context, self.biome_key)
        self.report({"INFO" if ok else "WARNING"}, msg)
        return {"FINISHED" if ok else "CANCELLED"}


class IB_OT_BiomeLoad(bpy.types.Operator):
    bl_idname = "ib_studio.biome_load"
    bl_label = "Load Biome JSON"
    bl_description = "Load selected biome JSON into Blender sliders, Sun lamp & 3D preview"

    def execute(self, context):
        ok, msg = _select_and_load_biome(context, context.scene.ib_biome_key)
        self.report({"INFO" if ok else "WARNING"}, msg)
        return {"FINISHED" if ok else "CANCELLED"}


class IB_OT_BiomeReset(bpy.types.Operator):
    bl_idname = "ib_studio.biome_reset"
    bl_label = "Reset Biome"
    bl_description = (
        "Reset active biome to canonical JSON defaults (restores canonical Sun & pre-baked shadows)"
    )

    def execute(self, context):
        scene = context.scene
        ok, msg = load_biome_json_into_scene(scene, scene.ib_biome_key, _get_repo_root(context))
        from . import get_client

        client = get_client()
        if client and client.is_connected():
            key = scene.ib_biome_key
            payload = {"biomeKey": key, "reset": True}
            if getattr(scene, "ib_biome_sync_sector", True) and key in SECTOR_BY_BIOME:
                payload["syncSector"] = SECTOR_BY_BIOME[key]
            client.send_message("biome.patch", payload)
        scene.ib_biome_status = f"Reset {scene.ib_biome_key} (canonical)" if ok else msg
        self.report({"INFO"}, scene.ib_biome_status)
        return {"FINISHED"}


class IB_OT_BiomePush(bpy.types.Operator):
    bl_idname = "ib_studio.biome_push"
    bl_label = "Push Biome Live"
    bl_description = "Push current biome sliders & Sun lamp live to Iron Bastion WebGL2 (<16 ms)"

    def execute(self, context):
        from . import get_client

        client = get_client()
        if client is None or not client.is_connected():
            self.report({"WARNING"}, "Not connected to Studio Bridge")
            return {"CANCELLED"}
        push_biome_patch_live(context.scene, client, force=True, include_sector=False)
        context.scene.ib_biome_status = f"Pushed {context.scene.ib_biome_key} live"
        return {"FINISHED"}


class IB_OT_BiomeSave(bpy.types.Operator):
    bl_idname = "ib_studio.biome_save"
    bl_label = "Save Biome JSON"
    bl_description = "Save current biome sliders & Sun lamp into assets/studio/biomes/<key>.json"

    def execute(self, context):
        root = _get_repo_root(context)
        key = context.scene.ib_biome_key
        path = resolve_confined_biome_json(root, key)
        if path is None or not os.path.isfile(path):
            self.report({"WARNING"}, f"Invalid or missing biome file: {key}")
            return {"CANCELLED"}
        with open(path, encoding="utf-8") as fh:
            doc = json.load(fh)
        payload = build_biome_patch_from_scene(context.scene)["patch"]
        doc["lighting"].update(payload["lighting"])
        pano = doc.setdefault("sky", {}).setdefault("pano", {})
        proc = doc["sky"].get("proc")
        for k in ("zenith", "mid", "horizon", "mieScale"):
            pano[k] = payload["sky"][k]
            if isinstance(proc, dict):
                proc[k] = payload["sky"][k]
        doc["clouds"].update(payload["clouds"])
        doc["water"]["baseColor"] = payload["water"]["baseColor"]
        doc["water"]["riverMix"] = payload["water"]["riverMix"]
        doc["water"]["normalAmp"] = payload["water"]["normalAmp"]
        doc["water"]["mist"]["density"] = payload["water"]["mistDensity"]
        doc["water"]["mist"]["color"] = payload["water"]["mistColor"]
        doc.setdefault("surfacePalette", {}).update(payload["surfacePalette"])
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=2)
            fh.write("\n")
        context.scene.ib_biome_status = f"Saved {key}.json"
        self.report({"INFO"}, f"Saved {path}")
        return {"FINISHED"}


class IB_OT_BiomeCreateLandWater(bpy.types.Operator):
    bl_idname = "ib_studio.biome_create_landwater"
    bl_label = "Create Land+Water Guides"
    bl_description = "Create editable Bezier river channel & islet mesh guides in IB_LandWater_Guides"

    def execute(self, context):
        curve_obj, islet_obj = create_land_water_guides(context.scene)
        context.scene.ib_biome_status = f"Guides ready ({curve_obj.name}, {islet_obj.name})"
        return {"FINISHED"}


class IB_OT_BiomeCompileLut(bpy.types.Operator):
    bl_idname = "ib_studio.biome_compile_lut"
    bl_label = "Compile & Push Land+Water LUT"
    bl_description = "Compile Blender river/islet guides into R8 128x256 LUT & preview in Blender + WebGL2"

    def execute(self, context):
        lut = compile_land_water_lut_from_scene(context.scene)
        ensure_biome_preview_stage(context.scene, lut_bytes=lut["rawBytes"])
        from . import get_client

        client = get_client()
        if client and client.is_connected():
            client.send_message(
                "biome.patch",
                {
                    "biomeKey": context.scene.ib_biome_key,
                    "patch": {
                        "water": {
                            "landWaterLut": {
                                "width": lut["width"],
                                "height": lut["height"],
                                "minX": lut["minX"],
                                "maxX": lut["maxX"],
                                "minZ": lut["minZ"],
                                "spanZ": lut["spanZ"],
                                "dataBase64": lut["dataBase64"],
                            }
                        }
                    },
                },
            )
        context.scene.ib_biome_status = f"LUT {lut['width']}x{lut['height']} ({lut['waterPct']}% water)"
        self.report({"INFO"}, context.scene.ib_biome_status)
        return {"FINISHED"}


class IB_OT_BiomeBakePano(bpy.types.Operator):
    bl_idname = "ib_studio.biome_bake_pano"
    bl_label = "Bake 360° Pano + GI"
    bl_description = "Run 360° horizon & cloud Cycles baker for active biome"

    def execute(self, context):
        root = _get_repo_root(context)
        script = os.path.join(root, "scripts", "blender", "bake_biome_pano.py")
        if not os.path.isfile(script):
            self.report({"WARNING"}, f"Missing baker script: {script}")
            return {"CANCELLED"}
        key = context.scene.ib_biome_key
        if resolve_confined_biome_json(root, key) is None:
            self.report({"WARNING"}, f"Invalid biome key: {key}")
            return {"CANCELLED"}
        blender_bin = getattr(bpy.app, "binary_path", "") or sys.executable
        res = subprocess.run(
            [
                blender_bin,
                "--background",
                "--factory-startup",
                "--python-exit-code",
                "1",
                "--python",
                script,
                "--",
                "--biome",
                key,
                "--root",
                root,
                "--samples",
                "4",
            ],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode != 0:
            context.scene.ib_biome_status = f"Bake ERR ({res.returncode})"
            self.report({"ERROR"}, res.stderr[-200:] if res.stderr else "Bake failed")
            return {"CANCELLED"}
        context.scene.ib_biome_status = f"Baked 360° {key} Cycles PNG"
        self.report({"INFO"}, context.scene.ib_biome_status)
        return {"FINISHED"}


def draw_biome_studio_panel(layout, context, connected):
    scene = context.scene
    box = layout.box()
    hdr = box.row(align=True)
    hdr.label(text="Biome Studio (S1–S3)", icon="WORLD_DATA")
    hdr.label(text="LIVE" if connected else "OFFLINE", icon="CHECKMARK" if connected else "ERROR")

    # Labo-style 1-click sector biome switch
    sw = box.row(align=True)
    cur = getattr(scene, "ib_biome_key", "ocean")
    for key, label in (("ocean", "S1 Ocean"), ("canyon", "S2 Canyon"), ("amazon", "S3 Amazon")):
        op = sw.operator("ib_studio.biome_select", text=label, depress=(cur == key))
        op.biome_key = key

    act = box.row(align=True)
    act.operator("ib_studio.biome_save", text="Save JSON", icon="FILE_TICK")
    act.operator("ib_studio.biome_reset", text="Reset", icon="LOOP_BACK")
    if connected:
        act.operator("ib_studio.biome_push", text="Push", icon="EXPORT")

    togs = box.row(align=True)
    togs.prop(scene, "ib_biome_live_sync", text="Live <16ms")
    togs.prop(scene, "ib_biome_sync_sector", text="Sync Sector")

    # Labo-ISO display controls (Nuages 360° & Ombres Statiques)
    disp = box.box()
    d1 = disp.row(align=True)
    d1.prop(scene, "ib_biome_cloud_mode", text="Clouds")
    d2 = disp.row(align=True)
    d2.prop(scene, "ib_biome_shadow_mode", text="Shadows")
    d2.prop(scene, "ib_biome_shadow_strength", text="Contrast")

    sub = box.box()
    sub.label(text="Sky, Sun & Fog", icon="LIGHT_SUN")
    r1 = sub.row(align=True)
    r1.prop(scene, "ib_biome_sky_zenith", text="Zen")
    r1.prop(scene, "ib_biome_sky_mid", text="Mid")
    r1.prop(scene, "ib_biome_sky_horizon", text="Hor")
    r2 = sub.row(align=True)
    r2.prop(scene, "ib_biome_sun_color", text="Sun")
    r2.prop(scene, "ib_biome_sun_intensity", text="Pwr")
    r2.prop(scene, "ib_biome_fog_color", text="Fog")
    r3 = sub.row(align=True)
    r3.prop(scene, "ib_biome_fog_near", text="Near")
    r3.prop(scene, "ib_biome_fog_far", text="Far")
    r3.prop(scene, "ib_biome_mie_scale", text="Mie")

    wat_b = box.box()
    wat_b.label(text="Water, Swell & Terres+Eaux", icon="MOD_WAVE")
    w1 = wat_b.row(align=True)
    w1.prop(scene, "ib_biome_water_color", text="Water")
    w1.prop(scene, "ib_biome_swell_height", text="Swell")
    w1.prop(scene, "ib_biome_swell_foam", text="Foam")
    w2 = wat_b.row(align=True)
    w2.prop(scene, "ib_biome_mist_density", text="Mist")
    w2.prop(scene, "ib_biome_river_half_width", text="River HW")
    w3 = wat_b.row(align=True)
    w3.operator("ib_studio.biome_create_landwater", text="Guides", icon="CURVE_BEZCURVE")
    w3.operator("ib_studio.biome_compile_lut", text="LUT Push", icon="TEXTURE")

    pbr_b = box.box()
    p1 = pbr_b.row(align=True)
    p1.prop(scene, "ib_biome_pbr_rock", text="Rock")
    p1.prop(scene, "ib_biome_pbr_cliff", text="Cliff")

    if getattr(scene, "ib_biome_status", ""):
        box.label(text=scene.ib_biome_status, icon="INFO")


class IB_PT_BiomeStudio(bpy.types.Panel):
    bl_label = "Biome Studio (S1–S3)"
    bl_idname = "IB_PT_biome_studio"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Iron Bastion"
    bl_order = 1

    def draw(self, context):
        from . import get_client

        client = get_client()
        connected = bool(client and client.is_connected())
        draw_biome_studio_panel(self.layout, context, connected)


CLASSES = (
    IB_OT_BiomeSelect,
    IB_OT_BiomeLoad,
    IB_OT_BiomeReset,
    IB_OT_BiomePush,
    IB_OT_BiomeSave,
    IB_OT_BiomeCreateLandWater,
    IB_OT_BiomeCompileLut,
    IB_OT_BiomeBakePano,
    IB_PT_BiomeStudio,
)


def register_props():
    bpy.types.Scene.ib_biome_key = EnumProperty(name="Biome", items=_list_biome_items)
    bpy.types.Scene.ib_biome_live_sync = BoolProperty(name="Live Biome Sync", default=True)
    bpy.types.Scene.ib_biome_sync_sector = BoolProperty(name="Sync Game Sector", default=True)
    bpy.types.Scene.ib_biome_status = StringProperty(name="Biome Status", default="")
    bpy.types.Scene.ib_biome_cloud_mode = EnumProperty(
        name="Clouds",
        items=[
            ("0", "Legacy 2D", "Procedural 2D"),
            ("1", "Pano 2.5D", "360° Pano"),
            ("2", "Ultra", "Pano + Cirrus"),
        ],
        default="2",
        update=_on_display_prop_changed,
    )
    bpy.types.Scene.ib_biome_shadow_mode = EnumProperty(
        name="Shadows",
        items=[
            ("0", "Off", "Static Shadows Off"),
            ("1", "On (PCF)", "Static Shadows PCF"),
            ("2", "Debug", "Shadow Mask"),
        ],
        default="1",
        update=_on_display_prop_changed,
    )
    bpy.types.Scene.ib_biome_shadow_strength = FloatProperty(
        name="Shadow Contrast", min=0.0, max=1.0, default=0.72, update=_on_display_prop_changed
    )
    bpy.types.Scene.ib_biome_fog_color = FloatVectorProperty(
        name="Fog",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.596, 0.651, 0.745),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_sun_color = FloatVectorProperty(
        name="Sun",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(1.0, 0.812, 0.58),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_hemi_sky = FloatVectorProperty(
        name="Hemi Sky",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.545, 0.714, 0.878),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_hemi_ground = FloatVectorProperty(
        name="Hemi Ground",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.133, 0.227, 0.306),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_sun_intensity = FloatProperty(
        name="Sun Intensity", min=0.0, max=10.0, default=2.4, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_hemi_intensity = FloatProperty(
        name="Hemi Intensity", min=0.0, max=5.0, default=0.55, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_fog_near = FloatProperty(
        name="Fog Near", min=5.0, max=400.0, default=95.0, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_fog_far = FloatProperty(
        name="Fog Far", min=30.0, max=900.0, default=315.0, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_sky_zenith = FloatVectorProperty(
        name="Sky Zenith",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.008, 0.085, 0.38),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_sky_mid = FloatVectorProperty(
        name="Sky Mid",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.035, 0.24, 0.64),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_sky_horizon = FloatVectorProperty(
        name="Sky Horizon",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.24, 0.5, 0.74),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_mie_scale = FloatProperty(
        name="Mie Scale", min=0.0, max=3.0, default=0.2, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_cirrus_alpha = FloatProperty(
        name="Cirrus Alpha", min=0.0, max=1.2, default=0.34, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_cloud_alt = FloatProperty(
        name="Cloud Alt", min=20.0, max=350.0, default=95.0, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_water_color = FloatVectorProperty(
        name="Water Base",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.129, 0.294, 0.4),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_river_mix = FloatProperty(
        name="River Mix", min=0.0, max=1.0, default=0.0, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_swell_height = FloatProperty(
        name="Swell Height", min=0.0, max=2.0, default=1.0, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_swell_foam = FloatProperty(
        name="Swell Foam", min=0.0, max=2.0, default=1.0, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_normal_amp = FloatProperty(
        name="Normal Amp", min=0.0, max=1.5, default=0.46, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_mist_density = FloatProperty(
        name="Mist Density", min=0.0, max=1.0, default=0.0, update=_on_biome_prop_changed
    )
    bpy.types.Scene.ib_biome_mist_color = FloatVectorProperty(
        name="Mist Color",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.831, 0.902, 0.847),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_river_half_width = FloatProperty(
        name="River Half-Width (m)", min=4.0, max=60.0, default=18.0
    )
    bpy.types.Scene.ib_biome_pbr_rock = FloatVectorProperty(
        name="PBR Rock",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.604, 0.643, 0.686),
        update=_on_biome_prop_changed,
    )
    bpy.types.Scene.ib_biome_pbr_cliff = FloatVectorProperty(
        name="PBR Cliff",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.761, 0.431, 0.259),
        update=_on_biome_prop_changed,
    )


_PROP_NAMES = (
    "ib_biome_key",
    "ib_biome_live_sync",
    "ib_biome_sync_sector",
    "ib_biome_status",
    "ib_biome_cloud_mode",
    "ib_biome_shadow_mode",
    "ib_biome_shadow_strength",
    "ib_biome_fog_color",
    "ib_biome_sun_color",
    "ib_biome_hemi_sky",
    "ib_biome_hemi_ground",
    "ib_biome_sun_intensity",
    "ib_biome_hemi_intensity",
    "ib_biome_fog_near",
    "ib_biome_fog_far",
    "ib_biome_sky_zenith",
    "ib_biome_sky_mid",
    "ib_biome_sky_horizon",
    "ib_biome_mie_scale",
    "ib_biome_cirrus_alpha",
    "ib_biome_cloud_alt",
    "ib_biome_water_color",
    "ib_biome_river_mix",
    "ib_biome_swell_height",
    "ib_biome_swell_foam",
    "ib_biome_normal_amp",
    "ib_biome_mist_density",
    "ib_biome_mist_color",
    "ib_biome_river_half_width",
    "ib_biome_pbr_rock",
    "ib_biome_pbr_cliff",
)


def unregister_props():
    for name in _PROP_NAMES:
        if hasattr(bpy.types.Scene, name):
            delattr(bpy.types.Scene, name)
