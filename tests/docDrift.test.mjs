import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  IBR2_BYTES_PER_TICK,
  IBR2_HEADER_BYTES,
  IBR2_HEADER_FLAG,
  IBR2_MAX_DECOMPRESSED_BYTES,
  IBR2_MAX_META_BYTES,
  IBR2_MAX_TICKS,
  IBR2_VERSION,
  LIVE_FLAG,
} from '../src/core/replayFormat.js';
import {
  CHECKPOINT_BGM_TRACKS,
  CHECKPOINT_FLAG,
  CHECKPOINT_FSM_STATES,
  SECTOR_CHECKPOINT_BYTES,
  SECTOR_CHECKPOINT_MAGIC,
} from '../src/core/sectorCheckpoint.js';

const LIVE_DOC_ROOTS = [
  'docs/index.md',
  'docs/adr',
  'docs/explanation',
  'docs/how-to',
  'docs/labo',
  'docs/reference',
  'docs/tutoriels',
];

function collectMarkdownFiles(entry) {
  if (!fs.existsSync(entry)) return [];
  const stat = fs.statSync(entry);
  if (stat.isFile()) return entry.endsWith('.md') ? [entry] : [];
  const out = [];
  for (const child of fs.readdirSync(entry, { withFileTypes: true })) {
    if (child.name.startsWith('.') || child.name === 'node_modules') continue;
    out.push(...collectMarkdownFiles(path.join(entry, child.name)));
  }
  return out;
}

function getAllLiveDocs() {
  return LIVE_DOC_ROOTS.flatMap(collectMarkdownFiles).sort();
}

