<?php
declare(strict_types=1);

const IB_REPLAY_MAGIC = 0x32524249; // 'IBR2' LE uint32
const IB_REPLAY_VERSION = 2;
const IB_REPLAY_CURRENT_SIM_VERSION = 2; // SSOT parity with SIM_COMPAT_VERSION in src/core/replayFormat.js
const IB_REPLAY_TICK_HZ = 60;
const IB_REPLAY_HEADER_BYTES = 32;
const IB_REPLAY_BYTES_PER_TICK = 8;
const IB_REPLAY_MAX_META_BYTES = 16384;
const IB_REPLAY_MAX_TICKS = 432000;
const IB_REPLAY_MAX_SECTOR_ID = 4; // S1..S3 builtin + S4 La Réunion v2
const IB_REPLAY_HEADER_FLAG_MASK = 0x07;
const IB_REPLAY_HEADER_FLAG_JUMP_TO_BOSS = 0x02;
const IB_REPLAY_LIVE_SKIP_LOW_BIT = 0x40;        // LIVE_FLAG.SKIP_TRANSITION = 1 << 6
const IB_REPLAY_LIVE_RETRY_HIGH_BIT = 0x02;      // LIVE_FLAG.RETRY_SECTOR = 1 << 9
const IB_REPLAY_LIVE_DEBUG_JUMP_HIGH_BIT = 0x04; // LIVE_FLAG.BOSS_DEBUG_JUMP = 1 << 10

const IB_REPLAY_TRUST_ARCHIVE = 'archive_ghost';
const IB_REPLAY_TRUST_RANKED = 'ranked_eligible';
const IB_REPLAY_TRUST_CERTIFIED = 'certified_top_n';
const IB_REPLAY_BADGE_PROVISIONAL = 'provisoire / non certifié';
const IB_REPLAY_BADGE_CERTIFIED = 'certifié';

const IB_REPLAY_DEFAULT_MAX_UPLOAD_BYTES = 524288;
const IB_REPLAY_MAX_RAW_BYTES = 4194304;
const IB_REPLAY_DEFAULT_MAX_TOTAL_BYTES = 262144000;
const IB_REPLAY_DEFAULT_MAX_FILES = 5000;
const IB_REPLAY_DEFAULT_MAX_PER_PLAYER = 20;
const IB_REPLAY_DEFAULT_TTL_DAYS = 90;
const IB_REPLAY_DEFAULT_UPLOAD_RATE_MAX = 15;
const IB_REPLAY_DEFAULT_UPLOAD_RATE_WINDOW = 600;

function ib_replay_err(int $status, string $error): array {
    return ['ok' => false, 'status' => $status, 'error' => $error];
}

function ib_replay_quotas(): array {
    $defs = [
        'maxUploadBytes' => ['IB_REPLAY_MAX_UPLOAD_BYTES', 16384, IB_REPLAY_MAX_RAW_BYTES, IB_REPLAY_DEFAULT_MAX_UPLOAD_BYTES],
        'maxTotalBytes' => ['IB_REPLAY_MAX_TOTAL_BYTES', 32768, 2147483648, IB_REPLAY_DEFAULT_MAX_TOTAL_BYTES],
        'maxFiles' => ['IB_REPLAY_MAX_FILES', 2, 50000, IB_REPLAY_DEFAULT_MAX_FILES],
        'maxPerPlayer' => ['IB_REPLAY_MAX_PER_PLAYER', 1, 200, IB_REPLAY_DEFAULT_MAX_PER_PLAYER],
        'ttlDays' => ['IB_REPLAY_TTL_DAYS', 1, 365, IB_REPLAY_DEFAULT_TTL_DAYS],
        'uploadRateMax' => ['IB_REPLAY_UPLOAD_RATE_MAX', 2, 200, IB_REPLAY_DEFAULT_UPLOAD_RATE_MAX],
        'uploadRateWindowSec' => ['IB_REPLAY_UPLOAD_RATE_WINDOW', 10, 3600, IB_REPLAY_DEFAULT_UPLOAD_RATE_WINDOW],
    ];
    $out = ['maxRawBytes' => IB_REPLAY_MAX_RAW_BYTES];
    foreach ($defs as $k => [$env, $min, $max, $def]) {
        $out[$k] = ib_clamp_int(getenv($env) ?: $def, $min, $max, $def);
    }
    return $out;
}

