// @ts-check
/**
 * FSM-driven cinematic transitions (intro, boss approach/reveal, victory warp, death dive/detonate).
 * @module gameplay/transitionDirector
 */
import * as THREE from 'three';
import { clamp, easeInOutCubic, lerp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, GAME_EVENT, FSM_DURATIONS, getStateCaps } from '../core/gameFsm.js';
import { applyCinematicMarkerToOutbox, resolveCinematicSequence } from '../core/cinematicPlayer.js';
import { SHIP_HITBOX } from '../physics/geometry.js';
import { BOSS_REVEAL_BRAKE_DUR } from '../core/bossApproach.js';
import { computeSplashProfile, isOverWater } from '../core/waterSurface.js';
import { getLevel } from './levelLoader.js';

/** Default and boss-approach fog near distances in world units. */
const DEFAULT_FOG_NEAR = 95;
const APPROACH_FOG_NEAR_ANCHORED = 76;
const APPROACH_FOG_NEAR_LEGACY = 64;
/** Post-FX exposure / desaturation peaks during transitions. */
const WARP_MAX_EXPOSURE = 0.45;
const DETONATE_MAX_EXPOSURE = 0.38;
const FINAL_DEATH_DESATURATE = 0.56;
/** Death dive ballistic parameters. */
const DEATH_DIVE_GRAVITY = 20.0;
const DEATH_DIVE_BACK_SPEED = 14.0;
const DEATH_DIVE_FLOOR_OFFSET = 0.5;
const DEATH_DETONATE_END_SPEED = 18;

const VISUAL_STATE_MARKERS = new Set([
  'EXPOSURE_PULSE',
  'FOG_NEAR',
  'DESATURATE',
  'TIME_SCALE',
  'TRANSITION_VEIL',
]);
const MAX_FIRED_MARKERS = 128;

const _zAxis = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const noop = () => {};

/**
 * Total durations in seconds for each multi-state transition sequence.
 * @type {Readonly<{ bossApproach: number, bossVictory: number, playerDeath: number, missionIntro: number }>}
 */
export const SEQ_DURATIONS = Object.freeze({
  bossApproach: FSM_DURATIONS[GAME_STATE.BOSS_APPROACH] + FSM_DURATIONS[GAME_STATE.BOSS_REVEAL],
  bossVictory: FSM_DURATIONS[GAME_STATE.BOSS_DEFEATED] + FSM_DURATIONS[GAME_STATE.STAGE_WARP],
  playerDeath: FSM_DURATIONS[GAME_STATE.DYING_DIVE] + FSM_DURATIONS[GAME_STATE.DYING_DETONATE],
  missionIntro: FSM_DURATIONS[GAME_STATE.STAGE_INTRO],
});

/**
 * Transition director public API.
 * @typedef {Object} TransitionDirector
 * @property {(to: string) => void} onEnterState
 * @property {(from: string, to: string) => void} onExitState
 * @property {(dt: number) => void} update
 * @property {() => void} skip
 * @property {() => void} cancel
 * @property {() => boolean} isActive
 */

/**
 * Creates the transition director wired to `createGameFsm` enter/exit hooks and per-tick steppers.
 * @param {Record<string, any>} cfg Transition configuration (`state`, `kin`, `fsm`, `outbox`, `hasNextStage`, lifecycle callbacks).
 * @returns {TransitionDirector}
 */
