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
import { fitMultiObbFromTriangles } from '../src/core/obbFitter.js';
import { applyEntityGlbOverride, collectEntityMeshTargets } from '../src/entities/meshOverrideLoader.js';
import { GLTFLoader } from '../vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { exportStudioHitboxSpecs } from './export_studio_hitboxes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTITY_HITBOXES_PATH = path.join(ROOT, 'src/physics/entityHitboxes.js');
const ENEMY_HITBOXES_PATH = path.join(ROOT, 'src/physics/enemyHitboxes.js');
const SCENERY_HITBOXES_PATH = path.join(ROOT, 'src/physics/sceneryHitboxSpecs.js');
const GEOMETRY_PATH = path.join(ROOT, 'src/physics/geometry.js');
const STUDIO_MANIFEST_PATH = path.join(ROOT, 'assets/studio/meshes/manifest.json');
const CHECK_ONLY = process.argv.includes('--check');
const USE_STUDIO_OVERRIDES =
  process.argv.includes('--studio-overrides') ||
  (() => {
    if (!fs.existsSync(STUDIO_MANIFEST_PATH)) return false;
    try {
      const m = JSON.parse(fs.readFileSync(STUDIO_MANIFEST_PATH, 'utf8'));
      return Array.isArray(m?.overrides) && m.overrides.length > 0;
    } catch {
      return false;
    }
  })();
const OBB_REPORT_IDX = process.argv.indexOf('--obb-report');
const OBB_REPORT_PATH =
  OBB_REPORT_IDX >= 0 && process.argv[OBB_REPORT_IDX + 1] ? path.resolve(process.argv[OBB_REPORT_IDX + 1]) : null;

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

const STUDIO_SCENERY_KEY_MAP = {
  oilrig: 'oilrig',
  radar_bastion: 'bastion',
  sea_stack: 'seastack',
  canyon_cliff: 'canyoncliff',
  canyon_butte: 'butte_short',
  canyon_bridge: 'bridge',
  canyon_boulder: 'boulder',
  jungle_bank: 'junglebank',
  jungle_islet: 'islet',
  jungle_carbet: 'carbet',
  jungle_raft: 'raft',
  jungle_snags: 'snag',
  jungle_arch: 'junglearch',
  waterfall: 'waterfall',
};

const STUDIO_ENEMY_KEY_MAP = {
  xfoil: 'xfoil',
  frigate: 'frigate',
  skimmer: 'skimmer',
  crawler: 'crawler',
  interceptor: 'interceptor',
  gunship: 'gunship',
  wasp: 'toucan',
  piranha: 'macaw',
  cayman: 'caiman',
};

async function loadStudioGlbMap() {
  /** @type {Map<string, THREE.Object3D>} */
  const map = new Map();
  if (!USE_STUDIO_OVERRIDES || !fs.existsSync(STUDIO_MANIFEST_PATH)) return map;
  const manifest = JSON.parse(fs.readFileSync(STUDIO_MANIFEST_PATH, 'utf8'));
  const loader = new GLTFLoader();
  for (const ov of manifest?.overrides || []) {
    const file = path.join(path.dirname(STUDIO_MANIFEST_PATH), ov.file || '');
    if (!fs.existsSync(file)) continue;
    const buf = fs.readFileSync(file);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const gltf = await new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject));
    map.set(ov.entityId, gltf.scene);
  }
  return map;
}

function loadObbReportMap() {
  /** @type {Map<string, any[]>} */
  const map = new Map();
  if (!OBB_REPORT_PATH || !fs.existsSync(OBB_REPORT_PATH)) return map;
  const rep = JSON.parse(fs.readFileSync(OBB_REPORT_PATH, 'utf8'));
  for (const ent of rep?.entities || []) {
    if (ent?.entityId && Array.isArray(ent.obbParts) && ent.obbParts.length > 0) {
      map.set(ent.entityId, ent.obbParts);
    }
  }
  return map;
}

async function computeAllBossAutoHitboxes(glbMap) {
  const dummyMat = new THREE.MeshStandardMaterial();
  const mats = new Proxy({}, { get: () => dummyMat });
  const ib = createIronBastionBoss(mats);
  const cg = createCanyonGoliathBoss(mats);
  const ab = createAmazonBoaBoss(mats);
  if (glbMap.has('iron_bastion')) {
    applyEntityGlbOverride(collectEntityMeshTargets({ boss: ib }, 'iron_bastion'), glbMap.get('iron_bastion'));
  }
  if (glbMap.has('canyon_goliath')) {
    applyEntityGlbOverride(
      collectEntityMeshTargets({ canyonBoss: cg }, 'canyon_goliath'),
      glbMap.get('canyon_goliath')
    );
  }
  if (glbMap.has('mecha_boa')) {
    applyEntityGlbOverride(collectEntityMeshTargets({ boaBoss: ab }, 'mecha_boa'), glbMap.get('mecha_boa'));
  }
  return {
    ironBastion: attachBossAutoHitboxes(ib),
    canyonGoliath: attachBossAutoHitboxes(cg),
    amazonBoa: attachBossAutoHitboxes(ab),
  };
}

function replaceBlock(src, regex, replacement, label) {
  if (!regex.test(src)) throw new Error(`Failed to locate ${label}`);
  return src.replace(regex, replacement);
}

