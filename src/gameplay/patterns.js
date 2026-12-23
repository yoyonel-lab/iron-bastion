// @ts-check
/**
 * Enemy motion patterns, attack cadences, and Sector 2/3 wave spawners.
 * @module gameplay/patterns
 */
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';

/** Airborne lateral clamp in world units. */
const BOUND_X_AIR = 24.5;
/** Surface-hugging lateral clamp in world units. */
const BOUND_X_SURFACE = 22.5;
/** Altitude limits relative to `e.floorY` in world units. */
const MIN_ALTITUDE_OFFSET = 2.5;
const MAX_ALTITUDE_OFFSET = 19.5;
/** Fallback forward Z-speed and attack cooldowns when archetype is omitted. */
const DEFAULT_Z_SPEED = 42;
const DEFAULT_SINGLE_COOLDOWN_SEC = 1.75;
const FAST_SURFACE_COOLDOWN_SEC = 1.35;
/** Enemy projectile speeds in world units/s. */
const BOLT_SPEED_FAST = 60;
const BOLT_SPEED_SPIDER = 58;
const BOLT_SPEED_STANDARD = 56;

/** @type {[string, string, number]} */
const SLIP = ['SLIPPY // TECH', '#44f59a', 460];
/** @type {[string, string, number]} */
const FALC = ['FALCO // WING', '#57e6ff', 330];
const pushWaveComms = (sink, [spk, color, freq], msg) =>
  sink?.emit
    ? sink.emit(SIM_EVENT.COMMS_PUSH, freq, 4.0, 0, 0, spk, msg, color)
    : sink?.pushComms?.(spk, msg, color, freq, 4.0);
const _aimDir = new THREE.Vector3();
const _spreadDir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _sideAxis = new THREE.Vector3(1, 0, 0);
const GUNSHIP_SPREAD = [-0.16, 0, 0.16];
const SPIDER_WEB = [
  [-0.14, -0.07],
  [0.14, -0.07],
  [-0.11, 0.08],
  [0.11, 0.08],
];
const SPIDER_PERCHES = [-17.5, 16.5, -5.5, 17.5];
/** @type {Record<string, number>} */
const MAX_HP = {
  frigate: 95,
  cayman: 80,
  gunship: 70,
  piranha: 44,
  crawler: 42,
  skimmer: 36,
  wasp: 24,
  interceptor: 20,
};
/** @type {Record<string, number>} */
const SURFACE_OFF = { skimmer: 0.55, piranha: 0.65, crawler: 0.85 };
/** @type {Record<string, number>} */
const Z_SPEEDS = { frigate: 30, cayman: 32, gunship: 32, crawler: 38, piranha: 38, wasp: 48, interceptor: 48 };
/** @type {Record<string, number>} */
const SINGLE_CD = { frigate: 1.25, wasp: 1.35, interceptor: 1.45 };

/**
 * Callback signature for spawning an enemy slot in wave scripts.
 * @typedef {(kind: string, x: number, y: number, z: number, patternOffset?: number, pattern?: string) => void} SpawnEnemyFn
 */

/**
 * Callback signature for spawning an enemy projectile bolt.
 * @typedef {(fromPos: THREE.Vector3, dirVec: THREE.Vector3, speed?: number, silent?: boolean) => void} SpawnEnemyBoltFn
 */

/**
 * Returns `true` if `k` is a water/surface-skimming enemy archetype.
 * @param {string} k Enemy kind identifier.
 * @returns {boolean}
 */
export const isSurfaceEnemy = (k) => k in SURFACE_OFF;

/**
 * Computes world Y altitude for a surface enemy above floor `y`.
 * @param {string} k Enemy kind identifier.
 * @param {number} [y=0] Local corridor floor altitude.
 * @returns {number}
 */
export const getSurfaceEnemyY = (k, y = 0) => y + (SURFACE_OFF[k] ?? 0.65);

/**
 * Returns starting max HP for enemy kind `k` (defaults to 24).
 * @param {string} k Enemy kind identifier.
 * @returns {number}
 */
export const getEnemyMaxHp = (k) => MAX_HP[k] ?? 24;

/**
 * Resolves initial spawn Y altitude (snapped to water surface for surface archetypes).
 * @param {string} k Enemy kind identifier.
 * @param {number} sy Requested airborne Y.
 * @param {number} [y=0] Local corridor floor altitude.
 * @returns {number}
 */
export const getEnemyStartY = (k, sy, y = 0) => (k in SURFACE_OFF ? y + SURFACE_OFF[k] : sy);

