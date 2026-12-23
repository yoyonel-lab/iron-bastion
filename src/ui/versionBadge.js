// @ts-check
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

/** Default feedback label reset duration (ms) on the `#btn-copy-version` button. */
const DEFAULT_COPY_RESET_MS = 1500;
const copyStateByButton = new WeakMap();

const setText = (doc, id, text) => {
  const el = doc?.getElementById?.(id);
  if (el) el.textContent = text;
  return el;
};

function flashButtonLabel(btn, label, resetMs = DEFAULT_COPY_RESET_MS) {
  btn.textContent = label;
  const entry = copyStateByButton.get(btn);
  if (entry?.timer) clearTimeout(entry.timer);
  const timer = setTimeout(() => {
    btn.textContent = 'Copy';
  }, resetMs);
  if (entry) entry.timer = timer;
}

function bindCopyButton(doc, info, nav, resetMs = DEFAULT_COPY_RESET_MS) {
  const btn = doc?.getElementById?.('btn-copy-version');
  if (!btn) return;
  const payload = formatVersionCopyText(info);
  const existing = copyStateByButton.get(btn);
  if (existing) return Object.assign(existing, { payload, nav, resetMs });
  const state = { payload, nav, resetMs, timer: null };
  copyStateByButton.set(btn, state);
  btn.addEventListener('click', () => {
    const clip = state.nav?.clipboard;
    if (typeof clip?.writeText === 'function') {
      Promise.resolve(clip.writeText(state.payload))
        .then(() => flashButtonLabel(btn, 'Copied!', state.resetMs))
        .catch(() => flashButtonLabel(btn, 'Unavailable', state.resetMs));
    } else flashButtonLabel(btn, 'Unavailable', state.resetMs);
  });
}

/**
 * Populates version badges in start screen, splash, F2 profiler, F3 settings, and console.
 * @param {any} rawInfo Raw build/release version payload normalized via `normalizeVersionInfo`.
 * @param {object} [opts] Rendering host overrides.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @param {Navigator} [opts.nav=globalThis.navigator] Navigator providing `clipboard.writeText`.
 * @param {Console} [opts.logger=globalThis.console] Logger receiving the formatted build line.
 * @param {number} [opts.copyResetMs=1500] Reset delay (ms) after clipboard feedback text.
 * @returns {ReturnType<typeof normalizeVersionInfo>} Normalized build version object.
 */
export function renderVersionUi(
  rawInfo,
  {
    doc = globalThis.document,
    nav = globalThis.navigator,
    logger = globalThis.console,
    copyResetMs = DEFAULT_COPY_RESET_MS,
  } = {}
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
  const sha = `${info.commitShort || '--'}${info.dirty ? '*' : ''}`;
  const date = formatShortUtcDate(info.commitDate);
  setText(doc, 'splash-version', badgeText);
  setText(doc, 'prof-ver-build', `${formatVersionTag(info.version)} (${info.env})`);
  setText(doc, 'prof-ver-commit', date ? `${sha} (${date})` : sha);
  setText(
    doc,
    'prof-ver-release',
    info.deployedAt
      ? formatUtcDateTime(info.deployedAt)
      : local
        ? info.dirty
          ? 'local (dirty)'
          : 'local (clean)'
        : info.releaseId || '--'
  );
  const settingsEl = setText(doc, 'settings-version-text', badgeText);
  if (settingsEl) settingsEl.title = tooltip;
  bindCopyButton(doc, info, nav, copyResetMs);
  logger?.info?.(formatVersionConsoleLine(info));
  return info;
}

/**
 * Non-blocking hook that resolves `versionPromise` and paints all runtime version indicators.
 * Falls back to `DEFAULT_VERSION_INFO` if `versionPromise` rejects.
 * @param {Promise<any>|any} versionPromise Promise or value resolving to build version metadata.
 * @param {Parameters<typeof renderVersionUi>[1]} [opts={}] Rendering host overrides passed to `renderVersionUi`.
 * @returns {Promise<ReturnType<typeof normalizeVersionInfo>>}
 */
export const mountVersionUi = (versionPromise, opts = {}) =>
  Promise.resolve(versionPromise)
    .then((info) => renderVersionUi(info, opts))
    .catch(() => renderVersionUi(DEFAULT_VERSION_INFO, opts));
