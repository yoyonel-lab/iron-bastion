import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { computeHeightFieldAO, packOrmhTexture, buildRadialContactAoTexture } from '../src/graphics/aoTextures.js';
import {
  bakeAssemblyVertexAO,
  bakeGroupVertexAO,
  getAoBakeStats,
  resetAoBakeStats,
} from '../src/graphics/aoBaker.js';
import { createContactAoSystem } from '../src/graphics/contactAo.js';
import { buildTextures } from '../src/graphics/textures.js';
import {
  SHARED_AO_UNIFORMS,
  syncAoUniforms,
  applyAmbientOcclusion,
  createMaterialLibrary,
} from '../src/graphics/materials.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { mergeStaticGeometry } from '../src/entities/loft.js';
import { GAME_STATE } from '../src/core/gameFsm.js';

createDomMock();

test('L1 aoTextures: computeHeightFieldAO darkens crevices, preserves plateaus, and packs ORMH cleanly', () => {
  const sz = 32;
  const hField = new Float32Array(sz * sz).fill(0.9);
  // Carve a deep groove down the center column and wrap-around edge column 0
  for (let y = 0; y < sz; y++) {
    hField[y * sz + 16] = 0.05;
    hField[y * sz + 0] = 0.05;
  }

  const ao = computeHeightFieldAO(hField, sz, { innerRadius: 1, outerRadius: 3, strength: 2.5, minAo: 0.25 });
  const plateauAo = ao[16 * sz + 8];
  const grooveAo = ao[16 * sz + 16];
  const edgeGrooveAo = ao[16 * sz + 0];

  assert.equal(plateauAo, 1.0, 'flat high plateau must stay unoccluded');
  assert.ok(grooveAo < 0.5, `groove must darken strongly (got ${grooveAo})`);
  assert.ok(Math.abs(grooveAo - edgeGrooveAo) < 1e-5, 'tileable wrap-around groove must match interior groove');

  const rough = new Float32Array(sz * sz).fill(0.5);
  const ormh = packOrmhTexture(ao, rough, hField, sz, { repeat: 2 });
  assert.equal(ormh.channel, 0);
  assert.equal(ormh.repeat.x, 2);
  assert.equal(ormh.generateMipmaps, true);
  const d = ormh.image.data;
  const pOff = (16 * sz + 8) * 4;
  const gOff = (16 * sz + 16) * 4;
  assert.equal(d[pOff], 255, 'ORMH R channel stores plateau AO=255');
  assert.ok(d[gOff] < 130, 'ORMH R channel stores darkened groove AO');
  assert.ok(Math.abs(d[pOff + 1] - 128) <= 1, 'ORMH G channel stores roughness');
  assert.equal(d[pOff + 2], 255, 'ORMH B channel stores mask=255');
  assert.ok(d[pOff + 3] > 220 && d[gOff + 3] < 20, 'ORMH A channel stores height');

  // Default rough & height fallbacks
  const ormhDef = packOrmhTexture(ao, null, null, sz);
  assert.equal(ormhDef.image.data[pOff + 3], 128);

  const contactTex = buildRadialContactAoTexture(32);
  const cd = contactTex.image.data;
  const centerAlpha = cd[(16 * 32 + 16) * 4 + 3];
  const cornerAlpha = cd[3];
  assert.ok(centerAlpha > 200, `contact center alpha should be high (got ${centerAlpha})`);
  assert.equal(cornerAlpha, 0, 'contact corner alpha must fade to 0');
});

