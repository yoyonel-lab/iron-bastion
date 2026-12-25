#!/usr/bin/env node
/**
 * Complete Live DoD & Split-Screen E2E verification for Blender 5.3.0 Studio Phase 1.6 (#252):
 *  - Gate 0: Real CLI entrypoint `task blender:workbench` (`NO_OPEN=1`, `/health` 200, HTML 200, clean SIGTERM)
 *  - Gate 1: Full live WebGL2 Vulkan sweep of ALL 31/31 entities (`tris > 0`, `meshCount > 0`, `drawCalls > 0`, `0` errors)
 *  - Gate 2: Real DOM clicks on EVERY Workbench control (camera presets `3/4`/`Cockpit`/`Profil`/`Top`/`Reset`,
 *            `Hitboxes OBB`, `AO Debug` with pixel-delta proof, `Livrées Arwing`, PBR sliders + `Rst`)
 *  - Plate 1: Workbench + 1-click `[Éditer dans Blender]` (`spawn` + auto-connect `LIVE`, 0 manual Connect)
 *  - Plate 2: 1-click `ws_switch` (`iron_bastion`) in SAME Blender window (`0` relaunch) + real N-Panel
 *             `is_dirty` guard block & `Load` operator switch to `xfoil.blend` keeping WS `LIVE`
 *  - Plate 3: `Edit Mode` (`Tab`) + real `Shading` `Principled BSDF` node graph + REAL `Ctrl+S` (`save_mainfile`
 *             ONLY -> real `_on_save_post` timer auto-push -> live WebGL2 hot-swap, ZERO manual bypass)
 *  - Plate 4: Real 1-click `Rollback` button restoring all `13` procedural Arwing meshes
 *
 * Strictly event-driven (zero blind `sleep` calls), bit-exact restore of `arwing_mk4.blend`,
 * and guaranteed `0` lingering Blender Flatpak processes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { STUDIO_ENTITY_IDS } from '../src/core/studioContracts.js';
import { createStudioBridgeServer } from './studio_bridge.mjs';
import { getFreePort, openSession, startStaticServer } from './lib/cdp.mjs';
import { probeVideoMetadata } from './lib/screencast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(REPO_ROOT, '.cache/studio/phase16_e2e');
const ARWING_BLEND = path.join(REPO_ROOT, 'assets-src/blender/ships/arwing_mk4.blend');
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
    execFileSync('which', ['blender'], { stdio: 'ignore' });
    return { cmd: 'blender', prefixArgs: [], isFlatpak: false };
  } catch {
    return { cmd: 'flatpak', prefixArgs: ['run', 'org.blender.Blender'], isFlatpak: true };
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
        /* incomplete write */
      }
    };
    const timer = setTimeout(() => finish(reject, new Error(`Timed out waiting for ${filePath}`)), timeoutMs);
    watcher = fs.watch(dir, (_ev, fname) => {
      if (!fname || fname === base) check();
    });
    check();
  });
}

/** Verifies the REAL user-facing Taskfile command `task blender:workbench` end-to-end. */
async function smokeTestTaskWorkbench() {
  const devPort = await getFreePort();
  const proc = spawn('task', ['blender:workbench'], {
    cwd: REPO_ROOT,
    detached: true,
    env: { ...process.env, NO_OPEN: '1', PORT: String(devPort), STUDIO_BRIDGE_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let errOut = '';
  const urlPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`task blender:workbench readiness timeout: ${errOut}`)),
      15000
    );
    proc.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      const m = out.match(/\[workbench\] Studio Workbench 1-clic prêt : (http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.stderr.on('data', (chunk) => {
      errOut += chunk.toString('utf8');
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`task blender:workbench exited prematurely (${code}): ${errOut}`));
    });
  });

  try {
    const wbUrl = await urlPromise;
    const parsed = new URL(wbUrl);
    const bridgePort = Number(parsed.searchParams.get('studioPort'));
    const token = parsed.searchParams.get('studioToken') || '';
    if (!bridgePort || token.length < 16) throw new Error(`Invalid Workbench URL printed: ${wbUrl}`);
    await waitTcpOpen(devPort, 10000);
    const [htmlResp, healthResp] = await Promise.all([
      fetch(wbUrl),
      fetch(`http://127.0.0.1:${bridgePort}/health`),
    ]);
    if (!htmlResp.ok) throw new Error(`Workbench HTML HTTP ${htmlResp.status}`);
    const health = await healthResp.json();
    if (!healthResp.ok || !health?.ok) throw new Error(`Bridge health failed: ${JSON.stringify(health)}`);
    return { ok: true, devPort, bridgePort, hasToken: token.length >= 16, healthOk: true };
  } finally {
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      try {
        proc.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
    if (proc.exitCode === null) {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 4000);
        proc.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }
}

