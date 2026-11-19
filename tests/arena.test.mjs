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
