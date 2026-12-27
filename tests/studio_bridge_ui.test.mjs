// @ts-check
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStudioBridgeServer, decodeWsFrames, encodeWsFrame } from '../scripts/studio_bridge.mjs';
import { STUDIO_MSG_TYPE, STUDIO_ROLE, createStudioMessage } from '../src/core/studioContracts.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function waitFor(predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await new Promise((r) => setImmediate(r));
  }
  return predicate();
}

/** Minimal valid 1×1 transparent PNG buffer. */
const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

function makeTempRepoWithUi() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-ui-bridge-'));
  fs.mkdirSync(path.join(tmp, 'assets/studio/ui'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true });
  for (const f of ['theme.json', 'hud_layout.json', 'screens.json']) {
    fs.copyFileSync(path.join(REPO_ROOT, 'assets/studio/ui', f), path.join(tmp, 'assets/studio/ui', f));
  }
  fs.copyFileSync(path.join(REPO_ROOT, 'styles/tokens.css'), path.join(tmp, 'styles/tokens.css'));
  return tmp;
}

function httpReq(port, method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const raw = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: urlPath,
        headers: {
          ...(raw !== null
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(buf.toString('utf8'));
          } catch {
            /* binary */
          }
          resolve({ status: res.statusCode, headers: res.headers, buf, json });
        });
      }
    );
    req.on('error', reject);
    if (raw !== null) req.write(raw);
    req.end();
  });
}

function encodeMaskedClientText(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  let hdr;
  if (payload.length < 126) {
    hdr = Buffer.from([0x81, 0x80 | payload.length]);
  } else {
    hdr = Buffer.allocUnsafe(4);
    hdr[0] = 0x81;
    hdr[1] = 0x80 | 126;
    hdr.writeUInt16BE(payload.length, 2);
  }
  return Buffer.concat([hdr, mask, masked]);
}

function connectWsPeer(port, role, token) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
      },
    });
    req.on('error', reject);
    req.on('upgrade', (_res, socket, head) => {
      socket.on('error', () => {});
      const inbox = [];
      let rem = head && head.length ? head : Buffer.alloc(0);
      socket.on('data', (chunk) => {
        rem = Buffer.concat([rem, chunk]);
        const dec = decodeWsFrames(rem);
        rem = dec.rest;
        for (const f of dec.frames) {
          if (f.opcode === 0x1) inbox.push(JSON.parse(f.payload.toString('utf8')));
        }
      });
      const send = (type, payload) =>
        socket.write(encodeMaskedClientText(JSON.stringify(createStudioMessage(type, role, payload))));
      send(STUDIO_MSG_TYPE.HELLO, { token });
      waitFor(() => inbox.some((m) => m.type === STUDIO_MSG_TYPE.ACK)).then(() =>
        resolve({ socket, inbox, send, close: () => socket.end(encodeWsFrame(Buffer.alloc(0), 0x8)) })
      );
    });
    req.end();
  });
}

