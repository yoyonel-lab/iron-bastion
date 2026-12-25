#!/usr/bin/env node
/**
 * Full-stack Live E2E Verification for ADR-0012 Lot 3 (Admin Dashboard — Player Replays):
 * - Spins up ephemeral Docker `php:8.3-apache` + SQLite sandbox (o2switch parity + `.htaccess`).
 * - Seeds 3 third-party player `.ibr2` replays (real 3-sector `campaign.ibr2` + `sim_version` mismatch).
 * - Proves fail-closed security: anonymous 401 on dashboard/download/browser deep-link + strict CSP.
 * - Desktop (`1600x900` Vulkan WebGL2) + continuous H.264 MP4 screencast (`desktop_admin_e2e.mp4`):
 *   form login -> Replays tab -> Watch third-party campaign replay -> Watch mismatch replay -> combined filters -> `.ibr2` download + CLI inspect.
 * - Optional `--adb` (Redmi Note 13 Pro+ 5G, `com.brave.browser` 120 Hz) + hardware `screenrecord` MP4 (`redmi_admin_e2e.mp4`):
 *   real Android Brave login via `adb reverse` -> Replays tab -> Watch third-party campaign replay (with live FPS/1% Low) -> Watch mismatch replay -> combined filters.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { LIVE_FLAG, SIM_COMPAT_VERSION, compressReplayBinary } from '../src/core/replayFormat.js';
import {
  adbCmd,
  detectAdbSerial,
  fetchBrowserWsUrl,
  openAndroidSession,
  readAndroidTelemetry,
  wakeAndroidDisplay120Hz,
} from './lib/adb_cdp.mjs';
import {
  createCdpClient,
  navigateAndWaitLoad,
  openSession,
  openWebSocket,
  sleep,
  waitCdpEvent,
  waitForGame,
  waitForPageTarget,
  waitFrames,
  waitUntil,
} from './lib/cdp.mjs';
import { waitIpv6DadSettled } from './lib/docker_apache.mjs';
import { startLocalApiSandbox } from './lib/docker_api_sandbox.mjs';
import { createCdpVideoRecorder, startAndroidScreenrecord } from './lib/screencast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWPORT = { width: 1600, height: 900, mobile: false, touch: false };

function readFlag(argv, flag, fallback) {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
}

async function evalAsync(call, expression) {
  const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res?.exceptionDetails) {
    throw new Error(`Browser exception: ${JSON.stringify(res.exceptionDetails)}`);
  }
  return res?.result?.value;
}

async function savePng(call, outDir, name) {
  fs.mkdirSync(outDir, { recursive: true });
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  const filePath = path.join(outDir, name);
  fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
  return filePath;
}

async function listPageIds(cdpPort) {
  const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
  return new Set(pages.filter((p) => p.type === 'page').map((p) => p.id));
}

async function attachToNewTab(cdpPort, urlMatch, excludeIds, { emulateViewport = true, timeoutMs = 15000 } = {}) {
  const browserWsUrl = await fetchBrowserWsUrl(cdpPort, Math.min(timeoutMs, 4000));
  const target = await waitForPageTarget(browserWsUrl, cdpPort, 'admin-watch-tab', urlMatch, timeoutMs, {
    excludeIds,
  });
  const ws = await openWebSocket(target.webSocketDebuggerUrl, Math.min(timeoutMs, 10000));
  const { call, evalJS, errors } = createCdpClient(ws);

  await call('Runtime.enable');
  await call('Page.enable');
  await call('Network.enable');
  await call('Log.enable');
  if (emulateViewport) {
    await call('Emulation.setDeviceMetricsOverride', {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }

  const closeTab = async () => {
    try {
      await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`);
    } catch {}
    try {
      ws.close();
    } catch {}
  };

  return { target, ws, call, evalJS, errors, closeTab };
}

async function buildSyntheticIbr2({
  seed,
  startLevel,
  totalTicks,
  simVersion,
  buildVersion,
  commitShort,
  finalScore,
  endFsm,
  gpuProfile,
}) {
  const sx = new Int16Array(totalTicks);
  const sy = new Int16Array(totalTicks);
  const boost = new Uint8Array(totalTicks);
  const brake = new Uint8Array(totalTicks);
  const flags = new Uint16Array(totalTicks);
  for (let i = 0; i < totalTicks; i++) {
    sx[i] = Math.round(Math.sin(i * 0.05 + seed) * 18000);
    sy[i] = Math.round(Math.cos(i * 0.04 + seed) * 12000);
    boost[i] = i % 120 < 25 ? 255 : 0;
    flags[i] = LIVE_FLAG.FIRE | (i % 75 === 0 ? LIVE_FLAG.ROLL_L : 0);
  }
  return compressReplayBinary({
    seed,
    startLevel,
    tickHz: 60,
    debrisBudgetMode: 'desktop',
    totalTicks,
    sx,
    sy,
    boost,
    brake,
    flags,
    meta: {
      simVersion,
      buildVersion,
      commitShort,
      finalScore,
      endFsm,
      gpuProfile,
      recordedAt: new Date().toISOString(),
    },
  });
}

async function uploadReplay(
  baseUrl,
  { bytes, playerToken, runId, sessionId = '', writeKey = '', deviceType, gpuProfile }
) {
  const form = new FormData();
  form.set('player_token', playerToken);
  form.set('run_id', runId);
  if (sessionId) form.set('session_id', sessionId);
  if (writeKey) form.set('write_key', writeKey);
  if (deviceType) form.set('device_type', deviceType);
  if (gpuProfile) form.set('gpu_profile', gpuProfile);
  form.set('replay', new Blob([bytes], { type: 'application/octet-stream' }), `${runId}.ibr2`);
  const res = await fetch(`${baseUrl}/api/replays.php`, {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: form,
  });
  const json = await res.json();
  assert.equal(res.status, 201, `Seed replay ${runId} failed: ${JSON.stringify(json)}`);
  return json.replay;
}

async function seedThirdPartyReplays(baseUrl) {
  const refPath = path.join(REPO_ROOT, 'replays/campaign.ibr2');
  const refBytes = new Uint8Array(fs.readFileSync(refPath));
  const refSha = crypto.createHash('sha256').update(refBytes).digest('hex');

  const sessId = 'admin_e2e_linked_sess_01';
  const writeKey = crypto.randomBytes(16).toString('hex');
  const telRes = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({
      v: 1,
      sessionId: sessId,
      writeKey,
      reason: 'victory',
      build: { appVersion: '0.5.1', gitSha: 'e2e0001' },
      hardware: { deviceType: 'desktop', gpuProfileId: 'DGPU_DESKTOP', gpuRenderer: 'Mesa RADV Vulkan' },
      config: { presetInit: 'HIGH', presetCurrent: 'HIGH' },
      perf: { scope: 'gameplay', frames: 900, fpsAvg: 60.0, fpsLow1: 58.5 },
      session: { playingSec: 254.8, runsStarted: 1, bestScore: 142500, lastOutcome: 'VICTORY' },
    }),
  });
  assert.equal(telRes.status, 204);

  const playerAToken = crypto.randomBytes(32).toString('hex');
  const playerBToken = crypto.randomBytes(32).toString('hex');
  const playerCToken = crypto.randomBytes(32).toString('hex');
  const playerAHash = crypto.createHash('sha256').update(`ib-player-v1|${playerAToken}`).digest('hex');

  const replayA = await uploadReplay(baseUrl, {
    bytes: refBytes,
    playerToken: playerAToken,
    runId: 'run_player_a_campaign',
    sessionId: sessId,
    writeKey,
    deviceType: 'desktop',
    gpuProfile: 'DGPU_DESKTOP',
  });

  const mismatchBytes = await buildSyntheticIbr2({
    seed: 0x2026b002,
    startLevel: 2,
    totalTicks: 480,
    simVersion: SIM_COMPAT_VERSION + 1,
    buildVersion: '0.4.9',
    commitShort: 'old9999',
    finalScore: 18420,
    endFsm: 'GAME_OVER',
    gpuProfile: 'TBDR_MOBILE',
  });
  const replayB = await uploadReplay(baseUrl, {
    bytes: mismatchBytes,
    playerToken: playerBToken,
    runId: 'run_player_b_mismatch',
    deviceType: 'mobile',
    gpuProfile: 'TBDR_MOBILE',
  });

  const sector3Bytes = await buildSyntheticIbr2({
    seed: 0x2026c003,
    startLevel: 3,
    totalTicks: 720,
    simVersion: SIM_COMPAT_VERSION,
    buildVersion: '0.5.1',
    commitShort: 'e2e0003',
    finalScore: 64200,
    endFsm: 'VICTORY',
    gpuProfile: 'IGPU_DESKTOP',
  });
  const replayC = await uploadReplay(baseUrl, {
    bytes: sector3Bytes,
    playerToken: playerCToken,
    runId: 'run_player_c_sector3',
    deviceType: 'desktop',
    gpuProfile: 'IGPU_DESKTOP',
  });

  // Player C soft-deletes their replay locally -> hidden from Player C, preserved for Admin with HIDDEN badge
  const softRes = await fetch(`${baseUrl}/api/replays.php`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: baseUrl,
      'X-IB-Player-Token': playerCToken,
    },
    body: `action=player_delete&id=${replayC.id}`,
  });
  assert.equal(softRes.status, 200, 'Player C soft-delete must succeed');
  const playerCList = await (
    await fetch(`${baseUrl}/api/replays.php?action=list`, { headers: { 'X-IB-Player-Token': playerCToken } })
  ).json();
  assert.equal(playerCList.total, 0, 'Soft-deleted replay must disappear from Player C list');

  return { replayA, replayB, replayC, refSha, playerAPrefix: playerAHash.slice(0, 10) };
}

async function verifyAnonymousBlocked(baseUrl, replayId, gpu) {
  const dashRes = await fetch(`${baseUrl}/api/dashboard.php`, { redirect: 'manual' });
  assert.equal(dashRes.status, 401, 'Anonymous dashboard request must return 401');
  const csp = dashRes.headers.get('content-security-policy') || '';
  assert.match(csp, /script-src 'self'/);
  assert.ok(!csp.includes('unsafe-inline'), `Strict CSP must forbid unsafe-inline: ${csp}`);

  const dlRes = await fetch(`${baseUrl}/api/replays.php?action=download&id=${replayId}`);
  assert.equal(dlRes.status, 401, 'Anonymous replay download must return 401');

  const sess = await openSession(
    `${baseUrl}/index.html?replay=cloud:${replayId}&scope=admin`,
    'anon-blocked',
    VIEWPORT,
    {
      gpu,
    }
  );
  try {
    await waitForGame(sess.evalJS);
    if (!sess.errors.some((e) => e.includes('api/replays.php'))) {
      await waitCdpEvent(sess.ws, 'Network.responseReceived', {
        predicate: (p) => Boolean(p?.response?.url?.includes('api/replays.php')),
        timeoutMs: 8000,
        label: 'anon replay 401 response',
      });
    }
    await waitFrames(sess.call, 2);
    const state = await sess.evalJS(`(() => ({
      hasBar: Boolean(document.getElementById('replay-playback-bar')),
      startVisible: Boolean(document.getElementById('start-screen')?.classList.contains('active')),
      mode: window.__IRON_BASTION__?.replayRecorder?.getStatus?.()?.mode || '',
    }))()`);
    assert.equal(state.hasBar, false, 'Anonymous admin deep-link must NOT mount replay playback bar');
    assert.equal(state.startVisible, true, 'Anonymous admin deep-link must fall back to Start Screen');
    assert.notEqual(state.mode, 'replay', 'Anonymous admin deep-link must NOT start playback');
    assert.ok(
      sess.errors.some((e) => e.includes('HTTP 401') && e.includes('api/replays.php')),
      `Expected HTTP 401 on anonymous cloud admin fetch, got: ${JSON.stringify(sess.errors)}`
    );
  } finally {
    await sess.close();
  }
}

async function loginViaDashboardForm(sess, token, recorder = null) {
  const { call, evalJS } = sess;
  const loginCheck = await evalJS(`(() => ({
    hasForm: Boolean(document.querySelector('form.login-form input[name="token"]')),
    title: document.title,
  }))()`);
  assert.equal(loginCheck.hasForm, true, 'Expected dashboard login form when unauthenticated');
  if (recorder) {
    await recorder.captureStill(call, { holdMs: 600 });
  }

  await navigateAndWaitLoad(
    sess,
    () =>
      evalAsync(
        call,
        `(() => {
      const inp = document.querySelector('form.login-form input[name="token"]');
      inp.value = ${JSON.stringify(token)};
      document.querySelector('form.login-form').submit();
    })()`
      ),
    { timeoutMs: 12000, label: 'admin login redirect' }
  );

  await waitUntil(
    evalJS,
    `document.documentElement?.dataset?.dashReady === '1' && Boolean(document.getElementById('dash-tabs'))`,
    { timeoutMs: 12000, label: 'authenticated dashboard ready' }
  );
  const authed = await evalJS(`(() => ({
    hasTabs: Boolean(document.getElementById('dash-tabs')),
    hasReplaysTable: Boolean(document.getElementById('replays-table')),
  }))()`);
  assert.equal(authed.hasTabs, true, 'Admin login must render authenticated dashboard');
  assert.equal(authed.hasReplaysTable, true, 'Authenticated dashboard must render Replays table');
}

function seedCdStatusFixture(dataDir) {
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const payload = {
    schemaVersion: 1,
    status: 'ok',
    lastTickUtc: nowIso,
    poller: {
      hostname: 'raspberrypi4',
      pythonVersion: '3.9.2',
      pollerSha256: 'a1b2c3d4e5f6',
      heartbeatIntervalSec: 600,
    },
    host: { cpuTempC: 48.2, ramUsedPct: 31.4, diskUsedPct: 42.0, load1m: 0.18 },
    lastDeploy: {
      releaseId: '20261213T001000Z',
      version: '0.14.0',
      commitSha: 'e2d46eb1234567890',
      ciRunId: '24189001',
      deployedAtUtc: nowIso,
      durationSec: 18.4,
      status: 'ok',
      smokeSummary: 'index=200, main.js=200, version=200, api=405, dash=401',
    },
    lastError: null,
    history: [
      {
        releaseId: '20261213T001000Z',
        version: '0.14.0',
        commitSha: 'e2d46eb1234567890',
        ciRunId: '24189001',
        deployedAtUtc: nowIso,
        durationSec: 18.4,
        status: 'ok',
        smokeSummary: 'index=200, main.js=200, version=200, api=405, dash=401',
      },
      {
        releaseId: '',
        version: '0.13.3',
        commitSha: 'c0b797a1234567890',
        ciRunId: '24188900',
        deployedAtUtc: '2026-12-12T22:40:00Z',
        durationSec: 6.2,
        status: 'error',
        stage: 'rsync',
        errorMessage: 'rsync timed out connecting to o2switch',
        logTail:
          'cmd: rsync -az ...\\nreturncode: 255\\n--- stderr ---\\nssh: connect to host o2switch: Operation timed out',
      },
    ],
  };
  fs.writeFileSync(path.join(dataDir, 'cd_status.json'), JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
}

async function verifyCdTabFlow(call, evalJS, { outDir, pngName, recorder = null }) {
  await evalAsync(
    call,
    `(async () => {
      await customElements.whenDefined('wa-tab-group');
      const pill = document.querySelector('[data-open-tab="cd"]');
      pill?.click();
    })()`
  );
  await waitUntil(evalJS, `document.getElementById('dash-tabs')?.active === 'cd'`, {
    timeoutMs: 8000,
    label: 'cd tab active',
  });
  await evalAsync(
    call,
    `(() => {
      const logBtn = document.querySelector('wa-tab-panel[name="cd"] [data-toggle-detail="cd-log-0"]');
      logBtn?.click();
    })()`
  );
  await waitUntil(
    evalJS,
    `Boolean(document.getElementById('cd-log-0') && !document.getElementById('cd-log-0').hidden)`,
    {
      timeoutMs: 5000,
      label: 'cd-log-0 expanded',
    }
  );
  await waitFrames(call, 2);
  const cdCheck = await evalJS(`(() => {
    const panel = document.querySelector('wa-tab-panel[name="cd"]');
    const row = document.getElementById('cd-log-0');
    const btn = document.querySelector('[data-toggle-detail="cd-log-0"]');
    return {
      activeTab: document.getElementById('dash-tabs')?.active || '',
      hasHost: Boolean(panel?.textContent?.includes('raspberrypi4')),
      hasTemp: Boolean(panel?.textContent?.includes('48.2')),
      logExpanded: row ? !row.hidden : false,
      ariaExpanded: btn?.getAttribute('aria-expanded') || '',
      ariaControls: btn?.getAttribute('aria-controls') || '',
    };
  })()`);
  assert.equal(cdCheck.activeTab, 'cd', `Expected active tab 'cd', got '${cdCheck.activeTab}'`);
  assert.equal(cdCheck.hasHost, true, 'CD tab must display RPi4 hostname');
  assert.equal(cdCheck.hasTemp, true, 'CD tab must display RPi4 CPU temp');
  assert.equal(cdCheck.logExpanded, true, 'Clicking Logs must expand cd-log-0 row');
  assert.equal(cdCheck.ariaExpanded, 'true', 'Logs button must set aria-expanded=true');
  assert.equal(cdCheck.ariaControls, 'cd-log-0', 'Logs button must declare aria-controls');
  const pngPath = await savePng(call, outDir, pngName);
  if (recorder) {
    await recorder.captureStill(call, { holdMs: 700 });
  }
  return { ...cdCheck, pngPath };
}

async function switchToReplaysTab(call, evalJS) {
  await evalAsync(
    call,
    `(async () => {
      await customElements.whenDefined('wa-tab-group');
      const tg = document.getElementById('dash-tabs');
      if (tg?.updateComplete) await tg.updateComplete;
      const tab = document.querySelector('#dash-tabs wa-tab[panel="replays"]');
      tab?.click();
    })()`
  );
  await waitUntil(evalJS, `document.getElementById('dash-tabs')?.active === 'replays'`, {
    timeoutMs: 8000,
    label: 'replays tab active',
  });
  await waitFrames(call, 2);
}

async function waitReplayPlayback(tab, { minTicks, measureFps }) {
  await waitUntil(
    tab.evalJS,
    `Boolean(document.getElementById('replay-playback-bar') && window.__IRON_BASTION__?.replayRecorder?.getStatus?.()?.mode === 'replay' && window.__IRON_BASTION__.replayRecorder.getStatus().tick >= ${minTicks})`,
    { timeoutMs: 14000, label: `replay playback >= ${minTicks} ticks` }
  );
  return evalAsync(
    tab.call,
    `(async () => {
      let fpsAvg = null;
      let fpsLow1 = null;
      if (${Boolean(measureFps)}) {
        const dts = [];
        let prev = performance.now();
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => requestAnimationFrame(r));
          const now = performance.now();
          dts.push(now - prev);
          prev = now;
        }
        const avgDt = dts.reduce((a, b) => a + b, 0) / dts.length;
        const sorted = [...dts].sort((a, b) => b - a);
        const worstCount = Math.max(1, Math.ceil(sorted.length * 0.01));
        const worstAvg = sorted.slice(0, worstCount).reduce((a, b) => a + b, 0) / worstCount;
        fpsAvg = +(1000 / Math.max(1, avgDt)).toFixed(1);
        fpsLow1 = +(1000 / Math.max(1, worstAvg)).toFixed(1);
      }
      const bar = document.getElementById('replay-playback-bar');
      const st = window.__IRON_BASTION__?.replayRecorder?.getStatus?.();
      return {
        hasBar: Boolean(bar),
        mode: st?.mode || '',
        tick: st?.tick || 0,
        totalTicks: st?.totalTicks || 0,
        level: window.__IRON_BASTION__?.state?.level || 0,
        simCompat: st?.simCompat || null,
        badgeText: bar?.textContent || '',
        fpsAvg,
        fpsLow1,
      };
    })()`
  );
}

async function openWatchTabAndVerify(
  parent,
  replayId,
  {
    expectMismatch,
    outDir,
    pngName,
    emulateViewport = true,
    minTicks = 120,
    measureFps = false,
    recorder = null,
    isAndroid = false,
  }
) {
  const beforeIds = await listPageIds(parent.cdpPort);
  const res = await parent.call('Runtime.evaluate', {
    expression: `(() => {
      const btn = document.querySelector('wa-button[data-replay-watch="${replayId}"]');
      if (!btn) return null;
      const href = btn.getAttribute('href') || '';
      const anchor = btn.shadowRoot?.querySelector('a') || btn;
      anchor.click();
      return href;
    })()`,
    returnByValue: true,
    userGesture: true,
  });
  const clicked = res?.result?.value;
  assert.equal(clicked, `../index.html?replay=cloud:${replayId}&scope=admin`);

  const tab = await attachToNewTab(parent.cdpPort, `replay=cloud:${replayId}`, beforeIds, { emulateViewport });
  try {
    if (recorder) await recorder.attach(tab.ws, tab.call);
    if (isAndroid) await wakeAndroidDisplay120Hz(tab.call);
    await waitForGame(tab.evalJS);
    const info = await waitReplayPlayback(tab, { minTicks, measureFps });
    assert.equal(info.hasBar, true, `Watch tab for ${replayId} must mount #replay-playback-bar`);
    assert.equal(info.mode, 'replay', `Watch tab for ${replayId} must be in replay mode`);
    assert.ok(info.tick >= 60, `Watch tab for ${replayId} must advance ticks (got ${info.tick})`);
    if (expectMismatch) {
      assert.equal(info.simCompat?.compatible, false, 'Mismatch replay must flag simCompat.compatible=false');
      assert.match(info.badgeText, /DESYNC POSSIBLE/, `Expected DESYNC POSSIBLE warning, got: ${info.badgeText}`);
    } else {
      assert.equal(info.simCompat?.compatible, true, 'Compatible replay must flag simCompat.compatible=true');
    }
    assert.equal(tab.errors.length, 0, `Watch tab errors for ${replayId}: ${tab.errors.join('; ')}`);
    const pngPath = await savePng(tab.call, outDir, pngName);
    if (recorder) {
      await recorder.captureStill(tab.call, { holdMs: 300 });
    }
    return { ...info, pngPath };
  } finally {
    if (recorder) await recorder.detach();
    await tab.closeTab();
  }
}

async function runDesktopAdminFlow(baseUrl, adminToken, seeded, { outDir, gpu, recordVideo }) {
  const sess = await openSession(`${baseUrl}/api/dashboard.php`, 'admin-dashboard', VIEWPORT, {
    urlMatch: 'dashboard.php',
    gpu,
  });
  const recorder = recordVideo
    ? createCdpVideoRecorder({ outPath: path.join(outDir, 'desktop_admin_e2e.mp4'), width: 1600, height: 900 })
    : null;
  try {
    await waitUntil(
      sess.evalJS,
      `document.readyState === 'complete' && Boolean(document.querySelector('form.login-form input[name="token"]') || document.getElementById('dash-tabs'))`,
      { timeoutMs: 12000, label: 'desktop dashboard initial load' }
    );
    sess.errors.length = 0;
    if (recorder) await recorder.attach(sess.ws, sess.call);

    await loginViaDashboardForm(sess, adminToken, recorder);
    await switchToReplaysTab(sess.call, sess.evalJS);

    const initialRows = await sess.evalJS(`(() => ({
      count: document.querySelectorAll('#replays-table tbody tr[data-replay-row]').length,
      hasMismatchChip: document.body.textContent.includes('SIM v${SIM_COMPAT_VERSION + 1} ⚠'),
      hasPlayerHiddenChip: Boolean(document.querySelector('#replays-table [data-player-hidden="1"]')),
      sessionsBarHidden: Boolean(document.getElementById('sessions-filter-bar')?.hidden),
    }))()`);
    assert.equal(initialRows.count, 3, `Expected 3 seeded replays (incl. soft-deleted), got ${initialRows.count}`);
    assert.equal(initialRows.hasMismatchChip, true, 'Expected SIM mismatch badge in dashboard');
    assert.equal(initialRows.hasPlayerHiddenChip, true, 'Expected HIDDEN badge for player soft-deleted replay');
    assert.equal(initialRows.sessionsBarHidden, true, 'Sessions filter bar must hide when Replays tab is active');
    const pngAdminAll = await savePng(sess.call, outDir, '01_admin_dashboard_replays.png');
    if (recorder) {
      await recorder.captureStill(sess.call, { holdMs: 800 });
    }
    console.log(`✔ Desktop Admin Replays tab rendered (3 rows + mismatch badge) -> ${pngAdminAll}`);

    const watchA = await openWatchTabAndVerify(sess, seeded.replayA.id, {
      expectMismatch: false,
      outDir,
      pngName: '03_admin_watch_third_party_replay.png',
      minTicks: 140,
      measureFps: true,
      recorder,
    });
    console.log(
      `✔ Desktop Watch third-party campaign PASS (tick=${watchA.tick}/${watchA.totalTicks}, S${watchA.level}, ${watchA.fpsAvg} FPS / 1% Low ${watchA.fpsLow1}) -> ${watchA.pngPath}`
    );

    if (recorder) {
      await recorder.attach(sess.ws, sess.call);
      await recorder.captureStill(sess.call, { holdMs: 500 });
    }

    const watchB = await openWatchTabAndVerify(sess, seeded.replayB.id, {
      expectMismatch: true,
      outDir,
      pngName: '04_admin_watch_sim_mismatch.png',
      minTicks: 110,
      recorder,
    });
    console.log(`✔ Desktop Watch sim_version mismatch PASS (${watchB.simCompat.warning}) -> ${watchB.pngPath}`);

    if (recorder) await recorder.attach(sess.ws, sess.call);
    const filteredUrl = `${baseUrl}/api/dashboard.php?tab=replays&days=30&r_sector=1&r_min_score=10000&r_gpu=DGPU_DESKTOP&r_player=${seeded.playerAPrefix}#replays`;
    await navigateAndWaitLoad(sess, () => sess.call('Page.navigate', { url: filteredUrl }), {
      timeoutMs: 12000,
      label: 'desktop filtered replays load',
    });
    await waitUntil(
      sess.evalJS,
      `document.documentElement?.dataset?.dashReady === '1' && Boolean(document.getElementById('dash-tabs'))`,
      { timeoutMs: 12000, label: 'desktop filtered replays ready' }
    );
    const filteredCheck = await sess.evalJS(`(() => ({
      activeTab: document.getElementById('dash-tabs')?.active || '',
      rowIds: [...document.querySelectorAll('#replays-table tbody tr[data-replay-row]')].map((r) => r.dataset.replayRow),
    }))()`);
    assert.equal(filteredCheck.activeTab, 'replays');
    assert.deepEqual(filteredCheck.rowIds, [seeded.replayA.id]);
    const pngFiltered = await savePng(sess.call, outDir, '02_admin_dashboard_replays_filtered.png');
    if (recorder) {
      await recorder.captureStill(sess.call, { holdMs: 800 });
    }
    console.log(`✔ Desktop Admin combined filters PASS -> ${pngFiltered}`);
    const cdDesktop = await verifyCdTabFlow(sess.call, sess.evalJS, {
      outDir,
      pngName: '02b_admin_dashboard_cd_rpi4.png',
      recorder,
    });
    console.log(`✔ Desktop Admin CD / RPi4 tab + Logs toggle PASS -> ${cdDesktop.pngPath}`);
    assert.equal(sess.errors.length, 0, `Desktop dashboard errors: ${sess.errors.join('; ')}`);

    const video = recorder ? await recorder.finish() : null;
    if (video) {
      assert.equal(video.ok, true, `Desktop screencast MP4 invalid: ${JSON.stringify(video)}`);
      console.log(
        `✔ Desktop screencast MP4 PASS (${video.width}x${video.height}, ${video.durationSec}s, ${video.frameCount} frames, ${(video.sizeBytes / 1024).toFixed(1)} KB) -> ${video.path}`
      );
    }
    return { watchA, watchB, video };
  } finally {
    await sess.close();
  }
}

async function runRedmiAdbAdminFlow(baseUrl, adminToken, seeded, { outDir, serialArg, browser, recordVideo }) {
  const serial = detectAdbSerial(serialArg || null);
  const deviceInfo = readAndroidTelemetry(serial);
  const httpPort = Number(new URL(baseUrl).port);

  // Lock landscape BEFORE starting hardware screenrecord so the MP4 stays landscape from frame 0
  try {
    adbCmd(serial, ['shell', 'wm user-rotation lock 1']);
  } catch {}
  await sleep(600); // sleep-allow: frame-yield

  const screenrec = recordVideo
    ? startAndroidScreenrecord({
        serial,
        outPath: path.join(outDir, 'redmi_admin_e2e.mp4'),
        bitRate: 8_000_000,
        maxDurationSec: 90,
        size: '1600x720',
      })
    : null;

  const sess = await openAndroidSession({
    serial,
    browser,
    httpPort,
    urlPath: '/api/dashboard.php',
    wakeDisplay: false,
  });

  try {
    await waitUntil(
      sess.evalJS,
      `document.readyState === 'complete' && Boolean(document.querySelector('form.login-form input[name="token"]') || document.getElementById('dash-tabs'))`,
      { timeoutMs: 12000, label: 'redmi dashboard initial load' }
    );
    await loginViaDashboardForm(sess, adminToken);
    await switchToReplaysTab(sess.call, sess.evalJS);

    const rowsCheck = await sess.evalJS(`(() => ({
      count: document.querySelectorAll('#replays-table tbody tr[data-replay-row]').length,
      hasMismatchChip: document.body.textContent.includes('SIM v${SIM_COMPAT_VERSION + 1} ⚠'),
      sessionsBarHidden: Boolean(document.getElementById('sessions-filter-bar')?.hidden),
    }))()`);
    assert.equal(rowsCheck.count, 3, `Redmi expected 3 replays, got ${rowsCheck.count}`);
    assert.equal(rowsCheck.hasMismatchChip, true, 'Redmi expected SIM mismatch badge');
    assert.equal(rowsCheck.sessionsBarHidden, true, 'Redmi sessions filter bar must hide on Replays tab');
    await sess.evalJS(`document.getElementById('replays-table')?.scrollIntoView({ block: 'center' })`);
    await waitFrames(sess.call, 2);
    const pngDash = await savePng(sess.call, outDir, '05_redmi_admin_dashboard_replays.png');
    await sleep(800); // sleep-allow: bench-window
    console.log(`✔ Redmi ADB (${deviceInfo.model}, ${browser}) Admin Replays tab PASS -> ${pngDash}`);

    const watchA = await openWatchTabAndVerify(sess, seeded.replayA.id, {
      expectMismatch: false,
      outDir,
      pngName: '06_redmi_admin_watch_replay.png',
      emulateViewport: false,
      minTicks: 120,
      measureFps: true,
      isAndroid: true,
    });
    console.log(
      `✔ Redmi ADB Watch third-party campaign PASS (tick=${watchA.tick}/${watchA.totalTicks}, ${watchA.fpsAvg} FPS / 1% Low ${watchA.fpsLow1}) -> ${watchA.pngPath}`
    );

    const watchB = await openWatchTabAndVerify(sess, seeded.replayB.id, {
      expectMismatch: true,
      outDir,
      pngName: '07_redmi_admin_watch_mismatch.png',
      emulateViewport: false,
      minTicks: 95,
      isAndroid: true,
    });
    console.log(`✔ Redmi ADB Watch mismatch replay PASS (${watchB.simCompat.warning}) -> ${watchB.pngPath}`);

    const filteredUrl = `http://127.0.0.1:${httpPort}/api/dashboard.php?tab=replays&days=30&r_sector=1&r_min_score=10000&r_gpu=DGPU_DESKTOP&r_player=${seeded.playerAPrefix}#replays`;
    await navigateAndWaitLoad(sess, () => sess.call('Page.navigate', { url: filteredUrl }), {
      timeoutMs: 12000,
      label: 'redmi filtered replays load',
    });
    await waitUntil(
      sess.evalJS,
      `document.documentElement?.dataset?.dashReady === '1' && Boolean(document.getElementById('dash-tabs'))`,
      { timeoutMs: 12000, label: 'redmi filtered replays ready' }
    );
    const filteredCheck = await sess.evalJS(`(() => ({
      rowIds: [...document.querySelectorAll('#replays-table tbody tr[data-replay-row]')].map((r) => r.dataset.replayRow),
    }))()`);
    assert.deepEqual(filteredCheck.rowIds, [seeded.replayA.id]);
    const cdRedmi = await verifyCdTabFlow(sess.call, sess.evalJS, {
      outDir,
      pngName: '08_redmi_admin_dashboard_cd_rpi4.png',
    });
    console.log(`✔ Redmi ADB Admin CD / RPi4 tab + Logs toggle PASS -> ${cdRedmi.pngPath}`);
    assert.equal(sess.errors.length, 0, `Redmi dashboard errors: ${sess.errors.join('; ')}`);

    await sleep(600); // sleep-allow: bench-window
    const video = screenrec ? await screenrec.stop() : null;
    if (video) {
      assert.equal(video.ok, true, `Redmi screenrecord MP4 invalid: ${JSON.stringify(video)}`);
      console.log(
        `✔ Redmi ADB hardware screenrecord MP4 PASS (${video.width}x${video.height}, ${video.durationSec}s, ${video.fps} fps, ${(video.sizeBytes / 1024).toFixed(1)} KB) -> ${video.path}`
      );
    }
    return { deviceInfo, browser, watchA, watchB, video };
  } finally {
    if (screenrec) {
      await screenrec.stop().catch(() => {});
    }
    await sess.close();
  }
}

async function verifyDownloadAndCliInspect(baseUrl, adminCookie, replayId, expectedSha) {
  const res = await fetch(`${baseUrl}/api/replays.php?action=download&id=${replayId}`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(res.status, 200, `Admin cookie download must return 200, got ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const gotSha = crypto.createHash('sha256').update(buf).digest('hex');
  assert.equal(gotSha, expectedSha, 'Downloaded .ibr2 SHA-256 must match uploaded binary');

  const tmpFile = path.join(os.tmpdir(), `iron-bastion-admin-e2e-${replayId}.ibr2`);
  fs.writeFileSync(tmpFile, buf);
  try {
    const out = execFileSync(
      'node',
      [path.join(REPO_ROOT, 'scripts/inspect_ibr2.mjs'), '--file', tmpFile, '--view', 'summary'],
      { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } }
    );
    assert.match(out, /CRC32|IBR2/i, `CLI inspect output unexpected: ${out.slice(0, 200)}`);
    return { bytes: buf.byteLength, sha256: gotSha, cliLines: out.trim().split('\n').length };
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

async function main() {
  const outDir = path.resolve(readFlag(process.argv, '--out-dir', '/tmp/iron-bastion-replay-admin-e2e'));
  const gpu = readFlag(process.argv, '--gpu', 'vulkan');
  const recordVideo = !process.argv.includes('--no-video');
  const adbEnabled = process.argv.includes('--adb');
  const adbSerial = readFlag(process.argv, '--serial', '');
  const adbBrowser = readFlag(process.argv, '--browser', process.env.ANDROID_BROWSER || 'com.brave.browser');
  fs.mkdirSync(outDir, { recursive: true });

  const sandbox = await startLocalApiSandbox({
    label: 'replay-admin-e2e',
    env: { IB_REPLAY_UPLOAD_RATE_MAX: '50' },
  });

  try {
    // Wait for Linux Docker veth IPv6 DAD so Chromium avoids transient ERR_NETWORK_CHANGED
    await waitIpv6DadSettled();

    const { baseUrl, token: adminToken, cookie: adminCookie } = sandbox;
    seedCdStatusFixture(sandbox.dataDir);
    const seeded = await seedThirdPartyReplays(baseUrl);

    await verifyAnonymousBlocked(baseUrl, seeded.replayA.id, gpu);
    console.log('✔ Anonymous access blocked (401 dashboard + 401 download + 401 browser deep-link + strict CSP)');

    const desktop = await runDesktopAdminFlow(baseUrl, adminToken, seeded, { outDir, gpu, recordVideo });
    const redmiAdb = adbEnabled
      ? await runRedmiAdbAdminFlow(baseUrl, adminToken, seeded, {
          outDir,
          serialArg: adbSerial,
          browser: adbBrowser,
          recordVideo,
        })
      : null;
    const dlInfo = await verifyDownloadAndCliInspect(baseUrl, adminCookie, seeded.replayA.id, seeded.refSha);
    console.log(`✔ Admin .ibr2 download + CLI inspect PASS (${dlInfo.bytes}B, ${dlInfo.cliLines} summary lines)`);

    const summary = {
      ok: true,
      outDir,
      desktop: {
        watchA: { tick: desktop.watchA.tick, fpsAvg: desktop.watchA.fpsAvg, fpsLow1: desktop.watchA.fpsLow1 },
        watchB: { tick: desktop.watchB.tick, warning: desktop.watchB.simCompat?.warning },
        video: desktop.video,
      },
      redmiAdb: redmiAdb
        ? {
            device: redmiAdb.deviceInfo,
            browser: redmiAdb.browser,
            watchA: {
              tick: redmiAdb.watchA.tick,
              fpsAvg: redmiAdb.watchA.fpsAvg,
              fpsLow1: redmiAdb.watchA.fpsLow1,
            },
            watchB: { tick: redmiAdb.watchB.tick, warning: redmiAdb.watchB.simCompat?.warning },
            video: redmiAdb.video,
          }
        : null,
      download: dlInfo,
      screenshots: fs
        .readdirSync(outDir)
        .filter((f) => f.endsWith('.png'))
        .sort()
        .map((f) => path.join(outDir, f)),
      videos: fs
        .readdirSync(outDir)
        .filter((f) => f.endsWith('.mp4'))
        .sort()
        .map((f) => path.join(outDir, f)),
    };
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    sandbox.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
