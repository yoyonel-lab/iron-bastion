import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

import {
  encodeReplayBinary,
  compressReplayBinary,
  decompressReplayBinary,
  LIVE_FLAG,
  SIM_COMPAT_VERSION,
} from '../src/core/replayFormat.js';
import { getMinCanonicalVictoryTicks, RUN_MODE } from '../src/core/transitionContract.js';
import fs from 'node:fs';
import path from 'node:path';
import { startLocalApiSandbox } from '../scripts/lib/docker_api_sandbox.mjs';
import { buildNonRootExecArgs } from '../scripts/lib/docker_apache.mjs';

function execSandboxDocker(containerName, cmdArgs) {
  return execFileSync('docker', buildNonRootExecArgs(containerName, cmdArgs), { encoding: 'utf8' });
}

function buildSyntheticRecording({
  seed = 1337,
  startLevel = 1,
  totalTicks = 3600,
  simVersion = 1,
  buildVersion = '0.5.0',
  commitShort = 'abc1234',
  finalScore = 42500,
  endFsm = 'VICTORY',
  gpuProfile = 'TBDR_MOBILE',
  debrisBudgetMode = 'desktop',
} = {}) {
  const sx = new Int16Array(totalTicks);
  const sy = new Int16Array(totalTicks);
  const boost = new Uint8Array(totalTicks);
  const brake = new Uint8Array(totalTicks);
  const flags = new Uint16Array(totalTicks);
  for (let i = 0; i < totalTicks; i++) {
    sx[i] = Math.round(Math.sin(i * 0.03 + seed) * 16000);
    sy[i] = Math.round(Math.cos(i * 0.02 + seed) * 12000);
    boost[i] = i % 180 < 30 ? 255 : 0;
    brake[i] = i % 240 < 15 ? 180 : 0;
    flags[i] = LIVE_FLAG.FIRE | (i % 90 === 0 ? LIVE_FLAG.ROLL_L : 0);
  }
  return {
    seed,
    startLevel,
    tickHz: 60,
    debrisBudgetMode,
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
      recordedAt: '2026-12-03T10:00:00.000Z',
    },
  };
}

async function uploadReplay(
  baseUrl,
  {
    bytes,
    playerToken,
    runId,
    sessionId = '',
    writeKey = '',
    deviceType = 'desktop',
    gpuProfile = '',
    origin = baseUrl,
    filename = 'run.ibr2',
  }
) {
  const form = new FormData();
  form.set('player_token', playerToken);
  form.set('run_id', runId);
  if (sessionId) form.set('session_id', sessionId);
  if (writeKey) form.set('write_key', writeKey);
  if (deviceType) form.set('device_type', deviceType);
  if (gpuProfile) form.set('gpu_profile', gpuProfile);
  form.set('replay', new Blob([bytes], { type: 'application/octet-stream' }), filename);

  const headers = {};
  if (origin !== null) headers.Origin = origin;

  return fetch(`${baseUrl}/api/replays.php`, {
    method: 'POST',
    headers,
    body: form,
  });
}

function listContainerBlobs(containerName) {
  const out = execSandboxDocker(containerName, [
    'php',
    '-r',
    '$files = glob("/data/replays/*/*.ibr2") ?: []; sort($files); echo json_encode($files);',
  ]).trim();
  return JSON.parse(out || '[]');
}

function statContainerBlob(containerName, sha256) {
  const out = execSandboxDocker(containerName, [
    'php',
    '-r',
    `$p = "/data/replays/" . substr($argv[1], 0, 2) . "/" . $argv[1] . ".ibr2"; echo json_encode(["exists" => is_file($p), "mode" => is_file($p) ? (fileperms($p) & 0777) : 0]);`,
    sha256,
  ]).trim();
  return JSON.parse(out);
}

