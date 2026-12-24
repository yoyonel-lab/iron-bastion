// @ts-check
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const KAWASE_MIP1_DIV = 4;
const KAWASE_MIP2_DIV = 8;
const KAWASE_DEFAULT_STRENGTH = 0.64;
const KAWASE_DEFAULT_THRESHOLD = 1.05;
const KAWASE_WIDE_WEIGHT = 1.15; // Weights wide 1/8 additive halo relative to core 1/4 (1.0), distinct from global KAWASE_BLOOM_GAIN in postfx.js

const KAWASE_VERT = `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`;
const KAWASE_DOWN1_FRAG = `uniform sampler2D tDiffuse;uniform vec2 uSrcTexelSize,uViewportUvScale,uMaxSrcUv;uniform float uThreshold;varying vec2 vUv;
vec3 extractBright(vec3 c){vec3 s=min(max(c,vec3(0.0)),vec3(18.0));float pk=max(s.r,max(s.g,s.b)),sf=clamp(pk-(uThreshold-0.24),0.0,0.48);return s*max(max((sf*sf)/0.96001,pk-uThreshold)/max(pk,1e-4),0.0);}
void main(){vec2 b=clamp(vUv*uViewportUvScale,vec2(0.0),uMaxSrcUv),o=uSrcTexelSize,z=vec2(0.0);vec3 sum=extractBright(texture2D(tDiffuse,b).rgb)*4.0+extractBright(texture2D(tDiffuse,clamp(b+vec2(-o.x,-o.y),z,uMaxSrcUv)).rgb)+extractBright(texture2D(tDiffuse,clamp(b+vec2(o.x,-o.y),z,uMaxSrcUv)).rgb)+extractBright(texture2D(tDiffuse,clamp(b+vec2(-o.x,o.y),z,uMaxSrcUv)).rgb)+extractBright(texture2D(tDiffuse,clamp(b+vec2(o.x,o.y),z,uMaxSrcUv)).rgb);gl_FragColor=vec4(sum*0.125,1.0);}`;
const KAWASE_DOWN2_FRAG = `uniform sampler2D tDiffuse;uniform vec2 uTexelSize;varying vec2 vUv;
void main(){vec2 h=uTexelSize*1.25;gl_FragColor=vec4((texture2D(tDiffuse,vUv).rgb*4.0+texture2D(tDiffuse,vUv+vec2(-h.x,-h.y)).rgb+texture2D(tDiffuse,vUv+vec2(h.x,-h.y)).rgb+texture2D(tDiffuse,vUv+vec2(-h.x,h.y)).rgb+texture2D(tDiffuse,vUv+vec2(h.x,h.y)).rgb)*0.125,1.0);}`;
const KAWASE_UP_FRAG = `uniform sampler2D tDiffuse;uniform vec2 uTexelSize;uniform float uWideWeight;varying vec2 vUv;
void main(){vec2 h=uTexelSize*1.25;gl_FragColor=vec4(((texture2D(tDiffuse,vUv+vec2(-h.x*2.0,0.0)).rgb+texture2D(tDiffuse,vUv+vec2(-h.x,h.y)).rgb*2.0+texture2D(tDiffuse,vUv+vec2(0.0,h.y*2.0)).rgb+texture2D(tDiffuse,vUv+vec2(h.x,h.y)).rgb*2.0+texture2D(tDiffuse,vUv+vec2(h.x*2.0,0.0)).rgb+texture2D(tDiffuse,vUv+vec2(h.x,-h.y)).rgb*2.0+texture2D(tDiffuse,vUv+vec2(0.0,-h.y*2.0)).rgb+texture2D(tDiffuse,vUv+vec2(-h.x,-h.y)).rgb*2.0)/12.0)*uWideWeight,1.0);}`;

const mipDim = (v, div) => Math.max(2, Math.floor(v / div));
function validateThreshold(v) {
  if (!Number.isFinite(v) || v < 0) {
    throw new RangeError(`Threshold must be a finite number >= 0, got ${v}`);
  }
  return v;
}
const createBloomRT = (w, h) =>
  new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    samples: 0,
  });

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
 * Dual-filter Kawase HDR bloom pass using two `HalfFloatType` render targets (`1/4` and `1/8` resolution).
 * Replaces 11-pass `UnrealBloomPass` with 3 fullscreen draws (`down1` bright-extract -> `down2` -> additive `up`),
 * supporting dynamic resolution scaling (DRS) sub-viewport UV clamping on `mip1`.
 */
