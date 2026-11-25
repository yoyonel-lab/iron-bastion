import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { LIFE_STATE } from '../src/core/arena.js';
import {
  ENEMY_DAMAGE_SPECS,
  ENEMY_DEATH_MODE,
  ENEMY_DEBRIS_BUDGET,
  applyEnemyPartHit,
  beginEnemyAgony,
  collectEnemyDeathChunks,
  getEnemyDamageSpec,
  recomputeEnemyDegradation,
  resetEnemyDamageState,
  resolveEnemyDeathMode,
  resolveEnemyDebrisBudget,
  resolveEnemyPartKey,
  shedOneAgonyPart,
  stepEnemyAgony,
} from '../src/gameplay/enemyDamage.js';
import { HIT_ZONE_ROLE, forEachEnemyHitbox } from '../src/physics/geometry.js';
import { createPhysicsEngine } from '../src/physics/PhysicsEngine.js';
import { createGameState } from '../src/gameplay/state.js';
import {
  applyEnemyDamageShader,
  attachEnemyDamageRig,
  createEnemyDebrisGeometries,
  syncEnemyDamageVisuals,
} from '../src/entities/enemyDebris.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createCombatSystem } from '../src/gameplay/combatSystem.js';
import { createCollisionSystem } from '../src/gameplay/collisions.js';
import { createOutbox, SIM_EVENT } from '../src/core/outbox.js';
import { GAME_STATE, createGameFsm, forceGameState } from '../src/core/gameFsm.js';

function makeEnemy(kind, variant = 0, hp = 70, z = -45) {
  const e = {
    kind,
    variant,
    poolIdx: 0,
    baseScale: 1,
    hp,
    currPos: new THREE.Vector3(0, 8, z),
    prevPos: new THREE.Vector3(0, 8, z),
    currQuat: new THREE.Quaternion(),
    radius: 3.0,
    lifeState: LIFE_STATE.ACTIVE_IN_SCREEN,
  };
  resetEnemyDamageState(e, hp);
  return e;
}

test('ENEMY_DAMAGE_SPECS covers all 9 enemy classes + Toucan/Macaw variants and debris budgets', () => {
  const classes = [
    ['xfoil', 0],
    ['skimmer', 0],
    ['frigate', 0],
    ['crawler', 0],
    ['gunship', 0],
    ['interceptor', 0],
    ['wasp', 0],
    ['wasp', 1],
    ['piranha', 0],
    ['cayman', 0],
  ];
  for (const [kind, variant] of classes) {
    const spec = getEnemyDamageSpec({ kind, variant });
    assert.ok(spec, `missing spec for ${kind} v${variant}`);
    assert.ok(spec.deathChunks.length >= 3, `${kind} v${variant} needs >= 3 death chunks`);
  }
  assert.equal(getEnemyDamageSpec(null), null);
  assert.equal(getEnemyDamageSpec({ kind: 'unknown' }), null);
  assert.equal(Object.keys(ENEMY_DAMAGE_SPECS).length, 10);

  assert.equal(resolveEnemyDebrisBudget('MOBILE', false), ENEMY_DEBRIS_BUDGET.mobile);
  assert.equal(resolveEnemyDebrisBudget('PERF', false), ENEMY_DEBRIS_BUDGET.mobile);
  assert.equal(resolveEnemyDebrisBudget('PERFORMANCE', false), ENEMY_DEBRIS_BUDGET.mobile);
  assert.equal(resolveEnemyDebrisBudget('HIGH', true), ENEMY_DEBRIS_BUDGET.mobile);
  assert.equal(resolveEnemyDebrisBudget('BALANCED', false), ENEMY_DEBRIS_BUDGET.desktop);
  assert.equal(resolveEnemyDebrisBudget('HIGH', false), ENEMY_DEBRIS_BUDGET.desktop);
});

