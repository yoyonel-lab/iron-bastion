#!/usr/bin/env node
/**
 * CI Boot Performance & Bundle Regression Gate (static + `dist/manifest.json`).
 *
 * Enforces:
 *  1. `index.html` `<link rel="modulepreload">` is 100% synced with `src/main.js` static imports.
 *  2. Heavy offline hitbox fitters (`obbFitter.js`, `arwingHitboxes.js`, `bossHitboxes.js`) never re-enter
 *     the runtime boot module graph.
 *  3. Google Fonts stylesheet in `index.html` is non-render-blocking (only inside `<noscript>` or injected).
 *  4. Production bundle (`dist/manifest.json`) stays within chunk size ceilings and keeps all lazy
 *     debug/replay/BGM chunks strictly `isDynamicEntry: true`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectStaticBootModules, extractExistingPreloads } from './sync_modulepreload.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const BOOT_BUDGETS = Object.freeze({
  mainChunkMaxKB: 952,
  vendorThreeMaxKB: 640,
  soundEngineMaxKB: 115,
  bgmSoundBankBrotliMaxKB: 250,
  bgmMidiBrotliMaxKB: 18,
  aoUv2BinBrotliMaxKB: 176,
  aoBentBinBrotliMaxKB: 172,
  procTexWave1_256MaxKB: 490,
  procTexWave1_128MaxKB: 200,
  studioBlendTotalMaxMB: 12.0,
  studioDistGlbMaxKB: 450,
  totalBrotliMaxKB: 1530,
  aoUv2DecodeMaxMs: 30,
  arwingUnwrapCacheMaxMs: 40,
  arwingUnwrapFallbackMaxMs: 400,
  forbiddenStaticBootModules: Object.freeze([
    // Rolldown emits corridorSpline as a shared lazy chunk (`isDynamicEntry: false`), so boot isolation is enforced here.
    'src/core/corridorSpline.js',
    'src/gameplay/v2RailRuntime.js',
    'src/core/obbFitter.js',
    'src/entities/arwingHitboxes.js',
    'src/entities/bossHitboxes.js',
    'src/graphics/shadowDebugger.js',
    'src/graphics/giInspector.js',
    'src/graphics/st4dDebugOverlay.js',
    'src/graphics/v2RailDebugViz.js',
    'src/graphics/analysisOverlay.js',
    'src/graphics/vramAudit.js',
    'src/ui/replayBar.js',
    'src/core/replayMarkers.js',
    'src/audio/SoundEngine.js',
    'src/app/debugApi.js',
    'src/app/replayCloud.js',
    'src/app/replayRecorder.js',
    'src/app/replaySession.js',
    'src/app/sessionTelemetry.js',
    'src/app/studioLiveBridge.js',
    'src/app/studioWorkbench.js',
    'src/app/ghostChallenge.js',
    'src/gameplay/studioV2RailHotRebuild.js',
    'src/entities/meshOverrideLoader.js',
    'src/entities/prodMeshOverride.js',
    'src/entities/customPropSpawner.js',
    'src/core/levelSchema.js',
    'src/core/v2DemoLevel.js',
    'src/core/biomeSchema.js',
    'src/core/studioBiomePatch.js',
    'src/core/vfxSchema.js',
    'src/core/studioVfxPatch.js',
    'src/app/studioFxSandbox.js',
    'src/core/uiSchema.js',
    'src/ui/studioUiOverlay.js',
    'src/ui/replayHistoryModal.js',
    'src/graphics/shipPreview.js',
    'src/graphics/s4IslandStage.js',
  ]),
  requiredDynamicChunks: Object.freeze([
    'shadowDebugger',
    'giInspector',
    'replayBar',
    'st4dDebugOverlay',
    'analysisOverlay',
    'shadowInspectorPanel',
    'vramAudit',
    'debugClock',
    'giInspectorPanel',
    'revealInspector',
    'debugApi',
    'replayCloud',
    'replayHistoryModal',
    'replayRecorder',
    'replaySession',
    'ghostChallenge',
    'sessionTelemetry',
    'shipPreview',
    'levelSchema',
    'v2DemoLevel',
    'v2RailRuntime',
    'biomeSchema',
  ]),
});

function hasRenderBlockingGoogleFonts(html) {
  const withoutNoscript = html.replace(/<noscript>[\s\S]*?<\/noscript>/gi, '');
  return /<link\b[^>]*rel=["']stylesheet["'][^>]*fonts\.googleapis\.com/i.test(withoutNoscript);
}

function checkStaticBootGraph(failures) {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const expectedModules = collectStaticBootModules('src/main.js');
  const expectedSet = new Set(expectedModules);
  const actualPreloads = extractExistingPreloads(html);
  const actualSet = new Set(actualPreloads);

  const missingPreloads = expectedModules.filter((m) => !actualSet.has(m));
  const extraPreloads = actualPreloads.filter((m) => !expectedSet.has(m));
  if (missingPreloads.length || extraPreloads.length) {
    failures.push(
      `modulepreload drift (missing=${missingPreloads.length}, extra=${extraPreloads.length}) — run \`task boot:preload:sync\``
    );
  }
  for (const mod of BOOT_BUDGETS.forbiddenStaticBootModules) {
    if (expectedSet.has(mod)) failures.push(`forbidden heavy/lazy module statically imported at boot: ${mod}`);
  }
  if (hasRenderBlockingGoogleFonts(html)) {
    failures.push('render-blocking Google Fonts <link rel="stylesheet"> detected outside <noscript>');
  }
  return expectedModules.length;
}

function measureBgmAssetBudgets(failures) {
  const bankBrPath = path.join(ROOT, 'dist/assets/audio/bgm-bank.ibsf.bin.br');
  const bgmDir = path.join(ROOT, 'dist/assets/bgm');
  if (!fs.existsSync(bankBrPath)) {
    failures.push('dist/assets/audio/bgm-bank.ibsf.bin.br missing — run `task build:prod`');
    return { bgmBankBrKB: 0, bgmMidiBrKB: 0 };
  }
  const bgmBankBytes = fs.statSync(bankBrPath).size;
  const bgmBankBrKB = Number((bgmBankBytes / 1024).toFixed(1));
  const midiFiles = fs.existsSync(bgmDir) ? fs.readdirSync(bgmDir).filter((f) => f.endsWith('.mid.br')) : [];
  if (midiFiles.length < 6) {
    failures.push(`dist/assets/bgm/*.mid.br incomplete (${midiFiles.length}/6)`);
  }
  const midiBrBytes = midiFiles.reduce((acc, f) => acc + fs.statSync(path.join(bgmDir, f)).size, 0);
  const bgmMidiBrKB = Number((midiBrBytes / 1024).toFixed(1));
  if (bgmBankBytes > BOOT_BUDGETS.bgmSoundBankBrotliMaxKB * 1024) {
    failures.push(
      `dist bgm-bank.ibsf.bin.br ${bgmBankBrKB} KB > budget ${BOOT_BUDGETS.bgmSoundBankBrotliMaxKB} KB`
    );
  }
  if (midiBrBytes > BOOT_BUDGETS.bgmMidiBrotliMaxKB * 1024) {
    failures.push(`dist bgm/*.mid.br total ${bgmMidiBrKB} KB > budget ${BOOT_BUDGETS.bgmMidiBrotliMaxKB} KB`);
  }
  return { bgmBankBrKB, bgmMidiBrKB };
}

function measureProcTexBudgets(failures) {
  const procDir = path.join(ROOT, 'dist/assets/textures/proc');
  const requiredPacks = ['w1-256.ibtx', 'w1-128.ibtx', 'w2-256.ibtx', 'w2-128.ibtx'];
  const sizesBytes = {};
  for (const name of requiredPacks) {
    const p = path.join(procDir, name);
    if (!fs.existsSync(p)) {
      failures.push(`dist/assets/textures/proc/${name} missing — run \`task tex:bake && task build:prod\``);
      sizesBytes[name] = 0;
    } else {
      sizesBytes[name] = fs.statSync(p).size;
    }
  }
  const procW1KB = Number((sizesBytes['w1-256.ibtx'] / 1024).toFixed(1));
  const procW1LiteKB = Number((sizesBytes['w1-128.ibtx'] / 1024).toFixed(1));
  if (sizesBytes['w1-256.ibtx'] > BOOT_BUDGETS.procTexWave1_256MaxKB * 1024) {
    failures.push(
      `dist proc textures w1-256.ibtx ${procW1KB} KB > budget ${BOOT_BUDGETS.procTexWave1_256MaxKB} KB`
    );
  }
  if (sizesBytes['w1-128.ibtx'] > BOOT_BUDGETS.procTexWave1_128MaxKB * 1024) {
    failures.push(
      `dist proc textures w1-128.ibtx ${procW1LiteKB} KB > budget ${BOOT_BUDGETS.procTexWave1_128MaxKB} KB`
    );
  }
  return procW1KB;
}

function hasPublishedProdMeshOverrides() {
  const p = path.join(ROOT, 'assets/studio/meshes/manifest.json');
  if (!fs.existsSync(p)) return false;
  try {
    const m = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(m?.overrides) && m.overrides.length > 0;
  } catch {
    return false;
  }
}

function hasRegisteredCustomProps() {
  const p = path.join(ROOT, 'assets/studio/entities/custom_props.json');
  if (!fs.existsSync(p)) return false;
  try {
    const m = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(m?.props) && m.props.length > 0;
  } catch {
    return false;
  }
}

function checkDynamicChunks(byName, failures) {
  for (const dynName of BOOT_BUDGETS.requiredDynamicChunks) {
    const chunk = byName.get(dynName);
    if (!chunk || !chunk.isDynamicEntry) {
      failures.push(`lazy chunk '${dynName}' missing or statically merged into main bundle`);
    }
  }
  if (byName.has('studioLiveBridge')) {
    failures.push("dev-only chunk 'studioLiveBridge' leaked into production dist bundle");
  }
  if (byName.has('studioWorkbench')) {
    failures.push("dev-only chunk 'studioWorkbench' leaked into production dist bundle");
  }
  for (const devChunk of [
    'vfxSchema',
    'studioVfxPatch',
    'studioFxSandbox',
    'uiSchema',
    'studioUiOverlay',
    'uiThemeRuntime',
  ]) {
    if (byName.has(devChunk)) {
      failures.push(`dev-only chunk '${devChunk}' leaked into production dist bundle`);
    }
  }
  const distStudioUiDir = path.join(ROOT, 'dist/assets/studio/ui');
  if (fs.existsSync(distStudioUiDir)) {
    failures.push('dev-only assets/studio/ui/*.json leaked into production dist/');
  }
  const prodOverridesActive = hasPublishedProdMeshOverrides();
  const customPropsActive = hasRegisteredCustomProps();
  if (!prodOverridesActive && !customPropsActive && byName.has('meshOverrideLoader')) {
    failures.push(
      "dev-only chunk 'meshOverrideLoader' leaked into production dist bundle (0 published overrides, 0 custom props)"
    );
  }
  if (prodOverridesActive) {
    const pm = byName.get('prodMeshOverride');
    if (!pm || !pm.isDynamicEntry) {
      failures.push("published GLB overrides active but lazy chunk 'prodMeshOverride' missing or not dynamic");
    }
  }
}

function measureStudioAssetBudgets(failures, checkDist) {
  const blendDir = path.join(ROOT, 'assets-src/blender');
  let blendBytes = 0;
  let blendCount = 0;
  if (fs.existsSync(blendDir)) {
    const walk = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.name.endsWith('.blend')) {
          blendCount += 1;
          blendBytes += fs.statSync(full).size;
        } else if (/\.blend\d+$/.test(ent.name)) {
          failures.push(`stale Blender backup file found in assets-src/blender: ${ent.name}`);
        }
      }
    };
    walk(blendDir);
  }
  const studioBlendMB = Number((blendBytes / (1024 * 1024)).toFixed(2));
  if (blendBytes > BOOT_BUDGETS.studioBlendTotalMaxMB * 1024 * 1024) {
    failures.push(
      `assets-src/blender total ${studioBlendMB} MB > budget ${BOOT_BUDGETS.studioBlendTotalMaxMB} MB`
    );
  }
  let distGlbBrBytes = 0;
  if (checkDist && fs.existsSync(path.join(ROOT, 'dist'))) {
    const walkDist = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walkDist(full);
        else if (ent.name.endsWith('.blend')) {
          failures.push(`source .blend leaked into production dist/: ${path.relative(ROOT, full)}`);
        } else if (ent.name.endsWith('.glb.br')) {
          const bytes = fs.statSync(full).size;
          const kb = Number((bytes / 1024).toFixed(1));
          distGlbBrBytes += bytes;
          if (bytes > BOOT_BUDGETS.studioDistGlbMaxKB * 1024) {
            failures.push(
              `dist GLB ${path.relative(ROOT, full)} ${kb} KB > budget ${BOOT_BUDGETS.studioDistGlbMaxKB} KB`
            );
          }
        }
      }
    };
    walkDist(path.join(ROOT, 'dist'));
    if (distGlbBrBytes > BOOT_BUDGETS.studioDistGlbMaxKB * 1024) {
      failures.push(
        `dist cumulative GLB Brotli ${(distGlbBrBytes / 1024).toFixed(1)} KB > budget ${BOOT_BUDGETS.studioDistGlbMaxKB} KB`
      );
    }
  }
  return {
    studioBlendCount: blendCount,
    studioBlendMB,
    distGlbBrKB: Number((distGlbBrBytes / 1024).toFixed(1)),
  };
}

function checkDistManifestBudgets(failures) {
  const manifestPath = path.join(ROOT, 'dist/manifest.json');
  if (!fs.existsSync(manifestPath)) {
    failures.push('dist/manifest.json missing — run `task build:prod` before `task boot:budget`');
    return {};
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const byName = new Map(manifest.chunks.map((c) => [c.name, c]));
  const rawBytes = (c) => (c ? c.bytes : 0);
  const toKB = (bytes) => Number((bytes / 1024).toFixed(1));
  const mainBytes = rawBytes(byName.get('main'));
  const threeBytes = rawBytes(byName.get('vendor-three'));
  const soundBytes = rawBytes(byName.get('SoundEngine'));
  const totalBrBytes = manifest.precompressed?.totalBr || 0;
  const mainKB = toKB(mainBytes);
  const threeKB = toKB(threeBytes);
  const soundKB = toKB(soundBytes);
  const totalBrKB = toKB(totalBrBytes);

  const ceilings = [
    ['dist main chunk', mainBytes, BOOT_BUDGETS.mainChunkMaxKB],
    ['dist vendor-three chunk', threeBytes, BOOT_BUDGETS.vendorThreeMaxKB],
    ['dist SoundEngine chunk', soundBytes, BOOT_BUDGETS.soundEngineMaxKB],
    ['dist total Brotli', totalBrBytes, BOOT_BUDGETS.totalBrotliMaxKB],
  ];
  for (const [label, actualBytes, limitKB] of ceilings) {
    if (actualBytes > limitKB * 1024) {
      failures.push(`${label} ${toKB(actualBytes)} KB > budget ${limitKB} KB`);
    }
  }
  checkDynamicChunks(byName, failures);
  const { bgmBankBrKB, bgmMidiBrKB } = measureBgmAssetBudgets(failures);
  const uv2BrPath = path.join(ROOT, 'dist/assets/ao/uv2.bin.br');
  let aoUv2BrKB = 0;
  if (!fs.existsSync(uv2BrPath)) {
    failures.push('dist/assets/ao/uv2.bin.br missing — run `task build:prod`');
  } else {
    const aoUv2BrBytes = fs.statSync(uv2BrPath).size;
    aoUv2BrKB = toKB(aoUv2BrBytes);
    if (aoUv2BrBytes > BOOT_BUDGETS.aoUv2BinBrotliMaxKB * 1024) {
      failures.push(`dist assets/ao/uv2.bin.br ${aoUv2BrKB} KB > budget ${BOOT_BUDGETS.aoUv2BinBrotliMaxKB} KB`);
    }
  }
  const bentBrPath = path.join(ROOT, 'dist/assets/ao/bent.bin.br');
  let aoBentBrKB = 0;
  if (!fs.existsSync(bentBrPath)) {
    failures.push('dist/assets/ao/bent.bin.br missing — run `task build:prod`');
  } else {
    const aoBentBrBytes = fs.statSync(bentBrPath).size;
    aoBentBrKB = toKB(aoBentBrBytes);
    if (aoBentBrBytes > BOOT_BUDGETS.aoBentBinBrotliMaxKB * 1024) {
      failures.push(
        `dist assets/ao/bent.bin.br ${aoBentBrKB} KB > budget ${BOOT_BUDGETS.aoBentBinBrotliMaxKB} KB`
      );
    }
  }
  const procW1KB = measureProcTexBudgets(failures);
  return {
    mainKB,
    threeKB,
    soundKB,
    bgmBankBrKB,
    bgmMidiBrKB,
    aoUv2BrKB,
    aoBentBrKB,
    procW1KB,
    totalBrKB,
    chunks: manifest.chunks.length,
  };
}

export function auditBootBudgets({ checkDist = true } = {}) {
  const failures = [];
  const staticBootModules = checkStaticBootGraph(failures);
  const studioStats = measureStudioAssetBudgets(failures, checkDist);
  const distStats = checkDist ? checkDistManifestBudgets(failures) : {};
  return { ok: failures.length === 0, failures, summary: { staticBootModules, ...studioStats, ...distStats } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const skipDist = process.argv.includes('--static-only');
  const res = auditBootBudgets({ checkDist: !skipDist });
  if (!res.ok) {
    console.error('[boot:budget] FAIL:');
    for (const f of res.failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  const s = res.summary;
  const distStr = s.mainKB
    ? ` | dist main=${s.mainKB}KB three=${s.threeKB}KB sound=${s.soundKB}KB bgmBankBr=${s.bgmBankBrKB}KB bgmMidiBr=${s.bgmMidiBrKB}KB aoUv2Br=${s.aoUv2BrKB}KB aoBentBr=${s.aoBentBrKB}KB procW1=${s.procW1KB}KB totalBr=${s.totalBrKB}KB (${s.chunks} chunks)`
    : '';
  console.log(`[boot:budget] OK (staticBootModules=${s.staticBootModules}${distStr}).`);
}
