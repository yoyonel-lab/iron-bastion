import * as THREE from 'three';
import {
  STATIC_SHADOW_FRAG_PARS,
  SHARED_STATIC_SHADOW_UNIFORMS,
  bindStaticShadowUniforms,
} from './staticShadows.js';

/**
 * Shared runtime uniforms for all animated water collars and surface-craft wake ribbons.
 * Synced once per render frame by `syncWaterShaderUniforms` (zero heap allocations).
 */
export const SHARED_WATER_UNIFORMS = {
  uTime: { value: 0 },
  uScrollZ: { value: 0 },
  uFogColor: { value: new THREE.Color(0x98a6be) },
  uFogNear: { value: 95 },
  uFogFar: { value: 315 },
};

/** Synchronizes shared water shader time, scroll offset, and linear fog parameters each frame. */
export function syncWaterShaderUniforms(time, scrollZ, fog = null) {
  SHARED_WATER_UNIFORMS.uTime.value = time;
  SHARED_WATER_UNIFORMS.uScrollZ.value = scrollZ;
  if (fog) {
    SHARED_WATER_UNIFORMS.uFogColor.value.copy(fog.color);
    SHARED_WATER_UNIFORMS.uFogNear.value = fog.near ?? 95;
    SHARED_WATER_UNIFORMS.uFogFar.value = fog.far ?? 315;
  }
}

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
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  varying float vDownstreamBias;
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
    // Pin every collar vertex horizontally onto its water plane (0m or 14m plateau) so bobbing/rolling
    // rafts, pirogues, physics-tilted obstacles, and sinking bosses never Z-clip linearly under water.
    float waterLevelY = centerPos.y > 7.0 ? 14.0 : 0.0;
    worldPos.y = waterLevelY + 0.09;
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
  varying vec2 vUv;
  varying float vHorizonDist;
  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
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
