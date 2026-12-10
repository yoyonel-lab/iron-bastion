/**
 * Zero-dependency Iron Bastion SoundFont Bank (`IBSF` v1) decoder and zone selector.
 *
 * Binary layout (`assets/audio/bgm-bank.ibsf.bin`, extracted from MIT-licensed FluidR3_GM.sf2):
 * - Header (12 B): magic `"IBSF"`, uint16 version (1), uint16 zoneCount, uint32 reserved.
 * - Zone table (zoneCount × 32 B): kindId, keyLo, keyHi, flags (bit0=looped, bit1=perc),
 *   int16 rootCents, uint16 gainX1000, uint32 sampleRate, uint32 numSamples,
 *   uint32 loopStart, uint32 loopEnd, uint32 dataOffset, uint32 dataBytes.
 * - Payload: 4-byte aligned IMA-ADPCM 4-bit mono blocks (sample-exact SF2 loop points).
 */
import { clamp } from '../core/math.js';

export const BGM_SOUNDBANK_URL = 'assets/audio/bgm-bank.ibsf.bin';
export const BGM_SOUNDBANK_PREFETCH_KEY = '__BGM_SOUNDBANK_PROMISE__';

export const IBSF_KINDS = Object.freeze([
  'trumpet',
  'strings',
  'lead_strings',
  'bass',
  'timpani',
  'snare',
  'snare_ghost',
  'bongo_lo',
  'bongo_hi',
  'shaker',
  'dkc_pad',
  'marimba',
  'pan_flute',
]);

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

function stepImaNibble(nib, predictor, stepIdx) {
  const step = IMA_STEP_TABLE[stepIdx];
  let delta = step >> 3;
  if (nib & 4) delta += step;
  if (nib & 2) delta += step >> 1;
  if (nib & 1) delta += step >> 2;
  const nextPred = clamp(nib & 8 ? predictor - delta : predictor + delta, -32768, 32767);
  const nextStep = clamp(stepIdx + IMA_INDEX_TABLE[nib], 0, 88);
  return { predictor: nextPred, stepIdx: nextStep };
}

/**
 * Decodes an IMA-ADPCM 4-bit mono block (4-byte header + packed nibbles) into normalized Float32 PCM `[-1, 1]`.
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {number} numSamples
 * @returns {Float32Array}
 */
