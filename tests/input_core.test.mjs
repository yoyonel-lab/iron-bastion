import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeStick,
  resolveSteerInput,
  resolveBankInput,
  resolveBoostInput,
  resolveBrakeInput,
} from '../src/input/steer.js';
import {
  buildControlKeyBadges,
  detectKeyBindingConflicts,
  formatKeyCode,
  isDefaultKeyBindings,
} from '../src/core/keyboardLayout.js';
import { DEFAULT_KEY_BINDINGS } from '../src/core/settings.js';
import { clearTransientInputs, bindInputHandlers } from '../src/input/keyboardMouse.js';
import { createUiShell } from '../src/ui/uiShell.js';
import {
  triggerBarrelRoll,
  pressBankButton,
  ROLL_DOUBLE_TAP_WINDOW_SEC,
  beginLock,
  releaseHomingLock,
  setFire,
  setVirtualKey,
  photoNextTarget,
  photoResetView,
  photoToggleUi,
} from '../src/input/actions.js';
import { NOOP_HAPTICS, createHaptics } from '../src/input/haptics.js';
import { isCoarsePointer, hasTouchOverride, isTouchPreferred, isPortrait } from '../src/core/device.js';
import { createDomMock } from './helpers/mocks.mjs';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';

test('computeStick applies dead-zone, curve, clamp and flips y (up = +1)', () => {
  const out = { knobX: 0, knobY: 0, x: 0, y: 0 };
  computeStick(3, 2, 56, 0.14, out);
  assert.equal(out.x, 0);
  assert.equal(out.y, 0);

  computeStick(56, 0, 56, 0.14, out);
  assert.ok(Math.abs(out.x - 1) < 1e-9);
  assert.equal(out.y === 0 || Object.is(out.y, -0), true);

  computeStick(0, -200, 56, 0.14, out);
  assert.ok(out.y > 0.99);
  assert.equal(out.knobY, -56);

  computeStick(0, 0, 56, 0.14, out);
  assert.equal(out.knobX, 0);
  const shared = computeStick(28, 0, 56);
  assert.ok(shared.x > 0 && shared.x < 1);
});

test('resolveSteerInput priority: keyboard > touch > gamepad > mouse', () => {
  const { state, keys } = createGameState();
  state.mouseAim = true;
  state.mouseX = 0.5;
  state.mouseY = -0.25;
  let s = resolveSteerInput(keys, state);
  assert.ok(Math.abs(s.x - 0.675) < 1e-9);
  assert.ok(Math.abs(s.y + 0.3375) < 1e-9);

  state.padX = -0.4;
  state.padY = 0.2;
  s = resolveSteerInput(keys, state);
  assert.equal(s.x, -0.4);

  state.touchX = 0.9;
  state.touchY = 0.1;
  s = resolveSteerInput(keys, state);
  assert.equal(s.x, 0.9);

  keys.add('KeyA');
  keys.add('KeyW');
  s = resolveSteerInput(keys, state);
  assert.equal(s.x, -1);
  assert.equal(s.y, 1);

  keys.clear();
  keys.add('ArrowRight');
  keys.add('ArrowDown');
  s = resolveSteerInput(keys, state);
  assert.equal(s.x, 1);
  assert.equal(s.y, -1);
});

test('triggerBarrelRoll respects pause / cooldown and fires haptics + sound once', () => {
  const { state, kin } = createGameState();
  let rolls = 0;
  let buzz = 0;
  const sound = { playBarrelRoll: () => rolls++ };
  const haptics = { ...NOOP_HAPTICS, roll: () => buzz++ };

  triggerBarrelRoll('KeyQ', state, kin, sound, haptics);
  assert.equal(rolls, 0);

  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  triggerBarrelRoll('KeyQ', state, kin, sound, haptics);
  assert.equal(state.rollDir, 1);
  assert.equal(kin.shipVel.x, -14.5);
  assert.equal(rolls, 1);
  assert.equal(buzz, 1);

  triggerBarrelRoll('KeyE', state, kin, sound, haptics);
  assert.equal(rolls, 1);

  state.rollTimer = 0;
  state.rollCooldown = 0;
  triggerBarrelRoll('KeyE', state, kin, sound);
  assert.equal(state.rollDir, -1);
  assert.equal(rolls, 2);
});

