import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  WATER_RIPPLE_SLOTS,
  SHARED_WATER_PENETRATION_UNIFORMS,
  WATER_RIPPLE_FRAG_PARS,
  bindWaterRippleUniforms,
  createWaterPenetrationSystem,
} from '../src/graphics/waterPenetration.js';

function makeMockArwing() {
  const shipRoot = new THREE.Group();
  const attitudePivot = new THREE.Group();
  const rollSpinPivot = new THREE.Group();
  shipRoot.add(attitudePivot);
  attitudePivot.add(rollSpinPivot);

  const solidMesh = new THREE.Mesh(
    new THREE.BoxGeometry(8, 0.4, 2),
    new THREE.MeshStandardMaterial({ color: 0x3366ff })
  );
  const transparentMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.4 })
  );
  const nonIndexedGeo = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const vCount = nonIndexedGeo.attributes.position.count;
  const colArr = new Float32Array(vCount * 3).fill(0.8);
  nonIndexedGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  const nonIndexedMesh = new THREE.Mesh(nonIndexedGeo, new THREE.MeshStandardMaterial({ vertexColors: true }));
  rollSpinPivot.add(solidMesh, transparentMesh, nonIndexedMesh);

  return { shipRoot, attitudePivot, rollSpinPivot };
}

function makeMockDebrisPool(positions) {
  const slots = positions.map((p) => {
    const geo = new THREE.BoxGeometry(0.8, 0.4, 0.8);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
    mesh.position.set(p[0], p[1], p[2]);
    mesh.visible = p[3] ?? true;
    return { mesh };
  });
  return {
    activeCount: slots.length,
    activeIndices: slots.map((_, i) => i),
    slots,
  };
}

test('waterPenetration: idle state keeps zero active draw calls, stencilWrite=false, and ripple skip enabled', () => {
  const scene = new THREE.Scene();
  const oceanMat = new THREE.MeshStandardMaterial({ stencilWrite: true });
  const textures = { oceanFoamMap: new THREE.DataTexture(new Uint8Array(16), 2, 2) };
  const settings = { preset: 'HIGH' };
  const sys = createWaterPenetrationSystem(scene, textures, settings, oceanMat);

  const uniforms = {};
  bindWaterRippleUniforms(uniforms);
  assert.equal(uniforms.uWaterRipples, SHARED_WATER_PENETRATION_UNIFORMS.uWaterRipples);
  assert.equal(uniforms.uWaterRipples.value.length, WATER_RIPPLE_SLOTS);
  assert.match(WATER_RIPPLE_FRAG_PARS, /evalWaterRipplesSlope/);
  assert.match(WATER_RIPPLE_FRAG_PARS, /evalPristineGrid/);
  assert.match(WATER_RIPPLE_FRAG_PARS, /evalGridDeriv/);

  const arwing = makeMockArwing();
  arwing.shipRoot.position.set(0, 6.0, -6);
  const state = { level: 1, plateauY: 0, biomeMix: 0, jungleMix: 0, worldSpeed: 72 };
  sys.update({ dt: 0.016, state, arwing, arenas: null, renderScrollZ: 0, waterVfx: null });

  const st = sys.getStats();
  assert.equal(st.wingPenetrationL, 0);
  assert.equal(st.wingPenetrationR, 0);
  assert.equal(st.arwingSubmergedVisible, false);
  assert.equal(st.roosterActive, 0);
  assert.equal(st.debrisSubmergedActive, 0);
  assert.equal(st.ripplesActive, 0);
  assert.equal(st.debug, false);
  assert.equal(oceanMat.stencilWrite, false);
  assert.equal(SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled.value, 0);
  assert.equal(SHARED_WATER_PENETRATION_UNIFORMS.uWaterPenDebug.value, 0);

  sys.setDebug(true);
  assert.equal(sys.getStats().debug, true);
  assert.equal(SHARED_WATER_PENETRATION_UNIFORMS.uWaterPenDebug.value, 1);

  // Null-guard early return
  sys.update({ dt: 0.016, state: null, arwing });
  sys.dispose();
  assert.equal(SHARED_WATER_PENETRATION_UNIFORMS.uWaterPenDebug.value, 0);
});

