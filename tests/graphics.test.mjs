import { flushMicrotasks } from './helpers/asyncWait.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { assertSameRef, assertNotSameRef } from './helpers/assertSameRef.mjs';
import { SUN_DIR } from '../src/core/math.js';
import { KawaseBloomPass } from '../src/graphics/kawaseBloom.js';
import { loadPrebakedProceduralTextures } from '../src/graphics/proceduralTexturePrebake.js';
import { PROC_TEX_SPECS } from '../src/graphics/proceduralTextureSpecs.js';
import {
  buildTextures,
  applyTextureAnisotropy,
  hydrateDeferredTextures,
  hydrateDeferredTextureStep,
  hydratePhotogrammetryRockTextures,
  hydratePhotogrammetryOilRigTextures,
  hydratePhotogrammetryCanyonTextures,
  hydratePhotogrammetryFoliageAtlas,
  hydratePhotogrammetryParallaxAtlas,
  hydratePhotogrammetryWaterfallAssets,
  clearWaterfallAssets,
  hydrateGRingPbrTextures,
} from '../src/graphics/textures.js';
import {
  WATERFALL_ALPHA_FLOOR,
  FALLBACK_WATERFALL_FX_TEX,
  FALLBACK_GORGE_TEX,
  SHARED_WATERFALL_UNIFORMS,
  bindWaterfallAssets,
} from '../src/graphics/waterfallState.js';
import { updateWaterfallVisuals } from '../src/graphics/sceneVisualSystems.js';
import {
  BIOME_PARALLAX_SPECS,
  SHARED_PARALLAX_UNIFORMS,
  bindParallaxAtlas,
  clearParallaxAtlas,
  createBiomeParallaxCurtains,
} from '../src/graphics/parallaxCurtains.js';
import { createJungleWildlife } from '../src/graphics/jungleWildlife.js';
import {
  applyReliefMapping,
  createMaterialLibrary,
  rebindSector3MaterialTextures,
  SHARED_RELIEF_UNIFORMS,
  SHARED_RIVER_MIST_UNIFORMS,
  syncRiverMistUniforms,
} from '../src/graphics/materials.js';
import {
  applyGraphicSettings,
  freezeStaticSubtree,
  markStaticSubtreeDirty,
} from '../src/graphics/GraphicEngine.js';
import { initGraphicsAssets } from '../src/graphics/graphicsAssetsInit.js';
import { createGRing } from '../src/entities/scenery.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { SUN_OPTICS_SPEC, createEnvironment, createLazyBiomeFeature } from '../src/graphics/environment.js';
import { buildHorizonPanoramaTexture, createBiomeVistaRings } from '../src/graphics/backdrop.js';
import { createPostFX, resolveZoomOutScale } from '../src/graphics/postfx.js';

createDomMock();

function makeMockRenderer() {
  const vec4 = new THREE.Vector4();
  return {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    capabilities: { isWebGL2: true, maxTextureSize: 4096 },
    extensions: { has: () => true, get: () => ({}) },
    state: { buffers: { depth: { setMask() {} }, color: { setMask() {} } } },
    getContext: () => ({ getExtension: () => null }),
    getPixelRatio: () => 1,
    setPixelRatio() {},
    setSize() {},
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
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n#include <fog_fragment>',
  };
  mats.reliefRockMat.onBeforeCompile(mockShader);

  assert.equal(mats.reliefRockMat.defines.USE_RELIEF, 1);
  assert.equal(mockShader.uniforms.uParallaxScale, sharedScale);
  assertSameRef(mockShader.uniforms.uReliefHeightMap.value, textures.rockHeightMap);
  assertSameRef(mockShader.uniforms.uRiverMistParams, SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams);
  assert.ok(mockShader.vertexShader.includes('vReliefUv = uv;'));
  assert.ok(mockShader.vertexShader.includes('vReliefFade'));
  assert.ok(mockShader.vertexShader.includes('vHorizonDist'));
  assert.ok(mockShader.vertexShader.includes('vRiverMistWPos'));
  assert.ok(mockShader.fragmentShader.includes('uRiverMistParams'));
  assert.ok(mockShader.fragmentShader.includes('traceReliefUv'));
  assert.ok(mockShader.fragmentShader.includes('reliefTBN'));
  assert.ok(mockShader.fragmentShader.includes('textureLod(uReliefHeightMap,cUv,hLod).r'));
  assert.ok(mockShader.fragmentShader.includes('mix(16.0,8.0,abs(vt.z))'));
  assert.ok(mockShader.fragmentShader.includes('baseUv-maxOff*0.5'));
  assert.ok(mockShader.fragmentShader.includes('for(int j=0;j<4;j++)'));
  assert.ok(mockShader.fragmentShader.includes('_rLod=log2(min('));
  assert.ok(mockShader.fragmentShader.includes('float _hLod=clamp(_rLod*0.5,0.0,2.0);'));
  assert.ok(mockShader.fragmentShader.includes('float _sFade=smoothstep(0.05,0.65,_rFade);'));
  assert.ok(mockShader.fragmentShader.includes('_rFade>0.05?traceReliefShadow('));
  assert.equal(mockShader.fragmentShader.includes('_rFade>=0.05'), false);
  assert.ok(mockShader.fragmentShader.includes('1.0/nSteps'));
  assert.equal(mockShader.fragmentShader.includes('uReliefHeightMap,cUv,hLod).a'), false);
  assert.ok(mockShader.fragmentShader.includes('horizonIgn'));

  assert.equal(mats.foamCollarMat.isShaderMaterial, true);
  assert.equal(mats.foamCollarMat.customProgramCacheKey(), 'water-collar-surf-v1');
  assert.ok(mats.foamCollarMat.vertexShader.includes('vHorizonDist'));
  assert.ok(mats.foamCollarMat.fragmentShader.includes('horizonIgn'));
  assert.ok(mats.foamCollarMat.fragmentShader.includes('discard;'));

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

  // Zoom-out invariant (Track J2): 90% browser page zoom on HiDPI (inner 1005x452, screen 904x407, dpr 2.70)
  // must keep numeric dprCap pixel budget aligned with 100% zoom, while leaving native/1x/multi-monitor untouched.
  assert.equal(resolveZoomOutScale(null), 1);
  assert.equal(
    resolveZoomOutScale({
      devicePixelRatio: 1,
      innerWidth: 1280,
      innerHeight: 720,
      screen: { width: 800, height: 600 },
    }),
    1
  );
  assert.equal(
    resolveZoomOutScale({
      devicePixelRatio: 3,
      innerWidth: 904,
      innerHeight: 406,
      screen: { width: 904, height: 407 },
    }),
    1
  );
  assert.equal(
    resolveZoomOutScale({
      devicePixelRatio: 2,
      innerWidth: 3200,
      innerHeight: 900,
      screen: { width: 1920, height: 1080 },
    }),
    1
  );
  const z90 = resolveZoomOutScale({
    devicePixelRatio: 2.698958,
    innerWidth: 1005,
    innerHeight: 452,
    screen: { width: 904, height: 407 },
  });
  assert.ok(Math.abs(z90 - 904 / 1005) < 1e-6);
  // Orientation-agnostic (portrait screen metadata with landscape inner viewport)
  assert.equal(
    resolveZoomOutScale({
      devicePixelRatio: 2.698958,
      innerWidth: 1005,
      innerHeight: 452,
      screen: { width: 407, height: 904 },
    }),
    z90
  );
  const prevWinMetrics = {
    iw: globalThis.window.innerWidth,
    ih: globalThis.window.innerHeight,
    dpr: globalThis.window.devicePixelRatio,
    screen: globalThis.window.screen,
  };
  Object.assign(globalThis.window, {
    innerWidth: 1005,
    innerHeight: 452,
    devicePixelRatio: 2.698958,
    screen: { width: 904, height: 407 },
  });
  postfx.resizeRenderer();
  assert.deepEqual(postfx.getInternalSize(), { width: 588, height: 264 });
  Object.assign(globalThis.window, {
    innerWidth: prevWinMetrics.iw,
    innerHeight: prevWinMetrics.ih,
    devicePixelRatio: prevWinMetrics.dpr,
    screen: prevWinMetrics.screen,
  });
  postfx.resizeRenderer();
  assert.deepEqual(postfx.getInternalSize(), { width: 588, height: 265 });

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

  // AA debug mode persistence across resize & composer rebuild
  postfx.setAaDebugMode(1);
  assert.equal(postfx.getAaDebugMode(), 1);
  assert.equal(postfx.getCinematicPass().uniforms.uFxaaMode.value, 2.0);
  postfx.setAaDebugMode(2);
  assert.equal(postfx.getCinematicPass().uniforms.uFxaaMode.value, 3.0);
  postfx.setAaDebugMode(3);
  assert.equal(postfx.getCinematicPass().uniforms.uFxaaMode.value, 0.0);
  postfx.setAaDebugMode(0);
  settings.fxaa = true;
  postfx.resizeRenderer();
  assert.equal(postfx.getCinematicPass().uniforms.uFxaaMode.value, 1.0);

  // Zero-reallocation DRS viewport scaling (msaa=0) across UnrealBloom and Dual-Kawase 2-mip bloom
  settings.msaa = 0;
  settings.bloomStr = 0.26;
  settings.bloomMode = 'unreal';
  postfx.syncBloomMode(settings);
  assert.equal(postfx.getBloomMode(), 'unreal');
  assert.equal(postfx.getRenderTargets().length, 13);
  const rtBefore = postfx.getHdrRenderTarget();
  settings.resCeiling = 100;
  settings.resScale = 100;
  postfx.resizeRenderer();
  const alloc = postfx.getAllocatedSize();
  const sizeAfterCeil = sizeCalls.length;
  postfx.setDynamicScale(75);
  assert.equal(postfx.getHdrRenderTarget(), rtBefore);
  assert.equal(rtBefore.scissorTest, false);
  const drsSize = postfx.getInternalSize();
  assert.ok(drsSize.width < alloc.width);
  // A3: DRS scales the WebGL output canvas drawing buffer for grade/postfx while keeping HDR RT zero-realloc
  assert.equal(sizeCalls.length, sizeAfterCeil + 1);
  assert.deepEqual(sizeCalls[sizeCalls.length - 1], { w: drsSize.width, h: drsSize.height, updateStyle: false });
  assert.ok(postfx.getCinematicPass().uniforms.uViewportUvScale.value.x < 1.0);
  assert.ok(postfx.getBloomPass().materialHighPassFilter.uniforms.uViewportUvScale.value.x < 1.0);

  // MSAA > 0 (ULTRA) DRS resizes the backing RT so 4x MSAA resolve + UnrealBloom reclaim bandwidth
  settings.msaa = 4;
  settings.resScale = 65;
  postfx.setDynamicScale(65);
  assert.ok(postfx.getAllocatedSize().width < alloc.width);
  settings.msaa = 0;
  settings.resScale = 100;
  postfx.resizeRenderer();

  // Switch live to Dual-Kawase 2-mip bloom (only 2 bloom RTs = 4 total, 3 passes, fused composite)
  settings.bloomMode = 'kawase';
  postfx.syncBloomMode(settings);
  assert.equal(postfx.getBloomMode(), 'kawase');
  assert.equal(postfx.getRenderTargets().length, 4);
  assert.ok(postfx.getCinematicPass().uniforms.tBloom.value);
  assert.ok(postfx.getCinematicPass().uniforms.uKawaseBloomStr.value > 0);
  postfx.setDynamicScale(70);
  assert.ok(postfx.getBloomPass().down1Mat.uniforms.uViewportUvScale.value.x < 1.0);
  postfx.getCinematicPass().enabled = true;
  postfx.render();
  postfx.resizeRenderer();
  postfx.getBloomPass().enabled = false;
  postfx.render();
  assert.equal(postfx.getCinematicPass().uniforms.uKawaseBloomStr.value, 0);
  assert.equal(postfx.gpuTimesMs.bloom, null);

  // FastBloom disposes Kawase RTs cleanly (only 2 RTs total)
  settings.bloomMode = 'fast';
  postfx.syncBloomMode(settings);
  assert.equal(postfx.getBloomMode(), 'fast');
  assert.equal(postfx.getRenderTargets().length, 2);
  assert.equal(postfx.getCinematicPass().uniforms.tBloom.value, null);
  assert.ok(postfx.getCinematicPass().uniforms.uFastBloom.value > 0);
});

