// @ts-check
/**
 * Lazy ST4D (F4) 3D trajectory, corridor tunnel, Bishop roll & segment/fork gate visualizer
 * for `schemaVersion: 2` curved levels (`0 B` in static boot; bundled inside `st4dDebugOverlay`).
 *
 * Renders in live 3D world/camera space (and free 3D Photo/Orbit camera `P`):
 * - Color-coded 3D centerline trajectory tubes for every segment & EVERY fork branch simultaneously.
 * - Playable flight-box cross-section frames (`[-halfWidth, +halfWidth] x [minY, maxY]`) + longitudinal rails.
 * - Bishop banking `roll(s)` horizon bars inside each cross-section station.
 * - Landmark boundary portals: `TELEGRAPH` (yellow), `FORK SPLIT` (dual magenta/green + white `u=0`),
 *   `RECONVERGE C1` (gold), and `BOSS ANCHOR` (crimson).
 * - Live HUD telemetry & color legend in `#st4d-debug-pill`.
 *
 * @module graphics/v2RailDebugViz
 */
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import {
  createCorridorFrameOut,
  evaluateCorridorSpline,
  projectRailLocalToCameraFrame,
} from '../core/corridorSpline.js';

const HEX_SEG_CORRIDOR_A = 0x38bdf8;
const HEX_SEG_CORRIDOR_B = 0xf59e0b;
const HEX_BRANCH_PALETTE = [0xe879f9, 0x22c55e, 0x38bdf8, 0xfb923c];
const HEX_TRUNK_REF = 0x94a3b8;
const HEX_TELEGRAPH_GATE = 0xfacc15;
const HEX_RECONVERGE_GATE = 0xf59e0b;
const HEX_BOSS_GATE = 0xff4d6d;
const HEX_PLAYER_FRAME = 0x22f3a8;
const HEX_WHITE = 0xffffff;

const SAMPLE_STEP_M = 14;
const FRAME_STEP_M = 60;
const LOOKBACK_M = 70;
const LOOKAHEAD_M = 1150;

const _playerFrame = /* @__PURE__ */ createCorridorFrameOut();
const _evalFrame = /* @__PURE__ */ createCorridorFrameOut();
const _projScratch = /* @__PURE__ */ createCorridorFrameOut();
const _pA = /* @__PURE__ */ new THREE.Vector3();
const _pB = /* @__PURE__ */ new THREE.Vector3();
const _pC = /* @__PURE__ */ new THREE.Vector3();
const _pD = /* @__PURE__ */ new THREE.Vector3();
const _col = /* @__PURE__ */ new THREE.Color();
const _ptsPool = /* @__PURE__ */ Array.from(
  { length: 256 },
  () => /** @type {[number, number, number]} */ ([0, 0, 0])
);
/** @type {Array<[number, number, number]>} */
const _ptsView = [];

function ensurePtsSlot(idx) {
  while (_ptsPool.length <= idx) _ptsPool.push([0, 0, 0]);
  return _ptsPool[idx];
}

function pushSeg(verts, cols, a, b, hex) {
  if (verts.count + 2 > verts.max) {
    verts.truncated = true;
    return;
  }
  _col.setHex(hex);
  let o = verts.count * 3;
  verts.arr[o] = a.x;
  verts.arr[o + 1] = a.y;
  verts.arr[o + 2] = a.z;
  cols.arr[o] = _col.r;
  cols.arr[o + 1] = _col.g;
  cols.arr[o + 2] = _col.b;
  o += 3;
  verts.arr[o] = b.x;
  verts.arr[o + 1] = b.y;
  verts.arr[o + 2] = b.z;
  cols.arr[o] = _col.r;
  cols.arr[o + 1] = _col.g;
  cols.arr[o + 2] = _col.b;
  verts.count += 2;
}

function projPt(spline, s, u, v, branchDelta, out) {
  return projectRailLocalToCameraFrame(spline, _playerFrame, s, u, v, branchDelta, out, _projScratch, false, null);
}

