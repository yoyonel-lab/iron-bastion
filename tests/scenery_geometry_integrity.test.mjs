import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import {
  createOffshoreOilRig,
  createRadarBastion,
  spawnCorridorScenery,
  OILRIG_LAYOUTS,
  S1_BASTION_SEASTACK_MIN_CLEARANCE,
} from '../src/entities/scenery.js';
import {
  createCanyonBridge,
  createCanyonCliff,
  createDesertButte,
  createRiverBoulder,
} from '../src/entities/canyonScenery.js';

const supportList = (s) => (Array.isArray(s) ? s : s ? [s] : []);

function checkSupportConnectivity(moduleBounds, maxSupportGap, violations) {
  for (const [name, { support, box }] of Object.entries(moduleBounds)) {
    for (const sup of supportList(support)) {
      const parent = moduleBounds[sup];
      if (!parent) {
        violations.push(`floating:${name} declares unknown support '${sup}'`);
        continue;
      }
      const gapY = box.min.y - parent.box.max.y;
      const gapX = Math.max(parent.box.min.x - box.max.x, box.min.x - parent.box.max.x, 0);
      const gapZ = Math.max(parent.box.min.z - box.max.z, box.min.z - parent.box.max.z, 0);
      const gap3d = Math.hypot(gapX, Math.max(0, gapY), gapZ);
      if (gap3d > maxSupportGap) {
        violations.push(
          `floating:${name} detached from '${sup}' (gap3d=${gap3d.toFixed(3)}m, gapY=${gapY.toFixed(3)}m)`
        );
      }
    }
  }
}

function checkCoplanarFaces(nameA, nameB, a, b, overlaps, coplanarEps, violations) {
  const [ox, oy, oz] = overlaps;
  const axes = [
    [[a.min.x, a.max.x], [b.min.x, b.max.x], oy, oz, 'X'],
    [[a.min.y, a.max.y], [b.min.y, b.max.y], ox, oz, 'Y'],
    [[a.min.z, a.max.z], [b.min.z, b.max.z], ox, oy, 'Z'],
  ];
  for (const [valsA, valsB, ov1, ov2, axis] of axes) {
    if (ov1 <= 0.01 || ov2 <= 0.01) continue;
    for (const va of valsA) {
      for (const vb of valsB) {
        if (Math.abs(va - vb) < coplanarEps) {
          violations.push(`z-fighting:${nameA}<->${nameB} coplanar ${axis}=${va.toFixed(3)}`);
        }
      }
    }
  }
}

function checkPairIntegrity(nameA, a, nameB, b, opts, violations) {
  const ox = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
  const oy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
  const oz = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);
  if (ox > -opts.minClearance && oy > -opts.minClearance && oz > -opts.minClearance) {
    const pen = ox > 0 && oy > 0 && oz > 0;
    violations.push(
      `${pen ? 'intersection' : 'clearance'}:${nameA}<->${nameB} (overlap=[${ox.toFixed(2)}, ${oy.toFixed(2)}, ${oz.toFixed(2)}]m)`
    );
  }
  checkCoplanarFaces(nameA, nameB, a, b, [ox, oy, oz], opts.coplanarEps, violations);
}

/**
 * Deterministic 3D scenery geometry integrity verifier (AABB-level CI tripwire):
 * 1) Zero inter-module AABB penetration (with configurable clearance margin).
 * 2) Zero floating modules (every non-root module must physically contact its support).
 * 3) Zero coplanar parallel faces between distinct modules (Z-fighting guard).
 * Scope note: checks module-level AABBs (will not detect sub-part intersections inside a single module).
 */
