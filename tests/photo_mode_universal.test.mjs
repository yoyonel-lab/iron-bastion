import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_EVENT, GAME_STATE, createGameFsm, forceGameState } from '../src/core/gameFsm.js';
import { SESSION_EVENT, SESSION_STATE, createSessionFsm, forceSessionState } from '../src/core/sessionFsm.js';
import { CMD, createCommandBus } from '../src/core/commandBus.js';
import {
  PHOTO_FOCAL_DEFAULT_MM,
  PHOTO_FOCAL_MAX_MM,
  PHOTO_FOCAL_MIN_MM,
  PHOTO_ROLL_MAX_DEG,
  PHOTO_ROLL_MIN_DEG,
  createPhotoController,
} from '../src/gameplay/photoMode.js';
import { applyInterpolatedTransforms } from '../src/graphics/sceneVisualSystems.js';
import { createReplayBarAdapter } from '../src/app/replaySession.js';
import { createChunkedSeeker, createReplaySeekOps } from '../src/app/replaySeek.js';
import { captureCleanPhotoPng, createPhotoOverlay } from '../src/ui/photoOverlay.js';
import { createPauseMenuController } from '../src/ui/pauseMenu.js';
import { bindInputHandlers } from '../src/input/keyboardMouse.js';
import { PAD, createGamepadController } from '../src/input/gamepad.js';

function makeClassList() {
  const set = new Set();
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      const next = typeof force === 'boolean' ? force : !set.has(c);
      if (next) set.add(c);
      else set.delete(c);
      return next;
    },
  };
}

function makeEl(id = '', tag = 'div') {
  const listeners = new Map();
  return {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    textContent: '',
    disabled: false,
    tabIndex: 0,
    dataset: {},
    style: {},
    classList: makeClassList(),
    attrs: new Map(),
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
    },
    getAttribute(k) {
      return this.attrs.get(k) ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, ev = {}) {
      if (type === 'click' && this.disabled) return;
      const payload = { target: this, currentTarget: this, preventDefault() {}, ...ev };
      for (const fn of listeners.get(type) || []) fn(payload);
    },
    focus() {},
    blur() {
      this.blurred = true;
    },
    click() {
      this.clicked = true;
      this.dispatch('click');
    },
    remove() {
      this.removed = true;
    },
    scrollIntoView() {},
    appendChild(child) {
      this.lastChild = child;
      return child;
    },
    closest() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
}