test('L2 aoBaker: concave corner & co-occluding parts darken while open faces stay lit', () => {
  resetAoBakeStats();
  // Horizontal floor + vertical wall meeting along x=0, y=0 (classic L-corner)
  const floorGeo = new THREE.PlaneGeometry(6, 6, 6, 6);
  floorGeo.rotateX(-Math.PI / 2);
  const wallGeo = new THREE.PlaneGeometry(6, 6, 6, 6);
  wallGeo.rotateY(Math.PI / 2);
  wallGeo.translate(-3, 3, 0);

  const res = bakeAssemblyVertexAO([floorGeo, wallGeo], {
    radius: 3.5,
    strength: 2.0,
    minAo: 0.2,
    hemiWeight: 0.25,
  });
  assert.equal(res.meshes, 2);
  assert.ok(res.verts > 50);

  const pos = floorGeo.attributes.position;
  const occ = floorGeo.attributes.aAoOcc;
  assert.ok(occ instanceof THREE.Uint8BufferAttribute);
  assert.equal(occ.normalized, true);

  let cornerOccSum = 0;
  let cornerN = 0;
  let openOccSum = 0;
  let openN = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const val = occ.getX(i);
    if (x < -2.4) {
      cornerOccSum += val;
      cornerN++;
    } else if (x > 2.4) {
      openOccSum += val;
      openN++;
    }
  }
  const avgCorner = cornerOccSum / cornerN;
  const avgOpen = openOccSum / openN;
  assert.ok(
    avgCorner > avgOpen + 0.12,
    `corner occ (${avgCorner.toFixed(3)}) must exceed open (${avgOpen.toFixed(3)})`
  );

  // Ground waterline darkening test
  const pillar = new THREE.CylinderGeometry(1, 1, 10, 8, 5);
  pillar.translate(0, 5, 0);
  bakeAssemblyVertexAO([pillar], {
    radius: 2.5,
    strength: 1.2,
    groundY: 0,
    groundHeight: 3.0,
    groundStrength: 0.5,
  });
  const pPos = pillar.attributes.position;
  const pOcc = pillar.attributes.aAoOcc;
  let lowSum = 0;
  let lowN = 0;
  let highSum = 0;
  let highN = 0;
  for (let i = 0; i < pPos.count; i++) {
    const y = pPos.getY(i);
    if (y < 0.5) {
      lowSum += pOcc.getX(i);
      lowN++;
    } else if (y > 9.0) {
      highSum += pOcc.getX(i);
      highN++;
    }
  }
  assert.ok(lowSum / lowN > highSum / highN + 0.1, 'waterline base must be more occluded than top');

  // mergeStaticGeometry preserves aAoOcc attribute
  const merged = mergeStaticGeometry([[pillar]]);
  assert.ok(merged.attributes.aAoOcc instanceof THREE.Uint8BufferAttribute);
  assert.equal(merged.attributes.aAoOcc.normalized, true);

  // Empty & null edge cases
  assert.equal(bakeAssemblyVertexAO([]).meshes, 0);
  assert.equal(bakeGroupVertexAO(null).meshes, 0);

  const stats = getAoBakeStats();
  assert.ok(stats.assembliesBaked >= 2);
  assert.ok(stats.bufferBytes === stats.vertsBaked);
});

