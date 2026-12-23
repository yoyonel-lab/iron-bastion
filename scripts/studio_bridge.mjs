#!/usr/bin/env node
// @ts-check
/**
 * Iron Bastion — Local Studio Live-Sync Bridge (WebSocket RFC 6455 + HTTP health/state).
 * Zero external npm dependencies. Uses `.cache/studio/` in repo root (NEVER `/tmp`, Flatpak-safe).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STUDIO_CACHE_REL_DIR,
  STUDIO_DEFAULT_HOST,
  STUDIO_DEFAULT_PORT,
  STUDIO_MSG_TYPE,
  STUDIO_ROLE,
  createStudioMessage,
  validateStudioMessage,
} from '../src/core/studioContracts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

/** Encodes a single RFC 6455 unmasked server frame (opcode 0x1 text / 0x8 close / 0xa pong). */
export function encodeWsFrame(payloadBuf, opcode = 0x1) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function parseWsFrameHeader(buf, off) {
  const b0 = buf[off];
  const b1 = buf[off + 1];
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let hdr = 2;
  if (len === 126) {
    if (off + 4 > buf.length) return null;
    len = buf.readUInt16BE(off + 2);
    hdr = 4;
  } else if (len === 127) {
    if (off + 10 > buf.length) return null;
    const big = buf.readBigUInt64BE(off + 2);
    if (big > BigInt(MAX_FRAME_BYTES)) throw new Error('ws_frame_too_large');
    len = Number(big);
    hdr = 10;
  }
  const maskLen = masked ? 4 : 0;
  const total = hdr + maskLen + len;
  if (off + total > buf.length) return null;
  return { opcode, masked, len, hdr, dataStart: off + hdr + maskLen, total };
}

/** Decodes complete RFC 6455 frames from a stream buffer. Returns `{ frames, rest }`. */
export function decodeWsFrames(buf) {
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const meta = parseWsFrameHeader(buf, off);
    if (!meta) break;
    const payload = Buffer.allocUnsafe(meta.len);
    if (meta.masked) {
      const m = [buf[off + meta.hdr], buf[off + meta.hdr + 1], buf[off + meta.hdr + 2], buf[off + meta.hdr + 3]];
      for (let i = 0; i < meta.len; i++) payload[i] = buf[meta.dataStart + i] ^ m[i & 3];
    } else {
      buf.copy(payload, 0, meta.dataStart, meta.dataStart + meta.len);
    }
    frames.push({ opcode: meta.opcode, payload });
    off += meta.total;
  }
  return { frames, rest: off === 0 ? buf : buf.subarray(off) };
}

function countRoles(clients) {
  const counts = { blender: 0, game: 0, cli: 0, unknown: 0 };
  for (const c of clients) {
    if (c.role in counts) counts[c.role] += 1;
    else counts.unknown += 1;
  }
  return counts;
}

