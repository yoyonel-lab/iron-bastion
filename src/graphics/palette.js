// @ts-check
import * as THREE from 'three';
import { BUILTIN_BIOMES } from '../core/biomesBuiltin.js';
import { getBiomeSpec } from '../core/biomeRegistry.js';
import { BUILTIN_FACTION_ENERGY_SPEC } from '../core/vfxBuiltin.js';

/**
 * Parses a compact whitespace-delimited `key:value` string into a frozen lookup map.
 * @template T
 * @param {string} s
 * @param {(raw: string) => T} fn
 * @returns {Readonly<Record<string, T>>}
 */
const parseMap = (s, fn) =>
  Object.freeze(
    Object.fromEntries(
      s
        .trim()
        .split(/\s+/)
        .map((e) => {
          const [k, v] = e.split(':');
          return [k, fn(v)];
        })
    )
  );

/**
 * Linear HDR RGB intensity triples (`[r, g, b]` > 1.0 for bloom-driving emissives) keyed by VFX/actor role,
 * sourced from the JSON-First SSOT (`assets/studio/vfx/vfx_catalog.json` -> `vfxBuiltin.js`).
 * Inner `[r, g, b]` arrays are mutated in place by `patchFactionEnergy` for zero-allocation Studio live-sync.
 * @type {Readonly<Record<string, number[]>>}
 */
export const FACTION_ENERGY = parseMap(BUILTIN_FACTION_ENERGY_SPEC, (v) => v.split(',').map(Number));
/** @type {Map<readonly number[], THREE.Color[]>} */
export const HDR_COLOR_BINDINGS = new Map();

/**
 * Base sRGB-authored surface material hex colors (`0xRRGGBB` integers) keyed by surface identifier.
 * @type {Readonly<Record<string, number>>}
 */
export const SURFACE_HEX = parseMap(
  `arwingWhite:f8faff arwingCobalt:1e5cff arwingCobaltEmissive:082688 arwingSlate:90a0b8
  arwingYellow:ffd800 arwingYellowEmissive:6e5000 arwingRed:e61e2a arwingRedEmissive:380508
  arwingDark:1c2434 arwingGlass:081a38 arwingVapor:bfe9ff reticleNear:44f59a reticleFar:ffbe4d
  reticleHit:ffe46b reticleArmor:94b8d8 rock:9aa4af armor:c2ccd8 oilRig:ffffff radome:f4f7fb yellowModule:c7922c darkDeck:627082
  foamCollar:dff2ff canyonCliff:c26e42 canyonMesa:8c472b canyonBridge:dfb056 riverFoam:dcc7a4
  jungleCanopyDeep:195222 jungleCanopyDeepEmissive:061b0a jungleCanopyMid:4fc849
  jungleCanopyMidEmissive:103614 jungleCanopySun:b5eb4e jungleCanopySunEmissive:204810
  jungleTrunk:7c5a42 jungleSnag:e6e0cf jungleMossRock:d2d4b4 jungleMossRockEmissive:1c2216
  jungleWaterFoam:e6f9ff jungleMist:eaf8ff tropicalFlower:ff4628 tropicalFlowerEmissive:3b0b04
  jungleEarth:7c5c38 jungleEarthEmissive:16120a jungleGrass:569c2c jungleGrassEmissive:0e1d06
  woodPlank:a47c54 woodPlankEmissive:1a1108 thatchRoof:d4a259 thatchRoofEmissive:221608
  cabinDark:1e1712 boaArmor:3ba866 boaSaddle:f4aa2c boaBelly:7a8a98 frigateCrimson:9b2434
  frigateDark:262c38 skimmerSlate:354354 skimmerWake:dff5ff crawlerSand:c28a4b crawlerDark:2d2a2e
  gunshipHull:8f402b interceptorOrange:d45b2c`,
  (v) => Number.parseInt(v, 16)
);

/**
 * @typedef {Object} BiomeLightingEntry
 * @property {number} fog - Hex color (`0xRRGGBB`) for scene linear/exp fog.
 * @property {number} sun - Hex color (`0xRRGGBB`) for primary directional sunlight.
 * @property {number} hemiSky - Hex color (`0xRRGGBB`) for hemisphere sky fill.
 * @property {number} hemiGround - Hex color (`0xRRGGBB`) for hemisphere ground bounce.
 */

const mkBL = ({ fog, sun, hemiSky, hemiGround }) => Object.freeze({ fog, sun, hemiSky, hemiGround });

/**
 * Per-sector (`1` = Ocean/Bastion, `2` = Canyon, `3` = Jungle/Amazon) atmospheric lighting palettes
 * derived directly from the JSON-First SSOT (`assets/studio/biomes/*.json` -> `biomesBuiltin.js`).
 * @type {Readonly<Record<number, Readonly<BiomeLightingEntry>>>}
 */
export const BIOME_LIGHTING_PALETTE = Object.freeze({
  1: mkBL(BUILTIN_BIOMES[0].lighting),
  2: mkBL(BUILTIN_BIOMES[1].lighting),
  3: mkBL(BUILTIN_BIOMES[2].lighting),
});

/** Resolves lighting entry for any registered biome key or 0-based index (0-alloc). */
export const resolveBiomeLighting = (biomeKeyOrIndex) => getBiomeSpec(biomeKeyOrIndex).lighting;

/**
 * Instantiates a `THREE.Color` from a linear HDR `[r, g, b]` triple (preserves values > 1.0 for bloom)
 * and registers it for zero-allocation in-place live updates when sourced from `FACTION_ENERGY`.
 * @param {readonly number[]} rgb - Linear RGB components `[r, g, b]`.
 * @returns {THREE.Color}
 */
export const hdrColor = (rgb) => {
  const c = new THREE.Color(rgb[0], rgb[1], rgb[2]);
  (HDR_COLOR_BINDINGS.get(rgb) || HDR_COLOR_BINDINGS.set(rgb, []).get(rgb)).push(c);
  return c;
};