test('applyEnemyPartHit shears limbs, cascades gunship wing->rotor, normalizes spider legs, and updates modifiers', () => {
  assert.equal(resolveEnemyPartKey('leg_upper_2'), 'leg_2');
  assert.equal(resolveEnemyPartKey('leg_lower_3'), 'leg_3');
  assert.equal(resolveEnemyPartKey('wing_l'), 'wing_l');
  assert.equal(resolveEnemyPartKey(null), null);

  // Gunship wing_l cascades rotor_l
  const gs = makeEnemy('gunship', 0, 70);
  gs.hp = 55;
  assert.equal(applyEnemyPartHit(gs, 'wing_l', 10).length, 0);
  assert.equal(gs.detachedMask, 0);
  assert.ok(gs.scorch > 0.2);

  gs.hp = 45;
  const sheared = applyEnemyPartHit(gs, 'wing_l', 10);
  assert.deepEqual(
    sheared.map((p) => p.id),
    ['wing_l', 'rotor_l']
  );
  assert.notEqual(gs.detachedMask & (1 << 3), 0);
  assert.notEqual(gs.detachedMask & (1 << 1), 0);
  assert.ok(gs.rollBias > 0.4);

  // Repeat hit on detached part or zero dmg / unknown part is a safe no-op
  assert.equal(applyEnemyPartHit(gs, 'wing_l', 25).length, 0);
  assert.equal(applyEnemyPartHit(gs, 'hull', 12).length, 0);
  assert.equal(applyEnemyPartHit(gs, 'wing_r', 0).length, 0);
  recomputeEnemyDegradation({ kind: 'unknown' });

  // Frigate pod detachment increases fireRateMul
  const fg = makeEnemy('frigate', 0, 95);
  fg.hp = 70;
  const fgLost = applyEnemyPartHit(fg, 'pod_l', 20);
  assert.equal(fgLost.length, 1);
  assert.equal(fg.fireRateMul, 1.2);

  // Cayman spider leg_upper_0 + leg_lower_0 share leg_0 threshold & reduce jumpHeightMul
  const sp = makeEnemy('cayman', 0, 80);
  sp.partDmg = null;
  sp.hp = 60;
  assert.equal(applyEnemyPartHit(sp, 'leg_upper_0', 8).length, 0);
  const legLost = applyEnemyPartHit(sp, 'leg_lower_0', 8);
  assert.equal(legLost.length, 1);
  assert.equal(legLost[0].id, 'leg_0');
  assert.equal(sp.jumpHeightMul, 0.8);

  // Reset clears mask, scorch, and modifiers
  resetEnemyDamageState(gs, 70);
  assert.equal(gs.detachedMask, 0);
  assert.equal(gs.scorch, 0);
  assert.equal(gs.rollBias, 0);
  assert.equal(gs.dying, false);
});

test('forEachEnemyHitbox skips detached parts in O(1) via detachedMask', () => {
  const gs = makeEnemy('gunship', 0, 70);
  const collectIds = (e) => {
    const ids = [];
    forEachEnemyHitbox(e, (_obb, p) => {
      ids.push(p.id);
      return false;
    });
    return ids;
  };
  assert.equal(collectIds(gs).length, 6);
  applyEnemyPartHit(gs, 'wing_l', 25); // detaches wing_l + rotor_l
  const remaining = collectIds(gs);
  assert.equal(remaining.length, 4);
  assert.equal(remaining.includes('wing_l'), false);
  assert.equal(remaining.includes('rotor_l'), false);

  const sp = makeEnemy('cayman', 0, 80);
  assert.equal(collectIds(sp).length, 11);
  applyEnemyPartHit(sp, 'leg_upper_1', 20);
  const spRem = collectIds(sp);
  assert.equal(spRem.length, 9);
  assert.equal(spRem.includes('leg_upper_1'), false);
  assert.equal(spRem.includes('leg_lower_1'), false);
});

