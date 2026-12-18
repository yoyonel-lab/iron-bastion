import { PRESETS } from '../core/settingsSpecs.js';

export function createDynamicResScaler({ settingsStore, onDynamicScale = null }) {
  let cooldown = 0;

  function step(fps, canScale, low1Fps = null) {
    if (!canScale || !settingsStore) return false;
    const s = settingsStore.get();
    cooldown = Math.max(0, cooldown - 0.2);
    if (s.fpsFloor <= 0 || cooldown > 0) return false;
    const cap = Number.parseInt(s.fpsCap, 10) || 0;
    const effFloor = cap > 0 ? Math.min(s.fpsFloor, cap) : s.fpsFloor;
    const ceiling = s.resCeiling ?? PRESETS[s.preset]?.resScale ?? s.resScale;
    let next = s.resScale;
    if (fps < effFloor - 4 && s.resScale > 65) {
      next = Math.max(65, s.resScale - 5);
      cooldown = 2.0;
    } else if (fps >= effFloor - 1 && (low1Fps === null || low1Fps >= effFloor - 12) && s.resScale < ceiling) {
      next = Math.min(ceiling, s.resScale + 5);
      cooldown = 4.0;
    }
    if (next === s.resScale) return false;
    if (typeof onDynamicScale === 'function') {
      s.resScale = next;
      onDynamicScale(next);
    } else settingsStore.patch({ resScale: next }, { preserveCeiling: true });
    return true;
  }

  return { step, reset: () => (cooldown = 0) };
}