test('createPostFX Phase 2b: RGBA16F HDR RT, _fsQuad variant swap, FXAA 3.11 Console, sun flare in cruise, and single resizeRenderer pass', () => {
  createDomMock();
  globalThis.window.innerWidth = 1280;
  globalThis.window.innerHeight = 720;
  globalThis.window.devicePixelRatio = 1;

  const sizeCalls = [];
  const compiledVariantKeys = [];
  const renderer = {
    ...makeMockRenderer(),
    getSize: (v) => v.set(1280, 720),
    setSize(w, h, updateStyle) {
      sizeCalls.push({ w, h, updateStyle });
    },
    compile(mesh) {
      compiledVariantKeys.push(mesh?.material?.customProgramCacheKey?.());
    },
  };
  const settings = {
    preset: 'MOBILE',
    dprCap: '1.0',
    resCeiling: 100,
    resScale: 75,
    msaa: 0,
    fxaa: false,
    bloomMode: 'kawase',
    bloomDiv: 4,
    bloomStr: 0.25,
    exposure: 1,
    grain: 0,
    ca: 0,
  };
  const postfx = createPostFX({
    renderer,
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    settings,
    isProfilerOpen: () => false,
  });

  // 0. Boot prewarm compiles all 3 cinematic variants (0 stutter on first combat swap) & single initial resize
  assert.deepEqual(compiledVariantKeys.slice().sort(), [
    'cinematic-cruise-fxaa-v2',
    'cinematic-cruise-nofxaa-v2',
    'cinematic-full-v2',
  ]);
  assert.equal(sizeCalls.length, 1);

  // 1. HalfFloat RGBA HDR RTs (R11F reverted due to Iris Xe CCS_E regression)
  const hdrRt = postfx.getHdrRenderTarget();
  assert.equal(hdrRt.texture.format, THREE.RGBAFormat);
  assert.equal(hdrRt.texture.type, THREE.HalfFloatType);
  assert.equal(postfx.getRenderTargets()[1].rt.texture.format, THREE.RGBAFormat);
  assert.equal(postfx.getRenderTargets()[1].rt.texture.type, THREE.HalfFloatType);

  // 2. Zero Kawase RT thrash on unchanged resScale = 75, and strictly 1 resize when resScale changes (75 -> 60)
  const kawaseRts = postfx.getRenderTargets().filter((t) => t.name.startsWith('kawase_'));
  let kawaseSetSizeCount = 0;
  const origMip1SetSize = kawaseRts[0].rt.setSize.bind(kawaseRts[0].rt);
  kawaseRts[0].rt.setSize = (...args) => {
    kawaseSetSizeCount += 1;
    return origMip1SetSize(...args);
  };
  sizeCalls.length = 0;
  postfx.resizeRenderer();
  assert.equal(sizeCalls.length, 1);
  assert.deepEqual(sizeCalls[0], { w: 960, h: 540, updateStyle: false });
  assert.equal(kawaseSetSizeCount, 0);
  assert.equal(kawaseRts[0].rt.width, 240);
  assert.equal(kawaseRts[0].rt.height, 135);
  settings.resScale = 60;
  sizeCalls.length = 0;
  postfx.resizeRenderer();
  assert.equal(sizeCalls.length, 1);
  assert.deepEqual(sizeCalls[0], { w: 768, h: 432, updateStyle: false });
  assert.equal(kawaseSetSizeCount, 1);
  assert.equal(kawaseRts[0].rt.width, 192);
  assert.equal(kawaseRts[0].rt.height, 108);

  // 2b. Toggling off -> kawase at resScale = 60 allocates Kawase directly at scaled dims (zero permanent overshoot)
  settings.bloomMode = 'off';
  postfx.syncBloomMode(settings);
  assert.equal(postfx.getRenderTargets().filter((t) => t.name.startsWith('kawase_')).length, 0);
  settings.bloomMode = 'kawase';
  postfx.syncBloomMode(settings);
  const toggledKawase = postfx.getRenderTargets().filter((t) => t.name.startsWith('kawase_'));
  assert.equal(toggledKawase[0].rt.width, 192);
  assert.equal(toggledKawase[0].rt.height, 108);

  settings.resScale = 75;
  postfx.resizeRenderer();

  // 3. Specialized cinematic variants share uniforms, keep _fsQuad.material synced, and retain evalSunLensFlare
  const pass = postfx.getCinematicPass();
  const sharedUniforms = pass.uniforms;
  assert.equal(postfx.getActiveCinematicVariant(), 'cruise-nofxaa');
  assert.equal(pass.material.customProgramCacheKey(), 'cinematic-cruise-nofxaa-v2');
  assert.equal(pass._fsQuad.material, pass.material);
  assert.equal(pass.material.uniforms, sharedUniforms);
  assert.equal(pass.material.fragmentShader.includes('evalFxaaConsole'), false);
  assert.equal(pass.material.fragmentShader.includes('evalSunLensFlare'), true);

  sharedUniforms.uFxaaMode.value = 1.0;
  postfx.render();
  assert.equal(postfx.getActiveCinematicVariant(), 'cruise-fxaa');
  assert.equal(pass.material.customProgramCacheKey(), 'cinematic-cruise-fxaa-v2');
  assert.equal(pass._fsQuad.material, pass.material);
  assert.equal(pass.material.uniforms, sharedUniforms);
  assert.equal(pass.material.fragmentShader.includes('evalFxaaConsole'), true);
  assert.equal(pass.material.fragmentShader.includes('evalSunLensFlare'), true);
  assert.equal(pass.material.fragmentShader.includes('for('), false);
  assert.equal(pass.material.fragmentShader.includes('sqrt(l/'), false);

  // Sun flare stays on cruise-fxaa (does not fall back to full)
  sharedUniforms.uSunFlare.value.w = 0.8;
  postfx.render();
  assert.equal(postfx.getActiveCinematicVariant(), 'cruise-fxaa');
  assert.equal(pass._fsQuad.material, pass.material);
  sharedUniforms.uSunFlare.value.w = 0;

  // Each active heavy FX trigger switches to fullMat sharing exact same uniforms & _fsQuad.material
  const triggers = [
    () => (sharedUniforms.uRollWarp.value.w = 0.5),
    () => (sharedUniforms.uRcsJet0.value.w = 0.5),
    () => (sharedUniforms.uRcsJet1.value.w = 0.5),
    () => (sharedUniforms.uBlastWave.value.w = 0.5),
    () => (sharedUniforms.uChromaticAberration.value = 0.001),
    () => (sharedUniforms.uGrainIntensity.value = 0.02),
    () => (sharedUniforms.uDesaturate.value = 0.5),
    () => (sharedUniforms.uFastBloom.value = 0.3),
    () => (sharedUniforms.uFxaaMode.value = 2.0),
    () => (sharedUniforms.uFxaaMode.value = 3.0),
  ];
  const resets = [
    () => (sharedUniforms.uRollWarp.value.w = 0),
    () => (sharedUniforms.uRcsJet0.value.w = 0),
    () => (sharedUniforms.uRcsJet1.value.w = 0),
    () => (sharedUniforms.uBlastWave.value.w = 0),
    () => (sharedUniforms.uChromaticAberration.value = 0),
    () => (sharedUniforms.uGrainIntensity.value = 0),
    () => (sharedUniforms.uDesaturate.value = 0),
    () => (sharedUniforms.uFastBloom.value = 0),
    () => (sharedUniforms.uFxaaMode.value = 1.0),
    () => (sharedUniforms.uFxaaMode.value = 1.0),
  ];
  for (let i = 0; i < triggers.length; i++) {
    triggers[i]();
    postfx.render();
    assert.equal(postfx.getActiveCinematicVariant(), 'full');
    assert.equal(pass.material.customProgramCacheKey(), 'cinematic-full-v2');
    assert.equal(pass._fsQuad.material, pass.material);
    assert.equal(pass.material.uniforms, sharedUniforms);
    assert.ok(pass.material.fragmentShader.includes('s2rIns'));
    resets[i]();
  }
  postfx.render();
  assert.equal(postfx.getActiveCinematicVariant(), 'cruise-fxaa');
  assert.equal(pass._fsQuad.material, pass.material);

  // setAaDebugMode(1) switches immediately to full and keeps _fsQuad.material synced; dispose() disposes each of the 3 variants exactly once
  const variantMats = new Set();
  sharedUniforms.uFxaaMode.value = 0;
  postfx.render();
  variantMats.add(pass.material);
  sharedUniforms.uFxaaMode.value = 1;
  postfx.render();
  variantMats.add(pass.material);
  postfx.setAaDebugMode(1);
  assert.equal(postfx.getActiveCinematicVariant(), 'full');
  assert.equal(pass._fsQuad.material, pass.material);
  variantMats.add(pass.material);
  assert.equal(variantMats.size, 3);
  const disposedCounts = new Map();
  for (const m of variantMats) {
    disposedCounts.set(m, 0);
    const origDispose = m.dispose.bind(m);
    m.dispose = () => {
      disposedCounts.set(m, disposedCounts.get(m) + 1);
      return origDispose();
    };
  }
  // Canary: missing _fsQuad / fsQuad logs a warning instead of silent no-op degradation
  const savedQuad = pass._fsQuad;
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    pass._fsQuad = undefined;
    postfx.setAaDebugMode(0);
    assert.ok(warns.some((w) => w.includes('quad property not found')));
  } finally {
    pass._fsQuad = savedQuad;
    console.warn = origWarn;
  }

  postfx.dispose();
  for (const [, count] of disposedCounts) assert.equal(count, 1);
});

