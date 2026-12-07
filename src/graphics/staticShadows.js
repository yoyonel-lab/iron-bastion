import * as THREE from 'three';
import { SUN_DIR, clamp, lerp } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { isCoarsePointer } from '../core/device.js';
import { computeMinAreaObb2D, rotateLightBasis } from '../core/shadowFrustumObb.js';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';
import { createBossShadowPass } from './bossShadows.js';
import { ANALYTICAL_GRID_FRAG_PARS } from './analyticalGrid.js';

export const CORRIDOR_SHADOW_MIN_Z = CORRIDOR_BOUNDS.minZ;
export const CORRIDOR_SHADOW_MAX_Z = CORRIDOR_BOUNDS.maxZ;
export const CORRIDOR_SHADOW_SPAN = CORRIDOR_BOUNDS.spanZ;

const GHOST_OVERHANG_Z = 100;
const SHADOW_ELEVATION_RAD = (26 * Math.PI) / 180;
const RIGHT_OUTER_SKIP_X = 48;

const _tmpVec = new THREE.Vector3();
const _tmpMat4 = new THREE.Matrix4();
const _ghostMat4 = new THREE.Matrix4();
const _zeroMat4 = new THREE.Matrix4().makeScale(0, 0, 0);

/**
 * Shared runtime uniforms for static periodic/arena corridor shadows across all
 * PBR materials, ocean/jungle water, and foam collars (O(1) update, zero recompile).
 */
export const SHARED_STATIC_SHADOW_UNIFORMS = {
  uStaticShadowMap: { value: null },
  uStaticShadowMatrix: { value: new THREE.Matrix4() },
  uStaticShadowTexelSize: { value: new THREE.Vector2(1 / 1024, 1 / 2048) },
  uStaticShadowScrollZ: { value: 0.0 },
  uStaticShadowParams: { value: new THREE.Vector4(0.0, 0.0, 1.0, 0.0) }, // x=strength, y=periodic, z=pcfMode, w=debug
  uStaticShadowBias: { value: new THREE.Vector2(0.26, 0.00085) }, // x=normalOffset, y=depthBias
  uStaticShadowSunDir: { value: computeShadowSunDirection() },
  uBossShadowMap: { value: null },
  uBossShadowMatrix: { value: new THREE.Matrix4() },
  uBossShadowTexelSize: { value: new THREE.Vector2(1 / 512, 1 / 512) },
  uBossShadowParams: { value: new THREE.Vector3(0.0, 0.22, 0.0022) }, // x=enabled, y=normalOffset, z=depthBias
  uStaticShadowDebugOpt: { value: new THREE.Vector4(0.0, 1.0, 0.0, 0.0) }, // x=lixelGrid(0/1/2), y=pcfRadiusMul, z=noDistFade, w=roleView(0..3)
};

/** Attaches shared static-shadow uniform references to any Three.js shader uniforms object. */
export function bindStaticShadowUniforms(uniforms) {
  uniforms.uStaticShadowMap = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap;
  uniforms.uStaticShadowMatrix = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMatrix;
  uniforms.uStaticShadowTexelSize = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowTexelSize;
  uniforms.uStaticShadowScrollZ = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowScrollZ;
  uniforms.uStaticShadowParams = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams;
  uniforms.uStaticShadowBias = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowBias;
  uniforms.uStaticShadowSunDir = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowSunDir;
  uniforms.uBossShadowMap = SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMap;
  uniforms.uBossShadowMatrix = SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMatrix;
  uniforms.uBossShadowTexelSize = SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowTexelSize;
  uniforms.uBossShadowParams = SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams;
  uniforms.uStaticShadowDebugOpt = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt;
}