export function decodeImaAdpcm(bytes, offset, numSamples) {
  const out = new Float32Array(numSamples);
  if (numSamples <= 0) return out;
  if (offset < 0 || offset + 4 > bytes.byteLength) {
    throw new RangeError('Truncated IMA-ADPCM header');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
  let predictor = view.getInt16(0, true);
  let stepIdx = clamp(bytes[offset + 2], 0, 88);
  out[0] = predictor / 32768;

  let pos = offset + 4;
  let written = 1;
  while (written < numSamples && pos < bytes.byteLength) {
    const packed = bytes[pos++];
    const lo = stepImaNibble(packed & 0x0f, predictor, stepIdx);
    predictor = lo.predictor;
    stepIdx = lo.stepIdx;
    out[written++] = predictor / 32768;
    if (written >= numSamples) break;
    const hi = stepImaNibble((packed >> 4) & 0x0f, predictor, stepIdx);
    predictor = hi.predictor;
    stepIdx = hi.stepIdx;
    out[written++] = predictor / 32768;
  }
  return out;
}

function readZoneEntry(view, entryOffset, byteLen) {
  const kindId = view.getUint8(entryOffset);
  const kind = IBSF_KINDS[kindId] || 'strings';
  const keyLo = view.getUint8(entryOffset + 1);
  const keyHi = view.getUint8(entryOffset + 2);
  const flags = view.getUint8(entryOffset + 3);
  const rootCents = view.getInt16(entryOffset + 4, true);
  const gain = view.getUint16(entryOffset + 6, true) / 1000;
  const sampleRate = view.getUint32(entryOffset + 8, true);
  const numSamples = view.getUint32(entryOffset + 12, true);
  const loopStart = view.getUint32(entryOffset + 16, true);
  const loopEnd = view.getUint32(entryOffset + 20, true);
  const dataOffset = view.getUint32(entryOffset + 24, true);
  const dataBytes = view.getUint32(entryOffset + 28, true);

  if (dataBytes < 4 || dataOffset + dataBytes > byteLen || sampleRate < 8000 || numSamples === 0) {
    throw new Error(`Invalid IBSF zone entry (${kind})`);
  }
  return {
    kind,
    keyLo,
    keyHi,
    looped: (flags & 1) === 1 && loopEnd > loopStart,
    percussive: (flags & 2) === 2,
    rootCents,
    gain,
    sampleRate,
    numSamples,
    loopStart,
    loopEnd,
    dataOffset,
    dataBytes,
    audioBuffer: null,
  };
}

/**
 * Parses an `IBSF` v1 binary soundbank buffer without eagerly allocating WebAudio buffers.
 * @param {ArrayBuffer|Uint8Array} buffer
 */
export function parseSoundBank(buffer) {
  const bytes = toUint8Array(buffer);
  if (bytes.byteLength < 12) throw new Error('Invalid IBSF header: buffer too small');
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'IBSF') throw new Error(`Invalid IBSF magic: ${magic}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  const zoneCount = view.getUint16(6, true);
  if (version !== 1) throw new Error(`Unsupported IBSF version: ${version}`);
  if (12 + zoneCount * 32 > bytes.byteLength) throw new Error('Truncated IBSF zone table');

  const zones = [];
  const byKind = new Map();
  for (let i = 0; i < zoneCount; i++) {
    const z = readZoneEntry(view, 12 + i * 32, bytes.byteLength);
    zones.push(z);
    let list = byKind.get(z.kind);
    if (!list) {
      list = [];
      byKind.set(z.kind, list);
    }
    list.push(z);
  }
  // Share acoustic strings zones for lead_strings (differentiated by mix & envelope in SoundEngine)
  if (!byKind.has('lead_strings') && byKind.has('strings')) {
    byKind.set('lead_strings', byKind.get('strings'));
  }

  return { version, zoneCount, bytes, zones, byKind };
}

/** Lazily decodes IMA-ADPCM for one zone and caches its WebAudio `AudioBuffer` per `AudioContext`. */
export function getZoneAudioBuffer(bank, zone, ctx) {
  if (zone.audioBuffer && zone.audioBufferCtx === ctx) return zone.audioBuffer;
  if (!ctx || typeof ctx.createBuffer !== 'function') return null;
  const pcm = decodeImaAdpcm(bank.bytes, zone.dataOffset, zone.numSamples);
  const buf = ctx.createBuffer(1, zone.numSamples, zone.sampleRate);
  buf.getChannelData(0).set(pcm);
  zone.audioBuffer = buf;
  zone.audioBufferCtx = ctx;
  return buf;
}

/** Clears cached WebAudio `AudioBuffer` handles when `AudioContext` is rebuilt or disposed. */
export function resetSoundBankBuffers(bank) {
  if (!bank?.zones) return;
  for (const z of bank.zones) {
    z.audioBuffer = null;
    z.audioBufferCtx = null;
  }
}

/**
 * Selects the best soundbank zone and exact `playbackRate` for a given instrument `kind` and MIDI note.
 * @param {ReturnType<typeof parseSoundBank>} bank
 * @param {string} kind
 * @param {number} midiNote
 */
export function selectSoundBankZone(bank, kind, midiNote) {
  const list = bank?.byKind?.get(kind);
  if (!list || list.length === 0) return null;
  let picked = list[list.length - 1];
  for (const z of list) {
    if (midiNote >= z.keyLo && midiNote <= z.keyHi) {
      picked = z;
      break;
    }
  }
  if (picked.percussive) {
    const ref = BONGO_REF_MIDI[kind];
    const rate = ref ? clamp(Math.pow(2, (midiNote - ref) / 12), 0.72, 1.45) : 1.0;
    return { zone: picked, playbackRate: rate };
  }
  const rate = clamp(Math.pow(2, (midiNote * 100 - picked.rootCents) / 1200), 0.15, 6.0);
  return { zone: picked, playbackRate: rate };
}

function getNodeFs() {
  return typeof globalThis.process?.getBuiltinModule === 'function'
    ? globalThis.process.getBuiltinModule('node:fs')
    : null;
}

/** Fetches raw `bgm-bank.ibsf.bin` bytes (Browser fetch / bootPrefetch, or Node fs fallback). */
export async function fetchSoundBankBytes(fetchImpl = globalThis.fetch, urlOverride = null) {
  const win = globalThis.window;
  if (!urlOverride && win && win[BGM_SOUNDBANK_PREFETCH_KEY]) {
    const prefetched = await win[BGM_SOUNDBANK_PREFETCH_KEY].catch(() => null);
    win[BGM_SOUNDBANK_PREFETCH_KEY] = null;
    if (prefetched && prefetched.byteLength > 0) return prefetched;
  }

  const fs = getNodeFs();
  if (fs && !urlOverride) {
    return fs.promises.readFile(new URL(`../../${BGM_SOUNDBANK_URL}`, import.meta.url));
  }

  const targetUrl = urlOverride || BGM_SOUNDBANK_URL;
  if (typeof fetchImpl !== 'function') {
    throw new Error(`No fetch implementation available for ${targetUrl}`);
  }
  const res = await fetchImpl(targetUrl);
  if (!res || !res.ok) {
    throw new Error(`Failed to fetch ${targetUrl} (HTTP ${res?.status ?? 'ERR'})`);
  }
  return res.arrayBuffer();
}

/** Loads and parses the orchestral `IBSF` soundbank asynchronously. */
export async function loadSoundBank(fetchImpl = globalThis.fetch, urlOverride = null) {
  const bytes = await fetchSoundBankBytes(fetchImpl, urlOverride);
  return parseSoundBank(bytes);
}
