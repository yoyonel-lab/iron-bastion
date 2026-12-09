import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { SHADOW_POLICY_MATRIX, SHADOW_POLICY_BY_ID, isOpaqueCasterMaterial } from '../src/core/shadowPolicy.js';
import { buildTextures } from '../src/graphics/textures.js';
import {
  createMaterialLibrary,
  SPECULAR_OCCLUSION_SPEC,
  evalShadowIndirectSpecularFactor,
} from '../src/graphics/materials.js';
import { createEnvironment } from '../src/graphics/environment.js';
import { createWaterVfx } from '../src/graphics/waterVfx.js';
import { createContactAoSystem } from '../src/graphics/contactAo.js';
import {
  createStaticShadowSystem,
  SHARED_STATIC_SHADOW_UNIFORMS,
  STATIC_SHADOW_FRAG_PARS,
  STATIC_SHADOW_SPEC,
  evalDirectSunVisibility,
} from '../src/graphics/staticShadows.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { spawnCorridorScenery, createSpeedLines } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';

createDomMock();

function makeMockRenderer() {
  return {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    autoClear: true,
    toneMapping: 0,
    outputColorSpace: THREE.SRGBColorSpace,
    xr: { enabled: false },
    shadowMap: { enabled: false },
    capabilities: { isWebGL2: true, getMaxAnisotropy: () => 8 },
    getRenderTarget: () => null,
    setRenderTarget() {},
    clear() {},
    render() {},
    compile() {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getClearColor: (c) => c,
    getClearAlpha: () => 1,
    setClearColor() {},
    setClearAlpha() {},
    getViewport: (v) => v,
    setViewport() {},
    getScissor: (v) => v,
    setScissor() {},
    getScissorTest: () => false,
    setScissorTest() {},
    getDrawingBufferSize: (v) => v.set(1280, 720),
    getSize: (v) => v.set(1280, 720),
  };
}

function materialReceivesShadow(mat, mockRend) {
  if (!mat) return false;
  if (mat.isShaderMaterial) {
    return Boolean(
      (mat.fragmentShader || '').includes('evalStaticShadowFactor') &&
      mat.uniforms?.uStaticShadowMap === SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowMap
    );
  }
  if (!Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile')) return false;
  const shader = {
    uniforms: {},
    vertexShader:
      '#include <common>\n#include <begin_vertex>\n#include <uv_vertex>\n#include <fog_vertex>\n#include <project_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n#include <aomap_fragment>\n#include <opaque_fragment>\n#include <fog_fragment>',
  };
  mat.onBeforeCompile(shader, mockRend);
  return shader.fragmentShader.includes('evalStaticShadowFactor');
}

function collectMeshMats(root) {
  const out = [];
  root?.traverse?.((obj) => {
    if (!obj.isMesh && !obj.isLine && !obj.isLineSegments && !obj.isPoints && !obj.isSprite) return;
    const ms = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of ms) if (m) out.push({ obj, mat: m });
  });
  return out;
}

function assertOpaqueAndEmissivePolicy(root, mockRend, hullPolicy, fxPolicy) {
  for (const { mat } of collectMeshMats(root)) {
    if (mat.isMeshStandardMaterial && !mat.transparent) {
      assert.equal(materialReceivesShadow(mat, mockRend), hullPolicy.receiveShadow);
    } else if (mat.isMeshBasicMaterial) {
      assert.equal(materialReceivesShadow(mat, mockRend), fxPolicy.receiveShadow);
    }
  }
}

function assertNonShadowedVfxAndEnv({ arenas, speedLines, contactAo, env, mockRend }) {
  for (const variant of Object.values(arenas.boltVariants)) {
    assert.equal(materialReceivesShadow(variant.mat, mockRend), SHADOW_POLICY_BY_ID.projectiles.receiveShadow);
    assert.equal(isOpaqueCasterMaterial(variant.inst), false);
  }
  for (const fb of arenas.fbInsts) {
    assert.equal(materialReceivesShadow(fb.material, mockRend), SHADOW_POLICY_BY_ID.fireballs.receiveShadow);
  }
  assert.equal(materialReceivesShadow(speedLines.mat, mockRend), SHADOW_POLICY_BY_ID.speed_lines.receiveShadow);
  assert.equal(
    materialReceivesShadow(contactAo.mesh.material, mockRend),
    SHADOW_POLICY_BY_ID.speed_lines.receiveShadow
  );
  assert.equal(
    materialReceivesShadow(env.skyDome.material, mockRend),
    SHADOW_POLICY_BY_ID.sky_and_vista.receiveShadow
  );
  for (const ring of env.vistaRings) {
    for (const { mat } of collectMeshMats(ring)) {
      assert.equal(materialReceivesShadow(mat, mockRend), SHADOW_POLICY_BY_ID.sky_and_vista.receiveShadow);
    }
  }
  assert.equal(materialReceivesShadow(env.oceanMat, mockRend), SHADOW_POLICY_BY_ID.ocean_surface.receiveShadow);
}

test('isOpaqueCasterMaterial enforces material filters and explicit userData.shadowCaster === false override', () => {
  const stdMat = new THREE.MeshStandardMaterial();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), stdMat);
  assert.equal(isOpaqueCasterMaterial(mesh), true);
  assert.equal(isOpaqueCasterMaterial(null), false);

  mesh.userData.shadowCaster = false;
  assert.equal(isOpaqueCasterMaterial(mesh), false);
  mesh.userData.shadowCaster = undefined;

  stdMat.userData.shadowCaster = false;
  assert.equal(isOpaqueCasterMaterial(mesh), false);
  stdMat.userData.shadowCaster = undefined;

  assert.equal(isOpaqueCasterMaterial(mesh, new Set([stdMat])), false);
  assert.equal(
    isOpaqueCasterMaterial(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())),
    false
  );
  assert.equal(
    isOpaqueCasterMaterial(
      new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ transparent: true }))
    ),
    false
  );
  mesh.geometry.dispose();
  stdMat.dispose();
});

