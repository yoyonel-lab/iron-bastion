import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { SUN_DIR } from '../src/core/math.js';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { buildGoliathShadowProxyGeometry, buildBoaShadowProxyGeometry } from '../src/graphics/bossShadows.js';
import {
  CORRIDOR_SHADOW_MIN_Z,
  CORRIDOR_SHADOW_MAX_Z,
  SHARED_STATIC_SHADOW_UNIFORMS,
  resolveStaticShadowSpec,
  computeShadowSunDirection,
  buildCorridorLightBasis,
  wrapCorridorZ,
  fitCorridorOrthoCamera,
  buildMergedShadowGeometry,
  syncStaticShadowUniforms,
  createStaticShadowSystem,
} from '../src/graphics/staticShadows.js';

createDomMock();

function makeMockRenderer() {
  let renderCalls = 0;
  let lastScene = null;
  let lastTarget = null;
  let activeTarget = null;
  return {
    autoClear: true,
    getRenderTarget: () => activeTarget,
    setRenderTarget(rt) {
      activeTarget = rt;
      if (rt) lastTarget = rt;
    },
    clear() {},
    render(sc) {
      renderCalls++;
      lastScene = sc;
    },
    getMetrics: () => ({ renderCalls, lastScene, lastTarget, activeTarget }),
  };
}

test('computeShadowSunDirection preserves horizontal azimuth at 26 deg elevation and builds orthonormal basis', () => {
  const dir = computeShadowSunDirection(SUN_DIR);
  assert.ok(Math.abs(dir.length() - 1) < 1e-6);
  const elevDeg = (Math.asin(dir.y) * 180) / Math.PI;
  assert.ok(Math.abs(elevDeg - 26) < 0.05, `expected ~26 deg elevation, got ${elevDeg}`);

  const origAz = Math.atan2(SUN_DIR.x, SUN_DIR.z);
  const newAz = Math.atan2(dir.x, dir.z);
  assert.ok(Math.abs(origAz - newAz) < 1e-5, 'horizontal azimuth must match SUN_DIR');

  const basis = buildCorridorLightBasis(dir);
  assert.ok(Math.abs(basis.uRight.dot(basis.vUp)) < 1e-6);
  assert.ok(Math.abs(basis.uRight.dot(basis.zBack)) < 1e-6);
  assert.ok(Math.abs(basis.vUp.dot(basis.zBack)) < 1e-6);
  assert.ok(Math.abs(basis.uRight.z) < 1e-6, 'uRight must be purely lateral/vertical (z=0)');
  const cross = new THREE.Vector3().crossVectors(basis.uRight, basis.vUp);
  assert.ok(cross.distanceTo(basis.zBack) < 1e-5, 'basis must be right-handed');

  // Degenerate sun straight along Z axis falls back safely
  const degBasis = buildCorridorLightBasis(new THREE.Vector3(0, 0, -1));
  assert.ok(Math.abs(degBasis.uRight.length() - 1) < 1e-6);
});

test('wrapCorridorZ and fitCorridorOrthoCamera snap cleanly to texel lattice', () => {
  assert.equal(wrapCorridorZ(CORRIDOR_SHADOW_MIN_Z), CORRIDOR_SHADOW_MIN_Z);
  assert.ok(Math.abs(wrapCorridorZ(CORRIDOR_SHADOW_MAX_Z) - CORRIDOR_SHADOW_MIN_Z) < 1e-6);
  assert.ok(Math.abs(wrapCorridorZ(-310 - 355 + 12) - (-310 + 12)) < 1e-6);
  assert.ok(Math.abs(wrapCorridorZ(45 + 355 + 18) - (-310 + 18)) < 1e-6);

  const basis = buildCorridorLightBasis();
  const cam = new THREE.OrthographicCamera();
  const fit = fitCorridorOrthoCamera(cam, basis, {
    minX: -56,
    maxX: 44,
    minY: -1,
    maxY: 34,
    minZ: CORRIDOR_SHADOW_MIN_Z,
    maxZ: CORRIDOR_SHADOW_MAX_Z,
    mapWidth: 1024,
    mapHeight: 2048,
  });
  assert.ok(fit.texelU > 0.05 && fit.texelU < 0.25, `expected sharp texelU, got ${fit.texelU}`);
  assert.ok(fit.texelV > 0.1 && fit.texelV < 0.25, `expected sharp texelV, got ${fit.texelV}`);
  const camU = cam.position.dot(basis.uRight);
  const camV = cam.position.dot(basis.vUp);
  assert.ok(Math.abs(camU / fit.texelU - Math.round(camU / fit.texelU)) < 1e-4, 'camU must snap to texelU');
  assert.ok(Math.abs(camV / fit.texelV - Math.round(camV / fit.texelV)) < 1e-4, 'camV must snap to texelV');
});

