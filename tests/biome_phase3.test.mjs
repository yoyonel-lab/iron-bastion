import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

import {
  BIOME_SCHEMA_VERSION,
  LAND_WATER_LUT_SPEC,
  resolveBiomeKey,
  validateBiomeDefinition,
} from '../src/core/biomeSchema.js';
import { validateBiomePatchPayload, applyBiomePatchToRegistry } from '../src/core/studioBiomePatch.js';
import {
  normalizeBiomeKey,
  getBiomeSpec,
  hasBiomeSpec,
  listBiomeSpecs,
  registerBiomeSpec,
  setActiveBiomeOverride,
  getActiveBiomeOverride,
  getBiomeRegistryVersion,
  resetBiomeRegistry,
  loadDynamicBiomes,
} from '../src/core/biomeRegistry.js';
import {
  BIOMES_SOURCE_HASHES,
  BUILTIN_BIOMES,
  BUILTIN_BIOME_BY_KEY,
  getBuiltinBiome,
} from '../src/core/biomesBuiltin.js';
import { generateBiomesBuiltinSource, runCompile } from '../scripts/compile_studio_biomes.mjs';
import {
  decodeLandWaterLut,
  setActiveLandWaterLut,
  getActiveLandWaterLut,
  sampleLandWaterLut,
  getWaterSurfaceFactor,
  isOverWater,
} from '../src/core/waterSurface.js';
import {
  BIOME_WATER_UNIFORMS,
  createSkyBiomeUniforms,
  syncAllBiomeShaderUniforms,
  syncBiomeSunDirection,
  syncLandWaterLutUniform,
  applySurfacePaletteOverrides,
  bindBiomeWaterUniforms,
} from '../src/graphics/biomeUniformSync.js';
import { loadBiomeLandWaterLut, maskWaterShadowWithLandLut } from '../scripts/bake_water_shadows.mjs';
import { createStudioBridgeServer } from '../scripts/studio_bridge.mjs';
import { createStudioLiveBridge } from '../src/app/studioLiveBridge.js';
import { createDebugApi } from '../src/app/debugApi.js';
import { STUDIO_MSG_TYPE, STUDIO_ROLE, createStudioMessage } from '../src/core/studioContracts.js';
import { createEnvironment } from '../src/graphics/environment.js';
import { createStaticShadowSystem } from '../src/graphics/staticShadows.js';
import { SUN_DIR } from '../src/core/math.js';
import { createNullTextures } from '../src/graphics/materials.js';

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

const loadBiomeJson = (name) =>
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'assets/studio/biomes', `${name}.json`), 'utf8'));

const makeCustomBiomeFixture = () => {
  const doc = loadBiomeJson('ocean');
  doc.index = 3;
  doc.key = 'arctic_test';
  doc.name = 'ARCTIC TEST FIXTURE';
  doc.sky.horizonPanoUrl = 'assets/studio/biomes/arctic_test_horizon.webp';
  doc.clouds.panoUrl = 'assets/studio/biomes/arctic_test_clouds.webp';
  delete doc.sky.proc;
  delete doc.water.foam;
  delete doc.water.landWater.landDeep;
  delete doc.water.landWater.landMid;
  delete doc.water.landWater.landBank;
  delete doc.water.landWater.landSoil;
  delete doc.backdrop;
  delete doc.parallax;
  delete doc.gi;
  delete doc.surfacePalette;
  return doc;
};

test('1. Biome Schema validation & key resolution (S1-S3 + custom fixture + negatives)', () => {
  assert.equal(BIOME_SCHEMA_VERSION, 1);
  assert.equal(resolveBiomeKey(1), 'ocean');
  assert.equal(resolveBiomeKey(2), 'canyon');
  assert.equal(resolveBiomeKey(3), 'amazon');
  assert.equal(resolveBiomeKey('jungle'), 'amazon');
  assert.equal(resolveBiomeKey('  Canyon '), 'canyon');

  for (const key of ['ocean', 'canyon', 'amazon']) {
    const res = validateBiomeDefinition(loadBiomeJson(key));
    assert.equal(res.ok, true, `${key} failed: ${res.errors.join(', ')}`);
    assert.equal(res.value.key, key);
  }
  const customRes = validateBiomeDefinition(makeCustomBiomeFixture());
  assert.equal(customRes.ok, true, customRes.errors.join(', '));
  assert.equal(customRes.value.key, 'arctic_test');

  const bad = loadBiomeJson('ocean');
  bad.schemaVersion = 99;
  bad.key = 'BAD KEY!';
  bad.lighting.fog = -1;
  bad.sky.horizonPanoUrl = '../escape.webp';
  const badRes = validateBiomeDefinition(bad);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.includes('schemaVersion'));
  assert.ok(badRes.errors.includes('key'));
  assert.ok(badRes.errors.includes('lighting.fog'));
  assert.ok(badRes.errors.includes('sky.horizonPanoUrl'));
});

