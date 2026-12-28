import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createConditionWaiter } from './helpers/asyncWait.mjs';
import test from 'node:test';
import { STUDIO_MSG_TYPE, STUDIO_ROLE, createStudioMessage } from '../src/core/studioContracts.js';
import {
  applyCameraSyncToGame,
  createStudioLiveBridge,
  extractGameCameraPayload,
} from '../src/app/studioLiveBridge.js';
import {
  createStudioBridgeServer,
  decodeWsFrames,
  encodeWsCloseFrame,
  encodeWsFrame,
  isAllowedWsOrigin,
} from '../scripts/studio_bridge.mjs';

function makeMaskedClientFrame(payloadBuf, opcode = 0x1, fin = true, rsv = 0) {
  const mask = crypto.randomBytes(4);
  const len = payloadBuf.length;
  const b0 = (fin ? 0x80 : 0x00) | (rsv & 0x70) | (opcode & 0x0f);
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = b0;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = b0;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

function rawUpgrade(port, reqLines) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      sock.write(reqLines.join('\r\n') + '\r\n\r\n');
    });
    const chunks = [];
    sock.on('data', (c) => {
      chunks.push(c);
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.includes('\r\n\r\n')) {
        const sep = text.indexOf('\r\n\r\n');
        resolve({ sock, head: text.slice(0, sep), rest: Buffer.concat(chunks).subarray(sep + 4) });
      }
    });
    sock.on('error', reject);
  });
}

function readCloseCode(sock, initialBuf = Buffer.alloc(0)) {
  return new Promise((resolve, reject) => {
    let buf = initialBuf;
    const check = () => {
      const { frames } = decodeWsFrames(buf);
      const cf = frames.find((f) => f.opcode === 0x8);
      if (cf) {
        resolve(cf.payload.length >= 2 ? cf.payload.readUInt16BE(0) : null);
        return true;
      }
      return false;
    };
    if (check()) return;
    const timer = setTimeout(() => reject(new Error('close_timeout')), 2000);
    sock.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      if (check()) clearTimeout(timer);
    });
    sock.on('close', () => clearTimeout(timer));
  });
}

