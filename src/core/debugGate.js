// @ts-check
/**
 * SSOT gate policy controlling exposure of runtime debug hooks and inspector overlays.
 * Any loopback/LAN host or an explicit query flag unlocks the debug API; public production hosts stay locked by default.
 */
export const DEBUG_API_GATE_SPEC = Object.freeze({
  loopbackHosts: Object.freeze(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']),
  truthyQueryFlags: Object.freeze([
    'debug',
    'capture',
    'giInspector',
    'shadowDebug',
    'shadowInspector',
    'shaderDebug',
    'aoDebug',
    'wireframe',
    'bootprof',
  ]),
  nonEmptyQueryFlags: Object.freeze(['replay']),
});

const RFC1918_HOST_RE =
  /^(?:10(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}|192\.168(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){2})$/;

/**
 * Returns `true` when `hostname` resolves to loopback, `.local`/`.localhost` mDNS suffixes,
 * or an RFC 1918 private IPv4 address (`10/8`, `192.168/16`, `172.16/12`).
 * @param {string} [hostname=''] Hostname without port (case-insensitive, trimmed).
 * @returns {boolean}
 */
export function isLocalOrLanHost(hostname = '') {
  const host = String(hostname || '')
    .trim()
    .toLowerCase();
  return (
    Boolean(host) &&
    (DEBUG_API_GATE_SPEC.loopbackHosts.includes(host) ||
      host.endsWith('.local') ||
      host.endsWith('.localhost') ||
      RFC1918_HOST_RE.test(host))
  );
}

/**
 * Checks strictly for `?debug=1` in the provided location search string.
 * @param {{ search?: string } | null} [locationLike] Browser `Location`-like object (defaults to `window.location`).
 * @returns {boolean}
 */
export function hasExplicitDebugFlag(locationLike = globalThis.window?.location) {
  if (!locationLike) return false;
  const search = String(locationLike.search || '');
  if (!search) return false;
  return new URLSearchParams(search).get('debug') === '1';
}

/**
 * Determines whether the global debug API should be attached for the current host and URL query flags.
 * Passes for any local/LAN host, any `truthyQueryFlags` entry equal to `'1'`, or any non-empty `nonEmptyQueryFlags` entry.
 * @param {{ hostname?: string, search?: string } | null} [locationLike] Browser `Location`-like object (defaults to `window.location`).
 * @returns {boolean}
 */
export function shouldExposeDebugApi(locationLike = globalThis.window?.location) {
  if (!locationLike) return false;
  if (isLocalOrLanHost(locationLike.hostname)) return true;
  const search = String(locationLike.search || '');
  if (!search) return false;
  const p = new URLSearchParams(search);
  return (
    DEBUG_API_GATE_SPEC.truthyQueryFlags.some((f) => p.get(f) === '1') ||
    DEBUG_API_GATE_SPEC.nonEmptyQueryFlags.some((k) => Boolean(p.get(k)?.trim()))
  );
}
