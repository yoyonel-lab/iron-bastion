import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  GAME_STATE,
  GAME_EVENT,
  STATE_SPEC,
  TRANSITIONS,
  FSM_DURATIONS,
  getStateCaps,
  createFsmState,
  syncStateFromFsm,
  forceGameState,
  createGameFsm,
} from '../src/core/gameFsm.js';
import { createGameState } from '../src/gameplay/state.js';

test('STATE_SPEC and TRANSITIONS cover all 13 GAME_STATE entries with frozen specs', () => {
  const states = Object.values(GAME_STATE);
  assert.equal(states.length, 13);
  for (const s of states) {
    assert.ok(STATE_SPEC[s], `Missing STATE_SPEC for ${s}`);
    assert.ok(Object.isFrozen(STATE_SPEC[s]), `STATE_SPEC[${s}] must be frozen`);
    assert.ok(TRANSITIONS[s], `Missing TRANSITIONS row for ${s}`);
    assert.ok(Object.isFrozen(TRANSITIONS[s]), `TRANSITIONS[${s}] must be frozen`);
  }
  assert.equal(getStateCaps('NON_EXISTENT'), STATE_SPEC[GAME_STATE.TITLE]);
  assert.equal(FSM_DURATIONS[GAME_STATE.BOSS_APPROACH] + FSM_DURATIONS[GAME_STATE.BOSS_REVEAL], 5.3);
});

test('FSM runs full campaign happy path TITLE -> STAGE_INTRO -> CORRIDOR -> BOSS -> WARP -> VICTORY', () => {
  const { state } = createGameState();
  const log = [];
  const fsm = createGameFsm({
    state,
    onExit: (from, to, ev) => log.push(['exit', from, to, ev]),
    onEnter: (to, from, ev) => log.push(['enter', to, from, ev]),
  });

  assert.equal(fsm.getState(), GAME_STATE.TITLE);
  assert.equal(state.started, false);
  assert.equal(fsm.getCaps().canFire, false);
  assert.equal(state.weaponsHold, false);

  assert.equal(fsm.dispatch(GAME_EVENT.START_MISSION, { jumpToBoss: false }), true);
  assert.equal(fsm.getState(), GAME_STATE.STAGE_INTRO);
  assert.equal(state.started, true);
  assert.equal(state.weaponsHold, true);
  assert.equal(state.transition.active, true);
  assert.equal(state.transition.seqId, 'missionIntro');

  fsm.step(0.3);
  assert.equal(fsm.getStateTime(), 0.3);
  assert.equal(state.transition.t, 0.3);

  assert.equal(fsm.dispatch(GAME_EVENT.INTRO_COMPLETE), true);
  assert.equal(fsm.getState(), GAME_STATE.CORRIDOR_PLAY);
  assert.equal(state.weaponsHold, false);
  assert.equal(state.transition.active, false);
  assert.equal(fsm.getCaps().canFire, true);
  assert.equal(fsm.getCaps().canPausePhoto, true);

  assert.equal(fsm.dispatch(GAME_EVENT.PHASE1_COMPLETE), true);
  assert.equal(fsm.getState(), GAME_STATE.BOSS_APPROACH);
  assert.equal(state.weaponsHold, true);
  assert.equal(state.phase, 1);

  assert.equal(fsm.dispatch(GAME_EVENT.APPROACH_COMPLETE), true);
  assert.equal(fsm.getState(), GAME_STATE.BOSS_REVEAL);
  assert.equal(state.phase, 2);
  assert.equal(state.cinematicCam, 'ORBIT_BOSS');
  assert.equal(fsm.getCaps().bossVulnerable, false);

  assert.equal(fsm.dispatch(GAME_EVENT.BOSS_ARMED), true);
  assert.equal(fsm.getState(), GAME_STATE.BOSS_COMBAT);
  assert.equal(state.cinematicCam, 'CHASE');
  assert.equal(fsm.getCaps().bossVulnerable, true);
  assert.equal(fsm.getCaps().canFire, true);

  assert.equal(fsm.dispatch(GAME_EVENT.BOSS_CORE_DESTROYED), true);
  assert.equal(fsm.getState(), GAME_STATE.BOSS_DEFEATED);
  assert.equal(state.weaponsHold, true);
  assert.equal(state.transition.seqId, 'bossVictory');

  assert.equal(fsm.dispatch(GAME_EVENT.BOSS_SUNK_NEXT_STAGE), true);
  assert.equal(fsm.getState(), GAME_STATE.STAGE_WARP);
  assert.equal(state.phase, 1);

  assert.equal(fsm.dispatch(GAME_EVENT.WARP_COMPLETE), true);
  assert.equal(fsm.getState(), GAME_STATE.CORRIDOR_PLAY);

  // Jump straight to final boss and complete campaign
  assert.equal(fsm.dispatch(GAME_EVENT.ENTER_BOSS_DIRECT), true);
  assert.equal(fsm.getState(), GAME_STATE.BOSS_COMBAT);
  assert.equal(fsm.dispatch(GAME_EVENT.BOSS_CORE_DESTROYED), true);
  assert.equal(fsm.dispatch(GAME_EVENT.BOSS_SUNK_FINAL), true);
  assert.equal(fsm.getState(), GAME_STATE.VICTORY);
  assert.equal(state.ended, true);
  assert.equal(state.canRetrySector, false);
  assert.ok(log.length >= 20);
});

