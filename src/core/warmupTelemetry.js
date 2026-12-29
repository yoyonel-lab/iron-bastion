// @ts-check
/**
 * Zero-production-overhead stage warm-up telemetry collector (pure leaf module, zero imports).
 * Disabled by default unless `?warmupProbe=1` is present at module load or toggled explicitly via
 * `setWarmupTelemetryEnabled(true)`.
 *
 * @module core/warmupTelemetry
 */

const MAX_EVENTS = 2500;
const NOOP = () => {};

/**
 * @typedef {Object} WarmupEvent
 * @property {number} id Monotonic sequence identifier starting at 1.
 * @property {string} subsystem Subsystem bucket (e.g. `'photogrammetry'`, `'bakedAo'`, `'wave2'`).
 * @property {string} name Event or span name.
 * @property {number} startMs Start timestamp in ms (rounded to 0.01 ms).
 * @property {number} endMs End timestamp in ms (rounded to 0.01 ms).
 * @property {number} durMs Duration in ms (`endMs - startMs`, rounded to 0.01 ms).
 * @property {Record<string, any> | null} meta Optional event metadata payload.
 */

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const hasWarmupProbeParam = () => {
  try {
    return new URLSearchParams(String(globalThis.window?.location?.search || '')).get('warmupProbe') === '1';
  } catch {
    return false;
  }
};
const r2 = (v) => +(Number.isFinite(v) ? v : 0).toFixed(2);

let enabled = false;
let nextId = 1;
/** @type {WarmupEvent[]} */
const events = [];
/** @type {Record<string, any>} */
const readiness = {};

/**
 * Returns whether warm-up telemetry collection is currently enabled.
 * @returns {boolean} True when enabled.
 */
export const isWarmupTelemetryEnabled = () => enabled;

/**
 * Enables or disables warm-up telemetry collection and mounts/unmounts `window.__WARMUP_TELEMETRY__`.
 * @param {boolean} flag Desired enabled state.
 * @returns {boolean} Resulting enabled state.
 */
export function setWarmupTelemetryEnabled(flag) {
  enabled = Boolean(flag);
  const win = /** @type {any} */ (globalThis.window);
  if (win) {
    if (enabled)
      win.__WARMUP_TELEMETRY__ = { getSnapshot: getWarmupTelemetrySnapshot, reset: resetWarmupTelemetry };
    else delete win.__WARMUP_TELEMETRY__;
  }
  return enabled;
}

/**
 * Clears recorded events and resets the sequence counter while preserving `enabled`.
 * @param {{ keepReadiness?: boolean }} [opts] Optional reset options.
 * @returns {void}
 */
export function resetWarmupTelemetry(opts = {}) {
  events.length = 0;
  nextId = 1;
  if (!opts?.keepReadiness) for (const k of Object.keys(readiness)) delete readiness[k];
}

/**
 * Records a completed warm-up event when telemetry is enabled (capped at 2500 events).
 * @param {string} subsystem Subsystem bucket identifier.
 * @param {string} name Event identifier.
 * @param {number} [startMs] Start timestamp in milliseconds (defaults to `now`).
 * @param {number} [endMs] End timestamp in milliseconds (defaults to `startMs`).
 * @param {Record<string, any> | null} [meta=null] Optional event metadata.
 * @returns {void}
 */
export function recordWarmupEvent(subsystem, name, startMs, endMs, meta = null) {
  if (!enabled || events.length >= MAX_EVENTS) return;
  const s = startMs === undefined ? nowMs() : Number.isFinite(startMs) ? startMs : 0;
  const e = endMs === undefined ? s : Number.isFinite(endMs) ? endMs : s;
  events.push({
    id: nextId++,
    subsystem,
    name,
    startMs: r2(s),
    endMs: r2(e),
    durMs: r2(e - s),
    meta: meta ?? null,
  });
}

/**
 * Starts a warm-up timing span and returns a one-shot closer callback.
 * Returns a shared zero-allocation `NOOP` function when telemetry is disabled.
 * @param {string} subsystem Subsystem bucket identifier.
 * @param {string} name Span identifier.
 * @param {Record<string, any> | null} [meta=null] Optional initial metadata merged at span close.
 * @returns {(extraMeta?: Record<string, any> | null) => void} Closer function.
 */
export function beginWarmupSpan(subsystem, name, meta = null) {
  if (!enabled) return NOOP;
  const t0 = nowMs();
  let closed = false;
  return (extra = null) => {
    if (closed) return;
    closed = true;
    recordWarmupEvent(subsystem, name, t0, nowMs(), meta && extra ? { ...meta, ...extra } : extra || meta);
  };
}

/**
 * Stores a live readiness flag or summary object when telemetry is enabled.
 * @param {string} key Readiness slot key.
 * @param {any} value Live readiness flag or structured state.
 * @returns {void}
 */
export function setWarmupReadiness(key, value) {
  if (enabled) readiness[key] = value;
}

/**
 * Returns a shallow-copied snapshot of the current warm-up telemetry state.
 * @returns {{ enabled: boolean, eventCount: number, events: WarmupEvent[], readiness: Record<string, any> }} Telemetry snapshot.
 */
export const getWarmupTelemetrySnapshot = () => ({
  enabled,
  eventCount: events.length,
  events: events.slice(),
  readiness: { ...readiness },
});

if (hasWarmupProbeParam()) setWarmupTelemetryEnabled(true);
