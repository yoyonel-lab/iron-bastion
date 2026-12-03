import { blurActiveControl } from '../core/settings.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { SESSION_STATE } from '../core/sessionFsm.js';
import { CMD } from '../core/commandBus.js';
import { INPUT_SOURCE } from '../core/tickInputQueue.js';
import { NOOP_HAPTICS } from '../input/haptics.js';
import {
  pressBankButton,
  releaseHomingLock,
  photoNextTarget,
  photoResetView,
  photoToggleUi,
} from '../input/actions.js';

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

const FKEY_COMMANDS = Object.freeze({
  F2: [CMD.DEBUG_TOGGLE_PROFILER, 'toggleProfiler'],
  F3: [CMD.SETTINGS_TOGGLE, 'toggleSettings'],
  F4: [CMD.DEBUG_TOGGLE_ST4D, 'toggleSt4dDebug'],
  F5: [CMD.DEBUG_TOGGLE_ANALYSIS, 'toggleAnalysis'],
  F6: [CMD.DEBUG_TOGGLE_SHADOWS, 'toggleShadowInspector'],
  F7: [CMD.DEBUG_TOGGLE_GI, 'toggleGiInspector'],
});

const SHADOW_INSPECTOR_KEYS = new Set(['Space', 'BracketLeft', 'BracketRight', 'Comma', 'Period']);

function dispatchOr(bus, cmd, payload, fallback) {
  if (bus?.hasHandler?.(cmd)) return bus.dispatch(cmd, payload);
  return fallback();
}

function resolveArrowDir(code) {
  if (code === 'ArrowRight' || code === 'ArrowDown') return 1;
  if (code === 'ArrowLeft' || code === 'ArrowUp') return -1;
  return 0;
}

function handleStartScreenKey(e, sim, ui, commandBus) {
  if (e.code in START_SHORTCUTS) {
    blurActiveControl();
    dispatchOr(commandBus, CMD.MISSION_START, START_SHORTCUTS[e.code], () =>
      sim.startMission(START_SHORTCUTS[e.code])
    );
    return true;
  }
  if (dispatchOr(commandBus, CMD.UI_START_NAV_KEY, e, () => ui?.handleStartNavKey?.(e))) return true;
  const focusDir = resolveArrowDir(e.code);
  if (focusDir !== 0) {
    e.preventDefault();
    ui?.cycleFocus?.('start', focusDir);
    return true;
  }
  if (e.code === 'Enter' || e.code === 'Space') {
    e.preventDefault();
    if (ui?.activateFocusedButton?.('start')) return true;
    blurActiveControl();
    const opts = ui?.getSelectedMissionOpts?.() ?? false;
    dispatchOr(commandBus, CMD.MISSION_START, opts, () => sim.startMission(opts));
    return true;
  }
  return false;
}

function triggerPrimaryEndAction(cur, sim, commandBus) {
  blurActiveControl();
  if (cur === GAME_STATE.GAME_OVER) {
    dispatchOr(commandBus, CMD.MISSION_RETRY, undefined, () => sim.retrySector?.());
  } else {
    dispatchOr(commandBus, CMD.MISSION_START, false, () => sim.startMission(false));
  }
}

function handleEndScreenKey(e, cur, sim, ui, commandBus) {
  if (e.code === 'Tab') {
    e.preventDefault();
    ui?.cycleFocus?.('end', e.shiftKey ? -1 : 1);
    return true;
  }
  const focusDir = resolveArrowDir(e.code);
  if (focusDir !== 0) {
    e.preventDefault();
    ui?.cycleFocus?.('end', focusDir);
    return true;
  }
  if (e.code === 'Enter' || e.code === 'Space') {
    e.preventDefault();
    if (ui?.activateFocusedButton?.('end')) return true;
    triggerPrimaryEndAction(cur, sim, commandBus);
    return true;
  }
  if (e.code === 'KeyR') {
    e.preventDefault();
    triggerPrimaryEndAction(cur, sim, commandBus);
    return true;
  }
  return false;
}

function handleMenuKey(e, state, sim, ui, commandBus) {
  const cur = state.fsm.current;
  if (cur === GAME_STATE.TITLE || state.attractMode) return handleStartScreenKey(e, sim, ui, commandBus);
  if (cur === GAME_STATE.DYING_DIVE || cur === GAME_STATE.DYING_DETONATE) return true;
  if (cur === GAME_STATE.GAME_OVER || cur === GAME_STATE.VICTORY) {
    if (state.endScreenGuardTimer > 0) return true;
    return handleEndScreenKey(e, cur, sim, ui, commandBus);
  }
  return false;
}

