import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as THREE from 'three';
import {
  R8_WORKER_SOURCE,
  createR8DataTexFromMips,
  disposeR8ExtractWorker,
  extractImageChannelR8Async,
  extractUrlChannelR8Async,
  isR8WorkerSupported,
} from '../src/graphics/r8ExtractWorker.js';
import { buildCappedR8Mipmaps } from '../src/graphics/aoTextures.js';
import { createWaterSoftShadowManager } from '../src/graphics/waterSoftShadows.js';
import { createStaticShadowSystem } from '../src/graphics/staticShadows.js';
import { finalizeBakedAoAtlasR8, loadBakedAoAtlasR8Offthread } from '../src/graphics/bakedAoHydration.js';
import { createBakedAoSectorManager } from '../src/graphics/bakedAoSectorManager.js';
import { hydrateGRingPbrTextures } from '../src/graphics/photogrammetryTextures.js';
import { getGRingMaterials } from '../src/entities/scenery.js';
import { createEnvironment } from '../src/graphics/environment.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { buildTextures } from '../src/graphics/proceduralTextures.js';
import { createDomMock } from './helpers/mocks.mjs';

createDomMock();

function makeMockRenderer() {
  const vec4 = new THREE.Vector4();
  return {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    capabilities: { isWebGL2: true, maxTextureSize: 4096 },
    extensions: { has: () => true, get: () => ({}) },
    state: { buffers: { depth: { setMask() {} }, color: { setMask() {} } } },
    getContext: () => ({ getExtension: () => null }),
    getPixelRatio: () => 1,
    setPixelRatio() {},
    setSize() {},
    getRenderTarget: () => null,
    setRenderTarget() {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getClearColor: (c) => c.set(0, 0, 0),
    getClearAlpha: () => 1,
    setClearColor() {},
    clear() {},
    compile() {},
    render() {},
    getViewport: (v) => v.copy(vec4),
    setViewport() {},
    getScissor: (v) => v.copy(vec4),
    setScissor() {},
    getScissorTest: () => false,
    setScissorTest() {},
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    shadowMap: { enabled: false, autoUpdate: true },
    xr: { enabled: false },
  };
}

function makeR8Tex(val = 128, w = 4, h = 4) {
  const data = new Uint8Array(w * h).fill(val);
  const tex = new THREE.DataTexture(data, w, h, THREE.RedFormat, THREE.UnsignedByteType);
  tex.mipmaps = buildCappedR8Mipmaps(data, w, h, 3);
  tex.needsUpdate = true;
  return tex;
}

test('r8ExtractWorker gracefully falls back in headless Node and wraps mips correctly', async () => {
  assert.equal(isR8WorkerSupported(), false);
  assert.equal(await extractUrlChannelR8Async('assets/ao/s1_ao.webp'), null);
  assert.equal(await extractImageChannelR8Async({ width: 2, height: 2 }), null);
  assert.equal(await loadBakedAoAtlasR8Offthread('assets/ao/s1_ao.webp', 's1_ao'), null);
  assert.equal(createR8DataTexFromMips(null), null);
  assert.equal(createR8DataTexFromMips({ width: 1, height: 1, mips: [] }), null);

  const base = new Uint8Array([10, 20, 30, 40]);
  const mips = buildCappedR8Mipmaps(base, 2, 2, 2);
  const tex = createR8DataTexFromMips(
    { width: 2, height: 2, mips },
    { wrapS: THREE.ClampToEdgeWrapping, flipY: true, repeat: 2 }
  );
  assert.ok(tex instanceof THREE.DataTexture);
  assert.equal(tex.format, THREE.RedFormat);
  assert.equal(tex.type, THREE.UnsignedByteType);
  assert.equal(tex.unpackAlignment, 1);
  assert.equal(tex.flipY, true);
  assert.equal(tex.generateMipmaps, false);
  assert.equal(tex.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(tex.mipmaps.length, 2);
  assert.deepEqual([tex.repeat.x, tex.repeat.y], [2, 2]);
  tex.dispose();

  const single = createR8DataTexFromMips({ width: 2, height: 2, mips: [mips[0]] }, { repeat: { x: 3, y: 4 } });
  assert.equal(single.minFilter, THREE.LinearFilter);
  assert.deepEqual([single.repeat.x, single.repeat.y], [3, 4]);
  single.dispose();
  disposeR8ExtractWorker();
});

test('r8ExtractWorker mock Worker handles URL/bitmap extraction, errors, and dispose cleanup', async () => {
  const saved = {
    Worker: globalThis.Worker,
    OffscreenCanvas: globalThis.OffscreenCanvas,
    createImageBitmap: globalThis.createImageBitmap,
    Blob: globalThis.Blob,
    createObjectURL: globalThis.URL?.createObjectURL,
    revokeObjectURL: globalThis.URL?.revokeObjectURL,
    location: globalThis.location,
  };
  let lastWorker = null;
  let revoked = 0;
  let mode = 'ok';
  let terminated = 0;
  let closedBitmaps = 0;

  class MockWorker {
    constructor() {
      this.onmessage = null;
      this.onerror = null;
      lastWorker = this;
    }
    postMessage(data) {
      if (mode === 'throw') throw new Error('post fail');
      if (mode === 'hang') return;
      if (mode === 'error') {
        queueMicrotask(() => this.onerror?.(new Error('worker boom')));
        return;
      }
      if (mode === 'fail-msg') {
        queueMicrotask(() => this.onmessage?.({ data: { id: data.id, ok: false, error: 'HTTP 404' } }));
        return;
      }
      const base = new Uint8Array([100, 120, 140, 160]);
      const mips = buildCappedR8Mipmaps(base, 2, 2, data.mipLevels);
      queueMicrotask(() => this.onmessage?.({ data: { id: data.id, ok: true, w: 2, h: 2, mips } }));
    }
    terminate() {
      terminated++;
    }
  }

  globalThis.Worker = MockWorker;
  globalThis.OffscreenCanvas = class OffscreenCanvas {};
  globalThis.createImageBitmap = async () => ({
    width: 2,
    height: 2,
    close() {
      closedBitmaps++;
    },
  });
  globalThis.Blob = class Blob {};
  globalThis.URL.createObjectURL = () => 'blob:mock-r8';
  globalThis.URL.revokeObjectURL = () => {
    revoked++;
  };
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { href: 'https://example.test/game/' },
  });

  try {
    assert.equal(isR8WorkerSupported(), true);
    const resUrl = await extractUrlChannelR8Async('assets/ao/s1_ao.webp', { ch: 0, mipLevels: 2 });
    assert.ok(resUrl);
    assert.equal(resUrl.width, 2);
    assert.equal(resUrl.mips.length, 2);
    assert.equal(revoked, 1);

    const resImg = await extractImageChannelR8Async({ width: 2, height: 2 }, { ch: 3, mipLevels: 2 });
    assert.ok(resImg);
    assert.equal(resImg.mips[1].data[0], 130);

    mode = 'fail-msg';
    assert.equal(await extractUrlChannelR8Async('assets/ao/missing.webp'), null);

    mode = 'throw';
    assert.equal(await extractImageChannelR8Async({ width: 2, height: 2 }), null);
    assert.ok(closedBitmaps >= 1);

    mode = 'hang';
    const pendingP = extractUrlChannelR8Async('assets/ao/slow.webp');
    disposeR8ExtractWorker();
    assert.equal(await pendingP, null);
    assert.equal(terminated, 1);

    mode = 'error';
    assert.equal(await extractUrlChannelR8Async('assets/ao/err.webp'), null);
    assert.ok(lastWorker);

    // Mid-flight worker failure while createImageBitmap is pending must still close bitmap
    disposeR8ExtractWorker();
    mode = 'ok';
    const prevClosed = closedBitmaps;
    globalThis.createImageBitmap = async () => {
      // Simulate worker failing before dispatch
      lastWorker?.onerror?.(new Error('mid-flight crash'));
      return {
        width: 2,
        height: 2,
        close() {
          closedBitmaps++;
        },
      };
    };
    assert.equal(await extractImageChannelR8Async({ width: 2, height: 2 }), null);
    assert.equal(closedBitmaps, prevClosed + 1);
  } finally {
    disposeR8ExtractWorker();
    globalThis.Worker = saved.Worker;
    globalThis.OffscreenCanvas = saved.OffscreenCanvas;
    globalThis.createImageBitmap = saved.createImageBitmap;
    globalThis.Blob = saved.Blob;
    globalThis.URL.createObjectURL = saved.createObjectURL;
    globalThis.URL.revokeObjectURL = saved.revokeObjectURL;
    if (saved.location === undefined) delete globalThis.location;
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: saved.location });
  }
});

