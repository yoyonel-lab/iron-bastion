import { computeStick } from './steer.js';
import { GAME_STATE } from '../core/gameFsm.js';
import {
  pressBankButton,
  beginLock,
  releaseHomingLock,
  setFire,
  setVirtualKey,
  photoNextTarget,
} from './actions.js';
import { NOOP_HAPTICS } from './haptics.js';
import {
  START_BTNS,
  END_BTNS,
  PAUSE_BTNS,
  cycleStartFocus,
  cycleEndFocus,
  cyclePauseFocus,
} from './keyboardMouse.js';

/** Standard Gamepad API mapping (Xbox / PlayStation / most Bluetooth pads in "standard" layout). */
export const PAD = Object.freeze({
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  START: 9,
  UP: 12,
  DOWN: 13,
  LEFT: 14,
  RIGHT: 15,
});

const BUTTON_COUNT = 17;
const STICK_DEADZONE = 0.18;
const _stick = { knobX: 0, knobY: 0, x: 0, y: 0 };

const TRIGGER_DEADZONE = 0.08;

function readTriggerValue(btn) {
  if (!btn) return 0;
  const raw = typeof btn.value === 'number' ? btn.value : btn.pressed ? 1 : 0;
  if (raw <= TRIGGER_DEADZONE) return 0;
  const scaled = (raw - TRIGGER_DEADZONE) / (1 - TRIGGER_DEADZONE);
  return scaled >= 1 ? 1 : scaled;
}

function firstConnectedPad(pads) {
  if (!pads) return null;
  for (let i = 0; i < pads.length; i++) {
    if (pads[i] && pads[i].connected !== false) return pads[i];
  }
  return null;
}

/**
 * Polled gamepad controller. Zero per-frame allocation once a pad is connected;
 * polling is skipped entirely until the browser reports a `gamepadconnected` event.
 */
