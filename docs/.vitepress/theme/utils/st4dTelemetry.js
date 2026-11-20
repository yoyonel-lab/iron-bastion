import { withBase } from 'vitepress';

let _telemetryPromise = null;

/**
 * Loads the ST4D telemetry replay JSON from VitePress static public assets
 * (`docs/public/data/st4d.telemetry.json`) with in-memory caching across routes.
 */
export function loadSt4dTelemetry() {
  if (!_telemetryPromise) {
    const url = withBase('/data/st4d.telemetry.json');
    _telemetryPromise = fetch(url).then((res) => {
      if (!res.ok) throw new Error(`Failed to fetch ${url} (HTTP ${res.status})`);
      return res.json();
    });
  }
  return _telemetryPromise;
}
