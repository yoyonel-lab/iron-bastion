// @ts-check
import { checkSimVersionCompat } from '../core/replayFormat.js';
import { blurActiveControl } from '../core/keyBindings.js';
import { GHOST_CHALLENGE_ENABLED } from '../core/playerProgress.js';
import { resolveSectorShortLabel } from './sectorCatalog.js';

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Formats an ISO timestamp string into `DD/MM HH:MM`, or `'--/-- --:--'` if invalid.
 * @param {string|null|undefined} iso ISO-8601 date string.
 * @returns {string}
 */
export function formatReplayDate(iso) {
  if (!iso || typeof iso !== 'string') return '--/-- --:--';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? '--/-- --:--'
    : `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
/**
 * Formats replay duration in milliseconds as `MM:SS`.
 * @param {number|null|undefined} ms Duration in milliseconds.
 * @returns {string}
 */
export function formatReplayDurationMs(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return `${pad2(Math.floor(sec / 60))}:${pad2(sec % 60)}`;
}
/**
 * Formats a replay score as a 6-digit zero-padded string.
 * @param {number|null|undefined} score Score value.
 * @returns {string}
 */
export const formatReplayScore = (score) => String(Math.max(0, Math.floor(Number(score) || 0))).padStart(6, '0');

function blurSafe(doc) {
  if (doc?.activeElement && doc.activeElement !== doc.body)
    /** @type {HTMLElement} */ (doc.activeElement).blur();
  else if (typeof document !== 'undefined') blurActiveControl();
}

const makeEl = (doc, tag, cls = '', text = '') => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};

function formatOutcomeBadge(outcome) {
  const up = String(outcome || 'UNKNOWN').toUpperCase();
  if (up === 'VICTORY') return { label: 'VICTORY', cls: 'is-win' };
  if (up === 'BOSS_DEFEATED') return { label: 'BOSS DEFEATED', cls: 'is-win' };
  if (up === 'GAME_OVER' || up === 'DEFEAT') return { label: 'DEFEAT', cls: 'is-fail' };
  return { label: up.replace(/_/g, ' ').slice(0, 14), cls: '' };
}

function buildVersionBadge(doc, row) {
  const compat = checkSimVersionCompat(row.sim_version);
  const appVer = row.app_version ? `v${String(row.app_version).replace(/^v/i, '')}` : '';
  const badge = makeEl(
    doc,
    'span',
    `chip mono my-rep-ver ${compat.compatible ? 'cy' : 'is-warn'}`,
    appVer ? `${appVer} · ${compat.badge}` : compat.badge
  );
  if (!compat.compatible) {
    badge.title = compat.warning;
    badge.setAttribute('data-sim-mismatch', '1');
  }
  return badge;
}

function isLocalAlreadyListed(localRow, existing) {
  if (!localRow) return true;
  if (localRow.run_id && existing.some((r) => r.run_id === localRow.run_id)) return true;
  return Boolean(
    localRow.seed > 0 &&
    localRow.total_ticks > 0 &&
    existing.some(
      (r) =>
        r.seed === localRow.seed &&
        r.total_ticks === localRow.total_ticks &&
        r.score === localRow.score &&
        r.sector_id === localRow.sector_id
    )
  );
}

function buildRowActions(doc, row, { onPlay, onGhost, onDownload, onDelete }) {
  const actions = makeEl(doc, 'div', 'my-rep-actions');
  const sec = resolveSectorShortLabel(row.sector_id);
  const addBtn = (cls, text, aria, title, fn) => {
    const b = makeEl(doc, 'button', `chip bf-replay-chip ${cls}`, text);
    b.type = 'button';
    b.setAttribute('aria-label', aria);
    if (title) b.title = title;
    b.addEventListener('click', () => {
      blurSafe(doc);
      fn(b);
    });
    actions.appendChild(b);
  };
  addBtn('cy my-rep-play-btn', '▶ PLAY', `Play replay ${sec} score ${formatReplayScore(row.score)}`, '', (b) =>
    onPlay(row, b)
  );
  if (onGhost) {
    addBtn(
      'my-rep-ghost-btn',
      '👻 GHOST',
      `Challenge ghost ${sec} score ${formatReplayScore(row.score)}`,
      'Race against this replay ghost',
      () => onGhost(row)
    );
  }
  addBtn('my-rep-dl-btn', '⬇', 'Save replay as .ibr2', 'Save .ibr2 file', () => onDownload(row));
  if (onDelete) {
    addBtn('my-rep-del-btn', '✕', `Delete replay ${sec}`, 'Remove replay from your list', (b) => {
      b.disabled = true;
      Promise.resolve(onDelete(row))
        .catch(() => {})
        .finally(() => (b.disabled = false));
    });
  }
  return actions;
}

function buildReplayRow(doc, row, handlers) {
  const item = makeEl(doc, 'div', `my-rep-row${row.pending ? ' is-pending' : ''}${row.local ? ' is-local' : ''}`);
  item.setAttribute('role', 'listitem');
  if (row.id) item.dataset.replayId = String(row.id);

  const info = makeEl(doc, 'div', 'my-rep-info');
  const topLine = makeEl(doc, 'div', 'my-rep-top');
  const outcome = formatOutcomeBadge(row.outcome);
  for (const n of [
    makeEl(doc, 'span', 'mono my-rep-date', formatReplayDate(row.created_at)),
    makeEl(doc, 'span', 'my-rep-sector', resolveSectorShortLabel(row.sector_id)),
    makeEl(doc, 'span', `my-rep-outcome ${outcome.cls}`, outcome.label),
    row.pending
      ? makeEl(doc, 'span', 'chip my-rep-pending-chip', 'QUEUED')
      : row.local
        ? makeEl(doc, 'span', 'chip my-rep-local-chip', 'LOCAL')
        : null,
  ]) {
    if (n) topLine.appendChild(n);
  }
  const metaLine = makeEl(doc, 'div', 'my-rep-meta');
  for (const n of [
    makeEl(doc, 'span', 'mono my-rep-score', `SCORE ${formatReplayScore(row.score)}`),
    makeEl(doc, 'span', 'mono my-rep-dur', formatReplayDurationMs(row.duration_ms)),
    buildVersionBadge(doc, row),
  ]) {
    metaLine.appendChild(n);
  }
  info.appendChild(topLine);
  info.appendChild(metaLine);
  item.appendChild(info);
  item.appendChild(buildRowActions(doc, row, handlers));
  return item;
}

/**
 * Exclusive DOM controller for the « My Replays » modal overlay (0 `innerHTML`).
 * @param {object} [opts] Modal dependencies.
 * @param {Document|null} [opts.doc] DOM document (defaults to global `document` when available).
 * @param {any} [opts.sound=null] UI sound player.
 * @param {((opts: { limit: number, offset: number }) => Promise<any>)|null} [opts.listReplays=null] Cloud/outbox replay lister.
 * @param {(() => Promise<any>)|null} [opts.getLocalReplay=null] Local saved replay metadata reader.
 * @param {((opts?: { force?: boolean }) => Promise<any>)|null} [opts.flushOutbox=null] Pending upload outbox flusher.
 * @param {(() => boolean)|null} [opts.isCloudEnabled=null] Predicate checking if cloud replay sync is enabled.
 * @param {((row: any) => any)|null} [opts.onPlayReplay=null] Play action callback (may return a Promise).
 * @param {((row: any) => void)|null} [opts.onGhostReplay=null] Ghost challenge callback.
 * @param {boolean} [opts.ghostChallengeEnabled=GHOST_CHALLENGE_ENABLED] Show Ghost Challenge row action button.
 * @param {((row: any) => void)|null} [opts.onDownloadReplay=null] Download `.ibr2` action callback.
 * @param {((row: any) => Promise<any>)|null} [opts.onAutoSyncLocal=null] Transparent upload hook for unsynced local runs.
 * @param {((row: any) => Promise<any>)|null} [opts.onDeleteReplay=null] Delete action callback.
 * @param {(() => void)|null} [opts.onOpenImport=null] Import `.ibr2` button callback.
 * @param {((count: number) => void)|null} [opts.onCountChange=null] Total listed replay count listener.
 * @param {((info: { reason: string }) => void)|null} [opts.onClose=null] Modal close listener.
 * @returns {object} Replay history modal controller API.
 */
export function createReplayHistoryModal({
  doc = typeof document !== 'undefined' ? document : null,
  sound = null,
  listReplays = null,
  getLocalReplay = null,
  flushOutbox = null,
  isCloudEnabled = null,
  onPlayReplay = null,
  onGhostReplay = null,
  ghostChallengeEnabled = GHOST_CHALLENGE_ENABLED,
  onDownloadReplay = null,
  onAutoSyncLocal = null,
  onDeleteReplay = null,
  onOpenImport = null,
  onCountChange = null,
  onClose = null,
} = {}) {
  let open = false,
    loading = false,
    playBusy = false,
    returnFocusEl = null;
  const $ = (id) => doc?.getElementById(id) || null;
  const [overlay, listEl, statusChip, emptyEl, refreshBtn, importBtn, closeBtn] = [
    'my-replays-modal',
    'my-replays-list',
    'my-replays-status-chip',
    'my-replays-empty',
    'btn-my-replays-refresh',
    'btn-my-replays-import',
    'btn-my-replays-close',
  ].map($);

  function setStatus(text, tone = '') {
    if (!statusChip) return;
    statusChip.textContent = text;
    statusChip.classList.toggle('cy', tone === 'ok');
    statusChip.classList.toggle('is-warn', tone === 'warn');
  }

  function resolveStatusAndEmpty(res, serverCount, pendingCount, localCount) {
    const extra = [pendingCount > 0 && `${pendingCount} QUEUED`, localCount > 0 && `${localCount} LOCAL`]
      .filter(Boolean)
      .join(' · ');
    const sfx = extra ? ` · ${extra}` : '';
    if (isCloudEnabled && !isCloudEnabled()) {
      return {
        label: `CLOUD OFF${sfx}`,
        tone: 'warn',
        emptyMsg: 'Cloud replay sync is disabled in Settings → System. You can still import a local .ibr2 file.',
      };
    }
    if (res?.ok)
      return {
        label: `CLOUD · ${serverCount} / 20${sfx}`,
        tone: 'ok',
        emptyMsg: 'No cloud replays saved yet. Complete a mission to auto-archive your run here.',
      };
    if (res?.offline)
      return {
        label: `OFFLINE${sfx}`,
        tone: 'warn',
        emptyMsg: 'Server replays unavailable offline. Complete a run or import a local .ibr2 file.',
      };
    return {
      label: `SERVER UNAVAILABLE${sfx}`,
      tone: 'warn',
      emptyMsg: 'Server replays temporarily unavailable. Import a local .ibr2 file or retry.',
    };
  }

  async function fetchMergedSnapshot() {
    const [res, localRow] = await Promise.all([
      listReplays
        ? Promise.resolve(listReplays({ limit: 20, offset: 0 }))
        : Promise.resolve({ ok: false, offline: true, replays: [], pending: [], total: 0 }),
      getLocalReplay ? Promise.resolve(getLocalReplay()).catch(() => null) : Promise.resolve(null),
    ]);
    const serverRows = Array.isArray(res?.replays) ? res.replays : [];
    const ids = new Set(serverRows.map((r) => r.run_id));
    const uniquePending = (Array.isArray(res?.pending) ? res.pending : []).filter((p) => !ids.has(p.run_id));
    const existing = [...uniquePending, ...serverRows];
    const uniqueLocal = localRow && !isLocalAlreadyListed(localRow, existing) ? [localRow] : [];
    return { res, serverRows, uniquePending, uniqueLocal, combined: [...uniqueLocal, ...existing] };
  }

  async function tryTransparentAutoSync(snap) {
    if ((isCloudEnabled && !isCloudEnabled()) || !snap.res?.ok) return false;
    let synced = false;
    if (
      snap.uniquePending.length &&
      flushOutbox &&
      (await Promise.resolve(flushOutbox({ force: true })).catch(() => null))?.flushed > 0
    )
      synced = true;
    if (
      snap.uniqueLocal.length &&
      onAutoSyncLocal &&
      (await Promise.resolve(onAutoSyncLocal(snap.uniqueLocal[0])).catch(() => null))?.ok
    )
      synced = true;
    return synced;
  }

  async function refresh({ skipAutoSync = false } = {}) {
    if (!overlay || loading) return null;
    loading = true;
    setStatus('LOADING…');
    try {
      let snap = await fetchMergedSnapshot();
      if (!skipAutoSync && (await tryTransparentAutoSync(snap))) snap = await fetchMergedSnapshot();
      const { label, tone, emptyMsg } = resolveStatusAndEmpty(
        snap.res,
        snap.serverRows.length,
        snap.uniquePending.length,
        snap.uniqueLocal.length
      );
      setStatus(label, tone);
      onCountChange?.(snap.combined.length);
      if (!snap.combined.length) {
        listEl?.replaceChildren();
        if (emptyEl) {
          emptyEl.textContent = emptyMsg;
          emptyEl.classList.remove('is-hidden');
        }
      } else if (listEl) {
        emptyEl?.classList.add('is-hidden');
        const handleDelete = onDeleteReplay
          ? async (r) => {
              const prevRows = /** @type {HTMLElement[]} */ ([...(listEl.children || [])]);
              const rowIdx = prevRows.findIndex((el) => el.dataset?.replayId === String(r.id));
              sound?.playUiClick(640);
              await onDeleteReplay(r);
              await refresh({ skipAutoSync: true });
              if (!open) return;
              const nextRows = [...(listEl.children || [])];
              const targetRow = nextRows[Math.min(Math.max(0, rowIdx), nextRows.length - 1)];
              const nextBtn = /** @type {HTMLElement|null} */ (
                targetRow?.querySelectorAll?.('button')?.[0] || closeBtn
              );
              nextBtn?.focus?.();
            }
          : null;
        const handlePlay = (r, btn) => {
          if (playBusy) return;
          sound?.playUiClick(840);
          const res = onPlayReplay?.(r);
          if (res && typeof res.then === 'function') {
            playBusy = true;
            if (btn) btn.disabled = true;
            res
              .catch(() => {})
              .finally(() => {
                playBusy = false;
                if (btn) btn.disabled = false;
              });
          }
        };
        listEl.replaceChildren(
          ...snap.combined.map((row) =>
            buildReplayRow(doc, row, {
              onDelete: handleDelete,
              onPlay: handlePlay,
              onGhost:
                ghostChallengeEnabled && onGhostReplay ? (r) => (sound?.playUiClick(900), onGhostReplay(r)) : null,
              onDownload: (r) => (sound?.playUiClick(720), onDownloadReplay?.(r)),
            })
          )
        );
      }
      return snap.res;
    } finally {
      loading = false;
    }
  }

  function openModal() {
    if (!overlay) return false;
    returnFocusEl = doc?.activeElement || null;
    open = true;
    overlay.classList.add('active');
    overlay.setAttribute('aria-hidden', 'false');
    sound?.playUiClick(780);
    closeBtn?.focus();
    refresh().catch(() => {});
    return true;
  }

  function closeModal({ restoreFocus = true, reason = 'programmatic' } = {}) {
    if (!open && !overlay?.classList.contains('active')) return false;
    open = false;
    playBusy = false;
    overlay?.classList.remove('active');
    overlay?.setAttribute('aria-hidden', 'true');
    if (restoreFocus && returnFocusEl) /** @type {HTMLElement} */ (returnFocusEl).focus();
    returnFocusEl = null;
    onClose?.({ reason });
    return true;
  }

  const isVisibleBtn = (b) =>
    Boolean(b && !b.disabled && !b.classList?.contains?.('is-hidden') && b.style?.display !== 'none');

  /** @returns {HTMLElement[][]} */
  function getModalRows() {
    /** @type {HTMLElement[][]} */
    const rows = [];
    const head = /** @type {HTMLElement[]} */ ([refreshBtn, importBtn, closeBtn].filter(isVisibleBtn));
    if (head.length) rows.push(head);
    for (const rowEl of listEl?.children || []) {
      const btns = /** @type {HTMLElement[]} */ (
        [...(rowEl.querySelectorAll?.('button') || [])].filter(isVisibleBtn)
      );
      if (btns.length) rows.push(btns);
    }
    return rows;
  }

  function locateInRows(rows, active) {
    for (let r = 0; r < rows.length; r++) {
      const c = rows[r].indexOf(active);
      if (c !== -1) return { r, c };
    }
    return null;
  }

  function focusModalBtn(el, playClick = false) {
    if (!el) return false;
    el.focus?.();
    el.scrollIntoView?.({ block: 'nearest' });
    if (playClick) sound?.playUiClick?.(660);
    return true;
  }

  function stepModalGrid(dx, dy, playClick = false) {
    const rows = getModalRows();
    if (!rows.length) return false;
    const pos = locateInRows(rows, doc?.activeElement || null);
    if (!pos) return focusModalBtn(rows[rows.length > 1 ? 1 : 0][0], playClick);
    if (dx !== 0) {
      const row = rows[pos.r];
      return focusModalBtn(row[(pos.c + (dx > 0 ? 1 : -1) + row.length) % row.length], playClick);
    }
    if (dy === 0) return false;
    const nextR = (pos.r + (dy > 0 ? 1 : -1) + rows.length) % rows.length;
    const nextRow = rows[nextR];
    const col = pos.r === 0 && nextR > 0 ? 0 : Math.min(pos.c, nextRow.length - 1);
    return focusModalBtn(nextRow[col], playClick);
  }

  function navigateGamepad(dx, dy) {
    return open ? stepModalGrid(dx, dy, true) : false;
  }

  function activateGamepad() {
    if (!open) return false;
    const rows = getModalRows();
    const flat = rows.flat();
    const active = /** @type {HTMLElement|null} */ (doc?.activeElement || null);
    if (!active || !flat.includes(active)) return focusModalBtn(rows[rows.length > 1 ? 1 : 0]?.[0], true);
    active.click?.();
    if (open && isVisibleBtn(active) && overlay?.contains?.(active)) active.focus?.();
    return true;
  }

  function handleEscape() {
    if (!open) return false;
    sound?.playUiClick(620);
    closeModal({ restoreFocus: true, reason: 'cancel' });
    return true;
  }

  /** @type {Record<string, [number, number]>} */
  const KEY_GRID_DIR = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  function getFlatButtons() {
    const flat = getModalRows().flat();
    return flat.length
      ? flat
      : /** @type {HTMLElement[]} */ (
          [...overlay.querySelectorAll('button:not([disabled])')].filter(
            (el) => !el.classList.contains('is-hidden')
          )
        );
  }

  function handleKeydown(e) {
    if (!open) return false;
    if (e.code === 'Escape') return (e.preventDefault(), handleEscape());
    if (e.code === 'Tab' || e.code === 'Home' || e.code === 'End') {
      const items = getFlatButtons();
      if (!items.length) return true;
      e.preventDefault();
      if (e.code === 'Home') return focusModalBtn(items[0]);
      if (e.code === 'End') return focusModalBtn(items[items.length - 1]);
      const idx = items.indexOf(/** @type {HTMLElement} */ (doc?.activeElement));
      return focusModalBtn(items[idx === -1 ? 0 : (idx + (e.shiftKey ? -1 : 1) + items.length) % items.length]);
    }
    const delta = KEY_GRID_DIR[e.code];
    if (!delta) return false;
    e.preventDefault();
    stepModalGrid(delta[0], delta[1]);
    return true;
  }

  closeBtn?.addEventListener('click', () => (blurSafe(doc), handleEscape()));
  refreshBtn?.addEventListener('click', () => (blurSafe(doc), sound?.playUiClick(720), refresh().catch(() => {})));
  importBtn?.addEventListener('click', () => (blurSafe(doc), onOpenImport?.()));
  overlay?.addEventListener('click', (e) => {
    if (e.target === overlay || /** @type {Element|null} */ (e.target)?.classList?.contains('my-rep-backdrop'))
      handleEscape();
  });

  return {
    open: openModal,
    close: closeModal,
    refresh,
    isOpen: () => open,
    handleEscape,
    handleKeydown,
    navigateGamepad,
    activateGamepad,
    backGamepad: handleEscape,
  };
}
