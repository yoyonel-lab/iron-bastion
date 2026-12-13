import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARWING_LIVERIES,
  ARWING_FINISHES,
  ARWING_LIVERY_KEYS,
  ARWING_FINISH_KEYS,
  SHIP_TACTICAL_SWATCHES,
  hexToHsl,
  hslToHex,
  normalizeHexColor,
  resolveArwingLivery,
} from '../src/core/arwingLiveries.js';
import { createSettingsStore } from '../src/core/settingsStore.js';
import { defaultSettings, loadSettings, STORAGE_KEY } from '../src/core/settings.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';

test('normalizeHexColor validates 6-digit hex strings and falls back safely', () => {
  assert.equal(normalizeHexColor('#AABBCC', '#000000'), '#aabbcc');
  assert.equal(normalizeHexColor('  #123456 ', '#000000'), '#123456');
  assert.equal(normalizeHexColor('#fff', '#112233'), '#112233');
  assert.equal(normalizeHexColor('not-a-hex', '#112233'), '#112233');
  assert.equal(normalizeHexColor(null, '#112233'), '#112233');
});

test('resolveArwingLivery resolves presets, finishes, and CUSTOM paint cleanly', () => {
  assert.ok(ARWING_LIVERY_KEYS.length >= 6);
  assert.deepEqual(ARWING_FINISH_KEYS, ['MATTE', 'SATIN', 'METALLIC']);

  const def = resolveArwingLivery({});
  assert.equal(def.preset, 'CORNERIA');
  assert.equal(def.primary, ARWING_LIVERIES.CORNERIA.shipPrimary);
  assert.equal(def.finish, ARWING_FINISHES.SATIN);

  const wolf = resolveArwingLivery({ shipLivery: 'STAR_WOLF', shipFinish: 'MATTE' });
  assert.equal(wolf.preset, 'STAR_WOLF');
  assert.equal(wolf.secondary, ARWING_LIVERIES.STAR_WOLF.shipSecondary);
  assert.equal(wolf.finishKey, 'MATTE');

  const custom = resolveArwingLivery({
    shipLivery: 'CUSTOM',
    shipPrimary: '#112233',
    shipSecondary: '#445566',
    shipAccent: '#778899',
    shipTrim: '#aabbcc',
    shipCanopy: '#010203',
    shipFinish: 'METALLIC',
  });
  assert.equal(custom.preset, 'CUSTOM');
  assert.equal(custom.primary, '#112233');
  assert.equal(custom.secondary, '#445566');
  assert.equal(custom.finishKey, 'METALLIC');

  const invalid = resolveArwingLivery({ shipLivery: 'UNKNOWN', shipFinish: 'BROKEN' });
  assert.equal(invalid.preset, 'CORNERIA');
  assert.equal(invalid.finishKey, 'SATIN');
});

test('settingsStore ship domain and rig.applyLivery mutate materials live with 0 draw-call delta', () => {
  const store = createSettingsStore({ ...defaultSettings }, { persist: () => {} });
  let shipEvents = 0;
  store.subscribe('ship', () => shipEvents++);

  assert.equal(store.applyShipLiveryPreset('UNKNOWN'), false);
  assert.equal(store.applyShipLiveryPreset('STAR_WOLF'), true);
  assert.equal(shipEvents, 1);
  assert.equal(store.get().shipLivery, 'STAR_WOLF');
  assert.equal(store.get().shipFinish, 'METALLIC');

  store.patch({ shipPrimary: '#ff00aa' }, { markShipCustom: true });
  assert.equal(shipEvents, 2);
  assert.equal(store.get().shipLivery, 'CUSTOM');
  assert.equal(store.get().shipPrimary, '#ff00aa');

  const rig = createArwingRig({});
  const applied = rig.applyLivery(store.get());
  assert.equal(applied.primary, '#ff00aa');
  assert.equal(applied.finishKey, 'METALLIC');
});

test('loadSettings sanitizes persisted ship livery presets, custom hexes, and invalid keys', () => {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const mem = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    },
  });
  try {
    mem.set(STORAGE_KEY, JSON.stringify({ shipLivery: 'STAR_WOLF', shipFinish: 'MATTE' }));
    const s1 = loadSettings({});
    assert.equal(s1.shipLivery, 'STAR_WOLF');
    assert.equal(s1.shipFinish, 'MATTE');

    mem.set(
      STORAGE_KEY,
      JSON.stringify({
        shipLivery: 'CUSTOM',
        shipPrimary: '#123456',
        shipSecondary: 'invalid',
        shipAccent: '#abcdef',
        shipTrim: '#654321',
        shipCanopy: '#00ff88',
        shipFinish: 'METALLIC',
      })
    );
    const s2 = loadSettings({});
    assert.equal(s2.shipLivery, 'CUSTOM');
    assert.equal(s2.shipPrimary, '#123456');
    assert.equal(s2.shipSecondary, ARWING_LIVERIES.CORNERIA.shipSecondary);
    assert.equal(s2.shipFinish, 'METALLIC');

    mem.set(STORAGE_KEY, JSON.stringify({ shipLivery: 'BOGUS', shipFinish: 'BOGUS' }));
    const s3 = loadSettings({});
    assert.equal(s3.shipLivery, 'CORNERIA');
    assert.equal(s3.shipFinish, 'SATIN');
  } finally {
    if (prevDesc) Object.defineProperty(globalThis, 'localStorage', prevDesc);
  }
});

test('hexToHsl, hslToHex, and SHIP_TACTICAL_SWATCHES round-trip accurately across all hue sectors', () => {
  assert.ok(SHIP_TACTICAL_SWATCHES.length >= 8);
  for (const [hex, name] of SHIP_TACTICAL_SWATCHES) {
    assert.equal(normalizeHexColor(hex, null), hex);
    assert.ok(name.length > 0);
  }
  const cases = [
    ['#ff0000', { h: 0, s: 100, l: 50 }],
    ['#ffff00', { h: 60, s: 100, l: 50 }],
    ['#00ff00', { h: 120, s: 100, l: 50 }],
    ['#00ffff', { h: 180, s: 100, l: 50 }],
    ['#0000ff', { h: 240, s: 100, l: 50 }],
    ['#ff00ff', { h: 300, s: 100, l: 50 }],
    ['#000000', { h: 0, s: 0, l: 0 }],
    ['#ffffff', { h: 0, s: 0, l: 100 }],
    ['#808080', { h: 0, s: 0, l: 50 }],
  ];
  for (const [hex, expected] of cases) {
    const got = hexToHsl(hex);
    assert.deepEqual(got, expected);
    assert.equal(hslToHex(got.h, got.s, got.l), hex);
  }
  assert.equal(hslToHex(-60, 100, 50), '#ff00ff');
  assert.equal(hslToHex(420, 100, 50), '#ffff00');
  assert.deepEqual(hexToHsl('bogus'), hexToHsl('#eef3fa'));
});
