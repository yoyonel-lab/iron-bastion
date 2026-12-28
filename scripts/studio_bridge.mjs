#!/usr/bin/env node
// @ts-check
/**
 * Iron Bastion — Local Studio Live-Sync Bridge (WebSocket RFC 6455 + HTTP health/state).
 * Zero external npm dependencies. Uses `.cache/studio/` in repo root (NEVER `/tmp`, Flatpak-safe).
 */
import { execFileSync, spawn } from 'node:child_process';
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
  STUDIO_LEVEL_PATCH_HEAVY_BYTES,
  STUDIO_LEVEL_PATCH_HEAVY_MAX_PER_SEC,
  STUDIO_LEVEL_PATCH_MAX_BYTES,
  STUDIO_MSG_TYPE,
  STUDIO_ROLE,
  createStudioMessage,
  isAllowedStudioEntityId,
  validateMaterialPatchPayload,
  validateOpenEntityPayload,
  validateStudioMeshReloadUrl,
  validateStudioMessage,
} from '../src/core/studioContracts.js';
import { validateLevelPatchPayload } from '../src/core/levelSchema.js';
import { validateBiomePatchPayload } from '../src/core/studioBiomePatch.js';
import {
  validateFxFxaaSplitPayload,
  validateFxPatchPayload,
  validateFxResetPayload,
  validateFxTimeScalePayload,
  validateFxTriggerPayload,
} from '../src/core/studioVfxPatch.js';
import { validateUiPatchPayload } from '../src/core/uiSchema.js';
import {
  CINEMATIC_SCRUB_LIGHT_MAX_BYTES,
  CINEMATIC_SCRUB_MAX_BYTES,
  validateCinematicScrubPayload,
} from '../src/core/cinematicSchema.js';
import { createStudioUiHttpHandler } from './lib/studio_bridge_ui.mjs';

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

const MAX_OPEN_BLEND_BODY_BYTES = 4096;
const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

function isLoopbackRemote(req) {
  const addr = String(req?.socket?.remoteAddress || '').trim();
  return LOOPBACK_ADDRS.has(addr);
}

function loadCustomPropsAllowlist(repoRoot) {
  const p = path.join(repoRoot, 'assets/studio/entities/custom_props.json');
  if (!fs.existsSync(p)) return [];
  try {
    const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(doc?.props) ? doc.props : [];
  } catch {
    return [];
  }
}

function resolveConfinedBlendPath(repoRoot, blendRelPath) {
  const blendRoot = path.resolve(repoRoot, 'assets-src/blender');
  const absPath = path.resolve(repoRoot, blendRelPath);
  if (!absPath.startsWith(blendRoot + path.sep) || !absPath.endsWith('.blend')) return null;
  let stat;
  try {
    stat = fs.lstatSync(absPath);
  } catch {
    return null;
  }
  return stat.isFile() && !stat.isSymbolicLink() ? absPath : null;
}

function resolveBlenderLauncher() {
  try {
    execFileSync('which', ['blender'], { stdio: 'ignore' });
    return { cmd: 'blender', prefixArgs: [], isFlatpak: false };
  } catch {
    return { cmd: 'flatpak', prefixArgs: ['run', 'org.blender.Blender'], isFlatpak: true };
  }
}

function defaultSpawnBlender({ absBlendPath, entityId, repoRoot, host, port, token }) {
  const launcher = resolveBlenderLauncher();
  const bootPy = path.join(repoRoot, 'scripts/blender/studio_boot.py');
  const args = [...launcher.prefixArgs, absBlendPath, '--python', bootPy];
  const child = spawn(launcher.cmd, args, {
    cwd: repoRoot,
    detached: false,
    stdio: 'ignore',
    env: {
      ...process.env,
      IB_ROOT: repoRoot,
      IRON_BASTION_REPO_ROOT: repoRoot,
      IB_STUDIO_AUTO_CONNECT: '1',
      IB_STUDIO_WORKBENCH: '1',
      IB_STUDIO_HOST: host,
      IB_STUDIO_PORT: String(port),
      IB_STUDIO_TOKEN: token,
      IB_STUDIO_ENTITY: entityId,
    },
  });
  child.on('error', (err) => {
    console.warn('[studio-bridge] Failed to spawn Blender:', err?.message || err);
  });
  child.unref?.();
  return { pid: child.pid ?? null, isFlatpak: launcher.isFlatpak, child };
}

