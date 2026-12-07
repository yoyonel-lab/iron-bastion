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

    const ceiling = settings.resCeiling ?? PRESETS[settings.preset]?.resScale ?? settings.resScale;
    const defaultMin = settings.directBackbuffer ? 40 : settings.preset === 'LEGACY' ? 55 : 65;
    const rawMin = settings.drsMinScale !== undefined ? Number(settings.drsMinScale) : Number.NaN;
    const minScale = Number.isFinite(rawMin) ? Math.max(25, Math.min(100, rawMin)) : defaultMin;
    let nextScale = settings.resScale;
    const lowHealthy = low1Fps === null || low1Fps >= settings.fpsFloor - 12;
    if (fps < settings.fpsFloor - 4 && settings.resScale > minScale) {
      nextScale = Math.max(minScale, settings.resScale - 5);
      cooldown = 2.0;
    } else if (fps >= settings.fpsFloor - 1 && lowHealthy && settings.resScale < ceiling) {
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
