import { blurActiveControl } from '../core/settings.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { SESSION_STATE } from '../core/sessionFsm.js';
import { CMD } from '../core/commandBus.js';
import { INPUT_SOURCE } from '../core/tickInputQueue.js';
import { NOOP_HAPTICS } from '../input/haptics.js';
import {
  dispatchOr,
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
const ESC_INSPECTORS = Object.freeze([
  ['isGiInspectorOpen', CMD.DEBUG_TOGGLE_GI, 'toggleGiInspector'],
  ['isShadowInspectorOpen', CMD.DEBUG_TOGGLE_SHADOWS, 'toggleShadowInspector'],
  ['isAnalysisOpen', CMD.DEBUG_TOGGLE_ANALYSIS, 'toggleAnalysis'],
  ['isSt4dOpen', CMD.DEBUG_TOGGLE_ST4D, 'toggleSt4dDebug'],
  ['isProfilerOpen', CMD.DEBUG_TOGGLE_PROFILER, 'toggleProfiler'],
]);
const SHADOW_INSPECTOR_KEYS = new Set(['Space', 'BracketLeft', 'BracketRight', 'Comma', 'Period']);

const resolveArrowDir = (code) =>
  code === 'ArrowRight' || code === 'ArrowDown' ? 1 : code === 'ArrowLeft' || code === 'ArrowUp' ? -1 : 0;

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
  if (cur === GAME_STATE.GAME_OVER)
    dispatchOr(commandBus, CMD.MISSION_RETRY, undefined, () => sim.retrySector?.());
  else dispatchOr(commandBus, CMD.MISSION_START, false, () => sim.startMission(false));
}

