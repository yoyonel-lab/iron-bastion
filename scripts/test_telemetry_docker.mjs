#!/usr/bin/env node
/**
 * Full-stack Security, Integration & E2E test for Iron Bastion telemetry using an ephemeral
 * Docker `php:8.1-apache` container (o2switch stack parity: Apache + .htaccess + PHP 8.1 + PDO SQLite)
 * paired with real headless Chrome WebGL2 + local CLI report verification.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { getFreePort, openSession, waitForGame, waitFrames, captureScreenshot, waitUntil } from './lib/cdp.mjs';
import { collectBuildVersion } from './lib/build_version.mjs';
import { buildApacheVhostConf } from './serve_telemetry_local.mjs';
import { queryTelemetrySessions, summarizeTelemetrySessions, formatTelemetryReport } from './telemetry_report.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCKER_IMAGE = process.env.TELEMETRY_PHP_IMAGE || 'php:8.1-apache';
const SCREENSHOT_DIR = process.env.TELEMETRY_SHOT_DIR || '';
const SAMPLE_WRITE_KEY = crypto.randomBytes(16).toString('hex');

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
    writeKey: SAMPLE_WRITE_KEY,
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
      gpuProfileId: 'TBDR_MOBILE',
      gpuProfileArch: 'tbdr',
      gpuProfileSource: 'renderer',
      hasMultisampledRtt: false,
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
      effectiveMsaa: 0,
      fxaa: true,
      specularAA: true,
      bloomMode: 'kawase',
      anisoActive: 1,
      giMode: 1,
      waterReflMode: 1,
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
      lastError: ' =CMD()<script>alert(1)</script>',
    },
    ...overrides,
  };
}

function assertPhpLintInContainer(containerName) {
  const files = [
    'api/telemetry.php',
    'api/replay.php',
    'api/dashboard.php',
    'api/migrate.php',
    'api/src/bootstrap.php',
    'api/src/db.php',
    'api/src/migrator.php',
    'api/src/validator.php',
    'api/src/repository.php',
    'api/src/replay_store.php',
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

async function assertHtaccessSecurity(baseUrl, containerName) {
  for (const blocked of [
    '/api/src/db.php',
    '/api/views/dashboard.php',
    '/api/migrations/001_initial_schema.sql',
    '/api/migrate.php',
    '/api/telemetry.sqlite-wal',
    '/api/telemetry.sqlite-shm',
  ]) {
    const res = await fetch(`${baseUrl}${blocked}`, { redirect: 'manual' });
    assert.equal(res.status, 403, `Expected 403 for ${blocked}, got ${res.status}`);
  }
  for (const pub of ['/api/assets/dashboard.css', '/api/assets/dashboard.js']) {
    const res = await fetch(`${baseUrl}${pub}`);
    assert.equal(res.status, 200, `Expected 200 for ${pub}, got ${res.status}`);
  }
  // Verify HTTP -> HTTPS 301 redirect is enforced inside /api/ too (non-localhost Host)
  const httpsCheck = execDocker([
    'exec',
    containerName,
    'bash',
    '-lc',
    'curl -s -o /dev/null -w "%{http_code}|%{redirect_url}" -H "Host: 2026-pydbsrt.fr" http://127.0.0.1/api/dashboard.php',
  ]);
  assert.equal(
    httpsCheck,
    '301|https://2026-pydbsrt.fr/api/dashboard.php',
    `Expected HTTPS 301 redirect on /api/dashboard.php, got ${httpsCheck}`
  );
  console.log('✔ Apache .htaccess isolation & /api/ HTTPS redirect PASS');
}

async function postTelemetry(baseUrl, body, headers = {}) {
  return fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function assertTelemetryEndpointSecurity(baseUrl) {
  assert.equal((await fetch(`${baseUrl}/api/telemetry.php`)).status, 405);

  // Fail-closed: missing Origin or cross-origin or wrong scheme/port must return 403
  const noOriginRes = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(makeSamplePayload()),
  });
  assert.equal(noOriginRes.status, 403, 'Missing Origin must be rejected (fail-closed)');
  assert.equal(
    (await postTelemetry(baseUrl, makeSamplePayload(), { Origin: 'https://evil.example' })).status,
    403
  );
  assert.equal(
    (await postTelemetry(baseUrl, makeSamplePayload(), { Origin: 'https://127.0.0.1:9999' })).status,
    403
  );

  assert.equal((await postTelemetry(baseUrl, '{broken')).status, 400);
  assert.equal((await postTelemetry(baseUrl, makeSamplePayload({ sessionId: '../bad' }))).status, 422);
  assert.equal((await postTelemetry(baseUrl, 'x'.repeat(9000))).status, 413);

  // Valid POST #1 + #2 (monotonic bestScore & resScaleMin, gameplay protected against attract overwrite)
  assert.equal((await postTelemetry(baseUrl, makeSamplePayload())).status, 204);

  const p2 = makeSamplePayload();
  p2.session.bestScore = 100;
  p2.session.maxLevel = 1;
  p2.session.maxPhase = 9;
  p2.config.resScaleMin = 65;
  p2.perf.scope = 'attract';
  p2.perf.cpuSimAvgMs = 99.9;
  p2.perf.drawCallsAvg = 999;
  assert.equal((await postTelemetry(baseUrl, p2)).status, 204);

  // Write-key ownership guard: attacker with wrong or missing writeKey cannot overwrite session
  assert.equal(
    (await postTelemetry(baseUrl, makeSamplePayload({ writeKey: 'wrong_key_0000000000000000000000' }))).status,
    403,
    'Mismatched writeKey must return 403'
  );
  const noKeyPayload = makeSamplePayload();
  delete noKeyPayload.writeKey;
  assert.equal(
    (await postTelemetry(baseUrl, noKeyPayload)).status,
    403,
    'Missing writeKey on protected session must return 403'
  );

  // Concurrency check on atomic SQLite rate limiter (zero HTTP 500 under burst)
  const burst = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      postTelemetry(
        baseUrl,
        makeSamplePayload({
          sessionId: `burst_sess_0000_${i}`,
          writeKey: `wk_burst_key_0000000000000000_${i}`,
        })
      )
    )
  );
  for (const r of burst) {
    assert.equal(r.status, 204, `Expected 204 during concurrent burst, got ${r.status}`);
  }
  console.log('✔ POST /api/telemetry.php strict Origin, writeKey guard, gameplay integrity & concurrency PASS');
}

async function assertDashboardSecurityAndExports(baseUrl, token) {
  const unauth = await fetch(`${baseUrl}/api/dashboard.php`, { redirect: 'manual' });
  assert.equal(unauth.status, 401);
  const csp = unauth.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.ok(!csp.includes('unsafe-inline'), `CSP must not allow unsafe-inline: ${csp}`);
  assert.equal(unauth.headers.get('x-frame-options'), 'DENY');
  assert.equal(unauth.headers.get('referrer-policy'), 'no-referrer');

  const badLogin = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'action=login&token=wrong_token_0000000000000000000000',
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
  const loc = goodLogin.headers.get('location') || '';
  assert.equal(loc, '/api/dashboard.php', `Unexpected redirect location: ${loc}`);
  const setCookie = goodLogin.headers.get('set-cookie') || '';
  assert.match(setCookie, /ib_dash_auth=[a-f0-9]{64}/);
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
  assert.ok(!html.includes('write_key_hash'), 'Internal write_key_hash must never be exposed in HTML');

  const jsonRes = await fetch(`${baseUrl}/api/dashboard.php?format=json&q=docker_e2e_sess_001`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(jsonRes.status, 200);
  const rawJsonText = await jsonRes.text();
  assert.ok(!rawJsonText.includes('58.799999999'), 'JSON floats should serialize cleanly');
  const parsed = JSON.parse(rawJsonText);
  assert.equal(parsed.count, 1);
  assert.equal(parsed.total, 1);
  assert.equal(parsed.truncated, false);
  const row = parsed.sessions[0];
  assert.equal(row.beacons, 2);
  assert.equal(row.best_score, 42100);
  assert.equal(row.max_level, 2);
  assert.equal(row.max_phase, 2, 'Out-of-order lower-level beacon must not overwrite max_phase');
  assert.equal(row.cpu_sim_avg_ms, 1.12, 'Attract beacon must not overwrite gameplay cpu_sim_avg_ms');
  assert.equal(row.draw_calls_avg, 44.5, 'Attract beacon must not overwrite gameplay draw_calls_avg');
  assert.equal(row.res_scale_min, 60);
  assert.equal('raw_json' in row, false);
  assert.equal('write_key_hash' in row, false);

  // CSV export neutralizes formula trigger (trimmed at ingest + leading-space guarded in ib_csv_cell)
  const csvRes = await fetch(`${baseUrl}/api/dashboard.php?format=csv&q=docker_e2e_sess_001`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.match(csvText, /'=CMD\(\)/, 'CSV formula must be prefixed with apostrophe');

  // CSRF-protected delete (bad CSRF -> 403; good CSRF -> 302 to safe script path)
  const badCsrfDel = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader },
    body: 'action=delete&csrf=invalid&session_id=docker_e2e_sess_001',
    redirect: 'manual',
  });
  assert.equal(badCsrfDel.status, 403, 'Bad CSRF on delete must return 403');

  const csrfMatch = html.match(/name="csrf" value="([a-f0-9]+)"/);
  assert.ok(csrfMatch, 'CSRF hidden input missing');
  const delOk = await fetch(`${baseUrl}/api/dashboard.php?days=7`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader },
    body: `action=delete&csrf=${csrfMatch[1]}&session_id=docker_e2e_sess_001`,
    redirect: 'manual',
  });
  assert.equal(delOk.status, 302);
  assert.equal(delOk.headers.get('location'), '/api/dashboard.php?days=7&device=all');

  // Clean up burst sessions via bearer API delete not needed; verify logout CSRF + server-side session revocation
  const badLogout = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader },
    body: 'action=logout&csrf=invalid',
    redirect: 'manual',
  });
  assert.equal(badLogout.status, 403, 'Logout with bad CSRF must return 403');

  const goodLogout = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader },
    body: `action=logout&csrf=${csrfMatch[1]}`,
    redirect: 'manual',
  });
  assert.equal(goodLogout.status, 302);

  // Replaying the revoked cookie must fail with 401!
  const replayRevoked = await fetch(`${baseUrl}/api/dashboard.php`, {
    headers: { Cookie: cookieHeader },
    redirect: 'manual',
  });
  assert.equal(replayRevoked.status, 401, 'Revoked session cookie must be rejected server-side');

  console.log('✔ Dashboard auth, revocable sessions, CSRF(403), CSV hardening & exports PASS');
}

function assertMigrationsAndStorageControls(containerName) {
  const migScript = String.raw`
    set -euo pipefail
    # 1. Legacy v1 -> v6 via CLI migrate.php up (backup + incremental auto_vacuum)
    D="/tmp/mig_v1"
    rm -rf "$D" && mkdir -p "$D"
    php <<'PHP'
<?php
$p = new PDO("sqlite:/tmp/mig_v1/telemetry.sqlite");
$p->exec(file_get_contents("/var/www/html/api/migrations/001_initial_schema.sql"));
$p->prepare("INSERT INTO sessions (session_id,first_seen_at,last_seen_at,gpu_renderer,raw_json) VALUES (?,?,?,?,?)")
  ->execute(["legacy_1", "2026-11-25T10:00:00Z", "2026-11-25T10:00:00Z", "LegacyGPU", "{}"]);
PHP
    IB_TELEMETRY_DATA_DIR="$D" php /var/www/html/api/migrate.php up >/dev/null
    IB_TELEMETRY_DATA_DIR="$D" php /var/www/html/api/migrate.php up | grep -q "Up to date"
    ls "$D"/telemetry.pre-migrate-*.sqlite.bak >/dev/null
    V1_OUT=$(php <<'PHP'
<?php
$p = new PDO("sqlite:/tmp/mig_v1/telemetry.sqlite");
$v = (int) $p->query("PRAGMA user_version")->fetchColumn();
$av = (int) $p->query("PRAGMA auto_vacuum")->fetchColumn();
$r = $p->query("SELECT * FROM sessions WHERE session_id='legacy_1'")->fetch(PDO::FETCH_ASSOC);
echo $v . ":" . $av . ":" . $r["gpu_renderer"] . ":" . (array_key_exists("write_key_hash", $r) ? 1 : 0) . ":" . (array_key_exists("raw_json", $r) ? 1 : 0);
PHP
)

    # 2. v4 -> v6 auto-migration via ib_open_db() (prevents regression of STAB-01)
    D4="/tmp/mig_v4"
    rm -rf "$D4" && mkdir -p "$D4"
    V4_OUT=$(php <<'PHP'
<?php
require "/var/www/html/api/src/db.php";
$p = ib_open_raw_db("/tmp/mig_v4");
foreach (["001_initial_schema.sql","002_hardware_enrichment.sql","003_drop_raw_json.sql","004_app_version.sql"] as $f) {
  $p->exec(file_get_contents("/var/www/html/api/migrations/$f"));
}
$p->exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
$p->exec("INSERT INTO schema_migrations VALUES (1,'001','2026-01-01'),(2,'002','2026-01-01'),(3,'003','2026-01-01'),(4,'004','2026-01-01')");
$p->exec("PRAGMA user_version = 4");
$p = null;
$p2 = ib_open_db("/tmp/mig_v4");
echo (int) $p2->query("PRAGMA user_version")->fetchColumn();
PHP
)

    # 3. Rollback guarantee on broken SQL migration (prevents regression of STAB-04)
    D_BAD="/tmp/mig_bad"
    rm -rf "$D_BAD" && mkdir -p "$D_BAD/migs"
    echo "CREATE TABLE t_ok (id INT); INVALID SQL HERE;" > "$D_BAD/migs/001_broken.sql"
    RB_OUT=$(php <<'PHP'
<?php
require "/var/www/html/api/src/db.php";
$p = ib_open_raw_db("/tmp/mig_bad");
try {
  ib_run_migrations($p, "/tmp/mig_bad/migs");
  echo "NO_THROW";
} catch (Throwable $e) {
  echo ib_table_exists($p, "t_ok") ? "LEAKED" : "ROLLED_BACK";
}
PHP
)

    # 4. FIFO prune + incremental_vacuum shrinks DB file size (prevents 507 DoS)
    D_VAC="/tmp/mig_vac"
    rm -rf "$D_VAC" && mkdir -p "$D_VAC"
    VAC_OUT=$(php <<'PHP'
<?php
require "/var/www/html/api/src/db.php";
require "/var/www/html/api/src/repository.php";
$p = ib_open_db("/tmp/mig_vac");
$p->beginTransaction();
$st = $p->prepare("INSERT INTO sessions (session_id,first_seen_at,last_seen_at,gpu_renderer) VALUES (?,?,?,?)");
for ($i = 1; $i <= 400; $i++) {
  $ts = sprintf("2026-11-25T10:%02d:%02dZ", intdiv($i, 60), $i % 60);
  $st->execute([sprintf("vac_%04d", $i), $ts, $ts, str_repeat("GPU", 30)]);
}
$p->commit();
$p->exec("PRAGMA wal_checkpoint(TRUNCATE);");
clearstatcache(true);
$b = filesize("/tmp/mig_vac/telemetry.sqlite");
ib_prune_old_sessions($p, 20);
$p->exec("PRAGMA wal_checkpoint(TRUNCATE);");
clearstatcache(true);
$a = filesize("/tmp/mig_vac/telemetry.sqlite");
echo ($a < $b) ? "SHRUNK" : "NOT_SHRUNK:$b->$a";
PHP
)

    # 5. ib_resolve_data_dir() fails closed (never falls back to /tmp) & ib_csv_cell leading-space guard
    FC_OUT=$(IB_TELEMETRY_DATA_DIR="" php <<'PHP'
<?php
require "/var/www/html/api/src/db.php";
require "/var/www/html/api/src/analytics.php";
$csvOk = ib_csv_cell(" =CMD()") === "' =CMD()" ? "CSV_OK" : "CSV_BAD";
try {
  ib_resolve_data_dir();
  echo "FELL_OPEN:" . $csvOk;
} catch (RuntimeException $e) {
  echo "FAIL_CLOSED:" . $csvOk;
}
PHP
)

    echo "V1=$V1_OUT|V4=$V4_OUT|RB=$RB_OUT|VAC=$VAC_OUT|FC=$FC_OUT"
  `;
  const out = execDocker(['exec', containerName, 'bash', '-lc', migScript]);
  assert.match(out, /V4=7/, `Expected v4->v7 auto-migration, got: ${out}`);
  assert.match(out, /V1=7:2:LegacyGPU:1:0/, `Expected v1->v7 + auto_vacuum=2, got: ${out}`);
  assert.match(out, /RB=ROLLED_BACK/, `Expected broken migration rollback, got: ${out}`);
  assert.match(out, /VAC=SHRUNK/, `Expected incremental_vacuum shrink, got: ${out}`);
  assert.match(out, /FC=FAIL_CLOSED:CSV_OK/, `Expected fail-closed data dir + CSV guard, got: ${out}`);
  console.log('✔ Migrations (v1->v7, v4->v7, rollback), incremental_vacuum & fail-closed data dir PASS');
}

async function assertSessionReplayEndpointSecurity(baseUrl, token) {
  assert.equal((await fetch(`${baseUrl}/api/replay.php`)).status, 405);

  const replayObj = {
    schema: 'iron-bastion.replay.v1',
    mode: 'user_session',
    seed: 123456,
    startLevel: 1,
    totalTicks: 120,
    events: [
      [0, 0, 0, 1],
      [60, 50, -25, 17],
    ],
    markers: [[60, 'js_error', 'sample']],
    checkpoints: [],
  };
  const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(replayObj), 'utf8'));
  const baseHeaders = {
    'Content-Type': 'application/gzip',
    Origin: baseUrl,
    'X-IB-Session-Id': 'docker_e2e_sess_001',
    'X-IB-Write-Key': SAMPLE_WRITE_KEY,
    'X-IB-Run-Index': '0',
    'X-IB-Encoding': 'gzip',
    'X-IB-Total-Ticks': '120',
    'X-IB-Keyframes': '2',
    'X-IB-Seed': '123456',
    'X-IB-Has-Error': '1',
    'X-IB-Outcome': 'GAME_OVER',
    'X-IB-Git-Sha': 'abc1234',
    'X-IB-App-Version': '0.5.0',
  };

  // Missing Origin -> 403
  const noOrigHeaders = { ...baseHeaders };
  delete noOrigHeaders.Origin;
  assert.equal(
    (await fetch(`${baseUrl}/api/replay.php`, { method: 'POST', headers: noOrigHeaders, body: gzBuf })).status,
    403
  );

  // Wrong writeKey -> 403
  assert.equal(
    (
      await fetch(`${baseUrl}/api/replay.php`, {
        method: 'POST',
        headers: { ...baseHeaders, 'X-IB-Write-Key': 'wrong_replay_key_000000000000000' },
        body: gzBuf,
      })
    ).status,
    403
  );

  // Non-gzip blob declared as gzip -> 422 (Zip-Bomb / magic-byte guard)
  assert.equal(
    (await fetch(`${baseUrl}/api/replay.php`, { method: 'POST', headers: baseHeaders, body: '{"not":"gzip"}' }))
      .status,
    422
  );

  // Oversized > 64KB -> 413
  assert.equal(
    (
      await fetch(`${baseUrl}/api/replay.php`, {
        method: 'POST',
        headers: baseHeaders,
        body: Buffer.alloc(70000, 0x1f),
      })
    ).status,
    413
  );

  // Valid upload -> 204
  assert.equal(
    (await fetch(`${baseUrl}/api/replay.php`, { method: 'POST', headers: baseHeaders, body: gzBuf })).status,
    204
  );

  // Authenticated replay list + download round-trip
  const listRes = await fetch(`${baseUrl}/api/dashboard.php?format=replays&session_id=docker_e2e_sess_001`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.count, 1);
  assert.equal(listJson.replays[0].seed, 123456);
  assert.equal(listJson.replays[0].has_error, 1);

  const rid = listJson.replays[0].id;
  // Unauthenticated download -> 401
  assert.equal((await fetch(`${baseUrl}/api/dashboard.php?action=download_replay&id=${rid}`)).status, 401);

  // Authenticated download -> exact gzip round-trip
  const dlRes = await fetch(`${baseUrl}/api/dashboard.php?action=download_replay&id=${rid}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(dlRes.status, 200);
  const dlBuf = Buffer.from(await dlRes.arrayBuffer());
  assert.deepEqual(JSON.parse(zlib.gunzipSync(dlBuf).toString('utf8')), replayObj);
  console.log('✔ POST /api/replay.php (Origin, writeKey, gzip guard, 64KB cap) & auth download PASS');
}

async function assertBearerRateLimit(baseUrl) {
  let got429 = false;
  for (let i = 0; i < 20; i++) {
    const r = await fetch(`${baseUrl}/api/dashboard.php`, {
      headers: { Authorization: 'Bearer invalid_probe_token_000000000000000000' },
      redirect: 'manual',
    });
    if (r.status === 429) {
      got429 = true;
      break;
    }
  }
  assert.equal(got429, true, 'Invalid Bearer auth attempts must trigger HTTP 429 rate limit');
  console.log('✔ Auth rate limit on Bearer probing (HTTP 429) PASS');
}

async function assertLiveBrowserDockerSqliteE2E(baseUrl, token, containerName, snapPath) {
  const s = await openSession(`${baseUrl}/index.html?telemetry=1&ref=docker_e2e`, 'docker-e2e-game', {
    width: 1280,
    height: 720,
    mobile: false,
    touch: false,
  });
  await waitForGame(s.evalJS);
  await s.evalJS(`(async () => {
    for (let i = 0; i < 40; i++) {
      document.getElementById("btn-play")?.click();
      const st = window.__IRON_BASTION__?.state;
      if (st?.started && !st?.attractMode) return;
      await new Promise((r) => setTimeout(r, 150));
    }
  })()`);
  await waitFrames(s.call, 30);
  await s.evalJS('document.getElementById("btn-settings").click()');
  await waitFrames(s.call, 4);
  await s.evalJS('window.dispatchEvent(new Event("pagehide"))');
  await new Promise((r) => setTimeout(r, 450));
  await s.close();

  const json = await (
    await fetch(`${baseUrl}/api/dashboard.php?format=json&ref=docker_e2e`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json();
  assert.equal(json.count, 1, `Expected 1 live WebGL2 session in SQLite, got ${json.count}`);
  assert.equal(json.sessions[0].ref, 'docker_e2e');
  assert.equal(json.sessions[0].perf_scope, 'gameplay');
  assert.ok(json.sessions[0].frames >= 20);
  assert.ok(json.sessions[0].gpu_renderer.length > 0);
  assert.equal(json.sessions[0].runs_started, 1);
  assert.match(json.sessions[0].app_version, /^\d+\.\d+\.\d+$/);
  assert.match(json.sessions[0].git_sha, /^[0-9a-f]{7,}$/);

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

  // Open Dashboard in real Chrome, log in via native zero-JS login form, verify Web Awesome UI & 0 CSP errors
  const dash = await openSession(
    `${baseUrl}/api/dashboard.php`,
    'docker-e2e-dash',
    { width: 1440, height: 1080, mobile: false, touch: false },
    { urlMatch: 'dashboard.php' }
  );
  await waitUntil(dash.evalJS, 'Boolean(document.querySelector(\'input[name="token"]\'))', {
    label: 'native dash login form',
    timeoutMs: 10000,
  });
  dash.errors.length = 0;
  await dash.evalJS(
    `(() => {
      const inp = document.querySelector('input[name="token"]');
      inp.value = ${JSON.stringify(token)};
      document.querySelector('button[type="submit"]').click();
    })()`
  );
  await waitUntil(
    dash.evalJS,
    'Boolean(customElements.get("wa-tab-group") && customElements.get("wa-select") && customElements.get("wa-button") && document.getElementById("dash-tabs"))',
    { label: 'wa dash unlocked', timeoutMs: 10000 }
  );
  await new Promise((r) => setTimeout(r, 300));
  const heading = await dash.evalJS('document.querySelector("h1.dash-title")?.textContent || ""');
  assert.match(heading, /Iron Bastion/);
  const hasReplaysTab = await dash.evalJS(
    'Boolean(document.querySelector(\'wa-tab[panel="replays"]\') && document.querySelector(\'wa-tab-panel[name="replays"]\'))'
  );
  assert.equal(hasReplaysTab, true, 'Dashboard must render Replays tab');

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

  const histCheck = await dash.evalJS(`(() => {
    const btn = document.querySelector('button[data-toggle-hist]');
    btn?.click();
    const row = document.getElementById(btn?.getAttribute('data-toggle-hist') || '');
    const logBtn = row?.querySelector('wa-button[data-hist-scale="log"]');
    logBtn?.click();
    return {
      opened: Boolean(row && !row.hidden),
      bars: row ? row.querySelectorAll('.hist-svg rect').length : 0,
      mode: row?.querySelector('.hist-chart')?.dataset.histScaleMode || '',
    };
  })()`);
  assert.equal(histCheck.opened, true, 'Histogram detail row should open on click');
  assert.ok(histCheck.bars >= 1, 'Histogram SVG bars missing');
  assert.equal(histCheck.mode, 'log', 'Histogram Log scale toggle failed');
  assert.equal(dash.errors.length, 0, `Dashboard had console/CSP errors: ${dash.errors.join('; ')}`);

  if (SCREENSHOT_DIR) {
    await captureScreenshot(dash.call, SCREENSHOT_DIR, 'dashboard_wa_hist_open.png');
  }
  await dash.close();
  console.log('✔ Full E2E Chrome WebGL2 -> Apache/PHP 8.1 -> SQLite -> Dashboard (0 CSP/console errors) PASS');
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
  fs.mkdirSync(dataDir, { mode: 0o700 });
  fs.writeFileSync(vhostPath, buildApacheVhostConf());
  fs.writeFileSync(
    versionPath,
    JSON.stringify(collectBuildVersion({ repoRoot: REPO_ROOT, env: 'local-docker' }), null, 2) + '\n'
  );

  const hostUid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const hostGid = typeof process.getgid === 'function' ? process.getgid() : 1000;
  const token = crypto.randomBytes(24).toString('hex');
  const port = await getFreePort();
  const containerName = `ib-tel-e2e-${process.pid}`;
  const baseUrl = `http://127.0.0.1:${port}`;
  const docRoot = process.env.TELEMETRY_DOCROOT || REPO_ROOT;

  try {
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
      '-e',
      `APACHE_RUN_USER=#${hostUid}`,
      '-e',
      `APACHE_RUN_GROUP=#${hostGid}`,
      '-v',
      `${docRoot}:/var/www/html:ro`,
      '-v',
      `${versionPath}:/run/ib-version/version.json:ro`,
      '-v',
      `${dataDir}:/data`,
      '-v',
      `${vhostPath}:/etc/apache2/sites-available/000-default.conf:ro`,
      DOCKER_IMAGE,
      'bash',
      '-lc',
      `printf 'export APACHE_RUN_USER=#%s\\nexport APACHE_RUN_GROUP=#%s\\n' '${hostUid}' '${hostGid}' >> /etc/apache2/envvars && a2enmod rewrite headers >/dev/null && exec apache2-foreground`,
    ]);

    await waitForHttpReady(baseUrl);
    assertPhpLintInContainer(containerName);
    await assertHtaccessSecurity(baseUrl, containerName);
    await assertTelemetryEndpointSecurity(baseUrl);
    await assertSessionReplayEndpointSecurity(baseUrl, token);
    await assertDashboardSecurityAndExports(baseUrl, token);
    assertMigrationsAndStorageControls(containerName);
    await assertLiveBrowserDockerSqliteE2E(baseUrl, token, containerName, path.join(dataDir, 'snap.sqlite'));
    await assertBearerRateLimit(baseUrl);

    console.log('\nALL DOCKER TELEMETRY SECURITY, INTEGRATION & E2E CHECKS PASSED.');
  } finally {
    try {
      execDocker(['exec', containerName, 'rm', '-rf', '/data/replays', '/data/snap.sqlite']);
    } catch {}
    try {
      execDocker(['rm', '-f', containerName]);
    } catch {}
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('DOCKER TELEMETRY E2E FAILED:', err);
  process.exit(1);
});
