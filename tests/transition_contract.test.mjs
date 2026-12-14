import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { auditSqliteReplays, collectTargets } from '../scripts/audit_transitions.mjs';

import { createDomMock } from './helpers/mocks.mjs';
import { FIXED_DT } from '../src/core/math.js';
import { GAME_STATE, GAME_EVENT, TRANSITIONS, createGameFsm, forceGameState } from '../src/core/gameFsm.js';
import {
  RUN_MODE,
  LEVEL_MILESTONE,
  DEATH_MILESTONE,
  TRANSITION_ANOMALY,
  LEDGER_CAP,
  createTransitionLedger,
  resetTransitionLedger,
  recordTransitionAnomaly,
  recordLedgerTransition,
  recordBossSubPhaseTransition,
  auditTransitionLedger,
  summarizeTransitionAuditForMeta,
  verifyTransitionMetaConsistency,
  getMinCanonicalVictoryTicks,
  decodeLevelMask,
  formatLevelMasksHex,
} from '../src/core/transitionContract.js';
import {
  LIVE_FLAG,
  encodeReplayBinary,
  decodeReplayBinary,
  scanReplayLifecycleFlags,
} from '../src/core/replayFormat.js';
import { hasExplicitDebugFlag } from '../src/core/debugGate.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';
import { bindInputHandlers } from '../src/input/keyboardMouse.js';
import { createTickInputQueue } from '../src/core/tickInputQueue.js';
import { readIbr2FileSync } from '../scripts/lib/read_ibr2.mjs';
import { verifyReplayHeadless } from '../scripts/st4d/solve_100pct.mjs';

function stepTicks(g, count) {
  for (let i = 0; i < count; i++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
  }
}

function getActiveBoss(g) {
  if (g.state.level === 3) return g.boaBoss;
  if (g.state.level === 2) return g.canyonBoss;
  return g.boss;
}

function defeatActiveBossLegitimately(g) {
  assert.equal(g.state.fsm.current, GAME_STATE.BOSS_COMBAT);
  const b = getActiveBoss(g);
  assert.equal(b.subPhase, 'A');
  // Destroy every shield generator via real Nova Bombs (triggers subPhase A -> B through collisions.js)
  let guard = 0;
  while (b.subPhase === 'A' && guard < 12) {
    guard++;
    for (let i = 0; i < b.shieldGens.length; i++) {
      if (b.shieldGens[i].alive) b.shieldGens[i].hp = 10;
    }
    g.state.bombs = 1;
    g.sim.triggerNovaBomb();
  }
  assert.equal(b.subPhase, 'B');
  // Destroy core via real Nova Bomb (triggers BOSS_CORE_DESTROYED -> BOSS_DEFEATED)
  b.coreHp = 10;
  g.state.bombs = 1;
  g.sim.triggerNovaBomb();
  assert.equal(g.state.fsm.current, GAME_STATE.BOSS_DEFEATED);
}

test('Static FSM graph removes illegal STAGE_INTRO -> BOSS_APPROACH shortcut and covers all 13 states', () => {
  assert.equal(TRANSITIONS[GAME_STATE.STAGE_INTRO][GAME_EVENT.PHASE1_COMPLETE], undefined);
  assert.equal(TRANSITIONS[GAME_STATE.STAGE_INTRO][GAME_EVENT.INTRO_COMPLETE], GAME_STATE.CORRIDOR_PLAY);
  assert.equal(Object.keys(TRANSITIONS).length, 13);
});

