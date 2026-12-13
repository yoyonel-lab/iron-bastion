/** Throttled aria-live="polite" announcer shared by Settings Panel & Replay Popover. */

const DEFAULT_MIN_INTERVAL_MS = 200;

function ensureLiveNode(doc, id, host) {
  let el = id && typeof doc?.getElementById === 'function' ? doc.getElementById(id) : null;
  if (!el) {
    if (typeof doc?.createElement !== 'function') return null;
    el = doc.createElement('span');
    if (id) el.id = id;
  }
  if (el.classList?.add) el.classList.add('sr-control');
  else if (!String(el.className || '').includes('sr-control')) {
    el.className = el.className ? `${el.className} sr-control` : 'sr-control';
  }
  el.setAttribute?.('role', 'status');
  el.setAttribute?.('aria-live', 'polite');
  el.setAttribute?.('aria-atomic', 'true');
  const targetHost = host || doc?.body || null;
  if (targetHost && !el.parentNode) targetHost.appendChild?.(el);
  return el;
}

export function createLiveAnnouncer(
  doc = globalThis.document,
  {
    id = 'ui-live-announcer',
    host = null,
    minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
    now = () => Date.now(),
    schedule = (fn, ms) => setTimeout(fn, ms),
    clear = (handle) => clearTimeout(handle),
  } = {}
) {
  const el = ensureLiveNode(doc, id, host);
  let lastFlushAt = -Infinity;
  let pendingText = '';
  let timer = null;

  const commit = (text) => {
    if (el) el.textContent = text;
    lastFlushAt = now();
  };

  function announce(rawText) {
    if (typeof rawText !== 'string') return false;
    const text = rawText.trim();
    if (!text) return false;
    const elapsed = now() - lastFlushAt;
    if (elapsed >= minIntervalMs && timer === null) {
      commit(text);
      return true;
    }
    pendingText = text;
    if (timer === null) {
      const wait = Math.max(0, minIntervalMs - elapsed);
      timer = schedule(() => {
        timer = null;
        if (!pendingText) return;
        const next = pendingText;
        pendingText = '';
        commit(next);
      }, wait);
    }
    return false;
  }

  function dispose() {
    if (timer !== null) {
      clear(timer);
      timer = null;
    }
    pendingText = '';
  }

  return { element: el, announce, dispose };
}
