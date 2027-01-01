// @ts-check
/**
 * Lazy-loaded playable `schemaVersion: 2` Sector 04 Réunion Volcanic Island showcase
 * (`?demo=s4-island` / `task play:s4`). Reuses 100% REAL S1 Ocean, Sky, Sun, Volumetric
 * Clouds, and AgX PostFX while flying seamlessly from open Indian Ocean across a wide
 * volcanic beach bay into the eroded Mafate mountain cirque.
 * Strictly isolated in a dynamic chunk (`0 B` added to S1-S3 static boot).
 * @module core/s4IslandDemoLevel
 */
import { BISHOP_FRAME_MODE } from './corridorSpline.js';
import { BUILTIN_BIOMES } from './biomesBuiltin.js';

export const S4_ISLAND_DEMO_PARAM = 's4-island';
export const S4_ISLAND_DEMO_LEVEL_ID = 5;
export const S4_TROPICAL_BIOME_ID = 's4_tropical_reunion';

/**
 * Builds the lazy S4-only Far Cry 6 Yara/Réunion tropical daylight biome spec
 * (zero edits to `biomesBuiltin.js` or S1–S3 lighting/shaders).
 * `sunDir` is normalized `[0.64, 0.56, -0.52]` (~34.2° high 3/4 right-front sun).
 * @returns {Record<string, any>}
 */
export function buildS4TropicalBiomeSpec() {
  const base = structuredClone(BUILTIN_BIOMES[0]);
  return {
    ...base,
    index: 3,
    key: S4_TROPICAL_BIOME_ID,
    name: 'SECTOR 04 // RÉUNION TROPICAL DAYLIGHT',
    lighting: {
      ...base.lighting,
      fog: 0xbce9f2,
      sun: 0xfff1d6,
      sunIntensity: 3.0,
      hemiSky: 0x7fd6f5,
      hemiGround: 0x4e5c3e,
      hemiIntensity: 1.05,
      pmremGround: 0x165e73,
      fogNear: 680,
      fogFar: 5600,
      sunDir: [0.64206, 0.5618, -0.52167],
    },
    sky: {
      ...base.sky,
      pano: {
        zenith: [0.0037, 0.1144, 0.4793],
        mid: [0.0343, 0.4452, 0.7157],
        horizon: [0.5395, 0.855, 0.9047],
        mieColor: [1.0, 0.7605, 0.3813],
        mieG: 0.78,
        mieScale: 0.26,
        mieHaloScale: 0.42,
      },
      proc: {
        zenith: [0.008, 0.14, 0.5],
        mid: [0.06, 0.48, 0.74],
        horizon: [0.5395, 0.855, 0.9047],
        mieColor: [1.0, 0.7605, 0.3813],
        mieG: 0.78,
        mieScale: 0.28,
        mieHaloScale: 0.44,
      },
      nadir: [0.004, 0.0762, 0.1559],
      sunTint: [1.0, 0.96, 0.84],
      coronaTint: [1.0, 0.84, 0.48],
      horizonStripIndex: 0,
      horizonPanoUrl: null,
    },
    clouds: {
      ...base.clouds,
      procLow: [0.2086, 0.4564, 0.6038],
      procHigh: [1.0, 0.9911, 0.9301],
      panoShadow: [0.2086, 0.4564, 0.6038],
      panoMid: [0.58, 0.78, 0.88],
      panoLit: [1.06, 1.04, 0.98],
      panoSilver: [1.0, 0.92, 0.7],
      panoHorizon: [0.5395, 0.855, 0.9047],
      cirrusAlpha: 0.28,
      cirrusTint: [0.97, 0.99, 1.0],
      panoUrl: null,
    },
    water: {
      ...base.water,
    },
    backdrop: {
      ...base.backdrop,
      stripIndex: 0,
      panoUrl: null,
      vistaRingIndex: 0,
    },
    surfacePalette: {},
  };
}

/** Exact world-space anchor & UV bounds shared 1:1 with `src/graphics/s4IslandStage.js`. */
export const S4_ISLAND_META = Object.freeze({
  anchorWorld: Object.freeze([0, 0, -3450]),
  uvBounds: Object.freeze({ minX: -1400, maxX: 1400, minZ: -1200, maxZ: 1200 }),
  shorelineLocalZ: 698,
  beachBackLocalZ: 525,
});

/**
 * Parses an S4 terrain scale factor clamped to `[1, 5]` (default `1`).
 * @param {unknown} raw
 * @returns {number}
 */
export function resolveS4IslandScale(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 1;
  return Math.min(5, Math.max(1, n));
}

