import test from 'node:test';
import assert from 'node:assert/strict';
import { COSMETIC_LOCKS_ENABLED, GHOST_CHALLENGE_ENABLED } from '../src/core/featureFlags.js';
import { RECORDS_STORAGE_KEY, UNLOCKS_STORAGE_KEY, LEGACY_PROGRESS_STORAGE_KEY } from '../src/core/storageKeys.js';
import {
  RANK_ORDER,
  LIVERY_UNLOCK_RULES,
  FINISH_UNLOCK_RULES,
  MEDAL_CATALOG,
  loadPlayerRecords,
  savePlayerRecords,
  loadPlayerUnlocks,
  savePlayerUnlocks,
  evaluateUnlocks,
  recordMissionOutcome,
  isLiveryUnlocked,
  isFinishUnlocked,
  getLiveryUnlockHint,
  getFinishUnlockHint,
} from '../src/core/playerProgress.js';
import { createDomMock } from './helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import { createSettingsStore } from '../src/core/settingsStore.js';
import { initSettingsAndProfiler } from '../src/ui/settingsPanel.js';

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

function attachAttrs(el) {
  el._attrs = new Map();
  el.setAttribute = (k, v) => el._attrs.set(k, String(v));
  el.getAttribute = (k) => el._attrs.get(k) ?? null;
  el.click = () => el.dispatchEvent({ type: 'click', target: el });
  return el;
}

test('playerProgress exports frozen catalogs, RANK_ORDER, and default unlocks', () => {
  assert.equal(COSMETIC_LOCKS_ENABLED, false);
  assert.equal(GHOST_CHALLENGE_ENABLED, false);
  assert.deepEqual(RANK_ORDER, { C: 1, B: 2, A: 3, S: 4 });
  assert.deepEqual(Object.keys(LIVERY_UNLOCK_RULES), [
    'STEALTH',
    'STAR_WOLF',
    'EMERALD_VIPER',
    'CRIMSON_ACE',
    'VALKYRIE',
  ]);
  assert.deepEqual(Object.keys(FINISH_UNLOCK_RULES), ['MATTE', 'METALLIC']);
  assert.equal(MEDAL_CATALOG.length, 6);

  const storage = makeMemoryStorage();
  const unlocks = loadPlayerUnlocks(storage);
  assert.equal(isLiveryUnlocked('CORNERIA', unlocks), true);
  assert.equal(isLiveryUnlocked('CUSTOM', unlocks), true);
  assert.equal(isFinishUnlocked('SATIN', unlocks), true);
  for (const k of Object.keys(LIVERY_UNLOCK_RULES)) {
    assert.equal(isLiveryUnlocked(k, unlocks), false, `${k} should be locked initially`);
    assert.equal(isLiveryUnlocked(k, unlocks, { bypassUnlocks: true }), true);
    assert.ok(getLiveryUnlockHint(k).length > 0);
  }
  for (const k of Object.keys(FINISH_UNLOCK_RULES)) {
    assert.equal(isFinishUnlocked(k, unlocks), false, `${k} should be locked initially`);
    assert.equal(isFinishUnlocked(k, unlocks, { bypassUnlocks: true }), true);
    assert.ok(getFinishUnlockHint(k).length > 0);
  }
  assert.equal(isLiveryUnlocked('UNKNOWN_KEY', unlocks), false);
  assert.equal(isFinishUnlocked('UNKNOWN_KEY', unlocks), false);
  assert.equal(getLiveryUnlockHint('CORNERIA'), '');
  assert.equal(getFinishUnlockHint('SATIN'), '');
});

test('non-destructive migration from legacy iron_bastion_progress_v1 when records absent', () => {
  const legacy = {
    clearedSectors: [1, 2, 99, 'bad'],
    lastRun: { outcome: 'victory', level: 2, score: 42500 },
  };
  const storage = makeMemoryStorage({
    [LEGACY_PROGRESS_STORAGE_KEY]: JSON.stringify(legacy),
  });
  const records = loadPlayerRecords(storage);
  assert.equal(records.sectors[1].clears, 1);
  assert.equal(records.sectors[2].clears, 1);
  assert.equal(records.sectors[2].bestScore, 42500);
  assert.equal(records.totals.clears, 2);
  assert.equal(records.lastRun.level, 2);
  // Legacy key untouched (non-destructive)
  assert.ok(storage.getItem(LEGACY_PROGRESS_STORAGE_KEY));

  // Unlocks automatically reflect migrated clears
  const unlocks = loadPlayerUnlocks(storage, records);
  assert.equal(isLiveryUnlocked('STEALTH', unlocks), true);
  assert.equal(isLiveryUnlocked('EMERALD_VIPER', unlocks), true);
  assert.equal(isFinishUnlocked('MATTE', unlocks), true);
  assert.ok(unlocks.medals.includes('FIRST_CLEAR'));
});