/** @type {Record<string, (e: Record<string, any>, dt: number, zSpd: number, minY: number, maxY: number) => void>} */
const PATTERN_STEPS = {
  canopy_dive(e, dt, zSpd, minY, maxY) {
    e.currPos.z += zSpd * dt;
    const u = clamp((e.currPos.z + 142) / 142, 0, 1);
    const x = e.baseX * (1 - u * 0.35) + Math.sin(e.age * 2.8 + e.patternOffset) * (7.5 - u * 2.2);
    const y =
      (e.floorY || 0) + 19.2 - Math.sin(u * Math.PI) * 13.8 + Math.cos(e.age * 3.4 + e.patternOffset) * 1.2;
    e.currPos.x = clamp(x, -BOUND_X_AIR, BOUND_X_AIR);
    e.currPos.y = clamp(y, minY, maxY);
    e.animPitch = clamp(Math.cos(u * Math.PI) * 0.52, -0.55, 0.55);
    e.isDiving = u > 0.15 && u < 0.55;
  },
  macaw_flock(e, dt, zSpd, minY, maxY) {
    e.currPos.z += zSpd * dt;
    const ph = e.currPos.z * 0.052 + e.age * 1.35 + e.patternOffset;
    e.currPos.x = clamp(Math.sin(ph) * 15.5 + Math.cos(ph * 0.5) * 3.5, -BOUND_X_AIR, BOUND_X_AIR);
    e.currPos.y = clamp((e.floorY || 0) + 12.2 + Math.sin(ph * 1.35 + 0.7) * 4.8, minY, maxY);
    e.animPitch = Math.cos(ph * 1.35 + 0.7) * -0.18;
    e.isDiving = false;
  },
  caiman_stalk(e, dt, zSpd) {
    e.currPos.z += zSpd * dt;
    e.currPos.x = clamp(
      e.baseX + Math.sin(e.age * 4.2 + e.patternOffset) * 6.5,
      -BOUND_X_SURFACE,
      BOUND_X_SURFACE
    );
    if (e.currPos.z <= -58) {
      e.currPos.y = (e.floorY || 0) + 0.28;
      e.animPitch = 0;
      e.caimanJaw = 0.08 + 0.06 * Math.sin(e.age * 6.0);
      return;
    }
    const arc = Math.sin(clamp((e.currPos.z + 58) / 42, 0, 1) * Math.PI);
    e.currPos.y = (e.floorY || 0) + 0.28 + arc * 4.4;
    e.animPitch = -0.36 * arc;
    e.caimanJaw = clamp(arc * 0.62, 0.1, 0.62);
  },
  spider_pounce(e, dt, zSpd, minY, maxY) {
    const tP = e.age + e.patternOffset * 0.35;
    const idx = Math.floor(tP / 1.35);
    const cyc = (tP % 1.35) / 1.35;
    const dir = e.baseX < 0 ? -1 : 1;
    const xFrom = SPIDER_PERCHES[idx % 4] * dir;
    const xTo = SPIDER_PERCHES[(idx + 1) % 4] * dir;
    if (cyc < 0.46) {
      e.currPos.z += zSpd * 0.58 * dt;
      e.currPos.x = clamp(xFrom, -BOUND_X_SURFACE, BOUND_X_SURFACE);
      e.currPos.y = clamp(e.baseY + Math.sin(e.age * 5.0) * 0.3, minY, maxY);
      e.animPitch = 0.08;
      e.spiderLift = 0;
      return;
    }
    e.currPos.z += zSpd * 0.92 * dt;
    const u = (cyc - 0.46) / 0.54;
    const hop = Math.sin(u * Math.PI);
    const js = e.jumpHeightMul ?? 1;
    e.currPos.x = clamp(xFrom + (xTo - xFrom) * u * u * (3 - 2 * u), -BOUND_X_SURFACE, BOUND_X_SURFACE);
    e.currPos.y = clamp(e.baseY + hop * 5.2 * js, minY, maxY + 2.5);
    e.animPitch = hop * 0.34 * js;
    e.spiderLift = hop * js;
  },
  corkscrew(e, dt, zSpd, minY, maxY) {
    e.currPos.z += zSpd * dt;
    e.currPos.x = clamp(e.baseX + Math.sin(e.age * 3.2 + e.patternOffset) * 10.5, -BOUND_X_AIR, BOUND_X_AIR);
    e.currPos.y = clamp(e.baseY + Math.cos(e.age * 3.2 + e.patternOffset) * 5.2, minY, maxY);
  },
  strafe(e, dt, zSpd, minY, maxY) {
    e.currPos.z += zSpd * (e.currPos.z > -62 && e.currPos.z < -26 ? 0.45 : 1.0) * dt;
    e.currPos.x = clamp(e.baseX + Math.sin(e.age * 2.4 + e.patternOffset) * 18.5, -BOUND_X_AIR, BOUND_X_AIR);
    e.currPos.y = clamp(e.baseY + Math.sin(e.age * 1.6 + e.patternOffset) * 2.8, minY + 0.5, maxY);
  },
  ambush(e, dt, zSpd, _minY, maxY) {
    e.currPos.z += zSpd * dt;
    const lowY = (e.floorY || 0) + 1.8;
    e.currPos.x = clamp(e.baseX + Math.sin(e.age * 2.3 + e.patternOffset) * 9.5, -BOUND_X_AIR, BOUND_X_AIR);
    const y = lowY + Math.min(1, e.age * 0.85) * (e.baseY - lowY) + Math.sin(e.age * 2.1) * 2.0;
    e.currPos.y = clamp(y, lowY, maxY);
  },
  hover_turret(e, dt, zSpd) {
    e.currPos.z += zSpd * dt;
    e.currPos.x = clamp(
      e.baseX + Math.sin(e.age * 1.8 + e.patternOffset) * 9.5,
      -BOUND_X_SURFACE,
      BOUND_X_SURFACE
    );
  },
  weave(e, dt, zSpd, minY) {
    const h = e.kind === 'frigate';
    e.currPos.z += zSpd * dt;
    const x = e.baseX + Math.sin(e.age * (h ? 1.1 : 2.2) + e.patternOffset) * (h ? 7.5 : 10.5);
    e.currPos.x = clamp(x, -BOUND_X_AIR, BOUND_X_AIR);
    if (!isSurfaceEnemy(e.kind))
      e.currPos.y = clamp(e.baseY + Math.cos(e.age * 1.8 + e.patternOffset) * 3.4, minY, minY + 17);
  },
};