function drawCorridorStation(spline, s, branchDelta, hex, verts, cols, withRollBar) {
  const f = evaluateCorridorSpline(spline, s, _evalFrame, branchDelta);
  const hw = f.halfWidth;
  const minY = f.minY;
  const maxY = f.maxY;
  projPt(spline, s, -hw, minY, branchDelta, _pA);
  projPt(spline, s, hw, minY, branchDelta, _pB);
  projPt(spline, s, hw, maxY, branchDelta, _pC);
  projPt(spline, s, -hw, maxY, branchDelta, _pD);
  pushSeg(verts, cols, _pA, _pB, hex);
  pushSeg(verts, cols, _pB, _pC, hex);
  pushSeg(verts, cols, _pC, _pD, hex);
  pushSeg(verts, cols, _pD, _pA, hex);
  if (!withRollBar) return;
  const midV = (minY + maxY) * 0.5;
  const span = Math.min(9.5, hw * 0.5);
  const c = Math.cos(f.rollRad);
  const sn = Math.sin(f.rollRad);
  projPt(spline, s, -span * c, midV + span * sn, branchDelta, _pA);
  projPt(spline, s, span * c, midV - span * sn, branchDelta, _pB);
  pushSeg(verts, cols, _pA, _pB, hex);
}

/** @type {WeakMap<object, string[]>} */
const _branchIdsCache = new WeakMap();

function getBranchIds(branches) {
  let ids = _branchIdsCache.get(branches);
  if (!ids) {
    ids = Object.keys(branches);
    _branchIdsCache.set(branches, ids);
  }
  return ids;
}

function pushPortalEdge(spline, s, u, v, branchDelta, hex, verts, cols) {
  projPt(spline, s, u, v, branchDelta, _pA);
  projPt(spline, s + 2.2, u, v, branchDelta, _pB);
  pushSeg(verts, cols, _pA, _pB, hex);
}

function drawDoublePortal(spline, s, branchDelta, hex, verts, cols) {
  drawCorridorStation(spline, s, branchDelta, hex, verts, cols, false);
  drawCorridorStation(spline, s + 2.2, branchDelta, hex, verts, cols, false);
  const f = evaluateCorridorSpline(spline, s, _evalFrame, branchDelta);
  const hw = f.halfWidth;
  pushPortalEdge(spline, s, -hw, f.minY, branchDelta, hex, verts, cols);
  pushPortalEdge(spline, s, hw, f.minY, branchDelta, hex, verts, cols);
  pushPortalEdge(spline, s, hw, f.maxY, branchDelta, hex, verts, cols);
  pushPortalEdge(spline, s, -hw, f.maxY, branchDelta, hex, verts, cols);
}

function drawForkSplitGate(spline, s, leftHex, rightHex, verts, cols) {
  const f = evaluateCorridorSpline(spline, s, _evalFrame, null);
  const hw = f.halfWidth;
  // Left gate box: u in [-hw, 0]
  projPt(spline, s, -hw, f.minY, null, _pA);
  projPt(spline, s, 0, f.minY, null, _pB);
  projPt(spline, s, 0, f.maxY, null, _pC);
  projPt(spline, s, -hw, f.maxY, null, _pD);
  pushSeg(verts, cols, _pA, _pB, leftHex);
  pushSeg(verts, cols, _pC, _pD, leftHex);
  pushSeg(verts, cols, _pD, _pA, leftHex);
  // Right gate box: u in [0, +hw]
  projPt(spline, s, 0, f.minY, null, _pA);
  projPt(spline, s, hw, f.minY, null, _pB);
  projPt(spline, s, hw, f.maxY, null, _pC);
  projPt(spline, s, 0, f.maxY, null, _pD);
  pushSeg(verts, cols, _pA, _pB, rightHex);
  pushSeg(verts, cols, _pB, _pC, rightHex);
  pushSeg(verts, cols, _pC, _pD, rightHex);
  // Deterministic u = 0 boundary pillar in bright white
  projPt(spline, s, 0, f.minY, null, _pA);
  projPt(spline, s, 0, f.maxY, null, _pB);
  pushSeg(verts, cols, _pA, _pB, HEX_WHITE);
}

