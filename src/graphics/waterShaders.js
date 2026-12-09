import * as THREE from 'three';
import { WATER_SWELL_SPEC } from '../core/waterSurface.js';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveWaterShadowStrength } from '../core/cloudBudgets.js';
import {
  STATIC_SHADOW_FRAG_PARS,
  SHARED_STATIC_SHADOW_UNIFORMS,
  bindStaticShadowUniforms,
} from './staticShadows.js';

/**
 * Shared runtime uniforms for all animated water collars, swells, and surface-craft wake ribbons.
 * Synced once per render frame by `syncWaterShaderUniforms` (zero heap allocations).
 */
export const SHARED_WATER_UNIFORMS = {
  uTime: { value: 0 },
  uScrollZ: { value: 0 },
  uSwellTime: { value: 0 },
  uSwellHeight: { value: 1.0 },
  uSwellFoam: { value: 1.0 },
  uWaterShadowStrength: { value: OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault },
  uBiomeMix: { value: 0 },
  uJungleMix: { value: 0 },
  uFogColor: { value: new THREE.Color(0x98a6be) },
  uFogNear: { value: 95 },
  uFogFar: { value: 315 },
};

/** Synchronizes user-tunable water swell height, crest whitecap (0..2), and global water-shadow multiplier (0..1). */
export function syncWaterSwellSettings(settings = null) {
  const rawH = Number(settings?.waterSwellHeight);
  const rawF = Number(settings?.waterSwellFoam);
  SHARED_WATER_UNIFORMS.uSwellHeight.value = Number.isFinite(rawH) ? Math.max(0, Math.min(2.0, rawH)) : 1.0;
  SHARED_WATER_UNIFORMS.uSwellFoam.value = Number.isFinite(rawF) ? Math.max(0, Math.min(2.0, rawF)) : 1.0;
  SHARED_WATER_UNIFORMS.uWaterShadowStrength.value = resolveWaterShadowStrength(settings);
}

/**
 * Exact common period multiple of the 4 Gerstner angular speeds (`37, 47, 65, 79 * 0.05 rad/s` ->
 * base period `40 * PI` s), preventing any surface phase jump on float32 wrap (~2h47 at 1x speed).
 */
export const WATER_SWELL_TIME_WRAP = 40 * Math.PI * 80;

/**
 * Integrates smooth phase-continuous swell time (`dt * speedMul`), preventing phase jumps when
 * dragging the `WAVE SPEED` slider live and wrapping cleanly at an exact common wave period.
 */
export function advanceWaterSwellTime(dt, speedOrSettings = 1.0) {
  const rawSpd =
    speedOrSettings && typeof speedOrSettings === 'object' ? speedOrSettings.waterSwellSpeed : speedOrSettings;
  const spd = Number.isFinite(Number(rawSpd)) ? Math.max(0, Math.min(2.0, Number(rawSpd))) : 1.0;
  const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
  const next = SHARED_WATER_UNIFORMS.uSwellTime.value + safeDt * spd;
  SHARED_WATER_UNIFORMS.uSwellTime.value = next >= WATER_SWELL_TIME_WRAP ? next % WATER_SWELL_TIME_WRAP : next;
  return SHARED_WATER_UNIFORMS.uSwellTime.value;
}

/** Synchronizes shared water shader time, scroll offset, biome blend, and linear fog parameters each frame. */
export function syncWaterShaderUniforms(time, scrollZ, fog = null, biomeMix = null, jungleMix = null) {
  SHARED_WATER_UNIFORMS.uTime.value = time;
  SHARED_WATER_UNIFORMS.uScrollZ.value = scrollZ;
  if (biomeMix !== null && biomeMix !== undefined) SHARED_WATER_UNIFORMS.uBiomeMix.value = biomeMix;
  if (jungleMix !== null && jungleMix !== undefined) SHARED_WATER_UNIFORMS.uJungleMix.value = jungleMix;
  if (fog) {
    SHARED_WATER_UNIFORMS.uFogColor.value.copy(fog.color);
    SHARED_WATER_UNIFORMS.uFogNear.value = fog.near ?? 95;
    SHARED_WATER_UNIFORMS.uFogFar.value = fog.far ?? 315;
  }
}