function makeMockCamera() {
  const listeners = new Map();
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
    up: {
      x: 0,
      y: 1,
      z: 0,
      set(x, y, z) {
        this.x = x;
        this.y = y;
        this.z = z;
      },
    },
    rotation: { x: 0, y: 0, z: 0 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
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
  let updateCalls = 0;
  const orbitControls = {
    enabled: true,
    enableDamping: true,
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
    update() {
      updateCalls += 1;
      return true;
    },
    getUpdateCalls: () => updateCalls,
    addEventListener(ev, fn) {
      listeners.set(ev, fn);
    },
    removeEventListener(ev) {
      listeners.delete(ev);
    },
    emit(ev) {
      listeners.get(ev)?.();
    },
  };
  return { cam, orbitControls };
}

test('WS frame codec handles small/medium payloads, close codes and strict RFC 6455 errors', () => {
  const small = Buffer.from('hello-studio', 'utf8');
  const d1 = decodeWsFrames(encodeWsFrame(small, 0x1));
  assert.equal(d1.frames.length, 1);
  assert.equal(d1.frames[0].fin, true);
  assert.equal(d1.frames[0].payload.toString('utf8'), 'hello-studio');

  const med = Buffer.from('x'.repeat(300), 'utf8');
  const d2 = decodeWsFrames(encodeWsFrame(med, 0x1));
  assert.equal(d2.frames[0].payload.length, 300);

  const cf = decodeWsFrames(encodeWsCloseFrame(1002)).frames[0];
  assert.equal(cf.opcode, 0x8);
  assert.equal(cf.payload.readUInt16BE(0), 1002);

  assert.throws(() => decodeWsFrames(encodeWsFrame(small, 0x1), { requireMasked: true }), /ws_client_unmasked/);
  assert.throws(() => decodeWsFrames(makeMaskedClientFrame(small, 0x1, true, 0x40)), /ws_rsv_nonzero/);
  assert.throws(() => decodeWsFrames(makeMaskedClientFrame(small, 0x9, false)), /ws_invalid_control_frame/);
  assert.throws(() => decodeWsFrames(makeMaskedClientFrame(small, 0x5, true)), /ws_unknown_opcode/);

  assert.equal(isAllowedWsOrigin(undefined), true);
  assert.equal(isAllowedWsOrigin('http://127.0.0.1:8080'), true);
  assert.equal(isAllowedWsOrigin(`http://${[192, 168, 1, 10].join('.')}:8080`), true);
  assert.equal(isAllowedWsOrigin('http://devbox.local:8080'), true);
  assert.equal(isAllowedWsOrigin('https://evil.example.com'), false);
  assert.equal(isAllowedWsOrigin('not-a-url'), false);
});

test('studio_bridge enforces Origin allowlist, upgrade validation, role pinning, fragmentation and 1002/1003', async () => {
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0 });
  const { port } = await srv.start();
  const key = crypto.randomBytes(16).toString('base64');

  try {
    // 1. Cross-origin CSWSH blocked with 403
    const badOrigin = await rawUpgrade(port, [
      'GET / HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 13',
      'Origin: https://attacker.example.com',
    ]);
    assert.ok(badOrigin.head.startsWith('HTTP/1.1 403'));
    badOrigin.sock.destroy();

    // 2. Wrong path blocked with 404
    const badPath = await rawUpgrade(port, [
      'GET /wrong HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 13',
    ]);
    assert.ok(badPath.head.startsWith('HTTP/1.1 404'));
    badPath.sock.destroy();

    // 3. Bad WS version blocked with 400
    const badVer = await rawUpgrade(port, [
      'GET / HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 8',
    ]);
    assert.ok(badVer.head.startsWith('HTTP/1.1 400'));
    badVer.sock.destroy();

    // 4. Valid upgrade + fragmented text message with interleaved PING + role pinning check
    const ok = await rawUpgrade(port, [
      'GET / HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 13',
      'Origin: http://127.0.0.1:8080',
    ]);
    assert.ok(ok.head.startsWith('HTTP/1.1 101'));

    const helloStr = JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.HELLO, STUDIO_ROLE.BLENDER, {}, 'frag-1'));
    const part1 = Buffer.from(helloStr.slice(0, 15), 'utf8');
    const part2 = Buffer.from(helloStr.slice(15), 'utf8');
    const receivedFrames = [];
    const frameWaiter = createConditionWaiter(2000);
    let rxBuf = ok.rest;
    ok.sock.on('data', (c) => {
      rxBuf = Buffer.concat([rxBuf, c]);
      const dec = decodeWsFrames(rxBuf);
      rxBuf = dec.rest;
      receivedFrames.push(...dec.frames);
      frameWaiter.notify();
    });
    ok.sock.write(
      Buffer.concat([
        makeMaskedClientFrame(part1, 0x1, false),
        makeMaskedClientFrame(Buffer.from('hi'), 0x9, true),
        makeMaskedClientFrame(part2, 0x0, true),
      ])
    );

    const waitFrames = (pred) => frameWaiter.waitFor(pred, 2000, 'frames');
    await waitFrames(
      () => receivedFrames.some((f) => f.opcode === 0xa) && receivedFrames.some((f) => f.opcode === 0x1)
    );
    const ackMsg = JSON.parse(receivedFrames.find((f) => f.opcode === 0x1).payload.toString('utf8'));
    assert.equal(ackMsg.type, STUDIO_MSG_TYPE.ACK);
    assert.equal(ackMsg.id, 'frag-1');

    // Attempt role spoofing after pinning as 'blender'
    const spoof = JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.PING, STUDIO_ROLE.GAME, { seq: 1 }));
    ok.sock.write(makeMaskedClientFrame(Buffer.from(spoof, 'utf8'), 0x1, true));
    await waitFrames(() =>
      receivedFrames.some(
        (f) => f.opcode === 0x1 && JSON.parse(f.payload.toString('utf8')).payload?.code === 'role_mismatch'
      )
    );

    // Send unmasked client frame -> must receive close 1002
    const closePromise = readCloseCode(ok.sock);
    ok.sock.write(encodeWsFrame(Buffer.from('bad'), 0x1, true));
    assert.equal(await closePromise, 1002);
    ok.sock.destroy();

    // 5. Binary opcode 0x2 -> close 1003
    const binConn = await rawUpgrade(port, [
      'GET / HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 13',
    ]);
    const binClose = readCloseCode(binConn.sock, binConn.rest);
    binConn.sock.write(makeMaskedClientFrame(Buffer.from([1, 2, 3]), 0x2, true));
    assert.equal(await binClose, 1003);
    binConn.sock.destroy();

    // 6. Unexpected continuation 0x0 -> close 1002
    const contConn = await rawUpgrade(port, [
      'GET / HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 13',
    ]);
    const contClose = readCloseCode(contConn.sock, contConn.rest);
    contConn.sock.write(makeMaskedClientFrame(Buffer.from('orphan'), 0x0, true));
    assert.equal(await contClose, 1002);
    contConn.sock.destroy();
  } finally {
    await srv.stop();
  }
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

