import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { encodeIbaoBatch, resolveMemberBvhMapping } from '../scripts/lib/ao_ibao_encoder.mjs';
import { assertSameRef, assertNotSameRef } from './helpers/assertSameRef.mjs';
import {
  computeHeightFieldAO,
  packOrmhTexture,
  packHeightR8Texture,
  extractHeightR8FromTexture,
  extractRedR8FromTexture,
  buildCappedR8Mipmaps,
  createFallbackWhiteR8Texture,
  FALLBACK_BAKED_AO_R8,
  bindBakedAoAtlasToMaterials,
  setBakedAoMaterialsWeight,
  validateBakedAoBindings,
  buildRadialContactAoTexture,
} from '../src/graphics/aoTextures.js';
import {
  bakeAssemblyVertexAO,
  bakeGroupVertexAO,
  inspectGroupVertexAO,
  inspectGroupBakedAoRays,
  BAKED_AO_MODEL_PARAMS,
  buildCosineHemisphereDirs,
  evalBakedAoFromSums,
  getAoBakeStats,
  resetAoBakeStats,
} from '../src/graphics/aoBaker.js';
import {
  unwrapAoAtlasGeometries,
  hashAoAtlasGeometry,
  BAKED_AO_UV_GATE_MIN,
} from '../src/graphics/aoAtlasUnwrapper.js';
import { createContactAoSystem } from '../src/graphics/contactAo.js';
import {
  AO_ATLAS_LAYOUT,
  AO_ENTITY_LAYOUT,
  BAKED_AO_MIP_LEVELS,
  getAoEntitySpec,
  tagAoEntityUserData,
  copyAoUserData,
} from '../src/core/aoAtlasLayout.js';
import { estimateTextureBytes } from '../src/graphics/vramAudit.js';
import { buildTextures, hydrateBakedAoAtlases, hydrateArwingBakedAoAtlas } from '../src/graphics/textures.js';
import {
  createBakedAoSectorManager,
  DEFAULT_BAKED_AO_BLEND_MS,
  MAX_BAKED_AO_BLEND_STEP_SEC,
} from '../src/graphics/bakedAoSectorManager.js';
import {
  SHARED_AO_UNIFORMS,
  SHARED_SPECULAR_AA_UNIFORMS,
  syncAoUniforms,
  syncSpecularAaUniforms,
  applyAmbientOcclusion,
  createMaterialLibrary,
  rebindSector3MaterialTextures,
  MULTI_BOUNCE_AO_SPEC,
  evalMultiBounceAo,
} from '../src/graphics/materials.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createIronBastionBoss, getIronBastionBakedAoGeometries } from '../src/entities/IronBastionBoss.js';
import {
  createXFoilMesh,
  createHydroSkimmerMesh,
  createFrigateMesh,
  getS1EnemyBakedAoGeometries,
  getS1EnemyBakedAoMaterials,
  getS2EnemyBakedAoGeometries,
  getS2EnemyBakedAoMaterials,
  createCrawlerMesh,
  createGunshipMesh,
  createInterceptorMesh,
} from '../src/entities/enemies.js';
import { syncEnemyDamageVisuals } from '../src/entities/enemyDebris.js';
import {
  hydrateS1EnemyBakedAoAtlases,
  hydrateS2EnemyBakedAoAtlases,
  hydrateS3EnemyBakedAoAtlases,
  hydratePhotogrammetryCanyonTextures,
} from '../src/graphics/textures.js';
import {
  createWaspMesh,
  createPiranhaMesh,
  createCaymanMesh,
  getS3EnemyBakedAoGeometries,
  getS3EnemyBakedAoMaterials,
} from '../src/entities/amazonEnemies.js';
import {
  getJungleBankBakedAoGeometries,
  getFloodedSnagsBakedAoGeometries,
  getJungleIsletBakedAoGeometries,
  getRiversideCarbetBakedAoGeometries,
  getRiverRaftBakedAoGeometries,
  getJungleArchBakedAoGeometries,
  getWaterfallPlateauBakedAoGeometries,
  createJungleBank,
  createJungleBankReflectionProxy,
  createFloodedSnags,
  createJungleIslet,
  createJungleIsletReflectionProxy,
  createRiversideCarbet,
  createRiverRaft,
  createJungleArch,
  createWaterfallPlateau,
  createBossWaterfallBackdrop,
  spawnJungleScenery,
} from '../src/entities/jungleScenery.js';
import {
  getCanyonCliffBakedAoGeometries,
  getDesertButteBakedAoGeometries,
  getRiverBoulderBakedAoGeometries,
  getCanyonBridgeBakedAoGeometries,
  createCanyonCliff,
  createDesertButte,
  createRiverBoulder,
  createCanyonBridge,
  spawnCanyonScenery,
} from '../src/entities/canyonScenery.js';
import { createCanyonGoliathBoss, getCanyonGoliathBakedAoGeometries } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss, getAmazonBoaBakedAoGeometries } from '../src/entities/AmazonBoaBoss.js';
import {
  spawnCorridorScenery,
  createRadarBastion,
  createOffshoreOilRig,
  createSeaStack,
  getSeaStackBakedAoGeometries,
} from '../src/entities/scenery.js';
import { mergeStaticGeometry } from '../src/entities/loft.js';
import { GAME_STATE, createFsmState, forceGameState } from '../src/core/gameFsm.js';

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

  // Dedicated R8 height texture & exact byte parity with ORMH .a
  const r8 = packHeightR8Texture(hField, sz, { repeat: 2 });
  assert.equal(r8.format, THREE.RedFormat);
  assert.equal(r8.type, THREE.UnsignedByteType);
  assert.equal(r8.generateMipmaps, false);
  assert.equal(r8.unpackAlignment, 1);
  assert.equal(r8.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(r8.magFilter, THREE.LinearFilter);
  assert.equal(r8.mipmaps.length, 3);
  assert.equal(r8.mipmaps[0].width, sz);
  assert.equal(r8.mipmaps[1].width, sz / 2);
  assert.equal(r8.mipmaps[2].width, sz / 4);
  assert.equal(r8.repeat.x, 2);
  for (let i = 0; i < sz * sz; i++) assert.equal(r8.image.data[i], d[i * 4 + 3]);

  const r8NoMip = packHeightR8Texture(hField, sz, { mipmaps: false });
  assert.equal(r8NoMip.minFilter, THREE.LinearFilter);
  assert.equal(r8NoMip.mipmaps.length, 0);

  const r8Def = packHeightR8Texture(null, sz);
  assert.equal(r8Def.image.data[0], 128);
  assert.equal(r8Def.image.data[sz * sz - 1], 128);

  // extractHeightR8FromTexture: null, empty, RedFormat idempotency, un-mipmapped R8 normalization, RGBA DataTexture, canvas/Image mock
  assertSameRef(extractHeightR8FromTexture(null), null);
  assertSameRef(extractHeightR8FromTexture(new THREE.DataTexture(new Uint8Array(0), 0, 0)), null);
  assertSameRef(extractHeightR8FromTexture(r8), r8);
  const unmip = new THREE.DataTexture(
    new Uint8Array(r8.image.data),
    sz,
    sz,
    THREE.RedFormat,
    THREE.UnsignedByteType
  );
  unmip.minFilter = THREE.LinearFilter;
  unmip.mipmaps = [];
  const normUnmip = extractHeightR8FromTexture(unmip);
  assertNotSameRef(normUnmip, unmip);
  assert.equal(normUnmip.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(normUnmip.mipmaps.length, 3);
  assertSameRef(extractRedR8FromTexture(unmip, { mipmaps: false }), unmip);
  const extracted = extractHeightR8FromTexture(ormh);
  assert.equal(extracted.format, THREE.RedFormat);
  assert.equal(extracted.type, THREE.UnsignedByteType);
  assert.equal(extracted.generateMipmaps, false);
  assert.equal(extracted.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(extracted.mipmaps.length, 3);
  assert.equal(extracted.unpackAlignment, 1);
  assert.equal(extracted.repeat.x, 2);
  for (let i = 0; i < sz * sz; i++) assert.equal(extracted.image.data[i], d[i * 4 + 3]);

  const origCreateEl = document.createElement;
  try {
    document.createElement = () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage() {},
        getImageData: () => ({
          data: new Uint8ClampedArray([1, 2, 3, 11, 4, 5, 6, 77, 7, 8, 9, 144, 0, 0, 0, 250]),
        }),
      }),
    });
    const imgTex = new THREE.Texture({ naturalWidth: 2, naturalHeight: 2 });
    imgTex.flipY = true;
    imgTex.wrapS = THREE.ClampToEdgeWrapping;
    imgTex.wrapT = THREE.ClampToEdgeWrapping;
    imgTex.repeat.set(3, 3);
    const imgR8 = extractHeightR8FromTexture(imgTex);
    assert.equal(imgR8.format, THREE.RedFormat);
    assert.equal(imgR8.flipY, true);
    assert.equal(imgR8.wrapS, THREE.ClampToEdgeWrapping);
    assert.equal(imgR8.repeat.x, 3);
    assert.deepEqual(Array.from(imgR8.image.data), [11, 77, 144, 250]);
  } finally {
    document.createElement = origCreateEl;
  }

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
  assertSameRef(textures.armorOrmhMap, textures.armorRoughMap, 'ORMH aliases armorRoughMap (1 cache line)');
  for (const [hKey, oKey] of [
    ['armorHeightMap', 'armorOrmhMap'],
    ['rockHeightMap', 'rockOrmhMap'],
    ['foliageHeightMap', 'foliageOrmhMap'],
    ['barkHeightMap', 'barkOrmhMap'],
    ['boaScaleHeightMap', 'boaScaleOrmhMap'],
  ]) {
    const hTex = textures[hKey];
    const oTex = textures[oKey];
    assert.ok(hTex && oTex, `${hKey} and ${oKey} must exist`);
    assertNotSameRef(hTex, oTex, `${hKey} must be a dedicated R8 texture (not ORMH alias)`);
    assert.equal(hTex.format, THREE.RedFormat, `${hKey} must use RedFormat`);
    assert.equal(hTex.type, THREE.UnsignedByteType, `${hKey} must use UnsignedByteType`);
    assert.equal(hTex.generateMipmaps, false, `${hKey} must disable mipmaps`);
    for (let i = 0; i < hTex.image.data.length; i += 97) {
      assert.equal(hTex.image.data[i], oTex.image.data[i * 4 + 3], `${hKey}[${i}] must match ${oKey}.a`);
    }
  }
  assertSameRef(textures.arwingWhiteHeightMap, undefined);
  assertSameRef(textures.arwingBlueHeightMap, undefined);
  assertSameRef(textures.venomHeightMap, undefined);
  assert.ok(textures.rockOrmhMap);
  assert.ok(textures.foliageOrmhMap);
  assert.ok(textures.barkOrmhMap);
  assert.ok(textures.boaScaleOrmhMap);
  assert.ok(textures.arwingWhiteOrmhMap);
  assert.ok(textures.arwingBlueOrmhMap);
  assert.ok(textures.venomOrmhMap);
  assert.ok(textures.contactAoMap);

  // syncAoUniforms toggles cleanly
  syncAoUniforms({ aoMode: 0, aoIntensity: 1.0 }, false);
  assert.equal(SHARED_AO_UNIFORMS.uVertAoIntensity.value, 0);
  assert.equal(SHARED_AO_UNIFORMS.uAoMapStrength.value, 0);
  syncAoUniforms({ aoMode: 2, aoIntensity: 1.2 }, true);
  assert.equal(SHARED_AO_UNIFORMS.uVertAoIntensity.value, 1.2);
  assert.equal(SHARED_AO_UNIFORMS.uAoDebug.value, 1.0);
  syncAoUniforms({ aoMode: 2, aoIntensity: 1.0 }, false);
  syncSpecularAaUniforms({ specularAA: false });
  assert.equal(SHARED_SPECULAR_AA_UNIFORMS.uSpecularAA.value, 0.0);
  syncSpecularAaUniforms({ specularAA: true }, 2, 640);
  assert.equal(SHARED_SPECULAR_AA_UNIFORMS.uSpecularAA.value, 1.0);
  assert.equal(SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaDebug.value, 2.0);
  assert.equal(SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaSplitPx.value, 640);
  syncSpecularAaUniforms({ specularAA: true }, 3, 640);
  assert.equal(SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaDebug.value, 1.0);
  syncSpecularAaUniforms({ specularAA: true }, 0, 640);
  assert.equal(SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaDebug.value, 0.0);

  // applyAmbientOcclusion shader injection check
  const mat = applyAmbientOcclusion(new THREE.MeshStandardMaterial({ aoMap: textures.armorOrmhMap }));
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>',
    fragmentShader:
      '#include <common>\n#include <metalnessmap_fragment>\n#include <lights_physical_fragment>\n#include <aomap_fragment>\n#include <opaque_fragment>',
  };
  mat.onBeforeCompile(shader);
  assert.ok(shader.vertexShader.includes('attribute float aAoOcc;'));
  assert.ok(shader.vertexShader.includes('vVertAo = 1.0 - aAoOcc;'));
  assert.ok(shader.fragmentShader.includes('uVertAoIntensity'));
  assert.ok(shader.fragmentShader.includes('uSpecularAA'));
  assert.ok(shader.fragmentShader.includes('evalGtsoSpecularOcclusion'));
  assert.ok(shader.fragmentShader.includes('uAoDebug'));
  assert.ok(shader.fragmentShader.includes('vec3 evalMultiBounceAo(float vis,vec3 albedo)'));
  // SSOT lock: GLSL literals must match MULTI_BOUNCE_AO_SPEC
  assert.ok(shader.fragmentShader.includes(`${MULTI_BOUNCE_AO_SPEC.aMul.toFixed(4)}*_r`));
  assert.ok(shader.fragmentShader.includes(`${MULTI_BOUNCE_AO_SPEC.bMul.toFixed(4)}*_r`));
  assert.ok(shader.fragmentShader.includes(`${MULTI_BOUNCE_AO_SPEC.cMul.toFixed(4)}*_r`));
  assert.ok(
    shader.fragmentShader.includes(
      'reflectedLight.indirectDiffuse*=evalMultiBounceAo(ambientOcclusion,material.diffuseColor)'
    )
  );
  assert.ok(shader.fragmentShader.includes('else if(uAoDebug>0.5){outgoingLight=vec3(ambientOcclusion);}'));

  // Non-standard materials are ignored cleanly
  const basic = new THREE.MeshBasicMaterial();
  assertSameRef(applyAmbientOcclusion(basic), basic);

  const mats = createMaterialLibrary(textures, { value: 0.016 });
  assertSameRef(mats.reliefRockMat.aoMap, textures.rockOrmhMap);
  assertSameRef(mats.reliefArmorMat.aoMap, textures.armorOrmhMap);
  assertSameRef(mats.boaArmorMat.aoMap, textures.boaScaleOrmhMap);
  assertSameRef(mats.reliefRockMat.userData.reliefHeightUniform.value, textures.rockHeightMap);
  assertSameRef(mats.reliefArmorMat.userData.reliefHeightUniform.value, textures.armorHeightMap);
  assertSameRef(mats.boaArmorMat.userData.reliefHeightUniform.value, textures.boaScaleHeightMap);
  assertSameRef(mats.jungleTrunkMat.userData.reliefHeightUniform.value, textures.barkHeightMap);
  assertSameRef(mats.jungleCanopyDeepMat.userData.reliefHeightUniform.value, textures.foliageHeightMap);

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

