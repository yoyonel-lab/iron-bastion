// @ts-check
import { getStateCaps } from '../core/gameFsm.js';
import { SESSION_STATE, syncLegacySessionFlags } from '../core/sessionFsm.js';
import {
  REPLAY_SPEED_PRESETS,
  clampReplayOpacity,
  clampReplaySpeed,
  createReplaySettingsMenu,
  formatReplaySpeedBadge,
} from './replaySettingsMenu.js';
import {
  applyReplayOpacityVars,
  createRightUtilityGroup,
  createSecondaryControlsGroup,
  createTimelineRow,
  createTransportGroup,
  formatReplayAudioBadge,
  formatReplayPlayerBadge,
  formatReplayTime,
  mk,
  setButtonIcon,
  styleBtnActive,
  syncAudioButton,
  syncTimelineRow,
} from './replayBarControls.js';

/** Re-exported audio/player/time formatters from `replayBarControls.js`. */
export { formatReplayAudioBadge, formatReplayPlayerBadge, formatReplayTime };

const DEFAULT_NOTICE_MS = 3200;
const RENDER_THROTTLE_MS = 100;
const DEFAULT_REPLAY_OPACITY = 0.25;
const REPLAY_TICK_HZ = 60;
const REPLAY_NO_REPEAT_KEYS = new Set(['Space', 'KeyH']);

function isReplayKeyBlockedByTarget(e, code) {
  const tag = e.target?.tagName?.toUpperCase?.() || '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'BUTTON' && code === 'Space');
}

