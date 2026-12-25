import { flushMicrotasks } from './helpers/asyncWait.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_VERSION_INFO,
  cleanIso,
  cleanStr,
  fetchVersionInfo,
  formatShortUtcDate,
  formatUtcDateTime,
  formatVersionBadge,
  formatVersionConsoleLine,
  formatVersionCopyText,
  formatVersionTag,
  formatVersionTooltip,
  isLocalEnv,
  normalizeVersionInfo,
} from '../src/core/buildVersion.js';
import { mountVersionUi, renderVersionUi } from '../src/ui/versionBadge.js';

import {
  collectBuildVersion,
  compareProductionUrl,
  formatCliSummary,
  parseBuildVersionArgs,
  runBuildVersionCli,
} from '../scripts/lib/build_version.mjs';
import {
  bumpSemver,
  findLatestSemverTag,
  formatChangelogSection,
  inferBumpLevel,
  parseConventionalCommits,
  parseReleaseArgs,
  parseSemver,
  prependChangelog,
  readGitCommitsSince,
  runReleaseCli,
} from '../scripts/release.mjs';

const PROD_SAMPLE = {
  name: 'iron-bastion',
  version: '0.5.0',
  env: 'production',
  releaseId: '20261126T170000Z',
  deployedAt: '2026-11-26T17:00:00Z',
  commitSha: '3cb47f7a9e1c2b3d4e5f6a7b8c9d0e1f2a3b4c5d',
  commitShort: '3cb47f7',
  commitDate: '2026-11-26T15:12:44Z',
  branch: 'main',
  gitDescribe: 'v0.5.0-2-g3cb47f7',
  dirty: false,
};

const LOCAL_SAMPLE = {
  ...PROD_SAMPLE,
  env: 'local',
  releaseId: 'local-dev',
  deployedAt: null,
  branch: 'feat/game-versioning',
  dirty: true,
};

test('normalizeVersionInfo, cleanStr, cleanIso & formatVersionTag cover edge cases', () => {
  assert.equal(normalizeVersionInfo(null), DEFAULT_VERSION_INFO);
  assert.equal(normalizeVersionInfo('bad'), DEFAULT_VERSION_INFO);
  assert.equal(cleanStr(123), '');
  assert.equal(cleanStr(' a\nb\tc '), 'a b c');
  assert.equal(cleanIso(''), null);
  assert.equal(formatVersionTag('dev'), 'dev');
  assert.equal(formatVersionTag('0.5.0'), 'v0.5.0');

  const prod = normalizeVersionInfo(PROD_SAMPLE);
  assert.equal(prod.version, '0.5.0');
  assert.equal(prod.commitShort, '3cb47f7');
  assert.equal(prod.deployedAt, '2026-11-26T17:00:00Z');
  assert.equal(prod.dirty, false);

  const partial = normalizeVersionInfo({
    commitSha: 'abcdef1234567890',
    commitDate: 'not-a-date',
    deployedAt: '',
    dirty: 1,
  });
  assert.equal(partial.commitShort, 'abcdef1');
  assert.equal(partial.commitDate, null);
  assert.equal(partial.deployedAt, null);
  assert.equal(partial.version, 'dev');
  assert.equal(partial.dirty, true);
});

