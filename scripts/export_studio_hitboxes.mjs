#!/usr/bin/env node
// @ts-check
/**
 * Exports Iron Bastion physics multi-OBB hitbox tables (`src/physics/*Hitboxes*.js`)
 * into `blender/iron_bastion_studio/hitbox_specs.json` for 1-click `IB_Hitbox_OBB`
 * wireframe visualization inside Blender 5.3.0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOSS_AUTO_HITBOXES, SHIP_HITBOX_PARTS } from '../src/physics/entityHitboxes.js';
import { ENEMY_HITBOXES } from '../src/physics/enemyHitboxes.js';
import { SCENERY_HITBOX_PROFILES } from '../src/physics/sceneryHitboxSpecs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT = path.join(REPO_ROOT, 'blender/iron_bastion_studio/hitbox_specs.json');

const SCENERY_TO_STUDIO = Object.freeze({
  oilrig: 'oilrig',
  bastion: 'radar_bastion',
  seastack: 'sea_stack',
  canyoncliff: 'canyon_cliff',
  butte_short: 'canyon_butte',
  bridge: 'canyon_bridge',
  boulder: 'canyon_boulder',
  junglebank: 'jungle_bank',
  islet: 'jungle_islet',
  carbet: 'jungle_carbet',
  raft: 'jungle_raft',
  snag: 'jungle_snags',
  junglearch: 'jungle_arch',
  waterfall: 'waterfall',
});

const ENEMY_TO_STUDIO = Object.freeze({
  xfoil: 'xfoil',
  frigate: 'frigate',
  skimmer: 'skimmer',
  crawler: 'crawler',
  interceptor: 'interceptor',
  gunship: 'gunship',
  toucan: 'wasp',
  macaw: 'piranha',
  caiman: 'cayman',
});

const BOSS_TO_STUDIO = Object.freeze({
  ironBastion: 'iron_bastion',
  canyonGoliath: 'canyon_goliath',
  amazonBoa: 'mecha_boa',
});

const r3 = (n) => +Number(n || 0).toFixed(4);

function buildBossBoxes(b) {
  const out = [];
  if (b.core) {
    out.push({
      id: 'core',
      role: 'weakpoint',
      center: [r3(b.core.lx), r3(b.core.ly), r3(b.core.lz)],
      half: [r3(b.core.hx), r3(b.core.hy), r3(b.core.hz)],
      rot: [0, 0, r3(b.core.rotZ)],
    });
  }
  for (const [k, role] of [
    ['shieldGens', 'weakpoint'],
    ['barbettes', 'weakpoint'],
  ]) {
    (b[k] || []).forEach((box, idx) => {
      out.push({
        id: `${k}_${idx}`,
        role,
        center: [r3(box.lx), r3(box.ly), r3(box.lz)],
        half: [r3(box.hx), r3(box.hy), r3(box.hz)],
        rot: [0, 0, r3(box.rotZ)],
      });
    });
  }
  for (const a of b.armor || []) {
    out.push({
      id: a.id || a.nodeKey || 'armor',
      role: 'armor',
      center: [r3(a.lx), r3(a.ly), r3(a.lz)],
      half: [r3(a.hx), r3(a.hy), r3(a.hz)],
      rot: [0, 0, r3(a.rotZ)],
    });
  }
  if (b.boaParts) {
    for (const [pk, box] of Object.entries(b.boaParts)) {
      if (!box) continue;
      out.push({
        id: pk,
        role: pk === 'skull' ? 'weakpoint' : 'body',
        center: [r3(box.lx), r3(box.ly), r3(box.lz)],
        half: [r3(box.hx), r3(box.hy), r3(box.hz)],
        rot: [0, 0, r3(box.rotZ)],
      });
    }
  }
  return out;
}

export function exportStudioHitboxSpecs(outPath = DEFAULT_OUT) {
  /** @type {Record<string, any[]>} */
  const entities = {};

  entities.arwing_mk4 = SHIP_HITBOX_PARTS.map((p) => ({
    id: p.id,
    role: p.critical ? 'critical' : 'body',
    group: p.group,
    center: [r3(p.cx), r3(p.cy), r3(p.cz)],
    half: [r3(p.hx), r3(p.hy), r3(p.hz)],
    rot: [r3(p.rx), r3(p.ry), r3(p.rz)],
  }));

  for (const [ek, studioId] of Object.entries(ENEMY_TO_STUDIO)) {
    const prof = ENEMY_HITBOXES[ek];
    if (!prof) continue;
    entities[studioId] = prof.parts.map((p) => ({
      id: p.id,
      role: p.role || 'body',
      center: [r3(p.cx), r3(p.cy), r3(p.cz)],
      half: [r3(p.hx), r3(p.hy), r3(p.hz)],
      rot: [r3(p.rx), r3(p.ry), r3(p.rz)],
    }));
  }

  for (const [sk, studioId] of Object.entries(SCENERY_TO_STUDIO)) {
    const boxes = SCENERY_HITBOX_PROFILES[sk];
    if (!boxes) continue;
    entities[studioId] = boxes.map((b, i) => ({
      id: `${sk}_${i}`,
      role: b.obsClass || 'heavy_structure',
      center: [r3(b.cx), r3(b.cy), r3(b.cz)],
      half: [r3(b.hx), r3(b.hy), r3(b.hz)],
      rot: [0, 0, 0],
    }));
  }

  for (const [bk, studioId] of Object.entries(BOSS_TO_STUDIO)) {
    const b = BOSS_AUTO_HITBOXES[bk];
    if (!b) continue;
    entities[studioId] = buildBossBoxes(b);
  }

  const doc = {
    schemaVersion: 1,
    entityCount: Object.keys(entities).length,
    entities,
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return { outPath, entityCount: doc.entityCount };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const res = exportStudioHitboxSpecs();
  console.log(
    `[studio-hitboxes] exported ${res.entityCount} entity OBB specs -> ${path.relative(REPO_ROOT, res.outPath)}`
  );
}
