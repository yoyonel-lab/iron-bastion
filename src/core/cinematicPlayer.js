// @ts-check
/**
 * Pure, zero-allocation 60 Hz cinematic spline & marker evaluator.
 * Imports only pure `src/core/` leaf modules to preserve strict DAG layering.
 * @module core/cinematicPlayer
 */
import { clamp, lerp } from './math.js';
import { SIM_EVENT } from './outbox.js';
import { BUILTIN_CINEMATIC_DEFAULT_MAP, BUILTIN_CINEMATIC_SEQUENCES } from './cinematicsBuiltin.js';

/** @type {Map<string, any>} */
const liveOverrides = new Map();
/** @type {Map<string, string>} */
const liveDefaultMap = new Map();

/**
 * Allocates a reusable mutable pose output object for zero-GC evaluation.
 * @returns {Record<string, any>}
 */
export function createCinematicEvalOut() {
  return {
    camX: 0,
    camY: 8.8,
    camZ: 13.5,
    lookX: 0,
    lookY: 7.4,
    lookZ: -52.0,
    omegaPosXY: 6.0,
    omegaPosZ: 6.0,
    omegaLook: 7.2,
    focal: 24.0,
    rollMul: 0.0,
    rollRadOverride: NaN,
    enforceFloorClearance: true,
    enforceShipClearance: true,
    minFloorClearance: 2.2,
    minShipClearance: 7.5,
  };
}

/**
 * Registers a live cinematic override (used by Blender Studio Live-Sync & unit tests).
 * @param {any} seq Validated cinematic sequence definition.
 * @param {boolean} [asDefault=true] When true, overrides the default map for `(fsmState, sector)`.
 * @returns {boolean}
 */
export function setCinematicOverride(seq, asDefault = true) {
  if (!seq || typeof seq.id !== 'string') return false;
  liveOverrides.set(seq.id, seq);
  if (asDefault && typeof seq.fsmState === 'string') {
    const sec = Number.isInteger(seq.sector) ? seq.sector : 0;
    liveDefaultMap.set(`${seq.fsmState}:${sec}`, seq.id);
  }
  return true;
}

/**
 * Clears a single live cinematic override by `id`.
 * @param {string} id Sequence identifier.
 * @returns {void}
 */
export function clearCinematicOverride(id) {
  liveOverrides.delete(id);
  for (const [k, v] of liveDefaultMap.entries()) {
    if (v === id) liveDefaultMap.delete(k);
  }
}

/**
 * Clears all live cinematic overrides and restores built-in defaults.
 * @returns {void}
 */
export function clearAllCinematicOverrides() {
  liveOverrides.clear();
  liveDefaultMap.clear();
}

/**
 * Retrieves a cinematic sequence by ID (live override takes precedence over built-in).
 * @param {string} id Sequence identifier.
 * @returns {any | null}
 */
export function getCinematicSequenceById(id) {
  if (liveOverrides.has(id)) return liveOverrides.get(id);
  return /** @type {Record<string, any>} */ (BUILTIN_CINEMATIC_SEQUENCES)[id] || null;
}

/**
 * Returns all registered sequence IDs (built-in + live overrides).
 * @returns {string[]}
 */
export function listCinematicSequenceIds() {
  const ids = Object.keys(BUILTIN_CINEMATIC_SEQUENCES);
  for (const k of liveOverrides.keys()) {
    if (!Object.hasOwn(BUILTIN_CINEMATIC_SEQUENCES, k)) ids.push(k);
  }
  return ids;
}

/** @type {Map<string, string[]>} */
const lookupKeyCache = new Map();

function getLookupKeys(fsmState) {
  let keys = lookupKeyCache.get(fsmState);
  if (!keys) {
    keys = [`${fsmState}:0`, `${fsmState}:1`, `${fsmState}:2`, `${fsmState}:3`];
    lookupKeyCache.set(fsmState, keys);
  }
  return keys;
}

