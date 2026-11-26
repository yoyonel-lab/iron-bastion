import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  BOSS_INGRESS_PROFILES,
  ENEMY_INGRESS_PROFILES,
  RING_INGRESS_PROFILE,
  computeBossIngress,
  computeEnemyIngress,
  computeRingIngress,
} from '../src/graphics/spawnIngress.js';
import { applyInterpolatedTransforms, restoreBossIngressVisuals } from '../src/graphics/GraphicEngine.js';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import {
  ANCHORED_BOSS_APPROACH_DIST,
  BOSS_REVEAL_BRAKE_DUR,
  isAnchoredBossLevel,
  hasAnchoredApproach,
  computeAnchoredBrakeProgress,
} from '../src/core/bossApproach.js';
import { createRevealInspector } from '../src/ui/revealInspector.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';
import { createDomMock } from './helpers/mocks.mjs';

const ALL_KINDS = [
  'xfoil',
  'skimmer',
  'frigate',
  'crawler',
  'gunship',
  'interceptor',
  'wasp',
  'piranha',
  'cayman',
];

test('ENEMY_INGRESS_PROFILES covers all 9 enemy classes and starts behind IGN cutoff (<= -306m)', () => {
  const out = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };
  for (const kind of ALL_KINDS) {
    const prof = ENEMY_INGRESS_PROFILES[kind];
    assert.ok(prof, `missing ingress profile for ${kind}`);
    assert.ok(prof.horizonZ <= -306, `${kind} horizonZ must start behind IGN dissolve cutoff`);
    assert.ok(prof.dur >= 0.5 && prof.dur <= 0.75, `${kind} duration out of reactive window`);

    const e = { kind, age: 0, spawnIngress: true, baseX: -12, hitFlash: 0, dying: false, fleeing: false };
    computeEnemyIngress(e, 0, -140, out);
    assert.equal(out.active, true);
    assert.ok(-140 + out.dz <= -306, `${kind} renderZ at age=0 must be <= -306m`);
    assert.equal(out.scaleMul, prof.startScale);

    // Strictly monotonic Z convergence over [0, dur]
    let prevDz = out.dz;
    for (let s = 1; s <= 10; s++) {
      const age = (prof.dur * s) / 10;
      computeEnemyIngress(e, age, -140, out);
      assert.ok(out.dz >= prevDz - 1e-9, `${kind} dz must converge monotonically`);
      prevDz = out.dz;
    }
    assert.equal(out.active, false);
    assert.equal(out.dz, 0);
    assert.equal(out.dy, 0);
    assert.equal(out.dx, 0);
    assert.equal(out.pitch, 0);
    assert.equal(out.scaleMul, 1);
  }
});

test('computeEnemyIngress handles initial S1 close spawn, spider side sign, unknown kind fallback, and combat guards', () => {
  const out = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };

  // Initial S1 X-Foil at z = -72 still starts behind IGN cutoff (-308m)
  computeEnemyIngress({ kind: 'xfoil', age: 0, spawnIngress: true, baseX: -7 }, 0, -72, out);
  assert.equal(out.active, true);
  assert.equal(-72 + out.dz, -308);

  // Entity already beyond horizon never pushed forward
  computeEnemyIngress({ kind: 'xfoil', age: 0, spawnIngress: true, baseX: 0 }, 0, -340, out);
  assert.equal(out.dz, 0);

  // Cayman lateral bank sign matches baseX
  computeEnemyIngress({ kind: 'cayman', age: 0, spawnIngress: true, baseX: -14 }, 0, -146, out);
  assert.ok(out.dx < 0);
  computeEnemyIngress({ kind: 'cayman', age: 0, spawnIngress: true, baseX: 14 }, 0, -146, out);
  assert.ok(out.dx > 0);

  // Unknown kind falls back safely to xfoil profile
  computeEnemyIngress({ kind: 'unknown_craft', age: 0, spawnIngress: true }, 0, -140, out);
  assert.equal(out.active, true);
  assert.equal(-140 + out.dz, ENEMY_INGRESS_PROFILES.xfoil.horizonZ);

  // Combat / unspawned / null guards immediately snap to exact physical pose
  const guards = [
    null,
    { kind: 'xfoil', age: 0, spawnIngress: false },
    { kind: 'xfoil', age: 0.1, spawnIngress: true, hitFlash: 0.08 },
    { kind: 'xfoil', age: 0.1, spawnIngress: true, dying: true },
    { kind: 'xfoil', age: 0.1, spawnIngress: true, fleeing: true },
  ];
  for (const g of guards) {
    computeEnemyIngress(g, 0.1, -140, out);
    assert.equal(out.active, false);
    assert.equal(out.dz, 0);
    assert.equal(out.scaleMul, 1);
  }
});

