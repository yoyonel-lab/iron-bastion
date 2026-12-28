import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import {
  CINEMATIC_MARKER_EVENTS,
  CINEMATIC_SCRUB_LIGHT_MAX_BYTES,
  CINEMATIC_SCRUB_MAX_BYTES,
  validateCinematicDefinition,
  validateCinematicIndex,
  validateCinematicScrubPayload,
} from '../src/core/cinematicSchema.js';
import {
  applyCinematicMarkerToOutbox,
  clearAllCinematicOverrides,
  clearCinematicOverride,
  createCinematicEvalOut,
  evalCinematicMarkers,
  evaluateCinematicPose,
  getCinematicSequenceById,
  listCinematicSequenceIds,
  resolveCinematicSequence,
  setCinematicOverride,
} from '../src/core/cinematicPlayer.js';
import { compileStudioCinematics, compactSequence, formatJsKey } from '../scripts/compile_studio_cinematics.mjs';
import { FSM_DURATIONS, GAME_STATE, createFsmState, getStateCinematicMeta } from '../src/core/gameFsm.js';
import {
  BOSS_APPROACH_CAMERA_SPEC,
  CHASE_CAMERA_SPEC,
  DEATH_CAMERA_SPEC,
  GAME_OVER_CAMERA_SPEC,
  VICTORY_CAMERA_SPEC,
  computeDesiredCameraPose,
  createCameraTargetOut,
  getBossRevealProfile,
} from '../src/core/cameraSpecs.js';
import { createCameraDirector } from '../src/gameplay/cameraDirector.js';
import { createTransitionDirector } from '../src/gameplay/transitionDirector.js';
import { SIM_EVENT, createOutbox } from '../src/core/outbox.js';
import {
  STUDIO_ENTITY_IDS,
  STUDIO_ENTITY_SPECS,
  STUDIO_MSG_TYPE,
  STUDIO_ROLE,
} from '../src/core/studioContracts.js';
import { createStudioBridgeServer } from '../scripts/studio_bridge.mjs';
import { createStudioLiveBridge } from '../src/app/studioLiveBridge.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeValidSplineSeq(overrides = {}) {
  return {
    schemaVersion: 1,
    id: 'test_spline_seq',
    sector: 1,
    fsmState: 'BOSS_REVEAL',
    durationSec: 2.3,
    fps: 60,
    mode: 'SPLINE_KEYFRAMES',
    coordSpace: 'WORLD',
    safetyBounds: {
      minFloorClearance: 2.2,
      minShipClearance: 7.5,
      enforceFloor: true,
      enforceShip: true,
    },
    keyframes: [
      { t: 0.0, pos: [0, 10, 20], look: [0, 6, -40], focalMm: 24, rollRad: 0.0, interp: 'LINEAR' },
      { t: 1.15, pos: [12, 12, 10], look: [0, 10, -60], focalMm: 34, rollRad: 0.25, interp: 'LINEAR' },
      { t: 2.3, pos: [-8, 10, 18], look: [0, 8, -50], focalMm: 20, rollRad: -0.2, interp: 'LINEAR' },
    ],
    markers: [
      { t: 0.0, event: 'COMMS_PUSH', payload: { freq: 300, duration: 2.0, speaker: 'FOX', text: 'Go!' } },
      { t: 0.5, event: 'TIME_SCALE', payload: { value: 0.5 } },
      { t: 1.0, event: 'AUDIO_STINGER', payload: { name: 'approach' } },
      { t: 1.5, event: 'FOG_NEAR', payload: { value: 70 } },
    ],
    ...overrides,
  };
}

test('cinematicSchema validates valid definitions and rejects invalid / ADR-0018 violations', () => {
  const okRes = validateCinematicDefinition(makeValidSplineSeq());
  assert.equal(okRes.ok, true, okRes.errors.join(', '));

  // ADR-0018 dwell violation for BOSS_REVEAL (min 2.2s)
  const shortDwell = validateCinematicDefinition(makeValidSplineSeq({ durationSec: 1.0 }));
  assert.equal(shortDwell.ok, false);
  assert.ok(shortDwell.errors.includes('durationSec_below_adr0018_dwell'));

  // Disallowed marker event
  const badMarker = validateCinematicDefinition(
    makeValidSplineSeq({ markers: [{ t: 0.1, event: 'EXEC_SHELL', payload: {} }] })
  );
  assert.equal(badMarker.ok, false);
  assert.ok(badMarker.errors.some((e) => e.includes('markers[0].event')));
  assert.ok(CINEMATIC_MARKER_EVENTS.includes('COMMS_PUSH'));

  // Non-monotonic keyframes
  const nonMono = validateCinematicDefinition(
    makeValidSplineSeq({
      keyframes: [
        { t: 1.0, pos: [0, 10, 20], look: [0, 6, -40], focalMm: 24, rollRad: 0, interp: 'LINEAR' },
        { t: 0.5, pos: [0, 10, 20], look: [0, 6, -40], focalMm: 24, rollRad: 0, interp: 'LINEAR' },
      ],
    })
  );
  assert.equal(nonMono.ok, false);

  // Unsafe clearance bounds
  const badClearance = validateCinematicDefinition(
    makeValidSplineSeq({
      safetyBounds: { minFloorClearance: 0.5, minShipClearance: 2.0, enforceFloor: true, enforceShip: true },
    })
  );
  assert.equal(badClearance.ok, false);

  // Index validation
  const idxRaw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'assets/studio/cinematics/index.json'), 'utf8'));
  assert.equal(validateCinematicIndex(idxRaw).ok, true);
  assert.equal(validateCinematicIndex({ schemaVersion: 2, sequences: [] }).ok, false);

  // Scrub payload validation
  assert.equal(validateCinematicScrubPayload({ action: 'scrub', sector: 1, t: 0.5, frame: 30 }).ok, true);
  assert.equal(validateCinematicScrubPayload({ action: 'invalid' }).ok, false);
  assert.equal(validateCinematicScrubPayload({ action: 'scrub', sector: 4 }).ok, false);
  assert.equal(validateCinematicScrubPayload({ action: 'scrub', frame: 99999 }).ok, false);
  assert.equal(validateCinematicScrubPayload({ action: 'scrub', fps: 0 }).ok, false);
  assert.equal(validateCinematicScrubPayload({ action: 'patch', sequence: { bad: true } }).ok, false);
  assert.equal(validateCinematicScrubPayload({ action: 'patch', sequence: makeValidSplineSeq() }).ok, true);

  // Unknown keys stripped & pose.space validated
  const stripped = validateCinematicScrubPayload({
    action: 'scrub',
    sector: 1,
    t: 0.5,
    extraEvil: 'drop-me',
    pose: { pos: [1, 2, 3], space: 'three', bogusPoseKey: 42 },
  });
  assert.equal(stripped.ok, true);
  assert.equal('extraEvil' in stripped.value, false);
  assert.equal('bogusPoseKey' in stripped.value.pose, false);
  assert.equal(stripped.value.pose.space, 'three');
  assert.equal(
    validateCinematicScrubPayload({ action: 'scrub', pose: { pos: [1, 2, 3], space: 'world_bad' } }).ok,
    false
  );
  assert.equal(
    validateCinematicDefinition({
      ...makeValidSplineSeq(),
      safetyBounds: JSON.parse(
        '{"minFloorClearance":2.2,"minShipClearance":7.5,"enforceFloor":true,"enforceShip":true,"__proto__":{}}'
      ),
    }).ok,
    false
  );
});

test('compileStudioCinematics --check passes and builtins preserve SPRING_PROFILE defaults', () => {
  const res = compileStudioCinematics({ check: true });
  assert.equal(res.ok, true);
  assert.equal(res.count, 14);
  clearAllCinematicOverrides();
  const ids = listCinematicSequenceIds();
  assert.ok(ids.includes('s1_boss_reveal'));
  assert.ok(ids.includes('s1_boss_reveal_hero_spline'));
  assert.equal(resolveCinematicSequence(GAME_STATE.BOSS_REVEAL, 1).id, 's1_boss_reveal');
  assert.equal(resolveCinematicSequence(GAME_STATE.BOSS_REVEAL, 1).mode, 'SPRING_PROFILE');
  assert.equal(getStateCinematicMeta(GAME_STATE.BOSS_REVEAL, 1).durationSec, 2.3);
});

