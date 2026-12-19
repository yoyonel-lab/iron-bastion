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

export const ARWING_FINISHES = Object.freeze({
  MATTE: fin('Matte', 0.54, 0.1, 0.5, 0.34, 0.48, 0.1, 0.55),
  SATIN: fin('Satin', 0.24, 0.22, 0.26, 0.78, 0.25, 0.18, 0.9),
  METALLIC: fin('Metallic', 0.14, 0.62, 0.15, 0.92, 0.16, 0.58, 1.25),
});

export const ARWING_LIVERIES = Object.freeze({
  CORNERIA: liv('Corneria Classic', '#eef3fa', '#1640c4', '#ffd800', '#e61e2a', '#081a38', 'SATIN'),
  STAR_WOLF: liv('Star Wolf', '#3e4756', '#b81d38', '#ff8c1a', '#cfd8e6', '#380814', 'METALLIC'),
  STEALTH: liv('Stealth Carbon', '#222a38', '#2d3f5e', '#00e5ff', '#22d3ee', '#050c18', 'MATTE'),
  VALKYRIE: liv('Valkyrie Gold', '#f7f3e8', '#c99324', '#22e58c', '#1d4ed8', '#2a1c06', 'METALLIC'),
  CRIMSON_ACE: liv('Crimson Ace', '#c41e2e', '#e6edf7', '#ffd800', '#1a202c', '#281a04', 'SATIN'),
  EMERALD_VIPER: liv('Emerald Viper', '#1c5c3b', '#bdd0d8', '#a8f028', '#f59e0b', '#06261a', 'SATIN'),
});

export const ARWING_LIVERY_KEYS = Object.freeze(Object.keys(ARWING_LIVERIES));
export const ARWING_FINISH_KEYS = Object.freeze(Object.keys(ARWING_FINISHES));
export const DEFAULT_SHIP_COLOR = ARWING_LIVERIES.CORNERIA.shipPrimary;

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

export const normalizeHexColor = (val, fallback) =>
  typeof val === 'string' && HEX_RE.test(val.trim()) ? val.trim().toLowerCase() : fallback;

const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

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
