// @ts-check
import { isAzertyLocale, detectAzertyLayout } from '../core/keyboardLayout.js';
import { formatPhotoBannerHint } from './statusStrings.js';

/**
 * @typedef {object} PhotoOverlayController
 * @property {(active: boolean) => void} setActive Toggles Photo Mode body/banner/telemetry chrome and resets hidden HUD state on exit.
 * @property {(label: string) => void} setSubject Updates `#photo-subject` target readout.
 * @property {(text: string) => void} setHintText Sets raw hint text inside `#photo-keys-hint`.
 * @property {(opts?: { isGamepad?: boolean, gamepadFamily?: string }) => void} syncHint Refreshes `#photo-keys-hint` for active input device and AZERTY/QWERTY layout.
 * @property {(hidden: boolean) => void} setChromeHidden Toggles `#hud.chrome-hidden` when user hides Photo Mode HUD chrome.
 */

/**
 * Exclusive DOM owner for Photo Mode overlay chrome (`#photo-banner`, `#photo-subject`,
 * `#telemetry-badge.paused`, `#tel-sim`, `body.photo-mode`, and `#hud.chrome-hidden`).
 * @param {object} [opts] Controller dependencies.
 * @param {Document|null} [opts.doc] DOM document (defaults to global `document` when available).
 * @param {Navigator} [opts.nav=globalThis.navigator] Navigator used for AZERTY layout detection.
 * @returns {PhotoOverlayController}
 */
export function createPhotoOverlay({
  doc = typeof document !== 'undefined' ? document : null,
  nav = globalThis.navigator,
} = {}) {
  let isAzerty = isAzertyLocale(nav);
  let lastGamepad = false;
  let lastFamily = 'xbox';

  function setSubject(label) {
    const el = doc?.getElementById?.('photo-subject');
    if (el) el.textContent = label;
  }

  function setHintText(text) {
    const el = doc?.getElementById?.('photo-keys-hint');
    if (el && typeof text === 'string') el.textContent = text;
  }

  function syncHint({ isGamepad = lastGamepad, gamepadFamily = lastFamily } = {}) {
    lastGamepad = Boolean(isGamepad);
    lastFamily = gamepadFamily || 'xbox';
    setHintText(formatPhotoBannerHint({ isGamepad: lastGamepad, gamepadFamily: lastFamily, isAzerty }));
  }

  detectAzertyLayout(nav, (az) => {
    isAzerty = az;
    syncHint();
  });

  function setChromeHidden(hidden) {
    doc?.getElementById?.('hud')?.classList?.toggle('chrome-hidden', Boolean(hidden));
  }

  function setActive(active) {
    if (!doc) return;
    const on = Boolean(active);
    doc.body?.classList?.toggle('photo-mode', on);
    doc.getElementById('photo-banner')?.classList?.toggle('active', on);
    doc.getElementById('telemetry-badge')?.classList?.toggle('paused', on);
    const telSim = doc.getElementById('tel-sim');
    if (telSim) telSim.textContent = on ? 'PAUSED // PHOTO' : 'SIM 60Hz';
    if (!on) setChromeHidden(false);
  }

  return {
    setActive,
    setSubject,
    setHintText,
    syncHint,
    setChromeHidden,
  };
}
