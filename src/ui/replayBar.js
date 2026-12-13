import { SESSION_STATE, syncLegacySessionFlags } from '../core/sessionFsm.js';
import { deriveReplaySurfaceAlphas } from '../core/settings.js';
import { bindReplayFileInput, triggerBinaryDownload } from './replayFileIo.js';
import {
  clampReplayOpacity,
  clampReplaySpeed,
  createReplaySettingsMenu,
  formatReplaySpeedBadge,
} from './replaySettingsMenu.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SECTOR_LEVELS = Object.freeze([1, 2, 3]);
const STROKE = { fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round' };

// iconKey -> [fallbackGlyph, ...[tag, attrs]]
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

const mk = (doc, tag, id, css, text = '') => {
  const n = doc.createElement(tag);
  if (id) n.id = id;
  if (css) n.style.cssText = css;
  if (text) n.textContent = text;
  return n;
};

function setButtonIcon(doc, btn, iconKey, size = 14) {
  const spec = ICON_SPECS[iconKey];
  if (!spec) return;
  if (btn.dataset) btn.dataset.icon = iconKey;
  if (typeof doc.createElementNS !== 'function' || typeof btn.replaceChildren !== 'function') {
    btn.textContent = spec[0];
    return;
  }
  const svg = doc.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of [
    ['viewBox', '0 0 16 16'],
    ['width', size],
    ['height', size],
    ['aria-hidden', 'true'],
  ]) {
    svg.setAttribute(k, String(v));
  }
  svg.style.display = 'block';
  for (let i = 1; i < spec.length; i++) {
    const [tag, attrs] = spec[i];
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  }
  btn.replaceChildren(svg);
}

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

function styleBtnActive(btn, active, warmAccent = false) {
  btn.style.borderColor = active ? '#57e6ff' : warmAccent ? 'rgba(68,245,154,0.68)' : 'rgba(87,230,255,0.28)';
  btn.style.background = active ? 'rgba(26,74,98,0.72)' : 'rgba(12,24,38,var(--replay-btn-alpha,0.32))';
  btn.style.color = active ? '#ffffff' : warmAccent ? '#9ffad0' : '#eaf4ff';
}

export function formatReplayTime(ticks, tickHz = 60) {
  const totalSec = Math.max(0, Math.floor((Number(ticks) || 0) / (tickHz > 0 ? tickHz : 60)));
  return `${String(Math.floor(totalSec / 60)).padStart(2, '0')}:${String(totalSec % 60).padStart(2, '0')}`;
}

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

