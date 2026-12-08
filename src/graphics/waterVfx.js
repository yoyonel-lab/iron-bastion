import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { computeWakeSpeedProfile, getWaterSurfaceFactor } from '../core/waterSurface.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../core/worldSpecs.js';
import { ENEMY_HITBOXES } from '../core/hitboxes.js';
import { SHARED_WATER_UNIFORMS, WATER_SWELL_GLSL, createRadialCollarGeometry } from './waterShaders.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadows.js';

const MAX_MIST_SLOTS = 96;
const MAX_SPLASH_SLOTS = 24;
const MAX_ENEMY_WAKES = 24;
const SKIM_MAX_ALT = 7.8;
const SKIM_PEAK_ALT = 1.6;
const ENEMY_SKIM_MAX_ALT = 6.5;
const ENEMY_SKIM_PEAK_ALT = 1.4;

function enemyHalfSpanFromHitbox(key, factor = 0.85) {
  const hb = ENEMY_HITBOXES[key];
  if (!hb) return 2.2;
  let maxX = 0;
  for (let i = 0; i < hb.parts.length; i++) {
    const p = hb.parts[i];
    maxX = Math.max(maxX, Math.abs(p.cx) + p.hx);
  }
  return Number((maxX * factor).toFixed(2));
}

const ENEMY_WAKE_SPECS = {
  skimmer: { surface: true, halfSpan: enemyHalfSpanFromHitbox('skimmer', 1.05), length: 14.5, spray: 18 },
  crawler: { surface: true, halfSpan: enemyHalfSpanFromHitbox('crawler', 1.02), length: 15.5, spray: 20 },
  piranha: { surface: true, halfSpan: enemyHalfSpanFromHitbox('piranha', 0.82), length: 15.0, spray: 19 },
  xfoil: { surface: false, halfSpan: enemyHalfSpanFromHitbox('xfoil', 0.82), length: 12.0, spray: 10 },
  interceptor: { surface: false, halfSpan: enemyHalfSpanFromHitbox('interceptor', 0.95), length: 12.0, spray: 10 },
  frigate: { surface: false, halfSpan: enemyHalfSpanFromHitbox('frigate', 0.92), length: 17.5, spray: 15 },
  gunship: { surface: false, halfSpan: enemyHalfSpanFromHitbox('gunship', 0.82), length: 16.5, spray: 17 },
  wasp_toucan: { surface: false, halfSpan: enemyHalfSpanFromHitbox('wasp_toucan', 0.85), length: 12.5, spray: 10 },
  wasp_macaw: { surface: false, halfSpan: enemyHalfSpanFromHitbox('wasp_macaw', 0.85), length: 13.5, spray: 11 },
  cayman: { surface: false, halfSpan: enemyHalfSpanFromHitbox('cayman', 0.98), length: 14.5, spray: 12 },
};

const _qShip = new THREE.Quaternion();
const _tipL = new THREE.Vector3();
const _tipR = new THREE.Vector3();
const _dummyMat = new THREE.Matrix4();
const _posVec = new THREE.Vector3();
const _scaleVec = new THREE.Vector3();
const _identQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _upAxis = new THREE.Vector3(0, 1, 0);

