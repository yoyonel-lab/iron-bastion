#!/usr/bin/env node
/**
 * Shadow Map Utilization / Fill-Rate Audit Probe (`task probe:shadow-fill`).
 * Measures exact GPU depth-pixel occupancy (`depth <= 0.9995`) + tight occupied-bbox
 * utilization + world-space texel size (cm) across:
 *   - Hero Focus 1-Slot targets (S1 / S2 / S3 corridor cruise)
 *   - Boss Shadow Maps (S1 Iron Bastion, S2 Canyon Goliath, S3 Mecha-Boa)
 *   - Static Shadow Maps (S1 / S2 / S3 periodic-355m & arena-oneshot)
 *
 * Outputs JSON + dark-slate SVG bar chart (`shadow_map_fill_chart.svg`).
 *
 * Usage: OUT_DIR=/tmp/iron-bastion-shadow-fill node scripts/probe_shadow_map_fill.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-shadow-fill';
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

const FILL_EVAL_JS = `(async () => {
  if (window.__SHADOW_FILL__) return true;
  const g = window.__IRON_BASTION__;
  const THREE = await import('three');
  const S = 128;
  const rt = new THREE.WebGLRenderTarget(S, S, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
  });
  const mat = new THREE.ShaderMaterial({
    uniforms: { uDepthMap: { value: null } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader:
      'precision highp float; precision highp sampler2DShadow; uniform sampler2DShadow uDepthMap; varying vec2 vUv; void main(){ float empty = texture(uDepthMap, vec3(vUv, 0.9995)); gl_FragColor = vec4(1.0 - empty, 0.0, 0.0, 1.0); }',
    depthTest: false,
    depthWrite: false,
  });
  const quadScene = new THREE.Scene();
  quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const buf = new Uint8Array(S * S * 4);

  function measureDepthTexture(depthTex, cam) {
    if (!depthTex) return null;
    const r = g.renderer;
    mat.uniforms.uDepthMap.value = depthTex;
    const prevT = r.getRenderTarget();
    const prevAC = r.autoClear;
    const prevSc = r.getScissorTest();
    r.autoClear = false;
    r.setScissorTest(false);
    r.setRenderTarget(rt);
    r.clear(true, false, false);
    r.render(quadScene, quadCam);
    r.readRenderTargetPixels(rt, 0, 0, S, S, buf);
    r.setRenderTarget(prevT);
    r.setScissorTest(prevSc);
    r.autoClear = prevAC;

    let occ = 0;
    let minX = S;
    let maxX = -1;
    let minY = S;
    let maxY = -1;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        if (buf[(y * S + x) * 4] > 127) {
          occ++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const total = S * S;
    const fillPct = +((100 * occ) / total).toFixed(2);
    const bboxArea = maxX >= minX && maxY >= minY ? (maxX - minX + 1) * (maxY - minY + 1) : 0;
    const bboxPct = +((100 * bboxArea) / total).toFixed(2);
    const shapeDensityPct = bboxArea > 0 ? +((100 * occ) / bboxArea).toFixed(2) : 0;
    const spanU = cam ? +(cam.right - cam.left).toFixed(1) : 0;
    const spanV = cam ? +(cam.top - cam.bottom).toFixed(1) : 0;
    const mapW = depthTex.image?.width || 512;
    const mapH = depthTex.image?.height || 512;
    const texelUCm = mapW > 0 ? +((spanU / mapW) * 100).toFixed(2) : 0;
    const texelVCm = mapH > 0 ? +((spanV / mapH) * 100).toFixed(2) : 0;
    return { fillPct, bboxPct, shapeDensityPct, spanU, spanV, mapW, mapH, texelUCm, texelVCm };
  }

  function sampleActive(tag, category) {
    const sh = g.getStaticShadowStats?.() || {};
    const dbg = g.staticShadows?.getDebugState?.() || {};
    const isBossOrHero = category === 'hero' || category === 'boss';
    const rtRef = isBossOrHero ? dbg.boss?.renderTarget : dbg.renderTarget;
    const cam = isBossOrHero ? dbg.boss?.bossCamera : dbg.shadowCamera;
    const m = measureDepthTexture(rtRef?.depthTexture, cam);
    if (!m) return null;
    return {
      tag,
      category,
      level: g.state.level,
      kind: category === 'hero' ? sh.heroFocusKind || 'hero' : category === 'boss' ? 'boss' : sh.lastBakeMode,
      ...m,
    };
  }

  window.__SHADOW_FILL__ = { sampleActive };
  return true;
})()`;

function barColor(_fillPct, bboxPct) {
  if (bboxPct < 55) return '#f43f5e';
  if (bboxPct < 75) return '#fbbf24';
  return '#34d399';
}

function buildSvgChart(rows) {
  const W = 1280;
  const rowH = 34;
  const MT = 92;
  const MB = 40;
  const ML = 270;
  const MR = 250;
  const PW = W - ML - MR;
  const H = MT + rows.length * rowH + MB;
  const xFn = (pct) => ML + (Math.min(100, Math.max(0, pct)) / 100) * PW;

  const grid = [0, 25, 50, 75, 100]
    .map((v) => {
      const x = xFn(v).toFixed(1);
      return `<line x1="${x}" y1="${MT - 6}" x2="${x}" y2="${H - MB}" stroke="#1e293b" stroke-width="1"/><text x="${x}" y="${MT - 12}" fill="#94a3b8" font-size="11" text-anchor="middle">${v}%</text>`;
    })
    .join('\n  ');

  const bars = rows
    .map((r, i) => {
      const y = MT + i * rowH;
      const col = barColor(r.fillPct, r.bboxPct);
      const wBbox = Math.max(1, xFn(r.bboxPct) - ML);
      const wFill = Math.max(1, xFn(r.fillPct) - ML);
      const label = `${r.tag}`;
      const rightTxt = `Fill ${r.fillPct.toFixed(1)}% · BBox ${r.bboxPct.toFixed(0)}% · ${r.texelUCm}×${r.texelVCm}cm`;
      return (
        `<text x="${ML - 10}" y="${y + 18}" fill="#e2e8f0" font-size="12" text-anchor="end">${label}</text>` +
        `<rect x="${ML}" y="${y + 5}" width="${wBbox.toFixed(1)}" height="18" rx="3" fill="${col}" fill-opacity="0.22" stroke="${col}" stroke-opacity="0.55"/>` +
        `<rect x="${ML}" y="${y + 5}" width="${wFill.toFixed(1)}" height="18" rx="3" fill="${col}"/>` +
        `<text x="${(ML + PW + 12).toFixed(1)}" y="${y + 18}" fill="#cbd5e1" font-size="11">${rightTxt}</text>`
      );
    })
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="background:#0b1120;font-family:Inter,system-ui,sans-serif">
  <rect width="${W}" height="${H}" fill="#0b1120"/>
  <text x="28" y="34" fill="#f8fafc" font-size="19" font-weight="700">Iron Bastion — Taux de Remplissage des Shadow Maps (Hero Focus · Boss · Static)</text>
  <text x="28" y="56" fill="#94a3b8" font-size="12">Barre pleine = Fill % (pixels occupés) · Cadre = BBox % (emprise frustum utile) · Couleur selon BBox % : <tspan fill="#34d399">■ ≥75% Optimal</tspan>  <tspan fill="#fbbf24">■ 55–74% Moyen</tspan>  <tspan fill="#f43f5e">■ &lt;55% Sous-utilisé</tspan></text>
  ${grid}
  ${bars}
</svg>`;
}

async function sampleHeroSamples(evalJS, level) {
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: ${level}, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    const byKind = new Map();
    let staticSample = null;
    for (let i = 0; i < 65; i++) {
      g.stepDeterministicFrame(6, true);
      if (!staticSample && i === 8) {
        staticSample = window.__SHADOW_FILL__.sampleActive('S${level} Static (periodic-355m)', 'static');
      }
      const st = g.getStaticShadowStats?.() || {};
      if (st.heroFocusActive && st.heroFocusKind) {
        const cur = window.__SHADOW_FILL__.sampleActive('S${level} Hero: ' + st.heroFocusKind, 'hero');
        if (cur) {
          const prev = byKind.get(st.heroFocusKind);
          if (!prev) byKind.set(st.heroFocusKind, { count: 1, sumFill: cur.fillPct, sumBbox: cur.bboxPct, best: cur });
          else {
            prev.count++;
            prev.sumFill += cur.fillPct;
            prev.sumBbox += cur.bboxPct;
            if (cur.fillPct > prev.best.fillPct) prev.best = cur;
          }
        }
      }
    }
    const heroes = [...byKind.entries()].map(([k, v]) => ({
      ...v.best,
      tag: 'S${level} Hero: ' + k + ' (n=' + v.count + ')',
      fillPct: +(v.sumFill / v.count).toFixed(2),
      bboxPct: +(v.sumBbox / v.count).toFixed(2),
    }));
    return { staticSample, heroes };
  })()`);
}

async function sampleBoss(evalJS, level, label) {
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: ${level}, jumpToBoss: true });
    g.state.invulnTimer = 9999;
    g.skipTransition();
    g.skipTransition();
    for (let i = 0; i < 30; i++) g.stepDeterministicFrame(2, true);
    const bossRow = window.__SHADOW_FILL__.sampleActive(${JSON.stringify(label)}, 'boss');
    const arenaRow = window.__SHADOW_FILL__.sampleActive('S${level} Static (arena-oneshot)', 'static');
    return { bossRow, arenaRow };
  })()`);
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(`http://127.0.0.1:${port}/index.html?capture=1`, 'SHADOW_FILL', VIEWPORT, {
      gpu: 'vulkan',
    });
    await waitForGame(session.evalJS);
    await session.evalJS(FILL_EVAL_JS);

    const rows = [];
    for (const lvl of [1, 2, 3]) {
      const res = await sampleHeroSamples(session.evalJS, lvl);
      if (res.staticSample) rows.push(res.staticSample);
      rows.push(...res.heroes);
    }
    for (const [lvl, label] of [
      [1, 'S1 Boss: Iron Bastion'],
      [2, 'S2 Boss: Canyon Goliath'],
      [3, 'S3 Boss: Mecha-Boa'],
    ]) {
      const res = await sampleBoss(session.evalJS, lvl, label);
      if (res.bossRow) rows.push(res.bossRow);
      if (res.arenaRow) rows.push(res.arenaRow);
    }

    const svgPath = path.join(outDir, 'shadow_map_fill_chart.svg');
    const jsonPath = path.join(outDir, 'shadow_map_fill_report.json');
    fs.writeFileSync(svgPath, buildSvgChart(rows));
    fs.writeFileSync(jsonPath, JSON.stringify({ rows, errors: session.errors }, null, 2));
    console.log(
      JSON.stringify({ outDir, svgPath, count: rows.length, rows, errors: session.errors.length }, null, 2)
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