/**
 * Advances an active enemy slot's position and pitch according to its `pattern` (falls back to `weave`).
 * @param {Record<string, any>} e Enemy pool slot.
 * @param {number} dt Timestep in seconds.
 * @returns {void}
 */
export function stepEnemyMotion(e, dt) {
  const fy = e.floorY || 0;
  e.animPitch = 0;
  (PATTERN_STEPS[e.pattern || 'weave'] || PATTERN_STEPS.weave)(
    e,
    dt,
    Z_SPEEDS[e.kind] || DEFAULT_Z_SPEED,
    fy + MIN_ALTITUDE_OFFSET,
    fy + MAX_ALTITUDE_OFFSET
  );
}

/**
 * Fires an enemy's weapon pattern toward `shipPos` and resets `e.fireTimer`.
 * @param {Record<string, any>} e Enemy pool slot.
 * @param {THREE.Vector3} shipPos Player ship world position.
 * @param {SpawnEnemyBoltFn} spawnEnemyBolt Bolt spawn callback.
 * @returns {void}
 */
export function fireEnemyAttack(e, shipPos, spawnEnemyBolt) {
  _aimDir.copy(shipPos).sub(e.currPos).normalize();
  if (e.kind === 'cayman') {
    e.fireTimer = 1.45;
    for (let i = 0; i < SPIDER_WEB.length; i++) {
      const [yO, pO] = SPIDER_WEB[i];
      spawnEnemyBolt(
        e.currPos,
        _spreadDir.copy(_aimDir).applyAxisAngle(_up, yO).applyAxisAngle(_sideAxis, pO),
        BOLT_SPEED_SPIDER,
        true
      );
    }
    return;
  }
  if (e.kind === 'gunship') {
    e.fireTimer = 1.5;
    for (let i = 0; i < GUNSHIP_SPREAD.length; i++) {
      spawnEnemyBolt(
        e.currPos,
        _spreadDir.copy(_aimDir).applyAxisAngle(_up, GUNSHIP_SPREAD[i]),
        BOLT_SPEED_STANDARD,
        i !== 1
      );
    }
    return;
  }
  const fast = e.kind === 'crawler' || e.kind === 'piranha';
  e.fireTimer = fast ? FAST_SURFACE_COOLDOWN_SEC : SINGLE_CD[e.kind] || DEFAULT_SINGLE_COOLDOWN_SEC;
  spawnEnemyBolt(e.currPos, _aimDir, fast ? BOLT_SPEED_FAST : BOLT_SPEED_STANDARD, false);
}