function buildTwinWakeGeometry(segsZ = 10) {
  const vertsPerRibbon = (segsZ + 1) * 2;
  const totalVerts = vertsPerRibbon * 2;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const sides = new Float32Array(totalVerts);
  const indices = [];

  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const side = sideIdx === 0 ? -1 : 1;
    const baseV = sideIdx * vertsPerRibbon;
    for (let iz = 0; iz <= segsZ; iz++) {
      const v = iz / segsZ;
      for (let iu = 0; iu < 2; iu++) {
        const vi = baseV + iz * 2 + iu;
        positions[vi * 3] = iu;
        positions[vi * 3 + 1] = 0;
        positions[vi * 3 + 2] = v;
        uvs[vi * 2] = iu;
        uvs[vi * 2 + 1] = v;
        sides[vi] = side;
      }
    }
    for (let iz = 0; iz < segsZ; iz++) {
      const a = baseV + iz * 2;
      const b = a + 1;
      const c = a + 2;
      const d = c + 1;
      if (side < 0) indices.push(a, c, b, b, c, d);
      else indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
  geo.setIndex(indices);
  return geo;
}

const VWAKE_VERT = `
  attribute float aSide;
  uniform float uScrollZ;
  uniform float uSwellTime;
  uniform float uSwellHeight;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  uniform vec3 uOriginL;
  uniform vec3 uOriginR;
  uniform float uIntensityL;
  uniform float uIntensityR;
  uniform float uLength;
  uniform float uSpeedWidth;
  uniform float uSpeedHeight;
  uniform float uSpeedLength;
  varying vec2 vUv;
  varying float vIntensity;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${WATER_SWELL_GLSL}

  void main() {
    vUv = uv;
    bool isLeft = aSide < 0.0;
    vec3 origin = isLeft ? uOriginL : uOriginR;
    float inten = isLeft ? uIntensityL : uIntensityR;
    vIntensity = inten;

    float v = uv.y;
    float u = uv.x;
    float spreadCurve = pow(v, 0.92);
    float innerFlare = aSide * (-0.45 + spreadCurve * 6.4);
    float outerFlare = aSide * (0.65 + spreadCurve * 12.2);
    float xOff = mix(innerFlare, outerFlare, u) * mix(0.68, 1.08, inten) * uSpeedWidth;
    float zOff = -2.6 + v * uLength * uSpeedLength * mix(0.68, 1.06, inten);
    float ridgeLift = sin(u * 3.1415926) * (1.0 - v * 0.55) * 0.65 * inten * uSpeedHeight;

    float wx = origin.x + xOff;
    float wz = origin.z + zOff;
    float swellY = origin.y < 7.0
      ? evalWaterSwellHeight(wx, wz, uScrollZ, uSwellTime, uBiomeMix, uJungleMix, uSwellHeight)
      : 0.0;
    vec3 worldPos = vec3(wx, origin.y + swellY + 0.14 + ridgeLift, wz);
    vWorldPos = worldPos;
    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const VWAKE_FRAG = `
  uniform float uTime;
  uniform float uScrollZ;
  uniform sampler2D uFoamTex;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec2 vUv;
  varying float vIntensity;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${STATIC_SHADOW_FRAG_PARS}

  void main() {
    if (vIntensity <= 0.01) discard;
    float u = vUv.x;
    float v = vUv.y;

    // Leading V-blade white ridge + dark inner trough + lacy trailing outer wake
    float zFlow = (vWorldPos.z - uScrollZ) * 0.085 - uTime * 0.55;
    vec2 fUvA = vec2(u * 1.8, v * 3.2 - uTime * 3.8);
    vec2 fUvB = vec2(u * 2.9 + 0.27, zFlow * 0.72);
    vec4 fA = texture2D(uFoamTex, fUvA);
    vec4 fB = texture2D(uFoamTex, fUvB);
    float lace = mix(fA.r, fB.r, 0.48);
    float froth = mix(fA.g, fB.g, 0.50);

    float noseFade = smoothstep(0.0, 0.07, v);
    float tailFade = 1.0 - smoothstep(0.45, 1.0, v);
    float outerEdge = 1.0 - smoothstep(0.50, 1.0, u + (froth - 0.5) * 0.28);
    float innerEdge = smoothstep(0.0, 0.10, u);

    // Bold frothy water-carving V-blade crest near u = 0.20 (Star Fox twin V-lines)
    float bladeCore = exp(-pow((u - 0.20) / (0.12 + v * 0.11), 2.0));
    float bladeFoam = bladeCore * (0.76 + 0.24 * froth) * (1.0 - v * 0.25);
    float outerSpray = smoothstep(0.14, 0.76, lace * 0.72 + froth * 0.45) * outerEdge * innerEdge * (0.55 + 0.45 * (1.0 - v));
    float troughShadow = exp(-pow((u - 0.06) / 0.07, 2.0)) * (1.0 - v * 0.55) * 0.52;

    float foamMask = clamp(bladeFoam * 1.45 + outerSpray * 1.05, 0.0, 1.0);
    float alpha = clamp((foamMask * 0.96 + troughShadow) * noseFade * tailFade * vIntensity, 0.0, 0.96);
    if (alpha <= 0.01) discard;

    vec3 darkTrough = vec3(0.008, 0.048, 0.095);
    vec3 aquaSheen = vec3(0.18, 0.62, 0.72);
    vec3 brightFoam = vec3(1.08, 1.18, 1.24);
    vec3 col = mix(darkTrough, aquaSheen, smoothstep(0.04, 0.38, foamMask));
    col = mix(col, brightFoam, smoothstep(0.24, 0.72, foamMask + bladeCore * 0.42));
    float vfxShadow = evalStaticShadowFactor(vWorldPos, vec3(0.0, 1.0, 0.0), vHorizonDist);
    col *= mix(0.55, 1.0, vfxShadow);

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    col = mix(col, uFogColor, fogF);
    if (uStaticShadowParams.w > 0.5 || uStaticShadowDebugOpt.x > 0.5) {
      col = evalStaticShadowDebugColor(vWorldPos, vfxShadow);
    } else if (uStaticShadowDebugOpt.w > 0.5) {
      col = evalWaterRoleDebugColor(col, vfxShadow);
    }
    gl_FragColor = vec4(col, alpha * (1.0 - fogF * 0.85));
  }
`;

const ENEMY_WAKE_VERT = `
  attribute float aSide;
  attribute vec4 aEnemyWakeMeta;
  uniform float uScrollZ;
  uniform float uSwellTime;
  uniform float uSwellHeight;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  varying vec2 vUv;
  varying float vIntensity;
  varying float vBiome;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${WATER_SWELL_GLSL}

  void main() {
    vUv = uv;
    float inten = aEnemyWakeMeta.x;
    float halfSpan = aEnemyWakeMeta.y;
    float wakeLen = aEnemyWakeMeta.z;
    vIntensity = inten;
    vBiome = aEnemyWakeMeta.w;

    float v = uv.y;
    float u = uv.x;
    float spreadCurve = pow(v, 0.88);
    float innerFlare = aSide * (halfSpan * 0.22 + spreadCurve * halfSpan * 1.12);
    float outerFlare = aSide * (halfSpan * 0.74 + spreadCurve * halfSpan * 2.45);
    float xOff = mix(innerFlare, outerFlare, u) * mix(0.76, 1.08, inten);
    float zOff = -halfSpan * 0.75 + v * wakeLen * mix(0.74, 1.06, inten);
    float ridgeLift = sin(u * 3.1415926) * (1.0 - v * 0.55) * 0.38 * inten;

    vec3 localPos = vec3(xOff, 0.14 + ridgeLift, zOff);
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(localPos, 1.0);
    if (worldPos.y < 7.0) {
      worldPos.y += evalWaterSwellHeight(worldPos.x, worldPos.z, uScrollZ, uSwellTime, uBiomeMix, uJungleMix, uSwellHeight);
    }
    vWorldPos = worldPos.xyz;
    vec4 mvPos = viewMatrix * worldPos;
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const ENEMY_WAKE_FRAG = `
  uniform float uTime;
  uniform float uScrollZ;
  uniform sampler2D uFoamTex;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec2 vUv;
  varying float vIntensity;
  varying float vBiome;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${STATIC_SHADOW_FRAG_PARS}

  void main() {
    if (vIntensity <= 0.01) discard;
    float u = vUv.x;
    float v = vUv.y;

    float zFlow = (vWorldPos.z - uScrollZ) * 0.095 - uTime * 0.6;
    vec2 fUvA = vec2(u * 1.9, v * 3.0 - uTime * 3.6);
    vec2 fUvB = vec2(u * 3.1 + 0.31, zFlow * 0.78);
    vec4 fA = texture2D(uFoamTex, fUvA);
    vec4 fB = texture2D(uFoamTex, fUvB);
    float lace = mix(fA.r, fB.r, 0.48);
    float froth = mix(fA.g, fB.g, 0.50);

    float noseFade = smoothstep(0.0, 0.08, v);
    float tailFade = 1.0 - smoothstep(0.42, 1.0, v);
    float outerEdge = 1.0 - smoothstep(0.50, 1.0, u + (froth - 0.5) * 0.28);
    float innerEdge = smoothstep(0.0, 0.10, u);

    float bladeCore = exp(-pow((u - 0.22) / (0.13 + v * 0.12), 2.0));
    float bladeFoam = bladeCore * (0.78 + 0.22 * froth) * (1.0 - v * 0.24);
    float outerSpray = smoothstep(0.14, 0.74, lace * 0.72 + froth * 0.46) * outerEdge * innerEdge * (0.55 + 0.45 * (1.0 - v));
    float troughShadow = exp(-pow((u - 0.06) / 0.07, 2.0)) * (1.0 - v * 0.55) * 0.46;

    float foamMask = clamp(bladeFoam * 1.45 + outerSpray * 1.05, 0.0, 1.0);
    float alpha = clamp((foamMask * 0.94 + troughShadow) * noseFade * tailFade * vIntensity, 0.0, 0.94);
    if (alpha <= 0.014) discard;

    vec3 darkTrough = mix(vec3(0.012, 0.055, 0.10), vec3(0.025, 0.085, 0.09), vBiome);
    vec3 aquaSheen = mix(vec3(0.18, 0.62, 0.72), vec3(0.28, 0.68, 0.64), vBiome);
    vec3 brightFoam = vec3(1.10, 1.19, 1.25);
    vec3 col = mix(darkTrough, aquaSheen, smoothstep(0.04, 0.38, foamMask));
    col = mix(col, brightFoam, smoothstep(0.22, 0.70, foamMask + bladeCore * 0.44));
    float vfxShadow = evalStaticShadowFactor(vWorldPos, vec3(0.0, 1.0, 0.0), vHorizonDist);
    col *= mix(0.55, 1.0, vfxShadow);

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    col = mix(col, uFogColor, fogF);
    if (uStaticShadowParams.w > 0.5 || uStaticShadowDebugOpt.x > 0.5) {
      col = evalStaticShadowDebugColor(vWorldPos, vfxShadow);
    } else if (uStaticShadowDebugOpt.w > 0.5) {
      col = evalWaterRoleDebugColor(col, vfxShadow);
    }
    gl_FragColor = vec4(col, alpha * (1.0 - fogF * 0.85));
  }
`;

const MIST_VERT = `
  attribute vec4 aMistMeta;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vSeed;
  varying float vTint;
  varying vec3 vWorldPos;
  varying float vHorizonDist;

  void main() {
    vUv = uv;
    vAlpha = aMistMeta.x;
    float rot = aMistMeta.y;
    vSeed = aMistMeta.z;
    vTint = aMistMeta.w;

    vec4 centerWorld = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float scaleX = length(instanceMatrix[0].xyz);
    float scaleY = length(instanceMatrix[1].xyz);
    float c = cos(rot);
    float s = sin(rot);
    vec2 localQuad = vec2(
      position.x * c - position.y * s,
      position.x * s + position.y * c
    ) * vec2(scaleX, scaleY);

    vWorldPos = centerWorld.xyz + vec3(0.0, max(0.0, localQuad.y), 0.0);
    vec4 mvCenter = viewMatrix * centerWorld;
    mvCenter.xy += localQuad;
    vHorizonDist = length(mvCenter.xyz);
    gl_Position = projectionMatrix * mvCenter;
  }
`;

const MIST_FRAG = `
  uniform sampler2D uFoamTex;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vSeed;
  varying float vTint;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${STATIC_SHADOW_FRAG_PARS}

  void main() {
    if (vAlpha <= 0.008) discard;
    vec4 detail = texture2D(uFoamTex, vUv * 2.35 + vec2(vSeed, vSeed * 0.618));
    vec4 fine = texture2D(uFoamTex, vUv * 4.8 - vec2(vSeed * 0.7, vSeed * 1.3));
    // Domain-warp UV before radial falloff to completely destroy circular cotton-ball edges
    vec2 warped = (vUv - 0.5) * 2.0 + (vec2(detail.r, detail.g) - 0.5) * 0.78;
    float radial = clamp(1.0 - dot(warped, warped), 0.0, 1.0);
    float wisp = smoothstep(0.22, 0.84, radial * 0.62 + detail.g * 0.42 + fine.r * 0.46);
    float laceBreak = smoothstep(0.16, 0.72, detail.r * 0.55 + fine.g * 0.55);
    float cloudMask = radial * wisp * (0.45 + 0.55 * laceBreak);
    float alpha = clamp(cloudMask * vAlpha * 1.55, 0.0, 0.88);
    if (alpha <= 0.014) discard;

    vec3 shadowCol = mix(vec3(0.42, 0.74, 0.88), vec3(0.46, 0.78, 0.76), vTint);
    vec3 litCol = vec3(1.16, 1.24, 1.30);
    vec3 col = mix(shadowCol, litCol, smoothstep(0.10, 0.76, vUv.y * 0.58 + detail.r * 0.45 + fine.r * 0.25));
    float vfxShadow = evalStaticShadowFactor(vWorldPos, vec3(0.0, 1.0, 0.0), vHorizonDist);
    col *= mix(0.55, 1.0, vfxShadow);

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    col = mix(col, uFogColor, fogF);
    if (uStaticShadowParams.w > 0.5 || uStaticShadowDebugOpt.x > 0.5) {
      col = evalStaticShadowDebugColor(vWorldPos, vfxShadow);
    } else if (uStaticShadowDebugOpt.w > 0.5) {
      col = evalWaterRoleDebugColor(col, vfxShadow);
    }
    gl_FragColor = vec4(col, alpha * (1.0 - fogF * 0.85));
  }
`;

// Unit-normalized & centroid-balanced splash sheets:
// At widthScale = R_splash and heightScale = H_splash, peak visible base radius = R_splash and visible spire tip = H_splash.
const SPLASH_JET_SPECS = [
  // 3 tall narrow central geyser spires spaced 120 deg apart (zero lateral centroid drift)
  { ang: 0.15, r0: 0.08, width: 0.42, height: 1.56, arch: 0.14, seed: 0.11, phase: 0.0 },
  { ang: 2.24, r0: 0.09, width: 0.4, height: 1.38, arch: 0.16, seed: 0.37, phase: 0.03 },
  { ang: 4.34, r0: 0.09, width: 0.44, height: 1.24, arch: 0.16, seed: 0.69, phase: 0.06 },
  // 5 balanced outward-arching splash tongues spaced 72 deg apart (organic crown within r = 1.0 * widthScale)
  { ang: 0.55, r0: 0.24, width: 0.58, height: 1.06, arch: 0.56, seed: 0.23, phase: 0.05 },
  { ang: 1.81, r0: 0.26, width: 0.52, height: 0.72, arch: 0.68, seed: 0.51, phase: 0.1 },
  { ang: 3.06, r0: 0.24, width: 0.6, height: 0.96, arch: 0.58, seed: 0.79, phase: 0.04 },
  { ang: 4.32, r0: 0.26, width: 0.54, height: 0.78, arch: 0.64, seed: 0.91, phase: 0.09 },
  { ang: 5.58, r0: 0.25, width: 0.5, height: 0.64, arch: 0.62, seed: 0.43, phase: 0.12 },
];

function buildSplashColumnGeometry(segsU = 2, segsV = 5) {
  const positions = [];
  const uvs = [];
  const sheetMeta = [];
  const indices = [];

  for (let si = 0; si < SPLASH_JET_SPECS.length; si++) {
    const sp = SPLASH_JET_SPECS[si];
    const cosA = Math.cos(sp.ang);
    const sinA = Math.sin(sp.ang);
    const tanX = -sinA;
    const tanZ = cosA;
    const base = positions.length / 3;

    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV;
      // Parabolic outward water arc: rises steeply, curves gracefully near tip
      const radialOut = sp.r0 + sp.arch * Math.pow(v, 1.35);
      const y = sp.height * (v - 0.18 * v * v);
      const halfW = sp.width * (0.48 + 0.52 * Math.sin(v * Math.PI * 0.82));
      for (let iu = 0; iu <= segsU; iu++) {
        const u = iu / segsU;
        const side = (u - 0.5) * 2.0 * halfW;
        // Slight concave cup along width so each sheet reads volumetrically
        const cup = (1.0 - (u - 0.5) * (u - 0.5) * 4.0) * 0.22 * v;
        const px = cosA * (radialOut + cup) + tanX * side;
        const pz = sinA * (radialOut + cup) + tanZ * side;
        positions.push(px, y, pz);
        uvs.push(u, v);
        sheetMeta.push(sp.seed, sp.phase);
      }
    }

    const stride = segsU + 1;
    for (let iv = 0; iv < segsV; iv++) {
      for (let iu = 0; iu < segsU; iu++) {
        const a = base + iv * stride + iu;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aSheetMeta', new THREE.Float32BufferAttribute(sheetMeta, 2));
  geo.setIndex(indices);
  return geo;
}

const SPLASH_COL_VERT = `
  attribute vec4 aSplashMeta;
  attribute vec2 aSheetMeta;
  uniform float uScrollZ;
  uniform float uSwellTime;
  uniform float uSwellHeight;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  varying vec2 vUv;
  varying float vLife;
  varying float vSeed;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${WATER_SWELL_GLSL}

  void main() {
    vUv = uv;
    float rawU = aSplashMeta.x;
    float widthSc = aSplashMeta.y;
    float heightSc = aSplashMeta.z;
    float instSeed = aSplashMeta.w;
    vSeed = fract(instSeed + aSheetMeta.x);

    // Staggered jet eruption per sheet so peak breaks up organically
    float u = clamp((rawU - aSheetMeta.y * 0.35) / max(0.25, 1.0 - aSheetMeta.y * 0.35), 0.0, 1.0);
    vLife = u;

    // Fast upward ballistic burst -> graceful gravity slump (unit-normalized to widthSc=R, heightSc=H)
    float rise = sin(min(u / 0.26, 1.0) * 1.5707963);
    float gravityDrop = pow(max(0.0, (u - 0.22) / 0.78), 1.65);
    float heightMul = max(0.04, rise * (1.0 - gravityDrop * 0.78)) * heightSc;
    float spreadMul = (0.65 + pow(u, 0.58) * 0.55) * widthSc;

    // Random per-instance yaw rotation around Y so no two splashes look identical
    float yaw = instSeed * 6.2831853;
    float cy = cos(yaw);
    float sy = sin(yaw);
    vec2 rotXZ = vec2(position.x * cy - position.z * sy, position.x * sy + position.z * cy);

    // Droop tips under gravity late in life (exact match with SPLASH_ENVELOPE.colTipSagFrac)
    float tipSag = gravityDrop * uv.y * uv.y * 0.34 * heightSc;
    vec3 p = vec3(rotXZ.x * spreadMul, max(0.0, position.y * heightMul - tipSag), rotXZ.y * spreadMul);

    vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
    vec3 basePos = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    if (basePos.y < 7.0) {
      worldPos.y += evalWaterSwellHeight(basePos.x, basePos.z, uScrollZ, uSwellTime, uBiomeMix, uJungleMix, uSwellHeight);
    }
    vWorldPos = worldPos.xyz;
    vec4 mvPos = viewMatrix * worldPos;
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SPLASH_COL_FRAG = `
  uniform float uTime;
  uniform float uBiomeMix;
  uniform sampler2D uFoamTex;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec2 vUv;
  varying float vLife;
  varying float vSeed;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${STATIC_SHADOW_FRAG_PARS}

  void main() {
    if (vLife <= 0.004 || vLife >= 0.995) discard;
    float u = vUv.x;
    float v = vUv.y;

    // Vertical upward-streaking water jets + lacy breakup into fine droplets near tip
    float edgeFade = smoothstep(0.02, 0.28, u) * (1.0 - smoothstep(0.72, 0.98, u));
    float baseFade = smoothstep(0.0, 0.09, v);

    // Vertically stretched plumes (chunky macro fingers + fine spray streaks + sparkling tip beads)
    vec2 macroUv = vec2(u * 1.45 + vSeed * 3.1, v * 0.55 - vLife * 1.25);
    vec2 streakUvA = vec2(u * 2.9 + vSeed * 2.3, v * 0.82 - vLife * 1.75 - uTime * 0.35);
    vec2 streakUvB = vec2(u * 5.6 - vSeed * 1.7, v * 1.45 - vLife * 2.45);
    vec2 dropUv = vec2(u * 8.2 + vSeed * 4.1, v * 5.8 - vLife * 3.2);
    vec4 sM = texture2D(uFoamTex, macroUv);
    vec4 sA = texture2D(uFoamTex, streakUvA);
    vec4 sB = texture2D(uFoamTex, streakUvB);
    vec4 dr = texture2D(uFoamTex, dropUv);

    // Deep macro finger carving so splash breaks into distinct organic water plumes with open gaps
    float fingerCarve = smoothstep(0.24, 0.72, sM.g * 0.65 + sA.r * 0.48 - v * 0.24);
    float heightLimit = 0.40 + (sM.g * 0.55 + sA.g * 0.45) * 0.58 - vLife * 0.26;
    float topFeather = 1.0 - smoothstep(heightLimit - 0.32, heightLimit, v);

    // Main translucent water tongue + fine frothy vertical streaks + sparkling airborne spray beads
    float jetBody = smoothstep(0.18, 0.70, sA.g * 0.62 + sB.g * 0.48) * fingerCarve * (1.0 - v * 0.26);
    float fineStreaks = smoothstep(0.30, 0.78, sB.r * 0.65 + dr.r * 0.55) * (0.45 + 0.55 * v);
    float tipDroplets = smoothstep(0.54, 0.84, dr.r * dr.g * 2.2) * smoothstep(0.22, 0.86, v) * (1.0 - smoothstep(0.90, 1.0, v));

    float env = smoothstep(0.0, 0.06, vLife) * (1.0 - smoothstep(0.42, 1.0, vLife));
    float mask = clamp((jetBody * 1.05 + fineStreaks * 0.76) * topFeather + tipDroplets * 0.92, 0.0, 1.0);
    float alpha = clamp(mask * edgeFade * baseFade * env * 1.52, 0.0, 0.95);
    if (alpha <= 0.018) discard;

    // Backlit translucent aqua-teal core transitioning to brilliant sunlit white foam streaks
    vec3 waterCore = mix(vec3(0.07, 0.42, 0.56), vec3(0.09, 0.52, 0.48), uBiomeMix);
    vec3 midFoam = mix(vec3(0.46, 0.80, 0.90), vec3(0.52, 0.84, 0.82), uBiomeMix);
    vec3 sunlitCrest = vec3(1.18, 1.25, 1.30);
    float foamLevel = clamp(v * 0.58 + fineStreaks * 0.52 + sA.r * 0.35 + tipDroplets * 0.5, 0.0, 1.0);
    vec3 col = mix(waterCore, midFoam, smoothstep(0.08, 0.42, foamLevel));
    col = mix(col, sunlitCrest, smoothstep(0.34, 0.78, foamLevel));
    float vfxShadow = evalStaticShadowFactor(vWorldPos, vec3(0.0, 1.0, 0.0), vHorizonDist);
    col *= mix(0.55, 1.0, vfxShadow);

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    col = mix(col, uFogColor, fogF);
    if (uStaticShadowParams.w > 0.5 || uStaticShadowDebugOpt.x > 0.5) {
      col = evalStaticShadowDebugColor(vWorldPos, vfxShadow);
    } else if (uStaticShadowDebugOpt.w > 0.5) {
      col = evalWaterRoleDebugColor(col, vfxShadow);
    }
    gl_FragColor = vec4(col, alpha * (1.0 - fogF * 0.85));
  }
`;

const SPLASH_RING_VERT = `
  attribute vec4 aRingMeta;
  uniform float uScrollZ;
  uniform float uSwellTime;
  uniform float uSwellHeight;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  varying vec2 vUv;
  varying float vLife;
  varying float vSeed;
  varying float vBiome;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${WATER_SWELL_GLSL}

  void main() {
    vUv = uv;
    float u = aRingMeta.x;
    float sc = aRingMeta.y;
    vLife = u;
    vSeed = aRingMeta.z;
    vBiome = aRingMeta.w;

    // createRadialCollarGeometry builds an XY-plane ring -> project (x, y) onto horizontal XZ water surface!
    float expand = (0.78 + pow(u, 0.58) * 1.42) * sc;
    vec3 p = vec3(position.x * expand, 0.0, -position.y * expand);
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
    if (worldPos.y < 7.0) {
      worldPos.y += evalWaterSwellHeight(worldPos.x, worldPos.z, uScrollZ, uSwellTime, uBiomeMix, uJungleMix, uSwellHeight);
    }
    worldPos.y += 0.14;
    vWorldPos = worldPos.xyz;
    vec4 mvPos = viewMatrix * worldPos;
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SPLASH_RING_FRAG = `
  uniform float uTime;
  uniform sampler2D uFoamTex;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec2 vUv;
  varying float vLife;
  varying float vSeed;
  varying float vBiome;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${STATIC_SHADOW_FRAG_PARS}

  void main() {
    if (vLife >= 0.995) discard;
    float radial = vUv.y;
    float ang = vUv.x * 6.2831853;
    vec2 fUvA = vec2(vUv.x * 3.6 + vSeed, radial * 2.1 - vLife * 2.1);
    vec2 fUvB = vec2(vUv.x * 6.2 - vSeed * 1.4, radial * 3.4 - uTime * 0.9);
    vec4 fA = texture2D(uFoamTex, fUvA);
    vec4 fB = texture2D(uFoamTex, fUvB);
    float warp = (fA.g - 0.5) * 0.16;
    float rWarped = clamp(radial + warp, 0.0, 1.0);

    // Impact boil near center + dual lacy cellular shockwave rings spreading across the surface
    float impactBoil = (1.0 - smoothstep(0.04, 0.62, rWarped)) * (1.0 - smoothstep(0.08, 0.72, vLife)) * (0.58 + 0.42 * fA.g);
    float outerCrest = exp(-pow((rWarped - 0.76) / 0.13, 2.0)) * smoothstep(0.14, 0.72, fA.r * 0.65 + fB.g * 0.58);
    float innerWave = exp(-pow((rWarped - 0.44) / 0.11, 2.0)) * smoothstep(0.20, 0.76, fB.r * 0.68 + fA.g * 0.46) * 0.72;
    float trailLace = smoothstep(0.20, 0.74, fA.r * 0.70 + fB.r * 0.55) * smoothstep(0.02, 0.26, radial) * (1.0 - smoothstep(0.80, 0.99, radial));
    float env = smoothstep(0.0, 0.05, vLife) * (1.0 - smoothstep(0.36, 1.0, vLife));
    float ripple = 0.86 + 0.14 * sin(ang * 6.0 + vSeed * 14.0 - uTime * 3.4);
    float foam = clamp((impactBoil * 1.25 + outerCrest * 1.55 + innerWave + trailLace * 0.95) * ripple, 0.0, 1.0);
    float alpha = clamp(foam * env * 0.94, 0.0, 0.94);
    if (alpha <= 0.014) discard;

    vec3 haloCol = mix(vec3(0.08, 0.58, 0.68), vec3(0.12, 0.66, 0.56), vBiome);
    vec3 whiteFoam = vec3(1.16, 1.24, 1.30);
    vec3 col = mix(haloCol, whiteFoam, smoothstep(0.12, 0.58, foam + outerCrest * 0.45));
    float vfxShadow = evalStaticShadowFactor(vWorldPos, vec3(0.0, 1.0, 0.0), vHorizonDist);
    col *= mix(0.55, 1.0, vfxShadow);

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    col = mix(col, uFogColor, fogF);
    if (uStaticShadowParams.w > 0.5 || uStaticShadowDebugOpt.x > 0.5) {
      col = evalStaticShadowDebugColor(vWorldPos, vfxShadow);
    } else if (uStaticShadowDebugOpt.w > 0.5) {
      col = evalWaterRoleDebugColor(col, vfxShadow);
    }
    gl_FragColor = vec4(col, alpha * (1.0 - fogF * 0.85));
  }
`;

function resolveWingAnchorTuple(parts, side) {
  const suffix = side < 0 ? 'l' : 'r';
  if (!parts || !parts[`wing_tip_${suffix}`]?.detached) return ARWING_ANCHORS.wingTip;
  if (!parts[`wing_inner_${suffix}`]?.detached) return ARWING_ANCHORS.wingInnerKink;
  return ARWING_ANCHORS.coreStub;
}

function resolveWingAnchorX(parts, side) {
  return side * resolveWingAnchorTuple(parts, side)[0];
}

function resolveWingAnchorYZ(parts, side, out) {
  const anchor = resolveWingAnchorTuple(parts, side);
  out.y = anchor[1];
  out.z = anchor[2];
}

function computeSmoothProximity(alt) {
  const t = clamp((SKIM_MAX_ALT - alt) / (SKIM_MAX_ALT - SKIM_PEAK_ALT), 0, 1);
  return t * t * (3 - 2 * t);
}

function computeEnemyWakeProximity(spec, alt) {
  if (spec.surface) return clamp((3.2 - alt) / 2.2, 0, 1);
  if (alt >= ENEMY_SKIM_MAX_ALT) return 0;
  const t = clamp((ENEMY_SKIM_MAX_ALT - alt) / (ENEMY_SKIM_MAX_ALT - ENEMY_SKIM_PEAK_ALT), 0, 1);
  return t * t * (3 - 2 * t) * 0.88;
}

/**
 * Zero-allocation hydrodynamic VFX controller in `src/graphics`:
 * - Lot 3: Arwing low-altitude twin V-wake ribbons (1 draw call) + volumetric spray mist InstancedMesh (1 draw call)
 * - Both render 0 draw calls when inactive (high altitude, dry Amazon bank, or title/ended states).
 */
export function createWaterVfx(scene, textures, settings = null) {
  const foamTex = textures?.oceanFoamMap || textures?.oceanNormalMap || null;

  // --- 1. Twin V-Wake Surface Ribbon (1 draw call, hidden when idle) ---
  const wakeGeo = buildTwinWakeGeometry(10);
  const wakeUniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uBiomeMix: SHARED_WATER_UNIFORMS.uBiomeMix,
    uJungleMix: SHARED_WATER_UNIFORMS.uJungleMix,
    uFoamTex: { value: foamTex },
    uOriginL: { value: new THREE.Vector3(-3.5, 0, 1.5) },
    uOriginR: { value: new THREE.Vector3(3.5, 0, 1.5) },
    uIntensityL: { value: 0 },
    uIntensityR: { value: 0 },
    uLength: { value: 16.5 },
    uSpeedWidth: { value: 1.0 },
    uSpeedHeight: { value: 1.0 },
    uSpeedLength: { value: 1.0 },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  };
  bindStaticShadowUniforms(wakeUniforms);
  const wakeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: wakeUniforms,
    vertexShader: VWAKE_VERT,
    fragmentShader: VWAKE_FRAG,
  });
  wakeMat.customProgramCacheKey = () => 'arwing-vwake-v2';
  const wakeMesh = new THREE.Mesh(wakeGeo, wakeMat);
  wakeMesh.frustumCulled = false;
  wakeMesh.visible = false;
  wakeMesh.renderOrder = 4;
  scene.add(wakeMesh);

  // --- 1b. Unified Instanced Enemy Water-Plane V-Wakes (1 draw call for all enemies, 0 when idle) ---
  const enemyWakeGeo = buildTwinWakeGeometry(8);
  const enemyWakeMetaArr = new Float32Array(MAX_ENEMY_WAKES * 4);
  const enemyWakeMetaAttr = new THREE.InstancedBufferAttribute(enemyWakeMetaArr, 4);
  enemyWakeMetaAttr.setUsage(THREE.DynamicDrawUsage);
  enemyWakeGeo.setAttribute('aEnemyWakeMeta', enemyWakeMetaAttr);

  const enemyWakeUniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uBiomeMix: SHARED_WATER_UNIFORMS.uBiomeMix,
    uJungleMix: SHARED_WATER_UNIFORMS.uJungleMix,
    uFoamTex: { value: foamTex },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  };
  bindStaticShadowUniforms(enemyWakeUniforms);
  const enemyWakeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: enemyWakeUniforms,
    vertexShader: ENEMY_WAKE_VERT,
    fragmentShader: ENEMY_WAKE_FRAG,
  });
  enemyWakeMat.customProgramCacheKey = () => 'enemy-vwake-inst-v2';
  const enemyWakeInst = new THREE.InstancedMesh(enemyWakeGeo, enemyWakeMat, MAX_ENEMY_WAKES);
  enemyWakeInst.count = 0;
  enemyWakeInst.visible = false;
  enemyWakeInst.frustumCulled = false;
  enemyWakeInst.renderOrder = 3;
  scene.add(enemyWakeInst);

  // --- 2. Volumetric Mist / Spray Plume InstancedMesh (1 draw call, count=0 at rest) ---
  const mistGeo = new THREE.PlaneGeometry(1, 1);
  const mistMetaArr = new Float32Array(MAX_MIST_SLOTS * 4);
  const mistMetaAttr = new THREE.InstancedBufferAttribute(mistMetaArr, 4);
  mistMetaAttr.setUsage(THREE.DynamicDrawUsage);
  mistGeo.setAttribute('aMistMeta', mistMetaAttr);

  const mistUniforms = {
    uFoamTex: { value: foamTex },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  };
  bindStaticShadowUniforms(mistUniforms);
  const mistMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: mistUniforms,
    vertexShader: MIST_VERT,
    fragmentShader: MIST_FRAG,
  });
  mistMat.customProgramCacheKey = () => 'water-mist-puff-v2';
  const mistInst = new THREE.InstancedMesh(mistGeo, mistMat, MAX_MIST_SLOTS);
  mistInst.count = 0;
  mistInst.visible = false;
  mistInst.frustumCulled = false;
  mistInst.renderOrder = 5;
  scene.add(mistInst);

  // --- 3. Water Impact Splash Column & Expanding Surface Foam Ring (24 slots, 0 dc at rest) ---
  const splashColGeo = buildSplashColumnGeometry(2, 5);
  const splashColMetaArr = new Float32Array(MAX_SPLASH_SLOTS * 4);
  const splashColMetaAttr = new THREE.InstancedBufferAttribute(splashColMetaArr, 4);
  splashColMetaAttr.setUsage(THREE.DynamicDrawUsage);
  splashColGeo.setAttribute('aSplashMeta', splashColMetaAttr);

  const splashBiomeUniform = { value: 0 };
  const splashColUniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uBiomeMix: splashBiomeUniform,
    uJungleMix: SHARED_WATER_UNIFORMS.uJungleMix,
    uFoamTex: { value: foamTex },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  };
  bindStaticShadowUniforms(splashColUniforms);
  const splashColMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: splashColUniforms,
    vertexShader: SPLASH_COL_VERT,
    fragmentShader: SPLASH_COL_FRAG,
  });
  splashColMat.customProgramCacheKey = () => 'water-splash-col-v2';
  const splashColInst = new THREE.InstancedMesh(splashColGeo, splashColMat, MAX_SPLASH_SLOTS);
  splashColInst.count = 0;
  splashColInst.visible = false;
  splashColInst.frustumCulled = false;
  splashColInst.renderOrder = 4;
  scene.add(splashColInst);

  const splashRingGeo = createRadialCollarGeometry(0.02, 1.0, 24, 1);
  const splashRingMetaArr = new Float32Array(MAX_SPLASH_SLOTS * 4);
  const splashRingMetaAttr = new THREE.InstancedBufferAttribute(splashRingMetaArr, 4);
  splashRingMetaAttr.setUsage(THREE.DynamicDrawUsage);
  splashRingGeo.setAttribute('aRingMeta', splashRingMetaAttr);

  const splashRingUniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uBiomeMix: SHARED_WATER_UNIFORMS.uBiomeMix,
    uJungleMix: SHARED_WATER_UNIFORMS.uJungleMix,
    uFoamTex: { value: foamTex },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  };
  bindStaticShadowUniforms(splashRingUniforms);
  const splashRingMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: splashRingUniforms,
    vertexShader: SPLASH_RING_VERT,
    fragmentShader: SPLASH_RING_FRAG,
  });
  splashRingMat.customProgramCacheKey = () => 'water-splash-ring-v2';
  const splashRingInst = new THREE.InstancedMesh(splashRingGeo, splashRingMat, MAX_SPLASH_SLOTS);
  splashRingInst.count = 0;
  splashRingInst.visible = false;
  splashRingInst.frustumCulled = false;
  splashRingInst.renderOrder = 3;
  scene.add(splashRingInst);

  const mistSlots = new Array(MAX_MIST_SLOTS);
  for (let i = 0; i < MAX_MIST_SLOTS; i++) {
    mistSlots[i] = {
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      gravity: 6.5,
      age: 0,
      life: 0.7,
      scale0: 1.0,
      scale1: 3.6,
      rot: 0,
      rotVel: 0,
      seed: 0,
      alphaMax: 0.72,
      tint: 0,
    };
  }
  const splashSlots = new Array(MAX_SPLASH_SLOTS);
  for (let i = 0; i < MAX_SPLASH_SLOTS; i++) {
    splashSlots[i] = {
      active: false,
      x: 0,
      y: 0,
      z0: 0,
      z: 0,
      scrollZ0: 0,
      widthScale: 1,
      heightScale: 1,
      age: 0,
      colLife: 0.85,
      ringLife: 1.25,
      seed: 0,
      biome: 0,
    };
  }
  let mistCursor = 0;
  let splashCursor = 0;
  let emitAccumL = 0;
  let emitAccumR = 0;
  let enemySprayAccum = 0;
  let lastLevel = -1;
  let lastScrollZ = 0;
  let prng = 0x9e3779b9;

  const stats = {
    intensityL: 0,
    intensityR: 0,
    speedRatio: 0,
    wakeWidthMul: 0,
    wakeHeightMul: 0,
    altL: 99,
    altR: 99,
    tipL: [0, 0, 0],
    tipR: [0, 0, 0],
    wakeVisible: false,
    enemyWakeActive: 0,
    mistActive: 0,
    splashActive: 0,
    splashTotal: 0,
  };

  function nextRand() {
    prng = (Math.imul(prng ^ (prng >>> 15), 0x85ebca6b) + 0x6d2b79f5) >>> 0;
    return (prng & 0x00ffffff) / 0x01000000;
  }

  function spawnMistPuff({
    x,
    y,
    z,
    vx,
    vy,
    vz,
    scale0 = 1.0,
    scale1 = 3.8,
    life = 0.68,
    alphaMax = 0.74,
    gravity = 6.5,
    tint = 0,
  }) {
    const s = mistSlots[mistCursor];
    mistCursor = (mistCursor + 1) % MAX_MIST_SLOTS;
    s.active = true;
    s.x = x;
    s.y = y;
    s.z = z;
    s.vx = vx;
    s.vy = vy;
    s.vz = vz;
    s.gravity = gravity;
    s.age = 0;
    s.life = life;
    s.scale0 = scale0;
    s.scale1 = scale1;
    s.rot = nextRand() * Math.PI * 2;
    s.rotVel = (nextRand() - 0.5) * 2.2;
    s.seed = nextRand();
    s.alphaMax = alphaMax;
    s.tint = tint;
  }

  function spawnSplash(
    x,
    y,
    z,
    widthScale = 1.5,
    heightScale = widthScale * 1.4,
    biomeMix = 0,
    scrollZ0 = lastScrollZ
  ) {
    const wSc = clamp(widthScale || 1.5, 0.35, 18.0);
    const hSc = clamp(heightScale || wSc * 1.4, 0.65, 26.0);
    splashBiomeUniform.value = biomeMix;
    const s = splashSlots[splashCursor];
    splashCursor = (splashCursor + 1) % MAX_SPLASH_SLOTS;
    s.active = true;
    s.x = x;
    s.y = y;
    s.z0 = z;
    s.z = z;
    s.scrollZ0 = Number.isFinite(scrollZ0) ? scrollZ0 : lastScrollZ;
    s.widthScale = wSc;
    s.heightScale = hSc;
    s.age = 0;
    s.colLife = clamp(0.56 + Math.sqrt(hSc) * 0.14, 0.56, 1.25);
    s.ringLife = clamp(0.88 + Math.sqrt(wSc) * 0.2, 0.88, 1.8);
    s.seed = nextRand();
    s.biome = biomeMix;
    stats.splashTotal++;

    const isLowPreset = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
    const droplets = isLowPreset ? 3 : clamp(Math.round(3 + Math.sqrt(wSc) * 1.6), 3, 7);
    for (let i = 0; i < droplets; i++) {
      const ang = (i / droplets) * Math.PI * 2 + nextRand() * 0.72;
      const radSpd = (0.42 + nextRand() * 0.68) * wSc;
      spawnMistPuff({
        x: x + Math.cos(ang) * 0.22 * wSc,
        y: y + 0.12 + nextRand() * 0.24 * hSc,
        z: z + Math.sin(ang) * 0.22 * wSc,
        vx: Math.cos(ang) * radSpd,
        vy: (2.0 + nextRand() * 1.9) * Math.sqrt(hSc),
        vz: Math.sin(ang) * radSpd,
        scale0: (0.28 + nextRand() * 0.18) * wSc,
        scale1: (0.64 + nextRand() * 0.36) * wSc,
        life: clamp(0.22 + Math.sqrt(hSc) * 0.07, 0.22, 0.52),
        alphaMax: 0.42,
        gravity: 22.0,
        tint: biomeMix,
      });
    }
  }

  function reset() {
    for (let i = 0; i < MAX_MIST_SLOTS; i++) mistSlots[i].active = false;
    for (let i = 0; i < MAX_SPLASH_SLOTS; i++) splashSlots[i].active = false;
    mistInst.count = 0;
    mistInst.visible = false;
    splashColInst.count = 0;
    splashColInst.visible = false;
    splashRingInst.count = 0;
    splashRingInst.visible = false;
    enemyWakeInst.count = 0;
    enemyWakeInst.visible = false;
    wakeMesh.visible = false;
    wakeUniforms.uIntensityL.value = 0;
    wakeUniforms.uIntensityR.value = 0;
    emitAccumL = 0;
    emitAccumR = 0;
    enemySprayAccum = 0;
    mistCursor = 0;
    splashCursor = 0;
    prng = 0x9e3779b9;
    lastLevel = -1;
    lastScrollZ = 0;
    stats.intensityL = 0;
    stats.intensityR = 0;
    stats.wakeVisible = false;
    stats.enemyWakeActive = 0;
    stats.mistActive = 0;
    stats.splashActive = 0;
    stats.splashTotal = 0;
  }

  function emitWingSpray(side, tip, intensity, waterY, forwardSpeed, speedProf, biomeMix, dt) {
    if (intensity <= 0.04 || speedProf.intensity <= 0.02 || dt <= 0) return 0;
    const isLowPreset = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
    const rate = (isLowPreset ? 30 : 52) * intensity * (0.65 + 0.35 * speedProf.intensity);
    let accum = (side < 0 ? emitAccumL : emitAccumR) + rate * dt;
    let emitted = 0;
    while (accum >= 1 && emitted < 4) {
      accum -= 1;
      emitted++;
      const spread = (8.2 + nextRand() * 9.5) * speedProf.widthMul;
      const lift = (3.4 + nextRand() * 4.2) * (0.48 + intensity * 0.65) * speedProf.heightMul;
      const trailZ = clamp(forwardSpeed * 0.34, 8, 42) + nextRand() * 8 * speedProf.lengthMul;
      const sizeMul = clamp(0.62 + 0.38 * speedProf.widthMul, 0.55, 1.35);
      spawnMistPuff({
        x: tip.x + side * (0.4 + nextRand() * 1.1) * speedProf.widthMul,
        y: waterY + 0.4 + nextRand() * 0.45 * speedProf.heightMul,
        z: tip.z - 2.1 + nextRand() * 2.4,
        vx: side * spread,
        vy: lift,
        vz: trailZ,
        scale0: (1.55 + nextRand() * 0.65) * sizeMul,
        scale1: (4.4 + nextRand() * 2.2) * (0.68 + intensity * 0.42) * sizeMul,
        life: 0.44 + nextRand() * 0.24,
        alphaMax: (0.58 + intensity * 0.32) * (0.86 + nextRand() * 0.18),
        gravity: 6.4,
        tint: biomeMix,
      });
    }
    return accum;
  }

  function stepMistPool(dt, waterY) {
    let count = 0;
    for (let i = 0; i < MAX_MIST_SLOTS; i++) {
      const s = mistSlots[i];
      if (!s.active) continue;
      if (dt > 0) {
        s.age += dt;
        if (s.age >= s.life) {
          s.active = false;
          continue;
        }
        s.vy -= s.gravity * dt;
        s.x += s.vx * dt;
        s.y = Math.max(waterY + 0.12, s.y + s.vy * dt);
        s.z += s.vz * dt;
        s.rot += s.rotVel * dt;
      }
      const u = clamp(s.age / s.life, 0, 1);
      const fadeIn = clamp(u / 0.14, 0, 1);
      const fadeOut = 1 - u * u;
      const alpha = s.alphaMax * fadeIn * fadeOut;
      const sc = s.scale0 + (s.scale1 - s.scale0) * Math.pow(u, 0.72);
      _posVec.set(s.x, s.y, s.z);
      _scaleVec.set(sc, sc * 0.88, 1);
      _dummyMat.compose(_posVec, _identQuat, _scaleVec);
      mistInst.setMatrixAt(count, _dummyMat);
      const off = count * 4;
      mistMetaArr[off] = alpha;
      mistMetaArr[off + 1] = s.rot;
      mistMetaArr[off + 2] = s.seed;
      mistMetaArr[off + 3] = s.tint;
      count++;
    }

    mistInst.count = count;
    mistInst.visible = count > 0;
    stats.mistActive = count;
    if (count > 0) {
      mistInst.instanceMatrix.clearUpdateRanges?.();
      mistInst.instanceMatrix.addUpdateRange?.(0, count * 16);
      mistInst.instanceMatrix.needsUpdate = true;
      mistMetaAttr.clearUpdateRanges?.();
      mistMetaAttr.addUpdateRange?.(0, count * 4);
      mistMetaAttr.needsUpdate = true;
    }
  }

  function uploadInstancedMeta(inst, metaAttr, count) {
    inst.count = count;
    inst.visible = count > 0;
    if (count <= 0) return;
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, count * 16);
    inst.instanceMatrix.needsUpdate = true;
    metaAttr.clearUpdateRanges?.();
    metaAttr.addUpdateRange?.(0, count * 4);
    metaAttr.needsUpdate = true;
  }

  function stepSplashPool(dt, renderScrollZ) {
    let colCount = 0;
    let ringCount = 0;
    let activeTotal = 0;
    for (let i = 0; i < MAX_SPLASH_SLOTS; i++) {
      const s = splashSlots[i];
      if (!s.active) continue;
      if (dt > 0) {
        s.age += dt;
      }
      s.z = s.z0 + (renderScrollZ - s.scrollZ0);
      if (s.age >= s.ringLife || s.z > 28) {
        s.active = false;
        continue;
      }
      activeTotal++;
      _posVec.set(s.x, s.y, s.z);
      _scaleVec.set(1, 1, 1);
      _dummyMat.compose(_posVec, _identQuat, _scaleVec);
      if (s.age < s.colLife) {
        splashColInst.setMatrixAt(colCount, _dummyMat);
        const off = colCount * 4;
        splashColMetaArr[off] = clamp(s.age / s.colLife, 0, 1);
        splashColMetaArr[off + 1] = s.widthScale;
        splashColMetaArr[off + 2] = s.heightScale;
        splashColMetaArr[off + 3] = s.seed;
        colCount++;
      }
      splashRingInst.setMatrixAt(ringCount, _dummyMat);
      const rOff = ringCount * 4;
      splashRingMetaArr[rOff] = clamp(s.age / s.ringLife, 0, 1);
      splashRingMetaArr[rOff + 1] = s.widthScale;
      splashRingMetaArr[rOff + 2] = s.seed;
      splashRingMetaArr[rOff + 3] = s.biome;
      ringCount++;
    }
    stats.splashActive = activeTotal;
    uploadInstancedMeta(splashColInst, splashColMetaAttr, colCount);
    uploadInstancedMeta(splashRingInst, splashRingMetaAttr, ringCount);
  }

  function computeWingTipWorld(arwing, parts, side, out) {
    out.x = resolveWingAnchorX(parts, side);
    resolveWingAnchorYZ(parts, side, out);
    _qShip.copy(arwing.attitudePivot.quaternion).multiply(arwing.rollSpinPivot.quaternion);
    return out.multiplyScalar(ARWING_SCALE).applyQuaternion(_qShip).add(arwing.shipRoot.position);
  }

  function evaluateSideContact(tip, waterY, scrollZ, state, activeOk, speedFactor) {
    const alt = Math.max(0, tip.y - waterY);
    if (!activeOk) return { alt, intensity: 0 };
    const overWater = getWaterSurfaceFactor(tip.x, tip.z - scrollZ, state.level || 1, state.jungleMix || 0);
    const intensity = clamp(computeSmoothProximity(alt) * overWater * speedFactor, 0, 1);
    return { alt, intensity };
  }

  const _enemyWakeCtx = {
    count: 0,
    sprayCap: 2,
    sprayEmitted: 0,
    waterY: 0,
    relSpeedZ: 34,
    renderScrollZ: 0,
    level: 1,
    biomeMix: 0,
    jungleMix: 0,
    simDt: 0,
  };

  function emitEnemySternSpray(ex, ez, halfSpan, intensity, ctx) {
    const side = nextRand() < 0.5 ? -1 : 1;
    const sc = clamp(halfSpan * 0.48, 0.65, 1.65);
    spawnMistPuff({
      x: ex + side * (halfSpan * 0.68 + nextRand() * 0.45),
      y: ctx.waterY + 0.16 + nextRand() * 0.22,
      z: ez + halfSpan * 0.55 + nextRand() * 1.4,
      vx: side * (3.2 + nextRand() * 4.0) * (0.7 + intensity * 0.4),
      vy: (1.6 + nextRand() * 1.8) * (0.55 + intensity * 0.5),
      vz: clamp(ctx.relSpeedZ * 0.44, 10, 26) + nextRand() * 5,
      scale0: (0.68 + nextRand() * 0.34) * sc,
      scale1: (1.65 + nextRand() * 0.85) * sc,
      life: 0.28 + nextRand() * 0.16,
      alphaMax: (0.34 + intensity * 0.2) * (0.85 + nextRand() * 0.15),
      gravity: 13.5,
      tint: ctx.biomeMix,
    });
  }

  function processEnemyWakeSlot(e, ctx) {
    if (e.dying || !e.mesh?.visible) return;
    const specKey = e.kind === 'wasp' ? (e.variant % 2 === 1 ? 'wasp_macaw' : 'wasp_toucan') : e.kind;
    const spec = ENEMY_WAKE_SPECS[specKey];
    if (!spec) return;
    const p = e.mesh.position;
    if (p.z < -195 || p.z > 20) return;
    const alt = Math.max(0, p.y - ctx.waterY);
    const prox = computeEnemyWakeProximity(spec, alt);
    if (prox <= 0.03) return;
    const zW = p.z - ctx.renderScrollZ;
    const overCenter = getWaterSurfaceFactor(p.x, zW, ctx.level, ctx.jungleMix);
    const overTail = ctx.level === 3 ? getWaterSurfaceFactor(p.x, zW + 6, ctx.level, ctx.jungleMix) : 1;
    const overWater = Math.min(overCenter, overTail);
    const intensity = clamp(prox * overWater, 0, 1);
    if (intensity <= 0.03) return;

    const sc = e.baseScale || 1;
    const halfSpan = spec.halfSpan * sc;
    const wakeLen = spec.length * (0.82 + 0.18 * sc);
    const vx = e.prevPos && e.currPos ? (e.currPos.x - e.prevPos.x) * 60 : 0;
    const yaw = clamp(-Math.atan2(vx, ctx.relSpeedZ), -0.42, 0.42);
    _posVec.set(p.x, ctx.waterY, p.z);
    _yawQuat.setFromAxisAngle(_upAxis, yaw);
    _scaleVec.set(1, 1, 1);
    _dummyMat.compose(_posVec, _yawQuat, _scaleVec);
    enemyWakeInst.setMatrixAt(ctx.count, _dummyMat);
    const off = ctx.count * 4;
    enemyWakeMetaArr[off] = intensity;
    enemyWakeMetaArr[off + 1] = halfSpan;
    enemyWakeMetaArr[off + 2] = wakeLen;
    enemyWakeMetaArr[off + 3] = ctx.biomeMix;
    ctx.count++;

    if (ctx.simDt > 0 && intensity > 0.22 && p.z > -125 && ctx.sprayEmitted < ctx.sprayCap) {
      enemySprayAccum += spec.spray * intensity * ctx.simDt;
      if (enemySprayAccum >= 1) {
        enemySprayAccum -= 1;
        ctx.sprayEmitted++;
        emitEnemySternSpray(p.x, p.z, halfSpan, intensity, ctx);
      }
    }
  }

  function stepEnemyWakes(arenas, state, waterY, forwardSpeed, renderScrollZ, simDt) {
    const pools = arenas?.enemyPoolList;
    if (!pools || pools.length === 0) {
      stats.enemyWakeActive = 0;
      uploadInstancedMeta(enemyWakeInst, enemyWakeMetaAttr, 0);
      return;
    }
    const isLowPreset = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
    const ctx = _enemyWakeCtx;
    ctx.count = 0;
    ctx.sprayCap = isLowPreset ? 1 : 2;
    ctx.sprayEmitted = 0;
    ctx.waterY = waterY;
    ctx.relSpeedZ = Math.max(18, forwardSpeed > 4 ? forwardSpeed - 34 : 32);
    ctx.renderScrollZ = renderScrollZ;
    ctx.level = state.level || 1;
    ctx.biomeMix = state.biomeMix || 0;
    ctx.jungleMix = state.jungleMix || 0;
    ctx.simDt = simDt;

    for (let pi = 0; pi < pools.length && ctx.count < MAX_ENEMY_WAKES; pi++) {
      const pool = pools[pi];
      for (let i = 0; i < pool.activeCount && ctx.count < MAX_ENEMY_WAKES; i++) {
        processEnemyWakeSlot(pool.slots[pool.activeIndices[i]], ctx);
      }
    }
    if (ctx.count === 0) enemySprayAccum = 0;
    else if (enemySprayAccum > 2) enemySprayAccum = 2;
    stats.enemyWakeActive = ctx.count;
    uploadInstancedMeta(enemyWakeInst, enemyWakeMetaAttr, ctx.count);
  }

  function update({ dt = 0, state, arwing, arenas = null, renderScrollZ = 0 }) {
    if (!state || !arwing?.shipRoot) return;
    const caps = state.fsm
      ? getStateCaps(state.fsm.current)
      : { shipVisible: true, simFrozen: false, ended: false };
    const level = state.level || 1;
    if (lastLevel !== -1) {
      const dz = renderScrollZ - lastScrollZ;
      if (level !== lastLevel || Math.abs(dz) > 60) reset();
    }
    lastLevel = level;
    lastScrollZ = renderScrollZ;

    const waterY = state.plateauY || 0;
    const simDt = caps.simFrozen ? 0 : Math.min(Math.max(dt, 0), 0.05);
    const activeOk = Boolean(caps.shipVisible && !caps.ended && arwing.shipRoot.visible);
    const forwardSpeed = caps.phase === 2 ? 0 : Math.max(0, state.worldSpeed ?? 72);
    const speedProf = computeWakeSpeedProfile(forwardSpeed);
    const parts = state.shipDamage?.parts || null;
    splashBiomeUniform.value = state.biomeMix || 0;

    computeWingTipWorld(arwing, parts, -1, _tipL);
    computeWingTipWorld(arwing, parts, 1, _tipR);
    const cL = evaluateSideContact(_tipL, waterY, renderScrollZ, state, activeOk, speedProf.intensity);
    const cR = evaluateSideContact(_tipR, waterY, renderScrollZ, state, activeOk, speedProf.intensity);

    wakeUniforms.uOriginL.value.set(_tipL.x, waterY, _tipL.z);
    wakeUniforms.uOriginR.value.set(_tipR.x, waterY, _tipR.z);
    wakeUniforms.uIntensityL.value = cL.intensity;
    wakeUniforms.uIntensityR.value = cR.intensity;
    wakeUniforms.uSpeedWidth.value = speedProf.widthMul;
    wakeUniforms.uSpeedHeight.value = speedProf.heightMul;
    wakeUniforms.uSpeedLength.value = speedProf.lengthMul;
    wakeMesh.visible = cL.intensity > 0.015 || cR.intensity > 0.015;

    if (simDt > 0 && activeOk) {
      const bMix = state.biomeMix || 0;
      emitAccumL = emitWingSpray(-1, _tipL, cL.intensity, waterY, forwardSpeed, speedProf, bMix, simDt);
      emitAccumR = emitWingSpray(1, _tipR, cR.intensity, waterY, forwardSpeed, speedProf, bMix, simDt);
    }
    stepEnemyWakes(arenas, state, waterY, forwardSpeed, renderScrollZ, simDt);
    stepSplashPool(simDt, renderScrollZ);
    stepMistPool(simDt, waterY);

    stats.intensityL = Math.round(cL.intensity * 1000) / 1000;
    stats.intensityR = Math.round(cR.intensity * 1000) / 1000;
    stats.speedRatio = Math.round(speedProf.ratio * 1000) / 1000;
    stats.wakeWidthMul = Math.round(speedProf.widthMul * 1000) / 1000;
    stats.wakeHeightMul = Math.round(speedProf.heightMul * 1000) / 1000;
    stats.altL = Math.round(cL.alt * 100) / 100;
    stats.altR = Math.round(cR.alt * 100) / 100;
    stats.tipL[0] = Math.round(_tipL.x * 100) / 100;
    stats.tipL[1] = Math.round(_tipL.y * 100) / 100;
    stats.tipL[2] = Math.round(_tipL.z * 100) / 100;
    stats.tipR[0] = Math.round(_tipR.x * 100) / 100;
    stats.tipR[1] = Math.round(_tipR.y * 100) / 100;
    stats.tipR[2] = Math.round(_tipR.z * 100) / 100;
    stats.wakeVisible = wakeMesh.visible;
  }

  return {
    wakeMesh,
    enemyWakeInst,
    mistInst,
    splashColInst,
    splashRingInst,
    compileTargets: [wakeMesh, enemyWakeInst, mistInst, splashColInst, splashRingInst],
    update,
    spawnMistPuff,
    spawnSplash,
    reset,
    getStats: () => ({
      ...stats,
      tipL: [...stats.tipL],
      tipR: [...stats.tipR],
    }),
  };
}
