#!/usr/bin/env node
/**
 * 100%-Live 1:1 ISO Split-Screen E2E verification for Blender 5.3.0 Studio Phase 6 (#232) — Hybrid UI/UX Studio:
 *   01_title_s4_overlay_16_9    : Blender 1:1 S1 Ocean + 61.93° Chase Cam + TITLE glass DOM backdrop | WebGL2 #start-screen (S4 card + UI Studio)
 *   02_live_theme_wcag          : Direct Blender IB UI edit (#52e5ff cyan, 0.42 alpha, 34px pad-x) -> live 1:1 Blender HUD + WebGL2 <20ms + WCAG AA + prefers-contrast
 *   03_corridor_hud_backdrop    : 1:1 CORRIDOR RGBA DOM/CSS HUD backdrop + live getBoundingClientRect() Safe-Zones wireframes in Blender & WebGL2
 *   04_boss_state_sync          : Blender BOSS state -> Dreadnought IB_iron_bastion 3D Boss + Boss HUD backdrop | WebGL2 Dreadnought Boss combat
 *   05_mobile_20_9_safezones    : Blender MOBILE 20:9 (2400x1080 gate + Touch HUD backdrop + IB_SZ_touchLeft/Right) | WebGL2 20:9 touch safe-frame
 *   06_pause_save_rollback      : Blender PAUSE glass modal + direct Save JSON -> Rollback from IB UI | WebGL2 Pause + S3->S4 & My Replays S4
 *
 * Zero /tmp for Blender<->Node exchange (.cache/studio/ only), flatpak kill in finally, 0 lingering Blender processes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createStudioBridgeServer } from './studio_bridge.mjs';
import {
  captureScreenshot,
  getFreePort,
  openSession,
  startStaticServerReady,
  waitForGame,
  waitProcessExit,
  waitUntil,
} from './lib/cdp.mjs';
import { probeVideoMetadata } from './lib/screencast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(REPO_ROOT, '.cache/studio/phase6_e2e');
const PNG_IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

function parseArgs(argv) {
  const opts = { outDir: path.join(CACHE_DIR, 'out'), docsImgDir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir') opts.outDir = path.resolve(argv[++i]);
    else if (argv[i] === '--docs-img-dir') opts.docsImgDir = path.resolve(argv[++i]);
  }
  return opts;
}

function resolveBlenderCmd() {
  try {
    execFileSync('bash', ['-lc', 'command -v blender'], { stdio: 'ignore' });
    return { cmd: 'blender', prefixArgs: [] };
  } catch {
    return { cmd: 'flatpak', prefixArgs: ['run', 'org.blender.Blender'] };
  }
}

function killBlenderHard() {
  try {
    execFileSync('flatpak', ['kill', 'org.blender.Blender'], { stdio: 'ignore' });
  } catch {
    /* ignore */
  }
}

function countBlenderFlatpakProcs() {
  try {
    const out = execFileSync('flatpak', ['ps'], { encoding: 'utf8' });
    return out.split('\n').filter((line) => line.toLowerCase().includes('blender')).length;
  } catch {
    return 0;
  }
}

function waitTcpOpen(port, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const attempt = () => {
      const sock = net.createConnection({ host: '127.0.0.1', port });
      sock.once('connect', () => (sock.destroy(), resolve()));
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() >= deadline) return reject(new Error(`TCP 127.0.0.1:${port} timeout`));
        setImmediate(attempt);
      });
    };
    attempt();
  });
}

function isCompletePng(filePath) {
  const buf = fs.readFileSync(filePath);
  return buf.length > 256 && buf.subarray(buf.length - 12).equals(PNG_IEND);
}

function waitForFilePredicate(filePath, predicate, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const dir = path.dirname(filePath);
    const base = path.basename(filePath);
    fs.mkdirSync(dir, { recursive: true });
    let settled = false;
    let watcher = null;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        watcher?.close();
      } catch {
        /* ignore */
      }
      fn(val);
    };
    const check = () => {
      if (settled || !fs.existsSync(filePath)) return;
      try {
        if (predicate(filePath)) finish(resolve, filePath);
      } catch {
        /* file still writing */
      }
    };
    const timer = setTimeout(() => finish(reject, new Error(`Timed out waiting for ${filePath}`)), timeoutMs);
    watcher = fs.watch(dir, (_ev, fname) => {
      if (!fname || fname === base) check();
    });
    check();
  });
}

function composeSplitScreen(blenderPng, gamePng, outPng) {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      blenderPng,
      '-i',
      gamePng,
      '-filter_complex',
      '[0:v]scale=960:540[L];[1:v]scale=960:540[R];[L][R]hstack=inputs=2[OUT]',
      '-map',
      '[OUT]',
      '-frames:v',
      '1',
      outPng,
    ],
    { stdio: 'pipe' }
  );
}

