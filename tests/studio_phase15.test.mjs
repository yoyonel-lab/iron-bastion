import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import {
  validateMaterialPatchPayload,
  STUDIO_ROLE,
  STUDIO_MSG_TYPE,
  createStudioMessage,
} from '../src/core/studioContracts.js';
import { createStudioLiveBridge } from '../src/app/studioLiveBridge.js';
import { createStudioBridgeServer } from '../scripts/studio_bridge.mjs';
import { applyProdMeshOverrides } from '../src/entities/prodMeshOverride.js';
import { applyPublishedMeshOverrides } from '../src/entities/prodMeshOverrideEntry.js';
import { validateLevelDefinition, LEVEL_SCHEMA_VERSION, isCustomPropKind } from '../src/core/levelSchema.js';
import { loadCustomPropsRegistry, spawnCustomPropsForLevel } from '../src/entities/customPropSpawner.js';
import { syncStudioTextures } from '../scripts/export_studio_textures.mjs';
import { exportStudioHitboxSpecs } from '../scripts/export_studio_hitboxes.mjs';
import { loadLevelSchema, registerLevel, resetBuiltinLevels } from '../src/gameplay/levelLoader.js';
import { exportSceneToGlbBuffer } from '../scripts/export_procedural_to_glb.mjs';

test('validateMaterialPatchPayload validates sliders, liveries, resets, and rejects invalid inputs', () => {
  const valid = validateMaterialPatchPayload({
    entityId: 'arwing_mk4',
    matName: 'mat_arwing_whiteMat',
    livery: 'STAR_WOLF',
    finish: 'METALLIC',
    baseColor: '#FF0000',
    emissiveColor: '#00AAFF',
    roughness: 1.5,
    metalness: -0.2,
    emissiveIntensity: 9.5,
    bumpScale: 5.0,
    reset: true,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.value?.baseColor, '#ff0000');
  assert.equal(valid.value?.roughness, 1);
  assert.equal(valid.value?.metalness, 0);
  assert.equal(valid.value?.emissiveIntensity, 8);
  assert.equal(valid.value?.bumpScale, 4);

  assert.equal(validateMaterialPatchPayload(null).ok, false);
  assert.equal(validateMaterialPatchPayload('bad').ok, false);
  assert.equal(validateMaterialPatchPayload({ entityId: 'bad_entity' }).ok, false);
  assert.equal(validateMaterialPatchPayload({ entityId: 'arwing_mk4', matName: 'BAD MAT!' }).ok, false);
  assert.equal(validateMaterialPatchPayload({ entityId: 'arwing_mk4', livery: 'bad!' }).ok, false);
  assert.equal(validateMaterialPatchPayload({ entityId: 'arwing_mk4', finish: 'UNKNOWN' }).ok, false);
  assert.equal(validateMaterialPatchPayload({ entityId: 'arwing_mk4', baseColor: 'not-hex' }).ok, false);
  assert.equal(validateMaterialPatchPayload({ entityId: 'arwing_mk4', emissiveColor: '#123' }).ok, false);
  assert.equal(validateMaterialPatchPayload({ entityId: 'arwing_mk4', roughness: 'NaN' }).ok, false);
  assert.equal(validateMaterialPatchPayload({ entityId: 'arwing_mk4' }).ok, false);
  assert.equal(validateMaterialPatchPayload({ entityId: 'arwing_mk4', matName: 'Hull' }).ok, false);
});

test('studio_bridge.mjs + studioLiveBridge.js live material.patch (livery, sliders, reset, reject)', async () => {
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0 });
  const info = await srv.start();

  const hullMat = new THREE.MeshStandardMaterial({
    name: 'arwing_whiteMat',
    color: 0xeef3fa,
    emissive: 0x000000,
    roughness: 0.34,
    metalness: 0.24,
  });
  hullMat.normalScale = new THREE.Vector2(1, 1);
  hullMat.bumpScale = 1;
  const hullMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), hullMat);
  hullMesh.name = 'arwing_whiteMat';
  const rollSpinPivot = new THREE.Group();
  rollSpinPivot.add(hullMesh);

  let lastLivery = null;
  let pausedRenders = 0;
  const api = {
    arwing: {
      rollSpinPivot,
      applyLivery: (p) => {
        lastLivery = p;
      },
    },
    getLoopRef: () => ({
      requestPausedRender: () => {
        pausedRenders += 1;
      },
    }),
  };

  const gameBridge = createStudioLiveBridge({
    api,
    urlParams: new URLSearchParams(`studio=1&studioHost=127.0.0.1&studioPort=${info.port}`),
    loc: { hostname: '127.0.0.1', protocol: 'http:', search: '?studio=1' },
    WebSocketCtor: globalThis.WebSocket,
  });
  assert.ok(gameBridge);

  const blenderWs = new globalThis.WebSocket(`ws://127.0.0.1:${info.port}`);
  const rxBlender = [];
  await new Promise((resolve, reject) => {
    blenderWs.onopen = resolve;
    blenderWs.onerror = reject;
  });
  blenderWs.onmessage = (ev) => rxBlender.push(JSON.parse(String(ev.data)));

  const waitFor = async (pred, timeoutMs = 2000) => {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > timeoutMs) throw new Error('waitFor_timeout');
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  await waitFor(() => gameBridge.getStats().connected);

  blenderWs.send(JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.HELLO, STUDIO_ROLE.BLENDER, {}, 'h1')));
  await waitFor(() => rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'h1'));

  // 1. Livery patch
  blenderWs.send(
    JSON.stringify(
      createStudioMessage(
        STUDIO_MSG_TYPE.MATERIAL_PATCH,
        STUDIO_ROLE.BLENDER,
        { entityId: 'arwing_mk4', livery: 'STAR_WOLF', finish: 'METALLIC' },
        'm-liv'
      )
    )
  );
  await waitFor(() => rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'm-liv'));
  assert.deepEqual(lastLivery, { shipLivery: 'STAR_WOLF', shipFinish: 'METALLIC' });

  // 2. PBR slider patch (with emissiveIntensity auto-copying baseColor + bumpScale + matName)
  blenderWs.send(
    JSON.stringify(
      createStudioMessage(
        STUDIO_MSG_TYPE.MATERIAL_PATCH,
        STUDIO_ROLE.BLENDER,
        {
          entityId: 'arwing_mk4',
          matName: 'mat_arwing_whiteMat',
          baseColor: '#fac72e',
          roughness: 0.14,
          metalness: 0.92,
          emissiveIntensity: 0.65,
          bumpScale: 1.75,
        },
        'm-pbr'
      )
    )
  );
  await waitFor(() => rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'm-pbr'));
  assert.equal(hullMat.color.getHexString(), 'fac72e');
  assert.equal(hullMat.roughness, 0.14);
  assert.equal(hullMat.metalness, 0.92);
  assert.equal(hullMat.emissiveIntensity, 0.65);
  assert.equal(hullMat.emissive.getHexString(), 'fac72e');
  assert.equal(hullMat.normalScale.x, 1.75);
  assert.equal(hullMat.bumpScale, 1.75);

  // 3. Reset patch restores original PBR snapshot
  blenderWs.send(
    JSON.stringify(
      createStudioMessage(
        STUDIO_MSG_TYPE.MATERIAL_PATCH,
        STUDIO_ROLE.BLENDER,
        { entityId: 'arwing_mk4', matName: 'mat_arwing_whiteMat', reset: true },
        'm-rst'
      )
    )
  );
  await waitFor(() => rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'm-rst'));
  assert.equal(hullMat.color.getHexString(), 'eef3fa');
  assert.equal(hullMat.roughness, 0.34);
  assert.equal(hullMat.metalness, 0.24);
  assert.equal(hullMat.normalScale.x, 1);

  // 4. Bridge rejects invalid material.patch
  blenderWs.send(
    JSON.stringify(
      createStudioMessage(STUDIO_MSG_TYPE.MATERIAL_PATCH, STUDIO_ROLE.BLENDER, { entityId: 'unknown_id' }, 'm-bad')
    )
  );
  await waitFor(() => rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.ERROR && m.id === 'm-bad'));

  // 5. Game bridge rejects untrusted role directly via handleMessage
  gameBridge.handleMessage(
    JSON.stringify(
      createStudioMessage(
        STUDIO_MSG_TYPE.MATERIAL_PATCH,
        STUDIO_ROLE.GAME,
        { entityId: 'arwing_mk4', roughness: 0.5 },
        'm-untrusted'
      )
    )
  );
  assert.ok(pausedRenders >= 3);

  blenderWs.close();
  gameBridge.dispose();
  await srv.stop();
});

