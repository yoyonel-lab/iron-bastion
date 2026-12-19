// @ts-check
import * as THREE from 'three';
import { SUN_DIR, clamp } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { isCoarsePointer } from '../core/device.js';
import { ANALYTICAL_GRID_FRAG_PARS } from './analyticalGrid.js';
import { SHARED_WATER_SHADOW_UNIFORMS, buildWaterSoftShadowFragPars } from './waterSoftShadows.js';

export const CORRIDOR_SHADOW_MIN_Z = CORRIDOR_BOUNDS.minZ;
export const CORRIDOR_SHADOW_MAX_Z = CORRIDOR_BOUNDS.maxZ;
export const CORRIDOR_SHADOW_SPAN = CORRIDOR_BOUNDS.spanZ;

export const STATIC_SHADOW_SPEC = Object.freeze({
  elevationDeg: 18,
  defaultStrength: 0.72,
  backfaceCutoffNdl: -0.28,
  distFadeStartM: 225,
  distFadeEndM: 295,
  pcfLodDistM: 125,
  minStrengthEps: 0.001,
});

export const SHADOW_ELEVATION_RAD = (STATIC_SHADOW_SPEC.elevationDeg * Math.PI) / 180;

export function evalDirectSunVisibility(shadowFactor, strength = STATIC_SHADOW_SPEC.defaultStrength) {
  if (!Number.isFinite(strength) || strength <= STATIC_SHADOW_SPEC.minStrengthEps) return 1.0;
  const s = clamp(strength, 0, 1);
  return clamp(((Number.isFinite(shadowFactor) ? shadowFactor : 1.0) - (1.0 - s)) / s, 0.0, 1.0);
}

export function computeShadowSunDirection(sunDir = SUN_DIR, elevationRad = SHADOW_ELEVATION_RAD) {
  const h = Math.hypot(sunDir.x, sunDir.z) || 1;
  const [c, s] = [Math.cos(elevationRad), Math.sin(elevationRad)];
  return new THREE.Vector3((sunDir.x / h) * c, s, (sunDir.z / h) * c).normalize();
}

const _v2 = (x, y) => ({ value: new THREE.Vector2(x, y) });
const _v4 = (x, y, z, w) => ({ value: new THREE.Vector4(x, y, z, w) });

export const SHARED_STATIC_SHADOW_UNIFORMS = {
  uStaticShadowMap: { value: null },
  uStaticShadowMatrix: { value: new THREE.Matrix4() },
  uStaticShadowTexelSize: _v2(1 / 1024, 1 / 2048),
  uStaticShadowScrollZ: { value: 0 },
  uStaticShadowParams: _v4(0, 0, 1, 0),
  uStaticShadowBias: _v2(0.26, 0.00085),
  uStaticShadowSunDir: { value: computeShadowSunDirection() },
  uBossShadowMap: { value: null },
  uBossShadowMatrix: { value: new THREE.Matrix4() },
  uBossShadowTexelSize: _v2(1 / 512, 1 / 512),
  uBossShadowParams: { value: new THREE.Vector3(0, 0.22, 0.0022) },
  uStaticShadowDebugOpt: _v4(0, 1, 0, 0),
};
const U = SHARED_STATIC_SHADOW_UNIFORMS;

export const bindStaticShadowUniforms = (uniforms) => Object.assign(uniforms, U, SHARED_WATER_SHADOW_UNIFORMS);

