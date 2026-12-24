import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplayPersistenceOps, createSoaStore } from '../src/app/replayEncoder.js';
import { createShipDamageState, applyShipPartDamage } from '../src/gameplay/shipDamage.js';
import { hasReachableObstacleHitbox } from '../src/physics/sceneryHitboxSpecs.js';
import { createCommandBus } from '../src/core/commandBus.js';
import { minAreaRect2D } from '../src/core/obbFitter.js';
import { blurActiveControl } from '../src/core/keyBindings.js';
import { isLocalOrLanHost } from '../src/core/debugGate.js';
import { createMobileShell } from '../src/ui/mobileShell.js';
import { wirePauseAndBg } from '../src/app/uiWiring.js';

test('Issue #240 #1: clearLastReplay does not wipe active record mode store', () => {
  const store = createSoaStore(16);
  store.push(0, 0, 0, 0, 0);
  const r = { mode: 'record', currentRunId: 'run-1', replayData: null };
  const ops = createReplayPersistenceOps({
    r,
    store,
    state: {},
    seedRef: { current: 1 },
    startLevelRef: { current: 1 },
    metaRef: { current: {} },
    isReplayMode: () => false,
    maybeCaptureSectorBoundary: () => {},
  });
  ops.clearLastReplay({ storage: { removeItem() {} } });
  assert.equal(store.getLength(), 1);
  assert.equal(r.currentRunId, 'run-1');
  r.mode = 'idle';
  ops.clearLastReplay({ storage: { removeItem() {} } });
  assert.equal(store.getLength(), 0);
});

test('Issue #240 #4: applyCoreShockSplash splits splash damage across both G-Diffusers', () => {
  const ds = createShipDamageState();
  const beforeL = ds.parts.gdiff_l.hp;
  const beforeR = ds.parts.gdiff_r.hp;
  applyShipPartDamage(ds, {
    partId: 'core',
    amount: 20,
    impactType: 'boss_beam',
    hitSide: 0,
    simTime: 1,
  });
  const lossL = beforeL - ds.parts.gdiff_l.hp;
  const lossR = beforeR - ds.parts.gdiff_r.hp;
  assert.equal(lossL, lossR);
  // Single-sided hit must equal full split sum (2x each half)
  const ds2 = createShipDamageState();
  const bL2 = ds2.parts.gdiff_l.hp;
  applyShipPartDamage(ds2, {
    partId: 'core',
    amount: 20,
    impactType: 'boss_beam',
    hitSide: -1,
    simTime: 1,
  });
  const singleLoss = bL2 - ds2.parts.gdiff_l.hp;
  assert.ok(Math.abs(lossL + lossR - singleLoss) < 1e-6);
});

test('Issue #240 #5: hasReachableObstacleHitbox invalidates cache on pos.y/scale/rotY', () => {
  const prop = {
    kind: 'boulder',
    currPos: { x: 0, y: 0, z: 0 },
    mesh: { scale: { x: 1 }, rotation: { y: 0 } },
  };
  const r1 = hasReachableObstacleHitbox(prop);
  prop.currPos.y = 500;
  const r2 = hasReachableObstacleHitbox(prop);
  assert.equal(prop._reachCacheY, 500);
  prop.mesh.scale.x = 2;
  hasReachableObstacleHitbox(prop);
  assert.equal(prop._reachCacheScale, 2);
  prop.mesh.rotation.y = 0.5;
  hasReachableObstacleHitbox(prop);
  assert.equal(prop._reachCacheRotY, 0.5);
  assert.equal(typeof r1, 'boolean');
  assert.equal(typeof r2, 'boolean');
});

test('Issue #240 #7: commandBus.dispatch snapshots listeners so self-unsubscribe never skips next', () => {
  const bus = createCommandBus();
  const seen = [];
  const offA = bus.on('evt', () => {
    seen.push('A');
    offA();
  });
  bus.on('evt', () => seen.push('B'));
  bus.dispatch('evt', {});
  assert.deepEqual(seen, ['A', 'B']);
});

