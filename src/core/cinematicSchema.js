// @ts-check
/**
 * JSON-First Cinematics Schema v1 (SSOT) — dev/CI/compiler only (`0 B` in production `dist/`).
 * @module core/cinematicSchema
 */
import { GAME_STATE } from './gameFsm.js';
import { MIN_TRANSITION_DWELL_SEC } from './transitionContract.js';

export const CINEMATIC_SCHEMA_VERSION = 1;
export const CINEMATIC_MODES = Object.freeze(['SPRING_PROFILE', 'SPLINE_KEYFRAMES']);
export const CINEMATIC_COORD_SPACES = Object.freeze(['WORLD', 'RELATIVE_SHIP', 'RELATIVE_BOSS']);
export const CINEMATIC_INTERP_MODES = Object.freeze(['LINEAR', 'SMOOTHERSTEP', 'CATMULL_ROM']);
export const CINEMATIC_MARKER_EVENTS = Object.freeze([
  'COMMS_PUSH',
  'SECTOR_BANNER',
  'TRANSITION_VEIL',
  'EXPOSURE_PULSE',
  'DESATURATE',
  'FOG_NEAR',
  'AUDIO_STINGER',
  'AUDIO_CROSSFADE_BGM',
  'AUDIO_FANFARE',
  'AUDIO_WATER_SPLASH',
  'TIME_SCALE',
]);
export const CINEMATIC_SCRUB_LIGHT_MAX_BYTES = 8 * 1024;
export const CINEMATIC_SCRUB_MAX_BYTES = 128 * 1024;
export const CINEMATIC_SCRUB_ACTIONS = Object.freeze(['scrub', 'patch', 'reset', 'preview']);

const ID_RE = /^[a-z0-9_]{2,64}$/;
const FILE_RE = /^[a-z0-9_]+\.json$/;
const BGM_RE = /^[a-z0-9_.-]{1,64}$/i;
const VALID_FSM = new Set(Object.values(GAME_STATE));
const VALID_MODES = new Set(CINEMATIC_MODES);
const VALID_SPACES = new Set(CINEMATIC_COORD_SPACES);
const VALID_INTERP = new Set(CINEMATIC_INTERP_MODES);
const VALID_EVENTS = new Set(CINEMATIC_MARKER_EVENTS);
const VALID_SCRUB_ACTIONS = new Set(CINEMATIC_SCRUB_ACTIONS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFin = (v) => typeof v === 'number' && Number.isFinite(v);
const isVec3 = (v, lim = 2000) =>
  Array.isArray(v) && v.length === 3 && v.every((c) => isFin(c) && Math.abs(c) <= lim);

const MAX_KEY_SCAN_DEPTH = 16;

function hasForbiddenKeys(obj) {
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(k)) return true;
  }
  return false;
}

function hasForbiddenKeysDeep(val, depth = 0, seen = new WeakSet()) {
  if (!val || typeof val !== 'object') return false;
  if (depth > MAX_KEY_SCAN_DEPTH || seen.has(val)) return true;
  seen.add(val);
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      if (hasForbiddenKeysDeep(val[i], depth + 1, seen)) return true;
    }
    return false;
  }
  for (const k of Object.keys(val)) {
    if (FORBIDDEN_KEYS.has(k) || hasForbiddenKeysDeep(val[k], depth + 1, seen)) return true;
  }
  return false;
}

function validateSafetyBounds(raw, errs) {
  if (!isObj(raw) || hasForbiddenKeys(raw)) return void errs.push('safetyBounds');
  if (!isFin(raw.minFloorClearance) || raw.minFloorClearance < 2.2 || raw.minFloorClearance > 100) {
    errs.push('safetyBounds.minFloorClearance');
  }
  if (!isFin(raw.minShipClearance) || raw.minShipClearance < 7.5 || raw.minShipClearance > 100) {
    errs.push('safetyBounds.minShipClearance');
  }
  if (typeof raw.enforceFloor !== 'boolean') errs.push('safetyBounds.enforceFloor');
  if (typeof raw.enforceShip !== 'boolean') errs.push('safetyBounds.enforceShip');
}

