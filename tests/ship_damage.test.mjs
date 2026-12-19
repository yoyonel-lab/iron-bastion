import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FIXED_DT } from '../src/core/math.js';
import { SIM_EVENT } from '../src/core/outbox.js';
import { OBSTACLE_CLASS } from '../src/physics/sceneryHitboxSpecs.js';
import {
  SHIP_PART_IDS,
  SHIP_PART_SPECS,
  DAMAGE_TYPE_PROFILES,
  resolveStructuralPartId,
  computeStructuralDamage,
  createShipDamageState,
  applyShipPartDamage,
  repairShipParts,
  resetShipDamageState,
} from '../src/gameplay/shipDamage.js';
import { triggerBarrelRoll } from '../src/input/actions.js';
import { createDebugApi } from '../src/app/debugApi.js';
import { createSt4dDebugOverlay } from '../src/graphics/st4dDebugOverlay.js';
import { applyInterpolatedTransforms } from '../src/graphics/GraphicEngine.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';

test('resolveStructuralPartId maps all 8 hitbox ids to 7 structural assemblies', () => {
  assert.equal(resolveStructuralPartId('nose'), 'core');
  assert.equal(resolveStructuralPartId('fuselage'), 'core');
  assert.equal(resolveStructuralPartId(null), 'core');
  assert.equal(resolveStructuralPartId('unknown_part'), 'core');
  for (const id of SHIP_PART_IDS) {
    assert.equal(resolveStructuralPartId(id), id);
  }
});

test('computeStructuralDamage differentiates terrain obstacle classes, speed, and low-shield plasma', () => {
  assert.equal(computeStructuralDamage({ amount: 0, impactType: 'terrain' }), 0);
  const steelCruise = computeStructuralDamage({
    amount: 18,
    impactType: 'terrain',
    obsClass: OBSTACLE_CLASS.HEAVY_STRUCTURE,
    worldSpeed: 72,
  });
  const steelBoost = computeStructuralDamage({
    amount: 18,
    impactType: 'terrain',
    obsClass: OBSTACLE_CLASS.HEAVY_STRUCTURE,
    worldSpeed: 126,
  });
  const steelBrake = computeStructuralDamage({
    amount: 18,
    impactType: 'terrain',
    obsClass: OBSTACLE_CLASS.HEAVY_STRUCTURE,
    worldSpeed: 34,
  });
  const foliage = computeStructuralDamage({
    amount: 4,
    impactType: 'terrain',
    obsClass: OBSTACLE_CLASS.FOLIAGE_CANOPY,
    worldSpeed: 72,
  });
  const raft = computeStructuralDamage({
    amount: 8,
    impactType: 'terrain',
    obsClass: OBSTACLE_CLASS.FLOATING_VESSEL,
    worldSpeed: 72,
  });
  assert.ok(steelBoost > steelCruise && steelCruise > steelBrake);
  assert.ok(steelCruise > SHIP_PART_SPECS.wing_tip_r.maxHp, 'steel scrape shears wingtip in 1 hit');
  assert.ok(foliage < 1, `foliage structural dmg must be negligible, got ${foliage}`);
  assert.ok(raft < 5, `floating raft structural dmg must be light, got ${raft}`);

  const projHighShield = computeStructuralDamage({ amount: 11, impactType: 'projectile', shieldPct: 90 });
  const projLowShield = computeStructuralDamage({ amount: 11, impactType: 'projectile', shieldPct: 25 });
  assert.ok(projLowShield > projHighShield * 1.3);

  const boa = computeStructuralDamage({ amount: 20, impactType: 'boss_physical' });
  const beam = computeStructuralDamage({ amount: 16, impactType: 'boss_beam' });
  assert.ok(boa > beam && beam > projHighShield);
  assert.ok(DAMAGE_TYPE_PROFILES.boss_bolt.structMul > DAMAGE_TYPE_PROFILES.projectile.structMul);
});

