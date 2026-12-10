import { FIXED_DT, lerp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { getSessionCaps } from '../core/sessionFsm.js';
import {
  applyInterpolatedTransforms,
  restoreBossIngressVisuals,
  updateRollRefractionUniforms,
} from '../graphics/GraphicEngine.js';
import { advanceWaterSwellTime } from '../graphics/waterShaders.js';

/**
 * Decoupled uncapped requestAnimationFrame loop ("Fix Your Timestep" 60Hz accumulator)
 * with outbox flush, visibility pause/resume handling, stop(), and GPU timer polling.
 */
export function createGameLoop({
  state,
  kin,
  arwing,
  boss = null,
  canyonBoss = null,
  boaBoss = null,
  camera,
  orbitControls,
  sceneryList,
  canyonSceneryList = [],
  jungleSceneryList = [],
  speedLines,
  arenas,
  skyUniforms,
  oceanUniforms,
  waterVfx = null,
  ringCollectVfx = null,
  waterPenetration = null,
  waterReflections = null,
  shipReflections = null,
  volumetricClouds = null,
  contactAo = null,
  staticShadows = null,
  precomputedGi = null,
  sunLight = null,
  hemiLight = null,
  updateBiome = () => {},
  renderer,
  postfx,
  sim,
  hud,
  settings = null,
  pollInputs = () => {},
  onPhysicsTick = () => {},
  onAfterPhysics = () => {},
  onAfterInterpolate = () => {},
  onPostRender = () => {},
  onFrameTelemetry = null,
  isPaused = () => false,
}) {
  const FRAME_CAP = 120;
  const FPS_CAP_EPSILON_MS = 1.5;
  const frameHistoryMs = new Float64Array(FRAME_CAP);
  let frameHead = 0;
  let frameCount = 0;

  let lastFrameTime = performance.now();
  let lastRenderTimeMs = -Infinity;
  let pendingRenderDt = 0;
  let pendingRawDtMs = 0;
  let renderMatrixFrameId = 0;
  let accumulator = 0;
  let frozenAlpha = 1.0;
  let liveShaderTime = 0;
  let rafId = null;
  let running = false;
  let tickInputHandler = null;
  let beforePhysicsStep = null;
  let afterPhysicsTick = null;

  const loopStats = {
    frameHistoryMs,
    frameCount: 0,
    lastSimCpuMs: 0,
    lastPrepCpuMs: 0,
    lastSubCpuMs: 0,
  };

  // Pre-allocated render-frame arg scratch bags (zero per-frame object literal GC pressure)
  const frameParams = { effAlpha: 1.0, effShaderTime: 0, effRenderDt: FIXED_DT, effNowMs: 0 };
  const interpArgs = {
    alpha: 1.0,
    liveTime: 0,
    state,
    kin,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    camera,
    renderCamera: camera,
    orbitControls,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    speedLines,
    arenas,
    ringCollectVfx,
    renderDt: FIXED_DT,
    preset: settings?.preset || 'HIGH',
    smokeBrightness: settings?.smokeBrightness ?? 0.4,
    smokeOpacity: settings?.smokeOpacity ?? 1.0,
  };
  const waterVfxArgs = { dt: FIXED_DT, state, arwing, arenas, renderScrollZ: 0 };
  const waterPenArgs = { dt: FIXED_DT, state, arwing, arenas, renderScrollZ: 0, waterVfx, matrixFrameId: 0 };
  const contactAoArgs = { arwing, arenas, state, shadowsEnabled: false };
  const staticShadowArgs = { state, boss, canyonBoss, boaBoss, alpha: 1.0 };
  const precomputedGiArgs = { state, alpha: 1.0 };
  const waterReflArgs = {
    camera,
    state,
    arwing,
    arenas,
    boss,
    canyonBoss,
    boaBoss,
    sunLight,
    hemiLight,
    matrixFrameId: 0,
  };
  const cloudArgs = {
    time: 0,
    scrollZ: 0,
    biomeMix: 0,
    jungleMix: 0,
    plateauY: 0,
    camera: null,
    sunDiscScale: 1.0,
  };
  const sunFlareArgs = { dt: FIXED_DT, biomeMix: 0, jungleMix: 0 };

  function flushResumeClock() {
    lastFrameTime = performance.now();
    lastRenderTimeMs = -Infinity;
    pendingRenderDt = 0;
    pendingRawDtMs = 0;
    accumulator = 0;
  }

  function setTickInputHandler(fn) {
    tickInputHandler = typeof fn === 'function' ? fn : null;
  }

  function setBeforePhysicsStep(fn) {
    beforePhysicsStep = typeof fn === 'function' ? fn : null;
  }

  function setAfterPhysicsTick(fn) {
    afterPhysicsTick = typeof fn === 'function' ? fn : null;
  }

  function syncActiveBossMatrices() {
    if (typeof sim.syncActiveBossMatrices === 'function') {
      sim.syncActiveBossMatrices();
      return;
    }
    const activeBoss = state.level === 3 ? boaBoss : state.level === 2 ? canyonBoss : boss;
    if (activeBoss?.root?.visible) activeBoss.root.updateMatrixWorld(true);
  }

  function stepFixedVisualsForTick() {
    const t = state.simTime || 0;
    const scrollZ = state.worldScrollZ || 0;
    advanceWaterSwellTime(FIXED_DT, settings);
    const activeCamera = postfx.getCamera?.() || camera;
    applyInterpolatedTransforms({
      alpha: 1.0,
      liveTime: t,
      state,
      kin,
      arwing,
      boss,
      canyonBoss,
      boaBoss,
      camera,
      renderCamera: activeCamera,
      orbitControls,
      sceneryList,
      canyonSceneryList,
      jungleSceneryList,
      speedLines,
      arenas,
      ringCollectVfx,
      renderDt: FIXED_DT,
      preset: settings?.preset || 'HIGH',
      smokeBrightness: settings?.smokeBrightness ?? 0.4,
      smokeOpacity: settings?.smokeOpacity ?? 1.0,
    });
    waterVfx?.update?.({ dt: FIXED_DT, state, arwing, arenas, renderScrollZ: scrollZ });
    waterPenetration?.update?.({ dt: FIXED_DT, state, arwing, arenas, renderScrollZ: scrollZ, waterVfx });
    postfx.updateSunFlare?.({ dt: FIXED_DT, biomeMix: state.biomeMix || 0, jungleMix: state.jungleMix || 0 });
    if (getStateCaps(state.fsm.current).started && !state.attractMode) {
      loopStats.frameCount = frameCount;
      hud.updateHud(t * 1000, loopStats);
    }
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'visible') flushResumeClock();
  }

  function isSimFrozen() {
    const sessionFrozen = state.session ? getSessionCaps(state.session.current).simClock === 'FROZEN' : false;
    return Boolean(
      sessionFrozen ||
      getStateCaps(state.fsm.current).simFrozen ||
      state.debugClockPaused ||
      state.userPaused ||
      isPaused()
    );
  }

  function executeSingleTick(alwaysAfterPhysics) {
    restoreBossIngressVisuals(boss, canyonBoss, boaBoss);
    if (tickInputHandler) tickInputHandler();
    if (beforePhysicsStep) beforePhysicsStep();
    syncActiveBossMatrices();
    sim.savePrevState();
    sim.stepPhysics(FIXED_DT);
    onPhysicsTick();
    if (alwaysAfterPhysics || state.fixedVisualStep) onAfterPhysics(FIXED_DT);
    if (state.fixedVisualStep) stepFixedVisualsForTick();
    if (afterPhysicsTick) afterPhysicsTick();
  }

  function stepSimulation(realDt) {
    const simStart = performance.now();
    pollInputs(Math.min(realDt, 0.05));
    const userPaused = Boolean(state.userPaused || isPaused());
    if (!isSimFrozen()) {
      const speedMul = state.debugSpeedMul ?? 1;
      accumulator += Math.min(realDt, 0.1) * speedMul;
      if (accumulator >= FIXED_DT) restoreBossIngressVisuals(boss, canyonBoss, boaBoss);
      while (accumulator >= FIXED_DT && !isSimFrozen()) {
        executeSingleTick(false);
        accumulator -= FIXED_DT;
      }
      frozenAlpha = state.fixedVisualStep ? 1.0 : accumulator / FIXED_DT;
    }
    if (!state.fixedVisualStep && !state.debugClockPaused && !userPaused) onAfterPhysics(realDt);
    loopStats.lastSimCpuMs = performance.now() - simStart;
  }

  function resolveFrameParams(alpha, shaderTime, nowMs, renderDt) {
    if (!state.fixedVisualStep) {
      frameParams.effAlpha = alpha;
      frameParams.effShaderTime = shaderTime;
      frameParams.effRenderDt = renderDt;
      frameParams.effNowMs = nowMs;
      return frameParams;
    }
    const t = state.simTime || 0;
    frameParams.effAlpha = 1.0;
    frameParams.effShaderTime = t;
    frameParams.effRenderDt = 0;
    frameParams.effNowMs = t * 1000;
    return frameParams;
  }

  function syncRenderMatrices(activeCamera) {
    renderMatrixFrameId++;
    if (arwing?.shipRoot?.visible) {
      arwing.shipRoot.updateMatrixWorld?.(true);
      if (arwing.shipRoot.userData) arwing.shipRoot.userData._matrixFrameId = renderMatrixFrameId;
    }
    if (activeCamera?.updateMatrixWorld) {
      activeCamera.updateMatrixWorld();
      if (activeCamera.userData) activeCamera.userData._matrixFrameId = renderMatrixFrameId;
    }
  }

  function renderFrame(
    alpha,
    shaderTime,
    nowMs,
    renderDt = FIXED_DT,
    rawDtMs = renderDt * 1000,
    forceSync = false
  ) {
    const prepStart = performance.now();
    const { effAlpha, effShaderTime, effRenderDt, effNowMs } = resolveFrameParams(
      alpha,
      shaderTime,
      nowMs,
      renderDt
    );
    const renderScrollZ = lerp(state.prevWorldScrollZ ?? state.worldScrollZ, state.worldScrollZ, effAlpha);
    advanceWaterSwellTime(effRenderDt, settings);
    skyUniforms.uTime.value = effShaderTime;
    skyUniforms.uScrollZ.value = renderScrollZ;
    oceanUniforms.uTime.value = effShaderTime;
    oceanUniforms.uScrollZ.value = renderScrollZ;
    const biomeMix = state.biomeMix || 0;
    const jungleMix = state.jungleMix || 0;
    updateBiome(biomeMix, jungleMix, state.plateauY || 0);
    const cinematicPass = postfx.getCinematicPass();
    if (cinematicPass) cinematicPass.uniforms.uTime.value = effShaderTime;
    const activeCamera = postfx.getCamera?.() || camera;
    interpArgs.alpha = effAlpha;
    interpArgs.liveTime = effShaderTime;
    interpArgs.renderCamera = activeCamera;
    interpArgs.renderDt = effRenderDt;
    interpArgs.preset = settings?.preset || 'HIGH';
    interpArgs.smokeBrightness = settings?.smokeBrightness ?? 0.4;
    interpArgs.smokeOpacity = settings?.smokeOpacity ?? 1.0;
    applyInterpolatedTransforms(interpArgs);
    syncRenderMatrices(activeCamera);
    if (waterVfx?.update) {
      waterVfxArgs.dt = effRenderDt;
      waterVfxArgs.renderScrollZ = renderScrollZ;
      waterVfx.update(waterVfxArgs);
    }
    if (waterPenetration?.update) {
      waterPenArgs.dt = effRenderDt;
      waterPenArgs.renderScrollZ = renderScrollZ;
      waterPenArgs.matrixFrameId = renderMatrixFrameId;
      waterPenetration.update(waterPenArgs);
    }
    if (contactAo?.update) {
      contactAoArgs.shadowsEnabled = Boolean(renderer?.shadowMap?.enabled);
      contactAo.update(contactAoArgs);
    }
    if (staticShadows?.update) {
      staticShadowArgs.alpha = effAlpha;
      staticShadowArgs.forceBake = forceSync;
      staticShadows.update(staticShadowArgs);
    }
    if (precomputedGi?.update) {
      precomputedGiArgs.alpha = effAlpha;
      precomputedGi.update(precomputedGiArgs);
    }
    if (volumetricClouds?.update) {
      cloudArgs.time = effShaderTime;
      cloudArgs.scrollZ = renderScrollZ;
      cloudArgs.biomeMix = biomeMix;
      cloudArgs.jungleMix = jungleMix;
      cloudArgs.plateauY = state.plateauY || 0;
      cloudArgs.camera = activeCamera;
      cloudArgs.sunDiscScale = skyUniforms?.uSunDiscScale?.value ?? 1.0;
      volumetricClouds.update(cloudArgs);
    }
    if (waterReflections?.update) {
      waterReflArgs.camera = activeCamera;
      waterReflArgs.matrixFrameId = renderMatrixFrameId;
      waterReflArgs.forceRender = forceSync;
      waterReflections.update(waterReflArgs);
      waterReflArgs.forceRender = false;
    }
    if (shipReflections?.update) {
      waterReflArgs.matrixFrameId = renderMatrixFrameId;
      waterReflArgs.forceFull = forceSync;
      shipReflections.update(waterReflArgs);
      waterReflArgs.forceFull = false;
    }
    onAfterInterpolate(renderScrollZ);
    updateRollRefractionUniforms(cinematicPass, arwing, activeCamera, state, renderMatrixFrameId);
    if (postfx.updateSunFlare) {
      sunFlareArgs.dt = effRenderDt;
      sunFlareArgs.biomeMix = biomeMix;
      sunFlareArgs.jungleMix = jungleMix;
      postfx.updateSunFlare(sunFlareArgs);
    }
    loopStats.lastPrepCpuMs = performance.now() - prepStart;

    const subStart = performance.now();
    renderer.info.reset();
    postfx.render();
    onPostRender(renderer);
    loopStats.lastSubCpuMs = performance.now() - subStart;
    postfx.pollGpuQueries();
    if (onFrameTelemetry) onFrameTelemetry(rawDtMs, loopStats);

    if (getStateCaps(state.fsm.current).started && !state.attractMode) {
      loopStats.frameCount = frameCount;
      hud.updateHud(effNowMs, loopStats);
    }
  }

  function stepDeterministicFrame(ticks = 1, shouldRender = true, forceStep = false) {
    const n = Math.max(1, ticks | 0);
    const simStart = performance.now();
    restoreBossIngressVisuals(boss, canyonBoss, boaBoss);
    for (let i = 0; i < n; i++) {
      if (!forceStep && getStateCaps(state.fsm.current).simFrozen) break;
      executeSingleTick(true);
    }
    loopStats.lastSimCpuMs = performance.now() - simStart;
    liveShaderTime = state.simTime;
    frameHistoryMs[frameHead] = FIXED_DT * n * 1000;
    frameHead = (frameHead + 1) % FRAME_CAP;
    if (frameCount < FRAME_CAP) frameCount++;
    if (shouldRender)
      renderFrame(1.0, liveShaderTime, state.simTime * 1000, FIXED_DT * n, FIXED_DT * n * 1000, true);
  }

  function renderCurrentFrame() {
    liveShaderTime = state.simTime || liveShaderTime;
    renderFrame(1.0, liveShaderTime, performance.now(), 0, 0, true);
  }

  function animate(now) {
    if (!running) return;
    rafId = requestAnimationFrame(animate);
    const realDt = Math.max(0.0001, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    stepSimulation(realDt);
    const pausedNow = Boolean(state.userPaused || isPaused());
    const stepDt = pausedNow ? 0 : Math.min(realDt, 0.05);
    liveShaderTime += stepDt;

    const fpsCap = Number.parseInt(settings?.fpsCap, 10) || 0;
    pendingRenderDt += stepDt;
    pendingRawDtMs += realDt * 1000;
    if (fpsCap > 0 && now - lastRenderTimeMs < 1000 / fpsCap - FPS_CAP_EPSILON_MS) {
      return;
    }
    lastRenderTimeMs = now;
    const effRenderDt = Math.min(pendingRenderDt, 0.05);
    const effRawDtMs = pendingRawDtMs;
    pendingRenderDt = 0;
    pendingRawDtMs = 0;

    frameHistoryMs[frameHead] = effRawDtMs;
    frameHead = (frameHead + 1) % FRAME_CAP;
    if (frameCount < FRAME_CAP) frameCount++;

    renderFrame(frozenAlpha, liveShaderTime, now, effRenderDt, effRawDtMs);
  }

  function start() {
    if (running) return;
    running = true;
    flushResumeClock();
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    rafId = requestAnimationFrame(animate);
  }

  function stop() {
    running = false;
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    if (typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  }

  return {
    start,
    stop,
    flushResumeClock,
    setTickInputHandler,
    setBeforePhysicsStep,
    setAfterPhysicsTick,
    stepDeterministicFrame,
    renderCurrentFrame,
    getStats: () => loopStats,
  };
}