function makeMockDoc(ids = []) {
  const map = new Map();
  for (const id of ids) map.set(id, makeEl(id));
  const body = makeEl('body', 'body');
  return {
    body,
    activeElement: body,
    getElementById: (id) => map.get(id) || null,
    createElement: (tag) => makeEl('', tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
}

function makePhotoRig({ initialSession = SESSION_STATE.LIVE_PLAY, initialGame = GAME_STATE.CORRIDOR_PLAY } = {}) {
  const { state, kin } = createGameState();
  forceGameState(state, initialGame);
  forceSessionState(state, initialSession);
  const fsm = createGameFsm({ state });
  const sessionFsm = createSessionFsm({ state });
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
  camera.position.set(0, 8, 14);
  camera.lookAt(0, 6, 0);
  const orbitControls = {
    enabled: false,
    target: new THREE.Vector3(0, 6, 0),
    minDistance: 2,
    maxDistance: 120,
    updateCalls: 0,
    update() {
      this.updateCalls++;
      camera.lookAt(this.target);
    },
  };
  const opticsLog = [];
  const photo = createPhotoController({
    state,
    kin,
    fsm,
    sessionFsm,
    arwing: { shipRoot: { position: new THREE.Vector3(0, 6, 0) } },
    boss: null,
    enemies: [],
    sceneryList: [],
    camera,
    orbitControls,
    onOpticsChange: (o) => opticsLog.push({ ...o }),
  });
  return { state, kin, fsm, sessionFsm, camera, orbitControls, photo, opticsLog };
}

test('Photo optics: focal 18-120mm, roll -45..+45 deg, keyboard orbit roll lock, reset & exit restore', () => {
  const { state, camera, orbitControls, photo, opticsLog } = makePhotoRig();
  assert.equal(photo.togglePhotoMode(), true);
  assert.equal(state.photoFocalMm, PHOTO_FOCAL_DEFAULT_MM);
  assert.equal(state.photoRollDeg, 0);
  assert.equal(camera.userData._appliedFocal, 40);

  // Focal clamping
  assert.equal(photo.setFocalLength(5), PHOTO_FOCAL_MIN_MM);
  assert.equal(photo.setFocalLength(250), PHOTO_FOCAL_MAX_MM);
  assert.equal(photo.setFocalLength(50), 50);
  assert.equal(photo.adjustFocalLength(2), 52);
  assert.equal(photo.adjustFocalLength(-10), 42);
  assert.equal(camera.userData._appliedFocal, 42);

  // Roll clamping & quaternion twist
  const baseQuat = camera.quaternion.clone();
  assert.equal(photo.setRoll(-90), PHOTO_ROLL_MIN_DEG);
  assert.equal(photo.setRoll(90), PHOTO_ROLL_MAX_DEG);
  assert.equal(photo.setRoll(15), 15);
  assert.equal(photo.adjustRoll(5), 20);
  const rolledQuat = camera.quaternion.clone();
  assert.ok(baseQuat.angleTo(rolledQuat) > 0.3);

  // Roll persists across stepKeyboardOrbit
  const keys = new Set(['ArrowRight']);
  photo.stepKeyboardOrbit(keys, 0.2);
  const unrolled = camera.clone();
  unrolled.lookAt(orbitControls.target);
  assert.ok(unrolled.quaternion.angleTo(camera.quaternion) > 0.3);

  // captureCameraRig & restoreCameraRig preserve exact camera & optics
  const rig = photo.captureCameraRig();
  photo.setFocalLength(85);
  photo.setRoll(-30);
  camera.position.set(10, 20, 30);
  assert.equal(photo.restoreCameraRig(rig), true);
  assert.equal(state.photoFocalMm, 42);
  assert.equal(state.photoRollDeg, 20);
  assert.ok(camera.position.distanceTo(rig.pos) < 1e-6);

  // resetOptics returns to 40mm / 0deg
  photo.resetOptics();
  assert.deepEqual(photo.getOptics(), { focalMm: 40, rollDeg: 0 });
  assert.ok(opticsLog.length >= 6);

  // Roll persists across applyInterpolatedTransforms while PAUSED_PHOTO (OrbitControls.update())
  photo.setRoll(25);
  const expectedAngle = 25 * (Math.PI / 180);
  applyInterpolatedTransforms({
    alpha: 1,
    liveTime: 1,
    renderDt: 0,
    state,
    kin: createGameState().kin,
    arwing: {
      shipRoot: {
        visible: false,
        position: new THREE.Vector3(),
        rotation: new THREE.Euler(),
        scale: new THREE.Vector3(1, 1, 1),
      },
      attitudePivot: { quaternion: new THREE.Quaternion(), position: new THREE.Vector3() },
      rollSpinPivot: { quaternion: new THREE.Quaternion() },
      ailerons: [{ rotation: new THREE.Euler() }, { rotation: new THREE.Euler() }],
      rudders: [],
      plumeGroup: { visible: false, scale: new THREE.Vector3(1, 1, 1) },
      shockDiamond: { position: new THREE.Vector3() },
      reticleNear: {
        visible: false,
        position: new THREE.Vector3(),
        rotation: new THREE.Euler(),
        scale: new THREE.Vector3(1, 1, 1),
      },
      reticleFar: { visible: false, position: new THREE.Vector3() },
    },
    camera,
    orbitControls,
    sceneryList: [],
    speedLines: null,
    arenas: {
      allEnemySlots: [],
      enemyPoolList: [],
      projectilePool: { activeCount: 0, slots: [], activeIndices: [] },
      ringPoolList: [],
      debrisPool: { activeCount: 0, slots: [], activeIndices: [] },
    },
  });
  const plainLook = camera.clone();
  plainLook.lookAt(orbitControls.target);
  assert.ok(Math.abs(plainLook.quaternion.angleTo(camera.quaternion) - expectedAngle) < 1e-4);

  // Exit restores saved focal and resets roll to 0
  assert.equal(photo.exitPhotoMode({ restoreCamera: true, flushResume: false }), true);
  assert.equal(state.photoRollDeg, 0);
  assert.equal(state.photoFocalMm, 40);
  assert.equal(camera.userData._appliedFocal, state.savedFocal);
});

test('Replay step-frame ±1 tick preserves camera angle, transitions REPLAY_ENDED, and crosses states cleanly', async () => {
  const { state, fsm, sessionFsm, camera, orbitControls, photo } = makePhotoRig({
    initialSession: SESSION_STATE.REPLAY_PAUSED,
    initialGame: GAME_STATE.CORRIDOR_PLAY,
  });
  const ticks = 5;
  let curTick = 3;
  let ended = false;
  let renderCalls = 0;
  let silentCalls = [];
  const stepStates = [
    GAME_STATE.STAGE_INTRO,
    GAME_STATE.CORRIDOR_PLAY,
    GAME_STATE.CORRIDOR_PLAY,
    GAME_STATE.CORRIDOR_PLAY,
    GAME_STATE.BOSS_APPROACH,
    GAME_STATE.VICTORY,
  ];
  const sim = {
    fsm,
    savePrevState() {},
    restoreSectorCheckpoint: undefined,
  };
  const seeker = createChunkedSeeker({
    state,
    sim,
    sessionFsm,
    onBeforeSeek: (seekOpts) => {
      if (!seekOpts?.preservePhotoCamera)
        photo.exitPhotoMode({ restoreCamera: false, flushResume: false, syncSession: false });
      else if (state.fsm.current === GAME_STATE.PAUSED_PHOTO) fsm.dispatch(GAME_EVENT.RESUME_PHOTO);
    },
    setSilentSeek: (v) => silentCalls.push(v),
  });
  const seekOps = createReplaySeekOps({
    state,
    sim,
    checkpoints: { findBestForTick: () => ({ kind: 'restart', tick: 0 }), has: () => false },
    seeker,
    notReadyReason: 'not_ready',
    isReady: () => true,
    isEnded: () => ended,
    getCurrentTick: () => curTick,
    getMaxTicks: () => ticks,
    getStartLevel: () => 1,
    stepOneTick: () => {
      curTick++;
      forceGameState(state, stepStates[curTick] || GAME_STATE.CORRIDOR_PLAY);
      ended = curTick >= ticks;
      return true;
    },
    onReactivate: () => {},
    resetToZero: () => {
      curTick = 0;
      ended = false;
      forceGameState(state, stepStates[0]);
    },
    restoreEntry: () => {},
  });
  const recorder = {
    getStatus: () => ({
      tick: curTick,
      totalTicks: ticks,
      startLevel: 1,
      seeking: seeker.isSeeking(),
      ended,
      mode: ended ? 'replay_done' : 'replaying',
    }),
    seekToTick: (t, o) => seekOps.seekToTick(t, { ...o, yieldFrame: async () => {} }),
    seekToSector: (l, o) => seekOps.seekToSector(l, { ...o, yieldFrame: async () => {} }),
  };
  const stepLog = [];
  const adapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: { getStatus: () => ({}) },
    replayRecorder: recorder,
    state,
    sessionFsm,
    photo,
    sim,
    audio: { setSilentSeek: (v) => silentCalls.push(v) },
    getLoopRef: () => ({
      stepDeterministicFrame: (n) => {
        for (let i = 0; i < n; i++) {
          curTick++;
          forceGameState(state, stepStates[curTick] || GAME_STATE.CORRIDOR_PLAY);
          ended = curTick >= ticks;
        }
      },
      renderCurrentFrame: () => renderCalls++,
    }),
    onStepSync: (s) => stepLog.push(s),
  });

  // Enter photo mode and set custom camera angle + optics
  assert.equal(photo.togglePhotoMode(), true);
  camera.position.set(12, 9, 18);
  orbitControls.target.set(0, 6, -2);
  photo.setFocalLength(65);
  photo.setRoll(18);
  const posBefore = camera.position.clone();

  // +1f -> tick 4 (BOSS_APPROACH boundary!)
  const r1 = await adapter.stepPhotoFrame(1);
  assert.equal(r1.ok, true);
  assert.equal(r1.tick, 4);
  assert.equal(fsm.getState(), GAME_STATE.PAUSED_PHOTO);
  assert.equal(state.fsm.returnState, GAME_STATE.BOSS_APPROACH);
  assert.equal(state.photoFocalMm, 65);
  assert.equal(state.photoRollDeg, 18);
  assert.ok(camera.position.distanceTo(posBefore) < 1e-6);

  // +1f -> tick 5 (REPLAY_ENDED!)
  const r2 = await adapter.stepPhotoFrame(1);
  assert.equal(r2.ok, true);
  assert.equal(r2.tick, 5);
  assert.equal(r2.ended, true);
  assert.equal(state.session.returnSession, SESSION_STATE.REPLAY_ENDED);
  assert.equal(fsm.getState(), GAME_STATE.PAUSED_PHOTO);

  // +1f at end returns at_end
  const rEnd = await adapter.stepPhotoFrame(1);
  assert.equal(rEnd.ok, false);
  assert.equal(rEnd.reason, 'at_end');

  // -1f from REPLAY_ENDED -> tick 4, keeps photo camera intact, sets returnSession to REPLAY_PAUSED
  const rBack = await adapter.stepPhotoFrame(-1);
  assert.equal(rBack.ok, true);
  assert.equal(rBack.tick, 4);
  assert.equal(fsm.getState(), GAME_STATE.PAUSED_PHOTO);
  assert.equal(state.session.current, SESSION_STATE.PHOTO_INSPECT);
  assert.equal(state.session.returnSession, SESSION_STATE.REPLAY_PAUSED);
  assert.equal(state.photoFocalMm, 65);
  assert.equal(state.photoRollDeg, 18);
  assert.ok(camera.position.distanceTo(posBefore) < 1e-6);
  assert.ok(renderCalls >= 3);
  assert.ok(silentCalls.includes(true) && silentCalls.includes(false));
  assert.ok(stepLog.some((s) => s.busy === true) && stepLog.some((s) => s.busy === false));

  // -1f at tick 0 returns at_start
  curTick = 0;
  const rStart = await adapter.stepPhotoFrame(-1);
  assert.equal(rStart.ok, false);
  assert.equal(rStart.reason, 'at_start');
});

