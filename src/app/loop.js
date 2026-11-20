import { FIXED_DT } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { applyInterpolatedTransforms } from '../graphics/GraphicEngine.js';

/**
 * Decoupled uncapped requestAnimationFrame loop ("Fix Your Timestep" 60Hz accumulator)
 * with outbox flush, visibility pause/resume handling, stop(), and GPU timer polling.
 */
export function createGameLoop({
  state,
  kin,
  arwing,
  camera,
  orbitControls,
  sceneryList,
  canyonSceneryList = [],
  jungleSceneryList = [],
  speedLines,
  arenas,
  skyUniforms,
  oceanUniforms,
  updateBiome = () => {},
  renderer,
  postfx,
  sim,
  hud,
  pollInputs = () => {},
  onAfterPhysics = () => {},
  onAfterInterpolate = () => {},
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

  function onVisibilityChange() {
    if (document.visibilityState === 'visible') flushResumeClock();
  }

  function stepSimulation(realDt) {
    const simStart = performance.now();
    pollInputs(Math.min(realDt, 0.05));
    if (!getStateCaps(state.fsm.current).simFrozen) {
      accumulator += Math.min(realDt, 0.1);
      while (accumulator >= FIXED_DT) {
        sim.savePrevState();
        sim.stepPhysics(FIXED_DT);
        accumulator -= FIXED_DT;
      }
      frozenAlpha = accumulator / FIXED_DT;
    }
    onAfterPhysics(realDt);
    loopStats.lastSimCpuMs = performance.now() - simStart;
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

    const prepStart = performance.now();
    liveShaderTime += Math.min(realDt, 0.05);
    skyUniforms.uTime.value = liveShaderTime;
    skyUniforms.uScrollZ.value = state.worldScrollZ;
    oceanUniforms.uTime.value = liveShaderTime;
    oceanUniforms.uScrollZ.value = state.worldScrollZ;
    updateBiome(state.biomeMix || 0, state.jungleMix || 0, state.plateauY || 0);
    const cinematicPass = postfx.getCinematicPass();
    if (cinematicPass) cinematicPass.uniforms.uTime.value = liveShaderTime;
    applyInterpolatedTransforms({
      alpha: frozenAlpha,
      liveTime: liveShaderTime,
      state,
      kin,
      arwing,
      camera,
      orbitControls,
      sceneryList,
      canyonSceneryList,
      jungleSceneryList,
      speedLines,
      arenas,
    });
    onAfterInterpolate();
    loopStats.lastPrepCpuMs = performance.now() - prepStart;

    const subStart = performance.now();
    renderer.info.reset();
    postfx.render();
    loopStats.lastSubCpuMs = performance.now() - subStart;
    postfx.pollGpuQueries();

    if (getStateCaps(state.fsm.current).started) {
      loopStats.frameCount = frameCount;
      hud.updateHud(now, loopStats);
    }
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
    getStats: () => loopStats,
  };
}
