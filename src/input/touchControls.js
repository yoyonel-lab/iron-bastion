import { computeStick } from './steer.js';
import { clamp } from '../core/math.js';
import { isTouchPreferred } from '../core/device.js';
import { CMD } from '../core/commandBus.js';
import {
  triggerBarrelRoll,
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

/**
 * Touch controller: floating virtual joystick (steer), action buttons, lateral-swipe barrel roll,
 * and a compact Photo-Mode bar. All pointer-event driven (multi-touch safe, one pointer per control).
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
  settings,
  haptics = NOOP_HAPTICS,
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
  const heldButtons = [];

  const radius = () => STICK_RADIUS_PX * settings.touchScale;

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
    triggerBarrelRoll(code, state, kin, sound, haptics);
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
    if (e.pointerId === swipe.id) swipe.id = null;
  }

  actionZone.addEventListener('pointerdown', onSwipeDown);
  actionZone.addEventListener('pointermove', onSwipeMove);
  actionZone.addEventListener('pointerup', onSwipeUp);
  actionZone.addEventListener('pointercancel', onSwipeUp);

  function bindHold(id, onDown, onUp) {
    const el = doc.getElementById(id);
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
      beginLock(state);
      setFire(state, true);
    },
    () => {
      releaseHomingLock(state, sim);
      setFire(state, false);
    }
  );
  bindHold(
    'touch-btn-boost',
    () => setVirtualKey(keys, 'Space', true),
    () => setVirtualKey(keys, 'Space', false)
  );
  bindHold(
    'touch-btn-brake',
    () => setVirtualKey(keys, 'KeyC', true),
    () => setVirtualKey(keys, 'KeyC', false)
  );
  bindTap('touch-btn-bomb', () => sim.triggerNovaBomb());
  bindTap('touch-btn-roll', () => doRoll(kin.shipVel.x > 1 ? 'KeyE' : 'KeyQ'));
  bindTap('touch-btn-photo', () => photo.togglePhotoMode());
  bindTap('touch-btn-pause', () => {
    releaseAll();
    if (commandBus?.hasHandler?.(CMD.PAUSE_TOGGLE)) commandBus.dispatch(CMD.PAUSE_TOGGLE);
    else ui?.togglePause?.();
  });
  bindTap('touch-photo-next', () => photoNextTarget(state, photo, sound));
  bindTap('touch-photo-reset', () => photoResetView(photo, sound));
  bindTap('touch-photo-hide', () => photoToggleUi(state, photo));
  bindTap('touch-photo-resume', () => photo.togglePhotoMode());

  function releaseAll() {
    releaseStick();
    swipe.id = null;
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
    if (!enabled && e.pointerType === 'touch') enable();
  });

  applySettings();
  if (isTouchPreferred(win)) enable();

  return { enable, disable, applySettings, releaseAll, isEnabled: () => enabled };
}
