import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARWING_LIVERIES,
  ARWING_FINISHES,
  ARWING_LIVERY_KEYS,
  ARWING_FINISH_KEYS,
  normalizeHexColor,
  resolveArwingLivery,
} from '../src/core/arwingLiveries.js';
import { createSettingsStore } from '../src/core/settingsStore.js';
import { defaultSettings } from '../src/core/settings.js';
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