test('resolveEnemyDeathMode enforces hybrid 2A rules and stepEnemyAgony drives non-blocking spin-of-death', () => {
  const xf = makeEnemy('xfoil', 0, 24, -45);
  assert.equal(
    resolveEnemyDeathMode(xf, { cause: 'laser', hitRole: HIT_ZONE_ROLE.BODY, overkillDmg: 2 }),
    ENEMY_DEATH_MODE.AGONY
  );
  assert.equal(
    resolveEnemyDeathMode(xf, { cause: 'laser', hitRole: HIT_ZONE_ROLE.WEAKPOINT }),
    ENEMY_DEATH_MODE.INSTANT_SHATTER
  );
  assert.equal(resolveEnemyDeathMode(xf, { cause: 'laser', homing: true }), ENEMY_DEATH_MODE.INSTANT_SHATTER);
  assert.equal(resolveEnemyDeathMode(xf, { cause: 'laser', overkillDmg: 15 }), ENEMY_DEATH_MODE.INSTANT_SHATTER);
  assert.equal(resolveEnemyDeathMode(xf, { cause: 'nova' }), ENEMY_DEATH_MODE.INSTANT_SHATTER);
  assert.equal(resolveEnemyDeathMode(xf, { cause: 'ram' }), ENEMY_DEATH_MODE.INSTANT_SHATTER);
  xf.currPos.z = -12;
  assert.equal(resolveEnemyDeathMode(xf, { cause: 'laser' }), ENEMY_DEATH_MODE.INSTANT_SHATTER);

  // Surface craft always instant shatter
  assert.equal(resolveEnemyDeathMode(makeEnemy('crawler', 0, 42, -50)), ENEMY_DEATH_MODE.INSTANT_SHATTER);
  assert.equal(resolveEnemyDeathMode(makeEnemy('skimmer', 0, 36, -50)), ENEMY_DEATH_MODE.INSTANT_SHATTER);
  assert.equal(resolveEnemyDeathMode(makeEnemy('piranha', 0, 44, -50)), ENEMY_DEATH_MODE.INSTANT_SHATTER);

  // Heavy craft agony triggers sparks, mid-agony shed, and final detonation
  const fg = makeEnemy('frigate', 0, 95, -60);
  beginEnemyAgony(fg, -1);
  assert.equal(fg.dying, true);
  assert.equal(fg.lifeState, LIFE_STATE.DYING);
  assert.equal(fg.agonySpinDir, -1);

  let sparks = 0;
  let midSheds = 0;
  let detonated = false;
  for (let i = 0; i < 45 && !detonated; i++) {
    const res = stepEnemyAgony(fg, 1 / 60, 0);
    if (res.spark) sparks++;
    if (res.midShed) {
      midSheds++;
      const shed = shedOneAgonyPart(fg);
      assert.ok(shed.length >= 1);
    }
    if (res.detonate) detonated = true;
  }
  assert.ok(sparks >= 3);
  assert.equal(midSheds, 1);
  assert.equal(detonated, true);

  // Shedding when all parts already detached returns empty
  while (shedOneAgonyPart(fg).length > 0) {
    // drain remaining detachable parts
  }
  assert.equal(shedOneAgonyPart(fg).length, 0);
  assert.equal(shedOneAgonyPart({ kind: 'unknown' }).length, 0);

  // Default spin dir fallback when hitSide === 0
  const xf2 = makeEnemy('xfoil', 0, 24, -45);
  xf2.poolIdx = 1;
  beginEnemyAgony(xf2, 0);
  assert.equal(xf2.agonySpinDir, -1);
});

test('collectEnemyDeathChunks skips already-detached parts and respects priority cap', () => {
  const gs = makeEnemy('gunship', 0, 70);
  const mobileChunks = collectEnemyDeathChunks(gs, 3);
  assert.equal(mobileChunks.length, 3);
  assert.equal(mobileChunks[0].geoKey, 'gunship_hull');

  applyEnemyPartHit(gs, 'wing_l', 25); // removes bit 3 (wing_l + nacelle) & bit 1 (rotor_l)
  const afterShear = collectEnemyDeathChunks(gs, 6);
  assert.equal(
    afterShear.some((c) => c.geoKey === 'gunship_wing_l' || c.bit === 1),
    false
  );
  assert.equal(collectEnemyDeathChunks(gs, 0).length, 0);
  assert.equal(collectEnemyDeathChunks({ kind: 'unknown' }, 6).length, 0);
});

