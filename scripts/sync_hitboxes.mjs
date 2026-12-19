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
const ENEMY_HITBOXES_PATH = path.join(ROOT, 'src/physics/enemyHitboxes.js');
const SCENERY_HITBOXES_PATH = path.join(ROOT, 'src/physics/sceneryHitboxSpecs.js');
const GEOMETRY_PATH = path.join(ROOT, 'src/physics/geometry.js');
const CHECK_ONLY = process.argv.includes('--check');

const OB_CLASS_ALIAS = {
  heavy_structure: 'OC.HEAVY_STRUCTURE',
  rock_terrain: 'OC.ROCK_TERRAIN',
  timber_structure: 'OC.TIMBER_STRUCTURE',
  floating_vessel: 'OC.FLOATING_VESSEL',
  foliage_canopy: 'OC.FOLIAGE_CANOPY',
};

function formatPartSpec(p) {
  const args = [`'${p.id}'`, `'${p.group}'`, p.critical, p.damageScale, p.cx, p.cy, p.cz, p.hx, p.hy, p.hz];
  if (p.rx || p.ry || p.rz) args.push(p.rx, p.ry, p.rz);
  return `  sp(${args.join(', ')}),`;
}

function formatPartsBlock(parts) {
  return `export const SHIP_HITBOX_PARTS = Object.freeze([\n${parts.map(formatPartSpec).join('\n')}\n]);`;
}

function formatBroadBlock(b) {
  return `export const SHIP_HITBOX = Object.freeze({ cx: ${b.cx}, cy: ${b.cy}, cz: ${b.cz}, hx: ${b.hx}, hy: ${b.hy}, hz: ${b.hz} });`;
}

function formatSceneryBroadBlock(bp) {
  const lines = Object.entries(bp).map(([k, v]) => `  ${k}: Object.freeze({ rx: ${v.rx}, rz: ${v.rz} }),`);
  return `export const SCENERY_BROADPHASE = Object.freeze({\n${lines.join('\n')}\n});`;
}

function formatSceneryProfilesBlock(profiles) {
  const entries = Object.entries(profiles).map(([k, boxes]) => {
    const items = boxes.map(
      (b) =>
        `    sb(${b.cx}, ${b.cy}, ${b.cz}, ${b.hx}, ${b.hy}, ${b.hz}, ${b.dmg}, ${OB_CLASS_ALIAS[b.obsClass] || `'${b.obsClass}'`}),`
    );
    return `  ${k}: Object.freeze([\n${items.join('\n')}\n  ]),`;
  });
  return `export const SCENERY_HITBOX_PROFILES = Object.freeze({\n${entries.join('\n')}\n});`;
}

const ROLE_ENUM = {
  weakpoint: 'R_W',
  body: 'R_B',
  limb: 'R_L',
  armor: 'R_A',
};

function formatEnemyPartCall(p) {
  const hasWing = Boolean(p.wingSide);
  const hasMeta = Boolean(p.detachBit || p.spiderLeg || hasWing);
  const hasRot = Boolean(p.rx || p.ry || p.rz);
  const args = [`'${p.id}'`, ROLE_ENUM[p.role] || 'R_B', p.cx, p.cy, p.cz, p.hx, p.hy, p.hz];
  if (hasRot || hasMeta) args.push(p.rx || 0, p.ry || 0, p.rz || 0);
  if (hasWing) args.push(`[${p.detachBit || 0}, 0, ${p.wingSide}, ${p.pivotX}, ${p.pivotY}, ${p.pivotZ}]`);
  else if (p.spiderLeg) args.push(`[${p.detachBit || 0}, 1]`);
  else if (p.detachBit) args.push(p.detachBit);
  return `    dp(${args.join(', ')}),`;
}

function formatEnemyHitboxesBlock(profiles) {
  const entries = Object.entries(profiles).map(([k, prof]) => {
    const parts = prof.parts.map(formatEnemyPartCall).join('\n');
    return `  ${k}: ep(${prof.broadRadius}, [\n${parts}\n  ]),`;
  });
  return `export const ENEMY_HITBOXES = Object.freeze({\n${entries.join('\n')}\n});`;
}

function formatBossBox(b) {
  const args = [b.lx, b.ly, b.lz, b.hx, b.hy, b.hz];
  if (b.rotZ) args.push(b.rotZ);
  return `bb(${args.join(', ')})`;
}

function formatBossBoxList(list) {
  if (!list.length) return 'Object.freeze([])';
  const first = formatBossBox(list[0]);
  if (list.length > 1 && list.every((b) => formatBossBox(b) === first)) {
    return `rep(${list.length}, ${first})`;
  }
  return `Object.freeze([\n${list.map((b) => `      ${formatBossBox(b)},`).join('\n')}\n    ])`;
}

