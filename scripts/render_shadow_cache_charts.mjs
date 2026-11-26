#!/usr/bin/env node
/**
 * Data-driven SVG generator for Iron Bastion GPU Texture Cache Locality charts.
 * Reads real empirical JSON reports produced by `bench_shadow_cache.mjs` (Desktop Vulkan + Android ADB)
 * and renders:
 *  1. docs/public/images/shadows/gpu-pcf-radius-taps-zoom.svg  (Dense 0x -> 8x linear zoom + Sweet Spot [0.75x..1.50x] + 1/4/8 taps)
 *  2. docs/public/images/shadows/gpu-cache-locality-curve.svg  (Full 0x -> 128x unified log-Y + all 24 measured points)
 *
 * Usage:
 *   node ./scripts/render_shadow_cache_charts.mjs /tmp/iron-bastion-shadow-cache-desktop.json /tmp/iron-bastion-shadow-cache-adb.json
 */
import fs from 'node:fs';
import path from 'node:path';

const desktopPath = process.argv[2] || '/tmp/iron-bastion-shadow-cache-desktop.json';
const adbPath = process.argv[3] || '/tmp/iron-bastion-shadow-cache-adb.json';
const outDir = 'docs/public/images/shadows';

const desktop = JSON.parse(fs.readFileSync(desktopPath, 'utf8'));
const adb = JSON.parse(fs.readFileSync(adbPath, 'utf8'));

function valMs(row) {
  return row.gpuTimerMsPerPass ? row.gpuTimerMsPerPass.median : row.fenceMsPerPass.median;
}

function seriesOf(report, group) {
  return report.protocolA.results
    .filter((r) => r.group === group)
    .sort((a, b) => a.rMul - b.rMul)
    .map((r) => ({
      rMul: r.rMul,
      tx: r.texelSpread,
      ms: valMs(r),
      iqr: (r.gpuTimerMsPerPass || r.fenceMsPerPass).iqr,
    }));
}

function tap1Ms(report) {
  const r = report.protocolA.results.find((x) => x.id === 'taps_1_d24_r1');
  return valMs(r);
}

function atR(series, r) {
  return series.find((p) => Math.abs(p.rMul - r) < 1e-4);
}

function polylinePts(series, mapX, mapY, maxR = Infinity) {
  return series
    .filter((p) => p.rMul <= maxR + 1e-6)
    .map((p) => `${mapX(p.rMul).toFixed(1)},${mapY(p.ms).toFixed(1)}`)
    .join(' ');
}

function circlesSvg(series, mapX, mapY, fill, r = 3.2, maxR = Infinity) {
  return series
    .filter((p) => p.rMul <= maxR + 1e-6)
    .map((p) => `<circle cx="${mapX(p.rMul).toFixed(1)}" cy="${mapY(p.ms).toFixed(1)}" r="${r}" fill="${fill}"/>`)
    .join('');
}

