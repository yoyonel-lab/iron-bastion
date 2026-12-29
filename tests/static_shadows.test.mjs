import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { assertSameRef } from './helpers/assertSameRef.mjs';
import { SUN_DIR } from '../src/core/math.js';
import {
  computeConvexHull2D,
  computeMinAreaObb2D,
  rotateLightBasis,
  projectBoxCornersLight,
} from '../src/core/shadowFrustumObb.js';
import { buildTextures } from '../src/graphics/textures.js';
import { estimateRenderTargetBytes } from '../src/graphics/vramEstimate.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { createWaterReflectionSystem } from '../src/graphics/waterReflections.js';
import { createWaterPenetrationSystem } from '../src/graphics/waterPenetration.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import {
  buildIronBastionShadowProxyGeometry,
  buildGoliathShadowProxyGeometry,
  buildBoaShadowProxyGeometry,
  computeBossHorizonFade,
  createBossShadowPass,
} from '../src/graphics/bossShadows.js';
import {
  CORRIDOR_SHADOW_MIN_Z,
  CORRIDOR_SHADOW_MAX_Z,
  SHARED_STATIC_SHADOW_UNIFORMS,
  STATIC_SHADOW_FRAG_PARS,
  resolveStaticShadowSpec,
  computeShadowSunDirection,
  buildCorridorLightBasis,
  wrapCorridorZ,
  fitCorridorOrthoCamera,
  fitOrientedArenaOrthoCamera,
  buildMergedShadowGeometry,
  syncStaticShadowUniforms,
  createStaticShadowSystem,
  HERO_FOCUS_KINDS,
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

test('computeShadowSunDirection matches SUN_DIR SSOT at 18 deg elevation and builds orthonormal basis', () => {
  const dir = computeShadowSunDirection(SUN_DIR);
  assert.ok(Math.abs(dir.length() - 1) < 1e-6);
  const elevDeg = (Math.asin(dir.y) * 180) / Math.PI;
  assert.ok(Math.abs(elevDeg - 18) < 0.05, `expected ~18 deg elevation, got ${elevDeg}`);
  assert.ok(dir.distanceTo(SUN_DIR) < 1e-3, 'shadow sun direction must match SUN_DIR SSOT (0 deg drift)');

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

  // 2D OBB Rotating Calipers must strictly reduce area on a 45-degree rotated corridor footprint
  const ang = Math.PI / 4;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const rectPts = [
    [-20, -4],
    [20, -4],
    [20, 4],
    [-20, 4],
    [0, 0],
  ].map(([x, y]) => ({ u: x * c - y * s, v: x * s + y * c }));
  assert.equal(computeConvexHull2D(rectPts).length, 4);
  assert.equal(computeConvexHull2D([{ u: 1, v: 2 }]).length, 1);
  const obb = computeMinAreaObb2D(rectPts, 0.5);
  assert.ok(
    obb.obbArea < obb.axisAlignedArea * 0.65,
    `expected tight OBB area (${obb.obbArea} vs ${obb.axisAlignedArea})`
  );
  const rotB = rotateLightBasis(basis, obb.angle);
  assert.ok(Math.abs(rotB.uRight.dot(rotB.vUp)) < 1e-6);
  const identB = rotateLightBasis(basis, 0);
  assert.ok(identB.uRight.distanceTo(basis.uRight) < 1e-6);

  const arenaCam = new THREE.OrthographicCamera();
  const arenaFit = fitOrientedArenaOrthoCamera(
    arenaCam,
    basis,
    [new THREE.Box3(new THREE.Vector3(-40, -1, -130), new THREE.Vector3(40, 22, 20))],
    { mapWidth: 1024, mapHeight: 2048 }
  );
  assert.ok(arenaFit.texelU > 0.04 && arenaFit.texelU < 0.25);
  assert.ok(arenaFit.obbEfficiency <= 1.01);

  const proj = projectBoxCornersLight(
    new THREE.Box3(new THREE.Vector3(-4, -2, -6), new THREE.Vector3(4, 2, 6)),
    new THREE.Matrix4().makeTranslation(10, 5, -20),
    basis
  );
  assert.ok(proj.uMax > proj.uMin && proj.vMax > proj.vMin && proj.zMax > proj.zMin);
  assert.ok(Math.abs(proj.maxY - 7) < 1e-5);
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
  const mobileWin = { matchMedia: () => ({ matches: true }) };
  const hiMob = resolveStaticShadowSpec({ preset: 'HIGH', staticShadowMode: 2 }, mobileWin);
  assert.deepEqual(
    { w: hiMob.width, h: hiMob.height, d24: hiMob.depth24, pcf: hiMob.pcf, boss: hiMob.bossMapSize },
    { w: 1024, h: 2048, d24: false, pcf: 1, boss: 256 }
  );
  const ultraMob = resolveStaticShadowSpec({ preset: 'ULTRA', staticShadowMode: 2 }, mobileWin);
  assert.deepEqual(
    {
      w: ultraMob.width,
      h: ultraMob.height,
      d24: ultraMob.depth24,
      pcf: ultraMob.pcf,
      boss: ultraMob.bossMapSize,
    },
    { w: 1024, h: 2048, d24: false, pcf: 2, boss: 512 }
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
  assert.equal(r1.batches, 6);
  assert.equal(r1.extras, 1);
  assert.ok(r2.batches >= 5);
  assert.ok(r3.batches >= 8);

  // First S1 Phase 1 frame triggers 1 periodic bake + 1 initial Hero Focus 1-shot bake
  const state = { level: 1, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR' } };
  assert.equal(sys.update({ state, boss: boss1 }), true);
  assert.equal(renderer.getMetrics().renderCalls, 2);
  assert.equal(sys.getStats().heroFocusActive, true);
  assert.equal(sys.getStats().bossShadowActive, false);
  assert.equal(sys.getStats().lastBakeMode, 'periodic-355m');
  assert.equal(sys.getStats().lastBakeDrawCalls, 6);
  assert.ok(sys.getStats().lastBakeInstances > s1.length, 'must include upstream ghost instances');
  assert.equal(renderer.getMetrics().activeTarget, null, 'must restore previous renderTarget');

  // Subsequent cruise frames advance scenery Z -> 0 static bakes, exact deltaZ tracked
  for (const item of s1) {
    item.prevPos.z += 24;
    item.currPos.z += 26;
    item.mesh.position.z = item.currPos.z;
  }
  const bakesAfterFrame1 = sys.getStats().bakesTotal;
  assert.equal(sys.update({ state, boss: boss1, alpha: 0.5 }), false);
  assert.equal(sys.getStats().bakesTotal, bakesAfterFrame1);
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

  // Boss Approach clears a center obstacle -> triggers 1 event-driven re-bake + yields Hero Focus
  const callsBeforeApproach = renderer.getMetrics().renderCalls;
  state.bossApproachActive = true;
  state.fsm.current = 'BOSS_APPROACH';
  s1[0].approachCleared = true;
  assert.equal(sys.update({ state, boss: boss1 }), true);
  assert.equal(renderer.getMetrics().renderCalls, callsBeforeApproach + 1);
  assert.ok(!sys.getStats().heroFocusActive || sys.getStats().heroFocusFade < 1);
  assert.ok(sys.getStats().lastBakeTriangles > 0);
  assert.ok(sys.getStats().vramKB > 0);
  const dbgSh = sys.getDebugState();
  const expectedShadowKB =
    Math.round(
      (estimateRenderTargetBytes(dbgSh.renderTarget).total +
        estimateRenderTargetBytes(dbgSh.boss?.renderTarget).total) /
        1024
    ) + (sys.getStats().waterSoftShadow?.vramKB || 0);
  assert.equal(sys.getStats().vramKB, expectedShadowKB);
  assert.equal(sys.update({ state, boss: boss1 }), false);
  assert.equal(sys.getStats().frameDrawCalls, 0);
  state.bossApproachActive = false;

  // Phase 2 Boss Arena -> 1 one-shot non-periodic bake including Iron Bastion hull
  const callsBeforePhase2 = renderer.getMetrics().renderCalls;
  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_COMBAT';
  boss1.root.visible = true;
  for (const item of s1) item.mesh.visible = Math.abs(item.currPos.x) >= 30;
  assert.equal(sys.update({ state, boss: boss1 }), true);
  assert.equal(renderer.getMetrics().renderCalls, callsBeforePhase2 + 2);
  assert.equal(sys.getStats().lastBakeMode, 'arena-oneshot');
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.y, 0.0);
  assert.equal(sys.update({ state, boss: boss1 }), false);
  assert.equal(sys.getStats().frameDrawCalls, 0);

  // Sector 3 upper basin -> waterfall drop continuous 3D multi-elevation shadows (no blackout) -> lower basin settled
  state.level = 3;
  state.plateauY = 14;
  state.fsm.activePhase = 1;
  state.fsm.current = 'CORRIDOR';
  s3.waterfallRig.currPos.z = -900;
  assert.equal(sys.update({ state, boss: boss1 }), true);
  assert.equal(sys.getStats().waterfallFade, 1.0);

  s3.waterfallRig.currPos.z = -260; // entering dual-tier frustum: expands bounds to [0, 14] once (no blackout)
  sys.update({ state, boss: boss1 });
  assert.equal(sys.getStats().waterfallFade, 1.0);
  const bakesAfterDualTier = renderer.getMetrics().renderCalls;
  const staticBakesAfterDualTier = sys.getStats().bakesTotal;

  s3.waterfallRig.currPos.z = -10; // mid-drop crossing 7m threshold: zero binary 7m rebake
  state.plateauY = 7.95;
  assert.equal(sys.update({ state, boss: boss1 }), false);
  state.plateauY = 6.8;
  assert.equal(sys.update({ state, boss: boss1 }), false);
  assert.equal(sys.getStats().waterfallFade, 1.0);
  assert.equal(
    renderer.getMetrics().renderCalls,
    bakesAfterDualTier,
    'zero binary 7m rebake when slot Y unchanged'
  );

  s3.waterfallRig.currPos.z = 80; // lower basin settled past corridor frustum -> tightens bounds to [0, 0]
  state.plateauY = 0;
  assert.equal(sys.update({ state, boss: boss1 }), true);
  assert.equal(sys.getStats().waterfallFade, 1.0);
  assert.equal(sys.getStats().bakesTotal, staticBakesAfterDualTier + 1);
  assert.equal(renderer.getMetrics().renderCalls, bakesAfterDualTier + (sys.getStats().heroFocusActive ? 2 : 1));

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
  assertSameRef(mockShader.uniforms.uStaticShadowMap, SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap);
  assert.equal(mockShader.uniforms.uStaticShadowMatrix, SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMatrix);
  assert.ok(mockShader.vertexShader.includes('vStaticShadowPos'));
  assert.ok(mockShader.vertexShader.includes('vStaticShadowNorm'));
  assert.ok(mockShader.fragmentShader.includes('evalStaticShadowFactor'));
  assert.ok(mockShader.fragmentShader.includes('evalDirectSunVisibility( _staticShadow )'));
  assert.ok(mockShader.fragmentShader.includes('reflectedLight.directDiffuse *= _staticShadow'));
  assert.ok(mockShader.fragmentShader.includes('reflectedLight.directSpecular *= _directSunVis'));
  assert.ok(mockShader.fragmentShader.includes('_indirectSpecShadowOcc'));
  assert.ok(mockShader.fragmentShader.includes('uStaticShadowParams.w > 0.5'));

  assertSameRef(mats.foamCollarMat.uniforms.uStaticShadowMap, SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap);
  assertSameRef(mats.foamCollarMat.uniforms.uBossShadowMap, SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMap);
  assert.ok(mats.foamCollarMat.fragmentShader.includes('evalStaticShadowFactor'));
  assert.ok(mats.foamCollarMat.fragmentShader.includes('_tapBossShadowDepth'));
});

test('Dynamic 1-DC low-poly boss shadows: S1 approach proxy, S2 Goliath horizon fade, S3 Boa underwater clamp & tail continuity', () => {
  const iGeo = buildIronBastionShadowProxyGeometry();
  const gGeo = buildGoliathShadowProxyGeometry();
  const bGeo = buildBoaShadowProxyGeometry();
  const iTris = iGeo.index.count / 3;
  const gTris = gGeo.index.count / 3;
  const bTris = bGeo.index.count / 3;
  assert.ok(iTris > 40 && iTris < 200, `expected low-poly Iron Bastion proxy, got ${iTris} tris`);
  assert.ok(gTris > 80 && gTris < 350, `expected low-poly Goliath proxy, got ${gTris} tris`);
  assert.ok(bTris >= 24 && bTris <= 64, `expected low-poly Boa segment proxy, got ${bTris} tris`);
  iGeo.dispose();
  gGeo.dispose();
  bGeo.dispose();

  assert.equal(computeBossHorizonFade(-100), 1.0);
  assert.equal(computeBossHorizonFade(-320), 0.0);
  const midFade = computeBossHorizonFade(-273);
  assert.ok(midFade > 0.3 && midFade < 0.7);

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
  sys.registerSectorCasters({
    level: 1,
    sceneryList: s1,
    extraStaticMeshes: [{ root: boss1.carrierHull, sourceVisibility: boss1.root, phase2Only: true }],
  });
  sys.registerSectorCasters({ level: 2, sceneryList: s2 });
  sys.registerSectorCasters({
    level: 3,
    sceneryList: s3,
    extraStaticMeshes: [
      {
        root: s3.bossBackdrop,
        sourceVisibility: s3.bossBackdrop,
        phase2Only: true,
        includeWhenScrolling: true,
        scrollMinZ: -265,
      },
    ],
  });

  // Anchors must respect ARENA_CLEAR_HALF_X (42m) when outer scenery exists
  const state = {
    level: 2,
    plateauY: 0,
    bossApproachActive: false,
    fsm: { activePhase: 1, current: 'CORRIDOR_PLAY' },
  };
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  const rec2 = sys.getDebugState().activeRecord;
  assert.ok(Math.abs(rec2.anchorSlot.baseX ?? rec2.anchorSlot.currPos.x) >= 42);

  // S1 BOSS_APPROACH / BOSS_REVEAL (isScrolling=true): temporary 1-DC Iron Bastion proxy active + periodic stays ON!
  state.level = 1;
  state.bossApproachActive = true;
  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_REVEAL';
  boss1.root.visible = true;
  boss1.root.position.z = -120;
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().lastBakeMode, 'periodic-355m');
  assert.equal(sys.getStats().bossShadowActive, true);
  const mergedIronGeo = buildMergedShadowGeometry(boss1.carrierHull);
  const mergedIronTris = Math.round((mergedIronGeo.index ? mergedIronGeo.index.count : 0) / 3);
  mergedIronGeo.dispose();
  assert.equal(sys.getStats().bossShadowTriangles, mergedIronTris);

  // S1 BOSS_COMBAT (isScrolling=false): keeps S1 Iron Bastion in bossPass (cached 0-DC when stationary) so waterSoftShadow keeps Boss shadow
  state.bossApproachActive = false;
  state.fsm.current = 'BOSS_COMBAT';
  boss1.root.position.z = -58;
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().lastBakeMode, 'arena-oneshot');
  assert.equal(sys.getStats().bossShadowActive, true);
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().bossShadowDrawCalls, 0);

  // S2 BOSS_APPROACH & BOSS_REVEAL -> periodic stays ON during 72m braking, then re-bakes arena-oneshot in BOSS_COMBAT!
  state.level = 2;
  state.bossApproachActive = true;
  state.fsm.activePhase = 1;
  state.fsm.current = 'BOSS_APPROACH';
  canyonBoss.root.visible = true;
  canyonBoss.root.position.z = -180;
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().lastBakeMode, 'periodic-355m');
  assert.equal(sys.getStats().bossShadowActive, true);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x, 1.0);

  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_REVEAL';
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().lastBakeMode, 'periodic-355m', 'must stay periodic during 72m BOSS_REVEAL braking');

  state.bossApproachActive = false;
  state.fsm.current = 'BOSS_COMBAT';
  canyonBoss.root.position.z = -60;
  const bakedOnCombat = sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(bakedOnCombat, true, 'must trigger fresh arena-oneshot bake once S2 arena settles');
  assert.equal(sys.getStats().lastBakeMode, 'arena-oneshot');
  let st = sys.getStats();
  assert.equal(st.bossShadowActive, true);
  assert.equal(st.bossShadowDrawCalls, 1);
  assert.equal(st.bossShadowMapSize, 512);
  const mergedGoliathGeo = buildMergedShadowGeometry(canyonBoss.hullRig);
  const mergedGoliathTris = Math.round((mergedGoliathGeo.index ? mergedGoliathGeo.index.count : 0) / 3);
  mergedGoliathGeo.dispose();
  assert.equal(st.bossShadowTriangles, mergedGoliathTris);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMap.value.isDepthTexture, true);

  // S3 BOSS_REVEAL with backdrop scrolling + submerged Boa clamp -> then S3 BOSS_COMBAT arena-oneshot
  state.level = 3;
  state.plateauY = 0;
  s3.waterfallRig.currPos.z = 80;
  state.bossApproachActive = true;
  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_REVEAL';
  s3.bossBackdrop.visible = true;
  s3.bossBackdrop.position.z = -200;
  boaBoss.root.visible = true;
  boaBoss.root.position.set(0, -40, -160); // fully submerged -> 0 shadow
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().lastBakeMode, 'periodic-355m');
  assert.equal(sys.getStats().bossShadowActive, false);

  state.bossApproachActive = false;
  state.fsm.current = 'BOSS_COMBAT';
  s3.bossBackdrop.position.z = -148;
  boaBoss.root.position.set(0, 6, -60);
  const s3Baked = sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(s3Baked, true);
  assert.equal(sys.getStats().lastBakeMode, 'arena-oneshot');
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

  // resetState cleanly clears scroll & boss pass
  sys.resetState();
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowScrollZ.value, 0.0);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x, 0.0);

  // Disabling static shadows deactivates boss pass & frees boss RT
  settings.staticShadowMode = 0;
  sys.syncSettings(settings);
  sys.update({ state, boss: boss1, canyonBoss, boaBoss });
  assert.equal(sys.getStats().bossShadowActive, false);
  assert.equal(sys.getDebugState().boss.renderTarget, null);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x, 0.0);

  sys.dispose();
});