test('L3 contactAo: projects altitude-attenuated blobs for Arwing and enemies (0 boss double-shadow, 0 underwater ghost)', () => {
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

  const boaBoss = { root: new THREE.Group(), headGroup: new THREE.Group(), spineSegments: [] };
  boaBoss.root.visible = true;

  const state = { fsm: { current: GAME_STATE.PLAYING_PHASE1 }, plateauY: 0 };

  // Bosses are shaded exclusively by directional uBossShadowMap/uStaticShadowMap -> 0 Contact AO boss blobs
  contactAo.update({ arwing, arenas, boss, canyonBoss, boaBoss, state, shadowsEnabled: false });
  const sMobile = contactAo.getStats();
  assert.equal(sMobile.arwingActive, true);
  assert.equal(sMobile.enemyCount, 1);
  assert.equal(sMobile.bossCount, 0);
  assert.equal(sMobile.activeCount, 2);
  assert.equal(sMobile.globalScale, 1.0);
  assert.equal(contactAo.mesh.visible, true);

  // Desktop shadow mode attenuates Arwing contact opacity
  contactAo.update({ arwing, arenas, boss, canyonBoss, boaBoss, state, shadowsEnabled: true });
  const sDesktop = contactAo.getStats();
  assert.ok(sDesktop.arwingOpacity < sMobile.arwingOpacity * 0.65);

  // Submerged Arwing & submerged enemy emit ZERO underwater ghost blobs on top of water
  arwing.shipRoot.position.y = -1.2;
  enemyMesh.position.y = -1.2;
  contactAo.update({ arwing, arenas, state, shadowsEnabled: false });
  assert.equal(contactAo.getStats().arwingActive, false);
  assert.equal(contactAo.getStats().enemyCount, 0);
  assert.equal(contactAo.getStats().activeCount, 0);

  // High altitude fades out Arwing contact blob
  arwing.shipRoot.position.y = 22;
  enemyMesh.position.y = 1.5;
  contactAo.update({ arwing, arenas, state, shadowsEnabled: false });
  assert.equal(contactAo.getStats().arwingActive, false);

  // Edge branches: hidden/far/high/unknown enemies, invisible ship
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
  arwing.shipRoot.visible = false;
  contactAo.update({ arwing, arenas: edgeArenas, state });
  assert.equal(contactAo.getStats().activeCount, 0);
  assert.equal(contactAo.mesh.visible, false);
  assert.equal(contactAo.mesh.material.customProgramCacheKey(), 'world-contact-ao-v1');

  // aoMode = 1 (Baked only) disables contact AO pool cleanly
  settings.aoMode = 1;
  contactAo.update({ arwing, arenas, state, shadowsEnabled: false });
  assert.equal(contactAo.mesh.visible, false);
  assert.equal(contactAo.getStats().activeCount, 0);
});

function measureDeckUvQuality(deckGeo) {
  const pos = deckGeo.attributes.position;
  const uv = deckGeo.attributes.uv;
  const idx = deckGeo.index;
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  let degenerateUvTris = 0;
  let maxAnisotropy = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    e1.subVectors(b, a);
    e2.subVectors(c, a);
    if (e1.clone().cross(e2).length() * 0.5 < 1e-5) continue;

    const du1 = uv.getX(i1) - uv.getX(i0);
    const dv1 = uv.getY(i1) - uv.getY(i0);
    const du2 = uv.getX(i2) - uv.getX(i0);
    const dv2 = uv.getY(i2) - uv.getY(i0);
    if (Math.abs(du1 * dv2 - du2 * dv1) * 0.5 < 1e-7) {
      degenerateUvTris++;
      continue;
    }
    const uvl1 = Math.hypot(du1, dv1);
    const uvl2 = Math.hypot(du2, dv2);
    const s1 = e1.length() / Math.max(1e-6, uvl1);
    const s2 = e2.length() / Math.max(1e-6, uvl2);
    maxAnisotropy = Math.max(maxAnisotropy, Math.max(s1, s2) / Math.max(1e-6, Math.min(s1, s2)));
  }
  return { degenerateUvTris, maxAnisotropy };
}

function measureBridgeUndersidePierAo(deckGeo, pierSpanX) {
  const pos = deckGeo.attributes.position;
  const norm = deckGeo.attributes.normal;
  const occ = deckGeo.attributes.aAoOcc;
  let nearPierSum = 0;
  let nearPierN = 0;
  let midSpanSum = 0;
  let midSpanN = 0;
  for (let i = 0; i < pos.count; i++) {
    if (norm.getY(i) >= -0.5) continue;
    const x = pos.getX(i);
    const o = occ.getX(i);
    if (Math.abs(Math.abs(x) - pierSpanX) < 3.0) {
      nearPierSum += o;
      nearPierN++;
    } else if (Math.abs(x) < 5.0) {
      midSpanSum += o;
      midSpanN++;
    }
  }
  return {
    nearPierN,
    midSpanN,
    nearPierAvg: nearPierN > 0 ? nearPierSum / nearPierN : 0,
    midSpanAvg: midSpanN > 0 ? midSpanSum / midSpanN : 0,
  };
}

test('S2 Canyon Bridge deck has isotropic non-degenerate UVs (no stretched AO seam band) and pier-junction vertex AO', () => {
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0.016 });
  const bridge = createCanyonBridge(mats);
  const deckGeo = bridge.userData.lod0Root.children[0].geometry;

  const { degenerateUvTris, maxAnisotropy } = measureDeckUvQuality(deckGeo);
  assert.equal(degenerateUvTris, 0, `bridge deck must have 0 degenerate UV triangles (got ${degenerateUvTris})`);
  assert.ok(
    maxAnisotropy <= 1.5,
    `bridge deck UV anisotropy must be <= 1.5 to prevent stretched armor AO bands (got ${maxAnisotropy.toFixed(2)})`
  );

  const { nearPierN, midSpanN, nearPierAvg, midSpanAvg } = measureBridgeUndersidePierAo(
    deckGeo,
    bridge.userData.pierSpanX
  );
  assert.ok(
    nearPierN > 0 && midSpanN > 0,
    `expected underside verts near piers (${nearPierN}) and midspan (${midSpanN})`
  );
  assert.ok(
    nearPierAvg > midSpanAvg + 0.04,
    `pier junction AO (${nearPierAvg.toFixed(3)}) must exceed open midspan (${midSpanAvg.toFixed(3)})`
  );
});

test('R6 contactAo: skips redundant GPU uploads while simFrozen (PAUSED_PHOTO) and invalidates on pose or setting change', () => {
  const scene = new THREE.Scene();
  const textures = buildTextures({ size: 64 });
  const settings = { aoMode: 2, aoIntensity: 1.0 };
  const ao = createContactAoSystem(scene, textures.contactAoMap, settings);
  const arwing = createArwingRig(textures);
  const arenas = createWorldArenas(scene, textures);
  arwing.shipRoot.position.set(0, 3.0, 0);
  arwing.shipRoot.updateMatrixWorld(true);

  const state = { level: 1, plateauY: 0, fsm: createFsmState() };
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);

  let uploads = 0;
  const origClear = ao.mesh.instanceMatrix.clearUpdateRanges.bind(ao.mesh.instanceMatrix);
  ao.mesh.instanceMatrix.clearUpdateRanges = () => {
    uploads++;
    return origClear();
  };

  ao.update({ arwing, arenas, state, shadowsEnabled: false });
  assert.equal(uploads, 1, 'initial frozen frame uploads once');

  for (let i = 0; i < 10; i++) ao.update({ arwing, arenas, state, shadowsEnabled: false });
  assert.equal(uploads, 1, 'steady frozen frames must skip redundant uploads');

  settings.aoIntensity = 0.6;
  ao.update({ arwing, arenas, state, shadowsEnabled: false });
  assert.equal(uploads, 2, 'changing aoIntensity invalidates frozen cache');

  arwing.shipRoot.position.x = 5.0;
  ao.update({ arwing, arenas, state, shadowsEnabled: false });
  assert.equal(uploads, 3, 'moving Arwing invalidates frozen cache');

  ao.update({ arwing: null, arenas, state: { plateauY: 2, fsm: state.fsm }, shadowsEnabled: true });

  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  ao.update({ arwing, arenas, state, shadowsEnabled: false });
  assert.equal(uploads, 4, 'unfreezing resumes per-frame updates');
});

test('R6 contactAo hardening: pushEnemy floorY respect & updateArwing plateauY waterfall drop attenuation', () => {
  const scene = new THREE.Scene();
  const textures = buildTextures({ size: 64 });
  const settings = { aoMode: 2, aoIntensity: 1.0 };
  const ao = createContactAoSystem(scene, textures.contactAoMap, settings);
  const arwing = createArwingRig(textures);
  const arenas = createWorldArenas(scene, textures);

  // 1) pushEnemy respects finite e.floorY (enemy at y = 2, floorY = 0 gets a contact blob even when state.plateauY = 14)
  const enemy = {
    kind: 'crawler',
    mesh: { visible: true, position: new THREE.Vector3(0, 2, -10) },
    floorY: 0,
    baseScale: 1,
  };
  const pool = { activeCount: 1, activeIndices: [0], slots: [enemy] };
  arenas.enemyPoolList = [pool];

  const state = { level: 1, plateauY: 14, fsm: { current: 'CORRIDOR_PLAY' } };
  arwing.shipRoot.visible = false;

  ao.update({ arwing, arenas, state, shadowsEnabled: false });
  const stats = ao.getStats();
  assert.equal(stats.enemyCount, 1, 'enemy with floorY=0 must generate contact blob despite plateauY=14');

  // 2) updateArwing in level: 3 attenuates to arwingActive === false mid-waterfall drop (plateauY = 7, ship.y = 11)
  // while remaining active at plateauY = 14 (ship.y = 18) and plateauY = 0 (ship.y = 4)
  arwing.shipRoot.visible = true;
  state.level = 3;

  // Case A: plateauY = 14, ship.y = 18 (alt = 4) -> active
  state.plateauY = 14;
  arwing.shipRoot.position.set(0, 18, 0);
  arwing.shipRoot.updateMatrixWorld(true);
  ao.update({ arwing, arenas: { enemyPoolList: [] }, state, shadowsEnabled: false });
  assert.equal(ao.getStats().arwingActive, true);

  // Case B: mid-waterfall drop: plateauY = 7, ship.y = 11 -> arwingActive === false
  state.plateauY = 7;
  arwing.shipRoot.position.set(0, 11, 0);
  arwing.shipRoot.updateMatrixWorld(true);
  ao.update({ arwing, arenas: { enemyPoolList: [] }, state, shadowsEnabled: false });
  assert.equal(ao.getStats().arwingActive, false);

  // Case C: plateauY = 0, ship.y = 4 (alt = 4) -> active
  state.plateauY = 0;
  arwing.shipRoot.position.set(0, 4, 0);
  arwing.shipRoot.updateMatrixWorld(true);
  ao.update({ arwing, arenas: { enemyPoolList: [] }, state, shadowsEnabled: false });
  assert.equal(ao.getStats().arwingActive, true);
});

test('Per-Pixel BVH AO Atlas: UV2 unwrap, R8 extraction, inspectGroupVertexAO rays, and hydration', async () => {
  const tex = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const bastion = createRadarBastion(mats);

  // 1) UV2 unwrapper + deterministic geometry hash
  const geos = bastion.userData.lod0Root.children
    .filter((c) => c.material === mats.radarBastionMat || c.material === mats.radomeMat)
    .map((c) => c.geometry);
  assert.equal(geos.length, 2);
  const h1 = hashAoAtlasGeometry(geos, 256);
  const unwrapped = unwrapAoAtlasGeometries(geos, { size: 256, gutterPx: 3 });
  assert.equal(unwrapped.geomHash, h1);
  // Normal mutation must invalidate geomHash (CI drift lock covers normals as well as positions)
  const cloneGeo = geos[0].clone();
  cloneGeo.attributes.normal.array[0] = -cloneGeo.attributes.normal.array[0] + 0.5;
  assert.notEqual(hashAoAtlasGeometry([cloneGeo, geos[1]], 256), h1);
  cloneGeo.dispose();
  assert.ok(unwrapped.charts.length > 20 && unwrapped.cmPerPx > 0);
  for (const g of geos) {
    assert.ok(g.attributes.aAoUv && g.attributes.aAoUv.count === g.attributes.position.count);
  }

  // 2) R8 extraction + fallback white R8 texture
  const fallback = createFallbackWhiteR8Texture();
  assert.equal(fallback.format, THREE.RedFormat);
  assert.equal(fallback.image.data[0], 255);
  const rgbaData = new Uint8Array([40, 0, 0, 255, 200, 0, 0, 255, 90, 0, 0, 255, 250, 0, 0, 255]);
  const rgbaTex = new THREE.DataTexture(rgbaData, 2, 2, THREE.RGBAFormat);
  const r8 = extractRedR8FromTexture(rgbaTex);
  assert.equal(r8.format, THREE.RedFormat);
  assert.equal(r8.generateMipmaps, false);
  assert.equal(r8.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(r8.mipmaps.length, 2);
  assert.equal(r8.wrapS, THREE.ClampToEdgeWrapping);
  assert.deepEqual([...r8.image.data], [40, 200, 90, 250]);
  assertSameRef(extractRedR8FromTexture(r8), r8);
  assertSameRef(extractRedR8FromTexture(null), null);

  // 3) Interactive AO debug ray inspector (Bunnell disc occlusion breakdown)
  const probe = inspectGroupVertexAO(bastion, new THREE.Vector3(0, 12.0, -4.0), {
    ...bastion.userData.aoBakeOpts,
    worldNormal: new THREE.Vector3(0, 1, 0),
  });
  assert.ok(probe && probe.origin.length === 3 && probe.normal.length === 3);
  assert.ok(probe.bakedAo >= 0 && probe.bakedAo <= 1);
  assert.ok(probe.finalAo >= 0.1 && probe.finalAo <= 1);
  assert.ok(Array.isArray(probe.rays));
  for (let i = 1; i < probe.rays.length; i++) {
    assert.ok(probe.rays[i - 1].occ >= probe.rays[i].occ, 'rays sorted by descending occlusion');
  }
  assert.equal(inspectGroupVertexAO(new THREE.Group(), new THREE.Vector3()), null);

  // 4) Async hydration binds R8 atlas & sets uBakedAoWeight=1 on radarBastionMat + radomeMat
  assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 2, 2, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateBakedAoAtlases(tex, mats, { loader: okLoader }), true);
  assert.equal(tex.s1WorldAoMap.format, THREE.RedFormat);
  assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1);
  assert.equal(mats.radomeMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1);
  assert.equal(mats.oilRigMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1);
  assertSameRef(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s1WorldAoMap);
  assertSameRef(mats.oilRigMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s1WorldAoMap);

  const failLoader = {
    load(_url, _onLoad, _onProg, onErr) {
      onErr(new Error('404'));
    },
  };
  assert.equal(await hydrateBakedAoAtlases(tex, mats, { loader: failLoader }), false);
  assert.deepEqual(validateBakedAoBindings(bastion), []);
});

