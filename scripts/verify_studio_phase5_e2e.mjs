#!/usr/bin/env node
/**
 * 100%-Live Split-Screen E2E verification for Blender 5.3.0 Studio Phase 5 (#231) — FX & Post-FX Studio:
 *   01_canonical_live          : Blender IB FX N-Panel (Canonical) | Iron Bastion WebGL2 Vulkan (S1)
 *   02_postfx_cyber_hdr_live   : Profile High Contrast Cyber + AgX/Kawase/Grading + HDR Arwing Engine live (<16ms)
 *   03_fxaa_split_view         : Toggle FXAA Split-View ON (cyan split line + live AA compare)
 *   04_sandbox_fireball_025x   : Slow-Mo 0.25x + 1-click Fireball PBR Sandbox trigger
 *   05_sandbox_blast_wave_025x : Slow-Mo 0.25x + 1-click Blast Wave (Nova Cyan) Sandbox trigger
 *   06_sandbox_roll_warp_025x  : Slow-Mo 0.25x + 1-click Roll Warp plasma refraction trigger
 *   07_sandbox_boss_beam_025x  : Slow-Mo 0.25x + 1-click Boss Beam HDR laser trigger
 *   08_sandbox_water_splash_1x : Speed 1.0x + 1-click Water Splash 3D spray/ring trigger
 *   09_save_reset_canonical    : Save JSON round-trip (isolated copy) + 1-click Reset canonical verified
 *
 * Strictly event-driven, flatpak kill in finally, 0 lingering Blender processes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createStudioBridgeServer } from './studio_bridge.mjs';
import {
  captureScreenshot,
  getFreePort,
  openSession,
  startStaticServer,
  waitForGame,
  waitUntil,
} from './lib/cdp.mjs';
import { probeVideoMetadata } from './lib/screencast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(REPO_ROOT, '.cache/studio/phase5_e2e');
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
  } catch {}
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

function waitForFilePredicate(filePath, predicate, timeoutMs = 45000) {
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
      } catch {}
      fn(val);
    };
    const check = () => {
      if (settled || !fs.existsSync(filePath)) return;
      try {
        if (predicate(filePath)) finish(resolve, filePath);
      } catch {}
    };
    const timer = setTimeout(() => finish(reject, new Error(`Timed out waiting for ${filePath}`)), timeoutMs);
    watcher = fs.watch(dir, (_ev, fname) => {
      if (!fname || fname === base) check();
    });
    check();
  });
}

function composeSplitScreen(blenderPng, gamePng, outPng) {
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-i',
    blenderPng,
    '-i',
    gamePng,
    '-filter_complex',
    '[0:v]scale=960:540[L];[1:v]scale=960:540[R];[L][R]hstack=inputs=2[OUT]',
    '-map',
    '[OUT]',
    outPng,
  ]);
}

function encodeWebp(pngPath, webpPath, q = 84) {
  execFileSync('cwebp', ['-quiet', '-q', String(q), '-m', '6', pngPath, '-o', webpPath]);
}

function writeDriverPy(driverPath, { bridgePort, workDir, token, tempSaveRoot }) {
  const src = `
import contextlib, json, os, sys, math
import bpy

ROOT = ${JSON.stringify(REPO_ROOT)}
WORK = ${JSON.stringify(workDir)}
TEMP_SAVE = ${JSON.stringify(tempSaveRoot)}
PORT = ${bridgePort}
TOKEN = ${JSON.stringify(token)}
os.environ["IB_ROOT"] = ROOT
os.environ["IRON_BASTION_REPO_ROOT"] = ROOT
os.environ["IB_STUDIO_TOKEN"] = TOKEN

if os.path.join(ROOT, "blender") not in sys.path:
    sys.path.insert(0, os.path.join(ROOT, "blender"))

import iron_bastion_studio
from iron_bastion_studio import ops_fx

def focus_ui(category="IB FX"):
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type == "VIEW_3D":
                sp = area.spaces.active
                sp.show_region_ui = True
                sp.shading.type = "MATERIAL"
                for reg in area.regions:
                    if reg.type == "UI":
                        with contextlib.suppress(Exception):
                            reg.active_panel_category = category
                area.tag_redraw()

def grab(name):
    focus_ui("IB FX")
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=3)
    out_png = os.path.join(WORK, f"blender_{name}.png")
    bpy.ops.screen.screenshot(filepath=out_png)
    return out_png

def write_marker(name, data):
    tmp = os.path.join(WORK, f"marker_{name}.json.tmp")
    dst = os.path.join(WORK, f"marker_{name}.json")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh)
    os.replace(tmp, dst)

stage = {"idx": -1}

def step():
    try:
        idx = stage["idx"]
        scene = bpy.context.scene
        if idx == -1:
            if hasattr(bpy.types.Scene, "ib_fx_profile"):
                with contextlib.suppress(Exception):
                    iron_bastion_studio.unregister()
            iron_bastion_studio.register()
            scene.ib_asset_repo_root = ROOT
            scene.ib_bridge_host = "127.0.0.1"
            scene.ib_bridge_port = PORT
            ops_fx.load_vfx_into_scene(scene, ROOT, "canonical")
            with contextlib.suppress(Exception):
                iron_bastion_studio.ops_materials.set_viewport_material_preview(bpy.context)
            bpy.ops.ib_studio.connect()
            focus_ui("IB FX")
            stage["idx"] = 0
            return 0.35

        if idx == 0:
            bpy.ops.ib_studio.fx_push()
            stage["idx"] = 100
            return 0.35
        if idx == 100:
            grab("01_canonical_live")
            write_marker("01_canonical_live", {"profile": scene.ib_fx_profile, "status": scene.ib_fx_status})
            stage["idx"] = 1
            return 0.15

        if idx == 1:
            if not os.path.exists(os.path.join(WORK, "go_02.flag")):
                return 0.08
            scene.ib_fx_sec_hdr = True
            scene.ib_fx_profile = "high_contrast_cyber"
            scene.ib_fx_exposure = 1.28
            scene.ib_fx_bloom_gain = 1.85
            scene.ib_fx_grade_cool = (0.82, 0.96, 1.15)
            scene.ib_fx_grade_warm = (1.12, 0.94, 0.88)
            scene.ib_fx_grade_contrast = 0.28
            scene.ib_fx_energy_role = "arwingEngine"
            scene.ib_fx_energy_color = (1.0, 0.22, 0.92)
            scene.ib_fx_energy_intensity = 4.6
            bpy.ops.ib_studio.fx_push()
            stage["idx"] = 101
            return 0.35
        if idx == 101:
            grab("02_postfx_cyber_hdr_live")
            write_marker("02_postfx_cyber_hdr_live", {"profile": scene.ib_fx_profile, "exposure": scene.ib_fx_exposure, "status": scene.ib_fx_status})
            stage["idx"] = 2
            return 0.15

        if idx == 2:
            if not os.path.exists(os.path.join(WORK, "go_03.flag")):
                return 0.08
            scene.ib_fx_sec_hdr = False
            scene.ib_fx_fxaa_split = True
            stage["idx"] = 102
            return 0.35
        if idx == 102:
            grab("03_fxaa_split_view")
            write_marker("03_fxaa_split_view", {"fxaaSplit": scene.ib_fx_fxaa_split, "status": scene.ib_fx_status})
            stage["idx"] = 3
            return 0.15

        if idx == 3:
            if not os.path.exists(os.path.join(WORK, "go_04.flag")):
                return 0.08
            scene.ib_fx_fxaa_split = False
            scene.ib_fx_sec_postfx = False
            scene.ib_fx_sec_sandbox = True
            scene.ib_fx_sandbox_scale = 2.8
            scene.ib_fx_sandbox_palette = "0"
            scene.ib_fx_sandbox_duration = 3.0
            bpy.ops.ib_studio.fx_set_timescale(value=0.25)
            bpy.ops.ib_studio.fx_trigger(effect="fireball")
            stage["idx"] = 103
            return 0.35
        if idx == 103:
            grab("04_sandbox_fireball_025x")
            write_marker("04_sandbox_fireball_025x", {"effect": "fireball", "timeScale": scene.ib_fx_time_scale, "status": scene.ib_fx_status})
            stage["idx"] = 4
            return 0.15

        if idx == 4:
            if not os.path.exists(os.path.join(WORK, "go_05.flag")):
                return 0.08
            scene.ib_fx_sandbox_scale = 3.4
            scene.ib_fx_sandbox_palette = "1"
            bpy.ops.ib_studio.fx_trigger(effect="blast_wave")
            stage["idx"] = 104
            return 0.45
        if idx == 104:
            grab("05_sandbox_blast_wave_025x")
            write_marker("05_sandbox_blast_wave_025x", {"effect": "blast_wave", "timeScale": scene.ib_fx_time_scale, "status": scene.ib_fx_status})
            stage["idx"] = 5
            return 0.15

        if idx == 5:
            if not os.path.exists(os.path.join(WORK, "go_06.flag")):
                return 0.08
            scene.ib_fx_sandbox_scale = 1.6
            bpy.ops.ib_studio.fx_trigger(effect="roll_warp")
            stage["idx"] = 105
            return 0.45
        if idx == 105:
            grab("06_sandbox_roll_warp_025x")
            write_marker("06_sandbox_roll_warp_025x", {"effect": "roll_warp", "timeScale": scene.ib_fx_time_scale, "status": scene.ib_fx_status})
            stage["idx"] = 6
            return 0.15

        if idx == 6:
            if not os.path.exists(os.path.join(WORK, "go_07.flag")):
                return 0.08
            scene.ib_fx_sandbox_scale = 1.9
            bpy.ops.ib_studio.fx_trigger(effect="boss_beam")
            stage["idx"] = 106
            return 0.35
        if idx == 106:
            grab("07_sandbox_boss_beam_025x")
            write_marker("07_sandbox_boss_beam_025x", {"effect": "boss_beam", "timeScale": scene.ib_fx_time_scale, "status": scene.ib_fx_status})
            stage["idx"] = 7
            return 0.15

        if idx == 7:
            if not os.path.exists(os.path.join(WORK, "go_08.flag")):
                return 0.08
            bpy.ops.ib_studio.fx_set_timescale(value=1.0)
            scene.ib_fx_sandbox_scale = 3.2
            bpy.ops.ib_studio.fx_trigger(effect="water_splash")
            stage["idx"] = 107
            return 0.35
        if idx == 107:
            grab("08_sandbox_water_splash_1x")
            write_marker("08_sandbox_water_splash_1x", {"effect": "water_splash", "timeScale": scene.ib_fx_time_scale, "status": scene.ib_fx_status})
            stage["idx"] = 8
            return 0.15

        if idx == 8:
            if not os.path.exists(os.path.join(WORK, "go_09.flag")):
                return 0.08
            # Verify real Save JSON operator against isolated repo copy (zero repo pollution!)
            scene.ib_asset_repo_root = TEMP_SAVE
            stage["saveOk"] = bpy.ops.ib_studio.fx_save_json() == {"FINISHED"}
            scene.ib_asset_repo_root = ROOT
            scene.ib_fx_sec_postfx = True
            bpy.ops.ib_studio.fx_reset()
            stage["idx"] = 108
            return 0.35
        if idx == 108:
            grab("09_save_reset_canonical")
            write_marker("09_save_reset_canonical", {
                "saveOk": bool(stage.get("saveOk")),
                "profile": scene.ib_fx_profile,
                "timeScale": scene.ib_fx_time_scale,
                "fxaaSplit": scene.ib_fx_fxaa_split,
                "status": scene.ib_fx_status,
            })
            stage["idx"] = 999
            return 0.25

        if idx == 999:
            bpy.ops.wm.quit_blender()
            return None
    except Exception as exc:
        write_marker("error", {"error": str(exc)})
        bpy.ops.wm.quit_blender()
        return None
    return 0.1

bpy.app.timers.register(step, first_interval=0.25)
`;
  fs.writeFileSync(driverPath, src, 'utf8');
}

const SCENARIOS = [
  { id: '01_canonical_live', flag: null, check: 's.activeProfile === "canonical"' },
  {
    id: '02_postfx_cyber_hdr_live',
    flag: 'go_02.flag',
    check: 's.activeProfile === "high_contrast_cyber" && s.postfx.exposure > 1.2',
  },
  { id: '03_fxaa_split_view', flag: 'go_03.flag', check: 's.fxaaSplit === true' },
  {
    id: '04_sandbox_fireball_025x',
    flag: 'go_04.flag',
    check: 's.activeEffect === "fireball" && Math.abs(s.timeScale - 0.25) < 0.02',
  },
  { id: '05_sandbox_blast_wave_025x', flag: 'go_05.flag', check: 's.activeEffect === "blast_wave"' },
  { id: '06_sandbox_roll_warp_025x', flag: 'go_06.flag', check: 's.activeEffect === "roll_warp"' },
  { id: '07_sandbox_boss_beam_025x', flag: 'go_07.flag', check: 's.activeEffect === "boss_beam"' },
  {
    id: '08_sandbox_water_splash_1x',
    flag: 'go_08.flag',
    check: 's.activeEffect === "water_splash" && Math.abs(s.timeScale - 1.0) < 0.02',
  },
  {
    id: '09_save_reset_canonical',
    flag: 'go_09.flag',
    check: 's.activeProfile === "canonical" && s.fxaaSplit === false && Math.abs(s.timeScale - 1.0) < 0.02',
  },
];

async function captureScenarioPlate(sc, session, opts) {
  if (sc.flag) fs.writeFileSync(path.join(CACHE_DIR, sc.flag), '1', 'utf8');
  const markerPath = path.join(CACHE_DIR, `marker_${sc.id}.json`);
  const blenderPng = path.join(CACHE_DIR, `blender_${sc.id}.png`);
  await waitForFilePredicate(markerPath, (p) => fs.statSync(p).size > 2, 45000);
  await waitForFilePredicate(blenderPng, isCompletePng, 25000);
  await waitUntil(
    session.evalJS,
    `(() => { const s = window.__IRON_BASTION__?.studioBridge?.getFxState?.(); return Boolean(s && (${sc.check})); })()`,
    { label: `WebGL2 state ${sc.id}`, timeoutMs: 12000 }
  );
  await session.evalJS(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))`
  );
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.getLoopRef?.()?.requestPausedRender?.();
    g.renderCurrentFrame?.();
  })()`);
  const fxState = await session.evalJS(`window.__IRON_BASTION__?.studioBridge?.getFxState?.()`);
  const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  const gamePngName = `game_${sc.id}.png`;
  const gamePng = path.join(CACHE_DIR, gamePngName);
  const splitPng = path.join(opts.outDir, `${sc.id}_split.png`);
  await captureScreenshot(session.call, CACHE_DIR, gamePngName);
  composeSplitScreen(blenderPng, gamePng, splitPng);
  if (opts.docsImgDir) encodeWebp(splitPng, path.join(opts.docsImgDir, `${sc.id}.webp`));
  console.log(
    `[phase5-e2e] PASS ${sc.id} | applyMs=${fxState.lastApplyMs} | profile=${fxState.activeProfile} | eff=${fxState.activeEffect} | ts=${fxState.timeScale}`
  );
  return {
    id: sc.id,
    splitPng,
    marker,
    fxState: {
      activeProfile: fxState.activeProfile,
      exposure: fxState.postfx.exposure,
      kawaseGain: fxState.postfx.bloom.kawaseGain,
      fxaaSplit: fxState.fxaaSplit,
      timeScale: fxState.timeScale,
      activeEffect: fxState.activeEffect,
      triggerCount: fxState.triggerCount,
      lastApplyMs: fxState.lastApplyMs,
    },
  };
}

function buildWalkthroughMp4(plates, outDir) {
  const concatTxt = path.join(CACHE_DIR, 'concat.txt');
  const lines = plates.map((p) => `file '${p.splitPng}'\nduration 2.2`);
  lines.push(`file '${plates[plates.length - 1].splitPng}'`);
  fs.writeFileSync(concatTxt, lines.join('\n') + '\n', 'utf8');
  const mp4Path = path.join(outDir, 'phase5_fx_studio_split_screen.mp4');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    concatTxt,
    '-vf',
    'fps=30,format=yuv420p',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    mp4Path,
  ]);
  return { mp4Path, videoMeta: probeVideoMetadata(mp4Path) };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });
  if (opts.docsImgDir) fs.mkdirSync(opts.docsImgDir, { recursive: true });

  // Isolated repo copy for Save JSON operator live verification (zero dirty files in git)
  const tempSaveRoot = path.join(CACHE_DIR, 'temp_save_repo');
  fs.cpSync(path.join(REPO_ROOT, 'assets/studio/vfx'), path.join(tempSaveRoot, 'assets/studio/vfx'), {
    recursive: true,
  });

  const token = crypto.randomBytes(12).toString('hex');
  const bridge = createStudioBridgeServer({
    host: '127.0.0.1',
    port: 0,
    repoRoot: REPO_ROOT,
    sessionToken: token,
  });
  const { port: bridgePort } = await bridge.start();
  const httpPort = await getFreePort();
  const staticSrv = startStaticServer(httpPort, REPO_ROOT);
  await Promise.all([waitTcpOpen(bridgePort), waitTcpOpen(httpPort)]);

  let session = null;
  let blenderProc = null;
  const consoleErrors = [];
  const plates = [];

  try {
    // 1. Create blank .blend with Arwing reference mesh (so Blender viewport isn't an empty grey void!)
    const blankBlend = path.join(CACHE_DIR, 'fx_studio_stage.blend');
    const arwingBlend = path.join(REPO_ROOT, 'assets-src/blender/ships/arwing_mk4.blend');
    const blenderBin = resolveBlenderCmd();
    if (fs.existsSync(arwingBlend)) {
      fs.copyFileSync(arwingBlend, blankBlend);
    } else {
      execFileSync(
        blenderBin.cmd,
        [
          ...blenderBin.prefixArgs,
          '--background',
          '--factory-startup',
          '--python-exit-code',
          '1',
          '--python-expr',
          `import bpy; bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blankBlend)})`,
        ],
        { stdio: 'pipe' }
      );
    }

    // 2. Launch real Chromium WebGL2 Vulkan on EXACT fxStudio=1 URL (proves 0-click auto-start into Photo Mode!)
    const gameUrl = `http://127.0.0.1:${httpPort}/index.html?studio=1&fxStudio=1&studioPort=${bridgePort}&studioToken=${token}&preset=HIGH`;
    session = await openSession(
      gameUrl,
      'PHASE5-E2E',
      { width: 960, height: 540, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    const pre = await waitForGame(session.evalJS);
    if (!pre?.gameLoaded) throw new Error(`Game failed to load | errors=${JSON.stringify(session.errors)}`);
    await waitUntil(session.evalJS, 'window.__IRON_BASTION__?.studioBridge?.getStats?.()?.connected === true', {
      label: 'game studio ws connected',
      timeoutMs: 25000,
    });
    // Assert 0-click ?studio=1&fxStudio=1 auto-boot entered PAUSED_PHOTO with zero manual evalJS call!
    await waitUntil(session.evalJS, 'window.__IRON_BASTION__?.getFsmState?.() === "PAUSED_PHOTO"', {
      label: 'fxStudio=1 auto-entered PAUSED_PHOTO',
      timeoutMs: 15000,
    });

    // 3. Launch real Blender 5.3.0 GUI with Phase 5 driver
    const driverPy = path.join(CACHE_DIR, 'phase5_driver.py');
    writeDriverPy(driverPy, { bridgePort, workDir: CACHE_DIR, token, tempSaveRoot });
    await waitTcpOpen(bridgePort);

    const blenderArgs = [
      ...blenderBin.prefixArgs,
      '--window-geometry',
      '0',
      '0',
      '1280',
      '720',
      '--factory-startup',
      blankBlend,
      '--python-exit-code',
      '1',
      '--python',
      driverPy,
    ];
    blenderProc = spawn(blenderBin.cmd, blenderArgs, {
      env: { ...process.env, DISPLAY: process.env.DISPLAY || ':0.0', IB_STUDIO_TOKEN: token },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let blenderErr = '';
    blenderProc.stderr.on('data', (d) => (blenderErr += d.toString()));

    for (const sc of SCENARIOS) {
      plates.push(await captureScenarioPlate(sc, session, opts));
    }
    if (Array.isArray(session.errors) && session.errors.length > 0) consoleErrors.push(...session.errors);

    const savedProf = JSON.parse(
      fs.readFileSync(path.join(tempSaveRoot, 'assets/studio/vfx/postfx_profiles.json'), 'utf8')
    );
    const savedExposure = savedProf.profiles?.high_contrast_cyber?.exposure;
    if (Math.abs(savedExposure - 1.28) > 0.02) {
      throw new Error(`Save JSON verification failed: expected exposure ~1.28, got ${savedExposure}`);
    }

    const { mp4Path, videoMeta } = buildWalkthroughMp4(plates, opts.outDir);
    const summary = {
      ok: consoleErrors.length === 0,
      consoleErrors,
      savedJsonExposureVerified: savedExposure,
      plates,
      mp4Path,
      videoMeta,
    };
    fs.writeFileSync(path.join(opts.outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
    console.log(
      `[phase5-e2e] MP4 OK: ${mp4Path} (${videoMeta.width}x${videoMeta.height}, ${videoMeta.durationSec}s, ${videoMeta.codec})`
    );
    if (consoleErrors.length > 0) throw new Error(`Console errors detected: ${consoleErrors.join('; ')}`);
    if (blenderErr.includes('Traceback')) console.warn('[phase5-e2e] Blender stderr:', blenderErr.slice(0, 500));
  } finally {
    try {
      await session?.close?.();
    } catch {}
    try {
      blenderProc?.kill?.('SIGTERM');
    } catch {}
    killBlenderHard();
    try {
      await bridge.stop();
    } catch {}
    try {
      staticSrv?.closeAllConnections?.();
      staticSrv?.close?.();
    } catch {}
    const left = countBlenderFlatpakProcs();
    console.log(`[phase5-e2e] Cleanup done | residualBlenderFlatpak=${left}`);
    if (left > 0) {
      killBlenderHard();
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error('[phase5-e2e] FAIL:', err);
  killBlenderHard();
  process.exit(1);
});
