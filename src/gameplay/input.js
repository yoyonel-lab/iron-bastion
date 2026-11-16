import { blurActiveControl } from '../core/settings.js';

/** Binds keyboard, pointer, Photo Mode, Profiler (F2), Settings (F3), and HUD pill controls. */
export function bindInputHandlers({
  state,
  kin,
  keys,
  renderer,
  sound,
  sim,
  photo,
  ui,
  postfx,
}) {
  window.addEventListener('keydown', (e) => {
    keys.add(e.code);
    if (e.code === 'F2') {
      e.preventDefault();
      ui.toggleProfiler();
    } else if (e.code === 'F3') {
      e.preventDefault();
      ui.toggleSettings();
    } else if (e.code === 'KeyM') {
      state.mouseAim = !state.mouseAim;
      document.getElementById('input-mode-pill').textContent = state.mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD';
    } else if (e.code === 'KeyN') {
      const on = sound.toggleBgm();
      document.getElementById('bgm-pill').textContent = on ? 'BGM: ON' : 'BGM: OFF';
    } else if (e.code === 'KeyP') {
      photo.togglePhotoMode();
    } else if (e.code === 'Tab' && state.simPaused) {
      e.preventDefault();
      state.photoTargetIndex++;
      photo.focusPhotoSubject(true);
    } else if (e.code === 'KeyH' && state.simPaused) {
      state.photoUiHidden = !state.photoUiHidden;
      document.getElementById('hud').classList.toggle('chrome-hidden', state.photoUiHidden);
    } else if (e.code === 'KeyR' && state.simPaused) {
      photo.focusPhotoSubject(true);
    } else if ((e.code === 'KeyQ' || e.code === 'KeyE') && !state.simPaused && state.started && !state.ended) {
      if (state.rollTimer <= 0 && state.rollCooldown <= 0) {
        state.rollDir = e.code === 'KeyQ' ? 1 : -1;
        state.rollTimer = 0.42;
        state.rollCooldown = 0.14;
        kin.shipVel.x += -state.rollDir * 14.5;
        sound.playBarrelRoll();
      }
    } else if (e.code === 'KeyB' && e.shiftKey && state.started && !state.ended) {
      sim.enterPhase2Boss();
    } else if (e.code === 'KeyB' && !e.shiftKey) {
      sim.triggerNovaBomb();
    } else if (e.code === 'KeyJ') {
      state.fireHeld = true;
    } else if (e.code === 'KeyK') {
      state.rmbHeld = true;
    }
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (e.code === 'KeyJ') {
      state.fireHeld = false;
      state.fireHoldTime = 0;
    } else if (e.code === 'KeyK') {
      if (state.lockedTarget) sim.spawnHomingBolt(state.lockedTarget);
      state.rmbHeld = false;
      state.rmbHoldTime = 0;
      state.lockedTarget = null;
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
      if (state.rmbHoldTime >= 0.22 && state.lockedTarget) {
        sim.spawnHomingBolt(state.lockedTarget);
      } else if (state.rmbHoldTime < 0.22) {
        sim.triggerNovaBomb();
      }
      state.rmbHeld = false;
      state.rmbHoldTime = 0;
      state.lockedTarget = null;
    }
  });

  window.addEventListener('contextmenu', (e) => e.preventDefault());

  document.getElementById('btn-play').addEventListener('click', () => { blurActiveControl(); sim.startMission(false); });
  document.getElementById('btn-start-boss').addEventListener('click', () => { blurActiveControl(); sim.startMission(true); });
  document.getElementById('btn-replay').addEventListener('click', () => { blurActiveControl(); sim.startMission(false); });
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

  window.addEventListener('resize', postfx.resizeRenderer);
}
