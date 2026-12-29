import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock } from './helpers/mocks.mjs';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { CMD, createCommandBus } from '../src/core/commandBus.js';
import { createGamepadController, PAD } from '../src/input/gamepad.js';

function makePad(id = 'Xbox Wireless Controller (STANDARD GAMEPAD)', index = 0) {
  return {
    id,
    index,
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 18 }, () => ({ pressed: false, value: 0 })),
  };
}

function setup({
  ui = null,
  commandBus = null,
  onActivityChange = null,
  padId = undefined,
  settings = null,
} = {}) {
  createDomMock();
  const { state, kin, keys } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const calls = {
    bombs: 0,
    homings: 0,
    starts: 0,
    retries: 0,
    skips: 0,
    toggles: 0,
    focus: 0,
    chrome: 0,
    rolls: 0,
    soundInits: 0,
  };
  const sim = {
    triggerNovaBomb: () => calls.bombs++,
    spawnHomingBolt: () => calls.homings++,
    startMission: () => calls.starts++,
    retrySector: () => calls.retries++,
    skipTransition: () => calls.skips++,
  };
  const photo = {
    togglePhotoMode: () => calls.toggles++,
    focusPhotoSubject: () => calls.focus++,
    togglePhotoUi: () => {
      state.photoUiHidden = !state.photoUiHidden;
      calls.chrome++;
      return state.photoUiHidden;
    },
  };
  const sound = {
    init: () => calls.soundInits++,
    playBarrelRoll: () => calls.rolls++,
    playUiClick() {},
  };
  let pads = [makePad(padId)];
  const getPads = () => pads;
  const ctl = createGamepadController({
    state,
    kin,
    sound,
    sim,
    photo,
    settings,
    ui,
    commandBus,
    onActivityChange,
    getPads,
  });
  const press = (i, down, value = down ? 1 : 0) => {
    pads[0].buttons[i].pressed = down;
    pads[0].buttons[i].value = value;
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
    connect: (padObj = null) => window.dispatchEvent({ type: 'gamepadconnected', gamepad: padObj }),
    disconnect: (padObj = null) => window.dispatchEvent({ type: 'gamepaddisconnected', gamepad: padObj }),
  };
}

