// @ts-check
/**
 * SSOT Stage Resource Inventory generator for Phase 1 (#260) warm-up analysis.
 * Reads real file sizes from disk and cross-references `AO_ATLAS_LAYOUT`, `BOOT_PREFETCH_SPEC`,
 * `WATER_SHADOW_SPEC`, `PROC_TEX_SPECS`, photogrammetry packs, dynamic ES modules, and GPU bakes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AO_ATLAS_LAYOUT, BAKED_AO_MIP_LEVELS } from '../../src/core/aoAtlasLayout.js';
import { WATER_SHADOW_SPEC } from '../../src/graphics/waterSoftShadows.js';
import {
  PROC_TEX_BASE_URL,
  PROC_TEX_SIZES,
  buildProcTexPackUrl,
} from '../../src/graphics/proceduralTextureSpecs.js';
import { BOOT_PREFETCH_SPEC } from '../../src/app/bootPrefetch.js';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function statBytes(repoRoot, relPath) {
  try {
    const abs = path.join(repoRoot, relPath);
    return fs.statSync(abs).size;
  } catch {
    return 0;
  }
}

const kb = (bytes) => (bytes > 0 ? Number((bytes / 1024).toFixed(1)) : 0);

function estimateRgbaVramKB(size, mipmaps = true) {
  const base = size * size * 4;
  return Math.round((base * (mipmaps ? 1.3333 : 1)) / 1024);
}

function estimateR8VramKB(w, h, mipLevels = 1) {
  let total = w * h;
  let cw = w;
  let ch = h;
  for (let i = 1; i < mipLevels; i++) {
    cw = Math.max(1, cw >> 1);
    ch = Math.max(1, ch >> 1);
    total += cw * ch;
  }
  return Math.round(total / 1024);
}

function pushBootPrefetchItems(repoRoot, items) {
  const bootFiles = [
    {
      id: 'gi_sectors_bin',
      path: BOOT_PREFETCH_SPEC.giBinUrl,
      origin: '.bin',
      estVramKB: 1536,
      cpuOps: 'fetch + parsePrebakedGiBinary + Data3DTexture pack',
      shaderImpact: 'uGiVolume3d / uGiSliceLut uniforms',
      classification: 'Critique frame 0',
    },
    {
      id: 'ao_uv2_bin',
      path: BOOT_PREFETCH_SPEC.aoUv2BinUrl,
      origin: '.bin',
      estVramKB: 0,
      cpuOps: 'fetch + UV2 Float32/Uint16 geometry attach',
      shaderImpact: 'attribute uv1 (0 new program)',
      classification: 'Critique frame 0',
    },
    {
      id: 'ao_bent_bin',
      path: BOOT_PREFETCH_SPEC.aoBentBinUrl,
      origin: '.bin',
      estVramKB: 0,
      cpuOps: 'fetch + bent-normal buffer bind',
      shaderImpact: '0 new program',
      classification: 'Différable sans pop-in',
    },
    {
      id: 'bgm_level1_mid',
      path: BOOT_PREFETCH_SPEC.phase1MidiUrl,
      origin: '.bin',
      estVramKB: 0,
      cpuOps: 'fetch + MIDI parse',
      shaderImpact: 'none',
      classification: 'Différable sans pop-in',
    },
    {
      id: 'audio_bgm_bank',
      path: 'assets/audio/bgm-bank.ibsf.bin',
      origin: '.bin',
      estVramKB: 0,
      cpuOps: 'fetch + SoundFont decode',
      shaderImpact: 'none',
      classification: 'Différable sans pop-in',
    },
    {
      id: 'campaign_replay_ibr2',
      path: BOOT_PREFETCH_SPEC.campaignReplayUrl,
      origin: '.bin',
      estVramKB: 0,
      cpuOps: 'fetch + IBR2 header decode (attract only)',
      shaderImpact: 'none',
      classification: 'Différable sans pop-in',
    },
  ];
  for (const spec of bootFiles) {
    const bytes = statBytes(repoRoot, spec.path);
    items.push({
      stage: 'Shared/Boot',
      id: spec.id,
      path: spec.path,
      origin: spec.origin,
      diskBytes: bytes,
      diskKB: kb(bytes),
      diskLiteBytes: null,
      diskLiteKB: null,
      estVramKB: spec.estVramKB,
      cpuOps: spec.cpuOps,
      shaderImpact: spec.shaderImpact,
      classification: spec.classification,
    });
  }

  const cloudFull = statBytes(repoRoot, BOOT_PREFETCH_SPEC.cloudPanoUrl);
  const cloudLite = statBytes(repoRoot, BOOT_PREFETCH_SPEC.cloudPanoLiteUrl);
  items.push({
    stage: 'Shared/Boot',
    id: 'sky_clouds_pano',
    path: BOOT_PREFETCH_SPEC.cloudPanoUrl,
    origin: 'HTTP WebP',
    diskBytes: cloudFull,
    diskKB: kb(cloudFull),
    diskLiteBytes: cloudLite,
    diskLiteKB: kb(cloudLite),
    estVramKB: 4096,
    cpuOps: 'Image decode + texImage2D',
    shaderImpact: 'uCloudPano uniform',
    classification: 'Critique frame 0',
  });

  for (const wave of [1, 2]) {
    const fullSize = PROC_TEX_SIZES[0];
    const liteSize = PROC_TEX_SIZES[PROC_TEX_SIZES.length - 1];
    const fullUrl = buildProcTexPackUrl(wave, fullSize, PROC_TEX_BASE_URL);
    const liteUrl = buildProcTexPackUrl(wave, liteSize, PROC_TEX_BASE_URL);
    const fullBytes = statBytes(repoRoot, fullUrl);
    const liteBytes = statBytes(repoRoot, liteUrl);
    const texCount = wave === 1 ? 16 : 8;
    items.push({
      stage: wave === 1 ? 'Shared/Boot' : 'S3',
      id: `proc_tex_wave${wave}`,
      path: fullUrl,
      origin: '.ibtx',
      diskBytes: fullBytes,
      diskKB: kb(fullBytes),
      diskLiteBytes: liteBytes,
      diskLiteKB: kb(liteBytes),
      estVramKB: texCount * estimateRgbaVramKB(fullSize, true),
      cpuOps: 'decodeIbtxPack + createImageBitmap + extractHeightR8',
      shaderImpact: wave === 1 ? 'initial PBR bind' : 'rebindSector3MaterialTextures',
      classification: wave === 1 ? 'Critique frame 0' : 'Différable sans pop-in',
    });
  }
}

function pushAoAtlasItems(repoRoot, items) {
  for (const atlas of AO_ATLAS_LAYOUT) {
    const rel = `assets/ao/${atlas.atlasId}.webp`;
    const bytes = statBytes(repoRoot, rel);
    const stage = atlas.sector === 0 ? 'Shared/Boot' : `S${atlas.sector}`;
    items.push({
      stage,
      id: `ao_${atlas.id}`,
      path: rel,
      origin: 'HTTP WebP',
      diskBytes: bytes,
      diskKB: kb(bytes),
      diskLiteBytes: null,
      diskLiteKB: null,
      estVramKB: estimateR8VramKB(atlas.size, atlas.size, atlas.mipmaps ? BAKED_AO_MIP_LEVELS : 1),
      cpuOps: 'WebP decode + extractRedR8 + mipgen',
      shaderImpact: 'aoMap bind (mat.needsUpdate if newly enabled)',
      classification: atlas.sector === 0 ? 'Critique frame 0' : 'Différable sans pop-in',
    });
  }
}

function pushWaterShadowItems(repoRoot, items) {
  for (const sector of [1, 2, 3]) {
    for (const phase of [1, 2]) {
      const rel = `${WATER_SHADOW_SPEC.assetDir}s${sector}_p${phase}_water_shadow.webp`;
      const bytes = statBytes(repoRoot, rel);
      items.push({
        stage: `S${sector}`,
        id: `water_shadow_s${sector}_p${phase}`,
        path: rel,
        origin: 'HTTP WebP',
        diskBytes: bytes,
        diskKB: kb(bytes),
        diskLiteBytes: null,
        diskLiteKB: null,
        estVramKB: estimateR8VramKB(WATER_SHADOW_SPEC.width, WATER_SHADOW_SPEC.height, 4),
        cpuOps: 'WebP decode + extractRedR8 + 4-mip pyramid',
        shaderImpact: 'uWaterShadowMap swap (0 new program)',
        classification: phase === 1 ? 'Critique frame 0' : 'Différable sans pop-in',
      });
    }
  }
}

function readJsonSafe(repoRoot, relPath) {
  try {
    return JSON.parse(fs.readFileSync(path.join(repoRoot, relPath), 'utf8'));
  } catch {
    return null;
  }
}

const EXTRA_PHOTO_SPECS = Object.freeze([
  { stage: 'Shared/Boot', id: 'photo_arwing_pbr', prefixes: ['arwing_frame_', 'arwing_slate_'], hi: 512 },
  { stage: 'Shared/Boot', id: 'photo_gring_pbr', prefixes: ['gring_gold_', 'gring_silver_'], hi: 512 },
  { stage: 'S3', id: 'photo_foliage_s3', prefixes: ['foliage_s3_'], hi: 1024 },
  { stage: 'S3', id: 'photo_parallax_s3', prefixes: ['parallax_s3_'], hi: 1024 },
  { stage: 'S3', id: 'photo_waterfall_s3', prefixes: ['waterfall_s3_', 'gorge_s3_'], hi: 1024 },
]);

function readDirSafe(dirPath) {
  try {
    return fs.readdirSync(dirPath);
  } catch {
    return [];
  }
}

function sumExtraPhotoBytes(repoRoot, dirFiles, seenFiles, prefixes) {
  let fullBytes = 0;
  let liteBytes = 0;
  for (const f of dirFiles) {
    if (!f.endsWith('.webp') || seenFiles.has(f) || !prefixes.some((p) => f.startsWith(p))) continue;
    const sz = statBytes(repoRoot, `assets/textures/${f}`);
    if (f.includes('-lite.')) liteBytes += sz;
    else fullBytes += sz;
  }
  return { fullBytes, liteBytes };
}

function pushExtraPhotoItems(repoRoot, seenFiles, items) {
  const dirFiles = readDirSafe(path.join(repoRoot, 'assets/textures'));
  for (const ex of EXTRA_PHOTO_SPECS) {
    const { fullBytes, liteBytes } = sumExtraPhotoBytes(repoRoot, dirFiles, seenFiles, ex.prefixes);
    if (fullBytes === 0 && liteBytes === 0) continue;
    items.push({
      stage: ex.stage,
      id: ex.id,
      path: `assets/textures/${ex.prefixes[0]}*.webp`,
      origin: 'HTTP WebP',
      diskBytes: fullBytes,
      diskKB: kb(fullBytes),
      diskLiteBytes: liteBytes,
      diskLiteKB: kb(liteBytes),
      estVramKB: estimateRgbaVramKB(ex.hi, true),
      cpuOps: 'WebP decode + GPU upload',
      shaderImpact: ex.stage === 'Shared/Boot' ? 'initial PBR bind' : 'sector swap texture bind',
      classification: ex.stage === 'Shared/Boot' ? 'Critique frame 0' : 'Différable sans pop-in',
    });
  }
}

function pushPhotoPackItems(repoRoot, items) {
  const manifest = readJsonSafe(repoRoot, 'assets/textures/pbr-manifest.json');
  const seenFiles = new Set();
  for (const pack of manifest?.packs || []) {
    let fullBytes = 0;
    let liteBytes = 0;
    for (const f of pack.files || []) {
      seenFiles.add(path.basename(f.path));
      const sz = statBytes(repoRoot, f.path);
      if (f.path.includes('-lite.')) liteBytes += sz;
      else fullBytes += sz;
    }
    const hi = pack.sizes?.hi || 1024;
    items.push({
      stage: `S${pack.sector || 1}`,
      id: `photo_${pack.prefix}`,
      path: `assets/textures/${pack.prefix}_*.webp`,
      origin: 'HTTP WebP',
      diskBytes: fullBytes,
      diskKB: kb(fullBytes),
      diskLiteBytes: liteBytes,
      diskLiteKB: kb(liteBytes),
      estVramKB: estimateRgbaVramKB(hi, true) * 2 + estimateR8VramKB(hi, hi, 4),
      cpuOps: 'WebP decode + extractHeightR8 + GPU upload',
      shaderImpact: 'mat.needsUpdate (albedo/normal/ormh/height bind)',
      classification: 'Différable sans pop-in',
    });
  }
  pushExtraPhotoItems(repoRoot, seenFiles, items);
}

function pushRuntimeModulesAndBakes(repoRoot, items) {
  const virtuals = [
    {
      stage: 'Shared/Boot',
      id: 'pmrem_env_bake',
      origin: 'GPU Bake',
      estVramKB: 1536,
      cpuOps: 'PMREMGenerator.fromScene skyDome',
      shaderImpact: 'scene.environment PMREM',
      classification: 'Critique frame 0',
    },
    {
      stage: 'S2',
      id: 'pmrem_env_bake_s2',
      origin: 'GPU Bake',
      estVramKB: 1536,
      cpuOps: 'PMREMGenerator biome rebake on S2 transition',
      shaderImpact: 'scene.environment swap',
      classification: 'Churn évitable',
    },
    {
      stage: 'S3',
      id: 'pmrem_env_bake_s3',
      origin: 'GPU Bake',
      estVramKB: 1536,
      cpuOps: 'PMREMGenerator biome rebake on S3 transition',
      shaderImpact: 'scene.environment swap',
      classification: 'Churn évitable',
    },
    {
      stage: 'S1',
      id: 'static_shadow_bake_s1',
      origin: 'GPU Bake',
      estVramKB: 4096,
      cpuOps: 'static proxy merge + ortho depth render',
      shaderImpact: 'uStaticShadowMap depth pass',
      classification: 'Critique frame 0',
    },
    {
      stage: 'S2',
      id: 'static_shadow_bake_s2',
      origin: 'GPU Bake',
      estVramKB: 4096,
      cpuOps: 'static proxy merge + ortho depth render',
      shaderImpact: 'uStaticShadowMap depth pass',
      classification: 'Critique frame 0',
    },
    {
      stage: 'S3',
      id: 'static_shadow_bake_s3',
      origin: 'GPU Bake',
      estVramKB: 4096,
      cpuOps: 'static proxy merge + ortho depth render',
      shaderImpact: 'uStaticShadowMap depth pass',
      classification: 'Critique frame 0',
    },
    {
      stage: 'S3',
      id: 'lazy_parallax_curtains',
      origin: 'ES import()',
      path: 'src/graphics/parallaxCurtains.js',
      diskBytes: statBytes(repoRoot, 'src/graphics/parallaxCurtains.js'),
      estVramKB: 128,
      cpuOps: 'dynamic import() + curtain mesh build',
      shaderImpact: 'new WebGLProgram (parallax shader)',
      classification: 'Différable sans pop-in',
    },
    {
      stage: 'S3',
      id: 'lazy_jungle_wildlife',
      origin: 'ES import()',
      path: 'src/graphics/jungleWildlife.js',
      diskBytes: statBytes(repoRoot, 'src/graphics/jungleWildlife.js'),
      estVramKB: 64,
      cpuOps: 'dynamic import() + instanced birds/insects',
      shaderImpact: 'new WebGLProgram (wildlife)',
      classification: 'Différable sans pop-in',
    },
    {
      stage: 'S4+',
      id: 'studio_v2_sectors',
      origin: 'ES import()',
      path: 'assets/studio/levels/sector_04.json',
      diskBytes: statBytes(repoRoot, 'assets/studio/levels/sector_04.json'),
      estVramKB: 0,
      cpuOps: 'lazy v2 level JSON loader',
      shaderImpact: 'reuses S1-S3 material specs',
      classification: 'Différable sans pop-in',
    },
  ];
  for (const v of virtuals) {
    const bytes = v.diskBytes ?? 0;
    items.push({
      stage: v.stage,
      id: v.id,
      path: v.path || '-',
      origin: v.origin,
      diskBytes: bytes,
      diskKB: kb(bytes),
      diskLiteBytes: null,
      diskLiteKB: null,
      estVramKB: v.estVramKB,
      cpuOps: v.cpuOps,
      shaderImpact: v.shaderImpact,
      classification: v.classification,
    });
  }
}

/**
 * Builds the complete SSOT resource inventory across `Shared/Boot`, `S1`, `S2`, `S3`, and `S4+`
 * using live file sizes on disk.
 * @param {string} [repoRoot=DEFAULT_REPO_ROOT]
 */
