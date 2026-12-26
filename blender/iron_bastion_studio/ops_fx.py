"""Blender 5.3.0 FX & Post-FX Studio panel, live-sync operators, Sandbox & JSON persistence.

Follows Gate #0 UI/UX clarity:
1. Profil & Actions (Profile dropdown, FXAA Split toggle, Push, Save JSON, Reset + Live status)
2. Post-FX Cinema (AgX exposure, Kawase bloom, Grading, Vignette/CA/Grain/Sun Flare)
3. Couleurs HDR & FX (FACTION_ENERGY color+intensity, Pyro smoke, Water VFX)
4. Banc Sandbox (5 one-click FX buttons + Slow-Mo timeScale 0.1x..1.0x)
"""

import contextlib
import copy
import json
import os
import tempfile
import time

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, FloatVectorProperty, StringProperty

ALLOWED_VFX_FILES = ("postfx_profiles.json", "vfx_catalog.json")
SANDBOX_EFFECTS = (
    ("fireball", "Fireball", "LIGHT_SUN", "Explosion pyro PBR (core + shock + smoke)"),
    ("blast_wave", "Blast Wave", "FORCE_VORTEX", "Onde de choc refractee ecran + Nova"),
    ("roll_warp", "Roll Warp", "MOD_WAVE", "Distorsion plasma de tonneau Arwing"),
    ("boss_beam", "Boss Beam", "LIGHT_SPOT", "Faisceau laser HDR Boss + orbe de charge"),
    ("water_splash", "Water Splash", "MOD_FLUIDSIM", "Gerbes d'eau 3D + anneaux d'ecume"),
)
PROFILE_ITEMS = (
    ("canonical", "Canonical (Prod)", "Reglage officiel de production"),
    ("cinematic_warm", "Cinematic Warm", "Ambiance chaude soleil & bloom doux"),
    ("high_contrast_cyber", "High Contrast Cyber", "Contraste fort, ombres cyan, bloom vif"),
    ("clean_hud", "Clean Neutral", "Rendu neutre, grain et vignette reduits"),
)
ENERGY_ROLE_ITEMS = (
    ("arwingEngine", "Arwing Engine", "Reacteurs Arwing HDR"),
    ("playerBolt", "Player Bolt", "Tirs joueur HDR"),
    ("hyperBolt", "Hyper Bolt", "Tirs hyper-laser HDR"),
    ("bossMuzzle", "Boss Muzzle", "Canon Boss HDR"),
    ("bossCoreCrimson", "Boss Core", "Coeur Boss HDR"),
    ("fbCore", "Fireball Core", "Coeur d'explosion HDR"),
    ("fbShock", "Fireball Shock", "Onde d'explosion HDR"),
    ("hdrFlare", "HDR Flare", "Balise lumineuse HDR"),
    ("enemyBolt", "Enemy Bolt", "Tirs ennemis HDR"),
)
PYRO_PALETTE_ITEMS = (
    ("0", "Kerosene", "Palette explosion classique orange/feu"),
    ("1", "Nova Cyan", "Palette plasma cyan/bleu"),
    ("2", "Boss Crimson", "Palette boss cramoisi/magenta"),
)

_loading_fx_props = False
_last_live_push_s = 0.0
_LIVE_THROTTLE_S = 0.033
_pending_trailing_push = False
_staged_energy = {}


def resolve_confined_vfx_json(repo_root, filename):
    """Safely resolves `assets/studio/vfx/<filename>` with strict allowlist & realpath confinement."""
    if not isinstance(filename, str) or filename not in ALLOWED_VFX_FILES:
        raise ValueError(f"Disallowed VFX JSON filename: {filename!r}")
    if not repo_root or not os.path.isdir(repo_root):
        raise ValueError("Invalid repository root path")
    vfx_dir = os.path.realpath(os.path.join(repo_root, "assets", "studio", "vfx"))
    if not os.path.isdir(vfx_dir):
        raise ValueError(f"Missing VFX directory: {vfx_dir}")
    target_path = os.path.join(vfx_dir, filename)
    if os.path.islink(target_path):
        raise ValueError(f"Refusing symlink target: {filename}")
    target_real = os.path.realpath(target_path)
    if not target_real.startswith(vfx_dir + os.sep):
        raise ValueError(f"Path escaped assets/studio/vfx confinement: {filename}")
    return target_real


