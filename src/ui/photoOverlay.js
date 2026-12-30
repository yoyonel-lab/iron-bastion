// @ts-check
import { isAzertyLocale, detectAzertyLayout } from '../core/keyboardLayout.js';
import { formatPhotoBannerHint } from './statusStrings.js';

const DEF_FOCAL = 40;
const toInt = (v, lo = 0) => Math.max(lo, Math.floor(Number(v) || 0));

/**
 * Triggers a clean on-demand PNG download of the WebGL2 canvas right after a synchronous render pass.
 * @param {{ renderFrame?: () => void, canvas?: any, level?: number, tick?: number, doc?: Document|null, urlApi?: typeof URL|null }} [opts]
 * @returns {Promise<{ ok: boolean, filename: string, method: 'blob' | 'dataUrl' | 'error' }>}
 */
export function captureCleanPhotoPng({
  renderFrame = () => {},
  canvas = null,
  level = 1,
  tick = 0,
  doc = typeof document !== 'undefined' ? document : null,
  urlApi = typeof URL !== 'undefined' ? URL : null,
} = {}) {
  const filename = `iron-bastion-photo-s${toInt(level, 1)}-${toInt(tick)}.png`;
  if (!canvas || !doc) return Promise.resolve({ ok: false, filename, method: 'error' });
  const save = (href, revoke) => {
    const a = doc.createElement?.('a');
    if (!a) return false;
    a.href = href;
    a.download = filename;
    doc.body?.appendChild?.(a);
    a.click?.();
    a.remove?.();
    if (revoke && urlApi?.revokeObjectURL) setTimeout(() => urlApi.revokeObjectURL(href), 1000);
    return true;
  };
  /** @returns {{ ok: boolean, filename: string, method: 'dataUrl' | 'error' }} */
  const viaDataUrl = () => {
    try {
      const url = canvas.toDataURL?.('image/png');
      return url
        ? { ok: save(url, false), filename, method: 'dataUrl' }
        : { ok: false, filename, method: 'error' };
    } catch {
      return { ok: false, filename, method: 'error' };
    }
  };
  try {
    renderFrame();
  } catch {
    return Promise.resolve({ ok: false, filename, method: 'error' });
  }
  if (typeof canvas.toBlob === 'function' && urlApi?.createObjectURL) {
    return new Promise((res) => {
      try {
        canvas.toBlob((b) => {
          if (!b) return res(viaDataUrl());
          try {
            return res({ ok: save(urlApi.createObjectURL(b), true), filename, method: 'blob' });
          } catch {
            return res(viaDataUrl());
          }
        }, 'image/png');
      } catch {
        res(viaDataUrl());
      }
    });
  }
  return Promise.resolve(viaDataUrl());
}

/**
 * Exclusive DOM owner for Photo Mode overlay chrome (`#photo-banner`, `#photo-subject`,
 * `#telemetry-badge.paused`, `#tel-sim`, `body.photo-mode`, `body.photo-chrome-hidden`,
 * `#hud.chrome-hidden`, `#photo-restore-ui`, and unified `#touch-photo-bar` controls).
 * @param {{ doc?: Document|null, nav?: Navigator }} [opts]
 */
