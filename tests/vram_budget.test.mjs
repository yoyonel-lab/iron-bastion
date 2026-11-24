import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { PRESETS } from '../src/core/settings.js';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { createPostFX } from '../src/graphics/postfx.js';
import { createStaticShadowSystem } from '../src/graphics/staticShadows.js';
import { createShadowDebugger } from '../src/graphics/shadowDebugger.js';
import {
  estimateTextureBytes,
  estimateRenderTargetBytes,
  estimateGeometryBytes,
  auditGpuResources,
} from '../src/graphics/vramAudit.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';

createDomMock();

function makeMockRenderer() {
  let rt = null;
  let scissor = false;
  return {
    autoClear: true,
    capabilities: { isWebGL2: true, maxSamples: 4 },
    info: { memory: { geometries: 80, textures: 20 }, render: { calls: 0, triangles: 0 } },
    getContext: () => ({ getExtension: () => null }),
    getPixelRatio: () => 1,
    setPixelRatio() {},
    setSize() {},
    getSize: (out) => out.set(1280, 720),
    getDrawingBufferSize: (out) => out.set(1280, 720),
    getRenderTarget: () => rt,
    setRenderTarget(next) {
      rt = next;
    },
    getScissorTest: () => scissor,
    setScissorTest(v) {
      scissor = Boolean(v);
    },
    setViewport() {},
    setScissor() {},
    clear() {},
    render() {},
  };
}

test('vramAudit accurately estimates Texture, RenderTarget, Geometry bytes and catches every waste anti-pattern', () => {
  const dataTex = new THREE.DataTexture(new Uint8Array(64 * 64 * 4), 64, 64, THREE.RGBAFormat);
  dataTex.generateMipmaps = false;
  assert.equal(estimateTextureBytes(dataTex), 64 * 64 * 4);
  dataTex.generateMipmaps = true;
  assert.equal(estimateTextureBytes(dataTex), Math.round(64 * 64 * 4 * (4 / 3)));

  const depthTex = new THREE.DepthTexture(256, 256);
  depthTex.type = THREE.UnsignedShortType;
  assert.equal(estimateTextureBytes(depthTex), 256 * 256 * 2);

  const cubeTex = new THREE.CubeTexture([
    { width: 32, height: 32 },
    { width: 32, height: 32 },
    { width: 32, height: 32 },
    { width: 32, height: 32 },
    { width: 32, height: 32 },
    { width: 32, height: 32 },
  ]);
  cubeTex.generateMipmaps = false;
  assert.equal(estimateTextureBytes(cubeTex), 32 * 32 * 4 * 6);
  assert.equal(estimateTextureBytes(null), 0);

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  assert.ok(estimateGeometryBytes(boxGeo) > 0);
  assert.equal(estimateGeometryBytes(null), 0);

  // Inject deliberate anti-patterns and assert HARD detection for each rule
  const badDepthRt = new THREE.WebGLRenderTarget(128, 128, {
    format: THREE.RGBAFormat,
    depthBuffer: true,
    stencilBuffer: true,
    depthTexture: new THREE.DepthTexture(128, 128),
  });
  const badPost2d = new THREE.WebGLRenderTarget(128, 128, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    depthBuffer: true,
  });
  const badMinMax = new THREE.WebGLRenderTarget(64, 64, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    depthBuffer: false,
  });
  const badZero = new THREE.WebGLRenderTarget(0, 0);
  const badShadowScene = new THREE.Scene();
  badShadowScene.add(new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial())); // has normal + uv!
  const testScene = new THREE.Scene();
  testScene.environment = cubeTex;
  const shaderMat = new THREE.ShaderMaterial({ uniforms: { uTex: { value: dataTex } } });
  const multiMatMesh = new THREE.Mesh(boxGeo, [new THREE.MeshStandardMaterial({ map: dataTex }), shaderMat]);
  testScene.add(multiMatMesh);

  const res = auditGpuResources({
    scene: testScene,
    renderer: makeMockRenderer(),
    postfx: {
      getRenderTargets: () => [
        { name: 'bad_depth', rt: badDepthRt, role: 'depth_only' },
        { name: 'bad_post2d', rt: badPost2d, role: 'postfx_2d' },
        { name: 'bad_minmax', rt: badMinMax, role: 'minmax_2d' },
        { name: 'bad_zero', rt: badZero, role: 'postfx_2d' },
      ],
    },
    staticShadows: {
      getDebugState: () => ({ shadowScene: badShadowScene, boss: { bossScene: new THREE.Scene() } }),
    },
    shadowDebugger: { isEnabled: () => false, isAllocated: () => true, getRenderTargets: () => [] },
  });

  const codes = new Set(res.warnings.map((w) => w.code));
  assert.equal(res.ok, false);
  assert.ok(codes.has('DEPTH_ONLY_RT_RGBA'));
  assert.ok(codes.has('UNUSED_RT_STENCIL_BUFFER'));
  assert.ok(codes.has('UNUSED_RT_DEPTH_BUFFER'));
  assert.ok(codes.has('OVERPROVISIONED_RT_CHANNELS'));
  assert.ok(codes.has('SHADOW_GEO_EXTRA_ATTRS'));
  assert.ok(codes.has('EAGER_DEBUG_ALLOC'));
  assert.ok(codes.has('ZERO_SIZE_RT'));
  assert.ok(res.wastedKB > 0);
  assert.equal(estimateRenderTargetBytes(null).total, 0);

  badDepthRt.depthTexture.dispose();
  badDepthRt.dispose();
  badPost2d.dispose();
  badMinMax.dispose();
  badZero.dispose();
  boxGeo.dispose();
});