test('Issue #240 #9: minAreaRect2D handles coincident points without TypeError', () => {
  const rect = minAreaRect2D([
    [3, 4],
    [3, 4],
    [3, 4],
  ]);
  assert.equal(rect.centerU, 3);
  assert.equal(rect.centerV, 4);
  assert.equal(rect.area, 0);
});

test('Issue #240 #10: blurActiveControl guards absent document (SSR)', () => {
  const prevDoc = globalThis.document;
  try {
    // @ts-ignore test SSR absent document
    delete globalThis.document;
    assert.doesNotThrow(() => blurActiveControl());
  } finally {
    if (prevDoc !== undefined) globalThis.document = prevDoc;
  }
});

test('Issue #240 #11: isLocalOrLanHost rejects invalid IPv4 octets > 255', () => {
  const ip = (...octets) => octets.join('.');
  assert.equal(isLocalOrLanHost(ip(10, 0, 0, 1)), true);
  assert.equal(isLocalOrLanHost(ip(192, 168, 1, 25)), true);
  assert.equal(isLocalOrLanHost(ip(172, 16, 0, 5)), true);
  assert.equal(isLocalOrLanHost(ip(10, 999, 0, 1)), false);
  assert.equal(isLocalOrLanHost(ip(192, 168, 300, 1)), false);
  assert.equal(isLocalOrLanHost(ip(172, 16, 256, 1)), false);
});

test('Issue #240 #12 & #13: mobileShell guards missing DOM nodes and wirePauseAndBg disposes bg listeners', () => {
  const fakeDoc = {
    visibilityState: 'visible',
    addEventListener() {},
    getElementById: () => null,
  };
  const shell = createMobileShell({ win: { document: fakeDoc }, isTouchEnabled: () => false });
  assert.doesNotThrow(() => shell.bindTriggers(['missing-btn']));
  assert.doesNotThrow(() => shell.bindFullscreenButton('missing-fs'));

  const added = [];
  const removed = [];
  const prevWin = globalThis.window;
  globalThis.window = {
    document: {
      visibilityState: 'visible',
      addEventListener: (e, fn) => added.push(['doc', e, fn]),
      removeEventListener: (e, fn) => removed.push(['doc', e, fn]),
    },
    addEventListener: (e, fn) => added.push(['win', e, fn]),
    removeEventListener: (e, fn) => removed.push(['win', e, fn]),
  };
  try {
    let baseDisposed = false;
    const pm = wirePauseAndBg(
      {
        state: {},
        keys: new Set(),
        sim: {},
        sessionFsm: {},
        audio: {},
        replayCloud: { flushPendingSync() {} },
        clearInputs() {},
        refs: {},
      },
      {},
      {},
      {},
      { createPauseMenuController: () => ({ dispose: () => (baseDisposed = true) }) }
    );
    assert.equal(added.length, 2);
    pm.dispose();
    assert.equal(removed.length, 2);
    assert.equal(baseDisposed, true);
  } finally {
    globalThis.window = prevWin;
  }
});

test('Issue #240 #2a/#2b: combatSystem guards dt === 0 without NaN and resets enemy damage state on despawn', async () => {
  const { createHeadlessGame } = await import('../scripts/st4d/bootstrap.mjs');
  const game = createHeadlessGame({ startLevel: 1 });
  game.sim.startMission({ startLevel: 1 });
  game.sim.skipTransition();
  for (let i = 0; i < 60 && !game.arenas.enemyPoolList.some((p) => p.activeCount > 0); i++) {
    game.sim.stepPhysics(1 / 60);
  }
  const pool = game.arenas.enemyPoolList.find((p) => p.activeCount > 0);
  assert.ok(pool, 'expected at least one active enemy');
  const e = pool.slots[pool.activeIndices[0]];
  e.currPos.x += 5;
  game.sim.stepPhysics(0);
  assert.equal(Number.isFinite(e.currQuat.x) && Number.isFinite(e.currQuat.z), true);

  // Mark damaged & move past corridor exit -> despawn must reset damage state
  e.detachedMask = 3;
  e.currPos.z = 999;
  game.sim.stepPhysics(1 / 60);
  assert.equal(e.detachedMask, 0);
});

