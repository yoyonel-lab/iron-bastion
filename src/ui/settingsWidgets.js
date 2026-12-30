// @ts-check
import {
  ARWING_LIVERIES,
  DEFAULT_SHIP_COLOR,
  hexToHsl,
  hslToHex,
  normalizeHexColor,
} from '../core/arwingLiveries.js';
import { DEFAULT_KEY_BINDINGS, isBindableKeyCode } from '../core/keyBindings.js';
import {
  KEY_BINDING_SPECS,
  detectAzertyLayout,
  detectKeyBindingConflicts,
  formatKeyCode,
  isAzertyLocale,
  isDefaultKeyBindings,
} from '../core/keyboardLayout.js';
import { evaluateGpuSettingsAdvice } from '../core/gpuProfile.js';
import { SHIP_HSL_SLIDERS, SHIP_ZONE_LABEL } from './settingsSchema.js';
import { setControlPair, syncD1Sliders } from './settingsDomBuilder.js';

const DEFAULT_DEADZONE_RATIO = 0.18;

function parseShipHexInput(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return normalizeHexColor(trimmed.startsWith('#') ? trimmed : `#${trimmed}`, null);
}

function syncShipHexField(inp, upper) {
  const hexEl = /** @type {HTMLInputElement|null} */ (
    inp.id ? document.getElementById(inp.id.replace('set-', 'hex-')) : null
  );
  if (!hexEl || document.activeElement === hexEl) return;
  if (hexEl.value !== upper) hexEl.value = upper;
  hexEl.classList?.remove?.('is-invalid');
  hexEl.setAttribute?.('aria-invalid', 'false');
}

/**
 * Synchronizes all ship color picker inputs, hex text fields, and screen-reader readouts from `settings`.
 * @param {Record<string, any>} settings Active settings object.
 * @returns {void}
 */
export function syncShipColorControls(settings) {
  for (const inp of /** @type {Iterable<HTMLInputElement>} */ (
    document.querySelectorAll('input[data-ship-color]')
  )) {
    const hex = settings[inp.dataset.shipColor];
    if (typeof hex !== 'string') continue;
    if (inp.value.toLowerCase() !== hex.toLowerCase()) inp.value = hex;
    const upper = hex.toUpperCase();
    const valEl = inp.id ? document.getElementById(inp.id.replace('set-', 'val-')) : null;
    if (valEl) valEl.textContent = upper;
    syncShipHexField(inp, upper);
  }
}

