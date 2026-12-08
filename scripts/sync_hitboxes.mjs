#!/usr/bin/env node
/**
 * Auto-syncs ALL geometry-derived SSOT hitbox tables directly from live Three.js 3D rigs:
 * - Arwing MK-IV (`SHIP_HITBOX_PARTS`, `SHIP_HITBOX`)
 * - All 10 enemy classes (`ENEMY_HITBOXES`)
 * - All 12 collidable scenery prototypes (`SCENERY_HITBOX_PROFILES`, `SCENERY_BROADPHASE`)
 * - All 3 bosses (`BOSS_AUTO_HITBOXES`: Iron Bastion, Canyon Goliath, Amazon Boa)
 *
 * Usage:
 *   node scripts/sync_hitboxes.mjs          # regenerate files
 *   node scripts/sync_hitboxes.mjs --check  # exit 1 if drift detected
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { computeArwingHitboxParts, computeBroadphaseFromParts } from '../src/entities/arwingHitboxes.js';
import { computeAllEnemyHitboxProfiles } from '../src/entities/enemyHitboxes.js';
import { computeAllSceneryHitboxProfiles } from '../src/entities/sceneryHitboxes.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { attachBossAutoHitboxes } from '../src/entities/bossHitboxes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTITY_HITBOXES_PATH = path.join(ROOT, 'src/physics/entityHitboxes.js');
const GEOMETRY_PATH = path.join(ROOT, 'src/physics/geometry.js');
const CHECK_ONLY = process.argv.includes('--check');

function formatPartSpec(p) {
  return [
    '  Object.freeze({',
    `    id: '${p.id}',`,
    `    group: '${p.group}',`,
    `    critical: ${p.critical},`,
    `    damageScale: ${p.damageScale},`,
    `    cx: ${p.cx},`,
    `    cy: ${p.cy},`,
    `    cz: ${p.cz},`,
    `    hx: ${p.hx},`,
    `    hy: ${p.hy},`,
    `    hz: ${p.hz},`,
    `    rx: ${p.rx},`,
    `    ry: ${p.ry},`,
    `    rz: ${p.rz},`,
    '  }),',
  ].join('\n');
}

function formatPartsBlock(parts) {
  return `export const SHIP_HITBOX_PARTS = Object.freeze([\n${parts.map(formatPartSpec).join('\n')}\n]);`;
}

function formatBroadBlock(b) {
  return [
    'export const SHIP_HITBOX = Object.freeze({',
    `  cx: ${b.cx},`,
    `  cy: ${b.cy},`,
    `  cz: ${b.cz},`,
    `  hx: ${b.hx},`,
    `  hy: ${b.hy},`,
    `  hz: ${b.hz},`,
    '});',
  ].join('\n');
}

function formatSceneryBroadBlock(bp) {
  const lines = Object.entries(bp).map(([k, v]) => `  ${k}: Object.freeze({ rx: ${v.rx}, rz: ${v.rz} }),`);
  return `export const SCENERY_BROADPHASE = Object.freeze({\n${lines.join('\n')}\n});`;
}

function formatSceneryProfilesBlock(profiles) {
  const entries = Object.entries(profiles).map(([k, boxes]) => {
    const items = boxes.map(
      (b) =>
        `    Object.freeze({ cx: ${b.cx}, cy: ${b.cy}, cz: ${b.cz}, hx: ${b.hx}, hy: ${b.hy}, hz: ${b.hz}, dmg: ${b.dmg}, obsClass: '${b.obsClass}' }),`
    );
    return `  ${k}: Object.freeze([\n${items.join('\n')}\n  ]),`;
  });
  return `export const SCENERY_HITBOX_PROFILES = Object.freeze({\n${entries.join('\n')}\n});`;
}

const ROLE_ENUM = {
  weakpoint: 'HIT_ZONE_ROLE.WEAKPOINT',
  body: 'HIT_ZONE_ROLE.BODY',
  limb: 'HIT_ZONE_ROLE.LIMB',
  armor: 'HIT_ZONE_ROLE.ARMOR',
};

function formatEnemyPartCall(p) {
  const meta = {};
  if (p.detachBit) meta.detachBit = p.detachBit;
  if (p.spiderLeg) meta.spiderLeg = true;
  if (p.wingSide) {
    meta.wingSide = p.wingSide;
    meta.pivotX = p.pivotX;
    meta.pivotY = p.pivotY;
    meta.pivotZ = p.pivotZ;
  }
  const hasMeta = Object.keys(meta).length > 0;
  const hasRot = Boolean(p.rx || p.ry || p.rz);
  const args = [`'${p.id}'`, ROLE_ENUM[p.role] || 'HIT_ZONE_ROLE.BODY', p.cx, p.cy, p.cz, p.hx, p.hy, p.hz];
  if (hasRot || hasMeta) {
    args.push(p.rx || 0, p.ry || 0, p.rz || 0);
  }
  if (hasMeta) {
    const metaStr = Object.entries(meta)
      .map(([mk, mv]) => `${mk}: ${mv}`)
      .join(', ');
    args.push(`{ ${metaStr} }`);
  }
  return `      defEnemyPart(${args.join(', ')}),`;
}

function formatEnemyHitboxesBlock(profiles) {
  const entries = Object.entries(profiles).map(([k, prof]) => {
    const parts = prof.parts.map(formatEnemyPartCall).join('\n');
    return [
      `  ${k}: Object.freeze({`,
      `    broadRadius: ${prof.broadRadius},`,
      `    parts: Object.freeze([`,
      parts,
      `    ]),`,
      `  }),`,
    ].join('\n');
  });
  return `export const ENEMY_HITBOXES = Object.freeze({\n${entries.join('\n')}\n});`;
}

function formatFrozenValue(val, indent = '  ') {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  const nextIndent = `${indent}  `;
  if (Array.isArray(val)) {
    if (val.length === 0) return 'Object.freeze([])';
    const items = val.map((v) => `${nextIndent}${formatFrozenValue(v, nextIndent)},`);
    return `Object.freeze([\n${items.join('\n')}\n${indent}])`;
  }
  const entries = Object.entries(val);
  if (entries.length === 0) return 'Object.freeze({})';
  const inline = entries.every(([, v]) => v === null || typeof v !== 'object');
  if (inline) {
    const props = entries.map(([k, v]) => `${k}: ${typeof v === 'string' ? `'${v}'` : JSON.stringify(v)}`);
    return `Object.freeze({ ${props.join(', ')} })`;
  }
  const props = entries.map(([k, v]) => `${nextIndent}${k}: ${formatFrozenValue(v, nextIndent)},`);
  return `Object.freeze({\n${props.join('\n')}\n${indent}})`;
}

function formatBossAutoHitboxesBlock(bossMap) {
  return `export const BOSS_AUTO_HITBOXES = ${formatFrozenValue(bossMap, '')};`;
}

function computeAllBossAutoHitboxes() {
  const dummyMat = new THREE.MeshStandardMaterial();
  const mats = new Proxy({}, { get: () => dummyMat });
  return {
    ironBastion: attachBossAutoHitboxes(createIronBastionBoss(mats)),
    canyonGoliath: attachBossAutoHitboxes(createCanyonGoliathBoss(mats)),
    amazonBoa: attachBossAutoHitboxes(createAmazonBoaBoss(mats)),
  };
}

function replaceBlock(src, regex, replacement, label) {
  if (!regex.test(src)) throw new Error(`Failed to locate ${label}`);
  return src.replace(regex, replacement);
}

const t0 = performance.now();
const rig = createArwingRig();
const arwingParts = computeArwingHitboxParts(rig, 0.68);
const arwingBroad = computeBroadphaseFromParts(arwingParts);
const enemyProfiles = computeAllEnemyHitboxProfiles();
const sceneryRes = computeAllSceneryHitboxProfiles();
const bossProfiles = computeAllBossAutoHitboxes();
const elapsedMs = (performance.now() - t0).toFixed(1);

let entitySrc = fs.readFileSync(ENTITY_HITBOXES_PATH, 'utf8');
const origEntitySrc = entitySrc;
entitySrc = replaceBlock(
  entitySrc,
  /export const SHIP_HITBOX_PARTS = Object\.freeze\(\[[\s\S]*?\]\);/,
  formatPartsBlock(arwingParts),
  'SHIP_HITBOX_PARTS'
);
entitySrc = replaceBlock(
  entitySrc,
  /export const SCENERY_BROADPHASE = Object\.freeze\(\{[\s\S]*?\}\);/,
  formatSceneryBroadBlock(sceneryRes.broadphase),
  'SCENERY_BROADPHASE'
);
entitySrc = replaceBlock(
  entitySrc,
  /export const SCENERY_HITBOX_PROFILES = Object\.freeze\(\{[\s\S]*?\n\}\);/,
  formatSceneryProfilesBlock(sceneryRes.profiles),
  'SCENERY_HITBOX_PROFILES'
);
entitySrc = replaceBlock(
  entitySrc,
  /export const ENEMY_HITBOXES = Object\.freeze\(\{[\s\S]*?\n\}\);/,
  formatEnemyHitboxesBlock(enemyProfiles),
  'ENEMY_HITBOXES'
);
entitySrc = replaceBlock(
  entitySrc,
  /export const BOSS_AUTO_HITBOXES = Object\.freeze\(\{[\s\S]*?\n\}\);/,
  formatBossAutoHitboxesBlock(bossProfiles),
  'BOSS_AUTO_HITBOXES'
);

const geoSrc = fs.readFileSync(GEOMETRY_PATH, 'utf8');
const nextGeoSrc = replaceBlock(
  geoSrc,
  /export const SHIP_HITBOX = Object\.freeze\(\{[\s\S]*?\}\);/,
  formatBroadBlock(arwingBroad),
  'SHIP_HITBOX'
);

if (CHECK_ONLY) {
  const {
    SHIP_HITBOX_PARTS: liveShip,
    ENEMY_HITBOXES: liveEnemies,
    SCENERY_HITBOX_PROFILES: liveScenery,
    SCENERY_BROADPHASE: liveSceneryBroad,
    BOSS_AUTO_HITBOXES: liveBosses,
  } = await import('../src/physics/entityHitboxes.js');
  const { SHIP_HITBOX: liveShipBroad } = await import('../src/physics/geometry.js');
  const stripEnemy = (obj) =>
    Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [
        k,
        {
          broadRadius: v.broadRadius,
          parts: v.parts.map((p) => ({
            id: p.id,
            role: p.role,
            cx: p.cx,
            cy: p.cy,
            cz: p.cz,
            hx: p.hx,
            hy: p.hy,
            hz: p.hz,
            rx: p.rx || 0,
            ry: p.ry || 0,
            rz: p.rz || 0,
            detachBit: p.detachBit || 0,
            spiderLeg: Boolean(p.spiderLeg),
            wingSide: p.wingSide || 0,
            pivotX: p.pivotX || 0,
            pivotY: p.pivotY || 0,
            pivotZ: p.pivotZ || 0,
          })),
        },
      ])
    );
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const ok =
    eq(liveShip, arwingParts) &&
    eq(liveShipBroad, arwingBroad) &&
    eq(stripEnemy(liveEnemies), stripEnemy(enemyProfiles)) &&
    eq(liveScenery, sceneryRes.profiles) &&
    eq(liveSceneryBroad, sceneryRes.broadphase) &&
    eq(liveBosses, bossProfiles);
  if (!ok) {
    console.error('[hitboxes:sync] DRIFT DETECTED — run `task hitboxes:sync` to resync OBBs from 3D rigs.');
    process.exit(1);
  }
  console.log(
    `[hitboxes:sync] OK (${arwingParts.length} Arwing + ${Object.keys(enemyProfiles).length} enemy + ${Object.keys(sceneryRes.profiles).length} scenery + ${Object.keys(bossProfiles).length} boss profiles in sync, ${elapsedMs} ms).`
  );
  process.exit(0);
}

if (entitySrc !== origEntitySrc) fs.writeFileSync(ENTITY_HITBOXES_PATH, entitySrc, 'utf8');
if (nextGeoSrc !== geoSrc) fs.writeFileSync(GEOMETRY_PATH, nextGeoSrc, 'utf8');
console.log(
  `[hitboxes:sync] Synced ${arwingParts.length} Arwing + ${Object.keys(enemyProfiles).length} enemy + ${Object.keys(sceneryRes.profiles).length} scenery + ${Object.keys(bossProfiles).length} boss multi-OBB profiles in ${elapsedMs} ms.`
);
