import { GI_GRID_SPEC, GI_HIGH_CONFIG, float32ToHalf, wrapPeriodicZ } from './giProbeBaker.js';
import { GI_ZLUT_SIZE, buildIdentityZLayout } from './giProbeAdaptive.js';

export const GI_BINARY_MAGIC = 0x49424749; // "IBGI"
export const GI_BINARY_VERSION = 2;
export const GI_HEADER_BYTES = 28;
export const GI_ENTRY_HEADER_BYTES = 28;

/**
 * Canonical 7 GI probe volumes covering every navigable corridor, waterfall basin,
 * and boss arena across Sectors 01, 02, and 03 (IBGI v2: RGBA16F + R16F 1D Z-LUT + Z-centers + 3D offsets).
 */
export const CANONICAL_GI_VOLUME_SPECS = Object.freeze([
  Object.freeze({ level: 1, periodic: true, waterY: 0, label: 'S1 Ocean Corridor' }),
  Object.freeze({ level: 1, periodic: false, waterY: 0, label: 'S1 Iron Bastion Boss' }),
  Object.freeze({ level: 2, periodic: true, waterY: 0, label: 'S2 Red Canyon Corridor' }),
  Object.freeze({ level: 2, periodic: false, waterY: 0, label: 'S2 Canyon Goliath Boss' }),
  Object.freeze({ level: 3, periodic: true, waterY: 14, label: 'S3 Amazon Upper Plateau' }),
  Object.freeze({ level: 3, periodic: true, waterY: 0, label: 'S3 Amazon Lower Basin' }),
  Object.freeze({ level: 3, periodic: false, waterY: 0, label: 'S3 Mecha-Boa Boss' }),
]);

/** Canonical string key matching `giProbes.js` active volume lookup. */
export function makeGiVolumeKey(level, periodic, waterY) {
  return `${level}:${periodic ? 1 : 0}:${waterY}`;
}

/** Exact IEEE-754 binary16 (Uint16) -> binary32 (Number) decoder. */
export function halfToFloat32(h) {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * Math.pow(2, -14) * (m / 1024);
  if (e === 31) return m ? NaN : s * Infinity;
  return s * Math.pow(2, e - 15) * (1 + m / 1024);
}

/** Decodes a full `Uint16Array` Float16 buffer into a `Float32Array`. */
export function decodeHalfVolumeToFloat32(halfData, outFloat = null) {
  const f32 = outFloat || new Float32Array(halfData.length);
  for (let i = 0; i < halfData.length; i++) {
    f32[i] = halfToFloat32(halfData[i]);
  }
  return f32;
}

function fnv1aPushU32(hash, val) {
  let h = hash >>> 0;
  h = Math.imul(h ^ (val & 0xff), 0x01000193) >>> 0;
  h = Math.imul(h ^ ((val >>> 8) & 0xff), 0x01000193) >>> 0;
  h = Math.imul(h ^ ((val >>> 16) & 0xff), 0x01000193) >>> 0;
  h = Math.imul(h ^ ((val >>> 24) & 0xff), 0x01000193) >>> 0;
  return h;
}

function fnv1aPushStr(hash, str) {
  let h = hash >>> 0;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ (str.charCodeAt(i) & 0xff), 0x01000193) >>> 0;
  }
  return h;
}

function fnv1aPushQ(hash, num) {
  const q = Math.round((Number.isFinite(num) ? num : 0) * 100);
  return fnv1aPushU32(hash, q | 0);
}

/**
 * Computes a deterministic 32-bit FNV-1a anti-drift fingerprint across the canonical
 * S1/S2/S3 initial scenery slot descriptors, `GI_GRID_SPEC`, and offline baker config.
 */
export function computeGiSceneryHash(sectorSlotsByLevel, bakerConfig = GI_HIGH_CONFIG) {
  let h = 0x811c9dc5;
  h = fnv1aPushU32(h, GI_BINARY_VERSION);
  h = fnv1aPushU32(h, GI_GRID_SPEC.nx);
  h = fnv1aPushU32(h, GI_GRID_SPEC.ny);
  h = fnv1aPushU32(h, GI_GRID_SPEC.nz);
  h = fnv1aPushU32(h, GI_GRID_SPEC.faces);
  h = fnv1aPushU32(h, GI_ZLUT_SIZE);
  h = fnv1aPushQ(h, GI_GRID_SPEC.minX);
  h = fnv1aPushQ(h, GI_GRID_SPEC.maxX);
  h = fnv1aPushQ(h, GI_GRID_SPEC.corridorMinZ);
  h = fnv1aPushQ(h, GI_GRID_SPEC.corridorSpanZ);
  h = fnv1aPushQ(h, GI_GRID_SPEC.arenaMinZ);
  h = fnv1aPushQ(h, GI_GRID_SPEC.arenaSpanZ);
  h = fnv1aPushU32(h, bakerConfig.raysPerFace || GI_HIGH_CONFIG.raysPerFace);
  h = fnv1aPushU32(h, bakerConfig.bounces || GI_HIGH_CONFIG.bounces);

  for (const level of [1, 2, 3]) {
    const slots = sectorSlotsByLevel?.[level] || [];
    h = fnv1aPushU32(h, level);
    h = fnv1aPushU32(h, slots.length);
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s || s.kind === 'waterfall') continue;
      h = fnv1aPushStr(h, String(s.kind || ''));
      h = fnv1aPushQ(h, s.x);
      h = fnv1aPushQ(h, s.y);
      h = fnv1aPushQ(h, wrapPeriodicZ(s.z));
      h = fnv1aPushQ(h, s.scale ?? 1);
      h = fnv1aPushQ(h, s.height ?? 0);
      h = fnv1aPushQ(h, s.radius ?? 0);
    }
  }
  return h >>> 0;
}