test('L1+L2 Shader & Entity Integration: Arwing, 9 enemies, 3 bosses, and 3-biome scenery carry valid aAoOcc & ORMH', () => {
  resetAoBakeStats();
  const textures = buildTextures();
  assert.ok(textures.armorOrmhMap);
  assert.equal(textures.armorOrmhMap, textures.armorHeightMap, 'ORMH aliases armorHeightMap (zero VRAM bloat)');
  assert.equal(textures.armorOrmhMap, textures.armorRoughMap, 'ORMH aliases armorRoughMap (1 cache line)');
  assert.ok(textures.rockOrmhMap);
  assert.ok(textures.foliageOrmhMap);
  assert.ok(textures.barkOrmhMap);
  assert.ok(textures.boaScaleOrmhMap);
  assert.ok(textures.arwingWhiteOrmhMap);
  assert.ok(textures.arwingBlueOrmhMap);
  assert.ok(textures.venomOrmhMap);
  assert.ok(textures.contactAoMap);

  // syncAoUniforms toggles cleanly and clamps out-of-range intensities to [0, 1.5]
  syncAoUniforms({ aoMode: 0, aoIntensity: 1.0 }, false);
  assert.equal(SHARED_AO_UNIFORMS.uVertAoIntensity.value, 0);
  assert.equal(SHARED_AO_UNIFORMS.uAoMapStrength.value, 0);
  syncAoUniforms({ aoMode: 2, aoIntensity: 1.2 }, true);
  assert.equal(SHARED_AO_UNIFORMS.uVertAoIntensity.value, 1.2);
  assert.equal(SHARED_AO_UNIFORMS.uAoDebug.value, 1.0);
  syncAoUniforms({ aoMode: 2, aoIntensity: -0.5 }, false);
  assert.equal(SHARED_AO_UNIFORMS.uVertAoIntensity.value, 0);
  syncAoUniforms({ aoMode: 2, aoIntensity: 3.0 }, false);
  assert.equal(SHARED_AO_UNIFORMS.uVertAoIntensity.value, 1.5);
  syncAoUniforms({ aoMode: 2, aoIntensity: 1.0 }, false);

  // applyAmbientOcclusion shader injection check
  const mat = applyAmbientOcclusion(new THREE.MeshStandardMaterial({ aoMap: textures.armorOrmhMap }));
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>',
    fragmentShader:
      '#include <common>\n#include <lights_fragment_maps>\n#include <aomap_fragment>\n#include <opaque_fragment>',
  };
  mat.onBeforeCompile(shader);
  assert.ok(shader.vertexShader.includes('attribute float aAoOcc;'));
  assert.ok(shader.vertexShader.includes('vVertAo = 1.0 - aAoOcc;'));
  assert.ok(shader.fragmentShader.includes('uVertAoIntensity'));
  assert.ok(shader.fragmentShader.includes('computeSpecularOcclusion'));
  assert.ok(shader.fragmentShader.includes('uAoDebug'));
  // Both aoMap and vVertAo terms clamp to [0, 1] before multiplying (prevents negative*negative cavity inversion at aoIntensity > 1)
  assert.ok(
    shader.fragmentShader.includes(
      'clamp( ( _aoMapVal - 1.0 ) * ( aoMapIntensity * uAoMapStrength ) + 1.0, 0.0, 1.0 )'
    )
  );
  assert.ok(shader.fragmentShader.includes('clamp( mix( 1.0, vVertAo, clamp( uVertAoIntensity *'));
  // GI debug buffer uses unified radiance scale across classic, blended, and full GI
  assert.ok(shader.fragmentShader.includes('_giDebugIrrad *= ( 1.0 / 2.15 );'));

  // Non-standard materials are ignored cleanly
  const basic = new THREE.MeshBasicMaterial();
  assert.equal(applyAmbientOcclusion(basic), basic);

  const mats = createMaterialLibrary(textures, { value: 0.016 });
  assert.equal(mats.reliefRockMat.aoMap, textures.rockOrmhMap);
  assert.equal(mats.reliefArmorMat.aoMap, textures.armorOrmhMap);
  assert.equal(mats.boaArmorMat.aoMap, textures.boaScaleOrmhMap);

  const arwing = createArwingRig(textures);
  const arenas = createWorldArenas(new THREE.Group(), textures);
  const b1 = createIronBastionBoss(mats);
  const b2 = createCanyonGoliathBoss(mats);
  const b3 = createAmazonBoaBoss(mats);
  const grp = new THREE.Group();
  spawnCorridorScenery(grp, mats);
  spawnCanyonScenery(grp, mats);
  spawnJungleScenery(grp, mats);

  const checkHasAoAttr = (root, label) => {
    let found = 0;
    let nonZero = 0;
    root.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry?.attributes?.aAoOcc) return;
      found++;
      const arr = obj.geometry.attributes.aAoOcc.array;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] > 0) {
          nonZero++;
          break;
        }
      }
    });
    assert.ok(
      found > 0 && nonZero > 0,
      `${label}: expected baked non-zero aAoOcc (found=${found}, nonZero=${nonZero})`
    );
  };

  checkHasAoAttr(arwing.shipRoot, 'Arwing');
  checkHasAoAttr(b1.root, 'IronBastionBoss');
  checkHasAoAttr(b2.root, 'CanyonGoliathBoss');
  checkHasAoAttr(b3.root, 'AmazonBoaBoss');
  checkHasAoAttr(grp, 'Scenery');
  for (const [kind, pool] of Object.entries(arenas.enemyPools)) {
    checkHasAoAttr(pool.slots[0].mesh, `enemy.${kind}`);
  }

  const bakeSummary = getAoBakeStats();
  assert.ok(bakeSummary.vertsBaked > 5000, `expected >5k baked verts, got ${bakeSummary.vertsBaked}`);
  // Under parallel node --test + V8 coverage instrumentation tight loops run ~10-15x slower; real browser boot is ~42ms in probe_ao
  assert.ok(bakeSummary.totalMs < 3000, `boot vertex AO bake too slow: ${bakeSummary.totalMs.toFixed(2)}ms`);
});

