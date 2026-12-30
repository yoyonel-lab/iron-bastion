import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SHIP_PART_SPECS } from '../src/gameplay/shipDamage.js';
import { MIN_BRANCH_TELEGRAPH_LEAD_S } from '../src/core/v2RailBridge.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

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
  const collisionsSrc = read('src/gameplay/collisions.js');
  const projSrc = read('src/gameplay/combatProjectiles.js');

  const scoreBarbette = extractNumber(collisionsSrc, /SCORE_BARBETTE\s*=\s*(\d+)/, 'SCORE_BARBETTE');
  const scoreGen = extractNumber(collisionsSrc, /SCORE_SHIELD_GEN\s*=\s*(\d+)/, 'SCORE_SHIELD_GEN');
  const enemyDmg = extractNumber(projSrc, /ENEMY_BOLT_DAMAGE\s*=\s*(\d+)/, 'ENEMY_BOLT_DAMAGE');

  assertDocContains(read('docs/gdd/equilibrage-et-progression.md'), 'equilibrage-et-progression.md', [
    `+${scoreBarbette}`,
    `+${scoreGen}`,
  ]);
  assertDocContains(read('docs/gdd/bestiaire-et-boss.md'), 'bestiaire-et-boss.md', [`\`${enemyDmg}\` dmg`]);
  assertDocContains(read('docs/gdd/campagne-et-level-design.md'), 'campagne-et-level-design.md', [
    `telegraphLeadS ≥ ${MIN_BRANCH_TELEGRAPH_LEAD_S} m`,
  ]);
});
