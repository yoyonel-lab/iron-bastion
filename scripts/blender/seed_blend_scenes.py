"""Seed Blender 5.3.0 scenes & Blender Asset Browser catalog from procedural GLB exports with external PBR textures."""

import argparse
import json
import math
import sys
import time
import uuid
from pathlib import Path

import bpy
from mathutils import Vector

_REPO_ROOT = Path(__file__).resolve().parents[2]
_REGISTRY_PATH = _REPO_ROOT / "blender" / "iron_bastion_studio" / "entity_registry.json"
_TEX_MANIFEST_PATH = _REPO_ROOT / ".cache" / "studio" / "textures" / "manifest.json"
_CATALOG_NS = uuid.UUID("7f3b9f50-5e1b-4c6e-91c2-49820461a101")

_CATALOG_DEFS = (
    ("ships", 0, "Iron Bastion/Ships", "Ships"),
    ("enemies", 1, "Iron Bastion/Enemies/Sector 1", "Enemies-S1"),
    ("enemies", 2, "Iron Bastion/Enemies/Sector 2", "Enemies-S2"),
    ("enemies", 3, "Iron Bastion/Enemies/Sector 3", "Enemies-S3"),
    ("bosses", 1, "Iron Bastion/Bosses/Sector 1", "Bosses-S1"),
    ("bosses", 2, "Iron Bastion/Bosses/Sector 2", "Bosses-S2"),
    ("bosses", 3, "Iron Bastion/Bosses/Sector 3", "Bosses-S3"),
    ("scenery", 1, "Iron Bastion/Scenery/Sector 1", "Scenery-S1"),
    ("scenery", 2, "Iron Bastion/Scenery/Sector 2", "Scenery-S2"),
    ("scenery", 3, "Iron Bastion/Scenery/Sector 3", "Scenery-S3"),
)

_TEX_SET_PROC = {
    "rock": ("rockMap", "rockNormalMap", "rockOrmhMap", 1.0),
    "armor": ("armorMap", "armorNormalMap", "armorOrmhMap", 2.0),
    "armorPainted": (None, "armorNormalMap", "armorOrmhMap", 2.0),
    "armorNoRough": ("armorMap", "armorNormalMap", None, 2.0),
    "radome": ("radomeMap", "radomeNormalMap", "radomeOrmhMap", 1.0),
    "foliage": ("foliageMap", "foliageNormalMap", "foliageOrmhMap", 2.0),
    "foliageNoRough": ("foliageMap", "foliageNormalMap", None, 2.0),
    "bark": ("barkMap", "rockNormalMap", "barkOrmhMap", 1.0),
    "barkNoRough": ("barkMap", "rockNormalMap", None, 1.0),
    "boa": ("boaScaleMap", "boaScaleNormalMap", "boaScaleOrmhMap", 2.0),
    "venom": ("armorMap", "armorNormalMap", "venomOrmhMap", 1.0),
}


def _catalog_uuid(cat_path: str) -> str:
    return str(uuid.uuid5(_CATALOG_NS, cat_path))


def _resolve_catalog_uuid(spec: dict) -> str:
    category = spec.get("category", "scenery")
    sector = int(spec.get("sector", 0))
    for cat, sec, path_str, _simple in _CATALOG_DEFS:
        if cat == category and sec == sector:
            return _catalog_uuid(path_str)
    return _catalog_uuid("Iron Bastion/Ships")


