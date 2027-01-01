import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { assertSameRef } from './helpers/assertSameRef.mjs';
import { PRESETS } from '../src/core/settings.js';
import { detectGpuProfile } from '../src/core/gpuProfile.js';
import { GAME_STATE, createFsmState, forceGameState } from '../src/core/gameFsm.js';
import {
  WATER_OPTICS_SPECS,
  WATER_REFL_HEIGHT_SPEC,
  WATER_SPECULAR_OCCLUSION_SPEC,
  WATER_REFL_FRAG_PARS,
  SHARED_WATER_REFL_UNIFORMS,
  bindWaterReflectionUniforms,
  resolveWaterReflectionSpec,
  computePlanarReflectionCamera,
  buildMergedReflectionGeometry,
  encodeReflectionHeightAlpha,
  decodeReflectionContact,
  evalWaterPlanarSunOcclusion,
  createWaterReflectionSystem,
} from '../src/graphics/waterReflections.js';
import { auditGpuResources } from '../src/graphics/vramAudit.js';
import { stripUnusedBasicAttributes } from '../src/graphics/gpuResourceManager.js';
import { buildTextures } from '../src/graphics/textures.js';
import {
  SHARED_WATERLINE_UNIFORMS,
  syncWaterlineUniforms,
  createMaterialLibrary,
} from '../src/graphics/materials.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';

createDomMock();

function makeMockRenderer() {
  let rt = null;
  let renderCalls = 0;
  let lastRenderedScene = null;
  return {
    autoClear: true,
    capabilities: { isWebGL2: true, maxSamples: 4 },
    info: { memory: { geometries: 40, textures: 12 }, render: { calls: 0, triangles: 0 } },
    getRenderTarget: () => rt,
    setRenderTarget(next) {
      rt = next;
    },
    clear() {},
    render(sceneArg) {
      renderCalls++;
      if (sceneArg?.children?.length > 1) lastRenderedScene = sceneArg;
    },
    getRenderCount: () => renderCalls,
    getLastRenderedScene: () => lastRenderedScene,
  };
}

test('WATER_OPTICS_SPECS and resolveWaterReflectionSpec encode physical water optics and 3-tier modes', () => {
  assert.ok(WATER_OPTICS_SPECS.ocean.f0 > 0.019 && WATER_OPTICS_SPECS.ocean.f0 < 0.022);
  assert.ok(WATER_OPTICS_SPECS.canyon.roughness > WATER_OPTICS_SPECS.ocean.roughness);
  assert.ok(WATER_OPTICS_SPECS.amazon.roughness > WATER_OPTICS_SPECS.ocean.roughness);

  assert.deepEqual(resolveWaterReflectionSpec({ waterReflectionMode: 0 }), {
    mode: 0,
    planar: false,
    width: 0,
    height: 0,
    interval: 0,
  });
  assert.deepEqual(resolveWaterReflectionSpec(PRESETS.MOBILE), {
    mode: 0,
    planar: false,
    width: 0,
    height: 0,
    interval: 0,
  });
  assert.deepEqual(resolveWaterReflectionSpec(PRESETS.BALANCED), {
    mode: 1,
    planar: true,
    width: 256,
    height: 144,
    interval: 2,
  });
  assert.deepEqual(resolveWaterReflectionSpec({ ...PRESETS.HIGH, preset: 'HIGH' }), {
    mode: 2,
    planar: true,
    width: 320,
    height: 180,
    interval: 1,
  });
  assert.deepEqual(resolveWaterReflectionSpec({ ...PRESETS.ULTRA, preset: 'ULTRA' }), {
    mode: 2,
    planar: true,
    width: 384,
    height: 216,
    interval: 1,
  });
});

