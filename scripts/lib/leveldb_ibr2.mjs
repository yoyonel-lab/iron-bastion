import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { LAST_REPLAY_STORAGE_KEY, decodeReplayBinary, isGzipBytes } from '../../src/core/replayFormat.js';

const MAX_SNAPPY_OUT = 32 * 1024 * 1024;
const WAL_BLOCK_SIZE = 32768;
const WAL_HEADER_SIZE = 7;

function readVarint(buf, start) {
  let v = 0;
  let shift = 0;
  let pos = start;
  while (pos < buf.length && shift < 35) {
    const b = buf[pos++];
    v |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { v: v >>> 0, pos };
    shift += 7;
  }
  return null;
}

function readSnappyLiteralLen(src, tag, pos) {
  let len = (tag >>> 2) + 1;
  if (len <= 60) return { len, pos };
  const extra = len - 60;
  if (pos + extra > src.length) return null;
  len = 0;
  for (let i = 0; i < extra; i++) len = (len | (src[pos + i] << (i * 8))) >>> 0;
  len += 1;
  if (len <= 0 || len > MAX_SNAPPY_OUT) return null;
  return { len, pos: pos + extra };
}

function readSnappyCopy(src, tag, pos) {
  const type = tag & 3;
  if (type === 1) {
    if (pos >= src.length) return null;
    return { len: ((tag >>> 2) & 7) + 4, offset: ((tag & 0xe0) << 3) | src[pos], pos: pos + 1 };
  }
  if (type === 2) {
    if (pos + 2 > src.length) return null;
    return { len: (tag >>> 2) + 1, offset: src[pos] | (src[pos + 1] << 8), pos: pos + 2 };
  }
  if (pos + 4 > src.length) return null;
  const off = (src[pos] | (src[pos + 1] << 8) | (src[pos + 2] << 16) | (src[pos + 3] << 24)) >>> 0;
  return { len: (tag >>> 2) + 1, offset: off, pos: pos + 4 };
}

function applySnappyToken(src, out, state) {
  const tag = src[state.pos++];
  if ((tag & 3) === 0) {
    const lit = readSnappyLiteralLen(src, tag, state.pos);
    if (!lit || lit.pos + lit.len > src.length || state.op + lit.len > out.length) return false;
    out.set(src.subarray(lit.pos, lit.pos + lit.len), state.op);
    state.pos = lit.pos + lit.len;
    state.op += lit.len;
    return true;
  }
  const copy = readSnappyCopy(src, tag, state.pos);
  if (!copy || copy.offset === 0 || copy.offset > state.op || state.op + copy.len > out.length) return false;
  for (let i = 0; i < copy.len; i++) out[state.op + i] = out[state.op - copy.offset + i];
  state.pos = copy.pos;
  state.op += copy.len;
  return true;
}

/** Pure JS Snappy block decompressor for read-only Chromium LevelDB SSTables. */
export function uncompressSnappyBlock(src) {
  const header = readVarint(src, 0);
  if (!header || header.v === 0 || header.v > MAX_SNAPPY_OUT) return null;
  const out = new Uint8Array(header.v);
  const state = { pos: header.pos, op: 0 };

  while (state.pos < src.length && state.op < out.length) {
    if (!applySnappyToken(src, out, state)) return null;
  }
  return state.op === out.length ? out : null;
}

function readSstableBlock(buf, off, size) {
  if (off + size + 5 > buf.length) return null;
  const compressionType = buf[off + size];
  const raw = buf.subarray(off, off + size);
  if (compressionType === 0) return raw;
  if (compressionType === 1) return uncompressSnappyBlock(raw);
  return null;
}

function readIndexHandle(buf) {
  if (buf.length < 48) return null;
  const footer = buf.subarray(buf.length - 48);
  const metaOff = readVarint(footer, 0);
  const metaSize = metaOff && readVarint(footer, metaOff.pos);
  const idxOff = metaSize && readVarint(footer, metaSize.pos);
  const idxSize = idxOff && readVarint(footer, idxOff.pos);
  return idxSize ? { off: idxOff.v, size: idxSize.v } : null;
}