def _get_repo_root(context=None):
    scene = getattr(context, "scene", None) if context else getattr(bpy.context, "scene", None)
    for attr in ("ib_asset_repo_root", "ib_level_repo_root"):
        val = getattr(scene, attr, "") if scene else ""
        if val and os.path.isdir(val):
            return os.path.abspath(val)
    for env_k in ("IB_ROOT", "IRON_BASTION_REPO_ROOT"):
        val = os.environ.get(env_k, "").strip()
        if val and os.path.isdir(val):
            return os.path.abspath(val)
    here = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    return here if os.path.isdir(os.path.join(here, "assets", "studio", "vfx")) else ""


def _read_vfx_jsons(repo_root):
    p_path = resolve_confined_vfx_json(repo_root, "postfx_profiles.json")
    c_path = resolve_confined_vfx_json(repo_root, "vfx_catalog.json")
    with open(p_path, encoding="utf-8") as fp:
        profiles = json.load(fp)
    with open(c_path, encoding="utf-8") as fc:
        catalog = json.load(fc)
    return profiles, catalog


def _write_json_atomic(path, data):
    parent = os.path.dirname(path)
    fd, tmp_path = tempfile.mkstemp(prefix=".vfx_", suffix=".tmp", dir=parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
            fh.write("\n")
        os.replace(tmp_path, path)
    except Exception:
        with contextlib.suppress(OSError):
            os.unlink(tmp_path)
        raise


def _split_hdr_rgb(rgb):
    r, g, b = (float(rgb[0]), float(rgb[1]), float(rgb[2]))
    peak = max(r, g, b, 1e-4)
    if peak <= 1.0:
        return (r, g, b), 1.0
    return (r / peak, g / peak, b / peak), min(12.0, peak)


def load_vfx_into_scene(scene, repo_root, profile_key=None, preserve_energy=False):
    """Loads `postfx_profiles.json` + `vfx_catalog.json` into Blender Scene props (no live echo)."""
    global _loading_fx_props
    profiles_doc, catalog_doc = _read_vfx_jsons(repo_root)
    if not preserve_energy:
        _staged_energy.clear()
        for ek, ev in catalog_doc.get("factionEnergy", {}).items():
            if isinstance(ev, list) and len(ev) == 3:
                _staged_energy[ek] = [float(ev[0]), float(ev[1]), float(ev[2])]
    pkey = profile_key or getattr(scene, "ib_fx_profile", "") or profiles_doc.get("defaultProfile", "canonical")
    prof = profiles_doc.get("profiles", {}).get(pkey)
    if not prof:
        pkey = "canonical"
        prof = profiles_doc["profiles"]["canonical"]

    _loading_fx_props = True
    try:
        scene.ib_fx_profile = pkey
        scene.ib_fx_exposure = float(prof.get("exposure", 1.0))
        bl = prof.get("bloom", {})
        scene.ib_fx_bloom_gain = float(bl.get("kawaseGain", 1.15))
        scene.ib_fx_bloom_threshold = float(bl.get("kawaseThreshold", 1.05))
        scene.ib_fx_bloom_wide = float(bl.get("kawaseWideWeight", 1.15))
        gr = prof.get("grading", {})
        scene.ib_fx_grade_cool = tuple(float(c) for c in gr.get("coolTint", [0.95, 0.98, 1.04])[:3])
        scene.ib_fx_grade_warm = tuple(float(c) for c in gr.get("warmTint", [1.03, 1.0, 0.95])[:3])
        scene.ib_fx_grade_contrast = float(gr.get("contrast", 0.14))
        scene.ib_fx_desaturate = float(gr.get("desaturate", 0.0))
        ln = prof.get("lens", {})
        scene.ib_fx_vignette = float(ln.get("vignette", 0.18))
        scene.ib_fx_ca = float(ln.get("ca", 0.0018))
        scene.ib_fx_grain = float(ln.get("grain", 0.022))
        sf = prof.get("sunFlare", {})
        scene.ib_fx_sun_flare = float(sf.get("intensity", 1.0))
        wp = prof.get("warps", {})
        scene.ib_fx_warp_roll = float(wp.get("rollStrength", 1.0))
        scene.ib_fx_warp_blast = float(wp.get("blastWaveStrength", 1.0))

        role = getattr(scene, "ib_fx_energy_role", "arwingEngine")
        rgb = catalog_doc.get("factionEnergy", {}).get(role, [0.45, 2.3, 3.2])
        base_col, intensity = _split_hdr_rgb(rgb)
        scene.ib_fx_energy_color = base_col
        scene.ib_fx_energy_intensity = intensity

        pyro = catalog_doc.get("pyro", {})
        scene.ib_fx_smoke_brightness = float(pyro.get("smokeBrightness", 0.4))
        scene.ib_fx_smoke_opacity = float(pyro.get("smokeOpacity", 1.0))

        water = catalog_doc.get("water", {})
        scene.ib_fx_water_wake_alt = float(water.get("maxWakeAltitudeM", 7.8))
        scene.ib_fx_water_gravity = float(water.get("sprayGravity", 22.0))
        scene.ib_fx_water_mist_alpha = float(water.get("mistAlphaMax", 0.74))
    finally:
        _loading_fx_props = False
    return pkey


def _stage_active_energy(scene):
    col = scene.ib_fx_energy_color
    mul = float(scene.ib_fx_energy_intensity)
    hdr_rgb = [round(min(12.0, float(col[i]) * mul), 3) for i in range(3)]
    _staged_energy[str(scene.ib_fx_energy_role)] = hdr_rgb
    return hdr_rgb


def build_fx_patch_from_scene(scene, include_profile=False):
    """Builds a protocol-compliant `fx.patch` payload from current Scene FX properties."""
    hdr_rgb = _stage_active_energy(scene)
    patch = {
        "postfx": {
            "exposure": round(float(scene.ib_fx_exposure), 4),
            "bloom": {
                "kawaseGain": round(float(scene.ib_fx_bloom_gain), 4),
                "kawaseThreshold": round(float(scene.ib_fx_bloom_threshold), 4),
                "kawaseWideWeight": round(float(scene.ib_fx_bloom_wide), 4),
            },
            "grading": {
                "coolTint": [round(float(scene.ib_fx_grade_cool[i]), 4) for i in range(3)],
                "warmTint": [round(float(scene.ib_fx_grade_warm[i]), 4) for i in range(3)],
                "contrast": round(float(scene.ib_fx_grade_contrast), 4),
                "desaturate": round(float(scene.ib_fx_desaturate), 4),
            },
            "lens": {
                "vignette": round(float(scene.ib_fx_vignette), 4),
                "ca": round(float(scene.ib_fx_ca), 5),
                "grain": round(float(scene.ib_fx_grain), 4),
            },
            "sunFlare": {"intensity": round(float(scene.ib_fx_sun_flare), 4)},
            "warps": {
                "rollStrength": round(float(scene.ib_fx_warp_roll), 4),
                "blastWaveStrength": round(float(scene.ib_fx_warp_blast), 4),
            },
        },
        "factionEnergy": {str(scene.ib_fx_energy_role): hdr_rgb},
        "pyro": {
            "smokeBrightness": round(float(scene.ib_fx_smoke_brightness), 4),
            "smokeOpacity": round(float(scene.ib_fx_smoke_opacity), 4),
        },
        "water": {
            "maxWakeAltitudeM": round(float(scene.ib_fx_water_wake_alt), 3),
            "sprayGravity": round(float(scene.ib_fx_water_gravity), 3),
            "mistAlphaMax": round(float(scene.ib_fx_water_mist_alpha), 4),
        },
    }
    if include_profile:
        patch["profile"] = str(scene.ib_fx_profile)
    return patch


def _flush_trailing_push():
    global _pending_trailing_push
    _pending_trailing_push = False
    from . import get_client

    scene = getattr(bpy.context, "scene", None)
    if scene:
        push_fx_patch_live(scene, get_client(), force=True)
    return None


def push_fx_patch_live(scene, client, force=False, include_profile=False):
    """Throttled (< 30 Hz unless `force=True`) live push of `fx.patch` with trailing-edge flush."""
    global _last_live_push_s, _pending_trailing_push
    if not client or not client.is_connected():
        return False
    now = time.monotonic()
    elapsed = now - _last_live_push_s
    if not force and elapsed < _LIVE_THROTTLE_S:
        if not _pending_trailing_push:
            _pending_trailing_push = True
            bpy.app.timers.register(_flush_trailing_push, first_interval=max(0.01, _LIVE_THROTTLE_S - elapsed))
        return False
    _last_live_push_s = now
    payload = build_fx_patch_from_scene(scene, include_profile=include_profile)
    return bool(client.send_message("fx.patch", payload))


def save_vfx_from_scene(scene, repo_root):
    """Persists active Blender FX & Post-FX settings (including all staged HDR roles) into confined JSON."""
    p_path = resolve_confined_vfx_json(repo_root, "postfx_profiles.json")
    c_path = resolve_confined_vfx_json(repo_root, "vfx_catalog.json")
    profiles_doc, catalog_doc = _read_vfx_jsons(repo_root)

    pkey = str(scene.ib_fx_profile)
    profiles_map = profiles_doc.setdefault("profiles", {})
    if pkey not in profiles_map:
        canon_tpl = profiles_map.get("canonical")
        profiles_map[pkey] = copy.deepcopy(canon_tpl) if isinstance(canon_tpl, dict) else {}
        profiles_map[pkey]["label"] = pkey
    prof = profiles_map[pkey]
    patch = build_fx_patch_from_scene(scene, include_profile=False)
    pf = patch["postfx"]
    prof["exposure"] = pf["exposure"]
    prof.setdefault("bloom", {}).update(pf["bloom"])
    prof.setdefault("grading", {}).update(pf["grading"])
    prof.setdefault("lens", {}).update(pf["lens"])
    prof.setdefault("sunFlare", {}).update(pf["sunFlare"])
    prof.setdefault("warps", {}).update(pf["warps"])

    merged_energy = dict(_staged_energy)
    merged_energy.update(patch["factionEnergy"])
    catalog_doc.setdefault("factionEnergy", {}).update(merged_energy)
    catalog_doc.setdefault("pyro", {}).update(patch["pyro"])
    catalog_doc.setdefault("water", {}).update(patch["water"])

    _write_json_atomic(p_path, profiles_doc)
    _write_json_atomic(c_path, catalog_doc)
    return p_path, c_path


def _on_fx_prop_changed(_self, context):
    if _loading_fx_props:
        return
    from . import get_client

    scene = context.scene
    _stage_active_energy(scene)
    if push_fx_patch_live(scene, get_client(), force=False):
        scene.ib_fx_status = "Live FX Sync..."


def _on_fx_profile_changed(_self, context):
    if _loading_fx_props:
        return
    from . import get_client

    scene = context.scene
    root = _get_repo_root(context)
    if root:
        with contextlib.suppress(Exception):
            load_vfx_into_scene(scene, root, profile_key=scene.ib_fx_profile, preserve_energy=True)
    if push_fx_patch_live(scene, get_client(), force=True, include_profile=True):
        scene.ib_fx_status = f"Profil {scene.ib_fx_profile} pousse"


def _on_energy_role_changed(_self, context):
    global _loading_fx_props
    if _loading_fx_props:
        return
    scene = context.scene
    role = str(scene.ib_fx_energy_role)
    rgb = _staged_energy.get(role)
    if rgb is None:
        root = _get_repo_root(context)
        if root:
            with contextlib.suppress(Exception):
                _, catalog_doc = _read_vfx_jsons(root)
                rgb = catalog_doc.get("factionEnergy", {}).get(role)
    if not rgb:
        return
    _loading_fx_props = True
    try:
        base_col, intensity = _split_hdr_rgb(rgb)
        scene.ib_fx_energy_color = base_col
        scene.ib_fx_energy_intensity = intensity
    finally:
        _loading_fx_props = False


def _on_fxaa_split_changed(_self, context):
    if _loading_fx_props:
        return
    from . import get_client

    scene = context.scene
    client = get_client()
    if client and client.is_connected():
        enabled = bool(scene.ib_fx_fxaa_split)
        client.send_message("fx.fxaaSplit", {"enabled": enabled, "mode": "split" if enabled else "on"})
        scene.ib_fx_status = "FXAA Split ON" if enabled else "FXAA Normal"


def _on_timescale_changed(_self, context):
    if _loading_fx_props:
        return
    from . import get_client

    scene = context.scene
    client = get_client()
    ts = round(max(0.1, min(1.0, float(scene.ib_fx_time_scale))), 3)
    if client and client.is_connected():
        client.send_message("fx.timeScale", {"timeScale": ts})
        scene.ib_fx_status = f"Ralenti {ts:.2f}x"


class IB_OT_FxPush(bpy.types.Operator):
    bl_idname = "ib_studio.fx_push"
    bl_label = "Push Live"
    bl_description = "Envoyer immediatement les reglages FX & Post-FX au jeu WebGL2"

    def execute(self, context):
        from . import get_client

        scene = context.scene
        if not push_fx_patch_live(scene, get_client(), force=True, include_profile=False):
            scene.ib_fx_status = "Hors ligne (connecter le bridge)"
            self.report({"WARNING"}, "Bridge non connecte")
            return {"CANCELLED"}
        scene.ib_fx_status = "Live FX Push OK"
        return {"FINISHED"}


class IB_OT_FxSaveJson(bpy.types.Operator):
    bl_idname = "ib_studio.fx_save_json"
    bl_label = "Save JSON"
    bl_description = "Sauvegarder les reglages dans assets/studio/vfx/{postfx_profiles,vfx_catalog}.json"

    def execute(self, context):
        scene = context.scene
        root = _get_repo_root(context)
        if not root:
            self.report({"ERROR"}, "Racine du depot introuvable")
            return {"CANCELLED"}
        try:
            save_vfx_from_scene(scene, root)
        except Exception as exc:
            scene.ib_fx_status = f"Erreur Save: {exc}"
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        scene.ib_fx_status = f"JSON sauvegarde ({scene.ib_fx_profile})"
        return {"FINISHED"}


class IB_OT_FxReset(bpy.types.Operator):
    bl_idname = "ib_studio.fx_reset"
    bl_label = "Reset"
    bl_description = "Restaurer tous les reglages FX, Post-FX, HDR et Ralenti a l'etat canonique"

    def execute(self, context):
        global _loading_fx_props
        from . import get_client

        scene = context.scene
        root = _get_repo_root(context)
        if root:
            with contextlib.suppress(Exception):
                load_vfx_into_scene(scene, root, profile_key="canonical")
        _loading_fx_props = True
        try:
            scene.ib_fx_fxaa_split = False
            scene.ib_fx_time_scale = 1.0
        finally:
            _loading_fx_props = False
        client = get_client()
        if client and client.is_connected():
            client.send_message("fx.reset", {"scope": "all"})
            if root:
                push_fx_patch_live(scene, client, force=True, include_profile=True)
            scene.ib_fx_status = "Reset canonique OK"
        else:
            scene.ib_fx_status = "Reset local OK (hors ligne)"
        return {"FINISHED"}


class IB_OT_FxTrigger(bpy.types.Operator):
    bl_idname = "ib_studio.fx_trigger"
    bl_label = "Trigger FX"
    bl_description = "Declencher cet effet 3D en 1 clic dans le jeu WebGL2 (respecte le Ralenti)"

    effect: StringProperty(name="Effect", default="fireball")

    def execute(self, context):
        from . import get_client

        scene = context.scene
        client = get_client()
        if not client or not client.is_connected():
            scene.ib_fx_status = "Hors ligne (connecter le bridge)"
            self.report({"WARNING"}, "Bridge non connecte")
            return {"CANCELLED"}
        payload = {
            "effect": str(self.effect),
            "scale": round(float(scene.ib_fx_sandbox_scale), 2),
            "palette": int(scene.ib_fx_sandbox_palette),
            "duration": round(float(scene.ib_fx_sandbox_duration), 2),
        }
        client.send_message("fx.trigger", payload)
        scene.ib_fx_status = f"Sandbox: {self.effect} ({scene.ib_fx_time_scale:.2f}x)"
        return {"FINISHED"}


class IB_OT_FxSetTimeScale(bpy.types.Operator):
    bl_idname = "ib_studio.fx_set_timescale"
    bl_label = "Set Slow-Mo"
    bl_description = "Appliquer un prereglege de vitesse ralenti Sandbox (sans effet sur les replays)"

    value: FloatProperty(name="Time Scale", default=1.0, min=0.1, max=1.0)

    def execute(self, context):
        context.scene.ib_fx_time_scale = round(max(0.1, min(1.0, float(self.value))), 3)
        return {"FINISHED"}


def resolve_fx_game_url(scene):
    """Returns a strictly loopback-confined local WebGL2 FX Studio URL."""
    from urllib.parse import quote, urlsplit

    env_url = os.environ.get("IB_FX_GAME_URL", "").strip()
    if env_url and "\r" not in env_url and "\n" not in env_url:
        try:
            parsed = urlsplit(env_url)
            if (
                parsed.scheme == "http"
                and parsed.hostname in ("127.0.0.1", "localhost")
                and parsed.username is None
                and parsed.password is None
                and parsed.port is not None
            ):
                return env_url
        except ValueError:
            pass
    port = int(getattr(scene, "ib_bridge_port", 4174) or 4174)
    dev_port_raw = os.environ.get("PORT", "8080").strip()
    dev_port = int(dev_port_raw) if dev_port_raw.isdigit() else 8080
    tok = os.environ.get("IB_STUDIO_TOKEN", "").strip()
    tok_q = f"&studioToken={quote(tok, safe='')}" if tok else ""
    return f"http://127.0.0.1:{dev_port}/?studio=1&fxStudio=1&studioPort={port}{tok_q}"


class IB_OT_FxOpenGame(bpy.types.Operator):
    """Ouvre le jeu Iron Bastion WebGL2 directement en mode FX Studio dans le navigateur"""

    bl_idname = "ib_studio.fx_open_game"
    bl_label = "Ouvrir Jeu WebGL2"

    def execute(self, context):
        url = resolve_fx_game_url(context.scene)
        try:
            bpy.ops.wm.url_open(url=url)
        except RuntimeError as exc:
            context.scene.ib_fx_status = "Navigateur indisponible"
            self.report({"WARNING"}, f"Impossible d'ouvrir le navigateur: {exc}")
            return {"CANCELLED"}
        safe_url = url.split("&studioToken=", 1)[0]
        context.scene.ib_fx_status = "Ouverture navigateur WebGL2..."
        self.report({"INFO"}, f"Ouverture Iron Bastion FX Studio: {safe_url}")
        return {"FINISHED"}


class IB_PT_FxStudio(bpy.types.Panel):
    bl_label = "FX & Post-FX Studio"
    bl_idname = "IB_PT_fx_studio"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "IB FX"
    bl_order = 0

    def draw(self, context):
        from . import get_client

        layout = self.layout
        scene = context.scene
        client = get_client()
        connected = bool(client and client.is_connected())
        game_live = bool(connected and getattr(scene, "ib_fx_game_connected", False))

        # 1. Profil & Actions rapides
        box = layout.box()
        row = box.row(align=True)
        if not connected:
            row.label(text="Bridge hors ligne", icon="UNLINKED")
            row.operator("ib_studio.connect", text="Connect", icon="LINKED")
        elif not game_live:
            row.label(text="Jeu WebGL2 non connecte", icon="ERROR")
            box.operator("ib_studio.fx_open_game", text="Ouvrir Jeu WebGL2", icon="URL")
        else:
            row.label(text=scene.ib_fx_status, icon="CHECKMARK")
            row.operator("ib_studio.fx_open_game", text="", icon="URL")
        box.prop(scene, "ib_fx_profile", text="Profil")
        row = box.row(align=True)
        row.prop(scene, "ib_fx_fxaa_split", text="FXAA Split-View", toggle=True, icon="MOD_MIRROR")
        row = box.row(align=True)
        row.operator("ib_studio.fx_push", text="Push", icon="EXPORT")
        row.operator("ib_studio.fx_save_json", text="Save", icon="FILE_TICK")
        row.operator("ib_studio.fx_reset", text="Reset", icon="LOOP_BACK")

        # 2. Post-FX Cinema (AgX / Bloom / Grading / Lens)
        box2 = layout.box()
        hdr2 = box2.row()
        hdr2.prop(
            scene,
            "ib_fx_sec_postfx",
            text="Post-FX Cinema (AgX / Bloom / Grading)",
            icon="TRIA_DOWN" if scene.ib_fx_sec_postfx else "TRIA_RIGHT",
            emboss=False,
        )
        if scene.ib_fx_sec_postfx:
            col = box2.column(align=True)
            col.prop(scene, "ib_fx_exposure", slider=True)
            col.prop(scene, "ib_fx_bloom_gain", slider=True)
            col.prop(scene, "ib_fx_bloom_threshold", slider=True)
            col.prop(scene, "ib_fx_bloom_wide", slider=True)
            col.separator()
            row = col.row(align=True)
            row.prop(scene, "ib_fx_grade_cool", text="Ombres")
            row.prop(scene, "ib_fx_grade_warm", text="Chaud")
            col.prop(scene, "ib_fx_grade_contrast", slider=True)
            col.prop(scene, "ib_fx_desaturate", slider=True)
            col.separator()
            col.prop(scene, "ib_fx_vignette", slider=True)
            col.prop(scene, "ib_fx_ca", slider=True)
            col.prop(scene, "ib_fx_grain", slider=True)
            col.prop(scene, "ib_fx_sun_flare", slider=True)
            row = col.row(align=True)
            row.prop(scene, "ib_fx_warp_roll", slider=True)
            row.prop(scene, "ib_fx_warp_blast", slider=True)

        # 3. Couleurs HDR & FX (Pyro / Eau)
        box3 = layout.box()
        hdr3 = box3.row()
        hdr3.prop(
            scene,
            "ib_fx_sec_hdr",
            text="Couleurs HDR, Pyro & Eau",
            icon="TRIA_DOWN" if scene.ib_fx_sec_hdr else "TRIA_RIGHT",
            emboss=False,
        )
        if scene.ib_fx_sec_hdr:
            col = box3.column(align=True)
            col.prop(scene, "ib_fx_energy_role", text="Role HDR")
            row = col.row(align=True)
            row.prop(scene, "ib_fx_energy_color", text="")
            row.prop(scene, "ib_fx_energy_intensity", text="HDR x", slider=True)
            col.separator()
            col.prop(scene, "ib_fx_smoke_brightness", slider=True)
            col.prop(scene, "ib_fx_smoke_opacity", slider=True)
            col.prop(scene, "ib_fx_water_wake_alt", slider=True)
            col.prop(scene, "ib_fx_water_gravity", slider=True)
            col.prop(scene, "ib_fx_water_mist_alpha", slider=True)

        # 4. Banc Sandbox (5 effets 1-clic + Ralenti)
        box4 = layout.box()
        hdr4 = box4.row()
        hdr4.prop(
            scene,
            "ib_fx_sec_sandbox",
            text="Banc Sandbox (Test 1-Clic)",
            icon="TRIA_DOWN" if scene.ib_fx_sec_sandbox else "TRIA_RIGHT",
            emboss=False,
        )
        if scene.ib_fx_sec_sandbox:
            grid = box4.grid_flow(row_major=True, columns=2, even_columns=True, align=True)
            for key, label, icon, _desc in SANDBOX_EFFECTS:
                op = grid.operator("ib_studio.fx_trigger", text=label, icon=icon)
                op.effect = key
            box4.separator()
            box4.prop(scene, "ib_fx_time_scale", text="Ralenti", slider=True)
            row = box4.row(align=True)
            for preset_val, lbl in ((0.25, "0.25x"), (0.5, "0.5x"), (1.0, "1.0x")):
                op = row.operator("ib_studio.fx_set_timescale", text=lbl, depress=abs(scene.ib_fx_time_scale - preset_val) < 0.02)
                op.value = preset_val
            row = box4.row(align=True)
            row.prop(scene, "ib_fx_sandbox_scale", text="Taille", slider=True)
            row.prop(scene, "ib_fx_sandbox_duration", text="Duree", slider=True)
            box4.prop(scene, "ib_fx_sandbox_palette", text="Palette")


CLASSES = (
    IB_OT_FxPush,
    IB_OT_FxSaveJson,
    IB_OT_FxReset,
    IB_OT_FxTrigger,
    IB_OT_FxSetTimeScale,
    IB_OT_FxOpenGame,
    IB_PT_FxStudio,
)

_SCENE_PROPS = (
    ("ib_fx_status", lambda: StringProperty(default="FX Studio pret", name="FX Status")),
    ("ib_fx_game_connected", lambda: BoolProperty(default=False, name="Jeu WebGL2 connecte")),
    (
        "ib_fx_profile",
        lambda: EnumProperty(
            items=PROFILE_ITEMS,
            default="canonical",
            name="Profil Post-FX",
            description="Choisir un prereglege cinema Post-FX (charge et pousse en direct)",
            update=_on_fx_profile_changed,
        ),
    ),
    (
        "ib_fx_fxaa_split",
        lambda: BoolProperty(
            default=False,
            name="FXAA Split-View",
            description="Compare FXAA ON (gauche) vs OFF (droite) avec ligne cyan centrale",
            update=_on_fxaa_split_changed,
        ),
    ),
    ("ib_fx_sec_postfx", lambda: BoolProperty(default=True, name="Section Post-FX")),
    ("ib_fx_sec_hdr", lambda: BoolProperty(default=False, name="Section HDR & FX")),
    ("ib_fx_sec_sandbox", lambda: BoolProperty(default=True, name="Section Sandbox")),
    (
        "ib_fx_exposure",
        lambda: FloatProperty(
            default=1.0, min=0.2, max=3.0, name="Exposition AgX", description="Exposition lineaire avant tonemapping AgX", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_bloom_gain",
        lambda: FloatProperty(
            default=1.15, min=0.0, max=4.0, name="Bloom Kawase", description="Intensite globale du bloom HDR Kawase", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_bloom_threshold",
        lambda: FloatProperty(
            default=1.05, min=0.1, max=4.0, name="Bloom Seuil", description="Seuil de luminance HDR declenchant le bloom", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_bloom_wide",
        lambda: FloatProperty(
            default=1.15, min=0.0, max=3.0, name="Bloom Halo 1/8", description="Poids du halo large Kawase 1/8", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_grade_cool",
        lambda: FloatVectorProperty(
            subtype="COLOR", size=3, min=0.0, max=2.0, default=(0.95, 0.98, 1.04), name="Teinte Ombres", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_grade_warm",
        lambda: FloatVectorProperty(
            subtype="COLOR", size=3, min=0.0, max=2.0, default=(1.03, 1.0, 0.95), name="Teinte Lumieres", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_grade_contrast",
        lambda: FloatProperty(
            default=0.14, min=0.0, max=1.0, name="Contraste S-Curve", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_desaturate",
        lambda: FloatProperty(default=0.0, min=0.0, max=1.0, name="Desaturation", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_vignette",
        lambda: FloatProperty(default=0.18, min=0.0, max=1.0, name="Vignette", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_ca",
        lambda: FloatProperty(
            default=0.0018, min=0.0, max=0.02, precision=4, step=0.05, name="Aberration CA", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_grain",
        lambda: FloatProperty(
            default=0.022, min=0.0, max=0.25, precision=3, name="Grain Film", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_sun_flare",
        lambda: FloatProperty(default=1.0, min=0.0, max=3.0, name="Sun Flare", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_warp_roll",
        lambda: FloatProperty(default=1.0, min=0.0, max=3.0, name="Roll", description="Force de distorsion Roll Warp", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_warp_blast",
        lambda: FloatProperty(default=1.0, min=0.0, max=3.0, name="Blast", description="Force de refraction Blast Wave", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_energy_role",
        lambda: EnumProperty(
            items=ENERGY_ROLE_ITEMS, default="arwingEngine", name="Role HDR", update=_on_energy_role_changed
        ),
    ),
    (
        "ib_fx_energy_color",
        lambda: FloatVectorProperty(
            subtype="COLOR", size=3, min=0.0, max=1.0, default=(0.14, 0.72, 1.0), name="Couleur HDR", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_energy_intensity",
        lambda: FloatProperty(
            default=3.2, min=0.1, max=12.0, name="Intensite HDR", update=_on_fx_prop_changed
        ),
    ),
    (
        "ib_fx_smoke_brightness",
        lambda: FloatProperty(default=0.4, min=0.05, max=0.95, name="Fumee Lum.", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_smoke_opacity",
        lambda: FloatProperty(default=1.0, min=0.25, max=1.4, name="Fumee Opacite", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_water_wake_alt",
        lambda: FloatProperty(default=7.8, min=1.0, max=25.0, name="Wake Alt. Max (m)", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_water_gravity",
        lambda: FloatProperty(default=22.0, min=2.0, max=60.0, name="Spray Gravite", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_water_mist_alpha",
        lambda: FloatProperty(default=0.74, min=0.05, max=1.0, name="Brume Opacite", update=_on_fx_prop_changed),
    ),
    (
        "ib_fx_time_scale",
        lambda: FloatProperty(
            default=1.0,
            min=0.1,
            max=1.0,
            precision=2,
            name="Ralenti Sandbox",
            description="Facteur temps ralenti 0.1x..1.0x (isole hors replay IBR2)",
            update=_on_timescale_changed,
        ),
    ),
    (
        "ib_fx_sandbox_scale",
        lambda: FloatProperty(default=2.0, min=0.25, max=6.0, name="Taille FX"),
    ),
    (
        "ib_fx_sandbox_palette",
        lambda: EnumProperty(items=PYRO_PALETTE_ITEMS, default="0", name="Palette Pyro"),
    ),
    (
        "ib_fx_sandbox_duration",
        lambda: FloatProperty(default=1.4, min=0.2, max=6.0, name="Duree FX (s)"),
    ),
)


def register_props():
    for name, factory in _SCENE_PROPS:
        setattr(bpy.types.Scene, name, factory())


def unregister_props():
    for name, _ in reversed(_SCENE_PROPS):
        if hasattr(bpy.types.Scene, name):
            delattr(bpy.types.Scene, name)
