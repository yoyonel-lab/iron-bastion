import { computeStick } from './steer.js';
import { clamp } from '../core/math.js';
import { isTouchPreferred } from '../core/device.js';
import { getStateCaps } from '../core/gameFsm.js';
import { CMD } from '../core/commandBus.js';
import { INPUT_SOURCE } from '../core/tickInputQueue.js';
import {
  dispatchOr,
  triggerBarrelRoll,
  pressBankButton,
  beginLock,
  releaseHomingLock,
  setFire,
  setVirtualKey,
  photoNextTarget,
  photoResetView,
  photoToggleUi,
} from './actions.js';
import { NOOP_HAPTICS } from './haptics.js';

export const STICK_RADIUS_PX = 56;
export const SWIPE_MIN_PX = 56;
export const SWIPE_MAX_MS = 600;
const SWIPE_AXIS_RATIO = 1.5;
const TAP_SKIP_MAX_PX = 24;

/** Touch controller: floating virtual joystick, action buttons, lateral-swipe roll & Photo bar. */
export function createTouchControls({
  state,
  kin,
  keys,
  sound,
  sim,
  photo,
  ui = null,
  commandBus = null,
  tickInputQueue = null,
  settings,
  haptics = NOOP_HAPTICS,
  onTouchWake = null,
  win = globalThis.window,
}) {
  const doc = win.document;
  const $ = (id) => doc.getElementById(id);
  const root = $('touch-controls'),
    steerZone = $('touch-steer-zone'),
    actionZone = $('touch-action-zone'),
    stickBase = $('touch-stick-base'),
    stickKnob = $('touch-stick-knob');

  const stick = { id: null, ox: 0, oy: 0 };
  const swipe = { id: null, x: 0, y: 0, t: 0, done: false };
  const out = { knobX: 0, knobY: 0, x: 0, y: 0 };
  let enabled = false,
    bankLHeld = false,
    bankRHeld = false;
  const heldButtons = [];

  const radius = () => STICK_RADIUS_PX * settings.touchScale;
  const syncTouchBank = () => {
    state.touchBank = (bankLHeld ? 1 : 0) - (bankRHeld ? 1 : 0);
  };

  function updateStick(e) {
    computeStick(e.clientX - stick.ox, e.clientY - stick.oy, radius(), 0.14, out);
    state.touchX = out.x;
    state.touchY = out.y;
    stickKnob.style.transform = `translate(${out.knobX}px, ${out.knobY}px)`;
  }

  function releaseStick() {
    stick.id = null;
    state.touchX = state.touchY = 0;
    stickBase.classList.remove('active');
    stickBase.style.left = stickBase.style.top = '';
    stickKnob.style.transform = 'translate(0px, 0px)';
  }

  steerZone.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (stick.id !== null) return;
    stick.id = e.pointerId;
    steerZone.setPointerCapture(e.pointerId);
    const rect = steerZone.getBoundingClientRect(),
      r = radius();
    stick.ox = clamp(e.clientX, rect.left + r, rect.left + rect.width - r);
    stick.oy = clamp(e.clientY, rect.top + r, rect.top + rect.height - r);
    stickBase.style.left = `${stick.ox - rect.left}px`;
    stickBase.style.top = `${stick.oy - rect.top}px`;
    stickBase.classList.add('active');
    updateStick(e);
  });
  steerZone.addEventListener('pointermove', (e) => {
    if (e.pointerId === stick.id) updateStick(e);
  });
  const onStickUp = (e) => {
    if (e.pointerId === stick.id) releaseStick();
  };
  steerZone.addEventListener('pointerup', onStickUp);
  steerZone.addEventListener('pointercancel', onStickUp);

  function trySkipTransition() {
    if (!getStateCaps(state.fsm.current).canSkipTransition) return false;
    if (tickInputQueue) tickInputQueue.queueSkipTransition();
    else dispatchOr(commandBus, CMD.TRANSITION_SKIP, undefined, () => sim.skipTransition?.());
    return true;
  }

  actionZone.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (swipe.id !== null) return;
    Object.assign(swipe, { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, done: false });
    actionZone.setPointerCapture(e.pointerId);
  });
  actionZone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== swipe.id || swipe.done) return;
    const dx = e.clientX - swipe.x,
      dy = e.clientY - swipe.y;
    if (
      e.timeStamp - swipe.t <= SWIPE_MAX_MS &&
      Math.abs(dx) >= SWIPE_MIN_PX &&
      Math.abs(dx) > Math.abs(dy) * SWIPE_AXIS_RATIO
    ) {
      swipe.done = true;
      const code = dx < 0 ? 'KeyQ' : 'KeyE';
      if (tickInputQueue) tickInputQueue.queueBarrelRoll(code === 'KeyQ' ? 1 : -1);
      else triggerBarrelRoll(code, state, kin, sound, haptics);
    }
  });
  const onSwipeUp = (e) => {
    if (e.pointerId !== swipe.id) return;
    if (
      !swipe.done &&
      e.type === 'pointerup' &&
      Math.hypot((e.clientX ?? swipe.x) - swipe.x, (e.clientY ?? swipe.y) - swipe.y) <= TAP_SKIP_MAX_PX
    )
      trySkipTransition();
    swipe.id = null;
  };
  actionZone.addEventListener('pointerup', onSwipeUp);
  actionZone.addEventListener('pointercancel', onSwipeUp);

  function bindHold(id, onDown, onUp) {
    const el = $(id);
    if (!el) return;
    const btn = { el, pid: null, onUp };
    heldButtons.push(btn);
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.pid !== null) return;
      btn.pid = e.pointerId;
      el.setPointerCapture(e.pointerId);
      el.classList.add('pressed');
      onDown();
    });
    const end = (e) => {
      if (e.pointerId !== btn.pid) return;
      btn.pid = null;
      el.classList.remove('pressed');
      onUp();
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  const noop = () => {};
  const bindTap = (id, fn) => bindHold(id, fn, noop);
  const bindBank = (id, isLeft) =>
    bindHold(
      id,
      () => {
        if (isLeft) bankLHeld = true;
        else bankRHeld = true;
        syncTouchBank();
        if (tickInputQueue) tickInputQueue.queueBankTap(isLeft ? 1 : -1);
        else pressBankButton(isLeft ? 'KeyQ' : 'KeyE', state, kin, sound, haptics);
      },
      () => {
        if (isLeft) bankLHeld = false;
        else bankRHeld = false;
        syncTouchBank();
      }
    );

  bindHold(
    'touch-btn-fire',
    () => {
      if (tickInputQueue) {
        tickInputQueue.beginLock(INPUT_SOURCE.TOUCH);
        tickInputQueue.setFire(INPUT_SOURCE.TOUCH, true);
      } else {
        beginLock(state);
        setFire(state, true);
      }
    },
    () => {
      if (tickInputQueue) {
        tickInputQueue.releaseLock(INPUT_SOURCE.TOUCH);
        tickInputQueue.setFire(INPUT_SOURCE.TOUCH, false);
      } else {
        releaseHomingLock(state, sim);
        setFire(state, false);
      }
    }
  );
  bindHold(
    'touch-btn-boost',
    () => {
      trySkipTransition();
      setVirtualKey(keys, 'Space', true);
    },
    () => setVirtualKey(keys, 'Space', false)
  );
  bindHold(
    'touch-btn-brake',
    () => setVirtualKey(keys, 'KeyC', true),
    () => setVirtualKey(keys, 'KeyC', false)
  );
  bindBank('touch-btn-bank-l', true);
  bindBank('touch-btn-bank-r', false);
  bindTap('touch-btn-bomb', () => (tickInputQueue ? tickInputQueue.queueNovaBomb() : sim.triggerNovaBomb()));
  bindTap('touch-btn-photo', () =>
    dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => photo.togglePhotoMode())
  );
  bindTap('touch-btn-pause', () => {
    releaseAll();
    dispatchOr(commandBus, CMD.PAUSE_TOGGLE, undefined, () => ui?.togglePause?.());
  });
  bindTap('touch-photo-next', () =>
    dispatchOr(commandBus, CMD.PHOTO_NEXT_TARGET, undefined, () => photoNextTarget(state, photo, sound))
  );
  bindTap('touch-photo-reset', () =>
    dispatchOr(commandBus, CMD.PHOTO_RESET_VIEW, undefined, () => photoResetView(photo, sound))
  );
  bindTap('touch-photo-hide', () =>
    dispatchOr(commandBus, CMD.PHOTO_TOGGLE_CHROME, undefined, () => photoToggleUi(state, photo))
  );
  bindTap('touch-photo-resume', () =>
    dispatchOr(commandBus, CMD.PHOTO_TOGGLE, undefined, () => photo.togglePhotoMode())
  );

  function releaseAll() {
    releaseStick();
    swipe.id = null;
    bankLHeld = bankRHeld = false;
    state.touchBank = 0;
    for (const btn of heldButtons) {
      if (btn.pid === null) continue;
      btn.pid = null;
      btn.el.classList.remove('pressed');
      btn.onUp();
    }
  }

  function applySettings() {
    root.style.setProperty('--touch-scale', String(settings.touchScale));
    root.style.setProperty('--touch-opacity', String(settings.touchOpacity));
    root.classList.toggle('left-handed', Boolean(settings.touchLeftHanded));
    if (enabled) state.autoFire = Boolean(settings.autoFire);
  }

  function enable() {
    if (enabled) return;
    enabled = true;
    doc.body.classList.add('touch-mode');
    applySettings();
  }

  function disable() {
    if (!enabled) return;
    enabled = false;
    doc.body.classList.remove('touch-mode');
    state.autoFire = false;
    releaseAll();
  }

  win.addEventListener('blur', releaseAll);
  win.addEventListener('pointerdown', (e) => {
    if (!enabled && e.pointerType === 'touch') {
      enable();
      onTouchWake?.();
    }
  });
  applySettings();
  if (isTouchPreferred(win)) enable();

  return {
    enable,
    disable,
    setGamepadOverride: (active) => {
      if (active && enabled) disable();
    },
    applySettings,
    releaseAll,
    isEnabled: () => enabled,
  };
}
