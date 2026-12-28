#!/usr/bin/env node
// @ts-check
/**
 * Compiles JSON-First SSOT Cinematics (`assets/studio/cinematics/*.json`)
 * into sync pre-bundled `src/core/cinematicsBuiltin.js` with SHA-256 parity checks.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateCinematicDefinition, validateCinematicIndex } from '../src/core/cinematicSchema.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CINE_DIR = path.join(ROOT, 'assets/studio/cinematics');
const OUT_PATH = path.join(ROOT, 'src/core/cinematicsBuiltin.js');

/**
 * Resolves a regular non-symlink file strictly confined within `baseDir`.
 * @param {string} baseDir Base directory path.
 * @param {string} relFile Relative filename inside `baseDir`.
 * @returns {string}
 */
function resolveConfinedFile(baseDir, relFile) {
  const realBase = fs.realpathSync(baseDir);
  const full = path.join(realBase, relFile);
  let st;
  try {
    st = fs.lstatSync(full);
  } catch {
    throw new Error(`Missing cinematic file: ${full}`);
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Rejected symlink or non-regular cinematic file: ${full}`);
  }
  const realFull = fs.realpathSync(full);
  if (!realFull.startsWith(realBase + path.sep)) {
    throw new Error(`Confined cinematic path escape rejected: ${relFile}`);
  }
  return realFull;
}

/**
 * Resolves a non-symlink directory path.
 * @param {string} dirPath
 * @returns {string}
 */
function resolveConfinedDir(dirPath) {
  let st;
  try {
    st = fs.lstatSync(dirPath);
  } catch {
    throw new Error(`Missing cinematics directory: ${dirPath}`);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Rejected symlink or non-directory cinematics path: ${dirPath}`);
  }
  return fs.realpathSync(dirPath);
}

/**
 * Loads and validates `index.json` and every referenced cinematic sequence JSON.
 * @param {string} [cineDir]
 */
export function loadAndValidateStudioCinematics(cineDir = CINE_DIR) {
  const realCineDir = resolveConfinedDir(cineDir);
  const indexPath = resolveConfinedFile(realCineDir, 'index.json');
  const rawIndex = fs.readFileSync(indexPath, 'utf8');
  const idxRes = validateCinematicIndex(JSON.parse(rawIndex));
  if (!idxRes.ok) throw new Error(`Invalid cinematics index.json: ${idxRes.errors.join('; ')}`);

  /** @type {Record<string, any>} */
  const sequences = {};
  /** @type {Record<string, string>} */
  const defaultMap = {};
  /** @type {Record<string, string>} */
  const hashes = {
    index: crypto.createHash('sha256').update(rawIndex).digest('hex').slice(0, 16),
  };

  for (const entry of idxRes.value.sequences) {
    const filePath = resolveConfinedFile(realCineDir, entry.file);
    const rawSeq = fs.readFileSync(filePath, 'utf8');
    const seqRes = validateCinematicDefinition(JSON.parse(rawSeq));
    if (!seqRes.ok) throw new Error(`Invalid ${entry.file}: ${seqRes.errors.join('; ')}`);
    const seq = seqRes.value;
    if (seq.id !== entry.id) throw new Error(`ID mismatch in ${entry.file}: expected ${entry.id}, got ${seq.id}`);
    hashes[seq.id] = crypto.createHash('sha256').update(rawSeq).digest('hex').slice(0, 16);
    sequences[seq.id] = compactSequence(seq);
    if (entry.isDefault) {
      defaultMap[`${seq.fsmState}:${seq.sector}`] = seq.id;
    }
  }
  return { index: idxRes.value, sequences, defaultMap, hashes };
}

function compactSequence(seq) {
  const out = {
    id: seq.id,
    sector: seq.sector,
    fsmState: seq.fsmState,
    durationSec: seq.durationSec,
    mode: seq.mode,
    coordSpace: seq.coordSpace,
  };
  if (seq.mode === 'SPLINE_KEYFRAMES') {
    out.safetyBounds = seq.safetyBounds;
    out.keyframes = seq.keyframes;
    if (seq.markers && seq.markers.length) out.markers = seq.markers;
  }
  return out;
}

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const PRINT_WIDTH = 115;

function formatJsString(str) {
  return `'${str.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n').replaceAll('\r', '\\r')}'`;
}