function validateKeyframe(kf, idx, dur, prevT, errs) {
  const p = `keyframes[${idx}]`;
  if (!isObj(kf) || hasForbiddenKeys(kf)) {
    errs.push(p);
    return prevT;
  }
  if (!isFin(kf.t) || kf.t < 0 || kf.t > dur + 1e-6) errs.push(`${p}.t`);
  else if (kf.t < prevT) errs.push(`${p}.t_non_monotonic`);
  if (!isVec3(kf.pos)) errs.push(`${p}.pos`);
  if (!isVec3(kf.look)) errs.push(`${p}.look`);
  if (!isFin(kf.focalMm) || kf.focalMm < 14 || kf.focalMm > 48) errs.push(`${p}.focalMm`);
  if (!isFin(kf.rollRad) || kf.rollRad < -0.8 || kf.rollRad > 0.8) errs.push(`${p}.rollRad`);
  if (!VALID_INTERP.has(kf.interp)) errs.push(`${p}.interp`);
  return isFin(kf.t) ? kf.t : prevT;
}

function validateMarkerPayload(payload, p, errs) {
  if (payload === undefined) return;
  if (!isObj(payload) || hasForbiddenKeys(payload)) return void errs.push(`${p}.payload`);
  for (const [k, v] of Object.entries(payload)) {
    const ok = (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 240);
    if (!ok && typeof v !== 'boolean') errs.push(`${p}.payload.${k}`);
  }
}

function validateMarkers(markers, dur, errs) {
  if (markers === undefined) return;
  if (!Array.isArray(markers) || markers.length > 128) return void errs.push('markers');
  let prevT = -1;
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    const p = `markers[${i}]`;
    if (!isObj(m) || hasForbiddenKeys(m)) {
      errs.push(p);
      continue;
    }
    if (!isFin(m.t) || m.t < 0 || m.t > dur + 1e-6) errs.push(`${p}.t`);
    else if (m.t < prevT) errs.push(`${p}.t_non_monotonic`);
    if (typeof m.event !== 'string' || !VALID_EVENTS.has(m.event)) errs.push(`${p}.event`);
    validateMarkerPayload(m.payload, p, errs);
    if (isFin(m.t)) prevT = m.t;
  }
}

function validateActorTrack(track, key, dur, errs) {
  if (!Array.isArray(track) || track.length > 256) return void errs.push(`actors.${key}`);
  let prevT = -1;
  for (let i = 0; i < track.length; i++) {
    const k = track[i];
    const p = `actors.${key}[${i}]`;
    if (!isObj(k) || hasForbiddenKeys(k)) {
      errs.push(p);
      continue;
    }
    if (!isFin(k.t) || k.t < 0 || k.t > dur + 1e-6 || k.t < prevT) errs.push(`${p}.t`);
    if (!isVec3(k.pos)) errs.push(`${p}.pos`);
    if (k.rot !== undefined && !isVec3(k.rot, Math.PI * 8)) errs.push(`${p}.rot`);
    if (isFin(k.t)) prevT = k.t;
  }
}

function validateAudio(audio, errs) {
  if (audio === undefined) return;
  if (!isObj(audio) || hasForbiddenKeys(audio)) return void errs.push('audio');
  if (audio.bgmTrack !== undefined && (typeof audio.bgmTrack !== 'string' || !BGM_RE.test(audio.bgmTrack))) {
    errs.push('audio.bgmTrack');
  }
  if (audio.stingers !== undefined) {
    if (!Array.isArray(audio.stingers) || audio.stingers.length > 32) return void errs.push('audio.stingers');
    for (let i = 0; i < audio.stingers.length; i++) {
      const s = audio.stingers[i];
      if (
        !isObj(s) ||
        hasForbiddenKeys(s) ||
        !isFin(s.t) ||
        s.t < 0 ||
        typeof s.name !== 'string' ||
        !BGM_RE.test(s.name)
      ) {
        errs.push(`audio.stingers[${i}]`);
      }
    }
  }
}

function validateSpringProfile(raw, errs) {
  if (!isObj(raw)) return void errs.push('springProfile');
  for (const [k, v] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(k)) {
      errs.push(`springProfile.${k}`);
      continue;
    }
    if (typeof v !== 'string' && !isFin(v)) errs.push(`springProfile.${k}`);
  }
}

