#!/usr/bin/env node
/**
 * 100%-Live Split-Screen E2E verification for Blender 5.3.0 Studio Phase 4 (#230) — Cinematics & Timeline Studio:
 *   01_s1_boss_reveal_stage    : Blender s1_boss_reveal 1:1 Ocean stage + IB_Cinema_Cam + Timeline Markers | WebGL2 S1 Boss Reveal @ f60
 *   02_live_scrub_timeline     : Scrub Blender frame 20 -> 95 -> live cinematic.scrub (<20ms ACK) | WebGL2 synced @ f95
 *   03_spline_keyframes_live   : Load s1_boss_reveal_hero_spline -> Push Spline Live | WebGL2 custom spline framing + markers
 *   04_safety_bounds_gizmos    : Trigger floor/ship violation (1.2m), RED gizmos -> Clamp (2.2m / 7.5m) | WebGL2 safe clamped camera
 *   05_s2_canyon_boss_turrets  : Switch to s2_boss_reveal (Canyon Goliath + IB_Rig_Boss_Turrets + Arwing rig) | WebGL2 S2 reveal
 *   06_s3_amazon_mecha_boa_vse : Switch to s3_boss_reveal (Amazon + Mecha-Boa 30 vertebrae + wildlife + VSE audio) | WebGL2 S3 reveal + Reset
 *
 * Zero /tmp for Blender<->Node exchange (.cache/studio/ only), flatpak kill in finally, 0 lingering Blender processes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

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
const CACHE_DIR = path.join(REPO_ROOT, '.cache/studio/phase4_e2e');
const PNG_IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

function parseArgs(argv) {
  const opts = { outDir: path.join(CACHE_DIR, 'out'), docsImgDir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir') {
      if (i + 1 >= argv.length || !argv[i + 1] || argv[i + 1].startsWith('--')) {
        throw new Error('Missing value for --out-dir');
      }
      opts.outDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--docs-img-dir') {
      if (i + 1 >= argv.length || !argv[i + 1] || argv[i + 1].startsWith('--')) {
        throw new Error('Missing value for --docs-img-dir');
      }
      opts.docsImgDir = path.resolve(argv[++i]);
    } else if (argv[i].startsWith('--')) {
      throw new Error(`Unknown flag: ${argv[i]}`);
    }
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
  let count = 0;
  try {
    const out = execFileSync('flatpak', ['ps'], { encoding: 'utf8' });
    count += out.split('\n').filter((line) => line.toLowerCase().includes('blender')).length;
  } catch {
    /* ignore */
  }
  try {
    const pg = execFileSync('pgrep', ['-x', 'blender'], { encoding: 'utf8' });
    count += pg
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean).length;
  } catch {
    /* pgrep exits 1 when no matches */
  }
  return count;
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

function collectPngIdat(buf) {
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR' && len >= 10) {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  return { width, height, bitDepth, colorType, idat };
}

function unfilterByte(filter, raw, a, b, c) {
  if (filter === 0) return raw;
  if (filter === 1) return (raw + a) & 0xff;
  if (filter === 2) return (raw + b) & 0xff;
  if (filter === 3) return (raw + ((a + b) >> 1)) & 0xff;
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  return (raw + pr) & 0xff;
}

function unfilterRow(filter, raw, rowOff, curr, prev, bpp) {
  for (let x = 0; x < curr.length; x++) {
    const a = x >= bpp ? curr[x - bpp] : 0;
    const b = prev[x];
    const c = x >= bpp ? prev[x - bpp] : 0;
    curr[x] = unfilterByte(filter, raw[rowOff + 1 + x], a, b, c);
  }
}

function measureRowLum(curr, width, bpp, colStep) {
  let maxLum = 0;
  let sumLum = 0;
  let samples = 0;
  for (let px = 0; px < width; px += colStep) {
    const i = px * bpp;
    const lum = 0.2126 * curr[i] + 0.7152 * curr[i + 1] + 0.0722 * curr[i + 2];
    if (lum > maxLum) maxLum = lum;
    sumLum += lum;
    samples += 1;
  }
  return { maxLum, sumLum, samples };
}

function assertPngNonBlack(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 15000) {
    throw new Error(`PNG suspiciously small (${buf.length} B): ${filePath}`);
  }
  const { width, height, bitDepth, colorType, idat } = collectPngIdat(buf);
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!width || !height || bitDepth !== 8 || !bpp || !idat.length) return;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  let prev = Buffer.alloc(stride);
  let curr = Buffer.alloc(stride);
  let maxLum = 0;
  let sumLum = 0;
  let samples = 0;
  const rowStep = Math.max(1, Math.floor(height / 32));
  const colStep = Math.max(1, Math.floor(width / 32));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    unfilterRow(raw[rowOff], raw, rowOff, curr, prev, bpp);
    if (y % rowStep === 0) {
      const m = measureRowLum(curr, width, bpp, colStep);
      if (m.maxLum > maxLum) maxLum = m.maxLum;
      sumLum += m.sumLum;
      samples += m.samples;
    }
    [prev, curr] = [curr, prev];
  }
  const meanLum = samples ? sumLum / samples : 0;
  if (maxLum < 12 || meanLum < 2) {
    throw new Error(
      `PNG appears black/blank (${filePath}: meanLum=${meanLum.toFixed(2)}, maxLum=${maxLum.toFixed(2)})`
    );
  }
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
        /* still writing */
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
  const mp4Path = path.join(outDir, 'phase4_cinematics_split_screen.mp4');
  execFileSync(
    'ffmpeg',
    ['-y', '-f', 'concat', '-safe', '0', '-i', concatFile, '-c', 'copy', '-movflags', '+faststart', mp4Path],
    { stdio: 'pipe' }
  );
  const videoMeta = probeVideoMetadata(mp4Path);
  return { mp4Path, videoMeta };
}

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