/**
 * Resolves the active default cinematic sequence for `(fsmState, sector)`.
 * Checks live overrides (`fsmState:sector`, then `fsmState:0`), then built-in default map.
 * @param {string} fsmState Current `GAME_STATE`.
 * @param {number} [sector=1] 1-based sector index (`1..3`, or `0` global).
 * @returns {any | null}
 */
export function resolveCinematicSequence(fsmState, sector = 1) {
  if (!fsmState) return null;
  const keys = getLookupKeys(fsmState);
  const idx = Number.isInteger(sector) ? clamp(sector, 0, 3) : 0;
  const kSec = keys[idx];
  const kGlob = keys[0];
  const defMap = /** @type {Record<string, string>} */ (BUILTIN_CINEMATIC_DEFAULT_MAP);
  const id = liveDefaultMap.get(kSec) || liveDefaultMap.get(kGlob) || defMap[kSec] || defMap[kGlob];
  return id ? getCinematicSequenceById(id) : null;
}

function catmullRom1D(p0, p1, p2, p3, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
  );
}

function smoother01(u) {
  return u * u * u * (u * (u * 6 - 15) + 10);
}

function evalScalar(interp, p0, p1, p2, p3, u) {
  if (interp === 'CATMULL_ROM') return catmullRom1D(p0, p1, p2, p3, u);
  if (interp === 'SMOOTHERSTEP') return lerp(p1, p2, smoother01(u));
  return lerp(p1, p2, u);
}

function resolveOriginZ(seq, ctx) {
  if (seq.coordSpace === 'RELATIVE_SHIP') return ctx?.shipPos ? ctx.shipPos.z : 0;
  if (seq.coordSpace === 'RELATIVE_BOSS') {
    const b = ctx?.activeBoss;
    return b ? (b.currRootZ ?? b.root?.position?.z ?? -66) : -66;
  }
  return 0;
}

function resolveOriginX(seq, ctx) {
  return seq.coordSpace === 'RELATIVE_SHIP' && ctx?.shipPos ? ctx.shipPos.x : 0;
}

function resolveOriginY(seq, ctx) {
  const baseFloor = ctx?.baseFloor || 0;
  if (seq.coordSpace === 'RELATIVE_SHIP') return ctx?.shipPos ? ctx.shipPos.y : baseFloor;
  if (seq.coordSpace === 'RELATIVE_BOSS') return baseFloor;
  return 0;
}

function findSpanIndex(kfs, t) {
  const last = kfs.length - 1;
  if (t <= kfs[0].t) return 0;
  if (t >= kfs[last].t) return last - 1;
  for (let i = 0; i < last; i++) {
    if (t >= kfs[i].t && t <= kfs[i + 1].t) return i;
  }
  return last - 1;
}

/**
 * Zero-allocation spline camera pose evaluator.
 * Returns `false` when `seq.mode !== 'SPLINE_KEYFRAMES'` so callers run the bit-exact `SPRING_PROFILE` path.
 * @param {any} seq Cinematic sequence definition.
 * @param {number} timeSec Current state time in seconds.
 * @param {{ baseFloor?: number, shipPos?: { x: number, y: number, z: number } | null, activeBoss?: any }} ctx World context.
 * @param {Record<string, any>} out Pre-allocated mutable output pose.
 * @returns {boolean} True if `out` was populated by spline evaluation.
 */