test('2. Studio Biome Patch validation (patch/replace/reset/display/syncSector) & registry apply', () => {
  resetBiomeRegistry();
  const lutB64 = Buffer.from(new Uint8Array(64).fill(255)).toString('base64');
  const valid = validateBiomePatchPayload({
    biomeKey: 'ocean',
    reBakePmrem: true,
    syncSector: 1,
    display: { cloudMode: 0, shadowMode: 2, shadowStrength: 0.65 },
    patch: {
      lighting: { fog: 0x112233, sunIntensity: 3.1, sunDir: [0.3, 0.5, -0.8] },
      sky: {
        horizon: [0.9, 0.4, 0.2],
        mieScale: 0.4,
        horizonPanoUrl: 'assets/studio/biomes/custom_horizon.webp',
      },
      clouds: { cirrusAlpha: 0.5, shadowAltitude: 110, panoUrl: 'assets/studio/biomes/custom_clouds.webp' },
      water: {
        baseColor: 0x102030,
        riverMix: 0.5,
        mistDensity: 0.25,
        mistColor: 0xaabbcc,
        landWaterLut: { width: 8, height: 8, dataBase64: lutB64 },
      },
      surfacePalette: { rock: 0x334455 },
    },
  });
  assert.equal(valid.ok, true, valid.error || '');
  assert.equal(valid.value.reBakePmrem, true);
  assert.equal(valid.value.syncSector, 1);
  assert.equal(valid.value.display.shadowMode, 2);

  const v0 = getBiomeRegistryVersion();
  const updated = applyBiomePatchToRegistry('ocean', valid.value.patch);
  assert.equal(updated.lighting.fog, 0x112233);
  assert.equal(updated.water.landWater.mode, 'lut');
  assert.equal(updated.surfacePalette.rock, 0x334455);
  assert.ok(getBiomeRegistryVersion() > v0);

  // Full replace, reset & display-only modes
  const full = validateBiomePatchPayload({ biomeSpec: makeCustomBiomeFixture() });
  assert.equal(full.ok, true);
  assert.equal(full.value.mode, 'replace');
  const rst = validateBiomePatchPayload({ biomeKey: 'ocean', reset: true, syncSector: 1 });
  assert.equal(rst.ok, true);
  assert.equal(rst.value.mode, 'reset');
  const dispOnly = validateBiomePatchPayload({ biomeKey: 'ocean', display: { cloudMode: 1 } });
  assert.equal(dispOnly.ok, true);
  assert.equal(dispOnly.value.mode, 'display');

  // Rejections
  assert.equal(validateBiomePatchPayload(null).ok, false);
  assert.equal(validateBiomePatchPayload({ biomeKey: 'INVALID!' }).ok, false);
  assert.equal(validateBiomePatchPayload({ biomeKey: 'ocean', patch: {} }).ok, false);
  assert.equal(validateBiomePatchPayload({ biomeKey: 'ocean', display: null }).ok, false);
  assert.equal(validateBiomePatchPayload({ biomeKey: 'ocean', display: {} }).ok, false);
  assert.equal(validateBiomePatchPayload({ biomeKey: 'ocean', display: { cloudMode: 9 } }).ok, false);
  assert.equal(validateBiomePatchPayload({ biomeKey: 'ocean', display: { shadowMode: 9 } }).ok, false);
  assert.equal(validateBiomePatchPayload({ biomeKey: 'ocean', display: { shadowStrength: 5 } }).ok, false);
  assert.equal(validateBiomePatchPayload({ biomeKey: 'ocean', patch: { lighting: { fog: -5 } } }).ok, false);
  assert.equal(
    validateBiomePatchPayload({ biomeKey: 'ocean', patch: { lighting: { sunDir: [0, 0, 0] } } }).ok,
    false
  );
  assert.equal(
    validateBiomePatchPayload({ biomeKey: 'ocean', patch: { sky: { horizonPanoUrl: '../x' } } }).ok,
    false
  );
  assert.equal(
    validateBiomePatchPayload({
      biomeKey: 'ocean',
      patch: { water: { landWaterLut: { width: 2, height: 2, dataBase64: 'AA==' } } },
    }).ok,
    false
  );
  resetBiomeRegistry();
});

test('3. Biome Registry indexing, overrides & lazy dynamic loading', async () => {
  resetBiomeRegistry();
  assert.equal(normalizeBiomeKey(0), 'ocean');
  assert.equal(normalizeBiomeKey(2), 'canyon');
  assert.equal(normalizeBiomeKey('jungle'), 'amazon');
  assert.equal(hasBiomeSpec('ocean'), true);
  assert.equal(hasBiomeSpec('jungle'), true);
  assert.equal(getBiomeSpec(1).key, 'canyon');
  assert.equal(getBiomeSpec('amazon').index, 2);
  assert.equal(listBiomeSpecs().length, 3);

  const custom = validateBiomeDefinition(makeCustomBiomeFixture()).value;
  registerBiomeSpec(custom);
  assert.equal(hasBiomeSpec('arctic_test'), true);
  setActiveBiomeOverride('arctic_test');
  assert.equal(getActiveBiomeOverride(), 'arctic_test');
  setActiveBiomeOverride(null);
  assert.equal(getActiveBiomeOverride(), null);

  resetBiomeRegistry();
  const fakeFetch = async (url) => {
    if (url.endsWith('index.json')) {
      return {
        ok: true,
        json: async () => ({
          biomes: [{ index: 3, key: 'arctic_test', file: 'arctic_test.json', builtin: false }],
        }),
      };
    }
    if (url.endsWith('arctic_test.json')) {
      return { ok: true, json: async () => makeCustomBiomeFixture() };
    }
    return { ok: false };
  };
  const loaded = await loadDynamicBiomes(fakeFetch);
  assert.equal(loaded, 1);
  assert.equal(hasBiomeSpec('arctic_test'), true);
  resetBiomeRegistry();
});

