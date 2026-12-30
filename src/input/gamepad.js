// @ts-check
import { computeStick } from './steer.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { REPLAY_SESSION_STATES } from '../core/sessionFsm.js';
import { CMD } from '../core/commandBus.js';
import { INPUT_SOURCE } from '../core/tickInputQueue.js';
import { PAD, PAD_BUTTON_COUNT, detectGamepadFamily, isGenericGamepadAdapter } from '../core/gamepadProfile.js';
import {
  dispatchOr,
  pressBankButton,
  beginLock,
  releaseHomingLock,
  setFire,
  photoNextTarget,
  photoResetView,
  photoToggleUi,
} from './actions.js';
import { NOOP_HAPTICS } from './haptics.js';

/**
 * Standard W3C gamepad button index mapping re-exported from `core/gamepadProfile.js`.
 */
export { PAD };

const STICK_DEADZONE = 0.18;
const TRIGGER_DEADZONE = 0.08;
const STICK_CURVE = 1.25;
const STICK_SENSITIVITY = 1.0;
const MENU_AXIS_THRESHOLD = 0.55;
const MENU_REPEAT_INITIAL_SEC = 0.36;
const MENU_REPEAT_RATE_SEC = 0.11;
const MENU_SCROLL_PX_PER_SEC = 520;
/** Double-tap window (ms) for LB/RB barrel-roll detection in the controls showcase modal. */
const SHOWCASE_ROLL_TAP_MS = 280;
/** Minimum analog trigger value and margin above `triggerDz` required to wake an idle pad. */
const PAD_TRIGGER_WAKE_MIN = 0.25;
/** Minimum analog stick deflection and margin above `stickDz` required to wake an idle pad. */
const PAD_AXIS_WAKE_MIN = 0.35;
const PAD_WAKE_MARGIN = 0.1;

/**
 * @typedef {Object} GamepadActivityEvent
 * @property {boolean} active True while a gamepad is considered active.
 * @property {string} family Detected glyph family (`'xbox'` or `'playstation'`).
 * @property {boolean} genericAdapter True when connected pad falls back to generic USB adapter mapping.
 * @property {boolean} hasInput True when real button/axis activity was observed.
 *
 * @typedef {Object} GamepadShowcaseSample
 * @property {number} steerX
 * @property {number} steerY
 * @property {number} bank
 * @property {number} boost
 * @property {number} brake
 * @property {boolean} fire
 * @property {boolean} lock
 * @property {number} rollDir
 * @property {boolean} nova
 * @property {boolean} comms
 * @property {boolean} camToggle
 *
 * @typedef {Object} GamepadController
 * @property {(dt?: number) => boolean} poll Polls connected gamepads for `dt` (s); returns true when active.
 * @property {() => boolean} isActive Returns true when a gamepad is currently active.
 * @property {() => string} getFamily Returns active controller glyph family (`'xbox'` or `'playstation'`).
 * @property {() => boolean} isGenericAdapter Returns true if active pad is a generic USB adapter.
 * @property {() => void} release Resets all gamepad outputs, held buttons, and menu repeaters.
 * @property {() => void} resetInputNotified Rearms initial user-input notification on next stick/button edge.
 */

const _stickL = { knobX: 0, knobY: 0, x: 0, y: 0 };
const _stickR = { knobX: 0, knobY: 0, x: 0, y: 0 };
const _rawMenuDir = { x: 0, y: 0 };
const _menuDir = { x: 0, y: 0 };
const _shipOrbit = { rx: 0, ry: 0, zoom: 0 };
const _actEv = { active: false, family: 'xbox', genericAdapter: false, hasInput: false };
const clampNum = (v, lo, hi, fb) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : fb);

function readTriggerValue(btn, deadzone = TRIGGER_DEADZONE) {
  if (!btn) return 0;
  const raw = typeof btn.value === 'number' ? btn.value : btn.pressed ? 1 : 0;
  return raw <= deadzone ? 0 : Math.min(1, (raw - deadzone) / (1 - deadzone));
}