test('computeRingIngress starts behind IGN cutoff, converges cleanly, and guards missing age', () => {
  const out = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };
  const r = { age: 0, spawnIngress: true, isUpgrade: true };
  computeRingIngress(r, 0, -155, out);
  assert.equal(out.active, true);
  assert.equal(-155 + out.dz, RING_INGRESS_PROFILE.horizonZ);
  assert.equal(out.scaleMul, RING_INGRESS_PROFILE.startScale);

  computeRingIngress(r, RING_INGRESS_PROFILE.dur * 0.5, -155, out);
  assert.equal(out.active, true);
  assert.ok(out.dz < 0 && out.dz > -40);

  computeRingIngress(r, RING_INGRESS_PROFILE.dur, -155, out);
  assert.equal(out.active, false);
  assert.equal(out.dz, 0);
  assert.equal(out.scaleMul, 1);

  computeRingIngress({ isUpgrade: false }, 0, -155, out);
  assert.equal(out.active, false);
  computeRingIngress(null, 0, -155, out);
  assert.equal(out.active, false);
});

test('GraphicEngine applyInterpolatedTransforms projects newborn enemy and G-Ring from horizon then settles to sim pose', () => {
  const { state, kin } = createGameState();
  const arwing = {
    shipRoot: new THREE.Group(),
    attitudePivot: new THREE.Group(),
    rollSpinPivot: new THREE.Group(),
    ailerons: [new THREE.Group(), new THREE.Group()],
    rudders: [new THREE.Group()],
    plumeGroup: new THREE.Group(),
    shockDiamond: new THREE.Group(),
    reticleNear: new THREE.Mesh(),
    reticleFar: new THREE.Mesh(),
  };
  const enemy = {
    kind: 'xfoil',
    age: 0.02,
    spawnIngress: true,
    baseX: -7,
    baseScale: 1,
    hitFlash: 0,
    dying: false,
    fleeing: false,
    prevPos: new THREE.Vector3(-7, 8, -135),
    currPos: new THREE.Vector3(-7, 8, -135),
    prevQuat: new THREE.Quaternion(),
    currQuat: new THREE.Quaternion(),
    mesh: new THREE.Group(),
  };
  const ring = {
    age: 0.02,
    spawnIngress: true,
    prevPos: new THREE.Vector3(0, 7, -155),
    currPos: new THREE.Vector3(0, 7, -155),
    mesh: new THREE.Group(),
  };
  const arenas = {
    enemyPoolList: [{ activeCount: 1, activeIndices: [0], slots: [enemy] }],
    projectilePool: { activeCount: 0, activeIndices: [], slots: [] },
    ringPoolList: [{ activeCount: 1, activeIndices: [0], slots: [ring] }],
  };
  const camera = new THREE.PerspectiveCamera();

  applyInterpolatedTransforms({
    alpha: 1,
    liveTime: 1,
    state,
    kin,
    arwing,
    camera,
    orbitControls: { update() {} },
    sceneryList: [],
    speedLines: null,
    arenas,
  });
  assert.ok(
    enemy.mesh.position.z < -280,
    `newborn enemy should render near horizon, got ${enemy.mesh.position.z}`
  );
  assert.ok(
    enemy.mesh.position.y > 18,
    `newborn aerial enemy should dive from above, got ${enemy.mesh.position.y}`
  );
  assert.ok(enemy.mesh.scale.x < 0.75);
  assert.ok(ring.mesh.position.z < -280, `newborn ring should render near horizon, got ${ring.mesh.position.z}`);
  assert.ok(ring.mesh.scale.x < 0.7);

  // After ingress completes, render pose matches simulation exactly
  enemy.age = 0.8;
  ring.age = 0.8;
  applyInterpolatedTransforms({
    alpha: 1,
    liveTime: 2,
    state,
    kin,
    arwing,
    camera,
    orbitControls: { update() {} },
    sceneryList: [],
    speedLines: null,
    arenas,
  });
  assert.equal(enemy.mesh.position.z, -135);
  assert.equal(enemy.mesh.position.y, 8);
  assert.equal(enemy.mesh.scale.x, 1);
  assert.equal(ring.mesh.position.z, -155);
  assert.equal(ring.mesh.scale.x, 1);
});