test('resolveStaticShadowSpec maps presets to exact VRAM/PCF budgets', () => {
  assert.equal(resolveStaticShadowSpec({ staticShadowMode: 0 }).enabled, false);
  const mob = resolveStaticShadowSpec({ preset: 'MOBILE', staticShadowMode: 2 });
  assert.deepEqual(
    { w: mob.width, h: mob.height, d24: mob.depth24, pcf: mob.pcf },
    { w: 512, h: 1024, d24: false, pcf: 0 }
  );
  const fast = resolveStaticShadowSpec({ preset: 'HIGH', staticShadowMode: 1 });
  assert.deepEqual({ w: fast.width, h: fast.height, pcf: fast.pcf }, { w: 512, h: 1024, pcf: 0 });
  const bal = resolveStaticShadowSpec({ preset: 'BALANCED', staticShadowMode: 2 });
  assert.deepEqual(
    { w: bal.width, h: bal.height, d24: bal.depth24, pcf: bal.pcf },
    { w: 512, h: 2048, d24: false, pcf: 1 }
  );
  const hi = resolveStaticShadowSpec({ preset: 'HIGH', staticShadowMode: 2 });
  assert.deepEqual(
    { w: hi.width, h: hi.height, d24: hi.depth24, pcf: hi.pcf, boss: hi.bossMapSize },
    { w: 1024, h: 2048, d24: true, pcf: 2, boss: 512 }
  );
});

test('buildMergedShadowGeometry merges only opaque meshes and skips basic/shader/transparent materials', () => {
  assert.equal(buildMergedShadowGeometry(null), null);

  const g = new THREE.Group();
  const opaque = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial());
  opaque.position.set(1, 2, 3);
  const nonIndexedGeo = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const opaque2 = new THREE.Mesh(nonIndexedGeo, new THREE.MeshStandardMaterial());
  const basic = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  const shaderM = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.ShaderMaterial());
  const transp = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ transparent: true })
  );
  const skippedMat = new THREE.MeshStandardMaterial();
  const skippedMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), skippedMat);
  g.add(opaque, opaque2, basic, shaderM, transp, skippedMesh);

  const merged = buildMergedShadowGeometry(g, { skipMaterials: new Set([skippedMat]) });
  assert.ok(merged);
  assert.equal(
    merged.attributes.position.count,
    opaque.geometry.attributes.position.count + nonIndexedGeo.attributes.position.count
  );
  assert.equal(merged.attributes.normal, undefined, 'shadow geometry should be position-only');
  assert.ok(merged.index);

  // Empty opaque set returns null
  const onlyTransp = new THREE.Group();
  onlyTransp.add(basic.clone());
  assert.equal(buildMergedShadowGeometry(onlyTransp), null);
});