/** Portable WebGL2 (Desktop + Mali-G610) fragment shader helper for static periodic/arena + boss shadows. */
export const STATIC_SHADOW_FRAG_PARS = `
#ifndef USE_LEGACY_SHADOW_FAST
${ANALYTICAL_GRID_FRAG_PARS}
#endif
#ifdef USE_LEGACY_SHADOW_FAST
uniform highp sampler2DShadow uStaticShadowMap;
uniform highp sampler2DShadow uBossShadowMap;
#else
uniform sampler2D uStaticShadowMap;
uniform sampler2D uBossShadowMap;
#endif
uniform mat4 uStaticShadowMatrix;
uniform vec2 uStaticShadowTexelSize;
uniform float uStaticShadowScrollZ;
uniform vec4 uStaticShadowParams;
uniform vec2 uStaticShadowBias;
uniform vec3 uStaticShadowSunDir;
uniform mat4 uBossShadowMatrix;
uniform vec2 uBossShadowTexelSize;
uniform vec3 uBossShadowParams;
uniform vec4 uStaticShadowDebugOpt;

float _tapStaticShadowDepth(vec2 uv, float cmpDepth) {
  #ifdef USE_LEGACY_SHADOW_FAST
  return texture(uStaticShadowMap, vec3(uv, cmpDepth));
  #else
  float mapDepth = texture2D(uStaticShadowMap, uv).r;
  return cmpDepth <= mapDepth ? 1.0 : 0.0;
  #endif
}

float _tapBossShadowDepth(vec2 uv, float cmpDepth) {
  #ifdef USE_LEGACY_SHADOW_FAST
  return texture(uBossShadowMap, vec3(uv, cmpDepth));
  #else
  float mapDepth = texture2D(uBossShadowMap, uv).r;
  return cmpDepth <= mapDepth ? 1.0 : 0.0;
  #endif
}

#ifndef USE_LEGACY_SHADOW_FAST
// Per-pixel Interleaved Gradient Noise (IGN) rotation for Stratified Vogel / Poisson Disk PCF.
mat2 _shadowIgnRot(vec2 fc) {
  float ang = 6.2831853 * fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715))));
  float s = sin(ang);
  float c = cos(ang);
  return mat2(c, -s, s, c);
}

float _sampleStaticShadowPCF(vec2 uv, float cmpDepth, vec2 radius, float pcfMode, mat2 rot) {
  if (pcfMode < 0.5) return _tapStaticShadowDepth(uv, cmpDepth);
  if (pcfMode < 1.5) {
    float s = _tapStaticShadowDepth(uv + (rot * vec2( 0.354,  0.000)) * radius, cmpDepth);
    s += _tapStaticShadowDepth(uv + (rot * vec2(-0.452,  0.414)) * radius, cmpDepth);
    s += _tapStaticShadowDepth(uv + (rot * vec2( 0.069, -0.788)) * radius, cmpDepth);
    s += _tapStaticShadowDepth(uv + (rot * vec2( 0.569,  0.742)) * radius, cmpDepth);
    return s * 0.25;
  }
  float s = _tapStaticShadowDepth(uv + (rot * vec2( 0.250,  0.000)) * radius, cmpDepth);
  s += _tapStaticShadowDepth(uv + (rot * vec2(-0.319,  0.292)) * radius, cmpDepth);
  s += _tapStaticShadowDepth(uv + (rot * vec2( 0.049, -0.557)) * radius, cmpDepth);
  s += _tapStaticShadowDepth(uv + (rot * vec2( 0.402,  0.525)) * radius, cmpDepth);
  s += _tapStaticShadowDepth(uv + (rot * vec2(-0.745, -0.088)) * radius, cmpDepth);
  s += _tapStaticShadowDepth(uv + (rot * vec2( 0.668, -0.491)) * radius, cmpDepth);
  s += _tapStaticShadowDepth(uv + (rot * vec2(-0.200,  0.879)) * radius, cmpDepth);
  s += _tapStaticShadowDepth(uv + (rot * vec2(-0.440, -0.863)) * radius, cmpDepth);
  return s * 0.125;
}

float _sampleBossShadowPCF(vec2 uv, float cmpDepth, vec2 radius, float pcfMode, mat2 rot) {
  if (pcfMode < 0.5) return _tapBossShadowDepth(uv, cmpDepth);
  float s = _tapBossShadowDepth(uv + (rot * vec2( 0.354,  0.000)) * radius, cmpDepth);
  s += _tapBossShadowDepth(uv + (rot * vec2(-0.452,  0.414)) * radius, cmpDepth);
  s += _tapBossShadowDepth(uv + (rot * vec2( 0.069, -0.788)) * radius, cmpDepth);
  s += _tapBossShadowDepth(uv + (rot * vec2( 0.569,  0.742)) * radius, cmpDepth);
  return s * 0.25;
}
#endif

float evalStaticShadowFactor(vec3 worldPos, vec3 worldNorm, float horizonDist) {
  float strength = uStaticShadowParams.x;
  if (strength <= 0.001) return 1.0;

  vec3 nW = normalize(worldNorm + vec3(0.0, 1e-5, 0.0));
  float ndl = dot(nW, uStaticShadowSunDir);
  // 15.05 deg elevation delta between SUN_DIR (11 deg) and shadow map (26 deg) -> sin(15.05 deg) = 0.26;
  // cutoff at -0.28 guarantees zero direct-sunlight leaks on bevels while still early-outing backfaces.
  if (ndl <= -0.28) return 1.0;

  float distFade = uStaticShadowDebugOpt.z > 0.5 ? 1.0 : (1.0 - smoothstep(225.0, 295.0, horizonDist));
  if (distFade <= 0.001) return 1.0;

  float slopeFactor = 1.0 - clamp(ndl, 0.0, 1.0);
  #ifndef USE_LEGACY_SHADOW_FAST
  float rMul = max(0.15, uStaticShadowDebugOpt.y);
  // Distance-adaptive PCF LOD: beyond 125m one shadow texel is sub-pixel, so 1-tap is visually identical
  // while cutting distant canopy/ocean fragment bandwidth by 4x-8x on mobile tile GPUs (Mali-G610).
  float effPcf = horizonDist > 125.0 ? 0.0 : uStaticShadowParams.z;
  mat2 rot = effPcf >= 0.5 ? _shadowIgnRot(gl_FragCoord.xy) : mat2(1.0);
  #endif
  float factor = 1.0;

  vec3 sPos = worldPos + nW * (uStaticShadowBias.x * (1.0 - clamp(ndl, 0.0, 1.0) * 0.45));
  bool inPeriodicSpan = !(uStaticShadowParams.y > 0.5 && (worldPos.z < ${(CORRIDOR_SHADOW_MIN_Z - 4).toFixed(1)} || worldPos.z > ${(CORRIDOR_SHADOW_MAX_Z + 1).toFixed(1)}));
  if (inPeriodicSpan) {
    float spanFade = uStaticShadowParams.y > 0.5
      ? (1.0 - smoothstep(${(CORRIDOR_SHADOW_MAX_Z - 1.5).toFixed(1)}, ${(CORRIDOR_SHADOW_MAX_Z + 1).toFixed(1)}, worldPos.z)) * smoothstep(${(CORRIDOR_SHADOW_MIN_Z - 4).toFixed(1)}, ${CORRIDOR_SHADOW_MIN_Z.toFixed(1)}, worldPos.z)
      : 1.0;
    if (uStaticShadowParams.y > 0.5) {
      sPos.z = mod(sPos.z - uStaticShadowScrollZ + ${(-CORRIDOR_SHADOW_MIN_Z).toFixed(1)}, ${CORRIDOR_SHADOW_SPAN.toFixed(1)}) - ${(-CORRIDOR_SHADOW_MIN_Z).toFixed(1)};
    }

    vec4 clipPos = uStaticShadowMatrix * vec4(sPos, 1.0);
    vec3 proj = clipPos.xyz / clipPos.w * 0.5 + 0.5;
    if (proj.x > 0.0 && proj.x < 1.0 && proj.y > 0.0 && proj.y < 1.0 && proj.z > 0.0 && proj.z < 1.0) {
      float slopeBias = uStaticShadowBias.y * (1.0 + slopeFactor * 2.2);
      float cmpDepth = proj.z - slopeBias;
      #ifdef USE_LEGACY_SHADOW_FAST
      float lit = _tapStaticShadowDepth(proj.xy, cmpDepth);
      #else
      float lit = _sampleStaticShadowPCF(proj.xy, cmpDepth, uStaticShadowTexelSize * (2.35 * rMul), effPcf, rot);
      #endif

      float edgeU = smoothstep(0.0, 0.035, proj.x) * smoothstep(0.0, 0.035, 1.0 - proj.x);
      float edgeV = smoothstep(0.0, 0.025, proj.y) * smoothstep(0.0, 0.025, 1.0 - proj.y);
      factor = mix(1.0, lit, clamp(strength * edgeU * edgeV * distFade * spanFade, 0.0, 1.0));
    }
  }

  if (uBossShadowParams.x > 0.001 && factor > 1.0 - strength + 0.02) {
    vec3 bPos = worldPos + nW * (uBossShadowParams.y * (1.0 - clamp(ndl, 0.0, 1.0) * 0.45));
    vec4 bClip = uBossShadowMatrix * vec4(bPos, 1.0);
    vec3 bProj = bClip.xyz / bClip.w * 0.5 + 0.5;
    if (bProj.x > 0.0 && bProj.x < 1.0 && bProj.y > 0.0 && bProj.y < 1.0 && bProj.z > 0.0 && bProj.z < 1.0) {
      float bSlopeBias = uBossShadowParams.z * (1.0 + slopeFactor * 2.2);
      float bCmp = bProj.z - bSlopeBias;
      #ifdef USE_LEGACY_SHADOW_FAST
      float bLit = _tapBossShadowDepth(bProj.xy, bCmp);
      #else
      float bLit = _sampleBossShadowPCF(bProj.xy, bCmp, uBossShadowTexelSize * (2.55 * rMul), effPcf, rot);
      #endif
      float bEdgeU = smoothstep(0.0, 0.04, bProj.x) * smoothstep(0.0, 0.04, 1.0 - bProj.x);
      float bEdgeV = smoothstep(0.0, 0.04, bProj.y) * smoothstep(0.0, 0.04, 1.0 - bProj.y);
      float bFactor = mix(1.0, bLit, clamp(strength * uBossShadowParams.x * bEdgeU * bEdgeV * distFade, 0.0, 1.0));
      factor = min(factor, bFactor);
    }
  }

  return factor;
}

#ifdef USE_LEGACY_SHADOW_FAST
vec3 evalStaticShadowDebugColor(vec3 worldPos, float shadowFactor) { return vec3(shadowFactor); }
vec3 evalWaterRoleDebugColor(vec3 baseCol, float shadowFactor) { return baseCol; }
#else
vec3 evalStaticShadowDebugColor(vec3 worldPos, float shadowFactor) {
  if (uStaticShadowDebugOpt.x < 0.5) return vec3(shadowFactor);
  bool useBoss = uStaticShadowDebugOpt.x > 1.5;
  vec2 ts = useBoss ? uBossShadowTexelSize : uStaticShadowTexelSize;
  vec4 clipCont = (useBoss ? uBossShadowMatrix : uStaticShadowMatrix) * vec4(worldPos, 1.0);
  vec2 projCont = clipCont.xy / max(abs(clipCont.w), 1e-5) * 0.5 + 0.5;
  vec2 tcDeriv = evalGridDeriv(projCont / max(ts, vec2(1e-5)));
  vec3 sPos = worldPos;
  bool nearWrap = false;
  if (!useBoss && uStaticShadowParams.y > 0.5) {
    if (sPos.z < -314.0 || sPos.z > 46.0) {
      return vec3(0.72, 0.14, 0.18) * (0.55 + 0.45 * shadowFactor);
    }
    float rawZ = mod(sPos.z - uStaticShadowScrollZ + 310.0, 355.0) - 310.0;
    nearWrap = (rawZ < -307.5 || rawZ > 42.5);
    sPos.z = rawZ;
  }
  vec4 clipPos = (useBoss ? uBossShadowMatrix : uStaticShadowMatrix) * vec4(sPos, 1.0);
  vec3 proj = clipPos.xyz / clipPos.w * 0.5 + 0.5;
  if (proj.x <= 0.0 || proj.x >= 1.0 || proj.y <= 0.0 || proj.y >= 1.0 || proj.z <= 0.0 || proj.z >= 1.0) {
    return vec3(0.72, 0.14, 0.18) * (0.55 + 0.45 * shadowFactor);
  }
  vec2 tc = proj.xy / max(ts, vec2(1e-5));
  float checker = evalAnalyticalChecker(tc, tcDeriv);
  float border = evalPristineGrid(tc, tcDeriv, 0.16);
  vec3 litCol = mix(vec3(0.18, 0.78, 0.46), vec3(0.32, 0.92, 0.62), checker);
  vec3 shCol = mix(vec3(0.14, 0.22, 0.62), vec3(0.24, 0.34, 0.82), checker);
  vec3 col = mix(shCol, litCol, smoothstep(0.35, 0.92, shadowFactor));
  col = mix(col, vec3(0.05, 0.08, 0.14), border * 0.48);
  if (nearWrap) col = mix(col, vec3(1.0, 0.88, 0.15), 0.72);
  return col;
}

vec3 evalWaterRoleDebugColor(vec3 baseCol, float shadowFactor) {
  if (uStaticShadowDebugOpt.w < 0.5) return baseCol;
  if (uStaticShadowDebugOpt.w > 1.5 && uStaticShadowDebugOpt.w < 2.5) {
    return vec3(0.08, 0.12, 0.18) * (0.65 + 0.35 * shadowFactor);
  }
  return vec3(0.02, 0.72, 0.84) * (0.45 + 0.55 * shadowFactor);
}
#endif
`;