export function buildStageResourceInventory(repoRoot = DEFAULT_REPO_ROOT) {
  const items = [];
  pushBootPrefetchItems(repoRoot, items);
  pushAoAtlasItems(repoRoot, items);
  pushWaterShadowItems(repoRoot, items);
  pushPhotoPackItems(repoRoot, items);
  pushRuntimeModulesAndBakes(repoRoot, items);

  const byStage = {};
  for (const it of items) {
    const s = (byStage[it.stage] ||= { count: 0, diskBytes: 0, diskLiteBytes: 0, estVramKB: 0 });
    s.count += 1;
    s.diskBytes += it.diskBytes || 0;
    s.diskLiteBytes += it.diskLiteBytes || it.diskBytes || 0;
    s.estVramKB += it.estVramKB || 0;
  }
  const totalsByStage = Object.fromEntries(
    Object.entries(byStage).map(([k, v]) => [
      k,
      {
        count: v.count,
        diskKB: kb(v.diskBytes),
        diskLiteKB: kb(v.diskLiteBytes),
        estVramMB: Number((v.estVramKB / 1024).toFixed(2)),
      },
    ])
  );
  return {
    generatedAtUtc: new Date().toISOString(),
    itemCount: items.length,
    totalsByStage,
    items,
  };
}

/**
 * Renders the SSOT stage resource inventory as concise Markdown tables.
 * @param {ReturnType<typeof buildStageResourceInventory>} inventory
 * @returns {string}
 */
