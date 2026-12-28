"""Bootstrap Iron Bastion Studio addon from current repo/worktree `$IB_ROOT`.

Always unloads any stale installed Blender extension copy (`bl_ext.user_default.iron_bastion_studio`
or older `iron_bastion_studio`) before registering `$IB_ROOT/blender/iron_bastion_studio`, wires
both `ib_asset_repo_root` and `ib_level_repo_root`, syncs the Asset Library, connects Live-Sync,
and optionally opens a biome (`IB_AUTO_BIOME=ocean|canyon|amazon`) framed on `IB_Labo_Cam`.
"""

import contextlib
import os
import sys

import bpy


def _unload_stale_addon():
    for mod_name in list(sys.modules):
        is_root = mod_name in ("iron_bastion_studio", "bl_ext.user_default.iron_bastion_studio")
        is_sub = mod_name.startswith(("iron_bastion_studio.", "bl_ext.user_default.iron_bastion_studio."))
        if not (is_root or is_sub):
            continue
        mod = sys.modules.get(mod_name)
        if is_root and hasattr(mod, "unregister"):
            with contextlib.suppress(RuntimeError, AttributeError, ValueError, TypeError):
                mod.unregister()
        sys.modules.pop(mod_name, None)


def _sync_asset_library(root):
    fp = bpy.context.preferences.filepaths
    lib_dir = os.path.join(root, "assets-src", "blender")
    lib = next((item for item in fp.asset_libraries if item.name == "Iron Bastion"), None)
    if lib is None:
        fp.asset_libraries.new(name="Iron Bastion", directory=lib_dir)
    else:
        lib.path = lib_dir


def _schedule_auto_biome(root, biome_key):
    def _apply():
        import iron_bastion_studio

        scene = bpy.context.scene
        for obj in list(bpy.data.objects):
            if obj.name in ("Cube", "Light", "Camera"):
                bpy.data.objects.remove(obj, do_unlink=True)
        scene.ib_asset_repo_root = root
        if hasattr(scene, "ib_level_repo_root"):
            scene.ib_level_repo_root = root
        scene.ib_biome_key = biome_key
        scene.ib_biome_labo_stage = True
        iron_bastion_studio.ops_biome.load_biome_json_into_scene(scene, biome_key, root)
        iron_bastion_studio.biome_preview_stage.ensure_labo_camera(scene, activate_viewport=True)
        for win in getattr(bpy.context.window_manager, "windows", ()):
            for area in win.screen.areas:
                if area.type != "VIEW_3D":
                    continue
                area.spaces.active.show_region_ui = True
                win_reg = next((r for r in area.regions if r.type == "WINDOW"), None)
                if win_reg is not None:
                    with (
                        contextlib.suppress(RuntimeError),
                        bpy.context.temp_override(window=win, area=area, region=win_reg),
                    ):
                        bpy.ops.view3d.view_center_camera()
                area.tag_redraw()
        return None

    bpy.app.timers.register(_apply, first_interval=0.2)


def _schedule_auto_fx(root):
    def _apply():
        import iron_bastion_studio

        scene = getattr(bpy.context, "scene", None)
        if scene is None:
            return None
        scene.ib_asset_repo_root = root
        if hasattr(scene, "ib_level_repo_root"):
            scene.ib_level_repo_root = root
        with contextlib.suppress(Exception):
            iron_bastion_studio.ops_fx.load_vfx_into_scene(scene, root, profile_key="canonical")
        with contextlib.suppress(Exception):
            iron_bastion_studio.ops_materials.set_viewport_material_preview(bpy.context)
        for win in getattr(bpy.context.window_manager, "windows", ()):
            screen = getattr(win, "screen", None)
            if screen is None:
                continue
            for area in screen.areas:
                if area.type != "VIEW_3D":
                    continue
                active_space = getattr(area.spaces, "active", None)
                if active_space is not None:
                    active_space.show_region_ui = True
                for reg in area.regions:
                    if reg.type == "UI":
                        with contextlib.suppress(AttributeError, RuntimeError):
                            reg.active_panel_category = "IB FX"
                win_reg = next((r for r in area.regions if r.type == "WINDOW"), None)
                if win_reg is not None:
                    with (
                        contextlib.suppress(RuntimeError),
                        bpy.context.temp_override(window=win, area=area, region=win_reg),
                    ):
                        bpy.ops.view3d.view_all(center=False)
                area.tag_redraw()
        return None

    bpy.app.timers.register(_apply, first_interval=0.2)


def _schedule_auto_ui(root):
    def _apply():
        import iron_bastion_studio

        scene = getattr(bpy.context, "scene", None)
        if scene is None:
            return None
        scene.ib_asset_repo_root = root
        if hasattr(scene, "ib_level_repo_root"):
            scene.ib_level_repo_root = root
        with contextlib.suppress(Exception):
            iron_bastion_studio.ops_ui.load_ui_jsons_into_scene(scene, root)
        with contextlib.suppress(Exception):
            iron_bastion_studio.gizmos_safezones.stage_iso_ui_world(
                bpy.context,
                repo_root=root,
                biome_key="ocean",
                preview_state="CORRIDOR",
                activate_viewport=True,
            )
            scene.ib_ui_show_hud_backdrop = True
            scene.ib_ui_show_safezones = False
            scene.ib_ui_status = "UI Studio 1:1 pret"
        with contextlib.suppress(Exception):
            bpy.context.preferences.system.use_region_overlap = False
        with contextlib.suppress(Exception):
            iron_bastion_studio.gizmos_safezones.frame_camera_beside_npanel(bpy.context)
        with contextlib.suppress(Exception):
            iron_bastion_studio.ops_ui.schedule_live_hud_render(bpy.context, delay_s=0.35)
        return None

    bpy.app.timers.register(_apply, first_interval=0.2)


