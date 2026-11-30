/**
 * Foundational Single Source of Truth (SSOT) physical & geometric world specifications.
 * Lives in `src/core/` so physics, entities, gameplay, graphics, and scripts share
 * identical constants with zero layer-boundary violations.
 */

/** Uniform world scale applied to `createArwingRig()` (`shipRoot.scale.setScalar(ARWING_SCALE)`). */
export const ARWING_SCALE = 0.68;

/**
 * Canonical Arwing MK-IV local-space (unscaled) anchor coordinates derived from `ArwingRig.js`.
 * Multiply by `ARWING_SCALE` for world-space offsets relative to `shipPos`.
 */
export const ARWING_ANCHORS = Object.freeze({
  wingTip: Object.freeze([5.28, 0.38, 2.15]),
  wingInnerKink: Object.freeze([3.75, 0.08, 0.95]),
  coreStub: Object.freeze([1.25, 0.04, 1.15]),
  muzzleCenter: Object.freeze([0, -0.22, -3.55]),
  muzzleWing: Object.freeze([1.36, 0.19, -3.1]),
});

/**
 * Shared Boss Plasma / Eye Beam geometry & raycast specification.
 * Guarantees 1:1 parity between rendered cylinders (`CanyonGoliathBoss`, `AmazonBoaBoss`),
 * physics ray tests (`PhysicsEngine`), and `F4` debug tubes (`st4dDebugOverlay`).
 */
export const BOSS_BEAM_SPEC = Object.freeze({
  length: 130,
  goliath: Object.freeze({
    coreRadius: 0.85,
    haloRadius: 2.35,
    hitRadius: 2.2,
  }),
  boa: Object.freeze({
    coreRadius: 0.46,
    haloRadius: 1.35,
    hitRadius: 1.35,
  }),
});

/**
 * Playable rail corridor envelope & periodic Z wrap bounds.
 * Shared across kinematics (`cameraRig`), physics clamps (`PhysicsEngine`, `entityHitboxes`),
 * sector setup (`missionDirector`, `scenery`), shadows (`staticShadows`), and GI baking (`giProbeBaker`).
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

/** G-Ring torus pickup dimensions matching `createGRing()` (`[3.62, 3.62, 0.30]`). */
export const GRING_SPEC = Object.freeze({
  outerRadius: 3.6,
  halfZ: 0.45,
});
