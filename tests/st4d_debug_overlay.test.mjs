import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SHIP_HITBOX, createShipObb, obbIntersectsAabb, updateShipObbFromQuats } from '../src/physics/geometry.js';
import { SHIP_HITBOX_PARTS } from '../src/physics/entityHitboxes.js';
import { computeTemporalTubeAlpha, createSt4dDebugOverlay } from '../src/graphics/st4dDebugOverlay.js';
import { stepEnemyMotion } from '../src/gameplay/patterns.js';
import { createHeadlessGame, installProbeShip } from '../scripts/st4d/bootstrap.mjs';
import { FIXED_DT } from '../src/core/math.js';
import { bindInputHandlers } from '../src/input/keyboardMouse.js';
import { CMD, createCommandBus } from '../src/core/commandBus.js';
import { createUiShell } from '../src/ui/uiShell.js';
import { createDomMock } from './helpers/mocks.mjs';

function distPointToPolyline(pos, pts) {
  let minSq = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const lenSq = abx * abx + aby * aby + abz * abz;
    const apx = pos.x - a[0];
    const apy = pos.y - a[1];
    const apz = pos.z - a[2];
    const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / lenSq)) : 0;
    const dx = pos.x - (a[0] + abx * t);
    const dy = pos.y - (a[1] + aby * t);
    const dz = pos.z - (a[2] + abz * t);
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

test('createSt4dDebugOverlay toggles, builds obstacle portals and volumetric tubes across all 3 levels', () => {
  const g = createHeadlessGame({ seed: 0x42 });
  const overlay = createSt4dDebugOverlay({
    scene: g.scene,
    state: g.state,
    kin: g.kin,
    arenas: g.arenas,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    boss: g.boss,
    canyonBoss: g.canyonBoss,
    boaBoss: g.boaBoss,
    stepEnemyMotion,
  });

  assert.equal(overlay.isEnabled(), false);
  assert.equal(overlay.root.visible, false);
  assert.equal(overlay.shipBoxMesh.visible, false);
  overlay.update();

  assert.equal(overlay.toggle(), true);
  assert.equal(overlay.root.visible, true);

  for (const lvl of [1, 2, 3]) {
    g.sim.startMission({ startLevel: lvl });
    for (let i = 0; i < 60; i++) {
      g.sim.stepPhysics(FIXED_DT);
      g.scene.updateMatrixWorld(true);
      overlay.update();
    }
    assert.equal(overlay.shipBoxMesh.visible, true, `expected player ship OBB on level ${lvl}`);
    assert.equal(
      overlay.shipPartsInst.count,
      SHIP_HITBOX_PARTS.length,
      `expected ${SHIP_HITBOX_PARTS.length} compound ship OBBs on level ${lvl}`
    );
    assert.ok(Math.abs(overlay.shipBoxMesh.scale.x - SHIP_HITBOX.hx * 2) < 0.08);
    g.state.damageFlashTimer = 0.2;
    overlay.update();
    assert.equal(overlay.shipBoxMesh.material.color.getHex(), 0xff2e4c);
    g.state.damageFlashTimer = 0;
    g.state.invulnTimer = 0;
    const obsInst = overlay.root.children[0];
    const tubeMesh = overlay.root.children[1];
    const startInst = overlay.root.children[2];
    const endInst = overlay.root.children[3];
    const lineSegs = overlay.root.children[4];
    assert.ok(obsInst.count > 0, `expected obstacle boxes on level ${lvl}`);
    assert.ok(tubeMesh.geometry.drawRange.count > 0, `expected continuous stitched tube indices on level ${lvl}`);
    assert.ok(
      startInst.count > 0 && endInst.count === startInst.count,
      `expected start/end markers on level ${lvl}`
    );
    assert.ok(lineSegs.geometry.drawRange.count > 0, `expected hitbox wireframes on level ${lvl}`);

    g.sim.enterPhase2Boss(lvl);
    g.sim.stepPhysics(FIXED_DT);
    g.scene.updateMatrixWorld(true);
    overlay.update();
    assert.ok(lineSegs.geometry.drawRange.count > 0, `expected boss hitbox on level ${lvl}`);
  }

  assert.equal(overlay.toggle(), false);
  assert.equal(overlay.root.visible, false);
});

