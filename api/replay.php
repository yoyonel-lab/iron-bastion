<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';
require_once __DIR__ . '/src/db.php';
require_once __DIR__ . '/src/validator.php';
require_once __DIR__ . '/src/repository.php';
require_once __DIR__ . '/src/replay_store.php';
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

$raw = file_get_contents('php://input', false, null, 0, IB_REPLAY_MAX_UPLOAD_BYTES + 1);
if (!is_string($raw) || $raw === '') {
    http_response_code(400);
    exit;
}
if (strlen($raw) > IB_REPLAY_MAX_UPLOAD_BYTES) {
    http_response_code(413);
    exit;
}

$sessionId = ib_clean_str($_SERVER['HTTP_X_IB_SESSION_ID'] ?? '', 64);
$writeKey = ib_clean_str($_SERVER['HTTP_X_IB_WRITE_KEY'] ?? '', 64);
$encoding = strtolower(ib_clean_str($_SERVER['HTTP_X_IB_ENCODING'] ?? 'gzip', 8));
if ($encoding !== 'gzip' && $encoding !== 'json') {
    http_response_code(400);
    exit;
}
if (!ib_validate_replay_blob($raw, $encoding)) {
    http_response_code(422);
    exit;
}

$meta = [
    'session_id' => $sessionId,
    'write_key' => $writeKey,
    'run_index' => ib_clamp_int($_SERVER['HTTP_X_IB_RUN_INDEX'] ?? 0, 0, IB_REPLAY_MAX_RUN_INDEX, 0),
    'encoding' => $encoding,
    'total_ticks' => ib_clamp_int($_SERVER['HTTP_X_IB_TOTAL_TICKS'] ?? 0, 1, 10000000, 0),
    'keyframes' => ib_clamp_int($_SERVER['HTTP_X_IB_KEYFRAMES'] ?? 0, 1, 100000, 0),
    'seed' => ib_clamp_int($_SERVER['HTTP_X_IB_SEED'] ?? 0, 0, 4294967295, 0),
    'has_error' => ib_parse_bool($_SERVER['HTTP_X_IB_HAS_ERROR'] ?? '0'),
    'outcome' => ib_clean_str($_SERVER['HTTP_X_IB_OUTCOME'] ?? 'PARTIAL', 24) ?: 'PARTIAL',
    'git_sha' => ib_clean_str($_SERVER['HTTP_X_IB_GIT_SHA'] ?? '', 16),
    'app_version' => ib_clean_str($_SERVER['HTTP_X_IB_APP_VERSION'] ?? '', 32),
];

try {
    $dataDir = ib_resolve_data_dir();
    $pdo = ib_open_db($dataDir);
    if (!ib_check_rate_limit($pdo, $dataDir . '|replay_upload', 30, 600)) {
        http_response_code(429);
        header('Retry-After: 600');
        exit;
    }
    if (!ib_store_session_replay($pdo, $dataDir, $meta, $raw)) {
        http_response_code(403);
        exit;
    }
    http_response_code(204);
} catch (Throwable $e) {
    ib_log_error('replay', $e);
    http_response_code(500);
}
