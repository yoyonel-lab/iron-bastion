import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bindShipControls,
  createKeyRemapController,
  syncGpuProfileBanner,
  syncShipColorControls,
} from '../src/ui/settingsWidgets.js';

function makeEl(id, { value = '', dataset = {}, attrs = {} } = {}) {
  const listeners = new Map();
  const classes = new Set();
  const attrMap = new Map(Object.entries(attrs));
  return {
    id,
    value,
    textContent: '',
    title: '',
    dataset: { ...dataset },
    style: { setProperty() {} },
    classList: {
      toggle(c, on) {
        if (on === undefined) classes.has(c) ? classes.delete(c) : classes.add(c);
        else if (on) classes.add(c);
        else classes.delete(c);
      },
      add(c) {
        classes.add(c);
      },
      remove(c) {
        classes.delete(c);
      },
      contains(c) {
        return classes.has(c);
      },
    },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
    },
    getAttribute(k) {
      return attrMap.get(k) ?? null;
    },
    addEventListener(ev, fn) {
      listeners.set(ev, fn);
    },
    emit(ev, payload = {}) {
      listeners.get(ev)?.(payload);
    },
    focus() {},
    scrollIntoView() {},
    closest() {
      return null;
    },
    querySelector() {
      return null;
    },
  };
}

