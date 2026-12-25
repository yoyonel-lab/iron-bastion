#!/usr/bin/env node
/**
 * Live WebGL2 E2E verification for ADR-0012 Lot 2 (Client Auto-Upload + My Replays):
 * - Spins up the real Apache/PHP 8.3 + SQLite Docker API sandbox (same-origin) AND static `./scripts/serve.sh` offline check.
 * - Desktop Vulkan 1600x900:
 *   1. Start Screen with `MY REPLAYS` + `IMPORT .IBR2` (0 errors)
 *   2. Real gameplay run -> VICTORY -> non-blocking auto-upload HTTP 201 + live main-thread A/B ms measurement
 *   3. End Screen with `CLOUD SYNCED` pill + `MY REPLAYS`
 *   4. My Replays modal across all 3 HUD transparency modes (`GLASS`, `MINIMAL`, `SOLID`) with compatible + simVersion-mismatch badges
 *   5. Escape unwind hierarchy (`my-replays-modal` closes without dismissing `#end-screen`)
 *   6. 1-click cloud replay playback via `replayController.loadCloudReplay` + `#replay-playback-bar`
 *   7. Deep-link `?replay=cloud:<mismatchId>` showing amber `SIM v2 != v1 — DESYNC POSSIBLE` warning banner
 * - Mobile landscape 800x360 (touch mode):
 *   8. Start Screen, My Replays modal (zero overflow/clipping), and 1-click cloud playback
 * - Static `./scripts/serve.sh` offline tolerance:
 *   9. Verifies graceful offline/queued state when `/api/replays.php` is absent.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  LAST_REPLAY_STORAGE_KEY,
  LIVE_FLAG,
  SIM_COMPAT_VERSION,
  compressReplayBinary,
} from '../src/core/replayFormat.js';
import { MIN_INTERRUPTED_UPLOAD_TICKS, REPLAY_OUTBOX_STORAGE_KEY } from '../src/app/replayCloud.js';
import {
  getFreePort,
  navigateAndWaitLoad,
  openSession,
  startStaticServerReady,
  waitForGame,
  waitFrames,
  waitUntil,
} from './lib/cdp.mjs';
import { detectAdbSerial, openAndroidSession, readAndroidTelemetry } from './lib/adb_cdp.mjs';
import { waitIpv6DadSettled } from './lib/docker_apache.mjs';
import { startLocalApiSandbox } from './lib/docker_api_sandbox.mjs';
import { retryWithWakeup } from './lib/obs_ws.mjs';

function readFlag(argv, flag, fallback) {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
}

async function evalAsync(sess, expression) {
  const res = await sess.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res?.exceptionDetails) {
    throw new Error(`Browser exception: ${JSON.stringify(res.exceptionDetails)}`);
  }
  return res?.result?.value;
}

async function savePng(sess, outDir, name) {
  const shot = await sess.call('Page.captureScreenshot', { format: 'png' });
  const filePath = path.join(outDir, name);
  fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
  return filePath;
}

async function makePreexistingLocalReplayBase64() {
  const ticks = 120;
  const rec = {
    seed: 0x13572468,
    startLevel: 1,
    tickHz: 60,
    debrisBudgetMode: 'desktop',
    totalTicks: ticks,
    sx: new Int16Array(ticks),
    sy: new Int16Array(ticks),
    boost: new Uint8Array(ticks),
    brake: new Uint8Array(ticks),
    flags: new Uint16Array(ticks).fill(LIVE_FLAG.FIRE),
    meta: {
      simVersion: SIM_COMPAT_VERSION,
      buildVersion: '0.5.0',
      commitShort: 'local01',
      finalScore: 500,
      endFsm: 'PLAYING',
      gpuProfile: 'DESKTOP_HIGH',
      recordedAt: '2026-12-03T11:30:00.000Z',
    },
  };
  const gz = await compressReplayBinary(rec);
  return Buffer.from(gz).toString('base64');
}

async function runPreexistingLocalConsistencyFlow(baseUrl, outDir, gpu) {
  const vp = { width: 1600, height: 900, mobile: false, touch: false };
  const localB64 = await makePreexistingLocalReplayBase64();
  const sess = await openSession(
    `${baseUrl}/index.html?replayCloud=1&noattract=1`,
    'desktop-local-consistency',
    vp,
    {
      gpu,
    }
  );
  try {
    await waitForGame(sess.evalJS);
    await sess.evalJS(`(() => {
      localStorage.setItem(${JSON.stringify(LAST_REPLAY_STORAGE_KEY)}, ${JSON.stringify(localB64)});
    })()`);
    await navigateAndWaitLoad(sess, () => sess.call('Page.reload', { ignoreCache: true }));
    await waitForGame(sess.evalJS);
    await waitFrames(sess.call, 2);

    const watchVisible = await sess.evalJS(
      `!document.getElementById('btn-watch-last-replay')?.classList.contains('is-hidden')`
    );
    await sess.evalJS(`document.getElementById('btn-my-replays').click()`);
    await waitUntil(
      sess.evalJS,
      `(document.getElementById('my-replays-status-chip')?.textContent || '') === 'CLOUD · 1 / 20'`,
      { timeoutMs: 6000, label: 'local replay auto-synced' }
    );
    const check = await evalAsync(
      sess,
      `(() => {
      const rows = [...document.querySelectorAll('#my-replays-list .my-rep-row')];
      const badgeEl = document.getElementById('my-replays-badge');
      return {
        watchVisible: ${Boolean(watchVisible)},
        rowCount: rows.length,
        status: document.getElementById('my-replays-status-chip')?.textContent || '',
        hasLocalChip: Boolean(document.querySelector('#my-replays-list .my-rep-local-chip')),
        hasSyncBtn: Boolean(document.querySelector('#my-replays-list .my-rep-sync-btn')),
        hasRetryBtn: Boolean(document.getElementById('btn-my-replays-sync')),
        hasDelBtn: Boolean(document.querySelector('#my-replays-list .my-rep-del-btn')),
        badgeVisible: Boolean(badgeEl && !badgeEl.classList.contains('is-hidden')),
        badgeText: badgeEl?.textContent || '',
      };
    })()`
    );
    assert.equal(check.watchVisible, true, 'WATCH LAST REPLAY must be visible when local replay exists');
    assert.equal(check.rowCount, 1, 'MY REPLAYS must transparently auto-sync & deduplicate local replay');
    assert.equal(check.status, 'CLOUD · 1 / 20', 'Local replay must auto-sync silently with zero manual click');
    assert.equal(check.hasLocalChip, false, 'LOCAL chip must clear automatically after transparent sync');
    assert.equal(check.hasSyncBtn, false, 'Manual row Sync button must NOT exist');
    assert.equal(check.hasRetryBtn, false, 'Manual RETRY SYNC button must NOT exist');
    assert.equal(check.hasDelBtn, true, 'Row must expose player Delete button');
    assert.equal(check.badgeVisible, true, '#my-replays-badge must be visible after transparent auto-sync');
    assert.equal(check.badgeText, '1', '#my-replays-badge must show synced count');
    await savePng(sess, outDir, '00_desktop_local_replay_in_modal.png');

    // Verify keyboard shortcuts (Digit2) do NOT start a mission behind the open modal
    await sess.call('Input.dispatchKeyEvent', { type: 'keyDown', key: '2', code: 'Digit2' });
    await sess.call('Input.dispatchKeyEvent', { type: 'keyUp', key: '2', code: 'Digit2' });
    await waitFrames(sess.call, 3);
    const keyGuard = await sess.evalJS(`(() => ({
      fsm: window.__IRON_BASTION__.state.fsm.current,
      modalOpen: document.getElementById('my-replays-modal')?.classList.contains('active'),
    }))()`);
    assert.equal(keyGuard.fsm, 'TITLE', 'Digit2 behind My Replays modal must NOT launch a mission');
    assert.equal(keyGuard.modalOpen, true, 'Modal must stay open after swallowed menu shortcut');

    // Click player Delete (✕) -> hidden from player list + local slot cleared, while server preserves soft-deleted binary
    await sess.evalJS(`document.querySelector('#my-replays-list .my-rep-del-btn').click()`);
    await waitUntil(
      sess.evalJS,
      `(document.getElementById('my-replays-status-chip')?.textContent || '') === 'CLOUD · 0 / 20'`,
      { timeoutMs: 6000, label: 'deleted replay cleared' }
    );
    const afterDelete = await evalAsync(
      sess,
      `(() => ({
      statusAfterDelete: document.getElementById('my-replays-status-chip')?.textContent || '',
      rowCountAfterDelete: document.querySelectorAll('#my-replays-list .my-rep-row').length,
      watchHiddenAfterDelete: Boolean(document.getElementById('btn-watch-last-replay')?.classList.contains('is-hidden')),
    }))()`
    );
    assert.equal(afterDelete.statusAfterDelete, 'CLOUD · 0 / 20');
    assert.equal(afterDelete.rowCountAfterDelete, 0, 'Deleted replay must disappear from player My Replays');
    assert.equal(
      afterDelete.watchHiddenAfterDelete,
      true,
      'Deleting local replay must also clear WATCH LAST REPLAY'
    );
    assert.equal(sess.errors.length, 0, `Local consistency errors: ${sess.errors.join('; ')}`);
    return { ...check, ...afterDelete };
  } finally {
    await sess.close();
  }
}

async function seedMismatchReplay(baseUrl, playerToken) {
  const ticks = 240;
  const rec = {
    seed: 0x55aa1234,
    startLevel: 2,
    tickHz: 60,
    debrisBudgetMode: 'desktop',
    totalTicks: ticks,
    sx: new Int16Array(ticks),
    sy: new Int16Array(ticks),
    boost: new Uint8Array(ticks),
    brake: new Uint8Array(ticks),
    flags: new Uint16Array(ticks).fill(LIVE_FLAG.FIRE),
    meta: {
      simVersion: SIM_COMPAT_VERSION + 1,
      buildVersion: '0.4.9',
      commitShort: 'old0001',
      finalScore: 18420,
      endFsm: 'GAME_OVER',
      gpuProfile: 'DESKTOP_HIGH',
      recordedAt: '2026-12-01T14:20:00.000Z',
    },
  };
  const gz = await compressReplayBinary(rec);
  const form = new FormData();
  form.set('player_token', playerToken);
  form.set('run_id', 'run_seed_mismatch_01');
  form.set('device_type', 'desktop');
  form.set('gpu_profile', 'DESKTOP_HIGH');
  form.set('replay', new Blob([gz], { type: 'application/octet-stream' }), 'seed_mismatch.ibr2');
  const res = await fetch(`${baseUrl}/api/replays.php`, {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: form,
  });
  const json = await res.json();
  assert.equal(res.status, 201, `Seed mismatch replay failed: ${JSON.stringify(json)}`);
  return json.replay.id;
}

async function runDesktopFlow(baseUrl, outDir, gpu) {
  const vp = { width: 1600, height: 900, mobile: false, touch: false };
  const sess = await openSession(`${baseUrl}/index.html?replayCloud=1&noattract=1`, 'desktop-cloud', vp, {
    gpu,
  });
  try {
    const pre = await waitForGame(sess.evalJS);
    if (!pre?.gameLoaded) {
      throw new Error(`Game did not load: pre=${JSON.stringify(pre)}, errors=${JSON.stringify(sess.errors)}`);
    }
    await waitFrames(sess.call, 2);

    // 1) Start Screen
    const startCheck = await evalAsync(
      sess,
      `(() => {
      const btn = document.getElementById('btn-my-replays');
      const imp = document.getElementById('btn-import-replay');
      const rect = btn?.getBoundingClientRect();
      return {
        hasBtn: Boolean(btn && !btn.classList.contains('is-hidden')),
        hasImport: Boolean(imp && !imp.classList.contains('is-hidden')),
        width: rect?.width || 0,
        token: window.__IRON_BASTION__.replayCloud.getPlayerToken(),
      };
    })()`
    );
    assert.equal(startCheck.hasBtn, true, 'MY REPLAYS button must be visible on Start Screen');
    assert.equal(startCheck.hasImport, true, 'IMPORT .IBR2 must remain visible on Start Screen');
    await savePng(sess, outDir, '01_desktop_start_screen.png');

    // Seed a mismatched simVersion replay for the same player token
    const mismatchId = await seedMismatchReplay(baseUrl, startCheck.token);

    // 2) Run a real mission, record ~120 live frames, trigger real lethal hit -> GAME_OVER + live main-thread A/B ms
    const runInfo = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      document.getElementById('btn-play')?.click();
      for (let i = 0; i < 120; i++) {
        g.state.padX = Math.sin(i * 0.08) * 0.65;
        g.state.padY = Math.cos(i * 0.06) * 0.4;
        g.state.fireHeld = i % 3 === 0;
        await new Promise((r) => requestAnimationFrame(r));
      }
      g.state.padX = 0;
      g.state.padY = 0;
      g.state.fireHeld = false;

      // Measure A/B main-thread sync latency (50 iterations on live recorded buffer)
      const tSnap0 = performance.now();
      for (let k = 0; k < 50; k++) g.replayRecorder.snapshotRecordingCopy();
      const liveSnapshotMs = (performance.now() - tSnap0) / 50;

      const tBin0 = performance.now();
      for (let k = 0; k < 50; k++) g.replayRecorder.exportBinary();
      const liveSyncEncodeMs = (performance.now() - tBin0) / 50;

      // Trigger real mission defeat through engine lethal projectile hit -> fires onMissionEnd + saveLastReplay + cloud upload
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
      let maxEndStepMs = 0;
      for (let i = 0; i < 165; i++) {
        const s0 = performance.now();
        g.stepPhysics(1 / 60);
        const dt = performance.now() - s0;
        if (dt > maxEndStepMs) maxEndStepMs = dt;
      }
      g.flushOutbox?.();
      for (let i = 0; i < 15; i++) await new Promise((r) => requestAnimationFrame(r));
      return {
        recordedTicks: g.replayRecorder.getStatus().recordedTicks,
        liveSnapshotMs: +liveSnapshotMs.toFixed(4),
        liveSyncEncodeMs: +liveSyncEncodeMs.toFixed(4),
        maxEndStepMs: +maxEndStepMs.toFixed(3),
      };
    })()`
    );
    await waitUntil(
      sess.evalJS,
      `['synced', 'rejected', 'queued'].includes(window.__IRON_BASTION__.replayCloud.getSyncState().status)`,
      { timeoutMs: 8000, label: 'desktop cloud upload settled' }
    );
    const syncSnap = await evalAsync(
      sess,
      `(() => ({
      syncState: window.__IRON_BASTION__.replayCloud.getSyncState(),
      pillText: document.getElementById('end-replay-sync-status')?.textContent || '',
      endActive: document.getElementById('end-screen')?.classList.contains('active'),
    }))()`
    );
    Object.assign(runInfo, syncSnap);
    assert.equal(runInfo.endActive, true, 'End screen must be active');
    assert.equal(
      runInfo.syncState.status,
      'synced',
      `Expected synced cloud state, got ${JSON.stringify(runInfo.syncState)}`
    );
    assert.equal(runInfo.pillText, 'CLOUD SYNCED', 'End screen must display CLOUD SYNCED pill');
    await waitFrames(sess.call, 2);
    await savePng(sess, outDir, '02_desktop_end_screen.png');

    // 3) Open My Replays modal from End Screen & inspect GLASS / MINIMAL / SOLID
    await sess.evalJS(`document.getElementById('btn-end-my-replays').click()`);
    await waitUntil(
      sess.evalJS,
      `document.getElementById('my-replays-modal')?.classList.contains('active') && document.querySelectorAll('#my-replays-list .my-rep-row').length >= 2`,
      { timeoutMs: 6000, label: 'desktop end my-replays modal populated' }
    );
    await waitFrames(sess.call, 2);
    const modalCheck = await evalAsync(
      sess,
      `(() => {
      const rows = [...document.querySelectorAll('#my-replays-list .my-rep-row')];
      const mismatchBadges = [...document.querySelectorAll('#my-replays-list [data-sim-mismatch="1"]')];
      return {
        open: document.getElementById('my-replays-modal')?.classList.contains('active'),
        status: document.getElementById('my-replays-status-chip')?.textContent,
        rowCount: rows.length,
        mismatchCount: mismatchBadges.length,
        texts: rows.map((r) => r.textContent.replace(/\\s+/g, ' ').trim()),
      };
    })()`
    );
    assert.equal(modalCheck.open, true);
    assert.equal(modalCheck.rowCount, 2, `Expected 2 server replays, got ${modalCheck.rowCount}`);
    assert.equal(modalCheck.mismatchCount, 1, 'Expected 1 simVersion mismatch warning badge');
    await savePng(sess, outDir, '03_desktop_my_replays_glass.png');

    // Switch HUD transparency via real Settings System segmented buttons (MINIMAL / SOLID / GLASS)
    const readVarsExpr = `(() => {
      const s = getComputedStyle(document.documentElement);
      return {
        modalAlpha: s.getPropertyValue('--ui-modal-alpha').trim(),
        backdropAlpha: s.getPropertyValue('--ui-backdrop-alpha').trim(),
        blur: s.getPropertyValue('--ui-blur').trim(),
      };
    })()`;
    const glassVars = await sess.evalJS(readVarsExpr);
    await sess.evalJS(`document.querySelector('[data-setting="hudStyle"] [data-val="MINIMAL"]')?.click()`);
    await waitFrames(sess.call, 2);
    const minimalVars = await sess.evalJS(readVarsExpr);
    const themeCheck = { glassVars, minimalVars };
    assert.equal(themeCheck.minimalVars.modalAlpha, '0.68', 'MINIMAL preset must apply --ui-modal-alpha=0.68');
    await savePng(sess, outDir, '04_desktop_my_replays_minimal.png');

    await sess.evalJS(`document.querySelector('[data-setting="hudStyle"] [data-val="SOLID"]')?.click()`);
    await waitFrames(sess.call, 2);
    const solidVars = await sess.evalJS(readVarsExpr);
    assert.equal(solidVars.modalAlpha, '0.96', 'SOLID preset must apply --ui-modal-alpha=0.96');
    await savePng(sess, outDir, '05_desktop_my_replays_solid.png');

    // Restore GLASS via real settings button & verify Escape unwind closes modal WITHOUT dismissing end-screen
    await evalAsync(
      sess,
      `(() => {
      document.querySelector('[data-setting="hudStyle"] [data-val="GLASS"]')?.click();
    })()`
    );
    await sess.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await sess.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await waitUntil(sess.evalJS, "!document.getElementById('my-replays-modal')?.classList.contains('active')", {
      label: 'escape closes my-replays-modal',
      timeoutMs: 5000,
    });
    await waitFrames(sess.call, 2);
    const escState = await sess.evalJS(`(() => ({
      modalOpen: document.getElementById('my-replays-modal')?.classList.contains('active'),
      endActive: document.getElementById('end-screen')?.classList.contains('active'),
    }))()`);
    assert.equal(escState.modalOpen, false, 'Escape must close my-replays-modal');
    assert.equal(escState.endActive, true, 'Escape from my-replays-modal must NOT dismiss end-screen');

    // 4) Re-open My Replays & click 1-click PLAY on latest run
    await sess.evalJS(`document.getElementById('btn-end-my-replays').click()`);
    await waitUntil(sess.evalJS, `Boolean(document.querySelector('#my-replays-list .my-rep-play-btn'))`, {
      timeoutMs: 6000,
      label: 'desktop play button ready',
    });
    await sess.evalJS(`document.querySelector('#my-replays-list .my-rep-play-btn').click()`);
    await waitUntil(sess.evalJS, `Boolean(document.getElementById('replay-playback-bar'))`, {
      timeoutMs: 6000,
      label: 'desktop cloud replayBar mounted',
    });
    await sess.evalJS(`window.__IRON_BASTION__.startLoop()`);
    await waitFrames(sess.call, 6);
    const playCheck = await evalAsync(
      sess,
      `(() => {
      const g = window.__IRON_BASTION__;
      return {
        hasBar: Boolean(document.getElementById('replay-playback-bar')),
        modalOpen: document.getElementById('my-replays-modal')?.classList.contains('active'),
        recMode: g.replayRecorder.getStatus().mode,
        badge: document.getElementById('replay-audio-badge')?.textContent || '',
      };
    })()`
    );
    assert.equal(playCheck.hasBar, true, '1-click PLAY must mount #replay-playback-bar');
    assert.equal(playCheck.modalOpen, false, '1-click PLAY must close my-replays-modal');
    await savePng(sess, outDir, '06_desktop_cloud_playback.png');

    assert.equal(sess.errors.length, 0, `Desktop console/network errors: ${sess.errors.join('; ')}`);

    return { playerToken: startCheck.token, mismatchId, runInfo, modalCheck };
  } finally {
    await sess.close();
  }
}

async function runDesktopMismatchDeepLink(baseUrl, playerToken, mismatchId, outDir, gpu) {
  const vp = { width: 1600, height: 900, mobile: false, touch: false };
  const sess = await openSession(`${baseUrl}/index.html?noattract=1`, 'desktop-deeplink', vp, {
    gpu,
  });
  try {
    await waitForGame(sess.evalJS);
    await sess.evalJS(`localStorage.setItem('ib_player_token', ${JSON.stringify(playerToken)})`);
    await navigateAndWaitLoad(sess, () =>
      sess.call('Page.navigate', { url: `${baseUrl}/index.html?replay=cloud:${mismatchId}&replayCloud=1` })
    );
    await waitForGame(sess.evalJS);
    await waitUntil(
      sess.evalJS,
      `Boolean(document.getElementById('replay-audio-badge')?.textContent?.includes('DESYNC'))`,
      { timeoutMs: 6000, label: 'mismatch DESYNC badge' }
    );
    const info = await evalAsync(
      sess,
      `(() => {
      const b = document.getElementById('replay-audio-badge');
      return {
        hasBar: Boolean(document.getElementById('replay-playback-bar')),
        badgeText: b?.textContent || '',
        badgeColor: b?.style?.color || '',
      };
    })()`
    );
    assert.equal(info.hasBar, true, 'Deep-link ?replay=cloud:<id> must mount replayBar');
    assert.match(info.badgeText, /DESYNC POSSIBLE/, `Expected mismatch warning banner, got: ${info.badgeText}`);
    await savePng(sess, outDir, '07_desktop_sim_mismatch_banner.png');
    assert.equal(sess.errors.length, 0, `Deep-link errors: ${sess.errors.join('; ')}`);
    return info;
  } finally {
    await sess.close();
  }
}

async function runMobileLandscapeFlow(baseUrl, playerToken, outDir, gpu) {
  const vp = { width: 800, height: 360, mobile: true, touch: true };
  const sess = await openSession(`${baseUrl}/index.html?replayCloud=1&noattract=1`, 'mobile-cloud', vp, {
    gpu,
  });
  try {
    await waitForGame(sess.evalJS);
    await sess.evalJS(`localStorage.setItem('ib_player_token', ${JSON.stringify(playerToken)})`);
    await waitFrames(sess.call, 2);
    await savePng(sess, outDir, '08_mobile_start_screen.png');

    await sess.evalJS(`document.getElementById('btn-my-replays').click()`);
    await waitUntil(
      sess.evalJS,
      `document.getElementById('my-replays-modal')?.classList.contains('active') && document.querySelectorAll('#my-replays-list .my-rep-row').length >= 2`,
      { timeoutMs: 6000, label: 'mobile my-replays populated' }
    );
    await waitFrames(sess.call, 2);
    const mobModal = await evalAsync(
      sess,
      `(() => {
      const card = document.querySelector('.my-rep-card')?.getBoundingClientRect();
      const rows = [...document.querySelectorAll('#my-replays-list .my-rep-row')];
      return {
        open: document.getElementById('my-replays-modal')?.classList.contains('active'),
        rowCount: rows.length,
        cardW: Math.round(card?.width || 0),
        cardH: Math.round(card?.height || 0),
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        fitsViewport: Boolean(card && card.bottom <= window.innerHeight + 2 && card.right <= window.innerWidth + 2),
      };
    })()`
    );
    assert.equal(mobModal.open, true);
    assert.equal(mobModal.rowCount, 2);
    assert.equal(mobModal.overflowX, false, 'Mobile landscape must have zero horizontal overflow');
    assert.equal(
      mobModal.fitsViewport,
      true,
      `Mobile modal must fit 800x360 viewport: ${JSON.stringify(mobModal)}`
    );
    await savePng(sess, outDir, '09_mobile_my_replays.png');

    // 1-click play on mobile landscape
    await sess.evalJS(`document.querySelector('#my-replays-list .my-rep-play-btn').click()`);
    await waitUntil(sess.evalJS, `Boolean(document.getElementById('replay-playback-bar'))`, {
      timeoutMs: 6000,
      label: 'mobile replayBar mounted',
    });
    await waitFrames(sess.call, 6);
    const mobPlay = {
      hasBar: Boolean(await sess.evalJS(`Boolean(document.getElementById('replay-playback-bar'))`)),
    };
    assert.equal(mobPlay.hasBar, true, 'Mobile 1-click cloud replay must mount replayBar');
    await savePng(sess, outDir, '10_mobile_cloud_playback.png');
    assert.equal(sess.errors.length, 0, `Mobile console/network errors: ${sess.errors.join('; ')}`);
    return mobModal;
  } finally {
    await sess.close();
  }
}

async function runStaticOfflineResilienceCheck(gpu) {
  const port = await getFreePort();
  const server = await startStaticServerReady(port);
  const sess = await openSession(
    `http://127.0.0.1:${port}/index.html?noattract=1`,
    'static-offline',
    {
      width: 1280,
      height: 720,
      mobile: false,
      touch: false,
    },
    { gpu }
  );
  try {
    await waitForGame(sess.evalJS);
    // Open My Replays against static serve.sh (no PHP backend) -> graceful offline/empty handling
    await sess.evalJS(`document.getElementById('btn-my-replays').click()`);
    await waitUntil(
      sess.evalJS,
      `Boolean(document.getElementById('my-replays-modal')?.classList.contains('active') && !document.getElementById('my-replays-empty')?.classList.contains('is-hidden'))`,
      { timeoutMs: 6000, label: 'offline my-replays empty state' }
    );
    const res = await evalAsync(
      sess,
      `(() => ({
      open: document.getElementById('my-replays-modal')?.classList.contains('active'),
      status: document.getElementById('my-replays-status-chip')?.textContent || '',
      emptyVisible: !document.getElementById('my-replays-empty')?.classList.contains('is-hidden'),
    }))()`
    );
    assert.equal(res.open, true);
    assert.equal(res.emptyVisible, true);
    return res;
  } finally {
    await sess.close();
    server.kill();
  }
}

async function runRedmiAdbFlow(sandbox, outDir, { serial, browser }) {
  const targetSerial = detectAdbSerial(serial);
  const deviceInfo = readAndroidTelemetry(targetSerial);
  const localB64 = await makePreexistingLocalReplayBase64();
  const sess = await openAndroidSession({
    serial: targetSerial,
    browser,
    httpPort: sandbox.port,
    query: 'replayCloud=1&noattract=1',
  });
  try {
    const pre = await waitForGame(sess.evalJS, 30000);
    if (!pre?.gameLoaded) {
      throw new Error(
        `Redmi game did not load: pre=${JSON.stringify(pre)}, errors=${JSON.stringify(sess.errors)}`
      );
    }
    await waitFrames(sess.call, 2);
    await savePng(sess, outDir, '11_redmi_start_screen.png');

    // 1) Pre-existing local replay consistency + 1-click Sync on real Redmi
    await sess.evalJS(`(() => {
      localStorage.removeItem('ib_player_token');
      localStorage.removeItem('ib_replay_outbox_v1');
      localStorage.setItem(${JSON.stringify(LAST_REPLAY_STORAGE_KEY)}, ${JSON.stringify(localB64)});
    })()`);
    await navigateAndWaitLoad(sess, () => sess.call('Page.reload', { ignoreCache: true }), { timeoutMs: 30000 });
    await waitForGame(sess.evalJS, 30000);
    await waitFrames(sess.call, 2);

    const watchVisible = await sess.evalJS(
      `!document.getElementById('btn-watch-last-replay')?.classList.contains('is-hidden')`
    );
    await sess.evalJS(`document.getElementById('btn-my-replays').click()`);
    await waitUntil(
      sess.evalJS,
      `(document.getElementById('my-replays-status-chip')?.textContent || '') === 'CLOUD · 1 / 20'`,
      { timeoutMs: 8000, label: 'redmi local replay auto-synced' }
    );
    const localCheck = await evalAsync(
      sess,
      `(() => {
      const card = document.querySelector('.my-rep-card')?.getBoundingClientRect();
      const badgeEl = document.getElementById('my-replays-badge');
      return {
        watchVisible: ${Boolean(watchVisible)},
        rowCount: document.querySelectorAll('#my-replays-list .my-rep-row').length,
        status: document.getElementById('my-replays-status-chip')?.textContent || '',
        hasLocalChip: Boolean(document.querySelector('#my-replays-list .my-rep-local-chip')),
        hasSyncBtn: Boolean(document.querySelector('#my-replays-list .my-rep-sync-btn')),
        hasDelBtn: Boolean(document.querySelector('#my-replays-list .my-rep-del-btn')),
        badgeVisible: Boolean(badgeEl && !badgeEl.classList.contains('is-hidden')),
        badgeText: badgeEl?.textContent || '',
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        fitsViewport: Boolean(card && card.bottom <= window.innerHeight + 2 && card.right <= window.innerWidth + 2),
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        dpr: window.devicePixelRatio,
        gpuProfile: window.__IRON_BASTION__.settings?.gpuProfileId || '',
        hudStyle: window.__IRON_BASTION__.settings?.hudStyle || '',
      };
    })()`
    );
    assert.equal(localCheck.watchVisible, true, 'Redmi WATCH LAST REPLAY must be visible');
    assert.equal(localCheck.rowCount, 1, 'Redmi MY REPLAYS must transparently auto-sync local replay');
    assert.equal(localCheck.status, 'CLOUD · 1 / 20');
    assert.equal(localCheck.hasLocalChip, false);
    assert.equal(localCheck.hasSyncBtn, false, 'Redmi must NOT expose manual Sync button');
    assert.equal(localCheck.hasDelBtn, true, 'Redmi row must expose Delete button');
    assert.equal(localCheck.badgeVisible, true);
    assert.equal(localCheck.badgeText, '1');
    assert.equal(localCheck.overflowX, false, 'Redmi MY REPLAYS must have zero horizontal overflow');
    assert.equal(localCheck.fitsViewport, true, `Redmi modal must fit viewport: ${JSON.stringify(localCheck)}`);
    await savePng(sess, outDir, '12_redmi_my_replays_local.png');
    await sess.evalJS(`document.getElementById('btn-my-replays-close')?.click()`);
    await waitUntil(sess.evalJS, `!document.getElementById('my-replays-modal')?.classList.contains('active')`, {
      timeoutMs: 5000,
      label: 'redmi modal closed',
    });
    const syncCheck = {
      statusAfter: localCheck.status,
      rowCountAfter: localCheck.rowCount,
      badgeVisible: localCheck.badgeVisible,
      badgeText: localCheck.badgeText,
    };

    // 2) Live gameplay run -> GAME_OVER -> non-blocking auto-upload + ARM64 A/B latency
    const runInfo = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      document.getElementById('btn-play')?.click();
      for (let i = 0; i < 90; i++) {
        g.state.padX = Math.sin(i * 0.08) * 0.65;
        g.state.padY = Math.cos(i * 0.06) * 0.4;
        g.state.fireHeld = i % 3 === 0;
        await new Promise((r) => requestAnimationFrame(r));
      }
      g.state.padX = 0;
      g.state.padY = 0;
      g.state.fireHeld = false;

      const tSnap0 = performance.now();
      for (let k = 0; k < 50; k++) g.replayRecorder.snapshotRecordingCopy();
      const liveSnapshotMs = (performance.now() - tSnap0) / 50;

      const tBin0 = performance.now();
      for (let k = 0; k < 50; k++) g.replayRecorder.exportBinary();
      const liveSyncEncodeMs = (performance.now() - tBin0) / 50;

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
      let maxEndStepMs = 0;
      for (let i = 0; i < 165; i++) {
        const s0 = performance.now();
        g.stepPhysics(1 / 60);
        const dt = performance.now() - s0;
        if (dt > maxEndStepMs) maxEndStepMs = dt;
      }
      g.flushOutbox?.();
      for (let i = 0; i < 15; i++) await new Promise((r) => requestAnimationFrame(r));
      return {
        recordedTicks: g.replayRecorder.getStatus().recordedTicks,
        liveSnapshotMs: +liveSnapshotMs.toFixed(4),
        liveSyncEncodeMs: +liveSyncEncodeMs.toFixed(4),
        maxEndStepMs: +maxEndStepMs.toFixed(3),
      };
    })()`
    );
    await waitUntil(
      sess.evalJS,
      `['synced', 'rejected', 'queued'].includes(window.__IRON_BASTION__.replayCloud.getSyncState().status)`,
      { timeoutMs: 10000, label: 'redmi cloud upload settled' }
    );
    Object.assign(
      runInfo,
      await evalAsync(
        sess,
        `(() => ({
        syncStatus: window.__IRON_BASTION__.replayCloud.getSyncState().status,
        pillText: document.getElementById('end-replay-sync-status')?.textContent || '',
        endActive: document.getElementById('end-screen')?.classList.contains('active'),
      }))()`
      )
    );
    assert.equal(runInfo.endActive, true, 'Redmi end screen must be active');
    assert.equal(runInfo.syncStatus, 'synced', `Redmi expected synced, got ${JSON.stringify(runInfo)}`);
    assert.equal(runInfo.pillText, 'CLOUD SYNCED');
    await waitFrames(sess.call, 2);
    await savePng(sess, outDir, '13_redmi_end_screen.png');

    // 3) Open My Replays from End Screen -> 2 cloud rows -> 1-click playback + real FPS probe
    await sess.evalJS(`document.getElementById('btn-end-my-replays').click()`);
    await waitUntil(
      sess.evalJS,
      `document.getElementById('my-replays-modal')?.classList.contains('active') && document.querySelectorAll('#my-replays-list .my-rep-row').length >= 2`,
      { timeoutMs: 8000, label: 'redmi end my-replays populated' }
    );
    const cloudModal = await evalAsync(
      sess,
      `(() => ({
      open: document.getElementById('my-replays-modal')?.classList.contains('active'),
      status: document.getElementById('my-replays-status-chip')?.textContent || '',
      rowCount: document.querySelectorAll('#my-replays-list .my-rep-row').length,
    }))()`
    );
    assert.equal(cloudModal.open, true);
    assert.equal(cloudModal.rowCount, 2, `Redmi expected 2 cloud rows, got ${JSON.stringify(cloudModal)}`);
    await savePng(sess, outDir, '14_redmi_my_replays_cloud.png');

    await sess.evalJS(`document.querySelector('#my-replays-list .my-rep-play-btn').click()`);
    await waitUntil(sess.evalJS, `Boolean(document.getElementById('replay-playback-bar'))`, {
      timeoutMs: 8000,
      label: 'redmi replayBar mounted',
    });
    const playback = await evalAsync(
      sess,
      `(async () => {
      const frames = [];
      let prev = performance.now();
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        frames.push(now - prev);
        prev = now;
      }
      const avgDt = frames.reduce((a, b) => a + b, 0) / frames.length;
      return {
        hasBar: Boolean(document.getElementById('replay-playback-bar')),
        modalOpen: document.getElementById('my-replays-modal')?.classList.contains('active'),
        avgFps: +(1000 / Math.max(1, avgDt)).toFixed(1),
      };
    })()`
    );
    assert.equal(playback.hasBar, true, 'Redmi 1-click cloud replay must mount replayBar');
    assert.equal(playback.modalOpen, false);
    await savePng(sess, outDir, '15_redmi_cloud_playback.png');

    // 4) Real Redmi ADB proof of Fix 3 (replay telemetry isolation -> SQLite), Fix 2 (INTERRUPTED pagehide -> reload -> SQLite), Fix 5 (WAL -> reload -> SQLite)
    await navigateAndWaitLoad(
      sess,
      () =>
        sess.call('Page.navigate', {
          url: `http://127.0.0.1:${sandbox.port}/index.html?replayCloud=1&telemetry=1&noattract=1`,
        }),
      { timeoutMs: 30000 }
    );
    await waitForGame(sess.evalJS, 30000);

    const redmiReplayTel = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      localStorage.setItem(${JSON.stringify(LAST_REPLAY_STORAGE_KEY)}, ${JSON.stringify(localB64)});
      const res = await g.replayRecorder.replayLastRun({ fixedVisualStep: false });
      for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r));
      const flushed = g.telemetry.flush('redmi_replay_e2e', { force: true });
      return {
        sessionId: g.telemetry.sessionId,
        startedReplay: Boolean(res?.ok),
        flushed,
        sessionState: g.getSessionState(),
      };
    })()`
    );
    assert.equal(redmiReplayTel.startedReplay, true, 'Redmi must enter replay playback');
    assert.equal(redmiReplayTel.flushed, true, 'Redmi telemetry flush must succeed');
    const redmiDbSess = await waitForSqliteOne(
      sandbox.dataDir,
      `SELECT session_id, device_type, playing_sec, runs_started, best_score, last_outcome, perf_scope,
              CASE WHEN runs_started > 0 OR playing_sec > 0 THEN 1 ELSE 0 END AS counted_as_played
       FROM sessions WHERE session_id = ? LIMIT 1`,
      [redmiReplayTel.sessionId]
    );
    assert.ok(redmiDbSess, 'Redmi replay-only session must persist in SQLite');
    assert.equal(redmiDbSess.device_type, 'mobile');
    assert.equal(Number(redmiDbSess.playing_sec), 0, 'Redmi replay playback must keep SQLite playing_sec === 0');
    assert.equal(Number(redmiDbSess.runs_started), 0);
    assert.equal(redmiDbSess.last_outcome, 'ATTRACT_ONLY');
    assert.equal(Number(redmiDbSess.counted_as_played), 0, 'Redmi replay watch must NOT count as played');

    const redmiInterrupted = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      g.replayRecorder.stop();
      g.startMission({ startLevel: 1 });
      g.stepDeterministicFrame(${MIN_INTERRUPTED_UPLOAD_TICKS + 20}, false, true);
      const runId = g.replayRecorder.getStatus().runId;
      window.dispatchEvent(new Event('pagehide'));
      const outbox = JSON.parse(localStorage.getItem(${JSON.stringify(REPLAY_OUTBOX_STORAGE_KEY)}) || '[]');
      return { runId, queued: outbox.some((it) => it.runId === runId && it.summary?.outcome === 'INTERRUPTED') };
    })()`
    );
    assert.equal(redmiInterrupted.queued, true, 'Redmi pagehide must enqueue INTERRUPTED run');
    await navigateAndWaitLoad(sess, () => sess.call('Page.reload', { ignoreCache: true }), { timeoutMs: 30000 });
    await waitForGame(sess.evalJS, 30000);
    const redmiDbInterrupted = await verifyReplayBlobAndRow(
      sandbox,
      redmiInterrupted.runId,
      'INTERRUPTED',
      MIN_INTERRUPTED_UPLOAD_TICKS
    );
    assert.equal(redmiDbInterrupted.device_type, 'mobile');

    const redmiWal = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      g.startMission({ startLevel: 1 });
      g.stepDeterministicFrame(120, false, true);
      const snap = g.replayRecorder.snapshotRecordingCopy();
      snap.meta.endFsm = 'GAME_OVER';
      const runId = snap.meta.runId;
      window.requestIdleCallback = () => 1;
      g.replayCloud.scheduleRunUpload({ recording: snap, runId });
      window.dispatchEvent(new Event('pagehide'));
      const outbox = JSON.parse(localStorage.getItem(${JSON.stringify(REPLAY_OUTBOX_STORAGE_KEY)}) || '[]');
      return { runId, savedInOutbox: outbox.some((it) => it.runId === runId) };
    })()`
    );
    assert.equal(redmiWal.savedInOutbox, true, 'Redmi WAL flushPendingSync must save deferred end-of-run replay');
    await navigateAndWaitLoad(sess, () => sess.call('Page.reload', { ignoreCache: true }), { timeoutMs: 30000 });
    await waitForGame(sess.evalJS, 30000);
    const redmiDbWal = await verifyReplayBlobAndRow(sandbox, redmiWal.runId, 'GAME_OVER', 120);
    assert.equal(redmiDbWal.device_type, 'mobile');

    assert.equal(sess.errors.length, 0, `Redmi runtime exceptions: ${sess.errors.join('; ')}`);
    return {
      deviceInfo,
      localCheck,
      syncCheck,
      runInfo,
      cloudModal,
      playback,
      redmiReliability: {
        dbSession: redmiDbSess,
        dbInterrupted: redmiDbInterrupted,
        dbWal: redmiDbWal,
      },
    };
  } finally {
    await sess.close();
  }
}

function querySqliteOne(dataDir, sql, params = []) {
  const dbPath = path.join(dataDir, 'telemetry.sqlite');
  if (!fs.existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(sql).get(...params) || null;
  } finally {
    db.close();
  }
}

async function waitForSqliteOne(dataDir, sql, params = [], timeoutMs = 8000) {
  try {
    return await retryWithWakeup({
      timeoutMs,
      fallbackMs: 250,
      attempt: () => {
        const row = querySqliteOne(dataDir, sql, params);
        if (!row) throw new Error('SQLite row not ready');
        return row;
      },
      subscribeWakeup: (wake) => {
        try {
          const watcher = fs.watch(dataDir, () => wake());
          return () => watcher.close();
        } catch {
          return null;
        }
      },
    });
  } catch {
    return null;
  }
}

async function verifyReplayBlobAndRow(sandbox, runId, expectedOutcome, minTicks) {
  const row = await waitForSqliteOne(
    sandbox.dataDir,
    'SELECT id, run_id, outcome, total_ticks, device_type, file_relpath FROM replays WHERE run_id = ? LIMIT 1',
    [runId]
  );
  assert.ok(row, `Expected SQLite replays row for run_id=${runId}`);
  assert.equal(row.outcome, expectedOutcome, `SQLite outcome mismatch for ${runId}`);
  assert.ok(row.total_ticks >= minTicks, `SQLite total_ticks (${row.total_ticks}) < ${minTicks} for ${runId}`);
  const blobPath = path.join(sandbox.dataDir, String(row.file_relpath || ''));
  assert.equal(fs.existsSync(blobPath), true, `Expected off-webroot IBR2 blob at ${blobPath}`);
  return row;
}

async function runReliabilityAndTelemetryIsolationFlow(sandbox, outDir, gpu) {
  const baseUrl = sandbox.baseUrl;
  const isSw = gpu === 'swiftshader';
  const vp = isSw
    ? { width: 800, height: 450, mobile: false, touch: false }
    : { width: 1600, height: 900, mobile: false, touch: false };
  const replayFrames = isSw ? 6 : 20;
  const localB64 = await makePreexistingLocalReplayBase64();
  const sess = await openSession(
    `${baseUrl}/index.html?replayCloud=1&telemetry=1&noattract=1`,
    'desktop-reliability-telemetry',
    vp,
    { gpu }
  );
  try {
    await waitForGame(sess.evalJS);

    // 1) Fix 3: Watch a replay with telemetry=1 -> flush to real api/telemetry.php -> verify SQLite sessions & Dashboard JSON
    const replayTel = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      localStorage.setItem(${JSON.stringify(LAST_REPLAY_STORAGE_KEY)}, ${JSON.stringify(localB64)});
      const res = await g.replayRecorder.replayLastRun({ fixedVisualStep: false });
      for (let i = 0; i < ${replayFrames}; i++) await new Promise((r) => requestAnimationFrame(r));
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
      const payload = g.telemetry.buildPayload('replay_check');
      const flushed = g.telemetry.flush('replay_e2e', { force: true });
      return {
        sessionId: g.telemetry.sessionId,
        flushed,
        startedReplay: Boolean(res?.ok),
        sessionState: g.getSessionState(),
        playingSec: payload.session.playingSec,
        runsStarted: payload.session.runsStarted,
        bestScore: payload.session.bestScore,
        lastOutcome: payload.session.lastOutcome,
        perfScope: payload.perf.scope,
        inputs: payload.session.inputs,
        enemiesKilled: payload.session.enemiesKilled,
      };
    })()`
    );
    assert.equal(replayTel.startedReplay, true, 'Must enter replay playback');
    assert.equal(replayTel.flushed, true, 'Telemetry beacon flush must succeed');
    assert.equal(replayTel.sessionState, 'REPLAY_PLAY');
    assert.equal(replayTel.playingSec, 0, 'Replay playback must keep playingSec === 0');
    assert.equal(replayTel.runsStarted, 0, 'Replay playback must keep runsStarted === 0');
    assert.equal(replayTel.bestScore, 0, 'Replay playback must keep bestScore === 0');
    assert.equal(replayTel.lastOutcome, 'ATTRACT_ONLY', 'Replay playback must stay ATTRACT_ONLY');
    assert.equal(replayTel.perfScope, 'attract', 'Replay playback must not claim gameplay perf scope');
    assert.deepEqual(replayTel.inputs, [], 'Replay keyboard presses must not pollute gameplay inputs');
    assert.equal(replayTel.enemiesKilled, 0, 'Replay kills must not pollute session enemiesKilled');

    const dbSession = await waitForSqliteOne(
      sandbox.dataDir,
      `SELECT session_id, playing_sec, runs_started, best_score, last_outcome, inputs_csv, perf_scope, enemies_killed,
              CASE WHEN runs_started > 0 OR playing_sec > 0 THEN 1 ELSE 0 END AS counted_as_played
       FROM sessions WHERE session_id = ? LIMIT 1`,
      [replayTel.sessionId]
    );
    assert.ok(dbSession, `Expected SQLite sessions row for ${replayTel.sessionId}`);
    assert.equal(Number(dbSession.playing_sec), 0, 'SQLite sessions.playing_sec must be 0 after replay watch');
    assert.equal(Number(dbSession.runs_started), 0, 'SQLite sessions.runs_started must be 0 after replay watch');
    assert.equal(Number(dbSession.best_score), 0, 'SQLite sessions.best_score must be 0 after replay watch');
    assert.equal(dbSession.last_outcome, 'ATTRACT_ONLY', 'SQLite sessions.last_outcome must stay ATTRACT_ONLY');
    assert.equal(dbSession.inputs_csv, '', 'SQLite sessions.inputs_csv must stay empty');
    assert.equal(dbSession.perf_scope, 'attract', 'SQLite sessions.perf_scope must stay attract');
    assert.equal(Number(dbSession.enemies_killed), 0, 'SQLite sessions.enemies_killed must stay 0');
    assert.equal(
      Number(dbSession.counted_as_played),
      0,
      'Dashboard played KPI must NOT count replay-only session'
    );

    const dashRes = await fetch(`${baseUrl}/api/dashboard.php?format=json&days=1`, {
      headers: { cookie: sandbox.cookie },
    });
    assert.equal(dashRes.status, 200, 'Dashboard JSON export must return HTTP 200');
    const dashJson = await dashRes.json();
    const dashRow = (dashJson.sessions || []).find((s) => s.session_id === replayTel.sessionId);
    assert.ok(dashRow, 'Replay-only session must appear in dashboard JSON export');
    assert.equal(dashRow.last_outcome, 'ATTRACT_ONLY');
    assert.equal(Number(dashRow.playing_sec), 0);

    // 2) Fix 2: Live run >= MIN_INTERRUPTED_UPLOAD_TICKS -> pagehide enqueues INTERRUPTED -> reload flushes HTTP 201 + SQLite + blob
    const interruptedPrep = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      g.replayRecorder.stop();
      g.startMission({ startLevel: 1 });
      g.stepDeterministicFrame(${MIN_INTERRUPTED_UPLOAD_TICKS + 20}, false, true);
      const runId = g.replayRecorder.getStatus().runId;
      const recordedTicks = g.replayRecorder.getStatus().recordedTicks;
      window.dispatchEvent(new Event('pagehide'));
      const outboxRaw = localStorage.getItem(${JSON.stringify(REPLAY_OUTBOX_STORAGE_KEY)});
      const outbox = outboxRaw ? JSON.parse(outboxRaw) : [];
      return {
        runId,
        recordedTicks,
        outboxCount: outbox.length,
        outboxRunId: outbox[0]?.runId || '',
        outboxOutcome: outbox[0]?.summary?.outcome || '',
      };
    })()`
    );
    assert.ok(interruptedPrep.recordedTicks >= MIN_INTERRUPTED_UPLOAD_TICKS);
    assert.equal(
      interruptedPrep.outboxCount,
      1,
      'pagehide must synchronously enqueue interrupted run into outbox'
    );
    assert.equal(interruptedPrep.outboxRunId, interruptedPrep.runId);
    assert.equal(interruptedPrep.outboxOutcome, 'INTERRUPTED');

    // Reload tab -> boot flush must deliver the INTERRUPTED run to api/replays.php (HTTP 201) & clear outbox
    await navigateAndWaitLoad(sess, () => sess.call('Page.reload', { ignoreCache: true }));
    await waitForGame(sess.evalJS);

    await waitUntil(sess.evalJS, `window.__IRON_BASTION__.replayCloud.listPendingOutbox().length === 0`, {
      timeoutMs: 8000,
      label: 'interrupted outbox flushed',
    });
    const afterBootFlush = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      const listed = await g.replayCloud.listMyReplays({ limit: 20 });
      const match = (listed.replays || []).find((r) => r.run_id === ${JSON.stringify(interruptedPrep.runId)});
      return {
        pendingAfterFlush: g.replayCloud.listPendingOutbox().length,
        found: Boolean(match),
        outcome: match?.outcome || '',
        totalTicks: match?.total_ticks || 0,
      };
    })()`
    );
    assert.equal(afterBootFlush.pendingAfterFlush, 0, 'Next boot must flush interrupted outbox entry');
    assert.equal(afterBootFlush.found, true, 'Interrupted run must be stored on server after reload');
    assert.equal(afterBootFlush.outcome, 'INTERRUPTED');
    assert.ok(afterBootFlush.totalTicks >= MIN_INTERRUPTED_UPLOAD_TICKS);
    const dbInterrupted = await verifyReplayBlobAndRow(
      sandbox,
      interruptedPrep.runId,
      'INTERRUPTED',
      MIN_INTERRUPTED_UPLOAD_TICKS
    );

    // 3) Fix 5: scheduleRunUpload + immediate pagehide before idle completes -> survives reload & flushes to SQLite + blob
    const walPrep = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      g.startMission({ startLevel: 1 });
      g.stepDeterministicFrame(120, false, true);
      const snap = g.replayRecorder.snapshotRecordingCopy();
      snap.meta.endFsm = 'GAME_OVER';
      const runId = snap.meta.runId;
      // Pause idle by blocking requestIdleCallback until pagehide runs
      window.requestIdleCallback = () => 1;
      g.replayCloud.scheduleRunUpload({ recording: snap, runId });
      window.dispatchEvent(new Event('pagehide'));
      const outbox = JSON.parse(localStorage.getItem(${JSON.stringify(REPLAY_OUTBOX_STORAGE_KEY)}) || '[]');
      return {
        runId,
        savedInOutbox: outbox.some((it) => it.runId === runId),
      };
    })()`
    );
    assert.equal(
      walPrep.savedInOutbox,
      true,
      'Write-ahead flushPendingSync on pagehide must save deferred end-of-run upload'
    );

    await navigateAndWaitLoad(sess, () => sess.call('Page.reload', { ignoreCache: true }));
    await waitForGame(sess.evalJS);

    await waitUntil(sess.evalJS, `window.__IRON_BASTION__.replayCloud.listPendingOutbox().length === 0`, {
      timeoutMs: 8000,
      label: 'wal outbox flushed',
    });
    const walAfterReload = await evalAsync(
      sess,
      `(async () => {
      const g = window.__IRON_BASTION__;
      const listed = await g.replayCloud.listMyReplays({ limit: 20 });
      const match = (listed.replays || []).find((r) => r.run_id === ${JSON.stringify(walPrep.runId)});
      return {
        pendingAfterReload: g.replayCloud.listPendingOutbox().length,
        found: Boolean(match),
        outcome: match?.outcome || '',
      };
    })()`
    );
    assert.equal(walAfterReload.pendingAfterReload, 0);
    assert.equal(walAfterReload.found, true, 'Write-ahead outbox replay must reach server after reload');
    assert.equal(walAfterReload.outcome, 'GAME_OVER');
    const dbWal = await verifyReplayBlobAndRow(sandbox, walPrep.runId, 'GAME_OVER', 120);
    await savePng(sess, outDir, '16_desktop_reliability_verified.png');
    assert.equal(
      sess.errors.length,
      0,
      `Reliability flow errors: ${sess.errors.join('; ')}${sess.errors.length && sandbox.logs ? `\n--- Apache logs ---\n${sandbox.logs(30)}` : ''}`
    );

    return {
      replayTel,
      dbSession,
      interruptedPrep,
      afterBootFlush,
      dbInterrupted,
      walPrep,
      walAfterReload,
      dbWal,
    };
  } finally {
    await sess.close();
  }
}

async function main() {
  const outDir = path.resolve(readFlag(process.argv, '--out-dir', '/tmp/iron-bastion-replay-cloud-e2e'));
  const gpu = readFlag(process.argv, '--gpu', 'vulkan');
  const only = readFlag(process.argv, '--only', '');
  const adbEnabled = process.argv.includes('--adb');
  const adbSerial = readFlag(process.argv, '--serial', '');
  const adbBrowser = readFlag(process.argv, '--browser', process.env.ANDROID_BROWSER || 'com.brave.browser');
  fs.mkdirSync(outDir, { recursive: true });

  const sandbox = await startLocalApiSandbox({
    label: 'replay-cloud-e2e',
    env: { IB_REPLAY_UPLOAD_RATE_MAX: '60' },
  });
  // Wait for Linux Docker veth IPv6 DAD RTM_NEWADDR to settle before opening Chromium sessions
  await waitIpv6DadSettled();
  try {
    if (only === 'reliability') {
      const reliability = await runReliabilityAndTelemetryIsolationFlow(sandbox, outDir, gpu);
      const summary = { ok: true, outDir, gpu, only, reliability };
      fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    const desktop = await runDesktopFlow(sandbox.baseUrl, outDir, gpu);
    const localConsistency = await runPreexistingLocalConsistencyFlow(sandbox.baseUrl, outDir, gpu);
    const reliability = await runReliabilityAndTelemetryIsolationFlow(sandbox, outDir, gpu);
    const deeplink = await runDesktopMismatchDeepLink(
      sandbox.baseUrl,
      desktop.playerToken,
      desktop.mismatchId,
      outDir,
      gpu
    );
    const mobile = await runMobileLandscapeFlow(sandbox.baseUrl, desktop.playerToken, outDir, gpu);
    const redmiAdb = adbEnabled
      ? await runRedmiAdbFlow(sandbox, outDir, { serial: adbSerial, browser: adbBrowser })
      : null;
    const offline = await runStaticOfflineResilienceCheck(gpu);

    const summary = {
      ok: true,
      outDir,
      gpu,
      localConsistency,
      reliability,
      desktop: desktop.runInfo,
      deeplink,
      mobile,
      redmiAdb,
      offline,
      screenshots: fs
        .readdirSync(outDir)
        .filter((f) => f.endsWith('.png'))
        .sort(),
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