test('4. Builtin Biomes & compile_studio_biomes SHA-256 parity', () => {
  assert.ok(BIOMES_SOURCE_HASHES.ocean && BIOMES_SOURCE_HASHES.canyon && BIOMES_SOURCE_HASHES.amazon);
  assert.equal(BUILTIN_BIOMES.length, 3);
  assert.equal(BUILTIN_BIOME_BY_KEY.ocean.key, 'ocean');
  assert.equal(BUILTIN_BIOME_BY_KEY.jungle.key, 'amazon');
  assert.equal(getBuiltinBiome(2).key, 'canyon');
  assert.equal(getBuiltinBiome('amazon').key, 'amazon');
  const res = runCompile({ checkOnly: true });
  assert.equal(res.builtins.length, 3);
  assert.equal(res.allValidated.length, 3);
});

test('5. Water Surface R8 Land+Water LUT decode, bilinear sample & isOverWater()', () => {
  const w = 16;
  const h = 16;
  const buf = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) buf[y * w + x] = x >= 8 ? 255 : 0;
  }
  const b64 = Buffer.from(buf).toString('base64');
  const dec = decodeLandWaterLut({ width: w, height: h, dataBase64: b64 });
  assert.ok(dec);
  assert.equal(dec.width, w);
  assert.equal(decodeLandWaterLut(null), null);

  setActiveLandWaterLut(dec);
  assert.equal(getActiveLandWaterLut().width, w);
  assert.ok(sampleLandWaterLut(-100, -100) < 0.05);
  assert.ok(sampleLandWaterLut(100, -100) > 0.95);
  assert.equal(isOverWater(-100, -100, 1, 0), false);
  assert.equal(isOverWater(100, -100, 1, 0), true);
  assert.ok(getWaterSurfaceFactor(100, -100, 1, 0) > 0.95);

  setActiveLandWaterLut(null);
  assert.equal(getActiveLandWaterLut(), null);
  assert.equal(getWaterSurfaceFactor(0, 0, 1, 0), 1);
  assert.equal(isOverWater(0, 0, 1, 0), true);
});

test('6. Biome Uniform Sync (0-alloc S1-S3 + LUT + sunDir + real materials PBR palette)', () => {
  const fallbackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  const skyU = createSkyBiomeUniforms(fallbackTex);
  assert.equal(skyU.uSkyC.value.length, 13);

  const b0 = getBiomeSpec(0);
  const b1 = getBiomeSpec(1);
  const b2 = getBiomeSpec(2);
  const custom = validateBiomeDefinition(makeCustomBiomeFixture()).value;

  syncAllBiomeShaderUniforms(skyU, b0, b1, b2, 0.5, 0.0, null);
  assert.ok(Math.abs(BIOME_WATER_UNIFORMS.uWaterRiverMix.value - 0.5) < 1e-6);

  const lutBytes = new Uint8Array(8 * 8).fill(255);
  custom.water.landWater.mode = 'lut';
  custom.water.landWater.lut = {
    ...LAND_WATER_LUT_SPEC,
    width: 8,
    height: 8,
    dataBase64: Buffer.from(lutBytes).toString('base64'),
  };
  syncAllBiomeShaderUniforms(skyU, b0, b1, b2, 0, 0, custom);
  assert.equal(BIOME_WATER_UNIFORMS.uLandWaterMode.value, 2);
  assert.equal(syncLandWaterLutUniform(null), false);

  const sunLight = new THREE.DirectionalLight();
  const oceanU = { uSunDir: { value: new THREE.Vector3() } };
  skyU.uSunDir = { value: new THREE.Vector3() };
  syncBiomeSunDirection([0, 1, 0], sunLight, skyU, oceanU);
  assert.ok(Math.abs(skyU.uSunDir.value.y - 1) < 1e-5);
  syncBiomeSunDirection(null, sunLight, skyU, oceanU);

  // Real material slot mapping (rock -> reliefRockMat/reliefRockDarkMat, canyonCliff -> canyonRockMat/canyonCliffMat)
  const mats = {
    reliefRockMat: new THREE.MeshStandardMaterial({ color: 0x000000 }),
    reliefRockDarkMat: new THREE.MeshStandardMaterial({ color: 0x000000 }),
    canyonRockMat: new THREE.MeshStandardMaterial({ color: 0x000000 }),
    canyonCliffMat: new THREE.MeshStandardMaterial({ color: 0x000000 }),
    directMat: new THREE.MeshStandardMaterial({ color: 0x000000 }),
  };
  assert.equal(
    applySurfacePaletteOverrides(mats, { rock: 0x112233, canyonCliff: 0x445566, directMat: 0x778899 }),
    5
  );
  assert.equal(mats.reliefRockMat.color.getHex(), 0x112233);
  assert.equal(mats.reliefRockDarkMat.color.getHex(), 0x112233);
  assert.equal(mats.canyonRockMat.color.getHex(), 0x445566);
  assert.equal(mats.canyonCliffMat.color.getHex(), 0x445566);
  assert.equal(mats.directMat.color.getHex(), 0x778899);

  const dst = {};
  bindBiomeWaterUniforms(dst);
  assert.ok('uLandWaterLut' in dst);
});