test('FSM enforces death dive -> detonate -> game over -> retry and rejects illegal transitions', () => {
  const { state } = createGameState();
  const fsm = createGameFsm({ state });

  // Illegal events from TITLE are rejected cleanly
  assert.equal(fsm.canDispatch(GAME_EVENT.PAUSE_PHOTO), false);
  assert.equal(fsm.dispatch(GAME_EVENT.PAUSE_PHOTO), false);
  assert.equal(fsm.dispatch(GAME_EVENT.SHIELD_DEPLETED), false);
  assert.equal(fsm.dispatch(GAME_EVENT.BOSS_ARMED), false);
  assert.equal(fsm.getState(), GAME_STATE.TITLE);

  // Start direct boss (Policy 2A): enters BOSS_APPROACH -> BOSS_REVEAL -> BOSS_COMBAT; die in phase 2
  assert.equal(fsm.dispatch(GAME_EVENT.START_MISSION, { jumpToBoss: true }), true);
  assert.equal(fsm.getState(), GAME_STATE.BOSS_APPROACH);
  assert.equal(state.phase, 1);
  assert.equal(fsm.dispatch(GAME_EVENT.APPROACH_COMPLETE), true);
  assert.equal(fsm.getState(), GAME_STATE.BOSS_REVEAL);
  assert.equal(state.phase, 2);
  assert.equal(fsm.dispatch(GAME_EVENT.BOSS_ARMED), true);
  assert.equal(fsm.getState(), GAME_STATE.BOSS_COMBAT);
  assert.equal(state.phase, 2);

  assert.equal(fsm.dispatch(GAME_EVENT.SHIELD_DEPLETED), true);
  assert.equal(fsm.getState(), GAME_STATE.DYING_DIVE);
  assert.equal(state.phase, 2);
  assert.equal(state.dying, true);
  assert.equal(state.ended, true);
  assert.equal(state.shipDestroyed, false);
  assert.equal(state.cinematicCam, 'DEATH_CAM');
  assert.equal(fsm.dispatch(GAME_EVENT.PAUSE_PHOTO), true);
  assert.equal(fsm.getState(), GAME_STATE.PAUSED_PHOTO);
  assert.equal(fsm.dispatch(GAME_EVENT.RESUME_PHOTO), true);
  assert.equal(fsm.getState(), GAME_STATE.DYING_DIVE);

  assert.equal(fsm.dispatch(GAME_EVENT.DEATH_IMPACT), true);
  assert.equal(fsm.getState(), GAME_STATE.DYING_DETONATE);
  assert.equal(state.shipDestroyed, true);
  assert.equal(state.dying, true);

  assert.equal(fsm.dispatch(GAME_EVENT.DEATH_COMPLETE), true);
  assert.equal(fsm.getState(), GAME_STATE.GAME_OVER);
  assert.equal(state.dying, false);
  assert.equal(state.ended, true);
  assert.equal(state.canRetrySector, true);
  assert.equal(state.shipDestroyed, true);

  // Retry resets cleanly to STAGE_INTRO
  assert.equal(fsm.dispatch(GAME_EVENT.RETRY_SECTOR), true);
  assert.equal(fsm.getState(), GAME_STATE.STAGE_INTRO);
  assert.equal(state.ended, false);
  assert.equal(state.dying, false);
  assert.equal(state.shipDestroyed, false);
  assert.equal(state.canRetrySector, false);
  assert.equal(state.phase, 1);
});

