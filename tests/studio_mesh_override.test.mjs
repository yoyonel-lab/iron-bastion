import { flushMicrotasks, createConditionWaiter } from './helpers/asyncWait.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as THREE from 'three';
import { createStudioLiveBridge } from '../src/app/studioLiveBridge.js';
import {
  STUDIO_ENTITY_SPECS,
  STUDIO_MSG_TYPE,
  STUDIO_ROLE,
  createStudioMessage,
  isAllowedStudioEntityId,
  resolveStudioBridgeToken,
  validateStudioMeshReloadUrl,
} from '../src/core/studioContracts.js';
import {
  applyEntityGlbOverride,
  collectEntityMeshTargets,
  ensureGltfLoader,
  extractGlbMeshMap,
  loadAndApplyGlbOverride,
  normalizeStudioGeometry,
  restoreProceduralEntity,
} from '../src/entities/meshOverrideLoader.js';
import {
  buildArwingExportScene,
  buildRadarBastionExportScene,
  exportSceneToGlbBuffer,
} from '../scripts/export_procedural_to_glb.mjs';
import { createStudioBridgeServer } from '../scripts/studio_bridge.mjs';
import { GLTFLoader } from '../vendor/three/examples/jsm/loaders/GLTFLoader.js';

test('normalizeStudioGeometry remaps _ib_* attributes and preserves uv1 & vertex colors', () => {
  const src = new THREE.BoxGeometry(1, 1, 1);
  const count = src.attributes.position.count;
  src.setAttribute('_ib_part_id', new THREE.BufferAttribute(new Float32Array(count).fill(3), 1));
  src.setAttribute('_ib_ao_occ', new THREE.BufferAttribute(new Float32Array(count).fill(0.75), 1));
  src.setAttribute('_ib_nozzle_mask', new THREE.BufferAttribute(new Float32Array(count).fill(0.5), 1));

  const template = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const tc = template.attributes.position.count;
  template.setAttribute('uv1', template.attributes.uv.clone());
  template.setAttribute('color', new THREE.BufferAttribute(new Float32Array(tc * 3).fill(1), 3));

  const out = normalizeStudioGeometry(src, template);
  assert.equal(out.index, null);
  assert.ok(out.attributes.aPartId);
  assert.equal(out.attributes.aPartId.getX(0), 3);
  assert.equal(out.attributes.aAoOcc.getX(0), 0.75);
  assert.equal(out.attributes.aNozzleMask.getX(0), 0.5);
  assert.ok(out.attributes.uv1);
  assert.ok(out.attributes.color);
  assert.equal(out.attributes._ib_part_id, undefined);
});

test('normalizeStudioGeometry synthesizes fallback attributes when GLB omits custom attrs', () => {
  const raw = new THREE.BufferGeometry();
  raw.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  const tpl = new THREE.BufferGeometry();
  tpl.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  tpl.setAttribute('aPartId', new THREE.BufferAttribute(new Float32Array(3), 1));
  tpl.setAttribute('aAoOcc', new THREE.BufferAttribute(new Float32Array(3), 1));
  tpl.setAttribute('aNozzleMask', new THREE.BufferAttribute(new Float32Array(3), 1));
  tpl.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(6), 2));

  const out = normalizeStudioGeometry(raw, tpl, { ibPartId: 2 });
  assert.equal(out.attributes.aPartId.getX(0), 2);
  assert.equal(out.attributes.aAoOcc.getX(0), 1);
  assert.equal(out.attributes.aNozzleMask.getX(0), 0);
  assert.ok(out.attributes.normal);
  assert.ok(out.attributes.uv);
  assert.ok(out.attributes.uv1);
});

