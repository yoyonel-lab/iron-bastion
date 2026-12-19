import test from 'node:test';
import assert from 'node:assert/strict';
import { createShipPreview } from '../src/graphics/shipPreview.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';

function makeMockCanvasAndWin({ dpr = 2 } = {}) {
  const canvasListeners = new Map();
  const winListeners = new Map();
  let rafIdCounter = 0;
  let rafCb = null;
  let canceledId = null;

  const canvas = {
    getBoundingClientRect: () => ({ width: 560, height: 176 }),
    addEventListener: (ev, fn) => {
      if (!canvasListeners.has(ev)) canvasListeners.set(ev, []);
      canvasListeners.get(ev).push(fn);
    },
    setPointerCapture() {},
  };

  const win = {
    devicePixelRatio: dpr,
    requestAnimationFrame: (cb) => ((rafCb = cb), ++rafIdCounter),
    cancelAnimationFrame: (id) => {
      canceledId = id;
      rafCb = null;
    },
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
      const list = winListeners.get(ev);
      if (list)
        winListeners.set(
          ev,
          list.filter((f) => f !== fn)
        );
    },
  };

  const emitCanvas = (type, ev = {}) => {
    for (const fn of canvasListeners.get(type) || []) fn({ preventDefault() {}, ...ev });
  };
  const emitWin = (type, ev = {}) => {
    for (const fn of winListeners.get(type) || []) fn(ev);
  };

  return {
    canvas,
    win,
    emitCanvas,
    emitWin,
    stepRaf: (ts) => rafCb?.(ts),
    getCanceledId: () => canceledId,
    hasRaf: () => Boolean(rafCb),
  };
}

function makeFakeRenderer() {
  const state = { renders: 0, pixelRatio: 1, sizeCalls: [], disposed: false };
  const renderer = {
    setPixelRatio: (r) => (state.pixelRatio = r),
    setSize: (w, h) => state.sizeCalls.push([w, h]),
    setClearColor() {},
    render: () => state.renders++,
    dispose: () => (state.disposed = true),
  };
  return { renderer, state };
}

