// @ts-check
import { CMD } from '../core/commandBus.js';
import { GAME_STATE, forceGameState } from '../core/gameFsm.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';

/** Default corridor fog-near distance restored on mission-select reset (m). */
const DEFAULT_FOG_NEAR = 95;
/** UI click tone frequency on photo-mode toggle (Hz). */
const PHOTO_TOGGLE_CLICK_HZ = 760;
/** UI click tone frequency on cycling photo subject (Hz). */
const PHOTO_NEXT_CLICK_HZ = 980;
/** UI click tone frequency on resetting photo view (Hz). */
const PHOTO_RESET_CLICK_HZ = 820;

/**
 * @typedef {Object} AppController
 * @property {() => void} returnToMissionSelect Aborts active run/replay/photo overlays and returns cleanly to title select.
 * @property {(force?: boolean) => any} toggleProfiler Toggles HUD profiler and ensures lazy VRAM audit is loaded.
 * @property {(force?: boolean) => any} toggleSettings Toggles settings panel visibility.
 * @property {(force?: boolean) => any} togglePause Toggles pause menu visibility.
 * @property {(force?: boolean) => boolean} toggleSt4dDebug Toggles ST4D spacetime debug overlay (lazy-loaded on enable).
 * @property {(force?: boolean) => boolean} toggleAnalysis Toggles replay analysis overlay (lazy-loaded on enable).
 * @property {(force?: boolean) => boolean} toggleShadowInspector Toggles F6 shadow inspector panel (lazy-loaded on enable).
 * @property {(force?: boolean) => boolean} toggleGiInspector Toggles GI inspector panel (lazy-loaded on enable).
 * @property {() => any} toggleBgm Toggles BGM playback and syncs UI audio pills.
 * @property {() => any} toggleMute Toggles master mute and syncs UI audio pills.
 * @property {() => boolean} toggleMouseAim Toggles mouse-aim steering mode and syncs input pill.
 * @property {() => any} getAnalysisSnapshot Returns the latest analysis overlay snapshot or `null`.
 * @property {() => any} getPauseMenu Returns the pause menu controller or `null`.
 */

/**
 * Creates the top-level application command controller and registers all `CMD.*` handlers
 * on `commandBus` (mission lifecycle, pause/settings, photo mode, audio, debug tools, replays).
 *
 * @param {Record<string, any>} cfg Application subsystem dependencies and callbacks.
 * @returns {AppController} Application controller API.
 */