test('computePlanarReflectionCamera preserves right-handed basis and mirrors NDC Y identically across 6-DOF poses', () => {
  const mainCam = new THREE.PerspectiveCamera(62, 16 / 9, 0.3, 620);
  const reflCam = new THREE.PerspectiveCamera();

  mainCam.position.set(0, 0.1, 10);
  mainCam.updateMatrixWorld(true);
  assert.equal(computePlanarReflectionCamera(mainCam, reflCam, 0), false);
  assert.equal(computePlanarReflectionCamera(null, reflCam, 0), false);

  mainCam.position.set(-12, 23.5, 18);
  mainCam.lookAt(8, 15.2, -35);
  mainCam.rotateZ(0.42);
  mainCam.updateMatrixWorld(true);
  mainCam.updateProjectionMatrix();

  assert.equal(computePlanarReflectionCamera(mainCam, reflCam, 14.0), true);
  assert.ok(Math.abs(reflCam.position.x - -12) < 1e-5);
  assert.ok(Math.abs(reflCam.position.y - (28 - 23.5)) < 1e-5);
  assert.ok(Math.abs(reflCam.position.z - 18) < 1e-5);

  const rotM = new THREE.Matrix4().makeRotationFromQuaternion(reflCam.quaternion);
  assert.ok(Math.abs(rotM.determinant() - 1.0) < 1e-4);

  const testPts = [new THREE.Vector3(0, 14, -20), new THREE.Vector3(14, 14, -48), new THREE.Vector3(-9, 14, -12)];
  for (const pt of testPts) {
    const pMain = pt.clone().project(mainCam);
    const pRefl = pt.clone().project(reflCam);
    assert.ok(Math.abs(pMain.x - pRefl.x) < 1e-4, `NDC X mismatch: ${pMain.x} vs ${pRefl.x}`);
    assert.ok(Math.abs(pMain.y + pRefl.y) < 1e-4, `NDC Y mirror mismatch: ${pMain.y} vs ${pRefl.y}`);
  }
});

test('buildMergedReflectionGeometry packs compact Int8 normals, Uint8 colors, emissive lift, and skips transparents', () => {
  assert.equal(buildMergedReflectionGeometry(null), null);

  const root = new THREE.Group();
  const opaqueBox = new THREE.Mesh(
    new THREE.BoxGeometry(2, 4, 2),
    new THREE.MeshStandardMaterial({ color: 0x406080, emissive: 0x802000, emissiveIntensity: 0.5 })
  );
  opaqueBox.position.set(1, 2, -3);
  const vcolGeo = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const vc = new Float32Array(vcolGeo.attributes.position.count * 3).fill(0.5);
  vcolGeo.setAttribute('color', new THREE.BufferAttribute(vc, 3));
  vcolGeo.deleteAttribute('normal');
  const opaqueNoNorm = new THREE.Mesh(vcolGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const transp = new THREE.Mesh(
    new THREE.PlaneGeometry(4, 4),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4 })
  );
  root.add(opaqueBox, opaqueNoNorm, transp);

  const merged = buildMergedReflectionGeometry(root);
  assert.ok(merged);
  assert.ok(merged.attributes.position.array instanceof Float32Array);
  assert.ok(merged.attributes.normal.array instanceof Int8Array);
  assert.equal(merged.attributes.normal.normalized, true);
  assert.ok(merged.attributes.aReflColor.array instanceof Uint8Array);
  assert.equal(merged.attributes.aReflColor.normalized, true);
  assert.equal(merged.attributes.uv, undefined);

  merged.dispose();
  opaqueBox.geometry.dispose();
  vcolGeo.dispose();
  transp.geometry.dispose();
});