test('applyShipPartDamage cascades parent->child detachment, handles core splash, and cancels symmetric drift', () => {
  const ds = createShipDamageState();
  assert.equal(ds.perf.driftX, 0);
  assert.equal(ds.perf.integrityPct, 100);

  // Shear wing_inner_r directly -> cascades wing_tip_r
  const det1 = applyShipPartDamage(ds, {
    partId: 'wing_inner_r',
    amount: 30,
    impactType: 'terrain',
    obsClass: OBSTACLE_CLASS.HEAVY_STRUCTURE,
    worldSpeed: 72,
    simTime: 1.5,
  });
  assert.deepEqual([...det1], ['wing_inner_r', 'wing_tip_r']);
  assert.equal(ds.parts.wing_inner_r.detached, true);
  assert.equal(ds.parts.wing_tip_r.detached, true);
  assert.equal(ds.perf.driftX, 5.0);
  assert.ok(ds.perf.bankBias < -0.15);
  assert.ok(ds.perf.steerXMul < 0.9 && ds.perf.steerYMul < 0.85);
  assert.ok(ds.perf.dampingMul < 0.9);
  assert.ok(ds.perf.aimJitter > 0);

  // Hitting already-detached wing_tip_r routes upward to gdiff_r
  const gdiffHpBefore = ds.parts.gdiff_r.hp;
  applyShipPartDamage(ds, {
    partId: 'wing_tip_r',
    amount: 12,
    impactType: 'boss_beam',
    simTime: 2.0,
  });
  assert.ok(ds.parts.gdiff_r.hp < gdiffHpBefore);

  // Shear gdiff_l -> cascades wing_inner_l + wing_tip_l
  const det2 = applyShipPartDamage(ds, {
    partId: 'gdiff_l',
    amount: 45,
    impactType: 'boss_physical',
    simTime: 2.5,
  });
  assert.deepEqual([...det2], ['gdiff_l', 'wing_inner_l', 'wing_tip_l']);
  assert.equal(ds.perf.leftCannonOnline, false);
  assert.equal(ds.perf.rightCannonOnline, true);
  assert.equal(ds.perf.lostGdiffs, 1);
  assert.equal(ds.perf.rollCooldown, 0.23);
  assert.equal(ds.perf.lockChargeSec, 0.3);

  // Core shock splash with directional hitSide > 0 hits gdiff_r, and core never detaches
  applyShipPartDamage(ds, {
    partId: 'nose',
    amount: 90,
    impactType: 'boss_physical',
    hitSide: 1,
    simTime: 3.0,
  });
  assert.equal(ds.parts.core.detached, false);
  assert.ok(ds.parts.core.hp >= 1);
  assert.equal(ds.parts.gdiff_r.detached, true);

  // Symmetric total loss: drift & bankBias cancel to 0, floors stay playable, both G-Diffusers down
  assert.equal(ds.perf.detachedCount, 6);
  assert.equal(ds.perf.driftX, 0);
  assert.equal(ds.perf.bankBias, 0);
  assert.ok(ds.perf.steerXMul >= 0.58);
  assert.ok(ds.perf.steerYMul >= 0.52);
  assert.equal(ds.perf.rollCooldown, 0.55);
  assert.equal(ds.perf.rollDuration, 0.58);
  assert.equal(ds.perf.rollImpulse, 6.5);
  assert.equal(ds.perf.leftCannonOnline, false);
  assert.equal(ds.perf.rightCannonOnline, false);

  // Inside-out repair restores gdiff before wing_inner before wing_tip
  const rep1 = repairShipParts(ds, 1, 40);
  assert.deepEqual([...rep1], ['gdiff_l']);
  assert.equal(ds.parts.gdiff_l.detached, false);
  assert.equal(ds.parts.wing_inner_l.detached, true);

  const rep2 = repairShipParts(ds, 2, 40);
  assert.deepEqual([...rep2], ['gdiff_r', 'wing_inner_l']);

  // Core splash with hitSide < 0 hits gdiff_l; hitSide = 0 hits both
  const lHp0 = ds.parts.gdiff_l.hp;
  const rHp0 = ds.parts.gdiff_r.hp;
  applyShipPartDamage(ds, { partId: 'core', amount: 10, impactType: 'enemy', hitSide: -1, simTime: 4.0 });
  assert.ok(ds.parts.gdiff_l.hp < lHp0);
  assert.equal(ds.parts.gdiff_r.hp, rHp0);
  applyShipPartDamage(ds, { partId: 'core', amount: 10, impactType: 'boss_beam', hitSide: 0, simTime: 4.2 });
  assert.ok(ds.parts.gdiff_r.hp < rHp0);

  resetShipDamageState(ds);
  assert.equal(ds.perf.detachedCount, 0);
  assert.equal(ds.perf.integrityPct, 100);
});

