import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameState } from '../src/gameplay/state.js';

test('createGameState initializes expected baseline invariants', () => {
  const { state, kin, keys } = createGameState();
  assert.equal(state.started, false);
  assert.equal(state.phase, 1);
  assert.equal(state.shield, 100);
  assert.equal(state.boost, 100);
  assert.equal(state.bombs, 3);
  assert.equal(state.worldSpeed, 72);
  assert.equal(kin.focal, 33);
  assert.equal(kin.shipPos.y, 6.5);
  assert.ok(keys instanceof Set);
});