test('7. Water Shadow Baker Land+Water LUT masking helper', () => {
  assert.equal(loadBiomeLandWaterLut('ocean'), null);
  const lut = decodeLandWaterLut({ width: 4, height: 4, data: new Uint8Array(16).fill(0) });
  const r8 = new Uint8Array(4 * 4).fill(80);
  const spec = { minX: -88, maxX: 88, minZ: -310, spanZ: 360 };
  const masked = maskWaterShadowWithLandLut(r8, 4, 4, spec, lut);
  assert.equal(masked, 16);
  assert.equal(r8[0], 255);
  assert.equal(maskWaterShadowWithLandLut(r8, 4, 4, spec, null), 0);
});

test('8. Studio Bridge + studioLiveBridge biome.patch role-check, rate-limit, display, syncSector & reset', async () => {
  resetBiomeRegistry();
  const token = 'tok-p3';
  const bridge = createStudioBridgeServer({ host: '127.0.0.1', port: 0, sessionToken: token });
  const { port } = await bridge.start();
  assert.ok(port > 0);
  const wsUrl = `ws://127.0.0.1:${port}/?token=${token}`;
  const openWs = () =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const inbox = [];
      const waiters = [];
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (waiters.length) waiters.shift()(msg);
        else inbox.push(msg);
      });
      ws.addEventListener('open', () =>
        resolve({
          ws,
          next: (pred = () => true) =>
            new Promise((res, rej) => {
              const idx = inbox.findIndex(pred);
              if (idx >= 0) return res(inbox.splice(idx, 1)[0]);
              const timer = setTimeout(() => rej(new Error('ws_next_timeout')), 5000);
              const poll = (m) => {
                if (pred(m)) {
                  clearTimeout(timer);
                  res(m);
                } else waiters.push(poll);
              };
              waiters.push(poll);
            }),
        })
      );
      ws.addEventListener('error', reject);
    });
  const blender = await openWs();
  const game = await openWs();
  try {
    blender.ws.send(
      JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.HELLO, STUDIO_ROLE.BLENDER, { token }, 'hb'))
    );
    game.ws.send(JSON.stringify(createStudioMessage(STUDIO_MSG_TYPE.HELLO, STUDIO_ROLE.GAME, { token }, 'hg')));
    await Promise.all([
      blender.next((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'hb'),
      game.next((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'hg'),
    ]);
    // Valid blender biome.patch relays to game
    blender.ws.send(
      JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.BIOME_PATCH,
          STUDIO_ROLE.BLENDER,
          { biomeKey: 'ocean', patch: { lighting: { fog: 0x223344 } } },
          'bp1'
        )
      )
    );
    const relayed = await game.next((m) => m.type === STUDIO_MSG_TYPE.BIOME_PATCH);
    assert.equal(relayed.payload.biomeKey, 'ocean');
    assert.equal(relayed.payload.patch.lighting.fog, 0x223344);

    // Untrusted game role rejected by bridge
    game.ws.send(
      JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.BIOME_PATCH,
          STUDIO_ROLE.GAME,
          { biomeKey: 'ocean', patch: { lighting: { fog: 0x112233 } } },
          'bp-bad-role'
        )
      )
    );
    const roleErr = await game.next((m) => m.type === STUDIO_MSG_TYPE.ERROR && m.id === 'bp-bad-role');
    assert.equal(roleErr.payload.code, 'biome_patch_rejected');
    assert.equal(roleErr.payload.reason, 'untrusted_role');

    // Dedicated LUT rate-limit > 4/s rejected before generic 60/s slider limit
    const smallLut = { width: 8, height: 8, dataBase64: Buffer.alloc(64, 255).toString('base64') };
    for (let i = 0; i < 6; i++) {
      blender.ws.send(
        JSON.stringify(
          createStudioMessage(
            STUDIO_MSG_TYPE.BIOME_PATCH,
            STUDIO_ROLE.BLENDER,
            { biomeKey: 'ocean', patch: { water: { landWaterLut: smallLut } } },
            `lut-rl-${i}`
          )
        )
      );
    }
    const lutRlErr = await blender.next(
      (m) => m.type === STUDIO_MSG_TYPE.ERROR && m.payload?.reason === 'biome_lut_rate_limited'
    );
    assert.equal(lutRlErr.payload.code, 'biome_patch_rejected');
    assert.equal(lutRlErr.payload.reason, 'biome_lut_rate_limited');

    // Rate-limit > 60/s rejected by bridge
    for (let i = 0; i < 65; i++) {
      blender.ws.send(
        JSON.stringify(
          createStudioMessage(
            STUDIO_MSG_TYPE.BIOME_PATCH,
            STUDIO_ROLE.BLENDER,
            { biomeKey: 'ocean', patch: { lighting: { fog: 0x101010 + i } } },
            `rl-${i}`
          )
        )
      );
    }
    const rlErr = await blender.next(
      (m) => m.type === STUDIO_MSG_TYPE.ERROR && m.payload?.reason === 'biome_patch_rate_limited'
    );
    assert.equal(rlErr.payload.code, 'biome_patch_rejected');
    assert.equal(rlErr.payload.reason, 'biome_patch_rate_limited');
  } finally {
    blender.ws.close();
    game.ws.close();
    await bridge.stop();
  }

  let wsInst = null;
  class MockWS {
    constructor() {
      this.readyState = 1;
      this.sent = [];
      wsInst = this;
      queueMicrotask(() => this.onopen?.());
    }
    send(raw) {
      this.sent.push(JSON.parse(raw));
    }
    close() {
      this.readyState = 3;
    }
  }
  let refreshed = 0;
  let overrideSet = null;
  let enteredSector = null;
  let shadowDbg = null;
  const mockApi = {
    state: { level: 1, fsm: { activePhase: 1 } },
    settings: { cloudMode: 2, staticShadows: true, staticShadowStrength: 0.72 },
    volumetricClouds: { syncSettings() {} },
    staticShadows: { syncSettings() {} },
    setShadowDebug: (v) => (shadowDbg = v),
    enterSector: (lvl) => {
      enteredSector = lvl;
      mockApi.state.level = lvl;
    },
    stepDeterministicFrame: () => {},
    setActiveBiomeOverride: (k) => (overrideSet = k),
    refreshActiveBiome: () => (refreshed += 1),
    getLoopRef: () => ({ requestPausedRender() {} }),
  };
  const live = createStudioLiveBridge({
    api: mockApi,
    urlParams: new URLSearchParams('studio=1&studioPort=4174'),
    loc: { hostname: '127.0.0.1', protocol: 'http:' },
    WebSocketCtor: MockWS,
  });
  try {
    wsInst.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.BIOME_PATCH,
          STUDIO_ROLE.GAME,
          { biomeKey: 'ocean', patch: { lighting: { fog: 0x112233 } } },
          'u1'
        )
      ),
    });
    assert.equal(wsInst.sent.at(-1).type, STUDIO_MSG_TYPE.ERROR);
    assert.equal(wsInst.sent.at(-1).payload.code, 'biome_patch_untrusted');

    wsInst.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.BIOME_PATCH,
          STUDIO_ROLE.BLENDER,
          {
            biomeKey: 'canyon',
            syncSector: 2,
            display: { cloudMode: 0, shadowMode: 2, shadowStrength: 0.5 },
            patch: { lighting: { fog: 0x223344 } },
          },
          'b1'
        )
      ),
    });
    assert.equal(enteredSector, 2);
    assert.equal(overrideSet, 'canyon');
    assert.equal(mockApi.settings.cloudMode, 0);
    assert.equal(shadowDbg, true);
    assert.equal(mockApi.settings.staticShadowStrength, 0.5);
    assert.equal(wsInst.sent.at(-1).type, STUDIO_MSG_TYPE.ACK);

    wsInst.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.BIOME_PATCH,
          STUDIO_ROLE.BLENDER,
          { biomeKey: 'ocean', display: { shadowStrength: 0.8 } },
          'b2'
        )
      ),
    });
    assert.equal(mockApi.settings.staticShadowStrength, 0.8);

    wsInst.onmessage({
      data: JSON.stringify(
        createStudioMessage(
          STUDIO_MSG_TYPE.BIOME_PATCH,
          STUDIO_ROLE.BLENDER,
          { biomeKey: 'ocean', reset: true, syncSector: 1 },
          'b3'
        )
      ),
    });
    assert.equal(enteredSector, 1);
    assert.equal(overrideSet, null);
    assert.ok(refreshed >= 2);
  } finally {
    live.dispose();
    resetBiomeRegistry();
  }
});

