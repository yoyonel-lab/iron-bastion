import test from 'node:test';
import assert from 'node:assert/strict';
import { flushMicrotasks } from './helpers/asyncWait.mjs';
import {
  buildGamepadSvg,
  buildKeyboardMouseSvg,
  buildManeuverSpecs,
  buildTouchSvg,
  populateTouchSvg,
  renderGamepadCompatGrid,
  syncGamepadSvg,
  syncKeyboardMouseSvg,
} from '../src/ui/controlsDiagrams.js';
import {
  SHOWCASE_TABS,
  createControlsShowcaseModal,
  resolveDefaultShowcaseTab,
} from '../src/ui/controlsShowcaseModal.js';
import {
  createControlsTestSim,
  createControlsTestStage,
  stepControlsTestSim,
  triggerControlsTestDemo,
} from '../src/graphics/controlsTestStage.js';
import { createLazyControlsTestStage } from '../src/app/lazyBootAdapters.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createUiShell } from '../src/ui/uiShell.js';
import { START_NAV_ROWS } from '../src/ui/menuNav.js';
import { createCommandBus, CMD } from '../src/core/commandBus.js';
import { createAppController } from '../src/app/appController.js';
import { DEFAULT_KEY_BINDINGS } from '../src/core/settings.js';
import { createGamepadController, PAD } from '../src/input/gamepad.js';

function makeEl(tag, doc, { id = '', classes = [], attrs = {}, dataset = {} } = {}) {
  const classSet = new Set(classes);
  const attrMap = new Map(Object.entries(attrs));
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    disabled: false,
    tabIndex: 0,
    scrollTop: 0,
    style: {},
    textContent: '',
    children: [],
    parentNode: null,
    dataset: { ...dataset },
    isConnected: true,
    get className() {
      return [...classSet].join(' ');
    },
    set className(v) {
      classSet.clear();
      for (const c of String(v || '')
        .split(/\s+/)
        .filter(Boolean))
        classSet.add(c);
    },
    classList: {
      add: (...c) => c.forEach((x) => classSet.add(x)),
      remove: (...c) => c.forEach((x) => classSet.delete(x)),
      toggle: (c, force) =>
        force === undefined
          ? classSet.has(c)
            ? classSet.delete(c)
            : classSet.add(c)
          : force
            ? classSet.add(c)
            : classSet.delete(c),
      contains: (c) => classSet.has(c),
    },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
      if (k === 'id') {
        el.id = String(v);
        doc._byId.set(el.id, el);
      } else if (k === 'class') {
        classSet.clear();
        for (const c of String(v).split(/\s+/).filter(Boolean)) classSet.add(c);
      } else if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[camel] = String(v);
      }
    },
    getAttribute: (k) => (k === 'id' ? el.id || null : attrMap.has(k) ? attrMap.get(k) : null),
    appendChild(child) {
      if (child && typeof child === 'object') {
        child.parentNode = el;
        el.children.push(child);
      }
      return child;
    },
    append(...items) {
      for (const it of items) el.appendChild(it);
    },
    removeChild(child) {
      const i = el.children.indexOf(child);
      if (i !== -1) el.children.splice(i, 1);
      if (child) child.parentNode = null;
      return child;
    },
    replaceChildren(...items) {
      el.children = [];
      for (const it of items) el.appendChild(it);
    },
    get firstChild() {
      return el.children[0] || null;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 680, height: 164 }),
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatch(ev, eventObj = {}) {
      for (const fn of listeners.get(ev) || []) fn({ target: el, preventDefault() {}, ...eventObj });
    },
    click() {
      el.dispatch('click');
    },
    focus() {
      doc.activeElement = el;
      el.dispatch('focus');
    },
    blur() {
      if (doc.activeElement === el) doc.activeElement = doc.body;
      el.dispatch('blur');
    },
    scrollIntoView() {},
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    matches(sel) {
      if (sel.startsWith('.')) {
        const bracket = sel.indexOf('[');
        if (bracket !== -1) {
          const cls = sel.slice(1, bracket);
          const attrExpr = sel.slice(bracket + 1, -1);
          return classSet.has(cls) && el.matches(`[${attrExpr}]`);
        }
        return classSet.has(sel.slice(1));
      }
      if (sel.startsWith('[') && sel.endsWith(']')) {
        const inner = sel.slice(1, -1);
        const eq = inner.indexOf('=');
        if (eq === -1) return attrMap.has(inner);
        const k = inner.slice(0, eq);
        const v = inner.slice(eq + 1).replace(/^"|"$/g, '');
        return el.getAttribute(k) === v;
      }
      return false;
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.matches?.(sel)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
  };
  if (id) doc._byId.set(id, el);
  return el;
}