function buildWaterSwellGlslChunk() {
  const waveLines = WATER_SWELL_SPEC.waves
    .map(
      (w, idx) => `
    {
      const vec2 d = vec2(${w.dx.toFixed(4)}, ${w.dz.toFixed(4)});
      const float k = ${w.k.toFixed(4)};
      const float spd = ${w.speed.toFixed(4)};
      float amp = mix(${w.amp1.toFixed(4)}, ${w.amp2.toFixed(4)}, bMix) * fade;
      float scrollPh = mod(k * d.y * scrollZ, 6.2831853);
      float timePh = mod(spd * swellT, 6.2831853);
      float ph = k * (d.x * wx + d.y * wzLocal) - scrollPh - timePh;
      float s = sin(ph);
      float c = cos(ph);
      float hAmp = amp * ${w.horizRatio.toFixed(4)};
      res.offset.x += d.x * hAmp * c;
      res.offset.y += amp * s;
      res.offset.z += d.y * hAmp * c;
      float ka = k * amp;
      res.slope += d * (ka * c);
      crestRaw += s * ka * ${(idx >= 2 ? 1.0 : 0.25).toFixed(2)};
    } // wave ${idx}`
    )
    .join('\n');

  const heightLines = WATER_SWELL_SPEC.waves
    .map(
      (w) => `
    {
      const vec2 d = vec2(${w.dx.toFixed(4)}, ${w.dz.toFixed(4)});
      const float k = ${w.k.toFixed(4)};
      const float spd = ${w.speed.toFixed(4)};
      float amp = mix(${w.amp1.toFixed(4)}, ${w.amp2.toFixed(4)}, bMix) * fade;
      float scrollPh = mod(k * d.y * scrollZ, 6.2831853);
      float timePh = mod(spd * swellT, 6.2831853);
      float ph = k * (d.x * wx + d.y * wzLocal) - scrollPh - timePh;
      h += amp * sin(ph);
    }`
    )
    .join('\n');

  return `
struct WaterSwellSample {
  vec3 offset;
  vec2 slope;
  float crest;
};

float evalWaterSwellFade(float wx, float wzLocal, float jungleMix) {
  float jMask = clamp(1.0 - jungleMix, 0.0, 1.0);
  if (jMask <= 0.0001) return 0.0;
  float dist = length(vec2(wx, wzLocal - (${WATER_SWELL_SPEC.focusZ.toFixed(1)})));
  float distFade = 1.0 - smoothstep(${WATER_SWELL_SPEC.fadeStartMeters.toFixed(1)}, ${WATER_SWELL_SPEC.fadeEndMeters.toFixed(1)}, dist);
  return jMask * distFade;
}

WaterSwellSample evalWaterSwell(float wx, float wzLocal, float scrollZ, float swellT, float biomeMix, float jungleMix, float heightScale) {
  WaterSwellSample res;
  res.offset = vec3(0.0);
  res.slope = vec2(0.0);
  res.crest = 0.0;
  float fade = evalWaterSwellFade(wx, wzLocal, jungleMix) * max(heightScale, 0.0);
  if (fade <= 0.0001) return res;
  float bMix = clamp(biomeMix, 0.0, 1.0);
  float crestRaw = 0.0;
${waveLines}
  res.crest = clamp((crestRaw / ${WATER_SWELL_SPEC.crestNorm.toFixed(4)} - 0.18) / 0.62, 0.0, 1.0);
  return res;
}

float evalWaterSwellHeight(float wx, float wzLocal, float scrollZ, float swellT, float biomeMix, float jungleMix, float heightScale) {
  float fade = evalWaterSwellFade(wx, wzLocal, jungleMix) * max(heightScale, 0.0);
  if (fade <= 0.0001) return 0.0;
  float bMix = clamp(biomeMix, 0.0, 1.0);
  float h = 0.0;
${heightLines}
  return h;
}
`;
}