test('collectEntityMeshTargets and applyEntityGlbOverride swap in-place with +0 draw calls', () => {
  const pivot = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial();
  const origGeo = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const m1 = new THREE.Mesh(origGeo, mat);
  m1.name = 'arwing_whiteMat';
  pivot.add(m1);

  const targets = collectEntityMeshTargets({ arwing: { rollSpinPivot: pivot } }, 'arwing_mk4');
  assert.equal(targets.size, 1);

  const gltfScene = new THREE.Group();
  const replacement = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial());
  replacement.name = 'arwing_whiteMat.001';
  gltfScene.add(replacement);

  const map = extractGlbMeshMap(gltfScene);
  assert.ok(map.has('arwing_whiteMat'));

  const res = applyEntityGlbOverride(targets, gltfScene);
  assert.equal(res.swapped, 1);
  assert.equal(res.skipped, 0);
  assert.equal(m1.material, mat, 'Original Iron Bastion shader material must stay untouched');
  assert.equal(m1.userData._proceduralGeo, origGeo, 'Procedural fallback geometry must be preserved');
  assert.notEqual(m1.geometry, origGeo);

  // Second override disposes previous override geometry without touching procedural fallback
  const prevOverride = m1.geometry;
  let disposed = false;
  prevOverride.dispose = () => {
    disposed = true;
  };
  const gltf2 = new THREE.Group();
  const rep2 = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 3), new THREE.MeshStandardMaterial());
  rep2.name = 'arwing_whiteMat';
  rep2.scale.set(1.2, 1.2, 1.2);
  gltf2.add(rep2);
  const res2 = applyEntityGlbOverride(targets, gltf2);
  assert.equal(res2.swapped, 1);
  assert.equal(disposed, true);
  assert.equal(m1.userData._proceduralGeo, origGeo);

  // Unknown entity & missing target branch coverage
  const missingTargets = new Map([['does_not_exist', [m1]]]);
  assert.equal(applyEntityGlbOverride(missingTargets, gltf2).skipped, 1);
  assert.equal(collectEntityMeshTargets({}, 'unknown').size, 0);
  assert.equal(extractGlbMeshMap(null).size, 0);

  // Radar bastion scenery collection
  const bastionGroup = new THREE.Group();
  const hull = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  hull.name = 'bastion_hull';
  bastionGroup.add(hull);
  const bTargets = collectEntityMeshTargets(
    {
      sceneryList: [
        { kind: 'oilrig', mesh: new THREE.Group() },
        { kind: 'bastion', mesh: bastionGroup },
      ],
    },
    'radar_bastion'
  );
  assert.equal(bTargets.size, 1);
});

test('loadAndApplyGlbOverride fetches via lazy GLTFLoader and handles HTTP failures', async () => {
  const loader = await ensureGltfLoader();
  assert.ok(loader);
  const { root } = buildRadarBastionExportScene();
  const glbBuf = await exportSceneToGlbBuffer(root);
  const ab = glbBuf.buffer.slice(glbBuf.byteOffset, glbBuf.byteOffset + glbBuf.byteLength);

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) =>
      String(url).includes('missing')
        ? { ok: false, status: 404 }
        : { ok: true, status: 200, arrayBuffer: async () => ab };

    const g = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    hull.name = 'bastion_hull';
    g.add(hull);
    const targets = collectEntityMeshTargets({ sceneryList: [{ kind: 'bastion', mesh: g }] }, 'radar_bastion');
    const res = await loadAndApplyGlbOverride('http://127.0.0.1/live/radar_bastion.glb', targets);
    assert.equal(res.ok, true);
    assert.equal(res.swapped, 1);
    await assert.rejects(
      () => loadAndApplyGlbOverride('http://127.0.0.1/live/missing.glb', targets),
      /glb_fetch_failed_404/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('export_procedural_to_glb round-trips arwing_mk4 and radar_bastion through GLTFLoader', async () => {
  const loader = new GLTFLoader();
  for (const [builder, minMeshes] of [
    [buildArwingExportScene, 7],
    [buildRadarBastionExportScene, 3],
  ]) {
    const { root, totalTris } = builder();
    assert.ok(totalTris > 50);
    const buf = await exportSceneToGlbBuffer(root);
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'glTF');
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const gltf = await new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject));
    const map = extractGlbMeshMap(gltf.scene);
    assert.ok(map.size >= minMeshes, `Expected >= ${minMeshes} meshes, got ${map.size}`);
  }
});

