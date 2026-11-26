import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock } from './helpers/mocks.mjs';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { createGamepadController, PAD } from '../src/input/gamepad.js';

function makePad() {
  return {
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false })),
  };
}

function setup() {
  createDomMock();
  const { state, kin, keys } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const calls = { bombs: 0, homings: 0, starts: 0, retries: 0, toggles: 0, focus: 0, rolls: 0 };
  const sim = {
    triggerNovaBomb: () => calls.bombs++,
    spawnHomingBolt: () => calls.homings++,
    startMission: () => calls.starts++,
    retrySector: () => calls.retries++,
  };
  const photo = { togglePhotoMode: () => calls.toggles++, focusPhotoSubject: () => calls.focus++ };
  const sound = { playBarrelRoll: () => calls.rolls++, playUiClick() {} };
  let pads = [makePad()];
  const getPads = () => pads;
  const ctl = createGamepadController({ state, kin, keys, sound, sim, photo, getPads });
  const press = (i, down) => {
    pads[0].buttons[i].pressed = down;
  };
  return {
    state,
    keys,
    calls,
    ctl,
    pad: () => pads[0],
    press,
    setPads: (p) => {
      pads = p;
    },
    connect: () => window.dispatchEvent({ type: 'gamepadconnected' }),
    disconnect: () => window.dispatchEvent({ type: 'gamepaddisconnected' }),
  };
}

test('poll is a no-op until the browser reports a gamepad connection', () => {
  const t = setup();
  assert.equal(t.ctl.isActive(), false);
  assert.equal(t.ctl.poll(), false);
  t.connect();
  assert.equal(t.ctl.isActive(), true);
  assert.equal(t.ctl.poll(), true);
});

test('left stick maps to padX/padY with dead-zone; D-pad is the fallback', () => {
  const t = setup();
  t.connect();
  t.pad().axes[0] = 0.1;
  t.pad().axes[1] = 0.1;
  t.ctl.poll();
  assert.equal(t.state.padX, 0);
  assert.equal(t.state.padY, 0);

  t.pad().axes[0] = 1;
  t.pad().axes[1] = -1;
  t.ctl.poll();
  assert.ok(t.state.padX > 0.5);
  assert.ok(t.state.padY > 0.5);

  t.pad().axes[0] = 0;
  t.pad().axes[1] = 0;
  t.press(PAD.LEFT, true);
  t.press(PAD.UP, true);
  t.ctl.poll();
  assert.equal(t.state.padX, -1);
  assert.equal(t.state.padY, 1);

  t.pad().axes = [];
  t.press(PAD.LEFT, false);
  t.press(PAD.UP, false);
  t.press(PAD.RIGHT, true);
  t.press(PAD.DOWN, true);
  t.ctl.poll();
  assert.equal(t.state.padX, 1);
  assert.equal(t.state.padY, -1);
});

test('A fires, X locks then homes, B bombs (edge-triggered)', () => {
  const t = setup();
  t.connect();

  t.press(PAD.A, true);
  t.ctl.poll();
  assert.equal(t.state.fireHeld, true);
  t.ctl.poll();
  t.press(PAD.A, false);
  t.ctl.poll();
  assert.equal(t.state.fireHeld, false);

  t.press(PAD.X, true);
  t.ctl.poll();
  assert.equal(t.state.rmbHeld, true);
  t.state.lockedTarget = { alive: true, genId: 0 };
  t.state.lockedTargetGen = 0;
  t.press(PAD.X, false);
  t.ctl.poll();
  assert.equal(t.calls.homings, 1);
  assert.equal(t.state.rmbHeld, false);

  t.press(PAD.B, true);
  t.ctl.poll();
  t.ctl.poll();
  assert.equal(t.calls.bombs, 1);
});

