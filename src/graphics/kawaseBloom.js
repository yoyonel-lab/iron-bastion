import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const KAWASE_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Pass 1 (hdr_main -> 1/4 mip1): 5-tap full 4x4 footprint bright-pass extract with soft knee
// and DRS sub-viewport UV clamping (0 RT reallocations during Dynamic Resolution Scaling).
const KAWASE_DOWN1_FRAG = `
  uniform sampler2D tDiffuse;
  uniform vec2 uSrcTexelSize;
  uniform vec2 uViewportUvScale;
  uniform vec2 uMaxSrcUv;
  uniform float uThreshold;
  varying vec2 vUv;

  vec3 extractBright(vec3 c) {
    vec3 safe = min(max(c, vec3(0.0)), vec3(18.0));
    float peak = max(safe.r, max(safe.g, safe.b));
    float knee = 0.24;
    float soft = clamp(peak - (uThreshold - knee), 0.0, knee * 2.0);
    soft = (soft * soft) / (4.0 * knee + 1e-5);
    float contrib = max(soft, peak - uThreshold) / max(peak, 1e-4);
    return safe * max(contrib, 0.0);
  }

  void main() {
    vec2 baseUv = clamp(vUv * uViewportUvScale, vec2(0.0), uMaxSrcUv);
    vec2 off = uSrcTexelSize;
    vec3 sum = extractBright(texture2D(tDiffuse, baseUv).rgb) * 4.0;
    sum += extractBright(texture2D(tDiffuse, clamp(baseUv + vec2(-off.x, -off.y), vec2(0.0), uMaxSrcUv)).rgb);
    sum += extractBright(texture2D(tDiffuse, clamp(baseUv + vec2( off.x, -off.y), vec2(0.0), uMaxSrcUv)).rgb);
    sum += extractBright(texture2D(tDiffuse, clamp(baseUv + vec2(-off.x,  off.y), vec2(0.0), uMaxSrcUv)).rgb);
    sum += extractBright(texture2D(tDiffuse, clamp(baseUv + vec2( off.x,  off.y), vec2(0.0), uMaxSrcUv)).rgb);
    gl_FragColor = vec4(sum * 0.125, 1.0);
  }
`;

// Pass 2 (1/4 mip1 -> 1/8 mip2): ARM Mali SIGGRAPH 2015 Dual-Kawase 5-tap downsample.
const KAWASE_DOWN2_FRAG = `
  uniform sampler2D tDiffuse;
  uniform vec2 uTexelSize;
  varying vec2 vUv;

  void main() {
    vec2 hp = uTexelSize * 1.25;
    vec3 sum = texture2D(tDiffuse, vUv).rgb * 4.0;
    sum += texture2D(tDiffuse, vUv + vec2(-hp.x, -hp.y)).rgb;
    sum += texture2D(tDiffuse, vUv + vec2( hp.x, -hp.y)).rgb;
    sum += texture2D(tDiffuse, vUv + vec2(-hp.x,  hp.y)).rgb;
    sum += texture2D(tDiffuse, vUv + vec2( hp.x,  hp.y)).rgb;
    gl_FragColor = vec4(sum * 0.125, 1.0);
  }
`;

// Pass 3 (1/8 mip2 -> 1/4 mip1, additive): 8-tap Dual-Kawase tent upsample layered onto
// mip1's crisp tight core glow so lasers/thrusters get both tight core + wide silky halo.
const KAWASE_UP_FRAG = `
  uniform sampler2D tDiffuse;
  uniform vec2 uTexelSize;
  uniform float uWideWeight;
  varying vec2 vUv;

  void main() {
    vec2 hp = uTexelSize * 1.25;
    vec3 sum = texture2D(tDiffuse, vUv + vec2(-hp.x * 2.0, 0.0)).rgb;
    sum += texture2D(tDiffuse, vUv + vec2(-hp.x,  hp.y)).rgb * 2.0;
    sum += texture2D(tDiffuse, vUv + vec2(0.0,  hp.y * 2.0)).rgb;
    sum += texture2D(tDiffuse, vUv + vec2( hp.x,  hp.y)).rgb * 2.0;
    sum += texture2D(tDiffuse, vUv + vec2( hp.x * 2.0, 0.0)).rgb;
    sum += texture2D(tDiffuse, vUv + vec2( hp.x, -hp.y)).rgb * 2.0;
    sum += texture2D(tDiffuse, vUv + vec2(0.0, -hp.y * 2.0)).rgb;
    sum += texture2D(tDiffuse, vUv + vec2(-hp.x, -hp.y)).rgb * 2.0;
    gl_FragColor = vec4((sum / 12.0) * uWideWeight, 1.0);
  }
`;

function createBloomRT(w, h, packedHdr = false) {
  return new THREE.WebGLRenderTarget(w, h, {
    format: packedHdr ? THREE.RGBFormat : THREE.RGBAFormat,
    type: packedHdr ? THREE.UnsignedInt101111Type : THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    samples: 0,
  });
}

