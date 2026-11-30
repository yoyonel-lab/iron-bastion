import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createGRing, computeRingProximity, updateGRingAnimations } from '../src/entities/scenery.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createRingCollectVfx } from '../src/graphics/ringCollectVfx.js';
import { SIM_EVENT, createOutbox } from '../src/core/outbox.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';

test('G-Rings build PBR torus, HDR core, and magnetic field with shared uTime', () => {
  const std = createGRing(false);
  const upg = createGRing(true);

  assert.equal(std.children.length, 3);
  assert.equal(upg.children.length, 3);
  assert.equal(std.userData.isUpgrade, false);
  assert.equal(upg.userData.isUpgrade, true);

  assert.ok(std.userData.torus.material.metalness >= 0.9);
  assert.ok(std.userData.torus.material.roughness <= 0.2);
  assert.ok(std.userData.torus.material.emissiveIntensity > 0);
  assert.ok(upg.userData.torus.material.metalness >= 0.9);

  updateGRingAnimations(3.75);
  assert.ok(Math.abs(std.userData.inner.material.uniforms.uTime.value - 3.75) < 1e-5);
  assert.ok(Math.abs(std.userData.field.material.uniforms.uTime.value - 3.75) < 1e-5);
  assert.ok(Math.abs(upg.userData.field.material.uniforms.uTime.value - 3.75) < 1e-5);

  // Per-ring proximity uniform isolates rings cleanly & computeRingProximity ramps on approach/alignment
  std.userData.setProximity(0.9);
  upg.userData.setProximity(0.1);
  assert.ok(Math.abs(std.userData.inner.material.uniforms.uProximity.value - 0.9) < 1e-5);
  assert.ok(Math.abs(upg.userData.inner.material.uniforms.uProximity.value - 0.1) < 1e-5);

  const ship = new THREE.Vector3(0, 6, 0);
  const farProx = computeRingProximity(new THREE.Vector3(0, 6, -80), ship);
  const midOffAxis = computeRingProximity(new THREE.Vector3(16, 6, -24), ship);
  const midOnAxis = computeRingProximity(new THREE.Vector3(1, 6, -24), ship);
  const nearOnAxis = computeRingProximity(new THREE.Vector3(0, 6, -10), ship);
  assert.equal(farProx, 0);
  assert.ok(midOnAxis > midOffAxis);
  assert.ok(nearOnAxis > midOnAxis);
  assert.ok(nearOnAxis >= 0.95);
});

test('ArwingRig builds conformal electric energyShell hidden at rest and part-masked', () => {
  const rig = createArwingRig({});
  assert.ok(rig.energyShell?.mesh);
  assert.equal(rig.energyShell.mesh.visible, false);
  assert.equal(rig.energyShell.mesh.castShadow, false);
  assert.equal(rig.energyShell.mesh.userData.isEnergyShell, true);
  assert.ok(rig.energyShell.mesh.geometry.attributes.aPartId);
  assert.ok(rig.energyShell.uniforms.uIntensity);
});

test('createRingCollectVfx tracks live ship target, contracts magnetic loops, and emits Gold / Cyan / Repair infusion', () => {
  const parent = new THREE.Group();
  const vfx = createRingCollectVfx(parent);
  const shipPos = new THREE.Vector3(2, 6, -4);

  // 1. Gold Standard pickup
  vfx.trigger(-4, 5, -18, false, 0);
  assert.equal(vfx.slots[0].active, true);
  assert.equal(vfx.slots[0].group.visible, true);

  let inf = vfx.update(0.08, shipPos);
  assert.equal(vfx.slots[0].flashMesh.visible, true);
  assert.ok(vfx.slots[0].flashMat.uniforms.uOpacity.value > 0.2);
  assert.equal(inf.alpha, 0);

  shipPos.set(5, 8, -2);
  inf = vfx.update(0.36, shipPos);
  assert.equal(vfx.slots[0].flashMesh.visible, false);
  assert.ok(inf.alpha > 0.5);
  assert.ok(inf.innerR > inf.innerB);
  assert.ok(vfx.slots[0].loops[0].mesh.position.distanceTo(shipPos) < 2.0);
  assert.ok(vfx.slots[0].loops[0].mesh.scale.x < 1.0);

  inf = vfx.update(0.5, shipPos);
  assert.equal(vfx.slots[0].active, false);
  assert.equal(vfx.slots[0].group.visible, false);
  assert.equal(inf.alpha, 0);

  // 2. Cyan Upgrade pickup
  vfx.trigger(0, 6, -12, true, 0);
  inf = vfx.update(0.45, shipPos);
  assert.ok(inf.alpha > 0.5);
  assert.ok(inf.innerB > inf.innerR);

  // 3. Standard + Wing Repair pickup -> Emerald infusion tint
  vfx.clear();
  vfx.trigger(0, 6, -12, false, 1);
  inf = vfx.update(0.45, shipPos);
  assert.ok(inf.alpha > 0.5);
  assert.ok(inf.innerG > inf.innerR);
  assert.ok(inf.innerG > inf.innerB);

  vfx.dispose();
  assert.equal(parent.children.length, 0);
});

test('outboxConsumer routes SIM_EVENT.VFX_RING_COLLECT in normal and attract modes', () => {
  const outbox = createOutbox(16);
  const calls = [];
  let attract = false;
  const consumer = createOutboxConsumer({
    doc: null,
    isAttractMode: () => attract,
    onRingCollect: (...args) => calls.push(args),
  });

  outbox.emit(SIM_EVENT.VFX_RING_COLLECT, -10.5, 8.2, -12, 1, '', '', '', 2);
  outbox.drain((slot) => consumer.handle(slot));
  assert.deepEqual(calls[0], [-10.5, 8.2, -12, true, 2]);

  attract = true;
  outbox.emit(SIM_EVENT.VFX_RING_COLLECT, 4.0, 6.0, -5, 0, '', '', '', 0);
  outbox.drain((slot) => consumer.handle(slot));
  assert.deepEqual(calls[1], [4.0, 6.0, -5, false, 0]);
});