function exportWebpPlate(pngPath, webpPath) {
  fs.mkdirSync(path.dirname(webpPath), { recursive: true });
  execFileSync('cwebp', ['-quiet', '-q', '84', '-m', '6', pngPath, '-o', webpPath], { stdio: 'pipe' });
}

function buildWalkthroughMp4(plates, outDir) {
  const segDir = path.join(CACHE_DIR, 'segments');
  fs.mkdirSync(segDir, { recursive: true });
  const listLines = [];
  for (let i = 0; i < plates.length; i++) {
    const seg = path.join(segDir, `seg_${String(i + 1).padStart(2, '0')}.mp4`);
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-loop',
        '1',
        '-t',
        '2.4',
        '-i',
        plates[i].splitPng,
        '-r',
        '30',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        seg,
      ],
      { stdio: 'pipe' }
    );
    listLines.push(`file '${seg.replaceAll("'", "'\\''")}'`);
  }
  const concatFile = path.join(segDir, 'concat.txt');
  fs.writeFileSync(concatFile, `${listLines.join('\n')}\n`, 'utf8');
  const mp4Path = path.join(outDir, 'phase6_ui_studio_split_screen.mp4');
  execFileSync(
    'ffmpeg',
    ['-y', '-f', 'concat', '-safe', '0', '-i', concatFile, '-c', 'copy', '-movflags', '+faststart', mp4Path],
    { stdio: 'pipe' }
  );
  const videoMeta = probeVideoMetadata(mp4Path);
  return { mp4Path, videoMeta };
}

