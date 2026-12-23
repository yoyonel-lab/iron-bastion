// @ts-check
const HEX_RE = /^#[0-9a-f]{6}$/i;
const fin = (
  label,
  whiteRoughness,
  whiteMetalness,
  blueRoughness,
  blueMetalness,
  accentRoughness,
  accentMetalness,
  envMul
) =>
  Object.freeze({
    label,
    whiteRoughness,
    whiteMetalness,
    blueRoughness,
    blueMetalness,
    accentRoughness,
    accentMetalness,
    envMul,
  });
const liv = (label, shipPrimary, shipSecondary, shipAccent, shipTrim, shipCanopy, shipFinish) =>
  Object.freeze({ label, shipPrimary, shipSecondary, shipAccent, shipTrim, shipCanopy, shipFinish });

/**
 * @typedef {Object} ArwingFinishSpec
 * @property {string} label Display name (UI only; never persisted).
 * @property {number} whiteRoughness PBR roughness [0, 1] for primary white hull zones.
 * @property {number} whiteMetalness PBR metalness [0, 1] for primary white hull zones.
 * @property {number} blueRoughness PBR roughness [0, 1] for secondary wing/stripe zones.
 * @property {number} blueMetalness PBR metalness [0, 1] for secondary wing/stripe zones.
 * @property {number} accentRoughness PBR roughness [0, 1] for accent/weapon trim zones.
 * @property {number} accentMetalness PBR metalness [0, 1] for accent/weapon trim zones.
 * @property {number} envMul Environment map reflection intensity multiplier.
 */

/**
 * @typedef {Object} ArwingLiverySpec
 * @property {string} label Display name (UI only; never persisted).
 * @property {string} shipPrimary Lowercase `#rrggbb` primary hull color.
 * @property {string} shipSecondary Lowercase `#rrggbb` secondary wing color.
 * @property {string} shipAccent Lowercase `#rrggbb` accent/emissive trim color.
 * @property {string} shipTrim Lowercase `#rrggbb` intake/detail trim color.
 * @property {string} shipCanopy Lowercase `#rrggbb` cockpit canopy tint color.
 * @property {'MATTE' | 'SATIN' | 'METALLIC'} shipFinish Default PBR finish key.
 */

/**
 * @typedef {{ h: number, s: number, l: number }} HslColor
 */

/**
 * @typedef {Object} ResolvedArwingLivery
 * @property {string} preset Resolved livery key (`ARWING_LIVERY_KEYS` or `'CUSTOM'`).
 * @property {string} primary Sanitized `#rrggbb` primary hull color.
 * @property {string} secondary Sanitized `#rrggbb` secondary wing color.
 * @property {string} accent Sanitized `#rrggbb` accent color.
 * @property {string} trim Sanitized `#rrggbb` trim color.
 * @property {string} canopy Sanitized `#rrggbb` canopy tint color.
 * @property {string} finishKey Resolved finish preset key (`'MATTE' | 'SATIN' | 'METALLIC'`).
 * @property {ArwingFinishSpec} finish Resolved PBR finish parameters.
 */

/**
 * Frozen PBR material finish presets controlling hull roughness, metalness, and IBL response.
 * @type {Readonly<Record<'MATTE' | 'SATIN' | 'METALLIC', ArwingFinishSpec>>}
 */
export const ARWING_FINISHES = Object.freeze({
  MATTE: fin('Matte', 0.54, 0.1, 0.5, 0.34, 0.48, 0.1, 0.55),
  SATIN: fin('Satin', 0.24, 0.22, 0.26, 0.78, 0.25, 0.18, 0.9),
  METALLIC: fin('Metallic', 0.14, 0.62, 0.15, 0.92, 0.16, 0.58, 1.25),
});

/**
 * Built-in squadron livery color palettes and default PBR finish pairings.
 * Note: `label` is display-only metadata and must never be leaked into persisted settings.
 * @type {Readonly<Record<string, ArwingLiverySpec>>}
 */
export const ARWING_LIVERIES = Object.freeze({
  CORNERIA: liv('Corneria Classic', '#eef3fa', '#1640c4', '#ffd800', '#e61e2a', '#081a38', 'SATIN'),
  STAR_WOLF: liv('Star Wolf', '#3e4756', '#b81d38', '#ff8c1a', '#cfd8e6', '#380814', 'METALLIC'),
  STEALTH: liv('Stealth Carbon', '#222a38', '#2d3f5e', '#00e5ff', '#22d3ee', '#050c18', 'MATTE'),
  VALKYRIE: liv('Valkyrie Gold', '#f7f3e8', '#c99324', '#22e58c', '#1d4ed8', '#2a1c06', 'METALLIC'),
  CRIMSON_ACE: liv('Crimson Ace', '#c41e2e', '#e6edf7', '#ffd800', '#1a202c', '#281a04', 'SATIN'),
  EMERALD_VIPER: liv('Emerald Viper', '#1c5c3b', '#bdd0d8', '#a8f028', '#f59e0b', '#06261a', 'SATIN'),
});

/**
 * Ordered list of built-in livery preset keys (excludes `'CUSTOM'`).
 * @type {readonly string[]}
 */