function ib_normalize_player_token(?string $raw): ?string {
    if (!is_string($raw)) return null;
    $tok = trim($raw);
    return preg_match('/^[a-zA-Z0-9_-]{32,128}$/', $tok) ? $tok : null;
}

function ib_hash_player_token(string $token): string {
    return hash('sha256', 'ib-player-v1|' . $token);
}

function ib_normalize_replay_id(?string $raw): ?string {
    if (!is_string($raw)) return null;
    $id = strtolower(trim($raw));
    return preg_match('/^[a-f0-9]{16,32}$/', $id) ? $id : null;
}

/** Streaming bounded gzip decompression (1 KiB input slices) to stop zip-bombs before OOM. */
function ib_inflate_gzip_bounded(string $gzBytes, int $maxRawBytes): array {
    $ctx = @inflate_init(ZLIB_ENCODING_GZIP);
    if ($ctx === false) return ib_replay_err(500, 'zlib_unavailable');
    $len = strlen($gzBytes);
    $out = '';
    $outLen = 0;
    $ended = false;
    for ($pos = 0; $pos < $len; $pos += 1024) {
        $piece = @inflate_add($ctx, substr($gzBytes, $pos, 1024), ZLIB_NO_FLUSH);
        if (!is_string($piece)) return ib_replay_err(422, 'invalid_gzip');
        if (($outLen += strlen($piece)) > $maxRawBytes) return ib_replay_err(413, 'decompressed_too_large');
        $out .= $piece;
        if (inflate_get_status($ctx) === ZLIB_STREAM_END) {
            if (inflate_get_read_len($ctx) < $len) return ib_replay_err(422, 'trailing_gzip_bytes');
            $ended = true;
            break;
        }
    }
    if (!$ended) {
        $tail = @inflate_add($ctx, '', ZLIB_FINISH);
        if (!is_string($tail) || inflate_get_status($ctx) !== ZLIB_STREAM_END) return ib_replay_err(422, 'truncated_gzip');
        if (($outLen += strlen($tail)) > $maxRawBytes) return ib_replay_err(413, 'decompressed_too_large');
        $out .= $tail;
    }
    return ['ok' => true, 'raw' => $out];
}

/**
 * Canonical season compatibility table mirrored verbatim from `src/core/ibr2SeasonContract.js`.
 * FNV-1a 8-char hex hashes act as compatibility stamps (NOT cryptographic proofs).
 */
function ib_replay_canonical_seasons(): array {
    return [
        'active' => [
            'season' => 's2-6345a169',
            'sim_version' => IB_REPLAY_CURRENT_SIM_VERSION,
            'tuning_hash' => '6345a169',
            'level_hashes' => [
                1 => '0bdbdd76',
                2 => 'fb8446fe',
                3 => '6e43dba7',
            ],
        ],
    ];
}

function ib_replay_certification_badge(string $trustLevel, int $certified = 0): string {
    return ($trustLevel === IB_REPLAY_TRUST_CERTIFIED && $certified === 1)
        ? IB_REPLAY_BADGE_CERTIFIED
        : IB_REPLAY_BADGE_PROVISIONAL;
}

/**
 * Scans the uncompressed IBR2 uint16 flags bit-planes directly from binary bytes.
 * Cannot be spoofed via JSON metadata (mirrors JS `scanReplayLifecycleFlags`).
 */
function ib_scan_ibr2_lifecycle_flags(string $raw, int $metaLen, int $totalTicks): array {
    $minRawLen = IB_REPLAY_HEADER_BYTES + $metaLen + ($totalTicks * IB_REPLAY_BYTES_PER_TICK);
    if ($totalTicks < 0 || $metaLen < 0 || strlen($raw) < $minRawLen) {
        throw new InvalidArgumentException('IBR2 raw buffer too short for lifecycle flag scan');
    }
    $flagsHighOff = IB_REPLAY_HEADER_BYTES + $metaLen + ($totalTicks * 6);
    $flagsLowOff = $flagsHighOff + $totalTicks;
    $skipTicks = 0;
    $retryTicks = 0;
    $debugJumpTicks = 0;
    for ($i = 0; $i < $totalTicks; $i++) {
        $hi = ord($raw[$flagsHighOff + $i]);
        $lo = ord($raw[$flagsLowOff + $i]);
        if (($lo & IB_REPLAY_LIVE_SKIP_LOW_BIT) !== 0) $skipTicks++;
        if (($hi & IB_REPLAY_LIVE_RETRY_HIGH_BIT) !== 0) $retryTicks++;
        if (($hi & IB_REPLAY_LIVE_DEBUG_JUMP_HIGH_BIT) !== 0) $debugJumpTicks++;
    }
    return [
        'skipped_ticks' => $skipTicks,
        'retry_ticks' => $retryTicks,
        'debug_jump_ticks' => $debugJumpTicks,
    ];
}

