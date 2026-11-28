const STORAGE_KEY = 'iron_bastion_progress_v1';

const SECTOR_TITLES = {
  1: 'THE CORRIDOR',
  2: 'RED CANYON',
  3: 'GUIANA AMAZON',
};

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

/** Applies AZERTY or QWERTY keycap labels to the Screen 01 Controls panel. */
export function applyStartKeycaps(doc, isAzerty) {
  setKbdGroup(doc, 'bf-steer-keys', isAzerty ? ['ZQSD', 'ARROWS'] : ['WASD', 'ZQSD', 'ARROWS']);
  setKbdGroup(doc, 'bf-roll-keys', isAzerty ? ['A', 'E', '×2'] : ['Q', 'E', '×2']);
}

function detectAzertyAndSync(doc, nav) {
  const kbd = nav?.keyboard;
  if (typeof kbd?.getLayoutMap === 'function') {
    kbd
      .getLayoutMap()
      .then((map) => applyStartKeycaps(doc, map?.get?.('KeyW') === 'z' || map?.get?.('KeyQ') === 'a'))
      .catch(() => {});
    return;
  }
  if (nav?.language?.toLowerCase().startsWith('fr')) applyStartKeycaps(doc, true);
}

/**
 * Manages the Screen 01 Briefing start screen: audio/input status chips,
 * settings trigger, AZERTY keycaps, and persistent last-run / sector progression.
 */
export function createStartScreenController({
  doc = globalThis.document,
  win = globalThis.window,
  nav = globalThis.navigator,
  storage = globalThis.localStorage,
  state = null,
  sound = null,
  ui = null,
  isTouchEnabled = () => Boolean(doc?.body?.classList?.contains?.('touch-mode')),
  isGamepadActive = () => false,
} = {}) {
  let progress = loadStartProgress(storage);
  let padConnected = Boolean(isGamepadActive());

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
    const bgmPill = doc?.getElementById('bgm-pill');
    const sfxPill = doc?.getElementById('sfx-pill');
    const bgmOn = bgmPill ? !bgmPill.textContent.includes('OFF') : true;
    const sfxOn = sfxPill ? !sfxPill.textContent.includes('OFF') : true;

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
    if (!chip) return;
    let label = 'KEYBOARD';
    if (isTouchEnabled()) label = 'TOUCH';
    else if (padConnected || isGamepadActive()) label = 'GAMEPAD';
    else if (state?.mouseAim) label = 'MOUSE AIM';
    chip.textContent = label;
  }

  function syncAll() {
    syncAudioChips();
    syncInputChip();
    renderProgress();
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

  function bindEvents() {
    const bgmChip = doc?.getElementById('bf-bgm-chip');
    if (bgmChip) {
      bgmChip.addEventListener('click', () => {
        const on = sound?.toggleBgm();
        const hudPill = doc.getElementById('bgm-pill');
        if (hudPill && typeof on === 'boolean') hudPill.textContent = on ? 'BGM: ON' : 'BGM: OFF';
        syncAudioChips();
        bgmChip.blur();
      });
    }

    const sfxChip = doc?.getElementById('bf-sfx-chip');
    if (sfxChip) {
      sfxChip.addEventListener('click', () => {
        const on = sound?.toggleMute();
        const hudPill = doc.getElementById('sfx-pill');
        if (hudPill && typeof on === 'boolean') hudPill.textContent = on ? 'SFX: ON' : 'SFX: OFF';
        syncAudioChips();
        sfxChip.blur();
      });
    }

    const settingsChip = doc?.getElementById('bf-settings-chip');
    if (settingsChip) {
      settingsChip.addEventListener('click', () => {
        ui?.toggleSettings();
        settingsChip.blur();
      });
    }

    const inputChip = doc?.getElementById('bf-input-chip');
    if (inputChip) {
      inputChip.addEventListener('click', () => {
        if (!state || isTouchEnabled()) return;
        state.mouseAim = !state.mouseAim;
        const hudPill = doc.getElementById('input-mode-pill');
        if (hudPill) hudPill.textContent = state.mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD';
        syncInputChip();
        inputChip.blur();
      });
    }

    win?.addEventListener('gamepadconnected', () => {
      padConnected = true;
      syncInputChip();
    });
    win?.addEventListener('gamepaddisconnected', () => {
      padConnected = false;
      syncInputChip();
    });
  }

  bindEvents();
  detectAzertyAndSync(doc, nav);
  syncAll();

  return {
    syncAll,
    syncAudioChips,
    syncInputChip,
    recordMissionEnd,
    getProgress: () => progress,
  };
}
