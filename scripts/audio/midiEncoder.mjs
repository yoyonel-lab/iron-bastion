/**
 * Offline Standard MIDI File (SMF Type 1) encoder for Iron Bastion BGM scores.
 *
 * Produces DAW-compatible `.mid` files (MuseScore, LMMS, FL Studio, Ableton, Logic, Reaper, VLC)
 * while embedding optional `FF 01` `ib:*` metadata so `src/audio/midiParser.js` round-trips
 * every score parameter (`bpm`, `totalTicks`, `kind`, exact float `pan`, and all notes) bit-for-bit.
 */

const KIND_TO_GM_PROGRAM = Object.freeze({
  trumpet: 56,
  strings: 48,
  lead_strings: 49,
  bass: 33,
  timpani: 47,
  dkc_pad: 89,
  marimba: 12,
  pan_flute: 75,
});

const PERCUSSION_KINDS = new Set(['snare', 'snare_ghost', 'bongo_lo', 'bongo_hi', 'shaker']);

function pushU16(out, val) {
  out.push((val >>> 8) & 0xff, val & 0xff);
}

function pushU32(out, val) {
  out.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
}

function pushVlq(out, val) {
  let v = Math.max(0, Math.round(val)) >>> 0;
  const bytes = [v & 0x7f];
  v >>>= 7;
  while (v > 0) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  for (let i = bytes.length - 1; i >= 0; i--) out.push(bytes[i]);
}

function pushAscii(out, str) {
  for (let i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0x7f);
}

function pushMeta(out, delta, type, payloadBytes) {
  pushVlq(out, delta);
  out.push(0xff, type);
  pushVlq(out, payloadBytes.length);
  for (const b of payloadBytes) out.push(b);
}

function asciiBytes(str) {
  const arr = [];
  pushAscii(arr, str);
  return arr;
}

function wrapChunk(magic, body) {
  const out = [];
  pushAscii(out, magic);
  pushU32(out, body.length);
  for (const b of body) out.push(b);
  return out;
}

function buildConductorTrack(score) {
  const body = [];
  const tempoUs = Math.max(1, Math.round(60_000_000 / (score.bpm || 120)));
  pushMeta(body, 0, 0x51, [(tempoUs >>> 16) & 0xff, (tempoUs >>> 8) & 0xff, tempoUs & 0xff]);
  pushMeta(body, 0, 0x01, asciiBytes(`ib:bpm=${score.bpm};totalTicks=${score.totalTicks}`));
  pushMeta(body, Math.max(0, score.totalTicks || 0), 0x2f, []);
  return wrapChunk('MTrk', body);
}

function pickMidiChannel(kind, melodicCursor) {
  if (PERCUSSION_KINDS.has(kind)) return { ch: 9, nextCursor: melodicCursor };
  const ch = melodicCursor === 9 ? 10 : melodicCursor;
  if (ch > 15) {
    throw new RangeError(
      `SMF melodic track limit exceeded (max 15 melodic channels, got cursor ${melodicCursor})`
    );
  }
  const next = ch + 1 === 9 ? 10 : ch + 1;
  return { ch, nextCursor: next };
}

function collectTrackNoteMessages(events, ch) {
  const raw = [];
  const isFlat = events instanceof Int32Array;
  const count = isFlat ? events.length >>> 2 : events.length;
  for (let i = 0; i < count; i++) {
    const tick = isFlat ? events[i * 4] : events[i][0];
    const note = isFlat ? events[i * 4 + 1] : events[i][1];
    const dur = isFlat ? events[i * 4 + 2] : events[i][2];
    const vel = isFlat ? events[i * 4 + 3] : events[i][3];
    const n = Math.max(0, Math.min(127, Math.round(note)));
    const v = Math.max(1, Math.min(127, Math.round(vel)));
    const d = Math.max(1, Math.round(dur));
    raw.push({ tick, order: 1, seq: i, status: 0x90 | ch, d1: n, d2: v });
    raw.push({ tick: tick + d, order: 0, seq: i, status: 0x80 | ch, d1: n, d2: 0 });
  }
  raw.sort((a, b) => a.tick - b.tick || a.order - b.order || a.seq - b.seq);
  return raw;
}

function writeRawMidiMessages(body, raw) {
  let prevTick = 0;
  let lastStatus = -1;
  for (const ev of raw) {
    pushVlq(body, ev.tick - prevTick);
    prevTick = ev.tick;
    if (ev.status !== lastStatus) {
      body.push(ev.status);
      lastStatus = ev.status;
    }
    body.push(ev.d1, ev.d2);
  }
}

function buildNoteTrack(track, ch) {
  const body = [];
  pushMeta(body, 0, 0x03, asciiBytes(track.name || 'Track'));
  const pan = Number.isFinite(track.pan) ? track.pan : 0;
  const kind = track.kind || 'strings';
  pushMeta(body, 0, 0x01, asciiBytes(`ib:kind=${kind};pan=${pan}`));

  if (ch !== 9 && KIND_TO_GM_PROGRAM[kind] !== undefined) {
    pushVlq(body, 0);
    body.push(0xc0 | ch, KIND_TO_GM_PROGRAM[kind]);
  }
  const ccPan = Math.max(0, Math.min(127, Math.round((pan + 1) * 63.5)));
  pushVlq(body, 0);
  body.push(0xb0 | ch, 10, ccPan);

  writeRawMidiMessages(body, collectTrackNoteMessages(track.events || [], ch));
  pushMeta(body, 0, 0x2f, []);
  return wrapChunk('MTrk', body);
}

/**
 * Encodes an Iron Bastion BGM score object into a Standard MIDI File (SMF Type 1) `Uint8Array`.
 * @param {{ ppq: number, bpm: number, totalTicks: number, tracks: Array<{ name: string, kind: string, pan: number, events: number[][] }> }} score
 * @returns {Uint8Array}
 */
export function encodeMidiScore(score) {
  const tracks = score.tracks || [];
  const headerBody = [];
  pushU16(headerBody, 1); // SMF Type 1
  pushU16(headerBody, tracks.length + 1); // Conductor + N note tracks
  pushU16(headerBody, score.ppq || 120);
  const chunks = [wrapChunk('MThd', headerBody), buildConductorTrack(score)];

  let melodicCursor = 0;
  for (const tr of tracks) {
    const picked = pickMidiChannel(tr.kind || 'strings', melodicCursor);
    melodicCursor = picked.nextCursor;
    chunks.push(buildNoteTrack(tr, picked.ch));
  }

  const totalLen = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(totalLen);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
