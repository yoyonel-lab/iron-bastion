import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { LAST_REPLAY_STORAGE_KEY, LIVE_FLAG, encodeReplayBinary, quantizeAxis } from '../src/core/replayFormat.js';
import {
  extractWalRecords,
  findLatestBrowserReplay,
  findLatestDownloadedReplay,
  scanBufferForIbr2,
  uncompressSnappyBlock,
  unpackIbr2Bytes,
} from '../scripts/lib/leveldb_ibr2.mjs';

function makeSampleRawIbr2(seed = 42, recordedAt = '2026-12-02T10:00:00.000Z') {
  return encodeReplayBinary({
    seed,
    startLevel: 1,
    tickHz: 60,
    totalTicks: 2,
    meta: { buildVersion: '0.5.0', commitShort: 'ec5df82', recordedAt, finalScore: 1200 },
    sx: new Int16Array([0, quantizeAxis(0.5)]),
    sy: new Int16Array([0, 0]),
    boost: new Uint8Array([0, 255]),
    brake: new Uint8Array([0, 0]),
    flags: new Uint16Array([LIVE_FLAG.FIRE, LIVE_FLAG.BOMB]),
  });
}

function makeWalRecord(payload, type = 1) {
  const out = Buffer.alloc(7 + payload.length);
  out[4] = payload.length & 0xff;
  out[5] = (payload.length >>> 8) & 0xff;
  out[6] = type;
  payload.copy(out, 7);
  return out;
}

test('leveldb_ibr2: uncompressSnappyBlock decodes literals and back-reference copies', () => {
  // Uncompressed length = 10 ("ABCDABCDAB"): literal 4 ("ABCD") + copy-1 len=6 offset=4
  // Literal tag: (len-1)<<2 | 0 = 3<<2 = 0x0c; Copy-1 tag: ((len-4)<<2) | 1 = (2<<2)|1 = 0x09, offset=4
  const encoded = new Uint8Array([10, 0x0c, 65, 66, 67, 68, 0x09, 4]);
  const decoded = uncompressSnappyBlock(encoded);
  assert.equal(Buffer.from(decoded).toString('ascii'), 'ABCDABCDAB');
  assert.equal(uncompressSnappyBlock(new Uint8Array([0])), null);
});

test('leveldb_ibr2: unpackIbr2Bytes handles both gzip-wrapped and raw IBR2 payloads', () => {
  const raw = makeSampleRawIbr2(99);
  const gz = gzipSync(raw);

  const fromRaw = unpackIbr2Bytes(raw);
  assert.equal(fromRaw.wasGzip, false);
  assert.equal(fromRaw.decoded.seed, 99);

  const fromGz = unpackIbr2Bytes(gz);
  assert.equal(fromGz.wasGzip, true);
  assert.equal(fromGz.decoded.seed, 99);
  assert.deepEqual([...fromGz.raw], [...raw]);
});

test('leveldb_ibr2: extractWalRecords reassembles fragmented records and scanBufferForIbr2 decodes them', () => {
  const raw = makeSampleRawIbr2(777);
  const b64 = gzipSync(raw).toString('base64');
  const fullEntry = Buffer.from(`_http://127.0.0.1:8080\x00\x01${LAST_REPLAY_STORAGE_KEY}\x01${b64}`, 'latin1');
  const split = Math.floor(fullEntry.length / 2);
  const walBuf = Buffer.concat([
    makeWalRecord(fullEntry.subarray(0, split), 2), // FIRST
    makeWalRecord(fullEntry.subarray(split), 4), // LAST
  ]);

  const records = extractWalRecords(walBuf);
  assert.equal(records.length, 1);
  const hits = scanBufferForIbr2(records[0]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].decoded.seed, 777);
  assert.equal(hits[0].wasGzip, true);
});

test('leveldb_ibr2: findLatestBrowserReplay picks newest recordedAt across WAL files & findLatestDownloadedReplay reads .ibr2', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-leveldb-test-'));
  try {
    const olderB64 = Buffer.from(makeSampleRawIbr2(101, '2026-12-01T10:00:00.000Z')).toString('base64');
    const newerB64 = gzipSync(makeSampleRawIbr2(202, '2026-12-02T12:00:00.000Z')).toString('base64');

    fs.writeFileSync(
      path.join(tmpDir, '000001.log'),
      makeWalRecord(Buffer.from(`${LAST_REPLAY_STORAGE_KEY}\x01${olderB64}`, 'latin1'), 1)
    );
    fs.writeFileSync(
      path.join(tmpDir, '000002.log'),
      makeWalRecord(Buffer.from(`${LAST_REPLAY_STORAGE_KEY}\x01${newerB64}`, 'latin1'), 1)
    );

    const best = findLatestBrowserReplay([tmpDir]);
    assert.ok(best);
    assert.equal(best.decoded.seed, 202);
    assert.equal(best.source, 'browser-leveldb');

    const dlPath = path.join(tmpDir, 'iron-bastion-303-2t.ibr2');
    fs.writeFileSync(dlPath, gzipSync(makeSampleRawIbr2(303)));
    const dl = findLatestDownloadedReplay(tmpDir);
    assert.ok(dl);
    assert.equal(dl.decoded.seed, 303);
    assert.equal(dl.source, 'downloads');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