ops_cine = iron_bastion_studio.ops_cinematics
ops_cine.load_cinematic_sequence(bpy.context, "s1_boss_reveal", REPO_ROOT, load_stage=True, build_rigs=True, sync_audio=True)
scene.ib_cinema_live_scrub = True

def setup_layout():
    for win in bpy.context.window_manager.windows:
        screen = win.screen
        has_tall_tl = any(a.type in ("DOPESHEET_EDITOR", "SEQUENCE_EDITOR") and a.height >= 180 for a in screen.areas)
        if not has_tall_tl:
            v3d = max((a for a in screen.areas if a.type == "VIEW_3D"), key=lambda a: a.height, default=None)
            if v3d is not None and v3d.height >= 360:
                reg = next((r for r in v3d.regions if r.type == "WINDOW"), None)
                if reg is not None:
                    with contextlib.suppress(RuntimeError), bpy.context.temp_override(window=win, area=v3d, region=reg):
                        bpy.ops.screen.area_split(direction="HORIZONTAL", factor=0.36)
                    v3ds = sorted((a for a in screen.areas if a.type == "VIEW_3D"), key=lambda a: a.y)
                    if len(v3ds) >= 2:
                        v3ds[0].type = "DOPESHEET_EDITOR"
                        with contextlib.suppress(AttributeError, TypeError):
                            v3ds[0].spaces.active.mode = "TIMELINE"
    ops_cine.focus_cinematics_workspace(bpy.context, show_vse=False)

def snap(path, show_vse=False):
    bpy.context.view_layer.update()
    ops_cine.focus_cinematics_workspace(bpy.context, show_vse=show_vse)
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=4)
    ops_cine.focus_cinematics_workspace(bpy.context, show_vse=show_vse)
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=2)
    bpy.ops.screen.screenshot(filepath=path)
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=2)

STEPS = [
    "01_s1_boss_reveal_stage",
    "02_live_scrub_timeline",
    "03_spline_keyframes_live",
    "04_safety_bounds_gizmos",
    "05_s2_canyon_boss_turrets",
    "06_s3_amazon_mecha_boa_vse",
    "iso_s1_iron_bastion",
    "iso_s2_canyon_goliath",
    "iso_s3_mecha_boa",
]
layout_done = False
idx = 0
phase = "ACT"
warm_left = 0
step_extra = {}