test('evaluateCinematicPose handles coord spaces, interpolation modes, safety bounds, and rollRadOverride', () => {
  const out = createCinematicEvalOut();
  const springSeq = getCinematicSequenceById('s1_boss_reveal');
  assert.equal(
    evaluateCinematicPose(springSeq, 0.5, { baseFloor: 0, shipPos: null, activeBoss: null }, out),
    false
  );

  // WORLD LINEAR
  const linSeq = makeValidSplineSeq();
  assert.equal(evaluateCinematicPose(linSeq, 0.575, { baseFloor: 0, shipPos: null, activeBoss: null }, out), true);
  assert.ok(Math.abs(out.camX - 6) < 1e-4);
  assert.ok(Math.abs(out.focal - 29) < 1e-4);
  assert.ok(Math.abs(out.rollRadOverride - 0.125) < 1e-4);

  // RELATIVE_SHIP + SMOOTHERSTEP
  const shipSeq = makeValidSplineSeq({
    coordSpace: 'RELATIVE_SHIP',
    keyframes: [
      { t: 0, pos: [0, 5, 10], look: [0, 0, -20], focalMm: 20, rollRad: 0, interp: 'SMOOTHERSTEP' },
      { t: 2.3, pos: [10, 5, 10], look: [0, 0, -20], focalMm: 30, rollRad: 0.4, interp: 'SMOOTHERSTEP' },
    ],
  });
  evaluateCinematicPose(shipSeq, 1.15, { baseFloor: 0, shipPos: { x: 4, y: 7, z: -3 }, activeBoss: null }, out);
  assert.ok(Math.abs(out.camX - 9) < 1e-4);
  assert.ok(Math.abs(out.camY - 12) < 1e-4);
  assert.ok(Math.abs(out.camZ - 7) < 1e-4);

  // RELATIVE_BOSS + CATMULL_ROM
  const bossSeq = getCinematicSequenceById('s1_boss_reveal_hero_spline');
  evaluateCinematicPose(
    bossSeq,
    0.75,
    { baseFloor: 2, shipPos: { x: 0, y: 6.5, z: 0 }, activeBoss: { currRootZ: -80 } },
    out
  );
  assert.ok(Math.abs(out.camX - 24) < 1e-4);
  assert.ok(Math.abs(out.camY - 14.5) < 1e-4);
  assert.ok(Math.abs(out.camZ - -22) < 1e-4);

  // Override in computeDesiredCameraPose enforces 2.2m floor & 7.5m ship clearance
  const unsafeSeq = makeValidSplineSeq({
    id: 'test_unsafe_cam',
    keyframes: [
      { t: 0, pos: [0, 0.1, 0], look: [0, 5, -20], focalMm: 24, rollRad: 0.35, interp: 'LINEAR' },
      { t: 2.3, pos: [0, 0.1, 0], look: [0, 5, -20], focalMm: 24, rollRad: 0.35, interp: 'LINEAR' },
    ],
  });
  setCinematicOverride(unsafeSeq, true);
  try {
    const st = { level: 1, plateauY: 0, fsm: createFsmState(GAME_STATE.BOSS_REVEAL) };
    st.fsm.stateTime = 0.5;
    const shipPos = new THREE.Vector3(0, 6.5, 0);
    const tgt = computeDesiredCameraPose({ state: st, shipPos, out: createCameraTargetOut() });
    assert.ok(tgt.camY >= 2.2 - 1e-6);
    const dist = Math.hypot(tgt.camX - shipPos.x, tgt.camY - shipPos.y, tgt.camZ - shipPos.z);
    assert.ok(dist >= 7.5 - 1e-4);
    assert.ok(Math.abs(tgt.rollRadOverride - 0.35) < 1e-6);

    // cameraDirector honors rollRadOverride
    const kin = {
      shipPos,
      bank: 0,
      camPos: new THREE.Vector3(0, 8.8, 13.5),
      camPrevPos: new THREE.Vector3(0, 8.8, 13.5),
      camVel: new THREE.Vector3(),
      lookPos: new THREE.Vector3(0, 7.4, -52),
      lookVel: new THREE.Vector3(),
      camQuat: new THREE.Quaternion(),
      camPrevQuat: new THREE.Quaternion(),
      camShake: new THREE.Vector3(),
      camPrevShake: new THREE.Vector3(),
      shipJolt: new THREE.Vector3(),
      camRoll: 0,
      camRollVel: 0,
      focal: 24,
      prevFocal: 24,
      focalVel: 0,
    };
    const dir = createCameraDirector({ state: st, kin });
    for (let i = 0; i < 60; i++) dir.stepCamera(1 / 60);
    assert.ok(kin.camRoll > 0.25, `expected rollRadOverride applied, got ${kin.camRoll}`);
  } finally {
    clearCinematicOverride('test_unsafe_cam');
  }
});

test('evalCinematicMarkers fires monotonically and applyCinematicMarkerToOutbox routes events', () => {
  const seq = makeValidSplineSeq();
  const state = { timeScale: 1.0 };
  const outbox = createOutbox(32);
  const fired = [];
  evalCinematicMarkers(seq, -1, 0.6, (m) => {
    fired.push(m.event);
    applyCinematicMarkerToOutbox(m, state, outbox);
  });
  assert.deepEqual(fired, ['COMMS_PUSH', 'TIME_SCALE']);
  assert.equal(state.timeScale, 0.5);
  const types = [];
  outbox.drain((s) => types.push(s.type));
  assert.deepEqual(types, [SIM_EVENT.COMMS_PUSH]);

  const fired2 = [];
  evalCinematicMarkers(seq, 0.6, 1.6, (m) => {
    fired2.push(m.event);
    applyCinematicMarkerToOutbox(m, state, outbox);
  });
  assert.deepEqual(fired2, ['AUDIO_STINGER', 'FOG_NEAR']);
  const types2 = [];
  outbox.drain((s) => types2.push(s.type));
  assert.deepEqual(types2, [SIM_EVENT.AUDIO_STINGER, SIM_EVENT.FOG_NEAR]);

  // All remaining event types route without error
  for (const ev of [
    'SECTOR_BANNER',
    'TRANSITION_VEIL',
    'EXPOSURE_PULSE',
    'DESATURATE',
    'AUDIO_CROSSFADE_BGM',
    'AUDIO_FANFARE',
    'AUDIO_WATER_SPLASH',
  ]) {
    applyCinematicMarkerToOutbox({ t: 0, event: ev, payload: {} }, state, outbox);
  }
  let drained = 0;
  outbox.drain(() => {
    drained += 1;
  });
  assert.equal(drained, 7);
});

