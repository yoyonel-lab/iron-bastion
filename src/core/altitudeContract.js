// @ts-check
/**
 * Unified spatial & sub-tick interpolated altitude contract (`FloorProfile` / `AltitudeFrame`).
 *
 * Replaces ad-hoc global `state.plateauY` broadcasts across graphics subsystems with a single
 * zero-GC per-frame contract updated once per rendered frame in `src/app/loop.js`:
 * - Sub-tick interpolated camera/player floor (`renderFloorY = lerp(prevPlateauY, plateauY, effAlpha)`)
 *   eliminating 60 Hz staircase steps at 120/240 Hz.
 * - Spatial floor evaluation (`evalFloorYAtZ(zWorld)` & `evalSmoothFloorYAtZ(zWorld)`) aligned with
 *   physical waterfall escarpment geometry (`z >= transitionZWorld` = upper plateau, `z < transitionZWorld` = lower basin).
 * - Active frustum floor bounds `[minFloorY, maxFloorY]` and smooth reflection crossfade weight,
 *   eradicating all binary `7 m` snaps without modifying `schemaVersion: 1` simulation floats (`0 ULP`).
 *
 * @module core/altitudeContract
 */

import { clamp, lerp } from './math.js';
import { CORRIDOR_BOUNDS, CORRIDOR_MAX_Z, CORRIDOR_MIN_Z } from './worldSpecs.js';
import { createCorridorFrameOut, getV2SplineCore } from './v2RailBridge.js';

/** Default waterfall chute horizontal drop span (`m`) matching `buildChute(36, 14.2, 22)`. */
export const DEFAULT_WATERFALL_TRANSITION_SPAN_M = 22.0;

/** Inactive transition Z sentinel (`-10000 m`, IEEE-754 float32-safe so `edge0 = z - span < z = edge1` strictly holds in GLSL `smoothstep`). */
export const INACTIVE_TRANSITION_Z = -10000.0;

/** Frustum margin (`m`) around `[CORRIDOR_MIN_Z, CORRIDOR_MAX_Z]` where dual-tier elevation is considered active. */
const DUAL_TIER_FRUSTUM_MARGIN_M = 24.0;

/**
 * @typedef {Object} AltitudeFrame
 * @property {number} prevCameraFloorY Floor elevation at camera/player position at tick `N-1` (`m`).
 * @property {number} currCameraFloorY Floor elevation at camera/player position at tick `N` (`m`).
 * @property {number} renderFloorY Sub-tick interpolated camera floor (`lerp(prev, curr, effAlpha)`) (`m`).
 * @property {number} waterFloorY Sub-tick interpolated physical water/basin surface elevation (`m`).
 * @property {number} headingYaw Sub-tick interpolated horizontal world heading yaw (`rad`, `0` on `v1`).
 * @property {number} upperFloorY Upstream/upper-tier floor elevation (`m`).
 * @property {number} lowerFloorY Downstream/lower-tier floor elevation (`m`).
 * @property {number} minFloorY Minimum active floor elevation visible in the corridor frustum (`m`).
 * @property {number} maxFloorY Maximum active floor elevation visible in the corridor frustum (`m`).
 * @property {boolean} isDualTierActive True when both upper and lower floor tiers coexist inside the frustum.
 * @property {number} transitionZWorld World-space Z coordinate of the active escarpment lip (`m`, `effAlpha`-interpolated).
 * @property {number} transitionSpanM Smooth horizontal transition width across the escarpment chute (`m`).
 * @property {any} [corridorRail] Active compiled v2 Bishop corridor spline (`null` on `v1`).
 * @property {number} [corridorS] Interpolated arc-length `s` along v2 corridor spline (`m`).
 * @property {any} [corridorBranch] Active compiled v2 branch delta (`null` outside branch).
 * @property {(zWorld: number) => number} evalFloorYAtZ Discrete spatial floor elevation at `zWorld` matching physical scenery slots (`m`).
 * @property {(zWorld: number) => number} evalSmoothFloorYAtZ Smooth C1 spatial floor elevation at `zWorld` across the waterfall chute (`m`).
 * @property {(zWorld: number) => number} [evalWaterYAtZ] Physical water surface elevation at `zWorld` (`waterFloorY` on v2, `evalFloorYAtZ` on v1).
 */