function createKawaseMaterial(fragmentShader, uniforms, cacheKey, extra = {}) {
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: KAWASE_VERT,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    fog: false,
    toneMapped: false,
    ...extra,
  });
  mat.customProgramCacheKey = () => cacheKey;
  return mat;
}

/**
 * Lightweight 2-RT / 3-pass ARM Dual-Kawase Bloom (1/4 -> 1/8 -> additive 1/4).
 * Output (`kawase_mip1`) is composited directly inside CinematicLensPass (+0 extra blend pass).
 */
export class KawaseBloomPass extends Pass {
  constructor(width, height, strength = 0.64, threshold = 1.05, { packedHdr = false } = {}) {
    super();
    this.strength = strength;
    this.threshold = threshold;
    this.packedHdr = Boolean(packedHdr);
    this.needsSwap = false;
    this.renderToScreen = false;

    const w1 = Math.max(2, Math.floor(width / 4));
    const h1 = Math.max(2, Math.floor(height / 4));
    const w2 = Math.max(2, Math.floor(width / 8));
    const h2 = Math.max(2, Math.floor(height / 8));

    this.mip1 = createBloomRT(w1, h1, this.packedHdr);
    this.mip2 = createBloomRT(w2, h2, this.packedHdr);

    this.down1Mat = createKawaseMaterial(
      KAWASE_DOWN1_FRAG,
      {
        tDiffuse: { value: null },
        uSrcTexelSize: { value: new THREE.Vector2(1 / Math.max(1, width), 1 / Math.max(1, height)) },
        uViewportUvScale: { value: new THREE.Vector2(1, 1) },
        uMaxSrcUv: { value: new THREE.Vector2(1 - 0.5 / Math.max(1, width), 1 - 0.5 / Math.max(1, height)) },
        uThreshold: { value: threshold },
      },
      'kawase-bloom-down1-v1',
      { blending: THREE.NoBlending }
    );

    this.down2Mat = createKawaseMaterial(
      KAWASE_DOWN2_FRAG,
      {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / w1, 1 / h1) },
      },
      'kawase-bloom-down2-v1',
      { blending: THREE.NoBlending }
    );

    this.upMat = createKawaseMaterial(
      KAWASE_UP_FRAG,
      {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / w2, 1 / h2) },
        uWideWeight: { value: 1.15 },
      },
      'kawase-bloom-up-v1',
      { transparent: true, blending: THREE.AdditiveBlending }
    );

    this.fsQuad = new FullScreenQuad(this.down1Mat);
  }

  setViewportUvScale(uvX, uvY, maxW, maxH) {
    const invW = 1 / Math.max(1, maxW);
    const invH = 1 / Math.max(1, maxH);
    this.down1Mat.uniforms.uSrcTexelSize.value.set(invW, invH);
    this.down1Mat.uniforms.uViewportUvScale.value.set(uvX, uvY);
    this.down1Mat.uniforms.uMaxSrcUv.value.set(Math.max(0, uvX - invW * 0.5), Math.max(0, uvY - invH * 0.5));
  }

  setSize(width, height) {
    const w1 = Math.max(2, Math.floor(width / 4));
    const h1 = Math.max(2, Math.floor(height / 4));
    const w2 = Math.max(2, Math.floor(width / 8));
    const h2 = Math.max(2, Math.floor(height / 8));
    if (this.mip1.width !== w1 || this.mip1.height !== h1) this.mip1.setSize(w1, h1);
    if (this.mip2.width !== w2 || this.mip2.height !== h2) this.mip2.setSize(w2, h2);
    this.down2Mat.uniforms.uTexelSize.value.set(1 / w1, 1 / h1);
    this.upMat.uniforms.uTexelSize.value.set(1 / w2, 1 / h2);
  }

  getOutputTexture() {
    return this.mip1.texture;
  }

  getRenderTargets() {
    return [
      { name: 'kawase_mip1', rt: this.mip1, role: 'postfx_2d' },
      { name: 'kawase_mip2', rt: this.mip2, role: 'postfx_2d' },
    ];
  }

  render(renderer, _writeBuffer, readBuffer) {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      this.down1Mat.uniforms.tDiffuse.value = readBuffer.texture;
      renderer.setRenderTarget(this.mip1);
      this.fsQuad.material = this.down1Mat;
      this.fsQuad.render(renderer);

      this.down2Mat.uniforms.tDiffuse.value = this.mip1.texture;
      renderer.setRenderTarget(this.mip2);
      this.fsQuad.material = this.down2Mat;
      this.fsQuad.render(renderer);

      this.upMat.uniforms.tDiffuse.value = this.mip2.texture;
      renderer.setRenderTarget(this.mip1);
      this.fsQuad.material = this.upMat;
      this.fsQuad.render(renderer);
    } finally {
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(prevTarget);
    }
  }

  dispose() {
    this.mip1.dispose();
    this.mip2.dispose();
    this.down1Mat.dispose();
    this.down2Mat.dispose();
    this.upMat.dispose();
    this.fsQuad.dispose();
  }
}
