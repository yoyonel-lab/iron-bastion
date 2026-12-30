import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  STORAGE_KEYS,
  SETTINGS_STORAGE_KEY,
  LAST_REPLAY_STORAGE_KEY,
  LEGACY_PROGRESS_STORAGE_KEY,
  RECORDS_STORAGE_KEY,
  UNLOCKS_STORAGE_KEY,
  PLAYER_TOKEN_STORAGE_KEY,
  REPLAY_OUTBOX_STORAGE_KEY,
} from '../src/core/storageKeys.js';
import {
  IBR2_MAX_SECTOR_ID,
  IBR2_TRUST_LEVEL,
  IBR2_CERT_BADGE,
  IBR2_ACTIVE_SEASON,
  SCORING_TUNING_HASH,
  CANONICAL_SECTOR_LEVEL_HASHES,
  IBR2_CANONICAL_SEASON,
  fnv1a32Hex,
  canonicalJson,
  resolveCanonicalLevelHash,
  stampReplaySeasonMeta,
} from '../src/core/ibr2SeasonContract.js';
import {
  LIVE_FLAG,
  SIM_COMPAT_VERSION,
  encodeReplayBinary,
  decodeReplayBinary,
  resolveReplayStartLevel,
  scanReplayLifecycleFlags,
} from '../src/core/replayFormat.js';
import { readIbr2FileSync } from '../scripts/lib/read_ibr2.mjs';
import { startLocalApiSandbox } from '../scripts/lib/docker_api_sandbox.mjs';
import { buildNonRootExecArgs } from '../scripts/lib/docker_apache.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function makeRec({ startLevel = 1, totalTicks = 3200, flags = null, meta = {} } = {}) {
  return {
    seed: 1234,
    startLevel,
    tickHz: 60,
    totalTicks,
    sx: new Int16Array(totalTicks),
    sy: new Int16Array(totalTicks),
    boost: new Uint8Array(totalTicks),
    brake: new Uint8Array(totalTicks),
    flags: flags || new Uint16Array(totalTicks),
    meta: { simVersion: SIM_COMPAT_VERSION, finalScore: 42000, endFsm: 'VICTORY', ...meta },
  };
}

test('A2 frozen storageKeys SSOT exports match contract', () => {
  assert.ok(Object.isFrozen(STORAGE_KEYS));
  assert.equal(SETTINGS_STORAGE_KEY, 'iron_bastion_v6_settings');
  assert.equal(LAST_REPLAY_STORAGE_KEY, 'iron_bastion_last_replay_ibr2');
  assert.equal(LEGACY_PROGRESS_STORAGE_KEY, 'iron_bastion_progress_v1');
  assert.equal(RECORDS_STORAGE_KEY, 'iron_bastion_records_v1');
  assert.equal(UNLOCKS_STORAGE_KEY, 'iron_bastion_unlocks_v1');
  assert.equal(PLAYER_TOKEN_STORAGE_KEY, 'ib_player_token');
  assert.equal(REPLAY_OUTBOX_STORAGE_KEY, 'ib_replay_outbox_v1');
  assert.deepEqual(Object.values(STORAGE_KEYS).sort(), [
    'ib_player_token',
    'ib_replay_outbox_v1',
    'iron_bastion_last_replay_ibr2',
    'iron_bastion_progress_v1',
    'iron_bastion_records_v1',
    'iron_bastion_unlocks_v1',
    'iron_bastion_v6_settings',
  ]);
});

