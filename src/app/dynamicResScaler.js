import { PRESETS } from '../core/settings.js';

/**
 * Bidirectional Auto-FPS Floor resolution scaler.
 * Decoupled from HUD DOM: samples FPS at 200ms intervals and patches only `resScale`
 * on `SettingsStore` (preserving `resCeiling` and triggering only graphics + UI sync).
 */
export function createDynamicResScaler({ settingsStore }) {
  let cooldown = 0;

  function step(fps, canScale) {
    if (!canScale || !settingsStore) return false;
    const settings = settingsStore.get();
    cooldown = Math.max(0, cooldown - 0.2);
    if (settings.fpsFloor <= 0 || cooldown > 0) return false;

    const ceiling = settings.resCeiling ?? PRESETS[settings.preset]?.resScale ?? settings.resScale;
    let nextScale = settings.resScale;
    if (fps < settings.fpsFloor - 4 && settings.resScale > 65) {
      nextScale = Math.max(65, settings.resScale - 5);
      cooldown = 1.5;
    } else if (fps >= settings.fpsFloor + 2 && settings.resScale < ceiling) {
      nextScale = Math.min(ceiling, settings.resScale + 5);
      cooldown = 2.5;
    }
    if (nextScale === settings.resScale) return false;
    settingsStore.patch({ resScale: nextScale }, { preserveCeiling: true });
    return true;
  }

  function reset() {
    cooldown = 0;
  }

  return { step, reset };
}