function validateModeBody(raw, dur, errs) {
  if (raw.mode === 'SPRING_PROFILE') {
    validateSpringProfile(raw.springProfile, errs);
    return;
  }
  if (raw.mode === 'SPLINE_KEYFRAMES') {
    if (!Array.isArray(raw.keyframes) || raw.keyframes.length < 2 || raw.keyframes.length > 256) {
      errs.push('keyframes');
      return;
    }
    let prevT = -1;
    for (let i = 0; i < raw.keyframes.length; i++) {
      prevT = validateKeyframe(raw.keyframes[i], i, dur, prevT, errs);
    }
  }
}

function validateActorsMap(actors, dur, errs) {
  if (actors === undefined) return;
  if (!isObj(actors) || hasForbiddenKeys(actors)) return void errs.push('actors');
  for (const [k, track] of Object.entries(actors)) {
    if (!ID_RE.test(k)) errs.push(`actors.${k}`);
    else validateActorTrack(track, k, dur, errs);
  }
}

function validateDurationField(raw, errs) {
  const durOk = isFin(raw.durationSec) && raw.durationSec > 0 && raw.durationSec <= 600;
  if (!durOk) {
    errs.push('durationSec');
    return 0;
  }
  const hasDwell = typeof raw.fsmState === 'string' && Object.hasOwn(MIN_TRANSITION_DWELL_SEC, raw.fsmState);
  if (hasDwell && raw.durationSec < MIN_TRANSITION_DWELL_SEC[raw.fsmState]) {
    errs.push('durationSec_below_adr0018_dwell');
  }
  return raw.durationSec;
}

/**
 * Validates a full cinematic sequence JSON definition against schema v1 and ADR-0018 dwell floors.
 * @param {unknown} raw Parsed cinematic JSON object.
 * @returns {{ ok: boolean, value: any, errors: string[] }}
 */
export function validateCinematicDefinition(raw) {
  if (!isObj(raw) || hasForbiddenKeysDeep(raw)) {
    return { ok: false, value: null, errors: ['root_invalid'] };
  }
  const errs = [];
  if (raw.schemaVersion !== CINEMATIC_SCHEMA_VERSION) errs.push('schemaVersion');
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) errs.push('id');
  if (!Number.isInteger(raw.sector) || raw.sector < 0 || raw.sector > 3) errs.push('sector');
  if (typeof raw.fsmState !== 'string' || !VALID_FSM.has(raw.fsmState)) errs.push('fsmState');
  const dur = validateDurationField(raw, errs);
  if (raw.fps !== 60) errs.push('fps');
  if (!VALID_MODES.has(raw.mode)) errs.push('mode');
  if (!VALID_SPACES.has(raw.coordSpace)) errs.push('coordSpace');
  validateSafetyBounds(raw.safetyBounds, errs);
  validateModeBody(raw, dur, errs);
  validateMarkers(raw.markers, dur, errs);
  validateActorsMap(raw.actors, dur, errs);
  validateAudio(raw.audio, errs);
  return errs.length ? { ok: false, value: null, errors: errs } : { ok: true, value: raw, errors: [] };
}

function validateIndexEntry(s, idx, seen, errs) {
  const p = `sequences[${idx}]`;
  if (!isObj(s) || hasForbiddenKeys(s)) return void errs.push(p);
  if (typeof s.id !== 'string' || !ID_RE.test(s.id) || seen.has(s.id)) errs.push(`${p}.id`);
  else seen.add(s.id);
  if (typeof s.file !== 'string' || !FILE_RE.test(s.file)) errs.push(`${p}.file`);
  if (!Number.isInteger(s.sector) || s.sector < 0 || s.sector > 3) errs.push(`${p}.sector`);
  if (typeof s.fsmState !== 'string' || !VALID_FSM.has(s.fsmState)) errs.push(`${p}.fsmState`);
  if (!VALID_MODES.has(s.mode)) errs.push(`${p}.mode`);
  if (typeof s.isDefault !== 'boolean') errs.push(`${p}.isDefault`);
}

/**
 * Validates `assets/studio/cinematics/index.json`.
 * @param {unknown} raw Parsed index JSON object.
 * @returns {{ ok: boolean, value: any, errors: string[] }}
 */
