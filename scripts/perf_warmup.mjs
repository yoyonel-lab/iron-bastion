#!/usr/bin/env node
/**
 * Reproducible Stage Warm-Up Probe (Phase 1 · #260).
 * Measures TTVC, TTSS (60 Hz & 120 Hz budgets), Δprograms, [0..5s] vs steady-state p50/p95/p99,
 * hitch counts, Top-5 subsystem contributors, warm cache hit-rate, and SSOT disk/VRAM inventory.
 *
 * Usage:
 *   node ./scripts/perf_warmup.mjs [options]
 *   node ./scripts/perf_warmup.mjs --adb [options]
 *   node ./scripts/perf_warmup.mjs --inventory-only --out-dir /tmp/test-warmup-inv
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  getFreePort,
  openSession,
  waitForGame,
  waitFrames,
  waitProcessExit,
  waitServerReady,
  waitUntil,
} from './lib/cdp.mjs';
import { detectAdbSerial, MUTE_HAPTICS_JS, openAndroidSession, readAndroidTelemetry } from './lib/adb_cdp.mjs';
import {
  DEFAULT_WARMUP_BUDGETS,
  computeWarmupMetrics,
  formatWarmupMarkdownReport,
} from './lib/warmup_metrics.mjs';
import { buildStageResourceInventory, formatInventoryMarkdown } from './lib/warmup_inventory.mjs';
import { runWarmupE2eDemo } from './lib/warmup_e2e_demo.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP_VIEWPORT = Object.freeze({ width: 1920, height: 1080, mobile: false, touch: false });
const SETTINGS_STORAGE_KEY = 'iron_bastion_v6_settings';
const SERVE_CACHE_WARM = 'public, max-age=3600';
const SERVE_CACHE_COLD = 'no-store, no-cache, must-revalidate';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) opts[key] = true;
    else {
      opts[key] = next;
      i++;
    }
  }
  return opts;
}

function parseCsv(raw, fallback) {
  if (!raw || typeof raw !== 'string') return [...fallback];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function readGitMetadata() {
  try {
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    const branch = execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim() || null;
    const dirtyFiles = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.trim().length > 0).length;
    return { commit, branch, dirtyFiles };
  } catch {
    return { commit: null, branch: null, dirtyFiles: null };
  }
}

async function startServerWithCache(port, cacheControl) {
  const proc = spawn('bash', [path.join(REPO_ROOT, 'scripts/serve.sh'), '127.0.0.1', String(port), REPO_ROOT], {
    cwd: REPO_ROOT,
    env: { ...process.env, SERVE_CACHE_CONTROL: cacheControl },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  activeHandles.srv = proc;
  try {
    await waitServerReady({
      proc,
      readyPattern: /^READY\s+http:\/\//m,
      label: `serve.sh:${port}`,
      timeoutMs: 10000,
    });
    // Drain stdout/stderr continuously so Python SimpleHTTPRequestHandler never deadlocks on Linux 64 KB pipe buffer.
    proc.stdout?.resume();
    proc.stderr?.resume();
    return proc;
  } catch (err) {
    if (activeHandles.srv === proc) activeHandles.srv = null;
    try {
      proc.kill();
    } catch {}
    await waitProcessExit(proc, { timeoutMs: 1000, forceSignal: 'SIGKILL' });
    throw err;
  }
}

async function stopServer(proc) {
  if (!proc) return;
  try {
    proc.kill('SIGTERM');
  } catch {}
  await waitProcessExit(proc, { timeoutMs: 2000, forceSignal: 'SIGKILL' });
}

function makeEvalAsync(sess) {
  return async (expression) => {
    const res = await sess.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(
        `Warm-up evalJS error: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`
      );
    }
    return res?.result?.value;
  };
}

function buildPresetStorageScript(preset) {
  return `(() => {
    try {
      const k = ${JSON.stringify(SETTINGS_STORAGE_KEY)};
      const prev = JSON.parse(localStorage.getItem(k) || '{}') || {};
      prev.preset = ${JSON.stringify(preset)};
      localStorage.setItem(k, JSON.stringify(prev));
    } catch {}
  })()`;
}

async function readWarmCacheHitRate(evalAsync) {
  return evalAsync(`(() => {
    try {
      const entries = performance.getEntriesByType('resource')
        .filter((e) => e.name && e.name.startsWith('http://127.0.0.1'));
      if (!entries.length) return null;
      const hits = entries.filter((e) => e.transferSize === 0 && e.decodedBodySize > 0).length;
      return Number((hits / entries.length).toFixed(4));
    } catch { return null; }
  })()`);
}

function buildSamplerScript({ minFrames, minMs }) {
  return `new Promise((resolve) => {
    const g = window.__IRON_BASTION__;
    const frames = [];
    let t0 = null;
    let last = 0;
    let frameIdx = 0;

    function evalBlockers(level, preset, snap) {
      const blockers = [];
      const readiness = snap?.readiness || null;
      const photo = readiness?.photo;
      if (!photo || photo.activeSector !== level || photo.ready !== true) blockers.push('photo');

      const ao = g.getAoStats?.()?.sectorSwap;
      if (
        !ao ||
        ao.activeSector !== level ||
        ao.residentOk !== true ||
        ao.inFlight !== 0 ||
        ao.pendingUploads !== 0 ||
        ao.blendingCount !== 0
      ) {
        blockers.push('bakedAo');
      }

      const sh = g.getStaticShadowStats?.();
      const ws = sh?.waterSoftShadow;
      const wsSectorOk = ws?.activeSector === level && ws?.ready === true;
      if (ws?.enabled && !wsSectorOk) blockers.push('waterSoftShadow');

      const gi = g.getGiStats?.();
      const giLvl = gi?.activeLevel ?? gi?.level;
      if ((g.settings?.giMode ?? 0) !== 0 && !(gi?.loaded === true && giLvl === level)) blockers.push('gi');

      if (!readiness || readiness.pmremBiome !== level) blockers.push('pmrem');

      if (sh?.enabled && !(sh?.activeLevel === level && sh?.bakesTotal > 0)) blockers.push('staticShadows');

      const wr = g.getWaterReflectionStats?.();
      if (wr?.planarActive && readiness?.waterReflRenderedSector !== level) blockers.push('waterRefl');

      if (level === 3) {
        const lazyOk =
          readiness?.lazy_parallax === true && (preset === 'MOBILE' || readiness?.lazy_wildlife === true);
        if (!lazyOk) blockers.push('lazyS3');
      }
      return blockers;
    }

    function step(now) {
      if (t0 === null) t0 = now;
      const dtMs = frameIdx === 0 ? 0 : now - last;
      last = now;
      const tMs = Math.max(0, now - t0);
      if (g?.state) {
        g.state.invulnTimer = 1e9;
        g.state.shield = 100;
        g.state.ended = false;
      }
      const ls = g.getLoopStats?.() || {};
      const gpu = g.postfx?.gpuTimesMs || {};
      const info = g.renderer?.info;
      const level = g.state?.level || 1;
      const preset = g.settings?.preset || 'HIGH';
      const snap = g.getWarmupTelemetry?.() || window.__WARMUP_TELEMETRY__?.getSnapshot?.() || null;
      const blockers = evalBlockers(level, preset, snap);
      frames.push({
        f: frameIdx,
        tMs: Number(tMs.toFixed(2)),
        dtMs: Number(dtMs.toFixed(2)),
        simMs: Number.isFinite(ls.lastSimCpuMs) ? Number(ls.lastSimCpuMs.toFixed(2)) : null,
        prepMs: Number.isFinite(ls.lastPrepCpuMs) ? Number(ls.lastPrepCpuMs.toFixed(2)) : null,
        subMs: Number.isFinite(ls.lastSubCpuMs) ? Number(ls.lastSubCpuMs.toFixed(2)) : null,
        gpuSceneMs: Number.isFinite(gpu.scene) ? Number(gpu.scene.toFixed(2)) : null,
        programs: info?.programs ? info.programs.length : null,
        dc: info?.render?.calls ?? null,
        tris: info?.render?.triangles ?? null,
        visualComplete: blockers.length === 0,
        blockers,
      });
      frameIdx += 1;
      if (frameIdx >= ${minFrames} && tMs >= ${minMs}) {
        const finalSnap = g.getWarmupTelemetry?.() || window.__WARMUP_TELEMETRY__?.getSnapshot?.() || null;
        const events = Array.isArray(finalSnap?.events) ? finalSnap.events : [];
        const normEvents = events.map((ev) => ({
          subsystem: ev.subsystem,
          name: ev.name,
          startMs: Number.isFinite(ev.startMs) ? Number((ev.startMs - t0).toFixed(2)) : 0,
          endMs: Number.isFinite(ev.endMs) ? Number((ev.endMs - t0).toFixed(2)) : 0,
          durMs: Number.isFinite(ev.durMs) ? Number(ev.durMs.toFixed(2)) : 0,
          meta: ev.meta ?? null,
        }));
        resolve({
          frames,
          events: normEvents,
          readiness: finalSnap?.readiness ?? null,
          telemetryPresent: Boolean(finalSnap),
        });
        return;
      }
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  })`;
}

async function openTargetSession({ isAdb, serial, browser, url }) {
  const sess = isAdb
    ? await (() => {
        const parsed = new URL(url);
        return openAndroidSession({
          serial,
          browser,
          httpPort: Number(parsed.port),
          urlPath: `${parsed.pathname}${parsed.search}${parsed.hash}`,
          wakeDisplay: true,
        });
      })()
    : await openSession(url, 'WARMUP_DESKTOP', DESKTOP_VIEWPORT, {
        gpu: 'vulkan',
        fullscreen: true,
        extraFlags: ['--autoplay-policy=no-user-gesture-required'],
      });
  if (shuttingDown) {
    await sess.close().catch(() => {});
    throw new Error('Aborted during session open');
  }
  return sess;
}

async function prepareCacheAndNavigate(sess, evalAsync, url, preset, cacheMode, isAdb) {
  await sess.call('Page.enable').catch(() => {});
  await sess
    .call('Page.addScriptToEvaluateOnNewDocument', {
      source: 'try { performance.setResourceTimingBufferSize?.(8192); } catch {}',
    })
    .catch(() => {});
  await sess.call('Network.enable');
  await sess
    .call('Network.setBlockedURLs', { urls: ['*fonts.googleapis.com*', '*fonts.gstatic.com*'] })
    .catch(() => {});
  if (cacheMode === 'cold') {
    await sess.call('Network.clearBrowserCache');
    await sess.call('Network.setCacheDisabled', { cacheDisabled: true });
  } else {
    await sess.call('Network.setCacheDisabled', { cacheDisabled: false });
  }
  await evalAsync(buildPresetStorageScript(preset));
  if (isAdb) await evalAsync(MUTE_HAPTICS_JS).catch(() => {});

  const loadFullDocument = async (label) => {
    await evalAsync(`(() => {
      window.__WARMUP_OLD_PAGE__ = true;
      const g = window.__IRON_BASTION__;
      try { g?.renderer?.forceContextLoss?.(); } catch {}
      try { g?.renderer?.dispose?.(); } catch {}
    })()`).catch(() => {});
    await sess.call('Page.navigate', { url: 'about:blank' });
    await waitUntil(sess.evalJS, 'location.href === "about:blank"', {
      timeoutMs: 10000,
      label: `${label}-blank`,
    });
    await sess.call('Page.navigate', { url });
    try {
      await waitUntil(
        sess.evalJS,
        '!window.__WARMUP_OLD_PAGE__ && Boolean(window.__IRON_BASTION__?.renderer?.info)',
        { timeoutMs: 30000, label }
      );
    } catch (err) {
      const diag = await evalAsync(
        '({ href: location.href, ready: document.readyState, boot: window.__BOOT_METRICS__ || null, hasIb: Boolean(window.__IRON_BASTION__) })'
      ).catch(() => null);
      console.error('[WARMUP] nav diag:', url, JSON.stringify(diag), 'errors:', sess.errors?.slice(-5));
      throw err;
    }
    await waitForGame(sess.evalJS, 30000);
  };

  if (cacheMode === 'warm') {
    // Prime browser HTTP cache once before the measured reload
    await loadFullDocument('warm-prime');
    await waitFrames(sess.call, 20);
  }
  await loadFullDocument(`nav-${cacheMode}`);
  if (isAdb) await evalAsync(MUTE_HAPTICS_JS).catch(() => {});
  const warmCacheHitRate = cacheMode === 'warm' ? await readWarmCacheHitRate(evalAsync) : null;
  return warmCacheHitRate;
}

async function captureScenario({
  evalAsync,
  scenarioId,
  preset,
  cacheMode,
  warmCacheHitRate,
  triggerJs,
  metricOpts,
  samplingOpts,
}) {
  if (triggerJs) await evalAsync(triggerJs);
  const raw = await evalAsync(buildSamplerScript(samplingOpts));
  const metrics = computeWarmupMetrics(raw.frames, raw.events, {
    ...metricOpts,
    readinessHold: raw.readiness?.stageHold ?? null,
  });
  const lastBlockerFrame = [...raw.frames].reverse().find((fr) => fr.blockers?.length > 0);
  const lastBlockers = lastBlockerFrame ? lastBlockerFrame.blockers.join(',') : 'none';
  const sh = metrics.stageHold;
  console.log(
    `[WARMUP] [${preset}/${cacheMode}] ${scenarioId}: TTVC=${metrics.ttvc.reached ? `${metrics.ttvc.tMs}ms` : `N/R(${metrics.ttvc.blockersAtEnd.join(',')})`} TTSS=${metrics.ttss.reached ? `${metrics.ttss.tMs}ms` : `N/R(${metrics.ttss.reason})`} Δprog=${metrics.programs.deltaPostF0} max=${metrics.ramp0to5s.maxFrameMs ?? '-'}ms rampP95=${metrics.ramp0to5s.p95FrameMs ?? '-'}ms steadyP95=${metrics.steady.p95FrameMs ?? '-'}ms hold=${sh?.stagingHoldMs ?? 0}ms(${sh?.stagingHoldReason ?? 'none'}) postMax=${sh?.postHoldMaxFrameMs ?? '-'}ms lastBlk=${lastBlockers}`
  );
  return {
    preset,
    cacheMode,
    scenarioId,
    warmCacheHitRate,
    telemetryPresent: raw.telemetryPresent,
    lastBlockers,
    metrics,
  };
}

function launchMissionJs(startLevel) {
  return `(() => {
    const g = window.__IRON_BASTION__;
    const btn = document.getElementById('btn-play');
    if (${startLevel} === 1 && btn) btn.click();
    else if (g?.startMission) g.startMission({ startLevel: ${startLevel} });
    else btn?.click();
  })()`;
}

const activeHandles = { sess: null, srv: null, opening: null };
let shuttingDown = false;
const CLEANUP_TIMEOUT_MS = 6000;

function raceTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function teardownCurrentHandles() {
  const { opening } = activeHandles;
  activeHandles.opening = null;
  if (opening) {
    await raceTimeout(
      opening
        .then((opened) => {
          if (opened && !activeHandles.sess) activeHandles.sess = opened;
        })
        .catch(() => {}),
      CLEANUP_TIMEOUT_MS
    );
  }
  const { sess, srv } = activeHandles;
  activeHandles.sess = null;
  activeHandles.srv = null;
  const tasks = [];
  if (sess)
    tasks.push(
      Promise.resolve()
        .then(() => sess.close())
        .catch(() => {})
    );
  if (srv) tasks.push(stopServer(srv).catch(() => {}));
  if (tasks.length) await raceTimeout(Promise.allSettled(tasks), CLEANUP_TIMEOUT_MS);
}

async function cleanupActiveHandles() {
  shuttingDown = true;
  await teardownCurrentHandles();
}

function installSignalHandlers() {
  const onSignal = (code) => {
    if (shuttingDown) return;
    shuttingDown = true;
    cleanupActiveHandles().finally(() => process.exit(code));
  };
  const onSigint = () => onSignal(130);
  const onSigterm = () => onSignal(143);
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  return () => {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  };
}

async function runPresetCache({
  isAdb,
  serial,
  browser,
  port,
  preset,
  cacheMode,
  modes,
  samplingOpts,
  metricOpts,
  results,
}) {
  const baseUrl = `http://127.0.0.1:${port}/index.html?warmupProbe=1&noattract=1`;
  await startServerWithCache(port, cacheMode === 'warm' ? SERVE_CACHE_WARM : SERVE_CACHE_COLD);
  let envMeta = { glRenderer: 'unknown', viewport: 'unknown' };
  const readEnvMeta = async (ev) =>
    ev(`(() => {
      const g = window.__IRON_BASTION__;
      const gl = g?.renderer?.getContext?.();
      const dbg = gl?.getExtension?.('WEBGL_debug_renderer_info');
      return {
        glRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl?.getParameter?.(gl.RENDERER) || 'unknown',
        viewport: window.innerWidth + 'x' + window.innerHeight,
      };
    })()`).catch(() => envMeta);
  try {
    if (shuttingDown) return envMeta;
    const openPromise = openTargetSession({ isAdb, serial, browser, url: baseUrl });
    activeHandles.opening = openPromise;
    const sess = await openPromise;
    activeHandles.opening = null;
    activeHandles.sess = sess;
    if (shuttingDown) {
      await sess.close().catch(() => {});
      throw new Error('Aborted during session open');
    }
    const evalAsync = makeEvalAsync(sess);

    if (modes.includes('campaign')) {
      const hitRate = await prepareCacheAndNavigate(sess, evalAsync, baseUrl, preset, cacheMode, isAdb);
      envMeta = await readEnvMeta(evalAsync);
      results.push(
        await captureScenario({
          evalAsync,
          scenarioId: 'campaign_S1',
          preset,
          cacheMode,
          warmCacheHitRate: hitRate,
          triggerJs: launchMissionJs(1),
          metricOpts,
          samplingOpts,
        })
      );
      await waitUntil(sess.evalJS, 'window.__IRON_BASTION__?.getFsmState?.() !== "TITLE"', {
        timeoutMs: 15000,
        label: 'campaign S1 active',
      });
      results.push(
        await captureScenario({
          evalAsync,
          scenarioId: 'campaign_S2',
          preset,
          cacheMode,
          warmCacheHitRate: hitRate,
          triggerJs: `(() => { window.__WARMUP_TELEMETRY__?.reset?.({ keepReadiness: true }); window.__IRON_BASTION__?.enterLevel2?.(); })()`,
          metricOpts,
          samplingOpts,
        })
      );
      results.push(
        await captureScenario({
          evalAsync,
          scenarioId: 'campaign_S3',
          preset,
          cacheMode,
          warmCacheHitRate: hitRate,
          triggerJs: `(() => { window.__WARMUP_TELEMETRY__?.reset?.({ keepReadiness: true }); window.__IRON_BASTION__?.enterLevel3?.(); })()`,
          metricOpts,
          samplingOpts,
        })
      );
    }

    if (modes.includes('direct')) {
      for (const lvl of [1, 2, 3]) {
        const directUrl = `${baseUrl}#level${lvl}`;
        const hitRate = await prepareCacheAndNavigate(sess, evalAsync, directUrl, preset, cacheMode, isAdb);
        if (envMeta.glRenderer === 'unknown') envMeta = await readEnvMeta(evalAsync);
        results.push(
          await captureScenario({
            evalAsync,
            scenarioId: `direct_level${lvl}`,
            preset,
            cacheMode,
            warmCacheHitRate: hitRate,
            triggerJs: launchMissionJs(lvl),
            metricOpts,
            samplingOpts,
          })
        );
        if (lvl === 3) {
          results.push(
            await captureScenario({
              evalAsync,
              scenarioId: 'direct_retry_S3',
              preset,
              cacheMode,
              warmCacheHitRate: hitRate,
              triggerJs: `(() => { window.__WARMUP_TELEMETRY__?.reset?.({ keepReadiness: true }); window.__IRON_BASTION__?.retrySector?.(); })()`,
              metricOpts,
              samplingOpts,
            })
          );
        }
      }
      // Fresh boot on S1/Title before seeking .ibr2 straight into S3
      const seekHitRate = await prepareCacheAndNavigate(sess, evalAsync, baseUrl, preset, cacheMode, isAdb);
      results.push(
        await captureScenario({
          evalAsync,
          scenarioId: 'direct_replay_seek_S3',
          preset,
          cacheMode,
          warmCacheHitRate: seekHitRate,
          triggerJs: `(async () => {
            window.__WARMUP_TELEMETRY__?.reset?.({ keepReadiness: true });
            const g = window.__IRON_BASTION__;
            const cuts = g?.getBenchmarkReplayCuts?.() || [];
            const cut = cuts.find((c) => c.id === '5_sector3_amazon') || cuts[cuts.length - 1];
            if (cut && g?.playReplayCut) {
              await g.playReplayCut(cut.replayUrl, { startTick: cut.startTick, endTick: cut.endTick, loop: true });
            }
          })()`,
          metricOpts,
          samplingOpts,
        })
      );
    }

    return envMeta;
  } finally {
    await teardownCurrentHandles();
  }
}

function parseNonNegNumber(raw, fallback, flagName) {
  if (raw === undefined) return fallback;
  if (typeof raw === 'boolean' || String(raw).trim() === '') {
    throw new Error(`Invalid CLI flag --${flagName}=${String(raw)} (expected finite number >= 0)`);
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error(`Invalid CLI flag --${flagName}=${String(raw)} (expected finite number >= 0)`);
  }
  return val;
}

export function parseRunConfig(opts) {
  const isAdb = Boolean(opts.adb);
  const steadyStartMs = parseNonNegNumber(opts['steady-start-ms'], 10000, 'steady-start-ms');
  const steadyEndMs = parseNonNegNumber(opts['steady-end-ms'], 15000, 'steady-end-ms');
  if (steadyStartMs > steadyEndMs) {
    throw new Error(`Invalid CLI window: --steady-start-ms (${steadyStartMs}) > --steady-end-ms (${steadyEndMs})`);
  }
  return {
    isAdb,
    browser: String(opts.browser || process.env.ANDROID_BROWSER || 'com.brave.browser'),
    presets: parseCsv(opts.presets, isAdb ? ['MOBILE', 'PERFORMANCE'] : ['HIGH', 'ULTRA']),
    caches: parseCsv(opts.caches, ['cold', 'warm']),
    modes: parseCsv(opts.modes, ['campaign', 'direct']),
    minFrames: Math.floor(parseNonNegNumber(opts['min-frames'], 600, 'min-frames')),
    minMs: parseNonNegNumber(opts['min-ms'], 15500, 'min-ms'),
    steadyStartMs,
    steadyEndMs,
    outDir: path.resolve(
      opts['out-dir'] || (isAdb ? '/tmp/iron-bastion-warmup-adb' : '/tmp/iron-bastion-warmup-desktop')
    ),
    refreshHz: isAdb ? 120 : 60,
    budgetMs: isAdb ? DEFAULT_WARMUP_BUDGETS.hz120 : DEFAULT_WARMUP_BUDGETS.hz60,
  };
}

async function runAllPresetCaches(cfg, serial, runs) {
  let envMeta = {
    glRenderer: 'unknown',
    viewport: cfg.isAdb ? 'device' : `${DESKTOP_VIEWPORT.width}x${DESKTOP_VIEWPORT.height}`,
  };
  const uninstallSignals = installSignalHandlers();
  try {
    for (const preset of cfg.presets) {
      if (shuttingDown) break;
      for (const cacheMode of cfg.caches) {
        if (shuttingDown) break;
        const port = await getFreePort();
        const probed = await runPresetCache({
          isAdb: cfg.isAdb,
          serial,
          browser: cfg.browser,
          port,
          preset,
          cacheMode,
          modes: cfg.modes,
          samplingOpts: { minFrames: cfg.minFrames, minMs: cfg.minMs },
          metricOpts: {
            budgetMs: cfg.budgetMs,
            refreshHz: cfg.refreshHz,
            steadyStartMs: cfg.steadyStartMs,
            steadyEndMs: cfg.steadyEndMs,
          },
          results: runs,
        });
        if (probed?.glRenderer && probed.glRenderer !== 'unknown') envMeta = probed;
      }
    }
  } finally {
    uninstallSignals();
    await cleanupActiveHandles();
  }
  return envMeta;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cfg = parseRunConfig(opts);
  fs.mkdirSync(cfg.outDir, { recursive: true });
  const inventory = buildStageResourceInventory(REPO_ROOT);

  if (opts['inventory-only']) {
    const jsonPath = path.join(cfg.outDir, 'warmup_inventory.json');
    const mdPath = path.join(cfg.outDir, 'warmup_inventory.md');
    fs.writeFileSync(jsonPath, JSON.stringify(inventory, null, 2));
    fs.writeFileSync(mdPath, formatInventoryMarkdown(inventory));
    console.log(`[WARMUP] Inventory written (${inventory.itemCount} items): ${jsonPath}, ${mdPath}`);
    return;
  }

  if (opts['e2e-demo']) {
    const defaultPreset = cfg.isAdb ? 'MOBILE' : 'HIGH';
    const preset = String(
      (typeof opts.preset === 'string' && opts.preset.trim()) ||
        parseCsv(opts.presets, [defaultPreset])[0] ||
        defaultPreset
    );
    const serial = cfg.isAdb ? detectAdbSerial(opts.serial) : null;
    const res = await runWarmupE2eDemo({
      isAdb: cfg.isAdb,
      serial,
      browser: cfg.browser,
      outDir: cfg.outDir,
      preset,
    });
    process.exitCode = res?.ok ? 0 : 1;
    return;
  }

  const serial = cfg.isAdb ? detectAdbSerial(opts.serial) : null;
  const device = cfg.isAdb
    ? readAndroidTelemetry(serial)
    : { platform: 'desktop-vulkan', model: os.hostname(), arch: os.arch() };
  const git = readGitMetadata();
  const runs = [];
  const envMeta = await runAllPresetCaches(cfg, serial, runs);

  const report = {
    schemaVersion: '1.0.0',
    mode: cfg.isAdb ? 'android-adb' : 'desktop-vulkan',
    timestampUtc: new Date().toISOString(),
    git,
    device,
    environment: {
      ...envMeta,
      refreshHz: cfg.refreshHz,
      budgetMs: cfg.budgetMs,
      presets: cfg.presets,
      caches: cfg.caches,
      modes: cfg.modes,
      minFrames: cfg.minFrames,
      minMs: cfg.minMs,
    },
    runs,
    inventory,
  };

  const jsonPath = path.join(cfg.outDir, 'warmup_report.json');
  const mdPath = path.join(cfg.outDir, 'warmup_report.md');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(mdPath, formatWarmupMarkdownReport(report));
  console.log(`[WARMUP] Report written: ${jsonPath}`);
  console.log(`[WARMUP] Markdown written: ${mdPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exit(1);
  });
}