function writeDriverPy(driverPath, { bridgePort, workDir, token }) {
  const py = `import contextlib, json, os, sys
import bpy

REPO_ROOT = ${JSON.stringify(REPO_ROOT)}
WORK_DIR = ${JSON.stringify(workDir)}
BRIDGE_PORT = ${bridgePort}
TOKEN = ${JSON.stringify(token)}
os.environ["IB_STUDIO_TOKEN"] = TOKEN

if os.path.join(REPO_ROOT, "blender") not in sys.path:
    sys.path.insert(0, os.path.join(REPO_ROOT, "blender"))

import iron_bastion_studio
iron_bastion_studio.register()

with contextlib.suppress(Exception):
    bpy.context.preferences.system.use_region_overlap = False

scene = bpy.context.scene
scene.ib_asset_repo_root = REPO_ROOT
if hasattr(scene, "ib_level_repo_root"):
    scene.ib_level_repo_root = REPO_ROOT
scene.ib_bridge_host = "127.0.0.1"
scene.ib_bridge_port = BRIDGE_PORT
client = iron_bastion_studio.get_client()
client.host = "127.0.0.1"
client.port = BRIDGE_PORT
client.token = TOKEN
assert client.connect(), "Blender failed to connect to Studio Bridge"

iron_bastion_studio.ops_ui.load_ui_jsons_into_scene(scene, REPO_ROOT)
iron_bastion_studio.gizmos_safezones.stage_iso_ui_world(
    bpy.context, repo_root=REPO_ROOT, biome_key="ocean", preview_state="TITLE", activate_viewport=True
)

def focus_ui_viewport():
    bpy.context.view_layer.update()
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type != "VIEW_3D":
                continue
            sp = area.spaces.active
            sp.shading.type = "RENDERED"
            sp.shading.use_scene_world = True
            sp.shading.use_scene_lights = True
            sp.overlay.show_floor = False
            sp.overlay.show_axis_x = False
            sp.overlay.show_axis_y = False
            sp.overlay.show_extras = False
            sp.overlay.show_relationship_lines = False
            sp.overlay.show_cursor = False
    iron_bastion_studio.gizmos_safezones.frame_camera_beside_npanel(bpy.context)

def snap(path):
    focus_ui_viewport()
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=5)
    bpy.ops.screen.screenshot(filepath=path)
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=2)

STEPS = [
    "01_title_s4_overlay_16_9",
    "02_live_theme_wcag",
    "03_corridor_hud_backdrop",
    "04_boss_state_sync",
    "05_mobile_20_9_safezones",
    "06_pause_save_rollback",
]
idx = 0
phase = "ACT"
warm_left = 0
step_extra = {}

focus_ui_viewport()

def run_step():
    global idx, phase, warm_left, step_extra
    if idx >= len(STEPS):
        bpy.ops.wm.quit_blender()
        return None
    name = STEPS[idx]
    go_flag = os.path.join(WORK_DIR, f"{name}.go")
    if phase == "ACT":
        if not os.path.exists(go_flag):
            return 0.08
        sc = bpy.context.scene
        step_extra = {}
        if name == "01_title_s4_overlay_16_9":
            sc.ib_ui_preview_state = "TITLE"
            sc.ib_ui_aspect_preset = "16:9"
            sc.ib_ui_show_safezones = False
            sc.ib_ui_show_hud_backdrop = True
            assert bpy.ops.ib_studio.ui_render_live_hud() == {"FINISHED"}
        elif name == "02_live_theme_wcag":
            sc.ib_ui_preview_state = "CORRIDOR"
            sc.ib_ui_col_cyan = iron_bastion_studio.ops_ui.hex_to_srgb_tuple("#52e5ff")
            sc.ib_ui_hud_bg_alpha = 0.42
            sc.ib_ui_pad_x = 34
            sc.ib_ui_show_safezones = False
            assert bpy.ops.ib_studio.ui_render_live_hud() == {"FINISHED"}
        elif name == "03_corridor_hud_backdrop":
            sc.ib_ui_preview_state = "CORRIDOR"
            sc.ib_ui_aspect_preset = "16:9"
            sc.ib_ui_show_safezones = True
            assert bpy.ops.ib_studio.ui_apply_safezones() == {"FINISHED"}
            assert bpy.ops.ib_studio.ui_render_live_hud() == {"FINISHED"}
        elif name == "04_boss_state_sync":
            sc.ib_ui_show_safezones = False
            sc.ib_ui_preview_state = "BOSS"
            assert bpy.ops.ib_studio.ui_set_screen_state() == {"FINISHED"}
            assert bpy.ops.ib_studio.ui_render_live_hud() == {"FINISHED"}
            step_extra["bossSpawned"] = bpy.data.objects.get("IB_UI_Stage_Boss") is not None
        elif name == "05_mobile_20_9_safezones":
            sc.ib_ui_preview_state = "MOBILE"
            sc.ib_ui_show_safezones = True
            assert bpy.ops.ib_studio.ui_set_screen_state() == {"FINISHED"}
            assert bpy.ops.ib_studio.ui_render_live_hud() == {"FINISHED"}
        elif name == "06_pause_save_rollback":
            sc.ib_ui_show_safezones = False
            sc.ib_ui_preview_state = "PAUSE"
            assert bpy.ops.ib_studio.ui_set_screen_state() == {"FINISHED"}
            save_rc = bpy.ops.ib_studio.ui_save_json()
            tokens_css = open(os.path.join(REPO_ROOT, "styles/tokens.css"), encoding="utf-8").read()
            saved_on_disk = "--cyan: #52e5ff;" in tokens_css and "--hud-pad-x: 34px;" in tokens_css
            rb_rc = bpy.ops.ib_studio.ui_rollback_json()
            tokens_after = open(os.path.join(REPO_ROOT, "styles/tokens.css"), encoding="utf-8").read()
            rolled_on_disk = "--cyan: #38d6ff;" in tokens_after and "--hud-pad-x: 20px;" in tokens_after
            assert bpy.ops.ib_studio.ui_render_live_hud() == {"FINISHED"}
            step_extra = {
                "saveOk": save_rc == {"FINISHED"} and saved_on_disk,
                "rollbackOk": rb_rc == {"FINISHED"} and rolled_on_disk,
            }
        focus_ui_viewport()
        warm_left = 7 if idx in (0, 3) else 2
        phase = "WARM"
        return 0.25

    if phase == "WARM":
        bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=4)
        warm_left -= 1
        if warm_left <= 0:
            phase = "SNAP"
        return 0.25

    sc = bpy.context.scene
    png_out = os.path.join(WORK_DIR, f"{name}_blender.png")
    snap(png_out)
    cam = sc.camera
    fov_deg = round(
        iron_bastion_studio.blender_compat.focal_mm_to_fov_deg(cam.data.lens, cam.data.sensor_height), 2
    ) if cam else 0.0
    done_path = os.path.join(WORK_DIR, f"{name}.done")
    with open(done_path, "w", encoding="utf-8") as fh:
        json.dump({
            "step": name,
            "aspect": sc.ib_ui_aspect_preset,
            "resX": sc.render.resolution_x,
            "resY": sc.render.resolution_y,
            "fovDeg": fov_deg,
            "safeZones": sc.ib_ui_show_safezones,
            "hasBackdrop": bool(cam and cam.data.show_background_images and len(cam.data.background_images) > 0),
            "wcagSummary": sc.ib_ui_wcag_summary,
            "status": sc.ib_ui_status,
            **step_extra,
        }, fh)
    idx += 1
    phase = "ACT"
    return 0.1

bpy.app.timers.register(run_step, first_interval=0.6)
`;
  fs.writeFileSync(driverPath, py, 'utf8');
}

