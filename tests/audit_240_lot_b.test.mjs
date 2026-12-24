import test from 'node:test';
import assert from 'node:assert/strict';
import { AO_UV2_MAGIC, AO_UV2_VERSION, decodeAoUv2Binary } from '../src/graphics/aoUv2Binary.js';
import { encodeDecisionTraceBinary, decodeDecisionTraceBinary } from '../src/core/analysisTrace.js';
import { encodeSectorCheckpoint, decodeSectorCheckpoint } from '../src/core/sectorCheckpoint.js';
import { GAME_STATE } from '../src/core/gameFsm.js';

test('Issue #240 #17: decodeAoUv2Binary rejects truncated per-geometry payload before Float32Array', () => {
  const buf = new ArrayBuffer(64);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  view.setUint32(0, AO_UV2_MAGIC, true);
  view.setUint32(4, AO_UV2_VERSION, true);
  view.setUint32(8, 1, true); // count = 1
  // entry starts at byte 12 (aligned 4)
  view.setUint16(12, 2, true); // idLen = 2
  u8[14] = 97; // 'a'
  u8[15] = 98; // 'b'
  view.setUint32(16, 0x12345678, true); // geomHash
  view.setFloat32(20, 1.0, true); // ppm
  view.setUint16(24, 1, true); // geoCount = 1
  view.setUint32(26, 1000, true); // vertCounts[0] = 1000 -> requires 8000 bytes
  assert.throws(() => decodeAoUv2Binary(buf), /Truncated IBUV data/);
});

test('Issue #240 #21: encodeDecisionTraceBinary preserves valid UTF-8 boundaries and checks uint16 bounds', () => {
  // Multi-byte 4-byte emoji repeated past 255 bytes must not produce U+FFFD replacement chars
  const label = '🚀'.repeat(80); // 320 UTF-8 bytes
  const bin = encodeDecisionTraceBinary({
    mode: 'test',
    strategy: 'unit',
    entries: [[0, 1, label, 10, 0, 0, 0]],
  });
  const dec = decodeDecisionTraceBinary(bin);
  const decodedLabel = dec.entries[0][2];
  assert.equal(decodedLabel.includes('\uFFFD'), false);
  assert.ok(new TextEncoder().encode(decodedLabel).byteLength <= 255);

  assert.throws(
    () =>
      encodeDecisionTraceBinary({
        mode: 'x'.repeat(70000),
        strategy: '',
        entries: [],
      }),
    /meta exceeds uint16 limit/
  );
});

test('Issue #240 #22: encodeSectorCheckpoint clamps weaponTier to decode-valid 1..3 range', () => {
  const base = {
    tick: 10,
    level: 1,
    fsmState: GAME_STATE.CORRIDOR_PLAY,
    bombs: 3,
    score: 100,
    rngState: 1,
    vfxRngState: 2,
    simTime: 1,
    worldScrollZ: 10,
    worldSpeed: 72,
    shipPosX: 0,
    shipPosY: 6,
    shipVelX: 0,
    shipVelY: 0,
    shield: 100,
    boost: 100,
    biomeMix: 0,
    jungleMix: 0,
  };
  const decLow = decodeSectorCheckpoint(encodeSectorCheckpoint({ ...base, weaponTier: 0 }));
  assert.equal(decLow.weaponTier, 1);
  const decHigh = decodeSectorCheckpoint(encodeSectorCheckpoint({ ...base, weaponTier: 99 }));
  assert.equal(decHigh.weaponTier, 3);
});

test('Issue #240 #14: shipPreview.dispose removes all pointer/wheel/context listeners and disposes scene resources', async () => {
  const { createShipPreview } = await import('../src/graphics/shipPreview.js');
  const { createArwingRig } = await import('../src/entities/ArwingRig.js');
  const listeners = new Map();
  const canvas = {
    getBoundingClientRect: () => ({ width: 560, height: 176 }),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => listeners.get(ev)?.delete(fn),
    setPointerCapture() {},
  };
  let rendererDisposed = false;
  const preview = createShipPreview({
    canvas,
    win: {
      devicePixelRatio: 1,
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
    },
    getSettings: () => ({ livery: 'default' }),
    createArwingRig,
    createRenderer: () => ({
      setPixelRatio() {},
      setSize() {},
      setClearColor() {},
      render() {},
      dispose: () => (rendererDisposed = true),
    }),
  });
  preview.setActive(true);
  for (const ev of [
    'pointerdown',
    'pointermove',
    'pointerup',
    'pointercancel',
    'wheel',
    'webglcontextlost',
    'webglcontextrestored',
  ]) {
    assert.equal(listeners.get(ev)?.size, 1, `expected ${ev} listener attached`);
  }
  preview.dispose();
  for (const ev of [
    'pointerdown',
    'pointermove',
    'pointerup',
    'pointercancel',
    'wheel',
    'webglcontextlost',
    'webglcontextrestored',
  ]) {
    assert.equal(listeners.get(ev)?.size, 0, `expected ${ev} listener removed`);
  }
  assert.equal(rendererDisposed, true);
  // Double dispose must be idempotent
  assert.doesNotThrow(() => preview.dispose());
});

test('Issue #240 #19: waterVfx resolves wing_inner-only detached to coreStub (parity with waterPenetration)', async () => {
  const THREE = await import('three');
  const { createWaterVfx } = await import('../src/graphics/waterVfx.js');
  const scene = new THREE.Scene();
  const vfx = createWaterVfx(
    scene,
    { oceanFoamMap: new THREE.DataTexture(new Uint8Array(16), 2, 2) },
    { preset: 'HIGH' }
  );
  const arwing = {
    shipRoot: new THREE.Object3D(),
    attitudePivot: new THREE.Object3D(),
    rollSpinPivot: new THREE.Object3D(),
  };
  arwing.shipRoot.position.set(0, 2.4, 0);
  const state = {
    level: 1,
    biomeMix: 0,
    jungleMix: 0,
    worldSpeed: 72,
    plateauY: 0,
    fsm: { current: GAME_STATE.CORRIDOR_PLAY },
    shipDamage: {
      parts: {
        wing_tip_l: { detached: false },
        wing_inner_l: { detached: false },
        wing_tip_r: { detached: false },
        wing_inner_r: { detached: true },
      },
    },
  };
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 10 });
  const s = vfx.getStats();
  assert.ok(Math.abs(s.tipR[0]) < 1.2, `Expected coreStub x < 1.2, got ${s.tipR[0]}`);
});

test('Issue #240 #20: giSceneExtractor restores hero mesh transform even when traversal throws', async () => {
  const THREE = await import('three');
  const { extractSectorTriangleScene } = await import('../src/graphics/giSceneExtractor.js');
  const badMesh = new THREE.Group();
  badMesh.position.set(12, 34, -56);
  badMesh.scale.set(2, 3, 4);
  badMesh.traverse = () => {
    throw new Error('simulated traverse failure');
  };
  assert.throws(
    () =>
      extractSectorTriangleScene(
        {
          shadowBatches: [
            { mode: 'heroHorizon', slots: [{ kind: 'oilrig', mesh: badMesh, currPos: badMesh.position }] },
          ],
        },
        { level: 1 }
      ),
    /simulated traverse failure/
  );
  assert.deepEqual(badMesh.position.toArray(), [12, 34, -56]);
  assert.deepEqual(badMesh.scale.toArray(), [2, 3, 4]);
});
