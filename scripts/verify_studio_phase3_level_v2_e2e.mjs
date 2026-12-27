#!/usr/bin/env node
/**
 * Live Split-Screen E2E verification for Level Design Phase 3 (#265 — Blender 5.3.0 Studio v2):
 * Real Blender 5.3.0 GUI (with Iron Bastion N-Panel + 3D Bishop Tube & Fork Guides) side-by-side
 * with real Iron Bastion WebGL2 Vulkan (`F4` v2RailDebugViz + Gameplay):
 *   1. New v2 Sector S4 (`IB_Corridor_Spline` + Bishop tube + portals) pushed live via `level.patch`
 *   2. (a) Live 3D corridor curve bend (`level_v2_edit_point_profile` dx=+65m) reflected < 16 ms
 *   3. (b) Live elevation + banking `rollDeg` + `halfWidth` edit reflected < 16 ms (`Seek S`)
 *   4. (c) Live `branch_split` creation/adjustment (`telegraphLeadS >= 315m`, `u = 0` split) -> `F4` rail view
 *   5. (c) Same live `branch_split` in pure gameplay view (`F4` OFF)
 *   6. (d) Non-regression `v1` (`sector_01.json` rectilinear cage + 22 props -> `state.v2Rail === null`)
 *
 * Strictly event-driven (zero blind `sleep`) and zero lingering Blender Flatpak processes.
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
const CACHE_DIR = path.join(REPO_ROOT, '.cache/studio/phase3_level_v2_e2e');
const PNG_IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

export function parseArgs(argv) {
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

const MAX_BLENDER_LOG_LINES = 80;

function attachBoundedLog(stream, ring) {
  if (!stream) return;
  let partial = '';
  stream.on('data', (chunk) => {
    const text = partial + String(chunk);
    const lines = text.split(/\r?\n/);
    partial = lines.pop() ?? '';
    for (const line of lines) {
      if (!line) continue;
      ring.push(line);
      if (ring.length > MAX_BLENDER_LOG_LINES) ring.shift();
    }
  });
  stream.on('end', () => {
    if (!partial) return;
    ring.push(partial);
    if (ring.length > MAX_BLENDER_LOG_LINES) ring.shift();
    partial = '';
  });
}

function formatBlenderLogTail(ring, exitInfo) {
  const status = exitInfo ? `exit=${exitInfo.code} signal=${exitInfo.signal}` : 'running';
  const tail = ring.length > 0 ? ring.join('\n') : '(no blender stderr/stdout)';
  return `\n--- blender (${status}) tail ---\n${tail}`;
}

function listNativeBlenderDriverPids() {
  try {
    const out = execFileSync('pgrep', ['-f', '[b]lender_driver_v2.py'], { encoding: 'utf8' });
    return out
      .split('\n')
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
  } catch {
    return [];
  }
}

function signalPids(pids, sig) {
  for (const pid of pids) {
    try {
      process.kill(pid, sig);
    } catch {
      /* already exited */
    }
  }
}

function killBlenderHard(blenderProc = null) {
  try {
    blenderProc?.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  try {
    execFileSync('flatpak', ['kill', 'org.blender.Blender'], { stdio: 'ignore' });
  } catch {
    /* ignore */
  }
  const pids = listNativeBlenderDriverPids();
  if (pids.length === 0) return;
  signalPids(pids, 'SIGTERM');
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline && listNativeBlenderDriverPids().length > 0) {
    /* brief bounded drain wait before SIGKILL */
  }
  const survivors = listNativeBlenderDriverPids();
  if (survivors.length > 0) signalPids(survivors, 'SIGKILL');
  try {
    blenderProc?.kill('SIGKILL');
  } catch {
    /* ignore */
  }
}

function countBlenderProcs() {
  let count = 0;
  try {
    const out = execFileSync('flatpak', ['ps'], { encoding: 'utf8' });
    count += out.split('\n').filter((line) => line.toLowerCase().includes('blender')).length;
  } catch {
    /* ignore */
  }
  count += listNativeBlenderDriverPids().length;
  return count;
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
        if (Date.now() >= deadline) return reject(new Error(`TCP 127.0.0.1:${port} readiness timeout`));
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
        /* retry on next event */
      }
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

