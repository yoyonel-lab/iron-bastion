#!/usr/bin/env node
/**
 * Suite 4 End-to-End Verification on Rolldown Production Bundle (`dist/`).
 *
 * Proves empirically on Desktop Vulkan (1280x720 HIGH) and Redmi Brave 120Hz (ISO HIGH):
 *  1. Rolldown bundle splits `replayBar-*.js` as a lazy dynamic chunk (`isDynamicEntry: true`, NOT preloaded at boot).
 *  2. Fresh boot on `dist/` fetches 0 `replayBar` chunks, hides `WATCH LAST REPLAY`, shows `IMPORT .IBR2`.
 *  3. Completing a run reveals `WATCH REPLAY` & `SAVE .IBR2` on `#end-screen`, exports valid gzipped IBR2,
 *     launches the VLC-style `#replay-playback-bar` lazily, supports seek + Stop/Exit (`■`) back to `#start-screen`
 *     without page reload, and reveals `WATCH LAST REPLAY`.
 *  4. Direct `?replay=last` and `.ibr2` file import from `#start-screen` work end-to-end on `dist/` with 0 errors.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProd } from './build_prod.mjs';
import {
  getFreePort,
  navigateAndWaitLoad,
  openSession,
  startStaticServerReady,
  waitForGame,
  waitFrames,
  waitUntil,
} from './lib/cdp.mjs';
import { adbCmd, detectAdbSerial, openAndroidSession, wakeAndroidDisplay120Hz } from './lib/adb_cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };

const APPLY_ISO_HIGH_JS = `(() => {
  const g = window.__IRON_BASTION__;
  if (!g?.settings) return false;
  Object.assign(g.settings, {
    preset: 'HIGH', resScale: 100, dprCap: '1.35', msaa: 0, fxaa: true,
    specularAA: true, pomMode: 1, aoMode: 2, giMode: 2, giQuality: 1,
    staticShadowMode: 2, waterReflectionMode: 2, sunMode: 2,
    bloomStr: 0.26, bloomDiv: 4, fpsFloor: 0, showFps: false, debrisBudgetMode: 'desktop',
  });
  g.applySettings?.(true);
  return true;
})()`;

function readFlag(argv, flag, fallback) {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
}

async function evalAsync(call, expression, userGesture = false) {
  const res = await call('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture,
  });
  if (res.exceptionDetails) {
    throw new Error(
      `CDP eval failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
    );
  }
  return res.result?.value;
}

async function capturePng(call, filePath) {
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
}

function summarizeBundle(manifest) {
  const mainChunk = manifest.chunks.find((c) => c.name === 'main');
  const threeChunk = manifest.chunks.find((c) => c.name === 'vendor-three');
  const soundChunk = manifest.chunks.find((c) => c.name === 'SoundEngine');
  const replayBarChunk = manifest.chunks.find((c) => c.name === 'replayBar');
  const sizeOf = (rel) => {
    const p = path.join(DIST_DIR, rel);
    return {
      raw: fs.existsSync(p) ? fs.statSync(p).size : 0,
      gz: fs.existsSync(`${p}.gz`) ? fs.statSync(`${p}.gz`).size : 0,
      br: fs.existsSync(`${p}.br`) ? fs.statSync(`${p}.br`).size : 0,
    };
  };
  return {
    buildMs: manifest.buildMs,
    mainPreloads: manifest.entries.mainPreloads,
    replayBarLazy: Boolean(
      replayBarChunk?.isDynamicEntry && !manifest.entries.mainPreloads.includes(replayBarChunk.file)
    ),
    mainJs: mainChunk ? { file: mainChunk.file, ...sizeOf(mainChunk.file) } : null,
    vendorThree: threeChunk ? { file: threeChunk.file, ...sizeOf(threeChunk.file) } : null,
    soundEngine: soundChunk ? { file: soundChunk.file, ...sizeOf(soundChunk.file) } : null,
    replayBar: replayBarChunk ? { file: replayBarChunk.file, ...sizeOf(replayBarChunk.file) } : null,
    css: { file: manifest.entries.css, ...sizeOf(manifest.entries.css) },
  };
}

async function probeTarget(sess, { baseUrl, outDir, prefix, replayBarFile }) {
  const { call, evalJS } = sess;
  // 1. Fresh boot on dist/ with cleared localStorage
  await waitForGame(evalJS);
  await evalAsync(
    call,
    `(() => {
      localStorage.removeItem('iron_bastion_last_replay_ibr2');
      return true;
    })()`
  );
  await navigateAndWaitLoad(sess, () => call('Page.navigate', { url: `${baseUrl}/index.html?noattract=1` }));
  await waitForGame(evalJS);
  await evalAsync(call, APPLY_ISO_HIGH_JS);
  await waitFrames(call, 3);

  const bootState = await evalAsync(
    call,
    `(() => {
      const resources = performance.getEntriesByType('resource').map((r) => r.name);
      const watchBtn = document.getElementById('btn-watch-last-replay');
      const importBtn = document.getElementById('btn-import-replay');
      return {
        replayBarLoadedAtBoot: resources.some((u) => u.includes(${JSON.stringify(replayBarFile)})),
        bootResourceCount: resources.length,
        startActive: document.getElementById('start-screen')?.classList?.contains('active') || false,
        watchHiddenAtBoot: Boolean(watchBtn?.classList?.contains('is-hidden')),
        importVisibleAtBoot: Boolean(importBtn && !importBtn.classList.contains('is-hidden')),
      };
    })()`
  );
  await capturePng(call, path.join(outDir, `${prefix}_dist_start_empty.png`));

  // 2. Record a short real run -> finish to #end-screen -> verify End Screen buttons & SAVE .IBR2
  await evalAsync(
    call,
    `(async () => {
      const g = window.__IRON_BASTION__;
      document.getElementById('btn-play')?.click();
      for (let i = 0; i < 150; i++) {
        g.state.padX = Math.sin(i * 0.08) * 0.65;
        g.state.padY = Math.cos(i * 0.06) * 0.4;
        g.state.fireHeld = i % 3 === 0;
        await new Promise((r) => requestAnimationFrame(r));
      }
      g.state.padX = 0;
      g.state.padY = 0;
      g.state.fireHeld = false;
      // Trigger real mission defeat cleanly through engine lethal projectile hit -> fires onMissionEnd + saveLastReplay + endScreen.show()
      g.state.phaseInvulnTimer = 0;
      g.state.invulnTimer = 0;
      g.state.shield = 5;
      const bolt = g.arenas.projectilePool.acquire();
      bolt.fromPlayer = false;
      bolt.damage = 25;
      bolt.life = 2;
      bolt.vel.set(0, 0, 50);
      bolt.prevPos.copy(g.kin.shipPos);
      bolt.currPos.copy(g.kin.shipPos);
      for (let i = 0; i < 165; i++) g.stepPhysics(1 / 60);
      g.flushOutbox?.();
      for (let i = 0; i < 15; i++) await new Promise((r) => requestAnimationFrame(r));
      return true;
    })()`,
    true
  );
  await waitUntil(
    evalJS,
    `Boolean(document.getElementById('end-screen')?.classList?.contains('active') && localStorage.getItem('iron_bastion_last_replay_ibr2'))`,
    { timeoutMs: 8000, label: 'end screen + last replay saved' }
  );
  const endState = await evalAsync(
    call,
    `(async () => {
      const g = window.__IRON_BASTION__;
      const exported = await g.replayRecorder.exportLastReplayBytes();
      const b64 = exported ? btoa(String.fromCharCode(...exported.bytes)) : '';
      return {
        endActive: Boolean(document.getElementById('end-screen')?.classList?.contains('active')),
        endWatchVisible: !document.getElementById('btn-end-watch-replay')?.classList?.contains('is-hidden'),
        endSaveVisible: !document.getElementById('btn-end-save-ibr2')?.classList?.contains('is-hidden'),
        endImportVisible: !document.getElementById('btn-end-import-ibr2')?.classList?.contains('is-hidden'),
        exportedBytes: exported?.bytes?.byteLength || 0,
        exportedFilename: exported?.filename || '',
        exportedB64: b64,
        hasLocalStorageReplay: Boolean(localStorage.getItem('iron_bastion_last_replay_ibr2')),
      };
    })()`,
    true
  );
  await capturePng(call, path.join(outDir, `${prefix}_dist_end_screen.png`));

  // 3. Click WATCH REPLAY from #end-screen -> lazy-loads VLC replayBar -> seek -> Stop/Exit without reload
  await evalAsync(call, `document.getElementById('btn-end-watch-replay')?.click()`, true);
  await waitUntil(
    evalJS,
    `Boolean(document.getElementById('replay-playback-bar') && document.querySelector('#replay-btn-pause svg'))`,
    { timeoutMs: 8000, label: 'lazy replayBar mounted' }
  );
  await waitFrames(call, 2);
  const vlcState = await evalAsync(
    call,
    `(async () => {
      const bar = document.getElementById('replay-playback-bar');
      const resources = performance.getEntriesByType('resource').map((r) => r.name);
      const seekRes = await window.__IRON_BASTION__.seekReplayToTick(15);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const rect = bar?.getBoundingClientRect?.() || null;
      return {
        barMounted: Boolean(bar),
        replayBarLazyFetched: resources.some((u) => u.includes(${JSON.stringify(replayBarFile)})),
        hasSvgIcons: Boolean(
          document.querySelector('#replay-btn-pause svg') &&
          document.querySelector('#replay-btn-exit svg') &&
          document.querySelector('#replay-btn-prev-sector svg') &&
          document.querySelector('#replay-btn-next-sector svg') &&
          document.querySelector('#replay-btn-restart svg') &&
          document.querySelector('#replay-btn-export svg') &&
          document.querySelector('#replay-btn-import svg') &&
          document.querySelector('#replay-btn-audio svg')
        ),
        hasDualTimecodes: Boolean(
          document.getElementById('replay-time-label')?.textContent &&
          document.getElementById('replay-time-total')?.textContent
        ),
        seekOk: Boolean(seekRes?.ok),
        barFitsViewport: Boolean(rect && rect.left >= 0 && rect.right <= window.innerWidth + 1),
        barWidth: rect ? Math.round(rect.width) : 0,
        viewportWidth: window.innerWidth,
      };
    })()`,
    true
  );
  await capturePng(call, path.join(outDir, `${prefix}_dist_vlc_deck.png`));

  // 4. Click Stop/Exit (■) -> returns to #start-screen cleanly without reload, WATCH LAST REPLAY visible
  await evalAsync(
    call,
    `(() => {
      window.__NAV_TOKEN__ = 'no-reload-proof';
      document.getElementById('replay-btn-exit')?.click();
    })()`,
    true
  );
  await waitUntil(
    evalJS,
    `Boolean(!document.getElementById('replay-playback-bar') && document.getElementById('start-screen')?.classList?.contains('active'))`,
    { timeoutMs: 5000, label: 'exit replay to title' }
  );
  await waitFrames(call, 2);
  const exitState = await evalAsync(
    call,
    `(() => ({
      noReload: window.__NAV_TOKEN__ === 'no-reload-proof',
      barDisposed: !document.getElementById('replay-playback-bar'),
      startActive: Boolean(document.getElementById('start-screen')?.classList?.contains('active')),
      watchLastVisible: !document.getElementById('btn-watch-last-replay')?.classList?.contains('is-hidden'),
    }))()`,
    true
  );
  await capturePng(call, path.join(outDir, `${prefix}_dist_start_with_last.png`));

  // 5. Import exported .ibr2 via #input-import-replay directly from #start-screen
  await evalAsync(
    call,
    `(() => {
      const b64 = ${JSON.stringify(endState.exportedB64)};
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'imported.ibr2', { type: 'application/octet-stream' }));
      const inp = document.getElementById('input-import-replay');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change'));
    })()`,
    true
  );
  await waitUntil(
    evalJS,
    `Boolean(document.getElementById('replay-playback-bar') && window.__IRON_BASTION__.replayRecorder.isReplaying())`,
    { timeoutMs: 8000, label: 'import .ibr2 from title' }
  );
  const importState = { importFromTitleOk: true };
  await evalAsync(call, `document.getElementById('replay-btn-exit')?.click()`, true);
  await waitUntil(evalJS, `!document.getElementById('replay-playback-bar')`, {
    timeoutMs: 5000,
    label: 'exit imported replay',
  });

  // 6. Direct ?replay=last on dist/
  await navigateAndWaitLoad(sess, () => call('Page.navigate', { url: `${baseUrl}/index.html?replay=last` }));
  await waitForGame(evalJS);
  await evalAsync(call, APPLY_ISO_HIGH_JS);
  await waitUntil(evalJS, "Boolean(document.getElementById('replay-playback-bar'))", {
    timeoutMs: 10000,
    label: 'direct ?replay=last replayBar mounted',
  });
  await waitFrames(call, 2);
  const directLastState = await evalAsync(
    call,
    `(async () => {
      const bar = document.getElementById('replay-playback-bar');
      const seekRes = await window.__IRON_BASTION__.seekReplayToTick(5);
      return {
        replayLastBarMounted: Boolean(bar),
        replayLastSeekOk: Boolean(seekRes?.ok),
      };
    })()`
  );

  const checks = {
    zeroBootReplayBarFetch: !bootState.replayBarLoadedAtBoot,
    watchHiddenWhenEmpty: bootState.watchHiddenAtBoot && bootState.importVisibleAtBoot,
    endScreenControlsAndExport:
      endState.endActive &&
      endState.endWatchVisible &&
      endState.endSaveVisible &&
      endState.endImportVisible &&
      endState.exportedBytes > 32 &&
      endState.hasLocalStorageReplay,
    vlcDeckLazyAndFits:
      vlcState.barMounted &&
      vlcState.replayBarLazyFetched &&
      vlcState.hasSvgIcons &&
      vlcState.hasDualTimecodes &&
      vlcState.seekOk &&
      vlcState.barFitsViewport,
    exitToTitleNoReload:
      exitState.noReload && exitState.barDisposed && exitState.startActive && exitState.watchLastVisible,
    importIbr2FromTitle: importState.importFromTitleOk,
    directReplayLastOnDist: directLastState.replayLastBarMounted && directLastState.replayLastSeekOk,
  };
  return {
    bootState,
    endState: { ...endState, exportedB64: undefined },
    vlcState,
    exitState,
    importState,
    directLastState,
    checks,
    allPass: Object.values(checks).every(Boolean),
  };
}

function resolveAndroidDevice() {
  const serial = detectAdbSerial();
  if (!serial) return null;
  const model = adbCmd(serial, ['shell', 'getprop', 'ro.product.model'], { allowFail: true }).trim();
  if (/tv|shield|chromecast/i.test(model)) return null;
  const pkg = process.env.ANDROID_BROWSER || 'com.brave.browser';
  const hasPkg = adbCmd(serial, ['shell', 'pm', 'path', pkg], { allowFail: true }).trim();
  if (!hasPkg) return null;
  return { serial, model, pkg };
}

async function runDesktop(port, outDir, replayBarFile) {
  const sess = await openSession(
    `http://127.0.0.1:${port}/index.html?noattract=1`,
    'prod-replay-desktop',
    VIEWPORT,
    {
      gpu: 'vulkan',
      extraFlags: ['--autoplay-policy=no-user-gesture-required'],
    }
  );
  try {
    const res = await probeTarget(sess, {
      baseUrl: `http://127.0.0.1:${port}`,
      outDir,
      prefix: 'desktop',
      replayBarFile,
    });
    const errors = (sess.errors || []).slice();
    return { ...res, errors, allPass: res.allPass && errors.length === 0 };
  } finally {
    await sess.close();
  }
}

async function runRedmi(port, outDir, replayBarFile) {
  const dev = resolveAndroidDevice();
  if (!dev) return { skipped: true, reason: 'no_adb_device' };
  wakeAndroidDisplay120Hz(dev.serial);
  const aSess = await openAndroidSession({
    serial: dev.serial,
    browser: dev.pkg,
    httpPort: port,
    query: 'noattract=1',
  });
  try {
    const res = await probeTarget(aSess, {
      baseUrl: `http://127.0.0.1:${port}`,
      outDir,
      prefix: 'redmi_brave',
      replayBarFile,
    });
    const errors = (aSess.errors || []).slice();
    return {
      serial: dev.serial,
      model: dev.model,
      browserPkg: dev.pkg,
      ...res,
      errors,
      allPass: res.allPass && errors.length === 0,
    };
  } finally {
    await aSess.close();
  }
}

async function main() {
  const outDir = readFlag(process.argv, '--out-dir', '/tmp/iron-bastion-prod-replay');
  const skipAdb = process.argv.includes('--no-adb');
  fs.mkdirSync(outDir, { recursive: true });

  console.log('[1/3] Building Rolldown production bundle (dist/)...');
  const manifest = await buildProd({ silent: false });
  const bundle = summarizeBundle(manifest);
  console.log('Bundle summary:', JSON.stringify(bundle));
  if (!bundle.replayBarLazy) throw new Error('replayBar must be a lazy dynamic chunk');

  const port = await getFreePort();
  const srv = await startStaticServerReady(port, DIST_DIR);
  try {
    console.log(`[2/3] Running Desktop Vulkan prod dist/ probe on port ${port}...`);
    const desktop = await runDesktop(port, outDir, bundle.replayBar.file);
    console.log('Desktop prod checks:', JSON.stringify(desktop.checks), 'errors:', desktop.errors.length);

    let redmi = { skipped: true, reason: '--no-adb' };
    if (!skipAdb) {
      console.log('[3/3] Running Redmi Brave 120Hz ISO HIGH prod dist/ probe...');
      redmi = await runRedmi(port, outDir, bundle.replayBar.file);
      console.log(
        'Redmi prod checks:',
        JSON.stringify(redmi.checks || redmi),
        'errors:',
        redmi.errors?.length ?? 0
      );
    }

    const report = { generatedAt: new Date().toISOString(), bundle, desktop, redmi };
    fs.writeFileSync(path.join(outDir, 'prod_replay_report.json'), `${JSON.stringify(report, null, 2)}\n`);
    const ok = desktop.allPass && (redmi.skipped || redmi.allPass);
    if (!ok) {
      console.error('Prod replay verification FAILED');
      process.exitCode = 1;
    } else {
      console.log(`ALL PROD REPLAY CHECKS PASSED -> ${outDir}`);
    }
  } finally {
    srv.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