test('R9 bossShadows: caches depth pass when S2 Goliath is stationary and invalidates on transform change', () => {
  const textures = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(textures);
  const goliath = createCanyonGoliathBoss(mats);
  goliath.root.visible = true;
  goliath.root.position.set(0, 12, -85);
  goliath.root.updateMatrixWorld(true);

  let renderCalls = 0;
  const mockRenderer = {
    autoClear: true,
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    clear: () => {},
    render: () => {
      renderCalls++;
    },
  };
  const uniforms = {
    uBossShadowMap: { value: null },
    uBossShadowMatrix: { value: new THREE.Matrix4() },
    uBossShadowTexelSize: { value: new THREE.Vector2() },
    uBossShadowParams: { value: new THREE.Vector3() },
  };
  const pass = createBossShadowPass({
    renderer: mockRenderer,
    depthMat: new THREE.MeshDepthMaterial(),
    basis: buildCorridorLightBasis(computeShadowSunDirection()),
    fallbackTex: new THREE.DataTexture(new Uint8Array(4), 1, 1),
    uniforms,
    createRenderTarget: (w, h) => new THREE.WebGLRenderTarget(w, h),
  });

  const first = pass.update({ enabled: true, mapSize: 512, level: 2, isScrolling: false, canyonBoss: goliath });
  assert.equal(first.active, true);
  assert.equal(first.cached, false);
  assert.equal(first.drawCalls, 1);
  assert.equal(renderCalls, 1);

  const second = pass.update({ enabled: true, mapSize: 512, level: 2, isScrolling: false, canyonBoss: goliath });
  assert.equal(second.active, true);
  assert.equal(second.cached, true);
  assert.equal(second.drawCalls, 0);
  assert.equal(renderCalls, 1, 'stationary Goliath must reuse cached depth RT');

  goliath.root.position.x = 6.0;
  goliath.root.updateMatrixWorld(true);
  const moved = pass.update({ enabled: true, mapSize: 512, level: 2, isScrolling: false, canyonBoss: goliath });
  assert.equal(moved.cached, false);
  assert.equal(moved.drawCalls, 1);
  assert.equal(renderCalls, 2, 'moving Goliath must invalidate depth cache');

  pass.dispose();
});