test('createPostFX timeGpuPass records offscreen pass, skips when profiler closed, resets on context loss, and never leaks on throw', () => {
  createDomMock();
  globalThis.window.innerWidth = 1280;
  globalThis.window.innerHeight = 720;
  globalThis.window.devicePixelRatio = 1;

  const timerExt = {
    TIME_ELAPSED_EXT: 0x88bf,
    GPU_DISJOINT_EXT: 0x8fbb,
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
  };
  let createdQ = 0;
  let endedQ = 0;
  let deletedQ = 0;
  let avail = true;
  const listeners = new Map();
  const gl = {
    getExtension: (name) => (name === 'EXT_disjoint_timer_query_webgl2' ? timerExt : null),
    createQuery: () => ({ id: ++createdQ }),
    beginQuery() {},
    endQuery() {
      endedQ++;
    },
    getParameter: () => false,
    getQueryParameter: (_q, p) => (p === timerExt.QUERY_RESULT_AVAILABLE ? avail : 1_750_000),
    deleteQuery() {
      deletedQ++;
    },
    isContextLost: () => false,
  };
  const renderer = {
    ...makeMockRenderer(),
    getContext: () => gl,
    getSize: (v) => v.set(1280, 720),
    domElement: {
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      removeEventListener: (ev) => listeners.delete(ev),
    },
  };
  let profOpen = false;
  const postfx = createPostFX({
    renderer,
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    settings: { dprCap: '1.0', resScale: 100, msaa: 0, bloomDiv: 8, bloomStr: 0, exposure: 1, grain: 0, ca: 0 },
    isProfilerOpen: () => profOpen,
  });

  // Closed profiler: zero queries allocated, returns fn result, offscreen stays null
  assert.equal(
    postfx.timeGpuPass('offscreen', () => 42),
    42
  );
  assert.equal(createdQ, 0);
  assert.equal(postfx.gpuTimesMs.offscreen, null);

  // Open profiler: records offscreen timing after pollGpuQueries
  profOpen = true;
  assert.equal(
    postfx.timeGpuPass('offscreen', () =>
      // Nested timeGpuPass must be a safe no-op (no double gl.beginQuery / INVALID_OPERATION)
      postfx.timeGpuPass('scene', () => 'ok')
    ),
    'ok'
  );
  assert.equal(createdQ, 1);
  assert.equal(endedQ, 1);
  postfx.pollGpuQueries();
  assert.equal(postfx.gpuTimesMs.offscreen, 1.75);
  assert.equal(postfx.gpuTimesMs.scene, null);
  assert.equal(deletedQ, 1);

  // GPU_DISJOINT_EXT === true must discard query result without overwriting offscreen
  assert.equal(postfx.getGpuDisjointCount(), 0);
  const prevGetParam = gl.getParameter;
  gl.getParameter = (p) => (p === timerExt.GPU_DISJOINT_EXT ? true : prevGetParam(p));
  postfx.timeGpuPass('offscreen', () => null);
  postfx.pollGpuQueries();
  assert.equal(postfx.gpuTimesMs.offscreen, 1.75);
  assert.equal(postfx.getGpuDisjointCount(), 1);
  gl.getParameter = prevGetParam;
  const createdBeforeThrow = createdQ;
  const deletedBeforeThrow = deletedQ;

  // Throwing fn: still ends query and deletes it cleanly on poll/dispose
  avail = false;
  assert.throws(
    () =>
      postfx.timeGpuPass('offscreen', () => {
        throw new Error('offscreen boom');
      }),
    /offscreen boom/
  );
  assert.equal(createdQ, createdBeforeThrow + 1);
  assert.equal(endedQ, createdBeforeThrow + 1);

  // Context loss resets offscreen to null without attempting gl.deleteQuery
  listeners.get('webglcontextlost')?.();
  assert.equal(postfx.gpuTimesMs.offscreen, null);
  assert.equal(deletedQ, deletedBeforeThrow);

  // Restored + throw + dispose deletes queued query cleanly
  listeners.get('webglcontextrestored')?.();
  // Pending query cap (>= 48) stops allocating new WebGL queries if drain stalls
  avail = false;
  const createdBeforeCap = createdQ;
  for (let i = 0; i < 60; i++) postfx.timeGpuPass('offscreen', () => null);
  assert.equal(createdQ - createdBeforeCap, 48);
  listeners.get('webglcontextlost')?.();
  listeners.get('webglcontextrestored')?.();
  const deletedBeforeDispose = deletedQ;
  assert.throws(
    () =>
      postfx.timeGpuPass('offscreen', () => {
        throw new Error('post-restore boom');
      }),
    /post-restore boom/
  );
  postfx.dispose();
  assert.equal(deletedQ, deletedBeforeDispose + 1);
});

test('createPostFX async WebGL2 sun occlusion query drives anamorphic flare on HIGH/ULTRA and gates off on MOBILE', () => {
  createDomMock();
  globalThis.window.innerWidth = 1280;
  globalThis.window.innerHeight = 720;
  globalThis.window.devicePixelRatio = 1;

  let occResult = 1;
  let occAvail = true;
  let createdQ = 0;
  let deletedQ = 0;
  let beginCalls = 0;
  const occGl = {
    ANY_SAMPLES_PASSED_CONSERVATIVE: 0x8d6a,
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
    getExtension: () => null,
    createQuery: () => ({ id: ++createdQ }),
    beginQuery(target) {
      if (target === 0x8d6a) beginCalls++;
    },
    endQuery() {},
    getQueryParameter(_q, p) {
      return p === 0x8867 ? occAvail : occResult;
    },
    deleteQuery() {
      deletedQ++;
    },
  };
  const renderer = {
    ...makeMockRenderer(),
    autoClear: true,
    render(sc) {
      for (const child of sc?.children || []) {
        child.onBeforeRender?.();
        child.onAfterRender?.();
      }
    },
    getContext: () => occGl,
    getSize: (v) => v.set(1280, 720),
    getPixelRatio: () => 1,
    setPixelRatio() {},
    setSize() {},
  };
  const cam = new THREE.PerspectiveCamera(61.9, 16 / 9, 0.3, 620);
  cam.position.set(0, 10, 0);
  cam.lookAt(-58, 29, -79);
  cam.updateMatrixWorld();

  const settings = {
    preset: 'HIGH',
    dprCap: '1.35',
    resScale: 100,
    msaa: 0,
    bloomDiv: 4,
    bloomStr: 0.26,
    exposure: 1,
    grain: 0,
    ca: 0.0012,
  };
  const postfx = createPostFX({
    renderer,
    scene: new THREE.Scene(),
    camera: cam,
    settings,
    isProfilerOpen: () => false,
  });

  // Frame 1: in view -> issues occlusion query
  postfx.updateSunFlare({ dt: 1 / 60, biomeMix: 0, jungleMix: 0 });
  postfx.render();
  assert.equal(beginCalls, 1);

  // Frame 2: query available with samples passed -> vis rises smoothly
  postfx.updateSunFlare({ dt: 0.2, biomeMix: 1, jungleMix: 0 });
  const stVisible = postfx.getSunFlareState();
  assert.equal(stVisible.enabled, true);
  assert.equal(stVisible.inView, true);
  assert.equal(stVisible.rawVis, 1);
  assert.ok(stVisible.vis > 0.8, `Expected visible flare > 0.8, got ${stVisible.vis}`);
  assert.ok(postfx.getCinematicPass().uniforms.uSunFlare.value.w > 0.8);
  assert.ok(postfx.getCinematicPass().material.fragmentShader.includes('evalSunLensFlare'));

  // Frame 3: occluded (0 samples passed) -> decays smoothly to 0
  occResult = 0;
  postfx.render();
  postfx.updateSunFlare({ dt: 0.8, biomeMix: 0, jungleMix: 1 });
  postfx.updateSunFlare({ dt: 0.8, biomeMix: 0, jungleMix: 1 });
  assert.equal(postfx.getSunFlareState().rawVis, 0);
  assert.equal(postfx.getSunFlareState().vis, 0);

  // Pending query not yet available + rebuild flushes cleanly without leaks
  occAvail = false;
  postfx.render();
  postfx.pollGpuQueries();
  assert.ok(createdQ > deletedQ);
  postfx.buildComposer();
  assert.equal(deletedQ, createdQ);

  // CUSTOM preset with bloomDiv<=4 keeps flare enabled; MOBILE/BALANCED gates it off
  settings.preset = 'CUSTOM';
  postfx.updateSunFlare({ dt: 0 });
  assert.equal(postfx.getSunFlareState().enabled, true);

  settings.preset = 'MOBILE';
  postfx.updateSunFlare({ dt: 1 / 60 });
  assert.equal(postfx.getSunFlareState().enabled, false);
  assert.equal(postfx.getSunFlareState().vis, 0);
  assert.equal(postfx.getCinematicPass().uniforms.uSunFlare.value.w, 0);

  // Explicit sunMode overrides preset tier (0/1 -> flare off, 2 -> flare on even on MOBILE)
  settings.sunMode = 2;
  postfx.updateSunFlare({ dt: 1 / 60 });
  assert.equal(postfx.getSunFlareState().enabled, true);
  settings.preset = 'HIGH';
  settings.sunMode = 1;
  postfx.updateSunFlare({ dt: 1 / 60 });
  assert.equal(postfx.getSunFlareState().enabled, false);

  // Re-enabling flare or re-entering view never flashes stale rawVis=1 before the new query finishes
  occAvail = true;
  occResult = 1;
  settings.sunMode = 2;
  postfx.updateSunFlare({ dt: 0.2 });
  postfx.render();
  postfx.updateSunFlare({ dt: 0.2 });
  assert.equal(postfx.getSunFlareState().rawVis, 1);
  settings.sunMode = 0;
  postfx.updateSunFlare({ dt: 1 / 60 });
  assert.equal(postfx.getSunFlareState().rawVis, 0);
  settings.sunMode = 2;
  occAvail = false;
  postfx.updateSunFlare({ dt: 0.2 });
  assert.equal(postfx.getSunFlareState().rawVis, 0);
  assert.equal(postfx.getSunFlareState().vis, 0);

  // Context loss: after flush, gl.createQuery() returning null must not invoke beginQuery with null
  postfx.buildComposer();
  const prevBegins = beginCalls;
  occGl.createQuery = () => null;
  postfx.render();
  assert.equal(beginCalls, prevBegins);
});