/**
 * Evaluates server-side transition lifecycle integrity from binary header, raw tick flags,
 * and optional `meta.transitionAudit` (Policy 3A: never rejects storage, flags anomalies cleanly).
 */
function ib_evaluate_replay_transition_audit(
    int $sectorId,
    int $headerFlags,
    int $totalTicks,
    string $outcome,
    array $flagScan,
    array $meta
): array {
    $jumpToBoss = ($headerFlags & IB_REPLAY_HEADER_FLAG_JUMP_TO_BOSS) !== 0;
    $defaultMode = $jumpToBoss ? 'boss_direct' : ($sectorId === 1 ? 'campaign' : 'sector');
    $ta = is_array($meta['transitionAudit'] ?? null) ? $meta['transitionAudit'] : null;

    $rawMode = is_array($ta) ? strtolower(ib_clean_str($ta['runMode'] ?? '', 16)) : '';
    $runMode = in_array($rawMode, ['campaign', 'sector', 'boss_direct', 'debug'], true) ? $rawMode : $defaultMode;
    if ($jumpToBoss && $runMode !== 'debug') $runMode = 'boss_direct';

    $masksHex = '';
    if (is_array($ta) && is_string($ta['masksHex'] ?? null) && preg_match('/^[0-9a-f]{3}-[0-9a-f]{3}-[0-9a-f]{3}$/', $ta['masksHex'])) {
        $masksHex = $ta['masksHex'];
    }

    $serverAnomalies = 0;
    if ($flagScan['skipped_ticks'] > 0) $serverAnomalies++;
    if ($flagScan['debug_jump_ticks'] > 0) $serverAnomalies++;
    if ($runMode === 'debug') $serverAnomalies++;
    if (is_array($ta)) {
        if (isset($ta['ok']) && $ta['ok'] !== true) $serverAnomalies++;
        if (!empty($ta['debugBypassed'])) $serverAnomalies++;
        if ((int) ($ta['skippedCount'] ?? 0) > 0) $serverAnomalies++;
    }

    if ($outcome === 'VICTORY') {
        $fullSectors = $sectorId <= 3
            ? ($runMode === 'boss_direct' ? (3 - $sectorId) : (4 - $sectorId))
            : ($runMode === 'boss_direct' ? 0 : 1);
        $bossOnly = $runMode === 'boss_direct' ? 1 : 0;
        $minVictoryTicks = (($fullSectors * 52) + ($bossOnly * 8)) * IB_REPLAY_TICK_HZ;
        if ($totalTicks < $minVictoryTicks) $serverAnomalies++;
        if ($masksHex !== '' && $sectorId <= 3) {
            $parts = explode('-', $masksHex);
            if (count($parts) === 3) {
                $s3Mask = hexdec($parts[2]);
                // S3 must include BOSS_APPROACH(0x008)|BOSS_REVEAL(0x010)|BOSS_COMBAT_A(0x020)|BOSS_COMBAT_B(0x040)|BOSS_DEFEATED(0x080)|FINAL_VICTORY(0x200)
                if (($s3Mask & 0x2f8) !== 0x2f8) $serverAnomalies++;
                for ($lvl = $sectorId; $lvl < 3; $lvl++) {
                    $m = hexdec($parts[$lvl - 1]);
                    // Prior completed levels must include boss approach/reveal/combat/defeat + STAGE_EXIT_WARP(0x100)
                    if (($m & 0x1f8) !== 0x1f8) $serverAnomalies++;
                }
            }
        }
    }

    $metaAnomCount = is_array($ta) ? ib_clamp_int($ta['anomalyCount'] ?? 0, 0, 9999, 0) : 0;
    $totalAnomalies = max($metaAnomCount, $serverAnomalies);
    return [
        'run_mode' => $runMode,
        'transition_valid' => $totalAnomalies === 0 ? 1 : 0,
        'transition_masks' => $masksHex,
        'skipped_ticks' => (int) $flagScan['skipped_ticks'],
        'retry_ticks' => (int) ($flagScan['retry_ticks'] ?? 0),
        'debug_jump_ticks' => (int) $flagScan['debug_jump_ticks'],
        'transition_anomalies' => $totalAnomalies,
    ];
}

