// @ts-check
import * as THREE from 'three';
import { writeTextInPlace } from './domFast.js';

const _proj = new THREE.Vector3();
/** Duration (s) of initial upward hover lift before homing toward `#score-val`. */
export const SCORE_POP_HOLD_SEC = 0.34;
/** Duration (s) of quadratic Bezier magnetic flight into `#score-val`. */
export const SCORE_POP_FLIGHT_SEC = 0.58;
/** Total score popup lifetime (s) in normal motion mode. */
export const SCORE_POP_TOTAL_SEC = SCORE_POP_HOLD_SEC + SCORE_POP_FLIGHT_SEC;
/** Total score popup lifetime (s) when reduced motion is active. */
export const SCORE_POP_REDUCED_SEC = 0.95;

const HOVER_LIFT_PX = 20;
const EDGE_PAD_X = 56;
const EDGE_PAD_TOP = 64;
const EDGE_PAD_BOT = 78;
const MAX_QUEUE = 16;
const DEFAULT_TARGET_X_PX = 1160;
const DEFAULT_TARGET_Y_PX = 88;
const OVERLAP_RADIUS_PX = 44;

/**
 * @typedef {object} ScoreFlightPoint
 * @property {number} x
 * @property {number} y
 */

/**
 * @typedef {object} ScoreFlightEval
 * @property {number} x
 * @property {number} y
 * @property {number} scale
 * @property {number} opacity
 * @property {boolean} homing
 * @property {boolean} done
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const rmCls = (el, ...cls) => {
  const cl = el?.classList;
  if (cl) for (let i = 0; i < cls.length; i++) cl.remove(cls[i]);
};

/**
 * Projects a 3D world kill/pickup position into safe clamped 2D viewport pixel coordinates (zero-alloc via `out`).
 * @param {number} wx World X (m).
 * @param {number} wy World Y (m).
 * @param {number} wz World Z (m).
 * @param {THREE.Camera} camera Active projection camera.
 * @param {number} w Viewport width (px).
 * @param {number} h Viewport height (px).
 * @param {ScoreFlightPoint} out Mutated output `{ x, y }` in pixels.
 * @returns {ScoreFlightPoint}
 */
export function projectScoreOrigin(wx, wy, wz, camera, w, h, out) {
  _proj.set(wx, wy, wz).project(camera);
  let nx = _proj.x,
    ny = _proj.y;
  if (_proj.z > 1) {
    const m = Math.hypot(nx, ny) || 1;
    nx = (-nx / m) * 0.88;
    ny = (-ny / m) * 0.88;
  }
  out.x = clamp((nx * 0.5 + 0.5) * w, EDGE_PAD_X, Math.max(EDGE_PAD_X, w - EDGE_PAD_X));
  out.y = clamp((-ny * 0.5 + 0.5) * h, EDGE_PAD_TOP, Math.max(EDGE_PAD_TOP, h - EDGE_PAD_BOT));
  return out;
}

/**
 * Evaluates the 3-phase magnetic flight curve in-place into `out` (zero heap allocations).
 * @param {{ sx: number, sy: number, p0x: number, p0y: number, cx: number, cy: number, tx: number, ty: number }} slot Pooled popup slot.
 * @param {number} elapsed Elapsed time since spawn (s).
 * @param {boolean} reducedMotion Whether `prefers-reduced-motion` or `body.reduce-motion` is active.
 * @param {ScoreFlightEval} out Mutated evaluation result.
 * @returns {ScoreFlightEval}
 */
export function evaluateScoreFlight(slot, elapsed, reducedMotion, out) {
  if (reducedMotion) {
    const p = clamp(elapsed / SCORE_POP_REDUCED_SEC, 0, 1);
    out.x = slot.sx;
    out.y = slot.sy - 8 * Math.min(1, p * 2.5);
    out.scale = 1;
    out.opacity = p < 0.14 ? p / 0.14 : p > 0.72 ? Math.max(0, (1 - p) / 0.28) : 1;
    out.homing = false;
    out.done = elapsed >= SCORE_POP_REDUCED_SEC;
    return out;
  }
  if (elapsed < SCORE_POP_HOLD_SEC) {
    const p = clamp(elapsed / SCORE_POP_HOLD_SEC, 0, 1);
    const inv = 1 - p;
    out.x = slot.sx;
    out.y = slot.sy - HOVER_LIFT_PX * (1 - inv * inv * inv);
    out.scale = p < 0.34 ? 0.56 + 0.6 * (p / 0.34) : 1.16 - 0.16 * ((p - 0.34) / 0.66);
    out.opacity = Math.min(1, p * 5);
    out.homing = false;
    out.done = false;
    return out;
  }
  const u = clamp((elapsed - SCORE_POP_HOLD_SEC) / SCORE_POP_FLIGHT_SEC, 0, 1);
  const m = u * u * (0.42 + 0.58 * u);
  const inv = 1 - m;
  out.x = inv * inv * slot.p0x + 2 * inv * m * slot.cx + m * m * slot.tx;
  out.y = inv * inv * slot.p0y + 2 * inv * m * slot.cy + m * m * slot.ty;
  out.scale = 1 - 0.4 * m;
  out.opacity = u < 0.76 ? 1 : Math.max(0, (1 - u) / 0.24);
  out.homing = true;
  out.done = elapsed >= SCORE_POP_TOTAL_SEC;
  return out;
}

