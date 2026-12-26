#!/usr/bin/env node
/**
 * Compiles JSON-First SSOT biomes (`assets/studio/biomes/*.json`) into compact sync pre-bundled
 * `src/core/biomesBuiltin.js` with strict schema validation and SHA-256 parity checks.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateBiomeDefinition } from '../src/core/biomeSchema.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIOMES_DIR = path.join(ROOT, 'assets/studio/biomes');
const OUT_PATH = path.join(ROOT, 'src/core/biomesBuiltin.js');

export function loadAndValidateStudioBiomes(biomesDir = BIOMES_DIR) {
  const indexPath = path.join(biomesDir, 'index.json');
  if (!fs.existsSync(indexPath)) throw new Error(`Missing biomes index: ${indexPath}`);
  const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  const entries = Array.isArray(idx.biomes) ? idx.biomes : [];
  if (entries.length < 3) throw new Error(`biomes/index.json must declare >= 3 biomes, found ${entries.length}`);

  const seenKeys = new Set();
  const seenIndices = new Set();
  const builtins = [];
  const allValidated = [];
  const hashes = {};
  for (const ent of entries) {
    const filePath = path.join(biomesDir, ent.file);
    if (!fs.existsSync(filePath)) throw new Error(`Missing biome JSON: ${ent.file}`);
    const rawText = fs.readFileSync(filePath, 'utf8');
    const res = validateBiomeDefinition(JSON.parse(rawText));
    if (!res.ok) throw new Error(`Invalid biome ${ent.file}: ${res.errors.join('; ')}`);
    if (seenKeys.has(res.value.key)) throw new Error(`Duplicate biome key ${res.value.key}`);
    if (seenIndices.has(res.value.index)) throw new Error(`Duplicate biome index ${res.value.index}`);
    seenKeys.add(res.value.key);
    seenIndices.add(res.value.index);
    allValidated.push(res.value);
    if (ent.builtin !== false) {
      hashes[res.value.key] = crypto.createHash('sha256').update(rawText).digest('hex').slice(0, 16);
      builtins.push(res.value);
    }
  }
  builtins.sort((a, b) => a.index - b.index);
  return { builtins, allValidated, hashes };
}

const pb = (x) => [...x.zenith, ...x.mid, ...x.horizon, ...x.mieColor, x.mieG, x.mieScale, x.mieHaloScale];

function packExtras(b) {
  const l = b.lighting,
    s = b.sky,
    c = b.clouds,
    m = b.water.mist,
    lw = b.water.landWater,
    bd = b.backdrop,
    g = b.gi;
  const ex = {};
  if (l.sunIntensity !== 2.4) ex.si = l.sunIntensity;
  if (l.hemiIntensity !== 0.55) ex.hi = l.hemiIntensity;
  if (l.fogNear !== 95) ex.fn = l.fogNear;
  if (l.fogFar !== 315) ex.ff = l.fogFar;
  if (l.sunDir) ex.sd = l.sunDir;
  if (s.horizonPanoUrl) ex.hp = s.horizonPanoUrl;
  if (c.panoUrl) ex.cp = c.panoUrl;
  if (bd?.panoUrl) ex.bp = bd.panoUrl;
  if (m.color !== 0xd4e6d8 || m.heightM !== 4.4 || m.nearM !== 30 || m.farM !== 165)
    ex.m = [m.color, m.heightM, m.nearM, m.farM];
  if (lw.lut) ex.lut = lw.lut;
  if (g && (g.skyGain !== 1 || g.groundGain !== 1 || g.sunGain !== 1 || g.bounceGain !== 1))
    ex.gi = [g.skyGain, g.groundGain, g.sunGain, g.bounceGain];
  return Object.keys(ex).length ? ex : 0;
}

function packRow(b, baseFoam, baseLand) {
  const l = b.lighting,
    s = b.sky,
    c = b.clouds,
    w = b.water,
    f = w.foam,
    o = w.optics,
    m = w.mist,
    lw = w.landWater,
    px = b.parallax;
  const fArr = [f.threshold, f.plumeTint, f.plumeMix, f.darkTint, f.litTint, f.laceTint];
  const lArr = [lw.landDeep, lw.landMid, lw.landBank, lw.landSoil];
  const ex = packExtras(b);
  const row = [
    b.index,
    b.key,
    b.name,
    [l.fog, l.sun, l.hemiSky, l.hemiGround, l.pmremGround],
    [pb(s.pano), pb(s.proc), s.nadir, s.sunTint, s.coronaTint, s.horizonStripIndex],
    [
      c.procLow,
      c.procHigh,
      c.procThresh,
      c.panoShadow,
      c.panoMid,
      c.panoLit,
      c.panoSilver,
      c.panoHorizon,
      c.cirrusAlpha,
      c.cirrusTint,
      c.shadowAltitude,
    ],
    [
      w.baseColor,
      w.riverTint,
      w.riverMix,
      w.normalAmp,
      w.swellActive,
      w.swellSlopeMul,
      w.swellWaveAmps,
      w.swellCrestTint,
      w.sparkleTint,
      w.sssTint,
      w.sssScale,
      w.reflTint,
      [o.ior, o.f0, o.roughness, o.coherence, o.distort, o.blurTexels],
      JSON.stringify(fArr) === baseFoam ? 0 : fArr,
      m.density,
      [lw.mode === 'open' ? 0 : lw.mode, lw.river || 0, JSON.stringify(lArr) === baseLand ? 0 : lArr],
    ],
    px.enabled
      ? [
          px.sector,
          px.gainNear,
          px.gainFar,
          px.nearTint,
          px.nearTintMix,
          px.farTint,
          px.farTintMix,
          px.backWallBotCol,
          px.backWallTopCol,
        ]
      : 0,
    b.surfacePalette,
  ];
  if (ex) row.push(ex);
  return row;
}

export function generateBiomesBuiltinSource(builtins, hashes) {
  const f0 = builtins[0].water.foam;
  const baseFoamArr = [f0.threshold, f0.plumeTint, f0.plumeMix, f0.darkTint, f0.litTint, f0.laceTint];
  const lw0 = builtins[0].water.landWater;
  const baseLandArr = [lw0.landDeep, lw0.landMid, lw0.landBank, lw0.landSoil];
  const baseFoamStr = JSON.stringify(baseFoamArr);
  const baseLandStr = JSON.stringify(baseLandArr);
  const rows = JSON.stringify(builtins.map((b) => packRow(b, baseFoamStr, baseLandStr)));
  return `// @ts-check
// AUTO-GENERATED by scripts/compile_studio_biomes.mjs — DO NOT EDIT MANUALLY.
export const BIOMES_SOURCE_HASHES = Object.freeze(${JSON.stringify(hashes)});
const DF = ${baseFoamStr};
const DL = ${baseLandStr};
const ub = (a) => ({ zenith: a.slice(0, 3), mid: a.slice(3, 6), horizon: a.slice(6, 9), mieColor: a.slice(9, 12), mieG: a[12], mieScale: a[13], mieHaloScale: a[14] });
const up = ([index, key, name, l, s, c, w, px, surfacePalette, ex]) => {
  const x = /** @type {any} */ (ex || {});
  const o = w[12], f = w[13] || DF, lw = w[15], lc = lw[2] || DL, xm = x.m, xg = x.gi;
  return {
    index, key, name,
    lighting: { fog: l[0], sun: l[1], hemiSky: l[2], hemiGround: l[3], pmremGround: l[4], sunIntensity: x.si ?? 2.4, hemiIntensity: x.hi ?? 0.55, fogNear: x.fn ?? 95, fogFar: x.ff ?? 315, sunDir: x.sd || null },
    sky: { pano: ub(s[0]), proc: ub(s[1]), nadir: s[2], sunTint: s[3], coronaTint: s[4], horizonStripIndex: s[5], horizonPanoUrl: x.hp || null },
    clouds: { procLow: c[0], procHigh: c[1], procThresh: c[2], panoShadow: c[3], panoMid: c[4], panoLit: c[5], panoSilver: c[6], panoHorizon: c[7], cirrusAlpha: c[8], cirrusTint: c[9], shadowAltitude: c[10], panoUrl: x.cp || null },
    water: {
      baseColor: w[0], riverTint: w[1], riverMix: w[2], normalAmp: w[3], swellActive: w[4], swellSlopeMul: w[5], swellWaveAmps: w[6],
      swellCrestTint: w[7], sparkleTint: w[8], sssTint: w[9], sssScale: w[10], reflTint: w[11],
      optics: { ior: o[0], f0: o[1], roughness: o[2], coherence: o[3], distort: o[4], blurTexels: o[5] },
      foam: { threshold: f[0], plumeTint: f[1], plumeMix: f[2], darkTint: f[3], litTint: f[4], laceTint: f[5] },
      mist: { density: w[14], color: xm ? xm[0] : 0xd4e6d8, heightM: xm ? xm[1] : 4.4, nearM: xm ? xm[2] : 30, farM: xm ? xm[3] : 165 },
      landWater: { mode: lw[0] || 'open', river: lw[1] || null, lut: x.lut || null, landDeep: lc[0], landMid: lc[1], landBank: lc[2], landSoil: lc[3] },
    },
    backdrop: { stripIndex: s[5], panoUrl: x.bp || null, vistaRingIndex: s[5] },
    parallax: px ? { enabled: true, sector: px[0], gainNear: px[1], gainFar: px[2], nearTint: px[3], nearTintMix: px[4], farTint: px[5], farTintMix: px[6], backWallBotCol: px[7], backWallTopCol: px[8] } : { enabled: false, sector: 0 },
    gi: xg ? { skyGain: xg[0], groundGain: xg[1], sunGain: xg[2], bounceGain: xg[3] } : { skyGain: 1, groundGain: 1, sunGain: 1, bounceGain: 1 },
    surfacePalette,
  };
};
export const BUILTIN_BIOMES = Object.freeze(${rows}.map(up));
export const BUILTIN_BIOME_BY_KEY = Object.freeze({ ocean: BUILTIN_BIOMES[0], canyon: BUILTIN_BIOMES[1], amazon: BUILTIN_BIOMES[2], jungle: BUILTIN_BIOMES[2] });
/** Returns the builtin S1–S3 biome spec matching a sector id or key. */
export const getBuiltinBiome = (k) =>
  k === 2 || k === 'canyon'
    ? BUILTIN_BIOMES[1]
    : k === 3 || k === 'amazon' || k === 'jungle'
      ? BUILTIN_BIOMES[2]
      : BUILTIN_BIOME_BY_KEY[k] || BUILTIN_BIOMES[0];