test('A2 season contract hashes, trust enums, and v2 levelHash preservation', () => {
  assert.equal(IBR2_MAX_SECTOR_ID, 4);
  assert.match(SCORING_TUNING_HASH, /^[a-f0-9]{8}$/);
  assert.equal(IBR2_ACTIVE_SEASON, `s${SIM_COMPAT_VERSION}-${SCORING_TUNING_HASH}`);
  assert.ok(Object.isFrozen(CANONICAL_SECTOR_LEVEL_HASHES));
  assert.ok(Object.isFrozen(IBR2_CANONICAL_SEASON));
  for (const s of [1, 2, 3]) {
    assert.match(CANONICAL_SECTOR_LEVEL_HASHES[s], /^[a-f0-9]{8}$/);
  }
  assert.equal(fnv1a32Hex(canonicalJson({ b: 2, a: 1 })), fnv1a32Hex(canonicalJson({ a: 1, b: 2 })));
  assert.equal(resolveCanonicalLevelHash({ levelHash: 'abcd1234ef567890' }, 4), 'abcd1234ef567890');
  assert.equal(resolveCanonicalLevelHash(null, 2), CANONICAL_SECTOR_LEVEL_HASHES[2]);
  assert.deepEqual(IBR2_TRUST_LEVEL, {
    ARCHIVE_GHOST: 'archive_ghost',
    RANKED_ELIGIBLE: 'ranked_eligible',
    CERTIFIED_TOP_N: 'certified_top_n',
  });
  assert.deepEqual(IBR2_CERT_BADGE, {
    PROVISIONAL: 'provisoire / non certifié',
    CERTIFIED: 'certifié',
  });

  const stamped = stampReplaySeasonMeta({}, { levelHash: 'cafebabe' }, 4);
  assert.equal(stamped.tuningHash, SCORING_TUNING_HASH);
  assert.equal(stamped.season, IBR2_ACTIVE_SEASON);
  assert.equal(stamped.levelHash, 'cafebabe');
});

test('A2 JS replayFormat accepts startLevel 1..4 and rejects 0 and 5', () => {
  for (const lvl of [1, 2, 3, 4]) {
    const raw = encodeReplayBinary(makeRec({ startLevel: lvl, totalTicks: 8 }));
    const dec = decodeReplayBinary(raw);
    assert.equal(dec.startLevel, lvl);
    assert.equal(
      resolveReplayStartLevel(dec, () => null),
      lvl
    );
  }
  for (const badLvl of [0, 5]) {
    const forged = encodeReplayBinary(makeRec({ startLevel: 1, totalTicks: 8 }));
    forged[6] = badLvl;
    assert.throws(() => decodeReplayBinary(forged), /Invalid IBR2 startLevel/);
    assert.throws(() => resolveReplayStartLevel({ startLevel: badLvl, meta: {} }, () => null), /startLevel/);
  }
  const flags = new Uint16Array(8);
  flags[3] = LIVE_FLAG.RETRY_SECTOR | LIVE_FLAG.SKIP_TRANSITION | LIVE_FLAG.BOSS_DEBUG_JUMP;
  assert.deepEqual(scanReplayLifecycleFlags(flags), { skipTicks: 1, debugJumpTicks: 1, retryTicks: 1 });
});

test('A2 committed replays/*.ibr2 carry canonical season/tuningHash/levelHash stamps', () => {
  for (const [file, sectorId] of [
    ['sector1.ibr2', 1],
    ['sector2.ibr2', 2],
    ['sector3.ibr2', 3],
    ['campaign.ibr2', 1],
  ]) {
    const d = readIbr2FileSync(path.join(ROOT, 'replays', file));
    assert.equal(d.meta.season, IBR2_ACTIVE_SEASON, `${file} season mismatch`);
    assert.equal(d.meta.tuningHash, SCORING_TUNING_HASH, `${file} tuningHash mismatch`);
    assert.equal(d.meta.levelHash, CANONICAL_SECTOR_LEVEL_HASHES[sectorId], `${file} levelHash mismatch`);
  }
});

test('A2 static JS <-> PHP canonical season table parity (zero Docker)', () => {
  const php = fs.readFileSync(path.join(ROOT, 'api', 'src', 'replay_validator.php'), 'utf8');
  const simVer = Number(php.match(/const\s+IB_REPLAY_CURRENT_SIM_VERSION\s*=\s*(\d+)/)?.[1]);
  assert.equal(simVer, IBR2_CANONICAL_SEASON.simVersion);
  const season = php.match(/'season'\s*=>\s*'([^']+)'/)?.[1];
  assert.equal(season, IBR2_CANONICAL_SEASON.season);
  const tuning = php.match(/'tuning_hash'\s*=>\s*'([a-f0-9]{8})'/)?.[1];
  assert.equal(tuning, IBR2_CANONICAL_SEASON.tuningHash);
  for (const s of [1, 2, 3]) {
    const lh = php.match(new RegExp(`${s}\\s*=>\\s*'([a-f0-9]{8})'`))?.[1];
    assert.equal(lh, IBR2_CANONICAL_SEASON.levelHashes[s], `PHP level_hashes[${s}] mismatch`);
  }
});

