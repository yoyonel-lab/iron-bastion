// @ts-check
import { CMD } from '../core/commandBus.js';
import { DEFAULT_VERSION_INFO, fetchVersionInfo } from '../core/buildVersion.js';
import { createLazyControlsTestStage } from './lazyBootAdapters.js';
import { createComms } from '../ui/comms.js';
import { createEndScreenController } from '../ui/endScreen.js';
import { createSectorBannerController } from '../ui/sectorBanner.js';
import { createPhotoOverlay } from '../ui/photoOverlay.js';
import { createControlsShowcaseModal } from '../ui/controlsShowcaseModal.js';
import { createMobileShell } from '../ui/mobileShell.js';
import { mountVersionUi } from '../ui/versionBadge.js';
import { fitCanvasToViewport, bindViewportEvents } from '../ui/viewport.js';

/** Re-exported UI viewport & comms primitives used by `uiWiring.js`. */
export { bindViewportEvents, createComms, fitCanvasToViewport };

/** Button IDs bound to mobile shell touch-trigger handling (prevents ghost clicks/scrolls). */
const MOBILE_TRIGGERS = (
  'btn-play btn-start-level1 btn-start-level2 btn-start-level3 btn-start-boss btn-start-boss2 ' +
  'btn-start-boss3 btn-watch-last-replay btn-retry-sector btn-replay btn-next-sector btn-end-watch-replay'
).split(' ');

/**
 * Fetches `version.json` asynchronously, mounts the UI version badge, and returns a
 * getter yielding the resolved build metadata (or `DEFAULT_VERSION_INFO` until loaded).
 *
 * @returns {() => Awaited<ReturnType<typeof fetchVersionInfo>>} Synchronous build-version getter.
 */
export function initBootVersionChrome() {
  /** @type {Awaited<ReturnType<typeof fetchVersionInfo>>} */
  let versionInfo = DEFAULT_VERSION_INFO;
  mountVersionUi(fetchVersionInfo().then((info) => (versionInfo = info)));
  return () => versionInfo;
}

/**
 * Instantiates the mission end-screen, sector banner/veil, and photo-mode overlay controllers
 * and attaches them to the shared boot bundle `b`.
 *
 * @param {any} b Shared boot context bundle.
 * @param {() => boolean} hasSavedReplay Callback checking if a local replay exists.
 * @param {{ createEndScreenController?: typeof createEndScreenController, createSectorBannerController?: typeof createSectorBannerController, createPhotoOverlay?: typeof createPhotoOverlay }} [deps] Optional factory overrides for tests.
 * @returns {{ endScreen: any, sectorBanner: any, photoOverlay: any }} Created overlay controllers.
 */
export function createOverlayControllers(b, hasSavedReplay, deps = {}) {
  const endScreen = (b.endScreen = (deps.createEndScreenController || createEndScreenController)({
    hasSavedReplay,
  }));
  const sectorBanner =
    (b.sectorBanner =
    b.refs.sectorBanner =
      (deps.createSectorBannerController || createSectorBannerController)());
  const photoOverlay = (b.photoOverlay = (deps.createPhotoOverlay || createPhotoOverlay)());
  return { endScreen, sectorBanner, photoOverlay };
}

/**
 * Wires mobile gesture/fullscreen shell, interactive controls showcase modal, and its lazy 3D test stage.
 *
 * @param {any} b Shared boot context bundle.
 * @param {any} uiShell Root UI shell controller.
 * @param {{ createControlsShowcaseModal?: typeof createControlsShowcaseModal, createLazyControlsTestStage?: typeof createLazyControlsTestStage }} [deps] Optional factory overrides for tests.
 * @returns {ReturnType<typeof createMobileShell>} Configured mobile shell controller.
 */
export function wireMobileAndControlsOverlays(b, uiShell, deps = {}) {
  const { state, settingsStore, audio, commandBus, refs } = b;
  const { touch, gamepad } = refs;
  const mobileShell = createMobileShell({ isTouchEnabled: touch.isEnabled });
  mobileShell.suppressGestures();
  mobileShell.bindTriggers(MOBILE_TRIGGERS);
  mobileShell.bindFullscreenButton('btn-fullscreen');

  const controlsShowcase = (deps.createControlsShowcaseModal || createControlsShowcaseModal)({
    sound: audio,
    getSettings: () => ({ ...settingsStore.get(), mouseAim: Boolean(state.mouseAim) }),
    isTouchEnabled: touch.isEnabled,
    isGamepadActive: gamepad.isActive,
    getGamepadFamily: gamepad.getFamily,
    getGamepadGeneric: gamepad.isGenericAdapter,
    onOpenRemap: () => commandBus.dispatch(CMD.UI_OPEN_CONTROLS_REMAP),
    onClose: () => refs.loop?.requestPausedRender?.(),
  });
  const controlsTestStage = (deps.createLazyControlsTestStage || createLazyControlsTestStage)(() => ({
    ...controlsShowcase.getTestStageElements(),
    getSettings: () => settingsStore.get(),
    gpuProfile: b.gfx?.gpuProfile ?? null,
  }));
  controlsShowcase.attachTestStage(controlsTestStage);
  settingsStore.subscribe('ship', (cfg) => controlsTestStage.syncLivery(cfg));
  uiShell.attachControlsShowcase(controlsShowcase);
  return mobileShell;
}