function createShipColorEditor(settingsStore, say) {
  let open = false;
  let activeKey = null;
  let triggerEl = null;
  const hsl = { h: 0, s: 0, l: 50 };

  function syncChipStates() {
    for (const inp of /** @type {Iterable<HTMLInputElement>} */ (
      document.querySelectorAll('input[data-ship-color]')
    )) {
      const on = open && inp.dataset.shipColor === activeKey;
      inp.dataset.hslActive = String(on);
      inp.closest?.('.color-chip')?.classList?.toggle?.('is-editing', on);
    }
  }

  function sync(settings, { forceHsl = false } = {}) {
    if (!open || !activeKey) return;
    const editor = document.getElementById('ship-hsl-editor');
    if (!editor) return;
    const fallback = ARWING_LIVERIES.CORNERIA[activeKey] || DEFAULT_SHIP_COLOR;
    const hex = normalizeHexColor(settings?.[activeKey], fallback);
    if (forceHsl || hslToHex(hsl.h, hsl.s, hsl.l) !== hex) {
      const parsed = hexToHsl(hex);
      hsl.h = parsed.h;
      hsl.s = parsed.s;
      hsl.l = parsed.l;
    }
    const upper = hex.toUpperCase();
    const preview = document.getElementById('ship-hsl-preview');
    if (preview?.style) preview.style.background = hex;
    const zoneEl = document.getElementById('ship-hsl-zone');
    if (zoneEl) zoneEl.textContent = SHIP_ZONE_LABEL[activeKey] || activeKey;
    const hexEl = document.getElementById('ship-hsl-hex');
    if (hexEl) hexEl.textContent = upper;
    editor.style?.setProperty?.('--hsl-h', String(hsl.h));
    editor.style?.setProperty?.('--hsl-s', `${hsl.s}%`);
    editor.style?.setProperty?.('--hsl-l', `${hsl.l}%`);
    for (const [ch, , , , , unit] of SHIP_HSL_SLIDERS) {
      setControlPair(`set-ship-hsl-${ch}`, `val-ship-hsl-${ch}`, hsl[ch], `${hsl[ch]}${unit}`, true);
    }
    for (const btn of /** @type {Iterable<HTMLElement>} */ (
      document.querySelectorAll('.ship-hsl-swatch[data-ship-swatch]')
    )) {
      const match = btn.dataset.shipSwatch?.toLowerCase() === hex;
      btn.classList?.toggle?.('on', match);
      btn.setAttribute?.('aria-pressed', String(match));
    }
  }

  function openFor(key, el = null, { focusSlider = true } = {}) {
    const editor = document.getElementById('ship-hsl-editor');
    if (!editor || !key) return false;
    activeKey = key;
    triggerEl = el || document.querySelector?.(`input[data-ship-color="${key}"]`) || triggerEl;
    open = true;
    editor.classList?.remove?.('is-hidden');
    editor.setAttribute?.('aria-hidden', 'false');
    syncChipStates();
    sync(settingsStore.get(), { forceHsl: true });
    syncD1Sliders();
    if (focusSlider) {
      document.getElementById('set-ship-hsl-h')?.focus?.();
      editor.scrollIntoView?.({ block: 'nearest' });
    }
    say(SHIP_ZONE_LABEL[key] || key, 'HSL editor opened');
    return true;
  }

  function close({ restoreFocus = true } = {}) {
    if (!open) return false;
    open = false;
    const editor = document.getElementById('ship-hsl-editor');
    editor?.classList?.add?.('is-hidden');
    editor?.setAttribute?.('aria-hidden', 'true');
    syncChipStates();
    const target = triggerEl;
    activeKey = null;
    if (restoreFocus && target) {
      target.focus?.();
      target.scrollIntoView?.({ block: 'nearest' });
    }
    say('HSL Color Editor', 'Closed');
    return true;
  }

  for (const [ch, lbl, , , , unit] of SHIP_HSL_SLIDERS) {
    document.getElementById(`set-ship-hsl-${ch}`)?.addEventListener('input', (e) => {
      if (!open || !activeKey) return;
      hsl[ch] = Math.round(Number.parseFloat(/** @type {HTMLInputElement} */ (e.target).value) || 0);
      const hex = hslToHex(hsl.h, hsl.s, hsl.l);
      settingsStore.patch({ [activeKey]: hex }, { markShipCustom: true });
      say(`${SHIP_ZONE_LABEL[activeKey] || activeKey} ${lbl}`, `${hsl[ch]}${unit} (${hex.toUpperCase()})`);
    });
  }
  for (const btn of /** @type {Iterable<HTMLElement>} */ (
    document.querySelectorAll('.ship-hsl-swatch[data-ship-swatch]')
  )) {
    btn.addEventListener('click', () => {
      if (!open || !activeKey) return;
      const hex = normalizeHexColor(btn.dataset.shipSwatch, null);
      if (!hex) return;
      const parsed = hexToHsl(hex);
      hsl.h = parsed.h;
      hsl.s = parsed.s;
      hsl.l = parsed.l;
      settingsStore.patch({ [activeKey]: hex }, { markShipCustom: true });
      say(SHIP_ZONE_LABEL[activeKey] || activeKey, btn.getAttribute?.('aria-label') || hex.toUpperCase());
    });
  }
  document.getElementById('btn-ship-hsl-close')?.addEventListener('click', () => close({ restoreFocus: true }));

  return { openFor, close, sync, isOpen: () => open, getActiveKey: () => activeKey };
}

