import test from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { renderQr, pickLanAddresses, buildEndpoints, parseArgs } from '../scripts/lib/qr.mjs';

const SCALE = 6;

function asciiRows(lines) {
  return lines.map((line) => {
    const cells = [];
    for (let i = 0; i < line.length; i += 2) cells.push(line.slice(i, i + 2) === '##');
    return cells;
  });
}

function blockRows(lines) {
  return lines.flatMap((line) => [
    [...line].map((c) => c === '\u2580' || c === '\u2588'),
    [...line].map((c) => c === '\u2584' || c === '\u2588'),
  ]);
}

/** Rebuilds a scannable bitmap from the exact terminal text a user would see. */
function toBitmap(text, mode, invert) {
  const lines = text.split('\n');
  const rows = mode === 'ascii' ? asciiRows(lines) : blockRows(lines);
  const h = rows.length;
  const w = rows[0].length;
  const data = new Uint8ClampedArray(w * SCALE * h * SCALE * 4);
  for (let y = 0; y < h * SCALE; y++) {
    for (let x = 0; x < w * SCALE; x++) {
      const lit = rows[Math.floor(y / SCALE)][Math.floor(x / SCALE)];
      // Lit cells are the light modules unless inverted (light terminal: lit cells are ink).
      const light = invert ? !lit : lit;
      const v = light ? 255 : 0;
      const i = (y * w * SCALE + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return { data, width: w * SCALE, height: h * SCALE };
}

const URLS = [
  'http://192.168.1.42:8080/index.html',
  'http://192.168.1.42:8080/index.html?touch=1',
  'http://192.168.1.42:8080/index.html?touch=1#boss',
  'https://2026-pydbsrt.fr/iron-bastion/index.html?touch=1',
];

for (const mode of ['blocks', 'ascii']) {
  for (const invert of [false, true]) {
    test(`renderQr(${mode}, invert=${invert}) output decodes back to the exact URL`, () => {
      for (const url of URLS) {
        const text = renderQr(url, { mode, invert });
        const bmp = toBitmap(text, mode, invert);
        const decoded = jsQR(bmp.data, bmp.width, bmp.height);
        assert.ok(decoded, `no QR found for ${url}`);
        assert.equal(decoded.data, url);
      }
    });
  }
}

test('blocks mode is compact (half the lines of ascii) and ascii mode is pure ASCII', () => {
  const url = URLS[1];
  const blocks = renderQr(url, { mode: 'blocks' }).split('\n');
  const ascii = renderQr(url, { mode: 'ascii' });
  assert.ok(blocks.length * 2 >= ascii.split('\n').length - 1);
  assert.ok(blocks.length * 2 <= ascii.split('\n').length + 1);
  assert.ok(/^[ #\n]+$/.test(ascii));
});

test('pickLanAddresses keeps physical IPv4 only (numeric and string family)', () => {
  const found = pickLanAddresses({
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    docker0: [{ family: 'IPv4', internal: false, address: '172.17.0.1' }],
    virbr0: [{ family: 'IPv4', internal: false, address: '192.168.122.1' }],
    wlan0: [
      { family: 'IPv6', internal: false, address: 'fe80::1' },
      { family: 'IPv4', internal: false, address: '192.168.1.42' },
    ],
    eth0: [{ family: 4, internal: false, address: '10.0.0.5' }],
    down0: undefined,
    tun0: [{ family: 'IPv4', internal: true, address: '10.8.0.2' }],
  });
  assert.deepEqual(found, [
    { name: 'wlan0', address: '192.168.1.42' },
    { name: 'eth0', address: '10.0.0.5' },
  ]);
});

test('buildEndpoints normalises the base URL and exposes auto / touch / boss', () => {
  const eps = buildEndpoints('http://10.0.0.5:8080');
  assert.deepEqual(
    eps.map((e) => e.key),
    ['auto', 'touch', 'boss']
  );
  assert.equal(eps[0].url, 'http://10.0.0.5:8080/index.html');
  assert.equal(eps[1].url, 'http://10.0.0.5:8080/index.html?touch=1');
  assert.equal(eps[2].url, 'http://10.0.0.5:8080/index.html?touch=1#boss');
  assert.equal(buildEndpoints('https://x.fr/game/')[0].url, 'https://x.fr/game/index.html');
});

test('parseArgs handles flags, env defaults and rejects unknown arguments', () => {
  const d = parseArgs([], {});
  assert.deepEqual(
    { port: d.port, host: d.host, prod: d.prod, mode: d.mode, invert: d.invert, only: d.only },
    { port: 8080, host: null, prod: false, mode: 'blocks', invert: false, only: null }
  );
  assert.equal(d.prodUrl, 'https://2026-pydbsrt.fr/iron-bastion/');

  const o = parseArgs(
    ['--prod', '--ascii', '--invert', '--port', '9000', '--host', '10.1.1.1', '--only', 'boss'],
    { O2SWITCH_URL: 'https://example.org/g/' }
  );
  assert.equal(o.prod, true);
  assert.equal(o.mode, 'ascii');
  assert.equal(o.invert, true);
  assert.equal(o.port, 9000);
  assert.equal(o.host, '10.1.1.1');
  assert.equal(o.only, 'boss');
  assert.equal(o.prodUrl, 'https://example.org/g/');

  assert.equal(parseArgs([], { PORT: '8123' }).port, 8123);
  assert.throws(() => parseArgs(['--nope']), /Unknown argument/);
});