test('A2 JS <-> PHP exact parity for flags, sector_id 1..4, seasons, and 3 trust levels (Docker PHP 8.3)', async () => {
  const sandbox = await startLocalApiSandbox({ label: 'a2-php-parity' });
  try {
    const { containerName } = sandbox;
    const cleanCampaignFlags = new Uint16Array(9600);
    const retryFlags = new Uint16Array(9600);
    retryFlags[10] = LIVE_FLAG.RETRY_SECTOR;
    const skipFlags = new Uint16Array(9600);
    skipFlags[11] = LIVE_FLAG.SKIP_TRANSITION;
    const debugFlags = new Uint16Array(9600);
    debugFlags[12] = LIVE_FLAG.BOSS_DEBUG_JUMP;

    const payloads = {
      ranked: Buffer.from(
        encodeReplayBinary(
          makeRec({
            startLevel: 1,
            totalTicks: 9600,
            flags: cleanCampaignFlags,
            meta: {
              tuningHash: SCORING_TUNING_HASH,
              levelHash: CANONICAL_SECTOR_LEVEL_HASHES[1],
              season: IBR2_ACTIVE_SEASON,
              transitionAudit: { runMode: 'campaign', ok: true, masksHex: '1fd-1fe-2fe', anomalyCount: 0 },
            },
          })
        )
      ).toString('base64'),
      retry: Buffer.from(
        encodeReplayBinary(
          makeRec({
            startLevel: 1,
            totalTicks: 9600,
            flags: retryFlags,
            meta: {
              tuningHash: SCORING_TUNING_HASH,
              levelHash: CANONICAL_SECTOR_LEVEL_HASHES[1],
              season: IBR2_ACTIVE_SEASON,
            },
          })
        )
      ).toString('base64'),
      skip: Buffer.from(
        encodeReplayBinary(
          makeRec({
            startLevel: 1,
            totalTicks: 9600,
            flags: skipFlags,
            meta: {
              tuningHash: SCORING_TUNING_HASH,
              levelHash: CANONICAL_SECTOR_LEVEL_HASHES[1],
              season: IBR2_ACTIVE_SEASON,
            },
          })
        )
      ).toString('base64'),
      debug: Buffer.from(
        encodeReplayBinary(
          makeRec({
            startLevel: 1,
            totalTicks: 9600,
            flags: debugFlags,
            meta: {
              tuningHash: SCORING_TUNING_HASH,
              levelHash: CANONICAL_SECTOR_LEVEL_HASHES[1],
              season: IBR2_ACTIVE_SEASON,
            },
          })
        )
      ).toString('base64'),
      badTuning: Buffer.from(
        encodeReplayBinary(
          makeRec({
            startLevel: 1,
            totalTicks: 9600,
            flags: cleanCampaignFlags,
            meta: {
              tuningHash: '00000000',
              levelHash: CANONICAL_SECTOR_LEVEL_HASHES[1],
              season: IBR2_ACTIVE_SEASON,
              transitionAudit: { runMode: 'campaign', ok: true, masksHex: '1fd-1fe-2fe', anomalyCount: 0 },
            },
          })
        )
      ).toString('base64'),
      missingSeason: Buffer.from(
        encodeReplayBinary(
          makeRec({
            startLevel: 1,
            totalTicks: 9600,
            flags: cleanCampaignFlags,
            meta: {
              tuningHash: SCORING_TUNING_HASH,
              levelHash: CANONICAL_SECTOR_LEVEL_HASHES[1],
              transitionAudit: { runMode: 'campaign', ok: true, masksHex: '1fd-1fe-2fe', anomalyCount: 0 },
            },
          })
        )
      ).toString('base64'),
      missingMasks: Buffer.from(
        encodeReplayBinary(
          makeRec({
            startLevel: 1,
            totalTicks: 9600,
            flags: cleanCampaignFlags,
            meta: {
              tuningHash: SCORING_TUNING_HASH,
              levelHash: CANONICAL_SECTOR_LEVEL_HASHES[1],
              season: IBR2_ACTIVE_SEASON,
            },
          })
        )
      ).toString('base64'),
      s4: Buffer.from(
        encodeReplayBinary(
          makeRec({
            startLevel: 4,
            totalTicks: 3200,
            meta: {
              tuningHash: SCORING_TUNING_HASH,
              levelHash: 'deadbeef',
              season: IBR2_ACTIVE_SEASON,
            },
          })
        )
      ).toString('base64'),
      s4BossShort: Buffer.from(
        encodeReplayBinary(
          makeRec({
            startLevel: 4,
            totalTicks: 479,
            meta: {
              tuningHash: SCORING_TUNING_HASH,
              levelHash: 'deadbeef',
              season: IBR2_ACTIVE_SEASON,
              transitionAudit: { runMode: 'boss_direct', ok: true, anomalyCount: 0 },
            },
          })
        )
      ).toString('base64'),
      s0: Buffer.from(
        (() => {
          const b = encodeReplayBinary(makeRec({ startLevel: 1, totalTicks: 8 }));
          b[6] = 0;
          return b;
        })()
      ).toString('base64'),
      s5: Buffer.from(
        (() => {
          const b = encodeReplayBinary(makeRec({ startLevel: 1, totalTicks: 8 }));
          b[6] = 5;
          return b;
        })()
      ).toString('base64'),
    };
    const jsonFile = path.join(os.tmpdir(), `ib-a2-parity-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(jsonFile, JSON.stringify(payloads));
    try {
      execFileSync('docker', ['cp', jsonFile, `${containerName}:/data/a2_parity.json`]);
      const phpScript = `
        error_reporting(E_ALL);
        ini_set('display_errors', 'stderr');
        require '/var/www/html/api/src/bootstrap.php';
        require '/var/www/html/api/src/db.php';
        require '/var/www/html/api/src/validator.php';
        require '/var/www/html/api/src/replay_validator.php';
        require '/var/www/html/api/src/replay_repository.php';
        $in = json_decode(file_get_contents('/data/a2_parity.json'), true);
        $s4BossRaw = base64_decode($in['s4BossShort']);
        $retryRaw = base64_decode($in['retry']);
        $out = [
          'season' => ib_replay_canonical_seasons()['active'],
          'bits' => [
            'skip' => IB_REPLAY_LIVE_SKIP_LOW_BIT,
            'retry' => IB_REPLAY_LIVE_RETRY_HIGH_BIT,
            'debug' => IB_REPLAY_LIVE_DEBUG_JUMP_HIGH_BIT,
          ],
          'maxSector' => IB_REPLAY_MAX_SECTOR_ID,
          'ranked' => ib_validate_ibr2_binary(base64_decode($in['ranked']), 4194304, 4194304),
          'retry' => ib_validate_ibr2_binary($retryRaw, 4194304, 4194304),
          'skip' => ib_validate_ibr2_binary(base64_decode($in['skip']), 4194304, 4194304),
          'debug' => ib_validate_ibr2_binary(base64_decode($in['debug']), 4194304, 4194304),
          'badTuning' => ib_validate_ibr2_binary(base64_decode($in['badTuning']), 4194304, 4194304),
          'missingSeason' => ib_validate_ibr2_binary(base64_decode($in['missingSeason']), 4194304, 4194304),
          'missingMasks' => ib_validate_ibr2_binary(base64_decode($in['missingMasks']), 4194304, 4194304),
          's4' => ib_validate_ibr2_binary(base64_decode($in['s4']), 4194304, 4194304),
          's4BossShort' => ib_validate_ibr2_binary($s4BossRaw, 4194304, 4194304),
          's0' => ib_validate_ibr2_binary(base64_decode($in['s0']), 4194304, 4194304),
          's5' => ib_validate_ibr2_binary(base64_decode($in['s5']), 4194304, 4194304),
        ];
        $pdo = ib_open_db('/data');
        $stored = ib_store_replay($pdo, '/data', $out['retry']['parsed'], [
          'run_id' => 'a2-trust-reasons-roundtrip',
          'session_id' => 'a2-sess',
          'player_hash' => str_repeat('a', 64),
          'device_type' => 'desktop',
          'gpu_profile' => 'test',
        ], $retryRaw, []);
        $fetched = ib_get_replay_by_id($pdo, $stored['row']['id']);
        $out['roundTripReasons'] = ib_format_replay_row($fetched, false)['trust_reasons'];
        $mig1 = ib_run_migrations($pdo);
        $mig2 = ib_run_migrations($pdo);
        $out['migrateIdempotent'] = is_array($mig1) && is_array($mig2) && count($mig2['applied'] ?? []) === 0;
        $r = $out['ranked']['parsed'];
        $out['certified'] = ib_evaluate_replay_trust_level(
          1,
          $r['sim_version'],
          ['transition_valid' => $r['transition_valid'], 'run_mode' => $r['run_mode'], 'transition_masks' => $r['transition_masks']],
          ['retry_ticks' => 0, 'skipped_ticks' => 0, 'debug_jump_ticks' => 0],
          ['tuningHash' => $r['tuning_hash'], 'levelHash' => $r['level_hash'], 'season' => $r['season']],
          true,
          'VICTORY'
        );
        echo json_encode($out);
      `;
      const res = JSON.parse(execSandboxDocker(containerName, ['php', '-r', phpScript]));
      assert.equal(res.maxSector, 4);
      assert.deepEqual(res.bits, { skip: 0x40, retry: 0x02, debug: 0x04 });
      assert.equal(res.season.season, IBR2_ACTIVE_SEASON);
      assert.equal(res.season.sim_version, SIM_COMPAT_VERSION);
      assert.equal(res.season.tuning_hash, SCORING_TUNING_HASH);
      assert.deepEqual(res.season.level_hashes, {
        1: CANONICAL_SECTOR_LEVEL_HASHES[1],
        2: CANONICAL_SECTOR_LEVEL_HASHES[2],
        3: CANONICAL_SECTOR_LEVEL_HASHES[3],
      });

      assert.equal(res.ranked.parsed.trust_level, 'ranked_eligible');
      assert.equal(res.ranked.parsed.ranked_eligible, 1);
      assert.equal(res.ranked.parsed.certified, 0);
      assert.equal(res.ranked.parsed.certification_badge, 'provisoire / non certifié');

      assert.equal(res.certified.trust_level, 'certified_top_n');
      assert.equal(res.certified.certified, 1);
      assert.equal(res.certified.certification_badge, 'certifié');

      assert.equal(res.retry.parsed.retry_ticks, 1);
      assert.equal(res.retry.parsed.trust_level, 'archive_ghost');
      assert.equal(res.skip.parsed.skipped_ticks, 1);
      assert.equal(res.skip.parsed.trust_level, 'archive_ghost');
      assert.equal(res.debug.parsed.debug_jump_ticks, 1);
      assert.equal(res.debug.parsed.trust_level, 'archive_ghost');
      assert.equal(res.badTuning.parsed.trust_level, 'archive_ghost');
      assert.equal(res.missingSeason.parsed.trust_level, 'archive_ghost');
      assert.ok(res.missingSeason.parsed.trust_reasons.includes('season_missing'));
      assert.equal(res.missingMasks.parsed.trust_level, 'archive_ghost');
      assert.ok(res.missingMasks.parsed.trust_reasons.includes('missing_transition_masks'));
      assert.equal(res.s4.parsed.sector_id, 4);
      assert.equal(res.s4.parsed.trust_level, 'archive_ghost');
      assert.ok(res.s4.parsed.trust_reasons.includes('level_hash_unregistered'));
      assert.equal(res.s4BossShort.parsed.sector_id, 4);
      assert.equal(res.s4BossShort.parsed.transition_valid, 0);
      assert.equal(res.s4BossShort.parsed.trust_level, 'archive_ghost');
      assert.ok(res.s4BossShort.parsed.trust_reasons.includes('transition_invalid'));
      assert.ok(res.roundTripReasons.includes('retry_sector_used'));
      assert.equal(res.migrateIdempotent, true);
      assert.equal(res.s0.ok, false);
      assert.equal(res.s0.error, 'invalid_sector_id');
      assert.equal(res.s5.ok, false);
      assert.equal(res.s5.error, 'invalid_sector_id');
    } finally {
      if (fs.existsSync(jsonFile)) fs.unlinkSync(jsonFile);
    }
  } finally {
    sandbox.close();
  }
});

function execSandboxDocker(containerName, cmdArgs) {
  return execFileSync('docker', buildNonRootExecArgs(containerName, cmdArgs), { encoding: 'utf8' });
}
