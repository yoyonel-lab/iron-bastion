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

const ICON_SPECS = Object.freeze({
  play: Object.freeze({
    glyph: '▶',
    shapes: Object.freeze([['polygon', { points: '4,2.5 13.5,8 4,13.5', fill: 'currentColor' }]]),
  }),
  pause: Object.freeze({
    glyph: '⏸',
    shapes: Object.freeze([
      ['rect', { x: '3.5', y: '2.5', width: '3.2', height: '11', rx: '0.8', fill: 'currentColor' }],
      ['rect', { x: '9.3', y: '2.5', width: '3.2', height: '11', rx: '0.8', fill: 'currentColor' }],
    ]),
  }),
  stop: Object.freeze({
    glyph: '■',
    shapes: Object.freeze([
      ['rect', { x: '3.2', y: '3.2', width: '9.6', height: '9.6', rx: '1.2', fill: 'currentColor' }],
    ]),
  }),
  prev: Object.freeze({
    glyph: '⏮',
    shapes: Object.freeze([
      ['rect', { x: '2.4', y: '3', width: '2.1', height: '10', rx: '0.5', fill: 'currentColor' }],
      ['polygon', { points: '13.5,3 6,8 13.5,13', fill: 'currentColor' }],
    ]),
  }),
  next: Object.freeze({
    glyph: '⏭',
    shapes: Object.freeze([
      ['polygon', { points: '2.5,3 10,8 2.5,13', fill: 'currentColor' }],
      ['rect', { x: '11.5', y: '3', width: '2.1', height: '10', rx: '0.5', fill: 'currentColor' }],
    ]),
  }),
  restart: Object.freeze({
    glyph: '↺',
    shapes: Object.freeze([
      [
        'path',
        {
          d: 'M12.5 8A4.5 4.5 0 1 1 11 4.6',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.8',
          'stroke-linecap': 'round',
        },
      ],
      ['polygon', { points: '12.5,2 13,6 9,5.2', fill: 'currentColor' }],
    ]),
  }),
  save: Object.freeze({
    glyph: '⬇',
    shapes: Object.freeze([
      [
        'path',
        {
          d: 'M8 2.2v7.2M5 6.8L8 10l3-3.2M2.8 12.6h10.4',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.7',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
      ],
    ]),
  }),
  open: Object.freeze({
    glyph: '⏏',
    shapes: Object.freeze([
      [
        'path',
        {
          d: 'M2.2 4.2h4.2l1.3 1.5h6.1v6.9H2.2z',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.5',
          'stroke-linejoin': 'round',
        },
      ],
    ]),
  }),
  volumeOn: Object.freeze({
    glyph: '🔊',
    shapes: Object.freeze([
      ['polygon', { points: '2.2,6 5.2,6 8.8,3 8.8,13 5.2,10 2.2,10', fill: 'currentColor' }],
      [
        'path',
        {
          d: 'M11 5.6a3.4 3.4 0 0 1 0 4.8M12.8 3.8a6 6 0 0 1 0 8.4',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.5',
          'stroke-linecap': 'round',
        },
      ],
    ]),
  }),
  volumeOff: Object.freeze({
    glyph: '🔇',
    shapes: Object.freeze([
      ['polygon', { points: '2.2,6 5.2,6 8.8,3 8.8,13 5.2,10 2.2,10', fill: 'currentColor' }],
      [
        'path',
        {
          d: 'M10.8 5.8l3.4 4.4M14.2 5.8l-3.4 4.4',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round',
        },
      ],
    ]),
  }),
  settings: Object.freeze({
    glyph: '⚙',
    shapes: Object.freeze([
      ['circle', { cx: '8', cy: '8', r: '2.3', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' }],
      [
        'path',
        {
          d: 'M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.7',
          'stroke-linecap': 'round',
        },
      ],
      ['circle', { cx: '8', cy: '8', r: '4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3' }],
    ]),
  }),
});

const AUDIO_BTN_STYLES = Object.freeze({
  locked: Object.freeze({ icon: 'volumeOff', title: 'Unlock audio', border: '#fbbf24', color: '#fde68a' }),
  muted: Object.freeze({
    icon: 'volumeOff',
    title: 'Unmute replay audio',
    border: 'rgba(255,107,107,0.6)',
    color: '#ff9ea8',
  }),
  running: Object.freeze({
    icon: 'volumeOn',
    title: 'Mute replay audio',
    border: 'rgba(87,230,255,0.42)',
    color: '#7de3ff',
  }),
});

function setButtonIcon(doc, btn, iconKey, size = 14) {
  const spec = ICON_SPECS[iconKey];
  if (!spec) return;
  if (btn.dataset) btn.dataset.icon = iconKey;
  if (typeof doc.createElementNS !== 'function' || typeof btn.replaceChildren !== 'function') {
    btn.textContent = spec.glyph;
    return;
  }
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.style.display = 'block';
  for (let i = 0; i < spec.shapes.length; i++) {
    const [tag, attrs] = spec.shapes[i];
    const node = doc.createElementNS(SVG_NS, tag);
    const keys = Object.keys(attrs);
    for (let j = 0; j < keys.length; j++) node.setAttribute(keys[j], attrs[keys[j]]);
    svg.appendChild(node);
  }
  btn.replaceChildren(svg);
}

function makeDeckBtn(doc, { label = '', icon = null, title = '', primary = false, size = 14 }, onClick) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.classList?.add?.('replay-deck-btn');
  if (primary) btn.classList?.add?.('is-primary');
  if (title) {
    btn.title = title;
    btn.setAttribute?.('aria-label', title);
  }
  const minW = primary ? '32px' : icon ? '26px' : 'auto';
  const pad = primary ? '4px 7px' : icon ? '4px 5px' : '3px 6px';
  const height = primary ? '26px' : '24px';
  btn.style.cssText = `display:inline-flex;align-items:center;justify-content:center;gap:3px;min-width:${minW};height:${height};background:rgba(12,24,38,var(--replay-btn-alpha,0.32));color:var(--ink,#eaf4ff);border:1px solid rgba(87,230,255,0.36);border-radius:5px;padding:${pad};font:600 10.5px/1 monospace;cursor:pointer;touch-action:manipulation;white-space:nowrap;text-shadow:var(--hud-text-shadow,0 1px 3px rgba(4,7,13,0.95));`;
  if (icon) setButtonIcon(doc, btn, icon, size);
  else btn.textContent = label;
  btn.addEventListener('click', () => {
    btn.blur?.();
    onClick();
  });
  return btn;
}

function makeDivider(doc) {
  const sep = doc.createElement('span');
  sep.setAttribute?.('aria-hidden', 'true');
  sep.style.cssText = 'width:1px;height:16px;background:rgba(87,230,255,0.22);margin:0 2px;flex-shrink:0;';
  return sep;
}

function styleBtnActive(btn, active, warmAccent = false) {
  const inactiveBorder = warmAccent ? 'rgba(68,245,154,0.68)' : 'rgba(87,230,255,0.28)';
  btn.style.borderColor = active ? '#57e6ff' : inactiveBorder;
  btn.style.background = active ? 'rgba(26,74,98,0.72)' : 'rgba(12,24,38,var(--replay-btn-alpha,0.32))';
  btn.style.color = active ? '#ffffff' : warmAccent ? '#9ffad0' : '#eaf4ff';
}

export function formatReplayTime(ticks, tickHz = 60) {
  const safeHz = tickHz > 0 ? tickHz : 60;
  const totalSec = Math.max(0, Math.floor((Number(ticks) || 0) / safeHz));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatReplayAudioBadge(bgm, paused) {
  if (!bgm) return 'BGM --';
  const track = bgm.trackKey || 'idle';
  const simStr = Number.isFinite(bgm.songTimeSec) ? `${bgm.songTimeSec.toFixed(2)}s` : '--';
  if (bgm.audioCtxState !== 'running') {
    return `BGM ${track} · sim ${simStr} · AUDIO LOCKED`;
  }
  if (paused) {
    return `BGM ${track} · sim ${simStr} · PAUSED · R${bgm.resyncCount || 0}`;
  }
  if (bgm.fastForwardMuted) {
    return `BGM ${track} · sim ${simStr} · FF-MUTE (${bgm.speedMul}x) · R${bgm.resyncCount || 0}`;
  }
  const ctxStr = Number.isFinite(bgm.audioCtxSongTimeSec) ? `${bgm.audioCtxSongTimeSec.toFixed(2)}s` : '--';
  const drift = Number.isFinite(bgm.driftMs) ? `${bgm.driftMs >= 0 ? '+' : ''}${Math.round(bgm.driftMs)}ms` : '--';
  return `BGM ${track} · sim ${simStr} · ctx ${ctxStr} · Δ ${drift} · R${bgm.resyncCount || 0}`;
}

function createTimelineRow(doc, { unlockAudio, controller, onScrubStateChange, onSync }) {
  const row = doc.createElement('div');
  row.id = 'replay-timeline-row';
  row.style.cssText = 'display:flex;align-items:center;gap:7px;width:100%;';

  const curTimeEl = doc.createElement('span');
  curTimeEl.id = 'replay-time-label';
  curTimeEl.style.cssText =
    'color:#eaf6ff;white-space:nowrap;font-variant-numeric:tabular-nums;min-width:40px;text-align:left;font-size:10.5px;';
  curTimeEl.textContent = '00:00';

  const scrubber = doc.createElement('input');
  scrubber.type = 'range';
  scrubber.id = 'replay-scrubber';
  scrubber.min = '0';
  scrubber.max = '0';
  scrubber.step = '1';
  scrubber.value = '0';
  scrubber.setAttribute?.('aria-label', 'Replay timeline position');
  scrubber.style.cssText =
    'flex:1;min-width:120px;height:14px;accent-color:#57e6ff;cursor:pointer;touch-action:manipulation;';

  scrubber.addEventListener('input', () => {
    onScrubStateChange(true, Number(scrubber.value) || 0);
  });
  scrubber.addEventListener('change', () => {
    const target = Number(scrubber.value) || 0;
    onScrubStateChange(false, target);
    unlockAudio();
    Promise.resolve(controller?.seekToTick?.(target))
      .catch(() => {})
      .finally(() => onSync());
  });

  const totalTimeEl = doc.createElement('span');
  totalTimeEl.id = 'replay-time-total';
  totalTimeEl.style.cssText =
    'color:#9fd8ff;white-space:nowrap;font-variant-numeric:tabular-nums;min-width:38px;text-align:right;font-size:10.5px;';
  totalTimeEl.textContent = '00:00';

  row.appendChild(curTimeEl);
  row.appendChild(scrubber);
  row.appendChild(totalTimeEl);
  return { row, curTimeEl, scrubber, totalTimeEl };
}

function syncSectorButtons(sectorBtns, startLvl, maxLvl, curLvl, cachedLevels) {
  for (let i = 0; i < SECTOR_LEVELS.length; i++) {
    const lvl = SECTOR_LEVELS[i];
    const btn = sectorBtns[i];
    const visible = lvl >= startLvl && lvl <= maxLvl;
    btn.style.display = visible ? 'inline-flex' : 'none';
    if (visible) styleBtnActive(btn, curLvl === lvl, cachedLevels.has(lvl));
  }
}

function syncTimelineRow(tl, sectorBtns, prevBtn, nextBtn, timeline, isScrubbing, scrubPreviewTick) {
  if (!tl || !timeline) return;
  const totalTicks = Math.max(0, timeline.totalTicks || 0);
  const currentTick = Math.max(0, Math.min(timeline.tick || 0, totalTicks));
  const startLvl = timeline.startLevel || 1;
  const maxLvl = timeline.maxLevel || startLvl;
  const curLvl = timeline.level || startLvl;
  const cachedLevels = new Set((timeline.checkpoints || []).map((c) => c.level));

  tl.scrubber.max = String(totalTicks);
  if (!isScrubbing) tl.scrubber.value = String(currentTick);
  tl.scrubber.disabled = totalTicks <= 0;

  const displayTick = isScrubbing ? scrubPreviewTick : currentTick;
  tl.curTimeEl.textContent = `${timeline.seeking ? 'SEEK ' : ''}${formatReplayTime(displayTick)}`;
  tl.totalTimeEl.textContent = formatReplayTime(totalTicks);

  syncSectorButtons(sectorBtns, startLvl, maxLvl, curLvl, cachedLevels);
  if (prevBtn) prevBtn.style.opacity = curLvl > startLvl || currentTick > 0 ? '1' : '0.45';
  if (nextBtn) nextBtn.style.opacity = curLvl < maxLvl ? '1' : '0.45';
}

function syncAudioButton(doc, audioBtn, bgm, audio) {
  const locked = bgm?.audioCtxState !== 'running';
  const muted = !locked && Boolean(audio?.isMuted?.() && !audio?.isBgmEnabled?.());
  const stateKey = locked ? 'locked' : muted ? 'muted' : 'running';
  const style = AUDIO_BTN_STYLES[stateKey];
  if (audioBtn.dataset?.audioState !== stateKey) {
    if (audioBtn.dataset) audioBtn.dataset.audioState = stateKey;
    setButtonIcon(doc, audioBtn, style.icon);
  }
  audioBtn.title = style.title;
  audioBtn.setAttribute?.('aria-label', style.title);
  audioBtn.style.borderColor = style.border;
  audioBtn.style.color = style.color;
}

function createTransportGroup(doc, { controller, onTogglePause, onJumpSector, onExit, onRestart, onSync }) {
  const group = doc.createElement('div');
  group.style.cssText = 'display:flex;align-items:center;gap:4px;flex-wrap:wrap;';

  const pauseBtn = makeDeckBtn(
    doc,
    { icon: 'pause', title: 'Pause replay', primary: true, size: 15 },
    onTogglePause
  );
  pauseBtn.id = 'replay-btn-pause';

  const prevSectorBtn = controller
    ? makeDeckBtn(doc, { icon: 'prev', title: 'Previous sector / Rewind' }, () => onJumpSector(-1))
    : null;
  if (prevSectorBtn) prevSectorBtn.id = 'replay-btn-prev-sector';

  const exitBtn = onExit ? makeDeckBtn(doc, { icon: 'stop', title: 'Stop & Exit Replay' }, onExit) : null;
  if (exitBtn) {
    exitBtn.id = 'replay-btn-exit';
    exitBtn.style.borderColor = 'rgba(255,107,107,0.52)';
    exitBtn.style.color = '#ffb0b8';
  }

  const nextSectorBtn = controller
    ? makeDeckBtn(doc, { icon: 'next', title: 'Next sector' }, () => onJumpSector(1))
    : null;
  if (nextSectorBtn) nextSectorBtn.id = 'replay-btn-next-sector';

  const restartBtn = makeDeckBtn(doc, { icon: 'restart', title: 'Restart replay from 00:00' }, onRestart);
  restartBtn.id = 'replay-btn-restart';

  for (const el of [pauseBtn, prevSectorBtn, exitBtn, nextSectorBtn, restartBtn]) {
    if (el) group.appendChild(el);
  }

  const sectorBtns = controller
    ? SECTOR_LEVELS.map((lvl) => {
        const btn = makeDeckBtn(doc, { label: `S${lvl}`, title: `Jump to Sector 0${lvl}` }, () => {
          Promise.resolve(controller.seekToSector?.(lvl))
            .catch(() => {})
            .finally(onSync);
        });
        btn.id = `replay-btn-s${lvl}`;
        btn.dataset.sector = String(lvl);
        return btn;
      })
    : [];

  if (sectorBtns.length > 0) {
    group.appendChild(makeDivider(doc));
    for (const sb of sectorBtns) group.appendChild(sb);
  }

  return { group, pauseBtn, prevSectorBtn, exitBtn, nextSectorBtn, restartBtn, sectorBtns };
}

function createRightUtilityGroup(
  doc,
  { controller, unlockAudio, onAudioClick, onSpeedPillClick, onSettingsClick, showNotice, onSync }
) {
  const group = doc.createElement('div');
  group.style.cssText = 'display:flex;align-items:center;gap:4px;margin-left:auto;';

  const speedPillBtn = makeDeckBtn(doc, { label: '1x', title: 'Playback speed settings' }, onSpeedPillClick);
  speedPillBtn.id = 'replay-btn-speed';
  group.appendChild(speedPillBtn);

  const settingsBtn = makeDeckBtn(
    doc,
    { icon: 'settings', title: 'Replay settings (Speed & Opacity)' },
    onSettingsClick
  );
  settingsBtn.id = 'replay-btn-settings';
  settingsBtn.setAttribute?.('aria-haspopup', 'menu');
  settingsBtn.setAttribute?.('aria-expanded', 'false');
  group.appendChild(settingsBtn);

  let exportBtn = null;
  if (controller) {
    group.appendChild(makeDivider(doc));
    exportBtn = makeDeckBtn(doc, { icon: 'save', title: 'Save replay (.ibr2)' }, () => {
      Promise.resolve(controller.exportIbr2?.())
        .then((res) => {
          if (res?.bytes) {
            triggerBinaryDownload(doc, res.bytes, res.filename);
            showNotice(`Saved ${res.filename}`);
          }
        })
        .catch(() => showNotice('Export failed'));
    });
    exportBtn.id = 'replay-btn-export';

    const importInput = doc.createElement('input');
    importInput.type = 'file';
    importInput.id = 'replay-file-import';
    importInput.accept = '.ibr2,.bin,.gz';
    importInput.style.display = 'none';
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

    const importBtn = makeDeckBtn(doc, { icon: 'open', title: 'Open replay (.ibr2)' }, () =>
      importInput.click?.()
    );
    importBtn.id = 'replay-btn-import';
    group.appendChild(exportBtn);
    group.appendChild(importBtn);
    group.appendChild(importInput);
  }

  const audioBtn = makeDeckBtn(doc, { icon: 'volumeOff', title: 'Unlock audio' }, onAudioClick);
  audioBtn.id = 'replay-btn-audio';
  group.appendChild(audioBtn);

  return { group, speedPillBtn, settingsBtn, exportBtn, audioBtn };
}

function applyReplayOpacityVars(doc, opacity) {
  const rootStyle = doc?.documentElement?.style;
  if (!rootStyle?.setProperty) return;
  const alphas = deriveReplaySurfaceAlphas(clampReplayOpacity(opacity));
  rootStyle.setProperty('--replay-bg-alpha', alphas.bg);
  rootStyle.setProperty('--replay-btn-alpha', alphas.btn);
  rootStyle.setProperty('--replay-popover-alpha', alphas.popover);
}

/**
 * YouTube-inspired translucent media transport deck mounted lazily during replay playback.
 * Full-width top seek bar, classic transport icons, S1/S2/S3 chapter pills, Save/Load `.ibr2`,
 * Speaker control, and floating Settings Popover (presets + fine `0.25x..4.00x` speed slider
 * & live background opacity control with high default transparency for mobile visibility).
 */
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
  let disposed = false;
  let lastRenderMs = -1;
  let isScrubbing = false;
  let scrubPreviewTick = 0;
  let statusNotice = '';
  let statusNoticeUntil = 0;
  let localOpacity = clampReplayOpacity(settingsStore?.get?.()?.replayBgOpacity ?? 0.25);

  const bar = doc.createElement('div');
  bar.id = 'replay-playback-bar';
  bar.setAttribute?.('role', 'region');
  bar.setAttribute?.('aria-label', 'Replay Media Player');
  bar.style.cssText =
    'position:fixed;bottom:10px;left:50%;transform:translateX(-50%);z-index:29;display:flex;flex-direction:column;align-items:stretch;gap:4px;width:min(520px,94vw);padding:6px 10px 5px;background:rgba(6,13,22,var(--replay-bg-alpha,0.25));border:1px solid rgba(87,230,255,0.36);border-radius:10px;box-shadow:0 6px 22px rgba(0,0,0,0.32);font:11px/1.2 monospace;color:#eaf4ff;text-shadow:var(--hud-text-shadow,0 1px 3px rgba(4,7,13,0.95));backdrop-filter:blur(var(--replay-blur,5px));-webkit-backdrop-filter:blur(var(--replay-blur,5px));pointer-events:auto;';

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
    if (tl?.seeking) return false;
    return Boolean(
      tl?.ended ||
      state.session?.current === SESSION_STATE.REPLAY_ENDED ||
      (!state.userPaused && state.debugClockPaused)
    );
  };

  const applyPauseState = (paused) => {
    if (typeof controller?.setPaused === 'function') {
      controller.setPaused(paused);
    } else {
      syncLegacySessionFlags(state, { userPaused: paused });
    }
  };

  const setPaused = (nextPaused) => {
    unlockAudio();
    const paused = Boolean(nextPaused);
    if (!paused && isReplayEnded()) {
      restartFromStart({ resetSpeed: false });
      return;
    }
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
    const op = clampReplayOpacity(next, localOpacity);
    localOpacity = op;
    if (settingsStore?.patch) {
      settingsStore.patch({ replayBgOpacity: op }, { markThemeCustom: true });
    } else {
      applyReplayOpacityVars(doc, op);
    }
    syncControls();
    return op;
  };

  const setSpeed = (mul) => {
    unlockAudio();
    const clamped = clampReplaySpeed(mul);
    state.debugSpeedMul = clamped;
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
    if (isReplayEnded()) {
      restartFromStart({ resetSpeed: false });
      return;
    }
    setPaused(!state.userPaused);
  };

  const jumpSectorDelta = (delta) => {
    const tl = controller?.getTimelineState?.();
    if (!tl) return;
    unlockAudio();
    const startLvl = tl.startLevel || 1;
    const maxLvl = tl.maxLevel || startLvl;
    const curLvl = tl.level || startLvl;
    const target = Math.max(startLvl, Math.min(maxLvl, curLvl + delta));
    const prom = delta < 0 && target === curLvl ? controller.seekToTick?.(0) : controller.seekToSector?.(target);
    Promise.resolve(prom)
      .catch(() => {})
      .finally(syncControls);
  };

  const handleAudioClick = () => {
    const bgm = audio?.getBgmState?.();
    if (bgm?.audioCtxState !== 'running') {
      unlockAudio();
    } else {
      const nextMute = !audio?.isMuted?.();
      if (typeof audio?.toggleMute === 'function') audio.toggleMute();
      if (typeof audio?.toggleBgm === 'function' && Boolean(audio?.isBgmEnabled?.()) === nextMute) {
        audio.toggleBgm();
      }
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

  const controlsRow = doc.createElement('div');
  controlsRow.id = 'replay-controls-row';
  controlsRow.style.cssText =
    'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px;';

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
    if (!settingsMenu?.isOpen()) return;
    if (typeof bar.contains === 'function' && bar.contains(e.target)) return;
    settingsMenu.close();
  };
  doc.addEventListener?.('pointerdown', onDocPointerDown);

  const unsubTheme = settingsStore?.subscribe?.('ui', () => {
    localOpacity = clampReplayOpacity(settingsStore.get().replayBgOpacity, localOpacity);
    syncControls();
  });

  controlsRow.appendChild(transport.group);
  controlsRow.appendChild(rightUtils.group);

  const badgeEl = doc.createElement('div');
  badgeEl.id = 'replay-audio-badge';
  badgeEl.style.cssText =
    'color:#7de3ff;font-size:10px;line-height:1.2;text-align:center;opacity:0.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:var(--hud-text-shadow,0 1px 3px rgba(4,7,13,0.95));';

  bar.appendChild(settingsMenu.element);
  if (timelineUi) bar.appendChild(timelineUi.row);
  bar.appendChild(controlsRow);
  bar.appendChild(badgeEl);
  doc.body?.appendChild?.(bar);
  doc.body?.classList?.add?.('replay-deck-open');
  if (!settingsStore) applyReplayOpacityVars(doc, localOpacity);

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

    const compat = timeline?.simCompat;
    const hasMismatch = Boolean(compat && compat.compatible === false && compat.warning);
    if (statusNotice && performance.now() < statusNoticeUntil) {
      badgeEl.textContent = statusNotice;
      badgeEl.style.color = '#7de3ff';
    } else if (hasMismatch) {
      statusNotice = '';
      badgeEl.textContent = `⚠ ${compat.warning} · ${formatReplayAudioBadge(bgm, paused)}`;
      badgeEl.style.color = '#ffb020';
    } else {
      statusNotice = '';
      badgeEl.textContent = formatReplayAudioBadge(bgm, paused);
      badgeEl.style.color = '#7de3ff';
    }
  }

  function render(nowMs = performance.now()) {
    if (disposed) return;
    if (lastRenderMs >= 0 && nowMs - lastRenderMs < 100) return;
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
    handleEscape: () => Boolean(settingsMenu?.handleEscape?.()),
    restart: triggerRestart,
    dispose,
  };
}
