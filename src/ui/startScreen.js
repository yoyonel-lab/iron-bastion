// @ts-check
import { CMD } from '../core/commandBus.js';
import { DEFAULT_KEY_BINDINGS } from '../core/keyBindings.js';
import { buildControlKeyBadges, detectAzertyLayout, isAzertyLocale } from '../core/keyboardLayout.js';
import { getGamepadGlyphs } from '../core/gamepadProfile.js';
import { hasSavedLocalReplay } from '../core/replayFormat.js';
import { navigateStartGrid, START_ALL_IDS } from './menuNav.js';

const STORAGE_KEY = 'iron_bastion_progress_v1';
/** @type {Record<number, string>} */
const SECTOR_TITLES = { 1: 'THE CORRIDOR', 2: 'RED CANYON', 3: 'GUIANA AMAZON' };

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
    ? [...new Set(raw.clearedSectors.map(Number).filter((n) => n === 1 || n === 2 || n === 3))].sort(
        (a, b) => a - b
      )
    : [];
  let lastRun = null;
  if (raw.lastRun && typeof raw.lastRun === 'object') {
    const outcome =
      raw.lastRun.outcome === 'victory' ? 'victory' : raw.lastRun.outcome === 'defeat' ? 'defeat' : null;
    const level = Number(raw.lastRun.level);
    if (outcome && (level === 1 || level === 2 || level === 3))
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
  if (lastRun.outcome === 'defeat')
    return `LAST RUN — FAILED · RETRY ${SECTOR_TITLES[lastRun.level] || `SECTOR 0${lastRun.level}`}`;
  return `LAST RUN — SECTOR 0${lastRun.level} CLEARED · SCORE ${String(Math.max(0, Math.floor(lastRun.score || 0))).padStart(6, '0')}`;
}

/**
 * Picks the lowest uncleared sector (`1..3`), defaulting to `1` once all sectors are cleared.
 * @param {number[]|null|undefined} clearedSectors Cleared sector numbers.
 * @returns {number} Recommended sector level (`1..3`).
 */
export function resolveRecommendedSector(clearedSectors) {
  const cleared = new Set(clearedSectors || []);
  return [1, 2, 3].find((lvl) => !cleared.has(lvl)) ?? 1;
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
    padConnected = Boolean(isGamepadActive()),
    selectedBriefId = 'btn-start-level1',
    isAzerty = isAzertyLocale(nav),
    currentKeyBindings = DEFAULT_KEY_BINDINGS;

  function syncBriefingPreviewImage(entry) {
    const img = $('brief-preview-img');
    if (!img || img.getAttribute?.('src') === entry.previewSrc) return;
    if (typeof img.setAttribute === 'function') {
      img.setAttribute('src', entry.previewSrc);
      img.setAttribute('alt', entry.previewAlt);
    } else Object.assign(img, { src: entry.previewSrc, alt: entry.previewAlt });
  }

  function selectBriefingTarget(targetId) {
    const entry = BRIEFING_CATALOG[targetId];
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
    for (const id of BRIEFING_IDS) {
      const el = $(id);
      if (!el) continue;
      const on = id === targetId;
      el.classList?.toggle('is-brief-active', on);
      el.setAttribute?.('aria-current', on ? 'true' : 'false');
    }
    return selectedBriefId;
  }

  function renderProgress() {
    const noteEl = $('last-run-note');
    if (noteEl) {
      noteEl.textContent = formatLastRunNote(progress.lastRun);
      noteEl.classList.toggle('is-fail', progress.lastRun?.outcome === 'defeat');
      noteEl.classList.toggle('is-win', progress.lastRun?.outcome === 'victory');
    }
    const cleared = new Set(progress.clearedSectors);
    const rec = resolveRecommendedSector(progress.clearedSectors);
    for (const level of [1, 2, 3]) {
      const badge = $(`sector-badge-${level}`);
      if (!badge) continue;
      const isCleared = cleared.has(level);
      const isRec = !isCleared && level === rec;
      badge.textContent = isCleared ? 'CLEARED' : isRec ? 'RECOMMENDED' : '';
      badge.classList.toggle('is-hidden', !isCleared && !isRec);
      badge.classList.toggle('is-cleared', isCleared);
    }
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

  /**
   * Records mission outcome into persistent progress and refreshes Start Screen badges.
   * @param {{ victory?: boolean, level?: number, score?: number }} [opts={}] Mission end summary.
   * @returns {StartProgress}
   */
  function recordMissionEnd({ victory = false, level = 1, score = 0 } = {}) {
    const lvl = level === 2 || level === 3 ? level : 1;
    const cleared = new Set(progress.clearedSectors);
    if (victory) cleared.add(lvl);
    progress = saveStartProgress(
      { lastRun: { outcome: victory ? 'victory' : 'defeat', level: lvl, score }, clearedSectors: [...cleared] },
      storage
    );
    renderProgress();
    return progress;
  }

  function activateFocusedStart() {
    const active = /** @type {HTMLElement|null} */ (doc?.activeElement || null);
    if (!active || !START_ALL_IDS.includes(active.id) || typeof active.click !== 'function') return false;
    active.click();
    return true;
  }

  function handleStartNavKey(e) {
    const target = navigateStartGrid(doc, e.code, { shiftKey: e.shiftKey, sound });
    if (target) {
      e.preventDefault();
      if (target.id in BRIEFING_CATALOG) selectBriefingTarget(target.id);
      return true;
    }
    if ((e.code === 'Enter' || e.code === 'Space') && activateFocusedStart()) return (e.preventDefault(), true);
    return false;
  }

  function navigateGamepad(dx, dy) {
    const code = dy > 0 ? 'ArrowDown' : dy < 0 ? 'ArrowUp' : dx > 0 ? 'ArrowRight' : dx < 0 ? 'ArrowLeft' : null;
    if (!code) return null;
    const target = navigateStartGrid(doc, code, { sound });
    if (target && target.id in BRIEFING_CATALOG) selectBriefingTarget(target.id);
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
  syncAll();

  return {
    syncAll,
    syncAudioChips,
    syncInputChip,
    syncKeyBindings: (keyBindings) => {
      currentKeyBindings = keyBindings || DEFAULT_KEY_BINDINGS;
      applyStartKeycaps(doc, isAzerty, currentKeyBindings);
    },
    syncReplayButtons,
    syncCloudBadge,
    showReplayNotice,
    renderProgress,
    recordMissionEnd,
    selectBriefingTarget,
    getSelectedLaunchOpts: () => BRIEFING_CATALOG[selectedBriefId]?.launchOpts ?? false,
    getSelectedBriefId: () => selectedBriefId,
    handleStartNavKey,
    navigateGamepad,
    activateGamepad: activateFocusedStart,
    getProgress: () => ({ lastRun: progress.lastRun, clearedSectors: [...progress.clearedSectors] }),
  };
}
