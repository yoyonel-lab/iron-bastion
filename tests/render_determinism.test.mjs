import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { FIXED_DT } from '../src/core/math.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { createReplayPlayer } from '../src/core/replay.js';
import { applyInterpolatedTransforms, restoreBossIngressVisuals } from '../src/graphics/GraphicEngine.js';
import { createDebugApi } from '../src/app/debugApi.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPLAY_DIR = path.resolve(HERE, '..', 'replays');
const ADVERSARIAL_ALPHAS = [0.37, 0.73, 1.0];
const PRIME_RENDER_STRIDE = 13;

function getActiveBoss(g) {
  if (g.state.level === 3) return g.boaBoss;
  return g.state.level === 2 ? g.canyonBoss : g.boss;
}

function snapshotOutcome(g) {
  const activeBoss = getActiveBoss(g);
  return {
    score: g.state.score,
    shield: Math.round(g.state.shield),
    fsm: g.state.fsm.current,
    shipPos: [g.kin.shipPos.x, g.kin.shipPos.y, g.kin.shipPos.z],
    bossCoreHp: activeBoss?.coreHp ?? 0,
    ...g.state.runStats,
  };
}

function shouldRenderAdversarialTick(tick, fsmState) {
  return (
    tick % PRIME_RENDER_STRIDE === 0 ||
    fsmState === GAME_STATE.BOSS_APPROACH ||
    fsmState === GAME_STATE.BOSS_REVEAL
  );
}

function runSectorReplay(replayData, { interleaveRender = false } = {}) {
  const g = createHeadlessGame({ seed: replayData.seed });
  g.sim.startMission({ startLevel: replayData.startLevel });
  g.state.autoFire = false;
  const player = createReplayPlayer(replayData);
  const orbitControls = { update() {} };

  let renderCalls = 0;
  let bossTransformPerturbations = 0;

  for (let tick = 0; tick < replayData.totalTicks; tick++) {
    if (interleaveRender) {
      restoreBossIngressVisuals(g.boss, g.canyonBoss, g.boaBoss);
    }
    if (tick > 0) g.scene.updateMatrixWorld(true);
    player.applyTick(g.keys, g.state, g.sim);
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);

    if (interleaveRender && shouldRenderAdversarialTick(tick, g.state.fsm.current)) {
      const alpha = ADVERSARIAL_ALPHAS[renderCalls % ADVERSARIAL_ALPHAS.length];
      const activeBoss = getActiveBoss(g);
      const beforeY = activeBoss.root.position.y;
      const beforeZ = activeBoss.root.position.z;

      applyInterpolatedTransforms({
        alpha,
        liveTime: (tick + alpha) * FIXED_DT,
        state: g.state,
        kin: g.kin,
        arwing: g.arwing,
        boss: g.boss,
        canyonBoss: g.canyonBoss,
        boaBoss: g.boaBoss,
        camera: g.camera,
        orbitControls,
        sceneryList: g.sceneryList,
        canyonSceneryList: g.canyonSceneryList,
        jungleSceneryList: g.jungleSceneryList,
        speedLines: g.speedLines,
        arenas: g.arenas,
      });
      renderCalls++;

      if (
        Math.abs(activeBoss.root.position.y - beforeY) > 1e-4 ||
        Math.abs(activeBoss.root.position.z - beforeZ) > 1e-4
      ) {
        bossTransformPerturbations++;
      }
    }
  }

  return {
    outcome: snapshotOutcome(g),
    renderCalls,
    bossTransformPerturbations,
  };
}

test('restoreBossIngressVisuals restores S1/S2 anchored fractional alpha interpolation to exact physics currRootZ', () => {
  const b1 = { root: new THREE.Group(), prevRootZ: -120, currRootZ: -116 };
  b1.root.position.set(0, 0, -116);
  b1.root.visible = true;
  b1.root.position.z = -118.52;
  b1.root.userData._anchoredInterpApplied = true;

  restoreBossIngressVisuals(b1, null, null);
  assert.equal(b1.root.position.z, -116);
  assert.equal(b1.root.userData._anchoredInterpApplied, false);
});

test('debugApi.stepPhysics restores render-only boss ingress visuals before stepping physics', () => {
  const b1 = { root: new THREE.Group(), prevRootZ: -120, currRootZ: -116 };
  b1.root.position.set(0, 0, -118.52);
  b1.root.visible = true;
  b1.root.userData._anchoredInterpApplied = true;

  let zSeenByPhysics = null;
  const api = createDebugApi({
    state: {},
    kin: {},
    arwing: {},
    boss: b1,
    canyonBoss: null,
    boaBoss: null,
    arenas: { allEnemySlots: [], getStats: () => ({}) },
    sceneryList: [],
    canyonSceneryList: [],
    jungleSceneryList: [],
    camera: {},
    orbitControls: {},
    settings: {},
    postfx: {},
    renderer: { info: { render: { calls: 0 }, memory: { geometries: 0, textures: 0 } } },
    sound: {},
    touch: {},
    gamepad: {},
    haptics: {},
    sim: {
      stepPhysics: () => {
        zSeenByPhysics = b1.root.position.z;
      },
    },
    photo: {},
    uiPanelRef: {},
    getLoopRef: () => ({}),
  });
  api.stepPhysics(FIXED_DT);
  assert.equal(zSeenByPhysics, -116);
  assert.equal(b1.root.userData._anchoredInterpApplied, false);
});

test('Render-Cadence Invariance Lock: S1/S2/S3 replays stay bit-for-bit identical under adversarial fractional alpha rendering', () => {
  const files = ['sector1.replay.json', 'sector2.replay.json', 'sector3.replay.json'];
  for (const file of files) {
    const data = JSON.parse(readFileSync(path.join(REPLAY_DIR, file), 'utf8'));
    const pureHeadless = runSectorReplay(data, { interleaveRender: false });
    const adversarialRender = runSectorReplay(data, { interleaveRender: true });

    assert.ok(
      adversarialRender.bossTransformPerturbations > 0,
      `${file}: adversarial render pass must actually exercise non-zero boss visual offsets`
    );
    assert.deepEqual(
      adversarialRender.outcome,
      pureHeadless.outcome,
      `${file}: render-interleaved run diverged from pure 60Hz headless simulation`
    );
  }
});
