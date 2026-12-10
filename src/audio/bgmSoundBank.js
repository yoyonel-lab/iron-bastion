/** Zero-dependency Iron Bastion SoundFont Bank (`IBSF` v1) decoder and zone selector. */
import { clamp } from '../core/math.js';
import { fetchAudioAssetBytes } from './bgmRegistry.js';

export const BGM_SOUNDBANK_URL = 'assets/audio/bgm-bank.ibsf.bin';
export const BGM_SOUNDBANK_PREFETCH_KEY = '__BGM_SOUNDBANK_PROMISE__';

export const IBSF_KINDS = Object.freeze(
  'trumpet strings lead_strings bass timpani snare snare_ghost bongo_lo bongo_hi shaker dkc_pad marimba pan_flute'.split(
    ' '
  )
);

const IMA_INDEX_TABLE = new Int8Array([-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8]);
const IMA_STEP_TABLE = new Int16Array([
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107,
  118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876,
  963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
  5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086,
  29794, 32767,
]);
const BONGO_REF_MIDI = Object.freeze({ bongo_hi: 67, bongo_lo: 50 });

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('IBSF input must be an ArrayBuffer or TypedArray');
}

function stepImaNibble(nib, pred, stepIdx) {
  const step = IMA_STEP_TABLE[stepIdx];
  const delta = (step >> 3) + (nib & 4 ? step : 0) + (nib & 2 ? step >> 1 : 0) + (nib & 1 ? step >> 2 : 0);
  return [
    clamp(nib & 8 ? pred - delta : pred + delta, -32768, 32767),
    clamp(stepIdx + IMA_INDEX_TABLE[nib], 0, 88),
  ];
}

export function decodeImaAdpcm(bytes, offset, numSamples) {
  const out = new Float32Array(numSamples);
  if (numSamples <= 0) return out;
  if (offset < 0 || offset + 4 > bytes.byteLength) throw new RangeError('Truncated IMA-ADPCM header');
  let pred = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getInt16(0, true);
  let stepIdx = clamp(bytes[offset + 2], 0, 88);
  out[0] = pred / 32768;
  for (let pos = offset + 4, w = 1; w < numSamples && pos < bytes.byteLength;) {
    const packed = bytes[pos++];
    for (let s = 0; s < 8 && w < numSamples; s += 4) {
      [pred, stepIdx] = stepImaNibble((packed >> s) & 0x0f, pred, stepIdx);
      out[w++] = pred / 32768;
    }
  }
  return out;
}

function readZoneEntry(view, off, byteLen) {
  const kind = IBSF_KINDS[view.getUint8(off)] || 'strings';
  const flags = view.getUint8(off + 3);
  const sampleRate = view.getUint32(off + 8, true);
  const numSamples = view.getUint32(off + 12, true);
  const loopStart = view.getUint32(off + 16, true);
  const loopEnd = view.getUint32(off + 20, true);
  const dataOffset = view.getUint32(off + 24, true);
  const dataBytes = view.getUint32(off + 28, true);
  if (dataBytes < 4 || dataOffset + dataBytes > byteLen || sampleRate < 8000 || numSamples === 0) {
    throw new Error(`Invalid IBSF zone entry (${kind})`);
  }
  return {
    kind,
    keyLo: view.getUint8(off + 1),
    keyHi: view.getUint8(off + 2),
    looped: (flags & 1) === 1 && loopEnd > loopStart,
    percussive: (flags & 2) === 2,
    rootCents: view.getInt16(off + 4, true),
    gain: view.getUint16(off + 6, true) / 1000,
    sampleRate,
    numSamples,
    loopStart,
    loopEnd,
    dataOffset,
    dataBytes,
    audioBuffer: null,
  };
}

export function parseSoundBank(buffer) {
  const bytes = toUint8Array(buffer);
  if (bytes.byteLength < 12) throw new Error('Invalid IBSF header: buffer too small');
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'IBSF') throw new Error(`Invalid IBSF magic: ${magic}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true),
    zoneCount = view.getUint16(6, true);
  if (version !== 1) throw new Error(`Unsupported IBSF version: ${version}`);
  if (12 + zoneCount * 32 > bytes.byteLength) throw new Error('Truncated IBSF zone table');
  const zones = [],
    byKind = new Map();
  for (let i = 0; i < zoneCount; i++) {
    const z = readZoneEntry(view, 12 + i * 32, bytes.byteLength);
    zones.push(z);
    if (!byKind.has(z.kind)) byKind.set(z.kind, []);
    byKind.get(z.kind).push(z);
  }
  if (!byKind.has('lead_strings') && byKind.has('strings')) byKind.set('lead_strings', byKind.get('strings'));
  return { version, zoneCount, bytes, zones, byKind };
}

export function getZoneAudioBuffer(bank, zone, ctx) {
  if (zone.audioBuffer && zone.audioBufferCtx === ctx) return zone.audioBuffer;
  if (!ctx || typeof ctx.createBuffer !== 'function') return null;
  const buf = ctx.createBuffer(1, zone.numSamples, zone.sampleRate);
  buf.getChannelData(0).set(decodeImaAdpcm(bank.bytes, zone.dataOffset, zone.numSamples));
  zone.audioBuffer = buf;
  zone.audioBufferCtx = ctx;
  return buf;
}

export function resetSoundBankBuffers(bank) {
  if (!bank?.zones) return;
  for (const z of bank.zones) z.audioBuffer = z.audioBufferCtx = null;
}

export function selectSoundBankZone(bank, kind, midiNote) {
  const list = bank?.byKind?.get(kind);
  if (!list?.length) return null;
  const zone = list.find((z) => midiNote >= z.keyLo && midiNote <= z.keyHi) || list[list.length - 1];
  if (zone.percussive) {
    const ref = BONGO_REF_MIDI[kind];
    return { zone, playbackRate: ref ? clamp(Math.pow(2, (midiNote - ref) / 12), 0.72, 1.45) : 1.0 };
  }
  return { zone, playbackRate: clamp(Math.pow(2, (midiNote * 100 - zone.rootCents) / 1200), 0.15, 6.0) };
}

export const fetchSoundBankBytes = (fetchImpl = globalThis.fetch, urlOverride = null) =>
  fetchAudioAssetBytes(BGM_SOUNDBANK_URL, BGM_SOUNDBANK_PREFETCH_KEY, fetchImpl, urlOverride);

export const loadSoundBank = async (fetchImpl = globalThis.fetch, urlOverride = null) =>
  parseSoundBank(await fetchSoundBankBytes(fetchImpl, urlOverride));