test('triggers hold boost/brake keys; bumpers roll left / right', () => {
  const t = setup();
  t.connect();

  t.press(PAD.RT, true);
  t.press(PAD.LT, true);
  t.ctl.poll();
  assert.ok(t.keys.has('Space'));
  assert.ok(t.keys.has('KeyC'));
  t.press(PAD.RT, false);
  t.press(PAD.LT, false);
  t.ctl.poll();
  assert.ok(!t.keys.has('Space'));
  assert.ok(!t.keys.has('KeyC'));

  // Single press LB banks left without rolling; double-tap LB rolls left
  t.press(PAD.LB, true);
  t.ctl.poll();
  assert.equal(t.state.padBank, 1);
  assert.equal(t.calls.rolls, 0);
  t.press(PAD.LB, false);
  t.ctl.poll();
  assert.equal(t.state.padBank, 0);
  t.press(PAD.LB, true);
  t.ctl.poll();
  assert.equal(t.state.rollDir, 1);
  assert.equal(t.calls.rolls, 1);

  t.state.rollTimer = 0;
  t.state.rollCooldown = 0;
  t.press(PAD.LB, false);
  t.ctl.poll();

  // Single press RB banks right without rolling; double-tap RB rolls right
  t.press(PAD.RB, true);
  t.ctl.poll();
  assert.equal(t.state.padBank, -1);
  assert.equal(t.calls.rolls, 1);
  t.press(PAD.RB, false);
  t.ctl.poll();
  t.press(PAD.RB, true);
  t.ctl.poll();
  assert.equal(t.state.rollDir, -1);
  assert.equal(t.calls.rolls, 2);
  t.press(PAD.RB, false);
  t.ctl.poll();

  // Analog partial trigger values modulate padBoost / padBrake above 0.08 deadzone
  t.pad().buttons[PAD.RT] = { pressed: false, value: 0.54 };
  t.pad().buttons[PAD.LT] = { pressed: false, value: 0.04 };
  t.ctl.poll();
  assert.ok(t.state.padBoost > 0.45 && t.state.padBoost < 0.55);
  assert.equal(t.state.padBrake, 0);
});

test('Start launches / replays when idle and toggles photo mode in flight; Y cycles photo target', () => {
  const t = setup();
  t.connect();

  forceGameState(t.state, GAME_STATE.TITLE);
  t.press(PAD.START, true);
  t.ctl.poll();
  assert.equal(t.calls.starts, 1);
  t.press(PAD.START, false);
  t.ctl.poll();

  forceGameState(t.state, GAME_STATE.DYING_DIVE);
  t.press(PAD.START, true);
  t.ctl.poll();
  assert.equal(t.calls.starts, 1);
  t.press(PAD.START, false);
  t.ctl.poll();

  forceGameState(t.state, GAME_STATE.GAME_OVER);
  t.state.endScreenGuardTimer = 0.2;
  t.press(PAD.START, true);
  t.ctl.poll();
  assert.equal(t.calls.retries, 0);
  t.press(PAD.START, false);
  t.ctl.poll();

  t.state.endScreenGuardTimer = 0;
  t.press(PAD.START, true);
  t.ctl.poll();
  assert.equal(t.calls.retries, 1);
  t.press(PAD.START, false);
  t.ctl.poll();

  forceGameState(t.state, GAME_STATE.VICTORY);
  t.press(PAD.START, true);
  t.ctl.poll();
  assert.equal(t.calls.starts, 2);
  t.press(PAD.START, false);
  t.ctl.poll();

  forceGameState(t.state, GAME_STATE.CORRIDOR_PLAY);
  t.press(PAD.START, true);
  t.ctl.poll();
  assert.equal(t.calls.toggles, 1);
  t.press(PAD.START, false);
  t.ctl.poll();

  t.press(PAD.Y, true);
  t.ctl.poll();
  assert.equal(t.calls.focus, 0);
  t.press(PAD.Y, false);
  t.ctl.poll();
  forceGameState(t.state, GAME_STATE.PAUSED_PHOTO);
  t.press(PAD.Y, true);
  t.ctl.poll();
  assert.equal(t.calls.focus, 1);
});

test('disconnect, missing pad, or disconnected flag releases all gamepad state', () => {
  const t = setup();
  t.connect();
  t.pad().axes[0] = 1;
  t.press(PAD.RT, true);
  t.ctl.poll();
  assert.ok(t.keys.has('Space'));

  t.setPads([{ ...makePad(), connected: false }]);
  assert.equal(t.ctl.poll(), false);
  assert.equal(t.state.padX, 0);
  assert.ok(!t.keys.has('Space'));

  t.setPads(null);
  assert.equal(t.ctl.poll(), false);

  t.setPads([null, makePad()]);
  assert.equal(t.ctl.poll(), true);

  t.disconnect();
  assert.equal(t.ctl.isActive(), false);
  assert.equal(t.ctl.poll(), false);
});
