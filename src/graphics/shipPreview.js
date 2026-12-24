// @ts-check
/**
 * Isolated 3D studio preview renderer for the Arwing customization modal:
 * 30 FPS auto-spin pacing, PMREM studio environment, pointer/pinch/wheel/gamepad orbit,
 * and WebGL context loss/restoration handling.
 *
 * @module graphics/shipPreview
 */

import * as THREE from 'three';

const AUTO_SPIN_FPS = 30;
const AUTO_SPIN_INTERVAL_MS = 1000 / AUTO_SPIN_FPS;
const SPIN_PACING_EPSILON_MS = 1.5;
const AUTO_SPIN_RAD_PER_SEC = 0.42;
const IDLE_HOVER_FREQ_RAD_S = 2.1;
const IDLE_HOVER_AMP_M = 0.055;
const MIN_ORBIT_DIST_M = 3.8;
const MAX_ORBIT_DIST_M = 15.0;
const MIN_ORBIT_PITCH_RAD = -0.45;
const MAX_ORBIT_PITCH_RAD = 1.42;
const SHIP_ROOT_PREVIEW_SCALE = 0.68;
const CAMERA_PRESETS = Object.freeze({
  hero: Object.freeze({ yaw: -2.42, pitch: 0.34, dist: 8.2, lookY: 0.25 }),
  top: Object.freeze({ yaw: 0.0, pitch: 1.44, dist: 11.4, lookY: 0.0 }),
  rear: Object.freeze({ yaw: 0.62, pitch: 0.28, dist: 8.0, lookY: 0.25 }),
});
const STUDIO_LIGHTS = [
  [0xfff6ea, 2.35, 6, 9, 7],
  [0x66b8ff, 1.05, -7, 4, -5],
  [0x88e5ff, 1.25, 0, 5, -9],
];
const STUDIO_PANELS = [
  [0xfff3e0, 5, 8.5, 6],
  [0x52c8ff, -7, 4.5, -6],
];

function buildStudioEnvironment(renderer) {
  if (!renderer?.getContext || typeof THREE.PMREMGenerator !== 'function') return null;
  const envScene = new THREE.Scene();
  const disposables = [];
  const track = (r) => (disposables.push(r), r);
  envScene.add(
    new THREE.Mesh(
      track(new THREE.SphereGeometry(24, 16, 10)),
      track(new THREE.MeshBasicMaterial({ color: 0x0b1628, side: THREE.BackSide }))
    )
  );
  const panelGeo = track(new THREE.PlaneGeometry(14, 4.5));
  for (const [color, x, y, z] of STUDIO_PANELS) {
    const p = new THREE.Mesh(panelGeo, track(new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })));
    p.position.set(x, y, z);
    p.lookAt(0, 0, 0);
    envScene.add(p);
  }
  const floor = new THREE.Mesh(
    track(new THREE.PlaneGeometry(32, 32)),
    track(new THREE.MeshBasicMaterial({ color: 0x10243a }))
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -4;
  envScene.add(floor);
  const pmrem = track(new THREE.PMREMGenerator(renderer));
  const cubeRT = track(new THREE.WebGLCubeRenderTarget(64, { type: THREE.UnsignedByteType }));
  new THREE.CubeCamera(0.1, 40, cubeRT).update(renderer, envScene);
  const envRT = pmrem.fromCubemap(cubeRT.texture);
  for (const r of disposables) r.dispose();
  return envRT;
}

