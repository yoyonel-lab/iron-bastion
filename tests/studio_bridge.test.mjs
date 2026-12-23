import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { STUDIO_MSG_TYPE, STUDIO_ROLE, createStudioMessage } from '../src/core/studioContracts.js';
import {
  applyCameraSyncToGame,
  createStudioLiveBridge,
  extractGameCameraPayload,
} from '../src/app/studioLiveBridge.js';
import { createStudioBridgeServer, decodeWsFrames, encodeWsFrame } from '../scripts/studio_bridge.mjs';

function makeMockCamera() {
  const cam = {
    position: {
      x: 1,
      y: 8,
      z: 14,
      set(x, y, z) {
        this.x = x;
        this.y = y;
        this.z = z;
      },
    },
    rotation: { x: 0, y: 0, z: 0 },
    fov: 60,
    lookAtTarget: null,
    projUpdates: 0,
    lookAt(x, y, z) {
      this.lookAtTarget = [x, y, z];
    },
    updateProjectionMatrix() {
      this.projUpdates += 1;
    },
  };
  const orbitControls = {
    enabled: true,
    target: {
      x: 0,
      y: 6,
      z: -40,
      set(x, y, z) {
        this.x = x;
        this.y = y;
        this.z = z;
      },
    },
  };
  return { cam, orbitControls };
}

test('WS frame codec handles small and medium payloads', () => {
  const small = Buffer.from('hello-studio', 'utf8');
  const f1 = encodeWsFrame(small, 0x1);
  const d1 = decodeWsFrames(f1);
  assert.equal(d1.frames.length, 1);
  assert.equal(d1.frames[0].payload.toString('utf8'), 'hello-studio');
  assert.equal(d1.rest.length, 0);

  const med = Buffer.from('x'.repeat(300), 'utf8');
  const f2 = encodeWsFrame(med, 0x1);
  const d2 = decodeWsFrames(f2);
  assert.equal(d2.frames.length, 1);
  assert.equal(d2.frames[0].payload.length, 300);
});

test('studioLiveBridge stays disabled on non-local production hosts or missing WebSocket', () => {
  const res = createStudioLiveBridge({
    api: {},
    urlParams: new URLSearchParams('studio=1'),
    loc: { hostname: 'example.com', protocol: 'https:', search: '?studio=1' },
  });
  assert.equal(res, null);
  assert.equal(
    createStudioLiveBridge({
      api: {},
      loc: { hostname: '127.0.0.1', protocol: 'http:', search: '?studio=1' },
      WebSocketCtor: null,
    }),
    null
  );
});

test('extractGameCameraPayload & studioLiveBridge handle edge cases, ping/pong, patches and reconnects', () => {
  assert.equal(extractGameCameraPayload(null), null);
  const camDir = {
    position: { x: 2, y: 4, z: 6 },
    fov: Number.NaN,
    getWorldDirection(v) {
      return v.set(0, 0, -1);
    },
  };
  const p1 = extractGameCameraPayload(camDir);
  assert.deepEqual(p1?.target, [2, 4, -14]);
  const camThrow = {
    position: { x: 0, y: 1, z: 2 },
    getWorldDirection() {
      throw new Error('boom');
    },
  };
  assert.deepEqual(extractGameCameraPayload(camThrow)?.target, [0, 1, -18]);

  const instances = [];
  class FakeWs {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      instances.push(this);
    }
    send(d) {
      this.sent.push(JSON.parse(d));
    }
    close() {
      this.readyState = 3;
    }
  }
  const patches = [];
  const bridge = createStudioLiveBridge({
    api: {},
    loc: { hostname: '127.0.0.1', protocol: 'http:', search: '?studio=1' },
    WebSocketCtor: FakeWs,
    onPatch: (m) => patches.push(m),
  });
  const sock = instances[0];
  sock.onopen();
  assert.equal(bridge.ping(3), true);
  sock.onmessage({ data: 'not-json' });
  sock.onmessage({ data: JSON.stringify({ v: 99, type: 'ping', role: 'blender' }) });
  sock.onmessage({
    data: JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.PING, STUDIO_ROLE.BLENDER, { seq: 9 }, 'q1')),
  });
  sock.onmessage({
    data: JSON.stringify(
      createStudioMessage(STUDIO_MSG_TYPE.PONG, STUDIO_ROLE.BRIDGE, { seq: 3, sentAt: Date.now() - 5 })
    ),
  });
  sock.onmessage({
    data: JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.FX_PATCH, STUDIO_ROLE.BLENDER, { exposure: 1.2 })),
  });
  assert.equal(patches.length, 1);
  assert.ok(bridge.getStats().lastRttMs >= 0);
  sock.onerror();
  sock.onclose();
  assert.equal(bridge.getStats().connected, false);
  bridge.dispose();

  const throwing = createStudioLiveBridge({
    api: {},
    loc: { hostname: '127.0.0.1', protocol: 'http:', search: '?studio=1' },
    WebSocketCtor: function ThrowWs() {
      throw new Error('refused');
    },
  });
  assert.equal(throwing.send(STUDIO_MSG_TYPE.PING, {}), false);
  throwing.dispose();
});

