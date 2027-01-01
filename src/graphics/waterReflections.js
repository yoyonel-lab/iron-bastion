// @ts-check
/**
 * Multi-tier planar water reflection system: renders mirrored proxy scene to RGBA8 RT,
 * computes 2x/4x contact-hardening blur chain, shares reflection scene with ship cubemap pass,
 * and re-exports reflection shader/geometry contracts.
 *
 * @module graphics/waterReflections
 */

import * as THREE from 'three';
import { estimateRenderTargetBytes } from './vramEstimate.js';
import { getStateCaps } from '../core/gameFsm.js';
import { computePlanarReflectionTransition, resolveAltitudeFrame } from '../core/altitudeContract.js';
import {
  WATER_OPTICS_SPECS,
  SHARED_WATER_REFL_UNIFORMS,
  bindWaterReflectionUniforms,
  WATER_REFL_VERT_PARS,
  WATER_REFL_HEIGHT_SPEC,
  WATER_SPECULAR_OCCLUSION_SPEC,
  evalWaterPlanarSunOcclusion,
  encodeReflectionHeightAlpha,
  decodeReflectionContact,
  WATER_REFL_FRAG_PARS,
  resolveWaterReflectionSpec,
  computePlanarReflectionCamera,
  REFL_BLUR_VERT,
  REFL_BLUR_FRAG,
  mkReflShader,
  createPlanarRT,
} from './waterReflectionShaders.js';
import {
  countTris,
  makeProxyMesh,
  buildMergedReflectionGeometry,
  syncSectorReflProxies,
  createReflectionStaticAssets,
  buildSectorReflRecord,
  syncDynamicReflProxies,
} from './waterReflectionProxies.js';
import { beginWarmupSpan, recordWarmupEvent, setWarmupReadiness } from '../core/warmupTelemetry.js';

const REFL_PASS_BLUR_DRAW_CALLS = 3;
const REFL_PASS_BLUR_TRIANGLES = 6;
const _reflTransition = { planeY: 0, fadeWeight: 1 };

/** Re-exported planar reflection specs, GLSL snippets, uniforms, and camera/geometry helpers. */
export {
  WATER_OPTICS_SPECS,
  WATER_REFL_HEIGHT_SPEC,
  WATER_SPECULAR_OCCLUSION_SPEC,
  WATER_REFL_VERT_PARS,
  WATER_REFL_FRAG_PARS,
  SHARED_WATER_REFL_UNIFORMS,
  bindWaterReflectionUniforms,
  resolveWaterReflectionSpec,
  computePlanarReflectionCamera,
  buildMergedReflectionGeometry,
  encodeReflectionHeightAlpha,
  decodeReflectionContact,
  evalWaterPlanarSunOcclusion,
};

/**
 * Instantiates the planar water reflection system managing offscreen RTs, blur passes, sector proxy scenes, and VRAM accounting.
 *
 * @param {{
 *   renderer: any,
 *   skyMat?: THREE.ShaderMaterial | null,
 *   settings?: import('../core/types.js').Settings | Record<string, any> | null,
 *   gpuProfile?: import('../core/types.js').GpuProfile | null,
 * }} opts - Renderer, optional sky material, settings, and GPU profile.
 * @returns {{
 *   registerSectorProxies: (opts: { level: number, sceneryList: any, extraStaticMeshes?: any[], skipMaterials?: Set<THREE.Material> | null }) => { batches: number, extras: number },
 *   prebuildSectorProxies: (level: number) => boolean,
 *   registerArwingProxy: (arwing: any) => boolean,
 *   prepareExternalProxyScene: (args: Record<string, any>) => { scene: THREE.Scene, drawCalls: number, triangles: number, restore: () => void },
 *   syncSettings: (nextSettings: any) => ReturnType<typeof resolveWaterReflectionSpec>,
 *   update: (args: Record<string, any>) => boolean,
 *   compileTargets: THREE.Object3D[],
 *   setDebug: (en: boolean) => void,
 *   setDeferredRender: (f?: number) => void,
 *   setSuspended: (next: boolean) => void,
 *   isSuspended: () => boolean,
 *   dispose: () => void,
 *   getInterval: () => number,
 *   getStats: () => Record<string, any>,
 *   getRenderTargets: () => Array<{ name: string, rt: THREE.WebGLRenderTarget, role: string }>,
 *   getDebugState: () => Record<string, any>,
 * }} Water reflection controller.
 */
