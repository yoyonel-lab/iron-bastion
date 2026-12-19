import { LAYERS, LAYER_HUES } from './coherence_analyzer.mjs';

function esc(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function layerColor(layer, alpha = 1) {
  const hue = LAYER_HUES[layer] ?? 200;
  return alpha < 1 ? `hsla(${hue}, 72%, 58%, ${alpha})` : `hsl(${hue}, 72%, 58%)`;
}

function computeLayerBands(nodes, height, pad) {
  const byLayer = new Map(LAYERS.map((l) => [l, []]));
  for (const n of nodes) {
    const bucket = byLayer.get(n.layer) || byLayer.get('app');
    bucket.push(n);
  }
  const activeLayers = LAYERS.filter((l) => (byLayer.get(l)?.length || 0) > 0);
  const usableH = Math.max(40, height - pad * 2);
  const bands = activeLayers.map((layer, li) => ({
    layer,
    rows: byLayer.get(layer).sort((a, b) => b.effectiveDeg - a.effectiveDeg || a.id.localeCompare(b.id)),
    yBase: pad + (activeLayers.length === 1 ? usableH / 2 : (li / (activeLayers.length - 1)) * usableH),
  }));
  return { bands, usableH };
}

export function computeDeterministicLayout(nodes, width, height, pad = 28, leftPad = 74) {
  const { bands, usableH } = computeLayerBands(nodes, height, pad);
  const usableW = Math.max(40, width - leftPad - pad);
  const positions = new Map();

  for (const { rows, yBase } of bands) {
    rows.forEach((n, idx) => {
      const frac = rows.length === 1 ? 0.5 : idx / (rows.length - 1);
      const jitterY = ((idx % 3) - 1) * Math.min(10, usableH / Math.max(8, bands.length * 2.5));
      const x = leftPad + frac * usableW;
      const y = Math.max(pad, Math.min(height - pad, yBase + jitterY));
      const r = Math.max(4, Math.min(14, 3 + Math.log2(Math.max(8, n.loc)) * 0.95));
      positions.set(n.id, { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), r: Number(r.toFixed(1)) });
    });
  }

  return positions;
}

function renderLayerMargin(bands, opacity, out) {
  for (const { layer, yBase } of bands) {
    out.push(
      `<text x="10" y="${(yBase + 31).toFixed(1)}" fill="${layerColor(layer)}" fill-opacity="${opacity}" font-size="10" font-weight="700">${esc(layer)}</text>`
    );
  }
}

function edgeStroke(status) {
  if (status === 'cycle-scc') return { color: '#ff4d6d', width: 2.2, opacity: 0.95 };
  if (status === 'layer-violation') return { color: '#f59e0b', width: 2.2, opacity: 0.95 };
  if (status === 'bidirectional-layer') return { color: '#facc15', width: 1.0, opacity: 0.35 };
  return { color: '#64748b', width: 0.7, opacity: 0.22 };
}

function renderGraphPanel(graph, positions, bands, ox, oy, pw, ph, title) {
  const out = [];
  out.push(`<g transform="translate(${ox},${oy})">`);
  out.push(
    `<rect x="0" y="0" width="${pw}" height="${ph}" rx="10" fill="#111827" stroke="#1f2937" stroke-width="1.2"/>`
  );
  out.push(`<text x="14" y="24" fill="#e2e8f0" font-size="14" font-weight="700">${esc(title)}</text>`);
  out.push(
    `<text x="${pw - 14}" y="24" text-anchor="end" fill="#94a3b8" font-size="11">C=${graph.summary.cStruct.toFixed(3)} · SCC=${graph.summary.sccCount} · DAG=${graph.summary.violationCount}</text>`
  );
  renderLayerMargin(bands, '0.92', out);

  for (const e of graph.edges) {
    const p1 = positions.get(e.from);
    const p2 = positions.get(e.to);
    if (!p1 || !p2) continue;
    const st = edgeStroke(e.status);
    out.push(
      `<line x1="${p1.x}" y1="${p1.y + 28}" x2="${p2.x}" y2="${p2.y + 28}" stroke="${st.color}" stroke-width="${st.width}" stroke-opacity="${st.opacity}"/>`
    );
  }

  for (const n of graph.nodes) {
    const p = positions.get(n.id);
    if (!p) continue;
    const cy = p.y + 28;
    if (n.effectiveDeg > 7 || n.loc > 800) {
      out.push(
        `<circle cx="${p.x}" cy="${cy}" r="${(p.r + 2.4).toFixed(1)}" fill="none" stroke="#f97316" stroke-width="1.2" stroke-opacity="0.75"/>`
      );
    }
    out.push(
      `<circle cx="${p.x}" cy="${cy}" r="${p.r}" fill="${layerColor(n.layer)}" stroke="#0b0f17" stroke-width="0.8"><title>${esc(n.id)} (${n.layer}/${n.paradigm}, ${n.loc} LOC, d_eff=${n.effectiveDeg})</title></circle>`
    );
  }

  out.push('</g>');
  return out.join('\n');
}

