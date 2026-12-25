import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { flushMicrotasks } from './helpers/asyncWait.mjs';
import { fileURLToPath } from 'node:url';

import {
  AO_UV2_MAGIC,
  AO_UV2_VERSION,
  encodeAoUv2Binary,
  decodeAoUv2Binary,
  setPrecomputedAoUv2Map,
  getPrecomputedAoUv2,
  clearPrecomputedAoUv2Map,
  loadPrecomputedAoUv2,
} from '../src/graphics/aoUv2Binary.js';
import { unwrapAoAtlasGeometries } from '../src/graphics/aoAtlasUnwrapper.js';
import { AO_ENTITY_LAYOUT, getAoEntityUnwrapOpts } from '../src/core/aoAtlasLayout.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createNullTextures } from '../src/graphics/materials.js';
import { prefetchBootAssets, BOOT_PREFETCH_SPEC } from '../src/app/bootPrefetch.js';
import { BOOT_BUDGETS } from '../scripts/check_boot_budgets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UV2_BIN_PATH = path.join(ROOT, 'assets/ao/uv2.bin');

test('IBUV v1 encode/decode round-trips Float32 UV2 buffers bit-exact and rejects corrupt headers', () => {
  const uvA = new Float32Array([0.125, 0.25, 0.5, 0.75, 0.875, 0.9375]);
  const uvB = new Float32Array([0.05, 0.1, 0.2, 0.3]);
  const buf = encodeAoUv2Binary([
    { entityId: 'ent_a', geomHash: '0x1234abcd', ppm: 12.5, uvArrays: [uvA, uvB] },
    { entityId: 'ent_b', geomHash: 0x00ff0011, ppm: 4.25, uvArrays: [uvB] },
  ]);
  const decoded = decodeAoUv2Binary(buf);
  assert.equal(decoded.size, 2);
  const a = decoded.get('ent_a');
  assert.equal(a.geomHash, '0x1234abcd');
  assert.equal(a.ppm, 12.5);
  assert.deepEqual([...a.vertCounts], [3, 2]);
  assert.deepEqual([...a.uvArrays[0]], [...uvA]);
  assert.deepEqual([...a.uvArrays[1]], [...uvB]);
  assert.equal(decoded.get('ent_b').geomHash, '0x00ff0011');

  // Uint8Array view input also supported
  assert.equal(decodeAoUv2Binary(new Uint8Array(buf)).size, 2);

  // Error guards
  assert.throws(() => decodeAoUv2Binary(new ArrayBuffer(4)), /too small/i);
  const badMagic = new ArrayBuffer(16);
  new DataView(badMagic).setUint32(0, 0xdeadbeef, true);
  assert.throws(() => decodeAoUv2Binary(badMagic), /magic/i);
  const badVer = new ArrayBuffer(16);
  const dv = new DataView(badVer);
  dv.setUint32(0, AO_UV2_MAGIC, true);
  dv.setUint32(4, AO_UV2_VERSION + 99, true);
  assert.throws(() => decodeAoUv2Binary(badVer), /version/i);
  const badCount = new ArrayBuffer(16);
  const dvc = new DataView(badCount);
  dvc.setUint32(0, AO_UV2_MAGIC, true);
  dvc.setUint32(4, AO_UV2_VERSION, true);
  dvc.setUint32(8, 0x0fffffff, true);
  assert.throws(() => decodeAoUv2Binary(badCount), /entity count/i);
});

test('loadPrecomputedAoUv2 uses window.__AO_UV2_PROMISE__, fetchImpl fallback, and fails gracefully', async () => {
  clearPrecomputedAoUv2Map();
  assert.equal(getPrecomputedAoUv2('arwing_mk4'), null);

  const sample = encodeAoUv2Binary([
    { entityId: 'demo', geomHash: '0x00000001', ppm: 8, uvArrays: [new Float32Array([0.2, 0.4])] },
  ]);

  // Via fetchImpl (concurrent calls deduplicated to 1 fetch)
  let fetchCount = 0;
  const fetchOnce = async () => {
    fetchCount++;
    return { ok: true, arrayBuffer: async () => sample };
  };
  const [m1, m1Dup] = await Promise.all([
    loadPrecomputedAoUv2('fake/uv2.bin', fetchOnce),
    loadPrecomputedAoUv2('fake/uv2.bin', fetchOnce),
  ]);
  assert.equal(fetchCount, 1);
  assert.equal(m1, m1Dup);
  assert.equal(m1.get('demo').ppm, 8);
  assert.equal(getPrecomputedAoUv2('demo').ppm, 8);
  // Cached hit returns immediately
  const mCached = await loadPrecomputedAoUv2('fake/uv2.bin', async () => {
    throw new Error('should not refetch');
  });
  assert.equal(mCached, m1);

  // Via window.__AO_UV2_PROMISE__
  clearPrecomputedAoUv2Map();
  const prevWin = globalThis.window;
  globalThis.window = { __AO_UV2_PROMISE__: Promise.resolve(sample) };
  try {
    const m2 = await loadPrecomputedAoUv2();
    assert.equal(m2.get('demo').ppm, 8);
  } finally {
    globalThis.window = prevWin;
    clearPrecomputedAoUv2Map();
  }

  // Graceful null on HTTP error / network throw
  assert.equal(await loadPrecomputedAoUv2('bad.bin', async () => ({ ok: false })), null);
  assert.equal(
    await loadPrecomputedAoUv2('bad.bin', async () => {
      throw new Error('offline');
    }),
    null
  );
  setPrecomputedAoUv2Map(null);
  assert.equal(getPrecomputedAoUv2('demo'), null);

  // Slow fetch times out without blocking boot, then still installs cache when it settles
  let resolveSlow;
  const slowFetch = () =>
    new Promise((res) => {
      resolveSlow = () => res({ ok: true, arrayBuffer: async () => sample });
    });
  const timedOut = await loadPrecomputedAoUv2('slow.bin', slowFetch, { timeoutMs: 15 });
  assert.equal(timedOut, null);
  resolveSlow();
  await flushMicrotasks();
  assert.equal(getPrecomputedAoUv2('demo')?.ppm, 8);
  clearPrecomputedAoUv2Map();
});

