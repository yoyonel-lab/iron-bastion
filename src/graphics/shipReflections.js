// @ts-check
/**
 * Dynamic ship environment cubemap reflection system: renders amortized 1-face/frame (or full 6-face)
 * PMREM-compatible cubemap around the Arwing using `waterReflections.prepareExternalProxyScene`,
 * plus optional debug cross overlay (mode >= 2) and 3D world cube (mode == 3).
 *
 * @module graphics/shipReflections
 */

import * as THREE from 'three';
import { resolveShipReflectionBudget } from '../core/gpuBudgets.js';
import { getStateCaps } from '../core/gameFsm.js';
import { resolveRenderFloorY } from '../core/altitudeContract.js';

const PROBE_HEIGHT_OFFSET_M = 0.35;
const CUBE_CLIP_NEAR_M = 0.4;
const CUBE_CLIP_FAR_M = 520;
const DEBUG_WORLD_CUBE_SIZE_M = 7.4;
const MAX_DEBUG_MODE = 3;

const _probePos = /* @__PURE__ */ new THREE.Vector3();
const _savedViewport = /* @__PURE__ */ new THREE.Vector4();
const _savedScissor = /* @__PURE__ */ new THREE.Vector4();
const CUBE_TONEMAP = `vec3 cR=uHasCube>0.5?textureLod(uCubeMap,normalize(dir),0.0).rgb:vec3(0.08,0.12,0.18);cR=pow(clamp(cR/(vec3(1.0)+cR),0.0,1.0),vec3(1.0/2.2));`;
const CUBE_CROSS_VERT = `varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}`;
const CUBE_CROSS_FRAG = `uniform samplerCube uCubeMap;uniform float uHasCube;varying vec2 vUv;void main(){float cx=vUv.x*4.0,cy=(1.0-vUv.y)*3.0;int col=int(floor(cx)),row=int(floor(cy));vec2 f=vec2(fract(cx),fract(cy))*2.0-1.0;bool ok=true;vec3 dir=vec3(0.0,1.0,0.0);if(row==0&&col==1)dir=vec3(f.x,1.0,f.y);else if(row==1&&col==0)dir=vec3(-1.0,-f.y,f.x);else if(row==1&&col==1)dir=vec3(f.x,-f.y,1.0);else if(row==1&&col==2)dir=vec3(1.0,-f.y,-f.x);else if(row==1&&col==3)dir=vec3(-f.x,-f.y,-1.0);else if(row==2&&col==1)dir=vec3(f.x,-1.0,-f.y);else ok=false;if(!ok){gl_FragColor=vec4(0.04,0.07,0.12,0.45);return;}if(max(abs(f.x),abs(f.y))>0.96){gl_FragColor=vec4(0.22,0.74,0.97,0.95);return;}${CUBE_TONEMAP}gl_FragColor=vec4(cR,1.0);}`;
const CUBE_3D_VERT = `varying vec3 vCubeDir;void main(){vCubeDir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`;
const CUBE_3D_FRAG = `uniform samplerCube uCubeMap;uniform float uHasCube;varying vec3 vCubeDir;void main(){vec3 a=abs(vCubeDir);float m=max(a.x,max(a.y,a.z));vec3 n=a/max(0.0001,m);if((a.x>=m-0.001?max(n.y,n.z):(a.y>=m-0.001?max(n.x,n.z):max(n.x,n.y)))>0.965){gl_FragColor=vec4(a.x>=m-0.001?vec3(1.0,0.38,0.32):(a.y>=m-0.001?vec3(0.32,0.96,0.56):vec3(0.28,0.78,1.0)),0.95);return;}vec3 dir=vCubeDir;${CUBE_TONEMAP}gl_FragColor=vec4(cR,0.84);}`;

