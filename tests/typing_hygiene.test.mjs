import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MS_PER_SEC, DEFAULT_PREBAKED_TIMEOUT_MS } from '../src/core/time.js';
import { DEFAULT_KEY_BINDINGS } from '../src/core/keyBindings.js';
import { defaultSettings } from '../src/core/settings.js';
import { createFsmState } from '../src/core/gameFsm.js';
import { createSessionState } from '../src/core/sessionFsm.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function walkJs(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJs(full, out);
    else if (ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function extractTypedefProps(src, name) {
  const re = new RegExp(`@typedef \\{Object\\} ${name}\\b([\\s\\S]*?)\\*/`);
  const match = src.match(re);
  assert.ok(match, `Missing @typedef {Object} ${name} in src/core/types.js`);
  const props = new Set();
  for (const m of match[1].matchAll(/@property \{[^}]+\} \[?([A-Za-z0-9_]+)\]?/g)) props.add(m[1]);
  return props;
}

test('Lot D: src/core/time.js exports canonical time constants', () => {
  assert.equal(MS_PER_SEC, 1000);
  assert.equal(DEFAULT_PREBAKED_TIMEOUT_MS, 1200);
});

test('Lot D: zero @ts-nocheck directives remain anywhere in src/**/*.js', () => {
  const offenders = [];
  for (const file of walkJs(path.join(ROOT, 'src'))) {
    if (/@ts-nocheck\b/.test(fs.readFileSync(file, 'utf8'))) offenders.push(path.relative(ROOT, file));
  }
  assert.deepEqual(offenders, []);
});

test('Lot D: src/core/types.js stays 100% synced with runtime KeyBindings, Settings, GameFsmState, SessionState', () => {
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src/core/types.js'), 'utf8');

  const kbTyped = extractTypedefProps(typesSrc, 'KeyBindings');
  assert.deepEqual([...kbTyped].sort(), Object.keys(DEFAULT_KEY_BINDINGS).sort());

  const settingsTyped = extractTypedefProps(typesSrc, 'Settings');
  for (const key of Object.keys(defaultSettings)) {
    assert.ok(settingsTyped.has(key), `Settings typedef missing runtime key: ${key}`);
  }
  for (const obsolete of [
    'shadows',
    'shadowMapSize',
    'waterReflMode',
    'msaaSamples',
    'bloom',
    'relief',
    'reliefScale',
  ]) {
    assert.ok(!settingsTyped.has(obsolete), `Settings typedef still contains obsolete key: ${obsolete}`);
  }
  for (const optKey of ['waterSoftShadow', 'heroFocusShadow', 'soundBankUrl', 'midiUrls']) {
    assert.ok(settingsTyped.has(optKey), `Settings typedef missing optional runtime key: ${optKey}`);
  }

  const fsmTyped = extractTypedefProps(typesSrc, 'GameFsmState');
  for (const key of Object.keys(createFsmState())) {
    assert.ok(fsmTyped.has(key), `GameFsmState typedef missing runtime key: ${key}`);
  }

  const sessionTyped = extractTypedefProps(typesSrc, 'SessionState');
  for (const key of Object.keys(createSessionState())) {
    assert.ok(sessionTyped.has(key), `SessionState typedef missing runtime key: ${key}`);
  }
});

test('Lot D: zero homonymous unprefixed boss HP / hit-flash constants remain', () => {
  const forbiddenByFile = [
    ['src/entities/AmazonBoaBoss.js', /\bconst (SHIELD_GEN_MAX_HP|BARBETTE_MAX_HP|CORE_MAX_HP)\b/],
    ['src/entities/CanyonGoliathBoss.js', /\bconst (BOSS_INIT_Z|SHIELD_GEN_MAX_HP|BARBETTE_MAX_HP|CORE_MAX_HP)\b/],
    ['src/entities/IronBastionBoss.js', /\bconst (BOSS_INIT_Z|SHIELD_GEN_MAX_HP|BARBETTE_MAX_HP|CORE_MAX_HP)\b/],
    ['src/gameplay/bossSystem.js', /\bconst HIT_FLASH_DURATION_SEC\b/],
    ['src/ui/reticleOverlay.js', /\bconst HIT_FLASH_DURATION_SEC\b/],
    ['src/entities/enemyDebris.js', /\bconst (HIT_FLASH_DURATION_S|HIT_FLASH_EPS)\b/],
    ['src/gameplay/collisions.js', /\bconst RETICLE_HIT_FLASH_SEC\b/],
    ['src/graphics/arwingVisuals.js', /\bconst RETICLE_HIT_FLASH_SEC\b/],
  ];
  for (const [rel, re] of forbiddenByFile) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(re.test(content), false, `Found unprefixed homonymous constant in ${rel}`);
  }
});
