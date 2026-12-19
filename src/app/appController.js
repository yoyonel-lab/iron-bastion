import { CMD } from '../core/commandBus.js';
import { GAME_STATE, forceGameState } from '../core/gameFsm.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';

export function createAppController(cfg) {
  const { commandBus, state, keys, sim, world, audio, photo, uiShell } = cfg;
  const {
    sessionFsm = null,
    gfx = null,
    dbg = null,
    replayActions = null,
    clearTransientInputs = () => {},
    onVisualChange = () => {},
  } = cfg;

  function returnToMissionSelect() {
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    uiShell?.closeControlsShowcase?.({ restoreFocus: false });
    uiShell?.closeReplaysModal?.({ restoreFocus: false });
    uiShell?.pauseMenu?.closeModal?.({ restoreFocus: false });
    replayActions?.cleanupOnTitleReturn?.();
    sim?.outbox?.clear?.();
    if (sessionFsm) sessionFsm.dispatch(SESSION_EVENT.ABORT_TO_TITLE);
    else syncLegacySessionFlags(state, { userPaused: false, attractMode: false });
    state.debugClockPaused = false;
    state.debugSpeedMul = 1;
    clearTransientInputs(keys, state);
    audio?.setSilentSeek?.(false);
    audio?.setPauseDuck?.(false);
    audio?.setSimSpeed?.(1);
    audio?.silenceEngine?.();
    gfx?.setDesaturate?.(0);
    gfx?.setExposurePulse?.(0);
    gfx?.setFogNear?.(95);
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

  const toggleProfiler = (f) => (dbg?.ensureVramAudit?.(), uiShell?.settingsPanel?.toggleProfiler?.(f));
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
        audio?.playUiClick?.(760);
        photo?.togglePhotoMode?.();
      },
    ],
    [
      CMD.PHOTO_NEXT_TARGET,
      () => {
        state.photoTargetIndex++;
        audio?.playUiClick?.(980);
        photo?.focusPhotoSubject?.(true);
      },
    ],
    [
      CMD.PHOTO_RESET_VIEW,
      () => {
        audio?.playUiClick?.(820);
        photo?.focusPhotoSubject?.(true);
      },
    ],
    [CMD.PHOTO_TOGGLE_CHROME, () => photo?.togglePhotoUi?.()],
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
