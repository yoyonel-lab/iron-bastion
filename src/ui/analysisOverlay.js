/** Street Fighter VI-style Live Replay & Bot Decision Analysis Overlay (F5 / ?analysis=1). */
import { REPLAY_FLAG } from '../core/replay.js';
import {
  BRANCH_NAMES,
  DECISION_BRANCH,
  DECISION_FLAG,
  FRAME_TAG,
  classifyFrameTag,
  createAnalysisBuffer,
  createDecisionTraceCursor,
  decompressDecisionTraceBinary,
  deriveTraceUrl,
  sampleLiveInputState,
} from '../core/analysisTrace.js';

const DIR_ANGLES = [
  null,
  0,
  -Math.PI / 4,
  -Math.PI / 2,
  (-3 * Math.PI) / 4,
  Math.PI,
  (3 * Math.PI) / 4,
  Math.PI / 2,
  Math.PI / 4,
];
const METER_COLORS = [
  '#334155',
  '#38bdf8',
  '#f59e0b',
  '#f43f5e',
  '#34d399',
  '#818cf8',
  '#fde047',
  '#fb923c',
  '#e879f9',
  '#64748b',
];
const BUTTON_SPECS = [
  [REPLAY_FLAG.FIRE, 'F', 'FIRE', '#38bdf8'],
  [REPLAY_FLAG.LOCK, 'L', 'LOCK', '#818cf8'],
  [REPLAY_FLAG.BOOST, 'B', 'BST', '#34d399'],
  [REPLAY_FLAG.BRAKE, 'K', 'BRK', '#fb923c'],
  [REPLAY_FLAG.ROLL_L, 'RL', 'ROLL L', '#2dd4bf'],
  [REPLAY_FLAG.ROLL_R, 'RR', 'ROLL R', '#2dd4bf'],
  [REPLAY_FLAG.BOMB, 'N', 'NOVA', '#f43f5e'],
];
const REASON_LABELS = [
  [DECISION_FLAG.GUARD_CORE, 'GUARD CORE'],
  [DECISION_FLAG.VANTAGE_OFFSET, 'VANTAGE'],
  [DECISION_FLAG.AVOID_OBS, 'AVOID OBS'],
  [DECISION_FLAG.DODGE_BEAM, 'DODGE BEAM'],
  [DECISION_FLAG.DODGE_BOA, 'DODGE BOA'],
  [DECISION_FLAG.DODGE_BOLT, 'DODGE BOLT'],
  [DECISION_FLAG.MOTOR_CLAMP, 'MOTOR CAP'],
];
const METER_LEGEND = [
  ['CORR', FRAME_TAG.CORRIDOR],
  ['BOSS-A', FRAME_TAG.BOSS_A],
  ['BOSS-B', FRAME_TAG.BOSS_B],
  ['LOCK', FRAME_TAG.LOCK],
  ['ROLL', FRAME_TAG.ROLL],
  ['AVOID', FRAME_TAG.AVOID],
  ['GUARD', FRAME_TAG.GUARD_CORE],
];
const BRANCH_NODE_IDS = [
  'an-node-human',
  'an-node-ring',
  'an-node-enemy',
  'an-node-cruise',
  'an-node-barb',
  'an-node-gen',
  'an-node-core',
  'an-node-trans',
];
const SVG_NS = 'http://www.w3.org/2000/svg';
const GRAPH_EDGE_D =
  'M60,27 H252 V39 H264 M60,51 H252 V39 M60,95 H71 M71,76 V114 M71,76 H82 M71,95 H82 M71,114 H82 M140,76 H153 M140,95 H153 M140,114 H153 M153,76 V114 M153,83 H166 M153,107 H166 M60,159 H71 M71,140 V178 M71,140 H82 M71,159 H82 M71,178 H82 M140,140 H153 M140,159 H153 M140,178 H153 M153,140 V178 M153,140 H166 M153,159 H166 M153,178 H166 M240,83 H252 M240,107 H252 M240,140 H252 M240,159 H252 M240,178 H252 M252,83 V178 M252,107 H264 M300,118 V144';