test('corrupt JSON, prototype pollution, NaN/negatives, and throwing storage fail safely', () => {
  const corrupt = makeMemoryStorage({
    [RECORDS_STORAGE_KEY]: '{not-valid-json',
    [UNLOCKS_STORAGE_KEY]: '{"liveries":["STEALTH","__proto__","constructor"]}',
  });
  const r = loadPlayerRecords(corrupt);
  assert.equal(r.totals.runs, 0);
  const u = loadPlayerUnlocks(corrupt, r);
  assert.ok(u.liveries.includes('CORNERIA'));
  assert.ok(u.liveries.includes('STEALTH'));
  assert.ok(!u.liveries.includes('__proto__'));
  assert.ok(!u.liveries.includes('constructor'));

  const polluted = JSON.parse(
    '{"sectors":{"1":{"bestScore":-50,"clears":"NaN","deflects":5},"__proto__":{"bestScore":99999}},"totals":{"runs":-3}}'
  );
  const s = makeMemoryStorage({ [RECORDS_STORAGE_KEY]: JSON.stringify(polluted) });
  const r2 = loadPlayerRecords(s);
  assert.equal(r2.sectors[1].bestScore, 0);
  assert.equal(r2.sectors[1].clears, 0);
  assert.equal(r2.sectors[1].deflects, 5);
  assert.equal(r2.totals.runs, 0);

  const throwing = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(loadPlayerRecords(throwing).totals.runs, 0);
  assert.equal(savePlayerRecords(r2, throwing).sectors[1].deflects, 5);
  assert.ok(savePlayerUnlocks(u, throwing).liveries.includes('CORNERIA'));
});

test('all 6 liveries, 3 finishes, and 6 medals unlock accurately and monotonically', () => {
  const storage = makeMemoryStorage();

  // Sector 1 clear (Rank B, 10 deflects) -> STEALTH, STAR_WOLF, MATTE, FIRST_CLEAR
  const d1 = recordMissionOutcome(
    {
      victory: true,
      level: 1,
      score: 30000,
      rank: 'B',
      bestCombo: 3,
      kills: 25,
      deflects: 10,
      noHit: false,
      noBombBoss: false,
    },
    storage
  );
  assert.equal(d1.newBestScore, true);
  assert.equal(d1.newBestRank, true);
  assert.deepEqual([...d1.newlyUnlockedLiveries].sort(), ['STAR_WOLF', 'STEALTH']);
  assert.deepEqual(d1.newlyUnlockedFinishes, ['MATTE']);
  assert.deepEqual(d1.newlyUnlockedMedals, ['FIRST_CLEAR']);

  // Sector 2 clear (Rank A, no-bomb boss, 5 more deflects => 15 total) -> EMERALD_VIPER, METALLIC, NO_BOMB_BOSS, DEFLECT_ACE
  const d2 = recordMissionOutcome(
    {
      victory: true,
      level: 2,
      score: 45000,
      rank: 'A',
      bestCombo: 4,
      kills: 30,
      deflects: 5,
      noBombBoss: true,
    },
    storage
  );
  assert.deepEqual(d2.newlyUnlockedLiveries, ['EMERALD_VIPER']);
  assert.deepEqual(d2.newlyUnlockedFinishes, ['METALLIC']);
  assert.deepEqual([...d2.newlyUnlockedMedals].sort(), ['DEFLECT_ACE', 'NO_BOMB_BOSS']);

  // Sector 3 clear (Rank S, No-Hit, campaignComplete) -> CRIMSON_ACE, VALKYRIE, CAMPAIGN_ACE, RANK_S_STAR_ACE, NO_HIT_PILOT
  const d3 = recordMissionOutcome(
    {
      victory: true,
      level: 3,
      score: 61150,
      rank: 'S',
      bestCombo: 4,
      noHit: true,
      campaignComplete: true,
    },
    storage
  );
  assert.deepEqual([...d3.newlyUnlockedLiveries].sort(), ['CRIMSON_ACE', 'VALKYRIE']);
  assert.deepEqual(d3.newlyUnlockedFinishes, []);
  assert.deepEqual([...d3.newlyUnlockedMedals].sort(), ['CAMPAIGN_ACE', 'NO_HIT_PILOT', 'RANK_S_STAR_ACE']);
  assert.equal(d3.unlocks.liveries.length, 6);
  assert.equal(d3.unlocks.finishes.length, 3);
  assert.equal(d3.unlocks.medals.length, 6);

  // Lower score/rank run preserves best score/rank and never revokes unlocks (monotonic union)
  const d4 = recordMissionOutcome({ victory: true, level: 3, score: 12000, rank: 'C' }, storage);
  assert.equal(d4.newBestScore, false);
  assert.equal(d4.newBestRank, false);
  assert.equal(d4.records.sectors[3].bestScore, 61150);
  assert.equal(d4.records.sectors[3].bestRank, 'S');
  assert.equal(d4.unlocks.liveries.length, 6);

  // evaluateUnlocks union with empty records keeps existing unlocks
  const kept = evaluateUnlocks({}, d4.unlocks);
  assert.equal(kept.liveries.length, 6);
  assert.equal(kept.finishes.length, 3);
  assert.equal(kept.medals.length, 6);
});

