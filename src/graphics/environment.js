import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';
import { buildHorizonPanoramaTexture, createBiomeVistaRings } from './backdrop.js';
import { syncWaterShaderUniforms } from './waterShaders.js';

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

  const px0 = ((ix % period) + period) % period;
  const py0 = ((iy % period) + period) % period;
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
export function createEnvironment(scene, renderer, textures, settings) {
  const cloudTex = buildCloudNoiseTexture(512);
  const horizonTex = buildHorizonPanoramaTexture(1024, 128);
  const skyUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSunDir: { value: SUN_DIR.clone() },
    uCloudTex: { value: cloudTex },
    uHorizonTex: { value: horizonTex },
    uBiomeMix: { value: 0 },
    uJungleMix: { value: 0 },
  };

  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: skyUniforms,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = position;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uScrollZ;
      uniform vec3 uSunDir;
      uniform sampler2D uCloudTex;
      uniform sampler2D uHorizonTex;
      uniform float uBiomeMix;
      uniform float uJungleMix;
      varying vec3 vWorldDir;

      vec4 sampleHorizonStrip(float u, float lv, float stripIdx) {
        float v = (stripIdx + clamp(lv, 0.012, 0.988)) / 3.0;
        return texture2D(uHorizonTex, vec2(u, v));
      }

      float sampleCloudDensity(vec2 uv, float morphShift) {
        float base = texture2D(uCloudTex, uv).r;
        float wisp = texture2D(uCloudTex, uv * 1.75 + vec2(morphShift, -morphShift * 0.65)).g;
        return mix(base, wisp, 0.22);
      }

      vec4 evalCloudLayer(vec3 dir, float altitude, float scale, float scrollFactor, float seedOffset) {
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
        return vec4(col, density * 0.94);
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float y = clamp(dir.y, -0.2, 1.0);

        vec3 zenith = mix(vec3(0.09, 0.29, 0.58), vec3(0.06, 0.25, 0.57), uBiomeMix);
        zenith = mix(zenith, vec3(0.03, 0.26, 0.76), uJungleMix);
        vec3 midSky = mix(vec3(0.30, 0.54, 0.78), vec3(0.32, 0.53, 0.79), uBiomeMix);
        midSky = mix(midSky, vec3(0.11, 0.49, 0.92), uJungleMix);
        vec3 horizon = mix(vec3(0.58, 0.66, 0.77), vec3(0.84, 0.63, 0.46), uBiomeMix);
        horizon = mix(horizon, vec3(0.44, 0.77, 0.98), uJungleMix);
        vec3 sky = mix(horizon, midSky, smoothstep(0.0, 0.26, max(y, 0.0)));
        sky = mix(sky, zenith, smoothstep(0.20, 0.85, max(y, 0.0)));

        float sunDot = max(dot(dir, uSunDir), 0.0);
        float mieHalo = pow(sunDot, 12.0) * 0.34 + pow(sunDot, 140.0) * 0.38;
        vec3 haloTint = mix(vec3(1.0, 0.74, 0.42), vec3(1.0, 0.92, 0.72), uJungleMix);
        sky += haloTint * mieHalo;
        sky = min(sky, vec3(0.96));

        if (y > 0.01) {
          vec4 cHigh = evalCloudLayer(dir, 78.0, 0.00135, 0.36, 0.17);
          vec4 cLow  = evalCloudLayer(dir, 42.0, 0.00210, 0.75, 0.53);
          sky = mix(sky, cHigh.rgb, cHigh.a);
          sky = mix(sky, cLow.rgb, cLow.a);
        } else {
          vec3 abyss = mix(vec3(0.11, 0.24, 0.36), vec3(0.34, 0.23, 0.14), uBiomeMix);
          abyss = mix(abyss, vec3(0.07, 0.22, 0.24), uJungleMix);
          sky = mix(horizon, abyss, smoothstep(0.0, -0.25, y));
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

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });

  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(520, 24, 16), skyMat);
  skyDome.renderOrder = 50;
  skyDome.matrixAutoUpdate = false;
  skyDome.updateMatrix();
  scene.add(skyDome);

  // Pre-bake IBL Environment once at startup via PMREMGenerator and dispose temporary bake geometry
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
    const envRT = pmremGen.fromScene(envScene, 0.03);
    scene.environment = envRT.texture;
    scene.environmentIntensity = settings.ibl;
    envDomeGeo.dispose();
    envSeaGeo.dispose();
    envSeaMat.dispose();
    pmremGen.dispose();
  }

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

  const isLowPreset = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
  const oceanUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSunDir: { value: SUN_DIR.clone() },
    uWaveNorm: { value: textures.oceanNormalMap },
    uFoamTex: { value: textures.oceanFoamMap || textures.oceanNormalMap },
    uBiomeMix: { value: 0 },
    uJungleMix: { value: 0 },
    uWaterQuality: { value: isLowPreset ? 0.0 : 1.0 },
  };

  const oceanMat = new THREE.MeshStandardMaterial({
    color: 0x1a4864,
    roughness: 0.2,
    metalness: 0.12,
    envMapIntensity: 0.9,
  });
  oceanMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = oceanUniforms.uTime;
    shader.uniforms.uScrollZ = oceanUniforms.uScrollZ;
    shader.uniforms.uSunDir = oceanUniforms.uSunDir;
    shader.uniforms.uWaveNorm = oceanUniforms.uWaveNorm;
    shader.uniforms.uFoamTex = oceanUniforms.uFoamTex;
    shader.uniforms.uBiomeMix = oceanUniforms.uBiomeMix;
    shader.uniforms.uJungleMix = oceanUniforms.uJungleMix;
    shader.uniforms.uWaterQuality = oceanUniforms.uWaterQuality;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOceanWorldPos;\nvarying float vOceanDist;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vOceanWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vOceanDist = length(mvPosition.xyz);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uScrollZ;
        uniform vec3 uSunDir;
        uniform sampler2D uWaveNorm;
        uniform sampler2D uFoamTex;
        uniform float uBiomeMix;
        uniform float uJungleMix;
        uniform float uWaterQuality;
        varying vec3 vOceanWorldPos;
        varying float vOceanDist;
        vec3 wnCachedOcean;
        float crestCachedOcean;
        vec3 getOceanWorldNormal() {
          float wx = vOceanWorldPos.x;
          float wz = vOceanWorldPos.z - uScrollZ;
          float riverFlow = uBiomeMix * 0.085;
          vec2 uvA = vec2(wx * 0.052 + uTime * 0.028, wz * 0.072 - uTime * (0.058 + riverFlow));
          vec2 uvB = vec2(wx * -0.102 - uTime * 0.030, wz * 0.114 + uTime * (0.044 - riverFlow * 0.55));
          vec3 nA = texture2D(uWaveNorm, uvA).xyz * 2.0 - 1.0;
          vec3 nB = texture2D(uWaveNorm, uvB).xyz * 2.0 - 1.0;
          vec2 nSum = nA.xy + nB.xy * 0.92;
          float microFade = (1.0 - smoothstep(28.0, 165.0, vOceanDist)) * uWaterQuality;
          if (microFade > 0.01) {
            vec2 uvC = vec2(wx * 0.215 + uTime * 0.062, wz * 0.235 - uTime * (0.092 + riverFlow * 1.4));
            vec3 nC = texture2D(uWaveNorm, uvC).xyz * 2.0 - 1.0;
            nSum += nC.xy * (0.54 * microFade);
          }
          float distCalm = mix(1.0, 0.42, smoothstep(85.0, 280.0, vOceanDist));
          float waveAmp = mix(0.62, 0.22, uJungleMix) * distCalm;
          crestCachedOcean = clamp(0.46 + (nA.x - nB.y) * 0.48 + (nA.y + nB.x) * 0.28, 0.0, 1.0);
          return normalize(vec3(nSum.x * waveAmp, 1.0, nSum.y * waveAmp));
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `wnCachedOcean = getOceanWorldNormal();
        normal = normalize((viewMatrix * vec4(wnCachedOcean, 0.0)).xyz);`
      )
      .replace(
        '#include <opaque_fragment>',
        `#include <opaque_fragment>
        vec3 wnGlint = wnCachedOcean;
        float crestH = crestCachedOcean;
        vec3 Vg = normalize(cameraPosition - vOceanWorldPos);
        vec3 Lg = normalize(uSunDir);
        vec3 Hg = normalize(Lg + Vg);
        float NdotV = max(dot(wnGlint, Vg), 0.0);
        float NdotL = max(dot(wnGlint, Lg), 0.0);
        float NdotHg = max(dot(wnGlint, Hg), 0.0);
        float wx = vOceanWorldPos.x;
        float zWorld = vOceanWorldPos.z - uScrollZ;
        float distFade = 1.0 - smoothstep(70.0, 235.0, vOceanDist);

        // Dual-lobe GGX sun-glitter path (razor wave-facet glints + satin sun sheen)
        float aTight2 = 0.032 * 0.032;
        float dTight = NdotHg * NdotHg * (aTight2 - 1.0) + 1.0;
        float ggxTight = aTight2 / (3.1415926 * dTight * dTight + 1e-5);
        float aBroad2 = 0.135 * 0.135;
        float dBroad = NdotHg * NdotHg * (aBroad2 - 1.0) + 1.0;
        float ggxBroad = aBroad2 / (3.1415926 * dBroad * dBroad + 1e-5);
        float sparkle = clamp(ggxTight * 0.028 + ggxBroad * 0.024, 0.0, 1.45);

        // Calibrated linear-HDR sky & cloud Fresnel reflection for S1 Ocean & S2 Canyon River
        vec3 reflDir = normalize(reflect(-Vg, wnGlint));
        float ry = clamp(reflDir.y, 0.0, 1.0);
        vec3 skyHor = mix(vec3(0.16, 0.28, 0.42), vec3(0.28, 0.25, 0.22), uBiomeMix);
        vec3 skyMid = mix(vec3(0.06, 0.19, 0.40), vec3(0.08, 0.22, 0.44), uBiomeMix);
        vec3 skyZen = mix(vec3(0.018, 0.075, 0.24), vec3(0.020, 0.085, 0.26), uBiomeMix);
        vec3 reflSky = mix(skyHor, skyMid, smoothstep(0.0, 0.30, ry));
        reflSky = mix(reflSky, skyZen, smoothstep(0.22, 0.85, ry));
        float cloudRefl = smoothstep(0.54, 0.86, sin(reflDir.x * 6.5 + uTime * 0.09) * cos(reflDir.z * 4.5 - uScrollZ * 0.005) * 0.5 + 0.5);
        reflSky += vec3(0.16, 0.18, 0.20) * cloudRefl * smoothstep(0.06, 0.42, ry);

        // Rich linear-HDR Star Fox ocean & sunlit turquoise-emerald canyon river + backlit SSS
        vec3 oceanDeep = vec3(0.007, 0.044, 0.108);
        vec3 oceanBody = vec3(0.015, 0.112, 0.205);
        vec3 oceanSss  = vec3(0.024, 0.275, 0.305);
        vec3 canyonDeep = vec3(0.006, 0.075, 0.098);
        vec3 canyonBody = vec3(0.018, 0.205, 0.220);
        vec3 canyonSss  = vec3(0.048, 0.395, 0.355);
        vec3 wDeep = mix(oceanDeep, canyonDeep, uBiomeMix);
        vec3 wBody = mix(oceanBody, canyonBody, uBiomeMix);
        vec3 wSss  = mix(oceanSss, canyonSss, uBiomeMix);

        float waveLit = mix(0.68, 1.24, NdotL);
        float sssBack = pow(clamp(dot(Vg, normalize(-Lg + wnGlint * 0.55)), 0.0, 1.0), 2.4);
        float sssMask = clamp((0.25 + sssBack * 0.90) * smoothstep(0.36, 0.88, crestH), 0.0, 1.0);
        vec3 waterBody = mix(wDeep, wBody, smoothstep(0.16, 0.80, crestH)) * waveLit + wSss * (sssMask * 0.52);

        // Subtle warm sandstone bounce on grazing canyon river edges (S2)
        float canyonEdge = smoothstep(14.0, 36.0, abs(wx)) * uBiomeMix;
        vec3 canyonWallBounce = vec3(0.20, 0.10, 0.05);
        vec3 envRefl = mix(reflSky, canyonWallBounce, canyonEdge * 0.52 * (1.0 - smoothstep(0.04, 0.34, ry)));

        // Preserve directional shadow contrast on water surface (e.g. Arwing / rig shadows)
        float shadowCue = clamp(dot(gl_FragColor.rgb, vec3(0.333)) * 3.8 + 0.56, 0.52, 1.06);
        float fres = mix(0.04, 0.62, pow(1.0 - NdotV, 4.6));
        vec3 baseWater = mix(waterBody * shadowCue, envRefl, fres);

        // Selective crisp cellular sea-foam & canyon whitewater rapids
        vec2 foamUvA = vec2(wx * (0.058 + uBiomeMix * 0.022) + uTime * 0.012, zWorld * (0.054 - uBiomeMix * 0.018) - uTime * (0.022 + uBiomeMix * 0.075));
        vec4 foamSample = texture2D(uFoamTex, foamUvA);
        float foamLace = foamSample.r;
        float foamFroth = foamSample.g;
        float foamSwell = foamSample.b;
        if (uWaterQuality > 0.5 && distFade > 0.02) {
          vec2 foamUvB = vec2(wx * -0.115 - uTime * 0.018, zWorld * 0.098 + uTime * (0.016 - uBiomeMix * 0.060));
          vec2 fB = texture2D(uFoamTex, foamUvB).rg;
          foamLace = mix(foamLace, max(foamLace, fB.r * 0.88), 0.50);
          foamFroth = mix(foamFroth, fB.g, 0.45);
        }
        float oceanCaps = smoothstep(0.60, 0.88, crestH * 0.68 + foamSwell * 0.42) * smoothstep(0.42, 0.84, foamLace);
        float windVeins = smoothstep(0.74, 0.95, foamLace * 0.72 + foamFroth * 0.34) * 0.22;
        float canyonRapids = smoothstep(0.42, 0.86, foamLace * 0.74 + foamFroth * 0.44) * (0.28 + canyonEdge * 0.62);
        float surfaceFoam = mix(oceanCaps * 0.72 + windVeins, canyonRapids, uBiomeMix) * distFade;
        vec3 foamTint = mix(vec3(0.68, 0.80, 0.88), vec3(0.76, 0.86, 0.88), uBiomeMix);
        baseWater = mix(baseWater, foamTint, clamp(surfaceFoam, 0.0, 0.76));

        if (uJungleMix > 0.001) {
          float riverCenter = sin(zWorld * 0.014) * 7.5 + cos(zWorld * 0.031) * 3.5;
          float riverHalfW = 15.5 + 2.2 * sin(zWorld * 0.043);
          float bankDist = abs(wx - riverCenter);
          float landMask = smoothstep(riverHalfW - 1.1, riverHalfW + 2.2, bankDist);
          float mudRim = exp(-pow((bankDist - riverHalfW) / 2.2, 2.0));

          vec3 jReflSky = mix(vec3(0.18, 0.48, 0.80), vec3(0.04, 0.24, 0.68), smoothstep(0.0, 0.28, ry));
          jReflSky = mix(jReflSky, vec3(0.015, 0.11, 0.46), smoothstep(0.22, 0.82, ry));
          float jCloud = smoothstep(0.56, 0.88, sin(reflDir.x * 7.5 + uTime * 0.12) * cos(reflDir.z * 5.0 - uScrollZ * 0.008) * 0.5 + 0.5);
          jReflSky += vec3(0.18, 0.20, 0.22) * jCloud * smoothstep(0.08, 0.45, ry);

          float bankProx = smoothstep(3.0, 16.0, bankDist) + smoothstep(0.22, 0.88, abs(reflDir.x)) * 0.65;
          float crownWave = 0.05 * sin(zWorld * 0.12 + wx * 0.16) + 0.025 * cos(zWorld * 0.29 - wx * 0.21);
          float canopyEdge = clamp(0.07 + bankProx * 0.26 + crownWave, 0.03, 0.48);
          float treeMask = 1.0 - smoothstep(canopyEdge - 0.025, canopyEdge + 0.025, ry);
          float leafMottle = 0.5 + 0.5 * sin(zWorld * 0.23 + wx * 0.35 + wnGlint.x * 4.0);
          vec3 reflTree = mix(vec3(0.02, 0.12, 0.03), vec3(0.11, 0.30, 0.05), leafMottle);
          vec3 reflEnv = mix(jReflSky, reflTree, treeMask * 0.94);

          float jFres = mix(0.22, 0.86, pow(1.0 - NdotV, 2.8));
          vec3 deepRiver = mix(vec3(0.012, 0.075, 0.075), vec3(0.11, 0.068, 0.032), mudRim * 0.55);
          vec3 riverCol = mix(deepRiver, reflEnv, jFres);
          float jFoam = smoothstep(0.58, 0.90, foamLace * 0.78 + foamFroth * 0.28) * (0.12 + mudRim * 0.38) * distFade;
          riverCol = mix(riverCol, vec3(0.68, 0.84, 0.84), jFoam);

          float crownA = sin(wx * 0.18 + sin(zWorld * 0.11) * 1.4) * cos(zWorld * 0.15);
          float crownB = sin(wx * 0.48 - zWorld * 0.41) * 0.5 + 0.5;
          float grassBlade = sin(wx * 2.1 + zWorld * 1.7) * cos(wx * 1.3 - zWorld * 2.4) * 0.5 + 0.5;
          float earthPatch = smoothstep(0.36, 0.82, sin(wx * 0.13 + 0.6 - zWorld * 0.09) * cos(zWorld * 0.12 + wx * 0.07) * 0.5 + 0.5);
          float canopyShade = clamp(0.45 + 0.28 * crownA + 0.18 * crownB + 0.16 * grassBlade, 0.0, 1.0);
          vec3 deepForest = vec3(0.032, 0.105, 0.030);
          vec3 sunGrass = vec3(0.115, 0.265, 0.045);
          vec3 meadowRim = vec3(0.165, 0.345, 0.065);
          vec3 amazonSoil = vec3(0.195, 0.115, 0.048);
          vec3 landCol = mix(deepForest, sunGrass, canopyShade);
          landCol = mix(landCol, meadowRim, smoothstep(riverHalfW + 14.0, riverHalfW + 1.0, bankDist) * 0.62);
          landCol = mix(landCol, amazonSoil, earthPatch * 0.42 + wnGlint.x * 0.12);
          landCol = mix(landCol, amazonSoil * 1.04, mudRim * 0.72);
          vec3 jungleSurface = mix(riverCol, landCol, landMask);
          baseWater = mix(baseWater, jungleSurface, uJungleMix);
          sparkle *= (1.0 - landMask * uJungleMix);
          fres *= (1.0 - landMask * uJungleMix);
        }
        gl_FragColor.rgb = baseWater;
        vec3 glintCol = mix(vec3(1.15, 0.96, 0.72), vec3(1.15, 0.98, 0.76), uBiomeMix);
        glintCol = mix(glintCol, vec3(1.10, 1.02, 0.84), uJungleMix);
        gl_FragColor.rgb += glintCol * (sparkle + fres * pow(max(dot(Lg, -Vg), 0.0), 6.0) * 0.28);`
      );
  };
  oceanMat.customProgramCacheKey = () => 'ocean-starfox-v4';

  const oceanMesh = new THREE.Mesh(new THREE.PlaneGeometry(920, 920, 1, 1), oceanMat);
  oceanMesh.rotation.x = -Math.PI / 2;
  oceanMesh.position.set(0, 0, -60);
  oceanMesh.receiveShadow = true;
  oceanMesh.matrixAutoUpdate = false;
  oceanMesh.updateMatrix();
  scene.add(oceanMesh);

  const vistaBackdrop = createBiomeVistaRings(scene);

  const fogOcean = new THREE.Color(0x98a6be);
  const fogCanyon = new THREE.Color(0xc49470);
  const fogJungle = new THREE.Color(0x7ac3ef);
  const sunOcean = new THREE.Color(0xffcf94);
  const sunCanyon = new THREE.Color(0xffbe76);
  const sunJungle = new THREE.Color(0xffe8b8);
  const hemiSkyOcean = new THREE.Color(0x8bb6e0);
  const hemiSkyCanyon = new THREE.Color(0x9ac2eb);
  const hemiSkyJungle = new THREE.Color(0x6ec3ff);
  const hemiGndOcean = new THREE.Color(0x223a4e);
  const hemiGndCanyon = new THREE.Color(0x6b3e24);
  const hemiGndJungle = new THREE.Color(0x215829);

  function updateBiome(canyonMix, jungleMix = 0, plateauY = 0) {
    skyUniforms.uBiomeMix.value = canyonMix;
    skyUniforms.uJungleMix.value = jungleMix;
    oceanUniforms.uBiomeMix.value = canyonMix;
    oceanUniforms.uJungleMix.value = jungleMix;
    vistaBackdrop.update(canyonMix, jungleMix, plateauY);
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
    sunLight,
    skyDome,
    oceanMesh,
    vistaRings: vistaBackdrop.rings,
    updateBiome,
  };
}
