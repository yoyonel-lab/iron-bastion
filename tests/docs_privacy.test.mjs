import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSensitiveInText, sanitizeBenchmarksHistory, scanDocsPrivacy } from '../scripts/sanitize_docs.mjs';

test('D2: sanitize_docs redacts private LAN IPs, local paths, and passes repository audit', () => {
  assert.equal(redactSensitiveInText('adb 192.168.1.42:5555 /home/alice/repo'), 'adb adb-device <home>/repo');

  const cleaned = sanitizeBenchmarksHistory({
    runs: [
      { device: { serial: '192.168.16.54:38899', model: '23090RA98G' } },
      { device: { serial: 'R5CT123456', model: 'USB' } },
    ],
  });
  assert.equal(cleaned.runs[0].device.serial, 'adb-device');
  assert.equal(cleaned.runs[1].device.serial, 'R5CT123456');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-priv-'));
  try {
    fs.mkdirSync(path.join(tmp, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'docs/leak.md'), 'host 10.0.0.5\n');
    const hits = scanDocsPrivacy(tmp);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].rule, 'private-ip');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const repoRoot = path.resolve(import.meta.dirname, '..');
  assert.deepEqual(scanDocsPrivacy(repoRoot), []);
});