test('F4 trajectory tubes are continuous open-ended stitched meshes (zero discs/seams) with temporal opacity', () => {
  const g = createHeadlessGame({ seed: 0x55 });
  const overlay = createSt4dDebugOverlay({
    scene: g.scene,
    state: g.state,
    kin: g.kin,
    arenas: g.arenas,
    sceneryList: g.sceneryList,
    stepEnemyMotion,
  });
  const tubeMesh = overlay.tubeMesh;
  assert.equal(tubeMesh, overlay.root.children[1]);
  assert.equal(tubeMesh.userData.openEnded, true, 'tube must be open-ended (no internal discs)');
  assert.equal(tubeMesh.userData.continuousTube, true, 'tube must be continuous stitched mesh (no curve seams)');
  assert.equal(tubeMesh.material.depthWrite, false);
  assert.equal(tubeMesh.material.vertexColors, true);
  assert.ok(tubeMesh.geometry.getAttribute('aTubeAlpha'), 'per-vertex alpha attribute required');

  // Verify shader hook compiles cleanly
  const mockShader = {
    vertexShader: '#include <common>\n#include <begin_vertex>',
    fragmentShader: '#include <common>\n#include <opaque_fragment>',
  };
  tubeMesh.material.onBeforeCompile(mockShader);
  assert.ok(mockShader.vertexShader.includes('aTubeAlpha'));
  assert.ok(mockShader.fragmentShader.includes('vTubeAlpha'));
  assert.equal(tubeMesh.material.customProgramCacheKey(), 'st4d-tube-temporal-alpha-v2');

  // Verify temporal opacity curve: past transparent < far future < near future < present peak
  const aPast = computeTemporalTubeAlpha(-1.0);
  const aJustPast = computeTemporalTubeAlpha(-0.09);
  const aPresent = computeTemporalTubeAlpha(0);
  const aNearFut = computeTemporalTubeAlpha(0.7);
  const aMidFut = computeTemporalTubeAlpha(1.8);
  const aFarFut = computeTemporalTubeAlpha(5.0);
  assert.ok(aPast < 0.15, `past must be heavily transparent, got ${aPast}`);
  assert.ok(aPresent > 0.8, `present must be peak opacity, got ${aPresent}`);
  assert.ok(aPast < aJustPast && aJustPast < aPresent);
  assert.ok(aPresent > aNearFut && aNearFut > aMidFut && aMidFut > aFarFut);
  assert.ok(aFarFut < 0.2, `far future must be very transparent, got ${aFarFut}`);
});

function checkActiveEnemiesOnTick(g, overlay, firstFrozen, state) {
  for (const pool of g.arenas.enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      const id = `${e.kind}:${e.poolIdx}:${e.genId}:${e.floorY || 0}`;
      const pts = overlay.getStaticTrajectory(e);
      if (!firstFrozen.has(id)) firstFrozen.set(id, pts);
      else assert.strictEqual(pts, firstFrozen.get(id), `trajectory ${id} must stay static/frozen`);
      if (pts.length >= 2) {
        state.maxChordErr = Math.max(state.maxChordErr, distPointToPolyline(e.currPos, pts));
        state.checkedSamples++;
      }
    }
  }
}

function verifyLevelTrajectoryInvariance(lvl) {
  const g = createHeadlessGame({ seed: 0x100 + lvl });
  const keepAlive = installProbeShip(g.state);
  const overlay = createSt4dDebugOverlay({
    scene: g.scene,
    state: g.state,
    arenas: g.arenas,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    stepEnemyMotion,
  });
  overlay.setEnabled(true);
  g.sim.startMission({ startLevel: lvl });
  const firstFrozen = new Map();
  const state = { maxChordErr: 0, checkedSamples: 0 };

  for (let tick = 0; tick < 60 * 18; tick++) {
    g.sim.stepPhysics(FIXED_DT);
    keepAlive();
    overlay.update();
    checkActiveEnemiesOnTick(g, overlay, firstFrozen, state);
  }
  assert.ok(state.checkedSamples > 500);
  assert.ok(state.maxChordErr < 1e-4, `Level ${lvl} max deviation ${state.maxChordErr.toFixed(6)} >= 1e-4`);
}

test('Frozen static enemy tubes match real sim.stepPhysics trajectories exactly (< 1e-4 u)', () => {
  for (const lvl of [1, 2, 3]) verifyLevelTrajectoryInvariance(lvl);
});

