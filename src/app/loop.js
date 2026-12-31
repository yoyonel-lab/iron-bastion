// @ts-check
import { FIXED_DT, lerp } from '../core/math.js';
import { createAltitudeFrame, syncAltitudeFrame } from '../core/altitudeContract.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { getSessionCaps } from '../core/sessionFsm.js';
import { MS_PER_SEC } from '../core/time.js';
import {
  applyInterpolatedTransforms,
  applyPhotoRoll,
  restoreBossIngressVisuals,
  updateRollRefractionUniforms,
} from '../graphics/GraphicEngine.js';
import { advanceWaterSwellTime } from '../graphics/waterUniforms.js';
import { syncEnemyDamageVisuals as defaultSyncEnemyDamageVisuals } from '../entities/enemyDebris.js';
import { updateGRingAnimations as defaultUpdateGRingAnimations } from '../entities/scenery.js';

/** Ring buffer capacity for recent rendered frame durations (frames). */
const FRAME_CAP = 120;
/** Timing slack subtracted from `1000 / fpsCap` to avoid beating rAF jitter (ms). */
const FPS_CAP_EPSILON_MS = 1.5;
/** Maximum real-time delta clamped when polling inputs or advancing shader time (s). */
const MAX_STEP_DT_SEC = 0.05;
/** Maximum real-time delta fed into the fixed-step simulation accumulator (s). */
const MAX_ACCUMULATOR_DT_SEC = 0.1;
/** Fallback smoke brightness factor when `settings.smokeBrightness` is unset. */
const DEFAULT_SMOKE_BRIGHTNESS = 0.4;
/** Tolerance for detecting photo-mode camera signature changes (world units / deg / quat). */
const PHOTO_CAM_EPS = 1e-5;
/** Maximum frame gap treated as a valid frame-history delta while in photo orbit (ms). */
const PHOTO_DT_VALID_MAX_MS = 50;
/** Minimum idle interval before flushing resolved async GPU timer results to the F2 HUD (ms). */
const PHOTO_HUD_SYNC_INTERVAL_MS = 220;
const noop = () => {};

/**
 * @typedef {Object} GameLoopStats
 * @property {Float64Array} frameHistoryMs Circular buffer of raw frame delta durations (ms).
 * @property {number} frameCount Number of populated entries in `frameHistoryMs` (up to 120).
 * @property {number} renderCount Total `renderFrame` executions.
 * @property {number} skippedPausedFrames Frames skipped while paused/modal/secondary-stage suspended.
 * @property {number} pausedRenderRequests Coalesced one-shot render requests while suspended.
 * @property {number} lastSimCpuMs CPU duration of the most recent simulation step (ms).
 * @property {number} lastPrepCpuMs CPU duration of scene/uniform/matrix preparation (ms).
 * @property {number} lastSubCpuMs CPU duration of WebGL draw submission (ms).
 * @property {number} lastWorkCpuMs End-to-end main-thread rAF work duration independent of VSync sleep (ms).
 */

/**
 * @typedef {Object} GameLoopController
 * @property {() => void} start Starts the `requestAnimationFrame` loop and visibility listener.
 * @property {() => void} stop Cancels `requestAnimationFrame` and removes the visibility listener.
 * @property {() => void} flushResumeClock Resets frame clock and accumulator after pause/tab resume.
 * @property {(fn: (() => void) | null) => void} setTickInputHandler Registers pre-physics deterministic tick input callback.
 * @property {(fn: (() => void) | null) => void} setBeforePhysicsStep Registers hook invoked before each fixed physics tick.
 * @property {(fn: (() => void) | null) => void} setAfterPhysicsTick Registers hook invoked after each fixed physics tick.
 * @property {(ticks?: number, shouldRender?: boolean, forceStep?: boolean) => void} stepDeterministicFrame Advances N fixed 60 Hz ticks deterministically and optionally renders.
 * @property {() => boolean} requestPausedRender Requests a single coalesced render frame while suspended.
 * @property {() => void} renderCurrentFrame Renders the current simulation state immediately (`alpha = 1`).
 * @property {() => void} restoreBossIngress Restores boss root base X/Y coordinates and clears ingress visual flags.
 * @property {() => GameLoopStats} getStats Returns the live mutable loop performance statistics object.
 */

