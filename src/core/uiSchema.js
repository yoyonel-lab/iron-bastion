// @ts-check
/**
 * Pure UI Studio schema, strict CSS token sanitizer, WCAG 2.1 contrast engine,
 * and WS patch payload validator. Zero DOM imports.
 */

export const UI_SCHEMA_VERSION = 1;
export const UI_ALLOWED_FILES = Object.freeze(['theme.json', 'hud_layout.json', 'screens.json']);
export const UI_SCREEN_STATES = Object.freeze(['TITLE', 'CORRIDOR', 'BOSS', 'PAUSE', 'MOBILE']);
export const UI_ASPECT_PRESETS = Object.freeze(['16:9', '20:9']);

/** Exact list of CSS custom properties overridden in `@media (prefers-contrast: more)`. */
export const UI_HIGH_CONTRAST_KEYS = Object.freeze([
  '--mut',
  '--dim',
  '--line',
  '--line2',
  '--hud-bg-alpha',
  '--hud-vitals-alpha',
  '--hud-alert-alpha',
  '--hud-badge-alpha',
  '--ui-panel-alpha',
  '--ui-modal-alpha',
  '--replay-bg-alpha',
]);

/** HUD layout CSS custom properties live-tuned in Studio UI. */
export const HUD_LAYOUT_TOKEN_KEYS = Object.freeze([
  '--hud-pad-x',
  '--hud-pad-y',
  '--hud-scale',
  '--reticle-scale',
  '--reticle-opacity',
  '--airframe-scale',
  '--banner-top',
]);

/** Complete allowlist mirroring every CSS custom property in `styles/tokens.css`. */
export const THEME_TOKEN_KEYS = Object.freeze([
  '--bg0',
  '--bg1',
  '--bg2',
  '--ink',
  '--mut',
  '--dim',
  '--panel',
  '--panel2',
  '--line',
  '--line2',
  '--cyan',
  '--cyan2',
  '--green',
  '--amber',
  '--red',
  '--hostile',
  '--fd',
  '--fb',
  '--fm',
  '--cut',
  '--sp-1',
  '--sp-2',
  '--sp-3',
  '--sp-4',
  '--sp-6',
  '--sp-8',
  '--hud-bg-rgb',
  '--hud-panel-rgb',
  '--hud-bg-alpha',
  '--hud-vitals-alpha',
  '--hud-alert-alpha',
  '--hud-badge-alpha',
  '--hud-inset-alpha',
  '--touch-btn-bg-alpha',
  '--touch-fire-bg-alpha',
  '--touch-stick-bg-alpha',
  '--hud-bg',
  '--hud-chip-bg',
  '--hud-vitals-bg',
  '--hud-alert-bg',
  '--hud-badge-bg',
  '--ui-modal-alpha',
  '--ui-panel-alpha',
  '--ui-backdrop-alpha',
  '--ui-panel-bg',
  '--ui-modal-bg',
  '--ui-backdrop-bg',
  '--replay-bg-alpha',
  '--replay-btn-alpha',
  '--replay-popover-alpha',
  '--replay-blur',
  '--hud-blur',
  '--ui-blur',
  '--hud-text-shadow',
  '--focus-ring-color',
  '--focus-ring-width',
  '--focus-ring-offset',
  '--focus-ring-glow',
  '--focus-inset-ring',
  '--focus-inset-ring-bright',
  '--focus-surface-bg',
  '--ui-scale',
  '--slider-pct',
  '--touch-scale',
  '--touch-opacity',
]);

const THEME_KEY_SET = new Set(THEME_TOKEN_KEYS);
const HUD_KEY_SET = new Set(HUD_LAYOUT_TOKEN_KEYS);
const HIGH_CONTRAST_KEY_SET = new Set(UI_HIGH_CONTRAST_KEYS);
const SCREEN_STATE_SET = new Set(UI_SCREEN_STATES);
const ASPECT_PRESET_SET = new Set(UI_ASPECT_PRESETS);

const FORBIDDEN_TOKEN_SUBSTRINGS = Object.freeze([
  ';',
  '{',
  '}',
  '/*',
  '*/',
  'url(',
  'expression(',
  '@import',
  'javascript:',
  '\n',
  '\r',
  '<',
  '>',
  '\0',
]);