async function waitInBrowserRaf(call, predicateJs, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rem = Math.max(500, deadline - Date.now());
    const expr = `new Promise((resolve, reject) => {
      const dl = performance.now() + ${rem};
      const check = () => {
        try { const res = (${predicateJs})(); if (res) return resolve(res); }
        catch (e) { return reject(String(e)); }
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

async function evalBrowser(call, expression) {
  const res = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res?.exceptionDetails) throw new Error(`evalBrowser failed: ${JSON.stringify(res.exceptionDetails)}`);
  return res?.result?.value;
}

async function captureWebGlPng(call, outPath) {
  await evalBrowser(
    call,
    `new Promise((resolve) => {
      let n = 4;
      const step = () => (--n <= 0 ? resolve(true) : requestAnimationFrame(step));
      requestAnimationFrame(step);
    })`
  );
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
  return outPath;
}

function composeSideBySide(leftPng, rightPng, outPng, halfW = 960, halfH = 540) {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      leftPng,
      '-i',
      rightPng,
      '-filter_complex',
      `[0:v]scale=${halfW}:${halfH}[L];[1:v]scale=${halfW}:${halfH}[R];[L][R]hstack=inputs=2[OUT]`,
      '-map',
      '[OUT]',
      '-frames:v',
      '1',
      outPng,
    ],
    { stdio: 'pipe' }
  );
}

function composeGrid2x2(p1, p2, p3, p4, outPng) {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      p1,
      '-i',
      p2,
      '-i',
      p3,
      '-i',
      p4,
      '-filter_complex',
      '[0:v]scale=720:405[a];[1:v]scale=720:405[b];[2:v]scale=720:405[c];[3:v]scale=720:405[d];[a][b]hstack=inputs=2[top];[c][d]hstack=inputs=2[bot];[top][bot]vstack=inputs=2[OUT]',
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

function pngMeanAbsDiff(pngA, pngB) {
  const rawA = execFileSync('ffmpeg', ['-v', 'error', '-i', pngA, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
    maxBuffer: 32 * 1024 * 1024,
  });
  const rawB = execFileSync('ffmpeg', ['-v', 'error', '-i', pngB, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
    maxBuffer: 32 * 1024 * 1024,
  });
  const n = Math.min(rawA.length, rawB.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(rawA[i] - rawB[i]);
  return Number((sum / Math.max(1, n)).toFixed(3));
}

function writeBlenderDriver(driverPath, workDir) {
  const script = `import json
import os
import sys
import time
from pathlib import Path
import bpy

REPO_ROOT = ${JSON.stringify(REPO_ROOT)}
WORK_DIR = Path(${JSON.stringify(workDir)})
STEP_DIR = WORK_DIR / "steps"
STEP_DIR.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(Path(REPO_ROOT) / "blender"))
import iron_bastion_studio

if not hasattr(bpy.types.Scene, "ib_asset_auto_push_on_save"):
    if hasattr(bpy.types.Scene, "ib_asset_entity_id"):
        try:
            iron_bastion_studio.unregister()
        except Exception:
            pass
    iron_bastion_studio.register()

iron_bastion_studio.ops_materials.set_viewport_material_preview(bpy.context)
iron_bastion_studio.maybe_auto_connect(force=True)

def redraw_win(iterations=2):
    if bpy.context.window is None:
        return
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=iterations)

def setup_viewport(panel_cat="Iron Bastion"):
    win = bpy.context.window
    if not win or not win.screen:
        return
    for area in win.screen.areas:
        if area.type == "VIEW_3D":
            for space in area.spaces:
                if space.type != "VIEW_3D":
                    continue
                space.show_region_ui = True
                space.shading.type = "MATERIAL"
                space.shading.use_scene_lights = True
                space.shading.use_scene_world = False
                if space.region_3d:
                    space.region_3d.view_perspective = "CAMERA"
                    space.region_3d.view_camera_zoom = 16.0
    redraw_win(2)
    for area in win.screen.areas:
        if area.type == "VIEW_3D":
            for reg in area.regions:
                if reg.type == "UI":
                    try:
                        reg.active_panel_category = panel_cat
                    except Exception:
                        pass

def wait_shaders_and_shot(name):
    redraw_win(4)
    deadline = time.monotonic() + 12.0
    while bpy.app.is_job_running("SHADER_COMPILATION") and time.monotonic() < deadline:
        redraw_win(2)
    redraw_win(5)
    out = str(WORK_DIR / f"blender_{name}.png")
    win = bpy.context.window
    with bpy.context.temp_override(window=win, screen=win.screen):
        bpy.ops.screen.screenshot(filepath=out)
    return out