function makeShowcaseDoc() {
  const doc = {
    _byId: new Map(),
    activeElement: null,
    createElement: (tag) => makeEl(tag, doc),
    createElementNS: (_ns, tag) => makeEl(tag, doc),
    getElementById: (id) => doc._byId.get(id) || null,
    querySelector: (sel) => {
      if (sel === '#controls-showcase-modal .cs-body')
        return doc._byId.get('controls-showcase-modal')?.querySelector('.cs-body') || null;
      return doc.body.querySelector(sel);
    },
    addEventListener() {},
  };
  doc.body = makeEl('body', doc);
  const overlay = makeEl('div', doc, { id: 'controls-showcase-modal', classes: ['overlay', 'cs-overlay'] });
  const backdrop = makeEl('div', doc, { classes: ['cs-backdrop'] });
  const modeChip = makeEl('span', doc, { id: 'cs-mode-chip', classes: ['chip'] });
  const btnClose = makeEl('button', doc, { id: 'btn-showcase-close' });
  const btnRemap = makeEl('button', doc, { id: 'btn-showcase-remap' });
  const btnCam = makeEl('button', doc, { id: 'btn-showcase-cam' });
  const testCanvas = makeEl('canvas', doc, { id: 'cs-test-canvas' });
  const testHud = makeEl('span', doc, { id: 'cs-test-hud' });
  const callout = makeEl('div', doc, { id: 'cs-focus-callout' });
  const body = makeEl('div', doc, { classes: ['cs-body'] });
  const tabsWrap = makeEl('div', doc, { classes: ['cs-tabs'] });
  for (const tab of SHOWCASE_TABS) {
    const b = makeEl('button', doc, {
      id: `cs-tab-${tab}`,
      classes: tab === 'keyboard' ? ['cs-tab', 'on'] : ['cs-tab'],
      attrs: { 'data-cs-tab': tab },
      dataset: { csTab: tab },
    });
    tabsWrap.appendChild(b);
    const panel = makeEl('div', doc, {
      id: `cs-panel-${tab}`,
      classes: tab === 'keyboard' ? ['cs-panel'] : ['cs-panel', 'is-hidden'],
    });
    panel.append(
      makeEl('div', doc, { id: `cs-stage-${tab}`, classes: ['cs-stage'] }),
      makeEl('div', doc, { id: `cs-grid-${tab}`, classes: ['cs-grid'] })
    );
    if (tab === 'gamepad') {
      panel.append(
        makeEl('div', doc, { id: 'cs-gamepad-adapter-hint', classes: ['is-hidden'] }),
        makeEl('div', doc, { id: 'cs-pad-compat' })
      );
    }
    if (tab === 'touch') {
      const touchBar = makeEl('div', doc, { id: 'cs-touch-test-bar', classes: ['cs-touch-test-bar'] });
      for (const act of ['roll-l', 'roll-r', 'fire', 'boost', 'brake', 'nova']) {
        touchBar.appendChild(
          makeEl('button', doc, { classes: ['cs-touch-pad-btn'], attrs: { 'data-touch-test': act } })
        );
      }
      panel.append(touchBar);
    }
    body.appendChild(panel);
  }
  overlay.append(backdrop, modeChip, btnClose, tabsWrap, testCanvas, testHud, btnCam, callout, body, btnRemap);
  const openerBriefing = makeEl('button', doc, { id: 'bf-controls-showcase' });
  const openerSettings = makeEl('button', doc, { id: 'btn-open-controls-showcase' });
  doc.body.append(openerBriefing, openerSettings, overlay);
  return {
    doc,
    overlay,
    body,
    backdrop,
    modeChip,
    btnClose,
    btnRemap,
    btnCam,
    testCanvas,
    testHud,
    callout,
    openerBriefing,
    openerSettings,
  };
}

function makeFakeStage() {
  const sim = createControlsTestSim();
  let active = false;
  let camMode = 'chase';
  let provider = null;
  let onFrame = null;
  const demos = [];
  return {
    sim,
    demos,
    isActive: () => active,
    setActive: (v) => (active = Boolean(v)),
    setInputProvider: (fn) => (provider = fn),
    setOnFrame: (fn) => (onFrame = fn),
    toggleCamera: () => (camMode = camMode === 'chase' ? 'hero' : 'chase'),
    triggerDemo: (a) => (demos.push(a), triggerControlsTestDemo(sim, a)),
    getSimSnapshot: () => ({ ...sim }),
    stepOnce: (dt = 0.016) => {
      const inp = provider ? provider(dt) : null;
      const res = stepControlsTestSim(sim, inp, dt);
      onFrame?.(sim);
      return res;
    },
  };
}

