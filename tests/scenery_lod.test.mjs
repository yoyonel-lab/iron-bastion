import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createSceneryLodSystem } from '../src/entities/sceneryLod.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';

function makeDummyMats() {
  const mat = new THREE.MeshBasicMaterial();
  return new Proxy(
    {},
    {
      get(_t, k) {
        return typeof k === 'string' ? mat : undefined;
      },
    }
  );
}

test('createSceneryLodSystem renders full-quality instanced meshes across Phase 1 horizon and respects Phase 2 culling', () => {
  const world = new THREE.Group();
  const sys = createSceneryLodSystem(world);

  const tpl = new THREE.Group();
  const part = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
  part.updateMatrix();
  tpl.add(part);

  const instBatch = sys.registerInstancedGroup(tpl, 4);
  const proxy = new THREE.Object3D();
  proxy.position.set(0, 0, -290);
  proxy.visible = false;
  instBatch.slots.push({ mesh: proxy, currPos: proxy.position, prevPos: proxy.position.clone() });

  const heroBatch = sys.registerHeroHorizonGroup(tpl, 2);
  const hero = new THREE.Group();
  hero.position.set(0, 0, -290);
  hero.visible = false;
  heroBatch.slots.push({ mesh: hero, currPos: hero.position, prevPos: hero.position.clone() });

  // Phase 1 extended horizon: proxy renders instanced, hero renders textured horizon-lead clone
  sys.sync({ phase: 1 });
  let st = sys.getLodStats();
  assert.equal(st.active, 1);
  assert.equal(st.horizonLead, 1);
  assert.equal(st.drawCalls, 2);

  // Hero enters normal sim window (mesh.visible=true): hero horizon-lead clone turns off
  hero.position.set(0, 0, -120);
  hero.visible = true;
  sys.sync({ phase: 1 });
  st = sys.getLodStats();
  assert.equal(st.active, 2);
  assert.equal(st.horizonLead, 0);
  assert.equal(st.drawCalls, 1);

  // Phase 2 strict culling: mesh.visible=false hides both instanced & hero horizon batches
  proxy.visible = false;
  hero.visible = false;
  sys.sync({ phase: 2 });
  st = sys.getLodStats();
  assert.equal(st.active, 0);
  assert.equal(st.horizonLead, 0);
  assert.equal(st.hidden, 2);
  assert.equal(st.drawCalls, 0);
});

test('All 3 biome scenery lists expose unified instancedMeshes, syncInstances, and getLodStats', () => {
  const mats = makeDummyMats();
  const s1 = spawnCorridorScenery(new THREE.Group(), mats);
  const s2 = spawnCanyonScenery(new THREE.Group(), mats);
  const s3 = spawnJungleScenery(new THREE.Group(), mats);

  for (const list of [s1, s2, s3]) {
    assert.ok(list.instancedMeshes.length >= 4);
    list.syncInstances({ phase: 1 });
    const stats = list.getLodStats();
    assert.ok(stats.active > 0);
    for (const s of list) s.mesh.visible = false;
    list.syncInstances();
    assert.equal(list.getLodStats().active, 0);
    assert.equal(list.getLodStats().horizonLead, 0);
  }
});

function expectedSlotMatrix(mesh, localMat) {
  mesh.updateMatrix();
  return new THREE.Matrix4().multiplyMatrices(mesh.matrix, localMat);
}

function assertBitExactPartMatrices(batch, activeSlots) {
  for (let p = 0; p < batch.parts.length; p++) {
    const part = batch.parts[p];
    assert.equal(part.inst.count, activeSlots.length);
    for (let idx = 0; idx < activeSlots.length; idx++) {
      const slot = activeSlots[idx];
      const ovMat = slot.partMats?.[p] || part.localMat;
      const ref = expectedSlotMatrix(slot.mesh, ovMat).elements;
      const actual = part.inst.instanceMatrix.array;
      const off = idx * 16;
      for (let k = 0; k < 16; k++) {
        const expectedF32 = Math.fround(ref[k]);
        assert.equal(
          actual[off + k],
          expectedF32,
          `bit-exact Float32 mismatch at part=${p}, idx=${idx}, elem=${k}: got ${actual[off + k]} !== ${expectedF32}`
        );
      }
    }
  }
}