test('live loopback WebSocket round-trip: studio_bridge <-> game bridge <-> blender peer', async () => {
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0 });
  const info = await srv.start();
  assert.ok(fs.existsSync(srv.cacheDir), 'Cache dir .cache/studio must be created');
  assert.ok(srv.cacheDir.endsWith(path.join('.cache', 'studio')));

  const { cam, orbitControls } = makeMockCamera();
  let pausedRenders = 0;
  const api = {
    camera: cam,
    orbitControls,
    state: { level: 1, fsm: { activePhase: 1 } },
    fsm: { getState: () => 'CORRIDOR_PLAY' },
    getLoopRef: () => ({ requestPausedRender: () => (pausedRenders += 1) }),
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

  // Wait for game connection + hello
  const waitFor = async (pred, timeoutMs = 2000) => {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > timeoutMs) throw new Error('waitFor_timeout');
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  await waitFor(() => gameBridge.getStats().connected);

  // 1. Blender hello -> ACK
  blenderWs.send(JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.HELLO, STUDIO_ROLE.BLENDER, {}, 'h1')));
  await waitFor(() => rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'h1'));

  // 2. Blender ping -> PONG (< 100ms local)
  const t0 = Date.now();
  blenderWs.send(
    JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.PING, STUDIO_ROLE.BLENDER, { seq: 1, sentAt: t0 }, 'p1'))
  );
  await waitFor(() => rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.PONG && m.id === 'p1'));
  const rttMs = Date.now() - t0;
  assert.ok(rttMs < 200, `Expected local RTT < 200ms, got ${rttMs}ms`);

  // 3. Blender sends camera.sync (Blender Z-up space) -> Game camera updates in Three.js Y-up
  blenderWs.send(
    JSON.stringify(
      createStudioMessage(STUDIO_MSG_TYPE.CAMERA_SYNC, STUDIO_ROLE.BLENDER, {
        pos: [5, 18, 11],
        target: [0, 52, 7],
        focalMm: 35,
        space: 'blender',
        source: STUDIO_ROLE.BLENDER,
      })
    )
  );
  await waitFor(() => cam.position.x === 5 && cam.position.y === 11 && cam.position.z === -18);
  assert.deepEqual(cam.lookAtTarget, [0, 7, -52]);
  assert.equal(orbitControls.target.z, -52);
  assert.ok(pausedRenders >= 1);

  // 4. Blender requests game camera -> Game emits camera.sync back
  blenderWs.send(JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.CAMERA_REQUEST, STUDIO_ROLE.BLENDER, {})));
  await waitFor(() =>
    rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.CAMERA_SYNC && m.role === STUDIO_ROLE.GAME)
  );
  const camEcho = rxBlender.find((m) => m.type === STUDIO_MSG_TYPE.CAMERA_SYNC && m.role === STUDIO_ROLE.GAME);
  assert.deepEqual(camEcho.payload.pos, [5, 11, -18]);

  // 5. HTTP /health endpoint
  const health = await fetch(`http://127.0.0.1:${info.port}/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.equal(health.peers.game, 1);
  assert.equal(health.peers.blender, 1);

  // Helper coverage
  assert.ok(extractGameCameraPayload(cam, orbitControls));
  assert.equal(applyCameraSyncToGame(null, null), false);

  blenderWs.close();
  gameBridge.dispose();
  await srv.stop();
});