test('compileStudioCinematics --check rejects tampered output and symlinks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-cine-compile-'));
  try {
    const cineDir = path.join(tmpDir, 'cinematics');
    fs.mkdirSync(cineDir, { recursive: true });
    const seq = makeValidSplineSeq({ id: 'tmp_spline_seq' });
    const index = {
      schemaVersion: 1,
      sequences: [
        {
          id: 'tmp_spline_seq',
          file: 'tmp_spline_seq.json',
          sector: 1,
          fsmState: 'BOSS_REVEAL',
          mode: 'SPLINE_KEYFRAMES',
          isDefault: false,
        },
      ],
    };
    fs.writeFileSync(path.join(cineDir, 'index.json'), JSON.stringify(index, null, 2));
    fs.writeFileSync(path.join(cineDir, 'tmp_spline_seq.json'), JSON.stringify(seq, null, 2));
    const outPath = path.join(tmpDir, 'out.js');
    compileStudioCinematics({ cineDir, outPath });
    assert.equal(compileStudioCinematics({ cineDir, outPath, check: true }).ok, true);

    // Tamper delimiter/whitespace ([12, 12, 10] -> [1212, 10] & extra space in string)
    const origSrc = fs.readFileSync(outPath, 'utf8');
    fs.writeFileSync(outPath, origSrc.replace('[12, 12, 10]', '[1212, 10]'));
    assert.throws(() => compileStudioCinematics({ cineDir, outPath, check: true }), /out of sync/);

    fs.writeFileSync(outPath, origSrc.replace("'Go!'", "'Go !'"));
    assert.throws(() => compileStudioCinematics({ cineDir, outPath, check: true }), /out of sync/);

    // Symlink rejected
    const outsidePath = path.join(tmpDir, 'outside.json');
    fs.writeFileSync(outsidePath, JSON.stringify(seq));
    const symPath = path.join(cineDir, 'tmp_spline_seq.json');
    fs.unlinkSync(symPath);
    fs.symlinkSync(outsidePath, symPath);
    assert.throws(() => compileStudioCinematics({ cineDir, outPath, check: true }), /symlink/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('safetyBounds enforceFloor/enforceShip flags and custom minFloorClearance work independently', () => {
  const floorOnlySeq = makeValidSplineSeq({
    id: 'test_floor_only',
    safetyBounds: { minFloorClearance: 5.0, minShipClearance: 7.5, enforceFloor: true, enforceShip: false },
    keyframes: [
      { t: 0, pos: [0, 1.0, 0], look: [0, 5, -20], focalMm: 24, rollRad: 0, interp: 'LINEAR' },
      { t: 2.3, pos: [0, 1.0, 0], look: [0, 5, -20], focalMm: 24, rollRad: 0, interp: 'LINEAR' },
    ],
  });
  setCinematicOverride(floorOnlySeq, true);
  try {
    const st = { level: 1, plateauY: 0, fsm: createFsmState(GAME_STATE.BOSS_REVEAL) };
    st.fsm.stateTime = 0.5;
    const shipPos = new THREE.Vector3(0, 6.5, 0);
    const tgt = computeDesiredCameraPose({ state: st, shipPos, out: createCameraTargetOut() });
    assert.equal(tgt.camY, 5.0);
    // enforceShip=false means camera stays at X=0, Z=0 (not pushed away from ship at (0, 6.5, 0))
    assert.equal(tgt.camX, 0);
    assert.equal(tgt.camZ, 0);
  } finally {
    clearCinematicOverride('test_floor_only');
  }
});

test('TIME_SCALE guards NaN/Infinity and clamps range; transitionDirector runs markers after stepper and handles rewind', () => {
  const state = { level: 1, timeScale: 1.0, plateauY: 0, worldSpeed: 40, bossRevealT: 0 };
  applyCinematicMarkerToOutbox({ event: 'TIME_SCALE', payload: { value: Number.NaN } }, state, null);
  assert.equal(state.timeScale, 1.0);
  applyCinematicMarkerToOutbox({ event: 'TIME_SCALE', payload: { value: Number.POSITIVE_INFINITY } }, state, null);
  assert.equal(state.timeScale, 1.0);
  applyCinematicMarkerToOutbox({ event: 'TIME_SCALE', payload: { value: 99 } }, state, null);
  assert.equal(state.timeScale, 4.0);
  applyCinematicMarkerToOutbox({ event: 'TIME_SCALE', payload: { value: 0.001 } }, state, null);
  assert.equal(state.timeScale, 0.05);

  // transitionDirector: spline marker FOG_NEAR overrides stepper's FOG_NEAR on same tick and re-fires on rewind
  const overrideSeq = makeValidSplineSeq({
    id: 'test_marker_order',
    markers: [{ t: 0.4, event: 'FOG_NEAR', payload: { value: 42 } }],
  });
  setCinematicOverride(overrideSeq, true);
  try {
    const outbox = createOutbox(32);
    const fsmState = createFsmState(GAME_STATE.BOSS_REVEAL);
    const fsm = {
      getState: () => fsmState.current,
      getStateTime: () => fsmState.stateTime,
      dispatch: () => {},
    };
    const kin = {
      shipPos: new THREE.Vector3(),
      shipVel: new THREE.Vector3(),
      pitch: 0,
      yaw: 0,
      bank: 0,
      rollAngle: 0,
      currAttitudeQuat: new THREE.Quaternion(),
      currRollQuat: new THREE.Quaternion(),
    };
    const dir = createTransitionDirector({ state, kin, fsm, outbox });
    dir.onEnterState(GAME_STATE.BOSS_REVEAL);
    fsmState.stateTime = 0.5;
    dir.update(1 / 60);
    const fogEvents = [];
    outbox.drain((s) => {
      if (s.type === SIM_EVENT.FOG_NEAR) fogEvents.push(s.a);
    });
    assert.equal(fogEvents[fogEvents.length - 1], 42, 'spline FOG_NEAR must run after stepper');

    // Rewind before marker and step forward again -> marker must re-fire
    fsmState.stateTime = 0.1;
    dir.update(1 / 60);
    outbox.drain(() => {});
    fsmState.stateTime = 0.5;
    dir.update(1 / 60);
    const fogAfterRewind = [];
    outbox.drain((s) => {
      if (s.type === SIM_EVENT.FOG_NEAR) fogAfterRewind.push(s.a);
    });
    assert.equal(fogAfterRewind[fogAfterRewind.length - 1], 42, 'spline marker must re-fire after rewind');
  } finally {
    clearCinematicOverride('test_marker_order');
  }

  // End-of-sequence t=2.3 EXPOSURE_PULSE marker must fire on the exact transition tick and win over stepper
  const endMarkerSeq = makeValidSplineSeq({
    id: 'test_end_marker_dispatch',
    markers: [{ t: 2.3, event: 'EXPOSURE_PULSE', payload: { value: 0.77 } }],
  });
  setCinematicOverride(endMarkerSeq, true);
  try {
    const outbox = createOutbox(32);
    const fsmState = createFsmState(GAME_STATE.BOSS_REVEAL);
    const dirRef = { current: null };
    const fsm = {
      getState: () => fsmState.current,
      getStateTime: () => fsmState.stateTime,
      dispatch: (ev) => {
        if (ev === 'BOSS_ARMED') {
          const prev = fsmState.current;
          fsmState.current = GAME_STATE.BOSS_COMBAT;
          fsmState.stateTime = 0;
          dirRef.current?.onExitState(prev, fsmState.current);
          dirRef.current?.onEnterState(fsmState.current);
        }
      },
    };
    const kin = {
      shipPos: new THREE.Vector3(),
      shipVel: new THREE.Vector3(),
      pitch: 0,
      yaw: 0,
      bank: 0,
      rollAngle: 0,
      currAttitudeQuat: new THREE.Quaternion(),
      currRollQuat: new THREE.Quaternion(),
    };
    dirRef.current = createTransitionDirector({ state, kin, fsm, outbox });
    dirRef.current.onEnterState(GAME_STATE.BOSS_REVEAL);
    fsmState.stateTime = 2.25;
    dirRef.current.update(1 / 60);
    outbox.drain(() => {});
    fsmState.stateTime = 2.3;
    dirRef.current.update(1 / 60);
    assert.equal(fsmState.current, GAME_STATE.BOSS_COMBAT);
    const exposures = [];
    outbox.drain((s) => {
      if (s.type === SIM_EVENT.EXPOSURE_PULSE) exposures.push(s.a);
    });
    assert.ok(exposures.includes(0.77), 't=2.3 marker must fire on transition tick');
    assert.equal(
      exposures[exposures.length - 1],
      0,
      'EXIT_HOOKS must reset exposure cleanly on BOSS_COMBAT entry'
    );
  } finally {
    clearCinematicOverride('test_end_marker_dispatch');
  }
});

test('studio_bridge enforces cinematic.scrub auth, role, size cap, rate limit, and relay', async () => {
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0, sessionToken: 'tok-c4' });
  const info = await srv.start();
  const wsUrl = `ws://127.0.0.1:${info.port}`;
  const waitForMsg = (peer, predicate, label, timeoutMs = 2000) => {
    const hit = peer.msgs.find(predicate);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        peer.listeners.delete(onMsg);
        reject(new Error(`Timed out waiting for ${label}`));
      }, timeoutMs);
      const onMsg = (msg) => {
        if (!predicate(msg)) return;
        clearTimeout(timer);
        peer.listeners.delete(onMsg);
        resolve(msg);
      };
      peer.listeners.add(onMsg);
    });
  };
  const openPeer = async (role, token = 'tok-c4') => {
    const ws = new WebSocket(wsUrl);
    const peer = { ws, msgs: [], listeners: new Set() };
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      peer.msgs.push(m);
      for (const fn of peer.listeners) fn(m);
    };
    const ackP = waitForMsg(peer, (m) => m.type === STUDIO_MSG_TYPE.ACK, `${role} hello ACK`);
    ws.send(JSON.stringify({ v: 1, type: STUDIO_MSG_TYPE.HELLO, role, ts: Date.now(), payload: { token } }));
    await ackP;
    return peer;
  };
  try {
    const game = await openPeer(STUDIO_ROLE.GAME);
    const blender = await openPeer(STUDIO_ROLE.BLENDER);

    // Role check blocks game
    const roleErrP = waitForMsg(
      game,
      (m) => m.type === STUDIO_MSG_TYPE.ERROR && m.payload?.reason === 'untrusted_role',
      'untrusted_role error'
    );
    game.ws.send(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.GAME,
        ts: Date.now(),
        payload: { action: 'scrub', sector: 1, t: 0.5 },
      })
    );
    await roleErrP;

    // Oversized non-patch scrub (> 8 KB) rejected
    const bigPad = 's'.repeat(CINEMATIC_SCRUB_LIGHT_MAX_BYTES + 256);
    const scrubTooLargeP = waitForMsg(
      blender,
      (m) => m.type === STUDIO_MSG_TYPE.ERROR && m.payload?.reason === 'cinematic_scrub_too_large',
      'non-patch scrub too large'
    );
    blender.ws.send(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.BLENDER,
        ts: Date.now(),
        id: 'scrub-big',
        payload: { action: 'scrub', sector: 1, t: 0.5, pad: bigPad },
      })
    );
    await scrubTooLargeP;

    // Oversized patch (> 128 KB) rejected
    const huge = 'x'.repeat(CINEMATIC_SCRUB_MAX_BYTES + 1024);
    const patchTooLargeP = waitForMsg(
      blender,
      (m) => m.type === STUDIO_MSG_TYPE.ERROR && m.payload?.reason === 'cinematic_scrub_too_large',
      'patch too large'
    );
    blender.ws.send(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.BLENDER,
        ts: Date.now(),
        id: 'patch-big',
        payload: { action: 'patch', pad: huge, sequence: makeValidSplineSeq() },
      })
    );
    await patchTooLargeP;

    // Valid scrub relayed to game with unsanitized extra keys stripped
    const relayP = waitForMsg(
      game,
      (m) => m.type === STUDIO_MSG_TYPE.CINEMATIC_SCRUB && m.id === 'scrub-1' && m.payload.t === 0.75,
      'scrub relay'
    );
    blender.ws.send(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.BLENDER,
        ts: Date.now(),
        id: 'scrub-1',
        payload: {
          action: 'scrub',
          sector: 1,
          fsmState: 'BOSS_REVEAL',
          t: 0.75,
          frame: 45,
          evilExtraKey: 'must-be-stripped',
        },
      })
    );
    const relayed = await relayP;
    assert.equal('evilExtraKey' in relayed.payload, false, 'bridge must strip unknown extra keys before relay');

    game.ws.close();
    blender.ws.close();
  } finally {
    await srv.stop();
  }
});