export function createAppController(cfg) {
  const { commandBus, state, keys, sim, world, audio, photo, uiShell } = cfg;
  const {
    sessionFsm = null,
    gfx = null,
    dbg = null,
    replayActions = null,
    onCancelStagingHold = () => {},
    onStopGhost = () => {},
    onChallengeGhost = () => {},
    onCopyChallenge = () => {},
    clearTransientInputs = () => {},
    onVisualChange = () => {},
    onPhotoCapture = null,
    onPhotoStepFrame = null,
  } = cfg;

  function returnToMissionSelect() {
    onCancelStagingHold?.();
    onStopGhost?.();
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    uiShell?.closeControlsShowcase?.({ restoreFocus: false });
    uiShell?.closeReplaysModal?.({ restoreFocus: false });
    uiShell?.pauseMenu?.closeModal?.({ restoreFocus: false });
    replayActions?.cleanupOnTitleReturn?.();
    sim?.outbox?.clear?.();
    if (sessionFsm) sessionFsm.dispatch(SESSION_EVENT.ABORT_TO_TITLE);
    else syncLegacySessionFlags(state, { userPaused: false, attractMode: false });
    state.takeoverMode = false;
    state.debugClockPaused = false;
    state.debugSpeedMul = 1;
    clearTransientInputs(keys, state);
    audio?.setSilentSeek?.(false);
    audio?.setPauseDuck?.(false);
    audio?.setSimSpeed?.(1);
    audio?.silenceEngine?.();
    gfx?.setDesaturate?.(0);
    gfx?.setExposurePulse?.(0);
    gfx?.setFogNear?.(DEFAULT_FOG_NEAR);
    uiShell?.comms?.dismissComms?.();
    world?.arenas?.releaseAll?.();
    for (const b of [world?.boss, world?.canyonBoss, world?.boaBoss]) if (b?.root) b.root.visible = false;
    forceGameState(state, GAME_STATE.TITLE);
    uiShell?.endScreen?.hide?.();
    uiShell?.sectorBanner?.setTransitionVeil?.(0, '#ffffff');
    uiShell?.sectorBanner?.setDamageVignette?.(0);
    uiShell?.sectorBanner?.hideBanner?.();
    uiShell?.sectorBanner?.showTitleScreen?.();
    uiShell?.syncStartScreen?.();
  }

  function makeLazyToggle(refKey, ensureKey, method, onSync = null) {
    return (force) => {
      const target = dbg?.refs?.[refKey];
      if (target) {
        const res = typeof force === 'boolean' ? target[method](force) : target.toggle();
        onSync?.(res);
        return res;
      }
      if (force === false) return false;
      dbg?.[ensureKey]?.().then((loaded) => {
        const obj = loaded?.[refKey] || loaded;
        const res = obj?.[method]?.(true);
        onSync?.(res);
      });
      return true;
    };
  }

  const toggleProfiler = (f) => {
    const vramReady = dbg?.ensureVramAudit?.();
    const open = uiShell?.settingsPanel?.toggleProfiler?.(f);
    if (open) {
      onVisualChange();
      vramReady?.then?.(
        () => {
          if (uiShell?.isProfilerOpen?.() !== false) onVisualChange();
        },
        () => {}
      );
    }
    return open;
  };
  const toggleSettings = (f) => uiShell?.settingsPanel?.toggleSettings?.(f);
  const togglePause = (f) => uiShell?.pauseMenu?.togglePause?.(f);
  const toggleSt4dDebug = makeLazyToggle('st4d', 'ensureSt4dDebug', 'setEnabled', (on) => {
    uiShell?.setSt4dOpen?.(on);
    onVisualChange();
  });
  const toggleAnalysis = makeLazyToggle('analysis', 'ensureAnalysisOverlay', 'setEnabled');
  const toggleShadowInspector = makeLazyToggle('shadowInspector', 'ensureShadowTools', 'setOpen');
  const toggleGiInspector = makeLazyToggle('giInspectorPanel', 'ensureGiTools', 'setOpen');
  const toggleBgm = () => {
    const on = audio?.toggleBgm?.();
    uiShell?.syncAudioPills?.({ bgmEnabled: Boolean(on) });
    return on;
  };
  const toggleMute = () => {
    const on = audio?.toggleMute?.();
    uiShell?.syncAudioPills?.({ muted: !on });
    return on;
  };
  const toggleMouseAim = () => (
    (state.mouseAim = !state.mouseAim),
    uiShell?.syncInputModePill?.(state.mouseAim),
    state.mouseAim
  );

  /** @type {Array<[number, (payload?: any) => any]>} */
  const bindings = [
    [CMD.MISSION_START, (o) => sim.startMission(o)],
    [CMD.MISSION_RETRY, () => sim.retrySector?.()],
    [CMD.MISSION_ABORT, returnToMissionSelect],
    [CMD.MISSION_NEXT_SECTOR, (lvl) => sim.startMission({ startLevel: lvl || 2 })],
    [CMD.PAUSE_TOGGLE, togglePause],
    [CMD.SETTINGS_TOGGLE, toggleSettings],
    [
      CMD.PHOTO_TOGGLE,
      () => {
        audio?.playUiClick?.(PHOTO_TOGGLE_CLICK_HZ);
        photo?.togglePhotoMode?.();
      },
    ],
    [
      CMD.PHOTO_NEXT_TARGET,
      () => {
        state.photoTargetIndex++;
        audio?.playUiClick?.(PHOTO_NEXT_CLICK_HZ);
        photo?.focusPhotoSubject?.(true);
      },
    ],
    [
      CMD.PHOTO_RESET_VIEW,
      () => {
        audio?.playUiClick?.(PHOTO_RESET_CLICK_HZ);
        photo?.resetOptics?.();
        photo?.focusPhotoSubject?.(true);
      },
    ],
    [CMD.PHOTO_TOGGLE_CHROME, () => photo?.togglePhotoUi?.()],
    [CMD.PHOTO_CAPTURE, () => onPhotoCapture?.()],
    [CMD.PHOTO_STEP_FRAME, (delta) => onPhotoStepFrame?.(delta)],
    [CMD.PHOTO_ADJUST_FOCAL, (delta) => photo?.adjustFocalLength?.(delta)],
    [CMD.PHOTO_ADJUST_ROLL, (delta) => photo?.adjustRoll?.(delta)],
    [CMD.AUDIO_TOGGLE_BGM, toggleBgm],
    [CMD.AUDIO_TOGGLE_MUTE, toggleMute],
    [CMD.INPUT_TOGGLE_MOUSE_AIM, toggleMouseAim],
    [CMD.COMMS_DISMISS, () => Boolean(uiShell?.comms?.dismissComms?.())],
    [CMD.DEBUG_TOGGLE_PROFILER, toggleProfiler],
    [CMD.DEBUG_TOGGLE_ST4D, toggleSt4dDebug],
    [CMD.DEBUG_TOGGLE_ANALYSIS, toggleAnalysis],
    [CMD.DEBUG_TOGGLE_SHADOWS, toggleShadowInspector],
    [CMD.DEBUG_TOGGLE_GI, toggleGiInspector],
    [CMD.UI_PAUSE_CYCLE_TAB, (d) => uiShell?.cyclePauseTab?.(d)],
    [CMD.UI_DIALOG_KEY, (e) => Boolean(uiShell?.handleDialogKeydown?.(e))],
    [CMD.UI_START_NAV_KEY, (e) => Boolean(uiShell?.handleStartNavKey?.(e))],
    [CMD.TRANSITION_SKIP, () => sim.skipTransition?.()],
    [CMD.REPLAY_WATCH_LAST, () => replayActions?.watchLastReplay?.()],
    [CMD.REPLAY_SAVE_IBR2, () => replayActions?.saveReplayIbr2?.()],
    [CMD.REPLAY_IMPORT_BYTES, (p) => replayActions?.importReplayBytes?.(p)],
    [CMD.REPLAY_EXIT, () => replayActions?.exitReplay?.()],
    [CMD.REPLAY_OPEN_HISTORY, () => uiShell?.openReplaysModal?.()],
    [CMD.REPLAY_PLAY_CLOUD, (p) => replayActions?.playCloudReplay?.(p)],
    [CMD.REPLAY_CHALLENGE_GHOST, (p) => onChallengeGhost?.(p)],
    [CMD.REPLAY_COPY_CHALLENGE, (p) => onCopyChallenge?.(p)],
    [CMD.UI_OPEN_CONTROLS_SHOWCASE, (opts) => uiShell?.openControlsShowcase?.(opts)],
    [
      CMD.UI_OPEN_CONTROLS_REMAP,
      () => {
        uiShell?.closeControlsShowcase?.({ restoreFocus: false });
        return Boolean(uiShell?.pauseMenu?.openSettingsTab?.('controls', 'btn-remap-steerUp'));
      },
    ],
  ];
  for (const [cmd, fn] of bindings) commandBus.handle(cmd, fn);

  return {
    returnToMissionSelect,
    toggleProfiler,
    toggleSettings,
    togglePause,
    toggleSt4dDebug,
    toggleAnalysis,
    toggleShadowInspector,
    toggleGiInspector,
    toggleBgm,
    toggleMute,
    toggleMouseAim,
    getAnalysisSnapshot: () => dbg?.refs?.analysis?.getSnapshot?.() ?? null,
    getPauseMenu: () => uiShell?.pauseMenu ?? null,
  };
}