const _eps = STATIC_SHADOW_SPEC.minStrengthEps.toFixed(3);
// Requires GLSL ES 3.00 (Three.js auto-promotes built-in + ShaderMaterial; do NOT inject into RawShaderMaterial)
export const STATIC_SHADOW_FRAG_PARS = `
${ANALYTICAL_GRID_FRAG_PARS}
uniform sampler2DShadow uStaticShadowMap; uniform mat4 uStaticShadowMatrix; uniform vec2 uStaticShadowTexelSize;
uniform float uStaticShadowScrollZ; uniform vec4 uStaticShadowParams; uniform vec2 uStaticShadowBias;
uniform vec3 uStaticShadowSunDir; uniform sampler2DShadow uBossShadowMap; uniform mat4 uBossShadowMatrix;
uniform vec2 uBossShadowTexelSize; uniform vec3 uBossShadowParams; uniform vec4 uStaticShadowDebugOpt;
float _tapStaticShadowDepth(vec2 uv, float cmp) { return texture(uStaticShadowMap, vec3(uv, cmp)); }
float _tapBossShadowDepth(vec2 uv, float cmp) { return texture(uBossShadowMap, vec3(uv, cmp)); }
mat2 _shadowIgnRot(vec2 fc) { float a = 6.2831853 * fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715)))), s = sin(a), c = cos(a); return mat2(c, -s, s, c); }
float _sampleStaticShadowPCF(vec2 uv, float cmp, vec2 r, float pcf, mat2 rot) {
  if (pcf < 0.5) return _tapStaticShadowDepth(uv, cmp);
  if (pcf < 1.5) return 0.5 * (_tapStaticShadowDepth(uv + (rot * vec2(0.450, 0.120)) * r, cmp) + _tapStaticShadowDepth(uv + (rot * vec2(-0.450, -0.120)) * r, cmp));
  return 0.25 * (_tapStaticShadowDepth(uv + (rot * vec2(0.354, 0.0)) * r, cmp) + _tapStaticShadowDepth(uv + (rot * vec2(-0.452, 0.414)) * r, cmp) + _tapStaticShadowDepth(uv + (rot * vec2(0.069, -0.788)) * r, cmp) + _tapStaticShadowDepth(uv + (rot * vec2(0.569, 0.742)) * r, cmp));
}
float _sampleBossShadowPCF(vec2 uv, float cmp, vec2 r, float pcf, mat2 rot) {
  if (pcf < 0.5) return _tapBossShadowDepth(uv, cmp);
  if (pcf < 1.5) return 0.5 * (_tapBossShadowDepth(uv + (rot * vec2(0.450, 0.120)) * r, cmp) + _tapBossShadowDepth(uv + (rot * vec2(-0.450, -0.120)) * r, cmp));
  return 0.25 * (_tapBossShadowDepth(uv + (rot * vec2(0.354, 0.0)) * r, cmp) + _tapBossShadowDepth(uv + (rot * vec2(-0.452, 0.414)) * r, cmp) + _tapBossShadowDepth(uv + (rot * vec2(0.069, -0.788)) * r, cmp) + _tapBossShadowDepth(uv + (rot * vec2(0.569, 0.742)) * r, cmp));
}
float evalDirectSunVisibility(float shadowFactor) { float s = clamp(uStaticShadowParams.x, 0.0, 1.0); return s <= ${_eps} ? 1.0 : clamp((shadowFactor - (1.0 - s)) / max(s, ${_eps}), 0.0, 1.0); }
float evalStaticShadowFactor(vec3 worldPos, vec3 worldNorm, float horizonDist) {
  float strength = uStaticShadowParams.x; if (strength <= ${_eps}) return 1.0;
  vec3 nW = normalize(worldNorm + vec3(0.0, 1e-5, 0.0)); float ndl = dot(nW, uStaticShadowSunDir);
  if (ndl <= ${STATIC_SHADOW_SPEC.backfaceCutoffNdl.toFixed(2)}) return 1.0;
  float distFade = uStaticShadowDebugOpt.z > 0.5 ? 1.0 : (1.0 - smoothstep(${STATIC_SHADOW_SPEC.distFadeStartM.toFixed(1)}, ${STATIC_SHADOW_SPEC.distFadeEndM.toFixed(1)}, horizonDist));
  if (distFade <= ${_eps}) return 1.0;
  float slopeFactor = 1.0 - clamp(ndl, 0.0, 1.0), rMul = max(0.15, uStaticShadowDebugOpt.y), effPcf = horizonDist > ${STATIC_SHADOW_SPEC.pcfLodDistM.toFixed(1)} ? 0.0 : uStaticShadowParams.z;
  mat2 rot = effPcf >= 0.5 ? _shadowIgnRot(gl_FragCoord.xy) : mat2(1.0); float factor = 1.0;
  vec3 sPos = worldPos + nW * (uStaticShadowBias.x * (1.0 - clamp(ndl, 0.0, 1.0) * 0.45));
  if (!(uStaticShadowParams.y > 0.5 && (worldPos.z < ${(CORRIDOR_SHADOW_MIN_Z - 4).toFixed(1)} || worldPos.z > ${(CORRIDOR_SHADOW_MAX_Z + 1).toFixed(1)}))) {
    float spanFade = uStaticShadowParams.y > 0.5 ? (1.0 - smoothstep(${(CORRIDOR_SHADOW_MAX_Z - 1.5).toFixed(1)}, ${(CORRIDOR_SHADOW_MAX_Z + 1).toFixed(1)}, worldPos.z)) * smoothstep(${(CORRIDOR_SHADOW_MIN_Z - 4).toFixed(1)}, ${CORRIDOR_SHADOW_MIN_Z.toFixed(1)}, worldPos.z) : 1.0;
    if (uStaticShadowParams.y > 0.5) sPos.z = mod(sPos.z - uStaticShadowScrollZ + ${(-CORRIDOR_SHADOW_MIN_Z).toFixed(1)}, ${CORRIDOR_SHADOW_SPAN.toFixed(1)}) - ${(-CORRIDOR_SHADOW_MIN_Z).toFixed(1)};
    vec4 cp = uStaticShadowMatrix * vec4(sPos, 1.0); vec3 proj = cp.xyz / cp.w * 0.5 + 0.5;
    if (proj.x > 0.0 && proj.x < 1.0 && proj.y > 0.0 && proj.y < 1.0 && proj.z > 0.0 && proj.z < 1.0) {
      float lit = _sampleStaticShadowPCF(proj.xy, proj.z - uStaticShadowBias.y * (1.0 + slopeFactor * 2.2), uStaticShadowTexelSize * (2.35 * rMul), effPcf, rot);
      float edge = smoothstep(0.0, 0.035, proj.x) * smoothstep(0.0, 0.035, 1.0 - proj.x) * smoothstep(0.0, 0.025, proj.y) * smoothstep(0.0, 0.025, 1.0 - proj.y);
      factor = mix(1.0, lit, clamp(strength * edge * distFade * spanFade, 0.0, 1.0));
    }
  }
  float bMode = uBossShadowParams.x;
  if (bMode < -0.001 || (bMode > 0.001 && factor > 1.0 - strength + 0.02)) {
    vec4 bClip = uBossShadowMatrix * vec4(worldPos + nW * (uBossShadowParams.y * (1.0 - clamp(ndl, 0.0, 1.0) * 0.45)), 1.0);
    vec3 bp = bClip.xyz / bClip.w * 0.5 + 0.5;
    if (bp.x > 0.0 && bp.x < 1.0 && bp.y > 0.0 && bp.y < 1.0 && bp.z > 0.0 && bp.z < 1.0) {
      float bRad = bMode < -0.001 ? 1.65 : 2.55;
      float bLit = _sampleBossShadowPCF(bp.xy, bp.z - uBossShadowParams.z * (1.0 + slopeFactor * 2.2), uBossShadowTexelSize * (bRad * rMul), effPcf, rot);
      float bEdge = smoothstep(0.0, 0.05, bp.x) * smoothstep(0.0, 0.05, 1.0 - bp.x) * smoothstep(0.0, 0.05, bp.y) * smoothstep(0.0, 0.05, 1.0 - bp.y);
      // Hero Focus (bMode < 0) bakes the FULL shadowScene (incl. neighbor Sea Stacks with 70-105m sun headroom),
      // so mix() replaces 15.6cm corridor texel bloat with crisp 5.9cm edges; Boss (bMode > 0) renders only the
      // Boss proxy and must combine additively via min() to preserve static corridor shadows.
      if (bMode < -0.001) {
        float bFac = mix(1.0, bLit, clamp(strength * distFade, 0.0, 1.0));
        factor = mix(factor, bFac, clamp((-bMode) * bEdge, 0.0, 1.0));
      } else {
        factor = min(factor, mix(1.0, bLit, clamp(strength * bMode * bEdge * distFade, 0.0, 1.0)));
      }
    }
  }
  return factor;
}
vec3 evalStaticShadowDebugColor(vec3 worldPos, float sf) {
  if (uStaticShadowDebugOpt.x < 0.5) return vec3(sf);
  bool useBoss = uStaticShadowDebugOpt.x > 1.5; vec2 ts = useBoss ? uBossShadowTexelSize : uStaticShadowTexelSize;
  vec4 cc = (useBoss ? uBossShadowMatrix : uStaticShadowMatrix) * vec4(worldPos, 1.0);
  vec2 tcD = evalGridDeriv((cc.xy / max(abs(cc.w), 1e-5) * 0.5 + 0.5) / max(ts, vec2(1e-5)));
  vec3 sPos = worldPos; bool nearWrap = false;
  if (!useBoss && uStaticShadowParams.y > 0.5) {
    if (sPos.z < -314.0 || sPos.z > 46.0) return vec3(0.72, 0.14, 0.18) * (0.55 + 0.45 * sf);
    float rawZ = mod(sPos.z - uStaticShadowScrollZ + 310.0, 355.0) - 310.0; nearWrap = (rawZ < -307.5 || rawZ > 42.5); sPos.z = rawZ;
  }
  vec4 cp = (useBoss ? uBossShadowMatrix : uStaticShadowMatrix) * vec4(sPos, 1.0); vec3 proj = cp.xyz / cp.w * 0.5 + 0.5;
  if (proj.x <= 0.0 || proj.x >= 1.0 || proj.y <= 0.0 || proj.y >= 1.0 || proj.z <= 0.0 || proj.z >= 1.0) return vec3(0.72, 0.14, 0.18) * (0.55 + 0.45 * sf);
  vec2 tc = proj.xy / max(ts, vec2(1e-5)); float ck = evalAnalyticalChecker(tc, tcD), bd = evalPristineGrid(tc, tcD, 0.16);
  vec3 col = mix(mix(mix(vec3(0.14, 0.22, 0.62), vec3(0.24, 0.34, 0.82), ck), mix(vec3(0.18, 0.78, 0.46), vec3(0.32, 0.92, 0.62), ck), smoothstep(0.35, 0.92, sf)), vec3(0.05, 0.08, 0.14), bd * 0.48);
  return nearWrap ? mix(col, vec3(1.0, 0.88, 0.15), 0.72) : col;
}
vec3 evalWaterRoleDebugColor(vec3 baseCol, float sf) {
  return uStaticShadowDebugOpt.w < 0.5 ? baseCol : (uStaticShadowDebugOpt.w > 1.5 && uStaticShadowDebugOpt.w < 2.5 ? vec3(0.08, 0.12, 0.18) * (0.65 + 0.35 * sf) : vec3(0.02, 0.72, 0.84) * (0.45 + 0.55 * sf));
}
${buildWaterSoftShadowFragPars(STATIC_SHADOW_SPEC)}`;