test('studioLiveBridge handles cinematic.scrub patch -> scrub -> reset and emits ACK', () => {
  const sent = [];
  let override = null;
  let seeked = null;
  let loaded = null;
  class FakeWs {
    constructor() {
      this.readyState = 1;
    }
    send(d) {
      sent.push(JSON.parse(d));
    }
    close() {}
  }
  const api = {
    state: { level: 1, fsm: { current: GAME_STATE.BOSS_REVEAL, stateTime: 0 } },
    getFsmState: () => GAME_STATE.BOSS_REVEAL,
    debugClock: {
      loadPreset: (id, opts) => {
        loaded = { id, opts };
      },
      seekToTick: (tick) => {
        seeked = tick;
      },
    },
    cinematics: {
      setCinematicOverride: (seq) => {
        override = seq;
      },
      clearAllCinematicOverrides: () => {
        override = null;
      },
    },
    getLoopRef: () => ({ requestPausedRender: () => {} }),
  };
  const bridge = createStudioLiveBridge({
    api,
    urlParams: new URLSearchParams('studio=1'),
    loc: { hostname: '127.0.0.1', protocol: 'http:' },
    WebSocketCtor: FakeWs,
  });
  assert.ok(bridge);

  const seq = makeValidSplineSeq();
  bridge.handleMessage(
    JSON.stringify({
      v: 1,
      type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
      role: STUDIO_ROLE.BLENDER,
      id: 'p1',
      payload: { action: 'patch', sequence: seq },
    })
  );
  assert.equal(override?.id, seq.id);
  assert.ok(sent.some((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'p1' && m.payload.mode === 'patch'));

  bridge.handleMessage(
    JSON.stringify({
      v: 1,
      type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
      role: STUDIO_ROLE.BLENDER,
      id: 's1',
      payload: { action: 'scrub', sector: 1, fsmState: 'BOSS_REVEAL', t: 1.0, frame: 60 },
    })
  );
  assert.equal(loaded?.id, 's1_boss_entry');
  assert.equal(api.state.fsm.stateTime, 1.0);

  bridge.handleMessage(
    JSON.stringify({
      v: 1,
      type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
      role: STUDIO_ROLE.BLENDER,
      id: 's2',
      payload: { action: 'scrub', sector: 1, fsmState: 'BOSS_REVEAL', t: 1.5, frame: 90 },
    })
  );
  assert.equal(seeked, 270); // 180 ticks BOSS_APPROACH + 90 ticks BOSS_REVEAL
  assert.equal(api.state.fsm.stateTime, 1.5);

  bridge.handleMessage(
    JSON.stringify({
      v: 1,
      type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
      role: STUDIO_ROLE.BLENDER,
      id: 'r1',
      payload: { action: 'reset' },
    })
  );
  assert.equal(override, null);
  assert.ok(sent.some((m) => m.type === STUDIO_MSG_TYPE.ACK && m.id === 'r1' && m.payload.mode === 'reset'));
  bridge.dispose();
});

test('studioLiveBridge handles ensureDebugClock rejection by replying ERROR', async () => {
  const sent = [];
  class FakeWs {
    constructor() {
      this.readyState = 1;
    }
    send(d) {
      sent.push(JSON.parse(d));
    }
    close() {}
  }
  const bridge = createStudioLiveBridge({
    api: {
      state: { level: 1, fsm: { current: GAME_STATE.BOSS_REVEAL, stateTime: 0 } },
      getFsmState: () => GAME_STATE.BOSS_REVEAL,
      ensureDebugClock: () => Promise.reject(new Error('clock boom')),
      getLoopRef: () => ({ requestPausedRender: () => {} }),
    },
    urlParams: new URLSearchParams('studio=1'),
    loc: { hostname: '127.0.0.1', protocol: 'http:' },
    WebSocketCtor: FakeWs,
  });
  bridge.handleMessage(
    JSON.stringify({
      v: 1,
      type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
      role: STUDIO_ROLE.BLENDER,
      id: 'err-clock',
      payload: { action: 'scrub', sector: 1, fsmState: 'BOSS_REVEAL', t: 0.5, frame: 30 },
    })
  );
  await new Promise((r) => setImmediate(r));
  assert.ok(
    sent.some(
      (m) =>
        m.type === STUDIO_MSG_TYPE.ERROR &&
        m.id === 'err-clock' &&
        m.payload?.code === 'cinematic_clock_unavailable'
    )
  );
  bridge.dispose();
});

test('jungle_wildlife is registered in STUDIO_ENTITY_SPECS and entity_registry.json (32 entities)', () => {
  assert.equal(STUDIO_ENTITY_IDS.length, 32);
  assert.ok(STUDIO_ENTITY_SPECS.jungle_wildlife);
  assert.equal(STUDIO_ENTITY_SPECS.jungle_wildlife.wildlifeSceneName, 's3-jungle-wildlife');
  const reg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'blender/iron_bastion_studio/entity_registry.json'), 'utf8')
  );
  assert.equal(Object.keys(reg.entities).length, 32);
  assert.equal(reg.entities.jungle_wildlife.label, '[Wildlife S3] Amazon Butterflies & Macaws');
});

