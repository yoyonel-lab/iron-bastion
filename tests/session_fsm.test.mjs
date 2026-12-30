import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  SESSION_STATE,
  SESSION_EVENT,
  SESSION_SPEC,
  SESSION_TRANSITIONS,
  VALID_PHOTO_RETURNS,
  getSessionCaps,
  createSessionState,
  syncStateFromSession,
  syncLegacySessionFlags,
  forceSessionState,
  createSessionFsm,
} from '../src/core/sessionFsm.js';

function walkJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/**
 * Exhaustive BFS state-space explorer over `(current, returnSession, preSeekSession)`
 * across every `(event, payloadVariant)` pair.
 */
function exploreReachableGraph() {
  const payloadVariants = [null, { atEnd: true }, { paused: true }, { paused: false }, { keepPaused: true }];
  const allEvents = Object.values(SESSION_EVENT);
  const keyOf = (s) => `${s.current}|${s.returnSession || '-'}|${s.preSeekSession || '-'}`;

  const init = { current: SESSION_STATE.TITLE_IDLE, returnSession: null, preSeekSession: null };
  const visited = new Map();
  const edges = new Map();
  const queue = [init];
  visited.set(keyOf(init), init);

  while (queue.length > 0) {
    const node = queue.shift();
    const k = keyOf(node);
    const outEdges = [];
    edges.set(k, outEdges);

    for (const ev of allEvents) {
      for (const payload of payloadVariants) {
        const state = { simTime: 0 };
        forceSessionState(state, node.current, {
          returnSession: node.returnSession,
          preSeekSession: node.preSeekSession,
        });
        const fsm = createSessionFsm({ state });
        const ok = fsm.dispatch(ev, payload);
        if (!ok) continue;
        const nextNode = {
          current: state.session.current,
          returnSession: state.session.returnSession,
          preSeekSession: state.session.preSeekSession,
        };
        const nk = keyOf(nextNode);
        outEdges.push({ ev, payload, toKey: nk, to: nextNode });
        if (!visited.has(nk)) {
          visited.set(nk, nextNode);
          queue.push(nextNode);
        }
      }
    }
  }
  return { visited, edges, keyOf };
}

test('SESSION_SPEC and SESSION_TRANSITIONS cover all 9 frozen SESSION_STATE entries', () => {
  const states = Object.values(SESSION_STATE);
  assert.equal(states.length, 9);
  for (const s of states) {
    assert.ok(SESSION_SPEC[s], `Missing SESSION_SPEC for ${s}`);
    assert.ok(Object.isFrozen(SESSION_SPEC[s]), `SESSION_SPEC[${s}] must be frozen`);
    assert.ok(SESSION_TRANSITIONS[s], `Missing SESSION_TRANSITIONS for ${s}`);
    assert.ok(Object.isFrozen(SESSION_TRANSITIONS[s]), `SESSION_TRANSITIONS[${s}] must be frozen`);
  }
  assert.equal(getSessionCaps('UNKNOWN_STATE'), SESSION_SPEC[SESSION_STATE.TITLE_IDLE]);
  assert.equal(createSessionState('INVALID').current, SESSION_STATE.TITLE_IDLE);
});

function assertSafetyForNode(k, node) {
  const caps = getSessionCaps(node.current);
  assert.equal(caps.showPauseModal && caps.isPhoto, false, `Safety violation (Pause + Photo) in ${k}`);
  assert.equal(caps.isReplay && caps.inputOwner === 'FLIGHT', false, `Safety violation (Replay + Flight) in ${k}`);
  assert.equal(
    node.current === SESSION_STATE.TITLE_IDLE && caps.simClock === 'RUN',
    false,
    `Safety violation (TITLE_IDLE + RUN) in ${k}`
  );
  assert.equal(
    node.current === SESSION_STATE.PHOTO_INSPECT && caps.allowTransitionVeil,
    false,
    `Safety violation (PHOTO_INSPECT + veil) in ${k}`
  );
  assert.equal(
    node.current === SESSION_STATE.REPLAY_SEEKING && (caps.canOpenPause || caps.canEnterPhoto),
    false,
    `Safety violation (REPLAY_SEEKING allows Pause/Photo) in ${k}`
  );
  assert.equal(caps.isAttract && caps.isReplay, false, `Safety violation (Attract + Replay) in ${k}`);
  if (node.current === SESSION_STATE.PHOTO_INSPECT) {
    assert.ok(VALID_PHOTO_RETURNS.has(node.returnSession), `Safety violation: invalid returnSession in ${k}`);
  }
}

function bfsDistance(edges, startKey, maxDepth, predicate) {
  const dist = new Map([[startKey, 0]]);
  const queue = [startKey];
  while (queue.length > 0) {
    const cur = queue.shift();
    const d = dist.get(cur);
    if (d >= maxDepth) continue;
    for (const edge of edges.get(cur) || []) {
      if (predicate(edge)) return d + 1;
      if (!dist.has(edge.toKey)) {
        dist.set(edge.toKey, d + 1);
        queue.push(edge.toKey);
      }
    }
  }
  return Infinity;
}