test('poll is a no-op when idle until connected, and cold-activates on pre-connected pad activity', () => {
  const events = [];
  const t = setup({
    padId: 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)',
    onActivityChange: (ev) => events.push({ ...ev }),
  });
  assert.equal(t.ctl.isActive(), false);
  assert.equal(t.ctl.poll(), false);

  // Activity on already-plugged DualShock 4 cold-activates without waiting for gamepadconnected
  t.press(PAD.A, true);
  assert.equal(t.ctl.poll(), true);
  assert.equal(t.ctl.isActive(), true);
  assert.equal(t.ctl.getFamily(), 'playstation');
  assert.equal(t.state.gamepadFamily, 'playstation');
  assert.equal(t.calls.soundInits, 1);
  assert.ok(events.some((e) => e.active && e.family === 'playstation' && e.hasInput));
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

test('A fires, X locks then homes, B bombs, A skips transitions, Y dismisses comms', () => {
  let commsDismissed = 0;
  const t = setup({ ui: { dismissComms: () => ++commsDismissed } });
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
  t.press(PAD.B, false);
  t.ctl.poll();

  t.press(PAD.Y, true);
  t.ctl.poll();
  assert.equal(commsDismissed, 1);
  t.press(PAD.Y, false);
  t.ctl.poll();

  // Policy 1A: Cross / A must NOT skip cinematic transitions during live gameplay
  forceGameState(t.state, GAME_STATE.STAGE_INTRO);
  t.press(PAD.A, true);
  t.ctl.poll();
  assert.equal(t.calls.skips, 0);
});

test('L2/R2 modulate padBoost/padBrake purely analog without polluting keys; L1/R1 bank & double-tap roll', () => {
  const t = setup();
  t.connect();

  // Partial analog trigger press on DualShock 4 (pressed=true at 54% value) must stay analog, not snap to 1 via keys
  t.press(PAD.RT, true, 0.54);
  t.press(PAD.LT, true, 0.35);
  t.ctl.poll();
  assert.ok(!t.keys.has('Space'));
  assert.ok(!t.keys.has('KeyC'));
  assert.ok(t.state.padBoost > 0.45 && t.state.padBoost < 0.55);
  assert.ok(t.state.padBrake > 0.25 && t.state.padBrake < 0.35);

  t.press(PAD.RT, false, 0.04);
  t.press(PAD.LT, false, 0);
  t.ctl.poll();
  assert.equal(t.state.padBoost, 0);
  assert.equal(t.state.padBrake, 0);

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
});

test('DualShock 4 SHARE/Touchpad enters Photo Mode; sticks orbit, L2/R2 zoom, Y/X/L3/B drive all Photo actions without weapon leak', () => {
  const bus = createCommandBus();
  const busLog = [];
  let pauses = 0;
  bus.handle(CMD.PAUSE_TOGGLE, () => ++pauses);
  bus.handle(CMD.PHOTO_TOGGLE, () => busLog.push('photo_toggle'));
  bus.handle(CMD.PHOTO_NEXT_TARGET, () => busLog.push('next_target'));
  bus.handle(CMD.PHOTO_RESET_VIEW, () => busLog.push('reset_view'));
  bus.handle(CMD.PHOTO_TOGGLE_CHROME, () => busLog.push('toggle_chrome'));

  const t = setup({ commandBus: bus });
  t.connect();

  // In flight: START opens Pause, SHARE enters Photo Mode, TOUCHPAD enters Photo Mode
  t.press(PAD.START, true);
  t.ctl.poll();
  assert.equal(pauses, 1);
  t.press(PAD.START, false);
  t.ctl.poll();

  t.press(PAD.SELECT, true);
  t.ctl.poll();
  t.press(PAD.SELECT, false);
  t.ctl.poll();
  t.press(PAD.TOUCHPAD, true);
  t.ctl.poll();
  t.press(PAD.TOUCHPAD, false);
  t.ctl.poll();
  assert.deepEqual(busLog, ['photo_toggle', 'photo_toggle']);

  // Inside PAUSED_PHOTO: sticks orbit, L2/R2 zoom, Y target, X/R3 reset, SHARE/L3 hide UI, B/START exit, A does NOT fire
  busLog.length = 0;
  forceGameState(t.state, GAME_STATE.PAUSED_PHOTO);
  t.pad().axes[2] = 0.8;
  t.pad().axes[3] = -0.6;
  t.press(PAD.RT, true, 0.75);
  t.press(PAD.A, true);
  t.press(PAD.Y, true);
  t.ctl.poll();
  assert.ok(t.state.padOrbitX > 0.5);
  assert.ok(t.state.padOrbitY > 0.3);
  assert.ok(t.state.padOrbitZoom < -0.5);
  assert.equal(t.state.fireHeld, false);
  assert.equal(t.state.padBoost, 0);
  assert.deepEqual(busLog, ['next_target']);

  t.press(PAD.Y, false);
  t.press(PAD.RT, false, 0);
  t.press(PAD.A, false);
  t.press(PAD.X, true);
  t.press(PAD.L3, true);
  t.press(PAD.B, true);
  t.ctl.poll();
  assert.deepEqual(busLog, ['next_target', 'reset_view', 'toggle_chrome', 'photo_toggle']);

  // Direct fallback path (no commandBus): Photo Mode actions, D-Pad orbit, and START fallback
  const fb = setup();
  fb.connect();
  fb.ctl.resetInputNotified();
  fb.press(PAD.START, true);
  fb.ctl.poll();
  assert.equal(fb.calls.toggles, 1);
  fb.press(PAD.START, false);
  fb.ctl.poll();
  forceGameState(fb.state, GAME_STATE.PAUSED_PHOTO);
  fb.press(PAD.RIGHT, true);
  fb.press(PAD.Y, true);
  fb.press(PAD.X, true);
  fb.press(PAD.SELECT, true);
  fb.ctl.poll();
  assert.equal(fb.state.padOrbitX, 1);
  assert.equal(fb.calls.focus, 2);
  assert.equal(fb.calls.chrome, 1);
});

test('Title, Pause/Settings (full 2D nav + repeat + abort back) and End screens are 100% gamepad driven', () => {
  let pauseOpen = false;
  const navLog = [];
  const ui = {
    isPauseOpen: () => pauseOpen,
    isSettingsOpen: () => false,
    toggleSettings: (force) => {
      pauseOpen = Boolean(force);
      navLog.push(['settings', pauseOpen]);
    },
    cyclePauseTab: (dir) => navLog.push(['tab', dir]),
    navigateStartGamepad: (dx, dy) => {
      navLog.push(['startNav', dx, dy]);
      return true;
    },
    activateStartGamepad: () => {
      navLog.push(['startAct']);
      return false;
    },
    getSelectedMissionOpts: () => ({ startLevel: 2 }),
    navigatePauseGamepad: (dx, dy) => {
      navLog.push(['pauseNav', dx, dy]);
      return true;
    },
    activatePauseGamepad: () => {
      navLog.push(['pauseAct']);
      return true;
    },
    backPauseGamepad: () => {
      navLog.push(['pauseBack']);
      return true;
    },
    cycleFocus: (scope, dir) => navLog.push(['cycle', scope, dir]),
    activateFocusedButton: () => false,
  };
  const t = setup({ ui });
  t.connect();

  // Title: Left stick moves with auto-repeat, Y opens Settings, START launches selected mission
  forceGameState(t.state, GAME_STATE.TITLE);
  t.pad().axes[1] = 0.9;
  t.ctl.poll(0.016);
  t.ctl.poll(0.2);
  t.ctl.poll(0.2); // exceeds 0.36s initial repeat threshold
  assert.equal(navLog.filter(([k]) => k === 'startNav').length, 2);
  t.pad().axes[1] = 0;
  t.ctl.poll(0.016);

  t.press(PAD.Y, true);
  t.ctl.poll(0.016);
  assert.equal(pauseOpen, true);
  t.press(PAD.Y, false);
  t.ctl.poll(0.016);

  // Pause: LB/RB cycle tabs, D-Pad navigates settings rows, A activates, B calls backPauseGamepad, START closes
  t.press(PAD.RB, true);
  t.press(PAD.RIGHT, true);
  t.press(PAD.A, true);
  t.ctl.poll(0.016);
  t.press(PAD.RB, false);
  t.press(PAD.RIGHT, false);
  t.press(PAD.A, false);
  t.ctl.poll(0.016);
  t.press(PAD.B, true);
  t.ctl.poll(0.016);
  t.press(PAD.B, false);
  t.ctl.poll(0.016);
  t.press(PAD.START, true);
  t.ctl.poll(0.016);
  t.press(PAD.START, false);
  t.ctl.poll(0.016);
  assert.equal(pauseOpen, false);
  assert.ok(navLog.some(([k, d]) => k === 'tab' && d === 1));
  assert.ok(navLog.some(([k, dx]) => k === 'pauseNav' && dx === 1));
  assert.ok(navLog.some(([k]) => k === 'pauseAct'));
  assert.ok(navLog.some(([k]) => k === 'pauseBack'));

  // DYING_DIVE ignores weapons & clears pad outputs
  forceGameState(t.state, GAME_STATE.DYING_DIVE);
  t.press(PAD.A, true);
  t.ctl.poll(0.016);
  assert.equal(t.state.fireHeld, false);
  t.press(PAD.A, false);
  t.ctl.poll(0.016);

  // GAME_OVER respects guard timer, retries on START, VICTORY starts new run
  forceGameState(t.state, GAME_STATE.GAME_OVER);
  t.state.endScreenGuardTimer = 0.2;
  t.press(PAD.START, true);
  t.ctl.poll(0.016);
  assert.equal(t.calls.retries, 0);
  t.press(PAD.START, false);
  t.ctl.poll(0.016);

  t.state.endScreenGuardTimer = 0;
  t.press(PAD.START, true);
  t.ctl.poll(0.016);
  assert.equal(t.calls.retries, 1);
  t.press(PAD.START, false);
  t.ctl.poll(0.016);

  forceGameState(t.state, GAME_STATE.VICTORY);
  t.press(PAD.START, true);
  t.ctl.poll(0.016);
  assert.equal(t.calls.starts, 1);
});

test('disconnect, multi-pad fallback, and missing pad release all gamepad state cleanly', () => {
  const t = setup();
  const pad0 = makePad('Xbox Controller', 0);
  const pad1 = makePad('DualSense Wireless Controller', 1);
  t.setPads([pad0, pad1]);
  t.connect(pad0);
  t.pad().axes[0] = 1;
  t.press(PAD.RT, true, 1);
  t.ctl.poll();
  assert.equal(t.state.padBoost, 1);

  // Disconnecting pad 0 while pad 1 remains keeps controller active and switches family to PlayStation
  t.disconnect(pad0);
  assert.equal(t.ctl.isActive(), true);
  assert.equal(t.ctl.getFamily(), 'playstation');

  t.setPads([{ ...makePad(), connected: false }]);
  assert.equal(t.ctl.poll(), false);
  assert.equal(t.state.padX, 0);
  assert.equal(t.state.padBoost, 0);

  t.setPads(null);
  assert.equal(t.ctl.poll(), false);

  t.setPads([null, makePad()]);
  assert.equal(t.ctl.poll(), true);

  t.disconnect();
  assert.equal(t.ctl.isActive(), false);
  assert.equal(t.ctl.poll(), false);
});

test('Replay deck & settings popover are 100% gamepad driven (DS4 & Xbox) without weapon leak', () => {
  const bus = createCommandBus();
  const log = [];
  let replayOpen = true;
  let settingsOpen = false;
  bus.handle(CMD.PAUSE_TOGGLE, (v) => log.push(`pause:${v}`));
  bus.handle(CMD.PHOTO_TOGGLE, () => log.push('photo'));

  const ui = {
    isReplayBarOpen: () => replayOpen,
    isReplaySettingsOpen: () => settingsOpen,
    toggleReplayPlayPause: () => (log.push('play_pause'), true),
    jumpReplaySector: (d) => (log.push(`sector:${d}`), true),
    seekReplaySeconds: (s) => (log.push(`seek:${s}`), true),
    stepReplayFrame: (d) => (log.push(`frame:${d}`), true),
    toggleReplayCleanHud: () => (log.push('clean_hud'), true),
    toggleReplaySettings: (v) => {
      settingsOpen = !settingsOpen;
      log.push(`settings:${v}:${settingsOpen}`);
      return settingsOpen;
    },
    navigateReplayGamepad: (dx, dy) => (log.push(`nav:${dx},${dy}`), true),
    activateReplayGamepad: () => {
      log.push('act');
      return true;
    },
    backReplayGamepad: () => {
      log.push('back');
      settingsOpen = false;
      return true;
    },
  };

  // Native DS4 / DualSense path
  const t = setup({
    ui,
    commandBus: bus,
    padId: 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)',
  });
  t.connect();
  assert.equal(t.ctl.getFamily(), 'playstation');

  // START opens Pause/Settings modal; B toggles play/pause; LB/RB jump sectors; LT/RT seek ±5s (playing) / ±1f (paused)
  t.press(PAD.START, true);
  t.ctl.poll(0.016);
  t.press(PAD.START, false);
  t.press(PAD.B, true);
  t.ctl.poll(0.016);
  t.press(PAD.B, false);
  t.press(PAD.LB, true);
  t.ctl.poll(0.016);
  t.press(PAD.LB, false);
  t.press(PAD.RB, true);
  t.ctl.poll(0.016);
  t.press(PAD.RB, false);
  t.press(PAD.LT, true, 0.9);
  t.ctl.poll(0.016);
  t.press(PAD.LT, false, 0);
  t.ctl.poll(0.016);
  t.state.userPaused = true;
  t.press(PAD.RT, true, 0.9);
  t.ctl.poll(0.016);
  t.press(PAD.RT, false, 0);
  t.state.userPaused = false;
  t.press(PAD.A, true);
  t.ctl.poll(0.016);
  t.press(PAD.A, false);
  assert.equal(t.state.fireHeld, false);

  // Stick right triggers auto-repeat scrub (0.36s initial threshold)
  t.pad().axes[0] = 0.9;
  t.ctl.poll(0.016);
  t.ctl.poll(0.2);
  t.ctl.poll(0.2);
  t.pad().axes[0] = 0;
  t.ctl.poll(0.016);

  // Y opens settings popover ('main') -> D-pad/A navigate inside -> B unwinds
  t.press(PAD.Y, true);
  t.ctl.poll(0.016);
  t.press(PAD.Y, false);
  t.press(PAD.RIGHT, true);
  t.press(PAD.A, true);
  t.ctl.poll(0.016);
  t.press(PAD.RIGHT, false);
  t.press(PAD.A, false);
  t.press(PAD.B, true);
  t.ctl.poll(0.016);
  t.press(PAD.B, false);
  t.ctl.poll(0.016);

  // X (Xbox) and TOUCHPAD (DS4) both open Photo Mode while replay is active; PAUSED_PHOTO takes precedence over replay deck
  t.press(PAD.X, true);
  t.ctl.poll(0.016);
  t.press(PAD.X, false);
  t.press(PAD.TOUCHPAD, true);
  t.ctl.poll(0.016);
  t.press(PAD.TOUCHPAD, false);
  forceGameState(t.state, GAME_STATE.PAUSED_PHOTO);
  t.press(PAD.RIGHT, true);
  t.ctl.poll(0.016);
  assert.equal(t.state.padOrbitX, 1);
  t.press(PAD.RIGHT, false);
  forceGameState(t.state, GAME_STATE.CORRIDOR_PLAY);

  // SELECT toggles Clean HUD / Cinema
  t.press(PAD.SELECT, true);
  t.ctl.poll(0.016);
  assert.deepEqual(log, [
    'pause:true',
    'play_pause',
    'sector:-1',
    'sector:1',
    'seek:-5',
    'frame:1',
    'act',
    'nav:1,0',
    'nav:1,0',
    'settings:main:true',
    'nav:1,0',
    'act',
    'back',
    'photo',
    'photo',
    'clean_hud',
  ]);

  // Xbox / generic fallback: A falls back to play/pause when activateReplayGamepad() returns false; START falls back to ui.togglePause
  const fbLog = [];
  const fb = setup({
    padId: 'USB Gamepad (Vendor: 0079 Product: 0006)',
    ui: {
      isReplayBarOpen: () => true,
      isReplaySettingsOpen: () => false,
      activateReplayGamepad: () => false,
      toggleReplayPlayPause: () => (fbLog.push('play_fb'), true),
      togglePause: (v) => fbLog.push(`pause_fb:${v}`),
      toggleReplayCleanHud: () => (fbLog.push('clean_fb'), true),
    },
  });
  fb.connect();
  assert.equal(fb.ctl.getFamily(), 'xbox');
  fb.press(PAD.A, true);
  fb.ctl.poll(0.016);
  fb.press(PAD.A, false);
  fb.press(PAD.START, true);
  fb.ctl.poll(0.016);
  fb.press(PAD.START, false);
  fb.press(PAD.SELECT, true);
  fb.ctl.poll(0.016);
  assert.deepEqual(fbLog, ['play_fb', 'pause_fb:true', 'clean_fb']);
});