test('replays API full security, isolation, dedup, admin access & latency benchmark (Docker PHP 8.3)', async () => {
  // Rate-limit counts all POSTs (including validation rejects); 80 leaves ample headroom for ~26 functional/bench POSTs.
  const sandbox = await startLocalApiSandbox({
    label: 'replays-main',
    env: { IB_REPLAY_UPLOAD_RATE_MAX: '80' },
  });

  try {
    const { baseUrl, token: adminToken, cookie: adminCookie, containerName } = sandbox;
    const playerA = crypto.randomBytes(32).toString('hex');
    const playerB = crypto.randomBytes(32).toString('hex');

    // 0. Unauthenticated probes & .htaccess isolation
    assert.equal((await fetch(`${baseUrl}/api/replays.php`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/replays.php?action=list`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/replays.php?action=list&scope=admin`)).status, 401);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/replays.php?action=list&scope=admin`, {
          headers: { Authorization: 'Bearer invalid_admin_token_0000000000000000' },
        })
      ).status,
      401
    );
    for (const blocked of ['/api/replays/test.ibr2', '/test.ibr2', '/iron-bastion-data/replays/test.ibr2']) {
      const r = await fetch(`${baseUrl}${blocked}`, { redirect: 'manual' });
      assert.equal(r.status, 403, `Expected 403 for ${blocked}, got ${r.status}`);
    }

    // Seed a write-key-protected telemetry session to test cross-session write_key guard
    const protectedSessId = 'replay_wk_sess_001';
    const protectedWriteKey = crypto.randomBytes(16).toString('hex');
    const telRes = await fetch(`${baseUrl}/api/telemetry.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        v: 1,
        sessionId: protectedSessId,
        writeKey: protectedWriteKey,
        reason: 'victory',
        build: { appVersion: '0.5.0', gitSha: 'abc1234' },
        hardware: { deviceType: 'mobile', gpuProfileId: 'TBDR_MOBILE' },
      }),
    });
    assert.equal(telRes.status, 204);

    // Build realistic 60-second IBR2 gzip payload
    const recA = buildSyntheticRecording({
      seed: 1001,
      startLevel: 1,
      totalTicks: 3600,
      simVersion: 1,
      finalScore: 55100,
      endFsm: 'VICTORY',
      gpuProfile: 'TBDR_MOBILE',
    });
    const rawA = encodeReplayBinary(recA);
    const gzA = await compressReplayBinary(recA);
    const shaA = crypto.createHash('sha256').update(gzA).digest('hex');

    // 1. Validation negatives: missing Origin, corrupted magic, bad CRC32, oversize, zip-bomb, bad write_key
    assert.equal(
      (await uploadReplay(baseUrl, { bytes: gzA, playerToken: playerA, runId: 'run_no_origin_1', origin: null }))
        .status,
      403
    );
    assert.equal(
      (
        await uploadReplay(baseUrl, {
          bytes: gzA,
          playerToken: playerA,
          runId: 'run_evil_origin_1',
          origin: 'https://evil.example',
        })
      ).status,
      403
    );

    const badMagic = new Uint8Array(rawA);
    badMagic[0] = 0x58; // 'XBR2'
    assert.equal(
      (await uploadReplay(baseUrl, { bytes: badMagic, playerToken: playerA, runId: 'run_bad_magic_1' })).status,
      422
    );

    const badCrc = new Uint8Array(rawA);
    badCrc[badCrc.length - 1] ^= 0xff;
    assert.equal(
      (await uploadReplay(baseUrl, { bytes: badCrc, playerToken: playerA, runId: 'run_bad_crc_1' })).status,
      422
    );

    // Exact size boundary: 512 KiB + 1 -> 413; exact 512 KiB valid raw IBR2 (32 + 65532*8 = 524288) -> 201
    const overByOne = Buffer.alloc(512 * 1024 + 1, 0x41);
    assert.equal(
      (await uploadReplay(baseUrl, { bytes: overByOne, playerToken: playerA, runId: 'run_oversize_1' })).status,
      413
    );

    const exactTicks = (512 * 1024 - 32) / 8; // 65532 ticks -> 524288 bytes exact with empty meta
    const exactBoundaryRaw = encodeReplayBinary({
      seed: 7777,
      startLevel: 1,
      tickHz: 60,
      totalTicks: exactTicks,
      sx: new Int16Array(exactTicks),
      sy: new Int16Array(exactTicks),
      boost: new Uint8Array(exactTicks),
      brake: new Uint8Array(exactTicks),
      flags: new Uint16Array(exactTicks),
      meta: null,
    });
    assert.equal(exactBoundaryRaw.byteLength, 512 * 1024, 'Exact boundary payload must be 524288 bytes');
    const boundaryRes = await uploadReplay(baseUrl, {
      bytes: exactBoundaryRaw,
      playerToken: playerB,
      runId: 'run_exact_512kib',
      deviceType: 'desktop',
    });
    assert.equal(boundaryRes.status, 201, 'Exact 512 KiB valid IBR2 payload must succeed (<= boundary)');
    const boundaryJson = await boundaryRes.json();
    assert.equal(boundaryJson.replay.is_gzip, false, 'Raw uncompressed IBR2 must record is_gzip=false');
    assert.equal(boundaryJson.replay.size_bytes, 512 * 1024);

    // Raw uncompressed download round-trip
    const boundaryDl = await fetch(`${baseUrl}/api/replays.php?action=download&id=${boundaryJson.replay.id}`, {
      headers: { 'X-IB-Player-Token': playerB },
    });
    assert.equal(boundaryDl.status, 200);
    const boundaryDecoded = await decompressReplayBinary(new Uint8Array(await boundaryDl.arrayBuffer()));
    assert.equal(boundaryDecoded.totalTicks, exactTicks);
    assert.equal(boundaryDecoded.seed, 7777);

    // Clean up boundary fixture via admin CSRF later? Delete via Bearer + CSRF now so subsequent counts stay exact
    const dashHtmlPre = await (
      await fetch(`${baseUrl}/api/dashboard.php`, { headers: { Cookie: adminCookie } })
    ).text();
    const csrfPre = dashHtmlPre.match(/name="csrf" value="([a-f0-9]+)"/)[1];
    assert.equal(
      (
        await fetch(`${baseUrl}/api/replays.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
          body: `action=delete&csrf=${csrfPre}&id=${boundaryJson.replay.id}`,
        })
      ).status,
      200
    );

    // Zip-bomb (6 MiB zeros compresses to ~6 KiB gzip, exceeds 4 MiB raw anti-zip-bomb limit)
    const zipBomb = zlib.gzipSync(Buffer.alloc(6 * 1024 * 1024, 0));
    assert.ok(zipBomb.length < 32 * 1024, 'Zip-bomb sample must fit under upload cap');
    assert.equal(
      (await uploadReplay(baseUrl, { bytes: zipBomb, playerToken: playerA, runId: 'run_zipbomb_1' })).status,
      413,
      'Zip-bomb exceeding 4 MiB decompressed must return 413'
    );

    // Write-key mismatch on protected session -> 403
    assert.equal(
      (
        await uploadReplay(baseUrl, {
          bytes: gzA,
          playerToken: playerA,
          runId: 'run_bad_wk_1',
          sessionId: protectedSessId,
          writeKey: 'wrong_write_key_0000000000000000',
        })
      ).status,
      403
    );

    // 2. Valid upload for Player A (gzip, linked to protected session with valid write_key)
    const tPost0 = performance.now();
    const upARes = await uploadReplay(baseUrl, {
      bytes: gzA,
      playerToken: playerA,
      runId: 'run_playerA_001',
      sessionId: protectedSessId,
      writeKey: protectedWriteKey,
      deviceType: 'mobile',
      gpuProfile: 'TBDR_MOBILE',
    });
    const firstPostMs = performance.now() - tPost0;
    assert.equal(upARes.status, 201);
    const upAJson = await upARes.json();
    assert.equal(upAJson.ok, true);
    assert.equal(upAJson.created, true);
    assert.equal(upAJson.deduped_blob, false);
    assert.equal(upAJson.replay.sha256, shaA);
    assert.equal(upAJson.replay.score, 55100);
    assert.equal(upAJson.replay.sim_version, 1);
    assert.equal(upAJson.replay.sector_id, 1);
    assert.equal(upAJson.replay.duration_ms, 60000);
    assert.equal(upAJson.replay.gpu_profile, 'TBDR_MOBILE');
    assert.equal('player_hash' in upAJson.replay, false, 'player_hash must never be leaked');

    // Verify off-webroot file exists with 0600 permissions
    const statA = statContainerBlob(containerName, shaA);
    assert.equal(statA.exists, true, 'Blob must exist outside webroot under /data/replays/<aa>/<sha256>.ibr2');
    assert.equal(statA.mode, 0o600, 'Blob file permissions must be 0600');

    // 3. Idempotent retry same run_id + same player -> 200; cross-player same run_id -> 403
    const retryRes = await uploadReplay(baseUrl, {
      bytes: gzA,
      playerToken: playerA,
      runId: 'run_playerA_001',
    });
    assert.equal(retryRes.status, 200);
    const retryJson = await retryRes.json();
    assert.equal(retryJson.created, false);
    assert.equal(retryJson.replay.id, upAJson.replay.id);

    const hijackRes = await uploadReplay(baseUrl, {
      bytes: gzA,
      playerToken: playerB,
      runId: 'run_playerA_001',
    });
    assert.equal(hijackRes.status, 403, 'Cross-player run_id overwrite must return 403');

    // Parallel idempotency race: 2 simultaneous POSTs on the same run_id must resolve cleanly (201 + 200, 0 SQLite lock error)
    const [race1, race2] = await Promise.all([
      uploadReplay(baseUrl, { bytes: gzA, playerToken: playerA, runId: 'run_parallel_idem_01' }),
      uploadReplay(baseUrl, { bytes: gzA, playerToken: playerA, runId: 'run_parallel_idem_01' }),
    ]);
    const raceStatuses = [race1.status, race2.status].sort((a, b) => a - b);
    assert.deepEqual(
      raceStatuses,
      [200, 201],
      `Parallel idempotency race expected [200, 201], got ${raceStatuses}`
    );
    const [raceJ1, raceJ2] = await Promise.all([race1.json(), race2.json()]);
    assert.equal(raceJ1.replay.id, raceJ2.replay.id, 'Parallel idempotent uploads must return the same replay id');
    // Remove race fixture before list counts
    assert.equal(
      (
        await fetch(`${baseUrl}/api/replays.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
          body: `action=delete&csrf=${csrfPre}&id=${raceJ1.replay.id}`,
        })
      ).status,
      200
    );

    // 3b. Atomic server upgrade on same (run_id, player_hash): INTERRUPTED -> longer INTERRUPTED -> VICTORY (with old blob GC + terminal immutability)
    const upgRunId = 'run_upgrade_interrupted_01';
    const rawInt1 = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7701, totalTicks: 300, finalScore: 500, endFsm: 'INTERRUPTED' })
    );
    const rawInt2 = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7701, totalTicks: 600, finalScore: 1200, endFsm: 'INTERRUPTED' })
    );
    const rawVic = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7701, totalTicks: 900, finalScore: 25200, endFsm: 'VICTORY' })
    );
    const rawLateInt = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7701, totalTicks: 950, finalScore: 100, endFsm: 'INTERRUPTED' })
    );
    const shaInt1 = crypto.createHash('sha256').update(rawInt1).digest('hex');
    const shaInt2 = crypto.createHash('sha256').update(rawInt2).digest('hex');
    const shaVic = crypto.createHash('sha256').update(rawVic).digest('hex');
    const shaLate = crypto.createHash('sha256').update(rawLateInt).digest('hex');

    const u1 = await uploadReplay(baseUrl, { bytes: rawInt1, playerToken: playerA, runId: upgRunId });
    assert.equal(u1.status, 201);
    const u1J = await u1.json();
    assert.equal(u1J.created, true);
    assert.equal(u1J.upgraded, false);
    assert.equal(u1J.replay.outcome, 'INTERRUPTED');
    assert.equal(statContainerBlob(containerName, shaInt1).exists, true);

    const u2 = await uploadReplay(baseUrl, { bytes: rawInt2, playerToken: playerA, runId: upgRunId });
    assert.equal(u2.status, 200);
    const u2J = await u2.json();
    assert.equal(u2J.created, false);
    assert.equal(u2J.upgraded, true);
    assert.equal(u2J.replay.id, u1J.replay.id);
    assert.equal(u2J.replay.total_ticks, 600);
    assert.equal(u2J.replay.score, 1200);
    assert.equal(
      statContainerBlob(containerName, shaInt1).exists,
      false,
      'Superseded INTERRUPTED blob must be unlinked'
    );
    assert.equal(statContainerBlob(containerName, shaInt2).exists, true);

    const u3 = await uploadReplay(baseUrl, { bytes: rawVic, playerToken: playerA, runId: upgRunId });
    assert.equal(u3.status, 200);
    const u3J = await u3.json();
    assert.equal(u3J.upgraded, true);
    assert.equal(u3J.replay.id, u1J.replay.id);
    assert.equal(u3J.replay.outcome, 'VICTORY');
    assert.equal(u3J.replay.total_ticks, 900);
    assert.equal(u3J.replay.score, 25200);
    assert.equal(
      statContainerBlob(containerName, shaInt2).exists,
      false,
      'Old INTERRUPTED blob must be unlinked after VICTORY upgrade'
    );
    assert.equal(statContainerBlob(containerName, shaVic).exists, true);

    // Late INTERRUPTED must NEVER downgrade terminal VICTORY and must not leave orphan blob
    const u4 = await uploadReplay(baseUrl, { bytes: rawLateInt, playerToken: playerA, runId: upgRunId });
    assert.equal(u4.status, 200);
    const u4J = await u4.json();
    assert.equal(u4J.upgraded, false);
    assert.equal(u4J.replay.outcome, 'VICTORY');
    assert.equal(u4J.replay.score, 25200);
    assert.equal(
      statContainerBlob(containerName, shaLate).exists,
      false,
      'Rejected late blob must not remain orphaned on disk'
    );

    // GAME_OVER (300 ticks) -> VICTORY (900 ticks) after RETRY_SECTOR upgrades cleanly & unlinks old blob
    const goRunId = 'run_upgrade_gameover_01';
    const rawGo1 = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7702, totalTicks: 300, finalScore: 800, endFsm: 'GAME_OVER' })
    );
    const rawGoVic = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7702, totalTicks: 900, finalScore: 24500, endFsm: 'VICTORY' })
    );
    const shaGo1 = crypto.createHash('sha256').update(rawGo1).digest('hex');
    const shaGoVic = crypto.createHash('sha256').update(rawGoVic).digest('hex');

    const g1 = await uploadReplay(baseUrl, { bytes: rawGo1, playerToken: playerA, runId: goRunId });
    assert.equal(g1.status, 201);
    const g1J = await g1.json();
    assert.equal(g1J.replay.outcome, 'GAME_OVER');
    assert.equal(statContainerBlob(containerName, shaGo1).exists, true);

    // Cross-player conflict on GAME_OVER run_id must fail 403
    const crossPlayerToken = 'b'.repeat(64);
    const gCross = await uploadReplay(baseUrl, { bytes: rawGoVic, playerToken: crossPlayerToken, runId: goRunId });
    assert.equal(gCross.status, 403);

    // Shorter GAME_OVER (200 ticks <= 300) must NOT overwrite existing GAME_OVER (300)
    const rawGoShort = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7702, totalTicks: 200, finalScore: 9999, endFsm: 'GAME_OVER' })
    );
    const shaGoShort = crypto.createHash('sha256').update(rawGoShort).digest('hex');
    const gShort = await uploadReplay(baseUrl, { bytes: rawGoShort, playerToken: playerA, runId: goRunId });
    assert.equal(gShort.status, 200);
    assert.equal((await gShort.json()).upgraded, false);
    assert.equal(statContainerBlob(containerName, shaGoShort).exists, false);

    // F6 regression: non-whitelisted outcome (e.g. 'DISCO') must NOT upgrade existing GAME_OVER even with more ticks
    const rawGoBadOut = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7702, totalTicks: 600, finalScore: 9999, endFsm: 'DISCO' })
    );
    const shaGoBadOut = crypto.createHash('sha256').update(rawGoBadOut).digest('hex');
    const gBadOut = await uploadReplay(baseUrl, { bytes: rawGoBadOut, playerToken: playerA, runId: goRunId });
    assert.equal(gBadOut.status, 200);
    const gBadOutJ = await gBadOut.json();
    assert.equal(gBadOutJ.upgraded, false);
    assert.equal(gBadOutJ.replay.outcome, 'GAME_OVER');
    assert.equal(statContainerBlob(containerName, shaGoBadOut).exists, false);

    // Longer INTERRUPTED (450 > 300, e.g. pagehide after RETRY_SECTOR) upgrades GAME_OVER (300)
    const rawGoInt = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7702, totalTicks: 450, finalScore: 4200, endFsm: 'INTERRUPTED' })
    );
    const shaGoInt = crypto.createHash('sha256').update(rawGoInt).digest('hex');
    const gInt = await uploadReplay(baseUrl, { bytes: rawGoInt, playerToken: playerA, runId: goRunId });
    assert.equal(gInt.status, 200);
    const gIntJ = await gInt.json();
    assert.equal(gIntJ.upgraded, true);
    assert.equal(gIntJ.replay.outcome, 'INTERRUPTED');
    assert.equal(gIntJ.replay.total_ticks, 450);
    assert.equal(statContainerBlob(containerName, shaGo1).exists, false);

    const g2 = await uploadReplay(baseUrl, { bytes: rawGoVic, playerToken: playerA, runId: goRunId });
    assert.equal(g2.status, 200);
    const g2J = await g2.json();
    assert.equal(g2J.upgraded, true);
    assert.equal(g2J.replay.id, g1J.replay.id);
    assert.equal(g2J.replay.total_ticks, 900);
    assert.equal(g2J.replay.outcome, 'VICTORY');
    assert.equal(statContainerBlob(containerName, shaGoInt).exists, false, 'Superseded blob must be unlinked');
    assert.equal(statContainerBlob(containerName, shaGoVic).exists, true);

    const g3 = await uploadReplay(baseUrl, { bytes: rawLateInt, playerToken: playerA, runId: goRunId });
    assert.equal(g3.status, 200);
    const g3J = await g3.json();
    assert.equal(g3J.upgraded, false);
    assert.equal(g3J.replay.outcome, 'VICTORY');
    assert.equal(statContainerBlob(containerName, shaLate).exists, false);

    // Terminal ABORT must remain strictly immutable even if a longer run arrives on same run_id
    const abortRunId = 'run_immutable_abort_01';
    const rawAbort = encodeReplayBinary(
      buildSyntheticRecording({ seed: 7703, totalTicks: 250, finalScore: 500, endFsm: 'ABORT' })
    );
    const a1 = await uploadReplay(baseUrl, { bytes: rawAbort, playerToken: playerA, runId: abortRunId });
    assert.equal(a1.status, 201);
    const a1J = await a1.json();
    const a2 = await uploadReplay(baseUrl, { bytes: rawGoVic, playerToken: playerA, runId: abortRunId });
    assert.equal(a2.status, 200);
    const a2J = await a2.json();
    assert.equal(a2J.upgraded, false);
    assert.equal(a2J.replay.outcome, 'ABORT');
    assert.equal(a2J.replay.total_ticks, 250);

    // Clean up upgrade fixtures before list counts
    for (const delId of [u1J.replay.id, g1J.replay.id, a1J.replay.id]) {
      assert.equal(
        (
          await fetch(`${baseUrl}/api/replays.php`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
            body: `action=delete&csrf=${csrfPre}&id=${delId}`,
          })
        ).status,
        200
      );
    }

    // 4. SHA-256 deduplication across distinct run_ids (same binary uploaded by player B)
    const dedupRes = await uploadReplay(baseUrl, {
      bytes: gzA,
      playerToken: playerB,
      runId: 'run_playerB_dedup',
      deviceType: 'desktop',
      gpuProfile: 'DGPU_DESKTOP',
    });
    assert.equal(dedupRes.status, 201);
    const dedupJson = await dedupRes.json();
    assert.equal(dedupJson.deduped_blob, true, 'Identical SHA-256 binary must deduplicate on disk');
    assert.equal(
      listContainerBlobs(containerName).length,
      1,
      'Only 1 physical .ibr2 blob must exist for deduplicated runs'
    );

    // Distinct replay for Player B (simVersion=2, Sector 2, GAME_OVER)
    const recB = buildSyntheticRecording({
      seed: 2002,
      startLevel: 2,
      totalTicks: 1800,
      simVersion: 2,
      buildVersion: '0.6.0',
      commitShort: 'def5678',
      finalScore: 19200,
      endFsm: 'GAME_OVER',
      gpuProfile: 'IGPU_DESKTOP',
    });
    const gzB = await compressReplayBinary(recB);
    const upBRes = await uploadReplay(baseUrl, {
      bytes: gzB,
      playerToken: playerB,
      runId: 'run_playerB_002',
      deviceType: 'desktop',
      gpuProfile: 'IGPU_DESKTOP',
    });
    assert.equal(upBRes.status, 201);
    const upBJson = await upBRes.json();
    assert.equal(listContainerBlobs(containerName).length, 2);

    // 5. Strict player isolation (A != B)
    const listA = await (
      await fetch(`${baseUrl}/api/replays.php?action=list`, {
        headers: { 'X-IB-Player-Token': playerA },
      })
    ).json();
    assert.equal(listA.total, 1);
    assert.equal(listA.replays[0].id, upAJson.replay.id);

    const listB = await (
      await fetch(`${baseUrl}/api/replays.php?action=list`, {
        headers: { 'X-IB-Player-Token': playerB },
      })
    ).json();
    assert.equal(listB.total, 2);
    assert.ok(listB.replays.every((r) => r.id !== upAJson.replay.id));

    // Owner download -> 200 & round-trip decode bit-for-bit
    const dlARes = await fetch(`${baseUrl}/api/replays.php?action=download&id=${upAJson.replay.id}`, {
      headers: { 'X-IB-Player-Token': playerA },
    });
    assert.equal(dlARes.status, 200);
    assert.equal(dlARes.headers.get('x-ib-replay-sha256'), shaA);
    assert.equal(dlARes.headers.get('x-ib-replay-sim-version'), '1');
    const dlABytes = new Uint8Array(await dlARes.arrayBuffer());
    assert.equal(Buffer.compare(Buffer.from(dlABytes), Buffer.from(gzA)), 0);
    const decodedA = await decompressReplayBinary(dlABytes);
    assert.equal(decodedA.seed, 1001);
    assert.equal(decodedA.totalTicks, 3600);
    assert.equal(decodedA.meta.finalScore, 55100);

    // Cross-player IDOR download -> 403; unauthenticated -> 401
    assert.equal(
      (
        await fetch(`${baseUrl}/api/replays.php?action=download&id=${upAJson.replay.id}`, {
          headers: { 'X-IB-Player-Token': playerB },
        })
      ).status,
      403,
      'Player B must not download Player A replay'
    );
    assert.equal((await fetch(`${baseUrl}/api/replays.php?action=download&id=${upAJson.replay.id}`)).status, 401);

    // 6. Admin full visibility (cookie + Bearer) & filters + download of ANY player
    const adminListAll = await (
      await fetch(`${baseUrl}/api/replays.php?action=list&scope=admin`, {
        headers: { Cookie: adminCookie },
      })
    ).json();
    assert.equal(adminListAll.ok, true);
    assert.equal(adminListAll.total, 3);
    assert.ok(
      adminListAll.replays.every((r) => typeof r.player_id_short === 'string' && r.player_id_short.length === 10)
    );

    const adminFiltered = await (
      await fetch(
        `${baseUrl}/api/replays.php?action=list&scope=admin&sim_version=2&outcome=GAME_OVER&sector_id=2`,
        {
          headers: { Authorization: `Bearer ${adminToken}` },
        }
      )
    ).json();
    assert.equal(adminFiltered.total, 1);
    assert.equal(adminFiltered.replays[0].id, upBJson.replay.id);

    // Admin downloads both Player A and Player B replays via session cookie
    for (const id of [upAJson.replay.id, upBJson.replay.id]) {
      const r = await fetch(`${baseUrl}/api/replays.php?action=download&id=${id}`, {
        headers: { Cookie: adminCookie },
      });
      assert.equal(r.status, 200);
    }

    // Admin stats endpoint
    const statsRes = await (
      await fetch(`${baseUrl}/api/replays.php?action=stats`, {
        headers: { Cookie: adminCookie },
      })
    ).json();
    assert.equal(statsRes.stats.total_replays, 3);
    assert.equal(statsRes.stats.unique_blobs, 2);

    // 7. Admin CSRF-protected delete + dedup refcount blob preservation
    const dashHtml = await (
      await fetch(`${baseUrl}/api/dashboard.php`, { headers: { Cookie: adminCookie } })
    ).text();
    const csrfMatch = dashHtml.match(/name="csrf" value="([a-f0-9]+)"/);
    assert.ok(csrfMatch, 'CSRF token missing from dashboard HTML');
    const csrf = csrfMatch[1];

    const badCsrfDel = await fetch(`${baseUrl}/api/replays.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: `action=delete&csrf=invalid&id=${dedupJson.replay.id}`,
    });
    assert.equal(badCsrfDel.status, 403);

    // Delete player B's deduped row: blob MUST remain because Player A still references shaA
    const delDedup = await fetch(`${baseUrl}/api/replays.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: `action=delete&csrf=${csrf}&id=${dedupJson.replay.id}`,
    });
    assert.equal(delDedup.status, 200);
    assert.equal(
      statContainerBlob(containerName, shaA).exists,
      true,
      'Deduplicated blob must remain while another row still references it'
    );

    // Delete player A's row: refcount drops to 0 -> blob MUST be unlinked
    const delA = await fetch(`${baseUrl}/api/replays.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: `action=delete&csrf=${csrf}&id=${upAJson.replay.id}`,
    });
    assert.equal(delA.status, 200);
    assert.equal(
      statContainerBlob(containerName, shaA).exists,
      false,
      'Blob must be unlinked when refcount reaches 0'
    );

    // 8. Verify zero raw IP column in `replays` schema & non-root host UID ownership on replays dir
    const schemaDump = execSandboxDocker(containerName, [
      'php',
      '-r',
      '$p=new PDO("sqlite:/data/telemetry.sqlite"); echo implode(",", array_column($p->query("PRAGMA table_info(replays)")->fetchAll(PDO::FETCH_ASSOC), "name"));',
    ]).trim();
    assert.ok(!schemaDump.includes('ip_'), `replays table must not persist IP columns: ${schemaDump}`);
    if (typeof process.getuid === 'function') {
      const replaysDir = path.join(sandbox.dataDir, 'replays');
      assert.equal(
        fs.statSync(replaysDir).uid,
        process.getuid(),
        'Docker sandbox must create replays/ under host UID (never root)'
      );
    }

    // 9. Microbenchmark: 10 sequential POST uploads + 10 GET downloads on 5-min realistic campaign (~18 000 ticks)
    const benchRec = buildSyntheticRecording({ seed: 9000, totalTicks: 18000, finalScore: 91000 });
    const benchRaw = encodeReplayBinary(benchRec);
    const benchGz = await compressReplayBinary(benchRec);
    const postLat = [];
    const getLat = [];
    const benchIds = [];
    for (let i = 0; i < 10; i++) {
      const rObj = buildSyntheticRecording({ seed: 9100 + i, totalTicks: 18000, finalScore: 80000 + i * 100 });
      const gz = await compressReplayBinary(rObj);
      const t0 = performance.now();
      const res = await uploadReplay(baseUrl, {
        bytes: gz,
        playerToken: playerA,
        runId: `bench_run_${i}_${Date.now()}`,
      });
      postLat.push(performance.now() - t0);
      assert.equal(res.status, 201);
      const j = await res.json();
      benchIds.push(j.replay.id);
    }
    for (const id of benchIds) {
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/api/replays.php?action=download&id=${id}`, {
        headers: { 'X-IB-Player-Token': playerA },
      });
      assert.equal(res.status, 200);
      await res.arrayBuffer();
      getLat.push(performance.now() - t0);
    }
    const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
    const p50 = (arr) => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)];
    console.log(
      `BENCHMARK_LOT1 rawBytes=${benchRaw.byteLength} gzBytes=${benchGz.byteLength} ratio=${(
        benchRaw.byteLength / benchGz.byteLength
      ).toFixed(2)}x firstPostMs=${firstPostMs.toFixed(2)} postAvgMs=${avg(postLat).toFixed(2)} postP50Ms=${p50(
        postLat
      ).toFixed(2)} getAvgMs=${avg(getLat).toFixed(2)} getP50Ms=${p50(getLat).toFixed(2)}`
    );
  } finally {
    sandbox.close();
  }
});