test('ADR-0019: subRect exact gutter, UV2 self-gating guard & Arwing MK-IV R8 binding', async () => {
  const tex = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const bastion = createRadarBastion(mats);
  const sampleGeo = bastion.userData.lod0Root.children.find((c) => c.material === mats.radarBastionMat).geometry;
  const rgbaData = new Uint8Array([40, 0, 0, 255, 200, 0, 0, 255, 90, 0, 0, 255, 250, 0, 0, 255]);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 2, 2, THREE.RGBAFormat));
    },
  };
  assert.throws(
    () => unwrapAoAtlasGeometries([sampleGeo.clone()], { size: 2048, gutterPx: 1 }),
    /UV2 self-gating invariant violated/
  );
  const subGeo = sampleGeo.clone();
  const sub = unwrapAoAtlasGeometries([subGeo], {
    size: 512,
    gutterPx: 4,
    subRect: [0.5, 0.25, 0.5, 0.5],
  });
  assert.ok(sub.charts.length > 0 && sub.size === 256);
  const subUv = subGeo.attributes.aAoUv;
  const epsGutter = 4 / 512 - 1e-6;
  for (let i = 0; i < subUv.count; i++) {
    assert.ok(
      subUv.getX(i) >= 0.5 + epsGutter && subUv.getX(i) <= 1.0 - epsGutter,
      'subRect U must preserve exact atlas gutterPx'
    );
    assert.ok(
      subUv.getY(i) >= 0.25 + epsGutter && subUv.getY(i) <= 0.75 - epsGutter,
      'subRect V must preserve exact atlas gutterPx'
    );
  }
  subGeo.dispose();
  const rig = createArwingRig({});
  const hullGeos = rig.getBakedAoGeometries();
  assert.equal(hullGeos.length, 6);
  for (const hg of hullGeos) {
    const aAoUv = hg.attributes.aAoUv;
    assert.ok(aAoUv && aAoUv.count === hg.attributes.position.count, 'Arwing hull must expose aAoUv');
    for (let i = 0; i < aAoUv.count; i++) {
      assert.ok(
        aAoUv.getX(i) > BAKED_AO_UV_GATE_MIN && aAoUv.getX(i) < 1,
        'Arwing aAoUv.x must stay inside self-gating window'
      );
    }
  }
  const arwingTex = {};
  assert.equal(await hydrateArwingBakedAoAtlas(arwingTex, rig, { loader: okLoader }), true);
  assert.equal(arwingTex.arwingAoMap.format, THREE.RedFormat);
  assert.deepEqual(validateBakedAoBindings(rig.shipRoot), []);
  arwingTex.arwingAoMap.name = 'arwing_mk4_ao';
  assert.equal(validateBakedAoBindings(rig.shipRoot).length, 0);
  assert.equal(rig.rollSpinPivot.children[0].material.userData.bakedAoUniforms.uBakedAoWeight.value, 1);
  assertSameRef(
    rig.rollSpinPivot.children[0].material.userData.bakedAoUniforms.uBakedAoMap.value,
    arwingTex.arwingAoMap
  );
  assert.equal(rig.setBakedAoAtlas(null), 6);
  assert.equal(rig.rollSpinPivot.children[0].material.userData.bakedAoUniforms.uBakedAoWeight.value, 0);
  assertSameRef(
    rig.rollSpinPivot.children[0].material.userData.bakedAoUniforms.uBakedAoMap.value,
    FALLBACK_BAKED_AO_R8
  );
  assert.equal(bindBakedAoAtlasToMaterials([null, {}], arwingTex.arwingAoMap), 0);
});

test('Per-Pixel BVH AO Atlas: s1_oil_rig_ao UV2 tagging and binding guard', async () => {
  const tex = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const rgbaData = new Uint8Array([40, 0, 0, 255, 200, 0, 0, 255, 90, 0, 0, 255, 250, 0, 0, 255]);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 2, 2, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateBakedAoAtlases(tex, mats, { loader: okLoader }), true);
  const oilRig = createOffshoreOilRig(mats, 0);
  const oilRigMeshes = oilRig.userData.lod0Root.children.filter((c) => c.material === mats.oilRigMat);
  assert.equal(oilRigMeshes.length, 2);
  const bakedRigMeshes = oilRigMeshes.filter((m) => m.geometry.attributes.aAoUv);
  assert.equal(bakedRigMeshes.length, 1);
  assert.equal(bakedRigMeshes[0].userData.aoAtlasId, 's1_world_ao');
  assert.equal(bakedRigMeshes[0].userData.aoEntityId, 's1_oil_rig');
  assert.deepEqual(validateBakedAoBindings(oilRig), []);
  tex.s1WorldAoMap.name = 'wrong_oil_rig_ao';
  assert.equal(validateBakedAoBindings(oilRig).length, 1);
  tex.s1WorldAoMap.name = 's1_world_ao';
  // BVH inspector parity & occlusion discrimination across Oil Rig + SBX-1 (same SSOT model as bake_ao_atlases.mjs)
  const rigCrevice = inspectGroupBakedAoRays(oilRig, new THREE.Vector3(-2.9, 13.71, -0.5), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 7.5,
    sampledMapAo: 0.62,
  });
  const rigOpen = inspectGroupBakedAoRays(oilRig, new THREE.Vector3(0, 13.71, -7.2), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 7.5,
    sampledMapAo: 0.94,
  });
  assert.ok(rigCrevice && rigCrevice.mode === 'bvh-pixel' && rigCrevice.nRays === 64);
  assert.equal(rigCrevice.rays.length, 64);
  assert.equal(rigCrevice.bakedAo, 0.62);
  assert.ok(
    rigCrevice.finalAo < rigOpen.finalAo && rigCrevice.hitCount > rigOpen.hitCount,
    'cabin-base crevice must be strictly more occluded than open deck'
  );
  // WeakMap BVH cache idempotency on repeated probe
  const rigCrevice2 = inspectGroupBakedAoRays(oilRig, new THREE.Vector3(-2.9, 13.71, -0.5), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 7.5,
    sampledMapAo: 0.62,
  });
  assert.equal(rigCrevice2.finalAo, rigCrevice.finalAo);
  // SBX-1 parity check: radome foot vs exposed outer deck corner
  const bastion = createRadarBastion(mats);
  const sbxCrevice = inspectGroupBakedAoRays(bastion, new THREE.Vector3(0, 9.86, 2.7), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 6.5,
  });
  const sbxOpen = inspectGroupBakedAoRays(bastion, new THREE.Vector3(6.8, 9.86, -6.8), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 6.5,
  });
  assert.ok(sbxCrevice && sbxOpen && sbxCrevice.finalAo < sbxOpen.finalAo);
  assert.ok(BAKED_AO_MODEL_PARAMS.minAo === 0.12 && BAKED_AO_MODEL_PARAMS.hemiFloor === 0.78);
  assert.equal(inspectGroupBakedAoRays(new THREE.Group(), new THREE.Vector3()), null);
});

function assertSeaStackAoAndCollar(stack, expectedMat, foamCollarMat) {
  let rockMesh = null;
  let collarMesh = null;
  stack.traverse((o) => {
    if (!o.isMesh) return;
    if (o.material === expectedMat) rockMesh = o;
    if (o.material === foamCollarMat) collarMesh = o;
  });
  assert.ok(rockMesh && rockMesh.geometry.attributes.aAoUv);
  assert.equal(rockMesh.userData.aoAtlasId, 's1_world_ao');
  assert.equal(rockMesh.userData.aoEntityId, 's1_sea_stacks');
  assert.ok(collarMesh && !collarMesh.geometry.attributes.aAoUv);
  assert.ok(collarMesh.geometry.attributes.position.count > 20, 'contour collar must have geometry');
}

function assertSeaStackGeoInvariants(g) {
  assert.equal(g.userData.aoAtlasId, 's1_world_ao');
  assert.equal(g.userData.aoEntityId, 's1_sea_stacks');
  const tris = g.attributes.position.count / 3;
  assert.ok(tris >= 350 && tris <= 650, `Sea-stack tri count ${tris} out of [350, 650]`);
  const aUv = g.attributes.aAoUv;
  assert.ok(aUv && aUv.count > 0);
  for (let i = 0; i < aUv.count; i++) {
    const u = aUv.getX(i);
    assert.ok(u > BAKED_AO_UV_GATE_MIN && u < 1, `aAoUv u=${u} must be within gate`);
  }
}

test('Per-Pixel BVH AO Atlas: s1_sea_stacks_ao UV2, InstancedMesh binding & foot/summit BVH discrimination', async () => {
  const tex = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const rgbaData = new Uint8Array([50, 0, 0, 255, 210, 0, 0, 255, 100, 0, 0, 255, 240, 0, 0, 255]);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 2, 2, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateBakedAoAtlases(tex, mats, { loader: okLoader }), true);

  const geos = getSeaStackBakedAoGeometries();
  assert.equal(geos.length, 4, 'S1 Sea-Stacks must expose 4 coastal variants');
  const [tallGeo, , monolithGeo, undercutGeo] = geos;
  for (const g of geos) assertSeaStackGeoInvariants(g);

  // Verify stepped coastal monolith (idx 2) is a solid multi-tier peak with broad tidal base
  monolithGeo.computeBoundingBox();
  const mBox = monolithGeo.boundingBox;
  assert.ok(mBox.max.y >= 21, `tallMonolith max.y=${mBox.max.y} must reach >= 21 m`);
  assert.ok(mBox.max.x - mBox.min.x >= 7, 'tallMonolith must span broad clustered pillars');

  const stackTall = createSeaStack(mats, true, 0, false);
  assert.ok(undercutGeo.attributes.color && undercutGeo.attributes.normal);
  for (const [st, expectedMat] of [
    [stackTall, mats.reliefRockMat],
    [createSeaStack(mats, false, 0, false), mats.reliefRockMat],
    [createSeaStack(mats, true, 1, true), mats.reliefRockDarkMat],
    [createSeaStack(mats, false, 1, false), mats.reliefRockMat],
  ]) {
    assertSeaStackAoAndCollar(st, expectedMat, mats.foamCollarMat);
  }

  assert.deepEqual(validateBakedAoBindings(stackTall), []);
  tex.s1WorldAoMap.name = 'wrong_sea_stacks_ao';
  assert.ok(validateBakedAoBindings(stackTall).length >= 1);
  tex.s1WorldAoMap.name = 's1_world_ao';

  const worldGroup = new THREE.Group();
  spawnCorridorScenery(worldGroup, mats);
  assert.deepEqual(validateBakedAoBindings(worldGroup), []);
  tex.s1WorldAoMap.name = 'wrong_sea_stacks_ao';
  const mismatches = validateBakedAoBindings(worldGroup);
  assert.ok(mismatches.length >= 2, 'should flag at least tall and short instanced sea stacks');
  tex.s1WorldAoMap.name = 's1_world_ao';

  const tPos = tallGeo.attributes.position;
  const tNorm = tallGeo.attributes.normal;
  let [footIdx, summitIdx, bestSummitY] = [-1, 0, -Infinity];
  for (let i = 0; i < tPos.count; i++) {
    const y = tPos.getY(i);
    if (y > bestSummitY) [bestSummitY, summitIdx] = [y, i];
    if (footIdx < 0 && y > 0.2 && y < 1.2 && Math.abs(tNorm.getY(i)) < 0.5) footIdx = i;
  }
  const foot = inspectGroupBakedAoRays(
    stackTall,
    new THREE.Vector3(tPos.getX(footIdx), tPos.getY(footIdx), tPos.getZ(footIdx)),
    {
      worldNormal: new THREE.Vector3(tNorm.getX(footIdx), tNorm.getY(footIdx), tNorm.getZ(footIdx)).normalize(),
      maxDist: 6.0,
      groundPlane: { y: 0, strength: 0.48 },
    }
  );
  const summit = inspectGroupBakedAoRays(
    stackTall,
    new THREE.Vector3(tPos.getX(summitIdx), tPos.getY(summitIdx), tPos.getZ(summitIdx)),
    {
      worldNormal: new THREE.Vector3(
        tNorm.getX(summitIdx),
        tNorm.getY(summitIdx),
        tNorm.getZ(summitIdx)
      ).normalize(),
      maxDist: 6.0,
      groundPlane: { y: 0, strength: 0.48 },
    }
  );
  assert.ok(foot && summit && foot.mode === 'bvh-pixel');
  assert.ok(foot.finalAo < summit.finalAo, 'Sea stack waterline foot must be strictly darker than sunlit summit');
});

test('Per-Pixel BVH AO Atlas: s1_boss_iron_bastion_ao UV2, shared-material UV2 self-gating & BVH discrimination', async () => {
  const tex = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const rgbaData = new Uint8Array(4 * 4 * 4).fill(200);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 4, 4, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateBakedAoAtlases(tex, mats, { loader: okLoader }), true);

  const [hullGeo, armorGeo, yellowGeo] = getIronBastionBakedAoGeometries();
  assert.equal(hullGeo.userData.aoAtlasId, 's1_world_ao');
  assert.equal(armorGeo.userData.aoAtlasId, 's1_world_ao');
  assert.equal(yellowGeo.userData.aoAtlasId, 's1_world_ao');
  assert.equal(hullGeo.userData.aoEntityId, 's1_boss_iron_bastion');
  for (const g of [hullGeo, armorGeo, yellowGeo]) {
    const aUv = g.attributes.aAoUv;
    assert.ok(aUv && aUv.count > 0);
    for (let i = 0; i < aUv.count; i++) {
      const u = aUv.getX(i);
      assert.ok(u > BAKED_AO_UV_GATE_MIN && u < 1);
    }
  }

  const boss1 = createIronBastionBoss(mats);
  assert.deepEqual(validateBakedAoBindings(boss1.root), []);

  const goliath = createCanyonGoliathBoss(mats);
  assert.deepEqual(
    validateBakedAoBindings(goliath.root),
    [],
    'shared material without aAoUv must not trigger binding errors'
  );

  const untaggedGeo = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  untaggedGeo.setAttribute(
    'aAoUv',
    new THREE.Float32BufferAttribute(new Float32Array(untaggedGeo.attributes.position.count * 2).fill(0.25), 2)
  );
  const untaggedMesh = new THREE.Mesh(untaggedGeo, mats.darkDeckMat);
  assert.equal(
    validateBakedAoBindings(untaggedMesh).length,
    1,
    'untagged aAoUv mesh on hydrated material must fail guard'
  );
  untaggedGeo.dispose();

  boss1.root.updateMatrixWorld(true);
  const crevicePt = boss1.carrierHull.localToWorld(new THREE.Vector3(0.5, 9.05, 16));
  const foreDeckPt = boss1.carrierHull.localToWorld(new THREE.Vector3(0, 9.05, -18));
  const crevice = inspectGroupBakedAoRays(boss1.carrierHull, crevicePt, {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 7.5,
    groundPlane: { y: 0, strength: 0.42 },
  });
  const foreDeck = inspectGroupBakedAoRays(boss1.carrierHull, foreDeckPt, {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 7.5,
    groundPlane: { y: 0, strength: 0.42 },
  });
  assert.ok(
    crevice && foreDeck && crevice.hitCount > foreDeck.hitCount && crevice.finalAo < foreDeck.finalAo,
    `tower-base crevice (${crevice?.finalAo?.toFixed(2)}, ${crevice?.hitCount} hits) must be strictly more occluded than open fore-deck (${foreDeck?.finalAo?.toFixed(2)}, ${foreDeck?.hitCount} hits)`
  );
});

