import {
  DEFAULT_VERSION_INFO,
  formatShortUtcDate,
  formatUtcDateTime,
  formatVersionBadge,
  formatVersionConsoleLine,
  formatVersionCopyText,
  formatVersionTag,
  formatVersionTooltip,
  isLocalEnv,
  normalizeVersionInfo,
} from '../core/buildVersion.js';

const copyStateByButton = new WeakMap();

function setText(doc, id, text) {
  const el = doc?.getElementById?.(id);
  if (el) el.textContent = text;
  return el;
}

function formatCommitProfilerRow(info) {
  const sha = info.commitShort || '--';
  const date = formatShortUtcDate(info.commitDate);
  const dirty = info.dirty ? '*' : '';
  return date ? `${sha}${dirty} (${date})` : `${sha}${dirty}`;
}

function formatReleaseProfilerRow(info) {
  if (info.deployedAt) return formatUtcDateTime(info.deployedAt);
  if (isLocalEnv(info)) return info.dirty ? 'local (dirty)' : 'local (clean)';
  return info.releaseId || '--';
}

function flashButtonLabel(btn, label, resetMs = 1500) {
  btn.textContent = label;
  const entry = copyStateByButton.get(btn);
  if (entry?.timer) clearTimeout(entry.timer);
  const timer = setTimeout(() => {
    btn.textContent = 'Copy';
  }, resetMs);
  if (entry) entry.timer = timer;
}

function bindCopyButton(doc, info, nav, resetMs = 1500) {
  const btn = doc?.getElementById?.('btn-copy-version');
  if (!btn) return;
  const existing = copyStateByButton.get(btn);
  if (existing) {
    existing.payload = formatVersionCopyText(info);
    existing.nav = nav;
    existing.resetMs = resetMs;
    return;
  }
  const state = { payload: formatVersionCopyText(info), nav, resetMs, timer: null };
  copyStateByButton.set(btn, state);
  btn.addEventListener('click', () => {
    const clip = state.nav?.clipboard;
    if (typeof clip?.writeText === 'function') {
      Promise.resolve(clip.writeText(state.payload))
        .then(() => flashButtonLabel(btn, 'Copied!', state.resetMs))
        .catch(() => flashButtonLabel(btn, 'Unavailable', state.resetMs));
    } else {
      flashButtonLabel(btn, 'Unavailable', state.resetMs);
    }
  });
}

/** Populates version badges in start screen, splash, F2 profiler, F3 settings, and console. */
export function renderVersionUi(
  rawInfo,
  { doc = globalThis.document, nav = globalThis.navigator, logger = globalThis.console, copyResetMs = 1500 } = {}
) {
  const info = normalizeVersionInfo(rawInfo);
  const badgeText = formatVersionBadge(info);
  const tooltip = formatVersionTooltip(info);
  const local = isLocalEnv(info);

  const badgeEl = setText(doc, 'version-badge', badgeText);
  if (badgeEl) {
    badgeEl.title = tooltip;
    badgeEl.classList?.toggle?.('is-local', local);
    badgeEl.classList?.toggle?.('is-dirty', Boolean(info.dirty));
  }

  setText(doc, 'splash-version', badgeText);
  setText(doc, 'prof-ver-build', `${formatVersionTag(info.version)} (${info.env})`);
  setText(doc, 'prof-ver-commit', formatCommitProfilerRow(info));
  setText(doc, 'prof-ver-release', formatReleaseProfilerRow(info));

  const settingsEl = setText(doc, 'settings-version-text', badgeText);
  if (settingsEl) settingsEl.title = tooltip;
  bindCopyButton(doc, info, nav, copyResetMs);

  logger?.info?.(formatVersionConsoleLine(info));
  return info;
}

/** Non-blocking hook that resolves `versionPromise` and paints all runtime version indicators. */
export function mountVersionUi(versionPromise, opts = {}) {
  return Promise.resolve(versionPromise)
    .then((info) => renderVersionUi(info, opts))
    .catch(() => renderVersionUi(DEFAULT_VERSION_INFO, opts));
}
