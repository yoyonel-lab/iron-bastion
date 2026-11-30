import * as THREE from 'three';

/**
 * Centralized Iron Bastion visual palette & faction energy language:
 * - Cornerian / Player energy: Cyan & Emerald (lasers, thrusters, shield dome, close reticle)
 * - Tech / Homing / Pickups: Gold & Amber (homing bolts, far reticle, lantern beacons, warning strobes)
 * - Hostile / Enemy energy: Crimson, Magenta & Magma Orange (enemy bolts, visors, boss cores, barbette muzzles)
 */
export const FACTION_ENERGY = Object.freeze({
  playerBolt: [0.4, 2.8, 1.3],
  hyperBolt: [0.5, 2.4, 3.6],
  homingBolt: [3.2, 2.1, 0.4],
  enemyBolt: [3.4, 0.65, 0.3],
  arwingEngine: [0.45, 2.3, 3.2],
  arwingMach: [0.75, 2.7, 3.8],
  arwingHexShield: [0.35, 1.9, 2.8],
  bossBeacon: [3.8, 0.45, 3.2],
  bossMuzzle: [5.2, 2.2, 0.4],
  bossCoreCrimson: [3.4, 0.55, 1.65],
  xfoilEnergy: [0.45, 2.3, 3.0],
  xfoilEye: [2.8, 0.45, 2.2],
  skimmerCanopy: [2.5, 0.7, 0.3],
  crawlerVisor: [3.1, 1.35, 0.25],
  hdrFlare: [3.6, 1.45, 0.25],
  hdrStrobe: [3.2, 0.22, 0.18],
  cabinLantern: [2.4, 1.55, 0.55],
  fbCore: [3.6, 2.2, 0.65],
  fbShock: [3.2, 1.4, 0.35],
  fbPuff: [1.45, 0.42, 0.14],
  ricochetBolt: [1.5, 2.2, 3.2],
  ricochetCore: [2.6, 3.1, 3.8],
  ricochetShock: [1.1, 1.9, 3.0],
  ricochetSpark: [0.75, 1.15, 1.65],
});

export const SURFACE_HEX = Object.freeze({
  arwingWhite: 0xf8faff,
  arwingCobalt: 0x1e5cff,
  arwingCobaltEmissive: 0x082688,
  arwingSlate: 0x90a0b8,
  arwingYellow: 0xffd800,
  arwingYellowEmissive: 0x6e5000,
  arwingRed: 0xe61e2a,
  arwingRedEmissive: 0x380508,
  arwingDark: 0x1c2434,
  arwingGlass: 0x081a38,
  arwingVapor: 0xbfe9ff,
  reticleNear: 0x44f59a,
  reticleFar: 0xffbe4d,
  reticleHit: 0xffe46b,
  reticleArmor: 0x94b8d8,

  rock: 0x9aa4af,
  armor: 0xc2ccd8,
  yellowModule: 0xc7922c,
  darkDeck: 0x627082,
  foamCollar: 0xdff2ff,

  canyonCliff: 0xc26e42,
  canyonMesa: 0x8c472b,
  canyonBridge: 0x6b5c50,
  riverFoam: 0xdcc7a4,

  jungleCanopyDeep: 0x2a883d,
  jungleCanopyDeepEmissive: 0x09260f,
  jungleCanopyMid: 0x4fc849,
  jungleCanopyMidEmissive: 0x103614,
  jungleCanopySun: 0xa6e84b,
  jungleCanopySunEmissive: 0x1c4512,
  jungleTrunk: 0x7c5a42,
  jungleSnag: 0xe6e0cf,
  jungleMossRock: 0xd2d4b4,
  jungleMossRockEmissive: 0x1c2216,
  jungleWaterFoam: 0xe6f9ff,
  jungleMist: 0xeaf8ff,
  tropicalFlower: 0xff4628,
  tropicalFlowerEmissive: 0x3b0b04,
  jungleEarth: 0x7c5c38,
  jungleEarthEmissive: 0x16120a,
  jungleGrass: 0x569c2c,
  jungleGrassEmissive: 0x0e1d06,
  woodPlank: 0xa47c54,
  woodPlankEmissive: 0x1a1108,
  thatchRoof: 0xd4a259,
  thatchRoofEmissive: 0x221608,
  cabinDark: 0x1e1712,

  boaArmor: 0x3ba866,
  boaSaddle: 0xf4aa2c,
  boaBelly: 0x7a8a98,

  frigateCrimson: 0x9b2434,
  frigateDark: 0x262c38,
  skimmerSlate: 0x354354,
  skimmerWake: 0xdff5ff,
  crawlerSand: 0xc28a4b,
  crawlerDark: 0x2d2a2e,
  gunshipHull: 0x8f402b,
  interceptorOrange: 0xd45b2c,
});

/**
 * Canonical Biome Lighting & Fog Hex Palette (SSOT shared between `environment.js` and `giSceneExtractor.js`).
 */
export const BIOME_LIGHTING_PALETTE = Object.freeze({
  1: Object.freeze({ fog: 0x98a6be, sun: 0xffcf94, hemiSky: 0x8bb6e0, hemiGround: 0x223a4e }),
  2: Object.freeze({ fog: 0xc49470, sun: 0xffbe76, hemiSky: 0x9ac2eb, hemiGround: 0x6b3e24 }),
  3: Object.freeze({ fog: 0x7ac3ef, sun: 0xffe8b8, hemiSky: 0x6ec3ff, hemiGround: 0x215829 }),
});

/** Allocates a THREE.Color from an RGB tuple in FACTION_ENERGY. */
export function hdrColor(rgb) {
  return new THREE.Color(rgb[0], rgb[1], rgb[2]);
}
