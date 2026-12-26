// @ts-check
import * as THREE from 'three';
import { applyMetricBoxUvs, makeIndexedGeo, mergeStaticGeometry, mkShaderMat, RENDER_ORDER } from './loft.js';
import { buildFracturedMonolith, computeCreasedNormals } from './fracturedRock.js';
import { SHARED_WATERFALL_UNIFORMS, WATERFALL_ALPHA_FLOOR } from '../graphics/waterfallState.js';
import { bindGiUniforms, PRECOMPUTED_GI_SAMPLE_PARS, PRECOMPUTED_GI_DEBUG_PARS } from '../graphics/giSystem.js';
import { SHARED_HORIZON_UNIFORMS, SHARED_RIVER_MIST_UNIFORMS } from '../graphics/surfaceFxShader.js';

/**
 * @typedef {import('./loft.js').Vec3Tuple} Vec3Tuple
 * @typedef {import('./loft.js').StaticPartEntry} StaticPartEntry
 * @typedef {import('./fracturedRock.js').MonolithRingSpec} MonolithRingSpec
 * @typedef {{ x: number, y: number, z: number, size: number, phase: number, rise: number, speed: number }} MistSpec
 */

const WF_ALPHA_FLOOR_GLSL = WATERFALL_ALPHA_FLOOR.toFixed(6);
const WF_ALPHA_INV_SPAN_GLSL = (1 / (1 - WATERFALL_ALPHA_FLOOR)).toFixed(6);
/**
 * @param {number} near
 * @param {number} far
 * @returns {string}
 */
const hFadeGlsl = (near, far) =>
  `uHorizonDissolveDisable > 0.5 ? 1.0 : 1.0 - smoothstep(${near.toFixed(1)}, ${far.toFixed(1)}, vDist)`;

const WF_V = /* glsl */ `
varying vec2 vUv;
varying vec3 vWPos;
varying vec3 vWNorm;
varying float vDist;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWPos = wp.xyz;
  vWNorm = normalize(mat3(modelMatrix) * normal);
  vec4 mv = viewMatrix * wp;
  vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const WF_F = /* glsl */ `