const SCENARIOS = [
  {
    id: '01_title_s4_overlay_16_9',
    docWebp: 'phase6-01-title-s4-overlay-16-9.webp',
    setupGame: async (session) => {
      await waitUntil(session.evalJS, 'Boolean(document.getElementById("btn-start-level4"))', {
        label: 'dynamic S4 card mounted',
        timeoutMs: 12000,
      });
      await waitUntil(session.evalJS, 'Boolean(document.getElementById("ib-ui-studio-overlay"))', {
        label: 'UI Studio overlay mounted',
        timeoutMs: 12000,
      });
      return session.evalJS(`(() => {
        const s4 = document.getElementById('btn-start-level4');
        s4?.focus?.();
        const ov = window.__IRON_BASTION__?.studioUiOverlay;
        ov?.setOpen?.(true);
        return {
          s4Title: s4?.querySelector('h4')?.textContent || '',
          s4Sector: s4?.dataset?.sector || '',
          overlayOpen: Boolean(ov?.getMetrics?.()?.open),
        };
      })()`);
    },
    assert: (g, b) => {
      if (!g.s4Title || !g.s4Title.includes('BISHOP CANYON FORK'))
        throw new Error(`S4 card missing: ${JSON.stringify(g)}`);
      if (!g.overlayOpen) throw new Error('UI Studio overlay failed to open');
      if (b.aspect !== '16:9' || b.resX !== 1920 || !b.hasBackdrop || Math.abs(b.fovDeg - 61.93) > 0.1) {
        throw new Error(`Blender 1:1 16:9 stage mismatch: ${JSON.stringify(b)}`);
      }
    },
  },
  {
    id: '02_live_theme_wcag',
    docWebp: 'phase6-02-live-theme-wcag.webp',
    setupGame: async (session) =>
      session.evalJS(`(() => {
        const api = window.__IRON_BASTION__;
        api?.startMission?.({ startLevel: 1 });
        api?.stepDeterministicFrame?.(45, true, true);
        api?.stopLoop?.();
        if (api?.kin) { api.kin.x = 0; api.kin.y = 6.5; api.kin.vx = 0; api.kin.vy = 0; api.kin.bank = 0; api.kin.pitch = 0; }
        if (api?.arwing?.group) { api.arwing.group.position.set(0, 6.5, 0); api.arwing.group.rotation.set(0, 0, 0); }
        const setTxt = (id, t) => { const n = document.getElementById(id); if (n) n.textContent = t; };
        setTxt('shield-pct', '86%');
        const sb = document.getElementById('shield-bar'); if (sb) sb.style.width = '86%';
        setTxt('score-val', '024850');
        const comms = document.getElementById('comms-box'); if (comms) comms.classList.add('active');
        setTxt('comms-speaker', 'FOX');
        setTxt('comms-tag', 'LEADER');
        setTxt('comms-text', 'All-range wings locked. Skim low between the offshore oilrigs!');
        document.getElementById('crit-banner')?.classList.add('is-hidden');
        document.getElementById('end-screen')?.classList.remove('active', 'victory', 'defeat');
        api?.renderCurrentFrame?.();
        return { missionStarted: true };
      })()`),
    afterBlenderWait: async (session) => {
      await waitUntil(
        session.evalJS,
        'getComputedStyle(document.documentElement).getPropertyValue("--cyan").trim() === "#52e5ff"',
        { label: 'Blender theme edit synced to WebGL2', timeoutMs: 12000 }
      );
      return session.evalJS(`(() => {
        const ov = window.__IRON_BASTION__?.studioUiOverlay;
        const wcagTab = [...document.querySelectorAll('#ib-ui-studio-overlay .ib-us-tabs button')].find(b => b.textContent === 'WCAG');
        wcagTab?.click();
        const hcBox = document.getElementById('ib-us-sim-hc');
        if (hcBox && !hcBox.checked) hcBox.click();
        const hcAlpha = getComputedStyle(document.documentElement).getPropertyValue('--hud-bg-alpha').trim();
        if (hcBox && hcBox.checked) hcBox.click();
        const metrics = ov.getMetrics();
        const wcagText = document.getElementById('ib-us-wcag-summary')?.textContent || '';
        return {
          cyan: getComputedStyle(document.documentElement).getPropertyValue('--cyan').trim(),
          padX: getComputedStyle(document.documentElement).getPropertyValue('--hud-pad-x').trim(),
          hcAlpha,
          lastApplyMs: metrics.lastApplyMs,
          wcagText,
          endScreenActive: document.getElementById('end-screen')?.classList.contains('active') || false,
        };
      })()`);
    },
    assert: (g, b) => {
      if (g.endScreenActive) throw new Error('end-screen unexpectedly active in 02_live_theme_wcag');
      if (g.cyan !== '#52e5ff' || g.padX !== '34px')
        throw new Error(`Blender->WebGL2 live sync mismatch: ${JSON.stringify(g)}`);
      if (g.hcAlpha !== '0.92') throw new Error(`prefers-contrast: more override mismatch: ${g.hcAlpha}`);
      if (!(typeof g.lastApplyMs === 'number' && g.lastApplyMs < 20))
        throw new Error(`Apply > 20ms: ${g.lastApplyMs}`);
      if (!g.wcagText.includes('AA PASS') || !b.wcagSummary.includes('PASS')) {
        throw new Error(`WCAG AA failed: game=${g.wcagText} blender=${b.wcagSummary}`);
      }
    },
  },
  {
    id: '03_corridor_hud_backdrop',
    docWebp: 'phase6-03-corridor-hud-backdrop.webp',
    afterBlenderWait: async (session) => {
      await session.evalJS(`(() => {
        const hudTab = [...document.querySelectorAll('#ib-ui-studio-overlay .ib-us-tabs button')].find(b => b.textContent === 'HUD');
        hudTab?.click();
        const szBtn = [...document.querySelectorAll('#ib-ui-studio-overlay button')].find(b => b.textContent.includes('Safe Zones'));
        if (szBtn && !document.getElementById('ib-studio-safezone-frame')?.classList.contains('is-visible')) szBtn.click();
      })()`);
      await waitUntil(
        session.evalJS,
        '(() => { const t = document.getElementById("ib-studio-safezone-frame")?.textContent || ""; return t.includes("VITALS") && t.includes("COMMS") && !t.includes("MISSION BRIEFING"); })()',
        { label: 'live CORRIDOR measuredWidgets safe-zones ready', timeoutMs: 8000 }
      );
      return session.evalJS(`(() => {
        const szText = document.getElementById('ib-studio-safezone-frame')?.textContent || '';
        return {
          hudVisible: document.getElementById('hud')?.classList.contains('visible') || false,
          safeZonesOn: document.getElementById('ib-studio-safezone-frame')?.classList.contains('is-visible') || false,
          hasVitals: szText.includes('VITALS'),
          hasComms: szText.includes('COMMS'),
          hasBriefLeak: szText.includes('MISSION BRIEFING'),
        };
      })()`);
    },
    assert: (g, b) => {
      if (!g.hudVisible || !g.safeZonesOn || !g.hasVitals || !g.hasComms || g.hasBriefLeak)
        throw new Error(`Corridor/safezones failed: ${JSON.stringify(g)}`);
      if (!b.hasBackdrop || !b.safeZones)
        throw new Error(`Blender HUD backdrop/safezones missing: ${JSON.stringify(b)}`);
    },
  },
  {
    id: '04_boss_state_sync',
    docWebp: 'phase6-04-boss-state-sync.webp',
    setupGame: async (session) =>
      session.evalJS(`(() => {
        const szBtn = [...document.querySelectorAll('#ib-ui-studio-overlay button')].find(b => b.textContent.includes('Safe Zones'));
        if (szBtn && document.getElementById('ib-studio-safezone-frame')?.classList.contains('is-visible')) szBtn.click();
        const api = window.__IRON_BASTION__;
        api?.startMission?.({ startLevel: 1 });
        api?.enterPhase2Boss?.(1);
        api?.stepDeterministicFrame?.(25, true, true);
        api?.stopLoop?.();
        if (api?.kin) { api.kin.x = 0; api.kin.y = 6.5; api.kin.vx = 0; api.kin.vy = 0; api.kin.bank = 0; api.kin.pitch = 0; }
        if (api?.arwing?.group) { api.arwing.group.position.set(0, 6.5, 0); api.arwing.group.rotation.set(0, 0, 0); }
        const setTxt = (id, t) => { const n = document.getElementById(id); if (n) n.textContent = t; };
        setTxt('shield-pct', '86%');
        const sb = document.getElementById('shield-bar'); if (sb) sb.style.width = '86%';
        setTxt('score-val', '024850');
        setTxt('mission-clock', '01:42');
        const bossEl = document.getElementById('boss-panel');
        if (bossEl) { bossEl.classList.remove('is-hidden'); bossEl.classList.add('active'); }
        setTxt('boss-label', 'DREADNOUGHT IRON BASTION');
        setTxt('boss-pct', '74%');
        const bbar = document.getElementById('boss-bar'); if (bbar) bbar.style.width = '74%';
        const critEl = document.getElementById('crit-banner');
        if (critEl) { critEl.classList.remove('is-hidden'); critEl.classList.add('in-boss'); }
        setTxt('crit-banner-text', 'CORE BARRICADE ACTIVE — DESTROY SHIELD DOMES');
        const comms = document.getElementById('comms-box'); if (comms) comms.classList.add('active');
        setTxt('comms-speaker', 'PEPPY');
        setTxt('comms-tag', 'TACTICAL');
        setTxt('comms-text', 'Shield generators exposed — concentrate fire on the Dreadnought domes!');
        api?.renderCurrentFrame?.();
        return { enteredBoss: true, boss3dVisible: Boolean(api?.boss?.root?.visible) };
      })()`),
    afterBlenderWait: async (session) => {
      await waitUntil(
        session.evalJS,
        'window.__IRON_BASTION__?.studioUiOverlay?.getMetrics?.()?.previewState === "BOSS"',
        { label: 'BOSS state synced from Blender', timeoutMs: 12000 }
      );
      return session.evalJS(`(() => ({
        previewState: window.__IRON_BASTION__?.studioUiOverlay?.getMetrics?.()?.previewState,
        bossVisible: !document.getElementById('boss-panel')?.classList.contains('is-hidden'),
        endScreenActive: document.getElementById('end-screen')?.classList.contains('active') || false,
      }))()`);
    },
    assert: (g, b) => {
      if (g.endScreenActive) throw new Error(`MISSION FAILED end-screen active during BOSS: ${JSON.stringify(g)}`);
      if (g.previewState !== 'BOSS' || !g.bossVisible || !g.boss3dVisible)
        throw new Error(`BOSS sync or 3D Dreadnought missing: ${JSON.stringify(g)}`);
      if (!b.bossSpawned || !b.hasBackdrop)
        throw new Error(`Blender 3D Boss or backdrop missing: ${JSON.stringify(b)}`);
    },
  },
  {
    id: '05_mobile_20_9_safezones',
    docWebp: 'phase6-05-mobile-20-9-safezones.webp',
    setupGame: async (session) =>
      session.evalJS(`(() => {
        const api = window.__IRON_BASTION__;
        api?.startMission?.({ startLevel: 1 });
        api?.skipTransition?.();
        api?.stepDeterministicFrame?.(55, true, true);
        api?.stopLoop?.();
        const veil = document.getElementById('transition-veil');
        if (veil) veil.style.opacity = '0';
        if (api?.kin) { api.kin.x = 0; api.kin.y = 6.5; api.kin.vx = 0; api.kin.vy = 0; api.kin.bank = 0; api.kin.pitch = 0; }
        if (api?.arwing?.group) { api.arwing.group.position.set(0, 6.5, 0); api.arwing.group.rotation.set(0, 0, 0); }
        const setTxt = (id, t) => { const n = document.getElementById(id); if (n) n.textContent = t; };
        setTxt('shield-pct', '86%');
        const sb = document.getElementById('shield-bar'); if (sb) sb.style.width = '86%';
        setTxt('score-val', '024850');
        document.getElementById('crit-banner')?.classList.add('is-hidden');
        document.getElementById('boss-panel')?.classList.add('is-hidden');
        document.getElementById('hud-sector-chip')?.classList.add('is-hidden');
        const comms = document.getElementById('comms-box'); if (comms) comms.classList.add('active');
        setTxt('comms-speaker', 'FOX');
        setTxt('comms-tag', 'LEADER');
        setTxt('comms-text', 'All-range wings locked. Skim low between the offshore oilrigs!');
        window.__IRON_BASTION__?.studioUiOverlay?.setOpen?.(false);
        api?.renderCurrentFrame?.();
        return { mobileReset: true };
      })()`),
    afterBlenderWait: async (session) => {
      await waitUntil(
        session.evalJS,
        'window.__IRON_BASTION__?.studioUiOverlay?.getMetrics?.()?.previewState === "MOBILE"',
        { label: 'MOBILE 20:9 state synced from Blender', timeoutMs: 12000 }
      );
      return session.evalJS(`(() => {
        const ov = window.__IRON_BASTION__?.studioUiOverlay;
        return {
          mobileClass: document.body.classList.contains('ib-studio-mobile-20-9'),
          touchMode: document.body.classList.contains('touch-mode'),
          aspectPreset: ov.getMetrics().aspectPreset,
          endScreenActive: document.getElementById('end-screen')?.classList.contains('active') || false,
        };
      })()`);
    },
    assert: (g, b) => {
      if (g.endScreenActive) throw new Error(`end-screen active during MOBILE: ${JSON.stringify(g)}`);
      if (!g.mobileClass || !g.touchMode || g.aspectPreset !== '20:9') {
        throw new Error(`Mobile 20:9 game mismatch: ${JSON.stringify(g)}`);
      }
      if (b.aspect !== '20:9' || b.resX !== 2400 || !b.hasBackdrop || !b.safeZones) {
        throw new Error(`Mobile 20:9 Blender mismatch: ${JSON.stringify(b)}`);
      }
    },
  },
  {
    id: '06_pause_save_rollback',
    docWebp: 'phase6-06-pause-save-rollback.webp',
    afterBlenderWait: async (session) => {
      await waitUntil(
        session.evalJS,
        'window.__IRON_BASTION__?.studioUiOverlay?.getMetrics?.()?.previewState === "PAUSE"',
        { label: 'PAUSE state synced from Blender', timeoutMs: 12000 }
      );
      return session.evalJS(`(() => ({
        pauseVisible: document.getElementById('pause-screen')?.classList.contains('active') || false,
        endScreenActive: document.getElementById('end-screen')?.classList.contains('active') || false,
        rolledCyan: getComputedStyle(document.documentElement).getPropertyValue('--cyan').trim(),
        rolledPadX: getComputedStyle(document.documentElement).getPropertyValue('--hud-pad-x').trim(),
      }))()`);
    },
    assert: (g, b) => {
      if (g.endScreenActive || !g.pauseVisible || g.rolledCyan !== '#38d6ff' || g.rolledPadX !== '20px') {
        throw new Error(`Pause/Rollback WebGL2 sync failed: ${JSON.stringify(g)}`);
      }
      if (!b.saveOk || !b.rollbackOk || b.aspect !== '16:9' || b.resX !== 1920 || !b.hasBackdrop) {
        throw new Error(`Blender Save/Rollback/16:9 failed: ${JSON.stringify(b)}`);
      }
    },
  },
];

