import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  STUDIO_ENTITY_IDS,
  resolveStudioEntityBlendRelPath,
  validateOpenEntityPayload,
} from '../src/core/studioContracts.js';
import { createStudioBridgeServer } from '../scripts/studio_bridge.mjs';
import {
  createStudioWorkbench,
  computeWorkbenchCameraPose,
  resolveBridgeHttpBase,
} from '../src/app/studioWorkbench.js';
import { createDebugApiMounter } from '../src/app/debugWiring.js';

test('STUDIO_ENTITY_IDS length is 32 and resolveStudioEntityBlendRelPath works correctly', () => {
  assert.equal(STUDIO_ENTITY_IDS.length, 32);
  for (const id of STUDIO_ENTITY_IDS) {
    const rel = resolveStudioEntityBlendRelPath(id);
    assert.equal(typeof rel, 'string');
    assert.ok(rel.endsWith('.blend'));
  }

  // Custom props matching real ops_level.py custom_props.json schema (`id: "custom:<slug>"`, `blend`)
  const customProps = [
    { id: 'custom:my_prop', blend: 'assets-src/blender/custom/my_prop.blend' },
    { id: 'custom:fallback_prop' },
  ];
  assert.equal(
    resolveStudioEntityBlendRelPath('custom:my_prop', customProps),
    'assets-src/blender/custom/my_prop.blend'
  );
  assert.equal(
    resolveStudioEntityBlendRelPath('custom:fallback_prop', customProps),
    'assets-src/blender/custom/fallback_prop.blend'
  );
  assert.equal(resolveStudioEntityBlendRelPath('custom:unknown', customProps), null);
  assert.equal(resolveStudioEntityBlendRelPath('unknown', customProps), null);

  // Invalid / traversal paths rejected
  assert.equal(resolveStudioEntityBlendRelPath('../../etc/passwd'), null);
  assert.equal(resolveStudioEntityBlendRelPath('unknown_ship'), null);
  assert.equal(resolveStudioEntityBlendRelPath(null), null);
});

test('validateOpenEntityPayload validates correct payloads and rejects bad inputs', () => {
  const valid = validateOpenEntityPayload({ entityId: 'xfoil', force: true });
  assert.equal(valid.ok, true);
  assert.equal(valid.value?.entityId, 'xfoil');
  assert.equal(valid.value?.force, true);

  assert.equal(validateOpenEntityPayload(null).ok, false);
  assert.equal(validateOpenEntityPayload('not-obj').ok, false);
  assert.equal(validateOpenEntityPayload({ entityId: '../../etc/passwd' }).ok, false);
  assert.equal(validateOpenEntityPayload({ entityId: 'unknown_entity' }).ok, false);
});