test('createStaticShadowSystem bakes S1/S2/S3 once per state, 0 bakes in cruise, fades on S3 waterfall, and handles Phase 2', () => {
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0 });
  const propsGroup = new THREE.Group();
  const s1 = spawnCorridorScenery(propsGroup, mats);
  const s2 = spawnCanyonScenery(propsGroup, mats);
  const s3 = spawnJungleScenery(propsGroup, mats);
  const boss1 = createIronBastionBoss(mats);

  const renderer = makeMockRenderer();
  const settings = { preset: 'HIGH', staticShadowMode: 2, staticShadowStrength: 0.72 };
  const sys = createStaticShadowSystem(renderer, settings);

  const r1 = sys.registerSectorCasters({
    level: 1,
    sceneryList: s1,
    extraStaticMeshes: [{ root: boss1.carrierHull, sourceVisibility: boss1.root, phase2Only: true }],
  });
  const r2 = sys.registerSectorCasters({ level: 2, sceneryList: s2 });
  const r3 = sys.registerSectorCasters({
    level: 3,
    sceneryList: s3,
    extraStaticMeshes: [{ root: s3.bossBackdrop, sourceVisibility: s3.bossBackdrop, phase2Only: true }],
  });
  assert.equal(r1.batches, 4);
  assert.equal(r1.extras, 1);
  assert.ok(r2.batches >= 5);
  assert.ok(r3.batches >= 8);

  // First S1 Phase 1 frame triggers 1 periodic bake
  const state = { level: 1, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR' } };
  assert.equal(sys.update({ state, boss: boss1 }), true);
  assert.equal(renderer.getMetrics().renderCalls, 1);
  assert.equal(sys.getStats().lastBakeMode, 'periodic-355m');
  assert.equal(sys.getStats().lastBakeDrawCalls, 4);
  assert.ok(sys.getStats().lastBakeInstances > s1.length, 'must include upstream ghost instances');
  assert.equal(renderer.getMetrics().activeTarget, null, 'must restore previous renderTarget');

  // Subsequent cruise frames advance scenery Z -> 0 bakes, exact deltaZ tracked
  for (const item of s1) {
    item.prevPos.z += 24;
    item.currPos.z += 26;
    item.mesh.position.z = item.currPos.z;
  }
  assert.equal(sys.update({ state, boss: boss1, alpha: 0.5 }), false);
  assert.equal(renderer.getMetrics().renderCalls, 1);
  assert.ok(Math.abs(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowScrollZ.value - 25) < 1e-5);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.y, 1.0);

  // Regression: anchor passing z=+30..+45 (where mesh.position freezes at 30) & wrap tick -> ZERO shadow slide!
  let cumDelta = 26;
  for (let step = 0; step < 30; step++) {
    const dz = 14;
    cumDelta += dz;
    for (const item of s1) {
      item.prevPos.copy(item.currPos);
      item.currPos.z += dz;
      if (item.currPos.z > CORRIDOR_SHADOW_MAX_Z) {
        item.currPos.z -= CORRIDOR_SHADOW_MAX_Z - CORRIDOR_SHADOW_MIN_Z;
        item.prevPos.copy(item.currPos);
      }
      // Simulate GraphicEngine.js freezing mesh.position when currPos.z >= 30
      if (item.currPos.z < 30) item.mesh.position.z = item.currPos.z;
    }
    assert.equal(sys.update({ state, boss: boss1, alpha: 0.5 }), false);
    const actualMod = ((SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowScrollZ.value % 355) + 355) % 355;
    const expectedMod = (((cumDelta - dz * 0.5) % 355) + 355) % 355;
    const err = Math.min(Math.abs(actualMod - expectedMod), 355 - Math.abs(actualMod - expectedMod));
    assert.ok(
      err < 1e-4,
      `step ${step}: shadow scroll drifted by ${err}m (actual=${actualMod}, exp=${expectedMod})`
    );
  }

  // Boss Approach clears a center obstacle -> triggers 1 event-driven re-bake
  s1[0].approachCleared = true;
  assert.equal(sys.update({ state, boss: boss1 }), true);
  assert.equal(renderer.getMetrics().renderCalls, 2);
  assert.equal(sys.update({ state, boss: boss1 }), false);

  // Phase 2 Boss Arena -> 1 one-shot non-periodic bake including Iron Bastion hull
  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_COMBAT';
  boss1.root.visible = true;
  for (const item of s1) item.mesh.visible = Math.abs(item.currPos.x) >= 30;
  assert.equal(sys.update({ state, boss: boss1 }), true);
  assert.equal(renderer.getMetrics().renderCalls, 3);
  assert.equal(sys.getStats().lastBakeMode, 'arena-oneshot');
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.y, 0.0);
  assert.equal(sys.update({ state, boss: boss1 }), false);

  // Sector 3 upper basin -> waterfall drop smooth fade (0 bakes during drop) -> lower basin re-bake
  state.level = 3;
  state.plateauY = 14;
  state.fsm.activePhase = 1;
  state.fsm.current = 'CORRIDOR';
  s3.waterfallRig.currPos.z = -900;
  assert.equal(sys.update({ state, boss: boss1 }), true);
  const bakesBeforeDrop = renderer.getMetrics().renderCalls;
  assert.equal(sys.getStats().waterfallFade, 1.0);

  s3.waterfallRig.currPos.z = -260; // fading out
  sys.update({ state, boss: boss1 });
  assert.ok(sys.getStats().waterfallFade > 0 && sys.getStats().waterfallFade < 1);

  s3.waterfallRig.currPos.z = -10; // mid-drop
  state.plateauY = 7;
  assert.equal(sys.update({ state, boss: boss1 }), false);
  assert.equal(sys.getStats().waterfallFade, 0);
  assert.equal(renderer.getMetrics().renderCalls, bakesBeforeDrop, 'zero bakes during waterfall drop');

  s3.waterfallRig.currPos.z = 50; // lower basin settled
  state.plateauY = 0;
  assert.equal(sys.update({ state, boss: boss1 }), true);
  assert.ok(sys.getStats().waterfallFade > 0.5);
  assert.equal(renderer.getMetrics().renderCalls, bakesBeforeDrop + 1);

  // Preset toggle MOBILE -> rebuilds RT to 512x1024 DEPTH16; Off -> disables cleanly
  settings.preset = 'MOBILE';
  sys.syncSettings(settings);
  assert.equal(sys.getStats().width, 512);
  assert.equal(sys.getStats().height, 1024);
  assert.equal(sys.getStats().depth24, false);
  assert.equal(sys.update({ state, boss: boss1 }), true);

  sys.setDebug(true);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.w, 1.0);
  sys.setDebug(false);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.w, 0.0);

  settings.staticShadowMode = 0;
  sys.syncSettings(settings);
  assert.equal(sys.update({ state, boss: boss1 }), false);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.x, 0.0);

  // Toggling Off -> On restores the live DepthTexture (not stuck on fallbackTex)
  settings.staticShadowMode = 1;
  sys.syncSettings(settings);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap.value.isDepthTexture, true);

  sys.invalidate();
  assert.ok(sys.getDebugState().shadowScene);
  syncStaticShadowUniforms({ preset: 'HIGH', staticShadowMode: 2, staticShadowStrength: 0.72 }, false);
  sys.dispose();
});

