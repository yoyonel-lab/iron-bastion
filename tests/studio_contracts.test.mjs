import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  STUDIO_MSG_TYPE,
  STUDIO_PROTOCOL_VERSION,
  STUDIO_ROLE,
  blenderPosToThree,
  computeCameraRollRad,
  computeCameraUpFromRoll,
  createStudioMessage,
  effectiveVerticalSensorMm,
  focalMmToFovDeg,
  fovDegToFocalMm,
  isVec3Tuple,
  normalizeCameraSyncPayload,
  resolveStudioBridgeUrl,
  threePosToBlender,
  validateStudioMessage,
} from '../src/core/studioContracts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VECTORS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/studio_camera_vectors.json'), 'utf8'));

test('shared JS/Python fixture: axis round-trips, effective vertical FOV and roll math', () => {
  for (const v of VECTORS.axisRoundTrips) {
    assert.deepEqual(threePosToBlender(v.three), v.blender);
    assert.deepEqual(blenderPosToThree(v.blender), v.three);
  }
  for (const v of VECTORS.effectiveVerticalFov) {
    const effH = effectiveVerticalSensorMm(v.sensorFit, v.sensorWidthMm, v.sensorHeightMm, v.aspect);
    assert.ok(Math.abs(effH - v.expectedVHeightMm) < 1e-6, `${v.label}: effH=${effH}`);
    const fov = focalMmToFovDeg(v.lensMm, effH);
    assert.ok(Math.abs(fov - v.expectedFovDeg) < 1e-6, `${v.label}: fov=${fov}`);
    const backLens = fovDegToFocalMm(fov, effH);
    assert.ok(Math.abs(backLens - v.lensMm) < 1e-6, `${v.label}: backLens=${backLens}`);
  }
  for (const v of VECTORS.rollRoundTrips) {
    const fwd = [v.target[0] - v.pos[0], v.target[1] - v.pos[1], v.target[2] - v.pos[2]];
    const up = computeCameraUpFromRoll(fwd, v.rollRad);
    const backRoll = computeCameraRollRad(fwd, up);
    assert.ok(Math.abs(backRoll - v.rollRad) < 1e-6, `roll mismatch: ${backRoll} vs ${v.rollRad}`);
  }
});

test('math edge cases: degenerate vectors, NaN guards, isVec3Tuple', () => {
  assert.equal(isVec3Tuple([1, 2, 3]), true);
  assert.equal(isVec3Tuple([1, Number.NaN, 3]), false);
  assert.equal(isVec3Tuple([1, 2]), false);
  assert.equal(computeCameraRollRad([0, 0, 0], [0, 1, 0]), 0);
  assert.equal(computeCameraRollRad([0, 1, 0], [0, 0, 1]), 0);
  assert.equal(computeCameraRollRad([0, 0, -1], [0, 0, 0]), 0);
  assert.deepEqual(computeCameraUpFromRoll([0, 1, 0], 0.5), [0, 1, 0]);
  assert.deepEqual(computeCameraUpFromRoll([0, 0, -1], Number.NaN), [0, 1, 0]);
  assert.ok(effectiveVerticalSensorMm('AUTO', Number.NaN, Number.NaN, Number.NaN) > 0);
  assert.ok(focalMmToFovDeg(Number.NaN, Number.NaN) > 0);
  assert.ok(fovDegToFocalMm(Number.NaN, Number.NaN) > 0);
});

test('validateStudioMessage enforces version, type, role and payload', () => {
  const msg = createStudioMessage(STUDIO_MSG_TYPE.PING, STUDIO_ROLE.BLENDER, { seq: 7 }, 'req-1');
  assert.equal(msg.v, STUDIO_PROTOCOL_VERSION);
  assert.equal(msg.id, 'req-1');
  assert.equal(validateStudioMessage(msg).ok, true);
  assert.equal(validateStudioMessage(null).error, 'envelope_not_object');
  assert.equal(validateStudioMessage({ ...msg, v: 99 }).error, 'unsupported_version');
  assert.equal(validateStudioMessage({ ...msg, type: 'evil.exec' }).error, 'unknown_type');
  assert.equal(validateStudioMessage({ ...msg, role: 'hacker' }).error, 'unknown_role');
  assert.equal(validateStudioMessage({ ...msg, payload: 'bad' }).error, 'invalid_payload');
  assert.deepEqual(createStudioMessage(STUDIO_MSG_TYPE.ACK, STUDIO_ROLE.BRIDGE, null).payload, {});
});

