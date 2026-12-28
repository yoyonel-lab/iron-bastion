// @ts-check
/**
 * Lazy-loaded playable `schemaVersion: 2` showcase sector (`#level4` / `#s4` / `#boss4` / `?demo=v2-rail3d`).
 * Compact tuple-encoded mirror of `assets/studio/levels/sector_04.json` (offline/test fallback, `0 B` static boot).
 * @module core/v2DemoLevel
 */
import { BISHOP_FRAME_MODE } from './corridorSpline.js';

export const V2_RAIL_DEMO_PARAM = 'v2-rail3d';
export const V2_RAIL_DEMO_LEVEL_ID = 4;
export const S4_STUDIO_LEVEL_URL = 'assets/studio/levels/sector_04.json';

const mkPt = (co, handleLeft, handleRight, rollDeg, halfWidth, speedMul) => ({
  co,
  handleLeft,
  handleRight,
  rollDeg,
  halfWidth,
  minY: 2.4,
  maxY: 20.5,
  speedMul,
});
const mkDelta = (rows) => rows.map(([f, du, dv, dRollDeg, dHalfWidth]) => ({ f, du, dv, dRollDeg, dHalfWidth }));
const mkRings = (rows) => rows.map(([atS, u, v, isUpgrade]) => ({ atS, u, v, isUpgrade: Boolean(isUpgrade) }));
const mkEn = ([kind, u, v, ds, pattern, patternOffset, bezierCurveId]) => {
  /** @type {Record<string, any>} */
  const e = { kind, u, v, ds, pattern };
  if (patternOffset !== undefined) e.patternOffset = patternOffset;
  if (bezierCurveId) e.bezierCurveId = bezierCurveId;
  return e;
};
const mkWave = (atS, enemies, extra) => ({ atS, ...extra, enemies: enemies.map(mkEn) });

function pushCliffPair(props, s0, s1, step, u, lag, vi, brL, brR) {
  for (let s = s0; s <= s1; s += step) {
    const l = { kind: 'canyoncliff', s, u: -u, v: 0, scale: 1.48, variant: vi++ % 3, groundToWater: true };
    const r = { kind: 'canyoncliff', s: s + lag, u, v: 0, scale: 1.48, variant: vi++ % 3, groundToWater: true };
    if (brL) l.branchId = brL;
    if (brR) r.branchId = brR;
    props.push(l, r);
  }
  return vi;
}

function buildDemoSceneryProps() {
  /** @type {Array<Record<string, any>>} */
  const p = [];
  let vi = pushCliffPair(p, 80, 620, 90, 46, 35, 0, null, null);
  vi = pushCliffPair(p, 730, 1180, 110, 38, 30, vi, 'high_ridge', 'low_gorge');
  vi = pushCliffPair(p, 1290, 1590, 100, 48, 30, vi, null, null);
  vi = pushCliffPair(p, 1680, 2100, 105, 38, 28, vi, 'upper_skyway', 'lower_trench');
  pushCliffPair(p, 2210, 2710, 100, 48, 30, vi, null, null);
  for (const s of [830, 920, 1010, 1100])
    p.push({ kind: 'butte', variant: 'tall', s, u: 0, v: 0, scale: 1.34, groundToWater: true });
  for (const s of [1760, 1855, 1950, 2045])
    p.push({ kind: 'butte', variant: 'short', s, u: 0, v: 0, scale: 1.3, groundToWater: true });
  /** @type {Array<[string, number, number, number, Record<string, any>]>} */
  const extras = [
    ['butte', 240, -34, 1.35, { variant: 'tall', groundToWater: true }],
    ['butte', 490, 34, 1.32, { variant: 'short', groundToWater: true }],
    ['butte', 1370, 34, 1.35, { variant: 'tall', groundToWater: true }],
    ['bridge', 340, 0, 1.0, { groundToWater: true }],
    ['bridge', 960, 0, 1.58, { branchId: 'high_ridge', exclusiveBranch: true, groundToWater: true }],
    ['bridge', 1440, 0, 1.0, { groundToWater: false }],
    ['boulder', 800, -10.5, 1.25, { branchId: 'low_gorge', groundToWater: true }],
    ['boulder', 900, 10.5, 1.25, { branchId: 'low_gorge', groundToWater: true }],
    ['boulder', 1010, -10.5, 1.25, { branchId: 'low_gorge', groundToWater: true }],
    ['boulder', 1120, 10.5, 1.25, { branchId: 'low_gorge', groundToWater: true }],
    ['boulder', 1740, -10.5, 1.2, { branchId: 'lower_trench', groundToWater: true }],
    ['boulder', 1860, 10.5, 1.2, { branchId: 'lower_trench', groundToWater: true }],
    ['boulder', 1980, -10.5, 1.2, { branchId: 'lower_trench', groundToWater: true }],
    ['boulder', 2080, 10.5, 1.2, { branchId: 'lower_trench', groundToWater: true }],
  ];
  for (const [kind, s, u, scale, extra] of extras) {
    p.push({ kind, s, u, v: 0, scale, ...extra });
  }
  return p;
}

