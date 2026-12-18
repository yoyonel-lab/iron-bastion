export const ARWING_SCALE = 0.68;

export const ARWING_ANCHORS = Object.freeze({
  wingTip: Object.freeze([3.85, 0.36, 3.52]),
  wingInnerKink: Object.freeze([2.88, 0.05, 1.76]),
  coreStub: Object.freeze([1.25, 0.04, 1.15]),
  muzzleCenter: Object.freeze([0, -0.22, -3.55]),
  muzzleWing: Object.freeze([1.23, 0.2, -3.2]),
});

export const BOSS_BEAM_SPEC = Object.freeze({
  length: 130,
  goliath: Object.freeze({ coreRadius: 0.85, haloRadius: 2.35, hitRadius: 2.2 }),
  boa: Object.freeze({ coreRadius: 0.46, haloRadius: 1.35, hitRadius: 1.35 }),
});

export const CORRIDOR_BOUNDS = Object.freeze({
  boundX: 26.0,
  minY: 2.2,
  maxY: 20.5,
  plateauY: 14.0,
  minZ: -310,
  maxZ: 45,
  spanZ: 355,
});

export const CORRIDOR_MIN_Z = CORRIDOR_BOUNDS.minZ;
export const CORRIDOR_MAX_Z = CORRIDOR_BOUNDS.maxZ;
export const CORRIDOR_SPAN = CORRIDOR_BOUNDS.spanZ;

export const GRING_SPEC = Object.freeze({ outerRadius: 3.6, halfZ: 0.45 });