uniform float uTime, uWaterfallFxReady, uHorizonDissolveDisable;
uniform sampler2D uWaterfallFxMap;
uniform vec4 uRiverMistParams, uRiverMistFade, uRiverMistAltProfile;
uniform vec3 uRiverMistColor, uFogColor;
uniform vec2 uFogRange;
varying vec2 vUv;
varying vec3 vWPos;
varying vec3 vWNorm;
varying float vDist;
${PRECOMPUTED_GI_SAMPLE_PARS}
${PRECOMPUTED_GI_DEBUG_PARS}
void main() {
  float hFade = ${hFadeGlsl(240, 306)};
  if (hFade <= 0.002) discard;
  float fall = 1.0 - vUv.y;
  float av = fall * (0.62 + 0.58 * fall);
  float t1 = fract(uTime * 0.44);
  float t2 = fract(uTime * 0.27);
  float tf = fract(uTime * 0.62);
  float streaks, veil, foamTex;
  if (uWaterfallFxReady > 0.5) {
    vec4 s1 = texture2D(uWaterfallFxMap, vec2(vUv.x * 2.15, av * 1.25 - t1));
    streaks = s1.r;
    vec4 s2 = texture2D(uWaterfallFxMap, vec2(vUv.x * 1.55 + 0.37 + (streaks - 0.5) * 0.06, av * 0.88 - t2));
    veil = clamp((s2.a - ${WF_ALPHA_FLOOR_GLSL}) * ${WF_ALPHA_INV_SPAN_GLSL}, 0.0, 1.0);
    foamTex = texture2D(uWaterfallFxMap, vec2(vUv.x * 2.5 - 0.18, av * 1.75 - tf)).g;
  } else {
    float p1 = sin(vUv.x * 38.0 + sin(av * 14.0 - uTime * 3.8)) * 0.5 + 0.5;
    float p2 = sin(vUv.x * 74.0 - av * 18.0 + uTime * 5.2) * 0.5 + 0.5;
    streaks = p1 * 0.65 + p2 * 0.35;
    veil = p2;
    foamTex = clamp(p1 * 0.5 + p2 * 0.5, 0.0, 1.0);
  }
  float ej = (veil - 0.5) * 0.09 + (streaks - 0.5) * 0.04;
  float eF = smoothstep(0.0, 0.14, vUv.x + ej) * (1.0 - smoothstep(0.86, 1.0, vUv.x + ej));
  float topLip = smoothstep(0.76, 1.0, vUv.y);
  float botBoil = 1.0 - smoothstep(0.0, 0.30, vUv.y);
  float body = clamp(pow(streaks, 0.85) * 0.72 + veil * 0.50, 0.0, 1.0);
  float aer = clamp(
    smoothstep(0.20, 0.84, body) * (0.64 + 0.34 * fall) +
    topLip * (0.54 + 0.44 * foamTex) +
    botBoil * (0.68 + 0.36 * foamTex),
    0.0, 1.0
  );
  float vEdge = smoothstep(0.0, 0.05, vUv.y) * smoothstep(1.0, 0.91, vUv.y);
  float alpha = clamp((0.22 + body * 0.44 + aer * 0.36) * eF * vEdge, 0.0, 0.96) * hFade;
  if (alpha <= 0.01) discard;
  vec3 wn = normalize(vWNorm);
  vec3 sunDir = normalize(vec3(0.45, 0.72, 0.52));
  float sun = 0.62 + 0.38 * max(dot(wn, sunDir), 0.0);
  vec3 viewDir = normalize(cameraPosition - vWPos);
  float backLit = pow(clamp(dot(-sunDir, viewDir), 0.0, 1.0), 2.8);
  vec3 waterCol = mix(vec3(0.025, 0.16, 0.22), vec3(0.14, 0.48, 0.52), smoothstep(0.15, 0.9, vUv.y) * 0.65 + body * 0.35);
  vec3 foamCol = vec3(0.98, 1.0, 0.96) * (0.88 + 0.28 * sun);
  vec3 col = mix(waterCol * sun, foamCol, aer) + vec3(0.26, 0.28, 0.20) * backLit * (0.35 + 0.65 * aer);
  if (uGiDebug > 0.5 && uGiParams.w > 0.5) {
    col = evalGiDebugColor(vWPos, evalPrecomputedGi(vWPos, wn), 0.85, col, col);
  } else {
    col = mix(col, uFogColor, smoothstep(uFogRange.x, uFogRange.y, vDist) * 0.55);
    if (uRiverMistParams.x > 0.001) {
      float rmWY = mix(uRiverMistAltProfile.y, uRiverMistAltProfile.x, smoothstep(uRiverMistAltProfile.z - uRiverMistAltProfile.w, uRiverMistAltProfile.z, vWPos.z));
      float rmH = exp(-max(0.0, vWPos.y - rmWY) / max(uRiverMistParams.z, 0.25));
      float rmD = smoothstep(uRiverMistParams.w, uRiverMistFade.x, vDist);
      col = mix(col, uRiverMistColor, clamp(uRiverMistParams.x * rmH * rmD * 0.55, 0.0, 0.55));
    }
  }
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Screen-space GPU mist billboard: reads instanceMatrix translation only (scale/rotation via aMist);
// view-space bias (+0.42*sz) avoids rock clipping, so do not reuse for world-locked volumetric depth.
const MIST_V = /* glsl */ `
attribute vec4 aMist;
uniform float uTime;
varying vec2 vUv;
varying float vDist;
varying float vAge;
varying float vFade;
varying float vFragY;
void main() {
  float age = fract(uTime * aMist.w + aMist.y);
  vec3 baseW = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  baseW.y += age * aMist.z;
  baseW.x += sin(age * 6.283185 + aMist.y * 19.0) * 1.4;
  baseW.z += age * 2.6;
  float sz = aMist.x * (0.65 + age * 1.05);
  vec4 mv = viewMatrix * vec4(baseW, 1.0);
  mv.xy += position.xy * sz;
  mv.z += sz * 0.42;
  vDist = length(mv.xyz);
  vAge = age;
  vFragY = baseW.y + position.y * sz;
  float ang = aMist.y * 6.283185 + age * 0.50 * (aMist.y > 0.5 ? 1.0 : -1.0);
  vec2 duv = uv - 0.5;
  float ca = cos(ang), sa = sin(ang);
  vUv = vec2(duv.x * ca - duv.y * sa, duv.x * sa + duv.y * ca) + 0.5;
  vFade = smoothstep(0.0, 0.20, age) * (1.0 - smoothstep(0.58, 1.0, age));
  gl_Position = projectionMatrix * mv;
}`;

const MIST_F = /* glsl */ `
uniform float uWaterfallFxReady, uHorizonDissolveDisable;
uniform sampler2D uWaterfallFxMap;
varying vec2 vUv;
varying float vDist;
varying float vAge;
varying float vFade;
varying float vFragY;
${PRECOMPUTED_GI_SAMPLE_PARS}
${PRECOMPUTED_GI_DEBUG_PARS}
void main() {
  if (uGiDebug > 0.5 && uGiParams.w > 0.5) discard;
  float hFade = ${hFadeGlsl(240, 306)};
  if (hFade <= 0.004) discard;
  float rad = smoothstep(0.48, 0.14, length(vUv - 0.5));
  if (rad <= 0.004) discard;
  float puff = uWaterfallFxReady > 0.5
    ? texture2D(uWaterfallFxMap, clamp(vUv, 0.0, 1.0)).b
    : exp(-dot(vUv - 0.5, vUv - 0.5) * 12.0);
  float waterSoft = smoothstep(0.15, 2.8, vFragY);
  float a = puff * rad * vFade * waterSoft * 0.36 * hFade;
  if (a <= 0.006) discard;
  vec3 col = mix(vec3(0.48, 0.64, 0.66), vec3(0.94, 0.92, 0.84), smoothstep(0.15, 0.85, vAge));
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const GORGE_V = /* glsl */ `
varying vec2 vUv;
varying vec3 vWPos;
varying float vDist;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWPos = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const GORGE_F = /* glsl */ `
uniform float uGorgeReady, uHorizonDissolveDisable;
uniform sampler2D uGorgeMap;
uniform vec4 uRiverMistParams, uRiverMistFade, uRiverMistAltProfile;
uniform vec3 uRiverMistColor, uFogColor;
uniform vec2 uFogRange;
varying vec2 vUv;
varying vec3 vWPos;
varying float vDist;
${PRECOMPUTED_GI_SAMPLE_PARS}
${PRECOMPUTED_GI_DEBUG_PARS}
void main() {
  if (uGorgeReady < 0.5) discard;
  vec4 tex = texture2D(uGorgeMap, vUv);
  float edgeX = smoothstep(0.0, 0.06, vUv.x) * (1.0 - smoothstep(0.94, 1.0, vUv.x));
  float hFade = ${hFadeGlsl(390, 470)};
  float alpha = tex.a * edgeX * hFade;
  if (alpha < 0.03) discard;
  vec3 col = tex.rgb;
  if (uGiDebug > 0.5 && uGiParams.w > 0.5) {
    col = evalGiDebugColor(vWPos, evalPrecomputedGi(vWPos, vec3(0.0, 0.35, 0.94)), 0.85, col, col);
  } else {
    col = mix(col, uFogColor, smoothstep(uFogRange.x, uFogRange.y, vDist) * 0.30);
    if (uRiverMistParams.x > 0.001) {
      float rmWY = mix(uRiverMistAltProfile.y, uRiverMistAltProfile.x, smoothstep(uRiverMistAltProfile.z - uRiverMistAltProfile.w, uRiverMistAltProfile.z, vWPos.z));
      float rmH = exp(-max(0.0, vWPos.y - rmWY) / max(uRiverMistParams.z * 2.2, 1.0));
      float rmD = smoothstep(uRiverMistParams.w, uRiverMistFade.x, vDist);
      col = mix(col, uRiverMistColor, clamp(uRiverMistParams.x * rmH * rmD * 0.42, 0.0, 0.42));
    }
  }
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/**
 * Creates the custom animated waterfall chute `ShaderMaterial` (`s3-waterfall-chute-v2`) with precomputed GI & river mist bindings.
 * @returns {THREE.ShaderMaterial}
 */
export const createWaterfallMaterial = () =>
  mkShaderMat(
    WF_V,
    WF_F,
    bindGiUniforms({
      uTime: { value: 0 },
      uWaterfallFxMap: SHARED_WATERFALL_UNIFORMS.uWaterfallFxMap,
      uWaterfallFxReady: SHARED_WATERFALL_UNIFORMS.uWaterfallFxReady,
      uHorizonDissolveDisable: SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable,
      uRiverMistParams: SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams,
      uRiverMistFade: SHARED_RIVER_MIST_UNIFORMS.uRiverMistFade,
      uRiverMistColor: SHARED_RIVER_MIST_UNIFORMS.uRiverMistColor,
      uRiverMistAltProfile: SHARED_RIVER_MIST_UNIFORMS.uRiverMistAltProfile,
      uFogColor: { value: new THREE.Color(0x9ec8bc) },
      uFogRange: { value: new THREE.Vector2(95.0, 315.0) },
    }),
    's3-waterfall-chute-v2',
    { transparent: true, depthWrite: false, side: THREE.DoubleSide }
  );

/**
 * Creates the GPU-billboard waterfall mist plume `ShaderMaterial` (`s3-waterfall-mist-v1`).
 * @returns {THREE.ShaderMaterial}
 */
export const createWaterfallMistMaterial = () =>
  mkShaderMat(
    MIST_V,
    MIST_F,
    bindGiUniforms({
      uTime: { value: 0 },
      uWaterfallFxMap: SHARED_WATERFALL_UNIFORMS.uWaterfallFxMap,
      uWaterfallFxReady: SHARED_WATERFALL_UNIFORMS.uWaterfallFxReady,
      uHorizonDissolveDisable: SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable,
    }),
    's3-waterfall-mist-v1',
    { transparent: true, depthWrite: false, side: THREE.DoubleSide }
  );

/**
 * Builds a parabolic waterfall chute sheet (`width` × `height`, `forwardDrop` in m).
 * @param {number} [width=36]
 * @param {number} [height=14.2]
 * @param {number} [forwardDrop=22]
 * @param {number} [segX=12]
 * @param {number} [segY=10]
 * @returns {THREE.BufferGeometry}
 */
export function buildChute(width = 36, height = 14.2, forwardDrop = 22, segX = 12, segY = 10) {
  const [pos, uvs, idx] = [
    /** @type {number[]} */ ([]),
    /** @type {number[]} */ ([]),
    /** @type {number[]} */ ([]),
  ];
  for (let iy = 0; iy <= segY; iy++) {
    const [v, t] = [iy / segY, 1 - iy / segY];
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      pos.push(
        (u - 0.5) * width,
        height * (1 - t * t) - 0.3,
        -forwardDrop * t + Math.sin(u * Math.PI * 5) * 0.45 * t
      );
      uvs.push(u, v);
    }
  }
  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * (segX + 1) + ix;
      idx.push(a, a + segX + 1, a + 1, a + 1, a + segX + 1, a + segX + 2);
    }
  }
  return makeIndexedGeo(pos, uvs, idx);
}

/**
 * Builds a single-draw-call `InstancedMesh` of GPU-animated waterfall mist puffs (`RENDER_ORDER.WATERFALL_MIST`).
 * @param {MistSpec[]} specs
 * @param {THREE.Material} mistMat
 * @returns {THREE.InstancedMesh}
 */
export function buildGpuMistInstanced(specs, mistMat) {
  const geo = new THREE.PlaneGeometry(1, 1);
  const aMist = new Float32Array(specs.length * 4);
  const inst = new THREE.InstancedMesh(geo, mistMat, specs.length);
  const mat4 = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const sc = new THREE.Vector3(1, 1, 1);
  for (let i = 0; i < specs.length; i++) {
    const sp = specs[i];
    inst.setMatrixAt(i, mat4.compose(pos.set(sp.x, sp.y, sp.z), quat, sc));
    aMist[i * 4] = sp.size;
    aMist[i * 4 + 1] = sp.phase;
    aMist[i * 4 + 2] = sp.rise;
    aMist[i * 4 + 3] = sp.speed;
  }
  geo.setAttribute('aMist', new THREE.InstancedBufferAttribute(aMist, 4));
  inst.instanceMatrix.needsUpdate = true;
  inst.frustumCulled = false;
  inst.renderOrder = RENDER_ORDER.WATERFALL_MIST; // renderOrder contract: gorge(-3) < chutes(-2) < mist(-1) < default(0..10) < additiveFX(11+)
  inst.userData = { reflectionExclude: true, shadowCaster: false };
  return inst;
}

/**
 * Returns the 14 mist emitter descriptors along the S3 corridor waterfall plunge line.
 * @returns {MistSpec[]}
 */
export function buildCorridorMistSpecs() {
  return Array.from({ length: 14 }, (_, i) => ({
    x: -17.5 + (i / 13) * 35.0,
    y: 2.2 + (i % 3) * 0.65,
    z: -24.2 - (i % 2) * 2.4,
    size: 7.4 + (i % 3) * 1.4,
    phase: (i * 0.37) % 1,
    rise: 6.8 + (i % 4) * 1.3,
    speed: 0.22 + (i % 3) * 0.04,
  }));
}

function mistJitter(index, salt) {
  const s = Math.sin(index * 12.9898 + salt * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Returns the 22 mist emitter descriptors (16 base plunge + 6 stepped ledge plumes) for the S3 Boss waterfall basin.
 * @returns {MistSpec[]}
 */
export function buildBossMistSpecs() {
  // Strictly in front of waterfall plunge line (+9.4..+11.2) and well inside flanking buttresses (x = +-26)
  const specs = Array.from({ length: 16 }, (_, i) => ({
    x: -19.2 + (i / 15) * 38.4 + (mistJitter(i, 1.3) - 0.5) * 2.2,
    y: 2.3 + mistJitter(i, 2.7) * 2.0,
    z: 14.1 + mistJitter(i, 4.1) * 3.8,
    size: 7.6 + mistJitter(i, 5.9) * 3.8,
    phase: (i / 16 + mistJitter(i, 7.3) * 0.18) % 1,
    rise: 10.2 + mistJitter(i, 9.1) * 6.4,
    speed: 0.165 + mistJitter(i, 11.7) * 0.08,
  }));
  // Stepped ledge bounce plumes strictly in front of shelves (z_front = +4.6)
  const ledgePlumes = [
    [-20.5, 15.2, 9.8],
    [-18.2, 16.0, 10.6],
    [-16.0, 14.8, 9.6],
    [16.5, 13.8, 9.6],
    [18.8, 14.6, 10.6],
    [21.0, 13.5, 9.8],
  ];
  for (let i = 0; i < ledgePlumes.length; i++) {
    const [x, y, z] = ledgePlumes[i];
    specs.push({
      x,
      y,
      z,
      size: 5.8 + mistJitter(i, 13.1) * 1.4,
      phase: (0.15 + i / 6 + mistJitter(i, 15.7) * 0.14) % 1,
      rise: 6.8 + mistJitter(i, 17.3) * 2.8,
      speed: 0.22 + mistJitter(i, 19.9) * 0.05,
    });
  }
  return specs;
}

const TEPUI_RINGS = Object.freeze([
  { t: 0.0, sx: 1.06, sz: 0.44, tier: 0 },
  { t: 0.34, sx: 1.0, sz: 0.4, tier: 1, twist: 0.05 },
  { t: 0.72, sx: 0.94, sz: 0.37, tier: 2, twist: -0.04 },
  { t: 1.0, sx: 0.88, sz: 0.34, tier: 3 },
]);

const SPUR_RINGS = Object.freeze([
  { t: 0.0, sx: 1.12, sz: 0.92, tier: 0 },
  { t: 0.45, sx: 0.9, sz: 0.78, tier: 1, twist: 0.08 },
  { t: 0.82, sx: 0.68, sz: 0.6, tier: 2, twist: -0.06 },
  { t: 1.0, sx: 0.42, sz: 0.38, tier: 3 },
]);

/**
 * @param {{
 *   rBot: number,
 *   h: number,
 *   radSegs?: number,
 *   rings?: readonly MonolithRingSpec[],
 *   seed: number,
 *   pos: Vec3Tuple,
 *   rot?: Vec3Tuple,
 *   planes?: number,
 *   cracks?: number,
 *   dipX?: number,
 *   dipZ?: number,
 *   tiltX?: number,
 *   tiltZ?: number
 * }} cfg
 * @returns {{ geo: THREE.BufferGeometry, entry: StaticPartEntry }}
 */
function makeMonolithEntry(cfg) {
  const geo = buildFracturedMonolith({
    rBot: cfg.rBot,
    h: cfg.h,
    radSegs: cfg.radSegs ?? 10,
    rings: /** @type {MonolithRingSpec[]} */ (cfg.rings || TEPUI_RINGS),
    seed: cfg.seed,
    planeCount: cfg.planes ?? 6,
    crackCount: cfg.cracks ?? 3,
    dipX: cfg.dipX ?? 0.04,
    dipZ: cfg.dipZ ?? -0.03,
    tiltX: cfg.tiltX ?? 0.03,
    tiltZ: cfg.tiltZ ?? -0.02,
    baseY: -1.6,
    tierShiftAmp: 0.14,
    jitAmpScale: 0.45,
  });
  return { geo, entry: [geo, cfg.pos, cfg.rot || [0, 0, 0]] };
}

const ESCARPMENT_XS = Object.freeze([
  -146, -124, -104, -86, -70, -56, -44, -35, -28, -23, -18, -13, -8, -3, 0, 3, 8, 13, 18, 23, 28, 35, 44, 56, 70,
  86, 104, 124, 146,
]);
const ESCARPMENT_TY = Object.freeze([0.0, 0.28, 0.58, 0.84, 1.0]);
const ESCARPMENT_DZ = Object.freeze([1.4, 0.3, 0.8, -0.1, -0.5]);

function evalEscarpmentHeight(x) {
  const ax = Math.abs(x);
  const asym = x < 0 ? 1.4 : -0.6;
  const jag = Math.sin(x * 0.17 + 0.5) * 1.5 + Math.cos(x * 0.39 - 0.8) * 0.95;
  if (ax <= 23) return 26.8 + jag * 0.75 + (ax / 23) * 1.6;
  if (ax <= 44) {
    const t = (ax - 23) / 21;
    const s = t * t * (3 - 2 * t);
    return 28.4 + s * (11.6 + asym) + jag * 1.1;
  }
  if (ax <= 92) return 39.2 + asym + Math.sin(x * 0.08) * 2.4 + jag * 0.9;
  const t = Math.min(1, (ax - 92) / 54);
  return 37.5 + asym * 0.5 - t * 5.0 + jag * 0.7;
}

function evalEscarpmentFrontZ(x) {
  const ax = Math.abs(x);
  const crag = Math.sin(x * 0.24 + 0.7) * 0.85 + Math.cos(x * 0.53) * 0.45;
  if (ax <= 23) return -8.4 + crag * 0.65;
  if (ax <= 42) {
    const t = (ax - 23) / 19;
    return -8.4 + t * t * (3 - 2 * t) * 7.8 + crag;
  }
  return -0.6 - Math.min(1, (ax - 42) / 100) * 5.0 + crag;
}

/** Builds a watertight closed 2-manifold Guiana tepui escarpment (sealed bottom & end caps, dM = 0). */
function buildContinuousEscarpmentGeo() {
  const cols = ESCARPMENT_XS.length;
  const rows = ESCARPMENT_TY.length;
  const [pos, uvs, idx] = [
    /** @type {number[]} */ ([]),
    /** @type {number[]} */ ([]),
    /** @type {number[]} */ ([]),
  ];
  const depth = 16.0;
  // Front stratified cliff face (rows 0..rows-1) + top plateau back edge (row rows) + rear bottom (row rows+1).
  // Note: initial strip UVs satisfy makeIndexedGeo and are replaced by applyMetricBoxUvs in buildBossTepuiRockGeos.
  const totalRows = rows + 2;
  for (let r = 0; r < totalRows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = ESCARPMENT_XS[c];
      const h = evalEscarpmentHeight(x);
      const zf = evalEscarpmentFrontZ(x);
      const u = c / (cols - 1);
      if (r < rows) {
        const ty = ESCARPMENT_TY[r];
        const y = -1.8 + ty * (h + 1.8);
        const strata = ESCARPMENT_DZ[r] + Math.sin(x * 0.31 + r * 2.1) * 0.45 * (1 - ty * 0.4);
        pos.push(x, y, zf + strata);
        uvs.push(u, ty);
      } else if (r === rows) {
        pos.push(x, h - 1.4, zf - depth);
        uvs.push(u, 1.0);
      } else {
        pos.push(x, -1.8, zf - depth);
        uvs.push(u, 0.0);
      }
    }
  }
  // Wrap totalRows modulo to seal bottom face (rear bottom -> front bottom) with outward -Y winding
  for (let r = 0; r < totalRows; r++) {
    const nr = (r + 1) % totalRows;
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = nr * cols + c;
      const e = d + 1;
      idx.push(a, b, e, a, e, d);
    }
  }
  // Seal left (c = 0, -X) and right (c = cols - 1, +X) end caps via monotone fan from rear-bottom vertex
  const pL = (totalRows - 1) * cols;
  const pR = pL + cols - 1;
  for (let r = 0; r < totalRows - 2; r++) {
    const aL = r * cols;
    idx.push(pL, aL, aL + cols);
    const aR = aL + cols - 1;
    idx.push(pR, aR + cols, aR);
  }
  return computeCreasedNormals(makeIndexedGeo(pos, uvs, idx), 34);
}

/**
 * Builds watertight 3D Guiana tepui escarpment (`mainGeo`, reflection proxy) + rooted foreground wet rock details (`detailGeo`).
 * @param {StaticPartEntry[]} [shoreRocks=[]]
 * @returns {{ mainGeo: THREE.BufferGeometry, detailGeo: THREE.BufferGeometry }}
 */
export function buildBossTepuiRockGeos(shoreRocks = []) {
  /** @type {Parameters<typeof makeMonolithEntry>[0][]} */
  const detailSpecs = [
    // Prominent dark wet rock spur rooted deep in cove wall, splitting the twin main plunges cleanly
    {
      rBot: 4.6,
      h: 22.0,
      radSegs: 9,
      rings: SPUR_RINGS,
      seed: 51.2,
      pos: [-0.6, 0, -1.8],
      planes: 5,
      cracks: 3,
      tiltZ: 0.08,
    },
    // Two stepped intermediate rock shelves rooted into the recessed wall (front face z ~ +3.4)
    { rBot: 6.8, h: 15.2, radSegs: 8, seed: 63.4, pos: [-19.5, 0, -1.8], planes: 5, cracks: 2, tiltX: 0.08 },
    { rBot: 6.8, h: 13.8, radSegs: 8, seed: 71.8, pos: [20.0, 0, -1.8], planes: 5, cracks: 2, tiltX: -0.08 },
    // Flanking foreground canyon buttresses rooted cleanly into the continuous flanking cliffs
    { rBot: 10.6, h: 34.5, radSegs: 9, seed: 83.6, pos: [-34.0, 0, 2.5], planes: 5, cracks: 3, tiltX: -0.1 },
    { rBot: 10.4, h: 32.0, radSegs: 9, seed: 91.1, pos: [35.0, 0, 2.5], planes: 5, cracks: 3, tiltX: 0.09 },
  ];
  const mainGeo = buildContinuousEscarpmentGeo();
  const detailBuilt = detailSpecs.map(makeMonolithEntry);
  const detailGeo = computeCreasedNormals(
    mergeStaticGeometry([...detailBuilt.map((b) => b.entry), ...shoreRocks]),
    34
  );
  applyMetricBoxUvs(mainGeo, 9.0, 0.04);
  applyMetricBoxUvs(detailGeo, 9.0, 0.04);
  for (const b of detailBuilt) b.geo.dispose();
  return { mainGeo, detailGeo };
}

/**
 * Builds 7 tiered parabolic waterfalls pouring flush from the continuous escarpment lip with zero clip.
 * @returns {THREE.BufferGeometry}
 */
export function buildBossWaterfallChutesGeo() {
  /** @type {StaticPartEntry[]} */
  const parts = [
    // Twin main plunges arching cleanly out of recessed cove (top z=-5.8 -> plunge z=+9.4)
    [buildChute(15.5, 26.8, -15.2, 10, 10), [-10.4, 0, -5.8]],
    [buildChute(15.2, 26.2, -14.8, 10, 10), [9.8, 0, -5.6]],
    // Central notched-saddle sheer veil flowing smoothly behind/around the wet rock spur
    [buildChute(9.2, 25.4, -10.0, 8, 8), [-0.6, 0.2, -6.4]],
    // Left stepped shelf upper spill + lower rebound strictly in front of shelf front face (z=+4.0 -> +10.8)
    [buildChute(9.2, 12.2, -7.2, 7, 6), [-19.5, 14.8, -5.0]],
    [buildChute(11.0, 15.2, -6.8, 8, 7), [-19.6, 0, 4.0]],
    // Right stepped shelf upper spill + lower rebound strictly in front of shelf front face (z=+4.0 -> +10.6)
    [buildChute(9.2, 12.8, -7.2, 7, 6), [20.0, 13.4, -5.0]],
    [buildChute(11.0, 13.8, -6.6, 8, 7), [20.2, 0, 4.0]],
  ];
  const merged = mergeStaticGeometry(parts);
  for (const [g] of parts) g.dispose();
  return merged;
}

/**
 * Builds a curved 2.5D Guiana Highlands tepui gorge backdrop arc (~28 tris, 1 draw call, `RENDER_ORDER.GORGE_BACKDROP`)
 * positioned ~54 m behind the 3D cliff.
 * @returns {THREE.Mesh}
 */
export function createGorgeBackdropMesh() {
  const segX = 14;
  const radius = 210;
  const centerZ = 156;
  const halfAngle = (38 * Math.PI) / 180;
  const [yBot, yTop] = [-20, 106];
  const [pos, uvs, idx] = [
    /** @type {number[]} */ ([]),
    /** @type {number[]} */ ([]),
    /** @type {number[]} */ ([]),
  ];
  for (let i = 0; i <= segX; i++) {
    const u = i / segX;
    const theta = (u - 0.5) * 2 * halfAngle;
    const x = radius * Math.sin(theta);
    const z = centerZ - radius * Math.cos(theta);
    pos.push(x, yBot, z, x, yTop, z);
    uvs.push(u, 0, u, 1);
  }
  for (let i = 0; i < segX; i++) {
    const a = i * 2;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const geo = makeIndexedGeo(pos, uvs, idx);
  const mat = mkShaderMat(
    GORGE_V,
    GORGE_F,
    bindGiUniforms({
      uGorgeMap: SHARED_WATERFALL_UNIFORMS.uGorgeMap,
      uGorgeReady: SHARED_WATERFALL_UNIFORMS.uGorgeReady,
      uHorizonDissolveDisable: SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable,
      uRiverMistParams: SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams,
      uRiverMistFade: SHARED_RIVER_MIST_UNIFORMS.uRiverMistFade,
      uRiverMistColor: SHARED_RIVER_MIST_UNIFORMS.uRiverMistColor,
      uRiverMistAltProfile: SHARED_RIVER_MIST_UNIFORMS.uRiverMistAltProfile,
      uFogColor: { value: new THREE.Color(0x9ec8bc) },
      uFogRange: { value: new THREE.Vector2(145.0, 420.0) },
    }),
    's3-gorge-backdrop-v1',
    { transparent: true, depthWrite: false, side: THREE.DoubleSide }
  );
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 's3-gorge-backdrop-25d';
  mesh.renderOrder = RENDER_ORDER.GORGE_BACKDROP; // renderOrder contract: gorge(-3) < chutes(-2) < mist(-1) < default(0..10) < additiveFX(11+)
  mesh.frustumCulled = false;
  mesh.userData = { reflectionExclude: true, shadowCaster: false };
  return mesh;
}
