// @ts-check
import { CMD } from '../core/commandBus.js';
import { DEFAULT_KEY_BINDINGS } from '../core/keyBindings.js';
import { buildControlKeyBadges, detectAzertyLayout, isAzertyLocale } from '../core/keyboardLayout.js';
import { getGamepadGlyphs } from '../core/gamepadProfile.js';
import { hasSavedLocalReplay } from '../core/replayFormat.js';
import { navigateStartGrid, isStartControlId } from './menuNav.js';
import {
  buildSectorBriefingEntry,
  fetchSectorCatalog,
  getSectorCatalog,
  isValidSectorId,
  resolveSectorTitle,
  subscribeSectorCatalog,
} from './sectorCatalog.js';

import { LEGACY_PROGRESS_STORAGE_KEY } from '../core/storageKeys.js';
import { MEDAL_CATALOG, loadPlayerRecords, loadPlayerUnlocks } from '../core/playerProgress.js';

const STORAGE_KEY = LEGACY_PROGRESS_STORAGE_KEY;

const fmtSpaced = (n) =>
  String(Math.max(0, Math.floor(Number(n) || 0)))
    .padStart(6, '0')
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/**
 * Formats a per-sector record summary line for the Start Screen briefing panel.
 * @param {any} sectorRecord Sector record snapshot from `loadPlayerRecords`.
 * @returns {string}
 */
export function formatSectorRecordLine(sectorRecord) {
  if (!sectorRecord || !(sectorRecord.bestScore > 0 || sectorRecord.clears > 0)) return 'NO RECORD YET';
  const rank = sectorRecord.bestRank ? ` · RANK ${sectorRecord.bestRank}` : '';
  return `BEST ${fmtSpaced(sectorRecord.bestScore)}${rank}`;
}

/**
 * @typedef {object} StartProgressLastRun
 * @property {string} outcome
 * @property {number} level
 * @property {number} score
 */

/**
 * @typedef {object} StartProgress
 * @property {StartProgressLastRun|null} lastRun
 * @property {number[]} clearedSectors
 */
const parseSegs = (s) =>
  Object.freeze(
    s
      .split('*')
      .map((t, i) => [i % 2 ? 'b' : 'text', t])
      .filter(([, t]) => t.length > 0)
  );
const mkBrief = ([
  id,
  key,
  eyebrow,
  title,
  desc,
  img,
  previewAlt,
  previewCode,
  previewThreat,
  launchOpts,
  isBoss,
]) => [
  id,
  Object.freeze({
    id,
    key,
    eyebrow,
    title,
    descSegments: parseSegs(desc),
    previewSrc: `assets/previews/${img}`,
    previewAlt,
    previewCode,
    previewThreat,
    launchOpts: launchOpts && typeof launchOpts === 'object' ? Object.freeze(launchOpts) : launchOpts,
    isBoss,
  }),
];

