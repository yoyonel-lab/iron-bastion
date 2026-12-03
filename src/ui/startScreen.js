import { CMD } from '../core/commandBus.js';
import { detectAzertyLayout } from '../core/keyboardLayout.js';
import { getGamepadGlyphs } from '../core/gamepadProfile.js';
import { hasSavedLocalReplay } from '../core/replayFormat.js';
import { navigateStartGrid, START_ALL_IDS } from './menuNav.js';

const STORAGE_KEY = 'iron_bastion_progress_v1';

const SECTOR_TITLES = {
  1: 'THE CORRIDOR',
  2: 'RED CANYON',
  3: 'GUIANA AMAZON',
};

/**
 * Authoritative catalog of Mission Briefing targets (3 sectors + 3 direct boss assaults)
 * driving the live preview vignette, description, and primary CTA launch options.
 */
export const BRIEFING_CATALOG = Object.freeze({
  'btn-start-level1': Object.freeze({
    id: 'btn-start-level1',
    key: '1',
    eyebrow: 'MISSION BRIEFING — SECTOR 01',
    title: 'CORRIDOR RUN',
    descSegments: Object.freeze([
      ['text', 'Skim the sunlit offshore oil-rig corridor, thread the rig legs, intercept '],
      ['b', 'Venomian X-Foil squadrons'],
      ['text', ' — and shatter the dreadnought carrier '],
      ['b', 'Iron Bastion'],
      ['text', '.'],
    ]),
    previewSrc: 'assets/previews/sector-01-corridor.webp',
    previewAlt: 'Sector 01 Offshore Corridor preview',
    previewCode: 'SEC-01 // OCEAN',
    previewThreat: 'BOSS: IRON BASTION',
    launchOpts: false,
    isBoss: false,
  }),
  'btn-start-level2': Object.freeze({
    id: 'btn-start-level2',
    key: '2',
    eyebrow: 'MISSION BRIEFING — SECTOR 02',
    title: 'RED CANYON',
    descSegments: Object.freeze([
      ['text', 'Bank through sun-baked crimson gorges, weave past bridge pylons and '],
      ['b', 'flak gunships'],
      ['text', ' — then bring down the aerial dreadnought '],
      ['b', 'Goliath'],
      ['text', '.'],
    ]),
    previewSrc: 'assets/previews/sector-02-canyon.webp',
    previewAlt: 'Sector 02 Red Canyon preview',
    previewCode: 'SEC-02 // CANYON',
    previewThreat: 'BOSS: GOLIATH',
    launchOpts: Object.freeze({ startLevel: 2 }),
    isBoss: false,
  }),
  'btn-start-level3': Object.freeze({
    id: 'btn-start-level3',
    key: '3',
    eyebrow: 'MISSION BRIEFING — SECTOR 03',
    title: 'GUIANA AMAZON',
    descSegments: Object.freeze([
      ['text', 'Dive beneath the emerald rainforest canopy, dodge '],
      ['b', 'piranha swarms and river ambushes'],
      ['text', ' — and sever the spine coils of the '],
      ['b', 'Mecha-Boa'],
      ['text', '.'],
    ]),
    previewSrc: 'assets/previews/sector-03-amazon.webp',
    previewAlt: 'Sector 03 Guiana Amazon preview',
    previewCode: 'SEC-03 // AMAZON',
    previewThreat: 'BOSS: MECHA-BOA',
    launchOpts: Object.freeze({ startLevel: 3 }),
    isBoss: false,
  }),
  'btn-start-boss2': Object.freeze({
    id: 'btn-start-boss2',
    key: '4',
    eyebrow: 'BOSS ASSAULT — DIRECT DROP',
    title: 'GOLIATH',
    descSegments: Object.freeze([
      ['text', 'Direct orbital drop into Red Canyon airspace. Neutralize all '],
      ['b', '4 plasma thruster pods'],
      ['text', ' to crack open Goliath’s armored central core.'],
    ]),
    previewSrc: 'assets/previews/boss-02-goliath.webp',
    previewAlt: 'Goliath aerial dreadnought boss preview',
    previewCode: 'BOSS // CANYON',
    previewThreat: 'AERIAL DREADNOUGHT',
    launchOpts: Object.freeze({ startLevel: 2, jumpToBoss: true }),
    isBoss: true,
  }),
  'btn-start-boss3': Object.freeze({
    id: 'btn-start-boss3',
    key: '5',
    eyebrow: 'BOSS ASSAULT — DIRECT DROP',
    title: 'MECHA-BOA',
    descSegments: Object.freeze([
      ['text', 'Direct strike over the Guiana lagoon. Shatter all '],
      ['b', '4 spine reactor coils'],
      ['text', ' as the serpentine Leviathan lunges from the depths.'],
    ]),
    previewSrc: 'assets/previews/boss-03-boa.webp',
    previewAlt: 'Mecha-Boa serpentine boss preview',
    previewCode: 'BOSS // AMAZON',
    previewThreat: 'SERPENT LEVIATHAN',
    launchOpts: Object.freeze({ startLevel: 3, jumpToBoss: true }),
    isBoss: true,
  }),
  'btn-start-boss': Object.freeze({
    id: 'btn-start-boss',
    key: '6',
    eyebrow: 'BOSS ASSAULT — DIRECT DROP',
    title: 'IRON BASTION',
    descSegments: Object.freeze([
      ['text', 'Direct assault on the offshore flagship. Destroy all '],
      ['b', '4 shield generator domes'],
      ['text', ' before firing inside the exposed Bridge Core.'],
    ]),
    previewSrc: 'assets/previews/boss-01-bastion.webp',
    previewAlt: 'Iron Bastion carrier boss preview',
    previewCode: 'BOSS // OCEAN',
    previewThreat: 'CARRIER FLAGSHIP',
    launchOpts: true,
    isBoss: true,
  }),
});