/** Preset-to-shadow configuration map (VRAM + Stratified Vogel/Poisson PCF + dynamic low-poly boss RT). */
export function resolveStaticShadowSpec(settings, win = globalThis.window) {
  const mode = Number.parseInt(settings?.staticShadowMode ?? 2, 10);
  if (mode <= 0) {
    return {
      enabled: false,
      width: 512,
      height: 1024,
      depth24: false,
      pcf: 0,
      mode: 0,
      bossMapSize: 0,
      hwPcf: false,
    };
  }
  const preset = settings?.preset || 'HIGH';
  if (preset === 'LEGACY') {
    // Hardware 2x2 bilinear shadow PCF (WebGL2 sampler2DShadow / sample_c) in DEPTH16:
    // smooth bilinear edges in 1 single hardware texture fetch with 0 per-frame bake cost.
    return {
      enabled: true,
      width: 1024,
      height: 2048,
      depth24: false,
      pcf: 0,
      mode: 1,
      bossMapSize: 256,
      hwPcf: true,
    };
  }
  if (mode === 1 || preset === 'MOBILE' || preset === 'PERFORMANCE') {
    return {
      enabled: true,
      width: 512,
      height: 1024,
      depth24: false,
      pcf: 0,
      mode: 1,
      bossMapSize: 256,
      hwPcf: false,
    };
  }
  if (preset === 'BALANCED') {
    return {
      enabled: true,
      width: 512,
      height: 2048,
      depth24: false,
      pcf: 1,
      mode: 2,
      bossMapSize: 256,
      hwPcf: false,
    };
  }
  const mobile = isCoarsePointer(win);
  if (mobile && preset === 'HIGH') {
    // Mobile HIGH keeps full 1024x2048 sharpness in DEPTH16 + 4-tap IGN Vogel (4x less Mali-G610 bandwidth)
    return {
      enabled: true,
      width: 1024,
      height: 2048,
      depth24: false,
      pcf: 1,
      mode: 2,
      bossMapSize: 256,
      hwPcf: false,
    };
  }
  if (mobile) {
    return {
      enabled: true,
      width: 1024,
      height: 2048,
      depth24: false,
      pcf: 2,
      mode: 2,
      bossMapSize: 512,
      hwPcf: false,
    };
  }
  return {
    enabled: true,
    width: 1024,
    height: 2048,
    depth24: true,
    pcf: 2,
    mode: 2,
    bossMapSize: 512,
    hwPcf: false,
  };
}

/**
 * Derives the static shadow sun direction: exact horizontal azimuth of `SUN_DIR`
 * elevated to 26 deg so canyons/rivers keep dramatic sun-vs-shadow contrast (~2x height ratio)
 * and a tighter frustum with higher texel density.
 */
export function computeShadowSunDirection(sunDir = SUN_DIR, elevationRad = SHADOW_ELEVATION_RAD) {
  const horizLen = Math.hypot(sunDir.x, sunDir.z) || 1;
  const cosE = Math.cos(elevationRad);
  const sinE = Math.sin(elevationRad);
  return new THREE.Vector3((sunDir.x / horizLen) * cosE, sinE, (sunDir.z / horizLen) * cosE).normalize();
}

/**
 * Builds an orthonormal corridor-aligned light camera basis `(uRight, vUp, zBack)` where:
 * - `zBack = shadowSunDir` (Three.js OrthoCamera looks along `-zBack = lightRayDir`)
 * - `vUp` is the corridor Z axis `(0, 0, 1)` projected onto the plane orthogonal to `zBack`
 * - `uRight = normalize(vUp x zBack)` has `uRight.z === 0` (exact lateral+height axis)
 */
export function buildCorridorLightBasis(shadowSunDir = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowSunDir.value) {
  const zBack = shadowSunDir.clone().normalize();
  const cDotZ = zBack.z;
  const vUp = new THREE.Vector3(-cDotZ * zBack.x, -cDotZ * zBack.y, 1 - cDotZ * zBack.z);
  if (vUp.lengthSq() < 1e-4) vUp.set(0, 1, 0);
  else vUp.normalize();
  const uRight = new THREE.Vector3().crossVectors(vUp, zBack).normalize();
  return { uRight, vUp, zBack };
}

/** Wraps a Z coordinate into `[CORRIDOR_SHADOW_MIN_Z, CORRIDOR_SHADOW_MAX_Z)`. */
export function wrapCorridorZ(z) {
  const shifted = z - CORRIDOR_SHADOW_MIN_Z;
  const wrapped = ((shifted % CORRIDOR_SHADOW_SPAN) + CORRIDOR_SHADOW_SPAN) % CORRIDOR_SHADOW_SPAN;
  return wrapped + CORRIDOR_SHADOW_MIN_Z;
}

function projectAxisInterval(axis, minX, maxX, minY, maxY, minZ, maxZ) {
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const hx = (maxX - minX) * 0.5;
  const hy = (maxY - minY) * 0.5;
  const hz = (maxZ - minZ) * 0.5;
  const center = axis.x * cx + axis.y * cy + axis.z * cz;
  const radius = Math.abs(axis.x) * hx + Math.abs(axis.y) * hy + Math.abs(axis.z) * hz;
  return [center - radius, center + radius];
}