function closeOpenInspectorOnEscape(ui, commandBus) {
  if (ui?.isGiInspectorOpen?.()) {
    dispatchOr(commandBus, CMD.DEBUG_TOGGLE_GI, false, () => ui.toggleGiInspector?.(false));
    return true;
  }
  if (ui?.isShadowInspectorOpen?.()) {
    dispatchOr(commandBus, CMD.DEBUG_TOGGLE_SHADOWS, false, () => ui.toggleShadowInspector?.(false));
    return true;
  }
  if (ui?.isAnalysisOpen?.()) {
    dispatchOr(commandBus, CMD.DEBUG_TOGGLE_ANALYSIS, false, () => ui.toggleAnalysis?.(false));
    return true;
  }
  if (ui?.isSt4dOpen?.()) {
    dispatchOr(commandBus, CMD.DEBUG_TOGGLE_ST4D, false, () => ui.toggleSt4dDebug?.(false));
    return true;
  }
  if (ui?.isProfilerOpen?.()) {
    dispatchOr(commandBus, CMD.DEBUG_TOGGLE_PROFILER, false, () => ui.toggleProfiler?.(false));
    return true;
  }
  if (ui?.isRevealOpen?.()) {
    ui.exitReveal?.();
    return true;
  }
  return false;
}

function handleModalEscape(ui, commandBus) {
  if (ui?.handleReplayEscape?.()) return true;
  if (ui?.handleReplaysEscape?.()) return true;
  if (ui?.isSettingsOpen?.() || ui?.isPauseOpen?.()) {
    if (ui?.handlePauseEscape?.()) return true;
    dispatchOr(commandBus, CMD.SETTINGS_TOGGLE, false, () => ui.toggleSettings?.(false));
    return true;
  }
  return closeOpenInspectorOnEscape(ui, commandBus);
}

function handleEscapeKey(state, photo, ui, commandBus) {
  if (handleModalEscape(ui, commandBus)) return true;
  if (state.fsm.current === GAME_STATE.PAUSED_PHOTO) {
    photo.togglePhotoMode();
    return true;
  }
  const sessionCur = state.session?.current;
  if (sessionCur === SESSION_STATE.REPLAY_ENDED || sessionCur === SESSION_STATE.REPLAY_SEEKING) {
    dispatchOr(commandBus, CMD.REPLAY_EXIT, undefined, () => ui?.exitReplay?.());
    return true;
  }
  const cur = state.fsm.current;
  if (cur === GAME_STATE.GAME_OVER || cur === GAME_STATE.VICTORY) {
    if ((state.endScreenGuardTimer || 0) <= 0) {
      dispatchOr(commandBus, CMD.MISSION_ABORT, undefined, () => ui?.returnToMissionSelect?.());
    }
    return true;
  }
  const caps = getStateCaps(cur);
  if (
    (commandBus?.hasHandler?.(CMD.PAUSE_TOGGLE) || ui?.togglePause) &&
    caps.started &&
    !caps.ended &&
    !state.attractMode
  ) {
    dispatchOr(commandBus, CMD.PAUSE_TOGGLE, true, () => ui.togglePause(true));
    return true;
  }
  if (dispatchOr(commandBus, CMD.COMMS_DISMISS, undefined, () => ui?.dismissComms?.())) {
    return true;
  }
  if (
    (cur === GAME_STATE.TITLE || state.attractMode) &&
    (commandBus?.hasHandler?.(CMD.SETTINGS_TOGGLE) || ui?.toggleSettings)
  ) {
    dispatchOr(commandBus, CMD.SETTINGS_TOGGLE, true, () => ui.toggleSettings(true));
    return true;
  }
  return false;
}

function handlePhotoKey(e, state, photo, sound, commandBus) {
  if (state.fsm.current !== GAME_STATE.PAUSED_PHOTO) return false;
  if (e.code === 'Tab') {
    e.preventDefault();
    dispatchOr(commandBus, CMD.PHOTO_NEXT_TARGET, undefined, () => photoNextTarget(state, photo, sound));
    return true;
  }
  if (e.code === 'KeyH') {
    dispatchOr(commandBus, CMD.PHOTO_TOGGLE_CHROME, undefined, () => photoToggleUi(state, photo));
    return true;
  }
  if (e.code === 'KeyR') {
    dispatchOr(commandBus, CMD.PHOTO_RESET_VIEW, undefined, () => photoResetView(photo, sound));
    return true;
  }
  return false;
}

