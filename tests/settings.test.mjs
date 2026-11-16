import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, defaultSettings, loadSettings, saveSettings, blurActiveControl } from '../src/core/settings.js';

test('PRESETS and loadSettings / saveSettings round-trip', () => {
  assert.equal(PRESETS.HIGH.dprCap, '1.35');
  assert.equal(PRESETS.HIGH.bloomDiv, 4);
  assert.equal(defaultSettings.preset, 'HIGH');

  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
  };

  saveSettings({ ...defaultSettings, volMaster: 0.42 });
  const loaded = loadSettings();
  assert.equal(loaded.volMaster, 0.42);
  assert.equal(loaded.preset, 'HIGH');
});

test('blurActiveControl blurs non-body activeElement safely', () => {
  let blurred = false;
  const body = {};
  globalThis.document = {
    body,
    activeElement: {
      blur: () => {
        blurred = true;
      },
    },
  };
  blurActiveControl();
  assert.equal(blurred, true);
});