test('L3 contactAo: projects altitude-attenuated blobs for Arwing, enemies, and 3 bosses with shadowMap scaling', () => {
  const scene = new THREE.Scene();
  const settings = { aoMode: 2, aoIntensity: 1.0 };
  const contactTex = buildRadialContactAoTexture(32);
  const contactAo = createContactAoSystem(scene, contactTex, settings);
  assert.equal(contactAo.compileTargets.length, 1);

  const arwing = { shipRoot: new THREE.Group() };
  arwing.shipRoot.position.set(2, 2.5, 0);
  arwing.shipRoot.visible = true;

  const enemyMesh = new THREE.Group();
  enemyMesh.position.set(-4, 1.5, -35);
  enemyMesh.visible = true;
  const arenas = {
    enemyPoolList: [
      {
        activeCount: 1,
        activeIndices: [0],
        slots: [{ kind: 'skimmer', mesh: enemyMesh }],
      },
    ],
  };

  const boss = { root: new THREE.Group(), carrierHull: new THREE.Group() };
  boss.root.visible = true;
  boss.root.position.set(0, 0, -58);

  const canyonBoss = { root: new THREE.Group(), carrierHull: new THREE.Group() };
  canyonBoss.root.visible = true;
  canyonBoss.carrierHull.position.y = 9.8;

  const headGrp = new THREE.Group();
  headGrp.position.set(1, 4, -36);
  const segGrp = new THREE.Group();
  segGrp.position.set(3, 5, -40);
  const boaBoss = { root: new THREE.Group(), headGroup: headGrp, spineSegments: [{ group: segGrp, girth: 1.0 }] };
  boaBoss.root.visible = true;
  boaBoss.root.add(headGrp, segGrp);
  boaBoss.root.updateMatrixWorld(true);

  const state = { fsm: { current: GAME_STATE.PLAYING_PHASE1 }, plateauY: 0 };

  // Mobile mode (shadowsEnabled = false -> full Arwing & boss contact opacity)
  contactAo.update({ arwing, arenas, boss, canyonBoss, boaBoss, state, shadowsEnabled: false });
  const sMobile = contactAo.getStats();
  assert.equal(sMobile.arwingActive, true);
  assert.equal(sMobile.enemyCount, 1);
  assert.equal(sMobile.bossCount, 4);
  assert.equal(sMobile.activeCount, 6);
  assert.equal(sMobile.globalScale, 1.0);
  assert.equal(contactAo.mesh.visible, true);

  // Desktop shadow mode (shadowsEnabled = true -> Arwing attenuated 0.58x while bosses/enemies keep full grounding)
  contactAo.update({ arwing, arenas, boss, canyonBoss, boaBoss, state, shadowsEnabled: true });
  const sDesktop = contactAo.getStats();
  assert.ok(sDesktop.arwingOpacity < sMobile.arwingOpacity * 0.65);

  // High altitude fades out Arwing contact blob
  arwing.shipRoot.position.y = 22;
  contactAo.update({ arwing, arenas, boss: null, canyonBoss: null, boaBoss: null, state, shadowsEnabled: false });
  assert.equal(contactAo.getStats().arwingActive, false);

  // Edge branches: hidden/far/high/unknown enemies, high Boa segments, invisible ship, capacity clamp
  const hiddenEnemy = new THREE.Group();
  hiddenEnemy.visible = false;
  const farEnemy = new THREE.Group();
  farEnemy.position.set(0, 2, -260);
  const highEnemy = new THREE.Group();
  highEnemy.position.set(0, 25, -40);
  const unknownEnemy = new THREE.Group();
  unknownEnemy.position.set(0, 2, -40);
  const edgeArenas = {
    enemyPoolList: [
      {
        activeCount: 4,
        activeIndices: [0, 1, 2, 3],
        slots: [
          { kind: 'skimmer', mesh: hiddenEnemy },
          { kind: 'skimmer', mesh: farEnemy },
          { kind: 'skimmer', mesh: highEnemy },
          { kind: 'unknown_kind', mesh: unknownEnemy },
        ],
      },
    ],
  };
  const hiddenSeg = new THREE.Group();
  hiddenSeg.visible = false;
  const highSeg = new THREE.Group();
  highSeg.position.set(0, 22, -40);
  const edgeBoa = { root: new THREE.Group(), segments: [{ group: hiddenSeg }, {}, { group: highSeg }] };
  edgeBoa.root.visible = true;
  edgeBoa.root.add(hiddenSeg, highSeg);
  edgeBoa.root.updateMatrixWorld(true);
  arwing.shipRoot.visible = false;
  contactAo.update({ arwing, arenas: edgeArenas, boss: null, canyonBoss: null, boaBoss: edgeBoa, state });
  assert.equal(contactAo.getStats().activeCount, 0);
  assert.equal(contactAo.mesh.visible, false);
  assert.equal(contactAo.mesh.material.customProgramCacheKey(), 'world-contact-ao-v1');

  // aoMode = 1 (Baked only) disables contact AO pool cleanly
  settings.aoMode = 1;
  contactAo.update({ arwing, arenas, boss, canyonBoss, boaBoss, state, shadowsEnabled: false });
  assert.equal(contactAo.mesh.visible, false);
  assert.equal(contactAo.getStats().activeCount, 0);
});