test('PhysicsEngine ignores LIFE_STATE.DYING enemies for laser raycasts and ship ramming', () => {
  const { state, kin } = createGameState();
  const pe = createPhysicsEngine({ state, kin });
  kin.shipPos.set(0, 8, 0);

  const e = makeEnemy('xfoil', 0, 24, 0);
  assert.equal(pe.intersectsEnemyPlayer(e), true);

  const bolt = {
    prevPos: new THREE.Vector3(0, 8, 4),
    currPos: new THREE.Vector3(0, 8, -4),
  };
  assert.equal(pe.raycastPlayerBoltEnemy(bolt, e), true);

  beginEnemyAgony(e, 1);
  assert.equal(pe.intersectsEnemyPlayer(e), false);
  assert.equal(pe.raycastPlayerBoltEnemy(bolt, e), false);
});

test('createEnemyDebrisGeometries builds every referenced chunk + boss subparts and shader rig lazy-swaps', () => {
  const geos = createEnemyDebrisGeometries();
  for (const [key, spec] of Object.entries(ENEMY_DAMAGE_SPECS)) {
    for (const part of Object.values(spec.partMap)) {
      assert.ok(geos[part.geoKey], `missing limb debris geo ${part.geoKey} for ${key}`);
      assert.ok(geos[part.geoKey].attributes.color, `${part.geoKey} must carry vertex colors`);
    }
    for (const ch of spec.deathChunks) {
      assert.ok(geos[ch.geoKey], `missing death chunk geo ${ch.geoKey} for ${key}`);
    }
  }
  for (const boss of ['bastion', 'goliath', 'boa']) {
    assert.ok(geos[`${boss}_gen_ring`], `missing ${boss}_gen_ring`);
    assert.ok(geos[`${boss}_gen_core`], `missing ${boss}_gen_core`);
    assert.ok(geos[`${boss}_barbette`], `missing ${boss}_barbette`);
  }

  const baseMat = applyEnemyDamageShader(new THREE.MeshStandardMaterial(), null, null, 'unit-test');
  const fakeShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>\n#include <fog_vertex>',
    fragmentShader: '#include <common>\n#include <clipping_planes_fragment>\n#include <opaque_fragment>',
  };
  baseMat.onBeforeCompile(fakeShader);
  assert.ok(fakeShader.uniforms.uPartMask && fakeShader.uniforms.uScorch && fakeShader.uniforms.uHitFlash);
  assert.ok(fakeShader.vertexShader.includes('aPartId'));
  assert.ok(fakeShader.vertexShader.includes('vHorizonDist'));
  assert.ok(fakeShader.fragmentShader.includes('uHitFlash'));
  assert.ok(fakeShader.fragmentShader.includes('horizonIgn'));
  assert.equal(baseMat.customProgramCacheKey(), 'enemy-part-dmg-v3-unit-test');

  const root = new THREE.Group();
  const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), baseMat);
  const wingNode = new THREE.Group();
  root.add(bodyMesh, wingNode);
  attachEnemyDamageRig(root, [[bodyMesh, baseMat, 'unit-test']], { 1: wingNode });

  const slot = { mesh: root, detachedMask: 0, scorch: 0, hitFlash: 0, dmgVisualDirty: true };
  syncEnemyDamageVisuals(slot);
  assert.equal(bodyMesh.material, baseMat, 'intact enemy keeps shared base material');
  assert.equal(wingNode.visible, true);

  // Mid-HP hit without limb loss flashes briefly then returns cleanly to shared baseMat (no muddy brown wash)
  slot.scorch = 0.4;
  slot.hitFlash = 0.09;
  syncEnemyDamageVisuals(slot);
  assert.notEqual(bodyMesh.material, baseMat, 'flashing enemy swaps in clone');
  slot.hitFlash = 0;
  syncEnemyDamageVisuals(slot);
  assert.equal(bodyMesh.material, baseMat, 'healthy non-flashing enemy restores shared baseMat');

  // Limb loss or critical scorch (> 0.62) keeps damaged clone active
  slot.detachedMask = 1 << 1;
  slot.scorch = 0.75;
  slot.dmgVisualDirty = true;
  syncEnemyDamageVisuals(slot);
  assert.notEqual(bodyMesh.material, baseMat, 'damaged enemy swaps to pre-allocated clone');
  assert.equal(bodyMesh.material.customProgramCacheKey(), baseMat.customProgramCacheKey());
  assert.equal(wingNode.visible, false);

  slot.detachedMask = 0;
  slot.scorch = 0;
  slot.dmgVisualDirty = true;
  syncEnemyDamageVisuals(slot);
  assert.equal(bodyMesh.material, baseMat, 'reset enemy restores shared base material');
  assert.equal(wingNode.visible, true);

  syncEnemyDamageVisuals({ mesh: new THREE.Group(), dmgVisualDirty: true });
});