export function auditModuleBounds(
  moduleBounds,
  { minClearance = 0.2, maxSupportGap = 0.15, coplanarEps = 0.005 } = {}
) {
  const violations = [];
  checkSupportConnectivity(moduleBounds, maxSupportGap, violations);
  const entries = Object.entries(moduleBounds);
  const opts = { minClearance, coplanarEps };
  for (let i = 0; i < entries.length; i++) {
    const [nameA, { box: a }] = entries[i];
    for (let j = i + 1; j < entries.length; j++) {
      const [nameB, { box: b }] = entries[j];
      if (
        supportList(moduleBounds[nameA].support).includes(nameB) ||
        supportList(moduleBounds[nameB].support).includes(nameA)
      ) {
        continue;
      }
      checkPairIntegrity(nameA, a, nameB, b, opts, violations);
    }
  }
  return violations;
}

test('S1 Offshore Oil Rig: all 4 variants have zero module intersections, zero floating parts, and zero Z-fighting', () => {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  assert.equal(OILRIG_LAYOUTS.length, 4);
  for (let v = 0; v < OILRIG_LAYOUTS.length; v++) {
    const rig = createOffshoreOilRig(mats, v);
    const bounds = rig.userData.moduleBounds;
    assert.ok(bounds && bounds.deck && bounds.derrick && bounds.cabin, `variant ${v} must expose moduleBounds`);
    const violations = auditModuleBounds(bounds, { minClearance: 0.25, maxSupportGap: 0.15, coplanarEps: 0.005 });
    assert.deepEqual(violations, [], `Oil Rig variant ${v} geometry violations:\n${violations.join('\n')}`);
    // Verify standalone mesh matrices match declared partMats (catches freezeStaticMatrices overwrite bugs)
    const staticMeshes = rig.userData.lod0Root.children.filter(
      (c) => c.isMesh && c !== rig.userData.flareFlame && c !== rig.userData.strobe
    );
    assert.equal(staticMeshes.length, rig.userData.partMats.length);
    for (let i = 0; i < staticMeshes.length; i++) {
      for (let k = 0; k < 16; k++) {
        assert.ok(
          Math.abs(staticMeshes[i].matrix.elements[k] - rig.userData.partMats[i].elements[k]) < 1e-5,
          `variant ${v} mesh[${i}] matrix[${k}] drifted from partMats`
        );
      }
    }
  }
});

test('S1 Offshore Oil Rig: all 4 legs seat into beveled hull underside with zero air gap', () => {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const rig0 = createOffshoreOilRig(mats, 0);
  rig0.updateMatrixWorld(true);
  const hullMesh = rig0.userData.lod0Root.children.find((c) => c.isMesh && c.geometry?.attributes?.aAoUv);
  assert.ok(hullMesh, 'Oil Rig hullMesh must exist');
  const ray = new THREE.Raycaster();
  const up = new THREE.Vector3(0, 1, 0);
  const { legSpanX, legSpanZ, deckY } = rig0.userData;
  const pos = hullMesh.geometry.attributes.position;
  const rimOffsets = [
    [0, 0],
    [0.9, 0],
    [-0.9, 0],
    [0, 0.9],
    [0, -0.9],
  ];
  const measureLegTopY = (lx, lz) => {
    let topY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const vy = pos.getY(i);
      if (vy > 2 && vy < deckY + 1.4 && Math.hypot(pos.getX(i) - lx, pos.getZ(i) - lz) < 1.25 && vy > topY) {
        topY = vy;
      }
    }
    return topY;
  };
  for (const [sx, sz] of [
    [-1, -1],
    [-1, 1],
    [1, -1],
    [1, 1],
  ]) {
    const [lx, lz] = [sx * legSpanX, sz * legSpanZ];
    const legTopY = measureLegTopY(lx, lz);
    for (const [ox, oz] of rimOffsets) {
      ray.set(new THREE.Vector3(lx + ox, 0.5, lz + oz), up);
      const hullHit = ray
        .intersectObject(hullMesh, false)
        .find((h) => h.point.y >= deckY - 0.05 && h.point.y <= deckY + 1.55);
      assert.ok(hullHit, `missing hull underside above leg (${lx + ox}, ${lz + oz})`);
      assert.ok(
        legTopY >= hullHit.point.y,
        `air gap under hull at leg (${lx + ox}, ${lz + oz}): legTopY=${legTopY.toFixed(3)} < hullY=${hullHit.point.y.toFixed(3)}`
      );
      assert.ok(legTopY < deckY + 1.44, `leg pokes through deck top: legTopY=${legTopY.toFixed(3)}`);
    }
  }
});