test('date & badge formatters cover production, local dirty/clean, and fallback', () => {
  assert.equal(formatShortUtcDate('2026-11-26T17:00:00Z'), '2026-11-26');
  assert.equal(formatShortUtcDate('invalid'), '');
  assert.equal(formatUtcDateTime('2026-11-26T17:00:00Z'), '2026-11-26 17:00 UTC');
  assert.equal(formatUtcDateTime(null), '');

  assert.equal(isLocalEnv(LOCAL_SAMPLE), true);
  assert.equal(isLocalEnv({ env: 'local-docker' }), true);
  assert.equal(isLocalEnv(PROD_SAMPLE), false);

  assert.equal(formatVersionBadge(PROD_SAMPLE), 'v0.5.0 · 3cb47f7 · 2026-11-26');
  assert.equal(formatVersionBadge({ ...PROD_SAMPLE, dirty: true }), 'v0.5.0 · 3cb47f7* · 2026-11-26');
  assert.equal(formatVersionBadge(LOCAL_SAMPLE), 'LOCAL · v0.5.0 · feat/game-versioning@3cb47f7*');
  assert.equal(formatVersionBadge({ env: 'local', version: '0.5.0' }), 'LOCAL · v0.5.0');
  assert.equal(formatVersionBadge(DEFAULT_VERSION_INFO), 'dev');

  const prodTip = formatVersionTooltip(PROD_SAMPLE);
  assert.match(prodTip, /v0\.5\.0 \(production\)/);
  assert.match(prodTip, /Release: 20261126T170000Z/);
  assert.match(formatVersionTooltip(LOCAL_SAMPLE), /\(dirty\)/);
  assert.match(formatVersionTooltip(DEFAULT_VERSION_INFO), /Iron Bastion dev/);

  const copyProd = formatVersionCopyText(PROD_SAMPLE);
  assert.match(copyProd, /Release: 20261126T170000Z/);
  assert.match(copyProd, /Deployed: 2026-11-26T17:00:00Z/);
  assert.match(formatVersionCopyText(DEFAULT_VERSION_INFO), /Commit: unknown/);

  assert.match(formatVersionConsoleLine(PROD_SAMPLE), /\[IRON BASTION\] v0\.5\.0 \(production\)/);
  assert.match(formatVersionConsoleLine(LOCAL_SAMPLE), /\(local, dirty\)/);
});