test('Per-Pixel BVH AO Atlas: S1 enemies (xfoil, skimmer, frigate) 128² R8 binding & dmgMat uniform sharing', async () => {
  const tex = buildTextures({ size: 64 });
  const enemyMats = getS1EnemyBakedAoMaterials(tex);
  const rgbaData = new Uint8Array(4 * 4 * 4).fill(180);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 4, 4, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateS1EnemyBakedAoAtlases(tex, enemyMats, { loader: okLoader }), true);
  assert.equal(tex.s1EnemiesAoMap.generateMipmaps, false);
  assert.equal(tex.s1EnemiesAoMap.mipmaps.length, 0);

  const geos = getS1EnemyBakedAoGeometries();
  for (const groupGeos of Object.values(geos)) {
    for (const g of groupGeos) {
      const aUv = g.attributes.aAoUv;
      assert.ok(aUv && aUv.count > 0);
      for (let i = 0; i < aUv.count; i++) {
        const u = aUv.getX(i);
        assert.ok(u > BAKED_AO_UV_GATE_MIN && u < 1);
      }
    }
  }

  const xfoil = createXFoilMesh(tex);
  const skimmer = createHydroSkimmerMesh(tex);
  const frigate = createFrigateMesh(tex);

  assert.deepEqual(validateBakedAoBindings(xfoil), []);
  assert.deepEqual(validateBakedAoBindings(skimmer), []);
  assert.deepEqual(validateBakedAoBindings(frigate), []);

  syncEnemyDamageVisuals({
    mesh: xfoil,
    hitFlash: 0.08,
    scorch: 0.8,
    detachedMask: 2,
  });
  const dmgBinding = xfoil.userData.damageRig.bindings[0];
  assert.equal(dmgBinding.dmgMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
  assertSameRef(dmgBinding.dmgMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s1EnemiesAoMap);
});

function assertAoGeosValid(geos, expectedAtlasId = null) {
  for (const g of geos) {
    if (expectedAtlasId) assert.equal(g.userData.aoAtlasId, expectedAtlasId);
    const aUv = g.attributes.aAoUv;
    assert.ok(aUv && aUv.count > 0);
    for (let i = 0; i < aUv.count; i++) {
      const u = aUv.getX(i);
      assert.ok(u > BAKED_AO_UV_GATE_MIN && u < 1);
    }
  }
}

const coplanarVertKey = (v) => `${Math.round(v.x * 500)},${Math.round(v.y * 500)},${Math.round(v.z * 500)}`;

function buildEdgeTriMap(tris) {
  const edgeTris = new Map();
  for (let ti = 0; ti < tris.length; ti++) {
    const p = tris[ti].p;
    for (let e = 0; e < 3; e++) {
      const [ka, kb] = [coplanarVertKey(p[e]), coplanarVertKey(p[(e + 1) % 3])];
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const list = edgeTris.get(key) || [];
      list.push(ti);
      edgeTris.set(key, list);
    }
  }
  return edgeTris;
}

function countCoplanarChartSplits(unwrap) {
  const triChart = new Int32Array(unwrap.tris.length);
  for (const ch of unwrap.charts) for (const ti of ch.members) triChart[ti] = ch.id;
  let splits = 0;
  for (const pair of buildEdgeTriMap(unwrap.tris).values()) {
    if (pair.length !== 2) continue;
    const [a, b] = pair;
    const isSplit =
      unwrap.tris[a].gi === unwrap.tris[b].gi &&
      triChart[a] !== triChart[b] &&
      unwrap.tris[a].fn.dot(unwrap.tris[b].fn) > 0.995;
    if (isSplit) splits++;
  }
  return splits;
}

function findFootAndSummitIndices(geo) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  let [footIdx, summitIdx, bestY] = [-1, 0, -Infinity];
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y > bestY) [bestY, summitIdx] = [y, i];
    if (footIdx < 0 && y > 0.2 && y < 1.5 && Math.abs(norm.getY(i)) < 0.5) footIdx = i;
  }
  return { footIdx, summitIdx, pos, norm };
}

test('Per-Pixel BVH AO Atlas: S2 Scenery (cliff, butte, boulder, bridge) UV2, InstancedMesh, guards & BVH', async () => {
  const tex = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const rgbaData = new Uint8Array(4 * 4 * 4).fill(200);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 4, 4, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateBakedAoAtlases(tex, mats, { loader: okLoader }), true);
  assert.equal(await hydratePhotogrammetryCanyonTextures(tex, mats, { loader: okLoader }), true);

  assertAoGeosValid(getCanyonCliffBakedAoGeometries(), 's2_world_ao');
  assertAoGeosValid(getDesertButteBakedAoGeometries(), 's2_world_ao');
  assertAoGeosValid(getRiverBoulderBakedAoGeometries(), 's2_compact_ao');
  assertAoGeosValid(getCanyonBridgeBakedAoGeometries(), 's2_world_ao');

  assert.equal(tex.s2CompactAoMap.generateMipmaps, false);
  assert.equal(tex.s2CompactAoMap.mipmaps.length, 0);
  assert.equal(tex.s2WorldAoMap.generateMipmaps, false);
  assert.equal(tex.s2WorldAoMap.mipmaps.length, BAKED_AO_MIP_LEVELS);
  assert.equal(tex.s2WorldAoMap.minFilter, THREE.LinearMipmapLinearFilter);
  assert.ok(tex.rockS2HeightMap);
  assertSameRef(mats.canyonRockMat.userData.reliefHeightUniform.value, tex.rockS2HeightMap);
  assertSameRef(mats.canyonButteMat.userData.reliefHeightUniform.value, tex.rockS2HeightMap);
  assertSameRef(mats.canyonBoulderMat.userData.reliefHeightUniform.value, tex.rockS2HeightMap);

  const cliff = createCanyonCliff(mats, 0);
  const butte = createDesertButte(mats, true);
  const boulder = createRiverBoulder(mats);
  const bridge = createCanyonBridge(mats);
  for (const g of [cliff, butte, boulder, bridge]) assert.deepEqual(validateBakedAoBindings(g), []);

  const worldProps = new THREE.Group();
  assert.ok(spawnCanyonScenery(worldProps, mats).length > 0);
  assert.deepEqual(validateBakedAoBindings(worldProps), []);

  const badBoulder = createRiverBoulder(mats);
  badBoulder.children[0].userData.aoAtlasId = 'wrong_atlas';
  assert.equal(validateBakedAoBindings(badBoulder).length, 1);

  const untaggedGeo = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  untaggedGeo.setAttribute(
    'aAoUv',
    new THREE.Float32BufferAttribute(new Float32Array(untaggedGeo.attributes.position.count * 2).fill(0.25), 2)
  );
  assert.equal(validateBakedAoBindings(new THREE.Mesh(untaggedGeo, mats.canyonRockMat)).length, 1);
  untaggedGeo.dispose();

  const {
    footIdx,
    summitIdx,
    pos: cPos,
    norm: cNorm,
  } = findFootAndSummitIndices(getCanyonCliffBakedAoGeometries()[0]);
  const foot = inspectGroupBakedAoRays(
    cliff,
    new THREE.Vector3(cPos.getX(footIdx), cPos.getY(footIdx), cPos.getZ(footIdx)),
    {
      worldNormal: new THREE.Vector3(cNorm.getX(footIdx), cNorm.getY(footIdx), cNorm.getZ(footIdx)).normalize(),
      maxDist: 6.5,
      groundPlane: { y: 0, strength: 0.45 },
    }
  );
  const summit = inspectGroupBakedAoRays(
    cliff,
    new THREE.Vector3(cPos.getX(summitIdx), cPos.getY(summitIdx), cPos.getZ(summitIdx)),
    {
      worldNormal: new THREE.Vector3(
        cNorm.getX(summitIdx),
        cNorm.getY(summitIdx),
        cNorm.getZ(summitIdx)
      ).normalize(),
      maxDist: 6.5,
      groundPlane: { y: 0, strength: 0.45 },
    }
  );
  assert.ok(
    foot && summit && foot.finalAo < summit.finalAo,
    'canyon cliff waterline foot must be darker than summit'
  );

  bridge.updateMatrixWorld(true);
  const underDeck = inspectGroupBakedAoRays(bridge, new THREE.Vector3(17.5, 14.3, 1.5), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 7.5,
    groundPlane: { y: 0, strength: 0.4 },
  });
  const openDeck = inspectGroupBakedAoRays(bridge, new THREE.Vector3(0, 16.0, 0), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 7.5,
    groundPlane: { y: 0, strength: 0.4 },
  });
  assert.ok(
    underDeck && openDeck && underDeck.hitCount > openDeck.hitCount && underDeck.finalAo < openDeck.finalAo,
    'bridge under-deck pier junction must be strictly more occluded than open top deck'
  );

  const brClones = getCanyonBridgeBakedAoGeometries().map((g) => g.clone());
  const brUnwrap = unwrapAoAtlasGeometries(brClones, { size: 256, gutterPx: 3 });
  assert.equal(
    countCoplanarChartSplits(brUnwrap),
    0,
    'Canyon Bridge must have 0 coplanar quad splits across UV2 charts'
  );
  for (const g of brClones) g.dispose();

  // Explicit contract guard: indexed geometries must throw instead of silently reading phantom triangles
  const indexedBox = new THREE.BoxGeometry(1, 1, 1);
  assert.throws(() => unwrapAoAtlasGeometries([indexedBox], { size: 128, gutterPx: 2 }), /non-indexed/i);
  indexedBox.dispose();
});

test('Per-Pixel BVH AO Atlas: s2_boss_canyon_goliath_ao UV2, S1 isolation & BVH discrimination', async () => {
  const tex = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const rgbaData = new Uint8Array(4 * 4 * 4).fill(200);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 4, 4, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateBakedAoAtlases(tex, mats, { loader: okLoader }), true);

  const goliathGeos = getCanyonGoliathBakedAoGeometries();
  assert.equal(goliathGeos.length, 5);
  for (const g of goliathGeos) {
    assert.equal(g.userData.aoAtlasId, 's2_world_ao');
    assert.equal(g.userData.aoEntityId, 's2_boss_canyon_goliath');
    const aUv = g.attributes.aAoUv;
    assert.ok(aUv && aUv.count > 0);
    for (let i = 0; i < aUv.count; i++) {
      const u = aUv.getX(i);
      assert.ok(u > BAKED_AO_UV_GATE_MIN && u < 1);
    }
  }
  assert.notEqual(mats.goliathDeckMat, mats.darkDeckMat);
  assert.notEqual(mats.goliathYellowMat, mats.yellowModuleMat);
  assert.notEqual(mats.goliathArmorMat, mats.canyonBridgeMat);
  assert.equal(tex.s2WorldAoMap.mipmaps.length, BAKED_AO_MIP_LEVELS);

  const goliath = createCanyonGoliathBoss(mats);
  assert.deepEqual(validateBakedAoBindings(goliath.root), []);

  // BVH discrimination on real Canyon Goliath hullRig vertices via localToWorld
  goliath.root.updateMatrixWorld(true);
  const [, darkGeo, , mesaGeo] = goliathGeos;
  const mPos = mesaGeo.attributes.position;
  const mNorm = mesaGeo.attributes.normal;
  let [topIdx, bestTopY] = [0, -Infinity];
  for (let i = 0; i < mPos.count; i++) {
    if (mPos.getY(i) > bestTopY) [bestTopY, topIdx] = [mPos.getY(i), i];
  }
  const crevicePt = goliath.hullRig.localToWorld(new THREE.Vector3(1.15, 1.15, 0.2));
  const creviceNorm = new THREE.Vector3(1, 1, 0).normalize().transformDirection(goliath.hullRig.matrixWorld);
  const exposedPt = goliath.hullRig.localToWorld(
    new THREE.Vector3(mPos.getX(topIdx), mPos.getY(topIdx), mPos.getZ(topIdx))
  );
  const exposedNorm = new THREE.Vector3(mNorm.getX(topIdx), mNorm.getY(topIdx), mNorm.getZ(topIdx))
    .normalize()
    .transformDirection(goliath.hullRig.matrixWorld);
  assert.ok(darkGeo.attributes.position.count > 0);
  const crevice = inspectGroupBakedAoRays(goliath.hullRig, crevicePt, {
    worldNormal: creviceNorm,
    maxDist: 7.5,
    groundPlane: null,
  });
  const exposed = inspectGroupBakedAoRays(goliath.hullRig, exposedPt, {
    worldNormal: exposedNorm,
    maxDist: 7.5,
    groundPlane: null,
  });
  assert.ok(
    crevice && exposed && crevice.hitCount > exposed.hitCount && crevice.finalAo < exposed.finalAo,
    `goliath beam-hull crevice (${crevice?.finalAo?.toFixed(2)}, ${crevice?.hitCount} hits) must be darker than exposed pod crest (${exposed?.finalAo?.toFixed(2)}, ${exposed?.hitCount} hits)`
  );
});

test('Per-Pixel BVH AO Atlas: S2 enemies (crawler, gunship, interceptor) 128² R8, dmgMat & BVH', async () => {
  const tex = buildTextures({ size: 64 });
  const enemyMats = getS2EnemyBakedAoMaterials(tex);
  const rgbaData = new Uint8Array(4 * 4 * 4).fill(180);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 4, 4, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateS2EnemyBakedAoAtlases(tex, enemyMats, { loader: okLoader }), true);
  assert.equal(tex.s2CompactAoMap.generateMipmaps, false);
  assert.equal(tex.s2CompactAoMap.mipmaps.length, 0);

  const geos = getS2EnemyBakedAoGeometries(tex);
  for (const groupGeos of Object.values(geos)) {
    for (const g of groupGeos) {
      const aUv = g.attributes.aAoUv;
      assert.ok(aUv && aUv.count > 0);
      for (let i = 0; i < aUv.count; i++) {
        const u = aUv.getX(i);
        assert.ok(u > BAKED_AO_UV_GATE_MIN && u < 1);
      }
    }
  }

  const crawler = createCrawlerMesh(tex);
  const gunship = createGunshipMesh(tex);
  const interceptor = createInterceptorMesh(tex);
  for (const m of [crawler, gunship, interceptor]) assert.deepEqual(validateBakedAoBindings(m), []);

  syncEnemyDamageVisuals({ mesh: gunship, hitFlash: 0.1, scorch: 0.5, detachedMask: 3 });
  const dmgBindings = gunship.userData.damageRig.bindings;
  assert.equal(dmgBindings.length, 2);
  for (const b of dmgBindings) {
    assert.equal(b.dmgMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
    assertSameRef(b.dmgMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s2CompactAoMap);
  }

  // BVH discrimination on Crawler (turret-hull joint vs open turret crown)
  crawler.updateMatrixWorld(true);
  const joint = inspectGroupBakedAoRays(crawler, new THREE.Vector3(0.7, 0.85, 0), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 2.8,
    groundPlane: null,
  });
  const crown = inspectGroupBakedAoRays(crawler, new THREE.Vector3(0, 1.38, 0), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 2.8,
    groundPlane: null,
  });
  assert.ok(
    joint && crown && joint.hitCount > crown.hitCount && joint.finalAo < crown.finalAo,
    'crawler turret-hull joint must be strictly more occluded than open turret crown'
  );
});

