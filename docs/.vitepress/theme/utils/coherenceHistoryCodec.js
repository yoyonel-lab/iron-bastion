/**
 * Compact gzipped binary container (`IBCG` v1) for multi-tag topological coherence history
 * (`docs/public/data/coherence-history.bin`). Mirrors `benchmarksHistoryCodec.js` (`IBBH` v1):
 * Magic 'IBCG' LE (0x47434249), version 1, 12-byte header + IEEE-802.3 CRC32 + UTF-8 JSON.
 *
 * Layout (little-endian, gzipped on disk):
 *   [0..11]  12-byte header:
 *     0..3   Magic 'IBCG' (0x47434249)
 *     4      version (Uint8 = 1)
 *     5..7   reserved (0)
 *     8..11  payloadCrc32 (Uint32 LE over [12..end])
 *   [12..end] UTF-8 minified JSON payload
 */

export const IBCG_MAGIC = 0x47434249; // 'IBCG' LE
export const IBCG_VERSION = 1;
export const IBCG_HEADER_BYTES = 12;
export const IBCG_MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024;

const _enc = new TextEncoder();
const _dec = new TextDecoder('utf-8', { fatal: true });

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function toU8(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Expected ArrayBuffer or TypedArray');
}

function isGzip(u8) {
  return u8.byteLength >= 2 && u8[0] === 0x1f && u8[1] === 0x8b;
}

async function gunzipWeb(u8, maxBytes) {
  if (!isGzip(u8)) return u8;
  const ds = new globalThis.DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const writeP = writer
    .write(u8)
    .then(() => writer.close())
    .catch(() => {});
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`IBCG payload exceeds safety limit (${maxBytes} bytes)`);
    }
    chunks.push(value);
  }
  await writeP;
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], pos);
    pos += chunks[i].byteLength;
  }
  return out;
}

/** Encodes a coherence-history object into uncompressed binary `IBCG` v1 bytes. */
export function encodeCoherenceHistoryBinary(history) {
  const payload = _enc.encode(JSON.stringify(history));
  const out = new Uint8Array(IBCG_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  out.set(payload, IBCG_HEADER_BYTES);
  const checksum = crc32(out, IBCG_HEADER_BYTES, out.byteLength);
  view.setUint32(0, IBCG_MAGIC, true);
  view.setUint8(4, IBCG_VERSION);
  view.setUint8(5, 0);
  view.setUint16(6, 0, true);
  view.setUint32(8, checksum, true);
  return out;
}

/** Decodes uncompressed `IBCG` v1 binary bytes back into the coherence-history object. */
export function decodeCoherenceHistoryBinary(input) {
  const bytes = toU8(input);
  if (bytes.byteLength < IBCG_HEADER_BYTES) throw new Error('IBCG payload truncated');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== IBCG_MAGIC) throw new Error('Invalid IBCG magic');
  const ver = view.getUint8(4);
  if (ver !== IBCG_VERSION) throw new Error(`Unsupported IBCG version: ${ver}`);
  const expectedCrc = view.getUint32(8, true);
  if (crc32(bytes, IBCG_HEADER_BYTES, bytes.byteLength) !== expectedCrc) {
    throw new Error('IBCG CRC32 mismatch');
  }
  return JSON.parse(_dec.decode(bytes.subarray(IBCG_HEADER_BYTES)));
}

/** Auto-decompresses (gzip or raw) and decodes `IBCG` binary bytes asynchronously (browser + Node). */
export async function decompressCoherenceHistoryBinary(input, { maxBytes = IBCG_MAX_DECOMPRESSED_BYTES } = {}) {
  const raw = await gunzipWeb(toU8(input), maxBytes);
  return decodeCoherenceHistoryBinary(raw);
}

/** Expands a compact indexed snapshot from `IBCG` history into standard graph objects. */
export function expandCoherenceSnapshot(history, index) {
  const snap = history?.snapshots?.[index];
  if (!snap) return null;
  const { modules, layers, paradigms, statuses, channels } = history;
  const s = snap.s;
  const ax = s.ax || [0, 0, 0, 0, 0, 0];
  const nodes = snap.nodes.map((t) => ({
    id: modules[t[0]],
    layer: layers[t[1]] || 'app',
    paradigm: paradigms[t[2]] || 'pure-math-spec',
    loc: t[3],
    inDeg: t[4],
    outDeg: t[5],
    deg: t[4] + t[5],
    effectiveDeg: t[6],
    isCoreLeaf: t[7] === 1,
  }));
  const edges = snap.edges.map((t) => ({
    from: modules[t[0]],
    to: modules[t[1]],
    status: statuses[t[2]] || 'dag-ok',
  }));
  const implicitEdges = (snap.imp || []).map((t) => ({
    from: modules[t[0]],
    to: modules[t[1]],
    channel: channels[t[2]] || 'outbox',
    count: t[3] || 1,
  }));
  const sccs = (snap.sccs || []).map((grp) => grp.map((idx) => modules[idx]));
  return {
    tag: snap.tag,
    commit: snap.commit,
    date: snap.date,
    summary: {
      nodeCount: s.n,
      totalLoc: s.loc,
      edgeCount: s.e,
      implicitEdgeCount: s.ie,
      sccCount: s.scc,
      violationCount: s.v,
      bidirLayerPairCount: s.bi,
      tangleCount: s.tg,
      cStruct: s.c,
      walkCost: s.wc,
      axes: {
        S_tangle: ax[0],
        S_walk: ax[1],
        S_acyclic: ax[2],
        S_mass: ax[3],
        S_boundary: ax[4],
        S_cohesion: ax[5],
      },
    },
    sccs,
    nodes,
    edges,
    implicitEdges,
  };
}
