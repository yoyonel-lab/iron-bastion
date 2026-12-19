import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { createGlAuditController, isGlAuditEnabled } from '../src/graphics/glAudit.js';
import { createGraphicEngine } from '../src/graphics/GraphicEngine.js';
import { createDebugApi } from '../src/app/debugApi.js';
import { defaultSettings } from '../src/core/settings.js';
import { createPostFX } from '../src/graphics/postfx.js';
import { createDepthPipOverlay, createMicroPatchOverlay } from '../src/graphics/shadowLixelViz.js';
import { createShipPreview } from '../src/graphics/shipPreview.js';
import { createControlsTestStage } from '../src/graphics/controlsTestStage.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { SHARED_STATIC_SHADOW_UNIFORMS } from '../src/graphics/staticShadowShader.js';

createDomMock();

function makeMockRenderer(gl, domElement = null) {
  const vec4 = new THREE.Vector4();
  return {
    domElement,
    autoClear: true,
    coordinateSystem: THREE.WebGLCoordinateSystem,
    capabilities: { isWebGL2: true, maxTextureSize: 4096, maxSamples: 4 },
    extensions: { has: () => true, get: () => ({}) },
    state: { buffers: { depth: { setMask() {} }, color: { setMask() {} } } },
    getContext: () => gl,
    getRenderTarget: () => null,
    setRenderTarget() {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getClearColor: (c) => c.set(0, 0, 0),
    getClearAlpha: () => 1,
    setClearColor() {},
    clear() {},
    compile() {},
    render() {},
    getSize: (v) => v.set(800, 450),
    getDrawingBufferSize: (v) => v.set(800, 450),
    getPixelRatio: () => 1,
    setPixelRatio() {},
    setSize() {},
    getViewport: (v) => v.copy(vec4),
    setViewport() {},
    getScissor: (v) => v.copy(vec4),
    setScissor() {},
    getScissorTest: () => false,
    setScissorTest() {},
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    shadowMap: { enabled: false, autoUpdate: true },
    xr: { enabled: false },
  };
}

function makeEventTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (list)
        listeners.set(
          type,
          list.filter((f) => f !== fn)
        );
    },
    dispatch(type, ev = {}) {
      let prevented = false;
      const event = {
        preventDefault: () => {
          prevented = true;
        },
        ...ev,
      };
      for (const fn of listeners.get(type) || []) fn(event);
      return { prevented };
    },
  };
}

