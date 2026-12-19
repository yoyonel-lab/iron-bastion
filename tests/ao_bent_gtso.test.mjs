import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import {
  AO_BENT_MAGIC,
  AO_BENT_VERSION,
  encodeOctahedralI16,
  decodeOctahedralI16,
  encodeAoBentBinary,
  decodeAoBentBinary,
  setPrecomputedAoBentMap,
  getPrecomputedAoBent,
  clearPrecomputedAoBentMap,
  loadPrecomputedAoBent,
} from '../src/graphics/aoBentBinary.js';
import {
  GTSO_SPEC,
  evalGtsoSpecularOcclusion,
  applyAmbientOcclusion,
  setActiveGiShaderMode,
} from '../src/graphics/aoLightingShader.js';
import { unwrapAoAtlasGeometries } from '../src/graphics/aoAtlasUnwrapper.js';
import { AO_ENTITY_LAYOUT, getAoEntityUnwrapOpts } from '../src/core/aoAtlasLayout.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createNullTextures } from '../src/graphics/materials.js';
import { prefetchBootAssets, BOOT_PREFETCH_SPEC } from '../src/app/bootPrefetch.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BENT_BIN_PATH = path.join(ROOT, 'assets/ao/bent.bin');

test('Octahedral Int16x2 encode/decode round-trips all octants accurately and reserves (0,0)', () => {
  const dirs = [
    [0, 0, 1],
    [0, 0, -1],
    [0, 1, 0],
    [0, -1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0.57735, 0.57735, 0.57735],
    [-0.57735, 0.57735, -0.57735],
    [0.25, -0.6, 0.75993],
    [0, 0, 0], // degenerate zero vector guard
  ];
  for (const [nx, ny, nz] of dirs) {
    const [ix, iy] = encodeOctahedralI16(nx, ny, nz);
    assert.ok(ix !== 0 || iy !== 0, 'sentinel (0,0) must never be emitted');
    assert.ok(ix >= -32767 && ix <= 32767 && iy >= -32767 && iy <= 32767);
    const [rx, ry, rz] = decodeOctahedralI16(ix, iy);
    if (nx !== 0 || ny !== 0 || nz !== 0) {
      const dot = nx * rx + ny * ry + nz * rz;
      assert.ok(dot > 0.9999, `octahedral error too high for (${nx},${ny},${nz}): dot=${dot}`);
    }
  }
});

test('IBBN v1 encode/decode round-trips Int16x2 bent normal buffers bit-exact and rejects corrupt inputs', () => {
  const bA = new Int16Array([100, -200, 32767, -32767, 1, 0]);
  const bB = new Int16Array([-512, 1024, 2048, -4096]);
  const buf = encodeAoBentBinary([
    { entityId: 'ent_a', geomHash: '0x1234abcd', bentArrays: [bA, bB] },
    { entityId: 'ent_b', geomHash: 0x00ff0011, bentArrays: [bB] },
  ]);
  const decoded = decodeAoBentBinary(buf);
  assert.equal(decoded.size, 2);
  const a = decoded.get('ent_a');
  assert.equal(a.geomHash, '0x1234abcd');
  assert.deepEqual([...a.vertCounts], [3, 2]);
  assert.deepEqual([...a.bentArrays[0]], [...bA]);
  assert.deepEqual([...a.bentArrays[1]], [...bB]);
  assert.equal(decoded.get('ent_b').geomHash, '0x00ff0011');
  assert.equal(decodeAoBentBinary(new Uint8Array(buf)).size, 2);

  assert.throws(() => decodeAoBentBinary(new ArrayBuffer(4)), /too small/i);
  const badMagic = new ArrayBuffer(16);
  new DataView(badMagic).setUint32(0, 0xdeadbeef, true);
  assert.throws(() => decodeAoBentBinary(badMagic), /magic/i);
  const badVer = new ArrayBuffer(16);
  new DataView(badVer).setUint32(0, AO_BENT_MAGIC, true);
  new DataView(badVer).setUint32(4, AO_BENT_VERSION + 7, true);
  assert.throws(() => decodeAoBentBinary(badVer), /version/i);
  const badCount = new ArrayBuffer(16);
  const dv = new DataView(badCount);
  dv.setUint32(0, AO_BENT_MAGIC, true);
  dv.setUint32(4, AO_BENT_VERSION, true);
  dv.setUint32(8, 0x0fffffff, true);
  assert.throws(() => decodeAoBentBinary(badCount), /entity count/i);
});

