import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';
import { resolveSunMode } from '../core/settings.js';
import { AMAZON_RIVER_SPEC } from '../core/waterSurface.js';
import { BIOME_LIGHTING_PALETTE } from './palette.js';
import { buildHorizonPanoramaTexture, createBiomeVistaRings } from './backdrop.js';
import { syncWaterShaderUniforms } from './waterShaders.js';
import { SHARED_SPECULAR_AA_UNIFORMS, syncWaterlineUniforms } from './materials.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadows.js';
import { WATER_REFL_VERT_PARS, WATER_REFL_FRAG_PARS, bindWaterReflectionUniforms } from './waterReflections.js';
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

function samplePerlinPeriodic(x, y, period, lut) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const isPow2 = (period & (period - 1)) === 0;
  const px0 = isPow2 ? ix & (period - 1) : ((ix % period) + period) % period;
  const py0 = isPow2 ? iy & (period - 1) : ((iy % period) + period) % period;
  const px1 = px0 + 1 === period ? 0 : px0 + 1;
  const py1 = py0 + 1 === period ? 0 : py0 + 1;

  const o00 = (py0 * period + px0) * 2;
  const o10 = (py0 * period + px1) * 2;
  const o01 = (py1 * period + px0) * 2;
  const o11 = (py1 * period + px1) * 2;

  const d00 = lut[o00] * fx + lut[o00 + 1] * fy;
  const d10 = lut[o10] * (fx - 1) + lut[o10 + 1] * fy;
  const d01 = lut[o01] * fx + lut[o01 + 1] * (fy - 1);
  const d11 = lut[o11] * (fx - 1) + lut[o11 + 1] * (fy - 1);

  const nx0 = d00 + (d10 - d00) * ux;
  const nx1 = d01 + (d11 - d01) * ux;
  const val = (nx0 + (nx1 - nx0) * uy) * 1.35 + 0.5;
  return val < 0 ? 0 : val > 1 ? 1 : val;
}

const CLOUD_OCTAVE_FREQS = [4, 8, 16, 32, 64];

function clampByte(v) {
  const n = Math.round(v * 255);
  if (n < 0) return 0;
  return n > 255 ? 255 : n;
}

function evalCloudDensity(u, v, octaveLuts) {
  let sum = 0;
  let amp = 0.52;
  for (let o = 0; o < 5; o++) {
    const freq = CLOUD_OCTAVE_FREQS[o];
    const pn = samplePerlinPeriodic(u * freq, v * freq, freq, octaveLuts[o]);
    const billow = 1.0 - Math.abs(pn * 2.0 - 1.0);
    sum += amp * (pn * 0.55 + billow * 0.45);
    amp *= 0.49;
  }
  return sum;
}

/**
 * Builds a seamless tileable 512x512 RGBA8 cloud FBM DataTexture once at startup
 * (R = 5-octave Perlin-Billow density, G = fine wisp detail) using precomputed
 * per-octave gradient tables (zero per-pixel allocations, bit-for-bit ISO output).
 */