test('Clean PNG capture calls renderFrame before toBlob and supports toDataURL fallback', async () => {
  const doc = makeMockDoc(['photo-capture-btn']);
  const order = [];
  let revoked = '';
  const urlApi = {
    createObjectURL: () => 'blob:mock',
    revokeObjectURL: (u) => (revoked = u),
  };
  const canvasBlob = {
    toBlob: (cb) => {
      order.push('toBlob');
      cb({ size: 42 });
    },
  };
  const res1 = await captureCleanPhotoPng({
    renderFrame: () => order.push('render'),
    canvas: canvasBlob,
    level: 2,
    tick: 1234,
    doc,
    urlApi,
  });
  assert.deepEqual(order, ['render', 'toBlob']);
  assert.equal(res1.ok, true);
  assert.equal(res1.method, 'blob');
  assert.equal(res1.filename, 'iron-bastion-photo-s2-1234.png');
  assert.equal(doc.body.lastChild.download, 'iron-bastion-photo-s2-1234.png');
  assert.equal(revoked, '');

  const canvasDataUrl = {
    toDataURL: () => 'data:image/png;base64,AAA=',
  };
  const res2 = await captureCleanPhotoPng({
    renderFrame: () => {},
    canvas: canvasDataUrl,
    level: 3,
    tick: 77,
    doc,
    urlApi: null,
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.method, 'dataUrl');
  assert.equal(res2.filename, 'iron-bastion-photo-s3-77.png');

  // Error / fallback branches: missing canvas, renderFrame throws, toBlob(null) -> toDataURL throws
  assert.equal((await captureCleanPhotoPng({ doc })).method, 'error');
  assert.equal(
    (
      await captureCleanPhotoPng({
        canvas: canvasDataUrl,
        doc,
        renderFrame: () => {
          throw new Error('gl');
        },
      })
    ).method,
    'error'
  );
  const badCanvas = {
    toBlob: (cb) => cb(null),
    toDataURL: () => {
      throw new Error('tainted');
    },
  };
  assert.equal((await captureCleanPhotoPng({ canvas: badCanvas, doc, urlApi })).method, 'error');
  assert.equal((await captureCleanPhotoPng({ canvas: { toDataURL: () => '' }, doc })).method, 'error');
});

test('photoOverlay binds unified bar actions, hides chrome + body flag, toggles replay step group & flashes PNG status', async () => {
  const doc = makeMockDoc([
    'photo-banner',
    'photo-subject',
    'photo-keys-hint',
    'telemetry-badge',
    'tel-sim',
    'hud',
    'photo-focal-slider',
    'photo-focal-val',
    'photo-roll-slider',
    'photo-roll-val',
    'photo-step-group',
    'photo-step-prev',
    'photo-step-next',
    'photo-tick-val',
    'photo-capture-btn',
    'photo-restore-ui',
  ]);
  const overlay = createPhotoOverlay({ doc });
  const calls = [];
  overlay.bindActions({
    onFocalInput: (v) => calls.push(['focal', v]),
    onRollInput: (v) => calls.push(['roll', v]),
    onStepPrev: () => calls.push(['prev']),
    onStepNext: () => calls.push(['next']),
    onCapture: () => calls.push(['capture']),
    onRestoreUi: () => calls.push(['restore']),
  });

  overlay.setActive(true);
  overlay.setChromeHidden(true);
  assert.equal(doc.body.classList.contains('photo-mode'), true);
  assert.equal(doc.body.classList.contains('photo-chrome-hidden'), true);
  assert.equal(doc.getElementById('hud').classList.contains('chrome-hidden'), true);

  overlay.setOptics({ focalMm: 75, rollDeg: -15 });
  assert.equal(doc.getElementById('photo-focal-val').textContent, '75mm');
  assert.equal(doc.getElementById('photo-roll-val').textContent, '-15°');

  overlay.setReplayStepState({ isReplay: false, tick: 10, totalTicks: 100 });
  assert.equal(doc.getElementById('photo-step-group').classList.contains('is-hidden'), true);
  overlay.setReplayStepState({ isReplay: true, tick: 0, totalTicks: 100 });
  assert.equal(doc.getElementById('photo-step-group').classList.contains('is-hidden'), false);
  assert.equal(doc.getElementById('photo-step-prev').disabled, true);
  assert.equal(doc.getElementById('photo-step-next').disabled, false);

  doc.getElementById('photo-focal-slider').value = '88';
  doc.getElementById('photo-focal-slider').dispatch('input');
  doc.getElementById('photo-roll-slider').value = '22';
  doc.getElementById('photo-roll-slider').dispatch('input');
  // At tick=0, photo-step-prev is disabled and must absorb clicks
  doc.getElementById('photo-step-prev').click();
  overlay.setReplayStepState({ isReplay: true, tick: 5, totalTicks: 100 });
  doc.getElementById('photo-step-prev').click();
  doc.getElementById('photo-step-next').click();
  doc.getElementById('photo-capture-btn').click();
  doc.getElementById('photo-restore-ui').click();
  assert.deepEqual(calls, [['focal', 88], ['roll', 22], ['prev'], ['next'], ['capture'], ['restore']]);

  overlay.syncHint({ isGamepad: false, isReplay: true });
  assert.match(doc.getElementById('photo-keys-hint').textContent, /\[,\/\.\] ±1f/);
  assert.match(doc.getElementById('photo-keys-hint').textContent, /\[C\] PNG/);

  overlay.setActive(false);
  assert.equal(doc.body.classList.contains('photo-chrome-hidden'), false);

  const capOk = await overlay.capturePng({
    canvas: { toDataURL: () => 'data:image/png;base64,AA==' },
    level: 1,
    tick: 9,
  });
  assert.equal(capOk.ok, true);
  assert.equal(doc.getElementById('photo-capture-btn').textContent, 'SAVED');
  const capErr = await overlay.capturePng({ canvas: null });
  assert.equal(capErr.ok, false);
  assert.equal(doc.getElementById('photo-capture-btn').textContent, 'ERR');
});

test('Deferred Lot 1 fixes: readTimeline JSON simCompat parity + pauseMenu blocks open during REPLAY_SEEKING', () => {
  const { state } = createGameState();
  const jsonAdapter = createReplayBarAdapter({
    initialKind: 'json',
    replay: { getStatus: () => ({ tick: 10, totalTicks: 100, startLevel: 1, simCompat: { ok: true } }) },
    replayRecorder: { getStatus: () => ({}) },
    state,
  });
  assert.deepEqual(jsonAdapter.getTimelineState().simCompat, { ok: true });

  const pmIds = [
    'pause-screen',
    'settings-drawer',
    'pause-title',
    'pause-mission-chip',
    'pause-esc-hint',
    'btn-pause-resume',
    'btn-pause-restart',
    'btn-pause-abort',
    'btn-pause-abort-cancel',
    'btn-pause-fullscreen',
    'sys-debug-hint',
    'pause-tab-graphics',
    'pause-tab-controls',
    'pause-tab-audio',
    'pause-tab-ship',
    'pause-tab-system',
  ];
  const pmDoc = makeMockDoc(pmIds);
  forceSessionState(state, SESSION_STATE.REPLAY_SEEKING);
  const pm = createPauseMenuController({ state, doc: pmDoc, win: { location: { search: '' }, navigator: {} } });
  assert.equal(pm.toggleSettings(true), false);
  assert.equal(pm.toggleSettings(), false);
  assert.equal(pm.openSettingsTab('controls'), false);
  assert.equal(pm.isOpen(), false);
});

test('Keyboard & Gamepad universal photo controls: KeyP in dying/end, optics/step/capture keys, LB/RB replay step, SELECT/TOUCHPAD in dying/end', () => {
  const { state, kin } = createGameState();
  const keys = new Set();
  const bus = createCommandBus();
  const events = [];
  for (const [name, id] of [
    ['toggle', CMD.PHOTO_TOGGLE],
    ['focal', CMD.PHOTO_ADJUST_FOCAL],
    ['roll', CMD.PHOTO_ADJUST_ROLL],
    ['step', CMD.PHOTO_STEP_FRAME],
    ['capture', CMD.PHOTO_CAPTURE],
  ]) {
    bus.handle(id, (p) => events.push([name, p]));
  }
  const winListeners = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    location: { search: '' },
    document: { visibilityState: 'visible', addEventListener() {} },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
  };
  const keydown = (code, repeat = false) => {
    for (const fn of winListeners.get('keydown') || []) fn({ code, key: code, repeat, preventDefault() {} });
  };
  const keyup = (code) => {
    for (const fn of winListeners.get('keyup') || []) fn({ code, key: code });
  };

  bindInputHandlers({
    state,
    kin,
    keys,
    renderer: { domElement: makeEl('canvas', 'canvas') },
    sound: { init() {}, playUiClick() {} },
    sim: {},
    photo: { togglePhotoMode() {} },
    commandBus: bus,
    win,
  });

  // KeyP works in DYING_DIVE, GAME_OVER, VICTORY
  for (const s of [GAME_STATE.DYING_DIVE, GAME_STATE.GAME_OVER, GAME_STATE.VICTORY]) {
    forceGameState(state, s);
    keydown('KeyP');
    keyup('KeyP');
  }
  assert.equal(events.filter((e) => e[0] === 'toggle').length, 3);

  // KeyP blocked in REPLAY_SEEKING
  forceSessionState(state, SESSION_STATE.REPLAY_SEEKING);
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  keydown('KeyP');
  keyup('KeyP');
  assert.equal(events.filter((e) => e[0] === 'toggle').length, 3);

  // Inside Replay Photo: optics, step-frame, capture
  forceSessionState(state, SESSION_STATE.PHOTO_INSPECT, { returnSession: SESSION_STATE.REPLAY_ENDED });
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);
  events.length = 0;
  for (const c of ['BracketLeft', 'BracketRight', 'KeyU', 'KeyO', 'Comma', 'Period', 'KeyC']) {
    keydown(c);
    keyup(c);
  }
  assert.deepEqual(events, [
    ['focal', -2],
    ['focal', 2],
    ['roll', -5],
    ['roll', 5],
    ['step', -1],
    ['step', 1],
    ['capture', undefined],
  ]);

  // Gamepad: LB/RB step-frame in replay photo, A captures, SELECT opens photo in DYING_DIVE & GAME_OVER
  let padBtns = Array.from({ length: 18 }, () => ({ pressed: false, value: 0 }));
  const pad = { id: 'Xbox Wireless Controller', connected: true, index: 0, axes: [0, 0, 0, 0], buttons: padBtns };
  const gp = createGamepadController({
    state,
    kin,
    sound: { init() {} },
    sim: {},
    photo: { togglePhotoMode() {} },
    commandBus: bus,
    getPads: () => [pad],
    win,
  });
  for (const fn of winListeners.get('gamepadconnected') || []) fn({ gamepad: pad });

  const pressBtn = (idx) => {
    padBtns[idx].pressed = true;
    padBtns[idx].value = 1;
    gp.poll(1 / 60);
    padBtns[idx].pressed = false;
    padBtns[idx].value = 0;
    gp.poll(1 / 60);
  };
  events.length = 0;
  pressBtn(PAD.LB);
  pressBtn(PAD.RB);
  pressBtn(PAD.A);
  assert.deepEqual(events, [
    ['step', -1],
    ['step', 1],
    ['capture', undefined],
  ]);

  events.length = 0;
  forceSessionState(state, SESSION_STATE.LIVE_PLAY);
  forceGameState(state, GAME_STATE.DYING_DIVE);
  pressBtn(PAD.SELECT);
  forceGameState(state, GAME_STATE.GAME_OVER);
  state.endScreenGuardTimer = 0;
  pressBtn(PAD.TOUCHPAD);
  assert.deepEqual(events, [
    ['toggle', undefined],
    ['toggle', undefined],
  ]);
});

