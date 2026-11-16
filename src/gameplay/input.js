import { blurActiveControl } from '../core/settings.js';

function releaseHomingLock(state, sim) {
  const tgt = state.lockedTarget;
  if (tgt && tgt.alive && (tgt.genId || 0) === state.lockedTargetGen) {
    sim.spawnHomingBolt(tgt);
  }
  state.rmbHeld = false;
  state.rmbHoldTime = 0;
  state.lockedTarget = null;
  state.lockedTargetGen = 0;
}

function triggerBarrelRoll(code, state, kin, sound) {
  if (state.simPaused || !state.started || state.ended) return;
  if (state.rollTimer > 0 || state.rollCooldown > 0) return;
  state.rollDir = code === 'KeyQ' ? 1 : -1;
  state.rollTimer = 0.42;
  state.rollCooldown = 0.14;
  kin.shipVel.x += -state.rollDir * 14.5;
  sound.playBarrelRoll();
}

function handlePhotoKey(e, state, photo, sound) {
  if (!state.simPaused) return false;
  if (e.code === 'Tab') {
    e.preventDefault();
    state.photoTargetIndex++;
    sound.playUiClick(980);
    photo.focusPhotoSubject(true);
    return true;
  }
  if (e.code === 'KeyH') {
    state.photoUiHidden = !state.photoUiHidden;
    document.getElementById('hud').classList.toggle('chrome-hidden', state.photoUiHidden);
    return true;
  }
  if (e.code === 'KeyR') {
    sound.playUiClick(820);
    photo.focusPhotoSubject(true);
    return true;
  }
  return false;
}

function handleGlobalShortcut(e, state, sound, photo, ui) {
  if (e.code === 'F2') {
    e.preventDefault();
    ui.toggleProfiler();
    return true;
  }
  if (e.code === 'F3') {
    e.preventDefault();
    ui.toggleSettings();
    return true;
  }
  if (e.code === 'KeyM') {
    state.mouseAim = !state.mouseAim;
    document.getElementById('input-mode-pill').textContent = state.mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD';
    return true;
  }
  if (e.code === 'KeyN') {
    const on = sound.toggleBgm();
    document.getElementById('bgm-pill').textContent = on ? 'BGM: ON' : 'BGM: OFF';
    return true;
  }
  if (e.code === 'KeyP') {
    sound.playUiClick(760);
    photo.togglePhotoMode();
    return true;
  }
  return false;
}

function handleCombatKey(e, state, kin, sound, sim) {
  if (e.code === 'KeyQ' || e.code === 'KeyE') {
    triggerBarrelRoll(e.code, state, kin, sound);
  } else if (e.code === 'KeyB' && e.shiftKey && state.started && !state.ended) {
    sim.enterPhase2Boss();
  } else if (e.code === 'KeyB' && !e.shiftKey) {
    sim.triggerNovaBomb();
  } else if (e.code === 'KeyJ') {
    state.fireHeld = true;
  } else if (e.code === 'KeyK') {
    state.rmbHeld = true;
  }
}

function bindButtonControls(state, sound, sim) {
  document.getElementById('btn-play').addEventListener('click', () => {
    blurActiveControl();
    sim.startMission(false);
  });
  document.getElementById('btn-start-boss').addEventListener('click', () => {
    blurActiveControl();
    sim.startMission(true);
  });
  document.getElementById('btn-replay').addEventListener('click', () => {
    blurActiveControl();
    sim.startMission(false);
  });
  document.getElementById('input-mode-pill').addEventListener('click', () => {
    state.mouseAim = !state.mouseAim;
    document.getElementById('input-mode-pill').textContent = state.mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD';
    blurActiveControl();
  });
  document.getElementById('bgm-pill').addEventListener('click', () => {
    const on = sound.toggleBgm();
    document.getElementById('bgm-pill').textContent = on ? 'BGM: ON' : 'BGM: OFF';
    blurActiveControl();
  });
  document.getElementById('sfx-pill').addEventListener('click', () => {
    const on = sound.toggleMute();
    document.getElementById('sfx-pill').textContent = on ? 'SFX: ON' : 'SFX: OFF';
    blurActiveControl();
  });
}

/** Binds keyboard, pointer, Photo Mode, Profiler (F2), Settings (F3), and HUD pill controls. */
export function bindInputHandlers({ state, kin, keys, renderer, sound, sim, photo, ui, postfx }) {
  window.addEventListener('keydown', (e) => {
    keys.add(e.code);
    if (handleGlobalShortcut(e, state, sound, photo, ui)) return;
    if (handlePhotoKey(e, state, photo, sound)) return;
    handleCombatKey(e, state, kin, sound, sim);
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (e.code === 'KeyJ') {
      state.fireHeld = false;
      state.fireHoldTime = 0;
    } else if (e.code === 'KeyK') {
      releaseHomingLock(state, sim);
    }
  });

  window.addEventListener('mousemove', (e) => {
    state.mouseX = (e.clientX / window.innerWidth) * 2 - 1;
    state.mouseY = -((e.clientY / window.innerHeight) * 2 - 1);
  });

  renderer.domElement.addEventListener('mousedown', (e) => {
    if (state.simPaused || !state.started || state.ended) return;
    sound.init();
    blurActiveControl();
    if (e.button === 0) state.fireHeld = true;
    else if (e.button === 2) {
      state.rmbHeld = true;
      state.rmbHoldTime = 0;
    } else if (e.button === 1) {
      e.preventDefault();
      sim.triggerNovaBomb();
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) {
      state.fireHeld = false;
      state.fireHoldTime = 0;
    } else if (e.button === 2 && state.rmbHeld) {
      if (state.rmbHoldTime >= 0.22) releaseHomingLock(state, sim);
      else {
        sim.triggerNovaBomb();
        state.rmbHeld = false;
        state.rmbHoldTime = 0;
        state.lockedTarget = null;
        state.lockedTargetGen = 0;
      }
    }
  });

  window.addEventListener('contextmenu', (e) => e.preventDefault());
  bindButtonControls(state, sound, sim);
  window.addEventListener('resize', postfx.resizeRenderer);
}