const mkSpec = (enabled, width, height, depth24, pcf, mode, bossMapSize) => ({
  enabled,
  width,
  height,
  depth24,
  pcf,
  mode,
  bossMapSize,
});

export function resolveStaticShadowSpec(settings, win = globalThis.window) {
  const mode = Number.parseInt(settings?.staticShadowMode ?? 2, 10);
  if (mode <= 0) return mkSpec(false, 512, 1024, false, 0, 0, 0);
  const preset = settings?.preset || 'HIGH';
  if (mode === 1 || preset === 'MOBILE' || preset === 'PERFORMANCE')
    return mkSpec(true, 512, 1024, false, 0, 1, 256);
  if (preset === 'BALANCED') return mkSpec(true, 512, 2048, false, 1, 2, 256);
  const mobile = isCoarsePointer(win);
  if (mobile && preset === 'HIGH') return mkSpec(true, 1024, 2048, false, 1, 2, 256);
  return mkSpec(true, 1024, 2048, !mobile, 2, 2, 512);
}

export function syncStaticShadowUniforms(settings, shadowDebug = null) {
  const spec = resolveStaticShadowSpec(settings);
  const str = Number.isFinite(settings?.staticShadowStrength)
    ? settings.staticShadowStrength
    : STATIC_SHADOW_SPEC.defaultStrength;
  U.uStaticShadowParams.value.x = spec.enabled ? clamp(str, 0, 1) : 0;
  U.uStaticShadowParams.value.z = spec.pcf;
  if (shadowDebug !== null) U.uStaticShadowParams.value.w = shadowDebug ? 1 : 0;
  return spec;
}