const GRAPH_COLS = '32:DISPATCH|111:1. CIBLE|203:2. MODS|300:3. MOTEUR';
const GRAPH_NODES = [
  'an-node-human|4|18|56|18|32|30|HUMAN',
  'an-node-trans|4|42|56|18|32|54|TRANS',
  'an-stage-corridor|4|84|56|22|32|98|COULOIR',
  'an-stage-boss|4|148|56|22|32|162|BOSS',
  'an-node-ring|82|68|58|16|111|79|RING',
  'an-node-enemy|82|87|58|16|111|98|ENEMY',
  'an-node-cruise|82|106|58|16|111|117|CRUISE',
  'an-node-barb|82|132|58|16|111|143|BARB',
  'an-node-gen|82|151|58|16|111|162|GEN',
  'an-node-core|82|170|58|16|111|181|CORE',
  'an-mod-avoid|166|75|74|16|203|86|AVOID OBS',
  'an-mod-roll|166|99|74|16|203|110|ROLL BOLT',
  'an-mod-vantage|166|132|74|16|203|143|VANTAGE',
  'an-mod-dodge|166|151|74|16|203|162|DODGE',
  'an-mod-guard|166|170|74|16|203|181|GUARD CORE',
  'an-stage-direct|264|30|72|18|300|42|DIRECT OUT',
  'an-stage-pd|264|96|72|22|300|110|3. PD STICK',
  'an-mod-motor|264|144|72|22|300|158|4. MOTOR',
];

export function mountAnalysisGraphSvg(doc) {
  const svg = doc?.getElementById?.('analysis-graph-svg');
  if (!svg || svg.childElementCount > 0 || typeof doc.createElementNS !== 'function') return;
  const mk = (tag, attrs, txt) => {
    const n = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (txt) n.textContent = txt;
    return n;
  };
  for (const col of GRAPH_COLS.split('|')) {
    const [x, txt] = col.split(':');
    svg.appendChild(mk('text', { class: 'an-lbl', x, y: '10', 'text-anchor': 'middle' }, txt));
  }
  svg.appendChild(mk('path', { class: 'an-edge', d: GRAPH_EDGE_D }));
  for (const row of GRAPH_NODES) {
    const [id, x, y, width, height, tx, ty, txt] = row.split('|');
    const g = mk('g', { id, class: 'an-node' });
    g.appendChild(mk('rect', { x, y, width, height, rx: '4' }));
    g.appendChild(mk('text', { x: tx, y: ty }, txt));
    svg.appendChild(g);
  }
}

function roundBox(ctx, x, y, w, h, r, fill, stroke) {
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
  if (stroke) ctx.stroke();
}

function drawArrowGlyph(ctx, cx, cy, r, dir) {
  ctx.save();
  ctx.translate(cx, cy);
  if (dir === 0) {
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.52, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.85)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = 'rgba(203, 213, 225, 0.9)';
    ctx.font = '700 9px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 0, 0.5);
    return ctx.restore();
  }
  ctx.rotate(DIR_ANGLES[dir] || 0);
  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(0, -r * 0.68);
  ctx.lineTo(0, -r * 0.28);
  ctx.lineTo(-r * 0.85, -r * 0.28);
  ctx.lineTo(-r * 0.85, r * 0.28);
  ctx.lineTo(0, r * 0.28);
  ctx.lineTo(0, r * 0.68);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawInputHistory(ctx, buf, x, y, h) {
  const rowH = 22,
    panelW = 166;
  const maxRows = Math.min(20, Math.max(6, Math.floor((h - 26) / rowH)));
  roundBox(ctx, x, y, panelW, maxRows * rowH + 26, 8, 'rgba(7, 13, 24, 0.78)', 'rgba(87, 230, 255, 0.32)');
  ctx.fillStyle = '#57e6ff';
  ctx.font = '700 10px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('INPUT HISTORY (60Hz)', x + 10, y + 13);

  buf.forEachHistory((entry, idx) => {
    if (idx >= maxRows) return;
    const ry = y + 26 + idx * rowH;
    if (idx === 0) {
      ctx.fillStyle = 'rgba(87, 230, 255, 0.14)';
      ctx.fillRect(x + 4, ry, panelW - 8, rowH - 2);
    }
    ctx.fillStyle = idx === 0 ? '#f8fafc' : '#94a3b8';
    ctx.font = '700 11px monospace';
    ctx.textAlign = 'right';
    ctx.fillText(String(entry.frames).padStart(2, '0'), x + 26, ry + rowH * 0.48);
    drawArrowGlyph(ctx, x + 42, ry + rowH * 0.48, 6.5, entry.dir);
    let bx = x + 56;
    for (const [flag, label, , color] of BUTTON_SPECS) {
      if ((entry.flags & flag) === 0) continue;
      const bw = label.length > 1 ? 20 : 15;
      roundBox(ctx, bx, ry + 3, bw, 14, 3, color, null);
      ctx.fillStyle = '#06101c';
      ctx.font = '800 9px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, bx + bw * 0.5, ry + 10.5);
      bx += bw + 3;
      if (bx > x + panelW - 18) break;
    }
  });
}

