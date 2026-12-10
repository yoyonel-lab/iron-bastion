<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';
require_once __DIR__ . '/src/db.php';
require_once __DIR__ . '/src/validator.php';
require_once __DIR__ . '/src/repository.php';
require_once __DIR__ . '/src/auth.php';

ib_send_security_headers();
$abort = static function (int $code, ?string $hdr = null): never {
    http_response_code($code);
    if ($hdr !== null) header($hdr);
    exit;
};

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') $abort(204);
if ($method !== 'POST') $abort(405, 'Allow: POST, OPTIONS');
if (!ib_is_same_origin_request()) $abort(403);

$raw = file_get_contents('php://input', false, null, 0, 8193);
if (!is_string($raw) || $raw === '') $abort(400);
if (strlen($raw) > 8192) $abort(413);
if (function_exists('json_validate') && !json_validate($raw, 16)) $abort(400);

$decoded = json_decode($raw, true, 16);
if (!is_array($decoded)) $abort(400);
$normalized = ib_validate_and_normalize_payload($decoded);
if ($normalized === null) $abort(422);

try {
    $dataDir = ib_resolve_data_dir();
    $dbFile = $dataDir . '/telemetry.sqlite';
    $pdo = ib_open_db($dataDir);
    if (!ib_check_rate_limit($pdo, $dataDir . '|ingest', 90, 600)) $abort(429, 'Retry-After: 600');
    $maxSessions = ib_clamp_int(getenv('IB_TELEMETRY_MAX_SESSIONS') ?: 5000, 10, 50000, 5000);
    if (!ib_ensure_db_storage_quota($pdo, $dbFile, 25 * 1024 * 1024)) {
        ib_prune_old_sessions($pdo, max(10, intdiv($maxSessions, 2)));
        if (!ib_ensure_db_storage_quota($pdo, $dbFile, 25 * 1024 * 1024)) $abort(507);
    }
    if (!ib_upsert_session($pdo, $normalized)) $abort(403);
    ib_prune_old_sessions($pdo, $maxSessions);
    http_response_code(204);
} catch (Throwable $e) {
    ib_log_error('telemetry', $e);
    http_response_code(500);
}