export function createShadowDepthMat() {
  const vs = `void main() { vec4 wp = vec4(position, 1.0);
#ifdef USE_INSTANCING
wp = instanceMatrix * wp;
#endif
gl_Position = projectionMatrix * viewMatrix * (modelMatrix * wp); gl_Position.z = max(gl_Position.z, -gl_Position.w); }`;
  const opts = {
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: 1.8,
    polygonOffsetUnits: 2.5,
    vertexShader: vs,
    fragmentShader: 'void main() {}',
  };
  return Object.assign(new THREE.ShaderMaterial(opts), {
    customProgramCacheKey: () => 'static-shadow-depth-v2-clamp',
  });
}

const _clearDepthOne = new Float32Array([1.0]);
function makeShadowDepthTexture(w, h, depth24) {
  const depthTexture = new THREE.DepthTexture(w, h);
  Object.assign(depthTexture, {
    type: depth24 ? THREE.UnsignedIntType : THREE.UnsignedShortType,
    format: THREE.DepthFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    compareFunction: THREE.LessEqualCompare,
    generateMipmaps: false,
  });
  return depthTexture;
}
function clearActiveFboDepth(gl) {
  const prevScissor = gl.isEnabled(gl.SCISSOR_TEST);
  const prevDepthMask = gl.getParameter(gl.DEPTH_WRITEMASK);
  if (prevScissor) gl.disable(gl.SCISSOR_TEST);
  if (!prevDepthMask) gl.depthMask(true);
  gl.clearBufferfv(gl.DEPTH, 0, _clearDepthOne);
  if (!prevDepthMask) gl.depthMask(false);
  if (prevScissor) gl.enable(gl.SCISSOR_TEST);
}
function attachDepthOnlyFbo(renderer, depthTexture) {
  const gl = renderer?.getContext?.();
  if (
    !gl ||
    typeof gl.drawBuffers !== 'function' ||
    typeof renderer?.initTexture !== 'function' ||
    typeof renderer?.setRenderTargetFramebuffer !== 'function'
  ) {
    return null;
  }
  depthTexture.needsUpdate = true;
  renderer.initTexture(depthTexture);
  const webglTex = renderer.properties?.get?.(depthTexture)?.__webglTexture;
  if (!webglTex) return null;
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, webglTex, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer?.(gl.NONE);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  if (complete) clearActiveFboDepth(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
  if (!complete) {
    gl.deleteFramebuffer(fbo);
    return null;
  }
  return { gl, fbo };
}
function clearDepthWithDummyColorRbo(renderer, depthTexture) {
  const gl = renderer?.getContext?.();
  const webglTex = renderer?.properties?.get?.(depthTexture)?.__webglTexture;
  if (!gl || !webglTex || typeof gl.createRenderbuffer !== 'function') return;
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const fbo = gl.createFramebuffer();
  const rbo = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, rbo);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.R8, 1, 1);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, webglTex, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) clearActiveFboDepth(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
  gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteRenderbuffer(rbo);
}
export function createFallbackShadowDepthTexture(renderer) {
  const tex = makeShadowDepthTexture(1, 1, false);
  const fboInfo = attachDepthOnlyFbo(renderer, tex);
  if (fboInfo) fboInfo.gl.deleteFramebuffer(fboInfo.fbo);
  else clearDepthWithDummyColorRbo(renderer, tex);
  return tex;
}
export function createShadowRenderTarget(w, h, depth24, renderer = null) {
  const depthTexture = makeShadowDepthTexture(w, h, depth24);
  const gl = renderer?.getContext?.();
  if (!gl) {
    return new THREE.WebGLRenderTarget(w, h, { count: 0, depthBuffer: true, stencilBuffer: false, depthTexture });
  }
  const fboInfo = attachDepthOnlyFbo(renderer, depthTexture);
  if (fboInfo) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      count: 0,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture,
    });
    renderer.setRenderTargetFramebuffer(rt, fboInfo.fbo);
    rt.addEventListener('dispose', () => {
      fboInfo.gl.deleteFramebuffer(fboInfo.fbo);
      renderer.properties?.remove?.(rt);
    });
    return rt;
  }
  // Color-only dummy attachment fallback (depthTexture keeps LinearFilter + HW compare)
  const f = THREE.NearestFilter;
  const rt = new THREE.WebGLRenderTarget(w, h, {
    minFilter: f,
    magFilter: f,
    format: THREE.RedFormat,
    depthBuffer: true,
    stencilBuffer: false,
    depthTexture,
  });
  rt.texture.generateMipmaps = false;
  return rt;
}