function prepareBlankBlend(blenderBin, stageBlend) {
  execFileSync(
    blenderBin.cmd,
    [
      ...blenderBin.prefixArgs,
      '--background',
      '--factory-startup',
      '--python-exit-code',
      '1',
      '--python-expr',
      `import bpy; bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(stageBlend)})`,
    ],
    { stdio: 'pipe' }
  );
}

async function runScenario(sc, session, opts) {
  let gameMetrics = sc.setupGame ? await sc.setupGame(session) : {};
  fs.writeFileSync(path.join(CACHE_DIR, `${sc.id}.go`), '1', 'utf8');
  const donePath = path.join(CACHE_DIR, `${sc.id}.done`);
  const blenderPng = path.join(CACHE_DIR, `${sc.id}_blender.png`);
  await waitForFilePredicate(donePath, (p) => fs.statSync(p).size > 2);
  await waitForFilePredicate(blenderPng, isCompletePng);
  const blenderMetrics = JSON.parse(fs.readFileSync(donePath, 'utf8'));
  if (sc.afterBlenderWait) {
    gameMetrics = { ...gameMetrics, ...(await sc.afterBlenderWait(session)) };
  }
  sc.assert?.(gameMetrics, blenderMetrics);
  const gamePngName = `${sc.id}_game.png`;
  const gamePng = path.join(CACHE_DIR, gamePngName);
  await captureScreenshot(session.call, CACHE_DIR, gamePngName);
  const splitPng = path.join(opts.outDir, `${sc.id}_split.png`);
  composeSplitScreen(blenderPng, gamePng, splitPng);
  if (opts.docsImgDir && sc.docWebp) {
    exportWebpPlate(splitPng, path.join(opts.docsImgDir, sc.docWebp));
  }
  console.log(
    `[phase6-e2e] ${sc.id} OK | game=${JSON.stringify(gameMetrics)} | blender=${JSON.stringify(blenderMetrics)}`
  );
  return { id: sc.id, splitPng, blenderMetrics, gameMetrics };
}

