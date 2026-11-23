import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { getAmazonRiverBounds, getWaterSurfaceFactor, isOverWater } from '../src/core/waterSurface.js';
import { buildTextures } from '../src/graphics/textures.js';
import { createEnvironment } from '../src/graphics/environment.js';
import {
  SHARED_WATER_UNIFORMS,
  syncWaterShaderUniforms,
  createRadialCollarGeometry,
  createWaterCollarMaterial,
  createWakeRibbonMaterial,
} from '../src/graphics/waterShaders.js';

createDomMock();

function makeMockRenderer() {
  const vec4 = new THREE.Vector4();
  return {
    capabilities: { isWebGL2: true, maxTextureSize: 4096 },
    extensions: { has: () => true, get: () => ({}) },
    state: { buffers: { depth: { setMask() {} }, color: { setMask() {} } } },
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

test('waterSurface SSOT matches Amazon river geometry and masks S1/S2 vs S3 banks', () => {
  const out = { center: 0, halfWidth: 0 };
  const b0 = getAmazonRiverBounds(0, out);
  assert.equal(b0, out);
  assert.ok(Math.abs(b0.center - 3.5) < 1e-6);
  assert.ok(Math.abs(b0.halfWidth - 15.5) < 1e-6);

  const b1 = getAmazonRiverBounds(120);
  assert.ok(b1.halfWidth >= 13.2 && b1.halfWidth <= 17.8);

  // S1 Ocean & S2 Canyon are always open water across flight corridor
  assert.equal(getWaterSurfaceFactor(24, -80, 1, 0), 1);
  assert.equal(getWaterSurfaceFactor(-24, -80, 2, 0), 1);
  assert.equal(isOverWater(24, -80, 1, 0), true);
  assert.equal(isOverWater(-24, -80, 2, 0), true);

  // S3 Amazon river center is water, deep forest banks are land
  const z = -150;
  const { center, halfWidth } = getAmazonRiverBounds(z);
  assert.equal(getWaterSurfaceFactor(center, z, 3, 1), 1);
  assert.equal(isOverWater(center, z, 3, 1), true);
  assert.equal(getWaterSurfaceFactor(center + halfWidth + 6, z, 3, 1), 0);
  assert.equal(isOverWater(center + halfWidth + 6, z, 3, 1), false);

  // Smooth transition on bank rim and partial jungleMix crossfade
  const rim = getWaterSurfaceFactor(center + halfWidth, z, 3, 1);
  assert.ok(rim > 0 && rim < 1);
  const crossfade = getWaterSurfaceFactor(center + halfWidth + 10, z, 1, 0.5);
  assert.ok(Math.abs(crossfade - 0.5) < 1e-6);
});

test('buildTextures builds seamless RGBA8 oceanFoamMap (Worley lace + froth + swell + mist)', () => {
  const textures = buildTextures();
  const foam = textures.oceanFoamMap;
  assert.ok(foam instanceof THREE.DataTexture);
  assert.equal(foam.image.width, 256);
  assert.equal(foam.image.height, 256);
  assert.equal(foam.generateMipmaps, true);
  assert.equal(foam.wrapS, THREE.RepeatWrapping);
  assert.equal(foam.wrapT, THREE.RepeatWrapping);

  const data = foam.image.data;
  const mins = [255, 255, 255, 255];
  const maxs = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 4; c++) {
      if (data[i + c] < mins[c]) mins[c] = data[i + c];
      if (data[i + c] > maxs[c]) maxs[c] = data[i + c];
    }
  }
  // All 4 channels must have real dynamic range (no dead/flat channels)
  for (let c = 0; c < 4; c++) {
    assert.ok(maxs[c] - mins[c] > 100, `Channel ${c} dynamic range too small: ${mins[c]}..${maxs[c]}`);
  }
  // Alpha radial mist puff is bright at center (128,128) and zero at corners (0,0)
  const cornerAlpha = data[3];
  const centerAlpha = data[(128 * 256 + 128) * 4 + 3];
  assert.equal(cornerAlpha, 0);
  assert.ok(centerAlpha > 150);
});

test('createEnvironment scales uWaterQuality by preset (MOBILE/PERFORMANCE = 0, HIGH/default = 1)', () => {
  const textures = buildTextures();
  const envMobile = createEnvironment(new THREE.Scene(), makeMockRenderer(), textures, {
    ibl: 0.45,
    preset: 'MOBILE',
  });
  assert.equal(envMobile.oceanUniforms.uWaterQuality.value, 0);
  assert.equal(envMobile.oceanUniforms.uFoamTex.value, textures.oceanFoamMap);

  const envHigh = createEnvironment(new THREE.Scene(), makeMockRenderer(), textures, {
    ibl: 0.62,
    preset: 'HIGH',
  });
  assert.equal(envHigh.oceanUniforms.uWaterQuality.value, 1);
});

test('waterShaders builds polar collar geometry, instanced surf shader, wake ribbon shader, and syncs shared uniforms', () => {
  const geo = createRadialCollarGeometry(4, 9, 16, 2);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  assert.equal(pos.count, 17 * 3);
  assert.equal(uv.getY(0), 0);
  assert.equal(uv.getY(pos.count - 1), 1);
  assert.ok(Math.abs(Math.hypot(pos.getX(0), pos.getY(0)) - 4) < 1e-4);
  assert.ok(Math.abs(Math.hypot(pos.getX(pos.count - 1), pos.getY(pos.count - 1)) - 9) < 1e-4);

  const fog = new THREE.Fog(0xc49470, 80, 300);
  syncWaterShaderUniforms(12.5, 420.0, fog);
  assert.equal(SHARED_WATER_UNIFORMS.uTime.value, 12.5);
  assert.equal(SHARED_WATER_UNIFORMS.uScrollZ.value, 420.0);
  assert.equal(SHARED_WATER_UNIFORMS.uFogNear.value, 80);
  assert.equal(SHARED_WATER_UNIFORMS.uFogFar.value, 300);
  assert.ok(SHARED_WATER_UNIFORMS.uFogColor.value.r > 0.5);

  const collarMat = createWaterCollarMaterial({ foamTex: new THREE.DataTexture(new Uint8Array(16), 2, 2) });
  assert.equal(collarMat.isShaderMaterial, true);
  assert.equal(collarMat.uniforms.uTime, SHARED_WATER_UNIFORMS.uTime);
  assert.ok(collarMat.vertexShader.includes('USE_INSTANCING'));
  assert.ok(collarMat.fragmentShader.includes('horizonIgn'));

  const wakeMat = createWakeRibbonMaterial({ foamTex: new THREE.DataTexture(new Uint8Array(16), 2, 2) });
  assert.equal(wakeMat.isShaderMaterial, true);
  assert.equal(wakeMat.customProgramCacheKey(), 'water-wake-ribbon-v1');
  assert.ok(wakeMat.fragmentShader.includes('horizonIgn'));

  // Default fallback branches
  syncWaterShaderUniforms(1.0, 2.0, null);
  assert.equal(createWaterCollarMaterial().uniforms.uFoamTex.value, null);
  assert.equal(createWakeRibbonMaterial().uniforms.uFoamTex.value, null);
});
