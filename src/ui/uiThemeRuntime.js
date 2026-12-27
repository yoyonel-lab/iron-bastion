// @ts-check
import { HUD_LAYOUT_TOKEN_KEYS, UI_HIGH_CONTRAST_KEYS, isSafeCssTokenValue } from '../core/uiSchema.js';

const HC_KEY_SET = new Set(UI_HIGH_CONTRAST_KEYS);
const HUD_KEY_SET = new Set(HUD_LAYOUT_TOKEN_KEYS);

function nowMs() {
  return typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now();
}

/**
 * Lightweight prod-safe CSS custom property runtime with strict
 * `@media (prefers-contrast: more)` protection.
 * @param {object} [opts] Runtime host overrides.
 * @param {Document|null} [opts.doc] Target document (defaults to global `document`).
 * @param {Window|null} [opts.win] Target window (defaults to global `window`).
 */
export function createUiThemeRuntime({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  const rootStyle = doc?.documentElement?.style || null;
  const mq = typeof win?.matchMedia === 'function' ? win.matchMedia('(prefers-contrast: more)') : null;

  /** @type {Record<string, string>} */
  const lastTokens = {};
  /** @type {Record<string, string>} */
  const lastHighContrast = {};
  /** @type {Record<string, string>} */
  const applied = {};
  /** @type {Set<string>} */
  const mutatedKeys = new Set();
  let forcedHighContrast = false;

  const isHighContrastActive = () => Boolean(forcedHighContrast || mq?.matches);

  function setProp(key, val) {
    if (!rootStyle) return false;
    rootStyle.setProperty(key, val);
    applied[key] = val;
    mutatedKeys.add(key);
    return true;
  }

  function removeProp(key) {
    if (!rootStyle) return;
    rootStyle.removeProperty(key);
    delete applied[key];
    mutatedKeys.delete(key);
  }

  function applySingleToken(k, v, hcOn, highContrast) {
    if (!isSafeCssTokenValue(k, v)) return { applied: 0, skipped: 0 };
    if (hcOn && HC_KEY_SET.has(k)) {
      const hcVal = highContrast[k];
      if (hcVal && isSafeCssTokenValue(k, hcVal)) return { applied: setProp(k, hcVal) ? 1 : 0, skipped: 0 };
      // Remove inline override so `@media (prefers-contrast: more)` wins cleanly.
      removeProp(k);
      return { applied: 0, skipped: 1 };
    }
    return { applied: setProp(k, v) ? 1 : 0, skipped: 0 };
  }

  function applyExtraHighContrast(highContrast, tokens) {
    let count = 0;
    for (const [k, hcVal] of Object.entries(highContrast)) {
      if (Object.hasOwn(tokens, k)) continue;
      if (HC_KEY_SET.has(k) && isSafeCssTokenValue(k, hcVal) && setProp(k, hcVal)) count++;
    }
    return count;
  }

  function clearHcOnlyKeys(highContrast, tokens) {
    for (const k of Object.keys(highContrast)) {
      if (!Object.hasOwn(tokens, k) && mutatedKeys.has(k)) removeProp(k);
    }
  }

  function reconcileTokens(tokens, highContrast) {
    const start = nowMs();
    const hcOn = isHighContrastActive();
    let count = 0;
    let skippedHighContrast = 0;
    for (const [k, v] of Object.entries(tokens)) {
      const step = applySingleToken(k, v, hcOn, highContrast);
      count += step.applied;
      skippedHighContrast += step.skipped;
    }
    if (hcOn) count += applyExtraHighContrast(highContrast, tokens);
    else clearHcOnlyKeys(highContrast, tokens);
    return { applied: count, skippedHighContrast, applyMs: Math.round((nowMs() - start) * 100) / 100 };
  }

  function copySafeTokens(src, target, keyFilter = null) {
    if (!src || typeof src !== 'object') return;
    for (const [k, v] of Object.entries(src)) {
      if (keyFilter && !keyFilter.has(k)) continue;
      if (isSafeCssTokenValue(k, v)) target[k] = String(v).trim();
    }
  }

  /**
   * Applies validated theme tokens live onto `:root`, honoring `prefers-contrast: more`.
   * @param {Record<string, string>|null|undefined} tokens Standard token map.
   * @param {{ highContrast?: Record<string, string>, forceHighContrast?: boolean }} [opts]
   * @returns {{ applied: number, skippedHighContrast: number, applyMs: number }}
   */
  function applyThemeTokens(tokens, { highContrast, forceHighContrast } = {}) {
    if (typeof forceHighContrast === 'boolean') forcedHighContrast = forceHighContrast;
    copySafeTokens(highContrast, lastHighContrast, HC_KEY_SET);
    copySafeTokens(tokens, lastTokens);
    return reconcileTokens(lastTokens, lastHighContrast);
  }

  /**
   * Applies HUD layout CSS vars from either a `hud_layout.json` doc or a raw CSS-var map.
   * @param {any} hudDocOrVars HUD layout object (`{ cssVars }`) or flat `{ '--hud-*': val }`.
   * @returns {{ applied: number, applyMs: number }}
   */
  function applyHudLayout(hudDocOrVars) {
    const start = nowMs();
    const vars =
      hudDocOrVars && typeof hudDocOrVars === 'object'
        ? hudDocOrVars.cssVars && typeof hudDocOrVars.cssVars === 'object'
          ? hudDocOrVars.cssVars
          : hudDocOrVars
        : null;
    let count = 0;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        if (!HUD_KEY_SET.has(k) || !isSafeCssTokenValue(k, v)) continue;
        if (setProp(k, String(v).trim())) count++;
      }
    }
    return { applied: count, applyMs: Math.round((nowMs() - start) * 100) / 100 };
  }

  function setForcedHighContrast(on) {
    forcedHighContrast = Boolean(on);
    return reconcileTokens(lastTokens, lastHighContrast);
  }

  function resetOverrides() {
    for (const key of [...mutatedKeys]) removeProp(key);
    for (const k of Object.keys(lastTokens)) delete lastTokens[k];
    for (const k of Object.keys(lastHighContrast)) delete lastHighContrast[k];
    forcedHighContrast = false;
  }

  function onMediaChange() {
    reconcileTokens(lastTokens, lastHighContrast);
  }

  mq?.addEventListener?.('change', onMediaChange);

  return {
    applyThemeTokens,
    applyHudLayout,
    setForcedHighContrast,
    isHighContrastActive,
    resetOverrides,
    getAppliedTokens: () => ({ ...applied }),
    destroy() {
      mq?.removeEventListener?.('change', onMediaChange);
    },
  };
}