test('createEnvironment sets up sky, PMREM IBL, lights, GGX ocean, and biome lerp', async () => {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 320);
  const renderer = makeMockRenderer();
  const textures = buildTextures();
  const pmremCallbacks = [];
  const {
    skyUniforms,
    skyMat,
    oceanUniforms,
    vistaRings,
    jungleWildlife,
    updateBiome,
    getActivePmremBiome,
    disposePmrem,
  } = createEnvironment(
    scene,
    renderer,
    textures,
    {
      ibl: 0.62,
    },
    null,
    { onPmremBake: (tex, biome) => pmremCallbacks.push({ tex, biome }) }
  );

  assert.ok(skyUniforms.uCloudTex.value instanceof THREE.DataTexture);
  assert.ok(skyUniforms.uHorizonTex.value instanceof THREE.DataTexture);
  assert.equal(skyUniforms.uSunDiscScale.value, 1.0);
  assert.equal(skyMat.glslVersion, THREE.GLSL3);
  assert.ok(skyMat.fragmentShader.includes('hgPhase'));
  assert.ok(skyMat.fragmentShader.includes('fwidth(alpha)'));
  const alphaFwIdx = skyMat.fragmentShader.indexOf('fwidth(alpha)');
  const sunBranchIdx = skyMat.fragmentShader.indexOf(`sunDot > ${SUN_OPTICS_SPEC.coronaMinDot.toFixed(2)}`);
  assert.ok(
    alphaFwIdx > 0 && sunBranchIdx > 0 && alphaFwIdx < sunBranchIdx,
    'fwidth(alpha) must execute in uniform control flow before sunDot corona branch (prevents 2x2-quad dotted arc UB)'
  );
  // Mathematical invariant: AA-expanded sun disc radius must stay strictly inside the corona branch boundary
  const branchEdgeAlpha = Math.sqrt(2 * (1 - SUN_OPTICS_SPEC.coronaMinDot));
  assert.ok(
    SUN_OPTICS_SPEC.radiusRad + SUN_OPTICS_SPEC.aaMax < branchEdgeAlpha * 0.5,
    'SUN_OPTICS_SPEC radius + aaMax must stay well below coronaMinDot angular edge'
  );
  assert.ok(skyMat.fragmentShader.includes('limbDark'));
  assert.ok(skyMat.fragmentShader.includes('uSunDiscScale'));
  assert.ok(skyMat.fragmentShader.includes('sunDisc'));
  assert.equal(vistaRings.length, 3);
  assert.equal(vistaRings[0].visible, true);
  assert.equal(vistaRings[1].visible, false);
  assert.equal(vistaRings[2].visible, false);
  assert.equal(scene.environmentIntensity, 0.62);
  assert.ok(scene.environment);

  const oceanMesh = scene.children.find(
    (c) => c.isMesh && c.material?.customProgramCacheKey?.() === 'ocean-ggx-v4-refl'
  );
  assert.ok(oceanMesh);

  const oceanShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <worldpos_vertex>',
    fragmentShader: '#include <common>\n#include <normal_fragment_maps>\n#include <dithering_fragment>',
  };
  oceanMesh.material.onBeforeCompile(oceanShader);
  assert.equal(oceanShader.uniforms.uBiomeMix, oceanUniforms.uBiomeMix);
  assertSameRef(oceanShader.uniforms.uWaveNorm, oceanUniforms.uWaveNorm);
  assert.ok(oceanShader.vertexShader.includes('vOceanWorldPos'));
  assert.ok(oceanShader.vertexShader.includes('vOceanReflClip'));
  assert.ok(oceanShader.fragmentShader.includes('getOceanWorldNormal'));
  assert.ok(oceanShader.fragmentShader.includes('evalWaterPlanarReflection'));
  assert.ok(oceanShader.fragmentShader.includes('ggx'));

  assert.equal(getActivePmremBiome(), 1);
  const envTexS1 = scene.environment;
  updateBiome(0.52, 0.0, 0);
  assert.equal(getActivePmremBiome(), 1, 'hysteresis must not flip below 0.55');
  updateBiome(1.0, 0.0, 0);
  assert.equal(getActivePmremBiome(), 2);
  assert.equal(pmremCallbacks.length, 1);
  assert.equal(pmremCallbacks[0].biome, 2);
  assertSameRef(pmremCallbacks[0].tex, scene.environment);
  assertNotSameRef(scene.environment, envTexS1, 'S2 biome switch must re-bake PMREM environment');
  assert.equal(skyUniforms.uSunDiscScale.value, 1.0, 'PMREM re-bake must restore uSunDiscScale');
  updateBiome(0.48, 0.0, 0);
  assert.equal(getActivePmremBiome(), 2, 'hysteresis must hold biome 2 down to 0.45');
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
  assert.ok(Math.abs(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.x - 0.28) < 1e-6);
  assert.equal(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.y, 14.0);
  assert.ok(Math.abs(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.z - 4.4) < 1e-6);
  assert.equal(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.w, 30.0);

  updateBiome(0.0, 1.0, 14.0);
  assert.equal(getActivePmremBiome(), 3);
  assert.ok(Math.abs(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.x - 0.56) < 1e-6);
  assert.equal(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.y, 14.0);

  syncRiverMistUniforms(1.0, 0);
  assert.ok(Math.abs(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.x - 0.56) < 1e-6);
  assert.equal(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.y, 0.0);
  syncRiverMistUniforms(0.0, 0);
  assert.equal(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.x, 0.0);
  disposePmrem();
  assert.equal(vistaRings[0].visible, false);
  assert.equal(vistaRings[1].visible, false);
  assert.equal(vistaRings[2].visible, true);
  assert.equal(vistaRings[2].material.transparent, false);

  updateBiome(0.0, 0.0, 0);
  await flushMicrotasks();
  updateBiome(0.0, 1.0, 14.0);
  jungleWildlife.dispose();
  assert.equal(skyUniforms.uBiomeMix.value, 0.0);
  assert.equal(oceanUniforms.uBiomeMix.value, 0.0);
  assert.equal(vistaRings[0].visible, false);
  assert.ok(scene.fog.color.r < 0.8);

  // Lazy biome feature helper: async load, backoff on error, retry cap, dispose-in-flight & MOBILE wildlife bypass
  let fakeNow = 1000;
  let loadAttempts = 0;
  const warns = [];
  const origWarnLazy = console.warn;
  console.warn = (...a) => warns.push(a);
  try {
    const failing = createLazyBiomeFeature(
      () => {
        loadAttempts++;
        return Promise.reject(new Error('net'));
      },
      { label: 'test-fail', now: () => fakeNow, maxRetries: 2 }
    );
    assert.equal(failing.update(true, 1), false);
    await flushMicrotasks();
    assert.equal(loadAttempts, 1);
    assert.equal(failing.update(true, 1), false); // blocked by 2s backoff
    assert.equal(loadAttempts, 1);
    fakeNow += 2000;
    assert.equal(failing.update(true, 1), false);
    await flushMicrotasks();
    assert.equal(loadAttempts, 2);
    fakeNow += 6000;
    assert.equal(failing.update(true, 1), false);
    await flushMicrotasks();
    assert.equal(loadAttempts, 3);
    fakeNow += 60000;
    assert.equal(failing.update(true, 1), false); // retry cap exceeded
    assert.equal(loadAttempts, 3);
    assert.equal(warns.length, 3);
  } finally {
    console.warn = origWarnLazy;
  }
  let loadedCount = 0;
  let hiddenCalls = 0;
  let disposedCalls = 0;
  const okFeature = createLazyBiomeFeature(
    () =>
      Promise.resolve({
        update: (v) => {
          if (v === 0) hiddenCalls++;
          return v > 0;
        },
        dispose: () => {
          disposedCalls++;
        },
      }),
    { onLoaded: () => loadedCount++, label: 'test-ok' }
  );
  assert.equal(okFeature.update(true, 1), false);
  await flushMicrotasks();
  assert.equal(loadedCount, 1);
  assert.equal(okFeature.update(true, 1), true);
  okFeature.hide();
  assert.equal(hiddenCalls, 1);
  okFeature.dispose();
  assert.equal(disposedCalls, 1);

  let inFlightDisposed = 0;
  let resolveInFlight;
  const abortFeature = createLazyBiomeFeature(() => new Promise((res) => (resolveInFlight = res)), {
    label: 'test-abort',
  });
  abortFeature.update(true, 1);
  await Promise.resolve();
  abortFeature.dispose();
  resolveInFlight({ update: () => true, dispose: () => inFlightDisposed++ });
  await flushMicrotasks();
  assert.equal(inFlightDisposed, 1);

  const mobEnv = createEnvironment(new THREE.Scene(), makeMockRenderer(), textures, {
    preset: 'MOBILE',
    ibl: 0.5,
  });
  assert.equal(mobEnv.jungleWildlife.update(1.0, 14.0, 1), false);
  mobEnv.parallaxCurtains.dispose();
  mobEnv.jungleWildlife.dispose();
  mobEnv.disposePmrem();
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