def render_iso_camera_frame(go_path, out_png):
    from mathutils import Vector
    cfg = json.loads(open(go_path, encoding="utf-8").read())
    sc = bpy.context.scene
    sc.ib_cinema_show_safety = False
    seq_id = cfg["seqId"]
    sector = int(cfg["sector"])
    hero_frame = int(cfg["frame"])
    extra_frames = [int(f) for f in cfg.get("extraFrames", [])]
    ops_cine.load_cinematic_sequence(bpy.context, seq_id, REPO_ROOT, load_stage=True, build_rigs=False, sync_audio=False)
    for arm_name in (ops_cine.ARWING_RIG_NAME, ops_cine.TURRET_RIG_NAME, ops_cine.BOA_RIG_NAME):
        arm = bpy.data.objects.get(arm_name)
        if arm is not None:
            arm.hide_viewport = True
            arm.hide_render = True
    bkey = ops_cine.SECTOR_TO_BIOME.get(sector, "ocean")
    bl_floor = iron_bastion_studio.biome_preview_stage.get_biome_floor_z(bkey)
    y_shift = float(bl_floor)
    cam_obj = bpy.data.objects.get(ops_cine.CAM_NAME)
    boss_obj = bpy.data.objects.get(ops_cine.BOSS_ACTOR_NAME)
    sc.camera = cam_obj

    def eval_pose_at(frame):
        sc.frame_set(int(frame))
        bpy.context.view_layer.update()
        cam_p_t = iron_bastion_studio.blender_compat.blender_to_three(cam_obj.matrix_world.translation)
        cam_pos = [round(cam_p_t[0], 5), round(cam_p_t[1] - y_shift, 5), round(cam_p_t[2], 5)]
        fwd_bl = (cam_obj.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))).normalized()
        fwd_t = iron_bastion_studio.blender_compat.blender_to_three(fwd_bl)
        cam_target = [round(cam_pos[i] + fwd_t[i] * 40.0, 5) for i in range(3)]
        fov_deg = iron_bastion_studio.blender_compat.focal_mm_to_fov_deg(cam_obj.data.lens, 24.0)
        if sector == 3:
            boa_head = bpy.data.objects.get("boa_head")
            bp_bl = boa_head.matrix_world.translation if boa_head is not None else boss_obj.matrix_world.translation
        elif sector == 2:
            bp_bl = boss_obj.matrix_world @ Vector((0.0, 0.0, 9.8))
        else:
            bp_bl = boss_obj.matrix_world.translation
        bp_t = iron_bastion_studio.blender_compat.blender_to_three(bp_bl)
        boss_w = [round(bp_t[0], 5), round(bp_t[1] - y_shift, 5), round(bp_t[2], 5)]
        return {"frame": int(frame), "camPos": cam_pos, "camTarget": cam_target, "fovDeg": round(float(fov_deg), 5), "bossWorldPos": boss_w}

    poses_by_frame = {str(f): eval_pose_at(f) for f in extra_frames}
    hero_pose = eval_pose_at(hero_frame)
    poses_by_frame[str(hero_frame)] = hero_pose

    sc.render.resolution_x = 960
    sc.render.resolution_y = 540
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "PNG"
    sc.render.filepath = out_png
    win0 = bpy.context.window_manager.windows[0]
    v3d = max((a for a in win0.screen.areas if a.type == "VIEW_3D"), key=lambda a: a.height)
    win_reg = next((r for r in v3d.regions if r.type == "WINDOW"), None)
    sp = v3d.spaces.active
    prev_ov = sp.overlay.show_overlays
    try:
        sp.overlay.show_overlays = False
        sp.shading.type = "MATERIAL"
        sp.region_3d.view_perspective = "CAMERA"
        bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=2)
        with bpy.context.temp_override(window=win0, area=v3d, region=win_reg):
            bpy.ops.render.opengl(write_still=True)
    finally:
        sp.overlay.show_overlays = prev_ov
    return {"seq": seq_id, "sector": sector, "heroFrame": hero_frame, "heroPose": hero_pose, "posesByFrame": poses_by_frame}

def run_step():
    global idx, phase, warm_left, step_extra, layout_done
    if not layout_done:
        layout_done = True
        setup_layout()
    if idx >= len(STEPS):
        bpy.ops.wm.quit_blender()
        return None
    name = STEPS[idx]
    go_flag = os.path.join(WORK_DIR, f"{name}.go")
    if phase == "ACT":
        if not os.path.exists(go_flag):
            return 0.08
        if name.startswith("iso_"):
            step_extra = render_iso_camera_frame(go_flag, os.path.join(WORK_DIR, f"{name}_blender.png"))
            with open(os.path.join(WORK_DIR, f"{name}.done"), "w", encoding="utf-8") as fh:
                json.dump(step_extra, fh)
            idx += 1
            return 0.05
        sc = bpy.context.scene
        step_extra = {}
        if name == "01_s1_boss_reveal_stage":
            ops_cine.load_cinematic_sequence(bpy.context, "s1_boss_reveal", REPO_ROOT, load_stage=True, build_rigs=True, sync_audio=True)
            sc.frame_set(60)
            bpy.ops.ib_studio.cinema_scrub_live()
            step_extra = {"seq": sc.ib_cinema_active_id, "frame": sc.frame_current, "markers": len(sc.timeline_markers)}
        elif name == "02_live_scrub_timeline":
            ops_cine._last_scrub_ts = 0.0
            sc.frame_set(20)
            bpy.ops.ib_studio.cinema_scrub_live()
            ops_cine._last_scrub_ts = 0.0
            sc.frame_set(95)
            bpy.ops.ib_studio.cinema_scrub_live()
            step_extra = {"frame": sc.frame_current, "t": round(sc.frame_current / 60.0, 4)}
        elif name == "03_spline_keyframes_live":
            ops_cine.load_cinematic_sequence(bpy.context, "s1_boss_reveal_hero_spline", REPO_ROOT, load_stage=True, build_rigs=True, sync_audio=True)
            sc.frame_set(45)
            assert bpy.ops.ib_studio.cinema_push_spline_live() == {"FINISHED"}
            bpy.ops.ib_studio.cinema_scrub_live()
            step_extra = {"seq": sc.ib_cinema_active_id, "mode": sc.ib_cinema_mode, "markers": len(sc.timeline_markers)}
        elif name == "04_safety_bounds_gizmos":
            sc.ib_cinema_show_safety = True
            cam = bpy.data.objects.get(ops_cine.CAM_NAME)
            cam.location = (0.0, 0.0, 1.2)
            bpy.context.view_layer.update()
            viol = ops_cine.check_camera_safety(sc)
            assert bpy.ops.ib_studio.cinema_clamp_safety() == {"FINISHED"}
            clamped = ops_cine.check_camera_safety(sc)
            sc.frame_set(134)
            sc.ib_cinema_show_safety = True
            bpy.ops.ib_studio.cinema_scrub_live()
            step_extra = {"violFloor": viol["floorViolation"], "clamped": clamped}
        elif name == "05_s2_canyon_boss_turrets":
            sc.ib_cinema_show_safety = False
            ops_cine.load_cinematic_sequence(bpy.context, "s2_boss_reveal", REPO_ROOT, load_stage=True, build_rigs=True, sync_audio=True)
            sc.frame_set(60)
            bpy.ops.ib_studio.cinema_scrub_live()
            tur = bpy.data.objects.get(ops_cine.TURRET_RIG_NAME)
            step_extra = {"seq": sc.ib_cinema_active_id, "hasTurretRig": tur is not None}
        elif name == "06_s3_amazon_mecha_boa_vse":
            ops_cine.load_cinematic_sequence(bpy.context, "s3_boss_reveal", REPO_ROOT, load_stage=True, build_rigs=True, sync_audio=True)
            sc.frame_set(60)
            bpy.ops.ib_studio.cinema_scrub_live()
            boa = bpy.data.objects.get(ops_cine.BOA_RIG_NAME)
            vert_cnt = len([b for b in boa.data.bones if b.name.startswith("Vertebra_")]) if boa else 0
            wl = bpy.data.objects.get(ops_cine.WILDLIFE_NAME)
            se = sc.sequence_editor
            strips = (getattr(se, "strips", None) or getattr(se, "sequences", None)) if se else None
            has_vse = strips.get(ops_cine.VSE_STRIP_NAME) is not None if strips else False
            bpy.ops.ib_studio.cinema_reset_live()
            ops_cine.focus_cinematics_workspace(bpy.context, show_vse=True)
            vse_area = next(
                (a for win in bpy.context.window_manager.windows for a in win.screen.areas if a.type == "SEQUENCE_EDITOR"),
                None,
            )
            step_extra = {"seq": sc.ib_cinema_active_id, "boaVertebrae": vert_cnt, "hasWildlife": wl is not None, "hasVse": has_vse, "vseAreaType": vse_area.type if vse_area else None}
        warm_left = 4
        phase = "WAIT"
        return 0.12
    warm_left -= 1
    if warm_left > 0:
        return 0.12
    snap(os.path.join(WORK_DIR, f"{name}_blender.png"), show_vse=(name == "06_s3_amazon_mecha_boa_vse"))
    with open(os.path.join(WORK_DIR, f"{name}.done"), "w", encoding="utf-8") as fh:
        json.dump(step_extra, fh)
    idx += 1
    phase = "ACT"
    return 0.08

