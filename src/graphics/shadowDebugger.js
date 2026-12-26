// @ts-check
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { resolveAltitudeFrame, resolveRenderFloorY } from '../core/altitudeContract.js';
import {
  CORRIDOR_SHADOW_MIN_Z,
  CORRIDOR_SHADOW_MAX_Z,
  SHARED_STATIC_SHADOW_UNIFORMS,
} from './staticShadowShader.js';
import { SHARED_HORIZON_UNIFORMS } from './surfaceFxShader.js';
import { createMicroPatchOverlay, createDepthPipOverlay } from './shadowLixelViz.js';
import { createShadowRoleVisualizer, ROLE_VIEW_MODE_UNIFORM } from './shadowRoleViz.js';

const FRUSTUM_EDGES = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
const NDC_ORDER = [0, 1, 3, 2, 4, 5, 7, 6].map(
  (i) => new THREE.Vector3(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1)
);
const _invMat = new THREE.Matrix4();
const _vSize = new THREE.Vector2();

function makeLines(verts, matOpts, renderOrder = 40) {
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(verts, 3));
  const mat = new THREE.LineBasicMaterial(matOpts);
  const lines = Object.assign(new THREE.LineSegments(geo, mat), { frustumCulled: false, renderOrder });
  return { lines, line: lines, geo, mat, verts };
}
function createCorridorBoundsLines() {
  const [x0, x1, y] = [-56, 48, 0.35];
  const [z0, z1, zg] = [CORRIDOR_SHADOW_MIN_Z, CORRIDOR_SHADOW_MAX_Z, CORRIDOR_SHADOW_MIN_Z - 100];
  const [xs, zs] = [
    [x0, x1],
    [z0, z1, zg],
  ];
  const ix = [0, 0, 1, 0, 1, 0, 1, 1, 1, 1, 0, 1, 0, 1, 0, 0, 0, 2, 1, 2, 0, 0, 0, 2, 1, 0, 1, 2];
  const v = new Float32Array((ix.length / 4) * 6);
  for (let i = 0; i < ix.length; i += 4)
    v.set([xs[ix[i]], y, zs[ix[i + 1]], xs[ix[i + 2]], y, zs[ix[i + 3]]], (i / 4) * 6);
  return makeLines(v, { color: 0xfb923c, transparent: true, opacity: 0.65 }, 39);
}
function createPipFrameOverlay() {
  const [sc, cam] = [new THREE.Scene(), new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)];
  const h = makeLines(
    new Float32Array([
      -0.995, -0.99, 0, 0.995, -0.99, 0, 0.995, -0.99, 0, 0.995, 0.99, 0, 0.995, 0.99, 0, -0.995, 0.99, 0, -0.995,
      0.99, 0, -0.995, -0.99, 0,
    ]),
    { color: 0x38bdf8, depthTest: false, depthWrite: false }
  );
  sc.add(h.line);
  return { sc, cam, geo: h.geo, mat: h.mat };
}
function updateFrustumWire(helper, cam, farCap = null) {
  if (!cam) return (helper.lines.visible = false);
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
  const pts = NDC_ORDER.map((c) => c.clone().applyMatrix4(_invMat));
  for (let i = 0; i < FRUSTUM_EDGES.length; i += 2) {
    const [a, b] = [pts[FRUSTUM_EDGES[i]], pts[FRUSTUM_EDGES[i + 1]]];
    helper.verts.set([a.x, a.y, a.z, b.x, b.y, b.z], i * 3);
  }
  helper.geo.attributes.position.needsUpdate = true;
  helper.lines.visible = true;
}

/**
 * Creates the lazy-allocated F6 Shadow Debugger & Lixel Inspector controller.
 * Allocates debug camera (`OrbitControls`), frustum/corridor wireframes, micro-patch raymarch overlay,
 * depth PiP panels, and participation role visualizer only upon first enable (`setEnabled(true)`).
 * Preserves scene fog/visibility/camera state when disabled or during Player PiP render passes.
 * @param {Record<string, any>} cfg - Scene, renderer, player camera, postfx, shadow system, bosses, scenery lists, and state.
 * @returns {{
 *   setEnabled: (next: boolean) => boolean,
 *   toggle: () => boolean,
 *   isEnabled: () => boolean,
 *   isAllocated: () => boolean,
 *   setOption: (key: string, value: any) => void,
 *   setPhotoSuspend: (suspended: boolean) => void,
 *   applyCameraPreset: (preset: string) => void,
 *   getOptions: () => Record<string, any>,
 *   getState: () => { enabled: boolean, allocated: boolean, useThirdCam: boolean, photoSuspended: boolean, debugOrbitEnabled: boolean },
 *   getDebugCamera: () => THREE.PerspectiveCamera | null,
 *   getRenderTargets: () => Array<{ name: string, rt: THREE.WebGLRenderTarget, role: string }>,
 *   getParticipationReport: () => Record<string, any> | null,
 *   update: () => void,
 *   renderOverlay: (rend: THREE.WebGLRenderer) => void,
 *   dispose: () => void,
 * }}
 */