test('anchored boss approach (S1/S2) locks boss 1:1 to worldScrollZ with C1 Hermite braking and preserves S3 Boa breach', () => {
  assert.equal(isAnchoredBossLevel(1), true);
  assert.equal(isAnchoredBossLevel(2), true);
  assert.equal(isAnchoredBossLevel(3), false);
  assert.equal(hasAnchoredApproach(1), true);
  assert.equal(hasAnchoredApproach(2), true);
  assert.equal(hasAnchoredApproach(3), true);
  assert.equal(hasAnchoredApproach(0), false);

  // Pure braking curve: C1 continuity, zero overshoot, exact arrival, edge guards
  const brk = { dist: 0, speed: 0 };
  computeAnchoredBrakeProgress(0, 72, 72, BOSS_REVEAL_BRAKE_DUR, brk);
  assert.equal(brk.dist, 0);
  assert.ok(Math.abs(brk.speed - 72) < 1e-9);
  computeAnchoredBrakeProgress(0.5, 72, 72, BOSS_REVEAL_BRAKE_DUR, brk);
  assert.ok(Math.abs(brk.dist - 54) < 1e-9);
  assert.ok(Math.abs(brk.speed - 36) < 1e-9);
  computeAnchoredBrakeProgress(1, 72, 72, BOSS_REVEAL_BRAKE_DUR, brk);
  assert.equal(brk.dist, 72);
  assert.equal(brk.speed, 0);
  computeAnchoredBrakeProgress(0.5, 0, 72, BOSS_REVEAL_BRAKE_DUR, brk);
  assert.equal(brk.dist, 0);
  assert.equal(brk.speed, 0);
  computeAnchoredBrakeProgress(0.5, 50, 72, 0, brk);
  assert.equal(brk.dist, 50);
  assert.equal(brk.speed, 0);

  // S3 Boa breach curve + no slide on bastion/goliath/null
  const out = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };
  computeBossIngress('boa', 0, out);
  assert.equal(out.active, true);
  assert.equal(out.dz, BOSS_INGRESS_PROFILES.boa.offsetZ);
  assert.equal(out.dy, BOSS_INGRESS_PROFILES.boa.offsetY);
  let prevDz = out.dz;
  for (let s = 1; s <= 10; s++) {
    computeBossIngress('boa', s / 10, out);
    assert.ok(out.dz >= prevDz - 1e-9);
    prevDz = out.dz;
  }
  assert.equal(out.active, false);
  computeBossIngress('bastion', 0, out);
  assert.equal(out.active, false);
  computeBossIngress('goliath', 0, out);
  assert.equal(out.active, false);
  computeBossIngress(null, 0, out);
  assert.equal(out.active, false);
  computeBossIngress('boa', undefined, out);
  assert.equal(out.active, false);

  // Live headless simulation: S1 & S2 bosses anchor at z = baseZ - 288 and move 1:1 with worldScrollZ (0 fireballs, scale=1)
  for (const [lvl, baseZ, getBoss] of [
    [1, -58, (g) => g.boss],
    [2, -60, (g) => g.canyonBoss],
  ]) {
    const g = createHeadlessGame({ seed: 0x42 + lvl });
    g.sim.startBossReveal(lvl);
    const b = getBoss(g);
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_APPROACH);
    assert.equal(g.state.bossApproachActive, true);
    assert.equal(b.root.visible, true);
    assert.equal(b.root.position.z, baseZ - ANCHORED_BOSS_APPROACH_DIST);
    assert.equal(b.root.scale.x, 1);

    const startScroll = g.state.worldScrollZ;
    const startBossZ = b.root.position.z;
    for (let t = 0; t < 181; t++) {
      g.sim.savePrevState();
      g.sim.stepPhysics(1 / 60);
    }
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_REVEAL);
    assert.equal(g.arenas.fireballPool.activeCount, 0, 'legacy pop-mask fireballs removed');
    assert.equal(b.root.scale.x, 1, 'no balloon scaling on anchored boss');
    const scrollMoved = g.state.worldScrollZ - startScroll;
    const bossMoved = b.root.position.z - startBossZ;
    assert.ok(Math.abs(bossMoved - scrollMoved) < 0.05, `S${lvl} boss must stay locked 1:1 to worldScrollZ`);

    // Finish braking into BOSS_COMBAT -> arrives at exact combat Z with speed 0
    for (let t = 0; t < 150; t++) {
      g.sim.savePrevState();
      g.sim.stepPhysics(1 / 60);
    }
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_COMBAT);
    assert.equal(g.state.bossApproachActive, false);
    assert.equal(b.root.position.z, baseZ);
    assert.equal(b.root.scale.x, 1);
  }

  // Live headless simulation: S3 anchors waterfall backdrop 1:1 to worldScrollZ, Boa stays submerged until BOSS_REVEAL
  {
    const g = createHeadlessGame({ seed: 0x45 });
    g.sim.startBossReveal(3);
    const bd = g.jungleSceneryList.bossBackdrop;
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_APPROACH);
    assert.equal(g.state.bossApproachActive, true);
    assert.equal(g.boaBoss.root.visible, false);
    assert.equal(bd.visible, true);
    assert.equal(bd.position.z, -148 - ANCHORED_BOSS_APPROACH_DIST);

    const startScroll = g.state.worldScrollZ;
    const startBdZ = bd.position.z;
    for (let t = 0; t < 181; t++) {
      g.sim.savePrevState();
      g.sim.stepPhysics(1 / 60);
    }
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_REVEAL);
    assert.equal(g.boaBoss.root.visible, true);
    assert.ok(Math.abs(bd.position.z - startBdZ - (g.state.worldScrollZ - startScroll)) < 0.05);

    for (let t = 0; t < 150; t++) {
      g.sim.savePrevState();
      g.sim.stepPhysics(1 / 60);
    }
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_COMBAT);
    assert.equal(g.state.bossApproachActive, false);
    assert.equal(bd.position.z, -148);
    assert.equal(g.boaBoss.root.position.z, -60);
  }

  // GraphicEngine interpolates anchored S1/S2 boss Z at sub-frame alpha and applies S3 Boa breach
  const { state, kin } = createGameState();
  const arwing = {
    shipRoot: new THREE.Group(),
    attitudePivot: new THREE.Group(),
    rollSpinPivot: new THREE.Group(),
    ailerons: [new THREE.Group(), new THREE.Group()],
    rudders: [new THREE.Group()],
    plumeGroup: new THREE.Group(),
    shockDiamond: new THREE.Group(),
    reticleNear: new THREE.Mesh(),
    reticleFar: new THREE.Mesh(),
  };
  const makeBoss = (z) => {
    const root = new THREE.Group();
    root.position.set(0, 0, z);
    root.visible = true;
    return { root, prevRootZ: z - 2, currRootZ: z };
  };
  const boss = makeBoss(-120);
  const canyonBoss = makeBoss(-120);
  const boaBoss = makeBoss(-60);
  const arenas = {
    enemyPoolList: [],
    projectilePool: { activeCount: 0, activeIndices: [], slots: [] },
    ringPoolList: [],
  };
  const camera = new THREE.PerspectiveCamera();

  const run = (alpha = 1) =>
    applyInterpolatedTransforms({
      alpha,
      liveTime: 1,
      state,
      kin,
      arwing,
      boss,
      canyonBoss,
      boaBoss,
      camera,
      orbitControls: { update() {} },
      sceneryList: [],
      speedLines: null,
      arenas,
    });

  state.level = 1;
  state.bossApproachActive = true;
  forceGameState(state, GAME_STATE.BOSS_APPROACH);
  run(0.5);
  assert.equal(boss.root.position.z, -121);

  state.level = 3;
  state.bossApproachActive = false;
  state.bossRevealT = 0;
  forceGameState(state, GAME_STATE.BOSS_REVEAL);
  run(1);
  assert.equal(boaBoss.root.position.z, -60 + BOSS_INGRESS_PROFILES.boa.offsetZ);
  assert.equal(boaBoss.root.position.y, BOSS_INGRESS_PROFILES.boa.offsetY);

  forceGameState(state, GAME_STATE.BOSS_COMBAT);
  state.bossRevealT = 1;
  run(1);
  assert.equal(boaBoss.root.position.z, -60);
  assert.equal(boaBoss.root.position.y, 0);

  state.level = 3;
  state.bossRevealT = 0;
  state.debugBossIngressOff = true;
  forceGameState(state, GAME_STATE.BOSS_REVEAL);
  run(1);
  assert.equal(boaBoss.root.position.z, -60);
  assert.equal(boaBoss.root.position.y, 0);
});