function scaleAxis(val, dz) {
  return Math.abs(val) > dz ? Math.sign(val) * ((Math.abs(val) - dz) / (1 - dz)) : 0;
}

function readMenuScrollAxis(pad, stickDz = STICK_DEADZONE, triggerDz = TRIGGER_DEADZONE) {
  const ry = scaleAxis(pad.axes?.[3] ?? 0, stickDz);
  if (ry !== 0) return ry;
  const btns = pad.buttons || [];
  return readTriggerValue(btns[PAD.RT], triggerDz) - readTriggerValue(btns[PAD.LT], triggerDz);
}

function readShipOrbitInputs(pad, stickDz, triggerDz, out) {
  const btns = pad.buttons || [];
  out.rx = scaleAxis(pad.axes?.[2] ?? 0, stickDz);
  out.ry = scaleAxis(pad.axes?.[3] ?? 0, stickDz);
  out.zoom = readTriggerValue(btns[PAD.LT], triggerDz) - readTriggerValue(btns[PAD.RT], triggerDz);
  return out;
}

function firstConnectedPad(pads, excludeIndex = -1) {
  if (!pads) return null;
  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    if (p && p.connected !== false && p.index !== excludeIndex) return p;
  }
  return null;
}

function hasPadActivity(pad, stickDz = STICK_DEADZONE, triggerDz = TRIGGER_DEADZONE) {
  const btns = pad.buttons;
  const trigThr = Math.max(PAD_TRIGGER_WAKE_MIN, triggerDz + PAD_WAKE_MARGIN);
  if (btns) {
    for (let i = 0, n = Math.min(PAD_BUTTON_COUNT, btns.length); i < n; i++)
      if (btns[i]?.pressed || (btns[i]?.value ?? 0) > trigThr) return true;
  }
  const axes = pad.axes;
  const axisThr = Math.max(PAD_AXIS_WAKE_MIN, stickDz + PAD_WAKE_MARGIN);
  if (axes) {
    for (let i = 0, m = Math.min(4, axes.length); i < m; i++) if (Math.abs(axes[i] || 0) > axisThr) return true;
  }
  return false;
}

function createMenuRepeater() {
  let prevX = 0,
    prevY = 0,
    holdTimer = 0,
    repeating = false;
  return {
    reset() {
      prevX = prevY = holdTimer = 0;
      repeating = false;
    },
    step(rawX, rawY, dt, out) {
      out.x = out.y = 0;
      if (rawX === 0 && rawY === 0) {
        this.reset();
        return out;
      }
      if (rawX !== prevX || rawY !== prevY) {
        prevX = out.x = rawX;
        prevY = out.y = rawY;
        holdTimer = 0;
        repeating = false;
        return out;
      }
      holdTimer += dt;
      const limit = repeating ? MENU_REPEAT_RATE_SEC : MENU_REPEAT_INITIAL_SEC;
      if (holdTimer >= limit) {
        holdTimer -= limit;
        repeating = true;
        out.x = rawX;
        out.y = rawY;
      }
      return out;
    },
  };
}

/**
 * Creates the polled gamepad controller (DS4 / DualSense / Xbox / generic W3C).
 * Uses zero per-frame allocations via module scratch buffers (non-reentrant across instances).
 * @param {{
 *   state: any,
 *   kin: any,
 *   sound: any,
 *   sim: any,
 *   photo: any,
 *   settings?: any,
 *   ui?: any,
 *   commandBus?: any,
 *   tickInputQueue?: any,
 *   haptics?: import('./haptics.js').HapticsFacade,
 *   onActivityChange?: ((ev: GamepadActivityEvent) => void) | null,
 *   getPads?: () => (Gamepad | null)[] | ArrayLike<Gamepad | null> | null,
 *   win?: Window,
 * }} deps
 * @returns {GamepadController}
 */