test('Per-Pixel BVH AO Atlas: S3 scenery (7 independent maps), InstancedMesh, rebindS3 & BVH discrimination', async () => {
  const tex = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const rgbaData = new Uint8Array(4 * 4 * 4).fill(190);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 4, 4, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateBakedAoAtlases(tex, mats, { loader: okLoader }), true);

  assert.equal(tex.s3WorldAoMap.generateMipmaps, false);
  assert.equal(tex.s3WorldAoMap.mipmaps.length, BAKED_AO_MIP_LEVELS);
  assert.equal(tex.floodedSnagsAoMap.generateMipmaps, false);
  assert.equal(tex.floodedSnagsAoMap.mipmaps.length, 0);
  assert.equal(tex.riversideCarbetAoMap.mipmaps.length, BAKED_AO_MIP_LEVELS);
  assert.equal(tex.riverRaftAoMap.generateMipmaps, false);
  assert.equal(tex.riverRaftAoMap.mipmaps.length, 0);

  const getters = [
    ['s3_world_ao', 's3_jungle_bank', getJungleBankBakedAoGeometries(), 12],
    ['s3_flooded_snags_ao', 's3_flooded_snags', getFloodedSnagsBakedAoGeometries(), 1],
    ['s3_world_ao', 's3_jungle_islet', getJungleIsletBakedAoGeometries(), 6],
    ['s3_riverside_carbet_ao', 's3_riverside_carbet', getRiversideCarbetBakedAoGeometries(), 6],
    ['s3_river_raft_ao', 's3_river_raft', getRiverRaftBakedAoGeometries(), 7],
    ['s3_world_ao', 's3_jungle_arch', getJungleArchBakedAoGeometries(), 4],
    ['s3_world_ao', 's3_waterfall_plateau', getWaterfallPlateauBakedAoGeometries(), 4],
  ];
  for (const [atlasId, entityId, geos, expectedLen] of getters) {
    assert.equal(geos.length, expectedLen, `${entityId} geometry count`);
    for (const g of geos) {
      assert.equal(g.userData.aoAtlasId, atlasId);
      assert.equal(g.userData.aoEntityId, entityId);
      const aUv = g.attributes.aAoUv;
      assert.ok(aUv && aUv.count > 0, `${entityId} aAoUv present`);
      for (let i = 0; i < aUv.count; i++) {
        const u = aUv.getX(i);
        assert.ok(u > BAKED_AO_UV_GATE_MIN && u < 1, `${entityId} u=${u}`);
      }
    }
  }

  const builders = [
    createJungleBank(mats, 0, false),
    createJungleBank(mats, 1, false),
    createJungleBank(mats, 2, false),
    createJungleBank(mats, 1, true),
    createJungleBankReflectionProxy(mats, 0, false),
    createFloodedSnags(mats, 0),
    createFloodedSnags(mats, 1),
    createJungleIslet(mats, 0),
    createJungleIslet(mats, 1),
    createJungleIsletReflectionProxy(mats, 0),
    createRiversideCarbet(mats, 0),
    createRiversideCarbet(mats, 1),
    createRiverRaft(mats, 0),
    createRiverRaft(mats, 1),
    createJungleArch(mats),
    createWaterfallPlateau(mats),
    createBossWaterfallBackdrop(mats),
  ];
  for (const grp of builders) assert.deepEqual(validateBakedAoBindings(grp), []);
  // Exercise material-fallback paths cleanly (minimal S3 mat subset without dedicated keys)
  const minMats = {
    jungleTrunkMat: mats.jungleTrunkMat,
    jungleCanopyDeepMat: mats.jungleCanopyDeepMat,
    jungleCanopyMidMat: mats.jungleCanopyMidMat,
    jungleCanopySunMat: mats.jungleCanopySunMat,
    jungleMossRockMat: mats.jungleMossRockMat,
    jungleWaterFoamMat: mats.jungleWaterFoamMat,
    jungleMistMat: mats.jungleMistMat,
  };
  for (const grp of [
    createJungleIslet(minMats, 0),
    createRiversideCarbet(minMats, 0),
    createRiverRaft(minMats, 0),
    createRiverRaft(minMats, 1),
    createJungleArch(minMats),
    createWaterfallPlateau(minMats),
  ]) {
    assert.ok(grp.children.length > 0);
  }

  const worldGrp = new THREE.Group();
  const spawned = spawnJungleScenery(worldGrp, mats);
  assert.ok(spawned.instancedMeshes.length > 0);
  assert.deepEqual(validateBakedAoBindings(worldGrp), []);

  // Negative test: untagged mesh carrying aAoUv on hydrated S3 material must fail guard
  const badGeo = getFloodedSnagsBakedAoGeometries()[0].clone();
  delete badGeo.userData.aoAtlasId;
  const badMesh = new THREE.Mesh(badGeo, mats.jungleSnagMat);
  assert.ok(validateBakedAoBindings(badMesh).length > 0, 'untagged S3 mesh with aAoUv must fail guard');
  badGeo.dispose();

  // Deferred S3 texture rebind must hydrate all dedicated S3 Phase 1 materials
  const deferredTex = buildTextures({ size: 64, deferSector3: true });
  const deferredMats = createMaterialLibrary(deferredTex, { value: 0 });
  assertNotSameRef(deferredMats.isletCanopyDeepMat.map, tex.foliageMap);
  assertNotSameRef(deferredMats.carbetTrunkMat.map, tex.barkMap);
  assertNotSameRef(deferredMats.raftPlankMat.map, tex.barkMap);
  assertNotSameRef(deferredMats.archCanopyMidMat.map, tex.foliageMap);
  assertNotSameRef(deferredMats.waterfallCanopySunMat.map, tex.foliageMap);
  assert.equal(rebindSector3MaterialTextures(deferredMats, tex), true);
  assertSameRef(deferredMats.isletCanopyDeepMat.map, tex.foliageMap);
  assertSameRef(deferredMats.isletEarthMat.map, tex.foliageMap);
  assertSameRef(deferredMats.carbetTrunkMat.map, tex.barkMap);
  assertSameRef(deferredMats.raftPlankMat.map, tex.barkMap);
  assertSameRef(deferredMats.archCanopyMidMat.map, tex.foliageMap);
  assertSameRef(deferredMats.waterfallCanopySunMat.map, tex.foliageMap);

  // BVH discrimination on real Riverside Carbet vertices (under-floor deck recess vs exposed roof ridge)
  const carbet = createRiversideCarbet(mats, 0);
  carbet.updateMatrixWorld(true);
  const underDeck = inspectGroupBakedAoRays(carbet, new THREE.Vector3(-0.5, 1.85, 0), {
    worldNormal: new THREE.Vector3(0, -1, 0),
    maxDist: 5.0,
    groundPlane: { y: 0, strength: 0.44 },
  });
  const roofTop = inspectGroupBakedAoRays(carbet, new THREE.Vector3(-0.58, 6.02, 0), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 5.0,
    groundPlane: { y: 0, strength: 0.44 },
  });
  assert.ok(
    underDeck && roofTop && underDeck.hitCount > roofTop.hitCount && underDeck.finalAo < roofTop.finalAo,
    'carbet under-deck recess must be strictly more occluded than open roof ridge'
  );
});