test('S2 shaders: PBR materials, oceanMat, and water collars bind shared static shadow uniforms and GLSL sampling', () => {
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0.016 });

  const mockShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <uv_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n#include <aomap_fragment>\n#include <opaque_fragment>',
  };
  mats.reliefArmorMat.onBeforeCompile(mockShader);
  assert.equal(mockShader.uniforms.uStaticShadowMap, SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap);
  assert.equal(mockShader.uniforms.uStaticShadowMatrix, SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMatrix);
  assert.ok(mockShader.vertexShader.includes('vStaticShadowPos'));
  assert.ok(mockShader.vertexShader.includes('vStaticShadowNorm'));
  assert.ok(mockShader.fragmentShader.includes('evalStaticShadowFactor'));
  assert.ok(mockShader.fragmentShader.includes('reflectedLight.directDiffuse *= _staticShadow'));
  assert.ok(mockShader.fragmentShader.includes('reflectedLight.directSpecular *= _staticShadow'));
  assert.ok(mockShader.fragmentShader.includes('uStaticShadowParams.w > 0.5'));

  assert.equal(mats.foamCollarMat.uniforms.uStaticShadowMap, SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap);
  assert.equal(mats.foamCollarMat.uniforms.uBossShadowMap, SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMap);
  assert.ok(mats.foamCollarMat.fragmentShader.includes('evalStaticShadowFactor'));
  assert.ok(mats.foamCollarMat.fragmentShader.includes('_tapBossShadowDepth'));
});