test('settingsPanel unlocks cosmetics by default and enforces locks when bypassUnlocks is false', () => {
  createDomMock();
  const prevQsa = document.querySelectorAll;
  const setupMockButtons = () => {
    const { makeEl, presetBtns } = createDomMock();
    const corneriaBtn = attachAttrs(makeEl('button'));
    corneriaBtn.dataset.livery = 'CORNERIA';
    const stealthBtn = attachAttrs(makeEl('button'));
    stealthBtn.dataset.livery = 'STEALTH';

    const finGrp = attachAttrs(makeEl('div'));
    finGrp.dataset.setting = 'shipFinish';
    finGrp.dataset.type = 'str';
    const satinBtn = attachAttrs(makeEl('button'));
    satinBtn.dataset.val = 'SATIN';
    const metallicBtn = attachAttrs(makeEl('button'));
    metallicBtn.dataset.val = 'METALLIC';
    finGrp.querySelectorAll = (sel) => (sel === 'button[data-val]' ? [satinBtn, metallicBtn] : []);

    document.querySelectorAll = (sel) => {
      if (sel === '.preset-btn') return presetBtns;
      if (sel === '.livery-btn[data-livery]') return [corneriaBtn, stealthBtn];
      if (sel === '[data-setting]') return [finGrp];
      return [];
    };
    return { corneriaBtn, stealthBtn, metallicBtn };
  };

  try {
    // (a) Default runtime: COSMETIC_LOCKS_ENABLED === false => all liveries & finishes unlocked
    const defBtns = setupMockButtons();
    const defStorage = makeMemoryStorage();
    const defSettings = { ...defaultSettings, shipLivery: 'CORNERIA', shipFinish: 'SATIN' };
    const defStore = createSettingsStore(defSettings, { persist: () => {} });
    initSettingsAndProfiler({ settingsStore: defStore, storage: defStorage });

    assert.equal(defBtns.corneriaBtn.classList.contains('is-locked'), false);
    assert.equal(defBtns.stealthBtn.classList.contains('is-locked'), false);
    assert.equal(defBtns.stealthBtn.getAttribute('aria-disabled'), 'false');
    assert.equal(defBtns.metallicBtn.classList.contains('is-locked'), false);
    defBtns.stealthBtn.click();
    defBtns.metallicBtn.click();
    assert.equal(defSettings.shipLivery, 'STEALTH');
    assert.equal(defSettings.shipFinish, 'METALLIC');

    // (b) Explicit lock enforcement: bypassUnlocks: false preserves lock guards & refreshUnlocks
    const { corneriaBtn, stealthBtn, metallicBtn } = setupMockButtons();
    const storage = makeMemoryStorage();
    const settings = { ...defaultSettings, shipLivery: 'CORNERIA', shipFinish: 'SATIN' };
    const store = createSettingsStore(settings, { persist: () => {} });
    const panel = initSettingsAndProfiler({ settingsStore: store, storage, bypassUnlocks: false });

    assert.equal(corneriaBtn.classList.contains('is-locked'), false);
    assert.equal(stealthBtn.classList.contains('is-locked'), true);
    assert.equal(stealthBtn.getAttribute('aria-disabled'), 'true');
    assert.equal(stealthBtn.dataset.unlockHint, 'Clear Sector 01');
    assert.equal(metallicBtn.classList.contains('is-locked'), true);

    // Locked clicks must NOT mutate settings
    stealthBtn.click();
    metallicBtn.click();
    assert.equal(settings.shipLivery, 'CORNERIA');
    assert.equal(settings.shipFinish, 'SATIN');

    // After unlocking via outcome + refreshUnlocks, clicks succeed
    const delta = recordMissionOutcome({ victory: true, level: 1, score: 25000, rank: 'A' }, storage);
    panel.refreshUnlocks(delta.unlocks);
    assert.equal(stealthBtn.classList.contains('is-locked'), false);
    assert.equal(metallicBtn.classList.contains('is-locked'), false);
    stealthBtn.click();
    metallicBtn.click();
    assert.equal(settings.shipLivery, 'STEALTH');
    assert.equal(settings.shipFinish, 'METALLIC');
  } finally {
    document.querySelectorAll = prevQsa;
  }
});