test('PAUSED_PHOTO preserves returnState, returnStateTime, activePhase, shipDestroyed, freezes step(), and skips ledger overflow', () => {
  const { state } = createGameState();
  const fsm = createGameFsm({ state });

  // Universal Photo Mode matrix: all 11 gameplay states allow PAUSE_PHOTO; TITLE & PAUSED_PHOTO reject it
  assert.equal(fsm.canDispatch(GAME_EVENT.PAUSE_PHOTO), false);
  const gameplayStates = Object.values(GAME_STATE).filter(
    (s) => s !== GAME_STATE.TITLE && s !== GAME_STATE.PAUSED_PHOTO
  );
  assert.equal(gameplayStates.length, 11);
  for (const s of gameplayStates) {
    const tmp = createGameState().state;
    forceGameState(tmp, s);
    const f = createGameFsm({ state: tmp });
    assert.equal(f.getCaps().canPausePhoto, true, `${s} must have canPausePhoto=true`);
    assert.equal(f.dispatch(GAME_EVENT.PAUSE_PHOTO), true, `${s} must allow PAUSE_PHOTO`);
    assert.equal(f.getState(), GAME_STATE.PAUSED_PHOTO);
    assert.equal(f.canDispatch(GAME_EVENT.PAUSE_PHOTO), false, 'PAUSED_PHOTO must reject PAUSE_PHOTO');
    assert.equal(
      tmp.shipDestroyed,
      !getStateCaps(s).shipVisible,
      `shipDestroyed mismatch during PAUSED_PHOTO from ${s}`
    );
    assert.equal(f.dispatch(GAME_EVENT.RESUME_PHOTO), true);
    assert.equal(f.getState(), s);
  }

  // Allowed during STAGE_INTRO and preserves exact dwell time (returnStateTime)
  fsm.dispatch(GAME_EVENT.START_MISSION, { jumpToBoss: false });
  fsm.step(0.325);
  assert.equal(fsm.dispatch(GAME_EVENT.PAUSE_PHOTO), true);
  assert.equal(fsm.getState(), GAME_STATE.PAUSED_PHOTO);
  assert.equal(fsm.step(0.5), 0); // frozen while paused
  assert.equal(fsm.dispatch(GAME_EVENT.RESUME_PHOTO), true);
  assert.equal(fsm.getState(), GAME_STATE.STAGE_INTRO);
  assert.equal(fsm.getStateTime(), 0.325);
  assert.equal(state.transition.t, 0.325);

  // Allowed in CORRIDOR_PLAY -> returns to CORRIDOR_PLAY
  fsm.dispatch(GAME_EVENT.SKIP_TRANSITION);
  assert.equal(fsm.dispatch(GAME_EVENT.PAUSE_PHOTO), true);
  assert.equal(fsm.getState(), GAME_STATE.PAUSED_PHOTO);
  assert.equal(state.simPaused, true);
  assert.equal(state.phase, 1);
  assert.equal(fsm.step(0.5), 0); // frozen while paused
  assert.equal(fsm.dispatch(GAME_EVENT.RESUME_PHOTO), true);
  assert.equal(fsm.getState(), GAME_STATE.CORRIDOR_PLAY);
  assert.equal(state.simPaused, false);

  // 120 photo toggles must NOT overflow transition ledger (LEDGER_CAP = 96) or emit anomalies
  const ledgerBefore = fsm.getLedger().count;
  const anomaliesBefore = fsm.getLedger().anomalyCount;
  for (let i = 0; i < 120; i++) {
    assert.equal(fsm.dispatch(GAME_EVENT.PAUSE_PHOTO), true);
    assert.equal(fsm.dispatch(GAME_EVENT.RESUME_PHOTO), true);
  }
  assert.equal(fsm.getLedger().count, ledgerBefore);
  assert.equal(fsm.getLedger().overflowed, false);
  assert.equal(fsm.getLedger().anomalyCount, anomaliesBefore);

  // Allowed in BOSS_COMBAT -> returns to BOSS_COMBAT (phase 2 preserved)
  fsm.dispatch(GAME_EVENT.ENTER_BOSS_DIRECT);
  assert.equal(fsm.dispatch(GAME_EVENT.PAUSE_PHOTO), true);
  assert.equal(state.phase, 2);
  assert.equal(fsm.dispatch(GAME_EVENT.RESUME_PHOTO), true);
  assert.equal(fsm.getState(), GAME_STATE.BOSS_COMBAT);
  assert.equal(state.phase, 2);

  // SKIP_TRANSITION payload branch on BOSS_DEFEATED
  fsm.dispatch(GAME_EVENT.BOSS_CORE_DESTROYED);
  assert.equal(fsm.dispatch(GAME_EVENT.SKIP_TRANSITION, { hasNextStage: true }), true);
  assert.equal(fsm.getState(), GAME_STATE.STAGE_WARP);
  fsm.dispatch(GAME_EVENT.SKIP_TRANSITION);
  assert.equal(fsm.getState(), GAME_STATE.CORRIDOR_PLAY);

  fsm.dispatch(GAME_EVENT.ENTER_BOSS_DIRECT);
  fsm.dispatch(GAME_EVENT.BOSS_CORE_DESTROYED);
  assert.equal(fsm.dispatch(GAME_EVENT.SKIP_TRANSITION, { hasNextStage: false }), true);
  assert.equal(fsm.getState(), GAME_STATE.VICTORY);

  // Overflow history ring buffer (> 16 transitions) without allocating extra slots
  for (let i = 0; i < 20; i++) {
    state.simTime += 0.1;
    fsm.dispatch(GAME_EVENT.ENTER_SECTOR_DIRECT);
    fsm.dispatch(GAME_EVENT.ENTER_BOSS_DIRECT);
  }
  const hist = fsm.getHistory();
  assert.equal(hist.length, 16);
  assert.equal(hist[hist.length - 1].to, GAME_STATE.BOSS_COMBAT);
});