test('My Replays modal intercepts gamepad navigation (stick/D-pad, A activate, B/START close) without Title leak', () => {
  let modalOpen = true;
  const log = [];
  const ui = {
    isReplaysModalOpen: () => modalOpen,
    navigateReplaysGamepad: (dx, dy) => (log.push(`nav:${dx},${dy}`), true),
    activateReplaysGamepad: () => (log.push('act'), true),
    backReplaysGamepad: () => {
      modalOpen = false;
      log.push('back');
      return true;
    },
    navigateStartGamepad: () => (log.push('start_leak'), true),
    activateStartGamepad: () => (log.push('start_act_leak'), true),
  };
  const t = setup({ ui });
  t.connect();
  forceGameState(t.state, GAME_STATE.TITLE);

  // D-pad down + right + A activate inside modal without leaking to Title screen
  t.press(PAD.DOWN, true);
  t.ctl.poll(0.016);
  t.press(PAD.DOWN, false);
  t.press(PAD.RIGHT, true);
  t.ctl.poll(0.016);
  t.press(PAD.RIGHT, false);
  t.press(PAD.A, true);
  t.ctl.poll(0.016);
  t.press(PAD.A, false);
  assert.equal(t.calls.starts, 0);

  // B closes modal
  t.press(PAD.B, true);
  t.ctl.poll(0.016);
  t.press(PAD.B, false);
  t.ctl.poll(0.016);
  assert.equal(modalOpen, false);

  // Reopen & verify START also closes modal (consistent with Pause)
  modalOpen = true;
  t.press(PAD.START, true);
  t.ctl.poll(0.016);
  assert.equal(modalOpen, false);
  assert.deepEqual(log, ['nav:0,1', 'nav:1,0', 'act', 'back', 'back']);
});