async function waitInBrowserRaf(call, predicateJs, timeoutMs = 25000) {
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

async function waitBrowserFrames(call, count = 3) {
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

function composeContactSheetJpg(plates, outJpg) {
  const args = ['-y'];
  for (const p of plates) args.push('-i', p);
  const filters = plates.map((_, i) => `[${i}:v]scale=640:180[v${i}]`).join(';');
  const stackInputs = plates.map((_, i) => `[v${i}]`).join('');
  args.push(
    '-filter_complex',
    `${filters};${stackInputs}vstack=inputs=${plates.length}[OUT]`,
    '-map',
    '[OUT]',
    '-frames:v',
    '1',
    '-q:v',
    '5',
    outJpg
  );
  execFileSync('ffmpeg', args, { stdio: 'pipe' });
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
  execFileSync('cwebp', ['-quiet', '-q', '82', '-resize', String(width), '0', srcPng, '-o', outWebp], {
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

function snapshotLevelHashes() {
  const dir = path.join(REPO_ROOT, 'assets/studio/levels');
  const out = {};
  for (const f of ['sector_01.json', 'sector_02.json', 'sector_03.json', 'sector_04.json', 'index.json']) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) {
      out[f] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);
    }
  }
  return out;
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
from iron_bastion_studio import blender_compat, gizmos_corridor  # noqa: E402

CFG = ${JSON.stringify(cfg)}
WORK = Path(CFG["workDir"])
STATE = {"step": 0, "done": False}


def _configure_viewport(cam_pos_three, target_three):
    blender_compat.apply_camera_pose(bpy.context, cam_pos_three, target_three, focal_mm=20.0, fov_deg=58.0)
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            for space in area.spaces:
                if space.type == "VIEW_3D":
                    space.show_region_ui = True
                    space.clip_end = 4000.0
                    space.shading.type = "SOLID"
                    space.shading.color_type = "OBJECT"
                    space.shading.wireframe_color_type = "OBJECT"
                    space.region_3d.view_perspective = "CAMERA"
                    space.region_3d.view_camera_zoom = 14.0
            for region in area.regions:
                if region.type == "UI":
                    try:
                        region.active_panel_category = "Iron Bastion"
                        with bpy.context.temp_override(area=area, region=region):
                            bpy.ops.view2d.scroll_down(deltax=0, deltay=-900)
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


def _guide_names():
    col = bpy.data.collections.get(gizmos_corridor.GUIDE_COLLECTION_NAME)
    return sorted(o.name for o in col.objects) if col else []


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
        client = iron_bastion_studio.get_client()
        client.token = CFG["token"]
        bpy.ops.ib_studio.connect()
        s.ib_level_biome = "canyon"
        s.ib_level_boss = "canyon_goliath"
        bpy.ops.ib_studio.level_new_v2_sector(sector_id=4, write_disk=False)
        bpy.ops.ib_studio.level_push_live(patch_only=False)
        bpy.ops.ib_studio.level_teleport_s(s_override=160.0)
        _configure_viewport([220.0, 260.0, 140.0], [40.0, 10.0, -760.0])
        STATE["step"] = 1
        return 0.15

    if step == 1:
        if not (WORK / "game_ack_01.flag").exists():
            return 0.05
        _configure_viewport([220.0, 260.0, 140.0], [40.0, 10.0, -760.0])
        _shoot("bl_01_v2_new_sector.png")
        _write_marker("step_01_done.json", {
            "step": 1,
            "schemaVersion": s.ib_level_schema_version,
            "status": s.ib_level_status,
            "guidesCount": len(_guide_names()),
            "guidesSample": _guide_names()[:12],
        })
        STATE["step"] = 2
        return 0.1

    if step == 2:
        if not (WORK / "go_step_02.flag").exists():
            return 0.05
        bpy.ops.ib_studio.level_v2_edit_point_profile(point_index=1, dx=65.0, push_live=True)
        _configure_viewport([260.0, 250.0, 120.0], [95.0, 10.0, -680.0])
        STATE["step"] = 21
        return 0.1

    if step == 21:
        if not (WORK / "game_ack_02.flag").exists():
            return 0.05
        _configure_viewport([260.0, 250.0, 120.0], [95.0, 10.0, -680.0])
        _shoot("bl_02_v2_curve_bend.png")
        _write_marker("step_02_done.json", {
            "step": 2,
            "status": s.ib_level_status,
            "guidesCount": len(_guide_names()),
        })
        STATE["step"] = 3
        return 0.1

    if step == 3:
        if not (WORK / "go_step_03.flag").exists():
            return 0.05
        bpy.ops.ib_studio.level_v2_edit_point_profile(
            point_index=1,
            floor_y=18.0,
            roll_deg=-24.0,
            half_width=16.0,
            speed_mul=1.18,
            push_live=True,
        )
        bpy.ops.ib_studio.level_teleport_s(s_override=460.0)
        _configure_viewport([285.0, 110.0, -240.0], [180.0, 22.0, -560.0])
        STATE["step"] = 31
        return 0.1

    if step == 31:
        if not (WORK / "game_ack_03.flag").exists():
            return 0.05
        _configure_viewport([285.0, 110.0, -240.0], [180.0, 22.0, -560.0])
        _shoot("bl_03_v2_elevation_roll.png")
        _write_marker("step_03_done.json", {
            "step": 3,
            "status": s.ib_level_status,
            "rollDeg": float(s.ib_v2_roll_deg),
            "halfWidth": float(s.ib_v2_half_width),
            "floorY": float(s.ib_v2_floor_y),
        })
        STATE["step"] = 4
        return 0.1

    if step == 4:
        if not (WORK / "go_step_04.flag").exists():
            return 0.05
        bpy.ops.ib_studio.level_v2_add_branch_split(
            segment_id="act2_live_fork",
            start_s=680.0,
            reconverge_s=1360.0,
            telegraph_lead_s=340.0,
            left_branch_id="high_ridge",
            right_branch_id="low_gorge",
            left_du=-32.0,
            left_dv=15.0,
            right_du=24.0,
            right_dv=0.0,
            d_roll_deg=11.0,
            d_half_width=-6.0,
            push_live=True,
        )
        bpy.ops.ib_studio.level_teleport_s(s_override=640.0)
        _configure_viewport([250.0, 220.0, -480.0], [80.0, 18.0, -1040.0])
        STATE["step"] = 41
        return 0.1

    if step == 41:
        if not (WORK / "game_ack_04.flag").exists():
            return 0.05
        _configure_viewport([250.0, 220.0, -480.0], [80.0, 18.0, -1040.0])
        _shoot("bl_04_v2_branch_split.png")
        _write_marker("step_04_done.json", {
            "step": 4,
            "status": s.ib_level_status,
            "guides": _guide_names(),
        })
        STATE["step"] = 5
        return 0.1

    if step == 5:
        if not (WORK / "go_step_05.flag").exists():
            return 0.05
        bpy.ops.ib_studio.level_load(sector_id=1)
        bpy.ops.ib_studio.level_push_live(patch_only=False)
        _configure_viewport([46.0, 42.0, 24.0], [0.0, 8.0, -145.0])
        STATE["step"] = 51
        return 0.1

    if step == 51:
        if not (WORK / "game_ack_05.flag").exists():
            return 0.05
        _configure_viewport([46.0, 42.0, 24.0], [0.0, 8.0, -145.0])
        _shoot("bl_05_v1_s1_non_regression.png")
        _write_marker("step_05_done.json", {
            "step": 5,
            "schemaVersion": s.ib_level_schema_version,
            "status": s.ib_level_status,
            "guides": _guide_names(),
            "props": len(bpy.data.collections.get("IB_Level_Props").objects),
        })
        STATE["done"] = True
        bpy.ops.wm.quit_blender()
        return None

    return None


bpy.app.timers.register(_advance, first_interval=0.25)
`;
  fs.writeFileSync(driverPath, script, 'utf8');
}

function exportDocsWebpPlates(docsImgDir, plates, outMetrics) {
  if (!docsImgDir) return;
  const mapping = [
    [plates[0], '01-v2-new-sector-bishop-tube.webp', 1280],
    [plates[1], '02-v2-live-curve-bend.webp', 1280],
    [plates[2], '03-v2-live-elevation-roll-width.webp', 1280],
    [plates[3], '04-v2-live-branch-split-f4.webp', 1280],
    [plates[4], '05-v2-live-branch-split-gameplay.webp', 1280],
    [plates[5], '06-v1-s1-non-regression.webp', 1280],
  ];
  for (const [src, name, w] of mapping) {
    const dst = path.join(docsImgDir, name);
    exportWebp(src, dst, w);
    outMetrics.push({ file: name, bytes: fs.statSync(dst).size });
  }
}

function assertE2EExitInvariants(metrics) {
  const s1 = metrics.scenarios.find((s) => s.id === 'P3-1')?.game;
  const s2a = metrics.scenarios.find((s) => s.id === 'P3-2a')?.game;
  const s2b = metrics.scenarios.find((s) => s.id === 'P3-2b')?.game;
  const s2c = metrics.scenarios.find((s) => s.id === 'P3-2c');
  const s2d = metrics.scenarios.find((s) => s.id === 'P3-2d')?.game;
  const checks = [
    [metrics.lingeringBlenderProcs === 0, `Lingering Blender processes: ${metrics.lingeringBlenderProcs}`],
    [Boolean(metrics.videos.splitscreen?.ok), 'ffprobe validation failed on Split-Screen MP4'],
    [metrics.hashesUnchanged, 'Level JSON files were mutated during non-destructive E2E run'],
    [metrics.consoleErrors.length === 0, `Browser console errors: ${metrics.consoleErrors.join('; ')}`],
    [s1?.level === 4 && s1?.segments >= 3, 'P3-1 v2 sector loaded'],
    [
      typeof s2a?.applyMs === 'number' &&
        s2a.applyMs < 16 &&
        (s2a.teleportMs === null || s2a.teleportMs < 16) &&
        s2a?.pt1Co?.[0] > 180,
      'P3-2a curve bend < 16ms',
    ],
    [
      typeof s2b?.applyMs === 'number' &&
        s2b.applyMs < 16 &&
        (s2b.teleportMs === null || s2b.teleportMs < 16) &&
        s2b.floorY > 12 &&
        s2b.rollDeg < -18 &&
        s2b.halfWidth < 18,
      'P3-2b elevation/roll/width < 16ms',
    ],
    [
      typeof s2c?.gameF4?.applyMs === 'number' &&
        s2c.gameF4.applyMs < 16 &&
        (s2c.gameF4.teleportMs === null || s2c.gameF4.teleportMs < 16) &&
        s2c.gameF4.telegraphLeadS >= 315 &&
        s2c.gameF4.gatesCount === 2 &&
        s2c.gameGameplay?.activeBranchId === 'high_ridge' &&
        s2c.gameGameplay?.f4Enabled === false,
      'P3-2c branch_split F4 + Gameplay < 16ms',
    ],
    [s2d?.level === 1 && s2d?.v2RailNull === true && s2d?.props === 22, 'P3-2d v1 S1 non-regression'],
  ];
  for (const [ok, msg] of checks) {
    if (!ok) throw new Error(msg);
  }
}

export async function runE2E(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const workDir = path.join(CACHE_DIR, 'work');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });

  const hashesBefore = snapshotLevelHashes();
  const token = crypto.randomBytes(12).toString('hex');
  const bridge = createStudioBridgeServer({ host: '127.0.0.1', port: 0, sessionToken: token });
  const { port: bridgePort } = await bridge.start();
  const httpPort = await getFreePort();
  const staticProc = startStaticServer(httpPort, REPO_ROOT);
  const blender = resolveBlenderCmd();
  let blenderProc = null;
  let blenderExit = null;
  const blenderLog = [];
  let session = null;

  const metrics = {
    bridgePort,
    httpPort,
    scenarios: [],
    consoleErrors: [],
    videos: {},
    plates: {},
    docsWebp: [],
    hashesBefore,
    hashesAfter: null,
    hashesUnchanged: false,
  };

  try {
    await waitTcpOpen(httpPort);
    const blankBlend = path.join(CACHE_DIR, 'phase3_v2_blank.blend');
    createBlankBlend(blender, blankBlend);

    const url = `http://127.0.0.1:${httpPort}/index.html?debug=1&noattract=1&studio=1&st4d=1&studioPort=${bridgePort}&studioToken=${token}&preset=HIGH`;
    session = await openSession(
      url,
      'studio-phase3-v2-e2e',
      { width: 1280, height: 720, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    const { call, evalJS, errors } = session;
    await waitForGame(evalJS, 30000);
    await waitInBrowserRaf(
      call,
      `() => Boolean(
        (window.__IRON_BASTION__?.studioBridge || window.__IRON_BASTION__?.getStudioBridge?.())?.getStats?.()?.connected &&
        (window.__IRON_BASTION__?.st4dDebug || window.__IRON_BASTION__?.getSt4dDebug?.())?.isEnabled?.()
      )`,
      30000
    );

    await call('Runtime.evaluate', {
      expression: `(() => {
        const api = window.__IRON_BASTION__;
        api.startMission({ startLevel: 1 });
        document.getElementById('splash-screen')?.classList.add('instant', 'hidden');
        document.getElementById('start-screen')?.classList.remove('active');
        document.getElementById('hud')?.classList.add('visible');
        api.stopLoop();
        for (let i = 0; i < 30; i++) api.stepDeterministicFrame(1, true, true);
        api.renderCurrentFrame();
        return true;
      })()`,
      returnByValue: true,
    });

    const driverPath = path.join(workDir, 'blender_driver_v2.py');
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
    attachBoundedLog(blenderProc.stdout, blenderLog);
    attachBoundedLog(blenderProc.stderr, blenderLog);
    blenderProc.once('exit', (code, signal) => {
      blenderExit = { code, signal };
    });

    // Step 1: New v2 Sector S4 pushed live + Seek S=160m + F4 v2RailDebugViz
    const game1 = await waitInBrowserRaf(
      call,
      `() => {
        const api = window.__IRON_BASTION__;
        const r = api.state.v2Rail;
        if (api.state.level === 4 && r && Math.abs((api.state.worldScrollZ || 0) - 160) < 5) {
          document.getElementById('start-screen')?.classList.remove('active');
          document.getElementById('hud')?.classList.add('visible');
          api.renderCurrentFrame?.();
          return {
            level: api.state.level,
            levelHash: r.levelHash,
            s: +api.state.worldScrollZ.toFixed(1),
            totalLength: +r.spline.totalLength.toFixed(1),
            segments: r.segments.length,
            floorY: +r.frame.floorY.toFixed(2),
            rollDeg: +((r.frame.rollRad * 180) / Math.PI).toFixed(2),
            halfWidth: +r.frame.halfWidth.toFixed(2),
            pill: document.getElementById('st4d-debug-pill')?.textContent || '',
          };
        }
        return null;
      }`,
      30000
    );
    fs.writeFileSync(path.join(workDir, 'game_ack_01.flag'), '1');
    await waitForFilePredicate(path.join(workDir, 'step_01_done.json'), isCompleteJson);
    await waitForFilePredicate(path.join(workDir, 'bl_01_v2_new_sector.png'), isCompletePng);
    const step1Bl = JSON.parse(fs.readFileSync(path.join(workDir, 'step_01_done.json'), 'utf8'));
    const g1Png = await captureGamePng(call, path.join(workDir, 'game_01_v2_new_sector.png'));
    const p1 = path.join(opts.outDir, '01_v2_new_sector_bishop_tube.png');
    composeSplitScreen(path.join(workDir, 'bl_01_v2_new_sector.png'), g1Png, p1);
    metrics.plates.step1 = p1;
    metrics.scenarios.push({
      id: 'P3-1',
      name: 'New v2 Sector S4 + Bishop Tube + Live Replace',
      blender: step1Bl,
      game: game1,
    });

    // Step 2 (a): Live 3D corridor curve bend (dx=+65m on pt 1 via partial level.patch)
    const hashBeforeBend = game1.levelHash;
    fs.writeFileSync(path.join(workDir, 'go_step_02.flag'), '1');
    const game2 = await waitInBrowserRaf(
      call,
      `() => {
        const api = window.__IRON_BASTION__;
        const r = api.state.v2Rail;
        if (r && r.levelHash !== ${JSON.stringify(hashBeforeBend)}) {
          const rt0 = performance.now();
          api.renderCurrentFrame?.();
          const renderMs = +(performance.now() - rt0).toFixed(2);
          const bStats = api.studioBridge?.getStats?.() || {};
          return {
            levelHash: r.levelHash,
            s: +api.state.worldScrollZ.toFixed(1),
            totalLength: +r.spline.totalLength.toFixed(1),
            pt1Co: api.getLevel(4)?.corridorSpline?.points?.[1]?.co || null,
            applyMs: bStats.lastLevelPatchApplyMs ?? null,
            renderMs,
            teleportMs: bStats.lastLevelTeleportApplyMs ?? null,
          };
        }
        return null;
      }`,
      25000
    );
    fs.writeFileSync(path.join(workDir, 'game_ack_02.flag'), '1');
    await waitForFilePredicate(path.join(workDir, 'step_02_done.json'), isCompleteJson);
    await waitForFilePredicate(path.join(workDir, 'bl_02_v2_curve_bend.png'), isCompletePng);
    const step2Bl = JSON.parse(fs.readFileSync(path.join(workDir, 'step_02_done.json'), 'utf8'));
    const g2Png = await captureGamePng(call, path.join(workDir, 'game_02_v2_curve_bend.png'));
    const p2 = path.join(opts.outDir, '02_v2_live_curve_bend.png');
    composeSplitScreen(path.join(workDir, 'bl_02_v2_curve_bend.png'), g2Png, p2);
    metrics.plates.step2 = p2;
    metrics.scenarios.push({
      id: 'P3-2a',
      name: 'Live 3D Corridor Curve Bend (dx=+65m, partial patch)',
      blender: step2Bl,
      game: game2,
    });

    // Step 3 (b): Live elevation (floorY=18m) + banking roll (-24°) + halfWidth (16m) + Seek S=460m
    const hashBeforeElev = game2.levelHash;
    fs.writeFileSync(path.join(workDir, 'go_step_03.flag'), '1');
    const game3 = await waitInBrowserRaf(
      call,
      `() => {
        const api = window.__IRON_BASTION__;
        const r = api.state.v2Rail;
        if (r && r.levelHash !== ${JSON.stringify(hashBeforeElev)} && Math.abs((api.state.worldScrollZ || 0) - 460) < 5) {
          const rt0 = performance.now();
          api.renderCurrentFrame?.();
          const renderMs = +(performance.now() - rt0).toFixed(2);
          const bStats = api.studioBridge?.getStats?.() || {};
          return {
            levelHash: r.levelHash,
            s: +api.state.worldScrollZ.toFixed(1),
            floorY: +r.frame.floorY.toFixed(2),
            rollDeg: +((r.frame.rollRad * 180) / Math.PI).toFixed(2),
            halfWidth: +r.frame.halfWidth.toFixed(2),
            speedMul: +r.frame.speedMul.toFixed(3),
            applyMs: bStats.lastLevelPatchApplyMs ?? null,
            renderMs,
            teleportMs: bStats.lastLevelTeleportApplyMs ?? null,
            pill: document.getElementById('st4d-debug-pill')?.textContent || '',
          };
        }
        return null;
      }`,
      25000
    );
    fs.writeFileSync(path.join(workDir, 'game_ack_03.flag'), '1');
    await waitForFilePredicate(path.join(workDir, 'step_03_done.json'), isCompleteJson);
    await waitForFilePredicate(path.join(workDir, 'bl_03_v2_elevation_roll.png'), isCompletePng);
    const step3Bl = JSON.parse(fs.readFileSync(path.join(workDir, 'step_03_done.json'), 'utf8'));
    const g3Png = await captureGamePng(call, path.join(workDir, 'game_03_v2_elevation_roll.png'));
    const p3 = path.join(opts.outDir, '03_v2_elevation_roll_width.png');
    composeSplitScreen(path.join(workDir, 'bl_03_v2_elevation_roll.png'), g3Png, p3);
    metrics.plates.step3 = p3;
    metrics.scenarios.push({
      id: 'P3-2b',
      name: 'Live Elevation (floorY=18m) + Roll (-24°) + HalfWidth (16m)',
      blender: step3Bl,
      game: game3,
    });

    // Step 4 (c): Live branch_split creation/adjustment (telegraphLeadS=340m, u=0 split) + Seek S=640m -> F4 ON + Gameplay F4 OFF
    const hashBeforeFork = game3.levelHash;
    fs.writeFileSync(path.join(workDir, 'go_step_04.flag'), '1');
    const game4 = await waitInBrowserRaf(
      call,
      `() => {
        const api = window.__IRON_BASTION__;
        const r = api.state.v2Rail;
        const hasFork = r?.segments?.some((seg) => seg.id === 'act2_live_fork' && seg.kind === 'branch_split');
        if (r && hasFork && r.levelHash !== ${JSON.stringify(hashBeforeFork)} && Math.abs((api.state.worldScrollZ || 0) - 640) < 5) {
          const rt0 = performance.now();
          api.renderCurrentFrame?.();
          const renderMs = +(performance.now() - rt0).toFixed(2);
          const bStats = api.studioBridge?.getStats?.() || {};
          const forkSeg = r.segments.find((seg) => seg.id === 'act2_live_fork');
          return {
            levelHash: r.levelHash,
            s: +api.state.worldScrollZ.toFixed(1),
            telegraphActive: r.telegraphActive,
            telegraphSegmentId: r.telegraphSegmentId,
            telegraphLeadS: forkSeg?.telegraphLeadS ?? null,
            gatesCount: forkSeg?.gates?.length ?? 0,
            branches: Object.keys(forkSeg?.branches || {}),
            applyMs: bStats.lastLevelPatchApplyMs ?? null,
            renderMs,
            teleportMs: bStats.lastLevelTeleportApplyMs ?? null,
            pill: document.getElementById('st4d-debug-pill')?.textContent || '',
          };
        }
        return null;
      }`,
      25000
    );
    fs.writeFileSync(path.join(workDir, 'game_ack_04.flag'), '1');
    await waitForFilePredicate(path.join(workDir, 'step_04_done.json'), isCompleteJson);
    await waitForFilePredicate(path.join(workDir, 'bl_04_v2_branch_split.png'), isCompletePng);
    const step4Bl = JSON.parse(fs.readFileSync(path.join(workDir, 'step_04_done.json'), 'utf8'));
    const g4PngF4 = await captureGamePng(call, path.join(workDir, 'game_04_v2_branch_f4.png'));
    const p4 = path.join(opts.outDir, '04_v2_branch_split_live_f4.png');
    composeSplitScreen(path.join(workDir, 'bl_04_v2_branch_split.png'), g4PngF4, p4);
    metrics.plates.step4 = p4;

    // Also capture Plate 5: pure Gameplay view (F4 OFF) inside the branch fork at s=760m
    const game4b = await call('Runtime.evaluate', {
      expression: `(() => {
        const api = window.__IRON_BASTION__;
        api.st4dDebug?.setEnabled?.(false);
        api.studioBridge?.teleportToS?.(760);
        api.renderCurrentFrame?.();
        const r = api.state.v2Rail;
        return {
          s: +api.state.worldScrollZ.toFixed(1),
          activeSegmentId: r?.activeSegmentId || null,
          activeBranchId: r?.activeBranchId || null,
          floorY: r ? +r.frame.floorY.toFixed(2) : null,
          f4Enabled: Boolean(api.st4dDebug?.isEnabled?.()),
        };
      })()`,
      returnByValue: true,
    });
    const g5PngGame = await captureGamePng(call, path.join(workDir, 'game_05_v2_branch_gameplay.png'));
    const p5 = path.join(opts.outDir, '05_v2_branch_split_gameplay.png');
    composeSplitScreen(path.join(workDir, 'bl_04_v2_branch_split.png'), g5PngGame, p5);
    metrics.plates.step5 = p5;
    metrics.scenarios.push({
      id: 'P3-2c',
      name: 'Live branch_split (telegraph >= 315m, u=0 split) — F4 Rail + Gameplay',
      blender: step4Bl,
      gameF4: game4,
      gameGameplay: game4b?.result?.value,
    });

    // Step 5 (d): Non-regression v1 sector_01.json (rectilinear cage + 22 props -> state.v2Rail === null)
    fs.writeFileSync(path.join(workDir, 'go_step_05.flag'), '1');
    const game6 = await waitInBrowserRaf(
      call,
      `() => {
        const api = window.__IRON_BASTION__;
        if (api.state.level === 1 && api.state.v2Rail === null) {
          api.startMission({ startLevel: 1 });
          document.getElementById('start-screen')?.classList.remove('active');
          document.getElementById('hud')?.classList.add('visible');
          api.stopLoop();
          for (let i = 0; i < 40; i++) api.stepDeterministicFrame(1, true, true);
          api.renderCurrentFrame?.();
          return {
            level: api.state.level,
            v2RailNull: api.state.v2Rail === null,
            props: api.sceneryList.length,
          };
        }
        return null;
      }`,
      25000
    );
    fs.writeFileSync(path.join(workDir, 'game_ack_05.flag'), '1');
    await waitForFilePredicate(path.join(workDir, 'step_05_done.json'), isCompleteJson);
    await waitForFilePredicate(path.join(workDir, 'bl_05_v1_s1_non_regression.png'), isCompletePng);
    const step5Bl = JSON.parse(fs.readFileSync(path.join(workDir, 'step_05_done.json'), 'utf8'));
    const g6Png = await captureGamePng(call, path.join(workDir, 'game_06_v1_s1.png'));
    const p6 = path.join(opts.outDir, '06_v1_s1_non_regression.png');
    composeSplitScreen(path.join(workDir, 'bl_05_v1_s1_non_regression.png'), g6Png, p6);
    metrics.plates.step6 = p6;
    metrics.scenarios.push({
      id: 'P3-2d',
      name: 'Non-Regression v1 sector_01.json (Cage + 22 props + v2Rail=null)',
      blender: step5Bl,
      game: game6,
    });

    const allPlates = [p1, p2, p3, p4, p5, p6];
    const mp4Path = path.join(opts.outDir, 'phase3_level_v2_splitscreen.mp4');
    metrics.videos.splitscreen = encodeSplitScreenVideo(allPlates, mp4Path, 2.5);
    const contactPath = path.join(opts.outDir, 'phase3_contact_sheet.jpg');
    composeContactSheetJpg(allPlates, contactPath);
    metrics.contactSheet = { path: contactPath, bytes: fs.statSync(contactPath).size };

    exportDocsWebpPlates(opts.docsImgDir, allPlates, metrics.docsWebp);
    metrics.consoleErrors = errors;
  } catch (err) {
    const suffix = formatBlenderLogTail(blenderLog, blenderExit);
    throw new Error(`${err?.message || err}${suffix}`, { cause: err });
  } finally {
    try {
      await session?.close?.();
    } catch {
      /* ignore */
    }
    killBlenderHard(blenderProc);
    try {
      staticProc?.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    try {
      await (bridge.stop?.() ?? bridge.close?.());
    } catch {
      /* ignore */
    }
  }

  metrics.hashesAfter = snapshotLevelHashes();
  metrics.hashesUnchanged = JSON.stringify(metrics.hashesBefore) === JSON.stringify(metrics.hashesAfter);
  metrics.lingeringBlenderProcs = countBlenderProcs();
  const summaryPath = path.join(opts.outDir, 'phase3_level_v2_e2e_summary.json');
  fs.writeFileSync(summaryPath, `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(metrics, null, 2));

  assertE2EExitInvariants(metrics);
  return metrics;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runE2E().catch((err) => {
    console.error('[verify_studio_phase3_level_v2_e2e] FAILED:', err);
    killBlenderHard();
    process.exit(1);
  });
}
