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
import { isLocalOrLanHost } from '../src/core/debugGate.js';
import {
  STUDIO_CACHE_REL_DIR,
  STUDIO_DEFAULT_HOST,
  STUDIO_DEFAULT_PORT,
  STUDIO_MSG_TYPE,
  STUDIO_ROLE,
  createStudioMessage,
  isAllowedStudioEntityId,
  validateMaterialPatchPayload,
  validateStudioMeshReloadUrl,
  validateStudioMessage,
} from '../src/core/studioContracts.js';
import { validateLevelPatchPayload } from '../src/core/levelSchema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;
export const MAX_LIVE_ASSET_BYTES = 32 * 1024 * 1024;
const VALID_OPCODES = new Set([0x0, 0x1, 0x2, 0x8, 0x9, 0xa]);

/** Constant-time string comparison for optional per-session bridge tokens. */
function tokensMatch(expected, provided) {
  if (typeof expected !== 'string' || typeof provided !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Opens a live asset safely without following symlinks (`O_NOFOLLOW`), enforces regular file & size cap, and streams. */
function serveLiveAsset(req, res, liveDir, urlPath, corsHeaders) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'GET, HEAD', ...corsHeaders });
    res.end(JSON.stringify({ error: 'method_not_allowed' }));
    return;
  }
  const name = path.basename(urlPath.slice('/live/'.length));
  if (!/^[a-zA-Z0-9._-]+\.(?:glb|json)$/.test(name)) {
    res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
    res.end(JSON.stringify({ error: 'live_asset_not_found' }));
    return;
  }
  const filePath = path.join(liveDir, name);
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(filePath, flags);
  } catch {
    res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
    res.end(JSON.stringify({ error: 'live_asset_not_found' }));
    return;
  }
  let stat;
  try {
    stat = fs.fstatSync(fd);
  } catch {
    fs.closeSync(fd);
    res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
    res.end(JSON.stringify({ error: 'live_asset_not_found' }));
    return;
  }
  if (!stat.isFile()) {
    fs.closeSync(fd);
    res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
    res.end(JSON.stringify({ error: 'live_asset_not_regular_file' }));
    return;
  }
  if (stat.size > MAX_LIVE_ASSET_BYTES) {
    fs.closeSync(fd);
    res.writeHead(413, { 'Content-Type': 'application/json', ...corsHeaders });
    res.end(JSON.stringify({ error: 'live_asset_too_large' }));
    return;
  }
  const ctype = name.endsWith('.glb') ? 'model/gltf-binary' : 'application/json';
  res.writeHead(200, {
    'Content-Type': ctype,
    'Content-Length': String(stat.size),
    'Cache-Control': 'no-store',
    ...corsHeaders,
  });
  if (req.method === 'HEAD') {
    fs.closeSync(fd);
    res.end();
    return;
  }
  const stream = fs.createReadStream(/** @type {any} */ (null), { fd, autoClose: true });
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.destroy();
  });
  stream.pipe(res);
}