/** @type {Record<number, [[string, string, number], string]>} */
const L2_COMMS = {
  1: [SLIP, 'Armored River Crawlers on the water! Watch their twin plasma turrets!'],
  4: [FALC, 'Canyon Gunships strafing in formation! Thread the bridges and lock on!'],
};
/** @type {Record<number, [[string, string, number], string]>} */
const L3_COMMS = {
  1: [SLIP, 'Mecha-Caimans stalking beneath the water! Pull up before they breach!'],
  6: [FALC, 'Hover-Spiders vaulting between banks! Watch their X-web crossfire!'],
};
/** @type {Record<number, [string, number, number, number, number, string][]>} */
const L2_STATIC = {
  1: [
    ['crawler', -16, 0.85, -138, 0, 'hover_turret'],
    ['crawler', 0, 0.85, -148, 1.4, 'hover_turret'],
    ['crawler', 16, 0.85, -138, 2.8, 'hover_turret'],
    ['interceptor', -11, 16.5, -145, 0.5, 'ambush'],
    ['interceptor', 11, 16.5, -145, 2.0, 'ambush'],
  ],
  2: [
    ['gunship', -12, 10.5, -146, 0, 'strafe'],
    ['gunship', 12, 15.0, -154, Math.PI, 'strafe'],
    ['crawler', 0, 0.85, -136, 0.8, 'hover_turret'],
  ],
};
/** @type {Record<number, [string, number, number, number, number, string][]>} */
const L3_STATIC = {
  1: [
    ['piranha', -12, 0.35, -138, 0, 'caiman_stalk'],
    ['piranha', 0, 0.35, -148, 1.4, 'caiman_stalk'],
    ['piranha', 12, 0.35, -138, 2.8, 'caiman_stalk'],
    ['wasp', -11, 17.0, -145, 0.5, 'canopy_dive'],
    ['wasp', 11, 17.0, -145, 2.0, 'canopy_dive'],
  ],
  2: [
    ['cayman', -14, 10.5, -146, 0, 'spider_pounce'],
    ['cayman', 14, 14.0, -154, Math.PI * 0.5, 'spider_pounce'],
    ['piranha', 0, 0.35, -136, 0.8, 'caiman_stalk'],
  ],
};

/**
 * Spawns a Sector 2 (Red Canyon) enemy wave and emits wave comms callouts when applicable.
 * @param {number} w Zero-based wave cursor index.
 * @param {SpawnEnemyFn} spawnEnemy Enemy spawner callback.
 * @param {Record<string, any> | null | undefined} comms Outbox or comms sink.
 * @returns {void}
 */
export function spawnLevel2Wave(w, spawnEnemy, comms) {
  const m = w % 4;
  if (m === 0) {
    for (let i = -2; i <= 2; i++) {
      const a = Math.abs(i);
      spawnEnemy('interceptor', i * 8, 14.5 - a * 1.8, -134 - a * 7, i * 0.7, 'corkscrew');
    }
  } else if (L2_STATIC[m]) {
    for (const [k, x, y, z, o, p] of L2_STATIC[m]) spawnEnemy(k, x, y, z, o, p);
  } else {
    spawnEnemy('gunship', w % 2 === 0 ? -9 : 9, 12.0, -150, w, 'strafe');
    spawnEnemy('interceptor', -18, 7.5, -136, 0, 'corkscrew');
    spawnEnemy('interceptor', 18, 16.5, -136, 1.6, 'corkscrew');
    spawnEnemy('crawler', -10, 0.85, -144, 2.2, 'hover_turret');
  }
  if (L2_COMMS[w]) pushWaveComms(comms, L2_COMMS[w][0], L2_COMMS[w][1]);
}

/**
 * Spawns a Sector 3 (Guiana Amazon) enemy wave relative to `floorY` and emits wave comms.
 * @param {number} w Zero-based wave cursor index.
 * @param {SpawnEnemyFn} spawnEnemy Enemy spawner callback.
 * @param {Record<string, any> | null | undefined} comms Outbox or comms sink.
 * @param {number} [floorY=0] Corridor floor altitude at spawn Z (`14` on plateau, `0` below waterfall).
 * @returns {void}
 */
export function spawnLevel3Wave(w, spawnEnemy, comms, floorY = 0) {
  const m = w % 4;
  if (m === 0) {
    for (let i = -2; i <= 2; i++) {
      const a = Math.abs(i);
      spawnEnemy('wasp', i * 7.5, floorY + 18 - a * 1.4, -134 - a * 7, i * 0.55, 'canopy_dive');
    }
  } else if (L3_STATIC[m]) {
    for (const [k, x, y, z, o, p] of L3_STATIC[m]) spawnEnemy(k, x, floorY + y, z, o, p);
  } else {
    for (let i = 0; i < 4; i++) spawnEnemy('wasp', 0, floorY + 11.5, -134 - i * 9, i * 0.45, 'macaw_flock');
    spawnEnemy('cayman', w % 2 === 0 ? -12 : 12, floorY + 12.0, -150, w, 'spider_pounce');
  }
  if (L3_COMMS[w]) pushWaveComms(comms, L3_COMMS[w][0], L3_COMMS[w][1]);
}