function formatJsKey(key) {
  return IDENT_RE.test(key) ? key : formatJsString(key);
}

function formatJsInline(val) {
  if (val === null) return 'null';
  if (typeof val === 'string') return formatJsString(val);
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) return `[${val.map(formatJsInline).join(', ')}]`;
  const entries = Object.entries(val);
  if (!entries.length) return '{}';
  return `{ ${entries.map(([k, v]) => `${formatJsKey(k)}: ${formatJsInline(v)}`).join(', ')} }`;
}

function formatJsValue(val, indent = 0, linePrefixLen = 0, lineSuffixLen = 0) {
  const inline = formatJsInline(val);
  if (val === null || typeof val !== 'object') return inline;
  const pad = ' '.repeat(indent);
  const innerPad = ' '.repeat(indent + 2);
  if (indent + linePrefixLen + inline.length + lineSuffixLen <= PRINT_WIDTH) return inline;
  if (Array.isArray(val)) {
    if (!val.length) return '[]';
    const items = val.map((item) => `${innerPad}${formatJsValue(item, indent + 2, 0, 1)},`);
    return `[\n${items.join('\n')}\n${pad}]`;
  }
  const entries = Object.entries(val);
  if (!entries.length) return '{}';
  const lines = entries.map(([k, v]) => {
    const keyPart = `${formatJsKey(k)}: `;
    return `${innerPad}${keyPart}${formatJsValue(v, indent + 2, keyPart.length, 1)},`;
  });
  return `{\n${lines.join('\n')}\n${pad}}`;
}

function formatConstFreeze(name, value) {
  const prefix = `export const ${name} = /* @__PURE__ */ Object.freeze(`;
  const suffix = ');';
  const inline = `${prefix}${formatJsInline(value)}${suffix}`;
  if (inline.length <= PRINT_WIDTH) return inline;
  return `${prefix}${formatJsValue(value, 0, prefix.length, suffix.length)}${suffix}`;
}

/**
 * Generates deterministic Prettier-compatible source text for `src/core/cinematicsBuiltin.js`.
 * @param {{ sequences: Record<string, any>, defaultMap: Record<string, string>, hashes: Record<string, string> }} data
 */
export function generateCinematicsBuiltinSource({ sequences, defaultMap, hashes }) {
  return [
    '// @ts-check',
    '// AUTO-GENERATED by scripts/compile_studio_cinematics.mjs — DO NOT EDIT MANUALLY.',
    formatConstFreeze('CINEMATICS_SOURCE_HASHES', hashes),
    formatConstFreeze('BUILTIN_CINEMATIC_DEFAULT_MAP', defaultMap),
    formatConstFreeze('BUILTIN_CINEMATIC_SEQUENCES', sequences),
    '',
  ].join('\n');
}

/**
 * Compiles (or checks strict canonical parity of) `assets/studio/cinematics/*.json` -> `src/core/cinematicsBuiltin.js`.
 * @param {{ cineDir?: string, outPath?: string, check?: boolean }} [opts]
 */
export function compileStudioCinematics({ cineDir = CINE_DIR, outPath = OUT_PATH, check = false } = {}) {
  const data = loadAndValidateStudioCinematics(cineDir);
  const src = generateCinematicsBuiltinSource(data);
  const count = Object.keys(data.sequences).length;
  if (check) {
    const existing = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
    if (existing.replace(/\r\n/g, '\n').trimEnd() !== src.replace(/\r\n/g, '\n').trimEnd()) {
      throw new Error(
        `cinematicsBuiltin.js is out of sync with assets/studio/cinematics/*.json. Run 'node scripts/compile_studio_cinematics.mjs' to regenerate.`
      );
    }
    return { ok: true, checked: true, count, hashes: data.hashes };
  }
  fs.writeFileSync(outPath, src, 'utf8');
  return { ok: true, checked: false, count, hashes: data.hashes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const check = process.argv.includes('--check');
  try {
    const res = compileStudioCinematics({ check });
    console.log(`[compile_studio_cinematics] ${check ? 'CHECK OK' : 'COMPILED'} (${res.count} sequences)`);
  } catch (err) {
    console.error(`[compile_studio_cinematics] ERROR: ${err.message}`);
    process.exit(1);
  }
}