export function createWaterReflectionSystem({ renderer, skyMat = null, settings = null, gpuProfile = null }) {
  const fallbackTex = new THREE.DataTexture(new Uint8Array([92, 134, 176, 255]), 1, 1, THREE.RGBAFormat);
  Object.assign(fallbackTex, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
    needsUpdate: true,
  });
  const [reflectionScene, reflCamera] = [new THREE.Scene(), new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 620)];
  reflectionScene.matrixWorldAutoUpdate = false;
  const blurUniforms = {
    uBlurSrc: { value: null },
    uBlurAxis: { value: new THREE.Vector2() },
    uBlurCross: { value: 1.0 },
  };
  const blurMat = mkReflShader(blurUniforms, REFL_BLUR_VERT, REFL_BLUR_FRAG, 'water-refl-blur-v1', {
    depthTest: false,
    depthWrite: false,
  });
  const [blurGeo, blurScene, blurCam] = [
    new THREE.PlaneGeometry(2, 2),
    new THREE.Scene(),
    new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
  ];
  blurScene.add(Object.assign(new THREE.Mesh(blurGeo, blurMat), { frustumCulled: false }));
  blurScene.updateMatrixWorld(true);
  blurScene.matrixWorldAutoUpdate = false;

  const assets = createReflectionStaticAssets(skyMat, reflectionScene);
  const { proxyUniforms, proxyMat, reflSkyMesh, waterFloor, ironGeo, goliathGeo, boaGeo, enemyGeo } = assets;

  let [arwingMesh, arwingTris, pendingArwing, activeLevelAttached] = [null, 0, null, 0];
  let activeSpec = resolveWaterReflectionSpec(settings, gpuProfile);
  let [renderTarget, blurMidRT, blurFarTmpRT, blurFarRT] = [null, null, null, null];
  let [framesSinceRender, needsInitialRender, deferredRenderFrames, suspended] = [0, true, 0, false];
  let [lastWaterY, lastSyncedSimTime, lastSyncedLevel, lastSyncedWaterY] = [0, -1, 0, -999];
  let [lastSyncedSecCounts, lastSyncedDynCounts] = [
    { drawCalls: 0, triangles: 0 },
    { drawCalls: 0, triangles: 0 },
  ];
  const sectorRecords = new Map();
  const stats = {
    mode: activeSpec.mode,
    width: activeSpec.width,
    height: activeSpec.height,
    interval: activeSpec.interval,
    planarActive: false,
    lastDrawCalls: 0,
    lastTriangles: 0,
    lastPassMs: 0,
    vramKB: 0,
    debug: false,
  };

  const clearPlanarInactive = (resetVram = false) => {
    SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y = 0.0;
    Object.assign(stats, { planarActive: false, lastDrawCalls: 0, lastTriangles: 0, lastPassMs: 0 });
    if (resetVram) stats.vramKB = 0;
    return false;
  };
  const disposeRenderTargets = () => {
    for (const rt of [renderTarget, blurMidRT, blurFarTmpRT, blurFarRT]) rt?.dispose();
    [renderTarget, blurMidRT, blurFarTmpRT, blurFarRT] = [null, null, null, null];
  };
  const bindRTUniforms = () => {
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMap.value = renderTarget ? renderTarget.texture : fallbackTex;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMidMap.value = blurMidRT ? blurMidRT.texture : fallbackTex;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflFarMap.value = blurFarRT ? blurFarRT.texture : fallbackTex;
  };

  function ensureRenderTarget(spec) {
    if (!spec.planar) return (disposeRenderTargets(), bindRTUniforms(), clearPlanarInactive(true));
    if (renderTarget && renderTarget.width === spec.width && renderTarget.height === spec.height) {
      bindRTUniforms();
      return void SHARED_WATER_REFL_UNIFORMS.uWaterReflTexel.value.set(1 / spec.width, 1 / spec.height);
    }
    disposeRenderTargets();
    const [midW, midH, farW, farH] = [
      Math.max(32, spec.width >> 1),
      Math.max(18, spec.height >> 1),
      Math.max(16, spec.width >> 2),
      Math.max(9, spec.height >> 2),
    ];
    [renderTarget, blurMidRT, blurFarTmpRT, blurFarRT] = [
      createPlanarRT(spec.width, spec.height, true),
      createPlanarRT(midW, midH, false),
      createPlanarRT(farW, farH, false),
      createPlanarRT(farW, farH, false),
    ];
    bindRTUniforms();
    SHARED_WATER_REFL_UNIFORMS.uWaterReflTexel.value.set(1 / spec.width, 1 / spec.height);
    stats.vramKB = Math.round(
      [renderTarget, blurMidRT, blurFarTmpRT, blurFarRT].reduce(
        (sum, rt) => sum + estimateRenderTargetBytes(rt).total,
        0
      ) / 1024
    );
    needsInitialRender = true;
  }

  function syncSettings(nextSettings) {
    activeSpec = resolveWaterReflectionSpec(nextSettings, gpuProfile);
    ensureRenderTarget(activeSpec);
    Object.assign(stats, {
      mode: activeSpec.mode,
      width: activeSpec.width,
      height: activeSpec.height,
      interval: activeSpec.interval,
    });
    return activeSpec;
  }
  bindRTUniforms();
  syncSettings(settings);

  function attachSectorToScene(level) {
    if (activeLevelAttached === level) return;
    const prev = sectorRecords.get(activeLevelAttached);
    if (prev?.built) {
      for (const b of prev.batches) reflectionScene.remove(b.inst);
      for (const ex of prev.extras) reflectionScene.remove(ex.mesh);
    }
    const endAttach = beginWarmupSpan('waterReflections', 'attachSector', { level });
    const next = sectorRecords.get(level);
    if (next) {
      buildSectorReflRecord(next, proxyMat);
      for (const b of next.batches) reflectionScene.add(b.inst);
      for (const ex of next.extras) reflectionScene.add(ex.mesh);
    }
    [activeLevelAttached, needsInitialRender] = [level, true];
    endAttach({ batches: next?.batches?.length || 0, extras: next?.extras?.length || 0 });
    setWarmupReadiness('waterReflAttachedSector', level);
  }

  function syncArwingProxy(arwing, fid) {
    if (!arwingMesh && pendingArwing?.rollSpinPivot) {
      const geo = buildMergedReflectionGeometry(pendingArwing.rollSpinPivot, { defaultColor: 0xd8e2ec });
      if (geo) {
        arwingMesh = makeProxyMesh(geo, proxyMat);
        arwingTris = countTris(geo);
        reflectionScene.add(arwingMesh);
      }
    }
    if (!arwingMesh || !(arwingMesh.visible = Boolean(arwing?.shipRoot?.visible))) return false;
    if (!(fid > 0 && arwing.shipRoot?.userData?._matrixFrameId === fid))
      arwing.rollSpinPivot.updateMatrixWorld(true);
    arwingMesh.matrix.copy(arwing.rollSpinPivot.matrixWorld);
    arwingMesh.matrixWorld.copy(arwing.rollSpinPivot.matrixWorld);
    return true;
  }

  function syncDynamicProxies(args) {
    const { drawCalls, triangles } = syncDynamicReflProxies(assets, args);
    if (syncArwingProxy(args.arwing, args.matrixFrameId || 0)) {
      return { drawCalls: drawCalls + 1, triangles: triangles + arwingTris };
    }
    return { drawCalls, triangles };
  }

  function syncProxyState(args, allowCache = false) {
    const { level, state, sunLight, hemiLight, waterY } = args;
    const simTime = state?.simTime ?? -1;
    if (
      allowCache &&
      simTime >= 0 &&
      simTime === lastSyncedSimTime &&
      level === lastSyncedLevel &&
      waterY === lastSyncedWaterY
    )
      return { secCounts: lastSyncedSecCounts, dynCounts: lastSyncedDynCounts };
    proxyUniforms.uWaterY.value = waterY;
    if (sunLight?.color) proxyUniforms.uSunColor.value.copy(sunLight.color);
    if (hemiLight?.color) proxyUniforms.uHemiSky.value.copy(hemiLight.color);
    if (hemiLight?.groundColor) proxyUniforms.uHemiGnd.value.copy(hemiLight.groundColor);
    lastSyncedSecCounts = syncSectorReflProxies(sectorRecords.get(level), state);
    lastSyncedDynCounts = syncDynamicProxies(args);
    [lastSyncedSimTime, lastSyncedLevel, lastSyncedWaterY] = [simTime, level, waterY];
    return { secCounts: lastSyncedSecCounts, dynCounts: lastSyncedDynCounts };
  }

  const runBlurStep = (srcTex, ax, ay, cross, target) => {
    blurUniforms.uBlurSrc.value = srcTex;
    blurUniforms.uBlurAxis.value.set(ax, ay);
    blurUniforms.uBlurCross.value = cross;
    renderer.setRenderTarget?.(target);
    renderer.render?.(blurScene, blurCam);
  };

  function renderPlanarPass(args) {
    const { camera, state, waterY, matrixFrameId = 0 } = args;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const level = state?.level || 1;
    attachSectorToScene(level);
    const wasInitial = needsInitialRender;
    if (!computePlanarReflectionCamera(camera, reflCamera, waterY, matrixFrameId)) return clearPlanarInactive();
    if (reflSkyMesh) {
      reflSkyMesh.position.set(reflCamera.position.x, waterY, reflCamera.position.z);
      reflSkyMesh.rotation.y =
        args.headingYaw ?? args.altitudeFrame?.headingYaw ?? args.state?.altitudeFrame?.headingYaw ?? 0;
      reflSkyMesh.updateMatrixWorld(true);
    }
    const { secCounts, dynCounts } = syncProxyState({ ...args, level }, false);
    waterFloor.mesh.visible = false;
    const [prevTarget, prevAutoClear] = [renderer.getRenderTarget?.() ?? null, renderer.autoClear];
    renderer.autoClear = true;
    renderer.setRenderTarget?.(renderTarget);
    renderer.clear?.(true, true, false);
    renderer.render?.(reflectionScene, reflCamera);
    if (blurMidRT && blurFarTmpRT && blurFarRT) {
      runBlurStep(renderTarget.texture, 1.25 / renderTarget.width, 2.5 / renderTarget.height, 1.0, blurMidRT);
      runBlurStep(blurMidRT.texture, 1.35 / blurMidRT.width, 0.0, 0.0, blurFarTmpRT);
      runBlurStep(blurFarTmpRT.texture, 0.0, 1.55 / blurFarTmpRT.height, 0.0, blurFarRT);
    }
    renderer.setRenderTarget?.(prevTarget);
    renderer.autoClear = prevAutoClear;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMatrix.value.multiplyMatrices(
      reflCamera.projectionMatrix,
      reflCamera.matrixWorldInverse
    );
    SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y = 1.0;
    const t1 = typeof performance !== 'undefined' ? performance.now() : 0;
    const ms = t1 - t0;
    Object.assign(stats, {
      planarActive: true,
      lastDrawCalls: secCounts.drawCalls + dynCounts.drawCalls + REFL_PASS_BLUR_DRAW_CALLS,
      lastTriangles: secCounts.triangles + dynCounts.triangles + REFL_PASS_BLUR_TRIANGLES,
      lastPassMs: ms,
    });
    needsInitialRender = false;
    if (wasInitial) {
      recordWarmupEvent('waterReflections', 'firstPlanarRender', t0, t1, {
        level: activeLevelAttached,
        drawCalls: stats.lastDrawCalls,
      });
      setWarmupReadiness('waterReflRenderedSector', activeLevelAttached);
    }
    return true;
  }

  function update(args) {
    if (suspended) return clearPlanarInactive();
    const { camera, state, altitudeFrame = null, forceRender = false } = args;
    const frame = resolveAltitudeFrame(altitudeFrame || state);
    const { planeY: waterY, fadeWeight } = computePlanarReflectionTransition(frame, _reflTransition);
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.x = waterY;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.x = fadeWeight;
    if (waterY !== lastWaterY) [lastWaterY, needsInitialRender] = [waterY, true];
    if (!activeSpec.planar || !renderTarget || !camera || fadeWeight <= 0.001) return clearPlanarInactive();
    if (deferredRenderFrames > 0 && !forceRender) return (deferredRenderFrames--, clearPlanarInactive());
    if (forceRender) deferredRenderFrames = 0;
    const photo = Boolean(getStateCaps(state?.fsm?.current).simFrozen);
    const due =
      forceRender ||
      needsInitialRender ||
      photo ||
      activeSpec.interval <= 1 ||
      framesSinceRender + 1 >= activeSpec.interval;
    if (!due) return (framesSinceRender++, (stats.lastDrawCalls = stats.lastPassMs = 0), false);
    framesSinceRender = 0;
    return renderPlanarPass({ ...args, waterY });
  }

  return {
    registerSectorProxies: ({ level, sceneryList, extraStaticMeshes = [], skipMaterials = null }) => {
      const rec = { level, sceneryList, extraStaticMeshes, skipMaterials, built: false, batches: [], extras: [] };
      sectorRecords.set(level, rec);
      if (activeLevelAttached === level) activeLevelAttached = 0;
      needsInitialRender = true;
      return { batches: (sceneryList?.shadowBatches || []).length, extras: extraStaticMeshes.length };
    },
    prebuildSectorProxies: (level) => {
      const rec = sectorRecords.get(level);
      if (!rec || rec.built) return false;
      buildSectorReflRecord(rec, proxyMat);
      return true;
    },
    registerArwingProxy: (arwing) => {
      if (!arwing?.rollSpinPivot) return false;
      if (arwingMesh) {
        reflectionScene.remove(arwingMesh);
        arwingMesh.geometry.dispose();
        [arwingMesh, arwingTris] = [null, 0];
      }
      [pendingArwing, needsInitialRender] = [arwing, true];
      return true;
    },
    prepareExternalProxyScene: (args) => {
      const {
        state,
        arwing = null,
        waterY = 0,
        includeArwing = false,
        showWaterFloor = true,
        centerPos = null,
      } = args;
      const level = state?.level || 1;
      attachSectorToScene(level);
      const { secCounts, dynCounts } = syncProxyState({ ...args, level, waterY }, true);
      const prevVis = Boolean(arwingMesh?.visible);
      if (arwingMesh) arwingMesh.visible = Boolean(includeArwing && arwing?.shipRoot?.visible);
      const [cx, cz] = [centerPos?.x || 0, centerPos?.z || 0];
      if (reflSkyMesh) {
        reflSkyMesh.position.set(cx, waterY, cz);
        reflSkyMesh.rotation.y =
          args.headingYaw ?? args.altitudeFrame?.headingYaw ?? args.state?.altitudeFrame?.headingYaw ?? 0;
        reflSkyMesh.updateMatrixWorld(true);
      }
      if ((waterFloor.mesh.visible = Boolean(showWaterFloor))) {
        waterFloor.mesh.position.set(cx, waterY, cz);
        waterFloor.mesh.updateMatrixWorld(true);
      }
      const hid = prevVis && !arwingMesh?.visible;
      return {
        scene: reflectionScene,
        drawCalls: Math.max(
          0,
          secCounts.drawCalls + dynCounts.drawCalls - (hid ? 1 : 0) + (showWaterFloor ? 1 : 0)
        ),
        triangles: Math.max(
          0,
          secCounts.triangles + dynCounts.triangles - (hid ? arwingTris : 0) + (showWaterFloor ? 2 : 0)
        ),
        restore() {
          waterFloor.mesh.visible = false;
          if (arwingMesh) arwingMesh.visible = prevVis;
        },
      };
    },
    syncSettings,
    update,
    compileTargets: [],
    setDebug: (en) => {
      stats.debug = Boolean(en);
      SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.y = stats.debug ? 1.0 : 0.0;
    },
    setDeferredRender: (f = 0) => {
      deferredRenderFrames = Math.max(0, Number.parseInt(/** @type {any} */ (f), 10) || 0);
    },
    setSuspended: (next) => {
      suspended = Boolean(next);
      if (suspended) clearPlanarInactive();
      else needsInitialRender = true;
    },
    isSuspended: () => suspended,
    dispose: () => {
      disposeRenderTargets();
      bindRTUniforms();
      const disp = [
        fallbackTex,
        proxyMat,
        waterFloor.geo,
        waterFloor.mat,
        blurGeo,
        blurMat,
        reflSkyMesh?.geometry,
        ironGeo,
        goliathGeo,
        boaGeo,
        enemyGeo,
        arwingMesh?.geometry,
      ];
      for (const r of disp) r?.dispose?.();
      for (const rec of sectorRecords.values()) {
        for (const b of rec.batches) b.inst.geometry.dispose();
        for (const ex of rec.extras) ex.mesh.geometry.dispose();
      }
      sectorRecords.clear();
    },
    getInterval: () => activeSpec.interval,
    getStats: () => ({ ...stats }),
    getRenderTargets: () => {
      if (!renderTarget) return [];
      const out = [{ name: 'water_planar_refl', rt: renderTarget, role: 'scene_3d' }];
      for (const [n, rt] of [
        ['water_planar_refl_mid', blurMidRT],
        ['water_planar_refl_far_tmp', blurFarTmpRT],
        ['water_planar_refl_far', blurFarRT],
      ])
        if (rt) out.push({ name: n, rt, role: 'postfx_2d' });
      return out;
    },
    getDebugState: () => ({ reflectionScene, reflCamera, renderTarget, blurMidRT, blurFarRT }),
  };
}
