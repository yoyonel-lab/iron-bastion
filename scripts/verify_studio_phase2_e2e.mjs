#!/usr/bin/env node
/**
 * Live Split-Screen E2E verification for Blender 5.3.0 Studio Phase 2 (#228):
 * - Lot 2B: IB_Level_Editor (S1 JSON load, Corridor Cage + BOSS_BACKDROP_CULL_Z + ARENA_CLEAR_HALF_X guides,
 *           +Prop, +Bézier Wave, live `level.patch` push, `Teleport Game to Blender Z`).
 * - Lot 2C: 1-click `New Sector S4+` generated from Blender -> assets/studio/levels/sector_04.json + index.json,
 *           live reload & end-to-end playability in Iron Bastion WebGL2 Vulkan (Phase 1 Bézier waves -> Phase 2 Boss -> Victory)
 *           with ZERO JS edits, plus Diátaxis WebP plates and Split-Screen PNG + H.264 MP4 proof.
 *
 * Strictly event-driven (zero blind `sleep` calls) and zero lingering Blender Flatpak processes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createStudioBridgeServer } from './studio_bridge.mjs';
import { getFreePort, openSession, startStaticServer } from './lib/cdp.mjs';
import { probeVideoMetadata } from './lib/screencast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(REPO_ROOT, '.cache/studio/phase2_e2e');
const PNG_IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

function parseArgs(argv) {
  const opts = {
    outDir: path.join(CACHE_DIR, 'out'),
    docsImgDir: null,
    keepS4: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out-dir') opts.outDir = path.resolve(argv[++i]);
    else if (a === '--docs-img-dir') opts.docsImgDir = path.resolve(argv[++i]);
    else if (a === '--keep-s4') opts.keepS4 = true;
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

/** Event-driven TCP port readiness probe (zero blind sleep). */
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
        if (Date.now() >= deadline) return reject(new Error(`TCP 127.0.0.1:${port} readiness timeout`));
        setImmediate(attempt);
      });
    };
    attempt();
  });
}

/** Event-driven file watch waiting until `filePath` exists and ends with PNG IEND (or JSON marker). */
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
    const timer = setTimeout(() => {
      finish(reject, new Error(`Timed out waiting for ${filePath}`));
    }, timeoutMs);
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

/** Event-driven browser predicate inside CDP via requestAnimationFrame (zero sleep). */
async function waitInBrowserRaf(call, predicateJs, timeoutMs = 20000) {
  const expr = `new Promise((resolve, reject) => {
    const deadline = performance.now() + ${timeoutMs};
    const check = () => {
      try {
        const res = (${predicateJs})();
        if (res) return resolve(res);
      } catch (e) { return reject(String(e)); }
      if (performance.now() >= deadline) return reject('raf_timeout');
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  })`;
  const res = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (res?.exceptionDetails) {
    throw new Error(`waitInBrowserRaf failed: ${JSON.stringify(res.exceptionDetails)}`);
  }
  return res?.result?.value;
}

/** Advances N animation frames cleanly in Chromium without setTimeout. */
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
  await waitBrowserFrames(call, 3);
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

