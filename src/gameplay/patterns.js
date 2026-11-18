import * as THREE from 'three';
import { clamp } from '../core/math.js';

const _aimDir = new THREE.Vector3();
const _spreadDir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const GUNSHIP_SPREAD = [-0.16, 0, 0.16];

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

const SURFACE_OFFSETS = {
  skimmer: 0.55,
  piranha: 0.65,
  crawler: 0.85,
};

export function isSurfaceEnemy(kind) {
  return kind in SURFACE_OFFSETS;
}

export function getSurfaceEnemyY(kind, plateauY = 0) {
  return plateauY + (SURFACE_OFFSETS[kind] ?? 0.65);
}

export function getEnemyMaxHp(kind) {
  return MAX_HP[kind] ?? 24;
}

export function getEnemyStartY(kind, startY, plateauY = 0) {
  if (kind in SURFACE_OFFSETS) return plateauY + SURFACE_OFFSETS[kind];
  return startY;
}

const Z_SPEEDS = {
  frigate: 30,
  cayman: 32,
  gunship: 32,
  crawler: 38,
  piranha: 38,
  wasp: 48,
  interceptor: 48,
};

function stepWeaveMotion(e, dt, zSpeed) {
  const isHeavy = e.kind === 'frigate';
  e.currPos.z += zSpeed * dt;
  e.currPos.x = clamp(
    e.baseX + Math.sin(e.age * (isHeavy ? 1.1 : 2.2) + e.patternOffset) * (isHeavy ? 7.5 : 10.5),
    -24.5,
    24.5
  );
  if (!isSurfaceEnemy(e.kind)) {
    const floorY = (e.floorY || 0) + 2.5;
    e.currPos.y = clamp(e.baseY + Math.cos(e.age * 1.8 + e.patternOffset) * 3.4, floorY, floorY + 17.0);
  }
}

/**
 * Advances an enemy slot's position according to its assigned movement pattern.
 */
export function stepEnemyMotion(e, dt) {
  const pat = e.pattern || 'weave';
  const zSpeed = Z_SPEEDS[e.kind] || 42;
  const minY = (e.floorY || 0) + 2.5;
  const maxY = (e.floorY || 0) + 19.5;

  if (pat === 'corkscrew') {
    e.currPos.z += zSpeed * dt;
    e.currPos.x = clamp(e.baseX + Math.sin(e.age * 3.2 + e.patternOffset) * 10.5, -24.5, 24.5);
    e.currPos.y = clamp(e.baseY + Math.cos(e.age * 3.2 + e.patternOffset) * 5.2, minY, maxY);
    return;
  }
  if (pat === 'strafe') {
    const hoverSlow = e.currPos.z > -62 && e.currPos.z < -26 ? 0.45 : 1.0;
    e.currPos.z += zSpeed * hoverSlow * dt;
    e.currPos.x = clamp(e.baseX + Math.sin(e.age * 2.4 + e.patternOffset) * 18.5, -24.5, 24.5);
    e.currPos.y = clamp(e.baseY + Math.sin(e.age * 1.6 + e.patternOffset) * 2.8, minY + 0.5, maxY);
    return;
  }
  if (pat === 'ambush') {
    e.currPos.z += zSpeed * dt;
    const pop = Math.min(1, e.age * 0.85);
    const lowY = (e.floorY || 0) + 1.8;
    e.currPos.x = clamp(e.baseX + Math.sin(e.age * 2.3 + e.patternOffset) * 9.5, -24.5, 24.5);
    e.currPos.y = clamp(lowY + pop * (e.baseY - lowY) + Math.sin(e.age * 2.1) * 2.0, lowY, maxY);
    return;
  }
  if (pat === 'hover_turret') {
    e.currPos.z += zSpeed * dt;
    e.currPos.x = clamp(e.baseX + Math.sin(e.age * 1.8 + e.patternOffset) * 9.5, -22.5, 22.5);
    return;
  }
  stepWeaveMotion(e, dt, zSpeed);
}

const SINGLE_FIRE_CD = { frigate: 1.25, wasp: 1.45, interceptor: 1.45 };

/**
 * Fires enemy projectiles using class-specific attack patterns.
 */
export function fireEnemyAttack(e, shipPos, spawnEnemyBolt) {
  _aimDir.copy(shipPos).sub(e.currPos).normalize();
  if (e.kind === 'gunship' || e.kind === 'cayman') {
    e.fireTimer = 1.5;
    for (let i = 0; i < GUNSHIP_SPREAD.length; i++) {
      _spreadDir.copy(_aimDir).applyAxisAngle(_up, GUNSHIP_SPREAD[i]);
      spawnEnemyBolt(e.currPos, _spreadDir, 56, i !== 1);
    }
    return;
  }
  if (e.kind === 'crawler' || e.kind === 'piranha') {
    e.fireTimer = 1.35;
    spawnEnemyBolt(e.currPos, _aimDir, 60, false);
    return;
  }
  e.fireTimer = SINGLE_FIRE_CD[e.kind] || 1.75;
  spawnEnemyBolt(e.currPos, _aimDir, 56, false);
}

