import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock } from './helpers/mocks.mjs';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { defaultSettings } from '../src/core/settings.js';
import { createTouchControls, STICK_RADIUS_PX } from '../src/input/touchControls.js';

function ev(type, extra = {}) {
  return {
    type,
    pointerId: 1,
    pointerType: 'touch',
    clientX: 0,
    clientY: 0,
    timeStamp: 1000,
    preventDefault() {},
    stopPropagation() {},
    ...extra,
  };
}

function setup(domOpts = { coarse: true }, settingsOverride = {}) {
  createDomMock(domOpts);
  const { state, kin, keys } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const calls = {
    rolls: [],
    bombs: 0,
    homings: 0,
    photoToggles: 0,
    photoFocus: 0,
    pauseToggles: 0,
    clicks: 0,
    haptic: 0,
  };
  const sound = {
    playBarrelRoll: () => calls.rolls.push(1),
    playUiClick: () => calls.clicks++,
  };
  const sim = {
    triggerNovaBomb: () => calls.bombs++,
    spawnHomingBolt: () => calls.homings++,
    skipTransition: () => {
      calls.skips = (calls.skips || 0) + 1;
    },
  };
  const photo = {
    togglePhotoMode: () => calls.photoToggles++,
    focusPhotoSubject: () => calls.photoFocus++,
  };
  const ui = {
    togglePause: () => calls.pauseToggles++,
  };
  const haptics = {
    supported: true,
    roll: () => calls.haptic++,
    damage() {},
    explosion() {},
    bomb() {},
    lock() {},
  };
  const settings = { ...defaultSettings, ...settingsOverride };
  const touch = createTouchControls({ state, kin, keys, sound, sim, photo, ui, settings, haptics });
  const el = (id) => document.getElementById(id);
  return { state, kin, keys, calls, settings, touch, el };
}

test('touch mode auto-enables on coarse pointer, applies layout settings, and can be disabled', () => {
  const { touch, state, settings, el } = setup({ coarse: true });
  assert.equal(touch.isEnabled(), true);
  assert.equal(document.body.classList.contains('touch-mode'), true);
  assert.equal(state.autoFire, true);

  settings.touchLeftHanded = true;
  settings.touchScale = 1.2;
  settings.touchOpacity = 0.5;
  settings.autoFire = false;
  touch.applySettings();
  assert.equal(el('touch-controls').classList.contains('left-handed'), true);
  assert.equal(el('touch-controls').style['--touch-scale'], '1.2');
  assert.equal(el('touch-controls').style['--touch-opacity'], '0.5');
  assert.equal(state.autoFire, false);

  touch.enable();
  touch.disable();
  assert.equal(touch.isEnabled(), false);
  assert.equal(document.body.classList.contains('touch-mode'), false);
  touch.disable();
});

test('touch mode stays off on desktop until the first real touch pointer', () => {
  const { touch } = setup({ coarse: false });
  assert.equal(touch.isEnabled(), false);
  window.dispatchEvent(ev('pointerdown', { pointerType: 'mouse' }));
  assert.equal(touch.isEnabled(), false);
  window.dispatchEvent(ev('pointerdown', { pointerType: 'touch' }));
  assert.equal(touch.isEnabled(), true);
});

test('?touch=1 override enables touch mode on non-coarse devices', () => {
  const { touch } = setup({ coarse: false, search: '?touch=1' });
  assert.equal(touch.isEnabled(), true);
});

test('floating joystick: down, drag, secondary pointer ignored, release and cancel', () => {
  const { state, el } = setup();
  const zone = el('touch-steer-zone');
  const base = el('touch-stick-base');
  const knob = el('touch-stick-knob');

  zone.dispatchEvent(ev('pointerdown', { pointerId: 7, clientX: 200, clientY: 220 }));
  assert.equal(base.classList.contains('active'), true);

  zone.dispatchEvent(ev('pointerdown', { pointerId: 8, clientX: 10, clientY: 10 }));
  zone.dispatchEvent(ev('pointermove', { pointerId: 8, clientX: 500, clientY: 100 }));
  assert.equal(state.touchX, 0);

  zone.dispatchEvent(ev('pointermove', { pointerId: 7, clientX: 200 + STICK_RADIUS_PX, clientY: 220 }));
  assert.ok(Math.abs(state.touchX - 1) < 1e-9);
  assert.ok(knob.style.transform.startsWith('translate('));

  zone.dispatchEvent(ev('pointermove', { pointerId: 7, clientX: 200, clientY: 220 - 300 }));
  assert.ok(state.touchY > 0.99);

  zone.dispatchEvent(ev('pointerup', { pointerId: 8 }));
  assert.equal(base.classList.contains('active'), true);
  zone.dispatchEvent(ev('pointerup', { pointerId: 7 }));
  assert.equal(state.touchX, 0);
  assert.equal(state.touchY, 0);
  assert.equal(base.classList.contains('active'), false);
  assert.equal(base.style.left, '');

  zone.dispatchEvent(ev('pointerdown', { pointerId: 9, clientX: 5, clientY: 5 }));
  zone.dispatchEvent(ev('pointercancel', { pointerId: 9 }));
  assert.equal(state.touchX, 0);
});

