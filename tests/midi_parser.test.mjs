import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseMidiScore } from '../src/audio/midiParser.js';
import {
  BGM_SCORE_KEYS,
  BGM_SCORE_SPECS,
  BGM_TIMING_META,
  fetchMidiScoreBytes,
  loadMidiScore,
  readMidiScoreSyncNode,
} from '../src/audio/bgmRegistry.js';
import { encodeMidiScore } from '../scripts/audio/midiEncoder.mjs';

test('parseMidiScore parses all 6 Standard MIDI BGM assets with exact timing metadata and round-trip parity', () => {
  let totalNotes = 0;
  for (const key of BGM_SCORE_KEYS) {
    const spec = BGM_SCORE_SPECS[key];
    const bytes = fs.readFileSync(path.resolve(spec.url));
    const score = parseMidiScore(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    assert.equal(score.ppq, spec.ppq, `${key} ppq`);
    assert.equal(score.bpm, spec.bpm, `${key} bpm`);
    assert.equal(score.totalTicks, spec.totalTicks, `${key} totalTicks`);
    assert.equal(BGM_TIMING_META[key].totalTicks, score.totalTicks);
    assert.ok(score.tracks.length >= 7, `${key} track count`);
    for (const tr of score.tracks) {
      assert.equal(tr.events instanceof Int32Array, true);
      assert.equal(tr.events.length % 4, 0);
      assert.ok(tr.events.length > 0);
    }
    const reparsed = parseMidiScore(encodeMidiScore(score));
    assert.equal(reparsed.totalNotes, score.totalNotes);
    for (let i = 0; i < score.tracks.length; i++) {
      assert.deepEqual(reparsed.tracks[i].events, score.tracks[i].events);
    }
    totalNotes += score.totalNotes;
  }
  assert.equal(totalNotes, 14975);
});

test('parseMidiScore supports DAW-edited MIDI without ib:* metadata (GM Program, CC10 Pan, vel=0 NoteOff, SysEx, FIFO overlaps)', () => {
  // Hand-crafted SMF Type 1 with no ib:* meta events:
  // Conductor track: 120 BPM (500000 us = 0x07A120), EOT at tick 480
  // Track 1: Name="Solo Horn", Program 56 (trumpet), CC10=0 (hard left -1), SysEx, overlapping C4 notes, vel=0 NoteOff
  // Track 2: Channel 9 percussion (no name hint -> defaults to snare), unclosed note closed at EOT
  const conductor = [0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, 0x83, 0x60, 0xff, 0x2f, 0x00];
  const track1 = [
    0x00,
    0xff,
    0x03,
    0x09,
    ...[...'Solo Horn'].map((c) => c.charCodeAt(0)),
    0x00,
    0xc0,
    56,
    0x00,
    0xb0,
    10,
    0,
    0x00,
    0xf0,
    0x02,
    0x7e,
    0xf7,
    0x00,
    0x90,
    60,
    100, // note 60 #1 starts at 0
    0x30,
    60,
    90, // running status NoteOn: note 60 #2 starts at 48 (overlap!)
    0x30,
    60,
    0, // vel=0 NoteOff at 96 -> closes #1 (dur 96)
    0x30,
    0x80,
    60,
    0, // explicit NoteOff at 144 -> closes #2 (dur 96)
    0x00,
    0xff,
    0x2f,
    0x00,
  ];
  const track2 = [
    0x00,
    0x99,
    38,
    110, // ch 9 note 38 at tick 0, left open until EOT at tick 60
    0x3c,
    0xff,
    0x2f,
    0x00,
  ];
  const chunk = (magic, body) => [
    ...[...magic].map((c) => c.charCodeAt(0)),
    (body.length >>> 24) & 0xff,
    (body.length >>> 16) & 0xff,
    (body.length >>> 8) & 0xff,
    body.length & 0xff,
    ...body,
  ];
  const midi = new Uint8Array([
    ...chunk('MThd', [0x00, 0x01, 0x00, 0x03, 0x00, 0x78]),
    ...chunk('MTrk', conductor),
    ...chunk('MTrk', track1),
    ...chunk('MTrk', track2),
  ]);

  const parsed = parseMidiScore(midi);
  assert.equal(parsed.ppq, 120);
  assert.equal(parsed.bpm, 120);
  assert.equal(parsed.totalTicks, 480);
  assert.equal(parsed.tracks.length, 2);

  assert.equal(parsed.tracks[0].name, 'Solo Horn');
  assert.equal(parsed.tracks[0].kind, 'trumpet');
  assert.equal(parsed.tracks[0].pan, -1);
  assert.deepEqual([...parsed.tracks[0].events], [0, 60, 96, 100, 48, 60, 96, 90]);

  assert.equal(parsed.tracks[1].kind, 'snare');
  assert.deepEqual([...parsed.tracks[1].events], [0, 38, 60, 110]);
});

test('parseMidiScore rejects malformed, truncated, or unsupported MIDI buffers safely', () => {
  assert.throws(() => parseMidiScore('not-bytes'), /ArrayBuffer/);
  assert.throws(() => parseMidiScore(new Uint8Array([0, 1, 2])), /MThd/);
  // Invalid header length
  assert.throws(
    () => parseMidiScore(new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0])),
    /header length/
  );
  // Unsupported SMF format 2
  assert.throws(
    () => parseMidiScore(new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 2, 0, 0, 0, 120])),
    /Unsupported MIDI format 2/
  );
  // Running status invalidated after SysEx
  assert.throws(
    () =>
      parseMidiScore(
        new Uint8Array([
          0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 0, 120, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 10, 0x00, 0x90,
          60, 100, 0x00, 0xf0, 0x01, 0xf7, 0x10, 60, 0,
        ])
      ),
    /running status without prior status/
  );
  // SMPTE division
  assert.throws(
    () => parseMidiScore(new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 0, 0x80, 0x10])),
    /SMPTE/
  );
  // Truncated track chunk
  assert.throws(
    () =>
      parseMidiScore(
        new Uint8Array([
          0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 0, 120, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 99,
        ])
      ),
    /Truncated MIDI track/
  );
  // Encoder rejects >15 melodic tracks instead of wrapping MIDI channels silently
  const tracks16 = Array.from({ length: 16 }, (_, idx) => ({
    name: `Melodic ${idx}`,
    kind: 'strings',
    pan: 0,
    events: [[0, 60 + idx, 10, 80]],
  }));
  assert.throws(
    () => encodeMidiScore({ ppq: 120, bpm: 120, totalTicks: 120, tracks: tracks16 }),
    /melodic track limit exceeded/
  );
});