function bindShipHexInputs(settingsStore, say) {
  for (const inp of /** @type {Iterable<HTMLInputElement>} */ (
    document.querySelectorAll('input[data-ship-hex]')
  )) {
    const key = inp.dataset.shipHex;
    const label = inp.getAttribute?.('aria-label') || key;
    const setInvalid = (bad) => {
      inp.classList?.toggle?.('is-invalid', bad);
      inp.setAttribute?.('aria-invalid', String(bad));
    };
    const restoreFallback = () => {
      const fallback =
        normalizeHexColor(settingsStore.get()[key], ARWING_LIVERIES.CORNERIA[key]) || DEFAULT_SHIP_COLOR;
      inp.value = fallback.toUpperCase();
      setInvalid(false);
      return fallback.toUpperCase();
    };
    inp.addEventListener('input', () => {
      const parsed = parseShipHexInput(inp.value);
      if (!parsed) return setInvalid(true);
      setInvalid(false);
      settingsStore.patch({ [key]: parsed }, { markShipCustom: true });
      say(label, parsed.toUpperCase());
    });
    const commitOrFallback = () => {
      const parsed = parseShipHexInput(inp.value);
      if (parsed) {
        inp.value = parsed.toUpperCase();
        setInvalid(false);
        return;
      }
      const restored = restoreFallback();
      say(label, `Invalid hex, restored ${restored}`);
    };
    inp.addEventListener('change', commitOrFallback);
    inp.addEventListener('blur', commitOrFallback);
  }
}

/**
 * Binds Arwing livery presets, color inputs, hex text fields, and the accessible HSL color editor.
 * @param {any} settingsStore Reactive settings store.
 * @param {(label: string, value: string) => void} say Screen-reader announcement helper.
 * @param {{ isLiveryLocked?: (key: string) => boolean, getLiveryHint?: (key: string) => string }} [opts] Optional unlock guard hooks.
 * @returns {ReturnType<typeof createShipColorEditor>} HSL color editor handle.
 */
export function bindShipControls(
  settingsStore,
  say,
  { isLiveryLocked = () => false, getLiveryHint = () => '' } = {}
) {
  const shipColorEditor = createShipColorEditor(settingsStore, say);
  for (const btn of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('.livery-btn[data-livery]'))) {
    btn.addEventListener('click', () => {
      const key = btn.dataset.livery;
      if (isLiveryLocked(key)) {
        say('Locked Livery', getLiveryHint(key) || 'Keep flying to unlock');
        return;
      }
      settingsStore.applyShipLiveryPreset(key);
      say('Arwing Livery', btn.textContent?.trim() || key);
    });
  }
  for (const inp of /** @type {Iterable<HTMLInputElement>} */ (
    document.querySelectorAll('input[data-ship-color]')
  )) {
    const key = inp.dataset.shipColor;
    inp.addEventListener('click', (e) => {
      if (document.body?.classList?.contains?.('gamepad-nav')) {
        e.preventDefault?.();
        shipColorEditor.openFor(key, inp);
      }
    });
    inp.addEventListener('keydown', (e) => {
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault?.();
        shipColorEditor.openFor(key, inp);
      }
    });
    inp.addEventListener('input', (e) => {
      const val = /** @type {HTMLInputElement} */ (e.target).value;
      settingsStore.patch({ [key]: val }, { markShipCustom: true });
      if (shipColorEditor.isOpen() && shipColorEditor.getActiveKey() !== key) {
        shipColorEditor.openFor(key, inp, { focusSlider: false });
      }
      say(inp.getAttribute?.('aria-label') || key, String(val).toUpperCase());
    });
  }
  bindShipHexInputs(settingsStore, say);
  return shipColorEditor;
}

/**
 * Evaluates and renders the GPU hardware profile recommendation banner in Settings -> Graphics.
 * @param {Record<string, any>} settings Current settings object.
 * @param {any} gpuProfile Detected GPU profile object or `null`.
 * @param {number|null} effectiveMsaa Active WebGL2 MSAA sample count.
 * @param {string} bloomMode Active bloom mode description.
 * @returns {ReturnType<typeof evaluateGpuSettingsAdvice>}
 */
