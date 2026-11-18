import * as THREE from 'three';
import { clamp, easeInOutCubic, lerp } from '../core/math.js';

const _zAxis = new THREE.Vector3(0, 0, 1);

const SEQ_DURATIONS = {
  bossApproach: 5.5,
  bossVictory: 4.6,
  playerDeath: 1.8,
  missionIntro: 0.55,
};

function setVeilStyle(veilEl, color, opacity) {
  if (!veilEl) return;
  veilEl.style.background = color;
  veilEl.style.opacity = opacity <= 0.002 ? '0' : opacity.toFixed(3);
}

function setBannerVisible(bannerEl, visible, eyebrow = '', title = '') {
  if (!bannerEl) return;
  if (visible) {
    const eb = document.getElementById('sector-eyebrow');
    const tl = document.getElementById('sector-title');
    if (eb && eyebrow) eb.textContent = eyebrow;
    if (tl && title) tl.textContent = title;
    bannerEl.classList.add('active');
  } else {
    bannerEl.classList.remove('active');
  }
}

/**
 * Pause-safe, zero-allocation narrative beat sequencer driven by fixed physics ticks.
 * Ensures geometry swaps, boss warp-in, camera framing, and BGM crossfades happen cleanly
 * without single-frame visual cuts, while keeping skip() idempotent for tests and Space-skip.
 */
export function createTransitionDirector({
  state,
  kin,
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

  function resetFlags() {
    flags.started = false;
    flags.spawned = false;
    flags.armed = false;
    flags.cued = false;
    flags.swapped = false;
    flags.deathDone = false;
  }

  function getDomRefs() {
    return {
      veilEl: typeof document !== 'undefined' ? document.getElementById('transition-veil') : null,
      bannerEl: typeof document !== 'undefined' ? document.getElementById('sector-banner') : null,
    };
  }

  function stepBossApproach(t, dt) {
    if (!flags.started) {
      flags.started = true;
      onBossApproachStart();
    }
    if (t < 2.2) {
      const u = clamp(t / 2.2, 0, 1);
      state.worldSpeed = lerp(state.worldSpeed, 58, 1 - Math.exp(-3.5 * dt));
      onFogNear(lerp(95, 64, easeInOutCubic(u)));
      onExposurePulse(0.12 * u);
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
      onFogNear(lerp(64, 95, easeInOutCubic(fogU)));
      onExposurePulse(0.12 * (1 - fogU));
    }
    if (t >= 4.5 && !flags.armed) {
      flags.armed = true;
      state.bossRevealT = 1;
      state.cinematicCam = 'CHASE';
      onFogNear(95);
      onExposurePulse(0);
      onBossArm();
    }
  }

  function triggerVictorySwap(bannerEl) {
    flags.swapped = true;
    state.timeScale = 1;
    onVictorySwap();
    if (state.ended) return;
    const title = state.level === 3 ? 'SECTOR 03 // GUIANA AMAZON' : 'SECTOR 02 // RED CANYON';
    setBannerVisible(bannerEl, true, 'SECTOR CLEARED // WARP ENTRY', title);
    state.warpLinesBoost = 1;
  }

  function stepBossVictory(t) {
    const { veilEl, bannerEl } = getDomRefs();
    if (t >= 1.7 && t < 2.3) state.timeScale = lerp(1.0, 0.55, clamp((t - 1.7) / 0.6, 0, 1));
    if (t >= 2.3 && !flags.cued) {
      flags.cued = true;
      onVictoryCue();
    }
    if (t >= 2.3 && t < 2.8) {
      const u = clamp((t - 2.3) / 0.5, 0, 1);
      setVeilStyle(veilEl, '#ffffff', easeInOutCubic(u));
      onExposurePulse(0.45 * u);
      return;
    }
    if (t < 2.8) return;
    if (!flags.swapped) triggerVictorySwap(bannerEl);
    const u = clamp((t - 2.8) / 1.8, 0, 1);
    setVeilStyle(veilEl, '#ffffff', state.ended ? 0 : 1 - easeInOutCubic(u));
    onExposurePulse(0.45 * (1 - u));
    state.warpLinesBoost = state.ended ? 0 : 1 - u;
  }

  function stepPlayerDeath(t, dt) {
    const { veilEl } = getDomRefs();
    if (t < 1.4) {
      state.timeScale = 0.35;
      kin.rollAngle += dt * 7.5;
      kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);
      setVeilStyle(veilEl, '#050a12', clamp(t / 1.4, 0, 1) * 0.72);
    }
    if (t >= 1.4 && !flags.deathDone) {
      flags.deathDone = true;
      state.timeScale = 1;
      onDeathEnd();
    }
    if (t >= 1.4) {
      const u = clamp((t - 1.4) / 0.4, 0, 1);
      setVeilStyle(veilEl, '#050a12', 0.72 * (1 - u));
    }
  }

  function stepMissionIntro(t) {
    const { veilEl } = getDomRefs();
    const u = clamp(t / SEQ_DURATIONS.missionIntro, 0, 1);
    setVeilStyle(veilEl, '#050a12', 0.85 * (1 - easeInOutCubic(u)));
  }

  function finishCurrent() {
    const { veilEl, bannerEl } = getDomRefs();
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
    setVeilStyle(veilEl, '#ffffff', 0);
    setBannerVisible(bannerEl, false);
    onExposurePulse(0);
    onFogNear(95);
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
      const { veilEl, bannerEl } = getDomRefs();
      setVeilStyle(veilEl, '#ffffff', 0);
      setBannerVisible(bannerEl, false);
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
    const { veilEl, bannerEl } = getDomRefs();
    setVeilStyle(veilEl, '#ffffff', 0);
    setBannerVisible(bannerEl, false);
    onExposurePulse(0);
    onFogNear(95);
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