function buildZoomSvg() {
  const d8 = seriesOf(desktop, 'radius_8_d24');
  const d4 = seriesOf(desktop, 'radius_4_d16');
  const dNoIgn = seriesOf(desktop, 'ign_coherence');
  const d1 = tap1Ms(desktop);

  const m8 = seriesOf(adb, 'radius_8_d24');
  const m4 = seriesOf(adb, 'radius_4_d16');
  const mNoIgn = seriesOf(adb, 'ign_coherence');
  const m1 = tap1Ms(adb);

  // Smooth nonlinear zoom X-mapping (sqrt-compressed 0..8x so 0..3.5x gets 72% of width!)
  const mapXFrac = (r) => Math.sqrt(Math.max(0, r) / 8.0);
  const mapXL = (r) => 82 + mapXFrac(r) * 440;
  const mapXR = (r) => 628 + mapXFrac(r) * 440;

  const maxYL = Math.max(0.42, Math.ceil(atR(d8, 8.0).ms * 1.15 * 20) / 20);
  const maxYR = Math.max(1.1, Math.ceil(atR(m8, 8.0).ms * 1.2 * 10) / 10);
  const mapYL = (ms) => 348 - (ms / maxYL) * 232;
  const mapYR = (ms) => 348 - (ms / maxYR) * 232;

  const d1x = atR(d8, 1.0).ms;
  const d075 = atR(d8, 0.75).ms;
  const d150 = atR(d8, 1.5).ms;
  const d350 = atR(d8, 3.5).ms;
  const d800 = atR(d8, 8.0).ms;
  const d4_350 = atR(d4, 3.5).ms;

  const m1x = atR(m8, 1.0).ms;
  const m075 = atR(m8, 0.75).ms;
  const m150 = atR(m8, 1.5).ms;
  const m350 = atR(m8, 3.5).ms;
  const m800 = atR(m8, 8.0).ms;
  const m4_350 = atR(m4, 3.5).ms;

  const pct = (v, b) => {
    const p = ((v - b) / b) * 100;
    return `${p >= 0 ? '+' : ''}${p.toFixed(0)}%`;
  };

  const xTicks = [
    [0, '0x'],
    [0.75, '0.75x'],
    [1.5, '1.5x'],
    [2.5, '2.5x'],
    [3.5, '3.5x (F6)'],
    [5.0, '5x'],
    [8.0, '8x (19tx)'],
  ];

  const yTicksL = [0, 0.1, 0.2, 0.3, 0.4];
  const stepR = maxYR <= 1.2 ? 0.25 : maxYR <= 2.4 ? 0.5 : 0.75;
  const yTicksR = [0, stepR, stepR * 2, stepR * 3, stepR * 4].filter((v) => v <= maxYR + 1e-6);

  const ssL0 = mapXL(0.75);
  const ssL1 = mapXL(1.5);
  const ssR0 = mapXR(0.75);
  const ssR1 = mapXR(1.5);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 468" width="1120" height="468" role="img" aria-label="Zoom dense 0x à 8x : 16 points mesurés par courbe, Sweet Spot 0.75x-1.50x et 1/4/8 taps PCF">
  <defs>
    <style>
      .bg { fill: #0f172a; }
      .panel { fill: #111827; stroke: #334155; stroke-width: 1.2; }
      .grid { stroke: #1e293b; stroke-width: 1; }
      .axis { stroke: #64748b; stroke-width: 1.4; }
      .title { font: 700 17px system-ui, -apple-system, sans-serif; fill: #f8fafc; }
      .sub { font: 500 12px system-ui, -apple-system, sans-serif; fill: #94a3b8; }
      .lbl { font: 600 11.5px ui-monospace, SFMono-Regular, monospace; fill: #e2e8f0; }
      .tick { font: 500 10px ui-monospace, SFMono-Regular, monospace; fill: #94a3b8; }
      .val { font: 700 10px ui-monospace, SFMono-Regular, monospace; }
      .c-8t { stroke: #f97316; stroke-width: 2.8; fill: none; }
      .c-4t { stroke: #a855f7; stroke-width: 2.4; fill: none; }
      .c-noign { stroke: #22c55e; stroke-width: 1.8; fill: none; stroke-dasharray: 4 3; opacity: 0.85; }
      .c-1t { stroke: #38bdf8; stroke-width: 2.2; fill: none; stroke-dasharray: 7 4; }
      .sweet-edge { stroke: #22c55e; stroke-width: 1.3; stroke-dasharray: 3 3; opacity: 0.75; }
    </style>
  </defs>

  <rect class="bg" width="1120" height="468" rx="12"/>
  <text class="title" x="28" y="34">Zoom Dense (0x → 8x · 16 points/courbe) : Effet Rayon Poisson, Sweet Spot [0.75x–1.50x] &amp; Taps PCF (1/4/8)</text>
  <text class="sub" x="28" y="54">Données 100 % mesurées (Protocole A · 1024×2048 → 1 Mpx) · Bornes Sweet Spot : min 0.75x (~1.8tx) · défaut 1.00x (~2.4tx) · max 1.50x (~3.5tx)</text>

  <!-- LEFT: Intel Iris Xe -->
  <rect class="panel" x="24" y="72" width="526" height="332" rx="10"/>
  <text class="lbl" x="42" y="96">A. Intel Iris Xe (RPL-U · Vulkan · TimerQuery exact · 1300 MHz)</text>

  <rect x="${ssL0.toFixed(1)}" y="114" width="${(ssL1 - ssL0).toFixed(1)}" height="234" fill="#22c55e" opacity="0.11"/>
  <line class="sweet-edge" x1="${ssL0.toFixed(1)}" y1="114" x2="${ssL0.toFixed(1)}" y2="348"/>
  <line class="sweet-edge" x1="${ssL1.toFixed(1)}" y1="114" x2="${ssL1.toFixed(1)}" y2="348"/>
  <rect x="${(ssL0 - 30).toFixed(1)}" y="116" width="166" height="20" rx="4" fill="#052e16" stroke="#22c55e"/>
  <text class="val" x="${(ssL0 + 53).toFixed(1)}" y="130" text-anchor="middle" fill="#4ade80">Sweet Spot 0.75x–1.50x</text>

  <g class="grid">
    ${yTicksL.map((v) => `<line x1="82" y1="${mapYL(v).toFixed(1)}" x2="526" y2="${mapYL(v).toFixed(1)}"/>`).join('\n    ')}
  </g>
  <g class="tick" text-anchor="end">
    ${yTicksL.map((v) => `<text x="74" y="${(mapYL(v) + 4).toFixed(1)}">${v.toFixed(2)}${v === 0.4 ? ' ms' : ''}</text>`).join('\n    ')}
  </g>
  <line class="axis" x1="82" y1="114" x2="82" y2="348"/>
  <line class="axis" x1="82" y1="348" x2="526" y2="348"/>
  <g class="tick" text-anchor="middle">
    ${xTicks.map(([r, l]) => `<text x="${mapXL(r).toFixed(1)}" y="365"${r >= 0.75 && r <= 1.5 ? ' fill="#4ade80" font-weight="700"' : ''}>${l}</text>`).join('\n    ')}
    <text x="304" y="384" fill="#94a3b8">Poisson Rad (échelle √r · 1.00x ≈ 2.4 tx)</text>
  </g>

  <line class="c-1t" x1="82" y1="${mapYL(d1).toFixed(1)}" x2="${mapXL(8.0).toFixed(1)}" y2="${mapYL(d1).toFixed(1)}"/>
  <polyline class="c-noign" points="${polylinePts(dNoIgn, mapXL, mapYL, 8.0)}"/>
  <polyline class="c-4t" points="${polylinePts(d4, mapXL, mapYL, 8.0)}"/>
  <polyline class="c-8t" points="${polylinePts(d8, mapXL, mapYL, 8.0)}"/>
  ${circlesSvg(d8, mapXL, mapYL, '#f97316', 3.3, 8.0)}
  ${circlesSvg(d4, mapXL, mapYL, '#a855f7', 2.8, 8.0)}

  <text class="val" x="92" y="${(mapYL(d075) - 10).toFixed(1)}" fill="#fb923c">0.75x:${d075.toFixed(2)} · 1.0x:${d1x.toFixed(2)} · 1.5x:${d150.toFixed(2)}ms</text>
  <text class="val" x="${(mapXL(3.5) - 8).toFixed(1)}" y="${(mapYL(d350) - 10).toFixed(1)}" text-anchor="middle" fill="#fb923c">3.5x: ${d350.toFixed(2)}ms (${pct(d350, d1x)})</text>
  <text class="val" x="${(mapXL(8.0) - 8).toFixed(1)}" y="${(mapYL(d800) - 10).toFixed(1)}" text-anchor="end" fill="#fb923c">8x: ${d800.toFixed(2)}ms (${pct(d800, d1x)})</text>
  <text class="val" x="${(mapXL(3.5) + 8).toFixed(1)}" y="${(mapYL(d4_350) + 14).toFixed(1)}" fill="#c084fc">4-tap: ${d4_350.toFixed(2)}ms</text>
  <text class="val" x="310" y="${(mapYL(d1) + 15).toFixed(1)}" fill="#38bdf8">1-tap fixe: ${d1.toFixed(3)}ms</text>

  <!-- RIGHT: ARM Mali-G610 MC4 -->
  <rect class="panel" x="570" y="72" width="526" height="332" rx="10"/>
  <text class="lbl" x="588" y="96">B. ARM Mali-G610 MC4 (Redmi Note 13 Pro+ 5G · GPU Fence)</text>

  <rect x="${ssR0.toFixed(1)}" y="114" width="${(ssR1 - ssR0).toFixed(1)}" height="234" fill="#22c55e" opacity="0.11"/>
  <line class="sweet-edge" x1="${ssR0.toFixed(1)}" y1="114" x2="${ssR0.toFixed(1)}" y2="348"/>
  <line class="sweet-edge" x1="${ssR1.toFixed(1)}" y1="114" x2="${ssR1.toFixed(1)}" y2="348"/>
  <rect x="${(ssR0 - 30).toFixed(1)}" y="116" width="166" height="20" rx="4" fill="#052e16" stroke="#22c55e"/>
  <text class="val" x="${(ssR0 + 53).toFixed(1)}" y="130" text-anchor="middle" fill="#4ade80">Sweet Spot 0.75x–1.50x</text>

  <g class="grid">
    ${yTicksR.map((v) => `<line x1="628" y1="${mapYR(v).toFixed(1)}" x2="1072" y2="${mapYR(v).toFixed(1)}"/>`).join('\n    ')}
  </g>
  <g class="tick" text-anchor="end">
    ${yTicksR.map((v, idx) => `<text x="620" y="${(mapYR(v) + 4).toFixed(1)}">${v.toFixed(2)}${idx === yTicksR.length - 1 ? ' ms' : ''}</text>`).join('\n    ')}
  </g>
  <line class="axis" x1="628" y1="114" x2="628" y2="348"/>
  <line class="axis" x1="628" y1="348" x2="1072" y2="348"/>
  <g class="tick" text-anchor="middle">
    ${xTicks.map(([r, l]) => `<text x="${mapXR(r).toFixed(1)}" y="365"${r >= 0.75 && r <= 1.5 ? ' fill="#4ade80" font-weight="700"' : ''}>${l}</text>`).join('\n    ')}
    <text x="850" y="384" fill="#94a3b8">Poisson Rad (échelle √r · 1.00x ≈ 2.4 tx)</text>
  </g>

  <line class="c-1t" x1="628" y1="${mapYR(m1).toFixed(1)}" x2="${mapXR(8.0).toFixed(1)}" y2="${mapYR(m1).toFixed(1)}"/>
  <polyline class="c-noign" points="${polylinePts(mNoIgn, mapXR, mapYR, 8.0)}"/>
  <polyline class="c-4t" points="${polylinePts(m4, mapXR, mapYR, 8.0)}"/>
  <polyline class="c-8t" points="${polylinePts(m8, mapXR, mapYR, 8.0)}"/>
  ${circlesSvg(m8, mapXR, mapYR, '#f97316', 3.3, 8.0)}
  ${circlesSvg(m4, mapXR, mapYR, '#a855f7', 2.8, 8.0)}

  <text class="val" x="634" y="152" fill="#fb923c">0.75x:${m075.toFixed(2)} · 1.0x:${m1x.toFixed(2)} · 1.5x:${m150.toFixed(2)}ms</text>
  <text class="val" x="${(mapXR(3.5) + 4).toFixed(1)}" y="${(mapYR(m350) - 14).toFixed(1)}" text-anchor="middle" fill="#fb923c">3.5x: ${m350.toFixed(2)}ms (${pct(m350, m1x)})</text>
  <text class="val" x="${(mapXR(8.0) - 6).toFixed(1)}" y="${(mapYR(m800) - 10).toFixed(1)}" text-anchor="end" fill="#fb923c">8x: ${m800.toFixed(2)}ms (${pct(m800, m1x)})</text>
  <text class="val" x="${(mapXR(3.5) + 12).toFixed(1)}" y="${(mapYR(m4_350) + 18).toFixed(1)}" fill="#c084fc">4-tap: ${m4_350.toFixed(2)}ms</text>
  <text class="val" x="850" y="${(mapYR(m1) + 15).toFixed(1)}" fill="#38bdf8">1-tap fixe: ${m1.toFixed(2)}ms</text>

  <!-- Legend -->
  <rect x="24" y="416" width="1072" height="38" rx="8" fill="#1e293b"/>
  <line class="c-8t" x1="46" y1="435" x2="78" y2="435"/><text class="lbl" x="86" y="439">8-tap D24 + IGN</text>
  <line class="c-4t" x1="252" y1="435" x2="284" y2="435"/><text class="lbl" x="292" y="439">4-tap D16 + IGN (Mob HIGH)</text>
  <line class="c-noign" x1="552" y1="435" x2="584" y2="435"/><text class="lbl" x="592" y="439">8-tap IGN OFF</text>
  <line class="c-1t" x1="744" y1="435" x2="776" y2="435"/><text class="lbl" x="784" y="439">1-tap fixe (&gt;125m)</text>
</svg>`;
}

function buildWideLogSvg() {
  const d8 = seriesOf(desktop, 'radius_8_d24');
  const d4 = seriesOf(desktop, 'radius_4_d16');
  const dNoIgn = seriesOf(desktop, 'ign_coherence');
  const d1 = tap1Ms(desktop);

  const m8 = seriesOf(adb, 'radius_8_d24');
  const m4 = seriesOf(adb, 'radius_4_d16');
  const mNoIgn = seriesOf(adb, 'ign_coherence');
  const m1 = tap1Ms(adb);

  // Continuous pseudo-log X mapping: log2(r + 0.25) from r=0 (log2=-2) to r=128 (log2=7.003)
  const xNorm = (r) => (Math.log2(r + 0.25) + 2.0) / (Math.log2(128.25) + 2.0);
  const mapXL = (r) => 78 + xNorm(r) * 448;
  const mapXR = (r) => 624 + xNorm(r) * 448;

  // Unified Log10 Y: 0.05 -> 25 ms
  const yMinL = Math.log10(0.05);
  const ySpan = Math.log10(25.0) - yMinL;
  const mapY = (ms) => 355 - ((Math.log10(Math.max(0.05, ms)) - yMinL) / ySpan) * 240;

  const yTicks = [0.05, 0.1, 0.2, 0.5, 1.0, 2.0, 5.0, 10, 20];
  const xTicks = [0, 0.5, 1, 2, 3.5, 8, 16, 32, 64, 128];

  const d128 = atR(d8, 128).ms;
  const d1x = atR(d8, 1.0).ms;
  const d4_128 = atR(d4, 128).ms;
  const dNo_128 = atR(dNoIgn, 128).ms;

  const m128 = atR(m8, 128).ms;
  const m1x = atR(m8, 1.0).ms;
  const m4_128 = atR(m4, 128).ms;
  const mNo_128 = atR(mNoIgn, 128).ms;

  const x35L = mapXL(3.5);
  const x32L = mapXL(32);
  const x35R = mapXR(3.5);
  const x32R = mapXR(32);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 470" width="1120" height="470" role="img" aria-label="Vue large 24 points (0x à 128x, échelle log Y) : falaise cache L1 vers L2/L3 et DRAM">
  <defs>
    <style>
      .bg { fill: #0f172a; }
      .panel { fill: #111827; stroke: #334155; stroke-width: 1.2; }
      .grid { stroke: #1e293b; stroke-width: 1; }
      .axis { stroke: #64748b; stroke-width: 1.4; }
      .title { font: 700 17px system-ui, -apple-system, sans-serif; fill: #f8fafc; }
      .sub { font: 500 12px system-ui, -apple-system, sans-serif; fill: #94a3b8; }
      .lbl { font: 600 11px ui-monospace, SFMono-Regular, monospace; fill: #cbd5e1; }
      .tick { font: 500 10px ui-monospace, SFMono-Regular, monospace; fill: #94a3b8; }
      .zone { font: 700 10px ui-monospace, SFMono-Regular, monospace; }
      .val { font: 700 10px ui-monospace, SFMono-Regular, monospace; }
      .c-d24 { stroke: #f97316; stroke-width: 2.6; fill: none; }
      .c-4t  { stroke: #a855f7; stroke-width: 2.2; fill: none; }
      .c-1t  { stroke: #38bdf8; stroke-width: 1.9; fill: none; stroke-dasharray: 6 4; }
      .c-noign { stroke: #22c55e; stroke-width: 2.2; fill: none; }
    </style>
  </defs>

  <rect class="bg" width="1120" height="470" rx="12"/>
  <text class="title" x="28" y="34">Vue Large Haute Densité (0x → 128x · 24 points/courbe) : Falaise L1 → L2/L3 → DRAM &amp; Effet IGN (log-log)</text>
  <text class="sub" x="28" y="54">Axes logarithmiques unifiés (0.05 → 25 ms) sur Intel Iris Xe et ARM Mali-G610 MC4 · chaque point = médiane mesurée sur 5–7 rondes entrelacées</text>

  <!-- LEFT: Intel Iris Xe -->
  <rect class="panel" x="24" y="72" width="526" height="330" rx="10"/>
  <text class="lbl" x="42" y="96" fill="#f8fafc">A. Intel Iris Xe (RPL-U · Vulkan · TimerQuery · 1300 MHz)</text>

  <rect x="78" y="115" width="${(x35L - 78).toFixed(1)}" height="240" fill="#22c55e" opacity="0.06"/>
  <rect x="${x35L.toFixed(1)}" y="115" width="${(x32L - x35L).toFixed(1)}" height="240" fill="#f97316" opacity="0.07"/>
  <rect x="${x32L.toFixed(1)}" y="115" width="${(526 - x32L).toFixed(1)}" height="240" fill="#ef4444" opacity="0.08"/>
  <text class="zone" x="86" y="130" fill="#4ade80">Zone F6 (0x–3.5x)</text>
  <text class="zone" x="${(x35L + 8).toFixed(1)}" y="130" fill="#fb923c">Falaise L1</text>
  <text class="zone" x="${(x32L + 8).toFixed(1)}" y="130" fill="#f87171">L3 / DRAM</text>

  <g class="grid">
    ${yTicks.map((v) => `<line x1="78" y1="${mapY(v).toFixed(1)}" x2="526" y2="${mapY(v).toFixed(1)}"/>`).join('\n    ')}
  </g>
  <g class="tick" text-anchor="end">
    ${yTicks.map((v) => `<text x="72" y="${(mapY(v) + 3).toFixed(1)}">${v < 1 ? v : v.toFixed(0)}${v === 20 ? ' ms' : ''}</text>`).join('\n    ')}
  </g>
  <line class="axis" x1="78" y1="115" x2="78" y2="355"/>
  <line class="axis" x1="78" y1="355" x2="526" y2="355"/>
  <g class="tick" text-anchor="middle">
    ${xTicks.map((r) => `<text x="${mapXL(r).toFixed(1)}" y="371">${r}x</text>`).join('\n    ')}
    <text x="302" y="390" fill="#94a3b8">Poisson Rad (log₂ · 1x ≈ 2.4 tx · 128x ≈ 301 tx)</text>
  </g>

  <line class="c-1t" x1="78" y1="${mapY(d1).toFixed(1)}" x2="526" y2="${mapY(d1).toFixed(1)}"/>
  <polyline class="c-noign" points="${polylinePts(dNoIgn, mapXL, mapY)}"/>
  <polyline class="c-4t" points="${polylinePts(d4, mapXL, mapY)}"/>
  <polyline class="c-d24" points="${polylinePts(d8, mapXL, mapY)}"/>
  ${circlesSvg(d8, mapXL, mapY, '#f97316', 2.4)}
  ${circlesSvg(d4, mapXL, mapY, '#a855f7', 2.0)}
  ${circlesSvg(dNoIgn, mapXL, mapY, '#22c55e', 1.9)}

  <text class="val" x="520" y="${(mapY(d128) - 9).toFixed(1)}" text-anchor="end" fill="#fb923c">8-tap: ${d128.toFixed(2)}ms (${(d128 / d1x).toFixed(1)}×)</text>
  <text class="val" x="520" y="${(mapY(d4_128) - 8).toFixed(1)}" text-anchor="end" fill="#c084fc">4-tap: ${d4_128.toFixed(2)}ms</text>
  <text class="val" x="520" y="${(mapY(dNo_128) + 14).toFixed(1)}" text-anchor="end" fill="#4ade80">IGN OFF: ${dNo_128.toFixed(2)}ms</text>
  <text class="val" x="520" y="${(mapY(d1) + 12).toFixed(1)}" text-anchor="end" fill="#38bdf8">1-tap: ${d1.toFixed(3)}ms</text>

  <!-- RIGHT: ARM Mali-G610 MC4 -->
  <rect class="panel" x="570" y="72" width="526" height="330" rx="10"/>
  <text class="lbl" x="588" y="96" fill="#f8fafc">B. ARM Mali-G610 MC4 (Redmi Note 13 Pro+ 5G · Même échelle)</text>

  <rect x="624" y="115" width="${(x35R - 624).toFixed(1)}" height="240" fill="#22c55e" opacity="0.06"/>
  <rect x="${x35R.toFixed(1)}" y="115" width="${(x32R - x35R).toFixed(1)}" height="240" fill="#f97316" opacity="0.07"/>
  <rect x="${x32R.toFixed(1)}" y="115" width="${(1072 - x32R).toFixed(1)}" height="240" fill="#ef4444" opacity="0.08"/>
  <text class="zone" x="632" y="130" fill="#4ade80">Zone F6 (0x–3.5x)</text>
  <text class="zone" x="${(x35R + 8).toFixed(1)}" y="130" fill="#fb923c">Falaise L1</text>
  <text class="zone" x="${(x32R + 8).toFixed(1)}" y="130" fill="#f87171">L2 → LPDDR5</text>

  <g class="grid">
    ${yTicks.map((v) => `<line x1="624" y1="${mapY(v).toFixed(1)}" x2="1072" y2="${mapY(v).toFixed(1)}"/>`).join('\n    ')}
  </g>
  <g class="tick" text-anchor="end">
    ${yTicks.map((v) => `<text x="618" y="${(mapY(v) + 3).toFixed(1)}">${v < 1 ? v : v.toFixed(0)}${v === 20 ? ' ms' : ''}</text>`).join('\n    ')}
  </g>
  <line class="axis" x1="624" y1="115" x2="624" y2="355"/>
  <line class="axis" x1="624" y1="355" x2="1072" y2="355"/>
  <g class="tick" text-anchor="middle">
    ${xTicks.map((r) => `<text x="${mapXR(r).toFixed(1)}" y="371">${r}x</text>`).join('\n    ')}
    <text x="848" y="390" fill="#94a3b8">Poisson Rad (log₂ · 1x ≈ 2.4 tx · 128x ≈ 301 tx)</text>
  </g>

  <line class="c-1t" x1="624" y1="${mapY(m1).toFixed(1)}" x2="1072" y2="${mapY(m1).toFixed(1)}"/>
  <polyline class="c-noign" points="${polylinePts(mNoIgn, mapXR, mapY)}"/>
  <polyline class="c-4t" points="${polylinePts(m4, mapXR, mapY)}"/>
  <polyline class="c-d24" points="${polylinePts(m8, mapXR, mapY)}"/>
  ${circlesSvg(m8, mapXR, mapY, '#f97316', 2.4)}
  ${circlesSvg(m4, mapXR, mapY, '#a855f7', 2.0)}
  ${circlesSvg(mNoIgn, mapXR, mapY, '#22c55e', 1.9)}

  <text class="val" x="972" y="150" text-anchor="end" fill="#fb923c">8-tap: ${m128.toFixed(1)}ms (${(m128 / m1x).toFixed(1)}×!)</text>
  <text class="val" x="1064" y="${(mapY(m4_128) + 32).toFixed(1)}" text-anchor="end" fill="#c084fc">4-tap: ${m4_128.toFixed(1)}ms</text>
  <text class="val" x="1064" y="${(mapY(mNo_128) + 18).toFixed(1)}" text-anchor="end" fill="#4ade80">IGN OFF: ${mNo_128.toFixed(2)}ms</text>
  <text class="val" x="1064" y="${(mapY(m1) + 14).toFixed(1)}" text-anchor="end" fill="#38bdf8">1-tap: ${m1.toFixed(2)}ms</text>

  <!-- Legend -->
  <rect x="24" y="416" width="1072" height="38" rx="8" fill="#1e293b"/>
  <line class="c-d24" x1="48" y1="435" x2="80" y2="435"/><text class="lbl" x="88" y="439">8-tap D24 + IGN ON</text>
  <line class="c-4t" x1="274" y1="435" x2="306" y2="435"/><text class="lbl" x="314" y="439">4-tap D16 + IGN ON (Mobile HIGH)</text>
  <line class="c-noign" x1="594" y1="435" x2="626" y2="435"/><text class="lbl" x="634" y="439">8-tap D24 IGN OFF (coalescé)</text>
  <line class="c-1t" x1="884" y1="435" x2="916" y2="435"/><text class="lbl" x="924" y="439">1-tap fixe (&gt;125m)</text>
</svg>`;
}

fs.mkdirSync(outDir, { recursive: true });
const zoomPath = path.join(outDir, 'gpu-pcf-radius-taps-zoom.svg');
const widePath = path.join(outDir, 'gpu-cache-locality-curve.svg');
fs.writeFileSync(zoomPath, buildZoomSvg());
fs.writeFileSync(widePath, buildWideLogSvg());
console.log(`Rendered data-driven SVGs:\n  - ${zoomPath}\n  - ${widePath}`);
