"""Live PBR Material Tweaks, Material Preview toggle & Arwing Livery Selector for Iron Bastion Studio."""

import json
from pathlib import Path

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, FloatVectorProperty, StringProperty

_FALLBACK_LIVERIES = {
    "CORNERIA": {
        "label": "Corneria Classic",
        "shipPrimary": "#eef3fa",
        "shipSecondary": "#1640c4",
        "shipAccent": "#ffd800",
        "shipTrim": "#e61e2a",
        "shipCanopy": "#081a38",
        "shipFinish": "SATIN",
    },
    "STAR_WOLF": {
        "label": "Star Wolf",
        "shipPrimary": "#3e4756",
        "shipSecondary": "#b81d38",
        "shipAccent": "#ff8c1a",
        "shipTrim": "#cfd8e6",
        "shipCanopy": "#380814",
        "shipFinish": "METALLIC",
    },
    "STEALTH": {
        "label": "Stealth Carbon",
        "shipPrimary": "#222a38",
        "shipSecondary": "#2d3f5e",
        "shipAccent": "#00e5ff",
        "shipTrim": "#22d3ee",
        "shipCanopy": "#050c18",
        "shipFinish": "MATTE",
    },
    "VALKYRIE": {
        "label": "Valkyrie Gold",
        "shipPrimary": "#f7f3e8",
        "shipSecondary": "#c99324",
        "shipAccent": "#22e58c",
        "shipTrim": "#1d4ed8",
        "shipCanopy": "#2a1c06",
        "shipFinish": "METALLIC",
    },
    "CRIMSON_ACE": {
        "label": "Crimson Ace",
        "shipPrimary": "#c41e2e",
        "shipSecondary": "#e6edf7",
        "shipAccent": "#ffd800",
        "shipTrim": "#1a202c",
        "shipCanopy": "#281a04",
        "shipFinish": "SATIN",
    },
    "EMERALD_VIPER": {
        "label": "Emerald Viper",
        "shipPrimary": "#1c5c3b",
        "shipSecondary": "#bdd0d8",
        "shipAccent": "#a8f028",
        "shipTrim": "#f59e0b",
        "shipCanopy": "#06261a",
        "shipFinish": "SATIN",
    },
}

_FALLBACK_FINISHES = {
    "MATTE": {
        "whiteRoughness": 0.54,
        "whiteMetalness": 0.10,
        "blueRoughness": 0.50,
        "blueMetalness": 0.34,
        "accentRoughness": 0.48,
        "accentMetalness": 0.10,
    },
    "SATIN": {
        "whiteRoughness": 0.24,
        "whiteMetalness": 0.22,
        "blueRoughness": 0.26,
        "blueMetalness": 0.78,
        "accentRoughness": 0.25,
        "accentMetalness": 0.18,
    },
    "METALLIC": {
        "whiteRoughness": 0.14,
        "whiteMetalness": 0.62,
        "blueRoughness": 0.15,
        "blueMetalness": 0.92,
        "accentRoughness": 0.16,
        "accentMetalness": 0.58,
    },
}


def _load_livery_tables(scene=None):
    """Load Arwing liveries & finishes from `.cache/studio/textures/manifest.json` with named fallback."""
    repo_root = getattr(scene, "ib_asset_repo_root", "") if scene else ""
    candidates = []
    if repo_root:
        candidates.append(Path(repo_root) / ".cache" / "studio" / "textures" / "manifest.json")
    candidates.append(Path(__file__).resolve().parents[2] / ".cache" / "studio" / "textures" / "manifest.json")
    for path in candidates:
        if path.exists():
            try:
                doc = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(doc, dict):
                    liv = doc.get("liveries")
                    fin = doc.get("finishes")
                    if isinstance(liv, dict) and liv and isinstance(fin, dict) and fin:
                        return liv, fin
            except (OSError, ValueError, TypeError, AttributeError, RecursionError):
                pass
    return _FALLBACK_LIVERIES, _FALLBACK_FINISHES


ARWING_LIVERIES, ARWING_FINISHES = _load_livery_tables()


def _hex_to_rgb(hex_str: str):
    """Convert a `#rrggbb` hex string (or integer color) into a normalized `(r, g, b)` float tuple."""
    if isinstance(hex_str, int):
        return (((hex_str >> 16) & 0xFF) / 255.0, ((hex_str >> 8) & 0xFF) / 255.0, (hex_str & 0xFF) / 255.0)
    h = str(hex_str).lstrip("#")
    return tuple(int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))


