import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';

/**
 * Builds a seamless tileable 512x512 RGBA8 cloud FBM DataTexture once at startup
 * (R = 5-octave Perlin-Billow density, G = fine wisp detail) to avoid running
 * 20x 3D Perlin evaluations per sky pixel every frame.
 */
function buildCloudNoiseTexture(size = 512) {
  const data = new Uint8Array(size * size * 4);

  const hash2 = (ix, iy, period) => {
    const px = ((ix % period) + period) % period;
    const py = ((iy % period) + period) % period;
    const n = Math.sin(px * 127.1 + py * 311.7) * 43758.5453123;
    const ang = (n - Math.floor(n)) * Math.PI * 2;
    return [Math.cos(ang), Math.sin(ang)];
  };

  const perlin2Periodic = (x, y, period) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);

    const g00 = hash2(ix, iy, period);
    const g10 = hash2(ix + 1, iy, period);
    const g01 = hash2(ix, iy + 1, period);
    const g11 = hash2(ix + 1, iy + 1, period);

    const d00 = g00[0] * fx + g00[1] * fy;
    const d10 = g10[0] * (fx - 1) + g10[1] * fy;
    const d01 = g01[0] * fx + g01[1] * (fy - 1);
    const d11 = g11[0] * (fx - 1) + g11[1] * (fy - 1);

    const nx0 = d00 + (d10 - d00) * ux;
    const nx1 = d01 + (d11 - d01) * ux;
    const val = (nx0 + (nx1 - nx0) * uy) * 1.35 + 0.5;
    return val < 0 ? 0 : val > 1 ? 1 : val;
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let sum = 0;
      let amp = 0.52;
      let freq = 4;
      for (let o = 0; o < 5; o++) {
        const pn = perlin2Periodic(u * freq, v * freq, freq);
        const billow = 1.0 - Math.abs(pn * 2.0 - 1.0);
        const mixed = pn * 0.55 + billow * 0.45;
        sum += amp * mixed;
        freq *= 2;
        amp *= 0.49;
      }
      const wispA = perlin2Periodic(u * 12, v * 12, 12);
      const wispB = perlin2Periodic(u * 24 + 0.3, v * 24 + 0.7, 24);
      const wisp = wispA * 0.65 + (1.0 - Math.abs(wispB * 2.0 - 1.0)) * 0.35;

      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(sum * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(wisp * 255)));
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
  const skyUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSunDir: { value: SUN_DIR.clone() },
    uCloudTex: { value: cloudTex },
    uBiomeMix: { value: 0 },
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
      uniform float uBiomeMix;
      varying vec3 vWorldDir;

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
        float density = smoothstep(0.45, 0.72, d);
        float horizonFade = smoothstep(0.015, 0.16, dir.y) * exp(-t * 0.0012);
        density *= horizonFade;
        if (density < 0.005) return vec4(0.0);

        float dSun = sampleCloudDensity(uv + uSunDir.xz * 0.022, morph);
        float lit = clamp(0.54 + (d - dSun) * 4.5 + dir.y * 0.3, 0.0, 1.0);
        vec3 baseCol = mix(vec3(0.24, 0.31, 0.45), vec3(0.46, 0.34, 0.30), uBiomeMix);
        vec3 topCol  = mix(vec3(0.92, 0.87, 0.77), vec3(0.98, 0.83, 0.68), uBiomeMix);
        vec3 col = mix(baseCol, topCol, lit);
        return vec4(col, density * 0.94);
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float y = clamp(dir.y, -0.2, 1.0);

        vec3 zenith = mix(vec3(0.09, 0.29, 0.58), vec3(0.06, 0.25, 0.57), uBiomeMix);
        vec3 midSky = mix(vec3(0.30, 0.54, 0.78), vec3(0.32, 0.53, 0.79), uBiomeMix);
        vec3 horizon = mix(vec3(0.58, 0.66, 0.77), vec3(0.84, 0.63, 0.46), uBiomeMix);
        vec3 sky = mix(horizon, midSky, smoothstep(0.0, 0.26, max(y, 0.0)));
        sky = mix(sky, zenith, smoothstep(0.20, 0.85, max(y, 0.0)));

        float sunDot = max(dot(dir, uSunDir), 0.0);
        float mieHalo = pow(sunDot, 12.0) * 0.34 + pow(sunDot, 140.0) * 0.38;
        sky += vec3(1.0, 0.74, 0.42) * mieHalo;
        sky = min(sky, vec3(0.96));

        if (y > 0.01) {
          vec4 cHigh = evalCloudLayer(dir, 78.0, 0.00135, 0.36, 0.17);
          vec4 cLow  = evalCloudLayer(dir, 42.0, 0.00210, 0.75, 0.53);
          sky = mix(sky, cHigh.rgb, cHigh.a);
          sky = mix(sky, cLow.rgb, cLow.a);
        } else {
          vec3 abyss = mix(vec3(0.11, 0.24, 0.36), vec3(0.34, 0.23, 0.14), uBiomeMix);
          sky = mix(horizon, abyss, smoothstep(0.0, -0.25, y));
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
  scene.add(sunLight);

  const hemiLight = new THREE.HemisphereLight(0x8bb6e0, 0x223a4e, 0.55);
  scene.add(hemiLight);

  const oceanUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSunDir: { value: SUN_DIR.clone() },
    uWaveNorm: { value: textures.oceanNormalMap },
    uBiomeMix: { value: 0 },
  };

  const oceanMat = new THREE.MeshStandardMaterial({
    color: 0x214b66,
    roughness: 0.23,
    metalness: 0.14,
    envMapIntensity: 0.85,
  });
  oceanMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = oceanUniforms.uTime;
    shader.uniforms.uScrollZ = oceanUniforms.uScrollZ;
    shader.uniforms.uSunDir = oceanUniforms.uSunDir;
    shader.uniforms.uWaveNorm = oceanUniforms.uWaveNorm;
    shader.uniforms.uBiomeMix = oceanUniforms.uBiomeMix;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOceanWorldPos;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vOceanWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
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
        varying vec3 vOceanWorldPos;
        vec3 wnCachedOcean;
        vec3 getOceanWorldNormal() {
          vec2 uvA = vec2(vOceanWorldPos.x * 0.042 + uTime * 0.035, (vOceanWorldPos.z - uScrollZ) * 0.042 - uTime * 0.055);
          vec2 uvB = vec2(vOceanWorldPos.x * -0.068 - uTime * 0.028, (vOceanWorldPos.z - uScrollZ) * 0.068 + uTime * 0.042);
          vec3 nA = texture2D(uWaveNorm, uvA).xyz * 2.0 - 1.0;
          vec3 nB = texture2D(uWaveNorm, uvB).xyz * 2.0 - 1.0;
          return normalize(vec3((nA.x + nB.x) * 0.48, 1.0, (nA.y + nB.y) * 0.48));
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `wnCachedOcean = getOceanWorldNormal();
        normal = normalize((viewMatrix * vec4(wnCachedOcean, 0.0)).xyz);`
      )
      .replace(
        '#include <dithering_fragment>',
        `vec3 wnGlint = wnCachedOcean;
        vec3 Vg = normalize(cameraPosition - vOceanWorldPos);
        vec3 Lg = normalize(uSunDir);
        vec3 Hg = normalize(Lg + Vg);
        float NdotHg = max(dot(wnGlint, Hg), 0.0);
        float a2 = 0.055 * 0.055;
        float denom = (NdotHg * NdotHg * (a2 - 1.0) + 1.0);
        float ggx = a2 / (3.1415926 * denom * denom + 1e-5);
        float sparkle = clamp(ggx * 0.028, 0.0, 0.92);
        float fres = pow(1.0 - max(dot(wnGlint, Vg), 0.0), 4.0);
        vec3 riverTint = vec3(0.42, 0.29, 0.16);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, riverTint * 0.72 + gl_FragColor.rgb * 0.35, uBiomeMix);
        vec3 glintCol = mix(vec3(1.0, 0.72, 0.32), vec3(1.0, 0.78, 0.46), uBiomeMix);
        gl_FragColor.rgb += glintCol * (sparkle + fres * pow(max(dot(Lg, -Vg), 0.0), 6.0) * 0.25);
        #include <dithering_fragment>`
      );
  };
  oceanMat.customProgramCacheKey = () => 'ocean-ggx-v3';

  const oceanMesh = new THREE.Mesh(new THREE.PlaneGeometry(820, 720, 1, 1), oceanMat);
  oceanMesh.rotation.x = -Math.PI / 2;
  oceanMesh.position.set(0, 0, -220);
  oceanMesh.matrixAutoUpdate = false;
  oceanMesh.updateMatrix();
  scene.add(oceanMesh);

  const fogOcean = new THREE.Color(0x98a6be);
  const fogCanyon = new THREE.Color(0xc49470);
  const sunOcean = new THREE.Color(0xffcf94);
  const sunCanyon = new THREE.Color(0xffbe76);
  const hemiSkyOcean = new THREE.Color(0x8bb6e0);
  const hemiSkyCanyon = new THREE.Color(0x9ac2eb);
  const hemiGndOcean = new THREE.Color(0x223a4e);
  const hemiGndCanyon = new THREE.Color(0x6b3e24);

  function updateBiome(mix) {
    skyUniforms.uBiomeMix.value = mix;
    oceanUniforms.uBiomeMix.value = mix;
    if (scene.fog) scene.fog.color.copy(fogOcean).lerp(fogCanyon, mix);
    sunLight.color.copy(sunOcean).lerp(sunCanyon, mix);
    hemiLight.color.copy(hemiSkyOcean).lerp(hemiSkyCanyon, mix);
    hemiLight.groundColor.copy(hemiGndOcean).lerp(hemiGndCanyon, mix);
  }

  return { skyUniforms, oceanUniforms, updateBiome };
}