test('loadPrecomputedAoBent uses window.__AO_BENT_PROMISE__, deduplicates fetches, and fails safely', async () => {
  clearPrecomputedAoBentMap();
  assert.equal(getPrecomputedAoBent('arwing_mk4'), null);
  const sample = encodeAoBentBinary([
    { entityId: 'demo', geomHash: '0x00000001', bentArrays: [new Int16Array([120, -240])] },
  ]);

  let fetchCount = 0;
  const fetchOnce = async () => {
    fetchCount++;
    return { ok: true, arrayBuffer: async () => sample };
  };
  const [m1, m2] = await Promise.all([
    loadPrecomputedAoBent('fake/bent.bin', fetchOnce),
    loadPrecomputedAoBent('fake/bent.bin', fetchOnce),
  ]);
  assert.equal(fetchCount, 1);
  assert.equal(m1, m2);
  assert.equal(getPrecomputedAoBent('demo').bentArrays[0][0], 120);

  clearPrecomputedAoBentMap();
  const prevWin = globalThis.window;
  globalThis.window = { __AO_BENT_PROMISE__: Promise.resolve(sample) };
  try {
    const mw = await loadPrecomputedAoBent();
    assert.equal(mw.get('demo').bentArrays[0][1], -240);
  } finally {
    globalThis.window = prevWin;
    clearPrecomputedAoBentMap();
  }

  assert.equal(await loadPrecomputedAoBent('bad.bin', async () => ({ ok: false })), null);
  assert.equal(
    await loadPrecomputedAoBent('bad.bin', async () => {
      throw new Error('offline');
    }),
    null
  );
  setPrecomputedAoBentMap(null);
  assert.equal(getPrecomputedAoBent('demo'), null);
});

test('assets/ao/bent.bin: valid IBBN v1 coverage, Arwing attribute attachment & prefetch wiring', () => {
  clearPrecomputedAoBentMap();
  const raw = fs.readFileSync(BENT_BIN_PATH);
  const t0 = performance.now();
  const map = decodeAoBentBinary(raw);
  const decodeMs = performance.now() - t0;
  assert.equal(map.size, Object.keys(AO_ENTITY_LAYOUT).length);
  assert.ok(decodeMs <= 30, `bent.bin decode ${decodeMs.toFixed(2)}ms > 30ms`);

  const rig = createArwingRig(createNullTextures());
  const hullGeos = [];
  rig.shipRoot.traverse((o) => {
    if (o.isMesh && o.geometry?.attributes?.aAoUv) hullGeos.push(o.geometry);
  });
  setPrecomputedAoBentMap(map);
  unwrapAoAtlasGeometries(hullGeos, getAoEntityUnwrapOpts('arwing_mk4'));
  for (let i = 0; i < hullGeos.length; i++) {
    const attr = hullGeos[i].attributes.aBentOct;
    assert.ok(attr, `arwing_mk4 geo[${i}] missing aBentOct`);
    assert.equal(attr.itemSize, 2);
    assert.equal(attr.normalized, true);
    assert.ok(attr.array instanceof Int16Array);
  }
  clearPrecomputedAoBentMap();

  const fetched = [];
  const win = { location: { search: '?noattract=1&cloudMode=0' }, addEventListener() {} };
  const doc = { readyState: 'loading', head: { appendChild() {} }, createElement: (t) => ({ t }) };
  prefetchBootAssets(win, doc, async (u) => {
    fetched.push(u);
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
  });
  assert.ok(fetched.includes(BOOT_PREFETCH_SPEC.aoBentBinUrl));
  assert.ok(win.__AO_BENT_PROMISE__);
});