/**
 * Builds world-space island anchor & UV bounds for the requested terrain scale.
 * Returns the exact canonical `S4_ISLAND_META` reference when `scale <= 1.001`.
 * @param {number} [scale=1]
 */
export function buildS4IslandMeta(scale = 1) {
  const s = resolveS4IslandScale(scale);
  if (s <= 1.001) return S4_ISLAND_META;
  const shorelineLocalZ = Math.round(698 * s);
  const beachBackLocalZ = Math.round(525 * s);
  return Object.freeze({
    anchorWorld: Object.freeze([0, 0, -(1900 + shorelineLocalZ)]),
    uvBounds: Object.freeze({
      minX: -1400 * s,
      maxX: 1400 * s,
      minZ: -1200 * s,
      maxZ: 1200 * s,
    }),
    shorelineLocalZ,
    beachBackLocalZ,
    scale: s,
  });
}

/**
 * Builds scaled corridor spline points & segment boundaries for `scale > 1.001`.
 * @param {number} s
 */
function buildScaledS4Corridor(s) {
  const zBay = -(1900 + Math.round(200 * s));
  const zMouth = -(1900 + Math.round(350 * s));
  const zMid = -(1900 + Math.round(580 * s));
  const zInner = -(1900 + Math.round(760 * s));
  const hBay = Math.round(67 * s);
  const hMouth = Math.round(50 * s);
  const hMid = Math.round(77 * s);
  const hInner = Math.round(60 * s);
  const sShore = 1900;
  const sMouth = Math.abs(zMouth);
  const sEnd = Math.abs(zInner);
  return {
    points: [
      {
        co: [0, 0, 0],
        handleLeft: [0, 0, 220],
        handleRight: [0, 0, -280],
        rollDeg: 0,
        halfWidth: 42,
        minY: 2.2,
        maxY: 28,
        speedMul: 1.0,
      },
      {
        co: [42, 0, -950],
        handleLeft: [42, 0, -640],
        handleRight: [42, 0, -1260],
        rollDeg: -4,
        halfWidth: 42,
        minY: 2.2,
        maxY: 28,
        speedMul: 1.05,
      },
      {
        co: [-18, 0, -1900],
        handleLeft: [-8, 0, -1580],
        handleRight: [-12, 0, -1900 - hBay],
        rollDeg: 2,
        halfWidth: 40,
        minY: 2.2,
        maxY: 30,
        speedMul: 1.02,
      },
      {
        co: [0, 6, zBay],
        handleLeft: [0, 3, zBay + hBay],
        handleRight: [0, 14, zBay - hMouth],
        rollDeg: 0,
        halfWidth: 38,
        minY: 4.0,
        maxY: 36,
        speedMul: 0.96,
      },
      {
        co: [0, 36, zMouth],
        handleLeft: [0, 22, zMouth + hMouth],
        handleRight: [0, 64, zMouth - hMid],
        rollDeg: 0,
        halfWidth: 34,
        minY: 4.0,
        maxY: 42,
        speedMul: 0.92,
      },
      {
        co: [0, 158, zMid],
        handleLeft: [0, 118, zMid + hMid],
        handleRight: [0, 188, zMid - hInner],
        rollDeg: -3,
        halfWidth: 32,
        minY: 4.0,
        maxY: 46,
        speedMul: 0.9,
      },
      {
        co: [18, 238, zInner],
        handleLeft: [8, 212, zInner + hInner],
        handleRight: [30, 260, zInner - hInner],
        rollDeg: -6,
        halfWidth: 30,
        minY: 4.0,
        maxY: 48,
        speedMul: 0.9,
      },
    ],
    segments: [
      { id: 's4_ocean_horizon_approach', kind: 'corridor', startS: 0, endS: sShore, waves: [], rings: [] },
      { id: 's4_beach_bay_crossing', kind: 'corridor', startS: sShore, endS: sMouth, waves: [], rings: [] },
      { id: 's4_cirque_ascent', kind: 'corridor', startS: sMouth, endS: sEnd, waves: [], rings: [] },
    ],
    bossAnchorS: sEnd,
  };
}

/**
 * Builds the playable `schemaVersion: 2` Sector 04 Réunion Island scenic approach & cirque flight.
 * Terrain centerline heights (from V3 bake at `anchorWorld = [0, 0, -3450]`):
 * - `z <= -2752` (`localZ >= 698`): open Indian Ocean (`h <= 0 m`)
 * - `z = -2752..-2925` (`localZ = 698..525`): wide crescent volcanic beach (`h = 0..8.3 m`)
 * - `z = -3050` (`localZ = 400`): cirque mouth (`h = 18.9 m`, spline `py = 56 m`)
 * - `z = -3350` (`localZ = 100`): mid cirque (`h = 69.2 m`, spline `py = 148 m`)
 * - `z = -3450` (`localZ = 0`): inner amphitheater (`h = 89.6 m`, spline `py = 190 m`)
 * @param {number} [scale=1]
 * @returns {Record<string, any>}
 */