test('bgmRegistry loads MIDI via Node fs, bootPrefetch promise, and validates unknown keys', async () => {
  const syncScore = readMidiScoreSyncNode('phase1');
  assert.ok(syncScore && syncScore.totalNotes === 3398);
  assert.equal(readMidiScoreSyncNode('nonexistent'), null);

  const asyncScore = await loadMidiScore('boss1');
  assert.equal(asyncScore.totalNotes, 2618);
  await assert.rejects(() => fetchMidiScoreBytes('nonexistent'), /Unknown BGM score key/);

  // bootPrefetch promise takes priority when present on window
  const prevWin = globalThis.window;
  try {
    const raw = fs.readFileSync(path.resolve('assets/bgm/level1.mid'));
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    globalThis.window = { __PHASE1_MIDI_PROMISE__: Promise.resolve(ab) };
    const bytes = await fetchMidiScoreBytes('phase1');
    assert.equal(bytes.byteLength, raw.byteLength);
    assert.equal(globalThis.window.__PHASE1_MIDI_PROMISE__, null);

    // Explicit urlOverride uses fetchImpl directly (e.g. VitePress ?url hashed assets)
    let requestedUrl = null;
    const viaOverride = await loadMidiScore(
      'phase1',
      async (url) => {
        requestedUrl = url;
        return { ok: true, arrayBuffer: async () => ab };
      },
      '/iron-bastion/docs/assets/phase1-abc123.mid'
    );
    assert.equal(requestedUrl, '/iron-bastion/docs/assets/phase1-abc123.mid');
    assert.equal(viaOverride.totalNotes, 3398);

    await assert.rejects(
      () => fetchMidiScoreBytes('phase1', async () => ({ ok: false, status: 404 }), '/missing.mid'),
      /HTTP 404/
    );
    await assert.rejects(() => fetchMidiScoreBytes('phase1', null, '/no-fetch.mid'), /No fetch/);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});
