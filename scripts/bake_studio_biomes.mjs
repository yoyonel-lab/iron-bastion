#!/usr/bin/env node
/**
 * Phase 3 (#229) 360° Biome Panorama & GI Asset Baker (`task blender:biomes:bake`).
 * 1. Invokes real Blender 5.3.0 headless (`scripts/blender/bake_biome_pano.py`) to render 360° horizon & cloud PNGs.
 * 2. Encodes WebP assets (`assets/studio/biomes/<key>_{horizon,clouds}.webp`) via host `cwebp`.
 * 3. Updates `<key>.json` panorama URLs, compiles `src/core/biomesBuiltin.js`, and chains `scripts/bake_gi_assets.mjs`.
 * 4. Guarantees `0` lingering Blender Flatpak processes in `finally`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(ROOT, '.cache/studio/bake_pano');
const BIOMES_DIR = path.join(ROOT, 'assets/studio/biomes');

function parseArgs(argv) {
  const opts = { biome: 'ocean', quality: 84, samples: 8, skipGi: false, giCheckOnly: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--biome') opts.biome = argv[++i];
    else if (a.startsWith('--biome=')) opts.biome = a.slice(8);
    else if (a === '--quality') opts.quality = Number(argv[++i]) || 84;
    else if (a === '--samples') opts.samples = Number(argv[++i]) || 8;
    else if (a === '--bake-gi') opts.giCheckOnly = false;
    else if (a === '--skip-gi') opts.skipGi = true;
  }
  return opts;
}

function resolveBlenderCmd() {
  try {
    execFileSync('bash', ['-lc', 'command -v blender'], { stdio: 'ignore' });
    return { cmd: 'blender', prefixArgs: [] };
  } catch {
    return { cmd: 'flatpak', prefixArgs: ['run', 'org.blender.Blender'] };
  }
}

function killBlenderHard() {
  try {
    execFileSync('flatpak', ['kill', 'org.blender.Blender'], { stdio: 'ignore' });
  } catch {}
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!/^[a-z][a-z0-9_-]{1,23}$/.test(opts.biome)) {
    throw new Error(`Invalid biome key: ${opts.biome}`);
  }
  const biomeJsonPath = path.join(BIOMES_DIR, `${opts.biome}.json`);
  if (!fs.existsSync(biomeJsonPath)) {
    throw new Error(`Missing biome JSON: ${biomeJsonPath}`);
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const blender = resolveBlenderCmd();
  const pyScript = path.join(ROOT, 'scripts/blender/bake_biome_pano.py');
  const t0 = performance.now();
  try {
    execFileSync(
      blender.cmd,
      [
        ...blender.prefixArgs,
        '--background',
        '--factory-startup',
        '--python-exit-code',
        '1',
        '--python',
        pyScript,
        '--',
        '--biome',
        opts.biome,
        '--root',
        ROOT,
        '--out-dir',
        CACHE_DIR,
        '--samples',
        String(opts.samples),
      ],
      { cwd: ROOT, stdio: 'inherit' }
    );
  } finally {
    killBlenderHard();
  }

  const horizonPng = path.join(CACHE_DIR, `${opts.biome}_horizon.png`);
  const cloudsPng = path.join(CACHE_DIR, `${opts.biome}_clouds.png`);
  const horizonWebp = path.join(BIOMES_DIR, `${opts.biome}_horizon.webp`);
  const cloudsWebp = path.join(BIOMES_DIR, `${opts.biome}_clouds.webp`);
  for (const [src, dst] of [
    [horizonPng, horizonWebp],
    [cloudsPng, cloudsWebp],
  ]) {
    execFileSync('cwebp', ['-quiet', '-q', String(opts.quality), '-m', '6', src, '-o', dst], { stdio: 'inherit' });
  }

  const doc = JSON.parse(fs.readFileSync(biomeJsonPath, 'utf8'));
  const relHorizon = `assets/studio/biomes/${opts.biome}_horizon.webp`;
  const relClouds = `assets/studio/biomes/${opts.biome}_clouds.webp`;
  doc.sky.horizonPanoUrl = relHorizon;
  doc.backdrop = { ...(doc.backdrop || {}), panoUrl: relHorizon };
  doc.clouds.panoUrl = relClouds;
  fs.writeFileSync(biomeJsonPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');

  execFileSync('node', [path.join(ROOT, 'scripts/compile_studio_biomes.mjs')], { cwd: ROOT, stdio: 'inherit' });
  if (!opts.skipGi) {
    const giArgs = [path.join(ROOT, 'scripts/bake_gi_assets.mjs')];
    if (opts.giCheckOnly) giArgs.push('--check');
    execFileSync('node', giArgs, { cwd: ROOT, stdio: 'inherit' });
  }

  const hKb = (fs.statSync(horizonWebp).size / 1024).toFixed(1);
  const cKb = (fs.statSync(cloudsWebp).size / 1024).toFixed(1);
  console.log(
    `[blender:biomes:bake] Baked '${opts.biome}' in ${((performance.now() - t0) / 1000).toFixed(1)}s -> ${relHorizon} (${hKb} KB), ${relClouds} (${cKb} KB)`
  );
}

main();
