import * as THREE from 'three';
import { createArwingRig } from '../entities/ArwingRig.js';

const MIN_ZOOM_DIST = 3.8;
const MAX_ZOOM_DIST = 15.0;

const CAMERA_PRESETS = Object.freeze({
  hero: Object.freeze({ yaw: -2.42, pitch: 0.34, dist: 8.2, lookY: 0.25 }),
  top: Object.freeze({ yaw: 0.0, pitch: 1.44, dist: 11.4, lookY: 0.0 }),
  rear: Object.freeze({ yaw: 0.62, pitch: 0.28, dist: 8.0, lookY: 0.25 }),
});

function buildStudioEnvironment(renderer) {
  if (!renderer?.render || typeof THREE.PMREMGenerator !== 'function') return null;
  const envScene = new THREE.Scene();
  const domeGeo = new THREE.SphereGeometry(24, 16, 10);
  const domeMat = new THREE.MeshBasicMaterial({ color: 0x0b1628, side: THREE.BackSide });
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  const panelGeo = new THREE.PlaneGeometry(14, 4.5);
  const keyMat = new THREE.MeshBasicMaterial({ color: 0xfff3e0, side: THREE.DoubleSide });
  const keyPanel = new THREE.Mesh(panelGeo, keyMat);
  keyPanel.position.set(5, 8.5, 6);
  keyPanel.lookAt(0, 0, 0);
  envScene.add(keyPanel);

  const rimMat = new THREE.MeshBasicMaterial({ color: 0x52c8ff, side: THREE.DoubleSide });
  const rimPanel = new THREE.Mesh(panelGeo, rimMat);
  rimPanel.position.set(-7, 4.5, -6);
  rimPanel.lookAt(0, 0, 0);
  envScene.add(rimPanel);

  const floorGeo = new THREE.PlaneGeometry(32, 32);
  const floorMat = new THREE.MeshBasicMaterial({ color: 0x10243a });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -4;
  envScene.add(floor);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const cubeRT = new THREE.WebGLCubeRenderTarget(64, { type: THREE.UnsignedByteType });
  const cubeCam = new THREE.CubeCamera(0.1, 40, cubeRT);
  cubeCam.update(renderer, envScene);
  const envRT = pmrem.fromCubemap(cubeRT.texture);
  cubeRT.dispose();
  pmrem.dispose();
  domeGeo.dispose();
  domeMat.dispose();
  panelGeo.dispose();
  keyMat.dispose();
  rimMat.dispose();
  floorGeo.dispose();
  floorMat.dispose();
  return envRT;
}

function buildStudioScene(arwing, renderer = null) {
  const scene = new THREE.Scene();
  const envRT = buildStudioEnvironment(renderer);
  if (envRT?.texture) {
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.85;
  }

  // Studio 3-point hangar lighting so Matte/Satin/Metallic and dark/light liveries read crisply
  const hemi = new THREE.HemisphereLight(0xcfe8ff, 0x1b2c44, 1.35);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xfff6ea, 2.35);
  keyLight.position.set(6, 9, 7);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0x66b8ff, 1.05);
  fillLight.position.set(-7, 4, -5);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0x88e5ff, 1.25);
  rimLight.position.set(0, 5, -9);
  scene.add(rimLight);

  // Subtle translucent tactical turntable ring under craft
  const ringGeo = new THREE.RingGeometry(2.65, 2.74, 48);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.28,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.set(0, -0.78, -0.45);
  scene.add(ring);

  arwing.shipRoot.scale.setScalar(0.68);
  arwing.shipRoot.position.set(0, 0.1, 0.35);
  if (arwing.reticleNear) arwing.reticleNear.visible = false;
  if (arwing.reticleFar) arwing.reticleFar.visible = false;
  for (let i = 0; i < arwing.contrails.length; i++) arwing.contrails[i].visible = false;
  scene.add(arwing.shipRoot);
  return scene;
}

/**
 * Lazy-initialized interactive 3D Arwing Hangar Preview for the Pause/Settings SHIP tab.
 * Zero WebGL context or VRAM allocated until the user first opens the SHIP tab,
 * and zero rAF ticks whenever the tab or modal is hidden.
 */
