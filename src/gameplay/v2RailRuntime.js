// @ts-check
/**
 * Runtime director for `schemaVersion: 2` levels: Bishop 3D rail progression, hybrid
 * `s` + `segTimer` + `sWindow` triggers, branch telegraphing (`>= 315 m`), deterministic
 * `u = 0` fork resolution, C1 reconvergence, and local `(s, u, v)` entity projection.
 * Strictly bypassed (`state.v2Rail === null`) for all `schemaVersion: 1` sectors (`0 ULP`).
 * @module gameplay/v2RailRuntime
 */
import { clamp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_EVENT } from '../core/gameFsm.js';
import { ANCHORED_BOSS_APPROACH_DIST } from '../core/bossApproach.js';
import {
  createCorridorFrameOut,
  evaluateCorridorSpline,
  projectRailLocalToCameraFrame,
  resolveBranchGate,
} from '../core/corridorSpline.js';
import { registerV2RailRuntime, getV2CurveLookup } from '../core/v2RailBridge.js';

export const RING_SPAWN_AHEAD_S = 155;
const DEFAULT_ENEMY_SPAWN_DS = 142;
const MAX_SEG_EVENTS = 64;
const RECONVERGE_PRE_M = 110;
const RECONVERGE_POST_M = 90;
const _ringSpawnPose = { yaw: 0 };

/**
 * Copies all scalar properties from `src` corridor frame into `dst` (zero-GC).
 * @param {import('../core/corridorSpline.js').CorridorFrame} dst
 * @param {import('../core/corridorSpline.js').CorridorFrame} src
 */
export function copyCorridorFrame(dst, src) {
  dst.s = src.s;
  dst.px = src.px;
  dst.py = src.py;
  dst.pz = src.pz;
  dst.tx = src.tx;
  dst.ty = src.ty;
  dst.tz = src.tz;
  dst.rx = src.rx;
  dst.ry = src.ry;
  dst.rz = src.rz;
  dst.ux = src.ux;
  dst.uy = src.uy;
  dst.uz = src.uz;
  dst.rollRad = src.rollRad;
  dst.halfWidth = src.halfWidth;
  dst.minY = src.minY;
  dst.maxY = src.maxY;
  dst.speedMul = src.speedMul;
  dst.floorY = src.floorY;
  dst._hintIdx = src._hintIdx;
}

/**
 * Creates a fresh deterministic v2 rail runtime bound to a compiled `schemaVersion: 2` level.
 * Returns `null` for `schemaVersion: 1` levels so the v1 simulation path remains 100% untouched.
 * @param {Record<string, any> | null | undefined} lvlDef
 * @returns {Record<string, any> | null}
 */
export function createV2RailRuntime(lvlDef) {
  if (!lvlDef || lvlDef.schemaVersion !== 2 || !lvlDef.compiledCorridorSpline) return null;
  const spline = lvlDef.compiledCorridorSpline;
  const frame = createCorridorFrameOut();
  const prevFrame = createCorridorFrameOut();
  evaluateCorridorSpline(spline, 0, frame, null);
  copyCorridorFrame(prevFrame, frame);
  const segs = lvlDef.segments || [];
  const rawAnchor = lvlDef.bossArena?.anchorS;
  const anchorS =
    Number.isFinite(rawAnchor) && rawAnchor > 0 ? Math.min(rawAnchor, spline.totalLength) : spline.totalLength;
  return {
    levelId: lvlDef.id,
    levelKey: lvlDef.key || '',
    levelHash: lvlDef.levelHash || '',
    spline,
    compiledBranches: lvlDef.compiledBranches,
    segments: segs,
    anchorS,
    backdropCullS: lvlDef.bossArena?.backdropCullS ?? Math.abs(lvlDef.bossArena?.backdropCullZ ?? 180),
    frame,
    prevFrame,
    scratchFrame: createCorridorFrameOut(),
    lookFrame: createCorridorFrameOut(),
    segIndex: 0,
    activeSegmentId: segs[0]?.id || '',
    segTimer: 0,
    waveFired: new Uint8Array(MAX_SEG_EVENTS),
    ringFired: new Uint8Array(MAX_SEG_EVENTS),
    activeBranchId: null,
    activeBranchSegId: null,
    activeBranchDelta: null,
    branchChoices: [],
    telegraphActive: false,
    telegraphSegmentId: null,
    telegraphDistS: Infinity,
    telegraphLeadS: 0,
    telegraphAimedBranchId: null,
    telegraphGates: null,
    telegraphedSegments: new Set(),
    reconvergedSegments: new Set(),
    reconvergeBlend: 0,
    lastReconvergedS: -Infinity,
    shipS: 0,
    shipU: 0,
    shipV: 6.5,
    appliedFloorY: frame.floorY,
    _evalS: 0,
    _evalBranch: null,
    bossApproachTriggered: false,
    projVec: { x: 0, y: 0, z: 0 },
  };
}

