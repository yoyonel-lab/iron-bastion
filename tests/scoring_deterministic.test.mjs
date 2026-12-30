import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOSS_VICTORY_SCORE,
  COMBO_KILLS_PER_TIER,
  COMBO_MAX_MULT,
  COMBO_WINDOW_SEC,
  DEFLECT_BONUS_PTS,
  DEFLECT_COMBO_EXTEND_SEC,
  NO_HIT_BONUS_PTS,
  NO_HIT_MIN_SCORE,
  SCORE_BARBETTE,
  SCORE_SHIELD_GEN,
  SCORING_TUNING_TABLE,
  UNUSED_BOMB_BONUS_PTS,
  awardComboKill,
  awardDeflect,
  awardSectorEndBonuses,
  computeComboMult,
  resetSectorScoring,
  stepComboTimer,
} from '../src/core/scoringSpec.js';
import { FIXED_DT } from '../src/core/math.js';
import path from 'node:path';
import { createGameState } from '../src/gameplay/state.js';
import { computeMissionReport } from '../src/ui/statusStrings.js';
import { createHudOverlays } from '../src/ui/hudOverlays.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';
import { readIbr2FileSync } from '../scripts/lib/read_ibr2.mjs';
import { createIbr2Player } from '../src/core/replay.js';
import { createDomMock } from './helpers/mocks.mjs';

const parseNum = (s) => Number(String(s).replace(/[^\d]/g, ''));

test('scoringSpec constants and combo tier thresholds 1..15 kills + 3.5s decay', () => {
  assert.equal(Object.isFrozen(SCORING_TUNING_TABLE), true);
  assert.equal(SCORE_SHIELD_GEN, 1200);
  assert.equal(SCORE_BARBETTE, 600);
  assert.equal(BOSS_VICTORY_SCORE, 5000);
  assert.equal(NO_HIT_BONUS_PTS, 2000);
  assert.equal(NO_HIT_MIN_SCORE, 500);
  assert.equal(DEFLECT_BONUS_PTS, 150);
  assert.equal(DEFLECT_COMBO_EXTEND_SEC, 1.5);
  assert.equal(UNUSED_BOMB_BONUS_PTS, 500);
  assert.equal(COMBO_WINDOW_SEC, 3.5);
  assert.equal(COMBO_KILLS_PER_TIER, 3);
  assert.equal(COMBO_MAX_MULT, 4);

  const expectedMults = [1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4];
  const { state } = createGameState();
  resetSectorScoring(state);
  let bonusSum = 0;
  for (let i = 1; i <= 15; i++) {
    assert.equal(computeComboMult(i), expectedMults[i - 1]);
    const awarded = awardComboKill(state, 100);
    assert.equal(awarded, 100 * expectedMults[i - 1]);
    assert.equal(state.comboMult, expectedMults[i - 1]);
    assert.equal(state.comboTimer, COMBO_WINDOW_SEC);
    bonusSum += awarded - 100;
  }
  assert.equal(state.bestCombo, COMBO_MAX_MULT);
  assert.equal(state.runStats.comboBonusPts, bonusSum);
  assert.equal(state.score, 1500 + bonusSum);

  // Decay strictly resets after 3.5 s
  stepComboTimer(state, 3.4);
  assert.equal(state.comboMult, COMBO_MAX_MULT);
  assert.equal(state.comboKills, 15);
  stepComboTimer(state, 0.2);
  assert.equal(state.comboTimer, 0);
  assert.equal(state.comboKills, 0);
  assert.equal(state.comboMult, 1);
  // Negative dt cannot extend timer
  stepComboTimer(state, -5);
  assert.equal(state.comboTimer, 0);
});