test('Per-Pixel BVH AO Atlas: s3_boss_amazon_boa_ao UV2, spineInsts tagging & BVH discrimination', async () => {
  const tex = buildTextures({ size: 64 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const rgbaData = new Uint8Array(4 * 4 * 4).fill(195);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 4, 4, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateBakedAoAtlases(tex, mats, { loader: okLoader }), true);
  assert.equal(tex.bossAmazonBoaAoMap.generateMipmaps, false);
  assert.equal(tex.bossAmazonBoaAoMap.mipmaps.length, BAKED_AO_MIP_LEVELS);

  const boaEntries = getAmazonBoaBakedAoGeometries();
  assert.equal(boaEntries.length, 8);
  for (const e of boaEntries) {
    assert.equal(e.geometry.userData.aoAtlasId, 's3_boss_amazon_boa_ao');
    const aUv = e.geometry.attributes.aAoUv;
    assert.ok(aUv && aUv.count > 0);
    for (let i = 0; i < aUv.count; i++) {
      const u = aUv.getX(i);
      assert.ok(u > BAKED_AO_UV_GATE_MIN && u < 1);
    }
  }

  const boa = createAmazonBoaBoss(mats);
  assert.deepEqual(validateBakedAoBindings(boa.root), []);
  assert.equal(boa.spineInsts[0].userData.aoAtlasId, 's3_boss_amazon_boa_ao');
  assert.equal(boa.spineInsts[1].userData.aoAtlasId, 's3_boss_amazon_boa_ao');
  assert.equal(boa.spineInsts[2].userData.aoAtlasId, 's3_boss_amazon_boa_ao');
  assert.equal(boa.spineInsts[3].userData.aoAtlasId, undefined);

  // Real-vertex BVH discrimination on Boa headGroup (mouth cavity between jaws vs highest horn crest vertex)
  boa.root.updateMatrixWorld(true);
  const saddlePos = boaEntries[2].geometry.attributes.position;
  let [topIdx, bestTopY] = [0, -Infinity];
  for (let i = 0; i < saddlePos.count; i++) {
    if (saddlePos.getY(i) > bestTopY) [bestTopY, topIdx] = [saddlePos.getY(i), i];
  }
  const mouthPt = boa.lowerJaw.localToWorld(new THREE.Vector3(0, 0.16, 2.2));
  const mouthN = new THREE.Vector3(0, 1, 0).transformDirection(boa.lowerJaw.matrixWorld);
  const crestPt = boa.upperJaw.localToWorld(
    new THREE.Vector3(saddlePos.getX(topIdx), saddlePos.getY(topIdx), saddlePos.getZ(topIdx))
  );
  const crestN = new THREE.Vector3(0, 1, 0).transformDirection(boa.upperJaw.matrixWorld);
  const mouth = inspectGroupBakedAoRays(boa.headGroup, mouthPt, {
    worldNormal: mouthN,
    maxDist: 5.5,
    groundPlane: null,
  });
  const crest = inspectGroupBakedAoRays(boa.headGroup, crestPt, {
    worldNormal: crestN,
    maxDist: 5.5,
    groundPlane: null,
  });
  assert.ok(
    mouth && crest && mouth.hitCount > crest.hitCount && mouth.finalAo < crest.finalAo,
    `boa inner mouth cavity (${mouth?.finalAo?.toFixed(2)}, ${mouth?.hitCount} hits) must be strictly more occluded than open horn crest (${crest?.finalAo?.toFixed(2)}, ${crest?.hitCount} hits)`
  );
});

test('Per-Pixel BVH AO Atlas: S3 enemies (toucan, macaw, caiman, spider) 128² R8, dmgMat & BVH', async () => {
  const tex = buildTextures({ size: 64 });
  const enemyMats = getS3EnemyBakedAoMaterials(tex);
  const rgbaData = new Uint8Array(4 * 4 * 4).fill(180);
  const okLoader = {
    load(_url, onLoad) {
      onLoad(new THREE.DataTexture(rgbaData, 4, 4, THREE.RGBAFormat));
    },
  };
  assert.equal(await hydrateS3EnemyBakedAoAtlases(tex, enemyMats, { loader: okLoader }), true);
  assert.equal(tex.s3EnemiesAoMap.generateMipmaps, false);
  assert.equal(tex.s3EnemiesAoMap.mipmaps.length, 0);
  assertNotSameRef(
    enemyMats.macaw[4],
    enemyMats.spider[2],
    'macawDarkMat must be isolated from spider darkMetalMat'
  );

  const geos = getS3EnemyBakedAoGeometries(tex);
  for (const entries of Object.values(geos)) {
    for (const e of entries) {
      const g = e.geometry || e;
      const aUv = g.attributes.aAoUv;
      assert.ok(aUv && aUv.count > 0);
      for (let i = 0; i < aUv.count; i++) {
        const u = aUv.getX(i);
        assert.ok(u > BAKED_AO_UV_GATE_MIN && u < 1);
      }
    }
  }

  const toucan = createWaspMesh(tex, 0);
  const macaw = createWaspMesh(tex, 1);
  const caiman = createPiranhaMesh(tex);
  const spider = createCaymanMesh(tex);
  for (const m of [toucan, macaw, caiman, spider]) assert.deepEqual(validateBakedAoBindings(m), []);

  syncEnemyDamageVisuals({ mesh: spider, hitFlash: 0.1, scorch: 0.5, detachedMask: 2 });
  assert.equal(spider.userData.damageRig.bindings.length, 6);
  for (const b of spider.userData.damageRig.bindings) {
    assert.equal(b.dmgMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
    assertSameRef(b.dmgMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s3EnemiesAoMap);
  }

  // BVH discrimination on Spider (under-abdomen leg junction vs exposed dorsal cap)
  spider.updateMatrixWorld(true);
  const under = inspectGroupBakedAoRays(spider, new THREE.Vector3(0, -0.65, 0), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 3.2,
    groundPlane: null,
  });
  const top = inspectGroupBakedAoRays(spider, new THREE.Vector3(0, 1.85, 0), {
    worldNormal: new THREE.Vector3(0, 1, 0),
    maxDist: 3.2,
    groundPlane: null,
  });
  assert.ok(
    under && top && under.hitCount > top.hitCount && under.finalAo < top.finalAo,
    'spider under-abdomen junction must be strictly more occluded than open dorsal cap'
  );
});

function rasterizeTriNoOverlap(px, py, size, chId, owner, label) {
  const den = (py[1] - py[2]) * (px[0] - px[2]) + (px[2] - px[1]) * (py[0] - py[2]);
  if (Math.abs(den) < 1e-6) return 0;
  const inv = 1 / den;
  const [x0, x1] = [Math.max(0, Math.floor(Math.min(...px))), Math.min(size - 1, Math.ceil(Math.max(...px)))];
  const [y0, y1] = [Math.max(0, Math.floor(Math.min(...py))), Math.min(size - 1, Math.ceil(Math.max(...py)))];
  for (let iy = y0; iy <= y1; iy++) {
    for (let ix = x0; ix <= x1; ix++) {
      const [sx, sy] = [ix + 0.5, iy + 0.5];
      const w0 = ((py[1] - py[2]) * (sx - px[2]) + (px[2] - px[1]) * (sy - py[2])) * inv;
      const w1 = ((py[2] - py[0]) * (sx - px[2]) + (px[0] - px[2]) * (sy - py[2])) * inv;
      if (w0 < 0 || w1 < 0 || 1 - w0 - w1 < 0) continue;
      const idx = iy * size + ix;
      assert.equal(owner[idx], -1, `${label}: UV2 pixel overlap at (${ix},${iy})`);
      owner[idx] = chId;
    }
  }
  return den > 0 ? 1 : -1;
}

function assertCleanUv2Atlas(entries, size, gutterPx, label) {
  const cloned = entries.map((e) => (e.geometry ? { geometry: e.geometry.clone(), matrix: e.matrix } : e.clone()));
  const { charts, placed, ppm } = unwrapAoAtlasGeometries(cloned, { size, gutterPx });
  const owner = new Int32Array(size * size).fill(-1);
  for (const ch of charts) {
    const box = placed.get(ch.id);
    let [posS, negS] = [0, 0];
    for (const luv of ch.localUvs) {
      const px = [box.ox + luv[0][0] * ppm, box.ox + luv[1][0] * ppm, box.ox + luv[2][0] * ppm];
      const py = [box.oy + luv[0][1] * ppm, box.oy + luv[1][1] * ppm, box.oy + luv[2][1] * ppm];
      const sign = rasterizeTriNoOverlap(px, py, size, ch.id, owner, label);
      if (sign > 0) posS++;
      else if (sign < 0) negS++;
    }
    assert.equal(posS > 0 && negS > 0, false, `${label}: mixed winding / back-fold in chart ${ch.id}`);
  }
  for (const e of cloned) {
    const g = e.geometry || e;
    const uv2 = g.attributes.aAoUv;
    for (let i = 0; i < uv2.count; i++) {
      assert.ok(uv2.getX(i) > BAKED_AO_UV_GATE_MIN && uv2.getX(i) < 1, `${label}: u out of bounds`);
      assert.ok(uv2.getY(i) > 0 && uv2.getY(i) < 1, `${label}: v out of bounds`);
    }
    g.dispose();
  }
}

test('AO Pipeline Hardening (T6 matrix hash, T2 zero UV overlap/fold + V bounds, F5 SSOT curve, T7 map rebind, F2 parallel determinism)', () => {
  // T6: hashAoAtlasGeometry must include entry.matrix transforms while preserving null-matrix parity
  const raw = new THREE.BoxGeometry(1, 1, 1);
  const gNonIdx = raw.toNonIndexed();
  raw.dispose();
  const hRaw = hashAoAtlasGeometry([gNonIdx], 128);
  const hNull = hashAoAtlasGeometry([{ geometry: gNonIdx, matrix: null }], 128);
  const hMatA = hashAoAtlasGeometry(
    [{ geometry: gNonIdx, matrix: new THREE.Matrix4().makeTranslation(0, 1, 0) }],
    128
  );
  const hMatB = hashAoAtlasGeometry(
    [{ geometry: gNonIdx, matrix: new THREE.Matrix4().makeTranslation(0, 2, 0) }],
    128
  );
  assert.equal(hRaw, hNull, 'null matrix must match bare geometry hash');
  assert.notEqual(hMatA, hRaw, 'pose matrix must mutate geometry hash');
  assert.notEqual(hMatA, hMatB, 'distinct pose matrices must produce distinct hashes');
  gNonIdx.dispose();

  // F5: shared hemisphere spiral & AO curve SSOT invariants
  const dirs = buildCosineHemisphereDirs(64);
  assert.equal(dirs.length, 64 * 3);
  for (let i = 0; i < 64; i++) {
    const len = Math.hypot(dirs[i * 3], dirs[i * 3 + 1], dirs[i * 3 + 2]);
    assert.ok(Math.abs(len - 1) < 1e-5 && dirs[i * 3 + 2] >= 0);
  }
  const openAo = evalBakedAoFromSums(0, 0, 1, 64);
  const occAo = evalBakedAoFromSums(32, 16, -1, 64);
  assert.ok(
    openAo.finalAo === 1 && occAo.finalAo < openAo.finalAo && occAo.finalAo >= BAKED_AO_MODEL_PARAMS.minAo
  );

  // T2: zero intra-chart / inter-chart UV2 overlaps, zero back-folds, and valid (u, v) in (0, 1)
  assertCleanUv2Atlas(getCanyonCliffBakedAoGeometries(), 256, 3, 's2_canyon_cliff');
  assertCleanUv2Atlas(getRiversideCarbetBakedAoGeometries(), 256, 3, 's3_riverside_carbet');
  assertCleanUv2Atlas(getAmazonBoaBakedAoGeometries(), 256, 3, 's3_boss_amazon_boa');
  assertCleanUv2Atlas(getS3EnemyBakedAoGeometries({}).spider, 128, 2, 's3_enemy_spider');

  // T7: enemy material caches must hydrate maps even if first called with empty `{}` (tested in fresh process)
  const t7Out = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      [
        "import { createDomMock } from './tests/helpers/mocks.mjs';",
        "import { buildTextures } from './src/graphics/textures.js';",
        "import { getS2EnemyBakedAoMaterials } from './src/entities/enemies.js';",
        "import { getS3EnemyBakedAoMaterials } from './src/entities/amazonEnemies.js';",
        'createDomMock();',
        'const m2Empty = getS2EnemyBakedAoMaterials({});',
        'const m3Empty = getS3EnemyBakedAoMaterials({});',
        'const realTex = buildTextures({ size: 32 });',
        'const m2 = getS2EnemyBakedAoMaterials(realTex);',
        'const m3 = getS3EnemyBakedAoMaterials(realTex);',
        'console.log(JSON.stringify({',
        '  s2HadNull: m2Empty.crawler[0].map === realTex.armorMap,',
        '  s2SameRef: m2Empty.crawler[0] === m2.crawler[0],',
        '  s2Bound: m2.crawler[0].map === realTex.armorMap,',
        '  s3SameRef: m3Empty.spider[0] === m3.spider[0],',
        '  s3SpiderBound: m3.spider[0].map === realTex.armorMap,',
        '  s3CaimanBound: m3.caiman[0].map === realTex.venomMap,',
        '}));',
      ].join('\n'),
    ],
    { encoding: 'utf8' }
  );
  const t7 = JSON.parse(t7Out.trim());
  assert.deepEqual(t7, {
    s2HadNull: true,
    s2SameRef: true,
    s2Bound: true,
    s3SameRef: true,
    s3SpiderBound: true,
    s3CaimanBound: true,
  });

  // F2: parallel worker_threads bake (jobs=2) must be bit-identical to single-thread (jobs=1) without external Pillow dep
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-ao-par-'));
  try {
    const d1 = path.join(tmpRoot, 'j1');
    const d2 = path.join(tmpRoot, 'j2');
    const only = '--only=s3_flooded_snags,s3_river_raft';
    execFileSync(process.execPath, ['scripts/bake_ao_atlases.mjs', only, `--out-dir=${d1}`, '--raw', '--jobs=1']);
    execFileSync(process.execPath, ['scripts/bake_ao_atlases.mjs', only, `--out-dir=${d2}`, '--raw', '--jobs=2']);
    assert.equal(
      fs.readFileSync(path.join(d1, 'manifest.json'), 'utf8'),
      fs.readFileSync(path.join(d2, 'manifest.json'), 'utf8')
    );
    for (const f of ['s3_flooded_snags_ao.raw', 's3_river_raft_ao.raw']) {
      assert.ok(fs.readFileSync(path.join(d1, f)).equals(fs.readFileSync(path.join(d2, f))), `${f} byte parity`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Multi-Bounce AO (ATVI-TR-19-01 Eq. 33): SSOT, bounds, strict monotonicity, RGB chromatic shift & high-albedo safety', () => {
  assert.equal(MULTI_BOUNCE_AO_SPEC.aMul, 2.0404);
  assert.equal(MULTI_BOUNCE_AO_SPEC.bMul, -4.7951);
  assert.equal(MULTI_BOUNCE_AO_SPEC.cMul, 2.7552);

  for (const rho of [0, 0.25, 0.5, 0.85, 0.96, 1.0]) {
    assert.deepEqual(evalMultiBounceAo(0, [rho, rho, rho]), [0, 0, 0]);
    assert.deepEqual(evalMultiBounceAo(1, [rho, rho, rho]), [1, 1, 1]);
  }

  for (const rho of [0, 0.2, 0.5, 0.85, 0.95, 1.0]) {
    let prevMb = -1;
    for (let i = 0; i <= 20; i++) {
      const v = i / 20;
      const [mb] = evalMultiBounceAo(v, [rho, rho, rho]);
      assert.ok(mb >= v - 1e-12);
      assert.ok(mb <= 1.0);
      assert.ok(mb > prevMb, `strict monotonicity failed at rho=${rho}, v=${v}: ${mb} <= ${prevMb}`);
      prevMb = mb;
    }
  }

  const tcRes = evalMultiBounceAo(0.3, [0.78, 0.32, 0.16]);
  assert.ok(tcRes[0] > tcRes[1] && tcRes[1] > tcRes[2] && tcRes[2] > 0.3);

  const emRes = evalMultiBounceAo(0.3, [0.14, 0.55, 0.18]);
  assert.ok(emRes[1] > emRes[2] && emRes[2] > emRes[0] && emRes[0] >= 0.3);

  // High-albedo crevice guard: ATVI-TR-19-01 Eq. 33(A=0.14, rho=0.92 SBX-1 radome) = 0.382 vs Eq. 12 washout (0.670)
  const sbxRadome = evalMultiBounceAo(0.14, [0.92, 0.92, 0.92]);
  assert.ok(sbxRadome[0] >= 0.35 && sbxRadome[0] <= 0.42);

  // JS finite-guard / object-input parity checks
  assert.deepEqual(evalMultiBounceAo(NaN, { r: -0.5, g: 2.0, b: NaN }), [1, 1, 1]);
  assert.deepEqual(evalMultiBounceAo(-0.2, [0.5, 0.5, 0.5]), [0, 0, 0]);
  const mixRes = evalMultiBounceAo(0.4, { r: -0.5, g: 2.0, b: NaN });
  assert.equal(mixRes[0], 0.4);
  assert.ok(mixRes[1] > 0.4 && mixRes[1] <= 1.0);
  assert.equal(mixRes[2], 0.4);
});

test('R3.1 bakedAoSectorManager: lazy S1->S2->S3->S1 load/bind/dispose cycle, zero leak, fallback & global Arwing lock', async () => {
  const tex = buildTextures({ size: 32 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const s1Enemies = getS1EnemyBakedAoMaterials(tex);
  const s2Enemies = getS2EnemyBakedAoMaterials(tex);
  const s3Enemies = getS3EnemyBakedAoMaterials(tex);
  const rig = createArwingRig(tex);

  const loadedUrls = [];
  const makeFakeLoader = () => ({
    load(url, onLoad) {
      loadedUrls.push(url);
      const rgba = new Uint8Array(4 * 4 * 4);
      for (let i = 0; i < 16; i++) rgba[i * 4] = 192;
      const raw = new THREE.DataTexture(rgba, 4, 4, THREE.RGBAFormat);
      queueMicrotask(() => onLoad(raw));
    },
  });
  const okLoader = makeFakeLoader();
  assert.equal(await hydrateArwingBakedAoAtlas(tex, rig, { loader: okLoader }), true);
  const arwingAtlas = tex.arwingAoMap;
  assert.ok(arwingAtlas);

  let disposedFallback = false;
  const origFallbackDispose = FALLBACK_BAKED_AO_R8.dispose;
  FALLBACK_BAKED_AO_R8.dispose = () => {
    disposedFallback = true;
  };
  try {
    const tagged = [];
    const disposedIds = [];
    const gpuManager = { tagResource: (r, meta) => tagged.push({ r, meta }) };
    const mgr = createBakedAoSectorManager({
      textures: tex,
      materials: mats,
      gpuManager,
      loader: okLoader,
      maxUploadsPerFrame: 2,
      onDispose: (_t, id, sec) => disposedIds.push(`${sec}:${id}`),
    });

    // Register all 3 enemy pools upfront (mirrors boot): only active S1 should load
    mgr.setActiveSector(1);
    mgr.registerEnemyMaterials(1, s1Enemies);
    mgr.registerEnemyMaterials(2, s2Enemies);
    mgr.registerEnemyMaterials(3, s3Enemies);

    // Wait microtasks deterministically so fetches land in pendingQueue (staggered budget = 2/frame)
    for (let i = 0; i < 6; i++) await Promise.resolve();
    const preStep = mgr.getStats();
    assert.equal(preStep.activeSector, 1);
    assert.equal(preStep.residentCount, 0);
    assert.equal(preStep.pendingUploads, 2);
    assert.equal(preStep.residentOk, false);

    // Staggered upload: 2 per frame
    assert.equal(mgr.stepUploads(), 2);
    assert.equal(mgr.getStats().residentCount, 2);

    const s1Stats = await mgr.whenReady();
    assert.equal(s1Stats.residentCount, 2);
    assert.equal(s1Stats.pendingUploads, 0);
    assertSameRef(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s1WorldAoMap);
    assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
    // S2 & S3 remain cleanly unbound on FALLBACK_BAKED_AO_R8 (weight=0, zero pop-in/unbound error)
    assertSameRef(mats.canyonRockMat.userData.bakedAoUniforms.uBakedAoMap.value, FALLBACK_BAKED_AO_R8);
    assert.equal(mats.canyonRockMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);
    assertSameRef(mats.jungleTrunkMat.userData.bakedAoUniforms.uBakedAoMap.value, FALLBACK_BAKED_AO_R8);
    assert.equal(mats.jungleTrunkMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);
    assert.equal(tex.s2WorldAoMap, undefined);
    assert.equal(tex.s3WorldAoMap, undefined);

    // Same-sector retry is a strict no-op (zero dispose, zero reload)
    const genBeforeRetry = mgr.getStats().generation;
    const loadsBeforeRetry = mgr.getStats().loads;
    assert.equal(mgr.setActiveSector(1), false);
    assert.equal(mgr.getStats().generation, genBeforeRetry);
    assert.equal(mgr.getStats().loads, loadsBeforeRetry);

    // Transition S1 -> S2: all 2 S1 atlases unbound + disposed, 2 S2 atlases loaded + bound
    let s1DisposeCalls = 0;
    const s1Tracked = tex.s1WorldAoMap;
    const origS1Dispose = s1Tracked.dispose.bind(s1Tracked);
    s1Tracked.dispose = () => {
      s1DisposeCalls++;
      origS1Dispose();
    };
    assert.equal(mgr.setActiveSector(2), true);
    const s2Stats = await mgr.whenReady();
    assert.equal(s1DisposeCalls, 1);
    assert.equal(s2Stats.activeSector, 2);
    assert.equal(s2Stats.residentCount, 2);
    assert.equal(s2Stats.disposes, 2);
    assert.equal(tex.s1WorldAoMap, null);
    assertSameRef(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoMap.value, FALLBACK_BAKED_AO_R8);
    assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);
    assertSameRef(mats.canyonRockMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s2WorldAoMap);
    assert.equal(mats.canyonRockMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
    assertSameRef(mats.canyonBoulderMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s2CompactAoMap);
    assertSameRef(s2Enemies.crawler[0].userData.bakedAoUniforms.uBakedAoMap.value, tex.s2CompactAoMap);
    assert.ok(tagged.some((t) => t.meta.owner === 'sceneryS2' && t.meta.scope === 'sector-2'));

    // Transition S2 -> S3: all 2 S2 atlases disposed, 6 S3 atlases loaded + bound
    assert.equal(mgr.setActiveSector(3), true);
    const s3Stats = await mgr.whenReady();
    assert.equal(s3Stats.activeSector, 3);
    assert.equal(s3Stats.residentCount, 6);
    assert.equal(s3Stats.disposes, 4);
    assert.equal(tex.s2WorldAoMap, null);
    assertSameRef(mats.canyonRockMat.userData.bakedAoUniforms.uBakedAoMap.value, FALLBACK_BAKED_AO_R8);
    assertSameRef(mats.jungleTrunkMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s3WorldAoMap);
    assert.equal(mats.jungleTrunkMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
    assert.ok(tagged.some((t) => t.meta.owner === 'enemiesS3' && t.meta.scope === 'sector-3'));

    // Re-entry S3 -> S1: all 6 S3 atlases disposed, 2 S1 atlases cleanly reloaded + bound
    assert.equal(mgr.setActiveSector(1), true);
    const s1ReStats = await mgr.whenReady();
    assert.equal(s1ReStats.activeSector, 1);
    assert.equal(s1ReStats.residentCount, 2);
    assert.equal(s1ReStats.disposes, 10);
    assert.equal(tex.s3WorldAoMap, null);
    assertSameRef(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s1WorldAoMap);
    assertNotSameRef(tex.s1WorldAoMap, s1Tracked);

    // Global Arwing atlas remains untouched throughout swaps and disposeAll()
    mgr.disposeAll();
    assert.equal(mgr.getStats().residentCount, 0);
    assertSameRef(tex.arwingAoMap, arwingAtlas);
    assert.equal(disposedFallback, false, 'FALLBACK_BAKED_AO_R8 must never be disposed');
    assert.ok(disposedIds.length >= 12);
  } finally {
    FALLBACK_BAKED_AO_R8.dispose = origFallbackDispose;
    arwingAtlas.dispose();
  }
});

test('R3.1 bakedAoSectorManager: rapid sector switching cancels & disposes stale in-flight fetches without race', async () => {
  const tex = buildTextures({ size: 32 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const resolvers = [];
  let rawDisposes = 0;
  const deferredLoader = {
    load(url, onLoad, _onProg, onErr) {
      resolvers.push({ url, onLoad, onErr });
    },
  };

  const mgr = createBakedAoSectorManager({
    textures: tex,
    materials: mats,
    loader: deferredLoader,
    maxUploadsPerFrame: 0, // immediate commit mode
  });

  mgr.setActiveSector(1);
  const s1Resolvers = resolvers.splice(0);
  assert.equal(s1Resolvers.length, 1);

  // Switch rapidly S1 -> S2 -> S1 while S1 gen-1 and S2 gen-2 fetches are still in-flight
  mgr.setActiveSector(2);
  const s2Resolvers = resolvers.splice(0);
  assert.equal(s2Resolvers.length, 2);

  mgr.setActiveSector(1);
  const s1Gen3Resolvers = resolvers.splice(0);
  assert.equal(s1Gen3Resolvers.length, 1);

  const makeTrackedRaw = (val) => {
    const rgba = new Uint8Array(4 * 4 * 4).fill(val);
    const raw = new THREE.DataTexture(rgba, 4, 4, THREE.RGBAFormat);
    const orig = raw.dispose.bind(raw);
    raw.dispose = () => {
      rawDisposes++;
      orig();
    };
    return raw;
  };

  // Resolve stale gen-1 & gen-2 fetches AFTER gen-3 is active
  for (const r of [...s1Resolvers, ...s2Resolvers]) r.onLoad(makeTrackedRaw(80));
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.equal(mgr.getStats().residentCount, 0, 'stale fetches must never bind');
  assert.equal(mgr.getStats().cancelled, 3);
  assert.equal(rawDisposes, 3);

  // Resolve active gen-3 fetch as failure
  s1Gen3Resolvers[0].onErr(new Error('network_blip'));
  const finalStats = await mgr.whenReady();
  assert.equal(finalStats.activeSector, 1);
  assert.equal(finalStats.residentCount, 0);
  assert.equal(finalStats.failures, 1);
  assert.equal(finalStats.failedIds.length, 1);
  assert.equal(finalStats.residentOk, false);
  assertSameRef(mats.canyonRockMat.userData.bakedAoUniforms.uBakedAoMap.value, FALLBACK_BAKED_AO_R8);
  assert.equal(mgr.stepUploads(), 0);
  mgr.setMaxUploadsPerFrame(1);
  assert.equal(mgr.getStats().maxUploadsPerFrame, 1);
  mgr.setMaxUploadsPerFrame(-5);
  assert.equal(mgr.getStats().maxUploadsPerFrame, 2);
  mgr.disposeAll();
});

test('R3.1 bakedAoSectorManager: failure observability, enemy rebind, concurrent whenReady & timeout guard', async () => {
  const tex = buildTextures({ size: 32 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const errors = [];
  const failLoader = {
    load(_url, _onLoad, _onProg, onErr) {
      queueMicrotask(() => onErr(new Error('404_missing')));
    },
  };

  // 1. All-failing loader: counts failures, reports residentOk=false, keeps FALLBACK_BAKED_AO_R8, zero crash
  const failMgr = createBakedAoSectorManager({
    textures: tex,
    materials: mats,
    loader: failLoader,
    onError: (id, sector, reason) => errors.push({ id, sector, reason }),
  });
  failMgr.setActiveSector(1);
  const failStats = await failMgr.whenReady();
  assert.equal(failStats.residentCount, 0);
  assert.equal(failStats.expectedCount, 1);
  assert.equal(failStats.failures, 1);
  assert.equal(failStats.failedIds.length, 1);
  assert.equal(failStats.residentOk, false);
  assert.equal(errors.length, 1);
  assertSameRef(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoMap.value, FALLBACK_BAKED_AO_R8);
  failMgr.disposeAll();

  // 1b. reloadActiveSector retries with bounded exponential backoff: transient error recovers cleanly
  let tries = 0;
  const flakyLoader = {
    load(_url, onLoad, _onProg, onErr) {
      tries += 1;
      if (tries === 1) queueMicrotask(() => onErr(new Error('transient_net')));
      else
        queueMicrotask(() => onLoad(new THREE.DataTexture(new Uint8Array(16).fill(200), 2, 2, THREE.RGBAFormat)));
    },
  };
  const retryMgr = createBakedAoSectorManager({
    textures: tex,
    materials: mats,
    loader: flakyLoader,
    retryDelayMs: 5,
    maxUploadsPerFrame: 0,
  });
  retryMgr.setActiveSector(1);
  await retryMgr.whenReady();
  assert.equal(retryMgr.getStats().failures, 1);
  tries = 0;
  assert.equal(retryMgr.reloadActiveSector({ maxRetries: 2, retryDelayMs: 5 }), true);
  const recovered = await retryMgr.whenReady();
  assert.equal(tries, 2);
  assert.equal(recovered.residentOk, true);
  assert.equal(recovered.failedIds.length, 0);
  // disposeAll mid-retry cancels pending timers without hanging whenReady()
  const cancelMgr = createBakedAoSectorManager({
    textures: tex,
    materials: mats,
    loader: failLoader,
    retryDelayMs: 500,
  });
  cancelMgr.setActiveSector(1);
  await cancelMgr.whenReady();
  cancelMgr.reloadActiveSector({ maxRetries: 2, retryDelayMs: 500 });
  cancelMgr.disposeAll();
  await cancelMgr.whenReady();
  retryMgr.disposeAll();

  // 2. Re-registering recreated enemy materials on active sector rebinds already-resident atlas without reload
  const okLoader = {
    load(_url, onLoad) {
      const rgba = new Uint8Array(4 * 4 * 4).fill(180);
      queueMicrotask(() => onLoad(new THREE.DataTexture(rgba, 4, 4, THREE.RGBAFormat)));
    },
  };
  const mgr = createBakedAoSectorManager({
    textures: tex,
    materials: mats,
    loader: okLoader,
    maxUploadsPerFrame: 0,
  });
  mgr.setActiveSector(1);
  const s1EnemiesA = getS1EnemyBakedAoMaterials(tex);
  mgr.registerEnemyMaterials(1, s1EnemiesA);
  // Concurrent whenReady() calls both resolve cleanly to identical ready state
  const [rA, rB] = await Promise.all([mgr.whenReady(), mgr.whenReady()]);
  assert.equal(rA.residentOk, true);
  assert.equal(rB.residentOk, true);
  const loadsBeforeRebind = rA.loads;
  const freshXFoilMat = new THREE.MeshStandardMaterial();
  applyAmbientOcclusion(freshXFoilMat, { vertWeight: 1 });
  await mgr.registerEnemyMaterials(1, {
    xfoil: [freshXFoilMat],
    skimmer: s1EnemiesA.skimmer,
    frigate: s1EnemiesA.frigate,
  });
  assert.equal(mgr.getStats().loads, loadsBeforeRebind, 'rebind must not re-fetch already resident atlas');
  assertSameRef(freshXFoilMat.userData.bakedAoUniforms.uBakedAoMap.value, tex.s1EnemiesAoMap);
  assert.equal(freshXFoilMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
  mgr.disposeAll();

  // 3. Hung loader: whenReady({ timeoutMs }) rejects cleanly instead of hanging forever
  const hungLoader = { load() {} };
  const hungMgr = createBakedAoSectorManager({ textures: tex, materials: mats, loader: hungLoader });
  hungMgr.setActiveSector(1);
  await assert.rejects(() => hungMgr.whenReady({ timeoutMs: 20 }), /timed out after 20ms/);
  hungMgr.disposeAll();
});

test('R3.1 extractRedR8FromTexture reuses a single willReadFrequently scratch canvas across calls', () => {
  const prevDoc = globalThis.document;
  let createCount = 0;
  const ctxOpts = [];
  globalThis.document = {
    createElement(tag) {
      createCount++;
      return {
        tagName: tag,
        width: 0,
        height: 0,
        getContext(_type, opts) {
          ctxOpts.push(opts);
          return {
            drawImage() {},
            getImageData(_x, _y, w, h) {
              const data = new Uint8Array(w * h * 4);
              for (let i = 0; i < w * h; i++) data[i * 4] = 173;
              return { data };
            },
          };
        },
      };
    },
  };
  try {
    const texA = new THREE.Texture({ width: 8, height: 8 });
    const texB = new THREE.Texture({ width: 16, height: 16 });
    const r8A = extractRedR8FromTexture(texA, { mipmaps: false });
    const r8B = extractRedR8FromTexture(texB, { mipmaps: true });
    assert.equal(createCount, 1, 'must reuse single scratch canvas for same document');
    assert.equal(ctxOpts[0]?.willReadFrequently, true);
    assert.equal(r8A.format, THREE.RedFormat);
    assert.equal(r8A.image.data[0], 173);
    assert.equal(r8B.image.width, 16);
    assert.equal(r8B.generateMipmaps, false);
    assert.equal(r8B.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(r8B.mipmaps.length, BAKED_AO_MIP_LEVELS);
    r8A.dispose();
    r8B.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});

function assertChartUvsInsideBox(name, resA, clonesA, size) {
  for (const ch of resA.charts) {
    const box = resA.placed.get(ch.id);
    for (const ti of ch.members) {
      const tri = resA.tris[ti];
      const uvAttr = clonesA[tri.gi].attributes.aAoUv;
      for (let k = 0; k < 3; k++) {
        const [px, py] = [uvAttr.getX(tri.vi + k) * size, uvAttr.getY(tri.vi + k) * size];
        assert.ok(
          px >= box.ox - 1e-3 &&
            px <= box.ox + box.pw + 1e-3 &&
            py >= box.oy - 1e-3 &&
            py <= box.oy + box.ph + 1e-3,
          `${name} chart ${ch.id} UV fits box`
        );
      }
    }
  }
}

function assertHeroUnwrapClean(name, geos, size, gutterPx, checkOverlap = true) {
  const clonesA = geos.map((g) => g.clone());
  const clonesB = geos.map((g) => g.clone());
  const resA = unwrapAoAtlasGeometries(clonesA, { size, gutterPx });
  const resB = unwrapAoAtlasGeometries(clonesB, { size, gutterPx });
  assert.equal(resA.charts.length, resB.charts.length, `${name} chart count determinism`);
  assert.equal(resA.cmPerPx, resB.cmPerPx, `${name} cmPerPx determinism`);
  for (let i = 0; i < clonesA.length; i++) {
    assert.deepEqual([...clonesA[i].attributes.aAoUv.array], [...clonesB[i].attributes.aAoUv.array]);
  }
  assertChartUvsInsideBox(name, resA, clonesA, size);
  if (checkOverlap) assertCleanUv2Atlas(clonesA, size, gutterPx, name);
  for (const g of [...clonesA, ...clonesB]) g.dispose();
}

function assertDisjointSubRects(atlas) {
  for (let i = 0; i < atlas.members.length; i++) {
    const [ax, ay, aw, ah] = atlas.members[i].subRect;
    assert.ok(ax >= 0 && ay >= 0 && ax + aw <= 1 + 1e-9 && ay + ah <= 1 + 1e-9);
    for (let j = i + 1; j < atlas.members.length; j++) {
      const [bx, by, bw, bh] = atlas.members[j].subRect;
      const disjoint =
        ax + aw <= bx + 1e-9 || bx + bw <= ax + 1e-9 || ay + ah <= by + 1e-9 || by + bh <= ay + 1e-9;
      assert.ok(disjoint, `overlapping subRects in ${atlas.id}`);
    }
  }
}

test('R3.2 MaxRects BSSF + OBB + 96-tri patches: deterministic, 0 overlap/back-fold, in-place rotation & v4 manifest', () => {
  const heroSets = [
    ['s1_boss_iron_bastion', getIronBastionBakedAoGeometries(), 256, 3, true],
    ['s2_canyon_cliff', getCanyonCliffBakedAoGeometries(), 256, 3, true],
    ['s3_waterfall_plateau', getWaterfallPlateauBakedAoGeometries(), 256, 3, true],
    ['arwing_mk4', createArwingRig({}).getBakedAoGeometries(), 256, 2, false],
  ];
  for (const [name, geos, size, gutterPx, checkOv] of heroSets)
    assertHeroUnwrapClean(name, geos, size, gutterPx, checkOv);

  assert.equal(AO_ATLAS_LAYOUT.length, 11);
  assert.equal(Object.keys(AO_ENTITY_LAYOUT).length, 28);
  for (const atlas of AO_ATLAS_LAYOUT) assertDisjointSubRects(atlas);
  assert.throws(() => getAoEntitySpec('nonexistent_entity'), /Unknown AO entity/);
  assert.equal(tagAoEntityUserData(null, 'arwing_mk4'), null);
  const bareTarget = {};
  tagAoEntityUserData(bareTarget, 'arwing_mk4');
  assert.equal(bareTarget.userData.aoAtlasId, 'arwing_mk4_ao');
  assert.equal(copyAoUserData(null, bareTarget), null);
  const bareDst = {};
  copyAoUserData(bareDst, bareTarget);
  assert.equal(bareDst.userData.aoEntityId, 'arwing_mk4');
  copyAoUserData(bareDst, { userData: {} });

  const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'assets/ao/manifest.json'), 'utf8'));
  assert.equal(manifest.pipelineVersion, 6);
  assert.equal(manifest.bentFile, 'bent.bin');
  assert.equal(manifest.atlases.length, 11);
  const members = manifest.atlases.flatMap((a) => a.members || []);
  assert.equal(members.length, 28);
  const avgFill = members.reduce((s, m) => s + m.fillPct, 0) / members.length;
  assert.ok(avgFill >= 50, `mean rasterized fillPct ${avgFill.toFixed(1)}% must be >= 50%`);
});

function sampleMipBilinear(mip, u, v) {
  const [fx, fy] = [u * mip.width - 0.5, v * mip.height - 0.5];
  const x0 = Math.max(0, Math.min(mip.width - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(mip.height - 1, Math.floor(fy)));
  const [x1, y1] = [Math.min(mip.width - 1, x0 + 1), Math.min(mip.height - 1, y0 + 1)];
  const [tx, ty] = [Math.max(0, Math.min(1, fx - x0)), Math.max(0, Math.min(1, fy - y0))];
  const d = mip.data;
  const top = d[y0 * mip.width + x0] * (1 - tx) + d[y0 * mip.width + x1] * tx;
  const bot = d[y1 * mip.width + x0] * (1 - tx) + d[y1 * mip.width + x1] * tx;
  return top * (1 - ty) + bot * ty;
}

function assertZeroCrossQuadrantBleed(qMips) {
  const qRects = [
    [0, 0, 40],
    [0.5, 0, 110],
    [0, 0.5, 180],
    [0.5, 0.5, 240],
  ];
  const samples = [2 / 512, 0.25, 254 / 512];
  for (let lvl = 0; lvl < 3; lvl++) {
    for (const [rx, ry, expected] of qRects) {
      for (const du of samples) {
        for (const dv of samples) {
          assert.equal(sampleMipBilinear(qMips[lvl], rx + du, ry + dv), expected);
        }
      }
    }
  }
}

function assertZeroCrossChartBleed() {
  const chartBuf = new Uint8Array(256 * 256).fill(0);
  for (let y = 16; y < 64; y++) {
    chartBuf.fill(60, y * 256 + 16, y * 256 + 65);
    chartBuf.fill(220, y * 256 + 66, y * 256 + 116);
  }
  const cMips = buildCappedR8Mipmaps(chartBuf, 256, 256, 3);
  for (let lvl = 0; lvl < 3; lvl++) {
    const scale = 1 << lvl;
    const [xLastA, xFirstB, yMid] = [Math.floor(63 / scale), Math.floor(67 / scale), Math.floor(32 / scale)];
    assert.ok(xFirstB > xLastA, `mip ${lvl} active chart texels must stay in disjoint blocks`);
    assert.equal(cMips[lvl].data[yMid * cMips[lvl].width + xLastA], 60);
    assert.equal(cMips[lvl].data[yMid * cMips[lvl].width + (lvl <= 1 ? xFirstB : Math.floor(68 / scale))], 220);
  }
}

test('R3.2 Capped 3-level R8 mipmaps, honest estimateTextureBytes & 0% multi-mip cross-quadrant/cross-chart bleed', () => {
  const raw512 = new Uint8Array(512 * 512).fill(200);
  const mips512 = buildCappedR8Mipmaps(raw512, 512, 512, BAKED_AO_MIP_LEVELS);
  assert.equal(mips512.length, 3);
  assert.deepEqual(
    mips512.map((m) => [m.width, m.height]),
    [
      [512, 512],
      [256, 256],
      [128, 128],
    ]
  );
  const tex512 = new THREE.DataTexture(raw512, 512, 512, THREE.RedFormat, THREE.UnsignedByteType);
  tex512.generateMipmaps = false;
  tex512.mipmaps = mips512;
  assert.equal(estimateTextureBytes(tex512), 512 * 512 + 256 * 256 + 128 * 128);
  assert.ok(estimateTextureBytes(tex512) < Math.round((512 * 512 * 4) / 3));

  const raw256 = new Uint8Array(256 * 256).fill(180);
  const tex256 = new THREE.DataTexture(raw256, 256, 256, THREE.RedFormat, THREE.UnsignedByteType);
  tex256.generateMipmaps = false;
  tex256.mipmaps = buildCappedR8Mipmaps(raw256, 256, 256, BAKED_AO_MIP_LEVELS);
  assert.equal(estimateTextureBytes(tex256), 256 * 256 + 128 * 128 + 64 * 64);

  const quadVals = [40, 110, 180, 240];
  const atlas512 = new Uint8Array(512 * 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      atlas512[y * 512 + x] = quadVals[(y >= 256 ? 2 : 0) + (x >= 256 ? 1 : 0)];
    }
  }
  assertZeroCrossQuadrantBleed(buildCappedR8Mipmaps(atlas512, 512, 512, 3));
  assertZeroCrossChartBleed();

  // Mip-cap gutter isolation invariant: every mipped member must keep >= 0.5 texel inset at mip L-1.
  const maxMipScale = 1 << (BAKED_AO_MIP_LEVELS - 1);
  for (const atlas of AO_ATLAS_LAYOUT) {
    if (!atlas.mipmaps) continue;
    for (const m of atlas.members) {
      assert.ok(
        m.gutterPx / maxMipScale >= 0.5,
        `${m.entityId}: gutterPx=${m.gutterPx} fails mip-${BAKED_AO_MIP_LEVELS - 1} isolation (>= ${0.5 * maxMipScale}px)`
      );
    }
  }
});

test('R3.2 hydrateBakedAoAtlases deduplicates concurrent loads for the same textures registry', async () => {
  const textures = {};
  const matA = new THREE.MeshStandardMaterial();
  const matB = new THREE.MeshStandardMaterial();
  matA.userData.bakedAoUniforms = { uBakedAoMap: { value: null }, uBakedAoWeight: { value: 0 } };
  matB.userData.bakedAoUniforms = { uBakedAoMap: { value: null }, uBakedAoWeight: { value: 0 } };
  let loadCalls = 0;
  let resolveTex = null;
  const loader = {
    load(_url, onLoad) {
      loadCalls++;
      resolveTex = () => {
        const tex = new THREE.DataTexture(new Uint8Array(16).fill(200), 2, 2, THREE.RGBAFormat);
        onLoad(tex);
      };
    },
  };
  const p1 = hydrateBakedAoAtlases(textures, { oilRigMat: matA }, { loader });
  const p2 = hydrateBakedAoAtlases(textures, { oilRigMat: matB }, { loader });
  assert.equal(loadCalls, 1, 'concurrent calls on same textures registry must coalesce into 1 load');
  resolveTex();
  const [ok1, ok2] = await Promise.all([p1, p2]);
  assert.equal(ok1, true);
  assert.equal(ok2, true);
  assert.equal(matA.userData.bakedAoUniforms.uBakedAoMap.value, textures.s1WorldAoMap);
  assert.equal(matB.userData.bakedAoUniforms.uBakedAoMap.value, textures.s1WorldAoMap);
});

test('R3.3 Progressive anti-pop-in AO blend (shader mix, render-only ramp, uAoDebug, validate > 0 & rapid swaps)', async () => {
  const tex = buildTextures({ size: 32 });
  const mats = createMaterialLibrary(tex, { value: 0 });
  const mat = mats.radarBastionMat;

  // 1) Shader uses continuous mix(vVertAo, texture2D(...).r, uBakedAoWeight) with UV gate & uAoDebug preserved
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <metalnessmap_fragment>\n#include <lights_physical_fragment>\n#include <aomap_fragment>\n#include <opaque_fragment>',
  };
  mat.onBeforeCompile(shader, {});
  assert.ok(
    shader.fragmentShader.includes(
      `float _macroAo=(uBakedAoWeight>0.0&&vAoUv.x>${BAKED_AO_UV_GATE_MIN})?mix(vVertAo,texture2D(uBakedAoMap,vAoUv).r,uBakedAoWeight):vVertAo;`
    ),
    'fragment shader must use continuous mix(vVertAo, baked, uBakedAoWeight) with UV self-gating'
  );
  assert.ok(!shader.fragmentShader.includes('uBakedAoWeight>0.5'), 'binary 0.5 pop-in jump must be removed');
  assert.ok(shader.fragmentShader.includes('else if(uAoDebug>0.5){outgoingLight=vec3(ambientOcclusion);}'));

  // 2) validateBakedAoBindings catches mismatches at any positive ramp weight (> 0.0) and ignores 0.0
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.setAttribute(
    'aAoUv',
    new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 2).fill(0.5), 2)
  );
  const wrongMesh = new THREE.Mesh(geo, mat);
  wrongMesh.userData.aoAtlasId = 'wrong_atlas_ao';
  const dummyAtlas = new THREE.DataTexture(new Uint8Array(16).fill(180), 4, 4, THREE.RedFormat);
  dummyAtlas.name = 's1_world_ao';
  bindBakedAoAtlasToMaterials([mat], dummyAtlas, 0.0);
  assert.deepEqual(validateBakedAoBindings(wrongMesh), [], 'weight=0.0 must stay ignored');
  setBakedAoMaterialsWeight([mat], 0.2);
  assert.equal(mat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.2);
  assert.equal(validateBakedAoBindings(wrongMesh).length, 1, 'mid-ramp weight > 0.0 must enforce aoAtlasId match');
  assert.equal(setBakedAoMaterialsWeight([mat], 2.5), 1);
  assert.equal(mat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
  assert.equal(setBakedAoMaterialsWeight([mat], Number.NaN), 1);
  assert.equal(mat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);
  bindBakedAoAtlasToMaterials([mat], null);
  geo.dispose();
  dummyAtlas.dispose();

  // 3) Render-only ramp (0 -> 1 over ~220 ms), mid-ramp enemy rebind, deterministic whenReady & rapid S1->S2->S3->S1
  assert.ok(DEFAULT_BAKED_AO_BLEND_MS >= 180 && DEFAULT_BAKED_AO_BLEND_MS <= 250);
  const okLoader = {
    load(_url, onLoad) {
      const rgba = new Uint8Array(4 * 4 * 4).fill(190);
      queueMicrotask(() => onLoad(new THREE.DataTexture(rgba, 4, 4, THREE.RGBAFormat)));
    },
  };
  const mgr = createBakedAoSectorManager({
    textures: tex,
    materials: mats,
    loader: okLoader,
    maxUploadsPerFrame: 2,
    blendDurationMs: 200,
  });
  const s1Enemies = getS1EnemyBakedAoMaterials(tex);
  mgr.setActiveSector(1);
  mgr.registerEnemyMaterials(1, s1Enemies);

  // whenReady({ instant: false }) commits atlases at weight=0.0 without snapping
  const s1Ready = await mgr.whenReady({ instant: false });
  assert.equal(s1Ready.residentCount, 2);
  assert.equal(s1Ready.blendingCount, 2);
  assert.equal(s1Ready.blendDurationMs, 200);
  assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);

  // Zero/negative/NaN renderDt must not advance ramp
  assert.equal(mgr.stepBlend(0), 2);
  assert.equal(mgr.stepBlend(-0.1), 2);
  assert.equal(mgr.stepBlend(Number.NaN), 2);
  assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);

  // Hitch / tab-resume anti-pop-in clamp: a 500 ms frame gap advances at most MAX_BAKED_AO_BLEND_STEP_SEC (50 ms -> 0.25)
  assert.equal(MAX_BAKED_AO_BLEND_STEP_SEC, 0.05);
  assert.equal(mgr.stepBlend(0.5), 2);
  assert.ok(Math.abs(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value - 0.25) < 1e-6);

  // Mid-ramp step (+50 ms -> weight 0.5) & rebind newly spawned enemy material preserves 0.5
  assert.equal(mgr.stepBlend(0.05), 2);
  assert.ok(Math.abs(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value - 0.5) < 1e-6);
  const freshMat = new THREE.MeshStandardMaterial();
  applyAmbientOcclusion(freshMat, { vertWeight: 1 });
  await mgr.registerEnemyMaterials(1, {
    xfoil: [freshMat],
    skimmer: s1Enemies.skimmer,
    frigate: s1Enemies.frigate,
  });
  assert.ok(Math.abs(freshMat.userData.bakedAoUniforms.uBakedAoWeight.value - 0.5) < 1e-6);

  // Complete ramp (two 50 ms steps -> clamped 1.0)
  assert.equal(mgr.stepBlend(0.05), 2);
  assert.equal(mgr.stepBlend(0.05), 0);
  assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
  assert.equal(freshMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
  assert.equal(mgr.getStats().blendingCount, 0);

  // Rapid S1 -> S2 (mid-ramp) -> S3 (mid-ramp) -> S1 (instant whenReady) cleans old weights & leaves zero leaks
  mgr.setActiveSector(2);
  await mgr.whenReady({ instant: false });
  assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);
  mgr.stepBlend(0.05);
  assert.ok(Math.abs(mats.canyonRockMat.userData.bakedAoUniforms.uBakedAoWeight.value - 0.25) < 1e-6);

  mgr.setActiveSector(3);
  await mgr.whenReady({ instant: false });
  assert.equal(mats.canyonRockMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);
  mgr.stepBlend(0.04);
  assert.ok(Math.abs(mats.jungleTrunkMat.userData.bakedAoUniforms.uBakedAoWeight.value - 0.2) < 1e-6);

  mgr.setActiveSector(1);
  const finalStats = await mgr.whenReady();
  assert.equal(mats.jungleTrunkMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);
  assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 1.0);
  assert.equal(finalStats.blendingCount, 0);
  mgr.disposeAll();
  assert.equal(mats.radarBastionMat.userData.bakedAoUniforms.uBakedAoWeight.value, 0.0);
});

test('extractHeightR8FromTexture clears shared scratch canvas between same-size reads (zero alpha accumulation)', () => {
  const prevDoc = globalThis.document;
  let clearedCount = 0;
  let buf = new Uint8ClampedArray(4 * 4 * 4);
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        clearRect(x, y, w, h) {
          if (x === 0 && y === 0 && w === 4 && h === 4) {
            clearedCount++;
            buf.fill(0);
          }
        },
        drawImage(img) {
          // Simulate Canvas2D source-over alpha compositing: a_out = a_src + a_dst * (1 - a_src)
          for (let i = 0; i < buf.length; i += 4) {
            const aSrc = img.srcAlpha / 255;
            const aDst = buf[i + 3] / 255;
            buf[i + 3] = Math.round((aSrc + aDst * (1 - aSrc)) * 255);
          }
        },
        getImageData: () => ({ data: buf }),
      }),
    }),
  };
  try {
    const texOpaque = { image: { width: 4, height: 4, srcAlpha: 255 } };
    const texHeight = { image: { width: 4, height: 4, srcAlpha: 42 } };
    const first = extractHeightR8FromTexture(texOpaque);
    const second = extractHeightR8FromTexture(texHeight);
    assert.equal(clearedCount, 2, 'must clearRect before every drawImage on shared canvas');
    assert.equal(first.image.data[0], 255);
    assert.equal(
      second.image.data[0],
      42,
      'second same-size extraction must preserve raw alpha without compositing'
    );
  } finally {
    globalThis.document = prevDoc;
  }
});