test('R2 HW PCF 2x2: sampler2DShadow shader contract, DepthTexture fallbackTex, and depth-only FBO + RedFormat fallback', () => {
  assert.match(STATIC_SHADOW_FRAG_PARS, /uniform sampler2DShadow uStaticShadowMap;/);
  assert.match(STATIC_SHADOW_FRAG_PARS, /uniform sampler2DShadow uBossShadowMap;/);
  assert.match(STATIC_SHADOW_FRAG_PARS, /texture\(uStaticShadowMap, vec3\(uv, cmp\)\)/);
  assert.match(STATIC_SHADOW_FRAG_PARS, /texture\(uBossShadowMap, vec3\(uv, cmp\)\)/);

  const makeWebgl2Mock = (complete, { exposeWebglTex = true, rboComplete = true } = {}) => {
    const props = new WeakMap();
    const listeners = new Map();
    let [createdFbos, deletedFbos, createdRbos, deletedRbos, clearDepthCalls, drawNoneCalls, attachedFbo] = [
      0,
      0,
      0,
      0,
      0,
      0,
      null,
    ];
    let [scissorOn, depthMask, hasColorRbo] = [true, false, false];
    const gl = {
      FRAMEBUFFER: 0x8d40,
      FRAMEBUFFER_BINDING: 0x8ca6,
      RENDERBUFFER: 0x8d41,
      COLOR_ATTACHMENT0: 0x8ce0,
      DEPTH_ATTACHMENT: 0x8d00,
      TEXTURE_2D: 0x0de1,
      R8: 0x8229,
      NONE: 0,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      SCISSOR_TEST: 0x0c11,
      DEPTH_WRITEMASK: 0x0b72,
      DEPTH: 0x1801,
      getParameter: (p) => (p === 0x8ca6 ? null : p === 0x0b72 ? depthMask : 0),
      isEnabled: (cap) => cap === 0x0c11 && scissorOn,
      disable: (cap) => {
        if (cap === 0x0c11) scissorOn = false;
      },
      enable: (cap) => {
        if (cap === 0x0c11) scissorOn = true;
      },
      depthMask: (v) => {
        depthMask = Boolean(v);
      },
      createFramebuffer: () => ({ id: ++createdFbos }),
      deleteFramebuffer: () => {
        deletedFbos++;
      },
      createRenderbuffer: () => ({ id: ++createdRbos }),
      deleteRenderbuffer: () => {
        deletedRbos++;
      },
      bindRenderbuffer: () => {},
      renderbufferStorage: () => {},
      framebufferRenderbuffer: () => {
        hasColorRbo = true;
      },
      bindFramebuffer: (_t, f) => {
        if (!f) hasColorRbo = false;
      },
      framebufferTexture2D: () => {},
      drawBuffers: (bufs) => {
        if (bufs.length === 1 && bufs[0] === 0) drawNoneCalls++;
      },
      readBuffer: () => {},
      checkFramebufferStatus: () => (hasColorRbo ? (rboComplete ? 0x8cd5 : 0x8cd6) : complete ? 0x8cd5 : 0x8cd6),
      clearBufferfv: (buf) => {
        if (buf === 0x1801) clearDepthCalls++;
      },
    };
    const renderer = {
      ...makeMockRenderer(),
      domElement: {
        addEventListener: (ev, fn) => listeners.set(ev, fn),
        removeEventListener: (ev) => listeners.delete(ev),
      },
      getContext: () => gl,
      properties: {
        get: (o) => {
          if (!props.has(o)) props.set(o, {});
          return props.get(o);
        },
        remove: (o) => props.delete(o),
      },
      initTexture: (tex) => {
        const p = renderer.properties.get(tex);
        if (exposeWebglTex) p.__webglTexture = { id: tex.uuid };
      },
      setRenderTargetFramebuffer: (_rt, fbo) => {
        attachedFbo = fbo;
      },
    };
    return {
      renderer,
      fireContextRestored: () => listeners.get('webglcontextrestored')?.(),
      getCounters: () => ({
        createdFbos,
        deletedFbos,
        createdRbos,
        deletedRbos,
        clearDepthCalls,
        drawNoneCalls,
        attachedFbo,
        scissorOn,
        depthMask,
      }),
    };
  };

  // Complete depth-only WebGL2 FBO path + webglcontextrestored rebuild
  const okMock = makeWebgl2Mock(true);
  const sysOk = createStaticShadowSystem(okMock.renderer, { preset: 'HIGH', staticShadowMode: 2 });
  const rtOk = sysOk.getDebugState().renderTarget;
  assert.equal(rtOk.textures.length, 0, 'depth-only RT must allocate 0 color textures');
  assert.equal(rtOk.texture, undefined);
  assert.equal(rtOk.depthTexture.compareFunction, THREE.LessEqualCompare);
  assert.equal(rtOk.depthTexture.minFilter, THREE.LinearFilter);
  assert.equal(rtOk.depthTexture.magFilter, THREE.LinearFilter);
  assert.ok(
    okMock.getCounters().attachedFbo,
    'custom depth-only FBO must be attached via setRenderTargetFramebuffer'
  );
  assert.ok(okMock.getCounters().drawNoneCalls >= 2 && okMock.getCounters().clearDepthCalls >= 2);
  assert.equal(okMock.getCounters().scissorOn, true, 'GL scissor state must be restored');
  assert.equal(okMock.getCounters().depthMask, false, 'GL depthMask state must be restored');

  const fboBeforeRestore = okMock.getCounters().attachedFbo;
  okMock.fireContextRestored();
  assert.notEqual(
    okMock.getCounters().attachedFbo,
    fboBeforeRestore,
    'webglcontextrestored must rebuild depth-only FBO'
  );

  // Tuning override reflects in stats.pcf; disabled state binds 1x1 DepthTexture fallbackTex
  sysOk.setTuning({ pcf: 1 });
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.z, 1);
  assert.equal(sysOk.getStats().pcf, 1);
  sysOk.resetTuning();
  assert.equal(sysOk.getStats().pcf, 2);
  sysOk.syncSettings({ preset: 'HIGH', staticShadowMode: 0 });
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap.value.isDepthTexture, true);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap.value.compareFunction, THREE.LessEqualCompare);
  sysOk.dispose();
  assert.equal(
    okMock.getCounters().deletedFbos,
    okMock.getCounters().createdFbos,
    'all created FBOs must be deleted'
  );

  // Incomplete depth-only FBO falls back to RedFormat RT and clears 1x1 fallbackTex via dummy RBO
  const badMock = makeWebgl2Mock(false);
  const sysBad = createStaticShadowSystem(badMock.renderer, { preset: 'MOBILE', staticShadowMode: 2 });
  const rtBad = sysBad.getDebugState().renderTarget;
  assert.equal(rtBad.texture?.format, THREE.RedFormat);
  assert.equal(rtBad.depthTexture.compareFunction, THREE.LessEqualCompare);
  assert.equal(badMock.getCounters().clearDepthCalls, 1, 'fallbackTex must still be cleared to 1.0 via dummy RBO');
  assert.equal(badMock.getCounters().deletedRbos, badMock.getCounters().createdRbos);
  sysBad.dispose();
  assert.equal(badMock.getCounters().deletedFbos, badMock.getCounters().createdFbos);

  // Missing internal __webglTexture key degrades cleanly to RedFormat fallback
  const noTexMock = makeWebgl2Mock(true, { exposeWebglTex: false });
  const sysNoTex = createStaticShadowSystem(noTexMock.renderer, { preset: 'MOBILE', staticShadowMode: 2 });
  assert.equal(sysNoTex.getDebugState().renderTarget.texture?.format, THREE.RedFormat);
  sysNoTex.dispose();
});