test('auditModuleBounds catches injected intersection, floating module, and coplanar Z-fighting (zero false negatives)', () => {
  const deck = new THREE.Box3(new THREE.Vector3(-8, 12, -11), new THREE.Vector3(8, 13.7, 11));
  const bad = {
    deck: { support: null, box: deck },
    cabin: { support: 'deck', box: new THREE.Box3(new THREE.Vector3(-6, 13.7, -3), new THREE.Vector3(-2, 16, 3)) },
    derrick: {
      support: 'deck',
      box: new THREE.Box3(new THREE.Vector3(-2.5, 13.7, -1), new THREE.Vector3(1, 29, 2)),
    },
    floatingFlare: {
      support: 'deck',
      box: new THREE.Box3(new THREE.Vector3(-12, 20, 2), new THREE.Vector3(-10, 24, 4)),
    },
    zFightBox: {
      support: 'deck',
      box: new THREE.Box3(new THREE.Vector3(-2, 13.7, -2), new THREE.Vector3(2, 16, 2)),
    },
  };
  const v = auditModuleBounds(bad);
  assert.ok(
    v.some((s) => s.startsWith('intersection:cabin<->derrick')),
    `expected intersection, got ${v}`
  );
  assert.ok(
    v.some((s) => s.startsWith('floating:floatingFlare')),
    `expected floating, got ${v}`
  );
  assert.ok(
    v.some((s) => s.startsWith('z-fighting:cabin<->zFightBox')),
    `expected z-fighting, got ${v}`
  );
});

test('S2 Canyon rocks (cliff/butte/boulder) are single-mesh smooth manifold sandstone using dedicated Phase 1 materials', () => {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const cases = [
    ['cliff-v0', createCanyonCliff(mats, 0), 'canyoncliff', mats.canyonRockMat],
    ['cliff-v1', createCanyonCliff(mats, 1), 'canyoncliff', mats.canyonRockMat],
    ['cliff-v2', createCanyonCliff(mats, 2), 'canyoncliff', mats.canyonRockMat],
    ['butte-tall', createDesertButte(mats, true), 'butte', mats.canyonButteMat],
    ['butte-short', createDesertButte(mats, false), 'butte', mats.canyonButteMat],
    ['boulder', createRiverBoulder(mats), 'boulder', mats.canyonBoulderMat],
  ];
  for (const [label, group, expectedType, expectedMat] of cases) {
    assert.equal(group.userData.type, expectedType, `${label} userData.type`);
    const opaqueMeshes = group.children.filter((c) => c.isMesh && !c.material?.transparent);
    assert.equal(opaqueMeshes.length, 1, `${label} must be a single manifold rock mesh (zero interior meshes)`);
    const mesh = opaqueMeshes[0];
    assert.equal(mesh.material, expectedMat, `${label} must use expected dedicated material`);
    const { position, normal, uv, color } = mesh.geometry.attributes;
    assert.ok(position && normal && uv && color, `${label} must expose position/normal/uv/color`);
    for (let i = 0; i < position.array.length; i++) {
      assert.ok(Number.isFinite(position.array[i]), `${label} finite position[${i}]`);
    }
  }
});