function drawVirtualController(ctx, last, cx, cy) {
  const gateR = 26;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, gateR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - gateR, cy);
  ctx.lineTo(cx + gateR, cy);
  ctx.moveTo(cx, cy - gateR);
  ctx.lineTo(cx, cy + gateR);
  ctx.stroke();
  const dx = Math.max(-1, Math.min(1, last.sx)) * (gateR - 5);
  const dy = -Math.max(-1, Math.min(1, last.sy)) * (gateR - 5);
  ctx.strokeStyle = '#57e6ff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + dx, cy + dy);
  ctx.stroke();
  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.arc(cx + dx, cy + dy, 4.5, 0, Math.PI * 2);
  ctx.fill();

  const btnX0 = cx + gateR + 14;
  BUTTON_SPECS.forEach(([flag, , full, color], i) => {
    const active = (last.flags & flag) !== 0;
    const bx = btnX0 + (i % 4) * 52,
      by = cy - 18 + Math.floor(i / 4) * 20;
    roundBox(
      ctx,
      bx,
      by,
      46,
      16,
      4,
      active ? color : 'rgba(30, 41, 59, 0.85)',
      active ? '#ffffff' : 'rgba(148, 163, 184, 0.3)'
    );
    ctx.fillStyle = active ? '#06101c' : '#94a3b8';
    ctx.font = '700 9px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(full, bx + 23, by + 8.5);
  });
}

function drawFrameMeter(ctx, buf, x, y, w) {
  const barH = 14;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.fillRect(x, y, w, barH);
  buf.forEachMeter((tag, idx, cap) => {
    const cellW = w / cap;
    ctx.fillStyle = METER_COLORS[tag] || METER_COLORS[0];
    ctx.fillRect(x + idx * cellW, y + 1, Math.max(1, cellW - 0.7), barH - 2);
  });
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, barH);
  ctx.font = '600 9px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  METER_LEGEND.forEach(([lbl, tag], i) => {
    const lx = x + i * 54;
    ctx.fillStyle = METER_COLORS[tag];
    ctx.fillRect(lx, y + barH + 5, 7, 7);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(lbl, lx + 10, y + barH + 9);
  });
}

function drawBottomDock(ctx, buf, viewW, viewH) {
  const dockW = Math.min(580, viewW - 210);
  if (dockW < 280) return;
  const dockH = 104,
    x = Math.round((viewW - dockW) * 0.5),
    y = viewH - dockH - 14;
  roundBox(ctx, x, y, dockW, dockH, 10, 'rgba(7, 13, 24, 0.8)', 'rgba(87, 230, 255, 0.32)');
  drawVirtualController(ctx, buf.getLastInput(), x + 42, y + 36);
  drawFrameMeter(ctx, buf, x + 12, y + 68, dockW - 24);
}

const formatReasons = (flags) =>
  !flags
    ? 'NOMINAL'
    : REASON_LABELS.filter(([f]) => (flags & f) !== 0)
        .map(([, lbl]) => lbl)
        .join(' · ') || 'NOMINAL';

function formatTargetPill(decision) {
  if (!decision || decision.branch === DECISION_BRANCH.HUMAN) return 'PILOT: HUMAN LIVE';
  return `${BRANCH_NAMES[decision.branch] || 'BOT'}: ${decision.target || '—'}${decision.hp >= 0 ? ` (${decision.hp} HP)` : ''} @ (${decision.aimX.toFixed(1)}, ${decision.aimY.toFixed(1)})`;
}