test('replays API quota pruning (per-player, global, TTL) & rate-limit 429 (Docker PHP 8.3)', async () => {
  const sandbox = await startLocalApiSandbox({
    label: 'replays-quotas',
    env: {
      IB_REPLAY_MAX_PER_PLAYER: '3',
      IB_REPLAY_MAX_FILES: '4',
      IB_REPLAY_MAX_TOTAL_BYTES: '65536',
      IB_REPLAY_UPLOAD_RATE_MAX: '8',
      IB_REPLAY_UPLOAD_RATE_WINDOW: '600',
    },
  });

  try {
    const { baseUrl, token: adminToken, containerName } = sandbox;
    const p1 = crypto.randomBytes(32).toString('hex');
    const p2 = crypto.randomBytes(32).toString('hex');

    // Upload 4 distinct runs for Player 1 -> per-player cap (3) must prune oldest + unlink blob
    const p1Ids = [];
    for (let i = 0; i < 4; i++) {
      const gz = await compressReplayBinary(buildSyntheticRecording({ seed: 3000 + i, totalTicks: 600 }));
      const res = await uploadReplay(baseUrl, { bytes: gz, playerToken: p1, runId: `quota_p1_00${i}` });
      assert.equal(res.status, 201);
      p1Ids.push((await res.json()).replay.id);
    }
    const listP1 = await (
      await fetch(`${baseUrl}/api/replays.php?action=list`, { headers: { 'X-IB-Player-Token': p1 } })
    ).json();
    assert.equal(listP1.total, 3, 'Per-player quota must keep at most 3 runs');
    assert.equal(listContainerBlobs(containerName).length, 3, 'Pruned per-player blob must be unlinked from disk');

    // Upload 2 distinct runs for Player 2 -> global maxFiles (4) must prune oldest across players
    for (let i = 0; i < 2; i++) {
      const gz = await compressReplayBinary(buildSyntheticRecording({ seed: 4000 + i, totalTicks: 600 }));
      const res = await uploadReplay(baseUrl, { bytes: gz, playerToken: p2, runId: `quota_p2_00${i}` });
      assert.equal(res.status, 201);
    }
    const adminAll = await (
      await fetch(`${baseUrl}/api/replays.php?action=list&scope=admin`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json();
    assert.equal(adminAll.total, 4, 'Global maxFiles quota must keep at most 4 runs');
    assert.equal(listContainerBlobs(containerName).length, 4);

    // TTL expiry: expire 1 row in SQLite, next upload must prune it and unlink its blob
    execSandboxDocker(containerName, [
      'php',
      '-r',
      '$p=new PDO("sqlite:/data/telemetry.sqlite"); $id=$p->query("SELECT id FROM replays ORDER BY created_at ASC LIMIT 1")->fetchColumn(); $p->prepare("UPDATE replays SET expires_at = 1 WHERE id = ?")->execute([$id]);',
    ]);
    const gzTtl = await compressReplayBinary(buildSyntheticRecording({ seed: 5000, totalTicks: 600 }));
    const resTtl = await uploadReplay(baseUrl, { bytes: gzTtl, playerToken: p2, runId: 'quota_p2_ttl_trigger' });
    assert.equal(resTtl.status, 201);
    const expiredCount = Number(
      execSandboxDocker(containerName, [
        'php',
        '-r',
        '$p=new PDO("sqlite:/data/telemetry.sqlite"); echo $p->query("SELECT COUNT(*) FROM replays WHERE expires_at <= 1")->fetchColumn();',
      ]).trim()
    );
    assert.equal(expiredCount, 0, 'Expired TTL rows must be purged on write');
    assert.equal(listContainerBlobs(containerName).length, 4);

    // Rate-limit: 7 uploads already consumed (4 + 2 + 1); 8th succeeds, 9th MUST return 429 + Retry-After
    const gz8 = await compressReplayBinary(buildSyntheticRecording({ seed: 6001, totalTicks: 300 }));
    assert.equal(
      (await uploadReplay(baseUrl, { bytes: gz8, playerToken: p2, runId: 'quota_rl_008' })).status,
      201
    );

    const gz9 = await compressReplayBinary(buildSyntheticRecording({ seed: 6002, totalTicks: 300 }));
    const rlRes = await uploadReplay(baseUrl, { bytes: gz9, playerToken: p2, runId: 'quota_rl_009' });
    assert.equal(rlRes.status, 429, 'Exceeding upload rate limit must return HTTP 429');
    assert.ok(Number(rlRes.headers.get('retry-after')) > 0, '429 response must include Retry-After header');
  } finally {
    sandbox.close();
  }
});

test('admin dashboard Replays view: filters, sim_version mismatch, download, CSRF delete & SSR latency (Docker PHP 8.3)', async () => {
  const sandbox = await startLocalApiSandbox({
    label: 'replays-admin-dash',
    env: { IB_REPLAY_UPLOAD_RATE_MAX: '50' },
  });

  try {
    const { baseUrl, token: adminToken, cookie: adminCookie, containerName } = sandbox;

    // 0. SSOT parity: PHP IB_REPLAY_CURRENT_SIM_VERSION === JS SIM_COMPAT_VERSION
    const phpSimVer = Number(
      execSandboxDocker(containerName, [
        'php',
        '-r',
        'require "/var/www/html/api/src/replay_validator.php"; echo IB_REPLAY_CURRENT_SIM_VERSION;',
      ]).trim()
    );
    assert.equal(
      phpSimVer,
      SIM_COMPAT_VERSION,
      'PHP IB_REPLAY_CURRENT_SIM_VERSION must equal JS SIM_COMPAT_VERSION'
    );

    const playerAlpha = crypto.randomBytes(32).toString('hex');
    const playerBeta = crypto.randomBytes(32).toString('hex');
    const alphaHash = crypto.createHash('sha256').update(`ib-player-v1|${playerAlpha}`).digest('hex');

    const recS1High = await compressReplayBinary(
      buildSyntheticRecording({
        seed: 7101,
        startLevel: 1,
        totalTicks: 3600,
        simVersion: SIM_COMPAT_VERSION,
        buildVersion: '0.5.1',
        commitShort: 'aaa1111',
        finalScore: 88200,
        endFsm: 'VICTORY',
        gpuProfile: 'DGPU_DESKTOP',
      })
    );
    const recS2Mismatch = await compressReplayBinary(
      buildSyntheticRecording({
        seed: 7202,
        startLevel: 2,
        totalTicks: 1800,
        simVersion: SIM_COMPAT_VERSION + 1,
        buildVersion: '0.4.9',
        commitShort: 'bbb2222',
        finalScore: 14500,
        endFsm: 'GAME_OVER',
        gpuProfile: 'TBDR_MOBILE',
      })
    );
    const recS3Mid = await compressReplayBinary(
      buildSyntheticRecording({
        seed: 7303,
        startLevel: 3,
        totalTicks: 2400,
        simVersion: SIM_COMPAT_VERSION,
        buildVersion: '0.5.1',
        commitShort: 'ccc3333',
        finalScore: 52000,
        endFsm: 'VICTORY',
        gpuProfile: 'IGPU_DESKTOP',
      })
    );

    const up1 = await (
      await uploadReplay(baseUrl, {
        bytes: recS1High,
        playerToken: playerAlpha,
        runId: 'admin_dash_run_s1',
        deviceType: 'desktop',
        gpuProfile: 'DGPU_DESKTOP',
      })
    ).json();
    const up2 = await (
      await uploadReplay(baseUrl, {
        bytes: recS2Mismatch,
        playerToken: playerBeta,
        runId: 'admin_dash_run_s2',
        deviceType: 'mobile',
        gpuProfile: 'TBDR_MOBILE',
      })
    ).json();
    const up3 = await (
      await uploadReplay(baseUrl, {
        bytes: recS3Mid,
        playerToken: playerAlpha,
        runId: 'admin_dash_run_s3',
        deviceType: 'desktop',
        gpuProfile: 'IGPU_DESKTOP',
      })
    ).json();
    assert.equal(up1.ok, true);
    assert.equal(up2.ok, true);
    assert.equal(up3.ok, true);

    // 1. API min_score + sort parity
    const apiFiltered = await (
      await fetch(`${baseUrl}/api/replays.php?action=list&scope=admin&min_score=50000&sort=score_desc`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json();
    assert.equal(apiFiltered.ok, true);
    assert.equal(apiFiltered.total, 2);
    assert.equal(apiFiltered.replays[0].id, up1.replay.id);
    assert.equal(apiFiltered.replays[1].id, up3.replay.id);

    // 2. Unauthenticated dashboard access -> 401 + strict CSP (zero unsafe-inline)
    const anonDash = await fetch(`${baseUrl}/api/dashboard.php?tab=replays`, { redirect: 'manual' });
    assert.equal(anonDash.status, 401);
    const csp = anonDash.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src 'self'/);
    assert.ok(!csp.includes('unsafe-inline'), `Strict CSP violated: ${csp}`);

    // 3. Authenticated dashboard renders Replays Joueurs with Watch/Download/simVersion badges & zero secret leaks
    const dashRes = await fetch(`${baseUrl}/api/dashboard.php?tab=replays`, { headers: { Cookie: adminCookie } });
    assert.equal(dashRes.status, 200);
    const html = await dashRes.text();
    assert.match(html, /Replays Joueurs \(\.ibr2\)/);
    assert.match(html, new RegExp(`data-replay-watch="${up1.replay.id}"`));
    assert.match(html, new RegExp(`data-replay-download="${up2.replay.id}"`));
    assert.match(html, new RegExp(`\\.\\./index\\.html\\?replay=cloud:${up1.replay.id}&amp;scope=admin`));
    assert.match(html, new RegExp(`replays\\.php\\?action=download&amp;id=${up1.replay.id}`));
    assert.match(html, new RegExp(`SIM v${SIM_COMPAT_VERSION + 1} ⚠`));
    assert.ok(!html.includes(alphaHash), 'Full 64-char player_hash must never leak in dashboard HTML');
    assert.ok(!html.includes('write_key_hash'), 'Internal write_key_hash must never leak in dashboard HTML');

    // 4. Dashboard filters: sector, min_score, app_version, sim_version, gpu_profile, player_hash prefix
    const fSector = await (
      await fetch(`${baseUrl}/api/dashboard.php?tab=replays&r_sector=2`, { headers: { Cookie: adminCookie } })
    ).text();
    assert.match(fSector, new RegExp(`data-replay-row="${up2.replay.id}"`));
    assert.ok(!fSector.includes(`data-replay-row="${up1.replay.id}"`));

    const fScore = await (
      await fetch(`${baseUrl}/api/dashboard.php?tab=replays&r_min_score=60000`, {
        headers: { Cookie: adminCookie },
      })
    ).text();
    assert.match(fScore, new RegExp(`data-replay-row="${up1.replay.id}"`));
    assert.ok(!fScore.includes(`data-replay-row="${up2.replay.id}"`));
    assert.ok(!fScore.includes(`data-replay-row="${up3.replay.id}"`));

    const fSim = await (
      await fetch(`${baseUrl}/api/dashboard.php?tab=replays&r_sim=${SIM_COMPAT_VERSION + 1}`, {
        headers: { Cookie: adminCookie },
      })
    ).text();
    assert.match(fSim, new RegExp(`data-replay-row="${up2.replay.id}"`));
    assert.ok(!fSim.includes(`data-replay-row="${up1.replay.id}"`));

    const fGpu = await (
      await fetch(`${baseUrl}/api/dashboard.php?tab=replays&r_gpu=IGPU_DESKTOP`, {
        headers: { Cookie: adminCookie },
      })
    ).text();
    assert.match(fGpu, new RegExp(`data-replay-row="${up3.replay.id}"`));
    assert.ok(!fGpu.includes(`data-replay-row="${up1.replay.id}"`));

    const fPlayer = await (
      await fetch(`${baseUrl}/api/dashboard.php?tab=replays&r_player=${alphaHash.slice(0, 10)}`, {
        headers: { Cookie: adminCookie },
      })
    ).text();
    assert.match(fPlayer, new RegExp(`data-replay-row="${up1.replay.id}"`));
    assert.match(fPlayer, new RegExp(`data-replay-row="${up3.replay.id}"`));
    assert.ok(!fPlayer.includes(`data-replay-row="${up2.replay.id}"`));

    // 5. Player soft-delete: hides replay from player view while preserving SQLite row + disk blob for Admin
    const badOriginSoft = await fetch(`${baseUrl}/api/replays.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-IB-Player-Token': playerAlpha },
      body: `action=player_delete&id=${up1.replay.id}`,
    });
    assert.equal(badOriginSoft.status, 403, 'player_delete without Origin must return 403');

    const crossPlayerSoft = await fetch(`${baseUrl}/api/replays.php`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: baseUrl,
        'X-IB-Player-Token': playerBeta,
      },
      body: `action=player_delete&id=${up1.replay.id}`,
    });
    assert.equal(crossPlayerSoft.status, 403, 'Cross-player soft-delete IDOR must return 403');

    const softDelRes = await fetch(`${baseUrl}/api/replays.php`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: baseUrl,
        'X-IB-Player-Token': playerAlpha,
      },
      body: `action=player_delete&id=${up1.replay.id}`,
    });
    assert.equal(softDelRes.status, 200);
    const softDelJson = await softDelRes.json();
    assert.equal(softDelJson.ok, true);
    assert.equal(softDelJson.soft_deleted, true);
    assert.ok(softDelJson.player_deleted_at, 'Soft-delete must stamp player_deleted_at');

    // Player list & download now hide up1, while up3 remains visible
    const alphaListAfter = await (
      await fetch(`${baseUrl}/api/replays.php?action=list`, { headers: { 'X-IB-Player-Token': playerAlpha } })
    ).json();
    assert.equal(alphaListAfter.total, 1, 'Soft-deleted replay must be hidden from player list');
    assert.equal(alphaListAfter.replays[0].id, up3.replay.id);
    const alphaDlHidden = await fetch(`${baseUrl}/api/replays.php?action=download&id=${up1.replay.id}`, {
      headers: { 'X-IB-Player-Token': playerAlpha },
    });
    assert.equal(alphaDlHidden.status, 404, 'Soft-deleted replay must return 404 for player download');

    // Admin still sees, downloads, and filters the preserved soft-deleted replay + blob intact on disk
    assert.equal(listContainerBlobs(containerName).length, 3, 'Soft-delete must NEVER unlink blob on disk');
    const adminHiddenList = await (
      await fetch(`${baseUrl}/api/replays.php?action=list&scope=admin&visibility=hidden`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json();
    assert.equal(adminHiddenList.total, 1);
    assert.equal(adminHiddenList.replays[0].id, up1.replay.id);
    assert.ok(adminHiddenList.replays[0].player_deleted_at);
    const adminDlPreserved = await fetch(`${baseUrl}/api/replays.php?action=download&id=${up1.replay.id}`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(adminDlPreserved.status, 200, 'Admin must still download player-soft-deleted replay');

    const dashHiddenHtml = await (
      await fetch(`${baseUrl}/api/dashboard.php?tab=replays&r_vis=hidden`, { headers: { Cookie: adminCookie } })
    ).text();
    assert.match(dashHiddenHtml, new RegExp(`data-replay-row="${up1.replay.id}"`));
    assert.match(dashHiddenHtml, /data-player-hidden="1"/);
    assert.ok(!dashHiddenHtml.includes(`data-replay-row="${up2.replay.id}"`));

    // 6. CSRF-protected admin hard delete_replay from dashboard (bad CSRF -> 403, valid CSRF -> 302 + blob unlinked)
    const badDel = await fetch(`${baseUrl}/api/dashboard.php?tab=replays`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: `action=delete_replay&csrf=badcsrf&replay_id=${up3.replay.id}`,
      redirect: 'manual',
    });
    assert.equal(badDel.status, 403);

    const csrfMatch = html.match(/name="csrf" value="([a-f0-9]+)"/);
    assert.ok(csrfMatch, 'Missing CSRF token in dashboard HTML');
    const okDel = await fetch(`${baseUrl}/api/dashboard.php?days=7&tab=replays`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: `action=delete_replay&csrf=${csrfMatch[1]}&replay_id=${up3.replay.id}`,
      redirect: 'manual',
    });
    assert.equal(okDel.status, 302);
    assert.equal(okDel.headers.get('location'), '/api/dashboard.php?days=7&tab=replays#replays');
    assert.equal(listContainerBlobs(containerName).length, 2, 'Deleted replay blob must be unlinked');

    // 6. SSR Latency benchmark (sessions vs replays filtered)
    const ssrSessions = [];
    const ssrReplays = [];
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now();
      const r0 = await fetch(`${baseUrl}/api/dashboard.php`, { headers: { Cookie: adminCookie } });
      await r0.text();
      ssrSessions.push(performance.now() - t0);

      const t1 = performance.now();
      const r1 = await fetch(`${baseUrl}/api/dashboard.php?tab=replays&r_min_score=1000&r_sort=score_desc`, {
        headers: { Cookie: adminCookie },
      });
      await r1.text();
      ssrReplays.push(performance.now() - t1);
    }
    const p50 = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    console.log(
      `BENCHMARK_LOT3_SSR sessionsP50Ms=${p50(ssrSessions).toFixed(2)} sessionsAvgMs=${avg(ssrSessions).toFixed(2)} replaysP50Ms=${p50(ssrReplays).toFixed(2)} replaysAvgMs=${avg(ssrReplays).toFixed(2)}`
    );
  } finally {
    sandbox.close();
  }
});

test('migration 008 recovers cleanly when superseded 007_session_replays occupied version 7 (prod parity)', async () => {
  const sandbox = await startLocalApiSandbox({ label: 'replays-legacy-v7-collision' });
  try {
    const { baseUrl, containerName } = sandbox;

    // Seed exact o2switch prod state: migrations 001..006 + superseded 007_session_replays.sql (no `replays` table)
    const seedPhp = `
      unlink('/data/telemetry.sqlite');
      @unlink('/data/telemetry.sqlite-wal');
      @unlink('/data/telemetry.sqlite-shm');
      $pdo = new PDO('sqlite:/data/telemetry.sqlite', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
      $pdo->exec('PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL;');
      $pdo->exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
      $migs = [
        [1, '001_initial_schema.sql'],
        [2, '002_hardware_enrichment.sql'],
        [3, '003_drop_raw_json.sql'],
        [4, '004_app_version.sql'],
        [5, '005_gpu_profile_and_aa.sql'],
        [6, '006_security_sessions_and_write_key.sql'],
      ];
      foreach ($migs as [$v, $name]) {
        $pdo->exec(file_get_contents('/var/www/html/api/migrations/' . $name));
        $pdo->prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')->execute([$v, $name, '2026-12-01T10:00:00Z']);
      }
      $pdo->exec('CREATE TABLE session_replays (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL)');
      $pdo->exec("INSERT INTO session_replays (session_id) VALUES ('legacy-1'), ('legacy-2'), ('legacy-3')");
      $pdo->exec("INSERT INTO schema_migrations (version, name, applied_at) VALUES (7, '007_session_replays.sql', '2026-12-01T11:24:45Z')");
      $pdo->exec('PRAGMA user_version = 7');
    `;
    execSandboxDocker(containerName, ['php', '-r', seedPhp]);

    // Status surfaces historical name drift on 007 and pending 008
    const statusOut = execSandboxDocker(containerName, ['php', '/var/www/html/api/migrate.php', 'status']);
    assert.match(statusOut, /007\s+007_replays_store\.sql\s+\[APPLIED as 007_session_replays\.sql\]/);
    assert.match(statusOut, /008\s+008_replays_soft_delete\.sql\s+\[PENDING\]/);

    // Migrate up cleanly to latest version without touching legacy session_replays rows
    const upOut = execSandboxDocker(containerName, ['php', '/var/www/html/api/migrate.php', 'up', '--no-backup']);
    assert.match(
      upOut,
      /Applied 3 migration\(s\): 008_replays_soft_delete\.sql, 009_transition_audit\.sql, 010_ibr2_trust_seasons\.sql/
    );

    const verifyPhp = `
      $p = new PDO('sqlite:/data/telemetry.sqlite', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
      $ver = (int) $p->query('PRAGMA user_version')->fetchColumn();
      $legacy = (int) $p->query('SELECT COUNT(*) FROM session_replays')->fetchColumn();
      $cols = array_column($p->query('PRAGMA table_info(replays)')->fetchAll(PDO::FETCH_ASSOC), 'name');
      $idxs = $p->query("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='replays'")->fetchAll(PDO::FETCH_COLUMN);
      echo json_encode(['ver' => $ver, 'legacy' => $legacy, 'hasSoftDelete' => in_array('player_deleted_at', $cols, true), 'hasTransitionValid' => in_array('transition_valid', $cols, true), 'hasTrustLevel' => in_array('trust_level', $cols, true), 'hasRetryTicks' => in_array('retry_ticks', $cols, true), 'hasSeason' => in_array('season', $cols, true), 'indexCount' => count($idxs)]);
    `;
    const state = JSON.parse(execSandboxDocker(containerName, ['php', '-r', verifyPhp]));
    assert.equal(state.ver, 10);
    assert.equal(state.legacy, 3, 'Legacy session_replays rows must remain untouched');
    assert.equal(state.hasSoftDelete, true, 'replays.player_deleted_at column must exist');
    assert.equal(state.hasTransitionValid, true, 'replays.transition_valid column must exist');
    assert.equal(state.hasTrustLevel, true, 'replays.trust_level column must exist');
    assert.equal(state.hasRetryTicks, true, 'replays.retry_ticks column must exist');
    assert.equal(state.hasSeason, true, 'replays.season column must exist');
    assert.ok(state.indexCount >= 10, `Expected >= 10 indexes on replays, got ${state.indexCount}`);

    // Endpoints respond fail-closed (401) rather than 500 and accept live replay upload
    assert.equal((await fetch(`${baseUrl}/api/dashboard.php`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/replays.php?action=list`)).status, 401);

    const player = crypto.randomBytes(24).toString('hex');
    const gz = await compressReplayBinary(
      buildSyntheticRecording({ seed: 7777, totalTicks: 600, finalScore: 12345 })
    );
    const up = await uploadReplay(baseUrl, { bytes: gz, playerToken: player, runId: 'legacy_v7_recovery_run' });
    assert.equal(up.status, 201);
  } finally {
    sandbox.close();
  }
});

test('Policy 3A: server scans IBR2 binary flags, flags skipped/debug/short-victory runs, and renders FSM alert badge (Docker PHP 8.3)', async () => {
  const sandbox = await startLocalApiSandbox({ label: 'replays-transitions' });
  const { baseUrl, cookie: adminCookie } = sandbox;
  const player = crypto.randomBytes(24).toString('hex');
  try {
    // 1. Clean canonical campaign victory upload (9600 ticks >= min 9360, valid S1-S2-S3 masks) -> transition_valid=true
    const cleanRec = buildSyntheticRecording({
      seed: 1001,
      totalTicks: 9600,
      finalScore: 92900,
      endFsm: 'VICTORY',
    });
    cleanRec.meta.transitionAudit = {
      schema: 1,
      ok: true,
      runMode: 'campaign',
      startLevel: 1,
      endLevel: 3,
      endState: 'VICTORY',
      masksHex: '1fd-1fe-2fe',
      transitionCount: 25,
      skippedCount: 0,
      debugBypassed: false,
      anomalyCount: 0,
    };
    const upClean = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(cleanRec),
      playerToken: player,
      runId: 'trans_clean_campaign_01',
    });
    assert.equal(upClean.status, 201);
    const cleanJson = await upClean.json();
    assert.equal(cleanJson.replay.transition_valid, true);
    assert.equal(cleanJson.replay.transition_masks, '1fd-1fe-2fe');
    assert.equal(cleanJson.replay.skipped_ticks, 0);
    assert.equal(cleanJson.replay.debug_jump_ticks, 0);

    // 2. Spoofed meta claiming ok:true, but raw binary flags contain SKIP_TRANSITION + BOSS_DEBUG_JUMP -> Policy 3A stores 201 + transition_valid=false
    const tamperedRec = buildSyntheticRecording({
      seed: 1002,
      totalTicks: 9600,
      finalScore: 99999,
      endFsm: 'VICTORY',
    });
    tamperedRec.meta.transitionAudit = {
      schema: 1,
      ok: true,
      runMode: 'campaign',
      masksHex: '1fd-1fe-2fe',
      skippedCount: 0,
      debugBypassed: false,
      anomalyCount: 0,
    };
    tamperedRec.flags[15] |= 1 << 6; // LIVE_FLAG.SKIP_TRANSITION
    tamperedRec.flags[40] |= 1 << 10; // LIVE_FLAG.BOSS_DEBUG_JUMP
    const upTampered = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(tamperedRec),
      playerToken: player,
      runId: 'trans_tampered_flags_02',
    });
    assert.equal(upTampered.status, 201);
    const tamperedJson = await upTampered.json();
    assert.equal(tamperedJson.replay.transition_valid, false);
    assert.equal(tamperedJson.replay.skipped_ticks, 1);
    assert.equal(tamperedJson.replay.debug_jump_ticks, 1);
    assert.ok(tamperedJson.replay.transition_anomalies >= 2);

    // 3. Impossible short VICTORY (600 ticks = 10s for full campaign) -> transition_valid=false
    const shortWinRec = buildSyntheticRecording({
      seed: 1003,
      totalTicks: 600,
      finalScore: 50000,
      endFsm: 'VICTORY',
    });
    const upShort = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(shortWinRec),
      playerToken: player,
      runId: 'trans_short_victory_03',
    });
    assert.equal(upShort.status, 201);
    const shortJson = await upShort.json();
    assert.equal(shortJson.replay.transition_valid, false);
    assert.ok(shortJson.replay.transition_anomalies >= 1);

    // 4. Admin Dashboard renders FSM OK for clean run and FSM ⚠ badge for flagged runs
    const dashRes = await fetch(`${baseUrl}/api/dashboard.php?tab=replays`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(dashRes.status, 200);
    const html = await dashRes.text();
    assert.ok(html.includes('FSM OK'), 'Dashboard must show FSM OK chip for canonical replay');
    assert.ok(
      html.includes('data-transition-invalid="1"'),
      'Dashboard must render FSM ⚠ alert chip for invalid replay'
    );

    // 5. INTERRUPTED -> terminal upgrade must update all 6 transition_* columns atomically
    const interruptedRec = buildSyntheticRecording({
      seed: 1004,
      totalTicks: 1800,
      finalScore: 12000,
      endFsm: 'INTERRUPTED',
    });
    interruptedRec.meta.transitionAudit = {
      schema: 1,
      ok: true,
      runMode: 'campaign',
      masksHex: '00d-000-000',
      skippedCount: 0,
      debugBypassed: false,
      anomalyCount: 0,
    };
    const upInter = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(interruptedRec),
      playerToken: player,
      runId: 'trans_upgrade_path_04',
    });
    assert.equal(upInter.status, 201);
    const interJson = await upInter.json();
    assert.equal(interJson.replay.transition_valid, true);
    assert.equal(interJson.replay.transition_masks, '00d-000-000');

    const upgradedTampered = buildSyntheticRecording({
      seed: 1004,
      totalTicks: 9600,
      finalScore: 91000,
      endFsm: 'VICTORY',
    });
    upgradedTampered.meta.transitionAudit = {
      schema: 1,
      ok: true,
      runMode: 'campaign',
      masksHex: '1fd-1fe-2fe',
      skippedCount: 0,
      debugBypassed: false,
      anomalyCount: 0,
    };
    upgradedTampered.flags[20] |= LIVE_FLAG.SKIP_TRANSITION;
    const upFinal = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(upgradedTampered),
      playerToken: player,
      runId: 'trans_upgrade_path_04',
    });
    assert.equal(upFinal.status, 200);
    const finalJson = await upFinal.json();
    assert.equal(finalJson.upgraded, true);
    assert.equal(finalJson.replay.transition_valid, false);
    assert.equal(finalJson.replay.skipped_ticks, 1);
    assert.equal(finalJson.replay.transition_masks, '1fd-1fe-2fe');
    assert.ok(finalJson.replay.transition_anomalies >= 1);

    // 6. Sessions telemetry upsert preserves non-empty transition_masks against 000-000-000 overwrite & renders Sessions FSM ⚠ badge
    const sessId = 'sess_trans_audit_01';
    const sessKey = 'writekey_trans_audit_secret_01';
    const postBeacon = (sessionFields) =>
      fetch(`${baseUrl}/api/telemetry.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({
          v: 1,
          sessionId: sessId,
          writeKey: sessKey,
          reason: 'update',
          build: { appVersion: '0.21.1', gitSha: 'deadbee' },
          hardware: { deviceType: 'desktop', gpuProfileId: 'DESKTOP_VULKAN' },
          session: sessionFields,
        }),
      });
    assert.equal(
      (
        await postBeacon({
          runsStarted: 1,
          lastOutcome: 'VICTORY',
          transitionMasks: '1fd-1fe-000',
          transitionAnomalies: 2,
          skippedTransitions: 1,
          lastTransitionAnomaly: 'TRANSITION_SKIPPED',
        })
      ).status,
      204
    );
    assert.equal(
      (
        await postBeacon({
          runsStarted: 1,
          lastOutcome: 'ATTRACT_ONLY',
          transitionMasks: '000-000-000',
          transitionAnomalies: 0,
          skippedTransitions: 0,
          lastTransitionAnomaly: '',
        })
      ).status,
      204
    );
    const sessDashRes = await fetch(`${baseUrl}/api/dashboard.php?tab=sessions`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(sessDashRes.status, 200);
    const sessHtml = await sessDashRes.text();
    assert.ok(sessHtml.includes('FSM ⚠'), 'Sessions tab must render FSM ⚠ badge on transition anomalies');
    assert.ok(
      sessHtml.includes('masks: 1fd-1fe-000') && sessHtml.includes('TRANSITION_SKIPPED'),
      'Sessions upsert CASE WHEN must preserve non-empty transition_masks & last_transition_anomaly against 000-000-000 beacon'
    );

    // 7. Cross-language JS <-> PHP parity for min-VICTORY ticks + fail-closed OOB scan guard + PHP fuzzing
    const parityCases = [1, 2, 3].flatMap((sectorId) => [
      {
        sectorId,
        headerFlags: 0,
        minTicks: getMinCanonicalVictoryTicks(sectorId, sectorId === 1 ? RUN_MODE.CAMPAIGN : RUN_MODE.SECTOR),
      },
      {
        sectorId,
        headerFlags: 0x02,
        minTicks: getMinCanonicalVictoryTicks(sectorId, RUN_MODE.BOSS_DIRECT),
      },
    ]);
    const phpCheckScript = `
require '/var/www/html/api/src/validator.php';
require '/var/www/html/api/src/replay_validator.php';
$cases = json_decode($argv[1], true);
$zeroScan = ['skipped_ticks' => 0, 'debug_jump_ticks' => 0];
foreach ($cases as $c) {
  $below = ib_evaluate_replay_transition_audit($c['sectorId'], $c['headerFlags'], $c['minTicks'] - 1, 'VICTORY', $zeroScan, []);
  $exact = ib_evaluate_replay_transition_audit($c['sectorId'], $c['headerFlags'], $c['minTicks'], 'VICTORY', $zeroScan, []);
  if ($below['transition_valid'] !== 0 || $exact['transition_valid'] !== 1) {
    fwrite(STDERR, 'PARITY_MISMATCH:' . json_encode([$c, $below, $exact]));
    exit(2);
  }
}
$oobCaught = 0;
foreach ([['short', 0, 1], [str_repeat("\\0", 39), 0, 1], [str_repeat("\\0", 64), -1, 1], [str_repeat("\\0", 64), 0, -2]] as $bad) {
  try { ib_scan_ibr2_lifecycle_flags($bad[0], $bad[1], $bad[2]); } catch (InvalidArgumentException $e) { $oobCaught++; }
}
if ($oobCaught !== 4) { fwrite(STDERR, 'OOB_GUARD_FAILED:' . $oobCaught); exit(3); }
$fuzzInputs = [
  ['transitionAudit' => 'not-an-array'],
  ['transitionAudit' => 42],
  ['transitionAudit' => ['runMode' => 'evil_mode', 'masksHex' => 'zzz-111-222', 'anomalyCount' => -5]],
  ['transitionAudit' => ['runMode' => ['nested'], 'masksHex' => '1fd-1fe']],
];
foreach ($fuzzInputs as $meta) {
  $res = ib_evaluate_replay_transition_audit(1, 0, 9600, 'GAME_OVER', $zeroScan, $meta);
  if ($res['transition_masks'] !== '' || !in_array($res['run_mode'], ['campaign', 'sector', 'boss_direct', 'debug'], true)) {
    fwrite(STDERR, 'FUZZ_FAILED:' . json_encode($res));
    exit(4);
  }
}
echo 'PHP_PARITY_OOB_FUZZ_OK';
`;
    const phpOut = execSandboxDocker(sandbox.containerName, [
      'php',
      '-r',
      phpCheckScript,
      JSON.stringify(parityCases),
    ]);
    assert.equal(phpOut.trim(), 'PHP_PARITY_OOB_FUZZ_OK');

    // 8. Dashboard UI/UX fixes: Errors tab (Runtime + FSM, no double-count, lazy SSR, LIMIT_REACHED, valid Watch URL),
    // Hardware deduplication keyed on (gpu, model, device_type), tab persistence & hw_split URL hygiene
    for (const [id, deviceType, preset, jsErr, glLost, lastErr, fsmAudit] of [
      ['sess_hw_dedup_1', 'desktop', 'HIGH', 0, 1, 'webglcontextlost', null],
      ['sess_hw_dedup_2', 'desktop', 'ULTRA', 2, 0, 'TypeError: boom', null],
      ['sess_hw_dedup_mob', 'mobile', 'HIGH', 0, 0, '', null],
      [
        'sess_overlap_err_fsm',
        'desktop',
        'HIGH',
        1,
        0,
        'RangeError: overlap',
        {
          transitionMasks: '1fd-000-000',
          transitionAnomalies: 1,
          skippedTransitions: 1,
          lastTransitionAnomaly: 'TRANSITION_SKIPPED',
        },
      ],
    ]) {
      const r = await fetch(`${baseUrl}/api/telemetry.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({
          v: 1,
          sessionId: id,
          writeKey: `wk_${id}_secret_123456`,
          reason: 'update',
          build: { appVersion: '0.22.0', gitSha: 'ce27514' },
          hardware: { deviceType, platform: 'Linux', deviceModel: 'SharedModelX', gpuRenderer: 'TestGPU-Dedup' },
          config: { presetCurrent: preset },
          session: { runsStarted: 1, lastOutcome: 'GAME_OVER', ...(fsmAudit || {}) },
          errors: { jsErrors: jsErr, webglContextLost: glLost, lastError: lastErr },
        }),
      });
      assert.equal(r.status, 204);
    }

    const hwDefaultHtml = await (
      await fetch(`${baseUrl}/api/dashboard.php?tab=hardware&q=TestGPU-Dedup`, {
        headers: { Cookie: adminCookie },
      })
    ).text();
    assert.ok(
      hwDefaultHtml.includes('By device (2)'),
      'Hardware default must collapse presets per (gpu, model, device_type) while separating desktop vs mobile'
    );
    assert.ok(
      hwDefaultHtml.includes('Split by preset (3)'),
      'Hardware toggle must show split count across presets'
    );
    assert.ok(
      hwDefaultHtml.includes('id="filter-tab-input"') && hwDefaultHtml.includes('value="hardware"'),
      'Filter form must preserve active tab on submit'
    );
    assert.ok(
      hwDefaultHtml.includes('data-sessions-only="1" hidden'),
      'Sessions-only controls (sort, per_page) must be hidden in SSR on Hardware/Builds/Errors tabs'
    );
    assert.ok(
      hwDefaultHtml.includes('name="errors" data-lazy-tab="1"'),
      'Errors tab must be lazy-loaded (not queried on non-errors SSR renders)'
    );

    const hwSplitHtml = await (
      await fetch(`${baseUrl}/api/dashboard.php?tab=hardware&hw_split=1&q=TestGPU-Dedup`, {
        headers: { Cookie: adminCookie },
      })
    ).text();
    assert.match(
      hwSplitHtml,
      /class="seg-btn is-active"[^>]*data-hw-split="1"/,
      'hw_split=1 must activate Split toggle'
    );
    assert.doesNotMatch(
      hwSplitHtml,
      /data-open-tab="errors"[^>]*hw_split=1|href="[^"]*hw_split=1[^"]*"[^>]*data-open-tab="errors"/,
      'hw_split must not leak into KPI errors link'
    );

    const sessDefaultHtml = await (
      await fetch(`${baseUrl}/api/dashboard.php?q=sess_overlap_err_fsm`, { headers: { Cookie: adminCookie } })
    ).text();
    assert.match(
      sessDefaultHtml,
      /id="filter-tab-input" disabled/,
      'Sessions tab must disable hidden tab input to avoid polluting URL with tab=sessions'
    );
    assert.match(
      sessDefaultHtml,
      /panel="errors">Errors <span class="tab-count mono tab-count-err"[^>]*>1<\/span>/,
      'Session with both JS error and FSM anomaly must be counted once (no double counting)'
    );
    assert.ok(
      sessDefaultHtml.includes('1 FSM sess') && sessDefaultHtml.includes('FSM rep'),
      'KPI subtitle must separate FSM sessions from FSM replays'
    );

    const errTabHtml = await (
      await fetch(`${baseUrl}/api/dashboard.php?tab=errors`, { headers: { Cookie: adminCookie } })
    ).text();
    assert.ok(!errTabHtml.includes('data-lazy-tab="1"'), 'tab=errors must hydrate Errors diagnostics in SSR');
    assert.ok(errTabHtml.includes('data-open-tab="errors"'), 'Error Sessions KPI card must link to Errors tab');
    assert.ok(errTabHtml.includes('Runtime Error Signatures'), 'Errors tab must render Runtime Error Signatures');
    assert.ok(
      errTabHtml.includes('TypeError: boom') &&
        errTabHtml.includes('webglcontextlost') &&
        errTabHtml.includes('SharedModelX'),
      'Errors tab must surface exact runtime error signatures and real device models'
    );
    assert.ok(
      errTabHtml.includes('FSM Transition Anomalies (ADR-0018)') && errTabHtml.includes('TRANSITION_SKIPPED'),
      'Errors tab must surface both flagged FSM replays and flagged FSM sessions'
    );
    assert.match(
      errTabHtml,
      /href="\.\.\/index\.html\?replay=cloud:[a-f0-9-]+&amp;scope=admin"[^>]*data-fsm-replay-watch=/,
      'FSM replay Watch button in Errors tab must use canonical cloud replay URL'
    );

    // Direct PHP check for LIMIT_REACHED truncation detection (cap=1 against >=2 error rows)
    const truncCheckOut = execSandboxDocker(sandbox.containerName, [
      'php',
      '-r',
      `require '/var/www/html/api/src/bootstrap.php';
require '/var/www/html/api/src/db.php';
require '/var/www/html/api/src/validator.php';
require '/var/www/html/api/src/repository.php';
require '/var/www/html/api/src/replay_validator.php';
require '/var/www/html/api/src/replay_repository.php';
$pdo = ib_open_db('/data');
$d = ib_query_error_diagnostics($pdo, 30, 'all', '', '', [], 1);
if (!$d['runtimeGroupsTruncated'] || !$d['runtimeSessionsTruncated'] || !$d['fsmSessionsTruncated'] || !$d['fsmReplaysTruncated'] || $d['limit'] !== 1 || count($d['runtimeGroups']) !== 1) {
  fwrite(STDERR, 'TRUNC_FAIL:' . json_encode($d));
  exit(5);
}
echo 'TRUNC_OK';`,
    ]);
    assert.equal(truncCheckOut.trim(), 'TRUNC_OK');
  } finally {
    sandbox.close();
  }
});