/** Returns the end arc-length (`reconvergeS` or `endS`) of a v2 segment. */
export function getSegmentEndS(seg) {
  return seg.kind === 'branch_split' ? seg.reconvergeS : seg.endS;
}

/** Updates branch telegraph state for arc-length `s`, optionally emitting HUD comms. */
export function updateTelegraphState(rail, s, outbox, silent = false) {
  rail.telegraphActive = false;
  rail.telegraphDistS = Infinity;
  rail.telegraphLeadS = 0;
  rail.telegraphSegmentId = rail.telegraphAimedBranchId = rail.telegraphGates = null;
  for (let i = rail.segIndex; i < rail.segments.length; i++) {
    const seg = rail.segments[i];
    if (seg.kind !== 'branch_split') continue;
    const dist = seg.startS - s;
    if (dist <= 0 || dist > seg.telegraphLeadS) continue;
    rail.telegraphActive = true;
    rail.telegraphSegmentId = seg.id;
    rail.telegraphDistS = dist;
    rail.telegraphLeadS = seg.telegraphLeadS;
    rail.telegraphAimedBranchId = resolveBranchGate(seg, rail.shipU, rail.shipV);
    rail.telegraphGates = seg.gates;
    if (!silent && outbox && !rail.telegraphedSegments.has(seg.id)) {
      rail.telegraphedSegments.add(seg.id);
      const labels = seg.gates.map((g) => g.label || g.branchId.toUpperCase()).join('  /  ');
      outbox.emit(SIM_EVENT.COMMS_PUSH, 420, 4.0, 0, 0, 'NAV // FORK', `SPLIT AHEAD: ${labels}`, '#57e6ff');
    }
    break;
  }
}

const smooth01 = (t) => t * t * (3 - 2 * t);
function updateReconvergeBlend(rail, s) {
  let b = 0;
  const pre = rail.activeBranchDelta ? rail.activeBranchDelta.reconvergeS - s : -1;
  if (pre >= 0 && pre <= RECONVERGE_PRE_M) b = smooth01(1 - pre / RECONVERGE_PRE_M);
  const post = s - rail.lastReconvergedS;
  if (post >= 0 && post <= RECONVERGE_POST_M) b = Math.max(b, smooth01(1 - post / RECONVERGE_POST_M));
  rail.reconvergeBlend = b;
}

function enterBranchSplit(rail, seg, s, state, outbox) {
  const chosenId = resolveBranchGate(seg, rail.shipU, rail.shipV);
  const delta = rail.compiledBranches.get(seg.id)?.get(chosenId) || null;
  rail.activeBranchId = chosenId;
  rail.activeBranchSegId = seg.id;
  rail.activeBranchDelta = delta;
  const reward = delta ? delta.rewardBonus : 0;
  if (reward > 0) {
    state.score += reward;
    outbox.emit(SIM_EVENT.SCORE_POP, reward, rail.shipU, rail.frame.floorY + rail.shipV, 0);
  }
  rail.branchChoices.push({
    segmentId: seg.id,
    branchId: chosenId,
    splitS: s,
    uAtSplit: rail.shipU,
    vAtSplit: rail.shipV,
    rewardBonus: reward,
  });
  let gate = null;
  for (let i = 0; i < seg.gates.length; i++) {
    if (seg.gates[i].branchId === chosenId) {
      gate = seg.gates[i];
      break;
    }
  }
  const label = gate?.label || chosenId.toUpperCase();
  outbox.emit(SIM_EVENT.COMMS_PUSH, 480, 3.2, 0, 0, 'NAV // ROUTE', `LOCKED: ${label}`, '#44f59a');
}