test('T8 (#92): generic USB adapter flags genericAdapter while DS4/Xbox remain native and resets on disconnect', () => {
  const events = [];
  const t = setup({
    onActivityChange: (ev) => events.push({ ...ev }),
  });
  const genericPad = makePad('Twin USB Joystick', 0);
  t.setPads([genericPad]);
  t.connect(genericPad);
  assert.equal(t.ctl.getFamily(), 'xbox');
  assert.equal(t.ctl.isGenericAdapter(), true);
  assert.equal(t.state.gamepadGeneric, true);
  assert.equal(events.at(-1).genericAdapter, true);

  const ds4 = makePad('Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)', 0);
  t.setPads([ds4]);
  t.ctl.poll(0.016);
  assert.equal(t.ctl.getFamily(), 'playstation');
  assert.equal(t.ctl.isGenericAdapter(), false);
  assert.equal(t.state.gamepadGeneric, false);

  t.setPads([genericPad]);
  t.ctl.poll(0.016);
  assert.equal(t.ctl.isGenericAdapter(), true);
  t.setPads([]);
  t.disconnect(genericPad);
  assert.equal(t.ctl.isGenericAdapter(), false);
  assert.equal(t.state.gamepadGeneric, false);
});

test('T8 (#92): Right Stick Y and L2/R2 scroll open Pause/Settings panels smoothly via ui.scrollMenuGamepad', () => {
  const scrollDeltas = [];
  const t = setup({
    ui: {
      isPauseOpen: () => true,
      scrollMenuGamepad: (d) => scrollDeltas.push(d),
    },
  });
  t.connect();
  t.pad().axes[3] = 1;
  t.ctl.poll(0.1);
  assert.ok(scrollDeltas.at(-1) > 40, 'Right stick down scrolls down');

  t.pad().axes[3] = 0;
  t.press(PAD.LT, true, 1);
  t.ctl.poll(0.1);
  assert.ok(scrollDeltas.at(-1) < -40, 'L2/LT scrolls up (DS2 single-stick fallback)');

  t.press(PAD.LT, false, 0);
  t.press(PAD.RT, true, 1);
  t.ctl.poll(0.1);
  assert.ok(scrollDeltas.at(-1) > 40, 'R2/RT scrolls down (DS2 single-stick fallback)');
});

