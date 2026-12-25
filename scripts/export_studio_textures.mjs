#!/usr/bin/env node
// @ts-check
/**
 * Syncs external PBR & Baked AO textures for Iron Bastion Blender 5.3.0 Studio:
 *  - Decodes lossless `.ibtx` procedural packs (`w1-256.ibtx`, `w2-256.ibtx`) into `.cache/studio/textures/proc/*.webp`
 *  - Resolves versioned photogrammetry (`assets/textures/*.webp`) & Baked AO R8 (`assets/ao/*.webp`)
 *  - Writes `.cache/studio/textures/manifest.json` consumed by `scripts/blender/seed_blend_scenes.py`
 * Zero bytes packed into Git `.blend` files; `.cache/studio/` is gitignored.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AO_ATLAS_LAYOUT, AO_ENTITY_LAYOUT } from '../src/core/aoAtlasLayout.js';
import { ARWING_FINISHES, ARWING_LIVERIES } from '../src/core/arwingLiveries.js';
import { FACTION_ENERGY } from '../src/graphics/palette.js';
import { PROC_TEX_SPECS, decodeIbtxPack } from '../src/graphics/proceduralTextureSpecs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, '.cache/studio/textures');

/** Maps Studio entity IDs (`STUDIO_ENTITY_SPECS`) to Baked AO entity IDs (`AO_ENTITY_LAYOUT`). */
export const STUDIO_TO_AO_ENTITY = Object.freeze({
  arwing_mk4: 'arwing_mk4',
  xfoil: 's1_enemy_xfoil',
  skimmer: 's1_enemy_skimmer',
  frigate: 's1_enemy_frigate',
  crawler: 's2_enemy_crawler',
  gunship: 's2_enemy_gunship',
  interceptor: 's2_enemy_interceptor',
  wasp: 's3_enemy_toucan',
  piranha: 's3_enemy_macaw',
  cayman: 's3_enemy_caiman',
  iron_bastion: 's1_boss_iron_bastion',
  canyon_goliath: 's2_boss_canyon_goliath',
  mecha_boa: 's3_boss_amazon_boa',
  radar_bastion: 's1_radar_bastion',
  oilrig: 's1_oil_rig',
  sea_stack: 's1_sea_stacks',
  canyon_cliff: 's2_canyon_cliff',
  canyon_butte: 's2_desert_butte',
  canyon_bridge: 's2_canyon_bridge',
  canyon_boulder: 's2_river_boulder',
  jungle_bank: 's3_jungle_bank',
  jungle_islet: 's3_jungle_islet',
  jungle_arch: 's3_jungle_arch',
  waterfall: 's3_waterfall_plateau',
  jungle_carbet: 's3_riverside_carbet',
  jungle_snags: 's3_flooded_snags',
  jungle_raft: 's3_river_raft',
});

function pickFirstExisting(repoRoot, candidates) {
  for (const rel of candidates) {
    if (fs.existsSync(path.join(repoRoot, rel))) return rel;
  }
  return null;
}

function decodeProceduralPacks(repoRoot, outDir) {
  const procOut = path.join(outDir, 'proc');
  fs.mkdirSync(procOut, { recursive: true });
  const specByKey = new Map(PROC_TEX_SPECS.map((s) => [s.key, s]));
  /** @type {Record<string, any>} */
  const procEntries = {};
  let decodedCount = 0;

  for (const wave of [1, 2]) {
    const ibtxPath = path.join(repoRoot, 'assets/textures/proc', `w${wave}-256.ibtx`);
    if (!fs.existsSync(ibtxPath)) {
      throw new Error(`Missing procedural pack: ${ibtxPath} (run \`task tex:bake\`)`);
    }
    const raw = fs.readFileSync(ibtxPath);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const slices = decodeIbtxPack(ab);
    if (!slices || slices.size === 0) {
      throw new Error(`Failed to decode IBTX pack: ${ibtxPath}`);
    }
    for (const [key, bytes] of slices.entries()) {
      const filePath = path.join(procOut, `${key}.webp`);
      fs.writeFileSync(filePath, bytes);
      const spec = specByKey.get(key);
      procEntries[key] = {
        relPath: path.relative(repoRoot, filePath).replaceAll('\\', '/'),
        bytes: bytes.byteLength,
        srgb: Boolean(spec?.srgb),
        flipY: Boolean(spec?.flipY),
        repeat: spec?.repeat ?? 1,
        wave,
      };
      decodedCount += 1;
    }
  }
  return { procEntries, decodedCount };
}