export function formatInventoryMarkdown(inventory) {
  const lines = [
    '# SSOT Stage Resource Inventory',
    '',
    `- **Generated**: ${inventory.generatedAtUtc}`,
    `- **Items**: ${inventory.itemCount}`,
    '',
    '## Totals by Stage',
    '',
    '| Stage | Items | Disk Full (KB) | Disk Lite (KB) | Est. VRAM (MB) |',
    '| :--- | ---: | ---: | ---: | ---: |',
  ];
  for (const [stage, t] of Object.entries(inventory.totalsByStage)) {
    lines.push(`| ${stage} | ${t.count} | ${t.diskKB} | ${t.diskLiteKB} | ${t.estVramMB} |`);
  }
  lines.push(
    '',
    '## Resource Breakdown',
    '',
    '| Stage | ID | Origin | Disk (KB) | Disk Lite (KB) | VRAM (KB) | CPU Ops | Shader Impact | Classification |',
    '| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- | :--- |'
  );
  for (const it of inventory.items) {
    lines.push(
      `| ${it.stage} | \`${it.id}\` | ${it.origin} | ${it.diskKB} | ${it.diskLiteKB ?? '-'} | ${it.estVramKB} | ${it.cpuOps} | ${it.shaderImpact} | ${it.classification} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}