test('T2 IBAO v1 binary encoder: header/defaults/BVH mapping & guardrails', () => {
  assert.throws(
    () => resolveMemberBvhMapping({ id: 'bad', separateBvhPerGeo: true }, 2, 1),
    /cannot combine separateBvhPerGeo/
  );
  const sep = resolveMemberBvhMapping({ separateBvhPerGeo: true }, 3, 0);
  assert.equal(sep.bvhCount, 3);
  assert.deepEqual(Array.from(sep.geoToBvh), [0, 1, 2]);
  const grp = resolveMemberBvhMapping({ bvhGroups: [[0, 2], [1]] }, 3, 0);
  assert.equal(grp.bvhCount, 2);
  assert.deepEqual(Array.from(grp.geoToBvh), [0, 1, 0]);

  const placed = new Map([[1, { ox: 2, oy: 2 }]]);
  const buf = encodeIbaoBatch(
    [
      {
        id: 't_atlas',
        size: 32,
        members: [
          {
            entityId: 't_member',
            packSize: 32,
            dstX0: 0,
            dstY0: 0,
            nRays: 64,
            maxDist: 5,
            groundPlane: { y: 0, strength: 0.4 },
            bvhCount: 1,
            geoToBvh: new Uint32Array([0]),
            tris: [
              {
                gi: 0,
                p: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)],
                n: [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0)],
                fn: new THREE.Vector3(0, 1, 0),
              },
            ],
            extraTris: [],
            charts: [
              {
                id: 1,
                members: [0],
                localUvs: [
                  [
                    [0, 0],
                    [8, 0],
                    [0, 8],
                  ],
                ],
              },
            ],
            placed,
            ppm: 1,
          },
        ],
      },
    ],
    { ...BAKED_AO_MODEL_PARAMS, dilatePasses: 4 },
    { rawOnly: true }
  );
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'IBAO');
  assert.equal(buf.readUInt32LE(4), 1);
  assert.equal(buf.readUInt32LE(8), 1);
  assert.equal(buf.readUInt32LE(12), 1);
});
