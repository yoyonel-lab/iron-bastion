/**
 * Street Fighter VI-style Live Replay & Bot Decision Analysis Overlay (F5 / ?analysis=1).
 *
 * - Zero cost when closed (`0` fetch, `0` canvas draw, `0` DOM touch).
 * - Zero Blink reflow when open: 1 pre-allocated Canvas 2D (Input History + Virtual Stick +
 *   90-frame Frame Meter) + 1 static SVG decision graph toggled solely via CSS classes.
 * - Lazy-loads Option A binary sidecar `replays/*.trace.bin` (IBT1) only when enabled during a replay.
 */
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
  '#334155', // IDLE
  '#38bdf8', // CORRIDOR
  '#f59e0b', // BOSS_A
  '#f43f5e', // BOSS_B
  '#34d399', // ROLL
  '#818cf8', // LOCK
  '#fde047', // INVULN
  '#fb923c', // AVOID
  '#e879f9', // GUARD_CORE
  '#64748b', // TRANSITION
];

const BUTTON_SPECS = [
  { flag: REPLAY_FLAG.FIRE, label: 'F', full: 'FIRE', color: '#38bdf8' },
  { flag: REPLAY_FLAG.LOCK, label: 'L', full: 'LOCK', color: '#818cf8' },
  { flag: REPLAY_FLAG.BOOST, label: 'B', full: 'BST', color: '#34d399' },
  { flag: REPLAY_FLAG.BRAKE, label: 'K', full: 'BRK', color: '#fb923c' },
  { flag: REPLAY_FLAG.ROLL_L, label: 'RL', full: 'ROLL L', color: '#2dd4bf' },
  { flag: REPLAY_FLAG.ROLL_R, label: 'RR', full: 'ROLL R', color: '#2dd4bf' },
  { flag: REPLAY_FLAG.BOMB, label: 'N', full: 'NOVA', color: '#f43f5e' },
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
    ctx.restore();
    return;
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
  const rowH = 22;
  const maxRows = Math.min(20, Math.max(6, Math.floor((h - 26) / rowH)));
  const panelW = 166;
  const panelH = maxRows * rowH + 26;

  ctx.fillStyle = 'rgba(7, 13, 24, 0.78)';
  ctx.strokeStyle = 'rgba(87, 230, 255, 0.32)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, panelW, panelH, 8);
  ctx.fill();
  ctx.stroke();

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
    for (let i = 0; i < BUTTON_SPECS.length; i++) {
      const b = BUTTON_SPECS[i];
      if ((entry.flags & b.flag) === 0) continue;
      const bw = b.label.length > 1 ? 20 : 15;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.roundRect(bx, ry + 3, bw, 14, 3);
      ctx.fill();
      ctx.fillStyle = '#06101c';
      ctx.font = '800 9px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(b.label, bx + bw * 0.5, ry + 10.5);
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
  for (let i = 0; i < BUTTON_SPECS.length; i++) {
    const b = BUTTON_SPECS[i];
    const active = (last.flags & b.flag) !== 0;
    const bx = btnX0 + (i % 4) * 52;
    const by = cy - 18 + Math.floor(i / 4) * 20;
    ctx.fillStyle = active ? b.color : 'rgba(30, 41, 59, 0.85)';
    ctx.strokeStyle = active ? '#ffffff' : 'rgba(148, 163, 184, 0.3)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, 46, 16, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = active ? '#06101c' : '#94a3b8';
    ctx.font = '700 9px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(b.full, bx + 23, by + 8.5);
  }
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
  const legend = [
    ['CORR', METER_COLORS[FRAME_TAG.CORRIDOR]],
    ['BOSS-A', METER_COLORS[FRAME_TAG.BOSS_A]],
    ['BOSS-B', METER_COLORS[FRAME_TAG.BOSS_B]],
    ['LOCK', METER_COLORS[FRAME_TAG.LOCK]],
    ['ROLL', METER_COLORS[FRAME_TAG.ROLL]],
    ['AVOID', METER_COLORS[FRAME_TAG.AVOID]],
    ['GUARD', METER_COLORS[FRAME_TAG.GUARD_CORE]],
  ];
  let lx = x;
  for (let i = 0; i < legend.length; i++) {
    ctx.fillStyle = legend[i][1];
    ctx.fillRect(lx, y + barH + 5, 7, 7);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(legend[i][0], lx + 10, y + barH + 9);
    lx += 54;
  }
}

function drawBottomDock(ctx, buf, viewW, viewH) {
  const dockW = Math.min(580, viewW - 210);
  if (dockW < 280) return;
  const dockH = 104;
  const x = Math.round((viewW - dockW) * 0.5);
  const y = viewH - dockH - 14;

  ctx.fillStyle = 'rgba(7, 13, 24, 0.8)';
  ctx.strokeStyle = 'rgba(87, 230, 255, 0.32)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, dockW, dockH, 10);
  ctx.fill();
  ctx.stroke();

  drawVirtualController(ctx, buf.getLastInput(), x + 42, y + 36);
  drawFrameMeter(ctx, buf, x + 12, y + 68, dockW - 24);
}

function formatReasons(flags) {
  if (!flags) return 'NOMINAL';
  const parts = [];
  for (let i = 0; i < REASON_LABELS.length; i++) {
    if ((flags & REASON_LABELS[i][0]) !== 0) parts.push(REASON_LABELS[i][1]);
  }
  return parts.length > 0 ? parts.join(' · ') : 'NOMINAL';
}

function formatTargetPill(decision) {
  if (!decision || decision.branch === DECISION_BRANCH.HUMAN) return 'PILOT: HUMAN LIVE';
  const name = BRANCH_NAMES[decision.branch] || 'BOT';
  const hpStr = decision.hp >= 0 ? ` (${decision.hp} HP)` : '';
  const coordStr = ` @ (${decision.aimX.toFixed(1)}, ${decision.aimY.toFixed(1)})`;
  return `${name}: ${decision.target || '—'}${hpStr}${coordStr}`;
}

/**
 * Creates the F5 SF6-style Live Analysis Overlay controller.
 */
export function createAnalysisOverlay({
  state,
  keys,
  getReplayStatus = () => null,
  doc = globalThis.document,
  win = globalThis.window,
  fetchImpl = typeof fetch === 'function' ? (...a) => fetch(...a) : null,
}) {
  const buf = createAnalysisBuffer(20, 90);
  const traceCache = new Map();
  const inFlight = new Map();
  let enabled = false;
  let activeTraceUrl = null;
  let activeCursor = null;
  let lastDecision = null;
  let prevBranch = -1;
  let prevReasons = -1;
  let prevFsmText = '';
  let prevTargetText = '';
  let prevReasonText = '';
  let canvasW = 0;
  let canvasH = 0;
  let canvasDpr = 1;

  const dom = {
    root: doc?.getElementById?.('analysis-overlay') || null,
    canvas: doc?.getElementById?.('analysis-canvas') || null,
    pill: doc?.getElementById?.('analysis-pill') || null,
    hudTopLeft: doc?.querySelector?.('.hud-top-left') || null,
    fsmEl: doc?.getElementById?.('an-fsm-pill') || null,
    targetEl: doc?.getElementById?.('an-target-pill') || null,
    reasonEl: doc?.getElementById?.('an-reason-pill') || null,
    nodes: BRANCH_NODE_IDS.map((id) => doc?.getElementById?.(id) || null),
    stageCorridor: doc?.getElementById?.('an-stage-corridor') || null,
    stageBoss: doc?.getElementById?.('an-stage-boss') || null,
    stageDirect: doc?.getElementById?.('an-stage-direct') || null,
    stagePd: doc?.getElementById?.('an-stage-pd') || null,
    modAvoid: doc?.getElementById?.('an-mod-avoid') || null,
    modRoll: doc?.getElementById?.('an-mod-roll') || null,
    modVantage: doc?.getElementById?.('an-mod-vantage') || null,
    modDodge: doc?.getElementById?.('an-mod-dodge') || null,
    modGuard: doc?.getElementById?.('an-mod-guard') || null,
    modMotor: doc?.getElementById?.('an-mod-motor') || null,
  };
  const ctx = dom.canvas?.getContext?.('2d') || null;
  let cachedHistTop = 268;

  function syncCanvasSize() {
    if (!dom.canvas || !win) return;
    const w = win.innerWidth || 1280;
    const h = win.innerHeight || 720;
    const dpr = Math.min(win.devicePixelRatio || 1, 1.5);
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
      activeTraceUrl = null;
      activeCursor = null;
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
        const buf = await res.arrayBuffer();
        const data = await decompressDecisionTraceBinary(buf);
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
      activeTraceUrl = null;
      activeCursor = null;
      return;
    }
    const desired = deriveTraceUrl(st.replayUrl);
    if (desired && desired !== activeTraceUrl) {
      loadTraceForReplayUrl(st.replayUrl);
    }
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

  function toggle() {
    return setEnabled(!enabled);
  }

  function reset() {
    buf.reset();
    activeCursor?.reset();
    lastDecision = null;
    prevBranch = -1;
    prevReasons = -1;
  }

  function recordTick() {
    if (!enabled) return;
    syncTraceForActiveReplay();
    const st = getReplayStatus();
    const tick = st?.active ? Math.max(0, (st.tick || 1) - 1) : -1;
    const dec = st?.active && activeCursor ? activeCursor.sampleAtTick(tick) : null;
    lastDecision = dec;
    const input = sampleLiveInputState(state, keys);
    const tag = classifyFrameTag(state, dec);
    buf.pushTick(input.sx, input.sy, input.flags, tag);
  }

  function syncPipelineNodes(branch, reasons) {
    const isCorridor =
      branch === DECISION_BRANCH.RING || branch === DECISION_BRANCH.ENEMY || branch === DECISION_BRANCH.CRUISE;
    const isBoss =
      branch === DECISION_BRANCH.BOSS_BARB ||
      branch === DECISION_BRANCH.BOSS_GEN ||
      branch === DECISION_BRANCH.BOSS_CORE;
    const isBotActive = isCorridor || isBoss;

    for (let i = 0; i < dom.nodes.length; i++) {
      dom.nodes[i]?.classList?.toggle('an-active', i === branch);
    }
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
    const bossDodge =
      (reasons & (DECISION_FLAG.DODGE_BEAM | DECISION_FLAG.DODGE_BOA | DECISION_FLAG.DODGE_BOLT)) !== 0;
    dom.modDodge?.classList?.toggle('an-mod-active', isBoss && bossDodge);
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
    if (dom.fsmEl && fsmText !== prevFsmText) {
      dom.fsmEl.textContent = fsmText;
      prevFsmText = fsmText;
    }
    const targetText = formatTargetPill(lastDecision);
    if (dom.targetEl && targetText !== prevTargetText) {
      dom.targetEl.textContent = targetText;
      prevTargetText = targetText;
    }
    const reasonText = lastDecision ? formatReasons(lastDecision.reasons) : 'LIVE INPUT';
    if (dom.reasonEl && reasonText !== prevReasonText) {
      dom.reasonEl.textContent = reasonText;
      prevReasonText = reasonText;
    }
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

  function getSnapshot() {
    return {
      enabled,
      traceUrl: activeTraceUrl,
      traceLoaded: Boolean(activeCursor && activeCursor.getLength() > 0),
      historyCount: buf.getHistoryCount(),
      meterCount: buf.getMeterCount(),
      totalTicks: buf.getTotalTicks(),
      lastInput: { ...buf.getLastInput() },
      lastDecision: lastDecision ? { ...lastDecision } : null,
    };
  }

  return {
    isEnabled: () => enabled,
    setEnabled,
    toggle,
    reset,
    recordTick,
    render,
    loadTraceForReplayUrl,
    getSnapshot,
  };
}