function buildCloudNoiseTexture(size = 512) {
  const data = new Uint8Array(size * size * 4);
  const octaveLuts = CLOUD_OCTAVE_FREQS.map(buildPeriodicGradTable);
  const wispLut12 = buildPeriodicGradTable(12);
  const wispLut24 = buildPeriodicGradTable(24);
  const invSize = 1 / size;

  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const rowOff = y * size * 4;
    for (let x = 0; x < size; x++) {
      const u = x * invSize;
      const sum = evalCloudDensity(u, v, octaveLuts);
      const wispA = samplePerlinPeriodic(u * 12, v * 12, 12, wispLut12);
      const wispB = samplePerlinPeriodic(u * 24 + 0.3, v * 24 + 0.7, 24, wispLut24);
      const wisp = wispA * 0.65 + (1.0 - Math.abs(wispB * 2.0 - 1.0)) * 0.35;

      const idx = rowOff + x * 4;
      data[idx] = clampByte(sum);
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
 * Sets up the procedural Rayleigh/Mie + pre-baked Perlin-Billow sky dome,
 * pre-baked PMREM IBL environment, directional/hemisphere lights, and
 * GGX sun-glitter cerulean ocean.
 */
export function createEnvironment(scene, renderer, textures, settings, gpuProfile = null) {
  const isCompact = settings?.preset === 'MOBILE' || settings?.preset === 'LEGACY';
  const useCompactPmrem = isCompact || (gpuProfile?.policy?.pmremSize ?? 256) <= 64;
  const cloudTex = buildCloudNoiseTexture(isCompact ? 256 : 512);
  const horizonTex = buildHorizonPanoramaTexture(isCompact ? 512 : 1024, isCompact ? 64 : 128);
  const skyUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSunDir: { value: SUN_DIR.clone() },
    uSunDiscScale: { value: 0 },
    uCloudTex: { value: cloudTex },
    uCloudPano: SHARED_CLOUD_UNIFORMS.uCloudPano,
    uCloudPanoReady: SHARED_CLOUD_UNIFORMS.uCloudPanoReady,
    uCloudMode: SHARED_CLOUD_UNIFORMS.uCloudMode,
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

        if (uCloudMode > 0.5) {
          // Star Fox Switch 2 vibrant cerulean sky palette (S1 bright azure, S2 warm canyon, S3 deep tropical)
          vec3 zenith = mix(vec3(0.04, 0.32, 0.76), vec3(0.06, 0.27, 0.62), uBiomeMix);
          zenith = mix(zenith, vec3(0.03, 0.29, 0.80), uJungleMix);
          vec3 midSky = mix(vec3(0.18, 0.58, 0.92), vec3(0.30, 0.54, 0.80), uBiomeMix);
          midSky = mix(midSky, vec3(0.11, 0.53, 0.95), uJungleMix);
          horizon = mix(vec3(0.56, 0.81, 0.95), vec3(0.86, 0.65, 0.47), uBiomeMix);
          horizon = mix(horizon, vec3(0.46, 0.80, 0.98), uJungleMix);
          sky = mix(horizon, midSky, smoothstep(0.0, 0.26, max(y, 0.0)));
          sky = mix(sky, zenith, smoothstep(0.20, 0.85, max(y, 0.0)));

          float gWide = mix(mix(0.72, 0.77, uBiomeMix), 0.67, uJungleMix);
          float wideAmp = mix(mix(0.28, 0.40, uBiomeMix), 0.24, uJungleMix);
          float aureoleAmp = mix(mix(0.34, 0.42, uBiomeMix), 0.28, uJungleMix);
          float mieHalo = hgPhase(sunDot, gWide) * wideAmp + hgPhase(sunDot, 0.935) * aureoleAmp;
          vec3 haloTint = mix(vec3(1.0, 0.78, 0.48), vec3(1.0, 0.66, 0.34), uBiomeMix);
          haloTint = mix(haloTint, vec3(1.0, 0.92, 0.72), uJungleMix);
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
        if (y > 0.005) {
          if (uCloudMode > 0.5 && uCloudPanoReady > 0.5) {
            // High wispy cirrus ceiling overhead (gives crisp forward flight parallax when looking up)
            if (uCloudMode > 1.5) {
              vec4 cir = evalHighCirrusCeiling(dir, sunDot);
              sky = mix(sky, cir.rgb, cir.a);
              cloudTau += cir.a * 0.45;
            }
            // Seamless 360-deg azimuth coordinate (continuous, 0 pop, 0 vibration, 0 seam via textureGrad!)
            float azNorm = atan(dir.x, -dir.z) / 6.2831853 + 0.5;

            // Band 0 (Top): Hero Far Cumulus Horizon Wall resting directly behind horizon cliffs/mesas (0 floating gap!)
            if (y < 0.42) {
              float lvFar = (y + 0.015) / 0.41;
              vec4 farRaw = sampleCloudPanoBand(azNorm + uTime * 0.0009, lvFar, 1.0);
              float farA = farRaw.a * smoothstep(-0.01, 0.03, y) * (1.0 - smoothstep(0.36, 0.415, y));
              if (farA > 0.004) {
                vec3 farCol = gradeCloudPanoRgb(farRaw.rgb, farA, sunDot, y, 0.0);
                sky = mix(sky, farCol, farA * 0.95);
                cloudTau += farA * 1.45;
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
        // Disabled (uSunDiscScale=0) during PMREM IBL bake; capped <= 3.40 linear HDR for incandescent AgX core + localized 1.08 bloom.
        if (uSunDiscScale > 0.001 && sunDot > 0.94 && y > -0.02) {
          const float SUN_RADIUS = 0.0215;
          float alpha = length(dir - uSunDir);
          float aa = max(fwidth(alpha) * 1.25, 0.0011);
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
          sky = min(sky, vec3(3.40));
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

  const oceanUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSunDir: { value: SUN_DIR.clone() },
    uWaveNorm: { value: textures.oceanNormalMap },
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
  oceanMat.defines = oceanMat.defines || {};
  oceanMat.userData = oceanMat.userData || {};
  oceanMat.userData.legacyShadowFastManaged = true;
  if (settings?.preset === 'LEGACY') {
    oceanMat.defines.USE_LEGACY_WATER = 1;
    oceanMat.defines.USE_LEGACY_SHADOW_FAST = 1;
  }
  oceanMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = oceanUniforms.uTime;
    shader.uniforms.uScrollZ = oceanUniforms.uScrollZ;
    shader.uniforms.uSunDir = oceanUniforms.uSunDir;
    shader.uniforms.uWaveNorm = oceanUniforms.uWaveNorm;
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
      .replace('#include <common>', `#include <common>\nvarying vec3 vOceanWorldPos;\n${WATER_REFL_VERT_PARS}`)
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vOceanWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vOceanReflClip = uWaterReflMatrix * vec4(vOceanWorldPos, 1.0);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uScrollZ;
        uniform vec3 uSunDir;
        uniform sampler2D uWaveNorm;
        uniform float uBiomeMix;
        uniform float uJungleMix;
        uniform float uSpecularAA;
        uniform float uSpecularAaDebug;
        uniform float uSpecularAaSplitPx;
        varying vec3 vOceanWorldPos;
        vec3 wnCachedOcean;
        float oceanStaticShadowCached;
        ${STATIC_SHADOW_FRAG_PARS}
        ${WATER_REFL_FRAG_PARS}
        ${WATER_RIPPLE_FRAG_PARS}
        ${EXPLO_LIGHT_FRAG_PARS}
        ${OCEAN_CLOUD_SHADOW_FRAG_PARS}
        vec3 getOceanWorldNormal() {
          float zWorld = vOceanWorldPos.z - uScrollZ;
          vec2 uvA = vec2(vOceanWorldPos.x * 0.042 + uTime * 0.035, zWorld * 0.042 - uTime * 0.055);
          vec3 nA = texture2D(uWaveNorm, uvA).xyz * 2.0 - 1.0;
          float waveAmp = mix(0.48, 0.20, uJungleMix);
          #ifdef USE_LEGACY_WATER
            return normalize(vec3(nA.x * waveAmp, 1.0, nA.y * waveAmp));
          #else
            vec2 uvB = vec2(vOceanWorldPos.x * -0.068 - uTime * 0.028, zWorld * 0.068 + uTime * 0.042);
            vec3 nB = texture2D(uWaveNorm, uvB).xyz * 2.0 - 1.0;
            vec2 rpSlope = evalWaterRipplesSlope(vOceanWorldPos.x, zWorld);
            return normalize(vec3((nA.x + nB.x) * waveAmp + rpSlope.x, 1.0, (nA.y + nB.y) * waveAmp + rpSlope.y));
          #endif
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
        #ifndef USE_LEGACY_WATER
          bool _oSaaAllowed = (uSpecularAaDebug > 1.5)
            ? (gl_FragCoord.x < uSpecularAaSplitPx)
            : (uSpecularAA > 0.5 || uSpecularAaDebug > 0.5);
          if (_oSaaAllowed) {
            vec3 _oNdX = dFdx(normal);
            vec3 _oNdY = dFdy(normal);
            float _oNVar = min(max(dot(_oNdX, _oNdX), dot(_oNdY, _oNdY)) * 0.35, 0.18);
            material.roughness = clamp(sqrt(material.roughness * material.roughness + _oNVar), 0.0525, 1.0);
          }
        #endif`
      )
      .replace(
        '#include <aomap_fragment>',
        `float _oceanFragDist = length(cameraPosition - vOceanWorldPos);
        oceanStaticShadowCached = evalStaticShadowFactor(vOceanWorldPos, vec3(0.0, 1.0, 0.0), _oceanFragDist);
        oceanStaticShadowCached *= evalOceanCloudShadow(vOceanWorldPos, uScrollZ, uTime, uSunDir, uBiomeMix, uJungleMix);
        reflectedLight.directDiffuse *= oceanStaticShadowCached;
        reflectedLight.directSpecular *= oceanStaticShadowCached;
        #include <aomap_fragment>`
      )
      .replace(
        '#include <dithering_fragment>',
        `#ifdef USE_LEGACY_WATER
          vec3 wnGlint = wnCachedOcean;
          vec3 Vg = normalize(cameraPosition - vOceanWorldPos);
          vec3 Lg = normalize(uSunDir);
          vec3 Hg = normalize(Lg + Vg);
          float NdotHg = max(dot(wnGlint, Hg), 0.0);
          float sparkle = clamp(pow(NdotHg, 48.0) * 0.55, 0.0, 0.72) * oceanStaticShadowCached;
          float ndotv = max(dot(wnGlint, Vg), 0.0);
          float waterRough = mix(0.42, 0.64, uBiomeMix);
          float physFresnel = evalWaterFresnel(ndotv, waterRough);
          // Eco-Legacy 1-fetch hardware-bilinear planar reflection (0 blur pyramid passes)
          vec3 ecoReflRgb = vec3(0.0);
          float ecoReflEdge = 0.0;
          float ecoObjMask = 0.0;
          if (uWaterReflParams.y > 0.5 && vOceanReflClip.w > 0.001) {
            vec2 rawUv = (vOceanReflClip.xy / vOceanReflClip.w) * 0.5 + 0.5;
            if (rawUv.x > 0.0 && rawUv.x < 1.0 && rawUv.y > 0.0 && rawUv.y < 1.0) {
              vec2 distUv = clamp(rawUv + wnGlint.xz * (uWaterReflParams.z * mix(1.0, 0.72, uJungleMix)), vec2(0.006), vec2(0.994));
              ecoReflEdge = smoothstep(0.0, 0.06, distUv.x) * smoothstep(0.0, 0.06, 1.0 - distUv.x)
                * smoothstep(0.0, 0.06, distUv.y) * smoothstep(0.0, 0.06, 1.0 - distUv.y);
              vec4 reflTap = texture2D(uWaterReflMap, distUv);
              ecoReflRgb = reflTap.rgb;
              ecoObjMask = smoothstep(0.99, 0.86, reflTap.a);
            }
          }
          vec3 riverTint = vec3(0.42, 0.29, 0.16) * mix(0.44, 1.0, oceanStaticShadowCached);
          vec3 oceanShadowBase = gl_FragColor.rgb * mix(0.64, 1.0, oceanStaticShadowCached);
          vec3 baseWater = mix(oceanShadowBase, riverTint * 0.72 + oceanShadowBase * 0.35, uBiomeMix);
          if (ecoReflEdge > 0.001) {
            float skyW = clamp(physFresnel * mix(0.72, 0.62, uBiomeMix) * uWaterReflParams.x, 0.0, mix(0.42, 0.24, uBiomeMix));
            float objW = clamp(max(physFresnel * mix(1.10, 0.90, uBiomeMix), mix(0.32, 0.24, uBiomeMix)) * uWaterReflParams.x, 0.0, mix(0.54, 0.38, uBiomeMix));
            float reflW = mix(skyW, objW, ecoObjMask) * ecoReflEdge;
            vec3 reflTinted = ecoReflRgb * mix(vec3(0.84, 0.93, 1.00), vec3(0.86, 0.76, 0.64), uBiomeMix);
            baseWater = mix(baseWater, reflTinted, reflW);
          }
          float jungleLandMask = 0.0;
          if (uJungleMix > 0.001) {
            float zWorld = vOceanWorldPos.z - uScrollZ;
            float riverCenter = sin(zWorld * ${AMAZON_RIVER_SPEC.sinFreq}) * ${AMAZON_RIVER_SPEC.sinAmp.toFixed(1)} + cos(zWorld * ${AMAZON_RIVER_SPEC.cosFreq}) * ${AMAZON_RIVER_SPEC.cosAmp.toFixed(1)};
            float riverHalfW = ${AMAZON_RIVER_SPEC.baseHalfW.toFixed(1)} + ${AMAZON_RIVER_SPEC.widthAmp.toFixed(1)} * sin(zWorld * ${AMAZON_RIVER_SPEC.widthFreq});
            float bankDist = abs(vOceanWorldPos.x - riverCenter);
            float landMask = smoothstep(riverHalfW - 1.1, riverHalfW + 2.2, bankDist);
            jungleLandMask = landMask * uJungleMix;
            vec3 riverBase = vec3(0.06, 0.16, 0.13);
            vec3 riverRefl = ecoReflEdge > 0.001
              ? ecoReflRgb * vec3(0.86, 0.92, 0.84)
              : mix(vec3(0.18, 0.44, 0.56), vec3(0.10, 0.34, 0.14), smoothstep(2.0, 14.0, bankDist));
            float jFres = clamp(max(evalWaterFresnel(ndotv, 0.50) * 0.82 + 0.05, ecoObjMask * ecoReflEdge * 0.30), 0.05, 0.46);
            vec3 riverCol = mix(riverBase, riverRefl, jFres);
            vec3 landCol = mix(vec3(0.11, 0.31, 0.11), vec3(0.32, 0.56, 0.16), clamp(0.5 + wnGlint.x * 1.4, 0.0, 1.0));
            // Wet-shore capillary darkening & damp optical sheen along Amazon riverbanks
            float wetShore = (1.0 - smoothstep(riverHalfW + 0.1, riverHalfW + 3.0, bankDist)) * smoothstep(riverHalfW - 1.2, riverHalfW + 0.3, bankDist);
            landCol = mix(landCol * mix(1.0, 0.64, wetShore), riverRefl * 0.90, wetShore * 0.22);
            vec3 jungleSurface = mix(riverCol, landCol, landMask) * mix(0.46, 1.0, oceanStaticShadowCached);
            baseWater = mix(baseWater, jungleSurface, uJungleMix);
            sparkle *= (1.0 - jungleLandMask);
          }
          vec3 waveSss = evalWaterWaveSss(wnGlint, Vg, Lg, uBiomeMix, uJungleMix, oceanStaticShadowCached);
          vec3 glintCol = mix(vec3(1.0, 0.74, 0.36), vec3(1.0, 0.90, 0.72), uJungleMix);
          gl_FragColor.rgb = baseWater + waveSss * (1.0 - jungleLandMask) + glintCol * sparkle;
        #else
        vec3 wnGlint = wnCachedOcean;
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
        float sparkle = clamp(ggx * 0.028, 0.0, 0.92) * oceanStaticShadowCached;
        float ndotv = max(dot(wnGlint, Vg), 0.0);
        float camHeightAboveWater = max(cameraPosition.y - uWaterReflMeta.x, 0.0);
        float fres = pow(1.0 - ndotv, 4.0);
        // Scientifically grounded terrestrial water optics (IOR 1.333 -> F0 = 0.0204):
        // S1 Ocean (Beaufort 4 chop): roughness=0.42, coherence=0.72 -> sky Fresnel preserved, objects Thales-blurred
        // S2 Red Canyon River (Fe-oxide silt rapids): roughness=0.64, coherence=0.62 -> turbid silt with grounded pier reflections
        float waterRough = mix(0.42, 0.64, uBiomeMix);
        float waterCoherence = mix(0.72, 0.62, uBiomeMix);
        float physFresnel = evalWaterFresnel(ndotv, waterRough);
        WaterPlanarSample planarRefl = evalWaterPlanarReflection(wnGlint, camHeightAboveWater, uBiomeMix, uJungleMix);
        vec3 waveSss = evalWaterWaveSss(wnGlint, Vg, Lg, uBiomeMix, uJungleMix, oceanStaticShadowCached);
        vec3 riverTint = vec3(0.42, 0.29, 0.16) * mix(0.44, 1.0, oceanStaticShadowCached);
        vec3 oceanShadowBase = gl_FragColor.rgb * mix(0.64, 1.0, oceanStaticShadowCached);
        vec3 baseWater = mix(oceanShadowBase, riverTint * 0.72 + oceanShadowBase * 0.35, uBiomeMix);
        if (planarRefl.edge > 0.001) {
          float oceanReflW = evalWaterPlanarWeight(physFresnel, waterCoherence, wnGlint, uBiomeMix, planarRefl);
          vec3 reflTinted = planarRefl.rgb * mix(vec3(0.84, 0.93, 1.00), vec3(0.86, 0.76, 0.64), uBiomeMix);
          baseWater = mix(baseWater, reflTinted, oceanReflW);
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
          vec3 jungleSurface = mix(riverCol, landCol, landMask) * mix(0.46, 1.0, oceanStaticShadowCached);
          baseWater = mix(baseWater, jungleSurface, uJungleMix);
          sparkle *= (1.0 - jungleLandMask);
          fres *= (1.0 - jungleLandMask);
        }
        gl_FragColor.rgb = baseWater + waveSss * (1.0 - jungleLandMask);
        vec3 glintCol = mix(vec3(1.0, 0.72, 0.32), vec3(1.0, 0.78, 0.46), uBiomeMix);
        glintCol = mix(glintCol, vec3(1.0, 0.94, 0.76), uJungleMix);
        gl_FragColor.rgb += glintCol * (sparkle + fres * pow(max(dot(Lg, -Vg), 0.0), 6.0) * 0.25 * oceanStaticShadowCached);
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
        #endif
        #include <dithering_fragment>`
      );
  };
  oceanMat.customProgramCacheKey = () =>
    oceanMat.defines?.USE_LEGACY_WATER ? 'ocean-legacy-v1' : 'ocean-ggx-v4-refl';

  const oceanMesh = new THREE.Mesh(new THREE.PlaneGeometry(920, 920, 1, 1), oceanMat);
  oceanMesh.rotation.x = -Math.PI / 2;
  oceanMesh.position.set(0, 0, -60);
  oceanMesh.receiveShadow = true;
  oceanMesh.renderOrder = 10;
  oceanMesh.matrixAutoUpdate = false;
  oceanMesh.updateMatrix();
  scene.add(oceanMesh);

  const vistaBackdrop = createBiomeVistaRings(scene);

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
    skyUniforms.uBiomeMix.value = canyonMix;
    skyUniforms.uJungleMix.value = jungleMix;
    oceanUniforms.uBiomeMix.value = canyonMix;
    oceanUniforms.uJungleMix.value = jungleMix;
    vistaBackdrop.update(canyonMix, jungleMix, plateauY);
    syncWaterlineUniforms(plateauY);
    if (scene.fog) scene.fog.color.copy(fogOcean).lerp(fogCanyon, canyonMix).lerp(fogJungle, jungleMix);
    syncWaterShaderUniforms(oceanUniforms.uTime.value, oceanUniforms.uScrollZ.value, scene.fog);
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
  };
}