export function createGamepadController({
  state,
  kin,
  keys,
  sound,
  sim,
  photo,
  ui = null,
  haptics = NOOP_HAPTICS,
  getPads = () => globalThis.navigator?.getGamepads?.() ?? null,
  win = globalThis.window,
}) {
  const cur = new Uint8Array(BUTTON_COUNT);
  const prev = new Uint8Array(BUTTON_COUNT);
  let active = false;

  const rising = (i) => cur[i] === 1 && prev[i] === 0;
  const falling = (i) => cur[i] === 0 && prev[i] === 1;

  function sampleButtons(pad) {
    for (let i = 0; i < BUTTON_COUNT; i++) {
      cur[i] = pad.buttons[i] && pad.buttons[i].pressed ? 1 : 0;
    }
  }

  function readSteer(pad) {
    computeStick(pad.axes[0] || 0, pad.axes[1] || 0, 1, STICK_DEADZONE, _stick);
    let x = _stick.x;
    let y = _stick.y;
    if (x === 0 && y === 0) {
      x = cur[PAD.RIGHT] - cur[PAD.LEFT];
      y = cur[PAD.UP] - cur[PAD.DOWN];
    }
    state.padX = x;
    state.padY = y;
  }

  function handleWeapons() {
    if (rising(PAD.A)) setFire(state, true);
    else if (falling(PAD.A)) setFire(state, false);
    if (rising(PAD.X)) beginLock(state);
    else if (falling(PAD.X)) releaseHomingLock(state, sim);
    if (rising(PAD.B)) sim.triggerNovaBomb();
  }

  function handleFlight(pad) {
    state.padBoost = readTriggerValue(pad.buttons[PAD.RT]);
    state.padBrake = readTriggerValue(pad.buttons[PAD.LT]);
    if (cur[PAD.RT] !== prev[PAD.RT]) setVirtualKey(keys, 'Space', cur[PAD.RT] === 1);
    if (cur[PAD.LT] !== prev[PAD.LT]) setVirtualKey(keys, 'KeyC', cur[PAD.LT] === 1);
    state.padBank = cur[PAD.LB] - cur[PAD.RB];
    if (rising(PAD.LB)) pressBankButton('KeyQ', state, kin, sound, haptics);
    if (rising(PAD.RB)) pressBankButton('KeyE', state, kin, sound, haptics);
  }

  function handleStartPress() {
    const curState = state.fsm.current;
    if (curState === GAME_STATE.TITLE || state.attractMode) {
      sim.startMission(false);
      return;
    }
    if (curState === GAME_STATE.DYING_DIVE || curState === GAME_STATE.DYING_DETONATE) return;
    if (curState === GAME_STATE.GAME_OVER || curState === GAME_STATE.VICTORY) {
      if (state.endScreenGuardTimer > 0) return;
      if (curState === GAME_STATE.GAME_OVER) sim.retrySector?.();
      else sim.startMission(false);
      return;
    }
    if (ui?.togglePause && curState !== GAME_STATE.PAUSED_PHOTO) {
      ui.togglePause();
      return;
    }
    photo.togglePhotoMode();
  }

  function handleSystem() {
    if (rising(PAD.START)) handleStartPress();
    if (rising(PAD.Y) && state.fsm.current === GAME_STATE.PAUSED_PHOTO) photoNextTarget(state, photo, sound);
  }

  function release() {
    state.padX = 0;
    state.padY = 0;
    state.padBank = 0;
    state.padBoost = 0;
    state.padBrake = 0;
    state.bankTapTimer = 0;
    state.bankTapDir = 0;
    setVirtualKey(keys, 'Space', false);
    setVirtualKey(keys, 'KeyC', false);
    prev.fill(0);
    cur.fill(0);
  }

  function activateFocusedButton(allowedIds, fallbackFn) {
    const activeEl = globalThis.document?.activeElement;
    if (activeEl && allowedIds.includes(activeEl.id) && typeof activeEl.click === 'function') {
      activeEl.click();
      return;
    }
    fallbackFn?.();
  }

  function handleTitleGamepad() {
    if (rising(PAD.RIGHT) || rising(PAD.DOWN)) cycleStartFocus(1);
    else if (rising(PAD.LEFT) || rising(PAD.UP)) cycleStartFocus(-1);
    if (rising(PAD.START) || rising(PAD.A)) activateFocusedButton(START_BTNS, () => sim.startMission(false));
  }

  function handlePauseGamepad() {
    if (rising(PAD.LB)) ui?.cyclePauseTab?.(-1);
    else if (rising(PAD.RB)) ui?.cyclePauseTab?.(1);
    if (rising(PAD.RIGHT) || rising(PAD.DOWN)) cyclePauseFocus(1);
    else if (rising(PAD.LEFT) || rising(PAD.UP)) cyclePauseFocus(-1);
    if (rising(PAD.START) || rising(PAD.B)) {
      ui?.toggleSettings?.(false);
      return;
    }
    if (rising(PAD.A)) activateFocusedButton(PAUSE_BTNS, () => ui?.toggleSettings?.(false));
  }

  function handleEndGamepad(curState) {
    if (state.endScreenGuardTimer > 0) return;
    if (rising(PAD.RIGHT) || rising(PAD.DOWN)) cycleEndFocus(1);
    else if (rising(PAD.LEFT) || rising(PAD.UP)) cycleEndFocus(-1);
    if (rising(PAD.START) || rising(PAD.A)) {
      activateFocusedButton(END_BTNS, () => {
        if (curState === GAME_STATE.GAME_OVER) sim.retrySector?.();
        else sim.startMission(false);
      });
    }
  }

  function poll() {
    if (!active) return false;
    const pad = firstConnectedPad(getPads());
    if (!pad) {
      release();
      return false;
    }
    sampleButtons(pad);
    if (ui?.isPauseOpen?.() || ui?.isSettingsOpen?.()) {
      handlePauseGamepad();
      prev.set(cur);
      return true;
    }
    const curState = state.fsm.current;
    if (state.attractMode || curState === GAME_STATE.TITLE) {
      handleTitleGamepad();
      prev.set(cur);
      return true;
    }
    if (curState === GAME_STATE.GAME_OVER || curState === GAME_STATE.VICTORY) {
      handleEndGamepad(curState);
      prev.set(cur);
      return true;
    }
    readSteer(pad);
    handleWeapons();
    handleFlight(pad);
    handleSystem();
    prev.set(cur);
    return true;
  }

  win.addEventListener('gamepadconnected', () => {
    active = true;
  });
  win.addEventListener('gamepaddisconnected', () => {
    active = false;
    release();
  });

  return { poll, isActive: () => active };
}