function handleToggleShortcut(e, state, sound, ui, commandBus) {
  const code = e.code;
  if (code === 'KeyM' || e.key?.toLowerCase?.() === 'm') {
    dispatchOr(commandBus, CMD.INPUT_TOGGLE_MOUSE_AIM, undefined, () => {
      state.mouseAim = !state.mouseAim;
      ui?.syncInputModePill?.(state.mouseAim);
      ui?.syncStartScreen?.();
    });
    return true;
  }
  if (code === 'KeyN') {
    dispatchOr(commandBus, CMD.AUDIO_TOGGLE_BGM, undefined, () => {
      const on = sound.toggleBgm();
      ui?.syncAudioPills?.({ bgmEnabled: Boolean(on) });
      ui?.syncStartScreen?.();
    });
    return true;
  }
  if (code === 'KeyV') {
    dispatchOr(commandBus, CMD.AUDIO_TOGGLE_MUTE, undefined, () => {
      const sfxOn = sound.toggleMute();
      ui?.syncAudioPills?.({ muted: !sfxOn });
      ui?.syncStartScreen?.();
    });
    return true;
  }
  return false;
}

function handleGlobalShortcut(e, state, sound, photo, ui, commandBus) {
  if (dispatchOr(commandBus, CMD.UI_DIALOG_KEY, e, () => ui?.handleDialogKeydown?.(e))) return true;
  if (e.code === 'Escape') return handleEscapeKey(state, photo, ui, commandBus);
  const fEntry = FKEY_COMMANDS[e.code];
  if (fEntry) {
    e.preventDefault();
    dispatchOr(commandBus, fEntry[0], undefined, () => ui?.[fEntry[1]]?.());
    return true;
  }
  if (ui?.isSettingsOpen?.() || ui?.isPauseOpen?.() || ui?.isReplaysModalOpen?.()) return false;
  if (handleToggleShortcut(e, state, sound, ui, commandBus)) return true;
  if (e.code === 'KeyP') {
    dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => {
      sound.playUiClick(760);
      photo.togglePhotoMode();
    });
    return true;
  }
  return false;
}

function dispatchCombatKeyQueued(e, tickInputQueue, isFreshPress) {
  if (e.code === 'KeyQ' || e.code === 'KeyE') {
    if (isFreshPress) tickInputQueue.queueBankTap(e.code === 'KeyQ' ? 1 : -1);
  } else if (e.code === 'KeyB' && e.shiftKey) {
    tickInputQueue.queueBossDebugJump();
  } else if ((e.code === 'KeyB' && !e.shiftKey) || e.code === 'KeyL') {
    tickInputQueue.queueNovaBomb();
  } else if (e.code === 'KeyJ' || e.code === 'KeyF') {
    tickInputQueue.setFire(INPUT_SOURCE.KB, true);
  } else if (e.code === 'KeyK' || e.code === 'KeyG') {
    tickInputQueue.beginLock(INPUT_SOURCE.KB);
  }
}