test('Dynamic 1-DC low-poly boss shadows: inactive in Phase 1 & Boss 1, active on S2 Goliath & S3 Mecha-Boa', () => {
  const gGeo = buildGoliathShadowProxyGeometry();
  const bGeo = buildBoaShadowProxyGeometry();
  const gTris = gGeo.index.count / 3;
  const bTris = bGeo.index.count / 3;
  assert.ok(gTris > 80 && gTris < 350, `expected low-poly Goliath proxy, got ${gTris} tris`);
  assert.ok(bTris >= 24 && bTris <= 64, `expected low-poly Boa segment proxy, got ${bTris} tris`);
  gGeo.dispose();
  bGeo.dispose();

  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0 });
  const propsGroup = new THREE.Group();
  const s1 = spawnCorridorScenery(propsGroup, mats);
  const s2 = spawnCanyonScenery(propsGroup, mats);
  const s3 = spawnJungleScenery(propsGroup, mats);
  const boss1 = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const boaBoss = createAmazonBoaBoss(mats);

  const renderer = makeMockRenderer();
  const settings = { preset: 'HIGH', staticShadowMode: 2, staticShadowStrength: 0.72 };
  const sys = createStaticShadowSystem(renderer, settings);
  sys.registerSectorCasters({ level: 1, sceneryList: s1 });
  sys.registerSectorCasters({ level: 2, sceneryList: s2 });
  sys.registerSectorCasters({ level: 3, sceneryList: s3 });

  // Phase 1 S3: boss shadow must stay completely inactive (0 DC, no boss RT allocated)
  const state = { level: 3, plateauY: 14, fsm: { activePhase: 1, current: 'CORRIDOR' } };
  s3.waterfallRig.currPos.z = -900;
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().bossShadowActive, false);
  assert.equal(sys.getStats().bossShadowDrawCalls, 0);
  assert.equal(sys.getDebugState().boss.renderTarget, null);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x, 0.0);

  // Phase 2 Boss 1 (Iron Bastion is already static-baked) -> boss dynamic pass stays inactive
  state.level = 1;
  state.plateauY = 0;
  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_COMBAT';
  boss1.root.visible = true;
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().bossShadowActive, false);

  // Phase 2 Boss 2 (Canyon Goliath) -> 1 DC low-poly proxy rendered into 512x512 DEPTH16 RT
  state.level = 2;
  canyonBoss.root.visible = true;
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  let st = sys.getStats();
  assert.equal(st.bossShadowActive, true);
  assert.equal(st.bossShadowDrawCalls, 1);
  assert.equal(st.bossShadowMapSize, 512);
  assert.ok(st.bossShadowTriangles > 80 && st.bossShadowTriangles < 350);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x, 1.0);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMap.value.isDepthTexture, true);

  // Phase 2 Boss 3 (Amazon Mecha-Boa) -> 1 DC instanced 17-segment proxy (~544 tris)
  state.level = 3;
  boaBoss.root.visible = true;
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  st = sys.getStats();
  assert.equal(st.bossShadowActive, true);
  assert.equal(st.bossShadowDrawCalls, 1);
  assert.equal(st.bossShadowTriangles, 17 * bTris);
  assert.equal(sys.getDebugState().boss.boaInst.count, 17);

  // Preset switch to MOBILE shrinks boss RT from 512 -> 256
  settings.preset = 'MOBILE';
  sys.syncSettings(settings);
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().bossShadowMapSize, 256);

  // Disabling static shadows deactivates boss pass & frees boss RT
  settings.staticShadowMode = 0;
  sys.syncSettings(settings);
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().bossShadowActive, false);
  assert.equal(sys.getDebugState().boss.renderTarget, null);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x, 0.0);

  sys.dispose();
});
