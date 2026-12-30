// @ts-check
import { DEFAULT_KEY_BINDINGS, blurActiveControl } from '../core/keyBindings.js';
import { hasExplicitDebugFlag } from '../core/debugGate.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { REPLAY_SESSION_STATES, SESSION_STATE } from '../core/sessionFsm.js';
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

/** Default maximum RMB hold duration (s) treated as a short-tap Nova Bomb when no target is locked. */
const SHORT_TAP_LOCK_MAX_SEC = 0.22;
/** UI click tone frequency (Hz) when toggling Photo Mode via shortcut. */
const PHOTO_TOGGLE_CLICK_HZ = 760;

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
/** @type {ReadonlyArray<readonly [string, number, string]>} */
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
  if (ui?.handleControlsShowcaseEscape?.()) return true;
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

function handleReplayEndedEscape(ui, commandBus) {
  if (commandBus?.hasHandler?.(CMD.PAUSE_TOGGLE) || ui?.togglePause) {
    dispatchOr(commandBus, CMD.PAUSE_TOGGLE, true, () => ui.togglePause(true));
    return true;
  }
  if (commandBus?.hasHandler?.(CMD.SETTINGS_TOGGLE) || ui?.toggleSettings) {
    dispatchOr(commandBus, CMD.SETTINGS_TOGGLE, true, () => ui.toggleSettings(true));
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
  if (sessionCur === SESSION_STATE.REPLAY_SEEKING) {
    if (ui?.cancelReplaySeek?.()) return true;
    dispatchOr(commandBus, CMD.REPLAY_EXIT, undefined, () => ui?.exitReplay?.());
    return true;
  }
  if (sessionCur === SESSION_STATE.REPLAY_ENDED) return handleReplayEndedEscape(ui, commandBus);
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

function isReplayPhotoSession(state) {
  return REPLAY_SESSION_STATES.has(state.session?.returnSession);
}

const PHOTO_SIMPLE_KEYS = {
  Tab: [CMD.PHOTO_NEXT_TARGET, (s, p, snd) => photoNextTarget(s, p, snd)],
  KeyH: [CMD.PHOTO_TOGGLE_CHROME, (s, p) => photoToggleUi(s, p)],
  KeyR: [CMD.PHOTO_RESET_VIEW, (_s, p, snd) => photoResetView(p, snd)],
  KeyC: [CMD.PHOTO_CAPTURE, () => {}],
};

const PHOTO_OPTICS_KEYS = {
  BracketLeft: [CMD.PHOTO_ADJUST_FOCAL, -2, (p, d) => p?.adjustFocalLength?.(d)],
  BracketRight: [CMD.PHOTO_ADJUST_FOCAL, 2, (p, d) => p?.adjustFocalLength?.(d)],
  KeyU: [CMD.PHOTO_ADJUST_ROLL, -5, (p, d) => p?.adjustRoll?.(d)],
  KeyO: [CMD.PHOTO_ADJUST_ROLL, 5, (p, d) => p?.adjustRoll?.(d)],
};

function handlePhotoKey(e, state, photo, sound, commandBus) {
  if (state.fsm.current !== GAME_STATE.PAUSED_PHOTO || e.ctrlKey || e.metaKey || e.altKey) return false;
  const simple = PHOTO_SIMPLE_KEYS[e.code];
  const optic = PHOTO_OPTICS_KEYS[e.code];
  const stepDir = isReplayPhotoSession(state) ? (e.code === 'Comma' ? -1 : e.code === 'Period' ? 1 : 0) : 0;
  if (!simple && !optic && !stepDir) return false;
  if (e.code === 'Tab') e.preventDefault();
  if (e.repeat) return true;
  if (simple) dispatchOr(commandBus, simple[0], undefined, () => simple[1](state, photo, sound));
  else if (optic) dispatchOr(commandBus, optic[0], optic[1], () => optic[2](photo, optic[1]));
  else dispatchOr(commandBus, CMD.PHOTO_STEP_FRAME, stepDir, () => {});
  return true;
}

function handleToggleShortcut(e, state, sound, ui, commandBus) {
  if (e.code === 'KeyM' || e.key?.toLowerCase?.() === 'm') {
    if (ui?.isReplayBarOpen?.()) return false;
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

const BINDING_ACTIONS = Object.freeze(Object.keys(DEFAULT_KEY_BINDINGS));

function isCodeClaimedByBindings(bindings, code) {
  for (let i = 0; i < BINDING_ACTIONS.length; i++) {
    if (bindings[BINDING_ACTIONS[i]] === code) return true;
  }
  return false;
}

function matchesActionCode(bindings, code, action, legacyAlias = '') {
  const bound = bindings[action] || DEFAULT_KEY_BINDINGS[action];
  if (code === bound) return true;
  return Boolean(
    legacyAlias &&
    bound === DEFAULT_KEY_BINDINGS[action] &&
    code === legacyAlias &&
    !isCodeClaimedByBindings(bindings, legacyAlias)
  );
}

function isActionHeld(keys, bindings, action, legacyAlias = '') {
  const bound = bindings[action] || DEFAULT_KEY_BINDINGS[action];
  if (keys.has(bound)) return true;
  return Boolean(
    legacyAlias &&
    bound === DEFAULT_KEY_BINDINGS[action] &&
    !isCodeClaimedByBindings(bindings, legacyAlias) &&
    keys.has(legacyAlias)
  );
}

function isActiveFlight(state) {
  const caps = getStateCaps(state.fsm.current);
  return Boolean(caps.started && !caps.ended && !caps.simFrozen && !state.attractMode);
}

function handleGlobalShortcut(e, state, sound, photo, ui, commandBus, bindings) {
  if (dispatchOr(commandBus, CMD.UI_DIALOG_KEY, e, () => ui?.handleDialogKeydown?.(e))) return true;
  if (e.code === 'Escape') return handleEscapeKey(state, photo, ui, commandBus);
  const fEntry = FKEY_COMMANDS[e.code];
  if (fEntry) {
    e.preventDefault();
    dispatchOr(commandBus, fEntry[0], undefined, () => ui?.[fEntry[1]]?.());
    return true;
  }
  if (
    ui?.isControlsShowcaseOpen?.() ||
    ui?.isSettingsOpen?.() ||
    ui?.isPauseOpen?.() ||
    ui?.isReplaysModalOpen?.()
  )
    return false;
  const inFlight = isActiveFlight(state);
  const pauseCode = bindings.pause || DEFAULT_KEY_BINDINGS.pause;
  if (
    inFlight &&
    pauseCode !== 'Escape' &&
    e.code === pauseCode &&
    (commandBus?.hasHandler?.(CMD.PAUSE_TOGGLE) || ui?.togglePause)
  ) {
    dispatchOr(commandBus, CMD.PAUSE_TOGGLE, true, () => ui.togglePause(true));
    return true;
  }
  const photoCode = bindings.photo || DEFAULT_KEY_BINDINGS.photo;
  const canPhoto =
    !state.attractMode &&
    state.session?.current !== SESSION_STATE.REPLAY_SEEKING &&
    (state.fsm.current === GAME_STATE.PAUSED_PHOTO || getStateCaps(state.fsm.current).canPausePhoto);
  if (canPhoto && e.code === photoCode) {
    dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => {
      sound.playUiClick(PHOTO_TOGGLE_CLICK_HZ);
      photo.togglePhotoMode();
    });
    return true;
  }
  if (
    !(inFlight && isCodeClaimedByBindings(bindings, e.code)) &&
    handleToggleShortcut(e, state, sound, ui, commandBus)
  )
    return true;
  return false;
}

function triggerBankKey(dir, ctx) {
  const { state, kin, sound, haptics, tickInputQueue: q } = ctx;
  if (q) return q.queueBankTap(dir);
  pressBankButton(dir > 0 ? 'KeyQ' : 'KeyE', state, kin, sound, haptics);
}

function triggerNovaKey(e, ctx, bindings) {
  const { sim, tickInputQueue: q, win } = ctx;
  if (e.shiftKey && (e.code === 'KeyB' || e.code === (bindings.nova || DEFAULT_KEY_BINDINGS.nova))) {
    if (!hasExplicitDebugFlag(win?.location)) return;
    if (q) q.queueBossDebugJump();
    else sim.enterPhase2Boss();
    return;
  }
  if (q) q.queueNovaBomb();
  else sim.triggerNovaBomb();
}

function dispatchCombatKey(e, ctx, isFreshPress, bindings) {
  const { state, tickInputQueue: q } = ctx;
  const code = e.code;
  if (isFreshPress && code === (bindings.bankLeft || DEFAULT_KEY_BINDINGS.bankLeft)) triggerBankKey(1, ctx);
  if (isFreshPress && code === (bindings.bankRight || DEFAULT_KEY_BINDINGS.bankRight)) triggerBankKey(-1, ctx);
  if (matchesActionCode(bindings, code, 'nova', 'KeyL')) triggerNovaKey(e, ctx, bindings);
  if (matchesActionCode(bindings, code, 'fire', 'KeyF')) {
    if (q) q.setFire(INPUT_SOURCE.KB, true);
    else state.fireHeld = true;
  }
  if (matchesActionCode(bindings, code, 'lock', 'KeyG')) {
    if (q) q.beginLock(INPUT_SOURCE.KB);
    else state.rmbHeld = true;
  }
}

function handleCombatKey(e, ctx, isFreshPress = true) {
  const { state, ui, commandBus } = ctx;
  const caps = getStateCaps(state.fsm.current);
  if (!caps.started || caps.ended || caps.simFrozen || state.attractMode) return;
  const bindings = ctx.getBindings();
  if (e.code === (bindings.comms || DEFAULT_KEY_BINDINGS.comms) && isFreshPress)
    return dispatchOr(commandBus, CMD.COMMS_DISMISS, undefined, () => ui?.dismissComms?.());
  dispatchCombatKey(e, ctx, isFreshPress, bindings);
}

/**
 * Clears held keyboard, pointer, touch, and gamepad combat inputs on pause/photo/focus loss.
 * @param {Set<string>} keys Active key codes set.
 * @param {any} state Mutable simulation/input state.
 * @param {{ clear?: (opts?: { recordCancel?: boolean }) => void } | null} [tickInputQueue=null]
 * @returns {void}
 */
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
  if (
    state.rmbHoldTime >=
      Math.min(SHORT_TAP_LOCK_MAX_SEC, state.shipDamage?.perf?.lockChargeSec ?? SHORT_TAP_LOCK_MAX_SEC) ||
    state.lockedTarget
  )
    releaseHomingLock(state, sim);
  else {
    sim.triggerNovaBomb();
    state.rmbHeld = false;
    state.rmbHoldTime = state.lockedTargetGen = 0;
    state.lockedTarget = null;
  }
}

/**
 * Pure keyboard & pointer input adapter (zero DOM button ownership).
 * Binds keydown/keyup, pointer aim/fire/lock, blur/visibility reset, and contextmenu suppression.
 * @param {{
 *   state: any,
 *   kin: any,
 *   keys: Set<string>,
 *   renderer: { domElement: HTMLElement },
 *   sound: any,
 *   sim: any,
 *   photo: any,
 *   settings?: any,
 *   ui?: any,
 *   commandBus?: any,
 *   tickInputQueue?: any,
 *   haptics?: import('./haptics.js').HapticsFacade,
 *   win?: Window,
 * }} deps
 * @returns {void}
 */
export function bindInputHandlers({
  state,
  kin,
  keys,
  renderer,
  sound,
  sim,
  photo,
  settings = null,
  ui = null,
  commandBus = null,
  tickInputQueue = null,
  haptics = NOOP_HAPTICS,
  win = globalThis.window,
}) {
  const getBindings = () => settings?.keyBindings || state?.keyBindings || DEFAULT_KEY_BINDINGS;
  const ctx = { state, kin, sound, sim, ui, commandBus, haptics, tickInputQueue, getBindings, win };

  win.addEventListener('keydown', (e) => {
    const wasDown = keys.has(e.code);
    keys.add(e.code);
    if (!wasDown) sound?.init?.();
    if (handleGlobalShortcut(e, state, sound, photo, ui, commandBus, getBindings())) return;
    if (
      ui?.isControlsShowcaseOpen?.() ||
      ui?.isSettingsOpen?.() ||
      ui?.isPauseOpen?.() ||
      ui?.isReplaysModalOpen?.()
    )
      return;
    if (ui?.isShadowInspectorOpen?.() && SHADOW_INSPECTOR_KEYS.has(e.code)) return;
    if (ui?.isReplayBarOpen?.() && state.fsm.current !== GAME_STATE.PAUSED_PHOTO) {
      ui.handleReplayKeydown?.(e);
      return;
    }
    if (handleMenuKey(e, state, sim, ui, commandBus)) return;
    if (handlePhotoKey(e, state, photo, sound, commandBus)) return;
    handleCombatKey(e, ctx, !e.repeat && !wasDown);
  });

  win.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (ui?.handleDialogKeyup?.(e)) return;
    const bindings = getBindings();
    if (matchesActionCode(bindings, e.code, 'fire', 'KeyF') && !isActionHeld(keys, bindings, 'fire', 'KeyF')) {
      if (tickInputQueue) tickInputQueue.setFire(INPUT_SOURCE.KB, false);
      else {
        state.fireHeld = false;
        state.fireHoldTime = 0;
      }
    }
    if (matchesActionCode(bindings, e.code, 'lock', 'KeyG') && !isActionHeld(keys, bindings, 'lock', 'KeyG')) {
      if (tickInputQueue) tickInputQueue.releaseLock(INPUT_SOURCE.KB);
      else releaseHomingLock(state, sim);
    }
  });

  win.addEventListener('mousemove', (e) => {
    state.mouseX = (e.clientX / win.innerWidth) * 2 - 1;
    state.mouseY = -((e.clientY / win.innerHeight) * 2 - 1);
  });

  renderer.domElement.addEventListener('mousedown', (e) => {
    if (e.button === 1 && state.fsm.current === GAME_STATE.PAUSED_PHOTO) {
      e.preventDefault();
      return;
    }
    const caps = getStateCaps(state.fsm.current);
    if (
      !caps.started ||
      caps.ended ||
      caps.simFrozen ||
      state.attractMode ||
      state.userPaused ||
      ui?.isPauseOpen?.() ||
      ui?.isReplayBarOpen?.()
    )
      return;
    sound.init();
    blurActiveControl();
    handleMouseDownButton(e, state, sim, tickInputQueue);
  });
  renderer.domElement.addEventListener('auxclick', (e) => {
    if (e.button === 1 && state.fsm.current === GAME_STATE.PAUSED_PHOTO) e.preventDefault();
  });

  win.addEventListener('mouseup', (e) => handleMouseUpButton(e, state, sim, tickInputQueue));
  win.addEventListener('blur', () => clearTransientInputs(keys, state, tickInputQueue));
  win.document?.addEventListener?.('visibilitychange', () => {
    if (win.document.visibilityState === 'hidden') clearTransientInputs(keys, state, tickInputQueue);
  });
  win.addEventListener('contextmenu', (e) => e.preventDefault());
}