export function evaluateCinematicPose(seq, timeSec, ctx, out) {
  if (!Number.isFinite(timeSec)) return false;
  if (!seq || seq.mode !== 'SPLINE_KEYFRAMES' || !seq.keyframes || seq.keyframes.length < 2) {
    return false;
  }
  const kfs = seq.keyframes;
  const n = kfs.length;
  const idx = findSpanIndex(kfs, timeSec);
  const k0 = kfs[idx > 0 ? idx - 1 : 0];
  const k1 = kfs[idx];
  const k2 = kfs[idx + 1];
  const k3 = kfs[idx + 2 < n ? idx + 2 : n - 1];
  const span = k2.t - k1.t;
  const u = span > 1e-6 ? clamp((timeSec - k1.t) / span, 0, 1) : 0;
  const mode = k1.interp || 'LINEAR';
  const ox = resolveOriginX(seq, ctx);
  const oy = resolveOriginY(seq, ctx);
  const oz = resolveOriginZ(seq, ctx);

  out.camX = ox + evalScalar(mode, k0.pos[0], k1.pos[0], k2.pos[0], k3.pos[0], u);
  out.camY = oy + evalScalar(mode, k0.pos[1], k1.pos[1], k2.pos[1], k3.pos[1], u);
  out.camZ = oz + evalScalar(mode, k0.pos[2], k1.pos[2], k2.pos[2], k3.pos[2], u);
  out.lookX = ox + evalScalar(mode, k0.look[0], k1.look[0], k2.look[0], k3.look[0], u);
  out.lookY = oy + evalScalar(mode, k0.look[1], k1.look[1], k2.look[1], k3.look[1], u);
  out.lookZ = oz + evalScalar(mode, k0.look[2], k1.look[2], k2.look[2], k3.look[2], u);
  out.focal = evalScalar(mode, k0.focalMm, k1.focalMm, k2.focalMm, k3.focalMm, u);
  out.rollRadOverride = evalScalar(mode, k0.rollRad, k1.rollRad, k2.rollRad, k3.rollRad, u);
  out.omegaPosXY = out.omegaPosZ = 18.0;
  out.omegaLook = 20.0;
  out.rollMul = 0.0;
  const sb = seq.safetyBounds;
  out.enforceFloorClearance = sb ? Boolean(sb.enforceFloor) : true;
  out.enforceShipClearance = sb ? Boolean(sb.enforceShip) : true;
  out.minFloorClearance = sb && Number.isFinite(sb.minFloorClearance) ? sb.minFloorClearance : 2.2;
  out.minShipClearance = sb && Number.isFinite(sb.minShipClearance) ? sb.minShipClearance : 7.5;
  return true;
}

/**
 * Zero-allocation monotonic marker dispatcher firing markers inside `(prevT, currT]` (or `[0, currT]` when `prevT < 0`).
 * @param {any} seq Cinematic sequence definition.
 * @param {number} prevT Previous evaluation time (`< 0` on first tick).
 * @param {number} currT Current evaluation time.
 * @param {(marker: any) => void} onMarker Callback invoked per triggered marker.
 * @returns {number} Number of markers fired.
 */
export function evalCinematicMarkers(seq, prevT, currT, onMarker) {
  const markers = seq?.markers;
  if (!markers || !markers.length || !onMarker) return 0;
  let fired = 0;
  const first = prevT < 0;
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    const mt = m.t;
    if (first ? mt >= 0 && mt <= currT : mt > prevT && mt <= currT) {
      onMarker(m);
      fired += 1;
    }
  }
  return fired;
}

/** @type {Record<string, (o: any, p: any) => void>} */
const MARKER_EMITTERS = {
  COMMS_PUSH: (o, p) =>
    o.emit(
      SIM_EVENT.COMMS_PUSH,
      p?.freq ?? 320,
      p?.duration ?? 3.6,
      0,
      0,
      p?.speaker ?? '',
      p?.text ?? '',
      p?.color ?? '#ffbe4d'
    ),
  SECTOR_BANNER: (o, p) =>
    o.emit(SIM_EVENT.SECTOR_BANNER, p?.visible === false ? 0 : 1, 0, 0, 0, p?.eyebrow ?? '', p?.title ?? ''),
  TRANSITION_VEIL: (o, p) => o.emit(SIM_EVENT.TRANSITION_VEIL, p?.opacity ?? 0, 0, 0, 0, p?.color ?? '#ffffff'),
  EXPOSURE_PULSE: (o, p) => o.emit(SIM_EVENT.EXPOSURE_PULSE, p?.value ?? 0),
  DESATURATE: (o, p) => o.emit(SIM_EVENT.DESATURATE, p?.value ?? 0),
  FOG_NEAR: (o, p) => o.emit(SIM_EVENT.FOG_NEAR, p?.value ?? 95),
  AUDIO_STINGER: (o, p) => o.emit(SIM_EVENT.AUDIO_STINGER, 0, 0, 0, 0, p?.name ?? ''),
  AUDIO_CROSSFADE_BGM: (o, p) => o.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, p?.fadeSec ?? 0.8, 0, 0, 0, p?.track ?? ''),
  AUDIO_FANFARE: (o, p) => o.emit(SIM_EVENT.AUDIO_FANFARE, p?.kind ?? 0),
  AUDIO_WATER_SPLASH: (o, p) =>
    o.emit(SIM_EVENT.AUDIO_WATER_SPLASH, p?.pan ?? 0, p?.variant ?? 6, p?.intensity ?? 1.5),
};

