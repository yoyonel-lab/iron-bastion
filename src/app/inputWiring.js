import { createTickInputQueue } from '../core/tickInputQueue.js';
import { createPhotoController } from '../gameplay/photoMode.js';
import { bindInputHandlers, clearTransientInputs } from '../input/keyboardMouse.js';
import { createHaptics } from '../input/haptics.js';
import { createTouchControls } from '../input/touchControls.js';
import { createGamepadController } from '../input/gamepad.js';

export { createHaptics };

export const clearVeil = (b) => {
  b?.setTransitionVeil?.(0, '#ffffff');
  b?.hideBanner?.();
};

export function createInputQueueAndClearer() {
  const tickInputQueue = createTickInputQueue();
  const clearInputs = (k, s) => clearTransientInputs(k, s, tickInputQueue);
  return { tickInputQueue, clearInputs };
}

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
        photoOverlay.syncHint({ isGamepad: refs.gamepad.isActive(), gamepadFamily: refs.gamepad.getFamily() });
        photoOverlay.setActive(true);
      },
      onPhotoExit: () => photoOverlay.setActive(false),
      onSubjectChange: (l) => photoOverlay.setSubject(l),
      onChromeToggle: (h) => photoOverlay.setChromeHidden(h),
      onAfterPhotoExit: () => dbg.refs.shadowDebugger?.setPhotoSuspend?.(false),
    })
  ));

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
      photoOverlay.syncHint({ isGamepad: active, gamepadFamily: family });
    },
  });
  bindInputHandlers({ ...inputBase, renderer: gfx.renderer });
  return photo;
}