test('Issue #240 #3: combatProjectiles invalidates bossGenProxy lock on gen death/swap and subPhase change', async () => {
  const THREE = await import('three');
  const { createCombatProjectiles } = await import('../src/gameplay/combatProjectiles.js');
  const { GAME_STATE } = await import('../src/core/gameFsm.js');
  const gen0 = { alive: true, dome: new THREE.Object3D(), group: new THREE.Object3D() };
  const gen1 = { alive: true, dome: new THREE.Object3D(), group: new THREE.Object3D() };
  gen0.dome.position.set(-20, 10, -80);
  gen1.dome.position.set(20, 10, -80);
  gen0.dome.updateMatrixWorld(true);
  gen1.dome.updateMatrixWorld(true);
  const boss = {
    root: { visible: true },
    subPhase: 'A',
    shieldGens: [gen0, gen1],
    bridgeCoreGroup: new THREE.Object3D(),
  };
  const slot = {
    poolIdx: 0,
    fromPlayer: true,
    isRicochet: false,
    homing: false,
    target: null,
    targetGenId: 0,
    damage: 10,
    life: 5,
    currPos: new THREE.Vector3(),
    prevPos: new THREE.Vector3(),
    vel: new THREE.Vector3(0, 0, -100),
    mesh: {
      visible: true,
      position: new THREE.Vector3(),
      quaternion: new THREE.Quaternion(),
      geometry: null,
      material: null,
    },
  };
  const projectilePool = {
    slots: [slot],
    activeIndices: [],
    activeCount: 0,
    acquire() {
      this.activeIndices = [0];
      this.activeCount = 1;
      return slot;
    },
    releaseSlotIndex() {
      this.activeIndices = [];
      this.activeCount = 0;
    },
  };
  const state = {
    fsm: { current: GAME_STATE.BOSS_COMBAT },
    fireCooldown: 0,
    reticleHitTimer: 0,
    fireHeld: false,
    autoFire: false,
    rmbHeld: true,
    rmbHoldTime: 2,
    lockedTarget: null,
    lockedTargetGen: 0,
  };
  const proj = createCombatProjectiles({
    state,
    kin: { shipPos: new THREE.Vector3(0, 0, 0), aimDir: new THREE.Vector3(0, 0, -1) },
    arenas: {
      projectilePool,
      boltVariants: {
        homing: { geo: null, mat: null },
        player: { geo: null, mat: null },
        enemy: { geo: null, mat: null },
      },
      enemyPoolList: [],
    },
    outbox: { emit() {} },
    physicsEngine: { intersectsEnemyBoltPlayer: () => false },
    getActiveBoss: () => boss,
    damagePlayer() {},
  });
  proj.stepWeaponsAndLock(0.1);
  assert.ok(state.lockedTarget?.isBossGen);
  const firstGenId = state.lockedTarget.genId;
  proj.releaseHomingLock();
  assert.equal(slot.targetGenId, firstGenId);

  // Kill gen0 -> steerHoming must stop steering; locking gen1 bumps genId
  gen0.alive = false;
  const velBefore = slot.vel.clone();
  proj.stepProjectiles(0.05);
  assert.deepEqual(slot.vel.toArray(), velBefore.toArray());

  state.lockedTarget = null;
  state.rmbHeld = true;
  state.rmbHoldTime = 2;
  proj.stepWeaponsAndLock(0.1);
  assert.equal(state.lockedTarget.gen, gen1);
  assert.ok(state.lockedTarget.genId > firstGenId);
  // Stale missile targetGenId no longer matches proxy genId
  const velBefore2 = slot.vel.clone();
  proj.stepProjectiles(0.05);
  assert.deepEqual(slot.vel.toArray(), velBefore2.toArray());
});
