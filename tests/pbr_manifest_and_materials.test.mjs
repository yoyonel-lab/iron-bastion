import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { AO_ATLAS_LAYOUT } from '../src/core/aoAtlasLayout.js';
import {
  createMaterialLibrary,
  getMatKeysByPack,
  getMatKeysBySector,
  rebindSector3MaterialTextures,
} from '../src/graphics/materials.js';
import {
  PHOTOGRAMMETRY_PACK_PREFIXES,
  disposePhotogrammetryPack,
  hydrateArwingMechanicalPbr,
  hydrateGRingPbrTextures,
  hydratePhotogrammetryBarkTextures,
  hydratePhotogrammetryBridgeStoneTextures,
  hydratePhotogrammetryCanyonTextures,
  hydratePhotogrammetryMossRockTextures,
  hydratePhotogrammetryOilRigTextures,
  hydratePhotogrammetryRockDarkTextures,
  hydratePhotogrammetryRockTextures,
  hydratePhotogrammetryTinRoofTextures,
  hydratePhotogrammetryWoodTextures,
} from '../src/graphics/photogrammetryTextures.js';
import {
  finalizeBakedAoAtlasR8,
  hydrateArwingBakedAoAtlas,
  hydrateBakedAoAtlases,
  hydrateS1EnemyBakedAoAtlases,
  loadBakedAoAtlasR8,
  loadBakedAoRawTexture,
} from '../src/graphics/bakedAoHydration.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'assets/textures/pbr-manifest.json');
const BAKER_PATH = path.join(REPO_ROOT, 'scripts/bake_pbr_textures.py');

function makeMockTextureLoader() {
  const loadedUrls = [];
  return {
    loadedUrls,
    load(url, onLoad) {
      loadedUrls.push(url);
      const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2, THREE.RGBAFormat);
      tex.needsUpdate = true;
      onLoad(tex);
    },
  };
}

test('CI integrity (#146): 100% of aoAtlasLayout matKeys exist in createMaterialLibrary()', () => {
  const lib = createMaterialLibrary();
  const missing = [];
  for (const atlas of AO_ATLAS_LAYOUT) {
    for (const member of atlas.members) {
      for (const key of member.matKeys || []) {
        if (!lib[key]) missing.push(`${atlas.id}:${key}`);
      }
    }
  }
  assert.deepEqual(missing, [], `Orphan matKeys in aoAtlasLayout.js: ${missing.join(', ')}`);
});

test('CI integrity (#151): pbr-manifest.json matches photogrammetryTextures.js, bake_pbr_textures.py & disk SHA-256', () => {
  const rawText = fs.readFileSync(MANIFEST_PATH, 'utf8');
  const forbiddenHome = ['', 'home', ''].join('/');
  const forbiddenFileUri = `${'file'}://`;
  assert.equal(rawText.includes(forbiddenHome), false, 'pbr-manifest.json must not contain local home paths');
  assert.equal(rawText.includes(forbiddenFileUri), false, 'pbr-manifest.json must not contain file URIs');

  const manifest = JSON.parse(rawText);
  assert.equal(manifest.schemaVersion, 1);
  assert.ok(Array.isArray(manifest.packs) && manifest.packs.length > 0);

  const bakerSrc = fs.readFileSync(BAKER_PATH, 'utf8');
  const bakerPrefixes = [...bakerSrc.matchAll(/"out_prefix":\s*"([^"]+)"/g)].map((m) => m[1]).sort();
  const manifestPrefixes = manifest.packs.map((p) => p.prefix).sort();
  const runtimePrefixes = [...PHOTOGRAMMETRY_PACK_PREFIXES].sort();

  assert.deepEqual(manifestPrefixes, bakerPrefixes, 'manifest packs must match bake_pbr_textures.py TEXTURE_SETS');
  assert.deepEqual(
    runtimePrefixes,
    manifestPrefixes,
    'photogrammetryTextures.js packs must match pbr-manifest.json'
  );

  for (const pack of manifest.packs) {
    assert.ok([1, 2, 3].includes(pack.sector), `invalid sector for ${pack.prefix}`);
    assert.ok(pack.polyhavenId && typeof pack.polyhavenId === 'string');
    assert.ok(pack.sizes?.hi > 0 && pack.sizes?.lo > 0);
    assert.ok(Array.isArray(pack.files) && pack.files.length === 5, `${pack.prefix} must declare 5 WebP files`);
    for (const entry of pack.files) {
      assert.equal(path.isAbsolute(entry.path), false, `absolute path forbidden: ${entry.path}`);
      const fullPath = path.join(REPO_ROOT, entry.path);
      assert.equal(fs.existsSync(fullPath), true, `missing file on disk: ${entry.path}`);
      const buf = fs.readFileSync(fullPath);
      assert.equal(buf.length, entry.bytes, `byte size mismatch for ${entry.path}`);
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      assert.equal(sha, entry.sha256, `SHA-256 mismatch for ${entry.path}`);
    }
  }
});

