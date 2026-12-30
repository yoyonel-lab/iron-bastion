// @ts-check
import { CMD } from '../core/commandBus.js';
import { createTickInputQueue } from '../core/tickInputQueue.js';
import { createPhotoController } from '../gameplay/photoMode.js';
import { bindInputHandlers, clearTransientInputs } from '../input/keyboardMouse.js';
import { createHaptics } from '../input/haptics.js';
import { createTouchControls } from '../input/touchControls.js';
import { createGamepadController } from '../input/gamepad.js';

/** Re-exported haptics controller factory for runtime boot wiring. */
export { createHaptics };

/**
 * Clears any active sector-transition white/color veil and hides the sector banner.
 *
 * @param {any} b Sector banner controller instance.
 */
export const clearVeil = (b) => {
  b?.setTransitionVeil?.(0, '#ffffff');
  b?.hideBanner?.();
};

/**
 * Creates the canonical per-tick input queue and a bound transient-input clearer helper.
 *
 * @returns {{ tickInputQueue: ReturnType<typeof createTickInputQueue>, clearInputs: (keys: any, state: any) => void }} Input queue and clearer helper.
 */
export function createInputQueueAndClearer() {
  const tickInputQueue = createTickInputQueue();
  const clearInputs = (k, s) => clearTransientInputs(k, s, tickInputQueue);
  return { tickInputQueue, clearInputs };
}

/**
 * Wires photo-mode controller, touch controls, gamepad polling, and keyboard/mouse handlers.
 * Mutates `b.refs` (`photo`, `state`, `touch`, `gamepad`) in place during boot assembly.
 *
 * @param {any} b Shared boot context bundle.
 * @param {{ uiShell: any, sectorBanner: any, photoOverlay: any, dbg: any }} uiRefs UI and debug references.
 * @param {{ createPhotoController?: typeof createPhotoController, createTouchControls?: typeof createTouchControls, createGamepadController?: typeof createGamepadController }} [deps] Optional factory overrides for unit tests.
 * @returns {any} Created photo-mode controller.
 */
export function wirePhotoAndInputs(b, { uiShell, sectorBanner, photoOverlay, dbg }, deps = {}) {
  const { state, kin, keys, gfx, world, sim, settings, audio, haptics } = b;
  const { commandBus, tickInputQueue, sessionFsm, clearInputs, refs } = b;
  const photoCfg = { state, kin, fsm: sim.fsm, sessionFsm, ...world, enemies: world.arenas.allEnemySlots };
  const photo = (refs.photo = (deps.createPhotoController || createPhotoController)(
    Object.assign(photoCfg, {
      camera: gfx.camera,
      orbitControls: gfx.orbitControls,
      onResumeFlush: () => (audio.resyncBgm(state.simTime), refs.loop.flushResumeClock()),
      onBeforePhotoEnter: () => {
        clearInputs(keys, state);
        clearVeil(sectorBanner);
        audio.silenceEngine();
        audio.flushBgmVoices();
        dbg.refs.shadowDebugger?.setPhotoSuspend?.(true);
      },
      onPhotoEnter: () => {
        const isRep = Boolean(sessionFsm?.isReplaySession?.());
        const tl = isRep ? refs.replayBarAdapter?.getTimelineState?.() : null;
        photoOverlay.syncHint({
          isGamepad: refs.gamepad.isActive(),
          gamepadFamily: refs.gamepad.getFamily(),
          isReplay: isRep,
        });
        photoOverlay.setOptics?.(photo.getOptics?.() || { focalMm: 40, rollDeg: 0 });
        photoOverlay.setReplayStepState?.({
          isReplay: isRep,
          tick: tl?.tick ?? 0,
          totalTicks: tl?.totalTicks ?? 0,
          busy: false,
        });
        photoOverlay.setActive(true);
      },
      onPhotoExit: () => photoOverlay.setActive(false),
      onSubjectChange: (l) => photoOverlay.setSubject(l),
      onChromeToggle: (h) => photoOverlay.setChromeHidden(h),
      onOpticsChange: (o) => photoOverlay.setOptics?.(o),
      onAfterPhotoExit: () => dbg.refs.shadowDebugger?.setPhotoSuspend?.(false),
    })
  ));

  photoOverlay.bindActions?.({
    onFocalInput: (mm) => photo.setFocalLength?.(mm),
    onRollInput: (deg) => photo.setRoll?.(deg),
    onStepPrev: () => commandBus.dispatch(CMD.PHOTO_STEP_FRAME, -1),
    onStepNext: () => commandBus.dispatch(CMD.PHOTO_STEP_FRAME, 1),
    onCapture: () => commandBus.dispatch(CMD.PHOTO_CAPTURE),
    onRestoreUi: () => commandBus.dispatch(CMD.PHOTO_TOGGLE_CHROME),
  });

  state.keyBindings = settings.keyBindings;
  refs.state = state;
  const inputBase = {
    state,
    kin,
    keys,
    settings,
    sound: audio,
    sim,
    photo,
    ui: uiShell,
    commandBus,
    tickInputQueue,
    haptics,
  };
  const touch = (refs.touch = (deps.createTouchControls || createTouchControls)({
    ...inputBase,
    onTouchWake: () => refs.gamepad.resetInputNotified(),
  }));
  refs.gamepad = (deps.createGamepadController || createGamepadController)({
    ...inputBase,
    onActivityChange: ({ active, family, genericAdapter, hasInput }) => {
      if (hasInput) {
        touch.setGamepadOverride(true);
        uiShell.setGamepadNav?.(true);
      } else if (!active) {
        uiShell.setGamepadNav?.(false);
      }
      uiShell.syncGamepadProfile(family, Boolean(active && genericAdapter));
      photoOverlay.syncHint({
        isGamepad: active,
        gamepadFamily: family,
        isReplay: Boolean(sessionFsm?.isReplaySession?.()),
      });
    },
  });
  bindInputHandlers({ ...inputBase, renderer: gfx.renderer });
  return photo;
}