test('cinematicSchema rejects invalid roots, keyframes, markers, actors, audio, index, and scrub fields', () => {
  // Invalid root / prototype pollution
  assert.equal(validateCinematicDefinition(null).ok, false);
  assert.equal(validateCinematicDefinition(JSON.parse('{"__proto__":{}}')).ok, false);
  assert.equal(
    validateCinematicDefinition(
      makeValidSplineSeq({
        schemaVersion: 99,
        id: 'BAD!',
        sector: 9,
        fsmState: 'NOPE',
        durationSec: -1,
        fps: 30,
        mode: 'UNKNOWN',
        coordSpace: 'MARS',
        safetyBounds: { minFloorClearance: 3, minShipClearance: 8, enforceFloor: 'yes', enforceShip: 1 },
      })
    ).ok,
    false
  );

  // Keyframes edge cases
  assert.equal(validateCinematicDefinition(makeValidSplineSeq({ keyframes: [{}] })).ok, false);
  assert.equal(
    validateCinematicDefinition(
      makeValidSplineSeq({
        keyframes: [JSON.parse('{"__proto__":{}}'), makeValidSplineSeq().keyframes[1]],
      })
    ).ok,
    false
  );
  const badKfRes = validateCinematicDefinition(
    makeValidSplineSeq({
      keyframes: [
        makeValidSplineSeq().keyframes[0],
        { t: Number.NaN, pos: [1, 2], look: [9999, 0, 0], focalMm: 99, rollRad: 2.5, interp: 'BEZIER' },
      ],
    })
  );
  assert.equal(badKfRes.ok, false);
  assert.ok(badKfRes.errors.includes('keyframes[1].t'));
  assert.ok(badKfRes.errors.includes('keyframes[1].pos'));
  assert.ok(badKfRes.errors.includes('keyframes[1].look'));
  assert.ok(badKfRes.errors.includes('keyframes[1].focalMm'));
  assert.ok(badKfRes.errors.includes('keyframes[1].rollRad'));
  assert.ok(badKfRes.errors.includes('keyframes[1].interp'));

  // Markers edge cases
  assert.equal(validateCinematicDefinition(makeValidSplineSeq({ markers: 'bad' })).ok, false);
  assert.equal(
    validateCinematicDefinition(
      makeValidSplineSeq({
        markers: [
          JSON.parse('{"__proto__":{}}'),
          { t: 1.5, event: 'COMMS_PUSH', payload: { text: 'a'.repeat(250), nested: {} } },
          { t: 0.5, event: 'COMMS_PUSH', payload: JSON.parse('{"__proto__":{}}') },
          { t: 99, event: 'SECTOR_BANNER', payload: 'not-obj' },
          { t: 0.2, event: 'TIME_SCALE' },
        ],
      })
    ).ok,
    false
  );

  // Actors edge cases
  assert.equal(validateCinematicDefinition(makeValidSplineSeq({ actors: 'bad' })).ok, false);
  assert.equal(
    validateCinematicDefinition(
      makeValidSplineSeq({
        actors: {
          'BAD-KEY': [],
          hero_ship: 'not-array',
          boss_core: [
            JSON.parse('{"__proto__":{}}'),
            { t: 0.5, pos: [0, 0, 0], rot: [0, 0, 0] },
            { t: 0.1, pos: [1, 2], rot: [100, 0, 0] },
          ],
        },
      })
    ).ok,
    false
  );

  // Audio edge cases
  assert.equal(validateCinematicDefinition(makeValidSplineSeq({ audio: 'bad' })).ok, false);
  assert.equal(
    validateCinematicDefinition(makeValidSplineSeq({ audio: { bgmTrack: 'bad track!', stingers: 'bad' } })).ok,
    false
  );
  assert.equal(
    validateCinematicDefinition(
      makeValidSplineSeq({ audio: { stingers: [{ t: -1, name: 'ok' }, JSON.parse('{"__proto__":{}}')] } })
    ).ok,
    false
  );

  // SPRING_PROFILE edge cases
  assert.equal(
    validateCinematicDefinition(makeValidSplineSeq({ mode: 'SPRING_PROFILE', springProfile: null })).ok,
    false
  );
  assert.equal(
    validateCinematicDefinition(
      makeValidSplineSeq({
        mode: 'SPRING_PROFILE',
        springProfile: JSON.parse('{"__proto__":{},"badObj":{},"okNum":1.5,"okStr":"x"}'),
      })
    ).ok,
    false
  );

  // Index edge cases
  assert.equal(validateCinematicIndex(null).ok, false);
  assert.equal(validateCinematicIndex(JSON.parse('{"__proto__":{}}')).ok, false);
  assert.equal(validateCinematicIndex({ schemaVersion: 1, sequences: [] }).ok, false);
  const badIdx = validateCinematicIndex({
    schemaVersion: 1,
    sequences: [
      JSON.parse('{"__proto__":{}}'),
      {
        id: 'dup_id',
        file: 'dup.json',
        sector: 1,
        fsmState: 'BOSS_REVEAL',
        mode: 'SPRING_PROFILE',
        isDefault: true,
      },
      { id: 'dup_id', file: '../bad.json', sector: 9, fsmState: 'BAD', mode: 'BAD', isDefault: 'yes' },
    ],
  });
  assert.equal(badIdx.ok, false);

  // Scrub payload edge cases
  assert.equal(validateCinematicScrubPayload(null).ok, false);
  assert.equal(validateCinematicScrubPayload(JSON.parse('{"__proto__":{}}')).ok, false);
  assert.equal(
    validateCinematicScrubPayload({ action: 'scrub', sequenceId: 'BAD!' }).error,
    'invalid_sequence_id'
  );
  assert.equal(validateCinematicScrubPayload({ action: 'scrub', fsmState: 'NOPE' }).error, 'invalid_fsm_state');
  assert.equal(validateCinematicScrubPayload({ action: 'scrub', t: 999 }).error, 'invalid_t');
  assert.equal(validateCinematicScrubPayload({ action: 'scrub', pose: null }).error, 'invalid_pose');
  assert.equal(
    validateCinematicScrubPayload({ action: 'scrub', markersPreview: 'yes' }).error,
    'invalid_markers_preview'
  );
  assert.equal(validateCinematicScrubPayload({ action: 'scrub', markersPreview: true }).ok, true);
  assert.equal(
    validateCinematicScrubPayload({ action: 'scrub', pose: { pos: [1, 2, 3], space: 'blender' } }).ok,
    true
  );
});

test('cinematicPlayer handles empty/boundary/fallback cases across overrides, origins, splines, and markers', () => {
  clearAllCinematicOverrides();
  try {
    assert.equal(setCinematicOverride(null), false);
    assert.equal(setCinematicOverride({ id: 123 }), false);
    assert.equal(
      setCinematicOverride({ id: 'custom_non_default', fsmState: 'BOSS_REVEAL', sector: 'x' }, false),
      true
    );
    assert.ok(listCinematicSequenceIds().includes('custom_non_default'));
    assert.equal(getCinematicSequenceById('does_not_exist'), null);
    assert.equal(resolveCinematicSequence(''), null);
    assert.equal(resolveCinematicSequence('NON_EXISTENT_STATE', 9), null);
    assert.equal(
      setCinematicOverride(
        makeValidSplineSeq({ id: 'global_override_seq', fsmState: 'BOSS_REVEAL', sector: undefined }),
        true
      ),
      true
    );
    assert.equal(resolveCinematicSequence(GAME_STATE.BOSS_REVEAL, 3)?.id, 'global_override_seq');
  } finally {
    clearAllCinematicOverrides();
  }

  const out = createCinematicEvalOut();
  assert.equal(evaluateCinematicPose(null, 0, {}, out), false);
  assert.equal(evaluateCinematicPose({ mode: 'SPLINE_KEYFRAMES', keyframes: [] }, 0, {}, out), false);

  // Duplicate timestamps (span === 0), missing interp & safetyBounds, boundary t & NaN t
  const edgeSeq = {
    mode: 'SPLINE_KEYFRAMES',
    coordSpace: 'RELATIVE_SHIP',
    keyframes: [
      { t: 1.0, pos: [0, 5, 10], look: [0, 0, -20], focalMm: 24, rollRad: 0 },
      { t: 1.0, pos: [2, 5, 10], look: [0, 0, -20], focalMm: 28, rollRad: 0.1 },
      { t: 2.0, pos: [4, 5, 10], look: [0, 0, -20], focalMm: 32, rollRad: 0.2 },
    ],
  };
  assert.equal(evaluateCinematicPose(edgeSeq, 0.0, { baseFloor: 3, shipPos: null }, out), true);
  assert.equal(out.camY, 8);
  assert.equal(out.enforceFloorClearance, true);
  assert.equal(out.enforceShipClearance, true);
  assert.equal(out.minFloorClearance, 2.2);
  assert.equal(out.minShipClearance, 7.5);
  assert.equal(evaluateCinematicPose(edgeSeq, 5.0, { shipPos: { x: 1, y: 2, z: 3 } }, out), true);
  assert.equal(evaluateCinematicPose(edgeSeq, Number.NaN, { shipPos: null }, out), false);
  assert.equal(evaluateCinematicPose(edgeSeq, Number.POSITIVE_INFINITY, { shipPos: null }, out), false);
  assert.equal(evaluateCinematicPose(edgeSeq, Number.NEGATIVE_INFINITY, { shipPos: null }, out), false);

  // RELATIVE_BOSS fallback variants (root.position.z, missing z, null boss)
  const bossEdge = { ...edgeSeq, coordSpace: 'RELATIVE_BOSS' };
  evaluateCinematicPose(bossEdge, 1.5, { activeBoss: { root: { position: { z: -90 } } } }, out);
  assert.ok(Math.abs(out.camZ - -80) < 1e-4);
  evaluateCinematicPose(bossEdge, 1.5, { activeBoss: {} }, out);
  assert.ok(Math.abs(out.camZ - -56) < 1e-4);
  evaluateCinematicPose(bossEdge, 1.5, { activeBoss: null }, out);
  assert.ok(Math.abs(out.camZ - -56) < 1e-4);

  // Marker edge cases: empty markers, rewind (prevT > currT), missing outbox, unknown event, explicit payloads
  assert.equal(
    evalCinematicMarkers(null, 0, 1, () => {}),
    0
  );
  assert.equal(
    evalCinematicMarkers({ markers: [] }, 0, 1, () => {}),
    0
  );
  assert.equal(evalCinematicMarkers(makeValidSplineSeq(), 0, 1, null), 0);
  assert.equal(
    evalCinematicMarkers(makeValidSplineSeq(), 1.5, 0.5, () => {}),
    0
  );

  const outbox = createOutbox(16);
  applyCinematicMarkerToOutbox({ event: 'TIME_SCALE', payload: { value: 1.5 } }, null, outbox);
  applyCinematicMarkerToOutbox({ event: 'COMMS_PUSH', payload: {} }, {}, null);
  applyCinematicMarkerToOutbox({ event: 'UNKNOWN_EVENT', payload: {} }, {}, outbox);
  applyCinematicMarkerToOutbox({ event: 'COMMS_PUSH', payload: {} }, {}, outbox);
  applyCinematicMarkerToOutbox(
    { event: 'SECTOR_BANNER', payload: { visible: false, eyebrow: 'E', title: 'T' } },
    {},
    outbox
  );
  applyCinematicMarkerToOutbox({ event: 'TRANSITION_VEIL', payload: { opacity: 0.5, color: '#000' } }, {}, outbox);
  applyCinematicMarkerToOutbox({ event: 'EXPOSURE_PULSE', payload: { value: 0.3 } }, {}, outbox);
  applyCinematicMarkerToOutbox({ event: 'DESATURATE', payload: { value: 0.4 } }, {}, outbox);
  applyCinematicMarkerToOutbox({ event: 'AUDIO_STINGER', payload: {} }, {}, outbox);
  applyCinematicMarkerToOutbox(
    { event: 'AUDIO_CROSSFADE_BGM', payload: { fadeSec: 1.2, track: 's2' } },
    {},
    outbox
  );
  applyCinematicMarkerToOutbox({ event: 'AUDIO_FANFARE', payload: { kind: 2 } }, {}, outbox);
  applyCinematicMarkerToOutbox(
    { event: 'AUDIO_WATER_SPLASH', payload: { pan: -0.5, variant: 3, intensity: 2 } },
    {},
    outbox
  );
  applyCinematicMarkerToOutbox({ event: 'FOG_NEAR', payload: {} }, {}, outbox);
  let count = 0;
  outbox.drain(() => {
    count += 1;
  });
  assert.equal(count, 10);
});