test('SSOT PBR_SPECS (#146): getMatKeysByPack & getMatKeysBySector cover every pack and sector cleanly', async () => {
  const lib = createMaterialLibrary();
  for (const prefix of PHOTOGRAMMETRY_PACK_PREFIXES) {
    const keys = getMatKeysByPack(prefix);
    assert.ok(keys.length > 0, `getMatKeysByPack('${prefix}') must not be empty`);
    for (const k of keys) assert.ok(Boolean(lib[k]), `unknown material key ${k} in pack ${prefix}`);
  }
  assert.deepEqual(getMatKeysByPack('rock_s1'), ['reliefRockMat']);
  assert.deepEqual(getMatKeysByPack('rock_s1_dark'), ['reliefRockDarkMat']);
  assert.deepEqual(getMatKeysByPack('oilrig_s1'), ['oilRigMat', 'radarBastionMat']);
  assert.deepEqual(getMatKeysByPack('rock_s2'), ['canyonRockMat', 'canyonButteMat', 'canyonBoulderMat']);
  assert.deepEqual(getMatKeysByPack('bridge_s2'), ['canyonBridgeStoneMat']);
  assert.deepEqual(getMatKeysByPack('bark_s3'), [
    'jungleSnagMat',
    'jungleTrunkMat',
    'isletTrunkMat',
    'carbetTrunkMat',
    'raftTrunkMat',
  ]);
  assert.deepEqual(getMatKeysByPack('mossrock_s3'), ['jungleMossRockMat', 'waterfallRockMat']);
  assert.deepEqual(getMatKeysByPack('tinroof_s3'), ['thatchRoofMat']);
  assert.deepEqual(getMatKeysByPack('wood_s3'), ['woodPlankMat', 'raftPlankMat']);

  for (const sector of [1, 2, 3]) {
    const keys = getMatKeysBySector(sector);
    assert.ok(keys.length > 0, `getMatKeysBySector(${sector}) must not be empty`);
  }
  assert.equal(getMatKeysBySector(3, 'foliage').length, 12);
  assert.equal(getMatKeysBySector(3, 'foliageNoRough').length, 6);
  assert.equal(getMatKeysBySector(3, 'barkNoRough').length, 1);
  assert.equal(getMatKeysBySector(3, 'boa').length, 2);

  // Exercise all photogrammetry hydrators via SSOT pack keys
  const textures = {};
  const loader = makeMockTextureLoader();
  assert.equal(await hydratePhotogrammetryRockTextures(textures, lib, { loader }), true);
  assert.equal(await hydratePhotogrammetryRockDarkTextures(textures, lib, { loader }), true);
  assert.equal(await hydratePhotogrammetryOilRigTextures(textures, lib, { loader }), true);
  assert.equal(await hydratePhotogrammetryCanyonTextures(textures, lib, { loader }), true);
  assert.equal(await hydratePhotogrammetryBridgeStoneTextures(textures, lib, { loader }), true);
  assert.equal(await hydratePhotogrammetryBarkTextures(textures, lib, { loader }), true);
  assert.equal(await hydratePhotogrammetryMossRockTextures(textures, lib, { loader }), true);
  assert.equal(await hydratePhotogrammetryTinRoofTextures(textures, lib, { loader }), true);
  assert.equal(await hydratePhotogrammetryWoodTextures(textures, lib, { loader }), true);

  assert.ok(Boolean(lib.jungleTrunkMat.map) && lib.jungleTrunkMat.map === lib.jungleSnagMat.map);
  assert.ok(Boolean(lib.waterfallRockMat.map) && lib.waterfallRockMat.map === lib.jungleMossRockMat.map);
  assert.ok(Boolean(lib.thatchRoofMat.map) && lib.thatchRoofMat.map === textures.tinRoofS3AlbedoMap);
  assert.ok(Boolean(lib.woodPlankMat.map) && lib.woodPlankMat.map === lib.raftPlankMat.map);
  assert.ok(Boolean(lib.radarBastionMat.map) && lib.radarBastionMat.map === lib.oilRigMat.map);
  assert.ok(Boolean(lib.canyonBoulderMat.map) && lib.canyonBoulderMat.map === lib.canyonRockMat.map);

  // Verify rebindSector3MaterialTextures binds derived sector-3 groups
  const dummyTex = new THREE.DataTexture(new Uint8Array(16), 2, 2, THREE.RGBAFormat);
  assert.equal(
    rebindSector3MaterialTextures(lib, {
      foliageMap: dummyTex,
      foliageNormalMap: dummyTex,
      foliageOrmhMap: dummyTex,
      foliageHeightMap: dummyTex,
      barkMap: dummyTex,
      barkOrmhMap: dummyTex,
      barkHeightMap: dummyTex,
      boaScaleMap: dummyTex,
      boaScaleNormalMap: dummyTex,
      boaScaleOrmhMap: dummyTex,
      boaScaleHeightMap: dummyTex,
    }),
    true
  );
  assert.equal(lib.archCanopySunMat.map === dummyTex, true);
  assert.equal(lib.raftTrunkMat.map === dummyTex, true);
  assert.equal(lib.boaSaddleMat.map === dummyTex, true);

  // Verify disposePhotogrammetryPack disposes unique textures, clears slots, and restores procedural fallbacks
  let disposedCalls = 0;
  const origDispose = THREE.DataTexture.prototype.dispose;
  const sharedOrmh = textures.rockS1DarkOrmhMap;
  for (const k of ['rockS1DarkAlbedoMap', 'rockS1DarkNormalMap', 'rockS1DarkOrmhMap', 'rockS1DarkHeightMap']) {
    if (textures[k]) textures[k].dispose = () => disposedCalls++;
  }
  textures.rockS1DarkHeightMap = sharedOrmh; // test deduplication on shared instance
  const fallback = {
    map: dummyTex,
    normalMap: dummyTex,
    aoMap: dummyTex,
    roughnessMap: dummyTex,
    heightMap: dummyTex,
  };
  const count = disposePhotogrammetryPack(textures, lib, {
    prefix: 'rock_s1_dark',
    texKeys: ['rockS1DarkAlbedoMap', 'rockS1DarkNormalMap', 'rockS1DarkOrmhMap', 'rockS1DarkHeightMap'],
    fallback,
  });
  assert.equal(count, 3);
  assert.equal(disposedCalls, 3);
  assert.equal(textures.rockS1DarkAlbedoMap, null);
  assert.equal(textures.rockS1DarkHeightMap, null);
  assert.equal(lib.reliefRockDarkMat.map === dummyTex, true);
  assert.equal(lib.reliefRockDarkMat.userData.reliefHeightUniform.value === dummyTex, true);
  assert.equal(disposePhotogrammetryPack(null, null), 0);
  THREE.DataTexture.prototype.dispose = origDispose;
});

