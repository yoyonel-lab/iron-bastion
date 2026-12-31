// @ts-check
import { hasSavedLocalReplay } from '../core/replayFormat.js';
import { ARWING_FINISHES, ARWING_LIVERIES } from '../core/arwingLiveries.js';
import { COSMETIC_LOCKS_ENABLED, GHOST_CHALLENGE_ENABLED } from '../core/featureFlags.js';
import { MEDAL_CATALOG } from '../core/playerProgress.js';

const MEDAL_LABELS = Object.freeze(Object.fromEntries(MEDAL_CATALOG.map((m) => [m.id, m.label])));

/**
 * @typedef {object} EndScreenController
 * @property {(opts: { victory: boolean, showRetry: boolean, report: any, progressDelta?: any, ghostResult?: any }) => void} show Renders victory or defeat report card, binds action buttons, and moves focus.
 * @property {() => void} hide Hides `#end-screen` (`aria-hidden="true"`) and retry button.
 * @property {(forceHasReplay?: boolean) => void} syncReplayButtons Toggles Watch/Save `.ibr2` and Ghost Challenge buttons based on local replay availability.
 * @property {(syncState: { status?: string, offline?: boolean }|null|undefined) => void} syncCloudStatus Updates cloud replay sync status badge.
 */

const setTexts = (doc, pairs) => {
  for (const [id, text] of pairs) {
    const el = doc?.getElementById?.(id);
    if (el) el.textContent = text;
  }
};

function setButtonWithKeys(doc, btn, label, keys = []) {
  if (typeof doc?.createElement === 'function' && typeof btn.replaceChildren === 'function') {
    const nodes = [typeof doc.createTextNode === 'function' ? doc.createTextNode(`${label} `) : label];
    for (const k of keys) {
      const kbd = doc.createElement('kbd');
      kbd.textContent = k;
      nodes.push(kbd);
    }
    btn.replaceChildren(...nodes);
    return;
  }
  btn.textContent = keys.length > 0 ? `${label} [${keys.join(' / ')}]` : label;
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
  const nextBtn = doc?.getElementById?.('btn-next-sector');
  if (nextBtn) {
    const hasNext = Boolean(report.nextSector);
    nextBtn.classList?.toggle('is-hidden', !hasNext);
    if (hasNext) {
      nextBtn.textContent = report.nextSector.label;
      if (nextBtn.dataset) nextBtn.dataset.nextLevel = String(report.nextSector.level);
    }
  }
}

function formatUnlockBannerItems(progressDelta, cosmeticLocksEnabled) {
  const items = [];
  if (cosmeticLocksEnabled) {
    for (const k of progressDelta?.newlyUnlockedLiveries || []) {
      items.push(`LIVERY: ${ARWING_LIVERIES[k]?.label || k}`);
    }
    for (const k of progressDelta?.newlyUnlockedFinishes || []) {
      items.push(`FINISH: ${ARWING_FINISHES[k]?.label || k}`);
    }
  }
  for (const k of progressDelta?.newlyUnlockedMedals || []) {
    items.push(`MEDAL: ${MEDAL_LABELS[k] || k}`);
  }
  return items;
}

/**
 * Exclusive DOM owner for Screens 07 & 08 (Mission Victory / Defeat Reports).
 * @param {object} [opts] Controller dependencies.
 * @param {Document|null} [opts.doc] DOM document (defaults to global `document` when available).
 * @param {Storage} [opts.storage=globalThis.localStorage] Local storage for saved replay detection.
 * @param {() => boolean} [opts.hasSavedReplay] Predicate checking whether a local replay is available.
 * @param {boolean} [opts.cosmeticLocksEnabled=COSMETIC_LOCKS_ENABLED] Include livery/finish unlock notifications in `#end-unlocks-banner`.
 * @param {boolean} [opts.ghostChallengeEnabled=GHOST_CHALLENGE_ENABLED] Show Ghost Challenge buttons and result badge.
 * @returns {EndScreenController}
 */