test('waterPenetration: 82 deg banked wingtip activates submerged stencil pass, rooster-tail, spray, and ripples', () => {
  const scene = new THREE.Scene();
  const oceanMat = new THREE.MeshStandardMaterial({ stencilWrite: false });
  const textures = { oceanFoamMap: new THREE.DataTexture(new Uint8Array(16), 2, 2) };
  const settings = { preset: 'HIGH' };
  const sys = createWaterPenetrationSystem(scene, textures, settings, oceanMat);

  const arwing = makeMockArwing();
  arwing.shipRoot.position.set(0, 2.15, -6);
  arwing.rollSpinPivot.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), (82 * Math.PI) / 180);

  const puffs = [];
  const mockVfx = { spawnMistPuff: (p) => puffs.push(p) };
  const state = {
    level: 1,
    plateauY: 0,
    biomeMix: 0,
    jungleMix: 0,
    worldSpeed: 76,
    shipDamage: { parts: { wing_tip_r: { detached: true }, wing_inner_r: { detached: false } } },
  };

  for (let i = 0; i < 4; i++) {
    sys.update({ dt: 0.025, state, arwing, arenas: null, renderScrollZ: i * 2, waterVfx: mockVfx });
  }

  const st = sys.getStats();
  assert.ok(st.wingPenetrationL > 0.5, `expected deep left wingtip penetration, got ${st.wingPenetrationL}`);
  assert.equal(st.arwingSubmergedVisible, true);
  assert.equal(st.roosterActive, 1);
  assert.equal(st.ripplesActive, 1);
  assert.equal(oceanMat.stencilWrite, true);
  assert.equal(SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled.value, 1);
  assert.ok(puffs.length > 0, 'expected wing-slice mist puffs emitted');

  // Test right-side dip with shortened outer wingtip (detached) at low skim altitude
  arwing.shipRoot.position.set(0, 1.4, -6);
  arwing.rollSpinPivot.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), (-82 * Math.PI) / 180);
  state.shipDamage.parts.wing_inner_l = { detached: true };
  sys.update({ dt: 0.025, state, arwing, arenas: null, renderScrollZ: 10, waterVfx: mockVfx });
  assert.ok(sys.getStats().wingPenetrationR > 0.2);

  // Pull up out of water -> ripple decays to idle, stencilWrite turns off
  arwing.shipRoot.position.set(0, 8.0, -6);
  for (let i = 0; i < 40; i++) {
    sys.update({ dt: 0.05, state, arwing, arenas: null, renderScrollZ: 12, waterVfx: mockVfx });
  }
  assert.equal(sys.getStats().arwingSubmergedVisible, false);
  assert.equal(sys.getStats().ripplesActive, 0);
  assert.equal(oceanMat.stencilWrite, false);
  assert.equal(SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled.value, 0);

  sys.dispose();
});

test('waterPenetration: submerged debris overlays, boil puffs, splash ripples, MOBILE gating, and reset', () => {
  const scene = new THREE.Scene();
  const oceanMat = new THREE.MeshStandardMaterial({ stencilWrite: false });
  const textures = { oceanFoamMap: new THREE.DataTexture(new Uint8Array(16), 2, 2) };
  const settings = { preset: 'BALANCED' };
  const sys = createWaterPenetrationSystem(scene, textures, settings, oceanMat);

  const arwing = makeMockArwing();
  arwing.shipRoot.position.set(0, 9.0, -6);
  const arenas = {
    debrisPool: makeMockDebrisPool([
      [-2, -0.5, -12, true], // submerged -> visible overlay + boil
      [1, -1.8, -14, true], // submerged -> visible overlay + boil
      [3, 4.0, -10, true], // high in air -> skipped
      [0, -6.0, -10, true], // too deep -> skipped
      [0, -0.5, -12, false], // hidden -> skipped
    ]),
  };
  const puffs = [];
  const mockVfx = { spawnMistPuff: (p) => puffs.push(p) };
  const state = { level: 1, plateauY: 0, biomeMix: 0, jungleMix: 0, worldSpeed: 72 };

  sys.registerSplashRipple(-2, -12, 1.4);
  sys.registerSplashRipple(1, -14, 1.0);
  for (let i = 0; i < 5; i++) {
    sys.update({ dt: 0.05, state, arwing, arenas, renderScrollZ: 0, waterVfx: mockVfx });
  }

  const st = sys.getStats();
  assert.equal(st.debrisSubmergedActive, 2);
  assert.equal(st.ripplesActive, 2);
  assert.equal(oceanMat.stencilWrite, true);
  assert.equal(SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled.value, 1);
  assert.ok(puffs.length > 0, 'expected cavitation boil puffs above sinking debris');

  // MOBILE disables oceanMat ripple shader loop while keeping overlays functional
  settings.preset = 'MOBILE';
  sys.update({ dt: 0.05, state, arwing, arenas, renderScrollZ: 0, waterVfx: mockVfx });
  assert.equal(SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled.value, 0);

  // Large scroll jump / level switch triggers automatic reset
  state.level = 3;
  state.plateauY = 14;
  state.jungleMix = 1;
  arwing.shipRoot.visible = false;
  sys.update({ dt: 0.05, state, arwing, arenas: { debrisPool: makeMockDebrisPool([]) }, renderScrollZ: 200 });
  assert.equal(sys.getStats().ripplesActive, 0);
  assert.equal(sys.getStats().debrisSubmergedActive, 0);
  assert.equal(oceanMat.stencilWrite, false);

  // Ripples expire cleanly after 2.6s
  settings.preset = 'HIGH';
  sys.registerSplashRipple(0, -10, 1.2);
  for (let i = 0; i < 60; i++) {
    sys.update({ dt: 0.05, state, arwing, arenas: null, renderScrollZ: 200 });
  }
  assert.equal(sys.getStats().ripplesActive, 0);

  sys.dispose();
  assert.equal(oceanMat.stencilWrite, false);
});
