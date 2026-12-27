"""3D corridor cage, v2 Bishop tube/fork/portal guides, BOSS_BACKDROP_CULL_Z plane, and ARENA_CLEAR_HALF_X guides."""

import math

import bpy

from . import blender_compat, corridor_math

GUIDE_COLLECTION_NAME = "IB_Level_Guides"
DEFAULT_CORRIDOR = {
    "boundX": 26.0,
    "minY": 2.2,
    "maxY": 20.5,
    "minZ": -310.0,
    "maxZ": 45.0,
    "plateauY": 0.0,
}

BRANCH_PALETTE = (
    (1.0, 0.24, 0.86, 0.92),  # magenta
    (0.24, 0.96, 0.48, 0.92),  # green
    (0.22, 0.88, 1.0, 0.92),  # cyan
    (1.0, 0.62, 0.16, 0.92),  # orange
)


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
        corr.update(
            {
                k: corridor_math.finite_or(v, corr[k])
                for k, v in corridor.items()
                if k in corr and isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
            }
        )
    ba = boss_arena if isinstance(boss_arena, dict) else {}

    bound_x = float(corr["boundX"])
    min_y = float(corr["minY"])
    max_y = float(corr["maxY"])
    min_z = float(corr["minZ"])
    max_z = float(corr["maxZ"])
    plateau_y = float(corr.get("plateauY", 0.0))
    cull_z = corridor_math.finite_or(ba.get("backdropCullZ"), -180.0)
    clear_half_x = corridor_math.finite_or(ba.get("clearHalfX"), 42.0)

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


def _build_wire_mesh(col, name, verts_three, edges, rgba):
    verts = [blender_compat.three_to_blender(c) for c in verts_three]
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


def _append_rect_frame(verts, edges, frame, u0, u1, v0, v1, include_horizon=False):
    base = len(verts)
    verts.extend(
        [
            corridor_math.rolled_section_point_three(frame, u0, v0),
            corridor_math.rolled_section_point_three(frame, u1, v0),
            corridor_math.rolled_section_point_three(frame, u1, v1),
            corridor_math.rolled_section_point_three(frame, u0, v1),
        ]
    )
    edges.extend([(base, base + 1), (base + 1, base + 2), (base + 2, base + 3), (base + 3, base)])
    if include_horizon:
        v_mid = 0.5 * (v0 + v1)
        h_idx = len(verts)
        verts.append(corridor_math.rolled_section_point_three(frame, u0, v_mid))
        verts.append(corridor_math.rolled_section_point_three(frame, u1, v_mid))
        edges.append((h_idx, h_idx + 1))


def _build_double_portal(col, name, frame, hw, v0, v1, rgba, margin=2.2):
    verts = []
    edges = []
    _append_rect_frame(verts, edges, frame, -hw, hw, v0, v1)
    _append_rect_frame(verts, edges, frame, -hw - margin, hw + margin, max(0.0, v0 - margin), v1 + margin)
    return _build_wire_mesh(col, name, verts, edges, rgba)


def _build_tube_mesh(col, name, compiled, start_s, end_s, stations, rgba, branch=None, rib_stride=3):
    span = max(0.0, end_s - start_s)
    verts = []
    edges = []
    step_s = span / float(max(1, stations - 1))
    for i in range(stations):
        s_val = start_s + i * step_s if i < stations - 1 else end_s
        fr = corridor_math.evaluate_corridor_spline(compiled, s_val, branch)
        hw = fr["halfWidth"]
        v0, v1 = fr["minY"], fr["maxY"]
        base = len(verts)
        verts.extend(
            [
                corridor_math.rolled_section_point_three(fr, -hw, v0),
                corridor_math.rolled_section_point_three(fr, hw, v0),
                corridor_math.rolled_section_point_three(fr, hw, v1),
                corridor_math.rolled_section_point_three(fr, -hw, v1),
            ]
        )
        if i > 0:
            prev = base - 4
            for k in range(4):
                edges.append((prev + k, base + k))
        if i == 0 or i == stations - 1 or (i % rib_stride == 0):
            edges.extend([(base, base + 1), (base + 1, base + 2), (base + 2, base + 3), (base + 3, base)])
            v_mid = 0.5 * (v0 + v1)
            h_idx = len(verts)
            verts.append(corridor_math.rolled_section_point_three(fr, -hw, v_mid))
            verts.append(corridor_math.rolled_section_point_three(fr, hw, v_mid))
            edges.append((h_idx, h_idx + 1))
    return _build_wire_mesh(col, name, verts, edges, rgba)


