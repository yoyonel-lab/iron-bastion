import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';

function pushWaveComms(sink, speaker, msg, color, freq, dur) {
  if (sink?.emit) sink.emit(SIM_EVENT.COMMS_PUSH, freq, dur, 0, 0, speaker, msg, color);
  else sink?.pushComms?.(speaker, msg, color, freq, dur);
}

const _aimDir = new THREE.Vector3();
const _spreadDir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _sideAxis = new THREE.Vector3(1, 0, 0);
const GUNSHIP_SPREAD = [-0.16, 0, 0.16];
const SPIDER_WEB_OFFSETS = [
  [-0.14, -0.07],
  [0.14, -0.07],
  [-0.11, 0.08],
  [0.11, 0.08],
];
const SPIDER_PERCHES = [-17.5, 16.5, -5.5, 17.5];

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

function stepCanopyDive(e, dt, zSpeed, minY, maxY) {
  e.currPos.z += zSpeed * dt;
  const u = clamp((e.currPos.z + 142) / 142, 0, 1);
  const diveArc = Math.sin(u * Math.PI);
  e.currPos.x = clamp(
    e.baseX * (1 - u * 0.35) + Math.sin(e.age * 2.8 + e.patternOffset) * (7.5 - u * 2.2),
    -24.5,
    24.5
  );
  e.currPos.y = clamp(
    (e.floorY || 0) + 19.2 - diveArc * 13.8 + Math.cos(e.age * 3.4 + e.patternOffset) * 1.2,
    minY,
    maxY
  );
  e.animPitch = clamp(Math.cos(u * Math.PI) * 0.52, -0.55, 0.55);
  e.isDiving = u > 0.15 && u < 0.55;
}

function stepMacawFlock(e, dt, zSpeed, minY, maxY) {
  e.currPos.z += zSpeed * dt;
  const phase = e.currPos.z * 0.052 + e.age * 1.35 + e.patternOffset;
  e.currPos.x = clamp(Math.sin(phase) * 15.5 + Math.cos(phase * 0.5) * 3.5, -24.5, 24.5);
  e.currPos.y = clamp((e.floorY || 0) + 12.2 + Math.sin(phase * 1.35 + 0.7) * 4.8, minY, maxY);
  e.animPitch = Math.cos(phase * 1.35 + 0.7) * -0.18;
  e.isDiving = false;
}

function stepCaimanStalk(e, dt, zSpeed) {
  e.currPos.z += zSpeed * dt;
  e.currPos.x = clamp(e.baseX + Math.sin(e.age * 4.2 + e.patternOffset) * 6.5, -22.5, 22.5);
  if (e.currPos.z <= -58) {
    e.currPos.y = (e.floorY || 0) + 0.28;
    e.animPitch = 0;
    e.caimanJaw = 0.08 + 0.06 * Math.sin(e.age * 6.0);
    return;
  }
  const u = clamp((e.currPos.z + 58) / 42, 0, 1);
  const arc = Math.sin(u * Math.PI);
  e.currPos.y = (e.floorY || 0) + 0.28 + arc * 4.4;
  e.animPitch = -0.36 * arc;
  e.caimanJaw = clamp(arc * 0.62, 0.1, 0.62);
}

function stepSpiderPounce(e, dt, zSpeed, minY, maxY) {
  const tP = e.age + e.patternOffset * 0.35;
  const period = 1.35;
  const stepIdx = Math.floor(tP / period);
  const cyc = (tP % period) / period;
  const dirSign = e.baseX < 0 ? -1 : 1;
  const xFrom = SPIDER_PERCHES[stepIdx % 4] * dirSign;
  const xTo = SPIDER_PERCHES[(stepIdx + 1) % 4] * dirSign;

  if (cyc < 0.46) {
    e.currPos.z += zSpeed * 0.58 * dt;
    e.currPos.x = clamp(xFrom, -22.5, 22.5);
    e.currPos.y = clamp(e.baseY + Math.sin(e.age * 5.0) * 0.3, minY, maxY);
    e.animPitch = 0.08;
    e.spiderLift = 0;
    return;
  }
  e.currPos.z += zSpeed * 0.92 * dt;
  const u = (cyc - 0.46) / 0.54;
  const sm = u * u * (3 - 2 * u);
  const hop = Math.sin(u * Math.PI);
  const jumpScale = e.jumpHeightMul ?? 1;
  e.currPos.x = clamp(xFrom + (xTo - xFrom) * sm, -22.5, 22.5);
  e.currPos.y = clamp(e.baseY + hop * 5.2 * jumpScale, minY, maxY + 2.5);
  e.animPitch = hop * 0.34 * jumpScale;
  e.spiderLift = hop * jumpScale;
}

