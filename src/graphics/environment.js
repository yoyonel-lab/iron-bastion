import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';
import { resolveSunMode } from '../core/settings.js';
import { resolveOceanGridTier } from '../core/gpuBudgets.js';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveCloudMode } from '../core/cloudBudgets.js';
import { AMAZON_RIVER_SPEC } from '../core/waterSurface.js';
import { BIOME_LIGHTING_PALETTE } from './palette.js';
import { buildHorizonPanoramaTexture, createBiomeVistaRings } from './backdrop.js';
import {
  SHARED_WATER_UNIFORMS,
  syncWaterShaderUniforms,
  syncWaterSwellSettings,
  WATER_SWELL_GLSL,
} from './waterShaders.js';
import { SHARED_SPECULAR_AA_UNIFORMS, syncWaterlineUniforms } from './materials.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadows.js';
import {
  WATER_REFL_VERT_PARS,
  WATER_REFL_FRAG_PARS,
  WATER_SPECULAR_OCCLUSION_SPEC,
  bindWaterReflectionUniforms,
} from './waterReflections.js';
import { WATER_RIPPLE_FRAG_PARS, bindWaterRippleUniforms } from './waterPenetration.js';
import { EXPLO_LIGHT_FRAG_PARS, bindExploLightUniforms } from './pyroVfx.js';
import {
  SHARED_CLOUD_UNIFORMS,
  CLOUD_PANO_SKY_GLSL,
  OCEAN_CLOUD_SHADOW_FRAG_PARS,
  bindOceanCloudShadowUniforms,
} from './cloudSky.js';

function buildPeriodicGradTable(period) {
  const lut = new Float32Array(period * period * 2);
  for (let py = 0; py < period; py++) {
    const row = py * period;
    for (let px = 0; px < period; px++) {
      const n = Math.sin(px * 127.1 + py * 311.7) * 43758.5453123;
      const ang = (n - Math.floor(n)) * Math.PI * 2;
      const off = (row + px) * 2;
      lut[off] = Math.cos(ang);
      lut[off + 1] = Math.sin(ang);
    }
  }
  return lut;
}

function buildAxisTable(size, period, offset = 0) {
  const i0 = new Int32Array(size);
  const i1 = new Int32Array(size);
  const f = new Float32Array(size);
  const u = new Float32Array(size);
  const isPow2 = (period & (period - 1)) === 0;
  const mask = period - 1;
  const invSize = 1 / size;
  for (let k = 0; k < size; k++) {
    const coord = k * invSize * period + offset;
    const ic = Math.floor(coord);
    const fc = coord - ic;
    const p0 = isPow2 ? ic & mask : ((ic % period) + period) % period;
    i0[k] = p0 * 2;
    i1[k] = (p0 + 1 === period ? 0 : p0 + 1) * 2;
    f[k] = fc;
    u[k] = fc * fc * (3 - 2 * fc);
  }
  return { i0, i1, f, u };
}

function samplePerlinRowVal(lut, row0, row1, xTab, x, fy, fy1, uy) {
  const fx = xTab.f[x];
  const ux = xTab.u[x];
  const x0 = xTab.i0[x];
  const x1 = xTab.i1[x];
  const fx1 = fx - 1;
  const o00 = row0 + x0;
  const o10 = row0 + x1;
  const o01 = row1 + x0;
  const o11 = row1 + x1;
  const d00 = lut[o00] * fx + lut[o00 + 1] * fy;
  const d10 = lut[o10] * fx1 + lut[o10 + 1] * fy;
  const d01 = lut[o01] * fx + lut[o01 + 1] * fy1;
  const d11 = lut[o11] * fx1 + lut[o11 + 1] * fy1;
  const nx0 = d00 + (d10 - d00) * ux;
  const nx1 = d01 + (d11 - d01) * ux;
  const val = (nx0 + (nx1 - nx0) * uy) * 1.35 + 0.5;
  return val < 0 ? 0 : val > 1 ? 1 : val;
}

const CLOUD_OCTAVE_FREQS = [4, 8, 16, 32, 64];
const CLOUD_OCTAVE_AMPS = [0.52, 0.52 * 0.49, 0.52 * 0.49 ** 2, 0.52 * 0.49 ** 3, 0.52 * 0.49 ** 4];

function clampByte(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  return (v * 255 + 0.5) | 0;
}

function accumulateCloudOctave(sumField, size, period, amp, lut) {
  const xTab = buildAxisTable(size, period, 0);
  const yTab = buildAxisTable(size, period, 0);
  const rowStride = period * 2;
  for (let y = 0; y < size; y++) {
    const row0 = (yTab.i0[y] >> 1) * rowStride;
    const row1 = (yTab.i1[y] >> 1) * rowStride;
    const fy = yTab.f[y];
    const fy1 = fy - 1;
    const uy = yTab.u[y];
    const outRow = y * size;
    for (let x = 0; x < size; x++) {
      const pn = samplePerlinRowVal(lut, row0, row1, xTab, x, fy, fy1, uy);
      const billow = 1.0 - Math.abs(pn * 2.0 - 1.0);
      sumField[outRow + x] += amp * (pn * 0.55 + billow * 0.45);
    }
  }
}

/**
 * Builds a seamless tileable 512x512 RGBA8 cloud FBM DataTexture once at startup
 * (R = 5-octave Perlin-Billow density, G = fine wisp detail) using precomputed
 * per-octave gradient + axis tables (zero per-pixel allocations, bit-for-bit ISO output).
 */
