import fs from 'node:fs';
import path from 'node:path';
import {
  getFreePort,
  startStaticServer,
  openSession,
  waitForGame,
  captureScreenshot,
  waitFrames,
  waitUntil,
} from './lib/cdp.mjs';

const DESKTOP_1600 = { width: 1600, height: 900, mobile: false, touch: false };
const MOBILE_390 = { width: 390, height: 844, mobile: true, touch: true };
const NARROW_390 = { width: 390, height: 844, mobile: false, touch: false };
const BRIGHT_SKY_RGB = [220, 238, 255];
const CRIT_RED_TINT_RGBA = [180, 30, 45, 0.34];

const EXPECTED_TOKENS = {
  '--bg0': '#04070D',
  '--bg1': '#0B1322',
  '--bg2': '#060B14',
  '--ink': '#EAF4FF',
  '--mut': '#B9C9DB',
  '--dim': '#8CA2B8',
  '--panel': 'rgba(9, 18, 32, 0.88)',
  '--panel2': 'rgba(6, 13, 26, 0.95)',
  '--line': 'rgba(140, 200, 255, 0.18)',
  '--line2': 'rgba(140, 200, 255, 0.32)',
  '--cyan': '#38D6FF',
  '--cyan2': '#8DEBFF',
  '--green': '#3BE8A8',
  '--amber': '#FFB020',
  '--red': '#FF4D5E',
  '--hostile': '#FF7A3D',
  '--cut': '14px',
};

const CONTRAST_PROBES = [
  { id: 'hud-vitals-label', sel: '.hud-top-left .vitals-row .lbl', panel: '.hud-top-left' },
  { id: 'hud-vitals-val', sel: '#shield-pct', panel: '.hud-top-left' },
  { id: 'hud-pill-weapon', sel: '#weapon-tier', panel: '.hud-top-left' },
  { id: 'hud-pill-bombs', sel: '#bombs-pill', panel: '.hud-top-left' },
  { id: 'hud-sector-main', sel: '#phase-tag', panel: '#hud-sector-chip .main' },
  { id: 'hud-sector-obj', sel: '#sector-obj', panel: '#sector-obj' },
  { id: 'hud-score-label', sel: '.score-box .score-head .lbl', panel: '.score-box' },
  { id: 'hud-score-val', sel: '#score-val', panel: '.score-box' },
  { id: 'hud-mission-clock', sel: '#mission-clock', panel: '.score-box' },
  { id: 'hud-hints-text', sel: '#hud-hints', panel: '#hud-hints' },
  { id: 'hud-hints-kbd', sel: '#hud-hints kbd', panel: '#hud-hints' },
  { id: 'hud-dev-btn', sel: '#btn-settings', panel: '.hud-dev-bar' },
  { id: 'hud-comms-speaker', sel: '#comms-speaker', panel: '#comms-box' },
  { id: 'hud-comms-tag', sel: '#comms-tag', panel: '#comms-box' },
  { id: 'hud-comms-text', sel: '#comms-text', panel: '#comms-box' },
];

const BOSS_CONTRAST_PROBES = [
  { id: 'boss-eyebrow', sel: '#boss-eyebrow', panel: '#boss-panel' },
  { id: 'boss-name', sel: '#boss-label', panel: '#boss-panel' },
  { id: 'boss-pct', sel: '#boss-pct', panel: '#boss-panel' },
  { id: 'boss-phase-on', sel: '#boss-panel .phase-chip.on', panel: '#boss-panel' },
  { id: 'boss-clock', sel: '#boss-clock', panel: '#boss-panel' },
  { id: 'boss-core-chip', sel: '#boss-core-chip', panel: '#boss-core-chip' },
];

const CRITICAL_CONTRAST_PROBES = [
  { id: 'crit-banner-text', sel: '#crit-banner-text', panel: '#crit-banner' },
  { id: 'crit-sector-main', sel: '#phase-tag', panel: '#hud-sector-chip .main' },
  { id: 'crit-sector-obj', sel: '#sector-obj', panel: '#sector-obj' },
  { id: 'crit-shield-pct', sel: '#shield-pct', panel: '.hud-top-left' },
  { id: 'crit-shield-chip', sel: '#shield-status', panel: '.hud-top-left' },
  { id: 'crit-airframe-pct', sel: '#airframe-pct', panel: '.hud-top-left' },
  { id: 'crit-airframe-chip', sel: '#airframe-status', panel: '.hud-top-left' },
  { id: 'crit-hints-text', sel: '#hud-hints', panel: '#hud-hints' },
  { id: 'crit-hints-kbd', sel: '#hud-hints kbd', panel: '#hud-hints' },
  { id: 'crit-comms-speaker', sel: '#comms-speaker', panel: '#comms-box' },
  { id: 'crit-comms-tag', sel: '#comms-tag', panel: '#comms-box' },
  { id: 'crit-comms-text', sel: '#comms-text', panel: '#comms-box' },
];

const TRANSITION_CONTRAST_PROBES = [
  { id: 'trans-eyebrow', sel: '#sector-eyebrow', panel: '.sect-banner' },
  { id: 'trans-title', sel: '#sector-title', panel: '.sect-banner' },
  { id: 'trans-name', sel: '#sector-name', panel: '.sect-banner' },
  { id: 'trans-desc', sel: '#sector-desc', panel: '.sect-banner' },
  { id: 'trans-countdown', sel: '#sector-countdown', panel: '.sect-banner' },
  { id: 'trans-score-lbl', sel: '.sect-score .lbl', panel: '.sect-score' },
  { id: 'trans-score-val', sel: '#sector-score-val', panel: '.sect-score' },
];

const PAUSE_CONTRAST_PROBES = [
  { id: 'pause-title', sel: '#pause-title', panel: '#settings-drawer' },
  { id: 'pause-chip', sel: '#pause-mission-chip', panel: '#settings-drawer' },
  { id: 'pause-esc-hint', sel: '#pause-esc-hint', panel: '#settings-drawer' },
  { id: 'pause-tab-on', sel: '#tab-btn-graphics', panel: '#settings-drawer' },
  { id: 'pause-tab-off', sel: '#tab-btn-controls', panel: '#settings-drawer' },
  { id: 'pause-row-lbl', sel: '#pause-tab-graphics .p-k .lbl', panel: '#settings-drawer' },
  { id: 'pause-row-desc', sel: '#pause-tab-graphics .p-k p', panel: '#settings-drawer' },
  { id: 'pause-slider-pct', sel: '#val-res-scale', panel: '#settings-drawer' },
  { id: 'pause-btn-resume', sel: '#btn-pause-resume', panel: '#btn-pause-resume' },
  { id: 'pause-btn-restart', sel: '#btn-pause-restart', panel: '#btn-pause-restart' },
  { id: 'pause-btn-abort', sel: '#btn-pause-abort', panel: '#btn-pause-abort' },
  { id: 'pause-btn-fs', sel: '#btn-pause-fullscreen', panel: '#btn-pause-fullscreen' },
];