const BRIEFING_IDS = Object.freeze(Object.keys(BRIEFING_CATALOG));
const EMPTY_PROGRESS = Object.freeze({ lastRun: null, clearedSectors: [] });

function sanitizeProgress(raw) {
  if (!raw || typeof raw !== 'object') return { lastRun: null, clearedSectors: [] };
  const cleared = Array.isArray(raw.clearedSectors)
    ? [...new Set(raw.clearedSectors.map(Number).filter((n) => n === 1 || n === 2 || n === 3))].sort(
        (a, b) => a - b
      )
    : [];
  let lastRun = null;
  if (raw.lastRun && typeof raw.lastRun === 'object') {
    const outcome =
      raw.lastRun.outcome === 'victory' ? 'victory' : raw.lastRun.outcome === 'defeat' ? 'defeat' : null;
    const level = Number(raw.lastRun.level);
    const score = Math.max(0, Math.floor(Number(raw.lastRun.score) || 0));
    if (outcome && (level === 1 || level === 2 || level === 3)) {
      lastRun = { outcome, level, score };
    }
  }
  return { lastRun, clearedSectors: cleared };
}

/** Loads saved start-screen progress (last run + cleared sectors) safely from storage. */
export function loadStartProgress(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(STORAGE_KEY);
    if (!raw) return { ...EMPTY_PROGRESS, clearedSectors: [] };
    return sanitizeProgress(JSON.parse(raw));
  } catch {
    return { ...EMPTY_PROGRESS, clearedSectors: [] };
  }
}