test('glAudit.js: inactive by default (0 wraps), active wraps instance only, computes 60-frame avg/p95, and restores on dispose', () => {
  const proto = {
    useProgram() {},
    bindTexture() {},
    bindVertexArray() {},
    uniform1f() {},
    uniform3fv() {},
    uniformMatrix4fv() {},
    uniformMatrix3x4fv() {},
    drawElements() {},
    drawElementsInstanced() {},
    drawArrays() {},
    drawArraysInstanced() {},
    drawRangeElements() {},
  };
  const gl = Object.create(proto);
  gl.ownMethod = true;

  assert.equal(isGlAuditEnabled({ search: '' }), false);
  assert.equal(isGlAuditEnabled({ search: '?glAudit=1' }), true);
  assert.equal(isGlAuditEnabled({ enabled: false, search: '?glAudit=1' }), false);
  assert.equal(createGlAuditController(gl, { search: '' }), null);
  assert.equal(Object.prototype.hasOwnProperty.call(gl, 'useProgram'), false);

  let fakeNow = 100;
  const audit = createGlAuditController(gl, { search: '?glAudit=1', now: () => fakeNow });
  assert.ok(audit);
  assert.equal(Object.prototype.hasOwnProperty.call(gl, 'useProgram'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(proto, 'useProgram'), true);
  assert.notEqual(gl.useProgram, proto.useProgram);

  // Feed 65 frames so the 60-frame circular window evicts the first 5 frames
  for (let f = 0; f < 65; f++) {
    audit.beginFrame();
    fakeNow += 0.5;
    gl.useProgram(null);
    gl.bindTexture(0, null);
    gl.bindVertexArray(null);
    gl.uniform1f(null, f);
    gl.uniform3fv(null, null);
    gl.uniformMatrix4fv(null, false, null);
    gl.uniformMatrix3x4fv(null, false, null);
    if (f >= 5) {
      gl.drawElements(0, 0, 0, 0);
      gl.drawElementsInstanced(0, 0, 0, 0, 1);
    }
    if (f >= 61) {
      for (let extra = 0; extra < 10; extra++) gl.uniform1f(null, extra);
    }
    fakeNow += 1.5;
    audit.endFrame();
  }

  const snap = audit.getSnapshot();
  assert.equal(snap.enabled, true);
  assert.equal(snap.active, true);
  assert.equal(snap.windowSize, 60);
  assert.equal(snap.samples, 60);
  assert.equal(snap.totalFrames, 65);
  assert.equal(snap.last.useProgram, 1);
  assert.equal(snap.last.bindTexture, 1);
  assert.equal(snap.last.bindVertexArray, 1);
  assert.equal(snap.last.uniform, 14);
  assert.equal(snap.last.uniformMatrix, 2);
  assert.equal(snap.last.uniformScalar, 12);
  assert.equal(snap.last.draw, 2);
  assert.equal(snap.avg.draw, 2);
  assert.equal(snap.p95.uniform, 14);
  assert.equal(snap.lastByMethod.uniformMatrix4fv, 1);
  assert.equal(snap.lastByMethod.uniform1f, 11);

  // Explicit timeUniforms toggle measures uniformMs cleanly
  assert.equal(audit.setTimeUniforms(true), true);
  const glOwn = {
    uniform1f() {
      fakeNow += 0.25;
    },
    uniformMatrix4fv() {
      fakeNow += 0.75;
    },
  };
  const timedAudit = createGlAuditController(glOwn, { enabled: true, timeUniforms: true, now: () => fakeNow });
  timedAudit.beginFrame();
  glOwn.uniform1f();
  glOwn.uniformMatrix4fv();
  timedAudit.endFrame();
  const timedSnap = timedAudit.getSnapshot();
  assert.equal(timedSnap.last.uniformMs, 1);
  timedAudit.dispose();
  assert.equal(timedAudit.getSnapshot().active, false);

  audit.dispose();
  audit.dispose(); // idempotent
  assert.equal(Object.prototype.hasOwnProperty.call(gl, 'useProgram'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(gl, 'uniform1f'), false);
  assert.equal(gl.useProgram, proto.useProgram);
});

test('postfx.js: resets sunProbe + timerQueries without deleteQuery on context lost, restores cleanly, removes listeners on dispose', () => {
  createDomMock();
  globalThis.window.innerWidth = 800;
  globalThis.window.innerHeight = 450;
  globalThis.window.devicePixelRatio = 1;

  let lost = false;
  let createdQueries = 0;
  let deletedQueries = 0;
  let extRequests = 0;
  const timerExt = {
    TIME_ELAPSED_EXT: 0x88bf,
    GPU_DISJOINT_EXT: 0x8fbb,
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
  };
  const gl = {
    ANY_SAMPLES_PASSED_CONSERVATIVE: 0x8d6a,
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
    isContextLost: () => lost,
    getExtension: (n) => (n === 'EXT_disjoint_timer_query_webgl2' ? (extRequests++, timerExt) : null),
    createQuery: () => ({ id: ++createdQueries }),
    beginQuery() {},
    endQuery() {},
    getParameter: () => false,
    getQueryParameter: (_q, p) => (p === timerExt.QUERY_RESULT_AVAILABLE ? false : 0),
    deleteQuery() {
      deletedQueries++;
    },
  };
  const dom = makeEventTarget();
  const renderer = makeMockRenderer(gl, dom);
  const settings = {
    preset: 'HIGH',
    dprCap: '1.0',
    resScale: 100,
    msaa: 0,
    bloomDiv: 8,
    bloomStr: 0.2,
    sunMode: 2,
    exposure: 1,
    grain: 0,
    ca: 0,
  };
  const postfx = createPostFX({
    renderer,
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    settings,
    isProfilerOpen: () => true,
  });

  assert.equal(dom.listeners.get('webglcontextlost')?.length, 1);
  assert.equal(dom.listeners.get('webglcontextrestored')?.length, 1);

  postfx.render();
  assert.ok(createdQueries >= 2);
  const queriesBeforeLoss = createdQueries;

  // Simulate context loss: must NOT call gl.deleteQuery on invalid handles
  lost = true;
  dom.dispatch('webglcontextlost');
  assert.equal(deletedQueries, 0, 'must not call deleteQuery on lost context');
  postfx.render();
  postfx.pollGpuQueries();
  assert.equal(createdQueries, queriesBeforeLoss, 'must not allocate queries while context is lost');
  assert.equal(postfx.getSunFlareState().pendingCount, 0);
  assert.equal(postfx.getSunFlareState().freeCount, 0);
  assert.equal(postfx.getSunFlareState().occlusionActive, false);

  // Restore context: re-acquires timerExt and creates fresh queries lazily
  lost = false;
  const extBeforeRestore = extRequests;
  dom.dispatch('webglcontextrestored');
  assert.equal(extRequests, extBeforeRestore + 1);
  postfx.render();
  assert.ok(createdQueries > queriesBeforeLoss, 'must recreate queries lazily after restore');

  postfx.dispose();
  assert.equal(dom.listeners.get('webglcontextlost')?.length, 0);
  assert.equal(dom.listeners.get('webglcontextrestored')?.length, 0);
});

test('shadowLixelViz.js: invalidates WebGLSampler on context lost/restored without deleting invalid handle and recreates lazily', () => {
  let lost = false;
  let created = 0;
  let deleted = 0;
  const canvas = makeEventTarget();
  const gl = {
    canvas,
    TEXTURE_COMPARE_MODE: 0x884c,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NONE: 0,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    isContextLost: () => lost,
    createSampler: () => ({ id: ++created }),
    deleteSampler: () => {
      deleted++;
    },
    samplerParameteri() {},
    bindSampler() {},
  };
  const renderer = makeMockRenderer(gl, canvas);
  const depthTex = new THREE.DepthTexture(32, 32);
  const rt = new THREE.WebGLRenderTarget(32, 32, { count: 0, depthBuffer: true, depthTexture: depthTex });
  const debugState = {
    renderTarget: rt,
    bakedPeriodic: false,
    uniforms: SHARED_STATIC_SHADOW_UNIFORMS,
    boss: { renderTarget: rt },
  };

  const pip = createDepthPipOverlay();
  const micro = createMicroPatchOverlay();
  pip.render(renderer, { debugState, stats: {}, playerCam: new THREE.PerspectiveCamera(), turbo: true });
  micro.render(renderer, {
    scene: new THREE.Scene(),
    activeCam: new THREE.PerspectiveCamera(),
    mode: 2,
    source: 'static',
    debugState,
    stats: { bakesTotal: 1 },
  });
  assert.equal(created, 2);

  // Context lost invalidates cached samplers without calling deleteSampler
  lost = true;
  canvas.dispatch('webglcontextlost');
  assert.equal(deleted, 0);

  // Render while lost skips sampler creation gracefully
  pip.render(renderer, { debugState, stats: {}, playerCam: new THREE.PerspectiveCamera(), turbo: true });
  assert.equal(created, 2);

  // Context restored -> lazy recreation on next render
  lost = false;
  canvas.dispatch('webglcontextrestored');
  pip.render(renderer, { debugState, stats: {}, playerCam: new THREE.PerspectiveCamera(), turbo: true });
  micro.render(renderer, {
    scene: new THREE.Scene(),
    activeCam: new THREE.PerspectiveCamera(),
    mode: 2,
    source: 'static',
    debugState,
    stats: { bakesTotal: 2 },
  });
  assert.equal(created, 4);

  pip.dispose();
  micro.dispose();
  assert.equal(deleted, 2);
  assert.equal(canvas.listeners.get('webglcontextlost')?.length, 0);
  assert.equal(canvas.listeners.get('webglcontextrestored')?.length, 0);
  rt.dispose();
  depthTex.dispose();
});

test('shipPreview.js & controlsTestStage.js: handle webglcontextlost (preventDefault + stop rAF), webglcontextrestored (redraw + restart rAF), and dispose listener cleanup', () => {
  const mkWin = () => {
    let nextId = 0;
    let cb = null;
    const winTarget = makeEventTarget();
    return {
      win: {
        devicePixelRatio: 1,
        requestAnimationFrame: (fn) => ((cb = fn), ++nextId),
        cancelAnimationFrame: () => (cb = null),
        addEventListener: winTarget.addEventListener.bind(winTarget),
        removeEventListener: winTarget.removeEventListener.bind(winTarget),
      },
      hasRaf: () => Boolean(cb),
    };
  };

  // 1. shipPreview
  const shipCanvas = makeEventTarget();
  shipCanvas.getBoundingClientRect = () => ({ width: 560, height: 176 });
  shipCanvas.setPointerCapture = () => {};
  let shipRenders = 0;
  const shipWin = mkWin();
  const ship = createShipPreview({
    canvas: shipCanvas,
    getSettings: () => ({ shipLivery: 'CORNERIA' }),
    createArwingRig,
    createRenderer: () => ({
      setPixelRatio() {},
      setSize() {},
      setClearColor() {},
      render: () => shipRenders++,
      dispose() {},
    }),
    win: shipWin.win,
  });

  ship.setActive(true);
  assert.equal(ship.isLoopRunning(), true);
  assert.equal(shipRenders, 1);

  const shipLost = shipCanvas.dispatch('webglcontextlost');
  assert.equal(shipLost.prevented, true);
  assert.equal(ship.isLoopRunning(), false);
  assert.equal(shipWin.hasRaf(), false);

  shipCanvas.dispatch('webglcontextrestored');
  assert.equal(shipRenders, 2);
  assert.equal(ship.isLoopRunning(), true);

  ship.dispose();
  assert.equal(shipCanvas.listeners.get('webglcontextlost')?.length, 0);
  assert.equal(shipCanvas.listeners.get('webglcontextrestored')?.length, 0);

  // 2. controlsTestStage
  const ctrlCanvas = makeEventTarget();
  ctrlCanvas.getBoundingClientRect = () => ({ width: 680, height: 196 });
  let ctrlRenders = 0;
  const ctrlWin = mkWin();
  const stage = createControlsTestStage({
    canvas: ctrlCanvas,
    getSettings: () => ({ shipLivery: 'CORNERIA' }),
    createArwingRig,
    createRenderer: () => ({
      setPixelRatio() {},
      setSize() {},
      setClearColor() {},
      render: () => ctrlRenders++,
      dispose() {},
    }),
    win: ctrlWin.win,
  });

  stage.setActive(true);
  assert.equal(stage.isLoopRunning(), true);
  assert.equal(ctrlRenders, 1);

  const ctrlLost = ctrlCanvas.dispatch('webglcontextlost');
  assert.equal(ctrlLost.prevented, true);
  assert.equal(stage.isLoopRunning(), false);
  assert.equal(ctrlWin.hasRaf(), false);

  ctrlCanvas.dispatch('webglcontextrestored');
  assert.equal(ctrlRenders, 2);
  assert.equal(stage.isLoopRunning(), true);

  stage.dispose();
  assert.equal(ctrlCanvas.listeners.get('webglcontextlost')?.length, 0);
  assert.equal(ctrlCanvas.listeners.get('webglcontextrestored')?.length, 0);
});

test('GraphicEngine & debugApi wire glAudit only when enabled and clean up on dispose', () => {
  createDomMock();
  globalThis.document.body.prepend = () => {};
  const proto = {
    useProgram() {},
    bindTexture() {},
    bindVertexArray() {},
    uniform1f() {},
    uniformMatrix4fv() {},
    drawElements() {},
    getExtension: () => null,
    createFramebuffer: () => ({}),
    bindFramebuffer() {},
    framebufferTexture2D() {},
    checkFramebufferStatus: () => 36053,
    deleteFramebuffer() {},
    createTexture: () => ({}),
    texImage2D() {},
    texParameteri() {},
    deleteTexture() {},
  };
  const mkGfx = (glAuditCfg) => {
    const gl = Object.create(proto);
    const mockCanvas = makeEventTarget();
    const renderer = makeMockRenderer(gl, mockCanvas);
    renderer.info = {
      autoReset: true,
      render: { calls: 0, triangles: 0 },
      memory: { geometries: 0, textures: 0 },
    };
    renderer.capabilities = { isWebGL2: true, maxTextureSize: 4096, maxSamples: 4, getMaxAnisotropy: () => 8 };
    const gfx = createGraphicEngine({
      settings: { ...defaultSettings, pomMode: 0 },
      deferSecondaryBootAssets: true,
      glAudit: glAuditCfg,
      createRenderer: () => renderer,
      createControls: () => ({
        enableDamping: false,
        dampingFactor: 0,
        minDistance: 0,
        maxDistance: 0,
        enabled: false,
      }),
    });
    return { gfx, gl };
  };

  const off = mkGfx({ enabled: false });
  assert.equal(off.gfx.getGlAuditStats(), null);
  assert.equal(off.gfx.setGlAuditTiming(true), false);
  assert.equal(Object.prototype.hasOwnProperty.call(off.gl, 'useProgram'), false);
  off.gfx.dispose();

  const on = mkGfx({ enabled: true });
  assert.ok(Object.prototype.hasOwnProperty.call(on.gl, 'useProgram'));
  assert.equal(on.gfx.setGlAuditTiming(true), true);
  on.gfx.postfx.render();
  const stats = on.gfx.getGlAuditStats();
  assert.equal(stats.totalFrames, 1);

  const api = createDebugApi({
    state: {},
    kin: {},
    arwing: {},
    boss: {},
    canyonBoss: {},
    boaBoss: {},
    arenas: { allEnemySlots: [], getStats: () => ({}) },
    sceneryList: [],
    canyonSceneryList: [],
    jungleSceneryList: [],
    camera: {},
    orbitControls: {},
    settings: defaultSettings,
    postfx: on.gfx.postfx,
    renderer: on.gfx.renderer,
    sim: { outbox: {}, fsm: null, physicsEngine: null },
    photo: { togglePhotoMode() {} },
    getLoopRef: () => ({ getStats: () => ({}) }),
    getGlAuditStats: on.gfx.getGlAuditStats,
    setGlAuditTiming: on.gfx.setGlAuditTiming,
  });
  assert.equal(api.getGlAuditStats().totalFrames, 1);
  assert.equal(api.setGlAuditTiming(false), false);

  on.gfx.dispose();
  assert.equal(Object.prototype.hasOwnProperty.call(on.gl, 'useProgram'), false);
});