test('sim.startBossReveal & createRevealInspector drive S1/S2/S3 boss intros, slow-mo, Legacy A/B, and auto-loop', () => {
  createDomMock();
  const g = createHeadlessGame({ seed: 0x77 });
  const listeners = {};
  const win = {
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
    removeEventListener(type) {
      delete listeners[type];
    },
  };
  const insp = createRevealInspector({
    state: g.state,
    sim: g.sim,
    boss: g.boss,
    canyonBoss: g.canyonBoss,
    boaBoss: g.boaBoss,
    initialLevel: 1,
    doc: globalThis.document,
    win,
  });

  assert.equal(g.state.fsm.current, GAME_STATE.BOSS_APPROACH);
  assert.equal(g.state.level, 1);
  insp.tick(0.1);

  // Switch to S2, S3, S1 via keyboard shortcuts, ignore unknown keys, and toggle Legacy/Ingress
  listeners.keydown({ code: 'Digit2' });
  assert.equal(g.state.level, 2);
  assert.equal(g.state.fsm.current, GAME_STATE.BOSS_APPROACH);
  insp.tick(0.1);

  listeners.keydown({ code: 'Digit3' });
  assert.equal(g.state.level, 3);
  assert.equal(g.state.plateauY, 0);
  for (let i = 0; i < 10; i++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(1 / 60);
  }
  assert.equal(g.state.plateauY, 0, 'S3 reveal approach must stay in lower basin (no waterfall snap to +14m)');
  assert.ok(g.kin.shipPos.y < 12, 'Arwing stays at lower basin flight altitude during S3 BOSS_APPROACH');
  insp.tick(0.1);

  listeners.keydown({ code: 'Digit1' });
  assert.equal(g.state.level, 1);
  listeners.keydown({ code: 'KeyX' });

  listeners.keydown({ code: 'KeyT' });
  assert.equal(g.state.debugBossIngressOff, true);
  listeners.keydown({ code: 'KeyR' });
  assert.equal(g.state.fsm.current, GAME_STATE.BOSS_APPROACH);

  // Click buttons: S1/S2/S3, replay, loop toggle, mode toggle, speed 0.25x/0.5x/1x
  for (const b of insp.buttons) b.dispatchEvent({ type: 'click' });
  assert.equal(g.state.debugSpeedMul, 1);

  // Loop OFF stays in BOSS_COMBAT; Loop ON retriggers reveal after 1.6s
  const loopBtn = insp.buttons.find((b) => b.textContent.startsWith('Loop:'));
  if (loopBtn.textContent.includes('ON')) loopBtn.dispatchEvent({ type: 'click' });
  forceGameState(g.state, GAME_STATE.BOSS_COMBAT);
  insp.tick(2.0);
  assert.equal(g.state.fsm.current, GAME_STATE.BOSS_COMBAT);

  loopBtn.dispatchEvent({ type: 'click' });
  insp.tick(0.8);
  assert.equal(g.state.fsm.current, GAME_STATE.BOSS_COMBAT);
  insp.tick(1.0);
  assert.equal(g.state.fsm.current, GAME_STATE.BOSS_APPROACH);

  // Photo pause ignores inspector keys; initialLevel=2 & null boss fallbacks safe
  forceGameState(g.state, GAME_STATE.PAUSED_PHOTO);
  listeners.keydown({ code: 'Digit2' });
  assert.equal(g.state.fsm.current, GAME_STATE.PAUSED_PHOTO);

  insp.destroy();
  assert.equal(listeners.keydown, undefined);

  const insp2 = createRevealInspector({
    state: g.state,
    sim: g.sim,
    boss: null,
    canyonBoss: null,
    boaBoss: null,
    initialLevel: 2,
    doc: globalThis.document,
    win,
  });
  insp2.tick(0.1);
  insp2.destroy();
});