/**
 * Maps a cinematic marker event to `outbox.emit(...)` or `state.timeScale`.
 * @param {any} marker Marker object `{ t, event, payload }`.
 * @param {any} state Mutable simulation state.
 * @param {any} outbox Simulation outbox (may be null).
 * @returns {void}
 */
export function applyCinematicMarkerToOutbox(marker, state, outbox) {
  const p = marker?.payload;
  const ev = marker?.event;
  if (ev === 'TIME_SCALE') {
    if (state && p && typeof p.value === 'number' && Number.isFinite(p.value)) {
      state.timeScale = clamp(p.value, 0.05, 4.0);
    }
    return;
  }
  if (!outbox) return;
  MARKER_EMITTERS[ev]?.(outbox, p);
}

const VISUAL_STATE_MARKERS = new Set([
  'EXPOSURE_PULSE',
  'FOG_NEAR',
  'DESATURATE',
  'TIME_SCALE',
  'TRANSITION_VEIL',
]);
const MAX_FIRED_MARKERS = 128;

function applyRewindMarkers(markers, len, t, fired, onMarker, onResetVisuals) {
  onResetVisuals();
  for (let i = 0; i < len; i++) {
    const m = markers[i];
    if (!VISUAL_STATE_MARKERS.has(m.event)) continue;
    if (m.t > t) fired[i] = 0;
    else {
      onMarker(m);
      fired[i] = 1;
    }
  }
}

function applyForwardMarkers(markers, len, prevSnap, t, fired, onMarker) {
  const first = prevSnap < 0;
  for (let i = 0; i < len; i++) {
    const m = markers[i];
    const mt = m.t;
    if (!(first ? mt >= 0 && mt <= t : mt > prevSnap && mt <= t)) continue;
    if (!VISUAL_STATE_MARKERS.has(m.event) && fired[i]) continue;
    fired[i] = 1;
    onMarker(m);
  }
}

/**
 * Creates a reusable zero-allocation marker cursor with rewind visual reset and one-shot dedupe.
 * @param {(marker: any) => void} onMarker Callback invoked per triggered marker.
 * @param {() => void} onResetVisuals Callback invoked when scrubbing backward (`t < prevT`).
 */
export function createSplineMarkerCursor(onMarker, onResetVisuals) {
  let prevT = -1;
  const fired = new Uint8Array(MAX_FIRED_MARKERS);
  return {
    reset: () => {
      prevT = -1;
      fired.fill(0);
    },
    clearPrevT: () => {
      prevT = -1;
    },
    capturePrevT: () => prevT,
    step: (stateName, sector, t, prevSnap, isSameState) => {
      const seq = resolveCinematicSequence(stateName, sector);
      if (!seq || seq.mode !== 'SPLINE_KEYFRAMES') return;
      const markers = seq.markers;
      if (markers && markers.length) {
        const len = Math.min(markers.length, MAX_FIRED_MARKERS);
        if (t < prevSnap) applyRewindMarkers(markers, len, t, fired, onMarker, onResetVisuals);
        else applyForwardMarkers(markers, len, prevSnap, t, fired, onMarker);
      } else if (t < prevSnap) {
        onResetVisuals();
      }
      prevT = isSameState ? t : -1;
    },
  };
}