test('scoringSpec anti-milking property test: 120 adversarial deflect sequences', () => {
  let seed = 0x51a7c0de;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let trial = 0; trial < 120; trial++) {
    const { state } = createGameState();
    resetSectorScoring(state);
    // Prime an active combo with random kills
    const kills = 1 + Math.floor(rand() * 10);
    for (let k = 0; k < kills; k++) awardComboKill(state, 100);
    let expectedBossDeflects = 0;
    let expectedDeflects = 0;
    for (let step = 0; step < 12; step++) {
      stepComboTimer(state, rand() * 1.4);
      const timerBefore = state.comboTimer;
      const killsBefore = state.comboKills;
      const scoreBefore = state.score;
      const isBossBolt = rand() < 0.5;
      const awarded = awardDeflect(state, isBossBolt);
      expectedDeflects++;
      if (isBossBolt) expectedBossDeflects++;
      // Flat +150 never multiplied
      assert.equal(awarded, DEFLECT_BONUS_PTS);
      assert.equal(state.score, scoreBefore + DEFLECT_BONUS_PTS);
      if (isBossBolt) {
        // Anti-milking: boss bolt deflect NEVER extends or refreshes comboTimer
        assert.equal(state.comboTimer, timerBefore);
        assert.equal(state.comboKills, killsBefore);
      } else if (killsBefore > 0 && timerBefore > 0) {
        assert.equal(state.comboTimer, Math.min(COMBO_WINDOW_SEC, timerBefore + DEFLECT_COMBO_EXTEND_SEC));
      } else {
        assert.equal(state.comboTimer, 0);
      }
    }
    assert.equal(state.runStats.deflects, expectedDeflects);
    assert.equal(state.runStats.bossDeflects, expectedBossDeflects);
    assert.equal(state.runStats.deflectBonusPts, expectedDeflects * DEFLECT_BONUS_PTS);
  }
});

test('sector end bonuses, breakdown exact sum (0 divergence), and multiplier scope', () => {
  const { state } = createGameState();
  resetSectorScoring(state);
  // Below NO_HIT_MIN_SCORE (500): no No-Hit bonus
  awardComboKill(state, 100);
  const lowRes = awardSectorEndBonuses(state);
  assert.equal(lowRes.noHitBonus, 0);
  assert.equal(lowRes.unusedBombBonus, 3 * UNUSED_BOMB_BONUS_PTS);

  // Full clean sector with combo kills, barbettes, shield gens, deflects, flat boss victory
  const s2 = createGameState().state;
  s2.bombs = 2;
  resetSectorScoring(s2);
  awardComboKill(s2, 100); // x1
  awardComboKill(s2, 100); // x1
  awardComboKill(s2, 100); // x2 -> 200
  awardComboKill(s2, SCORE_BARBETTE); // x2 -> 1200
  awardComboKill(s2, SCORE_SHIELD_GEN); // x2 -> 2400
  awardDeflect(s2, false); // +150 flat
  awardDeflect(s2, true); // +150 flat
  s2.score += BOSS_VICTORY_SCORE; // +5000 flat
  s2.runStats.bossesDefeated = 1;
  s2.runStats.enemiesKilled = 3;
  s2.runStats.barbettesDestroyed = 1;
  s2.runStats.gensDestroyed = 1;
  const endRes = awardSectorEndBonuses(s2);
  assert.equal(endRes.noHitBonus, NO_HIT_BONUS_PTS);
  assert.equal(endRes.unusedBombBonus, 2 * UNUSED_BOMB_BONUS_PTS);
  assert.equal(endRes.totalBonus, NO_HIT_BONUS_PTS + 2 * UNUSED_BOMB_BONUS_PTS);

  const report = computeMissionReport({
    victory: true,
    level: 1,
    score: s2.score,
    runStats: s2.runStats,
    bestCombo: s2.bestCombo,
    damageTaken: s2.runStats.damageTaken,
    bombsLeft: s2.bombs,
  });
  const bd = report.breakdown;
  const sum =
    parseNum(bd.baseText) +
    parseNum(bd.comboText) +
    parseNum(bd.deflectText) +
    parseNum(bd.noHitText) +
    parseNum(bd.bombsText) +
    parseNum(bd.bossText);
  assert.equal(sum, s2.score);
  assert.equal(parseNum(bd.bossText), BOSS_VICTORY_SCORE);
  assert.equal(parseNum(bd.deflectText), 2 * DEFLECT_BONUS_PTS);
  assert.equal(parseNum(bd.noHitText), NO_HIT_BONUS_PTS);
  assert.equal(parseNum(bd.bombsText), 2 * UNUSED_BOMB_BONUS_PTS);
  assert.equal(parseNum(bd.comboText), s2.runStats.comboBonusPts);

  // Taking damage disqualifies No-Hit bonus
  const s3 = createGameState().state;
  s3.bombs = 0;
  resetSectorScoring(s3);
  s3.score = 1000;
  s3.sectorDamageTaken = 12;
  const hitRes = awardSectorEndBonuses(s3);
  assert.equal(hitRes.noHitBonus, 0);
  assert.equal(hitRes.unusedBombBonus, 0);
  assert.equal(hitRes.totalBonus, 0);
});