function handleEndScreenKey(e, cur, sim, ui, commandBus) {
  const dir = e.code === 'Tab' ? (e.shiftKey ? -1 : 1) : resolveArrowDir(e.code);
  if (dir !== 0) {
    e.preventDefault();
    ui?.cycleFocus?.('end', dir);
    return true;
  }
  if (e.code === 'Enter' || e.code === 'Space') {
    e.preventDefault();
    if (!ui?.activateFocusedButton?.('end')) triggerPrimaryEndAction(cur, sim, commandBus);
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
  if (cur === GAME_STATE.GAME_OVER || cur === GAME_STATE.VICTORY)
    return state.endScreenGuardTimer > 0 ? true : handleEndScreenKey(e, cur, sim, ui, commandBus);
  return false;
}

function handleModalEscape(ui, commandBus) {
  if (ui?.handleReplayEscape?.() || ui?.handleReplaysEscape?.()) return true;
  if (ui?.isSettingsOpen?.() || ui?.isPauseOpen?.()) {
    if (!ui?.handlePauseEscape?.())
      dispatchOr(commandBus, CMD.SETTINGS_TOGGLE, false, () => ui.toggleSettings?.(false));
    return true;
  }
  for (const [check, cmd, fn] of ESC_INSPECTORS) {
    if (ui?.[check]?.()) {
      dispatchOr(commandBus, cmd, false, () => ui[fn]?.(false));
      return true;
    }
  }
  if (ui?.isRevealOpen?.()) {
    ui.exitReveal?.();
    return true;
  }
  return false;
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
    if ((state.endScreenGuardTimer || 0) <= 0)
      dispatchOr(commandBus, CMD.MISSION_ABORT, undefined, () => ui?.returnToMissionSelect?.());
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
  if (dispatchOr(commandBus, CMD.COMMS_DISMISS, undefined, () => ui?.dismissComms?.())) return true;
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
  if (e.code === 'KeyM' || e.key?.toLowerCase?.() === 'm') {
    dispatchOr(commandBus, CMD.INPUT_TOGGLE_MOUSE_AIM, undefined, () => {
      state.mouseAim = !state.mouseAim;
      ui?.syncInputModePill?.(state.mouseAim);
      ui?.syncStartScreen?.();
    });
    return true;
  }
  if (e.code === 'KeyN') {
    dispatchOr(commandBus, CMD.AUDIO_TOGGLE_BGM, undefined, () => {
      ui?.syncAudioPills?.({ bgmEnabled: Boolean(sound.toggleBgm()) });
      ui?.syncStartScreen?.();
    });
    return true;
  }
  if (e.code === 'KeyV') {
    dispatchOr(commandBus, CMD.AUDIO_TOGGLE_MUTE, undefined, () => {
      ui?.syncAudioPills?.({ muted: !sound.toggleMute() });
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

const COMBAT_DIRECT = {
  KeyB: (e, { sim }) => (e.shiftKey ? sim.enterPhase2Boss() : sim.triggerNovaBomb()),
  KeyL: (_e, { sim }) => sim.triggerNovaBomb(),
  KeyJ: (_e, { state }) => (state.fireHeld = true),
  KeyF: (_e, { state }) => (state.fireHeld = true),
  KeyK: (_e, { state }) => (state.rmbHeld = true),
  KeyG: (_e, { state }) => (state.rmbHeld = true),
};
const COMBAT_QUEUED = {
  KeyB: (e, q) => (e.shiftKey ? q.queueBossDebugJump() : q.queueNovaBomb()),
  KeyL: (_e, q) => q.queueNovaBomb(),
  KeyJ: (_e, q) => q.setFire(INPUT_SOURCE.KB, true),
  KeyF: (_e, q) => q.setFire(INPUT_SOURCE.KB, true),
  KeyK: (_e, q) => q.beginLock(INPUT_SOURCE.KB),
  KeyG: (_e, q) => q.beginLock(INPUT_SOURCE.KB),
};

function dispatchCombatKey(e, ctx, isFreshPress) {
  const { state, kin, sound, haptics, tickInputQueue: q } = ctx;
  if (e.code === 'KeyQ' || e.code === 'KeyE') {
    if (!isFreshPress) return;
    return q ? q.queueBankTap(e.code === 'KeyQ' ? 1 : -1) : pressBankButton(e.code, state, kin, sound, haptics);
  }
  if (q) COMBAT_QUEUED[e.code]?.(e, q);
  else COMBAT_DIRECT[e.code]?.(e, ctx);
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
  if (e.code === 'KeyX' && isFreshPress)
    return dispatchOr(commandBus, CMD.COMMS_DISMISS, undefined, () => ui?.dismissComms?.());
  dispatchCombatKey(e, ctx, isFreshPress);
}

/** Clears held keyboard, pointer, touch, and gamepad combat inputs on pause/photo/focus loss. */
export function clearTransientInputs(keys, state, tickInputQueue = null) {
  keys.clear();
  tickInputQueue?.clear?.({ recordCancel: true });
  if (state.tickInput)
    Object.assign(state.tickInput, { active: false, sx: 0, sy: 0, bank: 0, boost: 0, brake: 0 });
  Object.assign(state, {
    fireHeld: false,
    fireHoldTime: 0,
    rmbHeld: false,
    rmbHoldTime: 0,
    rollBufferTimer: 0,
    bankTapTimer: 0,
    bankTapDir: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    mouseX: 0,
    mouseY: 0,
    touchX: 0,
    touchY: 0,
    touchBank: 0,
    padX: 0,
    padY: 0,
    padBank: 0,
    padBoost: 0,
    padBrake: 0,
    padOrbitX: 0,
    padOrbitY: 0,
    padOrbitZoom: 0,
  });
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
  if (tickInputQueue) return tickInputQueue.releaseLock(INPUT_SOURCE.MOUSE, { bombOnShortTap: true });
  if (!state.rmbHeld) return;
  if (state.rmbHoldTime >= Math.min(0.22, state.shipDamage?.perf?.lockChargeSec ?? 0.22) || state.lockedTarget)
    releaseHomingLock(state, sim);
  else {
    sim.triggerNovaBomb();
    state.rmbHeld = false;
    state.rmbHoldTime = state.lockedTargetGen = 0;
    state.lockedTarget = null;
  }
}

/** Pure keyboard & pointer input adapter (zero DOM button ownership). */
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
    )
      return;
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
