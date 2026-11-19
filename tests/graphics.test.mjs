import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { buildTextures, applyTextureAnisotropy } from '../src/graphics/textures.js';
import { applyReliefMapping, createMaterialLibrary } from '../src/graphics/materials.js';
import { createEnvironment } from '../src/graphics/environment.js';
import { createPostFX } from '../src/graphics/postfx.js';

createDomMock();

function makeMockRenderer() {
  const vec4 = new THREE.Vector4();
  return {
    capabilities: { isWebGL2: true, maxTextureSize: 4096 },
    extensions: { has: () => true, get: () => ({}) },
    state: { buffers: { depth: { setMask() {} }, color: { setMask() {} } } },
    getRenderTarget: () => null,
    setRenderTarget() {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getClearColor: (c) => c.set(0, 0, 0),
    getClearAlpha: () => 1,
    setClearColor() {},
    clear() {},
    compile() {},
    render() {},
    getViewport: (v) => v.copy(vec4),
    setViewport() {},
    getScissor: (v) => v.copy(vec4),
    setScissor() {},
    getScissorTest: () => false,
    setScissorTest() {},
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    shadowMap: { enabled: false, autoUpdate: true },
    xr: { enabled: false },
  };
}

test('applyReliefMapping and createMaterialLibrary inject parallax relief shader', () => {
  const textures = buildTextures();
  const sharedScale = { value: 0.016 };
  const mats = createMaterialLibrary(textures, sharedScale);

  assert.equal(mats.reliefRockMat.customProgramCacheKey(), 'relief-mapping-v1');
  assert.ok(mats.canyonCliffMat);
  assert.ok(mats.canyonMesaMat);
  assert.ok(mats.canyonBridgeMat);

  const mockShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <uv_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>',
  };
  mats.reliefRockMat.onBeforeCompile(mockShader);

  assert.equal(mats.reliefRockMat.defines.USE_RELIEF, 1);
  assert.equal(mockShader.uniforms.uParallaxScale, sharedScale);
  assert.equal(mockShader.uniforms.uReliefHeightMap.value, textures.rockHeightMap);
  assert.ok(mockShader.vertexShader.includes('vReliefUv = uv;'));
  assert.ok(mockShader.vertexShader.includes('vReliefFade'));
  assert.ok(mockShader.fragmentShader.includes('traceReliefUv'));
  assert.ok(mockShader.fragmentShader.includes('reliefTBN'));

  const customMat = applyReliefMapping(new THREE.MeshStandardMaterial(), textures.armorHeightMap, sharedScale);
  assert.equal(customMat.customProgramCacheKey(), 'relief-mapping-v1');

  const offScale = { value: 0 };
  const offMat = applyReliefMapping(new THREE.MeshStandardMaterial(), textures.armorHeightMap, offScale);
  assert.equal(offMat.defines.USE_RELIEF, undefined);
  assert.equal(offMat.customProgramCacheKey(), 'relief-mapping-off-v1');

  const minTex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const fallbackMats = createMaterialLibrary(
    {
      rockMap: minTex,
      rockNormalMap: minTex,
      rockHeightMap: minTex,
      armorMap: minTex,
      armorNormalMap: minTex,
      armorRoughMap: minTex,
      armorHeightMap: minTex,
    },
    offScale
  );
  assert.equal(fallbackMats.jungleCanopyDeepMat.defines.USE_RELIEF, undefined);
});