function buildCloudNoiseTexture(size = 512) {
  const count = size * size;
  const sumField = new Float32Array(count);
  for (let o = 0; o < CLOUD_OCTAVE_FREQS.length; o++) {
    const freq = CLOUD_OCTAVE_FREQS[o];
    accumulateCloudOctave(sumField, size, freq, CLOUD_OCTAVE_AMPS[o], buildPeriodicGradTable(freq));
  }

  const wispLut12 = buildPeriodicGradTable(12);
  const wispLut24 = buildPeriodicGradTable(24);
  const x12 = buildAxisTable(size, 12, 0);
  const y12 = buildAxisTable(size, 12, 0);
  const x24 = buildAxisTable(size, 24, 0.3);
  const y24 = buildAxisTable(size, 24, 0.7);
  const data = new Uint8Array(count * 4);

  for (let y = 0; y < size; y++) {
    const r0a = (y12.i0[y] >> 1) * 24;
    const r1a = (y12.i1[y] >> 1) * 24;
    const fya = y12.f[y];
    const fy1a = fya - 1;
    const uya = y12.u[y];

    const r0b = (y24.i0[y] >> 1) * 48;
    const r1b = (y24.i1[y] >> 1) * 48;
    const fyb = y24.f[y];
    const fy1b = fyb - 1;
    const uyb = y24.u[y];

    const srcRow = y * size;
    const dstRow = srcRow * 4;
    for (let x = 0; x < size; x++) {
      const wispA = samplePerlinRowVal(wispLut12, r0a, r1a, x12, x, fya, fy1a, uya);
      const wispB = samplePerlinRowVal(wispLut24, r0b, r1b, x24, x, fyb, fy1b, uyb);
      const wisp = wispA * 0.65 + (1.0 - Math.abs(wispB * 2.0 - 1.0)) * 0.35;
      const idx = dstRow + x * 4;
      data[idx] = clampByte(sumField[srcRow + x]);
      data[idx + 1] = clampByte(wisp);
      data[idx + 2] = 255;
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a corridor-dense non-uniform ocean BufferGeometry (`920 x 920 m`, XY plane rotated
 * `-PI/2` on X at `(0, 0, -60)` -> world `X in [-460..460]`, `Z in [-520..400]`).
 * Concentrates ~50% of vertices in the active flight corridor (`~1.0–2.2 m` spacing) for smooth
 * 3D Gerstner swells while smoothly stretching toward the horizon to keep GPU vertex cost minimal.
 * Caps TBDR mobile GPUs (`gpuProfile.id === 'TBDR_MOBILE'`) to `76x96` (`-37%` ocean tris on HIGH/ULTRA).
 */
export function buildOceanSurfaceGeometry(preset = 'HIGH', gpuProfile = null) {
  const { key: tierKey, segX, segZ } = resolveOceanGridTier(preset, gpuProfile);

  const cols = segX + 1;
  const rows = segZ + 1;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  // Non-uniform X spacing: dense across corridor |x| <= 95m, stretching to +-460m
  const xs = new Float32Array(cols);
  for (let ix = 0; ix < cols; ix++) {
    const u = (ix / segX) * 2 - 1;
    const au = Math.abs(u);
    xs[ix] = 460 * Math.sign(u) * (0.14 * au + 0.86 * Math.pow(au, 2.6));
  }

  // Non-uniform local Y spacing (worldZ = -60 - localY): dense near world z in [-160..+50]
  // Focus at localY = -20 (worldZ = -40), spanning exact [-460..+460]
  const ys = new Float32Array(rows);
  const focusY = -20;
  for (let iz = 0; iz < rows; iz++) {
    const v = (iz / segZ) * 2 - 1;
    const av = Math.abs(v);
    const span = v < 0 ? 460 + focusY : 460 - focusY;
    ys[iz] = focusY + span * Math.sign(v) * (0.16 * av + 0.84 * Math.pow(av, 2.5));
  }

  let vi = 0;
  for (let iz = 0; iz < rows; iz++) {
    const py = ys[iz];
    const vUv = (py + 460) / 920;
    for (let ix = 0; ix < cols; ix++) {
      const px = xs[ix];
      positions[vi * 3] = px;
      positions[vi * 3 + 1] = py;
      positions[vi * 3 + 2] = 0;
      normals[vi * 3 + 2] = 1;
      uvs[vi * 2] = (px + 460) / 920;
      uvs[vi * 2 + 1] = vUv;
      vi++;
    }
  }

  const indexCount = segX * segZ * 6;
  const indices = vertCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  let ii = 0;
  for (let iz = 0; iz < segZ; iz++) {
    const rowA = iz * cols;
    const rowB = rowA + cols;
    for (let ix = 0; ix < segX; ix++) {
      const a = rowA + ix;
      const b = a + 1;
      const c = rowB + ix;
      const d = c + 1;
      indices[ii++] = a;
      indices[ii++] = b;
      indices[ii++] = c;
      indices[ii++] = b;
      indices[ii++] = d;
      indices[ii++] = c;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  geo.userData.swellTier = tierKey;
  return geo;
}

/** Swaps `oceanMesh.geometry` cleanly when quality preset tier changes (0 churn on same tier). */
export function syncOceanMeshDetail(oceanMesh, preset = 'HIGH', gpuProfile = null) {
  if (!oceanMesh?.geometry) return false;
  const { key: targetTier } = resolveOceanGridTier(preset, gpuProfile);
  if (oceanMesh.geometry.userData?.swellTier === targetTier) return false;
  const prevGeo = oceanMesh.geometry;
  oceanMesh.geometry = buildOceanSurfaceGeometry(preset, gpuProfile);
  prevGeo.dispose?.();
  return true;
}

/**
 * Canonical SSOT solar disc & corona optics thresholds shared between `skyMat` GLSL and unit tests.
 * Invariant: `radiusRad + aaMax << sqrt(2 * (1 - coronaMinDot))` so `sunDisc` is strictly 0 at the branch edge.
 */
export const SUN_OPTICS_SPEC = Object.freeze({
  radiusRad: 0.0215,
  coronaMinDot: 0.94,
  horizonMinY: -0.02,
  aaScale: 1.25,
  aaMin: 0.0011,
  aaMax: 0.02,
  hdrCap: 3.4,
});

/**
 * Sets up the procedural Rayleigh/Mie + pre-baked Perlin-Billow sky dome,
 * pre-baked PMREM IBL environment, directional/hemisphere lights, and
 * GGX sun-glitter cerulean ocean.
 */
export function createEnvironment(
  scene,
  renderer,
  textures,
  settings,
  gpuProfile = null,
  { deferBiomeStrips = false } = {}
) {
  const isMobile = settings?.preset === 'MOBILE';
  const useCompactPmrem = isMobile || (gpuProfile?.policy?.pmremSize ?? 256) <= 64;
  // On MOBILE, sky-clouds-pano-lite.webp renders clouds while uCloudTex is only a fallback -> 128^2 (16x faster).
  // On Desktop 2.5D photographic cloud modes (cloudMode >= 2), uCloudTex only drives soft cirrus -> 256^2.
  const cloudNoiseSize = isMobile ? 128 : resolveCloudMode(settings) >= 2 ? 256 : 512;
  const cloudTex = buildCloudNoiseTexture(cloudNoiseSize);
  const horizonTex = buildHorizonPanoramaTexture(isMobile ? 512 : 1024, isMobile ? 64 : 128, { deferBiomeStrips });
  let vistaBackdrop = null;
  const hydrateHorizonStrips = (strip, part = 'all') => {
    const wantTex = part === 'all' || part === 'tex';
    const wantRing = part === 'all' || part === 'ring';
    const texDid = wantTex
      ? strip === 1 || strip === 2
        ? Boolean(horizonTex.userData?.hydrateStrip?.(strip))
        : Boolean(horizonTex.userData?.hydrateStrips?.())
      : false;
    const ringDid = wantRing
      ? strip === 1 || strip === 2
        ? Boolean(vistaBackdrop?.hydrateRing?.(strip))
        : Boolean(vistaBackdrop?.hydrateRings?.())
      : false;
    return texDid || ringDid;
  };
  const skyUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSunDir: { value: SUN_DIR.clone() },
    uSunDiscScale: { value: 0 },
    uCloudTex: { value: cloudTex },
    uCloudPano: SHARED_CLOUD_UNIFORMS.uCloudPano,
    uCloudPanoReady: SHARED_CLOUD_UNIFORMS.uCloudPanoReady,
    uCloudMode: SHARED_CLOUD_UNIFORMS.uCloudMode,
    uCloudDebug: SHARED_CLOUD_UNIFORMS.uCloudDebug,
    uCloudDebugSplitPx: SHARED_CLOUD_UNIFORMS.uCloudDebugSplitPx,
    uHorizonTex: { value: horizonTex },
    uBiomeMix: { value: 0 },
    uJungleMix: { value: 0 },
  };

  const skyMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
    uniforms: skyUniforms,
    vertexShader: `
      precision highp float;
      uniform mat4 modelMatrix;
      uniform mat4 viewMatrix;
      uniform mat4 projectionMatrix;
      in vec3 position;
      out vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = position;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform float uTime;
      uniform float uScrollZ;
      uniform vec3 uSunDir;
      uniform float uSunDiscScale;
      uniform sampler2D uCloudTex;
      uniform sampler2D uCloudPano;
      uniform float uCloudPanoReady;
      uniform float uCloudMode;
      uniform float uCloudDebug;
      uniform float uCloudDebugSplitPx;
      uniform sampler2D uHorizonTex;
      uniform float uBiomeMix;
      uniform float uJungleMix;
      in vec3 vWorldDir;
      out vec4 outColor;

      // Peak-normalized Henyey-Greenstein phase function (1.0 at cosTheta=1, zero pow() cost).
      float hgPhase(float cosTheta, float g) {
        float oneMinusG = 1.0 - g;
        float denom = max(1.0 + g * g - 2.0 * g * cosTheta, 1e-5);
        float ratio = oneMinusG * inversesqrt(denom);
        return ratio * ratio * ratio;
      }

      vec4 sampleHorizonStrip(float u, float lv, float stripIdx) {
        float v = (stripIdx + clamp(lv, 0.012, 0.988)) / 3.0;
        return texture(uHorizonTex, vec2(u, v));
      }

      float sampleCloudDensity(vec2 uv, float morphShift) {
        float base = texture(uCloudTex, uv).r;
        float wisp = texture(uCloudTex, uv * 1.75 + vec2(morphShift, -morphShift * 0.65)).g;
        return mix(base, wisp, 0.22);
      }

      vec4 evalCloudLayer(vec3 dir, float sunDot, float altitude, float scale, float scrollFactor, float seedOffset) {
        if (dir.y <= 0.015) return vec4(0.0);
        float t = altitude / dir.y;
        vec2 hit = dir.xz * t;
        hit.y -= uScrollZ * scrollFactor;
        hit.x += uTime * (1.2 + scrollFactor * 2.0);
        vec2 uv = hit * scale + vec2(seedOffset, seedOffset * 0.618);
        float morph = uTime * 0.0045;
        float d = sampleCloudDensity(uv, morph);
        float cLo = mix(0.45, 0.56, uJungleMix);
        float cHi = mix(0.72, 0.80, uJungleMix);
        float density = smoothstep(cLo, cHi, d);
        float horizonFade = smoothstep(0.015, 0.16, dir.y) * exp(-t * 0.0012);
        density *= horizonFade;
        if (density < 0.005) return vec4(0.0);

        float dSun = sampleCloudDensity(uv + uSunDir.xz * 0.022, morph);
        float lit = clamp(0.54 + (d - dSun) * 4.5 + dir.y * 0.3, 0.0, 1.0);
        vec3 baseCol = mix(vec3(0.24, 0.31, 0.45), vec3(0.46, 0.34, 0.30), uBiomeMix);
        baseCol = mix(baseCol, vec3(0.55, 0.72, 0.90), uJungleMix);
        vec3 topCol  = mix(vec3(0.92, 0.87, 0.77), vec3(0.98, 0.83, 0.68), uBiomeMix);
        topCol = mix(topCol, vec3(1.0, 1.0, 1.0), uJungleMix);
        vec3 col = mix(baseCol, topCol, lit);
        if (uSunDiscScale > 0.001) {
          float silver = hgPhase(sunDot, 0.84) * (1.0 - density * 0.72) * 0.26 * uSunDiscScale;
          col = min(col + vec3(1.0, 0.88, 0.68) * silver, vec3(1.02));
        }
        return vec4(col, density * 0.94);
      }

      ${CLOUD_PANO_SKY_GLSL}

      void main() {
        vec3 dir = normalize(vWorldDir);
        float y = clamp(dir.y, -0.2, 1.0);
        float sunDot = max(dot(dir, uSunDir), 0.0);
        vec3 sky;
        vec3 horizon;

        float effCloudMode = (uCloudDebug > 2.5 && gl_FragCoord.x < uCloudDebugSplitPx) ? 0.0 : uCloudMode;

        if (effCloudMode > 0.5) {
          // True linear-space Star Fox Switch 2 sky palette calibrated for EffectComposer AgX + sRGB OETF
          vec3 zenith = mix(vec3(0.008, 0.085, 0.38), vec3(0.015, 0.075, 0.28), uBiomeMix);
          zenith = mix(zenith, vec3(0.005, 0.075, 0.44), uJungleMix);
          vec3 midSky = mix(vec3(0.035, 0.24, 0.64), vec3(0.08, 0.22, 0.46), uBiomeMix);
          midSky = mix(midSky, vec3(0.02, 0.22, 0.72), uJungleMix);
          horizon = mix(vec3(0.24, 0.50, 0.74), vec3(0.62, 0.34, 0.17), uBiomeMix);
          horizon = mix(horizon, vec3(0.18, 0.52, 0.82), uJungleMix);
          sky = mix(horizon, midSky, smoothstep(0.0, 0.26, max(y, 0.0)));
          sky = mix(sky, zenith, smoothstep(0.20, 0.85, max(y, 0.0)));

          float gWide = mix(mix(0.74, 0.78, uBiomeMix), 0.70, uJungleMix);
          float wideAmp = mix(mix(0.20, 0.30, uBiomeMix), 0.17, uJungleMix);
          float aureoleAmp = mix(mix(0.32, 0.40, uBiomeMix), 0.26, uJungleMix);
          float mieHalo = hgPhase(sunDot, gWide) * wideAmp + hgPhase(sunDot, 0.935) * aureoleAmp;
          vec3 haloTint = mix(vec3(1.0, 0.76, 0.42), vec3(1.0, 0.62, 0.28), uBiomeMix);
          haloTint = mix(haloTint, vec3(1.0, 0.90, 0.66), uJungleMix);
          sky += haloTint * mieHalo;
          sky = min(sky, vec3(0.96));
        } else {
          vec3 zenith = mix(vec3(0.09, 0.29, 0.58), vec3(0.06, 0.25, 0.57), uBiomeMix);
          zenith = mix(zenith, vec3(0.03, 0.26, 0.76), uJungleMix);
          vec3 midSky = mix(vec3(0.30, 0.54, 0.78), vec3(0.32, 0.53, 0.79), uBiomeMix);
          midSky = mix(midSky, vec3(0.11, 0.49, 0.92), uJungleMix);
          horizon = mix(vec3(0.58, 0.66, 0.77), vec3(0.84, 0.63, 0.46), uBiomeMix);
          horizon = mix(horizon, vec3(0.44, 0.77, 0.98), uJungleMix);
          sky = mix(horizon, midSky, smoothstep(0.0, 0.26, max(y, 0.0)));
          sky = mix(sky, zenith, smoothstep(0.20, 0.85, max(y, 0.0)));

          // Double-lobe Henyey-Greenstein atmospheric Mie (dustier S2 canyon, clearer S3 jungle), clamped <= 0.96.
          float gWide = mix(mix(0.72, 0.77, uBiomeMix), 0.67, uJungleMix);
          float wideAmp = mix(mix(0.32, 0.42, uBiomeMix), 0.26, uJungleMix);
          float aureoleAmp = mix(mix(0.36, 0.44, uBiomeMix), 0.30, uJungleMix);
          float mieHalo = hgPhase(sunDot, gWide) * wideAmp + hgPhase(sunDot, 0.935) * aureoleAmp;
          vec3 haloTint = mix(vec3(1.0, 0.74, 0.42), vec3(1.0, 0.65, 0.34), uBiomeMix);
          haloTint = mix(haloTint, vec3(1.0, 0.92, 0.72), uJungleMix);
          sky += haloTint * mieHalo;
          sky = min(sky, vec3(0.96));
        }

        float cloudTau = 0.0;
        float dbgFarA = 0.0;
        float dbgMidA = 0.0;
        float dbgCirA = 0.0;
        float azNormDbg = atan(dir.x, -dir.z) / 6.2831853 + 0.5;
        if (y > 0.005) {
          if (effCloudMode > 0.5 && uCloudPanoReady > 0.5) {
            // High wispy cirrus ceiling overhead (gives crisp forward flight parallax when looking up)
            if (effCloudMode > 1.5) {
              vec4 cir = evalHighCirrusCeiling(dir, sunDot);
              sky = mix(sky, cir.rgb, cir.a);
              cloudTau += cir.a * 0.45;
              dbgCirA = cir.a;
            }
            // Seamless 360-deg azimuth coordinate (continuous, 0 pop, 0 vibration, 0 seam via textureGrad!)
            float azNorm = azNormDbg;

            // Band 0 (Top): Hero Far Cumulus Horizon Wall resting directly behind horizon cliffs/mesas (0 floating gap!)
            if (y < 0.42) {
              float lvFar = (y + 0.015) / 0.41;
              vec4 farRaw = sampleCloudPanoBand(azNorm + uTime * 0.0009, lvFar, 1.0);
              float farA = farRaw.a * smoothstep(-0.01, 0.03, y) * (1.0 - smoothstep(0.36, 0.415, y));
              if (farA > 0.004) {
                vec3 farCol = gradeCloudPanoRgb(farRaw.rgb, farA, sunDot, y, 0.0);
                sky = mix(sky, farCol, farA * 0.95);
                cloudTau += farA * 1.45;
                dbgFarA = farA;
              }
            }

            // Band 1 (Bottom): Mid/High Floating Cumulus Deck (y in [0.06 .. 0.60], 2.5x parallax drift)
            if (y > 0.05 && y < 0.62) {
              float lvMid = (y - 0.06) / 0.52;
              float midDrift = uTime * 0.0023 + uScrollZ * 0.000035;
              vec4 midRaw = sampleCloudPanoBand(azNorm + midDrift + 0.37, lvMid, 0.0);
              float midA = midRaw.a * smoothstep(0.06, 0.14, y) * (1.0 - smoothstep(0.52, 0.60, y));
              if (midA > 0.004) {
                vec3 midCol = gradeCloudPanoRgb(midRaw.rgb, midA, sunDot, y, 1.0);
                sky = mix(sky, midCol, midA * 0.92);
                cloudTau += midA * 1.15;
                dbgMidA = midA;
              }
            }
          } else {
            vec4 cHigh = evalCloudLayer(dir, sunDot, 78.0, 0.00135, 0.36, 0.17);
            vec4 cLow  = evalCloudLayer(dir, sunDot, 42.0, 0.00210, 0.75, 0.53);
            sky = mix(sky, cHigh.rgb, cHigh.a);
            sky = mix(sky, cLow.rgb, cLow.a);
            cloudTau = cHigh.a * 1.15 + cLow.a * 1.45;
          }
        } else {
          vec3 abyss = mix(vec3(0.11, 0.24, 0.36), vec3(0.34, 0.23, 0.14), uBiomeMix);
          abyss = mix(abyss, vec3(0.07, 0.22, 0.24), uJungleMix);
          sky = mix(horizon, abyss, smoothstep(0.0, -0.25, y));
        }

        // Physically motivated solar disc: Eddington/Hestroffer-Magnan spectral limb darkening,
        // fwidth() angular AA, tight double-lobe HG corona, and Beer-Lambert cloud transmittance.
        // Disabled (uSunDiscScale=0) during PMREM IBL bake; capped <= ${SUN_OPTICS_SPEC.hdrCap.toFixed(2)} linear HDR for incandescent AgX core + localized 1.08 bloom.
        // Evaluate angular distance & fwidth() in UNIFORM control flow BEFORE the sunDot branch
        // to eliminate GLSL ES 3.00 2x2-quad derivative UB (intermittent reddish dotted arc at sunDot == ${SUN_OPTICS_SPEC.coronaMinDot.toFixed(2)}).
        float alpha = length(dir - uSunDir);
        float aa = clamp(fwidth(alpha) * ${SUN_OPTICS_SPEC.aaScale.toFixed(2)}, ${SUN_OPTICS_SPEC.aaMin.toFixed(4)}, ${SUN_OPTICS_SPEC.aaMax.toFixed(4)});
        if (uSunDiscScale > 0.001 && sunDot > ${SUN_OPTICS_SPEC.coronaMinDot.toFixed(2)} && y > ${SUN_OPTICS_SPEC.horizonMinY.toFixed(2)}) {
          const float SUN_RADIUS = ${SUN_OPTICS_SPEC.radiusRad.toFixed(4)};
          float sunDisc = 1.0 - smoothstep(SUN_RADIUS - aa, SUN_RADIUS + aa, alpha);
          float rNorm = clamp(alpha / SUN_RADIUS, 0.0, 1.0);
          float mu = sqrt(max(0.0, 1.0 - rNorm * rNorm));
          float muPow = pow(max(mu, 1e-4), 0.65);
          vec3 limbDark = vec3(1.0) - vec3(0.36, 0.56, 0.78) * (1.0 - muPow);

          vec3 sunTint = mix(vec3(1.0, 0.96, 0.86), vec3(1.0, 0.88, 0.68), uBiomeMix);
          sunTint = mix(sunTint, vec3(1.0, 0.99, 0.94), uJungleMix);
          vec3 coronaTint = mix(vec3(1.0, 0.78, 0.44), vec3(1.0, 0.68, 0.32), uBiomeMix);
          coronaTint = mix(coronaTint, vec3(1.0, 0.92, 0.70), uJungleMix);

          float corona = hgPhase(sunDot, 0.988) * 0.76 + hgPhase(sunDot, 0.962) * 0.30;
          float cloudTrans = clamp(exp(-cloudTau * 0.85), 0.24, 1.0);
          float horizonVis = smoothstep(-0.02, 0.03, y);
          sky += (sunTint * limbDark * (sunDisc * 2.95) + coronaTint * (corona * 0.72))
            * cloudTrans * horizonVis * uSunDiscScale;
          sky = min(sky, vec3(${SUN_OPTICS_SPEC.hdrCap.toFixed(2)}));
        }

        if (y > -0.04 && y < 0.29) {
          float uPano = fract(atan(dir.x, -dir.z) / 6.2831853 + 0.5);
          float lv = clamp((y + 0.03) / 0.31, 0.0, 1.0);
          vec4 pano = vec4(0.0);
          if (uJungleMix >= 0.999) {
            pano = sampleHorizonStrip(uPano, lv, 2.0);
          } else if (uBiomeMix >= 0.999 && uJungleMix <= 0.001) {
            pano = sampleHorizonStrip(uPano, lv, 1.0);
          } else if (uBiomeMix <= 0.001 && uJungleMix <= 0.001) {
            pano = sampleHorizonStrip(uPano, lv, 0.0);
          } else {
            vec4 pOcean = sampleHorizonStrip(uPano, lv, 0.0);
            vec4 pCanyon = sampleHorizonStrip(uPano, lv, 1.0);
            vec4 pBase = mix(pOcean, pCanyon, uBiomeMix);
            pano = uJungleMix > 0.001 ? mix(pBase, sampleHorizonStrip(uPano, lv, 2.0), uJungleMix) : pBase;
          }
          sky = mix(sky, pano.rgb, pano.a);
        }

        if (uCloudDebug > 0.5 && uCloudDebug < 1.5) {
          vec3 dbgBg = mix(vec3(0.04, 0.07, 0.14), vec3(0.09, 0.15, 0.26), smoothstep(0.0, 0.6, max(y, 0.0)));
          vec3 dbgCol = mix(dbgBg, vec3(0.68, 0.45, 0.98), dbgCirA * 0.9);
          dbgCol = mix(dbgCol, vec3(0.22, 0.78, 0.98), dbgFarA * 0.92);
          dbgCol = mix(dbgCol, vec3(0.98, 0.76, 0.24), dbgMidA * 0.92);
          float seamDist = min(azNormDbg, 1.0 - azNormDbg);
          float seamFw = max(fwidth(seamDist), 0.00025);
          float seamDash = step(0.42, fract(y * 32.0));
          float seamLine = (1.0 - smoothstep(seamFw * 0.55, seamFw * 1.55, seamDist)) * seamDash;
          float yFw = max(fwidth(y), 0.0005);
          float bandDash = step(0.42, fract(azNormDbg * 96.0));
          float horLine = (1.0 - smoothstep(yFw * 0.55, yFw * 1.55, abs(y))) * bandDash;
          float bandTop = (1.0 - smoothstep(yFw * 0.55, yFw * 1.55, abs(y - 0.41))) * bandDash;
          dbgCol = mix(dbgCol, vec3(0.20, 0.96, 0.58), seamLine * 0.55);
          dbgCol = mix(dbgCol, vec3(0.95, 0.98, 1.00), max(horLine * 0.50, bandTop * 0.38));
          sky = dbgCol;
        } else if (uCloudDebug > 2.5 && abs(gl_FragCoord.x - uCloudDebugSplitPx) < 1.5) {
          sky = vec3(0.22, 0.85, 1.00);
        }

        outColor = vec4(sky, 1.0);
      }
    `,
  });
  skyMat.customProgramCacheKey = () => 'sky-dome-360-v3';

  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(520, 24, 16), skyMat);
  skyDome.renderOrder = 50;
  skyDome.matrixAutoUpdate = false;
  skyDome.updateMatrix();
  scene.add(skyDome);

  // Pre-bake IBL Environment once at startup via PMREMGenerator and dispose temporary bake geometry.
  // Neutralize both solar disc and cloud mode during bake so IBL stays 100% invariant.
  const prevCloudMode = SHARED_CLOUD_UNIFORMS.uCloudMode.value;
  SHARED_CLOUD_UNIFORMS.uCloudMode.value = 0.0;
  const pmremGen = new THREE.PMREMGenerator(renderer);
  {
    const envScene = new THREE.Scene();
    const envDomeGeo = new THREE.SphereGeometry(80, 16, 12);
    const envDome = new THREE.Mesh(envDomeGeo, skyMat);
    envScene.add(envDome);
    const envSeaGeo = new THREE.PlaneGeometry(200, 200);
    const envSeaMat = new THREE.MeshBasicMaterial({ color: 0x1c425c });
    const envSea = new THREE.Mesh(envSeaGeo, envSeaMat);
    envSea.rotation.x = -Math.PI / 2;
    envSea.position.y = -2;
    envScene.add(envSea);
    let envRT;
    if (useCompactPmrem) {
      const cubeRT = new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType });
      const cubeCam = new THREE.CubeCamera(0.1, 120, cubeRT);
      cubeCam.update(renderer, envScene);
      envRT = pmremGen.fromCubemap(cubeRT.texture);
      cubeRT.dispose();
    } else {
      envRT = pmremGen.fromScene(envScene, 0.03);
    }
    scene.environment = envRT.texture;
    scene.environmentIntensity = settings.ibl;
    envDomeGeo.dispose();
    envSeaGeo.dispose();
    envSeaMat.dispose();
    pmremGen.dispose();
  }
  SHARED_CLOUD_UNIFORMS.uCloudMode.value = prevCloudMode;
  // Enable visible regulated HDR solar disc after PMREM IBL bake so IBL stays 100% ring-free & invariant.
  skyUniforms.uSunDiscScale.value = resolveSunMode(settings) >= 1 ? 1.0 : 0.0;

  const sunLight = new THREE.DirectionalLight(0xffcf94, 2.4);
  sunLight.position.copy(SUN_DIR).multiplyScalar(140);
  sunLight.castShadow = false;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 260;
  sunLight.shadow.camera.left = -45;
  sunLight.shadow.camera.right = 45;
  sunLight.shadow.camera.top = 35;
  sunLight.shadow.camera.bottom = -35;
  sunLight.shadow.bias = -0.0008;
  scene.add(sunLight);

  const hemiLight = new THREE.HemisphereLight(0x8bb6e0, 0x223a4e, 0.55);
  scene.add(hemiLight);

  syncWaterSwellSettings(settings);
  const oceanUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uSwellFoam: SHARED_WATER_UNIFORMS.uSwellFoam,
    uWaterShadowStrength: SHARED_WATER_UNIFORMS.uWaterShadowStrength,
    uSunDir: { value: SUN_DIR.clone() },
    uWaveNorm: { value: textures.oceanNormalMap },
    uFoamTex: { value: textures?.oceanFoamMap || textures?.oceanNormalMap || null },
    uWaterQuality: { value: settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE' ? 0.0 : 1.0 },
    uBiomeMix: { value: 0 },
    uJungleMix: { value: 0 },
  };

  const oceanMat = new THREE.MeshStandardMaterial({
    color: 0x214b66,
    roughness: 0.23,
    metalness: 0.14,
    envMapIntensity: 0.85,
    stencilWrite: false,
    stencilRef: 1,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilZPass: THREE.ReplaceStencilOp,
  });
  oceanMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = oceanUniforms.uTime;
    shader.uniforms.uScrollZ = oceanUniforms.uScrollZ;
    shader.uniforms.uSwellTime = oceanUniforms.uSwellTime;
    shader.uniforms.uSwellHeight = oceanUniforms.uSwellHeight;
    shader.uniforms.uSwellFoam = oceanUniforms.uSwellFoam;
    shader.uniforms.uWaterShadowStrength = oceanUniforms.uWaterShadowStrength;
    shader.uniforms.uSunDir = oceanUniforms.uSunDir;
    shader.uniforms.uWaveNorm = oceanUniforms.uWaveNorm;
    shader.uniforms.uFoamTex = oceanUniforms.uFoamTex;
    shader.uniforms.uWaterQuality = oceanUniforms.uWaterQuality;
    shader.uniforms.uBiomeMix = oceanUniforms.uBiomeMix;
    shader.uniforms.uJungleMix = oceanUniforms.uJungleMix;
    shader.uniforms.uSpecularAA = SHARED_SPECULAR_AA_UNIFORMS.uSpecularAA;
    shader.uniforms.uSpecularAaDebug = SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaDebug;
    shader.uniforms.uSpecularAaSplitPx = SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaSplitPx;
    bindStaticShadowUniforms(shader.uniforms);
    bindWaterReflectionUniforms(shader.uniforms);
    bindWaterRippleUniforms(shader.uniforms);
    bindExploLightUniforms(shader.uniforms);
    bindOceanCloudShadowUniforms(shader.uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uScrollZ;
        uniform float uSwellTime;
        uniform float uSwellHeight;
        uniform float uBiomeMix;
        uniform float uJungleMix;
        varying vec3 vOceanWorldPos;
        varying vec2 vOceanSwellSlope;
        varying vec2 vOceanSwellMeta;
        ${WATER_REFL_VERT_PARS}
        ${WATER_SWELL_GLSL}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 _oceanBaseWp = (modelMatrix * vec4(transformed, 1.0)).xyz;
        WaterSwellSample _oceanSwell = evalWaterSwell(
          _oceanBaseWp.x,
          _oceanBaseWp.z,
          uScrollZ,
          uSwellTime,
          uBiomeMix,
          uJungleMix,
          uSwellHeight
        );
        // oceanMesh lies in local XY rotated -PI/2 around X -> local (dx, -dz, dy) maps to world (dx, dy, dz)
        transformed += vec3(_oceanSwell.offset.x, -_oceanSwell.offset.z, _oceanSwell.offset.y);
        vOceanSwellSlope = _oceanSwell.slope;
        vOceanSwellMeta = vec2(_oceanSwell.offset.y, _oceanSwell.crest);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vOceanWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        // Anchor planar reflection projection softly to mean water plane to prevent obstacle-base tearing
        vOceanReflClip = uWaterReflMatrix * vec4(_oceanBaseWp.x, _oceanBaseWp.y + _oceanSwell.offset.y * 0.25, _oceanBaseWp.z, 1.0);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uScrollZ;
        uniform float uSwellTime;
        uniform float uSwellHeight;
        uniform float uSwellFoam;
        uniform float uWaterShadowStrength;
        uniform vec3 uSunDir;
        uniform sampler2D uWaveNorm;
        uniform sampler2D uFoamTex;
        uniform float uWaterQuality;
        uniform float uBiomeMix;
        uniform float uJungleMix;
        uniform float uSpecularAA;
        uniform float uSpecularAaDebug;
        uniform float uSpecularAaSplitPx;
        varying vec3 vOceanWorldPos;
        varying vec2 vOceanSwellSlope;
        varying vec2 vOceanSwellMeta;
        vec3 wnCachedOcean;
        float oceanSolidShadowCached;
        float oceanStaticShadowCached;
        float oceanSunSpecVisCached;
        float oceanCloudCovCached;
        float oceanCloudShadowCached;
        ${STATIC_SHADOW_FRAG_PARS}
        ${WATER_REFL_FRAG_PARS}
        WaterPlanarSample planarReflCached;
        ${WATER_RIPPLE_FRAG_PARS}
        ${EXPLO_LIGHT_FRAG_PARS}
        ${OCEAN_CLOUD_SHADOW_FRAG_PARS}
        vec3 getOceanWorldNormal() {
          float zWorld = vOceanWorldPos.z - uScrollZ;
          vec2 uvA = vec2(vOceanWorldPos.x * 0.042 + uSwellTime * 0.035, zWorld * 0.042 - uSwellTime * 0.055);
          vec2 uvB = vec2(vOceanWorldPos.x * -0.068 - uSwellTime * 0.028, zWorld * 0.068 + uSwellTime * 0.042);
          vec3 nA = texture2D(uWaveNorm, uvA).xyz * 2.0 - 1.0;
          vec3 nB = texture2D(uWaveNorm, uvB).xyz * 2.0 - 1.0;
          float waveAmp = mix(0.46, 0.20, uJungleMix);
          vec2 rpSlope = evalWaterRipplesSlope(vOceanWorldPos.x, zWorld);
          // Macro Gerstner surface normal (-dH/dx, 1, -dH/dz) layered with micro-capillary ripples
          float macroGain = mix(1.55, 1.35, uBiomeMix) * (1.0 - uJungleMix);
          vec2 macroSlope = -vOceanSwellSlope * macroGain;
          return normalize(vec3((nA.x + nB.x) * waveAmp + macroSlope.x + rpSlope.x, 1.0, (nA.y + nB.y) * waveAmp + macroSlope.y + rpSlope.y));
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `wnCachedOcean = getOceanWorldNormal();
        normal = normalize((viewMatrix * vec4(wnCachedOcean, 0.0)).xyz);`
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        bool _oSaaAllowed = (uSpecularAaDebug > 1.5)
          ? (gl_FragCoord.x < uSpecularAaSplitPx)
          : (uSpecularAA > 0.5 || uSpecularAaDebug > 0.5);
        if (_oSaaAllowed) {
          vec3 _oNdX = dFdx(normal);
          vec3 _oNdY = dFdy(normal);
          float _oNVar = min(max(dot(_oNdX, _oNdX), dot(_oNdY, _oNdY)) * 0.35, 0.18);
          material.roughness = clamp(sqrt(material.roughness * material.roughness + _oNVar), 0.0525, 1.0);
        }`
      )
      .replace(
        '#include <aomap_fragment>',
        `float _oceanFragDist = length(cameraPosition - vOceanWorldPos);
        float _waterSh = clamp(uWaterShadowStrength, 0.0, 1.0);
        float _oceanStaticRaw = evalStaticShadowFactor(vOceanWorldPos, vec3(0.0, 1.0, 0.0), _oceanFragDist);
        oceanSolidShadowCached = mix(1.0, _oceanStaticRaw, _waterSh);
        float _oceanStaticSunVis = evalDirectSunVisibility(_oceanStaticRaw);
        oceanCloudCovCached = evalOceanCloudShadowCoverage(vOceanWorldPos, uScrollZ, uTime, uSunDir, uBiomeMix, uJungleMix);
        float _effCloudSh = uCloudShadowStrength * _waterSh;
        oceanCloudShadowCached = (_effCloudSh <= 0.001 || (uCloudDebug > 2.5 && gl_FragCoord.x < uCloudDebugSplitPx))
          ? 1.0
          : (1.0 - oceanCloudCovCached * _effCloudSh);
        oceanStaticShadowCached = oceanSolidShadowCached * oceanCloudShadowCached;
        float _oceanCamH = max(cameraPosition.y - uWaterReflMeta.x, 0.0);
        planarReflCached = evalWaterPlanarReflection(wnCachedOcean, _oceanCamH, uBiomeMix, uJungleMix);
        float _oceanPlanarSunVis = evalWaterPlanarSunOcclusion(planarReflCached);
        oceanSunSpecVisCached = _oceanStaticSunVis * oceanCloudShadowCached * _oceanPlanarSunVis;
        float _oceanSkySpecOcc = _oceanStaticSunVis * _oceanPlanarSunVis;
        reflectedLight.directDiffuse *= oceanStaticShadowCached;
        reflectedLight.directSpecular *= oceanSunSpecVisCached;
        reflectedLight.indirectSpecular *= mix(${WATER_SPECULAR_OCCLUSION_SPEC.shadowIndirectFloor.toFixed(2)}, 1.0, _oceanSkySpecOcc);
        #include <aomap_fragment>`
      )
      .replace(
        '#include <dithering_fragment>',
        `vec3 wnGlint = wnCachedOcean;
        vec3 Vg = normalize(cameraPosition - vOceanWorldPos);
        vec3 Lg = normalize(uSunDir);
        vec3 Hg = normalize(Lg + Vg);
        float NdotHg = max(dot(wnGlint, Hg), 0.0);
        float _oceanSaaVar = 0.0;
        bool _oGlintSaa = (uSpecularAaDebug > 1.5)
          ? (gl_FragCoord.x < uSpecularAaSplitPx)
          : (uSpecularAA > 0.5 || uSpecularAaDebug > 0.5);
        if (_oGlintSaa) {
          vec3 _odx = dFdx(wnGlint);
          vec3 _ody = dFdy(wnGlint);
          _oceanSaaVar = min(max(dot(_odx, _odx), dot(_ody, _ody)) * 0.35, 0.16);
        }
        float a2 = 0.055 * 0.055 + _oceanSaaVar;
        float denom = (NdotHg * NdotHg * (a2 - 1.0) + 1.0);
        float ggx = a2 / (3.1415926 * denom * denom + 1e-5);
        float sparkle = clamp(ggx * 0.028, 0.0, 0.92) * oceanSunSpecVisCached;
        float ndotv = max(dot(wnGlint, Vg), 0.0);
        float fres = pow(1.0 - ndotv, 4.0);
        float waterRough = mix(0.42, 0.64, uBiomeMix);
        float waterCoherence = mix(0.72, 0.62, uBiomeMix);
        float physFresnel = evalWaterFresnel(ndotv, waterRough);
        WaterPlanarSample planarRefl = planarReflCached;
        vec3 waveSss = evalWaterWaveSss(wnGlint, Vg, Lg, uBiomeMix, uJungleMix, oceanStaticShadowCached);
        float swellH = vOceanSwellMeta.x;
        float swellCrest = vOceanSwellMeta.y;
        float swellActive = clamp(1.0 - uJungleMix, 0.0, 1.0) * clamp(uSwellHeight, 0.0, 1.0);
        waveSss *= (1.0 + smoothstep(0.05, 0.42, swellH) * 0.82 * swellActive);
        vec3 riverTint = vec3(0.42, 0.29, 0.16) * mix(${OCEAN_CLOUD_SHADOW_SPEC.solidRiverFloor.toFixed(2)}, 1.0, oceanSolidShadowCached);
        vec3 oceanShadowBase = gl_FragColor.rgb * mix(${OCEAN_CLOUD_SHADOW_SPEC.solidShadowBaseFloor.toFixed(2)}, 1.0, oceanSolidShadowCached);
        vec3 baseWater = mix(oceanShadowBase, riverTint * 0.72 + oceanShadowBase * 0.35, uBiomeMix);
        if (swellActive > 0.001) {
          vec3 macroN = normalize(vec3(-vOceanSwellSlope.x * 1.55, 1.0, -vOceanSwellSlope.y * 1.55));
          float faceLight = clamp(dot(macroN, Lg) * 0.55 + 0.55, 0.76, 1.18);
          float troughShadeRaw = mix(0.79, 1.14, smoothstep(-0.44, 0.44, swellH)) * mix(1.0, faceLight, 0.50);
          float troughShade = troughShadeRaw < 1.0 ? mix(1.0, troughShadeRaw, _waterSh) : troughShadeRaw;
          baseWater *= mix(1.0, troughShade, swellActive);
          vec3 crestBodyTint = mix(vec3(0.014, 0.088, 0.110), vec3(0.055, 0.048, 0.022), uBiomeMix);
          baseWater += crestBodyTint * smoothstep(0.09, 0.46, swellH) * swellActive * oceanStaticShadowCached;
        }
        if (planarRefl.edge > 0.001) {
          float oceanReflW = evalWaterPlanarWeight(physFresnel, waterCoherence, wnGlint, uBiomeMix, planarRefl);
          vec3 reflTinted = planarRefl.rgb * mix(vec3(0.84, 0.93, 1.00), vec3(0.86, 0.76, 0.64), uBiomeMix)
            * mix(${OCEAN_CLOUD_SHADOW_SPEC.planarReflFloor.toFixed(2)}, 1.0, oceanCloudShadowCached);
          baseWater = mix(baseWater, reflTinted, oceanReflW);
        }
        baseWater *= mix(${OCEAN_CLOUD_SHADOW_SPEC.baseTintFloor.toFixed(2)}, 1.0, oceanCloudShadowCached);
        if (swellActive > 0.001 && uSwellFoam > 0.004) {
          const float WC_TWO_PI = 6.2831853;
          const float WC_FADE_NEAR = 75.0;
          const float WC_FADE_FAR = 185.0;
          const vec2 WC_WIND_DIR = vec2(0.24, 0.9708);
          const vec2 WC_CREST_DIR = vec2(-WC_WIND_DIR.y, WC_WIND_DIR.x);
          const float WC_DRIFT_SPEED = 0.30;
          const vec2 WC_CELL_SIZE = vec2(11.0, 10.5);
          const vec2 WC_LANG_SCALE = vec2(0.11, 0.018);
          const vec2 WC_FROTH_SCALE = vec2(0.44, 0.52);
          const vec2 WC_MEANDER_FREQ = vec2(0.022, 0.055);

          float wcDist = 1.0 - smoothstep(WC_FADE_NEAR, WC_FADE_FAR, _oceanFragDist);
          vec2 localWf = vec2(dot(vOceanWorldPos.xz, WC_CREST_DIR), dot(vOceanWorldPos.xz, WC_WIND_DIR));
          vec2 dWfX = dFdx(localWf);
          vec2 dWfY = dFdy(localWf);
          if (wcDist > 0.004) {
            float zW = vOceanWorldPos.z - uScrollZ;
            // Water-body frame drifting gently with wind-driven surface current (WC_DRIFT_SPEED)
            float pAlong = dot(vec2(vOceanWorldPos.x, zW), WC_WIND_DIR) - uSwellTime * WC_DRIFT_SPEED;
            float pCross = dot(vec2(vOceanWorldPos.x, zW), WC_CREST_DIR);
            float slopeAlong = dot(vOceanSwellSlope, WC_WIND_DIR);
            float slopeCross = dot(vOceanSwellSlope, WC_CREST_DIR);

            // Tap 1: sparse sweeping Langmuir ribbons + wrapped organic warp (mod-1 scroll prevents >100km quantization)
            float meanderPh = mod(dot(localWf, WC_MEANDER_FREQ), WC_TWO_PI)
              - mod(uScrollZ * dot(vec2(WC_CREST_DIR.y, WC_WIND_DIR.y), WC_MEANDER_FREQ) + uSwellTime * (WC_DRIFT_SPEED * WC_MEANDER_FREQ.y), WC_TWO_PI);
            float meander = sin(meanderPh) * 0.24;
            vec2 langScrollOff = vec2(
              fract(uScrollZ * (WC_CREST_DIR.y * WC_LANG_SCALE.x)),
              fract(uScrollZ * (WC_WIND_DIR.y * WC_LANG_SCALE.y) + uSwellTime * (WC_DRIFT_SPEED * WC_LANG_SCALE.y))
            );
            vec2 langUv = vec2(
              localWf.x * WC_LANG_SCALE.x - langScrollOff.x + meander + slopeCross * 0.26,
              localWf.y * WC_LANG_SCALE.y - langScrollOff.y + slopeAlong * 0.07
            );
            // Tap 2: crisp aerated froth & fine cellular lace hugging per-pixel ripples (mod-1 scroll wrap)
            vec2 frothScrollOff = vec2(
              fract(uScrollZ * (WC_CREST_DIR.y * WC_FROTH_SCALE.x)),
              fract(uScrollZ * (WC_WIND_DIR.y * WC_FROTH_SCALE.y) + uSwellTime * (WC_DRIFT_SPEED * WC_FROTH_SCALE.y + 0.012))
            );
            vec2 frothUv = vec2(
              localWf.x * WC_FROTH_SCALE.x - frothScrollOff.x + wnGlint.x * 0.14,
              localWf.y * WC_FROTH_SCALE.y - frothScrollOff.y + wnGlint.z * 0.14
            );
            vec4 fLang = textureGrad(uFoamTex, langUv, dWfX * WC_LANG_SCALE, dWfY * WC_LANG_SCALE);
            vec4 fFroth = textureGrad(uFoamTex, frothUv, dWfX * WC_FROTH_SCALE, dWfY * WC_FROTH_SCALE);

            float foamQual = mix(0.78, 1.0, uWaterQuality) * uSwellFoam;

            // Water-anchored sparse whitecap sites (WC_CELL_SIZE cells) — pure FMA hash42 (0 sin() SFU ops)
            vec2 cellUv = vec2(pCross, pAlong) / WC_CELL_SIZE;
            vec2 cid = floor(cellUv);
            vec2 cf = fract(cellUv);
            vec2 cidMod = mod(cid, 256.0);
            vec4 p4 = fract(cidMod.xyxy * vec4(0.1031, 0.1030, 0.0973, 0.1099));
            p4 += dot(p4, p4.wzxy + 33.33);
            vec4 h4v = fract((p4.xxyz + p4.yzzw) * p4.zywx);
            float h1 = h4v.x;
            float h2 = h4v.y;
            float h3 = h4v.z;
            float h4 = h4v.w;

            // Sporadic Beaufort 4 site activation (~82% S1, ~92% S2 rapids) & asynchronous 9-14s lifecycle
            float siteOn = step(mix(0.18, 0.08, uBiomeMix), h1);
            float period = 9.0 + h3 * 5.0;
            float cycle = fract(uSwellTime / period + h4);
            // Stage A: crisp breaking crest burst (~2.5-3.2s) | Stage B: stationary surfactant foam decay (~5-7s)
            float stageA = siteOn * smoothstep(0.0, 0.055, cycle) * (1.0 - smoothstep(0.14, 0.30, cycle));
            float decayT = clamp(1.0 - smoothstep(0.14, 0.68, cycle), 0.0, 1.0);
            float stageB = siteOn * smoothstep(0.03, 0.11, cycle) * decayT * (0.65 + 0.35 * decayT);

            // Ragged windswept crescent ridge (elongated 4:1 along crest, NEVER a round oval/polka-dot)
            vec2 center = vec2(0.26 + h1 * 0.48, 0.26 + h2 * 0.48);
            vec2 dM = (cf - center) * WC_CELL_SIZE;
            float ageSpread = 1.0 + smoothstep(0.10, 0.65, cycle) * 0.28;
            float wRad = (1.85 + h3 * 1.15) * ageSpread;
            float activeLip = 0.0;
            float decayRaft = 0.0;
            // Tight per-site early-out skips ~80% of ocean pixels before trig/sqrt/plume ALU
            if ((stageA + stageB) > 0.004 && abs(dM.x) < (wRad * 1.35 + 1.1) && dM.y < 1.35 && dM.y > (-(1.85 + h4 * 1.1) * ageSpread - 1.1)) {
              stageA *= mix(0.74, 1.22, smoothstep(-0.20, 0.30, swellH));
              // Sinuous wave-ridge arch + strong per-pixel normal & FBM boundary carving
              float ridgeArch = sin(dM.x * 0.75 + h2 * WC_TWO_PI) * 0.34 - (dM.x * dM.x) * 0.045;
              float curveY = dM.y + ridgeArch + (fFroth.b - 0.5) * 1.15 + wnGlint.z * 0.55;
              float warpX = dM.x + (fLang.b - 0.5) * 1.10 + wnGlint.x * 0.45;
              // Razor-thin steep breaking front (curveY > 0), ragged wind-pulled foam tail behind (curveY < 0)
              float lRad = ((curveY > 0.0) ? (0.28 + h4 * 0.16) : (1.10 + h4 * 0.72)) * ageSpread;
              // Heavy organic FBM erosion destroys any elliptical silhouette completely
              float organicCarve = (0.52 - fFroth.b) * 0.85 + (0.50 - fLang.b) * 0.62 + (0.50 - fFroth.g) * 0.42;
              float shapeD = length(vec2(warpX / wRad, curveY / lRad)) + organicCarve;
              // Smooth cell-edge fade guarantees zero hard seam at max spread/erosion
              vec2 edgeDist = min(cf, 1.0 - cf);
              float edgeGuard = smoothstep(0.0, 0.07, min(edgeDist.x, edgeDist.y));

              // Narrow ragged Stage A breaking crest + wind-torn Stage B trailing foam wake & turquoise plume
              float lipFoot = (1.0 - smoothstep(0.18, 0.78, shapeD + max(-curveY, 0.0) * 0.58)) * edgeGuard;
              float raftFoot = (1.0 - smoothstep(0.24, 0.96, shapeD)) * edgeGuard;
              float plumeFoot = (1.0 - smoothstep(0.18, 1.15, shapeD - 0.10)) * edgeGuard;

              // Zone 1: organic sub-surface aerated turquoise bubble cloud trailing behind the breaking crest
              float plumeMask = clamp(
                (stageA * 0.80 + stageB * 0.96) * plumeFoot * smoothstep(0.18, 0.78, fFroth.b * 0.65 + fLang.b * 0.45)
                * wcDist * swellActive * foamQual,
                0.0,
                0.74
              );
              vec3 aquaPlumeCol = mix(vec3(0.09, 0.50, 0.60), vec3(0.56, 0.43, 0.26), uBiomeMix)
                * mix(0.52, 1.14, oceanStaticShadowCached)
                * (0.88 + 0.32 * smoothstep(0.0, 0.40, swellH));
              baseWater = mix(baseWater, aquaPlumeCol, plumeMask * mix(0.68, 0.46, uBiomeMix));

              // Zone 2: Stage A dense bubbly breaking lip + Stage B thinning wind-stretched lacy foam raft
              float lipTex = mix(smoothstep(0.24, 0.72, fFroth.g * 0.74 + fFroth.r * 0.34), 1.0, lipFoot * 0.34);
              activeLip = stageA * lipFoot * lipTex * mix(0.95, 0.80, uBiomeMix);
              // Stage B thins progressively into lacy wind-stretched foam filaments as it dissolves in place
              float decayThin = mix(0.24, 0.52, smoothstep(0.12, 0.64, cycle));
              float raftTex = smoothstep(decayThin, decayThin + 0.34, fFroth.g * 0.54 + fFroth.r * 0.46 + fLang.r * 0.22);
              decayRaft = stageB * raftFoot * raftTex * mix(0.74, 0.68, uBiomeMix);
            }

            // Zone 3: subtle Beaufort 4 Langmuir windrow wisps (gentle curved wind filaments, never a carpet)
            float wispBand = smoothstep(0.50, 0.84, fLang.b * 0.74 + fLang.g * 0.30);
            float wispLace = smoothstep(0.40, 0.78, fLang.r * 0.62 + fFroth.r * 0.38);
            float windrowFoam = wispBand * wispLace * mix(0.42, 1.0, smoothstep(-0.20, 0.32, swellH))
              * mix(0.30, 0.32, uBiomeMix);

            float wcMask = clamp((activeLip + decayRaft + windrowFoam) * wcDist * swellActive * foamQual, 0.0, 0.90);
            if (wcMask > 0.004) {
              // 3D volumetric sun/shadow foam lighting evaluated ONLY on foamy fragments (~2-5% of ocean)
              vec3 foamN = normalize(vec3(
                -vOceanSwellSlope.x * 1.4 + wnGlint.x * 0.45,
                1.0,
                -vOceanSwellSlope.y * 1.4 + wnGlint.z * 0.45
              ));
              float foamSun = clamp(dot(foamN, Lg) * 0.62 + 0.42 + (fFroth.g - 0.50) * 0.28, 0.24, 1.12);
              vec3 foamShadowTint = mix(vec3(0.48, 0.66, 0.78), vec3(0.62, 0.54, 0.44), uBiomeMix);
              vec3 foamLitTint = mix(vec3(0.98, 1.01, 1.03), vec3(0.96, 0.91, 0.81), uBiomeMix);
              vec3 foamCol = mix(foamShadowTint, foamLitTint, smoothstep(0.32, 0.96, foamSun * oceanStaticShadowCached));
              vec3 thinLaceTint = mix(vec3(0.70, 0.89, 0.96), vec3(0.84, 0.77, 0.66), uBiomeMix)
                * mix(0.55, 1.0, oceanStaticShadowCached);
              vec3 wcCol = mix(thinLaceTint, foamCol, clamp(activeLip * 1.5 + decayRaft * 0.65, 0.0, 1.0));

              baseWater = mix(baseWater, wcCol, wcMask);
              sparkle *= (1.0 - wcMask * 0.78);
              fres *= (1.0 - wcMask * 0.62);
            }
          }
        }
        float jungleLandMask = 0.0;
        if (uJungleMix > 0.001) {
          float zWorld = vOceanWorldPos.z - uScrollZ;
          float riverCenter = sin(zWorld * ${AMAZON_RIVER_SPEC.sinFreq}) * ${AMAZON_RIVER_SPEC.sinAmp.toFixed(1)} + cos(zWorld * ${AMAZON_RIVER_SPEC.cosFreq}) * ${AMAZON_RIVER_SPEC.cosAmp.toFixed(1)};
          float riverHalfW = ${AMAZON_RIVER_SPEC.baseHalfW.toFixed(1)} + ${AMAZON_RIVER_SPEC.widthAmp.toFixed(1)} * sin(zWorld * ${AMAZON_RIVER_SPEC.widthFreq});
          float bankDist = abs(vOceanWorldPos.x - riverCenter);
          float landMask = smoothstep(riverHalfW - 1.1, riverHalfW + 2.2, bankDist);
          jungleLandMask = landMask * uJungleMix;
          float mudRim = exp(-pow((bankDist - riverHalfW) / 2.2, 2.0));

          vec3 reflDir = normalize(reflect(-Vg, wnGlint));
          float ry = clamp(reflDir.y, 0.0, 1.0);
          vec3 reflSky = mix(vec3(0.42, 0.76, 0.98), vec3(0.11, 0.50, 0.92), smoothstep(0.0, 0.28, ry));
          reflSky = mix(reflSky, vec3(0.04, 0.28, 0.76), smoothstep(0.22, 0.82, ry));
          float cloudRefl = smoothstep(0.56, 0.88, sin(reflDir.x * 7.5 + uTime * 0.12) * cos(reflDir.z * 5.0 - uScrollZ * 0.008) * 0.5 + 0.5);
          reflSky += vec3(0.26, 0.28, 0.30) * cloudRefl * smoothstep(0.08, 0.45, ry);

          float bankProx = smoothstep(3.0, 16.0, bankDist) + smoothstep(0.22, 0.88, abs(reflDir.x)) * 0.65;
          float crownWave = 0.05 * sin(zWorld * 0.12 + vOceanWorldPos.x * 0.16) + 0.025 * cos(zWorld * 0.29 - vOceanWorldPos.x * 0.21);
          float canopyEdge = clamp(0.07 + bankProx * 0.26 + crownWave, 0.03, 0.48);
          float treeMask = 1.0 - smoothstep(canopyEdge - 0.025, canopyEdge + 0.025, ry);
          float leafMottle = 0.5 + 0.5 * sin(zWorld * 0.23 + vOceanWorldPos.x * 0.35 + wnGlint.x * 4.0);
          vec3 reflTree = mix(vec3(0.06, 0.30, 0.10), vec3(0.32, 0.62, 0.16), leafMottle);
          vec3 reflEnv = mix(reflSky, reflTree, treeMask * 0.94);
          if (planarRefl.edge > 0.001) {
            reflEnv = mix(reflEnv, planarRefl.rgb * vec3(0.86, 0.92, 0.84), planarRefl.edge * 0.88);
          }

          // S3 Guiana Amazon (CDOM tannins + clay silt): dark tea-emerald river body + contact-hardened object reflections
          float jSkyFres = clamp(evalWaterFresnel(ndotv, 0.50) * 0.82 + 0.04, 0.04, 0.38);
          float jObjBoost = mix(0.0, mix(0.06, 0.34, planarRefl.clarity), planarRefl.objMask * planarRefl.edge);
          float jFres = clamp(max(jSkyFres, jObjBoost), 0.04, 0.48);
          vec3 deepRiver = mix(vec3(0.05, 0.14, 0.12), vec3(0.26, 0.19, 0.10), mudRim * 0.68);
          vec3 riverCol = mix(deepRiver, reflEnv, jFres);

          float crownA = sin(vOceanWorldPos.x * 0.18 + sin(zWorld * 0.11) * 1.4) * cos(zWorld * 0.15);
          float crownB = sin(vOceanWorldPos.x * 0.48 - zWorld * 0.41) * 0.5 + 0.5;
          float grassBlade = sin(vOceanWorldPos.x * 2.1 + zWorld * 1.7) * cos(vOceanWorldPos.x * 1.3 - zWorld * 2.4) * 0.5 + 0.5;
          float earthPatch = smoothstep(0.36, 0.82, sin(vOceanWorldPos.x * 0.13 + 0.6 - zWorld * 0.09) * cos(zWorld * 0.12 + vOceanWorldPos.x * 0.07) * 0.5 + 0.5);
          float canopyShade = clamp(0.45 + 0.28 * crownA + 0.18 * crownB + 0.16 * grassBlade, 0.0, 1.0);
          vec3 deepForest = vec3(0.09, 0.26, 0.09);
          vec3 sunGrass = vec3(0.30, 0.56, 0.14);
          vec3 meadowRim = vec3(0.40, 0.66, 0.19);
          vec3 amazonSoil = vec3(0.45, 0.31, 0.16);
          vec3 landCol = mix(deepForest, sunGrass, canopyShade);
          landCol = mix(landCol, meadowRim, smoothstep(riverHalfW + 14.0, riverHalfW + 1.0, bankDist) * 0.62);
          landCol = mix(landCol, amazonSoil, earthPatch * 0.42 + wnGlint.x * 0.12);
          landCol = mix(landCol, amazonSoil * 1.04, mudRim * 0.72);
          // Progressive wet-shore sand band: capillary darkening + damp sky/canopy sheen fading into dry bank
          float shoreNoise = sin(zWorld * 0.42 + vOceanWorldPos.x * 0.65) * 0.35
            + cos(zWorld * 0.85 - vOceanWorldPos.x * 0.50) * 0.18;
          float wetShoreBand = (1.0 - smoothstep(riverHalfW + 0.1, riverHalfW + 3.2, bankDist + shoreNoise))
            * smoothstep(riverHalfW - 1.3, riverHalfW + 0.3, bankDist + shoreNoise);
          landCol *= mix(1.0, 0.62, wetShoreBand);
          float wetSheen = wetShoreBand * clamp(0.14 + 0.24 * evalWaterFresnel(ndotv, 0.28), 0.0, 0.32);
          landCol = mix(landCol, reflEnv * 0.92, wetSheen);
          vec3 jungleSurface = mix(riverCol, landCol, landMask)
            * mix(${OCEAN_CLOUD_SHADOW_SPEC.solidJungleFloor.toFixed(2)}, 1.0, oceanSolidShadowCached)
            * mix(${OCEAN_CLOUD_SHADOW_SPEC.baseTintFloor.toFixed(2)}, 1.0, oceanCloudShadowCached);
          baseWater = mix(baseWater, jungleSurface, uJungleMix);
          sparkle *= (1.0 - jungleLandMask);
          fres *= (1.0 - jungleLandMask);
        }
        gl_FragColor.rgb = baseWater + waveSss * (1.0 - jungleLandMask);
        vec3 glintCol = mix(vec3(1.0, 0.72, 0.32), vec3(1.0, 0.78, 0.46), uBiomeMix);
        glintCol = mix(glintCol, vec3(1.0, 0.94, 0.76), uJungleMix);
        gl_FragColor.rgb += glintCol * (sparkle + fres * pow(max(dot(Lg, -Vg), 0.0), 6.0) * 0.25 * oceanSunSpecVisCached);
        gl_FragColor.rgb += evalExploSurfaceLight(vOceanWorldPos, wnGlint, Vg, jungleLandMask);
        if (uWaterReflMeta.y > 0.5) {
          gl_FragColor.rgb = mix(planarRefl.rgb, gl_FragColor.rgb, jungleLandMask);
        } else if (uWaterPenDebug > 0.5) {
          vec3 _penDbgCol = evalWaterPenDebugColor(vOceanWorldPos.x, vOceanWorldPos.z - uScrollZ);
          #if defined(USE_FOG) && !defined(FOG_EXP2)
            float _penFogF = smoothstep(fogNear, fogFar, vFogDepth);
            _penDbgCol = mix(_penDbgCol, fogColor, _penFogF * 0.90);
          #endif
          gl_FragColor.rgb = mix(
            _penDbgCol,
            gl_FragColor.rgb,
            jungleLandMask
          );
        }
        if (uSpecularAaDebug > 0.5 && uSpecularAaDebug < 1.5) {
          float _ov = clamp(_oceanSaaVar / 0.16, 0.0, 1.0);
          vec3 _ovLo = mix(vec3(0.04, 0.07, 0.14), vec3(0.06, 0.78, 0.94), clamp(_ov * 2.0, 0.0, 1.0));
          vec3 _ovHi = mix(vec3(0.98, 0.84, 0.12), vec3(1.0, 0.18, 0.12), clamp((_ov - 0.5) * 2.0, 0.0, 1.0));
          gl_FragColor.rgb = mix(_ovLo, _ovHi, step(0.5, _ov));
        } else if (uStaticShadowParams.w > 0.5 || uStaticShadowDebugOpt.x > 0.5) {
          gl_FragColor.rgb = evalStaticShadowDebugColor(vOceanWorldPos, oceanStaticShadowCached);
        } else if (uStaticShadowDebugOpt.w > 0.5) {
          gl_FragColor.rgb = evalWaterRoleDebugColor(gl_FragColor.rgb, oceanStaticShadowCached);
        }
        if (uCloudDebug > 0.5 && uCloudDebug < 1.5) {
          gl_FragColor.rgb *= 0.35;
        } else if (uCloudDebug > 1.5 && uCloudDebug < 2.5) {
          vec3 _cldShDbg = evalOceanCloudShadowDebugColor(oceanCloudCovCached, uCloudShadowStrength * _waterSh);
          gl_FragColor.rgb = mix(_cldShDbg, gl_FragColor.rgb, jungleLandMask);
        } else if (uCloudDebug > 2.5 && abs(gl_FragCoord.x - uCloudDebugSplitPx) < 1.5) {
          gl_FragColor.rgb = vec3(0.22, 0.85, 1.00);
        }
        #include <dithering_fragment>`
      );
  };
  oceanMat.customProgramCacheKey = () => 'ocean-ggx-v4-refl';

  const oceanMesh = new THREE.Mesh(buildOceanSurfaceGeometry(settings?.preset, gpuProfile), oceanMat);
  oceanMesh.rotation.x = -Math.PI / 2;
  oceanMesh.position.set(0, 0, -60);
  oceanMesh.receiveShadow = true;
  oceanMesh.renderOrder = 10;
  oceanMesh.matrixAutoUpdate = false;
  oceanMesh.updateMatrix();
  scene.add(oceanMesh);

  vistaBackdrop = createBiomeVistaRings(scene, { deferBiomeRings: deferBiomeStrips });

  const fogOcean = new THREE.Color(BIOME_LIGHTING_PALETTE[1].fog);
  const fogCanyon = new THREE.Color(BIOME_LIGHTING_PALETTE[2].fog);
  const fogJungle = new THREE.Color(BIOME_LIGHTING_PALETTE[3].fog);
  const sunOcean = new THREE.Color(BIOME_LIGHTING_PALETTE[1].sun);
  const sunCanyon = new THREE.Color(BIOME_LIGHTING_PALETTE[2].sun);
  const sunJungle = new THREE.Color(BIOME_LIGHTING_PALETTE[3].sun);
  const hemiSkyOcean = new THREE.Color(BIOME_LIGHTING_PALETTE[1].hemiSky);
  const hemiSkyCanyon = new THREE.Color(BIOME_LIGHTING_PALETTE[2].hemiSky);
  const hemiSkyJungle = new THREE.Color(BIOME_LIGHTING_PALETTE[3].hemiSky);
  const hemiGndOcean = new THREE.Color(BIOME_LIGHTING_PALETTE[1].hemiGround);
  const hemiGndCanyon = new THREE.Color(BIOME_LIGHTING_PALETTE[2].hemiGround);
  const hemiGndJungle = new THREE.Color(BIOME_LIGHTING_PALETTE[3].hemiGround);

  function updateBiome(canyonMix, jungleMix = 0, plateauY = 0) {
    if (canyonMix > 0 || jungleMix > 0) hydrateHorizonStrips();
    skyUniforms.uBiomeMix.value = canyonMix;
    skyUniforms.uJungleMix.value = jungleMix;
    oceanUniforms.uBiomeMix.value = canyonMix;
    oceanUniforms.uJungleMix.value = jungleMix;
    vistaBackdrop.update(canyonMix, jungleMix, plateauY);
    syncWaterlineUniforms(plateauY);
    if (scene.fog) scene.fog.color.copy(fogOcean).lerp(fogCanyon, canyonMix).lerp(fogJungle, jungleMix);
    syncWaterShaderUniforms(
      oceanUniforms.uTime.value,
      oceanUniforms.uScrollZ.value,
      scene.fog,
      canyonMix,
      jungleMix
    );
    sunLight.color.copy(sunOcean).lerp(sunCanyon, canyonMix).lerp(sunJungle, jungleMix);
    hemiLight.color.copy(hemiSkyOcean).lerp(hemiSkyCanyon, canyonMix).lerp(hemiSkyJungle, jungleMix);
    hemiLight.groundColor.copy(hemiGndOcean).lerp(hemiGndCanyon, canyonMix).lerp(hemiGndJungle, jungleMix);
  }

  return {
    skyUniforms,
    oceanUniforms,
    oceanMat,
    skyMat,
    sunLight,
    hemiLight,
    skyDome,
    oceanMesh,
    vistaRings: vistaBackdrop.rings,
    updateBiome,
    hydrateHorizonStrips,
  };
}
