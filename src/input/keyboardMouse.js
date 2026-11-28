import { blurActiveControl } from '../core/settings.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { NOOP_HAPTICS } from '../input/haptics.js';
import {
  pressBankButton,
  releaseHomingLock,
  photoNextTarget,
  photoResetView,
  photoToggleUi,
} from '../input/actions.js';

export const START_BTNS = [
  'btn-play',
  'btn-start-level1',
  'btn-start-level2',
  'btn-start-level3',
  'btn-start-boss2',
  'btn-start-boss3',
  'btn-start-boss',
];

export const END_BTNS = ['btn-retry-sector', 'btn-replay', 'btn-mission-select', 'btn-next-sector'];
export const PAUSE_BTNS = ['btn-pause-resume', 'btn-pause-restart', 'btn-pause-abort', 'btn-pause-fullscreen'];

function isFocusableVisible(el) {
  if (!el || el.style?.display === 'none') return false;
  return !el.classList?.contains?.('is-hidden');
}

function cycleButtonFocus(ids, dir) {
  const btns = ids.map((id) => document.getElementById(id)).filter(isFocusableVisible);
  if (btns.length === 0) return;
  const idx = btns.indexOf(document.activeElement);
  const next = idx === -1 ? 0 : (idx + dir + btns.length) % btns.length;
  btns[next].focus();
}

export function cycleStartFocus(dir) {
  cycleButtonFocus(START_BTNS, dir);
}

export function cycleEndFocus(dir) {
  cycleButtonFocus(END_BTNS, dir);
}

export function cyclePauseFocus(dir) {
  cycleButtonFocus(PAUSE_BTNS, dir);
}

const START_SHORTCUTS = {
  Digit1: false,
  Numpad1: false,
  Digit2: { startLevel: 2 },
  Numpad2: { startLevel: 2 },
  Digit3: { startLevel: 3 },
  Numpad3: { startLevel: 3 },
  Digit4: { startLevel: 2, jumpToBoss: true },
  Numpad4: { startLevel: 2, jumpToBoss: true },
  Digit5: { startLevel: 3, jumpToBoss: true },
  Numpad5: { startLevel: 3, jumpToBoss: true },
  Digit6: true,
  Numpad6: true,
};

function handleStartScreenKey(e, sim, ui) {
  if (e.code in START_SHORTCUTS) {
    blurActiveControl();
    sim.startMission(START_SHORTCUTS[e.code]);
    return true;
  }
  if (ui?.handleStartNavKey?.(e)) return true;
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
    const activeEl = document.activeElement;
    if (activeEl && START_BTNS.includes(activeEl.id)) {
      if (typeof activeEl.click === 'function') {
        e.preventDefault();
        activeEl.click();
      }
      return true;
    }
    e.preventDefault();
    blurActiveControl();
    sim.startMission(ui?.getSelectedMissionOpts?.() ?? false);
    return true;
  }
  return false;
}

function resolveArrowDir(code) {
  if (code === 'ArrowRight' || code === 'ArrowDown') return 1;
  if (code === 'ArrowLeft' || code === 'ArrowUp') return -1;
  return 0;
}

function triggerPrimaryEndAction(cur, sim) {
  blurActiveControl();
  if (cur === GAME_STATE.GAME_OVER) sim.retrySector?.();
  else sim.startMission(false);
}

function handleEndScreenKey(e, cur, sim) {
  if (e.code === 'Tab') {
    e.preventDefault();
    cycleEndFocus(e.shiftKey ? -1 : 1);
    return true;
  }
  const focusDir = resolveArrowDir(e.code);
  if (focusDir !== 0) {
    e.preventDefault();
    cycleEndFocus(focusDir);
    return true;
  }
  if (e.code === 'Enter' || e.code === 'Space') {
    const activeEl = document.activeElement;
    if (activeEl && END_BTNS.includes(activeEl.id) && isFocusableVisible(activeEl)) {
      if (typeof activeEl.click === 'function') {
        e.preventDefault();
        activeEl.click();
      }
      return true;
    }
    e.preventDefault();
    triggerPrimaryEndAction(cur, sim);
    return true;
  }
  if (e.code === 'KeyR') {
    e.preventDefault();
    triggerPrimaryEndAction(cur, sim);
    return true;
  }
  return false;
}

function handleMenuKey(e, state, sim, ui) {
  const cur = state.fsm.current;
  if (cur === GAME_STATE.TITLE || state.attractMode) return handleStartScreenKey(e, sim, ui);
  if (cur === GAME_STATE.DYING_DIVE || cur === GAME_STATE.DYING_DETONATE) return true;
  if (cur === GAME_STATE.GAME_OVER || cur === GAME_STATE.VICTORY) {
    if (state.endScreenGuardTimer > 0) return true;
    return handleEndScreenKey(e, cur, sim);
  }
  return false;
}

