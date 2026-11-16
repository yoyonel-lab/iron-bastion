import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';

/**
 * Sets up the procedural Rayleigh/Mie + 5-octave 3D Perlin-Billow sky dome,
 * pre-baked PMREM IBL environment, directional/hemisphere lights, and
 * GGX sun-glitter cerulean ocean.
 */
export function createEnvironment(scene, renderer, textures, settings) {
  const skyUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSunDir: { value: SUN_DIR.clone() },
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
      varying vec3 vWorldDir;

      vec3 hash33(vec3 p) {
        p = vec3(
          dot(p, vec3(127.1, 311.7, 74.7)),
          dot(p, vec3(269.5, 183.3, 246.1)),
          dot(p, vec3(113.5, 271.9, 124.6))
        );
        return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
      }

      float perlin3D(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        vec3 u = f * f * (3.0 - 2.0 * f);

        float n000 = dot(hash33(i + vec3(0,0,0)), f - vec3(0,0,0));
        float n100 = dot(hash33(i + vec3(1,0,0)), f - vec3(1,0,0));
        float n010 = dot(hash33(i + vec3(0,1,0)), f - vec3(0,1,0));
        float n110 = dot(hash33(i + vec3(1,1,0)), f - vec3(1,1,0));
        float n001 = dot(hash33(i + vec3(0,0,1)), f - vec3(0,0,1));
        float n101 = dot(hash33(i + vec3(1,0,1)), f - vec3(1,0,1));
        float n011 = dot(hash33(i + vec3(0,1,1)), f - vec3(0,1,1));
        float n111 = dot(hash33(i + vec3(1,1,1)), f - vec3(1,1,1));

        float nx00 = mix(n000, n100, u.x);
        float nx10 = mix(n010, n110, u.x);
        float nx01 = mix(n001, n101, u.x);
        float nx11 = mix(n011, n111, u.x);
        float nxy0 = mix(nx00, nx10, u.y);
        float nxy1 = mix(nx01, nx11, u.y);
        return clamp(mix(nxy0, nxy1, u.z) * 1.45 + 0.5, 0.0, 1.0);
      }

      float cloudFbm(vec3 p) {
        float sum = 0.0;
        float amp = 0.52;
        float freq = 1.0;
        for (int i = 0; i < 5; i++) {
          float pn = perlin3D(p * freq);
          float billow = 1.0 - abs(pn * 2.0 - 1.0);
          float mixed = mix(pn, billow, 0.45);
          sum += amp * mixed;
          freq *= 2.06;
          amp *= 0.49;
        }
        return sum;
      }

      vec4 evalCloudLayer(vec3 dir, float altitude, float scale, float scrollFactor, float seedZ) {
        if (dir.y <= 0.015) return vec4(0.0);
        float t = altitude / dir.y;
        vec2 hit = dir.xz * t;
        hit.y -= uScrollZ * scrollFactor;
        hit.x += uTime * (1.2 + scrollFactor * 2.0);
        vec3 sampleP = vec3(hit * scale, seedZ + uTime * 0.012);
        float d = cloudFbm(sampleP);
        float density = smoothstep(0.46, 0.74, d);
        float horizonFade = smoothstep(0.015, 0.16, dir.y) * exp(-t * 0.0012);
        density *= horizonFade;
        if (density < 0.005) return vec4(0.0);

        float dSun = cloudFbm(sampleP + uSunDir * 0.24);
        float lit = clamp(0.52 + (d - dSun) * 4.2 + dir.y * 0.3, 0.0, 1.0);
        vec3 baseCol = vec3(0.24, 0.31, 0.45);
        vec3 topCol  = vec3(0.92, 0.87, 0.77);
        vec3 col = mix(baseCol, topCol, lit);
        return vec4(col, density * 0.94);
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float y = clamp(dir.y, -0.2, 1.0);

        vec3 zenith = vec3(0.09, 0.29, 0.58);
        vec3 midSky = vec3(0.30, 0.54, 0.78);
        vec3 horizon = vec3(0.58, 0.66, 0.77);
        vec3 sky = mix(horizon, midSky, smoothstep(0.0, 0.26, max(y, 0.0)));
        sky = mix(sky, zenith, smoothstep(0.20, 0.85, max(y, 0.0)));

        float sunDot = max(dot(dir, uSunDir), 0.0);
        float mieHalo = pow(sunDot, 12.0) * 0.34 + pow(sunDot, 140.0) * 0.38;
        sky += vec3(1.0, 0.74, 0.42) * mieHalo;
        sky = min(sky, vec3(0.96));

        if (y > 0.01) {
          vec4 cHigh = evalCloudLayer(dir, 78.0, 0.0055, 0.36, 4.2);
          vec4 cLow  = evalCloudLayer(dir, 42.0, 0.0085, 0.75, 1.3);
          sky = mix(sky, cHigh.rgb, cHigh.a);
          sky = mix(sky, cLow.rgb, cLow.a);
        } else {
          sky = mix(horizon, vec3(0.11, 0.24, 0.36), smoothstep(0.0, -0.25, y));
        }

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });

  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(480, 40, 28), skyMat);
  scene.add(skyDome);

  // Pre-bake IBL Environment once at startup via PMREMGenerator
  const pmremGen = new THREE.PMREMGenerator(renderer);
  pmremGen.compileEquirectangularShader();
  {
    const envScene = new THREE.Scene();
    const envDome = new THREE.Mesh(new THREE.SphereGeometry(80, 16, 12), skyMat);
    envScene.add(envDome);
    const envSea = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.MeshBasicMaterial({ color: 0x1c425c })
    );
    envSea.rotation.x = -Math.PI / 2;
    envSea.position.y = -2;
    envScene.add(envSea);
    const envRT = pmremGen.fromScene(envScene, 0.03);
    scene.environment = envRT.texture;
    scene.environmentIntensity = settings.ibl;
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
        varying vec3 vOceanWorldPos;
        vec3 getOceanWorldNormal() {
          vec2 uvA = vec2(vOceanWorldPos.x * 0.042 + uTime * 0.035, (vOceanWorldPos.z - uScrollZ) * 0.042 - uTime * 0.055);
          vec2 uvB = vec2(vOceanWorldPos.x * -0.068 - uTime * 0.028, (vOceanWorldPos.z - uScrollZ) * 0.068 + uTime * 0.042);
          vec3 nA = texture2D(uWaveNorm, uvA).xyz * 2.0 - 1.0;
          vec3 nB = texture2D(uWaveNorm, uvB).xyz * 2.0 - 1.0;
          vec3 nMix = normalize(vec3((nA.x + nB.x) * 0.48, 1.0, (nA.y + nB.y) * 0.48));
          return nMix;
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `vec3 wnOcean = getOceanWorldNormal();
        normal = normalize((viewMatrix * vec4(wnOcean, 0.0)).xyz);`
      )
      .replace(
        '#include <dithering_fragment>',
        `vec3 wnGlint = getOceanWorldNormal();
        vec3 Vg = normalize(cameraPosition - vOceanWorldPos);
        vec3 Lg = normalize(uSunDir);
        vec3 Hg = normalize(Lg + Vg);
        float NdotHg = max(dot(wnGlint, Hg), 0.0);
        float a2 = 0.055 * 0.055;
        float denom = (NdotHg * NdotHg * (a2 - 1.0) + 1.0);
        float ggx = a2 / (3.1415926 * denom * denom + 1e-5);
        float sparkle = clamp(ggx * 0.028, 0.0, 0.92);
        float fres = pow(1.0 - max(dot(wnGlint, Vg), 0.0), 4.0);
        gl_FragColor.rgb += vec3(1.0, 0.72, 0.32) * (sparkle + fres * pow(max(dot(Lg, -Vg), 0.0), 6.0) * 0.25);
        #include <dithering_fragment>`
      );
  };

  const oceanMesh = new THREE.Mesh(new THREE.PlaneGeometry(820, 720, 1, 1), oceanMat);
  oceanMesh.rotation.x = -Math.PI / 2;
  oceanMesh.position.set(0, 0, -220);
  scene.add(oceanMesh);

  return { skyUniforms, oceanUniforms };
}
