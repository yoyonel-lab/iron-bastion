// @ts-check
/**
 * Lazy-loaded playable `schemaVersion: 2` showcase sector (`?demo=v2-rail3d` / `task play:v2`).
 * Demonstrates Bishop 3D curved canyon navigation, banking roll, central-island `branch_split`
 * (`high_ridge` elevated pass vs `low_gorge` fast river slalom), C1 reconvergence, and Boss Arena entry.
 * Kept strictly in a dynamic chunk (`0 B` added to S1-S3 static boot).
 * @module core/v2DemoLevel
 */
import { BISHOP_FRAME_MODE, V2_RAIL_DEMO_LEVEL_ID } from './corridorSpline.js';

export const V2_RAIL_DEMO_PARAM = 'v2-rail3d';
export { V2_RAIL_DEMO_LEVEL_ID };

function buildDemoSceneryProps() {
  /** @type {Array<Record<string, any>>} */
  const props = [];
  let vi = 0;
  for (let s = 80; s <= 620; s += 90) {
    props.push({ kind: 'canyoncliff', s, u: -46, v: 0, scale: 1.48, variant: vi++ % 3, groundToWater: true });
    props.push({
      kind: 'canyoncliff',
      s: s + 35,
      u: 46,
      v: 0,
      scale: 1.48,
      variant: vi++ % 3,
      groundToWater: true,
    });
  }
  for (let s = 740; s <= 1290; s += 110) {
    props.push({
      kind: 'canyoncliff',
      s,
      u: -38,
      v: 0,
      scale: 1.48,
      variant: vi++ % 3,
      branchId: 'high_ridge',
      groundToWater: true,
    });
    props.push({
      kind: 'canyoncliff',
      s: s + 30,
      u: 38,
      v: 0,
      scale: 1.48,
      variant: vi++ % 3,
      branchId: 'low_gorge',
      groundToWater: true,
    });
  }
  for (let s = 1400; s <= 2400; s += 100) {
    props.push({ kind: 'canyoncliff', s, u: -48, v: 0, scale: 1.48, variant: vi++ % 3, groundToWater: true });
    props.push({
      kind: 'canyoncliff',
      s: s + 35,
      u: 48,
      v: 0,
      scale: 1.48,
      variant: vi++ % 3,
      groundToWater: true,
    });
  }
  for (const s of [875, 970, 1065, 1160]) {
    props.push({ kind: 'butte', variant: 'tall', s, u: 0, v: 0, scale: 1.34, groundToWater: true });
  }
  props.push(
    { kind: 'butte', variant: 'tall', s: 240, u: -34, v: 0, scale: 1.35, groundToWater: true },
    { kind: 'butte', variant: 'short', s: 490, u: 34, v: 0, scale: 1.32, groundToWater: true },
    { kind: 'butte', variant: 'tall', s: 1510, u: 34, v: 0, scale: 1.35, groundToWater: true },
    { kind: 'bridge', s: 340, u: 0, v: 0, scale: 1.0, groundToWater: true },
    {
      kind: 'bridge',
      s: 1020,
      u: 0,
      v: 0,
      scale: 1.58,
      branchId: 'high_ridge',
      exclusiveBranch: true,
      groundToWater: true,
    },
    { kind: 'bridge', s: 1640, u: 0, v: 0, scale: 1.0, groundToWater: true },
    { kind: 'boulder', s: 840, u: -10.5, v: 0, scale: 1.25, branchId: 'low_gorge', groundToWater: true },
    { kind: 'boulder', s: 950, u: 10.5, v: 0, scale: 1.25, branchId: 'low_gorge', groundToWater: true },
    { kind: 'boulder', s: 1070, u: -10.5, v: 0, scale: 1.25, branchId: 'low_gorge', groundToWater: true },
    { kind: 'boulder', s: 1180, u: 10.5, v: 0, scale: 1.25, branchId: 'low_gorge', groundToWater: true }
  );
  return props;
}

/**
 * Builds the canonical playable `schemaVersion: 2` Sector 04 3D rail & reconvergent fork showcase level.
 * @returns {Record<string, any>}
 */