function formatBossArmorList(list) {
  if (!list.length) return 'Object.freeze([])';
  const rows = list.map((a) => {
    const args = [`'${a.nodeKey}'`, `'${a.id}'`, a.lx, a.ly, a.lz, a.hx, a.hy, a.hz];
    if (a.rotZ) args.push(a.rotZ);
    return `      ba(${args.join(', ')}),`;
  });
  return `Object.freeze([\n${rows.join('\n')}\n    ])`;
}

function formatBossAutoHitboxesBlock(bossMap) {
  const entries = Object.entries(bossMap).map(([k, b]) => {
    const boa = b.boaParts
      ? `Object.freeze({\n      skull: ${formatBossBox(b.boaParts.skull)},\n      upperJaw: ${formatBossBox(b.boaParts.upperJaw)},\n      lowerJaw: ${formatBossBox(b.boaParts.lowerJaw)},\n      spineProto: ${formatBossBox(b.boaParts.spineProto)},\n    })`
      : 'null';
    return [
      `  ${k}: Object.freeze({`,
      `    shieldGens: ${formatBossBoxList(b.shieldGens)},`,
      `    barbettes: ${formatBossBoxList(b.barbettes)},`,
      `    core: ${formatBossBox(b.core)},`,
      `    shutterL: ${formatBossBox(b.shutterL)},`,
      `    shutterR: ${formatBossBox(b.shutterR)},`,
      `    armor: ${formatBossArmorList(b.armor)},`,
      `    boaParts: ${boa},`,
      `  }),`,
    ].join('\n');
  });
  return `export const BOSS_AUTO_HITBOXES = Object.freeze({\n${entries.join('\n')}\n});`;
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
  /export const SHIP_HITBOX_PARTS = Object\.freeze\(\[[\s\S]*?\n\]\);/,
  formatPartsBlock(arwingParts),
  'SHIP_HITBOX_PARTS'
);
entitySrc = replaceBlock(
  entitySrc,
  /export const BOSS_AUTO_HITBOXES = Object\.freeze\(\{[\s\S]*?\n\}\);/,
  formatBossAutoHitboxesBlock(bossProfiles),
  'BOSS_AUTO_HITBOXES'
);

let scenerySrc = fs.readFileSync(SCENERY_HITBOXES_PATH, 'utf8');
const origScenerySrc = scenerySrc;
scenerySrc = replaceBlock(
  scenerySrc,
  /export const SCENERY_BROADPHASE = Object\.freeze\(\{[\s\S]*?\n\}\);/,
  formatSceneryBroadBlock(sceneryRes.broadphase),
  'SCENERY_BROADPHASE'
);
scenerySrc = replaceBlock(
  scenerySrc,
  /export const SCENERY_HITBOX_PROFILES = Object\.freeze\(\{[\s\S]*?\n\}\);/,
  formatSceneryProfilesBlock(sceneryRes.profiles),
  'SCENERY_HITBOX_PROFILES'
);

let enemySrc = fs.readFileSync(ENEMY_HITBOXES_PATH, 'utf8');
const origEnemySrc = enemySrc;
enemySrc = replaceBlock(
  enemySrc,
  /export const ENEMY_HITBOXES = Object\.freeze\(\{[\s\S]*?\n\}\);/,
  formatEnemyHitboxesBlock(enemyProfiles),
  'ENEMY_HITBOXES'
);

const geoSrc = fs.readFileSync(GEOMETRY_PATH, 'utf8');
const nextGeoSrc = replaceBlock(
  geoSrc,
  /export const SHIP_HITBOX = Object\.freeze\(\{[\s\S]*?\}\);/,
  formatBroadBlock(arwingBroad),
  'SHIP_HITBOX'
);

if (CHECK_ONLY) {
  const { SHIP_HITBOX_PARTS: liveShip, BOSS_AUTO_HITBOXES: liveBosses } =
    await import('../src/physics/entityHitboxes.js');
  const { ENEMY_HITBOXES: liveEnemies } = await import('../src/physics/enemyHitboxes.js');
  const { SCENERY_HITBOX_PROFILES: liveScenery, SCENERY_BROADPHASE: liveSceneryBroad } =
    await import('../src/physics/sceneryHitboxSpecs.js');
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
if (scenerySrc !== origScenerySrc) fs.writeFileSync(SCENERY_HITBOXES_PATH, scenerySrc, 'utf8');
if (enemySrc !== origEnemySrc) fs.writeFileSync(ENEMY_HITBOXES_PATH, enemySrc, 'utf8');
if (nextGeoSrc !== geoSrc) fs.writeFileSync(GEOMETRY_PATH, nextGeoSrc, 'utf8');
console.log(
  `[hitboxes:sync] Synced ${arwingParts.length} Arwing + ${Object.keys(enemyProfiles).length} enemy + ${Object.keys(sceneryRes.profiles).length} scenery + ${Object.keys(bossProfiles).length} boss multi-OBB profiles in ${elapsedMs} ms.`
);