test('combatSystem + collisionSystem drive limb shear, agony->shatter, mobile cap, Arwing protection, and boss debris', () => {
  const group = new THREE.Group();
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const arenas = createWorldArenas(group, { venomMap: tex, armorMap: tex });
  const { state, kin } = createGameState();
  const fsm = createGameFsm({ state });
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const physicsEngine = createPhysicsEngine({ state, kin });
  const outbox = createOutbox(128);
  const camera = new THREE.PerspectiveCamera();
  const settings = { preset: 'MOBILE' };

  const fakeBoss = {
    root: new THREE.Group(),
    subPhase: 'A',
    coreHp: 200,
    coreSphere: { visible: false },
    bridgeCoreGroup: new THREE.Group(),
    shieldGens: [
      { alive: true, hp: 10, rotor: { visible: true }, dome: { visible: true }, group: new THREE.Group() },
    ],
    barbettes: [{ alive: true, hp: 10, group: new THREE.Group() }],
  };
  fakeBoss.root.visible = true;

  const combat = createCombatSystem({
    state,
    kin,
    fsm,
    arenas,
    camera,
    outbox,
    physicsEngine,
    getActiveBoss: () => fakeBoss,
    getWaterfallFloorY: () => 0,
    settings,
  });
  const collisions = createCollisionSystem({
    state,
    kin,
    arenas,
    physicsEngine,
    getActiveBoss: () => fakeBoss,
    outbox,
    spawnFireball: combat.spawnFireball,
    spawnRicochet: combat.spawnRicochet,
    spawnShearedEnemyParts: combat.spawnShearedEnemyParts,
    spawnBossSubpartDebris: combat.spawnBossSubpartDebris,
    startEnemyAgony: combat.startEnemyAgony,
    detonateEnemy: combat.detonateEnemy,
    triggerBossVictory: () => {},
  });

  // Protect Arwing debris against enemy debris eviction under MOBILE cap (16)
  combat.damageShipPart('wing_tip_l', 80, 'terrain');
  assert.equal(arenas.debrisPool.activeCount, 1);
  const shipDebrisSlot = arenas.debrisPool.slots[arenas.debrisPool.activeIndices[0]];
  assert.equal(shipDebrisSlot.isPlayerDebris, true);

  // Spawn and shatter multiple enemies to exceed MOBILE cap (16)
  for (let i = 0; i < 8; i++) {
    combat.spawnEnemy('frigate', i * 2 - 7, 10, -40);
    const e = arenas.enemyPools.frigate.slots[arenas.enemyPools.frigate.activeIndices[0]];
    assert.equal(combat.shatterEnemy(e, 'instant'), true);
  }
  let playerSlots = 0;
  let enemySlots = 0;
  for (let i = 0; i < arenas.debrisPool.activeCount; i++) {
    const d = arenas.debrisPool.slots[arenas.debrisPool.activeIndices[i]];
    if (d.isPlayerDebris) playerSlots++;
    else enemySlots++;
  }
  assert.equal(playerSlots, 1, 'Arwing debris must never be evicted by enemy debris');
  assert.ok(enemySlots <= 16, `MOBILE preset must cap active enemy debris <= 16 (got ${enemySlots})`);

  // Pre-death limb shear + agony -> mid-shed -> detonation
  combat.spawnEnemy('gunship', 0, 10, -48);
  const gs = arenas.enemyPools.gunship.slots[arenas.enemyPools.gunship.activeIndices[0]];
  const sheared = combat.damageEnemyPart(gs, 'wing_l', 25);
  assert.deepEqual(sheared, ['wing_l', 'rotor_l']);
  assert.equal(combat.shatterEnemy(gs, 'agony'), true);
  assert.equal(gs.dying, true);
  for (let t = 0; t < 45 && gs.alive; t++) combat.stepEnemies(1 / 60);
  assert.equal(gs.alive, false);

  // Boss subpart debris (1A) on shieldGen & barbette destruction for all 3 bosses (bastion, goliath, boa)
  settings.preset = 'HIGH';
  const beforeBossDebris = arenas.debrisPool.activeCount;
  collisions.destroyShieldGen(fakeBoss.shieldGens[0]);
  assert.ok(arenas.debrisPool.activeCount > beforeBossDebris);
  const lastBastionSlot =
    arenas.debrisPool.slots[arenas.debrisPool.activeIndices[arenas.debrisPool.activeCount - 1]];
  assert.equal(lastBastionSlot.mesh.geometry, arenas.debrisGeos.bastion_gen_core);

  // Goliath (isAerial) + Boa (isSerpentine) per-boss exact subpart geometry selection
  fakeBoss.isAerial = true;
  const goliathGen = {
    alive: true,
    hp: 10,
    rotor: { visible: true },
    dome: { visible: true },
    group: new THREE.Group(),
  };
  fakeBoss.shieldGens.push(goliathGen);
  collisions.destroyShieldGen(goliathGen);
  const lastGoliathSlot =
    arenas.debrisPool.slots[arenas.debrisPool.activeIndices[arenas.debrisPool.activeCount - 1]];
  assert.equal(lastGoliathSlot.mesh.geometry, arenas.debrisGeos.goliath_gen_core);

  fakeBoss.isAerial = false;
  fakeBoss.isSerpentine = true;
  const boaGen = {
    alive: true,
    hp: 10,
    rotor: { visible: true },
    dome: { visible: true },
    group: new THREE.Group(),
  };
  fakeBoss.shieldGens.push(boaGen);
  collisions.destroyShieldGen(boaGen);
  const lastBoaSlot = arenas.debrisPool.slots[arenas.debrisPool.activeIndices[arenas.debrisPool.activeCount - 1]];
  assert.equal(lastBoaSlot.mesh.geometry, arenas.debrisGeos.boa_gen_core);

  const barbettePos = new THREE.Vector3(0, 14, -30);
  combat.spawnBossSubpartDebris(barbettePos, 'barbette', 'goliath');
  const barbTurretSlot =
    arenas.debrisPool.slots[arenas.debrisPool.activeIndices[arenas.debrisPool.activeCount - 2]];
  const barbCoreSlot = arenas.debrisPool.slots[arenas.debrisPool.activeIndices[arenas.debrisPool.activeCount - 1]];
  assert.equal(barbTurretSlot.mesh.geometry, arenas.debrisGeos.goliath_barbette);
  assert.equal(barbCoreSlot.mesh.geometry, arenas.debrisGeos.goliath_gen_core);
  assert.equal(barbTurretSlot.isBossDebris, true);
  assert.equal(barbTurretSlot.gravity, 34);
  assert.ok(barbTurretSlot.vel.y < 12, `expected heavy low arc vy0 < 12, got ${barbTurretSlot.vel.y}`);
  assert.ok(barbTurretSlot.life >= 3.2, `expected boss debris TTL >= 3.2s, got ${barbTurretSlot.life}`);

  // Heavy boss barbette dropped from y=14 must splash into water and plunge naturally before TTL expires
  let sawSplash = false;
  for (let i = 0; i < 140; i++) {
    combat.stepDebris(1 / 60);
    if (barbTurretSlot.splashed) sawSplash = true;
  }
  assert.equal(sawSplash, true, 'boss debris from y=14 must hit water before expiring');

  // Boss core destruction spawns a burst of heavy debris
  const beforeCore = arenas.debrisPool.activeCount;
  combat.spawnBossSubpartDebris(new THREE.Vector3(0, 10, -40), 'core', 'bastion');
  assert.ok(arenas.debrisPool.activeCount >= beforeCore + 4);

  const events = [];
  outbox.drain((ev) => events.push(ev.type));
  assert.ok(events.includes(SIM_EVENT.AUDIO_PART_SHEAR));
  assert.ok(events.includes(SIM_EVENT.VFX_WATER_SPLASH));
});
