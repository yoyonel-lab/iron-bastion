#!/usr/bin/env node
/**
 * Compiles JSON-First SSOT levels (`assets/studio/levels/sector_*.json`) into sync pre-bundled
 * `src/core/levelsBuiltin.js` with strict schema validation and SHA-256 parity checks.
 *
 * Usage:
 *   node scripts/compile_studio_levels.mjs            # validate + write src/core/levelsBuiltin.js
 *   node scripts/compile_studio_levels.mjs --check    # validate + assert builtin JS matches JSON
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateLevelDefinition } from '../src/core/levelSchema.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEVELS_DIR = path.join(ROOT, 'assets/studio/levels');
const OUT_PATH = path.join(ROOT, 'src/core/levelsBuiltin.js');

/**
 * Resolves a level filename inside `levelsDir`, rejecting traversal, non-regular files, and symlinks.
 * @param {string} levelsDir
 * @param {unknown} rawFile
 * @returns {string}
 */
export function resolveConfinedLevelFile(levelsDir, rawFile) {
  if (typeof rawFile !== 'string' || !/^[a-z0-9][a-z0-9_.-]*\.json$/.test(rawFile) || rawFile.includes('..')) {
    throw new Error(`Unsafe level filename: ${rawFile}`);
  }
  const filePath = path.join(levelsDir, rawFile);
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new Error(`Missing level JSON: ${rawFile}`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Refusing non-regular or symlinked level file: ${rawFile}`);
  }
  const realDir = fs.realpathSync(levelsDir);
  const realFile = fs.realpathSync(filePath);
  if (!realFile.startsWith(realDir + path.sep)) {
    throw new Error(`Level file escapes levels directory: ${rawFile}`);
  }
  return realFile;
}

function readConfinedJsonText(levelsDir, rawFile) {
  const filePath = resolveConfinedLevelFile(levelsDir, rawFile);
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(filePath, flags);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`Refusing non-regular level file: ${rawFile}`);
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export function loadAndValidateStudioLevels(levelsDir = LEVELS_DIR) {
  let idxRaw;
  try {
    idxRaw = readConfinedJsonText(levelsDir, 'index.json');
  } catch (err) {
    throw new Error(`Missing or unsafe levels index: ${err?.message || err}`, { cause: err });
  }
  const idx = JSON.parse(idxRaw);
  const entries = Array.isArray(idx.levels) ? idx.levels : [];
  if (entries.length < 3) throw new Error(`index.json must declare at least 3 levels, found ${entries.length}`);

  const seenIds = new Set();
  const levels = [];
  const allValidated = [];
  const hashes = {};
  let v1Count = 0;
  let v2Count = 0;
  for (const ent of entries) {
    const rawText = readConfinedJsonText(levelsDir, ent.file);
    const parsed = JSON.parse(rawText);
    const res = validateLevelDefinition(parsed);
    if (!res.ok) throw new Error(`Invalid level ${ent.file}: ${res.errors.join('; ')}`);
    if (seenIds.has(res.value.id)) throw new Error(`Duplicate level id ${res.value.id} in ${ent.file}`);
    seenIds.add(res.value.id);
    allValidated.push(res.value);
    if (res.value.schemaVersion === 2) v2Count += 1;
    else v1Count += 1;
    if (ent.builtin !== false) {
      hashes[res.value.id] = crypto.createHash('sha256').update(rawText).digest('hex').slice(0, 16);
      levels.push(res.value);
    }
  }
  levels.sort((a, b) => a.id - b.id);
  return { levels, allValidated, hashes, v1Count, v2Count };
}

const PROP_KINDS = [
  'oilrig',
  'bastion',
  'seastack',
  'canyoncliff',
  'butte',
  'bridge',
  'boulder',
  'junglebank',
  'carbet',
  'raft',
  'islet',
  'snag',
  'lilies',
  'junglearch',
  'waterfall',
];
const ENEMY_KINDS = [
  'xfoil',
  'skimmer',
  'frigate',
  'interceptor',
  'crawler',
  'gunship',
  'wasp',
  'piranha',
  'cayman',
];
const PATTERNS = [
  'weave',
  'corkscrew',
  'strafe',
  'ambush',
  'hover_turret',
  'canopy_dive',
  'macaw_flock',
  'caiman_stalk',
  'spider_pounce',
  'bezier',
];

const VARIANTS = [
  'tallHeadland',
  'tallMonolith',
  'shortReef',
  'shortUndercut',
  'tall',
  'short',
  'inner_0',
  'inner_1',
  'outer_0',
  'outer_1',
  'foliageWall_0',
  'foliageWall_1',
  'foliageWall_2',
  'foliageCanopy_0',
  'foliageCanopy_1',
  'foliageCanopy_2',
  'treehouse',
];

const r2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1e2) / 1e2 : v);

function packVariant(v) {
  if (typeof v === 'string') {
    const idx = VARIANTS.indexOf(v);
    if (idx >= 0) return -idx - 1;
  }
  return v;
}

function cleanMeta(meta) {
  const out = {};
  for (const [k, v] of Object.entries(meta)) out[k] = typeof v === 'number' ? r2(v) : v;
  return out;
}

function internMeta(meta, metaTable, metaIdx) {
  const cleaned = cleanMeta(meta);
  const key = JSON.stringify(cleaned);
  let idx = metaIdx.get(key);
  if (idx === undefined) {
    idx = metaTable.length;
    metaTable.push(cleaned);
    metaIdx.set(key, idx);
  }
  return idx;
}

function packProp(p, defY, metaTable, metaIdx) {
  const k = PROP_KINDS.indexOf(p.kind);
  const y = r2(p.y ?? defY);
  const rotY = r2(p.rotY ?? 0);
  const sc = r2(p.scale ?? 1);
  const t = [k, r2(p.x), r2(p.z), sc === 1 ? 0 : sc, rotY, y === defY ? null : y];
  const hasVar = p.variant !== undefined;
  const metaRedundant = p.meta && Object.keys(p.meta).length === 1 && p.meta.type === p.kind;
  const hasMeta = Boolean(p.meta && !metaRedundant);
  if (hasVar || hasMeta) t.push(hasVar ? packVariant(p.variant) : null);
  if (hasMeta) t.push(internMeta(p.meta, metaTable, metaIdx));
  while (t.length > 3 && (t[t.length - 1] === null || t[t.length - 1] === 0)) t.pop();
  return t;
}

function packEnemy(e) {
  const pat = PATTERNS.indexOf(e.pattern || 'weave');
  const off = r2(e.patternOffset ?? 0);
  const t = [ENEMY_KINDS.indexOf(e.kind), r2(e.x), r2(e.y), r2(e.z)];
  if (off !== 0 || pat !== 0 || e.bezierCurveId) t.push(off);
  if (pat !== 0 || e.bezierCurveId) t.push(pat);
  if (e.bezierCurveId) t.push(e.bezierCurveId);
  return t;
}

function packLevel(lvl, metaTable, metaIdx) {
  const {
    id,
    key,
    name,
    biome,
    bossArchetype,
    campaignChain,
    hashes,
    corridor,
    pacing,
    bossArena,
    waterfall,
    entryComms,
    initialEncounter,
    bezierCurves,
  } = lvl;
  const defY = corridor.plateauY || 0;
  const base = {
    ...(lvl.schemaVersion === 2 ? { sv: 2 } : {}),
    id,
    key,
    name,
    biome,
    bossArchetype,
    ...(campaignChain ? { campaignChain } : {}),
    hashes,
    ...(defY ? { plateauY: defY } : {}),
    ...(pacing.phase1DurationSec !== 50 ? { pacing } : {}),
    bossArena,
    ...(waterfall ? { waterfall } : {}),
    ...(entryComms ? { entryComms } : {}),
    ...(initialEncounter ? { initialEncounter } : {}),
    ...(bezierCurves.length ? { bezierCurves } : {}),
  };
  if (lvl.schemaVersion === 2) {
    return {
      ...base,
      corridorSpline: lvl.corridorSpline,
      segments: lvl.segments,
      w: lvl.waves,
      r: lvl.rings,
      p: lvl.scenery.props,
    };
  }
  return {
    ...base,
    w: lvl.waves.map((w) =>
      w.comms
        ? [w.enemies.map(packEnemy), w.relativeToFloor ? 1 : 0, w.comms]
        : w.relativeToFloor
          ? [w.enemies.map(packEnemy), 1]
          : [w.enemies.map(packEnemy)]
    ),
    r: lvl.rings.map((r) =>
      r.relativeToFloor === false
        ? [r.x, r.y, r.z, r.isUpgrade ? 1 : 0, 0]
        : r.isUpgrade
          ? [r.x, r.y, r.z, 1]
          : [r.x, r.y, r.z]
    ),
    p: lvl.scenery.props.map((pr) => packProp(pr, defY, metaTable, metaIdx)),
  };
}

export function renderBuiltinLevelsModule({ levels, hashes }) {
  const metaTable = [];
  const metaIdx = new Map();
  const hasV2 = levels.some((lvl) => lvl.schemaVersion === 2);
  const packed = levels.map((lvl) => packLevel(lvl, metaTable, metaIdx));
  const hashEntries = Object.entries(hashes)
    .map(([k, v]) => `  ${k}: '${v}',`)
    .join('\n');
  const v2UnpackLines = hasV2
    ? [
        '  if (raw.sv === 2) {',
        '    const { sv: _sv, w, r, p, plateauY, pacing, ...rest } = raw;',
        '    const defY = plateauY || 0;',
        '    return {',
        '      schemaVersion: 2,',
        '      campaignChain: false,',
        '      waterfall: null,',
        '      entryComms: null,',
        '      initialEncounter: null,',
        '      bezierCurves: [],',
        '      ...rest,',
        '      corridor: defY ? { ...DEF_CORR, plateauY: defY } : { ...DEF_CORR },',
        '      pacing: pacing || { ...DEF_PAC, maxWaves: w.length, maxRings: r.length },',
        '      waves: w,',
        '      rings: r,',
        '      scenery: { props: p },',
        '    };',
        '  }',
      ]
    : [];
  return [
    '// @ts-check',
    '/**',
    ' * Auto-generated compact sync pre-bundle of JSON-First SSOT levels (`assets/studio/levels/sector_*.json`).',
    ' * Regenerate via `node scripts/compile_studio_levels.mjs` (or `task blender:bake:levels`).',
    ' * @module core/levelsBuiltin',
    ' */',
    '',
    `const PK = ${JSON.stringify(PROP_KINDS).replaceAll('"', "'")};`,
    `const EK = ${JSON.stringify(ENEMY_KINDS).replaceAll('"', "'")};`,
    `const PT = ${JSON.stringify(PATTERNS).replaceAll('"', "'")};`,
    `const VK = ${JSON.stringify(VARIANTS).replaceAll('"', "'")};`,
    `const MK = ${JSON.stringify(metaTable)};`,
    'const DEF_CORR = { boundX: 26, minY: 2.2, maxY: 20.5, minZ: -310, maxZ: 45, spanZ: 355, plateauY: 0 };',
    'const DEF_PAC = {',
    '  phase1DurationSec: 50,',
    '  waveStartSec: 2.2,',
    '  waveIntervalSec: 4,',
    '  maxWaves: 11,',
    '  ringStartSec: 6.5,',
    '  ringIntervalSec: 8.5,',
    '  maxRings: 5,',
    '  approachLeadSec: 3,',
    '};',
    '',
    'function unpackProp(t, defY) {',
    '  const kind = PK[t[0]];',
    '  const out = {',
    '    kind,',
    '    x: t[1],',
    '    y: t[5] ?? defY,',
    '    z: t[2],',
    '    scale: t[3] || 1,',
    '    rotY: t[4] || 0,',
    '  };',
    "  if (t.length > 6 && t[6] !== null) out.variant = typeof t[6] === 'number' && t[6] < 0 ? VK[-t[6] - 1] : t[6];",
    '  out.meta = t.length > 7 ? MK[t[7]] : { type: kind };',
    '  return out;',
    '}',
    '',
    'function unpackEnemy(t) {',
    '  const out = {',
    '    kind: EK[t[0]],',
    '    x: t[1],',
    '    y: t[2],',
    '    z: t[3],',
    '    patternOffset: t[4] ?? 0,',
    '    pattern: PT[t[5] ?? 0],',
    '  };',
    '  if (t.length > 6) out.bezierCurveId = t[6];',
    '  return out;',
    '}',
    '',
    'function unpackLevel(raw) {',
    ...v2UnpackLines,
    '  const { w, r, p, plateauY, pacing, ...rest } = raw;',
    '  const defY = plateauY || 0;',
    '  return {',
    '    schemaVersion: 1,',
    '    campaignChain: false,',
    '    waterfall: null,',
    '    entryComms: null,',
    '    initialEncounter: null,',
    '    bezierCurves: [],',
    '    ...rest,',
    '    corridor: defY ? { ...DEF_CORR, plateauY: defY } : { ...DEF_CORR },',
    '    pacing: pacing || { ...DEF_PAC, maxWaves: w.length, maxRings: r.length },',
    '    waves: w.map((x, index) => ({',
    '      index,',
    '      relativeToFloor: Boolean(x[1]),',
    '      enemies: x[0].map(unpackEnemy),',
    '      ...(x[2] ? { comms: x[2] } : {}),',
    '    })),',
    '    rings: r.map((x) => ({ x: x[0], y: x[1], z: x[2], isUpgrade: Boolean(x[3]), relativeToFloor: x[4] !== 0 })),',
    '    scenery: { props: p.map((pr) => unpackProp(pr, defY)) },',
    '  };',
    '}',
    '',
    '/** @type {Readonly<Record<number, string>>} */',
    'export const BUILTIN_LEVEL_HASHES = Object.freeze({',
    hashEntries,
    '});',
    '',
    `const RAW_LEVELS = ${JSON.stringify(packed)};`,
    '',
    '/** @type {readonly Record<string, any>[]} */',
    'export const BUILTIN_LEVELS = Object.freeze(RAW_LEVELS.map(unpackLevel));',
    '',
    '/**',
    ' * Returns a built-in level definition by 1-based sector ID (or `null` if not found).',
    ' * @param {number} levelId',
    ' * @returns {Record<string, any> | null}',
    ' */',
    'export function getBuiltinLevel(levelId) {',
    '  for (let i = 0; i < BUILTIN_LEVELS.length; i++) {',
    '    if (BUILTIN_LEVELS[i].id === levelId) return BUILTIN_LEVELS[i];',
    '  }',
    '  return null;',
    '}',
    '',
  ].join('\n');
}

function assertTargetRegularOrMissing(filePath) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err)?.code === 'ENOENT') return;
    throw err;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite non-regular or symlinked file: ${filePath}`);
  }
}