export function createGamepadController({
  state,
  kin,
  sound,
  sim,
  photo,
  settings = null,
  ui = null,
  commandBus = null,
  tickInputQueue = null,
  haptics = NOOP_HAPTICS,
  onActivityChange = null,
  getPads = () => globalThis.navigator?.getGamepads?.() ?? null,
  win = globalThis.window,
}) {
  const cur = new Uint8Array(PAD_BUTTON_COUNT);
  const prev = new Uint8Array(PAD_BUTTON_COUNT);
  const repeater = createMenuRepeater();
  const getStickDz = () => clampNum(settings?.gamepadStickDeadzone, 0.05, 0.35, STICK_DEADZONE);
  const getTriggerDz = () => clampNum(settings?.gamepadTriggerDeadzone, 0.02, 0.3, TRIGGER_DEADZONE);
  const getCurve = () => clampNum(settings?.gamepadCurve, 0.8, 2.2, STICK_CURVE);
  const getSensitivity = () => clampNum(settings?.gamepadSensitivity, 0.5, 1.6, STICK_SENSITIVITY);
  let active = false,
    family = state.gamepadFamily || 'xbox',
    genericAdapter = Boolean(state.gamepadGeneric),
    lastPadId = null,
    audioUnlocked = false,
    inputNotified = false,
    showcaseTapDir = 0,
    showcaseTapTs = 0,
    prevReplayLt = 0,
    prevReplayRt = 0;
  const _showcaseSample = {
    steerX: 0,
    steerY: 0,
    bank: 0,
    boost: 0,
    brake: 0,
    fire: false,
    lock: false,
    rollDir: 0,
    nova: false,
    comms: false,
    camToggle: false,
  };

  const rising = (i) => cur[i] === 1 && prev[i] === 0;
  const falling = (i) => cur[i] === 0 && prev[i] === 1;

  function emitActivity(isAct, fam, hasInp) {
    if (!onActivityChange) return;
    _actEv.active = isAct;
    _actEv.family = fam;
    _actEv.genericAdapter = genericAdapter;
    _actEv.hasInput = hasInp;
    onActivityChange(_actEv);
  }

  function syncFamily(pad) {
    const id = pad?.id || '';
    if (id === lastPadId && state.gamepadFamily === family && Boolean(state.gamepadGeneric) === genericAdapter)
      return;
    lastPadId = id;
    const next = detectGamepadFamily(id);
    const nextGeneric = isGenericGamepadAdapter(id);
    if (next === family && state.gamepadFamily === next && nextGeneric === genericAdapter) return;
    family = state.gamepadFamily = next;
    genericAdapter = state.gamepadGeneric = nextGeneric;
    emitActivity(active, family, false);
  }

  function sampleButtons(pad) {
    let anyRising = false;
    const btns = pad.buttons || [];
    for (let i = 0; i < PAD_BUTTON_COUNT; i++) {
      const pressed = btns[i]?.pressed ? 1 : 0;
      cur[i] = pressed;
      if (pressed === 1 && prev[i] === 0) anyRising = true;
    }
    if (anyRising && !audioUnlocked) {
      audioUnlocked = true;
      sound?.init?.();
    }
    return anyRising;
  }

  function resetFlightOutputs() {
    state.padX = state.padY = state.padBank = state.padBoost = state.padBrake = 0;
    state.padOrbitX = state.padOrbitY = state.padOrbitZoom = 0;
  }

  function release() {
    resetFlightOutputs();
    if (tickInputQueue) {
      tickInputQueue.setFire(INPUT_SOURCE.PAD, false);
      tickInputQueue.releaseLock(INPUT_SOURCE.PAD);
    }
    state.bankTapTimer = state.bankTapDir = 0;
    repeater.reset();
    prevReplayLt = prevReplayRt = 0;
    prev.fill(0);
    cur.fill(0);
  }

  function readMenuRawDir(pad) {
    const dx = cur[PAD.RIGHT] - cur[PAD.LEFT],
      dy = cur[PAD.DOWN] - cur[PAD.UP];
    if (dx !== 0 || dy !== 0) {
      _rawMenuDir.x = dx;
      _rawMenuDir.y = dy;
      return _rawMenuDir;
    }
    const ax = pad.axes?.[0] || 0,
      ay = pad.axes?.[1] || 0;
    _rawMenuDir.x = ax > MENU_AXIS_THRESHOLD ? 1 : ax < -MENU_AXIS_THRESHOLD ? -1 : 0;
    _rawMenuDir.y = ay > MENU_AXIS_THRESHOLD ? 1 : ay < -MENU_AXIS_THRESHOLD ? -1 : 0;
    return _rawMenuDir;
  }

  function readSteer(pad) {
    computeStick(pad.axes?.[0] || 0, pad.axes?.[1] || 0, 1, getStickDz(), _stickL, getCurve(), getSensitivity());
    const hasStick = _stickL.x !== 0 || _stickL.y !== 0;
    state.padX = hasStick ? _stickL.x : cur[PAD.RIGHT] - cur[PAD.LEFT];
    state.padY = hasStick ? _stickL.y : cur[PAD.UP] - cur[PAD.DOWN];
  }

  function handleWeapons() {
    if (tickInputQueue) {
      if (rising(PAD.A)) tickInputQueue.setFire(INPUT_SOURCE.PAD, true);
      else if (falling(PAD.A)) tickInputQueue.setFire(INPUT_SOURCE.PAD, false);
      if (rising(PAD.X)) tickInputQueue.beginLock(INPUT_SOURCE.PAD);
      else if (falling(PAD.X)) tickInputQueue.releaseLock(INPUT_SOURCE.PAD);
      if (rising(PAD.B)) tickInputQueue.queueNovaBomb();
      return;
    }
    if (rising(PAD.A)) setFire(state, true);
    else if (falling(PAD.A)) setFire(state, false);
    if (rising(PAD.X)) beginLock(state);
    else if (falling(PAD.X)) releaseHomingLock(state, sim);
    if (rising(PAD.B)) sim.triggerNovaBomb();
  }

  function handleFlight(pad) {
    const btns = pad.buttons || [];
    const trigDz = getTriggerDz();
    state.padBoost = readTriggerValue(btns[PAD.RT], trigDz);
    state.padBrake = readTriggerValue(btns[PAD.LT], trigDz);
    state.padBank = cur[PAD.LB] - cur[PAD.RB];
    if (tickInputQueue) {
      if (rising(PAD.LB)) tickInputQueue.queueBankTap(1);
      if (rising(PAD.RB)) tickInputQueue.queueBankTap(-1);
      return;
    }
    if (rising(PAD.LB)) pressBankButton('KeyQ', state, kin, sound, haptics);
    if (rising(PAD.RB)) pressBankButton('KeyE', state, kin, sound, haptics);
  }

  function dispatchEndPrimary(curState) {
    if (curState === GAME_STATE.GAME_OVER)
      dispatchOr(commandBus, CMD.MISSION_RETRY, undefined, () => sim.retrySector?.());
    else dispatchOr(commandBus, CMD.MISSION_START, false, () => sim.startMission(false));
  }

  function handleStartPress() {
    const curState = state.fsm.current;
    if (curState === GAME_STATE.TITLE || state.attractMode) {
      const opts = ui?.getSelectedMissionOpts?.() ?? false;
      return dispatchOr(commandBus, CMD.MISSION_START, opts, () => sim.startMission(opts));
    }
    if (curState === GAME_STATE.DYING_DIVE || curState === GAME_STATE.DYING_DETONATE) return;
    if (curState === GAME_STATE.GAME_OVER || curState === GAME_STATE.VICTORY) {
      if (state.endScreenGuardTimer <= 0) dispatchEndPrimary(curState);
      return;
    }
    if (commandBus?.hasHandler?.(CMD.PAUSE_TOGGLE) || ui?.togglePause)
      return dispatchOr(commandBus, CMD.PAUSE_TOGGLE, undefined, () => ui.togglePause());
    photo.togglePhotoMode();
  }

  function handlePhotoButtons(btns, trigDz) {
    const isReplayPhoto = REPLAY_SESSION_STATES.has(state.session?.returnSession);
    const lt = readTriggerValue(btns[PAD.LT], trigDz);
    const rt = readTriggerValue(btns[PAD.RT], trigDz);
    state.padOrbitZoom = isReplayPhoto ? lt - rt : Math.max(lt, cur[PAD.LB]) - Math.max(rt, cur[PAD.RB]);
    if (isReplayPhoto) {
      if (rising(PAD.LB)) dispatchOr(commandBus, CMD.PHOTO_STEP_FRAME, -1, () => {});
      if (rising(PAD.RB)) dispatchOr(commandBus, CMD.PHOTO_STEP_FRAME, 1, () => {});
    }
    if (rising(PAD.A) && commandBus?.hasHandler?.(CMD.PHOTO_CAPTURE)) commandBus.dispatch(CMD.PHOTO_CAPTURE);
    if (rising(PAD.Y))
      dispatchOr(commandBus, CMD.PHOTO_NEXT_TARGET, undefined, () => photoNextTarget(state, photo, sound));
    if (rising(PAD.X) || rising(PAD.R3))
      dispatchOr(commandBus, CMD.PHOTO_RESET_VIEW, undefined, () => photoResetView(photo, sound));
    if (rising(PAD.SELECT) || rising(PAD.L3) || rising(PAD.TOUCHPAD))
      dispatchOr(commandBus, CMD.PHOTO_TOGGLE_CHROME, undefined, () => photoToggleUi(state, photo));
    if (rising(PAD.B) || rising(PAD.START))
      dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => photo.togglePhotoMode());
  }

  function handlePhotoGamepad(pad) {
    state.padX = state.padY = state.padBank = state.padBoost = state.padBrake = 0;
    const stickDz = getStickDz();
    const trigDz = getTriggerDz();
    const curve = getCurve();
    const sens = getSensitivity();
    computeStick(pad.axes?.[0] || 0, pad.axes?.[1] || 0, 1, stickDz, _stickL, curve, sens);
    computeStick(pad.axes?.[2] || 0, pad.axes?.[3] || 0, 1, stickDz, _stickR, curve, sens);
    const useR = _stickR.x !== 0 || _stickR.y !== 0;
    const ox = useR ? _stickR.x : _stickL.x,
      oy = useR ? _stickR.y : _stickL.y;
    state.padOrbitX = ox === 0 && oy === 0 ? cur[PAD.RIGHT] - cur[PAD.LEFT] : ox;
    state.padOrbitY = ox === 0 && oy === 0 ? cur[PAD.UP] - cur[PAD.DOWN] : oy;
    handlePhotoButtons(pad.buttons || [], trigDz);
  }

  function handleTitleGamepad(dx, dy) {
    if ((dx !== 0 || dy !== 0) && !ui?.navigateStartGamepad?.(dx, dy))
      ui?.cycleFocus?.('start', dx + dy >= 0 ? 1 : -1);
    if (rising(PAD.X))
      return dispatchOr(commandBus, CMD.UI_OPEN_CONTROLS_SHOWCASE, undefined, () => ui?.openControlsShowcase?.());
    if (rising(PAD.Y) || rising(PAD.SELECT))
      return dispatchOr(commandBus, CMD.SETTINGS_TOGGLE, true, () => ui?.toggleSettings?.(true));
    if (
      (rising(PAD.START) || rising(PAD.A)) &&
      !ui?.activateStartGamepad?.() &&
      !ui?.activateFocusedButton?.('start')
    ) {
      const opts = ui?.getSelectedMissionOpts?.() ?? false;
      dispatchOr(commandBus, CMD.MISSION_START, opts, () => sim.startMission(opts));
    }
  }

  const closePause = () => dispatchOr(commandBus, CMD.SETTINGS_TOGGLE, false, () => ui?.toggleSettings?.(false));

  function handlePauseGamepad(dx, dy) {
    if (rising(PAD.LB)) dispatchOr(commandBus, CMD.UI_PAUSE_CYCLE_TAB, -1, () => ui?.cyclePauseTab?.(-1));
    else if (rising(PAD.RB)) dispatchOr(commandBus, CMD.UI_PAUSE_CYCLE_TAB, 1, () => ui?.cyclePauseTab?.(1));
    if ((dx !== 0 || dy !== 0) && !ui?.navigatePauseGamepad?.(dx, dy))
      ui?.cycleFocus?.('pause', dx + dy >= 0 ? 1 : -1);
    if (rising(PAD.B)) return ui?.backPauseGamepad ? ui.backPauseGamepad() : closePause();
    if (rising(PAD.START)) return closePause();
    if (rising(PAD.A) && !ui?.activatePauseGamepad?.() && !ui?.activateFocusedButton?.('pause')) closePause();
  }

  function handleReplayPopoverGamepad(dx, dy) {
    if (dx !== 0 || dy !== 0) ui?.navigateReplayGamepad?.(dx, dy);
    if (rising(PAD.B)) return ui?.backReplayGamepad?.();
    if (rising(PAD.A)) ui?.activateReplayGamepad?.();
  }

  function syncReplayTriggerLevels(pad) {
    const btns = pad?.buttons || [];
    const trigDz = getTriggerDz();
    prevReplayLt = readTriggerValue(btns[PAD.LT], trigDz) >= 0.5 ? 1 : 0;
    prevReplayRt = readTriggerValue(btns[PAD.RT], trigDz) >= 0.5 ? 1 : 0;
  }

  function applyReplayTriggerSeek(pad) {
    const prevLt = prevReplayLt;
    const prevRt = prevReplayRt;
    syncReplayTriggerLevels(pad);
    const ltRise = prevReplayLt === 1 && prevLt === 0;
    const rtRise = prevReplayRt === 1 && prevRt === 0;
    if (!ltRise && !rtRise) return;
    const dir = ltRise ? -1 : 1;
    if (state.userPaused || state.debugClockPaused) ui?.stepReplayFrame?.(dir);
    else ui?.seekReplaySeconds?.(dir * 5);
  }

  function handleReplayGamepad(pad, dx, dy, curState) {
    if (rising(PAD.START)) return dispatchOr(commandBus, CMD.PAUSE_TOGGLE, true, () => ui?.togglePause?.(true));
    if (rising(PAD.Y)) return ui?.toggleReplaySettings?.('main');
    if (ui?.isReplaySettingsOpen?.()) {
      syncReplayTriggerLevels(pad);
      return handleReplayPopoverGamepad(dx, dy);
    }
    if ((rising(PAD.X) || rising(PAD.TOUCHPAD)) && getStateCaps(curState).canPausePhoto)
      return dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => photo.togglePhotoMode());
    if (rising(PAD.SELECT)) return ui?.toggleReplayCleanHud?.();
    if (rising(PAD.B)) return ui?.toggleReplayPlayPause?.();
    if (rising(PAD.LB)) ui?.jumpReplaySector?.(-1);
    else if (rising(PAD.RB)) ui?.jumpReplaySector?.(1);
    applyReplayTriggerSeek(pad);
    if (dx !== 0 || dy !== 0) ui?.navigateReplayGamepad?.(dx, dy);
    if (rising(PAD.A) && !ui?.activateReplayGamepad?.()) ui?.toggleReplayPlayPause?.();
  }

  function detectShowcaseRollTap() {
    const dir = rising(PAD.RB) ? 1 : rising(PAD.LB) ? -1 : 0;
    if (dir === 0) return 0;
    const now = Date.now();
    if (dir === showcaseTapDir && now - showcaseTapTs <= SHOWCASE_ROLL_TAP_MS) {
      showcaseTapDir = 0;
      return dir;
    }
    showcaseTapDir = dir;
    showcaseTapTs = now;
    return 0;
  }

  function handleControlsShowcaseGamepad(pad, dir) {
    if (rising(PAD.START)) return ui?.backControlsShowcaseGamepad?.() || ui?.closeControlsShowcase?.();
    const dpadX = cur[PAD.RIGHT] - cur[PAD.LEFT];
    const dpadY = cur[PAD.DOWN] - cur[PAD.UP];
    if ((dpadX !== 0 || dpadY !== 0) && (dir.x !== 0 || dir.y !== 0)) {
      ui?.navigateControlsShowcaseGamepad?.(dir.x, dir.y);
    }
    computeStick(pad.axes?.[0] || 0, pad.axes?.[1] || 0, 1, getStickDz(), _stickL, getCurve(), getSensitivity());
    const btns = pad.buttons || [];
    const trigDz = getTriggerDz();
    if (rising(PAD.A) && ui?.activateControlsShowcaseGamepad?.()) return;
    _showcaseSample.steerX = _stickL.x;
    _showcaseSample.steerY = _stickL.y;
    _showcaseSample.bank = cur[PAD.RB] - cur[PAD.LB];
    _showcaseSample.boost = readTriggerValue(btns[PAD.RT], trigDz);
    _showcaseSample.brake = readTriggerValue(btns[PAD.LT], trigDz);
    _showcaseSample.fire = cur[PAD.A] === 1;
    _showcaseSample.lock = cur[PAD.X] === 1;
    _showcaseSample.rollDir = detectShowcaseRollTap();
    _showcaseSample.nova = rising(PAD.B);
    _showcaseSample.comms = rising(PAD.Y);
    _showcaseSample.camToggle = rising(PAD.SELECT) || rising(PAD.TOUCHPAD);
    ui?.feedControlsShowcaseGamepad?.(_showcaseSample);
  }

  function handleReplaysModalGamepad(dx, dy) {
    if (dx !== 0 || dy !== 0) ui?.navigateReplaysGamepad?.(dx, dy);
    if (rising(PAD.B) || rising(PAD.START)) return ui?.backReplaysGamepad?.() || ui?.closeReplaysModal?.();
    if (rising(PAD.A)) ui?.activateReplaysGamepad?.();
  }

  function handleEndGamepad(dx, dy, curState) {
    if (state.endScreenGuardTimer > 0) return;
    if ((rising(PAD.SELECT) || rising(PAD.TOUCHPAD)) && getStateCaps(curState).canPausePhoto)
      return dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => photo.togglePhotoMode());
    if (dx !== 0 || dy !== 0) ui?.cycleFocus?.('end', dx + dy >= 0 ? 1 : -1);
    if ((rising(PAD.START) || rising(PAD.A)) && !ui?.activateFocusedButton?.('end')) dispatchEndPrimary(curState);
  }

  function resolveMenuMode(curState) {
    if (ui?.isControlsShowcaseOpen?.()) return 'controlsShowcase';
    if (ui?.isReplaysModalOpen?.()) return 'replays';
    if (ui?.isPauseOpen?.() || ui?.isSettingsOpen?.()) return 'pause';
    if (curState !== GAME_STATE.PAUSED_PHOTO && ui?.isReplayBarOpen?.()) return 'replay';
    if (state.attractMode || curState === GAME_STATE.TITLE) return 'title';
    if (curState === GAME_STATE.GAME_OVER || curState === GAME_STATE.VICTORY) return 'end';
    return null;
  }

  function applyMenuScroll(mode, pad, dt) {
    if (mode === 'controlsShowcase') {
      const ry = pad.axes?.[3] || 0;
      const dz = getStickDz();
      if (Math.abs(ry) > dz)
        ui?.scrollMenuGamepad?.(Math.sign(ry) * ((Math.abs(ry) - dz) / (1 - dz)) * MENU_SCROLL_PX_PER_SEC * dt);
      return;
    }
    if (mode === 'pause' || mode === 'replays' || mode === 'title') {
      const scrollAxis = readMenuScrollAxis(pad, getStickDz(), getTriggerDz());
      if (scrollAxis !== 0) ui?.scrollMenuGamepad?.(scrollAxis * MENU_SCROLL_PX_PER_SEC * dt);
    }
  }

  function dispatchMenuMode(pad, curState, dt) {
    const mode = resolveMenuMode(curState);
    if (!mode) return false;
    resetFlightOutputs();
    const raw = readMenuRawDir(pad);
    const dir = repeater.step(raw.x, raw.y, dt, _menuDir);
    if (mode !== 'replay') prevReplayLt = prevReplayRt = 0;
    if (mode === 'controlsShowcase') handleControlsShowcaseGamepad(pad, dir);
    else if (mode === 'replays') handleReplaysModalGamepad(dir.x, dir.y);
    else if (mode === 'pause') handlePauseGamepad(dir.x, dir.y);
    else if (mode === 'replay') handleReplayGamepad(pad, dir.x, dir.y, curState);
    else if (mode === 'title') handleTitleGamepad(dir.x, dir.y);
    else handleEndGamepad(dir.x, dir.y, curState);
    if (mode === 'pause' && ui?.orbitShipPreviewGamepad) {
      readShipOrbitInputs(pad, getStickDz(), getTriggerDz(), _shipOrbit);
      if (
        (_shipOrbit.rx !== 0 || _shipOrbit.ry !== 0 || _shipOrbit.zoom !== 0) &&
        ui.orbitShipPreviewGamepad(_shipOrbit.rx, _shipOrbit.ry, _shipOrbit.zoom, dt)
      )
        return true;
    }
    applyMenuScroll(mode, pad, dt);
    return true;
  }

  function tryColdActivate() {
    const coldPad = firstConnectedPad(getPads());
    if (!coldPad || !hasPadActivity(coldPad, getStickDz(), getTriggerDz())) return null;
    active = inputNotified = true;
    syncFamily(coldPad);
    emitActivity(true, family, true);
    return coldPad;
  }

  function handleFlightSystem(caps) {
    if (rising(PAD.START)) handleStartPress();
    if ((rising(PAD.SELECT) || rising(PAD.TOUCHPAD)) && caps.canPausePhoto)
      dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => photo.togglePhotoMode());
    if (rising(PAD.Y)) dispatchOr(commandBus, CMD.COMMS_DISMISS, undefined, () => ui?.dismissComms?.());
  }

  function poll(dt = 1 / 60) {
    const pad = active ? firstConnectedPad(getPads()) : tryColdActivate();
    if (!pad) {
      if (active) release();
      return false;
    }
    syncFamily(pad);
    const anyRising = sampleButtons(pad);
    const axisThr = Math.max(PAD_AXIS_WAKE_MIN, getStickDz() + PAD_WAKE_MARGIN);
    if (
      !inputNotified &&
      (anyRising || Math.abs(pad.axes?.[0] || 0) > axisThr || Math.abs(pad.axes?.[1] || 0) > axisThr)
    ) {
      inputNotified = true;
      emitActivity(true, family, true);
    }
    const curState = state.fsm.current;
    if (dispatchMenuMode(pad, curState, dt)) {
      prev.set(cur);
      return true;
    }
    prevReplayLt = prevReplayRt = 0;
    repeater.reset();
    if (curState === GAME_STATE.PAUSED_PHOTO) {
      handlePhotoGamepad(pad);
      prev.set(cur);
      return true;
    }
    if (curState === GAME_STATE.DYING_DIVE || curState === GAME_STATE.DYING_DETONATE) {
      resetFlightOutputs();
      if ((rising(PAD.SELECT) || rising(PAD.TOUCHPAD)) && getStateCaps(curState).canPausePhoto)
        dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => photo.togglePhotoMode());
      prev.set(cur);
      return true;
    }
    const caps = getStateCaps(curState);
    state.padOrbitX = state.padOrbitY = state.padOrbitZoom = 0;
    readSteer(pad);
    handleWeapons();
    handleFlight(pad);
    handleFlightSystem(caps);
    prev.set(cur);
    return true;
  }

  win.addEventListener('gamepadconnected', (e) => {
    active = true;
    inputNotified = false;
    const pad = e?.gamepad || firstConnectedPad(getPads());
    if (pad) syncFamily(pad);
    emitActivity(true, family, false);
  });
  win.addEventListener('gamepaddisconnected', (e) => {
    const rem = e?.gamepad ? firstConnectedPad(getPads(), e.gamepad.index) : null;
    if (rem) return syncFamily(rem);
    active = inputNotified = false;
    genericAdapter = state.gamepadGeneric = false;
    lastPadId = null;
    release();
    emitActivity(false, family, false);
  });

  return {
    poll,
    isActive: () => active,
    getFamily: () => family,
    isGenericAdapter: () => genericAdapter,
    release,
    resetInputNotified: () => {
      inputNotified = false;
    },
  };
}