test('settingsWidgets edge branches: GPU banner, ship color/hex validation, key remap toggle & reset', () => {
  const prevDoc = globalThis.document;
  const byId = new Map();
  const bySel = new Map();
  const reg = (el) => {
    if (el.id) byId.set(el.id, el);
    return el;
  };

  const banner = reg(makeEl('gpu-profile-banner'));
  const badge = reg(makeEl('gpu-profile-badge'));
  reg(makeEl('gpu-profile-name'));
  reg(makeEl('gpu-profile-summary'));
  reg(makeEl('gpu-profile-advice'));

  const editor = reg(makeEl('ship-hsl-editor'));
  reg(makeEl('ship-hsl-preview'));
  reg(makeEl('ship-hsl-zone'));
  reg(makeEl('ship-hsl-hex'));
  const hslClose = reg(makeEl('btn-ship-hsl-close'));
  const hslH = reg(makeEl('set-ship-hsl-h', { value: '120' }));
  reg(makeEl('val-ship-hsl-h'));
  reg(makeEl('set-ship-hsl-s', { value: '50' }));
  reg(makeEl('val-ship-hsl-s'));
  reg(makeEl('set-ship-hsl-l', { value: '50' }));
  reg(makeEl('val-ship-hsl-l'));

  const swatchBad = makeEl('', { dataset: { shipSwatch: 'not-a-hex' } });
  const swatchGood = makeEl('', { dataset: { shipSwatch: '#ff0000' }, attrs: { 'aria-label': 'Red' } });
  const colorPrimary = reg(
    makeEl('set-ship-primary', { value: '#eef3fa', dataset: { shipColor: 'shipPrimary' } })
  );
  const colorAccent = reg(makeEl('set-ship-accent', { value: '#ffd800', dataset: { shipColor: 'shipAccent' } }));
  const hexPrimary = reg(makeEl('hex-ship-primary', { value: '#EEF3FA', dataset: { shipHex: 'shipPrimary' } }));
  reg(makeEl('val-ship-primary'));
  const liveryBtn = makeEl('', { dataset: { livery: 'STEALTH' } });

  const remapStatus = reg(makeEl('ctrl-remap-status'));
  reg(makeEl('ctrl-kbd-layout-chip'));
  reg(makeEl('ctrl-remap-conflict'));
  const resetKeys = reg(makeEl('btn-reset-keybindings'));
  const resetPad = reg(makeEl('btn-reset-gamepad-tuning'));
  reg(makeEl('pad-svg-dz-label'));
  const remapUp = reg(makeEl('btn-remap-steerUp', { dataset: { remapAction: 'steerUp' } }));

  bySel.set('input[data-ship-color]', [colorPrimary, colorAccent]);
  bySel.set('input[data-ship-hex]', [hexPrimary]);
  bySel.set('.ship-hsl-swatch[data-ship-swatch]', [swatchBad, swatchGood]);
  bySel.set('.livery-btn[data-livery]', [liveryBtn]);
  bySel.set('.d1-slider', []);
  bySel.set('.remap-btn[data-remap-action]', [remapUp]);

  const bodyClasses = new Set(['gamepad-nav']);
  globalThis.document = {
    activeElement: null,
    body: { classList: { contains: (c) => bodyClasses.has(c) } },
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (bySel.get(sel) || [])[0] || null,
    querySelectorAll: (sel) => bySel.get(sel) || [],
  };

  try {
    // GPU profile banner: null profile vs profile with arch already in label vs distinct arch
    syncGpuProfileBanner({ msaa: 0, resScale: 100 }, null, 0, 'kawase');
    assert.equal(badge.textContent, 'GPU AUTO');
    syncGpuProfileBanner(
      { msaa: 4, resScale: 150, giMode: 2, bloomDiv: 2 },
      { label: 'Mali-G610 TBDR', architecture: 'TBDR', tier: 'mobile', renderer: 'Mali-G610' },
      4,
      'kawase'
    );
    assert.equal(badge.textContent, 'MALI-G610 TBDR');
    syncGpuProfileBanner(
      { msaa: 0, resScale: 100 },
      { label: 'Desktop iGPU', architecture: 'IMR', tier: 'mid', renderer: 'Intel Xe' },
      0,
      'kawase'
    );
    assert.equal(badge.textContent, 'DESKTOP IGPU · IMR');
    assert.ok(banner);

    // Ship controls + HSL editor edge branches
    const state = {
      shipPrimary: '#eef3fa',
      shipAccent: '#ffd800',
      keyBindings: { steerUp: 'KeyW', steerDown: 'KeyW' },
      gamepadStickDeadzone: 0.2,
    };
    let resetPadCount = 0;
    let resetKeysCount = 0;
    const store = {
      get: () => state,
      patch: (p) => Object.assign(state, p),
      applyShipLiveryPreset: () => {},
      resetKeyBindings: () => resetKeysCount++,
      resetGamepadTuning: () => resetPadCount++,
    };
    const announced = [];
    const say = (l, v) => announced.push(`${l}:${v}`);
    const shipEd = bindShipControls(store, say);

    // Close when not open -> false
    assert.equal(shipEd.close(), false);
    // Open via gamepad-nav click, then switch zone via input on another color, then swatch bad/good, then close
    colorPrimary.emit('click', { preventDefault() {} });
    assert.equal(shipEd.isOpen(), true);
    colorAccent.emit('input', { target: { value: '#123456' } });
    assert.equal(shipEd.getActiveKey(), 'shipAccent');
    hslH.emit('input', { target: { value: '200' } });
    swatchBad.emit('click');
    swatchGood.emit('click');
    hslClose.emit('click');
    assert.equal(shipEd.isOpen(), false);
    // Open via Space keydown
    colorPrimary.emit('keydown', { code: 'Space', preventDefault() {} });
    assert.equal(shipEd.isOpen(), true);
    assert.equal(shipEd.close({ restoreFocus: false }), true);
    // Hex input: empty/invalid + blur restore, valid without #
    hexPrimary.value = '   ';
    hexPrimary.emit('input');
    hexPrimary.emit('blur');
    assert.equal(hexPrimary.value, '#EEF3FA');
    hexPrimary.value = '00ff00';
    hexPrimary.emit('input');
    hexPrimary.emit('change');
    assert.equal(hexPrimary.value, '#00FF00');
    liveryBtn.emit('click');
    syncShipColorControls({ shipPrimary: 123, shipAccent: '#ffd800' });

    // Key remap edge branches: not capturing keydown, toggle-cancel on 2nd click, reset buttons
    const remap = createKeyRemapController(store, { announce: (m) => announced.push(m) });
    assert.equal(remap.handleCaptureKeydown({ code: 'KeyA' }), false);
    assert.equal(remap.cancelKeyCapture(), false);
    remapUp.emit('click');
    assert.equal(remap.isCapturingKey(), true);
    remapUp.emit('click'); // clicking same action cancels capture
    assert.equal(remap.isCapturingKey(), false);
    assert.equal(remapStatus.textContent, '');
    resetKeys.emit('click');
    resetPad.emit('click');
    assert.equal(resetKeysCount, 1);
    assert.equal(resetPadCount, 1);
    assert.ok(editor);
  } finally {
    globalThis.document = prevDoc;
  }
});
