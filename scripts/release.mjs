#!/usr/bin/env node
/**
 * Zero-dependency SemVer release & CHANGELOG.md generator driven by Conventional Commits.
 * Never executes `git commit`, `git tag`, or `git push` automatically; prints exact commands for human approval.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const SEMVER_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/;
const COMMIT_RE = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/;
const BREAKING_BODY_RE = /BREAKING[ -]CHANGE:/i;

const SECTION_LABELS = {
  breaking: 'Breaking Changes',
  feat: 'Features',
  perf: 'Performance',
  fix: 'Bug Fixes',
  refactor: 'Refactoring',
  docs: 'Documentation',
  other: 'Other Changes',
};

/** Parses a `MAJOR.MINOR.PATCH` SemVer string. */
export function parseSemver(version) {
  const m = SEMVER_RE.exec(String(version || '').trim());
  if (!m) throw new Error(`Invalid SemVer string: '${version}'`);
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

/** Increments a SemVer string by `major`, `minor`, or `patch`. */
export function bumpSemver(version, level) {
  const { major, minor, patch } = parseSemver(version);
  if (level === 'major') return `${major + 1}.0.0`;
  if (level === 'minor') return `${major}.${minor + 1}.0`;
  if (level === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Unsupported bump level: '${level}'`);
}

/** Parses raw commit records (`{ sha, subject, body }`) into structured Conventional Commit entries. */
export function parseConventionalCommits(commits) {
  return commits.map((c) => {
    const subject = String(c.subject || '').trim();
    const body = String(c.body || '');
    const m = COMMIT_RE.exec(subject);
    if (!m) {
      return {
        sha: String(c.sha || '').slice(0, 7),
        type: 'other',
        scope: '',
        breaking: BREAKING_BODY_RE.test(body),
        description: subject,
      };
    }
    return {
      sha: String(c.sha || '').slice(0, 7),
      type: m[1].toLowerCase(),
      scope: m[2] || '',
      breaking: Boolean(m[3]) || BREAKING_BODY_RE.test(body),
      description: m[4].trim(),
    };
  });
}

/** Determines automatic SemVer bump level from parsed commits (returns `null` when empty). */
export function inferBumpLevel(parsedCommits, currentVersion = '0.5.0') {
  if (!parsedCommits.length) return null;
  const { major } = parseSemver(currentVersion);
  const hasBreaking = parsedCommits.some((c) => c.breaking);
  if (hasBreaking) return major === 0 ? 'minor' : 'major';
  if (parsedCommits.some((c) => c.type === 'feat')) return 'minor';
  return 'patch';
}

function groupCommitsBySection(parsedCommits) {
  const buckets = { breaking: [], feat: [], perf: [], fix: [], refactor: [], docs: [], other: [] };
  for (const c of parsedCommits) {
    if (c.breaking) buckets.breaking.push(c);
    else if (Object.hasOwn(buckets, c.type)) buckets[c.type].push(c);
    else buckets.other.push(c);
  }
  return buckets;
}

function formatCommitBullet(item) {
  const scope = item.scope ? `**${item.scope}**: ` : '';
  const sha = item.sha ? ` (\`${item.sha}\`)` : '';
  return `- ${scope}${item.description}${sha}`;
}

/** Renders a Keep-a-Changelog Markdown section for a release version. */
export function formatChangelogSection(
  nextVersion,
  parsedCommits,
  dateIso = new Date().toISOString().slice(0, 10)
) {
  const buckets = groupCommitsBySection(parsedCommits);
  const lines = [`## [${nextVersion}] - ${dateIso}`, ''];
  let added = false;
  for (const [key, label] of Object.entries(SECTION_LABELS)) {
    if (buckets[key].length === 0) continue;
    added = true;
    lines.push(`### ${label}`, '', ...buckets[key].map(formatCommitBullet), '');
  }
  if (!added) lines.push('- Maintenance release.', '');
  return lines.join('\n');
}

/** Reads non-merge commits since `lastTag` (or full history when empty). */
export function readGitCommitsSince(repoRoot, lastTag) {
  const range = lastTag ? `${lastTag}..HEAD` : 'HEAD';
  const raw = execFileSync('git', ['log', range, '--no-merges', '--format=%H%x1f%s%x1f%b%x1e'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return raw
    .split('\x1e')
    .map((rec) => rec.trim())
    .filter(Boolean)
    .map((rec) => {
      const [sha = '', subject = '', body = ''] = rec.split('\x1f');
      return { sha, subject, body };
    });
}

/** Returns the latest strict `vMAJOR.MINOR.PATCH` tag merged into `HEAD`, or `''`. */
export function findLatestSemverTag(repoRoot) {
  try {
    const out = execFileSync('git', ['tag', '--merged', 'HEAD', '-l', 'v*', '--sort=-v:refname'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!out) return '';
    return (
      out
        .split('\n')
        .map((t) => t.trim())
        .find((t) => SEMVER_TAG_RE.test(t)) || ''
    );
  } catch {
    return '';
  }
}

/** Inserts a new release section at the top of `CHANGELOG.md` (creating the file if absent). */
export function prependChangelog(repoRoot, section) {
  const changelogPath = path.join(repoRoot, 'CHANGELOG.md');
  const header = '# Changelog\n\nAll notable changes to **Iron Bastion** are documented in this file.\n\n';
  if (!fs.existsSync(changelogPath)) {
    fs.writeFileSync(changelogPath, `${header}${section}`, 'utf8');
    return;
  }
  const existing = fs.readFileSync(changelogPath, 'utf8');
  const firstReleaseIdx = existing.indexOf('\n## [');
  if (firstReleaseIdx >= 0) {
    const next = `${existing.slice(0, firstReleaseIdx + 1)}${section}${existing.slice(firstReleaseIdx + 1)}`;
    fs.writeFileSync(changelogPath, next, 'utf8');
    return;
  }
  fs.writeFileSync(changelogPath, `${existing.trimEnd()}\n\n${section}`, 'utf8');
}

const VALID_BUMP_TYPES = new Set(['auto', 'patch', 'minor', 'major']);

export const RELEASE_HELP_TEXT = [
  'Usage: node scripts/release.mjs [--type auto|patch|minor|major] [--write] [--dry-run] [--help]',
  '',
  'Options:',
  '  --type <level>  SemVer bump level (default: auto)',
  '  --write         Write updated package.json and CHANGELOG.md (default: dry-run)',
  '  --dry-run       Preview only without modifying files (default)',
  '  -h, --help      Print this help text and exit',
].join('\n');

/** Parses CLI flags for `scripts/release.mjs` (safe dry-run by default; rejects unknown flags). */
export function parseReleaseArgs(argv) {
  const opts = { type: 'auto', dryRun: true, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      opts.help = true;
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--write') {
      opts.dryRun = false;
    } else if (a === '--type') {
      const next = argv[++i];
      if (!next || !VALID_BUMP_TYPES.has(next)) {
        throw new Error(`Invalid or missing --type value: '${next || ''}' (expected auto|patch|minor|major)`);
      }
      opts.type = next;
    } else {
      throw new Error(`Unknown option: '${a}'. Run with --help for usage.`);
    }
  }
  return opts;
}

/** Runs release preview/bump CLI with injectable repo & git readers for testing. */
export function runReleaseCli(
  argv = process.argv.slice(2),
  {
    repoRoot = REPO_ROOT,
    readCommits = readGitCommitsSince,
    findLastTag = findLatestSemverTag,
    logger = console,
    dateIso = new Date().toISOString().slice(0, 10),
  } = {}
) {
  const opts = parseReleaseArgs(argv);
  if (opts.help) {
    logger.log(RELEASE_HELP_TEXT);
    return { help: true, skipped: true };
  }
  const pkgPath = path.join(repoRoot, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const currentVersion = pkg.version || '0.5.0';
  const lastTag = findLastTag(repoRoot);
  const parsedCommits = parseConventionalCommits(readCommits(repoRoot, lastTag));
  const level = opts.type === 'auto' ? inferBumpLevel(parsedCommits, currentVersion) : opts.type;

  if (!level) {
    logger.log(`No commits since ${lastTag || 'initial commit'} — nothing to release.`);
    return { skipped: true, currentVersion, lastTag };
  }

  const nextVersion = bumpSemver(currentVersion, level);
  const section = formatChangelogSection(nextVersion, parsedCommits, dateIso);

  logger.log(`Current version : v${currentVersion} (last SemVer tag: ${lastTag || 'none'})`);
  logger.log(`Commits scanned : ${parsedCommits.length}`);
  logger.log(`Computed bump   : ${level} -> v${nextVersion}`);
  logger.log('\n--- CHANGELOG PREVIEW ---');
  logger.log(section.trimEnd());
  logger.log('-------------------------');

  if (opts.dryRun) {
    logger.log('\nDry-run only (no files modified). Run: task release:bump TYPE=' + level);
    return { skipped: false, dryRun: true, currentVersion, nextVersion, level };
  }

  pkg.version = nextVersion;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  prependChangelog(repoRoot, section);
  logger.log(`\nUpdated package.json -> ${nextVersion} and CHANGELOG.md.`);
  logger.log('Review changes, then run manually after validation:');
  logger.log('  git add package.json CHANGELOG.md docs/public/data/coherence-history.bin');
  logger.log(`  git commit -m "chore(release): v${nextVersion}"`);
  logger.log(`  git tag -a v${nextVersion} -m "Release v${nextVersion}"`);
  logger.log('  git push --follow-tags');
  return { skipped: false, dryRun: false, currentVersion, nextVersion, level };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runReleaseCli();
}