test('waterSoftShadows prewarmSector caches next sector for 0ms swap and evicts stale entries', async () => {
  const calls = [];
  const disposed = [];
  const mgr = createWaterSoftShadowManager({
    loader: async (url) => {
      calls.push(url);
      const t = makeR8Tex(200);
      const origDispose = t.dispose.bind(t);
      t.dispose = () => {
        disposed.push(url);
        origDispose();
      };
      return t;
    },
  });

  assert.equal(mgr.prewarmSector(2), true);
  await mgr.whenReady();
  assert.equal(calls.length, 1);
  assert.equal(mgr.getActiveTexture(), null);

  // Prewarming sector 3 evicts sector 2 (max 1 cache entry)
  assert.equal(mgr.prewarmSector(3), true);
  await mgr.whenReady();
  assert.equal(calls.length, 2);
  assert.equal(disposed.length, 1);
  assert.ok(disposed[0].includes('s2_p1'));

  // Swapping to S3 consumes cached texture with zero extra loader calls
  assert.equal(mgr.setTarget(3, 1), true);
  assert.equal(calls.length, 2);
  assert.equal(mgr.getActiveTexture()?.name, 'water_shadow_s3_p1_r8');
  mgr.dispose();

  const ss = createStaticShadowSystem(makeMockRenderer(), {}, { waterShadowLoader: async () => makeR8Tex() });
  assert.equal(typeof ss.prewarmWaterSoftShadow, 'function');
  assert.equal(ss.prewarmWaterSoftShadow(2), true);
  await ss.whenWaterSoftShadowReady();
  ss.dispose();
});