function moveEdgeColor(type) {
  if (type === '-pruned') return '#22c55e';
  if (type === '+cycle') return '#ff4d6d';
  if (type === '+violation') return '#f59e0b';
  if (type === '+cross-paradigm') return '#a78bfa';
  return '#38bdf8';
}

function resolveLabelY(lx, baseY, placedLabels) {
  let ly = baseY;
  let guard = 0;
  while (guard < 12 && placedLabels.some((prev) => Math.abs(prev.x - lx) < 105 && Math.abs(prev.y - ly) < 15)) {
    ly += 15;
    guard += 1;
  }
  return ly;
}

function renderHighlightedLabels(diff, positions, pw, out) {
  const highlighted = [
    ...new Set(diff.edgeMoves.flatMap((e) => [e.from, e.to]).concat(diff.nodeMoves.map((m) => m.id))),
  ]
    .map((id) => ({ id, p: positions.get(id) }))
    .filter((item) => item.p)
    .sort((a, b) => a.p.y - b.p.y || a.p.x - b.p.x);
  for (const { p } of highlighted) {
    out.push(
      `<circle cx="${p.x}" cy="${p.y + 28}" r="${(p.r + 1.5).toFixed(1)}" fill="#f8fafc" stroke="#38bdf8" stroke-width="1.8"/>`
    );
  }
  const placedLabels = [];
  for (const { id, p } of highlighted) {
    const label = id.split('/').pop();
    const flip = p.x > pw - 115;
    const lx = flip ? p.x - p.r - 6 : p.x + p.r + 6;
    const ly = resolveLabelY(lx, p.y + 32, placedLabels);
    placedLabels.push({ x: lx, y: ly });
    const anchor = flip ? ' text-anchor="end"' : '';
    const textW = label.length * 6.2 + 8;
    const rx = flip ? lx - textW + 4 : lx - 4;
    out.push(
      `<rect x="${rx.toFixed(1)}" y="${(ly - 10.5).toFixed(1)}" width="${textW.toFixed(1)}" height="13.5" rx="3" fill="#0b0f17" fill-opacity="0.82"/>`
    );
    out.push(
      `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}"${anchor} fill="#f8fafc" font-size="10" font-weight="600">${esc(label)}</text>`
    );
  }
}

function renderMovementsPanel(after, diff, positions, bands, ox, oy, pw, ph) {
  const out = [];
  out.push(`<g transform="translate(${ox},${oy})">`);
  out.push(
    `<rect x="0" y="0" width="${pw}" height="${ph}" rx="10" fill="#111827" stroke="#1f2937" stroke-width="1.2"/>`
  );
  out.push(`<text x="14" y="24" fill="#e2e8f0" font-size="14" font-weight="700">MOUVEMENTS TOPOLOGIQUES</text>`);
  out.push(
    `<text x="${pw - 14}" y="24" text-anchor="end" fill="#94a3b8" font-size="11">ΔEdges=${diff.edgeMoves.length} · ΔNodes=${diff.nodeMoves.length}</text>`
  );
  renderLayerMargin(bands, '0.45', out);

  for (const n of after.nodes) {
    const p = positions.get(n.id);
    if (!p) continue;
    out.push(
      `<circle cx="${p.x}" cy="${p.y + 28}" r="${Math.max(2.5, p.r * 0.55).toFixed(1)}" fill="#334155" fill-opacity="0.55"/>`
    );
  }

  for (const em of diff.edgeMoves) {
    const p1 = positions.get(em.from);
    const p2 = positions.get(em.to);
    if (!p1 || !p2) continue;
    const col = moveEdgeColor(em.type);
    const dash = em.type === '-pruned' ? ' stroke-dasharray="5,3"' : '';
    out.push(
      `<line x1="${p1.x}" y1="${p1.y + 28}" x2="${p2.x}" y2="${p2.y + 28}" stroke="${col}" stroke-width="2.4"${dash}><title>${esc(`${em.type}: ${em.from} -> ${em.to}`)}</title></line>`
    );
  }

  renderHighlightedLabels(diff, positions, pw, out);
  out.push('</g>');
  return out.join('\n');
}