function handleEscapeKey(state, photo, ui) {
  if (ui.isGiInspectorOpen?.()) {
    ui.toggleGiInspector?.(false);
    return true;
  }
  if (ui.isShadowInspectorOpen?.()) {
    ui.toggleShadowInspector?.(false);
    return true;
  }
  if (ui.isSettingsOpen?.() || ui.isPauseOpen?.()) {
    ui.toggleSettings(false);
    return true;
  }
  if (ui.isProfilerOpen?.()) {
    ui.toggleProfiler(false);
    return true;
  }
  if (state.fsm.current === GAME_STATE.PAUSED_PHOTO) {
    photo.togglePhotoMode();
    return true;
  }
  const caps = getStateCaps(state.fsm.current);
  if (ui.togglePause && caps.started && !caps.ended && !state.attractMode) {
    ui.togglePause(true);
    return true;
  }
  if (ui.dismissComms?.()) {
    return true;
  }
  return false;
}

function handlePhotoKey(e, state, photo, sound) {
  if (state.fsm.current !== GAME_STATE.PAUSED_PHOTO) return false;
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

const UI_FKEY_METHOD = {
  F2: 'toggleProfiler',
  F3: 'toggleSettings',
  F4: 'toggleSt4dDebug',
  F5: 'toggleAnalysis',
  F6: 'toggleShadowInspector',
  F7: 'toggleGiInspector',
};

const SHADOW_INSPECTOR_KEYS = new Set(['Space', 'BracketLeft', 'BracketRight', 'Comma', 'Period']);

function setPillText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function handleToggleShortcut(code, state, sound, ui) {
  if (code === 'KeyM') {
    state.mouseAim = !state.mouseAim;
    setPillText('input-mode-pill', state.mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD');
  } else if (code === 'KeyN') {
    setPillText('bgm-pill', sound.toggleBgm() ? 'BGM: ON' : 'BGM: OFF');
  } else if (code === 'KeyV') {
    setPillText('sfx-pill', sound.toggleMute() ? 'SFX: ON' : 'SFX: OFF');
  } else {
    return false;
  }
  ui?.syncStartScreen?.();
  return true;
}

function handleGlobalShortcut(e, state, sound, photo, ui) {
  if (ui.handleDialogKeydown?.(e)) return true;
  if (e.code === 'Escape') return handleEscapeKey(state, photo, ui);
  const fnKeyMethod = UI_FKEY_METHOD[e.code];
  if (fnKeyMethod) {
    e.preventDefault();
    ui[fnKeyMethod]?.();
    return true;
  }
  if (ui.isSettingsOpen?.() || ui.isPauseOpen?.()) return false;
  if (handleToggleShortcut(e.code, state, sound, ui)) return true;
  if (e.code === 'KeyP') {
    sound.playUiClick(760);
    photo.togglePhotoMode();
    return true;
  }
  return false;
}

function handleCombatKey(e, ctx, isFreshPress = true) {
  const { state, kin, sound, sim, haptics } = ctx;
  const caps = getStateCaps(state.fsm.current);
  if (!caps.started || caps.ended || caps.simFrozen || state.attractMode) return;
  if (caps.canSkipTransition && e.code === 'Space') {
    sim.skipTransition?.();
    return;
  }
  if (e.code === 'KeyQ' || e.code === 'KeyE') {
    if (isFreshPress) pressBankButton(e.code, state, kin, sound, haptics);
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

const START_BTN_OPTIONS = [
  ['btn-play', false],
  ['btn-start-level1', false],
  ['btn-start-boss', true],
  ['btn-start-level2', { startLevel: 2 }],
  ['btn-start-boss2', { startLevel: 2, jumpToBoss: true }],
  ['btn-start-level3', { startLevel: 3 }],
  ['btn-start-boss3', { startLevel: 3, jumpToBoss: true }],
  ['btn-replay', false],
];

function bindButtonControls(state, sound, sim, ui) {
  for (const [id, opts] of START_BTN_OPTIONS) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener('click', () => {
      blurActiveControl();
      const launchOpts = id === 'btn-play' ? (ui?.getSelectedMissionOpts?.() ?? opts) : opts;
      sim.startMission(launchOpts);
    });
  }
  const st4dBtn = document.getElementById('btn-st4d-debug');
  if (st4dBtn) {
    st4dBtn.addEventListener('click', () => {
      blurActiveControl();
      ui?.toggleSt4dDebug?.();
    });
  }
  const analysisBtn = document.getElementById('btn-analysis');
  if (analysisBtn) {
    analysisBtn.addEventListener('click', () => {
      blurActiveControl();
      ui?.toggleAnalysis?.();
    });
  }
  const retryBtn = document.getElementById('btn-retry-sector');
  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      blurActiveControl();
      sim.retrySector?.();
    });
  }
  const missionSelectBtn = document.getElementById('btn-mission-select');
  if (missionSelectBtn) {
    missionSelectBtn.addEventListener('click', () => {
      blurActiveControl();
      ui?.returnToMissionSelect?.();
    });
  }
  const nextSectorBtn = document.getElementById('btn-next-sector');
  if (nextSectorBtn) {
    nextSectorBtn.addEventListener('click', () => {
      blurActiveControl();
      const nextLvl = Number.parseInt(nextSectorBtn.dataset?.nextLevel || '2', 10) || 2;
      sim.startMission({ startLevel: nextLvl });
    });
  }
  const inputModePill = document.getElementById('input-mode-pill');
  if (inputModePill) {
    inputModePill.addEventListener('click', () => {
      state.mouseAim = !state.mouseAim;
      inputModePill.textContent = state.mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD';
      ui?.syncStartScreen?.();
      blurActiveControl();
    });
  }
  const bgmPill = document.getElementById('bgm-pill');
  if (bgmPill) {
    bgmPill.addEventListener('click', () => {
      const on = sound.toggleBgm();
      bgmPill.textContent = on ? 'BGM: ON' : 'BGM: OFF';
      ui?.syncStartScreen?.();
      blurActiveControl();
    });
  }
  const sfxPill = document.getElementById('sfx-pill');
  if (sfxPill) {
    sfxPill.addEventListener('click', () => {
      const on = sound.toggleMute();
      sfxPill.textContent = on ? 'SFX: ON' : 'SFX: OFF';
      ui?.syncStartScreen?.();
      blurActiveControl();
    });
  }
}