test('createWaterReflectionSystem drives 3-sector planar proxies, actors, half-rate cadence, VRAM audit, and dispose', () => {
  const renderer = makeMockRenderer();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 620);
  camera.position.set(0, 8.8, 13.5);
  camera.lookAt(0, 3, -40);
  camera.updateMatrixWorld(true);

  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0 });
  const s1 = spawnCorridorScenery(scene, mats);
  const s2 = spawnCanyonScenery(scene, mats);
  const s3 = spawnJungleScenery(scene, mats);
  const arwing = createArwingRig(textures);
  arwing.shipRoot.position.set(0, 4.2, 0);
  scene.add(arwing.shipRoot);
  const arenas = createWorldArenas(scene, textures);
  const boss = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const boaBoss = createAmazonBoaBoss(mats);
  scene.add(boss.root, canyonBoss.root, boaBoss.root);
  stripUnusedBasicAttributes(scene);

  const skyMat = new THREE.MeshBasicMaterial({ color: 0x3366aa, side: THREE.BackSide });
  const refl = createWaterReflectionSystem({
    renderer,
    skyMat,
    settings: { ...PRESETS.HIGH, preset: 'HIGH' },
  });

  const uniforms = {};
  bindWaterReflectionUniforms(uniforms);
  assertSameRef(uniforms.uWaterReflMap, SHARED_WATER_REFL_UNIFORMS.uWaterReflMap);
  assert.equal(uniforms.uWaterReflTexel, SHARED_WATER_REFL_UNIFORMS.uWaterReflTexel);

  assert.equal(refl.registerArwingProxy(null), false);
  assert.equal(refl.registerArwingProxy(arwing), true);
  assert.equal(refl.registerArwingProxy(arwing), true);
  const r1 = refl.registerSectorProxies({ level: 1, sceneryList: s1 });
  const r2 = refl.registerSectorProxies({ level: 2, sceneryList: s2 });
  const r3 = refl.registerSectorProxies({
    level: 3,
    sceneryList: s3,
    extraStaticMeshes: [{ root: s3.bossBackdrop, sourceVisibility: s3.bossBackdrop }],
  });
  assert.ok(r1.batches > 0 && r2.batches > 0 && r3.batches > 0 && r3.extras > 0);

  const en = arenas.acquireEnemy('xfoil');
  en.mesh.visible = true;
  en.mesh.position.set(4, 5.5, -42);

  const fsm = createFsmState();
  forceGameState(fsm, GAME_STATE.CORRIDOR_PLAY);
  const state = { level: 1, plateauY: 0, jungleMix: 0, fsm };
  const sunLight = new THREE.DirectionalLight(0xffcf94, 2.4);
  const hemiLight = new THREE.HemisphereLight(0x8bb6e0, 0x223a4e, 0.55);

  s1.forEach((s) => {
    s.mesh.visible = true;
  });
  boss.root.visible = true;
  refl.update({ camera, state, arwing, arenas, boss, canyonBoss, boaBoss, sunLight, hemiLight });
  const st1 = refl.getStats();
  assert.equal(st1.planarActive, true);
  assert.ok(st1.lastDrawCalls >= 4);
  assert.equal(st1.vramKB > 0, true);

  const vram = auditGpuResources({ scene, renderer, waterReflections: refl });
  assert.equal(vram.ok, true);
  assert.equal(vram.wastedKB, 0);

  // S2 Canyon + Goliath + BALANCED half-rate cadence
  refl.syncSettings({ ...PRESETS.BALANCED, preset: 'BALANCED' });
  state.level = 2;
  boss.root.visible = false;
  canyonBoss.root.visible = true;
  const beforeCalls = renderer.getRenderCount();
  refl.update({ camera, state, arwing, arenas, boss, canyonBoss, boaBoss, sunLight, hemiLight });
  assert.equal(renderer.getRenderCount(), beforeCalls + 4);
  refl.update({ camera, state, arwing, arenas, boss, canyonBoss, boaBoss, sunLight, hemiLight });
  assert.equal(refl.getStats().lastDrawCalls, 0);

  // Photo Mode overrides half-rate skip for razor-sharp orbit
  forceGameState(fsm, GAME_STATE.PAUSED_PHOTO);
  const photoCalls = renderer.getRenderCount();
  refl.update({ camera, state, arwing, arenas, boss, canyonBoss, boaBoss, sunLight, hemiLight });
  assert.equal(renderer.getRenderCount(), photoCalls + 4);

  // S3 Amazon plateau y=14 + Mecha-Boa
  forceGameState(fsm, GAME_STATE.CORRIDOR_PLAY);
  refl.syncSettings({ ...PRESETS.HIGH, preset: 'HIGH' });
  state.level = 3;
  state.plateauY = 14;
  state.jungleMix = 1;
  camera.position.set(0, 22.5, 13.5);
  canyonBoss.root.visible = false;
  boaBoss.root.visible = true;
  s3.bossBackdrop.visible = true;
  refl.update({ camera, state, arwing, arenas, boss, canyonBoss, boaBoss, sunLight, hemiLight });
  assert.equal(SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.x, 14.0);
  assert.equal(refl.getStats().planarActive, true);
  // S3 low-poly reflectionTemplateGroup proxies keep planar reflection triangles far below raw jungle geometry
  assert.ok(
    refl.getStats().lastTriangles > 1000 && refl.getStats().lastTriangles < 30000,
    `Expected S3 low-poly reflection proxy budget <30k tris, got ${refl.getStats().lastTriangles}`
  );

  refl.setDebug(true);
  assert.equal(SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.y, 1.0);
  refl.setDebug(false);
  assert.equal(SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.y, 0.0);

  refl.syncSettings({ ...PRESETS.ULTRA, preset: 'ULTRA' });
  // Re-syncing identical size hits fast-path without reallocating RT
  refl.syncSettings({ ...PRESETS.ULTRA, preset: 'ULTRA' });
  assert.equal(refl.getStats().width, 384);
  assert.ok(refl.getDebugState().renderTarget);

  // Bug #3: reflSkyMesh.rotation.y matches headingYaw in renderPlanarPass
  state.level = 1;
  state.plateauY = 0;
  state.jungleMix = 0;
  state.altitudeFrame = { headingYaw: 0.42 };
  camera.position.set(0, 8.8, 13.5);
  refl.update({
    camera,
    state,
    arwing,
    arenas,
    boss,
    canyonBoss,
    boaBoss,
    sunLight,
    hemiLight,
    forceRender: true,
  });
  const reflScene = renderer.getLastRenderedScene();
  const reflSky = reflScene?.children?.find((c) => c.isMesh && c.material === skyMat);
  assert.ok(reflSky, 'reflectionScene must include reflSkyMesh');
  assert.equal(reflSky.rotation.y, 0.42, 'reflSkyMesh.rotation.y must match headingYaw');
  delete state.altitudeFrame;
  state.level = 3;
  state.plateauY = 14;
  state.jungleMix = 1;

  camera.position.set(0, 10.0, 13.5);
  refl.update({ camera, state, arwing, arenas, boss, canyonBoss, boaBoss, sunLight, hemiLight });
  assert.equal(refl.getStats().planarActive, false);

  forceGameState(fsm, GAME_STATE.BOSS_COMBAT);
  camera.position.set(0, 22.5, 13.5);
  state.debugThirdCamActive = true;
  boaBoss.root.visible = false;
  refl.update({ camera, state, arwing, arenas: null, boss, canyonBoss, boaBoss, sunLight, hemiLight });
  assert.equal(refl.getStats().planarActive, true);
  // Empty sector registration & unregistered level guard
  assert.deepEqual(refl.registerSectorProxies({ level: 99, sceneryList: {} }), { batches: 0, extras: 0 });
  state.level = 99;
  refl.update({ camera, state, arwing, arenas, boss, canyonBoss, boaBoss, sunLight, hemiLight });
  assert.equal(refl.getStats().planarActive, true);
  state.level = 3;

  // MOBILE preset frees planar RT (0 KB RT VRAM, 0 DC)
  refl.syncSettings({ ...PRESETS.MOBILE, preset: 'MOBILE' });
  assert.equal(refl.getRenderTargets().length, 0);
  assert.equal(refl.getStats().vramKB, 0);
  refl.update({ camera, state, arwing, arenas, boss, canyonBoss, boaBoss, sunLight, hemiLight });
  assert.equal(refl.getStats().planarActive, false);

  refl.dispose();
  skyMat.dispose();
});