export function buildV2RailDemoLevel() {
  return {
    schemaVersion: 2,
    id: V2_RAIL_DEMO_LEVEL_ID,
    key: 's4_v2_bishop_fork',
    name: 'SECTOR 04 // BISHOP CANYON FORK',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    initialEncounter: {
      startComms: {
        speaker: 'FOX // LEADER',
        msg: 'Entering curved Bishop canyon! Watch the S-bend ahead — fork split at 680m!',
        color: '#57e6ff',
        freq: 380,
        duration: 4.5,
      },
    },
    corridorSpline: {
      lutStepsPerSeg: 64,
      frameMode: BISHOP_FRAME_MODE,
      points: [
        {
          co: [0, 0, 0],
          handleLeft: [0, 0, 140],
          handleRight: [0, 0, -140],
          rollDeg: 0,
          halfWidth: 23,
          minY: 2.4,
          maxY: 20.5,
          speedMul: 1.0,
        },
        {
          co: [145, 0, -560],
          handleLeft: [70, 0, -350],
          handleRight: [210, 0, -760],
          rollDeg: -14,
          halfWidth: 22,
          minY: 2.4,
          maxY: 20.5,
          speedMul: 1.02,
        },
        {
          co: [40, 0, -1240],
          handleLeft: [150, 0, -1010],
          handleRight: [-45, 0, -1380],
          rollDeg: 8,
          halfWidth: 22,
          minY: 2.4,
          maxY: 20.5,
          speedMul: 1.0,
        },
        {
          co: [-105, 0, -1520],
          handleLeft: [-80, 0, -1410],
          handleRight: [-105, 0, -1630],
          rollDeg: 14,
          halfWidth: 22,
          minY: 2.4,
          maxY: 20.5,
          speedMul: 1.02,
        },
        {
          co: [0, 0, -1800],
          handleLeft: [0, 0, -1680],
          handleRight: [0, 0, -1960],
          rollDeg: 0,
          halfWidth: 25,
          minY: 2.4,
          maxY: 20.5,
          speedMul: 1.0,
        },
        {
          co: [0, 0, -2480],
          handleLeft: [0, 0, -2280],
          handleRight: [0, 0, -2640],
          rollDeg: 0,
          halfWidth: 26,
          minY: 2.4,
          maxY: 20.5,
          speedMul: 1.0,
        },
      ],
    },
    segments: [
      {
        id: 'act1_sbend_entry',
        kind: 'corridor',
        startS: 0,
        endS: 680,
        pacing: { waveLeadSec: 1.0, maxDurationSec: 22 },
        waves: [
          {
            atS: 130,
            sWindow: [80, 520],
            enemies: [
              { kind: 'interceptor', u: -7, v: 8.5, ds: 125, pattern: 'weave', patternOffset: 0 },
              { kind: 'interceptor', u: 7, v: 9.0, ds: 134, pattern: 'weave', patternOffset: 1.6 },
            ],
          },
          {
            atS: 370,
            sWindow: [300, 650],
            enemies: [
              { kind: 'wasp', u: -8, v: 10.5, ds: 122, pattern: 'corkscrew', patternOffset: 0.4 },
              { kind: 'wasp', u: 8, v: 10.5, ds: 130, pattern: 'corkscrew', patternOffset: 2.0 },
            ],
          },
        ],
        rings: [
          { atS: 170, u: 4, v: 7.5, isUpgrade: false },
          { atS: 340, u: 0, v: 7.8, isUpgrade: true },
          { atS: 500, u: -4, v: 8.2, isUpgrade: false },
          { atS: 635, u: -11, v: 12.5, isUpgrade: true },
          { atS: 635, u: 11, v: 5.2, isUpgrade: false },
        ],
      },
      {
        id: 'act2_island_fork',
        kind: 'branch_split',
        startS: 680,
        reconvergeS: 1360,
        telegraphLeadS: 340,
        defaultBranchId: 'high_ridge',
        gates: [
          { branchId: 'high_ridge', uRange: [-26, 0], label: 'LEFT // HIGH RIDGE (+1500)' },
          { branchId: 'low_gorge', uRange: [0, 26], label: 'RIGHT // FAST GORGE (1.22X)' },
        ],
        branches: {
          high_ridge: {
            splineDelta: [
              { f: 0.14, du: -24, dv: 12.0, dRollDeg: -10, dHalfWidth: -7 },
              { f: 0.5, du: -25, dv: 13.5, dRollDeg: -9, dHalfWidth: -7 },
              { f: 0.86, du: -24, dv: 12.0, dRollDeg: -8, dHalfWidth: -7 },
            ],
            waves: [
              {
                atS: 780,
                enemies: [
                  { kind: 'gunship', u: -4, v: 9.0, ds: 125, pattern: 'strafe' },
                  { kind: 'interceptor', u: 5, v: 8.5, ds: 134, pattern: 'weave' },
                ],
              },
              {
                atS: 1060,
                enemies: [
                  { kind: 'wasp', u: -5, v: 9.5, ds: 122, pattern: 'corkscrew' },
                  { kind: 'wasp', u: 5, v: 9.5, ds: 130, pattern: 'corkscrew', patternOffset: 1.5 },
                ],
              },
            ],
            rings: [
              { atS: 860, u: 0, v: 7.5, isUpgrade: false },
              { atS: 1020, u: 0, v: 7.5, isUpgrade: true },
              { atS: 1200, u: 0, v: 7.2, isUpgrade: false },
            ],
            speedMul: 1.0,
            rewardBonus: 1500,
          },
          low_gorge: {
            splineDelta: [
              { f: 0.14, du: 24, dv: 0, dRollDeg: 11, dHalfWidth: -6 },
              { f: 0.5, du: 25, dv: 0, dRollDeg: 10, dHalfWidth: -6 },
              { f: 0.86, du: 24, dv: 0, dRollDeg: 9, dHalfWidth: -6 },
            ],
            waves: [
              {
                atS: 790,
                enemies: [
                  { kind: 'skimmer', u: -4, v: 3.4, ds: 125, pattern: 'weave' },
                  { kind: 'crawler', u: 5, v: 3.6, ds: 134, pattern: 'strafe' },
                ],
              },
              {
                atS: 1070,
                enemies: [
                  { kind: 'interceptor', u: 0, v: 6.5, ds: 124, pattern: 'weave' },
                  { kind: 'skimmer', u: -5, v: 3.4, ds: 132, pattern: 'weave', patternOffset: 1.2 },
                ],
              },
            ],
            rings: [
              { atS: 890, u: 3.5, v: 5.2, isUpgrade: false },
              { atS: 1050, u: -3.5, v: 5.2, isUpgrade: true },
              { atS: 1210, u: 0, v: 5.5, isUpgrade: false },
            ],
            speedMul: 1.22,
            rewardBonus: 0,
          },
        },
      },
      {
        id: 'act3_reconverge_finale',
        kind: 'corridor',
        startS: 1360,
        endS: 2060,
        waves: [
          {
            atS: 1420,
            enemies: [
              { kind: 'interceptor', u: -6, v: 8.5, ds: 125, pattern: 'weave' },
              { kind: 'interceptor', u: 6, v: 8.5, ds: 132, pattern: 'weave', patternOffset: 1.4 },
            ],
            comms: {
              speaker: 'PEPPY // WING',
              msg: 'Routes reconverged — Canyon Goliath dreadnought ahead!',
              color: '#ffd166',
              freq: 410,
            },
          },
          {
            atS: 1660,
            enemies: [{ kind: 'gunship', u: 0, v: 9.2, ds: 125, pattern: 'strafe' }],
          },
        ],
        rings: [
          { atS: 1470, u: 0, v: 7.5, isUpgrade: false },
          { atS: 1640, u: 0, v: 7.8, isUpgrade: true },
        ],
      },
    ],
    bossArena: {
      anchorS: 2060,
      backdropCullS: 180,
      clearHalfX: 44,
      coreHp: 260,
    },
    scenery: {
      props: buildDemoSceneryProps(),
    },
    bezierCurves: [],
  };
}