function createTimelineRow(doc, { unlockAudio, controller, onScrubStateChange, onSync }) {
  const row = mk(doc, 'div', 'replay-timeline-row', 'display:flex;align-items:center;gap:7px;width:100%;');
  const curTimeEl = mk(
    doc,
    'span',
    'replay-time-label',
    'color:#eaf6ff;white-space:nowrap;font-variant-numeric:tabular-nums;min-width:40px;text-align:left;font-size:10.5px;',
    '00:00'
  );
  const scrubber = mk(
    doc,
    'input',
    'replay-scrubber',
    'flex:1;min-width:120px;height:14px;accent-color:#57e6ff;cursor:pointer;touch-action:manipulation;'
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
  const totalTimeEl = mk(
    doc,
    'span',
    'replay-time-total',
    'color:#9fd8ff;white-space:nowrap;font-variant-numeric:tabular-nums;min-width:38px;text-align:right;font-size:10.5px;',
    '00:00'
  );
  for (const c of [curTimeEl, scrubber, totalTimeEl]) row.appendChild(c);
  return { row, curTimeEl, scrubber, totalTimeEl };
}

function syncTimelineRow(tl, sectorBtns, prevBtn, nextBtn, timeline, isScrubbing, scrubPreviewTick) {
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

  SECTOR_LEVELS.forEach((lvl, i) => {
    const visible = lvl >= startLvl && lvl <= maxLvl;
    sectorBtns[i].style.display = visible ? 'inline-flex' : 'none';
    if (visible) styleBtnActive(sectorBtns[i], curLvl === lvl, cached.has(lvl));
  });
  if (prevBtn) prevBtn.style.opacity = curLvl > startLvl || currentTick > 0 ? '1' : '0.45';
  if (nextBtn) nextBtn.style.opacity = curLvl < maxLvl ? '1' : '0.45';
}

function syncAudioButton(doc, audioBtn, bgm, audio) {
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

function createTransportGroup(doc, { controller, onTogglePause, onJumpSector, onExit, onRestart, onSync }) {
  const group = mk(doc, 'div', '', 'display:flex;align-items:center;gap:4px;flex-wrap:wrap;');
  const pauseBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-pause', icon: 'pause', title: 'Pause replay', primary: true, size: 15 },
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

function createRightUtilityGroup(
  doc,
  { controller, unlockAudio, onAudioClick, onSpeedPillClick, onSettingsClick, showNotice, onSync }
) {
  const group = mk(doc, 'div', '', 'display:flex;align-items:center;gap:4px;margin-left:auto;');
  const speedPillBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-speed', label: '1x', title: 'Playback speed settings' },
    onSpeedPillClick
  );
  const settingsBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-settings', icon: 'settings', title: 'Replay settings (Speed & Opacity)' },
    onSettingsClick
  );
  settingsBtn.setAttribute?.('aria-haspopup', 'menu');
  settingsBtn.setAttribute?.('aria-expanded', 'false');
  group.appendChild(speedPillBtn);
  group.appendChild(settingsBtn);

  let exportBtn = null,
    importBtn = null;
  if (controller) {
    group.appendChild(makeDivider(doc));
    exportBtn = makeDeckBtn(doc, { id: 'replay-btn-export', icon: 'save', title: 'Save replay (.ibr2)' }, () => {
      Promise.resolve(controller.exportIbr2?.())
        .then((res) => {
          if (res?.bytes) {
            triggerBinaryDownload(doc, res.bytes, res.filename);
            showNotice(`Saved ${res.filename}`);
          }
        })
        .catch(() => showNotice('Export failed'));
    });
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
    importBtn = makeDeckBtn(doc, { id: 'replay-btn-import', icon: 'open', title: 'Open replay (.ibr2)' }, () =>
      importInput.click?.()
    );
    for (const c of [exportBtn, importBtn, importInput]) group.appendChild(c);
  }
  const audioBtn = makeDeckBtn(
    doc,
    { id: 'replay-btn-audio', icon: 'volumeOff', title: 'Unlock audio' },
    onAudioClick
  );
  group.appendChild(audioBtn);
  return { group, speedPillBtn, settingsBtn, exportBtn, importBtn, audioBtn };
}

function applyReplayOpacityVars(doc, opacity) {
  const rs = doc?.documentElement?.style;
  if (!rs?.setProperty) return;
  const a = deriveReplaySurfaceAlphas(clampReplayOpacity(opacity));
  rs.setProperty('--replay-bg-alpha', a.bg);
  rs.setProperty('--replay-btn-alpha', a.btn);
  rs.setProperty('--replay-popover-alpha', a.popover);
}

/** YouTube-inspired translucent media transport deck mounted lazily during replay playback. */
export function createReplayBar({
  state,
  audio,
  settingsStore = null,
  getLoopRef = () => null,
  onRestart = null,
  onExit = null,
  controller = null,
  doc = globalThis.document,
}) {
  let disposed = false,
    lastRenderMs = -1,
    isScrubbing = false,
    scrubPreviewTick = 0,
    scrubSeq = 0,
    statusNotice = '',
    statusNoticeUntil = 0,
    lastDeckBtn = null;
  let localOpacity = clampReplayOpacity(settingsStore?.get?.()?.replayBgOpacity ?? 0.25);

  const bar = mk(
    doc,
    'div',
    'replay-playback-bar',
    'position:fixed;bottom:10px;left:50%;transform:translateX(-50%);z-index:29;display:flex;flex-direction:column;align-items:stretch;gap:4px;width:min(520px,94vw);padding:6px 10px 5px;background:rgba(6,13,22,var(--replay-bg-alpha,0.25));border:1px solid rgba(87,230,255,0.36);border-radius:10px;box-shadow:0 6px 22px rgba(0,0,0,0.32);font:11px/1.2 monospace;color:#eaf4ff;text-shadow:var(--hud-text-shadow,0 1px 3px rgba(4,7,13,0.95));backdrop-filter:blur(var(--replay-blur,5px));-webkit-backdrop-filter:blur(var(--replay-blur,5px));pointer-events:auto;'
  );
  bar.setAttribute?.('role', 'region');
  bar.setAttribute?.('aria-label', 'Replay Media Player');

  const showNotice = (msg, ms = 3200) => {
    statusNotice = msg;
    statusNoticeUntil = performance.now() + ms;
    syncControls();
  };
  const unlockAudio = () => {
    audio?.init?.();
    if (audio?.sound?.ctx?.state === 'suspended') audio.sound.ctx.resume?.().catch?.(() => {});
  };
  const isReplayEnded = () => {
    const tl = controller?.getTimelineState?.();
    return Boolean(
      !tl?.seeking &&
      (tl?.ended ||
        state.session?.current === SESSION_STATE.REPLAY_ENDED ||
        (!state.userPaused && state.debugClockPaused))
    );
  };
  const applyPauseState = (paused) =>
    typeof controller?.setPaused === 'function'
      ? controller.setPaused(paused)
      : syncLegacySessionFlags(state, { userPaused: paused });

  const setPaused = (nextPaused) => {
    unlockAudio();
    const paused = Boolean(nextPaused);
    if (!paused && isReplayEnded()) return restartFromStart({ resetSpeed: false });
    applyPauseState(paused);
    if (paused) {
      audio?.silenceEngine?.();
      audio?.setPauseDuck?.(true);
    } else {
      audio?.setPauseDuck?.(false);
      getLoopRef?.()?.flushResumeClock?.();
    }
    syncControls();
  };

  const getOpacity = () => clampReplayOpacity(settingsStore?.get?.()?.replayBgOpacity ?? localOpacity);
  const setOpacity = (next) => {
    const op = (localOpacity = clampReplayOpacity(next, localOpacity));
    if (settingsStore?.patch) settingsStore.patch({ replayBgOpacity: op }, { markThemeCustom: true });
    else applyReplayOpacityVars(doc, op);
    syncControls();
    return op;
  };
  const setSpeed = (mul) => {
    unlockAudio();
    const clamped = (state.debugSpeedMul = clampReplaySpeed(mul));
    audio?.setSimSpeed?.(clamped);
    syncControls();
    return clamped;
  };

  const restartFromStart = ({ resetSpeed = true } = {}) => {
    unlockAudio();
    state.debugClockPaused = false;
    applyPauseState(false);
    if (resetSpeed) {
      state.debugSpeedMul = 1;
      audio?.setSimSpeed?.(1);
    }
    audio?.setPauseDuck?.(false);
    const prom =
      typeof controller?.restart === 'function'
        ? controller.restart()
        : typeof onRestart === 'function'
          ? onRestart()
          : controller?.seekToTick?.(0);
    Promise.resolve(prom)
      .catch(() => {})
      .finally(() => {
        getLoopRef?.()?.flushResumeClock?.();
        syncControls();
      });
    getLoopRef?.()?.flushResumeClock?.();
    syncControls();
  };

  const triggerRestart = () => restartFromStart({ resetSpeed: true });
  const handleTogglePlayPause = () => {
    if (isReplayEnded()) restartFromStart({ resetSpeed: false });
    else setPaused(!state.userPaused);
    return true;
  };
  const jumpSectorDelta = (delta) => {
    const tl = controller?.getTimelineState?.();
    if (!tl) return false;
    unlockAudio();
    const startLvl = tl.startLevel || 1;
    const curLvl = tl.level || startLvl;
    const target = Math.max(startLvl, Math.min(tl.maxLevel || startLvl, curLvl + delta));
    const prom = delta < 0 && target === curLvl ? controller.seekToTick?.(0) : controller.seekToSector?.(target);
    Promise.resolve(prom)
      .catch(() => {})
      .finally(syncControls);
    return true;
  };
  const isVisibleCtrl = (el) =>
    Boolean(el && !el.disabled && el.style?.display !== 'none' && !el.classList?.contains?.('is-hidden'));
  const getVisibleDeckButtons = () =>
    [
      transport.pauseBtn,
      transport.prevSectorBtn,
      transport.exitBtn,
      transport.nextSectorBtn,
      transport.restartBtn,
      ...transport.sectorBtns,
      rightUtils.speedPillBtn,
      rightUtils.settingsBtn,
      rightUtils.exportBtn,
      rightUtils.importBtn,
      rightUtils.audioBtn,
    ].filter(isVisibleCtrl);
  const scrubStep = (dir) => {
    const tl = controller?.getTimelineState?.();
    const total = Math.max(0, tl?.totalTicks || 0);
    if (!dir || total <= 0) return false;
    const step = Math.max(30, Math.min(300, Math.round(total / 40)));
    const base = Math.max(0, Math.min(total, isScrubbing ? scrubPreviewTick : tl.tick || 0));
    const target = Math.max(0, Math.min(total, base + (dir > 0 ? step : -step)));
    const seq = ++scrubSeq;
    isScrubbing = true;
    scrubPreviewTick = target;
    if (timelineUi?.scrubber) timelineUi.scrubber.value = String(target);
    showNotice(`SCRUB ${formatReplayTime(target)} / ${formatReplayTime(total)}`, 1400);
    unlockAudio();
    Promise.resolve(controller.seekToTick?.(target))
      .catch(() => {})
      .finally(() => {
        if (seq === scrubSeq) isScrubbing = false;
        syncControls();
      });
    return true;
  };
  const focusDeckBtn = (btn) => {
    lastDeckBtn = btn;
    btn.focus?.();
    return true;
  };
  const stepDeckVertical = (btns, btnIdx, scrubber) => {
    if (btnIdx !== -1 && scrubber) return (scrubber.focus?.(), true);
    if (!btns.length) return false;
    return focusDeckBtn(lastDeckBtn && btns.includes(lastDeckBtn) ? lastDeckBtn : btns[0]);
  };
  const stepDeckHorizontal = (btns, btnIdx, scrubber, dx) => {
    if (btnIdx !== -1) return focusDeckBtn(btns[(btnIdx + (dx > 0 ? 1 : -1) + btns.length) % btns.length]);
    scrubber?.focus?.();
    return scrubStep(dx);
  };
  const navigateGamepad = (dx, dy) => {
    if (disposed) return false;
    if (settingsMenu?.isOpen?.()) return Boolean(settingsMenu.navigateGamepad?.(dx, dy));
    const btns = getVisibleDeckButtons();
    const scrubber = isVisibleCtrl(timelineUi?.scrubber) ? timelineUi.scrubber : null;
    const btnIdx = btns.indexOf(doc?.activeElement || null);
    if (dy !== 0) return stepDeckVertical(btns, btnIdx, scrubber);
    return dx !== 0 ? stepDeckHorizontal(btns, btnIdx, scrubber, dx) : false;
  };
  const activateGamepad = () => {
    if (disposed) return false;
    if (settingsMenu?.isOpen?.()) return Boolean(settingsMenu.activateGamepad?.());
    const btns = getVisibleDeckButtons();
    const active = doc?.activeElement || null;
    if (!active || !btns.includes(active)) return false;
    lastDeckBtn = active;
    active.click?.();
    if (!disposed) {
      if (settingsMenu?.isOpen?.()) settingsMenu.focusDefault?.();
      else if (active !== transport.exitBtn && isVisibleCtrl(active)) active.focus?.();
    }
    return true;
  };
  const backGamepad = () => {
    if (disposed || !settingsMenu?.isOpen?.()) return false;
    const res = Boolean(settingsMenu.backGamepad?.());
    if (!settingsMenu.isOpen() && lastDeckBtn && isVisibleCtrl(lastDeckBtn)) lastDeckBtn.focus?.();
    return res;
  };
  const toggleSettingsGamepad = (view = 'speed') => {
    if (disposed) return false;
    if (settingsMenu?.isOpen?.()) {
      settingsMenu.close();
      if (lastDeckBtn && isVisibleCtrl(lastDeckBtn)) lastDeckBtn.focus?.();
      return false;
    }
    settingsMenu?.open?.(view, { focus: true });
    return true;
  };
  const exitReplay = () => {
    if (disposed || !onExit) return false;
    onExit();
    return true;
  };
  const handleAudioClick = () => {
    if (audio?.getBgmState?.()?.audioCtxState !== 'running') {
      unlockAudio();
    } else {
      const nextMute = !audio?.isMuted?.();
      audio?.toggleMute?.();
      if (typeof audio?.toggleBgm === 'function' && Boolean(audio?.isBgmEnabled?.()) === nextMute)
        audio.toggleBgm();
    }
    syncControls();
  };

  const timelineUi = controller
    ? createTimelineRow(doc, {
        unlockAudio,
        controller,
        onScrubStateChange: (active, previewTick) => {
          isScrubbing = active;
          scrubPreviewTick = previewTick;
          syncControls();
        },
        onSync: () => syncControls(),
      })
    : null;
  const controlsRow = mk(
    doc,
    'div',
    'replay-controls-row',
    'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px;'
  );
  let settingsMenu = null;
  const transport = createTransportGroup(doc, {
    controller,
    onTogglePause: handleTogglePlayPause,
    onJumpSector: jumpSectorDelta,
    onExit,
    onRestart: triggerRestart,
    onSync: () => syncControls(),
  });
  const rightUtils = createRightUtilityGroup(doc, {
    controller,
    unlockAudio,
    onAudioClick: handleAudioClick,
    onSpeedPillClick: () => settingsMenu?.toggle('speed'),
    onSettingsClick: () => settingsMenu?.toggle('main'),
    showNotice,
    onSync: () => syncControls(),
  });
  settingsMenu = createReplaySettingsMenu({
    doc,
    getSpeed: () => state.debugSpeedMul ?? 1,
    onSpeedChange: setSpeed,
    getOpacity,
    onOpacityChange: setOpacity,
    onOpenChange: (isOpen) => {
      rightUtils.settingsBtn.setAttribute?.('aria-expanded', String(isOpen));
      styleBtnActive(rightUtils.settingsBtn, isOpen);
    },
  });

  const onDocPointerDown = (e) => {
    if (settingsMenu?.isOpen() && !(typeof bar.contains === 'function' && bar.contains(e.target)))
      settingsMenu.close();
  };
  doc.addEventListener?.('pointerdown', onDocPointerDown);
  const unsubTheme = settingsStore?.subscribe?.('ui', () => {
    localOpacity = clampReplayOpacity(settingsStore.get().replayBgOpacity, localOpacity);
    syncControls();
  });
  controlsRow.appendChild(transport.group);
  controlsRow.appendChild(rightUtils.group);
  const badgeEl = mk(
    doc,
    'div',
    'replay-audio-badge',
    'color:#7de3ff;font-size:10px;line-height:1.2;text-align:center;opacity:0.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:var(--hud-text-shadow,0 1px 3px rgba(4,7,13,0.95));'
  );

  for (const c of [settingsMenu.element, timelineUi?.row, controlsRow, badgeEl]) if (c) bar.appendChild(c);
  doc.body?.appendChild?.(bar);
  doc.body?.classList?.add?.('replay-deck-open');
  if (!settingsStore) applyReplayOpacityVars(doc, localOpacity);

  function syncBadge(bgm, timeline, paused) {
    if (statusNotice && performance.now() < statusNoticeUntil) {
      badgeEl.textContent = statusNotice;
      badgeEl.style.color = '#7de3ff';
      return;
    }
    statusNotice = '';
    const compat = timeline?.simCompat;
    const hasMismatch = Boolean(compat && compat.compatible === false && compat.warning);
    const audioStr = formatReplayAudioBadge(bgm, paused);
    badgeEl.textContent = hasMismatch ? `⚠ ${compat.warning} · ${audioStr}` : audioStr;
    badgeEl.style.color = hasMismatch ? '#ffb020' : '#7de3ff';
  }

  function syncControls() {
    if (disposed) return;
    const bgm = audio?.getBgmState?.() ?? null;
    const timeline = controller?.getTimelineState?.() ?? null;
    const ended = Boolean(timeline?.ended || state.session?.current === SESSION_STATE.REPLAY_ENDED);
    const paused = Boolean(ended || state.userPaused || state.debugClockPaused) && !timeline?.seeking;
    const speed = clampReplaySpeed(state.debugSpeedMul ?? 1);

    const pauseIcon = paused ? 'play' : 'pause';
    if (transport.pauseBtn.dataset?.icon !== pauseIcon) setButtonIcon(doc, transport.pauseBtn, pauseIcon, 15);
    const pauseTitle = ended ? 'Play replay from 00:00' : paused ? 'Play replay' : 'Pause replay';
    transport.pauseBtn.title = pauseTitle;
    transport.pauseBtn.setAttribute?.('aria-label', pauseTitle);
    styleBtnActive(transport.pauseBtn, !paused);

    rightUtils.speedPillBtn.textContent = formatReplaySpeedBadge(speed);
    styleBtnActive(rightUtils.speedPillBtn, Math.abs(speed - 1) >= 0.005);
    styleBtnActive(rightUtils.settingsBtn, Boolean(settingsMenu?.isOpen()));
    settingsMenu?.sync?.();
    if (rightUtils.exportBtn)
      rightUtils.exportBtn.style.display = timeline?.canExportIbr2 ? 'inline-flex' : 'none';
    syncAudioButton(doc, rightUtils.audioBtn, bgm, audio);
    syncTimelineRow(
      timelineUi,
      transport.sectorBtns,
      transport.prevSectorBtn,
      transport.nextSectorBtn,
      timeline,
      isScrubbing,
      scrubPreviewTick
    );
    syncBadge(bgm, timeline, paused);
  }

  function render(nowMs = performance.now()) {
    if (disposed || (lastRenderMs >= 0 && nowMs - lastRenderMs < 100)) return;
    lastRenderMs = nowMs;
    syncControls();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubTheme?.();
    doc.removeEventListener?.('pointerdown', onDocPointerDown);
    settingsMenu?.close?.();
    doc.body?.classList?.remove?.('replay-deck-open');
    bar.remove?.();
  }

  syncControls();
  return {
    element: bar,
    render,
    syncControls,
    setPaused,
    setSpeed,
    setOpacity,
    getOpacity,
    openSettings: (view = 'main') => settingsMenu?.open?.(view),
    closeSettings: () => settingsMenu?.close?.(),
    isSettingsOpen: () => Boolean(settingsMenu?.isOpen?.()),
    getSettingsView: () => settingsMenu?.getView?.() ?? 'main',
    isDisposed: () => disposed,
    togglePlayPause: handleTogglePlayPause,
    jumpSector: jumpSectorDelta,
    scrubStep,
    toggleSettingsGamepad,
    exit: exitReplay,
    navigateGamepad,
    activateGamepad,
    backGamepad,
    handleEscape: () => Boolean(settingsMenu?.handleEscape?.()),
    restart: triggerRestart,
    dispose,
  };
}