test('encodeReflectionHeightAlpha and decodeReflectionContact preserve contact-hardening monotonicity and sky separation', () => {
  assert.equal(encodeReflectionHeightAlpha(-2), 0);
  assert.equal(encodeReflectionHeightAlpha(0), 0);
  const aLow = encodeReflectionHeightAlpha(1.8);
  const aMid = encodeReflectionHeightAlpha(6.0);
  const aHigh = encodeReflectionHeightAlpha(12.0);
  const aTop = encodeReflectionHeightAlpha(30.0);
  assert.ok(aLow > 0 && aLow < aMid && aMid < aHigh && aHigh < aTop);
  assert.ok(Math.abs(aTop - WATER_REFL_HEIGHT_SPEC.maxObjectAlpha) < 1e-6);

  const cBase = decodeReflectionContact(0, 8.8);
  const cLow = decodeReflectionContact(aLow, 8.8);
  const cHigh = decodeReflectionContact(aHigh, 8.8);
  const cSky = decodeReflectionContact(1.0, 8.8);
  const cNaN = decodeReflectionContact(Number.NaN, 8.8);

  assert.equal(cBase.objMask, 1);
  assert.equal(cBase.contactT, 0);
  assert.equal(cBase.blurLevel, 0);
  assert.equal(cBase.clarity, 1);
  assert.ok(cLow.objMask === 1 && cLow.clarity > cHigh.clarity);
  assert.ok(cLow.distortScale < cHigh.distortScale);
  assert.ok(cLow.blurLevel < cHigh.blurLevel);
  assert.ok(Math.abs(cLow.heightMeters - 1.8) < 1e-3);
  assert.equal(cSky.objMask, 0);
  assert.equal(cSky.contactT, 1);
  assert.equal(cSky.blurLevel, 1);
  assert.equal(cNaN.objMask, 0);

  // Thales ratio h / (h + H_cam): lower camera height widens screen-space reflection cone (clamped at 3.5m floor)
  const cLowCam = decodeReflectionContact(aLow, 4.0);
  const cHighCam = decodeReflectionContact(aLow, 16.0);
  assert.ok(cLowCam.contactT > cHighCam.contactT && cLowCam.clarity < cHighCam.clarity);
  assert.equal(decodeReflectionContact(aLow, 0.5).contactT, decodeReflectionContact(aLow, 3.5).contactT);
});