test('60 Hz deterministic simulation replay parity (0 ULP) with real combat scoring active', () => {
  const s1Path = path.resolve(import.meta.dirname, '..', 'replays', 'sector1.ibr2');
  const s1Data = readIbr2FileSync(s1Path);
  const runOnce = () => {
    const g = createHeadlessGame({ seed: s1Data.seed });
    const player = createIbr2Player(s1Data);
    g.sim.startMission({ startLevel: s1Data.startLevel, jumpToBoss: false });
    for (let tick = 0; tick < s1Data.totalTicks; tick++) {
      if (tick > 0) g.sim.syncActiveBossMatrices();
      player.applyTick(g.keys, g.state, g.sim);
      g.sim.savePrevState();
      g.sim.stepPhysics(FIXED_DT);
      g.sim.outbox.clear();
    }
    return {
      score: g.state.score,
      enemiesKilled: g.state.runStats.enemiesKilled,
      bestCombo: g.state.bestCombo,
      comboBonusPts: g.state.runStats.comboBonusPts,
      noHitBonusPts: g.state.runStats.noHitBonusPts,
      unusedBombBonusPts: g.state.runStats.unusedBombBonusPts,
      deflects: g.state.runStats.deflects,
      sectorDamageTaken: g.state.sectorDamageTaken,
    };
  };
  const a = runOnce();
  const b = runOnce();
  assert.deepEqual(a, b);
  assert.ok(a.enemiesKilled > 0, 'Replay must kill real enemies');
  assert.ok(a.comboBonusPts > 0, 'Replay must accumulate real combo multiplier bonus');
  assert.ok(a.bestCombo >= 2, 'Replay must reach >= x2 combo');
  assert.equal(
    a.noHitBonusPts,
    a.sectorDamageTaken === 0 ? NO_HIT_BONUS_PTS : 0,
    'No-Hit bonus must match exact sectorDamageTaken === 0 condition'
  );
  assert.ok(a.unusedBombBonusPts > 0, '0-bomb sector1 replay must earn unused bomb bonus');
});

test('triggerBossVictory enforces NO_HIT_MIN_SCORE before adding BOSS_VICTORY_SCORE (jumpToBoss 0-kill guard)', () => {
  const g = createHeadlessGame({ seed: 42 });
  g.sim.enterPhase2Boss(1);
  // 0 kills and 0 score delta before defeating boss core directly
  assert.equal(g.state.score, 0);
  assert.equal(g.state.sectorDamageTaken, 0);
  g.state.bombs = 1;
  // Destroy boss core directly via simulation
  g.boss.subPhase = 'B';
  g.boss.coreHp = 1;
  // Step one bolt or invoke boss core destruction through triggerBossVictory indirectly via core HP check:
  // Use collisions or spawn bolt at core, or check via missionDirector trigger:
  // Fire a homing bolt or damage core via boss.coreHp=0? Use real player bolt at core!
  const p = g.arenas.projectilePool.acquire();
  g.boss.bridgeCoreGroup.getWorldPosition(p.currPos);
  p.prevPos.copy(p.currPos);
  p.prevPos.z += 2;
  p.vel.set(0, 0, -100);
  p.fromPlayer = true;
  p.isRicochet = false;
  p.homing = false;
  p.damage = 50;
  p.life = 1;
  g.sim.syncActiveBossMatrices();
  g.sim.stepPhysics(FIXED_DT);
  assert.equal(g.state.runStats.bossesDefeated, 1);
  assert.equal(g.state.runStats.noHitBonusPts, 0, '0-kill jumpToBoss win must NOT earn No-Hit bonus');
  assert.equal(g.state.runStats.unusedBombBonusPts, UNUSED_BOMB_BONUS_PTS);
  assert.equal(g.state.score, BOSS_VICTORY_SCORE + UNUSED_BOMB_BONUS_PTS);
});