function assertGtsoMonotonicAo(nv, br, r) {
  let prev = -1;
  for (let ao = 0; ao <= 1.001; ao += 0.05) {
    const val = evalGtsoSpecularOcclusion(nv, br, Math.min(1, ao), r);
    assert.ok(Number.isFinite(val) && val >= 0 && val <= 1, `invalid GTSO value ${val}`);
    assert.ok(val >= prev - 1e-9, `non-monotonic in ao at (${nv},${br},${ao},${r}): ${val} < ${prev}`);
    prev = val;
  }
}

function assertGtsoMonotonicBentDotR(nv, ao, r) {
  let prevBr = -1;
  for (let br = -1; br <= 1.001; br += 0.05) {
    const val = evalGtsoSpecularOcclusion(nv, Math.min(1, br), ao, r);
    assert.ok(val >= prevBr - 1e-9, `non-monotonic in bentDotR: ${val} < ${prevBr}`);
    prevBr = val;
  }
}

function assertGtsoShaderMode(mode) {
  setActiveGiShaderMode(mode);
  const mat = applyAmbientOcclusion(new THREE.MeshStandardMaterial());
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <metalnessmap_fragment>\n#include <lights_physical_fragment>\n#include <aomap_fragment>\n#include <opaque_fragment>',
  };
  mat.onBeforeCompile(shader);
  assert.ok(shader.vertexShader.includes('attribute vec2 aBentOct;'));
  assert.ok(shader.vertexShader.includes('_decodeOctNormal(aBentOct)'));
  assert.ok(shader.vertexShader.includes('varying vec3 vStaticShadowPos,vStaticShadowNorm,vBentNormW;'));
  if (mode === 'vertex') {
    assert.ok(shader.vertexShader.includes('evalPrecomputedGi(vStaticShadowPos,vBentNormW)'));
  } else {
    assert.ok(shader.fragmentShader.includes('evalPrecomputedGi(vStaticShadowPos,_bentGiN)'));
  }
  assert.ok(shader.fragmentShader.includes('evalGtsoSpecularOcclusion('));
  assert.ok(shader.fragmentShader.includes('*_indirectSpecShadowOcc'));
  assert.equal(mat.customProgramCacheKey(), 'pbr-ao-v1-1.00');
}

test('GTSO analytical cone-cone (ATVI-TR-19-01 App. C): bounds, strict monotonicity, directional selectivity, 0 NaN & shader injection', () => {
  assert.ok(GTSO_SPEC.formula.includes('ATVI-TR-19-01'));
  for (let r = 0.05; r <= 1.001; r += 0.15) {
    for (let nv = 0; nv <= 1.001; nv += 0.25) {
      for (let br = -1; br <= 1.001; br += 0.25) {
        assert.equal(evalGtsoSpecularOcclusion(nv, br, 0, r), 0, 'ao=0 must give 0');
        assert.ok(Math.abs(evalGtsoSpecularOcclusion(nv, br, 1, r) - 1) <= 1e-6, 'ao=1 must give 1');
        assertGtsoMonotonicAo(nv, br, r);
      }
      for (const ao of [0.2, 0.5, 0.8]) assertGtsoMonotonicBentDotR(nv, ao, r);
    }
  }
  assert.ok(Number.isFinite(evalGtsoSpecularOcclusion(NaN, NaN, NaN, NaN)));

  const aligned = evalGtsoSpecularOcclusion(0.7, 0.95, 0.45, 0.18);
  const occluded = evalGtsoSpecularOcclusion(0.7, 0.2, 0.45, 0.18);
  assert.ok(aligned > 0.9 && occluded < 0.05, `expected directional selectivity, got ${aligned} vs ${occluded}`);

  assertGtsoShaderMode('frag');
  assertGtsoShaderMode('vertex');
  setActiveGiShaderMode('frag');
});