function writeBufferFully(fd, buf) {
  let written = 0;
  while (written < buf.length) {
    written += fs.writeSync(fd, buf, written, buf.length - written);
  }
}

function cleanupTempWrite(fd, closed, tmp) {
  if (!closed) {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
  try {
    fs.rmSync(tmp, { force: true });
  } catch {
    /* ignore */
  }
}

function writeFileAtomicRegular(filePath, content) {
  assertTargetRegularOrMissing(filePath);
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const flags =
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(tmp, flags, 0o644);
  let closed = false;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`Refusing non-regular temp file: ${tmp}`);
    writeBufferFully(fd, Buffer.from(content, 'utf8'));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    closed = true;
    fs.renameSync(tmp, filePath);
  } catch (err) {
    cleanupTempWrite(fd, closed, tmp);
    throw err;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkOnly = process.argv.includes('--check');
  const data = loadAndValidateStudioLevels();
  if (checkOnly) {
    if (!fs.existsSync(OUT_PATH)) {
      console.error('[compile_studio_levels] FAIL: src/core/levelsBuiltin.js missing');
      process.exit(1);
    }
    const mod = await import(`${pathToFileURL(OUT_PATH).href}?t=${Date.now()}`);
    const actualHashes = mod.BUILTIN_LEVEL_HASHES || {};
    const expectedKeys = Object.keys(data.hashes).sort();
    const actualKeys = Object.keys(actualHashes).sort();
    const hashesMatch =
      expectedKeys.length === actualKeys.length &&
      expectedKeys.every((k) => actualHashes[k] === data.hashes[k]) &&
      Array.isArray(mod.BUILTIN_LEVELS) &&
      mod.BUILTIN_LEVELS.length === data.levels.length;
    if (!hashesMatch) {
      console.error(
        '[compile_studio_levels] FAIL: src/core/levelsBuiltin.js is out of sync with assets/studio/levels/*.json'
      );
      process.exit(1);
    }
    console.log(`[compile_studio_levels] CHECK OK (${data.levels.length} levels, SHA-256 parity verified)`);
  } else {
    const content = renderBuiltinLevelsModule(data);
    writeFileAtomicRegular(OUT_PATH, content);
    const kb = (Buffer.byteLength(content, 'utf8') / 1024).toFixed(1);
    console.log(
      `[compile_studio_levels] WROTE src/core/levelsBuiltin.js (${data.levels.length} levels, ${kb} KB)`
    );
  }
}