function createDebugCrossOverlay() {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = new THREE.PlaneGeometry(2, 2);
  const uniforms = { uCubeMap: { value: null }, uHasCube: { value: 0.0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: CUBE_CROSS_VERT,
    fragmentShader: CUBE_CROSS_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  mat.customProgramCacheKey = () => 'ship-refl-debug-cross-v1';
  scene.add(new THREE.Mesh(geo, mat));
  return { scene, camera, geo, mat, uniforms };
}

function createDebugWorldCube(targetScene) {
  const geo = new THREE.BoxGeometry(DEBUG_WORLD_CUBE_SIZE_M, DEBUG_WORLD_CUBE_SIZE_M, DEBUG_WORLD_CUBE_SIZE_M);
  const edgeGeo = new THREE.EdgesGeometry(geo);
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  const uniforms = { uCubeMap: { value: null }, uHasCube: { value: 0.0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: CUBE_3D_VERT,
    fragmentShader: CUBE_3D_FRAG,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
  });
  mat.customProgramCacheKey = () => 'ship-refl-debug-3dcube-v1';
  const group = new THREE.Group();
  group.name = 'shipReflDebugWorldCube';
  group.visible = false;
  group.userData.gpuOwner = 'shipReflections';
  const boxMesh = new THREE.Mesh(geo, mat);
  boxMesh.frustumCulled = false;
  boxMesh.renderOrder = 55;
  const wireMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const wire = new THREE.LineSegments(edgeGeo, wireMat);
  wire.frustumCulled = false;
  wire.renderOrder = 56;
  group.add(boxMesh, wire);
  targetScene?.add?.(group);
  return { group, geo, mat, edgeGeo, wireMat, uniforms };
}

/**
 * Computes PMREM mipmap descriptor dimensions (`width`, `height`) down to 2x2 from base face size (`px`).
 *
 * @param {number} size - Cubemap base face dimension in pixels (`px`, clamped >= 8).
 * @returns {Array<{ width: number, height: number }>} Mip descriptor array in descending LOD order.
 */
export function buildCubeMipDescriptors(size) {
  const s = Math.max(8, size | 0);
  const levels = Math.max(2, Math.floor(Math.log2(s)));
  return Array.from({ length: levels }, (_, lod) => {
    const dim = Math.max(1, s >> lod);
    return { width: dim, height: dim };
  });
}

const canUseHalfFloatCube = (r) => Boolean(r?.extensions?.has?.('EXT_color_buffer_float'));
const estimateCubeVramKB = (size, hf) =>
  !size ? 0 : Math.round((Math.round(size * size * 6 * (hf ? 8 : 4) * (4 / 3)) + size * size * 24) / 1024);

/**
 * Creates the Arwing dynamic cubemap reflection system with amortized face capture and debug inspectors.
 *
 * @param {{
 *   renderer: any,
 *   scene?: THREE.Scene | null,
 *   waterReflections?: any,
 *   settings?: import('../core/types.js').Settings | Record<string, any> | null,
 * }} opts - Renderer, main scene, planar reflection proxy provider, and active settings.
 * @returns {{
 *   syncSettings: (cfg: any) => void,
 *   bindArwing: (arwing: any) => boolean,
 *   setDebug: (mode: number | string) => void,
 *   setDeferredCapture: (frames?: number) => void,
 *   getDebugMode: () => number,
 *   renderDebugOverlay: (rend?: any) => void,
 *   update: (args: { state: any, arwing?: any, forceFull?: boolean, matrixFrameId?: number, deferForWaterPass?: boolean, waterInterval?: number }) => void,
 *   dispose: () => void,
 *   getStats: () => Record<string, any>,
 *   getRenderTargets: () => Array<{ name: string, rt: THREE.WebGLCubeRenderTarget, role: string }>,
 *   getDebugState: () => Record<string, any>,
 * }} Ship reflection controller.
 */
export function createShipReflectionSystem({ renderer, scene = null, waterReflections = null, settings = null }) {
  let activeSpec = resolveShipReflectionBudget(settings);
  let cubeRT = null;
  let cubeCam = null;
  let rtInitialized = false;
  let boundArwing = null;
  let nextFace = 0;
  let framesSinceFace = 0;
  let needsFullCapture = true;
  let lastLevel = 0;
  let lastWaterY = 0;
  let frozenCaptured = false;
  let deferredCaptureFrames = 0;
  let deferredForCollision = false;
  let effectiveHalfFloat = false;
  let activeMaxLod = 0;
  let debugMode = 0;
  let debugOverlay = null;
  let debugWorldCube = null;

  const stats = {
    enabled: false,
    active: false,
    debug: 0,
    mode: activeSpec.mode,
    size: activeSpec.size,
    interval: activeSpec.interval,
    halfFloat: false,
    faceIndex: 0,
    fullCaptures: 0,
    collisionDefers: 0,
    lastDrawCalls: 0,
    lastTriangles: 0,
    lastPassMs: 0,
    vramKB: 0,
  };

  function bindCubeUniforms(uniforms) {
    const ready = Boolean(rtInitialized && cubeRT);
    uniforms.uCubeMap.value = ready ? cubeRT.texture : null;
    uniforms.uHasCube.value = ready ? 1.0 : 0.0;
  }

  function disposeTarget() {
    boundArwing?.setEnvMap?.(null);
    cubeRT?.dispose();
    cubeRT = cubeCam = null;
    rtInitialized = stats.active = false;
    activeMaxLod = stats.vramKB = 0;
  }

  function ensureTarget() {
    if (!activeSpec.enabled || activeSpec.size <= 0) return disposeTarget();
    const wantHalf = Boolean(activeSpec.halfFloat && canUseHalfFloatCube(renderer));
    if (cubeRT && cubeRT.width === activeSpec.size && effectiveHalfFloat === wantHalf) return;
    disposeTarget();
    effectiveHalfFloat = wantHalf;
    cubeRT = new THREE.WebGLCubeRenderTarget(activeSpec.size, {
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: wantHalf ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    cubeRT.texture.name = 'ship_refl_cube';
    cubeRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
    cubeRT.texture.mipmapsAutoUpdate = false;
    cubeCam = new THREE.CubeCamera(CUBE_CLIP_NEAR_M, CUBE_CLIP_FAR_M, cubeRT);
    cubeCam.coordinateSystem = renderer?.coordinateSystem ?? THREE.WebGLCoordinateSystem;
    cubeCam.updateCoordinateSystem();
    nextFace = framesSinceFace = 0;
    needsFullCapture = true;
    frozenCaptured = false;
    deferredForCollision = false;
    stats.halfFloat = wantHalf;
    stats.vramKB = estimateCubeVramKB(activeSpec.size, wantHalf);
  }

  function syncSettings(cfg) {
    const next = resolveShipReflectionBudget(cfg);
    const changed =
      next.mode !== activeSpec.mode ||
      next.size !== activeSpec.size ||
      next.interval !== activeSpec.interval ||
      next.halfFloat !== activeSpec.halfFloat;
    activeSpec = next;
    stats.enabled = next.enabled;
    stats.mode = next.mode;
    stats.size = next.size;
    stats.interval = next.interval;
    if (changed || (next.enabled && !cubeRT)) ensureTarget();
  }

  function bindArwing(arwing) {
    boundArwing = arwing || null;
    if (!boundArwing?.setEnvMap) return false;
    const ready = rtInitialized && cubeRT && activeSpec.enabled;
    boundArwing.setEnvMap(ready ? cubeRT.texture : null, ready ? activeMaxLod : 0);
    boundArwing.setReflectionDebug?.(debugMode >= 1);
    return true;
  }

  function resolveProbePosition(arwing, matrixFrameId = 0) {
    const node = arwing?.rollSpinPivot || arwing?.shipRoot;
    if (!node) return false;
    if (!(matrixFrameId > 0 && arwing?.shipRoot?.userData?._matrixFrameId === matrixFrameId))
      node.updateMatrixWorld(true);
    _probePos.setFromMatrixPosition(node.matrixWorld);
    _probePos.y += PROBE_HEIGHT_OFFSET_M;
    return true;
  }

  function syncDebugWorldCube(arwing) {
    if (debugMode < 3) {
      if (debugWorldCube) debugWorldCube.group.visible = false;
      return;
    }
    if (!scene) return;
    if (!debugWorldCube) debugWorldCube = createDebugWorldCube(scene);
    const hasPos = resolveProbePosition(arwing || boundArwing);
    debugWorldCube.group.visible = Boolean(hasPos);
    if (!hasPos) return;
    debugWorldCube.group.position.copy(_probePos);
    bindCubeUniforms(debugWorldCube.uniforms);
  }

  function renderFaces(proxyHandle, startFace, faceCount, generateMipsOnLast) {
    if (!renderer?.setRenderTarget || !renderer?.render || !cubeRT || !cubeCam) return;
    const targetCoordSys = renderer.coordinateSystem ?? THREE.WebGLCoordinateSystem;
    if (cubeCam.coordinateSystem !== targetCoordSys) {
      cubeCam.coordinateSystem = targetCoordSys;
      cubeCam.updateCoordinateSystem();
    }
    const prevRT = renderer.getRenderTarget?.() ?? null;
    const prevFace = renderer.getActiveCubeFace?.() ?? 0;
    const prevMip = renderer.getActiveMipmapLevel?.() ?? 0;
    const prevAutoClear = renderer.autoClear;
    const prevXr = renderer.xr?.enabled;
    renderer.autoClear = true;
    if (renderer.xr) renderer.xr.enabled = false;
    for (let i = 0; i < faceCount; i++) {
      const face = (startFace + i) % 6;
      cubeRT.texture.mipmapsAutoUpdate = Boolean(i === faceCount - 1 && generateMipsOnLast);
      renderer.setRenderTarget(cubeRT, face, 0);
      renderer.clear?.(true, true, false);
      renderer.render(proxyHandle.scene, cubeCam.children[face]);
    }
    renderer.setRenderTarget(prevRT, prevFace, prevMip);
    cubeRT.texture.mipmapsAutoUpdate = false;
    renderer.autoClear = prevAutoClear;
    if (renderer.xr && prevXr !== undefined) renderer.xr.enabled = prevXr;
  }

  function resetIdleStats(activeFlag) {
    stats.active = activeFlag;
    stats.lastDrawCalls = stats.lastTriangles = stats.lastPassMs = 0;
  }

  function shouldDeferForWater(wantFull, simFrozen, deferForWaterPass, waterInterval) {
    if (wantFull || simFrozen || !deferForWaterPass || deferredForCollision || waterInterval < 2) return false;
    return activeSpec.interval >= 2 || (activeSpec.interval === 1 && nextFace === 5);
  }

  function decideCaptureMode(state, altitudeFrame, forceFull, deferForWaterPass = false, waterInterval = 0) {
    const level = state?.level || 1;
    const waterY = resolveRenderFloorY(altitudeFrame || state);
    if (level !== lastLevel || (Number.isFinite(lastWaterY) && Math.abs(waterY - lastWaterY) > 6.0)) {
      needsFullCapture = true;
    }
    lastLevel = level;
    lastWaterY = waterY;
    const simFrozen = Boolean(getStateCaps(state?.fsm?.current).simFrozen);
    if (!simFrozen) frozenCaptured = false;
    const wantFull = forceFull || needsFullCapture || (simFrozen && !frozenCaptured);
    if (!wantFull && simFrozen && frozenCaptured) return { skip: true, wantFull: false, waterY, simFrozen };
    if (!wantFull && activeSpec.interval > 1 && framesSinceFace + 1 < activeSpec.interval) {
      framesSinceFace++;
      return { skip: true, wantFull: false, waterY, simFrozen };
    }
    if (shouldDeferForWater(wantFull, simFrozen, deferForWaterPass, waterInterval)) {
      deferredForCollision = true;
      stats.collisionDefers++;
      return { skip: true, wantFull: false, waterY, simFrozen };
    }
    framesSinceFace = 0;
    return { skip: false, wantFull, waterY, simFrozen };
  }

  function finalizeTarget() {
    if (rtInitialized || !cubeRT) return;
    const mips = buildCubeMipDescriptors(activeSpec.size);
    cubeRT.texture.isPMREMTexture = true;
    cubeRT.texture.mipmaps = mips;
    activeMaxLod = mips.length - 1;
    rtInitialized = true;
    boundArwing?.setEnvMap?.(cubeRT.texture, activeMaxLod);
  }

  function update(args) {
    const {
      state,
      altitudeFrame = null,
      arwing = null,
      forceFull = false,
      matrixFrameId = 0,
      deferForWaterPass = false,
      waterInterval = 0,
    } = args;
    const targetArwing = arwing || boundArwing;
    if (!activeSpec.enabled || !cubeRT || !waterReflections?.prepareExternalProxyScene || !targetArwing)
      return resetIdleStats(false);
    if (targetArwing !== boundArwing) bindArwing(targetArwing);
    if (!targetArwing.shipRoot?.visible || !resolveProbePosition(targetArwing, matrixFrameId))
      return resetIdleStats(false);
    if (deferredCaptureFrames > 0 && !forceFull) {
      deferredCaptureFrames--;
      resetIdleStats(rtInitialized);
      return syncDebugWorldCube(targetArwing);
    }
    if (forceFull) deferredCaptureFrames = 0;
    const plan = decideCaptureMode(state, altitudeFrame, forceFull, deferForWaterPass, waterInterval);
    if (plan.skip) {
      resetIdleStats(rtInitialized);
      return syncDebugWorldCube(targetArwing);
    }
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    cubeCam.position.copy(_probePos);
    cubeCam.updateMatrixWorld(true);
    const proxyHandle = waterReflections.prepareExternalProxyScene({
      ...args,
      arwing: targetArwing,
      waterY: plan.waterY,
      includeArwing: false,
      showWaterFloor: true,
      centerPos: _probePos,
    });
    if (plan.wantFull) {
      renderFaces(proxyHandle, 0, 6, true);
      finalizeTarget();
      needsFullCapture = false;
      deferredForCollision = false;
      if (plan.simFrozen) frozenCaptured = true;
      nextFace = 0;
      stats.fullCaptures++;
      stats.faceIndex = 5;
      stats.lastDrawCalls = proxyHandle.drawCalls * 6;
      stats.lastTriangles = proxyHandle.triangles * 6;
    } else {
      const face = nextFace;
      renderFaces(proxyHandle, face, 1, face === 5);
      deferredForCollision = false;
      nextFace = (face + 1) % 6;
      stats.faceIndex = face;
      stats.lastDrawCalls = proxyHandle.drawCalls;
      stats.lastTriangles = proxyHandle.triangles;
    }
    proxyHandle.restore();
    stats.active = rtInitialized;
    stats.lastPassMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    syncDebugWorldCube(targetArwing);
  }

  ensureTarget();

  return {
    syncSettings,
    bindArwing,
    setDebug: (mode) => {
      debugMode = stats.debug = Math.max(
        0,
        Math.min(MAX_DEBUG_MODE, Number.parseInt(/** @type {any} */ (mode), 10) || 0)
      );
      boundArwing?.setReflectionDebug?.(debugMode >= 1);
      syncDebugWorldCube(boundArwing);
    },
    setDeferredCapture: (frames = 0) => {
      deferredCaptureFrames = Math.max(0, Number.parseInt(/** @type {any} */ (frames), 10) || 0);
    },
    getDebugMode: () => debugMode,
    renderDebugOverlay: (rend = renderer) => {
      if (debugMode < 2 || !rend?.render || !rend?.getSize) return;
      if (!debugOverlay) debugOverlay = createDebugCrossOverlay();
      bindCubeUniforms(debugOverlay.uniforms);
      const prevAutoClear = rend.autoClear;
      const prevScissorTest = rend.getScissorTest?.() ?? false;
      rend.getViewport?.(_savedViewport);
      rend.getScissor?.(_savedScissor);
      const w = Math.max(1, _savedViewport.z || rend.domElement?.width || 1280);
      const boxW = Math.round(Math.min(340, Math.max(180, w * 0.26)));
      const boxH = Math.round((boxW * 3) / 4);
      const pad = Math.round(Math.max(12, Math.min(24, w * 0.016)));
      const ox = Math.max(0, w - boxW - pad);
      rend.autoClear = false;
      rend.setScissorTest?.(true);
      rend.setViewport?.(ox, pad, boxW, boxH);
      rend.setScissor?.(ox, pad, boxW, boxH);
      rend.render(debugOverlay.scene, debugOverlay.camera);
      rend.setViewport?.(_savedViewport);
      rend.setScissor?.(_savedScissor);
      rend.setScissorTest?.(prevScissorTest);
      rend.autoClear = prevAutoClear;
    },
    update,
    dispose: () => {
      boundArwing?.setReflectionDebug?.(false);
      disposeTarget();
      if (debugOverlay) {
        debugOverlay.geo.dispose();
        debugOverlay.mat.dispose();
        debugOverlay = null;
      }
      if (debugWorldCube) {
        scene?.remove?.(debugWorldCube.group);
        for (const r of [debugWorldCube.geo, debugWorldCube.mat, debugWorldCube.edgeGeo, debugWorldCube.wireMat])
          r.dispose();
        debugWorldCube = null;
      }
    },
    getStats: () => ({ ...stats }),
    getRenderTargets: () => (cubeRT ? [{ name: 'ship_refl_cube', rt: cubeRT, role: 'scene_3d' }] : []),
    getDebugState: () => ({ cubeRT, cubeCam, rtInitialized, activeSpec }),
  };
}