test('Full 3-level campaign (S1 -> S2 -> S3 -> VICTORY) passes every state & transition with zero skips', () => {
  const g = createHeadlessGame({ seed: 4242 });
  g.sim.setStrictTransitions(true);
  g.sim.startMission({ startLevel: 1 });
  assert.equal(g.state.fsm.current, GAME_STATE.STAGE_INTRO);

  // S1: STAGE_INTRO (0.55s) -> CORRIDOR_PLAY
  stepTicks(g, 35);
  assert.equal(g.state.fsm.current, GAME_STATE.CORRIDOR_PLAY);
  assert.equal(g.state.level, 1);

  for (let expectedLevel = 1; expectedLevel <= 3; expectedLevel++) {
    assert.equal(g.state.level, expectedLevel);
    assert.equal(g.state.fsm.current, GAME_STATE.CORRIDOR_PLAY);
    // Advance corridor safely to boss approach trigger (zero invuln death)
    g.state.invulnTimer = 99;
    g.state.phaseTimer = g.state.phase1Duration - 3.05;
    stepTicks(g, 10);
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_APPROACH);

    // BOSS_APPROACH (3.0s) -> BOSS_REVEAL
    stepTicks(g, 185);
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_REVEAL);

    // BOSS_REVEAL (2.3s) -> BOSS_COMBAT
    stepTicks(g, 145);
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_COMBAT);

    // BOSS_COMBAT (A -> B) -> BOSS_DEFEATED
    defeatActiveBossLegitimately(g);

    // BOSS_DEFEATED (2.8s) -> STAGE_WARP (S1/S2) or VICTORY (S3)
    stepTicks(g, 175);
    if (expectedLevel < 3) {
      assert.equal(g.state.fsm.current, GAME_STATE.STAGE_WARP);
      assert.equal(g.state.level, expectedLevel + 1);
      // STAGE_WARP (1.8s) -> CORRIDOR_PLAY
      stepTicks(g, 115);
      assert.equal(g.state.fsm.current, GAME_STATE.CORRIDOR_PLAY);
    } else {
      assert.equal(g.state.fsm.current, GAME_STATE.VICTORY);
    }
  }

  const audit = g.sim.getTransitionAudit();
  assert.equal(audit.ok, true, `Campaign audit failed: ${JSON.stringify(audit)}`);
  assert.equal(audit.runMode, RUN_MODE.CAMPAIGN);
  assert.equal(audit.masksHex, '1fd-1fe-2fe');
  assert.equal(audit.skippedCount, 0);
  assert.equal(audit.debugBypassed, false);
  assert.equal(audit.anomalyCount, 0);
  assert.equal(audit.missingByLevel.length, 0);
  assert.ok(audit.transitionCount >= 24);
  const meta = summarizeTransitionAuditForMeta(audit);
  assert.equal(meta.ok, true);
  assert.equal(meta.masksHex, '1fd-1fe-2fe');
  assert.equal(verifyTransitionMetaConsistency(audit, meta).ok, true);
});

test('Policy 2A: Boss Direct Drop on S1, S2, S3 traverses BOSS_APPROACH -> BOSS_REVEAL -> BOSS_COMBAT cleanly', () => {
  for (const lvl of [1, 2, 3]) {
    const g = createHeadlessGame({ seed: 100 + lvl });
    g.sim.setStrictTransitions(true);
    g.sim.startMission({ startLevel: lvl, jumpToBoss: true });
    assert.equal(g.state.level, lvl);
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_APPROACH);

    stepTicks(g, 185);
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_REVEAL);
    assert.equal(g.state.cinematicCam, 'ORBIT_BOSS');

    stepTicks(g, 145);
    assert.equal(g.state.fsm.current, GAME_STATE.BOSS_COMBAT);

    defeatActiveBossLegitimately(g);
    stepTicks(g, 175);
    if (lvl === 3) {
      assert.equal(g.state.fsm.current, GAME_STATE.VICTORY);
    } else {
      assert.equal(g.state.fsm.current, GAME_STATE.STAGE_WARP);
      assert.equal(g.state.level, lvl + 1);
    }

    const audit = g.sim.getTransitionAudit();
    assert.equal(audit.ok, true, `Boss direct S${lvl} failed: ${JSON.stringify(audit)}`);
    assert.equal(audit.runMode, RUN_MODE.BOSS_DIRECT);
    assert.equal(audit.skippedCount, 0);
    assert.equal(audit.debugBypassed, false);
  }
});