export function createShipPreview({ canvas, container = null, getSettings }) {
  let renderer = null;
  let scene = null;
  let camera = null;
  let arwing = null;
  let active = false;
  let rafId = 0;
  let lastTs = 0;
  let elapsed = 0;

  let yaw = CAMERA_PRESETS.hero.yaw;
  let pitch = CAMERA_PRESETS.hero.pitch;
  let dist = CAMERA_PRESETS.hero.dist;
  let lookY = CAMERA_PRESETS.hero.lookY;
  let autoSpin = true;
  let dragging = false;
  let lastPtrX = 0;
  let lastPtrY = 0;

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
    if (renderer || !canvas) return Boolean(renderer);
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch (_) {
      return false;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);

    camera = new THREE.PerspectiveCamera(34, 560 / 176, 0.2, 60);
    arwing = createArwingRig({});
    arwing.applyLivery(getSettings());
    scene = buildStudioScene(arwing, renderer);
    resize();
    return true;
  }

  function renderFrame(dt) {
    if (!renderer || !scene || !camera || !arwing) return;
    elapsed += dt;
    if (autoSpin && !dragging) yaw += dt * 0.42;
    const cp = Math.cos(pitch);
    camera.position.set(Math.sin(yaw) * cp * dist, lookY + Math.sin(pitch) * dist, Math.cos(yaw) * cp * dist);
    camera.lookAt(0, lookY, 0);
    arwing.attitudePivot.position.y = Math.sin(elapsed * 2.1) * 0.055;
    if (arwing.triPlumeUniforms) {
      arwing.triPlumeUniforms.uTime.value = elapsed;
      arwing.triPlumeUniforms.uThrust.value = 0.72;
      arwing.triPlumeUniforms.uBoostMix.value = 0.15;
      arwing.triPlumeUniforms.uBrakeMix.value = 0;
      arwing.triPlumeUniforms.uHoverMix.value = 0.2;
    }
    renderer.render(scene, camera);
  }

  function tick(ts) {
    if (!active) {
      rafId = 0;
      return;
    }
    const dt = lastTs ? Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000)) : 0.016;
    lastTs = ts;
    renderFrame(dt);
    rafId = window.requestAnimationFrame(tick);
  }

  function setActive(next) {
    const want = Boolean(next);
    if (want === active) return;
    active = want;
    if (active) {
      if (!ensureInit()) {
        active = false;
        return;
      }
      resize();
      arwing.applyLivery(getSettings());
      lastTs = 0;
      renderFrame(0.016);
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    } else if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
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
    yaw = p.yaw;
    pitch = p.pitch;
    dist = p.dist;
    lookY = p.lookY;
    autoSpin = name === 'hero';
    if (active) renderFrame(0.001);
  }

  function clampDist(next) {
    return Math.max(MIN_ZOOM_DIST, Math.min(MAX_ZOOM_DIST, next));
  }

  function bindPointerOrbit() {
    if (!canvas) return;
    const pointers = new Map();
    let pinchDist = 0;

    const getPinchSpan = () => {
      const pts = Array.from(pointers.values());
      return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    };

    canvas.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      autoSpin = false;
      dragging = pointers.size === 1;
      lastPtrX = e.clientX;
      lastPtrY = e.clientY;
      if (pointers.size === 2) pinchDist = getPinchSpan();
      canvas.setPointerCapture?.(e.pointerId);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const span = getPinchSpan();
        if (pinchDist > 1 && span > 1) {
          dist = clampDist(dist * (pinchDist / span));
          if (active) renderFrame(0.001);
        }
        pinchDist = span;
        return;
      }
      if (!dragging) return;
      const dx = e.clientX - lastPtrX;
      const dy = e.clientY - lastPtrY;
      lastPtrX = e.clientX;
      lastPtrY = e.clientY;
      yaw -= dx * 0.011;
      pitch = Math.max(-0.45, Math.min(1.42, pitch + dy * 0.009));
      if (active) renderFrame(0.001);
    });

    const endDrag = (e) => {
      pointers.delete(e.pointerId);
      dragging = pointers.size === 1;
      if (dragging) {
        const [pt] = pointers.values();
        lastPtrX = pt.x;
        lastPtrY = pt.y;
      }
      pinchDist = 0;
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = Math.exp(Math.max(-120, Math.min(120, e.deltaY)) * 0.0016);
        dist = clampDist(dist * factor);
        if (active) renderFrame(0.001);
      },
      { passive: false }
    );
  }

  bindPointerOrbit();
  window.addEventListener('resize', () => {
    if (active) resize();
  });

  return {
    setActive,
    syncLivery,
    setPresetView,
    isActive: () => active,
  };
}
