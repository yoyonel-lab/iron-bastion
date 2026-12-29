// @ts-check
/**
 * Orchestrates static corridor/arena depth shadow baking, periodic Z-scroll anchor tracking,
 * dynamic boss/hero-focus shadow passes, pre-baked R8 water soft shadows, and runtime tuning.
 *
 * @module graphics/staticShadows
 */

import * as THREE from 'three';
import { estimateRenderTargetBytes } from './vramEstimate.js';
import { SUN_DIR, clamp, lerp } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { createAltitudeFrame, resolveAltitudeFrame, syncAltitudeFrame } from '../core/altitudeContract.js';
import { createBossShadowPass } from './bossShadows.js';
import { createWaterSoftShadowManager } from './waterSoftShadows.js';
import { recordWarmupEvent } from '../core/warmupTelemetry.js';
import {
  STATIC_SHADOW_SPEC,
  SHADOW_ELEVATION_RAD,
  computeShadowSunDirection,
  SHARED_STATIC_SHADOW_UNIFORMS,
  resolveStaticShadowSpec,
  syncStaticShadowUniforms,
  createShadowDepthMat,
  createFallbackShadowDepthTexture,
  createShadowRenderTarget,
} from './staticShadowShader.js';
import {
  buildCorridorLightBasis,
  fitOrientedArenaOrthoCamera,
  fitCorridorOrthoCamera,
  buildMergedShadowGeometry,
  readSlotZ,
  isSafeAnchor,
  buildSectorShadowRecord,
  collectArenaTightWorldBoxes,
  collectPeriodicTightBounds,
  populateBatchInstances,
  resolveLowerBasinBucket,
  resolveClearedBucket,
  computeHeroSpatialFade,
  pickHeroFocusTarget,
} from './staticShadowGeometry.js';

/** Re-exported static shadow shader constants, uniforms, GLSL snippets, and quality resolvers. */
export {
  CORRIDOR_SHADOW_MIN_Z,
  CORRIDOR_SHADOW_MAX_Z,
  CORRIDOR_SHADOW_SPAN,
  STATIC_SHADOW_SPEC,
  evalDirectSunVisibility,
  computeShadowSunDirection,
  SHARED_STATIC_SHADOW_UNIFORMS,
  bindStaticShadowUniforms,
  STATIC_SHADOW_FRAG_PARS,
  resolveStaticShadowSpec,
  syncStaticShadowUniforms,
} from './staticShadowShader.js';

/** Re-exported static shadow geometry, OBB fitting, and hero-focus selection helpers. */
export {
  HERO_FOCUS_KINDS,
  scoreHeroFocusCandidate,
  buildCorridorLightBasis,
  wrapCorridorZ,
  fitOrientedArenaOrthoCamera,
  fitCorridorOrthoCamera,
  buildMergedShadowGeometry,
  pickPhaseAnchorPair,
} from './staticShadowGeometry.js';

const S3_PLATEAU_Y = CORRIDOR_BOUNDS.plateauY;
const MIN_SUN_ELEVATION_DEG = 8;
const MAX_SUN_ELEVATION_DEG = 70;
const WATERFALL_EDGE_BAND_M = 2.2;
const U = SHARED_STATIC_SHADOW_UNIFORMS;
const _localAltFrame = /* @__PURE__ */ createAltitudeFrame();
const readSlotAxis = (slot, axis, alpha) =>
  !slot
    ? 0
    : slot.prevPos && slot.currPos
      ? lerp(slot.prevPos[axis], slot.currPos[axis], alpha)
      : (slot.currPos?.[axis] ?? slot.mesh?.position?.[axis] ?? 0);

const ZERO_STATS =
  'bakesTotal lastBakeMs lastBakeDrawCalls lastBakeInstances lastBakeTriangles texelU texelV scrollDeltaZ activeLevel activePhase frameDrawCalls frameTriangles frameObjects vramKB bossShadowDrawCalls bossShadowTriangles bossShadowObjects bossShadowMs'.split(
    ' '
  );