test('Death -> Detonate -> Game Over -> Retry Sector preserves prior S1 milestones across S2 retry', () => {
  const g = createHeadlessGame({ seed: 777 });
  g.sim.startMission({ startLevel: 1 });
  stepTicks(g, 35); // STAGE_INTRO -> CORRIDOR_PLAY
  g.state.invulnTimer = 99;
  g.state.phaseTimer = g.state.phase1Duration - 3.05;
  stepTicks(g, 10 + 185 + 145); // -> BOSS_COMBAT S1
  defeatActiveBossLegitimately(g);
  stepTicks(g, 175 + 115); // -> S2 CORRIDOR_PLAY
  assert.equal(g.state.level, 2);
  assert.equal(g.state.fsm.current, GAME_STATE.CORRIDOR_PLAY);

  // Die in S2 corridor via lethal enemy bolt
  g.state.invulnTimer = 0;
  g.state.phaseInvulnTimer = 0;
  g.state.shield = 5;
  const bolt = g.arenas.projectilePool.acquire();
  bolt.fromPlayer = false;
  bolt.damage = 20;
  bolt.life = 2;
  bolt.vel.set(0, 0, 50);
  bolt.prevPos.copy(g.kin.shipPos);
  bolt.currPos.copy(g.kin.shipPos);
  stepTicks(g, 1);
  assert.equal(g.state.fsm.current, GAME_STATE.DYING_DIVE);
  stepTicks(g, 160);
  assert.equal(g.state.fsm.current, GAME_STATE.GAME_OVER);

  const deathAudit = g.sim.getTransitionAudit();
  assert.equal(deathAudit.ok, true, `Death audit failed: ${JSON.stringify(deathAudit)}`);
  assert.equal(
    deathAudit.deathMask &
      (DEATH_MILESTONE.DYING_DIVE | DEATH_MILESTONE.DYING_DETONATE | DEATH_MILESTONE.GAME_OVER),
    DEATH_MILESTONE.DYING_DIVE | DEATH_MILESTONE.DYING_DETONATE | DEATH_MILESTONE.GAME_OVER
  );

  // Retry sector 2 -> preserves S1 full mask (0x1fd) and records RETRY_SECTOR
  g.sim.retrySector();
  assert.equal(g.state.level, 2);
  assert.equal(g.state.fsm.current, GAME_STATE.STAGE_INTRO);
  const retryAudit = g.sim.getTransitionAudit();
  assert.equal(retryAudit.levelMasks[0], 0x1fd);
  assert.ok((retryAudit.deathMask & DEATH_MILESTONE.RETRY_SECTOR) !== 0);
  assert.equal(retryAudit.ok, true);
});