function renderGauge(cBefore, cAfter, x, y, w) {
  const mapX = (v) => x + ((Math.max(-1, Math.min(1, v)) + 1) / 2) * w;
  const sweetStart = mapX(0.6);
  const sweetW = mapX(0.8) - sweetStart;
  const bx = mapX(cBefore);
  const ax = mapX(cAfter);
  const parts = [];
  parts.push(`<rect x="${x}" y="${y}" width="${w}" height="10" rx="5" fill="#1e293b"/>`);
  parts.push(
    `<rect x="${sweetStart.toFixed(1)}" y="${y}" width="${sweetW.toFixed(1)}" height="10" rx="3" fill="#10b981" fill-opacity="0.45"/>`
  );
  parts.push(`<circle cx="${bx.toFixed(1)}" cy="${y + 5}" r="4.5" fill="#94a3b8"/>`);
  parts.push(
    `<circle cx="${ax.toFixed(1)}" cy="${y + 5}" r="5.5" fill="#38bdf8" stroke="#0b0f17" stroke-width="1.2"/>`
  );
  parts.push(`<text x="${x}" y="${y + 24}" fill="#64748b" font-size="10">-1.0</text>`);
  parts.push(
    `<text x="${(x + w * 0.5).toFixed(1)}" y="${y + 24}" text-anchor="middle" fill="#10b981" font-size="10">Sweet Spot [+0.60, +0.80]</text>`
  );
  parts.push(`<text x="${x + w}" y="${y + 24}" text-anchor="end" fill="#64748b" font-size="10">+1.0</text>`);
  return parts.join('\n');
}

export function renderDiffSvg(
  before,
  after,
  diff,
  { title = 'Iron Bastion — Topological Coherence Diff (IBCG)' } = {}
) {
  const W = 1680;
  const H = 760;
  const panelW = 532;
  const panelH = 560;
  const topY = 96;

  const unionNodesMap = new Map();
  for (const n of before.nodes) unionNodesMap.set(n.id, n);
  for (const n of after.nodes) unionNodesMap.set(n.id, n);
  const unionNodes = [...unionNodesMap.values()];
  const { bands } = computeLayerBands(unionNodes, panelH - 36, 26);
  const positions = computeDeterministicLayout(unionNodes, panelW, panelH - 36, 26, 74);

  const deltaSign = diff.deltaCStruct >= 0 ? '+' : '';
  const walkSign = diff.deltaWalkCostTouched >= 0 ? '+' : '';
  const deltaCol = diff.deltaCStruct >= 0 ? '#22c55e' : '#ef4444';

  const legendItems = [
    ['#ff4d6d', 'Cycle SCC'],
    ['#f59e0b', 'DAG Violation'],
    ['#facc15', 'Bidirectional Layer'],
    ['#22c55e', 'Pruned (-pruned)'],
    ['#38bdf8', 'Added (+dag-ok)'],
    ['#a78bfa', 'Added (+cross-paradigm)'],
    ['#f97316', 'Tangle Hub (d_eff > 7)'],
  ];

  const legendSvg = legendItems
    .map(
      ([c, lbl], i) =>
        `<circle cx="${24 + i * 232}" cy="${H - 28}" r="5" fill="${c}"/><text x="${34 + i * 232}" y="${H - 24}" fill="#cbd5e1" font-size="11">${esc(lbl)}</text>`
    )
    .join('\n');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">`,
    `<rect width="${W}" height="${H}" fill="#0b0f17"/>`,
    `<text x="20" y="34" fill="#f8fafc" font-size="19" font-weight="700">${esc(title)}</text>`,
    `<text x="20" y="58" fill="#94a3b8" font-size="12">C_struct: ${before.summary.cStruct.toFixed(4)} → <tspan fill="${deltaCol}" font-weight="700">${after.summary.cStruct.toFixed(4)} (${deltaSign}${diff.deltaCStruct.toFixed(4)})</tspan> · ΔWalkCost_touched: ${walkSign}${diff.deltaWalkCostTouched.toFixed(3)} · SCC: ${before.summary.sccCount}→${after.summary.sccCount} · DAG Leaks: ${before.summary.violationCount}→${after.summary.violationCount}</text>`,
    renderGauge(before.summary.cStruct, after.summary.cStruct, W - 440, 26, 420),
    renderGraphPanel(before, positions, bands, 20, topY, panelW, panelH, 'AVANT (Baseline)'),
    renderGraphPanel(after, positions, bands, 20 + panelW + 22, topY, panelW, panelH, 'APRÈS (Working Tree)'),
    renderMovementsPanel(after, diff, positions, bands, 20 + (panelW + 22) * 2, topY, panelW, panelH),
    `<rect x="16" y="${H - 48}" width="${W - 32}" height="36" rx="8" fill="#111827" stroke="#1f2937"/>`,
    legendSvg,
    '</svg>',
  ].join('\n');
}