/**
 * Creates the static, hero-focus, boss, and water soft-shadow orchestrator.
 *
 * @param {any} renderer - Three.js WebGLRenderer (or headless mock).
 * @param {(import('../core/types.js').Settings & Record<string, any>) | null} settings - Active user settings.
 * @param {{ gpuManager?: any, waterShadowLoader?: ((url: string) => Promise<THREE.Texture | null>) | { load: Function } | null }} [opts={}] - GPU manager and optional water shadow loader.
 * @returns {{
 *   registerSectorCasters: (opts: { level: number, sceneryList: any, extraStaticMeshes?: any[], skipMaterials?: Set<THREE.Material> | null }) => { batches: number, extras: number },
 *   syncSettings: (cfg?: any) => void,
 *   setDebug: (en: boolean) => any,
 *   setDeferredBake: (f?: number) => void,
 *   invalidate: () => void,
 *   resetState: () => void,
 *   setTuning: (p?: { normalOffset?: number | null, depthBias?: number | null, pcfRadiusMul?: number, pcf?: number | null, sunElevationDeg?: number }) => void,
 *   resetTuning: () => void,
 *   getTuning: () => { normalOffset: number, depthBias: number, pcfRadiusMul: number, sunElevationDeg: number },
 *   update: (args: { state: any, boss?: any, canyonBoss?: any, boaBoss?: any, camera?: THREE.PerspectiveCamera | null, alpha?: number, dtSec?: number, forceBake?: boolean }) => boolean,
 *   dispose: () => void,
 *   prewarmWaterSoftShadow: (level: number) => boolean,
 *   whenWaterSoftShadowReady: () => Promise<boolean>,
 *   setSunDirectionOverride: (sunDirTuple?: number[] | null) => boolean,
 *   setWaterSoftShadowEnabled: (en: boolean) => void,
 *   getStats: () => Record<string, any>,
 *   getDebugState: () => Record<string, any>,
 * }} Static shadow system controller.
 */