test('Guards detect and reject skipTransition, debug jump, short dwell, invalid level step, and meta forgery', () => {
  const g = createHeadlessGame({ seed: 99 });
  g.sim.startMission({ startLevel: 1 });
  g.sim.skipTransition();
  const skipAudit = g.sim.getTransitionAudit();
  assert.equal(skipAudit.ok, false);
  assert.equal(skipAudit.skippedCount, 1);
  assert.equal(skipAudit.anomalies[0].code, TRANSITION_ANOMALY.TRANSITION_SKIPPED);

  // Debug jump
  const g2 = createHeadlessGame({ seed: 99 });
  g2.sim.startMission({ startLevel: 1 });
  g2.sim.enterPhase2Boss(1);
  const dbgAudit = g2.sim.getTransitionAudit();
  assert.equal(dbgAudit.ok, false);
  assert.equal(dbgAudit.debugBypassed, true);
  assert.ok(dbgAudit.anomalies.some((a) => a.code === TRANSITION_ANOMALY.DEBUG_BYPASS));

  // Strict mode throws immediately on bypass or short dwell
  const g3 = createHeadlessGame({ seed: 99 });
  g3.sim.setStrictTransitions(true);
  g3.sim.startMission({ startLevel: 1 });
  assert.throws(() => g3.sim.skipTransition(), /TRANSITION_SKIPPED/);

  // Direct contract anomaly checks: short dwell, invalid level step, overflow, missing death sequence
  const ledger = createTransitionLedger();
  resetTransitionLedger(ledger, { runMode: RUN_MODE.CAMPAIGN, startLevel: 1 });
  recordLedgerTransition(ledger, {
    from: GAME_STATE.STAGE_INTRO,
    to: GAME_STATE.CORRIDOR_PLAY,
    event: GAME_EVENT.INTRO_COMPLETE,
    fromLevel: 1,
    toLevel: 1,
    simTime: 0.1,
    dwellSec: 0.1,
  });
  recordLedgerTransition(ledger, {
    from: GAME_STATE.BOSS_DEFEATED,
    to: GAME_STATE.STAGE_WARP,
    event: GAME_EVENT.BOSS_SUNK_NEXT_STAGE,
    fromLevel: 1,
    toLevel: 3,
    simTime: 2.0,
    dwellSec: 2.8,
  });
  recordLedgerTransition(ledger, {
    from: GAME_STATE.BOSS_DEFEATED,
    to: GAME_STATE.VICTORY,
    event: GAME_EVENT.BOSS_SUNK_FINAL,
    fromLevel: 2,
    toLevel: 2,
    simTime: 3.0,
    dwellSec: 2.8,
  });
  const bad = auditTransitionLedger(ledger, { endState: GAME_STATE.VICTORY, endLevel: 3 });
  assert.equal(bad.ok, false);
  assert.ok(bad.anomalies.some((a) => a.code === TRANSITION_ANOMALY.SHORT_DWELL));
  assert.ok(bad.anomalies.some((a) => a.code === TRANSITION_ANOMALY.INVALID_LEVEL_STEP));
  assert.ok(bad.missingByLevel.length > 0);

  // Meta tampering cross-check
  const forgedMeta = { ok: true, masksHex: '1fd-1fe-2fe', endState: 'VICTORY', runMode: 'campaign' };
  const cross = verifyTransitionMetaConsistency(bad, forgedMeta);
  assert.equal(cross.checked, true);
  assert.equal(cross.ok, false);
  assert.ok(cross.mismatches.length >= 2);

  // Null ledger & overflow edge cases
  assert.equal(auditTransitionLedger(null).ok, false);
  const ovLedger = createTransitionLedger();
  for (let i = 0; i < LEDGER_CAP + 3; i++) {
    recordBossSubPhaseTransition(ovLedger, 1, 'A', i * 0.1);
  }
  assert.equal(ovLedger.overflowed, true);
  assert.ok(auditTransitionLedger(ovLedger).anomalies.some((a) => a.code === TRANSITION_ANOMALY.LEDGER_OVERFLOW));
  recordTransitionAnomaly(ovLedger, TRANSITION_ANOMALY.ILLEGAL_DISPATCH, 'manual', 1, 1);
  assert.equal(decodeLevelMask(LEVEL_MILESTONE.STAGE_INTRO | LEVEL_MILESTONE.FINAL_VICTORY).length, 2);
  assert.equal(formatLevelMasksHex([0x1fd, 0x1fe, 0x2fe]), '1fd-1fe-2fe');
  assert.ok(getMinCanonicalVictoryTicks(1, RUN_MODE.CAMPAIGN) > 9000);
  assert.ok(getMinCanonicalVictoryTicks(3, RUN_MODE.BOSS_DIRECT) >= 480);
});