test('Issue #84: controlsTestStage pure Star Wing 3D flight simulation covers steer, bank, 360 roll, boost, brake, lasers, homing, nova & demos', async () => {
  const sim = createControlsTestSim();
  // Steer + boost + fire
  const r1 = stepControlsTestSim(sim, { steerX: 1, steerY: -0.5, boost: 1, fire: true }, 0.05);
  assert.equal(r1.spawnedLaser, true);
  assert.equal(sim.lasersFired, 1);
  assert.ok(sim.x > 0 && sim.y < 0 && sim.z < 0 && sim.boostMix > 0);
  assert.ok(sim.gridOffset > 0);

  // Reduce motion freezes scrolling grid
  const prevGrid = sim.gridOffset;
  stepControlsTestSim(sim, { brake: 1, bank: 1 }, 0.05, { reduceMotion: true });
  assert.equal(sim.gridOffset, prevGrid);
  assert.ok(sim.brakeMix > 0 && sim.bankAngle < 0);

  // Barrel roll 360° + Nova Bomb + Comms
  stepControlsTestSim(sim, { rollDir: 1, nova: true, comms: true }, 0.05);
  assert.ok(sim.rollTimer > 0 && sim.rollAngle !== 0);
  assert.equal(sim.novasFired, 1);
  assert.ok(sim.novaTimer > 0 && sim.commsPulse > 0);

  // Homing lock charge -> release
  for (let i = 0; i < 6; i++) stepControlsTestSim(sim, { lock: true }, 0.05);
  assert.ok(sim.lockCharge > 0.5);
  const rel = stepControlsTestSim(sim, { lock: false }, 0.05);
  assert.equal(rel.releasedHoming, true);
  assert.equal(sim.homingFired, 1);

  // All demo triggers advance cleanly
  for (const act of ['steer', 'fire', 'lock', 'roll', 'boost', 'brake', 'nova', 'comms']) {
    assert.equal(triggerControlsTestDemo(sim, act), true);
    stepControlsTestSim(sim, null, 0.05);
  }
  assert.equal(triggerControlsTestDemo(sim, null), false);

  // Headless createControlsTestStage without canvas degrades safely, and with mock renderer runs full 3D scene/VFX
  const headless = createControlsTestStage({ canvas: null });
  headless.setActive(true);
  assert.equal(headless.isActive(), false);
  assert.equal(headless.toggleCamera(), 'hero');
  assert.equal(headless.getCameraMode(), 'hero');
  assert.equal(headless.triggerDemo('roll'), true);
  assert.ok(headless.getSimSnapshot().rollTimer > 0);
  headless.syncLivery({});
  headless.resize();
  headless.dispose();

  let rendered = 0;
  let desktopDpr = 0;
  let rafCb = null;
  const mockWin = {
    devicePixelRatio: 2,
    requestAnimationFrame: (cb) => ((rafCb = cb), 42),
    cancelAnimationFrame: () => (rafCb = null),
  };
  const mockStage = createControlsTestStage({
    canvas: { getBoundingClientRect: () => ({ width: 680, height: 164 }) },
    getSettings: () => ({ shipLivery: 'CORNERIA', reduceMotion: false }),
    createArwingRig,
    createRenderer: () => ({
      setPixelRatio: (r) => (desktopDpr = r),
      setClearColor() {},
      setSize() {},
      render() {
        rendered++;
      },
      dispose() {},
    }),
    win: mockWin,
  });
  let frameCount = 0;
  mockStage.setInputProvider(() => ({ steerX: 0.6, steerY: 0.3, boost: 1, fire: true, nova: frameCount === 1 }));
  mockStage.setOnFrame(() => frameCount++);
  mockStage.setActive(true);
  assert.equal(desktopDpr, 1.5);
  assert.equal(mockStage.isActive(), true);
  assert.ok(rendered >= 1);
  rafCb?.(16);
  rafCb?.(66);
  rafCb?.(1000);
  mockStage.toggleCamera();
  mockStage.syncLivery({ shipLivery: 'STAR_WOLF' });
  mockStage.dispose();
  assert.equal(mockStage.isActive(), false);

  let mobileDpr = 0;
  const mobileStage = createControlsTestStage({
    canvas: { getBoundingClientRect: () => ({ width: 560, height: 164 }) },
    getSettings: () => ({ shipLivery: 'CORNERIA', reduceMotion: true }),
    createArwingRig,
    gpuProfile: { id: 'TBDR_MOBILE' },
    createRenderer: () => ({
      setPixelRatio: (r) => (mobileDpr = r),
      setClearColor() {},
      setSize() {},
      render() {},
      dispose() {},
    }),
    win: mockWin,
  });
  mobileStage.setActive(true);
  assert.equal(mobileDpr, 1.25);
  mobileStage.dispose();

  // Lazy adapter queues hooks until loaded
  const fake = makeFakeStage();
  const lazy = createLazyControlsTestStage(() => ({}), {
    loadModule: async () => ({ createControlsTestStage: () => fake }),
  });
  lazy.setInputProvider(() => ({ fire: true }));
  lazy.setOnFrame(() => {});
  lazy.syncLivery({ preset: 'CORNERIA' });
  lazy.setActive(true);
  await lazy.ensureLoaded();
  assert.equal(lazy.isActive(), true);
  assert.equal(lazy.toggleCamera(), 'hero');
  assert.equal(lazy.triggerDemo('nova'), true);
  assert.equal(lazy.getSimSnapshot().novasFired, 1);
});