test('extractGameCameraPayload, roll lock, FSM photo-mode switch and auto-restore on dispose', () => {
  assert.equal(extractGameCameraPayload(null), null);
  // Quaternion for +30 deg roll around local +Z (facing -Z)
  const half = Math.PI / 12;
  const camQuat = {
    position: { x: 2, y: 4, z: 6 },
    fov: 49.43,
    quaternion: { x: 0, y: 0, z: Math.sin(half), w: Math.cos(half) },
    getWorldDirection(v) {
      return v.set(0, 0, -1);
    },
  };
  const p1 = extractGameCameraPayload(camQuat);
  assert.deepEqual(p1?.target, [2, 4, -14]);
  assert.ok(Math.abs((p1?.rollRad ?? 0) - Math.PI / 6) < 1e-6);

  const camThrow = {
    position: { x: 0, y: 1, z: 2 },
    getWorldDirection() {
      throw new Error('boom');
    },
  };
  assert.deepEqual(extractGameCameraPayload(camThrow)?.target, [0, 1, -18]);

  const { cam, orbitControls } = makeMockCamera();
  let fsmState = 'CORRIDOR_PLAY';
  let toggleCount = 0;
  const api = {
    camera: cam,
    orbitControls,
    getFsmState: () => fsmState,
    togglePhotoMode: () => {
      toggleCount += 1;
      fsmState = fsmState === 'PAUSED_PHOTO' ? 'CORRIDOR_PLAY' : 'PAUSED_PHOTO';
      return fsmState === 'PAUSED_PHOTO';
    },
    getLoopRef: () => ({ requestPausedRender: () => {} }),
  };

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
    api,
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
    data: JSON.stringify(
      createStudioMessage(STUDIO_MSG_TYPE.UI_PATCH, STUDIO_ROLE.BLENDER, {
        scope: 'hud',
        cssVars: { '--hud-scale': '1.1' },
      })
    ),
  });
  assert.equal(patches.length, 1);
  // FX untrusted role + invalid payload & UI_PATCH invalid payload error paths
  sock.onmessage({
    data: JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.FX_RESET, STUDIO_ROLE.GAME, {}, 'fx-untrusted')),
  });
  sock.onmessage({
    data: JSON.stringify(
      createStudioMessage(STUDIO_MSG_TYPE.FX_TIMESCALE, STUDIO_ROLE.BLENDER, { timeScale: 999 }, 'fx-bad')
    ),
  });
  sock.onmessage({
    data: JSON.stringify(
      createStudioMessage(STUDIO_MSG_TYPE.UI_PATCH, STUDIO_ROLE.BLENDER, { scope: 'bad!' }, 'ui-bad')
    ),
  });
  assert.ok(sock.sent.some((m) => m.id === 'fx-untrusted' && m.payload?.code === 'fx_untrusted'));
  assert.ok(sock.sent.some((m) => m.id === 'fx-bad' && m.type === STUDIO_MSG_TYPE.ERROR));
  assert.ok(sock.sent.some((m) => m.id === 'ui-bad' && m.type === STUDIO_MSG_TYPE.ERROR));
  assert.ok(bridge.getStats().lastRttMs >= 0);

  // Incoming rolled camera.sync switches into PAUSED_PHOTO and locks OrbitControls.update
  sock.onmessage({
    data: JSON.stringify(
      createStudioMessage(STUDIO_MSG_TYPE.CAMERA_SYNC, STUDIO_ROLE.BLENDER, {
        pos: [0, 8, 14],
        target: [0, 8, -20],
        fovDeg: 49.43,
        rollRad: 0.4363,
        space: 'three',
        source: STUDIO_ROLE.BLENDER,
      })
    ),
  });
  assert.equal(fsmState, 'PAUSED_PHOTO');
  assert.equal(toggleCount, 1);
  assert.ok(Math.abs(cam.fov - 49.43) < 1e-4);
  assert.ok(Math.abs(cam.up.x) > 0.35, 'Dutch angle roll should tilt camera.up');
  const callsBefore = orbitControls.getUpdateCalls();
  assert.equal(orbitControls.update(), false, 'Roll guard should suppress OrbitControls.update overwrite');
  assert.equal(orbitControls.getUpdateCalls(), callsBefore);
  // Manual user orbit start releases roll lock
  orbitControls.emit('start');
  assert.equal(cam.up.y, 1);
  assert.equal(orbitControls.update(), true);

  sock.onerror();
  sock.onclose();
  assert.equal(bridge.getStats().connected, false);
  // Dispose restores photo mode back to CORRIDOR_PLAY (F14) and restores OrbitControls.update
  bridge.dispose();
  assert.equal(fsmState, 'CORRIDOR_PLAY');
  assert.equal(toggleCount, 2);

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
  const stateWaiter = createConditionWaiter(2000);
  const api = {
    camera: cam,
    orbitControls,
    state: { level: 1, fsm: { activePhase: 1 } },
    getFsmState: () => 'PAUSED_PHOTO',
    getLoopRef: () => ({
      requestPausedRender: () => {
        pausedRenders += 1;
        stateWaiter.notify();
      },
    }),
  };

  class NotifyingWebSocket extends globalThis.WebSocket {
    constructor(url) {
      super(url);
      this.addEventListener('open', () => queueMicrotask(() => stateWaiter.notify()));
      this.addEventListener('message', () => queueMicrotask(() => stateWaiter.notify()));
    }
  }

  const gameBridge = createStudioLiveBridge({
    api,
    urlParams: new URLSearchParams(`studio=1&studioHost=127.0.0.1&studioPort=${info.port}`),
    loc: { hostname: '127.0.0.1', protocol: 'http:', search: '?studio=1' },
    WebSocketCtor: NotifyingWebSocket,
  });
  assert.ok(gameBridge);

  const blenderWs = new globalThis.WebSocket(`ws://127.0.0.1:${info.port}`);
  const rxBlender = [];
  await new Promise((resolve, reject) => {
    blenderWs.onopen = resolve;
    blenderWs.onerror = reject;
  });
  blenderWs.onmessage = (ev) => {
    rxBlender.push(JSON.parse(String(ev.data)));
    stateWaiter.notify();
  };

  const waitFor = (pred, timeoutMs = 2000) => stateWaiter.waitFor(pred, timeoutMs, 'studio_loopback');
  await waitFor(() => gameBridge.getStats().connected);

  blenderWs.send(JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.HELLO, STUDIO_ROLE.BLENDER, {}, 'h1')));
  await waitFor(() => rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'h1'));

  const t0 = Date.now();
  blenderWs.send(
    JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.PING, STUDIO_ROLE.BLENDER, { seq: 1, sentAt: t0 }, 'p1'))
  );
  await waitFor(() => rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.PONG && m.id === 'p1'));
  assert.ok(Date.now() - t0 < 200);

  blenderWs.send(
    JSON.stringify(
      createStudioMessage(STUDIO_MSG_TYPE.CAMERA_SYNC, STUDIO_ROLE.BLENDER, {
        pos: [5, 18, 11],
        target: [0, 52, 7],
        fovDeg: 49.43,
        focalMm: 22,
        rollRad: 0.2,
        space: 'blender',
        source: STUDIO_ROLE.BLENDER,
      })
    )
  );
  await waitFor(() => cam.position.x === 5 && cam.position.y === 11 && cam.position.z === -18);
  assert.deepEqual(cam.lookAtTarget, [0, 7, -52]);
  assert.ok(Math.abs(cam.fov - 49.43) < 1e-4);
  assert.equal(orbitControls.target.z, -52);
  assert.ok(pausedRenders >= 1);

  blenderWs.send(JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.CAMERA_REQUEST, STUDIO_ROLE.BLENDER, {})));
  await waitFor(() =>
    rxBlender.some((m) => m.type === STUDIO_MSG_TYPE.CAMERA_SYNC && m.role === STUDIO_ROLE.GAME)
  );
  const camEcho = rxBlender.find((m) => m.type === STUDIO_MSG_TYPE.CAMERA_SYNC && m.role === STUDIO_ROLE.GAME);
  assert.deepEqual(camEcho.payload.pos, [5, 11, -18]);

  const health = await fetch(`http://127.0.0.1:${info.port}/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.equal(health.peers.game, 1);
  assert.equal(health.peers.blender, 1);

  assert.ok(extractGameCameraPayload(cam, orbitControls));
  assert.deepEqual(applyCameraSyncToGame(null, null), { applied: false, enteredPhoto: false });

  blenderWs.close();
  gameBridge.dispose();
  await srv.stop();
});
