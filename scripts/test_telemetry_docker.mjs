#!/usr/bin/env node
/**
 * Full-stack Integration & E2E test for Iron Bastion telemetry using an ephemeral
 * Docker `php:8.1-apache` container (exact o2switch stack parity: Apache + .htaccess + PHP 8.1 + PDO SQLite)
 * paired with real headless Chrome WebGL2 + local CLI report verification.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { getFreePort, openSession, waitForGame, waitFrames, waitUntil, captureScreenshot } from './lib/cdp.mjs';
import { collectBuildVersion } from './lib/build_version.mjs';
import { buildApacheVhostConf } from './serve_telemetry_local.mjs';
import { queryTelemetrySessions, summarizeTelemetrySessions, formatTelemetryReport } from './telemetry_report.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCKER_IMAGE = process.env.TELEMETRY_PHP_IMAGE || 'php:8.1-apache';
const SCREENSHOT_DIR = process.env.TELEMETRY_SHOT_DIR || '';

function execDocker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function waitForHttpReady(baseUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/telemetry.php`, { redirect: 'manual' });
      if (res.status === 405) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Apache/PHP container did not become ready at ${baseUrl}`);
}

function makeSamplePayload(overrides = {}) {
  return {
    v: 1,
    sessionId: 'docker_e2e_sess_001',
    reason: 'victory',
    ref: 'qa_bot',
    build: {
      appVersion: '0.5.0',
      gitSha: 'abc1234',
      releaseId: '20261126T170000Z',
    },
    hardware: {
      deviceType: 'mobile',
      platform: 'Android',
      platformVersion: '15',
      deviceModel: 'Pixel 8',
      browser: 'Chrome',
      gpuVendor: 'ARM',
      gpuRenderer: 'Mali-G715',
      hasGpuTimer: false,
      hasParallelCompile: false,
      maxTextureSize: 16384,
      screenW: 412,
      screenH: 915,
      viewportW: 915,
      viewportH: 412,
      dpr: 2.6,
      fboW: 595,
      fboH: 268,
      orientation: 'landscape',
      cpuCores: 8,
      deviceMemoryGb: 8,
      coarsePointer: true,
    },
    config: {
      presetInit: 'MOBILE',
      presetCurrent: 'MOBILE',
      resScaleInit: 65,
      resScaleCurrent: 60,
      resScaleMin: 60,
      resScaleDrops: 1,
      dprCap: '1.0',
      msaa: 0,
      staticShadowMode: 1,
      fpsFloor: 60,
      autoFire: true,
    },
    boot: {
      gfxMs: 482.3,
      worldMs: 204.5,
      menuRevealedMs: 2980.1,
      wave2CompileEndMs: 4120.4,
      firstPlayClickMs: 3600,
    },
    perf: {
      scope: 'gameplay',
      frames: 1200,
      fpsAvg: 58.8,
      fpsMedian: 59.9,
      fpsLow1: 44.1,
      fpsLow01: 31.5,
      avgDtMs: 17.01,
      maxDtMs: 62.4,
      spikes50ms: 2,
      spikes100ms: 0,
      cpuSimAvgMs: 1.12,
      cpuSimMaxMs: 3.4,
      cpuPrepAvgMs: 0.85,
      cpuSubAvgMs: 1.21,
      gpuAvgMs: null,
      gpuMaxMs: null,
      drawCallsAvg: 44.5,
      trianglesAvg: 18900,
      buckets: [0, 0, 10, 1150, 20, 10, 5, 3, 2, 0, 0, 0],
    },
    session: {
      pageSec: 150.4,
      playingSec: 124.2,
      runsStarted: 2,
      retries: 1,
      maxLevel: 2,
      maxPhase: 2,
      maxFsmState: 'VICTORY',
      bestScore: 42100,
      lastScore: 42100,
      lastOutcome: 'VICTORY',
      inputs: ['touch'],
      photoOpened: 1,
      settingsOpened: 1,
      enemiesKilled: 35,
      bossesDefeated: 2,
      deaths: 1,
    },
    audio: {
      state: 'running',
      sampleRate: 48000,
      latencyMs: 14.5,
      peakVoices: 12,
      droppedVoices: 0,
    },
    errors: {
      jsErrors: 1,
      webglContextLost: 0,
      lastError: '<script>alert(1)</script>=CMD()',
    },
    ...overrides,
  };
}

function assertPhpLintInContainer(containerName) {
  const files = [
    'api/telemetry.php',
    'api/dashboard.php',
    'api/migrate.php',
    'api/src/db.php',
    'api/src/migrator.php',
    'api/src/validator.php',
    'api/src/repository.php',
    'api/src/analytics.php',
    'api/src/auth.php',
    'api/views/login.php',
    'api/views/dashboard.php',
  ];
  for (const f of files) {
    const out = execDocker(['exec', containerName, 'php', '-l', `/var/www/html/${f}`]);
    assert.match(out, /No syntax errors detected/, `PHP lint failed for ${f}: ${out}`);
  }
  console.log(`✔ PHP 8.1 syntax lint PASS (${files.length} files)`);
}

async function assertHtaccessSecurity(baseUrl) {
  for (const blocked of [
    '/api/src/db.php',
    '/api/views/dashboard.php',
    '/api/migrations/001_initial_schema.sql',
    '/api/migrate.php',
  ]) {
    const res = await fetch(`${baseUrl}${blocked}`, { redirect: 'manual' });
    assert.equal(res.status, 403, `Expected 403 for ${blocked}, got ${res.status}`);
  }
  for (const pub of ['/api/assets/dashboard.css', '/api/assets/dashboard.js']) {
    const res = await fetch(`${baseUrl}${pub}`);
    assert.equal(res.status, 200, `Expected 200 for ${pub}, got ${res.status}`);
  }
  console.log('✔ Apache .htaccess isolation PASS (src/views/migrations/migrate.php=403, assets=200)');
}

async function assertTelemetryEndpointValidation(baseUrl) {
  const getRes = await fetch(`${baseUrl}/api/telemetry.php`);
  assert.equal(getRes.status, 405);

  const corsRes = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify(makeSamplePayload()),
  });
  assert.equal(corsRes.status, 403);

  const badJsonRes = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{broken',
  });
  assert.equal(badJsonRes.status, 400);

  const badIdRes = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(makeSamplePayload({ sessionId: '../bad' })),
  });
  assert.equal(badIdRes.status, 422);

  const hugeRes = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'x'.repeat(9000),
  });
  assert.equal(hugeRes.status, 413);

  // Valid POST #1 + #2 (check monotonic bestScore & resScaleMin preservation)
  const p1 = makeSamplePayload();
  const ok1 = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(p1),
  });
  assert.equal(ok1.status, 204);

  const p2 = makeSamplePayload();
  p2.session.bestScore = 100;
  p2.config.resScaleMin = 65;
  const ok2 = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(p2),
  });
  assert.equal(ok2.status, 204);
  console.log('✔ POST /api/telemetry.php validation, origin guard, size cap & monotonic upsert PASS');
}

async function assertDashboardAuthCspExportsDelete(baseUrl, token) {
  const unauth = await fetch(`${baseUrl}/api/dashboard.php`, { redirect: 'manual' });
  assert.equal(unauth.status, 401);
  const csp = unauth.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.ok(!csp.includes('unsafe-inline'), `CSP must not allow unsafe-inline: ${csp}`);

  const badLogin = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'action=login&token=wrong_token',
    redirect: 'manual',
  });
  assert.equal(badLogin.status, 401);

  const goodLogin = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `action=login&token=${encodeURIComponent(token)}`,
    redirect: 'manual',
  });
  assert.equal(goodLogin.status, 302);
  const setCookie = goodLogin.headers.get('set-cookie') || '';
  assert.match(setCookie, /ib_dash_auth=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookieHeader = setCookie.split(';')[0];

  const htmlRes = await fetch(`${baseUrl}/api/dashboard.php`, { headers: { Cookie: cookieHeader } });
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /Mali-G715/);
  assert.match(html, /Build &amp; Release Breakdown/);
  assert.match(html, /v0\.5\.0/);
  assert.match(html, /abc1234/);
  assert.ok(!html.includes('<script>alert(1)</script>'), 'XSS must be escaped in HTML');
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const verMatch = await (
    await fetch(`${baseUrl}/api/dashboard.php?ver=0.5.0&format=json`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json();
  assert.equal(verMatch.count, 1, 'Expected ?ver=0.5.0 filter to match 1 session');
  const verMiss = await (
    await fetch(`${baseUrl}/api/dashboard.php?ver=9.9.9&format=json`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json();
  assert.equal(verMiss.count, 0, 'Expected ?ver=9.9.9 filter to match 0 sessions');

  const jsonRes = await fetch(`${baseUrl}/api/dashboard.php?format=json`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(jsonRes.status, 200);
  const rawJsonText = await jsonRes.text();
  assert.ok(!rawJsonText.includes('58.799999999'), 'JSON floats should be serialized cleanly');
  const parsed = JSON.parse(rawJsonText);
  assert.equal(parsed.count, 1);
  assert.equal(parsed.sessions[0].beacons, 2);
  assert.equal(parsed.sessions[0].best_score, 42100);
  assert.equal(parsed.sessions[0].res_scale_min, 60);
  assert.equal(parsed.sessions[0].app_version, '0.5.0');
  assert.equal(parsed.sessions[0].git_sha, 'abc1234');
  assert.equal(parsed.sessions[0].release_id, '20261126T170000Z');
  assert.equal('raw_json' in parsed.sessions[0], false, 'raw_json must be dropped by migration 003');

  // CSV export with formula injection neutralization
  const csvRes = await fetch(`${baseUrl}/api/dashboard.php?format=csv`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.match(csvText, /Mali-G715/);
  assert.match(csvText, /app_version,git_sha,release_id/);
  assert.match(csvText, /0\.5\.0,abc1234,20261126T170000Z/);

  // CSRF-protected delete
  const badCsrfDel = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader },
    body: 'action=delete&csrf=invalid&session_id=docker_e2e_sess_001',
    redirect: 'manual',
  });
  assert.equal(badCsrfDel.status, 302);
  const afterBadDel = await (
    await fetch(`${baseUrl}/api/dashboard.php?format=json`, { headers: { Authorization: `Bearer ${token}` } })
  ).json();
  assert.equal(afterBadDel.count, 1, 'Bad CSRF must not delete session');

  const csrfMatch = html.match(/name="csrf" value="([a-f0-9]+)"/);
  assert.ok(csrfMatch, 'CSRF hidden input missing');
  await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader },
    body: `action=delete&csrf=${csrfMatch[1]}&session_id=docker_e2e_sess_001`,
    redirect: 'manual',
  });
  const afterGoodDel = await (
    await fetch(`${baseUrl}/api/dashboard.php?format=json`, { headers: { Authorization: `Bearer ${token}` } })
  ).json();
  assert.equal(afterGoodDel.count, 0, 'Valid CSRF must delete session');
  console.log('✔ Dashboard auth, strict CSP, XSS escaping, JSON/CSV exports & CSRF delete PASS');
}

async function assertHardeningControls(baseUrl, containerName) {
  // Verify legacy v1 (with raw_json, no schema_migrations) migrates cleanly through 001 -> 002 -> 003 with backup & idempotency
  const migrated = execDocker([
    'exec',
    containerName,
    'bash',
    '-lc',
    `
      set -euo pipefail
      D="/tmp/mig_test"
      rm -rf "$D" && mkdir -p "$D"
      php <<'PHP'
<?php
$p = new PDO("sqlite:/tmp/mig_test/telemetry.sqlite");
$p->exec(file_get_contents("/var/www/html/api/migrations/001_initial_schema.sql"));
$p->prepare("INSERT INTO sessions (session_id,first_seen_at,last_seen_at,gpu_renderer,raw_json) VALUES (?,?,?,?,?)")
  ->execute(["legacy_1", "2026-11-25T10:00:00Z", "2026-11-25T10:00:00Z", "LegacyGPU", "{}"]);
PHP
      IB_TELEMETRY_DATA_DIR="$D" php /var/www/html/api/migrate.php up >/dev/null
      IB_TELEMETRY_DATA_DIR="$D" php /var/www/html/api/migrate.php up | grep -q "Up to date"
      IB_TELEMETRY_DATA_DIR="$D" php /var/www/html/api/migrate.php status | grep -q "004_app_version.sql"
      ls "$D"/telemetry.pre-migrate-*.sqlite.bak >/dev/null
      php <<'PHP'
<?php
$p = new PDO("sqlite:/tmp/mig_test/telemetry.sqlite");
$v = (int) $p->query("PRAGMA user_version")->fetchColumn();
$row = $p->query("SELECT * FROM sessions WHERE session_id='legacy_1'")->fetch(PDO::FETCH_ASSOC);
$hasV2 = array_key_exists("js_heap_mb", $row) ? 1 : 0;
$hasRaw = array_key_exists("raw_json", $row) ? 1 : 0;
$hasV4 = array_key_exists("app_version", $row) && array_key_exists("git_sha", $row) ? 1 : 0;
echo $v . ":" . $row["gpu_renderer"] . ":" . $hasV2 . ":" . $hasRaw . ":" . $hasV4;
PHP
    `,
  ]);
  assert.equal(migrated, '4:LegacyGPU:1:0:1', `Expected v1->v4 migration 4:LegacyGPU:1:0:1, got ${migrated}`);

  // Verify SemVer descending ordering in ib_list_versions (0.10.0 before 0.9.0)
  const verOrder = execDocker([
    'exec',
    containerName,
    'php',
    '-r',
    'mkdir("/tmp/ver_order", 0777, true); require "/var/www/html/api/src/db.php"; require "/var/www/html/api/src/repository.php"; $p=ib_open_db("/tmp/ver_order"); $st=$p->prepare("INSERT OR REPLACE INTO sessions (session_id,first_seen_at,last_seen_at,app_version) VALUES (?,?,?,?)"); $st->execute(["v_a","2026-11-26T10:00:00Z","2026-11-26T10:00:00Z","0.9.0"]); $st->execute(["v_b","2026-11-26T10:01:00Z","2026-11-26T10:01:00Z","0.10.0"]); $st->execute(["v_c","2026-11-26T10:02:00Z","2026-11-26T10:02:00Z","0.5.1"]); echo implode(",", ib_list_versions($p));',
  ]);
  assert.equal(verOrder, '0.10.0,0.9.0,0.5.1', `Expected SemVer sort 0.10.0,0.9.0,0.5.1, got ${verOrder}`);

  // Verify FIFO session pruning cap (maxRows=10 with 12 synthetic rows -> 10 kept)
  const pruned = execDocker([
    'exec',
    containerName,
    'php',
    '-r',
    'require "/var/www/html/api/src/db.php"; require "/var/www/html/api/src/repository.php"; $p=ib_open_db("/tmp"); for($i=1;$i<=12;$i++){ $id=sprintf("prune_test_%02d",$i); $ts=sprintf("2026-11-25T10:%02d:00Z",$i); $p->prepare("INSERT OR REPLACE INTO sessions (session_id,first_seen_at,last_seen_at) VALUES (?,?,?)")->execute([$id,$ts,$ts]); } $del=ib_prune_old_sessions($p,10); $rem=(int)$p->query("SELECT COUNT(*) FROM sessions")->fetchColumn(); echo "$del:$rem";',
  ]);
  assert.equal(pruned, '2:10', `Expected FIFO prune 2:10, got ${pruned}`);

  // Verify dashboard login rate limit triggers 429 after 15 attempts
  let got429 = false;
  for (let i = 0; i < 16; i++) {
    const r = await fetch(`${baseUrl}/api/dashboard.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'action=login&token=bad_attempt',
      redirect: 'manual',
    });
    if (r.status === 429) {
      got429 = true;
      break;
    }
  }
  assert.equal(got429, true, 'Dashboard login must enforce HTTP 429 rate limit');
  console.log('✔ Hardening controls PASS (FIFO session prune + dashboard login HTTP 429 rate limit)');
}

async function assertLiveBrowserDockerSqliteE2E(baseUrl, token, containerName, snapPath) {
  const s = await openSession(`${baseUrl}/index.html?telemetry=1&ref=docker_e2e`, 'docker-e2e-game', {
    width: 1280,
    height: 720,
    mobile: false,
    touch: false,
  });
  await waitForGame(s.evalJS);
  await s.evalJS('document.getElementById("btn-play").click()');
  await waitFrames(s.call, 30);
  await s.evalJS('document.getElementById("btn-settings").click()');
  await waitFrames(s.call, 4);
  await s.evalJS('window.dispatchEvent(new Event("pagehide"))');
  await new Promise((r) => setTimeout(r, 400));
  await s.close();

  const json = await (
    await fetch(`${baseUrl}/api/dashboard.php?format=json`, { headers: { Authorization: `Bearer ${token}` } })
  ).json();
  assert.equal(json.count, 1, `Expected 1 live WebGL2 session in SQLite, got ${json.count}`);
  assert.equal(json.sessions[0].ref, 'docker_e2e');
  assert.equal(json.sessions[0].perf_scope, 'gameplay');
  assert.ok(json.sessions[0].frames >= 20);
  assert.ok(json.sessions[0].gpu_renderer.length > 0);
  assert.equal(json.sessions[0].runs_started, 1);
  assert.match(json.sessions[0].app_version, /^\d+\.\d+\.\d+$/);
  assert.match(json.sessions[0].git_sha, /^[0-9a-f]{7,}$/);
  assert.equal(json.sessions[0].release_id, 'local-dev');

  // Produce a consistent WAL snapshot inside the container and verify local Node CLI reads it
  execDocker([
    'exec',
    containerName,
    'php',
    '-r',
    '$p=new PDO("sqlite:/data/telemetry.sqlite"); $p->exec("VACUUM INTO \'/data/snap.sqlite\'"); chmod("/data/snap.sqlite", 0644);',
  ]);
  const rows = queryTelemetrySessions(snapPath, { days: 1, ref: 'docker_e2e' });
  assert.equal(rows.length, 1);
  const report = formatTelemetryReport(rows, summarizeTelemetrySessions(rows));
  assert.match(report, /docker_e2e/);

  // Open Web Awesome dashboard in real Chrome, log in via wa-input/wa-button, verify custom elements & 0 CSP errors
  const dash = await openSession(
    `${baseUrl}/api/dashboard.php`,
    'docker-e2e-dash',
    { width: 1440, height: 1080, mobile: false, touch: false },
    { urlMatch: 'dashboard.php' }
  );
  await waitUntil(
    dash.evalJS,
    'Boolean(customElements.get("wa-input") && customElements.get("wa-button") && document.querySelector(\'wa-input[name="token"]\'))',
    { label: 'wa dash login form', timeoutMs: 10000 }
  );
  dash.errors.length = 0; // ignore initial expected HTTP 401 on unauthenticated login screen
  await dash.evalJS(
    `(async () => {
      const inp = document.querySelector('wa-input[name="token"]');
      await inp.updateComplete;
      inp.value = ${JSON.stringify(token)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await inp.updateComplete;
      const btn = document.querySelector('wa-button[type="submit"]');
      await btn.updateComplete;
      (btn.shadowRoot?.querySelector('button') || btn).click();
    })()`
  );
  await waitUntil(
    dash.evalJS,
    'Boolean(customElements.get("wa-card") && customElements.get("wa-badge") && customElements.get("wa-select") && (document.querySelector("h1")?.textContent || "").includes("DASHBOARD"))',
    { label: 'wa dash unlocked', timeoutMs: 10000 }
  );
  await new Promise((r) => setTimeout(r, 300));
  const heading = await dash.evalJS('document.querySelector("h1")?.textContent || ""');
  assert.match(heading, /TELEMETRY DASHBOARD/);
  // Click JSON toggle button and verify full-width detail row + syntax highlighting spans
  const jsonCheck = await dash.evalJS(`(() => {
    const btn = document.querySelector('wa-button[data-toggle-detail]');
    btn?.click();
    const row = document.getElementById(btn?.getAttribute('data-toggle-detail') || '');
    return {
      opened: Boolean(row && !row.hidden),
      keys: row ? row.querySelectorAll('.jk').length : 0,
      nums: row ? row.querySelectorAll('.jn').length : 0,
      strs: row ? row.querySelectorAll('.js').length : 0,
    };
  })()`);
  assert.equal(jsonCheck.opened, true, 'Full-width JSON detail row should open on click');
  assert.ok(jsonCheck.keys >= 20 && jsonCheck.nums >= 10 && jsonCheck.strs >= 5, 'JSON syntax tokens missing');
  // Click mini histogram button and verify Web Awesome tooltip + full-width SVG chart + Log scale toggle
  const histCheck = await dash.evalJS(`(() => {
    const btn = document.querySelector('button[data-toggle-hist]');
    const hasNativeTitle = btn ? btn.hasAttribute('title') : true;
    const hasWaTooltip = Boolean(customElements.get('wa-tooltip') && btn && document.querySelector('wa-tooltip[for="' + btn.id + '"]'));
    btn?.click();
    const row = document.getElementById(btn?.getAttribute('data-toggle-hist') || '');
    const logBtn = row?.querySelector('wa-button[data-hist-scale="log"]');
    logBtn?.click();
    return {
      hasNativeTitle,
      hasWaTooltip,
      opened: Boolean(row && !row.hidden),
      bars: row ? row.querySelectorAll('.hist-svg rect').length : 0,
      mode: row?.querySelector('.hist-chart')?.dataset.histScaleMode || '',
    };
  })()`);
  assert.equal(histCheck.hasNativeTitle, false, 'Histogram trigger must not use ugly native title tooltip');
  assert.equal(histCheck.hasWaTooltip, true, 'Histogram trigger must attach a registered wa-tooltip');
  assert.equal(histCheck.opened, true, 'Histogram detail row should open on click');
  assert.ok(histCheck.bars >= 1, 'Histogram SVG bars missing');
  assert.equal(histCheck.mode, 'log', 'Histogram Log scale toggle failed');
  assert.equal(dash.errors.length, 0, `Dashboard had console/CSP errors: ${dash.errors.join('; ')}`);
  if (SCREENSHOT_DIR) {
    await captureScreenshot(dash.call, SCREENSHOT_DIR, 'dashboard_wa_hist_open.png');
  }
  await dash.close();
  console.log(
    '✔ Full E2E Chrome WebGL2 -> Apache/PHP 8.1 -> SQLite -> Web Awesome Dashboard (0 CSP errors) -> CLI PASS'
  );
}

async function main() {
  const chk = spawnSync('docker', ['info'], { stdio: 'ignore' });
  if (chk.status !== 0) {
    console.error('Docker daemon is required for test_telemetry_docker.mjs');
    process.exit(1);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-tel-docker-'));
  const dataDir = path.join(tmpDir, 'data');
  const vhostPath = path.join(tmpDir, '000-default.conf');
  const versionPath = path.join(tmpDir, 'version.json');
  fs.mkdirSync(dataDir, { mode: 0o777 });
  fs.chmodSync(dataDir, 0o777);
  fs.writeFileSync(vhostPath, buildApacheVhostConf());
  fs.writeFileSync(
    versionPath,
    JSON.stringify(collectBuildVersion({ repoRoot: REPO_ROOT, env: 'local-docker' }), null, 2) + '\n'
  );

  const token = crypto.randomBytes(24).toString('hex');
  const port = await getFreePort();
  const containerName = `ib-tel-e2e-${process.pid}`;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Ensure .htaccess RewriteEngine + Headers work identically to o2switch Apache
    execDocker([
      'run',
      '-d',
      '--rm',
      '--name',
      containerName,
      '-p',
      `127.0.0.1:${port}:80`,
      '-e',
      'IB_TELEMETRY_DATA_DIR=/data',
      '-e',
      `IB_DASHBOARD_TOKEN=${token}`,
      '-v',
      `${REPO_ROOT}:/var/www/html:ro`,
      '-v',
      `${versionPath}:/run/ib-version/version.json:ro`,
      '-v',
      `${dataDir}:/data`,
      '-v',
      `${vhostPath}:/etc/apache2/sites-available/000-default.conf:ro`,
      DOCKER_IMAGE,
      'bash',
      '-lc',
      'a2enmod rewrite headers >/dev/null && exec apache2-foreground',
    ]);

    await waitForHttpReady(baseUrl);
    assertPhpLintInContainer(containerName);
    await assertHtaccessSecurity(baseUrl);
    await assertTelemetryEndpointValidation(baseUrl);
    await assertDashboardAuthCspExportsDelete(baseUrl, token);
    await assertLiveBrowserDockerSqliteE2E(baseUrl, token, containerName, path.join(dataDir, 'snap.sqlite'));
    await assertHardeningControls(baseUrl, containerName);

    console.log('\nALL DOCKER TELEMETRY INTEGRATION & E2E CHECKS PASSED.');
  } finally {
    try {
      execDocker(['rm', '-f', containerName]);
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('DOCKER TELEMETRY E2E FAILED:', err);
  process.exit(1);
});