test('S2 Canyon Bridge has zero module intersections, zero floating parts, zero Z-fighting, and bounded tri budget', () => {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const bridge = createCanyonBridge(mats);
  assert.equal(bridge.userData.type, 'bridge');
  const bounds = bridge.userData.moduleBounds;
  assert.ok(bounds && bounds.deck && bounds.pierCapL && bounds.pylonMastR, 'bridge must expose moduleBounds');
  const violations = auditModuleBounds(bounds, { minClearance: 0.2, maxSupportGap: 0.05, coplanarEps: 0.005 });
  assert.deepEqual(violations, [], `Canyon Bridge geometry violations:\n${violations.join('\n')}`);
  let totalTris = 0;
  bridge.traverse((o) => {
    if (!o.isMesh) return;
    totalTris += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
  });
  assert.ok(totalTris <= 450, `Canyon Bridge must stay <= 450 tris (got ${totalTris})`);
  assert.ok(mats.canyonBridgeStoneMat?.userData?.reliefHeightUniform, 'canyonBridgeStoneMat must enable POM');
  assert.ok(
    bridge.userData.lod0Root.children.some((c) => c.material === mats.canyonBridgeStoneMat),
    'Canyon Bridge piers must use canyonBridgeStoneMat'
  );
});

test('S1 Radar Bastion (SBX-1): zero intersections, zero floating parts, zero Z-fighting, bounded tris & radomeMat', () => {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const bastion = createRadarBastion(mats);
  assert.equal(bastion.userData.type, 'bastion');
  assert.ok(bastion.userData.radarDish, 'bastion must expose animated radarDish');
  const bounds = bastion.userData.moduleBounds;
  assert.ok(
    bounds && bounds.deck && bounds.mainRadome && bounds.helipad && bounds.bridge && bounds.crane,
    'bastion must expose SBX-1 moduleBounds'
  );
  const violations = auditModuleBounds(bounds, { minClearance: 0.2, maxSupportGap: 0.12, coplanarEps: 0.005 });
  assert.deepEqual(violations, [], `Radar Bastion geometry violations:\n${violations.join('\n')}`);
  let totalTris = 0;
  let meshCount = 0;
  bastion.traverse((o) => {
    if (!o.isMesh) return;
    meshCount++;
    totalTris += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
  });
  assert.equal(meshCount, 4, `Radar Bastion must stay at 4 draw calls (got ${meshCount})`);
  assert.ok(totalTris <= 800, `Radar Bastion tri count must stay bounded (got ${totalTris})`);
  assert.ok(
    bastion.userData.lod0Root.children.some((c) => c.material === mats.radomeMat),
    'Radar Bastion domes must use radomeMat'
  );
  assert.ok(
    bastion.userData.lod0Root.children.some((c) => c.material === mats.radarBastionMat),
    'Radar Bastion hull must use radarBastionMat'
  );
  for (const child of bastion.userData.lod0Root.children) {
    if (child.material === mats.radarBastionMat || child.material === mats.radomeMat) {
      const aAoUv = child.geometry.attributes.aAoUv;
      assert.ok(
        aAoUv && aAoUv.count === child.geometry.attributes.position.count,
        'SBX-1 meshes must expose aAoUv'
      );
      for (let i = 0; i < aAoUv.array.length; i++) {
        assert.ok(
          Number.isFinite(aAoUv.array[i]) && aAoUv.array[i] >= -1e-4 && aAoUv.array[i] <= 1.0001,
          `aAoUv[${i}] out of [0,1]`
        );
      }
    }
  }
});

test('S1 Corridor world placement: zero Radar Bastion <-> Sea Stack overlaps', () => {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const list = spawnCorridorScenery(new THREE.Group(), mats);
  const bastions = list.filter((s) => s.kind === 'bastion');
  const stacks = list.filter((s) => s.kind === 'seastack');
  assert.equal(bastions.length, 4);
  assert.equal(stacks.length, 14);
  for (const b of bastions) {
    for (const st of stacks) {
      const dist = Math.hypot(b.mesh.position.x - st.mesh.position.x, b.mesh.position.z - st.mesh.position.z);
      assert.ok(
        dist >= S1_BASTION_SEASTACK_MIN_CLEARANCE,
        `Bastion (${b.mesh.position.x},${b.mesh.position.z}) overlaps SeaStack (${st.mesh.position.x},${st.mesh.position.z}) dist=${dist.toFixed(1)}m`
      );
    }
  }
});