test('waterline wetness uniforms sync across S1/S2/S3 water planes and isolate scenery from foliage/Arwing', () => {
  syncWaterlineUniforms(0);
  assert.equal(SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x, 0.0);
  syncWaterlineUniforms(14);
  assert.equal(SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x, 14.0);
  syncWaterlineUniforms(0);

  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0 });
  assert.equal(mats.reliefRockMat.userData.wetnessWeightUniform?.value, 1.0);
  assert.equal(mats.canyonMesaMat.userData.wetnessWeightUniform?.value, 1.0);
  assert.equal(mats.jungleMossRockMat.userData.wetnessWeightUniform?.value, 1.0);
  assert.equal(mats.jungleCanopyMidMat.userData.wetnessWeightUniform?.value, 0.0);
  assert.equal(mats.jungleGrassMat.userData.wetnessWeightUniform?.value, 0.0);
  // S2 canyon river foam matches warm ochre-cream turbid river rather than cyan
  assert.ok(mats.riverFoamMat.uniforms.uFoamColor.value.r > mats.riverFoamMat.uniforms.uFoamColor.value.b);
  assert.ok(mats.riverFoamMat.uniforms.uShallowColor.value.r > mats.riverFoamMat.uniforms.uShallowColor.value.b);

  const arwing = createArwingRig(textures);
  let arwingWetFound = false;
  arwing.shipRoot.traverse((obj) => {
    const m = obj.material;
    if (m?.userData?.wetnessWeightUniform?.value > 0) arwingWetFound = true;
  });
  assert.equal(arwingWetFound, false);
});

test('R2: resolveWaterReflectionSpec applies half-rate interval on TBDR/iGPU non-ULTRA while preserving ULTRA and dGPU full-rate', () => {
  const mali = detectGpuProfile({ renderer: 'Mali-G610 MC4' });
  const iris = detectGpuProfile({ renderer: 'Intel Iris Xe' });
  const dgpu = detectGpuProfile({ renderer: 'NVIDIA RTX 4070' });

  const maliHigh = resolveWaterReflectionSpec({ ...PRESETS.HIGH, preset: 'HIGH' }, mali);
  const irisHigh = resolveWaterReflectionSpec({ ...PRESETS.HIGH, preset: 'HIGH' }, iris);
  const dgpuHigh = resolveWaterReflectionSpec({ ...PRESETS.HIGH, preset: 'HIGH' }, dgpu);
  const maliUltra = resolveWaterReflectionSpec({ ...PRESETS.ULTRA, preset: 'ULTRA' }, mali);

  assert.equal(maliHigh.interval, 2);
  assert.equal(irisHigh.interval, 2);
  assert.equal(dgpuHigh.interval, 1);
  assert.equal(maliUltra.interval, 1);
  assert.equal(maliUltra.width, 384);

  const renderer = makeMockRenderer();
  const sys = createWaterReflectionSystem({
    renderer,
    settings: { ...PRESETS.HIGH, preset: 'HIGH' },
    gpuProfile: mali,
  });
  assert.equal(sys.getStats().interval, 2);
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 600);
  cam.position.set(0, 8, 12);
  const state = { level: 3, plateauY: 0, fsm: createFsmState() };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const before = renderer.getRenderCount();
  for (let i = 0; i < 6; i++) sys.update({ camera: cam, state });
  const renders = renderer.getRenderCount() - before;
  // Half-rate renders 3 of 6 frames (each planar pass = 1 scene + 3 blur draws = 4 renderer.render calls -> 12 total)
  assert.equal(renders, 12);
  sys.dispose();
});

