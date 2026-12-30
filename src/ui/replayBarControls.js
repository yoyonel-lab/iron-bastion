// @ts-check
import { deriveReplaySurfaceAlphas } from '../core/settingsSpecs.js';
import { formatMarkerLabel } from '../core/replayMarkers.js';
import { bindReplayFileInput, triggerBinaryDownload } from './replayFileIo.js';
import { clampReplayOpacity } from './replaySettingsMenu.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const noop = () => {};
const emptyRows = () => [];
/** Ordered sector jump button levels rendered in the replay deck. */
const SECTOR_LEVELS = Object.freeze([1, 2, 3]);
const STROKE = { fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round' };

/** @type {Record<string, [string, ...Array<[string, Record<string, string>]>]>} */
const ICON_SPECS = {
  play: ['▶', ['polygon', { points: '4,2.5 13.5,8 4,13.5', fill: 'currentColor' }]],
  pause: [
    '⏸',
    ['rect', { x: '3.5', y: '2.5', width: '3.2', height: '11', rx: '0.8', fill: 'currentColor' }],
    ['rect', { x: '9.3', y: '2.5', width: '3.2', height: '11', rx: '0.8', fill: 'currentColor' }],
  ],
  stop: ['■', ['rect', { x: '3.2', y: '3.2', width: '9.6', height: '9.6', rx: '1.2', fill: 'currentColor' }]],
  prev: [
    '⏮',
    ['rect', { x: '2.4', y: '3', width: '2.1', height: '10', rx: '0.5', fill: 'currentColor' }],
    ['polygon', { points: '13.5,3 6,8 13.5,13', fill: 'currentColor' }],
  ],
  next: [
    '⏭',
    ['polygon', { points: '2.5,3 10,8 2.5,13', fill: 'currentColor' }],
    ['rect', { x: '11.5', y: '3', width: '2.1', height: '10', rx: '0.5', fill: 'currentColor' }],
  ],
  restart: [
    '↺',
    ['path', { ...STROKE, d: 'M12.5 8A4.5 4.5 0 1 1 11 4.6', 'stroke-width': '1.8' }],
    ['polygon', { points: '12.5,2 13,6 9,5.2', fill: 'currentColor' }],
  ],
  save: [
    '⬇',
    [
      'path',
      {
        ...STROKE,
        d: 'M8 2.2v7.2M5 6.8L8 10l3-3.2M2.8 12.6h10.4',
        'stroke-width': '1.7',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  open: [
    '⏏',
    [
      'path',
      { ...STROKE, d: 'M2.2 4.2h4.2l1.3 1.5h6.1v6.9H2.2z', 'stroke-width': '1.5', 'stroke-linejoin': 'round' },
    ],
  ],
  volumeOn: [
    '🔊',
    ['polygon', { points: '2.2,6 5.2,6 8.8,3 8.8,13 5.2,10 2.2,10', fill: 'currentColor' }],
    ['path', { ...STROKE, d: 'M11 5.6a3.4 3.4 0 0 1 0 4.8M12.8 3.8a6 6 0 0 1 0 8.4', 'stroke-width': '1.5' }],
  ],
  volumeOff: [
    '🔇',
    ['polygon', { points: '2.2,6 5.2,6 8.8,3 8.8,13 5.2,10 2.2,10', fill: 'currentColor' }],
    ['path', { ...STROKE, d: 'M10.8 5.8l3.4 4.4M14.2 5.8l-3.4 4.4', 'stroke-width': '1.6' }],
  ],
  photo: [
    '📷',
    [
      'path',
      {
        ...STROKE,
        d: 'M2.2 5.2h2.4l1.1-1.7h4.6l1.1 1.7h2.4v7.6H2.2z',
        'stroke-width': '1.4',
        'stroke-linejoin': 'round',
      },
    ],
    ['circle', { cx: '8', cy: '8.9', r: '2.3', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' }],
  ],
  eye: [
    '👁',
    [
      'path',
      {
        ...STROKE,
        d: 'M1.6 8s2.4-4.2 6.4-4.2S14.4 8 14.4 8s-2.4 4.2-6.4 4.2S1.6 8 1.6 8z',
        'stroke-width': '1.4',
        'stroke-linejoin': 'round',
      },
    ],
    ['circle', { cx: '8', cy: '8', r: '1.9', fill: 'currentColor' }],
  ],
  settings: [
    '⚙',
    ['circle', { cx: '8', cy: '8', r: '2.3', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' }],
    [
      'path',
      {
        ...STROKE,
        d: 'M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1',
        'stroke-width': '1.7',
      },
    ],
    ['circle', { cx: '8', cy: '8', r: '4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3' }],
  ],
};

const AUDIO_BTN_STYLES = {
  locked: ['volumeOff', 'Unlock audio', '#fbbf24', '#fde68a'],
  muted: ['volumeOff', 'Unmute replay audio', 'rgba(255,107,107,0.6)', '#ff9ea8'],
  running: ['volumeOn', 'Mute replay audio', 'rgba(87,230,255,0.42)', '#7de3ff'],
};

/**
 * Creates a DOM element with optional id, inline `cssText`, and initial `textContent`.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {Document} doc DOM document.
 * @param {K} tag HTML tag name.
 * @param {string} id Element id (empty to omit).
 * @param {string} css Inline CSS string (`px` units).
 * @param {string} [text=''] Initial text content.
 * @returns {HTMLElementTagNameMap[K]}
 */
export const mk = (doc, tag, id, css, text = '') => {
  const n = doc.createElement(tag);
  if (id) n.id = id;
  if (css) n.style.cssText = css;
  if (text) n.textContent = text;
  return n;
};

/**
 * Replaces button contents with an inline SVG icon (falling back to Unicode glyph in headless mocks).
 * @param {Document} doc DOM document.
 * @param {HTMLElement} btn Target button element.
 * @param {string} iconKey Icon key from `ICON_SPECS`.
 * @param {number} [size=14] Icon viewport width/height in pixels.
 * @returns {void}
 */
export function setButtonIcon(doc, btn, iconKey, size = 14) {
  const spec = ICON_SPECS[iconKey];
  if (!spec) return;
  if (btn.dataset) btn.dataset.icon = iconKey;
  if (typeof doc.createElementNS !== 'function' || typeof btn.replaceChildren !== 'function') {
    btn.textContent = /** @type {string} */ (spec[0]);
    return;
  }
  const svg = doc.createElementNS(SVG_NS, 'svg');
  /** @type {ReadonlyArray<[string, string|number]>} */
  const svgAttrs = [
    ['viewBox', '0 0 16 16'],
    ['width', size],
    ['height', size],
    ['aria-hidden', 'true'],
  ];
  for (const [k, v] of svgAttrs) {
    svg.setAttribute(k, String(v));
  }
  svg.style.display = 'block';
  for (let i = 1; i < spec.length; i++) {
    const [tag, attrs] = /** @type {[string, Record<string, string>]} */ (spec[i]);
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  }
  btn.replaceChildren(svg);
}

/**
 * Builds a translucent replay deck button with consistent styling and auto-blur on click.
 * @param {Document} doc DOM document.
 * @param {object} spec Button configuration.
 * @param {string} [spec.id=''] Element id.
 * @param {string} [spec.label=''] Text label when `icon` is omitted.
 * @param {string|null} [spec.icon=null] Icon key from `ICON_SPECS`.
 * @param {string} [spec.title=''] Tooltip and `aria-label`.
 * @param {boolean} [spec.primary=false] Uses larger primary button dimensions when true.
 * @param {number} [spec.size=14] Icon size in pixels.
 * @param {() => void} onClick Click handler.
 * @returns {HTMLButtonElement}
 */
function makeDeckBtn(doc, { id = '', label = '', icon = null, title = '', primary = false, size = 14 }, onClick) {
  const minW = primary ? '32px' : icon ? '26px' : 'auto';
  const pad = primary ? '4px 7px' : icon ? '4px 5px' : '3px 6px';
  const btn = mk(
    doc,
    'button',
    id,
    `display:inline-flex;align-items:center;justify-content:center;gap:3px;min-width:${minW};height:${primary ? '26px' : '24px'};background:rgba(12,24,38,var(--replay-btn-alpha,0.32));color:var(--ink,#eaf4ff);border:1px solid rgba(87,230,255,0.36);border-radius:5px;padding:${pad};font:600 10.5px/1 monospace;cursor:pointer;touch-action:manipulation;white-space:nowrap;text-shadow:var(--hud-text-shadow,0 1px 3px rgba(4,7,13,0.95));`
  );
  btn.type = 'button';
  btn.classList?.add?.('replay-deck-btn');
  if (primary) btn.classList?.add?.('is-primary');
  if (title) {
    btn.title = title;
    btn.setAttribute?.('aria-label', title);
  }
  if (icon) setButtonIcon(doc, btn, icon, size);
  else btn.textContent = label;
  btn.addEventListener('click', () => {
    btn.blur?.();
    onClick();
  });
  return btn;
}

const makeDivider = (doc) => {
  const sep = mk(
    doc,
    'span',
    '',
    'width:1px;height:16px;background:rgba(87,230,255,0.22);margin:0 2px;flex-shrink:0;'
  );
  sep.setAttribute?.('aria-hidden', 'true');
  return sep;
};

/**
 * Applies active/warm-accent border, background, and text colors to a replay deck button.
 * @param {HTMLElement} btn Target button.
 * @param {boolean} active Active highlight state.
 * @param {boolean} [warmAccent=false] Cached-checkpoint green accent when inactive.
 * @returns {void}
 */
export function styleBtnActive(btn, active, warmAccent = false) {
  btn.style.borderColor = active ? '#57e6ff' : warmAccent ? 'rgba(68,245,154,0.68)' : 'rgba(87,230,255,0.28)';
  btn.style.background = active ? 'rgba(26,74,98,0.72)' : 'rgba(12,24,38,var(--replay-btn-alpha,0.32))';
  btn.style.color = active ? '#ffffff' : warmAccent ? '#9ffad0' : '#eaf4ff';
}

/**
 * Formats simulation tick count into `MM:SS` at `tickHz` (default 60 Hz).
 * @param {number} ticks Elapsed tick count.
 * @param {number} [tickHz=60] Simulation tick rate in Hz.
 * @returns {string}
 */
export function formatReplayTime(ticks, tickHz = 60) {
  const totalSec = Math.max(0, Math.floor((Number(ticks) || 0) / (tickHz > 0 ? tickHz : 60)));
  return `${String(Math.floor(totalSec / 60)).padStart(2, '0')}:${String(totalSec % 60).padStart(2, '0')}`;
}

const BADGE_HINTS_TOUCH = Object.freeze([
  '📷 Photo · 👁 Clean · ⚙ Menu',
  'CLEAN HUD · ⚙ Menu',
  'PURE CINEMA · ⚙ Menu',
]);
const BADGE_HINTS_DESK = Object.freeze([
  '[Space] · [P] Photo · [H] Clean · [F3]',
  '[H] HUD · [Space] · [F3]',
  'PURE CINEMA · [H] HUD · [Space]',
]);

function resolveBadgeHints(cinemaMode, ended, touchMode) {
  if (ended)
    return touchMode ? '▶ Replay · 📷 Photo · 👁 Clean · ⚙ Menu' : '[Space] Replay · [P] Photo · [H] Clean · [F3]';
  const idx = cinemaMode === 2 ? 2 : cinemaMode === 1 ? 1 : 0;
  return (touchMode ? BADGE_HINTS_TOUCH : BADGE_HINTS_DESK)[idx];
}

/**
 * Formats the player-facing bottom badge shown on the replay deck outside debug mode.
 * @param {{ level?: number, phase?: number, score?: number, paused?: boolean, ended?: boolean, cleanHud?: boolean, cinemaMode?: number, loopLabel?: string, touchMode?: boolean }} [opts]
 * @returns {string}
 */
export function formatReplayPlayerBadge({
  level = 1,
  phase = 1,
  score = 0,
  paused = false,
  ended = false,
  cleanHud = false,
  cinemaMode = cleanHud ? 1 : 0,
  loopLabel = '',
  touchMode = false,
} = {}) {
  const prefix = ended ? 'ENDED · ' : paused ? 'PAUSED · ' : '';
  const stage = `S${Math.max(1, Number(level) || 1)} ${phase === 2 ? 'BOSS' : 'CORRIDOR'}`;
  const pts = String(Math.max(0, Math.floor(Number(score) || 0)))
    .padStart(6, '0')
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const loopSeg = loopLabel ? ` · ${loopLabel}` : '';
  return `${prefix}${stage} · ${pts}${loopSeg} · ${resolveBadgeHints(cinemaMode, ended, touchMode)}`;
}

/**
 * Formats the BGM audio/sync telemetry line displayed below the replay deck controls in debug mode.
 * @param {any} bgm BGM state snapshot from audio engine.
 * @param {boolean} paused Whether replay playback is paused.
 * @returns {string}
 */
export function formatReplayAudioBadge(bgm, paused) {
  if (!bgm) return 'BGM --';
  const base = `BGM ${bgm.trackKey || 'idle'} · sim ${Number.isFinite(bgm.songTimeSec) ? `${bgm.songTimeSec.toFixed(2)}s` : '--'}`;
  if (bgm.audioCtxState !== 'running') return `${base} · AUDIO LOCKED`;
  const r = `R${bgm.resyncCount || 0}`;
  if (paused) return `${base} · PAUSED · ${r}`;
  if (bgm.fastForwardMuted) return `${base} · FF-MUTE (${bgm.speedMul}x) · ${r}`;
  const ctxStr = Number.isFinite(bgm.audioCtxSongTimeSec) ? `${bgm.audioCtxSongTimeSec.toFixed(2)}s` : '--';
  const drift = Number.isFinite(bgm.driftMs) ? `${bgm.driftMs >= 0 ? '+' : ''}${Math.round(bgm.driftMs)}ms` : '--';
  return `${base} · ctx ${ctxStr} · Δ ${drift} · ${r}`;
}

/**
 * Creates the replay timeline scrubber row (`00:00` — range input — `00:00`).
 * @param {Document} doc DOM document.
 * @param {object} opts Timeline callbacks.
 * @param {() => void} opts.unlockAudio Unlocks suspended WebAudio context on user scrub.
 * @param {any} opts.controller Replay playback controller exposing `seekToTick`.
 * @param {(active: boolean, previewTick: number) => void} opts.onScrubStateChange Scrub state notifier.
 * @param {() => void} opts.onSync Deck sync callback.
 * @returns {{ row: HTMLDivElement, curTimeEl: HTMLSpanElement, scrubber: HTMLInputElement, totalTimeEl: HTMLSpanElement, abRangeEl: HTMLDivElement, pinAEl: HTMLSpanElement, pinBEl: HTMLSpanElement, markerLayer: HTMLDivElement, lastMarkerSig: string }}
 */
export function createTimelineRow(doc, { unlockAudio, controller, onScrubStateChange, onSync }) {
  const row = mk(doc, 'div', 'replay-timeline-row', 'display:flex;align-items:center;gap:7px;width:100%;');
  const curTimeEl = mk(
    doc,
    'span',
    'replay-time-label',
    'color:#eaf6ff;white-space:nowrap;font-variant-numeric:tabular-nums;min-width:40px;text-align:left;font-size:10.5px;',
    '00:00'
  );
  const scrubWrap = mk(doc, 'div', '', '');
  scrubWrap.classList?.add?.('replay-scrubber-wrap');
  const abRangeEl = mk(doc, 'div', 'replay-ab-range', 'display:none;');
  abRangeEl.classList?.add?.('replay-ab-range');
  abRangeEl.setAttribute?.('aria-hidden', 'true');
  const pinAEl = mk(doc, 'span', 'replay-ab-pin-a', 'display:none;');
  pinAEl.classList?.add?.('replay-ab-pin', 'is-a');
  pinAEl.setAttribute?.('aria-hidden', 'true');
  const pinBEl = mk(doc, 'span', 'replay-ab-pin-b', 'display:none;');
  pinBEl.classList?.add?.('replay-ab-pin', 'is-b');
  pinBEl.setAttribute?.('aria-hidden', 'true');
  const markerLayer = mk(doc, 'div', 'replay-marker-layer', '');
  markerLayer.classList?.add?.('replay-marker-layer');
  const scrubber = mk(
    doc,
    'input',
    'replay-scrubber',
    'position:relative;z-index:2;flex:1;width:100%;min-width:120px;height:14px;accent-color:#57e6ff;cursor:pointer;touch-action:manipulation;'
  );
  Object.assign(scrubber, { type: 'range', min: '0', max: '0', step: '1', value: '0' });
  scrubber.setAttribute?.('aria-label', 'Replay timeline position');
  scrubber.addEventListener('input', () => onScrubStateChange(true, Number(scrubber.value) || 0));
  scrubber.addEventListener('change', () => {
    const target = Number(scrubber.value) || 0;
    onScrubStateChange(false, target);
    unlockAudio();
    Promise.resolve(controller?.seekToTick?.(target))
      .catch(() => {})
      .finally(onSync);
  });
  for (const el of [abRangeEl, pinAEl, pinBEl, markerLayer, scrubber]) scrubWrap.appendChild(el);
  const totalTimeEl = mk(
    doc,
    'span',
    'replay-time-total',
    'color:#9fd8ff;white-space:nowrap;font-variant-numeric:tabular-nums;min-width:38px;text-align:right;font-size:10.5px;',
    '00:00'
  );
  for (const c of [curTimeEl, scrubWrap, totalTimeEl]) row.appendChild(c);
  return { row, curTimeEl, scrubber, totalTimeEl, abRangeEl, pinAEl, pinBEl, markerLayer, lastMarkerSig: '' };
}

const tickToPct = (tick, totalTicks) => Math.max(0, Math.min(100, (tick / totalTicks) * 100));

function syncAbPin(el, tick, totalTicks) {
  if (!el) return;
  const show = totalTicks > 0 && Number.isFinite(tick);
  el.style.display = show ? 'block' : 'none';
  if (show) el.style.left = `${tickToPct(tick, totalTicks).toFixed(3)}%`;
}

function syncLoopRangeOverlay(tl, loop, totalTicks) {
  if (!tl.abRangeEl) return;
  const hasRange = Boolean(totalTicks > 0 && loop?.hasRange);
  if (hasRange) {
    const leftPct = tickToPct(loop.loopA, totalTicks);
    const widthPct = Math.max(0, Math.min(100 - leftPct, ((loop.loopB - loop.loopA) / totalTicks) * 100));
    tl.abRangeEl.style.display = 'block';
    tl.abRangeEl.style.left = `${leftPct.toFixed(3)}%`;
    tl.abRangeEl.style.width = `${widthPct.toFixed(3)}%`;
  } else {
    tl.abRangeEl.style.display = 'none';
  }
  syncAbPin(tl.pinAEl, loop?.loopA, totalTicks);
  syncAbPin(tl.pinBEl, loop?.loopB, totalTicks);
}

function syncMarkerPins(doc, tl, markers, totalTicks, onMarkerSeek) {
  if (!tl.markerLayer) return;
  const list = totalTicks > 0 && Array.isArray(markers) ? markers : [];
  let sig = String(totalTicks);
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    sig += `|${m.k}@${m.t}:${m.l ?? ''}`;
  }
  if (sig === tl.lastMarkerSig) return;
  tl.lastMarkerSig = sig;
  const layer = tl.markerLayer;
  if (typeof layer.replaceChildren === 'function') layer.replaceChildren();
  else if (Array.isArray(layer.children)) layer.children.length = 0;
  if (!list.length) return;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const label = formatMarkerLabel(m);
    const pct = Math.max(0, Math.min(100, (m.t / totalTicks) * 100));
    const pin = mk(doc, 'button', '', `left:${pct.toFixed(3)}%;`);
    pin.type = 'button';
    pin.classList?.add?.('replay-marker-pin');
    pin.dataset.kind = m.k;
    pin.dataset.tick = String(m.t);
    pin.title = label;
    pin.setAttribute?.('aria-label', `Jump to ${label}`);
    pin.addEventListener('click', (e) => {
      e?.stopPropagation?.();
      pin.blur?.();
      onMarkerSeek?.(m);
    });
    layer.appendChild(pin);
  }
}

/**
 * Synchronizes scrubber bounds/value, time readouts, A↔B loop overlay, marker pins, and sector jump buttons.
 * @param {any} tl Timeline row refs.
 * @param {HTMLElement[]} sectorBtns Sector S1..S3 jump buttons.
 * @param {HTMLElement|null} prevBtn Previous sector button.
 * @param {HTMLElement|null} nextBtn Next sector button.
 * @param {any} timeline Active replay timeline snapshot.
 * @param {boolean} isScrubbing True while user is dragging the scrubber.
 * @param {number} scrubPreviewTick Preview tick position while scrubbing.
 * @param {((marker: any) => void)|null} [onMarkerSeek=null] Optional marker pin click callback.
 * @param {Document} [doc=globalThis.document] DOM document for pin creation.
 * @returns {void}
 */
export function syncTimelineRow(
  tl,
  sectorBtns,
  prevBtn,
  nextBtn,
  timeline,
  isScrubbing,
  scrubPreviewTick,
  onMarkerSeek = null,
  doc = globalThis.document
) {
  if (!tl || !timeline) return;
  const totalTicks = Math.max(0, timeline.totalTicks || 0);
  const currentTick = Math.max(0, Math.min(timeline.tick || 0, totalTicks));
  const startLvl = timeline.startLevel || 1;
  const maxLvl = timeline.maxLevel || startLvl;
  const curLvl = timeline.level || startLvl;
  const cached = new Set((timeline.checkpoints || []).map((c) => c.level));

  tl.scrubber.max = String(totalTicks);
  if (!isScrubbing) tl.scrubber.value = String(currentTick);
  tl.scrubber.disabled = totalTicks <= 0;
  tl.curTimeEl.textContent = `${timeline.seeking ? 'SEEK ' : ''}${formatReplayTime(isScrubbing ? scrubPreviewTick : currentTick)}`;
  tl.totalTimeEl.textContent = formatReplayTime(totalTicks);
  syncLoopRangeOverlay(tl, timeline.loop, totalTicks);
  syncMarkerPins(doc, tl, timeline.markers, totalTicks, onMarkerSeek);

  SECTOR_LEVELS.forEach((lvl, i) => {
    const visible = lvl >= startLvl && lvl <= maxLvl;
    sectorBtns[i].style.display = visible ? 'inline-flex' : 'none';
    if (visible) styleBtnActive(sectorBtns[i], curLvl === lvl, cached.has(lvl));
  });
  if (prevBtn) prevBtn.style.opacity = curLvl > startLvl || currentTick > 0 ? '1' : '0.45';
  if (nextBtn) nextBtn.style.opacity = curLvl < maxLvl ? '1' : '0.45';
}

/**
 * Updates the replay deck speaker button icon, tooltip, and color state.
 * @param {Document} doc DOM document.
 * @param {HTMLElement} audioBtn Target speaker button.
 * @param {any} bgm BGM state snapshot.
 * @param {any} audio Audio controller.
 * @returns {void}
 */
export function syncAudioButton(doc, audioBtn, bgm, audio) {
  const locked = bgm?.audioCtxState !== 'running';
  const key = locked ? 'locked' : audio?.isMuted?.() && !audio?.isBgmEnabled?.() ? 'muted' : 'running';
  const [icon, title, border, color] = AUDIO_BTN_STYLES[key];
  if (audioBtn.dataset?.audioState !== key) {
    if (audioBtn.dataset) audioBtn.dataset.audioState = key;
    setButtonIcon(doc, audioBtn, icon);
  }
  audioBtn.title = title;
  audioBtn.setAttribute?.('aria-label', title);
  audioBtn.style.borderColor = border;
  audioBtn.style.color = color;
}

/**
 * Builds the primary left transport cluster (Play/Pause, Prev/Stop/Next/Restart, and S1–S3 sector jumps).
 * @param {Document} doc DOM document.
 * @param {object} opts Transport callbacks.
 * @param {any} [opts.controller=null] Replay playback controller.
 * @param {() => void} opts.onTogglePause Play/Pause click handler.
 * @param {(delta: number) => void} [opts.onJumpSector] Sector step handler (`-1` or `+1`).
 * @param {(() => void)|null} opts.onExit Stop & Exit callback.
 * @param {() => void} [opts.onRestart] Restart from `00:00` callback.
 * @param {() => void} [opts.onSync] Deck sync callback.
 * @returns {{ group: HTMLDivElement, pauseBtn: HTMLButtonElement, prevSectorBtn: HTMLButtonElement|null, exitBtn: HTMLButtonElement|null, nextSectorBtn: HTMLButtonElement|null, restartBtn: HTMLButtonElement, sectorBtns: HTMLButtonElement[] }}
 */
export function createTransportGroup(
  doc,
  { controller = null, onTogglePause, onJumpSector = noop, onExit, onRestart = noop, onSync = noop }
) {
  const group = mk(doc, 'div', '', 'display:flex;align-items:center;gap:4px;flex-wrap:wrap;');
  const pauseBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-pause', icon: 'pause', title: 'Pause replay (Space)', primary: true, size: 15 },
    onTogglePause
  );
  const prevSectorBtn = controller
    ? makeDeckBtn(doc, { id: 'replay-btn-prev-sector', icon: 'prev', title: 'Previous sector / Rewind' }, () =>
        onJumpSector(-1)
      )
    : null;
  const exitBtn = onExit
    ? makeDeckBtn(doc, { id: 'replay-btn-exit', icon: 'stop', title: 'Stop & Exit Replay' }, onExit)
    : null;
  if (exitBtn) Object.assign(exitBtn.style, { borderColor: 'rgba(255,107,107,0.52)', color: '#ffb0b8' });
  const nextSectorBtn = controller
    ? makeDeckBtn(doc, { id: 'replay-btn-next-sector', icon: 'next', title: 'Next sector' }, () => onJumpSector(1))
    : null;
  const restartBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-restart', icon: 'restart', title: 'Restart replay from 00:00' },
    onRestart
  );
  for (const el of [pauseBtn, prevSectorBtn, exitBtn, nextSectorBtn, restartBtn]) if (el) group.appendChild(el);

  const sectorBtns = controller
    ? SECTOR_LEVELS.map((lvl) => {
        const btn = makeDeckBtn(
          doc,
          { id: `replay-btn-s${lvl}`, label: `S${lvl}`, title: `Jump to Sector 0${lvl}` },
          () =>
            Promise.resolve(controller.seekToSector?.(lvl))
              .catch(() => {})
              .finally(onSync)
        );
        btn.dataset.sector = String(lvl);
        return btn;
      })
    : [];
  if (sectorBtns.length) {
    group.appendChild(makeDivider(doc));
    for (const sb of sectorBtns) group.appendChild(sb);
  }
  return { group, pauseBtn, prevSectorBtn, exitBtn, nextSectorBtn, restartBtn, sectorBtns };
}

/**
 * Builds the primary right hot-utility cluster (speed pill, photo, cinema/clean HUD, audio, settings gear).
 * @param {Document} doc DOM document.
 * @param {object} opts Utility callbacks.
 * @param {() => void} opts.onSpeedPillClick Speed pill click handler.
 * @param {() => void} [opts.onPhotoClick] Photo Orbit Mode click handler.
 * @param {() => void} [opts.onCinemaClick] Clean HUD / Cinema toggle click handler.
 * @param {() => void} opts.onAudioClick Audio toggle click handler.
 * @param {() => void} opts.onSettingsClick Settings gear click handler.
 * @returns {{ group: HTMLDivElement, speedPillBtn: HTMLButtonElement, photoBtn: HTMLButtonElement, cinemaBtn: HTMLButtonElement, audioBtn: HTMLButtonElement, settingsBtn: HTMLButtonElement }}
 */
export function createRightUtilityGroup(
  doc,
  { onSpeedPillClick, onPhotoClick = noop, onCinemaClick = noop, onAudioClick, onSettingsClick }
) {
  const group = mk(doc, 'div', '', 'display:flex;align-items:center;gap:4px;margin-left:auto;flex-wrap:nowrap;');
  const speedPillBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-speed', label: '1x', title: 'Playback speed settings' },
    onSpeedPillClick
  );
  const photoBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-photo', icon: 'photo', title: 'Photo Orbit Mode (P)' },
    onPhotoClick
  );
  const cinemaBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-cinema', icon: 'eye', title: 'Cinema mode: Normal / Clean / Pure (H)' },
    onCinemaClick
  );
  const audioBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-audio', icon: 'volumeOff', title: 'Unlock audio' },
    onAudioClick
  );
  const settingsBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-settings', icon: 'settings', title: 'Replay menu (Speed, Quality, Opacity & .ibr2)' },
    onSettingsClick
  );
  settingsBtn.setAttribute?.('aria-haspopup', 'menu');
  settingsBtn.setAttribute?.('aria-expanded', 'false');
  for (const el of [speedPillBtn, photoBtn, cinemaBtn, audioBtn, settingsBtn]) group.appendChild(el);
  return { group, speedPillBtn, photoBtn, cinemaBtn, audioBtn, settingsBtn };
}

