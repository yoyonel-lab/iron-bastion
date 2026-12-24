// @ts-check
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { STUDIO_MSG_TYPE, STUDIO_ROLE } from '../src/core/studioContracts.js';
import { createStudioLiveBridge } from '../src/app/studioLiveBridge.js';
import { createStudioBridgeServer, decodeWsFrames } from '../scripts/studio_bridge.mjs';

function makeMaskedClientFrame(payloadBuf, opcode = 0x1) {
  const mask = Buffer.from([11, 22, 33, 44]);
  const len = payloadBuf.length;
  const b0 = 0x80 | (opcode & 0x0f);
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

function connectRawWs(port) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      sock.write(
        [
          'GET / HTTP/1.1',
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Origin: http://127.0.0.1:8080',
          `Sec-WebSocket-Key: ${Buffer.from('the sample nonce').toString('base64')}`,
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n')
      );
    });
    let upgraded = false;
    let rawBuf = Buffer.alloc(0);
    const queue = [];
    const waiters = [];
    const pushMsg = (msg) => {
      if (waiters.length > 0) waiters.shift()(msg);
      else queue.push(msg);
    };
    const pumpFrames = () => {
      const dec = decodeWsFrames(rawBuf, { requireMasked: false });
      rawBuf = dec.rest;
      for (const f of dec.frames) {
        if (f.opcode === 0x1) pushMsg(JSON.parse(f.payload.toString('utf8')));
      }
    };
    sock.on('data', (chunk) => {
      rawBuf = Buffer.concat([rawBuf, chunk]);
      if (!upgraded) {
        const sep = rawBuf.indexOf('\r\n\r\n');
        if (sep === -1) return;
        upgraded = true;
        rawBuf = rawBuf.subarray(sep + 4);
        resolve({
          sock,
          sendJson(obj) {
            sock.write(makeMaskedClientFrame(Buffer.from(JSON.stringify(obj), 'utf8')));
          },
          nextMsg() {
            if (queue.length > 0) return Promise.resolve(queue.shift());
            return new Promise((res) => waiters.push(res));
          },
          close() {
            sock.destroy();
          },
        });
      }
      if (rawBuf.length > 0) pumpFrames();
    });
    sock.on('error', reject);
  });
}

const VALID_S4 = {
  schemaVersion: 1,
  id: 4,
  key: 's4',
  name: 'SECTOR 04 // TEST',
  biome: 'canyon',
  bossArchetype: 'canyon_goliath',
  bezierCurves: [
    {
      id: 'c1',
      durationSec: 4,
      points: [
        { co: [0, 8, -140], handleLeft: [0, 8, -150], handleRight: [0, 8, -130] },
        { co: [5, 10, -20], handleLeft: [5, 10, -30], handleRight: [5, 10, -10] },
      ],
    },
  ],
  waves: [{ enemies: [{ kind: 'interceptor', x: 0, y: 8, z: -140, pattern: 'bezier', bezierCurveId: 'c1' }] }],
  rings: [{ x: 0, y: 8, z: -155, isUpgrade: true }],
  scenery: { props: [{ kind: 'bridge', x: 0, y: 0, z: -110, scale: 1, rotY: 0 }] },
};