test('T5 (#89): live gamepad stick deadzone, trigger deadzone, sensitivity and response curve suppress drift in flight', () => {
  const settings = {
    gamepadStickDeadzone: 0.32,
    gamepadTriggerDeadzone: 0.25,
    gamepadSensitivity: 1.0,
    gamepadCurve: 1.25,
  };
  const t = setup({ settings });
  t.connect();
  forceGameState(t.state, GAME_STATE.CORRIDOR_PLAY);

  // Aging DS2 stick drift (0.28) is suppressed when stick deadzone is raised to 0.32
  t.pad().axes[0] = 0.28;
  t.press(PAD.RT, true, 0.2); // below trigger deadzone 0.25
  t.ctl.poll(0.016);
  assert.equal(t.state.padX, 0, 'stick drift <= deadzone must yield 0');
  assert.equal(t.state.padBoost, 0, 'trigger value <= trigger deadzone must yield 0');

  // Lower deadzone + higher sensitivity + linear curve (1.0) immediately increases response
  settings.gamepadStickDeadzone = 0.1;
  settings.gamepadTriggerDeadzone = 0.05;
  settings.gamepadCurve = 1.0;
  settings.gamepadSensitivity = 1.4;
  t.pad().axes[0] = 0.5;
  t.press(PAD.RT, true, 0.5);
  t.ctl.poll(0.016);
  assert.ok(t.state.padX > 0.6, `expected sensitive linear response > 0.6, got ${t.state.padX}`);
  assert.ok(t.state.padBoost > 0.4, `expected analog trigger > 0.4, got ${t.state.padBoost}`);
});

