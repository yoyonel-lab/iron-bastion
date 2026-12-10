import * as THREE from 'three';
import { clamp, SUN_DIR } from '../core/math.js';
import { resolvePyroBudget } from '../core/gpuBudgets.js';
import { tagGpuResource } from './gpuResourceManager.js';
import {
  PYRO_MAX_FLAMES,
  PYRO_MAX_SPARKS,
  PYRO_MAX_TRAIL_PUFFS,
  appendTrailPuffsToSort,
  createPyroContinuousState,
  emitSmokeTrailPuff,
  emitSparkBurst,
  pushContinuousFlame,
  resetPyroContinuousState,
  stepPyroContinuousState,
} from './pyroContinuous.js';

/** Circumscribed octagon radius (`1 / cos(pi/8)`): cuts ~21.5% fillrate overdraw vs square quad on TBDR mobile. */
export const PYRO_OCTAGON_RADIUS = 1.082392;
export const PYRO_MAX_LIGHTS = 2;

/** Explosion signature palettes (Lot Pyro-3C): kerosene fire, Nova cyan plasma, Boss S3 crimson plasma. */
export const PYRO_PALETTE = Object.freeze({
  KEROSENE: 0,
  NOVA_CYAN: 1,
  BOSS_CRIMSON: 2,
});

const PALETTE_COLORS = Object.freeze({
  core: [new THREE.Color(3.6, 2.2, 0.65), new THREE.Color(1.4, 3.2, 4.2), new THREE.Color(3.6, 0.9, 2.4)],
  shock: [new THREE.Color(3.2, 1.4, 0.35), new THREE.Color(0.55, 2.4, 3.8), new THREE.Color(3.1, 0.45, 1.85)],
  lightRgb: [
    [2.4, 0.85, 0.18],
    [0.45, 1.95, 2.85],
    [2.5, 0.35, 1.35],
  ],
});

/** Shared active blast-wave shock state for zero-extra-pass PostFX radial distortion (Nova Bomb & Boss death). */
export const SHARED_BLAST_WAVE_STATE = {
  active: false,
  x: 0,
  y: 0,
  z: 0,
  progress: 0,
  strength: 0,
};

/**
 * Shared global explosion dynamic light uniforms (Lot Pyro-3A, 0 Three.js PointLights, 0 GC).
 * Updated each frame by `syncPyroBatches` with the top-2 strongest active explosions and bound
 * into water (`environment.js`) and Arwing hull/canopy (`ArwingRig.js`) for live reflections.
 */
export const SHARED_EXPLO_LIGHT_UNIFORMS = {
  uExploLightPosRad: { value: [new THREE.Vector4(0, 0, 0, 0), new THREE.Vector4(0, 0, 0, 0)] },
  uExploLightCol: { value: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)] },
};

/** Extended-range top-2 explosion light uniforms dedicated to Arwing PBR hull & canopy reflections (0 GC). */
export const SHARED_SHIP_EXPLO_LIGHT_UNIFORMS = {
  uShipExploPosRad: { value: [new THREE.Vector4(0, 0, 0, 0), new THREE.Vector4(0, 0, 0, 0)] },
  uShipExploCol: { value: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)] },
};

/** Binds the 2 shared dynamic explosion light uniforms into any Three.js ShaderMaterial / onBeforeCompile. */
export function bindExploLightUniforms(uniforms) {
  if (!uniforms) return;
  uniforms.uExploLightPosRad = SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightPosRad;
  uniforms.uExploLightCol = SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightCol;
}

/** Binds the 2 shared Arwing hull/canopy explosion reflection uniforms (0 GC). */
export function bindShipExploLightUniforms(uniforms) {
  if (!uniforms) return;
  uniforms.uShipExploPosRad = SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploPosRad;
  uniforms.uShipExploCol = SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploCol;
}

/** PBR-aware GLSL fragment evaluator for top-2 dynamic pyro reflections on Arwing hull & clearcoat canopy (early-outs when idle). */
export const SHIP_EXPLO_LIGHT_FRAG_PARS = /* glsl */ `
uniform vec4 uShipExploPosRad[2];
uniform vec3 uShipExploCol[2];

vec3 evalShipExploPbrLight(vec3 worldPos, vec3 surfN, vec3 viewDir, vec3 albedo, float metalness, float roughness, float ao) {
  if (uShipExploPosRad[0].w <= 0.01) return vec3(0.0);
  vec3 acc = vec3(0.0);
  float r = clamp(roughness, 0.06, 1.0);
  float shininess = mix(96.0, 6.0, r * r);
  float specNorm = mix(1.55, 0.24, r);
  vec3 diffCol = albedo * (1.0 - metalness);
  vec3 specF0 = mix(vec3(0.04), albedo, metalness);
  for (int i = 0; i < 2; i++) {
    float rad = uShipExploPosRad[i].w;
    if (rad <= 0.01) break;
    vec3 toL = uShipExploPosRad[i].xyz - worldPos;
    float d2 = dot(toL, toL);
    float r2 = rad * rad;
    if (d2 >= r2) continue;
    float invD = inversesqrt(max(0.001, d2));
    float d = d2 * invD;
    vec3 L = toL * invD;
    float att = clamp(1.0 - d / rad, 0.0, 1.0);
    att *= att;
    float ndl = max(dot(surfN, L), 0.0);
    float wrapNdl = clamp((dot(surfN, L) + 0.18) / 1.18, 0.0, 1.0);
    if (wrapNdl <= 0.001) continue;
    vec3 H = normalize(L + viewDir);
    float nh = max(dot(surfN, H), 0.0);
    float vh = max(dot(viewDir, H), 0.0);
    float fPow = 1.0 - vh;
    float fPow2 = fPow * fPow;
    vec3 F = specF0 + (1.0 - specF0) * (fPow2 * fPow2 * fPow);
    float spec = pow(nh, shininess) * specNorm * ndl;
    acc += uShipExploCol[i] * att * (diffCol * (0.62 * ao * wrapNdl) + F * spec);
  }
  return acc;
}
`;

/** GLSL fragment snippet evaluating top-2 dynamic explosion light diffuse + water sheen (0-pow fast path, early-outs on dry land or idle). */
export const EXPLO_LIGHT_FRAG_PARS = /* glsl */ `
uniform vec4 uExploLightPosRad[2];
uniform vec3 uExploLightCol[2];

vec3 evalExploSurfaceLight(vec3 worldPos, vec3 surfN, vec3 viewDir, float landMask) {
  if (uExploLightPosRad[0].w <= 0.01 || landMask > 0.88) return vec3(0.0);
  vec3 acc = vec3(0.0);
  float waterWeight = 1.0 - landMask;
  for (int i = 0; i < 2; i++) {
    float rad = uExploLightPosRad[i].w;
    if (rad <= 0.01) break;
    vec3 toL = uExploLightPosRad[i].xyz - worldPos;
    float d2 = dot(toL, toL);
    float r2 = rad * rad;
    if (d2 >= r2) continue;
    float invD = inversesqrt(max(0.001, d2));
    float d = d2 * invD;
    vec3 L = toL * invD;
    float att = clamp(1.0 - d / rad, 0.0, 1.0);
    att *= att;
    float ndl = max(dot(surfN, L), 0.0);
    vec3 H = normalize(L + viewDir);
    float nh = max(dot(surfN, H), 0.0);
    float nh2 = nh * nh;
    float nh4 = nh2 * nh2;
    float spec = nh4 * nh4 * nh4 * waterWeight;
    acc += uExploLightCol[i] * att * (ndl * 0.28 + spec * 0.85);
  }
  return acc;
}
`;