function parseNextIndexEntry(idxBlock, p) {
  const shared = readVarint(idxBlock, p);
  const nonShared = shared && readVarint(idxBlock, shared.pos);
  const valLen = nonShared && readVarint(idxBlock, nonShared.pos);
  if (!valLen) return null;
  const valStart = valLen.pos + nonShared.v;
  const valSlice = idxBlock.subarray(valStart, valStart + valLen.v);
  const bOff = readVarint(valSlice, 0);
  const bSize = bOff && readVarint(valSlice, bOff.pos);
  return { nextPos: valStart + valLen.v, handle: bSize ? { off: bOff.v, size: bSize.v } : null };
}

/** Extracts uncompressed data blocks from a LevelDB `.ldb` SSTable buffer. */
export function extractLdbBlocks(buf) {
  const idxHandle = readIndexHandle(buf);
  if (!idxHandle) return [];
  const idxBlock = readSstableBlock(buf, idxHandle.off, idxHandle.size);
  if (!idxBlock || idxBlock.length < 4) return [];
  const view = new DataView(idxBlock.buffer, idxBlock.byteOffset, idxBlock.byteLength);
  const numRestarts = view.getUint32(idxBlock.length - 4, true);
  const limit = idxBlock.length - 4 - numRestarts * 4;
  const blocks = [];
  let p = 0;

  while (p < limit) {
    const entry = parseNextIndexEntry(idxBlock, p);
    if (!entry) break;
    p = entry.nextPos;
    const blk = entry.handle ? readSstableBlock(buf, entry.handle.off, entry.handle.size) : null;
    if (blk) blocks.push(blk);
  }
  return blocks;
}

/** Reassembles fragmented 32 KiB LevelDB WAL `.log` records into contiguous payloads. */
export function extractWalRecords(buf) {
  const records = [];
  let frags = [];
  let blockStart = 0;

  while (blockStart < buf.length) {
    const blockEnd = Math.min(buf.length, blockStart + WAL_BLOCK_SIZE);
    let p = blockStart;
    while (p + WAL_HEADER_SIZE <= blockEnd) {
      const len = buf[p + 4] | (buf[p + 5] << 8);
      const type = buf[p + 6];
      if (type === 0 || p + WAL_HEADER_SIZE + len > blockEnd) break;
      const slice = buf.subarray(p + WAL_HEADER_SIZE, p + WAL_HEADER_SIZE + len);
      p += WAL_HEADER_SIZE + len;
      if (type === 1) {
        records.push(slice);
        frags = [];
      } else if (type === 2) {
        frags = [slice];
      } else if (type === 3 && frags.length > 0) {
        frags.push(slice);
      } else if (type === 4 && frags.length > 0) {
        frags.push(slice);
        records.push(Buffer.concat(frags));
        frags = [];
      }
    }
    blockStart += WAL_BLOCK_SIZE;
  }
  return records;
}

/** Ensures raw uncompressed IBR2 bytes (auto-gunzipping RFC 1952 gzip payloads). */
export function unpackIbr2Bytes(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const raw = isGzipBytes(bytes) ? gunzipSync(bytes) : bytes;
  const decoded = decodeReplayBinary(raw);
  return { raw: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), decoded, wasGzip: isGzipBytes(bytes) };
}

/** Extracts all valid `iron_bastion_last_replay_ibr2` base64 candidates from a binary chunk. */
export function scanBufferForIbr2(chunk, keyName = LAST_REPLAY_STORAGE_KEY) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  const keyBuf = Buffer.from(keyName, 'utf8');
  const hits = [];
  let from = 0;

  while (from < buf.length) {
    const idx = buf.indexOf(keyBuf, from);
    if (idx < 0) break;
    from = idx + keyBuf.length;
    const windowStr = buf.subarray(from, Math.min(buf.length, from + 262144)).toString('latin1');
    const m = windowStr.match(/(?:H4sI|SUJSMg)[A-Za-z0-9+/]+={0,2}/);
    if (!m) continue;
    try {
      const packed = Buffer.from(m[0], 'base64');
      const unpacked = unpackIbr2Bytes(packed);
      hits.push({ ...unpacked, packedBytes: packed.byteLength });
    } catch {
      // Ignore partial or overwritten historical fragments.
    }
  }
  return hits;
}

