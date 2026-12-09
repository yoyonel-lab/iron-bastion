import { PRESETS } from '../core/settings.js';

/**
 * Bidirectional Auto-FPS Floor resolution scaler.
 * Uses zero-reallocation viewport scaling (`onDynamicScale`) at runtime to avoid
 * `WebGLRenderTarget.dispose()`, EGL swapchain reallocations, and synchronous `localStorage` writes.
 */
export function createDynamicResScaler({ settingsStore, onDynamicScale = null }) {
  let cooldown = 0;

  function step(fps, canScale, low1Fps = null) {
    if (!canScale || !settingsStore) return false;
    const settings = settingsStore.get();
    cooldown = Math.max(0, cooldown - 0.2);
    if (settings.fpsFloor <= 0 || cooldown > 0) return false;
    const cap = Number.parseInt(settings.fpsCap, 10) || 0;
    const effFloor = cap > 0 ? Math.min(settings.fpsFloor, cap) : settings.fpsFloor;

    const ceiling = settings.resCeiling ?? PRESETS[settings.preset]?.resScale ?? settings.resScale;
    let nextScale = settings.resScale;
    const lowHealthy = low1Fps === null || low1Fps >= effFloor - 12;
    if (fps < effFloor - 4 && settings.resScale > 65) {
      nextScale = Math.max(65, settings.resScale - 5);
      cooldown = 2.0;
    } else if (fps >= effFloor - 1 && lowHealthy && settings.resScale < ceiling) {
      nextScale = Math.min(ceiling, settings.resScale + 5);
      cooldown = 4.0;
    }
    if (nextScale === settings.resScale) return false;
    if (typeof onDynamicScale === 'function') {
      settings.resScale = nextScale;
      onDynamicScale(nextScale);
    } else {
      settingsStore.patch({ resScale: nextScale }, { preserveCeiling: true });
    }
    return true;
  }

  function reset() {
    cooldown = 0;
  }

  return { step, reset };
}