test('photogrammetryTextures & bakedAoHydration edge branches: cache hits, failures, G-Ring & Arwing PBR', async () => {
  const failLoader = {
    load(_url, _onLoad, _onProg, onErr) {
      onErr?.(new Error('404'));
    },
  };
  const okLoader = makeMockTextureLoader();

  // G-Ring PBR success, failure & null guard
  assert.equal(await hydrateGRingPbrTextures({}, null, { loader: okLoader }), false);
  const gringMats = {
    stdMat: new THREE.MeshStandardMaterial(),
    upgMat: new THREE.MeshStandardMaterial(),
  };
  assert.equal(await hydrateGRingPbrTextures({}, gringMats, { loader: okLoader, useLite: true }), true);
  assert.equal(gringMats.stdMat.metalness, 0.98);
  assert.equal(gringMats.upgMat.metalness, 0.96);
  assert.equal(await hydrateGRingPbrTextures({}, gringMats, { loader: failLoader }), false);

  // Arwing mechanical PBR: null guard, fail, success + onLoad, cached hit
  assert.equal(await hydrateArwingMechanicalPbr({}, null, { loader: okLoader }), false);
  let pbrCalls = 0;
  const arwing = {
    setMechanicalPbr() {
      pbrCalls++;
    },
    setBakedAoAtlas() {},
  };
  assert.equal(await hydrateArwingMechanicalPbr({}, arwing, { loader: failLoader }), false);
  const loadedKeys = [];
  const texCache = {};
  assert.equal(
    await hydrateArwingMechanicalPbr(texCache, arwing, {
      loader: okLoader,
      useLite: true,
      onLoad: (_t, k) => loadedKeys.push(k),
    }),
    true
  );
  assert.equal(loadedKeys.length, 4);
  assert.equal(await hydrateArwingMechanicalPbr(texCache, arwing, { loader: failLoader }), true);
  assert.equal(pbrCalls, 2);

  // Baked AO edge branches: no-Image null, finalize null, empty targets, failure, cache hit, concurrent dedup
  assert.equal(await loadBakedAoRawTexture('assets/ao/x.webp', null), null);
  assert.equal(finalizeBakedAoAtlasR8(null), null);
  const rawTex = new THREE.DataTexture(new Uint8Array(16), 2, 2, THREE.RGBAFormat);
  const fin = finalizeBakedAoAtlasR8(rawTex, 'custom_ao', { mipmaps: false });
  assert.equal(fin?.name, 'custom_ao');
  assert.equal(await loadBakedAoAtlasR8('assets/ao/x.webp', failLoader), null);

  assert.equal(await hydrateBakedAoAtlases({}, {}, { loader: okLoader }), false);
  assert.equal(await hydrateS1EnemyBakedAoAtlases({}, {}, { loader: okLoader }), false);

  const lib = createMaterialLibrary();
  assert.equal(await hydrateBakedAoAtlases({}, lib, { loader: failLoader }), false);
  const aoTex = {};
  const [r1, r2] = await Promise.all([
    hydrateBakedAoAtlases(aoTex, lib, { loader: okLoader }),
    hydrateBakedAoAtlases(aoTex, lib, { loader: okLoader }),
  ]);
  assert.equal(r1, true);
  assert.equal(r2, true);
  // Cached hit path (loader=null)
  assert.equal(await hydrateBakedAoAtlases(aoTex, lib), true);

  // Arwing baked AO: null guard, fail, success, cached hit
  assert.equal(await hydrateArwingBakedAoAtlas({}, null, { loader: okLoader }), false);
  assert.equal(await hydrateArwingBakedAoAtlas({}, arwing, { loader: failLoader }), false);
  const arwTex = {};
  assert.equal(await hydrateArwingBakedAoAtlas(arwTex, arwing, { loader: okLoader }), true);
  assert.equal(await hydrateArwingBakedAoAtlas(arwTex, arwing, { loader: failLoader }), true);
});
