// @ts-check
import { PRESETS } from '../core/settingsSpecs.js';

/** Fixed HUD sampling interval subtracted from cooldown each step (s). */
const STEP_COOLDOWN_DEC_SEC = 0.2;
/** Cooldown applied after downscaling to prevent oscillation (s). */
const DOWNSCALE_COOLDOWN_SEC = 2.0;
/** Cooldown applied after upscaling to allow GPU stabilization (s). */
const UPSCALE_COOLDOWN_SEC = 4.0;
/** Minimum dynamic resolution scale percentage allowed (%). */
const RES_SCALE_MIN_PCT = 65;
/** Resolution scale adjustment step size (%). */
const RES_SCALE_STEP_PCT = 5;
/** FPS margin below effective floor before triggering downscale (FPS). */
const DOWNSCALE_HYSTERESIS_FPS = 4;
/** FPS margin below effective floor tolerated before upscaling (FPS). */
const UPSCALE_HYSTERESIS_FPS = 1;
/** Maximum 1% low deficit below effective floor allowed for upscaling (FPS). */
const LOW1_HEADROOM_FPS = 12;

/**
 * @typedef {Object} DynamicResScalerConfig
 * @property {{ get: () => any, patch?: (patch: Record<string, any>, opts?: { preserveCeiling?: boolean }) => void } | null} settingsStore
 * @property {((nextScale: number) => void) | null} [onDynamicScale] Optional direct callback invoked when scale changes instead of patching the store.
 */

/**
 * @typedef {Object} DynamicResScaler
 * @property {(fps: number, canScale: boolean, low1Fps?: number | null) => boolean} step Evaluates one FPS sample and adjusts resolution scale if cooldown expired.
 * @property {() => number} reset Resets the adjustment cooldown timer to zero.
 */

/**
 * Creates a hysteresis-based dynamic resolution scaler driven by HUD FPS samples.
 * Downscales by 5% down to 65% when FPS drops below `fpsFloor - 4`, and upscales back
 * toward the user ceiling when both average FPS and 1% low FPS have sufficient headroom.
 *
 * @param {DynamicResScalerConfig} cfg Scaler dependencies.
 * @returns {DynamicResScaler} Dynamic resolution scaler controller.
 */
export function createDynamicResScaler({ settingsStore, onDynamicScale = null }) {
  let cooldown = 0;

  /**
   * Evaluates the latest FPS sample and updates `resScale` if thresholds and cooldown allow.
   *
   * @param {number} fps Measured average frame rate (FPS).
   * @param {boolean} canScale Whether dynamic scaling is permitted in the current game state.
   * @param {number | null} [low1Fps] Measured 1% low frame rate (FPS), or `null` if unavailable.
   * @returns {boolean} `true` if `resScale` changed, otherwise `false`.
   */
  function step(fps, canScale, low1Fps = null) {
    if (!canScale || !settingsStore) return false;
    const s = settingsStore.get();
    cooldown = Math.max(0, cooldown - STEP_COOLDOWN_DEC_SEC);
    if (s.fpsFloor <= 0 || cooldown > 0) return false;
    const cap = Number.parseInt(s.fpsCap, 10) || 0;
    const effFloor = cap > 0 ? Math.min(s.fpsFloor, cap) : s.fpsFloor;
    const ceiling = s.resCeiling ?? PRESETS[s.preset]?.resScale ?? s.resScale;
    let next = s.resScale;
    if (fps < effFloor - DOWNSCALE_HYSTERESIS_FPS && s.resScale > RES_SCALE_MIN_PCT) {
      next = Math.max(RES_SCALE_MIN_PCT, s.resScale - RES_SCALE_STEP_PCT);
      cooldown = DOWNSCALE_COOLDOWN_SEC;
    } else if (
      fps >= effFloor - UPSCALE_HYSTERESIS_FPS &&
      (low1Fps === null || low1Fps >= effFloor - LOW1_HEADROOM_FPS) &&
      s.resScale < ceiling
    ) {
      next = Math.min(ceiling, s.resScale + RES_SCALE_STEP_PCT);
      cooldown = UPSCALE_COOLDOWN_SEC;
    }
    if (next === s.resScale) return false;
    if (typeof onDynamicScale === 'function') {
      s.resScale = next;
      onDynamicScale(next);
    } else settingsStore.patch?.({ resScale: next }, { preserveCeiling: true });
    return true;
  }

  return { step, reset: () => (cooldown = 0) };
}