test('createPostFX sizes WebGL drawing buffer, times passes via timer query ext, and disposes cleanly', () => {
  createDomMock();
  globalThis.window.innerWidth = 904;
  globalThis.window.innerHeight = 407;
  globalThis.window.devicePixelRatio = 3;

  const sizeCalls = [];
  let deletedQueries = 0;
  let queryAvail = true;
  const timerExt = {
    TIME_ELAPSED_EXT: 0x88bf,
    GPU_DISJOINT_EXT: 0x8fbb,
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
  };
  const renderer = {
    ...makeMockRenderer(),
    getContext: () => ({
      getExtension: (name) => (name === 'EXT_disjoint_timer_query_webgl2' ? timerExt : null),
      createQuery: () => ({ id: 1 }),
      beginQuery() {},
      endQuery() {},
      getParameter: () => false,
      getQueryParameter: (_q, p) => (p === timerExt.QUERY_RESULT_AVAILABLE ? queryAvail : 2_500_000),
      deleteQuery() {
        deletedQueries++;
      },
    }),
    getSize: (v) => v.set(904, 407),
    getPixelRatio: () => 1,
    setPixelRatio() {},
    setSize(w, h, updateStyle) {
      sizeCalls.push({ w, h, updateStyle });
    },
  };
  const settings = {
    dprCap: '1.0',
    resScale: 65,
    msaa: 0,
    bloomDiv: 8,
    bloomStr: 0.2,
    exposure: 1,
    grain: 0,
    ca: 0,
  };
  let profOpen = true;
  const postfx = createPostFX({
    renderer,
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    settings,
    isProfilerOpen: () => profOpen,
  });

  assert.deepEqual(postfx.getInternalSize(), { width: 588, height: 265 });
  assert.deepEqual(sizeCalls.at(-1), { w: 588, h: 265, updateStyle: false });

  postfx.render();
  postfx.pollGpuQueries();
  assert.equal(postfx.gpuTimesMs.scene, 2.5);
  assert.equal(postfx.gpuTimesMs.grade, 2.5);
  assert.equal(postfx.gpuTimesMs.bloom, null);
  assert.ok(deletedQueries >= 2);

  // Disabled cinematic pass + native DPR + rebuild composer (exercises disposeComposerPasses)
  settings.dprCap = 'native';
  settings.msaa = 2;
  settings.bloomDiv = 4;
  settings.bloomStr = 0;
  postfx.buildComposer();
  postfx.getCinematicPass().enabled = false;
  queryAvail = false;
  profOpen = false;
  postfx.render();
  postfx.pollGpuQueries();
  assert.equal(postfx.gpuTimesMs.grade, null);
  assert.ok(postfx.getBloomPass());
});

test('createEnvironment sets up sky, PMREM IBL, lights, GGX ocean, and biome lerp', () => {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 320);
  const renderer = makeMockRenderer();
  const textures = buildTextures();
  const { skyUniforms, oceanUniforms, updateBiome } = createEnvironment(scene, renderer, textures, { ibl: 0.62 });

  assert.ok(skyUniforms.uCloudTex.value instanceof THREE.DataTexture);
  assert.equal(scene.environmentIntensity, 0.62);
  assert.ok(scene.environment);

  const oceanMesh = scene.children.find(
    (c) => c.isMesh && c.material?.customProgramCacheKey?.() === 'ocean-ggx-v3'
  );
  assert.ok(oceanMesh);

  const oceanShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <worldpos_vertex>',
    fragmentShader: '#include <common>\n#include <normal_fragment_maps>\n#include <dithering_fragment>',
  };
  oceanMesh.material.onBeforeCompile(oceanShader);
  assert.equal(oceanShader.uniforms.uBiomeMix, oceanUniforms.uBiomeMix);
  assert.ok(oceanShader.vertexShader.includes('vOceanWorldPos'));
  assert.ok(oceanShader.fragmentShader.includes('getOceanWorldNormal'));
  assert.ok(oceanShader.fragmentShader.includes('ggx'));

  updateBiome(1.0);
  assert.equal(skyUniforms.uBiomeMix.value, 1.0);
  assert.equal(oceanUniforms.uBiomeMix.value, 1.0);
  assert.ok(scene.fog.color.r > 0.5);

  updateBiome(0.0);
  assert.equal(skyUniforms.uBiomeMix.value, 0.0);
  assert.equal(oceanUniforms.uBiomeMix.value, 0.0);
  assert.ok(scene.fog.color.r < 0.4);
});

test('C5: applyTextureAnisotropy sets PC anisotropy=8, sunLight shadows configured, rt2 non-MSAA', () => {
  const textures = buildTextures();
  applyTextureAnisotropy(textures, 8);
  assert.equal(textures.arwingWhiteMap.anisotropy, 8);
  assert.equal(textures.armorMap.anisotropy, 8);

  const scene = new THREE.Scene();
  const { sunLight } = createEnvironment(scene, makeMockRenderer(), textures, { ibl: 0.62 });
  assert.equal(sunLight.castShadow, false);
  assert.equal(sunLight.shadow.mapSize.x, 1024);

  const postfx = createPostFX({
    renderer: {
      getContext: () => ({ getExtension: () => null }),
      getSize: (v) => v.set(1280, 720),
      getPixelRatio: () => 1,
      setPixelRatio() {},
      setSize() {},
    },
    scene,
    camera: new THREE.PerspectiveCamera(),
    settings: {
      dprCap: '1.75',
      resScale: 100,
      msaa: 4,
      bloomDiv: 2,
      bloomStr: 0.25,
      exposure: 1,
      grain: 0,
      ca: 0,
    },
    isProfilerOpen: () => false,
  });
  const pass = postfx.getCinematicPass();
  assert.equal(pass.needsSwap, false);
  const effDpr = Math.min(window.devicePixelRatio || 1, 1.75);
  assert.equal(postfx.getInternalSize().width, Math.max(320, Math.round(window.innerWidth * effDpr)));
});