test('buildScoreBreakdown clamps unconditionally so components never exceed total', () => {
  const report = computeMissionReport({
    victory: true,
    level: 1,
    score: 1000,
    bestCombo: 4,
    runStats: {
      bossesDefeated: 1,
      comboBonusPts: 900,
      deflectBonusPts: 300,
      noHitBonusPts: 2000,
      unusedBombBonusPts: 1500,
      deflects: 2,
    },
  });
  const bd = report.breakdown;
  const sum =
    parseNum(bd.baseText) +
    parseNum(bd.comboText) +
    parseNum(bd.deflectText) +
    parseNum(bd.noHitText) +
    parseNum(bd.bombsText) +
    parseNum(bd.bossText);
  assert.equal(sum, 1000);
});

test('HUD NO-HIT badge toggles purely from simulation state flags', () => {
  createDomMock();
  const overlays = createHudOverlays({ doc: document, win: window, nav: {} });
  const badge = document.getElementById('hud-nohit-badge');
  const state = {
    simTime: 0.1,
    score: 0,
    shield: 100,
    started: false,
    ended: false,
    attractMode: false,
    comboMult: 1,
    bestCombo: 1,
    sectorDamageTaken: 0,
  };
  const step = () =>
    overlays.update({
      state,
      arenas: null,
      activeBoss: null,
      camera: null,
      sectorTagKey: '1:CORRIDOR:0',
      isBossUi: false,
      isBossCombat: false,
      isCoreExposed: false,
    });

  step();
  assert.equal(badge.classList.contains('is-hidden'), true);
  state.started = true;
  state.simTime += 0.1;
  step();
  assert.equal(badge.classList.contains('is-hidden'), false);
  state.attractMode = true;
  state.simTime += 0.1;
  step();
  assert.equal(badge.classList.contains('is-hidden'), true);
  state.attractMode = false;
  state.sectorDamageTaken = 10;
  state.simTime += 0.1;
  step();
  assert.equal(badge.classList.contains('is-hidden'), true);
  state.sectorDamageTaken = 0;
  state.ended = true;
  state.simTime += 0.1;
  step();
  assert.equal(badge.classList.contains('is-hidden'), true);
});

test('retrySector preserves cumulative runStats damage/survival fields while resetting per-sector NO-HIT state', () => {
  const g = createHeadlessGame({ seed: 77 });
  g.sim.startMission({ startLevel: 1, jumpToBoss: false });
  g.state.runStats.damageTaken = 80;
  g.state.runStats.deaths = 1;
  g.state.runStats.bombsUsed = 1;
  g.state.runStats.minShield = 20;
  g.state.sectorDamageTaken = 80;

  g.sim.retrySector();

  assert.ok(g.state.runStats.damageTaken >= 80, 'Cumulative damageTaken must persist across retrySector');
  assert.equal(g.state.runStats.deaths, 1, 'Cumulative deaths must persist across retrySector');
  assert.equal(g.state.runStats.bombsUsed, 1, 'Cumulative bombsUsed must persist across retrySector');
  assert.equal(g.state.runStats.minShield, 20, 'Cumulative minShield must persist across retrySector');
  assert.equal(g.state.sectorDamageTaken, 0, 'Per-sector sectorDamageTaken must reset on retrySector');

  const report = computeMissionReport({
    victory: true,
    level: 1,
    score: g.state.score,
    runStats: {
      ...g.state.runStats,
      bombsUsed: 0,
      enemiesSpawned: 10,
      enemiesKilled: 10,
      ringsSpawned: 0,
      ringsCollected: 0,
    },
    bestCombo: g.state.bestCombo,
    damageTaken: g.state.runStats.damageTaken,
    bombsLeft: 3,
  });
  assert.equal(report.rank.letter, 'A', 'Preserved >=80 damageTaken alone must cap 100%-acc/0-bomb run at rank A');

  createDomMock();
  const overlays = createHudOverlays({ doc: document, win: window, nav: {} });
  const badge = document.getElementById('hud-nohit-badge');
  g.state.started = true;
  g.state.ended = false;
  g.state.attractMode = false;
  g.state.fsm.current = 'CORRIDOR_PLAY';
  g.state.simTime += 0.1;
  overlays.update({
    state: g.state,
    arenas: null,
    activeBoss: null,
    camera: null,
    sectorTagKey: '1:CORRIDOR:0',
    isBossUi: false,
    isBossCombat: false,
    isCoreExposed: false,
  });
  assert.equal(badge.classList.contains('is-hidden'), false, 'Live NO-HIT badge must be active on retried sector');
});