def _rgb_to_hex(rgb) -> str:
    """Convert a normalized `(r, g, b)` float tuple into a lowercase `#rrggbb` hex string."""
    r, g, b = (max(0, min(255, round(float(c) * 255))) for c in rgb[:3])
    return f"#{r:02x}{g:02x}{b:02x}"


def set_viewport_material_preview(context=None):
    """Switch all 3D Viewports to Material Preview (`MATERIAL`) with studio lighting."""
    screens = [context.screen] if context and getattr(context, "screen", None) else list(bpy.data.screens)
    switched = 0
    for screen in screens:
        if not screen:
            continue
        for area in screen.areas:
            if area.type != "VIEW_3D":
                continue
            for space in area.spaces:
                if space.type != "VIEW_3D":
                    continue
                space.shading.type = "MATERIAL"
                space.shading.use_scene_lights = True
                space.shading.use_scene_world = False
                switched += 1
    return switched


def _apply_pbr_to_blender_material(
    mat,
    base_rgb=None,
    roughness=None,
    metalness=None,
    emissive_int=None,
    bump_scale=None,
    force_emissive_color=False,
):
    """Update a Blender Principled BSDF material node graph in-place."""
    if not mat or not mat.use_nodes or not mat.node_tree:
        return False
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF") or next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not bsdf:
        return False
    if base_rgb is not None:
        rgba = (base_rgb[0], base_rgb[1], base_rgb[2], 1.0)
        bsdf.inputs["Base Color"].default_value = rgba
        if "IB_BaseColor" in nt.nodes:
            nt.nodes["IB_BaseColor"].outputs["Color"].default_value = rgba
        if "IB_BaseTint" in nt.nodes:
            nt.nodes["IB_BaseTint"].inputs["B"].default_value = rgba
    if roughness is not None:
        r = max(0.0, min(1.0, float(roughness)))
        bsdf.inputs["Roughness"].default_value = r
        if "IB_RoughnessScale" in nt.nodes:
            nt.nodes["IB_RoughnessScale"].inputs[1].default_value = r
    if metalness is not None:
        m = max(0.0, min(1.0, float(metalness)))
        bsdf.inputs["Metallic"].default_value = m
        if "IB_MetalnessScale" in nt.nodes:
            nt.nodes["IB_MetalnessScale"].inputs[1].default_value = m
    if emissive_int is not None:
        ei = max(0.0, min(8.0, float(emissive_int)))
        bsdf.inputs["Emission Strength"].default_value = ei
        if ei > 0.0 and base_rgb is not None:
            em_col = bsdf.inputs["Emission Color"].default_value
            if force_emissive_color or (em_col[0] + em_col[1] + em_col[2] < 1e-4):
                bsdf.inputs["Emission Color"].default_value = (base_rgb[0], base_rgb[1], base_rgb[2], 1.0)
    if bump_scale is not None and "IB_NormalMap" in nt.nodes:
        nt.nodes["IB_NormalMap"].inputs["Strength"].default_value = max(0.0, min(4.0, float(bump_scale)))
    return True


def apply_livery_to_blender_scene(livery_key: str, finish_key: str, scene=None):
    """Apply an Arwing livery & finish preset directly to all livery-mapped Arwing materials."""
    liveries, finishes = _load_livery_tables(scene)
    liv = liveries.get(livery_key)
    fin = finishes.get(finish_key)
    if not liv or not fin:
        return 0
    white_rough = float(fin["whiteRoughness"])
    white_metal = float(fin["whiteMetalness"])
    blue_rough = float(fin["blueRoughness"])
    blue_metal = float(fin["blueMetalness"])
    accent_rough = float(fin["accentRoughness"])
    accent_metal = float(fin["accentMetalness"])
    sec_rgb = _hex_to_rgb(liv["shipSecondary"])
    trim_rgb = _hex_to_rgb(liv["shipTrim"])
    mapping = {
        "mat_arwing_whiteMat": (_hex_to_rgb(liv["shipPrimary"]), white_rough, white_metal, None),
        "mat_arwing_blueMat": (sec_rgb, blue_rough, blue_metal, 0.18),
        "mat_arwing_rudder_L": (sec_rgb, blue_rough, blue_metal, 0.18),
        "mat_arwing_rudder_R": (sec_rgb, blue_rough, blue_metal, 0.18),
        "mat_arwing_yellowTipMat": (_hex_to_rgb(liv["shipAccent"]), accent_rough, accent_metal, 0.26),
        "mat_arwing_redTrimMat": (trim_rgb, accent_rough + 0.03, accent_metal, 0.20),
        "mat_arwing_pilotVisor": (trim_rgb, 0.18, 0.35, 0.25),
        "mat_arwing_glassMat": (_hex_to_rgb(liv["shipCanopy"]), 0.05, 0.48, 0.35),
    }
    updated = 0
    for m_name, (rgb, rough, metal, em) in mapping.items():
        mat = bpy.data.materials.get(m_name)
        if mat and _apply_pbr_to_blender_material(
            mat,
            base_rgb=rgb,
            roughness=rough,
            metalness=metal,
            emissive_int=em,
            force_emissive_color=True,
        ):
            updated += 1
    return updated


