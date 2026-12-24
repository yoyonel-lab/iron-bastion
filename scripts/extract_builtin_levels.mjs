#!/usr/bin/env node
/**
 * Extracts bit-exact S1, S2, S3 corridor scenery, waves, G-Rings, waterfall, and boss arena specs
 * into JSON-First SSOT files under `assets/studio/levels/sector_01..03.json` + `index.json`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLevelDefinition, LEVEL_SCHEMA_VERSION } from '../src/core/levelSchema.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEVELS_DIR = path.join(ROOT, 'assets/studio/levels');
const TAU = Math.PI * 2;
const side = (i) => (i % 2 === 0 ? -1 : 1);

function buildDefaultRings(relativeToFloor = true) {
  const rings = [];
  for (let r = 0; r < 5; r++) {
    rings.push({
      x: r % 2 === 0 ? -10.5 : 10.5,
      y: 6.5 + (r % 3) * 4.2,
      z: -155,
      isUpgrade: r % 2 === 0,
      relativeToFloor,
    });
  }
  return rings;
}

function seaStackVariant(tall, i) {
  if (tall) return i % 2 === 1 ? 'tallMonolith' : 'tallHeadland';
  return i % 2 === 0 ? 'shortReef' : 'shortUndercut';
}

function buildSector1Props() {
  const rigSpots = [
    [0, -72],
    [-16, -158],
    [15, -236],
    [0, -302],
  ];
  const bastionSpots = [
    [-34, -48],
    [35, -124],
    [-37, -200],
    [33, -274],
  ];
  const props = [];
  for (const [idx, [x, z]] of rigSpots.entries()) {
    props.push({ kind: 'oilrig', x, y: 0, z, scale: 1.32, rotY: 0, variant: idx });
  }
  for (const [x, z] of bastionSpots) {
    props.push({ kind: 'bastion', x, y: 0, z, scale: 1.35, rotY: 0 });
  }
  for (let i = 0; i < 14; i++) {
    const tall = i % 3 === 0;
    let sx = side(i) * (32 + ((i * 7) % 24));
    const sz = -25 - i * 21;
    if (bastionSpots.some(([bx, bz]) => Math.hypot(sx - bx, sz - bz) < 22)) sx = -sx;
    props.push({
      kind: 'seastack',
      x: sx,
      y: 0,
      z: sz,
      scale: 1.38,
      rotY: (i * 0.9) % TAU,
      variant: seaStackVariant(tall, i),
      meta: { type: 'seastack', radius: (tall ? 4.8 : 6.2) * 0.85, height: tall ? 22 : 14 },
    });
  }
  return props;
}

function buildSector1Waves() {
  const waveComms = {
    2: {
      freq: 280,
      duration: 4.0,
      speaker: 'PEPPY // VETERAN',
      msg: 'Do a Barrel Roll (Q/E) to deflect incoming plasma fire!',
      color: '#ffbe4d',
    },
    5: {
      freq: 330,
      duration: 4.0,
      speaker: 'FALCO // WING',
      msg: 'Heavy Crimson Frigate ahead! Hold RMB/K for Homing Lock-On!',
      color: '#57e6ff',
    },
  };
  const waves = [];
  for (let w = 0; w < 11; w++) {
    const enemies = [];
    if (w % 3 === 0) {
      for (let i = -1; i <= 1; i++) {
        enemies.push({
          kind: 'xfoil',
          x: i * 12.5,
          y: 7.5 + Math.abs(i) * 4.5,
          z: -135 - Math.abs(i) * 8,
          patternOffset: i,
          pattern: 'weave',
        });
      }
    } else if (w % 3 === 1) {
      enemies.push(
        { kind: 'skimmer', x: -15, y: 0.55, z: -140, patternOffset: 0, pattern: 'weave' },
        { kind: 'skimmer', x: 15, y: 0.55, z: -150, patternOffset: 2, pattern: 'weave' },
        { kind: 'xfoil', x: 0, y: 15.5, z: -138, patternOffset: 1, pattern: 'weave' }
      );
    } else {
      enemies.push(
        { kind: 'frigate', x: w % 2 === 0 ? -11 : 11, y: 12.0, z: -150, patternOffset: w, pattern: 'weave' },
        { kind: 'xfoil', x: -18, y: 6.5, z: -138, patternOffset: 0, pattern: 'weave' },
        { kind: 'xfoil', x: 18, y: 15.5, z: -138, patternOffset: 3, pattern: 'weave' }
      );
    }
    waves.push({ index: w, relativeToFloor: false, enemies, ...(waveComms[w] ? { comms: waveComms[w] } : {}) });
  }
  return waves;
}

function buildSector1() {
  const props = buildSector1Props();
  const waves = buildSector1Waves();

  return {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 1,
    key: 's1',
    name: 'SECTOR 01 // IRON BASTION',
    biome: 'ocean',
    bossArchetype: 'iron_bastion',
    hashes: ['#level1', '#ocean', '#boss', '#boss1'],
    corridor: { boundX: 26, minY: 2.2, maxY: 20.5, minZ: -310, maxZ: 45, spanZ: 355, plateauY: 0 },
    pacing: {
      phase1DurationSec: 50,
      waveStartSec: 2.2,
      waveIntervalSec: 4.0,
      maxWaves: 11,
      ringStartSec: 6.5,
      ringIntervalSec: 8.5,
      maxRings: 5,
      approachLeadSec: 3.0,
    },
    bossArena: {
      backdropCullZ: -180,
      clearHalfX: 42,
      anchoredApproach: true,
      anchoredBoss: true,
      hasBackdrop: false,
      coreHp: 220,
      introSpeaker: 'IRON COMMANDER',
      introMsg: 'Welcome to Iron Bastion, Cornerian! Witness our dreadnought shields!',
      defeatSpeaker: 'IRON COMMANDER',
      defeatMsg: 'Impossible! Carrier hull breached... abandoning bridge!',
    },
    waterfall: null,
    entryComms: null,
    initialEncounter: {
      waveCursorStart: 0,
      enemies: [
        { kind: 'xfoil', x: -7, y: 8.5, z: -72, patternOffset: 0, pattern: 'weave' },
        { kind: 'xfoil', x: 7, y: 7.0, z: -80, patternOffset: 1.5, pattern: 'weave' },
      ],
      ring: { x: 0, y: 5.2, z: -56, isUpgrade: true },
      startComms: {
        freq: 360,
        duration: 4.4,
        speaker: 'FOX // LEADER',
        msg: 'All wings report in! Thread the oil-rig legs and watch for X-Foils!',
        color: '#57e6ff',
      },
    },
    bezierCurves: [],
    waves,
    rings: buildDefaultRings(true),
    scenery: { props },
  };
}

function buildSector2Props() {
  const props = [];
  for (let i = 0; i < 16; i++) {
    props.push({
      kind: 'canyoncliff',
      x: side(i) * (42 + ((i * 5) % 12)),
      y: 0,
      z: -20 - i * 21,
      scale: 1.45,
      rotY: (i * 0.7) % TAU,
      variant: i % 3,
      meta: { type: 'canyoncliff', height: 24 + (i % 3) * 6 },
    });
  }
  for (let i = 0; i < 10; i++) {
    const t = i % 3 === 0;
    props.push({
      kind: 'butte',
      x: side(i) * (22 + ((i * 6) % 11)),
      y: 0,
      z: -34 - i * 33,
      scale: 1.38,
      rotY: (i * 1.1) % TAU,
      variant: t ? 'tall' : 'short',
      meta: { type: 'butte', radius: (t ? 4.2 : 5.4) * 0.95, height: t ? 23 : 13 },
    });
  }
  for (const bz of [-110, -255]) props.push({ kind: 'bridge', x: 0, y: 0, z: bz, scale: 1, rotY: 0 });
  for (let i = 0; i < 8; i++) {
    props.push({
      kind: 'boulder',
      x: side(i) * (12 + ((i * 5) % 12)),
      y: 0,
      z: -46 - i * 40,
      scale: 1.45,
      rotY: 0,
      meta: { type: 'boulder' },
    });
  }
  return props;
}

function buildSector2Waves() {
  const l2Comms = {
    1: {
      freq: 460,
      duration: 4.0,
      speaker: 'SLIPPY // TECH',
      msg: 'Armored River Crawlers on the water! Watch their twin plasma turrets!',
      color: '#44f59a',
    },
    4: {
      freq: 330,
      duration: 4.0,
      speaker: 'FALCO // WING',
      msg: 'Canyon Gunships strafing in formation! Thread the bridges and lock on!',
      color: '#57e6ff',
    },
  };
  const waves = [];
  for (let w = 0; w < 11; w++) {
    const m = w % 4;
    const enemies = [];
    if (m === 0) {
      for (let i = -2; i <= 2; i++) {
        const a = Math.abs(i);
        enemies.push({
          kind: 'interceptor',
          x: i * 8,
          y: 14.5 - a * 1.8,
          z: -134 - a * 7,
          patternOffset: i * 0.7,
          pattern: 'corkscrew',
        });
      }
    } else if (m === 1) {
      enemies.push(
        { kind: 'crawler', x: -16, y: 0.85, z: -138, patternOffset: 0, pattern: 'hover_turret' },
        { kind: 'crawler', x: 0, y: 0.85, z: -148, patternOffset: 1.4, pattern: 'hover_turret' },
        { kind: 'crawler', x: 16, y: 0.85, z: -138, patternOffset: 2.8, pattern: 'hover_turret' },
        { kind: 'interceptor', x: -11, y: 16.5, z: -145, patternOffset: 0.5, pattern: 'ambush' },
        { kind: 'interceptor', x: 11, y: 16.5, z: -145, patternOffset: 2.0, pattern: 'ambush' }
      );
    } else if (m === 2) {
      enemies.push(
        { kind: 'gunship', x: -12, y: 10.5, z: -146, patternOffset: 0, pattern: 'strafe' },
        { kind: 'gunship', x: 12, y: 15.0, z: -154, patternOffset: Math.PI, pattern: 'strafe' },
        { kind: 'crawler', x: 0, y: 0.85, z: -136, patternOffset: 0.8, pattern: 'hover_turret' }
      );
    } else {
      enemies.push(
        { kind: 'gunship', x: w % 2 === 0 ? -9 : 9, y: 12.0, z: -150, patternOffset: w, pattern: 'strafe' },
        { kind: 'interceptor', x: -18, y: 7.5, z: -136, patternOffset: 0, pattern: 'corkscrew' },
        { kind: 'interceptor', x: 18, y: 16.5, z: -136, patternOffset: 1.6, pattern: 'corkscrew' },
        { kind: 'crawler', x: -10, y: 0.85, z: -144, patternOffset: 2.2, pattern: 'hover_turret' }
      );
    }
    waves.push({ index: w, relativeToFloor: false, enemies, ...(l2Comms[w] ? { comms: l2Comms[w] } : {}) });
  }
  return waves;
}

function buildSector2() {
  const props = buildSector2Props();
  const waves = buildSector2Waves();

  return {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 2,
    key: 's2',
    name: 'SECTOR 02 // RED CANYON',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    hashes: ['#level2', '#canyon', '#boss2'],
    corridor: { boundX: 26, minY: 2.2, maxY: 20.5, minZ: -310, maxZ: 45, spanZ: 355, plateauY: 0 },
    pacing: {
      phase1DurationSec: 50,
      waveStartSec: 2.2,
      waveIntervalSec: 4.0,
      maxWaves: 11,
      ringStartSec: 6.5,
      ringIntervalSec: 8.5,
      maxRings: 5,
      approachLeadSec: 3.0,
    },
    bossArena: {
      backdropCullZ: -180,
      clearHalfX: 42,
      anchoredApproach: true,
      anchoredBoss: true,
      hasBackdrop: false,
      coreHp: 280,
      introSpeaker: 'CANYON COMMANDER',
      introMsg: 'You made it through Red Canyon! Face the Goliath Crusher!',
      defeatSpeaker: 'CANYON COMMANDER',
      defeatMsg: 'No! Goliath core critical... crashing into the canyon!',
    },
    waterfall: null,
    entryComms: {
      freq: 360,
      duration: 4.8,
      speaker: 'FOX // LEADER',
      msg: 'Iron Bastion down! Entering Red Canyon river sector — watch for ground crawlers and rock spires!',
      color: '#57e6ff',
      ringY: 6.2,
    },
    initialEncounter: {
      useWaveIndex: 0,
      waveCursorStart: 1,
      ring: { x: 0, y: 6.0, z: -58, isUpgrade: true },
      startComms: {
        freq: 360,
        duration: 4.6,
        speaker: 'FOX // LEADER',
        msg: 'Entering Red Canyon river! Dodge the sandstone spires and intercept ground crawlers!',
        color: '#57e6ff',
      },
    },
    bezierCurves: [],
    waves,
    rings: buildDefaultRings(true),
    scenery: { props },
  };
}

function buildSector3FoliageProps(props, plateauY, isNear, treehouses) {
  for (let i = 0; i < 36; i++) {
    const s = side(i);
    const z = Math.max(
      -358,
      Math.min(-4, -6 - (i / 36) * 354 + Math.sin(i * 2.3 + 0.7) * 2.2 + Math.cos(i * 5.7) * 1.45)
    );
    const nearHard = isNear(s, z);
    const v = (i * 7 + (i >> 2)) % 3;
    props.push({
      kind: 'junglebank',
      x: s * (nearHard ? 37.5 + (i % 3) * 1.1 : 17.6 + ((i * 5) % 4) * 0.65),
      y: plateauY,
      z,
      scale: (nearHard ? 1.24 : 1.12) + ((i * 3) % 5) * 0.08,
      rotY: (s > 0 ? 0 : Math.PI) + ((i % 7) - 3) * 0.14,
      variant: `foliageWall_${v}`,
      meta: { type: 'junglebank' },
    });
  }
  for (let i = 0; i < 24; i++) {
    const s = side(i);
    const z = -11 - (i / 24) * 350 + Math.cos(i * 1.9) * 2.8;
    const nearHard = isNear(s, z, 16.0);
    const v = (i * 5 + (i >> 1)) % 3;
    props.push({
      kind: 'junglebank',
      x: s * (nearHard ? 38.5 + (i % 3) * 1.2 : 21.4 + ((i * 7) % 4) * 0.9),
      y: plateauY,
      z,
      scale: 1.08 + ((i * 3) % 4) * 0.09,
      rotY: (i * 2.39996) % TAU,
      variant: `foliageCanopy_${v}`,
      meta: { type: 'junglebank' },
    });
  }
  for (const th of treehouses) {
    props.push({
      kind: 'junglebank',
      x: th.x,
      y: plateauY,
      z: th.z,
      scale: 1.05,
      rotY: th.rotY,
      variant: 'treehouse',
      meta: { type: 'junglebank' },
    });
  }
  for (let i = 0; i < 28; i++) {
    const s = side(i);
    props.push({
      kind: 'lilies',
      x: s * (9.2 + (i % 4) * 1.05),
      y: plateauY,
      z: -18 - i * 11.8,
      scale: 0.9 + (i % 3) * 0.16,
      rotY: (i * 1.45) % TAU,
      meta: { type: 'lilies' },
    });
  }
}

function buildSector3Props(plateauY) {
  const carbets = Array.from({ length: 6 }, (_, i) => {
    const s = side(i);
    return {
      x: s * (21 + (i % 2) * 1.8),
      z: -40 - i * 54,
      side: s,
      rotY: s < 0 ? 0.22 : Math.PI - 0.22,
      padZ: 15.5,
    };
  });
  const treehouses = [-92, -206, -312].map((z, i) => {
    const s = side(i);
    return { x: s * 23.5, z, side: s, rotY: s < 0 ? 0.25 : Math.PI - 0.25, padZ: 14.5 };
  });
  const arches = [-115, -265].map((z) => ({ z, padZ: 12.0 }));
  const exclusions = [
    ...carbets.map((c) => [c.z, c.side, c.padZ]),
    ...treehouses.map((t) => [t.z, t.side, t.padZ]),
    ...arches.flatMap((a) => [
      [a.z, -1, a.padZ],
      [a.z, 1, a.padZ],
    ]),
  ];
  const isNear = (s, z, pad) => exclusions.some(([hz, hs, ez]) => hs === s && Math.abs(z - hz) < (pad ?? ez));
  const props = [];
  for (let i = 0; i < 32; i++) {
    const [s, z] = [side(i), -14 - i * 10.8];
    props.push({
      kind: 'junglebank',
      x: s * (26.5 + ((i * 5) % 7) + (isNear(s, z, 14.5) ? 10.5 : 0)),
      y: plateauY,
      z,
      scale: 1.32 + (i % 3) * 0.08,
      rotY: (i * 0.85) % TAU,
      variant: `inner_${i % 2}`,
      meta: { type: 'junglebank' },
    });
  }
  for (let i = 0; i < 20; i++) {
    props.push({
      kind: 'junglebank',
      x: side(i) * (41 + ((i * 7) % 11)),
      y: plateauY,
      z: -18 - i * 17.5,
      scale: 1.78 + (i % 3) * 0.12,
      rotY: (i * 1.3) % TAU,
      variant: `outer_${i % 2}`,
      meta: { type: 'junglebank' },
    });
  }
  for (const c of carbets) {
    props.push({
      kind: 'carbet',
      x: c.x,
      y: plateauY,
      z: c.z,
      scale: 1.2,
      rotY: c.rotY,
      meta: { type: 'carbet', height: 6 },
    });
  }
  for (let i = 0; i < 6; i++) {
    const [s, isPirogue] = [side(i), i % 2 === 1];
    props.push({
      kind: 'raft',
      x: s * (7.2 + ((i * 3) % 5)),
      y: plateauY,
      z: -28 - i * 54,
      scale: 1.32,
      rotY: s * 0.22 + ((i % 3) - 1) * 0.2,
      variant: i % 2,
      meta: { type: 'raft', isPirogue, height: isPirogue ? 2.8 : 2.7 },
    });
  }
  for (let i = 0; i < 5; i++) {
    props.push({
      kind: 'islet',
      x: side(i) * (16 + ((i * 4) % 7)),
      y: plateauY,
      z: -58 - i * 62,
      scale: 1.18,
      rotY: (i * 1.2) % TAU,
      meta: { type: 'islet', height: 11.2 },
    });
  }
  for (let i = 0; i < 5; i++) {
    props.push({
      kind: 'snag',
      x: side(i) * (13 + ((i * 3) % 6)),
      y: plateauY,
      z: -74 - i * 58,
      scale: 1.16,
      rotY: (i * 0.95) % TAU,
      meta: { type: 'snag', height: 11 + (i % 3) * 3.5 },
    });
  }
  buildSector3FoliageProps(props, plateauY, isNear, treehouses);
  for (const a of arches) props.push({ kind: 'junglearch', x: 0, y: plateauY, z: a.z, scale: 1, rotY: 0 });
  props.push({ kind: 'waterfall', x: 0, y: 0, z: -1480, scale: 1, rotY: 0 });
  return props;
}

function buildSector3WaveEnemies(w) {
  const m = w % 4;
  if (m === 0) {
    const out = [];
    for (let i = -2; i <= 2; i++) {
      const a = Math.abs(i);
      out.push({
        kind: 'wasp',
        x: i * 7.5,
        y: 18 - a * 1.4,
        z: -134 - a * 7,
        patternOffset: i * 0.55,
        pattern: 'canopy_dive',
      });
    }
    return out;
  }
  if (m === 1) {
    return [
      { kind: 'piranha', x: -12, y: 0.35, z: -138, patternOffset: 0, pattern: 'caiman_stalk' },
      { kind: 'piranha', x: 0, y: 0.35, z: -148, patternOffset: 1.4, pattern: 'caiman_stalk' },
      { kind: 'piranha', x: 12, y: 0.35, z: -138, patternOffset: 2.8, pattern: 'caiman_stalk' },
      { kind: 'wasp', x: -11, y: 17.0, z: -145, patternOffset: 0.5, pattern: 'canopy_dive' },
      { kind: 'wasp', x: 11, y: 17.0, z: -145, patternOffset: 2.0, pattern: 'canopy_dive' },
    ];
  }
  if (m === 2) {
    return [
      { kind: 'cayman', x: -14, y: 10.5, z: -146, patternOffset: 0, pattern: 'spider_pounce' },
      { kind: 'cayman', x: 14, y: 14.0, z: -154, patternOffset: Math.PI * 0.5, pattern: 'spider_pounce' },
      { kind: 'piranha', x: 0, y: 0.35, z: -136, patternOffset: 0.8, pattern: 'caiman_stalk' },
    ];
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    out.push({ kind: 'wasp', x: 0, y: 11.5, z: -134 - i * 9, patternOffset: i * 0.45, pattern: 'macaw_flock' });
  }
  out.push({
    kind: 'cayman',
    x: w % 2 === 0 ? -12 : 12,
    y: 12.0,
    z: -150,
    patternOffset: w,
    pattern: 'spider_pounce',
  });
  return out;
}

function buildSector3Waves() {
  const l3Comms = {
    1: {
      freq: 460,
      duration: 4.0,
      speaker: 'SLIPPY // TECH',
      msg: 'Mecha-Caimans stalking beneath the water! Pull up before they breach!',
      color: '#44f59a',
    },
    6: {
      freq: 330,
      duration: 4.0,
      speaker: 'FALCO // WING',
      msg: 'Hover-Spiders vaulting between banks! Watch their X-web crossfire!',
      color: '#57e6ff',
    },
  };
  const waves = [];
  for (let w = 0; w < 11; w++) {
    waves.push({
      index: w,
      relativeToFloor: true,
      enemies: buildSector3WaveEnemies(w),
      ...(l3Comms[w] ? { comms: l3Comms[w] } : {}),
    });
  }
  return waves;
}

function buildSector3() {
  const PLATEAU_Y = 14.0;
  const props = buildSector3Props(PLATEAU_Y);
  const waves = buildSector3Waves();

  return {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    id: 3,
    key: 's3',
    name: 'SECTOR 03 // GUIANA AMAZON',
    biome: 'jungle',
    bossArchetype: 'mecha_boa',
    hashes: ['#level3', '#amazon', '#jungle', '#guyane', '#boss3', '#boa'],
    corridor: { boundX: 26, minY: 2.2, maxY: 20.5, minZ: -310, maxZ: 45, spanZ: 355, plateauY: PLATEAU_Y },
    pacing: {
      phase1DurationSec: 50,
      waveStartSec: 2.2,
      waveIntervalSec: 4.0,
      maxWaves: 11,
      ringStartSec: 6.5,
      ringIntervalSec: 8.5,
      maxRings: 5,
      approachLeadSec: 3.0,
    },
    bossArena: {
      backdropCullZ: -140,
      clearHalfX: 42,
      anchoredApproach: true,
      anchoredBoss: false,
      hasBackdrop: true,
      coreHp: 320,
      introSpeaker: 'BOA COMMANDER',
      introMsg: 'You survived the Guiana falls... now be crushed by the Mecha-Boa Constrictor!',
      defeatSpeaker: 'BOA COMMANDER',
      defeatMsg: 'Impossible! Mecha-Boa spine coils overloaded... plunging into the Guiana lagoon!',
    },
    waterfall: {
      startZ: -1480,
      dropHeight: PLATEAU_Y,
      visMaxZ: 46,
      commsZ: -165,
      commsSpeaker: 'SLIPPY // TECH',
      commsMsg: 'Giant Guiana waterfall lip dead ahead! Ride the cascade down to the lower basin!',
      commsColor: '#44f59a',
      commsFreq: 460,
    },
    entryComms: {
      freq: 360,
      duration: 4.8,
      speaker: 'FOX // LEADER',
      msg: 'Goliath crushed! Climbing onto the Guiana Amazon plateau — brace for the great waterfall drop!',
      color: '#44f59a',
      ringY: 20.2,
    },
    initialEncounter: {
      useWaveIndex: 0,
      waveCursorStart: 1,
      ring: { x: 0, y: 20.0, z: -58, isUpgrade: true },
      startComms: {
        freq: 360,
        duration: 4.6,
        speaker: 'FOX // LEADER',
        msg: 'Entering Guiana Amazon plateau! Skim the emerald canopy and brace for the waterfall drop!',
        color: '#44f59a',
      },
    },
    bezierCurves: [],
    waves,
    rings: buildDefaultRings(true),
    scenery: { props },
  };
}

fs.mkdirSync(LEVELS_DIR, { recursive: true });
const sectors = [
  ['sector_01.json', buildSector1()],
  ['sector_02.json', buildSector2()],
  ['sector_03.json', buildSector3()],
];

for (const [file, def] of sectors) {
  const v = validateLevelDefinition(def);
  if (!v.ok) {
    console.error('Validation failed:', file, v.errors);
    process.exit(1);
  }
  fs.writeFileSync(path.join(LEVELS_DIR, file), `${JSON.stringify(v.value, null, 2)}\n`, 'utf8');
  console.log(
    `Wrote assets/studio/levels/${file} (${v.value.scenery.props.length} props, ${v.value.waves.length} waves, ${v.value.rings.length} rings)`
  );
}

const indexDoc = {
  schemaVersion: LEVEL_SCHEMA_VERSION,
  levels: sectors.map(([file, def]) => ({
    id: def.id,
    key: def.key,
    name: def.name,
    biome: def.biome,
    bossArchetype: def.bossArchetype,
    file,
    builtin: true,
  })),
};
fs.writeFileSync(path.join(LEVELS_DIR, 'index.json'), `${JSON.stringify(indexDoc, null, 2)}\n`, 'utf8');
console.log('Wrote assets/studio/levels/index.json');