bpy.app.timers.register(run_step, first_interval=0.6)
`;
  fs.writeFileSync(driverPath, py, 'utf8');
}

const readGameScrubMetrics = (session) =>
  session.evalJS(
    '(() => { const g = window.__IRON_BASTION__; const st = g?.studioBridge?.getStats?.() || {}; return { fsm: g?.state?.fsm?.current || null, level: g?.state?.level || 0, stateTime: Number((g?.state?.fsm?.stateTime || 0).toFixed(4)), rxCount: st.rxCount || 0, lastMsgType: st.lastMsgType || null, lastScrub: st.lastCinematicScrub || null }; })()'
  );

function assertScrubLatency(id, g, maxMs = 20) {
  if (!(typeof g.lastScrub?.applyMs === 'number' && g.lastScrub.applyMs < maxMs)) {
    throw new Error(`${id} scrub latency gate failed (>=${maxMs}ms or missing): ${JSON.stringify(g.lastScrub)}`);
  }
}

const SCENARIOS = [
  {
    id: '01_s1_boss_reveal_stage',
    docWebp: 'phase4-01-s1-boss-reveal.webp',
    afterBlenderWait: async (session) => {
      await waitUntil(
        session.evalJS,
        'window.__IRON_BASTION__?.studioBridge?.getStats?.()?.lastCinematicScrub?.frame === 60',
        { label: '01 S1 reveal frame 60 synced', timeoutMs: 12000 }
      );
      return readGameScrubMetrics(session);
    },
    assert: (g, b) => {
      if (b.seq !== 's1_boss_reveal' || b.frame !== 60 || b.markers < 3 || g.lastScrub?.frame !== 60) {
        throw new Error(`01 S1 reveal failed: game=${JSON.stringify(g)} blender=${JSON.stringify(b)}`);
      }
      assertScrubLatency('01_s1_boss_reveal_stage', g);
    },
  },
  {
    id: '02_live_scrub_timeline',
    docWebp: 'phase4-02-live-scrub.webp',
    afterBlenderWait: async (session) => {
      await waitUntil(
        session.evalJS,
        'window.__IRON_BASTION__?.studioBridge?.getStats?.()?.lastCinematicScrub?.frame === 95 && Math.abs((window.__IRON_BASTION__?.state?.fsm?.stateTime || 0) - 95/60) < 0.15',
        { label: 'live scrub frame 95 synced', timeoutMs: 12000 }
      );
      return readGameScrubMetrics(session);
    },
    assert: (g, b) => {
      if (b.frame !== 95 || Math.abs(g.stateTime - 95 / 60) > 0.2) {
        throw new Error(`02 scrub sync failed: game=${JSON.stringify(g)} blender=${JSON.stringify(b)}`);
      }
      assertScrubLatency('02_live_scrub_timeline', g);
    },
  },
  {
    id: '03_spline_keyframes_live',
    docWebp: 'phase4-03-spline-keyframes.webp',
    afterBlenderWait: async (session) => {
      await waitUntil(
        session.evalJS,
        'window.__IRON_BASTION__?.studioBridge?.getStats?.()?.lastCinematicScrub?.sequenceId === "s1_boss_reveal_hero_spline"',
        { label: '03 spline scrub synced', timeoutMs: 12000 }
      );
      const base = await readGameScrubMetrics(session);
      const hasSeq = await session.evalJS(
        'Boolean(window.__IRON_BASTION__?.cinematics?.getCinematicSequenceById?.("s1_boss_reveal_hero_spline"))'
      );
      return { ...base, hasSeq };
    },
    assert: (g, b) => {
      if (!g.hasSeq || b.seq !== 's1_boss_reveal_hero_spline' || b.mode !== 'SPLINE_KEYFRAMES') {
        throw new Error(`03 spline push failed: game=${JSON.stringify(g)} blender=${JSON.stringify(b)}`);
      }
      assertScrubLatency('03_spline_keyframes_live', g, 35);
    },
  },
  {
    id: '04_safety_bounds_gizmos',
    docWebp: 'phase4-04-safety-bounds.webp',
    afterBlenderWait: async (session) => readGameScrubMetrics(session),
    assert: (g, b) => {
      if (
        !b.violFloor ||
        !b.clamped?.ok ||
        b.clamped.floorClearanceM < 2.2 - 1e-2 ||
        b.clamped.shipClearanceM < 7.5 - 1e-2
      ) {
        throw new Error(`04 safety clamp failed: ${JSON.stringify(b)}`);
      }
      assertScrubLatency('04_safety_bounds_gizmos', g);
    },
  },
  {
    id: '05_s2_canyon_boss_turrets',
    docWebp: 'phase4-05-s2-canyon-turrets.webp',
    afterBlenderWait: async (session) => {
      await waitUntil(
        session.evalJS,
        'window.__IRON_BASTION__?.studioBridge?.getStats?.()?.lastCinematicScrub?.sector === 2',
        { label: '05 S2 canyon sector 2 synced', timeoutMs: 12000 }
      );
      return readGameScrubMetrics(session);
    },
    assert: (g, b) => {
      if (b.seq !== 's2_boss_reveal' || !b.hasTurretRig || g.level !== 2) {
        throw new Error(`05 S2 canyon turrets failed: game=${JSON.stringify(g)} blender=${JSON.stringify(b)}`);
      }
      assertScrubLatency('05_s2_canyon_boss_turrets', g);
    },
  },
  {
    id: '06_s3_amazon_mecha_boa_vse',
    docWebp: 'phase4-06-s3-mecha-boa-vse.webp',
    afterBlenderWait: async (session) => {
      await waitUntil(
        session.evalJS,
        'window.__IRON_BASTION__?.studioBridge?.getStats?.()?.lastCinematicScrub?.sector === 3',
        { label: '06 S3 amazon sector 3 synced', timeoutMs: 12000 }
      );
      return readGameScrubMetrics(session);
    },
    assert: (g, b) => {
      if (b.seq !== 's3_boss_reveal' || b.boaVertebrae !== 30 || !b.hasWildlife || !b.hasVse || g.level !== 3) {
        throw new Error(`06 S3 Mecha-Boa/VSE failed: game=${JSON.stringify(g)} blender=${JSON.stringify(b)}`);
      }
      assertScrubLatency('06_s3_amazon_mecha_boa_vse', g);
    },
  },
];

async function runScenario(sc, session, opts) {
  fs.writeFileSync(path.join(CACHE_DIR, `${sc.id}.go`), '1', 'utf8');
  const donePath = path.join(CACHE_DIR, `${sc.id}.done`);
  const blenderPng = path.join(CACHE_DIR, `${sc.id}_blender.png`);
  await waitForFilePredicate(donePath, (p) => fs.statSync(p).size > 2);
  await waitForFilePredicate(blenderPng, isCompletePng);
  const blenderMetrics = JSON.parse(fs.readFileSync(donePath, 'utf8'));
  const gameMetrics = sc.afterBlenderWait ? await sc.afterBlenderWait(session) : {};
  sc.assert?.(gameMetrics, blenderMetrics);
  const gamePngName = `${sc.id}_game.png`;
  const gamePng = path.join(CACHE_DIR, gamePngName);
  await captureScreenshot(session.call, CACHE_DIR, gamePngName);
  assertPngNonBlack(blenderPng);
  assertPngNonBlack(gamePng);
  const splitPng = path.join(opts.outDir, `${sc.id}_split.png`);
  composeSplitScreen(blenderPng, gamePng, splitPng);
  if (opts.docsImgDir && sc.docWebp) {
    exportWebpPlate(splitPng, path.join(opts.docsImgDir, sc.docWebp));
  }
  console.log(
    `[phase4-e2e] ${sc.id} OK | game=${JSON.stringify(gameMetrics)} | blender=${JSON.stringify(blenderMetrics)}`
  );
  return { id: sc.id, splitPng, blenderMetrics, gameMetrics };
}

let teardownPromise = null;
const teardownState = { session: null, blenderProc: null, bridge: null, staticSrv: null, intentionalStop: false };

async function teardownE2E(ctx = teardownState) {
  if (teardownPromise) return teardownPromise;
  ctx.intentionalStop = true;
  teardownPromise = (async () => {
    for (const fn of [
      () => ctx.session?.close?.(),
      async () => {
        if (ctx.blenderProc) {
          ctx.blenderProc.kill?.('SIGTERM');
          await waitProcessExit(ctx.blenderProc, { timeoutMs: 2000, forceSignal: 'SIGKILL' });
        }
      },
      () => killBlenderHard(),
      () => ctx.bridge?.stop?.(),
      async () => {
        if (ctx.staticSrv) {
          ctx.staticSrv.kill('SIGTERM');
          await waitProcessExit(ctx.staticSrv, { timeoutMs: 2000, forceSignal: 'SIGKILL' });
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
    console.log(`[phase4-e2e] Cleanup done | residualBlenderFlatpak=${left}`);
    if (left > 0) process.exitCode = 1;
  })();
  return teardownPromise;
}

export const ISO_BOSS_ENTRIES = [
  {
    id: 'iso_s1_iron_bastion',
    sector: 1,
    presetId: 's1_boss_entry',
    seqId: 's1_boss_reveal',
    bossKey: 'boss',
    frame: 60,
    extraFrames: [25, 110],
  },
  {
    id: 'iso_s2_canyon_goliath',
    sector: 2,
    presetId: 's2_boss_entry',
    seqId: 's2_boss_reveal',
    bossKey: 'canyonBoss',
    frame: 60,
    extraFrames: [25, 110],
  },
  {
    id: 'iso_s3_mecha_boa',
    sector: 3,
    presetId: 's3_boss_entry',
    seqId: 's3_boss_reveal',
    bossKey: 'boaBoss',
    frame: 60,
    extraFrames: [25, 110],
  },
];

function vecDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function projectPointToScreenPct(point, camPos, camTarget, fovDeg, aspect = 16 / 9) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (v) => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const fwd = norm(sub(camTarget, camPos));
  const right = norm(cross(fwd, [0, 1, 0]));
  const up = cross(right, fwd);
  const rel = sub(point, camPos);
  const vx = dot(rel, right);
  const vy = dot(rel, up);
  const vz = dot(rel, fwd);
  if (vz <= 0) throw new Error(`Projected point behind camera (depth=${vz})`);
  const tanHalfV = Math.tan((fovDeg * Math.PI) / 360);
  const tanHalfH = tanHalfV * aspect;
  const ndcX = vx / (vz * tanHalfH);
  const ndcY = vy / (vz * tanHalfV);
  return { uPct: (ndcX * 0.5 + 0.5) * 100, vPct: (0.5 - ndcY * 0.5) * 100, depth: vz };
}

function assertIsoFrameParity(id, frame, blPose, gmPose) {
  const camPosErrM = vecDist(blPose.camPos, gmPose.camPos);
  const fovErrDeg = Math.abs(blPose.fovDeg - gmPose.fovDeg);
  const bossPosErrM = vecDist(blPose.bossWorldPos, gmPose.bossWorldPos);
  const blScr = projectPointToScreenPct(blPose.bossWorldPos, blPose.camPos, blPose.camTarget, blPose.fovDeg);
  const gmScr = projectPointToScreenPct(gmPose.bossWorldPos, gmPose.camPos, gmPose.camTarget, gmPose.fovDeg);
  const uErrPct = Math.abs(blScr.uPct - gmScr.uPct);
  const vErrPct = Math.abs(blScr.vPct - gmScr.vPct);
  const metrics = {
    frame,
    camPosErrM: Number(camPosErrM.toFixed(4)),
    fovErrDeg: Number(fovErrDeg.toFixed(4)),
    bossPosErrM: Number(bossPosErrM.toFixed(4)),
    uBlPct: Number(blScr.uPct.toFixed(2)),
    vBlPct: Number(blScr.vPct.toFixed(2)),
    uGamePct: Number(gmScr.uPct.toFixed(2)),
    vGamePct: Number(gmScr.vPct.toFixed(2)),
    uErrPct: Number(uErrPct.toFixed(3)),
    vErrPct: Number(vErrPct.toFixed(3)),
  };
  if (camPosErrM >= 0.05 || fovErrDeg >= 0.15 || bossPosErrM >= 0.1 || uErrPct >= 0.8 || vErrPct >= 0.8) {
    throw new Error(
      `ISO parity FAIL ${id}@f${frame}: ${JSON.stringify(metrics)} | bl=${JSON.stringify(blPose)} | gm=${JSON.stringify(gmPose)}`
    );
  }
  return metrics;
}

async function readGameBossEntryPose(session, entry, frame) {
  const tick = 180 + frame;
  return session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const clk = g.debugClock;
    g.stopReplay?.();
    g.cinematics?.clearAllCinematicOverrides?.();
    if (g.kin) {
      g.kin.shipPos?.set?.(0, 6.5, 0);
      g.kin.shipPrevPos?.set?.(0, 6.5, 0);
      g.kin.shipVel?.set?.(0, 0, 0);
      g.kin.camPos?.set?.(0, 8.8, 13.5);
      g.kin.camPrevPos?.set?.(0, 8.8, 13.5);
      g.kin.lookPos?.set?.(0, 7.4, -52);
      g.kin.camVel?.set?.(0, 0, 0);
      g.kin.lookVel?.set?.(0, 0, 0);
      g.kin.bank = g.kin.camRoll = g.kin.camRollVel = g.kin.focalVel = 0;
    }
    clk?.loadPreset?.(${JSON.stringify(entry.presetId)}, { startPaused: true, initialTick: ${tick} });
    g.renderCurrentFrame?.();
    const cam = g.camera;
    const boss = g[${JSON.stringify(entry.bossKey)}];
    cam.updateMatrixWorld(true);
    boss?.root?.updateMatrixWorld?.(true);
    const e = cam.matrixWorld.elements;
    const fx = -e[8],
      fy = -e[9],
      fz = -e[10];
    const p = cam.position;
    const targetNode = ${entry.sector} === 3 ? boss?.headGroup : boss?.carrierHull || boss?.root;
    targetNode?.updateMatrixWorld?.(true);
    const be = targetNode?.matrixWorld?.elements;
    const bossWorldPos = be ? [be[12], be[13], be[14]] : [0, 0, -60];
    return {
      frame: ${frame},
      tick: ${tick},
      camPos: [p.x, p.y, p.z],
      camTarget: [p.x + fx * 40, p.y + fy * 40, p.z + fz * 40],
      fovDeg: cam.fov,
      rollRad: g.kin?.camRoll || 0,
      bossWorldPos,
    };
  })()`);
}