/**
 * Classifies a structurally valid IBR2 replay into one of 3 trust levels:
 *  - Level 1 (`archive_ghost`): accepted for storage/ghost regardless of disqualifiers
 *  - Level 2 (`ranked_eligible`): client-declared structural/seasonal eligibility (FNV-1a
 *    compatibility stamp only — NOT a cryptographic anti-cheat proof).
 *  - Level 3 (`certified_top_n`): Level 2 AND server-side headless re-simulation confirmation
 *    (`$certifiedTopN`, gated by the Lot B leaderboard Go/No-Go).
 */
function ib_evaluate_replay_trust_level(
    int $sectorId,
    int $simVersion,
    array $transAudit,
    array $flagScan,
    array $meta,
    bool $certifiedTopN = false,
    string $outcome = ''
): array {
    $active = ib_replay_canonical_seasons()['active'];
    $rawTuning = strtolower(ib_clean_str($meta['tuningHash'] ?? '', 32));
    $tuningHash = preg_match('/^[a-f0-9]{8,32}$/', $rawTuning) ? $rawTuning : '';
    $rawLevel = strtolower(ib_clean_str($meta['levelHash'] ?? '', 32));
    $levelHash = preg_match('/^[a-f0-9]{8,32}$/', $rawLevel) ? $rawLevel : '';
    $rawSeason = ib_clean_str($meta['season'] ?? '', 32);
    $season = preg_match('/^[a-zA-Z0-9_-]{2,32}$/', $rawSeason) ? $rawSeason : '';

    $retryTicks = (int) ($flagScan['retry_ticks'] ?? 0);
    $reasons = [];
    if ($retryTicks > 0) $reasons[] = 'retry_sector_used';
    if ((int) ($flagScan['skipped_ticks'] ?? 0) > 0) $reasons[] = 'skipped_transition';
    if ((int) ($flagScan['debug_jump_ticks'] ?? 0) > 0) $reasons[] = 'debug_jump_used';
    if ((int) ($transAudit['transition_valid'] ?? 0) !== 1) $reasons[] = 'transition_invalid';
    if ($sectorId <= 3 && strtoupper($outcome) === 'VICTORY' && empty($transAudit['transition_masks'])) {
        $reasons[] = 'missing_transition_masks';
    }
    if (!in_array((string) ($transAudit['run_mode'] ?? ''), ['campaign', 'sector'], true)) $reasons[] = 'non_ranked_run_mode';
    if ($simVersion !== (int) $active['sim_version']) $reasons[] = 'sim_version_mismatch';
    if ($tuningHash === '' || !hash_equals((string) $active['tuning_hash'], $tuningHash)) $reasons[] = 'tuning_hash_mismatch';
    if ($season === '') $reasons[] = 'season_missing';
    elseif (!hash_equals((string) $active['season'], $season)) $reasons[] = 'season_mismatch';

    $canonicalLevelHash = $active['level_hashes'][$sectorId] ?? null;
    if (is_string($canonicalLevelHash)) {
        if ($levelHash === '' || !hash_equals($canonicalLevelHash, $levelHash)) $reasons[] = 'level_hash_mismatch';
    } else {
        $reasons[] = 'level_hash_unregistered';
    }

    if ($reasons === []) {
        $trustLevel = $certifiedTopN ? IB_REPLAY_TRUST_CERTIFIED : IB_REPLAY_TRUST_RANKED;
        $rankedEligible = 1;
        $certified = $certifiedTopN ? 1 : 0;
    } else {
        $trustLevel = IB_REPLAY_TRUST_ARCHIVE;
        $rankedEligible = 0;
        $certified = 0;
    }

    return [
        'retry_ticks' => $retryTicks,
        'tuning_hash' => $tuningHash,
        'level_hash' => $levelHash,
        'season' => $season,
        'trust_level' => $trustLevel,
        'ranked_eligible' => $rankedEligible,
        'certified' => $certified,
        'certification_badge' => ib_replay_certification_badge($trustLevel, $certified),
        'trust_reasons' => $reasons,
    ];
}