test('restoreBossIngressVisuals clears S3 Boa visual emergence offset before next 60Hz physics tick', () => {
  const { state, kin } = createGameState();
  state.level = 3;
  state.bossRevealT = 0.45;
  forceGameState(state, GAME_STATE.BOSS_REVEAL);
  const arwing = {
    shipRoot: new THREE.Group(),
    attitudePivot: new THREE.Group(),
    rollSpinPivot: new THREE.Group(),
    ailerons: [new THREE.Group(), new THREE.Group()],
    rudders: [new THREE.Group()],
    plumeGroup: new THREE.Group(),
    shockDiamond: new THREE.Group(),
    reticleNear: new THREE.Mesh(),
    reticleFar: new THREE.Mesh(),
  };
  const boaBoss = { root: new THREE.Group() };
  boaBoss.root.position.set(0, 0, -60);
  boaBoss.root.visible = true;
  const arenas = {
    enemyPoolList: [],
    projectilePool: { activeCount: 0, activeIndices: [], slots: [] },
    ringPoolList: [],
  };

  applyInterpolatedTransforms({
    alpha: 1,
    liveTime: 1,
    state,
    kin,
    arwing,
    boaBoss,
    camera: new THREE.PerspectiveCamera(),
    orbitControls: { update() {} },
    sceneryList: [],
    speedLines: null,
    arenas,
  });
  assert.ok(boaBoss.root.position.y < -1 && boaBoss.root.position.z < -65, 'visual ingress offset applied');
  assert.equal(boaBoss.root.userData._ingressApplied, true);

  restoreBossIngressVisuals(null, null, boaBoss);
  assert.deepEqual([boaBoss.root.position.x, boaBoss.root.position.y, boaBoss.root.position.z], [0, 0, -60]);
  assert.equal(boaBoss.root.userData._ingressApplied, false);
});
