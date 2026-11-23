import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { buildTextures, applyTextureAnisotropy } from '../src/graphics/textures.js';
import { applyReliefMapping, createMaterialLibrary } from '../src/graphics/materials.js';
import { createGRing } from '../src/entities/scenery.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { createEnvironment } from '../src/graphics/environment.js';
import { buildHorizonPanoramaTexture, createBiomeVistaRings } from '../src/graphics/backdrop.js';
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
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>',
  };
  mats.reliefRockMat.onBeforeCompile(mockShader);

  assert.equal(mats.reliefRockMat.defines.USE_RELIEF, 1);
  assert.equal(mockShader.uniforms.uParallaxScale, sharedScale);
  assert.equal(mockShader.uniforms.uReliefHeightMap.value, textures.rockHeightMap);
  assert.ok(mockShader.vertexShader.includes('vReliefUv = uv;'));
  assert.ok(mockShader.vertexShader.includes('vReliefFade'));
  assert.ok(mockShader.vertexShader.includes('vHorizonDist'));
  assert.ok(mockShader.fragmentShader.includes('traceReliefUv'));
  assert.ok(mockShader.fragmentShader.includes('reliefTBN'));
  assert.ok(mockShader.fragmentShader.includes('horizonIgn'));

  const basicShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <fog_vertex>',
    fragmentShader: '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>',
  };
  mats.foamCollarMat.onBeforeCompile(basicShader);
  assert.equal(mats.foamCollarMat.customProgramCacheKey(), 'horizon-dissolve-240.0-306.0');
  assert.ok(basicShader.fragmentShader.includes('discard;'));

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