test('headless simulation integrates OBB shrink, asymmetric drift, cannon loss, roll degradation, G-Ring repair, and F4 colors', () => {
  const g = createHeadlessGame({ seed: 0x55aa });
  g.sim.startMission({ startLevel: 1 });
  g.sim.skipTransition();
  g.state.phaseInvulnTimer = 0;

  const allParts = g.sim.physicsEngine.shipParts;
  const countByIds = (...ids) => allParts.filter((p) => ids.includes(p.id)).length;
  const activeCount = () => allParts.filter((p) => p.active).length;
  const totalParts = allParts.length;
  const broadHx0 = g.sim.physicsEngine.shipObb.half[0];
  assert.equal(activeCount(), totalParts);

  // Shear right wingtip -> wingtip OBBs deactivated and broadphase narrows
  const detTip = g.sim.damageShipPart('wing_tip_r', 18, 'terrain', OBSTACLE_CLASS.HEAVY_STRUCTURE);
  assert.deepEqual([...detTip], ['wing_tip_r']);
  assert.equal(activeCount(), totalParts - countByIds('wing_tip_r'));
  assert.ok(g.sim.physicsEngine.shipObb.half[0] < broadHx0);

  // Neutral stick flight drifts right (+X) and banks right (-Z)
  g.kin.shipPos.set(0, 8, 0);
  g.kin.shipVel.set(0, 0, 0);
  g.state.invulnTimer = 999;
  for (let i = 0; i < 30; i++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
  }
  assert.ok(g.kin.shipPos.x > 0.5, `expected positive right drift, got x=${g.kin.shipPos.x}`);
  assert.ok(g.kin.bank < -0.04, `expected negative right bank bias, got bank=${g.kin.bank}`);

  // Detach gdiff_l -> Tier 2 fires 1 right bolt, Tier 3 fires 2 bolts (center + right)
  g.sim.damageShipPart('gdiff_l', 45, 'boss_physical');
  assert.equal(activeCount(), totalParts - countByIds('wing_tip_r', 'gdiff_l', 'wing_inner_l', 'wing_tip_l'));
  g.arenas.projectilePool.releaseAll();
  g.state.weaponTier = 2;
  g.state.fireCooldown = 0;
  g.state.fireHeld = true;
  g.sim.savePrevState();
  g.sim.stepPhysics(FIXED_DT);
  assert.equal(g.arenas.projectilePool.activeCount, 1, 'Tier 2 with left G-Diffuser lost fires 1 solo right bolt');
  const soloBolt = g.arenas.projectilePool.slots[g.arenas.projectilePool.activeIndices[0]];
  assert.ok(soloBolt.currPos.x > g.kin.shipPos.x, 'solo bolt originates from right cannon');

  g.arenas.projectilePool.releaseAll();
  g.state.weaponTier = 3;
  g.state.fireCooldown = 0;
  g.sim.savePrevState();
  g.sim.stepPhysics(FIXED_DT);
  assert.equal(g.arenas.projectilePool.activeCount, 2, 'Tier 3 with left G-Diffuser lost fires center + right');

  // Detach gdiff_r too -> Tier 2 falls back to 1 center bolt, Tier 3 fires 1 center bolt, roll degraded
  const coreCount = countByIds('nose', 'fuselage');
  g.sim.damageShipPart('gdiff_r', 45, 'boss_physical');
  assert.equal(activeCount(), coreCount);
  g.arenas.projectilePool.releaseAll();
  g.state.weaponTier = 2;
  g.state.fireCooldown = 0;
  g.sim.savePrevState();
  g.sim.stepPhysics(FIXED_DT);
  assert.equal(g.arenas.projectilePool.activeCount, 1);

  // Trigger barrel roll with both G-Diffusers lost -> degraded duration & cooldown
  g.state.fireHeld = false;
  g.state.rollTimer = 0;
  g.state.rollCooldown = 0;
  const soundStub = { playBarrelRoll() {} };
  triggerBarrelRoll('KeyQ', g.state, g.kin, soundStub);
  assert.equal(g.state.rollDuration, 0.58);
  assert.equal(g.state.rollCooldown, 0.55);

  // F4 overlay reflects detached count and damaged colors
  const overlay = createSt4dDebugOverlay({
    scene: new THREE.Scene(),
    state: g.state,
    kin: g.kin,
    arwing: g.arwing,
    physicsEngine: g.sim.physicsEngine,
    arenas: g.arenas,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    boss: g.boss,
    canyonBoss: g.canyonBoss,
    boaBoss: g.boaBoss,
  });
  overlay.setEnabled(true);
  overlay.update();
  assert.equal(overlay.shipPartsInst.count, coreCount);

  // Repair 1 part via API + check F4 active count increases, and Stage Warp resets to full multi-OBB count
  const rep = g.sim.repairShipParts(1, 40);
  assert.deepEqual([...rep], ['gdiff_l']);
  const repairedCount = coreCount + countByIds('gdiff_l');
  assert.equal(activeCount(), repairedCount);
  g.sim.damageShipPart('gdiff_l', 15, 'boss_beam'); // worn/damaged color path in F4
  overlay.update();
  assert.equal(overlay.shipPartsInst.count, repairedCount);

  g.sim.enterLevel2();
  assert.equal(activeCount(), totalParts);
  assert.equal(g.state.shipDamage.perf.detachedCount, 0);

  // Verify debugApi bridge for ship damage inspection & deterministic probes
  const dbg = createDebugApi({
    state: g.state,
    kin: g.kin,
    arwing: g.arwing,
    boss: g.boss,
    arenas: g.arenas,
    sceneryList: g.sceneryList,
    camera: g.camera,
    orbitControls: {},
    settings: {},
    postfx: {},
    renderer: { info: { render: { calls: 0 }, memory: { geometries: 0, textures: 0 } } },
    sim: g.sim,
    photo: {},
    uiPanelRef: {},
    getLoopRef: () => ({ getStats: () => ({}) }),
  });
  assert.equal(dbg.getShipDamageState(), g.state.shipDamage);
  g.arenas.ringPools.standard.releaseAll();
  g.arenas.ringPools.upgrade.releaseAll();
  assert.deepEqual(dbg.damageShipPart('wing_tip_l', 18, 'terrain', OBSTACLE_CLASS.HEAVY_STRUCTURE), [
    'wing_tip_l',
  ]);
  assert.ok(g.arenas.debrisPool.activeCount >= 1, 'detaching a part spawns tumbling 3D debris');

  // Step simulation & interpolate debris transforms + ambient seam damage sparks
  for (let i = 0; i < 30; i++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    applyInterpolatedTransforms({
      alpha: 0.5,
      liveTime: i * FIXED_DT,
      state: g.state,
      kin: g.kin,
      arwing: g.arwing,
      camera: g.camera,
      orbitControls: { update() {} },
      sceneryList: g.sceneryList,
      canyonSceneryList: g.canyonSceneryList,
      jungleSceneryList: g.jungleSceneryList,
      speedLines: g.speedLines,
      arenas: g.arenas,
    });
  }
  assert.equal(g.arwing.contrails[0].visible, false);
  assert.equal(g.arwing.fractureStubs.wing_tip_l.visible, true);

  for (let i = 0; i < 160; i++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
  }
  assert.equal(g.arenas.debrisPool.activeCount, 0, 'expired debris returns cleanly to pool');
  assert.deepEqual(dbg.repairShipParts(1, 40), ['wing_tip_l']);

  // Verify Lot 3 outbox shear/repair audio, haptics, and contextual comms with cooldown
  const drainEvents = () => {
    const out = [];
    g.sim.outbox.drain((slot) => out.push({ ...slot }));
    return out;
  };
  g.sim.enterLevel2();
  drainEvents();

  g.sim.damageShipPart('wing_inner_l', 35, 'boss_physical');
  let evs = drainEvents();
  assert.ok(evs.some((e) => e.type === SIM_EVENT.AUDIO_PART_SHEAR && e.a < 0 && e.b === 1));
  assert.ok(evs.some((e) => e.type === SIM_EVENT.HAPTIC_SHEAR));
  assert.ok(evs.some((e) => e.type === SIM_EVENT.COMMS_PUSH && e.s2.includes('wing sheared')));
  assert.ok(g.state.shipDamage.commsCooldown > 5.0);

  // Cooldown blocks spam on immediate second shear
  g.sim.damageShipPart('wing_inner_r', 35, 'boss_physical');
  evs = drainEvents();
  assert.ok(evs.some((e) => e.type === SIM_EVENT.AUDIO_PART_SHEAR && e.a > 0));
  assert.equal(
    evs.some((e) => e.type === SIM_EVENT.COMMS_PUSH),
    false,
    'rate-limit prevents rapid comms spam'
  );

  // Reset cooldown -> both wings lost / gdiff_l / both gdiffs contextual comms + repair audio
  g.state.shipDamage.commsCooldown = 0;
  g.sim.repairShipParts(4, 100);
  evs = drainEvents();
  assert.ok(evs.some((e) => e.type === SIM_EVENT.AUDIO_PART_REPAIR));

  g.sim.damageShipPart('wing_inner_l', 35, 'boss_physical');
  g.state.shipDamage.commsCooldown = 0;
  g.sim.damageShipPart('wing_inner_r', 35, 'boss_physical');
  evs = drainEvents();
  assert.ok(evs.some((e) => e.type === SIM_EVENT.COMMS_PUSH && e.s2.includes('Both wings gone')));

  g.state.shipDamage.commsCooldown = 0;
  g.sim.damageShipPart('gdiff_l', 45, 'boss_physical');
  evs = drainEvents();
  assert.ok(evs.some((e) => e.type === SIM_EVENT.COMMS_PUSH && e.s2.includes('G-Diffuser sheared')));

  g.state.shipDamage.commsCooldown = 0;
  g.sim.damageShipPart('gdiff_r', 45, 'boss_physical');
  evs = drainEvents();
  assert.ok(evs.some((e) => e.type === SIM_EVENT.COMMS_PUSH && e.s2.includes('Both G-Diffusers offline')));
});
