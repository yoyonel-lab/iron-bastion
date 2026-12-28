import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applyAmbientOcclusion, evalGtsoSpecularOcclusion } from '../src/graphics/aoLightingShader.js';
import { applyHorizonDissolve } from '../src/graphics/surfaceFxShader.js';
import { attachCpuReleaseOnUpload, extractRedR8FromTexture } from '../src/graphics/aoTextures.js';
import { finalizeBakedAoAtlasR8 } from '../src/graphics/bakedAoHydration.js';
import { createWaterSoftShadowManager } from '../src/graphics/waterSoftShadows.js';
import { buildHorizonPanoramaTexture } from '../src/graphics/backdrop.js';
import { estimateTextureBytes } from '../src/graphics/vramEstimate.js';
import { clearPrecomputedAoUv2Map, encodeAoUv2Binary, loadPrecomputedAoUv2 } from '../src/graphics/aoUv2Binary.js';
import {
  clearPrecomputedAoBentMap,
  encodeAoBentBinary,
  loadPrecomputedAoBent,
} from '../src/graphics/aoBentBinary.js';
import { createPrecomputedGiSystem } from '../src/graphics/giSystem.js';
import { encodeIbtxPack } from '../src/graphics/proceduralTextureSpecs.js';
import {
  clearPrebakedProceduralTextureCache,
  loadPrebakedProceduralTextures,
} from '../src/graphics/proceduralTexturePrebake.js';
import { buildTextures } from '../src/graphics/proceduralTextures.js';

function evalPolyGtsoJs(nDotV, bentDotR, ao, rough) {
  const fAcosP = (x) =>
    Math.sqrt(Math.max(0, 1 - x)) * (1.5707963 + x * (-0.213301 + x * (0.0779805 - 0.021641 * x)));
  const fAcos = (x) => (x >= 0 ? fAcosP(x) : 3.1415927 - fAcosP(-x));
  const fAtanP = (x) => {
    const inv = x > 1;
    const z = inv ? 1 / x : x;
    const z2 = z * z;
    const a = (z * (1 + 0.372003 * z2)) / (1 + 0.703384 * z2 + 0.043562 * z2 * z2);
    return inv ? 1.5707963 - a : a;
  };
  const a = Math.min(1, Math.max(0, ao));
  if (a <= 0) return 0;
  if (a >= 1) return 1;
  const r = Math.min(1, Math.max(0.0525, rough));
  const nv = Math.min(1, Math.max(0, nDotV));
  const br0 = Math.min(1, Math.max(-1, bentDotR));
  const s = Math.min(1, Math.max(0, (a - 0.95) / 0.05));
  const br = br0 + (Math.max(br0, nv) - br0) * (s * s * (3 - 2 * s));
  const cv = Math.sqrt(Math.max(0, 1 - a));
  const tv = fAcosP(cv);
  const x = r * r * 9.949874;
  const tr = fAtanP(x);
  const cr = 1 / Math.sqrt(1 + x * x);
  const mr = tv >= tr ? 1 : Math.min(1, (1 - cv) / Math.max(1 - cr, 1e-4));
  const t0 = Math.min(
    1,
    Math.max(0, 1 - Math.max(0, fAcos(br) - Math.abs(tv - tr)) / (2 * Math.min(tv, tr) + 1e-5))
  );
  const t1 = Math.min(1, Math.max(0, 1 - Math.max(0, fAcosP(nv) - (1.5707963 - tr)) / (2 * tr + 1e-5)));
  return Math.min(1, Math.max(0, (t0 * t0 * (3 - 2 * t0) * mr) / Math.max(t1 * t1 * (3 - 2 * t1), 1e-4)));
}

function measureMaxGtsoErr() {
  const aoSamples = [];
  for (let k = 0; k <= 20; k++) aoSamples.push(k / 20);
  aoSamples.push(0.96, 0.98, 0.995, 0.9998);
  let maxErr = 0;
  for (let i = 0; i <= 10; i++) {
    for (let j = 0; j <= 20; j++) {
      for (const ao of aoSamples) {
        for (let m = 0; m <= 10; m++) {
          const [nv, br, r] = [i / 10, -1 + j / 10, 0.0525 + (0.9475 * m) / 10];
          maxErr = Math.max(
            maxErr,
            Math.abs(evalGtsoSpecularOcclusion(nv, br, ao, r) - evalPolyGtsoJs(nv, br, ao, r))
          );
        }
      }
    }
  }
  return maxErr;
}