test('studioLiveBridge handles level.patch teleport, replace, patch & rejects untrusted/invalid', () => {
  const calls = [];
  const state = { level: 1 };
  const api = {
    state,
    enterSector: (l) => {
      state.level = l;
      calls.push(['enterSector', l]);
    },
    teleportToZ: (z) => calls.push(['teleportToZ', z]),
    registerLevel: (lvl) => {
      calls.push(['registerLevel', lvl.id]);
      return { ok: true };
    },
    hydrateSector: (l) => calls.push(['hydrateSector', l]),
    rebuildSectorScenery: (l) => calls.push(['rebuildSectorScenery', l]),
    patchLevel: (id, p) => {
      calls.push(['patchLevel', id, Boolean(p.props)]);
      return { ok: true };
    },
  };

  const sent = [];
  let wsInst = null;
  function MockWs(url) {
    this.url = url;
    this.readyState = 1;
    this.send = (raw) => sent.push(JSON.parse(raw));
    this.close = () => {
      this.readyState = 3;
    };
    wsInst = this;
  }

  const bridge = createStudioLiveBridge({
    api,
    urlParams: new URLSearchParams('studio=1'),
    loc: { hostname: '127.0.0.1', protocol: 'http:', search: '?studio=1' },
    WebSocketCtor: MockWs,
  });
  assert.ok(bridge && wsInst);
  wsInst.onopen();
  sent.length = 0;

  const dispatch = (msg) => wsInst.onmessage({ data: JSON.stringify(msg) });

  // 1. Teleport from blender
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'tp1',
    ts: 1,
    payload: { action: 'teleport', levelId: 2, z: -155 },
  });
  assert.deepEqual(calls, [
    ['enterSector', 2],
    ['teleportToZ', -155],
  ]);
  assert.equal(sent.at(-1).type, STUDIO_MSG_TYPE.ACK);
  assert.deepEqual(sent.at(-1).payload, { action: 'teleport', levelId: 2, z: -155 });

  // 2. Replace S4 from blender
  calls.length = 0;
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'rep1',
    ts: 2,
    payload: { action: 'replace', level: VALID_S4 },
  });
  assert.deepEqual(calls, [
    ['registerLevel', 4],
    ['hydrateSector', 4],
    ['rebuildSectorScenery', 4],
    ['enterSector', 4],
  ]);
  assert.equal(sent.at(-1).type, STUDIO_MSG_TYPE.ACK);
  assert.equal(sent.at(-1).payload.levelId, 4);
  assert.equal(sent.at(-1).payload.curves, 1);

  // 3. Partial patch with props + teleportZ
  calls.length = 0;
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'pat1',
    ts: 3,
    payload: { action: 'patch', levelId: 4, props: VALID_S4.scenery.props, teleportZ: -95 },
  });
  assert.deepEqual(calls, [
    ['patchLevel', 4, true],
    ['rebuildSectorScenery', 4],
    ['teleportToZ', -95],
  ]);
  assert.equal(sent.at(-1).type, STUDIO_MSG_TYPE.ACK);

  // 4. Reject untrusted role ('game') & out-of-range teleport Z
  calls.length = 0;
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.GAME,
    id: 'bad1',
    ts: 4,
    payload: { action: 'teleport', z: -50 },
  });
  assert.equal(calls.length, 0);
  assert.equal(sent.at(-1).type, STUDIO_MSG_TYPE.ERROR);
  assert.equal(sent.at(-1).payload.code, 'level_patch_untrusted');

  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'bad2',
    ts: 5,
    payload: { action: 'teleport', z: 99999 },
  });
  assert.equal(calls.length, 0);
  assert.equal(sent.at(-1).type, STUDIO_MSG_TYPE.ERROR);
  assert.equal(sent.at(-1).payload.code, 'invalid_teleport_z');

  bridge.dispose();
});

test('studio_bridge server broadcasts valid level.patch and rejects untrusted role', async () => {
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0, token: 'tok42' });
  const { port } = await srv.start();
  let cBlender = null;
  let cGame = null;
  try {
    cBlender = await connectRawWs(port);
    cGame = await connectRawWs(port);

    cBlender.sendJson({ v: 1, type: 'hello', role: 'blender', id: 'h1', ts: 1, payload: { token: 'tok42' } });
    cGame.sendJson({ v: 1, type: 'hello', role: 'game', id: 'h2', ts: 1, payload: { token: 'tok42' } });
    assert.equal((await cBlender.nextMsg()).type, 'ack');
    assert.equal((await cGame.nextMsg()).type, 'ack');

    // Valid teleport broadcast from blender -> game
    cBlender.sendJson({
      v: 1,
      type: STUDIO_MSG_TYPE.LEVEL_PATCH,
      role: STUDIO_ROLE.BLENDER,
      id: 'b1',
      ts: 2,
      payload: { action: 'teleport', levelId: 4, z: -120 },
    });
    const rxGame = await cGame.nextMsg();
    assert.equal(rxGame.type, STUDIO_MSG_TYPE.LEVEL_PATCH);
    assert.equal(rxGame.payload.action, 'teleport');
    assert.equal(rxGame.payload.z, -120);

    // Untrusted level.patch from game -> rejected by bridge
    cGame.sendJson({
      v: 1,
      type: STUDIO_MSG_TYPE.LEVEL_PATCH,
      role: STUDIO_ROLE.GAME,
      id: 'g1',
      ts: 3,
      payload: { action: 'teleport', z: -40 },
    });
    const rxErr = await cGame.nextMsg();
    assert.equal(rxErr.type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(rxErr.payload.code, 'level_patch_rejected');
  } finally {
    cBlender?.close();
    cGame?.close();
    await (srv.stop?.() ?? new Promise((r) => srv.server.close(r)));
  }
});

test('studio_bridge enforces per-client level.patch rate limit (R247-03)', async () => {
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0, sessionToken: 'rl', levelPatchMaxPerSec: 2 });
  const { port } = await srv.start();
  let cBlender = null;
  try {
    cBlender = await connectRawWs(port);
    cBlender.sendJson({ v: 1, type: 'hello', role: 'blender', id: 'h1', ts: 1, payload: { token: 'rl' } });
    assert.equal((await cBlender.nextMsg()).type, 'ack');

    for (let i = 0; i < 3; i++) {
      cBlender.sendJson({
        v: 1,
        type: STUDIO_MSG_TYPE.LEVEL_PATCH,
        role: STUDIO_ROLE.BLENDER,
        id: `rl-${i}`,
        ts: i + 2,
        payload: { action: 'teleport', levelId: 1, z: -20 - i },
      });
    }
    const err = await cBlender.nextMsg();
    assert.equal(err.type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(err.payload.code, 'level_patch_rejected');
    assert.equal(err.payload.reason, 'level_patch_rate_limited');
  } finally {
    cBlender?.close();
    await (srv.stop?.() ?? new Promise((r) => srv.server.close(r)));
  }
});