const VICTORY_CONTRAST_PROBES = [
  { id: 'win-eyebrow', sel: '#end-eyebrow', panel: '#end-report-card' },
  { id: 'win-title', sel: '#end-title', panel: '#end-report-card' },
  { id: 'win-summary', sel: '#end-summary', panel: '#end-report-card' },
  { id: 'win-rank-badge', sel: '#end-rank-badge', panel: '#end-rank-badge' },
  { id: 'win-rank-title', sel: '#end-rank-title', panel: '#end-report-card' },
  { id: 'win-rank-criteria', sel: '#end-rank-criteria', panel: '#end-report-card' },
  { id: 'win-stat-val', sel: '#end-stat-score', panel: '#end-report-card' },
  { id: 'win-bd-line', sel: '#end-bd-base-lbl', panel: '#end-report-card' },
  { id: 'win-bd-total', sel: '#end-bd-total-val', panel: '#end-report-card' },
  { id: 'win-btn-replay', sel: '#btn-replay', panel: '#btn-replay' },
  { id: 'win-btn-select', sel: '#btn-mission-select', panel: '#btn-mission-select' },
  { id: 'win-btn-next', sel: '#btn-next-sector', panel: '#btn-next-sector' },
];

const DEFEAT_CONTRAST_PROBES = [
  { id: 'fail-eyebrow', sel: '#end-eyebrow', panel: '#end-report-card' },
  { id: 'fail-title', sel: '#end-title', panel: '#end-report-card' },
  { id: 'fail-summary', sel: '#end-summary', panel: '#end-report-card' },
  { id: 'fail-tip-text', sel: '#end-tip-text', panel: '.tip-box' },
  { id: 'fail-stat-val', sel: '#end-fail-score', panel: '#end-report-card' },
  { id: 'fail-btn-retry', sel: '#btn-retry-sector', panel: '#btn-retry-sector' },
  { id: 'fail-btn-newrun', sel: '#btn-replay', panel: '#btn-replay' },
  { id: 'fail-btn-select', sel: '#btn-mission-select', panel: '#btn-mission-select' },
];

const TITLE_CONTRAST_PROBES = [
  { id: 'title-top-eyebrow', sel: '#start-screen .bf-eyebrow', panel: '#start-screen' },
  { id: 'title-top-h1', sel: '#start-screen .bf-logo h1', panel: '#start-screen' },
  { id: 'title-top-sub', sel: '#start-screen .bf-logo h1 small', panel: '#start-screen' },
  { id: 'title-chip-bgm', sel: '#bf-bgm-chip', panel: '#bf-bgm-chip' },
  { id: 'title-brief-eyebrow', sel: '#start-screen .brief-card .eyebrow', panel: '#start-screen .brief-card' },
  { id: 'title-brief-subtitle', sel: '#start-screen .brief-card .subtitle', panel: '#start-screen .brief-card' },
  { id: 'title-brief-lastrun', sel: '#last-run-note', panel: '#start-screen .brief-card' },
  { id: 'title-cta-text', sel: '#btn-play', panel: '#btn-play' },
  { id: 'title-cta-kbd', sel: '#btn-play kbd', panel: '#btn-play kbd' },
  { id: 'title-mission-tag', sel: '#btn-start-level1 .tag', panel: '#btn-start-level1' },
  { id: 'title-mission-title', sel: '#btn-start-level1 h4', panel: '#btn-start-level1' },
  { id: 'title-mission-rec', sel: '#sector-badge-1', panel: '#sector-badge-1' },
  { id: 'title-boss-cap', sel: '#start-screen .boss-row .cap', panel: '#start-screen' },
  { id: 'title-boss-chip', sel: '#btn-start-boss2', panel: '#btn-start-boss2' },
  { id: 'title-ctrl-label', sel: '#start-screen .ctl-group .k', panel: '#start-screen .ctl-panel' },
  { id: 'title-ctrl-kbd', sel: '#start-screen .ctl-group kbd', panel: '#start-screen .ctl-panel' },
];

const DIGIT_SELECTORS = [
  '#shield-pct',
  '#boost-pct',
  '#airframe-pct',
  '#score-val',
  '#sector-score-val',
  '#sector-countdown',
  '#mission-clock',
  '#boss-pct',
  '#boss-clock',
  '#telemetry-badge',
];

function parseArgs(argv) {
  let outDir = process.env.OUT_DIR || '/tmp/iron-bastion-ui-probe';
  let tag = 'run';
  let gpu = 'swiftshader';
  let frames = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir' && argv[i + 1]) outDir = argv[++i];
    else if (argv[i] === '--tag' && argv[i + 1]) tag = argv[++i];
    else if (argv[i] === '--gpu' && argv[i + 1]) gpu = argv[++i];
    else if (argv[i] === '--frames' && argv[i + 1]) frames = Number.parseInt(argv[++i], 10);
  }
  if (!Number.isInteger(frames) || frames < 10) frames = gpu === 'vulkan' ? 300 : 45;
  return { outDir, tag, gpu, frames };
}

