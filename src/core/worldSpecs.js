// @ts-check
/** Uniform model-to-world scale multiplier applied to the player Arwing mesh and local anchors. */
export const ARWING_SCALE = 0.68;

/**
 * Canonical unscaled starboard/center Arwing structural & muzzle anchors (`[x, y, z]` in local ship space;
 * multiply by {@link ARWING_SCALE} for world meters and negate `x` for port-side mirrors).
 * @readonly
 */
export const ARWING_ANCHORS = Object.freeze({
  wingTip: Object.freeze([3.85, 0.36, 3.52]),
  wingInnerKink: Object.freeze([2.88, 0.05, 1.76]),
  coreStub: Object.freeze([1.25, 0.04, 1.15]),
  muzzleCenter: Object.freeze([0, -0.22, -3.55]),
  muzzleWing: Object.freeze([1.23, 0.2, -3.2]),
});

/**
 * Boss beam geometry and hitbox radii (meters) for S2 Canyon Goliath and S3 Mecha-Boa.
 * @readonly
 */
export const BOSS_BEAM_SPEC = Object.freeze({
  length: 130,
  goliath: Object.freeze({ coreRadius: 0.85, haloRadius: 2.35, hitRadius: 2.2 }),
  boa: Object.freeze({ coreRadius: 0.46, haloRadius: 1.35, hitRadius: 1.35 }),
});

/**
 * Gameplay flight corridor bounds (world meters): lateral half-width `boundX`, altitude `[minY, maxY]`,
 * S2 canyon `plateauY`, and active scrolling Z span `[minZ, maxZ]`.
 * @readonly
 */
export const CORRIDOR_BOUNDS = Object.freeze({
  boundX: 26.0,
  minY: 2.2,
  maxY: 20.5,
  plateauY: 14.0,
  minZ: -310,
  maxZ: 45,
  spanZ: 355,
});

/** Minimum active corridor Z coordinate (meters), alias of `CORRIDOR_BOUNDS.minZ`. */
export const CORRIDOR_MIN_Z = CORRIDOR_BOUNDS.minZ;
/** Maximum active corridor Z coordinate (meters), alias of `CORRIDOR_BOUNDS.maxZ`. */
export const CORRIDOR_MAX_Z = CORRIDOR_BOUNDS.maxZ;
/** Total corridor Z wrap span (meters), alias of `CORRIDOR_BOUNDS.spanZ`. */
export const CORRIDOR_SPAN = CORRIDOR_BOUNDS.spanZ;

/** Extended scenery culling/wrapping minimum Z boundary (meters). */
export const EXTENDED_SCENERY_MIN_Z = -314;
/** Extended scenery culling/wrapping maximum Z boundary (meters). */
export const EXTENDED_SCENERY_MAX_Z = 30;
/** Maximum Z position (meters) allowed for debug third-person camera placement. */
export const DEBUG_THIRD_CAM_MAX_Z = 46;

/**
 * Collectible G-Ring collision geometry dimensions (meters).
 * @readonly
 */
export const GRING_SPEC = Object.freeze({ outerRadius: 3.6, halfZ: 0.45 });

/**
 * Evaluates normalized `[0..1]` player approach & activation-alignment proximity for a G-Ring.
 * Returns `0` outside the `[-6, 76]` m Z approach window relative to the ring.
 * @param {{ x: number, y: number, z: number } | null | undefined} ringPos Ring world position (meters).
 * @param {{ x: number, y: number, z: number } | null | undefined} shipPos Player ship world position (meters).
 * @returns {number}
 */
export function computeRingProximity(ringPos, shipPos) {
  if (!ringPos || !shipPos) return 0;
  const dz = shipPos.z - ringPos.z;
  if (dz < -6 || dz > 76) return 0;
  const [dx, dy] = [ringPos.x - shipPos.x, ringPos.y - shipPos.y];
  const dF = Math.max(0, Math.min(1, (72 - Math.hypot(dx, dy, dz)) / 62));
  const aF = 0.35 + 0.65 * Math.max(0, Math.min(1, (16 - Math.hypot(dx, dy)) / 11.5));
  return Math.max(0, Math.min(1, dF * aF));
}

/** SSOT 6-DOF RCS propulsion ports in `rollSpinPivot` local space.
 * @type {readonly { id: string, origin: [number, number, number], dir: [number, number, number], wingPart: string, lenMul: number, radMul: number }[]}
 */
export const RCS_JET_SPECS = Object.freeze(
  /** @type {Array<[string, [number, number, number], [number, number, number], string, number, number]>} */ ([
    ...[-1, 1].flatMap((s) =>
      [1, -1].map(
        (d) =>
          /** @type {[string, [number, number, number], [number, number, number], string, number, number]} */ ([
            `${s < 0 ? 'L' : 'R'}_${d > 0 ? 'UP' : 'DN'}`,
            [s * 2.86, d > 0 ? 0.095 : -0.025, 2.08],
            [0, d, 0],
            `wing_inner_${s < 0 ? 'l' : 'r'}`,
            1.25,
            1.22,
          ])
      )
    ),
    .../** @type {Array<[string, number, number, number, number, number, number, string, number, number]>} */ ([
      ['SIDE', 1.3, 0.15, 0.45, 1, 0, 0, 'gdiff', 1.45, 1.28],
      ['BRAKE', 1.62, -0.025, 0.28, 0.58, 0.08, -0.81, 'wing_inner', 1.85, 1.32],
      ['BOOST', 1.22, 0.06, 2.38, 0.22, 0, 0.975, 'gdiff', 2.05, 1.35],
    ]).flatMap(([k, x, y, z, dx, dy, dz, wp, lm, rm]) =>
      [-1, 1].map(
        (s) =>
          /** @type {[string, [number, number, number], [number, number, number], string, number, number]} */ ([
            `${k}_${s < 0 ? 'L' : 'R'}`,
            [s * x, y, z],
            [s * dx, dy, dz],
            `${wp}_${s < 0 ? 'l' : 'r'}`,
            lm,
            rm,
          ])
      )
    ),
  ]).map(([id, origin, dir, wingPart, lenMul, radMul]) =>
    Object.freeze({ id, origin, dir, wingPart, lenMul, radMul })
  )
);
