import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
  UNUSED_BOMB_BONUS_PTS,
} from '../src/core/scoringSpec.js';
import { SHIP_PART_SPECS } from '../src/gameplay/shipDamage.js';
import { MIN_BRANCH_TELEGRAPH_LEAD_S } from '../src/core/v2RailBridge.js';
import {
  IBR2_VERSION,
  SIM_COMPAT_VERSION,
  IBR2_TICK_HZ,
  IBR2_HEADER_BYTES,
  IBR2_BYTES_PER_TICK,
  IBR2_MAX_META_BYTES,
  IBR2_MAX_CLOUD_UPLOAD_BYTES,
} from '../src/core/replayFormat.js';
import {
  GPU_VRAM_BUDGET_MB,
  GPU_SHADER_BUDGET,
  GPU_PASS_CONTRACTS,
  GPU_STAGE_BUDGETS,
} from '../src/core/gpuBudgets.js';
import { STICK_RADIUS_PX, SWIPE_MIN_PX, SWIPE_MAX_MS } from '../src/input/touchControls.js';
import { GAME_STATE, getStateCaps } from '../src/core/gameFsm.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const grp3 = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function extractNumber(src, regex, label) {
  const m = src.match(regex);
  assert.ok(m, `Missing SSOT pattern for ${label}`);
  return Number(m[1]);
}

function assertDocContains(docText, docName, tokens) {
  for (const token of tokens) {
    assert.ok(docText.includes(token), `${docName} missing parity token: "${token}"`);
  }
}

function assertDocRow(docText, docName, key, val) {
  const re = new RegExp(`\\|\\s*\`${escRe(key)}\`\\s*\\|\\s*\`${escRe(val)}\`\\s*(?:\\(|\\|)`);
  assert.match(docText, re, `${docName} missing row-bound parity: ${key} -> ${val}`);
}