test('createChunkedSeeker forwards preservePhotoCamera in BEGIN_SEEK so sessionFsm.onExit keeps photo overlay active', async () => {
  const { state } = createGameState();
  const exitPayloads = [];
  const sessionFsm = createSessionFsm({
    state,
    initial: SESSION_STATE.REPLAY_PAUSED,
    onExit: (from, to, ev, payload) => {
      if (from === SESSION_STATE.PHOTO_INSPECT && to === SESSION_STATE.REPLAY_SEEKING)
        exitPayloads.push({ ev, preservePhotoCamera: Boolean(payload?.preservePhotoCamera) });
    },
  });
  let tick = 10;
  const seeker = createChunkedSeeker({
    state,
    sim: { savePrevState() {} },
    sessionFsm,
  });
  assert.equal(sessionFsm.dispatch(SESSION_EVENT.ENTER_PHOTO), true);
  await seeker.run({
    targetTick: 9,
    keepPaused: true,
    preservePhotoCamera: true,
    getCurrentTick: () => tick,
    stepOneTick: () => (++tick, true),
    prepareStart: () => ((tick = 0), { usedCheckpointLevel: null }),
    yieldFrame: async () => {},
  });
  assert.equal(sessionFsm.dispatch(SESSION_EVENT.ENTER_PHOTO), true);
  await seeker.run({
    targetTick: 5,
    keepPaused: true,
    getCurrentTick: () => tick,
    stepOneTick: () => (++tick, true),
    prepareStart: () => ((tick = 0), { usedCheckpointLevel: null }),
    yieldFrame: async () => {},
  });
  assert.deepEqual(exitPayloads, [
    { ev: SESSION_EVENT.BEGIN_SEEK, preservePhotoCamera: true },
    { ev: SESSION_EVENT.BEGIN_SEEK, preservePhotoCamera: false },
  ]);
});