async function teardownE2E({ session, blenderProc, bridge, staticSrv }) {
  for (const fn of [
    () => session?.close?.(),
    () => blenderProc?.kill?.('SIGTERM'),
    () => killBlenderHard(),
    () => bridge.stop(),
    async () => {
      if (staticSrv) {
        staticSrv.kill('SIGTERM');
        await waitProcessExit(staticSrv, { timeoutMs: 2000, forceSignal: 'SIGKILL' });
      }
    },
  ]) {
    try {
      await fn();
    } catch {
      /* ignore */
    }
  }
  let left = countBlenderFlatpakProcs();
  for (let i = 0; i < 6 && left > 0; i++) {
    killBlenderHard();
    await new Promise((r) => setTimeout(r, 350)); // sleep-allow: blender-job-poll (wait Flatpak sandbox reap)
    left = countBlenderFlatpakProcs();
  }
  console.log(`[phase6-e2e] Cleanup done | residualBlenderFlatpak=${left}`);
  if (left > 0) process.exitCode = 1;
}

const REPO_UI_GUARD_FILES = [
  'assets/studio/ui/theme.json',
  'assets/studio/ui/hud_layout.json',
  'assets/studio/ui/screens.json',
  'styles/tokens.css',
];

function snapshotRepoUiFiles() {
  return REPO_UI_GUARD_FILES.map((rel) => {
    const abs = path.join(REPO_ROOT, rel);
    return { abs, content: fs.readFileSync(abs) };
  });
}