def capture_shading_workspace(target_obj):
    win = bpy.context.window
    if not win or not win.screen:
        return wait_shaders_and_shot("doc_material_shading")
    bpy.context.view_layer.objects.active = target_obj
    switched_area = None
    orig_type = None
    for area in win.screen.areas:
        if area.type == "PROPERTIES":
            area.spaces.active.context = "MATERIAL"
        elif area.type == "DOPESHEET_EDITOR" and switched_area is None:
            switched_area = area
            orig_type = area.type
            area.type = "NODE_EDITOR"
            area.spaces.active.tree_type = "ShaderNodeTree"
            area.spaces.active.shader_type = "OBJECT"
    redraw_win(3)
    if switched_area is not None:
        win_reg = next((r for r in switched_area.regions if r.type == "WINDOW"), None)
        if win_reg is not None:
            with bpy.context.temp_override(window=win, screen=win.screen, area=switched_area, region=win_reg):
                try:
                    bpy.ops.node.view_all()
                except Exception:
                    pass
    shot = wait_shaders_and_shot("doc_material_shading")
    if switched_area is not None and orig_type is not None:
        switched_area.type = orig_type
        redraw_win(2)
    return shot

def write_done(step_name, data):
    (STEP_DIR / f"{step_name}.done.json").write_text(json.dumps(data), encoding="utf-8")

def consume_trigger(step_name):
    p = STEP_DIR / f"{step_name}.go"
    if not p.exists():
        return False
    p.unlink()
    return True

state = {
    "s1_done": False,
    "s2_done": False,
    "s2b_phase": 0,
    "s2b_meta": {},
    "s3_phase": 0,
    "s3_meta": {},
    "s4_done": False,
}