/** Persists start-screen progress safely to storage. */
export function saveStartProgress(progress, storage = globalThis.localStorage) {
  const clean = sanitizeProgress(progress);
  try {
    storage?.setItem?.(STORAGE_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

/** Formats the secondary session-memory status line under the primary launch CTA. */
export function formatLastRunNote(lastRun) {
  if (!lastRun) return 'READY FOR SORTIE · SECTOR 01 CORRIDOR';
  const sectorName = SECTOR_TITLES[lastRun.level] || `SECTOR 0${lastRun.level}`;
  if (lastRun.outcome === 'defeat') {
    return `LAST RUN — FAILED · RETRY ${sectorName}`;
  }
  const scoreStr = String(Math.max(0, Math.floor(lastRun.score || 0))).padStart(6, '0');
  return `LAST RUN — SECTOR 0${lastRun.level} CLEARED · SCORE ${scoreStr}`;
}

/** Computes which sector is recommended next (first uncleared sector, or 1 if all cleared). */
export function resolveRecommendedSector(clearedSectors) {
  const cleared = new Set(clearedSectors || []);
  for (const level of [1, 2, 3]) {
    if (!cleared.has(level)) return level;
  }
  return 1;
}

function setKbdGroup(doc, containerId, labels) {
  const el = doc?.getElementById?.(containerId);
  if (!el || typeof doc.createElement !== 'function') return;
  if (typeof el.replaceChildren === 'function') {
    const nodes = labels.map((text) => {
      const kbd = doc.createElement('kbd');
      kbd.textContent = text;
      return kbd;
    });
    el.replaceChildren(...nodes);
  } else {
    el.textContent = labels.join(' ');
  }
}

function renderRichSegments(doc, container, segments) {
  if (!container) return;
  if (typeof doc?.createElement === 'function' && typeof container.replaceChildren === 'function') {
    const nodes = segments.map(([kind, text]) => {
      if (kind === 'b') {
        const b = doc.createElement('b');
        b.textContent = text;
        return b;
      }
      return typeof doc.createTextNode === 'function' ? doc.createTextNode(text) : text;
    });
    container.replaceChildren(...nodes);
    return;
  }
  container.textContent = segments.map(([, text]) => text).join('');
}

/** Applies AZERTY or QWERTY keycap labels to the Screen 01 Controls panel. */
export function applyStartKeycaps(doc, isAzerty) {
  setKbdGroup(doc, 'bf-steer-keys', isAzerty ? ['ZQSD', 'ARROWS'] : ['WASD', 'ZQSD', 'ARROWS']);
  setKbdGroup(doc, 'bf-roll-keys', isAzerty ? ['A', 'E', '×2'] : ['Q', 'E', '×2']);
}

/**
 * Manages the Screen 01 Briefing start screen: audio/input status chips,
 * settings trigger, AZERTY keycaps, live sector/boss preview & descriptions,
 * full keyboard grid navigation, and persistent last-run / sector progression.
 */
export function createStartScreenController({
  doc = globalThis.document,
  win = globalThis.window,
  nav = globalThis.navigator,
  storage = globalThis.localStorage,
  state = null,
  sound = null,
  ui = null,
  commandBus = null,
  isTouchEnabled = () => Boolean(doc?.body?.classList?.contains?.('touch-mode')),
  isGamepadActive = () => false,
  getGamepadFamily = () => state?.gamepadFamily || 'xbox',
  hasSavedReplay = () => hasSavedLocalReplay(storage),
} = {}) {
  let progress = loadStartProgress(storage);
  let padConnected = Boolean(isGamepadActive());
  let selectedBriefId = 'btn-start-level1';

  function syncBriefingPreviewImage(entry) {
    const imgEl = doc?.getElementById('brief-preview-img');
    if (!imgEl || imgEl.getAttribute?.('src') === entry.previewSrc) return;
    if (typeof imgEl.setAttribute === 'function') {
      imgEl.setAttribute('src', entry.previewSrc);
      imgEl.setAttribute('alt', entry.previewAlt);
      return;
    }
    imgEl.src = entry.previewSrc;
    imgEl.alt = entry.previewAlt;
  }

  function syncBriefingActiveCards(targetId) {
    for (let i = 0; i < BRIEFING_IDS.length; i++) {
      const id = BRIEFING_IDS[i];
      const el = doc?.getElementById(id);
      if (!el) continue;
      const on = id === targetId;
      el.classList?.toggle('is-brief-active', on);
      el.setAttribute?.('aria-current', on ? 'true' : 'false');
    }
  }

  function selectBriefingTarget(targetId) {
    const entry = BRIEFING_CATALOG[targetId];
    if (!entry) return selectedBriefId;
    selectedBriefId = targetId;

    const eyebrowEl = doc?.getElementById('brief-eyebrow');
    const titleEl = doc?.getElementById('brief-title');
    const descEl = doc?.getElementById('brief-desc');
    const frameEl = doc?.getElementById('brief-preview-frame');
    const codeEl = doc?.getElementById('brief-preview-code');
    const threatEl = doc?.getElementById('brief-preview-threat');
    const keyEl = doc?.getElementById('btn-play-key');

    if (eyebrowEl) {
      eyebrowEl.textContent = entry.eyebrow;
      eyebrowEl.classList?.toggle('is-boss', entry.isBoss);
    }
    if (titleEl) titleEl.textContent = entry.title;
    renderRichSegments(doc, descEl, entry.descSegments);
    syncBriefingPreviewImage(entry);
    frameEl?.classList?.toggle('is-boss', entry.isBoss);
    if (codeEl) codeEl.textContent = entry.previewCode;
    if (threatEl) threatEl.textContent = entry.previewThreat;
    if (keyEl) keyEl.textContent = entry.key;
    syncBriefingActiveCards(targetId);
    return selectedBriefId;
  }

  function getSelectedLaunchOpts() {
    return BRIEFING_CATALOG[selectedBriefId]?.launchOpts ?? false;
  }

  function renderProgress() {
    const noteEl = doc?.getElementById('last-run-note');
    if (noteEl) {
      noteEl.textContent = formatLastRunNote(progress.lastRun);
      noteEl.classList.toggle('is-fail', progress.lastRun?.outcome === 'defeat');
      noteEl.classList.toggle('is-win', progress.lastRun?.outcome === 'victory');
    }
    const cleared = new Set(progress.clearedSectors);
    const rec = resolveRecommendedSector(progress.clearedSectors);
    for (const level of [1, 2, 3]) {
      const badge = doc?.getElementById(`sector-badge-${level}`);
      if (!badge) continue;
      if (cleared.has(level)) {
        badge.textContent = 'CLEARED';
        badge.classList.remove('is-hidden');
        badge.classList.add('is-cleared');
      } else if (level === rec) {
        badge.textContent = 'RECOMMENDED';
        badge.classList.remove('is-hidden');
        badge.classList.remove('is-cleared');
      } else {
        badge.textContent = '';
        badge.classList.add('is-hidden');
        badge.classList.remove('is-cleared');
      }
    }
  }

  function syncAudioChips() {
    const bgmOn = typeof sound?.isBgmEnabled === 'function' ? Boolean(sound.isBgmEnabled()) : true;
    const sfxOn = typeof sound?.isMuted === 'function' ? !sound.isMuted() : true;

    const bgmChip = doc?.getElementById('bf-bgm-chip');
    if (bgmChip) {
      bgmChip.textContent = bgmOn ? 'BGM : ON' : 'BGM : OFF';
      bgmChip.classList.toggle('cy', bgmOn);
      bgmChip.setAttribute?.('aria-pressed', String(bgmOn));
    }
    const sfxChip = doc?.getElementById('bf-sfx-chip');
    if (sfxChip) {
      sfxChip.textContent = sfxOn ? 'SFX : ON' : 'SFX : OFF';
      sfxChip.classList.toggle('cy', sfxOn);
      sfxChip.setAttribute?.('aria-pressed', String(sfxOn));
    }
  }

  function syncInputChip() {
    const chip = doc?.getElementById('bf-input-chip');
    const padOn = Boolean(padConnected || isGamepadActive());
    const glyphs = getGamepadGlyphs(getGamepadFamily());
    if (chip) {
      let label = 'KEYBOARD';
      if (padOn) label = glyphs.chipLabel;
      else if (isTouchEnabled()) label = 'TOUCH';
      else if (state?.mouseAim) label = 'MOUSE AIM';
      chip.textContent = label;
    }
    setKbdGroup(doc, 'bf-aim-keys', state?.mouseAim ? ['MOUSE ON', 'M OFF'] : ['KEY / STICK', 'M MOUSE']);
    setKbdGroup(doc, 'bf-gamepad-keys', ['STICK', glyphs.briefingFaces, glyphs.briefingShoulders]);
  }

  function syncReplayButtons() {
    const watchBtn = doc?.getElementById?.('btn-watch-last-replay');
    if (watchBtn) watchBtn.classList?.toggle?.('is-hidden', !hasSavedReplay());
  }

  function syncCloudBadge(count) {
    const badge = doc?.getElementById?.('my-replays-badge');
    if (!badge) return;
    const n = Number.isFinite(count) ? Math.max(0, count | 0) : 0;
    badge.textContent = n > 0 ? String(n) : '';
    badge.classList?.toggle?.('is-hidden', n <= 0);
  }

  function showReplayNotice(text) {
    const noteEl = doc?.getElementById?.('last-run-note');
    if (!noteEl) return;
    noteEl.textContent = text;
    noteEl.classList?.add?.('is-fail');
    noteEl.classList?.remove?.('is-win');
  }

  function syncAll() {
    syncAudioChips();
    syncInputChip();
    renderProgress();
    syncReplayButtons();
    selectBriefingTarget(selectedBriefId);
  }

  function recordMissionEnd({ victory, level = 1, score = 0 } = {}) {
    const lvl = level === 2 || level === 3 ? level : 1;
    const cleared = new Set(progress.clearedSectors);
    if (victory) cleared.add(lvl);
    progress = saveStartProgress(
      {
        lastRun: { outcome: victory ? 'victory' : 'defeat', level: lvl, score },
        clearedSectors: [...cleared],
      },
      storage
    );
    renderProgress();
    return progress;
  }

  function handleStartNavKey(e) {
    const target = navigateStartGrid(doc, e.code, { shiftKey: e.shiftKey, sound });
    if (target) {
      e.preventDefault();
      if (target.id in BRIEFING_CATALOG) selectBriefingTarget(target.id);
      return true;
    }
    if (e.code === 'Enter' || e.code === 'Space') {
      const active = doc?.activeElement;
      if (active && START_ALL_IDS.includes(active.id) && typeof active.click === 'function') {
        e.preventDefault();
        active.click();
        return true;
      }
    }
    return false;
  }

  function navigateGamepad(dx, dy) {
    let code = null;
    if (dy > 0) code = 'ArrowDown';
    else if (dy < 0) code = 'ArrowUp';
    else if (dx > 0) code = 'ArrowRight';
    else if (dx < 0) code = 'ArrowLeft';
    if (!code) return null;
    const target = navigateStartGrid(doc, code, { sound });
    if (target && target.id in BRIEFING_CATALOG) selectBriefingTarget(target.id);
    return target;
  }

  function activateGamepad() {
    const active = doc?.activeElement;
    if (active && START_ALL_IDS.includes(active.id) && typeof active.click === 'function') {
      active.click();
      return true;
    }
    return false;
  }

  function bindEvents() {
    const bgmChip = doc?.getElementById('bf-bgm-chip');
    if (bgmChip) {
      bgmChip.addEventListener('click', () => {
        if (commandBus?.hasHandler?.(CMD.AUDIO_TOGGLE_BGM)) {
          commandBus.dispatch(CMD.AUDIO_TOGGLE_BGM);
          return;
        }
        const on = sound?.toggleBgm();
        const hudPill = doc.getElementById('bgm-pill');
        if (hudPill && typeof on === 'boolean') hudPill.textContent = on ? 'BGM: ON' : 'BGM: OFF';
        syncAudioChips();
      });
    }

    const sfxChip = doc?.getElementById('bf-sfx-chip');
    if (sfxChip) {
      sfxChip.addEventListener('click', () => {
        if (commandBus?.hasHandler?.(CMD.AUDIO_TOGGLE_MUTE)) {
          commandBus.dispatch(CMD.AUDIO_TOGGLE_MUTE);
          return;
        }
        const on = sound?.toggleMute();
        const hudPill = doc.getElementById('sfx-pill');
        if (hudPill && typeof on === 'boolean') hudPill.textContent = on ? 'SFX: ON' : 'SFX: OFF';
        syncAudioChips();
      });
    }

    const settingsChip = doc?.getElementById('bf-settings-chip');
    if (settingsChip) {
      settingsChip.addEventListener('click', () => {
        if (commandBus?.hasHandler?.(CMD.SETTINGS_TOGGLE)) commandBus.dispatch(CMD.SETTINGS_TOGGLE);
        else ui?.toggleSettings();
      });
    }

    const inputChip = doc?.getElementById('bf-input-chip');
    if (inputChip) {
      inputChip.addEventListener('click', () => {
        if (!state || isTouchEnabled()) return;
        if (commandBus?.hasHandler?.(CMD.INPUT_TOGGLE_MOUSE_AIM)) {
          commandBus.dispatch(CMD.INPUT_TOGGLE_MOUSE_AIM);
          return;
        }
        state.mouseAim = !state.mouseAim;
        const hudPill = doc.getElementById('input-mode-pill');
        if (hudPill) hudPill.textContent = state.mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD';
        syncInputChip();
      });
    }

    for (let i = 0; i < BRIEFING_IDS.length; i++) {
      const id = BRIEFING_IDS[i];
      const el = doc?.getElementById(id);
      if (!el) continue;
      el.addEventListener('mouseenter', () => selectBriefingTarget(id));
      el.addEventListener('focus', () => selectBriefingTarget(id));
    }

    win?.addEventListener('gamepadconnected', () => {
      padConnected = true;
      syncInputChip();
    });
    win?.addEventListener('gamepaddisconnected', () => {
      padConnected = false;
      syncInputChip();
    });

    doc
      ?.getElementById('start-screen')
      ?.addEventListener('pointerdown', () => sound?.init?.(), { once: true, passive: true });
  }

  detectAzertyLayout(nav, (isAz) => applyStartKeycaps(doc, isAz));
  bindEvents();
  syncAll();

  return {
    syncAll,
    syncAudioChips,
    syncInputChip,
    syncReplayButtons,
    syncCloudBadge,
    showReplayNotice,
    renderProgress,
    recordMissionEnd,
    selectBriefingTarget,
    getSelectedLaunchOpts,
    getSelectedBriefId: () => selectedBriefId,
    handleStartNavKey,
    navigateGamepad,
    activateGamepad,
    getProgress: () => ({ lastRun: progress.lastRun, clearedSectors: [...progress.clearedSectors] }),
  };
}