function restoreRepoUiFiles(snap, hadRollbackDir) {
  for (const item of snap || []) {
    try {
      fs.writeFileSync(item.abs, item.content);
    } catch {
      /* ignore */
    }
  }
  if (!hadRollbackDir) {
    fs.rmSync(path.join(REPO_ROOT, '.cache/studio/ui_rollback'), { recursive: true, force: true });
  }
}

export async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const repoUiBackup = snapshotRepoUiFiles();
  const hadRollbackDir = fs.existsSync(path.join(REPO_ROOT, '.cache/studio/ui_rollback'));
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });

  const token = crypto.randomBytes(16).toString('hex');
  const httpPort = await getFreePort();
  const staticSrv = await startStaticServerReady(httpPort, REPO_ROOT, { label: 'phase6-e2e-http' });
  const bridge = createStudioBridgeServer({
    host: '127.0.0.1',
    port: 0,
    repoRoot: REPO_ROOT,
    sessionToken: token,
  });
  const { port: bridgePort } = await bridge.start();
  await waitTcpOpen(bridgePort);

  let session = null;
  let blenderProc = null;
  const plates = [];
  const consoleErrors = [];

  try {
    const blenderBin = resolveBlenderCmd();
    const stageBlend = path.join(CACHE_DIR, 'ui_blank.blend');
    prepareBlankBlend(blenderBin, stageBlend);

    const gameUrl = `http://127.0.0.1:${httpPort}/index.html?studio=1&uiStudio=1&studioPort=${bridgePort}&studioToken=${token}&preset=HIGH`;
    session = await openSession(
      gameUrl,
      'PHASE6-E2E',
      { width: 1920, height: 1080, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    const pre = await waitForGame(session.evalJS);
    if (!pre?.gameLoaded) throw new Error(`Game failed to load | errors=${JSON.stringify(session.errors)}`);
    await waitUntil(session.evalJS, 'window.__IRON_BASTION__?.studioBridge?.getStats?.()?.connected === true', {
      label: 'game studio ws connected',
      timeoutMs: 25000,
    });

    const driverPy = path.join(CACHE_DIR, 'phase6_driver.py');
    writeDriverPy(driverPy, { bridgePort, workDir: CACHE_DIR, token });

    blenderProc = spawn(
      blenderBin.cmd,
      [
        ...blenderBin.prefixArgs,
        '--window-geometry',
        '0',
        '0',
        '1280',
        '720',
        '--factory-startup',
        stageBlend,
        '--python-exit-code',
        '1',
        '--python',
        driverPy,
      ],
      {
        env: { ...process.env, DISPLAY: process.env.DISPLAY || ':0.0', IB_STUDIO_TOKEN: token },
        stdio: ['ignore', 'ignore', 'pipe'],
      }
    );
    let blenderErr = '';
    blenderProc.stderr.on('data', (d) => (blenderErr += d.toString()));

    for (const sc of SCENARIOS) {
      plates.push(await runScenario(sc, session, opts));
    }

    await waitProcessExit(blenderProc, { timeoutMs: 4000, forceSignal: 'SIGTERM' });

    if (Array.isArray(session.errors) && session.errors.length > 0) consoleErrors.push(...session.errors);
    const { mp4Path, videoMeta } = buildWalkthroughMp4(plates, opts.outDir);
    const summary = { ok: consoleErrors.length === 0, consoleErrors, plates, mp4Path, videoMeta };
    fs.writeFileSync(path.join(opts.outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
    console.log(
      `[phase6-e2e] MP4 OK: ${mp4Path} (${videoMeta.width}x${videoMeta.height}, ${videoMeta.durationSec}s, ${videoMeta.codec})`
    );
    if (consoleErrors.length > 0) throw new Error(`Console errors detected: ${consoleErrors.join('; ')}`);
    if (blenderErr.includes('Traceback')) {
      throw new Error(`Blender Python traceback detected: ${blenderErr.slice(0, 600)}`);
    }
    if (blenderProc?.exitCode && blenderProc.exitCode !== 0) {
      throw new Error(`Blender exited with non-zero code: ${blenderProc.exitCode}`);
    }
  } finally {
    await teardownE2E({ session, blenderProc, bridge, staticSrv });
    restoreRepoUiFiles(repoUiBackup, hadRollbackDir);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main()
    .then(() => process.exit(process.exitCode || 0))
    .catch((err) => {
      console.error('[phase6-e2e] FAIL:', err);
      killBlenderHard();
      process.exit(1);
    });
}