def _build_fork_gate_wire(col, name, frame, rgba):
    hw = frame["halfWidth"]
    v0, v1 = frame["minY"], frame["maxY"]
    verts = []
    edges = []
    _append_rect_frame(verts, edges, frame, -hw, 0.0, v0, v1)
    _append_rect_frame(verts, edges, frame, 0.0, hw, v0, v1)
    # Central u = 0 divider pillar
    p_base = len(verts)
    for du in (-0.35, 0.35):
        verts.append(corridor_math.rolled_section_point_three(frame, du, max(0.0, v0 - 1.0)))
        verts.append(corridor_math.rolled_section_point_three(frame, du, v1 + 1.0))
    edges.extend(
        [(p_base, p_base + 1), (p_base + 2, p_base + 3), (p_base, p_base + 2), (p_base + 1, p_base + 3)]
    )
    return _build_wire_mesh(col, name, verts, edges, rgba)


def _build_v2_branch_split_guides(col, compiled, seg, created):
    seg_id = str(seg.get("id", "split"))
    start_s = float(seg.get("startS", 0.0))
    reconv_s = float(seg.get("reconvergeS", seg.get("endS", start_s + 100.0)))
    lead_s = float(seg.get("telegraphLeadS", corridor_math.MIN_BRANCH_TELEGRAPH_LEAD_S))

    tel_s = max(0.0, start_s - lead_s)
    tel_fr = corridor_math.evaluate_corridor_spline(compiled, tel_s)
    created.append(
        _build_double_portal(
            col,
            f"IB_Guide_V2_Telegraph_{seg_id}",
            tel_fr,
            tel_fr["halfWidth"],
            tel_fr["minY"],
            tel_fr["maxY"],
            (1.0, 0.92, 0.18, 0.95),
        )
    )

    fork_fr = corridor_math.evaluate_corridor_spline(compiled, start_s)
    created.append(
        _build_fork_gate_wire(col, f"IB_Guide_V2_ForkGate_{seg_id}", fork_fr, (1.0, 0.56, 0.12, 0.95))
    )

    rec_fr = corridor_math.evaluate_corridor_spline(compiled, reconv_s)
    created.append(
        _build_double_portal(
            col,
            f"IB_Guide_V2_Reconverge_{seg_id}",
            rec_fr,
            rec_fr["halfWidth"],
            rec_fr["minY"],
            rec_fr["maxY"],
            (1.0, 0.82, 0.24, 0.95),
        )
    )

    branches = seg.get("branches") if isinstance(seg.get("branches"), dict) else {}
    for b_idx, (b_id, b_def) in enumerate(branches.items()):
        if b_id in corridor_math.DANGEROUS_BRANCH_KEYS or not isinstance(b_def, dict):
            continue
        delta = corridor_math.compile_branch_delta(b_id, b_def, start_s, reconv_s)
        span = max(0.0, reconv_s - start_s)
        b_stations = max(16, min(64, round(span / 24.0) + 1))
        rgba = BRANCH_PALETTE[b_idx % len(BRANCH_PALETTE)]
        created.append(
            _build_tube_mesh(
                col,
                f"IB_Guide_V2_Branch_{seg_id}_{b_id}",
                compiled,
                start_s,
                reconv_s,
                b_stations,
                rgba,
                branch=delta,
                rib_stride=max(2, b_stations // 4),
            )
        )


def build_corridor_v2_guides(corridor_spline, segments=None, boss_arena=None):
    """Build or refresh v2 rolled Bishop tube, centerline, segment/fork/telegraph portals & boss cull plane."""
    compiled = corridor_math.compile_corridor_spline(corridor_spline)
    total_len = compiled["totalLength"]
    stations = max(24, min(180, round(total_len / 20.0) + 1))
    rib_stride = max(1, round(60.0 / max(total_len / float(max(1, stations - 1)), 1.0)))

    _clear_collection(GUIDE_COLLECTION_NAME)
    col = _get_or_create_collection(GUIDE_COLLECTION_NAME)
    created = []

    created.append(
        _build_tube_mesh(
            col,
            "IB_Guide_V2_BishopTube",
            compiled,
            0.0,
            total_len,
            stations,
            (0.22, 0.85, 1.0, 0.92),
            branch=None,
            rib_stride=rib_stride,
        )
    )

    center_verts = []
    center_edges = []
    for i in range(stations):
        s_val = (total_len * i) / float(max(1, stations - 1))
        fr = corridor_math.evaluate_corridor_spline(compiled, s_val)
        center_verts.append((fr["px"], fr["py"], fr["pz"]))
        if i > 0:
            center_edges.append((i - 1, i))
    created.append(
        _build_wire_mesh(col, "IB_Guide_V2_Centerline", center_verts, center_edges, (0.85, 0.96, 1.0, 0.9))
    )

    segs = list(segments) if isinstance(segments, (list, tuple)) else []
    for s_idx, seg in enumerate(segs):
        if not isinstance(seg, dict):
            continue
        seg_id = str(seg.get("id", f"seg_{s_idx:02d}"))
        start_s = float(seg.get("startS", 0.0))
        st_fr = corridor_math.evaluate_corridor_spline(compiled, start_s)
        sv, se = [], []
        _append_rect_frame(
            sv, se, st_fr, -st_fr["halfWidth"], st_fr["halfWidth"], st_fr["minY"], st_fr["maxY"]
        )
        created.append(
            _build_wire_mesh(col, f"IB_Guide_V2_SegPortal_{seg_id}", sv, se, (0.36, 0.96, 0.88, 0.85))
        )
        if seg.get("kind") == "branch_split":
            _build_v2_branch_split_guides(col, compiled, seg, created)
        if s_idx == len(segs) - 1:
            end_s = float(seg.get("reconvergeS", seg.get("endS", total_len)))
            end_fr = corridor_math.evaluate_corridor_spline(compiled, end_s)
            ev, ee = [], []
            _append_rect_frame(
                ev, ee, end_fr, -end_fr["halfWidth"], end_fr["halfWidth"], end_fr["minY"], end_fr["maxY"]
            )
            created.append(
                _build_wire_mesh(col, f"IB_Guide_V2_SegPortal_{seg_id}_End", ev, ee, (0.36, 0.96, 0.88, 0.85))
            )

    ba = boss_arena if isinstance(boss_arena, dict) else {}
    raw_anchor = corridor_math.finite_or(ba.get("anchorS"), 0.0)
    anchor_s = min(raw_anchor if raw_anchor > 0.0 else total_len, total_len)
    raw_cull_s = ba.get("backdropCullS")
    raw_cull_z = ba.get("backdropCullZ")
    if isinstance(raw_cull_s, (int, float)) and not isinstance(raw_cull_s, bool) and math.isfinite(raw_cull_s):
        cull_dist = max(0.0, float(raw_cull_s))
    elif (
        isinstance(raw_cull_z, (int, float)) and not isinstance(raw_cull_z, bool) and math.isfinite(raw_cull_z)
    ):
        cull_dist = abs(float(raw_cull_z))
    else:
        cull_dist = 180.0
    cull_s = max(0.0, anchor_s - cull_dist)
    raw_clear = corridor_math.finite_or(ba.get("clearHalfX"), 0.0)
    clear_hw = raw_clear if raw_clear > 0.0 else 42.0

    anchor_fr = corridor_math.evaluate_corridor_spline(compiled, anchor_s)
    created.append(
        _build_double_portal(
            col,
            "IB_Guide_V2_BossAnchor",
            anchor_fr,
            max(anchor_fr["halfWidth"], clear_hw * 0.65),
            0.0,
            anchor_fr["maxY"] + 8.0,
            (1.0, 0.2, 0.32, 0.95),
        )
    )

    cull_fr = corridor_math.evaluate_corridor_spline(compiled, cull_s)
    cull_hw = clear_hw + 12.0
    cull_h = cull_fr["maxY"] + 12.0
    created.append(
        _build_plane_quad(
            col,
            "IB_Guide_V2_BossCullPlane",
            [
                corridor_math.rolled_section_point_three(cull_fr, -cull_hw, 0.0),
                corridor_math.rolled_section_point_three(cull_fr, cull_hw, 0.0),
                corridor_math.rolled_section_point_three(cull_fr, cull_hw, cull_h),
                corridor_math.rolled_section_point_three(cull_fr, -cull_hw, cull_h),
            ],
            (1.0, 0.28, 0.36, 0.28),
            "IB_Mat_Guide_BossCull",
        )
    )
    return created


def toggle_corridor_guides():
    """Toggle visibility of `IB_Level_Guides` (rebuilding v1 or v2 guides if absent)."""
    col = bpy.data.collections.get(GUIDE_COLLECTION_NAME)
    if col is None or len(col.objects) == 0:
        scene = getattr(bpy.context, "scene", None)
        if scene and str(getattr(scene, "ib_level_schema_version", "1")) == "2":
            from . import ops_level

            doc = ops_level.serialize_scene_to_level_doc(bpy.context)
            if isinstance(doc.get("corridorSpline"), dict):
                build_corridor_v2_guides(doc["corridorSpline"], doc.get("segments"), doc.get("bossArena"))
                return True
        build_corridor_guides()
        return True
    next_hide = not col.hide_viewport
    col.hide_viewport = next_hide
    return not next_hide