test('lateral swipe on the action zone triggers a barrel roll in the swipe direction', () => {
  const { state, calls, el } = setup();
  const zone = el('touch-action-zone');

  zone.dispatchEvent(ev('pointerdown', { pointerId: 3, clientX: 600, clientY: 200, timeStamp: 1000 }));
  zone.dispatchEvent(ev('pointermove', { pointerId: 3, clientX: 590, clientY: 200, timeStamp: 1050 }));
  assert.equal(calls.rolls.length, 0);
  zone.dispatchEvent(ev('pointermove', { pointerId: 3, clientX: 520, clientY: 205, timeStamp: 1100 }));
  assert.equal(calls.rolls.length, 1);
  assert.equal(state.rollDir, 1);
  zone.dispatchEvent(ev('pointermove', { pointerId: 3, clientX: 400, clientY: 205, timeStamp: 1150 }));
  assert.equal(calls.rolls.length, 1);
  zone.dispatchEvent(ev('pointerup', { pointerId: 3 }));

  state.rollTimer = 0;
  state.rollCooldown = 0;
  zone.dispatchEvent(ev('pointerdown', { pointerId: 4, clientX: 500, clientY: 200, timeStamp: 2000 }));
  zone.dispatchEvent(ev('pointerdown', { pointerId: 5, clientX: 0, clientY: 0, timeStamp: 2000 }));
  zone.dispatchEvent(ev('pointermove', { pointerId: 99, clientX: 700, clientY: 200, timeStamp: 2050 }));
  zone.dispatchEvent(ev('pointermove', { pointerId: 4, clientX: 580, clientY: 200, timeStamp: 2100 }));
  assert.equal(state.rollDir, -1);
  assert.equal(calls.rolls.length, 2);
  zone.dispatchEvent(ev('pointercancel', { pointerId: 4 }));

  state.rollTimer = 0;
  state.rollCooldown = 0;
  zone.dispatchEvent(ev('pointerdown', { pointerId: 6, clientX: 500, clientY: 200, timeStamp: 3000 }));
  zone.dispatchEvent(ev('pointermove', { pointerId: 6, clientX: 600, clientY: 200, timeStamp: 3900 }));
  zone.dispatchEvent(ev('pointermove', { pointerId: 6, clientX: 600, clientY: 400, timeStamp: 3100 }));
  assert.equal(calls.rolls.length, 2);
  zone.dispatchEvent(ev('pointerup', { pointerId: 6 }));
});

test('FIRE button: hold begins lock + fire, release homes in and stops firing', () => {
  const { state, calls, el } = setup();
  const fire = el('touch-btn-fire');

  fire.dispatchEvent(ev('pointerdown', { pointerId: 2 }));
  assert.equal(state.rmbHeld, true);
  assert.equal(state.fireHeld, true);
  assert.equal(fire.classList.contains('pressed'), true);

  fire.dispatchEvent(ev('pointerdown', { pointerId: 12 }));
  fire.dispatchEvent(ev('pointerup', { pointerId: 12 }));
  assert.equal(state.fireHeld, true);

  state.lockedTarget = { alive: true, genId: 0 };
  state.lockedTargetGen = 0;
  fire.dispatchEvent(ev('pointerup', { pointerId: 2 }));
  assert.equal(calls.homings, 1);
  assert.equal(state.fireHeld, false);
  assert.equal(state.rmbHeld, false);
  assert.equal(fire.classList.contains('pressed'), false);
});