test('studio_bridge HTTP endpoints (OPTIONS CORS, GET 405, token auth, open-blend hardening & dispatch)', async () => {
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0 });
  const info = await srv.start();

  try {
    const base = `http://127.0.0.1:${info.port}`;

    // 1. OPTIONS CORS preflight (allowed vs disallowed origin)
    const resOptAllowed = await fetch(`${base}/studio/open-blend`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:4173' },
    });
    assert.equal(resOptAllowed.status, 204);
    assert.equal(resOptAllowed.headers.get('access-control-allow-origin'), 'http://localhost:4173');

    const resOptDenied = await fetch(`${base}/studio/open-blend`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://malicious-origin.com' },
    });
    assert.equal(resOptDenied.status, 403);

    // 2. GET method -> 405 & POST without bridge sessionToken -> 403 session_token_required
    const resGet = await fetch(`${base}/studio/open-blend`, { method: 'GET' });
    assert.equal(resGet.status, 405);
    const resNoSessionTok = await fetch(`${base}/studio/open-blend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entityId: 'arwing_mk4' }),
    });
    assert.equal(resNoSessionTok.status, 403);

    // 3. Bridge started with sessionToken enforces auth, size cap, allowlist, spawn & ws_switch
    let spawnedArgs = null;
    const tokenSrv = createStudioBridgeServer({
      host: '127.0.0.1',
      port: 0,
      sessionToken: 'secret123',
      spawnBlender: (args) => {
        spawnedArgs = args;
        return { pid: 9999, isFlatpak: false };
      },
    });
    const tokenInfo = await tokenSrv.start();
    const tokenBase = `http://127.0.0.1:${tokenInfo.port}`;

    try {
      const resNoToken = await fetch(`${tokenBase}/studio/open-blend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityId: 'arwing_mk4' }),
      });
      assert.equal(resNoToken.status, 401);

      const resBadToken = await fetch(`${tokenBase}/studio/open-blend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Token': 'wrong' },
        body: JSON.stringify({ entityId: 'arwing_mk4' }),
      });
      assert.equal(resBadToken.status, 401);

      // Query string ?token=... must be rejected (header or body only)
      const resQueryToken = await fetch(`${tokenBase}/studio/open-blend?token=secret123`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityId: 'arwing_mk4' }),
      });
      assert.equal(resQueryToken.status, 401);

      // Oversized body > 4096 B -> 413
      const resTooLarge = await fetch(`${tokenBase}/studio/open-blend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Token': 'secret123' },
        body: JSON.stringify({ entityId: 'xfoil', pad: 'a'.repeat(5000) }),
      });
      assert.equal(resTooLarge.status, 413);

      // Path traversal / unknown entityId -> 400
      const resTraversal = await fetch(`${tokenBase}/studio/open-blend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Token': 'secret123' },
        body: JSON.stringify({ entityId: '../../etc/passwd' }),
      });
      assert.equal(resTraversal.status, 400);

      const resUnknown = await fetch(`${tokenBase}/studio/open-blend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Token': 'secret123' },
        body: JSON.stringify({ entityId: 'unknown_ship' }),
      });
      assert.equal(resUnknown.status, 400);

      // Valid entity with NO Blender WS peer -> 200 mode: 'spawn'
      const resSpawn = await fetch(`${tokenBase}/studio/open-blend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Token': 'secret123' },
        body: JSON.stringify({ entityId: 'xfoil', force: true }),
      });
      assert.equal(resSpawn.status, 200);
      const spawnJson = await resSpawn.json();
      assert.equal(spawnJson.mode, 'spawn');
      assert.ok(spawnedArgs);
      assert.equal(spawnedArgs.entityId, 'xfoil');
      assert.equal(spawnedArgs.token, 'secret123');
      assert.ok(spawnedArgs.absBlendPath.endsWith('xfoil.blend'));

      // Valid entity WITH connected authed Blender WS peer -> 200 mode: 'ws_switch' & WS receives studio.open_entity
      const ws = new WebSocket(`ws://127.0.0.1:${tokenInfo.port}`);
      const received = [];
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({ v: 1, type: 'hello', role: 'blender', payload: { token: 'secret123' } }));
        });
        ws.addEventListener('message', (ev) => {
          const msg = JSON.parse(String(ev.data));
          received.push(msg);
          if (msg.type === 'ack') resolve();
        });
        ws.addEventListener('error', reject);
      });
      const openWait = new Promise((resolve) => {
        ws.addEventListener('message', (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.type === 'studio.open_entity') resolve(msg);
        });
      });
      const resSwitch = await fetch(`${tokenBase}/studio/open-blend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Token': 'secret123' },
        body: JSON.stringify({ entityId: 'iron_bastion', force: false }),
      });
      assert.equal(resSwitch.status, 200);
      assert.equal((await resSwitch.json()).mode, 'ws_switch');
      const wsMsg = await openWait;
      assert.equal(wsMsg.payload.entityId, 'iron_bastion');
      assert.equal(wsMsg.payload.force, false);
      ws.close();
    } finally {
      await tokenSrv.stop();
    }
  } finally {
    await srv.stop();
  }
});

test('computeWorkbenchCameraPose and resolveBridgeHttpBase cover all presets and protocols', () => {
  const center = [10, 20, 30];
  const radius = 2.5;
  for (const key of ['threeQuarter', 'cockpit', 'profile', 'top', 'reset']) {
    const p = computeWorkbenchCameraPose(key, center, radius);
    assert.equal(p.pos.length, 3);
    assert.equal(p.target.length, 3);
    assert.ok(p.pos.every((n) => Number.isFinite(n)));
    assert.ok(p.target.every((n) => Number.isFinite(n)));
  }
  const topPose = computeWorkbenchCameraPose('top', center, radius);
  assert.ok(topPose.pos[1] > center[1] + radius * 2);

  const pFallback = computeWorkbenchCameraPose('unknown', center, radius);
  assert.ok(pFallback.pos);

  assert.equal(resolveBridgeHttpBase('ws://127.0.0.1:4174'), 'http://127.0.0.1:4174');
  assert.equal(resolveBridgeHttpBase('wss://studio.local:4174'), 'https://studio.local:4174');
});

test('createStudioWorkbench gating, lifecycle, selectEntity, presets, hitboxes, ao, liveries, PBR patch, openInBlender, hot-swap rollback, and dispose', async () => {
  // 1. Gated off on non-local host (returns null)
  const nonLocalDoc = {
    createElement: () => ({ style: {} }),
    body: { classList: { add() {}, remove() {}, contains() {} }, appendChild: () => {}, removeChild: () => {} },
  };
  const nonLocalWin = {
    location: { hostname: 'example.com', protocol: 'http:' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const gatedWorkbench = createStudioWorkbench({
    doc: nonLocalDoc,
    win: nonLocalWin,
    api: {},
    renderer: {},
  });
  assert.equal(gatedWorkbench, null);

  // 2. Full Workbench lifecycle with local mock doc/win/api/renderer
  const listeners = new Map();
  const makeEl = (key = '') => {
    const el = {
      ownerDocument: null,
      style: {},
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains() {
          return false;
        },
      },
      children: [],
      attributes: { 'data-wb-cam': 'top' },
      value: 'arwing_mk4',
      textContent: '',
      innerHTML: '',
      getAttribute(k) {
        return this.attributes[k] || null;
      },
      setAttribute(k, v) {
        this.attributes[k] = String(v);
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      remove() {},
      querySelector(sel) {
        if (!listeners.has(sel)) listeners.set(sel, makeEl(sel));
        return listeners.get(sel);
      },
      querySelectorAll(sel) {
        if (sel === '[data-wb-cam]') {
          return ['threeQuarter', 'cockpit', 'profile', 'top', 'reset'].map((k) => {
            const b = makeEl(`cam:${k}`);
            b.attributes['data-wb-cam'] = k;
            listeners.set(`cam:${k}`, b);
            return b;
          });
        }
        return [];
      },
      addEventListener(ev, fn) {
        if (!this._ev) this._ev = new Map();
        this._ev.set(ev, fn);
      },
      removeEventListener() {},
      dispatch(ev, payload = {}) {
        this._ev?.get(ev)?.(payload);
      },
      _key: key,
    };
    return el;
  };
  const doc = {
    createElement() {
      const el = makeEl('node');
      el.ownerDocument = doc;
      return el;
    },
    body: makeEl('body'),
    head: makeEl('head'),
    addEventListener() {},
    removeEventListener() {},
  };
  doc.body.ownerDocument = doc;

  const winEvents = new Map();
  let lastRafCb = null;
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    location: { hostname: '127.0.0.1', protocol: 'http:' },
    requestAnimationFrame: (cb) => {
      lastRafCb = cb;
      return 1;
    },
    cancelAnimationFrame: () => {},
    addEventListener: (ev, fn) => winEvents.set(ev, fn),
    removeEventListener: () => {},
  };

  const makeBoxMesh = (name) => {
    const mat = new THREE.MeshStandardMaterial({
      name: `mat_${name}`,
      color: 0xffffff,
      roughness: 0.5,
      metalness: 0.1,
      emissive: 0x000000,
    });
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    m.name = name;
    return m;
  };

  const arwingMesh = makeBoxMesh('arwing_whiteMat');
  const rollSpinPivot = new THREE.Group();
  rollSpinPivot.add(arwingMesh);
  const xfoilMesh = makeBoxMesh('xfoil_m00');
  const bossMesh = makeBoxMesh('iron_bastion_m00');
  const oilrigMesh = makeBoxMesh('oilrig_m00');
  const gringMesh = makeBoxMesh('gring_m00');
  const backdropMesh = makeBoxMesh('boss_backdrop_m00');
  const canyonMesh = makeBoxMesh('canyon_cliff_m00');

  let appliedLiveryArgs = null;
  let aoDebugVal = false;
  let hydratedSectors = [];
  const renderer = {
    domElement: Object.assign(doc.createElement('canvas'), {
      style: {},
      setPointerCapture() {},
      releasePointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
      clientWidth: 1280,
      clientHeight: 720,
    }),
    setSize: () => {},
    setRenderTarget: () => {},
    render: () => {},
    info: { render: { calls: 7 } },
  };
  const api = {
    renderer,
    stopLoop: () => {},
    setAoDebug: (v) => {
      aoDebugVal = Boolean(v);
    },
    hydrateSector: (s) => {
      hydratedSectors.push(s);
    },
    studioBridge: { getStats: () => ({ connected: true }) },
    arwing: {
      rollSpinPivot,
      applyLivery: (opts) => {
        appliedLiveryArgs = opts;
      },
    },
    arenas: {
      enemyPools: {
        xfoil: {
          slots: [],
          hydrate() {
            this.slots = [{ mesh: xfoilMesh }];
          },
        },
      },
      ringPools: { standard: { slots: [{ mesh: gringMesh }] }, upgrade: { slots: [] } },
    },
    enemies: [{ kind: 'crawler', mesh: makeBoxMesh('crawler_m00') }],
    boss: { root: bossMesh },
    sceneryList: [{ kind: 'oilrig', mesh: oilrigMesh }],
    canyonSceneryList: [{ kind: 'canyoncliff', mesh: canyonMesh }],
    jungleSceneryList: Object.assign([], { bossBackdrop: backdropMesh }),
  };

  let fetchMode = 'ws_switch';
  const fetchFn = async (url) => {
    if (String(url).includes('hitbox_specs.json')) {
      return {
        ok: true,
        json: async () => ({
          entities: {
            arwing_mk4: [
              { id: 'nose', role: 'critical', center: [0, 0, -2], half: [0.4, 0.3, 1.2], rot: [0, 0, 0] },
            ],
          },
        }),
      };
    }
    if (String(url).includes('studio/open-blend')) {
      if (fetchMode === 'error') return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) };
      if (fetchMode === 'throw') throw new Error('offline');
      return { ok: true, json: async () => ({ ok: true, mode: fetchMode, entityId: 'arwing_mk4' }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const workbench = createStudioWorkbench({
    doc,
    win,
    api,
    urlParams: new URLSearchParams('studio=1&workbench=1&studioPort=4174&studioToken=tok123'),
    loc: { hostname: '127.0.0.1', protocol: 'http:' },
    fetchFn,
  });
  assert.ok(workbench);
  assert.equal(workbench.getState().entityCount, 32);

  // 1. Select entities across all categories + sector hydration + fallback + non-indexed geo
  const nonIndexedMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), [
    new THREE.MeshStandardMaterial({ color: 0x224466 }),
  ]);
  nonIndexedMesh.name = 'bastion_body';
  api.sceneryList.push({ kind: 'bastion', mesh: nonIndexedMesh });
  // Instanced shadowBatches + batchKind + localMat coverage
  const matTrans = new THREE.Matrix4().makeTranslation(1, 2, 3);
  api.sceneryList.shadowBatches = [
    {
      mode: 'instanced',
      slots: [{ kind: 'seastack' }],
      parts: [{ inst: makeBoxMesh('seastack_m00'), localMat: matTrans }],
    },
  ];
  api.jungleSceneryList.shadowBatches = [
    {
      batchKind: 'treehouse',
      slots: [],
      parts: [{ inst: makeBoxMesh('jungle_treehouse_m00'), localMat: matTrans }],
    },
    { batchKind: 'lilies', slots: [], parts: [{ inst: makeBoxMesh('jungle_lily_m00') }] },
  ];
  assert.equal(workbench.selectEntity('arwing_mk4'), true);
  assert.equal(workbench.selectEntity('xfoil'), true);
  assert.equal(workbench.selectEntity('crawler'), true);
  assert.equal(workbench.selectEntity('iron_bastion'), true);
  assert.equal(workbench.selectEntity('oilrig'), true);
  assert.equal(workbench.selectEntity('radar_bastion'), true);
  assert.equal(workbench.selectEntity('sea_stack'), true);
  assert.equal(workbench.selectEntity('gring'), true);
  assert.equal(workbench.selectEntity('canyon_cliff'), true);
  assert.equal(workbench.selectEntity('jungle_treehouse'), true);
  assert.equal(workbench.selectEntity('jungle_lily'), true);
  assert.equal(workbench.selectEntity('boss_backdrop'), true);
  assert.equal(workbench.selectEntity('waterfall'), true); // empty -> empty Box3 fallback
  assert.equal(workbench.selectEntity('invalid_entity_slug'), false);
  assert.ok(hydratedSectors.includes(2) && hydratedSectors.includes(3));
  assert.equal(workbench.selectEntity('arwing_mk4'), true);
  lastRafCb?.(); // exercise tick() RAF loop once

  // 2. Camera presets & resize
  for (const preset of ['threeQuarter', 'cockpit', 'profile', 'top', 'reset']) {
    workbench.setCameraPreset(preset);
  }
  winEvents.get('resize')?.();

  // 3. Hitboxes & AO debug
  assert.equal(await workbench.setHitboxesVisible(true), true);
  assert.equal(await workbench.setHitboxesVisible(false), false);
  assert.equal(workbench.setAoDebug(true), true);
  assert.equal(aoDebugVal, true);
  assert.equal(workbench.setAoDebug(false), false);

  // 4. Livery
  workbench.setLivery('STAR_WOLF', 'METALLIC');
  assert.deepEqual(appliedLiveryArgs, { shipLivery: 'STAR_WOLF', shipFinish: 'METALLIC' });

  // 5. PBR patch & reset
  assert.ok(
    workbench.applyPbrPatch({ baseColor: '#ff2200', roughness: 0.2, metalness: 0.8, emissiveIntensity: 1.5 }) >= 1
  );
  assert.ok(workbench.applyPbrPatch({ reset: true }) >= 1);

  // 6. openInBlender (ws_switch, spawn, error, network throw)
  assert.equal((await workbench.openInBlender()).mode, 'ws_switch');
  fetchMode = 'spawn';
  assert.equal((await workbench.openInBlender({ force: true })).mode, 'spawn');
  fetchMode = 'error';
  assert.equal((await workbench.openInBlender()).ok, false);
  fetchMode = 'throw';
  assert.equal((await workbench.openInBlender()).ok, false);

  // 7. Live geometry hot-swap & rollback
  workbench.renderOnce();
  arwingMesh.userData._proceduralGeo = arwingMesh.geometry;
  arwingMesh.geometry = new THREE.SphereGeometry(1, 8, 8);
  workbench.renderOnce();
  assert.equal(workbench.getState().liveSwaps, 1);
  assert.equal(workbench.getState().drawCalls, 7);
  const rb = workbench.rollbackEntity();
  assert.equal(rb.restored, 1);

  // 8. Exercise UI event bindings
  listeners.get('[data-wb="entity"]')?.dispatch('change', { target: { value: 'xfoil' } });
  listeners.get('cam:top')?.dispatch('click');
  listeners.get('[data-wb="toggle-obb"]')?.dispatch('click');
  listeners.get('[data-wb="toggle-ao"]')?.dispatch('click');
  listeners.get('[data-wb="livery"]')?.dispatch('change', { target: { value: 'STEALTH' } });
  listeners.get('[data-wb="finish"]')?.dispatch('change', { target: { value: 'MATTE' } });
  listeners.get('[data-wb="pbr-color"]')?.dispatch('input', { target: { value: '#112233' } });
  listeners.get('[data-wb="pbr-rough"]')?.dispatch('input', { target: { value: '0.42' } });
  listeners.get('[data-wb="pbr-metal"]')?.dispatch('input', { target: { value: '0.75' } });
  listeners.get('[data-wb="pbr-emissive"]')?.dispatch('input', { target: { value: '1.2' } });
  listeners.get('[data-wb="pbr-reset"]')?.dispatch('click');
  listeners.get('[data-wb="rollback"]')?.dispatch('click');
  listeners.get('[data-wb="edit-blender"]')?.dispatch('click');

  // 8b. Surface Blender open_entity_blocked error via handleBridgeMessage
  workbench.handleBridgeMessage({
    type: 'error',
    payload: { code: 'open_entity_blocked', reason: 'Unsaved changes' },
  });
  assert.ok(workbench.getState().status.includes('Unsaved changes'));

  // 9. Dispose + test hitbox fetch failure fallback on a second minimal instance
  workbench.dispose();
  assert.equal(workbench.getState().disposed, true);
  workbench.renderOnce(); // no-op when disposed

  api.studioBridge = { getStats: () => ({ connected: false }) };
  const wb2 = createStudioWorkbench({
    doc,
    win,
    api,
    urlParams: new URLSearchParams('studio=1&workbench=1&entity=xfoil'),
    loc: { hostname: '127.0.0.1', protocol: 'http:' },
    fetchFn: async () => {
      throw new Error('no_hitboxes');
    },
  });
  assert.ok(wb2);
  assert.equal(wb2.getState().entityId, 'xfoil');
  await wb2.setHitboxesVisible(true);
  wb2.dispose();

  // Exercise non-ok HTTP hitbox_specs.json response + fallback lodSys without shadowBatches
  delete api.sceneryList.shadowBatches;
  api.sceneryList.lodSys = {
    batches: [
      { mode: 'instanced', slots: [{ kind: 'seastack' }], parts: [{ inst: makeBoxMesh('seastack_m00') }] },
    ],
  };
  const wb3 = createStudioWorkbench({
    doc,
    win,
    api,
    urlParams: new URLSearchParams('studio=1&workbench=1&entity=sea_stack'),
    loc: { hostname: '127.0.0.1', protocol: 'http:' },
    fetchFn: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  });
  assert.ok(wb3);
  await wb3.setHitboxesVisible(true);
  wb3.dispose();
});

test('debugWiring createDebugApiMounter lazily loads studioWorkbench when studio=1&workbench=1', async () => {
  const prevWin = globalThis.window;
  const prevWs = globalThis.WebSocket;
  let dismissed = false;
  let marked = null;
  globalThis.window = /** @type {any} */ ({ location: { hostname: '127.0.0.1', protocol: 'http:' } });
  /** @type {any} */ (globalThis).WebSocket = undefined;
  try {
    const mount = createDebugApiMounter({
      debugApiMod: Promise.resolve({ createDebugApi: (cfg) => cfg }),
      refs: {
        dbg: { refs: {} },
        ensureReplayRecorder: async () => null,
        telemetry: { ensureLoaded: async () => null },
      },
      gfx: {},
      world: {},
      replayCloud: { ensureLoaded: async () => null },
      audio: {},
      splash: {
        dismissImmediate: () => {
          dismissed = true;
        },
        mark: (k) => {
          marked = k;
        },
      },
      urlParams: new URLSearchParams('studio=1&workbench=1'),
      sim: { outbox: [] },
      outboxConsumer: { flush: () => {} },
    });
    await mount();
    await new Promise((r) => setImmediate(r));
    assert.equal(dismissed, true);
    assert.equal(marked, 'apiReadyMs');
    assert.equal(/** @type {any} */ (globalThis.window).__IRON_BASTION__.getStudioWorkbench(), null);
    assert.equal(/** @type {any} */ (globalThis.window).__IRON_BASTION__.getStudioBridge(), null);
  } finally {
    globalThis.window = prevWin;
    globalThis.WebSocket = prevWs;
  }
});