export function buildS4IslandDemoLevel(scale = 1) {
  const s = resolveS4IslandScale(scale);
  if (s > 1.001) {
    const meta = buildS4IslandMeta(s);
    const scaled = buildScaledS4Corridor(s);
    return {
      schemaVersion: 2,
      id: S4_ISLAND_DEMO_LEVEL_ID,
      key: `s4_reunion_island_${s}x`,
      name: `SECTOR 04 // RÉUNION VOLCANIC ISLAND (${s}x)`,
      biome: 'ocean',
      bossArchetype: 'iron_bastion',
      s4IslandMeta: meta,
      initialEncounter: {
        startComms: {
          speaker: 'FOX // LEADER',
          msg: 'Réunion volcanic island ahead on the horizon — sweeping bay & cirque entry dead ahead!',
          color: '#57e6ff',
          freq: 380,
          duration: 4.5,
        },
      },
      corridorSpline: {
        lutStepsPerSeg: 64,
        frameMode: BISHOP_FRAME_MODE,
        points: scaled.points,
      },
      segments: scaled.segments,
      scenery: { props: [] },
      bossArena: {
        anchorS: scaled.bossAnchorS,
        backdropCullS: Math.round(220 * s),
      },
    };
  }
  return {
    schemaVersion: 2,
    id: S4_ISLAND_DEMO_LEVEL_ID,
    key: 's4_reunion_island',
    name: 'SECTOR 04 // RÉUNION VOLCANIC ISLAND',
    biome: 'ocean',
    bossArchetype: 'iron_bastion',
    s4IslandMeta: S4_ISLAND_META,
    initialEncounter: {
      startComms: {
        speaker: 'FOX // LEADER',
        msg: 'Réunion volcanic island ahead on the horizon — sweeping bay & cirque entry dead ahead!',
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
          handleLeft: [0, 0, 220],
          handleRight: [0, 0, -240],
          rollDeg: 0,
          halfWidth: 42,
          minY: 2.2,
          maxY: 28,
          speedMul: 1.0,
        },
        {
          co: [42, 0, -900],
          handleLeft: [42, 0, -600],
          handleRight: [42, 0, -1200],
          rollDeg: -4,
          halfWidth: 42,
          minY: 2.2,
          maxY: 28,
          speedMul: 1.05,
        },
        {
          co: [-24, 0, -1850],
          handleLeft: [-10, 0, -1550],
          handleRight: [-30, 0, -2150],
          rollDeg: 3,
          halfWidth: 40,
          minY: 2.2,
          maxY: 28,
          speedMul: 1.05,
        },
        {
          co: [0, 0, -2660],
          handleLeft: [-6, 0, -2410],
          handleRight: [0, 6, -2840],
          rollDeg: 0,
          halfWidth: 38,
          minY: 2.2,
          maxY: 32,
          speedMul: 0.96,
        },
        {
          co: [0, 26, -2960],
          handleLeft: [0, 12, -2810],
          handleRight: [0, 52, -3110],
          rollDeg: 0,
          halfWidth: 34,
          minY: 4.0,
          maxY: 38,
          speedMul: 0.92,
        },
        {
          co: [0, 148, -3350],
          handleLeft: [0, 112, -3210],
          handleRight: [0, 178, -3470],
          rollDeg: -3,
          halfWidth: 30,
          minY: 4.0,
          maxY: 42,
          speedMul: 0.9,
        },
        {
          co: [18, 224, -3560],
          handleLeft: [8, 200, -3480],
          handleRight: [30, 248, -3650],
          rollDeg: -6,
          halfWidth: 30,
          minY: 4.0,
          maxY: 44,
          speedMul: 0.9,
        },
      ],
    },
    segments: [
      {
        id: 's4_ocean_horizon_approach',
        kind: 'corridor',
        startS: 0,
        endS: 1850,
        waves: [],
        rings: [],
      },
      {
        id: 's4_beach_bay_crossing',
        kind: 'corridor',
        startS: 1850,
        endS: 2980,
        waves: [],
        rings: [],
      },
      {
        id: 's4_cirque_ascent',
        kind: 'corridor',
        startS: 2980,
        endS: 3590,
        waves: [],
        rings: [],
      },
    ],
    scenery: { props: [] },
    bossArena: {
      anchorS: 3590,
      backdropCullS: 220,
    },
  };
}