function buildCurvePointsAndRails(spline, sStart, sEnd, branchDelta, centerV, hex, verts, cols) {
  _ptsView.length = 0;
  if (sEnd <= sStart + 0.5) return _ptsView;
  const steps = Math.max(2, Math.ceil((sEnd - sStart) / SAMPLE_STEP_M));
  let prevS = sStart;
  for (let i = 0; i <= steps; i++) {
    const s = sStart + ((sEnd - sStart) * i) / steps;
    projPt(spline, s, 0, centerV, branchDelta, _pA);
    const slot = ensurePtsSlot(i);
    slot[0] = _pA.x;
    slot[1] = _pA.y;
    slot[2] = _pA.z;
    _ptsView.push(slot);
    if (i > 0) {
      const f0 = evaluateCorridorSpline(spline, prevS, _evalFrame, branchDelta);
      const hw0 = f0.halfWidth;
      const min0 = f0.minY;
      const f1 = evaluateCorridorSpline(spline, s, _evalFrame, branchDelta);
      const hw1 = f1.halfWidth;
      const min1 = f1.minY;
      projPt(spline, prevS, -hw0, min0, branchDelta, _pA);
      projPt(spline, s, -hw1, min1, branchDelta, _pB);
      pushSeg(verts, cols, _pA, _pB, hex);
      projPt(spline, prevS, hw0, min0, branchDelta, _pA);
      projPt(spline, s, hw1, min1, branchDelta, _pB);
      pushSeg(verts, cols, _pA, _pB, hex);
    }
    prevS = s;
  }
  const firstFrame = Math.ceil(sStart / FRAME_STEP_M) * FRAME_STEP_M;
  for (let fs = firstFrame; fs <= sEnd - 4; fs += FRAME_STEP_M) {
    drawCorridorStation(spline, fs, branchDelta, hex, verts, cols, true);
  }
  return _ptsView;
}

function drawDashedTrunkSpine(spline, sStart, sEnd, verts, cols) {
  for (let s = sStart; s < sEnd; s += SAMPLE_STEP_M * 2) {
    const sNext = Math.min(sEnd, s + SAMPLE_STEP_M);
    projPt(spline, s, 0, 1.0, null, _pA);
    projPt(spline, sNext, 0, 1.0, null, _pB);
    pushSeg(verts, cols, _pA, _pB, HEX_TRUNK_REF);
  }
}

function drawPlayerLocalCrosshair(spline, rail, kin, curS, verts, cols) {
  const bd = rail.activeBranchDelta || null;
  drawCorridorStation(spline, curS, bd, HEX_PLAYER_FRAME, verts, cols, false);
  const f = _playerFrame;
  const u = clamp(kin?.shipPos?.x ?? rail.shipU ?? 0, -f.halfWidth, f.halfWidth);
  const v = clamp((kin?.shipPos?.y ?? f.floorY + 6.5) - f.floorY, f.minY, f.maxY);
  projPt(spline, curS, -f.halfWidth, v, bd, _pA);
  projPt(spline, curS, f.halfWidth, v, bd, _pB);
  pushSeg(verts, cols, _pA, _pB, HEX_PLAYER_FRAME);
  projPt(spline, curS, u, f.minY, bd, _pA);
  projPt(spline, curS, u, f.maxY, bd, _pB);
  pushSeg(verts, cols, _pA, _pB, HEX_PLAYER_FRAME);
}

function renderBranchSplitSegment(spline, rail, seg, winMin, winMax, emitTube, verts, cols) {
  const segStart = Math.max(winMin, seg.startS);
  const segEnd = Math.min(winMax, seg.reconvergeS);
  const bMap = rail.compiledBranches?.get(seg.id);
  const bIds = getBranchIds(seg.branches);
  const leftHex = HEX_BRANCH_PALETTE[0];
  const rightHex = HEX_BRANCH_PALETTE[1];

  const teleS = seg.startS - seg.telegraphLeadS;
  if (teleS >= winMin && teleS <= winMax) drawDoublePortal(spline, teleS, null, HEX_TELEGRAPH_GATE, verts, cols);
  if (seg.startS >= winMin && seg.startS <= winMax) {
    drawForkSplitGate(spline, seg.startS, leftHex, rightHex, verts, cols);
  }
  if (seg.reconvergeS >= winMin && seg.reconvergeS <= winMax) {
    drawDoublePortal(spline, seg.reconvergeS, null, HEX_RECONVERGE_GATE, verts, cols);
  }
  if (segEnd <= segStart + 0.5) return;

  drawDashedTrunkSpine(spline, segStart, segEnd, verts, cols);
  for (let bi = 0; bi < bIds.length; bi++) {
    const bId = bIds[bi];
    const bd = bMap?.get(bId) || null;
    const hex = HEX_BRANCH_PALETTE[bi % HEX_BRANCH_PALETTE.length];
    const isActive = !rail.activeBranchId || rail.activeBranchId === bId;
    const centerV = bi === 0 ? 7.4 : 4.4;
    const pts = buildCurvePointsAndRails(spline, segStart, segEnd, bd, centerV, hex, verts, cols);
    emitTube(pts, hex, isActive ? 0.76 : 0.56, isActive ? 0.94 : 0.78);
  }
}