function readBoundedJsonBody(req, maxBytes = MAX_OPEN_BLEND_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(Object.assign(new Error('body_too_large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks, total).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('invalid_json'), { status: 400 }));
      }
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error('read_error'), { status: 400 }));
    });
  });
}

/** Opens a live asset safely without following symlinks (`O_NOFOLLOW`), enforces regular file & size cap, and streams. */
function serveLiveAsset(req, res, liveDir, urlPath, corsHeaders) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'GET, HEAD', ...corsHeaders });
    res.end(JSON.stringify({ error: 'method_not_allowed' }));
    return;
  }
  const name = path.basename(urlPath.slice('/live/'.length));
  if (!/^[a-zA-Z0-9._-]+\.(?:glb|json|png)$/.test(name)) {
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
  const ctype = name.endsWith('.glb')
    ? 'model/gltf-binary'
    : name.endsWith('.png')
      ? 'image/png'
      : 'application/json';
  res.writeHead(200, {
    'Content-Type': ctype,
    'Content-Length': String(stat.size),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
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
  heavyLevelPatchMaxPerSec = STUDIO_LEVEL_PATCH_HEAVY_MAX_PER_SEC,
  invalidFrameMaxPerSec = 20,
  spawnBlender = defaultSpawnBlender,
} = {}) {
  const cacheDir = path.join(repoRoot, STUDIO_CACHE_REL_DIR);
  const liveDir = path.join(cacheDir, 'live');
  fs.mkdirSync(liveDir, { recursive: true });
  const requiredToken = typeof sessionToken === 'string' ? sessionToken.trim() : '';
  if (!requiredToken && !LOOPBACK_HOSTS.has(String(host).trim().toLowerCase())) {
    throw new Error(`session_token_required_for_non_loopback_host:${host}`);
  }

  const clients = new Set();
  const spawnedChildren = new Set();
  let spawnedFlatpak = false;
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

  const allowRateBucket = (client, bucketKey, maxPerSec, now) => {
    if (!client[bucketKey]) client[bucketKey] = [];
    const arr = client[bucketKey];
    while (arr.length > 0 && now - arr[0] >= 1000) arr.shift();
    if (arr.length >= maxPerSec) return false;
    arr.push(now);
    return true;
  };

  const validateLevelPatchMsg = (client, msg, rawBytes = 0) => {
    const trusted = msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI;
    if (!trusted) return { ok: false, error: 'untrusted_role' };
    const now = Date.now();
    const maxPerSec = Number.isFinite(Number(levelPatchMaxPerSec)) ? Number(levelPatchMaxPerSec) : 25;
    if (!allowRateBucket(client, 'levelPatchTimes', maxPerSec, now)) {
      return { ok: false, error: 'level_patch_rate_limited' };
    }
    const payloadBytes = rawBytes > 0 ? rawBytes : Buffer.byteLength(JSON.stringify(msg.payload ?? null), 'utf8');
    if (payloadBytes > STUDIO_LEVEL_PATCH_MAX_BYTES) return { ok: false, error: 'level_patch_too_large' };
    const p = msg.payload && typeof msg.payload === 'object' ? msg.payload : null;
    const isHeavy =
      payloadBytes > STUDIO_LEVEL_PATCH_HEAVY_BYTES ||
      Boolean(p && (p.action === 'replace' || p.corridorSpline !== undefined || p.segments !== undefined));
    if (isHeavy) {
      const heavyMax = Number.isFinite(Number(heavyLevelPatchMaxPerSec))
        ? Number(heavyLevelPatchMaxPerSec)
        : STUDIO_LEVEL_PATCH_HEAVY_MAX_PER_SEC;
      if (!allowRateBucket(client, 'heavyLevelPatchTimes', heavyMax, now)) {
        return { ok: false, error: 'level_patch_heavy_rate_limited' };
      }
    }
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

  const validateBiomePatchMsg = (client, msg) => {
    const trusted = msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI;
    if (!trusted) return { ok: false, error: 'untrusted_role' };
    const now = Date.now();
    if (!client.biomePatchTimes) client.biomePatchTimes = [];
    while (client.biomePatchTimes.length > 0 && now - client.biomePatchTimes[0] >= 1000)
      client.biomePatchTimes.shift();
    if (client.biomePatchTimes.length >= 60) return { ok: false, error: 'biome_patch_rate_limited' };
    client.biomePatchTimes.push(now);
    if (msg.payload?.patch?.water?.landWaterLut !== undefined) {
      if (!client.biomeLutTimes) client.biomeLutTimes = [];
      while (client.biomeLutTimes.length > 0 && now - client.biomeLutTimes[0] >= 1000)
        client.biomeLutTimes.shift();
      if (client.biomeLutTimes.length >= 4) return { ok: false, error: 'biome_lut_rate_limited' };
      client.biomeLutTimes.push(now);
    }
    return validateBiomePatchPayload(msg.payload);
  };

  const sendBridgeReject = (client, code, reason, id) => {
    sendJson(
      client,
      createStudioMessage(STUDIO_MSG_TYPE.ERROR, STUDIO_ROLE.BRIDGE, reason ? { code, reason } : { code }, id)
    );
    return true;
  };

  const makeRateValidator = (bucketKey, maxPerSec, errCode, validator) => (client, msg) => {
    const trusted = msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI;
    if (!trusted) return { ok: false, error: 'untrusted_role' };
    const now = Date.now();
    if (!client[bucketKey]) client[bucketKey] = [];
    const arr = client[bucketKey];
    while (arr.length > 0 && now - arr[0] >= 1000) arr.shift();
    if (arr.length >= maxPerSec) return { ok: false, error: errCode };
    arr.push(now);
    return validator(msg.payload);
  };

  const consumeRateBucket = (client, key, maxPerSec, now) => {
    if (!client[key]) client[key] = [];
    const arr = client[key];
    while (arr.length > 0 && now - arr[0] >= 1000) arr.shift();
    if (arr.length >= maxPerSec) return false;
    arr.push(now);
    return true;
  };

  const validateUiPatchMsg = (client, msg) => {
    const trusted =
      msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI || msg.role === STUDIO_ROLE.GAME;
    if (!trusted) return { ok: false, error: 'untrusted_role' };
    const scope = msg.payload?.scope;
    if (scope === 'hud_snapshot_ready') return { ok: false, error: 'bridge_only_scope' };
    if (scope === 'hud_snapshot_request' && msg.role === STUDIO_ROLE.GAME) {
      return { ok: false, error: 'untrusted_role' };
    }
    const now = Date.now();
    if (!consumeRateBucket(client, 'uiPatchTimes', 60, now)) return { ok: false, error: 'ui_patch_rate_limited' };
    if (scope === 'hud_snapshot_request' && !consumeRateBucket(client, 'uiSnapTimes', 6, now)) {
      return { ok: false, error: 'ui_snapshot_rate_limited' };
    }
    return validateUiPatchPayload(msg.payload);
  };

  const validateCinematicScrubMsg = (client, msg, rawBytes = 0) => {
    const trusted = msg.role === STUDIO_ROLE.BLENDER || msg.role === STUDIO_ROLE.CLI;
    if (!trusted) return { ok: false, error: 'untrusted_role' };
    const now = Date.now();
    const isPatch = msg.payload?.action === 'patch';
    if (isPatch) {
      if (!consumeRateBucket(client, 'cinePatchTimes', 10, now)) {
        return { ok: false, error: 'cinematic_patch_rate_limited' };
      }
    } else if (!consumeRateBucket(client, 'cineScrubTimes', 60, now)) {
      return { ok: false, error: 'cinematic_scrub_rate_limited' };
    }
    const payloadBytes = rawBytes > 0 ? rawBytes : Buffer.byteLength(JSON.stringify(msg.payload ?? null), 'utf8');
    const maxBytes = isPatch ? CINEMATIC_SCRUB_MAX_BYTES : CINEMATIC_SCRUB_LIGHT_MAX_BYTES;
    if (payloadBytes > maxBytes) return { ok: false, error: 'cinematic_scrub_too_large' };
    return validateCinematicScrubPayload(msg.payload);
  };

  const PATCH_VALIDATORS = {
    [STUDIO_MSG_TYPE.MATERIAL_PATCH]: [validateMaterialPatchMsg, 'material_patch_rejected', 'lastMaterialPatch'],
    [STUDIO_MSG_TYPE.LEVEL_PATCH]: [validateLevelPatchMsg, 'level_patch_rejected', 'lastLevelPatch'],
    [STUDIO_MSG_TYPE.BIOME_PATCH]: [validateBiomePatchMsg, 'biome_patch_rejected', 'lastBiomePatch'],
    [STUDIO_MSG_TYPE.CINEMATIC_SCRUB]: [
      validateCinematicScrubMsg,
      'cinematic_scrub_rejected',
      'lastCinematicScrub',
    ],
    [STUDIO_MSG_TYPE.UI_PATCH]: [validateUiPatchMsg, 'ui_patch_rejected', 'lastUiPatch'],
    [STUDIO_MSG_TYPE.FX_PATCH]: [
      makeRateValidator('fxPatchTimes', 60, 'fx_patch_rate_limited', validateFxPatchPayload),
      'fx_patch_rejected',
      'lastFxPatch',
    ],
    [STUDIO_MSG_TYPE.FX_RESET]: [
      makeRateValidator('fxResetTimes', 20, 'fx_reset_rate_limited', validateFxResetPayload),
      'fx_reset_rejected',
      'lastFxReset',
    ],
    [STUDIO_MSG_TYPE.FX_TRIGGER]: [
      makeRateValidator('fxTriggerTimes', 15, 'fx_trigger_rate_limited', validateFxTriggerPayload),
      'fx_trigger_rejected',
      'lastFxTrigger',
    ],
    [STUDIO_MSG_TYPE.FX_TIMESCALE]: [
      makeRateValidator('fxTimeScaleTimes', 30, 'fx_timescale_rate_limited', validateFxTimeScalePayload),
      'fx_timescale_rejected',
      'lastFxTimeScale',
    ],
    [STUDIO_MSG_TYPE.FX_FXAA_SPLIT]: [
      makeRateValidator('fxFxaaTimes', 30, 'fx_fxaa_rate_limited', validateFxFxaaSplitPayload),
      'fx_fxaa_rejected',
      'lastFxFxaaSplit',
    ],
  };

  const rejectPatchIfInvalid = (client, msg, rawBytes = 0) => {
    if (msg.type === STUDIO_MSG_TYPE.MESH_RELOAD && !isValidMeshReload(msg)) {
      return sendBridgeReject(client, 'mesh_reload_rejected', null, msg.id);
    }
    const spec = PATCH_VALIDATORS[msg.type];
    if (spec) {
      const [fn, code, stateKey] = spec;
      const check = fn(client, msg, rawBytes);
      if (!check.ok) return sendBridgeReject(client, code, check.error, msg.id);
      state[stateKey] = check.value;
      msg.payload = check.value;
      return false;
    }
    if (msg.type === STUDIO_MSG_TYPE.OPEN_ENTITY) {
      const trusted = msg.role === STUDIO_ROLE.CLI;
      const openCheck = trusted
        ? validateOpenEntityPayload(msg.payload, loadCustomPropsAllowlist(repoRoot))
        : { ok: false, value: null, error: 'open_entity_untrusted' };
      if (!openCheck.ok) {
        sendJson(
          client,
          createStudioMessage(
            STUDIO_MSG_TYPE.ERROR,
            STUDIO_ROLE.BRIDGE,
            { code: 'open_entity_rejected', reason: openCheck.error },
            msg.id
          )
        );
        return true;
      }
    }
    return false;
  };

  const rejectInvalidFrame = (client, code) => {
    const maxInvalid = Number.isFinite(Number(invalidFrameMaxPerSec)) ? Number(invalidFrameMaxPerSec) : 20;
    const allowed = allowRateBucket(client, 'invalidFrameTimes', maxInvalid, Date.now());
    sendJson(
      client,
      createStudioMessage(STUDIO_MSG_TYPE.ERROR, STUDIO_ROLE.BRIDGE, {
        code: allowed ? code : 'invalid_frame_rate_limited',
      })
    );
  };

  const handleTextMessage = (client, rawText) => {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      rejectInvalidFrame(client, 'invalid_json');
      return;
    }
    const check = validateStudioMessage(parsed);
    if (!check.ok) {
      rejectInvalidFrame(client, check.error);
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
    if (rejectPatchIfInvalid(client, msg, Buffer.byteLength(rawText, 'utf8'))) return;
    if (msg.type === STUDIO_MSG_TYPE.CAMERA_SYNC) state.lastCamera = msg.payload;
    if (msg.type === STUDIO_MSG_TYPE.STATE_SNAPSHOT) state.lastSnapshot = msg.payload;
    if (msg.type === STUDIO_MSG_TYPE.UI_PATCH && msg.payload?.scope === 'hud_snapshot_request') {
      if (!handleUiHttp.tryConsumeRenderQuota()) {
        sendBridgeReject(client, 'ui_patch_rejected', 'ui_render_rate_limited', msg.id);
        return;
      }
      handleUiHttp
        .renderAndPublishBackdrop({
          aspectPreset: msg.payload?.aspectPreset || '16:9',
        })
        .catch((err) => {
          console.warn('[studio-bridge] hud_snapshot_request render failed:', err?.message || err);
          sendJson(
            client,
            createStudioMessage(
              STUDIO_MSG_TYPE.ERROR,
              STUDIO_ROLE.BRIDGE,
              { code: 'ui_render_failed', reason: String(err?.message || 'render_failed') },
              msg.id
            )
          );
        });
      return;
    }
    broadcast(msg, client);
  };

  const handleOpenBlendHttp = (req, res) => {
    const origin = req.headers.origin;
    if (origin && !isAllowedWsOrigin(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden_origin' }));
      return;
    }
    const corsHeaders = origin
      ? {
          'Access-Control-Allow-Origin': String(origin),
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Studio-Token',
          Vary: 'Origin',
        }
      : {};
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST, OPTIONS', ...corsHeaders });
      res.end(JSON.stringify({ error: 'method_not_allowed' }));
      return;
    }
    if (!isLoopbackRemote(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json', ...corsHeaders });
      res.end(JSON.stringify({ error: 'loopback_only' }));
      return;
    }
    if (!requiredToken) {
      res.writeHead(403, { 'Content-Type': 'application/json', ...corsHeaders });
      res.end(JSON.stringify({ error: 'session_token_required' }));
      return;
    }
    const headerToken = String(req.headers['x-studio-token'] || '');
    readBoundedJsonBody(req)
      .then((body) => {
        const provided = headerToken || (typeof body?.token === 'string' ? body.token : '');
        if (!tokensMatch(requiredToken, provided)) {
          res.writeHead(401, { 'Content-Type': 'application/json', ...corsHeaders });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        const check = validateOpenEntityPayload(body, loadCustomPropsAllowlist(repoRoot));
        if (!check.ok || !check.value) {
          res.writeHead(400, { 'Content-Type': 'application/json', ...corsHeaders });
          res.end(JSON.stringify({ error: check.error || 'invalid_entity' }));
          return;
        }
        const { entityId, force, blendRelPath } = check.value;
        const absBlendPath = resolveConfinedBlendPath(repoRoot, blendRelPath);
        if (!absBlendPath) {
          res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
          res.end(JSON.stringify({ error: 'blend_file_not_found', entityId }));
          return;
        }
        const blenderClients = [...clients].filter(
          (c) => c.role === STUDIO_ROLE.BLENDER && c.authed && c.socket.writable
        );
        if (blenderClients.length > 0) {
          const msg = createStudioMessage(STUDIO_MSG_TYPE.OPEN_ENTITY, STUDIO_ROLE.BRIDGE, {
            entityId,
            force,
          });
          for (const bc of blenderClients) sendJson(bc, msg);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders });
          res.end(JSON.stringify({ ok: true, mode: 'ws_switch', entityId, blendRelPath }));
          return;
        }
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        const launched = customSpawnBlender({
          absBlendPath,
          entityId,
          repoRoot,
          host,
          port: actualPort,
          token: requiredToken,
        });
        if (launched?.child) {
          spawnedChildren.add(launched.child);
          launched.child.once?.('exit', () => spawnedChildren.delete(launched.child));
        }
        if (launched?.isFlatpak) spawnedFlatpak = true;
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders });
        res.end(
          JSON.stringify({
            ok: true,
            mode: 'spawn',
            entityId,
            blendRelPath,
            pid: launched?.pid ?? null,
          })
        );
      })
      .catch((err) => {
        const status = Number(err?.status) || 400;
        res.writeHead(status, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify({ error: err?.message || 'bad_request' }));
      });
  };

  const handleLiveAssetHttp = (req, res, rawUrl, urlPath) => {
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
  };

  const handleUiHttp = createStudioUiHttpHandler({
    repoRoot,
    cacheDir,
    liveDir,
    requiredToken,
    isAllowedOrigin: isAllowedWsOrigin,
    isLoopbackRemote,
    tokensMatch,
    broadcast,
  });

  const server = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const urlPath = rawUrl.split('?')[0];
    if (urlPath.startsWith('/studio/ui/') && handleUiHttp(req, res, rawUrl, urlPath)) return;
    if (urlPath === '/health') {
      const origin = req.headers.origin;
      const corsHeaders =
        origin && isAllowedWsOrigin(origin)
          ? { 'Access-Control-Allow-Origin': String(origin), Vary: 'Origin' }
          : {};
      const body = JSON.stringify({
        ok: true,
        host,
        port: server.address()?.port ?? port,
        cacheDir: STUDIO_CACHE_REL_DIR,
        peers: countRoles(clients),
        rxCount: state.rxCount,
        txCount: state.txCount,
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders });
      res.end(body);
      return;
    }
    if (urlPath === '/studio/open-blend') return handleOpenBlendHttp(req, res);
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
    if (urlPath.startsWith('/live/')) return handleLiveAssetHttp(req, res, rawUrl, urlPath);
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

    const cleanup = () => {
      if (!clients.delete(client)) return;
      if (client.role && client.role !== 'unknown' && clients.size > 0) {
        const leaveMsg = createStudioMessage(STUDIO_MSG_TYPE.ACK, STUDIO_ROLE.BRIDGE, {
          action: 'peer.leave',
          leftRole: client.role,
          peers: countRoles(clients),
        });
        const frame = encodeWsFrame(Buffer.from(JSON.stringify(leaveMsg), 'utf8'));
        for (const peer of clients) {
          if (peer.socket.writable) peer.socket.write(frame);
        }
      }
    };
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

  let customSpawnBlender = spawnBlender;
  return {
    server,
    cacheDir,
    setSpawnBlenderFn: (fn) => {
      customSpawnBlender = fn;
    },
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
        Promise.resolve(handleUiHttp.dispose?.())
          .catch(() => {})
          .finally(() => {
            for (const c of clients) c.socket.destroy();
            clients.clear();
            for (const child of spawnedChildren) {
              try {
                child.kill?.('SIGTERM');
              } catch {
                /* ignore */
              }
            }
            spawnedChildren.clear();
            if (spawnedFlatpak) {
              spawnedFlatpak = false;
              try {
                execFileSync('flatpak', ['kill', 'org.blender.Blender'], { stdio: 'ignore' });
              } catch {
                /* ignore */
              }
            }
            server.close(() => resolve());
          });
      }),
    getStats: () => ({ peers: countRoles(clients), rxCount: state.rxCount, txCount: state.txCount }),
  };
}

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCliEntry) {
  const host = process.env.STUDIO_BRIDGE_HOST || STUDIO_DEFAULT_HOST;
  const port = Number.parseInt(process.env.STUDIO_BRIDGE_PORT || String(STUDIO_DEFAULT_PORT), 10);
  const sessionToken = process.env.STUDIO_BRIDGE_TOKEN || '';
  const readyFifo = process.env.STUDIO_READY_FIFO || '';
  const notifyReady = (line) => {
    if (!readyFifo) return;
    try {
      fs.writeFileSync(readyFifo, `${line}\n`);
    } catch {
      /* reader closed */
    }
  };
  if (!sessionToken.trim() && process.env.STUDIO_BRIDGE_ALLOW_UNAUTH !== '1') {
    console.error(
      '[studio-bridge] Refusing to start without STUDIO_BRIDGE_TOKEN (set STUDIO_BRIDGE_ALLOW_UNAUTH=1 to override on loopback).'
    );
    notifyReady('ERR:session_token_required');
    process.exit(1);
  }
  const bridge = createStudioBridgeServer({ host, port, sessionToken });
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