test('Issue #84: controlsDiagrams renders live T5 keycaps, AZERTY, T8 gamepad CAD & Touch handedness with 8 uniform maneuvers', () => {
  const { doc } = makeShowcaseDoc();
  const customBindings = { ...DEFAULT_KEY_BINDINGS, fire: 'KeyH', boost: 'ShiftLeft', steerUp: 'KeyW' };
  const kbdSvg = buildKeyboardMouseSvg(doc, { keyBindings: customBindings, isAzerty: true, mouseAim: true });
  const fireKey = kbdSvg.querySelector('[data-kbd-bind="fire"]');
  const steerUpKey = kbdSvg.querySelector('[data-kbd-bind="steerUp"]');
  assert.equal(fireKey.textContent, 'H');
  assert.equal(steerUpKey.textContent, 'Z');
  assert.equal(kbdSvg.querySelector('[data-kbd-layout-tag]').textContent, 'AZERTY');
  assert.equal(kbdSvg.querySelector('[data-mouse-mode-tag]').textContent, 'AIM: ON');

  syncKeyboardMouseSvg(kbdSvg, { keyBindings: DEFAULT_KEY_BINDINGS, isAzerty: false, mouseAim: false });
  assert.equal(steerUpKey.textContent, 'W');
  assert.equal(fireKey.textContent, 'J');
  assert.equal(kbdSvg.querySelector('[data-mouse-mode-tag]').textContent, 'AIM: KEY');

  const padSvg = buildGamepadSvg(doc, { family: 'playstation', stickDeadzone: 0.24 });
  assert.equal(padSvg.querySelector('[data-pad-glyph="fire"]').textContent, '×');
  assert.match(padSvg.querySelector('[data-pad-dz]').textContent, /DZ 24%/);
  syncGamepadSvg(padSvg, { family: 'xbox', stickDeadzone: 0.12 });
  assert.equal(padSvg.querySelector('[data-pad-glyph="fire"]').textContent, 'A');
  assert.match(padSvg.querySelector('[data-pad-dz]').textContent, /DZ 12%/);
  assert.equal(renderGamepadCompatGrid(doc).children.length, 2);

  const touchSvg = buildTouchSvg(doc, { leftHanded: false, autoFire: true });
  assert.ok(touchSvg.children.some((n) => n.textContent?.includes('RIGHT-HANDED · AUTO-FIRE ON')));
  populateTouchSvg(touchSvg, doc, { leftHanded: true, autoFire: false });
  assert.ok(touchSvg.children.some((n) => n.textContent?.includes('LEFT-HANDED · MANUAL FIRE')));

  for (const tab of SHOWCASE_TABS) {
    assert.equal(buildManeuverSpecs(tab, { keyBindings: customBindings, isAzerty: true }).length, 8);
  }
});