function advanceSegmentsAndBranches(rail, s, state, outbox) {
  if (rail.activeBranchDelta && s >= rail.activeBranchDelta.reconvergeS) {
    rail.lastReconvergedS = rail.activeBranchDelta.reconvergeS;
    rail.reconvergedSegments.add(rail.activeBranchSegId);
    rail.activeBranchId = null;
    rail.activeBranchSegId = null;
    rail.activeBranchDelta = null;
  }
  const segs = rail.segments;
  if (!segs.length) return null;
  while (rail.segIndex < segs.length - 1 && s >= getSegmentEndS(segs[rail.segIndex])) {
    rail.segIndex++;
    rail.segTimer = 0;
    rail.waveFired.fill(0);
    rail.ringFired.fill(0);
    rail.activeSegmentId = segs[rail.segIndex].id;
  }
  const cur = segs[rail.segIndex];
  if (cur.kind === 'branch_split' && s >= cur.startS && s < cur.reconvergeS && rail.activeBranchSegId !== cur.id) {
    enterBranchSplit(rail, cur, s, state, outbox);
  }
  return cur;
}

function spawnV2Wave(rail, wave, s, spawnEnemy, outbox) {
  const f = rail.frame;
  for (let i = 0; i < wave.enemies.length; i++) {
    const en = wave.enemies[i];
    const u = clamp(en.u ?? en.x, -f.halfWidth + 1.5, f.halfWidth - 1.5);
    const v = clamp(en.v ?? en.y, f.minY, f.maxY);
    const zLocal = Number.isFinite(en.ds) ? -Math.abs(en.ds) : (en.z ?? -DEFAULT_ENEMY_SPAWN_DS);
    const entityS = s - zLocal;
    const p = projectRailLocalToCameraFrame(
      rail.spline,
      f,
      entityS,
      u,
      v,
      rail.activeBranchDelta,
      rail.projVec,
      rail.scratchFrame
    );
    const curve =
      en.pattern === 'bezier' && en.bezierCurveId
        ? (getV2CurveLookup()?.(rail.levelId, en.bezierCurveId) ?? null)
        : null;
    spawnEnemy(en.kind, p.x, p.y, p.z, en.patternOffset ?? 0, en.pattern ?? 'weave', curve, {
      localU: u,
      localV: v,
      localZ: zLocal,
      v2Rail: rail,
    });
  }
  if (wave.comms) {
    const c = wave.comms;
    outbox.emit(SIM_EVENT.COMMS_PUSH, c.freq ?? 360, 4.0, 0, 0, c.speaker, c.msg, c.color || '#57e6ff');
  }
}

function stepSegmentWaves(rail, waves, s, spawnEnemy, outbox) {
  for (let wi = 0; wi < waves.length && wi < MAX_SEG_EVENTS; wi++) {
    if (rail.waveFired[wi]) continue;
    const w = waves[wi];
    if (w.sWindow && (s < w.sWindow[0] || s > w.sWindow[1])) continue;
    const ready = Number.isFinite(w.atS) ? s >= w.atS : rail.segTimer >= (w.offsetSec ?? 0);
    if (!ready) continue;
    rail.waveFired[wi] = 1;
    spawnV2Wave(rail, w, s, spawnEnemy, outbox);
  }
}

function stepSegmentRings(rail, rings, s, spawnRing) {
  for (let ri = 0; ri < rings.length && ri < MAX_SEG_EVENTS; ri++) {
    if (rail.ringFired[ri]) continue;
    const r = rings[ri];
    const hasAtS = Number.isFinite(r.atS);
    const ready = hasAtS ? s >= r.atS - RING_SPAWN_AHEAD_S : rail.segTimer >= (r.offsetSec ?? 0);
    if (!ready) continue;
    rail.ringFired[ri] = 1;
    const u = r.u ?? r.x;
    const v = r.v ?? r.y;
    const entityS = hasAtS ? r.atS : s + Math.abs(r.z ?? RING_SPAWN_AHEAD_S);
    const p = projectRailLocalToCameraFrame(
      rail.spline,
      rail.frame,
      entityS,
      u,
      v,
      rail.activeBranchDelta,
      rail.projVec,
      rail.scratchFrame,
      false,
      _ringSpawnPose
    );
    spawnRing(p.x, p.y, p.z, Boolean(r.isUpgrade), {
      railS: entityS,
      railU: u,
      railV: v,
      yaw: _ringSpawnPose.yaw,
      v2Rail: rail,
    });
  }
}

function stepSegmentEvents(rail, seg, s, spawnEnemy, spawnRing, outbox) {
  const src =
    seg.kind === 'branch_split'
      ? rail.activeBranchId && Object.hasOwn(seg.branches, rail.activeBranchId)
        ? seg.branches[rail.activeBranchId]
        : null
      : seg;
  if (!src) return;
  if (src.waves?.length) stepSegmentWaves(rail, src.waves, s, spawnEnemy, outbox);
  if (src.rings?.length) stepSegmentRings(rail, src.rings, s, spawnRing);
}

