// @ts-check
/**
 * @typedef {Object} BuildVersionInfo
 * @property {string} name Application identifier (max 48 chars, defaults to `'iron-bastion'`).
 * @property {string} version SemVer string without leading `'v'`, or `'dev'` (max 32 chars).
 * @property {string} env Runtime environment tag (`'local'`, `'local-docker'`, `'prod'`, `'unknown'`, max 24 chars).
 * @property {string} releaseId Deployment release identifier (max 32 chars).
 * @property {string | null} deployedAt Second-precision UTC ISO-8601 deployment timestamp, or `null`.
 * @property {string} commitSha Full Git commit SHA (max 40 chars).
 * @property {string} commitShort Abbreviated Git commit SHA (max 12 chars; falls back to 7-char `commitSha` prefix).
 * @property {string | null} commitDate Second-precision UTC ISO-8601 commit timestamp, or `null`.
 * @property {string} branch Git branch name (max 64 chars).
 * @property {string} gitDescribe Output of `git describe` (max 64 chars).
 * @property {boolean} dirty Whether uncommitted local changes existed at build time.
 */

/**
 * Fallback immutable build metadata used before `./version.json` loads or when running unbundled dev builds.
 * @type {Readonly<BuildVersionInfo>}
 */
export const DEFAULT_VERSION_INFO = Object.freeze({
  name: 'iron-bastion',
  version: 'dev',
  env: 'unknown',
  releaseId: '',
  deployedAt: null,
  commitSha: '',
  commitShort: '',
  commitDate: null,
  branch: '',
  gitDescribe: '',
  dirty: false,
});

/**
 * Sanitizes an untrusted string by collapsing CR/LF/TAB whitespace to spaces, trimming, and capping length.
 * Non-string values return `''`.
 * @param {unknown} val Raw input value.
 * @param {number} [maxLen=64] Maximum retained character count.
 * @returns {string}
 */
export const cleanStr = (val, maxLen = 64) =>
  typeof val === 'string'
    ? val
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, maxLen)
    : '';

/**
 * Parses a date string into a second-precision UTC ISO-8601 timestamp (`YYYY-MM-DDTHH:mm:ssZ`),
 * stripping milliseconds; returns `null` for blank or unparseable inputs.
 * @param {unknown} val Raw timestamp string.
 * @returns {string | null}
 */