export function createTransitionDirector(cfg) {
  const { state, kin, fsm, outbox = null, hasNextStage = () => false } = cfg;
  const { onBossApproachStart = noop, onBossSpawn = noop, onBossArm = noop } = cfg;
  const { onVictoryCue = noop, onVictorySwap = noop, onDeathDiveStart = noop, onDeathSpark = noop } = cfg;
  const {
    onDeathDetonate = noop,
    onDeathEnd = noop,
    onExposurePulse = noop,
    onDesaturate = noop,
    onFogNear = noop,
  } = cfg;
  let victoryCued = false;
  let deathSparkStep = 0;
  let prevMarkerT = -1;
  const firedMarkers = new Uint8Array(MAX_FIRED_MARKERS);
  const onSplineMarker = (m) => applyCinematicMarkerToOutbox(m, state, outbox);
  const emitExposure = (v) => (outbox ? outbox.emit(SIM_EVENT.EXPOSURE_PULSE, v) : onExposurePulse(v));
  const emitDesaturate = (v) => (outbox ? outbox.emit(SIM_EVENT.DESATURATE, v) : onDesaturate(v));
  const emitFogNear = (v) => (outbox ? outbox.emit(SIM_EVENT.FOG_NEAR, v) : onFogNear(v));
  const emitVeil = (color, op) => outbox?.emit(SIM_EVENT.TRANSITION_VEIL, op, 0, 0, 0, color);
  const emitBanner = (vis, eye = '', title = '') =>
    outbox?.emit(SIM_EVENT.SECTOR_BANNER, vis ? 1 : 0, 0, 0, 0, eye, title);
  function resetVisuals(clearDesat = true) {
    state.timeScale = state.bossRevealT = 1;
    state.bossApproachActive = victoryCued = false;
    state.warpLinesBoost = deathSparkStep = 0;
    prevMarkerT = -1;
    emitVeil('#ffffff', 0);
    emitBanner(false);
    emitExposure(0);
    if (clearDesat) emitDesaturate(0);
    emitFogNear(DEFAULT_FOG_NEAR);
  }
  function stepDeathDiveKinematics(t, dt) {
    state.timeScale = t < 0.35 ? 0.45 : lerp(0.45, 0.82, clamp((t - 0.35) / 1.3, 0, 1));
    const simDt = dt * state.timeScale;
    state.worldSpeed = lerp(state.worldSpeed, 14, 1 - Math.exp(-3.0 * dt));
    kin.shipVel.y -= DEATH_DIVE_GRAVITY * simDt;
    kin.shipVel.x *= Math.exp(-0.9 * simDt);
    kin.shipPos.x = clamp(kin.shipPos.x + kin.shipVel.x * simDt, -24, 24);
    kin.shipPos.z -= DEATH_DIVE_BACK_SPEED * simDt;
    const floorY = (state.plateauY || 0) + DEATH_DIVE_FLOOR_OFFSET;
    kin.shipPos.y = Math.max(floorY, kin.shipPos.y + kin.shipVel.y * simDt);
    kin.pitch = clamp(kin.pitch + kin.deathPitchVel * simDt, -1.05, 0.35);
    kin.yaw = clamp(kin.yaw + kin.deathYawVel * simDt, -0.6, 0.6);
    kin.bank = clamp(kin.bank + kin.deathRollVel * 0.4 * simDt, -1.05, 1.05);
    kin.rollAngle += kin.deathRollVel * simDt;
    kin.currAttitudeQuat.setFromEuler(_euler.set(kin.pitch, kin.yaw, kin.bank, 'YXZ'));
    kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);
    if (t >= 0.25) {
      const sparkStep = Math.floor((t - 0.25) / 0.28) + 1;
      if (sparkStep > deathSparkStep) onDeathSpark((deathSparkStep = sparkStep));
    }
    emitExposure(0.2 * (1 - clamp(t / 0.35, 0, 1)));
    emitDesaturate(clamp(t / 1.65, 0, 1) * 0.28);
    return kin.shipPos.y <= floorY + 0.05;
  }
  function emitDeathSplash() {
    const wy = state.plateauY || 0;
    const p = kin.shipPos;
    if (
      !outbox ||
      p.y > wy + 2.5 ||
      !isOverWater(p.x, p.z - (state.worldScrollZ || 0), state.level || 1, state.jungleMix || 0)
    )
      return;
    const prof = computeSplashProfile(
      Math.sqrt(SHIP_HITBOX.hx * SHIP_HITBOX.hz),
      Math.max(Math.abs(kin.shipVel.y), 22),
      1.3
    );
    outbox.emit(
      SIM_EVENT.VFX_WATER_SPLASH,
      p.x,
      wy,
      p.z,
      prof.width,
      'arwing',
      '',
      '',
      prof.height,
      SHIP_HITBOX.hx,
      SHIP_HITBOX.hz
    );
    outbox.emit(SIM_EVENT.AUDIO_WATER_SPLASH, clamp(p.x / 18, -1, 1), 6, clamp(prof.width / 2.2, 1.0, 3.0));
  }
  /** @type {Record<string, () => void>} */
  const ENTER_HOOKS = {
    [GAME_STATE.STAGE_INTRO]: () => emitVeil('#050a12', 0.85),
    [GAME_STATE.BOSS_APPROACH]: () => onBossApproachStart(),
    [GAME_STATE.BOSS_REVEAL]: () => ((state.bossRevealT = 0), onBossSpawn()),
    [GAME_STATE.BOSS_DEFEATED]: () => (victoryCued = false),
    [GAME_STATE.STAGE_WARP]: () => {
      const lvlName =
        getLevel(state.level)?.name ||
        (state.level === 3 ? 'SECTOR 03 // GUIANA AMAZON' : 'SECTOR 02 // RED CANYON');
      emitBanner(true, 'SECTOR CLEARED // WARP ENTRY', lvlName);
      emitVeil('#ffffff', 1);
      emitExposure(WARP_MAX_EXPOSURE);
      state.warpLinesBoost = 1;
    },
    [GAME_STATE.DYING_DIVE]: () => {
      deathSparkStep = 0;
      const dir = kin.bank >= 0 ? 1 : -1;
      kin.shipVel.x = clamp(kin.shipVel.x * 0.4 + dir * 3.8, -9, 9);
      kin.shipVel.y = Math.min(kin.shipVel.y * 0.2, -2.4);
      kin.deathRollVel = dir * 1.85;
      kin.deathYawVel = -dir * 0.45;
      kin.deathPitchVel = -1.05;
      emitExposure(0.2);
      onDeathDiveStart();
    },
    [GAME_STATE.DYING_DETONATE]: () => {
      state.timeScale = 0.65;
      onDeathDetonate();
      emitExposure(DETONATE_MAX_EXPOSURE);
      emitDeathSplash();
    },
  };
  /** @type {Record<string, (to: string) => void>} */
  const EXIT_HOOKS = {
    [GAME_STATE.STAGE_INTRO]: () => emitVeil('#ffffff', 0),
    [GAME_STATE.BOSS_APPROACH]: (to) => to !== GAME_STATE.BOSS_REVEAL && resetVisuals(true),
    [GAME_STATE.BOSS_REVEAL]: (to) => {
      state.bossRevealT = 1;
      emitFogNear(DEFAULT_FOG_NEAR);
      emitExposure(0);
      if (to === GAME_STATE.BOSS_COMBAT) onBossArm();
      else resetVisuals(true);
    },
    [GAME_STATE.BOSS_DEFEATED]: (to) => {
      state.timeScale = 1;
      if (to !== GAME_STATE.STAGE_WARP && to !== GAME_STATE.VICTORY) return resetVisuals(true);
      if (!victoryCued) ((victoryCued = true), onVictoryCue());
      onVictorySwap(to);
      if (to === GAME_STATE.VICTORY) resetVisuals(true);
    },
    [GAME_STATE.STAGE_WARP]: () => {
      emitVeil('#ffffff', 0);
      emitExposure(0);
      emitBanner(false);
      state.warpLinesBoost = 0;
    },
    [GAME_STATE.DYING_DIVE]: (to) => to !== GAME_STATE.DYING_DETONATE && resetVisuals(true),
    [GAME_STATE.DYING_DETONATE]: (to) => {
      state.timeScale = 1;
      emitExposure(0);
      if (to === GAME_STATE.GAME_OVER) (emitDesaturate(FINAL_DEATH_DESATURATE), onDeathEnd());
      else resetVisuals(true);
    },
  };
  /** @type {Record<string, (t: number, dt: number) => void>} */
  const STEPPERS = {
    [GAME_STATE.STAGE_INTRO]: (t) => {
      const dur = FSM_DURATIONS[GAME_STATE.STAGE_INTRO];
      emitVeil('#050a12', 0.85 * (1 - easeInOutCubic(clamp(t / dur, 0, 1))));
      if (t >= dur) fsm.dispatch(GAME_EVENT.INTRO_COMPLETE);
    },
    [GAME_STATE.BOSS_APPROACH]: (t, dt) => {
      const dur = FSM_DURATIONS[GAME_STATE.BOSS_APPROACH];
      const u = clamp(t / dur, 0, 1);
      if (!state.bossApproachActive) state.worldSpeed = lerp(state.worldSpeed, 58, 1 - Math.exp(-3.5 * dt));
      emitFogNear(
        lerp(
          DEFAULT_FOG_NEAR,
          state.bossApproachActive ? APPROACH_FOG_NEAR_ANCHORED : APPROACH_FOG_NEAR_LEGACY,
          easeInOutCubic(u)
        )
      );
      emitExposure(0.12 * u);
      if (t >= dur) fsm.dispatch(GAME_EVENT.APPROACH_COMPLETE);
    },
    [GAME_STATE.BOSS_REVEAL]: (t) => {
      const dur = FSM_DURATIONS[GAME_STATE.BOSS_REVEAL];
      state.bossRevealT = clamp(t / BOSS_REVEAL_BRAKE_DUR, 0, 1);
      const u = clamp(t / dur, 0, 1);
      emitFogNear(
        lerp(
          state.bossApproachActive ? APPROACH_FOG_NEAR_ANCHORED : APPROACH_FOG_NEAR_LEGACY,
          DEFAULT_FOG_NEAR,
          easeInOutCubic(u)
        )
      );
      emitExposure(0.12 * (1 - u));
      if (t >= dur) fsm.dispatch(GAME_EVENT.BOSS_ARMED);
    },
    [GAME_STATE.BOSS_DEFEATED]: (t) => {
      if (t >= 1.7 && t < 2.3) state.timeScale = lerp(1.0, 0.55, clamp((t - 1.7) / 0.6, 0, 1));
      if (t >= 2.3) {
        if (!victoryCued) ((victoryCued = true), onVictoryCue());
        const u = clamp((t - 2.3) / 0.5, 0, 1);
        emitVeil('#ffffff', easeInOutCubic(u));
        emitExposure(WARP_MAX_EXPOSURE * u);
      }
      if (t >= FSM_DURATIONS[GAME_STATE.BOSS_DEFEATED]) {
        fsm.dispatch(hasNextStage() ? GAME_EVENT.BOSS_SUNK_NEXT_STAGE : GAME_EVENT.BOSS_SUNK_FINAL);
      }
    },
    [GAME_STATE.STAGE_WARP]: (t) => {
      const dur = FSM_DURATIONS[GAME_STATE.STAGE_WARP];
      const u = clamp(t / dur, 0, 1);
      emitVeil('#ffffff', 1 - easeInOutCubic(u));
      emitExposure(WARP_MAX_EXPOSURE * (1 - u));
      state.warpLinesBoost = 1 - u;
      if (t >= dur) fsm.dispatch(GAME_EVENT.WARP_COMPLETE);
    },
    [GAME_STATE.DYING_DIVE]: (t, dt) => {
      if (stepDeathDiveKinematics(t, dt) || t >= FSM_DURATIONS[GAME_STATE.DYING_DIVE])
        fsm.dispatch(GAME_EVENT.DEATH_IMPACT);
    },
    [GAME_STATE.DYING_DETONATE]: (t, dt) => {
      const dur = FSM_DURATIONS[GAME_STATE.DYING_DETONATE];
      const u = clamp(t / dur, 0, 1);
      state.worldSpeed = lerp(state.worldSpeed, DEATH_DETONATE_END_SPEED, 1 - Math.exp(-2.5 * dt));
      state.timeScale = lerp(0.65, 0.9, u);
      emitExposure(DETONATE_MAX_EXPOSURE * (1 - easeInOutCubic(u)));
      emitDesaturate(lerp(0.28, FINAL_DEATH_DESATURATE, easeInOutCubic(u)));
      if (t >= dur) fsm.dispatch(GAME_EVENT.DEATH_COMPLETE);
    },
  };
  function skip() {
    for (let g = 0; g < 4 && getStateCaps(fsm.getState()).isTransition; g++) {
      if (!fsm.dispatch(GAME_EVENT.SKIP_TRANSITION, { hasNextStage: hasNextStage() })) break;
    }
  }
  function handleRewindMarkers(markers, t) {
    resetVisuals(false);
    const len = Math.min(markers.length, MAX_FIRED_MARKERS);
    for (let i = 0; i < len; i++) {
      const m = markers[i];
      if (m.t > t) {
        if (VISUAL_STATE_MARKERS.has(m.event)) firedMarkers[i] = 0;
      } else if (VISUAL_STATE_MARKERS.has(m.event)) {
        onSplineMarker(m);
        firedMarkers[i] = 1;
      }
    }
  }
  function dispatchForwardMarkers(markers, prevT, t) {
    const first = prevT < 0;
    const len = Math.min(markers.length, MAX_FIRED_MARKERS);
    for (let i = 0; i < len; i++) {
      const m = markers[i];
      const mt = m.t;
      const inRange = first ? mt >= 0 && mt <= t : mt > prevT && mt <= t;
      if (!inRange) continue;
      if (!VISUAL_STATE_MARKERS.has(m.event) && firedMarkers[i]) continue;
      firedMarkers[i] = 1;
      onSplineMarker(m);
    }
  }
  function stepSplineMarkers(stateName, t, prevT) {
    const seq = resolveCinematicSequence(stateName, state.level || 1);
    if (!seq || seq.mode !== 'SPLINE_KEYFRAMES') return;
    const markers = seq.markers;
    if (markers && markers.length) {
      if (t < prevT) handleRewindMarkers(markers, t);
      else dispatchForwardMarkers(markers, prevT, t);
    } else if (t < prevT) {
      resetVisuals(false);
    }
    prevMarkerT = fsm.getState() === stateName ? t : -1;
  }
  return {
    onEnterState: (to) => {
      prevMarkerT = -1;
      firedMarkers.fill(0);
      ENTER_HOOKS[to]?.();
    },
    onExitState: (from, to) => EXIT_HOOKS[from]?.(to),
    update: (dt) => {
      const preState = fsm.getState();
      const preT = fsm.getStateTime();
      const prePrevT = prevMarkerT;
      const dur = FSM_DURATIONS[preState];
      const willDispatch = Number.isFinite(dur) && preT >= dur;
      if (willDispatch) stepSplineMarkers(preState, preT, prePrevT);
      STEPPERS[preState]?.(preT, dt);
      if (!willDispatch && fsm.getState() === preState) stepSplineMarkers(preState, preT, prePrevT);
    },
    skip,
    cancel: () => resetVisuals(true),
    isActive: () => getStateCaps(fsm.getState()).isTransition,
  };
}
