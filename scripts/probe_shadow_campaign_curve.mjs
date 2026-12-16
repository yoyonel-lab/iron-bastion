#!/usr/bin/env node
/**
 * Continuous Shadow Coverage Curve Probe over Full Replay (`task probe:shadow-curve`).
 * Measures frame-by-frame Lit vs Shadowed surface pixel percentages in Shadow Mask mode
 * across `replays/campaign.ibr2` (S1 -> S2 -> S3, ~262s / 15709 ticks), annotates all
 * known transitions (STAGE_INTRO, CORRIDOR_PLAY, S3 Waterfall plateauY 14->0, BOSS_APPROACH,
 * BOSS_REVEAL, BOSS_COMBAT, BOSS_DEFEATED, STAGE_WARP), detects discontinuity spikes,
 * and generates a multi-panel dark-slate SVG chart + JSON report.
 *
 * Usage:
 *   OUT_DIR=/tmp/iron-bastion-shadow-curve node scripts/probe_shadow_campaign_curve.mjs
 *   STEP_TICKS=15 REPLAY=replays/campaign.ibr2 node scripts/probe_shadow_campaign_curve.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-shadow-curve';
const REPLAY_URL = process.env.REPLAY || 'replays/campaign.ibr2';
const STEP_TICKS = Math.max(1, Number.parseInt(process.env.STEP_TICKS || '15', 10) || 15);
const VIEWPORT = { width: 960, height: 540, mobile: false, touch: false };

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

const PAGE_SAMPLER_JS = `(() => {
  if (window.__SHADOW_CURVE__) return true;
  const W = 240;
  const H = 135;
  const cvs = document.createElement('canvas');
  cvs.width = W;
  cvs.height = H;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });

  function calibrateLitLuma() {
    const g = window.__IRON_BASTION__;
    const prevStr = g.settings.staticShadowStrength;
    g.settings.staticShadowStrength = 0;
    g.setShadowDebug(true);
    g.staticShadows?.update?.({ state: g.state, boss: g.boss, canyonBoss: g.canyonBoss, boaBoss: g.boaBoss, camera: g.camera, forceBake: true });
    g.postfx.render();
    ctx.drawImage(g.renderer.domElement, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;
    const lumas = [];
    for (let y = Math.floor(H * 0.45); y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = (y * W + x) * 4;
        const r = d[p], gr = d[p + 1], b = d[p + 2];
        if (Math.max(Math.abs(r - gr), Math.abs(gr - b), Math.abs(r - b)) <= 6) {
          lumas.push((r + gr + b) / (3 * 255));
        }
      }
    }
    lumas.sort((a, b) => a - b);
    const litRef = lumas.length ? lumas[Math.floor(lumas.length * 0.12)] : 0.62;
    g.settings.staticShadowStrength = prevStr;
    g.staticShadows?.update?.({ state: g.state, boss: g.boss, canyonBoss: g.canyonBoss, boaBoss: g.boaBoss, camera: g.camera, forceBake: true });
    return +litRef.toFixed(4);
  }

  function measureFrame(shadowThreshold) {
    const g = window.__IRON_BASTION__;
    const src = g.renderer.domElement;
    ctx.drawImage(src, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;
    const totalPx = W * H;
    let surfacePx = 0;
    let shadowedPx = 0;
    let litPx = 0;
    let sumLuma = 0;
    for (let p = 0; p < d.length; p += 4) {
      const r = d[p], gr = d[p + 1], b = d[p + 2];
      if (Math.max(Math.abs(r - gr), Math.abs(gr - b), Math.abs(r - b)) <= 8) {
        const y = (r + gr + b) / (3 * 255);
        surfacePx++;
        sumLuma += y;
        if (y < shadowThreshold) shadowedPx++;
        else litPx++;
      }
    }
    const st = g.state;
    const sh = g.getStaticShadowStats?.() || {};
    const dbg = g.staticShadows?.getDebugState?.() || {};
    const U = dbg.uniforms || {};
    const ws = sh.waterSoftShadow || {};
    const gi = g.getGiStats?.() || {};
    const wfZ = g.jungleSceneryList?.waterfallRig?.currPos?.z ?? null;
    const rep = g.getReplayStatus?.() || {};
    return {
      tick: rep.tick ?? Math.round((st.simTime || 0) * 60),
      t: +(st.simTime || 0).toFixed(2),
      lvl: st.level || 1,
      fsm: st.fsm?.current || '',
      phase: st.fsm?.activePhase ?? 1,
      approach: Boolean(st.bossApproachActive),
      py: +(st.plateauY || 0).toFixed(2),
      wfZ: wfZ !== null ? +wfZ.toFixed(1) : null,
      wfFade: +(sh.waterfallFade ?? 1).toFixed(3),
      bakes: sh.bakesTotal ?? 0,
      bakeMode: sh.lastBakeMode || 'none',
      bMode: +(U.uBossShadowParams?.value?.x ?? 0).toFixed(3),
      wAct: Boolean(ws.ready),
      wPhase: ws.activePhase || 0,
      giReg: gi.regime || '',
      surfacePx,
      shadowedPx,
      litPx,
      surfacePct: +((100 * surfacePx) / totalPx).toFixed(2),
      shadowedPct: surfacePx > 0 ? +((100 * shadowedPx) / surfacePx).toFixed(2) : 0,
      litPct: surfacePx > 0 ? +((100 * litPx) / surfacePx).toFixed(2) : 0,
      shadowedFramePct: +((100 * shadowedPx) / totalPx).toFixed(2),
      meanLuma: surfacePx > 0 ? +(sumLuma / surfacePx).toFixed(4) : 1,
      ended: Boolean(rep.ended || st.fsm?.current === 'VICTORY'),
    };
  }

  window.__SHADOW_CURVE__ = { calibrateLitLuma, measureFrame };
  return true;
})()`;

const FSM_BAND_COLORS = {
  STAGE_INTRO: { fill: 'rgba(56,189,248,0.14)', stroke: '#38bdf8', short: 'INTRO' },
  BOSS_APPROACH: { fill: 'rgba(251,191,36,0.16)', stroke: '#fbbf24', short: 'APPROACH' },
  BOSS_REVEAL: { fill: 'rgba(249,115,22,0.18)', stroke: '#f97316', short: 'REVEAL' },
  BOSS_COMBAT: { fill: 'rgba(244,63,94,0.13)', stroke: '#f43f5e', short: 'BOSS' },
  BOSS_DEFEATED: { fill: 'rgba(168,85,247,0.16)', stroke: '#a855f7', short: 'DEFEATED' },
  STAGE_WARP: { fill: 'rgba(226,232,240,0.18)', stroke: '#e2e8f0', short: 'WARP' },
};

function extractSegments(samples) {
  const segs = [];
  if (!samples.length) return segs;
  let cur = { lvl: samples[0].lvl, fsm: samples[0].fsm, t0: samples[0].t, t1: samples[0].t, i0: 0, i1: 0 };
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i];
    if (s.fsm !== cur.fsm || s.lvl !== cur.lvl) {
      cur.t1 = s.t;
      cur.i1 = i;
      segs.push(cur);
      cur = { lvl: s.lvl, fsm: s.fsm, t0: s.t, t1: s.t, i0: i, i1: i };
    } else {
      cur.t1 = s.t;
      cur.i1 = i;
    }
  }
  segs.push(cur);
  return segs;
}

function extractWaterfallBand(samples) {
  const s3 = samples.filter((s) => s.lvl === 3);
  const wf = s3.filter((s) => s.wfZ !== null && s.wfZ >= -310 && s.wfZ <= 60);
  if (!wf.length) return null;
  const drop = s3.filter((s) => s.py > 0.05 && s.py < 13.95);
  return {
    t0: wf[0].t,
    t1: wf[wf.length - 1].t,
    dropT0: drop[0]?.t ?? null,
    dropT1: drop[drop.length - 1]?.t ?? null,
  };
}

function analyzeCurve(samples) {
  const spikes = [];
  const bakeEvents = [];
  const giEvents = [];
  for (let i = 1; i < samples.length; i++) {
    const p = samples[i - 1];
    const c = samples[i];
    const dSh = +(c.shadowedPct - p.shadowedPct).toFixed(2);
    c.deltaShadowedPct = dSh;
    const absD = Math.abs(dSh);
    if (c.bakes > p.bakes)
      bakeEvents.push({ t: c.t, lvl: c.lvl, fsm: c.fsm, mode: c.bakeMode, dBakes: c.bakes - p.bakes });
    if (c.giReg && p.giReg && c.giReg !== p.giReg)
      giEvents.push({ t: c.t, lvl: c.lvl, fsm: c.fsm, from: p.giReg, to: c.giReg });
    if (absD >= 10) {
      spikes.push({
        t: c.t,
        tick: c.tick,
        lvl: c.lvl,
        fsm: c.fsm,
        prevFsm: p.fsm,
        fromPct: p.shadowedPct,
        toPct: c.shadowedPct,
        deltaPct: dSh,
        absDelta: +absD.toFixed(2),
        baked: c.bakes > p.bakes,
        wfFade: c.wfFade,
        py: c.py,
        bMode: c.bMode,
      });
    }
  }
  if (samples.length) samples[0].deltaShadowedPct = 0;
  spikes.sort((a, b) => b.absDelta - a.absDelta);

  const segments = extractSegments(samples);
  const segStats = segments.map((seg) => {
    const slice = samples.slice(seg.i0, seg.i1 + 1);
    const avgSh = slice.reduce((a, x) => a + x.shadowedPct, 0) / Math.max(1, slice.length);
    const maxSh = Math.max(...slice.map((x) => x.shadowedPct));
    const maxSpike = Math.max(...slice.map((x) => Math.abs(x.deltaShadowedPct || 0)));
    const bakes = (slice[slice.length - 1]?.bakes || 0) - (slice[0]?.bakes || 0);
    return {
      lvl: seg.lvl,
      fsm: seg.fsm,
      t0: seg.t0,
      t1: seg.t1,
      dur: +(seg.t1 - seg.t0).toFixed(1),
      avgShadowedPct: +avgSh.toFixed(1),
      maxShadowedPct: +maxSh.toFixed(1),
      maxStepDeltaPct: +maxSpike.toFixed(1),
      bakes,
    };
  });

  return {
    sampleCount: samples.length,
    durationSec: samples.length ? samples[samples.length - 1].t : 0,
    waterfallBand: extractWaterfallBand(samples),
    segments,
    segStats,
    bakeEvents,
    giEvents,
    topSpikes: spikes.slice(0, 20),
    spikesOver10Count: spikes.length,
  };
}

function buildPolyline(samples, xFn, yFn) {
  return samples.map((s) => `${xFn(s.t).toFixed(1)},${yFn(s).toFixed(1)}`).join(' ');
}

function renderBandsSvg(segments, wfBand, xFn, yTop, h, showLabels) {
  const parts = [];
  for (const seg of segments) {
    const style = FSM_BAND_COLORS[seg.fsm];
    if (!style) continue;
    const x0 = xFn(seg.t0);
    const w = Math.max(1.5, xFn(seg.t1) - x0);
    parts.push(
      `<rect x="${x0.toFixed(1)}" y="${yTop}" width="${w.toFixed(1)}" height="${h}" fill="${style.fill}"/>`
    );
    parts.push(
      `<line x1="${x0.toFixed(1)}" y1="${yTop}" x2="${x0.toFixed(1)}" y2="${yTop + h}" stroke="${style.stroke}" stroke-opacity="0.5" stroke-width="1" stroke-dasharray="3,3"/>`
    );
    if (showLabels && w >= 18) {
      parts.push(
        `<text x="${(x0 + 3).toFixed(1)}" y="${yTop + 13}" fill="${style.stroke}" font-size="9.5" font-weight="600">S${seg.lvl} ${style.short}</text>`
      );
    }
  }
  if (wfBand) {
    const x0 = xFn(wfBand.t0);
    const w = Math.max(2, xFn(wfBand.t1) - x0);
    parts.push(
      `<rect x="${x0.toFixed(1)}" y="${yTop}" width="${w.toFixed(1)}" height="${h}" fill="rgba(16,185,129,0.18)"/>`
    );
    if (showLabels) {
      parts.push(
        `<text x="${(x0 + 3).toFixed(1)}" y="${yTop + 26}" fill="#34d399" font-size="9.5" font-weight="700">S3 CASCADE (14→0m)</text>`
      );
    }
  }
  return parts.join('\n');
}

function buildSvgChart(samples, analysis, litRefLuma, shadowThreshold) {
  const W = 1600;
  const H = 1010;
  const ML = 70;
  const MR = 30;
  const PW = W - ML - MR;
  const maxT = Math.max(1, analysis.durationSec);
  const xFn = (t) => ML + (t / maxT) * PW;

  const p1 = { y: 120, h: 300 };
  const p2 = { y: 485, h: 200 };
  const p3 = { y: 750, h: 195 };
  const y1 = (pct) => p1.y + p1.h - (Math.max(0, Math.min(100, pct)) / 100) * p1.h;
  const y2 = (absD) => p2.y + p2.h - (Math.min(50, absD) / 50) * p2.h;
  const y3 = (v) => p3.y + p3.h * 0.5 - Math.max(-1, Math.min(1, v)) * (p3.h * 0.44);

  const shPts = buildPolyline(samples, xFn, (s) => y1(s.shadowedPct));
  const litPts = buildPolyline(samples, xFn, (s) => y1(s.litPct));
  const shArea = `${xFn(samples[0].t).toFixed(1)},${(p1.y + p1.h).toFixed(1)} ${shPts} ${xFn(samples[samples.length - 1].t).toFixed(1)},${(p1.y + p1.h).toFixed(1)}`;
  const dPts = buildPolyline(samples, xFn, (s) => y2(Math.abs(s.deltaShadowedPct || 0)));
  const bModePts = buildPolyline(samples, xFn, (s) => y3(s.bMode));
  const wfPts = buildPolyline(samples, xFn, (s) => y3(s.wfFade));
  const pyPts = buildPolyline(samples, xFn, (s) => y3(s.py / 14));

  const xTicks = [];
  for (let t = 0; t <= maxT; t += 20) {
    const x = xFn(t).toFixed(1);
    xTicks.push(
      `<line x1="${x}" y1="${p1.y}" x2="${x}" y2="${p3.y + p3.h}" stroke="#1e293b" stroke-width="1"/>` +
        `<text x="${x}" y="${p3.y + p3.h + 20}" fill="#94a3b8" font-size="11" text-anchor="middle">${t}s</text>`
    );
  }
  const bakeTicks = analysis.bakeEvents
    .map(
      (b) =>
        `<line x1="${xFn(b.t).toFixed(1)}" y1="${p1.y + p1.h - 12}" x2="${xFn(b.t).toFixed(1)}" y2="${p1.y + p1.h}" stroke="#e879f9" stroke-width="2"/>`
    )
    .join('\n');
  const topSpikeDots = analysis.topSpikes
    .slice(0, 6)
    .map((sp) => {
      const x = xFn(sp.t).toFixed(1);
      const y = y2(sp.absDelta).toFixed(1);
      return `<circle cx="${x}" cy="${y}" r="3.5" fill="#fb7185"/><text x="${(+x + 5).toFixed(1)}" y="${(+y - 4).toFixed(1)}" fill="#fda4af" font-size="9.5">${sp.t}s (${sp.deltaPct > 0 ? '+' : ''}${sp.deltaPct}%)</text>`;
    })
    .join('\n');

  const bandLegend = [
    ['#38bdf8', 'INTRO'],
    ['#fbbf24', 'BOSS_APPROACH'],
    ['#f97316', 'BOSS_REVEAL'],
    ['#f43f5e', 'BOSS_COMBAT'],
    ['#a855f7', 'BOSS_DEFEATED'],
    ['#e2e8f0', 'STAGE_WARP'],
    ['#34d399', 'S3 CASCADE (14→0m)'],
  ]
    .map(
      ([col, label], idx) =>
        `<rect x="${ML + idx * 165}" y="70" width="12" height="12" rx="2" fill="${col}" fill-opacity="0.35" stroke="${col}" stroke-width="1.2"/>` +
        `<text x="${ML + idx * 165 + 18}" y="80" fill="#cbd5e1" font-size="11">${label}</text>`
    )
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="background:#0b1120;font-family:Inter,system-ui,sans-serif">
  <rect width="${W}" height="${H}" fill="#0b1120"/>
  <text x="${ML}" y="32" fill="#f8fafc" font-size="20" font-weight="700">Iron Bastion — Courbe Continue Ombres (Lit vs Shadowed) · Replay CAMPAIGN (${maxT}s · ${analysis.sampleCount} pts)</text>
  <text x="${ML}" y="52" fill="#94a3b8" font-size="12">Mode Shadow Mask calibré (litRef=${litRefLuma}, seuil ombre &lt; ${shadowThreshold}) · Pas=${STEP_TICKS} ticks (0.25s) · Bakes=${analysis.bakeEvents.length}</text>

  <!-- Légende Bandes de Transitions -->
  ${bandLegend}

  ${xTicks.join('\n  ')}
  ${renderBandsSvg(analysis.segments, analysis.waterfallBand, xFn, p1.y, p1.h, true)}
  ${renderBandsSvg(analysis.segments, analysis.waterfallBand, xFn, p2.y, p2.h, false)}
  ${renderBandsSvg(analysis.segments, analysis.waterfallBand, xFn, p3.y, p3.h, false)}

  <!-- Panel 1: Lit vs Shadowed % -->
  <text x="${ML}" y="${p1.y - 10}" fill="#e2e8f0" font-size="13" font-weight="600">1. Couverture Ombres Surfaces (%) — <tspan fill="#38bdf8">━ Shadowed %</tspan>   <tspan fill="#fbbf24">━ Lit %</tspan>   <tspan fill="#e879f9">│ Re-bake GPU</tspan></text>
  <rect x="${ML}" y="${p1.y}" width="${PW}" height="${p1.h}" fill="none" stroke="#334155"/>
  <line x1="${ML}" y1="${y1(50).toFixed(1)}" x2="${W - MR}" y2="${y1(50).toFixed(1)}" stroke="#334155" stroke-dasharray="4,4"/>
  <polygon points="${shArea}" fill="rgba(56,189,248,0.22)"/>
  <polyline points="${shPts}" fill="none" stroke="#38bdf8" stroke-width="2"/>
  <polyline points="${litPts}" fill="none" stroke="#fbbf24" stroke-width="1.6" stroke-opacity="0.9"/>
  ${bakeTicks}
  <text x="${ML - 8}" y="${p1.y + 12}" fill="#cbd5e1" font-size="11" text-anchor="end">100%</text>
  <text x="${ML - 8}" y="${y1(50).toFixed(1)}" fill="#94a3b8" font-size="11" text-anchor="end">50%</text>
  <text x="${ML - 8}" y="${p1.y + p1.h}" fill="#cbd5e1" font-size="11" text-anchor="end">0%</text>

  <!-- Panel 2: |Δ Shadowed %| Spike Detector -->
  <text x="${ML}" y="${p2.y - 10}" fill="#e2e8f0" font-size="13" font-weight="600">2. Détecteur de Pops (|Δ Shadowed %| / 0.25s) — <tspan fill="#fb7185">━ Amplitude Δ</tspan>   <tspan fill="#f43f5e">┄ Seuil alerte 10%</tspan></text>
  <rect x="${ML}" y="${p2.y}" width="${PW}" height="${p2.h}" fill="none" stroke="#334155"/>
  <line x1="${ML}" y1="${y2(10).toFixed(1)}" x2="${W - MR}" y2="${y2(10).toFixed(1)}" stroke="#f43f5e" stroke-dasharray="5,4" stroke-opacity="0.7"/>
  <polyline points="${dPts}" fill="none" stroke="#fb7185" stroke-width="1.6"/>
  ${topSpikeDots}
  <text x="${ML - 8}" y="${p2.y + 12}" fill="#cbd5e1" font-size="11" text-anchor="end">50%</text>
  <text x="${ML - 8}" y="${y2(10).toFixed(1)}" fill="#fb7185" font-size="11" text-anchor="end">10%</text>
  <text x="${ML - 8}" y="${p2.y + p2.h}" fill="#cbd5e1" font-size="11" text-anchor="end">0%</text>

  <!-- Panel 3: bMode, wfFade, plateauY -->
  <text x="${ML}" y="${p3.y - 10}" fill="#e2e8f0" font-size="13" font-weight="600">3. État Interne — <tspan fill="#c084fc">━ bMode (Hero &lt; 0 / Boss &gt; 0)</tspan>   <tspan fill="#22c55e">━ wfFade (1.0 continu)</tspan>   <tspan fill="#6ee7b7">┄ plateauY / 14</tspan></text>
  <rect x="${ML}" y="${p3.y}" width="${PW}" height="${p3.h}" fill="none" stroke="#334155"/>
  <line x1="${ML}" y1="${y3(0).toFixed(1)}" x2="${W - MR}" y2="${y3(0).toFixed(1)}" stroke="#475569" stroke-dasharray="4,4"/>
  <polyline points="${wfPts}" fill="none" stroke="#22c55e" stroke-width="1.8"/>
  <polyline points="${pyPts}" fill="none" stroke="#6ee7b7" stroke-width="1.6" stroke-dasharray="5,3"/>
  <polyline points="${bModePts}" fill="none" stroke="#c084fc" stroke-width="1.8"/>
  <text x="${ML - 8}" y="${y3(1).toFixed(1)}" fill="#cbd5e1" font-size="11" text-anchor="end">+1.0</text>
  <text x="${ML - 8}" y="${y3(0).toFixed(1)}" fill="#94a3b8" font-size="11" text-anchor="end">0.0</text>
  <text x="${ML - 8}" y="${y3(-1).toFixed(1)}" fill="#cbd5e1" font-size="11" text-anchor="end">-1.0</text>
</svg>`;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(`http://127.0.0.1:${port}/index.html?capture=1`, 'SHADOW_CURVE', VIEWPORT, {
      gpu: 'vulkan',
    });
    await waitForGame(session.evalJS);
    await session.evalJS(PAGE_SAMPLER_JS);
    await session.evalJS(`(async () => {
      const g = window.__IRON_BASTION__;
      document.querySelectorAll('#hud, .hud-root, #comms-box, #boss-hud, #controls-hint, #fps-counter').forEach((el) => { el.style.display = 'none'; });
      g.startMission({ startLevel: 1, jumpToBoss: false });
      for (let i = 0; i < 45; i++) g.stepDeterministicFrame(2, false);
      g.stepDeterministicFrame(1, true);
      await g.staticShadows?.whenWaterSoftShadowReady?.();
    })()`);

    const litRefLuma = await session.evalJS(`window.__SHADOW_CURVE__.calibrateLitLuma()`);
    const shadowThreshold = +(litRefLuma - 0.03).toFixed(4);
    await session.evalJS(`(async () => {
      const g = window.__IRON_BASTION__;
      await g.loadReplayFromUrl(${JSON.stringify(REPLAY_URL)}, { startTick: 0 });
      g.setShadowDebug(true);
      g.stepDeterministicFrame(15, true);
      await g.staticShadows?.whenWaterSoftShadowReady?.();
      await g.whenBakedAoReady?.({ timeoutMs: 10000, instant: true }).catch(() => {});
      await g.precomputedGi?.readyPromise?.catch(() => {});
    })()`);

    const samples = [];
    const maxSteps = Math.ceil(16200 / STEP_TICKS);
    for (let i = 0; i < maxSteps; i++) {
      const row = await session.evalJS(`(() => {
        const g = window.__IRON_BASTION__;
        g.setShadowDebug(true);
        g.stepDeterministicFrame(${STEP_TICKS}, true);
        return window.__SHADOW_CURVE__.measureFrame(${shadowThreshold});
      })()`);
      samples.push(row);
      if (row.ended) break;
    }

    const analysis = analyzeCurve(samples);
    const svg = buildSvgChart(samples, analysis, litRefLuma, shadowThreshold);
    const svgPath = path.join(outDir, 'shadow_campaign_curve.svg');
    const jsonPath = path.join(outDir, 'shadow_campaign_curve.json');
    fs.writeFileSync(svgPath, svg);
    fs.writeFileSync(
      jsonPath,
      JSON.stringify(
        { replay: REPLAY_URL, stepTicks: STEP_TICKS, litRefLuma, shadowThreshold, analysis, samples },
        null,
        2
      )
    );

    console.log(
      JSON.stringify(
        {
          outDir,
          svgPath,
          litRefLuma,
          shadowThreshold,
          sampleCount: analysis.sampleCount,
          durationSec: analysis.durationSec,
          bakes: analysis.bakeEvents.length,
          spikesOver10: analysis.spikesOver10Count,
          waterfallBand: analysis.waterfallBand,
          segStats: analysis.segStats,
          topSpikes: analysis.topSpikes.slice(0, 12),
          errors: session.errors.length,
        },
        null,
        2
      )
    );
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