/** Validates and extracts authoritative metadata from an uploaded IBR2 binary payload (raw or gzip). */
function ib_validate_ibr2_binary(string $uploadedBytes, int $maxUploadBytes, int $maxRawBytes): array {
    $uploadLen = strlen($uploadedBytes);
    if ($uploadLen < IB_REPLAY_HEADER_BYTES) return ib_replay_err(422, 'payload_too_short');
    if ($uploadLen > $maxUploadBytes) return ib_replay_err(413, 'payload_too_large');

    $isGzip = ($uploadedBytes[0] === "\x1f" && $uploadedBytes[1] === "\x8b");
    if ($isGzip) {
        $inflated = ib_inflate_gzip_bounded($uploadedBytes, $maxRawBytes);
        if (!$inflated['ok']) return $inflated;
        $raw = (string) $inflated['raw'];
    } else {
        $raw = $uploadedBytes;
    }

    $rawLen = strlen($raw);
    if ($rawLen < IB_REPLAY_HEADER_BYTES) return ib_replay_err(422, 'header_truncated');
    if ($rawLen > $maxRawBytes) return ib_replay_err(413, 'decompressed_too_large');

    $hdr = unpack('Vmagic/Cversion/Cflags/Csector_id/Ctick_hz/Vseed/Vtotal_ticks/Vbuild_hash/Vmeta_len/Vcrc32/Vreserved', substr($raw, 0, IB_REPLAY_HEADER_BYTES));
    if (!is_array($hdr)) return ib_replay_err(422, 'header_unpack_failed');

    $flags = (int) $hdr['flags'];
    $sectorId = (int) $hdr['sector_id'];
    $tickHz = (int) $hdr['tick_hz'];
    $metaLen = (int) $hdr['meta_len'];
    $totalTicks = (int) $hdr['total_ticks'];
    $checks = [
        [(int) $hdr['magic'] !== IB_REPLAY_MAGIC, 'invalid_magic'],
        [(int) $hdr['version'] !== IB_REPLAY_VERSION, 'unsupported_version'],
        [($flags & ~IB_REPLAY_HEADER_FLAG_MASK) !== 0, 'invalid_header_flags'],
        [(int) $hdr['reserved'] !== 0, 'invalid_reserved'],
        [$sectorId < 1 || $sectorId > IB_REPLAY_MAX_SECTOR_ID, 'invalid_sector_id'],
        [$tickHz !== IB_REPLAY_TICK_HZ, 'invalid_tick_hz'],
        [$metaLen > IB_REPLAY_MAX_META_BYTES, 'meta_too_large'],
        [$totalTicks < 1 || $totalTicks > IB_REPLAY_MAX_TICKS, 'invalid_total_ticks'],
        [$rawLen !== IB_REPLAY_HEADER_BYTES + $metaLen + ($totalTicks * IB_REPLAY_BYTES_PER_TICK), 'length_mismatch'],
        [(crc32(substr($raw, IB_REPLAY_HEADER_BYTES)) & 0xffffffff) !== ((int) $hdr['crc32'] & 0xffffffff), 'crc32_mismatch'],
    ];
    foreach ($checks as [$bad, $err]) {
        if ($bad) return ib_replay_err(422, $err);
    }

    $meta = [];
    if ($metaLen > 0) {
        $metaSlice = substr($raw, IB_REPLAY_HEADER_BYTES, $metaLen);
        if (!mb_check_encoding($metaSlice, 'UTF-8')) return ib_replay_err(422, 'invalid_meta_utf8');
        try {
            $decoded = json_decode($metaSlice, true, 8, JSON_THROW_ON_ERROR);
        } catch (Throwable $_) {
            return ib_replay_err(422, 'invalid_meta_json');
        }
        if (!is_array($decoded) || (array_is_list($decoded) && $decoded !== [])) return ib_replay_err(422, 'invalid_meta_object');
        $meta = $decoded;
    }

    $rawOutcome = strtoupper(ib_clean_str($meta['endFsm'] ?? 'UNKNOWN', 24));
    $outcome = preg_match('/^[A-Z0-9_]{1,24}$/', $rawOutcome) ? $rawOutcome : 'UNKNOWN';
    $simVersion = ib_clamp_int($meta['simVersion'] ?? 1, 1, 9999, 1);
    $flagScan = ib_scan_ibr2_lifecycle_flags($raw, $metaLen, $totalTicks);
    $transAudit = ib_evaluate_replay_transition_audit($sectorId, $flags, $totalTicks, $outcome, $flagScan, $meta);
    $trust = ib_evaluate_replay_trust_level($sectorId, $simVersion, $transAudit, $flagScan, $meta, false, $outcome);
    return ['ok' => true, 'parsed' => [
        'sha256' => hash('sha256', $uploadedBytes),
        'size_bytes' => $uploadLen,
        'raw_bytes' => $rawLen,
        'is_gzip' => $isGzip ? 1 : 0,
        'sim_version' => $simVersion,
        'app_version' => ib_clean_str($meta['buildVersion'] ?? '', 32),
        'git_sha' => ib_clean_str($meta['commitShort'] ?? '', 16),
        'build_hash' => (int) $hdr['build_hash'] & 0xffffffff,
        'seed' => (int) $hdr['seed'] & 0xffffffff,
        'sector_id' => $sectorId,
        'tick_hz' => $tickHz,
        'total_ticks' => $totalTicks,
        'duration_ms' => (int) round(($totalTicks * 1000.0) / (float) $tickHz),
        'score' => ib_clamp_int($meta['finalScore'] ?? 0, 0, 99999999, 0),
        'outcome' => $outcome,
        'debris_mode' => ($flags & 1) !== 0 ? 'mobile' : 'desktop',
        'gpu_profile_meta' => ib_clean_str($meta['gpuProfile'] ?? '', 24),
        'checkpoint_count' => min(8, is_array($meta['sectorCheckpoints'] ?? null) ? count($meta['sectorCheckpoints']) : 0),
        'run_mode' => $transAudit['run_mode'],
        'transition_valid' => $transAudit['transition_valid'],
        'transition_masks' => $transAudit['transition_masks'],
        'skipped_ticks' => $transAudit['skipped_ticks'],
        'retry_ticks' => $trust['retry_ticks'],
        'debug_jump_ticks' => $transAudit['debug_jump_ticks'],
        'transition_anomalies' => $transAudit['transition_anomalies'],
        'tuning_hash' => $trust['tuning_hash'],
        'level_hash' => $trust['level_hash'],
        'season' => $trust['season'],
        'trust_level' => $trust['trust_level'],
        'ranked_eligible' => $trust['ranked_eligible'],
        'certified' => $trust['certified'],
        'certification_badge' => $trust['certification_badge'],
        'trust_reasons' => $trust['trust_reasons'],
    ]];
}

