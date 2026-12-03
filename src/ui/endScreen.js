import { hasSavedLocalReplay } from '../core/replayFormat.js';

function setElText(doc, id, text) {
  const el = doc?.getElementById?.(id);
  if (el) el.textContent = text;
}

function setButtonWithKeys(doc, btn, label, keys = []) {
  if (typeof doc?.createElement === 'function' && typeof btn.replaceChildren === 'function') {
    const nodes = [typeof doc.createTextNode === 'function' ? doc.createTextNode(`${label} `) : label];
    for (let i = 0; i < keys.length; i++) {
      const kbd = doc.createElement('kbd');
      kbd.textContent = keys[i];
      nodes.push(kbd);
    }
    btn.replaceChildren(...nodes);
    return;
  }
  btn.textContent = keys.length > 0 ? `${label} [${keys.join(' / ')}]` : label;
}

function syncNextSectorButton(doc, nextSector) {
  const nextBtn = doc?.getElementById?.('btn-next-sector');
  if (!nextBtn) return;
  const hasNext = Boolean(nextSector);
  nextBtn.classList?.toggle('is-hidden', !hasNext);
  if (!hasNext) return;
  nextBtn.textContent = nextSector.label;
  if (nextBtn.dataset) nextBtn.dataset.nextLevel = String(nextSector.level);
}

function updateEndScreenButtons(doc, showRetry, report) {
  const retryBtn = doc?.getElementById?.('btn-retry-sector');
  const replayBtn = doc?.getElementById?.('btn-replay');
  if (retryBtn) {
    retryBtn.classList?.toggle?.('is-hidden', !showRetry);
    if (showRetry) {
      retryBtn.classList.add('btn');
      retryBtn.classList.remove('ghost');
      setButtonWithKeys(doc, retryBtn, report.retrySectorLabel, ['ENTER']);
    }
  }
  if (replayBtn) {
    replayBtn.classList.add('btn');
    replayBtn.classList.toggle('ghost', Boolean(showRetry));
    setButtonWithKeys(doc, replayBtn, showRetry ? 'NEW RUN' : 'FLY AGAIN', showRetry ? [] : ['ENTER', 'R']);
  }
  syncNextSectorButton(doc, report.nextSector);
}

function populateVictoryReportDom(doc, report) {
  setElText(doc, 'end-rank-badge', report.rank.letter);
  setElText(doc, 'end-rank-title', report.rank.title);
  setElText(doc, 'end-rank-criteria', report.rank.ratingLine);
  setElText(doc, 'end-stat-time', report.stats.timeStr);
  setElText(doc, 'end-stat-kills', report.stats.kills);
  setElText(doc, 'end-stat-acc', report.stats.accuracyStr);
  setElText(doc, 'end-stat-dmg', report.stats.damageStr);
  setElText(doc, 'end-stat-bombs', report.stats.bombsLeftStr);
  setElText(doc, 'end-stat-score', report.stats.scoreStr);
  setElText(doc, 'end-bd-base-lbl', report.breakdown.baseLabel);
  setElText(doc, 'end-bd-base-val', report.breakdown.baseText);
  setElText(doc, 'end-bd-combo-lbl', report.breakdown.comboLabel);
  setElText(doc, 'end-bd-combo-val', report.breakdown.comboText);
  setElText(doc, 'end-bd-nohit-val', report.breakdown.noHitText);
  setElText(doc, 'end-bd-boss-val', report.breakdown.bossText);
  setElText(doc, 'end-bd-total-val', report.breakdown.totalText);
}

function populateDefeatReportDom(doc, report) {
  setElText(doc, 'end-tip-text', report.tip);
  setElText(doc, 'end-fail-time', report.stats.timeStr);
  setElText(doc, 'end-fail-kills', report.stats.kills);
  setElText(doc, 'end-fail-combo', report.stats.comboStr);
  setElText(doc, 'end-fail-score', report.stats.scoreStr);
}

/**
 * Exclusive DOM owner for Screens 07 & 08 (Mission Victory / Defeat Reports).
 */
export function createEndScreenController({
  doc = typeof document !== 'undefined' ? document : null,
  storage = globalThis.localStorage,
  hasSavedReplay = () => hasSavedLocalReplay(storage),
} = {}) {
  function syncReplayButtons(forceHasReplay) {
    if (!doc) return;
    const available = typeof forceHasReplay === 'boolean' ? forceHasReplay : Boolean(hasSavedReplay());
    doc.getElementById('btn-end-watch-replay')?.classList?.toggle?.('is-hidden', !available);
    doc.getElementById('btn-end-save-ibr2')?.classList?.toggle?.('is-hidden', !available);
  }

  function syncCloudStatus(syncState) {
    const el = doc?.getElementById?.('end-replay-sync-status');
    if (!el) return;
    const status = syncState?.status || 'idle';
    const map = {
      uploading: { text: 'CLOUD SYNCING…', cls: '' },
      synced: { text: 'CLOUD SYNCED', cls: 'is-ok' },
      queued: { text: syncState?.offline === false ? 'CLOUD RETRY QUEUED' : 'OFFLINE · QUEUED', cls: 'is-warn' },
      rejected: { text: 'CLOUD SKIPPED', cls: 'is-warn' },
    };
    const info = map[status];
    if (!info) {
      el.textContent = '';
      el.classList?.add?.('is-hidden');
      return;
    }
    el.textContent = info.text;
    el.classList?.remove?.('is-hidden');
    el.classList?.toggle?.('is-ok', info.cls === 'is-ok');
    el.classList?.toggle?.('is-warn', info.cls === 'is-warn');
  }

  function show({ victory, showRetry, report }) {
    if (!doc) return;
    setElText(doc, 'end-eyebrow', report.eyebrow);
    setElText(doc, 'end-title', report.title);
    setElText(doc, 'end-summary', report.subtitle);

    const card = doc.getElementById('end-report-card');
    card?.classList?.toggle('ok', Boolean(victory));
    card?.classList?.toggle('bad', !victory);

    doc.getElementById('end-victory-body')?.classList?.toggle('is-hidden', !victory);
    doc.getElementById('end-defeat-body')?.classList?.toggle('is-hidden', Boolean(victory));

    if (victory) populateVictoryReportDom(doc, report);
    else populateDefeatReportDom(doc, report);

    updateEndScreenButtons(doc, showRetry, report);
    syncReplayButtons();
    const endEl = doc.getElementById('end-screen');
    if (endEl) {
      endEl.classList.toggle('defeat', !victory);
      endEl.classList.toggle('victory', Boolean(victory));
      endEl.classList.add('active');
      endEl.setAttribute?.('aria-hidden', 'false');
    }
    const primaryBtn = showRetry ? doc.getElementById('btn-retry-sector') : doc.getElementById('btn-replay');
    primaryBtn?.focus?.();
  }

  function hide() {
    if (!doc) return;
    const endEl = doc.getElementById('end-screen');
    endEl?.classList?.remove('active', 'victory', 'defeat');
    endEl?.setAttribute?.('aria-hidden', 'true');
    doc.getElementById('btn-retry-sector')?.classList?.add('is-hidden');
  }

  return { show, hide, syncReplayButtons, syncCloudStatus };
}
