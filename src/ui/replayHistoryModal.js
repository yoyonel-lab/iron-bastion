import { checkSimVersionCompat } from '../core/replayFormat.js';
import { blurActiveControl } from '../core/settings.js';

const SECTOR_SHORT = Object.freeze({
  1: 'SEC-01 · CORRIDOR',
  2: 'SEC-02 · CANYON',
  3: 'SEC-03 · AMAZON',
});

/** Formats a UTC ISO timestamp into compact `DD/MM HH:MM` local readout. */
export function formatReplayDate(iso) {
  if (!iso || typeof iso !== 'string') return '--/-- --:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--/-- --:--';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi}`;
}

/** Formats duration in ms into `MM:SS`. */
export function formatReplayDurationMs(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Formats integer score as zero-padded 6-digit string with thin space grouping. */
export function formatReplayScore(score) {
  const n = Math.max(0, Math.floor(Number(score) || 0));
  return String(n).padStart(6, '0');
}

function blurSafe(doc) {
  if (doc?.activeElement && doc.activeElement !== doc.body) {
    doc.activeElement.blur();
    return;
  }
  if (typeof document !== 'undefined') blurActiveControl();
}

function makeEl(doc, tag, cls = '', text = '') {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}

function formatOutcomeBadge(outcome) {
  const up = String(outcome || 'UNKNOWN').toUpperCase();
  if (up === 'VICTORY') return { label: 'VICTORY', cls: 'is-win' };
  if (up === 'GAME_OVER' || up === 'DEFEAT') return { label: 'DEFEAT', cls: 'is-fail' };
  return { label: up.slice(0, 12), cls: '' };
}

function buildVersionBadge(doc, row) {
  const compat = checkSimVersionCompat(row.sim_version);
  const appVer = row.app_version ? `v${String(row.app_version).replace(/^v/i, '')}` : '';
  const text = appVer ? `${appVer} · ${compat.badge}` : compat.badge;
  const badge = makeEl(doc, 'span', `chip mono my-rep-ver ${compat.compatible ? 'cy' : 'is-warn'}`, text);
  if (!compat.compatible) {
    badge.title = compat.warning;
    badge.setAttribute('data-sim-mismatch', '1');
  }
  return badge;
}

function isLocalAlreadyListed(localRow, existingRows) {
  if (!localRow) return true;
  if (localRow.run_id && existingRows.some((r) => r.run_id === localRow.run_id)) return true;
  if (localRow.seed > 0 && localRow.total_ticks > 0) {
    return existingRows.some(
      (r) =>
        r.seed === localRow.seed &&
        r.total_ticks === localRow.total_ticks &&
        r.score === localRow.score &&
        r.sector_id === localRow.sector_id
    );
  }
  return false;
}

function formatExtraCounts(pendingCount, localCount) {
  const parts = [];
  if (pendingCount > 0) parts.push(`${pendingCount} QUEUED`);
  if (localCount > 0) parts.push(`${localCount} LOCAL`);
  return parts.join(' · ');
}

function buildRowActions(doc, row, { onPlay, onDownload, onDelete }) {
  const actions = makeEl(doc, 'div', 'my-rep-actions');
  const sectorLabel = SECTOR_SHORT[row.sector_id] || `SEC-0${row.sector_id || 1}`;
  const playBtn = makeEl(doc, 'button', 'chip cy bf-replay-chip my-rep-play-btn', '▶ PLAY');
  playBtn.type = 'button';
  playBtn.setAttribute('aria-label', `Play replay ${sectorLabel} score ${formatReplayScore(row.score)}`);
  playBtn.addEventListener('click', () => {
    blurSafe(doc);
    onPlay(row);
  });
  actions.appendChild(playBtn);

  const dlBtn = makeEl(doc, 'button', 'chip bf-replay-chip my-rep-dl-btn', '⬇');
  dlBtn.type = 'button';
  dlBtn.title = 'Save .ibr2 file';
  dlBtn.setAttribute('aria-label', 'Save replay as .ibr2');
  dlBtn.addEventListener('click', () => {
    blurSafe(doc);
    onDownload(row);
  });
  actions.appendChild(dlBtn);

  if (onDelete) {
    const delBtn = makeEl(doc, 'button', 'chip bf-replay-chip my-rep-del-btn', '✕');
    delBtn.type = 'button';
    delBtn.title = 'Remove replay from your list';
    delBtn.setAttribute('aria-label', `Delete replay ${sectorLabel}`);
    delBtn.addEventListener('click', () => {
      blurSafe(doc);
      delBtn.disabled = true;
      Promise.resolve(onDelete(row))
        .catch(() => {})
        .finally(() => {
          delBtn.disabled = false;
        });
    });
    actions.appendChild(delBtn);
  }
  return actions;
}

function buildReplayRow(doc, row, handlers) {
  const stateCls = `${row.pending ? ' is-pending' : ''}${row.local ? ' is-local' : ''}`;
  const item = makeEl(doc, 'div', `my-rep-row${stateCls}`);
  item.setAttribute('role', 'listitem');
  if (row.id) item.dataset.replayId = String(row.id);

  const info = makeEl(doc, 'div', 'my-rep-info');
  const topLine = makeEl(doc, 'div', 'my-rep-top');

  const dateEl = makeEl(doc, 'span', 'mono my-rep-date', formatReplayDate(row.created_at));
  const sectorLabel = SECTOR_SHORT[row.sector_id] || `SEC-0${row.sector_id || 1}`;
  const sectorEl = makeEl(doc, 'span', 'my-rep-sector', sectorLabel);
  const outcome = formatOutcomeBadge(row.outcome);
  const outEl = makeEl(doc, 'span', `my-rep-outcome ${outcome.cls}`, outcome.label);

  topLine.appendChild(dateEl);
  topLine.appendChild(sectorEl);
  topLine.appendChild(outEl);
  if (row.pending) {
    topLine.appendChild(makeEl(doc, 'span', 'chip my-rep-pending-chip', 'QUEUED'));
  } else if (row.local) {
    topLine.appendChild(makeEl(doc, 'span', 'chip my-rep-local-chip', 'LOCAL'));
  }

  const metaLine = makeEl(doc, 'div', 'my-rep-meta');
  metaLine.appendChild(makeEl(doc, 'span', 'mono my-rep-score', `SCORE ${formatReplayScore(row.score)}`));
  metaLine.appendChild(makeEl(doc, 'span', 'mono my-rep-dur', formatReplayDurationMs(row.duration_ms)));
  metaLine.appendChild(buildVersionBadge(doc, row));

  info.appendChild(topLine);
  info.appendChild(metaLine);
  item.appendChild(info);
  item.appendChild(buildRowActions(doc, row, handlers));
  return item;
}

/**
 * Exclusive DOM controller for the « My Replays » modal overlay.
 * - Uses shared HUD transparency tokens (`--ui-backdrop-bg`, `--ui-modal-bg`, `--ui-blur`)
 *   so `MINIMAL` / `GLASS` / `SOLID` modes apply automatically.
 * - Integrates cleanly into hierarchical Escape unwind & modal focus restoration.
 * - Zero `innerHTML` with untrusted server payloads (strict `textContent` construction).
 */
export function createReplayHistoryModal({
  doc = typeof document !== 'undefined' ? document : null,
  sound = null,
  listReplays = null,
  getLocalReplay = null,
  flushOutbox = null,
  isCloudEnabled = null,
  onPlayReplay = null,
  onDownloadReplay = null,
  onAutoSyncLocal = null,
  onDeleteReplay = null,
  onOpenImport = null,
  onCountChange = null,
} = {}) {
  let open = false;
  let loading = false;
  let returnFocusEl = null;

  const overlay = doc?.getElementById('my-replays-modal') || null;
  const listEl = doc?.getElementById('my-replays-list') || null;
  const statusChip = doc?.getElementById('my-replays-status-chip') || null;
  const emptyEl = doc?.getElementById('my-replays-empty') || null;
  const refreshBtn = doc?.getElementById('btn-my-replays-refresh') || null;
  const importBtn = doc?.getElementById('btn-my-replays-import') || null;
  const closeBtn = doc?.getElementById('btn-my-replays-close') || null;

  function setStatus(text, tone = '') {
    if (!statusChip) return;
    statusChip.textContent = text;
    statusChip.classList.toggle('cy', tone === 'ok');
    statusChip.classList.toggle('is-warn', tone === 'warn');
  }

  function showEmpty(msg) {
    if (listEl) listEl.replaceChildren();
    if (emptyEl) {
      emptyEl.textContent = msg;
      emptyEl.classList.remove('is-hidden');
    }
  }

  function renderRows(rows) {
    if (!listEl || rows.length === 0) return;
    emptyEl?.classList.add('is-hidden');
    const handleDelete = onDeleteReplay
      ? async (r) => {
          sound?.playUiClick(640);
          await onDeleteReplay(r);
          await refresh({ skipAutoSync: true });
        }
      : null;
    const nodes = rows.map((row) =>
      buildReplayRow(doc, row, {
        onDelete: handleDelete,
        onPlay: (r) => {
          sound?.playUiClick(840);
          onPlayReplay?.(r);
        },
        onDownload: (r) => {
          sound?.playUiClick(720);
          onDownloadReplay?.(r);
        },
      })
    );
    listEl.replaceChildren(...nodes);
  }

  function resolveStatusAndEmpty(res, serverCount, pendingCount, localCount) {
    const cloudOn = isCloudEnabled ? isCloudEnabled() : true;
    const extra = formatExtraCounts(pendingCount, localCount);
    const suffix = extra ? ` · ${extra}` : '';
    if (!cloudOn) {
      return {
        label: `CLOUD OFF${suffix}`,
        tone: 'warn',
        emptyMsg: 'Cloud replay sync is disabled in Settings → System. You can still import a local .ibr2 file.',
      };
    }
    if (res?.ok) {
      return {
        label: `CLOUD · ${serverCount} / 20${suffix}`,
        tone: 'ok',
        emptyMsg: 'No cloud replays saved yet. Complete a mission to auto-archive your run here.',
      };
    }
    if (res?.offline) {
      return {
        label: `OFFLINE${suffix}`,
        tone: 'warn',
        emptyMsg: 'Server replays unavailable offline. Complete a run or import a local .ibr2 file.',
      };
    }
    return {
      label: `SERVER UNAVAILABLE${suffix}`,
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
    const pending = Array.isArray(res?.pending) ? res.pending : [];
    const serverRows = Array.isArray(res?.replays) ? res.replays : [];
    const serverRunIds = new Set(serverRows.map((r) => r.run_id));
    const uniquePending = pending.filter((p) => !serverRunIds.has(p.run_id));
    const existing = [...uniquePending, ...serverRows];
    const uniqueLocal = localRow && !isLocalAlreadyListed(localRow, existing) ? [localRow] : [];
    return { res, serverRows, uniquePending, uniqueLocal, combined: [...uniqueLocal, ...existing] };
  }

  async function tryTransparentAutoSync(snap) {
    const cloudOn = isCloudEnabled ? isCloudEnabled() : true;
    if (!cloudOn || !snap.res?.ok) return false;
    let syncedAny = false;
    if (snap.uniquePending.length > 0 && flushOutbox) {
      const f = await Promise.resolve(flushOutbox({ force: true })).catch(() => null);
      if (f?.flushed > 0) syncedAny = true;
    }
    if (snap.uniqueLocal.length > 0 && onAutoSyncLocal) {
      const u = await Promise.resolve(onAutoSyncLocal(snap.uniqueLocal[0])).catch(() => null);
      if (u?.ok) syncedAny = true;
    }
    return syncedAny;
  }

  async function refresh({ skipAutoSync = false } = {}) {
    if (!overlay || loading) return null;
    loading = true;
    setStatus('LOADING…', '');
    try {
      let snap = await fetchMergedSnapshot();
      if (!skipAutoSync && (await tryTransparentAutoSync(snap))) {
        snap = await fetchMergedSnapshot();
      }
      const { label, tone, emptyMsg } = resolveStatusAndEmpty(
        snap.res,
        snap.serverRows.length,
        snap.uniquePending.length,
        snap.uniqueLocal.length
      );
      setStatus(label, tone);
      onCountChange?.(snap.combined.length);

      if (snap.combined.length === 0) showEmpty(emptyMsg);
      else renderRows(snap.combined);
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

  function closeModal({ restoreFocus = true } = {}) {
    if (!open && !overlay?.classList.contains('active')) return false;
    open = false;
    overlay?.classList.remove('active');
    overlay?.setAttribute('aria-hidden', 'true');
    if (restoreFocus && returnFocusEl) returnFocusEl.focus();
    returnFocusEl = null;
    return true;
  }

  function handleEscape() {
    if (!open) return false;
    sound?.playUiClick(620);
    closeModal({ restoreFocus: true });
    return true;
  }

  function getFocusable() {
    const all = [...overlay.querySelectorAll('button:not([disabled])')];
    return all.filter((el) => !el.classList.contains('is-hidden'));
  }

  function handleKeydown(e) {
    if (!open) return false;
    if (e.code === 'Escape') {
      e.preventDefault();
      return handleEscape();
    }
    if (e.code === 'Tab' || e.code === 'ArrowDown' || e.code === 'ArrowUp') {
      const items = getFocusable();
      if (items.length === 0) return true;
      e.preventDefault();
      const idx = items.indexOf(doc?.activeElement);
      const dir = e.code === 'ArrowUp' || (e.code === 'Tab' && e.shiftKey) ? -1 : 1;
      const next = idx === -1 ? 0 : (idx + dir + items.length) % items.length;
      items[next].focus();
      return true;
    }
    return false;
  }

  function bindEvents() {
    closeBtn?.addEventListener('click', () => {
      blurSafe(doc);
      handleEscape();
    });
    refreshBtn?.addEventListener('click', () => {
      blurSafe(doc);
      sound?.playUiClick(720);
      refresh().catch(() => {});
    });
    importBtn?.addEventListener('click', () => {
      blurSafe(doc);
      onOpenImport?.();
    });
    overlay?.addEventListener('click', (e) => {
      if (e.target === overlay || e.target?.classList?.contains('my-rep-backdrop')) {
        handleEscape();
      }
    });
  }

  bindEvents();

  return {
    open: openModal,
    close: closeModal,
    refresh,
    isOpen: () => open,
    handleEscape,
    handleKeydown,
  };
}