const _smoothstep01 = (x) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const _railEvalFrame = /* @__PURE__ */ createCorridorFrameOut();
const _railQueryFrame = /* @__PURE__ */ createCorridorFrameOut();

/**
 * Evaluates discrete spatial floor elevation (`m`) at `zWorld` from an `AltitudeFrame`.
 * Supports both `schemaVersion: 1` (dual-tier waterfall step) and `schemaVersion: 2` (continuous `floorY(s)`).
 *
 * @param {AltitudeFrame} frame Active altitude frame.
 * @param {number} zWorld World-space Z coordinate (`m`).
 * @returns {number} Discrete floor altitude (`m`).
 */
export function evalFloorYAtZ(frame, zWorld) {
  if (!frame || !Number.isFinite(zWorld)) return frame ? frame.renderFloorY : 0;
  if (frame.corridorRail) {
    const core = getV2SplineCore();
    if (!core) return frame.renderFloorY;
    return core.evaluateCorridorSpline(
      frame.corridorRail,
      frame.corridorS - zWorld,
      _railQueryFrame,
      frame.corridorBranch
    ).floorY;
  }
  if (frame.upperFloorY === frame.lowerFloorY) return frame.renderFloorY;
  return zWorld >= frame.transitionZWorld ? frame.upperFloorY : frame.lowerFloorY;
}

/**
 * Evaluates smooth C1 spatial floor elevation (`m`) across `[transitionZWorld - transitionSpanM, transitionZWorld]`
 * (v1 waterfall) or continuous Bishop spline `floorY(s)` (v2).
 *
 * @param {AltitudeFrame} frame Active altitude frame.
 * @param {number} zWorld World-space Z coordinate (`m`).
 * @returns {number} Smooth floor altitude (`m`).
 */
export function evalSmoothFloorYAtZ(frame, zWorld) {
  if (!frame || !Number.isFinite(zWorld)) return frame ? frame.renderFloorY : 0;
  if (frame.corridorRail) {
    const core = getV2SplineCore();
    if (!core) return frame.renderFloorY;
    return core.evaluateCorridorSpline(
      frame.corridorRail,
      frame.corridorS - zWorld,
      _railQueryFrame,
      frame.corridorBranch
    ).floorY;
  }
  if (frame.upperFloorY === frame.lowerFloorY) return frame.renderFloorY;
  const span = frame.transitionSpanM > 1e-4 ? frame.transitionSpanM : DEFAULT_WATERFALL_TRANSITION_SPAN_M;
  const t = _smoothstep01((zWorld - (frame.transitionZWorld - span)) / span);
  return lerp(frame.lowerFloorY, frame.upperFloorY, t);
}

/**
 * Evaluates physical water surface elevation (`m`) at `zWorld` from an `AltitudeFrame`.
 * Returns `frame.waterFloorY` on `schemaVersion: 2` curved rails (decoupled from elevated rail `floorY`),
 * and delegates to `evalFloorYAtZ(frame, zWorld)` on `schemaVersion: 1` (`0 ULP`).
 *
 * @param {AltitudeFrame} frame Active altitude frame.
 * @param {number} zWorld World-space Z coordinate (`m`).
 * @returns {number} Water surface altitude (`m`).
 */
export function evalWaterYAtZ(frame, zWorld) {
  if (!frame) return 0;
  if (frame.corridorRail) return frame.waterFloorY;
  return evalFloorYAtZ(frame, zWorld);
}

/**
 * Creates a reusable mutable `AltitudeFrame` instance (zero per-frame heap allocations).
 *
 * @returns {AltitudeFrame} Pre-allocated altitude frame.
 */
export function createAltitudeFrame() {
  /** @type {AltitudeFrame & { corridorRail?: any, corridorS?: number, corridorBranch?: any }} */
  const frame = {
    prevCameraFloorY: 0,
    currCameraFloorY: 0,
    renderFloorY: 0,
    waterFloorY: 0,
    headingYaw: 0,
    upperFloorY: 0,
    lowerFloorY: 0,
    minFloorY: 0,
    maxFloorY: 0,
    isDualTierActive: false,
    transitionZWorld: INACTIVE_TRANSITION_Z,
    transitionSpanM: DEFAULT_WATERFALL_TRANSITION_SPAN_M,
    corridorRail: null,
    corridorS: 0,
    corridorBranch: null,
    evalFloorYAtZ(zWorld) {
      return evalFloorYAtZ(frame, zWorld);
    },
    evalSmoothFloorYAtZ(zWorld) {
      return evalSmoothFloorYAtZ(frame, zWorld);
    },
    evalWaterYAtZ(zWorld) {
      return evalWaterYAtZ(frame, zWorld);
    },
  };
  return frame;
}