/** Shared GLSL Gerstner swell evaluator generated directly from `WATER_SWELL_SPEC` SSOT. */
export const WATER_SWELL_GLSL = buildWaterSwellGlslChunk();

/**
 * Builds an XY-plane annular collar geometry (drop-in replacement for `THREE.RingGeometry`)
 * with polar UVs: `u` wraps seamlessly around the perimeter scaled by radius for constant foam
 * texel density, and `v` runs `0.0` (inner obstacle waterline) -> `1.0` (outer deep water).
 */
export function createRadialCollarGeometry(innerR, outerR, radialSegs = 20, ringSegs = 2) {
  const segR = Math.max(8, radialSegs | 0);
  const segT = Math.max(1, ringSegs | 0);
  const vertCount = (segR + 1) * (segT + 1);
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const uTiles = Math.max(2, Math.round(innerR * 0.65));

  let vi = 0;
  for (let ir = 0; ir <= segT; ir++) {
    const v = ir / segT;
    const rad = innerR + (outerR - innerR) * v;
    for (let ia = 0; ia <= segR; ia++) {
      const aFrac = ia / segR;
      const ang = aFrac * Math.PI * 2;
      positions[vi * 3] = Math.cos(ang) * rad;
      positions[vi * 3 + 1] = Math.sin(ang) * rad;
      positions[vi * 3 + 2] = 0;
      normals[vi * 3 + 2] = 1;
      uvs[vi * 2] = aFrac * uTiles;
      uvs[vi * 2 + 1] = v;
      vi++;
    }
  }

  const indices = [];
  const stride = segR + 1;
  for (let ir = 0; ir < segT; ir++) {
    for (let ia = 0; ia < segR; ia++) {
      const a = ir * stride + ia;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

const COLLAR_VERT = `
  uniform float uScrollZ;
  uniform float uSwellTime;
  uniform float uSwellHeight;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  varying float vDownstreamBias;
  ${WATER_SWELL_GLSL}
  void main() {
    vUv = uv;
    vec4 localPos = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      vec4 worldPos = modelMatrix * instanceMatrix * localPos;
      vec3 centerPos = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    #else
      vec4 worldPos = modelMatrix * localPos;
      vec3 centerPos = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    #endif
    // Pin every collar vertex horizontally onto its live wave surface (0m + swell, or 14m S3 plateau)
    // so bobbing rafts, pirogues, physics-tilted obstacles, and sinking bosses never Z-clip under crests.
    float waterLevelY = centerPos.y > 7.0 ? 14.0 : 0.0;
    float swellY = waterLevelY < 7.0
      ? evalWaterSwellHeight(worldPos.x, worldPos.z, uScrollZ, uSwellTime, uBiomeMix, uJungleMix, uSwellHeight)
      : 0.0;
    worldPos.y = waterLevelY + swellY + 0.11;
    vWorldPos = worldPos.xyz;
    vec2 relXZ = worldPos.xz - centerPos.xz;
    float rLen = length(relXZ) + 1e-4;
    vDownstreamBias = clamp(relXZ.y / rLen, -1.0, 1.0);
    vec4 mvPos = viewMatrix * worldPos;
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const COLLAR_FRAG = `
  uniform float uTime;
  uniform float uScrollZ;
  uniform sampler2D uFoamTex;
  uniform vec3 uFoamColor;
  uniform vec3 uShallowColor;
  uniform float uSurgeSpeed;
  uniform float uCurrentStretch;
  uniform float uShallowStrength;
  uniform float uBaseOpacity;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  varying float vDownstreamBias;
  ${STATIC_SHADOW_FRAG_PARS}

  float horizonIgn(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  void main() {
    if (uStaticShadowDebugOpt.z < 0.5 && vHorizonDist > 240.0) {
      float hFade = 1.0 - smoothstep(240.0, 306.0, vHorizonDist);
      if (hFade <= horizonIgn(gl_FragCoord.xy)) discard;
    }

    float zWorld = vWorldPos.z - uScrollZ;
    vec2 wUv = vec2(vWorldPos.x * 0.072, zWorld * (0.072 - uCurrentStretch * 0.028) - uTime * (0.045 + uCurrentStretch * 0.14));
    vec4 fWorld = texture2D(uFoamTex, wUv);
    vec2 pUv = vec2(vUv.x * 0.55, vUv.y * 1.35 - uTime * uSurgeSpeed * 0.18);
    vec4 fPolar = texture2D(uFoamTex, pUv);

    float lace = mix(fWorld.r, fPolar.r, 0.45);
    float froth = mix(fWorld.g, fPolar.g, 0.50);
    float edgeJitter = (froth - 0.5) * 0.28 + (fWorld.b - 0.5) * 0.16;
    float downBoost = max(0.0, vDownstreamBias) * uCurrentStretch * 0.22;
    float rEff = clamp(vUv.y + edgeJitter - downBoost, 0.0, 1.25);

    // 1. Translucent shallow-water halo around obstacle base with softened inner contact ramp
    float outerFade = 1.0 - smoothstep(0.42, 0.98, rEff);
    float innerSoft = smoothstep(0.0, 0.16, vUv.y);
    float shallowMask = outerFade * (0.55 + 0.45 * fWorld.b) * uShallowStrength;

    // 2. Concentric animated breaking wave rings + lacy shoreline impact rim
    float wPhaseA = rEff * 11.5 - uTime * uSurgeSpeed + froth * 3.4;
    float wPhaseB = rEff * 18.0 - uTime * (uSurgeSpeed * 1.35) + 2.1 - lace * 2.8;
    float surgeWave = (pow(0.5 + 0.5 * sin(wPhaseA), 3.4) * 0.72 + pow(0.5 + 0.5 * sin(wPhaseB), 4.2) * 0.45);
    surgeWave *= (1.0 - smoothstep(0.18, 0.92, rEff)) * smoothstep(0.18, 0.76, lace * 0.78 + froth * 0.35);

    float shoreRim = (1.0 - smoothstep(0.02, 0.34 + downBoost * 0.5, rEff)) * (0.52 + 0.48 * smoothstep(0.15, 0.72, lace + froth * 0.35));
    float foamMask = clamp(shoreRim * 1.05 + surgeWave * 0.95, 0.0, 1.0);

    vec3 col = mix(uShallowColor, uFoamColor, smoothstep(0.12, 0.65, foamMask));
    // Subtle inner waterline ambient occlusion grounding obstacles into the water surface
    float waterlineAo = mix(0.62, 1.0, smoothstep(0.0, 0.28, vUv.y));
    col *= mix(waterlineAo, 1.0, foamMask * 0.52);
    float collarShadow = evalStaticShadowFactor(vWorldPos, vec3(0.0, 1.0, 0.0), vHorizonDist);
    col *= mix(0.55, 1.0, collarShadow);
    float alpha = clamp((shallowMask * 0.52 + foamMask * 0.92) * uBaseOpacity * (0.38 + 0.62 * innerSoft), 0.0, 0.94);
    if (alpha <= 0.008) discard;

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    col = mix(col, uFogColor, fogF);
    if (uStaticShadowParams.w > 0.5 || uStaticShadowDebugOpt.x > 0.5) {
      col = evalStaticShadowDebugColor(vWorldPos, collarShadow);
    } else if (uStaticShadowDebugOpt.w > 0.5) {
      col = evalWaterRoleDebugColor(col, collarShadow);
    }
    alpha *= (1.0 - fogF * 0.85);
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Animated breaking-wave & shallow-turquoise-halo obstacle collar ShaderMaterial.
 * Supports `InstancedMesh`, IGN horizon dissolve (240–306m), and linear fog matching `oceanMat`.
 */
export function createWaterCollarMaterial({
  foamTex,
  foamColor = 0xe8f7ff,
  shallowColor = 0x168d96,
  surgeSpeed = 2.6,
  currentStretch = 0.25,
  shallowStrength = 0.85,
  opacity = 0.92,
} = {}) {
  const uniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uBiomeMix: SHARED_WATER_UNIFORMS.uBiomeMix,
    uJungleMix: SHARED_WATER_UNIFORMS.uJungleMix,
    uFoamTex: { value: foamTex || null },
    uFoamColor: { value: new THREE.Color(foamColor) },
    uShallowColor: { value: new THREE.Color(shallowColor) },
    uSurgeSpeed: { value: surgeSpeed },
    uCurrentStretch: { value: currentStretch },
    uShallowStrength: { value: shallowStrength },
    uBaseOpacity: { value: opacity },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  };
  bindStaticShadowUniforms(uniforms);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms,
    vertexShader: COLLAR_VERT,
    fragmentShader: COLLAR_FRAG,
  });
  mat.customProgramCacheKey = () => 'water-collar-surf-v1';
  return mat;
}

const WAKE_VERT = `
  uniform float uScrollZ;
  uniform float uSwellTime;
  uniform float uSwellHeight;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  varying vec2 vUv;
  varying float vHorizonDist;
  ${WATER_SWELL_GLSL}
  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    if (worldPos.y < 7.0) {
      float swellY = evalWaterSwellHeight(worldPos.x, worldPos.z, uScrollZ, uSwellTime, uBiomeMix, uJungleMix, uSwellHeight);
      worldPos.y = max(worldPos.y, swellY + 0.10);
    }
    vec4 mvPos = viewMatrix * worldPos;
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const WAKE_FRAG = `
  uniform float uTime;
  uniform sampler2D uFoamTex;
  uniform vec3 uFoamColor;
  uniform vec3 uShallowColor;
  uniform float uOpacity;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform vec4 uStaticShadowDebugOpt;
  varying vec2 vUv;
  varying float vHorizonDist;

  float horizonIgn(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  void main() {
    if (uStaticShadowDebugOpt.z < 0.5 && vHorizonDist > 240.0) {
      float hFade = 1.0 - smoothstep(240.0, 306.0, vHorizonDist);
      if (hFade <= horizonIgn(gl_FragCoord.xy)) discard;
    }
    float across = sin(vUv.x * 3.1415926);
    float along = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.32, 1.0, vUv.y));
    vec2 fUv = vec2(vUv.x * 1.4, vUv.y * 2.4 + uTime * 2.4);
    vec4 f = texture2D(uFoamTex, fUv);
    float ridge = smoothstep(0.18, 0.78, f.r * 0.72 + f.g * 0.42);
    float crest = smoothstep(0.65, 1.0, across) * (1.0 - vUv.y * 0.65);
    float mask = clamp((ridge * 0.78 + crest * 0.55) * across * along, 0.0, 1.0);
    if (mask <= 0.015) discard;
    vec3 col = mix(uShallowColor, uFoamColor, smoothstep(0.18, 0.68, crest + ridge * 0.5));
    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    col = mix(col, uFogColor, fogF);
    gl_FragColor = vec4(col, mask * uOpacity * (1.0 - fogF * 0.85));
  }
`;

/**
 * Animated frothy hydrofoil wake ShaderMaterial for surface craft (`skimmer`, `crawler`, `piranha`).
 */
export function createWakeRibbonMaterial({
  foamTex,
  foamColor = 0xeaf8ff,
  shallowColor = 0x2299a8,
  opacity = 0.88,
} = {}) {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms: {
      uTime: SHARED_WATER_UNIFORMS.uTime,
      uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
      uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
      uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
      uBiomeMix: SHARED_WATER_UNIFORMS.uBiomeMix,
      uJungleMix: SHARED_WATER_UNIFORMS.uJungleMix,
      uFoamTex: { value: foamTex || null },
      uFoamColor: { value: new THREE.Color(foamColor) },
      uShallowColor: { value: new THREE.Color(shallowColor) },
      uOpacity: { value: opacity },
      uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
      uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
      uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
      uStaticShadowDebugOpt: SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt,
    },
    vertexShader: WAKE_VERT,
    fragmentShader: WAKE_FRAG,
  });
  mat.customProgramCacheKey = () => 'water-wake-ribbon-v1';
  return mat;
}