function dispatchCombatKeyDirect(e, ctx, isFreshPress) {
  const { state, kin, sound, sim, haptics } = ctx;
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

function handleCombatKey(e, ctx, isFreshPress = true) {
  const { state, sim, ui, commandBus, tickInputQueue } = ctx;
  const caps = getStateCaps(state.fsm.current);
  if (!caps.started || caps.ended || caps.simFrozen || state.attractMode) return;
  if (caps.canSkipTransition && e.code === 'Space') {
    if (tickInputQueue) tickInputQueue.queueSkipTransition();
    else dispatchOr(commandBus, CMD.TRANSITION_SKIP, undefined, () => sim.skipTransition?.());
    return;
  }
  if (e.code === 'KeyX' && isFreshPress) {
    dispatchOr(commandBus, CMD.COMMS_DISMISS, undefined, () => ui?.dismissComms?.());
    return;
  }
  if (tickInputQueue) dispatchCombatKeyQueued(e, tickInputQueue, isFreshPress);
  else dispatchCombatKeyDirect(e, ctx, isFreshPress);
}

/** Clears held keyboard, pointer, touch, and gamepad combat inputs on pause/photo/focus loss. */
export function clearTransientInputs(keys, state, tickInputQueue = null) {
  keys.clear();
  tickInputQueue?.clear?.({ recordCancel: true });
  if (state.tickInput) {
    state.tickInput.active = false;
    state.tickInput.sx = 0;
    state.tickInput.sy = 0;
    state.tickInput.bank = 0;
    state.tickInput.boost = 0;
    state.tickInput.brake = 0;
  }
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
  state.touchX = 0;
  state.touchY = 0;
  state.touchBank = 0;
  state.padX = 0;
  state.padY = 0;
  state.padBank = 0;
  state.padBoost = 0;
  state.padBrake = 0;
  state.padOrbitX = 0;
  state.padOrbitY = 0;
  state.padOrbitZoom = 0;
}

function handleMouseDownButton(e, state, sim, tickInputQueue) {
  if (e.button === 0) {
    if (tickInputQueue) tickInputQueue.setFire(INPUT_SOURCE.MOUSE, true);
    else state.fireHeld = true;
  } else if (e.button === 2) {
    if (tickInputQueue) tickInputQueue.beginLock(INPUT_SOURCE.MOUSE);
    else {
      state.rmbHeld = true;
      state.rmbHoldTime = 0;
    }
  } else if (e.button === 1) {
    e.preventDefault();
    if (tickInputQueue) tickInputQueue.queueNovaBomb();
    else sim.triggerNovaBomb();
  }
}

function handleMouseUpButton(e, state, sim, tickInputQueue) {
  if (e.button === 0) {
    if (tickInputQueue) tickInputQueue.setFire(INPUT_SOURCE.MOUSE, false);
    else {
      state.fireHeld = false;
      state.fireHoldTime = 0;
    }
    return;
  }
  if (e.button !== 2) return;
  if (tickInputQueue) {
    tickInputQueue.releaseLock(INPUT_SOURCE.MOUSE, { bombOnShortTap: true });
    return;
  }
  if (!state.rmbHeld) return;
  const lockThreshold = Math.min(0.22, state.shipDamage?.perf?.lockChargeSec ?? 0.22);
  if (state.rmbHoldTime >= lockThreshold || state.lockedTarget) releaseHomingLock(state, sim);
  else {
    sim.triggerNovaBomb();
    state.rmbHeld = false;
    state.rmbHoldTime = 0;
    state.lockedTarget = null;
    state.lockedTargetGen = 0;
  }
}

/**
 * Pure keyboard & pointer input adapter (zero DOM button ownership).
 * Dispatches discrete UI/system commands via `commandBus` and writes flight axes to `state`/`keys`.
 */
export function bindInputHandlers({
  state,
  kin,
  keys,
  renderer,
  sound,
  sim,
  photo,
  ui = null,
  commandBus = null,
  tickInputQueue = null,
  haptics = NOOP_HAPTICS,
  win = globalThis.window,
}) {
  const ctx = { state, kin, sound, sim, ui, commandBus, haptics, tickInputQueue };

  win.addEventListener('keydown', (e) => {
    const wasDown = keys.has(e.code);
    keys.add(e.code);
    if (!wasDown) sound?.init?.();
    if (handleGlobalShortcut(e, state, sound, photo, ui, commandBus)) return;
    if (ui?.isSettingsOpen?.() || ui?.isPauseOpen?.() || ui?.isReplaysModalOpen?.()) return;
    if (ui?.isShadowInspectorOpen?.() && SHADOW_INSPECTOR_KEYS.has(e.code)) return;
    if (handleMenuKey(e, state, sim, ui, commandBus)) return;
    if (handlePhotoKey(e, state, photo, sound, commandBus)) return;
    handleCombatKey(e, ctx, !e.repeat && !wasDown);
  });

  win.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if ((e.code === 'KeyJ' || e.code === 'KeyF') && !keys.has('KeyJ') && !keys.has('KeyF')) {
      if (tickInputQueue) tickInputQueue.setFire(INPUT_SOURCE.KB, false);
      else {
        state.fireHeld = false;
        state.fireHoldTime = 0;
      }
    } else if ((e.code === 'KeyK' || e.code === 'KeyG') && !keys.has('KeyK') && !keys.has('KeyG')) {
      if (tickInputQueue) tickInputQueue.releaseLock(INPUT_SOURCE.KB);
      else releaseHomingLock(state, sim);
    }
  });

  win.addEventListener('mousemove', (e) => {
    state.mouseX = (e.clientX / win.innerWidth) * 2 - 1;
    state.mouseY = -((e.clientY / win.innerHeight) * 2 - 1);
  });

  renderer.domElement.addEventListener('mousedown', (e) => {
    const caps = getStateCaps(state.fsm.current);
    if (
      !caps.started ||
      caps.ended ||
      caps.simFrozen ||
      state.attractMode ||
      state.userPaused ||
      ui?.isPauseOpen?.()
    ) {
      return;
    }
    sound.init();
    blurActiveControl();
    handleMouseDownButton(e, state, sim, tickInputQueue);
  });

  win.addEventListener('mouseup', (e) => handleMouseUpButton(e, state, sim, tickInputQueue));

  win.addEventListener('blur', () => clearTransientInputs(keys, state, tickInputQueue));
  win.document?.addEventListener?.('visibilitychange', () => {
    if (win.document.visibilityState === 'hidden') clearTransientInputs(keys, state, tickInputQueue);
  });
  win.addEventListener('contextmenu', (e) => e.preventDefault());
}