export function createShadowDebugger(cfg) {
  const { scene, renderer, playerCamera, postfx, staticShadows, boss, canyonBoss, boaBoss, state } = cfg;
  let [enabled, allocated, photoSuspended, savedFogFar] = [false, false, false, null];
  const opts = { useThirdCam: false, camPreset: 'overview', showPlayerPip: true, showFrustums: true };
  Object.assign(opts, { showDepthPip: true, depthTurbo: true, lixelSurfaceMode: 0, microPatchMode: 0 });
  Object.assign(opts, { microPatchGridDiv: 8, microPatchXRay: false, hideOccluders: true });
  Object.assign(opts, { lixelSource: 'static', roleViewMode: 'off', shadowMaskOnly: false });
  const g = {};
  const hiddenOccluders = [];

  const restoreHiddenOccluders = () => {
    for (const [obj, vis] of hiddenOccluders) obj.visible = vis;
    hiddenOccluders.length = 0;
  };
  const hideOne = (obj) => {
    if (!obj?.visible) return;
    hiddenOccluders.push([obj, true]);
    obj.visible = false;
  };
  function hideActiveOccluders() {
    restoreHiddenOccluders();
    if (!enabled || !opts.hideOccluders || opts.microPatchMode < 2) return;
    const lvl = state?.level || 1;
    if (opts.lixelSource === 'boss') return hideOne([boss, canyonBoss, boaBoss][lvl - 1]?.root);
    /** @type {any[] & { instancedMeshes?: any[], bossBackdrop?: any }} */
    const list = [cfg.sceneryList, cfg.canyonSceneryList, cfg.jungleSceneryList][lvl - 1];
    if (Array.isArray(list)) {
      for (const s of list) hideOne(s?.mesh);
      for (const inst of list.instancedMeshes || []) hideOne(inst);
      hideOne(list.bossBackdrop);
    }
    if (lvl === 1 && state?.fsm?.activePhase === 2) hideOne(boss?.root);
  }
  function applyThirdCamOverrides(active) {
    SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value = active ? 1 : 0;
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
  /**
   * @param {string} preset
   * @param {number} py
   * @returns {[[number, number, number], [number, number, number]] | null}
   */
  function resolvePresetPose(preset, py) {
    if (preset === 'overview')
      return [
        [110, py + 150, 55],
        [0, py + 4, -120],
      ];
    if (preset === 'side')
      return [
        [145, py + 34, -55],
        [0, py + 8, -55],
      ];
    if (preset === 'boss_focus') {
      const b = state?.level === 3 ? boaBoss : state?.level === 2 ? canyonBoss : boss;
      const bz = b?.root?.visible ? b.root.position.z : -60;
      return [
        [34, py + 40, bz + 62],
        [0, py + 8, bz],
      ];
    }
    return null;
  }
  function applyCameraPreset(preset) {
    opts.camPreset = preset;
    if (!g.cam) return;
    const py = resolveRenderFloorY(state);
    const target = new THREE.Vector3(0, py + 6, -60);
    const pose = resolvePresetPose(preset, py);
    if (pose) {
      g.cam.position.set(...pose[0]);
      target.set(...pose[1]);
    } else if (preset === 'light_eye') {
      target.set(0, py + 6, -65);
      g.cam.position.copy(target).addScaledVector(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowSunDir.value, 185);
    }
    g.cam.lookAt(target);
    if (g.orbit) {
      g.orbit.target.copy(target);
      g.orbit.update();
    }
  }
  function ensureAllocated() {
    if (allocated) return;
    allocated = true;
    const wire = (c, o) =>
      makeLines(
        new Float32Array(72),
        { color: c, transparent: true, opacity: o, depthTest: true, depthWrite: false },
        40
      );
    const beacon = (c) =>
      makeLines(
        new Float32Array([0, 0, 0, 0, 36, 0, -2.5, 36, 0, 2.5, 36, 0, 0, 36, -2.5, 0, 36, 2.5]),
        { color: c, depthTest: false, transparent: true, opacity: 0.95 },
        42
      );
    g.root = Object.assign(new THREE.Group(), { name: 'ShadowDebuggerRoot', visible: false });
    g.cam = new THREE.PerspectiveCamera(52, playerCamera?.aspect || 16 / 9, 0.5, 1600);
    g.orbit = renderer?.domElement ? new OrbitControls(g.cam, renderer.domElement) : null;
    if (g.orbit)
      Object.assign(g.orbit, {
        enableDamping: true,
        dampingFactor: 0.08,
        minDistance: 4,
        maxDistance: 680,
        enabled: false,
      });
    Object.assign(g, { playerF: wire(0x38bdf8, 0.95), staticF: wire(0xf59e0b, 0.9), bossF: wire(0xec4899, 0.95) });
    Object.assign(g, {
      corridor: createCorridorBoundsLines(),
      anchorA: beacon(0x4ade80),
      anchorB: beacon(0xfacc15),
    });
    Object.assign(g, {
      microPatch: createMicroPatchOverlay(),
      depthPip: createDepthPipOverlay(),
      pipFrame: createPipFrameOverlay(),
    });
    g.roleViz = createShadowRoleVisualizer({ ...cfg, getIgnoreRoot: () => g.root });
    g.root.add(g.playerF.lines, g.staticF.lines, g.bossF.lines, g.corridor.line, g.anchorA.line, g.anchorB.line);
    scene.add(g.root);
    applyCameraPreset('overview');
  }
  function syncUniformsAndCamera() {
    const uOpt = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value;
    if (!enabled) {
      restoreHiddenOccluders();
      g.roleViz?.restoreOverrides?.();
      uOpt.x = uOpt.z = uOpt.w = 0;
      applyThirdCamOverrides(false);
      if (allocated) {
        g.root.visible = false;
        g.microPatch?.releaseDepthRT?.();
        if (g.orbit) g.orbit.enabled = false;
      }
      postfx?.setCamera?.(playerCamera);
      staticShadows?.setDebug?.(false);
      return;
    }
    ensureAllocated();
    const third = Boolean(opts.useThirdCam && !photoSuspended);
    g.root.visible = true;
    [uOpt.x, uOpt.z, uOpt.w] = [
      opts.lixelSurfaceMode,
      third ? 1 : 0,
      ROLE_VIEW_MODE_UNIFORM[opts.roleViewMode] || 0,
    ];
    if (opts.roleViewMode === 'off') g.roleViz?.restoreOverrides?.();
    applyThirdCamOverrides(third);
    staticShadows?.setDebug?.(opts.shadowMaskOnly);
    if (third) {
      g.cam.aspect = playerCamera?.aspect || 16 / 9;
      g.cam.updateProjectionMatrix();
    }
    postfx?.setCamera?.(third ? g.cam : playerCamera);
    if (g.orbit) g.orbit.enabled = third;
  }
  function updateFrustumsAndAnchors(ds, st) {
    const frame = resolveAltitudeFrame(state);
    if (opts.showFrustums && ds) {
      updateFrustumWire(g.playerF, playerCamera, 310);
      updateFrustumWire(g.staticF, ds.shadowCamera, null);
      if (st?.bossShadowActive && ds.boss?.bossCamera) updateFrustumWire(g.bossF, ds.boss.bossCamera, null);
      else g.bossF.lines.visible = false;
      g.corridor.line.visible = Boolean(ds.bakedPeriodic);
      g.corridor.line.position.y = frame.renderFloorY;
    } else
      g.playerF.lines.visible = g.staticF.lines.visible = g.bossF.lines.visible = g.corridor.line.visible = false;
    const rec = ds?.activeRecord;
    const showA = Boolean(opts.showFrustums && ds?.bakedPeriodic && rec);
    for (const [b, slot] of [
      [g.anchorA, rec?.anchorSlot],
      [g.anchorB, rec?.anchorSlotAlt],
    ]) {
      b.line.visible = showA && Boolean(slot);
      if (b.line.visible) {
        const p = slot.currPos || slot.mesh.position;
        b.line.position.set(p.x, frame.evalFloorYAtZ(p.z), p.z);
      }
    }
  }
  function update() {
    if (!enabled || !allocated) return;
    if (opts.useThirdCam) {
      if (g.cam.aspect !== playerCamera.aspect) {
        g.cam.aspect = playerCamera.aspect;
        g.cam.updateProjectionMatrix();
      }
      g.orbit?.update?.();
    }
    updateFrustumsAndAnchors(staticShadows?.getDebugState?.(), staticShadows?.getStats?.());
    hideActiveOccluders();
    g.roleViz?.applyOverrides?.(opts.roleViewMode);
  }
  // Self-occlusion guard: hides g.root (camera/frustum proxies) during Player PiP render pass.
  function renderPlayerPip(rend) {
    if (!opts.useThirdCam || !opts.showPlayerPip || !playerCamera) return;
    rend.getSize(_vSize);
    const [w, h] = [_vSize.x, _vSize.y];
    const pipW = Math.min(288, Math.round(w * 0.225));
    const pipH = Math.round(pipW / (playerCamera.aspect || 16 / 9));
    const [x, y] = [w - pipW - 12, Math.max(12, h - pipH - 134)];
    const uOpt = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value;
    const prev = [
      g.root.visible,
      uOpt.z,
      uOpt.w,
      SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value,
      scene?.fog ? scene.fog.far : null,
      rend.autoClear,
      rend.getScissorTest?.() ?? false,
    ];
    g.root.visible = false;
    uOpt.z = uOpt.w = SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value = 0;
    if (scene?.fog && savedFogFar !== null) scene.fog.far = savedFogFar;
    rend.autoClear = false;
    rend.setScissorTest?.(true);
    rend.setViewport(x, y, pipW, pipH);
    rend.setScissor(x, y, pipW, pipH);
    rend.clear(true, true, false);
    rend.render(scene, playerCamera);
    rend.render(g.pipFrame.sc, g.pipFrame.cam);
    [g.root.visible, uOpt.z, uOpt.w, SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value] = prev;
    if (scene?.fog && prev[4] !== null) scene.fog.far = prev[4];
    rend.setScissorTest?.(prev[6]);
    rend.setViewport(0, 0, w, h);
    rend.autoClear = prev[5];
  }
  const setEnabled = (next) => {
    enabled = Boolean(next);
    syncUniformsAndCamera();
    return enabled;
  };
  return {
    setEnabled,
    toggle: () => setEnabled(!enabled),
    isEnabled: () => enabled,
    isAllocated: () => allocated,
    setOption(key, value) {
      if (!(key in opts)) return;
      opts[key] = value;
      if (key === 'camPreset') applyCameraPreset(value);
      if (key === 'microPatchMode' && value <= 0) g.microPatch?.releaseDepthRT?.();
      syncUniformsAndCamera();
    },
    setPhotoSuspend(suspended) {
      const next = Boolean(suspended);
      if (photoSuspended === next) return;
      photoSuspended = next;
      syncUniformsAndCamera();
    },
    applyCameraPreset,
    getOptions: () => ({ ...opts }),
    getState: () => ({
      enabled,
      allocated,
      useThirdCam: Boolean(opts.useThirdCam && !photoSuspended),
      photoSuspended,
      debugOrbitEnabled: Boolean(g.orbit?.enabled),
    }),
    getDebugCamera: () => g.cam || null,
    getRenderTargets: () => (allocated && g.microPatch?.getRenderTargets ? g.microPatch.getRenderTargets() : []),
    getParticipationReport: () => (allocated && g.roleViz ? g.roleViz.computeParticipationReport() : null),
    update,
    renderOverlay(rend) {
      if (!enabled || !allocated) return;
      const [debugState, stats] = [staticShadows?.getDebugState?.(), staticShadows?.getStats?.()];
      if (opts.microPatchMode > 0) {
        const mp = {
          scene,
          activeCam: opts.useThirdCam ? g.cam : playerCamera,
          mode: opts.microPatchMode,
          source: opts.lixelSource,
        };
        Object.assign(mp, {
          gridDiv: opts.microPatchGridDiv,
          xray: opts.microPatchXRay,
          debugState,
          stats,
          hideObjects: [g.root],
        });
        g.microPatch.render(rend, mp);
      }
      restoreHiddenOccluders();
      g.roleViz?.restoreOverrides?.();
      renderPlayerPip(rend);
      if (opts.showDepthPip)
        g.depthPip.render(rend, { debugState, stats, playerCam: playerCamera, turbo: opts.depthTurbo });
    },
    dispose() {
      setEnabled(false);
      if (!allocated) return;
      scene.remove(g.root);
      for (const h of [g.playerF, g.staticF, g.bossF, g.corridor, g.anchorA, g.anchorB, g.pipFrame]) {
        h.geo.dispose();
        h.mat.dispose();
      }
      g.microPatch.dispose();
      g.depthPip.dispose();
      g.roleViz?.dispose?.();
      g.roleViz = null;
      g.orbit?.dispose?.();
      allocated = false;
    },
  };
}
