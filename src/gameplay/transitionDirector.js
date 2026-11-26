import * as THREE from 'three';
import { clamp, easeInOutCubic, lerp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, GAME_EVENT, FSM_DURATIONS, getStateCaps } from '../core/gameFsm.js';
import { SHIP_HITBOX } from '../core/hitboxes.js';
import { BOSS_REVEAL_BRAKE_DUR } from '../core/bossApproach.js';
import { computeSplashProfile, isOverWater } from '../core/waterSurface.js';

const _zAxis = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

export const SEQ_DURATIONS = Object.freeze({
  bossApproach: FSM_DURATIONS[GAME_STATE.BOSS_APPROACH] + FSM_DURATIONS[GAME_STATE.BOSS_REVEAL],
  bossVictory: FSM_DURATIONS[GAME_STATE.BOSS_DEFEATED] + FSM_DURATIONS[GAME_STATE.STAGE_WARP],
  playerDeath: FSM_DURATIONS[GAME_STATE.DYING_DIVE] + FSM_DURATIONS[GAME_STATE.DYING_DETONATE],
  missionIntro: FSM_DURATIONS[GAME_STATE.STAGE_INTRO],
});

/**
 * Pause-safe, zero-allocation narrative beat & cinematic curve runner driven by `gameFsm`.
 * All state transitions flow through `fsm.dispatch(...)`; zero parallel state machine flags.
 */