/**
 * Spawns Level 2 (Red Canyon) squadrons with distinct ground + air group attack formations.
 */
export function spawnLevel2Wave(w, spawnEnemy, comms) {
  const mode = w % 4;
  if (mode === 0) {
    // V-Chevron Interceptor Squadron across full corridor width & upper altitude
    for (let i = -2; i <= 2; i++) {
      spawnEnemy('interceptor', i * 8.0, 14.5 - Math.abs(i) * 1.8, -134 - Math.abs(i) * 7, i * 0.7, 'corkscrew');
    }
  } else if (mode === 1) {
    // River Ambush: wide river crawlers + high pop-up interceptors
    spawnEnemy('crawler', -16, 0.85, -138, 0, 'hover_turret');
    spawnEnemy('crawler', 0, 0.85, -148, 1.4, 'hover_turret');
    spawnEnemy('crawler', 16, 0.85, -138, 2.8, 'hover_turret');
    spawnEnemy('interceptor', -11, 16.5, -145, 0.5, 'ambush');
    spawnEnemy('interceptor', 11, 16.5, -145, 2.0, 'ambush');
  } else if (mode === 2) {
    // Canyon Pincer: twin strafing gunships at varied heights + river crawler
    spawnEnemy('gunship', -12, 10.5, -146, 0, 'strafe');
    spawnEnemy('gunship', 12, 15.0, -154, Math.PI, 'strafe');
    spawnEnemy('crawler', 0, 0.85, -136, 0.8, 'hover_turret');
  } else {
    // Bridge Blockade: gunship escort + wide echelon interceptors
    spawnEnemy('gunship', w % 2 === 0 ? -9 : 9, 12.0, -150, w, 'strafe');
    spawnEnemy('interceptor', -18, 7.5, -136, 0, 'corkscrew');
    spawnEnemy('interceptor', 18, 16.5, -136, 1.6, 'corkscrew');
    spawnEnemy('crawler', -10, 0.85, -144, 2.2, 'hover_turret');
  }

  if (w === 1) {
    comms.pushComms(
      'SLIPPY // TECH',
      'Armored River Crawlers on the water! Watch their twin plasma turrets!',
      '#44f59a',
      460,
      4.0
    );
  } else if (w === 4) {
    comms.pushComms(
      'FALCO // WING',
      'Canyon Gunships strafing in formation! Thread the bridges and lock on!',
      '#57e6ff',
      330,
      4.0
    );
  }
}

/**
 * Spawns Level 3 (Guiana Amazon) canopy wasps, river piranha skimmers, and cayman gunships.
 */
export function spawnLevel3Wave(w, spawnEnemy, comms, floorY = 0) {
  const mode = w % 4;
  if (mode === 0) {
    for (let i = -2; i <= 2; i++) {
      spawnEnemy('wasp', i * 8.0, floorY + 14.5 - Math.abs(i) * 1.8, -134 - Math.abs(i) * 7, i * 0.7, 'corkscrew');
    }
  } else if (mode === 1) {
    spawnEnemy('piranha', -14, floorY + 0.65, -138, 0, 'hover_turret');
    spawnEnemy('piranha', 0, floorY + 0.65, -148, 1.4, 'hover_turret');
    spawnEnemy('piranha', 14, floorY + 0.65, -138, 2.8, 'hover_turret');
    spawnEnemy('wasp', -11, floorY + 16.5, -145, 0.5, 'ambush');
    spawnEnemy('wasp', 11, floorY + 16.5, -145, 2.0, 'ambush');
  } else if (mode === 2) {
    spawnEnemy('cayman', -12, floorY + 10.5, -146, 0, 'strafe');
    spawnEnemy('cayman', 12, floorY + 15.0, -154, Math.PI, 'strafe');
    spawnEnemy('piranha', 0, floorY + 0.65, -136, 0.8, 'hover_turret');
  } else {
    spawnEnemy('cayman', w % 2 === 0 ? -9 : 9, floorY + 12.0, -150, w, 'strafe');
    spawnEnemy('wasp', -18, floorY + 7.5, -136, 0, 'corkscrew');
    spawnEnemy('wasp', 18, floorY + 16.5, -136, 1.6, 'corkscrew');
    spawnEnemy('piranha', -10, floorY + 0.65, -144, 2.2, 'hover_turret');
  }

  if (w === 1) {
    comms.pushComms(
      'SLIPPY // TECH',
      'River Piranha skimmers gliding across the mirror lagoon! Watch the tree snags!',
      '#44f59a',
      460,
      4.0
    );
  } else if (w === 6) {
    comms.pushComms(
      'FALCO // WING',
      'Cayman Gunships hovering over the flooded islets! Clear the mossy arches!',
      '#57e6ff',
      330,
      4.0
    );
  }
}