function getEntryBlockSizes() {
  const { nx, ny, nz, faces } = GI_GRID_SPEC;
  const volBytes = nz * nx * ny * faces * 4 * 2; // 18 432 B (RGBA16F)
  const lutBytes = GI_ZLUT_SIZE * 2; // 512 B (R16F 1D Z-LUT)
  const centersBytes = nz * 4; // 128 B (Float32 exact Z slice centers)
  const offsetsBytes = nx * ny * nz * 3; // 1 152 B (Int8 quantized 3D relocation offsets)
  return {
    volBytes,
    lutBytes,
    centersBytes,
    offsetsBytes,
    total: volBytes + lutBytes + centersBytes + offsetsBytes,
  };
}

/**
 * Encodes an array of baked GI volume results into a single compact little-endian
 * `IBGI` v2 binary buffer (`Uint8Array`) ready to save as `assets/gi/probes.v2.bin`.
 */
export function encodeGiProbeBundle({
  sceneryHash = 0,
  raysPerFace = GI_HIGH_CONFIG.raysPerFace,
  bounces = GI_HIGH_CONFIG.bounces,
  entries = [],
}) {
  const { nx, ny, nz, faces } = GI_GRID_SPEC;
  const sz = getEntryBlockSizes();
  const dirBytes = entries.length * GI_ENTRY_HEADER_BYTES;
  const payloadStart = GI_HEADER_BYTES + dirBytes;
  const totalBytes = payloadStart + entries.length * sz.total;

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  view.setUint32(0, GI_BINARY_MAGIC, true);
  view.setUint16(4, GI_BINARY_VERSION, true);
  view.setUint16(6, entries.length, true);
  view.setUint32(8, sceneryHash >>> 0, true);
  view.setUint8(12, nx);
  view.setUint8(13, ny);
  view.setUint8(14, nz);
  view.setUint8(15, faces);
  view.setUint8(16, raysPerFace & 0xff);
  view.setUint8(17, bounces & 0xff);
  view.setUint16(18, GI_ZLUT_SIZE, true);
  view.setUint32(20, 0, true);
  view.setUint32(24, 0, true);

  let cursor = payloadStart;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e?.halfData || e.halfData.byteLength !== sz.volBytes) {
      throw new Error(`Invalid GI halfData byteLength for entry ${i}: expected ${sz.volBytes}`);
    }
    const fallbackLayout =
      !e.zLutHalf || !e.zCenters
        ? buildIdentityZLayout(nz, e.zMin, e.zSpan, Boolean(e.periodic), float32ToHalf)
        : null;
    const zLutHalf = e.zLutHalf || fallbackLayout.zLutHalf;
    const zCenters = e.zCenters || fallbackLayout.zCenters;
    const probeOffsets = e.probeOffsets || new Int8Array(sz.offsetsBytes);

    const off = GI_HEADER_BYTES + i * GI_ENTRY_HEADER_BYTES;
    view.setUint8(off, e.level & 0xff);
    view.setUint8(off + 1, e.periodic ? 1 : 0);
    view.setUint16(off + 2, e.adaptiveZ ? 1 : 0, true);
    view.setFloat32(off + 4, e.waterY || 0, true);
    view.setFloat32(off + 8, e.zMin, true);
    view.setFloat32(off + 12, e.zSpan, true);
    view.setUint16(off + 16, Math.min(0xffff, e.boxCount || 0), true);
    view.setUint16(off + 18, Math.min(0xffff, e.emissiveCount || 0), true);
    view.setUint32(off + 20, cursor, true);
    view.setUint32(off + 24, sz.total, true);

    out.set(new Uint8Array(e.halfData.buffer, e.halfData.byteOffset, sz.volBytes), cursor);
    cursor += sz.volBytes;
    out.set(new Uint8Array(zLutHalf.buffer, zLutHalf.byteOffset, sz.lutBytes), cursor);
    cursor += sz.lutBytes;
    out.set(new Uint8Array(zCenters.buffer, zCenters.byteOffset, sz.centersBytes), cursor);
    cursor += sz.centersBytes;
    out.set(new Uint8Array(probeOffsets.buffer, probeOffsets.byteOffset, sz.offsetsBytes), cursor);
    cursor += sz.offsetsBytes;
  }
  return out;
}

