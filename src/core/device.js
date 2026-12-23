// @ts-check
/**
 * Returns `true` when the primary pointing device is coarse (touch/stylus) via `(pointer: coarse)`.
 * Safe in headless/Node environments where `win` may be undefined.
 * @param {Window & typeof globalThis} [win]
 * @returns {boolean}
 */
export const isCoarsePointer = (win = globalThis.window) =>
  Boolean(win?.matchMedia?.('(pointer: coarse)')?.matches);

/**
 * Returns `true` when the URL query string explicitly forces touch controls via `?touch=1` or `&touch=1`.
 * @param {Window & typeof globalThis} [win]
 * @returns {boolean}
 */
export const hasTouchOverride = (win = globalThis.window) =>
  /(?:^|[?&])touch=1(?:&|$)/.test(win?.location?.search ?? '');

/**
 * Returns `true` when touch HUD/controls should be active (coarse pointer or explicit `?touch=1` override).
 * @param {Window & typeof globalThis} [win]
 * @returns {boolean}
 */
export const isTouchPreferred = (win = globalThis.window) => isCoarsePointer(win) || hasTouchOverride(win);

/**
 * Returns `true` when the viewport height strictly exceeds its width.
 * @param {Window & typeof globalThis} [win]
 * @returns {boolean}
 */
export const isPortrait = (win = globalThis.window) => Boolean(win) && win.innerHeight > win.innerWidth;

/**
 * Returns `true` for Gecko-based browsers (Firefox) while excluding Blink/WebKit engines (`KHTML` / `like Gecko`).
 * @param {Window & typeof globalThis} [win]
 * @returns {boolean}
 */
export const isGeckoEngine = (win = globalThis.window) => {
  const ua = win?.navigator?.userAgent ?? '';
  return /Gecko\/\d/i.test(ua) && !/KHTML|like Gecko/i.test(ua);
};