test('studio_bridge /live/* enforces local Origin CORS, serves GLB, and studioLiveBridge handles MESH_RELOAD', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-studio-live-'));
  const liveDir = path.join(tmpRoot, '.cache', 'studio', 'live');
  fs.mkdirSync(liveDir, { recursive: true });
  const { root } = buildRadarBastionExportScene();
  const glbBuf = await exportSceneToGlbBuffer(root);
  fs.writeFileSync(path.join(liveDir, 'radar_bastion.glb'), glbBuf);

  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0, repoRoot: tmpRoot });
  const { port } = await srv.start();
  try {
    const base = `http://127.0.0.1:${port}`;
    const resOk = await fetch(`${base}/live/radar_bastion.glb`, {
      headers: { Origin: 'http://127.0.0.1:8080' },
    });
    assert.equal(resOk.status, 200);
    assert.equal(resOk.headers.get('content-type'), 'model/gltf-binary');
    assert.equal(resOk.headers.get('access-control-allow-origin'), 'http://127.0.0.1:8080');

    const resEvil = await fetch(`${base}/live/radar_bastion.glb`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(resEvil.status, 403);

    const resMiss = await fetch(`${base}/live/nonexistent.glb`);
    assert.equal(resMiss.status, 404);

    // Drive studioLiveBridge MESH_RELOAD (ACK + ERROR paths) via fake WebSocket
    const sent = [];
    let sock;
    const sentWaiter = createConditionWaiter();
    class FakeWs {
      constructor() {
        this.readyState = 1;
        sock = this;
        queueMicrotask(() => this.onopen?.());
      }
      send(raw) {
        sent.push(JSON.parse(raw));
        sentWaiter.notify();
      }
      close() {
        this.readyState = 3;
      }
    }
    const bastionGroup = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    hull.name = 'bastion_hull';
    bastionGroup.add(hull);
    let pausedRenderCalls = 0;
    const bridge = createStudioLiveBridge({
      api: {
        sceneryList: [{ kind: 'bastion', mesh: bastionGroup }],
        getLoopRef: () => ({ requestPausedRender: () => (pausedRenderCalls += 1) }),
      },
      urlParams: new URLSearchParams(`studio=1&studioPort=${port}`),
      loc: { hostname: '127.0.0.1', protocol: 'http:', search: `?studio=1&studioPort=${port}` },
      WebSocketCtor: FakeWs,
    });
    await flushMicrotasks();
    await sentWaiter.waitFor(() => sent.some((m) => m.type === STUDIO_MSG_TYPE.HELLO));

    sock.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.MESH_RELOAD,
          STUDIO_ROLE.BLENDER,
          { entityId: 'radar_bastion', url: `${base}/live/radar_bastion.glb`, rev: 7 },
          'req-ok'
        )
      ),
    });
    await sentWaiter.waitFor(() => sent.some((m) => m.id === 'req-ok'));
    fs.unlinkSync(path.join(liveDir, 'radar_bastion.glb'));
    sock.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.MESH_RELOAD,
          STUDIO_ROLE.BLENDER,
          { entityId: 'radar_bastion', url: `${base}/live/radar_bastion.glb?rev=8`, rev: 8 },
          'req-err'
        )
      ),
    });
    await sentWaiter.waitFor(() => sent.some((m) => m.id === 'req-err'));
    const ack = sent.find((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'req-ok');
    const err = sent.find((m) => m.type === STUDIO_MSG_TYPE.ERROR && m.id === 'req-err');
    assert.equal(ack?.payload?.swapped, 1);
    assert.equal(ack?.payload?.rev, 7);
    assert.equal(pausedRenderCalls, 1);
    assert.equal(err?.payload?.code, 'mesh_reload_failed');
    bridge.dispose();
  } finally {
    await srv.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('entity_registry.json matches JS STUDIO_ENTITY_SPECS 1:1 and validateStudioMeshReloadUrl blocks untrusted URLs', () => {
  const regPath = path.resolve('blender/iron_bastion_studio/entity_registry.json');
  const pyReg = JSON.parse(fs.readFileSync(regPath, 'utf8')).entities;
  assert.equal(Object.keys(STUDIO_ENTITY_SPECS).length, 31);
  assert.deepEqual(Object.keys(pyReg).sort(), Object.keys(STUDIO_ENTITY_SPECS).sort());
  for (const [id, spec] of Object.entries(STUDIO_ENTITY_SPECS)) {
    assert.equal(isAllowedStudioEntityId(id), true);
    assert.equal(pyReg[id].category, spec.category);
    assert.equal(pyReg[id].sector, spec.sector);
    assert.equal(pyReg[id].meshPrefix, spec.meshPrefix);
    assert.equal(pyReg[id].maxTris, spec.maxTris);
    assert.equal(pyReg[id].uv2Required ?? true, spec.uv2Required);
    assert.deepEqual(pyReg[id].uv2Exempt, [...spec.uv2Exempt]);
    assert.deepEqual(pyReg[id].requiredEmpties, [...spec.requiredEmpties]);
    assert.deepEqual(pyReg[id].requiredAttrs, [...spec.requiredAttrs]);
    if ('uv2Meshes' in spec) assert.deepEqual(pyReg[id].uv2Meshes, [...spec.uv2Meshes]);
  }
  assert.equal(isAllowedStudioEntityId('../escape'), false);

  const wsUrl = 'ws://127.0.0.1:4174';
  assert.equal(
    validateStudioMeshReloadUrl('http://127.0.0.1:4174/live/arwing_mk4.glb?rev=42', wsUrl, 'arwing_mk4'),
    true
  );
  assert.equal(
    validateStudioMeshReloadUrl('https://evil.example/live/arwing_mk4.glb', wsUrl, 'arwing_mk4'),
    false
  );
  assert.equal(
    validateStudioMeshReloadUrl('http://127.0.0.1:9999/live/arwing_mk4.glb', wsUrl, 'arwing_mk4'),
    false
  );
  assert.equal(validateStudioMeshReloadUrl('http://127.0.0.1:4174/live/other.glb', wsUrl, 'arwing_mk4'), false);
  assert.equal(
    validateStudioMeshReloadUrl('ftp://127.0.0.1:4174/live/arwing_mk4.glb', wsUrl, 'arwing_mk4'),
    false
  );
  assert.equal(
    validateStudioMeshReloadUrl('data:application/octet-stream;base64,AA==', wsUrl, 'arwing_mk4'),
    false
  );
  assert.equal(validateStudioMeshReloadUrl('not-a-url', wsUrl, 'arwing_mk4'), false);
  assert.equal(resolveStudioBridgeToken(new URLSearchParams('studioToken=abc123')), 'abc123');
});

test('restoreProceduralEntity performs real swap -> rollback -> identity verification without disposing _proceduralGeo', () => {
  const mat = new THREE.MeshStandardMaterial();
  const origGeo = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  let origDisposed = false;
  origGeo.dispose = () => {
    origDisposed = true;
  };
  const m1 = new THREE.Mesh(origGeo, mat);
  const m2 = new THREE.Mesh(origGeo, mat);
  m1.name = 'bastion_hull';
  m2.name = 'bastion_hull';
  const targets = new Map([['bastion_hull', [m1, m2]]]);

  const gltfScene = new THREE.Group();
  const rep = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
  rep.name = 'bastion_hull';
  gltfScene.add(rep);

  applyEntityGlbOverride(targets, gltfScene);
  assert.notEqual(m1.geometry, origGeo);
  assert.equal(m1.geometry, m2.geometry);
  let overrideDisposed = 0;
  m1.geometry.dispose = () => {
    overrideDisposed += 1;
  };

  const rb = restoreProceduralEntity(targets);
  assert.deepEqual(rb, { restored: 1, unchanged: 0 });
  assert.equal(m1.geometry, origGeo);
  assert.equal(m2.geometry, origGeo);
  assert.equal(origDisposed, false);
  assert.equal(overrideDisposed, 1, 'Shared override geometry must be disposed exactly once');
  assert.deepEqual(restoreProceduralEntity(targets), { restored: 0, unchanged: 1 });
});

test('concurrent mesh.reload race discards stale load, preserves newer rev, and rejects untrusted role/URL', async () => {
  const { root } = buildRadarBastionExportScene();
  const glbBuf = await exportSceneToGlbBuffer(root);
  const ab = glbBuf.buffer.slice(glbBuf.byteOffset, glbBuf.byteOffset + glbBuf.byteLength);

  const origFetch = globalThis.fetch;
  let releaseSlow;
  const slowGate = new Promise((r) => {
    releaseSlow = r;
  });
  try {
    globalThis.fetch = async (url) => {
      if (String(url).includes('rev=100')) await slowGate;
      return { ok: true, status: 200, arrayBuffer: async () => ab.slice(0) };
    };

    const sent = [];
    let sock;
    const sentWaiter = createConditionWaiter();
    class FakeWs {
      constructor() {
        this.readyState = 1;
        sock = this;
        queueMicrotask(() => this.onopen?.());
      }
      send(raw) {
        sent.push(JSON.parse(raw));
        sentWaiter.notify();
      }
      close() {
        this.readyState = 3;
      }
    }
    const bastionGroup = new THREE.Group();
    const origGeo = new THREE.BoxGeometry(1, 1, 1);
    const hull = new THREE.Mesh(origGeo, new THREE.MeshStandardMaterial());
    hull.name = 'bastion_hull';
    bastionGroup.add(hull);

    const bridge = createStudioLiveBridge({
      api: { sceneryList: [{ kind: 'bastion', mesh: bastionGroup }] },
      urlParams: new URLSearchParams('studio=1&studioPort=4174&studioToken=secret-tok'),
      loc: { hostname: '127.0.0.1', protocol: 'http:', search: '?studio=1' },
      WebSocketCtor: FakeWs,
    });
    await flushMicrotasks();
    await sentWaiter.waitFor(() => sent.some((m) => m.type === STUDIO_MSG_TYPE.HELLO));
    const hello = sent.find((m) => m.type === STUDIO_MSG_TYPE.HELLO);
    assert.equal(hello?.payload?.token, 'secret-tok');

    // Untrusted external URL & non-blender role must be rejected
    sock.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.MESH_RELOAD,
          STUDIO_ROLE.BLENDER,
          { entityId: 'radar_bastion', url: 'https://evil.example/live/radar_bastion.glb' },
          'bad-url'
        )
      ),
    });
    sock.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.MESH_RELOAD,
          STUDIO_ROLE.CLI,
          { entityId: 'radar_bastion', url: 'http://127.0.0.1:4174/live/radar_bastion.glb' },
          'bad-role'
        )
      ),
    });

    // Launch slow rev=100, then fast rev=200 before rev=100 finishes
    sock.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.MESH_RELOAD,
          STUDIO_ROLE.BLENDER,
          { entityId: 'radar_bastion', url: 'http://127.0.0.1:4174/live/radar_bastion.glb?rev=100', rev: 100 },
          'req-100'
        )
      ),
    });
    sock.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.MESH_RELOAD,
          STUDIO_ROLE.BLENDER,
          { entityId: 'radar_bastion', url: 'http://127.0.0.1:4174/live/radar_bastion.glb?rev=200', rev: 200 },
          'req-200'
        )
      ),
    });
    await sentWaiter.waitFor(() => sent.some((m) => m.id === 'req-200'));
    const geoAfter200 = hull.geometry;
    releaseSlow();
    await sentWaiter.waitFor(() => sent.some((m) => m.id === 'req-100'));

    assert.equal(hull.geometry, geoAfter200, 'Stale rev=100 must NOT overwrite rev=200 geometry');
    const ack200 = sent.find((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'req-200');
    const ack100 = sent.find((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'req-100');
    assert.equal(ack200?.payload?.rev, 200);
    assert.equal(ack200?.payload?.swapped, 1);
    assert.equal(ack100?.payload?.stale, true);
    assert.equal(sent.find((m) => m.id === 'bad-url')?.payload?.code, 'mesh_reload_untrusted');
    assert.equal(sent.find((m) => m.id === 'bad-role')?.payload?.code, 'mesh_reload_untrusted');

    // WS rollback restores exact origGeo
    sock.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.MESH_RELOAD,
          STUDIO_ROLE.BLENDER,
          { entityId: 'radar_bastion', rollback: true },
          'req-rb'
        )
      ),
    });
    await sentWaiter.waitFor(() => sent.some((m) => m.id === 'req-rb'));
    assert.equal(hull.geometry, origGeo);
    assert.equal(sent.find((m) => m.id === 'req-rb')?.payload?.rollback, true);
    bridge.dispose();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('studio_bridge /live/* enforces sessionToken, O_NOFOLLOW symlink block, HEAD & 405 Method Not Allowed', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-studio-sec-'));
  const liveDir = path.join(tmpRoot, '.cache', 'studio', 'live');
  fs.mkdirSync(liveDir, { recursive: true });
  const secretFile = path.join(tmpRoot, 'outside.glb');
  fs.writeFileSync(secretFile, Buffer.from('glTF_outside'));
  fs.writeFileSync(path.join(liveDir, 'valid.glb'), Buffer.from('glTF_valid_bytes'));
  fs.symlinkSync(secretFile, path.join(liveDir, 'symlink.glb'));

  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0, repoRoot: tmpRoot, sessionToken: 's3cr3t' });
  const { port } = await srv.start();
  try {
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/live/valid.glb`)).status, 401);
    assert.equal((await fetch(`${base}/live/valid.glb?token=wrong`)).status, 401);
    assert.equal((await fetch(`${base}/live/valid.glb?token=s3cr3t`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${base}/live/symlink.glb?token=s3cr3t`)).status, 404);
    const headRes = await fetch(`${base}/live/valid.glb?token=s3cr3t`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('content-length'), String(Buffer.byteLength('glTF_valid_bytes')));
    const getRes = await fetch(`${base}/live/valid.glb`, { headers: { 'X-Studio-Token': 's3cr3t' } });
    assert.equal(getRes.status, 200);
    assert.equal(await getRes.text(), 'glTF_valid_bytes');
  } finally {
    await srv.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('collectEntityMeshTargets covers enemies (with lazy hydration), bosses, instanced scenery, gring, and boss_backdrop', () => {
  const mat = new THREE.MeshStandardMaterial();
  const mkMesh = (name = '', targetName = '') => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    if (name) m.name = name;
    if (targetName) m.userData.ibTargetName = targetName;
    return m;
  };

  // Lazy enemy pool hydration
  const enemyGrp = new THREE.Group();
  enemyGrp.add(mkMesh(), mkMesh('', 'xfoil_custom'));
  let hydrated = false;
  const lazyPool = {
    slots: [],
    hydrate() {
      hydrated = true;
      this.slots.push({ kind: 'xfoil', mesh: enemyGrp });
    },
  };
  const enemyTargets = collectEntityMeshTargets({ arenas: { enemyPools: { xfoil: lazyPool } } }, 'xfoil');
  assert.equal(hydrated, true);
  assert.ok(enemyTargets.has('xfoil_m00'));
  assert.ok(enemyTargets.has('xfoil_custom'));

  // Fallback api.enemies array when arenas.enemyPools absent
  const enemyFallback = collectEntityMeshTargets({ enemies: [{ kind: 'frigate', mesh: enemyGrp }] }, 'frigate');
  assert.ok(enemyFallback.has('frigate_m00'));

  // Boss root collection
  const bossRoot = new THREE.Group();
  bossRoot.add(mkMesh(), mkMesh());
  const bossTargets = collectEntityMeshTargets({ boss: { root: bossRoot } }, 'iron_bastion');
  assert.equal(bossTargets.size, 2);
  assert.ok(bossTargets.has('iron_bastion_m00'));

  // Instanced scenery batch (oilrig)
  const inst0 = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, 2);
  const inst1 = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, 2);
  const rigList = [{ kind: 'oilrig', mesh: new THREE.Group() }];
  rigList.lodSys = { batches: [{ mode: 'instanced', slots: rigList, parts: [{ inst: inst0 }, { inst: inst1 }] }] };
  const rigTargets = collectEntityMeshTargets({ sceneryList: rigList }, 'oilrig');
  assert.equal(rigTargets.size, 2);
  assert.equal(rigTargets.get('oilrig_m00')?.[0], inst0);

  // G-Ring pools
  const ringGrp = new THREE.Group();
  ringGrp.add(mkMesh());
  const ringTargets = collectEntityMeshTargets(
    { arenas: { ringPools: { standard: { slots: [{ mesh: ringGrp }] }, upgrade: { slots: [] } } } },
    'gring'
  );
  assert.ok(ringTargets.has('gring_m00'));

  // Boss backdrop sceneryProp
  const bd = new THREE.Group();
  bd.add(mkMesh());
  const jList = [];
  jList.bossBackdrop = bd;
  const bdTargets = collectEntityMeshTargets({ jungleSceneryList: jList }, 'boss_backdrop');
  assert.ok(bdTargets.has('boss_backdrop_m00'));
});

test('export_procedural_to_glb normalizes Uint8 normalized aAoOcc to [0, 1] float range', async () => {
  const { buildEntityExportScene } = await import('../scripts/export_procedural_to_glb.mjs');
  const { root } = buildEntityExportScene('canyon_goliath');
  let checked = 0;
  root.traverse((o) => {
    const attr = /** @type {any} */ (o)?.geometry?.attributes?._ib_ao_occ;
    if (!attr) return;
    checked += 1;
    for (let i = 0; i < attr.count; i++) {
      const v = attr.getX(i);
      assert.ok(v >= 0 && v <= 1, `Expected normalized _ib_ao_occ in [0,1], got ${v}`);
    }
  });
  assert.ok(checked > 0, 'Expected at least one mesh with _ib_ao_occ on canyon_goliath');
});