test('createFsmState, forceGameState, and createGameFsm tolerate bare state objects', () => {
  const bare = { simTime: 0 };
  const fsm = createGameFsm({ state: bare });
  assert.equal(fsm.getState(), GAME_STATE.TITLE);
  assert.equal(bare.started, false);

  const bare2 = {};
  forceGameState(bare2, GAME_STATE.PAUSED_PHOTO, { activePhase: 2, returnState: GAME_STATE.BOSS_COMBAT });
  assert.equal(bare2.fsm.current, GAME_STATE.PAUSED_PHOTO);
  assert.equal(bare2.phase, 2);
  assert.equal(bare2.simPaused, true);

  const custom = createFsmState(GAME_STATE.BOSS_COMBAT);
  assert.equal(custom.activePhase, 2);
  const s3 = { fsm: custom };
  syncStateFromFsm(s3);
  assert.equal(s3.phase, 2);
  assert.equal(s3.weaponsHold, false);
});

test('regression: forceGameState validates invalid nextState and returnState', () => {
  const state = {};
  forceGameState(state, 'INVALID_STATE', { returnState: 'ALSO_INVALID' });
  assert.equal(state.fsm.current, GAME_STATE.TITLE);
  assert.equal(state.fsm.returnState, null);

  forceGameState(state, GAME_STATE.PAUSED_PHOTO, { returnState: GAME_STATE.CORRIDOR_PLAY });
  assert.equal(state.fsm.current, GAME_STATE.PAUSED_PHOTO);
  assert.equal(state.fsm.returnState, GAME_STATE.CORRIDOR_PLAY);

  forceGameState(state, 'BAD_STATE', { returnState: 'BAD_RETURN' });
  assert.equal(state.fsm.current, GAME_STATE.TITLE);
  assert.equal(state.fsm.returnState, null);
});

function walkJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('SSOT invariant: zero direct writes to derived FSM state flags outside src/core/gameFsm.js', () => {
  const forbiddenWrite =
    /\bstate\.(started|ended|dying|shipDestroyed|canRetrySector|phase|simPaused|weaponsHold|cinematicCam)\s*=(?!=)|\bstate\.transition\.(active|seqId|t|dur)\s*=(?!=)/g;
  const violations = [];
  for (const file of walkJsFiles('src')) {
    const rel = path.relative(process.cwd(), file).replace(/\\/g, '/');
    if (rel === 'src/core/gameFsm.js') continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(forbiddenWrite)) {
      const line = src.slice(0, m.index).split('\n').length;
      violations.push(`${rel}:${line} -> ${m[0].trim()}`);
    }
  }
  assert.deepEqual(violations, []);
});