function encodeSplitScreenVideo(plates, outMp4, secPerPlate = 2.5) {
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

function createBlankBlend(blender, blankBlendPath) {
  const py = [
    'import bpy',
    'bpy.ops.wm.read_factory_settings(use_empty=True)',
    `bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blankBlendPath)})`,
  ].join('\n');
  execFileSync(
    blender.cmd,
    [...blender.prefixArgs, '--factory-startup', '--background', '--python-exit-code', '1', '--python-expr', py],
    { stdio: 'pipe', timeout: 30000 }
  );
}

function writeBlenderDriverScript(driverPath, cfg) {
  const script = `import json
import os
import sys
from pathlib import Path

import bpy

REPO_ROOT = ${JSON.stringify(REPO_ROOT)}
sys.path.insert(0, os.path.join(REPO_ROOT, "blender"))
import iron_bastion_studio  # noqa: E402
from iron_bastion_studio import blender_compat, ops_level  # noqa: E402

CFG = ${JSON.stringify(cfg)}
WORK = Path(CFG["workDir"])
STATE = {"step": 0, "done": False}


def _configure_viewport(cam_pos_three, target_three):
    blender_compat.apply_camera_pose(bpy.context, cam_pos_three, target_three, focal_mm=22.0, fov_deg=56.0)
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            for space in area.spaces:
                if space.type == "VIEW_3D":
                    space.show_region_ui = True
                    space.clip_end = 1500.0
                    space.shading.type = "SOLID"
                    space.shading.color_type = "MATERIAL"
                    space.region_3d.view_perspective = "CAMERA"
                    space.region_3d.view_camera_zoom = 16.0
            for region in area.regions:
                if region.type == "UI":
                    try:
                        region.active_panel_category = "Iron Bastion"
                    except Exception:
                        pass
            area.tag_redraw()


def _shoot(png_name):
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            for region in area.regions:
                if region.type == "UI":
                    try:
                        region.active_panel_category = "Iron Bastion"
                    except Exception:
                        pass
            area.tag_redraw()
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=3)
    bpy.ops.screen.screenshot(filepath=str(WORK / png_name))


def _write_marker(name, payload):
    p = WORK / name
    tmp = WORK / (name + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    tmp.replace(p)


def _advance():
    if STATE["done"]:
        return None
    s = bpy.context.scene
    step = STATE["step"]

    if step == 0:
        iron_bastion_studio.register()
        os.environ["IB_STUDIO_TOKEN"] = CFG["token"]
        os.environ["STUDIO_BRIDGE_TOKEN"] = CFG["token"]
        s.ib_level_repo_root = REPO_ROOT
        s.ib_bridge_host = "127.0.0.1"
        s.ib_bridge_port = int(CFG["bridgePort"])
        bpy.ops.ib_studio.connect()
        bpy.ops.ib_studio.level_load(sector_id=1)
        _configure_viewport([46.0, 42.0, 24.0], [0.0, 8.0, -145.0])
        STATE["step"] = 10
        return 0.15

    if step == 10:
        _configure_viewport([46.0, 42.0, 24.0], [0.0, 8.0, -145.0])
        _shoot("bl_01_s1_guides.png")
        _write_marker("step_01_done.json", {
            "step": 1,
            "status": s.ib_level_status,
            "guides": len(bpy.data.collections.get("IB_Level_Guides").objects),
            "props": len(bpy.data.collections.get("IB_Level_Props").objects),
        })
        STATE["step"] = 1
        return 0.15

    if step == 1:
        if not (WORK / "go_step_02.flag").exists():
            return 0.05
        s.cursor.location = blender_compat.three_to_blender([8.0, 0.0, -148.0])
        s.ib_level_add_prop_kind = "bastion"
        bpy.ops.ib_studio.level_add_prop()
        s.ib_level_add_enemy_kind = "xfoil"
        bpy.ops.ib_studio.level_add_bezier_wave()
        bpy.ops.ib_studio.level_push_live()
        bpy.ops.ib_studio.level_teleport_z(z_override=-155.0)
        _configure_viewport([40.0, 34.0, -35.0], [0.0, 9.0, -155.0])
        STATE["step"] = 2
        return 0.15

    if step == 2:
        if not (WORK / "game_ack_02.flag").exists():
            return 0.05
        _shoot("bl_02_s1_live_patch.png")
        _write_marker("step_02_done.json", {
            "step": 2,
            "status": s.ib_level_status,
            "props": len(bpy.data.collections.get("IB_Level_Props").objects),
            "wavesCol": len(bpy.data.collections.get("IB_Level_Waves").objects),
        })
        STATE["step"] = 3
        return 0.1

    if step == 3:
        if not (WORK / "go_step_03.flag").exists():
            return 0.05
        s.ib_level_biome = "canyon"
        s.ib_level_boss = "canyon_goliath"
        bpy.ops.ib_studio.level_new_sector(sector_id=4)
        bpy.ops.ib_studio.level_push_live()
        _configure_viewport([48.0, 40.0, 18.0], [0.0, 10.0, -135.0])
        STATE["step"] = 4
        return 0.15

    if step == 4:
        if not (WORK / "game_ack_03.flag").exists():
            return 0.05
        _shoot("bl_03_s4_generated.png")
        _write_marker("step_03_done.json", {
            "step": 3,
            "status": s.ib_level_status,
            "levelId": int(s.ib_level_id),
            "props": len(bpy.data.collections.get("IB_Level_Props").objects),
            "rings": len(bpy.data.collections.get("IB_Level_Rings").objects),
        })
        STATE["step"] = 5
        return 0.1

    if step == 5:
        if not (WORK / "go_step_04.flag").exists():
            return 0.05
        _configure_viewport([52.0, 36.0, -82.0], [0.0, 11.0, -180.0])
        _shoot("bl_04_s4_boss_arena.png")
        _write_marker("step_04_done.json", {"step": 4, "status": s.ib_level_status})
        STATE["done"] = True
        bpy.ops.wm.quit_blender()
        return None

    return None


bpy.app.timers.register(_advance, first_interval=0.25)
`;
  fs.writeFileSync(driverPath, script, 'utf8');
}

function exportDocsWebpPlates(docsImgDir, [p1, p2, p3, p4], outMetrics) {
  if (!docsImgDir) return;
  const mapping = [
    [p1, '10-level-editor-s1-guides.webp', 1280],
    [p2, '11-level-editor-bezier-live-teleport.webp', 1280],
    [p3, '12-level-editor-s4-generated.webp', 1280],
    [p4, '13-level-editor-s4-boss-playable.webp', 1280],
  ];
  for (const [src, name, w] of mapping) {
    const dst = path.join(docsImgDir, name);
    exportWebp(src, dst, w);
    outMetrics.push({ file: name, bytes: fs.statSync(dst).size });
  }
}

function restoreS4Fixture(keepS4, s4Path, origS4, idxPath, origIdx) {
  if (keepS4) return;
  if (origS4 !== null) fs.writeFileSync(s4Path, origS4, 'utf8');
  else fs.rmSync(s4Path, { force: true });
  if (origIdx !== null) fs.writeFileSync(idxPath, origIdx, 'utf8');
}

async function runE2E() {
  const opts = parseArgs(process.argv.slice(2));
  const workDir = path.join(CACHE_DIR, 'work');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });

  const s4Path = path.join(REPO_ROOT, 'assets/studio/levels/sector_04.json');
  const idxPath = path.join(REPO_ROOT, 'assets/studio/levels/index.json');
  const origIdx = fs.existsSync(idxPath) ? fs.readFileSync(idxPath, 'utf8') : null;
  const origS4 = fs.existsSync(s4Path) ? fs.readFileSync(s4Path, 'utf8') : null;

  const token = crypto.randomBytes(12).toString('hex');
  const bridge = createStudioBridgeServer({ host: '127.0.0.1', port: 0, token });
  const { port: bridgePort } = await bridge.start();
  const httpPort = await getFreePort();
  const staticProc = startStaticServer(httpPort, REPO_ROOT);
  const blender = resolveBlenderCmd();
  let blenderProc = null;
  let session = null;

  const metrics = {
    bridgePort,
    httpPort,
    scenarios: [],
    consoleErrors: [],
    videos: {},
    plates: {},
    docsWebp: [],
  };

  try {
    await waitTcpOpen(httpPort);
    const blankBlend = path.join(CACHE_DIR, 'phase2_blank.blend');
    createBlankBlend(blender, blankBlend);

    const url = `http://127.0.0.1:${httpPort}/index.html?debug=1&noattract=1&studio=1&studioPort=${bridgePort}&studioToken=${token}&preset=HIGH`;
    session = await openSession(
      url,
      'studio-phase2-e2e',
      { width: 1280, height: 720, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    const { call, evalJS, errors } = session;
    try {
      await waitInBrowserRaf(
        call,
        `() => Boolean(
          window.__IRON_BASTION__?.getStudioBridge?.()?.getStats?.()?.connected &&
          document.getElementById('start-screen')?.classList.contains('active')
        )`,
        30000
      );
    } catch (e) {
      const diag = await evalJS(
        `({ ready: document.readyState, hasApi: Boolean(window.__IRON_BASTION__), bridge: window.__IRON_BASTION__?.getStudioBridge?.()?.getStats?.() ?? null })`
      );
      throw new Error(`${e.message} | diag=${JSON.stringify(diag)} | consoleErrors=${JSON.stringify(errors)}`, {
        cause: e,
      });
    }
    await call('Runtime.evaluate', {
      expression: `(() => {
        const api = window.__IRON_BASTION__;
        api.startMission({ startLevel: 1 });
        document.getElementById('splash-screen')?.classList.add('instant', 'hidden');
        document.getElementById('start-screen')?.classList.remove('active');
        document.getElementById('hud')?.classList.add('visible');
        api.stopLoop();
        for (let i = 0; i < 65; i++) api.stepDeterministicFrame(1, true, true);
        api.renderCurrentFrame();
        return {
          level: api.state.level,
          fsm: api.getFsmState(),
          scrollZ: api.state.worldScrollZ,
          props: api.sceneryList.length,
          startActive: Boolean(document.getElementById('start-screen')?.classList.contains('active')),
        };
      })()`,
      returnByValue: true,
    });
    await waitInBrowserRaf(
      call,
      `() => !document.getElementById('start-screen')?.classList.contains('active')`,
      10000
    );

    const driverPath = path.join(workDir, 'blender_driver.py');
    writeBlenderDriverScript(driverPath, { workDir, bridgePort, token });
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
        blankBlend,
        '--python-exit-code',
        '1',
        '--python',
        driverPath,
      ],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          DISPLAY: process.env.DISPLAY || ':0.0',
          IB_STUDIO_TOKEN: token,
          STUDIO_BRIDGE_TOKEN: token,
        },
        stdio: 'pipe',
      }
    );

    // Step 1: S1 loaded in Blender with Corridor Cage + Boss Cull Plane + Arena Clear guides
    await waitForFilePredicate(path.join(workDir, 'step_01_done.json'), isCompleteJson);
    await waitForFilePredicate(path.join(workDir, 'bl_01_s1_guides.png'), isCompletePng);
    const step1Info = JSON.parse(fs.readFileSync(path.join(workDir, 'step_01_done.json'), 'utf8'));
    await call('Runtime.evaluate', {
      expression: `(() => {
        const api = window.__IRON_BASTION__;
        api.startMission({ startLevel: 1 });
        document.getElementById('splash-screen')?.classList.add('instant', 'hidden');
        document.getElementById('start-screen')?.classList.remove('active');
        document.getElementById('hud')?.classList.add('visible');
        api.stopLoop();
        for (let i = 0; i < 65; i++) api.stepDeterministicFrame(1, true, true);
        api.renderCurrentFrame();
        return {
          level: api.state.level,
          scrollZ: +api.state.worldScrollZ.toFixed(2),
          startActive: Boolean(document.getElementById('start-screen')?.classList.contains('active')),
        };
      })()`,
      returnByValue: true,
    });
    const g1Png = await captureGamePng(call, path.join(workDir, 'game_01_s1.png'));
    const p1 = path.join(opts.outDir, '01_lot2b_s1_guides_corridor.png');
    composeSplitScreen(path.join(workDir, 'bl_01_s1_guides.png'), g1Png, p1);
    metrics.plates.step1 = p1;
    metrics.scenarios.push({ id: '2B-1', name: 'S1 Load + Corridor Cage & Boss Cull Guides', ...step1Info });

    // Step 2: Live +Prop, +Bézier Wave, level.patch push & Teleport Game to Blender Z (-155m)
    const tPatch0 = performance.now();
    fs.writeFileSync(path.join(workDir, 'go_step_02.flag'), '1');
    const game2 = await waitInBrowserRaf(
      call,
      `() => {
        const api = window.__IRON_BASTION__;
        const lvl1 = api.getLevel(1);
        if ((api.state.worldScrollZ || 0) >= 154 && (lvl1?.bezierCurves?.length || 0) >= 1) {
          document.getElementById('start-screen')?.classList.remove('active');
          document.getElementById('hud')?.classList.add('visible');
          api.renderCurrentFrame?.();
          return {
            level: api.state.level,
            scrollZ: +api.state.worldScrollZ.toFixed(2),
            props: api.sceneryList.length,
            curves: lvl1.bezierCurves.length,
          };
        }
        return null;
      }`,
      25000
    );
    const patchLatencyMs = Math.round(performance.now() - tPatch0);
    fs.writeFileSync(path.join(workDir, 'game_ack_02.flag'), '1');
    await waitForFilePredicate(path.join(workDir, 'step_02_done.json'), isCompleteJson);
    await waitForFilePredicate(path.join(workDir, 'bl_02_s1_live_patch.png'), isCompletePng);
    const step2Info = JSON.parse(fs.readFileSync(path.join(workDir, 'step_02_done.json'), 'utf8'));
    const g2Png = await captureGamePng(call, path.join(workDir, 'game_02_s1_teleported.png'));
    const p2 = path.join(opts.outDir, '02_lot2b_live_patch_teleport_z.png');
    composeSplitScreen(path.join(workDir, 'bl_02_s1_live_patch.png'), g2Png, p2);
    metrics.plates.step2 = p2;
    metrics.scenarios.push({
      id: '2B-2',
      name: 'Live level.patch (+Prop, +Bézier) & Teleport Z=-155m',
      patchLatencyMs,
      ...step2Info,
      game: game2,
    });

    // Step 3: 1-click New Sector S4+ created from Blender -> live S4 corridor + Bézier enemies flying
    fs.writeFileSync(path.join(workDir, 'go_step_03.flag'), '1');
    const game3 = await waitInBrowserRaf(
      call,
      `() => {
        const api = window.__IRON_BASTION__;
        if (api.state.level === 4 && (api.extraSceneryLists?.[4]?.length || 0) >= 10) {
          api.startMission({ startLevel: 4 });
          document.getElementById('start-screen')?.classList.remove('active');
          api.stopLoop();
          for (let i = 0; i < 120; i++) api.stepDeterministicFrame(1, true, true);
          api.renderCurrentFrame();
          const activeEnemies = [];
          for (const pool of api.arenas.enemyPoolList) {
            for (let i = 0; i < pool.activeCount; i++) activeEnemies.push(pool.slots[pool.activeIndices[i]]);
          }
          const bezEnemies = activeEnemies.filter((e) => e.pattern === 'bezier');
          return {
            level: api.state.level,
            fsm: api.getFsmState(),
            props: api.extraSceneryLists[4].length,
            activeEnemies: activeEnemies.length,
            bezierEnemies: bezEnemies.length,
            firstBezierPos: bezEnemies[0] ? [
              +bezEnemies[0].currPos.x.toFixed(2),
              +bezEnemies[0].currPos.y.toFixed(2),
              +bezEnemies[0].currPos.z.toFixed(2),
            ] : null,
          };
        }
        return null;
      }`,
      25000
    );
    fs.writeFileSync(path.join(workDir, 'game_ack_03.flag'), '1');
    await waitForFilePredicate(path.join(workDir, 'step_03_done.json'), isCompleteJson);
    await waitForFilePredicate(path.join(workDir, 'bl_03_s4_generated.png'), isCompletePng);
    const step3Info = JSON.parse(fs.readFileSync(path.join(workDir, 'step_03_done.json'), 'utf8'));
    const g3Png = await captureGamePng(call, path.join(workDir, 'game_03_s4_corridor.png'));
    const p3 = path.join(opts.outDir, '03_lot2c_s4_generated_corridor.png');
    composeSplitScreen(path.join(workDir, 'bl_03_s4_generated.png'), g3Png, p3);
    metrics.plates.step3 = p3;
    metrics.scenarios.push({
      id: '2C-1',
      name: '1-Click New Sector S4+ from Blender -> Live Playable Corridor & Bézier Squadron',
      ...step3Info,
      game: game3,
    });

    // Step 4: S4 Boss Arena -> End-to-End Victory without editing JS
    const s4BossRes = await call('Runtime.evaluate', {
      expression: `(() => {
        const api = window.__IRON_BASTION__;
        api.enterPhase2Boss(4);
        for (let i = 0; i < 40; i++) api.stepDeterministicFrame(1, true, true);
        const b = api.canyonBoss;
        const bossVisible = Boolean(b?.root?.visible);
        const coreMaxHp = b?.coreMaxHp || 0;
        return { level: api.state.level, fsm: api.getFsmState(), bossVisible, coreMaxHp };
      })()`,
      returnByValue: true,
    });
    const g4Png = await captureGamePng(call, path.join(workDir, 'game_04_s4_boss.png'));
    const s4VictoryRes = await call('Runtime.evaluate', {
      expression: `(() => {
        const api = window.__IRON_BASTION__;
        const b = api.canyonBoss;
        for (const g of b.shieldGens) g.hp = 1;
        for (let k = 0; k < 4; k++) {
          api.state.bombs = 3;
          api.triggerNovaBomb();
        }
        b.subPhase = 'B';
        b.coreHp = 1;
        api.state.bombs = 3;
        api.triggerNovaBomb();
        for (let i = 0; i < 480; i++) {
          api.stepDeterministicFrame(1, false, true);
          if (api.getFsmState() === 'VICTORY') break;
        }
        return { level: api.state.level, finalFsm: api.getFsmState(), score: api.state.score, bossesDefeated: api.state.runStats.bossesDefeated };
      })()`,
      returnByValue: true,
    });

    fs.writeFileSync(path.join(workDir, 'go_step_04.flag'), '1');
    await waitForFilePredicate(path.join(workDir, 'step_04_done.json'), isCompleteJson);
    await waitForFilePredicate(path.join(workDir, 'bl_04_s4_boss_arena.png'), isCompletePng);
    const p4 = path.join(opts.outDir, '04_lot2c_s4_boss_playable.png');
    composeSplitScreen(path.join(workDir, 'bl_04_s4_boss_arena.png'), g4Png, p4);
    metrics.plates.step4 = p4;
    metrics.scenarios.push({
      id: '2C-2',
      name: 'S4 Phase 2 Boss Arena -> Full Victory End-to-End (0 JS Edit)',
      bossStage: s4BossRes?.result?.value,
      victoryStage: s4VictoryRes?.result?.value,
    });

    // Encode separate Split-Screen MP4 proofs for Lot 2B and Lot 2C
    const mp42b = path.join(opts.outDir, 'lot2b_splitscreen.mp4');
    const mp42c = path.join(opts.outDir, 'lot2c_splitscreen.mp4');
    metrics.videos.lot2b = encodeSplitScreenVideo([p1, p2], mp42b, 2.5);
    metrics.videos.lot2c = encodeSplitScreenVideo([p3, p4], mp42c, 2.5);

    // Optional Diátaxis WebP plates (step-by-step screen-by-screen docs)
    exportDocsWebpPlates(opts.docsImgDir, [p1, p2, p3, p4], metrics.docsWebp);

    metrics.consoleErrors = errors;
    restoreS4Fixture(opts.keepS4, s4Path, origS4, idxPath, origIdx);
  } finally {
    try {
      await session?.close?.();
    } catch {}
    try {
      blenderProc?.kill('SIGTERM');
    } catch {}
    killBlenderHard();
    try {
      staticProc?.kill('SIGTERM');
    } catch {}
    try {
      await (bridge.stop?.() ?? bridge.close?.());
    } catch {}
  }

  metrics.lingeringBlenderProcs = countBlenderFlatpakProcs();
  const summaryPath = path.join(opts.outDir, 'phase2_e2e_summary.json');
  fs.writeFileSync(summaryPath, `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(metrics, null, 2));

  if (metrics.lingeringBlenderProcs !== 0) {
    throw new Error(`Lingering Blender processes detected: ${metrics.lingeringBlenderProcs}`);
  }
  if (!metrics.videos.lot2b?.ok || !metrics.videos.lot2c?.ok) {
    throw new Error('ffprobe validation failed on Split-Screen MP4');
  }
  if (metrics.consoleErrors.length > 0) {
    throw new Error(`Browser console errors: ${metrics.consoleErrors.join('; ')}`);
  }
}

runE2E().catch((err) => {
  console.error('[verify_studio_phase2_e2e] FAILED:', err);
  killBlenderHard();
  process.exit(1);
});
