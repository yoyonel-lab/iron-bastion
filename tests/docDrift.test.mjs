import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
  const declared = extractTaskNamesFromTaskfile(fs.readFileSync('Taskfile.yml', 'utf8'));
  const md = fs.readFileSync('docs/reference/commandes-taskfile.md', 'utf8');
  const unknown = [];
  for (const m of md.matchAll(/`task ([a-z][a-z0-9:_-]*)`/gi)) {
    const name = m[1];
    if (!declared.has(name)) unknown.push(name);
  }
  assert.deepEqual(unknown, [], `Documented tasks missing from Taskfile.yml: ${unknown.join(', ')}`);
});