export function createEndScreenController({
  doc = typeof document !== 'undefined' ? document : null,
  storage = globalThis.localStorage,
  hasSavedReplay = () => hasSavedLocalReplay(storage),
  cosmeticLocksEnabled = COSMETIC_LOCKS_ENABLED,
  ghostChallengeEnabled = GHOST_CHALLENGE_ENABLED,
} = {}) {
  let inTakeoverReport = false;

  function syncReplayButtons(forceHasReplay) {
    if (!doc) return;
    const hide =
      inTakeoverReport || !(typeof forceHasReplay === 'boolean' ? forceHasReplay : Boolean(hasSavedReplay()));
    const hideGhost = !ghostChallengeEnabled || hide;
    doc.getElementById('btn-end-watch-replay')?.classList?.toggle?.('is-hidden', hide);
    doc.getElementById('btn-end-save-ibr2')?.classList?.toggle?.('is-hidden', hide);
    doc.getElementById('btn-end-challenge-ghost')?.classList?.toggle?.('is-hidden', hideGhost);
    doc.getElementById('btn-end-copy-challenge')?.classList?.toggle?.('is-hidden', hideGhost);
  }

  function syncProgressBadges(progressDelta, ghostResult) {
    const recPill = doc?.getElementById?.('end-new-record');
    if (recPill) recPill.classList?.toggle?.('is-hidden', !progressDelta?.newBestScore);

    const banner = doc?.getElementById?.('end-unlocks-banner');
    if (banner) {
      const items = formatUnlockBannerItems(progressDelta, cosmeticLocksEnabled);
      banner.textContent = items.length > 0 ? `UNLOCKED — ${items.join(' · ')}` : '';
      banner.classList?.toggle?.('is-hidden', items.length === 0);
    }

    const ghostEl = doc?.getElementById?.('end-ghost-result');
    if (ghostEl) {
      if (ghostChallengeEnabled && ghostResult?.active) {
        const sign = ghostResult.delta >= 0 ? '+' : '-';
        const abs = String(Math.abs(Math.round(ghostResult.delta))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
        const label = ghostResult.beaten ? 'GHOST BEATEN' : 'GHOST AHEAD';
        ghostEl.textContent = `${label} (${sign}${abs})`;
        ghostEl.classList?.remove?.('is-hidden');
        ghostEl.classList?.toggle?.('is-win', Boolean(ghostResult.beaten));
        ghostEl.classList?.toggle?.('is-fail', !ghostResult.beaten);
      } else {
        ghostEl.textContent = '';
        ghostEl.classList?.add?.('is-hidden');
        ghostEl.classList?.remove?.('is-win', 'is-fail');
      }
    }
  }

  function syncCloudStatus(syncState) {
    if (inTakeoverReport) return;
    const el = doc?.getElementById?.('end-replay-sync-status');
    if (!el) return;
    const map = {
      uploading: ['CLOUD SYNCING…', ''],
      synced: ['CLOUD SYNCED', 'is-ok'],
      queued: [syncState?.offline === false ? 'CLOUD RETRY QUEUED' : 'OFFLINE · QUEUED', 'is-warn'],
      rejected: ['CLOUD SKIPPED', 'is-warn'],
    };
    const info = map[syncState?.status || 'idle'];
    if (!info) {
      el.textContent = '';
      el.classList?.add?.('is-hidden');
      return;
    }
    el.textContent = info[0];
    el.classList?.remove?.('is-hidden');
    el.classList?.toggle?.('is-ok', info[1] === 'is-ok');
    el.classList?.toggle?.('is-warn', info[1] === 'is-warn');
  }

  function show({ victory, showRetry, report, progressDelta = null, ghostResult = null }) {
    if (!doc) return;
    const { rank: r, stats: s, breakdown: b } = report;
    setTexts(doc, [
      ['end-eyebrow', report.eyebrow],
      ['end-title', report.title],
      ['end-summary', report.subtitle],
      ...(victory
        ? [
            ['end-rank-badge', r.letter],
            ['end-rank-title', r.title],
            ['end-rank-criteria', r.ratingLine],
            ['end-stat-time', s.timeStr],
            ['end-stat-kills', s.kills],
            ['end-stat-acc', s.accuracyStr],
            ['end-stat-dmg', s.damageStr],
            ['end-stat-bombs', s.bombsLeftStr],
            ['end-stat-score', s.scoreStr],
            ['end-bd-base-lbl', b.baseLabel],
            ['end-bd-base-val', b.baseText],
            ['end-bd-combo-lbl', b.comboLabel],
            ['end-bd-combo-val', b.comboText],
            ['end-bd-deflect-lbl', b.deflectLabel],
            ['end-bd-deflect-val', b.deflectText],
            ['end-bd-nohit-val', b.noHitText],
            ['end-bd-bombs-lbl', b.bombsLabel],
            ['end-bd-bombs-val', b.bombsText],
            ['end-bd-boss-val', b.bossText],
            ['end-bd-total-val', b.totalText],
          ]
        : [
            ['end-tip-text', report.tip],
            ['end-fail-time', s.timeStr],
            ['end-fail-kills', s.kills],
            ['end-fail-combo', s.comboStr],
            ['end-fail-score', s.scoreStr],
          ]),
    ]);
    const card = doc.getElementById('end-report-card');
    card?.classList?.toggle('ok', Boolean(victory));
    card?.classList?.toggle('bad', !victory);
    const wasTakeover = inTakeoverReport;
    inTakeoverReport = Boolean(report.takeoverMode);
    card?.classList?.toggle('is-takeover', inTakeoverReport);
    const syncEl = doc.getElementById('end-replay-sync-status');
    if (inTakeoverReport && syncEl) {
      syncEl.textContent = 'UNRANKED · PRACTICE (NO CLOUD)';
      syncEl.classList?.remove?.('is-hidden', 'is-ok');
      syncEl.classList?.add?.('is-warn');
    } else if (wasTakeover && syncEl) {
      syncEl.textContent = '';
      syncEl.classList?.add?.('is-hidden');
      syncEl.classList?.remove?.('is-ok', 'is-warn');
    }
    doc.getElementById('end-victory-body')?.classList?.toggle('is-hidden', !victory);
    doc.getElementById('end-defeat-body')?.classList?.toggle('is-hidden', Boolean(victory));
    updateEndScreenButtons(doc, showRetry, report);
    syncProgressBadges(progressDelta, ghostResult);
    syncReplayButtons();
    const endEl = doc.getElementById('end-screen');
    if (endEl) {
      endEl.classList.toggle('defeat', !victory);
      endEl.classList.toggle('victory', Boolean(victory));
      endEl.classList.add('active');
      endEl.setAttribute?.('aria-hidden', 'false');
    }
    doc.getElementById(showRetry ? 'btn-retry-sector' : 'btn-replay')?.focus?.();
  }

  function hide() {
    inTakeoverReport = false;
    if (!doc) return;
    const endEl = doc.getElementById('end-screen');
    endEl?.classList?.remove('active', 'victory', 'defeat');
    endEl?.setAttribute?.('aria-hidden', 'true');
    doc.getElementById('btn-retry-sector')?.classList?.add('is-hidden');
  }

  return { show, hide, syncReplayButtons, syncCloudStatus };
}