test('resolveBankInput priority and pressBankButton double-tap timing & direction rules', () => {
  const { state, kin, keys } = createGameState();
  let rolls = 0;
  const sound = { playBarrelRoll: () => rolls++ };

  // resolveBankInput priority: keyboard > touch > gamepad
  assert.equal(resolveBankInput(keys, state), 0);
  state.padBank = -1;
  assert.equal(resolveBankInput(keys, state), -1);
  state.touchBank = 1;
  assert.equal(resolveBankInput(keys, state), 1);
  keys.add('KeyE');
  assert.equal(resolveBankInput(keys, state), -1);
  keys.add('KeyQ');
  assert.equal(resolveBankInput(keys, state), 1); // KeyQ + KeyE cancel to 0 -> falls through to touchBank=1
  state.touchBank = 0;
  state.padBank = 0;
  assert.equal(resolveBankInput(keys, state), 0);

  // Blocked outside active flight
  assert.equal(pressBankButton('KeyQ', state, kin, sound), false);
  assert.equal(rolls, 0);

  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  // Single press arms window without rolling
  assert.equal(pressBankButton('KeyQ', state, kin, sound), false);
  assert.equal(state.bankTapDir, 1);
  assert.equal(state.bankTapTimer, ROLL_DOUBLE_TAP_WINDOW_SEC);
  assert.equal(rolls, 0);

  // Opposite direction press re-arms in new direction without rolling
  assert.equal(pressBankButton('KeyE', state, kin, sound), false);
  assert.equal(state.bankTapDir, -1);
  assert.equal(rolls, 0);

  // Second press in same direction within window triggers barrel roll
  assert.equal(pressBankButton('KeyE', state, kin, sound), true);
  assert.equal(rolls, 1);
  assert.equal(state.rollDir, -1);
  assert.equal(state.bankTapTimer, 0);

  // Expired window does not roll
  state.rollTimer = 0;
  state.rollCooldown = 0;
  assert.equal(pressBankButton(1, state, kin, sound), false);
  state.bankTapTimer = 0;
  assert.equal(pressBankButton(1, state, kin, sound), false);
  assert.equal(rolls, 1);
});

test('lock, fire and virtual key helpers mutate shared state', () => {
  const { state, keys } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  let homings = 0;
  const sim = { spawnHomingBolt: () => homings++ };

  beginLock(state);
  assert.equal(state.rmbHeld, true);
  state.lockedTarget = { alive: true, genId: 3 };
  state.lockedTargetGen = 3;
  releaseHomingLock(state, sim);
  assert.equal(homings, 1);
  assert.equal(state.lockedTarget, null);

  state.lockedTarget = { alive: false, genId: 3 };
  state.lockedTargetGen = 3;
  releaseHomingLock(state, sim);
  assert.equal(homings, 1);

  setFire(state, true);
  assert.equal(state.fireHeld, true);
  state.fireHoldTime = 5;
  setFire(state, false);
  assert.equal(state.fireHoldTime, 0);

  setVirtualKey(keys, 'Space', true);
  assert.ok(keys.has('Space'));
  setVirtualKey(keys, 'Space', false);
  assert.ok(!keys.has('Space'));
});

test('photo helpers drive the photo controller and HUD chrome toggle', () => {
  createDomMock();
  const { state } = createGameState();
  const calls = [];
  const photo = { focusPhotoSubject: (snap) => calls.push(snap) };
  const sound = { playUiClick: (p) => calls.push(p) };

  photoNextTarget(state, photo, sound);
  assert.equal(state.photoTargetIndex, 1);
  photoResetView(photo, sound);
  assert.deepEqual(calls, [980, true, 820, true]);

  const toggles = [];
  photoToggleUi(state, (hidden) => toggles.push(hidden));
  assert.equal(state.photoUiHidden, true);
  assert.deepEqual(toggles, [true]);
  photoToggleUi(state, {
    togglePhotoUi: () => {
      state.photoUiHidden = !state.photoUiHidden;
      toggles.push(state.photoUiHidden);
      return state.photoUiHidden;
    },
  });
  assert.equal(state.photoUiHidden, false);
  assert.deepEqual(toggles, [true, false]);
});

