import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createSceneryLodSystem, LEGACY_SCENERY_MIN_Z } from '../src/entities/sceneryLod.js';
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

  // Legacy tighter horizon culling (LEGACY_SCENERY_MIN_Z) drops far-distant slots cleanly
  sys.sync({ phase: 1, minZ: LEGACY_SCENERY_MIN_Z });
  st = sys.getLodStats();
  assert.equal(st.active, 0);
  assert.equal(st.horizonLead, 0);
  assert.equal(st.drawCalls, 0);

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