test('studioLiveBridge covers scrub guards, pose spaces, FSM states, async clock, and cinematicStudio boot', async () => {
  const sent = [];
  let closedWs = false;
  class FakeWs {
    constructor() {
      this.readyState = 1;
    }
    send(d) {
      sent.push(JSON.parse(d));
    }
    close() {
      closedWs = true;
      throw new Error('close boom');
    }
  }
  const makeVec = () => ({
    x: 0,
    y: 0,
    z: 0,
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
    },
    copy(v) {
      this.x = v.x;
      this.y = v.y;
      this.z = v.z;
    },
  });
  const cam = {
    position: makeVec(),
    up: makeVec(),
    quaternion: {
      x: 0,
      y: 0,
      z: 0,
      w: 1,
      copy(q) {
        Object.assign(this, { x: q.x, y: q.y, z: q.z, w: q.w });
      },
    },
    fov: 50,
    lookAt() {},
    updateProjectionMatrix() {},
  };
  const kin = {
    camPos: makeVec(),
    camPrevPos: makeVec(),
    camQuat: { copy() {} },
    camPrevQuat: { copy() {} },
    focal: 24,
    prevFocal: 24,
  };
  let sessionState = 'MENU';
  let launched = 0;
  let rendered = 0;
  let startedBoss = 0;
  const api = {
    camera: cam,
    kin,
    state: { level: 3, fsm: { current: GAME_STATE.CORRIDOR_PLAY, stateTime: 0 } },
    sessionFsm: {
      dispatch: (ev) => {
        if (ev === 'LAUNCH_MISSION') {
          launched += 1;
          sessionState = 'LIVE_PLAY';
        }
      },
    },
    getSessionState: () => sessionState,
    getFsmState: () => GAME_STATE.CORRIDOR_PLAY,
    startBossReveal: () => {
      startedBoss += 1;
    },
    renderCurrentFrame: () => {
      rendered += 1;
    },
    getLoopRef: () => ({
      renderCurrentFrame: () => {
        rendered += 1;
      },
      requestPausedRender: () => {},
    }),
  };

  // Boot with cinematicStudio=1 and no debugClock/ensureDebugClock -> falls back to startBossReveal
  const wsList = [];
  class CaptureWs extends FakeWs {
    constructor() {
      super();
      wsList.push(this);
    }
  }
  const bridge = createStudioLiveBridge({
    api,
    urlParams: new URLSearchParams('studio=1&cinematicStudio=1'),
    loc: { hostname: '127.0.0.1', protocol: 'http:' },
    WebSocketCtor: CaptureWs,
  });
  wsList[0].onopen();
  assert.equal(launched, 1);
  assert.equal(startedBoss, 1);
  assert.ok(rendered >= 1);

  // Untrusted role & invalid scrub payload
  bridge.handleMessage(
    JSON.stringify({
      v: 1,
      type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
      role: STUDIO_ROLE.GAME,
      id: 'bad-role',
      payload: { action: 'scrub' },
    })
  );
  assert.ok(sent.some((m) => m.id === 'bad-role' && m.payload?.code === 'cinematic_scrub_untrusted'));

  bridge.handleMessage(
    JSON.stringify({
      v: 1,
      type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
      role: STUDIO_ROLE.BLENDER,
      id: 'bad-pay',
      payload: { action: 'nope' },
    })
  );
  assert.ok(sent.some((m) => m.id === 'bad-pay' && m.payload?.code === 'invalid_action'));

  // Scrub with pose in blender & three spaces across FSM states + frame/t defaults
  for (const [id, payload] of [
    [
      'sc-s3',
      {
        action: 'scrub',
        fsmState: GAME_STATE.CORRIDOR_PLAY,
        pose: { pos: [1, 10, 5], target: [0, 5, -20], fovDeg: 45, focalMm: 30, rollRad: 0.1, space: 'blender' },
        markersPreview: true,
      },
    ],
    [
      'sc-s1',
      { action: 'scrub', sector: 1, fsmState: GAME_STATE.CORRIDOR_PLAY, frame: 120, markersPreview: false },
    ],
    [
      'sc-combat',
      {
        action: 'scrub',
        sector: 2,
        fsmState: GAME_STATE.BOSS_COMBAT,
        t: 0.5,
        pose: { pos: [2, 8, 12], target: [0, 6, -30], space: 'three' },
      },
    ],
    ['sc-defeat', { action: 'scrub', sector: 2, fsmState: GAME_STATE.BOSS_DEFEATED, t: 0.2 }],
  ]) {
    bridge.handleMessage(
      JSON.stringify({ v: 1, type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB, role: STUDIO_ROLE.BLENDER, id, payload })
    );
  }
  assert.equal(sent.find((m) => m.id === 'sc-s3')?.payload?.presetId, 's3_waterfall');
  assert.equal(sent.find((m) => m.id === 'sc-s1')?.payload?.presetId, 's1_corridor');
  assert.equal(sent.find((m) => m.id === 'sc-s1')?.payload?.t, 2);
  assert.equal(sent.find((m) => m.id === 'sc-combat')?.payload?.presetId, 's2_boss_entry');
  assert.equal(sent.find((m) => m.id === 'sc-defeat')?.payload?.presetId, 's2_boss_entry');
  assert.equal(cam.position.x, 2);
  assert.equal(cam.position.y, 8);
  assert.equal(cam.position.z, 12);
  assert.ok(Number.isFinite(kin.focal));

  // Dispose catches throwing ws.close()
  bridge.dispose();
  assert.equal(closedWs, true);

  // ensureDebugClock resolving path + cinematicStudio with debugClock.loadPreset
  const sent2 = [];
  let loadedPreset = null;
  let deferredClockResolve;
  const wsList2 = [];
  class CaptureWs2 {
    constructor() {
      this.readyState = 1;
      wsList2.push(this);
    }
    send(d) {
      sent2.push(JSON.parse(d));
    }
    close() {}
  }
  const origDoc = globalThis.document;
  globalThis.document = {
    getElementById: () => ({ classList: { add() {}, remove() {} } }),
  };
  let b2Session = 'MENU';
  const bridge2 = createStudioLiveBridge({
    api: {
      state: { level: 1, fsm: { current: GAME_STATE.BOSS_REVEAL, stateTime: 0 } },
      sessionFsm: {
        dispatch: () => {
          b2Session = 'LIVE_PLAY';
        },
      },
      getSessionState: () => b2Session,
      ensureDebugClock: () =>
        Promise.resolve({
          loadPreset: (id) => {
            loadedPreset = id;
          },
          seekToTick: () => {},
        }),
      getLoopRef: () => ({ requestPausedRender: () => {} }),
    },
    urlParams: new URLSearchParams('studio=1&cinematicStudio=1'),
    loc: { hostname: '127.0.0.1', protocol: 'http:' },
    WebSocketCtor: CaptureWs2,
  });
  try {
    wsList2[0].onopen();
    await new Promise((r) => setImmediate(r));
    assert.equal(loadedPreset, 's1_boss_entry');
    assert.equal(b2Session, 'LIVE_PLAY');
    b2Session = 'MENU';
    bridge2.handleMessage(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.BLENDER,
        id: 'async-ok',
        payload: {
          action: 'scrub',
          fsmState: GAME_STATE.BOSS_APPROACH,
          t: 0.25,
          pose: { pos: [0, 8, 12], target: [0, 6, -20], space: 'three' },
        },
      })
    );
    await new Promise((r) => setImmediate(r));
    assert.equal(b2Session, 'LIVE_PLAY');
    assert.ok(sent2.some((m) => m.id === 'async-ok' && m.type === STUDIO_MSG_TYPE.ACK));
  } finally {
    globalThis.document = origDoc;
    bridge2.dispose();
  }

  // cinematicStudio with rejecting ensureDebugClock + stale reset guard + fallback sector/fsmState + sync debugClock
  const warnOrig = console.warn;
  console.warn = () => {};
  const wsList3 = [];
  class CaptureWs3 {
    constructor() {
      this.readyState = 1;
      wsList3.push(this);
    }
    send() {}
    close() {}
  }
  try {
    const bridge3 = createStudioLiveBridge({
      api: {
        ensureDebugClock: () =>
          new Promise((resolve) => {
            deferredClockResolve = resolve;
          }),
      },
      urlParams: new URLSearchParams('studio=1&cinematicStudio=1'),
      loc: { hostname: '127.0.0.1', protocol: 'http:' },
      WebSocketCtor: CaptureWs3,
    });
    wsList3[0].onopen();
    bridge3.handleMessage(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.BLENDER,
        id: 'stale-scrub',
        payload: { action: 'scrub' },
      })
    );
    bridge3.handleMessage(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.BLENDER,
        id: 'cancel-reset',
        payload: { action: 'reset' },
      })
    );
    deferredClockResolve({ loadPreset() {}, seekToTick() {} });
    await new Promise((r) => setImmediate(r));
    wsList3[0].onmessage?.({});
    bridge3.dispose();

    const bridge4 = createStudioLiveBridge({
      api: { ensureDebugClock: () => Promise.reject(new Error('boot fail')) },
      urlParams: new URLSearchParams('studio=1&cinematicStudio=1'),
      loc: { hostname: '127.0.0.1', protocol: 'http:' },
      WebSocketCtor: CaptureWs3,
    });
    wsList3[1].onopen();
    await new Promise((r) => setImmediate(r));
    bridge4.dispose();

    let syncLoaded = null;
    const bridge5 = createStudioLiveBridge({
      api: {
        debugClock: {
          loadPreset: (id) => {
            syncLoaded = id;
          },
        },
      },
      urlParams: new URLSearchParams('studio=1&cinematicStudio=1'),
      loc: { hostname: '127.0.0.1', protocol: 'http:' },
      WebSocketCtor: CaptureWs3,
    });
    wsList3[2].onopen();
    assert.equal(syncLoaded, 's1_boss_entry');
    bridge5.dispose();
  } finally {
    console.warn = warnOrig;
  }
});