test('Lot 1: 100% of enemy, G-Ring, and boss reveal materials inject IGN horizon dissolve (240-306m)', () => {
  const textures = buildTextures();
  const sharedScale = { value: 0.016 };
  const mats = createMaterialLibrary(textures, sharedScale);

  const compileCheck = (mat, label) => {
    if (mat.isShaderMaterial) {
      assert.ok(mat.vertexShader.includes('vHorizonDist'), `${label}: ShaderMaterial missing vHorizonDist`);
      assert.ok(mat.fragmentShader.includes('horizonIgn'), `${label}: ShaderMaterial missing horizonIgn`);
      assert.ok(mat.fragmentShader.includes('discard;'), `${label}: ShaderMaterial missing discard`);
      return;
    }
    const shader = {
      uniforms: {},
      vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>\n#include <fog_vertex>',
      fragmentShader:
        '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n#include <opaque_fragment>',
    };
    mat.onBeforeCompile(shader);
    assert.ok(shader.vertexShader.includes('vHorizonDist'), `${label}: missing vHorizonDist`);
    assert.ok(shader.fragmentShader.includes('horizonIgn'), `${label}: missing horizonIgn`);
    assert.ok(shader.fragmentShader.includes('discard;'), `${label}: missing discard`);
  };

  // Boa armor/saddle/belly materials in material library
  for (const key of ['boaArmorMat', 'boaSaddleMat', 'boaBellyMat']) {
    compileCheck(mats[key], `materials.${key}`);
  }

  // All 9 enemy classes (+ Toucan/Macaw variants) and both G-Ring variants
  const arenas = createWorldArenas(new THREE.Group(), textures);
  const seen = new Set();
  for (const [kind, pool] of Object.entries(arenas.enemyPools)) {
    const checkCount = kind === 'wasp' ? 2 : 1;
    for (let i = 0; i < checkCount; i++) {
      pool.slots[i].mesh.traverse((child) => {
        if (!child.isMesh || !child.material || seen.has(child.material)) return;
        seen.add(child.material);
        compileCheck(child.material, `enemy.${kind}[${i}]`);
      });
      const rig = pool.slots[i].mesh.userData?.damageRig;
      if (rig) {
        for (const b of rig.bindings) {
          assert.equal(b.dmgMat.customProgramCacheKey(), b.baseMat.customProgramCacheKey());
          compileCheck(b.dmgMat, `enemy.${kind}.dmgClone`);
        }
      }
    }
  }

  for (const isUpg of [false, true]) {
    createGRing(isUpg).traverse((child) => {
      if (!child.isMesh || !child.material || seen.has(child.material)) return;
      seen.add(child.material);
      compileCheck(child.material, `gRing(${isUpg})`);
    });
  }

  // All 3 bosses: every mesh visible during BOSS_REVEAL (exclude hidden combat-only beams/muzzles/orbs)
  const bosses = [
    ['bastion', createIronBastionBoss(mats)],
    ['goliath', createCanyonGoliathBoss(mats)],
    ['boa', createAmazonBoaBoss(mats)],
  ];
  for (const [name, b] of bosses) {
    const walkVisible = (obj) => {
      if (!obj.visible && obj !== b.root) return;
      if (obj.isMesh && obj.material && !seen.has(obj.material)) {
        seen.add(obj.material);
        compileCheck(obj.material, `boss.${name}`);
      }
      for (const ch of obj.children) walkVisible(ch);
    };
    walkVisible(b.root);
  }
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
  const { skyUniforms, oceanUniforms, vistaRings, updateBiome } = createEnvironment(scene, renderer, textures, {
    ibl: 0.62,
  });

  assert.ok(skyUniforms.uCloudTex.value instanceof THREE.DataTexture);
  assert.ok(skyUniforms.uHorizonTex.value instanceof THREE.DataTexture);
  assert.equal(vistaRings.length, 3);
  assert.equal(vistaRings[0].visible, true);
  assert.equal(vistaRings[1].visible, false);
  assert.equal(vistaRings[2].visible, false);
  assert.equal(scene.environmentIntensity, 0.62);
  assert.ok(scene.environment);

  const oceanMesh = scene.children.find(
    (c) => c.isMesh && c.material?.customProgramCacheKey?.() === 'ocean-starfox-v4'
  );
  assert.ok(oceanMesh);

  const oceanShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <worldpos_vertex>',
    fragmentShader: '#include <common>\n#include <normal_fragment_maps>\n#include <opaque_fragment>',
  };
  oceanMesh.material.onBeforeCompile(oceanShader);
  assert.equal(oceanShader.uniforms.uBiomeMix, oceanUniforms.uBiomeMix);
  assert.equal(oceanShader.uniforms.uFoamTex, oceanUniforms.uFoamTex);
  assert.equal(oceanShader.uniforms.uWaterQuality, oceanUniforms.uWaterQuality);
  assert.ok(oceanShader.vertexShader.includes('vOceanWorldPos'));
  assert.ok(oceanShader.vertexShader.includes('vOceanDist'));
  assert.ok(oceanShader.fragmentShader.includes('getOceanWorldNormal'));
  assert.ok(oceanShader.fragmentShader.includes('ggxTight'));
  assert.ok(oceanShader.fragmentShader.includes('uFoamTex'));

  updateBiome(1.0, 0.0, 0);
  assert.equal(skyUniforms.uBiomeMix.value, 1.0);
  assert.equal(oceanUniforms.uBiomeMix.value, 1.0);
  assert.equal(vistaRings[0].visible, false);
  assert.equal(vistaRings[1].visible, true);
  assert.equal(vistaRings[2].visible, false);
  assert.ok(scene.fog.color.r > 0.5);

  updateBiome(0.5, 0.5, 14.0);
  assert.equal(vistaRings[2].visible, true);
  assert.equal(vistaRings[2].position.y, 14.0);
  assert.equal(vistaRings[2].material.transparent, true);

  updateBiome(0.0, 1.0, 14.0);
  assert.equal(vistaRings[0].visible, false);
  assert.equal(vistaRings[1].visible, false);
  assert.equal(vistaRings[2].visible, true);
  assert.equal(vistaRings[2].material.transparent, false);

  updateBiome(0.0, 0.0, 0);
  assert.equal(skyUniforms.uBiomeMix.value, 0.0);
  assert.equal(oceanUniforms.uBiomeMix.value, 0.0);
  assert.equal(vistaRings[0].visible, true);
  assert.ok(scene.fog.color.r < 0.4);
});

test('buildHorizonPanoramaTexture and createBiomeVistaRings populate 360° 3-biome backdrop', () => {
  const tex = buildHorizonPanoramaTexture(128, 32);
  assert.equal(tex.image.width, 128);
  assert.equal(tex.image.height, 96);
  const data = tex.image.data;
  for (let strip = 0; strip < 3; strip++) {
    let nonZeroAlpha = 0;
    const base = strip * 32 * 128 * 4;
    for (let i = 3; i < 32 * 128 * 4; i += 4) {
      if (data[base + i] > 10) nonZeroAlpha++;
    }
    assert.ok(nonZeroAlpha > 100, `Strip ${strip} should contain horizon coverage`);
  }

  const scene = new THREE.Scene();
  const { rings, update } = createBiomeVistaRings(scene);
  assert.equal(rings.length, 3);
  for (const r of rings) {
    assert.ok(r.geometry.attributes.position.count > 100);
    assert.ok(r.geometry.attributes.color.count === r.geometry.attributes.position.count);
  }
  update(0, 1, 14);
  assert.equal(rings[2].position.y, 14);
  update(0, 1, 14);
  assert.equal(rings[2].visible, true);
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