function mkPopoverBtn(doc, id, classes, label, title, onClick) {
  const btn = mk(doc, 'button', id, '', label);
  btn.type = 'button';
  btn.classList?.add?.(...classes);
  if (title) {
    btn.title = title;
    btn.setAttribute?.('aria-label', title);
  }
  btn.addEventListener('click', () => {
    btn.blur?.();
    onClick();
  });
  return btn;
}

/**
 * Builds secondary replay actions (`My Replays…`, `.ibr2` export/import, Practice takeover) inside the settings popover.
 * @param {Document} doc DOM document.
 * @param {object} opts Secondary control callbacks.
 * @param {any} opts.controller Replay playback controller.
 * @param {() => void} opts.unlockAudio Unlocks suspended WebAudio context.
 * @param {(msg: string, ms?: number) => void} opts.showNotice Status banner notifier.
 * @param {() => void} opts.onSync Deck sync callback.
 * @param {(() => void)|null} [opts.onOpenMyReplays=null] Inline replay switch modal callback.
 * @param {(() => any)|null} [opts.onTakeover=null] Practice takeover callback.
 * @returns {object} Secondary popover controls handle.
 */
export function createSecondaryControlsGroup(
  doc,
  { controller, unlockAudio, showNotice, onSync, onOpenMyReplays = null, onTakeover = null }
) {
  if (!controller)
    return {
      container: null,
      fileRow: null,
      myReplaysBtn: null,
      exportBtn: null,
      importBtn: null,
      takeoverBtn: null,
      takeoverCancelBtn: null,
      takeoverHintEl: null,
      syncTakeover: noop,
      resetTakeoverConfirm: noop,
      getRows: emptyRows,
    };
  const container = mk(doc, 'div', '', '');
  container.classList?.add?.('replay-popover-actions');

  const fileRow = mk(doc, 'div', '', '');
  fileRow.classList?.add?.('replay-popover-row');
  const myReplaysBtn = onOpenMyReplays
    ? mkPopoverBtn(
        doc,
        'replay-btn-my-replays',
        ['replay-pill', 'replay-my-replays-btn'],
        'My Replays…',
        'Switch replay (My Replays)',
        () => onOpenMyReplays()
      )
    : null;
  const exportBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-export', icon: 'save', title: 'Save replay (.ibr2)' },
    () => {
      Promise.resolve(controller.exportIbr2?.())
        .then((res) => {
          if (res?.bytes) {
            triggerBinaryDownload(doc, res.bytes, res.filename);
            showNotice(`Saved ${res.filename}`);
          }
        })
        .catch(() => showNotice('Export failed'));
    }
  );
  const importInput = mk(doc, 'input', 'replay-file-import', 'display:none;');
  Object.assign(importInput, { type: 'file', accept: '.ibr2,.bin,.gz' });
  bindReplayFileInput(importInput, {
    onBytes: (bytes) => {
      unlockAudio();
      Promise.resolve(controller.importIbr2?.(bytes))
        .then(() => showNotice('Loaded .ibr2 replay'))
        .catch(() => showNotice('Invalid .ibr2 file'))
        .finally(onSync);
    },
    onError: () => showNotice('Could not read file'),
  });
  const importBtn = makeDeckBtn(doc, { id: 'replay-btn-import', icon: 'open', title: 'Open replay (.ibr2)' }, () =>
    /** @type {HTMLInputElement} */ (importInput).click?.()
  );
  for (const c of [myReplaysBtn, exportBtn, importBtn, importInput]) if (c) fileRow.appendChild(c);
  container.appendChild(fileRow);

  let takeoverConfirming = false;
  /** @type {HTMLButtonElement|null} */
  let takeoverBtn = null;
  /** @type {HTMLButtonElement|null} */
  let takeoverCancelBtn = null;
  /** @type {HTMLDivElement|null} */
  let takeoverHintEl = null;
  const resetTakeoverConfirm = () => {
    if (!takeoverBtn) return;
    takeoverConfirming = false;
    takeoverBtn.textContent = 'Play from here (Practice)';
    takeoverBtn.classList?.remove?.('is-confirming');
    takeoverCancelBtn?.classList?.add?.('is-hidden');
    takeoverHintEl?.classList?.add?.('is-hidden');
  };
  const syncTakeover = (avail) => {
    if (!takeoverBtn) return;
    const on = Boolean(avail);
    takeoverBtn.disabled = !on;
    takeoverBtn.setAttribute?.('aria-disabled', String(!on));
    if (!on && takeoverConfirming) resetTakeoverConfirm();
  };
  if (onTakeover) {
    const takeoverRow = mk(doc, 'div', '', '');
    takeoverRow.classList?.add?.('replay-popover-row', 'replay-takeover-row');
    takeoverBtn = mkPopoverBtn(
      doc,
      'replay-btn-takeover',
      ['replay-pill', 'replay-takeover-btn'],
      'Play from here (Practice)',
      'Take live control from this timestamp (Unranked Practice)',
      () => {
        if (takeoverBtn?.disabled) return;
        if (!takeoverConfirming) {
          takeoverConfirming = true;
          takeoverBtn.textContent = 'CONFIRM PRACTICE?';
          takeoverBtn.classList?.add?.('is-confirming');
          takeoverCancelBtn?.classList?.remove?.('is-hidden');
          takeoverHintEl?.classList?.remove?.('is-hidden');
          return;
        }
        resetTakeoverConfirm();
        onTakeover();
      }
    );
    takeoverCancelBtn = mkPopoverBtn(
      doc,
      'replay-btn-takeover-cancel',
      ['replay-pill', 'replay-takeover-cancel', 'is-hidden'],
      'Cancel',
      'Cancel Practice takeover',
      resetTakeoverConfirm
    );
    takeoverHintEl = mk(doc, 'div', 'replay-takeover-hint', '', 'UNRANKED · NO CLOUD · NO PROGRESS');
    takeoverHintEl.classList?.add?.('replay-takeover-hint', 'is-hidden');
    takeoverBtn.setAttribute?.('aria-describedby', 'replay-takeover-hint');
    for (const c of [takeoverBtn, takeoverCancelBtn]) takeoverRow.appendChild(c);
    container.appendChild(takeoverRow);
    container.appendChild(takeoverHintEl);
  }

  const getRows = () =>
    [
      [myReplaysBtn, exportBtn, importBtn].filter(Boolean),
      [takeoverBtn, takeoverCancelBtn].filter(Boolean),
    ].filter((r) => r.length > 0);
  return {
    container,
    fileRow,
    myReplaysBtn,
    exportBtn,
    importBtn,
    takeoverBtn,
    takeoverCancelBtn,
    takeoverHintEl,
    syncTakeover,
    resetTakeoverConfirm,
    getRows,
  };
}

/**
 * Applies `--replay-bg-alpha`, `--replay-btn-alpha`, and `--replay-popover-alpha` CSS variables to `:root`.
 * @param {Document|null|undefined} doc DOM document.
 * @param {number} opacity Replay surface opacity (`0..0.95`).
 * @returns {void}
 */
export function applyReplayOpacityVars(doc, opacity) {
  const rs = doc?.documentElement?.style;
  if (!rs?.setProperty) return;
  const a = deriveReplaySurfaceAlphas(clampReplayOpacity(opacity));
  rs.setProperty('--replay-bg-alpha', a.bg);
  rs.setProperty('--replay-btn-alpha', a.btn);
  rs.setProperty('--replay-popover-alpha', a.popover);
}