test('finalizeBakedAoAtlasR8 skips readback on RedFormat DataTexture and prefetchSector caches S2', async () => {
  const pre = makeR8Tex(180);
  const out = finalizeBakedAoAtlasR8(pre, 's1_test_ao');
  assert.equal(out, pre);
  assert.equal(out.name, 's1_test_ao');
  assert.equal(out.userData.bakedAo, true);
  // Idempotent second pass preserves reference
  assert.equal(finalizeBakedAoAtlasR8(out, 's1_test_ao'), out);

  const textures = buildTextures();
  const materials = createMaterialLibrary(textures);
  const loadedUrls = [];
  const mgr = createBakedAoSectorManager({
    textures,
    materials,
    loader: {
      load: (url, onLoad) => {
        loadedUrls.push(url);
        queueMicrotask(() => onLoad(makeR8Tex(210)));
      },
    },
  });

  mgr.setActiveSector(1);
  await mgr.whenReady();
  const s1Count = loadedUrls.length;
  assert.ok(s1Count > 0);

  const prefOk = await mgr.prefetchSector(2);
  assert.equal(prefOk, true);
  const afterPrefCount = loadedUrls.length;
  assert.ok(afterPrefCount > s1Count);

  // Activating S2 consumes prefetch cache immediately with zero extra fetches
  mgr.setActiveSector(2);
  assert.equal(loadedUrls.length, afterPrefCount);
  assert.ok(mgr.getStats().residentCount > 0);
  mgr.disposeAll();
});

test('G-Ring materials start with all 4 neutral fallback slots for zero needsUpdate on hydration', async () => {
  const mats = getGRingMaterials();
  for (const m of [mats.stdMat, mats.upgMat]) {
    assert.ok(m.map && m.normalMap && m.aoMap && m.roughnessMap);
  }
  const origVerStd = mats.stdMat.version;
  const origVerUpg = mats.upgMat.version;
  const okLoader = {
    load: (_u, onLoad) => {
      const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
      t.needsUpdate = true;
      onLoad(t);
    },
  };
  let scheduled = 0;
  const ok = await hydrateGRingPbrTextures({}, mats, {
    loader: okLoader,
    scheduleApply: (fn) => {
      scheduled++;
      fn();
    },
  });
  assert.equal(ok, true);
  assert.equal(scheduled, 2);
  assert.equal(mats.stdMat.version, origVerStd);
  assert.equal(mats.upgMat.version, origVerUpg);
});

