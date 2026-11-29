#!/usr/bin/env node
/**
 * Auto-syncs headless fallback `SHIP_HITBOX_PARTS` (`src/physics/entityHitboxes.js`)
 * and `SHIP_HITBOX` (`src/physics/geometry.js`) directly from the live `createArwingRig()`
 * 3D BufferGeometry using `computeArwingHitboxParts()`.
 *
 * Usage:
 *   node scripts/sync_hitboxes.mjs          # regenerate files
 *   node scripts/sync_hitboxes.mjs --check  # exit 1 if drift detected
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { computeArwingHitboxParts, computeBroadphaseFromParts } from '../src/entities/arwingHitboxes.js';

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

const t0 = performance.now();
const rig = createArwingRig();
const parts = computeArwingHitboxParts(rig, 0.68);
const broad = computeBroadphaseFromParts(parts);
const elapsedMs = (performance.now() - t0).toFixed(1);

const entitySrc = fs.readFileSync(ENTITY_HITBOXES_PATH, 'utf8');
const nextEntitySrc = entitySrc.replace(
  /export const SHIP_HITBOX_PARTS = Object\.freeze\(\[[\s\S]*?\]\);/,
  formatPartsBlock(parts)
);
if (nextEntitySrc === entitySrc && !entitySrc.includes(formatPartsBlock(parts))) {
  throw new Error('Failed to locate SHIP_HITBOX_PARTS block in src/physics/entityHitboxes.js');
}

const geoSrc = fs.readFileSync(GEOMETRY_PATH, 'utf8');
const nextGeoSrc = geoSrc.replace(
  /export const SHIP_HITBOX = Object\.freeze\(\{[\s\S]*?\}\);/,
  formatBroadBlock(broad)
);
if (nextGeoSrc === geoSrc && !geoSrc.includes(formatBroadBlock(broad))) {
  throw new Error('Failed to locate SHIP_HITBOX block in src/physics/geometry.js');
}

const changed = nextEntitySrc !== entitySrc || nextGeoSrc !== geoSrc;
if (CHECK_ONLY) {
  if (changed) {
    console.error('[hitboxes:sync] DRIFT DETECTED — run `task hitboxes:sync` to resync OBBs from ArwingRig.');
    process.exit(1);
  }
  console.log(`[hitboxes:sync] OK (${parts.length} OBBs in sync, ${elapsedMs} ms).`);
  process.exit(0);
}

if (nextEntitySrc !== entitySrc) fs.writeFileSync(ENTITY_HITBOXES_PATH, nextEntitySrc, 'utf8');
if (nextGeoSrc !== geoSrc) fs.writeFileSync(GEOMETRY_PATH, nextGeoSrc, 'utf8');
console.log(
  `[hitboxes:sync] Synced ${parts.length} Arwing multi-OBBs + broadphase (${broad.hx}×${broad.hy}×${broad.hz}) in ${elapsedMs} ms.`
);
