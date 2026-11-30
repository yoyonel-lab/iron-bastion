/**
 * Centralized Arwing V2 livery presets & material finish profiles (pure foundational SSOT).
 * Zero Three.js dependencies so `core/settings.js`, `entities/ArwingRig.js`, `ui/settingsPanel.js`,
 * and VitePress 3D inspectors can share the exact same contract.
 */

const HEX_RE = /^#[0-9a-f]{6}$/i;

export const ARWING_FINISHES = Object.freeze({
  MATTE: Object.freeze({
    label: 'Matte',
    whiteRoughness: 0.54,
    whiteMetalness: 0.1,
    blueRoughness: 0.5,
    blueMetalness: 0.34,
    accentRoughness: 0.48,
    accentMetalness: 0.1,
    envMul: 0.55,
  }),
  SATIN: Object.freeze({
    label: 'Satin',
    whiteRoughness: 0.24,
    whiteMetalness: 0.22,
    blueRoughness: 0.26,
    blueMetalness: 0.78,
    accentRoughness: 0.25,
    accentMetalness: 0.18,
    envMul: 0.9,
  }),
  METALLIC: Object.freeze({
    label: 'Metallic',
    whiteRoughness: 0.14,
    whiteMetalness: 0.62,
    blueRoughness: 0.15,
    blueMetalness: 0.92,
    accentRoughness: 0.16,
    accentMetalness: 0.58,
    envMul: 1.25,
  }),
});

export const ARWING_LIVERIES = Object.freeze({
  CORNERIA: Object.freeze({
    label: 'Corneria Classic',
    shipPrimary: '#eef3fa',
    shipSecondary: '#1640c4',
    shipAccent: '#ffd800',
    shipTrim: '#e61e2a',
    shipCanopy: '#081a38',
    shipFinish: 'SATIN',
  }),
  STAR_WOLF: Object.freeze({
    label: 'Star Wolf',
    shipPrimary: '#3e4756',
    shipSecondary: '#b81d38',
    shipAccent: '#ff8c1a',
    shipTrim: '#cfd8e6',
    shipCanopy: '#380814',
    shipFinish: 'METALLIC',
  }),
  STEALTH: Object.freeze({
    label: 'Stealth Carbon',
    shipPrimary: '#222a38',
    shipSecondary: '#2d3f5e',
    shipAccent: '#00e5ff',
    shipTrim: '#22d3ee',
    shipCanopy: '#050c18',
    shipFinish: 'MATTE',
  }),
  VALKYRIE: Object.freeze({
    label: 'Valkyrie Gold',
    shipPrimary: '#f7f3e8',
    shipSecondary: '#c99324',
    shipAccent: '#22e58c',
    shipTrim: '#1d4ed8',
    shipCanopy: '#2a1c06',
    shipFinish: 'METALLIC',
  }),
  CRIMSON_ACE: Object.freeze({
    label: 'Crimson Ace',
    shipPrimary: '#c41e2e',
    shipSecondary: '#e6edf7',
    shipAccent: '#ffd800',
    shipTrim: '#1a202c',
    shipCanopy: '#281a04',
    shipFinish: 'SATIN',
  }),
  EMERALD_VIPER: Object.freeze({
    label: 'Emerald Viper',
    shipPrimary: '#1c5c3b',
    shipSecondary: '#bdd0d8',
    shipAccent: '#a8f028',
    shipTrim: '#f59e0b',
    shipCanopy: '#06261a',
    shipFinish: 'SATIN',
  }),
});

export const ARWING_LIVERY_KEYS = Object.freeze(Object.keys(ARWING_LIVERIES));
export const ARWING_FINISH_KEYS = Object.freeze(Object.keys(ARWING_FINISHES));

export function normalizeHexColor(val, fallback) {
  if (typeof val === 'string' && HEX_RE.test(val.trim())) return val.trim().toLowerCase();
  return fallback;
}

export function resolveArwingLivery(settings) {
  const def = ARWING_LIVERIES.CORNERIA;
  const presetKey = typeof settings?.shipLivery === 'string' ? settings.shipLivery : 'CORNERIA';
  const base = ARWING_LIVERIES[presetKey] || def;
  const isCustom = presetKey === 'CUSTOM';
  const finishKey = ARWING_FINISHES[settings?.shipFinish] ? settings.shipFinish : base.shipFinish;
  return {
    preset: isCustom ? 'CUSTOM' : ARWING_LIVERIES[presetKey] ? presetKey : 'CORNERIA',
    primary: isCustom ? normalizeHexColor(settings?.shipPrimary, def.shipPrimary) : base.shipPrimary,
    secondary: isCustom ? normalizeHexColor(settings?.shipSecondary, def.shipSecondary) : base.shipSecondary,
    accent: isCustom ? normalizeHexColor(settings?.shipAccent, def.shipAccent) : base.shipAccent,
    trim: isCustom ? normalizeHexColor(settings?.shipTrim, def.shipTrim) : base.shipTrim,
    canopy: isCustom ? normalizeHexColor(settings?.shipCanopy, def.shipCanopy) : base.shipCanopy,
    finishKey,
    finish: ARWING_FINISHES[finishKey],
  };
}