function parseRgba(cssColor) {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i.exec(cssColor || '');
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function blendOver(fgRgba, bgRgb) {
  const a = Math.max(0, Math.min(1, fgRgba[3]));
  return [
    fgRgba[0] * a + bgRgb[0] * (1 - a),
    fgRgba[1] * a + bgRgb[1] * (1 - a),
    fgRgba[2] * a + bgRgb[2] * (1 - a),
  ];
}

function relLuminance([r, g, b]) {
  const lin = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(rgb1, rgb2) {
  const l1 = relLuminance(rgb1);
  const l2 = relLuminance(rgb2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
}

function evaluateContrasts(samples, underLayer = null) {
  return samples.map((s) => {
    const fg = parseRgba(s.fg);
    const layers = (s.bgStack || []).map(parseRgba).filter(Boolean);
    if (!fg || layers.length === 0) return { id: s.id, ratioSky: null, ratioDark: null, fg: s.fg, bg: s.bgStack };
    let effSky = underLayer ? blendOver(underLayer, BRIGHT_SKY_RGB) : BRIGHT_SKY_RGB;
    let effDark = underLayer ? blendOver(underLayer, [11, 19, 34]) : [11, 19, 34];
    for (const layer of layers) {
      effSky = blendOver(layer, effSky);
      effDark = blendOver(layer, effDark);
    }
    const fgEffSky = blendOver(fg, effSky);
    const fgEffDark = blendOver(fg, effDark);
    return {
      id: s.id,
      ratioSky: contrastRatio(fgEffSky, effSky),
      ratioDark: contrastRatio(fgEffDark, effDark),
      fg: s.fg,
      bgStack: s.bgStack,
    };
  });
}

async function sampleStyles(evalJS, probes) {
  const json = JSON.stringify(probes);
  return evalJS(`(() => {
    const probes = ${json};
    return probes.map((p) => {
      const el = document.querySelector(p.sel);
      const pnl = document.querySelector(p.panel);
      const bgStack = [];
      let cur = pnl;
      while (cur && cur !== document.body) {
        const bg = getComputedStyle(cur).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') bgStack.unshift(bg);
        cur = cur.parentElement;
      }
      return {
        id: p.id,
        fg: el ? getComputedStyle(el).color : null,
        bgStack,
      };
    });
  })()`);
}

async function evalAsync(call, expression) {
  const res = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return res?.result?.value;
}

async function auditTokensAndFonts(call) {
  const expectedKeys = JSON.stringify(Object.keys(EXPECTED_TOKENS));
  const digitSels = JSON.stringify(DIGIT_SELECTORS);
  return evalAsync(
    call,
    `(async () => {
    await document.fonts.ready;
    const cs = getComputedStyle(document.documentElement);
    const tokens = {};
    for (const k of ${expectedKeys}) tokens[k] = cs.getPropertyValue(k).trim();
    const loadedFonts = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family);
    const digits = ${digitSels}.map((sel) => {
      const el = document.querySelector(sel);
      const st = el ? getComputedStyle(el) : null;
      return {
        sel,
        fontFamily: st ? st.fontFamily : null,
        fontVariantNumeric: st ? st.fontVariantNumeric : null,
      };
    });
    return { tokens, loadedFonts: [...new Set(loadedFonts)], digits };
  })()`
  );
}

function summarizeFrameSlice(slice) {
  if (slice.length === 0) return { frames: 0, avgFrameMs: 0, fpsAvg: 0, fps1PctLow: 0, maxMs: 0 };
  const sorted = [...slice].sort((a, b) => a - b);
  const avgMs = slice.reduce((a, b) => a + b, 0) / slice.length;
  const p99Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
  return {
    frames: slice.length,
    avgFrameMs: Number(avgMs.toFixed(2)),
    fpsAvg: Number((1000 / Math.max(0.1, avgMs)).toFixed(1)),
    fps1PctLow: Number((1000 / Math.max(0.1, p99Ms)).toFixed(1)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

async function sampleFlightPerf(call, frameCount = 45) {
  const raw = await evalAsync(
    call,
    `(async () => {
    const times = [];
    let last = performance.now();
    for (let i = 0; i < ${frameCount}; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      times.push(now - last);
      last = now;
    }
    const g = window.__IRON_BASTION__;
    const loopStats = g?.getLoopStats?.();
    return {
      times,
      simCpuMs: Number((loopStats?.lastSimCpuMs || 0).toFixed(3)),
      prepCpuMs: Number((loopStats?.lastPrepCpuMs || 0).toFixed(3)),
      subCpuMs: Number((loopStats?.lastSubCpuMs || 0).toFixed(3)),
    };
  })()`
  );
  const times = raw.times || [];
  const overall = summarizeFrameSlice(times);
  const early = summarizeFrameSlice(times.slice(0, Math.min(30, times.length)));
  const steady = summarizeFrameSlice(times.slice(Math.min(30, times.length)));
  const buckets = [];
  const bucketSize = Math.max(15, Math.floor(times.length / 5));
  for (let i = 0; i < times.length; i += bucketSize) {
    const end = Math.min(times.length, i + bucketSize);
    buckets.push({ range: `${i}-${end - 1}`, ...summarizeFrameSlice(times.slice(i, end)) });
  }
  const worstFrames = times
    .map((ms, frame) => ({ frame, ms: Number(ms.toFixed(2)) }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5);
  return {
    ...overall,
    simCpuMs: raw.simCpuMs,
    prepCpuMs: raw.prepCpuMs,
    subCpuMs: raw.subCpuMs,
    early,
    steady,
    buckets,
    worstFrames,
  };
}

function checkTokenParity(actualTokens) {
  const diffs = [];
  for (const [k, expected] of Object.entries(EXPECTED_TOKENS)) {
    const got = (actualTokens[k] || '').replaceAll(/\s+/g, '').toLowerCase();
    const exp = expected.replaceAll(/\s+/g, '').toLowerCase();
    if (got !== exp) diffs.push({ token: k, expected, actual: actualTokens[k] || '' });
  }
  return diffs;
}

async function measureHudCoverage(evalJS, viewportW = 1440, viewportH = 900) {
  return evalJS(`(() => {
    const ids = ['.hud-top-left', '.score-box', '#hud-sector-chip', '#boss-panel', '#boss-core-chip', '#hud-hints', '#comms-box', '.hud-dev-bar'];
    let totalArea = 0;
    const boxes = {};
    for (const sel of ids) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const st = getComputedStyle(el);
      if (st.display === 'none' || Number.parseFloat(st.opacity) < 0.05) continue;
      const r = el.getBoundingClientRect();
      const area = Math.round(r.width * r.height);
      boxes[sel] = { w: Math.round(r.width), h: Math.round(r.height), area };
      totalArea += area;
    }
    const refArea = ${viewportW} * ${viewportH};
    return { totalArea, pctAt1440x900: Number(((totalArea / refArea) * 100).toFixed(2)), boxes };
  })()`);
}

async function probeCriticalRecovery(session, outDir, tag) {
  // Regenerate shield above threshold via real G-Ring pickups (18% -> 46% -> 74%) + repair airframe
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.state.phaseTimer = 12;
    g.repairShipParts(6, 100);
    for (let k = 0; k < 2; k++) {
      const ring = g.arenas.acquireRing(false);
      ring.currPos.copy(g.kin.shipPos);
      ring.prevPos.copy(g.kin.shipPos);
      ring.mesh.visible = true;
      g.stepPhysics(1 / 60);
    }
  })()`);
  await waitFrames(session.call, 24);
  const recoveryState = await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      shield: Math.round(g.state.shield),
      airframePct: g.state.shipDamage?.perf?.integrityPct,
      vignetteActive: document.getElementById('crit-vignette')?.classList.contains('active'),
      damageArcActive: document.getElementById('damage-arc')?.classList.contains('active'),
      bannerHidden: document.getElementById('crit-banner')?.classList.contains('is-hidden'),
      shieldPulsing: document.getElementById('shield-bar')?.classList.contains('is-pulsing'),
      airframePulsing: document.getElementById('airframe-bar')?.classList.contains('is-pulsing'),
      shieldChipHidden: document.getElementById('shield-status')?.classList.contains('is-hidden'),
      sectorCrit: document.getElementById('hud-sector-chip')?.classList.contains('is-crit'),
      sectorObj: document.getElementById('sector-obj')?.textContent,
      hintsCrit: document.getElementById('hud-hints')?.classList.contains('is-crit'),
      hintText: document.getElementById('hud-hints')?.textContent,
      commsActive: document.getElementById('comms-box')?.classList.contains('active'),
      commsCrit: document.getElementById('comms-box')?.classList.contains('crit'),
      commsTag: document.getElementById('comms-tag')?.textContent,
      commsText: document.getElementById('comms-text')?.textContent,
    };
  })()`);
  const recoveryShot = await captureScreenshot(session.call, outDir, `${tag}_03b_recovered_1600x900.png`);
  return { recoveryState, recoveryShot };
}

async function captureCriticalAndTransition(session, outDir, tag, frames) {
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission(false);
    g.skipTransition();
    g.state.phaseInvulnTimer = 0;
    g.state.invulnTimer = 0;
    g.state.score = 4250;
    g.state.simTime = 151;
    g.state.phaseTimer = 10;
    g.state.boost = 42;
    g.state.weaponTier = 2;
    g.state.bombs = 2;
    g.state.shield = 28;
    g.state.ringCursor = 99;
    for (const r of g.arenas.allRingSlots) {
      r.currPos.set(0, 999, 999);
      r.prevPos.set(0, 999, 999);
      r.mesh.visible = false;
    }
    const bolt = g.arenas.projectilePool.acquire();
    bolt.fromPlayer = false;
    bolt.damage = 10;
    bolt.life = 2;
    bolt.vel.set(0, 0, 50);
    bolt.prevPos.copy(g.kin.shipPos);
    bolt.currPos.copy(g.kin.shipPos);
    g.damageShipPart('wing_tip_l', 30, 'terrain');
    g.stepPhysics(1 / 60);
    g.state.invulnTimer = 12.0;
    g.state.terrainInvulnTimer = 12.0;
    g.state.shipDamage.perf.integrityPct = 41;
  })()`);
  const perfCritical = await sampleFlightPerf(session.call, frames);
  const critSamples = await sampleStyles(session.evalJS, CRITICAL_CONTRAST_PROBES);
  const critState = await session.evalJS(`(() => ({
    vignetteActive: document.getElementById('crit-vignette')?.classList.contains('active'),
    damageArcActive: document.getElementById('damage-arc')?.classList.contains('active'),
    bannerVisible: !document.getElementById('crit-banner')?.classList.contains('is-hidden'),
    bannerText: document.getElementById('crit-banner-text')?.textContent,
    shieldPulsing: document.getElementById('shield-bar')?.classList.contains('is-pulsing'),
    sectorObj: document.getElementById('sector-obj')?.textContent,
    commsCrit: document.getElementById('comms-box')?.classList.contains('crit'),
    commsTag: document.getElementById('comms-tag')?.textContent,
    hintText: document.getElementById('hud-hints')?.textContent,
    shieldPct: document.getElementById('shield-pct')?.textContent,
  }))()`);
  const critShot = await captureScreenshot(session.call, outDir, `${tag}_03_critical_1600x900.png`);

  // Verify full recovery cycle BEFORE Escape dismiss so urgent comms auto-dismiss + unlock is empirically proved
  const recovery = await probeCriticalRecovery(session, outDir, tag);

  // Re-trigger critical briefly to verify Gamepad switches C -> LT
  const inputCheck = await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.state.shield = 20;
    g.state.simTime += 13;
    for (let i = 0; i < 65; i++) g.stepPhysics(1 / 60);
    window.dispatchEvent(new Event('gamepadconnected'));
    g.stepPhysics(1 / 60);
    return { shield: Math.round(g.state.shield) };
  })()`);
  await waitFrames(session.call, 4);
  const padCheck = await session.evalJS(`(() => {
    const padCritHint = document.getElementById('hud-hints')?.textContent || '';
    window.dispatchEvent(new Event('gamepaddisconnected'));
    return { padCritHint };
  })()`);
  critState.inputCheck = { ...inputCheck, ...padCheck };

  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission(true);
    g.skipTransition();
    g.state.score = 6400;
    g.state.phaseInvulnTimer = 0;
    g.boss.subPhase = 'B';
    g.boss.coreHp = 10;
    g.state.bombs = 1;
    g.triggerNovaBomb();
    for (let i = 0; i < 175; i++) g.stepPhysics(1 / 60);
  })()`);
  await waitFrames(session.call, 16);
  const transSamples = await sampleStyles(session.evalJS, TRANSITION_CONTRAST_PROBES);
  const transState = await session.evalJS(`(() => ({
    bannerActive: document.getElementById('sector-banner')?.classList.contains('active'),
    hudInTransition: document.getElementById('hud')?.classList.contains('in-transition'),
    eyebrow: document.getElementById('sector-eyebrow')?.textContent,
    title: document.getElementById('sector-title')?.textContent,
    name: document.getElementById('sector-name')?.textContent,
    desc: document.getElementById('sector-desc')?.textContent,
    countdown: document.getElementById('sector-countdown')?.textContent,
    score: document.getElementById('sector-score-val')?.textContent,
  }))()`);
  const transShot = await captureScreenshot(session.call, outDir, `${tag}_05_transition_1600x900.png`);

  await session.evalJS('window.__IRON_BASTION__.skipTransition()');
  await waitFrames(session.call, 4);
  const postTrans = await session.evalJS(`(() => ({
    bannerActive: document.getElementById('sector-banner')?.classList.contains('active'),
    hudInTransition: document.getElementById('hud')?.classList.contains('in-transition'),
    hudVisible: document.getElementById('hud')?.classList.contains('visible'),
  }))()`);
  return {
    critShot,
    recoveryShot: recovery.recoveryShot,
    transShot,
    critSamples,
    transSamples,
    critState,
    recoveryState: recovery.recoveryState,
    transState,
    postTrans,
    perfCritical,
  };
}

async function capturePauseAndReports(session, outDir, tag) {
  // Screen 06: Pause via Escape in active corridor flight — verify dt=0 (simTime & phaseTimer frozen), role=dialog, tabs, abort confirm
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission(false);
    g.skipTransition();
    g.state.score = 500;
    g.state.simTime = 134;
    g.state.phaseTimer = 18.5;
  })()`);
  await waitFrames(session.call, 4);
  await session.evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape' }))`);
  await waitFrames(session.call, 6);
  const pauseSnap1 = await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const dlg = document.getElementById('pause-screen');
    const card = document.getElementById('settings-drawer');
    return {
      active: dlg?.classList.contains('active'),
      role: dlg?.getAttribute('role'),
      ariaModal: dlg?.getAttribute('aria-modal'),
      title: document.getElementById('pause-title')?.textContent,
      chip: document.getElementById('pause-mission-chip')?.textContent,
      userPaused: Boolean(g.state.userPaused),
      simTime1: g.state.simTime,
      phaseTimer1: g.state.phaseTimer,
      debugUnlocked: document.body.classList.contains('debug-unlocked'),
      cardOverflowX: card ? card.scrollWidth > card.clientWidth : false,
      docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  })()`);
  await waitFrames(session.call, 18);
  const pauseFreeze = await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      simTime2: g.state.simTime,
      phaseTimer2: g.state.phaseTimer,
    };
  })()`);
  const pauseSamples = await sampleStyles(session.evalJS, PAUSE_CONTRAST_PROBES);
  const pauseShot = await captureScreenshot(session.call, outDir, `${tag}_06_pause_1600x900.png`);

  // Verify Escape resumes cleanly and simTime advances again
  await session.evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape' }))`);
  await waitFrames(session.call, 10);
  const resumeSnap = await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      pauseActiveAfterEsc: document.getElementById('pause-screen')?.classList.contains('active'),
      userPausedAfterEsc: Boolean(g.state.userPaused),
      simTimeAfterResume: g.state.simTime,
    };
  })()`);

  // Screen 07: Victory Report (trigger real final boss victory via Sector 1 carrier -> emit victory report preview)
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 3, jumpToBoss: true });
    g.skipTransition();
    g.state.simTime = 252;
    g.state.score = 13250;
    g.state.bombs = 1;
    g.state.runStats.enemiesKilled = 42;
    g.state.runStats.barbettesDestroyed = 2;
    g.state.runStats.gensDestroyed = 1;
    g.state.runStats.bombsUsed = 1;
    g.boaBoss.subPhase = 'B';
    g.boaBoss.coreHp = 10;
    g.triggerNovaBomb();
    for (let i = 0; i < 180; i++) g.stepPhysics(1 / 60);
  })()`);
  await waitFrames(session.call, 12);
  const victoryState = await session.evalJS(`(() => {
    const dlg = document.getElementById('end-screen');
    const card = document.getElementById('end-report-card');
    return {
      active: dlg?.classList.contains('active'),
      victory: dlg?.classList.contains('victory'),
      role: dlg?.getAttribute('role'),
      ariaModal: dlg?.getAttribute('aria-modal'),
      eyebrow: document.getElementById('end-eyebrow')?.textContent,
      title: document.getElementById('end-title')?.textContent,
      rank: document.getElementById('end-rank-badge')?.textContent,
      score: document.getElementById('end-stat-score')?.textContent,
      total: document.getElementById('end-bd-total-val')?.textContent,
      cardOverflowX: card ? card.scrollWidth > card.clientWidth : false,
      docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  })()`);
  const victorySamples = await sampleStyles(session.evalJS, VICTORY_CONTRAST_PROBES);
  const victoryShot = await captureScreenshot(session.call, outDir, `${tag}_07_victory_1600x900.png`);

  // Screen 08: Defeat Report (provoke real death via Sector 1 lethal hit + dive/detonate)
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission(false);
    g.skipTransition();
    g.state.phaseInvulnTimer = 0;
    g.state.invulnTimer = 0;
    g.state.simTime = 151;
    g.state.score = 4250;
    g.state.runStats.enemiesKilled = 12;
    g.state.shield = 5;
    const bolt = g.arenas.projectilePool.acquire();
    bolt.fromPlayer = false;
    bolt.damage = 25;
    bolt.life = 2;
    bolt.vel.set(0, 0, 50);
    bolt.prevPos.copy(g.kin.shipPos);
    bolt.currPos.copy(g.kin.shipPos);
    for (let i = 0; i < 165; i++) g.stepPhysics(1 / 60);
  })()`);
  await waitFrames(session.call, 12);
  const defeatState = await session.evalJS(`(() => {
    const dlg = document.getElementById('end-screen');
    const card = document.getElementById('end-report-card');
    return {
      active: dlg?.classList.contains('active'),
      defeat: dlg?.classList.contains('defeat'),
      role: dlg?.getAttribute('role'),
      ariaModal: dlg?.getAttribute('aria-modal'),
      eyebrow: document.getElementById('end-eyebrow')?.textContent,
      title: document.getElementById('end-title')?.textContent,
      subtitle: document.getElementById('end-summary')?.textContent,
      tip: document.getElementById('end-tip-text')?.textContent,
      retryText: document.getElementById('btn-retry-sector')?.textContent?.trim(),
      cardOverflowX: card ? card.scrollWidth > card.clientWidth : false,
      docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  })()`);
  const defeatSamples = await sampleStyles(session.evalJS, DEFEAT_CONTRAST_PROBES);
  const defeatShot = await captureScreenshot(session.call, outDir, `${tag}_08_defeat_1600x900.png`);

  // Verify 0 overflow at 1440x900 across Defeat, Pause, and Victory cards
  await session.call('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await waitFrames(session.call, 3);
  const overflow1440Defeat = await session.evalJS(`(() => {
    const c = document.getElementById('end-report-card');
    return {
      docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      cardOverflowX: c ? c.scrollWidth > c.clientWidth : false,
    };
  })()`);
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission(false);
    g.skipTransition();
    g.togglePause(true);
  })()`);
  await waitFrames(session.call, 3);
  const overflow1440Pause = await session.evalJS(`(() => {
    const c = document.getElementById('settings-drawer');
    return {
      docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      cardOverflowX: c ? c.scrollWidth > c.clientWidth : false,
    };
  })()`);
  await session.evalJS('window.__IRON_BASTION__.togglePause(false)');
  await session.call('Emulation.setDeviceMetricsOverride', {
    width: DESKTOP_1600.width,
    height: DESKTOP_1600.height,
    deviceScaleFactor: 1,
    mobile: false,
  });

  return {
    pauseShot,
    victoryShot,
    defeatShot,
    pauseSamples,
    victorySamples,
    defeatSamples,
    d5State: {
      pause: {
        ...pauseSnap1,
        ...pauseFreeze,
        timerFrozen:
          pauseFreeze.phaseTimer2 === pauseSnap1.phaseTimer1 && pauseFreeze.simTime2 === pauseSnap1.simTime1,
        ...resumeSnap,
        resumedCleanly:
          !resumeSnap.pauseActiveAfterEsc &&
          !resumeSnap.userPausedAfterEsc &&
          resumeSnap.simTimeAfterResume > pauseFreeze.simTime2,
      },
      victory: victoryState,
      defeat: defeatState,
      overflow1440: {
        pause: overflow1440Pause,
        defeat: overflow1440Defeat,
      },
    },
  };
}

