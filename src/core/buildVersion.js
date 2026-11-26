/**
 * Pure runtime version & build metadata helpers for Iron Bastion.
 * Loads `./version.json` asynchronously (non-blocking) with safe offline fallback.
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

/** Strips control chars and clamps string length safely. */
export function cleanStr(val, maxLen = 64) {
  if (typeof val !== 'string') return '';
  return val
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/** Normalizes an ISO timestamp to `YYYY-MM-DDTHH:MM:SSZ` or `null`. */
export function cleanIso(val) {
  if (typeof val !== 'string' || !val.trim()) return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Formats a version token with `v` prefix except for `dev`. */
export function formatVersionTag(version) {
  const clean = cleanStr(version, 32) || DEFAULT_VERSION_INFO.version;
  return clean === 'dev' ? 'dev' : `v${clean}`;
}

/** Normalizes a raw JSON payload into a frozen build version snapshot. */
export function normalizeVersionInfo(raw) {
  if (!raw || typeof raw !== 'object') return DEFAULT_VERSION_INFO;
  const commitSha = cleanStr(raw.commitSha, 40);
  const commitShort = cleanStr(raw.commitShort, 12) || commitSha.slice(0, 7);
  const version = cleanStr(raw.version, 32) || DEFAULT_VERSION_INFO.version;
  const env = cleanStr(raw.env, 24) || DEFAULT_VERSION_INFO.env;
  return Object.freeze({
    name: cleanStr(raw.name, 48) || DEFAULT_VERSION_INFO.name,
    version,
    env,
    releaseId: cleanStr(raw.releaseId, 32),
    deployedAt: cleanIso(raw.deployedAt),
    commitSha,
    commitShort,
    commitDate: cleanIso(raw.commitDate),
    branch: cleanStr(raw.branch, 64),
    gitDescribe: cleanStr(raw.gitDescribe, 64),
    dirty: Boolean(raw.dirty),
  });
}

/** Extracts `YYYY-MM-DD` from an ISO UTC timestamp. */
export function formatShortUtcDate(iso) {
  const clean = cleanIso(iso);
  return clean ? clean.slice(0, 10) : '';
}

/** Formats `YYYY-MM-DD HH:MM UTC` from an ISO UTC timestamp. */
export function formatUtcDateTime(iso) {
  const clean = cleanIso(iso);
  return clean ? `${clean.slice(0, 10)} ${clean.slice(11, 16)} UTC` : '';
}

/** Checks whether the runtime environment represents a local dev session. */
export function isLocalEnv(info) {
  return info?.env === 'local' || info?.env === 'local-docker';
}

/** Formats the compact badge string shown on the start menu, splash screen, and bgm page. */
export function formatVersionBadge(rawInfo) {
  const info = normalizeVersionInfo(rawInfo);
  const ver = formatVersionTag(info.version);
  if (isLocalEnv(info)) {
    const dirtyMark = info.dirty ? '*' : '';
    const ref =
      info.branch && info.commitShort ? `${info.branch}@${info.commitShort}${dirtyMark}` : info.commitShort;
    return ref ? `LOCAL · ${ver} · ${ref}` : `LOCAL · ${ver}`;
  }
  const parts = [ver];
  if (info.commitShort) parts.push(`${info.commitShort}${info.dirty ? '*' : ''}`);
  const datePart = formatShortUtcDate(info.deployedAt || info.commitDate);
  if (datePart) parts.push(datePart);
  return parts.join(' · ');
}

/** Formats the detailed hover tooltip for the version badge. */
export function formatVersionTooltip(rawInfo) {
  const info = normalizeVersionInfo(rawInfo);
  const lines = [`Iron Bastion ${formatVersionTag(info.version)} (${info.env})`];
  if (info.branch || info.commitShort) {
    const ref = info.branch ? `${info.branch}@${info.commitShort || 'unknown'}` : info.commitShort;
    const cDate = formatUtcDateTime(info.commitDate);
    lines.push(`Commit: ${ref}${info.dirty ? ' (dirty)' : ''}${cDate ? ` · ${cDate}` : ''}`);
  }
  if (info.deployedAt) {
    lines.push(`Release: ${info.releaseId || '--'} · Deployed ${formatUtcDateTime(info.deployedAt)}`);
  }
  return lines.join(' | ');
}

/** Formats a clean multi-line block for clipboard copy from the Settings drawer. */
export function formatVersionCopyText(rawInfo) {
  const info = normalizeVersionInfo(rawInfo);
  const lines = [
    `Iron Bastion ${formatVersionTag(info.version)}`,
    `Env: ${info.env}${info.dirty ? ' (dirty)' : ''}`,
    `Commit: ${info.commitShort || 'unknown'}${info.branch ? ` (${info.branch})` : ''}`,
    `Commit Date: ${info.commitDate || 'unknown'}`,
  ];
  if (info.releaseId) lines.push(`Release: ${info.releaseId}`);
  if (info.deployedAt) lines.push(`Deployed: ${info.deployedAt}`);
  return lines.join('\n');
}

/** Formats a single-line startup banner for DevTools console. */
export function formatVersionConsoleLine(rawInfo) {
  const info = normalizeVersionInfo(rawInfo);
  const ver = formatVersionTag(info.version);
  const envTag = `${info.env}${info.dirty ? ', dirty' : ''}`;
  const commit = info.commitShort || 'unknown';
  const cDate = info.commitDate ? ` (${info.commitDate})` : '';
  const rel = info.deployedAt ? ` · release ${info.releaseId} (${info.deployedAt})` : '';
  return `[IRON BASTION] ${ver} (${envTag}) · commit ${commit}${cDate}${rel}`;
}

/** Fetches `./version.json` with `no-store`; never throws on offline/404 responses. */
export async function fetchVersionInfo({ fetchImpl = globalThis.fetch, url = './version.json' } = {}) {
  if (typeof fetchImpl !== 'function') return DEFAULT_VERSION_INFO;
  try {
    const res = await fetchImpl(url, { cache: 'no-store' });
    if (!res?.ok) return DEFAULT_VERSION_INFO;
    return normalizeVersionInfo(await res.json());
  } catch {
    return DEFAULT_VERSION_INFO;
  }
}