def write_asset_catalog(out_dir: Path) -> Path:
    """Write deterministic Blender Asset Browser `blender_assets.cats.txt` (VERSION 1)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    cat_path = out_dir / "blender_assets.cats.txt"
    lines = [
        "# Iron Bastion Studio — Blender Asset Browser Catalog Definition",
        "# Generated deterministically by scripts/blender/seed_blend_scenes.py",
        "",
        "VERSION 1",
        "",
    ]
    for _cat, _sec, path_str, simple in _CATALOG_DEFS:
        lines.append(f"{_catalog_uuid(path_str)}:{path_str}:{simple}")
    cat_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return cat_path


def load_entity_registry() -> dict:
    """Load the single declarative entity registry."""
    return json.loads(_REGISTRY_PATH.read_text(encoding="utf-8")).get("entities", {})


def load_texture_manifest() -> dict:
    """Load `.cache/studio/textures/manifest.json` if synced."""
    if not _TEX_MANIFEST_PATH.exists():
        return {}
    return json.loads(_TEX_MANIFEST_PATH.read_text(encoding="utf-8"))


def parse_args():
    """Parse CLI arguments passed after `--`."""
    parser = argparse.ArgumentParser(description="Seed Blender scenes from GLB assets.")
    parser.add_argument("--seed-dir", default=".cache/studio/seeds", help="Source GLB directory")
    parser.add_argument("--out-dir", default="assets-src/blender", help="Output .blend directory")
    parser.add_argument("--all", action="store_true", help="Seed all 31 registered entities")
    parser.add_argument("--category", default="", help="Seed one category (ships|enemies|bosses|scenery)")
    parser.add_argument("--entity", default="", help="Comma-separated entity IDs to seed")
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    return parser.parse_args(argv)


def _load_external_image(rel_path: str, colorspace: str = "sRGB"):
    """Load an external WebP image by absolute path (remapped to relative before save, zero packing)."""
    if not rel_path:
        return None
    abs_path = (_REPO_ROOT / rel_path).resolve()
    if not abs_path.exists():
        return None
    img = bpy.data.images.load(str(abs_path), check_existing=True)
    try:
        img.colorspace_settings.name = colorspace
    except (TypeError, ValueError):
        pass
    if img.packed_file is not None:
        img.unpack(method="REMOVE")
    return img


def _resolve_material_textures(meta: dict, tex_manifest: dict):
    """Resolve external texture specs `(albedo, normal, ormh, repeat)` with exact flipY flags."""
    proc = tex_manifest.get("proc", {})
    packs = tex_manifest.get("pbrPacks", {})
    albedo = normal = ormh = None
    repeat = float(meta.get("repeat") or 1.0)

    def _pack_item(rel):
        return (rel, True) if rel else None

    def _proc_item(key):
        entry = proc.get(key)
        return (entry["relPath"], bool(entry.get("flipY", True))) if entry else None

    pack_key = meta.get("pbrPack")
    if pack_key and pack_key in packs:
        p = packs[pack_key]
        albedo = _pack_item(p.get("albedo"))
        normal = _pack_item(p.get("normal"))
        ormh = _pack_item(p.get("ormh"))

    ts = meta.get("texSet")
    if ts and ts in _TEX_SET_PROC:
        p_alb, p_norm, p_ormh, ts_rep = _TEX_SET_PROC[ts]
        if not albedo and p_alb:
            albedo = _proc_item(p_alb)
        if not normal and p_norm:
            normal = _proc_item(p_norm)
        if not ormh and p_ormh:
            ormh = _proc_item(p_ormh)
        if not meta.get("repeat"):
            repeat = ts_rep

    if meta.get("procOrmh"):
        ormh = _proc_item(meta["procOrmh"]) or ormh
    if meta.get("procNormal"):
        normal = _proc_item(meta["procNormal"]) or normal

    return albedo, normal, ormh, repeat


def _make_uv_mapping(nt, uv_sock, repeat: float, flip_y: bool, loc_y: int):
    """Create a Mapping node honoring Three.js `repeat` and `flipY=False` (V -> 1 - V) parity."""
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.location = (-680, loc_y)
    mp.inputs["Scale"].default_value = (repeat, repeat if flip_y else -repeat, 1.0)
    mp.inputs["Location"].default_value = (0.0, 0.0 if flip_y else repeat, 0.0)
    nt.links.new(uv_sock, mp.inputs["Vector"])
    return mp.outputs["Vector"]


def _wire_bsdf_surface_extras(mat, bsdf, meta: dict):
    """Apply emission, clearcoat, translucent cockpit glass, and VFX overlay alpha onto Principled BSDF."""
    em_rgb = meta.get("emissiveRgb")
    em_int = float(meta.get("emissiveIntensity", 0.0))
    if em_rgb and em_int > 0.0:
        bsdf.inputs["Emission Color"].default_value = (em_rgb[0], em_rgb[1], em_rgb[2], 1.0)
        bsdf.inputs["Emission Strength"].default_value = em_int

    cc = float(meta.get("clearcoat", 0.0))
    if cc > 0.0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = max(0.0, min(1.0, cc))
        if "Coat Roughness" in bsdf.inputs:
            bsdf.inputs["Coat Roughness"].default_value = float(meta.get("clearcoatRoughness", 0.05))

    if meta.get("isGlass") or meta.get("isVfxOverlay"):
        bsdf.inputs["Alpha"].default_value = float(meta.get("opacity", 0.55))
        if hasattr(mat, "surface_render_method"):
            mat.surface_render_method = "BLENDED"
        mat.use_backface_culling = False
        if meta.get("isGlass"):
            if "Coat Weight" in bsdf.inputs:
                bsdf.inputs["Coat Weight"].default_value = 1.0
            if "Coat Roughness" in bsdf.inputs:
                bsdf.inputs["Coat Roughness"].default_value = 0.03
            if "Transmission Weight" in bsdf.inputs:
                bsdf.inputs["Transmission Weight"].default_value = 0.35


def _build_pbr_material_nodes(mat, entity_id: str, has_uv2: bool, has_vcol: bool, tex_manifest: dict):
    """Wire external PBR textures, Vertex Colors, Baked AO R8 (UVMap_AO), and Emission into Principled BSDF."""
    raw_json = mat.get("ibPbrJson")
    meta = json.loads(raw_json) if isinstance(raw_json, str) else {}
    nt = mat.node_tree
    if nt is None:
        mat.use_nodes = True
        nt = mat.node_tree
    nt.nodes.clear()

    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    out_node.location = (620, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.name = "Principled BSDF"
    bsdf.location = (300, 0)
    nt.links.new(bsdf.outputs["BSDF"], out_node.inputs["Surface"])

    base_rgb = meta.get("baseColor") or [0.78, 0.83, 0.88]
    rough = float(meta.get("roughness", 0.5))
    metal = float(meta.get("metalness", 0.2))
    norm_scale = float(meta.get("normalScale", 1.0))
    ao_int = float(meta.get("aoIntensity", 0.85))

    bsdf.inputs["Base Color"].default_value = (base_rgb[0], base_rgb[1], base_rgb[2], 1.0)
    bsdf.inputs["Roughness"].default_value = max(0.0, min(1.0, rough))
    bsdf.inputs["Metallic"].default_value = max(0.0, min(1.0, metal))

    albedo_spec, normal_spec, ormh_spec, repeat = _resolve_material_textures(meta, tex_manifest)

    uv0 = nt.nodes.new("ShaderNodeUVMap")
    uv0.uv_map = "UVMap"
    uv0.location = (-900, 0)
    vec_std = _make_uv_mapping(nt, uv0.outputs["UV"], repeat, True, 160)
    vec_noflip = None

    def _vec_for(flip_y: bool):
        nonlocal vec_noflip
        if flip_y:
            return vec_std
        if vec_noflip is None:
            vec_noflip = _make_uv_mapping(nt, uv0.outputs["UV"], repeat, False, -220)
        return vec_noflip

    # 1. Base Color chain: Albedo tex * Base Color tint * Vertex Color * Metallic-safe Baked AO R8 (UVMap_AO)
    albedo_img = _load_external_image(albedo_spec[0], "sRGB") if albedo_spec else None
    if albedo_img is not None:
        tex_alb = nt.nodes.new("ShaderNodeTexImage")
        tex_alb.name = "IB_Albedo"
        tex_alb.image = albedo_img
        tex_alb.location = (-440, 320)
        nt.links.new(_vec_for(albedo_spec[1]), tex_alb.inputs["Vector"])
        tint = nt.nodes.new("ShaderNodeMix")
        tint.name = "IB_BaseTint"
        tint.data_type = "RGBA"
        tint.blend_type = "MULTIPLY"
        tint.inputs["Factor"].default_value = 1.0
        tint.inputs["B"].default_value = (base_rgb[0], base_rgb[1], base_rgb[2], 1.0)
        tint.location = (-160, 320)
        nt.links.new(tex_alb.outputs["Color"], tint.inputs["A"])
        color_sock = tint.outputs["Result"]
    else:
        rgb_node = nt.nodes.new("ShaderNodeRGB")
        rgb_node.name = "IB_BaseColor"
        rgb_node.outputs["Color"].default_value = (base_rgb[0], base_rgb[1], base_rgb[2], 1.0)
        rgb_node.location = (-220, 320)
        color_sock = rgb_node.outputs["Color"]

    if meta.get("vertexColors") and has_vcol:
        vcol = nt.nodes.new("ShaderNodeVertexColor")
        vcol.name = "IB_VertexColor"
        vcol.location = (-220, 140)
        vmix = nt.nodes.new("ShaderNodeMix")
        vmix.data_type = "RGBA"
        vmix.blend_type = "MULTIPLY"
        vmix.inputs["Factor"].default_value = 1.0
        vmix.location = (-20, 240)
        nt.links.new(color_sock, vmix.inputs["A"])
        nt.links.new(vcol.outputs["Color"], vmix.inputs["B"])
        color_sock = vmix.outputs["Result"]

    # Avoid crushing metallic F0 specular reflectance when multiplying baked AO into Base Color
    ao_eff = ao_int * max(0.18, 1.0 - metal * 0.78)
    ao_info = tex_manifest.get("entityAo", {}).get(entity_id)
    if has_uv2 and ao_info and ao_eff > 0.02 and not meta.get("isGlass"):
        ao_img = _load_external_image(ao_info.get("relPath"), "Non-Color")
        if ao_img is not None:
            uv_ao = nt.nodes.new("ShaderNodeUVMap")
            uv_ao.uv_map = "UVMap_AO"
            uv_ao.location = (-440, 60)
            tex_ao = nt.nodes.new("ShaderNodeTexImage")
            tex_ao.name = "IB_BakedAO"
            tex_ao.image = ao_img
            tex_ao.location = (-220, 40)
            nt.links.new(uv_ao.outputs["UV"], tex_ao.inputs["Vector"])
            ao_mix = nt.nodes.new("ShaderNodeMix")
            ao_mix.name = "IB_AO_Multiply"
            ao_mix.data_type = "RGBA"
            ao_mix.blend_type = "MULTIPLY"
            ao_mix.inputs["Factor"].default_value = max(0.0, min(1.0, ao_eff))
            ao_mix.location = (110, 220)
            nt.links.new(color_sock, ao_mix.inputs["A"])
            nt.links.new(tex_ao.outputs["Color"], ao_mix.inputs["B"])
            color_sock = ao_mix.outputs["Result"]

    nt.links.new(color_sock, bsdf.inputs["Base Color"])

    # 2. ORMH (G = Roughness, B = Metallic)
    ormh_img = _load_external_image(ormh_spec[0], "Non-Color") if ormh_spec else None
    if ormh_img is not None:
        tex_ormh = nt.nodes.new("ShaderNodeTexImage")
        tex_ormh.name = "IB_ORMH"
        tex_ormh.image = ormh_img
        tex_ormh.location = (-440, -140)
        nt.links.new(_vec_for(ormh_spec[1]), tex_ormh.inputs["Vector"])
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        sep.location = (-180, -140)
        nt.links.new(tex_ormh.outputs["Color"], sep.inputs["Color"])
        r_mul = nt.nodes.new("ShaderNodeMath")
        r_mul.operation = "MULTIPLY"
        r_mul.use_clamp = True
        r_mul.name = "IB_RoughnessScale"
        r_mul.inputs[1].default_value = max(0.0, min(1.0, rough))
        r_mul.location = (60, -120)
        nt.links.new(sep.outputs["Green"], r_mul.inputs[0])
        nt.links.new(r_mul.outputs["Value"], bsdf.inputs["Roughness"])
        if meta.get("metallicMap"):
            m_mul = nt.nodes.new("ShaderNodeMath")
            m_mul.operation = "MULTIPLY"
            m_mul.use_clamp = True
            m_mul.name = "IB_MetalnessScale"
            m_mul.inputs[1].default_value = max(0.0, min(1.0, metal))
            m_mul.location = (60, -240)
            nt.links.new(sep.outputs["Blue"], m_mul.inputs[0])
            nt.links.new(m_mul.outputs["Value"], bsdf.inputs["Metallic"])

    # 3. Normal Map (tangent space)
    norm_img = _load_external_image(normal_spec[0], "Non-Color") if normal_spec else None
    if norm_img is not None:
        tex_norm = nt.nodes.new("ShaderNodeTexImage")
        tex_norm.name = "IB_Normal"
        tex_norm.image = norm_img
        tex_norm.location = (-440, -400)
        nt.links.new(_vec_for(normal_spec[1]), tex_norm.inputs["Vector"])
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.name = "IB_NormalMap"
        nmap.inputs["Strength"].default_value = max(0.0, min(4.0, norm_scale))
        nmap.location = (60, -400)
        nt.links.new(tex_norm.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    _wire_bsdf_surface_extras(mat, bsdf, meta)


def _configure_material_preview_viewports():
    """Set every 3D viewport in the scene file to Material Preview (`MATERIAL`) with daylight HDRI."""
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type != "VIEW_3D":
                continue
            for space in area.spaces:
                if space.type != "VIEW_3D":
                    continue
                space.shading.type = "MATERIAL"
                space.shading.use_scene_lights = True
                space.shading.use_scene_world = False
                try:
                    space.shading.studio_light = "city.exr"
                except (TypeError, ValueError):
                    pass
                if hasattr(space.shading, "studiolight_intensity"):
                    space.shading.studiolight_intensity = 1.25


def _frame_studio_camera(cam_obj, mesh_objs):
    """Frame `IB_Studio_Cam` cleanly to the entity bounding box."""
    if not mesh_objs:
        cam_obj.location = (0.0, -12.0, 4.0)
        cam_obj.rotation_euler = (1.15, 0.0, 0.0)
        return
    mins = Vector((float("inf"), float("inf"), float("inf")))
    maxs = Vector((float("-inf"), float("-inf"), float("-inf")))
    for obj in mesh_objs:
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            mins.x, mins.y, mins.z = min(mins.x, wc.x), min(mins.y, wc.y), min(mins.z, wc.z)
            maxs.x, maxs.y, maxs.z = max(maxs.x, wc.x), max(maxs.y, wc.y), max(maxs.z, wc.z)
    center = (mins + maxs) * 0.5
    radius = max((maxs - mins).length * 0.5, 1.5)
    dist = radius * 2.4
    cam_pos = center + Vector((dist * 0.55, -dist * 0.95, dist * 0.42))
    cam_obj.location = cam_pos
    direction = (center - cam_pos).normalized()
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    cam_obj.data.clip_end = max(500.0, dist * 10.0)


def _mark_entity_asset_collection(entity_id: str, spec: dict, imported_objs: list):
    """Wrap entity objects into a marked Blender Asset Browser collection with stable catalog UUID."""
    asset_col = bpy.data.collections.new(name=f"IB_{entity_id}")
    bpy.context.scene.collection.children.link(asset_col)
    for obj in imported_objs:
        if obj.name not in asset_col.objects:
            asset_col.objects.link(obj)
        if obj.name in bpy.context.scene.collection.objects:
            bpy.context.scene.collection.objects.unlink(obj)
    asset_col.asset_mark()
    if asset_col.asset_data is not None:
        asset_col.asset_data.catalog_id = _resolve_catalog_uuid(spec)
        asset_col.asset_data.description = f"{spec.get('label', entity_id)} — Iron Bastion Studio Asset"
        for tag in (
            "iron-bastion",
            spec.get("category", "asset"),
            f"sector-{spec.get('sector', 0)}",
            entity_id,
        ):
            asset_col.asset_data.tags.new(tag)
    asset_col.asset_generate_preview()
    deadline = time.monotonic() + 8.0
    while bpy.app.is_job_running("RENDER_PREVIEW") and time.monotonic() < deadline:
        # sleep-allow: blender-job-poll
        time.sleep(0.05)


def _remap_relative_images(out_blend: Path):
    """Remap all external images to relative paths (zero packed images in Git `.blend`)."""
    blend_dir_str = str(out_blend.parent.resolve())
    for img in list(bpy.data.images):
        if img.packed_file is not None:
            img.unpack(method="REMOVE")
        if img.filepath:
            abs_p = bpy.path.abspath(img.filepath)
            if Path(abs_p).exists():
                img.filepath = bpy.path.relpath(abs_p, start=blend_dir_str)


def _wire_imported_meshes(imported_objs: list, entity_id: str, tex_manifest: dict):
    """Normalize UV layers and wire external PBR material node graphs across imported meshes."""
    mesh_objs = []
    wired_mats = set()
    for obj in imported_objs:
        if obj.type != "MESH":
            continue
        mesh_objs.append(obj)
        if obj.get("ibHiddenRest") or (obj.data and obj.data.get("ibHiddenRest")):
            obj.hide_render = True
            obj.display_type = "WIRE"
        has_uv2 = len(obj.data.uv_layers) >= 2
        has_vcol = len(obj.data.color_attributes) > 0
        if obj.data.uv_layers:
            obj.data.uv_layers[0].name = "UVMap"
            if has_uv2:
                obj.data.uv_layers[1].name = "UVMap_AO"
        for mat in obj.data.materials:
            if mat is None or mat.name in wired_mats:
                continue
            wired_mats.add(mat.name)
            _build_pbr_material_nodes(mat, entity_id, has_uv2, has_vcol, tex_manifest)
    return mesh_objs, wired_mats


def seed_scene(entity_id: str, spec: dict, glb_path: Path, out_blend: Path, tex_manifest: dict) -> bool:
    """Import a seed GLB into a clean Blender scene, wire external PBR textures, and save compressed `.blend`."""
    bpy.ops.wm.read_factory_settings(use_empty=False)
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for col in list(bpy.data.collections):
        bpy.data.collections.remove(col)
    if not glb_path.exists():
        print(f"ERROR: Source GLB not found at {glb_path}")
        return False

    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    imported_objs = list(bpy.context.scene.objects)
    out_blend.parent.mkdir(parents=True, exist_ok=True)
    mesh_objs, wired_mats = _wire_imported_meshes(imported_objs, entity_id, tex_manifest)

    _mark_entity_asset_collection(entity_id, spec, imported_objs)

    bpy.context.scene["ib_entity_id"] = entity_id
    bpy.context.scene["ib_category"] = spec.get("category", "")
    bpy.context.scene["ib_sector"] = int(spec.get("sector", 0))

    cam_data = bpy.data.cameras.new(name="IB_Studio_Cam_Data")
    cam_obj = bpy.data.objects.new(name="IB_Studio_Cam", object_data=cam_data)
    bpy.context.collection.objects.link(cam_obj)
    visible_meshes = [o for o in mesh_objs if not o.hide_render] or mesh_objs
    _frame_studio_camera(cam_obj, visible_meshes)
    bpy.context.scene.camera = cam_obj

    light_data = bpy.data.lights.new(name="IB_Studio_Sun", type="SUN")
    light_data.energy = 3.2
    light_obj = bpy.data.objects.new(name="IB_Studio_Sun", object_data=light_data)
    bpy.context.collection.objects.link(light_obj)
    light_obj.location = (5.0, -5.0, 10.0)
    light_obj.rotation_euler = (math.radians(45.0), 0.0, math.radians(30.0))

    _configure_material_preview_viewports()
    _remap_relative_images(out_blend)

    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend), compress=True)
    for bak in (out_blend.with_suffix(".blend1"), out_blend.with_suffix(".blend2")):
        if bak.exists():
            bak.unlink()
    size_kb = out_blend.stat().st_size / 1024.0
    print(
        f"[seed-blend] {entity_id:18s} -> {out_blend} ({size_kb:.1f} KB, {len(mesh_objs)} meshes, {len(wired_mats)} PBR mats)"
    )
    return True


def main():
    """Run seed generation for selected (or all 31) Studio assets + Asset Browser catalog."""
    args = parse_args()
    seed_dir = Path(args.seed_dir)
    out_dir = Path(args.out_dir)
    registry = load_entity_registry()
    tex_manifest = load_texture_manifest()
    if not tex_manifest:
        print(
            "[seed-blend] WARNING: .cache/studio/textures/manifest.json missing (run `task blender:textures:sync`)"
        )

    if args.entity:
        ids = [s.strip() for s in args.entity.split(",") if s.strip()]
    elif args.category:
        ids = [eid for eid, spec in registry.items() if spec.get("category") == args.category]
    elif args.all:
        ids = list(registry.keys())
    else:
        ids = ["arwing_mk4", "radar_bastion"]

    cat_file = write_asset_catalog(out_dir)
    print(f"[seed-blend] Wrote Asset Browser catalog -> {cat_file}")

    total_bytes = 0
    for eid in ids:
        if eid not in registry:
            print(f"ERROR: Unknown entity_id {eid!r}")
            sys.exit(1)
        spec = registry[eid]
        cat = spec["category"]
        glb_p = seed_dir / f"{eid}.glb"
        blend_p = out_dir / cat / f"{eid}.blend"
        if not seed_scene(eid, spec, glb_p, blend_p, tex_manifest):
            sys.exit(1)
        total_bytes += blend_p.stat().st_size

    print(
        f"[seed-blend] TOTAL: {len(ids)} .blend files, {total_bytes / 1024.0:.1f} KB ({total_bytes / (1024.0 * 1024.0):.2f} MB)"
    )


if __name__ == "__main__":
    main()