export function cleanIso(val) {
  if (typeof val !== 'string' || !val.trim()) return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Formats a SemVer string with a `'v'` prefix, preserving `'dev'` unprefixed.
 * @param {unknown} version Raw version string.
 * @returns {string}
 */
export function formatVersionTag(version) {
  const c = cleanStr(version, 32) || DEFAULT_VERSION_INFO.version;
  return c === 'dev' ? 'dev' : `v${c}`;
}

/**
 * Validates and freezes untrusted `version.json` payloads into a canonical {@link BuildVersionInfo}.
 * Returns {@link DEFAULT_VERSION_INFO} when `raw` is not an object.
 * @param {any} raw Raw parsed JSON payload.
 * @returns {Readonly<BuildVersionInfo>}
 */
export function normalizeVersionInfo(raw) {
  if (!raw || typeof raw !== 'object') return DEFAULT_VERSION_INFO;
  const commitSha = cleanStr(raw.commitSha, 40);
  return Object.freeze({
    name: cleanStr(raw.name, 48) || DEFAULT_VERSION_INFO.name,
    version: cleanStr(raw.version, 32) || DEFAULT_VERSION_INFO.version,
    env: cleanStr(raw.env, 24) || DEFAULT_VERSION_INFO.env,
    releaseId: cleanStr(raw.releaseId, 32),
    deployedAt: cleanIso(raw.deployedAt),
    commitSha,
    commitShort: cleanStr(raw.commitShort, 12) || commitSha.slice(0, 7),
    commitDate: cleanIso(raw.commitDate),
    branch: cleanStr(raw.branch, 64),
    gitDescribe: cleanStr(raw.gitDescribe, 64),
    dirty: Boolean(raw.dirty),
  });
}

/**
 * Extracts `YYYY-MM-DD` UTC date from an ISO timestamp string, or `''` if invalid.
 * @param {unknown} iso Raw ISO date string.
 * @returns {string}
 */
export const formatShortUtcDate = (iso) => (cleanIso(iso) || '').slice(0, 10);

/**
 * Formats an ISO timestamp string as `YYYY-MM-DD HH:MM UTC`, or `''` if invalid.
 * @param {unknown} iso Raw ISO date string.
 * @returns {string}
 */
export const formatUtcDateTime = (iso) => {
  const c = cleanIso(iso);
  return c ? `${c.slice(0, 10)} ${c.slice(11, 16)} UTC` : '';
};

/**
 * Returns `true` when build metadata identifies a local developer or local Docker environment.
 * @param {{ env?: string } | null | undefined} info Normalized or raw version info.
 * @returns {boolean}
 */
export const isLocalEnv = (info) => info?.env === 'local' || info?.env === 'local-docker';

/**
 * Formats the compact footer/HUD version badge (`LOCAL · v... · branch@sha*` or `v... · sha* · YYYY-MM-DD`).
 * @param {any} rawInfo Raw or normalized version metadata.
 * @returns {string}
 */
export function formatVersionBadge(rawInfo) {
  const info = normalizeVersionInfo(rawInfo);
  const ver = formatVersionTag(info.version);
  if (isLocalEnv(info)) {
    const ref =
      info.branch && info.commitShort
        ? `${info.branch}@${info.commitShort}${info.dirty ? '*' : ''}`
        : info.commitShort;
    return ref ? `LOCAL · ${ver} · ${ref}` : `LOCAL · ${ver}`;
  }
  const datePart = formatShortUtcDate(info.deployedAt || info.commitDate);
  return [ver, info.commitShort && `${info.commitShort}${info.dirty ? '*' : ''}`, datePart]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Formats a pipe-delimited diagnostic tooltip string summarizing version, env, commit, and deployment time.
 * @param {any} rawInfo Raw or normalized version metadata.
 * @returns {string}
 */
export function formatVersionTooltip(rawInfo) {
  const info = normalizeVersionInfo(rawInfo);
  const lines = [`Iron Bastion ${formatVersionTag(info.version)} (${info.env})`];
  if (info.branch || info.commitShort) {
    const ref = info.branch ? `${info.branch}@${info.commitShort || 'unknown'}` : info.commitShort;
    const cDate = formatUtcDateTime(info.commitDate);
    lines.push(`Commit: ${ref}${info.dirty ? ' (dirty)' : ''}${cDate ? ` · ${cDate}` : ''}`);
  }
  if (info.deployedAt)
    lines.push(`Release: ${info.releaseId || '--'} · Deployed ${formatUtcDateTime(info.deployedAt)}`);
  return lines.join(' | ');
}

/**
 * Formats a multi-line plain-text block intended for clipboard copy in bug reports.
 * @param {any} rawInfo Raw or normalized version metadata.
 * @returns {string}
 */
export function formatVersionCopyText(rawInfo) {
  const info = normalizeVersionInfo(rawInfo);
  return [
    `Iron Bastion ${formatVersionTag(info.version)}`,
    `Env: ${info.env}${info.dirty ? ' (dirty)' : ''}`,
    `Commit: ${info.commitShort || 'unknown'}${info.branch ? ` (${info.branch})` : ''}`,
    `Commit Date: ${info.commitDate || 'unknown'}`,
    info.releaseId && `Release: ${info.releaseId}`,
    info.deployedAt && `Deployed: ${info.deployedAt}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Formats the single-line `[IRON BASTION]` banner logged to the browser console on startup.
 * @param {any} rawInfo Raw or normalized version metadata.
 * @returns {string}
 */
export function formatVersionConsoleLine(rawInfo) {
  const info = normalizeVersionInfo(rawInfo);
  const cDate = info.commitDate ? ` (${info.commitDate})` : '';
  const rel = info.deployedAt ? ` · release ${info.releaseId} (${info.deployedAt})` : '';
  return `[IRON BASTION] ${formatVersionTag(info.version)} (${info.env}${info.dirty ? ', dirty' : ''}) · commit ${info.commitShort || 'unknown'}${cDate}${rel}`;
}

/**
 * Fetches `./version.json` with `cache: 'no-store'` and normalizes it; never throws, falling back to {@link DEFAULT_VERSION_INFO}.
 * @param {{ fetchImpl?: typeof fetch, url?: string }} [options] Optional custom `fetch` implementation and target URL.
 * @returns {Promise<Readonly<BuildVersionInfo>>}
 */
export async function fetchVersionInfo({ fetchImpl = globalThis.fetch, url = './version.json' } = {}) {
  if (typeof fetchImpl !== 'function') return DEFAULT_VERSION_INFO;
  try {
    const res = await fetchImpl(url, { cache: 'no-store' });
    return res?.ok ? normalizeVersionInfo(await res.json()) : DEFAULT_VERSION_INFO;
  } catch {
    return DEFAULT_VERSION_INFO;
  }
}