test('9. Edge-case coverage: biomeSchema, biomeRegistry, environment, staticShadows sunDir & debugApi', async () => {
  assert.equal(validateBiomeDefinition(null).ok, false);
  const bad = loadBiomeJson('ocean');
  bad.lighting.fogFar = bad.lighting.fogNear - 1;
  bad.sky = null;
  bad.clouds.panoUrl = '../evil.webp';
  bad.water.swellWaveAmps = [1];
  bad.water.optics = null;
  bad.water.mist = null;
  bad.water.landWater = { mode: 'lut', lut: { width: 2, height: 2 } };
  bad.backdrop = { panoUrl: 'http://evil.com/x.webp' };
  bad.surfacePalette = { 'bad key!': 0x123456, okKey: -1 };
  const badRes = validateBiomeDefinition(bad);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.length >= 6);
  assert.equal(resolveBiomeKey(null), 'ocean');
  assert.equal(resolveBiomeKey('s1'), 'ocean');
  assert.equal(resolveBiomeKey('s2'), 'canyon');
  assert.equal(resolveBiomeKey('s3'), 'amazon');

  resetBiomeRegistry();
  assert.equal(normalizeBiomeKey(1), 'ocean');
  assert.equal(normalizeBiomeKey(3), 'amazon');
  assert.equal(normalizeBiomeKey('s1'), 'ocean');
  assert.equal(normalizeBiomeKey('s2'), 'canyon');
  assert.equal(normalizeBiomeKey('s3'), 'amazon');
  assert.equal(normalizeBiomeKey(''), 'ocean');
  assert.equal(normalizeBiomeKey(null), 'ocean');
  assert.equal(getBiomeSpec(99).key, 'ocean');
  assert.equal(getBiomeSpec(null).key, 'ocean');
  assert.equal(hasBiomeSpec(null), false);
  assert.equal(await loadDynamicBiomes(null), 0);
  resetBiomeRegistry();
  assert.equal(await loadDynamicBiomes(async () => ({ ok: false })), 0);
  resetBiomeRegistry();
  assert.equal(
    await loadDynamicBiomes(async () => {
      throw new Error('net');
    }),
    0
  );
  resetBiomeRegistry();
  assert.equal(await loadDynamicBiomes(async () => ({ ok: true, json: async () => ({ biomes: [] }) })), 0);

  // staticShadows.setSunDirectionOverride live re-bake + canonical restore
  const ss = createStaticShadowSystem(makeMockRenderer(), { preset: 'HIGH', staticShadows: true });
  const canon = [SUN_DIR.x, SUN_DIR.y, SUN_DIR.z];
  assert.equal(ss.setSunDirectionOverride(null), false);
  assert.equal(ss.setSunDirectionOverride([0, 0, 0]), false);
  assert.equal(ss.setSunDirectionOverride(canon), false);
  assert.equal(ss.setSunDirectionOverride([-0.75, 0.4, -0.52]), true);
  assert.equal(ss.setSunDirectionOverride([-0.75, 0.4, -0.52]), false);
  assert.equal(ss.setSunDirectionOverride(canon), true);
  assert.equal(ss.setSunDirectionOverride([-0.6, 0.5, -0.6]), true);
  assert.equal(ss.setSunDirectionOverride(null), true);
  ss.dispose();

  // environment live biome API & sunDir callback
  resetBiomeRegistry();
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 315);
  const rockMat = new THREE.MeshStandardMaterial({ color: 0x555555 });
  const cloudOverrides = [];
  const sunCallbacks = [];
  const env = createEnvironment(scene, makeMockRenderer(), createNullTextures(), { ibl: 0.5 }, null, {
    materials: { reliefRockMat: rockMat },
    onCloudPanoOverride: (url) => cloudOverrides.push(url),
    onSunDirChange: (dir) => sunCallbacks.push(dir),
  });
  const custom = validateBiomeDefinition(makeCustomBiomeFixture()).value;
  env.applyLiveBiomeSpec(custom, { reBakePmrem: true });
  env.refreshActiveBiome({ reBakePmrem: true, spec: custom, swellHeight: 1.3, swellFoam: 0.8 });
  const rt = env.getBiomeRuntimeState(0, 1, 0);
  assert.equal(rt.hasLandWaterLut, false);
  assert.equal(rt.sunDir.length, 3);
  assert.ok(cloudOverrides.length >= 1);
  assert.ok(sunCallbacks.length >= 1);

  // Bug #3: customSpec sun yaw rotation & skyDome.rotation.y follow headingYaw
  const customWithSun = validateBiomeDefinition({
    ...makeCustomBiomeFixture(),
    lighting: { ...makeCustomBiomeFixture().lighting, sunDir: [0.5, 0.7, -0.5] },
  }).value;
  env.applyLiveBiomeSpec(customWithSun, { reBakePmrem: false });
  const sun0 = env.sunLight.position.clone();
  const yaw = Math.PI / 3;
  env.updateBiome(
    0,
    0,
    {
      renderFloorY: 0,
      waterFloorY: 0,
      headingYaw: yaw,
      corridorRail: true,
      evalFloorYAtZ: () => 0,
      evalSmoothFloorYAtZ: () => 0,
    },
    1,
    customWithSun.key
  );
  assert.equal(env.skyDome.rotation.y, yaw);
  const [bdx, , bdz] = customWithSun.lighting.sunDir;
  const bLen = Math.hypot(bdx, customWithSun.lighting.sunDir[1], bdz) || 1;
  const expX = ((bdx / bLen) * Math.cos(yaw) + (bdz / bLen) * Math.sin(yaw)) * 140;
  const expZ = (-(bdx / bLen) * Math.sin(yaw) + (bdz / bLen) * Math.cos(yaw)) * 140;
  assert.ok(Math.abs(env.sunLight.position.x - expX) < 1e-4, `customSpec sun X rotated with headingYaw`);
  assert.ok(Math.abs(env.sunLight.position.z - expZ) < 1e-4, `customSpec sun Z rotated with headingYaw`);
  assert.ok(env.sunLight.position.distanceTo(sun0) > 1, 'headingYaw must actually rotate sunLight position');

  setActiveBiomeOverride(null);
  applyBiomePatchToRegistry('ocean', { lighting: { fog: 0x334455, fogNear: 80, fogFar: 280 } });
  env.updateBiome(0, 0, 0, 1, 'ocean');
  assert.equal(scene.fog.near, 80);
  env.disposePmrem();

  // debugApi Phase 3 biome facade coverage
  let pausedRenders = 0;
  let biomeUpdated = 0;
  const dbg = createDebugApi({
    state: {
      level: 1,
      biomeMix: 0,
      jungleMix: 0,
      plateauY: 0,
      worldScrollZ: 0,
      activeBiome: 'ocean',
      fsm: { activePhase: 1 },
    },
    arenas: { allEnemySlots: [] },
    sim: {},
    photo: {},
    flushOutbox: () => {},
    getLoopRef: () => ({ requestPausedRender: () => (pausedRenders += 1) }),
    refreshActiveBiome: () => 'refreshed',
    applyLiveBiomeSpec: (s) => s,
    updateBiome: () => (biomeUpdated += 1),
    getBiomeRuntimeState: () => ({ hasLandWaterLut: false, useCustomHorizon: false }),
  });
  assert.equal(dbg.refreshActiveBiome({}), 'refreshed');
  assert.equal(dbg.applyLiveBiomeSpec(custom, { reBakePmrem: false }), custom);
  dbg.setActiveBiomeOverride('arctic_test');
  assert.equal(biomeUpdated, 1);
  assert.equal(pausedRenders, 1);
  const st = dbg.getBiomeState();
  assert.equal(st.activeKey, 'arctic_test');
  assert.ok(Array.isArray(st.registeredKeys));
  await dbg.loadDynamicBiomes();
  dbg.setActiveBiomeOverride(null);
  const dbgMinimal = createDebugApi({
    state: { level: 0, biomeMix: 1, jungleMix: 1, plateauY: 14, worldScrollZ: 100 },
    arenas: { allEnemySlots: [] },
    sim: {},
    photo: {},
    flushOutbox: () => {},
    getLoopRef: () => null,
  });
  assert.equal(dbgMinimal.refreshActiveBiome(), null);
  assert.equal(dbgMinimal.applyLiveBiomeSpec(custom), null);
  dbgMinimal.setActiveBiomeOverride(null);
  assert.equal(dbgMinimal.getBiomeState().activeKey, 'ocean');
  resetBiomeRegistry();
});

