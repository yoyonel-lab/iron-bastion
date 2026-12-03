<?php
declare(strict_types=1);

/**
 * Strict binary IBR2 validator, bounded gzip inflator (anti-zip-bomb),
 * opaque player token sanitizer, and server-side quota resolver (ADR-0012).
 */

const IB_REPLAY_MAGIC = 0x32524249; // 'IBR2' little-endian uint32
const IB_REPLAY_VERSION = 2;
const IB_REPLAY_CURRENT_SIM_VERSION = 1; // SSOT parity with SIM_COMPAT_VERSION in src/core/replayFormat.js
const IB_REPLAY_TICK_HZ = 60;
const IB_REPLAY_HEADER_BYTES = 32;
const IB_REPLAY_BYTES_PER_TICK = 8;
const IB_REPLAY_MAX_META_BYTES = 16384;
const IB_REPLAY_MAX_TICKS = 432000; // 2h @ 60 Hz
const IB_REPLAY_HEADER_FLAG_MASK = 0x07;

const IB_REPLAY_DEFAULT_MAX_UPLOAD_BYTES = 524288; // 512 KiB
const IB_REPLAY_MAX_RAW_BYTES = 4194304;           // 4 MiB anti-zip-bomb hard cap
const IB_REPLAY_DEFAULT_MAX_TOTAL_BYTES = 262144000; // 250 MiB
const IB_REPLAY_DEFAULT_MAX_FILES = 5000;
const IB_REPLAY_DEFAULT_MAX_PER_PLAYER = 20;
const IB_REPLAY_DEFAULT_TTL_DAYS = 90;
const IB_REPLAY_DEFAULT_UPLOAD_RATE_MAX = 15;
const IB_REPLAY_DEFAULT_UPLOAD_RATE_WINDOW = 600;

/**
 * Resolves explicit server-side replay quotas with safe security bounds (ADR-0012 §3).
 */
function ib_replay_quotas(): array {
    return [
        'maxUploadBytes' => ib_clamp_int(
            getenv('IB_REPLAY_MAX_UPLOAD_BYTES') ?: IB_REPLAY_DEFAULT_MAX_UPLOAD_BYTES,
            16384,
            IB_REPLAY_MAX_RAW_BYTES,
            IB_REPLAY_DEFAULT_MAX_UPLOAD_BYTES
        ),
        'maxRawBytes' => IB_REPLAY_MAX_RAW_BYTES,
        'maxTotalBytes' => ib_clamp_int(
            getenv('IB_REPLAY_MAX_TOTAL_BYTES') ?: IB_REPLAY_DEFAULT_MAX_TOTAL_BYTES,
            32768,
            2147483648,
            IB_REPLAY_DEFAULT_MAX_TOTAL_BYTES
        ),
        'maxFiles' => ib_clamp_int(
            getenv('IB_REPLAY_MAX_FILES') ?: IB_REPLAY_DEFAULT_MAX_FILES,
            2,
            50000,
            IB_REPLAY_DEFAULT_MAX_FILES
        ),
        'maxPerPlayer' => ib_clamp_int(
            getenv('IB_REPLAY_MAX_PER_PLAYER') ?: IB_REPLAY_DEFAULT_MAX_PER_PLAYER,
            1,
            200,
            IB_REPLAY_DEFAULT_MAX_PER_PLAYER
        ),
        'ttlDays' => ib_clamp_int(
            getenv('IB_REPLAY_TTL_DAYS') ?: IB_REPLAY_DEFAULT_TTL_DAYS,
            1,
            365,
            IB_REPLAY_DEFAULT_TTL_DAYS
        ),
        'uploadRateMax' => ib_clamp_int(
            getenv('IB_REPLAY_UPLOAD_RATE_MAX') ?: IB_REPLAY_DEFAULT_UPLOAD_RATE_MAX,
            2,
            200,
            IB_REPLAY_DEFAULT_UPLOAD_RATE_MAX
        ),
        'uploadRateWindowSec' => ib_clamp_int(
            getenv('IB_REPLAY_UPLOAD_RATE_WINDOW') ?: IB_REPLAY_DEFAULT_UPLOAD_RATE_WINDOW,
            10,
            3600,
            IB_REPLAY_DEFAULT_UPLOAD_RATE_WINDOW
        ),
    ];
}

/**
 * Validates an opaque 256-bit client player token (Option 1B: zero IP persisted).
 */
function ib_normalize_player_token(?string $raw): ?string {
    if (!is_string($raw)) {
        return null;
    }
    $tok = trim($raw);
    if (!preg_match('/^[a-zA-Z0-9_-]{32,128}$/', $tok)) {
        return null;
    }
    return $tok;
}

/**
 * Domain-separated SHA-256 hash of a validated opaque player token.
 */
function ib_hash_player_token(string $token): string {
    return hash('sha256', 'ib-player-v1|' . $token);
}

/**
 * Validates a replay identifier (24-char lowercase hex primary key).
 */
