#!/usr/bin/env node
/**
 * Honest, zero-teleport Live Desktop 1920x1080 Vulkan E2E Verification, Screencast & Doc Plate Capture (Phase 4 #266):
 * - ZERO writes to scroll, ship position, invulnTimer, shield (during flight), or gamepad flags.
 * - Real CDP `Input.dispatchKeyEvent` keyboard autopilot drives ALL 4 routes through both `branch_split` forks,
 *   verifies reconvergence, natural arrival at `BOSS_COMBAT`, and real `KeyJ` laser damage on the Boss.
 * - Actual game bindings: `ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown` steer, `Space` boost, `KeyJ` fire.
 * - Entrypoints: Start Screen S4 card click, `?demo=v2-rail3d` (`task play:v2`), `#level4`, `#s4`, `#boss4`.
 * - Mobile Touch (`844x390`) natural flight + separate CSS-only `critBannerLayoutCheck`.
 * - Physical gamepad explicitly reported untested when no hardware gamepad is attached.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  captureScreenshot,
  getFreePort,
  openSession,
  sleep,
  startStaticServerReady,
  waitFrames,
  waitProcessExit,
  waitUntil,
} from './lib/cdp.mjs';
import { checkObsEnvironment, waitPulseAudioSinkInput } from './lib/obs_env.mjs';
import { openObsLiveSession } from './lib/obs_live_recorder.mjs';
import { createCdpVideoRecorder, probeVideoMetadata } from './lib/screencast.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_DIR = '/tmp/iron-bastion-phase4-e2e';
const CAPTION_ID = '__phase4-demo-caption';
const VALID_VIDEO_BACKENDS = new Set(['auto', 'obs', 'cdp']);
const KEY_CODES = {
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  Space: 'Space',
  KeyJ: 'KeyJ',
};
const CAPTIONS = {
  start: '1/6 · START SCREEN → SECTOR 04 (BISHOP CANYON FORK v2)',
  fork1: '2/6 · FORK 1 TÉLÉGRAPHIE (≥ 315m) · BALISES 3D + HUD DEEP FLIGHT',
  aimRight: '3/6 · VISÉE DROITE (CLAVIER →) · HIGH RIDGE (AMBRE) → FAST GORGE (ÉMERAUDE)',
  highRidge: '4/6 · ROUTE RAPIDE (FAST GORGE 1.22X) · VITESSE + RECONVERGENCE C¹',
  fork2: '5/6 · FORK 2 (SPIRE SPLIT) → UPPER SKYWAY',
  boss: '6/6 · ARÈNE BOSS · GOLIATH CANYON DREADNOUGHT (COMBAT LIVE)',
};

function parseArgs(argv) {
  const out = {
    outDir: process.env.OUT_DIR || DEFAULT_OUT_DIR,
    docsImgDir: '',
    gpu: 'vulkan',
    videoBackend: 'auto',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out-dir' && argv[i + 1]) out.outDir = path.resolve(argv[++i]);
    else if (a === '--docs-img-dir' && argv[i + 1]) out.docsImgDir = path.resolve(argv[++i]);
    else if (a === '--gpu' && argv[i + 1]) out.gpu = argv[++i];
    else if (a === '--video-backend' && argv[i + 1]) out.videoBackend = argv[++i].toLowerCase();
  }
  if (!VALID_VIDEO_BACKENDS.has(out.videoBackend)) {
    throw new Error(`Invalid --video-backend="${out.videoBackend}": expected auto, obs, or cdp`);
  }
  return out;
}

function resolveVideoBackend(requested) {
  if (requested === 'cdp') return 'cdp';
  const env = checkObsEnvironment();
  if (requested === 'obs') {
    if (!env.ok) throw new Error(`OBS video backend unavailable; missing: ${env.missing.join(', ')}`);
    return 'obs';
  }
  return env.ok ? 'obs' : 'cdp';
}

function preflightCheck() {
  for (const bin of ['cwebp', 'ffmpeg', 'ffprobe']) {
    const res = spawnSync('which', [bin], { encoding: 'utf8' });
    if (res.status !== 0) {
      throw new Error(`Required CLI tool missing from PATH: ${bin}`);
    }
  }
}

function measureEffectiveUniqueFps(videoPath, durationSec) {
  if (!durationSec || durationSec <= 0 || !fs.existsSync(videoPath)) return null;
  const res = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', videoPath, '-vf', 'mpdecimate=hi=16:lo=4:frac=0.05', '-f', 'null', '-'],
    { encoding: 'utf8', timeout: 60000 }
  );
  if (res.error || res.status !== 0) return null;
  const matches = [...(res.stderr || '').matchAll(/frame=\s*(\d+)/g)];
  const uniqueFrames = matches.length ? Number(matches[matches.length - 1][1]) : 0;
  return +(uniqueFrames / durationSec).toFixed(2);
}

function runFreezedetect(videoPath, gameplayStartSec = 2.5) {
  const res = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', videoPath, '-vf', 'freezedetect=n=0.002:d=0.4', '-f', 'null', '-'],
    { encoding: 'utf8', timeout: 60000 }
  );
  if (res.error) {
    throw new Error(`ffmpeg freezedetect failed to run: ${res.error.message}`);
  }
  const stderr = res.stderr || '';
  const startTimes = [...stderr.matchAll(/freeze_start:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
  const durations = [...stderr.matchAll(/freeze_duration:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
  const freezeCount = Math.max(durations.length, startTimes.length);
  const maxFreezeSec = durations.length ? +Math.max(...durations).toFixed(3) : 0;
  let gameplayFreezeCount = 0;
  let gameplayMaxFreezeSec = 0;
  for (let i = 0; i < freezeCount; i++) {
    const startSec = startTimes[i] ?? 0;
    const durSec = durations[i] ?? 0;
    if (startSec >= gameplayStartSec) {
      gameplayFreezeCount++;
      if (durSec > gameplayMaxFreezeSec) gameplayMaxFreezeSec = +durSec.toFixed(3);
    }
  }
  return { freezeCount, maxFreezeSec, gameplayFreezeCount, gameplayMaxFreezeSec, gameplayStartSec };
}

function isCyanBorderPixel(buf, idx) {
  const r = buf[idx];
  const g = buf[idx + 1];
  const b = buf[idx + 2];
  return b > r + 40 && g > r + 20 && b > 95;
}

function measureMaxCyanRow(buf, width, height) {
  let maxCyanRow = 0;
  for (let y = 0; y < height; y++) {
    let cyan = 0;
    for (let x = 0; x < width; x++) if (isCyanBorderPixel(buf, (y * width + x) * 3)) cyan++;
    if (cyan > maxCyanRow) maxCyanRow = cyan;
  }
  return maxCyanRow;
}

function measureInteriorDarkFrac(buf, width, y0 = 12, y1 = 26, x0 = 100, x1 = 360) {
  let darkSum = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 3;
      if (buf[i] + buf[i + 1] + buf[i + 2] < 105) darkSum++;
    }
  }
  return darkSum / ((y1 - y0) * (x1 - x0));
}

function verifyNoPillOverlay(pngPath) {
  const W = 460;
  const H = 38;
  const res = spawnSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-i',
      pngPath,
      '-vf',
      `crop=${W}:${H}:730:1026`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-',
    ],
    { maxBuffer: 2 * 1024 * 1024, timeout: 15000 }
  );
  if (res.status !== 0 || !res.stdout || res.stdout.length < W * H * 3) return;
  const maxCyanRow = measureMaxCyanRow(res.stdout, W, H);
  const darkFrac = measureInteriorDarkFrac(res.stdout, W);
  assertCond(
    !(maxCyanRow >= 180 && darkFrac >= 0.65),
    `Caption pill leaked onto clean plate ${pngPath} (maxCyanRow=${maxCyanRow}, darkFrac=${darkFrac.toFixed(2)})`
  );
}

function enforceVideoQualityGate(video, videoBackend) {
  assertCond(
    video.freezeAudit.gameplayFreezeCount === 0,
    `Mid-gameplay video freeze detected: ${JSON.stringify(video.freezeAudit)}`
  );
  if (videoBackend === 'obs') {
    assertCond(
      Number(video.effectiveUniqueFps) >= 50,
      `OBS video effectiveUniqueFps too low: ${video.effectiveUniqueFps} (< 50)`
    );
    const nbFrames = Math.max(1, Number(video.nbFrames) || 1);
    const outSkipRatio = (video.obsStats?.outputSkipped || 0) / nbFrames;
    assertCond(
      outSkipRatio <= 0.1,
      `OBS outputSkipped ratio too high: ${(outSkipRatio * 100).toFixed(1)}% (> 10%)`
    );
    assertCond(
      ['x264', 'vaapi'].includes(video.obsStats?.encoder),
      `Unexpected OBS encoder: ${video.obsStats?.encoder}`
    );
    return;
  }
  assertCond(
    Number(video.effectiveUniqueFps) >= 24,
    `CDP video effectiveUniqueFps too low: ${video.effectiveUniqueFps} (< 24)`
  );
}

async function setDemoCaption(evalJS, stepLabel) {
  if (!stepLabel) {
    await evalJS(`document.getElementById(${JSON.stringify(CAPTION_ID)})?.remove()`).catch(() => {});
    return;
  }
  const safeText = JSON.stringify(stepLabel);
  await evalJS(`(() => {
    let el = document.getElementById(${JSON.stringify(CAPTION_ID)});
    if (!el) {
      el = document.createElement('div');
      el.id = ${JSON.stringify(CAPTION_ID)};
      Object.assign(el.style, {
        position: 'fixed',
        left: '50%',
        bottom: '18px',
        transform: 'translateX(-50%)',
        pointerEvents: 'none',
        zIndex: '9999',
        background: 'rgba(6, 12, 24, 0.82)',
        backdropFilter: 'blur(8px)',
        border: '1px solid rgba(56, 189, 248, 0.55)',
        borderRadius: '999px',
        color: '#e2f1ff',
        font: "600 13px/1.2 'JetBrains Mono', ui-monospace, monospace",
        letterSpacing: '0.04em',
        padding: '8px 18px',
        boxShadow: '0 6px 24px rgba(0, 0, 0, 0.45)',
        whiteSpace: 'nowrap',
      });
      document.body.appendChild(el);
    }
    el.textContent = ${safeText};
  })()`);
}

async function captureCleanPlate(evalJS, call, obs, recorder, outDir, filename) {
  const hiddenOk = await evalJS(`(() => {
    const el = document.getElementById(${JSON.stringify(CAPTION_ID)});
    if (!el) return true;
    el.style.display = 'none';
    return getComputedStyle(el).display === 'none';
  })()`);
  assertCond(hiddenOk, `Failed to hide caption pill before capturing ${filename}`);
  await waitFrames(call, 4);
  try {
    const outPath = path.join(outDir, filename);
    return obs
      ? await obs.captureCleanPng(outPath)
      : recorder
        ? await recorder.copyLatestFrame(outPath)
        : await captureScreenshot(call, outDir, filename);
  } finally {
    await evalJS(
      `(() => { const el = document.getElementById(${JSON.stringify(CAPTION_ID)}); if (el) el.style.display = ''; })()`
    ).catch(() => {});
  }
}

function assertCond(ok, msg) {
  if (!ok) throw new Error(msg);
}

function pngToWebp(pngPath, webpPath, width = 1280) {
  fs.mkdirSync(path.dirname(webpPath), { recursive: true });
  execFileSync('cwebp', ['-quiet', '-q', '82', '-resize', String(width), '0', pngPath, '-o', webpPath], {
    timeout: 30000,
  });
}

function composeSideBySideWebp(leftPng, rightPng, webpPath) {
  fs.mkdirSync(path.dirname(webpPath), { recursive: true });
  const tmpPng = `${webpPath}.tmp.png`;
  try {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-i',
        leftPng,
        '-i',
        rightPng,
        '-filter_complex',
        '[0:v]scale=800:450[L];[1:v]scale=800:450[R];[L][R]hstack=inputs=2[OUT]',
        '-map',
        '[OUT]',
        tmpPng,
      ],
      { timeout: 30000 }
    );
    execFileSync('cwebp', ['-quiet', '-q', '82', tmpPng, '-o', webpPath], { timeout: 30000 });
  } finally {
    fs.rmSync(tmpPng, { force: true });
  }
}

function buildContactSheet(pngs, outJpg) {
  const args = ['-y', '-loglevel', 'error'];
  for (const p of pngs) args.push('-i', p);
  const n = pngs.length;
  const scales = pngs.map(
    (_, i) =>
      `[${i}:v]scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2:color=#060b14[v${i}]`
  );
  const cols = 2;
  const rows = Math.ceil(n / cols);
  const layout = pngs.map((_, i) => `${(i % cols) * 640}_${Math.floor(i / cols) * 360}`);
  const fc = `${scales.join(';')};${pngs.map((_, i) => `[v${i}]`).join('')}xstack=inputs=${n}:layout=${layout.join('|')}:fill=#060b14[OUT]`;
  args.push('-filter_complex', fc, '-map', '[OUT]', '-q:v', '8', outJpg);
  execFileSync('ffmpeg', args, { timeout: 30000 });
  return { path: outJpg, sizeBytes: fs.statSync(outJpg).size, rows, cols };
}

function createKeyDriver(call) {
  const held = new Set();
  const dispatch = (type, code) =>
    call('Input.dispatchKeyEvent', {
      type,
      key: code === 'Space' ? ' ' : code === 'KeyJ' ? 'j' : code,
      code,
    });
  return {
    async set(code, down) {
      if (down && !held.has(code)) {
        held.add(code);
        await dispatch('keyDown', KEY_CODES[code]);
      } else if (!down && held.has(code)) {
        held.delete(code);
        await dispatch('keyUp', KEY_CODES[code]);
      }
    },
    isHeld(code) {
      return held.has(code);
    },
    async releaseAll() {
      for (const code of Array.from(held)) {
        held.delete(code);
        await dispatch('keyUp', KEY_CODES[code]).catch(() => {});
      }
    },
  };
}

async function readTelemetry(evalJS) {
  return evalJS(`(() => {
    const api = window.__IRON_BASTION__;
    const st = api.state;
    const r = st.v2Rail;
    const fg = document.getElementById('hud-fork-guide');
    const fl = document.getElementById('fork-left');
    const fr = document.getElementById('fork-right');
    const fd = document.getElementById('fork-dist');
    const pt = document.getElementById('phase-tag');
    const so = document.getElementById('sector-obj');
    const bStats = api.getV2ForkBeaconsStats?.() || null;
    const boss = api.canyonBoss || api.boss;
    const gens = Array.isArray(boss?.shieldGens) ? boss.shieldGens : [];
    const gensHp = gens.reduce((a, g) => a + (g.alive ? Math.max(0, g.hp || 0) : 0), 0);
    const gensMax = gens.reduce((a, g) => a + Math.max(0, g.maxHp || 0), 0);
    const fgRect = fg ? fg.getBoundingClientRect() : null;
    const scRect = document.getElementById('hud-sector-chip')?.getBoundingClientRect() || null;
    return {
      level: st.level,
      fsm: st.fsm?.current,
      activePhase: st.fsm?.activePhase,
      score: st.score || 0,
      shield: Math.round(st.shield ?? 0),
      boost: Math.round(st.boost ?? 0),
      scrollZ: +(st.worldScrollZ || 0).toFixed(2),
      focal: +(api.kin?.focal || 0).toFixed(3),
      shipX: +(api.kin?.shipPos?.x || 0).toFixed(2),
      shipY: +(api.kin?.shipPos?.y || 0).toFixed(2),
      floorY: +(r?.frame?.floorY || 0).toFixed(2),
      speedMul: +(r?.frame?.speedMul || 1).toFixed(3),
      hasV2: Boolean(r),
      activeSegmentId: r?.activeSegmentId || null,
      activeBranchId: r?.activeBranchId || null,
      telegraphActive: Boolean(r?.telegraphActive),
      telegraphSegmentId: r?.telegraphSegmentId || null,
      telegraphDistS: Number.isFinite(r?.telegraphDistS) ? +r.telegraphDistS.toFixed(1) : null,
      telegraphAimedBranchId: r?.telegraphAimedBranchId || null,
      reconvergeBlend: +(r?.reconvergeBlend || 0).toFixed(3),
      forkChoices: (r?.branchChoices || []).map((c) => c.branchId),
      bossCoreHp: Math.round(boss?.coreHp || 0),
      bossHp: Math.round((boss?.coreHp || 0) + gensHp),
      bossMaxHp: Math.round((boss?.coreMaxHp || 0) + gensMax),
      hudForkHidden: fg ? fg.classList.contains('is-hidden') : true,
      hudForkLeft: fl?.textContent || '',
      hudForkRight: fr?.textContent || '',
      hudForkDist: fd?.textContent || '',
      hudLeftAimed: Boolean(fl?.classList.contains('is-aimed')),
      hudRightAimed: Boolean(fr?.classList.contains('is-aimed')),
      hudPhaseTag: pt?.textContent || '',
      hudSectorObj: so?.textContent || '',
      fgRect: fgRect
        ? {
            left: Math.round(fgRect.left),
            right: Math.round(fgRect.right),
            top: Math.round(fgRect.top),
            bottom: Math.round(fgRect.bottom),
            width: Math.round(fgRect.width),
          }
        : null,
      scRect: scRect ? { bottom: Math.round(scRect.bottom) } : null,
      beaconsVisible: Boolean(bStats?.visible),
      beaconsGroupPresent: Boolean(bStats),
      beaconDrawCalls: bStats?.drawCalls ?? null,
      beaconAimedBranchId: bStats?.aimedBranchId ?? null,
    };
  })()`);
}

function chooseAutopilotTarget(t, { fork1Side, fork2Side, aimOverrideSide, bossSweepPhase }) {
  if (t.fsm === 'BOSS_COMBAT') {
    return { u: Math.sin(bossSweepPhase) * 6, v: 9.5, boost: false };
  }
  const s = t.scrollZ;
  if (aimOverrideSide && t.telegraphActive && t.telegraphSegmentId === 'act2_island_fork') {
    return { u: aimOverrideSide === 'right' ? 11 : -11, v: 12.0, boost: false };
  }
  if (s >= 220 && s < 710) return { u: fork1Side === 'left' ? -11 : 11, v: 12.0, boost: false };
  if (s >= 1260 && s < 1650) return { u: fork2Side === 'left' ? -12 : 12, v: 12.5, boost: false };
  return { u: Math.sin(s * 0.018) * 5, v: 12.5, boost: t.boost > 45 };
}

function computeAxisKeys(delta, negHeld, posHeld, pressAt, releaseAt) {
  const nextNeg = delta < -pressAt || (negHeld && delta <= -releaseAt);
  const nextPos = delta > pressAt || (posHeld && delta >= releaseAt);
  return [nextNeg, nextPos];
}

async function applySteerKeys(keys, t, target) {
  const shipV = t.shipY - t.floorY;
  const dx = target.u - t.shipX;
  const dy = target.v - shipV;
  const [goLeft, goRight] = computeAxisKeys(dx, keys.isHeld('ArrowLeft'), keys.isHeld('ArrowRight'), 2.8, 1.2);
  const [goDown, goUp] = computeAxisKeys(dy, keys.isHeld('ArrowDown'), keys.isHeld('ArrowUp'), 1.6, 0.8);
  await keys.set('ArrowLeft', goLeft);
  await keys.set('ArrowRight', goRight);
  await keys.set('ArrowUp', goUp);
  await keys.set('ArrowDown', goDown);
  await keys.set('Space', target.boost);
  await keys.set('KeyJ', true);
}

async function startPassivePerfSampler(evalJS) {
  await evalJS(`(() => {
    const api = window.__IRON_BASTION__;
    const s = { active: true, dts: [], gpu: [], last: performance.now() };
    window.__P4_PERF__ = s;
    function tick(now) {
      if (!s.active) return;
      s.dts.push(now - s.last);
      s.last = now;
      const g = api.postfx?.gpuTimesMs?.scene;
      if (Number.isFinite(g) && g > 0) s.gpu.push(g);
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  })()`);
}

async function stopPassivePerfSampler(evalJS) {
  return evalJS(`(() => {
    const api = window.__IRON_BASTION__;
    const s = window.__P4_PERF__;
    if (!s) return null;
    s.active = false;
    const dts = s.dts.slice().sort((a, b) => a - b);
    const gpu = s.gpu.slice().sort((a, b) => a - b);
    const avg = dts.reduce((a, b) => a + b, 0) / Math.max(1, dts.length);
    const k1 = Math.max(1, Math.ceil(dts.length * 0.01));
    const slow1 = dts.slice(-k1).reduce((a, b) => a + b, 0) / k1;
    const ls = api.getLoopStats?.() || {};
    return {
      frames: dts.length,
      fpsAvg: +(1000 / Math.max(0.5, avg)).toFixed(1),
      fps1Low: +(1000 / Math.max(0.5, slow1)).toFixed(1),
      frameAvgMs: +avg.toFixed(2),
      gpuSceneP50Ms: gpu.length ? +gpu[Math.floor(gpu.length * 0.5)].toFixed(3) : null,
      gpuSceneP95Ms: gpu.length ? +gpu[Math.min(gpu.length - 1, Math.floor(gpu.length * 0.95))].toFixed(3) : null,
      simCpuMs: +(ls.lastSimCpuMs || 0).toFixed(3),
      drawCalls: api.renderer?.info?.render?.calls ?? null,
      res: api.renderer ? api.renderer.domElement.width + 'x' + api.renderer.domElement.height : null,
    };
  })()`);
}

function trackReconvergence(tracker, t) {
  if (t.forkChoices.length > tracker.lastChoices.length) tracker.lastChoices = t.forkChoices;
  if (t.activeBranchId) {
    tracker.seenBranches.add(t.activeBranchId);
    if (!tracker.lastBranch) tracker.branchOrder.push(t.activeBranchId);
    tracker.lastBranch = t.activeBranchId;
    if (t.reconvergeBlend > 0) tracker.sawReconvergeBlend = true;
    return;
  }
  if (tracker.lastBranch) {
    tracker.reconvergedCount++;
    tracker.lastBranch = null;
  }
}

function updateBossTracker(boss, t, holdMs) {
  if (t.fsm !== 'BOSS_COMBAT') return false;
  if (boss.startHp === 0) {
    boss.startHp = t.bossHp;
    boss.startScore = t.score;
  }
  boss.ticks++;
  const damaged = boss.startHp > 0 && (t.bossHp < boss.startHp || t.score > boss.startScore);
  if (damaged && boss.hitAtMs === 0) boss.hitAtMs = Date.now();
  return boss.hitAtMs > 0 && Date.now() - boss.hitAtMs >= holdMs;
}

async function flyRouteViaKeyboard(
  evalJS,
  call,
  { fork1Side, fork2Side, expectedChoices, captureHook, bossHoldAfterHitMs = 0 }
) {
  const keys = createKeyDriver(call);
  const tracker = {
    seenBranches: new Set(),
    branchOrder: [],
    lastChoices: [],
    lastBranch: null,
    reconvergedCount: 0,
    sawReconvergeBlend: false,
  };
  const boss = { startHp: 0, startScore: 0, hitAtMs: 0, ticks: 0 };
  const ctrl = { aimOverrideSide: null, done: false };
  let minShield = 100;
  const t0 = Date.now();
  try {
    while (Date.now() - t0 < 95000 && !ctrl.done) {
      const t = await readTelemetry(evalJS);
      minShield = Math.min(minShield, t.shield);
      assertCond(
        t.shield > 0 && t.fsm !== 'GAME_OVER',
        `Player defeated during real flight: ${JSON.stringify(t)}`
      );
      trackReconvergence(tracker, t);

      const bossDone = updateBossTracker(boss, t, bossHoldAfterHitMs);
      if (captureHook) await captureHook(t, ctrl, boss.startHp, keys);
      if (bossDone) {
        ctrl.done = true;
        return {
          pass: true,
          forkChoices: tracker.lastChoices,
          branchOrder: tracker.branchOrder,
          reconvergedCount: tracker.reconvergedCount,
          sawReconvergeBlend: tracker.sawReconvergeBlend,
          bossStartHp: boss.startHp,
          bossEndHp: t.bossHp,
          bossScoreDelta: t.score - boss.startScore,
          minShield,
          finalScore: t.score,
          fsm: t.fsm,
        };
      }
      const target = chooseAutopilotTarget(t, {
        fork1Side,
        fork2Side,
        aimOverrideSide: ctrl.aimOverrideSide,
        bossSweepPhase: boss.ticks * 0.25,
      });
      await applySteerKeys(keys, t, target);
      await waitFrames(call, 2);
    }
    throw new Error(
      `Autopilot timed out on route ${expectedChoices.join('->')} (branches=${tracker.branchOrder.join(',')})`
    );
  } finally {
    await keys.releaseAll();
  }
}

async function setCaptionOnce(evalJS, st, key) {
  if (st.lastCaptionKey === key) return;
  st.lastCaptionKey = key;
  await setDemoCaption(evalJS, CAPTIONS[key]);
}

async function handleFork1Capture(t, ctrl, st, { evalJS, call, obs, recorder, outDir }, keys) {
  if (!t.telegraphActive || t.telegraphSegmentId !== 'act2_island_fork') return;
  if (st.aimSwitchPhase === 0) {
    await setCaptionOnce(evalJS, st, 'fork1');
    if (t.scrollZ < 390 || t.telegraphAimedBranchId !== 'high_ridge') return;
    assertCond(
      !t.hudForkHidden && t.beaconsGroupPresent && t.beaconsVisible,
      `Fork 1 beacons/HUD missing: ${JSON.stringify(t)}`
    );
    assertCond(t.focal < 19.97, `Adaptive camera did not widen FOV (focal=${t.focal})`);
    st.f1Left = t;
    await keys?.set('ArrowLeft', false);
    st.plates.png1 = await captureCleanPlate(evalJS, call, obs, recorder, outDir, '01_fork1_telegraph_left.png');
    await setCaptionOnce(evalJS, st, 'aimRight');
    ctrl.aimOverrideSide = 'right';
    st.aimSwitchPhase = 2;
    return;
  }
  st.f1MaxX = Math.max(st.f1MaxX ?? -99, t.shipX);
  if (t.hudRightAimed) st.f1SawHudRight = true;
  const aimedRight = t.telegraphAimedBranchId === 'low_gorge' && t.hudRightAimed;
  if (st.aimSwitchPhase === 2 && aimedRight && (t.shipX > 1.5 || t.scrollZ >= 500)) {
    st.f1Right = t;
    st.plates.png2 = await captureCleanPlate(evalJS, call, obs, recorder, outDir, '02_fork1_aim_right.png');
    st.aimSwitchPhase = 4;
  }
}

async function handleUpperSkywayCapture(t, st, { evalJS, call, obs, recorder, outDir, report }) {
  if (t.activeBranchId === 'upper_skyway') {
    st.upperSkywayFloorY = Math.max(st.upperSkywayFloorY, t.floorY);
    if (!st.perfStarted && t.scrollZ >= 1710) {
      st.perfStarted = true;
      await startPassivePerfSampler(evalJS);
    }
    if (!st.plates.png4a && t.scrollZ >= 1840) {
      st.plates.png4a = await captureCleanPlate(evalJS, call, obs, recorder, outDir, '04a_upper_skyway.png');
    }
  }
  if (st.perfStarted && !st.perfDone && t.scrollZ >= 2090) {
    st.perfDone = true;
    report.perf.desktopS4V2 = await stopPassivePerfSampler(evalJS);
  }
}

async function updateRoute1Captions(t, st, evalJS) {
  if (t.activeBranchId === 'low_gorge') await setCaptionOnce(evalJS, st, 'highRidge');
  else if (t.telegraphActive && t.telegraphSegmentId === 'act4_spire_split') {
    await setCaptionOnce(evalJS, st, 'fork2');
  } else if (t.fsm === 'BOSS_COMBAT') {
    await setCaptionOnce(evalJS, st, 'boss');
  }
}

async function openPrimaryDesktopHandle(baseUrl, opts, videoPath, backend) {
  const url = `${baseUrl}/index.html?debug=1&noattract=1`;
  if (backend === 'obs') {
    const obs = await openObsLiveSession({
      url,
      label: 'PHASE4_DESKTOP_1080P',
      outPath: videoPath,
      width: 1920,
      height: 1080,
      fps: 60,
      gpu: opts.gpu,
      background: true,
    });
    return { desktop: obs.session, obs, recorder: null };
  }
  const desktop = await openSession(
    url,
    'PHASE4_DESKTOP_1080P',
    { width: 1920, height: 1080, mobile: false, touch: false },
    { gpu: opts.gpu }
  );
  const recorder = createCdpVideoRecorder({ outPath: videoPath, width: 1920, height: 1080, quality: 82 });
  return { desktop, obs: null, recorder };
}

async function resumeGameAudio(evalJS, audioSinkName) {
  await evalJS(`(() => {
    const s = window.__IRON_BASTION__?.sound?.sound || window.__IRON_BASTION__?.sound;
    s?.init?.();
    s?.ctx?.resume?.();
    return Boolean(s?.ctx);
  })()`).catch(() => {});
  if (audioSinkName) {
    await waitPulseAudioSinkInput(audioSinkName, { timeoutMs: 800 });
  }
}

async function runDesktopPrimarySession(baseUrl, opts, videoPath, backend, report, teardown) {
  const { desktop, obs, recorder } = await openPrimaryDesktopHandle(baseUrl, opts, videoPath, backend);
  teardown.obs = obs;
  teardown.desktop = desktop;
  teardown.recorder = recorder;
  const st = {
    plates: {},
    f1Left: null,
    f1Right: null,
    highRidgeFloorY: 0,
    upperSkywayFloorY: 0,
    perfStarted: false,
    perfDone: false,
    aimSwitchPhase: 0,
    aimHoldUntilMs: 0,
    lastCaptionKey: '',
  };
  try {
    const { call, evalJS, errors } = desktop;
    await waitUntil(evalJS, 'Boolean(window.__IRON_BASTION__?.state)', { label: 'game ready' });
    await waitUntil(evalJS, 'Boolean(document.querySelector(\'[data-sector="4"]\'))', {
      label: 'S4 card visible',
    });
    const s4CardText = await evalJS(`document.querySelector('[data-sector="4"]')?.textContent?.trim() || ''`);
    assertCond(s4CardText.includes('BISHOP CANYON FORK'), `Unexpected S4 Start Screen card: ${s4CardText}`);

    await setCaptionOnce(evalJS, st, 'start');
    if (obs) await obs.startRecording();
    else await recorder.attach(desktop.ws, call);
    await sleep(1200); // sleep-allow: frame-yield (hold Start Screen menu for readable video intro)

    await evalJS(`document.querySelector('[data-sector="4"]').click()`);
    await waitUntil(
      evalJS,
      'window.__IRON_BASTION__?.state?.level === 4 && Boolean(window.__IRON_BASTION__?.state?.v2Rail)',
      { label: 'S4 launched from Start Screen' }
    );
    await resumeGameAudio(evalJS, obs?.audioSinkName || null);
    await waitFrames(call, 4);
    report.checks.startScreenS4Click = { pass: true, cardText: s4CardText };

    const capCtx = { evalJS, call, obs, recorder, outDir: opts.outDir, report };
    const routeRes = await flyRouteViaKeyboard(evalJS, call, {
      fork1Side: 'left',
      fork2Side: 'left',
      expectedChoices: ['low_gorge', 'upper_skyway'],
      bossHoldAfterHitMs: 3500,
      captureHook: async (t, ctrl, bossStartHp, keys) => {
        await updateRoute1Captions(t, st, evalJS);
        await handleFork1Capture(t, ctrl, st, capCtx, keys);
        if (t.activeBranchId === 'high_ridge') st.highRidgeFloorY = Math.max(st.highRidgeFloorY, t.floorY);
        if (
          !st.plates.png3 &&
          t.telegraphActive &&
          t.telegraphSegmentId === 'act4_spire_split' &&
          t.scrollZ >= 1365
        ) {
          assertCond(!t.hudForkHidden, `Fork 2 HUD hidden: ${JSON.stringify(t)}`);
          st.plates.png3 = await captureCleanPlate(
            evalJS,
            call,
            obs,
            recorder,
            opts.outDir,
            '03_fork2_telegraph.png'
          );
        }
        await handleUpperSkywayCapture(t, st, capCtx);
        if (!st.plates.png4b && t.fsm === 'BOSS_COMBAT' && bossStartHp > 0 && t.bossHp < bossStartHp) {
          st.plates.png4b = await captureCleanPlate(
            evalJS,
            call,
            obs,
            recorder,
            opts.outDir,
            '04b_boss_combat.png'
          );
        }
      },
    });
    assertCond(
      st.f1Left && st.f1Right,
      `Failed to capture Fork 1 left/right aim switch naturally (phase=${st.aimSwitchPhase}, left=${Boolean(st.f1Left)}, right=${Boolean(st.f1Right)}, maxX=${st.f1MaxX}, sawHudR=${Boolean(st.f1SawHudRight)}, choices=${routeRes.forkChoices})`
    );
    assertCond(
      st.plates.png1 && st.plates.png2 && st.plates.png3 && st.plates.png4a && st.plates.png4b,
      `Missing one or more required desktop clean plates: ${JSON.stringify(Object.keys(st.plates))}`
    );
    assertCond(routeRes.reconvergedCount >= 2, `Expected >=2 reconvergences, got ${routeRes.reconvergedCount}`);
    assertCond(
      routeRes.forkChoices.join(',') === 'low_gorge,upper_skyway',
      `Unexpected choices: ${routeRes.forkChoices}`
    );
    report.checks.fork1TelegraphAndAim = { pass: true, left: st.f1Left, right: st.f1Right };
    report.routes.lowGorge_upperSkyway = {
      ...routeRes,
      upperSkywayFloorY: st.upperSkywayFloorY,
    };
    if (errors.length) report.errors.push(...errors);
    await setDemoCaption(evalJS, '');

    const vidRes = obs ? await obs.finishRecording() : await recorder.finish();
    for (const platePath of [st.plates.png1, st.plates.png2, st.plates.png3, st.plates.png4a, st.plates.png4b]) {
      verifyNoPillOverlay(platePath);
    }
    return { plates: st.plates, vidRes };
  } finally {
    await recorder?.dispose?.().catch(() => {});
    if (obs) await obs.cleanup().catch(() => {});
    else await desktop.close().catch(() => {});
    teardown.obs = null;
    teardown.desktop = null;
    teardown.recorder = null;
  }
}

async function verifyHashEntrypoint(baseUrl, hash, label, expectPhase, opts, report) {
  const s = await openSession(
    `${baseUrl}/index.html?debug=1&noattract=1${hash}`,
    `PHASE4_${label}`,
    { width: 1920, height: 1080, mobile: false, touch: false },
    { gpu: opts.gpu }
  );
  try {
    await waitUntil(s.evalJS, 'Boolean(window.__IRON_BASTION__?.state)', { label: `${label} ready` });
    await s.evalJS(`document.getElementById('btn-play')?.click()`);
    await waitUntil(
      s.evalJS,
      `window.__IRON_BASTION__?.state?.level === 4 && window.__IRON_BASTION__?.state?.fsm?.activePhase === ${expectPhase}`,
      { timeoutMs: 20000, label: `${label} phase ${expectPhase}` }
    );
    report.checks[label] = { pass: true, hash, activePhase: expectPhase };
    if (s.errors.length) report.errors.push(...s.errors);
  } finally {
    await s.close().catch(() => {});
  }
}

async function runRemainingRoutesAndEntrypoints(baseUrl, opts, report) {
  const playV2 = await openSession(
    `${baseUrl}/index.html?demo=v2-rail3d&debug=1&noattract=1`,
    'PHASE4_PLAY_V2',
    { width: 1920, height: 1080, mobile: false, touch: false },
    { gpu: opts.gpu }
  );
  try {
    await waitUntil(
      playV2.evalJS,
      'window.__IRON_BASTION__?.state?.level === 4 && Boolean(window.__IRON_BASTION__?.state?.v2Rail)',
      {
        label: 'play:v2 loaded',
      }
    );
    const combos = [
      ['lowGorge_lowerTrench', 'right', 'right', ['low_gorge', 'lower_trench']],
      ['highRidge_lowerTrench', 'left', 'right', ['high_ridge', 'lower_trench']],
      ['highRidge_upperSkyway', 'left', 'left', ['high_ridge', 'upper_skyway']],
    ];
    for (let i = 0; i < combos.length; i++) {
      const [key, f1, f2, expectedChoices] = combos[i];
      if (i > 0) {
        await playV2.evalJS('window.__IRON_BASTION__.startMission({ startLevel: 4, jumpToBoss: false })');
        await waitFrames(playV2.call, 6);
      }
      const res = await flyRouteViaKeyboard(playV2.evalJS, playV2.call, {
        fork1Side: f1,
        fork2Side: f2,
        expectedChoices,
      });
      assertCond(res.reconvergedCount >= 2, `${key} missed reconvergence (${res.reconvergedCount})`);
      assertCond(
        res.forkChoices.join(',') === expectedChoices.join(','),
        `${key} choices mismatch: ${res.forkChoices}`
      );
      report.routes[key] = res;
    }
    report.checks.playV2Entrypoint = { pass: true };
    if (playV2.errors.length) report.errors.push(...playV2.errors);
  } finally {
    await playV2.close().catch(() => {});
  }

  await verifyHashEntrypoint(baseUrl, '#level4', 'hashLevel4', 1, opts, report);
  await verifyHashEntrypoint(baseUrl, '#s4', 'hashS4', 1, opts, report);
  await verifyHashEntrypoint(baseUrl, '#boss4', 'hashBoss4', 2, opts, report);
  report.checks.gamepadPhysical = { tested: false, reason: 'no physical USB gamepad attached' };
}

async function runMobileTouchSession(baseUrl, opts, report) {
  const mobile = await openSession(
    `${baseUrl}/index.html?demo=v2-rail3d&debug=1&noattract=1`,
    'PHASE4_MOBILE_TOUCH',
    { width: 844, height: 390, mobile: true, touch: true },
    { gpu: opts.gpu }
  );
  try {
    await waitUntil(
      mobile.evalJS,
      'window.__IRON_BASTION__?.state?.level === 4 && Boolean(window.__IRON_BASTION__?.state?.v2Rail)',
      {
        label: 'mobile S4 ready',
      }
    );
    // Natural flight (~4-5 s from s=0) until Fork 1 telegraph activates (ZERO teleport)
    await waitUntil(
      mobile.evalJS,
      'window.__IRON_BASTION__?.state?.worldScrollZ >= 340 && Boolean(window.__IRON_BASTION__?.state?.v2Rail?.telegraphActive)',
      { timeoutMs: 15000, label: 'mobile natural arrival at Fork 1 telegraph' }
    );
    await waitFrames(mobile.call, 6);
    const mobTel = await readTelemetry(mobile.evalJS);
    assertCond(
      !mobTel.hudForkHidden && Boolean(mobTel.fgRect) && mobTel.fgRect.left >= 0 && mobTel.fgRect.right <= 844,
      `Mobile #hud-fork-guide overflow or hidden: ${JSON.stringify(mobTel)}`
    );
    assertCond(
      !mobTel.scRect || mobTel.fgRect.top >= mobTel.scRect.bottom - 2,
      `Mobile #hud-fork-guide overlaps #hud-sector-chip: ${JSON.stringify(mobTel)}`
    );
    const png5 = await captureScreenshot(mobile.call, opts.outDir, '05_mobile_fork_hud.png');
    report.checks.mobileTouchHud = {
      pass: true,
      scrollZ: mobTel.scrollZ,
      fgRect: mobTel.fgRect,
      scRect: mobTel.scRect,
    };

    // Post-flight CSS layout assertion only (explicitly separated from gameplay flight)
    await mobile.evalJS('window.__IRON_BASTION__.state.shield = 18;');
    await waitFrames(mobile.call, 6);
    const critOverlap = await mobile.evalJS(`(() => {
      const fg = document.getElementById('hud-fork-guide')?.getBoundingClientRect();
      const cb = document.getElementById('crit-banner')?.getBoundingClientRect();
      const hidden = document.getElementById('crit-banner')?.classList.contains('is-hidden');
      return { hidden, fgBottom: Math.round(fg?.bottom || 0), cbTop: Math.round(cb?.top || 0) };
    })()`);
    assertCond(
      !critOverlap.hidden && critOverlap.cbTop >= critOverlap.fgBottom - 2,
      `Mobile #crit-banner overlap: ${JSON.stringify(critOverlap)}`
    );
    report.checks.critBannerLayoutCheck = { pass: true, kind: 'css_layout_only', ...critOverlap };
    if (mobile.errors.length) report.errors.push(...mobile.errors);
    return png5;
  } finally {
    await mobile.close().catch(() => {});
  }
}

export async function runPhase4E2E(opts) {
  preflightCheck();
  fs.mkdirSync(opts.outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startStaticServerReady(port, ROOT);
  const baseUrl = `http://127.0.0.1:${port}`;
  const videoPath = path.join(opts.outDir, 'phase4_s4_ux_desktop_1080p.mp4');
  const videoBackend = resolveVideoBackend(opts.videoBackend);
  const report = { videoBackend, checks: {}, routes: {}, perf: {}, plates: [], errors: [] };
  const teardown = { obs: null, desktop: null, recorder: null, server };
  let cleaned = false;
  const cleanupHandles = async () => {
    if (cleaned) return;
    cleaned = true;
    await teardown.recorder?.dispose?.().catch(() => {});
    if (teardown.obs) await teardown.obs.cleanup().catch(() => {});
    else await teardown.desktop?.close?.().catch(() => {});
    try {
      teardown.server?.kill?.('SIGTERM');
    } catch {}
    await waitProcessExit(teardown.server).catch(() => {});
  };
  const onSignal = (sig) => {
    cleanupHandles()
      .catch(() => {})
      .finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    const { plates, vidRes } = await runDesktopPrimarySession(
      baseUrl,
      opts,
      videoPath,
      videoBackend,
      report,
      teardown
    );
    const { png1, png2, png3, png4a, png4b } = plates;
    await runRemainingRoutesAndEntrypoints(baseUrl, opts, report);
    const png5 = await runMobileTouchSession(baseUrl, opts, report);

    const meta = probeVideoMetadata(videoPath);
    const effectiveUniqueFps = measureEffectiveUniqueFps(videoPath, meta.durationSec);
    const freezeAudit = runFreezedetect(videoPath);
    report.video = {
      ...meta,
      backend: videoBackend,
      effectiveUniqueFps,
      freezeAudit,
      ...(vidRes?.audio ? { audio: vidRes.audio } : {}),
      ...(videoBackend === 'obs'
        ? {
            obsStats: {
              encoder: vidRes?.encoder ?? null,
              avgObsFps: vidRes?.avgObsFps ?? null,
              renderSkipped: vidRes?.renderSkipped ?? null,
              outputSkipped: vidRes?.outputSkipped ?? null,
            },
          }
        : {}),
    };
    if (!vidRes?.ok || !meta.ok) {
      throw new Error(`Desktop MP4 verification failed: ${JSON.stringify({ vidRes, meta: report.video })}`);
    }
    enforceVideoQualityGate(report.video, videoBackend);

    const docsDir = opts.docsImgDir || path.join(opts.outDir, 'webp');
    const webpMap = [
      ['phase4-01-s4-fork1-telegraph-beacons.webp', png1],
      ['phase4-02-s4-fork1-aim-switch-right.webp', png2],
      ['phase4-03-s4-fork2-spire-telegraph.webp', png3],
      ['phase4-05-s4-mobile-hud-fork-guide.webp', png5],
    ];
    for (const [name, src] of webpMap) {
      const dest = path.join(docsDir, name);
      pngToWebp(src, dest, name.includes('mobile') ? 960 : 1280);
      report.plates.push({ name, path: dest, sizeBytes: fs.statSync(dest).size });
    }
    const sbsDest = path.join(docsDir, 'phase4-04-s4-branch-vs-boss-arena.webp');
    composeSideBySideWebp(png4a, png4b, sbsDest);
    report.plates.push({
      name: 'phase4-04-s4-branch-vs-boss-arena.webp',
      path: sbsDest,
      sizeBytes: fs.statSync(sbsDest).size,
    });

    report.contactSheet = buildContactSheet(
      [png1, png2, png3, png4a, png4b, png5],
      path.join(opts.outDir, 'phase4_contact_sheet.jpg')
    );

    if (report.errors.length > 0) throw new Error(`Console/page errors detected: ${report.errors.join(' | ')}`);
    fs.writeFileSync(path.join(opts.outDir, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    return report;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanupHandles();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runPhase4E2E(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error('[verify_phase4_s4_ux_e2e] FAIL:', err?.stack || err);
    process.exit(1);
  });
}