test('Issue #126: shipPreview paces autoSpin at ~30 Hz, uses pure demand-render when autoSpin=false, and caps TBDR_MOBILE DPR <= 1.25', () => {
  const mobileEnv = makeMockCanvasAndWin({ dpr: 2 });
  const mobileRend = makeFakeRenderer();
  const mobilePreview = createShipPreview({
    canvas: mobileEnv.canvas,
    getSettings: () => ({ shipLivery: 'CORNERIA' }),
    createArwingRig,
    gpuProfile: { id: 'TBDR_MOBILE' },
    createRenderer: () => mobileRend.renderer,
    win: mobileEnv.win,
  });

  mobilePreview.setActive(true);
  assert.equal(mobilePreview.isActive(), true);
  assert.equal(mobileRend.state.pixelRatio, 1.25, 'TBDR_MOBILE DPR must be capped <= 1.25');
  assert.equal(mobileRend.state.renders, 1, 'setActive(true) renders initial frame');
  assert.equal(mobilePreview.isLoopRunning(), true);

  // 120 Hz rAF cadence (8.333ms ticks over 100ms = 12 ticks) -> 30 Hz autoSpin paces to 3 frames (not 12)
  let ts = 0;
  mobileEnv.stepRaf(ts); // baseline ts=0 (no duplicate render)
  for (let i = 1; i <= 12; i++) {
    ts += 1000 / 120;
    mobileEnv.stepRaf(ts);
  }
  assert.equal(mobileRend.state.renders, 4, '30 Hz autoSpin over 100ms at 120 Hz rAF: 1 initial + 3 paced');
  assert.equal(mobilePreview.getRenderCount(), 4);

  // Switching to non-spinning preset stops rAF loop completely -> pure demand-render
  mobilePreview.setPresetView('top');
  assert.equal(mobilePreview.getCameraState().autoSpin, false);
  assert.equal(mobilePreview.isLoopRunning(), false);
  assert.equal(mobileEnv.hasRaf(), false);
  assert.equal(mobileRend.state.renders, 5, 'setPresetView triggers 1 demand render');

  // Demand events trigger 1 render each while idle loop stays stopped
  mobilePreview.syncLivery({ shipLivery: 'STAR_WOLF' });
  assert.equal(mobileRend.state.renders, 6);
  mobilePreview.orbitGamepad(0.5, 0.2, 0.1, 0.016);
  assert.equal(mobileRend.state.renders, 7);
  mobileEnv.emitWin('resize');
  assert.equal(mobileRend.state.renders, 8);

  // Pointer drag + pinch + wheel trigger demand renders
  mobileEnv.emitCanvas('pointerdown', { pointerId: 1, clientX: 10, clientY: 10 });
  mobileEnv.emitCanvas('pointermove', { pointerId: 1, clientX: 30, clientY: 18 });
  assert.equal(mobileRend.state.renders, 9);
  mobileEnv.emitCanvas('pointerdown', { pointerId: 2, clientX: 60, clientY: 10 });
  mobileEnv.emitCanvas('pointermove', { pointerId: 2, clientX: 90, clientY: 10 });
  assert.equal(mobileRend.state.renders, 10);
  mobileEnv.emitCanvas('pointerup', { pointerId: 2 });
  mobileEnv.emitCanvas('pointerup', { pointerId: 1 });
  mobileEnv.emitCanvas('wheel', { deltaY: -40 });
  assert.equal(mobileRend.state.renders, 11);
  assert.equal(mobilePreview.isLoopRunning(), false);

  // Returning to hero preset restarts 30 Hz autoSpin loop
  mobilePreview.setPresetView('hero');
  assert.equal(mobilePreview.getCameraState().autoSpin, true);
  assert.equal(mobilePreview.isLoopRunning(), true);
  assert.equal(mobileRend.state.renders, 12);
  // Unknown preset is ignored
  mobilePreview.setPresetView('unknown');
  assert.equal(mobileRend.state.renders, 12);

  // Orbit zoom-only keeps autoSpin intact; zero-input returns false
  assert.equal(mobilePreview.orbitGamepad(0, 0, 0), false);
  assert.equal(mobilePreview.orbitGamepad(0, 0, 0.2, 0.016), true);
  assert.equal(mobilePreview.getCameraState().autoSpin, true);
  assert.equal(mobileRend.state.renders, 13);

  // Idempotent setActive(true), pointermove without pointerdown, and 2->1 pointer transition
  mobilePreview.setActive(true);
  mobileEnv.emitCanvas('pointermove', { pointerId: 99, clientX: 0, clientY: 0 });
  mobileEnv.emitCanvas('pointerdown', { pointerId: 3, clientX: 20, clientY: 20 });
  mobileEnv.emitCanvas('pointerdown', { pointerId: 4, clientX: 20, clientY: 20 });
  mobileEnv.emitCanvas('pointermove', { pointerId: 4, clientX: 20, clientY: 20 });
  mobileEnv.emitCanvas('pointercancel', { pointerId: 4 });
  assert.equal(mobilePreview.getCameraState().autoSpin, false);
  assert.equal(mobilePreview.isLoopRunning(), false);

  // Inactive events do not render
  mobilePreview.setActive(false);
  mobilePreview.setActive(false);
  assert.equal(mobilePreview.isActive(), false);
  assert.equal(mobilePreview.orbitGamepad(0.5, 0, 0), false);
  mobilePreview.syncLivery({ shipLivery: 'CORNERIA' });
  mobilePreview.setPresetView('rear');
  mobileEnv.emitWin('resize');
  assert.equal(mobileRend.state.renders, 13);

  // Re-activating with non-spinning preset keeps rAF stopped
  mobilePreview.setActive(true);
  assert.equal(mobilePreview.isLoopRunning(), false);
  assert.equal(mobileRend.state.renders, 14);

  mobilePreview.dispose();
  assert.equal(mobilePreview.isActive(), false);
  assert.equal(mobileRend.state.disposed, true);

  // Throwing renderer / null canvas degrade safely
  const broken = createShipPreview({
    canvas: mobileEnv.canvas,
    getSettings: () => ({}),
    createArwingRig,
    createRenderer: () => {
      throw new Error('no webgl');
    },
    win: mobileEnv.win,
  });
  broken.setActive(true);
  assert.equal(broken.isActive(), false);
  broken.syncLivery({});
  broken.dispose();

  const headless = createShipPreview({
    canvas: null,
    getSettings: () => ({}),
    createArwingRig,
    win: mobileEnv.win,
  });
  headless.setActive(true);
  assert.equal(headless.isActive(), false);
  headless.dispose();

  // Desktop keeps crisp 1.5 DPR cap
  const deskEnv = makeMockCanvasAndWin({ dpr: 2 });
  const deskRend = makeFakeRenderer();
  const deskPreview = createShipPreview({
    canvas: deskEnv.canvas,
    getSettings: () => ({ shipLivery: 'CORNERIA' }),
    createArwingRig,
    gpuProfile: { id: 'IGPU_DESKTOP' },
    createRenderer: () => deskRend.renderer,
    win: deskEnv.win,
  });
  deskPreview.setActive(true);
  assert.equal(deskRend.state.pixelRatio, 1.5, 'Desktop keeps 1.5 DPR cap');
  deskPreview.dispose();
});
