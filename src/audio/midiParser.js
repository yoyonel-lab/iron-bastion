/** Zero-dependency Standard MIDI File (SMF Type 0 / Type 1) parser for Iron Bastion BGM. */

const GM_KIND_MAP = Object.freeze(
  Object.fromEntries(
    (
      '12:marimba,32:bass,33:bass,34:bass,35:bass,36:bass,38:bass,39:bass,47:timpani,48:strings,' +
      '49:lead_strings,50:strings,51:lead_strings,56:trumpet,57:trumpet,58:trumpet,60:trumpet,' +
      '61:trumpet,73:pan_flute,75:pan_flute,89:dkc_pad,90:dkc_pad,91:dkc_pad'
    )
      .split(',')
      .map((s) => s.split(':'))
  )
);

const NAME_KIND_HINTS = (
  'ghost:snare_ghost,snare:snare,shaker:shaker,hi bongo:bongo_hi,bongo hi:bongo_hi,bongo_hi:bongo_hi,' +
  'bongo:bongo_lo,timpani:timpani,marimba:marimba,flute:pan_flute,pad:dkc_pad,trumpet:trumpet,' +
  'horn:trumpet,brass:trumpet,bass:bass,lead:lead_strings,string:strings'
)
  .split(',')
  .map((s) => s.split(':'));

const readU16 = (b, p) => (b[p] << 8) | b[p + 1];
const readU32 = (b, p) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
const readMagic = (b, p) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('MIDI input must be an ArrayBuffer or TypedArray');
}

function readVlq(bytes, pos, end) {
  let value = 0;
  for (let i = 0; i < 4; i++) {
    if (pos >= end) throw new Error('Truncated MIDI VLQ');
    const b = bytes[pos++];
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) return { value, pos };
  }
  throw new Error('Invalid MIDI VLQ (> 4 bytes)');
}

function decodeText(bytes, start, len) {
  let out = '';
  for (let i = start, lim = Math.min(bytes.length, start + len); i < lim; i++)
    out += String.fromCharCode(bytes[i]);
  return out;
}

function applyIbMetaField(key, val, target) {
  if (key === 'kind') {
    if (val) target.ibKind = val;
    return;
  }
  const n = Number(val);
  if (!Number.isFinite(n)) return;
  if (key === 'pan') target.ibPan = n;
  else if (key === 'bpm' && n > 0) target.ibBpm = n;
  else if (key === 'totalTicks' && n > 0) target.ibTotalTicks = Math.round(n);
}

function parseIbMetaText(text, target) {
  if (!text.startsWith('ib:')) return;
  for (const pair of text.slice(3).split(';')) {
    const eq = pair.indexOf('=');
    if (eq > 0) applyIbMetaField(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim(), target);
  }
}

function inferKindFromMidi(program, channel, name) {
  const lower = (name || '').toLowerCase();
  const hint = NAME_KIND_HINTS.find(([needle]) => lower.includes(needle));
  if (hint) return hint[1];
  if (channel === 9) return 'snare';
  return (program !== null && GM_KIND_MAP[program]) || 'strings';
}

function parseHeader(bytes) {
  if (bytes.length < 14 || readMagic(bytes, 0) !== 'MThd') throw new Error('Invalid MIDI header: missing MThd');
  const headerLen = readU32(bytes, 4);
  if (headerLen < 6 || 8 + headerLen > bytes.length) throw new Error('Invalid MIDI header length');
  const format = readU16(bytes, 8);
  const trackCount = readU16(bytes, 10);
  const division = readU16(bytes, 12);
  if (format > 1) throw new Error(`Unsupported MIDI format ${format}`);
  if ((division & 0x8000) !== 0 || division === 0)
    throw new Error('SMPTE timecode MIDI division is not supported');
  return { format, trackCount, ppq: division, offset: 8 + headerLen };
}

function closeOpenNote(openNotes, key, tick, rawEvents) {
  const q = openNotes.get(key);
  if (!q?.length) return;
  const started = q.shift();
  rawEvents.push(started.tick, key & 0x7f, Math.max(1, tick - started.tick), started.vel);
}

function packSortedEvents(raw) {
  const count = raw.length >>> 2;
  if (count === 0) return new Int32Array(0);
  let sorted = true;
  for (let i = 1; i < count && sorted; i++) if (raw[i * 4] < raw[(i - 1) * 4]) sorted = false;
  if (sorted) return Int32Array.from(raw);
  const idx = Int32Array.from({ length: count }, (_, i) => i).sort((a, b) => raw[a * 4] - raw[b * 4] || a - b);
  const packed = new Int32Array(count * 4);
  for (let i = 0; i < count; i++) packed.set(raw.slice(idx[i] * 4, idx[i] * 4 + 4), i * 4);
  return packed;
}

function handleMetaEvent(bytes, pos, end, tick, meta, globalMeta) {
  if (pos >= end) throw new Error('Truncated MIDI meta event');
  const metaType = bytes[pos++];
  const { value: len, pos: dataStart } = readVlq(bytes, pos, end);
  const dataEnd = dataStart + len;
  if (dataEnd > end) throw new Error('Truncated MIDI meta payload');
  if (metaType === 0x03) meta.name = decodeText(bytes, dataStart, len);
  else if (metaType === 0x01) {
    const text = decodeText(bytes, dataStart, len);
    parseIbMetaText(text, meta);
    parseIbMetaText(text, globalMeta);
  } else if (metaType === 0x51 && len === 3 && globalMeta.tempoUs === null) {
    globalMeta.tempoUs = (bytes[dataStart] << 16) | (bytes[dataStart + 1] << 8) | bytes[dataStart + 2];
  } else if (metaType === 0x2f) meta.eotTick = Math.max(meta.eotTick, tick);
  return dataEnd;
}