def _push_live_material_patch(scene, payload: dict):
    """Send a `material.patch` message over the Studio WebSocket client when connected."""
    from . import get_client

    client = get_client()
    if not client.is_connected():
        scene.ib_mat_status = "Applied locally (Offline)"
        return False
    client.send_message("material.patch", payload)
    scene.ib_mat_status = f"Pushed material.patch ({payload.get('entityId')})"
    return True


def _resolve_active_material(context):
    """Return the active mesh's material, or the first mesh material in the scene."""
    obj = getattr(context, "active_object", None)
    if obj and obj.type == "MESH" and obj.active_material:
        return obj.active_material
    for o in context.scene.objects:
        if o.type == "MESH" and o.data.materials and o.data.materials[0]:
            return o.data.materials[0]
    return None


def _apply_and_push_pbr_sliders(scene, context):
    """Apply current PBR slider values to the active Blender material and broadcast `material.patch`."""
    mat = _resolve_active_material(context)
    rgb = tuple(scene.ib_mat_base_color)
    if mat:
        _apply_pbr_to_blender_material(
            mat,
            base_rgb=rgb,
            roughness=scene.ib_mat_roughness,
            metalness=scene.ib_mat_metalness,
            emissive_int=scene.ib_mat_emissive_intensity,
            bump_scale=scene.ib_mat_bump_scale,
        )
    entity_id = getattr(scene, "ib_asset_entity_id", "arwing_mk4")
    payload = {
        "entityId": entity_id,
        "baseColor": _rgb_to_hex(rgb),
        "roughness": round(float(scene.ib_mat_roughness), 3),
        "metalness": round(float(scene.ib_mat_metalness), 3),
        "emissiveIntensity": round(float(scene.ib_mat_emissive_intensity), 3),
        "bumpScale": round(float(scene.ib_mat_bump_scale), 3),
    }
    if mat:
        payload["matName"] = mat.name
    _push_live_material_patch(scene, payload)


def _on_pbr_slider_update(self, context):
    """Auto-push PBR slider updates live when `ib_mat_auto_push` is enabled."""
    if not getattr(self, "ib_mat_auto_push", False):
        return
    _apply_and_push_pbr_sliders(self, context)


class IB_OT_SetMaterialPreview(bpy.types.Operator):
    """Switch all 3D Viewports to Material Preview (`MATERIAL`)."""

    bl_idname = "ib_studio.set_material_preview"
    bl_label = "Material Preview"
    bl_description = "Switch 3D Viewport to Material Preview (PBR textures + Baked AO)"

    def execute(self, context):
        """Switch viewport shading mode and record status."""
        n = set_viewport_material_preview(context)
        context.scene.ib_mat_status = f"Viewport -> MATERIAL ({n} view)"
        return {"FINISHED"}


class IB_OT_ApplyArwingLivery(bpy.types.Operator):
    """Apply selected Arwing livery & finish in Blender and broadcast to WebGL2."""

    bl_idname = "ib_studio.apply_arwing_livery"
    bl_label = "Apply Livery"
    bl_description = "Apply selected Arwing livery & finish in Blender and live WebGL2"

    def execute(self, context):
        """Update Arwing materials locally and push livery payload over WebSocket."""
        scene = context.scene
        liv = scene.ib_arwing_livery
        fin = scene.ib_arwing_finish
        count = apply_livery_to_blender_scene(liv, fin, scene=scene)
        _push_live_material_patch(scene, {"entityId": "arwing_mk4", "livery": liv, "finish": fin})
        self.report({"INFO"}, f"Livery {liv}/{fin} applied ({count} Blender mats)")
        return {"FINISHED"}


class IB_OT_PushMaterialPatch(bpy.types.Operator):
    """Apply PBR sliders locally and push `material.patch` to live WebGL2."""

    bl_idname = "ib_studio.push_material_patch"
    bl_label = "Push PBR Live"
    bl_description = "Apply PBR sliders to active material and broadcast material.patch (< 16 ms)"

    def execute(self, context):
        """Invoke shared PBR apply & push helper."""
        _apply_and_push_pbr_sliders(context.scene, context)
        return {"FINISHED"}