/** Starts the Studio Live-Sync Bridge server. */
export function createStudioBridgeServer({
  host = STUDIO_DEFAULT_HOST,
  port = STUDIO_DEFAULT_PORT,
  repoRoot = REPO_ROOT,
} = {}) {
  const cacheDir = path.join(repoRoot, STUDIO_CACHE_REL_DIR);
  fs.mkdirSync(cacheDir, { recursive: true });

  const clients = new Set();
  const state = {
    startedAt: Date.now(),
    rxCount: 0,
    txCount: 0,
    lastCamera: null,
    lastSnapshot: null,
  };

  const sendJson = (client, obj) => {
    if (!client.socket.writable) return;
    client.socket.write(encodeWsFrame(Buffer.from(JSON.stringify(obj), 'utf8'), 0x1));
    state.txCount += 1;
  };

  const broadcast = (obj, exclude = null) => {
    const frame = encodeWsFrame(Buffer.from(JSON.stringify(obj), 'utf8'), 0x1);
    for (const c of clients) {
      if (c === exclude || !c.socket.writable) continue;
      c.socket.write(frame);
      state.txCount += 1;
    }
  };

  const handleTextMessage = (client, rawText) => {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      sendJson(client, createStudioMessage(STUDIO_MSG_TYPE.ERROR, STUDIO_ROLE.BRIDGE, { code: 'invalid_json' }));
      return;
    }
    const check = validateStudioMessage(parsed);
    if (!check.ok) {
      sendJson(client, createStudioMessage(STUDIO_MSG_TYPE.ERROR, STUDIO_ROLE.BRIDGE, { code: check.error }));
      return;
    }
    const msg = check.value;
    state.rxCount += 1;
    client.role = msg.role;
    if (msg.type === STUDIO_MSG_TYPE.HELLO) {
      sendJson(
        client,
        createStudioMessage(
          STUDIO_MSG_TYPE.ACK,
          STUDIO_ROLE.BRIDGE,
          { peers: countRoles(clients), cacheDir: STUDIO_CACHE_REL_DIR },
          msg.id
        )
      );
      return;
    }
    if (msg.type === STUDIO_MSG_TYPE.PING) {
      sendJson(
        client,
        createStudioMessage(
          STUDIO_MSG_TYPE.PONG,
          STUDIO_ROLE.BRIDGE,
          {
            seq: msg.payload?.seq ?? 0,
            sentAt: msg.payload?.sentAt ?? msg.ts,
          },
          msg.id
        )
      );
      return;
    }
    if (msg.type === STUDIO_MSG_TYPE.CAMERA_SYNC) state.lastCamera = msg.payload;
    if (msg.type === STUDIO_MSG_TYPE.STATE_SNAPSHOT) state.lastSnapshot = msg.payload;
    broadcast(msg, client);
  };

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/health') {
      const body = JSON.stringify({
        ok: true,
        host,
        port: server.address()?.port ?? port,
        cacheDir: STUDIO_CACHE_REL_DIR,
        peers: countRoles(clients),
        rxCount: state.rxCount,
        txCount: state.txCount,
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(body);
      return;
    }
    if (urlPath === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(
        JSON.stringify({
          peers: countRoles(clients),
          lastCamera: state.lastCamera,
          lastSnapshot: state.lastSnapshot,
        })
      );
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key || typeof key !== 'string') {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(key + WS_GUID)
      .digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n')
    );

    const client = { socket, role: 'unknown', buf: Buffer.alloc(0) };
    clients.add(client);

    const cleanup = () => clients.delete(client);
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    socket.on('data', (chunk) => {
      client.buf = Buffer.concat([client.buf, chunk]);
      let decoded;
      try {
        decoded = decodeWsFrames(client.buf);
      } catch {
        socket.destroy();
        return;
      }
      client.buf = decoded.rest;
      for (const f of decoded.frames) {
        if (f.opcode === 0x8) {
          socket.end(encodeWsFrame(Buffer.alloc(0), 0x8));
          cleanup();
          return;
        }
        if (f.opcode === 0x9) socket.write(encodeWsFrame(f.payload, 0xa));
        else if (f.opcode === 0x1) handleTextMessage(client, f.payload.toString('utf8'));
      }
    });
  });

  return {
    server,
    cacheDir,
    start: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address();
          resolve({ host, port: typeof addr === 'object' && addr ? addr.port : port, cacheDir });
        });
      }),
    stop: () =>
      new Promise((resolve) => {
        for (const c of clients) c.socket.destroy();
        clients.clear();
        server.close(() => resolve());
      }),
    getStats: () => ({ peers: countRoles(clients), rxCount: state.rxCount, txCount: state.txCount }),
  };
}

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCliEntry) {
  const host = process.env.STUDIO_BRIDGE_HOST || STUDIO_DEFAULT_HOST;
  const port = Number.parseInt(process.env.STUDIO_BRIDGE_PORT || String(STUDIO_DEFAULT_PORT), 10);
  const bridge = createStudioBridgeServer({ host, port });
  bridge
    .start()
    .then((info) => {
      console.log(
        `[studio-bridge] Listening on ws://${info.host}:${info.port} (health: http://${info.host}:${info.port}/health, cache: ${STUDIO_CACHE_REL_DIR})`
      );
    })
    .catch((err) => {
      console.error('[studio-bridge] Failed to start:', err?.message || err);
      process.exit(1);
    });
  const shutdown = () => bridge.stop().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
