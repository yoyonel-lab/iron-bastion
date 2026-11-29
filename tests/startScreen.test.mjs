import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock } from './helpers/mocks.mjs';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { CMD, createCommandBus } from '../src/core/commandBus.js';
import { createUiShell } from '../src/ui/uiShell.js';
import { bindInputHandlers } from '../src/input/keyboardMouse.js';
import { createGamepadController, PAD } from '../src/input/gamepad.js';
import {
  applyStartKeycaps,
  createStartScreenController,
  formatLastRunNote,
  loadStartProgress,
  resolveRecommendedSector,
  saveStartProgress,
} from '../src/ui/startScreen.js';

function makeMemoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    clear: () => data.clear(),
  };
}

test('startScreen progress helpers sanitize, persist, format last-run notes, and pick recommended sector', () => {
  const storage = makeMemoryStorage();
  assert.deepEqual(loadStartProgress(storage), { lastRun: null, clearedSectors: [] });

  storage.setItem('iron_bastion_progress_v1', '{bad-json');
  assert.deepEqual(loadStartProgress(storage), { lastRun: null, clearedSectors: [] });

  const saved = saveStartProgress(
    { lastRun: { outcome: 'defeat', level: 1, score: 420 }, clearedSectors: [2, 99, 2] },
    storage
  );
  assert.deepEqual(saved, { lastRun: { outcome: 'defeat', level: 1, score: 420 }, clearedSectors: [2] });
  assert.deepEqual(loadStartProgress(storage), saved);

  assert.equal(formatLastRunNote(null), 'READY FOR SORTIE · SECTOR 01 CORRIDOR');
  assert.equal(
    formatLastRunNote({ outcome: 'defeat', level: 1, score: 0 }),
    'LAST RUN — FAILED · RETRY THE CORRIDOR'
  );
  assert.equal(
    formatLastRunNote({ outcome: 'defeat', level: 2, score: 0 }),
    'LAST RUN — FAILED · RETRY RED CANYON'
  );
  assert.equal(
    formatLastRunNote({ outcome: 'victory', level: 3, score: 1250 }),
    'LAST RUN — SECTOR 03 CLEARED · SCORE 001250'
  );

  assert.equal(resolveRecommendedSector([]), 1);
  assert.equal(resolveRecommendedSector([1]), 2);
  assert.equal(resolveRecommendedSector([1, 2]), 3);
  assert.equal(resolveRecommendedSector([1, 2, 3]), 1);
});

test('createStartScreenController syncs audio/input/settings chips, AZERTY keycaps, and mission progression', async () => {
  createDomMock();
  const storage = makeMemoryStorage();
  const state = { mouseAim: false };
  let bgmOn = true;
  let sfxOn = true;
  let settingsToggles = 0;
  const sound = {
    toggleBgm: () => {
      bgmOn = !bgmOn;
      return bgmOn;
    },
    toggleMute: () => {
      sfxOn = !sfxOn;
      return sfxOn;
    },
    isBgmEnabled: () => bgmOn,
    isMuted: () => !sfxOn,
  };
  const ui = {
    toggleSettings: () => {
      settingsToggles++;
    },
  };

  // Add replaceChildren helper to steer/roll elements to test kbd node replacement
  for (const id of ['bf-steer-keys', 'bf-roll-keys']) {
    const el = document.getElementById(id);
    el.children = [];
    el.replaceChildren = (...nodes) => {
      el.children = nodes;
      el.textContent = nodes.map((n) => n.textContent).join(' ');
    };
  }

  const ctl = createStartScreenController({
    doc: document,
    win: window,
    nav: { language: 'fr-FR' },
    storage,
    state,
    sound,
    ui,
  });

  assert.equal(document.getElementById('bf-steer-keys').textContent, 'ZQSD ARROWS');
  assert.equal(document.getElementById('bf-roll-keys').textContent, 'A E ×2');
  assert.equal(document.getElementById('bf-bgm-chip').textContent, 'BGM : ON');
  assert.equal(document.getElementById('bf-sfx-chip').textContent, 'SFX : ON');
  assert.equal(document.getElementById('bf-input-chip').textContent, 'KEYBOARD');
  assert.equal(document.getElementById('sector-badge-1').textContent, 'RECOMMENDED');
  assert.equal(document.getElementById('sector-badge-2').classList.contains('is-hidden'), true);

  document.getElementById('bf-bgm-chip').dispatchEvent({ type: 'click' });
  assert.equal(document.getElementById('bf-bgm-chip').textContent, 'BGM : OFF');
  assert.equal(document.getElementById('bgm-pill').textContent, 'BGM: OFF');

  document.getElementById('bf-sfx-chip').dispatchEvent({ type: 'click' });
  assert.equal(document.getElementById('bf-sfx-chip').textContent, 'SFX : OFF');
  assert.equal(document.getElementById('sfx-pill').textContent, 'SFX: OFF');

  document.getElementById('bf-settings-chip').dispatchEvent({ type: 'click' });
  assert.equal(settingsToggles, 1);

  document.getElementById('bf-input-chip').dispatchEvent({ type: 'click' });
  assert.equal(state.mouseAim, true);
  assert.equal(document.getElementById('bf-input-chip').textContent, 'MOUSE AIM');

  window.dispatchEvent({ type: 'gamepadconnected' });
  assert.equal(document.getElementById('bf-input-chip').textContent, 'GAMEPAD');
  window.dispatchEvent({ type: 'gamepaddisconnected' });
  assert.equal(document.getElementById('bf-input-chip').textContent, 'MOUSE AIM');

  // Record defeat then victory progression
  ctl.recordMissionEnd({ victory: false, level: 1, score: 500 });
  assert.equal(document.getElementById('last-run-note').textContent, 'LAST RUN — FAILED · RETRY THE CORRIDOR');
  assert.equal(document.getElementById('last-run-note').classList.contains('is-fail'), true);

  ctl.recordMissionEnd({ victory: true, level: 1, score: 1500 });
  assert.equal(
    document.getElementById('last-run-note').textContent,
    'LAST RUN — SECTOR 01 CLEARED · SCORE 001500'
  );
  assert.equal(document.getElementById('sector-badge-1').textContent, 'CLEARED');
  assert.equal(document.getElementById('sector-badge-2').textContent, 'RECOMMENDED');
  assert.deepEqual(ctl.getProgress().clearedSectors, [1]);

  // Verify QWERTY layout via Keyboard API
  createStartScreenController({
    doc: document,
    win: window,
    nav: { keyboard: { getLayoutMap: () => Promise.resolve(new Map([['KeyW', 'w']])) } },
    storage,
    state,
    sound,
    ui,
  });
  await Promise.resolve();
  assert.equal(document.getElementById('bf-steer-keys').textContent, 'WASD ZQSD ARROWS');
  assert.equal(document.getElementById('bf-roll-keys').textContent, 'Q E ×2');

  // Touch mode chip label
  const touchCtl = createStartScreenController({
    doc: document,
    win: window,
    nav: {},
    storage,
    state,
    sound,
    ui,
    isTouchEnabled: () => true,
  });
  touchCtl.syncInputChip();
  assert.equal(document.getElementById('bf-input-chip').textContent, 'TOUCH');

  // Fallback without replaceChildren & null-safe doc/storage branches
  const plain = document.getElementById('bf-roll-keys');
  delete plain.replaceChildren;
  applyStartKeycaps(document, true);
  assert.equal(plain.textContent, 'A E ×2');

  const throwingStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
  };
  assert.deepEqual(loadStartProgress(throwingStorage), { lastRun: null, clearedSectors: [] });
  assert.deepEqual(saveStartProgress(null, throwingStorage), { lastRun: null, clearedSectors: [] });
  assert.equal(
    formatLastRunNote({ outcome: 'defeat', level: 9, score: 0 }),
    'LAST RUN — FAILED · RETRY SECTOR 09'
  );

  const nullCtl = createStartScreenController({
    doc: null,
    win: null,
    nav: { keyboard: { getLayoutMap: () => Promise.reject(new Error('denied')) } },
    storage: throwingStorage,
  });
  nullCtl.recordMissionEnd({ victory: true, level: 2, score: 900 });
  nullCtl.syncAll();
  assert.deepEqual(nullCtl.getProgress().clearedSectors, [2]);
});