export const ARWING_LIVERY_KEYS = Object.freeze(Object.keys(ARWING_LIVERIES));

/**
 * Ordered list of PBR finish preset keys (`MATTE`, `SATIN`, `METALLIC`).
 * @type {readonly string[]}
 */
export const ARWING_FINISH_KEYS = Object.freeze(Object.keys(ARWING_FINISHES));

/**
 * Default primary hull `#rrggbb` hex color (`CORNERIA` primary white).
 * @type {string}
 */
export const DEFAULT_SHIP_COLOR = ARWING_LIVERIES.CORNERIA.shipPrimary;

/**
 * Curated tactical `[hex, label]` color swatches offered in the livery customizer UI.
 * @type {readonly (readonly string[])[]}
 */
export const SHIP_TACTICAL_SWATCHES = Object.freeze([
  Object.freeze(['#eef3fa', 'Corneria White']),
  Object.freeze(['#3e4756', 'Carbon Slate']),
  Object.freeze(['#1640c4', 'Corneria Blue']),
  Object.freeze(['#00e5ff', 'Cyber Cyan']),
  Object.freeze(['#ffd800', 'Wingtip Gold']),
  Object.freeze(['#ff8c1a', 'Star Wolf Amber']),
  Object.freeze(['#e61e2a', 'Squadron Crimson']),
  Object.freeze(['#22e58c', 'Emerald Viper']),
  Object.freeze(['#8b5cf6', 'Plasma Violet']),
  Object.freeze(['#081a38', 'Canopy Deep']),
]);

/**
 * Validates and normalizes a 6-digit `#rrggbb` hex color string to lowercase.
 * Returns `fallback` when `val` is not a valid `#rrggbb` string.
 * @param {unknown} val Candidate color string.
 * @param {string} fallback Fallback `#rrggbb` hex color when validation fails.
 * @returns {string} Lowercase `#rrggbb` hex string or `fallback`.
 */
export const normalizeHexColor = (val, fallback) =>
  typeof val === 'string' && HEX_RE.test(val.trim()) ? val.trim().toLowerCase() : fallback;

const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

/**
 * Converts a `#rrggbb` hex color string into integer HSL components.
 * Falls back to `DEFAULT_SHIP_COLOR` if `hex` is invalid.
 * @param {unknown} hex Input `#rrggbb` hex color string.
 * @returns {HslColor} Integer hue `[0, 359]` deg, saturation `[0, 100]` %, and lightness `[0, 100]` %.
 */
export function hexToHsl(hex) {
  const clean = normalizeHexColor(hex, DEFAULT_SHIP_COLOR);
  const r = Number.parseInt(clean.slice(1, 3), 16) / 255;
  const g = Number.parseInt(clean.slice(3, 5), 16) / 255;
  const b = Number.parseInt(clean.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d > 1e-6) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h: Math.round(h) % 360, s: clampInt(s * 100, 0, 100), l: clampInt(l * 100, 0, 100) };
}

/**
 * Converts HSL components into a lowercase `#rrggbb` hex color string.
 * @param {number} h Hue in degrees (wrapped modulo 360).
 * @param {number} s Saturation percentage (clamped to `[0, 100]`).
 * @param {number} l Lightness percentage (clamped to `[0, 100]`).
 * @returns {string} Lowercase `#rrggbb` hex string.
 */
export function hslToHex(h, s, l) {
  const hue = (((Number(h) || 0) % 360) + 360) % 360;
  const sat = clampInt(s, 0, 100) / 100;
  const lig = clampInt(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r, g, b;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const ch = (v) =>
    Math.max(0, Math.min(255, Math.round((v + m) * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

/**
 * Resolves the active Arwing livery palette and PBR finish from user settings.
 * Uses sanitized user zone colors when `shipLivery === 'CUSTOM'`, otherwise pulls
 * from `ARWING_LIVERIES` (falling back to `CORNERIA` on unknown keys).
 * @param {Partial<import('./types.js').Settings> | null | undefined} settings Persisted or partial user settings.
 * @returns {ResolvedArwingLivery} Resolved zone colors and PBR finish specification.
 */
export function resolveArwingLivery(settings) {
  const def = ARWING_LIVERIES.CORNERIA;
  const presetKey = typeof settings?.shipLivery === 'string' ? settings.shipLivery : 'CORNERIA';
  const base = ARWING_LIVERIES[presetKey] || def;
  const isCustom = presetKey === 'CUSTOM';
  const finishKey = ARWING_FINISHES[settings?.shipFinish] ? settings.shipFinish : base.shipFinish;
  const pick = (k) => (isCustom ? normalizeHexColor(settings?.[k], def[k]) : base[k]);
  return {
    preset: isCustom ? 'CUSTOM' : ARWING_LIVERIES[presetKey] ? presetKey : 'CORNERIA',
    primary: pick('shipPrimary'),
    secondary: pick('shipSecondary'),
    accent: pick('shipAccent'),
    trim: pick('shipTrim'),
    canopy: pick('shipCanopy'),
    finishKey,
    finish: ARWING_FINISHES[finishKey],
  };
}
