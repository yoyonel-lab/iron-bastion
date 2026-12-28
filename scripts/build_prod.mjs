#!/usr/bin/env node
/**
 * Production build pipeline for Iron Bastion (o2switch static deploy).
 * - Bundles + tree-shakes + minifies JS via Rolldown (main + bgm + vendor-three + lazy chunks)
 * - Concatenates + minifies CSS into a single content-hashed bundle
 * - Rewrites index.html and bgm.html to use hashed assets (zero importmap / ESM waterfall)
 * - Copies runtime assets (assets/gi, replays/*.ibr2, api, .htaccess)
 * - Generates pre-compressed .br (Brotli q11) & .gz (Gzip 9) siblings for static negotiation
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import {
  compressBuffer,
  contentHash,
  extractBgmInlineModule,
  hardenProdHtaccess,
  isCompressiblePath,
  minifyCss,
  rewriteBgmHtml,
  rewriteIndexHtml,
} from './lib/build_prod_helpers.mjs';
import { generateTokensCss, loadAndValidateStudioUi } from './compile_ui_tokens.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(REPO_ROOT, 'dist');
const VIRTUAL_BGM_ID = '\0virtual:bgm-entry';
const VIRTUAL_STUDIO_NOOP_ID = '\0virtual:studio-bridge-prod-noop';
const VIRTUAL_STUDIO_WORKBENCH_NOOP_ID = '\0virtual:studio-workbench-prod-noop';
const VIRTUAL_STUDIO_UI_OVERLAY_NOOP_ID = '\0virtual:studio-ui-overlay-prod-noop';
const VIRTUAL_PROD_MESH_OVERRIDE_ID = '\0virtual:prod-mesh-override';
const VIRTUAL_CUSTOM_PROP_NOOP_ID = '\0virtual:custom-prop-spawner-noop';

function hasRegisteredCustomProps() {
  const p = path.join(REPO_ROOT, 'assets/studio/entities/custom_props.json');
  if (!fs.existsSync(p)) return false;
  try {
    const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(doc?.props) && doc.props.length > 0;
  } catch {
    return false;
  }
}

function loadStudioMeshManifest() {
  const manifestPath = path.join(REPO_ROOT, 'assets/studio/meshes/manifest.json');
  if (!fs.existsSync(manifestPath)) return { schemaVersion: 1, overrides: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return {
      schemaVersion: parsed?.schemaVersion ?? 1,
      overrides: Array.isArray(parsed?.overrides) ? parsed.overrides : [],
    };
  } catch {
    return { schemaVersion: 1, overrides: [] };
  }
}

function copyDirRecursive(src, dest, filter = null) {
  if (!fs.existsSync(src)) return;
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, ent.name);
    const destPath = path.join(dest, ent.name);
    if (ent.isDirectory()) {
      if (filter && !filter(srcPath, ent.name, true)) continue;
      copyDirRecursive(srcPath, destPath, filter);
    } else if (!filter || filter(srcPath, ent.name, false)) {
      fs.mkdirSync(dest, { recursive: true });
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

const DEBUG_WIRING_NOOPS = Object.freeze({
  './studioLiveBridge.js': VIRTUAL_STUDIO_NOOP_ID,
  './studioWorkbench.js': VIRTUAL_STUDIO_WORKBENCH_NOOP_ID,
  '../ui/studioUiOverlay.js': VIRTUAL_STUDIO_UI_OVERLAY_NOOP_ID,
});

function createPlugins(bgmSource, meshManifest) {
  const hasProdMeshOverrides = Array.isArray(meshManifest?.overrides) && meshManifest.overrides.length > 0;
  const hasCustomProps = hasRegisteredCustomProps();
  return [
    {
      name: 'iron-bastion-resolve',
      resolveId(source, importer) {
        if (source === VIRTUAL_BGM_ID) return VIRTUAL_BGM_ID;
        const normImp = importer ? importer.replaceAll('\\', '/') : '';
        if (normImp.endsWith('/src/app/debugWiring.js') && source in DEBUG_WIRING_NOOPS) {
          return DEBUG_WIRING_NOOPS[source];
        }
        if (source === './entities/prodMeshOverrideEntry.js' && normImp.endsWith('/src/main.js')) {
          return VIRTUAL_PROD_MESH_OVERRIDE_ID;
        }
        if (
          !hasCustomProps &&
          source === '../entities/customPropSpawner.js' &&
          normImp.endsWith('/src/app/sectorEntitiesRegistry.js')
        ) {
          return VIRTUAL_CUSTOM_PROP_NOOP_ID;
        }
        if (source === 'three') return path.join(REPO_ROOT, 'vendor/three/build/three.module.js');
        if (source.startsWith('three/addons/')) {
          return path.join(REPO_ROOT, 'vendor/three/examples/jsm', source.slice('three/addons/'.length));
        }
        if (
          (importer === VIRTUAL_BGM_ID || importer === VIRTUAL_PROD_MESH_OVERRIDE_ID) &&
          source.startsWith('./')
        ) {
          return path.resolve(REPO_ROOT, source);
        }
        return null;
      },
      load(id) {
        if (id === VIRTUAL_BGM_ID) return bgmSource;
        if (id === VIRTUAL_STUDIO_NOOP_ID) return 'export const createStudioLiveBridge = () => null;\n';
        if (id === VIRTUAL_STUDIO_WORKBENCH_NOOP_ID) return 'export const createStudioWorkbench = () => null;\n';
        if (id === VIRTUAL_STUDIO_UI_OVERLAY_NOOP_ID)
          return 'export const createStudioUiOverlay = () => null; export const mountStudioUiOverlayFromUrl = () => Promise.resolve(null);\n';
        if (id === VIRTUAL_CUSTOM_PROP_NOOP_ID) {
          return 'export const spawnCustomPropsForLevel = () => Promise.resolve({ spawnedKinds: [], totalInstances: 0, instancedMeshes: [] });\n';
        }
        if (id === VIRTUAL_PROD_MESH_OVERRIDE_ID) {
          if (!hasProdMeshOverrides) {
            return 'export const applyPublishedMeshOverrides = () => Promise.resolve({ applied: [], skipped: [], totalSwapped: 0 });\n';
          }
          const json = JSON.stringify({ overrides: meshManifest.overrides });
          return `const M = ${json};\nexport async function applyPublishedMeshOverrides(api, opts) {\n  if (!api) return { applied: [], skipped: [], totalSwapped: 0 };\n  const { applyProdMeshOverrides } = await import('./src/entities/prodMeshOverride.js');\n  const sector = typeof opts === 'object' && opts ? (opts.sector ?? null) : null;\n  return applyProdMeshOverrides(api, M, { sector });\n}\n`;
        }
        return null;
      },
    },
  ];
}

async function bundleJs(bgmSource, meshManifest) {
  const bundle = await rolldown({
    input: {
      main: path.join(REPO_ROOT, 'src/main.js'),
      'boot-prefetch': path.join(REPO_ROOT, 'src/app/bootPrefetch.js'),
      bgm: VIRTUAL_BGM_ID,
    },
    plugins: createPlugins(bgmSource, meshManifest),
  });

  const { output } = await bundle.write({
    dir: DIST_DIR,
    format: 'es',
    minify: true,
    entryFileNames: 'assets/[name]-[hash].js',
    chunkFileNames: 'assets/[name]-[hash].js',
    codeSplitting: {
      groups: [
        {
          name: 'vendor-three',
          test: /vendor[\\/]three/,
        },
        {
          name: 'levels-data',
          test: /(?:core[\\/](?:levelsBuiltin|biomesBuiltin|biomeRegistry|waterSurface|sectorCheckpoint|worldSpecs|cameraSpecs|cinematicsBuiltin|cinematicPlayer|gameFsm|sessionFsm|time)|graphics[\\/](?:palette|vramEstimate|analyticalGrid)|gameplay[\\/](?:levelLoader|sectorCheckpointRuntime|cameraDirector|transitionDirector))\.js/,
        },
      ],
    },
  });

  const mainEntry = output.find((c) => c.type === 'chunk' && c.name === 'main');
  const bootPrefetchEntry = output.find((c) => c.type === 'chunk' && c.name === 'boot-prefetch');
  const bgmEntry = output.find((c) => c.type === 'chunk' && c.name === 'bgm');
  if (!mainEntry || !bootPrefetchEntry || !bgmEntry) {
    throw new Error('Missing main, boot-prefetch, or bgm entry chunk in Rolldown output');
  }

  return {
    mainFile: mainEntry.fileName,
    mainPreloads: mainEntry.imports || [],
    bootPrefetchFile: bootPrefetchEntry.fileName,
    bgmFile: bgmEntry.fileName,
    bgmPreloads: bgmEntry.imports || [],
    chunks: output
      .filter((c) => c.type === 'chunk')
      .map((c) => ({
        name: c.name,
        file: c.fileName,
        isEntry: Boolean(c.isEntry),
        isDynamicEntry: Boolean(c.isDynamicEntry),
        bytes: Buffer.byteLength(c.code, 'utf8'),
      })),
  };
}

function buildCssBundle() {
  const uiData = loadAndValidateStudioUi(path.join(REPO_ROOT, 'assets/studio/ui'));
  const compiledTokensCss = generateTokensCss(uiData);
  const restCss = ['styles/components.css', 'styles/main.css']
    .map((rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'))
    .join('\n');
  const combined = `${compiledTokensCss}\n${restCss}`;
  const minified = minifyCss(combined);
  const hash = contentHash(minified);
  const relPath = `assets/app-${hash}.css`;
  fs.mkdirSync(path.join(DIST_DIR, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(DIST_DIR, relPath), minified, 'utf8');
  return { cssFile: relPath, rawBytes: Buffer.byteLength(combined), minBytes: Buffer.byteLength(minified) };
}

function inlineCssImports(filePath, seen = new Set()) {
  const abs = path.resolve(filePath);
  if (seen.has(abs) || !fs.existsSync(abs)) return '';
  seen.add(abs);
  const dir = path.dirname(abs);
  const raw = fs.readFileSync(abs, 'utf8');
  return raw.replace(/@import\s+(?:url\(\s*)?['"]([^'"]+)['"]\s*\)?\s*;/g, (_m, rel) => {
    if (/^(?:https?:)?\/\//.test(rel)) return _m;
    return inlineCssImports(path.join(dir, rel), seen);
  });
}

async function bundleDashboardAssets() {
  const dashEntry = path.join(REPO_ROOT, 'api/assets/dashboard.js');
  const waCssEntry = path.join(REPO_ROOT, 'vendor/webawesome/styles/webawesome.css');
  if (fs.existsSync(dashEntry)) {
    const bundle = await rolldown({ input: dashEntry });
    await bundle.write({
      dir: path.join(DIST_DIR, 'api/assets'),
      format: 'esm',
      minify: true,
      entryFileNames: 'dashboard.js',
      codeSplitting: false,
    });
  }
  if (fs.existsSync(waCssEntry)) {
    const inlined = inlineCssImports(waCssEntry);
    const outCss = path.join(DIST_DIR, 'vendor/webawesome/styles/webawesome.css');
    fs.mkdirSync(path.dirname(outCss), { recursive: true });
    fs.writeFileSync(outCss, minifyCss(inlined), 'utf8');
  }
}

function precompressDist(minBytes = 1024) {
  const files = walkFiles(DIST_DIR);
  let compressedCount = 0;
  let totalRaw = 0;
  let totalGz = 0;
  let totalBr = 0;

  for (const file of files) {
    const rel = path.relative(DIST_DIR, file);
    if (
      (rel.startsWith(`api${path.sep}`) && !rel.startsWith(`api${path.sep}assets${path.sep}`)) ||
      rel === 'manifest.json'
    ) {
      continue;
    }
    if (!isCompressiblePath(file)) continue;
    const buf = fs.readFileSync(file);
    if (buf.length < minBytes) continue;
    const { gz, br } = compressBuffer(buf);
    if (gz.length < buf.length) fs.writeFileSync(`${file}.gz`, gz);
    if (br.length < buf.length) fs.writeFileSync(`${file}.br`, br);
    totalRaw += buf.length;
    totalGz += gz.length;
    totalBr += br.length;
    compressedCount += 1;
  }

  return { compressedCount, totalRaw, totalGz, totalBr };
}

export async function buildProd({ silent = false } = {}) {
  const t0 = performance.now();
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  const indexHtmlRaw = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
  const bgmHtmlRaw = fs.readFileSync(path.join(REPO_ROOT, 'bgm.html'), 'utf8');
  const bgmSource = extractBgmInlineModule(bgmHtmlRaw);
  const meshManifest = loadStudioMeshManifest();

  const js = await bundleJs(bgmSource, meshManifest);
  const css = buildCssBundle();

  const indexOut = rewriteIndexHtml(indexHtmlRaw, {
    mainFile: js.mainFile,
    preloadFiles: [js.mainFile, ...js.mainPreloads],
    cssFile: css.cssFile,
    bootPrefetchFile: js.bootPrefetchFile,
  });
  const bgmOut = rewriteBgmHtml(bgmHtmlRaw, {
    bgmFile: js.bgmFile,
    preloadFiles: js.bgmPreloads,
  });

  fs.writeFileSync(path.join(DIST_DIR, 'index.html'), indexOut, 'utf8');
  fs.writeFileSync(path.join(DIST_DIR, 'bgm.html'), bgmOut, 'utf8');

  copyDirRecursive(path.join(REPO_ROOT, 'assets'), path.join(DIST_DIR, 'assets'), (srcPath, name) => {
    const norm = srcPath.replaceAll('\\', '/');
    // S1-S3 JSON levels & builtin biomes are pre-bundled in JS; ship index.json + dynamic S4+ only.
    if (norm.includes('/assets/studio/levels/') && /^sector_0[123]\.json$/.test(name)) {
      return false;
    }
    if (norm.includes('/assets/studio/biomes/') && /^(?:ocean|canyon|amazon)\.json$/.test(name)) {
      return false;
    }
    if (norm.includes('/assets/studio/vfx/') && name.endsWith('.json')) {
      return false;
    }
    if (norm.includes('/assets/studio/ui/') || norm.endsWith('/assets/studio/ui')) {
      return false;
    }
    if (norm.includes('/assets/studio/cinematics/') || norm.endsWith('/assets/studio/cinematics')) {
      return false;
    }
    // Build/CI-only integrity manifests (zero runtime fetch callers).
    if (
      norm.endsWith('/assets/ao/manifest.json') ||
      norm.endsWith('/assets/textures/proc/manifest.json') ||
      norm.endsWith('/assets/textures/pbr-manifest.json')
    ) {
      return false;
    }
    return true;
  });
  for (const sub of ['assets/studio/levels', 'assets/studio/biomes']) {
    const dir = path.join(DIST_DIR, sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const p = path.join(dir, f);
      fs.writeFileSync(p, JSON.stringify(JSON.parse(fs.readFileSync(p, 'utf8'))), 'utf8');
    }
  }
  copyDirRecursive(path.join(REPO_ROOT, 'replays'), path.join(DIST_DIR, 'replays'), (_p, name) =>
    name.endsWith('.ibr2')
  );
  copyDirRecursive(path.join(REPO_ROOT, 'api'), path.join(DIST_DIR, 'api'));
  await bundleDashboardAssets();
  const prodHtaccess = hardenProdHtaccess(fs.readFileSync(path.join(REPO_ROOT, '.htaccess'), 'utf8'));
  fs.writeFileSync(path.join(DIST_DIR, '.htaccess'), prodHtaccess, 'utf8');

  const precomp = precompressDist();
  const buildMs = Math.round(performance.now() - t0);

  const manifest = {
    builtAt: new Date().toISOString(),
    buildMs,
    entries: {
      index: 'index.html',
      bgm: 'bgm.html',
      mainJs: js.mainFile,
      bootPrefetchJs: js.bootPrefetchFile,
      bgmJs: js.bgmFile,
      mainPreloads: js.mainPreloads,
      css: css.cssFile,
    },
    chunks: js.chunks,
    precompressed: precomp,
  };
  fs.writeFileSync(path.join(DIST_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  if (!silent) {
    const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
    console.log(
      `build:prod ok in ${buildMs}ms | chunks=${js.chunks.length} | main=${js.mainFile} | css=${css.cssFile} (${kb(css.rawBytes)} -> ${kb(css.minBytes)}) | precompressed=${precomp.compressedCount} files (raw=${kb(precomp.totalRaw)}, gz=${kb(precomp.totalGz)}, br=${kb(precomp.totalBr)})`
    );
  }

  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildProd().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