function applyKeyboardLabels(doc, isAzerty) {
  const steerEl = doc.getElementById('ctrl-steer-kbd');
  const rollEl = doc.getElementById('ctrl-roll-kbd');
  if (steerEl) steerEl.textContent = isAzerty ? 'ZQSD (AZERTY) / ARROWS' : 'WASD / ZQSD / ARROWS';
  if (rollEl) {
    rollEl.textContent = isAzerty
      ? 'A / E (AZERTY) [Hold / 2\u00d7]'
      : 'Q / E (QWERTY) \u00b7 A / E (AZERTY) [Hold / 2\u00d7]';
  }
}

/** Detects AZERTY layout via Keyboard API or French locale fallback and updates start-screen labels. */
export function syncKeyboardLayoutLabels(doc = globalThis.document, nav = globalThis.navigator) {
  if (!doc?.getElementById) return;
  const kbd = nav?.keyboard;
  if (typeof kbd?.getLayoutMap === 'function') {
    kbd
      .getLayoutMap()
      .then((map) => applyKeyboardLabels(doc, map?.get?.('KeyW') === 'z' || map?.get?.('KeyQ') === 'a'))
      .catch(() => {});
    return;
  }
  if (nav?.language?.toLowerCase().startsWith('fr')) applyKeyboardLabels(doc, true);
}

/** Clears held keyboard and mouse combat inputs on focus/visibility loss. */
export function clearTransientInputs(keys, state) {
  keys.clear();
  state.fireHeld = false;
  state.fireHoldTime = 0;
  state.rmbHeld = false;
  state.rmbHoldTime = 0;
  state.rollBufferTimer = 0;
  state.bankTapTimer = 0;
  state.bankTapDir = 0;
  state.lockedTarget = null;
  state.lockedTargetGen = 0;
  state.mouseX = 0;
  state.mouseY = 0;
}

/** Binds keyboard, pointer, Photo Mode, Profiler (F2), Settings (F3), and HUD pill controls. */
export function bindInputHandlers({ state, kin, keys, renderer, sound, sim, photo, ui, haptics = NOOP_HAPTICS }) {
  const ctx = { state, kin, sound, sim, haptics };
  syncKeyboardLayoutLabels();

  window.addEventListener('keydown', (e) => {
    const wasDown = keys.has(e.code);
    keys.add(e.code);
    if (handleGlobalShortcut(e, state, sound, photo, ui)) return;
    if (ui.isSettingsOpen?.()) return;
    if (ui.isShadowInspectorOpen?.() && SHADOW_INSPECTOR_KEYS.has(e.code)) return;
    if (handleMenuKey(e, state, sim, ui)) return;
    if (handlePhotoKey(e, state, photo, sound)) return;
    handleCombatKey(e, ctx, !e.repeat && !wasDown);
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
    const caps = getStateCaps(state.fsm.current);
    if (
      !caps.started ||
      caps.ended ||
      caps.simFrozen ||
      state.attractMode ||
      state.userPaused ||
      ui.isPauseOpen?.()
    ) {
      return;
    }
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

  window.addEventListener('blur', () => clearTransientInputs(keys, state));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') clearTransientInputs(keys, state);
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  bindButtonControls(state, sound, sim, ui);
}
