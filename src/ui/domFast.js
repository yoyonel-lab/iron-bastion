// @ts-check
/**
 * Zero-churn DOM mutation helpers for hot HUD loops:
 * - Mutates existing single Text nodes in-place (`firstChild.nodeValue`) to avoid
 *   Blink Text-node destroy/allocate churn and GC spikes on mobile.
 * - Caches last-written text, style, and class states to avoid redundant Blink
 *   RecalculateStyle / Layout invalidations on steady-state frames.
 */

const TEXT_NODE_TYPE = 3;

/**
 * Writes `text` into `el`'s single existing Text node in-place when possible to avoid GC churn.
 * @param {Element|null|undefined} el Target DOM element.
 * @param {string|number} text Text value to display.
 * @returns {void}
 */
export function writeTextInPlace(el, text) {
  if (!el) return;
  const val = String(text);
  const first = el.firstChild;
  if (first && first.nodeType === TEXT_NODE_TYPE && el.childNodes?.length === 1) {
    if (first.nodeValue !== val) first.nodeValue = val;
    return;
  }
  el.textContent = val;
}

/**
 * Updates `el` text only when `val` differs from `cache[key]` (zero redundant DOM writes).
 * @param {Record<string, unknown>} cache Per-controller mutation cache.
 * @param {Element|null|undefined} el Target DOM element.
 * @param {string} key Cache key.
 * @param {string} val Next text value.
 * @returns {void}
 */
export function setCachedText(cache, el, key, val) {
  if (!el || cache[key] === val) return;
  cache[key] = val;
  writeTextInPlace(el, val);
}

/**
 * Sets inline `el.style[prop]` only when `val` differs from `cache[key]`.
 * @param {Record<string, unknown>} cache Per-controller mutation cache.
 * @param {HTMLElement|null|undefined} el Target DOM element.
 * @param {string} prop CSSStyleDeclaration property name.
 * @param {string} key Cache key.
 * @param {string} val Next CSS value.
 * @returns {void}
 */
export function setCachedStyle(cache, el, prop, key, val) {
  if (!el || cache[key] === val) return;
  cache[key] = val;
  el.style[prop] = val;
}

/**
 * Toggles CSS class `cls` on `el` only when `Boolean(on)` changes relative to `cache[key]`.
 * @param {Record<string, unknown>} cache Per-controller mutation cache.
 * @param {Element|null|undefined} el Target DOM element.
 * @param {string} key Cache key.
 * @param {string} cls CSS class name.
 * @param {unknown} on Truthy to add, falsy to remove.
 * @returns {void}
 */
export function setCachedClass(cache, el, key, cls, on) {
  const next = Boolean(on);
  if (!el || cache[key] === next) return;
  cache[key] = next;
  el.classList?.toggle(cls, next);
}
