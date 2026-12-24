"""3D corridor cage, BOSS_BACKDROP_CULL_Z plane, and ARENA_CLEAR_HALF_X guides for Blender 5.3.0."""

import bpy

from . import blender_compat

GUIDE_COLLECTION_NAME = "IB_Level_Guides"
DEFAULT_CORRIDOR = {
    "boundX": 26.0,
    "minY": 2.2,
    "maxY": 20.5,
    "minZ": -310.0,
    "maxZ": 45.0,
    "plateauY": 0.0,
}


def _get_or_create_collection(name, parent=None):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        target = parent if parent is not None else bpy.context.scene.collection
        target.children.link(col)
    return col


def _clear_collection(name):
    col = bpy.data.collections.get(name)
    if col is None:
        return
    for obj in list(col.objects):
        data = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if data and getattr(data, "users", 0) == 0:
            if isinstance(data, bpy.types.Mesh):
                bpy.data.meshes.remove(data)
            elif isinstance(data, bpy.types.Curve):
                bpy.data.curves.remove(data)


def _ensure_guide_material(name, rgba):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat.node_tree else None
    if bsdf:
        bsdf.inputs["Base Color"].default_value = rgba
        if "Alpha" in bsdf.inputs:
            bsdf.inputs["Alpha"].default_value = rgba[3]
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (rgba[0], rgba[1], rgba[2], 1.0)
        if "Emission Strength" in bsdf.inputs:
            bsdf.inputs["Emission Strength"].default_value = 0.65
    mat.diffuse_color = rgba
    return mat


def _build_wire_box(col, name, x0, x1, y0_three, y1_three, z0_three, z1_three, rgba):
    corners_three = [
        (x0, y0_three, z0_three),
        (x1, y0_three, z0_three),
        (x1, y1_three, z0_three),
        (x0, y1_three, z0_three),
        (x0, y0_three, z1_three),
        (x1, y0_three, z1_three),
        (x1, y1_three, z1_three),
        (x0, y1_three, z1_three),
    ]
    verts = [blender_compat.three_to_blender(c) for c in corners_three]
    edges = [
        (0, 1),
        (1, 2),
        (2, 3),
        (3, 0),
        (4, 5),
        (5, 6),
        (6, 7),
        (7, 4),
        (0, 4),
        (1, 5),
        (2, 6),
        (3, 7),
    ]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, edges, [])
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    obj.display_type = "WIRE"
    obj.color = rgba
    obj.hide_render = True
    obj["ib_guide"] = True
    col.objects.link(obj)
    return obj


def _build_plane_quad(col, name, corners_three, rgba, mat_name):
    verts = [blender_compat.three_to_blender(c) for c in corners_three]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], [(0, 1, 2, 3)])
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    obj.color = rgba
    obj.display_type = "SOLID"
    obj.show_wire = True
    obj.hide_render = True
    obj["ib_guide"] = True
    mat = _ensure_guide_material(mat_name, rgba)
    obj.data.materials.append(mat)
    col.objects.link(obj)
    return obj


def build_corridor_guides(corridor=None, boss_arena=None, waterfall=None):
    """Build or refresh the 3D corridor cage, BOSS_BACKDROP_CULL_Z plane, and ARENA_CLEAR_HALF_X lanes."""
    corr = dict(DEFAULT_CORRIDOR)
    if isinstance(corridor, dict):
        corr.update({k: float(v) for k, v in corridor.items() if isinstance(v, (int, float))})
    ba = boss_arena if isinstance(boss_arena, dict) else {}

    bound_x = float(corr["boundX"])
    min_y = float(corr["minY"])
    max_y = float(corr["maxY"])
    min_z = float(corr["minZ"])
    max_z = float(corr["maxZ"])
    plateau_y = float(corr.get("plateauY", 0.0))
    cull_z = float(ba.get("backdropCullZ", -180.0))
    clear_half_x = float(ba.get("clearHalfX", 42.0))

    _clear_collection(GUIDE_COLLECTION_NAME)
    col = _get_or_create_collection(GUIDE_COLLECTION_NAME)
    created = []

    created.append(
        _build_wire_box(
            col,
            "IB_Guide_CorridorCage",
            -bound_x,
            bound_x,
            min_y + plateau_y,
            max_y + plateau_y,
            min_z,
            max_z,
            (0.22, 0.85, 1.0, 0.9),
        )
    )

    cull_h = max_y + plateau_y + 12.0
    created.append(
        _build_plane_quad(
            col,
            "IB_Guide_BossCullPlane",
            [
                (-clear_half_x - 12.0, 0.0, cull_z),
                (clear_half_x + 12.0, 0.0, cull_z),
                (clear_half_x + 12.0, cull_h, cull_z),
                (-clear_half_x - 12.0, cull_h, cull_z),
            ],
            (1.0, 0.28, 0.36, 0.28),
            "IB_Mat_Guide_BossCull",
        )
    )

    for sign, suffix in ((-1.0, "L"), (1.0, "R")):
        x_wall = sign * clear_half_x
        created.append(
            _build_wire_box(
                col,
                f"IB_Guide_ArenaClear_{suffix}",
                x_wall - 0.15,
                x_wall + 0.15,
                0.0,
                max_y + plateau_y + 4.0,
                min_z,
                max_z,
                (1.0, 0.72, 0.18, 0.75),
            )
        )

    if plateau_y > 0.01:
        created.append(
            _build_plane_quad(
                col,
                "IB_Guide_PlateauY",
                [
                    (-bound_x, plateau_y, min_z),
                    (bound_x, plateau_y, min_z),
                    (bound_x, plateau_y, max_z),
                    (-bound_x, plateau_y, max_z),
                ],
                (0.2, 0.9, 0.55, 0.16),
                "IB_Mat_Guide_Plateau",
            )
        )

    if isinstance(waterfall, dict) and isinstance(waterfall.get("startZ"), (int, float)):
        wf_z = float(waterfall["startZ"])
        created.append(
            _build_wire_box(
                col,
                "IB_Guide_WaterfallLip",
                -bound_x,
                bound_x,
                0.0,
                float(waterfall.get("dropHeight", 14.0)),
                wf_z - 1.0,
                wf_z + 1.0,
                (0.3, 0.95, 0.85, 0.9),
            )
        )

    return created


def toggle_corridor_guides():
    """Toggle visibility of `IB_Level_Guides` (building default guides if absent)."""
    col = bpy.data.collections.get(GUIDE_COLLECTION_NAME)
    if col is None or len(col.objects) == 0:
        build_corridor_guides()
        return True
    next_hide = not col.hide_viewport
    col.hide_viewport = next_hide
    return not next_hide