test('createHaptics honours support flag and user setting; NOOP is inert', () => {
  const patterns = [];
  const nav = { vibrate: (p) => patterns.push(p) };
  const settings = { haptics: true };
  const h = createHaptics(settings, nav);
  assert.equal(h.supported, true);
  h.damage();
  h.impact();
  h.shear();
  h.explosion();
  h.bomb();
  h.roll();
  h.lock();
  assert.equal(patterns.length, 7);

  settings.haptics = false;
  h.damage();
  assert.equal(patterns.length, 7);

  const none = createHaptics({ haptics: true }, {});
  assert.equal(none.supported, false);
  none.damage();

  NOOP_HAPTICS.damage();
  NOOP_HAPTICS.impact();
  NOOP_HAPTICS.shear();
  NOOP_HAPTICS.explosion();
  NOOP_HAPTICS.bomb();
  NOOP_HAPTICS.roll();
  NOOP_HAPTICS.lock();
  assert.equal(NOOP_HAPTICS.supported, false);
});

test('device probes: coarse pointer, ?touch=1 override, portrait', () => {
  assert.equal(isCoarsePointer({ matchMedia: () => ({ matches: true }) }), true);
  assert.equal(isCoarsePointer({ matchMedia: () => ({ matches: false }) }), false);
  assert.equal(isCoarsePointer({}), false);
  assert.equal(isCoarsePointer(undefined), false);

  assert.equal(hasTouchOverride({ location: { search: '?touch=1' } }), true);
  assert.equal(hasTouchOverride({ location: { search: '?a=1&touch=1&b=2' } }), true);
  assert.equal(hasTouchOverride({ location: { search: '?touch=10' } }), false);
  assert.equal(hasTouchOverride({}), false);

  assert.equal(isTouchPreferred({ location: { search: '?touch=1' } }), true);
  assert.equal(isTouchPreferred({ location: { search: '' }, matchMedia: () => ({ matches: false }) }), false);

  assert.equal(isPortrait({ innerWidth: 390, innerHeight: 844 }), true);
  assert.equal(isPortrait({ innerWidth: 844, innerHeight: 390 }), false);
  assert.equal(isPortrait(undefined), false);
});

test('clearTransientInputs resets held keys and pointer combat state on blur / hidden', () => {
  createDomMock();
  const { state, kin, keys } = createGameState();
  let commsDismissed = 0;
  bindInputHandlers({
    state,
    kin,
    keys,
    renderer: { domElement: document.createElement('canvas') },
    sound: { init() {}, playUiClick() {}, toggleBgm: () => true, toggleMute: () => true },
    sim: { startMission() {}, enterPhase2Boss() {}, triggerNovaBomb() {}, spawnHomingBolt() {} },
    photo: { togglePhotoMode() {} },
    ui: {
      toggleProfiler() {},
      toggleSettings() {},
      dismissComms: () => {
        commsDismissed++;
        return true;
      },
    },
  });

  // AZERTY 'm' (physical code Semicolon) toggles mouseAim, and KeyX dismisses comms in flight
  window.dispatchEvent({ type: 'keydown', code: 'Semicolon', key: 'm' });
  assert.equal(state.mouseAim, true);
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  window.dispatchEvent({ type: 'keydown', code: 'KeyX', key: 'x', repeat: false });
  assert.equal(commsDismissed, 1);

  keys.add('KeyW');
  keys.add('Space');
  state.fireHeld = true;
  state.fireHoldTime = 0.4;
  state.rmbHeld = true;
  state.rmbHoldTime = 0.3;
  state.lockedTarget = { alive: true };
  state.lockedTargetGen = 2;
  state.mouseX = 0.7;
  state.mouseY = -0.5;
  state.padX = 0.6;
  state.padBoost = 0.8;
  state.touchBank = 1;

  window.dispatchEvent({ type: 'blur' });
  assert.equal(keys.size, 0);
  assert.equal(state.fireHeld, false);
  assert.equal(state.rmbHeld, false);
  assert.equal(state.lockedTarget, null);
  assert.equal(state.mouseX, 0);
  assert.equal(state.padX, 0);
  assert.equal(state.padBoost, 0);
  assert.equal(state.touchBank, 0);

  keys.add('KeyD');
  state.fireHeld = true;
  document.visibilityState = 'hidden';
  document.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(keys.size, 0);
  assert.equal(state.fireHeld, false);

  clearTransientInputs(keys, state);
});