/** Lists Chromium/Brave/Edge Local Storage `leveldb` directories across user profiles. */
export function discoverBrowserLevelDbDirs(homeDir = os.homedir()) {
  const browserRoots = [
    path.join(homeDir, '.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser'),
    path.join(homeDir, '.config/BraveSoftware/Brave-Browser'),
    path.join(homeDir, '.config/google-chrome'),
    path.join(homeDir, '.config/chromium'),
    path.join(homeDir, '.config/microsoft-edge'),
    path.join(homeDir, 'Library/Application Support/BraveSoftware/Brave-Browser'),
    path.join(homeDir, 'Library/Application Support/Google/Chrome'),
  ];
  const dirs = [];
  for (const root of browserRoots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name !== 'Default' && !entry.name.startsWith('Profile ')) continue;
      const ldbDir = path.join(root, entry.name, 'Local Storage', 'leveldb');
      if (fs.existsSync(ldbDir)) dirs.push(ldbDir);
    }
  }
  return dirs;
}

function compareCandidatesNewestFirst(a, b) {
  const ta = Date.parse(a.decoded.meta?.recordedAt || '') || 0;
  const tb = Date.parse(b.decoded.meta?.recordedAt || '') || 0;
  if (tb !== ta) return tb - ta;
  if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
  return b.decoded.totalTicks - a.decoded.totalTicks;
}

function collectFileReplayCandidates(fullPath, isLdb, out) {
  const stat = fs.statSync(fullPath);
  const rawFile = fs.readFileSync(fullPath);
  const chunks = isLdb ? extractLdbBlocks(rawFile) : extractWalRecords(rawFile);
  for (const chunk of chunks) {
    for (const hit of scanBufferForIbr2(chunk)) {
      out.push({ ...hit, source: 'browser-leveldb', sourcePath: fullPath, mtimeMs: stat.mtimeMs });
    }
  }
}

function collectDirReplayCandidates(dir, out) {
  if (!fs.existsSync(dir)) return;
  for (const file of fs.readdirSync(dir)) {
    const isLdb = file.endsWith('.ldb');
    if (!isLdb && !file.endsWith('.log')) continue;
    collectFileReplayCandidates(path.join(dir, file), isLdb, out);
  }
}

/** Finds the newest valid `IBR2` replay across browser LevelDB directories (read-only). */
export function findLatestBrowserReplay(levelDbDirs = discoverBrowserLevelDbDirs()) {
  const candidates = [];
  for (const dir of levelDbDirs) collectDirReplayCandidates(dir, candidates);
  candidates.sort(compareCandidatesNewestFirst);
  return candidates[0] || null;
}

/** Finds the most recently modified `iron-bastion-*.ibr2` file in a Downloads directory. */
export function findLatestDownloadedReplay(downloadsDir = path.join(os.homedir(), 'Downloads')) {
  if (!fs.existsSync(downloadsDir)) return null;
  const files = fs
    .readdirSync(downloadsDir)
    .filter((f) => f.endsWith('.ibr2'))
    .map((f) => {
      const fullPath = path.join(downloadsDir, f);
      return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const entry of files) {
    try {
      const packed = fs.readFileSync(entry.fullPath);
      const unpacked = unpackIbr2Bytes(packed);
      return {
        ...unpacked,
        packedBytes: packed.byteLength,
        source: 'downloads',
        sourcePath: entry.fullPath,
        mtimeMs: entry.mtimeMs,
      };
    } catch {
      // Skip unreadable or non-IBR2 files.
    }
  }
  return null;
}