test('clearedIntermediateSectors records S1 & S2 clears during full S1->S3 campaign victory', () => {
  const storage = makeMemoryStorage();
  const delta = recordMissionOutcome(
    {
      victory: true,
      level: 3,
      score: 248680,
      rank: 'A',
      bestCombo: 4,
      clearedIntermediateSectors: [1, 2],
      campaignComplete: true,
    },
    storage
  );
  assert.equal(delta.records.sectors[1].clears, 1);
  assert.equal(delta.records.sectors[2].clears, 1);
  assert.equal(delta.records.sectors[3].clears, 1);
  assert.equal(delta.records.campaign.clears, 1);
  assert.ok(delta.unlocks.liveries.includes('STEALTH'));
  assert.ok(delta.unlocks.liveries.includes('EMERALD_VIPER'));
  assert.ok(delta.unlocks.liveries.includes('VALKYRIE'));
  assert.ok(delta.unlocks.medals.includes('CAMPAIGN_ACE'));
});

test('chained run defeat in S3 records S1 & S2 clears without marking campaign.clears', () => {
  const storage = makeMemoryStorage();
  const delta = recordMissionOutcome(
    {
      victory: false,
      level: 3,
      score: 112400,
      rank: 'B',
      bestCombo: 3,
      clearedIntermediateSectors: [1, 2],
      campaignComplete: false,
    },
    storage
  );
  assert.equal(delta.records.sectors[1].clears, 1);
  assert.equal(delta.records.sectors[2].clears, 1);
  assert.equal(delta.records.sectors[3].clears, 0);
  assert.equal(delta.records.campaign.clears, 0);
  assert.ok(delta.unlocks.liveries.includes('STEALTH'));
  assert.ok(delta.unlocks.liveries.includes('EMERALD_VIPER'));
  assert.ok(!delta.unlocks.medals.includes('CAMPAIGN_ACE'));
});

import { createEndScreenController } from '../src/ui/endScreen.js';
import { computeMissionReport } from '../src/ui/statusStrings.js';

test('endScreen syncProgressBadges renders new record, unlocks, ghost beaten/behind, and cloud status states', () => {
  createDomMock();
  const winReport = computeMissionReport({ victory: true, level: 1, score: 61150, bestCombo: 4 });
  const sampleDelta = {
    newBestScore: true,
    newlyUnlockedLiveries: ['STEALTH'],
    newlyUnlockedFinishes: ['MATTE'],
    newlyUnlockedMedals: ['FIRST_CLEAR'],
  };

  // (a) Default runtime: cosmeticLocksEnabled & ghostChallengeEnabled omitted -> false
  const defaultEndCtrl = createEndScreenController({ doc: document, hasSavedReplay: () => true });
  defaultEndCtrl.show({
    victory: true,
    showRetry: false,
    report: winReport,
    progressDelta: sampleDelta,
    ghostResult: { active: true, beaten: true, delta: 1250 },
  });
  const defaultBannerTxt = document.getElementById('end-unlocks-banner').textContent;
  assert.ok(defaultBannerTxt.includes('MEDAL:'));
  assert.ok(!defaultBannerTxt.includes('LIVERY:') && !defaultBannerTxt.includes('FINISH:'));
  assert.equal(document.getElementById('btn-end-challenge-ghost').classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('btn-end-copy-challenge').classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('end-ghost-result').classList.contains('is-hidden'), true);

  // (b) Explicit cosmeticLocksEnabled & ghostChallengeEnabled: true render LIVERY + FINISH + MEDAL & Ghost UI
  const endCtrl = createEndScreenController({
    doc: document,
    hasSavedReplay: () => true,
    cosmeticLocksEnabled: true,
    ghostChallengeEnabled: true,
  });
  endCtrl.show({
    victory: true,
    showRetry: false,
    report: winReport,
    progressDelta: sampleDelta,
    ghostResult: { active: true, beaten: true, delta: 1250 },
  });
  assert.equal(document.getElementById('end-new-record').classList.contains('is-hidden'), false);
  const bannerTxt = document.getElementById('end-unlocks-banner').textContent;
  assert.ok(bannerTxt.includes('LIVERY:') && bannerTxt.includes('FINISH:') && bannerTxt.includes('MEDAL:'));
  const ghostEl = document.getElementById('end-ghost-result');
  assert.ok(ghostEl.textContent.includes('GHOST BEATEN') && ghostEl.textContent.includes('+1 250'));
  assert.equal(ghostEl.classList.contains('is-win'), true);

  // Behind ghost + no unlocks
  const failReport = computeMissionReport({ victory: false, level: 1, score: 1200, bestCombo: 1 });
  endCtrl.show({
    victory: false,
    showRetry: true,
    report: failReport,
    progressDelta: {
      newBestScore: false,
      newlyUnlockedLiveries: [],
      newlyUnlockedFinishes: [],
      newlyUnlockedMedals: [],
    },
    ghostResult: { active: true, beaten: false, delta: -450 },
  });
  assert.equal(document.getElementById('end-new-record').classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('end-unlocks-banner').classList.contains('is-hidden'), true);
  assert.ok(ghostEl.textContent.includes('GHOST AHEAD') && ghostEl.textContent.includes('-450'));
  assert.equal(ghostEl.classList.contains('is-fail'), true);

  // Inactive ghost hides badge & cloud sync statuses cover all branches
  endCtrl.show({ victory: true, showRetry: false, report: winReport, progressDelta: null, ghostResult: null });
  assert.equal(ghostEl.classList.contains('is-hidden'), true);
  endCtrl.syncReplayButtons(false);
  assert.equal(document.getElementById('btn-end-challenge-ghost').classList.contains('is-hidden'), true);
  for (const st of [
    { status: 'uploading' },
    { status: 'synced' },
    { status: 'queued', offline: true },
    { status: 'queued', offline: false },
    { status: 'rejected' },
    { status: 'idle' },
  ]) {
    endCtrl.syncCloudStatus(st);
  }
  endCtrl.hide();
});

