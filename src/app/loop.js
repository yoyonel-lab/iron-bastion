import { FIXED_DT, lerp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import {
  applyInterpolatedTransforms,
  restoreBossIngressVisuals,
  updateRollRefractionUniforms,
} from '../graphics/GraphicEngine.js';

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
  pollInputs = () => {},
  onPhysicsTick = () => {},
  onAfterPhysics = () => {},
  onAfterInterpolate = () => {},
  onPostRender = () => {},
  onFrameTelemetry = null,
  isPaused = () => false,
}) {
  const FRAME_CAP = 120;
  const frameHistoryMs = new Float64Array(FRAME_CAP);
  let frameHead = 0;
  let frameCount = 0;

  let lastFrameTime = performance.now();
  let accumulator = 0;
  let frozenAlpha = 1.0;
  let liveShaderTime = 0;
  let rafId = null;
  let running = false;
  let beforePhysicsStep = null;

  const loopStats = {
    frameHistoryMs,
    frameCount: 0,
    lastSimCpuMs: 0,
    lastPrepCpuMs: 0,
    lastSubCpuMs: 0,
  };

  function flushResumeClock() {
    lastFrameTime = performance.now();
    accumulator = 0;
  }

  function setBeforePhysicsStep(fn) {
    beforePhysicsStep = typeof fn === 'function' ? fn : null;
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'visible') flushResumeClock();
  }

  function isSimFrozen() {
    return Boolean(
      getStateCaps(state.fsm.current).simFrozen || state.debugClockPaused || state.userPaused || isPaused()
    );
  }

  function stepSimulation(realDt) {
    const simStart = performance.now();
    pollInputs(Math.min(realDt, 0.05));
    const userPaused = Boolean(state.userPaused || isPaused());
    if (!isSimFrozen()) {
      const speedMul = state.debugSpeedMul ?? 1;
      accumulator += Math.min(realDt, 0.1) * speedMul;
      if (accumulator >= FIXED_DT) restoreBossIngressVisuals(boss, canyonBoss, boaBoss);
      while (accumulator >= FIXED_DT) {
        if (beforePhysicsStep) beforePhysicsStep();
        if (isSimFrozen()) {
          accumulator = 0;
          break;
        }
        sim.savePrevState();
        sim.stepPhysics(FIXED_DT);
        onPhysicsTick();
        accumulator -= FIXED_DT;
      }
      frozenAlpha = accumulator / FIXED_DT;
    }
    if (!state.debugClockPaused && !userPaused) onAfterPhysics(realDt);
    loopStats.lastSimCpuMs = performance.now() - simStart;
  }

  function renderFrame(alpha, shaderTime, nowMs, renderDt = FIXED_DT, rawDtMs = renderDt * 1000) {
    const prepStart = performance.now();
    const renderScrollZ = lerp(state.prevWorldScrollZ ?? state.worldScrollZ, state.worldScrollZ, alpha);
    skyUniforms.uTime.value = shaderTime;
    skyUniforms.uScrollZ.value = renderScrollZ;
    oceanUniforms.uTime.value = shaderTime;
    oceanUniforms.uScrollZ.value = renderScrollZ;
    const biomeMix = state.biomeMix || 0;
    const jungleMix = state.jungleMix || 0;
    updateBiome(biomeMix, jungleMix, state.plateauY || 0);
    const cinematicPass = postfx.getCinematicPass();
    if (cinematicPass) cinematicPass.uniforms.uTime.value = shaderTime;
    const activeCamera = postfx.getCamera?.() || camera;
    applyInterpolatedTransforms({
      alpha,
      liveTime: shaderTime,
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
      renderDt,
    });
    waterVfx?.update?.({ dt: renderDt, state, arwing, arenas, renderScrollZ });
    waterPenetration?.update?.({ dt: renderDt, state, arwing, arenas, renderScrollZ, waterVfx });
    contactAo?.update?.({
      arwing,
      arenas,
      state,
      shadowsEnabled: Boolean(renderer?.shadowMap?.enabled),
    });
    staticShadows?.update?.({ state, boss, canyonBoss, boaBoss, alpha });
    precomputedGi?.update?.({ state, alpha });
    waterReflections?.update?.({
      camera: activeCamera,
      state,
      arwing,
      arenas,
      boss,
      canyonBoss,
      boaBoss,
      sunLight,
      hemiLight,
    });
    onAfterInterpolate(renderScrollZ);
    updateRollRefractionUniforms(cinematicPass, arwing, activeCamera, state);
    postfx.updateSunFlare?.({ dt: renderDt, biomeMix, jungleMix });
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
      hud.updateHud(nowMs, loopStats);
    }
  }

  function stepDeterministicFrame(ticks = 1, shouldRender = true, forceStep = false) {
    const n = Math.max(1, ticks | 0);
    const simStart = performance.now();
    restoreBossIngressVisuals(boss, canyonBoss, boaBoss);
    for (let i = 0; i < n; i++) {
      if (!forceStep && getStateCaps(state.fsm.current).simFrozen) break;
      if (beforePhysicsStep) beforePhysicsStep();
      sim.savePrevState();
      sim.stepPhysics(FIXED_DT);
      onPhysicsTick();
      onAfterPhysics(FIXED_DT);
    }
    loopStats.lastSimCpuMs = performance.now() - simStart;
    liveShaderTime = state.simTime;
    frameHistoryMs[frameHead] = FIXED_DT * n * 1000;
    frameHead = (frameHead + 1) % FRAME_CAP;
    if (frameCount < FRAME_CAP) frameCount++;
    if (shouldRender) renderFrame(1.0, liveShaderTime, state.simTime * 1000, FIXED_DT * n);
  }

  function renderCurrentFrame() {
    liveShaderTime = state.simTime || liveShaderTime;
    renderFrame(1.0, liveShaderTime, performance.now(), 0);
  }

  function animate(now) {
    if (!running) return;
    rafId = requestAnimationFrame(animate);
    const realDt = Math.max(0.0001, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    frameHistoryMs[frameHead] = realDt * 1000;
    frameHead = (frameHead + 1) % FRAME_CAP;
    if (frameCount < FRAME_CAP) frameCount++;

    stepSimulation(realDt);
    const pausedNow = Boolean(state.userPaused || isPaused());
    const stepDt = pausedNow ? 0 : Math.min(realDt, 0.05);
    liveShaderTime += stepDt;
    renderFrame(frozenAlpha, liveShaderTime, now, stepDt, realDt * 1000);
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
    setBeforePhysicsStep,
    stepDeterministicFrame,
    renderCurrentFrame,
    getStats: () => loopStats,
  };
}