function buildStudioScene(arwing, renderer = null) {
  const scene = new THREE.Scene();
  const envRT = buildStudioEnvironment(renderer);
  if (envRT?.texture) {
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.85;
  }
  scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x1b2c44, 1.35));
  for (const [color, intensity, x, y, z] of STUDIO_LIGHTS) {
    const l = new THREE.DirectionalLight(color, intensity);
    l.position.set(x, y, z);
    scene.add(l);
  }
  const ringGeo = new THREE.RingGeometry(2.65, 2.74, 48).rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  ring.position.set(0, -0.78, -0.45);
  scene.add(ring);
  arwing.shipRoot.scale.setScalar(SHIP_ROOT_PREVIEW_SCALE);
  arwing.shipRoot.position.set(0, 0.1, 0.35);
  if (arwing.reticleNear) arwing.reticleNear.visible = false;
  if (arwing.reticleFar) arwing.reticleFar.visible = false;
  for (const c of arwing.contrails) c.visible = false;
  scene.add(arwing.shipRoot);
  return { scene, envRT };
}

/**
 * Creates a lazily initialized 3D Arwing hangar preview controller bound to a modal `<canvas>`.
 *
 * @param {{
 *   canvas: HTMLCanvasElement,
 *   container?: HTMLElement | null,
 *   getSettings: () => import('../core/types.js').Settings,
 *   createArwingRig: (opts: Record<string, any>) => any,
 *   gpuProfile?: import('../core/types.js').GpuProfile | null,
 *   createRenderer?: ((opts: THREE.WebGLRendererParameters) => THREE.WebGLRenderer) | null,
 *   win?: Window & typeof globalThis,
 * }} opts - Canvas element, rig factory, settings getter, and optional renderer factory.
 * @returns {{
 *   setActive: (next: boolean) => void,
 *   syncLivery: (settings: import('../core/types.js').Settings) => void,
 *   setPresetView: (name: 'hero' | 'top' | 'rear') => void,
 *   orbitGamepad: (rx: number, ry: number, zoom?: number, dt?: number) => boolean,
 *   getCameraState: () => { yaw: number, pitch: number, dist: number, autoSpin: boolean },
 *   getRenderCount: () => number,
 *   isLoopRunning: () => boolean,
 *   isActive: () => boolean,
 *   dispose: () => void,
 * }} Ship preview controller.
 */
