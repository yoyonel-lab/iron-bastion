import { withBase } from 'vitepress';
import { decompressSt4dTelemetryBinary } from './st4dTelemetryCodec.js';

let _telemetryPromise = null;

/**
 * Loads the binary ST4D telemetry replay (`docs/public/data/st4d.telemetry.bin`, ST4T v1 gzipped)
 * from VitePress static public assets with in-memory caching across routes.
 */
export function loadSt4dTelemetry() {
  if (!_telemetryPromise) {
    const url = withBase('/data/st4d.telemetry.bin');
    _telemetryPromise = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to fetch ${url} (HTTP ${res.status})`);
        return res.arrayBuffer();
      })
      .then((buf) => decompressSt4dTelemetryBinary(buf));
  }
  return _telemetryPromise;
}
