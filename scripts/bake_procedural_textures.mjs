#!/usr/bin/env node
/**
 * Offline Procedural Texture Pre-Baker (`task tex:bake` / `task tex:bake:check`).
 *
 * Generates 4 single-request IBTX v1 WebP packs (`w1-256.ibtx`, `w1-128.ibtx`, `w2-256.ibtx`, `w2-128.ibtx`)
 * under `assets/textures/proc/` + `manifest.json` with SHA-256 digests and per-texture source fingerprints.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { buildTextures } from '../src/graphics/textures.js';
import {
  PROC_TEX_SIZES,
  PROC_TEX_PIPELINE_VERSION,
  getProcTexSpecsForWave,
  encodeIbtxPack,
  decodeIbtxPack,
} from '../src/graphics/proceduralTextureSpecs.js';

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(REPO_ROOT, 'assets', 'textures', 'proc');
const MANIFEST_PATH = path.join(OUT_DIR, 'manifest.json');
const CHECK_MODE = process.argv.includes('--check');
const WAVES = [1, 2];

function installMockCanvasDom() {
  if (typeof globalThis.document !== 'undefined') return;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        createLinearGradient: () => ({ addColorStop() {} }),
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        stroke() {},
      }),
    }),
  };
}

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function encodeDataTextureToWebp(tex, encoding, tmpDir, stem) {
  const { width, height, data } = tex.image;
  if (!data) throw new Error(`Texture ${stem} has no raw image.data buffer`);
  const png = new PNG({ width, height });
  png.data.set(data);
  const pngPath = path.join(tmpDir, `${stem}.png`);
  const webpPath = path.join(tmpDir, `${stem}.webp`);
  fs.writeFileSync(pngPath, PNG.sync.write(png));
  const args =
    encoding === 'lossless'
      ? ['-quiet', '-lossless', '-exact', '-z', '9', pngPath, '-o', webpPath]
      : ['-quiet', '-q', '92', '-m', '6', pngPath, '-o', webpPath];
  execFileSync('cwebp', args);
  return {
    webpBuf: fs.readFileSync(webpPath),
    rawSha256: sha256Hex(data),
    width,
    height,
  };
}

function generateExpectedPacks() {
  installMockCanvasDom();
  const packs = {};
  for (const size of PROC_TEX_SIZES) {
    const texMap = buildTextures({ size, deferSector3: false });
    for (const wave of WAVES) {
      const packName = `w${wave}-${size}.ibtx`;
      const specs = getProcTexSpecsForWave(wave);
      const items = specs.map((spec) => {
        const tex = texMap[spec.key];
        if (!tex?.image?.data) throw new Error(`Missing DataTexture '${spec.key}' for size=${size}`);
        return {
          key: spec.key,
          encoding: spec.encoding,
          width: tex.image.width,
          height: tex.image.height,
          rawSha256: sha256Hex(tex.image.data),
          tex,
        };
      });
      packs[packName] = { wave, size, items };
    }
  }
  return packs;
}

function checkPackEntry(packName, exp, rec, failures) {
  if (!rec) return failures.push(`missing manifest record: ${packName}`);
  const diskPath = path.join(OUT_DIR, packName);
  if (!fs.existsSync(diskPath)) return failures.push(`missing pack on disk: assets/textures/proc/${packName}`);
  const diskBuf = fs.readFileSync(diskPath);
  if (sha256Hex(diskBuf) !== rec.sha256 || diskBuf.byteLength !== rec.bytes) {
    failures.push(`disk SHA-256 / size mismatch on ${packName}`);
  }
  const decoded = decodeIbtxPack(diskBuf);
  if (!decoded || decoded.size !== exp.items.length) {
    return failures.push(`corrupt or incomplete IBTX pack: ${packName}`);
  }
  for (const item of exp.items) {
    const meta = rec.textures?.[item.key];
    if (!meta || meta.rawSha256 !== item.rawSha256 || meta.encoding !== item.encoding || !decoded.has(item.key)) {
      failures.push(`procedural source drift on ${packName}:${item.key} — re-run \`task tex:bake\``);
    }
  }
  return null;
}

function runCheck() {
  const failures = [];
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error('[tex:bake:check] FAIL: assets/textures/proc/manifest.json missing — run `task tex:bake`');
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  if (manifest.pipelineVersion !== PROC_TEX_PIPELINE_VERSION) {
    failures.push(`pipelineVersion drift (${manifest.pipelineVersion} !== ${PROC_TEX_PIPELINE_VERSION})`);
  }
  const expected = generateExpectedPacks();
  const expectedKeys = Object.keys(expected).sort();
  const manifestKeys = Object.keys(manifest.packs || {}).sort();
  if (expectedKeys.join(',') !== manifestKeys.join(',')) {
    failures.push(`manifest pack set mismatch (expected=${expectedKeys.length}, actual=${manifestKeys.length})`);
  }
  for (const packName of expectedKeys)
    checkPackEntry(packName, expected[packName], manifest.packs?.[packName], failures);
  if (failures.length > 0) {
    console.error(`[tex:bake:check] FAIL (${failures.length} issue(s)):`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(
    `[tex:bake:check] OK (${expectedKeys.length} IBTX packs verified, rawSha256 + disk SHA-256 exact, W1_256=${manifest.summary?.wave1_256KB}KB, W1_128=${manifest.summary?.wave1_128KB}KB).`
  );
}

function runBake() {
  const expected = generateExpectedPacks();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-proc-tex-'));
  const packs = {};
  const waveBytes = { '256:1': 0, '256:2': 0, '128:1': 0, '128:2': 0 };
  try {
    for (const [packName, exp] of Object.entries(expected)) {
      const packedEntries = [];
      const textures = {};
      for (const item of exp.items) {
        const enc = encodeDataTextureToWebp(item.tex, item.encoding, tmpDir, `${exp.size}_${item.key}`);
        packedEntries.push({ key: item.key, bytes: enc.webpBuf });
        textures[item.key] = {
          encoding: item.encoding,
          width: enc.width,
          height: enc.height,
          bytes: enc.webpBuf.byteLength,
          rawSha256: enc.rawSha256,
        };
      }
      const packBuf = encodeIbtxPack(packedEntries);
      fs.writeFileSync(path.join(OUT_DIR, packName), packBuf);
      packs[packName] = {
        wave: exp.wave,
        size: exp.size,
        bytes: packBuf.byteLength,
        sha256: sha256Hex(packBuf),
        textures,
      };
      waveBytes[`${exp.size}:${exp.wave}`] = packBuf.byteLength;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const toKB = (b) => Number((b / 1024).toFixed(1));
  const manifest = {
    pipelineVersion: PROC_TEX_PIPELINE_VERSION,
    summary: {
      wave1_256KB: toKB(waveBytes['256:1']),
      wave2_256KB: toKB(waveBytes['256:2']),
      wave1_128KB: toKB(waveBytes['128:1']),
      wave2_128KB: toKB(waveBytes['128:2']),
    },
    packs,
  };
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(
    `[tex:bake] OK (${Object.keys(packs).length} IBTX packs | 256² W1=${manifest.summary.wave1_256KB}KB W2=${manifest.summary.wave2_256KB}KB | 128² W1=${manifest.summary.wave1_128KB}KB W2=${manifest.summary.wave2_128KB}KB).`
  );
}

if (CHECK_MODE) runCheck();
else runBake();