test('waterReflections.update returns boolean reflecting actual planar pass execution', () => {
  const renderer = makeMockRenderer();
  const sys = createWaterReflectionSystem({
    renderer,
    settings: { ...PRESETS.BALANCED, preset: 'BALANCED' },
  });
  const dbg = sys.getDebugState();
  assert.equal(dbg.reflectionScene.matrixWorldAutoUpdate, false);

  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 600);
  cam.position.set(0, 8, 12);
  const state = { level: 1, plateauY: 0, fsm: createFsmState() };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  assert.equal(sys.update({ camera: cam, state }), true);
  assert.equal(sys.update({ camera: cam, state }), false);
  assert.equal(sys.update({ camera: cam, state }), true);
  assert.equal(sys.update({ camera: cam, state, forceRender: true }), true);
  assert.equal(sys.update({ camera: null, state }), false);

  assert.equal(sys.isSuspended(), false);
  const rendersBeforeSuspend = renderer.getRenderCount();
  sys.setSuspended(true);
  assert.equal(sys.isSuspended(), true);
  assert.equal(sys.getStats().planarActive, false);
  assert.equal(sys.getStats().lastDrawCalls, 0);
  assert.equal(sys.update({ camera: cam, state, forceRender: true }), false);
  assert.equal(renderer.getRenderCount(), rendersBeforeSuspend);
  assert.equal(sys.getStats().planarActive, false);
  assert.equal(sys.getStats().lastDrawCalls, 0);
  sys.setSuspended(false);
  assert.equal(sys.isSuspended(), false);
  assert.equal(sys.update({ camera: cam, state }), true);

  sys.syncSettings({ waterReflectionMode: 0 });
  assert.equal(sys.update({ camera: cam, state }), false);
  sys.dispose();
});

test('WATER_SPECULAR_OCCLUSION_SPEC & evalWaterPlanarSunOcclusion mask phantom sun glints behind reflected scenery', () => {
  assert.ok(WATER_SPECULAR_OCCLUSION_SPEC.objMaskMin < WATER_SPECULAR_OCCLUSION_SPEC.objMaskMax);
  assert.equal(WATER_SPECULAR_OCCLUSION_SPEC.planarObjSunBlock, 1.0);
  assert.ok(
    WATER_SPECULAR_OCCLUSION_SPEC.shadowIndirectFloor > 0 && WATER_SPECULAR_OCCLUSION_SPEC.shadowIndirectFloor < 1
  );

  // Open sky reflection (objMask = 0) or planar disabled (edge = 0) preserves 100% sun glint
  assert.equal(evalWaterPlanarSunOcclusion(0.0, 1.0), 1.0);
  assert.equal(evalWaterPlanarSunOcclusion(WATER_SPECULAR_OCCLUSION_SPEC.objMaskMin, 1.0), 1.0);
  assert.equal(evalWaterPlanarSunOcclusion(1.0, 0.0), 1.0);
  assert.equal(evalWaterPlanarSunOcclusion(Number.NaN, 1.0), 1.0);
  assert.equal(evalWaterPlanarSunOcclusion(1.0, Number.NaN), 1.0);

  // Solid reflected scenery (objMask >= objMaskMax) cuts phantom sun glint completely at edge = 1
  assert.equal(evalWaterPlanarSunOcclusion(WATER_SPECULAR_OCCLUSION_SPEC.objMaskMax, 1.0), 0.0);
  assert.equal(evalWaterPlanarSunOcclusion(1.0, 1.0), 0.0);

  // Monotonic smooth transition across silhouette penumbra
  const midMask = 0.5 * (WATER_SPECULAR_OCCLUSION_SPEC.objMaskMin + WATER_SPECULAR_OCCLUSION_SPEC.objMaskMax);
  const midVis = evalWaterPlanarSunOcclusion(midMask, 1.0);
  assert.ok(midVis > 0.4 && midVis < 0.6, `expected smooth midpoint ~0.5, got ${midVis}`);
  assert.ok(WATER_REFL_FRAG_PARS.includes('float evalWaterPlanarSunOcclusion(WaterPlanarSample reflSample)'));
});