test('Issue #84 Option A: immediate Star Wing 3D flight controls (T5 keyboard, mouse, touch CAD) + CAD highlight & tab sync', () => {
  const { doc, overlay, btnClose, btnCam, testCanvas, testHud, callout, modeChip, openerBriefing } =
    makeShowcaseDoc();
  assert.equal(resolveDefaultShowcaseTab({ isTouch: true, isGamepad: true }), 'touch');
  assert.equal(resolveDefaultShowcaseTab({ isTouch: false, isGamepad: true }), 'gamepad');
  assert.equal(resolveDefaultShowcaseTab({ isTouch: false, isGamepad: false }), 'keyboard');

  const stage = makeFakeStage();
  let settings = {
    keyBindings: { ...DEFAULT_KEY_BINDINGS, fire: 'KeyU' },
    mouseAim: true,
    gamepadStickDeadzone: 0.18,
    touchLeftHanded: false,
    autoFire: true,
  };
  let remapCalls = 0;
  const modal = createControlsShowcaseModal({
    doc,
    nav: { language: 'en-US' },
    testStage: stage,
    getSettings: () => settings,
    isTouchEnabled: () => false,
    isGamepadActive: () => false,
    getGamepadFamily: () => 'xbox',
    getGamepadGeneric: () => false,
    onOpenRemap: () => remapCalls++,
  });

  openerBriefing.focus();
  assert.equal(modal.open(), true);
  assert.equal(stage.isActive(), true);
  assert.equal(overlay.getAttribute('aria-hidden'), 'false');
  assert.equal(doc.getElementById('cs-stage-keyboard').querySelector('[data-kbd-bind="fire"]').textContent, 'U');

  // Press live remapped T5 fire key (KeyU) -> fires 3D Arwing lasers & highlights 'fire' on CAD!
  assert.equal(modal.handleKeydown({ code: 'KeyU', preventDefault() {} }), true);
  stage.stepOnce(0.05);
  assert.equal(stage.sim.lasersFired, 1);
  assert.match(testHud.textContent, /TWIN LASERS/);
  assert.equal(doc.getElementById('cs-key-check'), null);
  assert.equal(modal.handleKeyup({ code: 'KeyU' }), true);

  // Double-tap bankRight (KeyE) -> triggers 360° Barrel Roll on 3D Arwing!
  modal.handleKeydown({ code: 'KeyE', preventDefault() {} });
  modal.handleKeyup({ code: 'KeyE' });
  modal.handleKeydown({ code: 'KeyE', preventDefault() {} });
  stage.stepOnce(0.05);
  assert.ok(stage.sim.rollTimer > 0);
  assert.match(testHud.textContent, /BARREL ROLL/);
  modal.handleKeyup({ code: 'KeyE' });

  // Nova Bomb (KeyB), Boost (Space), Photo Cam Toggle (KeyP), Comms (KeyX)
  modal.handleKeydown({ code: 'KeyB', preventDefault() {} });
  stage.stepOnce(0.05);
  assert.equal(stage.sim.novasFired, 1);
  modal.handleKeyup({ code: 'KeyB' });

  modal.handleKeydown({ code: 'KeyP', preventDefault() {} });
  assert.equal(btnCam.textContent, 'CAM: HERO');
  modal.handleKeydown({ code: 'KeyX', preventDefault() {} });
  stage.stepOnce(0.05);
  assert.ok(stage.sim.commsPulse > 0);

  // Mouse canvas interaction: LMB fire, RMB lock, MMB nova, pointermove steer
  testCanvas.dispatch('contextmenu');
  testCanvas.dispatch('pointermove', { clientX: 600, clientY: 20 });
  testCanvas.dispatch('pointerdown', { button: 0, pointerType: 'mouse' });
  stage.stepOnce(0.15);
  assert.ok(stage.sim.lasersFired >= 2);
  testCanvas.dispatch('pointerup', { button: 0 });
  testCanvas.dispatch('pointerdown', { button: 2, pointerType: 'mouse' });
  stage.stepOnce(0.15);
  assert.ok(stage.sim.lockCharge > 0);
  testCanvas.dispatch('pointerup', { button: 2 });
  for (let i = 0; i < 12; i++) stage.stepOnce(0.05);
  let mmbPrevented = false;
  testCanvas.dispatch('auxclick', { button: 1, preventDefault: () => (mmbPrevented = true) });
  assert.equal(mmbPrevented, true);
  testCanvas.dispatch('pointerdown', { button: 1, pointerType: 'mouse' });
  stage.stepOnce(0.05);
  assert.ok(stage.sim.novasFired >= 2);
  testCanvas.dispatch('pointerleave');

  // Exercise syncKeyBindings, syncSettings, attachTestStage, SVG linkage & HUD telemetry rules
  modal.syncKeyBindings({ ...DEFAULT_KEY_BINDINGS, fire: 'KeyU' });
  modal.syncSettings({ ...settings, touchLeftHanded: true, autoFire: false });
  assert.equal(modal.getTestStageElements().canvas, testCanvas);
  modal.attachTestStage(stage);
  btnCam.click();
  const kbdSvg = doc.getElementById('cs-stage-keyboard').children[0];
  const boostEl = kbdSvg.querySelector('[data-action="boost"]');
  kbdSvg.dispatch('pointerover', { target: boostEl });
  kbdSvg.dispatch('click', { target: boostEl });
  kbdSvg.dispatch('pointerleave');
  for (const code of ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'Space', 'KeyC', 'ArrowUp']) {
    modal.handleKeydown({ code, preventDefault() {} });
    stage.stepOnce(0.05);
    modal.handleKeyup({ code });
  }
  modal.feedGamepadInput({ steerX: 0.7, steerY: -0.4, brake: 0.8, comms: true, camToggle: true });
  stage.stepOnce(0.05);
  modal.feedGamepadInput({ steerX: 0, steerY: 0, brake: 0 });
  stage.stepOnce(0.05);

  // Touch CAD SVG interactive virtual stick + pointer capture + portrait 44px touch pad bar
  modal.selectTab('touch');
  const touchSvg = doc.getElementById('cs-stage-touch').children[0];
  let capturedId = null;
  let releasedId = null;
  touchSvg.setPointerCapture = (id) => (capturedId = id);
  touchSvg.releasePointerCapture = (id) => (releasedId = id);
  const stickEl = touchSvg.querySelector('[data-action="steer"]');
  touchSvg.dispatch('pointerdown', { target: stickEl, pointerId: 7, clientX: 100, clientY: 100 });
  assert.equal(capturedId, 7);
  touchSvg.dispatch('pointermove', { clientX: 136, clientY: 64 });
  const touchSample = modal.sampleLiveFlightInput();
  assert.equal(touchSample.steerX, 1);
  assert.equal(touchSample.steerY, 1);
  touchSvg.dispatch('lostpointercapture');
  assert.equal(releasedId, 7);
  assert.equal(modal.sampleLiveFlightInput().steerX, 0);
  const touchBarBtns = doc.getElementById('cs-touch-test-bar').querySelectorAll('[data-touch-test]');
  assert.equal(touchBarBtns.length, 6);
  for (const b of touchBarBtns) {
    b.dispatch('pointerdown', { pointerId: 9 });
    b.dispatch('pointerup');
  }
  for (const act of ['fire', 'boost', 'brake', 'roll', 'nova', 'photo']) {
    const el = touchSvg.querySelector(`[data-action="${act}"]`);
    if (el) {
      touchSvg.dispatch('pointerdown', { target: el });
      touchSvg.dispatch('pointerup');
    }
  }

  // APG Tabs: ArrowRight on focused tab cycles tabs; Digit1 remapped as flight key prioritizes flight!
  modal.selectTab('keyboard', { focusTab: true });
  assert.equal(modal.handleKeydown({ code: 'ArrowRight', preventDefault() {} }), true);
  assert.equal(modal.getActiveTab(), 'gamepad');
  modal.syncKeyBindings({ ...DEFAULT_KEY_BINDINGS, fire: 'Digit1' });
  modal.handleKeydown({ code: 'Digit1', preventDefault() {} });
  assert.equal(modal.getActiveTab(), 'keyboard');
  assert.equal(modal.sampleLiveFlightInput().fire, true);
  modal.handleKeyup({ code: 'Digit1' });
  modal.syncKeyBindings({ ...DEFAULT_KEY_BINDINGS, fire: 'KeyU' });

  // Click maneuver row triggers live 3D Arwing demo + CAD highlight
  modal.selectTab('keyboard');
  const rollRow = doc.getElementById('cs-grid-keyboard').querySelector('.cs-maneuver-row[data-action="roll"]');
  rollRow.click();
  assert.ok(stage.demos.includes('roll'));
  assert.match(callout.textContent, /BANK \/ BARREL ROLL/);

  // Keyboard tab switches: Digit2, PageDown, PageUp, Tab, Home, End
  assert.equal(modal.handleKeydown({ code: 'Digit2', preventDefault() {} }), true);
  assert.equal(modal.getActiveTab(), 'gamepad');
  modal.syncGamepadProfile('playstation', true);
  assert.equal(doc.getElementById('cs-gamepad-adapter-hint').classList.contains('is-hidden'), false);
  assert.match(modeChip.textContent, /DUALSHOCK · USB ADAPTER/);
  assert.equal(modal.handleKeydown({ code: 'PageDown', preventDefault() {} }), true);
  assert.equal(modal.getActiveTab(), 'touch');
  assert.equal(modal.handleKeydown({ code: 'PageUp', preventDefault() {} }), true);
  assert.equal(modal.getActiveTab(), 'gamepad');
  assert.equal(modal.handleKeydown({ code: 'Tab', shiftKey: false, preventDefault() {} }), true);
  assert.equal(modal.handleKeydown({ code: 'End', preventDefault() {} }), true);
  assert.equal(doc.activeElement, btnClose);

  // ESC closes modal, pauses 3D stage & restores focus to briefing opener
  assert.equal(modal.handleKeydown({ code: 'Escape', preventDefault() {} }), true);
  assert.equal(modal.isOpen(), false);
  assert.equal(stage.isActive(), false);
  assert.equal(doc.activeElement, openerBriefing);

  // REMAP KEYS button closes showcase and triggers remap callback
  modal.open({ tab: 'keyboard' });
  doc.getElementById('btn-showcase-remap').click();
  assert.equal(modal.isOpen(), false);
  assert.equal(remapCalls, 1);
});

