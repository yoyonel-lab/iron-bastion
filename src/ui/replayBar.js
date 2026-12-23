// @ts-check
import { SESSION_STATE, syncLegacySessionFlags } from '../core/sessionFsm.js';
import {
  clampReplayOpacity,
  clampReplaySpeed,
  createReplaySettingsMenu,
  formatReplaySpeedBadge,
} from './replaySettingsMenu.js';
import {
  applyReplayOpacityVars,
  createRightUtilityGroup,
  createTimelineRow,
  createTransportGroup,
  formatReplayAudioBadge,
  formatReplayTime,
  mk,
  setButtonIcon,
  styleBtnActive,
  syncAudioButton,
  syncTimelineRow,
} from './replayBarControls.js';

/** Re-exported audio/time formatters from `replayBarControls.js`. */
export { formatReplayAudioBadge, formatReplayTime };

const DEFAULT_NOTICE_MS = 3200;
const RENDER_THROTTLE_MS = 100;
const DEFAULT_REPLAY_OPACITY = 0.25;

/**
 * YouTube-inspired translucent media transport deck mounted lazily during replay playback.
 * @param {object} opts Deck dependencies.
 * @param {any} opts.state Mutable simulation state.
 * @param {any} opts.audio Audio controller.
 * @param {any} [opts.settingsStore=null] Reactive settings store (persists replay opacity).
 * @param {() => any} [opts.getLoopRef] Returns main game loop handle for clock flush on resume/seek.
 * @param {(() => any)|null} [opts.onRestart=null] Fallback restart callback when controller lacks `restart()`.
 * @param {(() => void)|null} [opts.onExit=null] Exit replay callback.
 * @param {any} [opts.controller=null] Replay playback controller.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @returns {object} Replay bar controller API.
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
  let disposed = false,
    lastRenderMs = -1,
    isScrubbing = false,
    scrubPreviewTick = 0,
    scrubSeq = 0,
    statusNotice = '',
    statusNoticeUntil = 0,
    lastDeckBtn = null;
  let localOpacity = clampReplayOpacity(settingsStore?.get?.()?.replayBgOpacity ?? DEFAULT_REPLAY_OPACITY);

  const bar = mk(
    doc,
    'div',
    'replay-playback-bar',
    'position:fixed;bottom:10px;left:50%;transform:translateX(-50%);z-index:29;display:flex;flex-direction:column;align-items:stretch;gap:4px;width:min(520px,94vw);padding:6px 10px 5px;background:rgba(6,13,22,var(--replay-bg-alpha,0.25));border:1px solid rgba(87,230,255,0.36);border-radius:10px;box-shadow:0 6px 22px rgba(0,0,0,0.32);font:11px/1.2 monospace;color:#eaf4ff;text-shadow:var(--hud-text-shadow,0 1px 3px rgba(4,7,13,0.95));backdrop-filter:blur(var(--replay-blur,5px));-webkit-backdrop-filter:blur(var(--replay-blur,5px));pointer-events:auto;'
  );
  bar.setAttribute?.('role', 'region');
  bar.setAttribute?.('aria-label', 'Replay Media Player');

  const showNotice = (msg, ms = DEFAULT_NOTICE_MS) => {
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
    /** @type {HTMLElement[]} */ (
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
      ].filter(isVisibleCtrl)
    );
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
    const btnIdx = btns.indexOf(/** @type {HTMLElement} */ (doc?.activeElement || null));
    if (dy !== 0) return stepDeckVertical(btns, btnIdx, scrubber);
    return dx !== 0 ? stepDeckHorizontal(btns, btnIdx, scrubber, dx) : false;
  };
  const activateGamepad = () => {
    if (disposed) return false;
    if (settingsMenu?.isOpen?.()) return Boolean(settingsMenu.activateGamepad?.());
    const btns = getVisibleDeckButtons();
    const active = /** @type {HTMLElement|null} */ (doc?.activeElement || null);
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
    if (disposed || (lastRenderMs >= 0 && nowMs - lastRenderMs < RENDER_THROTTLE_MS)) return;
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
