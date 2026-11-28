/**
 * Zero-churn DOM mutation helpers for hot HUD loops:
 * - Mutates existing single Text nodes in-place (`firstChild.nodeValue`) to avoid
 *   Blink Text-node destroy/allocate churn and GC spikes on mobile.
 * - Caches last-written text, style, and class states to avoid redundant Blink
 *   RecalculateStyle / Layout invalidations on steady-state frames.
 */

export function writeTextInPlace(el, text) {
  if (!el) return;
  const val = String(text);
  const first = el.firstChild;
  if (first && first.nodeType === 3 && el.childNodes?.length === 1) {
    if (first.nodeValue !== val) first.nodeValue = val;
    return;
  }
  el.textContent = val;
}

export function setCachedText(cache, el, key, val) {
  if (!el || cache[key] === val) return;
  cache[key] = val;
  writeTextInPlace(el, val);
}

export function setCachedStyle(cache, el, prop, key, val) {
  if (!el || cache[key] === val) return;
  cache[key] = val;
  el.style[prop] = val;
}

export function setCachedClass(cache, el, key, cls, on) {
  const next = Boolean(on);
  if (!el || cache[key] === next) return;
  cache[key] = next;
  el.classList?.toggle(cls, next);
}