function computeBezierControl(p0x, p0y, tx, ty, sideSign, out) {
  const dx = tx - p0x,
    dy = ty - p0y;
  const dist = Math.hypot(dx, dy) || 1;
  const arc = Math.min(125, Math.max(24, dist * 0.22));
  let nx = -dy / dist,
    ny = dx / dist;
  if (ny > 0.2) {
    nx = -nx;
    ny = -ny;
  }
  out.cx = (p0x + tx) * 0.5 + nx * arc + sideSign * 14;
  out.cy = (p0y + ty) * 0.5 + ny * arc;
}

/**
 * Pooled, zero-GC, zero-layout-reflow world-to-HUD magnetic score popup driver.
 * @param {object} [opts] Driver dependencies.
 * @param {HTMLElement[]} [opts.popPool=[]] Pre-allocated DOM nodes inside `#score-pop-layer`.
 * @param {HTMLElement|null} [opts.elScoreVal=null] Target `#score-val` absorption element.
 * @param {HTMLElement|null} [opts.elScoreBox=null] Target `.score-box` pulse container.
 * @param {Window} [opts.win=globalThis.window] Window host used for viewport metrics and reduced-motion query.
 * @returns {{ enqueue: (delta: number, wx?: number, wy?: number, wz?: number, hasWorld?: boolean) => void, step: (dt: number, camera: THREE.Camera|null|undefined) => void, reset: () => void, getActiveCount: () => number }}
 */
