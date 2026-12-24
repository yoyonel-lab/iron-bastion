import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MS_PER_SEC, DEFAULT_PREBAKED_TIMEOUT_MS } from '../src/core/time.js';
import { DEFAULT_KEY_BINDINGS } from '../src/core/keyBindings.js';
import { defaultSettings } from '../src/core/settings.js';
import { createFsmState } from '../src/core/gameFsm.js';
import { createSessionState } from '../src/core/sessionFsm.js';
import { buildTriangleBvh, raycastBvh, anyHitBvh, nearestTriangleBvh } from '../src/core/triangleBvh.js';

const ROOT = path.resolve(import.meta.dirname, '..');

/** Optional Settings keys valid at runtime but intentionally absent from defaultSettings. */
const SETTINGS_OPTIONAL_ONLY_KEYS = [
  'resCeiling',
  'gpuProfileId',
  'waterSoftShadow',
  'heroFocusShadow',
  'bloomMode',
  'soundBankUrl',
  'midiUrls',
  'label',
];

function walkJs(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJs(full, out);
    else if (ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/**
 * Extracts `@property` names from a JSDoc `@typedef {Object} <name>` block,
 * handling arbitrarily nested `{ ... }` object/union type expressions.
 */
function extractTypedefProps(src, name) {
  const re = new RegExp(`@typedef \\{Object\\} ${name}\\b([\\s\\S]*?)\\*/`);
  const match = src.match(re);
  assert.ok(match, `Missing @typedef {Object} ${name} in src/core/types.js`);
  const body = match[1];
  const props = new Set();
  const tag = '@property';
  let idx = 0;
  while ((idx = body.indexOf(tag, idx)) !== -1) {
    const open = body.indexOf('{', idx + tag.length);
    if (open === -1) break;
    let depth = 0;
    let pos = open;
    for (; pos < body.length; pos++) {
      if (body[pos] === '{') depth++;
      else if (body[pos] === '}' && --depth === 0) break;
    }
    const nameMatch = body.slice(pos + 1).match(/^\s*\[?([A-Za-z0-9_]+)/);
    if (nameMatch) props.add(nameMatch[1]);
    idx = pos + 1;
  }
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

test('Lot D: src/core/types.js maintains exact bidirectional parity with runtime KeyBindings, Settings, GameFsmState, SessionState', () => {
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src/core/types.js'), 'utf8');

  assert.deepEqual(
    [...extractTypedefProps(typesSrc, 'KeyBindings')].sort(),
    Object.keys(DEFAULT_KEY_BINDINGS).sort()
  );

  const expectedSettingsKeys = [
    ...new Set([...Object.keys(defaultSettings), ...SETTINGS_OPTIONAL_ONLY_KEYS]),
  ].sort();
  assert.deepEqual([...extractTypedefProps(typesSrc, 'Settings')].sort(), expectedSettingsKeys);

  assert.deepEqual(
    [...extractTypedefProps(typesSrc, 'GameFsmState')].sort(),
    Object.keys(createFsmState()).sort()
  );
  assert.deepEqual(
    [...extractTypedefProps(typesSrc, 'SessionState')].sort(),
    Object.keys(createSessionState()).sort()
  );
});

test('Lot D: triangleBvh ray/nearest queries handle minimal soups without norm or flags safely', () => {
  const minimalSoup = {
    count: 1,
    v0: new Float32Array([0, 0, 0]),
    v1: new Float32Array([2, 0, 0]),
    v2: new Float32Array([0, 2, 0]),
  };
  const bvh = buildTriangleBvh(minimalSoup);
  const hit = raycastBvh(/** @type {any} */ (bvh), 0.25, 0.25, 2, 0, 0, -1, 10, true);
  assert.ok(hit);
  assert.equal(hit.triIdx, 0);
  assert.ok(Math.abs(hit.t - 2) < 1e-4);
  assert.ok(Math.abs(hit.nz - 1) < 1e-4);
  assert.equal(anyHitBvh(/** @type {any} */ (bvh), 0.25, 0.25, 2, 0, 0, -1, 10, true), true);
  const near = nearestTriangleBvh(/** @type {any} */ (bvh), 0.25, 0.25, 1.5, 10, true);
  assert.ok(near);
  assert.ok(Math.abs(near.dist - 1.5) < 1e-4);
  assert.ok(Math.abs(near.nz - 1) < 1e-4);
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
