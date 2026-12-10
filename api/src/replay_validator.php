<?php
declare(strict_types=1);

const IB_REPLAY_MAGIC = 0x32524249; // 'IBR2' LE uint32
const IB_REPLAY_VERSION = 2;
const IB_REPLAY_CURRENT_SIM_VERSION = 1; // SSOT parity with SIM_COMPAT_VERSION in src/core/replayFormat.js
const IB_REPLAY_TICK_HZ = 60;
const IB_REPLAY_HEADER_BYTES = 32;
const IB_REPLAY_BYTES_PER_TICK = 8;
const IB_REPLAY_MAX_META_BYTES = 16384;
const IB_REPLAY_MAX_TICKS = 432000;
const IB_REPLAY_HEADER_FLAG_MASK = 0x07;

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
        [$sectorId < 1 || $sectorId > 3, 'invalid_sector_id'],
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
    return ['ok' => true, 'parsed' => [
        'sha256' => hash('sha256', $uploadedBytes),
        'size_bytes' => $uploadLen,
        'raw_bytes' => $rawLen,
        'is_gzip' => $isGzip ? 1 : 0,
        'sim_version' => ib_clamp_int($meta['simVersion'] ?? 1, 1, 9999, 1),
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
