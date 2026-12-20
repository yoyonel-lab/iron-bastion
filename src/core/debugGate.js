// @ts-check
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
  /^(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2})$/;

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

export function hasExplicitDebugFlag(locationLike = globalThis.window?.location) {
  if (!locationLike) return false;
  const search = String(locationLike.search || '');
  if (!search) return false;
  return new URLSearchParams(search).get('debug') === '1';
}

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