export class KawaseBloomPass extends Pass {
  /**
   * @param {number} width - Allocated render width in px.
   * @param {number} height - Allocated render height in px.
   * @param {number} [strength=0.64] - Bloom intensity multiplier exposed to downstream composite.
   * @param {number} [threshold=1.05] - Soft HDR bright-pass knee threshold in linear luminance units.
   * @throws {RangeError} If threshold is not a finite number >= 0.
   */
  constructor(width, height, strength = KAWASE_DEFAULT_STRENGTH, threshold = KAWASE_DEFAULT_THRESHOLD) {
    super();
    this.strength = strength;
    this._threshold = validateThreshold(threshold);
    this.needsSwap = this.renderToScreen = false;
    const [w1, h1, w2, h2] = [
      mipDim(width, KAWASE_MIP1_DIV),
      mipDim(height, KAWASE_MIP1_DIV),
      mipDim(width, KAWASE_MIP2_DIV),
      mipDim(height, KAWASE_MIP2_DIV),
    ];
    const [iw, ih] = [1 / Math.max(1, width), 1 / Math.max(1, height)];
    this.mip1 = createBloomRT(w1, h1);
    this.mip2 = createBloomRT(w2, h2);
    this.down1Mat = createKawaseMaterial(
      KAWASE_DOWN1_FRAG,
      {
        tDiffuse: { value: null },
        uSrcTexelSize: { value: new THREE.Vector2(iw, ih) },
        uViewportUvScale: { value: new THREE.Vector2(1, 1) },
        uMaxSrcUv: { value: new THREE.Vector2(1 - 0.5 * iw, 1 - 0.5 * ih) },
        uThreshold: { value: this._threshold },
      },
      'kawase-bloom-down1-v1',
      { blending: THREE.NoBlending }
    );
    this.down2Mat = createKawaseMaterial(
      KAWASE_DOWN2_FRAG,
      { tDiffuse: { value: null }, uTexelSize: { value: new THREE.Vector2(1 / w1, 1 / h1) } },
      'kawase-bloom-down2-v1',
      { blending: THREE.NoBlending }
    );
    this.upMat = createKawaseMaterial(
      KAWASE_UP_FRAG,
      {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / w2, 1 / h2) },
        uWideWeight: { value: KAWASE_WIDE_WEIGHT },
      },
      'kawase-bloom-up-v1',
      { transparent: true, blending: THREE.AdditiveBlending }
    );
    this.fsQuad = new FullScreenQuad(this.down1Mat);
  }

  /**
   * Updates source texel size and DRS active sub-rect UV bounds so `down1` never bleeds outside the scaled viewport.
   * @param {number} uvX - Active width / allocated width in `(0, 1]`.
   * @param {number} uvY - Active height / allocated height in `(0, 1]`.
   * @param {number} maxW - Allocated source width in px.
   * @param {number} maxH - Allocated source height in px.
   * @returns {void}
   */
  setViewportUvScale(uvX, uvY, maxW, maxH) {
    const [invW, invH] = [1 / Math.max(1, maxW), 1 / Math.max(1, maxH)];
    const u = this.down1Mat.uniforms;
    u.uSrcTexelSize.value.set(invW, invH);
    u.uViewportUvScale.value.set(uvX, uvY);
    u.uMaxSrcUv.value.set(Math.max(0, uvX - invW * 0.5), Math.max(0, uvY - invH * 0.5));
  }

  /**
   * Resizes the `1/4` and `1/8` render targets and updates `down2`/`up` texel size uniforms.
   * @param {number} width - Allocated width in px.
   * @param {number} height - Allocated height in px.
   * @returns {void}
   */
  setSize(width, height) {
    const [w1, h1, w2, h2] = [
      mipDim(width, KAWASE_MIP1_DIV),
      mipDim(height, KAWASE_MIP1_DIV),
      mipDim(width, KAWASE_MIP2_DIV),
      mipDim(height, KAWASE_MIP2_DIV),
    ];
    if (this.mip1.width !== w1 || this.mip1.height !== h1) this.mip1.setSize(w1, h1);
    if (this.mip2.width !== w2 || this.mip2.height !== h2) this.mip2.setSize(w2, h2);
    this.down2Mat.uniforms.uTexelSize.value.set(1 / w1, 1 / h1);
    this.upMat.uniforms.uTexelSize.value.set(1 / w2, 1 / h2);
  }

  /**
   * Soft HDR bright-pass knee threshold in linear luminance units (synced to `down1Mat.uniforms.uThreshold`).
   * @returns {number}
   */
  get threshold() {
    return this._threshold;
  }

  /**
   * @param {number} v
   * @throws {RangeError} If threshold is not a finite number >= 0.
   */
  set threshold(v) {
    const next = validateThreshold(v);
    this._threshold = next;
    if (this.down1Mat) this.down1Mat.uniforms.uThreshold.value = next;
  }

  /**
   * Returns the upsampled bloom output texture (`mip1.texture`) for composite sampling.
   * @returns {THREE.Texture}
   */
  getOutputTexture() {
    return this.mip1.texture;
  }

  /**
   * Returns render target descriptors for VRAM/GPU audit registration.
   * @returns {Array<{ name: string, rt: THREE.WebGLRenderTarget, role: string }>}
   */
  getRenderTargets() {
    return [
      { name: 'kawase_mip1', rt: this.mip1, role: 'postfx_2d' },
      { name: 'kawase_mip2', rt: this.mip2, role: 'postfx_2d' },
    ];
  }

  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.ShaderMaterial} mat
   * @param {THREE.Texture} srcTex
   * @param {THREE.WebGLRenderTarget} dstRt
   */
  _runPass(renderer, mat, srcTex, dstRt) {
    mat.uniforms.tDiffuse.value = srcTex;
    renderer.setRenderTarget(dstRt);
    this.fsQuad.material = mat;
    this.fsQuad.render(renderer);
  }

  /**
   * Executes the 3-step Kawase bloom chain and restores `renderer.autoClear` and active render target.
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.WebGLRenderTarget} _writeBuffer
   * @param {THREE.WebGLRenderTarget} readBuffer
   * @returns {void}
   */
  render(renderer, _writeBuffer, readBuffer) {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      this._runPass(renderer, this.down1Mat, readBuffer.texture, this.mip1);
      this._runPass(renderer, this.down2Mat, this.mip1.texture, this.mip2);
      this._runPass(renderer, this.upMat, this.mip2.texture, this.mip1);
    } finally {
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(prevTarget);
    }
  }

  /**
   * Releases both `WebGLRenderTarget`s, all three shader materials, and the fullscreen quad.
   * @returns {void}
   */
  dispose() {
    for (const r of [this.mip1, this.mip2, this.down1Mat, this.down2Mat, this.upMat, this.fsQuad]) r.dispose();
  }
}