`;
}

const normCode = (s) => s.replace(/\s+/g, '').replace(/['"]/g, '').replace(/[,;]/g, '');

export function runCompile({ checkOnly = false, biomesDir = BIOMES_DIR, outPath = OUT_PATH } = {}) {
  const { builtins, allValidated, hashes } = loadAndValidateStudioBiomes(biomesDir);
  const expected = generateBiomesBuiltinSource(builtins, hashes);
  if (checkOnly) {
    if (!fs.existsSync(outPath)) {
      console.error("Missing src/core/biomesBuiltin.js. Run 'task blender:biomes:compile'.");
      process.exit(1);
    }
    const content = fs.readFileSync(outPath, 'utf8');
    if (normCode(content) !== normCode(expected)) {
      console.error("Stale src/core/biomesBuiltin.js. Run 'task blender:biomes:compile'.");
      process.exit(1);
    }
    console.log(
      `Studio biomes parity OK (${allValidated.length} validated, ${builtins.length} builtin, hashes=${JSON.stringify(hashes)})`
    );
    return { builtins, allValidated, hashes };
  }
  fs.writeFileSync(outPath, expected, 'utf8');
  console.log(
    `Compiled ${builtins.length} builtin biomes (${allValidated.length} total validated) -> ${path.relative(ROOT, outPath)} (${(Buffer.byteLength(expected, 'utf8') / 1024).toFixed(1)} KiB)`
  );
  return { builtins, allValidated, hashes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCompile({ checkOnly: process.argv.includes('--check') });
}