export function createShipPreview({
  canvas,
  container = null,
  getSettings,
  createArwingRig,
  gpuProfile = null,
  createRenderer = null,
  win = globalThis.window,
}) {
  let renderer = null;
  let scene = null;
  let envRT = null;
  let disposePointerOrbit = null;
  let camera = null;
  let arwing = null;
  let active = false;
  let contextLost = false;
  let rafId = 0;
  let lastRenderTs = null;
  let elapsed = 0;
  let renderCount = 0;
  /** @type {{ yaw: number, pitch: number, dist: number, lookY: number, autoSpin: boolean, dragging: boolean, lastX: number, lastY: number }} */
  const cam = { ...CAMERA_PRESETS.hero, autoSpin: true, dragging: false, lastX: 0, lastY: 0 };
  const clampDist = (next) => Math.max(MIN_ORBIT_DIST_M, Math.min(MAX_ORBIT_DIST_M, next));

  function resize() {
    if (!renderer || !camera || !canvas) return;
    const rect = (container || canvas).getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width || 560));
    const h = Math.max(120, Math.round(rect.height || 176));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function ensureInit() {
    if (renderer || !canvas || typeof createArwingRig !== 'function') return Boolean(renderer);
    const mkRenderer = createRenderer || ((opts) => new THREE.WebGLRenderer(opts));
    try {
      renderer = mkRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch (_) {
      return false;
    }
    const maxDpr = gpuProfile?.id === 'TBDR_MOBILE' ? 1.25 : 1.5;
    renderer.setPixelRatio(Math.min(win?.devicePixelRatio || 1, maxDpr));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    camera = new THREE.PerspectiveCamera(34, 560 / 176, 0.2, 60);
    arwing = createArwingRig({});
    arwing.applyLivery(getSettings());
    const built = buildStudioScene(arwing, renderer);
    scene = built.scene;
    envRT = built.envRT;
    resize();
    return true;
  }

  function renderFrame(dt) {
    if (contextLost || !renderer || !scene || !camera || !arwing) return;
    renderCount++;
    elapsed += dt;
    if (cam.autoSpin && !cam.dragging) cam.yaw += dt * AUTO_SPIN_RAD_PER_SEC;
    const cp = Math.cos(cam.pitch);
    camera.position.set(
      Math.sin(cam.yaw) * cp * cam.dist,
      cam.lookY + Math.sin(cam.pitch) * cam.dist,
      Math.cos(cam.yaw) * cp * cam.dist
    );
    camera.lookAt(0, cam.lookY, 0);
    arwing.attitudePivot.position.y = Math.sin(elapsed * IDLE_HOVER_FREQ_RAD_S) * IDLE_HOVER_AMP_M;
    const u = arwing.triPlumeUniforms;
    if (u) {
      u.uTime.value = elapsed;
      u.uThrust.value = 0.72;
      u.uBoostMix.value = 0.15;
      u.uBrakeMix.value = 0;
      u.uHoverMix.value = 0.2;
    }
    renderer.render(scene, camera);
  }

  function stopLoop() {
    if (rafId) {
      win?.cancelAnimationFrame?.(rafId);
      rafId = 0;
    }
    lastRenderTs = null;
  }

  function tick(ts) {
    if (!active || contextLost || !cam.autoSpin) return void (rafId = 0);
    if (lastRenderTs === null) {
      lastRenderTs = ts;
    } else {
      const elapsedMs = ts - lastRenderTs;
      if (elapsedMs >= AUTO_SPIN_INTERVAL_MS - SPIN_PACING_EPSILON_MS) {
        lastRenderTs = ts;
        renderFrame(Math.min(0.1, Math.max(0.001, elapsedMs / 1000)));
      }
    }
    rafId = win?.requestAnimationFrame ? win.requestAnimationFrame(tick) : 0;
  }

  function ensureLoop() {
    if (!active || contextLost || !cam.autoSpin || rafId || !win?.requestAnimationFrame) return;
    lastRenderTs = null;
    rafId = win.requestAnimationFrame(tick);
  }

  function setActive(next) {
    const want = Boolean(next);
    if (want === active) return;
    active = want;
    if (active) {
      if (!ensureInit()) return (active = false);
      resize();
      arwing.applyLivery(getSettings());
      lastRenderTs = null;
      if (!contextLost) {
        renderFrame(0.016);
        ensureLoop();
      }
    } else {
      stopLoop();
    }
  }

  function syncLivery(settings) {
    if (!arwing) return;
    arwing.applyLivery(settings);
    if (active) renderFrame(0.001);
  }

  function setPresetView(name) {
    const p = CAMERA_PRESETS[name];
    if (!p) return;
    Object.assign(cam, p, { autoSpin: name === 'hero' });
    if (cam.autoSpin) ensureLoop();
    else stopLoop();
    if (active) renderFrame(0.001);
  }

  function orbitGamepad(rx, ry, zoom = 0, dt = 1 / 60) {
    if (!active) return false;
    const ox = Number.isFinite(Number(rx)) ? Number(rx) : 0;
    const oy = Number.isFinite(Number(ry)) ? Number(ry) : 0;
    const oz = Number.isFinite(Number(zoom)) ? Number(zoom) : 0;
    if (ox === 0 && oy === 0 && oz === 0) return false;
    const stepDt = Math.min(0.05, Math.max(0.001, Number.isFinite(Number(dt)) ? Number(dt) : 1 / 60));
    if (ox !== 0 || oy !== 0) {
      cam.autoSpin = false;
      stopLoop();
      cam.yaw -= ox * 2.4 * stepDt;
      cam.pitch = Math.max(MIN_ORBIT_PITCH_RAD, Math.min(MAX_ORBIT_PITCH_RAD, cam.pitch + oy * 1.8 * stepDt));
    }
    if (oz !== 0) cam.dist = clampDist(cam.dist * Math.exp(oz * 1.4 * stepDt));
    renderFrame(0.001);
    return true;
  }

  function bindPointerOrbit() {
    if (!canvas) return null;
    const pointers = new Map();
    let pinchDist = 0;
    const getSpan = () => {
      const [a, b] = Array.from(pointers.values());
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const redraw = () => active && renderFrame(0.001);
    const onPointerDown = (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      cam.autoSpin = false;
      stopLoop();
      cam.dragging = pointers.size === 1;
      cam.lastX = e.clientX;
      cam.lastY = e.clientY;
      if (pointers.size === 2) pinchDist = getSpan();
      canvas.setPointerCapture?.(e.pointerId);
    };
    const onPointerMove = (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const span = getSpan();
        if (pinchDist > 1 && span > 1) {
          cam.dist = clampDist(cam.dist * (pinchDist / span));
          redraw();
        }
        return (pinchDist = span);
      }
      if (!cam.dragging) return;
      cam.yaw -= (e.clientX - cam.lastX) * 0.011;
      cam.pitch = Math.max(
        MIN_ORBIT_PITCH_RAD,
        Math.min(MAX_ORBIT_PITCH_RAD, cam.pitch + (e.clientY - cam.lastY) * 0.009)
      );
      cam.lastX = e.clientX;
      cam.lastY = e.clientY;
      redraw();
    };
    const endDrag = (e) => {
      pointers.delete(e.pointerId);
      cam.dragging = pointers.size === 1;
      if (cam.dragging) {
        const [pt] = pointers.values();
        cam.lastX = pt.x;
        cam.lastY = pt.y;
      }
      pinchDist = 0;
    };
    const onWheel = (e) => {
      e.preventDefault();
      cam.dist = clampDist(cam.dist * Math.exp(Math.max(-120, Math.min(120, e.deltaY)) * 0.0016));
      redraw();
    };
    /** @type {Array<[string, EventListener, boolean]>} */
    const handlers = [
      ['pointerdown', onPointerDown, false],
      ['pointermove', onPointerMove, false],
      ['pointerup', endDrag, false],
      ['pointercancel', endDrag, false],
      ['wheel', onWheel, true],
    ];
    for (const [ev, fn, activeOpt] of handlers)
      canvas.addEventListener(ev, fn, activeOpt ? { passive: false } : undefined);
    return () => {
      for (const [ev, fn] of handlers) canvas.removeEventListener?.(ev, fn);
    };
  }

  const onResize = () => {
    if (!active || contextLost) return;
    resize();
    renderFrame(0.001);
  };
  const onContextLost = (e) => {
    e?.preventDefault?.();
    contextLost = true;
    stopLoop();
  };
  const onContextRestored = () => {
    contextLost = false;
    if (!active || !renderer) return;
    resize();
    renderFrame(0.001);
    ensureLoop();
  };
  disposePointerOrbit = bindPointerOrbit();
  canvas?.addEventListener?.('webglcontextlost', onContextLost);
  canvas?.addEventListener?.('webglcontextrestored', onContextRestored);
  win?.addEventListener?.('resize', onResize);
  return {
    setActive,
    syncLivery,
    setPresetView,
    orbitGamepad,
    getCameraState: () => ({ yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist, autoSpin: cam.autoSpin }),
    getRenderCount: () => renderCount,
    isLoopRunning: () => Boolean(rafId),
    isActive: () => active,
    dispose: () => {
      setActive(false);
      disposePointerOrbit?.();
      disposePointerOrbit = null;
      canvas?.removeEventListener?.('webglcontextlost', onContextLost);
      canvas?.removeEventListener?.('webglcontextrestored', onContextRestored);
      win?.removeEventListener?.('resize', onResize);
      envRT?.dispose?.();
      envRT = null;
      scene?.traverse?.((o) => {
        o.geometry?.dispose?.();
        [o.material].flat().forEach((m) => m?.dispose?.());
      });
      scene = null;
      renderer?.dispose?.();
      renderer = null;
    },
  };
}
