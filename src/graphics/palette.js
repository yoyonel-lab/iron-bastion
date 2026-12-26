// @ts-check
import * as THREE from 'three';
import { BUILTIN_BIOMES } from '../core/biomesBuiltin.js';
import { getBiomeSpec } from '../core/biomeRegistry.js';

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
 * Linear HDR RGB intensity triples (`[r, g, b]` > 1.0 for bloom-driving emissives) keyed by VFX/actor role.
 * @type {Readonly<Record<string, number[]>>}
 */
export const FACTION_ENERGY = parseMap(
  `playerBolt:0.4,2.8,1.3 hyperBolt:0.5,2.4,3.6 homingBolt:3.2,2.1,0.4 enemyBolt:3.4,0.65,0.3
  arwingEngine:0.45,2.3,3.2 arwingMach:0.75,2.7,3.8 arwingHexShield:0.35,1.9,2.8
  bossBeacon:3.8,0.45,3.2 bossMuzzle:5.2,2.2,0.4 bossCoreCrimson:3.4,0.55,1.65
  xfoilEnergy:0.45,2.3,3.0 xfoilEye:2.8,0.45,2.2 skimmerCanopy:2.5,0.7,0.3 crawlerVisor:3.1,1.35,0.25
  hdrFlare:3.6,1.45,0.25 hdrStrobe:3.2,0.22,0.18 cabinLantern:2.4,1.55,0.55
  fbCore:3.6,2.2,0.65 fbShock:3.2,1.4,0.35 fbPuff:1.45,0.42,0.14
  ricochetBolt:1.5,2.2,3.2 ricochetCore:2.6,3.1,3.8 ricochetShock:1.1,1.9,3.0 ricochetSpark:0.75,1.15,1.65`,
  (v) => v.split(',').map(Number)
);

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

/**
 * Per-sector (`1` = Ocean/Bastion, `2` = Canyon, `3` = Jungle/Amazon) atmospheric lighting palettes
 * derived directly from the JSON-First SSOT (`assets/studio/biomes/*.json` -> `biomesBuiltin.js`).
 * @type {Readonly<Record<number, Readonly<BiomeLightingEntry>>>}
 */
export const BIOME_LIGHTING_PALETTE = Object.freeze({
  1: Object.freeze({
    fog: BUILTIN_BIOMES[0].lighting.fog,
    sun: BUILTIN_BIOMES[0].lighting.sun,
    hemiSky: BUILTIN_BIOMES[0].lighting.hemiSky,
    hemiGround: BUILTIN_BIOMES[0].lighting.hemiGround,
  }),
  2: Object.freeze({
    fog: BUILTIN_BIOMES[1].lighting.fog,
    sun: BUILTIN_BIOMES[1].lighting.sun,
    hemiSky: BUILTIN_BIOMES[1].lighting.hemiSky,
    hemiGround: BUILTIN_BIOMES[1].lighting.hemiGround,
  }),
  3: Object.freeze({
    fog: BUILTIN_BIOMES[2].lighting.fog,
    sun: BUILTIN_BIOMES[2].lighting.sun,
    hemiSky: BUILTIN_BIOMES[2].lighting.hemiSky,
    hemiGround: BUILTIN_BIOMES[2].lighting.hemiGround,
  }),
});

/** Resolves lighting entry for any registered biome key or 0-based index (0-alloc). */
export const resolveBiomeLighting = (biomeKeyOrIndex) => getBiomeSpec(biomeKeyOrIndex).lighting;

/**
 * Instantiates a `THREE.Color` from a linear HDR `[r, g, b]` triple (preserves values > 1.0 for bloom).
 * @param {readonly number[]} rgb - Linear RGB components `[r, g, b]`.
 * @returns {THREE.Color}
 */
export const hdrColor = (rgb) => new THREE.Color(rgb[0], rgb[1], rgb[2]);