/** Encodes a single RFC 6455 unmasked server frame (opcode 0x1 text / 0x8 close / 0xa pong). */
export function encodeWsFrame(payloadBuf, opcode = 0x1, fin = true) {
  const len = payloadBuf.length;
  const firstByte = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = firstByte;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = firstByte;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = firstByte;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

/** Encodes an RFC 6455 Close frame carrying a 2-byte big-endian status code. */
export function encodeWsCloseFrame(code = 1000) {
  const body = Buffer.allocUnsafe(2);
  body.writeUInt16BE(code, 0);
  return encodeWsFrame(body, 0x8, true);
}

/** @param {number} code @param {string} msg */
function wsProtoError(code, msg) {
  const err = /** @type {Error & { wsCloseCode?: number }} */ (new Error(msg));
  err.wsCloseCode = code;
  return err;
}

/**
 * Validates HTTP Origin header for WebSocket upgrade against local/LAN allowlist (CSWSH guard).
 * Non-browser peers (Blender Python, local CLI) may omit `Origin`; browser origins must be local/LAN.
 */
export function isAllowedWsOrigin(originHeader) {
  if (!originHeader) return true;
  try {
    const u = new URL(String(originHeader));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return isLocalOrLanHost(u.hostname);
  } catch {
    return false;
  }
}

function readExtendedLen(buf, off, lenCode) {
  if (lenCode < 126) return { len: lenCode, hdr: 2 };
  if (lenCode === 126) return off + 4 > buf.length ? null : { len: buf.readUInt16BE(off + 2), hdr: 4 };
  if (off + 10 > buf.length) return null;
  const big = buf.readBigUInt64BE(off + 2);
  if (big > BigInt(MAX_FRAME_BYTES)) throw wsProtoError(1009, 'ws_frame_too_large');
  return { len: Number(big), hdr: 10 };
}

function parseWsFrameHeader(buf, off, requireMasked) {
  const b0 = buf[off];
  const b1 = buf[off + 1];
  const fin = (b0 & 0x80) !== 0;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  if ((b0 & 0x70) !== 0) throw wsProtoError(1002, 'ws_rsv_nonzero');
  if (!VALID_OPCODES.has(opcode)) throw wsProtoError(1002, 'ws_unknown_opcode');
  if (requireMasked && !masked) throw wsProtoError(1002, 'ws_client_unmasked');
  const ext = readExtendedLen(buf, off, b1 & 0x7f);
  if (!ext) return null;
  if (ext.len > MAX_FRAME_BYTES) throw wsProtoError(1009, 'ws_frame_too_large');
  if (opcode >= 0x8 && (!fin || ext.len > 125)) throw wsProtoError(1002, 'ws_invalid_control_frame');
  const maskLen = masked ? 4 : 0;
  const total = ext.hdr + maskLen + ext.len;
  if (off + total > buf.length) return null;
  return { fin, opcode, masked, len: ext.len, hdr: ext.hdr, dataStart: off + ext.hdr + maskLen, total };
}

/** Decodes complete RFC 6455 frames from a stream buffer. Returns `{ frames, rest }`. */
export function decodeWsFrames(buf, { requireMasked = false } = {}) {
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const meta = parseWsFrameHeader(buf, off, requireMasked);
    if (!meta) break;
    const payload = Buffer.allocUnsafe(meta.len);
    if (meta.masked) {
      const m = [buf[off + meta.hdr], buf[off + meta.hdr + 1], buf[off + meta.hdr + 2], buf[off + meta.hdr + 3]];
      for (let i = 0; i < meta.len; i++) payload[i] = buf[meta.dataStart + i] ^ m[i & 3];
    } else {
      buf.copy(payload, 0, meta.dataStart, meta.dataStart + meta.len);
    }
    frames.push({ fin: meta.fin, opcode: meta.opcode, payload });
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

/** @param {any} req @param {any} socket */
function rejectUpgrade(socket, statusLine) {
  try {
    socket.end(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    socket.destroy();
  }
}

/** Validates HTTP Upgrade request headers & origin; returns `Sec-WebSocket-Key` or `null` after rejecting. */
function validateUpgradeRequest(req, socket) {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath !== '/') return (rejectUpgrade(socket, '404 Not Found'), null);
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  const wsVer = String(req.headers['sec-websocket-version'] || '');
  const key = req.headers['sec-websocket-key'];
  if (upgrade !== 'websocket' || wsVer !== '13' || !key || typeof key !== 'string') {
    return (rejectUpgrade(socket, '400 Bad Request'), null);
  }
  if (!isAllowedWsOrigin(req.headers.origin)) {
    return (rejectUpgrade(socket, '403 Forbidden'), null);
  }
  return key;
}

/** Reassembles fragmented data frames (`0x1` + `0x0`...) per RFC 6455 §5.4. */
function consumeDataFrame(client, frame) {
  if (frame.opcode === 0x2) throw wsProtoError(1003, 'ws_binary_unsupported');
  if (frame.opcode === 0x0) {
    if (client.fragOpcode === null) throw wsProtoError(1002, 'ws_unexpected_continuation');
    client.fragBytes += frame.payload.length;
    if (client.fragBytes > MAX_FRAME_BYTES) throw wsProtoError(1009, 'ws_message_too_large');
    client.fragChunks.push(frame.payload);
    if (!frame.fin) return null;
    const full = Buffer.concat(client.fragChunks, client.fragBytes);
    client.fragOpcode = null;
    client.fragChunks = [];
    client.fragBytes = 0;
    return full.toString('utf8');
  }
  if (client.fragOpcode !== null) throw wsProtoError(1002, 'ws_interleaved_data_frame');
  if (frame.fin) return frame.payload.toString('utf8');
  client.fragOpcode = frame.opcode;
  client.fragChunks = [frame.payload];
  client.fragBytes = frame.payload.length;
  return null;
}

/** Starts the Studio Live-Sync Bridge server. */
export function createStudioBridgeServer({
  host = STUDIO_DEFAULT_HOST,
  port = STUDIO_DEFAULT_PORT,
  repoRoot = REPO_ROOT,
  sessionToken = '',
  levelPatchMaxPerSec = 25,
} = {}) {
  const cacheDir = path.join(repoRoot, STUDIO_CACHE_REL_DIR);
  const liveDir = path.join(cacheDir, 'live');
  fs.mkdirSync(liveDir, { recursive: true });
  const requiredToken = typeof sessionToken === 'string' ? sessionToken.trim() : '';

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

  const pinOrCheckRole = (client, msg) => {
    if (msg.role === STUDIO_ROLE.BRIDGE) return 'reserved_role';
    if (client.role === 'unknown') {
      client.role = msg.role;
      return null;
    }
    return client.role === msg.role ? null : 'role_mismatch';
  };

  const isValidMeshReload = (msg) => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    const bridgeWsUrl = `ws://${host}:${actualPort}`;
    const entityId = msg.payload?.entityId;
    const isRollback = Boolean(msg.payload?.rollback) && !msg.payload?.url;
    return (
      msg.role === STUDIO_ROLE.BLENDER &&
      isAllowedStudioEntityId(entityId) &&
      (isRollback || validateStudioMeshReloadUrl(msg.payload?.url, bridgeWsUrl, entityId))
    );
  };

  const handleHelloMessage = (client, msg) => {
    if (requiredToken && !tokensMatch(requiredToken, msg.payload?.token)) {
      sendJson(
        client,
        createStudioMessage(STUDIO_MSG_TYPE.ERROR, STUDIO_ROLE.BRIDGE, { code: 'unauthorized' }, msg.id)
      );
      if (client.socket.writable) client.socket.end(encodeWsCloseFrame(1008));
      return;
    }
    client.authed = true;
    sendJson(
      client,
      createStudioMessage(
        STUDIO_MSG_TYPE.ACK,
        STUDIO_ROLE.BRIDGE,
        { peers: countRoles(clients), cacheDir: STUDIO_CACHE_REL_DIR },
        msg.id
      )
    );
  };

  const validateLevelPatchMsg = (client, msg) => {
    const trusted = msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI;
    if (!trusted) return { ok: false, error: 'untrusted_role' };
    const now = Date.now();
    const maxPerSec = Number(levelPatchMaxPerSec) || 25;
    if (!client.levelPatchTimes) client.levelPatchTimes = [];
    while (client.levelPatchTimes.length > 0 && now - client.levelPatchTimes[0] >= 1000)
      client.levelPatchTimes.shift();
    if (client.levelPatchTimes.length >= maxPerSec) return { ok: false, error: 'level_patch_rate_limited' };
    client.levelPatchTimes.push(now);
    return validateLevelPatchPayload(msg.payload);
  };

  const validateMaterialPatchMsg = (client, msg) => {
    const trusted = msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI;
    if (!trusted) return { ok: false, error: 'untrusted_role' };
    const now = Date.now();
    if (!client.matPatchTimes) client.matPatchTimes = [];
    while (client.matPatchTimes.length > 0 && now - client.matPatchTimes[0] >= 1000) client.matPatchTimes.shift();
    if (client.matPatchTimes.length >= 60) return { ok: false, error: 'material_patch_rate_limited' };
    client.matPatchTimes.push(now);
    return validateMaterialPatchPayload(msg.payload);
  };

  const rejectPatchIfInvalid = (client, msg) => {
    if (msg.type === STUDIO_MSG_TYPE.MESH_RELOAD && !isValidMeshReload(msg)) {
      sendJson(
        client,
        createStudioMessage(STUDIO_MSG_TYPE.ERROR, STUDIO_ROLE.BRIDGE, { code: 'mesh_reload_rejected' }, msg.id)
      );
      return true;
    }
    if (msg.type === STUDIO_MSG_TYPE.MATERIAL_PATCH) {
      const matCheck = validateMaterialPatchMsg(client, msg);
      if (!matCheck.ok) {
        sendJson(
          client,
          createStudioMessage(
            STUDIO_MSG_TYPE.ERROR,
            STUDIO_ROLE.BRIDGE,
            { code: 'material_patch_rejected', reason: matCheck.error },
            msg.id
          )
        );
        return true;
      }
      state.lastMaterialPatch = matCheck.value;
    }
    if (msg.type === STUDIO_MSG_TYPE.LEVEL_PATCH) {
      const lvlCheck = validateLevelPatchMsg(client, msg);
      if (!lvlCheck.ok) {
        sendJson(
          client,
          createStudioMessage(
            STUDIO_MSG_TYPE.ERROR,
            STUDIO_ROLE.BRIDGE,
            { code: 'level_patch_rejected', reason: lvlCheck.error },
            msg.id
          )
        );
        return true;
      }
      state.lastLevelPatch = lvlCheck.value;
    }
    return false;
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
    const roleErr = pinOrCheckRole(client, msg);
    if (roleErr) {
      sendJson(client, createStudioMessage(STUDIO_MSG_TYPE.ERROR, STUDIO_ROLE.BRIDGE, { code: roleErr }));
      return;
    }
    state.rxCount += 1;
    if (msg.type === STUDIO_MSG_TYPE.HELLO) return handleHelloMessage(client, msg);
    if (requiredToken && !client.authed) {
      sendJson(
        client,
        createStudioMessage(STUDIO_MSG_TYPE.ERROR, STUDIO_ROLE.BRIDGE, { code: 'unauthenticated' }, msg.id)
      );
      return;
    }
    if (msg.type === STUDIO_MSG_TYPE.PING) {
      sendJson(
        client,
        createStudioMessage(
          STUDIO_MSG_TYPE.PONG,
          STUDIO_ROLE.BRIDGE,
          { seq: msg.payload?.seq ?? 0, sentAt: msg.payload?.sentAt ?? msg.ts },
          msg.id
        )
      );
      return;
    }
    if (rejectPatchIfInvalid(client, msg)) return;
    if (msg.type === STUDIO_MSG_TYPE.CAMERA_SYNC) state.lastCamera = msg.payload;
    if (msg.type === STUDIO_MSG_TYPE.STATE_SNAPSHOT) state.lastSnapshot = msg.payload;
    broadcast(msg, client);
  };

  const server = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const urlPath = rawUrl.split('?')[0];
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
    if (urlPath.startsWith('/live/')) {
      const origin = req.headers.origin;
      if (origin && !isAllowedWsOrigin(origin)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden_origin' }));
        return;
      }
      const corsHeaders = origin ? { 'Access-Control-Allow-Origin': String(origin), Vary: 'Origin' } : {};
      if (requiredToken) {
        const parsedQuery = new URL(rawUrl, 'http://127.0.0.1').searchParams;
        const provided = String(req.headers['x-studio-token'] || parsedQuery.get('token') || '');
        if (!tokensMatch(requiredToken, provided)) {
          res.writeHead(401, { 'Content-Type': 'application/json', ...corsHeaders });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
      }
      serveLiveAsset(req, res, liveDir, urlPath, corsHeaders);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  server.on('upgrade', (req, socket) => {
    const key = validateUpgradeRequest(req, socket);
    if (!key) return;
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

    const client = {
      socket,
      role: 'unknown',
      chunks: [],
      bufBytes: 0,
      fragOpcode: null,
      fragChunks: [],
      fragBytes: 0,
    };
    clients.add(client);

    const cleanup = () => clients.delete(client);
    const closeWithCode = (code) => {
      try {
        socket.end(encodeWsCloseFrame(code));
      } catch {
        socket.destroy();
      }
      cleanup();
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    socket.on('data', (chunk) => {
      client.chunks.push(chunk);
      client.bufBytes += chunk.length;
      if (client.bufBytes > MAX_FRAME_BYTES + 1024) {
        closeWithCode(1009);
        return;
      }
      const combined =
        client.chunks.length === 1 ? client.chunks[0] : Buffer.concat(client.chunks, client.bufBytes);
      let decoded;
      try {
        decoded = decodeWsFrames(combined, { requireMasked: true });
      } catch (err) {
        closeWithCode(/** @type {any} */ (err)?.wsCloseCode || 1002);
        return;
      }
      client.chunks = decoded.rest.length > 0 ? [decoded.rest] : [];
      client.bufBytes = decoded.rest.length;
      for (const f of decoded.frames) {
        if (f.opcode === 0x8) {
          closeWithCode(1000);
          return;
        }
        if (f.opcode === 0x9) {
          socket.write(encodeWsFrame(f.payload, 0xa));
          continue;
        }
        if (f.opcode === 0xa) continue;
        try {
          const text = consumeDataFrame(client, f);
          if (text !== null) handleTextMessage(client, text);
        } catch (err) {
          closeWithCode(/** @type {any} */ (err)?.wsCloseCode || 1002);
          return;
        }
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
  const sessionToken = process.env.STUDIO_BRIDGE_TOKEN || '';
  const bridge = createStudioBridgeServer({ host, port, sessionToken });
  const readyFifo = process.env.STUDIO_READY_FIFO || '';
  const notifyReady = (line) => {
    if (!readyFifo) return;
    try {
      fs.writeFileSync(readyFifo, `${line}\n`);
    } catch {
      /* reader closed */
    }
  };
  bridge
    .start()
    .then((info) => {
      console.log(
        `[studio-bridge] Listening on ws://${info.host}:${info.port} (health: http://${info.host}:${info.port}/health, cache: ${STUDIO_CACHE_REL_DIR})`
      );
      notifyReady(`OK:${info.port}`);
    })
    .catch((err) => {
      const msg = err?.code || err?.message || String(err);
      console.error('[studio-bridge] Failed to start:', err?.message || err);
      notifyReady(`ERR:${msg}`);
      process.exit(1);
    });
  const shutdown = () => bridge.stop().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