const mkSwoop = (id, s) => ({
  id,
  closed: false,
  durationSec: 4.2,
  relativeToFloor: false,
  points: [
    { co: [-18 * s, 15, -148], handleLeft: [-22 * s, 16, -162], handleRight: [-10 * s, 13, -124] },
    { co: [14 * s, 7.2, -74], handleLeft: [2 * s, 9, -96], handleRight: [20 * s, 6.2, -48] },
    { co: [-8 * s, 12.5, 16], handleLeft: [6 * s, 10.5, -10], handleRight: [-14 * s, 13.5, 30] },
  ],
});

/**
 * Builds the canonical playable `schemaVersion: 2` Sector 04 3D rail & dual reconvergent fork showcase level.
 * @returns {Record<string, any>}
 */
export function buildV2RailDemoLevel() {
  return {
    schemaVersion: 2,
    id: V2_RAIL_DEMO_LEVEL_ID,
    key: 's4',
    name: 'SECTOR 04 // BISHOP CANYON FORK',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    campaignChain: false,
    hashes: ['#level4', '#s4', '#boss4'],
    initialEncounter: {
      startComms: {
        speaker: 'FOX // LEADER',
        msg: 'Entering Bishop Canyon Fork! S-bend ahead — first split at 680m!',
        color: '#57e6ff',
        freq: 380,
        duration: 4.5,
      },
    },
    corridorSpline: {
      lutStepsPerSeg: 64,
      frameMode: BISHOP_FRAME_MODE,
      points: [
        mkPt([0, 0, 0], [0, 0, 140], [0, 0, -140], 0, 23, 1.0),
        mkPt([145, 3.5, -560], [70, 1.5, -350], [210, 5.5, -760], -14, 22, 1.04),
        mkPt([40, 6.0, -1180], [150, 5.5, -960], [-45, 6.8, -1340], 8, 20, 0.96),
        mkPt([-110, 8.0, -1560], [-75, 7.5, -1400], [-115, 7.5, -1720], 14, 22, 1.06),
        mkPt([35, 3.5, -1960], [-65, 6.5, -1810], [75, 1.2, -2110], -12, 19, 1.15),
        mkPt([0, 0, -2280], [0, 0.5, -2150], [0, 0, -2420], 0, 25, 1.1),
        mkPt([0, 0, -3040], [0, 0, -2840], [0, 0, -3200], 0, 26, 1.0),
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
          mkWave(
            120,
            [
              ['interceptor', -14, 13.5, 138, 'bezier', 0, 's4_s_swoop_l'],
              ['interceptor', 14, 13.5, 138, 'bezier', 0.4, 's4_s_swoop_r'],
            ],
            {
              sWindow: [60, 480],
              comms: {
                speaker: 'FOX // LEADER',
                msg: 'Bézier swoop formation ahead — watch the S-bend bank!',
                color: '#57e6ff',
                freq: 360,
              },
            }
          ),
          mkWave(
            370,
            [
              ['wasp', -8, 10.5, 122, 'corkscrew', 0.4],
              ['wasp', 8, 10.5, 130, 'corkscrew', 2.0],
            ],
            { sWindow: [300, 650] }
          ),
        ],
        rings: mkRings([
          [170, 4, 7.5, 0],
          [340, 0, 7.8, 1],
          [500, -4, 8.2, 0],
          [635, -11, 12.5, 1],
          [635, 11, 5.2, 0],
        ]),
      },
      {
        id: 'act2_island_fork',
        kind: 'branch_split',
        startS: 680,
        reconvergeS: 1240,
        telegraphLeadS: 340,
        defaultBranchId: 'high_ridge',
        gates: [
          { branchId: 'high_ridge', uRange: [-26, 0], label: 'LEFT // HIGH RIDGE (+1500)' },
          { branchId: 'low_gorge', uRange: [0, 26], label: 'RIGHT // FAST GORGE (1.22X)' },
        ],
        branches: {
          high_ridge: {
            splineDelta: mkDelta([
              [0.14, -24, 12.0, -10, -7],
              [0.5, -25, 13.5, -9, -7],
              [0.86, -24, 12.0, -8, -7],
            ]),
            waves: [
              mkWave(770, [
                ['gunship', -4, 9.0, 125, 'strafe'],
                ['interceptor', 5, 8.5, 134, 'weave'],
              ]),
              mkWave(1000, [
                ['wasp', -5, 9.5, 122, 'corkscrew'],
                ['wasp', 5, 9.5, 130, 'corkscrew', 1.5],
              ]),
            ],
            rings: mkRings([
              [840, 0, 7.5, 0],
              [960, 0, 7.5, 1],
              [1120, 0, 7.2, 0],
            ]),
            speedMul: 1.0,
            rewardBonus: 1500,
          },
          low_gorge: {
            splineDelta: mkDelta([
              [0.14, 24, 0, 11, -6],
              [0.5, 25, 0, 10, -6],
              [0.86, 24, 0, 9, -6],
            ]),
            waves: [
              mkWave(780, [
                ['skimmer', -4, 3.4, 125, 'weave'],
                ['crawler', 5, 3.6, 134, 'strafe'],
              ]),
              mkWave(1010, [
                ['interceptor', 0, 6.5, 124, 'weave'],
                ['skimmer', -5, 3.4, 132, 'weave', 1.2],
              ]),
            ],
            rings: mkRings([
              [850, 3.5, 5.2, 0],
              [980, -3.5, 5.2, 1],
              [1130, 0, 5.5, 0],
            ]),
            speedMul: 1.22,
            rewardBonus: 0,
          },
        },
      },
      {
        id: 'act3_canopy_breather',
        kind: 'corridor',
        startS: 1240,
        endS: 1620,
        pacing: { waveLeadSec: 1.2, maxDurationSec: 18 },
        waves: [
          mkWave(
            1320,
            [
              ['interceptor', -6, 8.5, 128, 'weave'],
              ['interceptor', 6, 8.5, 136, 'weave', 1.4],
            ],
            {
              comms: {
                speaker: 'PEPPY // WING',
                msg: 'Ridge climbing — second canyon split ahead! Skyway left, trench right!',
                color: '#ffd166',
                freq: 410,
              },
            }
          ),
        ],
        rings: mkRings([
          [1360, 0, 7.5, 0],
          [1490, 0, 8.0, 1],
        ]),
      },
      {
        id: 'act4_spire_split',
        kind: 'branch_split',
        startS: 1620,
        reconvergeS: 2160,
        telegraphLeadS: 340,
        defaultBranchId: 'upper_skyway',
        gates: [
          { branchId: 'upper_skyway', uRange: [-26, 0], label: 'LEFT // UPPER SKYWAY (+2000)' },
          { branchId: 'lower_trench', uRange: [0, 26], label: 'RIGHT // LOWER TRENCH (+500 / 1.26X)' },
        ],
        branches: {
          upper_skyway: {
            splineDelta: mkDelta([
              [0.14, -22, 10.0, -10, -6],
              [0.5, -24, 12.0, -12, -6],
              [0.86, -22, 10.0, -10, -6],
            ]),
            waves: [
              mkWave(1710, [
                ['gunship', -4, 9.2, 128, 'strafe'],
                ['interceptor', 5, 8.8, 136, 'corkscrew'],
              ]),
              mkWave(1940, [
                ['gunship', 0, 10.0, 130, 'strafe', 0.8],
                ['wasp', -5, 8.5, 122, 'corkscrew', 1.6],
              ]),
            ],
            rings: mkRings([
              [1770, 0, 7.5, 0],
              [1920, 0, 7.8, 1],
              [2060, 0, 7.2, 0],
            ]),
            speedMul: 1.05,
            rewardBonus: 2000,
          },
          lower_trench: {
            splineDelta: mkDelta([
              [0.14, 22, 0, 10, -7],
              [0.5, 24, -2.0, 12, -7],
              [0.86, 22, 0, 10, -7],
            ]),
            waves: [
              mkWave(1710, [
                ['skimmer', -4, 3.6, 124, 'weave'],
                ['interceptor', 4, 6.5, 132, 'weave', 1.1],
                ['skimmer', 0, 3.8, 140, 'strafe', 2.0],
              ]),
              mkWave(1950, [
                ['interceptor', -4, 6.2, 125, 'corkscrew'],
                ['crawler', 4, 3.5, 134, 'strafe'],
              ]),
            ],
            rings: mkRings([
              [1790, 3.5, 5.2, 0],
              [1940, -3.5, 5.4, 1],
              [2070, 0, 5.6, 0],
            ]),
            speedMul: 1.26,
            rewardBonus: 500,
          },
        },
      },
      {
        id: 'act5_boss_approach',
        kind: 'corridor',
        startS: 2160,
        endS: 2500,
        pacing: { waveLeadSec: 1.0, maxDurationSec: 16 },
        waves: [
          mkWave(
            2210,
            [
              ['gunship', 0, 9.2, 128, 'strafe'],
              ['interceptor', -7, 8.0, 136, 'weave', 0.7],
            ],
            {
              comms: {
                speaker: 'SLIPPY // TECH',
                msg: 'Final reconvergence! Canyon Goliath dreadnought dead ahead!',
                color: '#ffd166',
                freq: 430,
              },
            }
          ),
        ],
        rings: mkRings([[2300, 0, 7.5, 1]]),
      },
    ],
    bossArena: {
      anchorS: 2500,
      backdropCullS: 180,
      clearHalfX: 44,
      coreHp: 260,
      introSpeaker: 'S04 COMMANDER',
      introMsg: 'Canyon Goliath dreadnought online! Prepare for combat!',
      defeatSpeaker: 'S04 COMMANDER',
      defeatMsg: 'Sector 04 core breached! Bishop Canyon cleared!',
    },
    scenery: { props: buildDemoSceneryProps() },
    bezierCurves: [mkSwoop('s4_s_swoop_l', 1), mkSwoop('s4_s_swoop_r', -1)],
  };
}
