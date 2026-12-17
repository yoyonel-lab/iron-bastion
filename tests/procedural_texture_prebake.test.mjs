import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

import {
  PROC_TEX_SIZES,
  getProcTexSpecsForWave,
  buildProcTexPackUrl,
  encodeIbtxPack,
  decodeIbtxPack,
  resolvePrefetchProcTexSize,
} from '../src/graphics/proceduralTextureSpecs.js';

import {
  prefetchPrebakedProceduralWave,
  loadPrebakedProceduralTextures,
  clearPrebakedProceduralTextureCache,
} from '../src/graphics/proceduralTexturePrebake.js';

import {
  buildTextures,
  attachPrebakedSector3Textures,
  hydrateDeferredTextures,
} from '../src/graphics/textures.js';
import { prefetchBootAssets } from '../src/app/bootPrefetch.js';

function makeFakePack(wave) {
  const entries = getProcTexSpecsForWave(wave).map((s) => ({
    key: s.key,
    bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
  }));
  return encodeIbtxPack(entries);
}

describe('proceduralTexturePrebake & Specs Unit Tests', () => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  const origCreateImageBitmap = globalThis.createImageBitmap;
  const origDocument = globalThis.document;

  before(() => {
    globalThis.window = {
      location: { search: '' },
      localStorage: { getItem: () => null },
      matchMedia: () => ({ matches: false }),
    };
    const noop = () => {};
    globalThis.document = {
      createElement: (tagName) => {
        if (tagName === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              drawImage: noop,
              strokeRect: noop,
              getImageData: (_x, _y, w, h) => ({
                data: new Uint8Array(w * h * 4).fill(128),
              }),
              fillRect: noop,
              clearRect: noop,
              beginPath: noop,
              moveTo: noop,
              lineTo: noop,
              closePath: noop,
              stroke: noop,
              createLinearGradient: () => ({ addColorStop: noop }),
            }),
          };
        }
        return {};
      },
    };
  });

  after(() => {
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
    globalThis.createImageBitmap = origCreateImageBitmap;
    globalThis.document = origDocument;
    clearPrebakedProceduralTextureCache();
  });

  it('1. proceduralTextureSpecs & IBTX codec behavior', () => {
    assert.deepEqual(PROC_TEX_SIZES, [256, 128]);
    assert.equal(getProcTexSpecsForWave(1).length > 0, true);
    assert.equal(getProcTexSpecsForWave(2).length > 0, true);
    assert.equal(buildProcTexPackUrl(1, 256), 'assets/textures/proc/w1-256.ibtx');

    const packed = encodeIbtxPack([
      { key: 'a', bytes: new Uint8Array([1, 2, 3]) },
      { key: 'b', bytes: new Uint8Array([4, 5]) },
    ]);
    const decoded = decodeIbtxPack(packed);
    assert.equal(decoded.size, 2);
    assert.deepEqual([...decoded.get('a')], [1, 2, 3]);
    assert.deepEqual([...decoded.get('b')], [4, 5]);
    assert.equal(decodeIbtxPack(new Uint8Array([0, 1, 2])), null);
    assert.equal(decodeIbtxPack(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0])), null);

    assert.equal(resolvePrefetchProcTexSize(null), 256);
    assert.equal(
      resolvePrefetchProcTexSize({
        location: { search: '' },
        matchMedia: () => ({ matches: false }),
        localStorage: { getItem: () => JSON.stringify({ preset: 'MOBILE' }) },
      }),
      128
    );
    assert.equal(
      resolvePrefetchProcTexSize({
        location: { search: '' },
        matchMedia: () => ({ matches: true }),
        localStorage: { getItem: () => null },
      }),
      128
    );
    assert.equal(
      resolvePrefetchProcTexSize({
        location: { search: '' },
        matchMedia: () => ({ matches: false }),
        localStorage: { getItem: () => 'not-json' },
      }),
      256
    );
  });

  it('2. proceduralTexturePrebake caching, failures & decoding', async () => {
    clearPrebakedProceduralTextureCache();
    const w1Pack = makeFakePack(1);
    const w2Pack = makeFakePack(2);

    const fakeFetch = async (url) => {
      if (url.includes('404')) return { ok: false, status: 404 };
      const pack = url.includes('w2-') ? w2Pack : w1Pack;
      return {
        ok: true,
        arrayBuffer: async () => pack.buffer.slice(pack.byteOffset, pack.byteOffset + pack.byteLength),
      };
    };
    const fakeDecodeBitmap = async () => ({
      width: 4,
      height: 4,
      data: new Uint8Array(64).fill(128),
    });

    assert.equal(await loadPrebakedProceduralTextures({ size: 999, fetchImpl: fakeFetch }), null);
    assert.equal(
      await loadPrebakedProceduralTextures({
        size: 256,
        wave: 1,
        baseUrl: 'assets/textures/proc-404/',
        fetchImpl: async () => {
          throw new Error('network');
        },
        decodeBitmap: fakeDecodeBitmap,
      }),
      null
    );
    assert.equal(
      await loadPrebakedProceduralTextures({
        size: 256,
        wave: 1,
        baseUrl: 'assets/textures/proc-http404/',
        fetchImpl: fakeFetch,
        decodeBitmap: fakeDecodeBitmap,
      }),
      null
    );
    globalThis.createImageBitmap = async () => ({ width: 2, height: 2, data: new Uint8Array(16).fill(64) });
    assert.equal(
      (
        await loadPrebakedProceduralTextures({
          size: 128,
          wave: 1,
          timeoutMs: 0,
          fetchImpl: fakeFetch,
        })
      )?._prebakedSize,
      128
    );
    globalThis.createImageBitmap = origCreateImageBitmap;

    clearPrebakedProceduralTextureCache();
    const resSuccess = await loadPrebakedProceduralTextures({
      size: 256,
      wave: 1,
      fetchImpl: fakeFetch,
      decodeBitmap: fakeDecodeBitmap,
    });
    assert.equal(resSuccess !== null, true);
    assert.equal(resSuccess._prebakedSize, 256);
    assert.equal(resSuccess.armorMap instanceof THREE.Texture, true);
    assert.equal(resSuccess.armorMap.flipY, false);
    assert.equal(resSuccess.armorRoughMap, resSuccess.armorOrmhMap);
    assert.equal(resSuccess.armorHeightMap?.isDataTexture, true);

    const w1Promise = prefetchPrebakedProceduralWave(256, 1, {
      fetchImpl: fakeFetch,
      decodeBitmap: fakeDecodeBitmap,
    });
    const winW1 = { __PROC_TEX_W1_PROMISE__: { size: 256, promise: w1Promise } };
    const resWinW1 = await loadPrebakedProceduralTextures({
      size: 256,
      wave: 1,
      win: winW1,
      fetchImpl: fakeFetch,
      decodeBitmap: fakeDecodeBitmap,
    });
    assert.equal(resWinW1._prebakedSize, 256);
    assert.equal(winW1.__PROC_TEX_W1_PROMISE__, undefined);

    clearPrebakedProceduralTextureCache();
    const slowFetch = async () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ ok: true, arrayBuffer: async () => w1Pack.buffer }), 120)
      );
    const resTimeout = await loadPrebakedProceduralTextures({
      size: 256,
      wave: 1,
      timeoutMs: 10,
      fetchImpl: slowFetch,
      decodeBitmap: fakeDecodeBitmap,
    });
    assert.equal(resTimeout, null);
  });

  it('3. Integration with textures.js buildTextures & deferred sector 3', async () => {
    clearPrebakedProceduralTextureCache();
    const w1Pack = makeFakePack(1);
    const w2Pack = makeFakePack(2);
    const fakeFetch = async (url) => {
      const pack = url.includes('w2-') ? w2Pack : w1Pack;
      return {
        ok: true,
        arrayBuffer: async () => pack.buffer.slice(pack.byteOffset, pack.byteOffset + pack.byteLength),
      };
    };
    const fakeDecodeBitmap = async () => ({ width: 2, height: 2, data: new Uint8Array(16).fill(200) });

    const prebakedWave1 = await loadPrebakedProceduralTextures({
      size: 256,
      wave: 1,
      fetchImpl: fakeFetch,
      decodeBitmap: fakeDecodeBitmap,
    });
    const textures = buildTextures({ size: 256, deferSector3: true, prebaked: prebakedWave1 });
    assert.equal(textures._meta.prebakedWave1, true);
    assert.equal(textures._meta.prebakedHitRate, 1);
    assert.equal(textures._meta.prebakedSizeMismatch, false);
    assert.equal(textures.oceanFoamMap, prebakedWave1.oceanFoamMap);

    const prebakedWave2 = await loadPrebakedProceduralTextures({
      size: 256,
      wave: 2,
      fetchImpl: fakeFetch,
      decodeBitmap: fakeDecodeBitmap,
    });
    attachPrebakedSector3Textures(textures, prebakedWave2);
    hydrateDeferredTextures(textures);
    assert.equal(textures.foliageMap, prebakedWave2.foliageMap);
    assert.equal(textures._meta.prebakedS3HitRate, 1);

    const texturesMismatch = buildTextures({
      size: 256,
      prebaked: { _prebakedSize: 128, oceanFoamMap: new THREE.Texture() },
    });
    assert.equal(texturesMismatch._meta.prebakedWave1, false);
    assert.equal(texturesMismatch._meta.prebakedHitRate, 0);
    assert.equal(texturesMismatch._meta.prebakedSizeMismatch, true);
  });

  it('4. Manifest & IBTX CI lock check', () => {
    const manifestPath = path.resolve('assets/textures/proc/manifest.json');
    assert.equal(fs.existsSync(manifestPath), true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.pipelineVersion, 1);
    const packs = Object.entries(manifest.packs || {});
    assert.equal(packs.length, 4);

    for (const [packName, entry] of packs) {
      const packPath = path.resolve('assets/textures/proc', packName);
      assert.equal(fs.existsSync(packPath), true);
      const buf = fs.readFileSync(packPath);
      assert.equal(buf.byteLength, entry.bytes);
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), entry.sha256);
      const decoded = decodeIbtxPack(buf);
      assert.equal(decoded.size, Object.keys(entry.textures).length);
    }
  });

  it('5. bootPrefetch Wave 1 IBTX prefetch with createImageBitmap', async () => {
    const w1Pack = makeFakePack(1);
    const win = {
      location: { search: '' },
      localStorage: { getItem: () => null },
      matchMedia: () => ({ matches: false }),
      createImageBitmap: async () => ({ width: 4, height: 4 }),
      addEventListener: () => {},
    };
    const doc = { readyState: 'complete', head: { appendChild: () => {} }, createElement: () => ({}) };
    const fetchImpl = async (url) => {
      if (url.includes('w1-256.ibtx')) {
        return {
          ok: true,
          arrayBuffer: async () => w1Pack.buffer.slice(w1Pack.byteOffset, w1Pack.byteOffset + w1Pack.byteLength),
        };
      }
      return { ok: false };
    };
    prefetchBootAssets(win, doc, fetchImpl);
    assert.equal(win.__PROC_TEX_W1_PROMISE__?.size, 256);
    const map = await win.__PROC_TEX_W1_PROMISE__.promise;
    assert.equal(map.size, getProcTexSpecsForWave(1).length);
  });
});
