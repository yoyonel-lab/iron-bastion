"""80% ISO Blender 5.3.0 Biome Preview Stage (World 360° Clouds + Sun Disc, Rippled Water, Labo S1-S3 Stage).

Zero GLSL transpilation: reuses existing repo assets (`assets/clouds/sky-clouds-pano.webp` and linked
`assets-src/blender/{ships,scenery}/*.blend` PBR collections) so the Blender viewport matches
`/labo/biomes-et-shaders` framing, sun direction, clouds, water sheen, and shadows out of the box.
"""

import contextlib
import math
import os

import bpy
from mathutils import Vector

# Exact canonical SUN_DIR from `src/core/math.js`: normalize(-0.58, 0.3184, -0.79)
CANONICAL_SUN_DIR = (-0.56299, 0.30906, -0.76683)

PREVIEW_COL_NAME = "IB_Biome_Preview"
LABO_STAGE_COL_NAME = "IB_Biome_LaboStage"
WATER_PLANE_NAME = "IB_Biome_WaterFloor"
CORRIDOR_RAILS_NAME = "IB_Corridor_Rails"
LW_PREVIEW_IMG_NAME = "IB_LandWater_Preview"
CLOUD_PANO_IMG_NAME = "IB_SkyCloudsPano"
LABO_CAM_NAME = "IB_Labo_Cam"

LUT_W = 128
LUT_H = 256
LUT_MIN_X = -120.0
LUT_MAX_X = 120.0
LUT_MIN_Z = -310.0
LUT_SPAN_Z = 360.0

CLOUD_PANO_REL = os.path.join("assets", "clouds", "sky-clouds-pano.webp")
S3_PARALLAX_REL = os.path.join("assets", "textures", "parallax_s3_atlas.webp")
S3_GORGE_REL = os.path.join("assets", "textures", "gorge_s3_backdrop.webp")
S3_FOLIAGE_REL = os.path.join("assets", "textures", "foliage_s3_atlas.webp")

S3_PARALLAX_IMG_NAME = "IB_S3_ParallaxAtlas"
S3_GORGE_IMG_NAME = "IB_S3_GorgeBackdrop"
S3_FOLIAGE_IMG_NAME = "IB_S3_FoliageAtlas"

# Exact BIOME_PARALLAX_SPECS[3].belts from src/graphics/parallaxCurtains.js
# (countPerSide, xMin, xMax, wMin, wMax, hMin, hMax, yBase, tiles)
S3_PARALLAX_BELTS = (
    (22, 42.0, 55.0, 22.0, 32.0, 18.0, 32.0, -1.4, (5, 7, 4, 6, 5, 1, 7)),
    (18, 55.0, 74.0, 26.0, 38.0, 28.0, 44.0, -1.2, (4, 2, 6, 0, 1, 4, 3)),
    (16, 74.0, 96.0, 34.0, 48.0, 40.0, 58.0, -1.4, (0, 2, 3, 4, 0, 6, 2)),
    (14, 96.0, 124.0, 42.0, 60.0, 52.0, 72.0, -1.8, (3, 0, 2, 4, 3, 0)),
)

# Exact ThreeBiomeViewer.vue placements converted Three (x, y, z) -> Blender (x, -z, y)
ARWING_SPEC = ("assets-src/blender/ships/arwing_mk4.blend", "IB_arwing_mk4", 0.68, 3.0)

LABO_SCENERY_SPECS = {
    "ocean": (
        (
            "assets-src/blender/scenery/oilrig.blend",
            "IB_oilrig",
            ((0.0, 26.0, 1.32), (-12.0, 146.0, 1.32), (10.0, 266.0, 1.32)),
        ),
        (
            "assets-src/blender/scenery/sea_stack.blend",
            "IB_sea_stack",
            ((-32.0, 42.0, 1.38), (34.0, 96.0, 1.38), (-34.0, 200.0, 1.38)),
        ),
    ),
    "canyon": (
        (
            "assets-src/blender/scenery/canyon_bridge.blend",
            "IB_canyon_bridge",
            ((0.0, 32.0, 1.0), (0.0, 208.0, 1.0)),
        ),
        (
            "assets-src/blender/scenery/canyon_cliff.blend",
            "IB_canyon_cliff",
            ((-42.0, 20.0, 1.4), (-42.0, 110.0, 1.4), (-42.0, 200.0, 1.4), (42.0, 60.0, 1.4)),
        ),
    ),
    "amazon": (
        (
            "assets-src/blender/scenery/jungle_arch.blend",
            "IB_jungle_arch",
            ((0.0, 30.0, 1.0), (0.0, 205.0, 1.0)),
        ),
        (
            "assets-src/blender/scenery/jungle_bank.blend",
            "IB_jungle_bank",
            ((-31.0, 22.0, 1.3), (-31.0, 96.0, 1.3), (-31.0, 176.0, 1.3), (31.0, 56.0, 1.3)),
        ),
    ),
}