test('C5: gamepad vibrationActuator rumble + roll input buffering + AZERTY layout label sync', async () => {
  const rumbles = [];
  const legacyPulses = [];
  const pads = [
    {
      connected: true,
      vibrationActuator: {
        playEffect: (type, params) => {
          rumbles.push({ type, ...params });
          return Promise.resolve('complete');
        },
      },
    },
    {
      connected: true,
      hapticActuators: [
        {
          pulse: (mag, dur) => {
            legacyPulses.push({ mag, dur });
            return Promise.resolve(true);
          },
        },
      ],
    },
  ];
  const h = createHaptics({ haptics: true }, { vibrate: () => {}, getGamepads: () => pads });
  h.damage();
  h.bomb();
  h.roll();
  assert.equal(rumbles.length, 3);
  assert.equal(legacyPulses.length, 3);
  assert.equal(rumbles[0].type, 'dual-rumble');
  assert.ok(rumbles[1].strongMagnitude > rumbles[2].strongMagnitude);

  const { state, kin } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const sound = {
    playBarrelRoll() {},
    init() {},
    playUiClick() {},
    toggleBgm: () => true,
    toggleMute: () => true,
  };
  triggerBarrelRoll('KeyQ', state, kin, sound);
  assert.ok(state.rollTimer > 0);
  triggerBarrelRoll('KeyE', state, kin, sound);
  assert.ok(state.rollBufferTimer > 0.1);
  assert.equal(state.rollBufferDir, -1);

  createDomMock();
  createUiShell({ doc: document, nav: { language: 'fr-FR' } });
  assert.equal(document.getElementById('ctrl-roll-kbd').textContent, 'A / E (AZERTY) [Hold / 2\u00d7]');

  createUiShell({
    doc: document,
    nav: { keyboard: { getLayoutMap: () => Promise.resolve(new Map([['KeyW', 'w']])) } },
  });
  await Promise.resolve();
  assert.ok(document.getElementById('ctrl-roll-kbd').textContent.includes('QWERTY'));

  createUiShell({
    doc: document,
    nav: { keyboard: { getLayoutMap: () => Promise.resolve(new Map([['KeyW', 'z']])) } },
  });
  await Promise.resolve();
  assert.equal(document.getElementById('ctrl-roll-kbd').textContent, 'A / E (AZERTY) [Hold / 2\u00d7]');
});

