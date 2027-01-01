// @ts-check
/**
 * Sector 04 live Blender-style `#ff9900` silhouette contour debug overlay (`[F9]`).
 * Strictly zero-cost when OFF (`0 B` VRAM, `0` extra draw calls, lazy `WebGLRenderTarget`).
 * @module graphics/s4SilhouetteDebug
 */
import * as THREE from 'three';

export const S4_SILHOUETTE_LAYER = 11;

const MAX_MASK_W = 1920;
const MAX_MASK_H = 1080;
const EXCLUDED_MESH_NAMES = new Set(['S4_CDLOD_AABB_Debug', 'S4_Shoreline_WaterCollar', 'S4_Contact_AO_Decals']);

const SILHOUETTE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const SILHOUETTE_FRAG = /* glsl */ `
uniform sampler2D uMaskTex;
uniform vec2 uTexelSize;
varying vec2 vUv;

float ringMax(vec2 stepUv) {
  float a = max(
    max(texture2D(uMaskTex, vUv + vec2(stepUv.x, 0.0)).a, texture2D(uMaskTex, vUv - vec2(stepUv.x, 0.0)).a),
    max(texture2D(uMaskTex, vUv + vec2(0.0, stepUv.y)).a, texture2D(uMaskTex, vUv - vec2(0.0, stepUv.y)).a)
  );
  float b = max(
    max(texture2D(uMaskTex, vUv + vec2(stepUv.x, stepUv.y)).a, texture2D(uMaskTex, vUv - vec2(stepUv.x, stepUv.y)).a),
    max(texture2D(uMaskTex, vUv + vec2(stepUv.x, -stepUv.y)).a, texture2D(uMaskTex, vUv - vec2(stepUv.x, -stepUv.y)).a)
  );
  return max(a, b);
}

void main() {
  if (texture2D(uMaskTex, vUv).a >= 0.5) discard;
  // Vivid HDR orange tuned for Blender AgX + sRGB output (2px solid core + 1px halo)
  vec3 orange = vec3(2.6, 0.22, 0.0);
  if (ringMax(uTexelSize) > 0.5 || ringMax(uTexelSize * 2.0) > 0.5) {
    gl_FragColor = vec4(orange, 1.0);
    return;
  }
  if (ringMax(uTexelSize * 3.0) > 0.5) {
    gl_FragColor = vec4(orange, 0.55);
    return;
  }
  discard;
}`;

function computeMaskSize(bufW, bufH) {
  const w = Math.max(1, Math.round(bufW || 1280));
  const h = Math.max(1, Math.round(bufH || 720));
  const scale = Math.min(1, MAX_MASK_W / w, MAX_MASK_H / h);
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

function bindSilhouetteLayer(islandGroup) {
  if (!islandGroup?.traverse) return 0;
  let bound = 0;
  islandGroup.traverse((obj) => {
    if (!obj?.isMesh || EXCLUDED_MESH_NAMES.has(obj.name)) return;
    obj.layers?.enable?.(S4_SILHOUETTE_LAYER);
    bound++;
  });
  return bound;
}

/**
 * Creates a lazy live Blender-style `#ff9900` outer silhouette overlay for S4 island + foliage.
 *
 * @param {THREE.Group} stageRoot
 * @param {THREE.Group} islandGroup
 * @param {boolean} [initialEnabled=false]
 */
export function createS4SilhouetteOverlay(stageRoot, islandGroup, initialEnabled = false) {
  let enabled = Boolean(initialEnabled);
  let disposed = false;
  let layersBound = false;
  /** @type {THREE.WebGLRenderTarget | null} */ let maskRT = null;
  /** @type {THREE.PlaneGeometry | null} */ let quadGeo = null;
  /** @type {THREE.ShaderMaterial | null} */ let quadMat = null;
  /** @type {THREE.Mesh | null} */ let overlayMesh = null;
  const bufSize = new THREE.Vector2();
  const prevColor = new THREE.Color();
  const texelSizeUniform = { value: new THREE.Vector2(1 / 1280, 1 / 720) };

  const ensureResources = (renderer) => {
    renderer.getDrawingBufferSize(bufSize);
    const { w, h } = computeMaskSize(bufSize.x, bufSize.y);
    if (!maskRT) {
      maskRT = new THREE.WebGLRenderTarget(w, h, {
        format: THREE.RGBAFormat,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: true,
        stencilBuffer: false,
      });
      quadGeo = new THREE.PlaneGeometry(2, 2);
      quadMat = new THREE.ShaderMaterial({
        uniforms: {
          uMaskTex: { value: maskRT.texture },
          uTexelSize: texelSizeUniform,
        },
        vertexShader: SILHOUETTE_VERT,
        fragmentShader: SILHOUETTE_FRAG,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        fog: false,
      });
      overlayMesh = new THREE.Mesh(quadGeo, quadMat);
      overlayMesh.name = 'S4_Silhouette_Overlay_Debug';
      overlayMesh.layers.set(0);
      overlayMesh.renderOrder = 999;
      overlayMesh.frustumCulled = false;
      overlayMesh.visible = false;
      stageRoot.add(overlayMesh);
      texelSizeUniform.value.set(1 / w, 1 / h);
    } else if (maskRT.width !== w || maskRT.height !== h) {
      maskRT.setSize(w, h);
      texelSizeUniform.value.set(1 / w, 1 / h);
    }
    if (!layersBound) {
      bindSilhouetteLayer(islandGroup);
      layersBound = true;
    }
  };

  /** @param {boolean} next */
  function setEnabled(next) {
    if (disposed) return false;
    enabled = Boolean(next);
    if (enabled && !layersBound) {
      bindSilhouetteLayer(islandGroup);
      layersBound = true;
    }
    if (overlayMesh) overlayMesh.visible = false;
    return enabled;
  }

  function toggle() {
    return setEnabled(!enabled);
  }

  function isEnabled() {
    return enabled;
  }

  /**
   * Renders the exact S4 mask pass into `maskRT` and shows `overlayMesh` (no-op when OFF).
   * @param {THREE.WebGLRenderer | null | undefined} renderer
   * @param {THREE.Scene | null | undefined} scene
   * @param {THREE.Camera | null | undefined} camera
   */
  function update(renderer, scene, camera) {
    if (!enabled || disposed || !renderer || !scene || !camera) return;
    ensureResources(renderer);
    if (!maskRT || !overlayMesh) return;

    const prevRT = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevBg = scene.background;
    const prevFog = scene.fog;
    const prevMask = camera.layers.mask;
    renderer.getClearColor(prevColor);
    const prevAlpha = renderer.getClearAlpha();

    try {
      overlayMesh.visible = false;
      scene.background = null;
      scene.fog = null;
      camera.layers.set(S4_SILHOUETTE_LAYER);
      renderer.setRenderTarget(maskRT);
      renderer.setClearColor(0x000000, 0);
      renderer.autoClear = false;
      renderer.clear(true, true, false);
      renderer.render(scene, camera);
    } finally {
      camera.layers.mask = prevMask;
      scene.background = prevBg;
      scene.fog = prevFog;
      renderer.setRenderTarget(prevRT);
      renderer.setClearColor(prevColor, prevAlpha);
      renderer.autoClear = prevAutoClear;
      overlayMesh.visible = enabled;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    enabled = false;
    if (overlayMesh) {
      stageRoot.remove(overlayMesh);
      overlayMesh = null;
    }
    maskRT?.dispose();
    quadGeo?.dispose();
    quadMat?.dispose();
    maskRT = null;
    quadGeo = null;
    quadMat = null;
  }

  return { setEnabled, toggle, isEnabled, update, dispose };
}
