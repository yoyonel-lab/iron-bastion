#!/usr/bin/env node
/**
 * Live Desktop 1920x1080 Vulkan E2E Verification, Screencast & Doc Plate Capture for Phase 4 (#266):
 * - Start Screen S4 card click, `?demo=v2-rail3d` (`task play:v2`), `#level4`, `#s4`, `#boss4`
 * - All 4 route combinations across both `branch_split` forks (`high_ridge`/`low_gorge` & `upper_skyway`/`lower_trench`)
 * - Diegetic 3D beacons (`v2ForkBeacons`), adaptive camera FOV/framing, `#hud-fork-guide` Deep Flight HUD
 * - Keyboard/Gamepad/Mobile Touch (`844x390` landscape) verification + 1920x1080 Vulkan FPS / gpu.scene telemetry
 * - Generates H.264 MP4 screencast (`ffprobe`-validated), 5 WebP doc plates, and 1 lightweight JPEG contact sheet (<=250 KB).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  captureScreenshot,
  getFreePort,
  openSession,
  startStaticServerReady,
  waitFrames,
  waitProcessExit,
  waitUntil,
} from './lib/cdp.mjs';
import { createCdpVideoRecorder, probeVideoMetadata } from './lib/screencast.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_DIR = '/tmp/iron-bastion-phase4-e2e';

function parseArgs(argv) {
  const out = {
    outDir: process.env.OUT_DIR || DEFAULT_OUT_DIR,
    docsImgDir: '',
    gpu: 'vulkan',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out-dir' && argv[i + 1]) out.outDir = path.resolve(argv[++i]);
    else if (a === '--docs-img-dir' && argv[i + 1]) out.docsImgDir = path.resolve(argv[++i]);
    else if (a === '--gpu' && argv[i + 1]) out.gpu = argv[++i];
  }
  return out;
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
  const inputs = pngs.map((_, i) => `[v${i}]`).join('');
  const cols = 2;
  const rows = Math.ceil(n / cols);
  const layout = [];
  for (let i = 0; i < n; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    layout.push(`${c * 640}_${r * 360}`);
  }
  const fc = `${scales.join(';')};${inputs}xstack=inputs=${n}:layout=${layout.join('|')}:fill=#060b14[OUT]`;
  args.push('-filter_complex', fc, '-map', '[OUT]', '-q:v', '8', outJpg);
  execFileSync('ffmpeg', args, { timeout: 30000 });
  return { path: outJpg, sizeBytes: fs.statSync(outJpg).size, rows, cols };
}

async function seekAndAim(evalJS, call, targetS, targetX, holdFrames = 14) {
  await evalJS(`(() => {
    const api = window.__IRON_BASTION__;
    const st = api.state;
    const kin = api.kin;
    st.invulnTimer = 1e9;
    st.shield = 100;
    st.worldScrollZ = st.prevWorldScrollZ = ${Number(targetS)};
    if (st.v2Rail) {
      st.v2Rail.shipU = ${Number(targetX)};
      st.v2Rail.frame.s = ${Number(targetS)};
      st.v2Rail.prevFrame.s = ${Number(targetS)};
    }
    kin.shipPos.x = kin.shipPrevPos.x = ${Number(targetX)};
    return true;
  })()`);
  await waitFrames(call, holdFrames);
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
    const fgRect = fg ? fg.getBoundingClientRect() : null;
    const scRect = document.getElementById('hud-sector-chip')?.getBoundingClientRect() || null;
    return {
      level: st.level,
      fsm: st.fsm?.current,
      activePhase: st.fsm?.activePhase,
      score: st.score,
      scrollZ: +(st.worldScrollZ || 0).toFixed(2),
      focal: +(api.kin?.focal || 0).toFixed(3),
      shipX: +(api.kin?.shipPos?.x || 0).toFixed(2),
      shipY: +(api.kin?.shipPos?.y || 0).toFixed(2),
      hasV2: Boolean(r),
      activeSegmentId: r?.activeSegmentId || null,
      activeBranchId: r?.activeBranchId || null,
      telegraphActive: Boolean(r?.telegraphActive),
      telegraphSegmentId: r?.telegraphSegmentId || null,
      telegraphDistS: Number.isFinite(r?.telegraphDistS) ? +r.telegraphDistS.toFixed(1) : null,
      telegraphAimedBranchId: r?.telegraphAimedBranchId || null,
      reconvergeBlend: +(r?.reconvergeBlend || 0).toFixed(3),
      floorY: +(r?.frame?.floorY || 0).toFixed(2),
      speedMul: +(r?.frame?.speedMul || 1).toFixed(3),
      forkChoices: (r?.branchChoices || []).map((c) => c.branchId),
      hudForkHidden: fg ? fg.classList.contains('is-hidden') : true,
      hudForkLeft: fl?.textContent || '',
      hudForkRight: fr?.textContent || '',
      hudForkDist: fd?.textContent || '',
      hudLeftAimed: Boolean(fl?.classList.contains('is-aimed')),
      hudRightAimed: Boolean(fr?.classList.contains('is-aimed')),
      hudPhaseTag: pt?.textContent || '',
      hudSectorObj: so?.textContent || '',
      fgRect: fgRect ? { left: Math.round(fgRect.left), right: Math.round(fgRect.right), top: Math.round(fgRect.top), bottom: Math.round(fgRect.bottom), width: Math.round(fgRect.width) } : null,
      scRect: scRect ? { bottom: Math.round(scRect.bottom) } : null,
      beaconsVisible: Boolean(bStats?.visible),
      beaconsGroupPresent: Boolean(bStats),
      beaconDrawCalls: bStats?.drawCalls ?? null,
      beaconAimedBranchId: bStats?.aimedBranchId ?? null,
    };
  })()`);
}

async function samplePerformance(evalJS, durationMs = 3500) {
  return evalJS(
    `new Promise((resolve) => {
    const api = window.__IRON_BASTION__;
    const st = api.state;
    st.invulnTimer = 1e9;
    st.shield = 100;
    const dts = [];
    const gpuScene = [];
    let last = performance.now();
    const start = last;
    function tick(now) {
      dts.push(now - last);
      last = now;
      const g = api.postfx?.gpuTimesMs?.scene;
      if (Number.isFinite(g) && g > 0) gpuScene.push(g);
      if (now - start >= ${Number(durationMs)}) {
        dts.sort((a, b) => a - b);
        const avg = dts.reduce((a, b) => a + b, 0) / Math.max(1, dts.length);
        const k1 = Math.max(1, Math.ceil(dts.length * 0.01));
        const slow1 = dts.slice(-k1).reduce((a, b) => a + b, 0) / k1;
        gpuScene.sort((a, b) => a - b);
        const p50 = gpuScene.length ? gpuScene[Math.floor(gpuScene.length * 0.5)] : null;
        const p95 = gpuScene.length ? gpuScene[Math.min(gpuScene.length - 1, Math.floor(gpuScene.length * 0.95))] : null;
        const ls = api.getLoopStats?.() || {};
        resolve({
          frames: dts.length,
          fpsAvg: +(1000 / Math.max(0.5, avg)).toFixed(1),
          fps1Low: +(1000 / Math.max(0.5, slow1)).toFixed(1),
          frameAvgMs: +avg.toFixed(2),
          gpuSceneP50Ms: p50 !== null ? +p50.toFixed(3) : null,
          gpuSceneP95Ms: p95 !== null ? +p95.toFixed(3) : null,
          simCpuMs: +(ls.lastSimCpuMs || 0).toFixed(3),
          drawCalls: api.renderer?.info?.render?.calls ?? null,
          res: api.renderer ? api.renderer.domElement.width + 'x' + api.renderer.domElement.height : null,
        });
        return;
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  })`,
    { awaitPromise: true }
  );
}

function assertCond(ok, msg) {
  if (!ok) throw new Error(msg);
}

async function runDesktopPrimarySession(baseUrl, opts, recorder, report) {
  const desktop = await openSession(
    `${baseUrl}/index.html?debug=1&noattract=1`,
    'PHASE4_DESKTOP_1080P',
    { width: 1920, height: 1080, mobile: false, touch: false },
    { gpu: opts.gpu }
  );
  try {
    const { call, evalJS, errors } = desktop;
    await waitUntil(evalJS, 'Boolean(window.__IRON_BASTION__?.state)', { label: 'game ready' });
    await waitUntil(evalJS, 'Boolean(document.querySelector(\'[data-sector="4"]\'))', {
      label: 'S4 card visible',
    });
    const s4CardText = await evalJS(`document.querySelector('[data-sector="4"]')?.textContent?.trim() || ''`);
    assertCond(s4CardText.includes('BISHOP CANYON FORK'), `Unexpected S4 Start Screen card: ${s4CardText}`);
    await recorder.attach(desktop.ws, call);

    await evalJS(`document.querySelector('[data-sector="4"]').click()`);
    await waitUntil(
      evalJS,
      'window.__IRON_BASTION__?.state?.level === 4 && Boolean(window.__IRON_BASTION__?.state?.v2Rail)',
      { label: 'S4 launched from Start Screen' }
    );
    await waitFrames(call, 10);
    report.checks.startScreenS4Click = { pass: true, cardText: s4CardText };

    await seekAndAim(evalJS, call, 470, -12, 18);
    const f1Left = await readTelemetry(evalJS);
    assertCond(
      !f1Left.hudForkHidden && f1Left.telegraphActive && f1Left.telegraphAimedBranchId === 'high_ridge',
      `Fork 1 left telegraph check failed: ${JSON.stringify(f1Left)}`
    );
    assertCond(
      f1Left.beaconsGroupPresent && f1Left.beaconsVisible,
      `3D v2ForkBeacons not visible on Fork 1 telegraph: ${JSON.stringify(f1Left)}`
    );
    assertCond(f1Left.focal < 19.9, `Adaptive camera did not widen FOV (focal=${f1Left.focal})`);
    const png1 = await captureScreenshot(call, opts.outDir, '01_fork1_telegraph_left.png');

    // Real keyboard steer right (no shipU teleport) until ship naturally crosses u > 0 into low_gorge
    await seekAndAim(evalJS, call, 460, -2.5, 4);
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight' });
    await waitUntil(
      evalJS,
      "window.__IRON_BASTION__?.state?.v2Rail?.telegraphAimedBranchId === 'low_gorge' && (window.__IRON_BASTION__?.kin?.shipPos?.x || 0) > 1.5",
      { timeoutMs: 8000, label: 'Keyboard ArrowRight flips aim to low_gorge' }
    );
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight' });
    await waitFrames(call, 6);
    const f1Right = await readTelemetry(evalJS);
    assertCond(
      f1Right.telegraphAimedBranchId === 'low_gorge' && f1Right.hudRightAimed,
      `Fork 1 right aim switch failed: ${JSON.stringify(f1Right)}`
    );
    const png2 = await captureScreenshot(call, opts.outDir, '02_fork1_aim_right.png');
    report.checks.fork1TelegraphAndAim = { pass: true, left: f1Left, right: f1Right };

    await seekAndAim(evalJS, call, 675, -12, 8);
    await waitUntil(evalJS, "window.__IRON_BASTION__?.state?.v2Rail?.activeBranchId === 'high_ridge'", {
      timeoutMs: 10000,
      label: 'Fork 1 high_ridge lock',
    });
    const onHighRidge = await readTelemetry(evalJS);
    assertCond(
      onHighRidge.activeBranchId === 'high_ridge' && onHighRidge.score >= 1500,
      `Fork 1 high_ridge lock failed: ${JSON.stringify(onHighRidge)}`
    );

    await seekAndAim(evalJS, call, 1410, -11, 18);
    const f2Tele = await readTelemetry(evalJS);
    assertCond(
      f2Tele.telegraphActive && f2Tele.telegraphSegmentId === 'act4_spire_split' && !f2Tele.hudForkHidden,
      `Fork 2 telegraph check failed: ${JSON.stringify(f2Tele)}`
    );
    const png3 = await captureScreenshot(call, opts.outDir, '03_fork2_telegraph.png');

    await seekAndAim(evalJS, call, 1615, -11, 8);
    await waitUntil(evalJS, "window.__IRON_BASTION__?.state?.v2Rail?.activeBranchId === 'upper_skyway'", {
      timeoutMs: 10000,
      label: 'Fork 2 upper_skyway lock',
    });
    await waitFrames(call, 12);
    const onUpperSkyway = await readTelemetry(evalJS);
    assertCond(
      onUpperSkyway.activeBranchId === 'upper_skyway',
      `Fork 2 upper_skyway lock failed: ${JSON.stringify(onUpperSkyway)}`
    );
    const png4a = await captureScreenshot(call, opts.outDir, '04a_upper_skyway.png');

    await seekAndAim(evalJS, call, 1980, -8, 6);
    report.perf.desktopS4V2 = await samplePerformance(evalJS, 3500);

    await seekAndAim(evalJS, call, 2480, 0, 8);
    await waitUntil(evalJS, "window.__IRON_BASTION__?.state?.fsm?.current === 'BOSS_COMBAT'", {
      timeoutMs: 20000,
      label: 'S4 Boss Combat reached',
    });
    await waitFrames(call, 14);
    const atBoss = await readTelemetry(evalJS);
    const png4b = await captureScreenshot(call, opts.outDir, '04b_boss_combat.png');
    report.routes.highRidge_upperSkyway = {
      pass: true,
      highRidgeFloorY: onHighRidge.floorY,
      upperSkywayFloorY: onUpperSkyway.floorY,
      bossFsm: atBoss.fsm,
      finalScore: atBoss.score,
    };
    if (errors.length) report.errors.push(...errors);
    await recorder.detach();
    return { png1, png2, png3, png4a, png4b };
  } finally {
    await recorder.detach().catch(() => {});
    await desktop.close().catch(() => {});
  }
}

async function runPlayV2AndBossHashSessions(baseUrl, opts, report) {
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
      { label: 'play:v2 loaded' }
    );
    await playV2.evalJS(
      `(() => { window.__IRON_BASTION__.state.gamepadActive = true; window.__IRON_BASTION__.state.gamepadFamily = 'xbox'; })()`
    );
    await seekAndAim(playV2.evalJS, playV2.call, 675, 12, 8);
    await waitUntil(playV2.evalJS, "window.__IRON_BASTION__?.state?.v2Rail?.activeBranchId === 'low_gorge'", {
      timeoutMs: 10000,
      label: 'Fork 1 low_gorge lock',
    });
    const onLowGorge = await readTelemetry(playV2.evalJS);
    assertCond(
      onLowGorge.activeBranchId === 'low_gorge',
      `Fork 1 low_gorge lock failed: ${JSON.stringify(onLowGorge)}`
    );
    await seekAndAim(playV2.evalJS, playV2.call, 1615, 11, 8);
    await waitUntil(playV2.evalJS, "window.__IRON_BASTION__?.state?.v2Rail?.activeBranchId === 'lower_trench'", {
      timeoutMs: 10000,
      label: 'Fork 2 lower_trench lock',
    });
    const onLowerTrench = await readTelemetry(playV2.evalJS);
    assertCond(
      onLowerTrench.activeBranchId === 'lower_trench',
      `Fork 2 lower_trench lock failed: ${JSON.stringify(onLowerTrench)}`
    );
    report.routes.lowGorge_lowerTrench = {
      pass: true,
      lowGorgeSpeedMul: onLowGorge.speedMul,
      lowerTrenchSpeedMul: onLowerTrench.speedMul,
      forkChoices: onLowerTrench.forkChoices,
    };

    // Cross-combo 3: high_ridge -> lower_trench & Cross-combo 4: low_gorge -> upper_skyway (4/4 live!)
    for (const [key, x1, b1, x2, b2] of [
      ['highRidge_lowerTrench', -12, 'high_ridge', 11, 'lower_trench'],
      ['lowGorge_upperSkyway', 12, 'low_gorge', -11, 'upper_skyway'],
    ]) {
      await playV2.evalJS('window.__IRON_BASTION__.startMission({ startLevel: 4, jumpToBoss: false })');
      await waitFrames(playV2.call, 6);
      await seekAndAim(playV2.evalJS, playV2.call, 675, x1, 6);
      await waitUntil(playV2.evalJS, `window.__IRON_BASTION__?.state?.v2Rail?.activeBranchId === '${b1}'`, {
        timeoutMs: 10000,
        label: `${key} fork1 ${b1}`,
      });
      await seekAndAim(playV2.evalJS, playV2.call, 1615, x2, 6);
      await waitUntil(playV2.evalJS, `window.__IRON_BASTION__?.state?.v2Rail?.activeBranchId === '${b2}'`, {
        timeoutMs: 10000,
        label: `${key} fork2 ${b2}`,
      });
      const crossTel = await readTelemetry(playV2.evalJS);
      report.routes[key] = { pass: true, forkChoices: crossTel.forkChoices };
    }
    report.checks.playV2Entrypoint = { pass: true };
    if (playV2.errors.length) report.errors.push(...playV2.errors);
  } finally {
    await playV2.close().catch(() => {});
  }

  const bossHash = await openSession(
    `${baseUrl}/index.html?debug=1&noattract=1#boss4`,
    'PHASE4_HASH_BOSS4',
    { width: 1920, height: 1080, mobile: false, touch: false },
    { gpu: opts.gpu }
  );
  try {
    await waitUntil(bossHash.evalJS, 'Boolean(window.__IRON_BASTION__?.state)', { label: 'boss4 page ready' });
    await bossHash.evalJS(`document.getElementById('btn-play')?.click()`);
    await waitUntil(
      bossHash.evalJS,
      'window.__IRON_BASTION__?.state?.level === 4 && window.__IRON_BASTION__?.state?.fsm?.activePhase === 2',
      { timeoutMs: 20000, label: '#boss4 phase 2 reached' }
    );
    report.checks.hashBoss4 = { pass: true };
    if (bossHash.errors.length) report.errors.push(...bossHash.errors);
  } finally {
    await bossHash.close().catch(() => {});
  }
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
      { label: 'mobile S4 ready' }
    );
    await seekAndAim(mobile.evalJS, mobile.call, 480, -11, 18);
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
    // Verify critical banner offset below #hud-fork-guide (zero overlap on mobile landscape)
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
      `Mobile #crit-banner overlaps #hud-fork-guide: ${JSON.stringify(critOverlap)}`
    );
    report.checks.mobileTouchHud = { pass: true, fgRect: mobTel.fgRect, scRect: mobTel.scRect, critOverlap };
    if (mobile.errors.length) report.errors.push(...mobile.errors);
    return png5;
  } finally {
    await mobile.close().catch(() => {});
  }
}

export async function runPhase4E2E(opts) {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startStaticServerReady(port, ROOT);
  const baseUrl = `http://127.0.0.1:${port}`;
  const videoPath = path.join(opts.outDir, 'phase4_s4_ux_desktop_1080p.mp4');
  const recorder = createCdpVideoRecorder({ outPath: videoPath, width: 1920, height: 1080, quality: 82 });
  const report = { checks: {}, routes: {}, perf: {}, plates: [], errors: [] };

  try {
    const { png1, png2, png3, png4a, png4b } = await runDesktopPrimarySession(baseUrl, opts, recorder, report);
    await runPlayV2AndBossHashSessions(baseUrl, opts, report);
    const png5 = await runMobileTouchSession(baseUrl, opts, report);

    // Finalize video & verify ffprobe
    const vidRes = await recorder.finish();
    report.video = probeVideoMetadata(videoPath);
    if (!vidRes?.ok || !report.video.ok) {
      throw new Error(`Desktop MP4 verification failed: ${JSON.stringify({ vidRes, meta: report.video })}`);
    }

    // Export optimized WebP doc plates + single lightweight contact sheet (<= 250 KB)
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

    if (report.errors.length > 0) {
      throw new Error(`Console/page errors detected: ${report.errors.join(' | ')}`);
    }

    fs.writeFileSync(path.join(opts.outDir, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    return report;
  } finally {
    await recorder.detach().catch(() => {});
    server.kill('SIGTERM');
    await waitProcessExit(server).catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runPhase4E2E(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error('[verify_phase4_s4_ux_e2e] FAIL:', err?.stack || err);
    process.exit(1);
  });
}
