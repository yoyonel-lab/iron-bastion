import { computeStick } from './steer.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { CMD } from '../core/commandBus.js';
import { INPUT_SOURCE } from '../core/tickInputQueue.js';
import { PAD, PAD_BUTTON_COUNT, detectGamepadFamily } from '../core/gamepadProfile.js';
import {
  pressBankButton,
  beginLock,
  releaseHomingLock,
  setFire,
  photoNextTarget,
  photoResetView,
  photoToggleUi,
} from './actions.js';
import { NOOP_HAPTICS } from './haptics.js';

export { PAD };

const STICK_DEADZONE = 0.18;
const TRIGGER_DEADZONE = 0.08;
const MENU_AXIS_THRESHOLD = 0.55;
const MENU_REPEAT_INITIAL_SEC = 0.36;
const MENU_REPEAT_RATE_SEC = 0.11;

const _stickL = { knobX: 0, knobY: 0, x: 0, y: 0 };
const _stickR = { knobX: 0, knobY: 0, x: 0, y: 0 };
const _rawMenuDir = { x: 0, y: 0 };
const _menuDir = { x: 0, y: 0 };
const _actEv = { active: false, family: 'xbox', hasInput: false };

function readTriggerValue(btn) {
  if (!btn) return 0;
  const raw = typeof btn.value === 'number' ? btn.value : btn.pressed ? 1 : 0;
  if (raw <= TRIGGER_DEADZONE) return 0;
  const scaled = (raw - TRIGGER_DEADZONE) / (1 - TRIGGER_DEADZONE);
  return scaled >= 1 ? 1 : scaled;
}

function firstConnectedPad(pads, excludeIndex = -1) {
  if (!pads) return null;
  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    if (p && p.connected !== false && p.index !== excludeIndex) return p;
  }
  return null;
}

function hasPadActivity(pad) {
  const btns = pad.buttons;
  if (btns) {
    const n = Math.min(PAD_BUTTON_COUNT, btns.length);
    for (let i = 0; i < n; i++) {
      if (btns[i]?.pressed || (btns[i]?.value ?? 0) > 0.25) return true;
    }
  }
  const axes = pad.axes;
  if (axes) {
    const m = Math.min(4, axes.length);
    for (let i = 0; i < m; i++) {
      if (Math.abs(axes[i] || 0) > 0.35) return true;
    }
  }
  return false;
}

function dispatchOr(bus, cmd, payload, fallback) {
  if (bus?.hasHandler?.(cmd)) return bus.dispatch(cmd, payload);
  return fallback();
}