function addTaskAliases(line, names) {
  const aliasMatch = line.match(/^\s+aliases:\s*\[([^\]]+)\]/);
  if (!aliasMatch) return;
  for (const raw of aliasMatch[1].split(',')) {
    const cleaned = raw.trim().replace(/^['"]|['"]$/g, '');
    if (cleaned) names.add(cleaned);
  }
}

function extractTaskNamesFromTaskfile(text) {
  const names = new Set();
  const tasksIdx = text.search(/^tasks:\s*$/m);
  if (tasksIdx < 0) return names;
  for (const line of text.slice(tasksIdx).split(/\r?\n/)) {
    const taskMatch = line.match(/^ {2}([a-z0-9:_-]+):\s*$/i);
    if (taskMatch) names.add(taskMatch[1]);
    addTaskAliases(line, names);
  }
  return names;
}

function extractViewerModelIds(vueText) {
  const m = vueText.match(/const models = \[([\s\S]*?)\n\];/);
  if (!m) return [];
  return [...m[1].matchAll(/\{\s*id:\s*'([^']+)'/g)].map((x) => x[1]);
}

function checkCodeAndLinkRefs(docFile) {
  const text = fs.readFileSync(docFile, 'utf8');
  const missing = [];
  const codeRe = /`((?:src|scripts|replays|benchmarks)\/[a-zA-Z0-9_.\-/]+\.(?:js|mjs|json|sh|md))`/g;
  for (const m of text.matchAll(codeRe)) {
    const ref = m[1];
    if (ref.includes('*')) continue;
    if (!fs.existsSync(ref)) missing.push(`${docFile}: inline ref missing -> ${ref}`);
  }
  const linkRe = /\]\((\.\.\/[^)#\s]+)\)/g;
  for (const m of text.matchAll(linkRe)) {
    const target = path.resolve(path.dirname(docFile), m[1]);
    if (!fs.existsSync(target)) missing.push(`${docFile}: relative link missing -> ${m[1]}`);
  }
  return missing;
}

test('Doc-Drift Lock: presets-et-telemetrie.md uses dynamic SSOT ReferenceSpecsTables with zero legacy drift', () => {
  const md = fs.readFileSync('docs/reference/presets-et-telemetrie.md', 'utf8');
  for (const sec of ['presets', 'pools', 'bgm', 'models']) {
    assert.ok(
      md.includes(`<ReferenceSpecsTables section="${sec}" />`),
      `Missing SSOT component for section="${sec}" in docs/reference/presets-et-telemetrie.md`
    );
  }
  assert.equal(md.includes('23 modèles'), false, 'Legacy drifted count "23 modèles" must not reappear');
  assert.equal(md.includes('BOSS_BGM_SCORE'), false, 'Non-existent export BOSS_BGM_SCORE must not reappear');
});

test('Doc-Drift Lock: st4d.constants.json#modelCatalog matches ThreeModelViewer.vue 1-to-1 and Labo doc count', () => {
  const constants = JSON.parse(fs.readFileSync('docs/data/st4d.constants.json', 'utf8'));
  const viewerText = fs.readFileSync('docs/.vitepress/theme/components/ThreeModelViewer.vue', 'utf8');
  const laboMd = fs.readFileSync('docs/labo/inspecteur-arwing-et-modeles.md', 'utf8');
  const presetsMd = fs.readFileSync('docs/reference/presets-et-telemetrie.md', 'utf8');
  const indexMd = fs.readFileSync('docs/index.md', 'utf8');
  const vpConfig = fs.readFileSync('docs/.vitepress/config.mjs', 'utf8');

  const manifestIds = (constants.modelCatalog || []).map((m) => m.id);
  const viewerIds = extractViewerModelIds(viewerText);
  assert.ok(manifestIds.length > 0, 'modelCatalog must not be empty');
  assert.deepEqual(
    manifestIds,
    viewerIds,
    'st4d.constants.json#modelCatalog IDs drifted from ThreeModelViewer.vue models list'
  );
  const count = manifestIds.length;
  assert.ok(
    laboMd.includes(`${count} Modèles`),
    `docs/labo/inspecteur-arwing-et-modeles.md must report ${count} Modèles`
  );
  assert.ok(
    presetsMd.includes(`(${count} modèles)`),
    `docs/reference/presets-et-telemetrie.md must report (${count} modèles)`
  );
  assert.ok(
    vpConfig.includes(`Inspecteur ${count} Modèles 3D`),
    `docs/.vitepress/config.mjs sidebar must report Inspecteur ${count} Modèles 3D`
  );
  assert.ok(indexMd.includes(`${count} modèles`), `docs/index.md must report ${count} modèles`);
  assert.equal(/\b23 [Mm]odèles\b/.test(indexMd + vpConfig), false, 'Stale "23 modèles" must not reappear');
});

test('Doc-Drift Lock: every src/scripts/replays/benchmarks ref and relative link in live Diataxis docs exists', () => {
  const missing = getAllLiveDocs().flatMap(checkCodeAndLinkRefs);
  assert.deepEqual(missing, [], `Stale file references found in live docs:\n${missing.join('\n')}`);
});

test('Doc-Drift Lock: every documented task in commandes-taskfile.md exists in Taskfile.yml', () => {
  const sources = [fs.readFileSync('Taskfile.yml', 'utf8')];
  if (fs.existsSync('taskfiles')) {
    for (const file of fs.readdirSync('taskfiles').filter((f) => f.endsWith('.yml'))) {
      sources.push(fs.readFileSync(path.join('taskfiles', file), 'utf8'));
    }
  }
  const declared = new Set();
  for (const src of sources) {
    for (const name of extractTaskNamesFromTaskfile(src)) declared.add(name);
  }
  const md = fs.readFileSync('docs/reference/commandes-taskfile.md', 'utf8');
  const unknown = [];
  for (const m of md.matchAll(/`task ([a-z][a-z0-9:_-]*)`/gi)) {
    const name = m[1];
    if (!declared.has(name)) unknown.push(name);
  }
  assert.deepEqual(
    unknown,
    [],
    `Documented tasks missing from Taskfile.yml / taskfiles/*.yml: ${unknown.join(', ')}`
  );
});

function parseKsyEnumBlock(ksyText, enumName) {
  const re = new RegExp(`^ {2}${enumName}:\\r?\\n((?: {4}[^\\r\\n]+\\r?\\n?)*)`, 'm');
  const match = ksyText.match(re);
  assert.ok(match, `Missing Kaitai enum block "${enumName}"`);
  const map = new Map();
  for (const line of match[1].split(/\r?\n/)) {
    const entry = line.match(/^\s+(0x[0-9a-f]+|\d+):\s+([a-z0-9_]+)/i);
    if (entry) map.set(Number(entry[1]), entry[2]);
  }
  return map;
}

function sumKsyRootFixedBytes(ksyText) {
  const seqMatch = ksyText.match(/^seq:\r?\n([\s\S]*?)^types:/m);
  assert.ok(seqMatch, 'Missing top-level seq block in checkpoint .ksy');
  const typeBytes = { u1: 1, u2: 2, u4: 4, f4: 4, f8: 8, checkpoint_flags: 1 };
  let total = 0;
  let lastBytes = 0;
  for (const line of seqMatch[1].split(/\r?\n/)) {
    if (/^\s+contents:\s*\[0x[0-9a-f]+\]/i.test(line)) {
      lastBytes = 1;
      total += 1;
    } else if (/^\s+type:\s*([a-z0-9_]+)/i.test(line)) {
      const t = line.match(/^\s+type:\s*([a-z0-9_]+)/i)[1];
      lastBytes = typeBytes[t] || 0;
      total += lastBytes;
    } else if (/^\s+repeat-expr:\s*(\d+)/.test(line)) {
      const n = Number(line.match(/^\s+repeat-expr:\s*(\d+)/)[1]);
      total += lastBytes * (n - 1);
    }
  }
  return total;
}

test('Doc-Drift Lock: IBR2 Kaitai specs, JSON Schema, and RFC match replayFormat.js + sectorCheckpoint.js 1-to-1', () => {
  const ibr2Ksy = fs.readFileSync('docs/specs/ibr2.ksy', 'utf8');
  const cpKsy = fs.readFileSync('docs/specs/ibr2_sector_checkpoint.ksy', 'utf8');
  const metaSchema = JSON.parse(fs.readFileSync('docs/specs/ibr2-meta.schema.json', 'utf8'));
  const rfcMd = fs.readFileSync('docs/reference/format-binaire-ibr2.md', 'utf8');
  const vpConfig = fs.readFileSync('docs/.vitepress/config.mjs', 'utf8');
  const e2eDocs = fs.readFileSync('scripts/e2e_docs.mjs', 'utf8');

  for (const token of [
    "ks-version: '0.10'",
    `valid: ${IBR2_VERSION}`,
    `IBR2_HEADER_BYTES = ${IBR2_HEADER_BYTES}`,
    `IBR2_BYTES_PER_TICK = ${IBR2_BYTES_PER_TICK}`,
    `IBR2_MAX_META_BYTES = ${IBR2_MAX_META_BYTES}`,
    `IBR2_MAX_TICKS = ${IBR2_MAX_TICKS}`,
    `IBR2_MAX_DECOMPRESSED_BYTES = ${IBR2_MAX_DECOMPRESSED_BYTES}`,
  ]) {
    assert.ok(ibr2Ksy.includes(token), `docs/specs/ibr2.ksy drifted: missing "${token}"`);
  }
  assert.ok(cpKsy.includes("ks-version: '0.10'"), 'ibr2_sector_checkpoint.ksy must quote ks-version string');

  const hdrFlags = parseKsyEnumBlock(ibr2Ksy, 'header_flag_bits');
  assert.equal(hdrFlags.size, Object.keys(IBR2_HEADER_FLAG).length, 'header_flag_bits count mismatch');
  for (const [k, v] of Object.entries(IBR2_HEADER_FLAG)) {
    assert.equal(hdrFlags.get(v), k.toLowerCase(), `header_flag_bits mismatch for ${k}`);
  }

  const liveFlags = parseKsyEnumBlock(ibr2Ksy, 'live_flag_bits');
  assert.equal(liveFlags.size, Object.keys(LIVE_FLAG).length, 'live_flag_bits count mismatch');
  for (const [k, v] of Object.entries(LIVE_FLAG)) {
    assert.equal(liveFlags.get(v), k.toLowerCase(), `live_flag_bits mismatch for ${k}`);
  }

  assert.ok(
    cpKsy.includes(`contents: [0x${SECTOR_CHECKPOINT_MAGIC.toString(16)}]`),
    'ibr2_sector_checkpoint.ksy magic mismatch'
  );
  assert.equal(sumKsyRootFixedBytes(cpKsy), SECTOR_CHECKPOINT_BYTES, 'ibr2_sector_checkpoint.ksy size != 192 B');
  assert.equal(parseKsyEnumBlock(cpKsy, 'checkpoint_fsm_state').size, CHECKPOINT_FSM_STATES.length);
  assert.equal(parseKsyEnumBlock(cpKsy, 'checkpoint_bgm_track').size, CHECKPOINT_BGM_TRACKS.length);

  const cpFlags = parseKsyEnumBlock(cpKsy, 'checkpoint_flag_bits');
  assert.equal(cpFlags.size, Object.keys(CHECKPOINT_FLAG).length, 'checkpoint_flag_bits count mismatch');
  for (const [k, v] of Object.entries(CHECKPOINT_FLAG)) {
    assert.equal(cpFlags.get(v), k.toLowerCase(), `checkpoint_flag_bits mismatch for ${k}`);
  }

  const expectedB64Len = (SECTOR_CHECKPOINT_BYTES / 3) * 4;
  const cpProp = metaSchema.properties.sectorCheckpoints.patternProperties['^[1-3]$'];
  assert.equal(cpProp.minLength, expectedB64Len);
  assert.equal(cpProp.maxLength, expectedB64Len);

  for (const ref of [
    'docs/specs/ibr2.ksy',
    'docs/specs/ibr2_sector_checkpoint.ksy',
    'docs/specs/ibr2-meta.schema.json',
  ]) {
    assert.ok(rfcMd.includes(ref), `format-binaire-ibr2.md must reference ${ref}`);
  }
  assert.ok(
    vpConfig.includes('/reference/format-binaire-ibr2'),
    'VitePress sidebar missing /reference/format-binaire-ibr2'
  );
  assert.ok(
    e2eDocs.includes('reference/format-binaire-ibr2'),
    'e2e_docs.mjs missing reference/format-binaire-ibr2'
  );
});