test('Shadow Policy SSOT Lock: live scene entities, VFX, and scenery match SHADOW_POLICY_MATRIX 1-to-1', () => {
  assert.ok(SHADOW_POLICY_MATRIX.length >= 20);
  const mockRend = makeMockRenderer();
  const scene = new THREE.Scene();
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0.016 });
  const env = createEnvironment(scene, mockRend, textures, mats);
  const waterVfx = createWaterVfx(scene, textures);
  const contactAo = createContactAoSystem(scene, textures.contactAoMap, { aoMode: 2, aoIntensity: 1.0 });
  const arwing = createArwingRig(textures);
  const arenas = createWorldArenas(scene, textures);
  const s1 = spawnCorridorScenery(scene, mats);
  const s2 = spawnCanyonScenery(scene, mats);
  const s3 = spawnJungleScenery(scene, mats, env.oceanMat);
  const boss1 = createIronBastionBoss(mats);
  const boss2 = createCanyonGoliathBoss(mats);
  const boss3 = createAmazonBoaBoss(mats);
  const speedLines = createSpeedLines(scene);

  // 1. Dynamic Water VFX (5 meshes) MUST all be Shadow Receivers ISO with static foam collars (and never casters)
  assert.equal(SHADOW_POLICY_BY_ID.water_vfx_dynamic.receiveShadow, true);
  assert.equal(SHADOW_POLICY_BY_ID.water_vfx_dynamic.castStatic, false);
  for (const target of waterVfx.compileTargets) {
    assert.equal(
      materialReceivesShadow(target.material, mockRend),
      true,
      'every dynamic WaterVfx must receive shadow'
    );
    assert.equal(isOpaqueCasterMaterial(target), false);
  }
  for (const collarMat of [mats.foamCollarMat, mats.riverFoamMat, mats.jungleWaterFoamMat]) {
    assert.equal(
      materialReceivesShadow(collarMat, mockRend),
      SHADOW_POLICY_BY_ID.scenery_foam_collars.receiveShadow
    );
  }

  // 2. Non-shadowed VFX & Environment
  assertNonShadowedVfxAndEnv({ arenas, speedLines, contactAo, env, mockRend });

  // 3. Arwing MK-IV: opaque hull receives shadow, VFX (rollVortex, rcsThrusters, hexMat, reticles) never receive
  for (const { mat } of collectMeshMats(arwing.shipRoot)) {
    const expected =
      mat.isMeshStandardMaterial && !mat.transparent
        ? SHADOW_POLICY_BY_ID.arwing_hull.receiveShadow
        : SHADOW_POLICY_BY_ID.arwing_fx.receiveShadow;
    assert.equal(materialReceivesShadow(mat, mockRend), expected);
  }

  // 4. S3 Waterfall animated chutes + mist are neither casters nor receivers; bossBackdrop rocks ARE static casters
  assert.equal(
    materialReceivesShadow(s3.waterfallRig.mesh.userData.waterfallMat, mockRend),
    SHADOW_POLICY_BY_ID.s3_waterfall_chutes.receiveShadow
  );
  assert.equal(
    materialReceivesShadow(s3.bossBackdrop.userData.waterfallMat, mockRend),
    SHADOW_POLICY_BY_ID.s3_waterfall_chutes.receiveShadow
  );
  assert.equal(
    materialReceivesShadow(mats.jungleMistMat, mockRend),
    SHADOW_POLICY_BY_ID.scenery_emissive_mist.receiveShadow
  );

  const sys = createStaticShadowSystem(mockRend, { preset: 'HIGH', staticShadowMode: 2 });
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
    skipMaterials: new Set([env.oceanMat]),
  });

  sys.update({ state: { level: 3, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR_PLAY' } }, boss: boss1 });
  const rec3 = sys.getDebugState().activeRecord;
  assert.equal(
    rec3.batches.some((b) => b.slots[0]?.kind === 'waterfall'),
    SHADOW_POLICY_BY_ID.s3_waterfall_rig.castStatic
  );
  assert.equal(
    rec3.extras.length > 0 && rec3.extras[0].triCount > 0,
    SHADOW_POLICY_BY_ID.s3_boss_backdrop_rock.castStatic
  );

  // 5. Bosses S1/S2/S3 & 9 Enemies opaque hulls receive shadow while energy beams/eyes do not
  for (const boss of [boss1, boss2, boss3]) {
    assertOpaqueAndEmissivePolicy(
      boss.root,
      mockRend,
      SHADOW_POLICY_BY_ID.boss2_hull,
      SHADOW_POLICY_BY_ID.boss_energy_beams
    );
  }
  for (const pool of Object.values(arenas.enemyPools)) {
    assertOpaqueAndEmissivePolicy(
      pool.slots[0].mesh,
      mockRend,
      SHADOW_POLICY_BY_ID.enemies_hull,
      SHADOW_POLICY_BY_ID.enemies_emissive
    );
  }

  // 6. L3 Contact AO covers Arwing and 9 enemies only (bosses use uBossShadowMap across all presets)
  arwing.shipRoot.position.set(0, 4, 0);
  contactAo.update({
    arwing,
    arenas,
    state: { plateauY: 0, fsm: { current: 'CORRIDOR_PLAY' } },
  });
  assert.equal(contactAo.getStats().arwingActive, SHADOW_POLICY_BY_ID.arwing_hull.castContactAo);
  assert.equal(SHADOW_POLICY_BY_ID.boss1_hull.castContactAo, false);
  assert.equal(SHADOW_POLICY_BY_ID.boss2_hull.castContactAo, false);
  assert.equal(SHADOW_POLICY_BY_ID.boss3_hull.castContactAo, false);
  assert.equal(contactAo.getStats().bossCount, 0);

  // 7. Static shadow backface cutoff SSOT lock (prevents 26° vs 10.97° sun-elevation leaks on bevels)
  const cutoffToken = `ndl <= ${STATIC_SHADOW_SPEC.backfaceCutoffNdl.toFixed(2)}`;
  assert.ok(
    STATIC_SHADOW_FRAG_PARS.includes(cutoffToken),
    `evalStaticShadowFactor must keep ${cutoffToken} backface cutoff`
  );
  assert.ok(
    STATIC_SHADOW_FRAG_PARS.includes('float evalDirectSunVisibility(float shadowFactor)'),
    'STATIC_SHADOW_FRAG_PARS must expose evalDirectSunVisibility for zero-leak specular shadows'
  );

  // 8. Specular sun-visibility normalization (0.0 in full shadow, 1.0 in sun or shadows off) & PBR indirect-spec coupling
  for (const strength of [0.3, 0.5, STATIC_SHADOW_SPEC.defaultStrength, 0.9, 1.0]) {
    assert.equal(evalDirectSunVisibility(1.0, strength), 1.0);
    assert.ok(Math.abs(evalDirectSunVisibility(1.0 - strength, strength)) < 1e-6);
    assert.ok(Math.abs(evalDirectSunVisibility(1.0 - 0.5 * strength, strength) - 0.5) < 1e-6);
  }
  const s = STATIC_SHADOW_SPEC.defaultStrength;
  assert.equal(evalDirectSunVisibility(0.2, 0.0), 1.0);
  assert.equal(evalDirectSunVisibility(Number.NaN, s), 1.0);
  assert.equal(evalDirectSunVisibility(0.5, Number.NaN), 1.0);
  assert.equal(evalShadowIndirectSpecularFactor(0.0), SPECULAR_OCCLUSION_SPEC.shadowIndirectSpecFloor);
  assert.equal(evalShadowIndirectSpecularFactor(1.0), 1.0);
  assert.equal(evalShadowIndirectSpecularFactor(Number.NaN), 1.0);

  // Verify Arwing metallic hull & clearcoat canopy materials inject direct & indirect specular shadow occlusion
  const arwingShader = {
    uniforms: {},
    vertexShader:
      '#include <common>\n#include <begin_vertex>\n#include <uv_vertex>\n#include <fog_vertex>\n#include <project_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>\n#include <normal_fragment_maps>\n#include <lights_physical_fragment>\n#include <aomap_fragment>\n#include <opaque_fragment>\n#include <fog_fragment>',
  };
  let arwingMatChecked = false;
  arwing.shipRoot.traverse((obj) => {
    if (!arwingMatChecked && obj.isMesh && obj.material?.isMeshStandardMaterial && obj.material.onBeforeCompile) {
      obj.material.onBeforeCompile(arwingShader, mockRend);
      arwingMatChecked = true;
    }
  });
  assert.equal(arwingMatChecked, true);
  assert.ok(arwingShader.fragmentShader.includes('evalDirectSunVisibility( _staticShadow )'));
  assert.ok(arwingShader.fragmentShader.includes('reflectedLight.directSpecular *= _directSunVis'));
  assert.ok(arwingShader.fragmentShader.includes('clearcoatSpecularDirect *= _directSunVis'));
  assert.ok(arwingShader.fragmentShader.includes('* _indirectSpecShadowOcc'));

  sys.dispose();
});