const t0 = performance.now();
const studioGlbMap = await loadStudioGlbMap();
const obbReportMap = loadObbReportMap();
const rig = createArwingRig();
if (studioGlbMap.has('arwing_mk4')) {
  applyEntityGlbOverride(collectEntityMeshTargets({ arwing: rig }, 'arwing_mk4'), studioGlbMap.get('arwing_mk4'));
}
const arwingParts = computeArwingHitboxParts(rig, 0.68);
const arwingBroad = computeBroadphaseFromParts(arwingParts);
const enemyProfiles = computeAllEnemyHitboxProfiles();
const sceneryRes = computeAllSceneryHitboxProfiles();
function extractSceneTriangles(root) {
  const tris = [];
  const v = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const m = /** @type {any} */ (o);
    if (!m.isMesh || !m.geometry?.attributes?.position) return;
    const pos = m.geometry.attributes.position;
    const idx = m.geometry.index;
    const count = idx ? idx.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const tri = [];
      for (let k = 0; k < 3; k++) {
        const vi = idx ? idx.getX(i + k) : i + k;
        v.fromBufferAttribute(pos, vi).applyMatrix4(m.matrixWorld);
        tri.push([v.x, v.y, v.z]);
      }
      tris.push(tri);
    }
  });
  return tris;
}

function fitStudioParts(scene, entityId, isScenery) {
  return fitMultiObbFromTriangles(extractSceneTriangles(scene), {
    maxBoxes: 8,
    fitYaw: !isScenery,
  }).map((b, i) => ({
    id: `${entityId}_obb_${i}`,
    cx: +Number(b.cx ?? 0).toFixed(3),
    cy: +Number(b.cy ?? 0).toFixed(3),
    cz: +Number(b.cz ?? 0).toFixed(3),
    hx: +Number(b.hx ?? 0.5).toFixed(3),
    hy: +Number(b.hy ?? 0.5).toFixed(3),
    hz: +Number(b.hz ?? 0.5).toFixed(3),
    rx: isScenery ? 0 : +Number(b.rx ?? 0).toFixed(4),
    ry: isScenery ? 0 : +Number(b.ry ?? 0).toFixed(4),
    rz: isScenery ? 0 : +Number(b.rz ?? 0).toFixed(4),
  }));
}

function matchExistingEnemyPartMeta(box, existingParts, fallbackIdx, enKey) {
  if (!Array.isArray(existingParts) || existingParts.length === 0) {
    return { id: box.id || `${enKey}_${fallbackIdx}`, role: fallbackIdx === 0 ? 'body' : 'armor' };
  }
  let best = existingParts[Math.min(fallbackIdx, existingParts.length - 1)];
  let bestD2 = Infinity;
  for (const p of existingParts) {
    const dx = (p.cx || 0) - (box.cx || 0);
    const dy = (p.cy || 0) - (box.cy || 0);
    const dz = (p.cz || 0) - (box.cz || 0);
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = p;
    }
  }
  const meta = { id: best.id || box.id || `${enKey}_${fallbackIdx}`, role: best.role || 'armor' };
  for (const key of ['weakpoint', 'limb', 'detachBit', 'spiderLeg', 'wingSide']) {
    if (best[key] !== undefined) meta[key] = best[key];
  }
  return meta;
}

for (const [studioId, glbScene] of studioGlbMap.entries()) {
  const scKey = STUDIO_SCENERY_KEY_MAP[studioId];
  const enKey = STUDIO_ENEMY_KEY_MAP[studioId];
  const parts = obbReportMap.get(studioId) || fitStudioParts(glbScene, studioId, Boolean(scKey));
  if (!parts || parts.length === 0) continue;
  if (scKey && sceneryRes.profiles[scKey]) {
    const template = sceneryRes.profiles[scKey][0] || { dmg: 24, obsClass: 'heavy_structure' };
    sceneryRes.profiles[scKey] = parts.map((b) => ({
      cx: b.cx,
      cy: b.cy,
      cz: b.cz,
      hx: b.hx,
      hy: b.hy,
      hz: b.hz,
      dmg: template.dmg,
      obsClass: template.obsClass,
    }));
    const maxX = Math.max(...parts.map((b) => Math.abs(b.cx) + b.hx));
    const maxZ = Math.max(...parts.map((b) => Math.abs(b.cz) + b.hz));
    sceneryRes.broadphase[scKey] = { rx: +maxX.toFixed(2), rz: +maxZ.toFixed(2) };
  }
  if (enKey && enemyProfiles[enKey]) {
    const prevParts = enemyProfiles[enKey].parts || [];
    const broadR = Math.max(...parts.map((b) => Math.hypot(b.cx, b.cy, b.cz) + Math.hypot(b.hx, b.hy, b.hz)));
    enemyProfiles[enKey] = {
      broadRadius: +(broadR + 0.25).toFixed(2),
      parts: parts.map((b, i) => ({
        ...matchExistingEnemyPartMeta(b, prevParts, i, enKey),
        cx: b.cx,
        cy: b.cy,
        cz: b.cz,
        hx: b.hx,
        hy: b.hy,
        hz: b.hz,
        rx: b.rx || 0,
        ry: b.ry || 0,
        rz: b.rz || 0,
      })),
    };
  }
}
const bossProfiles = await computeAllBossAutoHitboxes(studioGlbMap);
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
exportStudioHitboxSpecs();
console.log(
  `[hitboxes:sync] Synced ${arwingParts.length} Arwing + ${Object.keys(enemyProfiles).length} enemy + ${Object.keys(sceneryRes.profiles).length} scenery + ${Object.keys(bossProfiles).length} boss multi-OBB profiles (+ Studio OBB specs) in ${elapsedMs} ms.`
);
