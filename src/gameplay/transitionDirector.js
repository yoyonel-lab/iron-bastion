import * as THREE from 'three';
import { clamp, easeInOutCubic, lerp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, GAME_EVENT, FSM_DURATIONS, getStateCaps } from '../core/gameFsm.js';
import { SHIP_HITBOX } from '../physics/geometry.js';
import { BOSS_REVEAL_BRAKE_DUR } from '../core/bossApproach.js';
import { computeSplashProfile, isOverWater } from '../core/waterSurface.js';

const _zAxis = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const noop = () => {};
export const SEQ_DURATIONS = Object.freeze({
  bossApproach: FSM_DURATIONS[GAME_STATE.BOSS_APPROACH] + FSM_DURATIONS[GAME_STATE.BOSS_REVEAL],
  bossVictory: FSM_DURATIONS[GAME_STATE.BOSS_DEFEATED] + FSM_DURATIONS[GAME_STATE.STAGE_WARP],
  playerDeath: FSM_DURATIONS[GAME_STATE.DYING_DIVE] + FSM_DURATIONS[GAME_STATE.DYING_DETONATE],
  missionIntro: FSM_DURATIONS[GAME_STATE.STAGE_INTRO],
});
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
    emitVeil('#ffffff', 0);
    emitBanner(false);
    emitExposure(0);
    if (clearDesat) emitDesaturate(0);
    emitFogNear(95);
  }
  function stepDeathDiveKinematics(t, dt) {
    state.timeScale = t < 0.35 ? 0.45 : lerp(0.45, 0.82, clamp((t - 0.35) / 1.3, 0, 1));
    const simDt = dt * state.timeScale;
    state.worldSpeed = lerp(state.worldSpeed, 14, 1 - Math.exp(-3.0 * dt));
    kin.shipVel.y -= 20.0 * simDt;
    kin.shipVel.x *= Math.exp(-0.9 * simDt);
    kin.shipPos.x = clamp(kin.shipPos.x + kin.shipVel.x * simDt, -24, 24);
    kin.shipPos.z -= 14.0 * simDt;
    const floorY = (state.plateauY || 0) + 0.5;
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
  const ENTER_HOOKS = {
    [GAME_STATE.STAGE_INTRO]: () => emitVeil('#050a12', 0.85),
    [GAME_STATE.BOSS_APPROACH]: () => onBossApproachStart(),
    [GAME_STATE.BOSS_REVEAL]: () => ((state.bossRevealT = 0), onBossSpawn()),
    [GAME_STATE.BOSS_DEFEATED]: () => (victoryCued = false),
    [GAME_STATE.STAGE_WARP]: () => {
      emitBanner(
        true,
        'SECTOR CLEARED // WARP ENTRY',
        state.level === 3 ? 'SECTOR 03 // GUIANA AMAZON' : 'SECTOR 02 // RED CANYON'
      );
      emitVeil('#ffffff', 1);
      emitExposure(0.45);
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
      emitExposure(0.38);
      emitDeathSplash();
    },
  };
  const EXIT_HOOKS = {
    [GAME_STATE.STAGE_INTRO]: () => emitVeil('#ffffff', 0),
    [GAME_STATE.BOSS_APPROACH]: (to) => to !== GAME_STATE.BOSS_REVEAL && resetVisuals(true),
    [GAME_STATE.BOSS_REVEAL]: (to) => {
      state.bossRevealT = 1;
      emitFogNear(95);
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
      if (to === GAME_STATE.GAME_OVER) (emitDesaturate(0.56), onDeathEnd());
      else resetVisuals(true);
    },
  };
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
      emitFogNear(lerp(95, state.bossApproachActive ? 76 : 64, easeInOutCubic(u)));
      emitExposure(0.12 * u);
      if (t >= dur) fsm.dispatch(GAME_EVENT.APPROACH_COMPLETE);
    },
    [GAME_STATE.BOSS_REVEAL]: (t) => {
      const dur = FSM_DURATIONS[GAME_STATE.BOSS_REVEAL];
      state.bossRevealT = clamp(t / BOSS_REVEAL_BRAKE_DUR, 0, 1);
      const u = clamp(t / dur, 0, 1);
      emitFogNear(lerp(state.bossApproachActive ? 76 : 64, 95, easeInOutCubic(u)));
      emitExposure(0.12 * (1 - u));
      if (t >= dur) fsm.dispatch(GAME_EVENT.BOSS_ARMED);
    },
    [GAME_STATE.BOSS_DEFEATED]: (t) => {
      if (t >= 1.7 && t < 2.3) state.timeScale = lerp(1.0, 0.55, clamp((t - 1.7) / 0.6, 0, 1));
      if (t >= 2.3) {
        if (!victoryCued) ((victoryCued = true), onVictoryCue());
        const u = clamp((t - 2.3) / 0.5, 0, 1);
        emitVeil('#ffffff', easeInOutCubic(u));
        emitExposure(0.45 * u);
      }
      if (t >= FSM_DURATIONS[GAME_STATE.BOSS_DEFEATED]) {
        fsm.dispatch(hasNextStage() ? GAME_EVENT.BOSS_SUNK_NEXT_STAGE : GAME_EVENT.BOSS_SUNK_FINAL);
      }
    },
    [GAME_STATE.STAGE_WARP]: (t) => {
      const dur = FSM_DURATIONS[GAME_STATE.STAGE_WARP];
      const u = clamp(t / dur, 0, 1);
      emitVeil('#ffffff', 1 - easeInOutCubic(u));
      emitExposure(0.45 * (1 - u));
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
      state.worldSpeed = lerp(state.worldSpeed, 18, 1 - Math.exp(-2.5 * dt));
      state.timeScale = lerp(0.65, 0.9, u);
      emitExposure(0.38 * (1 - easeInOutCubic(u)));
      emitDesaturate(lerp(0.28, 0.56, easeInOutCubic(u)));
      if (t >= dur) fsm.dispatch(GAME_EVENT.DEATH_COMPLETE);
    },
  };
  function skip() {
    for (let g = 0; g < 4 && getStateCaps(fsm.getState()).isTransition; g++) {
      if (!fsm.dispatch(GAME_EVENT.SKIP_TRANSITION, { hasNextStage: hasNextStage() })) break;
    }
  }
  return {
    onEnterState: (to) => ENTER_HOOKS[to]?.(),
    onExitState: (from, to) => EXIT_HOOKS[from]?.(to),
    update: (dt) => STEPPERS[fsm.getState()]?.(fsm.getStateTime(), dt),
    skip,
    cancel: () => resetVisuals(true),
    isActive: () => getStateCaps(fsm.getState()).isTransition,
  };
}
