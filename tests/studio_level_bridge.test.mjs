// @ts-check
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { STUDIO_MSG_TYPE, STUDIO_ROLE } from '../src/core/studioContracts.js';
import { createStudioLiveBridge } from '../src/app/studioLiveBridge.js';
import { getLevel, patchLevel, registerLevel, resetBuiltinLevels } from '../src/gameplay/levelLoader.js';
import { hotRebuildV2RailRuntime } from '../src/gameplay/studioV2RailHotRebuild.js';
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
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = b0;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = b0;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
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
    let closeCode = null;
    const queue = [];
    const waiters = [];
    const closeWaiters = [];
    const resolveClose = (code) => {
      if (closeCode === null) closeCode = code;
      while (closeWaiters.length > 0) {
        const w = closeWaiters.shift();
        clearTimeout(w.timer);
        w.resolve(closeCode);
      }
    };
    const rejectPending = (err) => {
      while (waiters.length > 0) {
        const w = waiters.shift();
        clearTimeout(w.timer);
        w.reject(err);
      }
    };
    const pushMsg = (msg) => {
      if (waiters.length > 0) {
        const w = waiters.shift();
        clearTimeout(w.timer);
        w.resolve(msg);
      } else queue.push(msg);
    };
    const pumpFrames = () => {
      const dec = decodeWsFrames(rawBuf, { requireMasked: false });
      rawBuf = dec.rest;
      for (const f of dec.frames) {
        if (f.opcode === 0x1) pushMsg(JSON.parse(f.payload.toString('utf8')));
        else if (f.opcode === 0x8) resolveClose(f.payload.length >= 2 ? f.payload.readUInt16BE(0) : 1005);
      }
    };
    sock.on('close', () => {
      resolveClose(closeCode ?? 1006);
      rejectPending(new Error('ws_closed'));
    });
    sock.on('data', (chunk) => {
      rawBuf = Buffer.concat([rawBuf, chunk]);
      if (!upgraded) {
        const sep = rawBuf.indexOf('\r\n\r\n');
        if (sep === -1) return;
        upgraded = true;
        rawBuf = rawBuf.subarray(sep + 4);
        resolve({
          sock,
          sendRaw(text) {
            sock.write(makeMaskedClientFrame(Buffer.from(text, 'utf8')));
          },
          sendJson(obj) {
            sock.write(makeMaskedClientFrame(Buffer.from(JSON.stringify(obj), 'utf8')));
          },
          nextMsg(timeoutMs = 5000) {
            if (queue.length > 0) return Promise.resolve(queue.shift());
            return new Promise((res, rej) => {
              const entry = { resolve: res, reject: rej, timer: null };
              entry.timer = setTimeout(() => {
                const idx = waiters.indexOf(entry);
                if (idx !== -1) waiters.splice(idx, 1);
                rej(new Error(`nextMsg timeout after ${timeoutMs}ms`));
              }, timeoutMs);
              waiters.push(entry);
            });
          },
          waitClose(timeoutMs = 5000) {
            if (closeCode !== null) return Promise.resolve(closeCode);
            return new Promise((res, rej) => {
              const entry = { resolve: res, timer: null };
              entry.timer = setTimeout(() => {
                const idx = closeWaiters.indexOf(entry);
                if (idx !== -1) closeWaiters.splice(idx, 1);
                rej(new Error(`waitClose timeout after ${timeoutMs}ms`));
              }, timeoutMs);
              closeWaiters.push(entry);
            });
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
  let dirtySyncs = 0;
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
    markStaticSubtreeDirty: () => {
      dirtySyncs++;
    },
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
  assert.equal(sent.at(-1).payload.action, 'teleport');
  assert.equal(sent.at(-1).payload.levelId, 2);
  assert.equal(sent.at(-1).payload.z, -155);
  assert.equal(typeof sent.at(-1).payload.applyMs, 'number');
  assert.equal(typeof bridge.getStats().lastLevelTeleportApplyMs, 'number');
  assert.equal(bridge.getStats().lastLevelPatchApplyMs, null);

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
  assert.equal(dirtySyncs, 1);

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
  assert.equal(dirtySyncs, 2);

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
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0, sessionToken: 'tok42' });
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

test('studio_bridge rejects missing/wrong sessionToken with unauthorized & WS close 1008', async () => {
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0, sessionToken: 'secret42' });
  const { port } = await srv.start();
  let cBad = null;
  let cMissing = null;
  try {
    cBad = await connectRawWs(port);
    cBad.sendJson({ v: 1, type: 'hello', role: 'blender', id: 'h-bad', ts: 1, payload: { token: 'wrong' } });
    const badErr = await cBad.nextMsg();
    assert.equal(badErr.type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(badErr.payload.code, 'unauthorized');
    assert.equal(await cBad.waitClose(), 1008);
    cBad.close();
    cBad = null;

    cMissing = await connectRawWs(port);
    cMissing.sendJson({ v: 1, type: 'hello', role: 'game', id: 'h-miss', ts: 2, payload: {} });
    const missErr = await cMissing.nextMsg();
    assert.equal(missErr.type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(missErr.payload.code, 'unauthorized');
    assert.equal(await cMissing.waitClose(), 1008);
  } finally {
    cBad?.close();
    cMissing?.close();
    await (srv.stop?.() ?? new Promise((r) => srv.server.close(r)));
  }
});

test('studio_bridge rate-limits invalid JSON and invalid envelope frames (N4)', async () => {
  const srv = createStudioBridgeServer({
    host: '127.0.0.1',
    port: 0,
    sessionToken: 'inv',
    invalidFrameMaxPerSec: 2,
  });
  const { port } = await srv.start();
  let client = null;
  try {
    client = await connectRawWs(port);
    client.sendRaw('{not json');
    const e1 = await client.nextMsg();
    assert.equal(e1.type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(e1.payload.code, 'invalid_json');

    client.sendJson({ bad: 'envelope' });
    const e2 = await client.nextMsg();
    assert.equal(e2.type, STUDIO_MSG_TYPE.ERROR);
    assert.notEqual(e2.payload.code, 'invalid_frame_rate_limited');

    client.sendRaw('also broken');
    const e3 = await client.nextMsg();
    assert.equal(e3.type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(e3.payload.code, 'invalid_frame_rate_limited');
  } finally {
    client?.close();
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

test('studio_bridge enforces payload-aware heavy rate limit (>64 KiB) and max size (>512 KiB)', async () => {
  const srv = createStudioBridgeServer({
    host: '127.0.0.1',
    port: 0,
    sessionToken: 'pw',
    levelPatchMaxPerSec: 25,
    heavyLevelPatchMaxPerSec: 2,
  });
  const { port } = await srv.start();
  let cBlender = null;
  let cGame = null;
  try {
    cBlender = await connectRawWs(port);
    cGame = await connectRawWs(port);
    cBlender.sendJson({ v: 1, type: 'hello', role: 'blender', id: 'h1', ts: 1, payload: { token: 'pw' } });
    cGame.sendJson({ v: 1, type: 'hello', role: 'game', id: 'h2', ts: 1, payload: { token: 'pw' } });
    assert.equal((await cBlender.nextMsg()).type, 'ack');
    assert.equal((await cGame.nextMsg()).type, 'ack');

    // Oversized > 512 KiB rejected immediately
    const hugeProps = Array.from({ length: 400 }, (_, i) => ({
      kind: 'boulder',
      x: i,
      z: -i,
      meta: { pad: 'x'.repeat(1400) },
    }));
    cBlender.sendJson({
      v: 1,
      type: STUDIO_MSG_TYPE.LEVEL_PATCH,
      role: STUDIO_ROLE.BLENDER,
      id: 'huge-1',
      ts: 2,
      payload: { action: 'patch', levelId: 4, props: hugeProps },
    });
    const hugeErr = await cBlender.nextMsg();
    assert.equal(hugeErr.type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(hugeErr.payload.reason, 'level_patch_too_large');

    // Heavy > 64 KiB capped at heavyLevelPatchMaxPerSec (2/s)
    const heavyProps = Array.from({ length: 120 }, (_, i) => ({
      kind: 'boulder',
      x: i,
      z: -i,
      meta: { pad: 'y'.repeat(600) },
    }));
    for (let i = 0; i < 3; i++) {
      cBlender.sendJson({
        v: 1,
        type: STUDIO_MSG_TYPE.LEVEL_PATCH,
        role: STUDIO_ROLE.BLENDER,
        id: `heavy-${i}`,
        ts: 10 + i,
        payload: { action: 'patch', levelId: 4, props: heavyProps },
      });
    }
    const heavyErr = await cBlender.nextMsg();
    assert.equal(heavyErr.type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(heavyErr.payload.reason, 'level_patch_heavy_rate_limited');
    assert.equal((await cGame.nextMsg()).id, 'heavy-0');
    assert.equal((await cGame.nextMsg()).id, 'heavy-1');

    // Small (<64 KiB) corridorSpline patch also hits heavy bucket (spline-compile DoS guard)
    const smallSpline = {
      action: 'patch',
      levelId: 4,
      corridorSpline: {
        lutStepsPerSeg: 16,
        points: [
          { co: [0, 0, 0], handleLeft: [0, 0, 50], handleRight: [0, 0, -50] },
          { co: [20, 0, -500], handleLeft: [10, 0, -400], handleRight: [30, 0, -600] },
        ],
      },
    };
    cBlender.sendJson({
      v: 1,
      type: STUDIO_MSG_TYPE.LEVEL_PATCH,
      role: STUDIO_ROLE.BLENDER,
      id: 'spline-heavy',
      ts: 13,
      payload: smallSpline,
    });
    const splineErr = await cBlender.nextMsg();
    assert.equal(splineErr.type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(splineErr.payload.reason, 'level_patch_heavy_rate_limited');
  } finally {
    cBlender?.close();
    cGame?.close();
    await (srv.stop?.() ?? new Promise((r) => srv.server.close(r)));
  }
});

test('studioLiveBridge handles live v2 replace, partial patch, teleportS & rejects invalid v2 patch', () => {
  const calls = [];
  const state = { level: 4 };
  let pausedRenders = 0;
  const api = {
    state,
    enterSector: (l) => {
      state.level = l;
      calls.push(['enterSector', l]);
    },
    teleportToZ: (z) => calls.push(['teleportToZ', z]),
    teleportToS: (s) => calls.push(['teleportToS', s]),
    hotRebuildV2Rail: (l) => {
      calls.push(['hotRebuildV2Rail', l]);
      return true;
    },
    registerLevel: (lvl, validator) => {
      calls.push(['registerLevel', lvl.id, typeof validator === 'function']);
      return { ok: true };
    },
    hydrateSector: (l) => calls.push(['hydrateSector', l]),
    rebuildSectorScenery: (l) => calls.push(['rebuildSectorScenery', l]),
    patchLevel: (id, _p, validator) => {
      calls.push(['patchLevel', id, typeof validator === 'function']);
      return { ok: true, level: { schemaVersion: 2 } };
    },
    getLoopRef: () => ({ requestPausedRender: () => (pausedRenders += 1) }),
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

  const v2Level = {
    schemaVersion: 2,
    id: 4,
    key: 's4_v2',
    name: 'SECTOR 04 // V2 LIVE',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    corridorSpline: {
      lutStepsPerSeg: 16,
      points: [
        { co: [0, 0, 0], handleLeft: [0, 0, 50], handleRight: [0, 0, -50] },
        { co: [40, 8, -1000], handleLeft: [20, 4, -800], handleRight: [60, 12, -1200] },
      ],
    },
    segments: [{ id: 's1', kind: 'corridor', startS: 0, endS: 900, waves: [], rings: [] }],
    bossArena: { anchorS: 900, backdropCullS: 170, clearHalfX: 40 },
    scenery: { props: [{ kind: 'butte', s: 250, u: -28, v: 0, scale: 1.2 }] },
    bezierCurves: [],
  };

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

  // 1. Live v2 replace (same active sector -> calls hotRebuildV2Rail)
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'v2-rep',
    ts: 1,
    payload: { action: 'replace', level: v2Level },
  });
  assert.deepEqual(calls, [
    ['registerLevel', 4, true],
    ['hydrateSector', 4],
    ['rebuildSectorScenery', 4],
    ['hotRebuildV2Rail', 4],
  ]);
  const repAck = sent.at(-1).payload;
  assert.equal(repAck.schemaVersion, 2);
  assert.equal(repAck.segments, 1);
  assert.equal(typeof repAck.applyMs, 'number');
  assert.ok(repAck.applyMs >= 0);

  // 2. Live v2 partial patch with props + corridorSpline + teleportS (avoids double hotRebuild)
  calls.length = 0;
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.CLI,
    id: 'v2-pat',
    ts: 2,
    payload: {
      action: 'patch',
      levelId: 4,
      corridorSpline: v2Level.corridorSpline,
      segments: v2Level.segments,
      props: v2Level.scenery.props,
      bossArena: { anchorS: 880 },
      teleportS: 320,
    },
  });
  assert.deepEqual(calls, [
    ['patchLevel', 4, true],
    ['rebuildSectorScenery', 4],
    ['teleportToS', 320],
  ]);
  assert.equal(sent.at(-1).payload.schemaVersion, 2);
  assert.equal(typeof sent.at(-1).payload.applyMs, 'number');
  assert.ok(sent.at(-1).payload.applyMs >= 0);
  assert.equal(typeof bridge.getStats().lastLevelPatchApplyMs, 'number');
  assert.equal(bridge.getStats().lastLevelTeleportApplyMs, null);

  // 2b. Partial patch without teleportS invokes hotRebuildV2Rail directly
  calls.length = 0;
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'v2-pat-only',
    ts: 2,
    payload: { action: 'patch', levelId: 4, corridorSpline: v2Level.corridorSpline },
  });
  assert.deepEqual(calls, [
    ['patchLevel', 4, true],
    ['hotRebuildV2Rail', 4],
  ]);

  // 3. Live v2 teleport by s (and direct bridge.teleportToS fallback without api.teleportToS)
  calls.length = 0;
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'v2-tp',
    ts: 3,
    payload: { action: 'teleport', levelId: 4, s: 410 },
  });
  assert.deepEqual(calls, [['teleportToS', 410]]);
  assert.equal(sent.at(-1).payload.s, 410);
  assert.equal(sent.at(-1).payload.z, -410);
  assert.ok(pausedRenders >= 2);

  // 4. Reject invalid v2 patch (anchorS > spline totalLength)
  calls.length = 0;
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'v2-bad',
    ts: 4,
    payload: {
      action: 'patch',
      levelId: 4,
      corridorSpline: v2Level.corridorSpline,
      bossArena: { anchorS: 9999 },
    },
  });
  assert.equal(calls.length, 0);
  assert.equal(sent.at(-1).type, STUDIO_MSG_TYPE.ERROR);
  assert.match(sent.at(-1).payload.code, /^invalid_v2_bounds:/);

  bridge.dispose();
});

test('studioLiveBridge built-in v2 hotRebuildV2Rail & teleportToS paths + studioV2RailHotRebuild edge branches', () => {
  resetBuiltinLevels();
  const v2Fork = {
    schemaVersion: 2,
    id: 4,
    key: 's4_v2_real',
    name: 'SECTOR 04 // REAL BRIDGE V2',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    corridorSpline: {
      lutStepsPerSeg: 16,
      points: [
        { co: [0, 0, 0], handleLeft: [0, 0, 50], handleRight: [0, 0, -50] },
        { co: [40, 8, -1200], handleLeft: [20, 4, -900], handleRight: [60, 12, -1500] },
      ],
    },
    segments: [
      { id: 'seg_a', kind: 'corridor', startS: 0, endS: 400, waves: [], rings: [] },
      {
        id: 'seg_fork',
        kind: 'branch_split',
        startS: 400,
        reconvergeS: 900,
        telegraphLeadS: 320,
        defaultBranchId: 'left_b',
        gates: [
          { branchId: 'left_b', uRange: [-26, 0], label: 'LEFT' },
          { branchId: 'right_b', uRange: [0, 26], label: 'RIGHT' },
        ],
        branches: {
          left_b: { splineDelta: [{ f: 0.5, du: -10, dv: 4 }], waves: [], rings: [], speedMul: 1 },
          right_b: { splineDelta: [{ f: 0.5, du: 10, dv: 0 }], waves: [], rings: [], speedMul: 1.1 },
        },
      },
    ],
    bossArena: { anchorS: 1000, backdropCullS: 160, clearHalfX: 40 },
    scenery: { props: [{ kind: 'butte', s: 250, u: -20, v: 0, scale: 1.2 }] },
    bezierCurves: [],
  };

  const state = { level: 4, worldScrollZ: 0, prevWorldScrollZ: 0, plateauY: 0, prevPlateauY: 0, v2Rail: null };
  const kin = {
    shipPos: { x: -5, y: 8 },
    shipPrevPos: { x: -5, y: 8 },
    shipLocal: { s: 0, u: 0, v: 6.5 },
  };
  const syncCalls = [];
  const tpZCalls = [];
  const enterCalls = [];
  const api = {
    state,
    kin,
    getLevel,
    registerLevel,
    patchLevel,
    hydrateSector: () => {},
    rebuildSectorScenery: () => {},
    enterSector: (l) => {
      state.level = l;
      enterCalls.push(l);
    },
    syncLiveV2Scene: (l, had) => syncCalls.push([l, had]),
    teleportToZ: (z) => tpZCalls.push(z),
    getLoopRef: () => ({ requestPausedRender: () => {} }),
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
  wsInst.onopen();
  sent.length = 0;
  const dispatch = (msg) => wsInst.onmessage({ data: JSON.stringify(msg) });

  // 1. Replace registers v2 and runs built-in hotRebuildV2Rail
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'r1',
    ts: 1,
    payload: { action: 'replace', level: v2Fork },
  });
  assert.ok(state.v2Rail);
  assert.equal(syncCalls.at(-1)[0], 4);

  // 2. Inactive level hotRebuild returns false; teleportToS(NaN) is a no-op
  assert.equal(bridge.hotRebuildV2Rail(99), false);
  bridge.teleportToS(Number.NaN);
  assert.equal(state.worldScrollZ, 0);

  // 3. Teleport by s into branch_split, then teleport by z while v2Rail active, then patch with teleportZ
  bridge.teleportToS(500);
  assert.equal(state.v2Rail.activeSegmentId, 'seg_fork');
  assert.equal(state.v2Rail.activeBranchId, 'left_b');
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'tz1',
    ts: 2,
    payload: { action: 'teleport', levelId: 4, z: -600 },
  });
  assert.equal(state.worldScrollZ, 600);
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'pz1',
    ts: 3,
    payload: { action: 'patch', levelId: 4, corridorSpline: v2Fork.corridorSpline, teleportZ: -550 },
  });
  assert.equal(state.worldScrollZ, 550);

  // 4. Patch targeting different level with teleportS enters sector first
  state.level = 1;
  dispatch({
    v: 1,
    type: STUDIO_MSG_TYPE.LEVEL_PATCH,
    role: STUDIO_ROLE.BLENDER,
    id: 'ps-enter',
    ts: 4,
    payload: { action: 'patch', levelId: 4, corridorSpline: v2Fork.corridorSpline, teleportS: 450 },
  });
  assert.equal(enterCalls.at(-1), 4);
  assert.equal(state.worldScrollZ, 450);

  // 5. Fallback teleportToS on v1 delegates to api.teleportToZ(-s)
  state.level = 1;
  state.v2Rail = null;
  bridge.teleportToS(125);
  assert.equal(tpZCalls.at(-1), -125);

  // 6. Edge branches in studioV2RailHotRebuild: non-finite scroll/segTimer/ship coords, missing kin.shipPos, deleted branch
  const compiledV2 = getLevel(4);
  const edgeState = { level: 4, worldScrollZ: Number.NaN, plateauY: Number.NaN, v2Rail: null };
  assert.equal(hotRebuildV2RailRuntime(edgeState, null, compiledV2), true);
  assert.equal(edgeState.worldScrollZ, 0);

  edgeState.worldScrollZ = 520;
  edgeState.v2Rail = {
    ...edgeState.v2Rail,
    levelId: 4,
    activeSegmentId: 'seg_fork',
    activeBranchSegId: 'seg_fork',
    activeBranchId: 'deleted_branch',
    segTimer: Number.NaN,
    branchChoices: null,
    telegraphedSegments: new Set(),
    reconvergedSegments: new Set(),
    waveFired: new Uint8Array(64),
    ringFired: new Uint8Array(64),
    shipV: Number.NaN,
  };
  const edgeKin = { shipPos: { x: Number.NaN, y: Number.NaN } };
  assert.equal(hotRebuildV2RailRuntime(edgeState, edgeKin, compiledV2), true);
  assert.equal(edgeState.v2Rail.activeBranchId, 'left_b');
  assert.equal(edgeState.v2Rail.segTimer, 0);
  assert.equal(edgeKin.shipPos.x, 0);

  // Preserve valid branch on same segment when not resetting progress
  edgeState.v2Rail.activeBranchId = 'right_b';
  assert.equal(hotRebuildV2RailRuntime(edgeState, edgeKin, compiledV2, { resetProgress: false }), true);
  assert.equal(edgeState.v2Rail.activeBranchId, 'right_b');

  // Reset progress on seek re-evaluates gate instead of leaking right_b
  edgeKin.shipPos.x = -10;
  assert.equal(hotRebuildV2RailRuntime(edgeState, edgeKin, compiledV2, { resetProgress: true }), true);
  assert.equal(edgeState.v2Rail.activeBranchId, 'left_b');

  bridge.dispose();
  resetBuiltinLevels();
});