test('Issue #100: Right Stick & L2/R2 orbit 3D SHIP hangar when active and fall back to panel scroll otherwise', () => {
  const orbitCalls = [];
  const scrollDeltas = [];
  let shipTabActive = true;
  const t = setup({
    ui: {
      isPauseOpen: () => true,
      orbitShipPreviewGamepad: (rx, ry, zoom, dt) => {
        if (!shipTabActive) return false;
        orbitCalls.push({ rx, ry, zoom, dt });
        return true;
      },
      scrollMenuGamepad: (d) => scrollDeltas.push(d),
    },
  });
  t.connect();

  // SHIP tab active: Right Stick X/Y + L2 zoom route to 3D hangar orbit, 0 panel scroll
  t.pad().axes[2] = 0.8;
  t.pad().axes[3] = -0.6;
  t.press(PAD.LT, true, 0.7);
  t.ctl.poll(0.05);
  assert.equal(orbitCalls.length, 1);
  assert.ok(orbitCalls[0].rx > 0.5);
  assert.ok(orbitCalls[0].ry < -0.4);
  assert.ok(orbitCalls[0].zoom > 0.5);
  assert.equal(scrollDeltas.length, 0);

  // R2 zooms in (negative zoom delta)
  t.pad().axes[2] = 0;
  t.pad().axes[3] = 0;
  t.press(PAD.LT, false, 0);
  t.press(PAD.RT, true, 0.9);
  t.ctl.poll(0.05);
  assert.equal(orbitCalls.length, 2);
  assert.ok(orbitCalls[1].zoom < -0.7);
  assert.equal(scrollDeltas.length, 0);

  // Non-SHIP tab (or scrolled past preview): falls back seamlessly to scrollMenuGamepad
  shipTabActive = false;
  t.pad().axes[3] = 1;
  t.press(PAD.RT, false, 0);
  t.ctl.poll(0.1);
  assert.equal(orbitCalls.length, 2);
  assert.ok(scrollDeltas.at(-1) > 40);
});
