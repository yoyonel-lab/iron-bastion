"""Live PBR Material Tweaks, Material Preview toggle & Arwing Livery Selector for Iron Bastion Studio."""

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, FloatVectorProperty, StringProperty

ARWING_LIVERIES = {
    "CORNERIA": ("Corneria Classic", "#eef3fa", "#1640c4", "#ffd800", "#e61e2a", "#081a38", "SATIN"),
    "STAR_WOLF": ("Star Wolf", "#3e4756", "#b81d38", "#ff8c1a", "#cfd8e6", "#380814", "METALLIC"),
    "STEALTH": ("Stealth Carbon", "#222a38", "#2d3f5e", "#00e5ff", "#22d3ee", "#050c18", "MATTE"),
    "VALKYRIE": ("Valkyrie Gold", "#f7f3e8", "#c99324", "#22e58c", "#1d4ed8", "#2a1c06", "METALLIC"),
    "CRIMSON_ACE": ("Crimson Ace", "#c41e2e", "#e6edf7", "#ffd800", "#1a202c", "#281a04", "SATIN"),
    "EMERALD_VIPER": ("Emerald Viper", "#1c5c3b", "#bdd0d8", "#a8f028", "#f59e0b", "#06261a", "SATIN"),
}

ARWING_FINISHES = {
    "MATTE": (0.54, 0.10, 0.50, 0.34, 0.48, 0.10),
    "SATIN": (0.24, 0.22, 0.26, 0.78, 0.25, 0.18),
    "METALLIC": (0.14, 0.62, 0.15, 0.92, 0.16, 0.58),
}


def _hex_to_rgb(hex_str: str):
    h = hex_str.lstrip("#")
    return tuple(int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))


def _rgb_to_hex(rgb) -> str:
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


def _apply_pbr_to_blender_material(mat, base_rgb=None, roughness=None, metalness=None, emissive_int=None, bump_scale=None):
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
            if em_col[0] + em_col[1] + em_col[2] < 1e-4:
                bsdf.inputs["Emission Color"].default_value = (base_rgb[0], base_rgb[1], base_rgb[2], 1.0)
    if bump_scale is not None and "IB_NormalMap" in nt.nodes:
        nt.nodes["IB_NormalMap"].inputs["Strength"].default_value = max(0.0, min(4.0, float(bump_scale)))
    return True


def apply_livery_to_blender_scene(livery_key: str, finish_key: str):
    """Apply an Arwing livery & finish preset directly to Arwing materials in the active Blender scene."""
    liv = ARWING_LIVERIES.get(livery_key)
    fin = ARWING_FINISHES.get(finish_key)
    if not liv or not fin:
        return 0
    _label, primary, secondary, accent, trim, canopy, _def_fin = liv
    wr, wm, br, bm, ar, am = fin
    mapping = {
        "mat_arwing_whiteMat": (_hex_to_rgb(primary), wr, wm, None),
        "mat_arwing_blueMat": (_hex_to_rgb(secondary), br, bm, 0.18),
        "mat_arwing_yellowTipMat": (_hex_to_rgb(accent), ar, am, 0.26),
        "mat_arwing_redTrimMat": (_hex_to_rgb(trim), ar + 0.03, am, 0.20),
        "mat_arwing_glassMat": (_hex_to_rgb(canopy), 0.05, 0.48, 0.35),
    }
    updated = 0
    for m_name, (rgb, r, mt, em) in mapping.items():
        mat = bpy.data.materials.get(m_name)
        if mat and _apply_pbr_to_blender_material(mat, base_rgb=rgb, roughness=r, metalness=mt, emissive_int=em):
            updated += 1
    return updated


def _push_live_material_patch(scene, payload: dict):
    from . import get_client

    client = get_client()
    if not client.is_connected():
        scene.ib_mat_status = "Applied locally (Offline)"
        return False
    client.send_message("material.patch", payload)
    scene.ib_mat_status = f"Pushed material.patch ({payload.get('entityId')})"
    return True


def _resolve_active_material(context):
    obj = getattr(context, "active_object", None)
    if obj and obj.type == "MESH" and obj.active_material:
        return obj.active_material
    for o in context.scene.objects:
        if o.type == "MESH" and o.data.materials and o.data.materials[0]:
            return o.data.materials[0]
    return None


def _on_pbr_slider_update(self, context):
    if not getattr(self, "ib_mat_auto_push", False):
        return
    mat = _resolve_active_material(context)
    rgb = tuple(self.ib_mat_base_color)
    if mat:
        _apply_pbr_to_blender_material(
            mat,
            base_rgb=rgb,
            roughness=self.ib_mat_roughness,
            metalness=self.ib_mat_metalness,
            emissive_int=self.ib_mat_emissive_intensity,
            bump_scale=self.ib_mat_bump_scale,
        )
    entity_id = getattr(self, "ib_asset_entity_id", "arwing_mk4")
    payload = {
        "entityId": entity_id,
        "baseColor": _rgb_to_hex(rgb),
        "roughness": round(float(self.ib_mat_roughness), 3),
        "metalness": round(float(self.ib_mat_metalness), 3),
        "emissiveIntensity": round(float(self.ib_mat_emissive_intensity), 3),
        "bumpScale": round(float(self.ib_mat_bump_scale), 3),
    }
    if mat:
        payload["matName"] = mat.name
    _push_live_material_patch(self, payload)


class IB_OT_SetMaterialPreview(bpy.types.Operator):
    bl_idname = "ib_studio.set_material_preview"
    bl_label = "Material Preview"
    bl_description = "Switch 3D Viewport to Material Preview (PBR textures + Baked AO)"

    def execute(self, context):
        n = set_viewport_material_preview(context)
        context.scene.ib_mat_status = f"Viewport -> MATERIAL ({n} view)"
        return {"FINISHED"}


class IB_OT_ApplyArwingLivery(bpy.types.Operator):
    bl_idname = "ib_studio.apply_arwing_livery"
    bl_label = "Apply Livery"
    bl_description = "Apply selected Arwing livery & finish in Blender and live WebGL2"

    def execute(self, context):
        scene = context.scene
        liv = scene.ib_arwing_livery
        fin = scene.ib_arwing_finish
        count = apply_livery_to_blender_scene(liv, fin)
        _push_live_material_patch(scene, {"entityId": "arwing_mk4", "livery": liv, "finish": fin})
        self.report({"INFO"}, f"Livery {liv}/{fin} applied ({count} Blender mats)")
        return {"FINISHED"}


class IB_OT_PushMaterialPatch(bpy.types.Operator):
    bl_idname = "ib_studio.push_material_patch"
    bl_label = "Push PBR Live"
    bl_description = "Apply PBR sliders to active material and broadcast material.patch (< 16 ms)"

    def execute(self, context):
        scene = context.scene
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
        return {"FINISHED"}


class IB_OT_ResetMaterialPatch(bpy.types.Operator):
    bl_idname = "ib_studio.reset_material_patch"
    bl_label = "Reset PBR"
    bl_description = "Restore original runtime PBR parameters in WebGL2 for active entity"

    def execute(self, context):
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
    bpy.types.Scene.ib_arwing_livery = EnumProperty(
        name="Livery",
        items=[(k, v[0], f"Arwing livery {k}") for k, v in ARWING_LIVERIES.items()],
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