function collectPhotogrammetryPacks(repoRoot) {
  const pbrManifestPath = path.join(repoRoot, 'assets/textures/pbr-manifest.json');
  /** @type {Record<string, any>} */
  const packs = {};
  if (fs.existsSync(pbrManifestPath)) {
    const data = JSON.parse(fs.readFileSync(pbrManifestPath, 'utf8'));
    for (const p of data.packs || []) {
      const prefix = p.prefix;
      if (!prefix) continue;
      packs[prefix] = {
        albedo: pickFirstExisting(repoRoot, [
          `assets/textures/${prefix}_albedo.webp`,
          `assets/textures/${prefix}_albedo-lite.webp`,
        ]),
        normal: pickFirstExisting(repoRoot, [
          `assets/textures/${prefix}_normal.webp`,
          `assets/textures/${prefix}_normal-lite.webp`,
        ]),
        ormh: pickFirstExisting(repoRoot, [
          `assets/textures/${prefix}_ormh.webp`,
          `assets/textures/${prefix}_ormh-lite.webp`,
        ]),
        sector: p.sector ?? 0,
      };
    }
  }
  for (const extra of ['arwing_frame', 'arwing_slate', 'gring_gold', 'gring_silver']) {
    if (packs[extra]) continue;
    const albedo = pickFirstExisting(repoRoot, [
      `assets/textures/${extra}_albedo.webp`,
      `assets/textures/${extra}_albedo-lite.webp`,
    ]);
    const normal = pickFirstExisting(repoRoot, [
      `assets/textures/${extra}_normal.webp`,
      `assets/textures/${extra}_normal-lite.webp`,
    ]);
    const ormh = pickFirstExisting(repoRoot, [
      `assets/textures/${extra}_ormh.webp`,
      `assets/textures/${extra}_ormh-lite.webp`,
    ]);
    if (albedo || normal || ormh) packs[extra] = { albedo, normal, ormh, sector: 0 };
  }
  return packs;
}

function collectAoAtlases(repoRoot) {
  /** @type {Record<string, any>} */
  const atlases = {};
  for (const a of AO_ATLAS_LAYOUT) {
    const rel = `assets/ao/${a.atlasId}.webp`;
    if (fs.existsSync(path.join(repoRoot, rel))) {
      atlases[a.atlasId] = { relPath: rel, size: a.size, sector: a.sector };
    }
  }
  /** @type {Record<string, any>} */
  const entityAo = {};
  for (const [studioId, aoId] of Object.entries(STUDIO_TO_AO_ENTITY)) {
    const spec = AO_ENTITY_LAYOUT[aoId];
    if (!spec || !atlases[spec.atlasId]) continue;
    entityAo[studioId] = {
      aoEntityId: aoId,
      atlasId: spec.atlasId,
      relPath: atlases[spec.atlasId].relPath,
      subRect: Array.from(spec.subRect),
    };
  }
  return { atlases, entityAo };
}

/**
 * Decodes procedural IBTX packs and generates `.cache/studio/textures/manifest.json`.
 * @param {{ repoRoot?: string, outDir?: string }} [opts]
 */
export function syncStudioTextures({ repoRoot = REPO_ROOT, outDir = DEFAULT_OUT_DIR } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const { procEntries, decodedCount } = decodeProceduralPacks(repoRoot, outDir);
  const pbrPacks = collectPhotogrammetryPacks(repoRoot);
  const { atlases, entityAo } = collectAoAtlases(repoRoot);

  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    proc: procEntries,
    pbrPacks,
    aoAtlases: atlases,
    entityAo,
    liveries: ARWING_LIVERIES,
    finishes: ARWING_FINISHES,
    factionEnergy: FACTION_ENERGY,
  };
  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return {
    manifestPath,
    decodedCount,
    pbrPackCount: Object.keys(pbrPacks).length,
    aoAtlasCount: Object.keys(atlases).length,
    entityAoCount: Object.keys(entityAo).length,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const outIdx = process.argv.indexOf('--out-dir');
  const outDir =
    outIdx >= 0 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]) : DEFAULT_OUT_DIR;
  const res = syncStudioTextures({ repoRoot: REPO_ROOT, outDir });
  console.log(
    `[studio-textures] synced ${res.decodedCount} IBTX proc maps, ${res.pbrPackCount} PBR packs, ${res.aoAtlasCount} AO atlases (${res.entityAoCount} entities) -> ${path.relative(REPO_ROOT, res.manifestPath)}`
  );
}