test('VRAM Governance Lock: real engine passes 0 waste warnings and stays strictly within per-preset VRAM budgets', () => {
  const renderer = makeMockRenderer();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 800);
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0 });
  const s1 = spawnCorridorScenery(scene, mats);
  const s2 = spawnCanyonScenery(scene, mats);
  const s3 = spawnJungleScenery(scene, mats);
  const boss = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const boaBoss = createAmazonBoaBoss(mats);
  scene.add(boss.root, canyonBoss.root, boaBoss.root);

  const presetBudgetsMB = {
    MOBILE: 42,
    BALANCED: 55,
    HIGH: 72,
    ULTRA: 130,
  };

  for (const [presetName, maxMB] of Object.entries(presetBudgetsMB)) {
    const settings = { preset: presetName, ...PRESETS[presetName] };
    const postfx = createPostFX({ renderer, scene, camera, settings });
    const staticShadows = createStaticShadowSystem(renderer, settings);
    staticShadows.registerSectorCasters({ level: 1, sceneryList: s1 });
    staticShadows.registerSectorCasters({ level: 2, sceneryList: s2 });
    staticShadows.registerSectorCasters({ level: 3, sceneryList: s3 });

    const state = { level: 2, plateauY: 0, fsm: { activePhase: 2, current: 'BOSS_COMBAT' } };
    canyonBoss.root.visible = true;
    staticShadows.update({ state, boss, canyonBoss, boaBoss });

    const shadowDebugger = createShadowDebugger({
      scene,
      renderer,
      playerCamera: camera,
      postfx,
      staticShadows,
      boss,
      canyonBoss,
      boaBoss,
      sceneryList: s1,
      canyonSceneryList: s2,
      jungleSceneryList: s3,
      state,
    });

    // F6 closed: zero eager debug allocation, zero waste warnings, strictly under preset ceiling
    const closedAudit = auditGpuResources({ scene, renderer, postfx, staticShadows, shadowDebugger });
    assert.deepEqual(
      closedAudit.warnings,
      [],
      `[${presetName} F6 closed] unexpected VRAM waste: ${JSON.stringify(closedAudit.warnings)}`
    );
    assert.equal(closedAudit.ok, true);
    assert.equal(closedAudit.wastedKB, 0);
    assert.ok(
      closedAudit.totalMB <= maxMB,
      `[${presetName}] VRAM ${closedAudit.totalMB} MB exceeded ceiling ${maxMB} MB`
    );

    // F6 open with Micro-Patchs (mode=2): RedFormat depth + RG16F Min/Max -> STILL zero waste warnings!
    if (presetName === 'HIGH') {
      shadowDebugger.setEnabled(true);
      shadowDebugger.setOption('microPatchMode', 2);
      shadowDebugger.update();
      shadowDebugger.renderOverlay(renderer);
      const openAudit = auditGpuResources({ scene, renderer, postfx, staticShadows, shadowDebugger });
      assert.deepEqual(
        openAudit.warnings,
        [],
        `[HIGH F6 open] unexpected VRAM waste: ${JSON.stringify(openAudit.warnings)}`
      );
      assert.equal(openAudit.wastedKB, 0);
      assert.ok(openAudit.renderTargets.some((r) => r.name === 'debug_scene_depth'));
      assert.ok(openAudit.renderTargets.some((r) => r.name === 'debug_minmax_coarse'));
    }

    shadowDebugger.dispose();
    staticShadows.dispose();
  }
});
