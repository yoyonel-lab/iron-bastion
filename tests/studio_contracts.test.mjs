import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STUDIO_MSG_TYPE,
  STUDIO_PROTOCOL_VERSION,
  STUDIO_ROLE,
  blenderPosToThree,
  createStudioMessage,
  focalMmToFovDeg,
  fovDegToFocalMm,
  isVec3Tuple,
  normalizeCameraSyncPayload,
  resolveStudioBridgeUrl,
  threePosToBlender,
  validateStudioMessage,
} from '../src/core/studioContracts.js';

test('blenderPosToThree / threePosToBlender round-trip is exact', () => {
  const three = [12.5, 6.25, -44.0];
  const blender = threePosToBlender(three);
  assert.deepEqual(blender, [12.5, 44.0, 6.25]);
  assert.deepEqual(blenderPosToThree(blender), three);
});

test('focalMmToFovDeg / fovDegToFocalMm round-trip holds within 1e-6', () => {
  for (const focal of [16, 20, 24, 35, 50, 85]) {
    const fov = focalMmToFovDeg(focal);
    const back = fovDegToFocalMm(fov);
    assert.ok(Math.abs(back - focal) < 1e-6, `Expected ${back} ≈ ${focal}`);
  }
  assert.equal(isVec3Tuple([1, 2, 3]), true);
  assert.equal(isVec3Tuple([1, Number.NaN, 3]), false);
  assert.equal(isVec3Tuple([1, 2]), false);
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
});

test('normalizeCameraSyncPayload converts Blender Z-up into Three.js Y-up', () => {
  const norm = normalizeCameraSyncPayload({
    pos: [10, 20, 5],
    target: [0, 50, 2],
    focalMm: 24,
    rollRad: 0.1,
    space: 'blender',
    source: STUDIO_ROLE.BLENDER,
  });
  assert.ok(norm);
  assert.deepEqual(norm.pos, [10, 5, -20]);
  assert.deepEqual(norm.target, [0, 2, -50]);
  assert.equal(norm.space, 'three');
  assert.equal(norm.source, STUDIO_ROLE.BLENDER);
  assert.equal(norm.rollRad, 0.1);
  assert.ok(Math.abs(norm.fovDeg - focalMmToFovDeg(24)) < 1e-6);

  const fromFov = normalizeCameraSyncPayload({ pos: [1, 2, 3], target: [0, 0, -10], fovDeg: 60 });
  assert.ok(fromFov && Math.abs(fromFov.focalMm - fovDegToFocalMm(60)) < 1e-6);
  assert.equal(fromFov.source, STUDIO_ROLE.GAME);

  const defaults = normalizeCameraSyncPayload({ pos: [0, 1, 2], target: [0, 1, -8] });
  assert.equal(defaults?.focalMm, 24);
  assert.equal(normalizeCameraSyncPayload(null), null);
  assert.equal(normalizeCameraSyncPayload({ pos: [1, 2], target: [0, 0, 0] }), null);
  assert.ok(focalMmToFovDeg(Number.NaN, Number.NaN) > 0);
  assert.ok(fovDegToFocalMm(Number.NaN, Number.NaN) > 0);
  assert.deepEqual(createStudioMessage(STUDIO_MSG_TYPE.ACK, STUDIO_ROLE.BRIDGE, null).payload, {});
});

test('resolveStudioBridgeUrl respects query overrides and protocol', () => {
  const p = new URLSearchParams('studio=1&studioHost=127.0.0.1&studioPort=5555');
  assert.equal(resolveStudioBridgeUrl(p, { protocol: 'http:', hostname: 'localhost' }), 'ws://127.0.0.1:5555');
  assert.equal(
    resolveStudioBridgeUrl(new URLSearchParams('studio=1'), { protocol: 'https:', hostname: 'localhost' }),
    'wss://localhost:4174'
  );
  assert.equal(resolveStudioBridgeUrl(null, null), 'ws://127.0.0.1:4174');
});