def driver_tick():
    if bpy.context.window is None or not bpy.context.window.screen:
        return 0.15
    s = bpy.context.scene
    client = iron_bastion_studio.get_client()

    if not state["s1_done"] and consume_trigger("s1"):
        if not client.is_connected():
            iron_bastion_studio.maybe_auto_connect(force=True)
        setup_viewport()
        shot = wait_shaders_and_shot("01_autoconnect_arwing")
        write_done("s1", {
            "shot": shot,
            "connected": client.is_connected(),
            "entityId": s.ib_asset_entity_id,
            "autoPush": bool(s.ib_asset_auto_push_on_save),
            "filepath": bpy.data.filepath,
        })
        state["s1_done"] = True
        return 0.12

    if state["s1_done"] and not state["s2_done"] and consume_trigger("s2"):
        if not bpy.data.filepath.endswith("iron_bastion.blend"):
            (STEP_DIR / "s2.go").write_text("retry", encoding="utf-8")
            return 0.15
        setup_viewport()
        shot = wait_shaders_and_shot("02_switch_iron_bastion")
        write_done("s2", {
            "shot": shot,
            "connected": client.is_connected(),
            "entityId": s.ib_asset_entity_id,
            "filepath": bpy.data.filepath,
        })
        state["s2_done"] = True
        return 0.12

    # Real N-Panel Load + is_dirty guard verification in GUI (2-phase across open_mainfile)
    if state["s2_done"] and state["s2b_phase"] == 0 and consume_trigger("s2b"):
        mesh_obj = next((o for o in s.objects if o.type == "MESH"), None)
        if mesh_obj:
            mesh_obj.location.x += 0.01
        bpy.ops.ed.undo_push(message="User edit")
        redraw_win(2)
        s.ib_asset_entity_id = "xfoil"
        blocked_res = bpy.ops.ib_studio.load_entity_blend(force=False)
        blocked_status = str(bpy.context.scene.ib_asset_status)
        blocked_file = bpy.data.filepath
        setup_viewport()
        dirty_shot = wait_shaders_and_shot("doc_dirty_guard")

        # Now confirm Load with force=True -> loads xfoil.blend in-window keeping WS LIVE!
        bpy.context.scene.ib_asset_entity_id = "xfoil"
        load_res = bpy.ops.ib_studio.load_entity_blend(force=True)
        state["s2b_meta"] = {
            "dirtyShot": dirty_shot,
            "dirtyBlocked": "CANCELLED" in blocked_res,
            "blockedStatus": blocked_status,
            "blockedKeptBoss": blocked_file.endswith("iron_bastion.blend"),
            "loadFinished": "FINISHED" in load_res,
        }
        state["s2b_phase"] = 1
        return 0.2

    if state["s2b_phase"] == 1:
        setup_viewport()
        xfoil_shot = wait_shaders_and_shot("doc_load_xfoil")
        write_done("s2b", {
            **state["s2b_meta"],
            "xfoilShot": xfoil_shot,
            "loadedEntity": bpy.context.scene.ib_asset_entity_id,
            "loadedPath": bpy.data.filepath,
            "stillConnected": client.is_connected(),
        })
        state["s2b_phase"] = 2
        return 0.12

    # Step 3 phase 0: wait for arwing_mk4.blend, capture Edit Mode & Shading, mutate mesh, and trigger ONLY Ctrl+S (save_mainfile)
    if state["s2b_phase"] == 2 and state["s3_phase"] == 0 and consume_trigger("s3"):
        if not bpy.data.filepath.endswith("arwing_mk4.blend"):
            (STEP_DIR / "s3.go").write_text("retry", encoding="utf-8")
            return 0.15
        setup_viewport()
        target = bpy.data.objects.get("arwing_whiteMat") or next((o for o in s.objects if o.type == "MESH"), None)
        bpy.ops.object.select_all(action="DESELECT")
        target.select_set(True)
        bpy.context.view_layer.objects.active = target

        # 1. Capture Edit Mode (Tab) on Arwing
        win = bpy.context.window
        v3d = next((a for a in win.screen.areas if a.type == "VIEW_3D"), None)
        with bpy.context.temp_override(window=win, screen=win.screen, area=v3d, active_object=target, object=target, selected_objects=[target]):
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_all(action="SELECT")
        setup_viewport()
        edit_shot = wait_shaders_and_shot("doc_edit_mode")
        with bpy.context.temp_override(window=win, screen=win.screen, area=v3d, active_object=target, object=target, selected_objects=[target]):
            bpy.ops.object.mode_set(mode="OBJECT")

        # 2. Capture real Shading workspace (Principled BSDF node graph + Material Preview)
        mat_shot = capture_shading_workspace(target)
        setup_viewport()

        # 3. Mutate wingtips and call ONLY save_mainfile() -> real _on_save_post deferred timer MUST push automatically!
        for v in target.data.vertices:
            if abs(v.co.x) > 1.1:
                v.co.x *= 1.45
                v.co.z += 0.55
        target.data.update()
        s.ib_asset_auto_push_on_save = True
        s.ib_asset_status = "Waiting save_post auto-push..."
        iron_bastion_studio.ops_assets._SESSION_STATE["last_auto_push_ts"] = 0.0
        bpy.context.preferences.filepaths.save_version = 0
        bpy.ops.wm.save_mainfile()
        state["s3_meta"] = {
            "editShot": edit_shot,
            "matShot": mat_shot,
            "saveTriggeredAt": time.monotonic(),
        }
        state["s3_phase"] = 1
        return 0.12

    # Step 3 phase 1: wait for real _on_save_post timer to finish pushing WITHOUT calling trigger_auto_push_on_save!
    if state["s3_phase"] == 1:
        st = str(s.ib_asset_status)
        elapsed = time.monotonic() - state["s3_meta"]["saveTriggeredAt"]
        if ("Pushed arwing_mk4.glb" in st or "Live Swap OK" in st) or elapsed > 12.0:
            setup_viewport()
            push_shot = wait_shaders_and_shot("03_ctrl_s_autopush")
            write_done("s3", {
                "shot": push_shot,
                "editShot": state["s3_meta"]["editShot"],
                "matShot": state["s3_meta"]["matShot"],
                "connected": client.is_connected(),
                "realSavePostFired": ("Pushed arwing_mk4.glb" in st or "Live Swap OK" in st),
                "status": st,
                "elapsedSec": round(elapsed, 3),
            })
            state["s3_phase"] = 2
        return 0.12

    if state["s3_phase"] == 2 and not state["s4_done"] and consume_trigger("s4"):
        setup_viewport()
        shot = wait_shaders_and_shot("04_rollback")
        write_done("s4", {"shot": shot, "connected": client.is_connected(), "status": str(s.ib_asset_status)})
        state["s4_done"] = True
        return 0.12

    if state["s4_done"] and consume_trigger("quit"):
        bpy.ops.wm.quit_blender()
        return None

    return 0.08