function computeHeadingYawFromFrame(f) {
  if (!f) return 0;
  const hLen = Math.hypot(f.tx, f.tz);
  return hLen > 1e-8 ? Math.atan2(f.tx / hLen, -f.tz / hLen) : 0;
}

function syncV2RailAltitudeFrame(frame, state, rail, a, core) {
  const currS = Number.isFinite(state.worldScrollZ) ? state.worldScrollZ : 0;
  const prevS = Number.isFinite(state.prevWorldScrollZ) ? state.prevWorldScrollZ : currS;
  const renderS = lerp(prevS, currS, a);
  const branch = rail.activeBranchDelta || null;
  const fEval = core.evaluateCorridorSpline(rail.spline, renderS, _railEvalFrame, branch);
  const renderFloorY = fEval.floorY;
  const currBasin = Number.isFinite(state?.plateauY) ? state.plateauY : 0;
  const prevBasin = Number.isFinite(state?.prevPlateauY) ? state.prevPlateauY : currBasin;
  const yaw = computeHeadingYawFromFrame(fEval);
  frame.prevCameraFloorY = rail.prevFrame?.floorY ?? renderFloorY;
  frame.currCameraFloorY = rail.frame?.floorY ?? renderFloorY;
  frame.renderFloorY = renderFloorY;
  frame.waterFloorY = lerp(prevBasin, currBasin, a);
  frame.headingYaw = yaw;
  rail.lastHeadingYaw = yaw;
  frame.corridorRail = rail.spline;
  frame.corridorS = renderS;
  frame.corridorBranch = branch;
  let minY = renderFloorY;
  let maxY = renderFloorY;
  for (let k = 1; k <= 3; k++) {
    const y = core.evaluateCorridorSpline(rail.spline, renderS + k * 85, _railQueryFrame, branch).floorY;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  frame.upperFloorY = frame.waterFloorY;
  frame.lowerFloorY = frame.waterFloorY;
  frame.minFloorY = minY;
  frame.maxFloorY = maxY;
  frame.isDualTierActive = false;
  frame.transitionZWorld = INACTIVE_TRANSITION_Z;
  frame.transitionSpanM = DEFAULT_WATERFALL_TRANSITION_SPAN_M;
  return frame;
}

const _fallbackFrame = /* @__PURE__ */ createAltitudeFrame();

function syncV1WaterfallBounds(frame, wf, a) {
  const currWfZ = Number.isFinite(wf.currPos?.z) ? wf.currPos.z : wf.prevPos?.z;
  const dropH = Number.isFinite(wf.mesh?.userData?.plateauHeight)
    ? wf.mesh.userData.plateauHeight
    : CORRIDOR_BOUNDS.plateauY;
  const wfPrevZ = Number.isFinite(wf.prevPos?.z) ? wf.prevPos.z : currWfZ;
  const wfZ = lerp(wfPrevZ, currWfZ, a);
  frame.upperFloorY = dropH;
  frame.lowerFloorY = 0;
  frame.transitionZWorld = wfZ;
  const belowMin = wfZ < CORRIDOR_MIN_Z - DUAL_TIER_FRUSTUM_MARGIN_M;
  const aboveMax = wfZ > CORRIDOR_MAX_Z + DUAL_TIER_FRUSTUM_MARGIN_M;
  frame.minFloorY = belowMin ? dropH : 0;
  frame.maxFloorY = aboveMax ? 0 : dropH;
  frame.isDualTierActive = !belowMin && !aboveMax;
  return frame;
}

/**
 * Synchronizes `frame` in place from simulation `state`, active sector `sceneryList`, and render `alpha` (`0-GC`).
 *
 * @param {AltitudeFrame} frame Target mutable frame object.
 * @param {Record<string, any> | null | undefined} state Simulation state (`plateauY`, `prevPlateauY`, `fsm`).
 * @param {any} [activeScenery=null] Active sector scenery list (optionally exposing `waterfallRig`).
 * @param {number} [alpha=1] Sub-tick interpolation factor `[0..1]`.
 * @returns {AltitudeFrame} The mutated `frame`.
 */
export function syncAltitudeFrame(frame, state, activeScenery = null, alpha = 1) {
  const a = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1;
  const phase = state?.fsm?.activePhase ?? 1;
  const core = phase === 1 && state?.v2Rail?.spline ? getV2SplineCore() : null;
  if (core) {
    return syncV2RailAltitudeFrame(frame, state, state.v2Rail, a, core);
  }
  /** @type {any} */ (frame).corridorRail = null;
  /** @type {any} */ (frame).corridorBranch = null;
  const curr = Number.isFinite(state?.plateauY) ? state.plateauY : 0;
  const prev = Number.isFinite(state?.prevPlateauY) ? state.prevPlateauY : curr;
  const renderFloorY = lerp(prev, curr, a);

  frame.prevCameraFloorY = prev;
  frame.currCameraFloorY = curr;
  frame.renderFloorY = renderFloorY;
  frame.waterFloorY = renderFloorY;
  frame.headingYaw =
    state?.v2Rail && phase !== 1
      ? Number.isFinite(state.v2Rail.lastHeadingYaw)
        ? state.v2Rail.lastHeadingYaw
        : computeHeadingYawFromFrame(state.v2Rail.frame)
      : 0;
  frame.transitionSpanM = DEFAULT_WATERFALL_TRANSITION_SPAN_M;

  const wf = phase === 1 ? activeScenery?.waterfallRig || null : null;
  const currWfZ = Number.isFinite(wf?.currPos?.z)
    ? wf.currPos.z
    : Number.isFinite(wf?.prevPos?.z)
      ? wf.prevPos.z
      : NaN;
  if (!wf || !Number.isFinite(currWfZ)) {
    frame.upperFloorY = renderFloorY;
    frame.lowerFloorY = renderFloorY;
    frame.minFloorY = renderFloorY;
    frame.maxFloorY = renderFloorY;
    frame.isDualTierActive = false;
    frame.transitionZWorld = INACTIVE_TRANSITION_Z;
    return frame;
  }
  return syncV1WaterfallBounds(frame, wf, a);
}

/**
 * Resolves an `AltitudeFrame` from explicit `altitudeFrame`, `state.altitudeFrame`, or numeric fallback (`0-GC`).
 *
 * @param {Record<string, any> | number | null | undefined} stateOrFrame `AltitudeFrame`, `state` object, or raw scalar floor height (`m`).
 * @param {number} [alpha=1] Optional interpolation factor used when falling back to raw `state`.
 * @returns {AltitudeFrame} Resolved altitude frame (either live `state.altitudeFrame` or shared scratch fallback).
 */
export function resolveAltitudeFrame(stateOrFrame, alpha = 1) {
  if (stateOrFrame && typeof stateOrFrame === 'object') {
    if (typeof stateOrFrame.evalFloorYAtZ === 'function') return /** @type {AltitudeFrame} */ (stateOrFrame);
    if (stateOrFrame.altitudeFrame && typeof stateOrFrame.altitudeFrame.evalFloorYAtZ === 'function') {
      return stateOrFrame.altitudeFrame;
    }
    return syncAltitudeFrame(_fallbackFrame, stateOrFrame, null, alpha);
  }
  const y = Number.isFinite(Number(stateOrFrame)) ? Number(stateOrFrame) : 0;
  _fallbackFrame.prevCameraFloorY = y;
  _fallbackFrame.currCameraFloorY = y;
  _fallbackFrame.renderFloorY = y;
  _fallbackFrame.waterFloorY = y;
  _fallbackFrame.headingYaw = 0;
  _fallbackFrame.upperFloorY = y;
  _fallbackFrame.lowerFloorY = y;
  _fallbackFrame.minFloorY = y;
  _fallbackFrame.maxFloorY = y;
  _fallbackFrame.isDualTierActive = false;
  _fallbackFrame.transitionZWorld = INACTIVE_TRANSITION_Z;
  _fallbackFrame.transitionSpanM = DEFAULT_WATERFALL_TRANSITION_SPAN_M;
  /** @type {any} */ (_fallbackFrame).corridorRail = null;
  /** @type {any} */ (_fallbackFrame).corridorBranch = null;
  return _fallbackFrame;
}

/**
 * Returns the interpolated render floor elevation (`m`) from an `AltitudeFrame`, `state`, or scalar fallback.
 *
 * @param {Record<string, any> | number | null | undefined} stateOrFrame `AltitudeFrame`, `state` object, or raw scalar.
 * @param {number} [alpha=1] Sub-tick interpolation factor `[0..1]`.
 * @returns {number} Interpolated floor elevation (`m`).
 */
export function resolveRenderFloorY(stateOrFrame, alpha = 1) {
  if (typeof stateOrFrame === 'number') return Number.isFinite(stateOrFrame) ? stateOrFrame : 0;
  if (stateOrFrame && typeof stateOrFrame === 'object') {
    if (Number.isFinite(stateOrFrame.renderFloorY)) return stateOrFrame.renderFloorY;
    if (Number.isFinite(stateOrFrame.altitudeFrame?.renderFloorY)) return stateOrFrame.altitudeFrame.renderFloorY;
    const curr = Number.isFinite(stateOrFrame.plateauY) ? stateOrFrame.plateauY : 0;
    const prev = Number.isFinite(stateOrFrame.prevPlateauY) ? stateOrFrame.prevPlateauY : curr;
    return lerp(prev, curr, Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1);
  }
  return 0;
}

/**
 * Returns the interpolated physical water/basin surface elevation (`m`) from an `AltitudeFrame`, `state`, or scalar.
 * Identical to `resolveRenderFloorY` on `schemaVersion: 1`, and locked to basin water (`0` on canyon/ocean) on `v2`.
 *
 * @param {Record<string, any> | number | null | undefined} stateOrFrame `AltitudeFrame`, `state` object, or raw scalar.
 * @param {number} [alpha=1] Sub-tick interpolation factor `[0..1]`.
 * @returns {number} Interpolated water/basin elevation (`m`).
 */
export function resolveWaterFloorY(stateOrFrame, alpha = 1) {
  if (typeof stateOrFrame === 'number') return Number.isFinite(stateOrFrame) ? stateOrFrame : 0;
  if (stateOrFrame && typeof stateOrFrame === 'object') {
    if (Number.isFinite(stateOrFrame.waterFloorY)) return stateOrFrame.waterFloorY;
    if (Number.isFinite(stateOrFrame.altitudeFrame?.waterFloorY)) return stateOrFrame.altitudeFrame.waterFloorY;
    const curr = Number.isFinite(stateOrFrame.plateauY) ? stateOrFrame.plateauY : 0;
    const prev = Number.isFinite(stateOrFrame.prevPlateauY) ? stateOrFrame.prevPlateauY : curr;
    return lerp(prev, curr, Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1);
  }
  return 0;
}

/**
 * Computes planar reflection target plane (`upperFloorY` vs `lowerFloorY`) and smooth crossfade opacity
 * weight `[0..1]` across a vertical tier drop so the mirror plane switches silently while faded to `0`.
 *
 * @param {AltitudeFrame} frame Active altitude frame.
 * @param {{ planeY: number, fadeWeight: number }} [out] Optional pre-allocated output object (`0-GC`).
 * @returns {{ planeY: number, fadeWeight: number }} Target reflection plane elevation (`m`) and opacity factor `[0..1]`.
 */
export function computePlanarReflectionTransition(frame, out = { planeY: 0, fadeWeight: 1 }) {
  if (frame.corridorRail) {
    out.planeY = frame.waterFloorY ?? 0;
    out.fadeWeight = 1;
    return out;
  }
  const upper = frame.upperFloorY;
  const lower = frame.lowerFloorY;
  const span = upper - lower;
  if (span <= 0.1) {
    out.planeY = frame.renderFloorY;
    out.fadeWeight = 1;
    return out;
  }
  const mid = lower + span * 0.5;
  const y = frame.renderFloorY;
  out.planeY = y >= mid ? upper : lower;
  // Smooth symmetric fade-out into whitewater cascade turbulence before switching planes at `y === mid`:
  // full strength when `|y - mid| >= 0.38 * span`, zero opacity inside `|y - mid| <= 0.08 * span`.
  const halfInner = span * 0.08;
  const halfOuter = span * 0.38;
  out.fadeWeight = _smoothstep01((Math.abs(y - mid) - halfInner) / Math.max(halfOuter - halfInner, 1e-4));
  return out;
}
