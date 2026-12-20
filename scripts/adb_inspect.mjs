#!/usr/bin/env node
/**
 * Read-only Android ADB CDP inspector for an already-open Iron Bastion tab.
 * Zero mutation: never opens/closes tabs, never touches rotation, haptics, or localStorage.
 *
 * Usage: task adb:inspect -- --serial <adb-serial> --match iron-bastion
 */
import { getFreePort } from './lib/cdp.mjs';
import {
  adbCmd,
  cleanupAdbTunnels,
  detectAdbSerial,
  discoverDevToolsSockets,
  fetchJsonTimeout,
} from './lib/adb_cdp.mjs';

function parseArgs(argv) {
  let serial = null;
  let match = 'iron-bastion';
  let socket = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--serial' && argv[i + 1]) serial = argv[++i];
    else if (a === '--match' && argv[i + 1]) match = argv[++i];
    else if (a === '--socket' && argv[i + 1]) socket = argv[++i];
  }
  return { serial, match, socket };
}

function evalWsJs(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('CDP Runtime.evaluate timeout'));
    }, 8000);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error(msg.error.message));
      else if (msg.result?.exceptionDetails) reject(new Error(JSON.stringify(msg.result.exceptionDetails)));
      else resolve(msg.result?.result?.value ?? null);
    });
    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err?.error || new Error('CDP WebSocket error'));
    });
  });
}

const READ_ONLY_PROBE_JS = `(() => {
  const cv = document.querySelector('canvas');
  let lsSettings = null;
  try { lsSettings = JSON.parse(localStorage.getItem('iron_bastion_v6_settings') || 'null'); } catch {}
  const g = window.__IRON_BASTION__ || null;
  const s = g?.settings || null;
  const mat = g?.materials?.canyonRockMat || null;
  const mapImg = mat?.map?.image || null;
  const normImg = mat?.normalMap?.image || null;
  const internalSize = g?.postfx?.getInternalSize?.() || null;
  const loopStats = g?.getLoopStats?.() || null;
  const gpuProfile = g?.getGpuProfile?.() || null;
  const effectiveSettings = s || lsSettings || null;
  return {
    url: location.href,
    visibilityState: document.visibilityState,
    dpr: window.devicePixelRatio,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    canvas: cv ? { width: cv.width, height: cv.height, clientWidth: cv.clientWidth, clientHeight: cv.clientHeight } : null,
    hasDebugApi: Boolean(g),
    localStorageSettings: lsSettings,
    preset: effectiveSettings?.preset ?? null,
    pomMode: effectiveSettings?.pomMode ?? null,
    resScale: effectiveSettings?.resScale ?? null,
    aoMode: effectiveSettings?.aoMode ?? null,
    giMode: effectiveSettings?.giMode ?? null,
    giQuality: effectiveSettings?.giQuality ?? null,
    anisotropy: mat?.map?.anisotropy ?? gpuProfile?.policy?.maxAnisotropy ?? null,
    internalSize,
    fps: loopStats?.fps ?? null,
    loopStats,
    gpuProfile,
    canyonRockMat: mat ? {
      useRelief: Boolean(mat.defines?.USE_RELIEF),
      reliefScale: mat.userData?.reliefScaleUniform?.value ?? null,
      reliefScaleMult: mat.userData?.reliefScaleMultUniform?.value ?? null,
      mapSize: mapImg ? { w: mapImg.naturalWidth || mapImg.width, h: mapImg.naturalHeight || mapImg.height } : null,
      normalSize: normImg ? { w: normImg.naturalWidth || normImg.width, h: normImg.naturalHeight || normImg.height } : null,
      useLitePhoto: Boolean((mapImg?.naturalWidth || mapImg?.width || 0) <= 256),
      anisotropy: mat.map?.anisotropy ?? null,
    } : null,
    bakedAoStats: g?.getBakedAoSectorStats?.() ?? null,
    aoStats: g?.getAoStats?.() ?? null,
    settings: s ? JSON.parse(JSON.stringify(s)) : null,
  };
})()`;

async function inspectSocket(serial, sock, matchLower) {
  const cdpPort = await getFreePort();
  let tabs = [];
  let matchedUrl = null;
  try {
    adbCmd(serial, ['forward', `tcp:${cdpPort}`, `localabstract:${sock}`]);
    const pages = await fetchJsonTimeout(`http://127.0.0.1:${cdpPort}/json`, 3500);
    tabs = pages.filter((p) => p.type === 'page').map((p) => ({ id: p.id, title: p.title, url: p.url }));
    const hit = pages.find(
      (p) =>
        p.type === 'page' &&
        String(p.url || '')
          .toLowerCase()
          .includes(matchLower)
    );
    if (!hit) return { sock, tabs, inspection: null };
    matchedUrl = hit.url;
    const inspection = await evalWsJs(hit.webSocketDebuggerUrl, READ_ONLY_PROBE_JS);
    return { sock, tabs, matchedUrl, inspection };
  } catch (err) {
    return { sock, error: err?.message || String(err), tabs, matchedUrl, inspection: null };
  } finally {
    cleanupAdbTunnels(serial, { forwardPorts: [cdpPort] });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const serial = detectAdbSerial(opts.serial);
  const sockets = opts.socket ? [opts.socket] : discoverDevToolsSockets(serial);
  const matchLower = opts.match.toLowerCase();
  const results = [];
  for (const sock of sockets) {
    const res = await inspectSocket(serial, sock, matchLower);
    results.push(res);
    if (res.inspection) {
      console.log(
        JSON.stringify({ serial, socket: sock, matchedUrl: res.matchedUrl, ...res.inspection }, null, 2)
      );
      return;
    }
  }
  console.log(JSON.stringify({ serial, match: opts.match, found: false, sockets: results }, null, 2));
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err?.stack || err?.message || String(err));
  process.exit(1);
});
