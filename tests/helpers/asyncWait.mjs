/**
 * Deterministic async synchronization helpers for unit tests (0 blind sleeps).
 */

/**
 * Drain pending Promise microtask chains deterministically without timers.
 * @param {number} [turns=8]
 * @returns {Promise<void>}
 */
export async function flushMicrotasks(turns = 8) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

/**
 * Create a manually controlled Deferred promise barrier.
 * @template [T=void]
 * @returns {{ promise: Promise<T>, resolve: (v?: T) => void, reject: (e?: unknown) => void }}
 */
export function createDeferred() {
  return /** @type {any} */ (Promise.withResolvers());
}

/**
 * Create a reactive event-driven waiter fed by push notifications (zero polling loops).
 * Call `notify()` whenever the underlying state changes; `waitFor(pred)` resolves immediately
 * if `pred()` is already true or as soon as a `notify()` satisfies `pred()`.
 * @param {number} [defaultTimeoutMs=2000]
 */
export function createConditionWaiter(defaultTimeoutMs = 2000) {
  /** @type {Set<() => void>} */
  const listeners = new Set();

  function notify() {
    for (const fn of [...listeners]) fn();
  }

  /**
   * @param {() => boolean} pred
   * @param {number} [timeoutMs=defaultTimeoutMs]
   * @param {string} [label='condition']
   * @returns {Promise<void>}
   */
  function waitFor(pred, timeoutMs = defaultTimeoutMs, label = 'condition') {
    if (pred()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        listeners.delete(check);
      };
      const check = () => {
        let matched;
        try {
          matched = Boolean(pred());
        } catch (err) {
          cleanup();
          reject(err);
          return;
        }
        if (!matched) return;
        cleanup();
        resolve();
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`waitFor_timeout:${label}`));
      }, timeoutMs);
      listeners.add(check);
    });
  }

  return { notify, waitFor };
}