/** Creates the F5 SF6-style Live Analysis Overlay controller. */
export function createAnalysisOverlay({
  state,
  keys,
  getReplayStatus = () => null,
  doc = globalThis.document,
  win = globalThis.window,
  fetchImpl = typeof fetch === 'function' ? (...a) => fetch(...a) : null,
}) {
  const $ = (id) => doc?.getElementById?.(id) || null;
  const buf = createAnalysisBuffer(20, 90);
  const traceCache = new Map();
  const inFlight = new Map();
  let enabled = false,
    activeTraceUrl = null,
    activeCursor = null,
    lastDecision = null;
  let prevBranch = -1,
    prevReasons = -1,
    prevFsmText = '',
    prevTargetText = '',
    prevReasonText = '';
  let canvasW = 0,
    canvasH = 0,
    canvasDpr = 1,
    cachedHistTop = 268;

  mountAnalysisGraphSvg(doc);
  const dom = {
    root: $('analysis-overlay'),
    canvas: $('analysis-canvas'),
    pill: $('analysis-pill'),
    hudTopLeft: doc?.querySelector?.('.hud-top-left') || null,
    fsmEl: $('an-fsm-pill'),
    targetEl: $('an-target-pill'),
    reasonEl: $('an-reason-pill'),
    nodes: BRANCH_NODE_IDS.map($),
    stageCorridor: $('an-stage-corridor'),
    stageBoss: $('an-stage-boss'),
    stageDirect: $('an-stage-direct'),
    stagePd: $('an-stage-pd'),
    modAvoid: $('an-mod-avoid'),
    modRoll: $('an-mod-roll'),
    modVantage: $('an-mod-vantage'),
    modDodge: $('an-mod-dodge'),
    modGuard: $('an-mod-guard'),
    modMotor: $('an-mod-motor'),
  };
  const ctx = dom.canvas?.getContext?.('2d') || null;

  function syncCanvasSize() {
    if (!dom.canvas || !win) return;
    const w = win.innerWidth || 1280,
      h = win.innerHeight || 720,
      dpr = Math.min(win.devicePixelRatio || 1, 1.5);
    if (w === canvasW && h === canvasH && dpr === canvasDpr) return;
    canvasW = w;
    canvasH = h;
    canvasDpr = dpr;
    dom.canvas.width = Math.round(w * dpr);
    dom.canvas.height = Math.round(h * dpr);
    const rect = dom.hudTopLeft?.getBoundingClientRect?.();
    cachedHistTop = rect && rect.bottom > 0 ? Math.round(rect.bottom + 10) : 268;
  }

  async function loadTraceForReplayUrl(replayUrl) {
    const traceUrl = deriveTraceUrl(replayUrl);
    if (!traceUrl) {
      activeTraceUrl = activeCursor = null;
      return false;
    }
    if (traceUrl === activeTraceUrl && activeCursor) return true;
    activeTraceUrl = traceUrl;
    if (traceCache.has(traceUrl)) {
      activeCursor = createDecisionTraceCursor(traceCache.get(traceUrl));
      return true;
    }
    if (inFlight.has(traceUrl)) return inFlight.get(traceUrl);
    if (!fetchImpl) return false;
    const req = (async () => {
      try {
        const res = await fetchImpl(traceUrl, { cache: 'no-store' });
        if (!res.ok) return false;
        const data = await decompressDecisionTraceBinary(await res.arrayBuffer());
        traceCache.set(traceUrl, data);
        if (activeTraceUrl === traceUrl) activeCursor = createDecisionTraceCursor(data);
        return true;
      } catch {
        return false;
      } finally {
        inFlight.delete(traceUrl);
      }
    })();
    inFlight.set(traceUrl, req);
    return req;
  }

  function syncTraceForActiveReplay() {
    const st = getReplayStatus();
    if (!st?.active || !st.replayUrl) {
      activeTraceUrl = activeCursor = null;
      return;
    }
    const desired = deriveTraceUrl(st.replayUrl);
    if (desired && desired !== activeTraceUrl) loadTraceForReplayUrl(st.replayUrl);
  }

  function setEnabled(next) {
    const want = Boolean(next);
    if (want === enabled) return enabled;
    enabled = want;
    if (dom.root) dom.root.style.display = enabled ? 'block' : 'none';
    if (dom.pill) dom.pill.style.display = enabled ? '' : 'none';
    doc?.body?.classList?.toggle?.('analysis-open', enabled);
    if (enabled) {
      canvasW = 0;
      syncCanvasSize();
      syncTraceForActiveReplay();
    }
    return enabled;
  }

  function recordTick() {
    if (!enabled) return;
    syncTraceForActiveReplay();
    const st = getReplayStatus();
    const tick = st?.active ? Math.max(0, (st.tick || 1) - 1) : -1;
    lastDecision = st?.active && activeCursor ? activeCursor.sampleAtTick(tick) : null;
    const input = sampleLiveInputState(state, keys);
    buf.pushTick(input.sx, input.sy, input.flags, classifyFrameTag(state, lastDecision));
  }

  function syncPipelineNodes(branch, reasons) {
    const isCorridor =
      branch === DECISION_BRANCH.RING || branch === DECISION_BRANCH.ENEMY || branch === DECISION_BRANCH.CRUISE;
    const isBoss =
      branch === DECISION_BRANCH.BOSS_BARB ||
      branch === DECISION_BRANCH.BOSS_GEN ||
      branch === DECISION_BRANCH.BOSS_CORE;
    const isBotActive = isCorridor || isBoss;
    for (let i = 0; i < dom.nodes.length; i++) dom.nodes[i]?.classList?.toggle('an-active', i === branch);
    dom.stageCorridor?.classList?.toggle('an-active', isCorridor);
    dom.stageBoss?.classList?.toggle('an-active', isBoss);
    dom.stageDirect?.classList?.toggle('an-active', !isBotActive);
    dom.stagePd?.classList?.toggle('an-active', isBotActive);
    const motorClamped = (reasons & DECISION_FLAG.MOTOR_CLAMP) !== 0;
    dom.modMotor?.classList?.toggle('an-active', isBotActive && !motorClamped);
    dom.modMotor?.classList?.toggle('an-warn', isBotActive && motorClamped);
    dom.modAvoid?.classList?.toggle('an-mod-active', (reasons & DECISION_FLAG.AVOID_OBS) !== 0);
    dom.modRoll?.classList?.toggle('an-mod-active', isCorridor && (reasons & DECISION_FLAG.DODGE_BOLT) !== 0);
    dom.modVantage?.classList?.toggle('an-mod-active', (reasons & DECISION_FLAG.VANTAGE_OFFSET) !== 0);
    dom.modDodge?.classList?.toggle(
      'an-mod-active',
      isBoss && (reasons & (DECISION_FLAG.DODGE_BEAM | DECISION_FLAG.DODGE_BOA | DECISION_FLAG.DODGE_BOLT)) !== 0
    );
    dom.modGuard?.classList?.toggle('an-mod-active', (reasons & DECISION_FLAG.GUARD_CORE) !== 0);
  }

  function syncSvgGraph() {
    const branch = lastDecision ? lastDecision.branch : DECISION_BRANCH.HUMAN;
    const reasons = lastDecision ? lastDecision.reasons : 0;
    if (branch !== prevBranch || reasons !== prevReasons) {
      syncPipelineNodes(branch, reasons);
      prevBranch = branch;
      prevReasons = reasons;
    }
    const fsmText = `FSM: ${state.fsm?.current || 'TITLE'}`;
    if (dom.fsmEl && fsmText !== prevFsmText) dom.fsmEl.textContent = prevFsmText = fsmText;
    const targetText = formatTargetPill(lastDecision);
    if (dom.targetEl && targetText !== prevTargetText) dom.targetEl.textContent = prevTargetText = targetText;
    const reasonText = lastDecision ? formatReasons(lastDecision.reasons) : 'LIVE INPUT';
    if (dom.reasonEl && reasonText !== prevReasonText) dom.reasonEl.textContent = prevReasonText = reasonText;
  }

  function render() {
    if (!enabled) return;
    syncCanvasSize();
    syncSvgGraph();
    if (!ctx || canvasW <= 0 || canvasH <= 0) return;
    ctx.save();
    ctx.setTransform(canvasDpr, 0, 0, canvasDpr, 0, 0);
    ctx.clearRect(0, 0, canvasW, canvasH);
    const histTop = Math.min(Math.max(150, cachedHistTop), Math.max(150, canvasH - 180));
    drawInputHistory(ctx, buf, 14, histTop, canvasH - histTop - 16);
    drawBottomDock(ctx, buf, canvasW, canvasH);
    ctx.restore();
  }

  return {
    isEnabled: () => enabled,
    setEnabled,
    toggle: () => setEnabled(!enabled),
    reset: () => {
      buf.reset();
      activeCursor?.reset();
      lastDecision = null;
      prevBranch = prevReasons = -1;
    },
    recordTick,
    render,
    loadTraceForReplayUrl,
    getSnapshot: () => ({
      enabled,
      traceUrl: activeTraceUrl,
      traceLoaded: Boolean(activeCursor && activeCursor.getLength() > 0),
      historyCount: buf.getHistoryCount(),
      meterCount: buf.getMeterCount(),
      totalTicks: buf.getTotalTicks(),
      lastInput: { ...buf.getLastInput() },
      lastDecision: lastDecision ? { ...lastDecision } : null,
    }),
  };
}