test('BOOST / BRAKE hold virtual keys; BANK L/R hold wing bank + double-tap roll; BOMB, PHOTO, PAUSE & transition skip', () => {
  const { state, keys, calls, el } = setup();

  el('touch-btn-boost').dispatchEvent(ev('pointerdown', { pointerId: 21 }));
  assert.ok(keys.has('Space'));
  el('touch-btn-boost').dispatchEvent(ev('pointercancel', { pointerId: 21 }));
  assert.ok(!keys.has('Space'));

  el('touch-btn-brake').dispatchEvent(ev('pointerdown', { pointerId: 22 }));
  assert.ok(keys.has('KeyC'));
  el('touch-btn-brake').dispatchEvent(ev('pointerup', { pointerId: 22 }));
  assert.ok(!keys.has('KeyC'));

  el('touch-btn-bomb').dispatchEvent(ev('pointerdown', { pointerId: 23 }));
  el('touch-btn-bomb').dispatchEvent(ev('pointerup', { pointerId: 23 }));
  assert.equal(calls.bombs, 1);

  // Single hold on BANK L sets touchBank=+1 without rolling; second tap rolls left (dir=+1)
  el('touch-btn-bank-l').dispatchEvent(ev('pointerdown', { pointerId: 24 }));
  assert.equal(state.touchBank, 1);
  assert.equal(calls.rolls.length, 0);
  el('touch-btn-bank-l').dispatchEvent(ev('pointerup', { pointerId: 24 }));
  assert.equal(state.touchBank, 0);
  el('touch-btn-bank-l').dispatchEvent(ev('pointerdown', { pointerId: 241 }));
  el('touch-btn-bank-l').dispatchEvent(ev('pointerup', { pointerId: 241 }));
  assert.equal(state.rollDir, 1);
  assert.equal(calls.rolls.length, 1);

  state.rollTimer = 0;
  state.rollCooldown = 0;
  // Single hold on BANK R sets touchBank=-1; second tap rolls right (dir=-1)
  el('touch-btn-bank-r').dispatchEvent(ev('pointerdown', { pointerId: 25 }));
  assert.equal(state.touchBank, -1);
  el('touch-btn-bank-r').dispatchEvent(ev('pointerup', { pointerId: 25 }));
  assert.equal(state.touchBank, 0);
  el('touch-btn-bank-r').dispatchEvent(ev('pointerdown', { pointerId: 251 }));
  el('touch-btn-bank-r').dispatchEvent(ev('pointerup', { pointerId: 251 }));
  assert.equal(state.rollDir, -1);
  assert.equal(calls.rolls.length, 2);
  assert.equal(calls.haptic, 2);

  // Policy 1A: Tap action zone or BOOST during transition must NOT skip cinematic transitions
  forceGameState(state, GAME_STATE.STAGE_INTRO);
  el('touch-action-zone').dispatchEvent(ev('pointerdown', { pointerId: 28, clientX: 500, clientY: 200 }));
  el('touch-action-zone').dispatchEvent(ev('pointerup', { pointerId: 28, clientX: 504, clientY: 202 }));
  assert.equal(calls.skips || 0, 0);
  el('touch-btn-boost').dispatchEvent(ev('pointerdown', { pointerId: 29 }));
  el('touch-btn-boost').dispatchEvent(ev('pointerup', { pointerId: 29 }));
  assert.equal(calls.skips || 0, 0);

  el('touch-btn-photo').dispatchEvent(ev('pointerdown', { pointerId: 26 }));
  assert.equal(calls.photoToggles, 1);
  el('touch-btn-photo').dispatchEvent(ev('pointerup', { pointerId: 26 }));

  el('touch-btn-pause').dispatchEvent(ev('pointerdown', { pointerId: 27 }));
  assert.equal(calls.pauseToggles, 1);
  el('touch-btn-pause').dispatchEvent(ev('pointerup', { pointerId: 27 }));
});

test('setGamepadOverride hides touch controls on Android+BT pad and touch pointer wakes it back', () => {
  let woke = 0;
  createDomMock({ coarse: true });
  const { state, kin, keys } = createGameState();
  const touch = createTouchControls({
    state,
    kin,
    keys,
    sound: { playBarrelRoll() {}, playUiClick() {} },
    sim: { triggerNovaBomb() {}, spawnHomingBolt() {} },
    photo: { togglePhotoMode() {}, focusPhotoSubject() {} },
    settings: { ...defaultSettings },
    onTouchWake: () => woke++,
  });
  assert.equal(touch.isEnabled(), true);
  touch.setGamepadOverride(true);
  assert.equal(touch.isEnabled(), false);
  assert.equal(state.autoFire, false);
  window.dispatchEvent(ev('pointerdown', { pointerType: 'touch' }));
  assert.equal(touch.isEnabled(), true);
  assert.equal(woke, 1);
});

test('Photo bar buttons cycle target, reset, hide UI and resume', () => {
  const { state, calls, el } = setup();
  const tap = (id, pid) => {
    el(id).dispatchEvent(ev('pointerdown', { pointerId: pid }));
    el(id).dispatchEvent(ev('pointerup', { pointerId: pid }));
  };
  tap('touch-photo-next', 31);
  assert.equal(state.photoTargetIndex, 1);
  tap('touch-photo-reset', 32);
  assert.equal(calls.photoFocus, 2);
  tap('touch-photo-hide', 33);
  assert.equal(state.photoUiHidden, true);
  tap('touch-photo-resume', 34);
  assert.equal(calls.photoToggles, 1);
});

test('releaseAll / window blur clears stick, swipe and held buttons', () => {
  const { state, keys, el } = setup();
  el('touch-steer-zone').dispatchEvent(ev('pointerdown', { pointerId: 41, clientX: 200, clientY: 200 }));
  el('touch-steer-zone').dispatchEvent(ev('pointermove', { pointerId: 41, clientX: 260, clientY: 200 }));
  el('touch-btn-boost').dispatchEvent(ev('pointerdown', { pointerId: 42 }));
  el('touch-btn-brake').dispatchEvent(ev('pointerdown', { pointerId: 43 }));
  el('touch-btn-brake').dispatchEvent(ev('pointerup', { pointerId: 43 }));
  assert.ok(state.touchX > 0);
  assert.ok(keys.has('Space'));

  window.dispatchEvent(ev('blur'));
  assert.equal(state.touchX, 0);
  assert.ok(!keys.has('Space'));
});