const JUNGLE_PATTERN_STEPS = {
  canopy_dive: stepCanopyDive,
  macaw_flock: stepMacawFlock,
  caiman_stalk: stepCaimanStalk,
  spider_pounce: stepSpiderPounce,
};

/**
 * Advances an enemy slot's position according to its assigned movement pattern.
 */
export function stepEnemyMotion(e, dt) {
  const pat = e.pattern || 'weave';
  const zSpeed = Z_SPEEDS[e.kind] || 42;
  const minY = (e.floorY || 0) + 2.5;
  const maxY = (e.floorY || 0) + 19.5;
  e.animPitch = 0;

  const jungleStep = JUNGLE_PATTERN_STEPS[pat];
  if (jungleStep) {
    jungleStep(e, dt, zSpeed, minY, maxY);
    return;
  }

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

const SINGLE_FIRE_CD = { frigate: 1.25, wasp: 1.35, interceptor: 1.45 };

/**
 * Fires enemy projectiles using class-specific attack patterns.
 */
export function fireEnemyAttack(e, shipPos, spawnEnemyBolt) {
  _aimDir.copy(shipPos).sub(e.currPos).normalize();
  if (e.kind === 'cayman') {
    e.fireTimer = 1.45;
    for (let i = 0; i < SPIDER_WEB_OFFSETS.length; i++) {
      const [yawOff, pitchOff] = SPIDER_WEB_OFFSETS[i];
      _spreadDir.copy(_aimDir).applyAxisAngle(_up, yawOff).applyAxisAngle(_sideAxis, pitchOff);
      spawnEnemyBolt(e.currPos, _spreadDir, 58, true);
    }
    return;
  }
  if (e.kind === 'gunship') {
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
    pushWaveComms(
      comms,
      'SLIPPY // TECH',
      'Armored River Crawlers on the water! Watch their twin plasma turrets!',
      '#44f59a',
      460,
      4.0
    );
  } else if (w === 4) {
    pushWaveComms(
      comms,
      'FALCO // WING',
      'Canyon Gunships strafing in formation! Thread the bridges and lock on!',
      '#57e6ff',
      330,
      4.0
    );
  }
}

/**
 * Spawns Level 3 (Guiana Amazon) canopy birds (Toucan/Macaw), stalking Caimans, and jumping Hover-Spiders.
 */
export function spawnLevel3Wave(w, spawnEnemy, comms, floorY = 0) {
  const mode = w % 4;
  if (mode === 0) {
    for (let i = -2; i <= 2; i++) {
      spawnEnemy(
        'wasp',
        i * 7.5,
        floorY + 18.0 - Math.abs(i) * 1.4,
        -134 - Math.abs(i) * 7,
        i * 0.55,
        'canopy_dive'
      );
    }
  } else if (mode === 1) {
    spawnEnemy('piranha', -12, floorY + 0.35, -138, 0, 'caiman_stalk');
    spawnEnemy('piranha', 0, floorY + 0.35, -148, 1.4, 'caiman_stalk');
    spawnEnemy('piranha', 12, floorY + 0.35, -138, 2.8, 'caiman_stalk');
    spawnEnemy('wasp', -11, floorY + 17.0, -145, 0.5, 'canopy_dive');
    spawnEnemy('wasp', 11, floorY + 17.0, -145, 2.0, 'canopy_dive');
  } else if (mode === 2) {
    spawnEnemy('cayman', -14, floorY + 10.5, -146, 0, 'spider_pounce');
    spawnEnemy('cayman', 14, floorY + 14.0, -154, Math.PI * 0.5, 'spider_pounce');
    spawnEnemy('piranha', 0, floorY + 0.35, -136, 0.8, 'caiman_stalk');
  } else {
    for (let i = 0; i < 4; i++) {
      spawnEnemy('wasp', 0, floorY + 11.5, -134 - i * 9, i * 0.45, 'macaw_flock');
    }
    spawnEnemy('cayman', w % 2 === 0 ? -12 : 12, floorY + 12.0, -150, w, 'spider_pounce');
  }

  if (w === 1) {
    pushWaveComms(
      comms,
      'SLIPPY // TECH',
      'Mecha-Caimans stalking beneath the water! Pull up before they breach!',
      '#44f59a',
      460,
      4.0
    );
  } else if (w === 6) {
    pushWaveComms(
      comms,
      'FALCO // WING',
      'Hover-Spiders vaulting between banks! Watch their X-web crossfire!',
      '#57e6ff',
      330,
      4.0
    );
  }
}