test('10. Pass-1 regressions: LUT interior hash, S3 LUT effJ, compiler extras, base64 safety & cross-biome reset', () => {
  resetBiomeRegistry();
  // (a) LUT cache invalidates when top row matches but interior islet pixels change
  const b1 = new Uint8Array(16 * 16).fill(0);
  const b2 = new Uint8Array(16 * 16).fill(0);
  b2[8 * 16 + 8] = 255;
  const spec1 = {
    width: 16,
    height: 16,
    minX: -120,
    maxX: 120,
    minZ: -310,
    spanZ: 360,
    dataBase64: Buffer.from(b1).toString('base64'),
  };
  const spec2 = { ...spec1, dataBase64: Buffer.from(b2).toString('base64') };
  assert.equal(syncLandWaterLutUniform(spec1), true);
  const tex1 = BIOME_WATER_UNIFORMS.uLandWaterLut.value;
  assert.equal(syncLandWaterLutUniform(spec2), true);
  const tex2 = BIOME_WATER_UNIFORMS.uLandWaterLut.value;
  assert.notEqual(tex1, tex2);
  syncLandWaterLutUniform(null);

  // (b) S3 Amazon + LUT mode keeps effJ === 1 (jungle parallax/wildlife/horizon preserved)
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 315);
  const rockMat = new THREE.MeshStandardMaterial({ color: 0x555555 });
  const canyonMat = new THREE.MeshStandardMaterial({ color: 0x666666 });
  const jungleMat = new THREE.MeshStandardMaterial({ color: 0x777777 });
  const env = createEnvironment(scene, makeMockRenderer(), createNullTextures(), { ibl: 0.5 }, null, {
    materials: { reliefRockMat: rockMat, canyonRockMat: canyonMat, jungleCanopyDeepMat: jungleMat },
  });
  const s3WithLut = structuredClone(getBiomeSpec('amazon'));
  s3WithLut.water.landWater.mode = 'lut';
  s3WithLut.water.landWater.lut = spec2;
  setActiveBiomeOverride('amazon');
  env.applyLiveBiomeSpec(s3WithLut, { reBakePmrem: false });
  assert.equal(env.skyUniforms.uJungleMix.value, 1);
  assert.equal(env.oceanUniforms.uJungleMix.value, 1);

  // (c) Reset restores cross-biome PBR materials modified by Blender
  applySurfacePaletteOverrides(
    { reliefRockMat: rockMat, canyonRockMat: canyonMat, jungleCanopyDeepMat: jungleMat },
    { rock: 0xff0000, canyonCliff: 0x00ff00, jungleCanopyDeep: 0x0000ff }
  );
  setActiveBiomeOverride(null);
  applyBiomePatchToRegistry('ocean', { lighting: { fog: 0x98a6be } });
  env.updateBiome(0, 0, 0, 1, 'ocean');
  assert.equal(rockMat.color.getHex(), BUILTIN_BIOMES[0].surfacePalette.rock);
  assert.equal(canyonMat.color.getHex(), BUILTIN_BIOMES[1].surfacePalette.canyonCliff);
  assert.equal(jungleMat.color.getHex(), BUILTIN_BIOMES[2].surfacePalette.jungleCanopyDeep);
  env.disposePmrem();

  // (d) Compiler preserves non-default lighting/mist/pano/gi extras round-trip
  const modded = structuredClone(BUILTIN_BIOMES);
  modded[0].lighting.sunIntensity = 3.1;
  modded[0].lighting.sunDir = [0.2, 0.9, -0.3];
  modded[0].sky.horizonPanoUrl = 'assets/studio/biomes/ocean_horizon.webp';
  modded[0].clouds.panoUrl = 'assets/studio/biomes/ocean_clouds.webp';
  modded[0].water.mist = { density: 0.4, color: 0x123456, heightM: 6, nearM: 20, farM: 120 };
  modded[0].gi = { skyGain: 1.2, groundGain: 0.9, sunGain: 1.1, bounceGain: 0.8 };
  const src = generateBiomesBuiltinSource(modded, BIOMES_SOURCE_HASHES);
  assert.ok(src.includes('assets/studio/biomes/ocean_horizon.webp'));
  assert.ok(src.includes('assets/studio/biomes/ocean_clouds.webp'));
  assert.ok(src.includes('3.1'));
  assert.ok(src.includes('1.2'));

  // (e) Invalid LUT base64 / bounds / proto-pollution rejected cleanly without throwing
  assert.equal(decodeLandWaterLut({ width: 8, height: 8, dataBase64: '!!!not-base64!!!' }), null);
  assert.equal(
    validateBiomePatchPayload({
      biomeKey: 'ocean',
      patch: { water: { landWaterLut: { width: 8, height: 8, dataBase64: '!!!' } } },
    }).ok,
    false
  );
  assert.equal(
    validateBiomePatchPayload({
      biomeKey: 'ocean',
      patch: {
        water: {
          landWaterLut: {
            width: 8,
            height: 8,
            minX: 10,
            maxX: 10,
            dataBase64: Buffer.alloc(64).toString('base64'),
          },
        },
      },
    }).ok,
    false
  );
  assert.equal(
    validateBiomePatchPayload({
      biomeKey: 'ocean',
      patch: { surfacePalette: { constructor: 0x123456 } },
    }).ok,
    false
  );
  const badProtoDoc = loadBiomeJson('ocean');
  badProtoDoc.surfacePalette.prototype = 0x123456;
  assert.equal(validateBiomeDefinition(badProtoDoc).ok, false);

  // (f) Asymmetric off-center islet LUT parity across JS, isOverWater, bake_water_shadows & GPU bounds
  const W = 64,
    H = 64,
    minX = -120,
    maxX = 120,
    minZ = -310,
    spanZ = 360;
  const asym = new Uint8Array(W * H).fill(255);
  const cx = 42,
    cz = -180,
    rad = 14;
  for (let iy = 0; iy < H; iy++) {
    const zW = minZ + (iy / (H - 1)) * spanZ;
    for (let ix = 0; ix < W; ix++) {
      const xW = minX + (ix / (W - 1)) * (maxX - minX);
      if (Math.hypot(xW - cx, zW - cz) <= rad) asym[iy * W + ix] = 0;
    }
  }
  const asymLut = decodeLandWaterLut({ width: W, height: H, minX, maxX, minZ, spanZ, data: asym });
  setActiveLandWaterLut(asymLut);
  assert.equal(isOverWater(cx, cz, 1, 0), false);
  assert.equal(isOverWater(cx, cz + spanZ, 1, 0), false);
  assert.equal(isOverWater(-cx, cz, 1, 0), true);
  assert.equal(isOverWater(cx, -20, 1, 0), true);
  const shMask = new Uint8Array(W * H).fill(60);
  const maskedPx = maskWaterShadowWithLandLut(shMask, W, H, { minX, maxX, minZ, spanZ }, asymLut);
  assert.ok(maskedPx > 0 && maskedPx < W * H * 0.1);
  const ixHit = Math.round(((cx - minX) / (maxX - minX)) * (W - 1));
  const iyHit = Math.round(((cz - minZ) / spanZ) * (H - 1));
  assert.equal(shMask[iyHit * W + ixHit], 255);
  assert.equal(shMask[iyHit * W + (W - 1 - ixHit)], 60);
  setActiveLandWaterLut(null);

  // (g) Dirty-guard invariant: every public biome mutation updates uniforms/fog without going stale
  const dgScene = new THREE.Scene();
  dgScene.fog = new THREE.Fog(0x98a6be, 95, 315);
  const dgEnv = createEnvironment(dgScene, makeMockRenderer(), createNullTextures(), { ibl: 0.5 }, null);
  dgEnv.updateBiome(0, 0, 0, 1, 'ocean');
  const fogBefore = dgScene.fog.color.getHex();
  applyBiomePatchToRegistry('ocean', { lighting: { fog: 0x123456 } });
  dgEnv.updateBiome(0, 0, 0, 1, 'ocean');
  assert.equal(dgScene.fog.color.getHex(), 0x123456);
  setActiveBiomeOverride('canyon');
  dgEnv.updateBiome(0, 0, 0, 1, 'ocean');
  assert.equal(dgEnv.skyUniforms.uBiomeMix.value, BUILTIN_BIOMES[1].water.riverMix);
  resetBiomeRegistry();
  dgEnv.updateBiome(0, 0, 0, 1, 'ocean');
  assert.equal(dgScene.fog.color.getHex(), fogBefore);
  dgEnv.updateBiome(1, 0, 0, 1, 'canyon');
  assert.equal(dgEnv.skyUniforms.uBiomeMix.value, 1);
  dgEnv.disposePmrem();
  resetBiomeRegistry();
});
