#!/usr/bin/env node
/**
 * Formal WebGL2 S2 Canyon POM / LOD temporal POP probe (`task probe:pom-lod`).
 * Captures 36 consecutive frames (step=2 ticks = 30fps effective over 1.2s) in S2 corridor,
 * across mobile (904x406 BALANCED & Redmi ULTRA custom) and desktop 1080p (HIGH & ULTRA),
 * computes temporal cliff-ROI luminance deltas, builds H.264 MP4 + contact strip,
 * and optionally builds tri-part A/B comparison videos/plates (`--compare-dir`).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';
import { detectAdbSerial, openAndroidSession, startServeSh as startLanServeSh } from './lib/adb_cdp.mjs';
import { probeVideoMetadata, startAndroidScreenrecord } from './lib/screencast.mjs';

const PRESET_DEFS = {
  mobile_balanced: {
    viewport: { width: 904, height: 406, mobile: true, touch: true, dpr: 1 },
    query: 'noattract=1&shaderDebug=1&gpuProfile=TBDR_MOBILE',
    settings: { preset: 'BALANCED', pomMode: 1, resScale: 100, dprCap: '1.0' },
  },
  mobile_redmi_ultra: {
    viewport: { width: 904, height: 406, mobile: true, touch: true, dpr: 2.7 },
    query: 'noattract=1&shaderDebug=1&gpuProfile=TBDR_MOBILE',
    settings: {
      preset: 'ULTRA',
      pomMode: 1,
      resScale: 125,
      dprCap: '1.75',
      msaa: 4,
      fxaa: false,
      aoMode: 2,
      giMode: 2,
      giQuality: 2,
    },
  },
  desktop_high: {
    viewport: { width: 1920, height: 1080, mobile: false, touch: false, dpr: 1 },
    query: 'noattract=1&shaderDebug=1',
    settings: { preset: 'HIGH', pomMode: 1 },
  },
  desktop_ultra: {
    viewport: { width: 1920, height: 1080, mobile: false, touch: false, dpr: 1 },
    query: 'noattract=1&shaderDebug=1',
    settings: { preset: 'ULTRA', pomMode: 1 },
  },
};

async function evalAsync(call, expression) {
  const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res?.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
  }
  return res?.result?.value;
}

const VALUE_FLAGS = {
  '--out-dir': (o, v) => (o.outDir = v),
  '--replay': (o, v) => (o.replay = v),
  '--start-tick': (o, v) => (o.startTick = Number(v)),
  '--frames': (o, v) => (o.frames = Number(v)),
  '--step': (o, v) => (o.step = Number(v)),
  '--profiles': (o, v) => (o.profiles = v.split(',').filter(Boolean)),
  '--compare-dir': (o, v) => (o.compareDir = v),
  '--serial': (o, v) => (o.serial = v),
  '--port': (o, v) => (o.port = Number(v)),
  '--duration-sec': (o, v) => (o.durationSec = Number(v)),
  '--adb-presets': (o, v) => (o.adbPresets = v.split(',').filter(Boolean)),
  '--video-name': (o, v) => (o.videoName = v),
  '--serve-cwd': (o, v) => (o.serveCwd = v),
};

function parseArgs(argv) {
  const opts = {
    outDir: process.env.OUT_DIR || '/tmp/ib-pom-lod-probe',
    replay: 'replays/campaign.ibr2',
    startTick: 5160,
    frames: 36,
    step: 2,
    profiles: ['mobile_balanced', 'mobile_redmi_ultra', 'desktop_high', 'desktop_ultra'],
    compareDir: null,
    adb: false,
    serial: null,
    port: Number(process.env.PORT || 0),
    durationSec: 10,
    adbPresets: ['redmi_ultra_custom'],
    videoName: 'redmi_s2.mp4',
    serveCwd: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--adb') opts.adb = true;
    else if (VALUE_FLAGS[a] && argv[i + 1]) VALUE_FLAGS[a](opts, argv[++i]);
  }
  return opts;
}

async function startServeSh(port, cwd = process.cwd()) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore', cwd });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {}
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed on port ${port}`);
}

function readPngRgb(pngPath) {
  const raw = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', pngPath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    {
      maxBuffer: 64 * 1024 * 1024,
    }
  );
  const dim = execFileSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', pngPath],
    { encoding: 'utf8' }
  )
    .trim()
    .split(',')
    .map(Number);
  return { rgb: raw, w: dim[0], h: dim[1] };
}

function percentile99FromHist(hist, count) {
  const target99 = Math.floor(count * 0.99);
  let acc = 0;
  for (let k = 0; k < 256; k++) {
    acc += hist[k];
    if (acc >= target99) return k;
  }
  return 0;
}

function computePairLuminanceStats(a, b, w, roi) {
  const hist = new Uint32Array(256);
  let maxD = 0;
  let sumD = 0;
  let count = 0;
  for (let y = roi.y0; y < roi.y1; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (x >= roi.xLeftMax && x < roi.xRightMin) continue;
      const o = (row + x) * 3;
      const la = 0.2126 * a[o] + 0.7152 * a[o + 1] + 0.0722 * a[o + 2];
      const lb = 0.2126 * b[o] + 0.7152 * b[o + 1] + 0.0722 * b[o + 2];
      const d = Math.abs(lb - la);
      hist[Math.min(255, Math.round(d))]++;
      if (d > maxD) maxD = d;
      sumD += d;
      count++;
    }
  }
  return {
    maxDeltaL: +maxD.toFixed(2),
    p99DeltaL: percentile99FromHist(hist, count),
    meanDeltaL: +(sumD / count).toFixed(3),
  };
}

function analyzeFrameSequence(framePaths) {
  const frames = framePaths.map(readPngRgb);
  const { w, h } = frames[0];
  const roi = {
    y0: Math.floor(h * 0.16),
    y1: Math.floor(h * 0.84),
    xLeftMax: Math.floor(w * 0.36),
    xRightMin: Math.floor(w * 0.64),
  };
  const transitions = [];
  for (let i = 0; i < frames.length - 1; i++) {
    transitions.push({
      pair: `${i}->${i + 1}`,
      ...computePairLuminanceStats(frames[i].rgb, frames[i + 1].rgb, w, roi),
    });
  }
  const p99s = transitions.map((t) => t.p99DeltaL).sort((a, b) => a - b);
  const medP99 = p99s[Math.floor(p99s.length / 2)] || 0;
  const maxDeltaL = Math.max(...transitions.map((t) => t.maxDeltaL));
  const p99DeltaL = Math.max(...p99s);
  const spikeThresh = Math.max(12, medP99 * 1.4 + 4);
  const popSpikeFrames = transitions.filter((t) => t.p99DeltaL > spikeThresh).map((t) => t.pair);
  return {
    w,
    h,
    maxDeltaL,
    p99DeltaL,
    medianP99DeltaL: medP99,
    spikeThresh: +spikeThresh.toFixed(1),
    popSpikeCount: popSpikeFrames.length,
    popSpikeFrames,
    transitions,
  };
}

function buildStripAndMp4(profDir, outMp4, outStrip, fps = 15) {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-framerate',
      String(fps),
      '-i',
      path.join(profDir, 'f_%02d.png'),
      '-vf',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outMp4,
    ],
    { stdio: 'pipe', timeout: 60000 }
  );
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      path.join(profDir, 'f_%02d.png'),
      '-vf',
      'select=not(mod(n\\,4)),scale=452:-1,tile=3x3',
      '-frames:v',
      '1',
      outStrip,
    ],
    { stdio: 'pipe', timeout: 30000 }
  );
}

async function setupS2CutAndHydrate(call, opts, prof) {
  const settingsJson = JSON.stringify(prof.settings);
  const res = await evalAsync(
    call,
    `(async () => {
    const g = window.__IRON_BASTION__;
    const applyProf = () => {
      if (g.settingsStore?.applyPreset && ${JSON.stringify(prof.settings.preset)}) {
        g.settingsStore.applyPreset(${JSON.stringify(prof.settings.preset)});
      }
      Object.assign(g.settings, ${settingsJson});
      g.applySettings(true);
    };
    applyProf();
    g.startMission({ startLevel: 2, jumpToBoss: false });
    const endTick = ${opts.startTick + Math.max(opts.frames * opts.step + 120, opts.adb ? Math.ceil((opts.durationSec || 10) * 60) + 180 : 120)};
    await g.playReplayCut(${JSON.stringify(opts.replay)}, { startTick: ${opts.startTick}, endTick, loop: false });
    g.stopLoop();
    applyProf();
    g.state.invulnTimer = 9999;
    await g.whenBakedAoReady?.({ timeoutMs: 12000, instant: true }).catch(() => {});
    const findRockMat = () => {
      const list = g.canyonSceneryList?.instancedMeshes || [];
      for (const ch of list) {
        if (ch?.material?.userData?.reliefScaleUniform && (ch.userData?.aoAtlasId === 's2_canyon_cliff' || ch.geometry?.userData?.aoAtlasId === 's2_canyon_cliff')) {
          return ch.material;
        }
      }
      return list.find((ch) => ch?.material?.userData?.reliefScaleUniform)?.material || null;
    };
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const m = findRockMat();
      if (m?.map?.image && (m.map.image.naturalWidth || m.map.image.width || 0) > 0) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    g.stepDeterministicFrame(1, true);
    const m = findRockMat();
    const img = m?.map?.image;
    const cv = g.renderer?.domElement;
    return {
      level: g.state.level,
      fsm: g.getFsmState?.(),
      simTime: +g.state.simTime.toFixed(2),
      canvas: cv ? { w: cv.width, h: cv.height } : null,
      internalSize: g.postfx?.getInternalSize?.() || null,
      gpuProfile: g.getGpuProfile?.()?.id || null,
      settings: { preset: g.settings.preset, pomMode: g.settings.pomMode, resScale: g.settings.resScale, dprCap: g.settings.dprCap, msaa: g.settings.msaa, aoMode: g.settings.aoMode, giMode: g.settings.giMode },
      canyonRockMat: m ? {
        useRelief: Boolean(m.defines?.USE_RELIEF),
        reliefScale: m.userData?.reliefScaleUniform?.value ?? null,
        reliefScaleMult: m.userData?.reliefScaleMultUniform?.value ?? null,
        mapW: img ? (img.naturalWidth || img.width || 0) : 0,
        mapH: img ? (img.naturalHeight || img.height || 0) : 0,
        mapSrc: img?.src || null,
        anisotropy: m.map?.anisotropy ?? null,
        bakedAoWeight: m.userData?.bakedAoUniforms?.uBakedAoWeight?.value ?? null,
        bakedAoName: m.userData?.bakedAoUniforms?.uBakedAoMap?.value?.name ?? null,
      } : null,
    };
  })()`
  );
  return res;
}

async function runDesktopProfile(port, profName, opts) {
  const prof = PRESET_DEFS[profName];
  if (!prof) throw new Error(`Unknown profile: ${profName}`);
  const url = `http://127.0.0.1:${port}/index.html?${prof.query}`;
  const profDir = path.join(opts.outDir, profName);
  fs.mkdirSync(profDir, { recursive: true });
  const session = await openSession(url, `pom-lod-${profName}`, prof.viewport);
  try {
    if (prof.viewport.dpr && prof.viewport.dpr !== 1) {
      await session.call('Emulation.setDeviceMetricsOverride', {
        width: prof.viewport.width,
        height: prof.viewport.height,
        deviceScaleFactor: prof.viewport.dpr,
        mobile: Boolean(prof.viewport.mobile),
      });
    }
    await waitForGame(session.evalJS);
    const meta = await setupS2CutAndHydrate(session.call, opts, prof);
    await waitFrames(session.call, 3);
    const framePaths = [];
    for (let i = 0; i < opts.frames; i++) {
      if (i > 0)
        await evalAsync(session.call, `window.__IRON_BASTION__.stepDeterministicFrame(${opts.step}, true)`);
      else await evalAsync(session.call, 'window.__IRON_BASTION__.postfx.render()');
      await waitFrames(session.call, 1);
      framePaths.push(await captureScreenshot(session.call, profDir, `f_${String(i).padStart(2, '0')}.png`));
    }
    const temporal = analyzeFrameSequence(framePaths);
    const mp4Path = path.join(opts.outDir, `${profName}.mp4`);
    const stripPath = path.join(opts.outDir, `${profName}_strip.png`);
    const fps = Math.max(1, Math.round(60 / opts.step));
    buildStripAndMp4(profDir, mp4Path, stripPath, fps);
    return {
      profile: profName,
      meta,
      temporal: { ...temporal, transitions: undefined },
      mp4: probeVideoMetadata(mp4Path),
      stripPath,
      errors: session.errors,
    };
  } finally {
    await session.close();
  }
}

function buildCompareArtifacts(beforeDir, afterDir, profileName, fps = 30) {
  const bDir = path.join(beforeDir, profileName);
  const aDir = path.join(afterDir, profileName);
  if (!fs.existsSync(bDir) || !fs.existsSync(aDir)) return null;
  const outMp4 = path.join(afterDir, 's2_pom_lod_ab.mp4');
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-framerate',
      String(fps),
      '-i',
      path.join(bDir, 'f_%02d.png'),
      '-framerate',
      String(fps),
      '-i',
      path.join(aDir, 'f_%02d.png'),
      '-filter_complex',
      "[0:v][1:v]blend=all_expr='min(255,abs(A-B)*4)'[diff];[0:v][1:v][diff]hstack=inputs=3,scale=trunc(iw/2)*2:trunc(ih/2)*2[v]",
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outMp4,
    ],
    { stdio: 'pipe', timeout: 60000 }
  );
  return { outMp4, video: probeVideoMetadata(outMp4) };
}

function buildComparePlate(beforePng, afterPng, outPng) {
  if (!fs.existsSync(beforePng) || !fs.existsSync(afterPng)) return null;
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      beforePng,
      '-i',
      afterPng,
      '-filter_complex',
      "[0:v][1:v]blend=all_expr='min(255,abs(A-B)*4)'[diff];[0:v][1:v][diff]hstack=inputs=3",
      '-frames:v',
      '1',
      outPng,
    ],
    { stdio: 'pipe', timeout: 30000 }
  );
  return outPng;
}

const ADB_PRESET_MAP = {
  redmi_high: { preset: 'HIGH', pomMode: 1 },
  redmi_ultra_custom: {
    preset: 'ULTRA',
    pomMode: 1,
    resScale: 125,
    dprCap: '1.75',
    msaa: 4,
    fxaa: false,
    aoMode: 2,
    giMode: 2,
    giQuality: 2,
  },
  redmi_balanced: { preset: 'BALANCED', pomMode: 1 },
};

async function runAdbS2Screencast(opts) {
  const serial = detectAdbSerial(opts.serial);
  const httpPort = opts.port || (await getFreePort());
  const browser = process.env.ANDROID_BROWSER || 'com.brave.browser';
  const serveProc = opts.serveCwd ? await startServeSh(httpPort, opts.serveCwd) : await startLanServeSh(httpPort);
  let session = null;
  let rec = null;
  const outMp4 = path.join(opts.outDir, opts.videoName || 'redmi_s2.mp4');
  const durMs = Math.max(1500, Math.round((opts.durationSec || 10) * 1000));
  try {
    session = await openAndroidSession({
      serial,
      browser,
      httpPort,
      query: 'noattract=1&shaderDebug=1',
      wakeDisplay: true,
    });
    await waitForGame(session.evalJS);
    fs.mkdirSync(opts.outDir, { recursive: true });
    const runs = [];
    const selected = (opts.adbPresets || ['redmi_ultra_custom']).filter((k) => ADB_PRESET_MAP[k]);
    const limitSec = Math.min(180, Math.ceil((selected.length * (durMs + 6000)) / 1000) + 10);
    rec = startAndroidScreenrecord({ serial, outPath: outMp4, timeLimitSec: limitSec, bitRate: 14000000 });
    for (const tag of selected) {
      const meta = await setupS2CutAndHydrate(session.call, opts, { settings: ADB_PRESET_MAP[tag] });
      await evalAsync(session.call, 'window.__IRON_BASTION__.startLoop()');
      await sleep(durMs);
      const endMeta = await evalAsync(
        session.call,
        `(() => { const g = window.__IRON_BASTION__; const ls = g.getLoopStats?.(); return { simTime: +g.state.simTime.toFixed(2), fps: ls?.fps ?? null, frameMs: ls?.frameMs ?? null }; })()`
      );
      await evalAsync(session.call, 'window.__IRON_BASTION__.stopLoop()');
      await captureScreenshot(session.call, opts.outDir, `${tag}_s2.png`);
      runs.push({ tag, meta, endMeta });
    }
    const video = await rec.stop();
    rec = null;
    return { serial, browser, outMp4, video, runs };
  } finally {
    if (rec) await rec.stop().catch(() => {});
    if (session) await session.close().catch(() => {});
    serveProc.kill();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.outDir, { recursive: true });
  if (opts.adb) {
    const adbRes = await runAdbS2Screencast(opts);
    console.log(JSON.stringify(adbRes, null, 2));
    return;
  }
  const port = opts.port || (await getFreePort());
  const srv = await startServeSh(port, opts.serveCwd || process.cwd());
  const results = [];
  try {
    for (const p of opts.profiles) {
      results.push(await runDesktopProfile(port, p, opts));
    }
    let compare = null;
    if (opts.compareDir) {
      const fps = Math.max(1, Math.round(60 / opts.step));
      compare = {
        mp4: buildCompareArtifacts(opts.compareDir, opts.outDir, 'mobile_redmi_ultra', fps),
        plates: {
          mobile: buildComparePlate(
            path.join(opts.compareDir, 'mobile_balanced', 'f_18.png'),
            path.join(opts.outDir, 'mobile_balanced', 'f_18.png'),
            path.join(opts.outDir, 'ab_s2_mobile.png')
          ),
          high: buildComparePlate(
            path.join(opts.compareDir, 'desktop_high', 'f_18.png'),
            path.join(opts.outDir, 'desktop_high', 'f_18.png'),
            path.join(opts.outDir, 'ab_s2_high.png')
          ),
          ultra: buildComparePlate(
            path.join(opts.compareDir, 'desktop_ultra', 'f_18.png'),
            path.join(opts.outDir, 'desktop_ultra', 'f_18.png'),
            path.join(opts.outDir, 'ab_s2_ultra.png')
          ),
        },
      };
    }
    const report = {
      outDir: opts.outDir,
      replay: opts.replay,
      startTick: opts.startTick,
      frames: opts.frames,
      step: opts.step,
      results,
      compare,
    };
    fs.writeFileSync(path.join(opts.outDir, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err?.stack || err?.message || String(err));
  process.exit(1);
});