/** Authoritative catalog of Mission Briefing targets (3 sectors + 3 direct boss assaults). */
export const BRIEFING_CATALOG = Object.freeze(
  Object.fromEntries(
    [
      [
        'btn-start-level1',
        '1',
        'MISSION BRIEFING — SECTOR 01',
        'CORRIDOR RUN',
        'Skim the sunlit offshore oil-rig corridor, thread the rig legs, intercept *Venomian X-Foil squadrons* — and shatter the dreadnought carrier *Iron Bastion*.',
        'sector-01-corridor.webp',
        'Sector 01 Offshore Corridor preview',
        'SEC-01 // OCEAN',
        'BOSS: IRON BASTION',
        false,
        false,
      ],
      [
        'btn-start-level2',
        '2',
        'MISSION BRIEFING — SECTOR 02',
        'RED CANYON',
        'Bank through sun-baked crimson gorges, weave past bridge pylons and *flak gunships* — then bring down the aerial dreadnought *Goliath*.',
        'sector-02-canyon.webp',
        'Sector 02 Red Canyon preview',
        'SEC-02 // CANYON',
        'BOSS: GOLIATH',
        { startLevel: 2 },
        false,
      ],
      [
        'btn-start-level3',
        '3',
        'MISSION BRIEFING — SECTOR 03',
        'GUIANA AMAZON',
        'Dive beneath the emerald rainforest canopy, dodge *piranha swarms and river ambushes* — and sever the spine coils of the *Mecha-Boa*.',
        'sector-03-amazon.webp',
        'Sector 03 Guiana Amazon preview',
        'SEC-03 // AMAZON',
        'BOSS: MECHA-BOA',
        { startLevel: 3 },
        false,
      ],
      [
        'btn-start-boss2',
        '4',
        'BOSS ASSAULT — DIRECT DROP',
        'GOLIATH',
        'Direct orbital drop into Red Canyon airspace. Neutralize all *4 plasma thruster pods* to crack open Goliath’s armored central core.',
        'boss-02-goliath.webp',
        'Goliath aerial dreadnought boss preview',
        'BOSS // CANYON',
        'AERIAL DREADNOUGHT',
        { startLevel: 2, jumpToBoss: true },
        true,
      ],
      [
        'btn-start-boss3',
        '5',
        'BOSS ASSAULT — DIRECT DROP',
        'MECHA-BOA',
        'Direct strike over the Guiana lagoon. Shatter all *4 spine reactor coils* as the serpentine Leviathan lunges from the depths.',
        'boss-03-boa.webp',
        'Mecha-Boa serpentine boss preview',
        'BOSS // AMAZON',
        'SERPENT LEVIATHAN',
        { startLevel: 3, jumpToBoss: true },
        true,
      ],
      [
        'btn-start-boss',
        '6',
        'BOSS ASSAULT — DIRECT DROP',
        'IRON BASTION',
        'Direct assault on the offshore flagship. Destroy all *4 shield generator domes* before firing inside the exposed Bridge Core.',
        'boss-01-bastion.webp',
        'Iron Bastion carrier boss preview',
        'BOSS // OCEAN',
        'CARRIER FLAGSHIP',
        true,
        true,
      ],
    ].map(mkBrief)
  )
);

const BRIEFING_IDS = Object.freeze(Object.keys(BRIEFING_CATALOG));
const EMPTY_PROGRESS = Object.freeze({ lastRun: null, clearedSectors: [] });

function sanitizeProgress(raw) {
  if (!raw || typeof raw !== 'object') return { lastRun: null, clearedSectors: [] };
  const clearedSectors = Array.isArray(raw.clearedSectors)
    ? [...new Set(raw.clearedSectors.map(Number).filter(isValidSectorId))].sort((a, b) => a - b)
    : [];
  let lastRun = null;
  if (raw.lastRun && typeof raw.lastRun === 'object') {
    const outcome =
      raw.lastRun.outcome === 'victory' ? 'victory' : raw.lastRun.outcome === 'defeat' ? 'defeat' : null;
    const level = Number(raw.lastRun.level);
    if (outcome && isValidSectorId(level))
      lastRun = { outcome, level, score: Math.max(0, Math.floor(Number(raw.lastRun.score) || 0)) };
  }
  return { lastRun, clearedSectors };
}

/**
 * Loads and sanitizes persistent mission progress from `localStorage` (fails soft on corrupt JSON or unavailable storage).
 * @param {Storage} [storage=globalThis.localStorage] Storage backend.
 * @returns {StartProgress}
 */
export function loadStartProgress(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(STORAGE_KEY);
    return raw ? sanitizeProgress(JSON.parse(raw)) : { ...EMPTY_PROGRESS, clearedSectors: [] };
  } catch {
    return { ...EMPTY_PROGRESS, clearedSectors: [] };
  }
}

/**
 * Sanitizes and persists mission progress to `localStorage`.
 * @param {Partial<StartProgress>|null|undefined} progress Progress object to persist.
 * @param {Storage} [storage=globalThis.localStorage] Storage backend.
 * @returns {StartProgress} Sanitized progress object.
 */