function ib_normalize_replay_id(?string $raw): ?string {
    if (!is_string($raw)) {
        return null;
    }
    $id = strtolower(trim($raw));
    return preg_match('/^[a-f0-9]{16,32}$/', $id) ? $id : null;
}

/**
 * Streaming bounded gzip decompression (1 KiB input slices) to stop zip-bombs
 * before memory exhaustion and distinguish 413 (oversize) from 422 (corrupt).
 */
function ib_inflate_gzip_bounded(string $gzBytes, int $maxRawBytes): array {
    $ctx = @inflate_init(ZLIB_ENCODING_GZIP);
    if ($ctx === false) {
        return ['ok' => false, 'status' => 500, 'error' => 'zlib_unavailable'];
    }

    $len = strlen($gzBytes);
    $out = '';
    $outLen = 0;
    $chunkSize = 1024;
    $ended = false;

    for ($pos = 0; $pos < $len; $pos += $chunkSize) {
        $slice = substr($gzBytes, $pos, $chunkSize);
        $piece = @inflate_add($ctx, $slice, ZLIB_NO_FLUSH);
        if (!is_string($piece)) {
            return ['ok' => false, 'status' => 422, 'error' => 'invalid_gzip'];
        }
        $outLen += strlen($piece);
        if ($outLen > $maxRawBytes) {
            return ['ok' => false, 'status' => 413, 'error' => 'decompressed_too_large'];
        }
        $out .= $piece;
        if (inflate_get_status($ctx) === ZLIB_STREAM_END) {
            $ended = true;
            $consumed = inflate_get_read_len($ctx);
            if ($consumed < $len) {
                return ['ok' => false, 'status' => 422, 'error' => 'trailing_gzip_bytes'];
            }
            break;
        }
    }

    if (!$ended) {
        $tail = @inflate_add($ctx, '', ZLIB_FINISH);
        if (!is_string($tail) || inflate_get_status($ctx) !== ZLIB_STREAM_END) {
            return ['ok' => false, 'status' => 422, 'error' => 'truncated_gzip'];
        }
        $outLen += strlen($tail);
        if ($outLen > $maxRawBytes) {
            return ['ok' => false, 'status' => 413, 'error' => 'decompressed_too_large'];
        }
        $out .= $tail;
    }

    return ['ok' => true, 'raw' => $out];
}

/**
 * Validates and extracts authoritative metadata from an uploaded IBR2 binary payload
 * (raw or gzip-compressed). Verifies magic, version, flags, exact length, CRC32 IEEE-802.3,
 * and UTF-8 JSON metadata integrity.
 */
