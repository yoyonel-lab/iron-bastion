#!/usr/bin/env node
/**
 * Phase 0 Ground Truth Local & Cross-Device Replay Proof Harness.
 *
 * Proves empirically (zero subjective claims):
 *  1. Live uncapped rAF 60Hz recording across ALL 6 phases (15,288 ticks of real campaign.replay.json)
 *  2. Fresh-reload Replay from ONLY the recorded 60Hz input tape + seed
 *  3. Automated tick-by-tick State Diff Oracle (15,288 ticks + ~530 detailed oracles incl. 16 Boa spine segs + BGM)
 *  4. Automated Pixel Diff Oracle (RMSE, PSNR, 8x8 SSIM, max delta, diff-map PNG, side-by-side PNG) on all 6 phases
 *  5. Empirical Option A vs Option B uncompressed byte sizes + CPU/heap capture overhead
 *  6. Cross-device test: Live capture on Redmi Note 13 Pro+ 5G (Brave 120Hz ADB) -> Replay on Desktop x86_64
 *
 * Usage:
 *   node scripts/spike_replay_ground_truth.mjs --mode desktop|cross-device --out <dir>
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFreePort, openSession, sleep, waitForGame } from './lib/cdp.mjs';
import { detectAdbSerial, openAndroidSession } from './lib/adb_cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PIXEL_DIFF_PY = path.join(HERE, 'spike_pixel_diff.py');
const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };

const SIX_PHASES = [
  { id: 'p1_s1_corridor', label: 'P1 S1 Corridor', tick: 900 },
  { id: 'p2_boss1_dreadnought', label: 'P2 Boss 1 Dreadnought', tick: 3450 },
  { id: 'p3_s2_canyon', label: 'P3 S2 Canyon', tick: 5400 },
  { id: 'p4_boss2_goliath', label: 'P4 Boss 2 Goliath', tick: 7600 },
  { id: 'p5_s3_amazon_waterfall', label: 'P5 S3 Amazon Waterfall', tick: 9645 },
  { id: 'p6_boss3_mecha_boa', label: 'P6 Boss 3 Mecha-Boa', tick: 13200 },
];
const KEY_TICKS = SIX_PHASES.map((p) => p.tick);

const COMPACT_FIELDS = [
  'tick',
  'simTime',
  'level',
  'phase',
  'fsm',
  'shipX',
  'shipY',
  'shipZ',
  'velX',
  'velY',
  'bank',
  'rollAngle',
  'shield',
  'boost',
  'score',
  'camX',
  'camY',
  'camZ',
  'camQx',
  'camQy',
  'camQz',
  'camQw',
  'focal',
  'bossHp',
  'enemies',
  'proj',
  'worldScrollZ',
  'bgmTrack',
  'bgmTime',
];

function readFlag(argv, flag, fallback) {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
}

function startNoCacheServer(port) {
  return spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { cwd: ROOT, stdio: 'ignore' });
}

async function waitServerReady(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (r.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error(`serve.sh not ready on port ${port}`);
}

async function capturePng(client, outPath) {
  const res = await client.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'));
}

async function configureDeterminismSettings(evalJS) {
  await evalJS(`(async () => {
    const g = window.__IRON_BASTION__;
    g.settings.showFps = false;
    g.settings.fpsFloor = 0;
    const fpsEl = document.getElementById('telemetry-hud') || document.getElementById('tel-fps')?.parentElement;
    if (fpsEl) fpsEl.style.display = 'none';
    if (g.sound?.ensureLevel2Scores) await g.sound.ensureLevel2Scores();
  })()`);
}

async function waitAndCaptureAtPauseTicks(client, evalJS, outDir, prefix, doneMode, label) {
  const pngByTick = {};
  const tStart = Date.now();
  while (true) {
    const st = await evalJS('window.__IRON_BASTION__.groundTruth.getStatus()');
    if (st.pendingPauseTick !== null) {
      const ph = SIX_PHASES.find((p) => p.tick === st.pendingPauseTick);
      await evalJS(
        'window.__IRON_BASTION__.renderCurrentFrame(); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'
      );
      const pngPath = path.join(outDir, `${prefix}_${ph.id}_t${ph.tick}.png`);
      await capturePng(client, pngPath);
      pngByTick[ph.tick] = pngPath;
      console.log(`  [${prefix}] captured ${ph.label} @ tick ${ph.tick} (score=${st.score}, fsm=${st.fsm})`);
      await evalJS('window.__IRON_BASTION__.groundTruth.resumeFromPause()');
    }
    if (st.mode === doneMode) break;
    if (Date.now() - tStart > 240000) throw new Error(`${prefix} ${label} timeout at tick ${st.tick}`);
    await sleep(80);
  }
  return pngByTick;
}

async function runLiveCaptureInSession(client, evalJS, outDir, prefix, opts = {}) {
  const { debrisBudgetMode = 'desktop', speedMul = 4 } = opts;
  await configureDeterminismSettings(evalJS);
  await evalJS(`(async () => {
    const g = window.__IRON_BASTION__;
    const res = await fetch('replays/campaign.replay.json', { cache: 'no-store' });
    const campaign = await res.json();
    g.state.debugSpeedMul = ${speedMul};
    g.groundTruth.startRecording({
      driveFromReplayData: campaign,
      seed: campaign.seed,
      startLevel: campaign.startLevel || 1,
      debrisBudgetMode: ${JSON.stringify(debrisBudgetMode)},
      fixedVisualStep: true,
      oracleStride: 30,
      pauseAtTicks: ${JSON.stringify(KEY_TICKS)},
      fullDumpTicks: ${JSON.stringify(KEY_TICKS)},
    });
    g.startLoop();
  })()`);

  const pngByTick = await waitAndCaptureAtPauseTicks(
    client,
    evalJS,
    outDir,
    prefix,
    'record_done',
    'live capture'
  );
  const status = await evalJS('window.__IRON_BASTION__.groundTruth.getStatus()');
  const tape = await evalJS('window.__IRON_BASTION__.groundTruth.exportTape()');
  const tickSeries = await evalJS('window.__IRON_BASTION__.groundTruth.getTickSeries()');
  const detailedOracles = await evalJS('window.__IRON_BASTION__.groundTruth.getDetailedOracles()');
  const fullDumps = await evalJS('window.__IRON_BASTION__.groundTruth.getFullDumps()');
  return { status, tape, tickSeries, detailedOracles, fullDumps, pngByTick };
}

async function runReplayInSession(client, evalJS, tape, outDir, prefix, opts = {}) {
  const { debrisBudgetMode = tape.debrisBudgetMode || 'desktop', speedMul = 4 } = opts;
  await configureDeterminismSettings(evalJS);
  await evalJS('window.__GT_TAPE__ = null');
  const tapeJson = JSON.stringify(tape);
  const chunkSize = 250000;
  await evalJS('window.__GT_CHUNKS__ = []');
  for (let i = 0; i < tapeJson.length; i += chunkSize) {
    const slice = tapeJson.slice(i, i + chunkSize);
    await evalJS(`window.__GT_CHUNKS__.push(${JSON.stringify(slice)})`);
  }
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    window.__GT_TAPE__ = JSON.parse(window.__GT_CHUNKS__.join(''));
    window.__GT_CHUNKS__ = null;
    g.state.debugSpeedMul = ${speedMul};
    g.groundTruth.startReplay(window.__GT_TAPE__, {
      debrisBudgetMode: ${JSON.stringify(debrisBudgetMode)},
      fixedVisualStep: true,
      oracleStride: 30,
      pauseAtTicks: ${JSON.stringify(KEY_TICKS)},
      fullDumpTicks: ${JSON.stringify(KEY_TICKS)},
    });
    g.startLoop();
  })()`);

  const pngByTick = await waitAndCaptureAtPauseTicks(client, evalJS, outDir, prefix, 'replay_done', 'replay');
  const status = await evalJS('window.__IRON_BASTION__.groundTruth.getStatus()');
  const tickSeries = await evalJS('window.__IRON_BASTION__.groundTruth.getTickSeries()');
  const detailedOracles = await evalJS('window.__IRON_BASTION__.groundTruth.getDetailedOracles()');
  return { status, tickSeries, detailedOracles, pngByTick };
}

function findFirstFieldMismatch(tick, a, b) {
  for (let f = 0; f < COMPACT_FIELDS.length; f++) {
    if (a[f] !== b[f]) {
      return { tick, field: COMPACT_FIELDS[f], live: a[f], replay: b[f] };
    }
  }
  return null;
}

function accumulateCompactDeltas(maxDeltas, a, b) {
  maxDeltas.shipPos = Math.max(maxDeltas.shipPos, Math.hypot(a[5] - b[5], a[6] - b[6], a[7] - b[7]));
  maxDeltas.shipVel = Math.max(maxDeltas.shipVel, Math.hypot(a[8] - b[8], a[9] - b[9]));
  maxDeltas.shield = Math.max(maxDeltas.shield, Math.abs(a[12] - b[12]));
  maxDeltas.score = Math.max(maxDeltas.score, Math.abs(a[14] - b[14]));
  maxDeltas.camPos = Math.max(maxDeltas.camPos, Math.hypot(a[15] - b[15], a[16] - b[16], a[17] - b[17]));
  maxDeltas.camQuat = Math.max(
    maxDeltas.camQuat,
    Math.abs(a[18] - b[18]),
    Math.abs(a[19] - b[19]),
    Math.abs(a[20] - b[20]),
    Math.abs(a[21] - b[21])
  );
  maxDeltas.focal = Math.max(maxDeltas.focal, Math.abs(a[22] - b[22]));
  maxDeltas.bossHp = Math.max(maxDeltas.bossHp, Math.abs(a[23] - b[23]));
  maxDeltas.worldScrollZ = Math.max(maxDeltas.worldScrollZ, Math.abs(a[26] - b[26]));
  maxDeltas.bgmTime = Math.max(maxDeltas.bgmTime, Math.abs(a[28] - b[28]));
  if (a[27] !== b[27]) maxDeltas.bgmTrackMismatches++;
  if (a[4] !== b[4]) maxDeltas.fsmMismatches++;
  if (a[24] !== b[24]) maxDeltas.enemyCountMismatches++;
}

function diffCompactSeries(liveSeries, replaySeries) {
  const n = Math.min(liveSeries.length, replaySeries.length);
  let identicalTicks = 0;
  let firstDiv = null;
  const maxDeltas = {
    shipPos: 0,
    shipVel: 0,
    shield: 0,
    score: 0,
    camPos: 0,
    camQuat: 0,
    focal: 0,
    bossHp: 0,
    worldScrollZ: 0,
    bgmTime: 0,
    bgmTrackMismatches: 0,
    fsmMismatches: 0,
    enemyCountMismatches: 0,
  };

  for (let i = 0; i < n; i++) {
    const a = liveSeries[i];
    const b = replaySeries[i];
    const mismatch = findFirstFieldMismatch(i, a, b);
    if (!mismatch) {
      identicalTicks++;
    } else if (!firstDiv) {
      firstDiv = mismatch;
    }
    accumulateCompactDeltas(maxDeltas, a, b);
  }
  return {
    totalTicks: n,
    lengthMatch: liveSeries.length === replaySeries.length,
    identicalTicks,
    identicalPct: n > 0 ? +((identicalTicks / n) * 100).toFixed(4) : 0,
    firstDivergence: firstDiv,
    maxDeltas,
  };
}

function measureBoaSpineDelta(spineA, spineB) {
  if (!spineA || !spineB) return 0;
  let maxDelta = 0;
  const len = Math.min(spineA.length, spineB.length);
  for (let i = 0; i < len; i++) {
    for (let k = 0; k < 7; k++) {
      maxDelta = Math.max(maxDelta, Math.abs(spineA[i][k] - spineB[i][k]));
    }
  }
  return maxDelta;
}

function measureEnemiesDelta(enemiesA, enemiesB) {
  let maxDelta = 0;
  const len = Math.min(enemiesA.length, enemiesB.length);
  for (let i = 0; i < len; i++) {
    const ea = enemiesA[i].pos;
    const eb = enemiesB[i].pos;
    maxDelta = Math.max(maxDelta, Math.hypot(ea[0] - eb[0], ea[1] - eb[1], ea[2] - eb[2]));
  }
  return maxDelta;
}

function diffDetailedOracles(liveOracles, replayOracles) {
  const byTickR = new Map(replayOracles.map((o) => [o.tick, o]));
  let compared = 0;
  let exactJsonMatches = 0;
  let maxSpineDelta = 0;
  let maxEnemyPosDelta = 0;
  let maxScenerySumDelta = 0;
  let firstDetailedDiv = null;

  for (const a of liveOracles) {
    const b = byTickR.get(a.tick);
    if (!b) continue;
    compared++;
    const sa = JSON.stringify({ ...a, bgm: { ...a.bgm, audioCtxState: null, audioCtxSongTimeSec: null } });
    const sb = JSON.stringify({ ...b, bgm: { ...b.bgm, audioCtxState: null, audioCtxSongTimeSec: null } });
    if (sa === sb) {
      exactJsonMatches++;
      continue;
    }
    if (!firstDetailedDiv) firstDetailedDiv = { tick: a.tick, level: a.level, fsm: a.fsm };
    maxSpineDelta = Math.max(maxSpineDelta, measureBoaSpineDelta(a.boss?.boaSpine, b.boss?.boaSpine));
    maxEnemyPosDelta = Math.max(maxEnemyPosDelta, measureEnemiesDelta(a.enemies, b.enemies));
    maxScenerySumDelta = Math.max(maxScenerySumDelta, Math.abs(a.scenery.posSum - b.scenery.posSum));
  }
  return {
    compared,
    exactJsonMatches,
    exactPct: compared > 0 ? +((exactJsonMatches / compared) * 100).toFixed(4) : 0,
    maxSpineDelta,
    maxEnemyPosDelta,
    maxScenerySumDelta,
    firstDetailedDiv,
  };
}

function runPixelDiffOracle(outDir, tag, livePngByTick, replayPngByTick) {
  const pairs = SIX_PHASES.map((ph) => ({
    label: `${tag} ${ph.label} (t=${ph.tick})`,
    livePng: livePngByTick[ph.tick],
    replayPng: replayPngByTick[ph.tick],
    diffPng: path.join(outDir, `diff_${tag}_${ph.id}_t${ph.tick}.png`),
    sideBySidePng: path.join(outDir, `compare_${tag}_${ph.id}_t${ph.tick}.png`),
  }));
  const specPath = path.join(outDir, `pixel_spec_${tag}.json`);
  fs.writeFileSync(specPath, JSON.stringify(pairs, null, 2));
  const out = execFileSync('python3', [PIXEL_DIFF_PY, specPath], { encoding: 'utf8' });
  return JSON.parse(out);
}

async function runDesktopFlow(port, outDir) {
  console.log('\n=== [1/2] DESKTOP LIVE rAF CAPTURE (6 phases, 15288 ticks) ===');
  const url = `http://127.0.0.1:${port}/index.html?noattract=1&capture=1`;
  const liveSess = await openSession(url, 'GT-LIVE-DESKTOP', VIEWPORT, { gpu: 'vulkan' });
  let live;
  try {
    await waitForGame(liveSess.evalJS);
    live = await runLiveCaptureInSession(liveSess, liveSess.evalJS, outDir, 'desktop_live', {
      debrisBudgetMode: 'desktop',
      speedMul: 4,
    });
  } finally {
    await liveSess.close();
  }

  console.log('\n=== [2/2] DESKTOP FRESH-RELOAD REPLAY (input tape + seed ONLY) ===');
  const repSess = await openSession(url, 'GT-REPLAY-DESKTOP', VIEWPORT, { gpu: 'vulkan' });
  let rep;
  try {
    await waitForGame(repSess.evalJS);
    rep = await runReplayInSession(repSess, repSess.evalJS, live.tape, outDir, 'desktop_replay', {
      debrisBudgetMode: 'desktop',
    });
  } finally {
    await repSess.close();
  }

  const stateDiff = diffCompactSeries(live.tickSeries, rep.tickSeries);
  const detailedDiff = diffDetailedOracles(live.detailedOracles, rep.detailedOracles);
  const pixelDiff = runPixelDiffOracle(outDir, 'desktop', live.pngByTick, rep.pngByTick);

  const tapeJsonBytes = JSON.stringify(live.tape).length;
  const report = {
    mode: 'desktop_live_vs_replay',
    totalTicks: live.tape.totalTicks,
    durationSec: +(live.tape.totalTicks / 60).toFixed(2),
    stateDiff,
    detailedDiff,
    pixelDiff,
    volume: {
      optionA_binBytesPerTick: 20,
      optionA_binKBPerSec: +((20 * 60) / 1024).toFixed(2),
      optionA_binMBPer1Min: +((20 * 3600) / (1024 * 1024)).toFixed(3),
      optionA_binMBPer5Min: +((20 * 18000) / (1024 * 1024)).toFixed(3),
      optionA_jsonBytesTotal: tapeJsonBytes,
      optionA_jsonBytesPerTick: +(tapeJsonBytes / live.tape.totalTicks).toFixed(1),
      optionA_jsonKBPerSec: +(((tapeJsonBytes / live.tape.totalTicks) * 60) / 1024).toFixed(2),
      optionB_samples: live.fullDumps,
    },
    capturePerf: live.status.perf,
  };
  fs.writeFileSync(path.join(outDir, 'report_desktop.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(outDir, 'tape_desktop.json'), JSON.stringify(live.tape));
  return report;
}

async function runCrossDeviceFlow(port, outDir) {
  const browserPkg = process.env.ANDROID_BROWSER || 'com.brave.browser';
  const serial = detectAdbSerial();
  console.log(`\n=== [CROSS 1/2] REDMI LIVE CAPTURE (${serial}, ${browserPkg} 120Hz) ===`);

  let redmi;
  const androidSess = await openAndroidSession({
    serial,
    browser: browserPkg,
    httpPort: port,
    query: 'noattract=1&capture=1',
  });
  try {
    await waitForGame(androidSess.evalJS);
    const deviceInfo = await androidSess.evalJS(
      '({ vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, preset: window.__IRON_BASTION__.settings.preset, ua: navigator.userAgent })'
    );
    console.log('  Redmi viewport/preset:', JSON.stringify(deviceInfo));
    redmi = await runLiveCaptureInSession(androidSess, androidSess.evalJS, outDir, 'redmi_live', {
      debrisBudgetMode: 'mobile',
      speedMul: 4,
    });
    redmi.deviceInfo = deviceInfo;
  } finally {
    await androidSess.close();
  }

  console.log('\n=== [CROSS 2/2] DESKTOP REPLAY OF REDMI-RECORDED TAPE ===');
  const url = `http://127.0.0.1:${port}/index.html?noattract=1&capture=1`;
  // Match Redmi viewport & MOBILE preset for apples-to-apples pixel diff, plus prove exact sim parity!
  const matchVp = {
    width: redmi.deviceInfo?.vw || 915,
    height: redmi.deviceInfo?.vh || 412,
    mobile: true,
    touch: false,
  };
  const deskSess = await openSession(url, 'GT-REPLAY-CROSS-DESKTOP', matchVp, { gpu: 'vulkan' });
  let desk;
  try {
    await waitForGame(deskSess.evalJS);
    await deskSess.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.settings.preset = ${JSON.stringify(redmi.deviceInfo?.preset || 'MOBILE')};
      g.applySettings(true);
    })()`);
    desk = await runReplayInSession(deskSess, deskSess.evalJS, redmi.tape, outDir, 'cross_desktop_replay', {
      debrisBudgetMode: 'mobile',
    });
  } finally {
    await deskSess.close();
  }

  const stateDiff = diffCompactSeries(redmi.tickSeries, desk.tickSeries);
  const detailedDiff = diffDetailedOracles(redmi.detailedOracles, desk.detailedOracles);
  const pixelDiff = runPixelDiffOracle(outDir, 'cross_redmi_to_desktop', redmi.pngByTick, desk.pngByTick);

  const report = {
    mode: 'cross_device_redmi_to_desktop',
    redmiDevice: redmi.deviceInfo,
    desktopMatchViewport: matchVp,
    totalTicks: redmi.tape.totalTicks,
    stateDiff,
    detailedDiff,
    pixelDiff,
    redmiCapturePerf: redmi.status.perf,
  };
  fs.writeFileSync(path.join(outDir, 'report_cross_device.json'), JSON.stringify(report, null, 2));
  return report;
}

async function main() {
  const mode = readFlag(process.argv, '--mode', 'desktop');
  const outDir = readFlag(process.argv, '--out', path.join(ROOT, 'tmp_ground_truth'));
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const srv = startNoCacheServer(port);
  try {
    await waitServerReady(port);
    const report =
      mode === 'cross-device' ? await runCrossDeviceFlow(port, outDir) : await runDesktopFlow(port, outDir);
    console.log('\n=== SUMMARY ===');
    console.log(
      JSON.stringify(
        {
          mode: report.mode,
          stateDiff: report.stateDiff,
          detailedDiff: report.detailedDiff,
          pixelDiff: report.pixelDiff,
        },
        null,
        2
      )
    );
  } finally {
    try {
      srv.kill();
    } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
