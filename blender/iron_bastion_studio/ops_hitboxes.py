"""Wireframe OBB Hitbox Overlay (`IB_Hitbox_OBB`) for Iron Bastion Studio."""

import json
from pathlib import Path

import bmesh
import bpy
from bpy.props import BoolProperty, StringProperty
from mathutils import Euler, Matrix

from . import blender_compat

OBB_COL_NAME = "IB_Hitbox_OBB"
_SPECS_PATH = Path(__file__).with_name("hitbox_specs.json")

_ROLE_COLORS = {
    "critical": (1.0, 0.2, 0.2, 1.0),
    "weakpoint": (1.0, 0.88, 0.15, 1.0),
    "armor": (0.6, 0.72, 0.88, 1.0),
    "body": (0.2, 0.85, 1.0, 1.0),
    "limb": (0.58, 0.65, 0.72, 1.0),
    "heavy_structure": (0.98, 0.57, 0.24, 1.0),
    "rock_terrain": (0.92, 0.35, 0.05, 1.0),
    "timber_structure": (0.98, 0.8, 0.08, 1.0),
    "floating_vessel": (0.22, 0.74, 0.97, 1.0),
    "foliage_canopy": (0.29, 0.87, 0.5, 1.0),
}


def load_hitbox_specs() -> dict:
    """Load pre-extracted physics OBB specs keyed by Studio entity ID."""
    if not _SPECS_PATH.exists():
        return {}
    return json.loads(_SPECS_PATH.read_text(encoding="utf-8")).get("entities", {})


def clear_hitbox_obb_overlay():
    """Remove the `IB_Hitbox_OBB` wireframe collection and orphan mesh datablocks."""
    col = bpy.data.collections.get(OBB_COL_NAME)
    if col is None:
        return 0
    count = len(col.objects)
    for obj in list(col.objects):
        mesh = obj.data if obj.type == "MESH" else None
        bpy.data.objects.remove(obj, do_unlink=True)
        if mesh and mesh.users == 0:
            bpy.data.meshes.remove(mesh)
    bpy.data.collections.remove(col)
    return count


def _three_rot_to_blender_euler(rx: float, ry: float, rz: float):
    # Three.js (X, Y, Z) -> Blender (X, -Z, Y): basis matrix M where v_bl = M * v_three
    m_conv = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))
    r_three = Euler((rx, ry, rz), "XYZ").to_matrix()
    r_bl = m_conv @ r_three @ m_conv.transposed()
    return r_bl.to_euler("XYZ")


def build_hitbox_obb_overlay(context, entity_id: str) -> int:
    """Create wireframe `IB_Hitbox_OBB` boxes matching exact physics specs for `entity_id`."""
    clear_hitbox_obb_overlay()
    specs = load_hitbox_specs()
    boxes = specs.get(entity_id, [])
    if not boxes:
        return 0

    col = bpy.data.collections.new(OBB_COL_NAME)
    context.scene.collection.children.link(col)

    for idx, box in enumerate(boxes):
        cx, cy, cz = box.get("center", [0.0, 0.0, 0.0])
        hx, hy, hz = box.get("half", [0.5, 0.5, 0.5])
        rx, ry, rz = box.get("rot", [0.0, 0.0, 0.0])
        role = str(box.get("role", "body"))
        bid = str(box.get("id", f"obb_{idx}"))

        mesh = bpy.data.meshes.new(f"IB_OBB_{bid}")
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=2.0)
        for v in bm.verts:
            # Three half (hx, hy, hz) -> Blender local half (hx, hz, hy)
            v.co.x *= max(0.01, float(hx))
            v.co.y *= max(0.01, float(hz))
            v.co.z *= max(0.01, float(hy))
        bm.to_mesh(mesh)
        bm.free()

        obj = bpy.data.objects.new(f"IB_OBB_{bid}", mesh)
        obj.location = blender_compat.three_to_blender((cx, cy, cz))
        obj.rotation_euler = _three_rot_to_blender_euler(rx, ry, rz)
        obj.display_type = "WIRE"
        obj.show_in_front = True
        obj.color = _ROLE_COLORS.get(role, (0.2, 0.85, 1.0, 1.0))
        obj["ib_hitbox_obb"] = True
        obj["ib_obb_role"] = role
        obj["ib_obb_entity"] = entity_id
        col.objects.link(obj)

    return len(boxes)


def _on_toggle_obb(self, context):
    if self.ib_show_hitbox_obb:
        eid = getattr(self, "ib_asset_entity_id", "arwing_mk4")
        n = build_hitbox_obb_overlay(context, eid)
        self.ib_obb_status = f"OBB: {n} boxes ({eid})"
    else:
        clear_hitbox_obb_overlay()
        self.ib_obb_status = "OBB: Hidden"


class IB_OT_ToggleHitboxObb(bpy.types.Operator):
    """Toggle wireframe physics OBB hitboxes (`IB_Hitbox_OBB`) for the active entity."""

    bl_idname = "ib_studio.toggle_hitbox_obb"
    bl_label = "Toggle OBB Hitboxes"
    bl_description = "Show or hide wireframe physics OBB hitboxes (`IB_Hitbox_OBB`) for active entity"

    def execute(self, context):
        """Flip the `ib_show_hitbox_obb` scene toggle."""
        scene = context.scene
        scene.ib_show_hitbox_obb = not scene.ib_show_hitbox_obb
        return {"FINISHED"}


CLASSES = (IB_OT_ToggleHitboxObb,)


def register_props():
    """Register OBB overlay scene properties."""
    bpy.types.Scene.ib_show_hitbox_obb = BoolProperty(
        name="Show OBB Hitboxes",
        default=False,
        update=_on_toggle_obb,
    )
    bpy.types.Scene.ib_obb_status = StringProperty(name="OBB Status", default="OBB: Hidden")


def unregister_props():
    """Unregister OBB overlay scene properties."""
    for prop in ("ib_show_hitbox_obb", "ib_obb_status"):
        if hasattr(bpy.types.Scene, prop):
            delattr(bpy.types.Scene, prop)


def draw_hitboxes_panel(layout, context):
    """Draw the Physics Hitboxes (OBB) overlay section in the N-Panel."""
    scene = context.scene
    box = layout.box()
    box.label(text="Physics Hitboxes (OBB)", icon="CUBE")
    row = box.row(align=True)
    row.prop(scene, "ib_show_hitbox_obb", text="Show IB_Hitbox_OBB", toggle=True)
    box.label(text=getattr(scene, "ib_obb_status", "OBB: Hidden"), icon="INFO")
