<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';
require_once __DIR__ . '/src/db.php';
require_once __DIR__ . '/src/validator.php';
require_once __DIR__ . '/src/repository.php';
require_once __DIR__ . '/src/auth.php';

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Robots-Tag: noindex, nofollow');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}
if ($method !== 'POST') {
    http_response_code(405);
    header('Allow: POST, OPTIONS');
    exit;
}
if (!ib_is_same_origin_request()) {
    http_response_code(403);
    exit;
}

$raw = file_get_contents('php://input', false, null, 0, 8193);
if (!is_string($raw) || $raw === '') {
    http_response_code(400);
    exit;
}
if (strlen($raw) > 8192) {
    http_response_code(413);
    exit;
}

if (function_exists('json_validate') && !json_validate($raw, 16)) {
    http_response_code(400);
    exit;
}

$decoded = json_decode($raw, true, 16);
if (!is_array($decoded)) {
    http_response_code(400);
    exit;
}

$normalized = ib_validate_and_normalize_payload($decoded);
if ($normalized === null) {
    http_response_code(422);
    exit;
}

try {
    $dataDir = ib_resolve_data_dir();
    $dbFile = $dataDir . '/telemetry.sqlite';
    $pdo = ib_open_db($dataDir);
    if (!ib_check_rate_limit($pdo, $dataDir . '|ingest', 90, 600)) {
        http_response_code(429);
        header('Retry-After: 600');
        exit;
    }
    $maxSessions = ib_clamp_int(getenv('IB_TELEMETRY_MAX_SESSIONS') ?: 5000, 10, 50000, 5000);
    if (!ib_ensure_db_storage_quota($pdo, $dbFile, 25 * 1024 * 1024)) {
        ib_prune_old_sessions($pdo, max(10, intdiv($maxSessions, 2)));
        if (!ib_ensure_db_storage_quota($pdo, $dbFile, 25 * 1024 * 1024)) {
            http_response_code(507);
            exit;
        }
    }
    if (!ib_upsert_session($pdo, $normalized)) {
        http_response_code(403);
        exit;
    }
    ib_prune_old_sessions($pdo, $maxSessions);
    http_response_code(204);
} catch (Throwable $e) {
    ib_log_error('telemetry', $e);
    http_response_code(500);
}