test('C5: applyTextureAnisotropy sets PC anisotropy=8, skips bakedAo & identical anisotropy, rt2 non-MSAA', () => {
  const textures = buildTextures();
  const taggedAo = new THREE.DataTexture(new Uint8Array(4), 2, 2, THREE.RedFormat);
  taggedAo.name = 'custom_atlas_no_suffix';
  taggedAo.userData = { bakedAo: true };
  taggedAo.anisotropy = 1;
  textures.customBakedAo = taggedAo;
  applyTextureAnisotropy(textures, 8);
  assert.equal(textures.arwingWhiteMap.anisotropy, 8);
  assert.equal(textures.armorMap.anisotropy, 8);
  assert.equal(taggedAo.anisotropy, 1, 'userData.bakedAo texture must be skipped');

  const verBefore = textures.arwingWhiteMap.version;
  applyTextureAnisotropy(textures, 8);
  assert.equal(textures.arwingWhiteMap.version, verBefore, 'identical anisotropy must not bump tex.version');

  const scene = new THREE.Scene();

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

test('Boot Perf v2: deferred Sector 3 textures, material rebinding, and deferred horizon strips hydrate cleanly', () => {
  const textures = buildTextures({ size: 64, deferSector3: true });
  assert.equal(textures._meta.s3Hydrated, false);
  assertSameRef(textures.foliageMap, undefined);
  applyTextureAnisotropy(textures, 4);

  const materials = createMaterialLibrary(textures);
  const s1 = hydrateDeferredTextureStep(textures);
  assert.deepEqual(s1, { hydrated: true, done: false });
  assert.ok(textures.foliageMap);
  assert.equal(textures.foliageMap.anisotropy, 4);
  const s2 = hydrateDeferredTextureStep(textures);
  assert.deepEqual(s2, { hydrated: true, done: false });
  const s3 = hydrateDeferredTextureStep(textures);
  assert.deepEqual(s3, { hydrated: true, done: true });
  assert.deepEqual(hydrateDeferredTextureStep(textures), { hydrated: false, done: true });
  assert.equal(hydrateDeferredTextures(textures), false);
  assert.equal(rebindSector3MaterialTextures(materials, textures), true);
  assertSameRef(materials.jungleCanopyDeepMat.map, textures.foliageMap);
  assertSameRef(materials.jungleCanopyDeepMat.userData.reliefHeightUniform.value, textures.foliageHeightMap);
  assertSameRef(materials.jungleTrunkMat.map, textures.barkMap);
  assertSameRef(materials.jungleTrunkMat.userData.reliefHeightUniform.value, textures.barkHeightMap);
  assertSameRef(materials.boaArmorMat.map, textures.boaScaleMap);
  assertSameRef(materials.boaArmorMat.userData.reliefHeightUniform.value, textures.boaScaleHeightMap);

  // Sync full hydration path
  const texturesSync = buildTextures({ size: 64, deferSector3: true });
  assert.equal(hydrateDeferredTextures(texturesSync), true);
  assert.equal(texturesSync._meta.s3Hydrated, true);
  assert.equal(hydrateDeferredTextures(texturesSync), false);

  // Deferred horizon strips 1 & 2
  const hTex = buildHorizonPanoramaTexture(64, 16, { deferBiomeStrips: true });
  assert.equal(hTex.userData.hydrateStrip(1), true);
  assert.equal(hTex.userData.hydrateStrip(1), false);
  assert.equal(hTex.userData.hydrateStrip(2), true);
  assert.equal(hTex.userData.hydrateStrips(), false);

  const scene = new THREE.Scene();
  const env = createEnvironment(scene, makeMockRenderer(), texturesSync, { ibl: 0.5, cloudMode: 2 }, null, {
    deferBiomeStrips: true,
  });
  assert.equal(env.hydrateHorizonStrips(1, 'tex'), true);
  assert.equal(env.hydrateHorizonStrips(1, 'ring'), true);
  assert.equal(env.hydrateHorizonStrips(2, 'tex'), true);
  assert.equal(env.hydrateHorizonStrips(2, 'ring'), true);
  assert.equal(env.hydrateHorizonStrips(), false);
  const envMobile = createEnvironment(
    scene,
    makeMockRenderer(),
    texturesSync,
    { preset: 'MOBILE', ibl: 0.5 },
    null,
    {
      deferBiomeStrips: true,
    }
  );
  assert.equal(envMobile.hydrateHorizonStrips(), true);
  assert.equal(envMobile.hydrateHorizonStrips(), false);
});

test('POM v2 SSOT: SHARED_RELIEF_UNIFORMS.uReliefSunDir matches SUN_DIR & hydratePhotogrammetryRockTextures handles success/failure', async () => {
  assert.ok(
    SHARED_RELIEF_UNIFORMS.uReliefSunDir.value.distanceTo(SUN_DIR) < 1e-6,
    'uReliefSunDir must match SUN_DIR SSOT'
  );
  const textures = buildTextures({ size: 32, rockSize: 64, deferSector3: true });
  const mats = createMaterialLibrary(textures, { value: 0.016 });

  // Headless Node (no Image, no loader): safe no-op
  assert.equal(await hydratePhotogrammetryRockTextures(textures, mats), false);

  // Success hydration with mock TextureLoader
  const loadedUrls = [];
  const okLoader = {
    load(url, onLoad) {
      loadedUrls.push(url);
      onLoad(new THREE.DataTexture(new Uint8Array([0, 0, 0, 42, 0, 0, 0, 99, 0, 0, 0, 17, 0, 0, 0, 210]), 2, 2));
    },
  };
  const ok = await hydratePhotogrammetryRockTextures(textures, mats, {
    useLite: false,
    anisotropy: 8,
    loader: okLoader,
  });
  assert.equal(ok, true);
  assert.deepEqual(loadedUrls, [
    'assets/textures/rock_s1_albedo.webp',
    'assets/textures/rock_s1_normal.webp',
    'assets/textures/rock_s1_ormh-lite.webp',
  ]);
  assertSameRef(mats.reliefRockMat.map, textures.rockS1AlbedoMap);
  assertSameRef(mats.reliefRockMat.normalMap, textures.rockS1NormalMap);
  assertSameRef(mats.reliefRockMat.aoMap, textures.rockS1OrmhMap);
  assert.equal(textures.rockS1HeightMap.format, THREE.RedFormat);
  assertNotSameRef(textures.rockS1HeightMap, textures.rockS1OrmhMap);
  assert.deepEqual(Array.from(textures.rockS1HeightMap.image.data), [42, 99, 17, 210]);
  assertSameRef(mats.reliefRockMat.userData.reliefHeightUniform.value, textures.rockS1HeightMap);

  // Failure path logs a warning and returns false without crashing
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...args) => warns.push(args);
  try {
    const failLoader = {
      load(_url, _onLoad, _onProg, onErr) {
        onErr(new Error('404'));
      },
    };
    const failed = await hydratePhotogrammetryRockTextures(textures, mats, { loader: failLoader });
    assert.equal(failed, false);
    assert.equal(warns.length, 1);
  } finally {
    console.warn = origWarn;
  }

  // Stale async hydration race guard disposes late-arriving textures instead of binding them
  let staleDisposed = 0;
  const staleLoader = {
    load(_url, onLoad) {
      const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
      const origDispose = tex.dispose.bind(tex);
      tex.dispose = () => {
        staleDisposed++;
        origDispose();
      };
      onLoad(tex);
    },
  };
  assert.equal(
    await hydratePhotogrammetryRockTextures(textures, mats, { loader: staleLoader, isStale: () => true }),
    false
  );
  assert.equal(staleDisposed, 3);

  // Direct double-hydration dispose-on-overwrite check
  let overwrittenDisposed = 0;
  for (const k of ['rockS1AlbedoMap', 'rockS1NormalMap', 'rockS1OrmhMap', 'rockS1HeightMap']) {
    const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
    const origDispose = tex.dispose.bind(tex);
    tex.dispose = () => {
      overwrittenDisposed++;
      origDispose();
    };
    textures[k] = tex;
  }
  const overwriteLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(new Uint8Array(16), 2, 2));
    },
  };
  assert.equal(await hydratePhotogrammetryRockTextures(textures, mats, { loader: overwriteLoader }), true);
  assert.equal(overwrittenDisposed, 4);
  assertSameRef(mats.reliefRockMat.map, textures.rockS1AlbedoMap);

  // Oil Rig PBR hydration (oilRigMat + canyonBridgeStoneMat): headless no-op, success, and failure paths
  assert.equal(await hydratePhotogrammetryOilRigTextures(textures, mats), false);
  const rigUrls = [];
  const rigLoader = {
    load(url, onLoad) {
      rigUrls.push(url);
      onLoad(new THREE.DataTexture(new Uint8Array([0, 0, 0, 15, 0, 0, 0, 85, 0, 0, 0, 155, 0, 0, 0, 235]), 2, 2));
    },
  };
  assert.equal(
    await hydratePhotogrammetryOilRigTextures(textures, mats, { useLite: true, loader: rigLoader }),
    true
  );
  assert.deepEqual(rigUrls, [
    'assets/textures/oilrig_s1_albedo-lite.webp',
    'assets/textures/oilrig_s1_normal-lite.webp',
    'assets/textures/oilrig_s1_ormh-lite.webp',
  ]);
  assertSameRef(mats.oilRigMat.map, textures.oilRigS1AlbedoMap);
  assertSameRef(mats.oilRigMat.normalMap, textures.oilRigS1NormalMap);
  assertSameRef(mats.oilRigMat.aoMap, textures.oilRigS1OrmhMap);
  assertSameRef(mats.oilRigMat.roughnessMap, textures.oilRigS1OrmhMap);
  assert.equal(textures.oilRigS1HeightMap.format, THREE.RedFormat);
  assert.deepEqual(Array.from(textures.oilRigS1HeightMap.image.data), [15, 85, 155, 235]);
  assertSameRef(mats.canyonBridgeStoneMat.userData.reliefHeightUniform.value, textures.oilRigS1HeightMap);
  assertNotSameRef(mats.canyonBridgeStoneMat.userData.reliefHeightUniform.value, textures.oilRigS1OrmhMap);

  // Canyon Rock PBR hydration (canyonRockMat)
  assert.equal(await hydratePhotogrammetryCanyonTextures(textures, mats, { loader: rigLoader }), true);
  assert.equal(textures.rockS2HeightMap.format, THREE.RedFormat);
  assert.deepEqual(Array.from(textures.rockS2HeightMap.image.data), [15, 85, 155, 235]);
  assertSameRef(mats.canyonRockMat.userData.reliefHeightUniform.value, textures.rockS2HeightMap);

  // G-Ring PBR hydration (gring_gold / gring_silver): headless no-op & success path
  const gringMats = { stdMat: new THREE.MeshStandardMaterial(), upgMat: new THREE.MeshStandardMaterial() };
  assert.equal(await hydrateGRingPbrTextures(textures, null), false);
  const grUrls = [];
  const grLoader = {
    load(url, onLoad) {
      grUrls.push(url);
      onLoad(new THREE.DataTexture(new Uint8Array(16), 2, 2));
    },
  };
  assert.equal(await hydrateGRingPbrTextures(textures, gringMats, { useLite: true, loader: grLoader }), true);
  assert.equal(grUrls.length, 6);
  assertSameRef(gringMats.stdMat.map, textures.gringGoldAlbedoMap);
  assertSameRef(gringMats.upgMat.map, textures.gringSilverAlbedoMap);
  assert.ok(gringMats.stdMat.metalness >= 0.95 && gringMats.upgMat.metalness >= 0.92);

  // S3 botanical foliage card atlas hydration: headless no-op, ClampToEdge success, stale disposal, failure fallback
  assert.equal(await hydratePhotogrammetryFoliageAtlas(textures, mats), false);
  const folUrls = [];
  const folLoader = {
    load(url, onLoad) {
      folUrls.push(url);
      onLoad(new THREE.DataTexture(new Uint8Array(16), 2, 2));
    },
  };
  assert.equal(
    await hydratePhotogrammetryFoliageAtlas(textures, mats, { useLite: true, loader: folLoader }),
    true
  );
  assert.deepEqual(folUrls, ['assets/textures/foliage_s3_atlas-lite.webp']);
  assertSameRef(mats.jungleFoliageCardMat.map, textures.foliageS3AtlasMap);
  assert.equal(textures.foliageS3AtlasMap.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(textures.foliageS3AtlasMap.wrapT, THREE.ClampToEdgeWrapping);
  let folStaleDisposed = 0;
  const folStaleLoader = {
    load(_url, onLoad) {
      const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
      const orig = tex.dispose.bind(tex);
      tex.dispose = () => {
        folStaleDisposed++;
        orig();
      };
      onLoad(tex);
    },
  };
  assert.equal(
    await hydratePhotogrammetryFoliageAtlas(textures, mats, { loader: folStaleLoader, isStale: () => true }),
    false
  );
  assert.equal(folStaleDisposed, 1);
  const folWarns = [];
  const origWarnFol = console.warn;
  console.warn = (...args) => folWarns.push(args);
  try {
    const folFailLoader = {
      load(_u, _ok, _p, onErr) {
        onErr(new Error('404'));
      },
    };
    assert.equal(await hydratePhotogrammetryFoliageAtlas(textures, mats, { loader: folFailLoader }), false);
    assert.equal(folWarns.length, 1);
  } finally {
    console.warn = origWarnFol;
  }

  // S3 2.5D photorealistic impostor atlas hydration & lifecycle (ClampToEdge, stale, failure)
  assert.equal(await hydratePhotogrammetryParallaxAtlas(textures, mats), false);
  const pxUrls = [];
  const pxLoader = {
    load(url, onLoad) {
      pxUrls.push(url);
      onLoad(new THREE.DataTexture(new Uint8Array(16), 2, 2));
    },
  };
  assert.equal(
    await hydratePhotogrammetryParallaxAtlas(textures, mats, { useLite: true, loader: pxLoader }),
    true
  );
  assert.deepEqual(pxUrls, ['assets/textures/parallax_s3_atlas-lite.webp']);
  assert.equal(textures.parallaxS3AtlasMap.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(textures.parallaxS3AtlasMap.wrapT, THREE.ClampToEdgeWrapping);
  assert.equal(SHARED_PARALLAX_UNIFORMS.uParallaxReady.value, 1);
  let pxStaleDisposed = 0;
  const pxStaleLoader = {
    load(_u, onLoad) {
      const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
      const orig = tex.dispose.bind(tex);
      tex.dispose = () => {
        pxStaleDisposed++;
        orig();
      };
      onLoad(tex);
    },
  };
  assert.equal(
    await hydratePhotogrammetryParallaxAtlas(textures, mats, { loader: pxStaleLoader, isStale: () => true }),
    false
  );
  assert.equal(pxStaleDisposed, 1);
  const pxWarns = [];
  const origWarnPx = console.warn;
  console.warn = (...args) => pxWarns.push(args);
  try {
    const pxFailLoader = {
      load(_u, _ok, _p, onErr) {
        onErr(new Error('404'));
      },
    };
    assert.equal(await hydratePhotogrammetryParallaxAtlas(textures, mats, { loader: pxFailLoader }), false);
    assert.equal(pxWarns.length, 1);
  } finally {
    console.warn = origWarnPx;
  }

  // S3 lazy waterfall VFX RGBA + 2.5D tepui gorge hydration, wrapping, stale guard, partial/full fallback & GPU mist update
  assert.ok(WATERFALL_ALPHA_FLOOR > 0.12 && WATERFALL_ALPHA_FLOOR < 0.16);
  assert.equal(await hydratePhotogrammetryWaterfallAssets(textures, mats), false);
  const wfUrls = [];
  const wfLoader = {
    load(url, onLoad) {
      wfUrls.push(url);
      onLoad(new THREE.DataTexture(new Uint8Array(16), 2, 2));
    },
  };
  assert.equal(
    await hydratePhotogrammetryWaterfallAssets(textures, mats, { useLite: true, loader: wfLoader }),
    true
  );
  assert.deepEqual(wfUrls, [
    'assets/textures/waterfall_s3_fx-lite.webp',
    'assets/textures/gorge_s3_backdrop-lite.webp',
  ]);
  assert.equal(textures.waterfallS3FxMap.wrapS, THREE.RepeatWrapping);
  assert.equal(textures.waterfallS3FxMap.colorSpace, THREE.NoColorSpace);
  assert.equal(textures.gorgeS3BackdropMap.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(textures.gorgeS3BackdropMap.colorSpace, THREE.SRGBColorSpace);
  assert.equal(SHARED_WATERFALL_UNIFORMS.uWaterfallFxReady.value, 1);
  assert.equal(SHARED_WATERFALL_UNIFORMS.uGorgeReady.value, 1);
  let wfStaleDisposed = 0;
  const wfStaleLoader = {
    load(_u, onLoad) {
      const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
      const orig = tex.dispose.bind(tex);
      tex.dispose = () => {
        wfStaleDisposed++;
        orig();
      };
      onLoad(tex);
    },
  };
  assert.equal(
    await hydratePhotogrammetryWaterfallAssets(textures, mats, { loader: wfStaleLoader, isStale: () => true }),
    false
  );
  assert.equal(wfStaleDisposed, 2);
  const wfWarns = [];
  const origWarnWf = console.warn;
  console.warn = (...args) => wfWarns.push(args);
  try {
    const wfFailLoader = {
      load(_u, _ok, _p, onErr) {
        onErr(new Error('404'));
      },
    };
    assert.equal(await hydratePhotogrammetryWaterfallAssets(textures, mats, { loader: wfFailLoader }), false);
    const wfPartialLoader = {
      load(url, onLoad, _p, onErr) {
        if (url.includes('gorge')) onErr(new Error('404'));
        else onLoad(new THREE.DataTexture(new Uint8Array(16), 2, 2));
      },
    };
    assert.equal(await hydratePhotogrammetryWaterfallAssets(textures, mats, { loader: wfPartialLoader }), true);
    assert.equal(SHARED_WATERFALL_UNIFORMS.uWaterfallFxReady.value, 1);
    assert.equal(SHARED_WATERFALL_UNIFORMS.uGorgeReady.value, 0);
    assert.equal(wfWarns.length, 2);
  } finally {
    console.warn = origWarnWf;
  }
  bindWaterfallAssets(null, null);
  clearWaterfallAssets();
  assertSameRef(SHARED_WATERFALL_UNIFORMS.uWaterfallFxMap.value, FALLBACK_WATERFALL_FX_TEX);
  assertSameRef(SHARED_WATERFALL_UNIFORMS.uGorgeMap.value, FALLBACK_GORGE_TEX);
  const gpuWfUd = {
    waterfallMat: { uniforms: { uTime: { value: 0 } } },
    mistMat: { uniforms: { uTime: { value: 0 } } },
  };
  updateWaterfallVisuals(gpuWfUd, 4.25);
  assert.equal(gpuWfUd.waterfallMat.uniforms.uTime.value, 4.25);
  assert.equal(gpuWfUd.mistMat.uniforms.uTime.value, 4.25);

  // Biome-generic 2.5D parallax impostors + zero-pinhole backwall + S3 GPU wildlife coverage
  const envScene = new THREE.Scene();
  const curtains = createBiomeParallaxCurtains(envScene);
  assert.ok(BIOME_PARALLAX_SPECS[3] && curtains.mesh.userData.instanceCount > 100);
  clearParallaxAtlas(2);
  assert.equal(SHARED_PARALLAX_UNIFORMS.uParallaxReady.value, 1);
  assert.equal(curtains.update(0, 0, 0, 1), false);
  assert.equal(curtains.update(1, 0, 0, 1), false);
  assert.equal(curtains.update(0, 1, 14, 1, new THREE.Fog(0x9ec8bc, 95, 315)), true);
  assert.equal(curtains.mesh.visible, true);
  assert.equal(curtains.backWallMesh.visible, true);
  assert.equal(curtains.update(0, 1, 0, 2, new THREE.Fog(0x9ec8bc, 95, 315)), true);
  assert.equal(curtains.uniforms.uParallaxMaxFarZ.value, BIOME_PARALLAX_SPECS[3].bossMaxFarZ);
  const impShader = {
    uniforms: {},
    vertexShader:
      '#include <common>\n#include <uv_vertex>\n#include <beginnormal_vertex>\n#include <begin_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <aomap_fragment>\n#include <opaque_fragment>\n#include <fog_fragment>',
  };
  curtains.material.onBeforeCompile(impShader);
  assert.ok(
    impShader.vertexShader.includes('aTreePos') &&
      impShader.vertexShader.includes('vLgWPos') &&
      impShader.fragmentShader.includes('uParallaxFarTint') &&
      impShader.fragmentShader.includes('_iEdgeMask') &&
      impShader.fragmentShader.includes('horizonIgn') &&
      impShader.fragmentShader.includes('evalGiDebugColor')
  );
  assert.ok(curtains.backWallMesh.material.fragmentShader.includes('uMaxFarZ+12.0'));
  assert.ok(curtains.backWallMesh.material.fragmentShader.includes('uOpacity'));
  assert.equal(curtains.material.userData.giManaged, true);
  assert.equal(curtains.material.userData.giPreferVertex, true);
  assert.equal(mats.jungleFoliageCardMat.userData.giManaged, true);
  assert.equal(mats.jungleFoliageCardMat.userData.giPreferVertex, true);
  assert.equal(BIOME_PARALLAX_SPECS[3].backWallHeight, 52.0);
  assert.equal(curtains.material.customProgramCacheKey(), 'biome-parallax-impostors-v5');
  assert.equal(curtains.backWallMesh.material.customProgramCacheKey(), 'biome-parallax-backwall-v2');
  bindParallaxAtlas(3, null);
  assert.equal(curtains.update(0, 1, 14, 1), false);
  clearParallaxAtlas();
  curtains.dispose();

  const wild = createJungleWildlife(envScene);
  assert.equal(wild.update(0, 0, 1), false);
  assert.equal(wild.mesh.visible, false);
  assert.equal(wild.update(1, 14, 1), true);
  assert.equal(wild.mesh.visible, true);
  assert.equal(wild.motes.visible, true);
  assert.equal(wild.update(1, 0, 2), true);
  const wShader = {
    uniforms: {},
    vertexShader:
      '#include <common>\n#include <beginnormal_vertex>\n#include <begin_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <color_fragment>\n#include <opaque_fragment>\n#include <fog_fragment>',
  };
  wild.material.onBeforeCompile(wShader);
  assert.ok(wShader.vertexShader.includes('aWingData') && wShader.fragmentShader.includes('vWildIridesce'));
  assert.equal(wild.material.customProgramCacheKey(), 's3-jungle-wildlife-v2');
  assert.equal(wild.motes.material.customProgramCacheKey(), 's3-jungle-motes-v2');
  wild.dispose();
});

test('TBDR_MOBILE syncAnisotropy switches PBR maps 1x <-> 4x dynamically without touching uBakedAoMap', () => {
  const prevWin = globalThis.window;
  globalThis.window = {
    location: { search: '?gpuProfile=tbdr' },
    matchMedia: () => ({ matches: true }),
    innerWidth: 904,
    innerHeight: 406,
    devicePixelRatio: 2.7,
  };
  try {
    const renderer = {
      capabilities: { isWebGL2: true, maxTextureSize: 4096, getMaxAnisotropy: () => 16 },
      getContext: () => ({ getExtension: () => null, getParameter: () => 'Mali-G610 MC4' }),
    };
    const assets = initGraphicsAssets(renderer, { preset: 'MOBILE', pomMode: 1 }, {}, true);
    assert.equal(assets.gpuProfile.id, 'TBDR_MOBILE');
    assert.equal(assets.textures.rockMap.anisotropy, 1);
    assert.equal(assets.materials.canyonRockMat.map.anisotropy, 1);

    const bakedAoTex = new THREE.DataTexture(new Uint8Array(4), 2, 2, THREE.RedFormat);
    bakedAoTex.name = 's2_world_ao';
    bakedAoTex.anisotropy = 1;
    assets.textures.s2WorldAoMap = bakedAoTex;
    const taggedBakedAo = new THREE.DataTexture(new Uint8Array(4), 2, 2, THREE.RedFormat);
    taggedBakedAo.name = 'custom_atlas_no_suffix';
    taggedBakedAo.userData = { bakedAo: true };
    taggedBakedAo.anisotropy = 1;
    assets.textures.taggedBakedAo = taggedBakedAo;
    assets.materials._testBakedAoMat = { aoMap: taggedBakedAo };
    assets.materials.canyonRockMat.userData.bakedAoUniforms = {
      uBakedAoMap: { value: bakedAoTex },
      uBakedAoWeight: { value: 1.0 },
    };

    const opts = { settings: { preset: 'HIGH', pomMode: 1 }, syncAnisotropy: assets.syncAnisotropy };
    applyGraphicSettings(opts);
    assert.equal(assets.textures.rockMap.anisotropy, 4);
    assert.equal(assets.materials.canyonRockMat.map.anisotropy, 4);
    assert.equal(assets.materials.canyonRockMat.normalMap.anisotropy, 4);
    assert.equal(assets.materials.canyonRockMat.aoMap.anisotropy, 4);
    assert.equal(assets.materials.canyonRockMat.roughnessMap.anisotropy, 4);
    assert.equal(bakedAoTex.anisotropy, 1, 'uBakedAoMap anisotropy must remain untouched');
    assert.equal(taggedBakedAo.anisotropy, 1, 'userData.bakedAo texture must be excluded from both aniso passes');

    opts.settings = { preset: 'ULTRA', pomMode: 1 };
    assert.equal(assets.syncAnisotropy(opts.settings), false, 'HIGH -> ULTRA keeps 4x');

    opts.settings = { preset: 'MOBILE', pomMode: 1 };
    applyGraphicSettings(opts);
    assert.equal(assets.textures.rockMap.anisotropy, 1);
    assert.equal(assets.materials.canyonRockMat.map.anisotropy, 1);
    assert.equal(bakedAoTex.anisotropy, 1);

    // S1 -> S2 -> S3 -> S1 photogrammetry lifecycle disposes inactive sector packs and restores procedural fallbacks
    let rockDisposed = 0;
    for (const k of [
      'rockS1AlbedoMap',
      'rockS1NormalMap',
      'rockS1OrmhMap',
      'rockS1DarkAlbedoMap',
      'oilRigS1AlbedoMap',
    ]) {
      assets.textures[k] = { dispose: () => rockDisposed++ };
    }
    assert.equal(assets.syncSectorPhotogrammetry(2), true);
    assert.equal(rockDisposed, 5);
    assert.equal(assets.textures.rockS1AlbedoMap, null);
    assert.equal(assets.textures.rockS1DarkAlbedoMap, null);
    assert.equal(assets.textures.oilRigS1AlbedoMap, null);
    assertSameRef(assets.materials.reliefRockMat.map, assets.textures.rockMap);
    assertSameRef(assets.materials.reliefRockDarkMat.map, assets.textures.rockMap);
    assertSameRef(assets.materials.oilRigMat.map, assets.textures.armorMap);
    assertSameRef(assets.materials.radarBastionMat.map, assets.textures.armorMap);
    assertSameRef(assets.materials.radarBastionMat.normalMap, assets.textures.armorNormalMap);
    assertSameRef(assets.materials.radarBastionMat.aoMap, assets.textures.armorRoughMap);
    assertSameRef(assets.materials.radarBastionMat.roughnessMap, assets.textures.armorRoughMap);
    assertSameRef(assets.materials.oilRigMat.normalMap, assets.textures.armorNormalMap);
    assertSameRef(assets.materials.oilRigMat.aoMap, assets.textures.armorRoughMap);
    assertSameRef(assets.materials.oilRigMat.roughnessMap, assets.textures.armorRoughMap);
    assertSameRef(assets.materials.canyonBridgeStoneMat.normalMap, assets.textures.armorNormalMap);
    assertSameRef(assets.materials.canyonBridgeStoneMat.aoMap, assets.textures.armorRoughMap);
    assertSameRef(assets.materials.canyonBridgeStoneMat.roughnessMap, assets.textures.armorRoughMap);
    let s2Disposed = 0;
    for (const k of ['rockS2AlbedoMap', 'bridgeS2AlbedoMap']) {
      assets.textures[k] = { dispose: () => s2Disposed++ };
    }
    assert.equal(assets.syncSectorPhotogrammetry(3), true, 'S2 -> S3 disposes S2 packs and activates S3');
    assert.equal(s2Disposed, 2);
    assertSameRef(assets.materials.canyonRockMat.map, assets.textures.rockMap);
    assertSameRef(assets.materials.canyonBridgeStoneMat.map, assets.textures.armorMap);
    assert.equal(assets.syncSectorPhotogrammetry(3), false, 'repeat S3 transition is a no-op');
    assets.hydrateDeferredTextures();
    let s3Disposed = 0;
    for (const k of [
      'barkS3AlbedoMap',
      'mossRockS3AlbedoMap',
      'tinRoofS3AlbedoMap',
      'woodS3AlbedoMap',
      'foliageS3AtlasMap',
      'parallaxS3AtlasMap',
    ]) {
      assets.textures[k] = { dispose: () => s3Disposed++ };
    }
    assert.equal(assets.syncSectorPhotogrammetry(1), true, 'returning to S1 disposes S3 and re-hydrates S1');
    assert.equal(s3Disposed, 6);
    assertSameRef(assets.materials.jungleTrunkMat.map, assets.textures.barkMap);
    assertSameRef(assets.materials.jungleMossRockMat.map, assets.textures.rockMap);
    assertSameRef(assets.materials.thatchRoofMat.map, assets.textures.barkMap);
    assertSameRef(assets.materials.woodPlankMat.map, assets.textures.barkMap);
    assertSameRef(assets.materials.raftPlankMat.map, assets.textures.barkMap);
    assertSameRef(
      assets.materials.jungleFoliageCardMat.map,
      assets.materials.jungleFoliageCardMat.userData.fallbackMap
    );
    assert.equal(assets.syncSectorPhotogrammetry(1), false, 'repeat S1 call is a no-op');
    assert.equal(assets.syncSectorPhotogrammetry(99), false, 'unknown sector falls back to S1');
    assert.equal(assets.hydrateCanyonPhotogrammetry(), false, 'S2 hydrate gated off while in S1');
    assert.equal(assets.hydrateJunglePhotogrammetry(), false, 'S3 hydrate gated off while in S1');
  } finally {
    globalThis.window = prevWin;
  }
});

test('syncSectorPhotogrammetry rapid S1 -> S2 -> S1 invalidates in-flight S1 gen', async () => {
  const prevWin = globalThis.window;
  const prevImage = globalThis.Image;
  const prevLoad = THREE.TextureLoader.prototype.load;
  try {
    globalThis.window = { innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1 };
    globalThis.Image = function () {};
    const pending = [];
    THREE.TextureLoader.prototype.load = function (url, onLoad) {
      pending.push({ url, onLoad });
    };

    const renderer = { getContext: () => ({ getParameter: () => 0, getExtension: () => null }) };
    const assets = initGraphicsAssets(renderer, { preset: 'HIGH', pomMode: 1 }, {}, true);
    const gen0 = pending.splice(0);
    const gen0Rocks = gen0.filter((e) => e.url.includes('rock_s1'));
    assert.equal(gen0Rocks.length, 6);

    assets.syncSectorPhotogrammetry(2);
    const gen1 = pending.splice(0);
    assert.equal(gen1.length, 6);

    assets.syncSectorPhotogrammetry(1);
    const gen2 = pending.splice(0);
    assert.equal(gen2.length, 9);

    async function resolveBatch(entries) {
      let disposedCount = 0;
      for (const entry of entries) {
        const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
        const orig = tex.dispose.bind(tex);
        tex.dispose = () => {
          disposedCount++;
          orig();
        };
        entry.onLoad(tex);
      }
      await new Promise((r) => setImmediate(r));
      return disposedCount;
    }

    const d0 = await resolveBatch(gen0Rocks);
    assert.equal(d0, 6);
    assert.equal(assets.textures.rockS1AlbedoMap, null);
    assert.equal(assets.textures.rockS1DarkAlbedoMap, null);

    const d1 = await resolveBatch(gen1);
    assert.equal(d1, 6);
    assert.equal(assets.textures.rockS2AlbedoMap, null);

    const d2 = await resolveBatch(gen2);
    assert.equal(d2, 0);
    assets.stepPhotoUploads(Infinity);
    assertSameRef(assets.textures.rockS1AlbedoMap, assets.materials.reliefRockMat.map);
    assertSameRef(assets.textures.rockS1DarkAlbedoMap, assets.materials.reliefRockDarkMat.map);

    // Desktop preset switch HIGH -> MOBILE -> HIGH dynamically swaps full <-> -lite photogrammetry tier
    assert.equal(assets.syncAnisotropy({ preset: 'MOBILE' }), true);
    const liteBatch = pending.splice(0);
    assert.ok(liteBatch.length > 0 && liteBatch.every((e) => e.url.includes('-lite.webp')));
    assert.equal(assets.syncAnisotropy({ preset: 'BALANCED' }), false);
    assert.equal(assets.syncAnisotropy({ preset: 'HIGH' }), true);
    const fullBatch = pending.splice(0);
    assert.ok(fullBatch.some((e) => e.url.endsWith('rock_s1_albedo.webp')));
  } finally {
    globalThis.window = prevWin;
    globalThis.Image = prevImage;
    THREE.TextureLoader.prototype.load = prevLoad;
  }
});

test('foliageNormalMap repeat=2 parity, wave 2 ibtx loading, and KawaseBloomPass threshold validation & postfx sync', async () => {
  const foliageSpec = PROC_TEX_SPECS.find((s) => s.key === 'foliageNormalMap');
  assert.ok(foliageSpec);
  assert.equal(foliageSpec.repeat, 2);

  const textures = buildTextures({ deferSector3: false });
  assert.ok(textures.foliageNormalMap);
  assert.equal(textures.foliageNormalMap.repeat.x, 2);
  assert.equal(textures.foliageNormalMap.repeat.y, 2);
  assert.ok(textures.foliageHeightMap);
  assert.equal(textures.foliageHeightMap.repeat.x, 2);
  assert.equal(textures.foliageHeightMap.repeat.y, 2);

  // Wave 2 prebaked procedural textures loading via loadPrebakedProceduralTextures
  const w2Path = path.resolve('assets/textures/proc/w2-256.ibtx');
  if (fs.existsSync(w2Path)) {
    const w2Buf = fs.readFileSync(w2Path);
    const w2Res = await loadPrebakedProceduralTextures({
      size: 256,
      wave: 2,
      fetchImpl: async () => ({
        ok: true,
        arrayBuffer: async () => w2Buf.buffer.slice(w2Buf.byteOffset, w2Buf.byteOffset + w2Buf.byteLength),
      }),
      decodeBitmap: async () => ({ width: 256, height: 256 }),
    });
    assert.ok(w2Res);
    if (w2Res.foliageNormalMap) {
      assert.equal(w2Res.foliageNormalMap.repeat.x, 2);
      assert.equal(w2Res.foliageNormalMap.repeat.y, 2);
    }
    if (w2Res.foliageHeightMap) {
      assert.equal(w2Res.foliageHeightMap.repeat.x, 2);
      assert.equal(w2Res.foliageHeightMap.repeat.y, 2);
    } else if (w2Res.foliageOrmhMap) {
      assert.equal(w2Res.foliageOrmhMap.repeat.x, 2);
      assert.equal(w2Res.foliageOrmhMap.repeat.y, 2);
    }
  }

  const bloomPass = new KawaseBloomPass(800, 600, 0.64, 1.05);
  assert.equal(bloomPass.threshold, 1.05);
  assert.equal(bloomPass.down1Mat.uniforms.uThreshold.value, 1.05);

  bloomPass.threshold = 0;
  assert.equal(bloomPass.threshold, 0);

  for (const badVal of [NaN, Infinity, -0.1]) {
    assert.throws(() => new KawaseBloomPass(800, 600, 0.64, badVal), RangeError);
    assert.throws(() => {
      bloomPass.threshold = badVal;
    }, RangeError);
  }

  bloomPass.threshold = 0.75;
  assert.equal(bloomPass.threshold, 0.75);
  assert.equal(bloomPass.down1Mat.uniforms.uThreshold.value, 0.75);

  // Test createPostFX integration with kawase mode
  const renderer = makeMockRenderer();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500);
  const postFx = createPostFX({
    renderer,
    scene,
    camera,
    settings: {
      bloomMode: 'kawase',
      bloomStr: 0.64,
      exposure: 1.0,
      grain: 0,
      ca: 0,
      fxaa: 0,
    },
  });
  const kawasePass = postFx.getBloomPass();
  assert.ok(kawasePass);
  kawasePass.threshold = 1.25;
  assert.equal(kawasePass.threshold, 1.25);
  assert.equal(kawasePass.down1Mat.uniforms.uThreshold.value, 1.25);

  bloomPass.dispose();
  postFx.disposeComposerPasses?.();
});

test('freezeStaticSubtree and markStaticSubtreeDirty freeze and selectively recompute static world matrices', () => {
  // Null safety
  assert.doesNotThrow(() => freezeStaticSubtree(null));
  assert.doesNotThrow(() => markStaticSubtreeDirty(undefined));

  const parent = new THREE.Group();
  const child = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  parent.add(child);
  parent.position.set(3, 4, 5);
  child.position.set(1, 0, 0);

  freezeStaticSubtree(parent);
  assert.equal(parent.matrixWorldAutoUpdate, false);
  assert.equal(child.matrixWorld.elements[12], 4);

  parent.position.set(10, 4, 5);
  markStaticSubtreeDirty(parent);
  assert.equal(child.matrixWorld.elements[12], 11);

  child.geometry.dispose();
  child.material.dispose();
});