function ib_validate_ibr2_binary(string $uploadedBytes, int $maxUploadBytes, int $maxRawBytes): array {
    $uploadLen = strlen($uploadedBytes);
    if ($uploadLen < IB_REPLAY_HEADER_BYTES) {
        return ['ok' => false, 'status' => 422, 'error' => 'payload_too_short'];
    }
    if ($uploadLen > $maxUploadBytes) {
        return ['ok' => false, 'status' => 413, 'error' => 'payload_too_large'];
    }

    $isGzip = ($uploadedBytes[0] === "\x1f" && $uploadedBytes[1] === "\x8b");
    if ($isGzip) {
        $inflated = ib_inflate_gzip_bounded($uploadedBytes, $maxRawBytes);
        if (!$inflated['ok']) {
            return $inflated;
        }
        $raw = (string) $inflated['raw'];
    } else {
        $raw = $uploadedBytes;
    }

    $rawLen = strlen($raw);
    if ($rawLen < IB_REPLAY_HEADER_BYTES) {
        return ['ok' => false, 'status' => 422, 'error' => 'header_truncated'];
    }
    if ($rawLen > $maxRawBytes) {
        return ['ok' => false, 'status' => 413, 'error' => 'decompressed_too_large'];
    }

    $hdr = unpack(
        'Vmagic/Cversion/Cflags/Csector_id/Ctick_hz/Vseed/Vtotal_ticks/Vbuild_hash/Vmeta_len/Vcrc32/Vreserved',
        substr($raw, 0, IB_REPLAY_HEADER_BYTES)
    );
    if (!is_array($hdr)) {
        return ['ok' => false, 'status' => 422, 'error' => 'header_unpack_failed'];
    }

    if ((int) $hdr['magic'] !== IB_REPLAY_MAGIC) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_magic'];
    }
    if ((int) $hdr['version'] !== IB_REPLAY_VERSION) {
        return ['ok' => false, 'status' => 422, 'error' => 'unsupported_version'];
    }
    $flags = (int) $hdr['flags'];
    if (($flags & ~IB_REPLAY_HEADER_FLAG_MASK) !== 0) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_header_flags'];
    }
    if ((int) $hdr['reserved'] !== 0) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_reserved'];
    }
    $sectorId = (int) $hdr['sector_id'];
    if ($sectorId < 1 || $sectorId > 3) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_sector_id'];
    }
    $tickHz = (int) $hdr['tick_hz'];
    if ($tickHz !== IB_REPLAY_TICK_HZ) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_tick_hz'];
    }
    $metaLen = (int) $hdr['meta_len'];
    if ($metaLen > IB_REPLAY_MAX_META_BYTES) {
        return ['ok' => false, 'status' => 422, 'error' => 'meta_too_large'];
    }
    $totalTicks = (int) $hdr['total_ticks'];
    if ($totalTicks < 1 || $totalTicks > IB_REPLAY_MAX_TICKS) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_total_ticks'];
    }

    $expectedLen = IB_REPLAY_HEADER_BYTES + $metaLen + ($totalTicks * IB_REPLAY_BYTES_PER_TICK);
    if ($rawLen !== $expectedLen) {
        return ['ok' => false, 'status' => 422, 'error' => 'length_mismatch'];
    }

    $actualCrc = crc32(substr($raw, IB_REPLAY_HEADER_BYTES)) & 0xffffffff;
    $expectedCrc = (int) $hdr['crc32'] & 0xffffffff;
    if ($actualCrc !== $expectedCrc) {
        return ['ok' => false, 'status' => 422, 'error' => 'crc32_mismatch'];
    }

    $meta = [];
    if ($metaLen > 0) {
        $metaSlice = substr($raw, IB_REPLAY_HEADER_BYTES, $metaLen);
        if (!mb_check_encoding($metaSlice, 'UTF-8')) {
            return ['ok' => false, 'status' => 422, 'error' => 'invalid_meta_utf8'];
        }
        try {
            $decoded = json_decode($metaSlice, true, 8, JSON_THROW_ON_ERROR);
        } catch (Throwable $e) {
            return ['ok' => false, 'status' => 422, 'error' => 'invalid_meta_json'];
        }
        if (!is_array($decoded) || array_is_list($decoded)) {
            if ($decoded !== []) {
                return ['ok' => false, 'status' => 422, 'error' => 'invalid_meta_object'];
            }
        }
        $meta = $decoded;
    }

    $rawOutcome = strtoupper(ib_clean_str($meta['endFsm'] ?? 'UNKNOWN', 24));
    $outcome = preg_match('/^[A-Z0-9_]{1,24}$/', $rawOutcome) ? $rawOutcome : 'UNKNOWN';

    $checkpoints = is_array($meta['sectorCheckpoints'] ?? null) ? $meta['sectorCheckpoints'] : [];
    $checkpointCount = min(8, count($checkpoints));

    $sha256 = hash('sha256', $uploadedBytes);
    $durationMs = (int) round(($totalTicks * 1000.0) / (float) $tickHz);

    return [
        'ok' => true,
        'parsed' => [
            'sha256' => $sha256,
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
            'duration_ms' => $durationMs,
            'score' => ib_clamp_int($meta['finalScore'] ?? 0, 0, 99999999, 0),
            'outcome' => $outcome,
            'debris_mode' => ($flags & 1) !== 0 ? 'mobile' : 'desktop',
            'gpu_profile_meta' => ib_clean_str($meta['gpuProfile'] ?? '', 24),
            'checkpoint_count' => $checkpointCount,
        ],
    ];
}

/**
 * Validates declarative upload fields accompanying the multipart IBR2 file.
 */
function ib_validate_replay_upload_fields(array $post): array {
    $playerToken = ib_normalize_player_token(is_string($post['player_token'] ?? null) ? $post['player_token'] : null);
    if ($playerToken === null) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_player_token'];
    }

    $runId = ib_clean_str($post['run_id'] ?? '', 64);
    if (!preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $runId)) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_run_id'];
    }

    $sessionId = ib_clean_str($post['session_id'] ?? '', 64);
    if ($sessionId !== '' && !preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $sessionId)) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_session_id'];
    }

    $writeKey = ib_clean_str($post['write_key'] ?? '', 64);
    if ($writeKey !== '' && !preg_match('/^[a-zA-Z0-9_-]{16,64}$/', $writeKey)) {
        return ['ok' => false, 'status' => 422, 'error' => 'invalid_write_key'];
    }

    $rawDev = strtolower(ib_clean_str($post['device_type'] ?? '', 16));
    $deviceType = in_array($rawDev, ['mobile', 'tablet', 'desktop'], true) ? $rawDev : '';

    $gpuProfile = ib_clean_str($post['gpu_profile'] ?? '', 24);
    if ($gpuProfile !== '' && !preg_match('/^[A-Za-z0-9_-]{1,24}$/', $gpuProfile)) {
        $gpuProfile = '';
    }

    return [
        'ok' => true,
        'fields' => [
            'player_hash' => ib_hash_player_token($playerToken),
            'run_id' => $runId,
            'session_id' => $sessionId,
            'write_key' => $writeKey,
            'device_type' => $deviceType,
            'gpu_profile' => $gpuProfile,
        ],
    ];
}
