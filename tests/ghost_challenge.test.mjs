import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  LIVE_FLAG,
  parseChallengeReplayParam,
  parseCloudReplayParam,
  quantizeAxis,
} from '../src/core/replayFormat.js';
import { RENDER_ORDER } from '../src/entities/arwingGeometry.js';
import {
  buildChallengeUrl,
  createGhostChallengeController,
  extractGhostTrack,
} from '../src/app/ghostChallenge.js';
import { createDomMock } from './helpers/mocks.mjs';

function makeSyntheticReplay(totalTicks = 300, finalScore = 12000) {
  const sx = new Int16Array(totalTicks);
  const sy = new Int16Array(totalTicks);
  const boost = new Uint8Array(totalTicks);
  const brake = new Uint8Array(totalTicks);
  const flags = new Uint16Array(totalTicks);
  for (let i = 0; i < totalTicks; i++) {
    sx[i] = quantizeAxis(Math.sin(i * 0.04));
    sy[i] = quantizeAxis(Math.cos(i * 0.03) * 0.6);
    if (i === 40) flags[i] = LIVE_FLAG.ROLL_R;
    if (i >= 100 && i < 140) flags[i] = LIVE_FLAG.BANK_L;
  }
  return {
    format: 'IBR2',
    startLevel: 2,
    totalTicks,
    sx,
    sy,
    boost,
    brake,
    flags,
    meta: {
      finalScore,
      sectorCheckpoints: [{ tick: 150, score: 5000 }],
    },
  };
}

test('parseChallengeReplayParam is strictly disjoint from parseCloudReplayParam', () => {
  const validHex = '0123456789abcdef';
  const validHex32 = '0123456789abcdef0123456789abcdef';
  assert.equal(parseChallengeReplayParam(validHex), validHex);
  assert.equal(parseChallengeReplayParam(validHex32.toUpperCase()), validHex32);
  assert.equal(parseCloudReplayParam(validHex), null);

  assert.equal(parseCloudReplayParam(`cloud:${validHex}`), validHex);
  assert.equal(parseChallengeReplayParam(`cloud:${validHex}`), null);

  assert.equal(parseChallengeReplayParam('last'), null);
  assert.equal(parseChallengeReplayParam('replays/campaign.ibr2'), null);
  assert.equal(parseChallengeReplayParam('short123'), null);
  assert.equal(parseChallengeReplayParam(null), null);
});

test('extractGhostTrack is deterministic, respects corridor bounds, and runs under budget for 15k ticks', () => {
  const repA = makeSyntheticReplay(600, 18000);
  const t1 = extractGhostTrack(repA);
  const t2 = extractGhostTrack(repA);
  assert.equal(t1.totalTicks, 600);
  assert.equal(t1.startLevel, 2);
  assert.equal(t1.finalScore, 18000);
  assert.deepEqual(t1.samples, t2.samples);
  assert.deepEqual(t1.scoreCurve, t2.scoreCurve);
  assert.ok(t1.scoreCurve[150] >= 4999 && t1.scoreCurve[150] <= 5001);
  assert.equal(Math.round(t1.scoreCurve[599]), 18000);

  // Verify corridor bounds
  for (let i = 0; i < 600; i++) {
    const x = t1.samples[i * 4];
    const y = t1.samples[i * 4 + 1];
    assert.ok(x >= -26 && x <= 26, `x out of bounds: ${x}`);
    assert.ok(y >= 2.2 && y <= 20.5, `y out of bounds: ${y}`);
  }

  // Performance check for 15,000 ticks
  const big = makeSyntheticReplay(15000, 90000);
  const t0 = performance.now();
  const trackBig = extractGhostTrack(big);
  const elapsedMs = performance.now() - t0;
  assert.equal(trackBig.totalTicks, 15000);
  assert.ok(elapsedMs < 250, `extractGhostTrack took too long: ${elapsedMs.toFixed(1)} ms`);
});

