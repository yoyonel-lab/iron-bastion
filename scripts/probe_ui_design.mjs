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
  '#mission-clock',
  '#boss-pct',
  '#boss-clock',
  '#telemetry-badge',
];

function parseArgs(argv) {
  let outDir = process.env.OUT_DIR || '/tmp/iron-bastion-ui-probe';
  let tag = 'run';
  let gpu = 'swiftshader';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir' && argv[i + 1]) outDir = argv[++i];
    else if (argv[i] === '--tag' && argv[i + 1]) tag = argv[++i];
    else if (argv[i] === '--gpu' && argv[i + 1]) gpu = argv[++i];
  }
  return { outDir, tag, gpu };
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

function evaluateContrasts(samples) {
  return samples.map((s) => {
    const fg = parseRgba(s.fg);
    const layers = (s.bgStack || []).map(parseRgba).filter(Boolean);
    if (!fg || layers.length === 0) return { id: s.id, ratioSky: null, ratioDark: null, fg: s.fg, bg: s.bgStack };
    let effSky = BRIGHT_SKY_RGB;
    let effDark = [11, 19, 34];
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

async function sampleFlightPerf(call) {
  return evalAsync(
    call,
    `(async () => {
    const times = [];
    let last = performance.now();
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      times.push(now - last);
      last = now;
    }
    const sorted = [...times].sort((a, b) => a - b);
    const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
    const p99Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
    const g = window.__IRON_BASTION__;
    return {
      frames: times.length,
      avgFrameMs: Number(avgMs.toFixed(2)),
      fpsAvg: Number((1000 / Math.max(0.1, avgMs)).toFixed(1)),
      fps1PctLow: Number((1000 / Math.max(0.1, p99Ms)).toFixed(1)),
      simCpuMs: Number((g?.state?.perf?.simMs || 0).toFixed(3)),
    };
  })()`
  );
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

async function runDesktopProbe(baseUrl, outDir, tag, gpu) {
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
    await waitFrames(session.call, 4);
    const hudSamples = await sampleStyles(session.evalJS, CONTRAST_PROBES);
    const hudCoverageCorridor = await measureHudCoverage(session.evalJS);
    const hudShot = await captureScreenshot(session.call, outDir, `${tag}_02_hud_corridor_1600x900.png`);
    const perf = await sampleFlightPerf(session.call);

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
    const bossShot = await captureScreenshot(session.call, outDir, `${tag}_04_boss_1600x900.png`);

    await session.evalJS('document.getElementById("btn-settings").click()');
    await waitFrames(session.call, 3);
    const settingsShot = await captureScreenshot(session.call, outDir, `${tag}_03_settings_1600x900.png`);

    return {
      shots: { titleShot, hudShot, bossShot, settingsShot },
      tokenAudit,
      tokenDiffs: checkTokenParity(tokenAudit.tokens),
      hudCoverage: { corridor: hudCoverageCorridor, boss: hudCoverageBoss },
      contrasts: {
        title: evaluateContrasts(titleSamples),
        hud: evaluateContrasts(hudSamples),
        boss: evaluateContrasts(bossSamples),
      },
      perf,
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
    const hudOverflow = await session.evalJS(`(() => ({
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`);
    return { title390Shot, hud390Shot, layout, hudOverflow, errors: session.errors };
  } finally {
    await session.close();
  }
}

async function main() {
  const { outDir, tag, gpu } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const srv = startStaticServer(port);
  try {
    const baseUrl = `http://127.0.0.1:${port}/index.html`;
    const desktop = await runDesktopProbe(baseUrl, outDir, tag, gpu);
    const mobile = await runMobileProbe(baseUrl, outDir, tag, gpu);
    const narrowTitle = await runNarrowTitleProbe(baseUrl, outDir, tag, gpu);
    const report = { tag, gpu, desktop, mobile, narrowTitle };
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