function projectWorldBoxCornersToLight(box3, basis, outUv, zStats) {
  const { min, max } = box3;
  const xs = [min.x, max.x];
  const ys = [min.y, max.y];
  const zs = [min.z, max.z];
  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 2; iz++) {
        const x = xs[ix];
        const y = ys[iy];
        const z = zs[iz];
        outUv.push({
          u: x * basis.uRight.x + y * basis.uRight.y + z * basis.uRight.z,
          v: x * basis.vUp.x + y * basis.vUp.y + z * basis.vUp.z,
        });
        const lz = x * basis.zBack.x + y * basis.zBack.y + z * basis.zBack.z;
        if (lz < zStats.min) zStats.min = lz;
        if (lz > zStats.max) zStats.max = lz;
      }
    }
  }
}

/**
 * Fits an orthographic camera tightly using a 2D Oriented Bounding Box (Convex Hull + Rotating
 * Calipers) in light space `(u, v)` + tight near/far with Depth Clamping (Pancaking).
 */
export function fitOrientedArenaOrthoCamera(camera, basis, worldBoxes, { mapWidth = 1024, mapHeight = 2048 }) {
  const uvPts = [];
  const zStats = { min: Infinity, max: -Infinity };
  for (let i = 0; i < worldBoxes.length; i++) {
    projectWorldBoxCornersToLight(worldBoxes[i], basis, uvPts, zStats);
  }
  const obb = computeMinAreaObb2D(uvPts, mapWidth / Math.max(1, mapHeight));
  const rotBasis = rotateLightBasis(basis, obb.angle);

  const padU = 3.0;
  const padV = 3.0;
  const spanU = obb.spanU + padU * 2;
  const spanV = obb.spanV + padV * 2;
  const texelU = spanU / Math.max(1, mapWidth);
  const texelV = spanV / Math.max(1, mapHeight);
  const snappedU = Math.floor(((obb.uMin + obb.uMax) * 0.5) / texelU) * texelU;
  const snappedV = Math.floor(((obb.vMin + obb.vMax) * 0.5) / texelV) * texelV;
  const camZ = zStats.max + 4.0;

  camera.position
    .set(0, 0, 0)
    .addScaledVector(rotBasis.uRight, snappedU)
    .addScaledVector(rotBasis.vUp, snappedV)
    .addScaledVector(rotBasis.zBack, camZ);

  _tmpMat4.makeBasis(rotBasis.uRight, rotBasis.vUp, rotBasis.zBack);
  camera.quaternion.setFromRotationMatrix(_tmpMat4);

  camera.left = -spanU * 0.5;
  camera.right = spanU * 0.5;
  camera.top = spanV * 0.5;
  camera.bottom = -spanV * 0.5;
  camera.near = 1.0;
  camera.far = Math.max(24.0, camZ - (zStats.min - 4.0));
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  return {
    texelU,
    texelV,
    spanU,
    spanV,
    obbAngleDeg: (obb.angle * 180) / Math.PI,
    obbEfficiency: obb.obbArea / Math.max(1e-4, obb.axisAlignedArea),
  };
}

/**
 * Fits an orthographic camera tightly to a receiver world AABB in the corridor light basis,
 * applying exact texel snapping on `(u, v)` with tight Depth-Clamped near/far bounds.
 */
export function fitCorridorOrthoCamera(
  camera,
  basis,
  { minX, maxX, minY, maxY, minZ, maxZ, casterPadSun = 6, receiverPadFar = 6, mapWidth = 512, mapHeight = 2048 }
) {
  const [uMin, uMax] = projectAxisInterval(basis.uRight, minX, maxX, minY, maxY, minZ, maxZ);
  const [vMin, vMax] = projectAxisInterval(basis.vUp, minX, maxX, minY, maxY, minZ, maxZ);
  const [zMin, zMax] = projectAxisInterval(basis.zBack, minX, maxX, minY, maxY, minZ, maxZ);

  const padU = 4.0;
  const padV = 4.0;
  const spanU = uMax - uMin + padU * 2;
  const spanV = vMax - vMin + padV * 2;
  const texelU = spanU / Math.max(1, mapWidth);
  const texelV = spanV / Math.max(1, mapHeight);
  const snappedU = Math.floor(((uMin + uMax) * 0.5) / texelU) * texelU;
  const snappedV = Math.floor(((vMin + vMax) * 0.5) / texelV) * texelV;
  const camZ = zMax + casterPadSun;

  camera.position
    .set(0, 0, 0)
    .addScaledVector(basis.uRight, snappedU)
    .addScaledVector(basis.vUp, snappedV)
    .addScaledVector(basis.zBack, camZ);

  _tmpMat4.makeBasis(basis.uRight, basis.vUp, basis.zBack);
  camera.quaternion.setFromRotationMatrix(_tmpMat4);
  camera.left = -spanU * 0.5;
  camera.right = spanU * 0.5;
  camera.top = spanV * 0.5;
  camera.bottom = -spanV * 0.5;
  camera.near = 1.0;
  camera.far = Math.max(20, camZ - (zMin - receiverPadFar));
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  return { spanU, spanV, texelU, texelV, far: camera.far };
}

/**
 * Merges all opaque sub-meshes of a Three.js template hierarchy into a single
 * position-only `BufferGeometry` for 1-draw-call depth-only shadow baking.
 */
export function buildMergedShadowGeometry(root, { skipMaterials = null } = {}) {
  if (!root) return null;
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const entries = [];
  let totalVerts = 0;
  let totalIndices = 0;

  root.traverse((obj) => {
    if (!isOpaqueCasterMaterial(obj, skipMaterials)) return;
    const pos = obj.geometry.attributes.position;
    const idx = obj.geometry.index;
    const relMat = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
    entries.push({ pos, idx, relMat });
    totalVerts += pos.count;
    totalIndices += idx ? idx.count : pos.count;
  });

  if (totalVerts === 0) return null;
  const positions = new Float32Array(totalVerts * 3);
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;
  for (let e = 0; e < entries.length; e++) {
    const { pos, idx, relMat } = entries[e];
    for (let i = 0; i < pos.count; i++) {
      _tmpVec.fromBufferAttribute(pos, i).applyMatrix4(relMat);
      const out = (vOffset + i) * 3;
      positions[out] = _tmpVec.x;
      positions[out + 1] = _tmpVec.y;
      positions[out + 2] = _tmpVec.z;
    }
    if (idx) {
      for (let i = 0; i < idx.count; i++) indices[iOffset++] = idx.getX(i) + vOffset;
    } else {
      for (let i = 0; i < pos.count; i++) indices[iOffset++] = i + vOffset;
    }
    vOffset += pos.count;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

function createDepthOnlyMaterial() {
  const mat = new THREE.ShaderMaterial({
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: 1.8,
    polygonOffsetUnits: 2.5,
    vertexShader: `
      void main() {
        vec4 wp = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          wp = instanceMatrix * wp;
        #endif
        wp = modelMatrix * wp;
        gl_Position = projectionMatrix * viewMatrix * wp;
        // Portable WebGL2 Depth Clamping (Pancaking): clamp upstream casters to near plane
        // instead of clipping them, enabling tight near/far frustum fit (~2x DEPTH16 precision).
        gl_Position.z = max(gl_Position.z, -gl_Position.w);
      }
    `,
    fragmentShader: `
      void main() {}
    `,
  });
  mat.customProgramCacheKey = () => 'static-shadow-depth-v2-clamp';
  return mat;
}

function createShadowRenderTarget(width, height, depth24, hwPcf = false) {
  const depthTexture = new THREE.DepthTexture(width, height);
  depthTexture.type = depth24 ? THREE.UnsignedIntType : THREE.UnsignedShortType;
  depthTexture.format = THREE.DepthFormat;
  depthTexture.minFilter = hwPcf ? THREE.LinearFilter : THREE.NearestFilter;
  depthTexture.magFilter = hwPcf ? THREE.LinearFilter : THREE.NearestFilter;
  depthTexture.compareFunction = hwPcf ? THREE.LessEqualCompare : null;
  depthTexture.generateMipmaps = false;

  const rt = new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RedFormat,
    depthBuffer: true,
    stencilBuffer: false,
    depthTexture,
  });
  rt.texture.generateMipmaps = false;
  return rt;
}

