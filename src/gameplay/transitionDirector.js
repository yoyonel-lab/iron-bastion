import * as THREE from 'three';
import { clamp, easeInOutCubic, lerp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';

const _zAxis = new THREE.Vector3(0, 0, 1);

const SEQ_DURATIONS = {
  bossApproach: 5.5,
  bossVictory: 4.6,
  playerDeath: 1.8,
  missionIntro: 0.55,
};

/**
 * Pause-safe, zero-allocation narrative beat sequencer driven by fixed physics ticks.
 * Emits PostFX & overlay state changes through the simulation outbox without touching DOM.
 */
export function createTransitionDirector({
  state,
  kin,
  outbox = null,
  onBossApproachStart = () => {},
  onBossSpawn = () => {},
  onBossArm = () => {},
  onVictoryCue = () => {},
  onVictorySwap = () => {},
  onDeathEnd = () => {},
  onExposurePulse = () => {},
  onFogNear = () => {},
}) {
  const flags = {
    started: false,
    spawned: false,
    armed: false,
    cued: false,
    swapped: false,
    deathDone: false,
  };

  function emitExposure(delta) {
    if (outbox) outbox.emit(SIM_EVENT.EXPOSURE_PULSE, delta);
    else onExposurePulse(delta);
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

  function resetFlags() {
    flags.started = false;
    flags.spawned = false;
    flags.armed = false;
    flags.cued = false;
    flags.swapped = false;
    flags.deathDone = false;
  }

  function stepBossApproach(t, dt) {
    if (!flags.started) {
      flags.started = true;
      onBossApproachStart();
    }
    if (t < 2.2) {
      const u = clamp(t / 2.2, 0, 1);
      state.worldSpeed = lerp(state.worldSpeed, 58, 1 - Math.exp(-3.5 * dt));
      emitFogNear(lerp(95, 64, easeInOutCubic(u)));
      emitExposure(0.12 * u);
    }
    if (t >= 2.2 && !flags.spawned) {
      flags.spawned = true;
      state.bossRevealT = 0;
      state.cinematicCam = 'ORBIT_BOSS';
      onBossSpawn();
    }
    if (t >= 2.2 && t < 4.5) {
      const u = clamp((t - 2.2) / 2.0, 0, 1);
      state.bossRevealT = u;
      const fogU = clamp((t - 2.2) / 2.3, 0, 1);
      emitFogNear(lerp(64, 95, easeInOutCubic(fogU)));
      emitExposure(0.12 * (1 - fogU));
    }
    if (t >= 4.5 && !flags.armed) {
      flags.armed = true;
      state.bossRevealT = 1;
      state.cinematicCam = 'CHASE';
      emitFogNear(95);
      emitExposure(0);
      onBossArm();
    }
  }

  function triggerVictorySwap() {
    flags.swapped = true;
    state.timeScale = 1;
    onVictorySwap();
    if (state.ended) return;
    const title = state.level === 3 ? 'SECTOR 03 // GUIANA AMAZON' : 'SECTOR 02 // RED CANYON';
    emitBanner(true, 'SECTOR CLEARED // WARP ENTRY', title);
    state.warpLinesBoost = 1;
  }

  function stepBossVictory(t) {
    if (t >= 1.7 && t < 2.3) state.timeScale = lerp(1.0, 0.55, clamp((t - 1.7) / 0.6, 0, 1));
    if (t >= 2.3 && !flags.cued) {
      flags.cued = true;
      onVictoryCue();
    }
    if (t >= 2.3 && t < 2.8) {
      const u = clamp((t - 2.3) / 0.5, 0, 1);
      emitVeil('#ffffff', easeInOutCubic(u));
      emitExposure(0.45 * u);
      return;
    }
    if (t < 2.8) return;
    if (!flags.swapped) triggerVictorySwap();
    const u = clamp((t - 2.8) / 1.8, 0, 1);
    emitVeil('#ffffff', state.ended ? 0 : 1 - easeInOutCubic(u));
    emitExposure(0.45 * (1 - u));
    state.warpLinesBoost = state.ended ? 0 : 1 - u;
  }

  function stepPlayerDeath(t, dt) {
    if (t < 1.4) {
      state.timeScale = 0.35;
      kin.rollAngle += dt * 7.5;
      kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);
      emitVeil('#050a12', clamp(t / 1.4, 0, 1) * 0.72);
    }
    if (t >= 1.4 && !flags.deathDone) {
      flags.deathDone = true;
      state.timeScale = 1;
      onDeathEnd();
    }
    if (t >= 1.4) {
      const u = clamp((t - 1.4) / 0.4, 0, 1);
      emitVeil('#050a12', 0.72 * (1 - u));
    }
  }

  function stepMissionIntro(t) {
    const u = clamp(t / SEQ_DURATIONS.missionIntro, 0, 1);
    emitVeil('#050a12', 0.85 * (1 - easeInOutCubic(u)));
  }

  function finishCurrent() {
    const seqId = state.transition.seqId;
    if (seqId === 'bossApproach') stepBossApproach(SEQ_DURATIONS.bossApproach, 0.016);
    else if (seqId === 'bossVictory') stepBossVictory(SEQ_DURATIONS.bossVictory, 0.016);
    else if (seqId === 'playerDeath') stepPlayerDeath(SEQ_DURATIONS.playerDeath, 0.016);

    state.transition.active = false;
    state.transition.seqId = null;
    state.transition.t = 0;
    state.transition.dur = 0;
    state.cinematicCam = 'CHASE';
    state.timeScale = 1;
    state.bossRevealT = 1;
    state.warpLinesBoost = 0;
    emitVeil('#ffffff', 0);
    emitBanner(false);
    emitExposure(0);
    emitFogNear(95);
    resetFlags();
  }

  function start(seqId) {
    const dur = SEQ_DURATIONS[seqId];
    if (!dur) return;
    if (state.transition.active) finishCurrent();
    resetFlags();
    state.transition.active = true;
    state.transition.seqId = seqId;
    state.transition.t = 0;
    state.transition.dur = dur;
    update(0);
  }

  function update(dt) {
    if (!state.transition.active) return;
    state.transition.t += dt;
    const t = state.transition.t;
    const seqId = state.transition.seqId;
    if (seqId === 'bossApproach') stepBossApproach(t, dt);
    else if (seqId === 'bossVictory') stepBossVictory(t, dt);
    else if (seqId === 'playerDeath') stepPlayerDeath(t, dt);
    else if (seqId === 'missionIntro') stepMissionIntro(t);
    if (t >= state.transition.dur) finishCurrent();
  }

  function cancel() {
    if (!state.transition.active) {
      emitVeil('#ffffff', 0);
      emitBanner(false);
      return;
    }
    state.transition.active = false;
    state.transition.seqId = null;
    state.transition.t = 0;
    state.transition.dur = 0;
    state.cinematicCam = 'CHASE';
    state.timeScale = 1;
    state.bossRevealT = 1;
    state.warpLinesBoost = 0;
    emitVeil('#ffffff', 0);
    emitBanner(false);
    emitExposure(0);
    emitFogNear(95);
    resetFlags();
  }

  return {
    start,
    update,
    skip: () => {
      if (state.transition.active) finishCurrent();
    },
    cancel,
    isActive: () => state.transition.active,
  };
}