test('Policy 1A: keyboard Space and Shift+B are locked in normal play and Shift+B only unlocks with ?debug=1', () => {
  createDomMock();
  const { state, kin, keys } = createHeadlessGame({ seed: 1 });
  const q = createTickInputQueue();
  let skips = 0;
  let jumps = 0;
  const fakeWin = {
    location: { hostname: 'localhost', search: '' },
    innerWidth: 1280,
    innerHeight: 720,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    dispatch(type, ev) {
      for (const fn of this.listeners.get(type) || []) fn(ev);
    },
    document: { addEventListener() {} },
  };
  bindInputHandlers({
    state,
    kin,
    keys,
    renderer: { domElement: { addEventListener() {} } },
    sound: { init() {}, playUiClick() {} },
    sim: {
      skipTransition: () => skips++,
      enterPhase2Boss: () => jumps++,
      triggerNovaBomb() {},
      releaseHomingLock() {},
    },
    photo: { togglePhotoMode() {} },
    tickInputQueue: q,
    win: fakeWin,
  });

  // Even on localhost without ?debug=1, Space does NOT skip and Shift+B does NOT jump to boss
  assert.equal(hasExplicitDebugFlag(fakeWin.location), false);
  forceGameState(state, GAME_STATE.BOSS_APPROACH);
  fakeWin.dispatch('keydown', { code: 'Space', repeat: false, preventDefault() {} });
  fakeWin.dispatch('keydown', { code: 'KeyB', shiftKey: true, repeat: false, preventDefault() {} });
  const normalFlags = q.commitLiveTick({
    steerX: 0,
    steerY: 0,
    bank: 0,
    boost: 0,
    brake: 0,
    state,
    sim: { enterPhase2Boss: () => jumps++, skipTransition: () => skips++ },
  });
  assert.equal((normalFlags & LIVE_FLAG.SKIP_TRANSITION) !== 0, false);
  assert.equal((normalFlags & LIVE_FLAG.BOSS_DEBUG_JUMP) !== 0, false);
  assert.equal(skips, 0);
  assert.equal(jumps, 0);

  // With explicit ?debug=1, Shift+B unlocks debug jump (while Space still does not skip)
  fakeWin.location.search = '?debug=1';
  assert.equal(hasExplicitDebugFlag(fakeWin.location), true);
  fakeWin.dispatch('keydown', { code: 'Space', repeat: false, preventDefault() {} });
  fakeWin.dispatch('keydown', { code: 'KeyB', shiftKey: true, repeat: false, preventDefault() {} });
  const debugFlags = q.commitLiveTick({
    steerX: 0,
    steerY: 0,
    bank: 0,
    boost: 0,
    brake: 0,
    state,
    sim: { enterPhase2Boss: () => jumps++, skipTransition: () => skips++ },
  });
  assert.equal((debugFlags & LIVE_FLAG.SKIP_TRANSITION) !== 0, false);
  assert.equal((debugFlags & LIVE_FLAG.BOSS_DEBUG_JUMP) !== 0, true);
  assert.equal(jumps, 1);
});

test('Static binary flag scanner & headless verifier catch injected SKIP_TRANSITION and BOSS_DEBUG_JUMP flags', () => {
  const n = 120;
  const flags = new Uint16Array(n);
  flags[10] = LIVE_FLAG.SKIP_TRANSITION;
  flags[50] = LIVE_FLAG.BOSS_DEBUG_JUMP;
  flags[80] = LIVE_FLAG.RETRY_SECTOR;
  const bin = encodeReplayBinary({
    seed: 123,
    startLevel: 1,
    totalTicks: n,
    sx: new Int16Array(n),
    sy: new Int16Array(n),
    boost: new Uint8Array(n),
    brake: new Uint8Array(n),
    flags,
    meta: { transitionAudit: { ok: true, masksHex: '1fd-1fe-2fe', endState: 'VICTORY', runMode: 'campaign' } },
  });
  const decoded = decodeReplayBinary(bin);
  const scan = scanReplayLifecycleFlags(decoded.flags, decoded.totalTicks);
  assert.deepEqual(scan, { skipTicks: 1, debugJumpTicks: 1, retryTicks: 1 });

  const res = verifyReplayHeadless(decoded);
  assert.equal(res.transitionAudit.ok, false);
  assert.equal(res.metaCheck.ok, false);
  assert.equal(res.flagScan.skipTicks, 1);
  assert.equal(res.flagScan.debugJumpTicks, 1);
});