def _focus_cinematics_view3d(area):
    active_space = getattr(area.spaces, "active", None)
    if active_space is not None:
        active_space.show_region_ui = True
        if hasattr(active_space, "region_3d"):
            active_space.region_3d.view_perspective = "CAMERA"
    for reg in area.regions:
        if reg.type == "UI":
            with contextlib.suppress(AttributeError, RuntimeError):
                reg.active_panel_category = "IB Cinematics"
    area.tag_redraw()


def _ensure_cinematics_timeline(win, screen):
    if any(a.type == "DOPESHEET_EDITOR" and a.height >= 180 for a in screen.areas):
        return
    v3d = next((a for a in screen.areas if a.type == "VIEW_3D"), None)
    win_reg = next((r for r in v3d.regions if r.type == "WINDOW"), None) if v3d else None
    if v3d is None or win_reg is None:
        return
    with (
        contextlib.suppress(RuntimeError),
        bpy.context.temp_override(window=win, area=v3d, region=win_reg),
    ):
        bpy.ops.screen.area_split(direction="HORIZONTAL", factor=0.28)
    lowest = min((a for a in screen.areas if a.type == "VIEW_3D"), key=lambda a: a.y, default=None)
    if lowest is not None and lowest is not v3d:
        lowest.type = "DOPESHEET_EDITOR"
        with contextlib.suppress(AttributeError, TypeError):
            lowest.spaces.active.mode = "TIMELINE"


def _schedule_auto_cinematics(root):
    def _apply():
        import iron_bastion_studio

        scene = getattr(bpy.context, "scene", None)
        if scene is None:
            return None
        for obj in list(bpy.data.objects):
            if obj.name in ("Cube", "Light", "Camera"):
                bpy.data.objects.remove(obj, do_unlink=True)
        scene.ib_asset_repo_root = root
        if hasattr(scene, "ib_level_repo_root"):
            scene.ib_level_repo_root = root
        seq_id = os.environ.get("IB_CINEMA_SEQ", "").strip() or "s1_boss_reveal"
        try:
            iron_bastion_studio.ops_cinematics.load_cinematic_sequence(
                bpy.context, seq_id, root, load_stage=True, build_rigs=True, sync_audio=True
            )
            scene.ib_cinema_live_scrub = True
        except (OSError, RuntimeError, ValueError, TypeError, AttributeError, KeyError) as exc:
            print(f"[IronBastionStudio] Auto-cinematics warning: {exc}")
        try:
            iron_bastion_studio.ops_materials.set_viewport_material_preview(bpy.context)
        except (OSError, RuntimeError, ValueError, TypeError, AttributeError) as exc:
            print(f"[IronBastionStudio] Auto-cinematics warning: {exc}")
        for win in getattr(bpy.context.window_manager, "windows", ()):
            screen = getattr(win, "screen", None)
            if screen is None:
                continue
            for area in screen.areas:
                if area.type == "VIEW_3D":
                    _focus_cinematics_view3d(area)
            _ensure_cinematics_timeline(win, screen)
        with contextlib.suppress(Exception):
            iron_bastion_studio.ops_cinematics.focus_cinematics_workspace(bpy.context, show_vse=False)
        return None

    bpy.app.timers.register(_apply, first_interval=0.25)


def main():
    """Register current repo's Iron Bastion Studio addon and configure scene/UI."""
    root = os.environ.get("IB_ROOT", "").strip() or os.path.abspath(
        os.path.join(os.path.dirname(__file__), "..", "..")
    )
    os.environ["IB_ROOT"] = root
    os.environ["IRON_BASTION_REPO_ROOT"] = root

    _unload_stale_addon()
    blender_dir = os.path.join(root, "blender")
    if blender_dir not in sys.path:
        sys.path.insert(0, blender_dir)

    import iron_bastion_studio

    iron_bastion_studio.register()

    scene = bpy.context.scene
    scene.ib_asset_repo_root = root
    if hasattr(scene, "ib_level_repo_root"):
        scene.ib_level_repo_root = root

    eid = os.environ.get("IB_STUDIO_ENTITY") or scene.get("ib_entity_id")
    if eid and hasattr(scene, "ib_asset_entity_id"):
        with contextlib.suppress(TypeError, ValueError):
            scene.ib_asset_entity_id = eid

    _sync_asset_library(root)
    iron_bastion_studio.ops_materials.set_viewport_material_preview(bpy.context)
    iron_bastion_studio.maybe_auto_connect(force=True)

    auto_biome = os.environ.get("IB_AUTO_BIOME", "").strip().lower()
    if auto_biome in ("ocean", "canyon", "amazon"):
        _schedule_auto_biome(root, auto_biome)
    elif os.environ.get("IB_AUTO_FX", "").strip() == "1":
        _schedule_auto_fx(root)
    elif os.environ.get("IB_AUTO_UI", "").strip() == "1":
        _schedule_auto_ui(root)
    elif os.environ.get("IB_AUTO_CINEMATICS", "").strip() == "1":
        _schedule_auto_cinematics(root)


if __name__ == "__main__":
    main()