test('Issue #84 Guardrail #1 + Gamepad Live Flight: B tests Nova Bomb, START/ESC closes ONLY showcase without closing Pause', () => {
  const { doc, openerSettings } = makeShowcaseDoc();
  const bus = createCommandBus();
  const stage = makeFakeStage();
  let pauseOpen = true;
  let openedTab = null;
  let openedFocus = null;
  const pauseMenu = {
    isOpen: () => pauseOpen,
    isPaused: () => pauseOpen,
    openSettingsTab: (tab, focusId) => {
      pauseOpen = true;
      openedTab = tab;
      openedFocus = focusId;
      return true;
    },
    closeModal: () => ((pauseOpen = false), true),
    handleEscape: () => ((pauseOpen = false), true),
    handleDialogKeydown: () => false,
    backGamepad: () => ((pauseOpen = false), true),
  };

  const uiShell = createUiShell({ commandBus: bus, pauseMenu, doc, nav: { language: 'en-US' } });
  const modal = createControlsShowcaseModal({
    doc,
    nav: { language: 'en-US' },
    testStage: stage,
    onOpenRemap: () => bus.dispatch(CMD.UI_OPEN_CONTROLS_REMAP),
  });
  uiShell.attachControlsShowcase(modal);
  createAppController({
    commandBus: bus,
    state: { fsm: { current: 'PLAYING' }, session: {} },
    keys: new Set(),
    sim: {},
    world: {},
    audio: {},
    photo: {},
    uiShell,
  });

  // Open Controls Showcase from Pause -> CONTROLS
  openerSettings.focus();
  bus.dispatch(CMD.UI_OPEN_CONTROLS_SHOWCASE);
  assert.equal(uiShell.isControlsShowcaseOpen(), true);
  assert.equal(pauseOpen, true);

  // ESC closes ONLY showcase, Pause stays open, focus returns to opener button
  assert.equal(uiShell.handleControlsShowcaseEscape(), true);
  assert.equal(uiShell.isControlsShowcaseOpen(), false);
  assert.equal(pauseOpen, true);
  assert.equal(doc.activeElement, openerSettings);

  // Gamepad live Star Wing flight inside showcase:
  bus.dispatch(CMD.UI_OPEN_CONTROLS_SHOWCASE, { tab: 'keyboard' });
  const buttons = Array.from({ length: 18 }, () => ({ pressed: false, value: 0 }));
  const pad = { id: 'Xbox Controller', connected: true, mapping: 'standard', buttons, axes: [0, 0, 0, 0] };
  const gp = createGamepadController({
    state: { fsm: { current: 'PLAYING' } },
    kin: {},
    sim: {},
    sound: {},
    photo: {},
    ui: uiShell,
    commandBus: bus,
    win: { addEventListener() {} },
    getPads: () => [pad],
  });

  // Pressing B tests NOVA BOMB and auto-switches to 'gamepad' tab (does NOT close modal!)
  buttons[PAD.B].pressed = true;
  gp.poll(0.016);
  stage.stepOnce(0.05);
  assert.equal(uiShell.isControlsShowcaseOpen(), true);
  assert.equal(modal.getActiveTab(), 'gamepad');
  assert.equal(stage.sim.novasFired, 1);
  buttons[PAD.B].pressed = false;
  gp.poll(0.016);

  // Double-tap RB triggers Barrel Roll + RT triggers analog boost
  buttons[PAD.RB].pressed = true;
  buttons[PAD.RT].pressed = true;
  buttons[PAD.RT].value = 0.9;
  gp.poll(0.016);
  buttons[PAD.RB].pressed = false;
  gp.poll(0.016);
  buttons[PAD.RB].pressed = true;
  gp.poll(0.016);
  stage.stepOnce(0.05);
  assert.ok(stage.sim.rollTimer > 0);
  assert.ok(stage.sim.boostMix > 0);
  buttons[PAD.RB].pressed = false;
  buttons[PAD.RT].pressed = false;
  buttons[PAD.RT].value = 0;

  // D-Pad Left/Right switches tabs on gamepad; D-Pad Down navigates UI controls and A activates focused button!
  buttons[PAD.RIGHT].pressed = true;
  gp.poll(0.016);
  buttons[PAD.RIGHT].pressed = false;
  gp.poll(0.016);
  assert.equal(modal.getActiveTab(), 'touch');
  buttons[PAD.LEFT].pressed = true;
  gp.poll(0.016);
  buttons[PAD.LEFT].pressed = false;
  gp.poll(0.016);
  assert.equal(modal.getActiveTab(), 'gamepad');
  buttons[PAD.DOWN].pressed = true;
  gp.poll(0.016);
  buttons[PAD.DOWN].pressed = false;
  gp.poll(0.016);
  assert.equal(doc.activeElement?.classList?.contains?.('cs-maneuver-row'), true);
  buttons[PAD.A].pressed = true;
  gp.poll(0.016);
  buttons[PAD.A].pressed = false;
  gp.poll(0.016);
  assert.ok(stage.demos.length >= 1);

  // Right Stick scrolls modal body
  pad.axes[3] = 0.8;
  gp.poll(0.1);
  pad.axes[3] = 0;
  assert.ok(doc.querySelector('#controls-showcase-modal .cs-body').scrollTop > 0);

  // START closes ONLY showcase without closing Pause!
  buttons[PAD.START].pressed = true;
  gp.poll(0.016);
  assert.equal(uiShell.isControlsShowcaseOpen(), false);
  assert.equal(pauseOpen, true);

  // REMAP KEYS from closed Pause (Briefing flow) opens Settings directly on 'controls' tab
  pauseOpen = false;
  bus.dispatch(CMD.UI_OPEN_CONTROLS_SHOWCASE);
  doc.getElementById('btn-showcase-remap').click();
  assert.equal(uiShell.isControlsShowcaseOpen(), false);
  assert.equal(pauseOpen, true);
  assert.equal(openedTab, 'controls');
  assert.equal(openedFocus, 'btn-remap-steerUp');

  // Briefing spatial 2D row alignment + direct PAD.X (□/X) shortcut opens Controls Showcase
  assert.deepEqual(START_NAV_ROWS[4], [
    'btn-watch-last-replay',
    'btn-import-replay',
    'btn-my-replays',
    'bf-controls-showcase',
  ]);
  pauseOpen = false;
  buttons[PAD.START].pressed = false;
  gp.poll(0.016);
  const titleState = { fsm: { current: 'TITLE' } };
  const gpTitle = createGamepadController({
    state: titleState,
    kin: {},
    sim: {},
    sound: {},
    photo: {},
    ui: uiShell,
    commandBus: bus,
    win: { addEventListener() {} },
    getPads: () => [pad],
  });
  buttons[PAD.X].pressed = true;
  gpTitle.poll(0.016);
  assert.equal(uiShell.isControlsShowcaseOpen(), true);
});

