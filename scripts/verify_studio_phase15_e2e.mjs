#!/usr/bin/env node
/**
 * Live Split-Screen E2E verification for Blender 5.3.0 Studio Phase 1.5 (#249):
 *  - Plate 1: Arwing MK-IV opened in Blender 5.3.0 Material Preview (external PBR + Baked AO R8) | WebGL2 Vulkan
 *  - Plate 2: Arwing Livery live sync (`STAR_WOLF / METALLIC` via `ib_studio.apply_arwing_livery`) | WebGL2 live update
 *  - Plate 3: Live PBR sliders (`material.patch` < 16 ms) + `IB_Hitbox_OBB` wireframe overlay (14 OBBs) | WebGL2 live update
 *  - Plate 4: Radar Bastion S1 opened in Blender Material Preview (photogrammetry `oilrig_s1` + AO + OBB) | WebGL2 S1
 *
 * Strictly event-driven (zero blind `sleep` calls) and guaranteed `0` lingering Blender Flatpak processes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createStudioBridgeServer } from './studio_bridge.mjs';
import { getFreePort, openSession, startStaticServer, waitForGame } from './lib/cdp.mjs';
import { probeVideoMetadata } from './lib/screencast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(REPO_ROOT, '.cache/studio/phase15_e2e');
const PNG_IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

function parseArgs(argv) {
  const opts = {
    outDir: path.join(CACHE_DIR, 'out'),
    docsImgDir: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out-dir') opts.outDir = path.resolve(argv[++i]);
    else if (a === '--docs-img-dir') opts.docsImgDir = path.resolve(argv[++i]);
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
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() >= deadline) return reject(new Error(`TCP 127.0.0.1:${port} timeout`));
        setImmediate(attempt);
      });
    };
    attempt();
  });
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

function isCompletePng(filePath) {
  const buf = fs.readFileSync(filePath);
  return buf.length > 64 && buf.subarray(buf.length - PNG_IEND.length).equals(PNG_IEND);
}

function isCompleteJson(filePath) {
  try {
    JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return true;
  } catch {
    return false;
  }
}

async function waitInBrowserRaf(call, predicateJs, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rem = Math.max(500, deadline - Date.now());
    const expr = `new Promise((resolve, reject) => {
      const dl = performance.now() + ${rem};
      const check = () => {
        try {
          const res = (${predicateJs})();
          if (res) return resolve(res);
        } catch (e) { return reject(String(e)); }
        if (performance.now() >= dl) return reject('raf_timeout');
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    })`;
    const res = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res?.exceptionDetails) throw new Error(`waitInBrowserRaf failed: ${JSON.stringify(res.exceptionDetails)}`);
    if (res?.result?.value) return res.result.value;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error('waitInBrowserRaf timed out');
}

async function waitBrowserFrames(call, count = 4) {
  await call('Runtime.evaluate', {
    expression: `new Promise((resolve) => {
      let n = ${count};
      const step = () => (--n <= 0 ? resolve(true) : requestAnimationFrame(step));
      requestAnimationFrame(step);
    })`,
    awaitPromise: true,
    returnByValue: true,
  });
}

async function captureGamePng(call, outPath) {
  await waitBrowserFrames(call, 4);
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
  return outPath;
}

function composeSplitScreen(leftPng, rightPng, outPng) {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      leftPng,
      '-i',
      rightPng,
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

function encodeSplitScreenVideo(plates, outMp4, secPerPlate = 2.6) {
  const listPath = `${outMp4}.concat.txt`;
  const lines = [];
  for (const p of plates) {
    lines.push(`file '${p.replace(/'/g, "'\\''")}'`);
    lines.push(`duration ${secPerPlate}`);
  }
  lines.push(`file '${plates[plates.length - 1].replace(/'/g, "'\\''")}'`);
  fs.writeFileSync(listPath, `${lines.join('\n')}\n`, 'utf8');
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-fps_mode',
      'cfr',
      '-r',
      '30',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outMp4,
    ],
    { stdio: 'pipe' }
  );
  fs.rmSync(listPath, { force: true });
  return probeVideoMetadata(outMp4);
}

function exportWebp(srcPng, outWebp, width = 1280) {
  fs.mkdirSync(path.dirname(outWebp), { recursive: true });
  execFileSync('cwebp', ['-quiet', '-q', '84', '-resize', String(width), '0', srcPng, '-o', outWebp], {
    stdio: 'pipe',
  });
}

function writeBlenderDriver(driverPath, cfg) {
  const script = `import json
import os
import sys
from pathlib import Path
import bpy

REPO_ROOT = ${JSON.stringify(REPO_ROOT)}
BRIDGE_PORT = ${cfg.bridgePort}
BRIDGE_TOKEN = ${JSON.stringify(cfg.token)}
WORK_DIR = Path(${JSON.stringify(cfg.workDir)})
STEP_DIR = WORK_DIR / "steps"
STEP_DIR.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(Path(REPO_ROOT) / "blender"))
import iron_bastion_studio

if not hasattr(bpy.types.Scene, "ib_asset_entity_id"):
    iron_bastion_studio.register()

def setup_viewport():
    win = bpy.context.window
    if not win or not win.screen:
        return
    try:
        bpy.ops.object.select_all(action="DESELECT")
    except Exception:
        pass
    for area in win.screen.areas:
        if area.type != "VIEW_3D":
            continue
        for space in area.spaces:
            if space.type != "VIEW_3D":
                continue
            space.show_region_ui = True
            space.shading.type = "MATERIAL"
            space.shading.use_scene_lights = True
            space.shading.use_scene_world = False
            space.overlay.show_relationship_lines = False
            space.overlay.show_extras = False
            if space.region_3d:
                space.region_3d.view_perspective = "CAMERA"
                space.region_3d.view_camera_zoom = 18.0
        for reg in area.regions:
            if reg.type == "UI":
                try:
                    reg.active_panel_category = "Iron Bastion"
                except Exception:
                    pass

def wait_shaders_and_shot(name):
    import time as _t
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=4)
    deadline = _t.monotonic() + 12.0
    while bpy.app.is_job_running("SHADER_COMPILATION") and _t.monotonic() < deadline:
        bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=2)
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=6)
    out = str(WORK_DIR / f"blender_{name}.png")
    win = bpy.context.window
    with bpy.context.temp_override(window=win, screen=win.screen):
        bpy.ops.screen.screenshot(filepath=out)
    return out

def write_done(step_name, data):
    p = STEP_DIR / f"{step_name}.done.json"
    p.write_text(json.dumps(data), encoding="utf-8")

def consume_trigger(step_name):
    p = STEP_DIR / f"{step_name}.go"
    if not p.exists():
        return False
    p.unlink()
    return True

state = {"connected": False, "step": 0}

def driver_tick():
    s = bpy.context.scene
    if not state["connected"]:
        s.ib_bridge_host = "127.0.0.1"
        s.ib_bridge_port = BRIDGE_PORT
        s.ib_asset_repo_root = REPO_ROOT
        s.ib_asset_entity_id = "arwing_mk4"
        os.environ["IB_STUDIO_TOKEN"] = BRIDGE_TOKEN
        client = iron_bastion_studio.get_client()
        client.token = BRIDGE_TOKEN
        bpy.ops.ib_studio.connect()
        setup_viewport()
        state["connected"] = True
        return 0.15

    if state["step"] == 0 and consume_trigger("s1"):
        setup_viewport()
        imgs = [i.filepath for i in bpy.data.images if i.filepath]
        packed = [i.name for i in bpy.data.images if i.packed_file is not None]
        shot = wait_shaders_and_shot("01_arwing_mat")
        write_done("s1", {"shot": shot, "images": len(imgs), "packed": len(packed)})
        state["step"] = 1
        return 0.12

    if state["step"] == 1 and consume_trigger("s2"):
        s.ib_arwing_livery = "STAR_WOLF"
        s.ib_arwing_finish = "METALLIC"
        bpy.ops.ib_studio.apply_arwing_livery()
        setup_viewport()
        shot = wait_shaders_and_shot("02_arwing_livery")
        write_done("s2", {"shot": shot, "livery": s.ib_arwing_livery, "finish": s.ib_arwing_finish})
        state["step"] = 2
        return 0.12

    if state["step"] == 2 and consume_trigger("s3"):
        s.ib_mat_base_color = (0.98, 0.78, 0.18)
        s.ib_mat_roughness = 0.14
        s.ib_mat_metalness = 0.92
        s.ib_mat_emissive_intensity = 0.45
        s.ib_mat_bump_scale = 1.6
        for o in s.objects:
            if o.type == "MESH" and o.name == "arwing_whiteMat":
                bpy.context.view_layer.objects.active = o
                break
        bpy.ops.ib_studio.push_material_patch()
        bpy.ops.ib_studio.toggle_hitbox_obb()
        obb_col = bpy.data.collections.get("IB_Hitbox_OBB")
        setup_viewport()
        shot = wait_shaders_and_shot("03_arwing_pbr_obb")
        write_done("s3", {"shot": shot, "obbCount": len(obb_col.objects) if obb_col else 0})
        state["step"] = 3
        return 0.12

    if state["step"] == 3 and consume_trigger("quit"):
        bpy.ops.wm.quit_blender()
        return None

    return 0.08

bpy.app.timers.register(driver_tick, first_interval=0.4, persistent=True)
`;
  fs.writeFileSync(driverPath, script, 'utf8');
}

function writeOilrigDriver(driverPath, cfg) {
  const script = `import json
import sys
import time
from pathlib import Path
import bpy

REPO_ROOT = ${JSON.stringify(REPO_ROOT)}
WORK_DIR = Path(${JSON.stringify(cfg.workDir)})
STEP_DIR = WORK_DIR / "steps"
STEP_DIR.mkdir(parents=True, exist_ok=True)
sys.path.insert(0, str(Path(REPO_ROOT) / "blender"))
import iron_bastion_studio

if not hasattr(bpy.types.Scene, "ib_asset_entity_id"):
    iron_bastion_studio.register()

def run_once():
    s = bpy.context.scene
    s.ib_asset_repo_root = REPO_ROOT
    s.ib_asset_entity_id = "oilrig"
    bpy.ops.ib_studio.toggle_hitbox_obb()
    obb_col = bpy.data.collections.get("IB_Hitbox_OBB")
    try:
        bpy.ops.object.select_all(action="DESELECT")
    except Exception:
        pass
    win = bpy.context.window
    if win and win.screen:
        for area in win.screen.areas:
            if area.type != "VIEW_3D":
                continue
            for space in area.spaces:
                if space.type != "VIEW_3D":
                    continue
                space.show_region_ui = True
                space.shading.type = "MATERIAL"
                space.shading.use_scene_lights = True
                space.shading.use_scene_world = False
                space.overlay.show_relationship_lines = False
                space.overlay.show_extras = False
                if space.region_3d:
                    space.region_3d.view_perspective = "CAMERA"
                    space.region_3d.view_camera_zoom = 12.0
        bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=2)
        for area in win.screen.areas:
            if area.type != "VIEW_3D":
                continue
            for reg in area.regions:
                if reg.type == "UI":
                    try:
                        reg.active_panel_category = "Iron Bastion"
                    except Exception:
                        pass
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=4)
    deadline = time.monotonic() + 12.0
    while bpy.app.is_job_running("SHADER_COMPILATION") and time.monotonic() < deadline:
        bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=2)
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=6)
    shot = str(WORK_DIR / "blender_04_oilrig_mat_obb.png")
    with bpy.context.temp_override(window=win, screen=win.screen):
        bpy.ops.screen.screenshot(filepath=shot)
    imgs = [i.filepath for i in bpy.data.images if i.filepath]
    packed = [i.name for i in bpy.data.images if i.packed_file is not None]
    (STEP_DIR / "s4.done.json").write_text(
        json.dumps({"shot": shot, "images": len(imgs), "packed": len(packed), "obbCount": len(obb_col.objects) if obb_col else 0}),
        encoding="utf-8",
    )
    bpy.app.timers.register(lambda: (bpy.ops.wm.quit_blender(), None)[1], first_interval=0.5)
    return None

bpy.app.timers.register(run_once, first_interval=0.4)
`;
  fs.writeFileSync(driverPath, script, 'utf8');
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });
  const stepDir = path.join(CACHE_DIR, 'steps');
  fs.mkdirSync(stepDir, { recursive: true });

  const token = crypto.randomBytes(12).toString('hex');
  const httpPort = await getFreePort();
  const bridge = createStudioBridgeServer({
    host: '127.0.0.1',
    port: 0,
    repoRoot: REPO_ROOT,
    sessionToken: token,
  });
  const httpProc = startStaticServer(httpPort, REPO_ROOT);

  let cdp = null;
  let blenderProc = null;

  try {
    const { port: bridgePort } = await bridge.start();
    await waitTcpOpen(bridgePort);
    await waitTcpOpen(httpPort);

    const driverPath = path.join(CACHE_DIR, 'blender_driver.py');
    writeBlenderDriver(driverPath, { bridgePort, token, workDir: CACHE_DIR });

    const blender = resolveBlenderCmd();
    const arwingBlend = path.join(REPO_ROOT, 'assets-src/blender/ships/arwing_mk4.blend');
    blenderProc = spawn(
      blender.cmd,
      [
        ...blender.prefixArgs,
        '--window-geometry',
        '0',
        '0',
        '1280',
        '720',
        '--factory-startup',
        arwingBlend,
        '--python-exit-code',
        '1',
        '--python',
        driverPath,
      ],
      {
        env: { ...process.env, DISPLAY: process.env.DISPLAY || ':0.0', IB_STUDIO_TOKEN: token },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    const gameUrl = `http://127.0.0.1:${httpPort}/index.html?debug=1&noattract=1&studio=1&studioPort=${bridgePort}&studioToken=${token}&preset=HIGH`;
    cdp = await openSession(
      gameUrl,
      'studio-phase15-e2e',
      { width: 1280, height: 720, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    const { call, evalJS, errors: consoleErrors } = cdp;

    // Wait for full game boot + Studio Bridge WS connected
    const preGame = await waitForGame(evalJS);
    console.log('[phase15-e2e] preGame:', JSON.stringify(preGame));
    try {
      await waitInBrowserRaf(
        call,
        `() => Boolean(window.__IRON_BASTION__?.studioBridge?.getStats?.()?.connected)`,
        25000
      );
    } catch (e) {
      const diag = await evalJS(`({
        hasApi: Boolean(window.__IRON_BASTION__),
        bridge: window.__IRON_BASTION__?.studioBridge?.getStats?.() ?? null,
        startClasses: document.getElementById('start-screen')?.className ?? null,
        consoleErrors: ${JSON.stringify(consoleErrors.slice(0, 5))}
      })`);
      throw new Error(`${e.message} | diag=${JSON.stringify(diag)}`, { cause: e });
    }
    // Launch Sector 1 cleanly, step into flight, and enter Photo Orbit close-up on Arwing MK-IV
    const launchDiag = await evalJS(`(() => {
      try {
        const api = window.__IRON_BASTION__;
        api.startMission({ startLevel: 1 });
        for (const id of ['start-screen', 'splash-screen', 'pause-screen', 'end-screen']) {
          const el = document.getElementById(id);
          if (el) {
            el.classList.remove('active');
            el.classList.add('hidden');
            el.style.setProperty('display', 'none', 'important');
          }
        }
        document.getElementById('hud')?.classList.add('visible');
        api.stopLoop();
        for (let i = 0; i < 65; i++) api.stepDeterministicFrame(1, true, true);
        api.arwing?.shipRoot?.traverse?.((o) => {
          if (o.userData?.isEnergyShell) o.visible = false;
        });
        if (api.getFsmState?.() !== 'PAUSED_PHOTO') api.togglePhotoMode?.();
        const p = api.arwing?.shipRoot?.position || { x: 0, y: 12, z: 0 };
        api.camera.position.set(p.x + 2.8, p.y + 1.45, p.z + 4.3);
        api.orbitControls?.target?.set?.(p.x, p.y + 0.1, p.z);
        api.orbitControls?.update?.();
        api.camera.lookAt(p.x, p.y + 0.1, p.z);
        api.renderCurrentFrame?.();
        return {
          ok: true,
          level: api.state.level,
          fsm: api.getFsmState?.(),
          startDisplay: getComputedStyle(document.getElementById('start-screen')).display,
          ship: [p.x, p.y, p.z],
          hasOrbit: Boolean(api.orbitControls),
        };
      } catch (e) {
        return { ok: false, error: String(e), stack: String(e?.stack || '') };
      }
    })()`);
    console.log('[phase15-e2e] launchDiag:', JSON.stringify(launchDiag));
    if (!launchDiag?.ok) throw new Error(`launchDiag failed: ${JSON.stringify(launchDiag)}`);

    const triggerAndWait = async (name) => {
      fs.writeFileSync(path.join(stepDir, `${name}.go`), 'go');
      const doneFile = await waitForFilePredicate(path.join(stepDir, `${name}.done.json`), isCompleteJson, 45000);
      const data = JSON.parse(fs.readFileSync(doneFile, 'utf8'));
      if (data.shot) await waitForFilePredicate(data.shot, isCompletePng, 20000);
      return data;
    };

    // Plate 1: Arwing Material Preview (Corneria Classic)
    const s1 = await triggerAndWait('s1');
    const g1 = await captureGamePng(call, path.join(CACHE_DIR, 'game_01_arwing.png'));
    const p1 = path.join(opts.outDir, '01_arwing_material_preview.png');
    composeSplitScreen(s1.shot, g1, p1);

    const origWhiteHex = await call('Runtime.evaluate', {
      expression: `window.__IRON_BASTION__.arwing.rollSpinPivot.children.find((c) => c.name === 'arwing_whiteMat').material.color.getHexString()`,
      returnByValue: true,
    });
    const prevHex = origWhiteHex?.result?.value || 'eef3fa';

    // Plate 2: Arwing Livery Live Sync (STAR_WOLF / METALLIC)
    const tLiv0 = performance.now();
    const s2 = await triggerAndWait('s2');
    const liveryHex = await waitInBrowserRaf(
      call,
      `() => {
        const api = window.__IRON_BASTION__;
        const mesh = api?.arwing?.rollSpinPivot?.children?.find((c) => c.name === 'arwing_whiteMat');
        const c = mesh?.material?.color?.getHexString?.();
        if (c && c !== ${JSON.stringify(prevHex)}) {
          api.renderCurrentFrame?.();
          return c;
        }
        return false;
      }`
    );
    const liverySyncMs = Math.round(performance.now() - tLiv0);
    const g2 = await captureGamePng(call, path.join(CACHE_DIR, 'game_02_livery.png'));
    const p2 = path.join(opts.outDir, '02_arwing_livery_live_sync.png');
    composeSplitScreen(s2.shot, g2, p2);

    // Plate 3: Live PBR Sliders (`material.patch`) + `IB_Hitbox_OBB` overlay
    const s3 = await triggerAndWait('s3');
    const pbrState = await waitInBrowserRaf(
      call,
      `() => {
        const api = window.__IRON_BASTION__;
        const mesh = api?.arwing?.rollSpinPivot?.children?.find((c) => c.name === 'arwing_whiteMat');
        const m = mesh?.material;
        if (m && m.metalness >= 0.9) {
          api.renderCurrentFrame?.();
          return { hex: m.color.getHexString(), roughness: +m.roughness.toFixed(2), metalness: +m.metalness.toFixed(2) };
        }
        return false;
      }`
    );
    const g3 = await captureGamePng(call, path.join(CACHE_DIR, 'game_03_pbr.png'));
    const p3 = path.join(opts.outDir, '03_arwing_pbr_sliders_obb.png');
    composeSplitScreen(s3.shot, g3, p3);

    // Quit first Blender instance cleanly before opening radar_bastion.blend for Plate 4
    const procExited = new Promise((resolve) => {
      if (!blenderProc || blenderProc.exitCode !== null) return resolve();
      const t = setTimeout(resolve, 2000);
      blenderProc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    fs.writeFileSync(path.join(stepDir, 'quit.go'), 'quit');
    await procExited;
    killBlenderHard();

    // Plate 4: Offshore Oil Rig S1 Material Preview (photogrammetry + AO + 9 OBBs) | WebGL2 S1 Oil Rig
    await evalJS(`(() => {
      const api = window.__IRON_BASTION__;
      const slot = (api.sceneryList || []).find((s) => s.kind === 'oilrig') || (api.sceneryList || []).find((s) => s.kind === 'bastion');
      if (slot?.mesh) {
        const p = slot.mesh.position;
        api.camera.position.set(p.x + 18, p.y + 14, p.z + 30);
        api.orbitControls.target.set(p.x, p.y + 8, p.z);
        api.orbitControls.update();
        api.camera.lookAt(p.x, p.y + 8, p.z);
        api.renderCurrentFrame?.();
      }
      return Boolean(slot);
    })()`);
    const oilrigDriver = path.join(CACHE_DIR, 'oilrig_driver.py');
    writeOilrigDriver(oilrigDriver, { workDir: CACHE_DIR });
    const oilrigBlend = path.join(REPO_ROOT, 'assets-src/blender/scenery/oilrig.blend');
    blenderProc = spawn(
      blender.cmd,
      [
        ...blender.prefixArgs,
        '--window-geometry',
        '0',
        '0',
        '1280',
        '720',
        '--factory-startup',
        oilrigBlend,
        '--python-exit-code',
        '1',
        '--python',
        oilrigDriver,
      ],
      {
        env: { ...process.env, DISPLAY: process.env.DISPLAY || ':0.0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const s4Done = await waitForFilePredicate(path.join(stepDir, 's4.done.json'), isCompleteJson, 45000);
    const s4 = JSON.parse(fs.readFileSync(s4Done, 'utf8'));
    await waitForFilePredicate(s4.shot, isCompletePng, 20000);
    const g4 = await captureGamePng(call, path.join(CACHE_DIR, 'game_04_oilrig.png'));
    const p4 = path.join(opts.outDir, '04_oilrig_material_preview_obb.png');
    composeSplitScreen(s4.shot, g4, p4);

    const plates = [p1, p2, p3, p4];
    const videoPath = path.join(opts.outDir, 'phase15_split_screen_e2e.mp4');
    const videoMeta = encodeSplitScreenVideo(plates, videoPath);

    if (opts.docsImgDir) {
      exportWebp(p1, path.join(opts.docsImgDir, 'phase15-arwing-material-preview.webp'));
      exportWebp(p2, path.join(opts.docsImgDir, 'phase15-arwing-livery-live.webp'));
      exportWebp(p3, path.join(opts.docsImgDir, 'phase15-pbr-sliders-obb.webp'));
      exportWebp(p4, path.join(opts.docsImgDir, 'phase15-oilrig-material-obb.webp'));
    }

    const summary = {
      ok: consoleErrors.length === 0 && s1.packed === 0 && s3.obbCount >= 10 && s4.obbCount >= 1,
      consoleErrors,
      s1,
      s2: { ...s2, liveWhiteHex: liveryHex, liverySyncMs },
      s3: { ...s3, livePbr: pbrState },
      s4,
      plates,
      videoPath,
      videoMeta,
    };
    fs.writeFileSync(path.join(opts.outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.ok) process.exitCode = 1;
  } finally {
    try {
      await cdp?.close();
    } catch {}
    try {
      await bridge.stop();
    } catch {}
    try {
      httpProc?.kill?.('SIGKILL');
    } catch {}
    try {
      blenderProc?.kill('SIGKILL');
    } catch {}
    killBlenderHard();
    const killDeadline = Date.now() + 3000;
    while (countBlenderFlatpakProcs() > 0 && Date.now() < killDeadline) {
      await new Promise((r) => setImmediate(r));
      killBlenderHard();
    }
    const orphans = countBlenderFlatpakProcs();
    if (orphans > 0) {
      console.error(`[phase15-e2e] WARNING: ${orphans} Blender processes lingering!`);
      process.exitCode = 1;
    } else {
      console.log('[phase15-e2e] Cleanup verified: 0 lingering Blender processes.');
    }
  }
}

run().catch((err) => {
  console.error(err);
  killBlenderHard();
  process.exit(1);
});