test('Shadow consistency: flipped S1 oil rigs apply partMats in shadow/reflection passes & Shadow Mask beats AO Debug', () => {
  const mats = createMaterialLibrary();
  const s1 = spawnCorridorScenery(new THREE.Group(), mats);
  const mockRend = {
    getRenderTarget: () => null,
    setRenderTarget() {},
    clear() {},
    render() {},
    autoClear: true,
    getScissorTest: () => false,
    setScissorTest() {},
  };

  // 1) Static shadows must multiply slot.partMats[0] so flipped odd Oil Rigs (idx=1,3) match rendered 180° orientation
  const sys = createStaticShadowSystem(mockRend, { preset: 'HIGH', staticShadowMode: 2 });
  sys.registerSectorCasters({ level: 1, sceneryList: s1 });
  sys.update({ state: { level: 1, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR_PLAY' } } });
  const rigBatch = sys.getDebugState().activeRecord.batches[0];
  const m = new THREE.Matrix4();
  const xBasisBySlot = [];
  for (let i = 0; i < 4; i++) {
    rigBatch.inst.getMatrixAt(i, m);
    xBasisBySlot.push(Math.sign(m.elements[0]));
  }
  assert.deepEqual(
    xBasisBySlot,
    [1, -1, 1, -1],
    'S1 oil rig shadow instances must match variant 0/1/2/3 partMats 180° flip'
  );
  sys.dispose();

  // 2) Planar water reflections must also apply slot.partMats[0] on odd S1 Oil Rigs
  const refl = createWaterReflectionSystem({
    renderer: mockRend,
    settings: { preset: 'HIGH', waterReflectionMode: 2 },
  });
  refl.registerSectorProxies({ level: 1, sceneryList: s1 });
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 400);
  cam.position.set(0, 6, 10);
  cam.lookAt(0, 5, -60);
  cam.updateMatrixWorld(true);
  refl.update({
    camera: cam,
    state: { level: 1, simTime: 0.1, fsm: { activePhase: 1, current: 'CORRIDOR_PLAY' } },
    waterY: 0,
  });
  const reflRigInst = refl.getDebugState().reflectionScene.children.find((c) => c.isInstancedMesh && c.count >= 4);
  assert.ok(reflRigInst, 'reflection scene must contain instanced oil rig proxy');
  const reflFlipSigns = [];
  for (let i = 0; i < 4; i++) {
    reflRigInst.getMatrixAt(i, m);
    reflFlipSigns.push(Math.sign(m.elements[0]));
  }
  assert.deepEqual(reflFlipSigns, [1, -1, 1, -1], 'S1 oil rig reflection proxies must match partMats 180° flip');
  refl.dispose();

  // 3) PBR AO_OPAQUE_FRAG: Shadow Mask / Lixel 1:1 takes precedence over uAoDebug and includes _geoSunVis terminator
  const mockShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <metalnessmap_fragment>\n#include <lights_physical_fragment>\n#include <aomap_fragment>\n#include <opaque_fragment>',
  };
  mats.oilRigMat.onBeforeCompile(mockShader, mockRend);
  const idxShadowDbg = mockShader.fragmentShader.indexOf('uStaticShadowParams.w > 0.5');
  const idxAoDbg = mockShader.fragmentShader.indexOf(
    'else if(uAoDebug>0.5){outgoingLight=vec3(ambientOcclusion);}'
  );
  assert.ok(idxShadowDbg > 0 && idxAoDbg > idxShadowDbg, 'Shadow Mask debug must take precedence over uAoDebug');
  assert.ok(
    mockShader.fragmentShader.includes('min(_staticShadow,mix(1.0-uStaticShadowParams.x,1.0,_geoSunVis))'),
    'Shadow Mask must include _geoSunVis terminator so backfaces do not glow white'
  );

  // 4) Water penetration shaders obey Shadow Mask / Lixel 1:1 debug mode
  const wpScene = new THREE.Scene();
  const wp = createWaterPenetrationSystem(wpScene, {});
  const wpMats = [];
  wpScene.traverse((o) => {
    if (o.isMesh && o.material?.isShaderMaterial) wpMats.push(o.material);
  });
  assert.ok(wpMats.length >= 2, 'water penetration must expose submerged + rooster-tail shader materials');
  for (const mat of wpMats) {
    assert.ok(
      mat.fragmentShader.includes('evalStaticShadowDebugColor'),
      'water penetration shader must support Shadow Mask debug color'
    );
  }
  wp.dispose();

  // 5) World-space bias scales inversely with shadowCamera.far (prevents 350m corridor peter-panning) & widens on DEPTH16
  const sysHigh = createStaticShadowSystem(mockRend, { preset: 'HIGH', staticShadowMode: 2 });
  sysHigh.registerSectorCasters({ level: 1, sceneryList: s1 });
  sysHigh.update({ state: { level: 1, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR_PLAY' } } });
  const tHigh = sysHigh.getTuning();
  assert.ok(tHigh.normalOffset >= 0.08 && tHigh.normalOffset <= 0.24, 'HIGH normalOffset must stay tight');
  assert.ok(
    tHigh.depthBias >= 0.00022 && tHigh.depthBias <= 0.0005,
    'HIGH corridor depthBias must stay world-scaled'
  );
  sysHigh.dispose();

  const sysMob = createStaticShadowSystem(mockRend, { preset: 'MOBILE', staticShadowMode: 1 });
  sysMob.registerSectorCasters({ level: 1, sceneryList: s1 });
  sysMob.update({ state: { level: 1, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR_PLAY' } } });
  const tMob = sysMob.getTuning();
  assert.ok(tMob.depthBias > tHigh.depthBias, 'MOBILE DEPTH16 must apply larger depthBias than DEPTH24');
  assert.ok(tMob.normalOffset > tHigh.normalOffset, 'MOBILE 512x1024 must scale normalOffset with coarser texels');
  sysMob.dispose();
});

test('Hero Focus 1-Slot: S1/S2/S3 activation, 0-DC cruise, smooth switch fade, toggle & Phase 2 handoff', () => {
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0 });
  const propsGroup = new THREE.Group();
  const s1 = spawnCorridorScenery(propsGroup, mats);
  const s2 = spawnCanyonScenery(propsGroup, mats);
  const s3 = spawnJungleScenery(propsGroup, mats);
  const boss1 = createIronBastionBoss(mats);

  const renderer = makeMockRenderer();
  const settings = { preset: 'HIGH', staticShadowMode: 2, heroFocusShadow: true };
  const sys = createStaticShadowSystem(renderer, settings);
  sys.registerSectorCasters({ level: 1, sceneryList: s1 });
  sys.registerSectorCasters({ level: 2, sceneryList: s2 });
  sys.registerSectorCasters({ level: 3, sceneryList: s3 });

  const mkCam = (x, z) => ({
    position: new THREE.Vector3(x, 12, z + 32),
    getWorldDirection: (out) => out.set(0, 0, -1),
  });
  const s1Heroes = s1.filter((it) => HERO_FOCUS_KINDS.has(it.kind) && it.currPos.z > -260 && it.currPos.z < 10);
  assert.ok(s1Heroes.length >= 2, 'need >= 2 S1 heroes in focus window');
  const [hA, hB] = [
    s1Heroes[0],
    s1Heroes.find(
      (it) => Math.hypot(it.currPos.x - s1Heroes[0].currPos.x, it.currPos.z - s1Heroes[0].currPos.z) > 35
    ),
  ];
  assert.ok(hB, 'need 2 distinct S1 heroes');

  // 1) S1 activation + 0-DC cruise
  const state = { level: 1, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR' } };
  sys.update({ state, boss: boss1, camera: mkCam(hA.currPos.x, hA.currPos.z) });
  assert.equal(sys.getStats().heroFocusActive, true);
  assert.equal(sys.getStats().bossShadowActive, false);
  assert.ok(HERO_FOCUS_KINDS.has(sys.getStats().heroFocusKind));
  assert.ok(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x < 0);

  const callsBeforeCruise = renderer.getMetrics().renderCalls;
  const probePt = new THREE.Vector3(hA.currPos.x, 0, hA.currPos.z);
  const ndcBefore = probePt.clone().applyMatrix4(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMatrix.value);
  for (const it of s1) {
    it.prevPos.z += 4;
    it.currPos.z += 4;
    it.mesh.position.z = it.currPos.z;
  }
  sys.update({ state, boss: boss1, camera: mkCam(hA.currPos.x, hA.currPos.z) });
  assert.equal(renderer.getMetrics().renderCalls, callsBeforeCruise, 'cruise must incur 0 new bakes');
  // Z-translation invariant: shifting world point by +4m Z projects to exact same NDC as before scroll
  const ndcAfter = new THREE.Vector3(hA.currPos.x, 0, hA.currPos.z).applyMatrix4(
    SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMatrix.value
  );
  assert.ok(ndcAfter.distanceTo(ndcBefore) < 1e-5, 'uBossShadowMatrix must track Z scroll exactly');

  // 2) Switch to distinct S1 hero -> 1 re-bake + temporal fade-in + forceBake snap
  sys.update({ state, boss: boss1, camera: mkCam(hB.currPos.x, hB.currPos.z) });
  assert.equal(renderer.getMetrics().renderCalls, callsBeforeCruise + 1, 'hero switch triggers 1-shot bake');
  const fadeStart = sys.getStats().heroFocusFade;
  assert.ok(fadeStart > 0 && fadeStart < 0.5, `expected soft fade-in on switch, got ${fadeStart}`);
  for (let i = 0; i < 40; i++) sys.update({ state, boss: boss1, camera: mkCam(hB.currPos.x, hB.currPos.z) });
  assert.ok(sys.getStats().heroFocusFade > fadeStart, 'fade must ramp up over frames');
  sys.update({ state, boss: boss1, camera: mkCam(hA.currPos.x, hA.currPos.z), forceBake: true });
  assert.ok(sys.getStats().heroFocusFade > 0.9, 'forceBake snaps switch blend to 1');

  // 3) S2 (bridge) & S3 (carbet/junglearch) activation (hard assertions)
  const s2Hero = s2.find((it) => HERO_FOCUS_KINDS.has(it.kind) && it.currPos.z > -260 && it.currPos.z < 10);
  assert.ok(s2Hero, 'expected at least 1 S2 bridge hero in focus window');
  state.level = 2;
  sys.update({ state, camera: mkCam(s2Hero.currPos.x, s2Hero.currPos.z) });
  assert.equal(sys.getStats().heroFocusActive, true);
  assert.equal(sys.getStats().heroFocusKind, 'bridge');

  const s3Hero = s3.find((it) => HERO_FOCUS_KINDS.has(it.kind) && it.currPos.z > -260 && it.currPos.z < 10);
  assert.ok(s3Hero, 'expected at least 1 S3 hero in focus window');
  state.level = 3;
  sys.update({ state, camera: mkCam(s3Hero.currPos.x, s3Hero.currPos.z) });
  assert.equal(sys.getStats().heroFocusActive, true);
  assert.ok(HERO_FOCUS_KINDS.has(sys.getStats().heroFocusKind));

  // 4) Smooth 0.15s fade-out on Phase 1 -> Phase 2 (BOSS_APPROACH) when Boss shadow not yet active
  state.level = 1;
  sys.update({ state, boss: boss1, camera: mkCam(hA.currPos.x, hA.currPos.z), forceBake: true });
  const preFade = sys.getStats().heroFocusFade;
  assert.ok(preFade > 0.9);
  state.fsm.activePhase = 2;
  state.bossApproachActive = true;
  sys.update({ state, boss: boss1, camera: mkCam(hA.currPos.x, hA.currPos.z) });
  assert.ok(sys.getStats().heroFocusFade < preFade, 'BOSS_APPROACH must start smooth fade-out');
  for (let i = 0; i < 30; i++) sys.update({ state, boss: boss1, camera: mkCam(hA.currPos.x, hA.currPos.z) });
  assert.equal(sys.getStats().heroFocusActive, false);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x, 0);

  // 5) Toggle heroFocusShadow=false deactivates immediately
  state.fsm.activePhase = 1;
  state.bossApproachActive = false;
  sys.update({ state, boss: boss1, camera: mkCam(hA.currPos.x, hA.currPos.z), forceBake: true });
  assert.equal(sys.getStats().heroFocusActive, true);
  settings.heroFocusShadow = false;
  sys.update({ state, boss: boss1, camera: mkCam(hA.currPos.x, hA.currPos.z) });
  assert.equal(sys.getStats().heroFocusActive, false);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x, 0);

  sys.dispose();
});

test('StaticShadows transition hardening: remote boss approach handoff, reveal bucket coarsening, S3 waterfall fade & resetState', () => {
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0 });
  const propsGroup = new THREE.Group();
  const s1 = spawnCorridorScenery(propsGroup, mats);
  const s3 = spawnJungleScenery(propsGroup, mats);
  const boss1 = createIronBastionBoss(mats);

  const renderer = makeMockRenderer();
  const settings = { preset: 'HIGH', staticShadowMode: 2, heroFocusShadow: true };
  const sys = createStaticShadowSystem(renderer, settings);
  sys.registerSectorCasters({ level: 1, sceneryList: s1 });
  sys.registerSectorCasters({ level: 3, sceneryList: s3 });

  const camera = {
    position: new THREE.Vector3(0, 12, 32),
    getWorldDirection: (out) => out.set(0, 0, -1),
  };

  // 1) Hero Focus -> Boss handoff when boss is far away (z = -400, horizon fade <= 0.005)
  const state = { level: 1, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR' } };
  sys.update({ state, boss: boss1, camera, forceBake: true });
  assert.equal(sys.getStats().heroFocusActive, true);

  state.fsm.activePhase = 2;
  state.bossApproachActive = true;
  boss1.root.position.z = -400;
  boss1.root.visible = true;
  const initBossX = SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x;
  assert.ok(initBossX < 0);

  sys.update({ state, boss: boss1, camera });
  assert.equal(sys.getStats().heroFocusActive, true);
  const fadeStep1 = SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x;
  assert.ok(fadeStep1 < 0 && fadeStep1 > -1, 'should smoothly fade, not hard-cut to 0');

  for (let i = 0; i < 20; i++) sys.update({ state, boss: boss1, camera });
  assert.ok(SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowParams.value.x > initBossX);

  // 2) BOSS_REVEAL cleared bucket coarsening: incrementing approachCleared 1..7 one-by-one triggers at most 1 rebake
  state.fsm.current = 'BOSS_REVEAL';
  const bakesBefore = sys.getStats().bakesTotal;
  for (let i = 0; i < 7; i++) {
    if (s1[i]) s1[i].approachCleared = true;
    sys.update({ state, boss: boss1, camera });
  }
  assert.ok(sys.getStats().bakesTotal - bakesBefore <= 1, 'at most 1 rebake for 1..7 cleared items');

  // 3) S3 waterfall multi-elevation 3D continuity: flipping slots to y=0 triggers bucketed re-bake with waterfallFade === 1
  state.level = 3;
  state.fsm.activePhase = 1;
  state.fsm.current = 'CORRIDOR';
  s3.waterfallRig.currPos.z = 24;
  state.plateauY = 0;
  sys.update({ state, boss: boss1, camera });
  assert.equal(sys.getStats().waterfallFade, 1.0);
  const bakesBeforeLower = sys.getStats().bakesTotal;
  for (let i = 0; i < 6; i++) {
    if (s3[i]?.currPos && s3[i].kind !== 'waterfall') s3[i].currPos.y = 0;
  }
  sys.update({ state, boss: boss1, camera });
  assert.ok(sys.getStats().bakesTotal > bakesBeforeLower, 'mixed-elevation S3 slots trigger 3D re-bake');

  // 4) resetState clears deferredBakeFrames, zeroes uStaticShadowParams.x and scrollDeltaZ
  sys.setDeferredBake(3);
  sys.resetState();
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.x, 0);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowScrollZ.value, 0);
  const bakesBeforeResetUpdate = sys.getStats().bakesTotal;
  state.level = 1;
  sys.update({ state, boss: boss1, camera });
  assert.ok(
    sys.getStats().bakesTotal > bakesBeforeResetUpdate,
    'immediate bake allowed after resetState without forceBake'
  );

  // 5) Water soft shadows stay on P1 during BOSS_APPROACH, switch to P2 at phase 2, and pause during S3 drop
  state.level = 1;
  state.fsm.activePhase = 1;
  state.fsm.current = 'BOSS_APPROACH';
  state.bossApproachActive = true;
  state.plateauY = 0;
  sys.update({ state, boss: boss1, camera, forceBake: true });
  assert.equal(
    sys.getStats().waterSoftShadow.desiredPhase,
    1,
    'BOSS_APPROACH keeps P1 water shadows while rigs visible'
  );
  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_REVEAL';
  state.bossApproachActive = false;
  sys.update({ state, boss: boss1, camera, forceBake: true });
  assert.equal(
    sys.getStats().waterSoftShadow.desiredPhase,
    2,
    'BOSS_REVEAL (phase 2) transitions to P2 water shadows'
  );
  state.level = 3;
  state.fsm.activePhase = 1;
  state.fsm.current = 'CORRIDOR';
  state.plateauY = 7.0;
  sys.update({ state, boss: boss1, camera, forceBake: true });
  assert.equal(sys.getStats().waterSoftShadow.enabled, true, 'S3 drop keeps water texture loaded (zero reload)');
  assert.equal(sys.getStats().waterSoftShadow.weight, 0, 'S3 mid-drop blends smoothly to 3D Static SM (weight=0)');
  state.plateauY = 1.1;
  sys.update({ state, boss: boss1, camera, forceBake: true });
  assert.ok(
    sys.getStats().waterSoftShadow.weight > 0.4 && sys.getStats().waterSoftShadow.weight < 0.6,
    'S3 lower ramp blends continuously (weight ~0.5 at plateauY=1.1)'
  );
  state.plateauY = 0;
  sys.update({ state, boss: boss1, camera, forceBake: true });
  assert.equal(sys.getStats().waterSoftShadow.weight, 1, 'S3 water shadow restores full weight=1 on lower basin');

  // 6) Mecha-Boa worst-case thrash pose: 100% of head + 10 segments stay strictly inside [0, 1] shadow UV
  const boaRoot = new THREE.Group();
  const headGroup = new THREE.Group();
  headGroup.position.set(18, 16, -92);
  headGroup.rotation.set(0.4, -0.7, 0.3);
  boaRoot.add(headGroup);
  const spineSegments = [];
  for (let i = 0; i < 10; i++) {
    const segGroup = new THREE.Group();
    const angle = i * 0.7;
    segGroup.position.set(Math.sin(angle) * 22, 2 + Math.abs(Math.cos(angle)) * 15, -96 - i * 4.2);
    segGroup.rotation.set(0.5 * Math.sin(angle), 1.2 * Math.cos(angle), 0.3);
    boaRoot.add(segGroup);
    spineSegments.push({ group: segGroup, girth: 0.9 - i * 0.04 });
  }
  const boaBoss = { root: boaRoot, headGroup, spineSegments };
  state.level = 3;
  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_COMBAT';
  state.plateauY = 0;
  sys.update({ state, boaBoss, camera, forceBake: true });
  assert.equal(sys.getStats().bossShadowActive, true, 'Mecha-Boa shadow active in worst-case thrash');
  const m = SHARED_STATIC_SHADOW_UNIFORMS.uBossShadowMatrix.value;
  const pts = [headGroup, ...spineSegments.map((s) => s.group)];
  for (const node of pts) {
    const p = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld).applyMatrix4(m);
    const u = p.x * 0.5 + 0.5;
    const v = p.y * 0.5 + 0.5;
    assert.ok(
      u >= 0 && u <= 1 && v >= 0 && v <= 1,
      `Boa segment UV (${u.toFixed(3)}, ${v.toFixed(3)}) inside [0,1]`
    );
  }

  sys.dispose();
});