export function createScorePopFlight({
  popPool = [],
  elScoreVal = null,
  elScoreBox = null,
  win = globalThis.window,
} = {}) {
  const rmQuery = win?.matchMedia?.('(prefers-reduced-motion: reduce)') || null;
  const bodyEl = (win?.document || globalThis.document)?.body || null;
  const isReducedMotion = () => Boolean(rmQuery?.matches || bodyEl?.classList?.contains?.('reduce-motion'));
  const slots = popPool.map((node) => ({
    node,
    active: false,
    t: 0,
    sx: 0,
    sy: 0,
    p0x: 0,
    p0y: 0,
    cx: 0,
    cy: 0,
    tx: 0,
    ty: 0,
    tier: 0,
    homingApplied: false,
    lastTf: '',
    lastOp: '',
  }));
  const queue = Array.from({ length: MAX_QUEUE }, () => ({ delta: 0, wx: 0, wy: 0, wz: 0, hasWorld: false }));
  let qHead = 0,
    qTail = 0,
    qSize = 0,
    cursor = 0,
    activeCount = 0;
  let absorbAlt = false,
    cachedW = -1,
    cachedH = -1,
    targetX = DEFAULT_TARGET_X_PX,
    targetY = DEFAULT_TARGET_Y_PX;
  const _pt = { x: 0, y: 0 };
  const _ctrl = { cx: 0, cy: 0 };
  const _eval = { x: 0, y: 0, scale: 1, opacity: 0, homing: false, done: false };

  function refreshTarget(w, h) {
    if (w === cachedW && h === cachedH) return;
    cachedW = w;
    cachedH = h;
    const r = elScoreVal?.getBoundingClientRect?.();
    targetX = r && r.width > 0 && r.height > 0 ? r.left + r.width * 0.5 : Math.max(80, w - 110);
    targetY = r && r.width > 0 && r.height > 0 ? r.top + r.height * 0.5 : 86;
  }

  function nudgeOverlap(x, y, w, h) {
    let ox = x,
      oy = y,
      hits = 0;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s.active || s.t > 0.24 || Math.hypot(s.sx - ox, s.sy - oy) >= OVERLAP_RADIUS_PX) continue;
      hits++;
      ox = clamp(ox + (hits % 2 === 1 ? 32 : -32), EDGE_PAD_X, Math.max(EDGE_PAD_X, w - EDGE_PAD_X));
      oy = clamp(oy - 20, EDGE_PAD_TOP, Math.max(EDGE_PAD_TOP, h - EDGE_PAD_BOT));
    }
    _pt.x = ox;
    _pt.y = oy;
  }

  function triggerAbsorbPulse(tier) {
    if (!elScoreVal) return;
    absorbAlt = !absorbAlt;
    elScoreVal.classList?.toggle('is-absorb-a', absorbAlt);
    elScoreVal.classList?.toggle('is-absorb-b', !absorbAlt);
    if (elScoreBox?.classList) {
      elScoreBox.classList.toggle('is-absorb-a', absorbAlt);
      elScoreBox.classList.toggle('is-absorb-b', !absorbAlt);
      elScoreBox.classList.toggle('is-absorb-big', tier === 1);
      elScoreBox.classList.toggle('is-absorb-boss', tier === 2);
    }
  }

  function hideSlot(s) {
    if (s.active) {
      s.active = false;
      activeCount = Math.max(0, activeCount - 1);
    }
    s.homingApplied = false;
    rmCls(s.node, 'is-active', 'is-homing', 'is-pop');
    if (s.lastOp !== '0') {
      s.lastOp = '0';
      if (s.node.style) s.node.style.opacity = '0';
    }
  }

  function applySlotVisual(s, ev) {
    if (ev.homing !== s.homingApplied) {
      s.homingApplied = ev.homing;
      s.node.classList?.toggle('is-homing', ev.homing);
    }
    const tf = `translate3d(${Math.round(ev.x * 2) * 0.5}px, ${Math.round(ev.y * 2) * 0.5}px, 0) translate(-50%, -50%) scale(${ev.scale.toFixed(2)})`;
    if (s.lastTf !== tf) {
      s.lastTf = tf;
      if (s.node.style) s.node.style.transform = tf;
    }
    const op = ev.opacity <= 0.01 ? '0' : ev.opacity >= 0.99 ? '1' : ev.opacity.toFixed(2);
    if (s.lastOp !== op) {
      s.lastOp = op;
      if (s.node.style) s.node.style.opacity = op;
    }
  }

  function spawnSlot(item, camera, w, h) {
    if (slots.length === 0) return;
    const idx = cursor++ % slots.length;
    const s = slots[idx];
    if (!s.active) activeCount++;
    s.active = true;
    s.t = 0;
    s.homingApplied = false;
    s.tier = item.delta >= 2000 ? 2 : item.delta >= 500 ? 1 : 0;
    if (item.hasWorld && camera) {
      projectScoreOrigin(item.wx, item.wy, item.wz, camera, w, h, _pt);
      nudgeOverlap(_pt.x, _pt.y, w, h);
    } else {
      _pt.x = clamp(targetX - (idx % 3) * 58, EDGE_PAD_X, Math.max(EDGE_PAD_X, w - EDGE_PAD_X));
      _pt.y = clamp(targetY + 88, EDGE_PAD_TOP, Math.max(EDGE_PAD_TOP, h - EDGE_PAD_BOT));
    }
    s.sx = s.p0x = _pt.x;
    s.sy = _pt.y;
    s.p0y = s.sy - HOVER_LIFT_PX;
    s.tx = targetX;
    s.ty = targetY;
    computeBezierControl(s.p0x, s.p0y, s.tx, s.ty, idx % 2 === 0 ? 1 : -1, _ctrl);
    s.cx = _ctrl.cx;
    s.cy = _ctrl.cy;
    writeTextInPlace(s.node, `+${item.delta}`);
    const cl = s.node.classList;
    if (cl) {
      cl.toggle('is-big', s.tier === 1);
      cl.toggle('is-boss', s.tier === 2);
      cl.add('is-active');
      cl.add('is-pop');
      cl.remove('is-homing');
    }
    evaluateScoreFlight(s, 0.016, isReducedMotion(), _eval);
    applySlotVisual(s, _eval);
  }

  function enqueue(delta, wx = 0, wy = 0, wz = 0, hasWorld = true) {
    if (!delta || delta <= 0) return;
    const item = queue[qHead];
    item.delta = Math.round(delta);
    item.wx = wx;
    item.wy = wy;
    item.wz = wz;
    item.hasWorld = Boolean(hasWorld);
    qHead = (qHead + 1) % MAX_QUEUE;
    if (qSize === MAX_QUEUE) qTail = (qTail + 1) % MAX_QUEUE;
    else qSize++;
  }

  function step(dt, camera) {
    if (qSize === 0 && activeCount === 0) return;
    const w = win?.innerWidth || 1280;
    const h = win?.innerHeight || 720;
    refreshTarget(w, h);
    while (qSize > 0) {
      const item = queue[qTail];
      qTail = (qTail + 1) % MAX_QUEUE;
      qSize--;
      spawnSlot(item, camera, w, h);
    }
    if (dt <= 0) return;
    const rm = isReducedMotion();
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s.active) continue;
      s.t += dt;
      evaluateScoreFlight(s, s.t, rm, _eval);
      if (_eval.done) {
        const tier = s.tier;
        hideSlot(s);
        triggerAbsorbPulse(tier);
      } else applySlotVisual(s, _eval);
    }
  }

  function reset() {
    qHead = qTail = qSize = cursor = 0;
    for (let i = 0; i < slots.length; i++) {
      rmCls(slots[i].node, 'is-big', 'is-boss');
      hideSlot(slots[i]);
    }
    rmCls(elScoreVal, 'is-absorb-a', 'is-absorb-b');
    rmCls(elScoreBox, 'is-absorb-a', 'is-absorb-b', 'is-absorb-big', 'is-absorb-boss');
  }

  return { enqueue, step, reset, getActiveCount: () => activeCount };
}
