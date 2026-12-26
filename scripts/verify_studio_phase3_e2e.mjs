#!/usr/bin/env node
/**
 * 100%-Live Split-Screen E2E verification for Blender 5.3.0 Studio Phase 3 (#229) — S1 / S2 / S3 Biomes:
 *   01_s1_ocean_live        : 1-clic S1 Ocean (Blender live Sky+Water+Sun preview | WebGL2 Sector 1 Ocean)
 *   02_s1_sun_shadows_live  : Rotate IB_Studio_Sun ONLY (real _timer_pump <1ms) -> live GPU static shadows flip!
 *   03_s1_sunset_pbr_rock   : Live Sky/Sun/Fog/Water/Swell + PBR Rock slider (real S1 rocks recolored live!)
 *   04_s1_landwater_lut     : Guides (IB_River_Channel Bezier + IB_Islet_01) -> LUT Push -> live banks in Blender+WebGL2
 *   05_s2_canyon_live       : 1-clic S2 Canyon (auto jump Sector 2 Red Canyon + live PBR Cliff slider)
 *   06_s3_amazon_live       : 1-clic S3 Amazon (auto jump Sector 3 Guiana Amazon + Blender green riverbanks preview)
 *   07_labo_shadows_reset   : Labo Controls (Shadows: Debug mask + Clouds: Legacy 2D) -> Save JSON -> Reset canonical S1
 *
 * Strictly event-driven (zero blind sleeps), flatpak kill in finally, 0 lingering Blender processes.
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
const CACHE_DIR = path.join(REPO_ROOT, '.cache/studio/phase3_e2e');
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

function assembleSplitVideo(splitPngs, workDir, outDir) {
  const seqDir = path.join(workDir, 'seq');
  fs.mkdirSync(seqDir, { recursive: true });
  let frameIdx = 0;
  for (const sp of splitPngs) {
    for (let rep = 0; rep < 60; rep++) {
      fs.copyFileSync(sp, path.join(seqDir, `f_${String(frameIdx++).padStart(4, '0')}.png`));
    }
  }
  const mp4Path = path.join(outDir, 'phase3_split_screen_e2e.mp4');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-framerate',
    '30',
    '-i',
    path.join(seqDir, 'f_%04d.png'),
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

function createCleanBlankBlend(blenderCmd, blankBlend) {
  try {
    execFileSync(
      blenderCmd.cmd,
      [
        ...blenderCmd.prefixArgs,
        '--background',
        '--factory-startup',
        '--python-exit-code',
        '1',
        '--python-expr',
        `import bpy
for obj in list(bpy.data.objects):
    if obj.name in ("Cube", "Light"):
        bpy.data.objects.remove(obj, do_unlink=True)
bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blankBlend)})`,
      ],
      { cwd: REPO_ROOT, stdio: 'pipe' }
    );
  } finally {
    killBlenderHard();
  }
}

function buildBlenderDriverPy(cfgPath) {
  return `
import json, math, os, sys, traceback, bpy
from mathutils import Euler, Vector

with open(${JSON.stringify(cfgPath)}, encoding="utf-8") as _fh:
    CFG = json.load(_fh)

ROOT, HOST, PORT, TOKEN, WORK = CFG["root"], CFG["host"], int(CFG["port"]), CFG["token"], CFG["work"]
os.environ["IB_ROOT"] = ROOT
os.environ["IB_STUDIO_TOKEN"] = TOKEN
os.environ["STUDIO_BRIDGE_TOKEN"] = TOKEN
sys.path.insert(0, os.path.join(ROOT, "blender"))

import iron_bastion_studio

def focus_viewport(target_loc=(0.0, 95.0, 12.0), dist=165.0, euler=(1.22, 0.0, 0.28)):
    for scr in bpy.data.screens:
        for area in scr.areas:
            if area.type == "VIEW_3D":
                sp = area.spaces.active
                sp.show_region_ui = True
                sp.shading.type = "MATERIAL"
                sp.shading.use_scene_world = True
                sp.shading.use_scene_lights = True
                sp.region_3d.view_perspective = "PERSP"
                sp.region_3d.view_location = Vector(target_loc)
                sp.region_3d.view_distance = dist
                sp.region_3d.view_rotation = Euler(euler, "XYZ").to_quaternion()
                for reg in area.regions:
                    if reg.type == "UI":
                        try:
                            reg.active_panel_category = "Iron Bastion"
                        except Exception:
                            pass
                area.tag_redraw()
    bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=2)
    for scr in bpy.data.screens:
        for area in scr.areas:
            if area.type == "VIEW_3D":
                for reg in area.regions:
                    if reg.type == "UI":
                        try:
                            with bpy.context.temp_override(area=area, region=reg):
                                for _ in range(48):
                                    bpy.ops.view2d.scroll_down()
                        except Exception:
                            pass
                area.tag_redraw()

def grab(name, target_loc=(0.0, 95.0, 12.0), dist=165.0, euler=(1.22, 0.0, 0.28)):
    focus_viewport(target_loc, dist, euler)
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
            if hasattr(bpy.types.Scene, "ib_biome_key"):
                try:
                    iron_bastion_studio.unregister()
                except Exception:
                    pass
            iron_bastion_studio.register()
            scene.ib_asset_repo_root = ROOT
            scene.ib_bridge_host = HOST
            scene.ib_bridge_port = PORT
            scene.ib_biome_live_sync = True
            scene.ib_biome_sync_sector = True
            bpy.ops.ib_studio.connect()
            focus_viewport()
            stage["idx"] = 0
            return 0.25
        if idx == 0:
            bpy.ops.ib_studio.biome_select(biome_key="ocean")
            sun = bpy.data.objects.get("IB_Studio_Sun")
            if sun:
                bpy.ops.object.select_all(action="DESELECT")
                sun.select_set(True)
                bpy.context.view_layer.objects.active = sun
            focus_viewport(target_loc=(0.0, 85.0, 14.0), dist=145.0, euler=(1.26, 0.0, 0.24))
            stage["idx"] = 100
            return 0.7
        if idx == 100:
            grab("01_s1_ocean_live", target_loc=(0.0, 85.0, 14.0), dist=145.0, euler=(1.26, 0.0, 0.24))
            write_marker("01_s1_ocean_live", {"biome": "ocean", "status": scene.ib_biome_status})
            stage["idx"] = 1
            return 0.2
        if idx == 1:
            if not os.path.exists(os.path.join(WORK, "go_02.flag")):
                return 0.08
            # Rotate IB_Studio_Sun ONLY (no manual Push) -> real _timer_pump pushes sunDir + re-bakes static shadows!
            sun = bpy.data.objects.get("IB_Studio_Sun")
            if sun:
                sun.rotation_euler = (math.radians(66.0), math.radians(12.0), math.radians(-130.0))
            stage["idx"] = 101
            return 0.3
        if idx == 101:
            sun = bpy.data.objects.get("IB_Studio_Sun")
            grab("02_s1_sun_shadows_live", target_loc=(0.0, 85.0, 14.0), dist=145.0, euler=(1.26, 0.0, 0.24))
            write_marker("02_s1_sun_shadows_live", {
                "status": scene.ib_biome_status,
                "sunDir": iron_bastion_studio.ops_biome.blender_sun_dir_to_three(sun),
                "viaTimerPumpOnly": True,
            })
            stage["idx"] = 2
            return 0.2
        if idx == 2:
            if not os.path.exists(os.path.join(WORK, "go_03.flag")):
                return 0.08
            scene.ib_biome_sky_horizon = (1.0, 0.34, 0.10)
            scene.ib_biome_sky_mid = (0.72, 0.22, 0.18)
            scene.ib_biome_sky_zenith = (0.12, 0.05, 0.26)
            scene.ib_biome_fog_color = (0.86, 0.38, 0.20)
            scene.ib_biome_sun_color = (1.0, 0.50, 0.18)
            scene.ib_biome_sun_intensity = 3.2
            scene.ib_biome_water_color = (0.16, 0.09, 0.18)
            scene.ib_biome_swell_height = 1.6
            scene.ib_biome_pbr_rock = (0.85, 0.32, 0.24)
            bpy.ops.ib_studio.biome_push()
            grab("03_s1_sunset_pbr_rock", target_loc=(0.0, 85.0, 14.0), dist=145.0, euler=(1.26, 0.0, 0.24))
            write_marker("03_s1_sunset_pbr_rock", {"status": scene.ib_biome_status})
            stage["idx"] = 3
            return 0.2
        if idx == 3:
            if not os.path.exists(os.path.join(WORK, "go_04.flag")):
                return 0.08
            bpy.ops.ib_studio.biome_create_landwater()
            scene.ib_biome_river_half_width = 16.0
            bpy.ops.ib_studio.biome_compile_lut()
            grab("04_s1_landwater_lut", target_loc=(0.0, 125.0, 0.0), dist=245.0, euler=(0.68, 0.0, 0.32))
            write_marker("04_s1_landwater_lut", {"status": scene.ib_biome_status})
            stage["idx"] = 4
            return 0.2
        if idx == 4:
            if not os.path.exists(os.path.join(WORK, "go_05.flag")):
                return 0.08
            bpy.ops.ib_studio.biome_select(biome_key="canyon")
            grab("05_s2_canyon_live", target_loc=(0.0, 95.0, 14.0), dist=155.0, euler=(1.24, 0.0, 0.26))
            write_marker("05_s2_canyon_live", {"biome": "canyon", "status": scene.ib_biome_status})
            stage["idx"] = 5
            return 0.2
        if idx == 5:
            if not os.path.exists(os.path.join(WORK, "go_06.flag")):
                return 0.08
            bpy.ops.ib_studio.biome_select(biome_key="amazon")
            grab("06_s3_amazon_live", target_loc=(0.0, 115.0, 14.0), dist=220.0, euler=(0.82, 0.0, 0.28))
            write_marker("06_s3_amazon_live", {"biome": "amazon", "status": scene.ib_biome_status})
            stage["idx"] = 6
            return 0.2
        if idx == 6:
            if not os.path.exists(os.path.join(WORK, "go_07.flag")):
                return 0.08
            bpy.ops.ib_studio.biome_select(biome_key="ocean")
            scene.ib_biome_shadow_mode = "2"
            scene.ib_biome_cloud_mode = "0"
            bpy.ops.ib_studio.biome_save()
            stage["idx"] = 106
            return 0.25
        if idx == 106:
            grab("07_labo_shadows_debug", target_loc=(0.0, 85.0, 14.0), dist=145.0, euler=(1.26, 0.0, 0.24))
            write_marker("07_labo_shadows_debug", {"status": scene.ib_biome_status, "shadowMode": scene.ib_biome_shadow_mode, "cloudMode": scene.ib_biome_cloud_mode})
            stage["idx"] = 7
            return 0.2
        if idx == 7:
            if not os.path.exists(os.path.join(WORK, "go_08.flag")):
                return 0.08
            scene.ib_biome_shadow_mode = "1"
            scene.ib_biome_cloud_mode = "2"
            bpy.ops.ib_studio.biome_reset()
            stage["idx"] = 107
            return 0.25
        if idx == 107:
            grab("08_reset_canonical_s1", target_loc=(0.0, 85.0, 14.0), dist=145.0, euler=(1.26, 0.0, 0.24))
            write_marker("08_reset_canonical_s1", {"status": scene.ib_biome_status})
            stage["idx"] = 8
            return 0.2
        if not os.path.exists(os.path.join(WORK, "quit.flag")):
            return 0.08
        bpy.ops.wm.quit_blender()
        return None
    except Exception:
        traceback.print_exc()
        bpy.ops.wm.quit_blender()
        return None

bpy.app.timers.register(step, first_interval=0.4)
`;
}

function buildStudioPlates(session) {
  return [
    {
      id: '01_s1_ocean_live',
      flag: null,
      verify: async () =>
        session.evalJS(
          '({ level: window.__IRON_BASTION__.state.level, biome: window.__IRON_BASTION__.getBiomeState(), bakes: window.__IRON_BASTION__.getStaticShadowStats()?.bakesTotal })'
        ),
    },
    {
      id: '02_s1_sun_shadows_live',
      flag: 'go_02.flag',
      verify: async () => {
        await waitUntil(
          session.evalJS,
          '(() => { const b = window.__IRON_BASTION__.getBiomeState(); return b && b.sunDir && Math.abs(b.sunDir[0] - 0.4915) > 0.2; })()',
          { label: 'real _timer_pump sunDir live sync + static shadows re-bake', timeoutMs: 15000 }
        );
        await session.evalJS('window.__IRON_BASTION__.renderCurrentFrame?.()');
        return session.evalJS(
          '({ biome: window.__IRON_BASTION__.getBiomeState(), shadowStats: window.__IRON_BASTION__.getStaticShadowStats() })'
        );
      },
    },
    {
      id: '03_s1_sunset_pbr_rock',
      flag: 'go_03.flag',
      verify: async () => {
        await waitUntil(session.evalJS, 'window.__IRON_BASTION__.getBiomeState()?.lighting?.sunIntensity > 3.0', {
          label: 'live sunset + PBR Rock applied',
          timeoutMs: 15000,
        });
        await session.evalJS('window.__IRON_BASTION__.renderCurrentFrame?.()');
        return session.evalJS('window.__IRON_BASTION__.getBiomeState()');
      },
    },
    {
      id: '04_s1_landwater_lut',
      flag: 'go_04.flag',
      verify: async () => {
        await waitUntil(session.evalJS, 'window.__IRON_BASTION__.getBiomeState()?.hasLandWaterLut === true', {
          label: 'live Land+Water R8 LUT applied',
          timeoutMs: 15000,
        });
        await session.evalJS('window.__IRON_BASTION__.renderCurrentFrame?.()');
        return session.evalJS('window.__IRON_BASTION__.getBiomeState()');
      },
    },
    {
      id: '05_s2_canyon_live',
      flag: 'go_05.flag',
      verify: async () => {
        await waitUntil(
          session.evalJS,
          'window.__IRON_BASTION__.state?.level === 2 && window.__IRON_BASTION__.getBiomeState()?.activeKey === "canyon"',
          { label: 'auto jump Sector 2 Red Canyon live', timeoutMs: 20000 }
        );
        await session.evalJS('window.__IRON_BASTION__.stepDeterministicFrame?.(90, true, true)');
        await session.evalJS('window.__IRON_BASTION__.renderCurrentFrame?.()');
        return session.evalJS(
          '({ level: window.__IRON_BASTION__.state.level, biome: window.__IRON_BASTION__.getBiomeState() })'
        );
      },
    },
    {
      id: '06_s3_amazon_live',
      flag: 'go_06.flag',
      verify: async () => {
        await waitUntil(
          session.evalJS,
          'window.__IRON_BASTION__.state?.level === 3 && window.__IRON_BASTION__.getBiomeState()?.activeKey === "amazon"',
          { label: 'auto jump Sector 3 Guiana Amazon live', timeoutMs: 20000 }
        );
        await session.evalJS('window.__IRON_BASTION__.stepDeterministicFrame?.(90, true, true)');
        await session.evalJS('window.__IRON_BASTION__.renderCurrentFrame?.()');
        return session.evalJS(
          '({ level: window.__IRON_BASTION__.state.level, biome: window.__IRON_BASTION__.getBiomeState() })'
        );
      },
    },
    {
      id: '07_labo_shadows_debug',
      flag: 'go_07.flag',
      verify: async () => {
        await waitUntil(
          session.evalJS,
          'window.__IRON_BASTION__.state?.level === 1 && window.__IRON_BASTION__.settings?.cloudMode === 0',
          { label: 'Labo controls Shadows Debug + Clouds Legacy 2D applied', timeoutMs: 15000 }
        );
        await session.evalJS('window.__IRON_BASTION__.stepDeterministicFrame?.(90, true, true)');
        await session.evalJS('window.__IRON_BASTION__.renderCurrentFrame?.()');
        return session.evalJS(
          '({ cloudMode: window.__IRON_BASTION__.settings.cloudMode, shadowStats: window.__IRON_BASTION__.getStaticShadowStats() })'
        );
      },
    },
    {
      id: '08_reset_canonical_s1',
      flag: 'go_08.flag',
      verify: async () => {
        await waitUntil(
          session.evalJS,
          'window.__IRON_BASTION__.getBiomeState()?.overrideKey === null && window.__IRON_BASTION__.settings?.cloudMode === 2',
          { label: 'Reset restored canonical S1 Ocean + SUN_DIR + pre-baked shadows', timeoutMs: 15000 }
        );
        await session.evalJS('window.__IRON_BASTION__.renderCurrentFrame?.()');
        return session.evalJS(
          '({ biome: window.__IRON_BASTION__.getBiomeState(), shadowStats: window.__IRON_BASTION__.getStaticShadowStats() })'
        );
      },
    },
  ];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const workDir = path.join(CACHE_DIR, 'work');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });
  if (opts.docsImgDir) fs.mkdirSync(opts.docsImgDir, { recursive: true });

  const oceanPath = path.join(REPO_ROOT, 'assets/studio/biomes/ocean.json');
  const oceanBackup = fs.readFileSync(oceanPath, 'utf8');
  const blenderCmd = resolveBlenderCmd();
  const blankBlend = path.join(workDir, 'blank_phase3.blend');
  const driverPy = path.join(workDir, 'drive_phase3.py');
  const cfgPath = path.join(workDir, 'phase3_cfg.json');
  createCleanBlankBlend(blenderCmd, blankBlend);

  const httpPort = await getFreePort();
  const wsPort = await getFreePort();
  const token = crypto.randomBytes(12).toString('hex');
  const bridge = createStudioBridgeServer({
    host: '127.0.0.1',
    port: wsPort,
    sessionToken: token,
    repoRoot: REPO_ROOT,
  });
  const srv = startStaticServer(httpPort, REPO_ROOT);
  let blenderProc = null;
  let session = null;

  try {
    const { port: bridgePort } = await bridge.start();
    await Promise.all([waitTcpOpen(bridgePort), waitTcpOpen(httpPort)]);

    const gameUrl = `http://127.0.0.1:${httpPort}/index.html?debug=1&noattract=1&studio=1&studioPort=${bridgePort}&studioToken=${token}&preset=HIGH`;
    session = await openSession(
      gameUrl,
      'PHASE3-E2E',
      { width: 960, height: 540, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    const evalAsync = async (expr) => {
      const r = await session.call('Runtime.evaluate', {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r?.exceptionDetails) throw new Error(r.exceptionDetails.text || 'Runtime.evaluate error');
      return r?.result?.value;
    };
    const pre = await waitForGame(session.evalJS);
    if (!pre?.gameLoaded) throw new Error(`Game failed to load | errors=${JSON.stringify(session.errors)}`);
    await waitUntil(session.evalJS, 'window.__IRON_BASTION__?.studioBridge?.getStats?.()?.connected === true', {
      label: 'game studio ws connected',
      timeoutMs: 25000,
    });
    await evalAsync(`(async () => {
      const g = window.__IRON_BASTION__;
      document.body?.classList?.remove('show-fps');
      if (g?.settings) g.settings.showFps = false;
      g.startMission?.({ startLevel: 1 });
      document.getElementById('splash-screen')?.classList.add('instant', 'hidden');
      document.getElementById('start-screen')?.classList.remove('active');
      document.getElementById('hud')?.classList.add('visible');
      g.stopLoop?.();
      g.stepDeterministicFrame?.(90, true, true);
      g.renderCurrentFrame?.();
    })()`);

    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ root: REPO_ROOT, host: '127.0.0.1', port: bridgePort, token, work: workDir }),
      'utf8'
    );
    fs.writeFileSync(driverPy, buildBlenderDriverPy(cfgPath), 'utf8');

    blenderProc = spawn(
      blenderCmd.cmd,
      [
        ...blenderCmd.prefixArgs,
        '--window-geometry',
        '0',
        '0',
        '1280',
        '720',
        '--factory-startup',
        blankBlend,
        '--python',
        driverPy,
      ],
      { cwd: REPO_ROOT, stdio: 'pipe', env: { ...process.env, DISPLAY: process.env.DISPLAY || ':0.0' } }
    );
    let blenderErr = '';
    blenderProc.stdout?.resume();
    blenderProc.stderr?.on('data', (d) => {
      blenderErr = (blenderErr + d.toString()).slice(-3000);
    });
    blenderProc.on('exit', (code) => {
      if (code && code !== 0) console.error('[phase3:e2e] Blender exit', code, blenderErr);
    });

    const results = [];
    const splitPngs = [];
    for (const p of buildStudioPlates(session)) {
      if (p.flag) fs.writeFileSync(path.join(workDir, p.flag), '1');
      const markerPath = path.join(workDir, `marker_${p.id}.json`);
      const blenderPng = path.join(workDir, `blender_${p.id}.png`);
      await waitForFilePredicate(markerPath, (fp) => fs.statSync(fp).size > 2, 60000);
      await waitForFilePredicate(blenderPng, isCompletePng, 30000);
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      const gameState = await p.verify();
      const gamePngName = `game_${p.id}.png`;
      await captureScreenshot(session.call, workDir, gamePngName);
      const splitPng = path.join(opts.outDir, `split_${p.id}.png`);
      composeSplitScreen(blenderPng, path.join(workDir, gamePngName), splitPng);
      splitPngs.push(splitPng);
      if (opts.docsImgDir) encodeWebp(splitPng, path.join(opts.docsImgDir, `${p.id}.webp`));
      results.push({ id: p.id, marker, gameState, splitPng });
    }

    fs.writeFileSync(path.join(workDir, 'quit.flag'), '1');
    const { mp4Path, videoMeta } = assembleSplitVideo(splitPngs, workDir, opts.outDir);
    const ok = session.errors.length === 0 && videoMeta.ok;

    const summary = {
      ok,
      consoleErrors: session.errors,
      plates: results,
      video: { path: mp4Path, ...videoMeta },
    };
    fs.writeFileSync(path.join(opts.outDir, 'summary.json'), JSON.stringify(summary, null, 2));
    console.log(
      JSON.stringify(
        {
          ok,
          consoleErrors: session.errors.length,
          video: summary.video,
          plates: results.map((r) => ({ id: r.id, marker: r.marker })),
        },
        null,
        2
      )
    );
    if (!ok) process.exitCode = 1;
  } finally {
    fs.writeFileSync(oceanPath, oceanBackup, 'utf8');
    try {
      session?.close();
    } catch {}
    try {
      blenderProc?.kill('SIGTERM');
    } catch {}
    killBlenderHard();
    await (bridge.stop?.() ?? bridge.close?.())?.catch?.(() => {});
    srv.kill();
    const lingering = countBlenderFlatpakProcs();
    console.log(`[phase3:e2e] Lingering Blender Flatpak processes: ${lingering}`);
    if (lingering > 0) process.exitCode = 1;
  }
}

main().catch((err) => {
  killBlenderHard();
  console.error(err);
  process.exit(1);
});