test('Pass 1 review regressions: stepPhotoBackward cancel/exit isolation, Ctrl+C guard, toBlob throw fallback & setActive timer cleanup', async () => {
  // 1. stepPhotoBackward aborted by EXIT_REPLAY mid-seek must NEVER hijack TITLE_IDLE back into PHOTO_INSPECT
  const { state, kin } = createGameState();
  const fsm = createGameFsm({ state });
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.REPLAY_PAUSED });
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 500);
  const orbitControls = { target: new THREE.Vector3(), enabled: false, update() {} };
  const photo = createPhotoController({
    state,
    kin,
    fsm,
    sessionFsm,
    arwing: { shipRoot: { position: new THREE.Vector3() } },
    enemies: [],
    sceneryList: [],
    camera,
    orbitControls,
  });
  let renderCalls = 0;
  let resolveSeek;
  const syncLog = [];
  const adapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: { getStatus: () => ({}) },
    replayRecorder: {
      getStatus: () => ({ tick: 10, totalTicks: 20, startLevel: 1, ended: false }),
      seekToTick: () =>
        new Promise((r) => {
          resolveSeek = r;
        }),
    },
    state,
    sessionFsm,
    photo,
    sim: { fsm },
    getLoopRef: () => ({ renderCurrentFrame: () => renderCalls++ }),
    onStepSync: (s) => syncLog.push(s),
  });
  assert.equal(photo.togglePhotoMode(), true);
  const stepProm = adapter.stepPhotoFrame(-1);
  // Simulate user pressing Escape -> EXIT_REPLAY -> TITLE_IDLE while async seek yields
  sessionFsm.dispatch(SESSION_EVENT.EXIT_REPLAY);
  forceGameState(state, GAME_STATE.TITLE);
  resolveSeek({ ok: false, canceled: true, tick: 10 });
  const res = await stepProm;
  assert.equal(res.ok, false);
  assert.equal(res.canceled, true);
  assert.equal(state.session.current, SESSION_STATE.TITLE_IDLE);
  assert.equal(state.fsm.current, GAME_STATE.TITLE);
  assert.equal(renderCalls, 0);
  // Post-exit finally must NOT re-emit onStepSync({ isReplay: true, busy: false })
  assert.equal(syncLog.length, 1);
  assert.equal(syncLog[0].busy, true);

  // 1b. stepPhotoBackward on seek rejection & non-exit { ok: false, reason: 'not_ready' } keeps Photo Mode consistent (no split-brain)
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  forceSessionState(state, SESSION_STATE.REPLAY_PAUSED);
  assert.equal(photo.togglePhotoMode(), true);
  let seekBehavior = () => Promise.reject(new Error('seek boom'));
  const errAdapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: { getStatus: () => ({}) },
    replayRecorder: {
      getStatus: () => ({ tick: 10, totalTicks: 20, startLevel: 1, ended: false }),
      seekToTick: () => seekBehavior(),
    },
    state,
    sessionFsm,
    photo,
    sim: { fsm },
    getLoopRef: () => ({ renderCurrentFrame: () => renderCalls++ }),
  });
  const rErr = await errAdapter.stepPhotoFrame(-1);
  assert.equal(rErr.ok, false);
  assert.equal(rErr.error, true);
  assert.equal(state.fsm.current, GAME_STATE.PAUSED_PHOTO);
  assert.equal(state.session.current, SESSION_STATE.PHOTO_INSPECT);

  seekBehavior = () => Promise.resolve({ ok: false, reason: 'not_ready' });
  const rNotReady = await errAdapter.stepPhotoFrame(-1);
  assert.equal(rNotReady.ok, false);
  assert.equal(state.fsm.current, GAME_STATE.PAUSED_PHOTO);
  assert.equal(state.session.current, SESSION_STATE.PHOTO_INSPECT);

  // 2. Ctrl+C / Cmd+R / Alt+U must NOT fire photo capture/reset/roll shortcuts
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);
  forceSessionState(state, SESSION_STATE.PHOTO_INSPECT, { returnSession: SESSION_STATE.REPLAY_PAUSED });
  const bus = createCommandBus();
  const fired = [];
  for (const [k, cmd] of [
    ['capture', CMD.PHOTO_CAPTURE],
    ['reset', CMD.PHOTO_RESET_VIEW],
    ['roll', CMD.PHOTO_ADJUST_ROLL],
  ])
    bus.handle(cmd, () => fired.push(k));
  const winListeners = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    document: { addEventListener() {} },
  };
  bindInputHandlers({
    state,
    kin,
    keys: new Set(),
    renderer: { domElement: { addEventListener() {} } },
    sound: { init() {}, playUiClick() {} },
    sim: {},
    photo,
    commandBus: bus,
    win,
  });
  for (const fn of winListeners.get('keydown') || []) {
    fn({ code: 'KeyC', ctrlKey: true, repeat: false, preventDefault() {} });
    fn({ code: 'KeyR', metaKey: true, repeat: false, preventDefault() {} });
    fn({ code: 'KeyU', altKey: true, repeat: false, preventDefault() {} });
  }
  assert.deepEqual(fired, []);

  // 3. toBlob / createObjectURL throwing falls back cleanly to dataUrl
  const doc = makeMockDoc(['photo-capture-btn', 'photo-banner', 'telemetry-badge', 'tel-sim', 'hud']);
  const rThrow1 = await captureCleanPhotoPng({
    renderFrame: () => {},
    canvas: {
      toBlob: () => {
        throw new Error('toBlob boom');
      },
      toDataURL: () => 'data:image/png;base64,AA==',
    },
    doc,
    urlApi: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  });
  assert.equal(rThrow1.ok, true);
  assert.equal(rThrow1.method, 'dataUrl');

  const rThrow2 = await captureCleanPhotoPng({
    renderFrame: () => {},
    canvas: {
      toBlob: (cb) => cb({ size: 10 }),
      toDataURL: () => 'data:image/png;base64,BB==',
    },
    doc,
    urlApi: {
      createObjectURL: () => {
        throw new Error('createObjectURL boom');
      },
      revokeObjectURL() {},
    },
  });
  assert.equal(rThrow2.ok, true);
  assert.equal(rThrow2.method, 'dataUrl');

  // 4. photoOverlay.setActive(false) cancels pending flashTimer and restores button label to PNG
  const overlay = createPhotoOverlay({ doc, nav: { language: 'en-US' } });
  overlay.setActive(true);
  overlay.flashCaptureStatus('SAVED', 5000);
  assert.equal(doc.getElementById('photo-capture-btn').textContent, 'SAVED');
  overlay.setActive(false);
  assert.equal(doc.getElementById('photo-capture-btn').textContent, 'PNG');

  // 5. GLM-5.3-Flash external review fixes (m1 slider keydown isolation, m2 seeker error resync, m3 optics repeat guard, n3 enum literal guard, n5 busy reason)
  assert.equal(GAME_EVENT.PAUSE_PHOTO, 'PAUSE_PHOTO');
  assert.equal(GAME_EVENT.RESUME_PHOTO, 'RESUME_PHOTO');

  const sliderDoc = makeMockDoc([
    'photo-focal-slider',
    'photo-roll-slider',
    'photo-step-prev',
    'photo-step-next',
    'photo-capture-btn',
    'photo-restore-ui',
  ]);
  const sOverlay = createPhotoOverlay({ doc: sliderDoc, nav: { language: 'en-US' } });
  sOverlay.bindActions({});
  let stoppedArrow = false;
  let stoppedEsc = false;
  sliderDoc.getElementById('photo-focal-slider').dispatch('keydown', {
    code: 'ArrowRight',
    stopPropagation: () => (stoppedArrow = true),
  });
  sliderDoc.getElementById('photo-focal-slider').dispatch('keydown', {
    code: 'Escape',
    stopPropagation: () => (stoppedEsc = true),
  });
  assert.equal(stoppedArrow, true);
  assert.equal(stoppedEsc, false);

  // m3: optics keys ignore OS key repeat
  fired.length = 0;
  for (const fn of winListeners.get('keydown') || []) {
    fn({ code: 'BracketRight', repeat: true, preventDefault() {} });
    fn({ code: 'KeyO', repeat: true, preventDefault() {} });
  }
  assert.deepEqual(fired, []);

  // m2: createChunkedSeeker catch resyncs audio
  let resynced = 0;
  const throwSeeker = createChunkedSeeker({
    state,
    sim: { savePrevState() {} },
    onAudioResync: () => resynced++,
  });
  await assert.rejects(
    throwSeeker.run({
      targetTick: 5,
      getCurrentTick: () => 0,
      stepOneTick: () => true,
      prepareStart: () => {
        throw new Error('checkpoint boom');
      },
      yieldFrame: async () => {},
    }),
    /checkpoint boom/
  );
  assert.equal(resynced, 1);

  // n5: stepPhotoFrame returns reason='busy' when already stepping
  let releasePending;
  const busyAdapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: { getStatus: () => ({}) },
    replayRecorder: {
      getStatus: () => ({ tick: 10, totalTicks: 20, startLevel: 1, ended: false }),
      seekToTick: () =>
        new Promise((r) => {
          releasePending = r;
        }),
    },
    state,
    sessionFsm,
    photo,
    sim: { fsm },
    getLoopRef: () => ({ renderCurrentFrame() {} }),
  });
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);
  forceSessionState(state, SESSION_STATE.PHOTO_INSPECT, { returnSession: SESSION_STATE.REPLAY_PAUSED });
  const pFirst = busyAdapter.stepPhotoFrame(-1);
  const rBusy = await busyAdapter.stepPhotoFrame(1);
  assert.equal(rBusy.ok, false);
  assert.equal(rBusy.reason, 'busy');
  releasePending({ ok: true, tick: 9 });
  await pFirst;
});