test('A2: SQLite 010 trust_level, retry_ticks, season hashes, certification_badge & sector_id=4 upload (Docker PHP 8.3)', async () => {
  const { IBR2_ACTIVE_SEASON, SCORING_TUNING_HASH, CANONICAL_SECTOR_LEVEL_HASHES } =
    await import('../src/core/ibr2SeasonContract.js');
  const sandbox = await startLocalApiSandbox({ label: 'replays-a2-trust' });
  const { baseUrl } = sandbox;
  const player = crypto.randomBytes(24).toString('hex');
  try {
    // 1. Canonical ranked_eligible campaign upload (S1)
    const rankedRec = buildSyntheticRecording({
      seed: 2026,
      startLevel: 1,
      totalTicks: 9600,
      simVersion: SIM_COMPAT_VERSION,
      finalScore: 88000,
      endFsm: 'VICTORY',
    });
    rankedRec.meta.tuningHash = SCORING_TUNING_HASH;
    rankedRec.meta.levelHash = CANONICAL_SECTOR_LEVEL_HASHES[1];
    rankedRec.meta.season = IBR2_ACTIVE_SEASON;
    rankedRec.meta.transitionAudit = {
      schema: 1,
      ok: true,
      runMode: 'campaign',
      startLevel: 1,
      endLevel: 3,
      endState: 'VICTORY',
      masksHex: '1fd-1fe-2fe',
      transitionCount: 25,
      skippedCount: 0,
      debugBypassed: false,
      anomalyCount: 0,
    };
    const rRanked = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(rankedRec),
      playerToken: player,
      runId: 'a2_ranked_campaign_01',
    });
    assert.equal(rRanked.status, 201);
    const rankedJson = (await rRanked.json()).replay;
    assert.equal(rankedJson.trust_level, 'ranked_eligible');
    assert.equal(rankedJson.certified, false);
    assert.equal(rankedJson.certification_badge, 'provisoire / non certifié');
    assert.equal(rankedJson.season, IBR2_ACTIVE_SEASON);
    assert.equal(rankedJson.tuning_hash, SCORING_TUNING_HASH);
    assert.equal(rankedJson.level_hash, CANONICAL_SECTOR_LEVEL_HASHES[1]);
    assert.equal(rankedJson.retry_ticks, 0);

    // 2. RETRY_SECTOR (0x02 high byte) drops trust_level to archive_ghost without rejecting storage
    const retryRec = structuredClone(rankedRec);
    retryRec.flags = rankedRec.flags.slice();
    retryRec.flags[25] |= LIVE_FLAG.RETRY_SECTOR;
    const rRetry = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(retryRec),
      playerToken: player,
      runId: 'a2_retry_archive_02',
    });
    assert.equal(rRetry.status, 201);
    const retryJson = (await rRetry.json()).replay;
    assert.equal(retryJson.retry_ticks, 1);
    assert.equal(retryJson.trust_level, 'archive_ghost');
    assert.equal(retryJson.certification_badge, 'provisoire / non certifié');

    // 3. Sector 4 replay accepted for storage (sector_id = 4) and classified archive_ghost until S4 canonical registration
    const s4Rec = buildSyntheticRecording({
      seed: 4444,
      startLevel: 4,
      totalTicks: 3600,
      simVersion: SIM_COMPAT_VERSION,
      finalScore: 52000,
      endFsm: 'VICTORY',
    });
    s4Rec.meta.tuningHash = SCORING_TUNING_HASH;
    s4Rec.meta.levelHash = 'deadbeef';
    s4Rec.meta.season = IBR2_ACTIVE_SEASON;
    const rS4 = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(s4Rec),
      playerToken: player,
      runId: 'a2_sector4_valid_03',
    });
    assert.equal(rS4.status, 201);
    const s4Json = (await rS4.json()).replay;
    assert.equal(s4Json.sector_id, 4);
    assert.equal(s4Json.trust_level, 'archive_ghost');
    assert.equal(s4Json.level_hash, 'deadbeef');

    // 3b. Interrupted S1 run cannot be upgraded by a cross-sector S4 replay on the same run_id
    const interS1 = buildSyntheticRecording({
      seed: 5555,
      startLevel: 1,
      totalTicks: 600,
      simVersion: SIM_COMPAT_VERSION,
      finalScore: 1500,
      endFsm: 'INTERRUPTED',
    });
    const rInter = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(interS1),
      playerToken: player,
      runId: 'a2_upgrade_guard_04',
    });
    assert.equal(rInter.status, 201);
    const rCross = await uploadReplay(baseUrl, {
      bytes: await compressReplayBinary(s4Rec),
      playerToken: player,
      runId: 'a2_upgrade_guard_04',
    });
    assert.equal(rCross.status, 200);
    const crossJson = (await rCross.json()).replay;
    assert.equal(crossJson.sector_id, 1);
    assert.equal(crossJson.outcome, 'INTERRUPTED');

    // 4. Filter admin list by sector_id=4 returns the S4 replay
    const listS4 = await fetch(`${baseUrl}/api/replays.php?action=list&scope=admin&sector_id=4`, {
      headers: { Cookie: sandbox.cookie },
    });
    assert.equal(listS4.status, 200);
    const listJson = await listS4.json();
    assert.equal(listJson.replays.length, 1);
    assert.equal(listJson.replays[0].run_id, 'a2_sector4_valid_03');
    assert.equal(listJson.replays[0].trust_level, 'archive_ghost');
    assert.equal(listJson.replays[0].certification_badge, 'provisoire / non certifié');

    // 5. Player-scoped list returns all 4 runs with persisted trust metadata
    const listPlayer = await fetch(`${baseUrl}/api/replays.php?action=list`, {
      headers: { 'X-IB-Player-Token': player },
    });
    assert.equal(listPlayer.status, 200);
    const playerJson = await listPlayer.json();
    assert.equal(playerJson.replays.length, 4);
    assert.ok(
      playerJson.replays.some((r) => r.run_id === 'a2_retry_archive_02' && r.trust_level === 'archive_ghost')
    );
  } finally {
    sandbox.close();
  }
});

