#!/usr/bin/env node
/**
 * Formal WebGL2 Shadow / AO / GI Transition Glitch Probe (`task probe:shadow-transitions`).
 * Captures frame-by-frame telemetry + luminance pop deltas + keyframe PNGs across:
 *   1. S1 BOSS_APPROACH -> BOSS_REVEAL -> BOSS_COMBAT (Phase 2)
 *   2. S2 BOSS_APPROACH -> BOSS_REVEAL -> BOSS_COMBAT (Phase 2)
 *   3. S3 Waterfall drop (plateauY 14 -> 0) + S3 BOSS_APPROACH -> BOSS_REVEAL -> BOSS_COMBAT
 *   4. Sector swaps (S1 -> S2, S2 -> S3) & retrySector (resetState)
 *
 * Usage: OUT_DIR=/tmp/iron-bastion-shadow-transitions node scripts/probe_shadow_transitions.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-shadow-transitions';
const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };

async function startServeSh(port) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {
      // retry until server listens
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed to start on port ${port}`);
}

const HELPERS_JS = `(() => {
  if (window.__TRANS_PROBE__) return true;
  const cvs = document.createElement('canvas');
  cvs.width = 160;
  cvs.height = 90;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  let prevLuma = null;

  function sampleFrameLuma() {
    const src = window.__IRON_BASTION__?.renderer?.domElement;
    if (!src) return { mean: 0, maxDelta: 0, rmsDelta: 0 };
    ctx.drawImage(src, 0, 0, cvs.width, cvs.height);
    const data = ctx.getImageData(0, 0, cvs.width, cvs.height).data;
    const n = cvs.width * cvs.height;
    const cur = new Float32Array(n);
    let sum = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const y = (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
      cur[i] = y;
      sum += y;
    }
    let maxDelta = 0;
    let sumSq = 0;
    if (prevLuma && prevLuma.length === n) {
      for (let i = 0; i < n; i++) {
        const d = Math.abs(cur[i] - prevLuma[i]);
        if (d > maxDelta) maxDelta = d;
        sumSq += d * d;
      }
    }
    prevLuma = cur;
    return { mean: +(sum / n).toFixed(4), maxDelta: +maxDelta.toFixed(4), rmsDelta: +Math.sqrt(sumSq / n).toFixed(4) };
  }

  function resetLuma() {
    prevLuma = null;
  }

  function readTelemetry() {
    const g = window.__IRON_BASTION__;
    const st = g.state;
    const sh = g.getStaticShadowStats?.() || {};
    const dbg = g.staticShadows?.getDebugState?.() || {};
    const U = dbg.uniforms || {};
    const ws = sh.waterSoftShadow || {};
    const gi = g.getGiStats?.() || {};
    const ao = g.getAoStats?.() || {};
    const bao = g.getBakedAoSectorStats?.() || {};
    const wfZ = g.jungleSceneryList?.waterfallRig?.currPos?.z ?? null;
    const luma = sampleFrameLuma();
    return {
      t: +(st.simTime || 0).toFixed(3),
      lvl: st.level,
      fsm: st.fsm?.current || '',
      phase: st.fsm?.activePhase ?? 1,
      approach: Boolean(st.bossApproachActive),
      py: +(st.plateauY || 0).toFixed(2),
      wfZ: wfZ !== null ? +wfZ.toFixed(1) : null,
      shStr: +(U.uStaticShadowParams?.value?.x ?? 0).toFixed(3),
      shPer: +(U.uStaticShadowParams?.value?.y ?? 0),
      shScrollZ: +(sh.scrollDeltaZ ?? 0).toFixed(2),
      bakes: sh.bakesTotal ?? 0,
      bakeMode: sh.lastBakeMode || 'none',
      wfFade: +(sh.waterfallFade ?? 1).toFixed(3),
      bMode: +(U.uBossShadowParams?.value?.x ?? 0).toFixed(3),
      bossAct: Boolean(sh.bossShadowActive),
      heroAct: Boolean(sh.heroFocusActive),
      heroFade: +(sh.heroFocusFade ?? 0).toFixed(3),
      wAct: Boolean(ws.ready),
      wPhase: ws.activePhase || 0,
      wDes: ws.desiredPhase || 0,
      wMix: +(ws.crossfadeMix ?? 0).toFixed(3),
      wXfade: Boolean(ws.crossfading),
      giReg: gi.regime || '',
      giAct: Boolean(gi.active),
      giFloorY: +(gi.floorY ?? 0).toFixed(2),
      giScrollZ: +(gi.scrollZ ?? 0).toFixed(2),
      cAoCnt: ao.contact?.activeCount ?? ao.activeCount ?? 0,
      cAoArwOp: +(ao.contact?.arwingOpacity ?? ao.arwingOpacity ?? 0).toFixed(3),
      bAoRes: bao.residentCount ?? 0,
      bAoExp: bao.expectedCount ?? 0,
      bAoBlend: bao.blendingCount ?? 0,
      vramKB: sh.vramKB ?? 0,
      lumaMean: luma.mean,
      lumaRms: luma.rmsDelta,
      lumaMax: luma.maxDelta,
    };
  }

  window.__TRANS_PROBE__ = { resetLuma, readTelemetry };
  return true;
})()`;

function inspectStep(p, c, idx, st) {
  const dBakes = c.bakes - p.bakes;
  if (dBakes > 0) st.totalBakes += dBakes;
  if (c.lumaRms > st.maxLumaRms) st.maxLumaRms = c.lumaRms;
  if (c.shStr < 0.01 && p.shStr >= 0.01 && c.wfFade > 0.05) {
    st.zeroShadowFrames++;
    st.anomalies.push({ idx, type: 'zero_shadow_drop', fsm: c.fsm, shStr: c.shStr, prevStr: p.shStr });
  }
  if (p.bMode < -0.15 && c.bMode >= 0) {
    st.heroHardCuts++;
    st.anomalies.push({ idx, type: 'hero_hard_cut', fsm: c.fsm, prevBMode: p.bMode, curBMode: c.bMode });
  }
  if (p.wAct && !c.wAct && p.lvl === c.lvl) {
    st.waterFallbacks++;
    st.anomalies.push({ idx, type: 'water_soft_fallback', fsm: c.fsm, wPhase: c.wPhase, wDes: c.wDes });
  }
  if (p.giReg && c.giReg && p.giReg !== c.giReg) {
    st.giRegimeSwitches++;
    st.anomalies.push({
      idx,
      type: 'gi_regime_switch',
      fsm: c.fsm,
      from: p.giReg,
      to: c.giReg,
      lumaRms: c.lumaRms,
      dGiScrollZ: +(c.giScrollZ - p.giScrollZ).toFixed(2),
    });
  }
  if (p.shPer !== c.shPer) {
    if (Math.abs(c.shScrollZ - p.shScrollZ) > 5) st.scrollJumps++;
    st.anomalies.push({
      idx,
      type: 'shadow_mode_switch',
      fsm: c.fsm,
      from: p.bakeMode,
      to: c.bakeMode,
      prevScrollZ: p.shScrollZ,
      curScrollZ: c.shScrollZ,
      lumaRms: c.lumaRms,
    });
  }
  if (dBakes > 0 && c.fsm !== 'STAGE_INTRO') {
    st.anomalies.push({
      idx,
      type: 'rebake',
      fsm: c.fsm,
      mode: c.bakeMode,
      py: c.py,
      wfZ: c.wfZ,
      lumaRms: c.lumaRms,
    });
  }
}

function analyzeTrace(samples) {
  const st = {
    anomalies: [],
    totalBakes: 0,
    maxLumaRms: 0,
    heroHardCuts: 0,
    zeroShadowFrames: 0,
    waterFallbacks: 0,
    giRegimeSwitches: 0,
    scrollJumps: 0,
  };
  for (let i = 1; i < samples.length; i++) inspectStep(samples[i - 1], samples[i], i, st);
  return { sampleCount: samples.length, ...st, maxLumaRms: +st.maxLumaRms.toFixed(4) };
}

async function waitReady(evalJS) {
  await evalJS(`(async () => {
    const g = window.__IRON_BASTION__;
    await g.staticShadows?.whenWaterSoftShadowReady?.();
    await g.whenBakedAoReady?.({ timeoutMs: 10000, instant: true }).catch(() => {});
    await g.precomputedGi?.readyPromise?.catch(() => {});
  })()`);
}

async function captureBossShot(call, tag, row, prevFsm, i, st) {
  const fsmChanged = row.fsm !== prevFsm;
  if (i === 0) st.shots.pre_approach = await captureScreenshot(call, outDir, `${tag}_01_pre_approach.png`);
  else if (fsmChanged && row.fsm === 'BOSS_APPROACH')
    st.shots.boss_approach_start = await captureScreenshot(call, outDir, `${tag}_02_boss_approach_start.png`);
  else if (!st.mid && row.fsm === 'BOSS_APPROACH' && i > 18) {
    st.mid = true;
    st.shots.boss_approach_mid = await captureScreenshot(call, outDir, `${tag}_03_boss_approach_mid.png`);
  } else if (fsmChanged && row.fsm === 'BOSS_REVEAL')
    st.shots.boss_reveal = await captureScreenshot(call, outDir, `${tag}_04_boss_reveal.png`);
  else if (fsmChanged && row.fsm === 'BOSS_COMBAT')
    st.shots.boss_combat_frame0 = await captureScreenshot(call, outDir, `${tag}_05_boss_combat_f0.png`);
  if (row.fsm !== 'BOSS_COMBAT') return false;
  st.combatTicks++;
  if (!st.settled && st.combatTicks === 10) {
    st.settled = true;
    st.shots.boss_combat_settled = await captureScreenshot(call, outDir, `${tag}_06_boss_combat_settled.png`);
  }
  return st.combatTicks >= 16;
}

async function runBossTransition(session, level, tag) {
  const { evalJS, call } = session;
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: ${level}, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    for (let i = 0; i < 60; i++) g.stepDeterministicFrame(2, false);
    if (${level} === 3 && g.jungleSceneryList?.waterfallRig) {
      g.jungleSceneryList.waterfallRig.currPos.z = 80;
      g.jungleSceneryList.waterfallRig.prevPos.z = 80;
      g.state.plateauY = 0;
      g.kin.shipPos.y = 6;
      g.kin.shipPrevPos.y = 6;
    }
    g.state.phaseTimer = Math.max(0, (g.state.phase1Duration || 44) - 3.6);
    g.stepDeterministicFrame(1, true);
    window.__TRANS_PROBE__.resetLuma();
  })()`);
  await waitReady(evalJS);
  await waitFrames(call, 2);

  const samples = [];
  const st = { shots: {}, mid: false, settled: false, combatTicks: 0 };
  let prevFsm = '';

  for (let i = 0; i < 110; i++) {
    const row = await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.state.invulnTimer = 9999;
      g.stepDeterministicFrame(4, true);
      return window.__TRANS_PROBE__.readTelemetry();
    })()`);
    samples.push(row);
    const done = await captureBossShot(call, tag, row, prevFsm, i, st);
    prevFsm = row.fsm;
    if (done) break;
  }

  return { summary: analyzeTrace(samples), shots: st.shots, samples };
}

async function runS3WaterfallTransition(session) {
  const { evalJS, call } = session;
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 3, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    for (let i = 0; i < 40; i++) g.stepDeterministicFrame(2, false);
    if (g.jungleSceneryList?.waterfallRig) {
      g.jungleSceneryList.waterfallRig.currPos.z = -305;
      g.jungleSceneryList.waterfallRig.prevPos.z = -305;
    }
    g.stepDeterministicFrame(1, true);
    window.__TRANS_PROBE__.resetLuma();
  })()`);
  await waitReady(evalJS);
  await waitFrames(call, 2);

  const samples = [];
  const shots = {};
  const milestones = [
    ['wf_far', (r) => r.wfZ >= -295],
    ['wf_fadeout', (r) => r.wfZ >= -255],
    ['wf_lip', (r) => r.wfZ >= -15],
    ['wf_mid_drop', (r) => r.py <= 8.0 && r.py >= 2.0],
    ['wf_basin_pre_fadein', (r) => r.wfZ >= 28 && r.wfZ < 38],
    ['wf_basin_settled', (r) => r.wfZ >= 62],
  ];
  const hit = new Set();

  for (let i = 0; i < 120; i++) {
    const row = await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.state.invulnTimer = 9999;
      g.stepDeterministicFrame(3, true);
      return window.__TRANS_PROBE__.readTelemetry();
    })()`);
    samples.push(row);
    for (const [name, pred] of milestones) {
      if (!hit.has(name) && pred(row)) {
        hit.add(name);
        shots[name] = await captureScreenshot(call, outDir, `s3_wf_${name}.png`);
      }
    }
    if (row.wfZ !== null && row.wfZ >= 72) break;
  }

  return { summary: analyzeTrace(samples), shots, samples };
}

async function runSectorSwapsAndRetry(session) {
  const { evalJS, call } = session;
  const results = {};

  async function sampleSwap(name, actionJs) {
    await evalJS(`(() => {
      window.__TRANS_PROBE__.resetLuma();
      ${actionJs}
    })()`);
    const samples = [];
    for (let i = 0; i < 12; i++) {
      const row = await evalJS(`(() => {
        const g = window.__IRON_BASTION__;
        g.state.invulnTimer = 9999;
        g.stepDeterministicFrame(2, true);
        return window.__TRANS_PROBE__.readTelemetry();
      })()`);
      samples.push(row);
      if (i === 0) results[`${name}_f0`] = await captureScreenshot(call, outDir, `swap_${name}_f0.png`);
      if (i === 11) results[`${name}_f11`] = await captureScreenshot(call, outDir, `swap_${name}_f11.png`);
    }
    await waitReady(evalJS);
    return {
      firstFrame: samples[0],
      lastFrame: samples[samples.length - 1],
      summary: analyzeTrace(samples),
      samples,
    };
  }

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    for (let i = 0; i < 30; i++) g.stepDeterministicFrame(2, true);
  })()`);
  await waitReady(evalJS);

  const s1ToS2 = await sampleSwap('s1_to_s2', 'window.__IRON_BASTION__.enterLevel2();');
  const s2ToS3 = await sampleSwap('s2_to_s3', 'window.__IRON_BASTION__.enterLevel3();');
  const retryS3 = await sampleSwap(
    'retry_s3',
    'window.__IRON_BASTION__.staticShadows?.resetState?.(); window.__IRON_BASTION__.startMission({ startLevel: 3, jumpToBoss: false });'
  );
  return { s1ToS2, s2ToS3, retryS3, shots: results };
}

async function runLiveHeroHandoffCheck(session) {
  const { evalJS } = session;
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    for (let i = 0; i < 60; i++) g.stepDeterministicFrame(2, false);
    g.state.phaseTimer = Math.max(0, (g.state.phase1Duration || 44) - 3.15);
    g.stepDeterministicFrame(1, true);
    const trace = [];
    for (let i = 0; i < 24; i++) {
      g.stepPhysics(1 / 60);
      g.staticShadows.update({
        state: g.state,
        boss: g.boss,
        canyonBoss: g.canyonBoss,
        boaBoss: g.boaBoss,
        camera: g.camera,
        alpha: 1,
        dtSec: 1 / 60,
        forceBake: false,
      });
      const bMode = +(g.staticShadows.getDebugState().uniforms.uBossShadowParams.value.x).toFixed(3);
      trace.push({ i, fsm: g.state.fsm.current, bMode });
    }
    let hardCuts = 0;
    for (let i = 1; i < trace.length; i++) {
      if (trace[i - 1].bMode < -0.15 && trace[i].bMode >= 0) hardCuts++;
    }
    return { hardCuts, trace };
  })()`);
}

async function captureS1RevealToCombatPair(session) {
  const { evalJS, call } = session;
  await evalJS(`(async () => {
    const g = window.__IRON_BASTION__;
    await g.ensureShadowTools();
    g.debugClock.loadPreset('s1_boss_entry');
    g.setShadowDebug(true);
    g.debugClock.seekToTick(319);
    await g.staticShadows?.whenWaterSoftShadowReady?.();
  })()`);
  const f319 = await evalJS(`window.__TRANS_PROBE__.readTelemetry()`);
  const shot319 = await captureScreenshot(call, outDir, 's1_f319_reveal_mask.png');
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.seekToTick(320);
  })()`);
  const f320 = await evalJS(`window.__TRANS_PROBE__.readTelemetry()`);
  const shot320 = await captureScreenshot(call, outDir, 's1_f320_combat_mask.png');
  await evalJS(`window.__IRON_BASTION__.setShadowDebug(false)`);
  return { f319, f320, shot319, shot320 };
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(`http://127.0.0.1:${port}/index.html?capture=1`, 'TRANS_PROBE', VIEWPORT, {
      gpu: 'vulkan',
    });
    await waitForGame(session.evalJS);
    await session.evalJS(HELPERS_JS);

    const report = {
      s1_boss: await runBossTransition(session, 1, 's1_boss'),
      s2_boss: await runBossTransition(session, 2, 's2_boss'),
      s3_waterfall: await runS3WaterfallTransition(session),
      s3_boss: await runBossTransition(session, 3, 's3_boss'),
      swaps: await runSectorSwapsAndRetry(session),
      liveHeroHandoff: await runLiveHeroHandoffCheck(session),
      s1RevealToCombat: await captureS1RevealToCombatPair(session),
      errors: session.errors,
    };

    const reportPath = path.join(outDir, 'shadow_transitions_report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

    const compact = {
      outDir,
      errors: report.errors.length,
      s1_boss: report.s1_boss.summary,
      s2_boss: report.s2_boss.summary,
      s3_waterfall: report.s3_waterfall.summary,
      s3_boss: report.s3_boss.summary,
      liveHeroHandoff: { hardCuts: report.liveHeroHandoff.hardCuts, samples: report.liveHeroHandoff.trace.length },
      swaps: {
        s1ToS2: { f0: report.swaps.s1ToS2.firstFrame, summary: report.swaps.s1ToS2.summary },
        s2ToS3: { f0: report.swaps.s2ToS3.firstFrame, summary: report.swaps.s2ToS3.summary },
        retryS3: { f0: report.swaps.retryS3.firstFrame, summary: report.swaps.retryS3.summary },
      },
    };
    console.log(JSON.stringify(compact, null, 2));
  } finally {
    if (session?.errors?.length) console.error('Session errors:', session.errors);
    if (session) await session.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
