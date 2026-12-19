// @ts-check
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

export const cleanStr = (val, maxLen = 64) =>
  typeof val === 'string'
    ? val
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, maxLen)
    : '';

export function cleanIso(val) {
  if (typeof val !== 'string' || !val.trim()) return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function formatVersionTag(version) {
  const c = cleanStr(version, 32) || DEFAULT_VERSION_INFO.version;
  return c === 'dev' ? 'dev' : `v${c}`;
}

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

export const formatShortUtcDate = (iso) => (cleanIso(iso) || '').slice(0, 10);
export const formatUtcDateTime = (iso) => {
  const c = cleanIso(iso);
  return c ? `${c.slice(0, 10)} ${c.slice(11, 16)} UTC` : '';
};
export const isLocalEnv = (info) => info?.env === 'local' || info?.env === 'local-docker';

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

export function formatVersionConsoleLine(rawInfo) {
  const info = normalizeVersionInfo(rawInfo);
  const cDate = info.commitDate ? ` (${info.commitDate})` : '';
  const rel = info.deployedAt ? ` · release ${info.releaseId} (${info.deployedAt})` : '';
  return `[IRON BASTION] ${formatVersionTag(info.version)} (${info.env}${info.dirty ? ', dirty' : ''}) · commit ${info.commitShort || 'unknown'}${cDate}${rel}`;
}

export async function fetchVersionInfo({ fetchImpl = globalThis.fetch, url = './version.json' } = {}) {
  if (typeof fetchImpl !== 'function') return DEFAULT_VERSION_INFO;
  try {
    const res = await fetchImpl(url, { cache: 'no-store' });
    return res?.ok ? normalizeVersionInfo(await res.json()) : DEFAULT_VERSION_INFO;
  } catch {
    return DEFAULT_VERSION_INFO;
  }
}