test('Start screen keyboard shortcuts map 1/2/3 to Sectors 1/2/3 and 4/5/6 to Bosses in visual order, with gamepad focus nav', () => {
  createDomMock();
  const { state, kin, keys } = createGameState();
  forceGameState(state, GAME_STATE.TITLE);
  const launched = [];
  let syncCalls = 0;

  const sim = {
    startMission: (opts) => launched.push(opts),
    enterPhase2Boss() {},
    triggerNovaBomb() {},
    spawnHomingBolt() {},
  };
  const sound = { init() {}, playUiClick() {}, toggleBgm: () => false, toggleMute: () => false };
  const photo = { togglePhotoMode() {}, focusPhotoSubject() {} };
  const ui = {
    toggleProfiler() {},
    toggleSettings() {},
    syncStartScreen: () => syncCalls++,
  };

  bindInputHandlers({
    state,
    kin,
    keys,
    renderer: { domElement: document.createElement('canvas') },
    sound,
    sim,
    photo,
    ui,
  });

  for (const code of ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6']) {
    window.dispatchEvent({ type: 'keydown', code });
  }
  assert.deepEqual(launched, [
    false,
    { startLevel: 2 },
    { startLevel: 3 },
    { startLevel: 2, jumpToBoss: true },
    { startLevel: 3, jumpToBoss: true },
    true,
  ]);

  window.dispatchEvent({ type: 'keydown', code: 'KeyN' });
  window.dispatchEvent({ type: 'keydown', code: 'KeyV' });
  window.dispatchEvent({ type: 'keydown', code: 'KeyM' });
  assert.equal(syncCalls, 3);

  // Gamepad D-pad cycles focus across start buttons and A activates focused button
  const pad = {
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false })),
  };
  const btnLevel2 = document.getElementById('btn-start-level2');
  btnLevel2.id = 'btn-start-level2';
  btnLevel2.click = () => btnLevel2.dispatchEvent({ type: 'click' });
  const btnPlay = document.getElementById('btn-play');
  btnPlay.id = 'btn-play';
  const btnLevel1 = document.getElementById('btn-start-level1');
  btnLevel1.id = 'btn-start-level1';

  const commandBus = createCommandBus();
  commandBus.handle(CMD.MISSION_START, (opts) => sim.startMission(opts));
  const uiShell = createUiShell({ commandBus, doc: document });
  const gp = createGamepadController({
    state,
    kin,
    keys,
    sound,
    sim,
    photo,
    ui: uiShell,
    commandBus,
    getPads: () => [pad],
  });
  window.dispatchEvent({ type: 'gamepadconnected' });

  // Press RIGHT 3 times: btn-play -> btn-start-level1 -> btn-start-level2
  for (let i = 0; i < 3; i++) {
    pad.buttons[PAD.RIGHT].pressed = true;
    gp.poll();
    pad.buttons[PAD.RIGHT].pressed = false;
    gp.poll();
  }
  assert.equal(document.activeElement, btnLevel2);

  pad.buttons[PAD.A].pressed = true;
  gp.poll();
  assert.deepEqual(launched[launched.length - 1], { startLevel: 2 });
});