export function validateCinematicIndex(raw) {
  if (!isObj(raw) || hasForbiddenKeysDeep(raw)) {
    return { ok: false, value: null, errors: ['root_invalid'] };
  }
  const errs = [];
  if (raw.schemaVersion !== CINEMATIC_SCHEMA_VERSION) errs.push('schemaVersion');
  if (!Array.isArray(raw.sequences) || !raw.sequences.length || raw.sequences.length > 128) {
    return { ok: false, value: null, errors: [...errs, 'sequences'] };
  }
  const seen = new Set();
  for (let i = 0; i < raw.sequences.length; i++) {
    validateIndexEntry(raw.sequences[i], i, seen, errs);
  }
  return errs.length ? { ok: false, value: null, errors: errs } : { ok: true, value: raw, errors: [] };
}

const VALID_POSE_SPACES = new Set(['blender', 'three']);
const SCRUB_OPTIONAL_KEYS = ['sequenceId', 'sector', 'fsmState', 'frame', 't', 'markersPreview'];
const SCRUB_POSE_KEYS = ['pos', 'target', 'focalMm', 'fovDeg', 'rollRad', 'space'];

const POSE_FIELD_CHECKS = {
  pos: (v) => isVec3(v),
  target: (v) => isVec3(v),
  focalMm: (v) => isFin(v) && v >= 8 && v <= 250,
  fovDeg: (v) => isFin(v) && v >= 5 && v <= 165,
  rollRad: (v) => isFin(v) && Math.abs(v) <= Math.PI,
  space: (v) => typeof v === 'string' && VALID_POSE_SPACES.has(v),
};

function validateScrubPose(pose) {
  if (!isObj(pose) || hasForbiddenKeys(pose)) return null;
  /** @type {Record<string, any>} */
  const clean = {};
  for (const k of SCRUB_POSE_KEYS) {
    const val = pose[k];
    if (val === undefined) continue;
    if (!POSE_FIELD_CHECKS[k](val)) return null;
    clean[k] = val;
  }
  return clean;
}

const inRange = (v, lo, hi) => v === undefined || (isFin(v) && v >= lo && v <= hi);

function validateScrubCoreFields(raw, fps) {
  if (!VALID_SCRUB_ACTIONS.has(raw.action)) return 'invalid_action';
  if (raw.sequenceId !== undefined && (typeof raw.sequenceId !== 'string' || !ID_RE.test(raw.sequenceId))) {
    return 'invalid_sequence_id';
  }
  if (raw.sector !== undefined && (!Number.isInteger(raw.sector) || raw.sector < 1 || raw.sector > 3)) {
    return 'invalid_sector';
  }
  if (raw.fsmState !== undefined && (typeof raw.fsmState !== 'string' || !VALID_FSM.has(raw.fsmState))) {
    return 'invalid_fsm_state';
  }
  if (!inRange(raw.frame, 0, 36000)) return 'invalid_frame';
  if (!inRange(fps, 1, 120)) return 'invalid_fps';
  if (!inRange(raw.t, 0, 600)) return 'invalid_t';
  return null;
}

/**
 * Validates a `cinematic.scrub` WebSocket message payload with strict bounds, allowlisting & optional sequence validation.
 * @param {unknown} raw Incoming payload object.
 * @returns {{ ok: boolean, value: any, error: string | null }}
 */
export function validateCinematicScrubPayload(raw) {
  if (!isObj(raw) || hasForbiddenKeysDeep(raw)) return { ok: false, value: null, error: 'invalid_payload' };
  const fps = raw.fps === undefined ? 60 : raw.fps;
  const err = validateScrubCoreFields(raw, fps);
  if (err) return { ok: false, value: null, error: err };
  let cleanPose;
  if (raw.pose !== undefined) {
    cleanPose = validateScrubPose(raw.pose);
    if (!cleanPose) return { ok: false, value: null, error: 'invalid_pose' };
  }
  if (raw.markersPreview !== undefined && typeof raw.markersPreview !== 'boolean') {
    return { ok: false, value: null, error: 'invalid_markers_preview' };
  }
  /** @type {Record<string, any>} */
  const out = { action: raw.action, fps };
  for (const k of SCRUB_OPTIONAL_KEYS) {
    if (raw[k] !== undefined) out[k] = raw[k];
  }
  if (cleanPose !== undefined) out.pose = cleanPose;
  if (raw.action === 'patch') {
    const seqCheck = validateCinematicDefinition(raw.sequence);
    if (!seqCheck.ok) {
      return { ok: false, value: null, error: `invalid_sequence:${seqCheck.errors[0] || 'unknown'}` };
    }
    out.sequence = seqCheck.value;
  }
  return { ok: true, value: out, error: null };
}