test('T5 (#89): keyboardLayout formatKeyCode (AZERTY/QWERTY), conflict detection & dynamic badges', () => {
  assert.equal(formatKeyCode('KeyW', false), 'W');
  assert.equal(formatKeyCode('KeyW', true), 'Z');
  assert.equal(formatKeyCode('KeyQ', true), 'A');
  assert.equal(formatKeyCode('KeyA', true), 'Q');
  assert.equal(formatKeyCode('Space', false), 'SPACE');
  assert.equal(formatKeyCode('ArrowUp', false), '↑');
  assert.equal(formatKeyCode('Digit4', false), '4');
  assert.equal(formatKeyCode('Numpad7', false), 'NUM 7');
  assert.equal(formatKeyCode('', false), '—');

  assert.equal(isDefaultKeyBindings(DEFAULT_KEY_BINDINGS), true);
  assert.equal(isDefaultKeyBindings({ ...DEFAULT_KEY_BINDINGS, fire: 'KeyU' }), false);

  const clean = detectKeyBindingConflicts(DEFAULT_KEY_BINDINGS);
  assert.equal(clean.hasConflicts, false);

  const dup = detectKeyBindingConflicts({ ...DEFAULT_KEY_BINDINGS, fire: 'Space' });
  assert.equal(dup.hasConflicts, true);
  assert.deepEqual(dup.byCode.Space, ['fire', 'boost']);
  assert.deepEqual(dup.byAction.fire, ['boost']);
  assert.deepEqual(dup.byAction.boost, ['fire']);

  const customBadges = buildControlKeyBadges(
    {
      ...DEFAULT_KEY_BINDINGS,
      steerUp: 'KeyI',
      steerLeft: 'KeyJ',
      steerDown: 'KeyK',
      steerRight: 'KeyL',
      fire: 'KeyU',
      boost: 'BracketLeft',
      pause: 'KeyO',
    },
    false
  );
  assert.deepEqual(customBadges.steer, ['IJKL', 'ARROWS']);
  assert.deepEqual(customBadges.boost, ['[', 'C']);
  assert.deepEqual(customBadges.photoRef, ['P', 'O']);
  assert.ok(customBadges.fireRef.includes('U'));
});