/**
 * YouTube-inspired translucent media transport deck mounted lazily during replay playback.
 * @param {object} opts Deck dependencies.
 * @param {any} opts.state Mutable simulation state.
 * @param {any} opts.audio Audio controller.
 * @param {any} [opts.settingsStore=null] Reactive settings store (persists replay opacity & quality preset).
 * @param {() => any} [opts.getLoopRef] Returns main game loop handle for clock flush on resume/seek.
 * @param {(() => any)|null} [opts.onRestart=null] Fallback restart callback when controller lacks `restart()`.
 * @param {(() => void)|null} [opts.onExit=null] Exit replay callback.
 * @param {(() => void)|null} [opts.onPhoto=null] Photo Orbit Mode toggle callback.
 * @param {(() => void)|null} [opts.onOpenAllSettings=null] Opens full Pause/Settings modal.
 * @param {(() => string)|null} [opts.getQualityPreset=null] Optional active graphics preset getter.
 * @param {((preset: string) => void)|null} [opts.onPresetChange=null] Optional graphics preset setter.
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
  onPhoto = null,
  onOpenAllSettings = null,
  getQualityPreset = null,
  onPresetChange = null,
  controller = null,
  doc = globalThis.document,
}) {
  let disposed = false,
    cleanHud = false,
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
    'position:fixed;bottom:10px;left:50%;transform:translateX(-50%);z-index:29;display:flex;flex-direction:column;align-items:stretch;gap:4px;width:min(620px,95vw);padding:6px 10px 5px;background:rgba(6,13,22,var(--replay-bg-alpha,0.25));border:1px solid rgba(87,230,255,0.36);border-radius:10px;box-shadow:0 6px 22px rgba(0,0,0,0.32);font:11px/1.2 monospace;color:#eaf4ff;text-shadow:var(--hud-text-shadow,0 1px 3px rgba(4,7,13,0.95));backdrop-filter:blur(var(--replay-blur,5px));-webkit-backdrop-filter:blur(var(--replay-blur,5px));pointer-events:auto;'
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
  const isSeekingNow = (tl = controller?.getTimelineState?.()) =>
    Boolean(tl?.seeking || state.session?.current === SESSION_STATE.REPLAY_SEEKING);
  const isReplayEnded = (tl = controller?.getTimelineState?.()) =>
    Boolean(!isSeekingNow(tl) && (tl?.ended || state.session?.current === SESSION_STATE.REPLAY_ENDED));
  const canOpenPhotoNow = (tl = controller?.getTimelineState?.()) => {
    if (isSeekingNow(tl) || tl?.ended || state.session?.current === SESSION_STATE.REPLAY_ENDED) return false;
    const fsmCur = state.fsm?.current;
    return !fsmCur || Boolean(getStateCaps(fsmCur).canPausePhoto);
  };
  const applyPauseState = (paused) =>
    typeof controller?.setPaused === 'function'
      ? controller.setPaused(paused)
      : syncLegacySessionFlags(state, { userPaused: paused });

  const setPaused = (nextPaused) => {
    if (isSeekingNow()) return;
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
    if (typeof controller?.restart !== 'function') applyPauseState(false);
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
        rightUtils.photoBtn,
        rightUtils.cinemaBtn,
        rightUtils.audioBtn,
        rightUtils.settingsBtn,
      ].filter(isVisibleCtrl)
    );
  const seekToTickWithNotice = (target, notice, ms = 1400, seekOpts = undefined) => {
    const tl = controller?.getTimelineState?.();
    const total = Math.max(0, tl?.totalTicks || 0);
    if (total <= 0) return false;
    const clamped = Math.max(0, Math.min(total, Math.round(target)));
    const seq = ++scrubSeq;
    isScrubbing = true;
    scrubPreviewTick = clamped;
    if (timelineUi?.scrubber) timelineUi.scrubber.value = String(clamped);
    showNotice(notice(clamped, total), ms);
    unlockAudio();
    Promise.resolve(seekOpts ? controller?.seekToTick?.(clamped, seekOpts) : controller?.seekToTick?.(clamped))
      .catch(() => {})
      .finally(() => {
        if (seq === scrubSeq) isScrubbing = false;
        syncControls();
      });
    return true;
  };
  const scrubStep = (dir) => {
    const tl = controller?.getTimelineState?.();
    const total = Math.max(0, tl?.totalTicks || 0);
    if (!dir || total <= 0) return false;
    const step = Math.max(30, Math.min(300, Math.round(total / 40)));
    const base = Math.max(0, Math.min(total, isScrubbing ? scrubPreviewTick : tl.tick || 0));
    return seekToTickWithNotice(
      base + (dir > 0 ? step : -step),
      (t, tot) => `SCRUB ${formatReplayTime(t)} / ${formatReplayTime(tot)}`
    );
  };
  const seekSeconds = (deltaSec) => {
    const tl = controller?.getTimelineState?.();
    const total = Math.max(0, tl?.totalTicks || 0);
    if (!deltaSec || total <= 0) return false;
    const base = Math.max(0, Math.min(total, isScrubbing ? scrubPreviewTick : tl.tick || 0));
    const sign = deltaSec > 0 ? '+' : '';
    return seekToTickWithNotice(
      base + deltaSec * REPLAY_TICK_HZ,
      (t, tot) => `SEEK ${sign}${deltaSec}s · ${formatReplayTime(t)} / ${formatReplayTime(tot)}`
    );
  };
  const stepFrame = (deltaTicks) => {
    const tl = controller?.getTimelineState?.();
    const total = Math.max(0, tl?.totalTicks || 0);
    if (!deltaTicks || total <= 0) return false;
    if (!state.userPaused && !state.debugClockPaused) setPaused(true);
    const base = Math.max(0, Math.min(total, isScrubbing ? scrubPreviewTick : tl.tick || 0));
    return seekToTickWithNotice(base + deltaTicks, (t, tot) => `FRAME ${t} / ${tot}`, 1600, { keepPaused: true });
  };
  const seekPercent = (pct) => {
    const tl = controller?.getTimelineState?.();
    const total = Math.max(0, tl?.totalTicks || 0);
    if (total <= 0) return false;
    const clampedPct = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    return seekToTickWithNotice((clampedPct / 100) * total, (t) => `SEEK ${clampedPct}% · ${formatReplayTime(t)}`);
  };
  const stepSpeed = (dir) => {
    if (!dir) return clampReplaySpeed(state.debugSpeedMul ?? 1);
    const cur = clampReplaySpeed(state.debugSpeedMul ?? 1);
    let idx = 0;
    for (let i = 1; i < REPLAY_SPEED_PRESETS.length; i++)
      if (Math.abs(REPLAY_SPEED_PRESETS[i] - cur) < Math.abs(REPLAY_SPEED_PRESETS[idx] - cur)) idx = i;
    const nextIdx = Math.max(0, Math.min(REPLAY_SPEED_PRESETS.length - 1, idx + (dir > 0 ? 1 : -1)));
    const next = setSpeed(REPLAY_SPEED_PRESETS[nextIdx]);
    showNotice(`SPEED ${formatReplaySpeedBadge(next)}`, 1400);
    return next;
  };
  const toggleCleanHud = (force) => {
    cleanHud = typeof force === 'boolean' ? force : !cleanHud;
    doc.body?.classList?.toggle?.('replay-clean-hud', cleanHud);
    syncControls();
    return cleanHud;
  };
  const openPhoto = () => {
    if (disposed || !onPhoto) return false;
    const tl = controller?.getTimelineState?.();
    if (!canOpenPhotoNow(tl)) {
      const msg = isSeekingNow(tl)
        ? 'PHOTO UNAVAILABLE WHILE SEEKING'
        : tl?.ended || state.session?.current === SESSION_STATE.REPLAY_ENDED
          ? 'PHOTO UNAVAILABLE AT END'
          : 'PHOTO AVAILABLE IN COMBAT';
      showNotice(msg, 1800);
      return false;
    }
    onPhoto();
    return true;
  };
  const openAllSettings = () => {
    if (disposed || !onOpenAllSettings) return false;
    settingsMenu?.close?.();
    onOpenAllSettings();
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
  const toggleSettingsGamepad = (view = 'main') => {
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
    onSpeedPillClick: () => settingsMenu?.toggle('speed'),
    onPhotoClick: openPhoto,
    onCinemaClick: () => toggleCleanHud(),
    onAudioClick: handleAudioClick,
    onSettingsClick: () => settingsMenu?.toggle('main'),
  });
  const secondary = createSecondaryControlsGroup(doc, {
    controller,
    unlockAudio,
    showNotice,
    onSync: () => syncControls(),
  });
  const resolveQualityPreset =
    getQualityPreset || (() => String(settingsStore?.get?.()?.preset || 'HIGH').toUpperCase());
  const applyQualityPreset =
    onPresetChange ||
    ((preset) => {
      settingsStore?.applyPreset?.(preset);
      getLoopRef?.()?.requestPausedRender?.();
      showNotice(`QUALITY ${preset}`, 1800);
    });
  settingsMenu = createReplaySettingsMenu({
    doc,
    getSpeed: () => state.debugSpeedMul ?? 1,
    onSpeedChange: setSpeed,
    getOpacity,
    onOpacityChange: setOpacity,
    getQualityPreset: resolveQualityPreset,
    onPresetChange: applyQualityPreset,
    onOpenAllSettings: () => onOpenAllSettings?.(),
    extraMainNodes: secondary.container ? [secondary.container] : [],
    getExtraMainRows: secondary.getRows,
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
    const ended = Boolean(timeline?.ended || state.session?.current === SESSION_STATE.REPLAY_ENDED);
    const isDebug = Boolean(doc.body?.classList?.contains?.('debug-unlocked'));
    const text = isDebug
      ? formatReplayAudioBadge(bgm, paused)
      : formatReplayPlayerBadge({
          level: timeline?.level ?? state.level ?? 1,
          phase: state.fsm?.activePhase || state.phase || 1,
          score: state.score || 0,
          paused,
          ended,
          cleanHud,
          touchMode: Boolean(doc.body?.classList?.contains?.('touch-mode')),
        });
    badgeEl.textContent = hasMismatch ? `⚠ ${compat.warning} · ${text}` : text;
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
    const pauseTitle = ended ? 'Play replay from 00:00' : paused ? 'Play replay (Space)' : 'Pause replay (Space)';
    transport.pauseBtn.title = pauseTitle;
    transport.pauseBtn.setAttribute?.('aria-label', pauseTitle);
    styleBtnActive(transport.pauseBtn, !paused);

    rightUtils.speedPillBtn.textContent = formatReplaySpeedBadge(speed);
    styleBtnActive(rightUtils.speedPillBtn, Math.abs(speed - 1) >= 0.005);
    const photoAvail = canOpenPhotoNow(timeline);
    rightUtils.photoBtn.style.opacity = photoAvail ? '1' : '0.45';
    rightUtils.photoBtn.setAttribute?.('aria-disabled', String(!photoAvail));
    styleBtnActive(rightUtils.cinemaBtn, cleanHud);
    styleBtnActive(rightUtils.settingsBtn, Boolean(settingsMenu?.isOpen()));
    settingsMenu?.sync?.();
    if (secondary.exportBtn) secondary.exportBtn.style.display = timeline?.canExportIbr2 ? 'inline-flex' : 'none';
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
    doc.body?.classList?.remove?.('replay-clean-hud');
    bar.remove?.();
  }

  const handleKeydown = (e) => {
    if (disposed || settingsMenu?.isOpen?.() || e.ctrlKey || e.metaKey || e.altKey) return false;
    const code = e.code;
    if (isReplayKeyBlockedByTarget(e, code)) return false;
    const actions = {
      Space: handleTogglePlayPause,
      ArrowLeft: () => seekSeconds(-5),
      ArrowRight: () => seekSeconds(5),
      Comma: () => stepFrame(-1),
      Period: () => stepFrame(1),
      BracketLeft: () => stepSpeed(-1),
      BracketRight: () => stepSpeed(1),
      KeyH: () => toggleCleanHud(),
    };
    if (actions[code]) {
      e.preventDefault?.();
      if (!(e.repeat && REPLAY_NO_REPEAT_KEYS.has(code))) actions[code]();
      return true;
    }
    const digitMatch = /^(?:Digit|Numpad)([0-9])$/.exec(code);
    if (!digitMatch) return false;
    e.preventDefault?.();
    if (!e.repeat) seekPercent(Number(digitMatch[1]) * 10);
    return true;
  };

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
    seekSeconds,
    stepFrame,
    stepSpeed,
    seekPercent,
    toggleCleanHud,
    isCleanHud: () => cleanHud,
    openPhoto,
    openAllSettings,
    toggleSettingsGamepad,
    exit: exitReplay,
    navigateGamepad,
    activateGamepad,
    backGamepad,
    handleKeydown,
    handleEscape: () => Boolean(settingsMenu?.handleEscape?.()),
    restart: triggerRestart,
    dispose,
  };
}