CLOUD_TINT_BY_BIOME = {
    "ocean": (0.98, 0.99, 1.0, 1.0),
    "canyon": (1.0, 0.86, 0.74, 1.0),
    "amazon": (0.95, 0.99, 0.94, 1.0),
}


def get_biome_floor_z(biome_key):
    """Returns Blender Z water-plane elevation (`14.0 m` on S3 Amazon plateau, `0.0 m` on S1/S2)."""
    return 14.0 if biome_key == "amazon" else 0.0


def _ensure_collection(parent_col, name):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
    if col.name not in parent_col.children:
        parent_col.children.link(col)
    return col


def _load_cloud_pano_image(repo_root):
    img = bpy.data.images.get(CLOUD_PANO_IMG_NAME)
    if img is not None:
        return img
    pano_path = os.path.join(repo_root, CLOUD_PANO_REL)
    if not os.path.isfile(pano_path):
        return None
    img = bpy.data.images.load(pano_path, check_existing=True)
    img.name = CLOUD_PANO_IMG_NAME
    return img


def _build_world_nodes(nt, cloud_img):
    nt.nodes.clear()
    tc = nt.nodes.new("ShaderNodeTexCoord")
    norm_r = nt.nodes.new("ShaderNodeVectorMath")
    norm_r.operation = "NORMALIZE"
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Generated"], norm_r.inputs[0])
    nt.links.new(norm_r.outputs["Vector"], sep.inputs["Vector"])

    # 3-stop Sky Gradient (Horizon -> Mid -> Zenith)
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.name = "IB_Sky_Ramp"
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[1].position = 0.78
    ramp.color_ramp.elements.new(0.22)
    nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])

    # Live Sun Disc + Mie Halo aligned to IB_Studio_Sun
    sun_dir_n = nt.nodes.new("ShaderNodeCombineXYZ")
    sun_dir_n.name = "IB_World_SunDir"
    sun_dot = nt.nodes.new("ShaderNodeVectorMath")
    sun_dot.operation = "DOT_PRODUCT"
    nt.links.new(norm_r.outputs["Vector"], sun_dot.inputs[0])
    nt.links.new(sun_dir_n.outputs["Vector"], sun_dot.inputs[1])

    mie_rng = nt.nodes.new("ShaderNodeMapRange")
    mie_rng.clamp = True
    mie_rng.inputs["From Min"].default_value = 0.25
    mie_rng.inputs["From Max"].default_value = 1.0
    nt.links.new(sun_dot.outputs["Value"], mie_rng.inputs["Value"])
    mie_pow = nt.nodes.new("ShaderNodeMath")
    mie_pow.operation = "POWER"
    mie_pow.inputs[1].default_value = 10.0
    nt.links.new(mie_rng.outputs["Result"], mie_pow.inputs[0])
    mie_mul = nt.nodes.new("ShaderNodeMath")
    mie_mul.name = "IB_World_MieScale"
    mie_mul.operation = "MULTIPLY"
    mie_mul.inputs[1].default_value = 0.45
    nt.links.new(mie_pow.outputs["Value"], mie_mul.inputs[0])

    disc_rng = nt.nodes.new("ShaderNodeMapRange")
    disc_rng.clamp = True
    disc_rng.interpolation_type = "SMOOTHERSTEP"
    disc_rng.inputs["From Min"].default_value = 0.9985
    disc_rng.inputs["From Max"].default_value = 0.9994
    nt.links.new(sun_dot.outputs["Value"], disc_rng.inputs["Value"])
    disc_mul = nt.nodes.new("ShaderNodeMath")
    disc_mul.operation = "MULTIPLY"
    disc_mul.inputs[1].default_value = 8.0
    nt.links.new(disc_rng.outputs["Result"], disc_mul.inputs[0])

    sun_tot = nt.nodes.new("ShaderNodeMath")
    sun_tot.operation = "ADD"
    nt.links.new(mie_mul.outputs["Value"], sun_tot.inputs[0])
    nt.links.new(disc_mul.outputs["Value"], sun_tot.inputs[1])

    sun_col = nt.nodes.new("ShaderNodeRGB")
    sun_col.name = "IB_World_SunColor"
    sun_rgb = nt.nodes.new("ShaderNodeVectorMath")
    sun_rgb.operation = "SCALE"
    nt.links.new(sun_col.outputs["Color"], sun_rgb.inputs[0])
    nt.links.new(sun_tot.outputs["Value"], sun_rgb.inputs["Scale"])

    sky_sun = nt.nodes.new("ShaderNodeMix")
    sky_sun.data_type = "RGBA"
    sky_sun.blend_type = "ADD"
    sky_sun.inputs["Factor"].default_value = 1.0
    nt.links.new(ramp.outputs["Color"], sky_sun.inputs["A"])
    nt.links.new(sun_rgb.outputs["Vector"], sky_sun.inputs["B"])

    # 360° Photographic Cloud Band (top band v in [0.51..0.99] of sky-clouds-pano.webp)
    atan = nt.nodes.new("ShaderNodeMath")
    atan.operation = "ARCTAN2"
    nt.links.new(sep.outputs["Y"], atan.inputs[0])
    nt.links.new(sep.outputs["X"], atan.inputs[1])
    u_div = nt.nodes.new("ShaderNodeMath")
    u_div.operation = "DIVIDE"
    u_div.inputs[1].default_value = math.tau
    nt.links.new(atan.outputs["Value"], u_div.inputs[0])
    u_add = nt.nodes.new("ShaderNodeMath")
    u_add.operation = "ADD"
    u_add.inputs[1].default_value = 0.5
    nt.links.new(u_div.outputs["Value"], u_add.inputs[0])

    v_map = nt.nodes.new("ShaderNodeMapRange")
    v_map.clamp = True
    v_map.inputs["From Min"].default_value = 0.005
    v_map.inputs["From Max"].default_value = 0.40
    v_map.inputs["To Min"].default_value = 0.51
    v_map.inputs["To Max"].default_value = 0.99
    nt.links.new(sep.outputs["Z"], v_map.inputs["Value"])

    c_uv = nt.nodes.new("ShaderNodeCombineXYZ")
    nt.links.new(u_add.outputs["Value"], c_uv.inputs["X"])
    nt.links.new(v_map.outputs["Result"], c_uv.inputs["Y"])

    c_tex = nt.nodes.new("ShaderNodeTexImage")
    c_tex.name = "IB_World_CloudTex"
    c_tex.extension = "REPEAT"
    if cloud_img is not None:
        c_tex.image = cloud_img
    nt.links.new(c_uv.outputs["Vector"], c_tex.inputs["Vector"])

    # Horizon & zenith smooth fade mask so clouds never bleed below horizon or pinch overhead
    low_m = nt.nodes.new("ShaderNodeMapRange")
    low_m.clamp = True
    low_m.interpolation_type = "SMOOTHERSTEP"
    low_m.inputs["From Min"].default_value = 0.005
    low_m.inputs["From Max"].default_value = 0.045
    nt.links.new(sep.outputs["Z"], low_m.inputs["Value"])

    hi_m = nt.nodes.new("ShaderNodeMapRange")
    hi_m.clamp = True
    hi_m.interpolation_type = "SMOOTHERSTEP"
    hi_m.inputs["From Min"].default_value = 0.30
    hi_m.inputs["From Max"].default_value = 0.44
    hi_m.inputs["To Min"].default_value = 1.0
    hi_m.inputs["To Max"].default_value = 0.0
    nt.links.new(sep.outputs["Z"], hi_m.inputs["Value"])

    band_m = nt.nodes.new("ShaderNodeMath")
    band_m.operation = "MULTIPLY"
    nt.links.new(low_m.outputs["Result"], band_m.inputs[0])
    nt.links.new(hi_m.outputs["Result"], band_m.inputs[1])

    c_alpha = nt.nodes.new("ShaderNodeMath")
    c_alpha.operation = "MULTIPLY"
    nt.links.new(c_tex.outputs["Alpha"], c_alpha.inputs[0])
    nt.links.new(band_m.outputs["Value"], c_alpha.inputs[1])

    c_en = nt.nodes.new("ShaderNodeMath")
    c_en.name = "IB_World_CloudEnable"
    c_en.operation = "MULTIPLY"
    c_en.inputs[1].default_value = 0.92
    nt.links.new(c_alpha.outputs["Value"], c_en.inputs[0])

    c_tint = nt.nodes.new("ShaderNodeMix")
    c_tint.name = "IB_World_CloudTint"
    c_tint.data_type = "RGBA"
    c_tint.blend_type = "MULTIPLY"
    c_tint.inputs["Factor"].default_value = 1.0
    nt.links.new(c_tex.outputs["Color"], c_tint.inputs["A"])

    c_mix = nt.nodes.new("ShaderNodeMix")
    c_mix.name = "IB_Sky_CloudMix"
    c_mix.data_type = "RGBA"
    nt.links.new(c_en.outputs["Value"], c_mix.inputs["Factor"])
    nt.links.new(sky_sun.outputs["Result"], c_mix.inputs["A"])
    nt.links.new(c_tint.outputs["Result"], c_mix.inputs["B"])

    bg = nt.nodes.new("ShaderNodeBackground")
    bg.name = "IB_Sky_BG"
    bg.inputs["Strength"].default_value = 1.25
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(c_mix.outputs["Result"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def sync_biome_world_preview(scene, repo_root, sun_dir_three=None):
    """Updates Blender World 3-stop sky + 360° clouds pano + live Sun disc & AgX view."""
    world = scene.world
    if world is None:
        world = bpy.data.worlds.new("IB_Biome_World")
        scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    if nt is None:
        return
    cloud_img = _load_cloud_pano_image(repo_root)
    if nt.nodes.get("IB_Sky_CloudMix") is None:
        _build_world_nodes(nt, cloud_img)

    ramp = nt.nodes.get("IB_Sky_Ramp")
    if ramp is not None:
        hz, md, zn = scene.ib_biome_sky_horizon, scene.ib_biome_sky_mid, scene.ib_biome_sky_zenith
        els = ramp.color_ramp.elements
        els[0].color = (float(hz[0]), float(hz[1]), float(hz[2]), 1.0)
        if len(els) >= 3:
            els[1].color = (float(md[0]), float(md[1]), float(md[2]), 1.0)
            els[2].color = (float(zn[0]), float(zn[1]), float(zn[2]), 1.0)

    sd = sun_dir_three if sun_dir_three is not None else CANONICAL_SUN_DIR
    sd_node = nt.nodes.get("IB_World_SunDir")
    if sd_node is not None:
        vec = Vector((float(sd[0]), float(-sd[2]), float(sd[1])))
        if vec.length > 1e-6:
            vec.normalize()
        sd_node.inputs["X"].default_value = vec.x
        sd_node.inputs["Y"].default_value = vec.y
        sd_node.inputs["Z"].default_value = vec.z

    sc = nt.nodes.get("IB_World_SunColor")
    if sc is not None:
        s = scene.ib_biome_sun_color
        sc.outputs["Color"].default_value = (float(s[0]), float(s[1]), float(s[2]), 1.0)

    ms = nt.nodes.get("IB_World_MieScale")
    if ms is not None:
        ms.inputs[1].default_value = max(0.15, float(getattr(scene, "ib_biome_mie_scale", 0.2)) * 1.8)

    ct = nt.nodes.get("IB_World_CloudTex")
    if ct is not None and cloud_img is not None and ct.image != cloud_img:
        ct.image = cloud_img

    ce = nt.nodes.get("IB_World_CloudEnable")
    if ce is not None:
        cmode = getattr(scene, "ib_biome_cloud_mode", "2")
        ce.inputs[1].default_value = 0.0 if (cmode == "0" or cloud_img is None) else 0.92

    ctint = nt.nodes.get("IB_World_CloudTint")
    if ctint is not None:
        bkey = getattr(scene, "ib_biome_key", "ocean")
        ctint.inputs["B"].default_value = CLOUD_TINT_BY_BIOME.get(bkey, (0.98, 0.99, 1.0, 1.0))

    with contextlib.suppress(AttributeError, TypeError, ValueError):
        scene.view_settings.view_transform = "AgX"
    if hasattr(scene, "eevee") and hasattr(scene.eevee, "use_shadows"):
        scene.eevee.use_shadows = getattr(scene, "ib_biome_shadow_mode", "1") != "0"


def update_water_preview_image(scene, lut_bytes=None):
    """Generates/updates 128x256 RGBA water/land image (RGB=color, A=waterMask for glossy/bump)."""
    img = bpy.data.images.get(LW_PREVIEW_IMG_NAME)
    if img is None or img.size[0] != LUT_W or img.size[1] != LUT_H:
        if img is not None:
            bpy.data.images.remove(img)
        img = bpy.data.images.new(LW_PREVIEW_IMG_NAME, width=LUT_W, height=LUT_H, alpha=True)
    wr, wg, wb = [float(c) for c in scene.ib_biome_water_color]
    rmix = max(0.0, min(1.0, float(getattr(scene, "ib_biome_river_mix", 0.0))))
    if rmix > 0.001:
        # sRGB-encoded S2 Canyon warm amber river tint matching /labo/biomes-et-shaders
        wr = wr + (0.52 - wr) * rmix
        wg = wg + (0.42 - wg) * rmix
        wb = wb + (0.31 - wb) * rmix
    # sRGB-encoded S3 Guiana Amazon lush forest riverbank green matching /labo/biomes-et-shaders
    lr, lg, lb = (0.18, 0.44, 0.14)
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
            px[idx + 3] = wm
            idx += 4
    img.pixels.foreach_set(px)
    img.pack()
    return img


def _ensure_water_material(scene, img):
    mat = bpy.data.materials.get("IB_Biome_WaterPreviewMat")
    if mat is None:
        mat = bpy.data.materials.new("IB_Biome_WaterPreviewMat")
    mat.use_nodes = True
    nt = mat.node_tree
    if nt.nodes.get("IB_Water_Bump") is None:
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.name = "IB_Water_BSDF"
        bsdf.inputs["Specular IOR Level"].default_value = 0.85
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.name = "IB_Water_Tex"

        # Glossy on water (alpha=1 -> rough 0.11), matte on land/riverbanks (alpha=0 -> rough 0.88)
        r_map = nt.nodes.new("ShaderNodeMapRange")
        r_map.clamp = True
        r_map.inputs["To Min"].default_value = 0.88
        r_map.inputs["To Max"].default_value = 0.11
        nt.links.new(tex.outputs["Alpha"], r_map.inputs["Value"])
        nt.links.new(r_map.outputs["Result"], bsdf.inputs["Roughness"])

        # Dual-scale procedural ocean ripple bump masked strictly to water (alpha)
        tc = nt.nodes.new("ShaderNodeTexCoord")
        n1 = nt.nodes.new("ShaderNodeTexNoise")
        n1.inputs["Scale"].default_value = 0.24
        n1.inputs["Detail"].default_value = 6.0
        n1.inputs["Roughness"].default_value = 0.58
        n2 = nt.nodes.new("ShaderNodeTexNoise")
        n2.inputs["Scale"].default_value = 0.72
        n2.inputs["Detail"].default_value = 4.0
        n2.inputs["Roughness"].default_value = 0.52
        nt.links.new(tc.outputs["Object"], n1.inputs["Vector"])
        nt.links.new(tc.outputs["Object"], n2.inputs["Vector"])

        n_mix = nt.nodes.new("ShaderNodeMix")
        n_mix.data_type = "FLOAT"
        n_mix.inputs["Factor"].default_value = 0.42
        nt.links.new(n1.outputs["Fac"], n_mix.inputs["A"])
        nt.links.new(n2.outputs["Fac"], n_mix.inputs["B"])

        b_str = nt.nodes.new("ShaderNodeMath")
        b_str.name = "IB_Water_BumpGain"
        b_str.operation = "MULTIPLY"
        b_str.inputs[1].default_value = 0.42
        nt.links.new(tex.outputs["Alpha"], b_str.inputs[0])

        bump = nt.nodes.new("ShaderNodeBump")
        bump.name = "IB_Water_Bump"
        bump.inputs["Distance"].default_value = 0.65
        nt.links.new(b_str.outputs["Value"], bump.inputs["Strength"])
        nt.links.new(n_mix.outputs["Result"], bump.inputs["Height"])

        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_node = nt.nodes.get("IB_Water_Tex")
    if tex_node is not None:
        tex_node.image = img
    bg = nt.nodes.get("IB_Water_BumpGain")
    if bg is not None:
        amp = float(getattr(scene, "ib_biome_normal_amp", 0.46))
        bg.inputs[1].default_value = max(0.05, min(0.85, amp * 0.92))
    return mat


def _link_asset_collection(blend_path, col_name):
    existing = bpy.data.collections.get(col_name)
    if existing is not None:
        return existing
    if not os.path.isfile(blend_path):
        return None
    with bpy.data.libraries.load(blend_path, link=True) as (df, dt):
        if col_name in df.collections:
            dt.collections = [col_name]
    return bpy.data.collections.get(col_name)


def _clear_labo_stage_instances(stage_col):
    for obj in list(stage_col.objects):
        mesh_data = obj.data if obj.type == "MESH" else None
        bpy.data.objects.remove(obj, do_unlink=True)
        if mesh_data is not None and mesh_data.users == 0:
            bpy.data.meshes.remove(mesh_data)


def _load_named_image(img_name, full_path):
    img = bpy.data.images.get(img_name)
    if img is not None:
        return img
    if not os.path.isfile(full_path):
        return None
    img = bpy.data.images.load(full_path, check_existing=True)
    img.name = img_name
    return img


def _ensure_alpha_card_material(mat_name, img, emission_strength=0.0):
    mat = bpy.data.materials.get(mat_name)
    if mat is None:
        mat = bpy.data.materials.new(mat_name)
    mat.use_nodes = True
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "DITHERED"
    nt = mat.node_tree
    if nt.nodes.get("IB_Card_Tex") is None:
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 0.92
        bsdf.inputs["Specular IOR Level"].default_value = 0.08
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.name = "IB_Card_Tex"
        tex.extension = "CLIP"
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
        if emission_strength > 0.0 and "Emission Color" in bsdf.inputs:
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = emission_strength
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tex_node = nt.nodes.get("IB_Card_Tex")
    if tex_node is not None and img is not None:
        tex_node.image = img
    return mat


def _ensure_s3_backwall_material():
    mat = bpy.data.materials.get("IB_S3_BackWallMat")
    if mat is None:
        mat = bpy.data.materials.new("IB_S3_BackWallMat")
    mat.use_nodes = True
    nt = mat.node_tree
    if nt.nodes.get("IB_BW_Ramp") is None:
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 0.95
        bsdf.inputs["Specular IOR Level"].default_value = 0.0
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.name = "IB_BW_Ramp"
        ramp.color_ramp.elements[0].color = (0.04, 0.13, 0.05, 1.0)
        ramp.color_ramp.elements[1].color = (0.14, 0.30, 0.12, 1.0)
        nt.links.new(tc.outputs["UV"], sep.inputs["Vector"])
        nt.links.new(sep.outputs["Y"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def _make_deterministic_rng(seed):
    state = [seed & 0xFFFFFFFF]

    def _next():
        state[0] = (state[0] + 0x6D2B79F5) & 0xFFFFFFFF
        t = state[0]
        t = ((t ^ (t >> 15)) * (1 | t)) & 0xFFFFFFFF
        t = (t ^ (t + (((t ^ (t >> 7)) * (61 | t)) & 0xFFFFFFFF))) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    return _next


def _append_crossed_card(verts, faces, uvs, cx, cy, cz, w, h, yaw, u0, v0, u1, v1):
    hw = 0.5 * w
    for da in (-0.56, 0.56):
        ang = yaw + da
        dx, dy = math.cos(ang) * hw, math.sin(ang) * hw
        base = len(verts)
        verts.extend(
            (
                (cx - dx, cy - dy, cz),
                (cx + dx, cy + dy, cz),
                (cx + dx, cy + dy, cz + h),
                (cx - dx, cy - dy, cz + h),
            )
        )
        faces.append((base, base + 1, base + 2, base + 3))
        uvs.extend(((u0, v0), (u1, v0), (u1, v1), (u0, v1)))


def _create_uv_mesh_object(stage_col, name, verts, faces, uvs, mat):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    uv_layer = mesh.uv_layers.new(name="UVMap")
    for i, loop in enumerate(uv_layer.data):
        loop.uv = uvs[i]
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    stage_col.objects.link(obj)
    return obj


def _spawn_s3_impostors_and_backdrop(stage_col, repo_root, floor_z):
    """Builds S3 Amazon side rainforest impostors, riverbank foliage cards & far gorge backdrop."""
    spawned = 0

    # 1. Side rainforest 4x2 parallax impostor forest (parallax_s3_atlas.webp)
    px_img = _load_named_image(S3_PARALLAX_IMG_NAME, os.path.join(repo_root, S3_PARALLAX_REL))
    if px_img is not None:
        rng = _make_deterministic_rng(0x5330A71A)
        verts, faces, uvs = [], [], []
        for bi, (count, x_min, x_max, w_min, w_max, h_min, h_max, y_base, tiles) in enumerate(S3_PARALLAX_BELTS):
            step_z = LUT_SPAN_Z / count
            for s_idx, side in enumerate((-1.0, 1.0)):
                base_yaw = 0.0 if side > 0 else math.pi
                for i in range(count):
                    x = side * (x_min + rng() * (x_max - x_min))
                    z_w = LUT_MIN_Z + (i + (0.5 if s_idx else 0.0)) * step_z + (rng() - 0.5) * step_z * 0.65
                    y_b = -z_w
                    w = w_min + rng() * (w_max - w_min)
                    h = h_min + rng() * (h_max - h_min)
                    yaw = base_yaw + (rng() - 0.5) * 0.85
                    t_idx = tiles[(i * 5 + s_idx * 2 + bi) % len(tiles)]
                    col_i, row_i = t_idx % 4, t_idx // 4
                    u0, u1 = col_i * 0.25 + 0.008, (col_i + 1) * 0.25 - 0.008
                    v0, v1 = (1 - row_i) * 0.5 + 0.008, (2 - row_i) * 0.5 - 0.008
                    _append_crossed_card(verts, faces, uvs, x, y_b, floor_z + y_base, w, h, yaw, u0, v0, u1, v1)
        px_mat = _ensure_alpha_card_material("IB_S3_ParallaxMat", px_img, emission_strength=0.12)
        _create_uv_mesh_object(stage_col, "IB_S3_ParallaxForest", verts, faces, uvs, px_mat)
        spawned += 1

    # 2. Riverbank foreground botanical foliage impostors (foliage_s3_atlas.webp, 2x2 tiles)
    fol_img = _load_named_image(S3_FOLIAGE_IMG_NAME, os.path.join(repo_root, S3_FOLIAGE_REL))
    if fol_img is not None:
        rng = _make_deterministic_rng(0xF011A6E3)
        verts, faces, uvs = [], [], []
        for i in range(44):
            y_b = 10.0 + (i / 43.0) * 230.0
            z_w = -y_b
            rc = math.sin(z_w * 0.017) * 14.0 + math.cos(z_w * 0.031) * 5.0
            rhw = 18.0 + 4.0 * math.sin(z_w * 0.023)
            for side in (-1.0, 1.0):
                x = rc + side * (rhw + 2.5 + rng() * 14.0)
                w = 4.2 + rng() * 4.0
                h = 3.6 + rng() * 4.2
                yaw = rng() * math.tau
                t_idx = int(rng() * 4) % 4
                col_i, row_i = t_idx % 2, t_idx // 2
                u0, u1 = col_i * 0.5 + 0.01, (col_i + 1) * 0.5 - 0.01
                v0, v1 = (1 - row_i) * 0.5 + 0.01, (2 - row_i) * 0.5 - 0.01
                _append_crossed_card(verts, faces, uvs, x, y_b, floor_z - 0.3, w, h, yaw, u0, v0, u1, v1)
        fol_mat = _ensure_alpha_card_material("IB_S3_FoliageMat", fol_img, emission_strength=0.05)
        _create_uv_mesh_object(stage_col, "IB_S3_FoliageCards", verts, faces, uvs, fol_mat)
        spawned += 1

    # 3. Far gorge & misty rainforest background wall (gorge_s3_backdrop.webp)
    gorge_img = _load_named_image(S3_GORGE_IMG_NAME, os.path.join(repo_root, S3_GORGE_REL))
    if gorge_img is not None:
        g_verts = [
            (-155.0, 288.0, floor_z - 6.0),
            (155.0, 288.0, floor_z - 6.0),
            (155.0, 288.0, floor_z + 112.0),
            (-155.0, 288.0, floor_z + 112.0),
        ]
        g_uvs = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
        g_mat = _ensure_alpha_card_material("IB_S3_GorgeBackdropMat", gorge_img, emission_strength=0.35)
        _create_uv_mesh_object(stage_col, "IB_S3_GorgeBackdrop", g_verts, [(0, 1, 2, 3)], g_uvs, g_mat)
        spawned += 1

    # 4. Left & right deep forest occlusion back-walls (x = +-126 m)
    bw_verts = [
        (-126.0, -50.0, floor_z - 2.0),
        (-126.0, 310.0, floor_z - 2.0),
        (-126.0, 310.0, floor_z + 50.0),
        (-126.0, -50.0, floor_z + 50.0),
        (126.0, 310.0, floor_z - 2.0),
        (126.0, -50.0, floor_z - 2.0),
        (126.0, -50.0, floor_z + 50.0),
        (126.0, 310.0, floor_z + 50.0),
    ]
    bw_uvs = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] * 2
    _create_uv_mesh_object(
        stage_col, "IB_S3_BackWalls", bw_verts, [(0, 1, 2, 3), (4, 5, 6, 7)], bw_uvs, _ensure_s3_backwall_material()
    )
    spawned += 1
    return spawned


def _spawn_col_instance(stage_col, name, linked_col, location, scale_val):
    inst = bpy.data.objects.new(name, None)
    inst.instance_type = "COLLECTION"
    inst.instance_collection = linked_col
    inst.location = location
    inst.scale = (scale_val, scale_val, scale_val)
    stage_col.objects.link(inst)
    return inst


def sync_labo_demo_stage(scene, repo_root):
    """Links PBR S1/S2/S3 Labo scenery + Arwing into `IB_Biome_LaboStage` (0 geometry duplication)."""
    prev_col = _ensure_collection(scene.collection, PREVIEW_COL_NAME)
    stage_col = _ensure_collection(prev_col, LABO_STAGE_COL_NAME)
    _clear_labo_stage_instances(stage_col)
    if not getattr(scene, "ib_biome_labo_stage", True):
        return 0

    bkey = getattr(scene, "ib_biome_key", "ocean")
    floor_z = get_biome_floor_z(bkey)
    spawned = 0

    # Arwing MK-IV at exact Labo position (Three (0, 3.0, 0) -> Blender (0, 0, floor_z + 3.0))
    arw_rel, arw_col_name, arw_scale, arw_alt = ARWING_SPEC
    arw_col = _link_asset_collection(os.path.join(repo_root, arw_rel), arw_col_name)
    if arw_col is not None:
        _spawn_col_instance(stage_col, "IB_Labo_Arwing", arw_col, (0.0, 0.0, floor_z + arw_alt), arw_scale)
        spawned += 1

    for idx, (rel_path, col_name, placements) in enumerate(LABO_SCENERY_SPECS.get(bkey, ())):
        linked = _link_asset_collection(os.path.join(repo_root, rel_path), col_name)
        if linked is None:
            continue
        for p_idx, (bx, by, sc) in enumerate(placements):
            _spawn_col_instance(stage_col, f"IB_Labo_{bkey}_{idx}_{p_idx}", linked, (bx, by, floor_z), sc)
            spawned += 1

    if bkey == "amazon":
        spawned += _spawn_s3_impostors_and_backdrop(stage_col, repo_root, floor_z)
    return spawned


def ensure_biome_water_floor(scene, repo_root, lut_bytes=None):
    """Creates/updates live Blender 3D corridor water/riverbank floor, rails & optional Labo stage."""
    col = _ensure_collection(scene.collection, PREVIEW_COL_NAME)
    floor_z = get_biome_floor_z(getattr(scene, "ib_biome_key", "ocean"))
    plane = bpy.data.objects.get(WATER_PLANE_NAME)
    if plane is None:
        mesh = bpy.data.meshes.new(WATER_PLANE_NAME)
        verts = [
            (LUT_MIN_X, -50.0, 0.0),
            (LUT_MAX_X, -50.0, 0.0),
            (LUT_MAX_X, 310.0, 0.0),
            (LUT_MIN_X, 310.0, 0.0),
        ]
        mesh.from_pydata(verts, [], [(0, 1, 2, 3)])
        uv = mesh.uv_layers.new(name="UVMap")
        uv_coords = [(0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0)]
        for i, loop in enumerate(uv.data):
            loop.uv = uv_coords[i]
        plane = bpy.data.objects.new(WATER_PLANE_NAME, mesh)
        col.objects.link(plane)
    plane.location = (0.0, 0.0, floor_z)

    img = update_water_preview_image(scene, lut_bytes=lut_bytes)
    mat = _ensure_water_material(scene, img)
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

    sync_labo_demo_stage(scene, repo_root)
    return plane


def ensure_labo_camera(scene, activate_viewport=True):
    """Creates/frames `IB_Labo_Cam` matching `/labo/biomes-et-shaders` (`vFOV=60°`)."""
    col = _ensure_collection(scene.collection, PREVIEW_COL_NAME)
    floor_z = get_biome_floor_z(getattr(scene, "ib_biome_key", "ocean"))
    cam_obj = bpy.data.objects.get(LABO_CAM_NAME)
    if cam_obj is None or cam_obj.type != "CAMERA":
        cam_data = bpy.data.cameras.new(LABO_CAM_NAME)
        cam_obj = bpy.data.objects.new(LABO_CAM_NAME, cam_data)
        col.objects.link(cam_obj)
    cam_obj.data.lens_unit = "FOV"
    cam_obj.data.sensor_fit = "VERTICAL"
    cam_obj.data.angle = math.radians(60.0)
    cam_obj.data.clip_start = 0.3
    cam_obj.data.clip_end = 620.0
    pos = Vector((0.0, -11.5, floor_z + 7.8))
    tgt = Vector((0.0, 12.0, floor_z + 5.2))
    cam_obj.location = pos
    cam_obj.rotation_euler = (tgt - pos).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj
    if activate_viewport:
        for scr in getattr(bpy.data, "screens", None) or []:
            for area in scr.areas:
                if area.type == "VIEW_3D":
                    sp = area.spaces.active
                    sp.shading.type = "RENDERED"
                    sp.overlay.show_floor = False
                    sp.overlay.show_axis_x = False
                    sp.overlay.show_axis_y = False
                    sp.overlay.show_extras = False
                    sp.overlay.show_relationship_lines = False
                    sp.overlay.show_cursor = False
                    sp.region_3d.view_perspective = "CAMERA"
                    area.tag_redraw()
    return cam_obj


def configure_cycles_hq(scene, samples=64, res_x=1280, res_y=720):
    """Configures Cycles Path-Traced GI with OpenImageDenoise & 32 transparent bounces for S3 impostors."""
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = max(4, min(1024, int(samples)))
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.cycles.use_denoising = True
    with contextlib.suppress(TypeError, ValueError):
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 4
    scene.cycles.glossy_bounces = 4
    scene.cycles.transmission_bounces = 6
    scene.cycles.transparent_max_bounces = 32
    scene.render.resolution_x = max(320, min(3840, int(res_x)))
    scene.render.resolution_y = max(180, min(2160, int(res_y)))
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    with contextlib.suppress(TypeError, ValueError):
        scene.view_settings.view_transform = "AgX"
    return {
        "engine": scene.render.engine,
        "samples": scene.cycles.samples,
        "transparent_max_bounces": scene.cycles.transparent_max_bounces,
        "res": (scene.render.resolution_x, scene.render.resolution_y),
    }


def configure_eevee_realtime(scene):
    """Restores interactive EEVEE Next viewport rendering for Biome Studio."""
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            scene.render.engine = eng
            break
        except TypeError:
            continue
    eevee = getattr(scene, "eevee", None)
    if eevee is not None:
        if hasattr(eevee, "use_shadows"):
            eevee.use_shadows = True
        if hasattr(eevee, "taa_render_samples"):
            eevee.taa_render_samples = 32
    with contextlib.suppress(TypeError, ValueError):
        scene.view_settings.view_transform = "AgX"
    return {"engine": scene.render.engine}