function createFallbackDepthTexture() {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function collectAnchorCandidates(sceneryList) {
  const outer = [];
  const side = [];
  const any = [];
  for (let i = 0; i < sceneryList.length; i++) {
    const s = sceneryList[i];
    if (!s || s.kind === 'waterfall' || s.approachCleared) continue;
    any.push(s);
    const laneX = Math.abs(s.baseX ?? s.currPos?.x ?? 0);
    if (laneX >= ARENA_CLEAR_HALF_X) outer.push(s);
    else if (laneX >= 28) side.push(s);
  }
  if (outer.length > 0) return outer;
  return side.length > 0 ? side : any;
}

function pickPhaseAnchorPair(sceneryList) {
  if (!Array.isArray(sceneryList)) return [null, null];
  const candidates = collectAnchorCandidates(sceneryList);
  if (candidates.length === 0) return [null, null];
  const primary = candidates[0];
  let secondary = primary;
  let bestSep = -1;
  const pZ = primary.currPos?.z ?? primary.mesh?.position?.z ?? 0;
  for (let i = 1; i < candidates.length; i++) {
    const cZ = candidates[i].currPos?.z ?? candidates[i].mesh?.position?.z ?? 0;
    const rawDiff = Math.abs(cZ - pZ);
    const sep = Math.min(rawDiff, CORRIDOR_SHADOW_SPAN - rawDiff);
    if (sep > bestSep) {
      bestSep = sep;
      secondary = candidates[i];
    }
  }
  return [primary, secondary];
}

function readSlotRenderZ(slot, alpha) {
  if (!slot) return 0;
  if (slot.prevPos && slot.currPos) return lerp(slot.prevPos.z, slot.currPos.z, alpha);
  return slot.currPos?.z ?? slot.mesh?.position?.z ?? 0;
}

function isAnchorInSafeInterior(slot) {
  if (!slot?.currPos || slot.approachCleared) return false;
  const z = slot.currPos.z;
  const wrappedJustNow = Boolean(
    slot.wrappedThisTick ||
    (slot.prevPos && Math.abs(slot.currPos.z - slot.prevPos.z) > CORRIDOR_SHADOW_SPAN * 0.5)
  );
  return z > CORRIDOR_SHADOW_MIN_Z + 12 && z < CORRIDOR_SHADOW_MAX_Z - 12 && !wrappedJustNow;
}

function countClearedSlots(sceneryList) {
  if (!Array.isArray(sceneryList)) return 0;
  let cleared = 0;
  for (let i = 0; i < sceneryList.length; i++) {
    if (sceneryList[i]?.approachCleared) cleared++;
  }
  return cleared;
}

function isSlotExcludedOuterRight(slot) {
  return slot.kind === 'junglebank' && (slot.currPos?.x ?? 0) > RIGHT_OUTER_SKIP_X;
}

function shouldBakeSlot(slot, periodic) {
  if (!slot?.mesh || slot.approachCleared || slot.kind === 'waterfall') return false;
  if (isSlotExcludedOuterRight(slot)) return false;
  if (periodic) return true;
  if (!slot.mesh.visible) return false;
  const z = slot.currPos?.z ?? slot.mesh.position?.z ?? 0;
  return z >= -185 && z <= 40;
}

function countGeoTriangles(geo) {
  if (!geo) return 0;
  return Math.round((geo.index ? geo.index.count : geo.attributes?.position?.count || 0) / 3);
}

function buildSectorShadowRecord(level, sceneryList, extraStaticMeshes, skipMaterials, depthMat) {
  const batches = [];
  const rawBatches = sceneryList?.shadowBatches || [];
  for (let i = 0; i < rawBatches.length; i++) {
    const src = rawBatches[i];
    const mergedGeo = buildMergedShadowGeometry(src.templateGroup, { skipMaterials });
    if (!mergedGeo) continue;
    mergedGeo.computeBoundingBox();
    // Double capacity to hold canonical instances + upstream ghost wrap copies
    const maxCount = Math.max(1, (src.slots?.length || src.capacity || 1) * 2);
    const inst = new THREE.InstancedMesh(mergedGeo, depthMat, maxCount);
    inst.count = 0;
    inst.visible = false;
    inst.frustumCulled = false;
    batches.push({
      inst,
      slots: src.slots || [],
      maxCount,
      triCount: countGeoTriangles(mergedGeo),
      localBox: mergedGeo.boundingBox.clone(),
    });
  }

  const extras = [];
  for (let i = 0; i < extraStaticMeshes.length; i++) {
    const entry = extraStaticMeshes[i];
    const mergedGeo = buildMergedShadowGeometry(entry.root, { skipMaterials });
    if (!mergedGeo) continue;
    mergedGeo.computeBoundingBox();
    const mesh = new THREE.Mesh(mergedGeo, depthMat);
    mesh.visible = false;
    mesh.frustumCulled = false;
    extras.push({
      mesh,
      root: entry.root,
      sourceVisibility: entry.sourceVisibility || entry.root,
      phase2Only: Boolean(entry.phase2Only),
      includeWhenScrolling: Boolean(entry.includeWhenScrolling),
      scrollMinZ: entry.scrollMinZ ?? -265,
      triCount: countGeoTriangles(mergedGeo),
      localBox: mergedGeo.boundingBox.clone(),
    });
  }

  const [anchorSlot, anchorSlotAlt] = pickPhaseAnchorPair(sceneryList);
  return {
    level,
    sceneryList,
    anchorSlot,
    anchorSlotAlt,
    batches,
    extras,
  };
}

/**
 * Synchronizes global static-shadow shader uniforms from settings & debug flag.
 */
export function syncStaticShadowUniforms(settings, shadowDebug = null) {
  const spec = resolveStaticShadowSpec(settings);
  const strength = Number.isFinite(settings?.staticShadowStrength) ? settings.staticShadowStrength : 0.72;
  SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.x = spec.enabled ? clamp(strength, 0, 1) : 0.0;
  SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.z = spec.pcf;
  if (shadowDebug !== null) {
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.w = shadowDebug ? 1.0 : 0.0;
  }
  return spec;
}

/**
 * Autonomous Periodic / Event-Driven Static Shadow System:
 * - Phase 1 Corridor: one-shot canonical 355m periodic depth bake (with upstream ghost copies) -> 0 DC/frame in flight
 * - S3 Waterfall Drop: smooth strength fade through the mist -> 1 re-bake on lower basin (`plateauY = 0`)
 * - Boss Approach: re-bakes only when center corridor obstacles clear (<= 2-3 times)
 * - Phase 2 Boss Arena: one-shot static arena bake (flanking scenery + S3 waterfall backdrop + S1 Iron Bastion hull)
 */
export function createStaticShadowSystem(renderer, settings) {
  const shadowSunDir = computeShadowSunDirection(SUN_DIR, SHADOW_ELEVATION_RAD);
  SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowSunDir.value.copy(shadowSunDir);
  const basis = buildCorridorLightBasis(shadowSunDir);

  const shadowScene = new THREE.Scene();
  const depthMat = createDepthOnlyMaterial();
  shadowScene.overrideMaterial = depthMat;
  const shadowCamera = new THREE.OrthographicCamera(-50, 50, 150, -150, 1, 300);

  const fallbackTex = createFallbackDepthTexture();
  let fallbackCompareRt = null;
  let hwPcfSuspended = false;

  function isHwPcfActive(spec = activeSpec) {
    return Boolean(spec?.hwPcf) && !hwPcfSuspended;
  }

  function ensureFallbackCompareTex() {
    if (!fallbackCompareRt) {
      fallbackCompareRt = createShadowRenderTarget(1, 1, false, true);
      if (typeof renderer?.setRenderTarget === 'function' && typeof renderer?.clear === 'function') {
        const prevRt = renderer.getRenderTarget?.() ?? null;
        renderer.setRenderTarget(fallbackCompareRt);
        renderer.clear(false, true, false);
        renderer.setRenderTarget(prevRt);
      }
    }
    return fallbackCompareRt.depthTexture;
  }

  function getActiveFallbackTex(hwPcf = isHwPcfActive()) {
    return hwPcf ? ensureFallbackCompareTex() : fallbackTex;
  }

  let renderTarget = null;
  let activeSpec = resolveStaticShadowSpec(settings);
  const initFallback = getActiveFallbackTex(isHwPcfActive(activeSpec));
  SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap.value = initFallback;
  SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMap.value = initFallback;

  const bossPass = createBossShadowPass({
    renderer,
    depthMat,
    basis,
    fallbackTex,
    getFallbackTex: (hwPcf) => getActiveFallbackTex(hwPcf === undefined ? isHwPcfActive() : Boolean(hwPcf)),
    uniforms: SHARED_STATIC_SHADOW_UNIFORMS,
    createRenderTarget: createShadowRenderTarget,
  });
  bossPass.syncSize(activeSpec.bossMapSize, isHwPcfActive(activeSpec));
  const sectorRecords = new Map();

  let bakedKey = null;
  let bakedLevel = 0;
  let bakedAnchorZ = 0;
  let bakedAnchorAltZ = 0;
  let bakedPeriodic = false;
  let bakedWaterfallFade = 1.0;

  const tuning = {
    normalOffset: null,
    depthBias: null,
    pcfRadiusMul: 1.0,
    sunElevationDeg: 26,
  };

  const stats = {
    enabled: activeSpec.enabled,
    width: activeSpec.width,
    height: activeSpec.height,
    depth24: activeSpec.depth24,
    pcf: activeSpec.pcf,
    bakesTotal: 0,
    lastBakeMs: 0,
    lastBakeDrawCalls: 0,
    lastBakeInstances: 0,
    lastBakeTriangles: 0,
    lastBakeMode: 'none',
    texelU: 0,
    texelV: 0,
    scrollDeltaZ: 0,
    waterfallFade: 1,
    activeLevel: 0,
    activePhase: 0,
    frameDrawCalls: 0,
    frameTriangles: 0,
    frameObjects: 0,
    vramKB: 0,
    bossShadowActive: false,
    bossShadowDrawCalls: 0,
    bossShadowTriangles: 0,
    bossShadowObjects: 0,
    bossShadowMapSize: activeSpec.bossMapSize,
    bossShadowMs: 0,
  };

  function ensureRenderTarget(spec) {
    const hwPcf = isHwPcfActive(spec);
    if (!spec.enabled) {
      SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap.value = getActiveFallbackTex(hwPcf);
      return;
    }
    const needsRebuild =
      !renderTarget ||
      renderTarget.width !== spec.width ||
      renderTarget.height !== spec.height ||
      Boolean(renderTarget.depthTexture?.type === THREE.UnsignedIntType) !== Boolean(spec.depth24) ||
      Boolean(renderTarget.depthTexture?.compareFunction) !== hwPcf;
    if (!needsRebuild) {
      SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap.value = renderTarget.depthTexture;
      SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowTexelSize.value.set(1 / spec.width, 1 / spec.height);
      return;
    }
    if (renderTarget) {
      renderTarget.depthTexture?.dispose?.();
      renderTarget.dispose();
    }
    renderTarget = createShadowRenderTarget(spec.width, spec.height, spec.depth24, hwPcf);
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap.value = renderTarget.depthTexture;
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowTexelSize.value.set(1 / spec.width, 1 / spec.height);
    bakedKey = null;
  }

  ensureRenderTarget(activeSpec);
  syncStaticShadowUniforms(settings, false);

  function clearShadowSceneChildren() {
    while (shadowScene.children.length > 0)
      shadowScene.remove(shadowScene.children[shadowScene.children.length - 1]);
  }

  function registerSectorCasters({ level, sceneryList, extraStaticMeshes = [], skipMaterials = null }) {
    const rec = buildSectorShadowRecord(level, sceneryList, extraStaticMeshes, skipMaterials, depthMat);
    sectorRecords.set(level, rec);
    if (bakedLevel === level) bakedKey = null;
    return { batches: rec.batches.length, extras: rec.extras.length };
  }

  function populateBatchInstances(batch, periodic, alpha) {
    const { inst, slots, maxCount } = batch;
    let count = 0;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!shouldBakeSlot(slot, periodic)) continue;
      if (periodic && slot.prevPos && slot.currPos) {
        slot.mesh.position.lerpVectors(slot.prevPos, slot.currPos, alpha);
      } else if (periodic && slot.currPos) {
        slot.mesh.position.copy(slot.currPos);
      }
      slot.mesh.updateMatrix();
      _tmpMat4.copy(slot.mesh.matrix);
      if (count < maxCount) inst.setMatrixAt(count++, _tmpMat4);

      if (periodic && slot.mesh.position.z > CORRIDOR_SHADOW_MAX_Z - GHOST_OVERHANG_Z && count < maxCount) {
        _ghostMat4.copy(_tmpMat4);
        _ghostMat4.elements[14] -= CORRIDOR_SHADOW_SPAN;
        inst.setMatrixAt(count++, _ghostMat4);
      }
    }
    if (count === 0) {
      inst.setMatrixAt(0, _zeroMat4);
    }
    inst.count = count;
    inst.visible = count > 0;
    if (count > 0) {
      inst.instanceMatrix.clearUpdateRanges?.();
      inst.instanceMatrix.addUpdateRange?.(0, count * 16);
      inst.instanceMatrix.needsUpdate = true;
    }
    return count;
  }

  function shouldIncludeExtra(ex, { arenaSettled, isScrolling }) {
    if (!ex.sourceVisibility?.visible) return false;
    if (!ex.phase2Only || arenaSettled) return true;
    return ex.includeWhenScrolling && isScrolling && (ex.root.position?.z ?? -9999) >= ex.scrollMinZ;
  }

  function collectArenaTightWorldBoxes(rec, plateauY) {
    // Playable boss arena receiver envelope + visible in-range static casters (tight 2D OBB bounds)
    const boxes = [
      new THREE.Box3(new THREE.Vector3(-44, plateauY - 1, -145), new THREE.Vector3(44, plateauY + 14, 24)),
    ];
    for (let i = 0; i < rec.batches.length; i++) {
      const b = rec.batches[i];
      if (!b.inst.visible || b.inst.count <= 0) continue;
      for (let k = 0; k < b.inst.count; k++) {
        b.inst.getMatrixAt(k, _tmpMat4);
        const wb = b.localBox.clone().applyMatrix4(_tmpMat4);
        if (wb.max.z < -165 || wb.min.z > 34) continue;
        boxes.push(wb);
      }
    }
    for (let i = 0; i < rec.extras.length; i++) {
      const ex = rec.extras[i];
      if (!ex.mesh.visible) continue;
      const wb = ex.localBox.clone().applyMatrix4(ex.mesh.matrixWorld);
      if (wb.max.z < -165 || wb.min.z > 34) continue;
      boxes.push(wb);
    }
    return boxes;
  }

  function collectPeriodicTightBounds(rec, plateauY) {
    // Light Frustum Optimization for periodic 355m corridor: tighten X & Y from active sector casters
    // unioned with playable corridor receivers, keeping Z locked to 355m periodic span for seamless wrap.
    let minX = -36;
    let maxX = 36;
    let minY = plateauY - 1;
    let maxY = plateauY + 12;
    for (let i = 0; i < rec.batches.length; i++) {
      const b = rec.batches[i];
      if (!b.inst.visible || b.inst.count <= 0) continue;
      for (let k = 0; k < b.inst.count; k++) {
        b.inst.getMatrixAt(k, _tmpMat4);
        const wb = b.localBox.clone().applyMatrix4(_tmpMat4);
        minX = Math.min(minX, wb.min.x);
        maxX = Math.max(maxX, wb.max.x);
        minY = Math.min(minY, wb.min.y);
        maxY = Math.max(maxY, wb.max.y);
      }
    }
    return {
      minX: Math.max(-56, minX),
      maxX: Math.min(46, maxX),
      minY: Math.max(plateauY - 2, minY),
      maxY: Math.min(plateauY + 38, maxY),
      minZ: CORRIDOR_SHADOW_MIN_Z,
      maxZ: CORRIDOR_SHADOW_MAX_Z,
      casterPadSun: 4,
      receiverPadFar: 4,
      mapWidth: renderTarget.width,
      mapHeight: renderTarget.height,
    };
  }

  function executeBake(rec, { periodic, plateauY, arenaSettled, isScrolling, alpha }) {
    if (!renderTarget) return;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    clearShadowSceneChildren();

    let drawCalls = 0;
    let instanceCount = 0;
    let triangleCount = 0;
    for (let i = 0; i < rec.batches.length; i++) {
      const n = populateBatchInstances(rec.batches[i], periodic, alpha);
      if (n > 0) {
        shadowScene.add(rec.batches[i].inst);
        drawCalls++;
        instanceCount += n;
        triangleCount += n * (rec.batches[i].triCount || 0);
      }
    }

    for (let i = 0; i < rec.extras.length; i++) {
      const ex = rec.extras[i];
      const vis = shouldIncludeExtra(ex, { arenaSettled, isScrolling });
      ex.mesh.visible = vis;
      if (!vis) continue;
      ex.root.updateMatrixWorld(true);
      ex.mesh.matrixAutoUpdate = false;
      ex.mesh.matrix.copy(ex.root.matrixWorld);
      ex.mesh.matrixWorld.copy(ex.root.matrixWorld);
      shadowScene.add(ex.mesh);
      drawCalls++;
      instanceCount++;
      triangleCount += ex.triCount || 0;
    }

    const fit = periodic
      ? fitCorridorOrthoCamera(shadowCamera, basis, collectPeriodicTightBounds(rec, plateauY))
      : fitOrientedArenaOrthoCamera(shadowCamera, basis, collectArenaTightWorldBoxes(rec, plateauY), {
          mapWidth: renderTarget.width,
          mapHeight: renderTarget.height,
        });
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMatrix.value.multiplyMatrices(
      shadowCamera.projectionMatrix,
      shadowCamera.matrixWorldInverse
    );
    const maxTexel = Math.max(fit.texelU, fit.texelV);
    const normOff = tuning.normalOffset ?? clamp(maxTexel * 2.1, 0.28, 0.56);
    const depBias = tuning.depthBias ?? 0.00155;
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowBias.value.set(normOff, depBias);

    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget?.(renderTarget);
    renderer.clear?.(false, true, false);
    renderer.render?.(shadowScene, shadowCamera);
    renderer.setRenderTarget?.(prevTarget);
    renderer.autoClear = prevAutoClear;

    bakedAnchorZ = readSlotRenderZ(rec.anchorSlot, alpha);
    bakedAnchorAltZ = readSlotRenderZ(rec.anchorSlotAlt, alpha);
    bakedPeriodic = periodic;
    bakedLevel = rec.level;

    stats.bakesTotal++;
    stats.lastBakeMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    stats.lastBakeDrawCalls = drawCalls;
    stats.lastBakeInstances = instanceCount;
    stats.lastBakeTriangles = triangleCount;
    stats.lastBakeMode = periodic ? 'periodic-355m' : 'arena-oneshot';
    stats.texelU = fit.texelU;
    stats.texelV = fit.texelV;
  }

  function computeWaterfallFade(level, phase, state, rec) {
    if (level !== 3 || phase !== 1) return 1.0;
    const wf = rec.sceneryList?.waterfallRig;
    const wfZ = wf?.currPos?.z ?? -9999;
    if (wfZ <= -285) return 1.0;
    if (wfZ < -235) return 1.0 - clamp((wfZ + 285) / 50, 0, 1);
    if ((state?.plateauY ?? 0) > 0.05 || wfZ < 32) return 0.0;
    return clamp((wfZ - 32) / 28, 0, 1);
  }

  function syncSettings(cfg = settings) {
    activeSpec = syncStaticShadowUniforms(cfg);
    const hwPcf = isHwPcfActive(activeSpec);
    ensureRenderTarget(activeSpec);
    bossPass.syncSize(activeSpec.bossMapSize, hwPcf);
    if (!stats.bossShadowActive) {
      SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMap.value = getActiveFallbackTex(hwPcf);
    }
    stats.enabled = activeSpec.enabled;
    stats.width = activeSpec.width;
    stats.height = activeSpec.height;
    stats.depth24 = activeSpec.depth24;
    stats.pcf = activeSpec.pcf;
    stats.hwPcf = hwPcf;
    stats.bossShadowMapSize = activeSpec.bossMapSize;
  }

  function setHwPcfSuspended(suspended) {
    const next = Boolean(suspended);
    if (next === hwPcfSuspended) return;
    hwPcfSuspended = next;
    const hwPcf = isHwPcfActive(activeSpec);
    ensureRenderTarget(activeSpec);
    bossPass.syncSize(activeSpec.bossMapSize, hwPcf);
    if (!stats.bossShadowActive) {
      SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMap.value = getActiveFallbackTex(hwPcf);
    }
    stats.hwPcf = hwPcf;
  }

  function setDebug(enabled) {
    if (enabled) setHwPcfSuspended(true);
    syncStaticShadowUniforms(settings, Boolean(enabled));
  }

  function invalidate() {
    bakedKey = null;
  }

  function applySunElevation(deg) {
    const clampedDeg = clamp(Number(deg) || 26, 8, 70);
    if (Math.abs(clampedDeg - tuning.sunElevationDeg) < 0.01) return;
    tuning.sunElevationDeg = clampedDeg;
    const nextSun = computeShadowSunDirection(SUN_DIR, (clampedDeg * Math.PI) / 180);
    shadowSunDir.copy(nextSun);
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowSunDir.value.copy(nextSun);
    const nextBasis = buildCorridorLightBasis(nextSun);
    basis.uRight.copy(nextBasis.uRight);
    basis.vUp.copy(nextBasis.vUp);
    basis.zBack.copy(nextBasis.zBack);
    bakedKey = null;
  }

  function setTuning(patch = {}) {
    if (patch.normalOffset !== undefined) {
      tuning.normalOffset = patch.normalOffset === null ? null : clamp(Number(patch.normalOffset), 0, 1.5);
    }
    if (patch.depthBias !== undefined) {
      tuning.depthBias = patch.depthBias === null ? null : clamp(Number(patch.depthBias), 0, 0.01);
    }
    if (patch.pcfRadiusMul !== undefined) {
      tuning.pcfRadiusMul = clamp(Number(patch.pcfRadiusMul), 0.15, 4.0);
      SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.y = tuning.pcfRadiusMul;
    }
    if (patch.sunElevationDeg !== undefined) {
      applySunElevation(patch.sunElevationDeg);
    }
    if (tuning.normalOffset !== null)
      SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowBias.value.x = tuning.normalOffset;
    if (tuning.depthBias !== null) SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowBias.value.y = tuning.depthBias;
  }

  function resetTuning() {
    tuning.normalOffset = null;
    tuning.depthBias = null;
    tuning.pcfRadiusMul = 1.0;
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.y = 1.0;
    applySunElevation(26);
    bakedKey = null;
  }

  function computeVramKB() {
    let bytes = 0;
    if (renderTarget && activeSpec.enabled) {
      // R8 color stub (1B) + DEPTH16 (2B) or DEPTH24/D24S8 (4B)
      bytes += renderTarget.width * renderTarget.height * (1 + (activeSpec.depth24 ? 4 : 2));
    }
    const bossRt = bossPass.getDebugState().renderTarget;
    if (bossRt) {
      // R8 color stub (1B) + DEPTH16 (2B)
      bytes += bossRt.width * bossRt.height * 3;
    }
    return Math.round(bytes / 1024);
  }

  function recordBossStats(bRes, bakedNow = false) {
    stats.bossShadowActive = bRes.active;
    stats.bossShadowDrawCalls = bRes.drawCalls;
    stats.bossShadowTriangles = bRes.triangles;
    stats.bossShadowObjects = bRes.objects || 0;
    stats.bossShadowMapSize = bRes.mapSize;
    stats.bossShadowMs = bRes.ms;
    stats.frameDrawCalls = (bakedNow ? stats.lastBakeDrawCalls : 0) + bRes.drawCalls;
    stats.frameTriangles = (bakedNow ? stats.lastBakeTriangles : 0) + bRes.triangles;
    stats.frameObjects = (bakedNow ? stats.lastBakeInstances : 0) + (bRes.objects || 0);
    stats.vramKB = computeVramKB();
  }

  function resetState() {
    bakedKey = null;
    bakedPeriodic = false;
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowScrollZ.value = 0.0;
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.y = 0.0;
    stats.scrollDeltaZ = 0;
    recordBossStats(bossPass.deactivate());
  }

  function resolveClearedBucket(sceneryList, periodic, fsmState, bossApproachActive) {
    if (!periodic) return 0;
    if (!bossApproachActive && fsmState !== 'BOSS_APPROACH' && fsmState !== 'BOSS_REVEAL') return 0;
    const cleared = countClearedSlots(sceneryList);
    if (cleared === 0) return 0;
    if (fsmState === 'BOSS_REVEAL') return cleared;
    return 1 + Math.floor((cleared - 1) / 4);
  }

  function computeScrollDeltaZ(rec, alpha) {
    if (!bakedPeriodic || !rec.anchorSlot) return 0.0;
    const usePrimary = isAnchorInSafeInterior(rec.anchorSlot) || !rec.anchorSlotAlt;
    return usePrimary
      ? readSlotRenderZ(rec.anchorSlot, alpha) - bakedAnchorZ
      : readSlotRenderZ(rec.anchorSlotAlt, alpha) - bakedAnchorAltZ;
  }

  function resolveActiveBossVisible(level, boss, canyonBoss, boaBoss) {
    if (level === 1) return Boolean(boss?.root?.visible);
    if (level === 2) return Boolean(canyonBoss?.root?.visible);
    return Boolean(boaBoss?.root?.visible);
  }

  function isBackdropShadowReady(rec, isScrolling) {
    const bd = rec.sceneryList?.bossBackdrop;
    return Boolean(bd?.visible && (!isScrolling || (bd.position?.z ?? -9999) >= -265));
  }

  function update({ state, boss = null, canyonBoss = null, boaBoss = null, alpha = 1.0 }) {
    stats.enabled = activeSpec.enabled;
    if (!activeSpec.enabled) {
      SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.x = 0.0;
      recordBossStats(bossPass.update({ enabled: false, mapSize: 0, level: 0 }));
      return false;
    }

    const level = state?.level || 1;
    const phase = state?.fsm?.activePhase ?? 1;
    const fsmState = state?.fsm?.current || '';
    const rec = sectorRecords.get(level);
    stats.activeLevel = level;
    stats.activePhase = phase;
    if (!rec) return false;

    const wfFade = computeWaterfallFade(level, phase, state, rec);
    bakedWaterfallFade = wfFade;
    stats.waterfallFade = wfFade;

    const baseStrength = clamp(
      Number.isFinite(settings?.staticShadowStrength) ? settings.staticShadowStrength : 0.72,
      0,
      1
    );
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.x = baseStrength * wfFade;

    const isScrolling = phase === 1 || Boolean(state?.bossApproachActive);
    const periodic = isScrolling;
    const arenaSettled = phase === 2 && !state?.bossApproachActive && fsmState !== 'BOSS_REVEAL';
    const plateauBucket = Math.round((state?.plateauY || 0) >= 7 ? 14 : 0);
    const clearedBucket = resolveClearedBucket(
      rec.sceneryList,
      periodic,
      fsmState,
      Boolean(state?.bossApproachActive)
    );
    const bossSettled = arenaSettled && resolveActiveBossVisible(level, boss, canyonBoss, boaBoss) ? 1 : 0;
    const backdropReady = isBackdropShadowReady(rec, isScrolling) ? 1 : 0;
    const key = `${level}:${periodic ? 1 : 0}:${arenaSettled ? 1 : 0}:${plateauBucket}:${clearedBucket}:${bossSettled}:${backdropReady}:${renderTarget?.width}x${renderTarget?.height}`;

    let bakedNow = false;
    if (key !== bakedKey && wfFade > 0.01) {
      executeBake(rec, { periodic, plateauY: plateauBucket, arenaSettled, isScrolling, alpha });
      bakedKey = key;
      bakedNow = true;
    }

    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.y = bakedPeriodic ? 1.0 : 0.0;
    const deltaZ = computeScrollDeltaZ(rec, alpha);
    SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowScrollZ.value = deltaZ;
    stats.scrollDeltaZ = deltaZ;

    recordBossStats(
      bossPass.update({
        enabled: activeSpec.enabled && wfFade > 0.01,
        mapSize: activeSpec.bossMapSize,
        hwPcf: isHwPcfActive(activeSpec),
        level,
        isScrolling,
        boss,
        canyonBoss,
        boaBoss,
        plateauY: plateauBucket,
      }),
      bakedNow
    );

    return bakedNow;
  }

  function dispose() {
    bossPass.dispose();
    clearShadowSceneChildren();
    for (const rec of sectorRecords.values()) {
      for (const b of rec.batches) b.inst.geometry.dispose();
      for (const e of rec.extras) e.mesh.geometry.dispose();
    }
    sectorRecords.clear();
    depthMat.dispose();
    if (renderTarget) {
      renderTarget.depthTexture?.dispose?.();
      renderTarget.dispose();
      renderTarget = null;
    }
    if (fallbackCompareRt) {
      fallbackCompareRt.depthTexture?.dispose?.();
      fallbackCompareRt.dispose();
      fallbackCompareRt = null;
    }
    fallbackTex.dispose();
  }

  return {
    registerSectorCasters,
    syncSettings,
    setDebug,
    setHwPcfSuspended,
    invalidate,
    resetState,
    setTuning,
    resetTuning,
    getTuning: () => ({
      normalOffset: SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowBias.value.x,
      depthBias: SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowBias.value.y,
      pcfRadiusMul: tuning.pcfRadiusMul,
      sunElevationDeg: tuning.sunElevationDeg,
    }),
    update,
    dispose,
    getStats: () => ({ ...stats, waterfallFade: bakedWaterfallFade }),
    getDebugState: () => ({
      shadowScene,
      shadowCamera,
      renderTarget,
      basis,
      activeRecord: sectorRecords.get(stats.activeLevel || bakedLevel) || null,
      bakedPeriodic,
      bakedAnchorZ,
      bakedAnchorAltZ,
      uniforms: SHARED_STATIC_SHADOW_UNIFORMS,
      boss: bossPass.getDebugState(),
    }),
  };
}