test('createGhostChallengeController manages 3D mesh lifecycle, HUD delta badge, dispose, and 0 ULP non-interference', () => {
  createDomMock();
  const badge = document.getElementById('hud-ghost-badge');
  const scene = new THREE.Scene();
  const state = { score: 0, rng: 123456, level: 2 };
  const ctrl = createGhostChallengeController({ scene, state, doc: document });

  const rep = makeSyntheticReplay(300, 10000);
  const info = ctrl.start(rep, { replayId: '0123456789abcdef' });
  assert.equal(info.active, true);
  assert.equal(info.startLevel, 2);
  assert.equal(ctrl.isActive(), true);
  assert.equal(scene.children.length, 1);

  // Ahead state
  ctrl.update(2.5, 6500, 14);
  const ghostMesh = ctrl.getMesh();
  assert.equal(ghostMesh.children.length, 3, 'expected exactly 3 draw calls (depth + hull + merged plumes)');
  const depthMesh = ghostMesh.children.find((c) => c.name === 'ghost-arwing-depth');
  assert.ok(depthMesh, 'expected depth pre-pass mesh to prevent internal hologram self-overdraw');
  assert.equal(depthMesh.material.colorWrite, false);
  assert.equal(depthMesh.material.depthWrite, true);
  assert.equal(depthMesh.renderOrder, RENDER_ORDER.GHOST_DEPTH);
  const hullMesh = ghostMesh.children.find((c) => c.name === 'ghost-arwing-hull');
  const hullVerts = hullMesh?.geometry?.attributes?.position?.count ?? 0;
  const hullTris = hullVerts / 3;
  assert.ok(
    hullMesh && hullTris >= 1400 && hullTris <= 2400,
    `expected lean outer-silhouette Arwing Mk-IV LOD in [1400, 2400] tris, got ${hullTris}`
  );
  assert.equal(hullMesh.geometry.index, null, 'expected non-indexed ghost hull geometry');
  assert.equal(hullMesh.geometry.attributes.uv, undefined, 'expected uv stripped on ghost hull');
  assert.equal(hullMesh.geometry.attributes.aPartId, undefined, 'expected aPartId stripped on ghost hull');
  assert.ok(hullMesh.material instanceof THREE.ShaderMaterial, 'expected ShaderMaterial on ghost hull');
  assert.equal(hullMesh.renderOrder, RENDER_ORDER.GHOST_HULL);
  const plumeMesh = ghostMesh.children.find((c) => c.name === 'ghost-arwing-plumes');
  assert.ok(plumeMesh, 'expected single merged ghost-arwing-plumes mesh');
  assert.equal(plumeMesh.renderOrder, RENDER_ORDER.GHOST_PLUME);
  assert.equal(plumeMesh.material.blending, THREE.AdditiveBlending);
  assert.equal(plumeMesh.material.depthWrite, false);
  assert.equal(hullMesh.material.uniforms.uTime.value, 2.5);
  assert.equal(ctrl.getShaderTime(), 2.5);
  ghostMesh.traverse((o) => {
    if (o.geometry) {
      assert.notEqual(o.geometry.type, 'SphereGeometry');
      assert.notEqual(o.geometry.type, 'BoxGeometry');
      assert.notEqual(o.geometry.type, 'ConeGeometry');
    }
  });
  assert.equal(badge.classList.contains('is-hidden'), false);
  assert.equal(badge.classList.contains('is-ahead'), true);
  assert.equal(badge.classList.contains('is-behind'), false);
  assert.ok(badge.textContent.startsWith('GHOST +'));
  assert.equal(ctrl.getMesh().position.z, -3.5);
  assert.ok(ctrl.getMesh().position.y >= 16.2);

  // Paused / render-on-demand early-out skips redundant position/badge writes
  const prevPosSet = ghostMesh.position.set.bind(ghostMesh.position);
  let posWrites = 0;
  ghostMesh.position.set = (...args) => {
    posWrites++;
    return prevPosSet(...args);
  };
  ctrl.update(2.5, 6500, 14);
  assert.equal(posWrites, 0, 'expected paused update with identical args to early-out');
  ghostMesh.position.set = prevPosSet;

  // Behind state
  ctrl.update(2.5, 1000, 0);
  assert.equal(badge.classList.contains('is-behind'), true);
  assert.equal(badge.classList.contains('is-ahead'), false);
  assert.ok(badge.textContent.startsWith('GHOST -'));

  // 0 ULP: ghost NEVER mutates simulation state
  assert.equal(state.score, 0);
  assert.equal(state.rng, 123456);

  const summary = ctrl.getSummary(12500);
  assert.equal(summary.beaten, true);
  assert.equal(summary.delta, 2500);
  assert.equal(summary.replayId, '0123456789abcdef');

  // Dispose on stop (both unique geometries and unique materials)
  const mesh = ctrl.getMesh();
  const seenGeos = new Set();
  const seenMats = new Set();
  let disposedGeoCount = 0;
  let disposedMatCount = 0;
  mesh.traverse((o) => {
    if (o.geometry && !seenGeos.has(o.geometry)) {
      seenGeos.add(o.geometry);
      const orig = o.geometry.dispose.bind(o.geometry);
      o.geometry.dispose = () => {
        disposedGeoCount++;
        orig();
      };
    }
    if (o.material && !seenMats.has(o.material)) {
      seenMats.add(o.material);
      const orig = o.material.dispose.bind(o.material);
      o.material.dispose = () => {
        disposedMatCount++;
        orig();
      };
    }
  });
  ctrl.stop();
  assert.equal(ctrl.isActive(), false);
  assert.equal(scene.children.length, 0);
  assert.equal(disposedGeoCount, 2);
  assert.equal(disposedMatCount, 3);
  assert.equal(badge.classList.contains('is-hidden'), true);
});