test('applyProdMeshOverrides & applyPublishedMeshOverrides handle empty, valid GLB swap, invalid, and errors', async () => {
  // Build a valid tiny GLB in memory for radar_bastion
  const srcRoot = new THREE.Group();
  const srcMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial());
  srcMesh.name = 'bastion_hull';
  srcMesh.userData = { ibTargetName: 'bastion_hull' };
  srcRoot.add(srcMesh);
  const glbBuf = await exportSceneToGlbBuffer(srcRoot);

  // Serve GLB over local loopback HTTP for real GLTFLoader fetch
  const mismatchRoot = new THREE.Group();
  const mismatchMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  mismatchMesh.name = 'unrelated_mesh';
  mismatchRoot.add(mismatchMesh);
  const mismatchGlb = await exportSceneToGlbBuffer(mismatchRoot);

  const srv = http.createServer((req, res) => {
    if (req.url?.endsWith('/radar_bastion.glb')) {
      res.writeHead(200, { 'Content-Type': 'model/gltf-binary' });
      res.end(glbBuf);
      return;
    }
    if (req.url?.endsWith('/mismatch.glb')) {
      res.writeHead(200, { 'Content-Type': 'model/gltf-binary' });
      res.end(mismatchGlb);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const addr = /** @type {import('node:net').AddressInfo} */ (srv.address());
  const baseUrl = `http://127.0.0.1:${addr.port}/`;

  try {
    // Empty manifest -> 0 swapped without loading
    assert.deepEqual(await applyProdMeshOverrides({}, { overrides: [] }), {
      applied: [],
      skipped: [],
      totalSwapped: 0,
    });
    assert.deepEqual(
      await applyProdMeshOverrides(null, { overrides: [{ entityId: 'radar_bastion', file: 'a.glb' }] }),
      {
        applied: [],
        skipped: [],
        totalSwapped: 0,
      }
    );

    const liveMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    liveMesh.name = 'bastion_hull';
    const bastionRoot = new THREE.Group();
    bastionRoot.add(liveMesh);
    const api = { sceneryList: [{ kind: 'bastion', mesh: bastionRoot }] };

    const res = await applyProdMeshOverrides(
      api,
      {
        overrides: [
          { entityId: 'bad_id', file: 'bad.glb' },
          { entityId: 'radar_bastion', file: '../escape.glb' },
          { entityId: 'xfoil', file: 'xfoil.glb' },
          { entityId: 'radar_bastion', file: 'missing.glb' },
          { entityId: 'radar_bastion', file: 'mismatch.glb' },
          { entityId: 'radar_bastion', file: 'radar_bastion.glb' },
        ],
      },
      { baseUrl }
    );
    assert.deepEqual(res.applied, ['radar_bastion']);
    assert.equal(res.totalSwapped, 1);
    assert.ok(res.skipped.includes('bad_id'));
    assert.ok(res.skipped.includes('xfoil'));

    // Sector-filtered lazy hydration override (skips S1 when sector=2, applies S1 when sector=1)
    const sec2Res = await applyProdMeshOverrides(
      api,
      { overrides: [{ entityId: 'radar_bastion', file: 'radar_bastion.glb' }] },
      { baseUrl, sector: 2 }
    );
    assert.deepEqual(sec2Res.applied, []);
    const sec1Res = await applyProdMeshOverrides(
      api,
      { overrides: [{ entityId: 'radar_bastion', file: 'radar_bastion.glb' }] },
      { baseUrl, sector: 1 }
    );
    assert.deepEqual(sec1Res.applied, ['radar_bastion']);

    // prodMeshOverrideEntry paths
    assert.equal((await applyPublishedMeshOverrides(null)).totalSwapped, 0);
    assert.equal((await applyPublishedMeshOverrides(api, /** @type {any} */ (null))).totalSwapped, 0);
    assert.equal(
      (await applyPublishedMeshOverrides(api, { fetchImpl: async () => ({ ok: false, status: 404 }), sector: 2 }))
        .totalSwapped,
      0
    );
    assert.equal(
      (await applyPublishedMeshOverrides(api, async () => ({ ok: true, json: async () => ({ overrides: [] }) })))
        .totalSwapped,
      0
    );
    assert.equal(
      (
        await applyPublishedMeshOverrides(api, async () => {
          throw new Error('net_fail');
        })
      ).totalSwapped,
      0
    );
    const entryRes = await applyPublishedMeshOverrides(api, async () => ({
      ok: true,
      json: async () => ({ overrides: [{ entityId: 'xfoil', file: 'xfoil.glb' }] }),
    }));
    assert.equal(entryRes.totalSwapped, 0);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('customPropSpawner & levelSchema custom:<id> validation + batched InstancedMesh spawn', async () => {
  assert.equal(isCustomPropKind('custom:beacon_pylon'), true);
  assert.equal(isCustomPropKind('BAD!'), false);

  const validDef = {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 4,
    key: 'zone4',
    name: 'Test S4',
    biome: 'canyon',
    bossArchetype: 'iron_bastion',
    waves: [{ enemies: [{ kind: 'xfoil', x: 0, y: 8, z: -50 }] }],
    rings: [],
    bezierCurves: [],
    scenery: { props: [{ kind: 'custom:beacon_pylon', x: 10, y: 2, z: -40, scale: 1.5, rotY: 0.5 }] },
  };
  assert.equal(validateLevelDefinition(validDef).ok, true);
  assert.equal(
    validateLevelDefinition({ ...validDef, scenery: { props: [{ kind: 'custom:BAD!', x: 0, z: 0 }] } }).ok,
    false
  );

  // loadCustomPropsRegistry branches
  assert.deepEqual(await loadCustomPropsRegistry('u', /** @type {any} */ (null)), []);
  assert.deepEqual(await loadCustomPropsRegistry('u', async () => ({ ok: false, status: 404 })), []);
  const regList = await loadCustomPropsRegistry('u', async () => ({
    ok: true,
    json: async () => ({
      props: [
        { id: 'custom:beacon_pylon', glb: 'assets/studio/entities/beacon_pylon.glb', defaultScale: 1.2 },
        { id: 'custom:bad_path', glb: '../escape.glb' },
        { id: 'custom:err_glb', glb: 'assets/studio/entities/err_glb.glb' },
        { id: 'custom:empty_glb', glb: 'assets/studio/entities/empty_glb.glb' },
      ],
    }),
  }));
  assert.equal(regList.length, 4);

  // Empty props -> early exit
  const emptyRes = await spawnCustomPropsForLevel(new THREE.Group(), [], { scenery: { props: [] } });
  assert.equal(emptyRes.totalInstances, 0);

  // Real InstancedMesh spawn + skipped invalid/error/empty props
  const group = new THREE.Group();
  const sceneryList = [];
  const res = await spawnCustomPropsForLevel(
    group,
    sceneryList,
    {
      scenery: {
        props: [
          { kind: 'oilrig', x: 0, z: -30 },
          { kind: 'custom:beacon_pylon', x: 10, y: 1, z: -40, scale: 2, rotY: 0.5 },
          { kind: 'custom:beacon_pylon', x: -10, z: -80 },
          { kind: 'custom:bad_path', x: 0, z: -50 },
          { kind: 'custom:err_glb', x: 0, z: -60 },
          { kind: 'custom:empty_glb', x: 0, z: -70 },
        ],
      },
    },
    {
      registry: regList,
      floorY: 4,
      loadGlbScene: async (glb) => {
        if (glb.includes('err_glb')) throw new Error('load_err');
        const g = new THREE.Group();
        if (glb.includes('empty_glb')) return g;
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshStandardMaterial());
        const mNoMat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), /** @type {any} */ (null));
        g.add(m, mNoMat);
        return g;
      },
    }
  );
  assert.deepEqual(res.spawnedKinds, ['custom:beacon_pylon']);
  assert.equal(res.totalInstances, 2);
  assert.equal(res.instancedMeshes.length, 2);
  assert.equal(res.instancedMeshes[0].count, 2);
  assert.equal(group.children.length, 2);
  assert.equal(sceneryList.length, 2);
  assert.equal(sceneryList[0].isCustomProp, true);
  assert.equal(sceneryList[0].currPos.y, 5);
  assert.equal(sceneryList[0].prevPos.z, -40);
  assert.equal(/** @type {any} */ (sceneryList).instancedMeshes.length, 2);
  // Visibility & corridor sync: hidden initially -> visible on toggle -> syncInstances updates matrix
  assert.equal(res.instancedMeshes[0].visible, false);
  sceneryList[0].mesh.visible = true;
  sceneryList[0].currPos.z = -12;
  /** @type {any} */ (sceneryList).syncInstances();
  assert.equal(res.instancedMeshes[0].visible, true);

  // Stale async generation guard (isActive -> false) discards late spawn cleanly
  const staleList = [];
  const staleRes = await spawnCustomPropsForLevel(
    new THREE.Group(),
    staleList,
    { scenery: { props: [{ kind: 'custom:beacon_pylon', x: 0, z: -20 }] } },
    {
      registry: regList,
      isActive: () => false,
      loadGlbScene: async () => new THREE.Group(),
    }
  );
  assert.equal(staleRes.totalInstances, 0);
  assert.equal(staleList.length, 0);

  // Exercise fetchImpl registry path (when registry option is omitted)
  const fetchSpawnRes = await spawnCustomPropsForLevel(
    null,
    null,
    { scenery: { props: [{ kind: 'custom:beacon_pylon', x: 1, z: -2 }] } },
    {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          props: [{ id: 'custom:beacon_pylon', glb: 'assets/studio/entities/beacon_pylon.glb' }],
        }),
      }),
      loadGlbScene: async () => {
        const g = new THREE.Group();
        g.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [new THREE.MeshStandardMaterial()]));
        return g;
      },
    }
  );
  assert.equal(fetchSpawnRes.totalInstances, 1);
});