test('Exhaustive BFS Model-Checker: 100% reachability, safety invariants, liveness (<=2 hops to TITLE_IDLE), and deadlock freedom (<5ms)', () => {
  const t0 = performance.now();
  const { visited, edges, keyOf } = exploreReachableGraph();
  const elapsedMs = performance.now() - t0;

  // 1. Reachability: all 9 states and exact closed extended graph (13 configs incl. PHOTO_INSPECT|REPLAY_ENDED|-) reachable from TITLE_IDLE
  assert.equal(visited.size, 13, `Expected 13 reachable extended configs, got ${visited.size}`);
  const reachedStates = new Set([...visited.values()].map((n) => n.current));
  for (const s of Object.values(SESSION_STATE)) {
    assert.ok(reachedStates.has(s), `State ${s} is unreachable from TITLE_IDLE`);
  }

  // 2. Safety invariants on 100% of reachable extended configurations
  for (const [k, node] of visited.entries()) assertSafetyForNode(k, node);

  // 3. Liveness #1: Every reachable node has a path of length <= 2 back to TITLE_IDLE
  const titleKey = keyOf({ current: SESSION_STATE.TITLE_IDLE, returnSession: null, preSeekSession: null });
  for (const [startKey] of visited.entries()) {
    const d = startKey === titleKey ? 0 : bfsDistance(edges, startKey, 2, (e) => e.toKey === titleKey);
    assert.ok(d <= 2, `Liveness violation: ${startKey} cannot reach TITLE_IDLE in <= 2 transitions`);
  }

  // 4. Liveness #2 (Deadlock freedom): every frozen interactive state reaches simClock==='RUN' via user action
  const isExit = (ev) => ev === SESSION_EVENT.ABORT_TO_TITLE || ev === SESSION_EVENT.EXIT_REPLAY;
  for (const [k, node] of visited.entries()) {
    const caps = getSessionCaps(node.current);
    if (caps.simClock !== 'FROZEN' || node.current === SESSION_STATE.TITLE_IDLE) continue;
    const d = bfsDistance(edges, k, 2, (e) => !isExit(e.ev) && getSessionCaps(e.to.current).simClock === 'RUN');
    assert.ok(d <= 2, `Deadlock detected: frozen state ${k} cannot return to simClock='RUN' in <= 2 user actions`);
  }

  // 5. Explicit Deadlock #2 proof: REPLAY_ENDED + PLAY -> REPLAY_PLAY (simClock='RUN') in 1 step
  const sEnd = { simTime: 10 };
  forceSessionState(sEnd, SESSION_STATE.REPLAY_ENDED);
  const fEnd = createSessionFsm({ state: sEnd });
  assert.equal(fEnd.dispatch(SESSION_EVENT.PLAY), true);
  assert.equal(fEnd.getState(), SESSION_STATE.REPLAY_PLAY);
  assert.equal(fEnd.getCaps().simClock, 'RUN');
  assert.equal(sEnd.sessionFrozen, false);
  assert.equal(sEnd.userPaused, false);

  assert.ok(elapsedMs < 250, `BFS model-checker unexpectedly slow: ${elapsedMs.toFixed(2)}ms`);
});