test('assets/ao/uv2.bin: 0-ULP bit-exact parity & strict CI CPU boot budget on arwing_mk4', () => {
  clearPrecomputedAoUv2Map();
  const raw = fs.readFileSync(UV2_BIN_PATH);
  const tDec0 = performance.now();
  const map = decodeAoUv2Binary(raw);
  const decodeMs = performance.now() - tDec0;
  assert.equal(map.size, Object.keys(AO_ENTITY_LAYOUT).length);
  assert.ok(
    decodeMs <= BOOT_BUDGETS.aoUv2DecodeMaxMs,
    `uv2.bin decode ${decodeMs.toFixed(2)}ms > budget ${BOOT_BUDGETS.aoUv2DecodeMaxMs}ms`
  );

  // Build fresh Arwing hull geometries
  const rig = createArwingRig(createNullTextures());
  const hullGeos = [];
  rig.shipRoot.traverse((o) => {
    if (o.isMesh && o.geometry?.attributes?.aAoUv) hullGeos.push(o.geometry);
  });
  const opts = getAoEntityUnwrapOpts('arwing_mk4');

  // 1) Precomputed binary cache path (1C)
  setPrecomputedAoUv2Map(map);
  const tCache0 = performance.now();
  const resCache = unwrapAoAtlasGeometries(hullGeos, opts);
  const cacheMs = performance.now() - tCache0;
  assert.equal(resCache.fromCache, true);
  const cachedUvs = hullGeos.map((g) => new Float32Array(g.attributes.aAoUv.array));
  assert.ok(
    cacheMs <= BOOT_BUDGETS.arwingUnwrapCacheMaxMs,
    `arwing cached unwrap ${cacheMs.toFixed(2)}ms > budget ${BOOT_BUDGETS.arwingUnwrapCacheMaxMs}ms`
  );

  // 2) Fallback 1B (hintPpm 1-shot) must be 100% bit-exact with uv2.bin and fast
  const t1b0 = performance.now();
  const res1b = unwrapAoAtlasGeometries(hullGeos, { ...opts, skipUv2Cache: true });
  const ms1b = performance.now() - t1b0;
  assert.equal(res1b.fromCache, false);
  assert.ok(
    ms1b <= BOOT_BUDGETS.arwingUnwrapFallbackMaxMs,
    `arwing 1B fallback unwrap ${ms1b.toFixed(2)}ms > budget ${BOOT_BUDGETS.arwingUnwrapFallbackMaxMs}ms`
  );
  for (let i = 0; i < hullGeos.length; i++) {
    assert.deepEqual(hullGeos[i].attributes.aAoUv.array, cachedUvs[i], `1B UV2 drift on geo[${i}]`);
  }

  // 3) Fallback 1A (22-iter binary search without hintPpm) must also be bit-exact
  const res1a = unwrapAoAtlasGeometries(hullGeos, { ...opts, hintPpm: null, skipUv2Cache: true });
  assert.equal(res1a.fromCache, false);
  for (let i = 0; i < hullGeos.length; i++) {
    assert.deepEqual(hullGeos[i].attributes.aAoUv.array, cachedUvs[i], `1A UV2 drift on geo[${i}]`);
  }

  // 4) Vertex-count or geomHash mismatch falls back cleanly instead of applying stale UV2s
  const badMap = new Map(map);
  badMap.set('arwing_mk4', { ...map.get('arwing_mk4'), vertCounts: new Uint32Array([1]) });
  setPrecomputedAoUv2Map(badMap);
  assert.equal(unwrapAoAtlasGeometries(hullGeos, opts).fromCache, false);

  const staleHashMap = new Map(map);
  staleHashMap.set('arwing_mk4', { ...map.get('arwing_mk4'), geomHash: '0xdeadbeef' });
  setPrecomputedAoUv2Map(staleHashMap);
  assert.equal(unwrapAoAtlasGeometries(hullGeos, opts).fromCache, false);
  clearPrecomputedAoUv2Map();
});

test('prefetchBootAssets prefetches uv2.bin and defers Google Fonts until window.load', () => {
  const fetched = [];
  const appended = [];
  let loadCb = null;
  const win = {
    location: { search: '?noattract=1&cloudMode=0' },
    addEventListener(ev, fn) {
      if (ev === 'load') loadCb = fn;
    },
  };
  const doc = {
    readyState: 'loading',
    head: { appendChild: (el) => appended.push(el) },
    createElement: (tag) => ({ tag }),
  };
  prefetchBootAssets(win, doc, async (u) => {
    fetched.push(u);
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
  });
  assert.ok(fetched.includes(BOOT_PREFETCH_SPEC.aoUv2BinUrl));
  assert.ok(win.__AO_UV2_PROMISE__);
  // Fonts must NOT be injected before window.load
  assert.equal(appended.length, 0);
  assert.equal(typeof loadCb, 'function');
  loadCb();
  assert.equal(appended.length, 1);
  assert.equal(appended[0].href, BOOT_PREFETCH_SPEC.googleFontsUrl);
});