test('Committed campaign.ibr2 passes headless transition audit across S1, S2, and S3 with 0 anomalies', () => {
  const data = readIbr2FileSync('replays/campaign.ibr2');
  const { transitionAudit, flagScan, metaCheck } = verifyReplayHeadless(data);
  assert.equal(transitionAudit.ok, true);
  assert.equal(transitionAudit.masksHex, '1fd-1fe-2fe');
  assert.equal(flagScan.skipTicks, 0);
  assert.equal(flagScan.debugJumpTicks, 0);
  assert.equal(metaCheck.ok, true);
  assert.equal(createGameFsm({ state: { level: 1 } }).getLedger().startLevel, 1);
});

test('audit_transitions recursively scans sharded dirs and audits SQLite snapshots with path-traversal guard', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-audit-prod-'));
  try {
    const shardDir = path.join(tmp, 'replays', 'ab');
    fs.mkdirSync(shardDir, { recursive: true });
    const n = 45;
    const bin = encodeReplayBinary({
      seed: 777,
      startLevel: 1,
      totalTicks: n,
      sx: new Int16Array(n),
      sy: new Int16Array(n),
      boost: new Uint8Array(n),
      brake: new Uint8Array(n),
      flags: new Uint16Array(n),
      meta: { endFsm: 'CORRIDOR_PLAY', finalScore: 0 },
    });
    const expectedScore = verifyReplayHeadless(decodeReplayBinary(bin)).actual.score;
    const relPath = 'replays/ab/abc123.ibr2';
    fs.writeFileSync(path.join(tmp, relPath), bin);

    assert.deepEqual(collectTargets([path.join(tmp, 'replays')]), [path.join(tmp, relPath)]);

    const outsidePath = path.join(os.tmpdir(), `ib-audit-outside-${Date.now()}.ibr2`);
    fs.writeFileSync(outsidePath, bin);
    const symRelPath = 'replays/ab/sym_escape.ibr2';
    fs.symlinkSync(outsidePath, path.join(tmp, symRelPath));

    const dbPath = path.join(tmp, 'telemetry.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE replays (
      id TEXT, run_id TEXT, created_at TEXT, app_version TEXT, git_sha TEXT,
      sector_id INTEGER, outcome TEXT, score INTEGER, total_ticks INTEGER, file_relpath TEXT
    )`);
    const ins = db.prepare('INSERT INTO replays VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    ins.run(
      'r_ok_01',
      'run_1',
      '2026-12-14T10:00:00Z',
      '0.22.0',
      'ce27514',
      1,
      'CORRIDOR_PLAY',
      expectedScore,
      n,
      relPath
    );
    ins.run('r_tr_02', 'run_2', '2026-12-14T09:00:00Z', '0.22.0', 'ce27514', 1, 'ABORT', 0, n, '../escape.ibr2');
    ins.run('r_sym_03', 'run_3', '2026-12-14T08:00:00Z', '0.22.0', 'ce27514', 1, 'ABORT', 0, n, symRelPath);
    db.close();

    try {
      const reports = auditSqliteReplays(dbPath, tmp);
      assert.equal(reports.length, 3);
      assert.equal(reports[0].id, 'r_ok_01');
      assert.equal(reports[0].ok, true);
      assert.equal(reports[0].missingBlob, false);
      assert.equal(reports[0].scoreParity, true);
      assert.equal(reports[1].id, 'r_tr_02');
      assert.equal(reports[1].missingBlob, true);
      assert.equal(reports[1].ok, false);
      assert.equal(reports[2].id, 'r_sym_03');
      assert.equal(reports[2].missingBlob, true);
      assert.equal(reports[2].ok, false);
    } finally {
      fs.rmSync(outsidePath, { force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