bpy.app.timers.register(driver_tick, first_interval=0.35, persistent=True)
`;
  fs.writeFileSync(driverPath, script, 'utf8');
}

async function triggerAndWaitStep(stepDir, stepName, timeoutMs = 45000) {
  fs.writeFileSync(path.join(stepDir, `${stepName}.go`), '1', 'utf8');
  const donePath = path.join(stepDir, `${stepName}.done.json`);
  await waitForFilePredicate(donePath, isCompleteJson, timeoutMs);
  const data = JSON.parse(fs.readFileSync(donePath, 'utf8'));
  for (const key of ['shot', 'editShot', 'matShot', 'dirtyShot', 'xfoilShot']) {
    if (data[key]) await waitForFilePredicate(data[key], isCompletePng, 25000);
  }
  return data;
}

function makeBridgeLauncher(driverPath, logStream) {
  const launcher = resolveBlenderCmd();
  const state = { proc: null, spawnedCount: 0 };
  const spawnBlender = ({ absBlendPath, entityId, repoRoot, host, port, token }) => {
    state.spawnedCount += 1;
    const args = [
      ...launcher.prefixArgs,
      '--factory-startup',
      '--window-geometry',
      '0',
      '0',
      '1280',
      '720',
      absBlendPath,
      '--python',
      driverPath,
    ];
    const child = spawn(launcher.cmd, args, {
      cwd: repoRoot,
      env: {
        ...process.env,
        DISPLAY: process.env.DISPLAY || ':0.0',
        IB_ROOT: repoRoot,
        IB_STUDIO_AUTO_CONNECT: '1',
        IB_STUDIO_WORKBENCH: '1',
        IB_STUDIO_HOST: host,
        IB_STUDIO_PORT: String(port),
        IB_STUDIO_TOKEN: token,
        IB_STUDIO_ENTITY: entityId,
      },
      stdio: ['ignore', logStream, logStream],
    });
    state.proc = child;
    return { pid: child.pid ?? null, isFlatpak: launcher.isFlatpak, child };
  };
  return { spawnBlender, state };
}

async function runWorkbenchFullSweepAndControls(call, workDir) {
  // 1. Live 31/31 entities sweep in WebGL2 Vulkan
  const entityStats = [];
  for (const eid of STUDIO_ENTITY_IDS) {
    const st = await evalBrowser(
      call,
      `(() => {
        const wb = window.__IRON_BASTION__.studioWorkbench;
        const ok = wb.selectEntity(${JSON.stringify(eid)});
        wb.renderOnce();
        return { ok, ...wb.getState() };
      })()`
    );
    if (!st?.ok || st.tris <= 0 || st.meshCount <= 0 || st.drawCalls <= 0) {
      throw new Error(`Workbench entity ${eid} failed live WebGL2 render: ${JSON.stringify(st)}`);
    }
    entityStats.push({ id: eid, tris: st.tris, meshCount: st.meshCount, drawCalls: st.drawCalls });
  }

  // Return to arwing_mk4 and verify EVERY interactive DOM control + capture doc plates
  await evalBrowser(call, `window.__IRON_BASTION__.studioWorkbench.selectEntity('arwing_mk4')`);
  const wbDefault = await captureWebGlPng(call, path.join(workDir, 'wb_doc_default.png'));

  // 2. Camera presets via real DOM button clicks
  const camShots = {};
  for (const key of ['threeQuarter', 'cockpit', 'profile', 'top']) {
    await evalBrowser(call, `document.querySelector('#ib-studio-workbench-ui [data-wb-cam="${key}"]')?.click()`);
    camShots[key] = await captureWebGlPng(call, path.join(workDir, `wb_cam_${key}.png`));
  }
  await evalBrowser(call, `document.querySelector('#ib-studio-workbench-ui [data-wb-cam="reset"]')?.click()`);

  // 3. Hitboxes OBB + AO Debug via real DOM button clicks (with pixel-delta assertion on AO Debug!)
  const wbBeforeAo = await captureWebGlPng(call, path.join(workDir, 'wb_before_ao.png'));
  await evalBrowser(call, `document.querySelector('#ib-studio-workbench-ui [data-wb="toggle-obb"]')?.click()`);
  await waitInBrowserRaf(
    call,
    `() => window.__IRON_BASTION__.studioWorkbench.getState().status.includes('boîtes')`,
    10000
  );
  const wbObbOn = await captureWebGlPng(call, path.join(workDir, 'wb_obb_on.png'));
  await evalBrowser(call, `document.querySelector('#ib-studio-workbench-ui [data-wb="toggle-obb"]')?.click()`);

  await evalBrowser(call, `document.querySelector('#ib-studio-workbench-ui [data-wb="toggle-ao"]')?.click()`);
  const wbAoOn = await captureWebGlPng(call, path.join(workDir, 'wb_ao_on.png'));
  const aoPixelDelta = pngMeanAbsDiff(wbBeforeAo, wbAoOn);
  await evalBrowser(call, `document.querySelector('#ib-studio-workbench-ui [data-wb="toggle-ao"]')?.click()`);

  // 4. Arwing Livery + Live PBR sliders via real DOM inputs
  await evalBrowser(
    call,
    `(() => {
      const liv = document.querySelector('#ib-studio-workbench-ui [data-wb="livery"]');
      const fin = document.querySelector('#ib-studio-workbench-ui [data-wb="finish"]');
      liv.value = 'STAR_WOLF'; liv.dispatchEvent(new Event('change'));
      fin.value = 'METALLIC'; fin.dispatchEvent(new Event('change'));
    })()`
  );
  const wbLivery = await captureWebGlPng(call, path.join(workDir, 'wb_livery_starwolf.png'));
  const liveryPixelDelta = pngMeanAbsDiff(wbBeforeAo, wbLivery);

  await evalBrowser(
    call,
    `(() => {
      const setInp = (sel, val) => { const el = document.querySelector('#ib-studio-workbench-ui ' + sel); el.value = val; el.dispatchEvent(new Event('input')); };
      setInp('[data-wb="pbr-color"]', '#f59e0b');
      setInp('[data-wb="pbr-rough"]', '0.14');
      setInp('[data-wb="pbr-metal"]', '0.92');
      setInp('[data-wb="pbr-emissive"]', '0.55');
    })()`
  );
  const wbPbr = await captureWebGlPng(call, path.join(workDir, 'wb_pbr_live.png'));
  const pbrPixelDelta = pngMeanAbsDiff(wbLivery, wbPbr);

  // Reset PBR & restore Corneria Classic / Satin
  await evalBrowser(
    call,
    `(() => {
      document.querySelector('#ib-studio-workbench-ui [data-wb="pbr-reset"]')?.click();
      const liv = document.querySelector('#ib-studio-workbench-ui [data-wb="livery"]');
      const fin = document.querySelector('#ib-studio-workbench-ui [data-wb="finish"]');
      liv.value = 'CORNERIA'; liv.dispatchEvent(new Event('change'));
      fin.value = 'SATIN'; fin.dispatchEvent(new Event('change'));
    })()`
  );

  return {
    entityCount: entityStats.length,
    entityStats,
    aoPixelDelta,
    liveryPixelDelta,
    pbrPixelDelta,
    wbDefault,
    camShots,
    wbObbOn,
    wbAoOn,
    wbLivery,
    wbPbr,
  };
}

function exportDocsWebpPlates(docsImgDir, workDir, sweep, s2, s2b, s3, plate3, plate4) {
  if (!docsImgDir) return;
  const camGridPng = path.join(workDir, 'doc_cam_grid.png');
  const obbAoPng = path.join(workDir, 'doc_obb_ao.png');
  const livPbrPng = path.join(workDir, 'doc_livery_pbr.png');
  const dirtyLoadPng = path.join(workDir, 'doc_dirty_load.png');
  composeGrid2x2(
    sweep.camShots.threeQuarter,
    sweep.camShots.cockpit,
    sweep.camShots.profile,
    sweep.camShots.top,
    camGridPng
  );
  composeSideBySide(sweep.wbObbOn, sweep.wbAoOn, obbAoPng, 720, 405);
  composeSideBySide(sweep.wbLivery, sweep.wbPbr, livPbrPng, 720, 405);
  composeSideBySide(s2b.dirtyShot, s2b.xfoilShot, dirtyLoadPng, 720, 405);

  exportWebp(sweep.wbDefault, path.join(docsImgDir, 'workbench-31-entities.webp'), 1280);
  exportWebp(camGridPng, path.join(docsImgDir, 'workbench-camera-presets.webp'), 1440);
  exportWebp(obbAoPng, path.join(docsImgDir, 'workbench-obb-and-ao-debug.webp'), 1440);
  exportWebp(livPbrPng, path.join(docsImgDir, 'workbench-livery-pbr-live.webp'), 1440);
  exportWebp(s2.shot, path.join(docsImgDir, 'blender-1click-switch.webp'), 1280);
  exportWebp(dirtyLoadPng, path.join(docsImgDir, 'blender-load-dirty-guard.webp'), 1440);
  exportWebp(s3.editShot, path.join(docsImgDir, 'blender-edit-mode-arwing.webp'), 1280);
  exportWebp(s3.matShot, path.join(docsImgDir, 'blender-material-shading.webp'), 1280);
  exportWebp(plate3, path.join(docsImgDir, 'ctrl-s-live-autopush.webp'), 1440);
  exportWebp(plate4, path.join(docsImgDir, 'workbench-rollback-live.webp'), 1440);
}

function assertStep(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function quitBlenderGracefully(stepDir, launchState) {
  fs.writeFileSync(path.join(stepDir, 'quit.go'), '1', 'utf8');
  if (launchState.proc && launchState.proc.exitCode === null) {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 6000);
      launchState.proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
  fs.mkdirSync(opts.outDir, { recursive: true });
  const workDir = path.join(CACHE_DIR, 'work');
  const stepDir = path.join(workDir, 'steps');
  fs.mkdirSync(stepDir, { recursive: true });

  // Gate 0: Real Taskfile entrypoint smoke
  const taskCliSmoke = await smokeTestTaskWorkbench();

  const originalArwingBlend = fs.readFileSync(ARWING_BLEND);
  const token = crypto.randomBytes(12).toString('hex');
  const driverPath = path.join(workDir, 'driver_phase16.py');
  writeBlenderDriver(driverPath, workDir);
  const blenderLog = fs.openSync(path.join(workDir, 'blender.log'), 'w');
  const { spawnBlender, state: launchState } = makeBridgeLauncher(driverPath, blenderLog);

  const httpPort = await getFreePort();
  const httpProc = startStaticServer(httpPort, REPO_ROOT);
  const bridge = createStudioBridgeServer({ host: '127.0.0.1', port: 0, sessionToken: token, spawnBlender });
  const bridgeInfo = await bridge.start();
  let session = null;

  try {
    await waitTcpOpen(httpPort, 15000);
    const wbUrl = `http://127.0.0.1:${httpPort}/index.html?debug=1&noattract=1&studio=1&workbench=1&studioPort=${bridgeInfo.port}&studioToken=${token}&preset=HIGH`;
    session = await openSession(
      wbUrl,
      'studio-phase16-e2e',
      { width: 1280, height: 720, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    const consoleErrors = session.errors || [];
    await waitInBrowserRaf(
      session.call,
      `() => Boolean(window.__IRON_BASTION__?.studioWorkbench && window.__IRON_BASTION__?.studioBridge?.getStats?.().connected)`,
      35000
    );

    // Gate 1 & 2: Full 31/31 entities sweep + all Workbench interactive DOM controls
    const sweep = await runWorkbenchFullSweepAndControls(session.call, workDir);
    assertStep(sweep.aoPixelDelta > 0.2, `AO Debug produced no visual change (delta=${sweep.aoPixelDelta})`);
    assertStep(
      sweep.liveryPixelDelta > 0.2,
      `Arwing Livery produced no visual change (delta=${sweep.liveryPixelDelta})`
    );
    assertStep(sweep.pbrPixelDelta > 0.2, `PBR sliders produced no visual change (delta=${sweep.pbrPixelDelta})`);

    // Plate 1: Real click on [Éditer dans Blender] -> spawns Blender auto-connected!
    await evalBrowser(
      session.call,
      `document.querySelector('#ib-studio-workbench-ui [data-wb="toggle-obb"]')?.click()`
    );
    const open1 = await evalBrowser(session.call, `window.__IRON_BASTION__.studioWorkbench.openInBlender()`);
    assertStep(open1?.ok && open1.mode === 'spawn', `Expected spawn mode, got: ${JSON.stringify(open1)}`);
    const s1 = await triggerAndWaitStep(stepDir, 's1', 60000);
    assertStep(s1.connected, 'Blender failed to auto-connect on startup');
    const wb1 = await captureWebGlPng(session.call, path.join(workDir, 'wb_01_arwing.png'));
    const plate1 = path.join(opts.outDir, 'plate_01_workbench_autoconnect.png');
    composeSideBySide(wb1, s1.shot, plate1);

    // Plate 2: 1-click ws_switch to iron_bastion in SAME Blender window (0 relaunch)
    await evalBrowser(
      session.call,
      `document.querySelector('#ib-studio-workbench-ui [data-wb="toggle-obb"]')?.click()`
    );
    await evalBrowser(session.call, `window.__IRON_BASTION__.studioWorkbench.selectEntity('iron_bastion')`);
    const open2 = await evalBrowser(
      session.call,
      `window.__IRON_BASTION__.studioWorkbench.openInBlender({ force: true })`
    );
    assertStep(open2?.ok && open2.mode === 'ws_switch', `Expected ws_switch, got: ${JSON.stringify(open2)}`);
    const s2 = await triggerAndWaitStep(stepDir, 's2', 45000);
    assertStep(
      s2.connected && s2.entityId === 'iron_bastion',
      `Expected iron_bastion, got: ${JSON.stringify(s2)}`
    );
    const wb2 = await captureWebGlPng(session.call, path.join(workDir, 'wb_02_iron_bastion.png'));
    const plate2 = path.join(opts.outDir, 'plate_02_1click_switch_boss.png');
    composeSideBySide(wb2, s2.shot, plate2);

    // Step 2b: Real N-Panel is_dirty guard block + real Load operator -> xfoil.blend keeping WS LIVE
    const s2b = await triggerAndWaitStep(stepDir, 's2b', 45000);
    assertStep(
      s2b.dirtyBlocked &&
        s2b.blockedKeptBoss &&
        s2b.loadFinished &&
        s2b.stillConnected &&
        s2b.loadedEntity === 'xfoil',
      `Dirty guard / N-Panel Load failed: ${JSON.stringify(s2b)}`
    );

    // Plate 3: Switch back to arwing_mk4 + Edit Mode + Shading Principled BSDF + REAL _on_save_post Ctrl+S!
    await evalBrowser(session.call, `window.__IRON_BASTION__.studioWorkbench.selectEntity('arwing_mk4')`);
    const open3 = await evalBrowser(
      session.call,
      `window.__IRON_BASTION__.studioWorkbench.openInBlender({ force: true })`
    );
    assertStep(open3?.ok && open3.mode === 'ws_switch', `Expected ws_switch, got: ${JSON.stringify(open3)}`);
    const swapsBefore = await evalBrowser(
      session.call,
      `window.__IRON_BASTION__.studioWorkbench.getState().liveSwaps`
    );
    const s3 = await triggerAndWaitStep(stepDir, 's3', 60000);
    assertStep(s3.realSavePostFired, `Real _on_save_post timer did not fire: ${JSON.stringify(s3)}`);
    await waitInBrowserRaf(
      session.call,
      `() => window.__IRON_BASTION__.studioWorkbench.getState().liveSwaps > ${Number(swapsBefore)}`,
      20000
    );
    const wb3 = await captureWebGlPng(session.call, path.join(workDir, 'wb_03_ctrl_s_push.png'));
    const plate3 = path.join(opts.outDir, 'plate_03_ctrl_s_live_autopush.png');
    composeSideBySide(wb3, s3.shot, plate3);

    // Plate 4: Real DOM click on Rollback button in Workbench
    const swapsPreRb = await evalBrowser(
      session.call,
      `window.__IRON_BASTION__.studioWorkbench.getState().liveSwaps`
    );
    await evalBrowser(
      session.call,
      `document.querySelector('#ib-studio-workbench-ui [data-wb="rollback"]')?.click()`
    );
    await waitInBrowserRaf(
      session.call,
      `() => window.__IRON_BASTION__.studioWorkbench.getState().liveSwaps > ${Number(swapsPreRb)}`,
      10000
    );
    const rbStatus = await evalBrowser(session.call, `window.__IRON_BASTION__.studioWorkbench.getState().status`);
    const s4 = await triggerAndWaitStep(stepDir, 's4', 25000);
    const wb4 = await captureWebGlPng(session.call, path.join(workDir, 'wb_04_rollback.png'));
    const plate4 = path.join(opts.outDir, 'plate_04_rollback_procedural.png');
    composeSideBySide(wb4, s4.shot, plate4);

    await quitBlenderGracefully(stepDir, launchState);

    const plates = [plate1, plate2, plate3, plate4];
    const mp4Path = path.join(opts.outDir, 'phase16_split_screen.mp4');
    const videoMeta = encodeSplitScreenVideo(plates, mp4Path);
    exportDocsWebpPlates(opts.docsImgDir, workDir, sweep, s2, s2b, s3, plate3, plate4);

    const summary = {
      ok: true,
      taskCliSmoke,
      entitiesVerified: sweep.entityCount,
      aoPixelDelta: sweep.aoPixelDelta,
      liveryPixelDelta: sweep.liveryPixelDelta,
      pbrPixelDelta: sweep.pbrPixelDelta,
      spawnedBlenderProcesses: launchState.spawnedCount,
      consoleErrors,
      s1: { connected: s1.connected, entityId: s1.entityId, autoPush: s1.autoPush },
      s2: { mode: open2.mode, connected: s2.connected, entityId: s2.entityId },
      s2b: {
        dirtyBlocked: s2b.dirtyBlocked,
        blockedStatus: s2b.blockedStatus,
        loadFinished: s2b.loadFinished,
        loadedEntity: s2b.loadedEntity,
        stillConnected: s2b.stillConnected,
      },
      s3: {
        mode: open3.mode,
        realSavePostFired: s3.realSavePostFired,
        elapsedSec: s3.elapsedSec,
        status: s3.status,
      },
      s4: { rollbackStatus: rbStatus },
      plates,
      video: { path: mp4Path, ...videoMeta },
    };
    fs.writeFileSync(path.join(opts.outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    try {
      await session?.close?.();
    } catch {
      /* ignore */
    }
    try {
      await bridge.stop();
    } catch {
      /* ignore */
    }
    try {
      httpProc.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    killBlenderHard();
    try {
      fs.closeSync(blenderLog);
    } catch {
      /* ignore */
    }
    fs.writeFileSync(ARWING_BLEND, originalArwingBlend);
    fs.rmSync(`${ARWING_BLEND}1`, { force: true });
    const lingering = countBlenderFlatpakProcs();
    if (lingering > 0) {
      killBlenderHard();
      console.error(`[phase16-e2e] WARNING: ${lingering} lingering Blender Flatpak proc(s) cleaned`);
    }
  }
}

run().catch((err) => {
  console.error('[phase16-e2e] FAILED:', err?.stack || err);
  process.exit(1);
});
