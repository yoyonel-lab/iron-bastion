import { computeStick } from './steer.js';
import { clamp } from '../core/math.js';
import { isTouchPreferred } from '../core/device.js';
import { getStateCaps } from '../core/gameFsm.js';
import { CMD } from '../core/commandBus.js';
import { INPUT_SOURCE } from '../core/tickInputQueue.js';
import {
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
// Generous window: pointermove is frame-aligned, so a low-FPS phone may deliver the move 400+ ms late.
// The action zone has no other gesture, so a slower swipe cannot cause false positives.
export const SWIPE_MAX_MS = 600;
const SWIPE_AXIS_RATIO = 1.5;
const TAP_SKIP_MAX_PX = 24;

function dispatchOr(bus, cmd, payload, fallback) {
  if (bus?.hasHandler?.(cmd)) return bus.dispatch(cmd, payload);
  return fallback();
}

/**
 * Touch controller: floating virtual joystick (steer), action buttons (incl. BANK L/R hold + 2x roll),
 * lateral-swipe barrel roll, tap transition skip, and shared Photo-Mode bar.
 * All pointer-event driven (multi-touch safe, one pointer per control).
 */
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
  const root = doc.getElementById('touch-controls');
  const steerZone = doc.getElementById('touch-steer-zone');
  const actionZone = doc.getElementById('touch-action-zone');
  const stickBase = doc.getElementById('touch-stick-base');
  const stickKnob = doc.getElementById('touch-stick-knob');

  const stick = { id: null, ox: 0, oy: 0 };
  const swipe = { id: null, x: 0, y: 0, t: 0, done: false };
  const out = { knobX: 0, knobY: 0, x: 0, y: 0 };
  let enabled = false;
  let bankLHeld = false;
  let bankRHeld = false;
  const heldButtons = [];

  const radius = () => STICK_RADIUS_PX * settings.touchScale;

  function syncTouchBank() {
    state.touchBank = (bankLHeld ? 1 : 0) - (bankRHeld ? 1 : 0);
  }

  function resetStickVisual() {
    stickBase.classList.remove('active');
    stickBase.style.left = '';
    stickBase.style.top = '';
    stickKnob.style.transform = 'translate(0px, 0px)';
  }

  function updateStick(e) {
    computeStick(e.clientX - stick.ox, e.clientY - stick.oy, radius(), 0.14, out);
    state.touchX = out.x;
    state.touchY = out.y;
    stickKnob.style.transform = `translate(${out.knobX}px, ${out.knobY}px)`;
  }

  function releaseStick() {
    stick.id = null;
    state.touchX = 0;
    state.touchY = 0;
    resetStickVisual();
  }

  function onStickDown(e) {
    e.preventDefault();
    if (stick.id !== null) return;
    stick.id = e.pointerId;
    steerZone.setPointerCapture(e.pointerId);
    const rect = steerZone.getBoundingClientRect();
    const r = radius();
    stick.ox = clamp(e.clientX, rect.left + r, rect.left + rect.width - r);
    stick.oy = clamp(e.clientY, rect.top + r, rect.top + rect.height - r);
    stickBase.style.left = `${stick.ox - rect.left}px`;
    stickBase.style.top = `${stick.oy - rect.top}px`;
    stickBase.classList.add('active');
    updateStick(e);
  }

  function onStickMove(e) {
    if (e.pointerId === stick.id) updateStick(e);
  }

  function onStickUp(e) {
    if (e.pointerId === stick.id) releaseStick();
  }

  steerZone.addEventListener('pointerdown', onStickDown);
  steerZone.addEventListener('pointermove', onStickMove);
  steerZone.addEventListener('pointerup', onStickUp);
  steerZone.addEventListener('pointercancel', onStickUp);

  function doRoll(code) {
    if (tickInputQueue) tickInputQueue.queueBarrelRoll(code === 'KeyQ' ? 1 : -1);
    else triggerBarrelRoll(code, state, kin, sound, haptics);
  }

  function trySkipTransition() {
    if (!getStateCaps(state.fsm.current).canSkipTransition) return false;
    if (tickInputQueue) tickInputQueue.queueSkipTransition();
    else dispatchOr(commandBus, CMD.TRANSITION_SKIP, undefined, () => sim.skipTransition?.());
    return true;
  }

  function onSwipeDown(e) {
    e.preventDefault();
    if (swipe.id !== null) return;
    swipe.id = e.pointerId;
    swipe.x = e.clientX;
    swipe.y = e.clientY;
    swipe.t = e.timeStamp;
    swipe.done = false;
    actionZone.setPointerCapture(e.pointerId);
  }

  function onSwipeMove(e) {
    if (e.pointerId !== swipe.id || swipe.done) return;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    const fastEnough = e.timeStamp - swipe.t <= SWIPE_MAX_MS;
    if (fastEnough && Math.abs(dx) >= SWIPE_MIN_PX && Math.abs(dx) > Math.abs(dy) * SWIPE_AXIS_RATIO) {
      swipe.done = true;
      doRoll(dx < 0 ? 'KeyQ' : 'KeyE');
    }
  }

  function onSwipeUp(e) {
    if (e.pointerId !== swipe.id) return;
    if (!swipe.done && e.type === 'pointerup') {
      const dist = Math.hypot((e.clientX ?? swipe.x) - swipe.x, (e.clientY ?? swipe.y) - swipe.y);
      if (dist <= TAP_SKIP_MAX_PX) trySkipTransition();
    }
    swipe.id = null;
  }

  actionZone.addEventListener('pointerdown', onSwipeDown);
  actionZone.addEventListener('pointermove', onSwipeMove);
  actionZone.addEventListener('pointerup', onSwipeUp);
  actionZone.addEventListener('pointercancel', onSwipeUp);

  function bindHold(id, onDown, onUp) {
    const el = doc.getElementById(id);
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
  bindHold(
    'touch-btn-bank-l',
    () => {
      bankLHeld = true;
      syncTouchBank();
      if (tickInputQueue) tickInputQueue.queueBankTap(1);
      else pressBankButton('KeyQ', state, kin, sound, haptics);
    },
    () => {
      bankLHeld = false;
      syncTouchBank();
    }
  );
  bindHold(
    'touch-btn-bank-r',
    () => {
      bankRHeld = true;
      syncTouchBank();
      if (tickInputQueue) tickInputQueue.queueBankTap(-1);
      else pressBankButton('KeyE', state, kin, sound, haptics);
    },
    () => {
      bankRHeld = false;
      syncTouchBank();
    }
  );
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
    bankLHeld = false;
    bankRHeld = false;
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

  function setGamepadOverride(active) {
    if (active && enabled) disable();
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

  return { enable, disable, setGamepadOverride, applySettings, releaseAll, isEnabled: () => enabled };
}