test('GDD bestiaire matches bossSystem.js and levelsBuiltin.js SSOT', () => {
  const bossSrc = read('src/gameplay/bossSystem.js');
  const levelsSrc = read('src/core/levelsBuiltin.js');
  const doc = read('docs/gdd/bestiaire-et-boss.md');

  const stalk = extractNumber(bossSrc, /STALK:\s*\{\s*next:\s*'WINDUP',\s*dur:\s*([\d.]+)/, 'STALK.dur');
  const stalkEnrage = extractNumber(
    bossSrc,
    /STALK:\s*\{\s*next:\s*'WINDUP',\s*dur:\s*[\d.]+,\s*enrageDur:\s*([\d.]+)/,
    'STALK.enrageDur'
  );
  const windup = extractNumber(bossSrc, /WINDUP:\s*\{\s*next:\s*'LUNGE',\s*dur:\s*([\d.]+)/, 'WINDUP.dur');
  const windupEnrage = extractNumber(
    bossSrc,
    /WINDUP:\s*\{\s*next:\s*'LUNGE',\s*dur:\s*[\d.]+,\s*enrageDur:\s*([\d.]+)/,
    'WINDUP.enrageDur'
  );
  const lunge = extractNumber(bossSrc, /LUNGE:\s*\{\s*next:\s*'CONSTRICT',\s*dur:\s*([\d.]+)/, 'LUNGE.dur');
  const lungeEnrage = extractNumber(
    bossSrc,
    /LUNGE:\s*\{\s*next:\s*'CONSTRICT',\s*dur:\s*[\d.]+,\s*enrageDur:\s*([\d.]+)/,
    'LUNGE.enrageDur'
  );
  const constrict = extractNumber(
    bossSrc,
    /CONSTRICT:\s*\{\s*next:\s*'STALK',\s*dur:\s*([\d.]+)/,
    'CONSTRICT.dur'
  );
  const constrictEnrage = extractNumber(
    bossSrc,
    /CONSTRICT:\s*\{\s*next:\s*'STALK',\s*dur:\s*[\d.]+,\s*enrageDur:\s*([\d.]+)/,
    'CONSTRICT.enrageDur'
  );
  const barbTele = extractNumber(
    bossSrc,
    /BARBETTE_TELEGRAPH_WINDOW_SEC\s*=\s*([\d.]+)/,
    'BARBETTE_TELEGRAPH_WINDOW_SEC'
  );
  const beamCharge = extractNumber(bossSrc, /1\.15\s*:\s*1\.25\)\s*:\s*([\d.]+)/, 'beamCharge');
  const idleMatch = bossSrc.match(
    /isSerpentine\s*\?\s*\([^)]+\)\s*:\s*b\.subPhase === 'B'\s*\?\s*([\d.]+)\s*:\s*([\d.]+)/
  );
  assert.ok(idleMatch, 'Missing goliath beam idle timers');
  const beamFire = extractNumber(bossSrc, /isSerpentine\s*\?\s*1\.0\s*:\s*([\d.]+)/, 'beamFire');
  const coreHps = [...levelsSrc.matchAll(/coreHp:\s*(\d+)/g)].map((m) => Number(m[1]));

  assert.deepEqual(coreHps, [220, 280, 320]);
  assertDocContains(doc, 'bestiaire-et-boss.md', [
    `STALK ${stalk} s → WINDUP ${windup} s → LUNGE ${lunge} s → CONSTRICT ${constrict} s`,
    `${stalkEnrage} / ${windupEnrage} / ${lungeEnrage} / ${constrictEnrage} s`,
    `Télégraphe bouche barbette \`${barbTele} s\``,
    `CHARGE ${beamCharge} s`,
    `IDLE ${idleMatch[2]} s`,
    `${idleMatch[1]} s`,
    `FIRE ${beamFire} s`,
    '`220`',
    '`280`',
    '`320`',
  ]);
});

test('GDD core-loop matches shipDamage.js and st4d.constants.json SSOT', () => {
  const shipSrc = read('src/gameplay/shipDamage.js');
  const st4d = JSON.parse(read('docs/data/st4d.constants.json'));
  const doc = read('docs/gdd/core-loop-et-game-feel.md');

  const repairHp = extractNumber(shipSrc, /DEFAULT_REPAIR_HP_RESTORE\s*=\s*(\d+)/, 'DEFAULT_REPAIR_HP_RESTORE');
  const reattachPct = Math.round(
    extractNumber(shipSrc, /REATTACH_HP_RATIO\s*=\s*([\d.]+)/, 'REATTACH_HP_RATIO') * 100
  );

  assertDocContains(doc, 'core-loop-et-game-feel.md', [
    `\`${SHIP_PART_SPECS.core.maxHp}\``,
    `\`${SHIP_PART_SPECS.gdiff_l.maxHp}\``,
    `\`${SHIP_PART_SPECS.wing_inner_l.maxHp}\``,
    `\`${SHIP_PART_SPECS.wing_tip_l.maxHp}\``,
    `\`${repairHp}\` HP`,
    `\`${reattachPct} %\``,
    `\`${st4d.ship.speeds.nominal.value} u/s\``,
    `\`${st4d.ship.speeds.boostMax.value} u/s\``,
    `\`${st4d.ship.speeds.brakeMin.value} u/s\``,
    `double-tap \`${st4d.ship.roll.doubleTapWindow.value} s\``,
    `\`${st4d.ship.roll.duration.value} s\` / \`${st4d.ship.roll.cooldown.value} s\``,
    `\`${st4d.ship.roll.lateralImpulse.value} u/s\``,
  ]);
});

test('GDD scoring, projectile damage, and v2 telegraph match live SSOT', () => {
  const projSrc = read('src/gameplay/combatProjectiles.js');
  const enemyDmg = extractNumber(projSrc, /ENEMY_BOLT_DAMAGE\s*=\s*(\d+)/, 'ENEMY_BOLT_DAMAGE');

  assertDocContains(read('docs/gdd/equilibrage-et-progression.md'), 'equilibrage-et-progression.md', [
    `+${SCORE_BARBETTE}`,
    `+${SCORE_SHIELD_GEN}`,
    `+${DEFLECT_BONUS_PTS}`,
    `+${UNUSED_BOMB_BONUS_PTS}`,
  ]);
  assertDocContains(read('docs/gdd/bestiaire-et-boss.md'), 'bestiaire-et-boss.md', [`\`${enemyDmg}\` dmg`]);
  assertDocContains(read('docs/gdd/campagne-et-level-design.md'), 'campagne-et-level-design.md', [
    `telegraphLeadS ≥ ${MIN_BRANCH_TELEGRAPH_LEAD_S} m`,
  ]);
});

test('GDD UX/accessibilite, IBR2 versioning and GPU budgets match live SSOT', () => {
  const missionSrc = read('src/gameplay/missionDirector.js');
  const touchSrc = read('src/input/touchControls.js');
  const phpValidatorSrc = read('api/src/replay_validator.php');
  const replayFmtSrc = read('src/core/replayFormat.js');
  const uxDoc = read('docs/gdd/ux-ecrans-et-accessibilite.md');
  const eqDoc = read('docs/gdd/equilibrage-et-progression.md');

  const endGuardSec = extractNumber(missionSrc, /END_SCREEN_GUARD_SEC\s*=\s*([\d.]+)/, 'END_SCREEN_GUARD_SEC');
  const stickDeadzone = extractNumber(touchSrc, /TOUCH_STICK_DEADZONE\s*=\s*([\d.]+)/, 'TOUCH_STICK_DEADZONE');
  const swipeAxisRatio = extractNumber(touchSrc, /SWIPE_AXIS_RATIO\s*=\s*([\d.]+)/, 'SWIPE_AXIS_RATIO');
  assert.equal(IBR2_MAX_CLOUD_UPLOAD_BYTES % 1024, 0, 'IBR2_MAX_CLOUD_UPLOAD_BYTES must be an exact KiB multiple');
  const cloudMaxKiB = IBR2_MAX_CLOUD_UPLOAD_BYTES / 1024;
  const pauseCapStates = Object.keys(GAME_STATE).filter((k) => getStateCaps(k).canPausePhoto);
  const pauseEnterCount = pauseCapStates.filter((k) => k !== GAME_STATE.PAUSED_PHOTO).length;

  assert.match(replayFmtSrc, /RETRY_SECTOR:\s*1\s*<<\s*9/, 'replayFormat.js RETRY_SECTOR bitmask');
  assert.match(phpValidatorSrc, /IB_REPLAY_LIVE_SKIP_LOW_BIT\s*=\s*0x40/, 'PHP SKIP_TRANSITION bitmask');
  assert.match(phpValidatorSrc, /IB_REPLAY_LIVE_RETRY_HIGH_BIT\s*=\s*0x02/, 'PHP RETRY_SECTOR bitmask');
  assert.match(phpValidatorSrc, /IB_REPLAY_LIVE_DEBUG_JUMP_HIGH_BIT\s*=\s*0x04/, 'PHP BOSS_DEBUG_JUMP bitmask');
  assert.match(phpValidatorSrc, /IB_REPLAY_MAX_SECTOR_ID\s*=\s*4/, 'PHP IB_REPLAY_MAX_SECTOR_ID = 4');
  assert.match(
    phpValidatorSrc,
    /\$sectorId\s*<\s*1\s*\|\|\s*\$sectorId\s*>\s*IB_REPLAY_MAX_SECTOR_ID/,
    'PHP sector_id 1..4 cap'
  );

  assertDocContains(uxDoc, 'ux-ecrans-et-accessibilite.md', [
    ...Object.keys(GAME_STATE),
    `\`${pauseEnterCount}\` états`,
    `\`${pauseCapStates.length}\` états avec \`canPausePhoto: true\``,
    `END_SCREEN_GUARD_SEC = ${endGuardSec} s`,
    `\`SKIP_TRANSITION\` (\`0x40\`)`,
    `\`BOSS_DEBUG_JUMP\` (\`0x04\`)`,
    `\`1 << 9\`, octet haut \`0x02\``,
    `IB_REPLAY_LIVE_RETRY_HIGH_BIT = 0x02`,
  ]);
  assertDocRow(uxDoc, 'ux-ecrans-et-accessibilite.md', 'STICK_RADIUS_PX', `${STICK_RADIUS_PX} px`);
  assertDocRow(uxDoc, 'ux-ecrans-et-accessibilite.md', 'SWIPE_MIN_PX', `${SWIPE_MIN_PX} px`);
  assertDocRow(uxDoc, 'ux-ecrans-et-accessibilite.md', 'SWIPE_MAX_MS', `${SWIPE_MAX_MS} ms`);
  assertDocRow(uxDoc, 'ux-ecrans-et-accessibilite.md', 'SWIPE_AXIS_RATIO', swipeAxisRatio);
  assertDocRow(uxDoc, 'ux-ecrans-et-accessibilite.md', 'TOUCH_STICK_DEADZONE', stickDeadzone);

  assertDocRow(eqDoc, 'equilibrage-et-progression.md', 'IBR2_VERSION', IBR2_VERSION);
  assertDocRow(eqDoc, 'equilibrage-et-progression.md', 'SIM_COMPAT_VERSION', SIM_COMPAT_VERSION);
  assertDocRow(eqDoc, 'equilibrage-et-progression.md', 'IBR2_TICK_HZ', IBR2_TICK_HZ);
  assertDocRow(eqDoc, 'equilibrage-et-progression.md', 'IBR2_HEADER_BYTES', IBR2_HEADER_BYTES);
  assertDocRow(eqDoc, 'equilibrage-et-progression.md', 'IBR2_BYTES_PER_TICK', IBR2_BYTES_PER_TICK);
  assertDocRow(eqDoc, 'equilibrage-et-progression.md', 'IBR2_MAX_META_BYTES', IBR2_MAX_META_BYTES);
  assertDocRow(eqDoc, 'equilibrage-et-progression.md', 'IBR2_MAX_CLOUD_UPLOAD_BYTES', `${cloudMaxKiB} KiB`);

  assertDocContains(eqDoc, 'equilibrage-et-progression.md', [
    `SCORE_SHIELD_GEN = ${SCORE_SHIELD_GEN}`,
    `SCORE_BARBETTE = ${SCORE_BARBETTE}`,
    `BOSS_VICTORY_SCORE = ${BOSS_VICTORY_SCORE}`,
    `COMBO_WINDOW_SEC = ${COMBO_WINDOW_SEC} s`,
    `×${COMBO_MAX_MULT}`,
    `tous les \`${COMBO_KILLS_PER_TIER}\` kills`,
    `+${DEFLECT_COMBO_EXTEND_SEC} s`,
    `NO_HIT_BONUS_PTS = ${NO_HIT_BONUS_PTS}`,
    `NO_HIT_MIN_SCORE = ${NO_HIT_MIN_SCORE}`,
    `DEFLECT_BONUS_PTS = ${DEFLECT_BONUS_PTS}`,
    `UNUSED_BOMB_BONUS_PTS = ${UNUSED_BOMB_BONUS_PTS}`,
    'archive_ghost',
    'ranked_eligible',
    'certified_top_n',
    'IB_REPLAY_MAX_SECTOR_ID = 4',
    'IB_REPLAY_LIVE_RETRY_HIGH_BIT = 0x02',
    'tuningHash',
    'levelHash',
    'season',
    `MOBILE: ${GPU_VRAM_BUDGET_MB.MOBILE} MB`,
    `PERFORMANCE: ${GPU_VRAM_BUDGET_MB.PERFORMANCE} MB`,
    `BALANCED: ${GPU_VRAM_BUDGET_MB.BALANCED} MB`,
    `HIGH: ${GPU_VRAM_BUDGET_MB.HIGH} MB`,
    `ULTRA: ${GPU_VRAM_BUDGET_MB.ULTRA} MB`,
    `maxPrograms ≤ ${GPU_SHADER_BUDGET.maxPrograms}`,
    `targetProgramsAfterDedup: ${GPU_SHADER_BUDGET.targetProgramsAfterDedup}`,
    `maxDuplicatePrograms = ${GPU_SHADER_BUDGET.maxDuplicatePrograms}`,
    `shadowStatic ≤ ${grp3(GPU_PASS_CONTRACTS.shadowStatic.maxTris)} tris`,
    `shadowBoss ≤ ${grp3(GPU_PASS_CONTRACTS.shadowBoss.maxTris)} tris`,
    `waterRefl ≤ ${grp3(GPU_PASS_CONTRACTS.waterRefl.maxTris)} tris`,
  ]);
  for (const [corridor, boss] of [
    ['S1_CORRIDOR', 'S1_BOSS'],
    ['S2_CANYON', 'S2_BOSS'],
    ['S3_AMAZON', 'S3_BOSS'],
  ]) {
    const re = new RegExp(
      `\\|\\s*\`${corridor}\`\\s*/\\s*\`${boss}\`\\s*\\|\\s*\`≤ ${GPU_STAGE_BUDGETS[corridor].maxDrawCalls}\`\\s*/\\s*\`≤ ${GPU_STAGE_BUDGETS[boss].maxDrawCalls}\`\\s*\\|`
    );
    assert.match(
      eqDoc,
      re,
      `equilibrage-et-progression.md missing anchored GPU_STAGE_BUDGETS row for ${corridor}/${boss}`
    );
  }
});