function updateRailDebugPill(rail, curS, truncated) {
  if (typeof document === 'undefined') return;
  const badge = document.getElementById('st4d-debug-pill');
  if (!badge) return;
  const tot = Math.round(rail.spline.totalLength);
  const br = rail.activeBranchId
    ? `BRANCH: ${rail.activeBranchId}`
    : rail.telegraphActive
      ? `FORK IN ${Math.round(rail.telegraphDistS)}m`
      : 'TRUNK';
  const rollDeg = ((_playerFrame.rollRad * 180) / Math.PI).toFixed(1);
  const u = Number(rail.shipU || 0).toFixed(1);
  const v = Number(rail.shipV || 0).toFixed(1);
  const fl = _playerFrame.floorY.toFixed(1);
  const truncSuffix = truncated ? ' | TRUNC' : '';
  badge.textContent =
    `F4 RAIL V2 | s=${Math.round(curS)}/${tot}m | ${rail.activeSegmentId} (${br}) | ` +
    `u=${u} v=${v} floor=${fl}m roll=${rollDeg}° | [CYAN]=Seg1 [MAGENTA]=BranchA [GREEN]=BranchB [GOLD]=Seg3 | P=3D Orbit${truncSuffix}`;
}

/**
 * Renders the `schemaVersion: 2` 3D rail trajectories, branch tunnels, Bishop roll bars, and segment portals.
 * @param {{
 *   state: Record<string, any>,
 *   kin: Record<string, any> | null,
 *   renderScrollZ: number,
 *   verts: { arr: Float32Array, count: number, max: number, truncated?: boolean },
 *   cols: { arr: Float32Array },
 *   emitTube: (pts: Array<[number, number, number]>, hex: number, radius: number, alpha: number) => void,
 * }} ctx
 */
export function renderV2RailDebugOverlay({ state, kin, renderScrollZ, verts, cols, emitTube }) {
  const rail = state?.v2Rail;
  if (!rail?.spline) return;
  const spline = rail.spline;
  const curS = clamp(Number.isFinite(renderScrollZ) ? renderScrollZ : (rail.frame?.s ?? 0), 0, spline.totalLength);
  evaluateCorridorSpline(spline, curS, _playerFrame, rail.activeBranchDelta || null);

  const anchorS = Number.isFinite(rail.anchorS) ? clamp(rail.anchorS, 0, spline.totalLength) : spline.totalLength;
  const winMin = Math.max(0, curS - LOOKBACK_M);
  const winMax = Math.min(anchorS, curS + LOOKAHEAD_M);
  const segs = rail.segments || [];

  for (let si = 0; si < segs.length; si++) {
    const seg = segs[si];
    if (seg.kind === 'branch_split') {
      renderBranchSplitSegment(spline, rail, seg, winMin, winMax, emitTube, verts, cols);
      continue;
    }
    const s0 = Math.max(winMin, seg.startS);
    const s1 = Math.min(winMax, seg.endS);
    const hex = si === 0 ? HEX_SEG_CORRIDOR_A : HEX_SEG_CORRIDOR_B;
    const pts = buildCurvePointsAndRails(spline, s0, s1, null, 7.2, hex, verts, cols);
    emitTube(pts, hex, 0.68, 0.9);
  }

  if (anchorS >= winMin && anchorS <= curS + LOOKAHEAD_M) {
    drawDoublePortal(spline, anchorS, null, HEX_BOSS_GATE, verts, cols);
  }

  drawPlayerLocalCrosshair(spline, rail, kin, curS, verts, cols);
  updateRailDebugPill(rail, curS, Boolean(verts.truncated));
}
