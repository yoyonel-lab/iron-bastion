import { FIXED_DT } from '../core/math.js';
import { applyInterpolatedTransforms } from '../gameplay/interpolation.js';

/**
 * Decoupled uncapped requestAnimationFrame loop ("Fix Your Timestep" 60Hz accumulator)
 * with CPU pass profiling and GPU timer query polling.
 */
export function createGameLoop({
  state,
  kin,
  arwing,
  camera,
  orbitControls,
  sceneryList,
  enemies,
  projectiles,
  rings,
  skyUniforms,
  oceanUniforms,
  renderer,
  postfx,
  sim,
  hud,
}) {
  const frameHistoryMs = [];
  let lastFrameTime = performance.now();
  let accumulator = 0;
  let frozenAlpha = 1.0;
  let liveShaderTime = 0;

  function flushResumeClock() {
    lastFrameTime = performance.now();
    accumulator = 0;
  }

  function animate(now) {
    requestAnimationFrame(animate);
    const realDt = Math.max(0.0001, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    frameHistoryMs.push(realDt * 1000);
    if (frameHistoryMs.length > 120) frameHistoryMs.shift();

    const simStart = performance.now();
    if (!state.simPaused) {
      accumulator += Math.min(realDt, 0.1);
      while (accumulator >= FIXED_DT) {
        sim.savePrevState();
        sim.stepPhysics(FIXED_DT);
        accumulator -= FIXED_DT;
      }
      frozenAlpha = accumulator / FIXED_DT;
    }
    const lastSimCpuMs = performance.now() - simStart;

    const prepStart = performance.now();
    liveShaderTime += Math.min(realDt, 0.05);
    skyUniforms.uTime.value = liveShaderTime;
    skyUniforms.uScrollZ.value = state.worldScrollZ;
    oceanUniforms.uTime.value = liveShaderTime;
    oceanUniforms.uScrollZ.value = state.worldScrollZ;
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
      enemies,
      projectiles,
      rings,
    });
    const lastPrepCpuMs = performance.now() - prepStart;

    const subStart = performance.now();
    renderer.info.reset();
    postfx.render();
    const lastSubCpuMs = performance.now() - subStart;
    postfx.pollGpuQueries();

    if (state.started) {
      hud.updateHud(now, { frameHistoryMs, lastSimCpuMs, lastPrepCpuMs, lastSubCpuMs });
    }
  }

  return {
    start: () => requestAnimationFrame(animate),
    flushResumeClock,
  };
}