test('Phase 3 (#284): polynomial GTSO shader stays within <= 0.2/255 of exact analytical ATVI Eq.34-35 & guards riverMist', () => {
  const maxErr = measureMaxGtsoErr();
  assert.ok(maxErr * 255 < 0.2, `polynomial GTSO max error ${maxErr * 255}/255 must stay < 0.2/255`);

  const mat = applyHorizonDissolve(applyAmbientOcclusion(new THREE.MeshStandardMaterial()));
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <metalnessmap_fragment>\n#include <lights_physical_fragment>\n#include <aomap_fragment>\n#include <fog_fragment>\n#include <opaque_fragment>',
  };
  mat.onBeforeCompile(shader, null);
  assert.ok(shader.fragmentShader.includes('_gtsoAcosP(') && shader.fragmentShader.includes('_gtsoAtanP('));
  assert.ok(!shader.fragmentShader.includes('acos(') && !shader.fragmentShader.includes('atan('));
  assert.ok(shader.fragmentShader.includes('vHorizonDist>uRiverMistParams.w'));
});

test('Phase 3 (#284): attachCpuReleaseOnUpload frees DataTexture & mipmap CPU bytes while preserving VRAM dimensions', async () => {
  const rgba = new Uint8Array(16 * 16 * 4).fill(200);
  const raw = new THREE.DataTexture(rgba, 16, 16, THREE.RGBAFormat);
  const ao = finalizeBakedAoAtlasR8(raw, 'test_ao', { mipmaps: true });
  const bytesBefore = estimateTextureBytes(ao);
  assert.ok(bytesBefore > 0);
  assert.ok(ao.image.data instanceof Uint8Array);
  assert.equal(typeof ao.onUpdate, 'function');
  ao.onUpdate(ao);
  assert.equal(ao.image.data, null);
  assert.equal(ao.source.dataReady, false);
  assert.ok(ao.mipmaps.every((m) => m.data === null));
  assert.equal(ao.onUpdate, null);
  assert.equal(estimateTextureBytes(ao), bytesBefore, 'VRAM dimension estimate preserved after CPU release');

  // Water soft-shadow R8 texture attaches CPU release on upload
  const mgr = createWaterSoftShadowManager({
    loader: async () => new THREE.DataTexture(new Uint8Array(8 * 8 * 4).fill(180), 8, 8, THREE.RGBAFormat),
  });
  mgr.setTarget(1, 1, { instant: true });
  await mgr.whenReady();
  const wsTex = mgr.getActiveTexture();
  assert.equal(typeof wsTex.onUpdate, 'function');
  const wsBytes = estimateTextureBytes(wsTex);
  wsTex.onUpdate(wsTex);
  assert.equal(wsTex.image.data, null);
  assert.equal(estimateTextureBytes(wsTex), wsBytes);
  mgr.dispose();

  // Horizon panorama defers CPU release until all 3 strips are hydrated
  const panoDef = buildHorizonPanoramaTexture(16, 8, { deferBiomeStrips: true });
  assert.equal(panoDef.onUpdate, null);
  panoDef.userData.hydrateStrip(1);
  assert.equal(panoDef.onUpdate, null);
  panoDef.userData.hydrateStrip(2);
  assert.equal(typeof panoDef.onUpdate, 'function');
  panoDef.onUpdate(panoDef);
  assert.equal(panoDef.image.data, null);
  assert.equal(panoDef.source.dataReady, false);
  panoDef.userData.rehydrateCpu();
  assert.ok(panoDef.image.data instanceof Uint8Array);
  assert.equal(panoDef.image.data.length, 16 * 8 * 12);
  assert.equal(panoDef.source.dataReady, true);

  // Non-DataTexture is returned untouched
  const plain = new THREE.Texture();
  assert.equal(attachCpuReleaseOnUpload(plain), plain);
  assert.equal(plain.onUpdate, null);

  // Readback canvas shrinks to 1x1 after extractRedR8FromTexture, even if getImageData throws
  const prevDoc = globalThis.document;
  let shouldThrow = false;
  const noop = () => {};
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      clearRect: noop,
      drawImage: noop,
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      stroke: noop,
      createLinearGradient: () => ({ addColorStop: noop }),
      getImageData: (_x, _y, w, h) => {
        if (shouldThrow) throw new Error('tainted');
        return { data: new Uint8Array(w * h * 4).fill(90) };
      },
    }),
  };
  globalThis.document = /** @type {any} */ ({ createElement: () => fakeCanvas });
  try {
    extractRedR8FromTexture(new THREE.Texture({ width: 32, height: 16 }), { mipmaps: false });
    assert.equal(fakeCanvas.width, 1);
    assert.equal(fakeCanvas.height, 1);
    shouldThrow = true;
    assert.throws(() => extractRedR8FromTexture(new THREE.Texture({ width: 32, height: 16 }), { mipmaps: false }));
    assert.equal(fakeCanvas.width, 1);
    assert.equal(fakeCanvas.height, 1);

    // Late setPrebakedSector3 after S3 hydrated is ignored and disposes incoming textures
    shouldThrow = false;
    const reg = buildTextures({ size: 16, deferSector3: false });
    assert.equal(reg._meta.s3Hydrated, true);
    let disposed = false;
    let closed = false;
    const lateTex = new THREE.Texture({ close: () => (closed = true) });
    lateTex.dispose = () => (disposed = true);
    reg._meta.setPrebakedSector3({ foliageMap: lateTex });
    assert.equal(closed, true);
    assert.equal(disposed, true);
    assert.notEqual(reg.foliageMap, lateTex);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('Phase 3 (#284): boot prefetch promises and wave-2 bitmapCache are cleared after consumption', async () => {
  const prevWin = globalThis.window;
  clearPrecomputedAoUv2Map();
  clearPrecomputedAoBentMap();
  clearPrebakedProceduralTextureCache();
  const uv2Buf = encodeAoUv2Binary([
    { entityId: 'demo', geomHash: '0x00000001', ppm: 8, uvArrays: [new Float32Array([0, 0, 1, 1])] },
  ]);
  const bentBuf = encodeAoBentBinary([
    { entityId: 'demo', geomHash: '0x00000001', bentArrays: [new Int16Array([1, 0, 1, 0])] },
  ]);
  const fakeWin = {
    __AO_UV2_PROMISE__: Promise.resolve(uv2Buf),
    __AO_BENT_PROMISE__: Promise.resolve(bentBuf),
    __GI_PREBAKED_PROMISE__: Promise.resolve(null),
  };
  globalThis.window = /** @type {any} */ (fakeWin);
  try {
    await loadPrecomputedAoUv2('unused', null, { timeoutMs: 0 });
    await loadPrecomputedAoBent('unused', null, { timeoutMs: 0 });
    const gi = createPrecomputedGiSystem({ autoLoad: true });
    await gi.readyPromise;
    await Promise.resolve();
    assert.equal('__AO_UV2_PROMISE__' in fakeWin, false);
    assert.equal('__AO_BENT_PROMISE__' in fakeWin, false);
    assert.equal('__GI_PREBAKED_PROMISE__' in fakeWin, false);
    gi.dispose();

    // Wave-2 bitmapCache drops consumed entry so next fetch re-reads rather than pinning ImageBitmaps
    const pack = encodeIbtxPack([{ key: 'foliageMap', bytes: new Uint8Array([1, 2, 3]) }]);
    let fetches = 0;
    const fetchImpl = async () => ((fetches += 1), { ok: true, arrayBuffer: async () => pack.buffer });
    const decodeBitmap = async () => ({ width: 4, height: 4 });
    const m1 = await loadPrebakedProceduralTextures({ size: 256, wave: 2, fetchImpl, decodeBitmap, win: {} });
    const m2 = await loadPrebakedProceduralTextures({ size: 256, wave: 2, fetchImpl, decodeBitmap, win: {} });
    assert.ok(m1?.foliageMap && m2?.foliageMap);
    assert.equal(fetches, 2, 'consumed wave-2 bitmapCache entry must be evicted after materialization');
  } finally {
    globalThis.window = prevWin;
    clearPrecomputedAoUv2Map();
    clearPrecomputedAoBentMap();
    clearPrebakedProceduralTextureCache();
  }
});