function readBundleEntry(view, bytes, entryOffset, sz) {
  const level = view.getUint8(entryOffset);
  const periodic = view.getUint8(entryOffset + 1) !== 0;
  const adaptiveZ = (view.getUint16(entryOffset + 2, true) & 1) !== 0;
  const waterY = view.getFloat32(entryOffset + 4, true);
  const zMin = view.getFloat32(entryOffset + 8, true);
  const zSpan = view.getFloat32(entryOffset + 12, true);
  const boxCount = view.getUint16(entryOffset + 16, true);
  const emissiveCount = view.getUint16(entryOffset + 18, true);
  const byteOffset = view.getUint32(entryOffset + 20, true);
  const byteLength = view.getUint32(entryOffset + 24, true);
  if (byteLength !== sz.total || byteOffset + byteLength > bytes.byteLength || (byteOffset & 3) !== 0) {
    throw new Error(`Corrupt GI binary entry payload bounds (${byteOffset} + ${byteLength})`);
  }
  const base = bytes.byteOffset + byteOffset;
  const halfData = new Uint16Array(bytes.buffer, base, sz.volBytes >>> 1);
  const zLutHalf = new Uint16Array(bytes.buffer, base + sz.volBytes, sz.lutBytes >>> 1);
  const zCenters = new Float32Array(bytes.buffer, base + sz.volBytes + sz.lutBytes, sz.centersBytes >>> 2);
  const probeOffsets = new Int8Array(
    bytes.buffer,
    base + sz.volBytes + sz.lutBytes + sz.centersBytes,
    sz.offsetsBytes
  );
  const zLutFloat = decodeHalfVolumeToFloat32(zLutHalf);
  return {
    key: makeGiVolumeKey(level, periodic, waterY),
    level,
    periodic,
    adaptiveZ,
    waterY,
    zMin,
    zSpan,
    boxCount,
    emissiveCount,
    halfData,
    zLutHalf,
    zLutFloat,
    zCenters,
    probeOffsets,
    floatData: null,
  };
}

/**
 * Decodes an `IBGI` v2 binary buffer (`ArrayBuffer` or `Uint8Array`) with zero-copy
 * typed views for immediate WebGL2 `Data3DTexture` + 1D `R16F` Z-LUT upload.
 */
export function decodeGiProbeBundle(input, { eagerFloatDecode = false } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < GI_HEADER_BYTES) {
    throw new Error(`GI binary too small (${bytes.byteLength} bytes)`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== GI_BINARY_MAGIC) {
    throw new Error(`Invalid GI binary magic 0x${magic.toString(16)}`);
  }
  const version = view.getUint16(4, true);
  if (version !== GI_BINARY_VERSION) {
    throw new Error(`Unsupported GI binary version ${version}`);
  }
  const entryCount = view.getUint16(6, true);
  const sceneryHash = view.getUint32(8, true);
  const nx = view.getUint8(12);
  const ny = view.getUint8(13);
  const nz = view.getUint8(14);
  const faces = view.getUint8(15);
  const zLutSize = view.getUint16(18, true);
  if (
    nx !== GI_GRID_SPEC.nx ||
    ny !== GI_GRID_SPEC.ny ||
    nz !== GI_GRID_SPEC.nz ||
    faces !== GI_GRID_SPEC.faces ||
    zLutSize !== GI_ZLUT_SIZE
  ) {
    throw new Error(`GI binary grid mismatch (${nx}x${ny}x${nz}x${faces}, lut=${zLutSize})`);
  }
  const raysPerFace = view.getUint8(16);
  const bounces = view.getUint8(17);
  const dirEnd = GI_HEADER_BYTES + entryCount * GI_ENTRY_HEADER_BYTES;
  if (bytes.byteLength < dirEnd) {
    throw new Error('Truncated GI binary directory');
  }

  const sz = getEntryBlockSizes();
  const entries = new Map();
  for (let i = 0; i < entryCount; i++) {
    const entry = readBundleEntry(view, bytes, GI_HEADER_BYTES + i * GI_ENTRY_HEADER_BYTES, sz);
    if (eagerFloatDecode) {
      entry.floatData = decodeHalfVolumeToFloat32(entry.halfData);
    }
    entries.set(entry.key, entry);
  }
  return {
    version,
    sceneryHash,
    raysPerFace,
    bounces,
    zLutSize,
    byteLength: bytes.byteLength,
    entries,
  };
}