test('studio_bridge UI HTTP endpoints enforce token auth, save+WCAG, atomic rollback, and HUD snapshot PNG', async () => {
  const tmpRepo = makeTempRepoWithUi();
  const token = 'test-ui-secret-token-1234';
  const bridge = createStudioBridgeServer({ host: '127.0.0.1', port: 0, repoRoot: tmpRepo, sessionToken: token });
  const { port } = await bridge.start();
  const peer = await connectWsPeer(port, STUDIO_ROLE.BLENDER, token);
  try {
    // 1. Auth rejected without token and with query-string ?token= fallback
    const unauth = await httpReq(port, 'GET', '/studio/ui/state');
    assert.equal(unauth.status, 401);
    const qsAuth = await httpReq(port, 'GET', `/studio/ui/state?token=${encodeURIComponent(token)}`);
    assert.equal(qsAuth.status, 401);

    // 2. State fetch with valid token
    const stateRes = await httpReq(port, 'GET', '/studio/ui/state', { headers: { 'X-Studio-Token': token } });
    assert.equal(stateRes.status, 200);
    assert.equal(stateRes.json.ok, true);
    assert.equal(stateRes.json.theme.tokens['--cyan'], '#38d6ff');

    // 3. Rollback before any save returns 404
    const noRb = await httpReq(port, 'POST', '/studio/ui/rollback', {
      headers: { 'X-Studio-Token': token },
      body: {},
    });
    assert.equal(noRb.status, 404);

    // 4. Reject failing WCAG AA theme (422)
    const badTheme = structuredClone(stateRes.json.theme);
    badTheme.tokens['--ink'] = '#060b14';
    const wcagFail = await httpReq(port, 'POST', '/studio/ui/save', {
      headers: { 'X-Studio-Token': token },
      body: { theme: badTheme, hudLayout: stateRes.json.hudLayout, screens: stateRes.json.screens },
    });
    assert.equal(wcagFail.status, 422);
    assert.equal(wcagFail.json.error, 'wcag_aa_failed');

    // 5. Save valid theme -> updates JSON + styles/tokens.css + creates rollback snapshot
    const nextTheme = structuredClone(stateRes.json.theme);
    nextTheme.tokens['--cyan'] = '#52e5ff';
    const saveRes = await httpReq(port, 'POST', '/studio/ui/save', {
      headers: { 'X-Studio-Token': token },
      body: { theme: nextTheme, hudLayout: stateRes.json.hudLayout, screens: stateRes.json.screens },
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.json.ok, true);
    assert.ok(fs.readFileSync(path.join(tmpRepo, 'styles/tokens.css'), 'utf8').includes('--cyan: #52e5ff;'));

    // 6. Rollback restores original #38d6ff in JSON and styles/tokens.css
    const rbRes = await httpReq(port, 'POST', '/studio/ui/rollback', {
      headers: { 'X-Studio-Token': token },
      body: {},
    });
    assert.equal(rbRes.status, 200);
    assert.equal(rbRes.json.theme.tokens['--cyan'], '#38d6ff');
    assert.ok(fs.readFileSync(path.join(tmpRepo, 'styles/tokens.css'), 'utf8').includes('--cyan: #38d6ff;'));

    // 7. HUD snapshot rejects non-PNG magic bytes AND bogus IHDR
    const badPng = await httpReq(port, 'POST', '/studio/ui/hud-snapshot', {
      headers: { 'X-Studio-Token': token },
      body: {
        aspectPreset: '16:9',
        pngBase64: Buffer.from('not-a-real-png-payload-1234567890-extra-bytes').toString('base64'),
      },
    });
    assert.equal(badPng.status, 400);
    assert.equal(badPng.json.error, 'invalid_png_magic');

    const bogusIhdr = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(32, 0),
    ]);
    const badIhdr = await httpReq(port, 'POST', '/studio/ui/hud-snapshot', {
      headers: { 'X-Studio-Token': token },
      body: { aspectPreset: '16:9', pngBase64: bogusIhdr.toString('base64') },
    });
    assert.equal(badIhdr.status, 400);
    assert.equal(badIhdr.json.error, 'invalid_png_magic');

    // Trailing polyglot bytes after PNG IEND must be rejected
    const polyglotPng = Buffer.concat([VALID_1X1_PNG, Buffer.from('TRAILING_JUNK')]);
    const polyRes = await httpReq(port, 'POST', '/studio/ui/hud-snapshot', {
      headers: { 'X-Studio-Token': token },
      body: { aspectPreset: '16:9', pngBase64: polyglotPng.toString('base64') },
    });
    assert.equal(polyRes.status, 400);
    assert.equal(polyRes.json.error, 'invalid_png_trailer');

    // Oversized /studio/ui/save body (>64KB) must return clean HTTP 413 JSON (not ECONNRESET)
    const hugeRes = await httpReq(port, 'POST', '/studio/ui/save', {
      headers: { 'X-Studio-Token': token },
      body: { pad: 'x'.repeat(70 * 1024) },
    });
    assert.equal(hugeRes.status, 413);
    assert.equal(hugeRes.json.error, 'body_too_large');

    // 8. Valid HUD snapshot writes .cache/studio/live/hud_snapshot.png, broadcasts to Blender, serves via /live/
    const snapRes = await httpReq(port, 'POST', '/studio/ui/hud-snapshot', {
      headers: { 'X-Studio-Token': token },
      body: { aspectPreset: '20:9', pngBase64: VALID_1X1_PNG.toString('base64') },
    });
    assert.equal(snapRes.status, 200);
    assert.equal(snapRes.json.aspectPreset, '20:9');
    assert.equal(snapRes.json.width, 1);
    assert.equal(snapRes.json.height, 1);
    const liveGet = await httpReq(port, 'GET', '/live/hud_snapshot.png', { headers: { 'X-Studio-Token': token } });
    assert.equal(liveGet.status, 200);
    assert.equal(liveGet.headers['content-type'], 'image/png');
    assert.equal(liveGet.headers['x-content-type-options'], 'nosniff');
    assert.equal(liveGet.buf.equals(VALID_1X1_PNG), true);

    const snapMsg = await waitFor(() =>
      peer.inbox.find((m) => m.type === STUDIO_MSG_TYPE.UI_PATCH && m.payload?.scope === 'hud_snapshot_ready')
    );
    assert.ok(snapMsg, 'Blender peer should receive hud_snapshot_ready broadcast');
    assert.equal(snapMsg.payload.aspectPreset, '20:9');

    // 9. WS ui.patch rejects CSS injection payload AND client-spoofed hud_snapshot_ready
    peer.send(STUDIO_MSG_TYPE.UI_PATCH, { scope: 'theme', tokens: { '--cyan': '#38d6ff; background:url(x)' } });
    const cssErr = await waitFor(() =>
      peer.inbox.find((m) => m.type === STUDIO_MSG_TYPE.ERROR && m.payload?.code === 'ui_patch_rejected')
    );
    assert.ok(cssErr);

    peer.send(STUDIO_MSG_TYPE.UI_PATCH, {
      scope: 'hud_snapshot_ready',
      url: '/live/hud_snapshot.png',
      relPath: '.cache/studio/live/hud_snapshot.png',
    });
    const spoofErr = await waitFor(() =>
      peer.inbox.find((m) => m.type === STUDIO_MSG_TYPE.ERROR && m.payload?.reason === 'bridge_only_scope')
    );
    assert.ok(spoofErr, 'hud_snapshot_ready must be rejected when sent by WS peer');
  } finally {
    peer.close();
    await bridge.stop();
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('studio_bridge POST /studio/ui/render rasterizes 1:1 RGBA transparent DOM/CSS HUD + measuredWidgets', async () => {
  const token = 'test-ui-render-token-5678';
  const liveSnapPath = path.join(REPO_ROOT, '.cache/studio/live/hud_snapshot.png');
  const hadPriorSnap = fs.existsSync(liveSnapPath);
  const priorSnapBuf = hadPriorSnap ? fs.readFileSync(liveSnapPath) : null;
  const bridge = createStudioBridgeServer({
    host: '127.0.0.1',
    port: 0,
    repoRoot: REPO_ROOT,
    sessionToken: token,
  });
  const { port } = await bridge.start();
  const peer = await connectWsPeer(port, STUDIO_ROLE.BLENDER, token);
  try {
    // 1. Rejects unsafe CSS token payload in /studio/ui/render
    const badTokenRes = await httpReq(port, 'POST', '/studio/ui/render', {
      headers: { 'X-Studio-Token': token },
      body: { tokens: { '--cyan': 'url(http://evil)' } },
    });
    assert.equal(badTokenRes.status, 400);

    // 2. Renders real CORRIDOR 16:9 (1920x1080 RGBA PNG) + live getBoundingClientRect() measuredWidgets
    const corridorRes = await httpReq(port, 'POST', '/studio/ui/render', {
      headers: { 'X-Studio-Token': token },
      body: {
        previewState: 'CORRIDOR',
        aspectPreset: '16:9',
        tokens: { '--cyan': '#52e5ff' },
        hudCssVars: { '--hud-pad-x': '32px' },
      },
    });
    assert.equal(corridorRes.status, 200);
    assert.equal(corridorRes.json.ok, true);
    assert.equal(corridorRes.json.width, 1920);
    assert.equal(corridorRes.json.height, 1080);
    assert.equal(corridorRes.json.aspectPreset, '16:9');
    assert.equal(corridorRes.json.previewState, 'CORRIDOR');
    assert.equal(corridorRes.json.wcagPassAA, true);
    const mw = corridorRes.json.measuredWidgets;
    assert.ok(mw.vitals && mw.score && mw.comms && mw.reticle, 'CORRIDOR must measure live HUD widgets');
    assert.ok(mw.comms.x > 0.6 && mw.comms.y > 0.75, 'Comms box must sit in bottom-right live CSS position');
    // --hud-pad-x: 32px -> 32 / 1920 = 0.0167
    assert.ok(Math.abs(mw.vitals.x - 32 / 1920) < 0.005, `Expected vitals.x ~ 0.0167, got ${mw.vitals.x}`);

    const png16 = await httpReq(port, 'GET', '/live/hud_snapshot.png', { headers: { 'X-Studio-Token': token } });
    assert.equal(png16.status, 200);
    assert.equal(png16.buf.readUInt32BE(16), 1920);
    assert.equal(png16.buf.readUInt32BE(20), 1080);
    assert.equal(png16.buf[25], 6, 'Backdrop PNG must have RGBA colorType=6 (transparent 3D viewport center)');

    // 3. Renders MOBILE 20:9 (2400x1080 RGBA PNG) including touch controls
    const mobileRes = await httpReq(port, 'POST', '/studio/ui/render', {
      headers: { 'X-Studio-Token': token },
      body: { previewState: 'MOBILE', aspectPreset: '20:9', highContrast: true },
    });
    assert.equal(mobileRes.status, 200);
    assert.equal(mobileRes.json.width, 2400);
    assert.equal(mobileRes.json.height, 1080);
    assert.equal(mobileRes.json.aspectPreset, '20:9');
    assert.ok(
      mobileRes.json.measuredWidgets.touchLeft && mobileRes.json.measuredWidgets.touchRight,
      'MOBILE 20:9 must measure touchLeft and touchRight safe-zones'
    );

    const readyBroadcast = await waitFor(() =>
      peer.inbox.find(
        (m) =>
          m.type === STUDIO_MSG_TYPE.UI_PATCH &&
          m.payload?.scope === 'hud_snapshot_ready' &&
          m.payload?.aspectPreset === '20:9' &&
          m.payload?.measuredWidgets?.touchLeft
      )
    );
    assert.ok(readyBroadcast, 'Blender WS peer must receive hud_snapshot_ready with measuredWidgets');
  } finally {
    peer.close();
    await bridge.stop();
    if (hadPriorSnap && priorSnapBuf) {
      fs.writeFileSync(liveSnapPath, priorSnapBuf);
    } else {
      fs.rmSync(liveSnapPath, { force: true });
    }
  }
});