test('fetchVersionInfo returns normalized payload or safe fallback on error', async () => {
  const ok = await fetchVersionInfo({
    fetchImpl: async () => ({ ok: true, json: async () => PROD_SAMPLE }),
  });
  assert.equal(ok.version, '0.5.0');
  assert.equal(ok.env, 'production');

  const notFound = await fetchVersionInfo({
    fetchImpl: async () => ({ ok: false, status: 404 }),
  });
  assert.equal(notFound, DEFAULT_VERSION_INFO);

  const rejected = await fetchVersionInfo({
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  assert.equal(rejected, DEFAULT_VERSION_INFO);

  const noFetch = await fetchVersionInfo({ fetchImpl: null });
  assert.equal(noFetch, DEFAULT_VERSION_INFO);
});

function makeFakeElement(id) {
  const classes = new Set();
  const listeners = new Map();
  return {
    id,
    textContent: '',
    title: '',
    dataset: {},
    classList: {
      toggle(cls, force) {
        if (force) classes.add(cls);
        else classes.delete(cls);
      },
      has(cls) {
        return classes.has(cls);
      },
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    click() {
      listeners.get('click')?.();
    },
  };
}

test('renderVersionUi & mountVersionUi update DOM, refresh clipboard payload on re-render, and reset label', async (t) => {
  const ids = [
    'version-badge',
    'splash-version',
    'prof-ver-build',
    'prof-ver-commit',
    'prof-ver-release',
    'settings-version-text',
    'btn-copy-version',
  ];
  const map = new Map(ids.map((id) => [id, makeFakeElement(id)]));
  const doc = { getElementById: (id) => map.get(id) || null };
  const logs = [];
  const logger = { info: (m) => logs.push(m) };
  let copied = '';
  const nav = {
    clipboard: {
      writeText: async (txt) => {
        copied = txt;
      },
    },
  };

  await mountVersionUi(Promise.resolve(LOCAL_SAMPLE), { doc, nav, logger, copyResetMs: 15 });
  assert.equal(map.get('version-badge').textContent, 'LOCAL · v0.5.0 · feat/game-versioning@3cb47f7*');
  assert.equal(map.get('version-badge').classList.has('is-local'), true);
  assert.equal(map.get('version-badge').classList.has('is-dirty'), true);
  assert.equal(map.get('prof-ver-build').textContent, 'v0.5.0 (local)');
  assert.equal(map.get('prof-ver-commit').textContent, '3cb47f7* (2026-11-26)');
  assert.equal(map.get('prof-ver-release').textContent, 'local (dirty)');
  assert.equal(logs.length, 1);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // Re-render with prod sample updates clipboard payload cleanly (no stale closure)
    renderVersionUi(PROD_SAMPLE, { doc, nav, logger, copyResetMs: 15 });
    map.get('btn-copy-version').click();
    await flushMicrotasks();
    assert.match(copied, /Release: 20261126T170000Z/);
    assert.equal(map.get('btn-copy-version').textContent, 'Copied!');
    t.mock.timers.tick(25);
    assert.equal(map.get('btn-copy-version').textContent, 'Copy');

    // Rejected promise falls back cleanly & Unavailable resets back to Copy
    const fallbackMap = new Map(ids.map((id) => [id, makeFakeElement(id)]));
    const fallbackDoc = { getElementById: (id) => fallbackMap.get(id) || null };
    const resFallback = await mountVersionUi(Promise.reject(new Error('net')), {
      doc: fallbackDoc,
      nav: {},
      logger: { info: () => {} },
      copyResetMs: 15,
    });
    assert.equal(resFallback.version, 'dev');
    assert.equal(fallbackMap.get('prof-ver-release').textContent, '--');
    fallbackMap.get('btn-copy-version').click();
    assert.equal(fallbackMap.get('btn-copy-version').textContent, 'Unavailable');
    t.mock.timers.tick(25);
    assert.equal(fallbackMap.get('btn-copy-version').textContent, 'Copy');

    // Clipboard rejection branch
    const rejMap = new Map(ids.map((id) => [id, makeFakeElement(id)]));
    const rejDoc = { getElementById: (id) => rejMap.get(id) || null };
    renderVersionUi(PROD_SAMPLE, {
      doc: rejDoc,
      nav: { clipboard: { writeText: () => Promise.reject(new Error('denied')) } },
      logger: { info: () => {} },
      copyResetMs: 15,
    });
    assert.equal(rejMap.get('prof-ver-release').textContent, '2026-11-26 17:00 UTC');
    rejMap.get('btn-copy-version').click();
    await flushMicrotasks();
    assert.equal(rejMap.get('btn-copy-version').textContent, 'Unavailable');
    t.mock.timers.tick(25);
    assert.equal(rejMap.get('btn-copy-version').textContent, 'Copy');
  } finally {
    t.mock.timers.reset();
  }
});

test('scripts/lib/build_version.mjs covers collect, CLI flags, --out, and --compare-url/--compare-prod', async () => {
  const local = collectBuildVersion({ env: 'local' });
  assert.equal(local.name, 'iron-bastion');
  assert.match(local.version, /^\d+\.\d+\.\d+$/);
  assert.equal(local.env, 'local');
  assert.match(local.commitShort, /^[0-9a-f]{7,}$/);
  assert.match(local.commitDate, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(local.deployedAt, null);

  // Fallback when repoRoot has no package.json or .git
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-ver-empty-'));
  try {
    const emptyInfo = collectBuildVersion({ repoRoot: emptyDir, env: 'invalid-env' });
    assert.equal(emptyInfo.version, '0.0.0');
    assert.equal(emptyInfo.env, 'local');

    // CLI --out writes valid JSON without local paths
    const outFile = path.join(emptyDir, 'sub', 'version.json');
    await runBuildVersionCli([
      '--env',
      'production',
      '--release-id',
      '20261126T170000Z',
      '--deployed-at',
      '2026-11-26T17:00:00Z',
      '--out',
      outFile,
    ]);
    const written = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.equal(written.env, 'production');
    assert.equal(written.releaseId, '20261126T170000Z');
    assert.equal(written.deployedAt, '2026-11-26T17:00:00Z');
    assert.ok(!JSON.stringify(written).includes('/home/'));
    assert.match(formatCliSummary(written), /release=20261126T170000Z/);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }

  // CLI --format line & json
  let outBuf = '';
  const fakeStdout = { write: (s) => (outBuf += s) };
  await runBuildVersionCli(['--env', 'local', '--format', 'line'], { stdout: fakeStdout });
  assert.match(outBuf, /iron-bastion v\d+\.\d+\.\d+ \[local\]/);

  outBuf = '';
  await runBuildVersionCli(['--env', 'local', '--format', 'json'], { stdout: fakeStdout });
  assert.equal(JSON.parse(outBuf).env, 'local');

  // compareProductionUrl & CLI --compare-prod / --compare-url
  const syncCmp = await compareProductionUrl(
    'https://example.test/game/',
    { ...PROD_SAMPLE, dirty: false },
    { fetchImpl: async () => ({ ok: true, json: async () => PROD_SAMPLE }) }
  );
  assert.equal(syncCmp.sameCommit, true);
  assert.equal(syncCmp.syncTag, 'IN SYNC');

  const driftCmp = await compareProductionUrl(
    'https://example.test/game',
    { ...LOCAL_SAMPLE, commitShort: '9999999' },
    { fetchImpl: async () => ({ ok: true, json: async () => PROD_SAMPLE }) }
  );
  assert.equal(driftCmp.sameCommit, false);
  assert.match(driftCmp.syncTag, /DRIFT/);

  await assert.rejects(
    () =>
      compareProductionUrl('https://example.test', PROD_SAMPLE, {
        fetchImpl: async () => ({ ok: false, status: 503 }),
      }),
    /HTTP 503/
  );
  await assert.rejects(
    () =>
      compareProductionUrl('https://example.test', PROD_SAMPLE, {
        fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
      }),
    /Invalid version\.json/
  );

  outBuf = '';
  await runBuildVersionCli(['--compare-prod'], {
    envMap: { O2SWITCH_URL: 'https://example.test/iron-bastion/' },
    fetchImpl: async () => ({ ok: true, json: async () => PROD_SAMPLE }),
    stdout: fakeStdout,
  });
  assert.match(outBuf, /Prod\s+:/);
  assert.match(outBuf, /Status:/);

  assert.equal(parseBuildVersionArgs(['--compare-url', 'https://a.test']).compareUrl, 'https://a.test');
});

test('scripts/release.mjs covers SemVer, prototype safety, BREAKING-CHANGE, changelog, and CLI dry-run/write', () => {
  assert.deepEqual(parseSemver('0.5.0'), { major: 0, minor: 5, patch: 0 });
  assert.equal(bumpSemver('0.5.0', 'patch'), '0.5.1');
  assert.equal(bumpSemver('0.5.0', 'minor'), '0.6.0');
  assert.equal(bumpSemver('0.5.0', 'major'), '1.0.0');
  assert.throws(() => parseSemver('invalid'));
  assert.throws(() => bumpSemver('0.5.0', 'bogus'));

  const commits = parseConventionalCommits([
    { sha: '1111111aaaa', subject: 'feat(version): add runtime version.json', body: '' },
    { sha: '2222222bbbb', subject: 'fix(hud): clamp badge width', body: '' },
    { sha: '3333333cccc', subject: 'constructor: prototype key safety', body: '' },
    { sha: '4444444dddd', subject: 'misc commit without prefix', body: '' },
  ]);
  assert.equal(inferBumpLevel([], '0.5.0'), null);
  assert.equal(inferBumpLevel(commits, '0.5.0'), 'minor');
  assert.equal(inferBumpLevel([commits[1]], '0.5.0'), 'patch');

  const breakingHyphen = parseConventionalCommits([
    { sha: '5555555', subject: 'refactor(api): reshape payload', body: 'BREAKING-CHANGE: removed old key' },
  ]);
  assert.equal(inferBumpLevel(breakingHyphen, '0.5.0'), 'minor');
  assert.equal(inferBumpLevel(breakingHyphen, '1.0.0'), 'major');

  const md = formatChangelogSection('0.6.0', commits, '2026-11-26');
  assert.match(md, /## \[0\.6\.0\] - 2026-11-26/);
  assert.match(md, /### Features/);
  assert.match(md, /\*\*version\*\*: add runtime version\.json \(`1111111`\)/);
  assert.match(md, /### Other Changes/);
  assert.match(md, /prototype key safety/);
  assert.match(formatChangelogSection('0.5.1', [], '2026-11-26'), /Maintenance release/);

  // Real repo helpers run cleanly
  assert.equal(typeof findLatestSemverTag(process.cwd()), 'string');
  assert.ok(readGitCommitsSince(process.cwd(), '').length > 0);
  assert.deepEqual(parseReleaseArgs([]), { type: 'auto', dryRun: true, help: false });
  assert.deepEqual(parseReleaseArgs(['--type', 'minor', '--dry-run']), {
    type: 'minor',
    dryRun: true,
    help: false,
  });
  assert.deepEqual(parseReleaseArgs(['--type', 'patch', '--write']), {
    type: 'patch',
    dryRun: false,
    help: false,
  });
  assert.deepEqual(parseReleaseArgs(['--help']), { type: 'auto', dryRun: true, help: true });
  assert.deepEqual(parseReleaseArgs(['-h']), { type: 'auto', dryRun: true, help: true });
  assert.throws(() => parseReleaseArgs(['--unknown-flag']), /Unknown option/);
  assert.throws(() => parseReleaseArgs(['--type']), /Invalid or missing --type/);
  assert.throws(() => parseReleaseArgs(['--type', 'bogus']), /Invalid or missing --type/);

  // Isolated temp repo dir for prependChangelog & runReleaseCli (help, skip, default dry-run, write)
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-release-test-'));
  try {
    fs.writeFileSync(
      path.join(tmpRepo, 'package.json'),
      JSON.stringify({ name: 'iron-bastion', version: '0.5.0' }, null, 2)
    );
    const logs = [];
    const logger = { log: (m) => logs.push(m) };

    const helpRes = runReleaseCli(['--help'], {
      repoRoot: tmpRepo,
      readCommits: () => [{ sha: 'aaaaaaa', subject: 'feat(core): should not write', body: '' }],
      findLastTag: () => 'v0.5.0',
      logger,
    });
    assert.equal(helpRes.help, true);
    assert.equal(helpRes.skipped, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmpRepo, 'package.json'), 'utf8')).version, '0.5.0');
    assert.equal(fs.existsSync(path.join(tmpRepo, 'CHANGELOG.md')), false);

    const skipped = runReleaseCli(['--type', 'auto'], {
      repoRoot: tmpRepo,
      readCommits: () => [],
      findLastTag: () => 'v0.5.0',
      logger,
    });
    assert.equal(skipped.skipped, true);

    const defaultDry = runReleaseCli(['--type', 'auto'], {
      repoRoot: tmpRepo,
      readCommits: () => [{ sha: 'aaaaaaa', subject: 'feat(core): demo feature', body: '' }],
      findLastTag: () => 'v0.5.0',
      logger,
      dateIso: '2026-11-26',
    });
    assert.equal(defaultDry.dryRun, true);
    assert.equal(defaultDry.nextVersion, '0.6.0');
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmpRepo, 'package.json'), 'utf8')).version, '0.5.0');

    const written = runReleaseCli(['--type', 'auto', '--write'], {
      repoRoot: tmpRepo,
      readCommits: () => [{ sha: 'aaaaaaa', subject: 'feat(core): demo feature', body: '' }],
      findLastTag: () => 'v0.5.0',
      logger,
      dateIso: '2026-11-26',
    });
    assert.equal(written.nextVersion, '0.6.0');
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmpRepo, 'package.json'), 'utf8')).version, '0.6.0');
    const cl1 = fs.readFileSync(path.join(tmpRepo, 'CHANGELOG.md'), 'utf8');
    assert.match(cl1, /## \[0\.6\.0\] - 2026-11-26/);

    // Second prepend inserts before previous ## [0.6.0]
    prependChangelog(tmpRepo, '## [0.6.1] - 2026-11-27\n\n### Bug Fixes\n\n- hotfix\n\n');
    const cl2 = fs.readFileSync(path.join(tmpRepo, 'CHANGELOG.md'), 'utf8');
    assert.ok(cl2.indexOf('## [0.6.1]') < cl2.indexOf('## [0.6.0]'));

    // Prepend onto changelog lacking any ## [ heading
    fs.writeFileSync(path.join(tmpRepo, 'CHANGELOG.md'), '# Changelog\n', 'utf8');
    prependChangelog(tmpRepo, '## [0.6.2] - 2026-11-28\n\n- init\n\n');
    assert.match(fs.readFileSync(path.join(tmpRepo, 'CHANGELOG.md'), 'utf8'), /## \[0\.6\.2\]/);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});