test('Issue #84: controlsShowcaseModal edge branches (closed guards, backdrop, mouse events, AZERTY & invalid tab)', async () => {
  const { doc, backdrop, callout, modeChip } = makeShowcaseDoc();
  let layoutResolve;
  const azNav = {
    language: 'fr-FR',
    keyboard: {
      getLayoutMap: () =>
        new Promise((res) => {
          layoutResolve = res;
        }),
    },
  };
  const modal = createControlsShowcaseModal({
    doc,
    nav: azNav,
    getSettings: () => null,
    isTouchEnabled: () => true,
    isGamepadActive: () => false,
  });

  assert.equal(modal.close(), false);
  assert.equal(modal.handleEscape(), false);
  assert.equal(modal.backGamepad(), false);
  assert.equal(modal.handleKeydown({ code: 'Escape' }), false);
  assert.equal(modal.handleKeyup({ code: 'KeyW' }), false);
  assert.equal(modal.feedGamepadInput({ fire: true }), false);
  assert.equal(modal.selectTab('invalid-tab'), 'keyboard');

  assert.equal(modal.open(), true);
  assert.equal(modal.getActiveTab(), 'touch');
  doc.getElementById('cs-tab-keyboard').click();
  assert.equal(modal.getActiveTab(), 'keyboard');
  layoutResolve(new Map([['KeyW', 'z']]));
  await flushMicrotasks();
  assert.match(modeChip.textContent, /AZERTY/);

  const row = doc.getElementById('cs-grid-keyboard').querySelector('.cs-maneuver-row[data-action="fire"]');
  row.dispatch('mouseenter');
  assert.match(callout.textContent, /TWIN LASERS/);
  row.dispatch('mouseleave');
  assert.match(callout.textContent, /LIVE TEST ACTIVE/);
  row.blur();
  modal.setHighlightedAction('custom_action');
  assert.equal(callout.textContent, 'CUSTOM_ACTION');

  assert.equal(modal.handleKeydown({ code: 'KeyZ' }), false);
  assert.equal(modal.handleKeyup({ code: 'KeyZ' }), false);
  // Backdrop click only closes if pointerdown originated on backdrop (prevents drag-off accidental close)
  backdrop.click();
  assert.equal(modal.isOpen(), true);
  backdrop.dispatch('pointerdown');
  backdrop.click();
  assert.equal(modal.isOpen(), false);

  modal.open({ tab: 'gamepad' });
  assert.equal(modal.close({ restoreFocus: false }), true);
  assert.equal(modal.isOpen(), false);

  const emptyDoc = { getElementById: () => null, body: {} };
  const noopModal = createControlsShowcaseModal({ doc: emptyDoc, nav: { language: 'en-US' } });
  assert.equal(noopModal.open(), false);
  assert.equal(noopModal.close(), false);
});