test('F4 shortcut and #btn-st4d-debug button trigger toggleSt4dDebug', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  createDomMock();
  const btn = globalThis.document.getElementById('btn-st4d-debug');
  const badge = globalThis.document.getElementById('st4d-debug-pill');

  let toggled = 0;
  try {
    const g = createHeadlessGame({ seed: 0x99 });
    const overlay = createSt4dDebugOverlay({
      scene: g.scene,
      state: g.state,
      arenas: g.arenas,
      sceneryList: g.sceneryList,
    });
    const commandBus = createCommandBus();
    commandBus.handle(CMD.DEBUG_TOGGLE_ST4D, () => {
      toggled++;
      return overlay.toggle();
    });
    const uiShell = createUiShell({ commandBus, doc: globalThis.document });
    bindInputHandlers({
      state: g.state,
      kin: g.kin,
      keys: g.keys,
      renderer: { domElement: globalThis.document.createElement('canvas') },
      sound: { init() {}, toggleBgm: () => true, toggleMute: () => false, playUiClick() {} },
      sim: g.sim,
      photo: { togglePhotoMode() {}, stepKeyboardOrbit() {} },
      ui: uiShell,
      commandBus,
    });

    globalThis.window.dispatchEvent({ type: 'keydown', code: 'F4', preventDefault() {} });
    assert.equal(toggled, 1);
    assert.equal(badge.style.display, '');

    btn.dispatchEvent({ type: 'click' });
    assert.equal(toggled, 2);
    assert.equal(badge.style.display, 'none');
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test('Ship airframe OBB catches wingtip collision on oilrig legs and rewards 90deg knife-edge roll', () => {
  const g = createHeadlessGame({ seed: 0x77 });
  g.sim.startMission({ startLevel: 1 });
  g.sim.skipTransition();
  g.state.phaseInvulnTimer = 0;
  const rig = g.sceneryList.find((s) => s.kind === 'oilrig');
  assert.ok(rig);
  rig.currPos.set(0, 0, -rig.mesh.userData.legSpanZ);
  rig.mesh.visible = true;

  // Center at x=10.3 sits outside old point check (13.86 - 1.85 = 12.01),
  // while Arwing V2 right wingtip (10.3 + 2.75 = 13.05) overlaps slimmer upper leg [12.64, 15.08]
  g.kin.shipPos.set(10.3, 6.0, 0);
  g.kin.currAttitudeQuat.identity();
  g.kin.currRollQuat.identity();
  g.state.invulnTimer = 0;
  const shieldBefore = g.state.shield;
  g.sim.stepPhysics(FIXED_DT);
  assert.ok(g.state.shield < shieldBefore, 'expected wingtip clip on oilrig leg to deal damage');
  assert.equal(g.state.shipDamage.parts.wing_tip_r.detached, true, 'steel oilrig leg shears right wingtip');

  // Rolled 90deg knife-edge shrinks horizontal half-extent to 0.90u (max x = 11.20 < 12.34) -> clean pass
  g.sim.repairShipParts(2, 100);
  g.state.shield = 100;
  g.state.invulnTimer = 0;
  g.state.rollTimer = 0.25;
  g.kin.shipPos.set(10.3, 6.0, 0);
  g.kin.currRollQuat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
  const obb = createShipObb();
  updateShipObbFromQuats(obb, g.kin.shipPos, g.kin.currAttitudeQuat, g.kin.currRollQuat);
  assert.equal(obbIntersectsAabb(obb, rig.mesh.userData.legSpanX, 6.1, 0, 1.52, 6.1, 1.52), false);

  // Swept sub-step collision on actual swept right wingtip (z ≈ +1.27) + live overlay overlap detection
  g.state.shield = 100;
  g.state.invulnTimer = 0;
  g.state.terrainInvulnTimer = 0;
  g.state.rollTimer = 0;
  g.kin.currRollQuat.identity();
  rig.currPos.set(0, 0, -rig.mesh.userData.legSpanZ - 0.35);
  g.kin.shipPos.set(10.8, 6.0, 0);
  g.sim.savePrevState();
  g.kin.shipVel.set(-55, 0, 0);
  g.sim.stepPhysics(FIXED_DT);
  assert.ok(g.state.shield < 100, 'expected swept sub-step to catch diagonal leg graze on right wingtip');

  // Re-attach sheared wingtip before checking empty air & live overlay overlap on intact airframe
  g.sim.repairShipParts(2, 100);

  // Empty air in front of right wing (x=+3.0, z=-3.2 relative to ship) must NOT trigger phantom hit
  g.state.shield = 100;
  g.state.invulnTimer = 0;
  g.state.terrainInvulnTimer = 0;
  g.kin.shipPos.set(10.3, 6.0, 0);
  g.kin.shipVel.set(0, 0, 0);
  rig.currPos.set(0, 0, -rig.mesh.userData.legSpanZ - 4.7);
  g.sim.savePrevState();
  g.sim.stepPhysics(FIXED_DT);
  assert.equal(g.state.shield, 100, 'empty air in front of swept delta wing must not collide');

  const overlay = createSt4dDebugOverlay({
    scene: g.scene,
    state: g.state,
    kin: g.kin,
    physicsEngine: g.sim.physicsEngine,
    arenas: g.arenas,
    sceneryList: g.sceneryList,
  });
  overlay.setEnabled(true);
  g.state.damageFlashTimer = 0;
  g.state.invulnTimer = 0;
  rig.currPos.set(0, 0, -rig.mesh.userData.legSpanZ);
  rig.mesh.position.copy(rig.currPos);
  rig.mesh.visible = true;
  g.kin.shipPos.set(10.3, 6.0, 0);
  overlay.update();
  assert.equal(overlay.shipBoxMesh.material.color.getHex(), 0xff2e4c);

  // Terrain crash is NOT bypassed by barrel roll (rollTimer > 0) or laser invulnTimer (0.5s), and pushes ship outward
  g.state.shield = 100;
  g.state.invulnTimer = 0.5;
  g.state.terrainInvulnTimer = 0;
  g.state.rollTimer = 0.25;
  g.kin.currRollQuat.identity();
  g.kin.shipVel.set(0, 0, 0);
  g.kin.shipPos.set(11.2, 6.0, 0);
  rig.currPos.set(0, 0, -rig.mesh.userData.legSpanZ);
  g.sim.savePrevState();
  g.sim.stepPhysics(FIXED_DT);
  assert.ok(g.state.shield < 100, 'solid obstacle impact must deal damage even while rolling or laser-invuln');
  assert.ok(g.kin.shipVel.x < -10, 'solid pillar impact must rebound ship velocity outward');
});