test('all 13 SPRING_PROFILE JSONs stay strictly in parity with cameraSpecs.js and FSM_DURATIONS (M2)', () => {
  const cineDir = path.join(REPO_ROOT, 'assets/studio/cinematics');
  const idx = JSON.parse(fs.readFileSync(path.join(cineDir, 'index.json'), 'utf8'));
  const springEntries = idx.sequences.filter((e) => e.mode === 'SPRING_PROFILE');
  assert.equal(springEntries.length, 13);
  const presetSpecs = {
    CHASE_CAMERA_SPEC,
    BOSS_APPROACH_CAMERA_SPEC,
    DEATH_CAMERA_SPEC,
    GAME_OVER_CAMERA_SPEC,
    VICTORY_CAMERA_SPEC,
  };
  for (const entry of springEntries) {
    const seq = JSON.parse(fs.readFileSync(path.join(cineDir, entry.file), 'utf8'));
    if (FSM_DURATIONS[seq.fsmState] !== undefined) {
      assert.equal(seq.durationSec, FSM_DURATIONS[seq.fsmState], `${entry.file} durationSec mismatch`);
    }
    const sp = seq.springProfile;
    const refSpec =
      seq.fsmState === GAME_STATE.BOSS_REVEAL ? getBossRevealProfile(seq.sector) : presetSpecs[sp.preset];
    assert.ok(refSpec, `missing reference spec for ${entry.file}`);
    for (const [k, v] of Object.entries(sp)) {
      if (k === 'preset') continue;
      const expected =
        entry.id === 'stage_warp' && k === 'focalCruise' ? CHASE_CAMERA_SPEC.focalBoost : refSpec[k];
      assert.equal(v, expected, `${entry.file} springProfile.${k} drifted: ${v} !== ${expected}`);
    }
  }
});

test('deep forbidden-key guard, compactSequence allowlisting, and formatJsKey quoting (M3)', () => {
  const nestedProto = makeValidSplineSeq();
  nestedProto.markers = [
    { t: 0.1, event: 'COMMS_PUSH', payload: JSON.parse('{"speaker":"FOX","nested":{"__proto__":{}}}') },
  ];
  assert.equal(validateCinematicDefinition(nestedProto).ok, false);

  const deepCtor = makeValidSplineSeq();
  deepCtor.keyframes[0] = {
    ...deepCtor.keyframes[0],
    ...JSON.parse('{"constructor":{"prototype":{"polluted":true}}}'),
  };
  assert.equal(validateCinematicDefinition(deepCtor).ok, false);

  const rawWithExtras = makeValidSplineSeq();
  rawWithExtras.extraRoot = 'drop';
  rawWithExtras.safetyBounds.extraBound = 999;
  rawWithExtras.keyframes[0].extraKf = 'drop';
  rawWithExtras.markers[0].extraMarker = 'drop';
  rawWithExtras.markers[0].payload.nestedObj = { bad: true };
  const compact = compactSequence(rawWithExtras);
  assert.equal('extraRoot' in compact, false);
  assert.equal('extraBound' in compact.safetyBounds, false);
  assert.equal('extraKf' in compact.keyframes[0], false);
  assert.equal('extraMarker' in compact.markers[0], false);
  assert.equal('nestedObj' in compact.markers[0].payload, false);

  assert.equal(formatJsKey('__proto__'), "'__proto__'");
  assert.equal(formatJsKey('constructor'), "'constructor'");
  assert.equal(formatJsKey('prototype'), "'prototype'");
  assert.equal(formatJsKey('normalKey'), 'normalKey');
});

test('studio_bridge fails closed on non-loopback host without sessionToken (M8)', () => {
  assert.throws(
    () => createStudioBridgeServer({ host: '0.0.0.0', port: 0 }),
    /session_token_required_for_non_loopback_host/
  );
});

