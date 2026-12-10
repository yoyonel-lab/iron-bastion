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

export const normalizeHexColor = (val, fallback) =>
  typeof val === 'string' && HEX_RE.test(val.trim()) ? val.trim().toLowerCase() : fallback;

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