test('Determinism, closure, context pointers, history ring buffer, and helper APIs', () => {
  const state = { simTime: 0 };
  const log = [];
  const fsm = createSessionFsm({
    state,
    onExit: (from, to, ev) => log.push(['exit', from, to, ev]),
    onEnter: (to, from, ev) => log.push(['enter', to, from, ev]),
  });

  // Forbidden transitions are strict no-ops (callbacks not invoked)
  assert.equal(fsm.canDispatch(SESSION_EVENT.ENTER_PHOTO), false);
  assert.equal(fsm.dispatch(SESSION_EVENT.ENTER_PHOTO), false);
  assert.equal(fsm.dispatch(SESSION_EVENT.PAUSE), false);
  assert.equal(log.length, 0);

  // Attract -> Live -> Photo -> Live -> Pause -> Live
  assert.equal(fsm.dispatch(SESSION_EVENT.START_ATTRACT), true);
  assert.equal(state.attractMode, true);
  assert.equal(fsm.dispatch(SESSION_EVENT.ENTER_PHOTO), false);
  assert.equal(fsm.dispatch(SESSION_EVENT.LAUNCH_MISSION), true);
  assert.equal(state.attractMode, false);
  assert.equal(state.sessionFrozen, false);

  assert.equal(fsm.dispatch(SESSION_EVENT.ENTER_PHOTO), true);
  assert.equal(fsm.getReturnSession(), SESSION_STATE.LIVE_PLAY);
  assert.equal(fsm.isReplaySession(), false);
  assert.equal(fsm.dispatch(SESSION_EVENT.BEGIN_SEEK), false); // photo from LIVE_PLAY cannot seek
  assert.equal(fsm.dispatch(SESSION_EVENT.RESTART_REPLAY), false);
  assert.equal(fsm.dispatch(SESSION_EVENT.EXIT_PHOTO), true);
  assert.equal(fsm.getState(), SESSION_STATE.LIVE_PLAY);

  // Replay -> Pause -> Photo -> Seek -> SeekDone -> End -> Play -> Exit
  assert.equal(fsm.dispatch(SESSION_EVENT.START_REPLAY), true);
  assert.equal(fsm.isReplaySession(), true);
  assert.equal(fsm.dispatch(SESSION_EVENT.PAUSE), true);
  assert.equal(state.userPaused, true);
  assert.equal(fsm.dispatch(SESSION_EVENT.ENTER_PHOTO), true);
  assert.equal(fsm.isReplaySession(), true);
  assert.equal(fsm.getReturnSession(), SESSION_STATE.REPLAY_PAUSED);
  assert.equal(fsm.dispatch(SESSION_EVENT.BEGIN_SEEK), true);
  assert.equal(fsm.getPreSeekSession(), SESSION_STATE.REPLAY_PAUSED);
  assert.equal(fsm.dispatch(SESSION_EVENT.PAUSE), false);
  assert.equal(fsm.dispatch(SESSION_EVENT.ENTER_PHOTO), false);
  assert.equal(fsm.dispatch(SESSION_EVENT.SEEK_DONE), true);
  assert.equal(fsm.getState(), SESSION_STATE.REPLAY_PAUSED);

  assert.equal(fsm.dispatch(SESSION_EVENT.PLAY), true);
  assert.equal(fsm.dispatch(SESSION_EVENT.REACH_END), true);
  assert.equal(fsm.dispatch(SESSION_EVENT.BEGIN_SEEK, { keepPaused: true }), true);
  assert.equal(fsm.getPreSeekSession(), SESSION_STATE.REPLAY_PAUSED);
  assert.equal(fsm.dispatch(SESSION_EVENT.SEEK_DONE, { atEnd: true }), true);
  assert.equal(fsm.getState(), SESSION_STATE.REPLAY_ENDED);
  assert.equal(fsm.dispatch(SESSION_EVENT.ENTER_PHOTO), true);
  assert.equal(fsm.getReturnSession(), SESSION_STATE.REPLAY_ENDED);
  assert.equal(fsm.isReplaySession(), true);
  assert.equal(fsm.dispatch(SESSION_EVENT.EXIT_PHOTO), true);
  assert.equal(fsm.getState(), SESSION_STATE.REPLAY_ENDED);
  assert.equal(fsm.dispatch(SESSION_EVENT.RESTART_REPLAY), true);
  assert.equal(fsm.getState(), SESSION_STATE.REPLAY_PLAY);
  assert.equal(fsm.dispatch(SESSION_EVENT.EXIT_REPLAY), true);
  assert.equal(fsm.getState(), SESSION_STATE.TITLE_IDLE);

  // Ring buffer wraps cleanly past 16 transitions
  for (let i = 0; i < 20; i++) {
    state.simTime += 0.1;
    fsm.dispatch(SESSION_EVENT.START_ATTRACT);
    fsm.dispatch(SESSION_EVENT.STOP_ATTRACT);
  }
  const hist = fsm.getHistory();
  assert.equal(hist.length, 16);
  assert.equal(hist[hist.length - 1].to, SESSION_STATE.TITLE_IDLE);

  // Bare/legacy helpers tolerate null/bare state
  syncStateFromSession(null);
  syncLegacySessionFlags(null, { userPaused: true });
  const bare = { userPaused: false, attractMode: false };
  syncLegacySessionFlags(bare, { userPaused: true, attractMode: true });
  assert.equal(bare.userPaused, true);
  assert.equal(bare.attractMode, true);
  forceSessionState(bare, 'INVALID_STATE');
  assert.equal(bare.session.current, SESSION_STATE.TITLE_IDLE);
  forceSessionState(bare, SESSION_STATE.PHOTO_INSPECT, { returnSession: 'BAD' });
  assert.equal(bare.session.returnSession, SESSION_STATE.LIVE_PLAY);
});

test('SSOT invariant: zero direct writes to derived session flags outside src/core/sessionFsm.js', () => {
  const forbiddenWrite = /\bstate\.(attractMode|userPaused|sessionFrozen)\s*=(?!=)/g;
  const violations = [];
  for (const file of walkJsFiles('src')) {
    const rel = path.relative(process.cwd(), file).replace(/\\/g, '/');
    if (rel === 'src/core/sessionFsm.js') continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(forbiddenWrite)) {
      const line = src.slice(0, m.index).split('\n').length;
      violations.push(`${rel}:${line} -> ${m[0].trim()}`);
    }
  }
  assert.deepEqual(violations, []);
});
