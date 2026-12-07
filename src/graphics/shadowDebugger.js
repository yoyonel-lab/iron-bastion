import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CORRIDOR_SHADOW_MIN_Z, CORRIDOR_SHADOW_MAX_Z, SHARED_STATIC_SHADOW_UNIFORMS } from './staticShadows.js';
import { SHARED_HORIZON_UNIFORMS, syncLegacyShadowFastDefines } from './materials.js';
import { createMicroPatchOverlay, createDepthPipOverlay } from './shadowLixelViz.js';
import { createShadowRoleVisualizer, ROLE_VIEW_MODE_UNIFORM } from './shadowRoleViz.js';

const FRUSTUM_EDGES = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

const NDC_CORNERS = [
  new THREE.Vector3(-1, -1, -1),
  new THREE.Vector3(1, -1, -1),
  new THREE.Vector3(1, 1, -1),
  new THREE.Vector3(-1, 1, -1),
  new THREE.Vector3(-1, -1, 1),
  new THREE.Vector3(1, -1, 1),
  new THREE.Vector3(1, 1, 1),
  new THREE.Vector3(-1, 1, 1),
];

const _invMat = new THREE.Matrix4();
const _vSize = new THREE.Vector2();

function createWireBoxHelper(hex, opacity = 0.92) {
  const verts = new Float32Array(FRUSTUM_EDGES.length * 2 * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  const mat = new THREE.LineBasicMaterial({
    color: hex,
    transparent: true,
    opacity,
    depthTest: true,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  lines.renderOrder = 40;
  return { lines, geo, mat, verts };
}

function updateFrustumWire(helper, cam, farCap = null) {
  if (!cam) {
    helper.lines.visible = false;
    return;
  }
  const savedFar = cam.far;
  if (farCap !== null && cam.isPerspectiveCamera && cam.far > farCap) {
    cam.far = farCap;
    cam.updateProjectionMatrix();
  }
  cam.updateMatrixWorld(true);
  _invMat.multiplyMatrices(cam.matrixWorld, cam.projectionMatrixInverse);
  if (savedFar !== cam.far) {
    cam.far = savedFar;
    cam.updateProjectionMatrix();
  }

  const pts = NDC_CORNERS.map((c) => c.clone().applyMatrix4(_invMat));
  let k = 0;
  for (let i = 0; i < FRUSTUM_EDGES.length; i++) {
    const a = pts[FRUSTUM_EDGES[i][0]];
    const b = pts[FRUSTUM_EDGES[i][1]];
    helper.verts[k++] = a.x;
    helper.verts[k++] = a.y;
    helper.verts[k++] = a.z;
    helper.verts[k++] = b.x;
    helper.verts[k++] = b.y;
    helper.verts[k++] = b.z;
  }
  helper.geo.attributes.position.needsUpdate = true;
  helper.lines.visible = true;
}

function createAnchorBeacon(hex) {
  const geo = new THREE.BufferGeometry();
  const verts = new Float32Array([0, 0, 0, 0, 36, 0, -2.5, 36, 0, 2.5, 36, 0, 0, 36, -2.5, 0, 36, 2.5]);
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  const mat = new THREE.LineBasicMaterial({ color: hex, depthTest: false, transparent: true, opacity: 0.95 });
  const line = new THREE.LineSegments(geo, mat);
  line.frustumCulled = false;
  line.renderOrder = 42;
  return { line, geo, mat };
}

function createCorridorBoundsLines() {
  const x0 = -56;
  const x1 = 48;
  const y = 0.35;
  const zMin = CORRIDOR_SHADOW_MIN_Z;
  const zMax = CORRIDOR_SHADOW_MAX_Z;
  const zGhost = zMin - 100;
  const verts = new Float32Array([
    x0,
    y,
    zMin,
    x1,
    y,
    zMin,
    x1,
    y,
    zMin,
    x1,
    y,
    zMax,
    x1,
    y,
    zMax,
    x0,
    y,
    zMax,
    x0,
    y,
    zMax,
    x0,
    y,
    zMin,
    x0,
    y,
    zGhost,
    x1,
    y,
    zGhost,
    x0,
    y,
    zMin,
    x0,
    y,
    zGhost,
    x1,
    y,
    zMin,
    x1,
    y,
    zGhost,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  const mat = new THREE.LineBasicMaterial({ color: 0xfb923c, transparent: true, opacity: 0.65 });
  const line = new THREE.LineSegments(geo, mat);
  line.frustumCulled = false;
  line.renderOrder = 39;
  return { line, geo, mat };
}

function createPipFrameOverlay() {
  const sc = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const verts = new Float32Array([
    -0.995, -0.99, 0, 0.995, -0.99, 0, 0.995, -0.99, 0, 0.995, 0.99, 0, 0.995, 0.99, 0, -0.995, 0.99, 0, -0.995,
    0.99, 0, -0.995, -0.99, 0,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false, depthWrite: false });
  const line = new THREE.LineSegments(geo, mat);
  sc.add(line);
  return { sc, cam, geo, mat };
}

/**
 * Lazy-allocated in-game Shadow Debugger (`F6`):
 * - 3rd free observation camera + optional live Player Cam PiP
 * - View frustum (cyan), Static Light frustum (amber) + ghost span, Dynamic Boss Light frustum (magenta)
 * - Periodic scroll anchor beacons
 * - Post-render Depth Shadow Map PiP (Static + Boss) with projected Player frustum
 * - GPU Lixel visualization (Surface 1:1 grid + 3D Impact Voxels / Extruded Shadow Columns, Overview & 1:1 ROI 64x64)
 * Strictly 0 GPU/VRAM/CPU overhead while disabled.
 */
export function createShadowDebugger({
  scene,
  renderer,
  playerCamera,
  postfx,
  staticShadows,
  contactAo = null,
  oceanMat = null,
  waterVfx = null,
  arwing = null,
  arenas = null,
  boss,
  canyonBoss,
  boaBoss,
  sceneryList = null,
  canyonSceneryList = null,
  jungleSceneryList = null,
  state,
}) {
  let enabled = false;
  let allocated = false;

  const opts = {
    useThirdCam: false,
    camPreset: 'overview',
    showPlayerPip: true,
    showFrustums: true,
    showDepthPip: true,
    depthTurbo: true,
    lixelSurfaceMode: 0, // 0=off, 1=static, 2=boss
    microPatchMode: 0, // 0=off, 1=surface occl+recv, 2=3D flat micro-patches (Atty 06), 3=3D + receivers
    microPatchGridDiv: 8, // 1 | 2 | 4 | 8 | 16
    microPatchXRay: false,
    hideOccluders: true, // replaces occluders by flat light-aligned micro-patches (Atty et al. Fig. 1 right & Fig. 10c)
    lixelSource: 'static', // 'static' | 'boss'
    roleViewMode: 'off', // 'off' | 'all' | 'occluders' | 'receivers'
    shadowMaskOnly: false,
  };

  let rootGroup = null;
  let debugCamera = null;
  let debugOrbit = null;
  let playerFrustum = null;
  let staticFrustum = null;
  let bossFrustum = null;
  let corridorBounds = null;
  let anchorA = null;
  let anchorB = null;
  let microPatch = null;
  let depthPip = null;
  let pipFrame = null;
  let roleViz = null;
  let savedFogFar = null;
  let hiddenOccluderPairs = [];

  function restoreHiddenOccluders() {
    for (let i = 0; i < hiddenOccluderPairs.length; i++) {
      hiddenOccluderPairs[i][0].visible = hiddenOccluderPairs[i][1];
    }
    hiddenOccluderPairs.length = 0;
  }

  function hideOneOccluder(obj) {
    if (!obj || !obj.visible) return;
    hiddenOccluderPairs.push([obj, true]);
    obj.visible = false;
  }

  function hideSceneryListOccluders(list) {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) hideOneOccluder(list[i]?.mesh);
    const insts = list.instancedMeshes;
    if (Array.isArray(insts)) {
      for (let i = 0; i < insts.length; i++) hideOneOccluder(insts[i]);
    }
    hideOneOccluder(list.bossBackdrop);
  }

  function resolveActiveSceneryList(lvl) {
    if (lvl === 3) return jungleSceneryList;
    if (lvl === 2) return canyonSceneryList;
    return sceneryList;
  }

  function resolveActiveBossObj(lvl) {
    if (lvl === 3) return boaBoss;
    if (lvl === 2) return canyonBoss;
    return boss;
  }

  function hideActiveOccluders() {
    restoreHiddenOccluders();
    if (!enabled || !opts.hideOccluders || opts.microPatchMode < 2) return;
    const lvl = state?.level || 1;
    if (opts.lixelSource === 'boss') {
      hideOneOccluder(resolveActiveBossObj(lvl)?.root);
      return;
    }
    hideSceneryListOccluders(resolveActiveSceneryList(lvl));
    if (lvl === 1 && state?.fsm?.activePhase === 2) hideOneOccluder(boss?.root);
  }

  function applyThirdCamRenderOverrides(active) {
    SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value = active ? 1.0 : 0.0;
    if (state) state.debugThirdCamActive = active;
    if (!scene?.fog) return;
    if (active) {
      if (savedFogFar === null) savedFogFar = scene.fog.far;
      scene.fog.far = 1600;
    } else if (savedFogFar !== null) {
      scene.fog.far = savedFogFar;
      savedFogFar = null;
    }
  }

  function ensureAllocated() {
    if (allocated) return;
    allocated = true;
    rootGroup = new THREE.Group();
    rootGroup.name = 'ShadowDebuggerRoot';
    rootGroup.visible = false;

    const aspect = playerCamera?.aspect || 16 / 9;
    debugCamera = new THREE.PerspectiveCamera(52, aspect, 0.5, 1600);
    if (renderer?.domElement) {
      debugOrbit = new OrbitControls(debugCamera, renderer.domElement);
      debugOrbit.enableDamping = true;
      debugOrbit.dampingFactor = 0.08;
      debugOrbit.minDistance = 4;
      debugOrbit.maxDistance = 680;
      debugOrbit.enabled = false;
    }

    playerFrustum = createWireBoxHelper(0x38bdf8, 0.95);
    staticFrustum = createWireBoxHelper(0xf59e0b, 0.9);
    bossFrustum = createWireBoxHelper(0xec4899, 0.95);
    corridorBounds = createCorridorBoundsLines();
    anchorA = createAnchorBeacon(0x4ade80);
    anchorB = createAnchorBeacon(0xfacc15);
    microPatch = createMicroPatchOverlay();
    depthPip = createDepthPipOverlay();
    pipFrame = createPipFrameOverlay();
    roleViz = createShadowRoleVisualizer({
      scene,
      staticShadows,
      contactAo,
      oceanMat,
      waterVfx,
      arwing,
      arenas,
      boss,
      canyonBoss,
      boaBoss,
      sceneryList,
      canyonSceneryList,
      jungleSceneryList,
      state,
      getIgnoreRoot: () => rootGroup,
    });

    rootGroup.add(
      playerFrustum.lines,
      staticFrustum.lines,
      bossFrustum.lines,
      corridorBounds.line,
      anchorA.line,
      anchorB.line
    );
    scene.add(rootGroup);
    applyCameraPreset('overview');
  }

  function applyCameraPreset(preset) {
    opts.camPreset = preset;
    if (!debugCamera) return;
    const py = state?.plateauY || 0;
    const target = new THREE.Vector3(0, py + 6, -60);
    if (preset === 'overview') {
      debugCamera.position.set(110, py + 150, 55);
      target.set(0, py + 4, -120);
    } else if (preset === 'side') {
      debugCamera.position.set(145, py + 34, -55);
      target.set(0, py + 8, -55);
    } else if (preset === 'light_eye') {
      const sun = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowSunDir.value;
      target.set(0, py + 6, -65);
      debugCamera.position.copy(target).addScaledVector(sun, 185);
    } else if (preset === 'boss_focus') {
      const b = state?.level === 3 ? boaBoss : state?.level === 2 ? canyonBoss : boss;
      const bz = b?.root?.visible ? b.root.position.z : -60;
      target.set(0, py + 8, bz);
      debugCamera.position.set(34, py + 40, bz + 62);
    }
    debugCamera.lookAt(target);
    if (debugOrbit) {
      debugOrbit.target.copy(target);
      debugOrbit.update();
    }
  }

  let photoSuspended = false;

  function syncUniformsAndCamera() {
    const uOpt = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value;
    if (!enabled) {
      restoreHiddenOccluders();
      roleViz?.restoreOverrides?.();
      uOpt.x = 0;
      uOpt.z = 0;
      uOpt.w = 0;
      applyThirdCamRenderOverrides(false);
      if (allocated) {
        rootGroup.visible = false;
        microPatch?.releaseDepthRT?.();
        if (debugOrbit) debugOrbit.enabled = false;
      }
      postfx?.setCamera?.(playerCamera);
      staticShadows?.setDebug?.(false);
      staticShadows?.setHwPcfSuspended?.(false);
      syncLegacyShadowFastDefines(scene, Boolean(staticShadows?.getStats?.()?.hwPcf));
      return;
    }
    ensureAllocated();
    staticShadows?.setHwPcfSuspended?.(true);
    syncLegacyShadowFastDefines(scene, false);
    const effectiveThirdCam = Boolean(opts.useThirdCam && !photoSuspended);
    rootGroup.visible = true;
    uOpt.x = opts.lixelSurfaceMode;
    uOpt.z = effectiveThirdCam ? 1.0 : 0.0;
    uOpt.w = ROLE_VIEW_MODE_UNIFORM[opts.roleViewMode] || 0.0;
    if (opts.roleViewMode === 'off') roleViz?.restoreOverrides?.();
    applyThirdCamRenderOverrides(effectiveThirdCam);
    staticShadows?.setDebug?.(opts.shadowMaskOnly);

    if (effectiveThirdCam) {
      debugCamera.aspect = playerCamera?.aspect || 16 / 9;
      debugCamera.updateProjectionMatrix();
      postfx?.setCamera?.(debugCamera);
      if (debugOrbit) debugOrbit.enabled = true;
    } else {
      postfx?.setCamera?.(playerCamera);
      if (debugOrbit) debugOrbit.enabled = false;
    }
  }

  function setPhotoSuspend(suspended) {
    const next = Boolean(suspended);
    if (photoSuspended === next) return;
    photoSuspended = next;
    syncUniformsAndCamera();
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    syncUniformsAndCamera();
    return enabled;
  }

  function setOption(key, value) {
    if (!(key in opts)) return;
    opts[key] = value;
    if (key === 'camPreset') applyCameraPreset(value);
    if (key === 'microPatchMode' && value <= 0) microPatch?.releaseDepthRT?.();
    syncUniformsAndCamera();
  }

  function updateAnchors(debugState) {
    const rec = debugState?.activeRecord;
    const show = Boolean(opts.showFrustums && debugState?.bakedPeriodic && rec);
    anchorA.line.visible = show && Boolean(rec?.anchorSlot);
    anchorB.line.visible = show && Boolean(rec?.anchorSlotAlt);
    if (anchorA.line.visible) {
      const p = rec.anchorSlot.currPos || rec.anchorSlot.mesh.position;
      anchorA.line.position.set(p.x, state?.plateauY || 0, p.z);
    }
    if (anchorB.line.visible) {
      const p = rec.anchorSlotAlt.currPos || rec.anchorSlotAlt.mesh.position;
      anchorB.line.position.set(p.x, state?.plateauY || 0, p.z);
    }
  }

  function update() {
    if (!enabled || !allocated) return;
    if (opts.useThirdCam) {
      if (debugCamera.aspect !== playerCamera.aspect) {
        debugCamera.aspect = playerCamera.aspect;
        debugCamera.updateProjectionMatrix();
      }
      debugOrbit?.update?.();
    }

    const debugState = staticShadows?.getDebugState?.();
    const stats = staticShadows?.getStats?.();

    const showF = opts.showFrustums;
    if (showF && debugState) {
      updateFrustumWire(playerFrustum, playerCamera, 310);
      updateFrustumWire(staticFrustum, debugState.shadowCamera, null);
      if (stats?.bossShadowActive && debugState.boss?.bossCamera) {
        updateFrustumWire(bossFrustum, debugState.boss.bossCamera, null);
      } else {
        bossFrustum.lines.visible = false;
      }
      corridorBounds.line.visible = Boolean(debugState.bakedPeriodic);
      corridorBounds.line.position.y = state?.plateauY || 0;
    } else {
      playerFrustum.lines.visible = false;
      staticFrustum.lines.visible = false;
      bossFrustum.lines.visible = false;
      corridorBounds.line.visible = false;
    }
    updateAnchors(debugState);
    hideActiveOccluders();
    roleViz?.applyOverrides?.(opts.roleViewMode);
  }

  function renderPlayerPip(rend) {
    if (!opts.useThirdCam || !opts.showPlayerPip || !playerCamera) return;
    rend.getSize(_vSize);
    const w = _vSize.x;
    const h = _vSize.y;
    const pipW = Math.min(288, Math.round(w * 0.225));
    const pipH = Math.round(pipW / (playerCamera.aspect || 16 / 9));
    const x = w - pipW - 12;
    const y = Math.max(12, h - pipH - 134);

    const prevRootVis = rootGroup.visible;
    const prevNoFade = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.z;
    const prevRoleMode = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.w;
    const prevDissolveOff = SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value;
    const prevFogFar = scene?.fog ? scene.fog.far : null;
    const prevAutoClear = rend.autoClear;
    const prevScissor = rend.getScissorTest?.() ?? false;

    rootGroup.visible = false;
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.z = 0.0;
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.w = 0.0;
    SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value = 0.0;
    if (scene?.fog && savedFogFar !== null) scene.fog.far = savedFogFar;
    rend.autoClear = false;
    rend.setScissorTest?.(true);
    rend.setViewport(x, y, pipW, pipH);
    rend.setScissor(x, y, pipW, pipH);
    rend.clear(true, true, false);
    rend.render(scene, playerCamera);
    rend.render(pipFrame.sc, pipFrame.cam);

    rootGroup.visible = prevRootVis;
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.z = prevNoFade;
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.w = prevRoleMode;
    SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value = prevDissolveOff;
    if (scene?.fog && prevFogFar !== null) scene.fog.far = prevFogFar;
    rend.setScissorTest?.(prevScissor);
    rend.setViewport(0, 0, w, h);
    rend.autoClear = prevAutoClear;
  }

  function renderOverlay(rend) {
    if (!enabled || !allocated) return;
    const debugState = staticShadows?.getDebugState?.();
    const stats = staticShadows?.getStats?.();
    if (opts.microPatchMode > 0) {
      microPatch.render(rend, {
        scene,
        activeCam: opts.useThirdCam ? debugCamera : playerCamera,
        mode: opts.microPatchMode,
        source: opts.lixelSource,
        gridDiv: opts.microPatchGridDiv,
        xray: opts.microPatchXRay,
        debugState,
        stats,
        hideObjects: [rootGroup],
      });
    }
    // Restore original occluders & materials before rendering Player PiP (gives side-by-side live reference!)
    restoreHiddenOccluders();
    roleViz?.restoreOverrides?.();
    renderPlayerPip(rend);
    if (opts.showDepthPip) {
      depthPip.render(rend, {
        debugState,
        stats,
        playerCam: playerCamera,
        turbo: opts.depthTurbo,
      });
    }
  }

  function dispose() {
    setEnabled(false);
    if (!allocated) return;
    scene.remove(rootGroup);
    for (const h of [playerFrustum, staticFrustum, bossFrustum]) {
      h.geo.dispose();
      h.mat.dispose();
    }
    corridorBounds.geo.dispose();
    corridorBounds.mat.dispose();
    anchorA.geo.dispose();
    anchorA.mat.dispose();
    anchorB.geo.dispose();
    anchorB.mat.dispose();
    microPatch.dispose();
    depthPip.dispose();
    pipFrame.geo.dispose();
    pipFrame.mat.dispose();
    roleViz?.dispose?.();
    roleViz = null;
    debugOrbit?.dispose?.();
    allocated = false;
  }

  return {
    setEnabled,
    toggle: () => setEnabled(!enabled),
    isEnabled: () => enabled,
    isAllocated: () => allocated,
    setOption,
    setPhotoSuspend,
    applyCameraPreset,
    getOptions: () => ({ ...opts }),
    getState: () => ({
      enabled,
      allocated,
      useThirdCam: Boolean(opts.useThirdCam && !photoSuspended),
      photoSuspended,
      debugOrbitEnabled: Boolean(debugOrbit?.enabled),
    }),
    getDebugCamera: () => debugCamera,
    getRenderTargets: () => (allocated && microPatch?.getRenderTargets ? microPatch.getRenderTargets() : []),
    getParticipationReport: () => (allocated && roleViz ? roleViz.computeParticipationReport() : null),
    update,
    renderOverlay,
    dispose,
  };
}