export function saveStartProgress(progress, storage = globalThis.localStorage) {
  const clean = sanitizeProgress(progress);
  try {
    storage?.setItem?.(STORAGE_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

/**
 * Formats the Start Screen `#last-run-note` status line from the most recent sortie summary.
 * @param {StartProgressLastRun|null|undefined} lastRun Last run summary.
 * @returns {string}
 */
export function formatLastRunNote(lastRun) {
  if (!lastRun) return 'READY FOR SORTIE · SECTOR 01 CORRIDOR';
  const lvlPad = String(lastRun.level).padStart(2, '0');
  if (lastRun.outcome === 'defeat') return `LAST RUN — FAILED · RETRY ${resolveSectorTitle(lastRun.level)}`;
  return `LAST RUN — SECTOR ${lvlPad} CLEARED · SCORE ${String(Math.max(0, Math.floor(lastRun.score || 0))).padStart(6, '0')}`;
}

/**
 * Picks the lowest uncleared sector from the active catalog, defaulting to `1` once all sectors are cleared.
 * @param {number[]|null|undefined} clearedSectors Cleared sector numbers.
 * @returns {number} Recommended sector level.
 */
export function resolveRecommendedSector(clearedSectors) {
  const cleared = new Set(clearedSectors || []);
  const ids = getSectorCatalog().map((e) => e.id);
  return ids.find((lvl) => !cleared.has(lvl)) ?? 1;
}

function setKbdGroup(doc, containerId, labels) {
  const el = doc?.getElementById?.(containerId);
  if (!el || typeof doc.createElement !== 'function') return;
  if (typeof el.replaceChildren === 'function')
    el.replaceChildren(...labels.map((t) => Object.assign(doc.createElement('kbd'), { textContent: t })));
  else el.textContent = labels.join(' ');
}

function renderRichSegments(doc, container, segments) {
  if (!container) return;
  if (typeof doc?.createElement === 'function' && typeof container.replaceChildren === 'function')
    return void container.replaceChildren(
      ...segments.map(([kind, text]) =>
        kind === 'b'
          ? Object.assign(doc.createElement('b'), { textContent: text })
          : typeof doc.createTextNode === 'function'
            ? doc.createTextNode(text)
            : text
      )
    );
  container.textContent = segments.map(([, text]) => text).join('');
}

/**
 * Updates Start Screen `<kbd>` keycap badges for steer, fire, roll, boost, nova, and photo bindings.
 * @param {Document} doc DOM document.
 * @param {boolean} isAzerty Whether AZERTY labels should be rendered.
 * @param {typeof DEFAULT_KEY_BINDINGS} [keyBindings=DEFAULT_KEY_BINDINGS] Active key binding map.
 * @returns {void}
 */
export function applyStartKeycaps(doc, isAzerty, keyBindings = DEFAULT_KEY_BINDINGS) {
  const b = buildControlKeyBadges(keyBindings, isAzerty);
  setKbdGroup(doc, 'bf-steer-keys', b.steer);
  setKbdGroup(doc, 'bf-fire-keys', b.fireStart);
  setKbdGroup(doc, 'bf-roll-keys', b.roll);
  setKbdGroup(doc, 'bf-boost-keys', b.boost);
  setKbdGroup(doc, 'bf-nova-keys', b.novaStart);
  setKbdGroup(doc, 'bf-photo-keys', b.photoStart);
}

/**
 * Screen 01 — Start Screen briefing, audio/input chips, mission progress & 2D keyboard/gamepad navigation controller.
 * @param {object} [opts] Controller dependencies.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @param {Window} [opts.win=globalThis.window] Window host.
 * @param {Navigator} [opts.nav=globalThis.navigator] Navigator host.
 * @param {Storage} [opts.storage=globalThis.localStorage] Progress/replay storage.
 * @param {any} [opts.state=null] Mutable app state.
 * @param {any} [opts.sound=null] Audio controller.
 * @param {any} [opts.ui=null] UI shell / modal fallback.
 * @param {any} [opts.commandBus=null] Command dispatcher.
 * @param {() => boolean} [opts.isTouchEnabled] Touch mode predicate.
 * @param {() => boolean} [opts.isGamepadActive] Gamepad active predicate.
 * @param {() => string} [opts.getGamepadFamily] Gamepad family getter.
 * @param {() => boolean} [opts.getGamepadGeneric] Generic USB adapter predicate.
 * @param {() => boolean} [opts.hasSavedReplay] Saved local replay predicate.
 * @returns {object} Start Screen controller API.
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
  getGamepadGeneric = () => Boolean(state?.gamepadGeneric),
  hasSavedReplay = () => hasSavedLocalReplay(storage),
} = {}) {
  const $ = (id) => doc?.getElementById?.(id);
  let progress = loadStartProgress(storage),
    records = loadPlayerRecords(storage),
    unlocks = loadPlayerUnlocks(storage, records),
    padConnected = Boolean(isGamepadActive()),
    selectedBriefId = 'btn-start-level1',
    isAzerty = isAzertyLocale(nav),
    currentKeyBindings = DEFAULT_KEY_BINDINGS;
  /** @type {Record<string, any>} */
  const dynamicBriefings = {};
  /** @type {Set<string>} */
  const boundDynamicIds = new Set();

  const getBriefingEntry = (id) => dynamicBriefings[id] || BRIEFING_CATALOG[id] || null;
  const getAllBriefingIds = () => [...BRIEFING_IDS, ...Object.keys(dynamicBriefings)];

  function syncBriefingPreviewImage(entry) {
    const img = $('brief-preview-img');
    if (!img || img.getAttribute?.('src') === entry.previewSrc) return;
    if (typeof img.setAttribute === 'function') {
      img.setAttribute('src', entry.previewSrc);
      img.setAttribute('alt', entry.previewAlt);
    } else Object.assign(img, { src: entry.previewSrc, alt: entry.previewAlt });
  }

  function selectBriefingTarget(targetId) {
    const entry = getBriefingEntry(targetId);
    if (!entry) return selectedBriefId;
    selectedBriefId = targetId;
    const setT = (id, t) => {
      const el = $(id);
      if (el) el.textContent = t;
      return el;
    };
    setT('brief-eyebrow', entry.eyebrow)?.classList?.toggle('is-boss', entry.isBoss);
    setT('brief-title', entry.title);
    renderRichSegments(doc, $('brief-desc'), entry.descSegments);
    syncBriefingPreviewImage(entry);
    $('brief-preview-frame')?.classList?.toggle('is-boss', entry.isBoss);
    setT('brief-preview-code', entry.previewCode);
    setT('brief-preview-threat', entry.previewThreat);
    setT('btn-play-key', entry.key);
    for (const id of getAllBriefingIds()) {
      const el = $(id);
      if (!el) continue;
      const on = id === targetId;
      el.classList?.toggle('is-brief-active', on);
      el.setAttribute?.('aria-current', on ? 'true' : 'false');
    }
    renderSectorRecord(targetId);
    return selectedBriefId;
  }

  function resolveBriefingSectorId(targetId) {
    const entry = getBriefingEntry(targetId);
    const opts = entry?.launchOpts;
    if (opts && typeof opts === 'object' && Number.isInteger(opts.startLevel)) return opts.startLevel;
    return 1;
  }

  function renderSectorRecord(targetId = selectedBriefId) {
    const recEl = $('bf-sector-record');
    if (recEl) {
      const lvl = resolveBriefingSectorId(targetId);
      const secRec = records?.sectors?.[lvl] || null;
      recEl.textContent = formatSectorRecordLine(secRec);
      recEl.classList?.toggle?.('has-record', Boolean(secRec && (secRec.bestScore > 0 || secRec.clears > 0)));
    }
    const medalEl = $('bf-medals-counter');
    if (medalEl) {
      const count = Array.isArray(unlocks?.medals) ? unlocks.medals.length : 0;
      medalEl.textContent = `MEDALS ${count}/${MEDAL_CATALOG.length}`;
    }
  }

  function createDynamicSectorCard(entry) {
    const card = doc.createElement('button');
    card.id = `btn-start-level${entry.id}`;
    card.type = 'button';
    card.className = 'mission-card cut';
    card.setAttribute?.('data-sector', String(entry.id));
    if (card.dataset) card.dataset.sector = String(entry.id);
    const badge = doc.createElement('span');
    badge.className = 'rec is-hidden';
    badge.id = `sector-badge-${entry.id}`;
    const tag = doc.createElement('div');
    tag.className = 'tag';
    const keyHint = entry.id <= 3 ? ` · KEY ${entry.id}` : '';
    tag.textContent = `SECTOR ${String(entry.id).padStart(2, '0')}${keyHint}`;
    const heading = doc.createElement('h3');
    heading.textContent = entry.cardTitle || entry.title;
    const diff = doc.createElement('div');
    diff.className = 'diff';
    diff.setAttribute?.('aria-label', `Difficulty ${entry.diff || 3} of 4`);
    for (let i = 0; i < 4; i++) {
      const pip = doc.createElement('s');
      if (i < (entry.diff || 3)) pip.className = 'on';
      diff.appendChild(pip);
    }
    card.appendChild(badge);
    card.appendChild(tag);
    card.appendChild(heading);
    card.appendChild(diff);
    return card;
  }

  function ensureDynamicSectorButton(row, entry) {
    const id = `btn-start-level${entry.id}`;
    const btn = $(id) || createDynamicSectorCard(entry);
    if (!$(id)) row.appendChild?.(btn);
    if (boundDynamicIds.has(id)) return;
    boundDynamicIds.add(id);
    for (const ev of ['mouseenter', 'focus']) btn.addEventListener?.(ev, () => selectBriefingTarget(id));
    if (!commandBus) return;
    if (btn.dataset) btn.dataset.ibBound = '1';
    btn.addEventListener?.('click', () => commandBus.dispatch?.(CMD.MISSION_START, { startLevel: entry.id }));
  }

  function syncSectorCatalog(entries = getSectorCatalog()) {
    const row = doc?.querySelector?.('.missions-row');
    const canMount = Boolean(row && typeof doc?.createElement === 'function');
    for (const entry of entries || []) {
      if (!entry || entry.id < 4) continue;
      dynamicBriefings[`btn-start-level${entry.id}`] = buildSectorBriefingEntry(entry);
      if (canMount) ensureDynamicSectorButton(row, entry);
    }
    renderProgress();
  }

  function renderProgress() {
    const noteEl = $('last-run-note');
    const lastRun = records?.lastRun || progress.lastRun;
    if (noteEl) {
      noteEl.textContent = formatLastRunNote(lastRun);
      noteEl.classList.toggle('is-fail', lastRun?.outcome === 'defeat');
      noteEl.classList.toggle('is-win', lastRun?.outcome === 'victory');
    }
    const cleared = new Set(progress.clearedSectors);
    for (const k of Object.keys(records?.sectors || {})) {
      if ((records.sectors[k]?.clears || 0) > 0) cleared.add(Number(k));
    }
    const rec = resolveRecommendedSector([...cleared]);
    const ids = getSectorCatalog().map((e) => e.id);
    for (const level of ids) {
      const badge = $(`sector-badge-${level}`);
      if (!badge) continue;
      const isCleared = cleared.has(level);
      const isRec = !isCleared && level === rec;
      badge.textContent = isCleared ? 'CLEARED' : isRec ? 'RECOMMENDED' : '';
      badge.classList.toggle('is-hidden', !isCleared && !isRec);
      badge.classList.toggle('is-cleared', isCleared);
    }
    renderSectorRecord(selectedBriefId);
  }

  function syncAudioChips() {
    const setChip = (id, label, on) => {
      const el = $(id);
      if (!el) return;
      el.textContent = `${label} : ${on ? 'ON' : 'OFF'}`;
      el.classList.toggle('cy', on);
      el.setAttribute?.('aria-pressed', String(on));
    };
    setChip(
      'bf-bgm-chip',
      'BGM',
      typeof sound?.isBgmEnabled === 'function' ? Boolean(sound.isBgmEnabled()) : true
    );
    setChip('bf-sfx-chip', 'SFX', typeof sound?.isMuted === 'function' ? !sound.isMuted() : true);
  }

  function syncInputChip() {
    const chip = $('bf-input-chip');
    const padOn = Boolean(padConnected || isGamepadActive());
    const glyphs = getGamepadGlyphs(getGamepadFamily());
    if (chip)
      chip.textContent = padOn
        ? glyphs.chipLabel
        : isTouchEnabled()
          ? 'TOUCH'
          : state?.mouseAim
            ? 'MOUSE AIM'
            : 'KEYBOARD';
    setKbdGroup(doc, 'bf-aim-keys', state?.mouseAim ? ['MOUSE ON', 'M OFF'] : ['KEY / STICK', 'M MOUSE']);
    setKbdGroup(doc, 'bf-gamepad-keys', ['STICK', glyphs.briefingFaces, glyphs.briefingShoulders]);
    $('bf-gamepad-adapter-hint')?.classList?.toggle?.('is-hidden', !(padOn && getGamepadGeneric()));
    const csKey = $('bf-controls-showcase-key');
    if (csKey) {
      csKey.textContent = glyphs.lock;
      csKey.classList?.toggle?.('is-hidden', !padOn);
    }
  }

  const syncReplayButtons = () => $('btn-watch-last-replay')?.classList?.toggle?.('is-hidden', !hasSavedReplay());

  function syncCloudBadge(count) {
    const badge = $('my-replays-badge');
    if (!badge) return;
    const n = Number.isFinite(count) ? Math.max(0, count | 0) : 0;
    badge.textContent = n > 0 ? String(n) : '';
    badge.classList?.toggle?.('is-hidden', n <= 0);
  }

  function showReplayNotice(text) {
    const noteEl = $('last-run-note');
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

  function syncRecords(nextRecords = null, nextUnlocks = null) {
    records = nextRecords || loadPlayerRecords(storage);
    unlocks = nextUnlocks || loadPlayerUnlocks(storage, records);
    renderSectorRecord(selectedBriefId);
  }

  /**
   * Records mission outcome into persistent progress and refreshes Start Screen badges.
   * @param {{ victory?: boolean, level?: number, score?: number, records?: any, unlocks?: any }} [opts={}] Mission end summary.
   * @returns {StartProgress}
   */
  function recordMissionEnd({
    victory = false,
    level = 1,
    score = 0,
    records: nextRecords = null,
    unlocks: nextUnlocks = null,
  } = {}) {
    const num = Number(level);
    const lvl = isValidSectorId(num) ? num : 1;
    const cleared = new Set(progress.clearedSectors);
    if (victory) cleared.add(lvl);
    progress = saveStartProgress(
      { lastRun: { outcome: victory ? 'victory' : 'defeat', level: lvl, score }, clearedSectors: [...cleared] },
      storage
    );
    syncRecords(nextRecords, nextUnlocks);
    renderProgress();
    return progress;
  }

  function activateFocusedStart() {
    const active = /** @type {HTMLElement|null} */ (doc?.activeElement || null);
    if (!active || !isStartControlId(active.id, doc) || typeof active.click !== 'function') return false;
    active.click();
    return true;
  }

  function handleStartNavKey(e) {
    const target = navigateStartGrid(doc, e.code, { shiftKey: e.shiftKey, sound });
    if (target) {
      e.preventDefault();
      if (getBriefingEntry(target.id)) selectBriefingTarget(target.id);
      return true;
    }
    if ((e.code === 'Enter' || e.code === 'Space') && activateFocusedStart()) return (e.preventDefault(), true);
    return false;
  }

  function navigateGamepad(dx, dy) {
    const code = dy > 0 ? 'ArrowDown' : dy < 0 ? 'ArrowUp' : dx > 0 ? 'ArrowRight' : dx < 0 ? 'ArrowLeft' : null;
    if (!code) return null;
    const target = navigateStartGrid(doc, code, { sound });
    if (target && getBriefingEntry(target.id)) selectBriefingTarget(target.id);
    return target;
  }

  const bindChipToggle = (chipId, cmd, fb) =>
    $(chipId)?.addEventListener('click', () => (commandBus?.hasHandler?.(cmd) ? commandBus.dispatch(cmd) : fb()));

  function bindEvents() {
    bindChipToggle('bf-bgm-chip', CMD.AUDIO_TOGGLE_BGM, () => {
      const on = sound?.toggleBgm();
      const p = $('bgm-pill');
      if (p && typeof on === 'boolean') p.textContent = `BGM: ${on ? 'ON' : 'OFF'}`;
      syncAudioChips();
    });
    bindChipToggle('bf-sfx-chip', CMD.AUDIO_TOGGLE_MUTE, () => {
      const on = sound?.toggleMute();
      const p = $('sfx-pill');
      if (p && typeof on === 'boolean') p.textContent = `SFX: ${on ? 'ON' : 'OFF'}`;
      syncAudioChips();
    });
    bindChipToggle('bf-settings-chip', CMD.SETTINGS_TOGGLE, () => ui?.toggleSettings());
    bindChipToggle('bf-controls-showcase', CMD.UI_OPEN_CONTROLS_SHOWCASE, () => ui?.openControlsShowcase?.());
    $('bf-input-chip')?.addEventListener('click', () => {
      if (!state || isTouchEnabled()) return;
      if (commandBus?.hasHandler?.(CMD.INPUT_TOGGLE_MOUSE_AIM))
        return commandBus.dispatch(CMD.INPUT_TOGGLE_MOUSE_AIM);
      state.mouseAim = !state.mouseAim;
      const p = $('input-mode-pill');
      if (p) p.textContent = state.mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD';
      syncInputChip();
    });
    for (const id of BRIEFING_IDS) {
      const el = $(id);
      if (!el) continue;
      for (const ev of ['mouseenter', 'focus']) el.addEventListener(ev, () => selectBriefingTarget(id));
    }
    const onPad = (c) => () => ((padConnected = c), syncInputChip());
    win?.addEventListener('gamepadconnected', onPad(true));
    win?.addEventListener('gamepaddisconnected', onPad(false));
    $('start-screen')?.addEventListener('pointerdown', () => sound?.init?.(), { once: true, passive: true });
  }

  detectAzertyLayout(nav, (isAz) => {
    isAzerty = isAz;
    applyStartKeycaps(doc, isAzerty, currentKeyBindings);
  });
  bindEvents();
  syncSectorCatalog(getSectorCatalog());
  syncAll();
  const unsubCatalog = subscribeSectorCatalog((entries) => syncSectorCatalog(entries));
  if (typeof globalThis.fetch === 'function') {
    fetchSectorCatalog().catch(() => {});
  }

  return {
    syncAll,
    syncSectorCatalog,
    syncAudioChips,
    syncInputChip,
    syncKeyBindings: (keyBindings) => {
      currentKeyBindings = keyBindings || DEFAULT_KEY_BINDINGS;
      applyStartKeycaps(doc, isAzerty, currentKeyBindings);
    },
    syncReplayButtons,
    syncCloudBadge,
    syncRecords,
    showReplayNotice,
    renderProgress,
    recordMissionEnd,
    selectBriefingTarget,
    getSelectedLaunchOpts: () => getBriefingEntry(selectedBriefId)?.launchOpts ?? false,
    getSelectedBriefId: () => selectedBriefId,
    handleStartNavKey,
    navigateGamepad,
    activateGamepad: activateFocusedStart,
    getProgress: () => ({ lastRun: progress.lastRun, clearedSectors: [...progress.clearedSectors] }),
    destroy: () => unsubCatalog(),
  };
}
