import * as THREE from 'three';
import { resolveShipReflectionBudget } from '../core/gpuBudgets.js';
import { getStateCaps } from '../core/gameFsm.js';

const _probePos = new THREE.Vector3();
const _savedViewport = new THREE.Vector4();
const _savedScissor = new THREE.Vector4();

const CUBE_CROSS_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const CUBE_CROSS_FRAG = `
  uniform samplerCube uCubeMap;
  uniform float uHasCube;
  varying vec2 vUv;
  void main() {
    float cx = vUv.x * 4.0;
    float cy = (1.0 - vUv.y) * 3.0;
    int col = int(floor(cx));
    int row = int(floor(cy));
    vec2 f = vec2(fract(cx), fract(cy)) * 2.0 - 1.0;
    bool valid = false;
    vec3 dir = vec3(0.0, 1.0, 0.0);
    if (row == 0 && col == 1) {
      valid = true;
      dir = vec3(f.x, 1.0, f.y);
    } else if (row == 1 && col == 0) {
      valid = true;
      dir = vec3(-1.0, -f.y, f.x);
    } else if (row == 1 && col == 1) {
      valid = true;
      dir = vec3(f.x, -f.y, 1.0);
    } else if (row == 1 && col == 2) {
      valid = true;
      dir = vec3(1.0, -f.y, -f.x);
    } else if (row == 1 && col == 3) {
      valid = true;
      dir = vec3(-f.x, -f.y, -1.0);
    } else if (row == 2 && col == 1) {
      valid = true;
      dir = vec3(f.x, -1.0, -f.y);
    }
    if (!valid) {
      gl_FragColor = vec4(0.04, 0.07, 0.12, 0.45);
      return;
    }
    float edge = max(abs(f.x), abs(f.y));
    if (edge > 0.96) {
      gl_FragColor = vec4(0.22, 0.74, 0.97, 0.95);
      return;
    }
    vec3 colRgb = uHasCube > 0.5 ? textureLod(uCubeMap, normalize(dir), 0.0).rgb : vec3(0.08, 0.12, 0.18);
    colRgb = colRgb / (vec3(1.0) + colRgb);
    colRgb = pow(clamp(colRgb, 0.0, 1.0), vec3(1.0 / 2.2));
    gl_FragColor = vec4(colRgb, 1.0);
  }
`;