export function createTransitionDirector({
  state,
  kin,
  fsm,
  outbox = null,
  hasNextStage = () => false,
  onBossApproachStart = () => {},
  onBossSpawn = () => {},
  onBossArm = () => {},
  onVictoryCue = () => {},
  onVictorySwap = () => {},
  onDeathDiveStart = () => {},
  onDeathSpark = () => {},
  onDeathDetonate = () => {},
  onDeathEnd = () => {},
  onExposurePulse = () => {},
  onDesaturate = () => {},
  onFogNear = () => {},
}) {
  let victoryCued = false;
  let deathSparkStep = 0;

  function emitExposure(delta) {
    if (outbox) outbox.emit(SIM_EVENT.EXPOSURE_PULSE, delta);
    else onExposurePulse(delta);
  }

  function emitDesaturate(amount) {
    if (outbox) outbox.emit(SIM_EVENT.DESATURATE, amount);
    else onDesaturate(amount);
  }

  function emitFogNear(near) {
    if (outbox) outbox.emit(SIM_EVENT.FOG_NEAR, near);
    else onFogNear(near);
  }

  function emitVeil(color, opacity) {
    outbox?.emit(SIM_EVENT.TRANSITION_VEIL, opacity, 0, 0, 0, color);
  }

  function emitBanner(visible, eyebrow = '', title = '') {
    outbox?.emit(SIM_EVENT.SECTOR_BANNER, visible ? 1 : 0, 0, 0, 0, eyebrow, title);
  }

  function resetVisuals(clearDesat = true) {
    state.timeScale = 1;
    state.bossRevealT = 1;
    state.bossApproachActive = false;
    state.warpLinesBoost = 0;
    emitVeil('#ffffff', 0);
    emitBanner(false);
    emitExposure(0);
    if (clearDesat) emitDesaturate(0);
    emitFogNear(95);
    victoryCued = false;
    deathSparkStep = 0;
  }

  function initDeathDive() {
    deathSparkStep = 0;
    const dir = kin.bank >= 0 ? 1 : -1;
    kin.shipVel.x = clamp(kin.shipVel.x * 0.4 + dir * 3.8, -9, 9);
    kin.shipVel.y = Math.min(kin.shipVel.y * 0.2, -2.4);
    kin.deathRollVel = dir * 1.85;
    kin.deathYawVel = -dir * 0.45;
    kin.deathPitchVel = -1.05;
    emitExposure(0.2);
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
    _euler.set(kin.pitch, kin.yaw, kin.bank, 'YXZ');
    kin.currAttitudeQuat.setFromEuler(_euler);
    kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);

    if (t >= 0.25) {
      const sparkStep = Math.floor((t - 0.25) / 0.28) + 1;
      if (sparkStep > deathSparkStep) {
        deathSparkStep = sparkStep;
        onDeathSpark(sparkStep);
      }
    }
    emitExposure(0.2 * (1 - clamp(t / 0.35, 0, 1)));
    emitDesaturate(clamp(t / 1.65, 0, 1) * 0.28);
    return kin.shipPos.y <= floorY + 0.05;
  }

  const ENTER_HOOKS = {
    [GAME_STATE.STAGE_INTRO]: () => {
      emitVeil('#050a12', 0.85);
    },
    [GAME_STATE.BOSS_APPROACH]: () => {
      onBossApproachStart();
    },
    [GAME_STATE.BOSS_REVEAL]: () => {
      state.bossRevealT = 0;
      onBossSpawn();
    },
    [GAME_STATE.BOSS_DEFEATED]: () => {
      victoryCued = false;
    },
    [GAME_STATE.STAGE_WARP]: () => {
      const title = state.level === 3 ? 'SECTOR 03 // GUIANA AMAZON' : 'SECTOR 02 // RED CANYON';
      emitBanner(true, 'SECTOR CLEARED // WARP ENTRY', title);
      emitVeil('#ffffff', 1);
      emitExposure(0.45);
      state.warpLinesBoost = 1;
    },
    [GAME_STATE.DYING_DIVE]: () => {
      initDeathDive();
      onDeathDiveStart();
    },
    [GAME_STATE.DYING_DETONATE]: () => {
      state.timeScale = 0.65;
      onDeathDetonate();
      emitExposure(0.38);
      const waterY = state.plateauY || 0;
      if (
        outbox &&
        kin.shipPos.y <= waterY + 2.5 &&
        isOverWater(
          kin.shipPos.x,
          kin.shipPos.z - (state.worldScrollZ || 0),
          state.level || 1,
          state.jungleMix || 0
        )
      ) {
        const shipRad = Math.sqrt(SHIP_HITBOX.hx * SHIP_HITBOX.hz);
        const prof = computeSplashProfile(shipRad, Math.max(Math.abs(kin.shipVel.y), 22), 1.3);
        outbox.emit(
          SIM_EVENT.VFX_WATER_SPLASH,
          kin.shipPos.x,
          waterY,
          kin.shipPos.z,
          prof.width,
          'arwing',
          '',
          '',
          prof.height,
          SHIP_HITBOX.hx,
          SHIP_HITBOX.hz
        );
        outbox.emit(
          SIM_EVENT.AUDIO_WATER_SPLASH,
          clamp(kin.shipPos.x / 18, -1, 1),
          6,
          clamp(prof.width / 2.2, 1.0, 3.0)
        );
      }
    },
  };

  function handleBossDefeatedExit(to) {
    state.timeScale = 1;
    if (to === GAME_STATE.STAGE_WARP || to === GAME_STATE.VICTORY) {
      if (!victoryCued) {
        victoryCued = true;
        onVictoryCue();
      }
      onVictorySwap(to);
      if (to === GAME_STATE.VICTORY) resetVisuals(true);
    } else {
      resetVisuals(true);
    }
  }

  function handleDyingDetonateExit(to) {
    state.timeScale = 1;
    emitExposure(0);
    if (to === GAME_STATE.GAME_OVER) {
      emitDesaturate(0.56);
      onDeathEnd();
    } else {
      resetVisuals(true);
    }
  }

  const EXIT_HOOKS = {
    [GAME_STATE.STAGE_INTRO]: () => {
      emitVeil('#ffffff', 0);
    },
    [GAME_STATE.BOSS_APPROACH]: (to) => {
      if (to !== GAME_STATE.BOSS_REVEAL) resetVisuals(true);
    },
    [GAME_STATE.BOSS_REVEAL]: (to) => {
      state.bossRevealT = 1;
      emitFogNear(95);
      emitExposure(0);
      if (to === GAME_STATE.BOSS_COMBAT) onBossArm();
      else resetVisuals(true);
    },
    [GAME_STATE.BOSS_DEFEATED]: handleBossDefeatedExit,
    [GAME_STATE.STAGE_WARP]: () => {
      emitVeil('#ffffff', 0);
      emitExposure(0);
      emitBanner(false);
      state.warpLinesBoost = 0;
    },
    [GAME_STATE.DYING_DIVE]: (to) => {
      if (to !== GAME_STATE.DYING_DETONATE) resetVisuals(true);
    },
    [GAME_STATE.DYING_DETONATE]: handleDyingDetonateExit,
  };

  function onEnterState(to) {
    ENTER_HOOKS[to]?.();
  }

  function onExitState(from, to) {
    EXIT_HOOKS[from]?.(to);
  }

  function stepStageIntro(t) {
    const dur = FSM_DURATIONS[GAME_STATE.STAGE_INTRO];
    emitVeil('#050a12', 0.85 * (1 - easeInOutCubic(clamp(t / dur, 0, 1))));
    if (t >= dur) fsm.dispatch(GAME_EVENT.INTRO_COMPLETE);
  }

  function stepBossApproach(t, dt) {
    const dur = FSM_DURATIONS[GAME_STATE.BOSS_APPROACH];
    const u = clamp(t / dur, 0, 1);
    if (!state.bossApproachActive) {
      state.worldSpeed = lerp(state.worldSpeed, 58, 1 - Math.exp(-3.5 * dt));
    }
    emitFogNear(lerp(95, state.bossApproachActive ? 76 : 64, easeInOutCubic(u)));
    emitExposure(0.12 * u);
    if (t >= dur) fsm.dispatch(GAME_EVENT.APPROACH_COMPLETE);
  }

  function stepBossReveal(t) {
    const dur = FSM_DURATIONS[GAME_STATE.BOSS_REVEAL];
    state.bossRevealT = clamp(t / BOSS_REVEAL_BRAKE_DUR, 0, 1);
    const fogU = clamp(t / dur, 0, 1);
    emitFogNear(lerp(state.bossApproachActive ? 76 : 64, 95, easeInOutCubic(fogU)));
    emitExposure(0.12 * (1 - fogU));
    if (t >= dur) fsm.dispatch(GAME_EVENT.BOSS_ARMED);
  }

  function stepBossDefeated(t) {
    if (t >= 1.7 && t < 2.3) state.timeScale = lerp(1.0, 0.55, clamp((t - 1.7) / 0.6, 0, 1));
    if (t >= 2.3 && !victoryCued) {
      victoryCued = true;
      onVictoryCue();
    }
    if (t >= 2.3) {
      const u = clamp((t - 2.3) / 0.5, 0, 1);
      emitVeil('#ffffff', easeInOutCubic(u));
      emitExposure(0.45 * u);
    }
    if (t >= FSM_DURATIONS[GAME_STATE.BOSS_DEFEATED]) {
      fsm.dispatch(hasNextStage() ? GAME_EVENT.BOSS_SUNK_NEXT_STAGE : GAME_EVENT.BOSS_SUNK_FINAL);
    }
  }

  function stepStageWarp(t) {
    const dur = FSM_DURATIONS[GAME_STATE.STAGE_WARP];
    const u = clamp(t / dur, 0, 1);
    emitVeil('#ffffff', 1 - easeInOutCubic(u));
    emitExposure(0.45 * (1 - u));
    state.warpLinesBoost = 1 - u;
    if (t >= dur) fsm.dispatch(GAME_EVENT.WARP_COMPLETE);
  }

  function stepDyingDive(t, dt) {
    const hitFloor = stepDeathDiveKinematics(t, dt);
    if (t >= FSM_DURATIONS[GAME_STATE.DYING_DIVE] || hitFloor) {
      fsm.dispatch(GAME_EVENT.DEATH_IMPACT);
    }
  }

  function stepDyingDetonate(t, dt) {
    const dur = FSM_DURATIONS[GAME_STATE.DYING_DETONATE];
    const postU = clamp(t / dur, 0, 1);
    state.worldSpeed = lerp(state.worldSpeed, 18, 1 - Math.exp(-2.5 * dt));
    state.timeScale = lerp(0.65, 0.9, postU);
    emitExposure(0.38 * (1 - easeInOutCubic(postU)));
    emitDesaturate(lerp(0.28, 0.56, easeInOutCubic(postU)));
    if (t >= dur) fsm.dispatch(GAME_EVENT.DEATH_COMPLETE);
  }

  const STEPPERS = {
    [GAME_STATE.STAGE_INTRO]: stepStageIntro,
    [GAME_STATE.BOSS_APPROACH]: stepBossApproach,
    [GAME_STATE.BOSS_REVEAL]: stepBossReveal,
    [GAME_STATE.BOSS_DEFEATED]: stepBossDefeated,
    [GAME_STATE.STAGE_WARP]: stepStageWarp,
    [GAME_STATE.DYING_DIVE]: stepDyingDive,
    [GAME_STATE.DYING_DETONATE]: stepDyingDetonate,
  };

  function update(dt) {
    const cur = fsm.getState();
    const stepper = STEPPERS[cur];
    if (!stepper) return;
    stepper(fsm.getStateTime(), dt);
  }

  function skip() {
    let guard = 0;
    while (getStateCaps(fsm.getState()).isTransition && guard < 4) {
      guard++;
      const ok = fsm.dispatch(GAME_EVENT.SKIP_TRANSITION, { hasNextStage: hasNextStage() });
      if (!ok) break;
    }
  }

  return {
    onEnterState,
    onExitState,
    update,
    skip,
    cancel: () => resetVisuals(true),
    isActive: () => getStateCaps(fsm.getState()).isTransition,
  };
}