export function createStaticShadowSystem(
  renderer,
  settings,
  { gpuManager = null, waterShadowLoader = null } = {}
) {
  const shadowSunDir = computeShadowSunDirection(SUN_DIR, SHADOW_ELEVATION_RAD);
  U.uStaticShadowSunDir.value.copy(shadowSunDir);
  const basis = buildCorridorLightBasis(shadowSunDir);
  /** @type {THREE.Vector3 | null} */
  let customSunDir = null;
  const _sunTmp = new THREE.Vector3();
  const depthMat = createShadowDepthMat();
  const shadowScene = Object.assign(new THREE.Scene(), {
    overrideMaterial: depthMat,
    matrixWorldAutoUpdate: false,
  });
  const shadowCamera = new THREE.OrthographicCamera(-50, 50, 150, -150, 1, 300);
  const fallbackTex = createFallbackShadowDepthTexture(renderer);
  U.uStaticShadowMap.value = U.uBossShadowMap.value = fallbackTex;
  const bpCfg = {
    renderer,
    depthMat,
    basis,
    fallbackTex,
    uniforms: U,
    createRenderTarget: (w, h, d24) => createShadowRenderTarget(w, h, d24, renderer),
    buildMergedGeometry: buildMergedShadowGeometry,
  };
  const bossPass = createBossShadowPass(bpCfg);
  const urlWaterSoftOff = /(?:^|[?&])waterSoftShadow=0(?:&|$)/.test(globalThis.location?.search || '');
  const waterSoft = createWaterSoftShadowManager({
    gpuManager,
    loader: waterShadowLoader,
    enabled: !urlWaterSoftOff && settings?.waterSoftShadow !== false,
  });
  let lastWaterUpdateMs = 0;

  const sectorRecords = new Map();
  let [renderTarget, activeSpec, bakedKey] = [null, resolveStaticShadowSpec(settings), null];
  let [bakedLevel, bakedAnchorZ, bakedAnchorAltZ, deferredBakeFrames, bakedPeriodic] = [0, 0, 0, 0, false];
  const tuning = {
    normalOffset: null,
    depthBias: null,
    pcfRadiusMul: 1,
    pcfOverride: null,
    sunElevationDeg: /** @type {number} */ (STATIC_SHADOW_SPEC.elevationDeg),
  };
  /** @type {Record<string, any>} */
  const stats = Object.fromEntries(ZERO_STATS.map((k) => [k, 0]));
  const syncSpecStats = (sp) =>
    Object.assign(stats, {
      enabled: sp.enabled,
      width: sp.width,
      height: sp.height,
      depth24: sp.depth24,
      pcf: sp.pcf,
      bossShadowMapSize: sp.bossMapSize,
    });
  syncSpecStats(activeSpec);
  // waterfallFade: deprecated constant (1.0) — S3 uses real 3D multi-elevation continuity instead of blackout fade
  Object.assign(stats, { lastBakeMode: 'none', waterfallFade: 1, bossShadowActive: false });

  const disposeRt = () => {
    renderTarget?.depthTexture?.dispose?.();
    renderTarget?.dispose?.();
    renderTarget = null;
  };
  function ensureRenderTarget(spec) {
    if (!spec.enabled) return (U.uStaticShadowMap.value = fallbackTex);
    const sameD24 = (renderTarget?.depthTexture?.type === THREE.UnsignedIntType) === Boolean(spec.depth24);
    if (!renderTarget || renderTarget.width !== spec.width || renderTarget.height !== spec.height || !sameD24) {
      disposeRt();
      renderTarget = createShadowRenderTarget(spec.width, spec.height, spec.depth24, renderer);
      bakedKey = null;
    }
    U.uStaticShadowMap.value = renderTarget.depthTexture;
    U.uStaticShadowTexelSize.value.set(1 / spec.width, 1 / spec.height);
  }
  ensureRenderTarget(activeSpec);
  syncStaticShadowUniforms(settings, false);

  const onContextRestored = () => {
    disposeRt();
    bakedKey = null;
    bossPass.syncSize(0);
    ensureRenderTarget(activeSpec);
    waterSoft.reloadActive();
  };
  const domEl = renderer?.domElement;
  domEl?.addEventListener?.('webglcontextrestored', onContextRestored);

  const clearScene = () => {
    while (shadowScene.children.length) shadowScene.remove(shadowScene.children[shadowScene.children.length - 1]);
  };
  function executeBake(rec, { periodic, floorBounds, plateauY, arenaSettled, isScrolling, alpha }) {
    if (!renderTarget) return;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    clearScene();
    let [dc, instC, triC] = [0, 0, 0];
    for (const b of rec.batches) {
      const n = populateBatchInstances(b, periodic, alpha);
      if (n > 0) {
        shadowScene.add(b.inst);
        [dc, instC, triC] = [dc + 1, instC + n, triC + n * (b.triCount || 0)];
      }
    }
    for (const ex of rec.extras) {
      const scrollOk = ex.includeWhenScrolling && isScrolling && (ex.root.position?.z ?? -9999) >= ex.scrollMinZ;
      if (
        !(ex.mesh.visible = Boolean(ex.sourceVisibility?.visible) && (!ex.phase2Only || arenaSettled || scrollOk))
      )
        continue;
      ex.root.updateMatrixWorld(true);
      ex.mesh.matrixAutoUpdate = false;
      ex.mesh.matrix.copy(ex.root.matrixWorld);
      ex.mesh.matrixWorld.copy(ex.root.matrixWorld);
      shadowScene.add(ex.mesh);
      [dc, instC, triC] = [dc + 1, instC + 1, triC + (ex.triCount || 0)];
    }
    const fit = periodic
      ? fitCorridorOrthoCamera(
          shadowCamera,
          basis,
          collectPeriodicTightBounds(rec, floorBounds || plateauY, renderTarget, rec.level)
        )
      : fitOrientedArenaOrthoCamera(shadowCamera, basis, collectArenaTightWorldBoxes(rec, plateauY), {
          mapWidth: renderTarget.width,
          mapHeight: renderTarget.height,
          floorY: plateauY,
        });
    U.uStaticShadowMatrix.value.multiplyMatrices(shadowCamera.projectionMatrix, shadowCamera.matrixWorldInverse);
    const maxTexel = Math.max(fit.texelU, fit.texelV);
    const nOff = tuning.normalOffset ?? clamp(maxTexel * 0.72, 0.08, 0.24);
    const depthBiasM = activeSpec.depth24 ? 0.1 : 0.16;
    const dBias = tuning.depthBias ?? clamp(depthBiasM / Math.max(20, shadowCamera.far), 0.00022, 0.0012);
    U.uStaticShadowBias.value.set(nOff, dBias);
    const [prevT, prevAC, prevSc] = [
      renderer.getRenderTarget?.() ?? null,
      renderer.autoClear,
      renderer.getScissorTest?.() ?? false,
    ];
    try {
      renderer.autoClear = false;
      renderer.setScissorTest?.(false);
      renderer.setRenderTarget?.(renderTarget);
      renderer.clear?.(false, true, false);
      renderer.render?.(shadowScene, shadowCamera);
    } finally {
      renderer.setRenderTarget?.(prevT);
      renderer.setScissorTest?.(prevSc);
      renderer.autoClear = prevAC;
    }
    bakedAnchorZ = readSlotZ(rec.anchorSlot, alpha);
    bakedAnchorAltZ = readSlotZ(rec.anchorSlotAlt, alpha);
    [bakedPeriodic, bakedLevel] = [periodic, rec.level];
    const t1 = typeof performance !== 'undefined' ? performance.now() : 0;
    const ms = t1 - t0;
    Object.assign(stats, {
      bakesTotal: stats.bakesTotal + 1,
      lastBakeMs: ms,
      lastBakeDrawCalls: dc,
      lastBakeInstances: instC,
      lastBakeTriangles: triC,
      texelU: fit.texelU,
      texelV: fit.texelV,
      lastBakeMode: periodic ? 'periodic-355m' : 'arena-oneshot',
    });
    recordWarmupEvent('staticShadows', 'bake', t0, t1, {
      level: rec.level,
      mode: stats.lastBakeMode,
      drawCalls: dc,
      triangles: triC,
      instances: instC,
    });
  }
  function applyLightBasis(nextSun) {
    shadowSunDir.copy(nextSun);
    U.uStaticShadowSunDir.value.copy(nextSun);
    const nb = buildCorridorLightBasis(nextSun);
    basis.uRight.copy(nb.uRight);
    basis.vUp.copy(nb.vUp);
    basis.zBack.copy(nb.zBack);
    bakedKey = null;
  }
  function applySunElevation(deg) {
    const cDeg = clamp(
      Number(deg) || STATIC_SHADOW_SPEC.elevationDeg,
      MIN_SUN_ELEVATION_DEG,
      MAX_SUN_ELEVATION_DEG
    );
    if (Math.abs(cDeg - tuning.sunElevationDeg) < 0.01) return;
    tuning.sunElevationDeg = cDeg;
    customSunDir = null;
    applyLightBasis(computeShadowSunDirection(SUN_DIR, (cDeg * Math.PI) / 180));
  }
  function setSunDirectionOverride(sunDirTuple = null) {
    if (!Array.isArray(sunDirTuple) || sunDirTuple.length !== 3) {
      if (!customSunDir) return false;
      customSunDir = null;
      applyLightBasis(computeShadowSunDirection(SUN_DIR, (tuning.sunElevationDeg * Math.PI) / 180));
      return true;
    }
    const sx = Number(sunDirTuple[0]) || 0;
    const sy = Number(sunDirTuple[1]) || 0;
    const sz = Number(sunDirTuple[2]) || 0;
    if (sx * sx + sy * sy + sz * sz <= 1e-6) return false;
    _sunTmp.set(sx, Math.max(0.12, sy), sz).normalize();
    if (_sunTmp.dot(SUN_DIR) >= 0.9995) {
      if (!customSunDir) return false;
      customSunDir = null;
      applyLightBasis(computeShadowSunDirection(SUN_DIR, (tuning.sunElevationDeg * Math.PI) / 180));
      return true;
    }
    if (customSunDir && customSunDir.dot(_sunTmp) >= 0.9999) return false;
    customSunDir = (customSunDir || new THREE.Vector3()).copy(_sunTmp);
    applyLightBasis(customSunDir);
    waterSoft.setEnabled(false);
    return true;
  }
  const rtBytes = (rt) => estimateRenderTargetBytes(rt).total;
  function recordBossStats(bRes, bakedNow = false) {
    const bRt = bossPass.getDebugState().renderTarget;
    const mainB = renderTarget && activeSpec.enabled ? rtBytes(renderTarget) : 0;
    const obj = bRes.objects || 0;
    Object.assign(stats, {
      bossShadowActive: Boolean(bRes.active),
      bossShadowDrawCalls: bRes.drawCalls,
      heroFocusActive: Boolean(bRes.heroFocus),
      heroFocusKind: bRes.heroFocus ? bRes.heroKind || 'hero' : '',
      heroFocusFade: bRes.heroFocus ? bRes.heroFade || 0 : 0,
      heroFocusTexelU: bRes.heroFocus ? bRes.heroTexelU || 0 : 0,
      heroFocusTexelV: bRes.heroFocus ? bRes.heroTexelV || 0 : 0,
      bossShadowTriangles: bRes.triangles,
      bossShadowObjects: obj,
      bossShadowMs: bRes.ms,
      bossShadowMapSize: bRes.mapSize,
      frameDrawCalls: (bakedNow ? stats.lastBakeDrawCalls : 0) + bRes.drawCalls,
      frameTriangles: (bakedNow ? stats.lastBakeTriangles : 0) + bRes.triangles,
      frameObjects: (bakedNow ? stats.lastBakeInstances : 0) + obj,
      vramKB: Math.round((mainB + rtBytes(bRt)) / 1024) + (waterSoft.getStats().vramKB || 0),
    });
  }
  const computeWaterScrollDeltaZ = (rec, alpha) =>
    !rec?.anchorSlot
      ? 0
      : isSafeAnchor(rec.anchorSlot) || !rec.anchorSlotAlt
        ? readSlotZ(rec.anchorSlot, alpha) - rec.canonicalAnchorZ
        : readSlotZ(rec.anchorSlotAlt, alpha) - rec.canonicalAnchorAltZ;
  const computeScrollDeltaZ = (rec, alpha) =>
    !bakedPeriodic || !rec.anchorSlot
      ? 0
      : isSafeAnchor(rec.anchorSlot) || !rec.anchorSlotAlt
        ? readSlotZ(rec.anchorSlot, alpha) - bakedAnchorZ
        : readSlotZ(rec.anchorSlotAlt, alpha) - bakedAnchorAltZ;
  function buildBakeKey(level, rec, isScrolling, arenaSettled, frame, fsmState, state, bVis) {
    const cleared = resolveClearedBucket(
      rec.sceneryList,
      isScrolling,
      fsmState,
      Boolean(state?.bossApproachActive)
    );
    const midFloorY =
      frame.maxFloorY > frame.minFloorY ? (frame.minFloorY + frame.maxFloorY) * 0.5 : S3_PLATEAU_Y * 0.5;
    const lowerB = resolveLowerBasinBucket(level, isScrolling, rec.sceneryList, midFloorY);
    const bd = rec.sceneryList?.bossBackdrop;
    const bdReady = bd?.visible && (!isScrolling || (bd.position?.z ?? -9999) >= -265) ? 1 : 0;
    const floorRangeKey = isScrolling
      ? `${Math.round(frame.minFloorY * 10)}_${Math.round(frame.maxFloorY * 10)}`
      : `${Math.round(frame.renderFloorY * 10)}`;
    return `${level}:${+isScrolling}:${+arenaSettled}:${floorRangeKey}:${cleared}:${lowerB}:${+(arenaSettled && Boolean(bVis))}:${bdReady}:${renderTarget?.width}x${renderTarget?.height}`;
  }
  function updateBossOrHeroPass(rec, cfg) {
    const {
      level,
      phase,
      bossApproachActive,
      isScrolling,
      frame,
      boss,
      canyonBoss,
      boaBoss,
      camera,
      alpha,
      forceBake,
    } = cfg;
    const canHero =
      phase === 1 &&
      !bossApproachActive &&
      isScrolling &&
      bakedPeriodic &&
      activeSpec.enabled &&
      settings?.heroFocusShadow !== false;
    const prevHero = bossPass.getHeroSlot();
    const allowFadeOut =
      !canHero && Boolean(prevHero) && activeSpec.enabled && settings?.heroFocusShadow !== false && !forceBake;
    const bRes = bossPass.update({
      enabled: activeSpec.enabled,
      mapSize: activeSpec.bossMapSize,
      level,
      isScrolling,
      boss,
      canyonBoss,
      boaBoss,
      plateauY: frame.renderFloorY,
      preserveHeroFocus: canHero || allowFadeOut,
    });
    const fadeOutPrev = () =>
      bossPass.fadeOutHeroFocus(
        readSlotZ(prevHero, alpha),
        readSlotAxis(prevHero, 'x', alpha),
        readSlotAxis(prevHero, 'y', alpha)
      );
    if (bRes.active) return bRes;
    if (!canHero) return allowFadeOut ? fadeOutPrev() : bRes;
    const hero = pickHeroFocusTarget(rec, camera, alpha, prevHero);
    if (!hero) return prevHero && !forceBake ? fadeOutPrev() : bossPass.deactivate();
    const spatialFade = computeHeroSpatialFade(hero.currentZ, hero.dist, hero.frustumWeight);
    if (spatialFade <= 0.005) return prevHero && !forceBake ? fadeOutPrev() : bossPass.deactivate();
    return bossPass.updateHeroFocus({
      enabled: true,
      mapSize: activeSpec.bossMapSize,
      heroSlot: hero.heroSlot,
      heroBatch: hero.heroBatch,
      shadowScene,
      level,
      plateauY: Math.min(hero.currentY, frame.minFloorY),
      currentX: hero.currentX,
      currentY: hero.currentY,
      currentZ: hero.currentZ,
      bakedKeyTag: `${bakedKey}|${Math.round(tuning.sunElevationDeg * 10)}`,
      spatialFade,
      instant: Boolean(forceBake),
    });
  }
  function syncWaterSoftShadow(level, phase, rec, frame, alpha, dtSec, forceBake) {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    const effDtSec =
      dtSec > 0 ? dtSec : lastWaterUpdateMs > 0 ? Math.max(0, (nowMs - lastWaterUpdateMs) / 1000) : 0;
    lastWaterUpdateMs = nowMs;
    const rawPy = frame.renderFloorY;
    const dropEdge = WATERFALL_EDGE_BAND_M;
    const topY = frame.upperFloorY > 0.1 ? frame.upperFloorY : S3_PLATEAU_Y;
    const waterWeight =
      level === 3 && rawPy > 0.05 && rawPy < topY - 0.05
        ? Math.max(1 - clamp(rawPy / dropEdge, 0, 1), clamp((rawPy - (topY - dropEdge)) / dropEdge, 0, 1))
        : 1;
    const allowed =
      !urlWaterSoftOff &&
      settings?.waterSoftShadow !== false &&
      level >= 1 &&
      level <= 3 &&
      !customSunDir &&
      Math.abs(tuning.sunElevationDeg - STATIC_SHADOW_SPEC.elevationDeg) < 0.05;
    waterSoft.setEnabled(allowed);
    if (!allowed) return;
    waterSoft.setTarget(level, phase === 2 ? 2 : 1, {
      scrollDeltaZ: computeWaterScrollDeltaZ(rec, alpha),
      dtSec: effDtSec,
      instant: Boolean(forceBake),
      weight: waterWeight,
    });
  }
  function isActiveBossVisible(level, boss, canyonBoss, boaBoss) {
    if (level === 1) return Boolean(boss?.root?.visible);
    if (level === 2) return Boolean(canyonBoss?.root?.visible);
    if (level === 3) return Boolean(boaBoss?.root?.visible);
    return Boolean(boss?.root?.visible || canyonBoss?.root?.visible || boaBoss?.root?.visible);
  }
  function updateCorridorBake(
    rec,
    state,
    level,
    phase,
    fsmState,
    bossApproach,
    isScrolling,
    frame,
    boss,
    canyonBoss,
    boaBoss,
    alpha,
    dtSec,
    forceBake
  ) {
    const rawStr = Number.isFinite(settings?.staticShadowStrength) ? settings.staticShadowStrength : 0.72;
    U.uStaticShadowParams.value.x = clamp(rawStr, 0, 1);
    const arenaSettled = phase === 2 && !bossApproach && fsmState !== 'BOSS_REVEAL';
    const bVis = isActiveBossVisible(level, boss, canyonBoss, boaBoss);
    const key = buildBakeKey(level, rec, isScrolling, arenaSettled, frame, fsmState, state, bVis);
    let bakedNow = false;
    if (key !== bakedKey) {
      executeBake(rec, {
        periodic: isScrolling,
        floorBounds: frame,
        plateauY: frame.renderFloorY,
        arenaSettled,
        isScrolling,
        alpha,
      });
      bakedKey = key;
      bakedNow = true;
    }
    U.uStaticShadowParams.value.y = bakedPeriodic ? 1 : 0;
    U.uStaticShadowScrollZ.value = stats.scrollDeltaZ = computeScrollDeltaZ(rec, alpha);
    syncWaterSoftShadow(level, phase, rec, frame, alpha, dtSec, forceBake);
    return bakedNow;
  }
  function update({
    state,
    altitudeFrame = null,
    boss = null,
    canyonBoss = null,
    boaBoss = null,
    camera = null,
    alpha = 1,
    dtSec = 0,
    forceBake = false,
  }) {
    stats.enabled = activeSpec.enabled;
    if (!activeSpec.enabled) {
      U.uStaticShadowParams.value.x = 0;
      waterSoft.setEnabled(false);
      recordBossStats(bossPass.update({ enabled: false, mapSize: 0, level: 0 }));
      return false;
    }
    if (forceBake) deferredBakeFrames = 0;
    else if (deferredBakeFrames > 0) {
      deferredBakeFrames--;
      U.uStaticShadowParams.value.x = 0;
      recordBossStats(bossPass.deactivate());
      return false;
    }
    const [level, phase, fsmState] = [state?.level || 1, state?.fsm?.activePhase ?? 1, state?.fsm?.current || ''];
    const rec = sectorRecords.get(level);
    [stats.activeLevel, stats.activePhase] = [level, phase];
    const [v2Rail, bossApproach] = [Boolean(state?.v2Rail), Boolean(state?.bossApproachActive)];
    const isScrolling = phase === 1 || bossApproach;
    if (!rec || (v2Rail && phase !== 2 && !bossApproach)) {
      U.uStaticShadowParams.value.x = 0;
      waterSoft.setEnabled(false);
      recordBossStats(bossPass.deactivate());
      return false;
    }
    const frame =
      altitudeFrame || state?.altitudeFrame
        ? resolveAltitudeFrame(altitudeFrame || state, alpha)
        : syncAltitudeFrame(_localAltFrame, state, rec.sceneryList, alpha);
    let bakedNow = false;
    if (v2Rail) {
      U.uStaticShadowParams.value.x = 0;
      waterSoft.setEnabled(false);
    } else {
      bakedNow = updateCorridorBake(
        rec,
        state,
        level,
        phase,
        fsmState,
        bossApproach,
        isScrolling,
        frame,
        boss,
        canyonBoss,
        boaBoss,
        alpha,
        dtSec,
        forceBake
      );
    }
    const bRes = updateBossOrHeroPass(rec, {
      level,
      phase,
      bossApproachActive: bossApproach,
      isScrolling,
      frame,
      boss,
      canyonBoss,
      boaBoss,
      camera,
      alpha,
      forceBake,
    });
    recordBossStats(bRes, bakedNow);
    return bakedNow;
  }

  return {
    registerSectorCasters({ level, sceneryList, extraStaticMeshes = [], skipMaterials = null }) {
      const rec = buildSectorShadowRecord(level, sceneryList, extraStaticMeshes, skipMaterials, depthMat);
      sectorRecords.set(level, rec);
      if (bakedLevel === level) bakedKey = null;
      return { batches: rec.batches.length, extras: rec.extras.length };
    },
    syncSettings(cfg = settings) {
      activeSpec = syncStaticShadowUniforms(cfg);
      ensureRenderTarget(activeSpec);
      bossPass.syncSize(activeSpec.bossMapSize);
      syncSpecStats(activeSpec);
    },
    setDebug: (en) => syncStaticShadowUniforms(settings, Boolean(en)),
    setDeferredBake: (f = 0) => {
      deferredBakeFrames = Math.max(0, Number.parseInt(/** @type {any} */ (f), 10) || 0);
    },
    invalidate: () => {
      bakedKey = null;
    },
    resetState() {
      bakedKey = null;
      bakedPeriodic = false;
      deferredBakeFrames = 0;
      bakedAnchorZ = bakedAnchorAltZ = 0;
      lastWaterUpdateMs = 0;
      for (const r of sectorRecords.values()) r.lastArenaBoxes = null;
      U.uStaticShadowParams.value.x = 0;
      U.uStaticShadowScrollZ.value = U.uStaticShadowParams.value.y = stats.scrollDeltaZ = 0;
      recordBossStats(bossPass.deactivate());
    },
    setTuning(p = {}) {
      const optNum = (v, lo, hi) => (v === null ? null : clamp(Number(v), lo, hi));
      if (p.normalOffset !== undefined) tuning.normalOffset = optNum(p.normalOffset, 0, 1.5);
      if (p.depthBias !== undefined) tuning.depthBias = optNum(p.depthBias, 0, 0.01);
      if (p.pcfRadiusMul !== undefined)
        U.uStaticShadowDebugOpt.value.y = tuning.pcfRadiusMul = clamp(Number(p.pcfRadiusMul), 0.15, 4);
      if (p.pcf !== undefined) {
        tuning.pcfOverride = optNum(p.pcf, 0, 2);
        stats.pcf = U.uStaticShadowParams.value.z = tuning.pcfOverride ?? activeSpec.pcf;
      }
      if (p.sunElevationDeg !== undefined) applySunElevation(p.sunElevationDeg);
      if (tuning.normalOffset !== null) U.uStaticShadowBias.value.x = tuning.normalOffset;
      if (tuning.depthBias !== null) U.uStaticShadowBias.value.y = tuning.depthBias;
    },
    resetTuning() {
      tuning.normalOffset = tuning.depthBias = tuning.pcfOverride = null;
      stats.pcf = U.uStaticShadowParams.value.z = activeSpec.pcf;
      U.uStaticShadowDebugOpt.value.y = tuning.pcfRadiusMul = 1;
      applySunElevation(STATIC_SHADOW_SPEC.elevationDeg);
      bakedKey = null;
    },
    getTuning: () => {
      const b = U.uStaticShadowBias.value;
      return {
        normalOffset: b.x,
        depthBias: b.y,
        pcfRadiusMul: tuning.pcfRadiusMul,
        sunElevationDeg: tuning.sunElevationDeg,
      };
    },
    update,
    dispose() {
      domEl?.removeEventListener?.('webglcontextrestored', onContextRestored);
      waterSoft.dispose();
      bossPass.dispose();
      clearScene();
      for (const rec of sectorRecords.values()) {
        for (const b of rec.batches) b.inst.geometry.dispose();
        for (const e of rec.extras) e.mesh.geometry.dispose();
      }
      sectorRecords.clear();
      depthMat.dispose();
      disposeRt();
      fallbackTex.dispose();
    },
    prewarmWaterSoftShadow: (level) => waterSoft.prewarmSector?.(level) ?? false,
    whenWaterSoftShadowReady: () => waterSoft.whenReady(),
    setSunDirectionOverride,
    setWaterSoftShadowEnabled: (en) => {
      if (settings && typeof settings === 'object') settings.waterSoftShadow = Boolean(en);
      waterSoft.setEnabled(Boolean(en));
    },
    getStats: () => ({ ...stats, waterSoftShadow: waterSoft.getStats() }),
    getDebugState: () => {
      const activeRecord = sectorRecords.get(stats.activeLevel || bakedLevel) || null;
      const a = { shadowScene, shadowCamera, renderTarget, basis, activeRecord, bakedPeriodic, bakedAnchorZ };
      return Object.assign(a, { bakedAnchorAltZ, uniforms: U, boss: bossPass.getDebugState() });
    },
  };
}