test('Track G matrix cache: bit-exact transforms, zero immobile upload, translation-only fast path, rotation/scale invalidation, culling & partMats', () => {
  const world = new THREE.Group();
  const sys = createSceneryLodSystem(world);

  const tpl = new THREE.Group();
  const partA = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
  partA.position.set(1.5, -0.75, 2.25);
  partA.rotation.set(0.2, -0.4, 0.1);
  partA.scale.set(1.2, 0.8, 1.5);
  const partB = new THREE.Mesh(new THREE.BoxGeometry(1, 3, 1), new THREE.MeshBasicMaterial());
  partB.position.set(-3.1, 4.2, -1.7);
  tpl.add(partA, partB);

  const batch = sys.registerInstancedGroup(tpl, 4);
  const makeSlot = (kind, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
    const mesh = new THREE.Group();
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    mesh.scale.set(sx, sy, sz);
    mesh.visible = true;
    return { kind, mesh, currPos: mesh.position, prevPos: mesh.position.clone() };
  };

  const slot0 = makeSlot('cliff', -12.5, 3.25, -40.75, 0.15, 0.7, -0.25, 1.4, 2.1, 0.9);
  const slot1 = makeSlot('butte', 18.25, -1.5, -120.125, -0.3, 1.1, 0.4, 0.75, 1.35, 1.8);
  batch.slots.push(slot0, slot1);

  const im0 = batch.parts[0].inst.instanceMatrix;
  const im1 = batch.parts[1].inst.instanceMatrix;

  // (a) Initial placement: bit-exact matrices & version increments (needsUpdate=true)
  const v0Init = im0.version;
  const v1Init = im1.version;
  sys.sync({ phase: 1 });
  assertBitExactPartMatrices(batch, [slot0, slot1]);
  assert.equal(im0.version, v0Init + 1);
  assert.equal(im1.version, v1Init + 1);

  // (b) Immobile frame: skips upload (version unchanged)
  let updateMatrixCalls = 0;
  const origUpdate0 = slot0.mesh.updateMatrix.bind(slot0.mesh);
  const origUpdate1 = slot1.mesh.updateMatrix.bind(slot1.mesh);
  slot0.mesh.updateMatrix = () => {
    updateMatrixCalls++;
    origUpdate0();
  };
  slot1.mesh.updateMatrix = () => {
    updateMatrixCalls++;
    origUpdate1();
  };
  const v0Immobile = im0.version;
  const v1Immobile = im1.version;
  sys.sync({ phase: 1 });
  assert.equal(updateMatrixCalls, 0, 'immobile frame must skip updateMatrix()');
  assert.equal(im0.version, v0Immobile, 'immobile frame must skip GPU upload');
  assert.equal(im1.version, v1Immobile);

  // (c) Translation-only scroll: skips updateMatrix(), triggers upload, and stays IEEE-754 bit-exact
  slot0.mesh.position.set(-12.5, 3.25, -24.375);
  slot1.mesh.position.set(18.25, -1.5, -103.75);
  sys.sync({ phase: 1 });
  assert.equal(updateMatrixCalls, 0, 'translation-only scroll must NOT call updateMatrix()');
  assert.equal(im0.version, v0Immobile + 1);
  // Restore real updateMatrix temporarily inside reference check without counting spy calls
  slot0.mesh.updateMatrix = origUpdate0;
  slot1.mesh.updateMatrix = origUpdate1;
  assertBitExactPartMatrices(batch, [slot0, slot1]);

  // (d) Rotation & scale mutation: RS_EPS=1e-5 skips sub-epsilon noise, rebuilds on larger delta
  const v0SubEps = im0.version;
  const origScaleX = slot1.mesh.scale.x;
  const origRotY = slot0.mesh.rotation.y;
  slot0.mesh.rotation.y += 1e-6;
  slot1.mesh.scale.x += 1e-6;
  sys.sync({ phase: 1 });
  assert.equal(im0.version, v0SubEps, 'sub-RS_EPS rotation/scale noise must NOT trigger rebuild');
  slot0.mesh.rotation.y = origRotY;
  slot1.mesh.scale.x = origScaleX;

  slot0.mesh.rotation.y += 0.55;
  slot1.mesh.scale.set(2.0, 1.1, 0.65);
  const v0Rot = im0.version;
  sys.sync({ phase: 1 });
  assert.equal(im0.version, v0Rot + 1);
  assertBitExactPartMatrices(batch, [slot0, slot1]);

  // (e) Slot culling / index shift and re-insertion at occupied index 0
  slot0.mesh.position.z = -400; // culled in Phase 1 (< EXTENDED_SCENERY_MIN_Z)
  const v0Cull = im0.version;
  sys.sync({ phase: 1 });
  assert.equal(im0.version, v0Cull + 1);
  assertBitExactPartMatrices(batch, [slot1]);

  // Swap: slot0 returns to index 0 while slot1 is culled (slot0._lodMatCache.lastIdx was 0 earlier!)
  slot0.mesh.position.z = -50;
  slot1.mesh.position.z = -400;
  const v0Swap = im0.version;
  sys.sync({ phase: 1 });
  assert.equal(im0.version, v0Swap + 1);
  assertBitExactPartMatrices(batch, [slot0]);

  // (f) partMats override + length mismatch warning
  const ov0 = new THREE.Matrix4().makeTranslation(5, 6, 7);
  const ov1 = new THREE.Matrix4().makeRotationX(0.45);
  slot0.partMats = [ov0, ov1];
  sys.sync({ phase: 1 });
  assertBitExactPartMatrices(batch, [slot0]);

  const warns = [];
  const origWarn = console.warn;
  console.warn = (...args) => warns.push(args);
  try {
    slot0.partMats = [ov0];
    sys.sync({ phase: 1 });
    assert.equal(warns.length, 1);
  } finally {
    console.warn = origWarn;
  }
});