export function syncGpuProfileBanner(settings, gpuProfile, effectiveMsaa, bloomMode) {
  const advice = evaluateGpuSettingsAdvice(settings, gpuProfile, { effectiveMsaa, bloomMode });
  const banner = document.getElementById('gpu-profile-banner');
  if (banner) {
    banner.classList.toggle('is-warn', advice.level === 'warn');
    const lbl = gpuProfile?.label.toUpperCase() || '';
    const arch = gpuProfile?.architecture.toUpperCase() || '';
    const badge = !gpuProfile ? 'GPU AUTO' : lbl.includes(arch) ? lbl : `${lbl} · ${arch}`;
    const pairs = [
      ['gpu-profile-badge', badge],
      ['gpu-profile-name', advice.gpuName],
      ['gpu-profile-summary', advice.summary],
      ['gpu-profile-advice', `${advice.level === 'warn' ? '⚠' : '✓'} ${advice.message}`],
    ];
    for (const [id, text] of pairs) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    }
  }
  return advice;
}

const SPEC_BY_ACTION = Object.freeze(Object.fromEntries(KEY_BINDING_SPECS.map((s) => [s.action, s])));

function formatConflictSummary(conflicts, isAzerty) {
  const parts = [];
  for (const [code, actions] of Object.entries(conflicts.byCode)) {
    const names = actions.map((a) => SPEC_BY_ACTION[a]?.shortLabel || a).join(', ');
    parts.push(`${formatKeyCode(code, isAzerty)} → ${names}`);
  }
  return parts.length ? `⚠ KEY CONFLICT: ${parts.join(' · ')}` : '';
}

function syncRemapButton(btn, bindings, conflicts, capturingAction, isAzerty) {
  const action = btn.dataset.remapAction;
  const spec = SPEC_BY_ACTION[action];
  if (!spec) return;
  const isCap = capturingAction === action;
  const conflictPeers = conflicts.byAction[action] || null;
  const keyLbl = formatKeyCode(bindings[action] || spec.defaultCode, isAzerty);
  btn.classList?.toggle?.('is-capturing', isCap);
  btn.classList?.toggle?.('is-conflict', Boolean(conflictPeers));
  btn.setAttribute?.('aria-pressed', String(isCap));
  const kbd = btn.querySelector?.('.remap-kbd');
  if (kbd) kbd.textContent = isCap ? 'PRESS KEY…' : keyLbl;
  const peerNames = conflictPeers?.map((a) => SPEC_BY_ACTION[a]?.label || a).join(', ');
  const aria = isCap
    ? `${spec.label}: listening for key, press Escape to cancel`
    : peerNames
      ? `${spec.label}: ${keyLbl} (conflict with ${peerNames})`
      : `${spec.label}: ${keyLbl}`;
  btn.setAttribute?.('aria-label', aria);
  btn.title = peerNames ? `Conflict with ${peerNames}` : `Remap ${spec.label}`;
}

/**
 * Creates the interactive keyboard remapping & conflict-detection controller in Settings -> Controls.
 * @param {any} settingsStore Reactive settings store.
 * @param {{ announce?: (text: string) => boolean }|null} [announcer] Optional screen-reader live announcer.
 * @returns {{ syncUI: (settings?: Record<string, any>) => void, cancelKeyCapture: () => boolean, handleCaptureKeydown: (e: KeyboardEvent) => boolean, isCapturingKey: () => boolean }}
 */