test('Bug #4: v2Rail disables corridor staticShadows in ALL phases, keeping bossPass active during BOSS_APPROACH (phase 1) and Phase 2', () => {
  const propsGroup = new THREE.Group();
  const mats = createMaterialLibrary(buildTextures());
  const s2 = spawnCorridorScenery(propsGroup, mats);
  const boss1 = createIronBastionBoss(mats);
  boss1.root.position.set(0, 8, -110);
  boss1.root.visible = true;

  const renderer = makeMockRenderer();
  const sys = createStaticShadowSystem(renderer, { preset: 'HIGH', staticShadowMode: 2 });
  sys.registerSectorCasters({ level: 1, sceneryList: s2 });
  const camera = { position: new THREE.Vector3(0, 12, 32), getWorldDirection: (out) => out.set(0, 0, -1) };

  const state = {
    level: 1,
    plateauY: 0,
    bossApproachActive: false,
    v2Rail: { spline: {} },
    fsm: { activePhase: 1, current: 'CORRIDOR' },
  };
  assert.equal(sys.update({ state, boss: boss1, camera, forceBake: true }), false);
  assert.equal(sys.getStats().bossShadowActive, false);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.x, 0);

  // Real FSM state during BOSS_APPROACH: activePhase stays 1 while bossApproachActive is true
  state.fsm.activePhase = 1;
  state.fsm.current = 'BOSS_APPROACH';
  state.bossApproachActive = true;
  assert.equal(sys.update({ state, boss: boss1, camera, forceBake: true }), false, 'must NOT bake corridor');
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.x, 0, 'corridor static shadow stays off');
  assert.equal(sys.getStats().bossShadowActive, true, 'bossPass must stay active during v2 BOSS_APPROACH');

  // Phase 2 combat with v2Rail still present: bossPass active, corridor bake still disabled
  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_COMBAT';
  state.bossApproachActive = false;
  assert.equal(sys.update({ state, boss: boss1, camera, forceBake: true }), false, 'must NOT bake corridor');
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.x, 0);
  assert.equal(sys.getStats().bossShadowActive, true);
  sys.dispose();
});
