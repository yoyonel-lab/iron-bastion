import { CMD } from '../core/commandBus.js';
import { GAME_STATE, forceGameState } from '../core/gameFsm.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';

/**
 * Centralized Application Controller subscribing to `AppCommandBus` (`CMD.*`) and routing
 * discrete UI/Input intents to simulation, audio, photo mode, UI shell, and lazy debug tools.
 * Replaces the former monkey-patched `uiPanelRef` god-bag in `src/main.js`.
 */
export function createAppController({
  commandBus,
  state,
  keys,
  sim,
  world,
  audio,
  photo,
  uiShell,
  sessionFsm = null,
  gfx = null,
  dbg = null,
  replayActions = null,
  clearTransientInputs = () => {},
}) {
  function returnToMissionSelect() {
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    uiShell?.closeReplaysModal?.({ restoreFocus: false });
    uiShell?.pauseMenu?.closeModal?.({ restoreFocus: false });
    replayActions?.cleanupOnTitleReturn?.();
    sim?.outbox?.clear?.();
    if (sessionFsm) {
      sessionFsm.dispatch(SESSION_EVENT.ABORT_TO_TITLE);
    } else {
      syncLegacySessionFlags(state, { userPaused: false, attractMode: false });
    }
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
    if (world?.boss?.root) world.boss.root.visible = false;
    if (world?.canyonBoss?.root) world.canyonBoss.root.visible = false;
    if (world?.boaBoss?.root) world.boaBoss.root.visible = false;
    forceGameState(state, GAME_STATE.TITLE);
    uiShell?.endScreen?.hide?.();
    uiShell?.sectorBanner?.setTransitionVeil?.(0, '#ffffff');
    uiShell?.sectorBanner?.setDamageVignette?.(0);
    uiShell?.sectorBanner?.hideBanner?.();
    uiShell?.sectorBanner?.showTitleScreen?.();
    uiShell?.syncStartScreen?.();
  }

  function toggleProfiler(force) {
    dbg?.ensureVramAudit?.();
    return uiShell?.settingsPanel?.toggleProfiler?.(force);
  }

  function toggleSettings(force) {
    return uiShell?.settingsPanel?.toggleSettings?.(force);
  }

  function togglePause(force) {
    return uiShell?.pauseMenu?.togglePause?.(force);
  }

  function toggleSt4dDebug(force) {
    if (dbg?.refs?.st4d) {
      const on = typeof force === 'boolean' ? dbg.refs.st4d.setEnabled(force) : dbg.refs.st4d.toggle();
      uiShell?.setSt4dOpen?.(on);
      return on;
    }
    if (force === false) return false;
    dbg?.ensureSt4dDebug?.().then((o) => {
      const on = o.setEnabled(true);
      uiShell?.setSt4dOpen?.(on);
    });
    return true;
  }

  function toggleAnalysis(force) {
    if (dbg?.refs?.analysis) {
      return typeof force === 'boolean' ? dbg.refs.analysis.setEnabled(force) : dbg.refs.analysis.toggle();
    }
    if (force === false) return false;
    dbg?.ensureAnalysisOverlay?.().then((o) => o.setEnabled(true));
    return true;
  }

  function toggleShadowInspector(force) {
    if (dbg?.refs?.shadowInspector) {
      return typeof force === 'boolean'
        ? dbg.refs.shadowInspector.setOpen(force)
        : dbg.refs.shadowInspector.toggle();
    }
    if (force === false) return false;
    dbg?.ensureShadowTools?.().then(({ shadowInspector }) => shadowInspector.setOpen(true));
    return true;
  }

  function toggleGiInspector(force) {
    if (dbg?.refs?.giInspectorPanel) {
      return typeof force === 'boolean'
        ? dbg.refs.giInspectorPanel.setOpen(force)
        : dbg.refs.giInspectorPanel.toggle();
    }
    if (force === false) return false;
    dbg?.ensureGiTools?.().then(({ giInspectorPanel }) => giInspectorPanel.setOpen(true));
    return true;
  }

  function toggleBgm() {
    const on = audio?.toggleBgm?.();
    uiShell?.syncAudioPills?.({ bgmEnabled: Boolean(on) });
    return on;
  }

  function toggleMute() {
    const sfxOn = audio?.toggleMute?.();
    uiShell?.syncAudioPills?.({ muted: !sfxOn });
    return sfxOn;
  }

  function toggleMouseAim() {
    state.mouseAim = !state.mouseAim;
    uiShell?.syncInputModePill?.(state.mouseAim);
    return state.mouseAim;
  }

  commandBus.handle(CMD.MISSION_START, (opts) => sim.startMission(opts));
  commandBus.handle(CMD.MISSION_RETRY, () => sim.retrySector?.());
  commandBus.handle(CMD.MISSION_ABORT, () => returnToMissionSelect());
  commandBus.handle(CMD.MISSION_NEXT_SECTOR, (lvl) => sim.startMission({ startLevel: lvl || 2 }));
  commandBus.handle(CMD.PAUSE_TOGGLE, (force) => togglePause(force));
  commandBus.handle(CMD.SETTINGS_TOGGLE, (force) => toggleSettings(force));
  commandBus.handle(CMD.PHOTO_TOGGLE, () => {
    audio?.playUiClick?.(760);
    photo?.togglePhotoMode?.();
  });
  commandBus.handle(CMD.PHOTO_NEXT_TARGET, () => {
    state.photoTargetIndex++;
    audio?.playUiClick?.(980);
    photo?.focusPhotoSubject?.(true);
  });
  commandBus.handle(CMD.PHOTO_RESET_VIEW, () => {
    audio?.playUiClick?.(820);
    photo?.focusPhotoSubject?.(true);
  });
  commandBus.handle(CMD.PHOTO_TOGGLE_CHROME, () => photo?.togglePhotoUi?.());
  commandBus.handle(CMD.AUDIO_TOGGLE_BGM, () => toggleBgm());
  commandBus.handle(CMD.AUDIO_TOGGLE_MUTE, () => toggleMute());
  commandBus.handle(CMD.INPUT_TOGGLE_MOUSE_AIM, () => toggleMouseAim());
  commandBus.handle(CMD.COMMS_DISMISS, () => Boolean(uiShell?.comms?.dismissComms?.()));
  commandBus.handle(CMD.DEBUG_TOGGLE_PROFILER, (force) => toggleProfiler(force));
  commandBus.handle(CMD.DEBUG_TOGGLE_ST4D, (force) => toggleSt4dDebug(force));
  commandBus.handle(CMD.DEBUG_TOGGLE_ANALYSIS, (force) => toggleAnalysis(force));
  commandBus.handle(CMD.DEBUG_TOGGLE_SHADOWS, (force) => toggleShadowInspector(force));
  commandBus.handle(CMD.DEBUG_TOGGLE_GI, (force) => toggleGiInspector(force));
  commandBus.handle(CMD.UI_PAUSE_CYCLE_TAB, (dir) => uiShell?.cyclePauseTab?.(dir));
  commandBus.handle(CMD.UI_DIALOG_KEY, (e) => Boolean(uiShell?.handleDialogKeydown?.(e)));
  commandBus.handle(CMD.UI_START_NAV_KEY, (e) => Boolean(uiShell?.handleStartNavKey?.(e)));
  commandBus.handle(CMD.TRANSITION_SKIP, () => sim.skipTransition?.());
  commandBus.handle(CMD.REPLAY_WATCH_LAST, () => replayActions?.watchLastReplay?.());
  commandBus.handle(CMD.REPLAY_SAVE_IBR2, () => replayActions?.saveReplayIbr2?.());
  commandBus.handle(CMD.REPLAY_IMPORT_BYTES, (payload) => replayActions?.importReplayBytes?.(payload));
  commandBus.handle(CMD.REPLAY_EXIT, () => replayActions?.exitReplay?.());
  commandBus.handle(CMD.REPLAY_OPEN_HISTORY, () => uiShell?.openReplaysModal?.());
  commandBus.handle(CMD.REPLAY_PLAY_CLOUD, (payload) => replayActions?.playCloudReplay?.(payload));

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