async function runIsoBossEntryPair(entry, session, opts) {
  const goPayload = {
    seqId: entry.seqId,
    sector: entry.sector,
    frame: entry.frame,
    extraFrames: entry.extraFrames,
  };
  fs.writeFileSync(path.join(CACHE_DIR, `${entry.id}.go`), JSON.stringify(goPayload), 'utf8');
  const donePath = path.join(CACHE_DIR, `${entry.id}.done`);
  const blenderPng = path.join(CACHE_DIR, `${entry.id}_blender.png`);
  await waitForFilePredicate(donePath, (p) => fs.statSync(p).size > 2);
  await waitForFilePredicate(blenderPng, isCompletePng);
  const blenderResult = JSON.parse(fs.readFileSync(donePath, 'utf8'));

  const extraParity = [];
  for (const f of entry.extraFrames) {
    const gmPose = await readGameBossEntryPose(session, entry, f);
    extraParity.push(assertIsoFrameParity(entry.id, f, blenderResult.posesByFrame[String(f)], gmPose));
  }
  const gamePose = await readGameBossEntryPose(session, entry, entry.frame);
  const heroParity = assertIsoFrameParity(entry.id, entry.frame, blenderResult.heroPose, gamePose);

  const gamePngName = `${entry.id}_game.png`;
  const gamePng = path.join(CACHE_DIR, gamePngName);
  await captureScreenshot(session.call, CACHE_DIR, gamePngName);
  const pairPng = path.join(opts.outDir, `${entry.id}_2view.png`);
  composeSplitScreen(blenderPng, gamePng, pairPng);
  console.log(
    `[phase4-e2e] ${entry.id}_2view OK | f${entry.frame} camErr=${heroParity.camPosErrM}m fovErr=${heroParity.fovErrDeg}deg bossErr=${heroParity.bossPosErrM}m uvErr=(${heroParity.uErrPct}%,${heroParity.vErrPct}%) | extra=${JSON.stringify(extraParity.map((p) => ({ f: p.frame, c: p.camPosErrM, b: p.bossPosErrM, u: p.uErrPct, v: p.vErrPct })))}`
  );
  return { id: entry.id, pairPng, gamePose, blenderPose: blenderResult.heroPose, heroParity, extraParity };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });

  const token = crypto.randomBytes(16).toString('hex');
  const httpPort = await getFreePort();
  const staticSrv = await startStaticServerReady(httpPort, REPO_ROOT, { label: 'phase4-e2e-http' });
  const bridge = createStudioBridgeServer({
    host: '127.0.0.1',
    port: 0,
    repoRoot: REPO_ROOT,
    sessionToken: token,
  });
  const { port: bridgePort } = await bridge.start();
  await waitTcpOpen(bridgePort);

  let session;
  let blenderProc;
  teardownPromise = null;
  Object.assign(teardownState, { session: null, blenderProc: null, bridge, staticSrv, intentionalStop: false });
  const onSignal = (sig) => {
    console.error(`[phase4-e2e] Caught ${sig}, cleaning up...`);
    teardownE2E(teardownState).finally(() => process.exit(1));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const plates = [];
  const consoleErrors = [];

  try {
    const blenderBin = resolveBlenderCmd();
    const stageBlend = path.join(CACHE_DIR, 'cinematics_blank.blend');
    prepareBlankBlend(blenderBin, stageBlend);

    const gameUrl = `http://127.0.0.1:${httpPort}/index.html?studio=1&cinematicStudio=1&studioPort=${bridgePort}&studioToken=${token}&preset=HIGH`;
    session = await openSession(
      gameUrl,
      'PHASE4-E2E',
      { width: 1920, height: 1080, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    teardownState.session = session;
    const pre = await waitForGame(session.evalJS);
    if (!pre?.gameLoaded) throw new Error(`Game failed to load | errors=${JSON.stringify(session.errors)}`);
    await waitUntil(session.evalJS, 'window.__IRON_BASTION__?.studioBridge?.getStats?.()?.connected === true', {
      label: 'game studio ws connected',
      timeoutMs: 25000,
    });
    await session.evalJS('window.__IRON_BASTION__?.stopReplay?.()');

    const driverPy = path.join(CACHE_DIR, 'phase4_driver.py');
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
    teardownState.blenderProc = blenderProc;
    let blenderErr = '';
    blenderProc.stderr.on('data', (d) => (blenderErr += d.toString()));

    for (const sc of SCENARIOS) {
      try {
        plates.push(await runScenario(sc, session, opts));
      } catch (err) {
        const diagGame = await readGameScrubMetrics(session).catch(() => null);
        const diagBridge = await fetch(`http://127.0.0.1:${bridgePort}/health`)
          .then((r) => r.json())
          .catch(() => null);
        console.error(
          `[phase4-e2e] DIAG on ${sc.id} | game=${JSON.stringify(diagGame)} | bridge=${JSON.stringify(diagBridge)} | errors=${JSON.stringify(session.errors)} | blenderErr=${blenderErr.slice(-400)}`
        );
        throw err;
      }
    }

    const isoPairs = [];
    for (const entry of ISO_BOSS_ENTRIES) {
      isoPairs.push(await runIsoBossEntryPair(entry, session, opts));
    }
    const sheetPng = path.join(opts.outDir, 'iso_boss_entries_3x2.png');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        isoPairs[0].pairPng,
        '-i',
        isoPairs[1].pairPng,
        '-i',
        isoPairs[2].pairPng,
        '-filter_complex',
        '[0:v][1:v][2:v]vstack=inputs=3[OUT]',
        '-map',
        '[OUT]',
        '-frames:v',
        '1',
        sheetPng,
      ],
      { stdio: 'pipe' }
    );

    await waitProcessExit(blenderProc, { timeoutMs: 4000, forceSignal: 'SIGTERM' });

    if (Array.isArray(session.errors) && session.errors.length > 0) consoleErrors.push(...session.errors);
    const { mp4Path, videoMeta } = buildWalkthroughMp4(plates, opts.outDir);
    const summary = {
      ok: consoleErrors.length === 0,
      consoleErrors,
      plates,
      isoPairs,
      isoSheetPng: sheetPng,
      mp4Path,
      videoMeta,
      residualBlenderFlatpak: countBlenderFlatpakProcs(),
    };
    fs.writeFileSync(path.join(opts.outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
    console.log(
      `[phase4-e2e] MP4 OK: ${mp4Path} (${videoMeta.width}x${videoMeta.height}, ${videoMeta.durationSec}s, ${videoMeta.codec})`
    );
    if (!videoMeta?.ok || videoMeta.width !== 1920 || videoMeta.height !== 540 || !(videoMeta.durationSec > 1)) {
      throw new Error(`Invalid E2E MP4 metadata: ${JSON.stringify(videoMeta)}`);
    }
    if (consoleErrors.length > 0) throw new Error(`Console errors detected: ${consoleErrors.join('; ')}`);
    if (blenderErr.includes('Traceback')) {
      throw new Error(`Blender Python traceback detected: ${blenderErr.slice(0, 600)}`);
    }
    if (blenderProc && !teardownState.intentionalStop && (blenderProc.exitCode !== 0 || blenderProc.signalCode)) {
      throw new Error(`Blender exited abnormally: code=${blenderProc.exitCode} signal=${blenderProc.signalCode}`);
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await teardownE2E(teardownState);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main()
    .then(() => process.exit(process.exitCode || 0))
    .catch((err) => {
      console.error('[phase4-e2e] FAIL:', err);
      killBlenderHard();
      process.exit(1);
    });
}