export function createPhotoOverlay({
  doc = typeof document !== 'undefined' ? document : null,
  nav = globalThis.navigator,
} = {}) {
  let isAzerty = isAzertyLocale(nav);
  let lastGamepad = false;
  let lastFamily = 'xbox';
  let lastReplay = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let flashTimer = null;
  let bound = false;
  /** @type {Record<string, any>} */
  let actions = {};
  const $ = (id) => doc?.getElementById?.(id);
  const setText = (id, t) => {
    const el = $(id);
    if (el) el.textContent = t;
  };
  const setHintText = (t) => typeof t === 'string' && setText('photo-keys-hint', t);
  function syncHint({ isGamepad = lastGamepad, gamepadFamily = lastFamily, isReplay = lastReplay } = {}) {
    lastGamepad = Boolean(isGamepad);
    lastFamily = gamepadFamily || 'xbox';
    lastReplay = Boolean(isReplay);
    setHintText(
      formatPhotoBannerHint({ isGamepad: lastGamepad, gamepadFamily: lastFamily, isAzerty, isReplay: lastReplay })
    );
  }
  detectAzertyLayout(nav, (az) => ((isAzerty = az), syncHint()));
  const setChromeHidden = (hidden) => {
    const on = Boolean(hidden);
    $('hud')?.classList?.toggle('chrome-hidden', on);
    doc?.body?.classList?.toggle('photo-chrome-hidden', on);
  };
  function setOptics({ focalMm = DEF_FOCAL, rollDeg = 0 } = {}) {
    if (!doc) return;
    const f = Math.round(Number(focalMm) || DEF_FOCAL);
    const r = Math.round(Number(rollDeg) || 0);
    for (const [id, v] of [
      ['photo-focal-slider', f],
      ['photo-roll-slider', r],
    ]) {
      const el = /** @type {HTMLInputElement|null} */ ($(id));
      if (el) el.value = String(v);
    }
    setText('photo-focal-val', `${f}mm`);
    setText('photo-roll-val', `${r}°`);
  }
  function setReplayStepState({ isReplay = false, tick = 0, totalTicks = 0, busy = false } = {}) {
    if (!doc) return;
    const [t, tot] = [toInt(tick), toInt(totalTicks)];
    $('photo-step-group')?.classList?.toggle('is-hidden', !isReplay);
    setText('photo-tick-val', `T ${t}`);
    const [prev, next] = [
      /** @type {HTMLButtonElement|null} */ ($('photo-step-prev')),
      /** @type {HTMLButtonElement|null} */ ($('photo-step-next')),
    ];
    if (prev) prev.disabled = Boolean(busy || !isReplay || t <= 0);
    if (next) next.disabled = Boolean(busy || !isReplay || (tot > 0 && t >= tot));
  }
  function flashCaptureStatus(text, ms = 1200) {
    const btn = $('photo-capture-btn');
    if (!btn) return;
    if (flashTimer) clearTimeout(flashTimer);
    btn.textContent = text;
    flashTimer = setTimeout(() => ((btn.textContent = 'PNG'), (flashTimer = null)), ms);
  }
  const capturePng = async (opts = {}) => {
    const res = await captureCleanPhotoPng({ doc, ...opts });
    flashCaptureStatus(res.ok ? 'SAVED' : 'ERR');
    return res;
  };
  function bindActions(nextActions = {}) {
    actions = nextActions || {};
    if (bound || !doc) return;
    bound = true;
    const on = (id, ev, fn) => $(id)?.addEventListener?.(ev, fn);
    const bindRange = (id, key) => (
      on(id, 'input', (e) => actions[key]?.(Number(e.target?.value))),
      on(id, 'change', (e) => e.target?.blur?.()),
      on(id, 'keydown', (e) => e.code !== 'Escape' && e.code !== 'Tab' && e.stopPropagation?.())
    );
    const bindBtn = (id, key) => on(id, 'click', (e) => (e.currentTarget?.blur?.(), actions[key]?.()));
    bindRange('photo-focal-slider', 'onFocalInput');
    bindRange('photo-roll-slider', 'onRollInput');
    bindBtn('photo-step-prev', 'onStepPrev');
    bindBtn('photo-step-next', 'onStepNext');
    bindBtn('photo-capture-btn', 'onCapture');
    bindBtn('photo-restore-ui', 'onRestoreUi');
  }
  function setActive(active) {
    if (!doc) return;
    const on = Boolean(active);
    doc.body?.classList?.toggle('photo-mode', on);
    $('photo-banner')?.classList?.toggle('active', on);
    $('telemetry-badge')?.classList?.toggle('paused', on);
    setText('tel-sim', on ? 'PAUSED // PHOTO' : 'SIM 60Hz');
    if (!on) {
      if (flashTimer) (clearTimeout(flashTimer), (flashTimer = null));
      setText('photo-capture-btn', 'PNG');
      setChromeHidden(false);
    }
  }
  return {
    setActive,
    setSubject: (label) => setText('photo-subject', label),
    setHintText,
    syncHint,
    setChromeHidden,
    setOptics,
    setReplayStepState,
    flashCaptureStatus,
    capturePng,
    bindActions,
  };
}