test('environment supports initialBiome, pmremCache, syncPmremForSector, and preloadS3BiomeFeatures', async () => {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 320);
  const renderer = makeMockRenderer();
  const textures = buildTextures();
  const bakes = [];
  const env = createEnvironment(scene, renderer, textures, { ibl: 0.62 }, null, {
    initialBiome: 2,
    onPmremBake: (tex, biome) => bakes.push({ tex, biome }),
  });

  assert.equal(env.getActivePmremBiome(), 2);
  assert.equal(env.prebakeBiomePmrem(2), false);
  assert.equal(env.prebakeBiomePmrem(3), true);
  // Prebake must not mutate active biome yet
  assert.equal(env.getActivePmremBiome(), 2);
  assert.equal(bakes.length, 0);

  // Sync switches to cached biome 3 without baking again
  assert.equal(env.syncPmremForSector(3), true);
  assert.equal(env.getActivePmremBiome(), 3);
  assert.equal(bakes.length, 1);
  assert.equal(bakes[0].biome, 3);
  assert.equal(env.syncPmremForSector(3), false);

  const loaded = await env.preloadS3BiomeFeatures();
  assert.equal(loaded, true);
  const targets = env.getLazyCompileTargets();
  assert.ok(targets.length >= 2);
  for (const obj of targets) assert.equal(obj.visible, false);

  env.parallaxCurtains.dispose();
  env.jungleWildlife.dispose();
  env.disposePmrem();
});

test('R8_WORKER_SOURCE executes real worker logic with bit-exact mip parity for channels r and a', async () => {
  const rgba = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i++) {
    rgba[i * 4 + 0] = (i * 17) & 255; // R
    rgba[i * 4 + 1] = 10;
    rgba[i * 4 + 2] = 20;
    rgba[i * 4 + 3] = (255 - i * 13) & 255; // A
  }
  const posted = [];
  let bmpClosed = 0;
  const fakeSelf = {
    onmessage: null,
    postMessage(msg, transfer) {
      posted.push({ msg, transfer });
    },
  };
  class FakeOffscreenCanvas {
    constructor(w, h) {
      this.w = w;
      this.h = h;
    }
    getContext() {
      return {
        drawImage() {},
        getImageData: () => ({ data: rgba }),
      };
    }
  }
  const fakeFetch = async () => ({ ok: true, blob: async () => ({}) });
  const fakeCreateImageBitmap = async () => ({
    width: 4,
    height: 4,
    close() {
      bmpClosed++;
    },
  });

  vm.runInNewContext(R8_WORKER_SOURCE, {
    self: fakeSelf,
    fetch: fakeFetch,
    createImageBitmap: fakeCreateImageBitmap,
    OffscreenCanvas: FakeOffscreenCanvas,
    Uint8Array,
    Math,
  });
  assert.equal(typeof fakeSelf.onmessage, 'function');

  for (const ch of [0, 3]) {
    posted.length = 0;
    await fakeSelf.onmessage({ data: { id: ch + 1, url: 'assets/test.webp', ch, mipLevels: 3 } });
    assert.equal(posted.length, 1);
    const { msg, transfer } = posted[0];
    assert.equal(msg.ok, true);
    assert.equal(msg.w, 4);
    assert.equal(msg.h, 4);
    assert.equal(transfer.length, msg.mips.length);

    const expectedBase = new Uint8Array(16);
    for (let i = 0; i < 16; i++) expectedBase[i] = rgba[i * 4 + ch];
    const expectedMips = buildCappedR8Mipmaps(expectedBase, 4, 4, 3);
    assert.equal(msg.mips.length, expectedMips.length);
    for (let m = 0; m < expectedMips.length; m++) {
      assert.equal(msg.mips[m].width, expectedMips[m].width);
      assert.equal(msg.mips[m].height, expectedMips[m].height);
      assert.deepEqual(msg.mips[m].data, expectedMips[m].data);
    }
  }
  assert.equal(bmpClosed, 2);
});