const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGBA_COLOR_RE =
  /^rgba?\(\s*(?:\d{1,3}|var\(--[a-z0-9-]+\))\s*(?:,\s*(?:\d{1,3}|var\(--[a-z0-9-]+\))\s*,\s*(?:\d{1,3}|var\(--[a-z0-9-]+\))\s*)?(?:,\s*(?:0|1|0?\.\d+|1\.0+|var\(--[a-z0-9-]+\))\s*)?\)$/i;
const RGB_TRIPLET_RE = /^\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}$/;
const NUMBER_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const LENGTH_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:px|rem|em|%)$/;
const FONT_STACK_RE = /^[a-zA-Z0-9'",\s._-]+$/;
const VAR_REF_RE = /^var\(--[a-z0-9-]+\)$/;
const SHADOW_SAFE_RE = /^[a-zA-Z0-9#(),.\s%_-]+$/;

const FONT_KEYS = new Set(['--fd', '--fb', '--fm']);
const RGB_TRIPLET_KEYS = new Set(['--hud-bg-rgb', '--hud-panel-rgb']);
const SHADOW_KEYS = new Set([
  '--hud-text-shadow',
  '--focus-ring-glow',
  '--focus-inset-ring',
  '--focus-inset-ring-bright',
]);
const LENGTH_KEYS = new Set([
  '--cut',
  '--sp-1',
  '--sp-2',
  '--sp-3',
  '--sp-4',
  '--sp-6',
  '--sp-8',
  '--replay-blur',
  '--hud-blur',
  '--ui-blur',
  '--focus-ring-width',
  '--focus-ring-offset',
  '--slider-pct',
  '--hud-pad-x',
  '--hud-pad-y',
  '--banner-top',
]);
const NUMERIC_KEYS = new Set([
  '--hud-bg-alpha',
  '--hud-vitals-alpha',
  '--hud-alert-alpha',
  '--hud-badge-alpha',
  '--hud-inset-alpha',
  '--touch-btn-bg-alpha',
  '--touch-fire-bg-alpha',
  '--touch-stick-bg-alpha',
  '--ui-modal-alpha',
  '--ui-panel-alpha',
  '--ui-backdrop-alpha',
  '--replay-bg-alpha',
  '--replay-btn-alpha',
  '--replay-popover-alpha',
  '--ui-scale',
  '--touch-scale',
  '--touch-opacity',
  '--hud-scale',
  '--reticle-scale',
  '--reticle-opacity',
  '--airframe-scale',
]);

function hasForbiddenSubstring(s) {
  const low = s.toLowerCase();
  return FORBIDDEN_TOKEN_SUBSTRINGS.some((bad) => low.includes(bad));
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isSafeColorOrVar(s) {
  return HEX_COLOR_RE.test(s) || RGBA_COLOR_RE.test(s) || VAR_REF_RE.test(s);
}

/**
 * Validates that a CSS custom property value is strictly safe and matches the token's value format.
 * @param {string} key CSS custom property name (`--*`).
 * @param {unknown} val Candidate token value.
 * @returns {boolean} `true` if allowed and safe.
 */
export function isSafeCssTokenValue(key, val) {
  if (typeof key !== 'string' || (!THEME_KEY_SET.has(key) && !HUD_KEY_SET.has(key))) return false;
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (s.length === 0 || s.length > 180 || hasForbiddenSubstring(s)) return false;
  if (FONT_KEYS.has(key)) return FONT_STACK_RE.test(s);
  if (RGB_TRIPLET_KEYS.has(key)) return RGB_TRIPLET_RE.test(s);
  if (SHADOW_KEYS.has(key)) return SHADOW_SAFE_RE.test(s);
  if (LENGTH_KEYS.has(key)) return LENGTH_RE.test(s);
  if (NUMERIC_KEYS.has(key)) return NUMBER_RE.test(s);
  return isSafeColorOrVar(s);
}

function parseHexColor(s) {
  const m = HEX_COLOR_RE.exec(s);
  if (!m) return null;
  const hex = m[1];
  if (hex.length === 3) {
    return {
      r: Number.parseInt(hex[0] + hex[0], 16),
      g: Number.parseInt(hex[1] + hex[1], 16),
      b: Number.parseInt(hex[2] + hex[2], 16),
      a: 1,
    };
  }
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

function clampByte(n) {
  return Math.max(0, Math.min(255, n));
}

function parseRgbaFunctional(s) {
  const m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (!m) return null;
  const parts = m[1].split(',').map((p) => Number.parseFloat(p.trim()));
  if (parts.length < 3 || parts.length > 4 || parts.some((n) => !Number.isFinite(n))) return null;
  return {
    r: clampByte(parts[0]),
    g: clampByte(parts[1]),
    b: clampByte(parts[2]),
    a: parts.length === 4 ? Math.max(0, Math.min(1, parts[3])) : 1,
  };
}

/**
 * Resolves and parses a CSS hex/rgb/rgba color string into `{ r, g, b, a }`.
 * Supports `var(--token)` expansion when `tokens` is supplied.
 * @param {string} str CSS color expression.
 * @param {Record<string, string>} [tokens] Optional token lookup map for `var(--*)`.
 * @returns {{ r: number, g: number, b: number, a: number }|null}
 */
export function parseCssColor(str, tokens = undefined) {
  if (typeof str !== 'string') return null;
  let resolved = str.trim();
  if (tokens) {
    for (let i = 0; i < 4 && resolved.includes('var(--'); i++) {
      resolved = resolved.replace(/var\((--[a-z0-9-]+)\)/g, (full, name) =>
        typeof tokens[name] === 'string' ? tokens[name] : full
      );
    }
  }
  return parseHexColor(resolved) || parseRgbaFunctional(resolved);
}

/**
 * Alpha-composites a foreground RGBA color over a background RGBA color.
 * @param {{ r: number, g: number, b: number, a: number }} fg Foreground color.
 * @param {{ r: number, g: number, b: number, a: number }} bg Background color.
 * @returns {{ r: number, g: number, b: number, a: number }}
 */
export function compositeOver(fg, bg) {
  const aFg = Math.max(0, Math.min(1, Number.isFinite(fg.a) ? fg.a : 1));
  const aBg = Math.max(0, Math.min(1, Number.isFinite(bg.a) ? bg.a : 1));
  const outA = aFg + aBg * (1 - aFg);
  if (outA <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * aFg + bg.r * aBg * (1 - aFg)) / outA,
    g: (fg.g * aFg + bg.g * aBg * (1 - aFg)) / outA,
    b: (fg.b * aFg + bg.b * aBg * (1 - aFg)) / outA,
    a: outA,
  };
}

function linearizeChannel(c) {
  const v = Math.max(0, Math.min(1, c / 255));
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/**
 * Computes WCAG 2.1 relative luminance for an RGB color (`0..255` channels).
 * @param {{ r: number, g: number, b: number }} rgb RGB color.
 * @returns {number} Luminance in `[0, 1]`.
 */
export function relativeLuminance(rgb) {
  return 0.2126 * linearizeChannel(rgb.r) + 0.7152 * linearizeChannel(rgb.g) + 0.0722 * linearizeChannel(rgb.b);
}

/**
 * Computes the WCAG 2.1 contrast ratio (`1..21`) between two colors.
 * Translucent foregrounds are composited over the background first.
 * @param {{ r: number, g: number, b: number, a: number }} fg Foreground color.
 * @param {{ r: number, g: number, b: number, a: number }} bg Background color.
 * @returns {number}
 */
export function contrastRatio(fg, bg) {
  const baseBg = bg.a < 1 ? compositeOver(bg, { r: 0, g: 0, b: 0, a: 1 }) : bg;
  const effFg = fg.a < 1 ? compositeOver(fg, baseBg) : fg;
  const l1 = relativeLuminance(effFg);
  const l2 = relativeLuminance(baseBg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Authoritative WCAG 2.1 foreground/background pairs audited for Deep Flight UI tokens. */
export const WCAG_CONTRAST_PAIRS = Object.freeze([
  Object.freeze({ id: 'ink-bg0', label: 'Primary ink / --bg0', fg: '--ink', bg: '--bg0', minAA: 4.5, minAAA: 7 }),
  Object.freeze({ id: 'ink-bg1', label: 'Primary ink / --bg1', fg: '--ink', bg: '--bg1', minAA: 4.5, minAAA: 7 }),
  Object.freeze({
    id: 'ink-panel',
    label: 'Primary ink / --panel',
    fg: '--ink',
    bg: '--panel',
    minAA: 4.5,
    minAAA: 7,
  }),
  Object.freeze({ id: 'mut-bg0', label: 'Muted ink / --bg0', fg: '--mut', bg: '--bg0', minAA: 4.5, minAAA: 7 }),
  Object.freeze({
    id: 'mut-panel',
    label: 'Muted ink / --panel',
    fg: '--mut',
    bg: '--panel',
    minAA: 4.5,
    minAAA: 7,
  }),
  Object.freeze({ id: 'dim-bg0', label: 'Dim ink / --bg0', fg: '--dim', bg: '--bg0', minAA: 4.5, minAAA: 7 }),
  Object.freeze({
    id: 'dim-panel',
    label: 'Dim ink / --panel',
    fg: '--dim',
    bg: '--panel',
    minAA: 4.5,
    minAAA: 7,
  }),
  Object.freeze({
    id: 'cyan-bg0',
    label: 'Cyan accent / --bg0',
    fg: '--cyan',
    bg: '--bg0',
    minAA: 4.5,
    minAAA: 7,
  }),
  Object.freeze({
    id: 'cyan2-bg0',
    label: 'Cyan2 focus / --bg0',
    fg: '--cyan2',
    bg: '--bg0',
    minAA: 4.5,
    minAAA: 7,
  }),
  Object.freeze({ id: 'green-bg0', label: 'Green ok / --bg0', fg: '--green', bg: '--bg0', minAA: 4.5, minAAA: 7 }),
  Object.freeze({
    id: 'amber-bg0',
    label: 'Amber warn / --bg0',
    fg: '--amber',
    bg: '--bg0',
    minAA: 4.5,
    minAAA: 7,
  }),
  Object.freeze({ id: 'red-bg0', label: 'Red crit / --bg0', fg: '--red', bg: '--bg0', minAA: 4.5, minAAA: 7 }),
  Object.freeze({
    id: 'hostile-bg0',
    label: 'Hostile / --bg0',
    fg: '--hostile',
    bg: '--bg0',
    minAA: 4.5,
    minAAA: 7,
  }),
]);

/**
 * Evaluates WCAG 2.1 AA/AAA compliance across all `WCAG_CONTRAST_PAIRS` for a theme document.
 * @param {{ tokens?: Record<string, string>, highContrast?: Record<string, string> }} themeDoc Theme object.
 * @param {{ useHighContrast?: boolean }} [opts] Optional high-contrast simulation flag.
 * @returns {{ pairs: Array<{ id: string, label: string, fg: string, bg: string, ratio: number, aa: boolean, aaa: boolean, minAA: number, minAAA: number }>, passAA: boolean, passAAA: boolean, worstRatio: number }}
 */
export function evaluateThemeContrast(themeDoc, { useHighContrast = false } = {}) {
  const baseTokens = isPlainObject(themeDoc?.tokens) ? themeDoc.tokens : {};
  const merged =
    useHighContrast && isPlainObject(themeDoc?.highContrast)
      ? { ...baseTokens, ...themeDoc.highContrast }
      : baseTokens;
  const fallbackBg = parseCssColor(merged['--bg0'] || '#04070d', merged) || { r: 4, g: 7, b: 13, a: 1 };
  const pairs = WCAG_CONTRAST_PAIRS.map((spec) => {
    const fgRaw = parseCssColor(merged[spec.fg] || '', merged);
    const bgRaw = parseCssColor(merged[spec.bg] || '', merged);
    const bgEff = bgRaw ? (bgRaw.a < 1 ? compositeOver(bgRaw, fallbackBg) : bgRaw) : fallbackBg;
    const ratio = fgRaw ? Math.round(contrastRatio(fgRaw, bgEff) * 100) / 100 : 0;
    return {
      id: spec.id,
      label: spec.label,
      fg: spec.fg,
      bg: spec.bg,
      ratio,
      aa: ratio >= spec.minAA,
      aaa: ratio >= spec.minAAA,
      minAA: spec.minAA,
      minAAA: spec.minAAA,
    };
  });
  const worstRatio = pairs.reduce((min, p) => Math.min(min, p.ratio), Infinity);
  return {
    pairs,
    passAA: pairs.every((p) => p.aa),
    passAAA: pairs.every((p) => p.aaa),
    worstRatio: Number.isFinite(worstRatio) ? worstRatio : 0,
  };
}

function validateTokenMap(map, allowedSet, prefix, errors) {
  if (!isPlainObject(map)) {
    errors.push(`${prefix} must be an object`);
    return {};
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (!allowedSet.has(k)) {
      errors.push(`${prefix}.${k}: unknown token key`);
      continue;
    }
    if (!isSafeCssTokenValue(k, v)) {
      errors.push(`${prefix}.${k}: unsafe or invalid CSS token value`);
      continue;
    }
    out[k] = /** @type {string} */ (v).trim();
  }
  return out;
}

/**
 * Validates a `theme.json` document.
 * @param {any} doc Parsed JSON document.
 * @returns {{ ok: boolean, value: any, errors: string[] }}
 */
export function validateUiTheme(doc) {
  const errors = [];
  if (!isPlainObject(doc)) return { ok: false, value: null, errors: ['theme must be an object'] };
  if (doc.schemaVersion !== UI_SCHEMA_VERSION) errors.push(`schemaVersion must be ${UI_SCHEMA_VERSION}`);
  const tokens = validateTokenMap(doc.tokens, THEME_KEY_SET, 'tokens', errors);
  const highContrast =
    doc.highContrast === undefined
      ? {}
      : validateTokenMap(doc.highContrast, HIGH_CONTRAST_KEY_SET, 'highContrast', errors);
  return {
    ok: errors.length === 0,
    value: {
      schemaVersion: UI_SCHEMA_VERSION,
      name: typeof doc.name === 'string' && doc.name.trim() ? doc.name.trim().slice(0, 64) : 'Deep Flight',
      tokens,
      highContrast,
    },
    errors,
  };
}

function isUnitNumber(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

const FORBIDDEN_WIDGET_IDS = new Set(['__proto__', 'constructor', 'prototype']);

function validateWidgetMap(map, pathLabel, errors) {
  if (!isPlainObject(map)) {
    errors.push(`${pathLabel} must be an object`);
    return {};
  }
  /** @type {Record<string, any>} */
  const out = {};
  for (const [id, rect] of Object.entries(map)) {
    if (FORBIDDEN_WIDGET_IDS.has(id) || !/^[a-zA-Z0-9_-]{1,32}$/.test(id) || !isPlainObject(rect)) {
      errors.push(`${pathLabel}.${id}: invalid widget rect`);
      continue;
    }
    if (!isUnitNumber(rect.x) || !isUnitNumber(rect.y) || !isUnitNumber(rect.w) || !isUnitNumber(rect.h)) {
      errors.push(`${pathLabel}.${id}: x/y/w/h must be numbers in [0, 1]`);
      continue;
    }
    if (rect.x + rect.w > 1.001 || rect.y + rect.h > 1.001) {
      errors.push(`${pathLabel}.${id}: widget rect exceeds normalized bounds`);
      continue;
    }
    out[id] = {
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      label: typeof rect.label === 'string' ? rect.label.slice(0, 48) : id,
      color:
        typeof rect.color === 'string' && HEX_COLOR_RE.test(rect.color.trim()) ? rect.color.trim() : '#38d6ff',
      visible: rect.visible !== false,
    };
  }
  return out;
}

/**
 * Validates a `hud_layout.json` document.
 * @param {any} doc Parsed JSON document.
 * @returns {{ ok: boolean, value: any, errors: string[] }}
 */
export function validateHudLayout(doc) {
  const errors = [];
  if (!isPlainObject(doc)) return { ok: false, value: null, errors: ['hud_layout must be an object'] };
  if (doc.schemaVersion !== UI_SCHEMA_VERSION) errors.push(`schemaVersion must be ${UI_SCHEMA_VERSION}`);
  const cssVars = validateTokenMap(doc.cssVars, HUD_KEY_SET, 'cssVars', errors);
  const safeMargins = isPlainObject(doc.safeMargins) ? doc.safeMargins : {};
  const actionSafe = isUnitNumber(safeMargins.actionSafe) ? safeMargins.actionSafe : 0.9;
  const titleSafe = isUnitNumber(safeMargins.titleSafe) ? safeMargins.titleSafe : 0.8;
  const desktop = validateWidgetMap(doc.desktop_16_9, 'desktop_16_9', errors);
  const mobile = validateWidgetMap(doc.mobile_20_9, 'mobile_20_9', errors);
  return {
    ok: errors.length === 0,
    value: {
      schemaVersion: UI_SCHEMA_VERSION,
      cssVars,
      safeMargins: { actionSafe, titleSafe },
      desktop_16_9: desktop,
      mobile_20_9: mobile,
    },
    errors,
  };
}

function sanitizePlainValue(val, depth = 0) {
  if (val === null || typeof val !== 'object') return val;
  if (depth >= 6) return undefined;
  if (Array.isArray(val)) return val.map((item) => sanitizePlainValue(item, depth + 1));
  /** @type {Record<string, any>} */
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_WIDGET_IDS.has(k)) continue;
    const clean = sanitizePlainValue(v, depth + 1);
    if (clean !== undefined) out[k] = clean;
  }
  return out;
}

function sanitizeScreenEntries(screens, errors) {
  if (!isPlainObject(screens)) {
    errors.push('screens.screens must be an object');
    return {};
  }
  /** @type {Record<string, any>} */
  const cleanScreens = {};
  for (const [k, v] of Object.entries(screens)) {
    if (!SCREEN_STATE_SET.has(k) || !isPlainObject(v) || typeof v.label !== 'string') {
      errors.push(`screens.${k}: invalid screen entry`);
      continue;
    }
    cleanScreens[k] = {
      label: v.label,
      ...(typeof v.domId === 'string' ? { domId: v.domId } : {}),
      ...(typeof v.description === 'string' ? { description: v.description } : {}),
    };
  }
  return cleanScreens;
}

/**
 * Validates a `screens.json` document.
 * @param {any} doc Parsed JSON document.
 * @returns {{ ok: boolean, value: any, errors: string[] }}
 */
export function validateUiScreens(doc) {
  const errors = [];
  if (!isPlainObject(doc)) return { ok: false, value: null, errors: ['screens must be an object'] };
  if (doc.schemaVersion !== UI_SCHEMA_VERSION) errors.push(`schemaVersion must be ${UI_SCHEMA_VERSION}`);
  const cleanScreens = sanitizeScreenEntries(doc.screens, errors);
  let cleanMenus;
  if (doc.menus !== undefined) {
    if (!isPlainObject(doc.menus)) {
      errors.push('menus must be an object');
    } else {
      cleanMenus = sanitizePlainValue(doc.menus);
    }
  }
  return {
    ok: errors.length === 0,
    value: {
      schemaVersion: UI_SCHEMA_VERSION,
      screens: cleanScreens,
      ...(cleanMenus !== undefined ? { menus: cleanMenus } : {}),
    },
    errors,
  };
}

function validateThemePatch(payload) {
  const errors = [];
  const tokens =
    payload.tokens === undefined ? undefined : validateTokenMap(payload.tokens, THEME_KEY_SET, 'tokens', errors);
  const highContrast =
    payload.highContrast === undefined
      ? undefined
      : validateTokenMap(payload.highContrast, HIGH_CONTRAST_KEY_SET, 'highContrast', errors);
  if (errors.length > 0) return { ok: false, value: null, error: errors[0] };
  return { ok: true, value: { scope: 'theme', tokens, highContrast }, error: null };
}

function validateHudPatch(payload) {
  const errors = [];
  const cssVars =
    payload.cssVars === undefined ? undefined : validateTokenMap(payload.cssVars, HUD_KEY_SET, 'cssVars', errors);
  const aspectPreset =
    payload.aspectPreset === undefined
      ? undefined
      : ASPECT_PRESET_SET.has(payload.aspectPreset)
        ? payload.aspectPreset
        : (errors.push('invalid aspectPreset'), undefined);
  const widgets =
    payload.widgets === undefined ? undefined : validateWidgetMap(payload.widgets, 'widgets', errors);
  if (errors.length > 0) return { ok: false, value: null, error: errors[0] };
  return { ok: true, value: { scope: 'hud', cssVars, aspectPreset, widgets }, error: null };
}

const ALLOWED_RESET_SCOPES = new Set(['all', 'theme', 'hud', 'screens']);
const CANONICAL_HUD_SNAPSHOT_URL = '/live/hud_snapshot.png';
const CANONICAL_HUD_SNAPSHOT_REL = '.cache/studio/live/hud_snapshot.png';

function validateScreensPatch(payload) {
  if (!isPlainObject(payload.screens))
    return { ok: false, value: null, error: 'screens patch requires screens map' };
  const clean = {};
  for (const [k, v] of Object.entries(payload.screens)) {
    if (!SCREEN_STATE_SET.has(k) || !isPlainObject(v)) {
      return { ok: false, value: null, error: `invalid screens patch key: ${k}` };
    }
    const entry = {};
    if (v.label !== undefined) {
      if (typeof v.label !== 'string' || v.label.length > 80)
        return { ok: false, value: null, error: 'invalid label' };
      entry.label = v.label.trim();
    }
    if (v.description !== undefined) {
      if (typeof v.description !== 'string' || v.description.length > 160) {
        return { ok: false, value: null, error: 'invalid description' };
      }
      entry.description = v.description.trim();
    }
    clean[k] = entry;
  }
  return { ok: true, value: { scope: 'screens', screens: clean }, error: null };
}

function parseBoundedDim(val) {
  return Number.isInteger(val) && val >= 1 && val <= 4096 ? val : 0;
}

function parseSnapshotExtras(payload) {
  const wErrors = [];
  const measuredWidgets = isPlainObject(payload.measuredWidgets)
    ? validateWidgetMap(payload.measuredWidgets, 'measuredWidgets', wErrors)
    : undefined;
  const wcagWorstRatio =
    typeof payload.wcagWorstRatio === 'number' && Number.isFinite(payload.wcagWorstRatio)
      ? Math.round(payload.wcagWorstRatio * 100) / 100
      : undefined;
  const wcagPassAA = typeof payload.wcagPassAA === 'boolean' ? payload.wcagPassAA : undefined;
  return { wError: wErrors[0] || null, measuredWidgets, wcagWorstRatio, wcagPassAA };
}

function validateSnapshotReadyPatch(payload) {
  const url = payload.url === CANONICAL_HUD_SNAPSHOT_URL ? CANONICAL_HUD_SNAPSHOT_URL : '';
  const relPath = payload.relPath === CANONICAL_HUD_SNAPSHOT_REL ? CANONICAL_HUD_SNAPSHOT_REL : '';
  if (!url && !relPath) {
    return { ok: false, value: null, error: 'hud_snapshot_ready requires canonical url or relPath' };
  }
  const extras = parseSnapshotExtras(payload);
  if (extras.wError) return { ok: false, value: null, error: extras.wError };
  return {
    ok: true,
    value: {
      scope: 'hud_snapshot_ready',
      url,
      relPath,
      width: parseBoundedDim(payload.width),
      height: parseBoundedDim(payload.height),
      aspectPreset: ASPECT_PRESET_SET.has(payload.aspectPreset) ? payload.aspectPreset : '16:9',
      previewState: SCREEN_STATE_SET.has(payload.previewState) ? payload.previewState : undefined,
      rev: Number.isInteger(payload.rev) && payload.rev >= 0 ? payload.rev : 0,
      measuredWidgets: extras.measuredWidgets,
      wcagWorstRatio: extras.wcagWorstRatio,
      wcagPassAA: extras.wcagPassAA,
    },
    error: null,
  };
}

/**
 * Validates incoming WS `ui.patch` payloads across all Phase 6 scopes.
 * @param {any} payload Raw patch payload.
 * @returns {{ ok: boolean, value: any, error: string|null }}
 */
export function validateUiPatchPayload(payload) {
  if (!isPlainObject(payload)) return { ok: false, value: null, error: 'ui.patch payload must be an object' };
  switch (payload.scope) {
    case 'theme':
      return validateThemePatch(payload);
    case 'hud':
      return validateHudPatch(payload);
    case 'screens':
      return validateScreensPatch(payload);
    case 'state':
      if (!SCREEN_STATE_SET.has(payload.previewState))
        return { ok: false, value: null, error: `invalid previewState: ${String(payload.previewState)}` };
      return {
        ok: true,
        value: {
          scope: 'state',
          previewState: payload.previewState,
          mobileViewport: Boolean(payload.mobileViewport),
        },
        error: null,
      };
    case 'hud_snapshot_request': {
      const aspectPreset = payload.aspectPreset === undefined ? '16:9' : payload.aspectPreset;
      if (!ASPECT_PRESET_SET.has(aspectPreset))
        return { ok: false, value: null, error: `invalid aspectPreset: ${String(aspectPreset)}` };
      return { ok: true, value: { scope: 'hud_snapshot_request', aspectPreset }, error: null };
    }
    case 'hud_snapshot_ready':
      return validateSnapshotReadyPatch(payload);
    case 'reset': {
      const targetScope = payload.targetScope === undefined ? 'all' : payload.targetScope;
      if (typeof targetScope !== 'string' || !ALLOWED_RESET_SCOPES.has(targetScope)) {
        return { ok: false, value: null, error: `invalid reset targetScope: ${String(targetScope)}` };
      }
      return { ok: true, value: { scope: 'reset', targetScope }, error: null };
    }
    default:
      return { ok: false, value: null, error: `unknown ui.patch scope: ${String(payload.scope)}` };
  }
}
