import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { decodeReplayBinary, isGzipBytes } from '../../src/core/replayFormat.js';

/** Synchronously reads and decodes a raw or gzip-compressed `.ibr2` file in Node scripts/tests. */
export function readIbr2FileSync(filePath) {
  const bytes = fs.readFileSync(filePath);
  const raw = isGzipBytes(bytes) ? gunzipSync(bytes) : bytes;
  const decoded = decodeReplayBinary(raw);
  return {
    ...decoded,
    mode: decoded.meta?.mode || null,
    stopAfterLevel: decoded.meta?.stopAfterLevel || null,
    expected: decoded.meta?.expected || null,
  };
}