async function verifyReducedMotionAndJourneys(session, frames) {
  await session.call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission(false);
    g.skipTransition();
    g.state.shield = 18;
    g.state.invulnTimer = 10;
    g.stepPhysics(1 / 60);
  })()`);
  await waitFrames(session.call, 4);
  const reducedMotion = await session.evalJS(`(() => ({
    matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    shieldBarAnim: getComputedStyle(document.getElementById('shield-bar')).animationName,
    shimmerAnim: getComputedStyle(document.querySelector('.sect-banner .shimmer i')).animationName,
    coreChipAnim: getComputedStyle(document.getElementById('boss-core-chip')).animationName,
  }))()`);
  const perfReducedMotion = await sampleFlightPerf(session.call, Math.min(frames, 60));
  await session.call('Emulation.setEmulatedMedia', { features: [] });

  const keyboardJourney = await evalAsync(
    session.call,
    `(async () => {
      const g = window.__IRON_BASTION__;
      const waitF = () => new Promise((r) => requestAnimationFrame(r));
      const sendKey = (code, shiftKey = false) =>
        window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, shiftKey, bubbles: true }));
      g.returnToMissionSelect();
      await waitF();
      const atTitle = document.getElementById('start-screen').classList.contains('active');
      sendKey('ArrowDown');
      const focusedStartId = document.activeElement?.id || null;
      sendKey('Enter');
      await waitF();
      await waitF();
      const started = g.state.started && document.getElementById('hud').classList.contains('visible');
      g.skipTransition();
      await waitF();
      sendKey('Escape');
      await waitF();
      const paused = document.getElementById('pause-screen').classList.contains('active') && g.state.userPaused;
      document.getElementById('tab-btn-graphics').focus();
      sendKey('ArrowRight');
      const pauseTabAfterArrow = g.getPauseMenu().getActiveTab();
      sendKey('Escape');
      await waitF();
      const resumed = !document.getElementById('pause-screen').classList.contains('active') && !g.state.userPaused;
      g.startMission({ startLevel: 3, jumpToBoss: true });
      g.skipTransition();
      g.boaBoss.subPhase = 'B';
      g.boaBoss.coreHp = 10;
      g.triggerNovaBomb();
      for (let i = 0; i < 180; i++) g.stepPhysics(1 / 60);
      g.state.endScreenGuardTimer = 0;
      await waitF();
      const victoryShown = document.getElementById('end-screen').classList.contains('victory');
      sendKey('Tab');
      const endTabFocused = document.activeElement?.id || null;
      document.getElementById('btn-mission-select').focus();
      sendKey('Enter');
      await waitF();
      const returnedToTitle = document.getElementById('start-screen').classList.contains('active');
      g.startMission(false);
      g.skipTransition();
      g.state.phaseInvulnTimer = 0;
      g.state.invulnTimer = 0;
      g.state.shield = 5;
      const bolt = g.arenas.projectilePool.acquire();
      bolt.fromPlayer = false;
      bolt.damage = 25;
      bolt.life = 2;
      bolt.vel.set(0, 0, 50);
      bolt.prevPos.copy(g.kin.shipPos);
      bolt.currPos.copy(g.kin.shipPos);
      for (let i = 0; i < 165; i++) g.stepPhysics(1 / 60);
      g.state.endScreenGuardTimer = 0;
      await waitF();
      const defeatShown = document.getElementById('end-screen').classList.contains('defeat');
      sendKey('Enter');
      await waitF();
      const retried = !document.getElementById('end-screen').classList.contains('active') && g.state.started;
      return {
        atTitle,
        focusedStartId,
        started,
        paused,
        pauseTabAfterArrow,
        resumed,
        victoryShown,
        endTabFocused,
        returnedToTitle,
        defeatShown,
        retried,
      };
    })()`
  );

  const gamepadJourney = await evalAsync(
    session.call,
    `(async () => {
      const g = window.__IRON_BASTION__;
      const waitF = () => new Promise((r) => requestAnimationFrame(r));
      const btns = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
      const pad = { connected: true, axes: [0, 0, 0, 0], buttons: btns };
      const origGetPads = navigator.getGamepads?.bind(navigator);
      navigator.getGamepads = () => [pad];
      window.dispatchEvent(new Event('gamepadconnected'));
      const tapBtn = async (idx) => {
        btns[idx].pressed = true;
        btns[idx].value = 1;
        g.gamepad.poll();
        await waitF();
        btns[idx].pressed = false;
        btns[idx].value = 0;
        g.gamepad.poll();
        await waitF();
      };
      try {
        g.returnToMissionSelect();
        await waitF();
        await tapBtn(0); // A launches mission
        const started = g.state.started;
        g.skipTransition();
        await waitF();
        await tapBtn(9); // START opens pause
        const paused = g.getPauseMenu().isPaused();
        await tapBtn(5); // RB cycles pause tab
        const tabAfterRb = g.getPauseMenu().getActiveTab();
        await tapBtn(1); // B resumes
        const resumed = !g.getPauseMenu().isPaused();
        return { started, paused, tabAfterRb, resumed };
      } finally {
        window.dispatchEvent(new Event('gamepaddisconnected'));
        if (origGetPads) navigator.getGamepads = origGetPads;
      }
    })()`
  );

  return { reducedMotion, perfReducedMotion, keyboardJourney, gamepadJourney };
}

async function runDesktopProbe(baseUrl, outDir, tag, gpu, frames) {
  const session = await openSession(`${baseUrl}?noattract=1`, `UI_${tag}_1600`, DESKTOP_1600, { gpu });
  try {
    await waitForGame(session.evalJS);
    await waitUntil(
      session.evalJS,
      'Number.parseFloat(getComputedStyle(document.getElementById("splash-screen")).opacity) === 0',
      { label: 'splash faded' }
    );
    await waitFrames(session.call, 4);
    const tokenAudit = await auditTokensAndFonts(session.call);
    const titleSamples = await sampleStyles(session.evalJS, TITLE_CONTRAST_PROBES);
    const titleShot = await captureScreenshot(session.call, outDir, `${tag}_01_title_1600x900.png`);

    await session.evalJS('document.getElementById("btn-play").click()');
    await waitUntil(
      session.evalJS,
      'document.getElementById("hud").classList.contains("visible") && Number.parseFloat(getComputedStyle(document.getElementById("start-screen")).opacity) === 0',
      { label: 'hud visible and start faded' }
    );
    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.skipTransition();
      g.state.invulnTimer = 20;
      g.state.terrainInvulnTimer = 20;
      g.state.phaseInvulnTimer = 0;
    })()`);
    await waitFrames(session.call, 24);
    const hudSamples = await sampleStyles(session.evalJS, CONTRAST_PROBES);
    const hudCoverageCorridor = await measureHudCoverage(session.evalJS);
    const defaultDebugHidden = await session.evalJS(`(() => ({
      telemetryDisplay: getComputedStyle(document.getElementById('telemetry-badge')).display,
      devBarDisplay: getComputedStyle(document.querySelector('.hud-dev-bar')).display,
      debugUnlocked: document.body.classList.contains('debug-unlocked'),
      showFps: document.body.classList.contains('show-fps'),
      hudVitalsAlpha: getComputedStyle(document.documentElement).getPropertyValue('--hud-vitals-alpha').trim(),
      hudTextShadow: getComputedStyle(document.documentElement).getPropertyValue('--hud-text-shadow').trim(),
      pulsingCount: document.querySelectorAll('.is-pulsing').length,
    }))()`);
    const hudShot = await captureScreenshot(session.call, outDir, `${tag}_02_hud_corridor_1600x900.png`);
    // Also sample high-contrast SOLID preset bare-alpha contrast for WCAG verification without text-shadow
    await session.evalJS(`(() => {
      const sel = document.getElementById('set-hud-style');
      if (sel) { sel.value = 'SOLID'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    })()`);
    await waitFrames(session.call, 2);
    const hudSamplesSolid = await sampleStyles(session.evalJS, CONTRAST_PROBES);
    await session.evalJS(`(() => {
      const sel = document.getElementById('set-hud-style');
      if (sel) { sel.value = 'GLASS'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    })()`);
    await waitFrames(session.call, 2);
    const perf = await sampleFlightPerf(session.call, frames);

    const d4 = await captureCriticalAndTransition(session, outDir, tag, frames);

    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.startMission(true);
      g.skipTransition();
      g.boss.subPhase = 'B';
      g.boss.coreHp = g.boss.coreMaxHp * 0.62;
      g.state.score = 12750;
      g.state.simTime = 221;
      for (let i = 0; i < 4; i++) g.stepPhysics(1 / 60);
    })()`);
    await waitFrames(session.call, 4);
    const bossSamples = await sampleStyles(session.evalJS, BOSS_CONTRAST_PROBES);
    const hudCoverageBoss = await measureHudCoverage(session.evalJS);
    const bossPulsingCount = await session.evalJS(`document.querySelectorAll('.is-pulsing').length`);
    const bossShot = await captureScreenshot(session.call, outDir, `${tag}_04_boss_1600x900.png`);

    const d5 = await capturePauseAndReports(session, outDir, tag);
    const journeys = await verifyReducedMotionAndJourneys(session, frames);

    return {
      shots: {
        titleShot,
        hudShot,
        critShot: d4.critShot,
        recoveryShot: d4.recoveryShot,
        bossShot,
        transShot: d4.transShot,
        pauseShot: d5.pauseShot,
        victoryShot: d5.victoryShot,
        defeatShot: d5.defeatShot,
      },
      d4State: {
        crit: d4.critState,
        recovery: d4.recoveryState,
        transition: d4.transState,
        postTransition: d4.postTrans,
      },
      d5State: d5.d5State,
      defaultDebugHidden,
      bossPulsingCount,
      ...journeys,
      tokenAudit,
      tokenDiffs: checkTokenParity(tokenAudit.tokens),
      hudCoverage: { corridor: hudCoverageCorridor, boss: hudCoverageBoss },
      contrasts: {
        title: evaluateContrasts(titleSamples),
        hud: evaluateContrasts(hudSamples),
        hudSolid: evaluateContrasts(hudSamplesSolid),
        critical: evaluateContrasts(d4.critSamples, CRIT_RED_TINT_RGBA),
        boss: evaluateContrasts(bossSamples),
        transition: evaluateContrasts(d4.transSamples),
        pause: evaluateContrasts(d5.pauseSamples),
        victory: evaluateContrasts(d5.victorySamples),
        defeat: evaluateContrasts(d5.defeatSamples, CRIT_RED_TINT_RGBA),
      },
      perf,
      perfCritical: d4.perfCritical,
      errors: session.errors,
    };
  } finally {
    await session.close();
  }
}

async function runMobileProbe(baseUrl, outDir, tag, gpu) {
  const session = await openSession(`${baseUrl}?noattract=1`, `UI_${tag}_390`, MOBILE_390, { gpu });
  try {
    await waitForGame(session.evalJS);
    await waitFrames(session.call, 4);
    const mobileShot = await captureScreenshot(session.call, outDir, `${tag}_04_mobile_390x844.png`);
    const overflow = await session.evalJS(`(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`);
    return { mobileShot, overflow, errors: session.errors };
  } finally {
    await session.close();
  }
}

async function runNarrowTitleProbe(baseUrl, outDir, tag, gpu) {
  const session = await openSession(`${baseUrl}?noattract=1`, `UI_${tag}_NARROW_390`, NARROW_390, { gpu });
  try {
    await waitForGame(session.evalJS);
    await waitUntil(
      session.evalJS,
      'Number.parseFloat(getComputedStyle(document.getElementById("splash-screen")).opacity) === 0',
      { label: 'narrow splash faded' }
    );
    await waitFrames(session.call, 4);
    const title390Shot = await captureScreenshot(session.call, outDir, `${tag}_05_title_390x844.png`);
    const layout = await session.evalJS(`(() => {
      const s = document.getElementById('start-screen');
      const brief = s.querySelector('.brief-card')?.getBoundingClientRect();
      const ctl = s.querySelector('.ctl-panel')?.getBoundingClientRect();
      return {
        docScrollW: document.documentElement.scrollWidth,
        docClientW: document.documentElement.clientWidth,
        startScrollW: s.scrollWidth,
        startClientW: s.clientWidth,
        startScrollH: s.scrollHeight,
        startClientH: s.clientHeight,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth || s.scrollWidth > s.clientWidth,
        stacked: Boolean(brief && ctl && ctl.top >= brief.bottom - 2),
      };
    })()`);
    await session.evalJS('document.getElementById("btn-play").click()');
    await waitUntil(
      session.evalJS,
      'document.getElementById("hud").classList.contains("visible") && Number.parseFloat(getComputedStyle(document.getElementById("start-screen")).opacity) === 0',
      {
        label: 'narrow hud visible',
      }
    );
    await waitFrames(session.call, 4);
    const hud390Shot = await captureScreenshot(session.call, outDir, `${tag}_06_hud_390x844.png`);
    const hudOverflow = await session.evalJS(`(() => {
      const vl = document.querySelector('.hud-top-left')?.getBoundingClientRect();
      const vr = document.querySelector('.hud-top-right')?.getBoundingClientRect();
      return {
        docScrollW: document.documentElement.scrollWidth,
        docClientW: document.documentElement.clientWidth,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        topHudOverlap: Boolean(vl && vr && vl.right > vr.left + 1 && vl.bottom > vr.top + 1),
      };
    })()`);

    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.state.phaseInvulnTimer = 0;
      g.state.invulnTimer = 0;
      g.state.shield = 20;
      g.state.shipDamage.perf.integrityPct = 41;
      for (let i = 0; i < 18; i++) g.stepPhysics(1 / 60);
      g.state.shipDamage.perf.integrityPct = 41;
    })()`);
    await waitFrames(session.call, 18);
    const crit390Shot = await captureScreenshot(session.call, outDir, `${tag}_07_critical_390x844.png`);
    const critOverflow = await session.evalJS(`(() => ({
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`);

    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.startMission(true);
      g.skipTransition();
      g.state.score = 6400;
      g.boss.subPhase = 'B';
      g.boss.coreHp = 10;
      g.state.bombs = 1;
      g.triggerNovaBomb();
      for (let i = 0; i < 175; i++) g.stepPhysics(1 / 60);
    })()`);
    await waitFrames(session.call, 16);
    const trans390Shot = await captureScreenshot(session.call, outDir, `${tag}_08_transition_390x844.png`);
    const transOverflow = await session.evalJS(`(() => ({
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`);

    // 390x844 Pause, Victory, and Defeat zero-overflow checks
    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.startMission(false);
      g.skipTransition();
      g.togglePause(true);
    })()`);
    await waitFrames(session.call, 6);
    const pause390Shot = await captureScreenshot(session.call, outDir, `${tag}_09_pause_390x844.png`);
    const pause390Overflow = await session.evalJS(`(() => {
      const c = document.getElementById('settings-drawer');
      const targets = [
        '#btn-pause-resume',
        '#btn-pause-restart',
        '#btn-pause-abort',
        '#btn-pause-fullscreen',
        '#tab-btn-graphics',
        '.preset-btn',
      ].map((sel) => {
        const r = document.querySelector(sel)?.getBoundingClientRect();
        return { sel, h: r ? Math.round(r.height) : 0 };
      });
      return {
        docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        cardOverflowX: c ? c.scrollWidth > c.clientWidth : false,
        scrollable: c ? c.scrollHeight >= c.clientHeight : false,
        minTargetHeight: Math.min(...targets.map((t) => t.h)),
        targets,
      };
    })()`);
    await session.evalJS('window.__IRON_BASTION__.togglePause(false)');

    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.startMission({ startLevel: 3, jumpToBoss: true });
      g.skipTransition();
      g.boaBoss.subPhase = 'B';
      g.boaBoss.coreHp = 10;
      g.triggerNovaBomb();
      for (let i = 0; i < 180; i++) g.stepPhysics(1 / 60);
    })()`);
    await waitFrames(session.call, 10);
    const victory390Shot = await captureScreenshot(session.call, outDir, `${tag}_10_victory_390x844.png`);
    const victory390Overflow = await session.evalJS(`(() => {
      const c = document.getElementById('end-report-card');
      return {
        docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        cardOverflowX: c ? c.scrollWidth > c.clientWidth : false,
      };
    })()`);

    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.startMission(false);
      g.skipTransition();
      g.state.phaseInvulnTimer = 0;
      g.state.invulnTimer = 0;
      g.state.shield = 5;
      const bolt = g.arenas.projectilePool.acquire();
      bolt.fromPlayer = false;
      bolt.damage = 25;
      bolt.life = 2;
      bolt.vel.set(0, 0, 50);
      bolt.prevPos.copy(g.kin.shipPos);
      bolt.currPos.copy(g.kin.shipPos);
      for (let i = 0; i < 165; i++) g.stepPhysics(1 / 60);
    })()`);
    await waitFrames(session.call, 10);
    const defeat390Shot = await captureScreenshot(session.call, outDir, `${tag}_11_defeat_390x844.png`);
    const defeat390Overflow = await session.evalJS(`(() => {
      const c = document.getElementById('end-report-card');
      return {
        docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        cardOverflowX: c ? c.scrollWidth > c.clientWidth : false,
      };
    })()`);

    return {
      title390Shot,
      hud390Shot,
      crit390Shot,
      trans390Shot,
      pause390Shot,
      victory390Shot,
      defeat390Shot,
      layout,
      hudOverflow,
      critOverflow,
      transOverflow,
      pause390Overflow,
      victory390Overflow,
      defeat390Overflow,
      errors: session.errors,
    };
  } finally {
    await session.close();
  }
}

async function main() {
  const { outDir, tag, gpu, frames } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const srv = startStaticServer(port);
  try {
    const baseUrl = `http://127.0.0.1:${port}/index.html`;
    const desktop = await runDesktopProbe(baseUrl, outDir, tag, gpu, frames);
    const mobile = await runMobileProbe(baseUrl, outDir, tag, gpu);
    const narrowTitle = await runNarrowTitleProbe(baseUrl, outDir, tag, gpu);
    const report = { tag, gpu, frames, desktop, mobile, narrowTitle };
    const reportPath = path.join(outDir, `${tag}_report.json`);
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
    if (desktop.errors.length > 0 || mobile.errors.length > 0 || narrowTitle.errors.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