test('studio_bridge enforces cinematic patch (10/s) and scrub (60/s) rate limits including oversize floods (M9)', async () => {
  const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0, sessionToken: 'tok-rl' });
  const info = await srv.start();
  const wsUrl = `ws://127.0.0.1:${info.port}`;
  const openBlender = async () => {
    const ws = new WebSocket(wsUrl);
    const msgs = [];
    const waiters = new Set();
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      msgs.push(m);
      for (const fn of waiters) fn(m);
    };
    const wait = (pred, label) => {
      const hit = msgs.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(onMsg);
          reject(new Error(`timeout ${label}`));
        }, 2000);
        const onMsg = (m) => {
          if (!pred(m)) return;
          clearTimeout(timer);
          waiters.delete(onMsg);
          resolve(m);
        };
        waiters.add(onMsg);
      });
    };
    ws.send(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.HELLO,
        role: STUDIO_ROLE.BLENDER,
        ts: Date.now(),
        payload: { token: 'tok-rl' },
      })
    );
    await wait((m) => m.type === STUDIO_MSG_TYPE.ACK, 'hello ack');
    return { ws, msgs, wait };
  };
  try {
    // 1. 10 patches + oversize consume bucket -> 11th returns cinematic_patch_rate_limited
    const p1 = await openBlender();
    const seq = makeValidSplineSeq();
    p1.ws.send(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.BLENDER,
        ts: Date.now(),
        id: 'patch-oversize',
        payload: { action: 'patch', pad: 'z'.repeat(CINEMATIC_SCRUB_MAX_BYTES + 256), sequence: seq },
      })
    );
    await p1.wait((m) => m.id === 'patch-oversize' && m.payload?.reason === 'cinematic_scrub_too_large', 'big');
    for (let i = 0; i < 9; i++) {
      p1.ws.send(
        JSON.stringify({
          v: 1,
          type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
          role: STUDIO_ROLE.BLENDER,
          ts: Date.now(),
          id: `patch-${i}`,
          payload: { action: 'patch', sequence: seq },
        })
      );
    }
    p1.ws.send(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.BLENDER,
        ts: Date.now(),
        id: 'patch-11th',
        payload: { action: 'patch', sequence: seq },
      })
    );
    const rlPatch = await p1.wait(
      (m) => m.type === STUDIO_MSG_TYPE.ERROR && m.payload?.reason === 'cinematic_patch_rate_limited',
      'patch rate limit'
    );
    assert.equal(rlPatch.payload.reason, 'cinematic_patch_rate_limited');
    p1.ws.close();

    // 2. 60 light scrubs (including oversize) -> 61st returns cinematic_scrub_rate_limited
    const p2 = await openBlender();
    p2.ws.send(
      JSON.stringify({
        v: 1,
        type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
        role: STUDIO_ROLE.BLENDER,
        ts: Date.now(),
        id: 'scrub-oversize',
        payload: { action: 'scrub', sector: 1, t: 0.2, pad: 's'.repeat(CINEMATIC_SCRUB_LIGHT_MAX_BYTES + 128) },
      })
    );
    await p2.wait((m) => m.id === 'scrub-oversize' && m.payload?.reason === 'cinematic_scrub_too_large', 'big');
    for (let i = 0; i < 60; i++) {
      p2.ws.send(
        JSON.stringify({
          v: 1,
          type: STUDIO_MSG_TYPE.CINEMATIC_SCRUB,
          role: STUDIO_ROLE.BLENDER,
          ts: Date.now(),
          id: `scrub-${i}`,
          payload: { action: 'scrub', sector: 1, t: 0.2 },
        })
      );
    }
    const rlScrub = await p2.wait(
      (m) => m.type === STUDIO_MSG_TYPE.ERROR && m.payload?.reason === 'cinematic_scrub_rate_limited',
      'scrub rate limit'
    );
    assert.equal(rlScrub.payload.reason, 'cinematic_scrub_rate_limited');
    p2.ws.close();
  } finally {
    await srv.stop();
  }
});

test('transitionDirector rollback, rewind one-shot dedupe, spline boundary continuity, and resolve memoization (M11, m2)', () => {
  // Memoization returns same resolved sequence across repeated hot-loop calls
  clearAllCinematicOverrides();
  const s1a = resolveCinematicSequence(GAME_STATE.BOSS_REVEAL, 1);
  const s1b = resolveCinematicSequence(GAME_STATE.BOSS_REVEAL, 1);
  assert.equal(s1a?.id, 's1_boss_reveal');
  assert.equal(s1a, s1b);
  assert.equal(resolveCinematicSequence(GAME_STATE.BOSS_REVEAL, 99)?.id, 's3_boss_reveal');

  // Spline boundary continuity at t=0 and t=durationSec (rollRad, focalMm)
  const seq = makeValidSplineSeq({
    id: 'test_rewind_and_continuity',
    markers: [
      { t: 0.1, event: 'COMMS_PUSH', payload: { speaker: 'FOX', text: 'Once!' } },
      { t: 0.2, event: 'EXPOSURE_PULSE', payload: { value: 0.35 } },
      { t: 0.3, event: 'AUDIO_STINGER', payload: { name: 'hit' } },
      { t: 0.5, event: 'FOG_NEAR', payload: { value: 44 } },
    ],
  });
  const evalOut = createCinematicEvalOut();
  assert.equal(evaluateCinematicPose(seq, 0, {}, evalOut), true);
  assert.equal(evalOut.focal, 24);
  assert.equal(evalOut.rollRadOverride, 0);
  assert.equal(evaluateCinematicPose(seq, seq.durationSec, {}, evalOut), true);
  assert.equal(evalOut.focal, 20);
  assert.equal(evalOut.rollRadOverride, -0.2);

  // Rewind dedupe for one-shot events + visual override reset/re-apply + FSM interruption rollback
  setCinematicOverride(seq, true);
  try {
    const state = { level: 1, timeScale: 1.0, plateauY: 0, worldSpeed: 40, bossRevealT: 0 };
    const outbox = createOutbox(64);
    const fsmState = createFsmState(GAME_STATE.BOSS_REVEAL);
    const fsm = { getState: () => fsmState.current, getStateTime: () => fsmState.stateTime, dispatch: () => {} };
    const kin = {
      shipPos: new THREE.Vector3(),
      shipVel: new THREE.Vector3(),
      pitch: 0,
      yaw: 0,
      bank: 0,
      rollAngle: 0,
      currAttitudeQuat: new THREE.Quaternion(),
      currRollQuat: new THREE.Quaternion(),
    };
    const dir = createTransitionDirector({ state, kin, fsm, outbox });
    const collect = () => {
      const evs = [];
      outbox.drain((s) => evs.push({ type: s.type, a: s.a }));
      return evs;
    };

    dir.onEnterState(GAME_STATE.BOSS_REVEAL);
    fsmState.stateTime = 0.6;
    dir.update(1 / 60);
    const first = collect();
    assert.equal(first.filter((e) => e.type === SIM_EVENT.COMMS_PUSH).length, 1);
    assert.equal(first.filter((e) => e.type === SIM_EVENT.AUDIO_STINGER).length, 1);
    assert.equal(first.filter((e) => e.type === SIM_EVENT.FOG_NEAR).at(-1)?.a, 44);

    // Rewind to t=0.25: visual markers <= 0.25 (EXPOSURE_PULSE 0.35) re-apply, FOG_NEAR resets to 95, one-shots do NOT fire
    fsmState.stateTime = 0.25;
    dir.update(1 / 60);
    const rewound = collect();
    assert.equal(rewound.filter((e) => e.type === SIM_EVENT.COMMS_PUSH).length, 0);
    assert.equal(rewound.filter((e) => e.type === SIM_EVENT.AUDIO_STINGER).length, 0);
    assert.equal(rewound.filter((e) => e.type === SIM_EVENT.FOG_NEAR).at(-1)?.a, 95);
    assert.equal(rewound.filter((e) => e.type === SIM_EVENT.EXPOSURE_PULSE).at(-1)?.a, 0.35);

    // Scrub forward again to t=0.6: one-shots must NOT double-fire, FOG_NEAR=44 re-applies
    fsmState.stateTime = 0.6;
    dir.update(1 / 60);
    const replay = collect();
    assert.equal(replay.filter((e) => e.type === SIM_EVENT.COMMS_PUSH).length, 0);
    assert.equal(replay.filter((e) => e.type === SIM_EVENT.AUDIO_STINGER).length, 0);
    assert.equal(replay.filter((e) => e.type === SIM_EVENT.FOG_NEAR).at(-1)?.a, 44);

    // FSM interruption rollback cleanly resets visuals for DYING_DIVE, STAGE_WARP, and RESTART (TITLE)
    for (const target of [GAME_STATE.DYING_DIVE, GAME_STATE.STAGE_WARP, GAME_STATE.TITLE]) {
      dir.onExitState(GAME_STATE.BOSS_REVEAL, target);
      const after = collect();
      assert.equal(after.filter((e) => e.type === SIM_EVENT.FOG_NEAR).at(-1)?.a, 95);
      assert.equal(after.filter((e) => e.type === SIM_EVENT.EXPOSURE_PULSE).at(-1)?.a, 0);
      assert.equal(state.timeScale, 1);
    }
  } finally {
    clearCinematicOverride('test_rewind_and_continuity');
  }
});
