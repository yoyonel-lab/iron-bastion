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
const REPLAY_NO_REPEAT_KEYS = new Set(['Space', 'KeyH', 'KeyI', 'KeyO', 'KeyL']);

/** 3-state replay Cinema HUD modes: `0` Normal, `1` Clean Cinema, `2` Pure Cinema. */
export const CINEMA_MODE = Object.freeze({ NORMAL: 0, CLEAN: 1, PURE: 2 });
/** Idle delay before auto-hiding the replay deck during active playback (`3000 ms`). */
export const AUTO_HIDE_IDLE_MS = 3000;
const CINEMA_MODE_NOTICES = Object.freeze(['HUD: NORMAL', 'CLEAN CINEMA', 'PURE CINEMA']);

function isReplayKeyBlockedByTarget(e, code) {
  const tag = e.target?.tagName?.toUpperCase?.() || '';
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    Boolean(e.target?.isContentEditable) ||
    (tag === 'BUTTON' && code === 'Space')
  );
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
 * @param {(() => void)|null} [opts.onOpenMyReplays=null] Opens My Replays modal inline without leaving replay.
 * @param {(() => any)|null} [opts.onTakeover=null] Starts unranked practice takeover from current replay tick.
 * @param {(() => any)|null} [opts.onToggleAnalysis=null] Toggles F5 Input Display overlay.
 * @param {() => boolean} [opts.isAnalysisOpen] F5 Input Display open state getter.
 * @param {(() => any)|null} [opts.onToggleProfiler=null] Toggles F2 Performance Profiler.
 * @param {() => boolean} [opts.isProfilerOpen] F2 Performance Profiler open state getter.
 * @param {number} [opts.autoHideMs=AUTO_HIDE_IDLE_MS] Idle delay before hiding deck during playback (ms).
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
  onOpenMyReplays = null,
  onTakeover = null,
  onToggleAnalysis = null,
  isAnalysisOpen = () => false,
  onToggleProfiler = null,
  isProfilerOpen = () => false,
  autoHideMs = AUTO_HIDE_IDLE_MS,
  getQualityPreset = null,
  onPresetChange = null,
  controller = null,
  doc = globalThis.document,
}) {
  let disposed = false,
    /** @type {number} */
    cinemaMode = CINEMA_MODE.NORMAL,
    deckHidden = false,
    pointerInBar = false,
    lastActivityMs = performance.now(),
    lastPointerX = Number.NaN,
    lastPointerY = Number.NaN,
    /** @type {any} */
    autoHideTimer = null,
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

  const showNotice = (msg, ms = DEFAULT_NOTICE_MS, opts = null) => {
    statusNotice = msg;
    statusNoticeUntil = performance.now() + ms;
    if (opts?.wake) wakeDeck();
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
    if (isSeekingNow(tl)) return false;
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
    if (!paused) state.debugClockPaused = false;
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

  const triggerRestart = () => (wakeDeck(), restartFromStart({ resetSpeed: true }));
  const handleTogglePlayPause = () => {
    wakeDeck();
    if (isReplayEnded()) restartFromStart({ resetSpeed: false });
    else setPaused(!state.userPaused);
    return true;
  };
  const jumpSectorDelta = (delta) => {
    const tl = controller?.getTimelineState?.();
    if (!tl) return false;
    wakeDeck();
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
    wakeDeck();
    const clamped = Math.max(0, Math.min(total, Math.round(target)));
    const seq = ++scrubSeq;
    isScrubbing = true;
    controller?.setScrubbing?.(true);
    scrubPreviewTick = clamped;
    if (timelineUi?.scrubber) timelineUi.scrubber.value = String(clamped);
    showNotice(notice(clamped, total), ms);
    unlockAudio();
    Promise.resolve(seekOpts ? controller?.seekToTick?.(clamped, seekOpts) : controller?.seekToTick?.(clamped))
      .catch(() => {})
      .finally(() => {
        if (seq === scrubSeq) {
          isScrubbing = false;
          controller?.setScrubbing?.(false);
        }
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
    wakeDeck();
    const next = setSpeed(REPLAY_SPEED_PRESETS[nextIdx]);
    showNotice(`SPEED ${formatReplaySpeedBadge(next)}`, 1400);
    return next;
  };
  const isDeckFocused = () => {
    const active = doc?.activeElement;
    if (!active || active === doc?.body || typeof bar.contains !== 'function' || !bar.contains(active))
      return false;
    return !active.closest?.('.is-hidden');
  };
  const canAutoHideNow = (tl = controller?.getTimelineState?.()) => {
    const ended = Boolean(tl?.ended || state.session?.current === SESSION_STATE.REPLAY_ENDED);
    const paused = Boolean(ended || state.userPaused || state.debugClockPaused) && !tl?.seeking;
    const curSess = state.session?.current;
    return !(
      disposed ||
      paused ||
      ended ||
      tl?.seeking ||
      isScrubbing ||
      pointerInBar ||
      isDeckFocused() ||
      settingsMenu?.isOpen?.() ||
      curSess === SESSION_STATE.REPLAY_PAUSED ||
      curSess === SESSION_STATE.LIVE_PAUSED ||
      curSess === SESSION_STATE.PHOTO_INSPECT
    );
  };
  const applyDeckHidden = (hidden) => {
    deckHidden = Boolean(hidden);
    bar.classList?.toggle?.('is-auto-hidden', deckHidden);
  };
  const clearAutoHideTimer = () => {
    if (autoHideTimer !== null) {
      clearTimeout(autoHideTimer);
      autoHideTimer = null;
    }
  };
  const armAutoHideTimer = (delayMs) => {
    clearAutoHideTimer();
    autoHideTimer = setTimeout(
      () => {
        autoHideTimer = null;
        evaluateAutoHide(performance.now());
      },
      Math.max(0, delayMs)
    );
  };
  const scheduleAutoHide = (nowMs = performance.now(), forceReschedule = false) => {
    if (disposed || !(autoHideMs > 0) || deckHidden || !canAutoHideNow()) {
      clearAutoHideTimer();
      return;
    }
    if (!forceReschedule && autoHideTimer !== null) return;
    armAutoHideTimer(autoHideMs - (nowMs - lastActivityMs));
  };
  const evaluateAutoHide = (nowMs = performance.now()) => {
    if (disposed) return;
    if (!canAutoHideNow()) {
      clearAutoHideTimer();
      if (deckHidden && (cinemaMode !== CINEMA_MODE.PURE || isReplayEnded())) applyDeckHidden(false);
      return;
    }
    if (autoHideMs > 0 && nowMs - lastActivityMs >= autoHideMs) {
      clearAutoHideTimer();
      applyDeckHidden(true);
    } else if (!deckHidden) {
      scheduleAutoHide(nowMs, false);
    }
  };
  const wakeDeck = (nowMs = performance.now()) => {
    lastActivityMs = nowMs;
    if (deckHidden) applyDeckHidden(false);
    if (!disposed && autoHideMs > 0 && autoHideTimer === null) armAutoHideTimer(autoHideMs);
  };

  const setCinemaMode = (mode) => {
    const next = Math.max(CINEMA_MODE.NORMAL, Math.min(CINEMA_MODE.PURE, Math.round(Number(mode) || 0)));
    cinemaMode = next;
    doc.body?.classList?.toggle?.('replay-clean-hud', cinemaMode > CINEMA_MODE.NORMAL);
    doc.body?.classList?.toggle?.('replay-pure-cinema', cinemaMode === CINEMA_MODE.PURE);
    if (cinemaMode === CINEMA_MODE.PURE) {
      clearAutoHideTimer();
      applyDeckHidden(true);
    } else {
      wakeDeck();
    }
    showNotice(CINEMA_MODE_NOTICES[cinemaMode], 1400);
    return cinemaMode;
  };
  const cycleCinemaMode = () => setCinemaMode((cinemaMode + 1) % 3);
  const toggleCleanHud = (force) => {
    if (typeof force === 'boolean') setCinemaMode(force ? CINEMA_MODE.CLEAN : CINEMA_MODE.NORMAL);
    else if (typeof force === 'number') setCinemaMode(force);
    else cycleCinemaMode();
    return cinemaMode > CINEMA_MODE.NORMAL;
  };
  const handleSetLoopA = () => {
    if (!controller?.setLoopA) return false;
    const res = controller.setLoopA();
    if (res?.ok) showNotice(`LOOP A · ${formatReplayTime(res.loopA)}`, 1400);
    syncControls();
    return Boolean(res?.ok);
  };
  const handleSetLoopB = () => {
    if (!controller?.setLoopB) return false;
    const res = controller.setLoopB();
    if (res?.ok) showNotice(`LOOP A↔B · ${formatReplayTime(res.loopA)}–${formatReplayTime(res.loopB)}`, 1600);
    else showNotice('LOOP SPAN TOO SHORT', 1400);
    syncControls();
    return Boolean(res?.ok);
  };
  const handleClearLoopAB = () => {
    controller?.clearLoopAB?.();
    showNotice('LOOP A↔B CLEARED', 1400);
    syncControls();
    return true;
  };
  const handleToggleLoopEnd = () => {
    if (!controller?.setLoopEnd) return false;
    const cur = Boolean(controller.getLoopState?.()?.loopEnd);
    const next = controller.setLoopEnd(!cur);
    showNotice(`LOOP END: ${next ? 'ON' : 'OFF'}`, 1400);
    syncControls();
    return next;
  };
  const openPhoto = () => {
    if (disposed || !onPhoto) return false;
    const tl = controller?.getTimelineState?.();
    if (!canOpenPhotoNow(tl)) {
      const msg = isSeekingNow(tl) ? 'PHOTO UNAVAILABLE WHILE SEEKING' : 'PHOTO UNAVAILABLE';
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
  const openMyReplays = () => {
    if (disposed || !onOpenMyReplays) return false;
    settingsMenu?.close?.();
    onOpenMyReplays();
    return true;
  };
  const triggerTakeover = () => {
    if (disposed || (!onTakeover && !controller?.takeover)) return { ok: false, reason: 'unavailable' };
    settingsMenu?.close?.();
    const res = onTakeover ? onTakeover() : controller.takeover();
    if (res && res.ok === false) showNotice('TAKEOVER UNAVAILABLE', 1800);
    return res;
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
    wakeDeck();
    if (settingsMenu?.isOpen?.()) return Boolean(settingsMenu.navigateGamepad?.(dx, dy));
    const btns = getVisibleDeckButtons();
    const scrubber = isVisibleCtrl(timelineUi?.scrubber) ? timelineUi.scrubber : null;
    const btnIdx = btns.indexOf(/** @type {HTMLElement} */ (doc?.activeElement || null));
    if (dy !== 0) return stepDeckVertical(btns, btnIdx, scrubber);
    return dx !== 0 ? stepDeckHorizontal(btns, btnIdx, scrubber, dx) : false;
  };
  const activateGamepad = () => {
    if (disposed) return false;
    wakeDeck();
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
    wakeDeck();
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
  const cancelSeek = () => {
    if (disposed || !isSeekingNow()) return false;
    const canceled = Boolean(controller?.cancelSeek?.());
    isScrubbing = false;
    controller?.setScrubbing?.(false);
    syncControls();
    return canceled;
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
          controller?.setScrubbing?.(active);
          scrubPreviewTick = previewTick;
          wakeDeck();
          syncControls();
        },
        onSync: () => syncControls(),
      })
    : null;
  const handleMarkerSeek = (marker) => {
    if (!marker) return;
    wakeDeck();
    seekToTickWithNotice(marker.t, () => `JUMP · ${formatReplayTime(marker.t)}`, 1400);
  };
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
    onOpenMyReplays: onOpenMyReplays ? openMyReplays : null,
    onTakeover: onTakeover || controller?.takeover ? triggerTakeover : null,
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
    getLoopState: controller?.getLoopState ? () => controller.getLoopState() : null,
    onLoopA: handleSetLoopA,
    onLoopB: handleSetLoopB,
    onLoopClear: handleClearLoopAB,
    onLoopEndToggle: handleToggleLoopEnd,
    onToggleAnalysis: () => (wakeDeck(), onToggleAnalysis?.()),
    isAnalysisOpen,
    onToggleProfiler: () => (wakeDeck(), onToggleProfiler?.()),
    isProfilerOpen,
    extraMainNodes: secondary.container ? [secondary.container] : [],
    getExtraMainRows: secondary.getRows,
    onOpenChange: (isOpen) => {
      if (!isOpen) secondary.resetTakeoverConfirm?.();
      rightUtils.settingsBtn.setAttribute?.('aria-expanded', String(isOpen));
      styleBtnActive(rightUtils.settingsBtn, isOpen);
      wakeDeck();
    },
  });

  const onDocPointerDown = (e) => {
    wakeDeck();
    if (settingsMenu?.isOpen() && !(typeof bar.contains === 'function' && bar.contains(e.target)))
      settingsMenu.close();
  };
  const onDocPointerMove = (e) => {
    const x = e?.clientX;
    const y = e?.clientY;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      if (x === lastPointerX && y === lastPointerY) return;
      lastPointerX = x;
      lastPointerY = y;
    }
    wakeDeck();
  };
  const onDocTouchStart = () => wakeDeck();
  const onBarPointerEnter = (e) => {
    if (e?.pointerType !== 'touch') pointerInBar = true;
    wakeDeck();
  };
  const onBarPointerLeave = () => {
    pointerInBar = false;
    lastActivityMs = performance.now();
    scheduleAutoHide();
  };
  doc.addEventListener?.('pointerdown', onDocPointerDown);
  doc.addEventListener?.('pointermove', onDocPointerMove);
  doc.addEventListener?.('touchstart', onDocTouchStart);
  bar.addEventListener?.('pointerenter', onBarPointerEnter);
  bar.addEventListener?.('pointerleave', onBarPointerLeave);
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
          cinemaMode,
          loopLabel: timeline?.loop?.hasRange ? 'A↔B' : timeline?.loop?.loopEnd ? 'LOOP' : '',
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
    const cinemaTitles = ['Cinema: Normal (H)', 'Cinema: Clean HUD (H)', 'Cinema: Pure (H)'];
    if (rightUtils.cinemaBtn.dataset) rightUtils.cinemaBtn.dataset.cinemaMode = String(cinemaMode);
    rightUtils.cinemaBtn.title = cinemaTitles[cinemaMode] || cinemaTitles[0];
    rightUtils.cinemaBtn.setAttribute?.('aria-label', rightUtils.cinemaBtn.title);
    styleBtnActive(rightUtils.cinemaBtn, cinemaMode > CINEMA_MODE.NORMAL);
    styleBtnActive(rightUtils.settingsBtn, Boolean(settingsMenu?.isOpen()));
    settingsMenu?.sync?.();
    if (secondary.exportBtn) secondary.exportBtn.style.display = timeline?.canExportIbr2 ? 'inline-flex' : 'none';
    secondary.syncTakeover?.(
      controller?.canTakeover ? Boolean(controller.canTakeover()) : !isSeekingNow(timeline) && !ended
    );
    syncAudioButton(doc, rightUtils.audioBtn, bgm, audio);
    syncTimelineRow(
      timelineUi,
      transport.sectorBtns,
      transport.prevSectorBtn,
      transport.nextSectorBtn,
      timeline,
      isScrubbing,
      scrubPreviewTick,
      handleMarkerSeek,
      doc
    );
    syncBadge(bgm, timeline, paused);
    scheduleAutoHide();
  }

  function render(nowMs = performance.now()) {
    if (disposed || (lastRenderMs >= 0 && nowMs - lastRenderMs < RENDER_THROTTLE_MS)) return;
    lastRenderMs = nowMs;
    controller?.checkLoopPlayback?.();
    syncControls();
    evaluateAutoHide(nowMs);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearAutoHideTimer();
    unsubTheme?.();
    doc.removeEventListener?.('pointerdown', onDocPointerDown);
    doc.removeEventListener?.('pointermove', onDocPointerMove);
    doc.removeEventListener?.('touchstart', onDocTouchStart);
    bar.removeEventListener?.('pointerenter', onBarPointerEnter);
    bar.removeEventListener?.('pointerleave', onBarPointerLeave);
    settingsMenu?.close?.();
    doc.body?.classList?.remove?.('replay-deck-open');
    doc.body?.classList?.remove?.('replay-clean-hud');
    doc.body?.classList?.remove?.('replay-pure-cinema');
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
      KeyH: () => cycleCinemaMode(),
      KeyI: () => handleSetLoopA(),
      KeyO: () => handleSetLoopB(),
      KeyL: () => (e.shiftKey ? handleClearLoopAB() : handleToggleLoopEnd()),
    };
    if (actions[code]) {
      e.preventDefault?.();
      wakeDeck();
      if (!(e.repeat && REPLAY_NO_REPEAT_KEYS.has(code))) actions[code]();
      return true;
    }
    const digitMatch = /^(?:Digit|Numpad)([0-9])$/.exec(code);
    if (!digitMatch) return false;
    e.preventDefault?.();
    wakeDeck();
    if (!e.repeat) seekPercent(Number(digitMatch[1]) * 10);
    return true;
  };

  syncControls();
  return {
    element: bar,
    render,
    syncControls,
    showNotice,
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
    getCinemaMode: () => cinemaMode,
    setCinemaMode,
    cycleCinemaMode,
    isCleanHud: () => cinemaMode > CINEMA_MODE.NORMAL,
    isPureCinema: () => cinemaMode === CINEMA_MODE.PURE,
    wakeDeck,
    isDeckHidden: () => deckHidden,
    openPhoto,
    openAllSettings,
    openMyReplays,
    takeover: triggerTakeover,
    toggleSettingsGamepad,
    cancelSeek,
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