test('buildChallengeUrl produces shareable ?replay=<hex> or local fallback URL', () => {
  const loc = { origin: 'https://example.test', pathname: '/iron-bastion/' };
  assert.equal(
    buildChallengeUrl('0123456789abcdef', loc),
    'https://example.test/iron-bastion/?replay=0123456789abcdef'
  );
  assert.equal(buildChallengeUrl('last', loc), 'https://example.test/iron-bastion/?replay=last&mode=ghost');
  assert.equal(buildChallengeUrl(null, loc), 'https://example.test/iron-bastion/?replay=last&mode=ghost');
});

test('extractGhostTrack bank sign matches cameraRig.js (+bank on BANK_L, -bank on BANK_R)', () => {
  const totalTicks = 30;
  const zeros = new Int16Array(totalTicks);
  const u8 = new Uint8Array(totalTicks);
  const flagsL = new Uint16Array(totalTicks).fill(LIVE_FLAG.BANK_L);
  const flagsR = new Uint16Array(totalTicks).fill(LIVE_FLAG.BANK_R);
  const trackL = extractGhostTrack({ totalTicks, sx: zeros, sy: zeros, boost: u8, brake: u8, flags: flagsL });
  const trackR = extractGhostTrack({ totalTicks, sx: zeros, sy: zeros, boost: u8, brake: u8, flags: flagsR });
  const bankL = trackL.samples[(totalTicks - 1) * 4 + 2];
  const bankR = trackR.samples[(totalTicks - 1) * 4 + 2];
  assert.ok(bankL > 0.5, `BANK_L should bank positive like cameraRig.js, got ${bankL}`);
  assert.ok(bankR < -0.5, `BANK_R should bank negative like cameraRig.js, got ${bankR}`);
});

test('extractGhostTrack & controller cover checkpoints, cushions, rolls, empty tracks, and restart edge branches', () => {
  // 1. Empty replay track (totalTicks = 0)
  const empty = extractGhostTrack({
    totalTicks: 0,
    sx: new Int16Array(0),
    sy: new Int16Array(0),
    flags: new Uint16Array(0),
  });
  assert.equal(empty.totalTicks, 0);
  assert.equal(empty.finalScore, 0);

  // 2. Full bounds cushion + ROLL_L / ROLL_R + checkpoints (valid + corrupt + unsorted + non-monotonic)
  const n = 120;
  const sx = new Int16Array(n);
  const sy = new Int16Array(n);
  const boost = new Uint8Array(n);
  const brake = new Uint8Array(n);
  const flags = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    sx[i] = i < 60 ? 32767 : -32767;
    sy[i] = i < 60 ? 32767 : -32767;
    if (i === 5) flags[i] = LIVE_FLAG.ROLL_L | LIVE_FLAG.BANK_R;
    if (i === 65) flags[i] = LIVE_FLAG.ROLL_R | LIVE_FLAG.BANK_L;
  }
  const track = extractGhostTrack({
    totalTicks: n,
    startLevel: 1,
    sx,
    sy,
    boost,
    brake,
    flags,
    meta: {
      finalScore: 5000,
      sectorCheckpoints: { 2: 'not-valid-base64!!!', 3: '' },
    },
  });
  assert.equal(track.totalTicks, n);
  assert.equal(track.finalScore, 5000);
  assert.ok(track.scoreCurve[0] >= 0 && track.scoreCurve[n - 1] === 5000);

  // 3. Inactive controller calls, null scene/doc, negative/overflow simTime, restart while active
  const headlessCtrl = createGhostChallengeController({ scene: null, state: null, doc: null });
  assert.equal(headlessCtrl.isActive(), false);
  assert.equal(headlessCtrl.getSummary(100).active, false);
  headlessCtrl.update(1.0, 500, 0);
  headlessCtrl.stop();

  const scene = new THREE.Scene();
  const ctrl = createGhostChallengeController({ scene, state: { score: 0 }, doc: null });
  ctrl.start({ totalTicks: n, startLevel: 1, sx, sy, boost, brake, flags, meta: { finalScore: 5000 } });
  ctrl.update(-1, 0, 0);
  ctrl.update(999, 6000, 2);
  assert.equal(ctrl.getSummary(6000).beaten, true);
  // Restart while already active disposes old mesh cleanly
  ctrl.start({ totalTicks: 0, sx: new Int16Array(0), sy: new Int16Array(0), flags: new Uint16Array(0) });
  ctrl.update(1, 0, 0);
  ctrl.stop();
  assert.equal(scene.children.length, 0);
});