function ib_validate_replay_upload_fields(array $post): array {
    $playerToken = ib_normalize_player_token(is_string($post['player_token'] ?? null) ? $post['player_token'] : null);
    if ($playerToken === null) return ib_replay_err(422, 'invalid_player_token');
    $runId = ib_clean_str($post['run_id'] ?? '', 64);
    if (!preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $runId)) return ib_replay_err(422, 'invalid_run_id');
    $sessionId = ib_clean_str($post['session_id'] ?? '', 64);
    if ($sessionId !== '' && !preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $sessionId)) return ib_replay_err(422, 'invalid_session_id');
    $writeKey = ib_clean_str($post['write_key'] ?? '', 64);
    if ($writeKey !== '' && !preg_match('/^[a-zA-Z0-9_-]{16,64}$/', $writeKey)) return ib_replay_err(422, 'invalid_write_key');

    $rawDev = strtolower(ib_clean_str($post['device_type'] ?? '', 16));
    $gpuProfile = ib_clean_str($post['gpu_profile'] ?? '', 24);
    return ['ok' => true, 'fields' => [
        'player_hash' => ib_hash_player_token($playerToken),
        'run_id' => $runId,
        'session_id' => $sessionId,
        'write_key' => $writeKey,
        'device_type' => in_array($rawDev, ['mobile', 'tablet', 'desktop'], true) ? $rawDev : '',
        'gpu_profile' => preg_match('/^[A-Za-z0-9_-]{1,24}$/', $gpuProfile) ? $gpuProfile : '',
    ]];
}
