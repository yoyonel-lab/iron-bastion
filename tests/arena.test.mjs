import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ArenaPool, LIFE_STATE } from '../src/core/arena.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';

test('ArenaPool acquire, release, generation increment, and saturation recycle', () => {
  const pool = new ArenaPool(3, (i) => ({ id: i, mesh: { visible: false } }));
  assert.equal(pool.activeCount, 0);

  const a = pool.acquire();
  const b = pool.acquire();
  const c = pool.acquire();
  assert.equal(pool.activeCount, 3);
  assert.equal(a.alive, true);
  assert.equal(a.genId, 1);

  // Pool saturated -> recycles oldest slot deterministically without growing
  const d = pool.acquire();
  assert.equal(pool.activeCount, 3);
  assert.equal(d.poolIdx, a.poolIdx);
  assert.equal(d.genId, 2);

  pool.releaseSlotIndex(b.poolIdx);
  assert.equal(pool.activeCount, 2);
  assert.equal(b.lifeState, LIFE_STATE.FREE);
  assert.equal(b.alive, false);

  pool.releaseAll();
  assert.equal(pool.activeCount, 0);
  assert.equal(c.alive, false);
});

test('createWorldArenas pre-allocates bounded pools with zero visible objects initially', () => {
  const group = new THREE.Group();
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const arenas = createWorldArenas(group, { venomMap: tex, armorMap: tex });

  const stats = arenas.getStats();
  assert.equal(stats.projCap, 180);
  assert.equal(stats.enemyCap, 78);
  assert.equal(stats.ringCap, 10);
  assert.equal(stats.fbCap, 40);
  assert.equal(stats.projActive, 0);
  assert.equal(stats.enemyActive, 0);

  const kinds = Object.keys(arenas.enemyPools);
  assert.equal(arenas.enemyPoolList.length, kinds.length);
  for (let i = 0; i < kinds.length; i++) {
    const acquired = arenas.acquireEnemy(kinds[i]);
    assert.equal(acquired.kind, kinds[i]);
  }
  assert.equal(arenas.getStats().enemyActive, kinds.length);
  assert.equal(arenas.fbInsts.length, 3);
  const fb = arenas.fireballPool.acquire();
  fb.group.visible = true;
  fb.puffs[0].visible = true;
  arenas.syncFireballInstances();
  assert.equal(arenas.fbInsts[0].count, 1);
  assert.equal(arenas.fbInsts[1].count, 1);
  assert.equal(arenas.fbInsts[2].count, 1);

  arenas.releaseAll();
  assert.equal(arenas.getStats().enemyActive, 0);
  assert.ok(kinds.every((k) => arenas.enemyPools[k].activeCount === 0));
});

test('ArenaPool lazy hydration and createWorldArenas deferSectors hydrate S2/S3 pools on demand', () => {
  let hydratedCalls = 0;
  let factoryCalls = 0;
  const lazyPool = new ArenaPool(
    4,
    (i) => {
      factoryCalls++;
      return { id: i, mesh: { visible: false } };
    },
    {
      lazy: true,
      onHydrate: () => {
        hydratedCalls++;
      },
    }
  );
  assert.equal(lazyPool.hydrated, false);
  assert.equal(factoryCalls, 0);
  lazyPool.resetDeterministic();
  assert.equal(lazyPool.hydrated, false);
  const slot = lazyPool.acquire();
  assert.equal(lazyPool.hydrated, true);
  assert.equal(factoryCalls, 4);
  assert.equal(hydratedCalls, 1);
  assert.equal(slot.alive, true);
  assert.equal(lazyPool.hydrate(), false);

  const group = new THREE.Group();
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const deferred = createWorldArenas(group, { venomMap: tex, armorMap: tex }, { deferSectors: true });
  assert.equal(deferred.enemyPools.xfoil.hydrated, true);
  assert.equal(deferred.enemyPools.crawler.hydrated, false);
  assert.equal(deferred.enemyPools.wasp.hydrated, false);
  assert.equal(deferred.allEnemySlots.length, 24);
  assert.equal(deferred.hydrateSectorPools(2), true);
  assert.equal(deferred.enemyPools.crawler.hydrated, true);
  assert.equal(deferred.enemyPools.wasp.hydrated, false);
  assert.equal(deferred.hydrateSectorPools(2), false);
  assert.equal(deferred.hydrateSectorPools(3), true);
  assert.equal(deferred.enemyPools.wasp.hydrated, true);
  assert.equal(deferred.allEnemySlots.length, 78);
  assert.equal(deferred.hydrateSectorPools(3), false);
  assert.equal(deferred.debrisPool.hydrated, false);
  assert.equal('wing_tip_r' in deferred.debrisGeos, true);
  assert.ok(deferred.debrisGeos.wing_tip_r);
  assert.ok(Object.keys(deferred.debrisGeos).length > 0);
  assert.equal(deferred.hydrateDebrisPool(), true);
  assert.equal(deferred.hydrateDebrisPool(), false);
});