function handleChannelEvent(status, bytes, pos, end, tick, state) {
  const cmd = status & 0xf0;
  const ch = status & 0x0f;
  const dataBytes = cmd === 0xc0 || cmd === 0xd0 ? 1 : 2;
  if (pos + dataBytes > end) throw new Error('Truncated MIDI channel event');
  const d1 = bytes[pos];
  const d2 = dataBytes === 2 ? bytes[pos + 1] : 0;
  if (state.channel === null) state.channel = ch;
  const noteKey = (ch << 7) | d1;
  if (cmd === 0x90 && d2 > 0) {
    let q = state.openNotes.get(noteKey);
    if (!q) state.openNotes.set(noteKey, (q = []));
    q.push({ tick, vel: d2 });
  } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0))
    closeOpenNote(state.openNotes, noteKey, tick, state.events);
  else if (cmd === 0xb0 && d1 === 10) state.ccPan = d2 === 64 ? 0 : Number((d2 / 63.5 - 1).toFixed(2));
  else if (cmd === 0xc0) state.program = d1;
  return pos + dataBytes;
}

function dispatchMidiStatus(bytes, pos, end, tick, state, globalMeta, runningStatus) {
  let status = bytes[pos];
  let nextPos = pos;
  let nextRunning = runningStatus;
  if (status < 0x80) {
    if (runningStatus < 0x80) throw new Error('MIDI running status without prior status byte');
    status = runningStatus;
  } else {
    nextPos++;
    if (status < 0xf0) nextRunning = status;
    else if (status < 0xff) nextRunning = 0;
  }
  if (status === 0xff) nextPos = handleMetaEvent(bytes, nextPos, end, tick, state, globalMeta);
  else if (status === 0xf0 || status === 0xf7) {
    const syx = readVlq(bytes, nextPos, end);
    nextPos = syx.pos + syx.value;
    if (nextPos > end) throw new Error('Truncated MIDI SysEx event');
  } else nextPos = handleChannelEvent(status, bytes, nextPos, end, tick, state);
  return { pos: nextPos, runningStatus: nextRunning };
}

function parseTrackChunk(bytes, start, end, trackIndex, globalMeta) {
  const state = {
    name: `Track ${trackIndex}`,
    ibKind: null,
    ibPan: null,
    ccPan: null,
    program: null,
    channel: null,
    eotTick: 0,
    openNotes: new Map(),
    events: [],
  };
  for (let pos = start, tick = 0, runningStatus = 0; pos < end;) {
    const dt = readVlq(bytes, pos, end);
    tick += dt.value;
    pos = dt.pos;
    if (pos >= end) break;
    ({ pos, runningStatus } = dispatchMidiStatus(bytes, pos, end, tick, state, globalMeta, runningStatus));
    if (pos >= end) {
      state.eotTick = Math.max(state.eotTick, tick);
      break;
    }
  }
  for (const [note, q] of state.openNotes.entries())
    while (q.length) closeOpenNote(state.openNotes, note, state.eotTick, state.events);
  return {
    name: state.name,
    kind: state.ibKind || inferKindFromMidi(state.program, state.channel, state.name),
    pan: state.ibPan !== null ? state.ibPan : (state.ccPan ?? 0),
    events: packSortedEvents(state.events),
    eotTick: state.eotTick,
  };
}

export function parseMidiScore(buffer) {
  const bytes = toUint8Array(buffer);
  const header = parseHeader(bytes);
  const globalMeta = { tempoUs: null, ibBpm: null, ibTotalTicks: null };
  const tracks = [];
  let maxEot = 0;
  for (let i = 0, pos = header.offset; i < header.trackCount && pos + 8 <= bytes.length; i++) {
    const magic = readMagic(bytes, pos);
    const chunkStart = pos + 8;
    const chunkEnd = chunkStart + readU32(bytes, pos + 4);
    if (chunkEnd > bytes.length) throw new Error('Truncated MIDI track chunk');
    pos = chunkEnd;
    if (magic !== 'MTrk') continue;
    const tr = parseTrackChunk(bytes, chunkStart, chunkEnd, tracks.length + 1, globalMeta);
    maxEot = Math.max(maxEot, tr.eotTick);
    if (tr.events.length > 0) tracks.push({ name: tr.name, kind: tr.kind, pan: tr.pan, events: tr.events });
  }
  const bpm =
    globalMeta.ibBpm ?? (globalMeta.tempoUs > 0 ? Math.round((60_000_000 / globalMeta.tempoUs) * 100) / 100 : 120);
  const totalTicks = globalMeta.ibTotalTicks ?? Math.max(1, maxEot);
  return {
    ppq: header.ppq,
    bpm,
    totalTicks,
    totalNotes: tracks.reduce((sum, t) => sum + (t.events.length >>> 2), 0),
    tracks,
  };
}