const resolveOceanMesh = (cfg, scene) =>
  cfg.oceanMesh ||
  cfg.env?.oceanMesh ||
  (cfg.oceanMat ? scene?.children?.find?.((ch) => ch?.isMesh && ch.material === cfg.oceanMat) || null : null);

/**
 * Creates the fixed-60 Hz simulation + variable-Hz interpolated WebGL2 render loop.
 * Pre-allocates reusable argument bags (`interpArgs`, `waterVfxArgs`, `staticShadowArgs`, etc.)
 * to maintain zero per-frame JS heap allocations in the hot `animate`/`renderFrame` path.
 *
 * @param {Record<string, any>} cfg World, graphics, simulation, HUD, and lifecycle hook callbacks.
 * @returns {GameLoopController} Game loop controller.
 */
export function createGameLoop(cfg) {
  const {
    state,
    kin,
    arwing,
    boss = null,
    canyonBoss = null,
    boaBoss = null,
    camera,
    orbitControls,
    scene = null,
    syncBakedAoSector = noop,
    prefetchNextSector = noop,
  } = cfg;
  const {
    sceneryList,
    canyonSceneryList = [],
    jungleSceneryList = [],
    extraSceneryLists = null,
    speedLines,
    arenas,
    sim,
    hud,
  } = cfg;
  const { skyUniforms, oceanUniforms, renderer, postfx, settings = null, sunLight = null, hemiLight = null } = cfg;
  const { waterVfx = null, ringCollectVfx = null, waterPenetration = null, waterReflections = null } = cfg;
  const {
    shipReflections = null,
    volumetricClouds = null,
    contactAo = null,
    staticShadows = null,
    precomputedGi = null,
  } = cfg;
  const { updateBiome = noop, pollInputs = noop, onPhysicsTick = noop, onAfterPhysics = noop } = cfg;
  const {
    onAfterInterpolate = noop,
    onPostRender = noop,
    onStagingHoldStep = noop,
    onEnterSector2 = noop,
    onFrameTelemetry = null,
    isPaused = () => false,
    isModalSuspended = () => false,
    isSecondaryActive = () => false,
  } = cfg;

  const frameHistoryMs = new Float64Array(FRAME_CAP);
  let frameHead = 0;
  let frameCount = 0;
  let renderMatrixFrameId = 0;
  let accumulator = 0;
  let frozenAlpha = 1.0;
  let liveShaderTime = 0;
  let lastFrameTime = performance.now();
  let lastRenderTimeMs = -Infinity;
  let pendingRenderDt = 0;
  let pendingRawDtMs = 0;
  /** @type {number | null} */
  let rafId = null;
  let running = false;
  /** @type {(() => void) | null} */
  let tickInputHandler = null;
  /** @type {(() => void) | null} */
  let beforePhysicsStep = null;
  /** @type {(() => void) | null} */
  let afterPhysicsTick = null;
  let pausedRenderRequested = false;
  let wasSecondaryActive = false;
  let wasSuspended = false;
  const photoCamSig = new Float64Array(12);
  const photoCamTmp = new Float64Array(12);
  let photoCamSigValid = false;
  let wasPhotoOrbit = false;
  let photoOrbitDirty = false;
  let photoHudNeedsRefresh = false;
  let lastPhotoHudSyncMs = -Infinity;
  const onOrbitChange = () => {
    photoOrbitDirty = true;
  };
  let lastPrefetchedForLevel = 0;
  let s3WarmupScheduled = false;

  /** @type {GameLoopStats} */
  const loopStats = {
    frameHistoryMs,
    frameCount: 0,
    renderCount: 0,
    skippedPausedFrames: 0,
    pausedRenderRequests: 0,
    lastSimCpuMs: 0,
    lastPrepCpuMs: 0,
    lastSubCpuMs: 0,
    lastWorkCpuMs: 0,
  };
  let effAlpha = 1.0;
  let effShaderTime = 0;
  let effRenderDt = FIXED_DT;
  let effNowMs = 0;
  let envScrollZ = 0;
  let envBiomeMix = 0;
  let envJungleMix = 0;
  let envCam = null;
  let envForceSync = false;
  const altitudeFrame = createAltitudeFrame();
  if (state && typeof state === 'object') state.altitudeFrame = altitudeFrame;
  const resolveActiveScenery = () =>
    extraSceneryLists?.[state.level]?.length
      ? extraSceneryLists[state.level]
      : state.level === 3 && jungleSceneryList?.length
        ? jungleSceneryList
        : state.level === 2 && canyonSceneryList?.length
          ? canyonSceneryList
          : sceneryList;
  /** @type {Record<string, any>} */
  const interpArgs = {
    alpha: 1.0,
    liveTime: 0,
    state,
    altitudeFrame,
    kin,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    camera,
    renderCamera: camera,
    orbitControls,
    skipOrbitUpdate: false,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    extraSceneryLists,
    oceanMesh: resolveOceanMesh(cfg, scene),
    speedLines,
    arenas,
    ringCollectVfx,
    renderDt: FIXED_DT,
    preset: settings?.preset || 'HIGH',
    smokeBrightness: settings?.smokeBrightness ?? DEFAULT_SMOKE_BRIGHTNESS,
    smokeOpacity: settings?.smokeOpacity ?? 1.0,
    syncEnemyDamageVisuals: cfg.syncEnemyDamageVisuals ?? defaultSyncEnemyDamageVisuals,
    updateGRingAnimations: cfg.updateGRingAnimations ?? defaultUpdateGRingAnimations,
  };
  const waterVfxArgs = { dt: FIXED_DT, state, altitudeFrame, arwing, arenas, renderScrollZ: 0 };
  const waterPenArgs = {
    dt: FIXED_DT,
    state,
    altitudeFrame,
    arwing,
    arenas,
    renderScrollZ: 0,
    waterVfx,
    matrixFrameId: 0,
  };
  const contactAoArgs = { arwing, arenas, state, altitudeFrame, shadowsEnabled: false };
  /** @type {Record<string, any>} */
  const staticShadowArgs = {
    state,
    altitudeFrame,
    boss,
    canyonBoss,
    boaBoss,
    alpha: 1.0,
    dtSec: 0,
    forceBake: false,
  };
  const precomputedGiArgs = { state, altitudeFrame, alpha: 1.0 };
  /** @type {Record<string, any>} */
  const waterReflArgs = {
    camera,
    state,
    altitudeFrame,
    arwing,
    arenas,
    boss,
    canyonBoss,
    boaBoss,
    sunLight,
    hemiLight,
    matrixFrameId: 0,
    forceRender: false,
    forceFull: false,
  };
  /** @type {Record<string, any>} */
  const cloudArgs = {
    time: 0,
    scrollZ: 0,
    biomeMix: 0,
    jungleMix: 0,
    camera: null,
    sunDiscScale: 1.0,
  };
  const sunFlareArgs = { dt: FIXED_DT, biomeMix: 0, jungleMix: 0 };

  function flushResumeClock() {
    lastFrameTime = performance.now();
    lastRenderTimeMs = -Infinity;
    pendingRenderDt = pendingRawDtMs = accumulator = 0;
  }

  function resolveLoopBoss(lvl) {
    if (lvl === 1) return boss;
    if (lvl === 2) return canyonBoss;
    if (lvl === 3) return boaBoss;
    for (const b of [boss, canyonBoss, boaBoss]) if (b?.root?.visible) return b;
    return null;
  }

  function syncActiveBossMatrices() {
    if (typeof sim.syncActiveBossMatrices === 'function') return sim.syncActiveBossMatrices();
    const activeBoss = resolveLoopBoss(state.level);
    if (activeBoss?.root?.visible) activeBoss.root.updateMatrixWorld(true);
  }

  function applyInterp(alpha, liveTime, activeCamera, dt) {
    interpArgs.alpha = alpha;
    interpArgs.liveTime = liveTime;
    interpArgs.renderCamera = activeCamera;
    interpArgs.renderDt = dt;
    interpArgs.preset = settings?.preset || 'HIGH';
    interpArgs.smokeBrightness = settings?.smokeBrightness ?? DEFAULT_SMOKE_BRIGHTNESS;
    interpArgs.smokeOpacity = settings?.smokeOpacity ?? 1.0;
    applyInterpolatedTransforms(interpArgs);
  }

  function updateWaterAndFlare(dt, scrollZ, biomeMix, jungleMix, withMatrixId) {
    if (waterVfx?.update) {
      waterVfxArgs.dt = dt;
      waterVfxArgs.renderScrollZ = scrollZ;
      waterVfx.update(waterVfxArgs);
    }
    if (waterPenetration?.update) {
      waterPenArgs.dt = dt;
      waterPenArgs.renderScrollZ = scrollZ;
      waterPenArgs.matrixFrameId = withMatrixId ? renderMatrixFrameId : 0;
      waterPenetration.update(waterPenArgs);
    }
    if (postfx.updateSunFlare) {
      sunFlareArgs.dt = dt;
      sunFlareArgs.biomeMix = biomeMix;
      sunFlareArgs.jungleMix = jungleMix;
      postfx.updateSunFlare(sunFlareArgs);
    }
  }

  const syncHud = (ms) => {
    if (getStateCaps(state.fsm.current).started && !state.attractMode) {
      loopStats.frameCount = frameCount;
      hud.updateHud(ms, loopStats);
    }
  };

  function stepFixedVisualsForTick() {
    const t = state.simTime || 0;
    syncAltitudeFrame(altitudeFrame, state, resolveActiveScenery(), 1.0);
    advanceWaterSwellTime(FIXED_DT, settings);
    applyInterp(1.0, t, postfx.getCamera?.() || camera, FIXED_DT);
    updateWaterAndFlare(FIXED_DT, state.worldScrollZ || 0, state.biomeMix || 0, state.jungleMix || 0, false);
    syncHud(t * MS_PER_SEC);
  }

  const onVisibilityChange = () => document.visibilityState === 'visible' && flushResumeClock();
  const isSimFrozen = () =>
    Boolean(
      (state.session && getSessionCaps(state.session.current).simClock === 'FROZEN') ||
      getStateCaps(state.fsm.current).simFrozen ||
      state.debugClockPaused ||
      state.userPaused ||
      state.stagingHold ||
      isPaused()
    );

  function executeSingleTick(alwaysAfterPhysics) {
    restoreBossIngressVisuals(boss, canyonBoss, boaBoss);
    tickInputHandler?.();
    beforePhysicsStep?.();
    syncActiveBossMatrices();
    sim.savePrevState();
    sim.stepPhysics(FIXED_DT);
    onPhysicsTick();
    if (alwaysAfterPhysics || state.fixedVisualStep) onAfterPhysics(FIXED_DT);
    if (state.fixedVisualStep) stepFixedVisualsForTick();
    afterPhysicsTick?.();
  }

  function stepSimulation(realDt) {
    const simStart = performance.now();
    pollInputs(Math.min(realDt, MAX_STEP_DT_SEC));
    const userPaused = Boolean(state.userPaused || isPaused());
    if (!isSimFrozen()) {
      accumulator += Math.min(realDt, MAX_ACCUMULATOR_DT_SEC) * (state.debugSpeedMul ?? 1) * (state.fxTs ?? 1);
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

  function updateEnvSystems() {
    if (contactAo?.update) {
      contactAo.update(contactAoArgs);
    }
    if (staticShadows?.update) {
      staticShadowArgs.alpha = effAlpha;
      staticShadowArgs.dtSec = effRenderDt;
      staticShadowArgs.forceBake = envForceSync;
      staticShadowArgs.camera = envCam;
      staticShadows.update(staticShadowArgs);
    }
    if (precomputedGi?.update) {
      precomputedGiArgs.alpha = effAlpha;
      precomputedGi.update(precomputedGiArgs);
    }
    if (volumetricClouds?.update) {
      cloudArgs.time = effShaderTime;
      cloudArgs.scrollZ = envScrollZ;
      cloudArgs.biomeMix = envBiomeMix;
      cloudArgs.jungleMix = envJungleMix;
      cloudArgs.camera = envCam;
      cloudArgs.sunDiscScale = skyUniforms?.uSunDiscScale?.value ?? 1.0;
      volumetricClouds.update(cloudArgs);
    }
    let waterRendered = false;
    if (waterReflections?.update) {
      waterReflArgs.camera = envCam;
      waterReflArgs.matrixFrameId = renderMatrixFrameId;
      waterReflArgs.forceRender = envForceSync;
      waterRendered = Boolean(waterReflections.update(waterReflArgs));
      waterReflArgs.forceRender = false;
    }
    if (shipReflections?.update) {
      waterReflArgs.matrixFrameId = renderMatrixFrameId;
      waterReflArgs.forceFull = envForceSync;
      waterReflArgs.deferForWaterPass = waterRendered;
      waterReflArgs.waterInterval = waterReflections?.getInterval?.() ?? 0;
      shipReflections.update(waterReflArgs);
      waterReflArgs.forceFull = waterReflArgs.deferForWaterPass = false;
      waterReflArgs.waterInterval = 0;
    }
  }

  const bossRoots = [boss?.root, canyonBoss?.root, boaBoss?.root];
  function renderSceneOnce() {
    const prevAuto = scene?.matrixWorldAutoUpdate;
    let freezeMask = 0;
    for (let i = 0; i < 3; i++) {
      const r = bossRoots[i];
      if (r && !r.visible && r.matrixWorldAutoUpdate !== false) {
        r.matrixWorldAutoUpdate = false;
        freezeMask |= 1 << i;
      }
    }
    try {
      scene?.updateMatrixWorld?.(false);
      if (scene) scene.matrixWorldAutoUpdate = false;
      postfx.render();
      onPostRender(renderer);
    } finally {
      for (let i = 0; i < 3; i++) if (freezeMask & (1 << i)) bossRoots[i].matrixWorldAutoUpdate = true;
      if (scene) scene.matrixWorldAutoUpdate = prevAuto;
    }
  }

  function renderFrame(
    alpha,
    shaderTime,
    nowMs,
    renderDt = FIXED_DT,
    rawDtMs = renderDt * MS_PER_SEC,
    forceSync = false
  ) {
    const prepStart = performance.now();
    loopStats.renderCount++;
    const fixed = state.fixedVisualStep;
    const t = state.simTime || 0;
    effAlpha = fixed ? 1.0 : alpha;
    effShaderTime = fixed ? t : shaderTime;
    effRenderDt = fixed ? 0 : renderDt;
    effNowMs = fixed ? t * MS_PER_SEC : nowMs;
    const renderScrollZ = lerp(state.prevWorldScrollZ ?? state.worldScrollZ, state.worldScrollZ, effAlpha);
    syncAltitudeFrame(altitudeFrame, state, resolveActiveScenery(), effAlpha);
    const biomeMix = state.biomeMix || 0;
    const jungleMix = state.jungleMix || 0;
    advanceWaterSwellTime(effRenderDt, settings);
    skyUniforms.uTime.value = oceanUniforms.uTime.value = effShaderTime;
    skyUniforms.uScrollZ.value = oceanUniforms.uScrollZ.value = renderScrollZ;
    updateBiome(biomeMix, jungleMix, altitudeFrame, state.fsm?.activePhase || 1, state.activeBiome || null);
    syncBakedAoSector(state.level || 1, forceSync || fixed, effRenderDt);
    onStagingHoldStep?.(performance.now());
    if ((state.level === 2 || state.level === 3) && !state.attractMode && !fixed && !s3WarmupScheduled) {
      s3WarmupScheduled = true;
      onEnterSector2?.();
    }
    if (
      state.fsm?.current === GAME_STATE.BOSS_DEFEATED &&
      !state.attractMode &&
      (state.level === 1 || state.level === 2) &&
      lastPrefetchedForLevel !== state.level + 1
    ) {
      lastPrefetchedForLevel = state.level + 1;
      prefetchNextSector(state.level + 1);
    }
    const cinematicPass = postfx.getCinematicPass();
    if (cinematicPass) cinematicPass.uniforms.uTime.value = effShaderTime;
    const activeCamera = postfx.getCamera?.() || camera;
    applyInterp(effAlpha, effShaderTime, activeCamera, effRenderDt);
    syncRenderMatrices(activeCamera);
    updateWaterAndFlare(effRenderDt, renderScrollZ, biomeMix, jungleMix, true);
    envScrollZ = renderScrollZ;
    envBiomeMix = biomeMix;
    envJungleMix = jungleMix;
    envCam = activeCamera;
    envForceSync = forceSync;
    if (postfx.timeGpuPass) postfx.timeGpuPass('offscreen', updateEnvSystems);
    else updateEnvSystems();
    onAfterInterpolate(renderScrollZ);
    updateRollRefractionUniforms(cinematicPass, arwing, activeCamera, state, renderMatrixFrameId);
    loopStats.lastPrepCpuMs = performance.now() - prepStart;

    const subStart = performance.now();
    renderer.info.reset();
    renderSceneOnce();
    loopStats.lastSubCpuMs = performance.now() - subStart;
    postfx.pollGpuQueries();
    onFrameTelemetry?.(rawDtMs, loopStats);
    syncHud(effNowMs);
  }

  function pushFrameMs(ms) {
    frameHistoryMs[frameHead] = ms;
    frameHead = (frameHead + 1) % FRAME_CAP;
    if (frameCount < FRAME_CAP) frameCount++;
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
    pushFrameMs(FIXED_DT * n * MS_PER_SEC);
    if (shouldRender)
      renderFrame(1.0, liveShaderTime, state.simTime * MS_PER_SEC, FIXED_DT * n, FIXED_DT * n * MS_PER_SEC, true);
    loopStats.lastWorkCpuMs = performance.now() - simStart;
  }

  function isPhotoOrbitState() {
    return getStateCaps(state.fsm?.current).cameraMode === 'PHOTO_ORBIT';
  }

  function isAnimatedNonCombatState() {
    const cur = state.fsm?.current;
    if (getStateCaps(cur).cameraMode === 'ENDED_AMBIENT') return true;
    return Boolean(state.attractMode && cur === GAME_STATE.TITLE);
  }

  function readPhotoCamSig(cam, out) {
    const pos = cam?.position;
    const tgt = orbitControls?.target;
    out[0] = pos?.x || 0;
    out[1] = pos?.y || 0;
    out[2] = pos?.z || 0;
    out[3] = tgt?.x || 0;
    out[4] = tgt?.y || 0;
    out[5] = tgt?.z || 0;
    out[6] = cam?.fov ?? 0;
    out[7] = state.photoRollDeg || 0;
    if (!orbitControls?.enabled) {
      const q = cam?.quaternion;
      out[8] = q?.x || 0;
      out[9] = q?.y || 0;
      out[10] = q?.z || 0;
      out[11] = q?.w ?? 1;
    } else {
      out[8] = 0;
      out[9] = 0;
      out[10] = 0;
      out[11] = 1;
    }
  }

  function hasPhotoCamChanged(cam) {
    if (!photoCamSigValid) return true;
    readPhotoCamSig(cam, photoCamTmp);
    for (let i = 0; i < 12; i++) {
      if (Math.abs(photoCamTmp[i] - photoCamSig[i]) > PHOTO_CAM_EPS) return true;
    }
    return false;
  }

  function pollIdleGpuQueries(now) {
    const gt = postfx.gpuTimesMs;
    const prevScene = gt?.scene;
    const prevGrade = gt?.grade;
    postfx.pollGpuQueries?.();
    if (gt && (gt.scene !== prevScene || gt.grade !== prevGrade)) photoHudNeedsRefresh = true;
    if (photoHudNeedsRefresh && now - lastPhotoHudSyncMs >= PHOTO_HUD_SYNC_INTERVAL_MS) {
      photoHudNeedsRefresh = false;
      lastPhotoHudSyncMs = now;
      syncHud(now);
    }
  }

  function isFpsCappedAt(now) {
    const fpsCap = Number.parseInt(settings?.fpsCap, 10) || 0;
    return fpsCap > 0 && now - lastRenderTimeMs < MS_PER_SEC / fpsCap - FPS_CAP_EPSILON_MS;
  }

  function stepPhotoOrbitSuspended(now, rafStart) {
    if (!wasPhotoOrbit) {
      wasPhotoOrbit = true;
      photoCamSigValid = false;
      photoOrbitDirty = true;
    }
    const orbitUpdated = Boolean(orbitControls?.enabled);
    if (orbitUpdated && orbitControls.update?.()) photoOrbitDirty = true;
    const activeCam = postfx.getCamera?.() || camera;
    const demand = pausedRenderRequested || photoOrbitDirty || hasPhotoCamChanged(activeCam);
    if (!demand) {
      if (orbitUpdated) applyPhotoRoll(camera, state);
      pollIdleGpuQueries(now);
      loopStats.skippedPausedFrames++;
      return true;
    }
    if (!pausedRenderRequested && photoCamSigValid && isFpsCappedAt(now)) {
      if (orbitUpdated) applyPhotoRoll(camera, state);
      return true;
    }
    const forceSync = Boolean(pausedRenderRequested || !photoCamSigValid);
    pausedRenderRequested = false;
    photoOrbitDirty = false;
    const hasPrev =
      Number.isFinite(lastRenderTimeMs) && lastRenderTimeMs > 0 && now - lastRenderTimeMs <= PHOTO_DT_VALID_MAX_MS;
    const rawDtMs = hasPrev ? Math.max(0, now - lastRenderTimeMs) : FIXED_DT * MS_PER_SEC;
    if (hasPrev) pushFrameMs(rawDtMs);
    lastRenderTimeMs = now;
    lastPhotoHudSyncMs = now;
    liveShaderTime = state.simTime || liveShaderTime;
    interpArgs.skipOrbitUpdate = orbitUpdated;
    try {
      renderFrame(frozenAlpha, liveShaderTime, now, 0, rawDtMs, forceSync);
    } finally {
      interpArgs.skipOrbitUpdate = false;
    }
    loopStats.lastWorkCpuMs = performance.now() - rafStart;
    readPhotoCamSig(postfx.getCamera?.() || camera, photoCamSig);
    photoCamSigValid = true;
    return true;
  }

  function shouldSuspendRender() {
    if (isModalSuspended() || isPhotoOrbitState()) return true;
    if (!isPaused() && !state.userPaused) return false;
    return !isAnimatedNonCombatState();
  }

  function tryStepSuspendedTick(now, rafStart) {
    const secondary = Boolean(isSecondaryActive());
    if (wasSecondaryActive && !secondary) pausedRenderRequested = true;
    wasSecondaryActive = secondary;
    const photoOrbit = isPhotoOrbitState();
    if (!photoOrbit) {
      wasPhotoOrbit = false;
      photoCamSigValid = false;
      photoOrbitDirty = false;
    }
    const suspended = secondary || shouldSuspendRender();
    if (!suspended) {
      if (wasSuspended) {
        lastRenderTimeMs = -Infinity;
        pendingRenderDt = pendingRawDtMs = 0;
        photoHudNeedsRefresh = false;
      }
      wasSuspended = false;
      pausedRenderRequested = false;
      return false;
    }
    wasSuspended = true;
    pendingRenderDt = pendingRawDtMs = 0;
    if (!secondary && photoOrbit && !isModalSuspended()) return stepPhotoOrbitSuspended(now, rafStart);
    if (secondary || !pausedRenderRequested) {
      if (!secondary) pollIdleGpuQueries(now);
      loopStats.skippedPausedFrames++;
      return true;
    }
    pausedRenderRequested = false;
    lastRenderTimeMs = now;
    lastPhotoHudSyncMs = now;
    liveShaderTime = state.simTime || liveShaderTime;
    renderFrame(frozenAlpha, liveShaderTime, now, 0, 0, true);
    loopStats.lastWorkCpuMs = performance.now() - rafStart;
    if (photoOrbit) {
      readPhotoCamSig(postfx.getCamera?.() || camera, photoCamSig);
      photoCamSigValid = true;
    }
    return true;
  }

  function requestPausedRender() {
    if (!running) return false;
    loopStats.pausedRenderRequests++;
    pausedRenderRequested = true;
    return true;
  }

  function animate(now) {
    if (!running) return;
    const rafStart = performance.now();
    rafId = requestAnimationFrame(animate);
    const realDt = Math.max(0.0001, (now - lastFrameTime) / MS_PER_SEC);
    lastFrameTime = now;
    stepSimulation(realDt);
    if (tryStepSuspendedTick(now, rafStart)) return;
    const stepDt = state.userPaused || isPaused() ? 0 : Math.min(realDt, MAX_STEP_DT_SEC) * (state.fxTs ?? 1);
    liveShaderTime += stepDt;
    const fpsCap = Number.parseInt(settings?.fpsCap, 10) || 0;
    pendingRenderDt += stepDt;
    pendingRawDtMs += realDt * MS_PER_SEC;
    if (fpsCap > 0 && now - lastRenderTimeMs < MS_PER_SEC / fpsCap - FPS_CAP_EPSILON_MS) return;
    lastRenderTimeMs = now;
    const dtStep = Math.min(pendingRenderDt, MAX_STEP_DT_SEC);
    const rawMs = pendingRawDtMs;
    pendingRenderDt = pendingRawDtMs = 0;
    pushFrameMs(rawMs);
    renderFrame(frozenAlpha, liveShaderTime, now, dtStep, rawMs);
    loopStats.lastWorkCpuMs = performance.now() - rafStart;
  }

  const toggleVis = (add) =>
    typeof document !== 'undefined' &&
    document[add ? 'addEventListener' : 'removeEventListener']?.('visibilitychange', onVisibilityChange);

  return {
    start: () => {
      if (running) return;
      running = true;
      flushResumeClock();
      toggleVis(true);
      orbitControls?.addEventListener?.('change', onOrbitChange);
      rafId = requestAnimationFrame(animate);
    },
    stop: () => {
      running = false;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
      orbitControls?.removeEventListener?.('change', onOrbitChange);
      toggleVis(false);
    },
    flushResumeClock,
    setTickInputHandler: (fn) => (tickInputHandler = typeof fn === 'function' ? fn : null),
    setBeforePhysicsStep: (fn) => (beforePhysicsStep = typeof fn === 'function' ? fn : null),
    setAfterPhysicsTick: (fn) => (afterPhysicsTick = typeof fn === 'function' ? fn : null),
    stepDeterministicFrame,
    requestPausedRender,
    renderCurrentFrame: () => (
      (liveShaderTime = state.simTime || liveShaderTime),
      renderFrame(1.0, liveShaderTime, performance.now(), 0, 0, true)
    ),
    restoreBossIngress: () => restoreBossIngressVisuals(boss, canyonBoss, boaBoss),
    getStats: () => loopStats,
  };
}