test('normalizeCameraSyncPayload prefers fovDeg wire truth and supports roll/up conversion', () => {
  const norm = normalizeCameraSyncPayload({
    pos: [10, 20, 5],
    target: [0, 50, 2],
    focalMm: 22,
    fovDeg: 49.43,
    rollRad: 0.25,
    space: 'blender',
    source: STUDIO_ROLE.BLENDER,
  });
  assert.ok(norm);
  assert.deepEqual(norm.pos, [10, 5, -20]);
  assert.deepEqual(norm.target, [0, 2, -50]);
  assert.equal(norm.space, 'three');
  assert.equal(norm.source, STUDIO_ROLE.BLENDER);
  assert.equal(norm.fovDeg, 49.43);
  assert.ok(Math.abs(norm.focalMm - fovDegToFocalMm(49.43)) < 1e-6);
  assert.equal(norm.rollRad, 0.25);

  const upVec = computeCameraUpFromRoll([0, 0, -20], 0.4);
  const fromUp = normalizeCameraSyncPayload({
    pos: [0, 5, 10],
    target: [0, 5, -10],
    up: upVec,
    focalMm: 35,
  });
  assert.ok(fromUp && Math.abs(fromUp.rollRad - 0.4) < 1e-6);

  const fromUpBl = normalizeCameraSyncPayload({
    pos: [0, -10, 5],
    target: [0, 10, 5],
    up: threePosToBlender(upVec),
    space: 'blender',
  });
  assert.ok(fromUpBl && Math.abs(fromUpBl.rollRad - 0.4) < 1e-6);

  const defaults = normalizeCameraSyncPayload({ pos: [0, 1, 2], target: [0, 1, -8] });
  assert.equal(defaults?.focalMm, 24);
  assert.equal(normalizeCameraSyncPayload(null), null);
  assert.equal(normalizeCameraSyncPayload({ pos: [1, 2], target: [0, 0, 0] }), null);
});

test('resolveStudioBridgeUrl restricts studioHost to local/LAN hosts and respects port/protocol', () => {
  const p = new URLSearchParams('studio=1&studioHost=127.0.0.1&studioPort=5555');
  assert.equal(resolveStudioBridgeUrl(p, { protocol: 'http:', hostname: 'localhost' }), 'ws://127.0.0.1:5555');
  const lanIp = [192, 168, 1, 42].join('.');
  assert.equal(
    resolveStudioBridgeUrl(new URLSearchParams(`studio=1&studioHost=${lanIp}`), {
      protocol: 'http:',
      hostname: 'localhost',
    }),
    `ws://${lanIp}:4174`
  );
  assert.equal(
    resolveStudioBridgeUrl(new URLSearchParams('studio=1&studioHost=devbox.local'), {
      protocol: 'http:',
      hostname: 'localhost',
    }),
    'ws://devbox.local:4174'
  );
  // Reject non-local arbitrary studioHost override (F18)
  assert.equal(
    resolveStudioBridgeUrl(new URLSearchParams('studio=1&studioHost=evil.example.com'), {
      protocol: 'http:',
      hostname: 'localhost',
    }),
    'ws://localhost:4174'
  );
  assert.equal(
    resolveStudioBridgeUrl(new URLSearchParams('studio=1&studioHost=evil.example.com'), {
      protocol: 'https:',
      hostname: 'prod.example.com',
    }),
    'wss://127.0.0.1:4174'
  );
  assert.equal(resolveStudioBridgeUrl(null, null), 'ws://127.0.0.1:4174');
});
