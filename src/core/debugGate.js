/**
 * SSOT production gate for `window.__IRON_BASTION__` (`S-3 / C-3 / m12`).
 * Pure foundational module (zero Three.js, zero DOM mutation) so `main.js` can check
 * debug exposure without statically bundling `src/app/debugApi.js` for production users.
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
    'bootprof',
  ]),
  nonEmptyQueryFlags: Object.freeze(['replay']),
});

const RFC1918_HOST_RE =
  /^(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2})$/;

export function isLocalOrLanHost(hostname = '') {
  const host = String(hostname || '')
    .trim()
    .toLowerCase();
  if (!host) return false;
  if (DEBUG_API_GATE_SPEC.loopbackHosts.includes(host)) return true;
  if (host.endsWith('.local') || host.endsWith('.localhost')) return true;
  return RFC1918_HOST_RE.test(host);
}

export function shouldExposeDebugApi(locationLike = globalThis.window?.location) {
  if (!locationLike) return false;
  if (isLocalOrLanHost(locationLike.hostname)) return true;
  const search = String(locationLike.search || '');
  if (!search) return false;
  const params = new URLSearchParams(search);
  for (const flag of DEBUG_API_GATE_SPEC.truthyQueryFlags) {
    if (params.get(flag) === '1') return true;
  }
  for (const key of DEBUG_API_GATE_SPEC.nonEmptyQueryFlags) {
    const val = params.get(key);
    if (val && val.trim().length > 0) return true;
  }
  return false;
}
