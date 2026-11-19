const TEX_KEYS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'bumpMap',
  'emissiveMap',
  'alphaMap',
  'aoMap',
  'envMap',
];

/** Disposes unique geometries, materials, textures, and environment maps inside a Three.js scene. */
export function disposeSceneResources(scene, textures = null) {
  if (scene) {
    const geos = new Set();
    const mats = new Set();
    const texs = new Set();
    scene.traverse((obj) => {
      if (obj.geometry) geos.add(obj.geometry);
      if (!obj.material) return;
      const list = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of list) {
        if (!m) continue;
        mats.add(m);
        for (const k of TEX_KEYS) {
          if (m[k]?.dispose) texs.add(m[k]);
        }
      }
    });
    geos.forEach((g) => g.dispose?.());
    texs.forEach((t) => t.dispose?.());
    mats.forEach((m) => m.dispose?.());
    scene.environment?.dispose?.();
  }
  if (textures) {
    Object.values(textures).forEach((t) => t?.dispose?.());
  }
}

/**
 * Starts a visibility-aware requestAnimationFrame loop paused automatically when scrolled offscreen.
 * Returns a cleanup controller `{ stop }` safe under VitePress SSR.
 */
export function startViewportLoop(el, stepFrame) {
  let rafId = 0;
  let visible = true;
  let disposed = false;

  const schedule = () => {
    if (disposed || !visible || rafId) return;
    rafId = requestAnimationFrame(tick);
  };

  const tick = (now) => {
    rafId = 0;
    if (disposed || !visible) return;
    stepFrame(now);
    schedule();
  };

  let intersectObs = null;
  if (typeof IntersectionObserver !== 'undefined' && el) {
    intersectObs = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        visible = Boolean(entry.isIntersecting);
        if (visible) schedule();
        else if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      },
      { threshold: 0.05 }
    );
    intersectObs.observe(el);
  }

  schedule();

  return {
    stop() {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      intersectObs?.disconnect();
      intersectObs = null;
    },
  };
}

/** Releases all Three.js viewer resources, DOM canvas, and observers cleanly. */
export function disposeThreeViewer({ loop, resizeObserver, controls, scene, textures, renderer }) {
  loop?.stop?.();
  resizeObserver?.disconnect?.();
  controls?.dispose?.();
  disposeSceneResources(scene, textures);
  renderer?.dispose?.();
  const dom = renderer?.domElement;
  if (dom?.parentNode) dom.parentNode.removeChild(dom);
}
