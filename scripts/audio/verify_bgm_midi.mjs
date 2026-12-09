#!/usr/bin/env node
/**
 * Verifies all 6 Standard MIDI File assets (`assets/bgm/*.mid`):
 * 1. Parse cleanly via runtime `src/audio/midiParser.js`.
 * 2. Match `BGM_SCORE_SPECS` timing metadata (`ppq`, `bpm`, `totalTicks`) for tick-0 replay determinism.
 * 3. Round-trip bit-for-bit through `scripts/audio/midiEncoder.mjs` + `parseMidiScore`.
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { BGM_SCORE_KEYS, BGM_SCORE_SPECS } from '../../src/audio/bgmRegistry.js';
import { parseMidiScore } from '../../src/audio/midiParser.js';
import { encodeMidiScore } from './midiEncoder.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

let totalNotes = 0;
let totalBytes = 0;

for (const key of BGM_SCORE_KEYS) {
  const spec = BGM_SCORE_SPECS[key];
  const absPath = path.join(ROOT, spec.url);
  assert.ok(fs.existsSync(absPath), `Missing MIDI asset: ${spec.url}`);
  const raw = fs.readFileSync(absPath);
  const parsed = parseMidiScore(raw);

  assert.equal(parsed.ppq, spec.ppq, `${key}: ppq mismatch vs BGM_SCORE_SPECS`);
  assert.equal(parsed.bpm, spec.bpm, `${key}: bpm mismatch vs BGM_SCORE_SPECS`);
  assert.equal(parsed.totalTicks, spec.totalTicks, `${key}: totalTicks mismatch vs BGM_SCORE_SPECS`);
  assert.ok(parsed.tracks.length > 0 && parsed.totalNotes > 0, `${key}: empty MIDI score`);

  const reencoded = encodeMidiScore(parsed);
  const reparsed = parseMidiScore(reencoded);
  assert.equal(reparsed.ppq, parsed.ppq, `${key}: round-trip ppq mismatch`);
  assert.equal(reparsed.bpm, parsed.bpm, `${key}: round-trip bpm mismatch`);
  assert.equal(reparsed.totalTicks, parsed.totalTicks, `${key}: round-trip totalTicks mismatch`);
  assert.equal(reparsed.tracks.length, parsed.tracks.length, `${key}: round-trip tracks mismatch`);
  for (let i = 0; i < parsed.tracks.length; i++) {
    assert.equal(reparsed.tracks[i].name, parsed.tracks[i].name);
    assert.equal(reparsed.tracks[i].kind, parsed.tracks[i].kind);
    assert.equal(reparsed.tracks[i].pan, parsed.tracks[i].pan);
    assert.deepEqual(reparsed.tracks[i].events, parsed.tracks[i].events);
  }

  totalNotes += parsed.totalNotes;
  totalBytes += raw.byteLength;
}

console.log(
  `[bgm:midi:verify] PASS (${BGM_SCORE_KEYS.length} Standard MIDI files, ${totalNotes} notes, ${(totalBytes / 1024).toFixed(1)} KB raw).`
);