import { createReplayHistoryModal } from '../src/ui/replayHistoryModal.js';

test('replayHistoryModal omits Ghost row button by default and renders it when ghostChallengeEnabled is true', async () => {
  const { makeEl } = createDomMock();
  const sampleRow = {
    id: 'abcdef0123456789',
    sector_id: 1,
    score: 24000,
    outcome: 'VICTORY',
    sim_version: 2,
    duration_ms: 45000,
    created_at: '2026-12-30T20:00:00Z',
  };
  const findButtons = (root, cls) => {
    const out = [];
    const walk = (n) => {
      if (!n) return;
      if (
        n.classList?.contains?.(cls) ||
        String(n.className || '')
          .split(/\s+/)
          .includes(cls)
      )
        out.push(n);
      for (const ch of n.children || []) walk(ch);
    };
    walk(root);
    return out;
  };
  const mkNode = (tag) => {
    const el = attachAttrs(makeEl(tag));
    el.children = [];
    el.appendChild = (ch) => (el.children.push(ch), ch);
    el.replaceChildren = (...kids) => {
      el.children = kids;
    };
    return el;
  };
  const prevCreate = document.createElement;
  document.createElement = mkNode;
  try {
    let ghostClicks = 0;
    const listEl = document.getElementById('my-replays-list');
    listEl.children = [];
    listEl.replaceChildren = (...kids) => {
      listEl.children = kids;
    };
    // (a) Default (GHOST_CHALLENGE_ENABLED === false): 0 ghost buttons even with onGhostReplay handler
    const defaultModal = createReplayHistoryModal({
      doc: document,
      listReplays: async () => ({ ok: true, replays: [sampleRow], total: 1 }),
      onGhostReplay: () => ghostClicks++,
    });
    await defaultModal.refresh();
    assert.equal(findButtons(listEl, 'my-rep-play-btn').length, 1);
    assert.equal(findButtons(listEl, 'my-rep-ghost-btn').length, 0);

    // (b) Opt-in ghostChallengeEnabled: true renders and wires Ghost button
    const enabledModal = createReplayHistoryModal({
      doc: document,
      listReplays: async () => ({ ok: true, replays: [sampleRow], total: 1 }),
      onGhostReplay: () => ghostClicks++,
      ghostChallengeEnabled: true,
    });
    await enabledModal.refresh();
    const ghostBtns = findButtons(listEl, 'my-rep-ghost-btn');
    assert.equal(ghostBtns.length, 1);
    ghostBtns[0].click();
    assert.equal(ghostClicks, 1);
  } finally {
    document.createElement = prevCreate;
  }
});
