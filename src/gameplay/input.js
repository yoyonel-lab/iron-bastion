import { blurActiveControl } from '../core/settings.js';
import { NOOP_HAPTICS } from '../input/haptics.js';
import {
  triggerBarrelRoll,
  releaseHomingLock,
  photoNextTarget,
  photoResetView,
  photoToggleUi,
} from '../input/actions.js';

const START_BTNS = ['btn-play', 'btn-start-level2', 'btn-start-boss', 'btn-start-boss2'];

function cycleStartFocus(dir) {
  const btns = START_BTNS.map((id) => document.getElementById(id)).filter(Boolean);
  if (btns.length === 0) return;
  const idx = btns.indexOf(document.activeElement);
  const next = idx === -1 ? 0 : (idx + dir + btns.length) % btns.length;
  btns[next].focus();
}

const START_SHORTCUTS = {
  Digit1: false,
  Numpad1: false,
  Digit2: { startLevel: 2 },
  Numpad2: { startLevel: 2 },
  Digit3: true,
  Numpad3: true,
  Digit4: { startLevel: 2, jumpToBoss: true },
  Numpad4: { startLevel: 2, jumpToBoss: true },
};

function handleStartScreenKey(e, sim) {
  if (e.code in START_SHORTCUTS) {
    blurActiveControl();
    sim.startMission(START_SHORTCUTS[e.code]);
    return true;
  }
  const focusDir =
    e.code === 'ArrowRight' || e.code === 'ArrowDown'
      ? 1
      : e.code === 'ArrowLeft' || e.code === 'ArrowUp'
        ? -1
        : 0;
  if (focusDir !== 0) {
    e.preventDefault();
    cycleStartFocus(focusDir);
    return true;
  }
  if (e.code === 'Enter' || e.code === 'Space') {
    if (START_BTNS.includes(document.activeElement?.id)) return true;
    e.preventDefault();
    blurActiveControl();
    sim.startMission(false);
    return true;
  }
  return false;
}

function handleMenuKey(e, state, sim) {
  if (!state.started) return handleStartScreenKey(e, sim);
  if (state.ended && (e.code === 'Enter' || e.code === 'Space' || e.code === 'KeyR')) {
    e.preventDefault();
    blurActiveControl();
    sim.startMission(false);
    return true;
  }
  return false;
}

function handleEscapeKey(state, photo, ui) {
  if (ui.isSettingsOpen?.()) {
    ui.toggleSettings(false);
    return true;
  }
  if (ui.isProfilerOpen?.()) {
    ui.toggleProfiler(false);
    return true;
  }
  if (state.simPaused) {
    photo.togglePhotoMode();
    return true;
  }
  return false;
}

function handlePhotoKey(e, state, photo, sound) {
  if (!state.simPaused) return false;
  if (e.code === 'Tab') {
    e.preventDefault();
    photoNextTarget(state, photo, sound);
    return true;
  }
  if (e.code === 'KeyH') {
    photoToggleUi(state);
    return true;
  }
  if (e.code === 'KeyR') {
    photoResetView(photo, sound);
    return true;
  }
  return false;
}

function handleGlobalShortcut(e, state, sound, photo, ui) {
  if (e.code === 'Escape') {
    return handleEscapeKey(state, photo, ui);
  }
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
  if (e.code === 'KeyV') {
    const on = sound.toggleMute();
    document.getElementById('sfx-pill').textContent = on ? 'SFX: ON' : 'SFX: OFF';
    return true;
  }
  if (e.code === 'KeyP') {
    sound.playUiClick(760);
    photo.togglePhotoMode();
    return true;
  }
  return false;
}

function handleCombatKey(e, ctx) {
  const { state, kin, sound, sim, haptics } = ctx;
  if (!state.started || state.ended || state.simPaused) return;
  if (e.code === 'KeyQ' || e.code === 'KeyE') {
    triggerBarrelRoll(e.code, state, kin, sound, haptics);
  } else if (e.code === 'KeyB' && e.shiftKey) {
    sim.enterPhase2Boss();
  } else if ((e.code === 'KeyB' && !e.shiftKey) || e.code === 'KeyL') {
    sim.triggerNovaBomb();
  } else if (e.code === 'KeyJ' || e.code === 'KeyF') {
    state.fireHeld = true;
  } else if (e.code === 'KeyK' || e.code === 'KeyG') {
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
  const btnLvl2 = document.getElementById('btn-start-level2');
  if (btnLvl2) {
    btnLvl2.addEventListener('click', () => {
      blurActiveControl();
      sim.startMission({ startLevel: 2 });
    });
  }
  const btnBoss2 = document.getElementById('btn-start-boss2');
  if (btnBoss2) {
    btnBoss2.addEventListener('click', () => {
      blurActiveControl();
      sim.startMission({ startLevel: 2, jumpToBoss: true });
    });
  }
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
export function bindInputHandlers({ state, kin, keys, renderer, sound, sim, photo, ui, haptics = NOOP_HAPTICS }) {
  const ctx = { state, kin, sound, sim, haptics };

  window.addEventListener('keydown', (e) => {
    keys.add(e.code);
    if (handleGlobalShortcut(e, state, sound, photo, ui)) return;
    if (ui.isSettingsOpen?.()) return;
    if (handleMenuKey(e, state, sim)) return;
    if (handlePhotoKey(e, state, photo, sound)) return;
    handleCombatKey(e, ctx);
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if ((e.code === 'KeyJ' || e.code === 'KeyF') && !keys.has('KeyJ') && !keys.has('KeyF')) {
      state.fireHeld = false;
      state.fireHoldTime = 0;
    } else if ((e.code === 'KeyK' || e.code === 'KeyG') && !keys.has('KeyK') && !keys.has('KeyG')) {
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
}