function applyRailFloorDelta(state, kin, rail, s, clampBounds = false) {
  const prevFloor = rail.appliedFloorY ?? rail.frame.floorY;
  const nextFloor = rail.frame.floorY;
  const dFloor = nextFloor - prevFloor;
  rail.appliedFloorY = nextFloor;
  if (dFloor !== 0) {
    kin.shipPos.y += dFloor;
    kin.shipPrevPos.y += dFloor;
  }
  if (clampBounds) {
    kin.shipPos.x = clamp(kin.shipPos.x, -rail.frame.halfWidth, rail.frame.halfWidth);
    kin.shipPos.y = clamp(kin.shipPos.y, nextFloor + rail.frame.minY, nextFloor + rail.frame.maxY);
  }
  rail.shipS = kin.shipLocal.s = s;
  rail.shipU = kin.shipLocal.u = kin.shipPos.x;
  rail.shipV = kin.shipLocal.v = kin.shipPos.y - nextFloor;
}

/**
 * Advances `v2Rail.frame` and ship/floor sync cleanly with `state.worldScrollZ` without firing
 * Phase 1 segment waves/rings (used during `BOSS_APPROACH` and `BOSS_REVEAL` so v2 scenery
 * keeps scrolling smoothly until boss arena lock-in).
 * @param {Record<string, any>} state
 * @param {Record<string, any>} kin
 */
export function syncV2RailFrameForScroll(state, kin) {
  const rail = state.v2Rail;
  if (!rail) return;
  const s = clamp(state.worldScrollZ, 0, rail.spline.totalLength);
  const branch = rail.activeBranchDelta || null;
  if (rail._evalS !== s || rail._evalBranch !== branch) {
    evaluateCorridorSpline(rail.spline, s, rail.frame, branch);
    rail._evalS = s;
    rail._evalBranch = branch;
  }
  applyRailFloorDelta(state, kin, rail, s, false);
}

/**
 * Advances the `schemaVersion: 2` rail director for one fixed tick (`dt`):
 * evaluates the Bishop frame at `s`, applies continuous `floorY(s)` elevation delta,
 * updates branch telegraphing & deterministic splits, dispatches hybrid `s` + `segTimer` + `sWindow`
 * waves/rings, and triggers Phase 1 completion at `bossArena.anchorS`.
 * @param {Record<string, any>} state
 * @param {Record<string, any>} kin
 * @param {number} dt
 * @param {{ spawnEnemy: Function, spawnRing: Function, outbox: any, fsm: any }} hooks
 */
export function stepV2RailDirector(state, kin, dt, { spawnEnemy, spawnRing, outbox, fsm }) {
  const rail = state.v2Rail;
  if (!rail) return;
  const s = state.worldScrollZ;
  rail.shipS = kin.shipLocal.s = s;
  rail.shipU = kin.shipLocal.u = kin.shipPos.x;
  rail.shipV = kin.shipLocal.v = kin.shipPos.y - (rail.appliedFloorY ?? rail.frame.floorY);

  const curSeg = advanceSegmentsAndBranches(rail, s, state, outbox);
  const branch = rail.activeBranchDelta || null;
  const evalS = clamp(s, 0, rail.spline.totalLength);
  if (rail._evalS !== evalS || rail._evalBranch !== branch) {
    evaluateCorridorSpline(rail.spline, evalS, rail.frame, branch);
    rail._evalS = evalS;
    rail._evalBranch = branch;
  }
  applyRailFloorDelta(state, kin, rail, s, true);

  rail.segTimer += dt;
  updateTelegraphState(rail, s, outbox);
  updateReconvergeBlend(rail, s);
  if (curSeg) stepSegmentEvents(rail, curSeg, s, spawnEnemy, spawnRing, outbox);

  const triggerS = Math.max(0, rail.anchorS - ANCHORED_BOSS_APPROACH_DIST);
  if (!rail.bossApproachTriggered && s >= triggerS) {
    rail.bossApproachTriggered = true;
    fsm.dispatch(GAME_EVENT.PHASE1_COMPLETE);
  }
}

registerV2RailRuntime({
  copyCorridorFrame,
  createV2RailRuntime,
  syncV2RailFrameForScroll,
  stepV2RailDirector,
});