/** Resolves fillrate, puff, spark, trail & flame budgets for the active graphics preset (SSOT `gpuBudgets.js`). */
export function resolvePyroQuality(presetName = 'HIGH') {
  return resolvePyroBudget(presetName);
}

const OCTAGON_RING = Object.freeze([
  [1.082392, 0.0],
  [0.765366, 0.765366],
  [0.0, 1.082392],
  [-0.765366, 0.765366],
  [-1.082392, 0.0],
  [-0.765366, -0.765366],
  [0.0, -1.082392],
  [0.765366, -0.765366],
]);

/** Deterministic integer hash in [0, 1) with strict periodic wrapping for seamless tileable textures. */
const _pyroHashLuts = [];

function getPyroHashLut(period) {
  let lut = _pyroHashLuts[period];
  if (lut) return lut;
  lut = new Float32Array(period * period);
  for (let y = 0; y < period; y++) {
    const row = y * period;
    const hy = y * 668265263;
    for (let x = 0; x < period; x++) {
      let h = (x * 374761393 + hy) ^ 0x5bf03635;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      lut[row + x] = ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    }
  }
  _pyroHashLuts[period] = lut;
  return lut;
}

function periodicValueNoise(u, v, period) {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const mask = period - 1;
  const x0 = ix & mask;
  const y0 = iy & mask;
  const x1 = (x0 + 1) & mask;
  const y1 = (y0 + 1) & mask;
  const lut = getPyroHashLut(period);
  const row0 = y0 * period;
  const row1 = y1 * period;
  const a = lut[row0 + x0];
  const b = lut[row0 + x1];
  const c = lut[row1 + x0];
  const d = lut[row1 + x1];
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function evalTileableFbm4(u, v) {
  return (
    0.5 * periodicValueNoise(u, v, 4) +
    0.26 * periodicValueNoise(u + 0.17, v + 0.31, 8) +
    0.15 * periodicValueNoise(u + 0.43, v + 0.11, 16) +
    0.09 * periodicValueNoise(u + 0.71, v + 0.59, 32)
  );
}

/**
 * Builds the 9-vertex circumscribed octagon billboard geometry (zero unused `normal` attribute).
 * Radius = 1.082392 so the inscribed unit circle (r = 1.0) touches every edge midpoint cleanly.
 */
export function createPyroOctagonGeometry() {
  const positions = new Float32Array(9 * 3);
  const uvs = new Float32Array(9 * 2);
  uvs[0] = 0.5;
  uvs[1] = 0.5;
  for (let i = 0; i < 8; i++) {
    const [x, y] = OCTAGON_RING[i];
    positions[(i + 1) * 3] = x;
    positions[(i + 1) * 3 + 1] = y;
    uvs[(i + 1) * 2] = x * 0.5 + 0.5;
    uvs[(i + 1) * 2 + 1] = y * 0.5 + 0.5;
  }
  const indices = [];
  for (let i = 0; i < 8; i++) {
    indices.push(0, i + 1, ((i + 1) % 8) + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return tagGpuResource(geo, { owner: 'pyroVfx', label: 'geo_pyro_octagon' });
}

const CUMULUS_LOBES = Object.freeze([
  [0.0, 0.0, 0.62 * 0.62, 1 / (0.62 * 0.62), 1.0],
  [0.24, 0.14, 0.44 * 0.44, 1 / (0.44 * 0.44), 0.82],
  [-0.26, 0.16, 0.42 * 0.42, 1 / (0.42 * 0.42), 0.8],
  [0.18, -0.22, 0.43 * 0.43, 1 / (0.43 * 0.43), 0.78],
  [-0.22, -0.18, 0.45 * 0.45, 1 / (0.45 * 0.45), 0.8],
  [0.05, 0.28, 0.36 * 0.36, 1 / (0.36 * 0.36), 0.72],
  [-0.08, -0.26, 0.38 * 0.38, 1 / (0.38 * 0.38), 0.7],
]);

/**
 * Generates a pure-white billowing multi-lobe cumulus sprite (`128x128` RGBA8, ~87 KB with mipmaps).
 * Strictly zero-alpha at the outer 4px border to prevent clamp-edge artifacts.
 */
export function createPyroCloudTexture(size = 128) {
  const data = new Uint8Array(size * size * 4);
  const invSize = 1 / size;
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5) * invSize;
    const py = ny * 2 - 1;
    const py2 = py * py;
    const fbmV = ny * 1.15 + 0.29;
    const rowOff = y * size * 4;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) * invSize;
      const px = nx * 2 - 1;
      const r2 = px * px + py2;
      const r = Math.sqrt(r2);
      let lobeDensity = 0;
      for (let l = 0; l < CUMULUS_LOBES.length; l++) {
        const lobe = CUMULUS_LOBES[l];
        const dx = px - lobe[0];
        const dy = py - lobe[1];
        const d2 = dx * dx + dy * dy;
        if (d2 < lobe[2]) {
          const s = 1 - d2 * lobe[3];
          const val = s * s * lobe[4];
          if (val > lobeDensity) lobeDensity = val;
        }
      }
      const fbm = evalTileableFbm4(nx * 1.15 + 0.13, fbmV);
      const borderFade = clamp((0.92 - r) / 0.32, 0, 1);
      const borderSmooth = borderFade * borderFade * (3 - 2 * borderFade);
      const radialSoft = Math.max(0, 1 - r2 * 1.15);
      const alpha = clamp(
        (lobeDensity * (0.55 + fbm * 0.58) + radialSoft * (0.38 + fbm * 0.25)) * borderSmooth,
        0,
        1
      );
      const shade = Math.round(clamp(0.84 + fbm * 0.16, 0.82, 1.0) * 255);
      const idx = rowOff + x * 4;
      data[idx] = shade;
      data[idx + 1] = shade;
      data[idx + 2] = shade;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tagGpuResource(tex, { owner: 'pyroVfx', label: 'tex_pyro_cloud' });
}

/**
 * Generates a 100% seamless tileable 2D divergence-free curl-noise flowmap (`128x128` RG8, ~44 KB).
 * Analytical curl `(dPsi/dy, -dPsi/dx)` avoids any UV wrap discontinuity seams across rotated sprites.
 */
export function createPyroFlowTexture(size = 128) {
  const data = new Uint8Array(size * size * 2);
  const eps = 1 / size;
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const pUp = periodicValueNoise(u, v + eps, 4) * 0.65 + periodicValueNoise(u + 0.3, v + eps + 0.2, 8) * 0.35;
      const pDn = periodicValueNoise(u, v - eps, 4) * 0.65 + periodicValueNoise(u + 0.3, v - eps + 0.2, 8) * 0.35;
      const pRt = periodicValueNoise(u + eps, v, 4) * 0.65 + periodicValueNoise(u + eps + 0.3, v + 0.2, 8) * 0.35;
      const pLt = periodicValueNoise(u - eps, v, 4) * 0.65 + periodicValueNoise(u - eps + 0.3, v + 0.2, 8) * 0.35;
      const curlX = clamp(((pUp - pDn) / (2 * eps)) * 0.22, -1, 1);
      const curlY = clamp((-(pRt - pLt) / (2 * eps)) * 0.22, -1, 1);
      const idx = (y * size + x) * 2;
      data[idx] = Math.round((curlX * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((curlY * 0.5 + 0.5) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tagGpuResource(tex, { owner: 'pyroVfx', label: 'tex_pyro_flow' });
}

/**
 * Generates a dedicated 1-byte `R8` (`RedFormat`) tileable 4-octave isotropic FBM dissolve map (`128x128`, ~22 KB).
 * Kept strictly separate from `pyroFlowTex` so Early Discard rejects 60-75% of eroded fragments reading only 1 byte.
 */
export function createPyroNoiseR8Texture(size = 128) {
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const n = evalTileableFbm4(u, v);
      const stretched = clamp((n - 0.18) / 0.64, 0, 1);
      data[y * size + x] = Math.round(stretched * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tagGpuResource(tex, { owner: 'pyroVfx', label: 'tex_pyro_noise_r8' });
}

/** Builds the 3 dedicated Lot Pyro-1 procedural textures (~153 KB total VRAM). */
export function createPyroTextures(size = 128) {
  return {
    cloudTex: createPyroCloudTexture(size),
    flowTex: createPyroFlowTexture(size),
    noiseTex: createPyroNoiseR8Texture(size),
  };
}

/**
 * Single unified WebGL2 program shared across Flash (`uPassMode=1`), Shockwave (`uPassMode=2`),
 * and Option-A PBR Volumetric Clouds (`uPassMode=0`) so Lot Pyro-1 adds +0 shader programs.
 */
const PYRO_UNIFIED_VERT = /* glsl */ `
attribute vec3 aCenter;
attribute vec4 aMeta;
attribute vec4 aStyle;

uniform float uPassMode;
uniform vec4 uLightPosRad[2];
uniform vec3 uLightCol[2];
uniform float uWrapRelief;

varying vec2 vUV;
varying vec2 vNormOffset;
varying vec4 vMeta;
varying vec4 vStyle;
varying vec3 vScatteredLight;
varying vec3 vCamRight;
varying vec3 vCamUp;
varying vec3 vCamFwd;
varying float vWorldY;

void main() {
  float size = aMeta.x;
  float rot = uPassMode < 0.5 ? aMeta.z : 0.0;
  bool dead = false;
  if (uPassMode < 0.5) {
    dead = size <= 0.001 || aStyle.x <= 0.002 || aMeta.y >= 1.0;
  } else if (uPassMode < 2.5) {
    dead = size <= 0.001 || aMeta.z <= 0.002;
  } else if (uPassMode < 3.5) {
    dead = size <= 0.001 || aMeta.y >= 1.0;
  } else {
    dead = size <= 0.001 || aMeta.y <= 0.001 || aMeta.w <= 0.002;
  }
  if (dead) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vUV = uv;
  vMeta = aMeta;
  vStyle = aStyle;

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 camFwd   = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  vCamRight = camRight;
  vCamUp = camUp;
  vCamFwd = camFwd;

  vec3 worldPos;
  vec2 rotPos = position.xy;
  if (uPassMode >= 3.5) {
    // Pass 4: Procedural multi-tongue flame anchored at base (y in [0..height])
    float hNorm = clamp((position.y / 1.082392) * 0.5 + 0.5, 0.0, 1.0);
    worldPos =
      aCenter +
      camRight * (position.x * aMeta.x) +
      vec3(aStyle.x * hNorm * hNorm, hNorm * aMeta.y, aStyle.y * hNorm * hNorm);
    vNormOffset = vec2(position.x, hNorm);
  } else if (uPassMode >= 2.5) {
    // Pass 3: Velocity-stretched spark / ember streak oriented along projected 3D velocity
    vec2 sv = vec2(dot(aStyle.xyz, camRight), dot(aStyle.xyz, camUp));
    float svLen = length(sv);
    vec2 dir = svLen > 0.01 ? sv / svLen : vec2(0.0, 1.0);
    vec2 perp = vec2(-dir.y, dir.x);
    float dynLen = aMeta.x * (0.45 + clamp(svLen * 0.055, 0.0, 2.2));
    vec2 stretched = dir * (position.x * dynLen) + perp * (position.y * aMeta.z);
    worldPos = aCenter + camRight * stretched.x + camUp * stretched.y;
    vNormOffset = position.xy;
  } else {
    if (uPassMode < 0.5) {
      float s = sin(rot);
      float c = cos(rot);
      rotPos = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
    }
    vNormOffset = rotPos;
    worldPos = aCenter + (camRight * rotPos.x + camUp * rotPos.y) * size;
  }
  vWorldY = worldPos.y;

  vec3 scattered = vec3(0.0);
  if (uPassMode < 0.5 && uLightPosRad[0].w > 0.01) {
    vec3 puffN = normalize(camRight * rotPos.x + camUp * rotPos.y + camFwd * 0.55);
    for (int i = 0; i < 2; i++) {
      float lRad = uLightPosRad[i].w;
      if (lRad > 0.01) {
        vec3 toL = uLightPosRad[i].xyz - worldPos;
        float distSq = dot(toL, toL);
        if (distSq < lRad * lRad) {
          float invDist = inversesqrt(max(0.0001, distSq));
          float dist = distSq * invDist;
          float atten = clamp(1.0 - dist / lRad, 0.0, 1.0);
          atten = atten * atten;
          float ndl = dot(puffN, toL * invDist);
          float wrap = clamp(ndl * uWrapRelief + (1.0 - uWrapRelief), 0.25, 1.0);
          scattered += uLightCol[i] * (atten * wrap * (1.0 + 0.35 * atten));
        }
      }
    }
  }
  vScatteredLight = scattered;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const PYRO_UNIFIED_FRAG = /* glsl */ `
uniform float uPassMode;
uniform sampler2D uSmokeTex;
uniform sampler2D uFlowMap;
uniform sampler2D uNoiseTex;
uniform vec3 uSunDir;
uniform float uWaterY;
uniform float uFlowDistortion;
uniform float uFlowSpeed;
uniform float uFlowSinglePhase;
uniform float uWrapRelief;
uniform vec3 uSmokeTint;
uniform float uSmokeOpacity;

varying vec2 vUV;
varying vec2 vNormOffset;
varying vec4 vMeta;
varying vec4 vStyle;
varying vec3 vScatteredLight;
varying vec3 vCamRight;
varying vec3 vCamUp;
varying vec3 vCamFwd;
varying float vWorldY;

vec3 blackbody(float t) {
  vec3 c0 = vec3(0.055, 0.052, 0.056);
  vec3 c1 = vec3(0.55, 0.08, 0.015);
  vec3 c2 = vec3(1.85, 0.40, 0.04);
  vec3 c3 = vec3(3.05, 1.48, 0.26);
  vec3 c4 = vec3(4.0, 3.2, 2.0);
  vec3 col = mix(c0, c1, smoothstep(0.06, 0.26, t));
  col = mix(col, c2, smoothstep(0.24, 0.52, t));
  col = mix(col, c3, smoothstep(0.50, 0.78, t));
  col = mix(col, c4, smoothstep(0.76, 1.00, t));
  return col;
}

vec3 evalPyroPalette(float t, float modeFlag) {
  if (modeFlag < 1.5) return blackbody(t);
  if (modeFlag < 2.5) {
    // Plasma Cyan-White (Nova Bomb)
    vec3 c0 = vec3(0.08, 0.12, 0.18);
    vec3 c1 = vec3(0.08, 0.45, 1.05);
    vec3 c2 = vec3(0.32, 1.65, 2.85);
    vec3 c3 = vec3(2.2, 3.5, 4.2);
    vec3 col = mix(c0, c1, smoothstep(0.08, 0.34, t));
    col = mix(col, c2, smoothstep(0.30, 0.68, t));
    return mix(col, c3, smoothstep(0.64, 1.00, t));
  }
  // Plasma Crimson-Magenta (Boss S3 Mecha Boa)
  vec3 c0 = vec3(0.11, 0.06, 0.10);
  vec3 c1 = vec3(0.72, 0.08, 0.30);
  vec3 c2 = vec3(2.25, 0.24, 0.85);
  vec3 c3 = vec3(3.6, 1.85, 2.75);
  vec3 col = mix(c0, c1, smoothstep(0.08, 0.34, t));
  col = mix(col, c2, smoothstep(0.30, 0.68, t));
  return mix(col, c3, smoothstep(0.64, 1.00, t));
}

void main() {
  // Pass 4: Procedural Multi-Tongue Flame (Additive, anchored bottom -> top, 0 extra shader program)
  if (uPassMode >= 3.5) {
    float x = vNormOffset.x;
    float h = vNormOffset.y;
    if (h <= 0.01 || h >= 0.99 || abs(x) >= 1.0) discard;
    float phase = vMeta.z;
    vec2 fUV = vec2(x * 0.45 + 0.5, h * 0.78 - phase * 1.55);
    float n1 = texture2D(uNoiseTex, fUV).r;
    float n2 = texture2D(uNoiseTex, fUV * 2.15 + vec2(0.37, -phase * 1.1)).r;
    vec2 curl = texture2D(uFlowMap, vec2(x * 0.38 + 0.5, h * 0.72 - phase * 1.05)).rg * 2.0 - 1.0;
    float swayX = x + curl.x * (0.46 * h + 0.08) + sin(h * 7.5 - phase * 6.5) * 0.12 * h;
    float widthAtH = max(0.14, mix(0.76, 0.18, pow(h, 0.72)) * (0.78 + n1 * 0.48));
    float dAxis = abs(swayX) / widthAtH;
    float tongues = (1.0 - dAxis) + (n1 * 0.52 + n2 * 0.48 - 0.52) * mix(0.32, 0.95, h);
    float mask = smoothstep(0.05, 0.48, tongues) * smoothstep(0.0, 0.16, h) * smoothstep(1.0, 0.38, h);
    if (mask <= 0.008) discard;
    float coreHeat = clamp((1.0 - h * 0.82) * 0.58 + (1.0 - dAxis) * 0.36 + n2 * 0.16, 0.0, 1.0) * vStyle.z;
    vec3 col = mix(vec3(0.95, 0.13, 0.015), vec3(1.95, 0.52, 0.05), smoothstep(0.18, 0.58, coreHeat));
    col = mix(col, vec3(2.45, 1.62, 0.34), smoothstep(0.62, 0.96, coreHeat));
    float alpha = clamp(mask * vStyle.w * vMeta.w, 0.0, 1.0);
    gl_FragColor = vec4(col * alpha, alpha);
    return;
  }

  float distSq = dot(vNormOffset, vNormOffset);
  if (distSq >= 1.0) discard;

  // Pass 3: Velocity-Stretched Sparks / Hot Embers & Cold Steel Ricochets (Additive)
  if (uPassMode >= 2.5) {
    if (distSq >= 0.92) discard;
    float radialDist = sqrt(distSq);
    float along = vNormOffset.x;
    float across = vNormOffset.y;
    float core = exp(-(across * across) * 9.0) * exp(-(along * along) * 2.8) * smoothstep(1.0, 0.52, radialDist);
    float fade = core * (1.0 - smoothstep(0.55, 1.0, vMeta.y));
    if (fade <= 0.004) discard;
    vec3 sparkCol = vMeta.w > 0.5
      ? mix(vec3(0.65, 1.3, 2.5), vec3(2.9, 3.3, 4.0), core)
      : blackbody(clamp((1.0 - vMeta.y * 0.82) * (0.52 + core * 0.65), 0.18, 1.0));
    gl_FragColor = vec4(sparkCol * fade, clamp(fade, 0.0, 1.0));
    return;
  }

  // Pass 1: Incandescent plasma flash billboard (Additive)
  if (uPassMode > 0.5 && uPassMode < 1.5) {
    if (distSq >= 0.85) discard;
    float radialDist = sqrt(distSq);
    float core = exp(-distSq * 10.5);
    float halo = exp(-radialDist * 4.2) * 0.36;
    float energy = (core + halo) * smoothstep(0.92, 0.65, radialDist) * vMeta.z;
    if (energy <= 0.003) discard;
    vec3 hotCore = mix(vStyle.rgb, vec3(3.6, 3.0, 2.1), clamp(core * 0.85, 0.0, 1.0));
    gl_FragColor = vec4(hotCore * energy, clamp(energy, 0.0, 1.0));
    return;
  }

  // Pass 2: Thin Gaussian expanding shockwave ring (Additive)
  if (uPassMode >= 1.5) {
    float radialDist = sqrt(distSq);
    float sAge = clamp(vMeta.y, 0.0, 1.0);
    float targetR = mix(0.24, 0.94, pow(sAge, 0.58));
    float width = mix(0.085, 0.022, sAge);
    float dRing = abs(radialDist - targetR);
    if (dRing > width * 2.6) discard;
    float normR = dRing / width;
    float ring = exp(-(normR * normR));
    float fade = ring * vMeta.z * smoothstep(1.0, 0.86, radialDist);
    if (fade <= 0.003) discard;
    gl_FragColor = vec4(vStyle.rgb * fade, clamp(fade, 0.0, 1.0));
    return;
  }

  // Pass 0: Volumetric PBR Cloud / Blackbody Fire / Cold Steel Ricochet Sparks
  float age = vMeta.y;
  float heatBase = vMeta.w;
  float alphaMul = vStyle.x;
  float erosionScale = vStyle.y;
  float seedOff = vStyle.z;
  float modeFlag = vStyle.w;

  if (modeFlag > 0.5 && modeFlag < 1.5) {
    float radialDist = sqrt(distSq);
    float sparkCore = exp(-distSq * 6.5) * smoothstep(1.0, 0.55, radialDist);
    float sparkAlpha = sparkCore * alphaMul * (1.0 - age);
    if (sparkAlpha <= 0.005) discard;
    vec3 steelCol = mix(vec3(0.75, 1.35, 2.2), vec3(2.8, 3.2, 4.0), sparkCore);
    gl_FragColor = vec4(steelCol, clamp(sparkAlpha, 0.0, 1.0));
    return;
  }

  // Early radial & underwater cull BEFORE any texture fetch (saves bandwidth on S3 Amazon & TBDR)
  if (distSq >= 0.9216 || vWorldY <= uWaterY - 0.1) discard;
  float radialDist = sqrt(distSq);

  // EARLY DISCARD on separate R8 FBM noise BEFORE sampling FlowMap or CloudTex (4x UMA win)
  vec2 noiseUV = vUV * 1.15 + vec2(seedOff * 3.7, seedOff * 2.3);
  float noiseVal = texture2D(uNoiseTex, noiseUV).r;
  float erosionProg = smoothstep(0.28, 1.0, age);
  float erosionThreshold = clamp(erosionProg * erosionScale * (0.48 + radialDist * 0.72), 0.0, 0.98);
  if (noiseVal < erosionThreshold) discard;
  float erosionFeather = smoothstep(erosionThreshold, erosionThreshold + 0.30, noiseVal);

  // Seamless Curl Flowmap Advection (single-phase on MOBILE/PERF, widened 1-fetch short-circuit on HIGH/ULTRA)
  vec4 smokeTex;
  float effFlow = uFlowDistortion * smoothstep(0.92, 0.38, radialDist);
  if (effFlow > 0.022) {
    vec2 flow = (texture2D(uFlowMap, vUV + vec2(seedOff * 0.53, seedOff * 0.29)).rg * 2.0 - 1.0) * effFlow;
    if (uFlowSinglePhase > 0.5) {
      float drift = (age - 0.35) * 0.65;
      smokeTex = texture2D(uSmokeTex, clamp(vUV + flow * drift, 0.005, 0.995));
    } else {
      float t = age * uFlowSpeed * 1.15 + seedOff;
      float ph0 = fract(t);
      float ph1 = fract(t + 0.5);
      float rawBlend = abs((ph0 - 0.5) * 2.0);
      if (rawBlend < 0.08) {
        smokeTex = texture2D(uSmokeTex, clamp(vUV + flow * (ph0 - 0.5), 0.005, 0.995));
      } else if (rawBlend > 0.92) {
        smokeTex = texture2D(uSmokeTex, clamp(vUV + flow * (ph1 - 0.5), 0.005, 0.995));
      } else {
        float blend = smoothstep(0.08, 0.92, rawBlend);
        vec4 t0 = texture2D(uSmokeTex, clamp(vUV + flow * (ph0 - 0.5), 0.005, 0.995));
        vec4 t1 = texture2D(uSmokeTex, clamp(vUV + flow * (ph1 - 0.5), 0.005, 0.995));
        smokeTex = mix(t0, t1, blend);
      }
    }
  } else {
    smokeTex = texture2D(uSmokeTex, clamp(vUV, 0.005, 0.995));
  }

  // 3D Hemispherical Normal + RE Engine PBR Wrap Diffuse + Downward Sky AO + Anti-Shingling
  float zNorm = sqrt(max(0.0, 1.0 - distSq));
  vec3 hemiLocal = normalize(vec3(vNormOffset, max(0.001, zNorm)));
  vec3 worldN = normalize(vCamRight * hemiLocal.x + vCamUp * hemiLocal.y + vCamFwd * hemiLocal.z);

  float NdotL = dot(worldN, uSunDir);
  float edgeBlend = smoothstep(0.0, 0.52, zNorm);
  float wrapDiffuse = pow(clamp((NdotL + 0.50) / 1.50, 0.0, 1.0), 1.15);
  float skyExposure = clamp(worldN.y * 0.5 + 0.5, 0.0, 1.0);
  float ao = mix(0.62, 1.0, skyExposure);
  float pbrCore = mix(0.55 * ao, 1.38, wrapDiffuse);
  float reliefShading = mix(1.0, mix(1.0, pbrCore, edgeBlend), clamp(uWrapRelief / 0.35, 0.0, 1.0));

  // Cumulus core density + smooth spawn fade-in (zero smoke pop-in) + radial vignette + water soft fade
  float coolCurve = pow(clamp(1.0 - age * 1.48, 0.0, 1.0), 1.38);
  float coreHeat = clamp(heatBase * coolCurve * (0.40 + zNorm * 0.62 + (1.0 - noiseVal) * 0.38), 0.0, 1.0);
  float smokeAlphaScale = mix(uSmokeOpacity, max(uSmokeOpacity, 0.85), smoothstep(0.35, 0.78, coreHeat));
  float coreDensity = 1.0 + 0.38 * zNorm;
  float fadeInEnd = mix(0.16, 0.04, smoothstep(0.25, 0.75, heatBase));
  float ageFade = smoothstep(0.0, fadeInEnd, age) * (1.0 - smoothstep(0.68, 1.0, age));
  float radialVignette = smoothstep(0.96, 0.54, radialDist);
  float waterSoftFade = smoothstep(uWaterY - 0.1, uWaterY + 1.35, vWorldY);
  float finalAlpha = clamp(
    smokeTex.a * alphaMul * smokeAlphaScale * coreDensity * ageFade * radialVignette * erosionFeather * waterSoftFade,
    0.0,
    1.0
  );
  if (finalAlpha <= 0.004) discard;

  vec3 sootBase = uSmokeTint;
  vec3 smokeColor = smokeTex.rgb * sootBase * reliefShading;
  smokeColor += vec3(0.035, 0.06, 0.10) * skyExposure * smokeTex.a;
  smokeColor += (smokeColor + vec3(0.14, 0.055, 0.02)) * clamp(vScatteredLight * 0.36, vec3(0.0), vec3(1.5));

  vec3 fireColor = evalPyroPalette(coreHeat, modeFlag);
  vec3 finalColor = mix(smokeColor, fireColor, smoothstep(0.15, 0.45, coreHeat));

  float emberBoost = smoothstep(0.55, 0.18, age) * heatBase * (1.0 - erosionFeather) * smokeTex.a;
  vec3 emberCol = modeFlag > 2.5 ? vec3(1.8, 0.25, 0.85) : modeFlag > 1.5 ? vec3(0.28, 1.35, 2.2) : vec3(1.6, 0.42, 0.06);
  finalColor += emberCol * emberBoost * 0.55;

  gl_FragColor = vec4(finalColor, finalAlpha);
}
`;

function createUnifiedPyroMaterial(pyroTextures, sharedLightUniforms, passMode, blending) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uPassMode: { value: passMode },
      uSmokeTex: { value: pyroTextures.cloudTex },
      uFlowMap: { value: pyroTextures.flowTex },
      uNoiseTex: { value: pyroTextures.noiseTex },
      uSunDir: sharedLightUniforms.uSunDir,
      uWaterY: sharedLightUniforms.uWaterY,
      uLightPosRad: sharedLightUniforms.uLightPosRad,
      uLightCol: sharedLightUniforms.uLightCol,
      uFlowDistortion: { value: 0.14 },
      uFlowSpeed: { value: 0.9 },
      uFlowSinglePhase: sharedLightUniforms.uFlowSinglePhase,
      uWrapRelief: { value: 0.42 },
      uSmokeTint: sharedLightUniforms.uSmokeTint,
      uSmokeOpacity: sharedLightUniforms.uSmokeOpacity,
    },
    vertexShader: PYRO_UNIFIED_VERT,
    fragmentShader: PYRO_UNIFIED_FRAG,
    transparent: true,
    depthWrite: false,
    blending,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'pyro-unified-v1';
  return mat;
}

/** Uploads only the active [0..count] slice of dynamic InstancedBufferAttributes (zero over-upload). */
export function uploadInstancedAttrRange(attr, count, itemSize) {
  if (!attr || count <= 0) return;
  attr.clearUpdateRanges?.();
  attr.addUpdateRange?.(0, count * itemSize);
  attr.needsUpdate = true;
}

function makeUnifiedBatch(octGeo, mat, cap, renderOrder, label, dynamicGroup) {
  const geo = octGeo.clone();
  const centerArr = new Float32Array(cap * 3);
  const metaArr = new Float32Array(cap * 4);
  const styleArr = new Float32Array(cap * 4);
  const centerAttr = new THREE.InstancedBufferAttribute(centerArr, 3).setUsage(THREE.DynamicDrawUsage);
  const metaAttr = new THREE.InstancedBufferAttribute(metaArr, 4).setUsage(THREE.DynamicDrawUsage);
  const styleAttr = new THREE.InstancedBufferAttribute(styleArr, 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aCenter', centerAttr);
  geo.setAttribute('aMeta', metaAttr);
  geo.setAttribute('aStyle', styleAttr);
  const inst = new THREE.InstancedMesh(geo, mat, cap);
  inst.count = 0;
  inst.visible = false;
  inst.frustumCulled = false;
  inst.renderOrder = renderOrder;
  tagGpuResource(inst, { owner: 'pyroVfx', label });
  dynamicGroup.add(inst);
  return { inst, centerArr, metaArr, styleArr, centerAttr, metaAttr, styleAttr, uniforms: mat.uniforms };
}

/**
 * Creates the zero-GC InstancedMesh batches for Lots Pyro-1 & Pyro-2:
 * - Lot Pyro-1 (`fbInsts` length === 3): `fbCore`, `fbShock`, `fbPuff` (unified with continuous smoke trails)
 * - Lot Pyro-2 (`pyroExtraInsts` length === 2): `fbSpark` (velocity-stretched) & `fbFlame` (procedural flames)
 * All 5 batches share 1 single compiled WebGLProgram (`pyro-unified-v1`, `+0` shader programs).
 */
export function createPyroBatches(dynamicGroup, { maxFireballs = 40, maxPuffsPerFireball = 10 } = {}) {
  const pyroTextures = createPyroTextures(128);
  const octGeo = createPyroOctagonGeometry();
  const sharedLightUniforms = {
    uSunDir: { value: SUN_DIR.clone() },
    uWaterY: { value: 0.0 },
    uFlowSinglePhase: { value: 0.0 },
    uSmokeTint: { value: new THREE.Vector3(0.4, 0.41, 0.44) },
    uSmokeOpacity: { value: 1.0 },
    uLightPosRad: { value: [new THREE.Vector4(0, 0, 0, 0), new THREE.Vector4(0, 0, 0, 0)] },
    uLightCol: { value: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)] },
  };

  const coreMat = createUnifiedPyroMaterial(pyroTextures, sharedLightUniforms, 1.0, THREE.AdditiveBlending);
  const shockMat = createUnifiedPyroMaterial(pyroTextures, sharedLightUniforms, 2.0, THREE.AdditiveBlending);
  const puffMat = createUnifiedPyroMaterial(pyroTextures, sharedLightUniforms, 0.0, THREE.NormalBlending);
  const sparkMat = createUnifiedPyroMaterial(pyroTextures, sharedLightUniforms, 3.0, THREE.AdditiveBlending);
  const flameMat = createUnifiedPyroMaterial(pyroTextures, sharedLightUniforms, 4.0, THREE.AdditiveBlending);

  const maxPuffs = maxFireballs * maxPuffsPerFireball + PYRO_MAX_TRAIL_PUFFS;
  const fbCoreBatch = makeUnifiedBatch(octGeo, coreMat, maxFireballs, 12, 'inst_pyro_flash', dynamicGroup);
  const fbShockBatch = makeUnifiedBatch(octGeo, shockMat, maxFireballs, 11, 'inst_pyro_shock', dynamicGroup);
  const fbPuffBatch = makeUnifiedBatch(octGeo, puffMat, maxPuffs, 10, 'inst_pyro_cloud', dynamicGroup);
  const fbSparkBatch = makeUnifiedBatch(octGeo, sparkMat, PYRO_MAX_SPARKS, 13, 'inst_pyro_sparks', dynamicGroup);
  const fbFlameBatch = makeUnifiedBatch(octGeo, flameMat, PYRO_MAX_FLAMES, 11, 'inst_pyro_flames', dynamicGroup);
  octGeo.dispose();

  const sortScratch = Array.from({ length: maxPuffs }, () => ({
    x: 0,
    y: 0,
    z: 0,
    size: 1,
    age: 0,
    rot: 0,
    heat: 1,
    alphaMul: 0.85,
    erosionScale: 0.92,
    seed: 0,
    modeFlag: 0,
    distSq: 0,
  }));

  const continuous = createPyroContinuousState();
  const initialQuality = resolvePyroBudget('HIGH');

  return {
    pyroTextures,
    maxPuffs,
    sortScratch,
    continuous,
    fbCoreBatch,
    fbShockBatch,
    fbPuffBatch,
    fbSparkBatch,
    fbFlameBatch,
    fbInsts: [fbCoreBatch.inst, fbShockBatch.inst, fbPuffBatch.inst],
    pyroExtraInsts: [fbSparkBatch.inst, fbFlameBatch.inst],
    activePreset: 'HIGH',
    quality: initialQuality,
  };
}

/** Updates pyro shader uniforms & preset-scaled budgets (0 shader recompiles). */
export function setPyroPreset(pyro, presetName = 'HIGH') {
  const key = String(presetName || 'HIGH').toUpperCase();
  if (pyro.activePreset === key) return pyro.quality;
  const quality = resolvePyroBudget(key);
  pyro.activePreset = key;
  pyro.quality = quality;
  if (pyro.fbPuffBatch?.uniforms?.uFlowSinglePhase) {
    pyro.fbPuffBatch.uniforms.uFlowSinglePhase.value = quality.singlePhaseFlow ? 1.0 : 0.0;
  }
  return quality;
}

export function emitPyroSparks(pyro, pos, count, opts = {}) {
  emitSparkBurst(pyro?.continuous, pos, count, opts, pyro?.quality);
}

export function emitPyroSmoke(pyro, pos, opts = {}) {
  emitSmokeTrailPuff(pyro?.continuous, pos, opts, pyro?.quality);
}

export function pushPyroFlame(pyro, pos, opts = {}) {
  pushContinuousFlame(pyro?.continuous, pos, opts, pyro?.quality);
}

export function stepPyroContinuous(pyro, dt, worldSpeed = 30, waterY = 0) {
  stepPyroContinuousState(pyro?.continuous, dt, worldSpeed, waterY);
}

export function resetPyroContinuous(pyro) {
  resetPyroContinuousState(pyro?.continuous);
}

const _defaultCamPos = new THREE.Vector3(0, 12, 26);

function writeUnifiedInstance(batch, pos, size, age, alpha, col) {
  const idx = batch.inst.count++;
  const i3 = idx * 3;
  const i4 = idx * 4;
  batch.centerArr[i3] = pos.x;
  batch.centerArr[i3 + 1] = pos.y;
  batch.centerArr[i3 + 2] = pos.z;
  batch.metaArr[i4] = size;
  batch.metaArr[i4 + 1] = age;
  batch.metaArr[i4 + 2] = alpha;
  batch.metaArr[i4 + 3] = 0;
  batch.styleArr[i4] = col.r;
  batch.styleArr[i4 + 1] = col.g;
  batch.styleArr[i4 + 2] = col.b;
  batch.styleArr[i4 + 3] = 0;
}

function uploadUnifiedBatch(batch) {
  const count = batch.inst.count;
  batch.inst.visible = count > 0;
  if (count <= 0) return;
  uploadInstancedAttrRange(batch.centerAttr, count, 3);
  uploadInstancedAttrRange(batch.metaAttr, count, 4);
  uploadInstancedAttrRange(batch.styleAttr, count, 4);
}

const PUFF_SORT_GAPS = [132, 57, 23, 10, 4, 1];

/** Exact zero-GC back-to-front Shell sort (Ciura gaps): O(n^1.2) worst-case, ~4.8x faster than insertion at 320 puffs. */
function sortPuffsBackToFront(list, count) {
  for (let gi = 0; gi < PUFF_SORT_GAPS.length; gi++) {
    const gap = PUFF_SORT_GAPS[gi];
    if (gap >= count) continue;
    for (let i = gap; i < count; i++) {
      const key = list[i];
      const keyDist = key.distSq;
      let j = i - gap;
      while (j >= 0 && list[j].distSq < keyDist) {
        list[j + gap] = list[j];
        j -= gap;
      }
      list[j + gap] = key;
    }
  }
}

const _topLights = [
  { str: 0, x: 0, y: 0, z: 0, rad: 0, pal: 0 },
  { str: 0, x: 0, y: 0, z: 0, rad: 0, pal: 0 },
];

function resetTopLights() {
  _topLights[0].str = 0;
  _topLights[1].str = 0;
  SHARED_BLAST_WAVE_STATE.active = false;
  SHARED_BLAST_WAVE_STATE.strength = 0;
}

function considerExplosionLight(f, gs, u) {
  const pal = f.palette === 1 || f.palette === 2 ? f.palette : 0;
  const str = Math.exp(-u * 4.2) * Math.min(2.6, 0.75 + gs * 0.65);
  const rad = Math.max(8, gs * 10.5);
  const p = f.group.position;
  if (gs >= 3.2 && (f.age || 0) < 0.55) {
    const bwProg = clamp((f.age || 0) / 0.55, 0, 1);
    const bwStr = Math.pow(1 - bwProg, 1.45) * clamp((gs - 2.6) / 2.2, 0.55, 1.15);
    if (bwStr > SHARED_BLAST_WAVE_STATE.strength) {
      SHARED_BLAST_WAVE_STATE.active = true;
      SHARED_BLAST_WAVE_STATE.x = p.x;
      SHARED_BLAST_WAVE_STATE.y = p.y;
      SHARED_BLAST_WAVE_STATE.z = p.z;
      SHARED_BLAST_WAVE_STATE.progress = bwProg;
      SHARED_BLAST_WAVE_STATE.strength = bwStr;
    }
  }
  if (str > _topLights[0].str) {
    Object.assign(_topLights[1], _topLights[0]);
    _topLights[0].str = str;
    _topLights[0].x = p.x;
    _topLights[0].y = p.y;
    _topLights[0].z = p.z;
    _topLights[0].rad = rad;
    _topLights[0].pal = pal;
  } else if (str > _topLights[1].str) {
    _topLights[1].str = str;
    _topLights[1].x = p.x;
    _topLights[1].y = p.y;
    _topLights[1].z = p.z;
    _topLights[1].rad = rad;
    _topLights[1].pal = pal;
  }
}

function commitTopExplosionLights(uniforms, maxOceanLights = PYRO_MAX_LIGHTS) {
  const posArr = uniforms.uLightPosRad.value;
  const colArr = uniforms.uLightCol.value;
  const sharedPos = SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightPosRad.value;
  const sharedCol = SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightCol.value;
  const shipPos = SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploPosRad.value;
  const shipCol = SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploCol.value;
  const oceanCap = clamp(Math.floor(maxOceanLights), 0, PYRO_MAX_LIGHTS);
  for (let i = 0; i < PYRO_MAX_LIGHTS; i++) {
    const l = _topLights[i];
    const activeRad = l.str > 0.02 ? l.rad : 0;
    const rgb = PALETTE_COLORS.lightRgb[l.pal] || PALETTE_COLORS.lightRgb[0];
    const r = rgb[0] * l.str;
    const g = rgb[1] * l.str;
    const b = rgb[2] * l.str;
    posArr[i].set(l.x, l.y, l.z, activeRad);
    colArr[i].set(r, g, b);
    const allowShared = i < oceanCap;
    const oceanRad = allowShared ? Math.min(24, activeRad * 1.25) : 0;
    sharedPos[i].set(l.x, l.y, l.z, oceanRad);
    sharedCol[i].set(r * 0.55, g * 0.55, b * 0.55);
    const shipRad = allowShared ? Math.min(48, activeRad * 2.1) : 0;
    shipPos[i].set(l.x, l.y, l.z, shipRad);
    shipCol[i].set(r * 1.25, g * 1.25, b * 1.25);
  }
}

function uploadPuffSortBuffer(batch, sortScratch, puffCount) {
  batch.inst.count = puffCount;
  batch.inst.visible = puffCount > 0;
  if (puffCount <= 0) return;
  for (let i = 0; i < puffCount; i++) {
    const it = sortScratch[i];
    const i3 = i * 3;
    const i4 = i * 4;
    batch.centerArr[i3] = it.x;
    batch.centerArr[i3 + 1] = it.y;
    batch.centerArr[i3 + 2] = it.z;
    batch.metaArr[i4] = it.size;
    batch.metaArr[i4 + 1] = it.age;
    batch.metaArr[i4 + 2] = it.rot;
    batch.metaArr[i4 + 3] = it.heat;
    batch.styleArr[i4] = it.alphaMul;
    batch.styleArr[i4 + 1] = it.erosionScale;
    batch.styleArr[i4 + 2] = it.seed;
    batch.styleArr[i4 + 3] = it.modeFlag;
  }
  uploadUnifiedBatch(batch);
}

function writePuffSortEntry(dst, f, pf, pi, gs, ric, u, life, camPos, puffSizeMul) {
  const delay = pf.delay || 0;
  const pfAge = clamp((f.age - delay) / Math.max(0.05, life - delay), 0, 0.999);
  const px = f.group.position.x + pf.position.x * gs;
  const py = f.group.position.y + pf.position.y * gs;
  const pz = f.group.position.z + pf.position.z * gs;
  const dx = px - camPos.x;
  const dy = py - camPos.y;
  const dz = pz - camPos.z;
  dst.x = px;
  dst.y = py;
  dst.z = pz;
  // Soft-clamp giant blast puff radius (e.g. Nova Bomb gs=4.8) without shrinking standard explosions (gs <= 2.8)
  const effGs = gs > 2.8 ? 2.8 + (gs - 2.8) * 0.52 : gs;
  dst.size = effGs * pf.scale * (ric ? 0.95 : puffSizeMul);
  dst.age = ric ? u : pfAge;
  dst.rot = pf.rot || 0;
  dst.heat = ric ? 1.0 : (pf.heat ?? 0.92);
  dst.alphaMul = ric ? f.puffOpacity : (pf.alphaMul ?? 0.86);
  dst.erosionScale = pf.erosionScale ?? 0.92;
  dst.seed = pf.seed ?? (pi * 0.137) % 1;
  dst.modeFlag = ric ? 1.0 : f.palette === 1 ? 2.0 : f.palette === 2 ? 3.0 : 0.0;
  dst.distSq = dx * dx + dy * dy + dz * dz;
}

function appendFireballPuffs(f, gs, ric, u, camPos, sortScratch, startIdx, maxPuffs, quality) {
  let count = startIdx;
  const life = Math.max(0.001, f.life || 0.85);
  const limit = Math.min(f.puffCount, quality.maxPuffsPerExplosion);
  for (let pi = 0; pi < limit && count < maxPuffs; pi++) {
    const pf = f.puffs[pi];
    if (!pf?.visible || f.age < (pf.delay || 0)) continue;
    writePuffSortEntry(sortScratch[count++], f, pf, pi, gs, ric, u, life, camPos, quality.puffSizeMul);
  }
  return count;
}

function resolveBatchColor(ric, pal, fallback, palList) {
  if (ric) return fallback;
  return pal === 1 || pal === 2 ? palList[pal] : fallback;
}

function syncSingleFireball(f, pyro, colors, camPos, puffCount) {
  const { fbCoreBatch, fbShockBatch, sortScratch, maxPuffs, quality } = pyro;
  const gs = f.group.scale.x;
  const ric = Boolean(f.isRicochet);
  const pal = f.palette || 0;
  const u = clamp((f.age || 0) / Math.max(0.001, f.life || 0.85), 0, 1);
  if ((f.coreOpacity || 0) > 0.004) {
    writeUnifiedInstance(
      fbCoreBatch,
      f.group.position,
      gs * (f.coreScale || 1) * 1.28,
      u,
      f.coreOpacity,
      resolveBatchColor(ric, pal, ric ? colors.ricCore : colors.fbCore, PALETTE_COLORS.core)
    );
  }
  if (!f.noShock && (f.shockOpacity || 0) > 0.004) {
    const shockU = f.shockAge ?? clamp(u * 2.1, 0, 1);
    writeUnifiedInstance(
      fbShockBatch,
      f.group.position,
      gs * (f.shockScale || 1) * 1.26,
      shockU,
      f.shockOpacity,
      resolveBatchColor(ric, pal, ric ? colors.ricShock : colors.fbShock, PALETTE_COLORS.shock)
    );
  }
  if (!ric) considerExplosionLight(f, gs, u);
  const renderPuffCap = Math.min(maxPuffs, quality.maxRenderedPuffs ?? maxPuffs);
  return appendFireballPuffs(f, gs, ric, u, camPos, sortScratch, puffCount, renderPuffCap, quality);
}

function uploadSparkBatch(batch, sys, cap) {
  batch.inst.count = 0;
  if (!sys || sys.activeSparkCount <= 0) {
    batch.inst.visible = false;
    return;
  }
  let count = 0;
  const limit = Math.min(sys.maxSparks, cap);
  for (let i = 0; i < sys.maxSparks && count < limit; i++) {
    const s = sys.sparks[i];
    if (!s.active) continue;
    const i3 = count * 3;
    const i4 = count * 4;
    batch.centerArr[i3] = s.x;
    batch.centerArr[i3 + 1] = s.y;
    batch.centerArr[i3 + 2] = s.z;
    batch.metaArr[i4] = s.length;
    batch.metaArr[i4 + 1] = clamp(s.age / Math.max(0.05, s.life), 0, 0.999);
    batch.metaArr[i4 + 2] = s.width;
    batch.metaArr[i4 + 3] = s.tempType;
    batch.styleArr[i4] = s.vx;
    batch.styleArr[i4 + 1] = s.vy;
    batch.styleArr[i4 + 2] = s.vz;
    batch.styleArr[i4 + 3] = 0;
    count++;
  }
  batch.inst.count = count;
  uploadUnifiedBatch(batch);
}

function uploadFlameBatch(batch, sys, cap) {
  const count = sys ? Math.min(sys.flameCount, cap) : 0;
  batch.inst.count = count;
  if (count <= 0) {
    batch.inst.visible = false;
    return;
  }
  for (let i = 0; i < count; i++) {
    const fl = sys.flames[i];
    const i3 = i * 3;
    const i4 = i * 4;
    batch.centerArr[i3] = fl.x;
    batch.centerArr[i3 + 1] = fl.y;
    batch.centerArr[i3 + 2] = fl.z;
    batch.metaArr[i4] = fl.width;
    batch.metaArr[i4 + 1] = fl.height;
    batch.metaArr[i4 + 2] = fl.phase;
    batch.metaArr[i4 + 3] = fl.intensity;
    batch.styleArr[i4] = fl.tiltX;
    batch.styleArr[i4 + 1] = fl.tiltZ;
    batch.styleArr[i4 + 2] = fl.heatTint;
    batch.styleArr[i4 + 3] = fl.alphaMul;
  }
  sys.flameCount = 0;
  uploadUnifiedBatch(batch);
}

/** Updates pyro smoke brightness live (0.05 black soot -> 0.95 white vapor, 0 shader recompiles). */
export function setPyroSmokeBrightness(pyro, brightness = 0.4) {
  const b = clamp(Number.isFinite(Number(brightness)) ? Number(brightness) : 0.4, 0.05, 0.95);
  pyro?.fbPuffBatch?.uniforms?.uSmokeTint?.value?.set(b, b * 1.025, b * 1.1);
}

/** Updates pyro smoke opacity multiplier live (0.25 translucent -> 1.40 dense/opaque, 0 shader recompiles). */
export function setPyroSmokeOpacity(pyro, opacity = 1.0) {
  const o = clamp(Number.isFinite(Number(opacity)) ? Number(opacity) : 1.0, 0.25, 1.4);
  if (pyro?.fbPuffBatch?.uniforms?.uSmokeOpacity) {
    pyro.fbPuffBatch.uniforms.uSmokeOpacity.value = o;
  }
}

/**
 * Synchronizes all active fireballs, continuous smoke trails, sparks & flames into the unified batches (0 GC):
 * - Updates top-2 dynamic explosion lights for per-vertex volumetric in-scattering
 * - Back-to-front depth-sorts explosion + continuous smoke puffs together (`+0` extra smoke draw call)
 * - Uploads active ranges only for flash, shockwave, cloud, spark & flame batches
 */
export function syncPyroBatches(
  pyro,
  fireballPool,
  colors,
  camera = null,
  waterY = 0,
  presetName = null,
  smokeBrightness = null,
  smokeOpacity = null
) {
  if (presetName) setPyroPreset(pyro, presetName);
  if (smokeBrightness !== null && smokeBrightness !== undefined) setPyroSmokeBrightness(pyro, smokeBrightness);
  if (smokeOpacity !== null && smokeOpacity !== undefined) setPyroSmokeOpacity(pyro, smokeOpacity);
  const { fbCoreBatch, fbShockBatch, fbPuffBatch, fbSparkBatch, fbFlameBatch, sortScratch, maxPuffs, continuous } =
    pyro;
  const quality = pyro.quality || resolvePyroBudget('HIGH');
  fbCoreBatch.inst.count = 0;
  fbShockBatch.inst.count = 0;
  fbPuffBatch.inst.count = 0;

  const camPos = camera?.position || _defaultCamPos;
  fbPuffBatch.uniforms.uWaterY.value = Number.isFinite(waterY) ? waterY : 0;
  resetTopLights();

  const renderPuffCap = Math.min(maxPuffs, quality.maxRenderedPuffs ?? maxPuffs);
  let puffCount = 0;
  for (let i = 0; i < fireballPool.activeCount; i++) {
    const f = fireballPool.slots[fireballPool.activeIndices[i]];
    if (!f.group.visible) continue;
    puffCount = syncSingleFireball(f, pyro, colors, camPos, puffCount);
  }
  puffCount = appendTrailPuffsToSort(
    continuous,
    camPos,
    sortScratch,
    puffCount,
    renderPuffCap,
    quality.puffSizeMul
  );

  commitTopExplosionLights(fbPuffBatch.uniforms, quality.maxOceanLights ?? PYRO_MAX_LIGHTS);
  if (puffCount > 1) sortPuffsBackToFront(sortScratch, puffCount);
  uploadPuffSortBuffer(fbPuffBatch, sortScratch, puffCount);
  uploadUnifiedBatch(fbCoreBatch);
  uploadUnifiedBatch(fbShockBatch);
  if (fbSparkBatch) uploadSparkBatch(fbSparkBatch, continuous, quality.maxSparks);
  if (fbFlameBatch) uploadFlameBatch(fbFlameBatch, continuous, quality.maxFlames);
}