export function createKeyRemapController(settingsStore, announcer) {
  let capturingAction = null;
  let isAzerty = isAzertyLocale(globalThis.navigator);
  const setStatus = (msg) => {
    const el = document.getElementById('ctrl-remap-status');
    if (!el) return;
    el.textContent = msg;
    el.classList?.toggle?.('is-hidden', !msg);
  };

  function syncUI(settings = settingsStore.get()) {
    const bindings = settings?.keyBindings || DEFAULT_KEY_BINDINGS;
    const conflicts = detectKeyBindingConflicts(bindings);
    const chip = document.getElementById('ctrl-kbd-layout-chip');
    if (chip) chip.textContent = isAzerty ? 'AZERTY AUTO' : 'QWERTY AUTO';
    const banner = document.getElementById('ctrl-remap-conflict');
    if (banner) {
      const msg = formatConflictSummary(conflicts, isAzerty);
      banner.textContent = msg;
      banner.classList?.toggle?.('is-hidden', !msg);
    }
    const resetBtn = document.getElementById('btn-reset-keybindings');
    resetBtn?.classList?.toggle?.('cy', !isDefaultKeyBindings(bindings));
    for (const btn of /** @type {Iterable<HTMLElement>} */ (
      document.querySelectorAll('.remap-btn[data-remap-action]')
    ))
      syncRemapButton(btn, bindings, conflicts, capturingAction, isAzerty);
    const dzSvg = document.getElementById('pad-svg-dz-label');
    if (dzSvg)
      dzSvg.textContent = `Flight Steer (DZ ${Math.round((settings?.gamepadStickDeadzone ?? DEFAULT_DEADZONE_RATIO) * 100)}%)`;
  }

  function cancelKeyCapture() {
    if (!capturingAction) return false;
    capturingAction = null;
    setStatus('');
    syncUI();
    return true;
  }

  function startCapture(action) {
    if (!SPEC_BY_ACTION[action]) return;
    if (capturingAction === action) {
      cancelKeyCapture();
      announcer?.announce?.(`${SPEC_BY_ACTION[action].label} remap cancelled`);
      return;
    }
    capturingAction = action;
    const msg = `Listening for ${SPEC_BY_ACTION[action].label} — press any key (ESC to cancel)`;
    setStatus(msg);
    syncUI();
    announcer?.announce?.(msg);
  }

  function handleCaptureKeydown(e) {
    if (!capturingAction) return false;
    e.preventDefault?.();
    e.stopPropagation?.();
    const action = capturingAction;
    const btn = document.getElementById(`btn-remap-${action}`);
    if (e.code === 'Escape') {
      cancelKeyCapture();
      btn?.focus?.();
      announcer?.announce?.('Key remap cancelled');
      return true;
    }
    if (!isBindableKeyCode(e.code, action)) {
      const msg = `${formatKeyCode(e.code, isAzerty)} is reserved — press another key or ESC to cancel`;
      setStatus(msg);
      announcer?.announce?.(msg);
      return true;
    }
    capturingAction = null;
    setStatus('');
    const cur = settingsStore.get().keyBindings || DEFAULT_KEY_BINDINGS;
    settingsStore.patch({ keyBindings: { ...cur, [action]: e.code } });
    const nextBindings = settingsStore.get().keyBindings;
    const conflicts = detectKeyBindingConflicts(nextBindings);
    const keyLbl = formatKeyCode(e.code, isAzerty);
    const peers = conflicts.byAction[action]?.map((a) => SPEC_BY_ACTION[a]?.label || a).join(', ');
    announcer?.announce?.(
      peers
        ? `${SPEC_BY_ACTION[action].label}: ${keyLbl} — conflict with ${peers}`
        : `${SPEC_BY_ACTION[action].label}: ${keyLbl}`
    );
    btn?.focus?.();
    return true;
  }

  for (const btn of /** @type {Iterable<HTMLElement>} */ (
    document.querySelectorAll('.remap-btn[data-remap-action]')
  )) {
    btn.addEventListener('click', () => startCapture(btn.dataset.remapAction));
  }
  document.getElementById('btn-reset-keybindings')?.addEventListener('click', () => {
    cancelKeyCapture();
    settingsStore.resetKeyBindings?.();
    announcer?.announce?.('Keyboard bindings reset to defaults');
  });
  document.getElementById('btn-reset-gamepad-tuning')?.addEventListener('click', () => {
    settingsStore.resetGamepadTuning?.();
    announcer?.announce?.('Gamepad deadzone, sensitivity and curve reset to defaults');
  });
  detectAzertyLayout(globalThis.navigator, (az) => {
    isAzerty = az;
    syncUI();
  });
  globalThis.window?.addEventListener?.('blur', cancelKeyCapture);

  return {
    syncUI,
    cancelKeyCapture,
    handleCaptureKeydown,
    isCapturingKey: () => Boolean(capturingAction),
  };
}