test('T5 (#89): steer/boost/brake & keyboardMouse honor remapped bindings, legacy alias yield & custom curve/sensitivity', () => {
  const out = { knobX: 0, knobY: 0, x: 0, y: 0 };
  computeStick(0.5, 0, 1, 0.2, out, 2.0, 1.0);
  const curved2 = out.x;
  computeStick(0.5, 0, 1, 0.2, out, 1.0, 1.5);
  assert.ok(out.x > curved2, 'lower curve + higher sensitivity yields stronger mid-stick response');

  const { state, kin, keys } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  state.keyBindings = {
    ...DEFAULT_KEY_BINDINGS,
    steerUp: 'KeyI',
    steerDown: 'KeyK',
    steerLeft: 'KeyJ',
    steerRight: 'KeyL',
    bankLeft: 'KeyU',
    bankRight: 'KeyO',
    boost: 'BracketLeft',
    brake: 'BracketRight',
    fire: 'ArrowUp',
    lock: 'KeyH',
    nova: 'KeyY',
    photo: 'KeyM',
    comms: 'KeyN',
    pause: 'Backspace',
  };
  // ArrowUp was claimed by fire -> must NOT steer up as arrow fallback!
  keys.add('ArrowUp');
  assert.equal(resolveSteerInput(keys, state).y, 0);
  keys.clear();

  keys.add('KeyI');
  keys.add('KeyL');
  const s = resolveSteerInput(keys, state);
  assert.equal(s.x, 1);
  assert.equal(s.y, 1);
  keys.clear();

  keys.add('KeyU');
  assert.equal(resolveBankInput(keys, state), 1);
  keys.clear();
  keys.add('BracketLeft');
  assert.equal(resolveBoostInput(keys, state), 1);
  keys.clear();
  keys.add('BracketRight');
  assert.equal(resolveBrakeInput(keys, state), 1);
  keys.clear();

  createDomMock();
  const calls = { nova: 0, photo: 0, comms: 0, pause: 0, bgm: 0, bossJump: 0, skips: 0 };
  const sound = {
    init() {},
    playUiClick() {},
    playBarrelRoll() {},
    toggleBgm: () => ((calls.bgm += 1), true),
    toggleMute: () => true,
  };
  const sim = {
    triggerNovaBomb: () => calls.nova++,
    startMission() {},
    enterPhase2Boss: () => calls.bossJump++,
    skipTransition: () => calls.skips++,
  };
  const photo = { togglePhotoMode: () => calls.photo++ };
  const ui = {
    dismissComms: () => ((calls.comms += 1), true),
    togglePause: () => ((calls.pause += 1), true),
  };
  const renderer = { domElement: { addEventListener() {} } };
  bindInputHandlers({ state, kin, keys, renderer, sound, sim, photo, ui, win: window });

  // Remapped fire (ArrowUp) down/up works cleanly
  window.dispatchEvent({ type: 'keydown', code: 'ArrowUp', repeat: false, preventDefault() {} });
  assert.equal(state.fireHeld, true);
  window.dispatchEvent({ type: 'keyup', code: 'ArrowUp' });
  assert.equal(state.fireHeld, false);

  // Remapped nova (KeyY; Shift+KeyY debug boss jump locked without ?debug=1), photo (KeyM), comms (KeyN — overrides BGM toggle in flight!), pause (Backspace)
  window.dispatchEvent({ type: 'keydown', code: 'KeyY', repeat: false, preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'KeyY', shiftKey: true, repeat: false, preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'KeyM', repeat: false, preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'KeyN', repeat: false, preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'Backspace', repeat: false, preventDefault() {} });
  assert.equal(calls.nova, 1);
  assert.equal(calls.bossJump, 0, 'Policy 1A: Shift+nova debug boss jump blocked without ?debug=1');
  window.location = { search: '?debug=1' };
  window.dispatchEvent({ type: 'keydown', code: 'KeyY', shiftKey: true, repeat: false, preventDefault() {} });
  assert.equal(calls.bossJump, 1, 'Policy 1A: Shift+nova debug boss jump unlocks with ?debug=1');
  window.location = { search: '' };
  assert.equal(calls.photo, 1);
  assert.equal(calls.comms, 1);
  assert.equal(calls.bgm, 0, 'in-flight remapped binding KeyN must not leak to BGM toggle');
  assert.equal(calls.pause, 1);

  // Old KeyP no longer triggers photo mode when remapped to KeyM
  window.dispatchEvent({ type: 'keydown', code: 'KeyP', repeat: false, preventDefault() {} });
  assert.equal(calls.photo, 1);

  // On TITLE screen, photo remapped to KeyM must NOT hijack M mouse-aim toggle!
  forceGameState(state, GAME_STATE.TITLE);
  state.mouseAim = false;
  window.dispatchEvent({ type: 'keydown', code: 'KeyM', key: 'm', repeat: false, preventDefault() {} });
  assert.equal(state.mouseAim, true, 'KeyM mouse-aim toggle remains reachable on TITLE even when photo=KeyM');
  assert.equal(calls.photo, 1);

  // Policy 1A: on STAGE_INTRO, neither Space nor remapped boost key skips cinematic transitions
  state.keyBindings.fire = 'Space';
  forceGameState(state, GAME_STATE.STAGE_INTRO);
  window.dispatchEvent({ type: 'keydown', code: 'Space', repeat: false, preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'BracketLeft', repeat: false, preventDefault() {} });
  assert.equal(calls.skips, 0, 'Policy 1A: keyboard inputs never skip cinematic transitions');
});

test('PAUSED_PHOTO suppresses middle-mouse autoscroll/X11 auxclick without firing Nova Bomb', () => {
  createDomMock();
  const { state, kin, keys } = createGameState();
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);
  const domListeners = {};
  const renderer = { domElement: { addEventListener: (t, fn) => (domListeners[t] = fn) } };
  let novaCount = 0;
  bindInputHandlers({
    state,
    kin,
    keys,
    renderer,
    sound: { init() {} },
    sim: { triggerNovaBomb: () => novaCount++ },
    photo: { togglePhotoMode() {} },
    win: window,
  });
  let mdPrevented = false;
  let auxPrevented = false;
  domListeners.mousedown({ button: 1, preventDefault: () => (mdPrevented = true) });
  domListeners.auxclick({ button: 1, preventDefault: () => (auxPrevented = true) });
  assert.equal(mdPrevented, true, 'mousedown button 1 must call preventDefault in PAUSED_PHOTO');
  assert.equal(auxPrevented, true, 'auxclick button 1 must call preventDefault in PAUSED_PHOTO');
  assert.equal(novaCount, 0, 'middle-mouse pan in PAUSED_PHOTO must never trigger Nova Bomb');
});