test('scripts syncStudioTextures and exportStudioHitboxSpecs execute cleanly into temp dir', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-studio-p15-'));
  try {
    const texRes = syncStudioTextures({ outDir: path.join(tmpDir, 'textures') });
    assert.ok(texRes.decodedCount >= 20);
    assert.ok(fs.existsSync(texRes.manifestPath));
    const hbRes = exportStudioHitboxSpecs(path.join(tmpDir, 'hitboxes.json'));
    assert.ok(hbRes.entityCount >= 18);
    assert.ok(fs.existsSync(hbRes.outPath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('levelLoader lazy loadLevelSchema and quickValidateLevel rejection branches', async () => {
  const schema = await loadLevelSchema();
  assert.equal(typeof schema.validateLevelDefinition, 'function');

  assert.equal(registerLevel(null).ok, false);
  const bad = registerLevel({ id: 0, name: '', biome: 'lava', bossArchetype: 'none', scenery: null, waves: [] });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 6);

  const regOk = registerLevel({
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 5,
    key: 'zone5',
    name: 'Zone 5',
    biome: 'canyon',
    bossArchetype: 'iron_bastion',
    pacing: { targetMinDurationSec: 55, targetMaxDurationSec: 80 },
    entryComms: { title: 'SECTOR 5', lines: ['GO'] },
    initialEncounter: { kind: 'xfoil', count: 2 },
    waves: [{ enemies: [{ kind: 'xfoil', x: 0, y: 8, z: -50 }] }],
    rings: [],
    bezierCurves: [],
    scenery: { props: [] },
  });
  assert.equal(regOk.ok, true);
  assert.deepEqual(regOk.level?.pacing, { targetMinDurationSec: 55, targetMaxDurationSec: 80 });
  assert.deepEqual(regOk.level?.entryComms, { title: 'SECTOR 5', lines: ['GO'] });
  assert.deepEqual(regOk.level?.initialEncounter, { kind: 'xfoil', count: 2 });
  resetBuiltinLevels();
});
