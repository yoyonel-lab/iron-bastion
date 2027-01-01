import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { PRESETS } from '../src/core/settings.js';
import {
  GPU_VRAM_BUDGET_MB,
  GPU_SHADER_BUDGET,
  GPU_PASS_CONTRACTS,
  resolveVramBudgetMB,
} from '../src/core/gpuBudgets.js';
import {
  createGpuResourceManager,
  stripUnusedBasicAttributes,
  tagGpuResource,
} from '../src/graphics/gpuResourceManager.js';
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

test('regression: vramEstimate SSOT parity and gpuResourceManager disposeScope scope unions', async () => {
  const { createWaterReflectionSystem } = await import('../src/graphics/waterReflections.js');
  const { createWaterSoftShadowManager } = await import('../src/graphics/waterSoftShadows.js');
  const tex = new THREE.DataTexture(new Uint8Array(16 * 16 * 4), 16, 16, THREE.RGBAFormat);
  assert.equal(estimateTextureBytes(tex), 1024);
  const naturalImgTex = new THREE.Texture({ naturalWidth: 64, naturalHeight: 32 });
  naturalImgTex.format = THREE.RedFormat;
  naturalImgTex.generateMipmaps = false;
  assert.equal(estimateTextureBytes(naturalImgTex), 64 * 32);

  // Parity: waterReflections stats.vramKB matches estimateRenderTargetBytes sum across its 4 planar RTs
  const refl = createWaterReflectionSystem({
    renderer: makeMockRenderer(),
    settings: { ...PRESETS.high },
    gpuProfile: { tier: 'desktop_high', maxPixelRatio: 2 },
  });
  const reflEntries = refl.getRenderTargets();
  const expectedReflKB = Math.round(
    reflEntries.reduce((sum, e) => sum + estimateRenderTargetBytes(e.rt).total, 0) / 1024
  );
  assert.equal(refl.getStats().vramKB, expectedReflKB);
  assert.ok(expectedReflKB > 0);
  refl.dispose();

  // Parity: waterSoftShadows stats.vramKB matches estimateTextureBytes
  const wsTex = new THREE.DataTexture(new Uint8Array(64 * 128), 64, 128, THREE.RedFormat, THREE.UnsignedByteType);
  wsTex.generateMipmaps = false;
  const wsMgr = createWaterSoftShadowManager({ loader: { load: (_u, onOk) => onOk(wsTex) } });
  wsMgr.setTarget(1, 1, { instant: true });
  await wsMgr.whenReady();
  assert.equal(wsMgr.getStats().vramKB, Math.round(estimateTextureBytes(wsTex) / 1024));
  wsMgr.dispose();

  const rt = new THREE.WebGLRenderTarget(32, 32);
  const mgr = createGpuResourceManager();
  mgr.registerRenderTargetProvider('prov1', () => [{ rt, scope: 'sector1' }], { scope: 'sector1' });
  mgr.registerPassScene('pass1', new THREE.Scene(), { scope: 'sector1' });
  assert.deepEqual(mgr.getSnapshot().rtProviders, ['prov1']);
  assert.deepEqual(mgr.getSnapshot().passScenes, ['pass1']);

  // disposeScope('sector1') purges rtProviders and passScenes even with zero scopedDisposables entries
  assert.equal(mgr.disposeScope('sector1'), 0);
  assert.deepEqual(mgr.getSnapshot().rtProviders, []);
  assert.deepEqual(mgr.getSnapshot().passScenes, []);
  assert.deepEqual(mgr.collectRenderTargets(), []);
  assert.deepEqual(mgr.collectPassScenes(), []);

  // disposeScope('all') purges provider-only and passScene-only scopes as well as tracked disposables
  mgr.registerRenderTargetProvider('prov2', () => [{ rt, scope: 'only-prov' }], { scope: 'only-prov' });
  mgr.registerPassScene('pass2', new THREE.Scene(), { scope: 'only-pass' });
  mgr.registerRenderTarget('rt1', new THREE.WebGLRenderTarget(16, 16), { scope: 'sector2' });
  mgr.getOrCreateMaterial('mat1', () => new THREE.MeshBasicMaterial(), { scope: 'sector2' });
  assert.equal(mgr.disposeScope('all'), 2);
  assert.deepEqual(mgr.getSnapshot().rtProviders, []);
  assert.deepEqual(mgr.getSnapshot().passScenes, []);
  assert.deepEqual(mgr.getSnapshot().staticRenderTargets, []);
  rt.dispose();
  tex.dispose();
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
  const stripRes = stripUnusedBasicAttributes(scene);
  assert.ok(stripRes.freedBytes > 0, 'stripUnusedBasicAttributes should reclaim dead MeshBasicMaterial VBOs');

  const presetBudgetsMB = {
    MOBILE: 42,
    BALANCED: 60,
    HIGH: 96,
    ULTRA: 160,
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

test('gpuResourceManager centralizes RTs, pass scenes, shared materials, owner tags, scoped disposal, and shader audits', () => {
  assert.equal(resolveVramBudgetMB('MOBILE'), GPU_VRAM_BUDGET_MB.MOBILE);
  assert.equal(resolveVramBudgetMB('UNKNOWN_PRESET'), GPU_VRAM_BUDGET_MB.HIGH);
  assert.ok(GPU_PASS_CONTRACTS.waterRefl.maxTris > 0);

  const mgr = createGpuResourceManager();
  assert.equal(tagGpuResource(null), null);

  const rt = new THREE.WebGLRenderTarget(64, 64, { format: THREE.RGBAFormat, depthBuffer: true });
  rt.depthTexture = new THREE.DepthTexture(64, 64);
  mgr.registerRenderTarget('custom_rt', rt, { owner: 'customPass', role: 'scene_3d', scope: 'temp-scope' });
  mgr.registerRenderTarget('', null); // no-op guard
  mgr.registerRenderTargetProvider('dyn_prov', () => [{ name: 'dyn_rt', rt, role: 'scene_3d' }], {
    owner: 'dynOwner',
    scope: 'dyn-scope',
  });
  mgr.registerRenderTargetProvider('', null); // no-op guard

  // Shared material cache returns identical instance on repeated key
  let builds = 0;
  const factory = () => {
    builds++;
    return new THREE.ShaderMaterial({ vertexShader: 'void main(){}', fragmentShader: 'void main(){}' });
  };
  const m1 = mgr.getOrCreateMaterial('shared_fx', factory, { owner: 'vfx', scope: 'temp-scope' });
  const m2 = mgr.getOrCreateMaterial('shared_fx', factory, { owner: 'vfx', scope: 'temp-scope' });
  assert.equal(m1, m2);
  assert.equal(builds, 1);
  assert.equal(
    mgr.getOrCreateMaterial('null_fx', () => null),
    null
  );

  // Pass scene with disallowed attribute & over-budget triangles
  const passScene = new THREE.Scene();
  const heavyGeo = new THREE.BoxGeometry(1, 1, 1); // 12 tris, carries normal + uv
  const mainGeo = new THREE.BoxGeometry(1, 1, 1);
  const heavyMesh = new THREE.Mesh(heavyGeo, new THREE.MeshBasicMaterial());
  tagGpuResource(heavyMesh, { owner: 'waterReflections', scope: 'temp-scope', label: 'badReflMesh' });
  passScene.add(heavyMesh);
  mgr.registerPassScene('waterRefl', () => passScene, {
    owner: 'waterReflections',
    scope: 'temp-scope',
    allowedAttrs: ['position'],
    maxTris: 4,
  });
  mgr.registerPassScene('', null); // no-op guard

  // Scene containing an unkeyed ShaderMaterial + renderer with duplicate GLSL programs
  const mainScene = new THREE.Scene();
  const unkeyedMesh = new THREE.Mesh(mainGeo, m1);
  tagGpuResource(unkeyedMesh, { owner: 'vfx', scope: 'temp-scope' });
  mainScene.add(unkeyedMesh);

  const dupPrograms = [
    {
      id: 1,
      vertexShader: 'void main(){gl_Position=vec4(0.);}',
      fragmentShader: 'void main(){gl_FragColor=vec4(1.);}',
      cacheKey: 'enemy-a',
    },
    {
      id: 2,
      vertexShader: 'void main(){gl_Position=vec4(0.);}',
      fragmentShader: 'void main(){gl_FragColor=vec4(1.);}',
      cacheKey: 'enemy-b',
    },
    { id: 3, vertexShader: { src: 'vs3' }, fragmentShader: { src: 'fs3' }, cacheKey: 'gl-handle' },
    { id: 4, vertexShader: { src: 'vs3' }, fragmentShader: { src: 'fs3' }, cacheKey: 'gl-handle-dup' },
  ];
  const mockRenderer = {
    ...makeMockRenderer(),
    getContext: () => ({ getShaderSource: (sh) => sh?.src || '' }),
    info: {
      memory: { geometries: 12, textures: 4 },
      render: { calls: 5, triangles: 100 },
      programs: [
        ...dupPrograms,
        ...Array.from({ length: GPU_SHADER_BUDGET.maxPrograms }, (_, i) => ({
          id: 100 + i,
          vertexShader: `void main(){/*v${i}*/}`,
          fragmentShader: `void main(){/*f${i}*/}`,
          cacheKey: `k${i}`,
        })),
      ],
    },
  };

  const res = auditGpuResources({
    scene: mainScene,
    renderer: mockRenderer,
    gpuManager: mgr,
    enforceShaderBudgets: true,
  });

  const codes = new Set(res.warnings.map((w) => w.code));
  assert.ok(codes.has('PASS_GEO_EXTRA_ATTRS'));
  assert.ok(codes.has('PASS_TRIS_OVER_BUDGET'));
  assert.ok(codes.has('DUPLICATE_SHADER_GLSL'));
  assert.ok(codes.has('UNKEYED_CUSTOM_SHADER'));
  assert.ok(codes.has('SHADER_PROGRAM_OVER_BUDGET'));
  assert.equal(res.shaders.duplicateCount, 2);
  assert.equal(res.shaders.unkeyedCount, 1);
  assert.ok(res.byOwner.customPass && res.byOwner.waterReflections);
  assert.equal(res.passes[0].overBudget, true);
  assert.ok(res.registry.sharedMaterials.includes('shared_fx'));

  // Atomic scoped disposal + unregister + disposeScope('all')
  assert.equal(mgr.unregisterRenderTarget('missing'), false);
  const disposedCount = mgr.disposeScope('temp-scope');
  assert.ok(disposedCount >= 2);
  assert.ok(mgr.getSnapshot().disposedScopes.includes('temp-scope'));

  // Test re-registering provider and pass scene clears disposedScopes for that scope
  mgr.registerRenderTargetProvider('prov2', () => [], { scope: 'temp-scope' });
  mgr.registerPassScene('pass2', new THREE.Scene(), { scope: 'temp-scope' });
  assert.equal(mgr.getSnapshot().disposedScopes.includes('temp-scope'), false);

  mgr.trackDisposable('extra', { dispose() {} }, { owner: 'extra' });
  assert.equal(mgr.disposeScope('all'), 1);
  heavyGeo.dispose();
  mainGeo.dispose();
});

test('stripUnusedBasicAttributes and auditGpuResources detect and strip dead MeshBasicMaterial attributes safely', () => {
  const scene = new THREE.Scene();
  const basicGeo = new THREE.SphereGeometry(1, 24, 24);
  const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
  const texturedGeo = new THREE.PlaneGeometry(2, 2);
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);

  scene.add(new THREE.Mesh(basicGeo, new THREE.MeshBasicMaterial({ color: 0xffffff })));
  scene.add(new THREE.Mesh(sharedGeo, new THREE.MeshBasicMaterial({ color: 0xff0000 })));
  scene.add(new THREE.Mesh(sharedGeo, new THREE.MeshStandardMaterial({ color: 0x00ff00 })));
  scene.add(new THREE.Mesh(texturedGeo, new THREE.MeshBasicMaterial({ map: tex })));

  const before = auditGpuResources({ scene, renderer: makeMockRenderer() });
  assert.ok(
    before.warnings.some((w) => w.code === 'BASIC_MAT_UNUSED_ATTRS'),
    'Expected BASIC_MAT_UNUSED_ATTRS before stripping'
  );

  const res = stripUnusedBasicAttributes(scene);
  assert.equal(res.strippedGeos, 2);
  assert.ok(res.freedBytes > 4096);
  assert.equal(basicGeo.attributes.normal, undefined);
  assert.equal(basicGeo.attributes.uv, undefined);
  assert.ok(sharedGeo.attributes.normal, 'Shared geometry with MeshStandardMaterial must keep normal');
  assert.ok(sharedGeo.attributes.uv, 'Shared geometry with MeshStandardMaterial must keep uv');
  assert.equal(texturedGeo.attributes.normal, undefined);
  assert.ok(texturedGeo.attributes.uv, 'Textured MeshBasicMaterial must keep uv');

  const after = auditGpuResources({ scene, renderer: makeMockRenderer() });
  assert.equal(
    after.warnings.some((w) => w.code === 'BASIC_MAT_UNUSED_ATTRS'),
    false,
    'Zero BASIC_MAT_UNUSED_ATTRS expected after stripping'
  );
  basicGeo.dispose();
  sharedGeo.dispose();
  texturedGeo.dispose();
  tex.dispose();
});

test('vramEstimate independent numeric reference matrix (DepthStencil, MRT, MSAA+depthTexture, manual mipmaps, HTMLImageElement)', () => {
  // 1. DepthTexture 64x64 UnsignedInt248Type with DepthStencilFormat === 64 * 64 * 4 (16384)
  const dt = new THREE.DepthTexture(64, 64, THREE.UnsignedInt248Type);
  dt.format = THREE.DepthStencilFormat;
  assert.equal(estimateTextureBytes(dt), 16384);

  // 2. WebGLRenderTarget 32x32 count: 2 (MRT), depthBuffer: false === 32 * 32 * 4 * 2 (8192)
  const rt2 = new THREE.WebGLRenderTarget(32, 32, { count: 2, depthBuffer: false });
  assert.equal(estimateRenderTargetBytes(rt2).total, 8192);

  // 3. WebGLRenderTarget 32x32 samples: 4, depthBuffer: true, depthTexture UnsignedShortType
  const rt3 = new THREE.WebGLRenderTarget(32, 32, {
    samples: 4,
    depthBuffer: true,
    depthTexture: new THREE.DepthTexture(32, 32, THREE.UnsignedShortType),
  });
  const est3 = estimateRenderTargetBytes(rt3);
  assert.equal(est3.depth, 10240); // 32 * 32 * 2 * (4 + 1)
  assert.equal(est3.color, 20480); // 32 * 32 * 4 * (4 + 1)

  // 4. DataTexture explicit mipmaps even with generateMipmaps = true === (4096 + 256 + 16) * 4 (17472)
  const dtMips = new THREE.DataTexture(new Uint8Array(64 * 64 * 4), 64, 64, THREE.RGBAFormat);
  dtMips.generateMipmaps = true;
  dtMips.mipmaps = [
    { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) },
    { width: 16, height: 16, data: new Uint8Array(16 * 16 * 4) },
    { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) },
  ];
  assert.equal(estimateTextureBytes(dtMips), 17472);

  // 5. HTMLImageElement-shaped object prioritizes naturalWidth/naturalHeight over layout width/height
  const imgTex = new THREE.Texture({ width: 128, height: 64, naturalWidth: 1024, naturalHeight: 512 });
  imgTex.generateMipmaps = false;
  assert.equal(estimateTextureBytes(imgTex), 2097152); // 1024 * 512 * 4

  // 6. Packed 32-bit R11F_G11F_B10F render target uses 4 B/px color (half of RGBA16F 8 B/px)
  const rtR11f = new THREE.WebGLRenderTarget(64, 32, {
    format: THREE.RGBFormat,
    type: THREE.UnsignedInt101111Type,
    depthBuffer: false,
  });
  const rtHalf = new THREE.WebGLRenderTarget(64, 32, {
    format: THREE.RGBAFormat,
    type: THREE.HalfFloatType,
    depthBuffer: false,
  });
  assert.equal(estimateRenderTargetBytes(rtR11f).color, 64 * 32 * 4);
  assert.equal(estimateRenderTargetBytes(rtHalf).color, 64 * 32 * 8);
  const rtR11fInternal = new THREE.WebGLRenderTarget(64, 32, { depthBuffer: false });
  rtR11fInternal.texture.internalFormat = 'R11F_G11F_B10F';
  assert.equal(estimateRenderTargetBytes(rtR11fInternal).color, 64 * 32 * 4);

  dt.dispose();
  rt2.dispose();
  rt3.depthTexture.dispose();
  rt3.dispose();
  dtMips.dispose();
  rtR11f.dispose();
  rtHalf.dispose();
  rtR11fInternal.dispose();
});