class IB_OT_ResetMaterialPatch(bpy.types.Operator):
    """Restore original runtime PBR parameters in WebGL2 for the active entity."""

    bl_idname = "ib_studio.reset_material_patch"
    bl_label = "Reset PBR"
    bl_description = "Restore original runtime PBR parameters in WebGL2 for active entity"

    def execute(self, context):
        """Broadcast a reset `material.patch` payload for the active material/entity."""
        scene = context.scene
        entity_id = getattr(scene, "ib_asset_entity_id", "arwing_mk4")
        mat = _resolve_active_material(context)
        payload = {"entityId": entity_id, "reset": True}
        if mat:
            payload["matName"] = mat.name
        _push_live_material_patch(scene, payload)
        return {"FINISHED"}


CLASSES = (
    IB_OT_SetMaterialPreview,
    IB_OT_ApplyArwingLivery,
    IB_OT_PushMaterialPatch,
    IB_OT_ResetMaterialPatch,
)


def register_props():
    """Register PBR material tweak & Arwing livery properties on `bpy.types.Scene`."""
    bpy.types.Scene.ib_arwing_livery = EnumProperty(
        name="Livery",
        items=[(k, v.get("label", k), f"Arwing livery {k}") for k, v in ARWING_LIVERIES.items()],
        default="CORNERIA",
    )
    bpy.types.Scene.ib_arwing_finish = EnumProperty(
        name="Finish",
        items=[("MATTE", "Matte", ""), ("SATIN", "Satin", ""), ("METALLIC", "Metallic", "")],
        default="SATIN",
    )
    bpy.types.Scene.ib_mat_base_color = FloatVectorProperty(
        name="Base Color",
        subtype="COLOR",
        size=3,
        min=0.0,
        max=1.0,
        default=(0.93, 0.95, 0.98),
        update=_on_pbr_slider_update,
    )
    bpy.types.Scene.ib_mat_roughness = FloatProperty(
        name="Roughness", min=0.0, max=1.0, default=0.34, update=_on_pbr_slider_update
    )
    bpy.types.Scene.ib_mat_metalness = FloatProperty(
        name="Metalness", min=0.0, max=1.0, default=0.24, update=_on_pbr_slider_update
    )
    bpy.types.Scene.ib_mat_emissive_intensity = FloatProperty(
        name="Emissive", min=0.0, max=8.0, default=0.0, update=_on_pbr_slider_update
    )
    bpy.types.Scene.ib_mat_bump_scale = FloatProperty(
        name="Normal Scale", min=0.0, max=4.0, default=1.0, update=_on_pbr_slider_update
    )
    bpy.types.Scene.ib_mat_auto_push = BoolProperty(name="Auto-Push Live", default=False)
    bpy.types.Scene.ib_mat_status = StringProperty(name="Material Status", default="Ready")


def unregister_props():
    """Unregister PBR material tweak & Arwing livery properties from `bpy.types.Scene`."""
    for prop in (
        "ib_arwing_livery",
        "ib_arwing_finish",
        "ib_mat_base_color",
        "ib_mat_roughness",
        "ib_mat_metalness",
        "ib_mat_emissive_intensity",
        "ib_mat_bump_scale",
        "ib_mat_auto_push",
        "ib_mat_status",
    ):
        if hasattr(bpy.types.Scene, prop):
            delattr(bpy.types.Scene, prop)


def draw_materials_panel(layout, context, connected):
    """Draw the PBR Materials & Liveries (Live) section in the Iron Bastion N-Panel."""
    _ = connected
    scene = context.scene
    box = layout.box()
    box.label(text="PBR Materials & Liveries (Live)", icon="MATERIAL")
    box.operator("ib_studio.set_material_preview", icon="SHADING_TEXTURE")

    if getattr(scene, "ib_asset_entity_id", "") == "arwing_mk4":
        row = box.row(align=True)
        row.prop(scene, "ib_arwing_livery", text="")
        row.prop(scene, "ib_arwing_finish", text="")
        box.operator("ib_studio.apply_arwing_livery", icon="COLOR")

    box.prop(scene, "ib_mat_base_color", text="Base Color")
    box.prop(scene, "ib_mat_roughness", slider=True)
    box.prop(scene, "ib_mat_metalness", slider=True)
    box.prop(scene, "ib_mat_emissive_intensity", slider=True)
    box.prop(scene, "ib_mat_bump_scale", slider=True)
    box.prop(scene, "ib_mat_auto_push")
    row = box.row(align=True)
    row.operator("ib_studio.push_material_patch", icon="EXPORT")
    row.operator("ib_studio.reset_material_patch", icon="LOOP_BACK")
    box.label(text=f"Mat: {getattr(scene, 'ib_mat_status', 'Ready')}", icon="INFO")