test('10 consecutive ghost start()/stop() retry cycles keep scene.children stable and dispose cleanly', () => {
  const scene = new THREE.Scene();
  const ctrl = createGhostChallengeController({ scene, state: { score: 0 }, doc: null });
  const rep = makeSyntheticReplay(120, 6000);
  let disposedTotal = 0;

  for (let i = 0; i < 10; i++) {
    ctrl.start(rep, { replayId: `cycle_${i}` });
    assert.equal(scene.children.length, 1, `cycle ${i}: expected exactly 1 ghost mesh`);
    const mesh = ctrl.getMesh();
    mesh.traverse((o) => {
      if (o.geometry) {
        const orig = o.geometry.dispose.bind(o.geometry);
        o.geometry.dispose = () => {
          disposedTotal++;
          orig();
        };
      }
    });
    ctrl.update(0.5, 1000, 1);
    ctrl.stop();
    assert.equal(scene.children.length, 0, `cycle ${i}: mesh leaked after stop()`);
  }
  assert.ok(disposedTotal >= 10, `expected >= 10 disposed geometries across 10 cycles, got ${disposedTotal}`);
});

test('corrupt ?replay=last base64 falls back to notice + start menu with 0 leaked mesh', async () => {
  const { launchReplayModeImpl } = await import('../src/app/replaySession.js');
  const { LAST_REPLAY_STORAGE_KEY } = await import('../src/core/storageKeys.js');
  const prevStorage = globalThis.localStorage;
  const scene = new THREE.Scene();
  const notices = [];
  let startMenuRevealed = 0;
  let loopStarted = 0;
  globalThis.localStorage = {
    getItem: (k) => (k === LAST_REPLAY_STORAGE_KEY ? '%%%CORRUPT_BASE64%%%' : null),
    setItem: () => {},
    removeItem: () => {},
  };
  try {
    const b = {
      splash: { dismissImmediate: () => {}, revealStartMenu: () => startMenuRevealed++ },
      refs: {
        ghostChallenge: null,
        uiShell: { showReplayNotice: (m) => notices.push(m) },
        loop: { start: () => loopStarted++ },
      },
      gfx: { scene },
      state: { score: 0 },
      urlParams: new URLSearchParams('replay=last&mode=ghost'),
      exposeDebugApi: async () => {},
      audio: { ensureAllScores: async () => {} },
      sim: { startMission: () => assert.fail('must not start mission on corrupt ghost payload') },
    };
    await launchReplayModeImpl(b, 'last', false, { ghostChallengeEnabled: true });
    assert.equal(scene.children.length, 0);
    assert.equal(notices.length, 1);
    assert.equal(startMenuRevealed, 1);
    assert.equal(loopStarted, 1);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('launchReplayModeImpl gates Ghost URL entrypoints off when GHOST_CHALLENGE_ENABLED is false', async () => {
  const { launchReplayModeImpl } = await import('../src/app/replaySession.js');
  for (const [replayUrl, query] of [
    ['last', 'replay=last&mode=ghost'],
    ['0123456789abcdef', 'replay=0123456789abcdef'],
  ]) {
    const scene = new THREE.Scene();
    const notices = [];
    let startMenuRevealed = 0;
    let loopStarted = 0;
    const b = {
      splash: { dismissImmediate: () => {}, revealStartMenu: () => startMenuRevealed++ },
      refs: {
        ghostChallenge: null,
        uiShell: { showReplayNotice: (m) => notices.push(m) },
        loop: { start: () => loopStarted++ },
      },
      gfx: { scene },
      state: { score: 0 },
      urlParams: new URLSearchParams(query),
      exposeDebugApi: async () => {},
      audio: { ensureAllScores: async () => {} },
      sim: { startMission: () => assert.fail(`must not start mission for ${query}`) },
    };
    await launchReplayModeImpl(b, replayUrl, false, {});
    assert.deepEqual(notices, ['GHOST CHALLENGE DISABLED']);
    assert.equal(startMenuRevealed, 1);
    assert.equal(loopStarted, 1);
    assert.equal(scene.children.length, 0);
  }
});