function createDebugCrossOverlay() {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = new THREE.PlaneGeometry(2, 2);
  const uniforms = {
    uCubeMap: { value: null },
    uHasCube: { value: 0.0 },
  };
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

const CUBE_3D_VERT = `
  varying vec3 vCubeDir;
  void main() {
    vCubeDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CUBE_3D_FRAG = `
  uniform samplerCube uCubeMap;
  uniform float uHasCube;
  varying vec3 vCubeDir;
  void main() {
    vec3 a = abs(vCubeDir);
    float m = max(a.x, max(a.y, a.z));
    vec3 n = a / max(0.0001, m);
    float edge2 = a.x >= m - 0.001 ? max(n.y, n.z) : (a.y >= m - 0.001 ? max(n.x, n.z) : max(n.x, n.y));
    if (edge2 > 0.965) {
      vec3 axisCol = a.x >= m - 0.001 ? vec3(1.0, 0.38, 0.32) : (a.y >= m - 0.001 ? vec3(0.32, 0.96, 0.56) : vec3(0.28, 0.78, 1.0));
      gl_FragColor = vec4(axisCol, 0.95);
      return;
    }
    vec3 dir = normalize(vCubeDir);
    vec3 colRgb = uHasCube > 0.5 ? textureLod(uCubeMap, dir, 0.0).rgb : vec3(0.08, 0.12, 0.18);
    colRgb = colRgb / (vec3(1.0) + colRgb);
    colRgb = pow(clamp(colRgb, 0.0, 1.0), vec3(1.0 / 2.2));
    gl_FragColor = vec4(colRgb, 0.84);
  }
`;

function createDebugWorldCube(targetScene) {
  const size = 7.4;
  const geo = new THREE.BoxGeometry(size, size, size);
  const edgeGeo = new THREE.EdgesGeometry(geo);
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  const uniforms = {
    uCubeMap: { value: null },
    uHasCube: { value: 0.0 },
  };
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
  group.add(boxMesh);

  const wireMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const wire = new THREE.LineSegments(edgeGeo, wireMat);
  wire.frustumCulled = false;
  wire.renderOrder = 56;
  group.add(wire);

  targetScene?.add?.(group);
  return { group, geo, mat, edgeGeo, wireMat, uniforms };
}

/**
 * Builds mipmap dimension descriptors for a hardware-mipmapped WebGL2 CubeTexture so
 * Three.js r187 treats it as a native `ENVMAP_TYPE_PMREM` cube sampler (`textureLod`)
 * without triggering the 8.4 MB `PMREMGenerator` fallback.
 */
export function buildCubeMipDescriptors(size) {
  const safeSize = Math.max(8, size | 0);
  const levels = Math.max(2, Math.floor(Math.log2(safeSize)));
  const out = [];
  for (let lod = 0; lod < levels; lod++) {
    const dim = Math.max(1, safeSize >> lod);
    out.push({ width: dim, height: dim });
  }
  return out;
}

function canUseHalfFloatCube(renderer) {
  if (!renderer?.extensions?.has) return false;
  return Boolean(renderer.extensions.has('EXT_color_buffer_float'));
}

function estimateCubeVramKB(size, halfFloat) {
  if (!size) return 0;
  const px = size * size * 6;
  const colorBytes = Math.round(px * (halfFloat ? 8 : 4) * (4 / 3));
  const depthBytes = px * 4;
  return Math.round((colorBytes + depthBytes) / 1024);
}

/**
 * Time-sliced 360° Dynamic Ship Environment Reflection System:
 * - Captures live sky dome, biome water floor, scenery/obstacles, bosses, and enemies
 *   from the Arwing's world position by reusing `waterReflections`'s low-poly proxy scene
 *   (zero duplicate proxy geometry, Arwing proxy hidden to guarantee zero self-occlusion).
 * - Renders 1 cube face per update step (full 360° every 6 faces, hardware `gl.generateMipmap`
 *   only on face 5 completion) into a compact WebGLCubeRenderTarget (`32px`/`64px`/`128px`).
 * - Applies exclusively to Arwing PBR hull & canopy materials via `arwing.setEnvMap(tex)`.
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
    lastDrawCalls: 0,
    lastTriangles: 0,
    lastPassMs: 0,
    vramKB: 0,
  };

  function disposeTarget() {
    if (boundArwing?.setEnvMap) boundArwing.setEnvMap(null);
    if (cubeRT) {
      cubeRT.dispose();
      cubeRT = null;
    }
    cubeCam = null;
    rtInitialized = false;
    activeMaxLod = 0;
    stats.active = false;
    stats.vramKB = 0;
  }

  function ensureTarget() {
    if (!activeSpec.enabled || activeSpec.size <= 0) {
      disposeTarget();
      return;
    }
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
    cubeCam = new THREE.CubeCamera(0.4, 520, cubeRT);
    cubeCam.coordinateSystem = renderer?.coordinateSystem ?? THREE.WebGLCoordinateSystem;
    cubeCam.updateCoordinateSystem();
    nextFace = 0;
    framesSinceFace = 0;
    needsFullCapture = true;
    frozenCaptured = false;
    stats.halfFloat = wantHalf;
    stats.vramKB = estimateCubeVramKB(activeSpec.size, wantHalf);
  }

  function syncSettings(cfg) {
    const nextSpec = resolveShipReflectionBudget(cfg);
    const changed =
      nextSpec.mode !== activeSpec.mode ||
      nextSpec.size !== activeSpec.size ||
      nextSpec.interval !== activeSpec.interval ||
      nextSpec.halfFloat !== activeSpec.halfFloat;
    activeSpec = nextSpec;
    stats.enabled = activeSpec.enabled;
    stats.mode = activeSpec.mode;
    stats.size = activeSpec.size;
    stats.interval = activeSpec.interval;
    if (changed || (activeSpec.enabled && !cubeRT)) {
      ensureTarget();
    }
  }

  function bindArwing(arwing) {
    boundArwing = arwing || null;
    if (!boundArwing?.setEnvMap) return false;
    if (rtInitialized && cubeRT && activeSpec.enabled) {
      boundArwing.setEnvMap(cubeRT.texture, activeMaxLod);
    } else {
      boundArwing.setEnvMap(null, 0);
    }
    boundArwing.setReflectionDebug?.(debugMode >= 1);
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
    debugWorldCube.uniforms.uCubeMap.value = rtInitialized && cubeRT ? cubeRT.texture : null;
    debugWorldCube.uniforms.uHasCube.value = rtInitialized && cubeRT ? 1.0 : 0.0;
  }

  function setDebug(mode) {
    const next = Math.max(0, Math.min(3, Number.parseInt(mode, 10) || 0));
    debugMode = next;
    stats.debug = next;
    boundArwing?.setReflectionDebug?.(next >= 1);
    syncDebugWorldCube(boundArwing);
  }

  function renderDebugOverlay(rend = renderer) {
    if (debugMode < 2 || !rend?.render || !rend?.getSize) return;
    if (!debugOverlay) debugOverlay = createDebugCrossOverlay();
    debugOverlay.uniforms.uCubeMap.value = rtInitialized && cubeRT ? cubeRT.texture : null;
    debugOverlay.uniforms.uHasCube.value = rtInitialized && cubeRT ? 1.0 : 0.0;

    const prevAutoClear = rend.autoClear;
    const prevScissorTest = rend.getScissorTest?.() ?? false;
    rend.getViewport?.(_savedViewport);
    rend.getScissor?.(_savedScissor);

    const w = Math.max(1, _savedViewport.z || rend.domElement?.width || 1280);
    const boxW = Math.round(Math.min(340, Math.max(180, w * 0.26)));
    const boxH = Math.round((boxW * 3) / 4);
    const pad = Math.round(Math.max(12, Math.min(24, w * 0.016)));
    const ox = Math.max(0, w - boxW - pad);
    const oy = pad;

    rend.autoClear = false;
    rend.setScissorTest?.(true);
    rend.setViewport?.(ox, oy, boxW, boxH);
    rend.setScissor?.(ox, oy, boxW, boxH);
    rend.render(debugOverlay.scene, debugOverlay.camera);
    rend.setViewport?.(_savedViewport);
    rend.setScissor?.(_savedScissor);
    rend.setScissorTest?.(prevScissorTest);
    rend.autoClear = prevAutoClear;
  }

  function dispose() {
    boundArwing?.setReflectionDebug?.(false);
    disposeTarget();
    if (debugOverlay) {
      debugOverlay.geo.dispose();
      debugOverlay.mat.dispose();
      debugOverlay = null;
    }
    if (debugWorldCube) {
      scene?.remove?.(debugWorldCube.group);
      debugWorldCube.geo.dispose();
      debugWorldCube.mat.dispose();
      debugWorldCube.edgeGeo.dispose();
      debugWorldCube.wireMat.dispose();
      debugWorldCube = null;
    }
  }

  function finalizeInitializedTarget() {
    if (rtInitialized || !cubeRT) return;
    const mips = buildCubeMipDescriptors(activeSpec.size);
    cubeRT.texture.isPMREMTexture = true;
    cubeRT.texture.mipmaps = mips;
    activeMaxLod = mips.length - 1;
    rtInitialized = true;
    boundArwing?.setEnvMap?.(cubeRT.texture, activeMaxLod);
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
      const isLast = i === faceCount - 1;
      cubeRT.texture.mipmapsAutoUpdate = Boolean(isLast && generateMipsOnLast);
      renderer.setRenderTarget(cubeRT, face, 0);
      renderer.clear?.(true, true, false);
      renderer.render(proxyHandle.scene, cubeCam.children[face]);
    }

    renderer.setRenderTarget(prevRT, prevFace, prevMip);
    cubeRT.texture.mipmapsAutoUpdate = false;
    renderer.autoClear = prevAutoClear;
    if (renderer.xr && prevXr !== undefined) renderer.xr.enabled = prevXr;
  }

  function resolveProbePosition(arwing, matrixFrameId = 0) {
    const preSynced = matrixFrameId > 0 && arwing?.shipRoot?.userData?._matrixFrameId === matrixFrameId;
    if (arwing?.rollSpinPivot) {
      if (!preSynced) arwing.rollSpinPivot.updateMatrixWorld(true);
      _probePos.setFromMatrixPosition(arwing.rollSpinPivot.matrixWorld);
      _probePos.y += 0.35;
      return true;
    }
    if (arwing?.shipRoot) {
      if (!preSynced) arwing.shipRoot.updateMatrixWorld(true);
      _probePos.setFromMatrixPosition(arwing.shipRoot.matrixWorld);
      _probePos.y += 0.35;
      return true;
    }
    return false;
  }

  function resetIdleStats(activeFlag) {
    stats.active = activeFlag;
    stats.lastDrawCalls = 0;
    stats.lastTriangles = 0;
    stats.lastPassMs = 0;
  }

  function decideCaptureMode(state, forceFull) {
    const level = state?.level || 1;
    const waterY = (state?.plateauY || 0) >= 7 ? 14.0 : 0.0;
    if (level !== lastLevel || waterY !== lastWaterY) {
      lastLevel = level;
      lastWaterY = waterY;
      needsFullCapture = true;
    }
    const simFrozen = Boolean(getStateCaps(state?.fsm?.current).simFrozen);
    if (!simFrozen) frozenCaptured = false;
    const wantFull = forceFull || needsFullCapture || (simFrozen && !frozenCaptured);
    if (!wantFull && simFrozen && frozenCaptured) return { skip: true, wantFull: false, waterY, simFrozen };
    if (!wantFull && activeSpec.interval > 1 && framesSinceFace + 1 < activeSpec.interval) {
      framesSinceFace++;
      return { skip: true, wantFull: false, waterY, simFrozen };
    }
    framesSinceFace = 0;
    return { skip: false, wantFull, waterY, simFrozen };
  }

  function update({
    state,
    arwing = null,
    arenas = null,
    boss = null,
    canyonBoss = null,
    boaBoss = null,
    sunLight = null,
    hemiLight = null,
    forceFull = false,
    matrixFrameId = 0,
  }) {
    const targetArwing = arwing || boundArwing;
    if (!activeSpec.enabled || !cubeRT || !waterReflections?.prepareExternalProxyScene || !targetArwing) {
      resetIdleStats(false);
      return;
    }
    if (targetArwing !== boundArwing) bindArwing(targetArwing);
    if (!targetArwing.shipRoot?.visible || !resolveProbePosition(targetArwing, matrixFrameId)) {
      resetIdleStats(false);
      return;
    }

    if (deferredCaptureFrames > 0 && !forceFull) {
      deferredCaptureFrames--;
      resetIdleStats(rtInitialized);
      syncDebugWorldCube(targetArwing);
      return;
    }
    if (forceFull) deferredCaptureFrames = 0;

    const plan = decideCaptureMode(state, forceFull);
    if (plan.skip) {
      resetIdleStats(rtInitialized);
      syncDebugWorldCube(targetArwing);
      return;
    }

    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    cubeCam.position.copy(_probePos);
    cubeCam.updateMatrixWorld(true);

    const proxyHandle = waterReflections.prepareExternalProxyScene({
      state,
      arwing: targetArwing,
      arenas,
      boss,
      canyonBoss,
      boaBoss,
      sunLight,
      hemiLight,
      waterY: plan.waterY,
      includeArwing: false,
      showWaterFloor: true,
      centerPos: _probePos,
    });

    if (plan.wantFull) {
      renderFaces(proxyHandle, 0, 6, true);
      finalizeInitializedTarget();
      needsFullCapture = false;
      if (plan.simFrozen) frozenCaptured = true;
      nextFace = 0;
      stats.fullCaptures++;
      stats.faceIndex = 5;
      stats.lastDrawCalls = proxyHandle.drawCalls * 6;
      stats.lastTriangles = proxyHandle.triangles * 6;
    } else {
      const face = nextFace;
      renderFaces(proxyHandle, face, 1, face === 5);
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

  function setDeferredCapture(frames = 0) {
    deferredCaptureFrames = Math.max(0, Number.parseInt(frames, 10) || 0);
  }

  ensureTarget();

  return {
    syncSettings,
    bindArwing,
    setDebug,
    setDeferredCapture,
    getDebugMode: () => debugMode,
    renderDebugOverlay,
    update,
    dispose,
    getStats: () => ({ ...stats }),
    getRenderTargets: () => (cubeRT ? [{ name: 'ship_refl_cube', rt: cubeRT, role: 'scene_3d' }] : []),
    getDebugState: () => ({ cubeRT, cubeCam, rtInitialized, activeSpec }),
  };
}