function createMenuRepeater() {
  let prevX = 0;
  let prevY = 0;
  let holdTimer = 0;
  let repeating = false;

  return {
    reset() {
      prevX = 0;
      prevY = 0;
      holdTimer = 0;
      repeating = false;
    },
    step(rawX, rawY, dt, out) {
      out.x = 0;
      out.y = 0;
      if (rawX === 0 && rawY === 0) {
        this.reset();
        return out;
      }
      if (rawX !== prevX || rawY !== prevY) {
        prevX = rawX;
        prevY = rawY;
        holdTimer = 0;
        repeating = false;
        out.x = rawX;
        out.y = rawY;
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
 * Polled gamepad controller (DualShock 4 / DualSense / Xbox / generic W3C standard).
 * Zero per-frame allocation, zero direct DOM access; delegates menus to `ui` and discrete actions to `commandBus`.
 */
export function createGamepadController({
  state,
  kin,
  sound,
  sim,
  photo,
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
  let active = false;
  let family = state.gamepadFamily || 'xbox';
  let lastPadId = null;
  let audioUnlocked = false;
  let inputNotified = false;

  const rising = (i) => cur[i] === 1 && prev[i] === 0;
  const falling = (i) => cur[i] === 0 && prev[i] === 1;

  function emitActivity(isAct, fam, hasInp) {
    if (!onActivityChange) return;
    _actEv.active = isAct;
    _actEv.family = fam;
    _actEv.hasInput = hasInp;
    onActivityChange(_actEv);
  }

  function syncFamily(pad) {
    const id = pad?.id || '';
    if (id === lastPadId && state.gamepadFamily === family) return;
    lastPadId = id;
    const next = detectGamepadFamily(id);
    if (next === family && state.gamepadFamily === next) return;
    family = next;
    state.gamepadFamily = next;
    emitActivity(active, family, false);
  }

  function sampleButtons(pad) {
    let anyRising = false;
    const btns = pad.buttons || [];
    for (let i = 0; i < PAD_BUTTON_COUNT; i++) {
      const pressed = btns[i] && btns[i].pressed ? 1 : 0;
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
    state.padX = 0;
    state.padY = 0;
    state.padBank = 0;
    state.padBoost = 0;
    state.padBrake = 0;
    state.padOrbitX = 0;
    state.padOrbitY = 0;
    state.padOrbitZoom = 0;
  }

  function release() {
    resetFlightOutputs();
    if (tickInputQueue) {
      tickInputQueue.setFire(INPUT_SOURCE.PAD, false);
      tickInputQueue.releaseLock(INPUT_SOURCE.PAD);
    }
    state.bankTapTimer = 0;
    state.bankTapDir = 0;
    repeater.reset();
    prev.fill(0);
    cur.fill(0);
  }

  function readMenuRawDir(pad) {
    const dpadX = cur[PAD.RIGHT] - cur[PAD.LEFT];
    const dpadY = cur[PAD.DOWN] - cur[PAD.UP];
    if (dpadX !== 0 || dpadY !== 0) {
      _rawMenuDir.x = dpadX;
      _rawMenuDir.y = dpadY;
      return _rawMenuDir;
    }
    const ax = pad.axes?.[0] || 0;
    const ay = pad.axes?.[1] || 0;
    _rawMenuDir.x = ax > MENU_AXIS_THRESHOLD ? 1 : ax < -MENU_AXIS_THRESHOLD ? -1 : 0;
    _rawMenuDir.y = ay > MENU_AXIS_THRESHOLD ? 1 : ay < -MENU_AXIS_THRESHOLD ? -1 : 0;
    return _rawMenuDir;
  }

  function readSteer(pad) {
    computeStick(pad.axes?.[0] || 0, pad.axes?.[1] || 0, 1, STICK_DEADZONE, _stickL);
    let x = _stickL.x;
    let y = _stickL.y;
    if (x === 0 && y === 0) {
      x = cur[PAD.RIGHT] - cur[PAD.LEFT];
      y = cur[PAD.UP] - cur[PAD.DOWN];
    }
    state.padX = x;
    state.padY = y;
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
    state.padBoost = readTriggerValue(btns[PAD.RT]);
    state.padBrake = readTriggerValue(btns[PAD.LT]);
    state.padBank = cur[PAD.LB] - cur[PAD.RB];
    if (tickInputQueue) {
      if (rising(PAD.LB)) tickInputQueue.queueBankTap(1);
      if (rising(PAD.RB)) tickInputQueue.queueBankTap(-1);
      return;
    }
    if (rising(PAD.LB)) pressBankButton('KeyQ', state, kin, sound, haptics);
    if (rising(PAD.RB)) pressBankButton('KeyE', state, kin, sound, haptics);
  }

  function handleStartPress() {
    const curState = state.fsm.current;
    if (curState === GAME_STATE.TITLE || state.attractMode) {
      const opts = ui?.getSelectedMissionOpts?.() ?? false;
      dispatchOr(commandBus, CMD.MISSION_START, opts, () => sim.startMission(opts));
      return;
    }
    if (curState === GAME_STATE.DYING_DIVE || curState === GAME_STATE.DYING_DETONATE) return;
    if (curState === GAME_STATE.GAME_OVER || curState === GAME_STATE.VICTORY) {
      if (state.endScreenGuardTimer > 0) return;
      if (curState === GAME_STATE.GAME_OVER) {
        dispatchOr(commandBus, CMD.MISSION_RETRY, undefined, () => sim.retrySector?.());
      } else {
        dispatchOr(commandBus, CMD.MISSION_START, false, () => sim.startMission(false));
      }
      return;
    }
    if (commandBus?.hasHandler?.(CMD.PAUSE_TOGGLE) || ui?.togglePause) {
      dispatchOr(commandBus, CMD.PAUSE_TOGGLE, undefined, () => ui.togglePause());
      return;
    }
    photo.togglePhotoMode();
  }

  function handleFlightSystem(caps) {
    if (rising(PAD.START)) handleStartPress();
    if ((rising(PAD.SELECT) || rising(PAD.TOUCHPAD)) && caps.canPausePhoto) {
      dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => photo.togglePhotoMode());
    }
    if (rising(PAD.Y)) {
      dispatchOr(commandBus, CMD.COMMS_DISMISS, undefined, () => ui?.dismissComms?.());
    }
  }

  function handlePhotoGamepad(pad) {
    state.padX = 0;
    state.padY = 0;
    state.padBank = 0;
    state.padBoost = 0;
    state.padBrake = 0;
    computeStick(pad.axes?.[0] || 0, pad.axes?.[1] || 0, 1, STICK_DEADZONE, _stickL);
    computeStick(pad.axes?.[2] || 0, pad.axes?.[3] || 0, 1, STICK_DEADZONE, _stickR);
    let ox = _stickR.x !== 0 || _stickR.y !== 0 ? _stickR.x : _stickL.x;
    let oy = _stickR.x !== 0 || _stickR.y !== 0 ? _stickR.y : _stickL.y;
    if (ox === 0 && oy === 0) {
      ox = cur[PAD.RIGHT] - cur[PAD.LEFT];
      oy = cur[PAD.UP] - cur[PAD.DOWN];
    }
    state.padOrbitX = ox;
    state.padOrbitY = oy;
    const btns = pad.buttons || [];
    const zoomIn = Math.max(readTriggerValue(btns[PAD.RT]), cur[PAD.RB]);
    const zoomOut = Math.max(readTriggerValue(btns[PAD.LT]), cur[PAD.LB]);
    state.padOrbitZoom = zoomOut - zoomIn;

    if (rising(PAD.Y)) {
      dispatchOr(commandBus, CMD.PHOTO_NEXT_TARGET, undefined, () => photoNextTarget(state, photo, sound));
    }
    if (rising(PAD.X) || rising(PAD.R3)) {
      dispatchOr(commandBus, CMD.PHOTO_RESET_VIEW, undefined, () => photoResetView(photo, sound));
    }
    if (rising(PAD.SELECT) || rising(PAD.L3) || rising(PAD.TOUCHPAD)) {
      dispatchOr(commandBus, CMD.PHOTO_TOGGLE_CHROME, undefined, () => photoToggleUi(state, photo));
    }
    if (rising(PAD.B) || rising(PAD.START)) {
      dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => photo.togglePhotoMode());
    }
  }

  function handleTitleGamepad(dx, dy) {
    if ((dx !== 0 || dy !== 0) && !ui?.navigateStartGamepad?.(dx, dy)) {
      ui?.cycleFocus?.('start', dx + dy >= 0 ? 1 : -1);
    }
    if (rising(PAD.Y) || rising(PAD.SELECT)) {
      dispatchOr(commandBus, CMD.SETTINGS_TOGGLE, true, () => ui?.toggleSettings?.(true));
      return;
    }
    if (rising(PAD.START) || rising(PAD.A)) {
      const activated = ui?.activateStartGamepad?.() || ui?.activateFocusedButton?.('start');
      if (!activated) {
        const opts = ui?.getSelectedMissionOpts?.() ?? false;
        dispatchOr(commandBus, CMD.MISSION_START, opts, () => sim.startMission(opts));
      }
    }
  }

  function closePauseFromGamepad() {
    dispatchOr(commandBus, CMD.SETTINGS_TOGGLE, false, () => ui?.toggleSettings?.(false));
  }

  function stepPauseDir(dx, dy) {
    if (dx === 0 && dy === 0) return;
    if (!ui?.navigatePauseGamepad?.(dx, dy)) {
      ui?.cycleFocus?.('pause', dx + dy >= 0 ? 1 : -1);
    }
  }

  function handlePauseGamepad(dx, dy) {
    if (rising(PAD.LB)) dispatchOr(commandBus, CMD.UI_PAUSE_CYCLE_TAB, -1, () => ui?.cyclePauseTab?.(-1));
    else if (rising(PAD.RB)) dispatchOr(commandBus, CMD.UI_PAUSE_CYCLE_TAB, 1, () => ui?.cyclePauseTab?.(1));
    stepPauseDir(dx, dy);
    if (rising(PAD.B)) {
      if (ui?.backPauseGamepad) ui.backPauseGamepad();
      else closePauseFromGamepad();
      return;
    }
    if (rising(PAD.START)) {
      closePauseFromGamepad();
      return;
    }
    if (rising(PAD.A) && !ui?.activatePauseGamepad?.() && !ui?.activateFocusedButton?.('pause')) {
      closePauseFromGamepad();
    }
  }

  function handleEndGamepad(curState, dx, dy) {
    if (state.endScreenGuardTimer > 0) return;
    if (dx !== 0 || dy !== 0) {
      ui?.cycleFocus?.('end', dx + dy >= 0 ? 1 : -1);
    }
    if ((rising(PAD.START) || rising(PAD.A)) && !ui?.activateFocusedButton?.('end')) {
      if (curState === GAME_STATE.GAME_OVER) {
        dispatchOr(commandBus, CMD.MISSION_RETRY, undefined, () => sim.retrySector?.());
      } else {
        dispatchOr(commandBus, CMD.MISSION_START, false, () => sim.startMission(false));
      }
    }
  }

  function dispatchMenuMode(pad, curState, dt) {
    const isPause = Boolean(ui?.isPauseOpen?.() || ui?.isSettingsOpen?.());
    const isTitle = !isPause && (state.attractMode || curState === GAME_STATE.TITLE);
    const isEnd = !isPause && !isTitle && (curState === GAME_STATE.GAME_OVER || curState === GAME_STATE.VICTORY);
    if (!isPause && !isTitle && !isEnd) return false;
    resetFlightOutputs();
    const raw = readMenuRawDir(pad);
    const dir = repeater.step(raw.x, raw.y, dt, _menuDir);
    if (isPause) handlePauseGamepad(dir.x, dir.y);
    else if (isTitle) handleTitleGamepad(dir.x, dir.y);
    else handleEndGamepad(curState, dir.x, dir.y);
    return true;
  }

  function tryColdActivate() {
    const coldPad = firstConnectedPad(getPads());
    if (!coldPad || !hasPadActivity(coldPad)) return null;
    active = true;
    inputNotified = true;
    syncFamily(coldPad);
    emitActivity(true, family, true);
    return coldPad;
  }

  function poll(dt = 1 / 60) {
    const pad = active ? firstConnectedPad(getPads()) : tryColdActivate();
    if (!pad) {
      if (active) release();
      return false;
    }
    syncFamily(pad);
    const anyRising = sampleButtons(pad);
    if (
      !inputNotified &&
      (anyRising || Math.abs(pad.axes?.[0] || 0) > 0.35 || Math.abs(pad.axes?.[1] || 0) > 0.35)
    ) {
      inputNotified = true;
      emitActivity(true, family, true);
    }
    const curState = state.fsm.current;
    if (dispatchMenuMode(pad, curState, dt)) {
      prev.set(cur);
      return true;
    }
    repeater.reset();
    if (curState === GAME_STATE.PAUSED_PHOTO) {
      handlePhotoGamepad(pad);
      prev.set(cur);
      return true;
    }
    if (curState === GAME_STATE.DYING_DIVE || curState === GAME_STATE.DYING_DETONATE) {
      resetFlightOutputs();
      prev.set(cur);
      return true;
    }
    const caps = getStateCaps(curState);
    state.padOrbitX = 0;
    state.padOrbitY = 0;
    state.padOrbitZoom = 0;
    readSteer(pad);
    if (caps.canSkipTransition && rising(PAD.A)) {
      if (tickInputQueue) tickInputQueue.queueSkipTransition();
      else dispatchOr(commandBus, CMD.TRANSITION_SKIP, undefined, () => sim.skipTransition?.());
    } else {
      handleWeapons();
    }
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
    if (rem) {
      syncFamily(rem);
      return;
    }
    active = false;
    inputNotified = false;
    release();
    emitActivity(false, family, false);
  });

  return {
    poll,
    isActive: () => active,
    getFamily: () => family,
    release,
    resetInputNotified: () => {
      inputNotified = false;
    },
  };
}