test('A3 cross-player Ghost Challenge endpoint (?action=ghost) allows anonymous read, blocks ?action=download, and hides soft-deleted replays (Docker PHP 8.3)', async () => {
  const sandbox = await startLocalApiSandbox({ label: 'a3-ghost-endpoint' });
  try {
    const { baseUrl } = sandbox;
    const playerA = 'a'.repeat(64);
    const playerB = 'b'.repeat(64);
    const rec = buildSyntheticRecording({
      seed: 9001,
      startLevel: 1,
      totalTicks: 900,
      simVersion: SIM_COMPAT_VERSION,
      finalScore: 18500,
      endFsm: 'VICTORY',
    });
    const uploadedBytes = await compressReplayBinary(rec);
    const up = await uploadReplay(baseUrl, {
      bytes: uploadedBytes,
      playerToken: playerA,
      runId: 'a3_ghost_share_01',
    });
    assert.equal(up.status, 201);
    const upJson = (await up.json()).replay;
    const replayId = upJson.id;

    // 1. Player B (no token) fetches Ghost payload -> 200 byte-exact with headers
    const ghostRes = await fetch(`${baseUrl}/api/replays.php?action=ghost&id=${replayId}`);
    assert.equal(ghostRes.status, 200);
    assert.equal(ghostRes.headers.get('content-type'), 'application/octet-stream');
    assert.match(ghostRes.headers.get('cache-control') || '', /\bno-store\b/);
    assert.equal(ghostRes.headers.get('x-ib-replay-sim-version'), String(SIM_COMPAT_VERSION));
    assert.equal(ghostRes.headers.get('x-ib-replay-sha256'), upJson.sha256);
    assert.deepEqual(new Uint8Array(await ghostRes.arrayBuffer()), uploadedBytes);

    // 2. Player B with B's token calling owner-only ?action=download -> 403 forbidden
    const dlForbidden = await fetch(`${baseUrl}/api/replays.php?action=download&id=${replayId}`, {
      headers: { 'X-IB-Player-Token': playerB },
    });
    assert.equal(dlForbidden.status, 403);
    assert.equal((await dlForbidden.json()).error, 'forbidden');

    // 3. Player A soft-deletes replay -> Ghost endpoint returns 404 not_found
    const fd = new FormData();
    fd.set('action', 'player_delete');
    fd.set('id', replayId);
    const delRes = await fetch(`${baseUrl}/api/replays.php`, {
      method: 'POST',
      headers: { Origin: baseUrl, 'X-IB-Player-Token': playerA },
      body: fd,
    });
    assert.equal(delRes.status, 200);

    const ghostAfterDel = await fetch(`${baseUrl}/api/replays.php?action=ghost&id=${replayId}`);
    assert.equal(ghostAfterDel.status, 404);
    assert.equal((await ghostAfterDel.json()).error, 'not_found');
  } finally {
    sandbox.close();
  }
});
