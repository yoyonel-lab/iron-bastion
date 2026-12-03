<?php
declare(strict_types=1);

/**
 * Centralized IBR2 binary replay API endpoint (ADR-0012):
 * - POST (default/upload): multipart/form-data upload, strict magic/CRC32/zip-bomb validation,
 *   same-origin + write-key guard, atomic SHA-256 deduplicated storage outside webroot, quota/TTL pruning.
 * - POST (action=delete): admin-only CSRF-protected deletion.
 * - GET (action=list): player-isolated list (X-IB-Player-Token) OR admin full filtered list (ib_dash_auth/Bearer).
 * - GET (action=download&id=<hex>): owner OR admin binary download (zero public third-party exposure).
 * - GET (action=stats): admin-only storage & quota observability summary.
 */

require_once __DIR__ . '/src/bootstrap.php';
require_once __DIR__ . '/src/db.php';
require_once __DIR__ . '/src/validator.php';
require_once __DIR__ . '/src/repository.php';
require_once __DIR__ . '/src/auth.php';
require_once __DIR__ . '/src/replay_validator.php';
require_once __DIR__ . '/src/replay_repository.php';

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Robots-Tag: noindex, nofollow');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');

/**
 * Encodes an API payload as XSS-safe JSON (`<`, `>`, `&`, `'`, `"` hex-escaped).
 *
 * @psalm-taint-escape html
 * @psalm-taint-escape has_quotes
 */
function ib_replay_encode_json(array $payload): string {
    $json = json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);
    return is_string($json) ? $json : '{"ok":false}';
}

function ib_replay_json(int $status, array $payload): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo ib_replay_encode_json($payload);
    exit;
}

/**
 * Strips all non-hex characters for safe HTTP header interpolation.
 *
 * @psalm-taint-escape header
 */
function ib_replay_safe_hex(string $raw, string $fallback = ''): string {
    $clean = preg_replace('/[^a-f0-9]/', '', strtolower($raw)) ?? '';
    return $clean !== '' ? $clean : $fallback;
}

function ib_read_player_token_header(): ?string {
    $raw = (string) ($_SERVER['HTTP_X_IB_PLAYER_TOKEN'] ?? '');
    if ($raw === '' && function_exists('getallheaders')) {
        foreach (getallheaders() as $k => $v) {
            if (strcasecmp((string) $k, 'X-IB-Player-Token') === 0) {
                $raw = (string) $v;
                break;
            }
        }
    }
    return ib_normalize_player_token($raw);
}

/**
 * Safely reads uploaded binary bytes from PHP's verified temporary upload file.
 */
function ib_read_uploaded_replay_file(array $files, int $maxUploadBytes): array {
    if (!isset($files['replay']) || !is_array($files['replay'])) {
        return ['ok' => false, 'status' => 400, 'error' => 'missing_replay_file'];
    }
    $entry = $files['replay'];
    $err = (int) ($entry['error'] ?? UPLOAD_ERR_NO_FILE);
    if ($err === UPLOAD_ERR_INI_SIZE || $err === UPLOAD_ERR_FORM_SIZE) {
        return ['ok' => false, 'status' => 413, 'error' => 'payload_too_large'];
    }
    if ($err !== UPLOAD_ERR_OK) {
        return ['ok' => false, 'status' => 400, 'error' => 'upload_failed'];
    }
    $tmpPath = (string) ($entry['tmp_name'] ?? '');
    if ($tmpPath === '' || !is_uploaded_file($tmpPath)) {
        return ['ok' => false, 'status' => 400, 'error' => 'invalid_upload_source'];
    }
    $size = @filesize($tmpPath);
    if (!is_int($size) || $size < IB_REPLAY_HEADER_BYTES) {
        return ['ok' => false, 'status' => 422, 'error' => 'payload_too_short'];
    }
    if ($size > $maxUploadBytes) {
        return ['ok' => false, 'status' => 413, 'error' => 'payload_too_large'];
    }
    /** @psalm-suppress TaintedFile Path is strictly verified via is_uploaded_file() (PHP-managed upload_tmp_dir). */
    $bytes = @file_get_contents($tmpPath, false, null, 0, $maxUploadBytes + 1);
    if (!is_string($bytes) || $bytes === '') {
        return ['ok' => false, 'status' => 400, 'error' => 'read_failed'];
    }
    if (strlen($bytes) > $maxUploadBytes) {
        return ['ok' => false, 'status' => 413, 'error' => 'payload_too_large'];
    }
    return ['ok' => true, 'bytes' => $bytes];
}

function ib_resolve_admin_auth(PDO $pdo, string $dataDir): array {
    $dashToken = ib_load_dashboard_token($dataDir);
    if ($dashToken === null) {
        return ['authed' => false, 'attempted' => false, 'csrf' => '', 'configured' => false];
    }
    $auth = ib_authenticate_dashboard($pdo, $dashToken);
    if ($auth['attempted'] && !$auth['authed']) {
        if (!ib_check_rate_limit($pdo, $dataDir . '|auth', 15, 900)) {
            header('Retry-After: 900');
            ib_replay_json(429, ['ok' => false, 'error' => 'auth_rate_limited']);
        }
    }
    $auth['configured'] = true;
    return $auth;
}

function ib_handle_replay_upload(PDO $pdo, string $dataDir, array $quotas): void {
    if (!ib_is_same_origin_request()) {
        ib_replay_json(403, ['ok' => false, 'error' => 'forbidden_origin']);
    }

    if (!ib_check_rate_limit(
        $pdo,
        $dataDir . '|replay_upload',
        (int) $quotas['uploadRateMax'],
        (int) $quotas['uploadRateWindowSec']
    )) {
        header('Retry-After: ' . (int) $quotas['uploadRateWindowSec']);
        ib_replay_json(429, ['ok' => false, 'error' => 'rate_limited']);
    }

    $contentLen = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($contentLen > ((int) $quotas['maxUploadBytes'] + 65536)) {
        ib_replay_json(413, ['ok' => false, 'error' => 'payload_too_large']);
    }

    $fieldsRes = ib_validate_replay_upload_fields($_POST);
    if (!$fieldsRes['ok']) {
        ib_replay_json((int) $fieldsRes['status'], ['ok' => false, 'error' => $fieldsRes['error']]);
    }

    $fileRes = ib_read_uploaded_replay_file($_FILES, (int) $quotas['maxUploadBytes']);
    if (!$fileRes['ok']) {
        ib_replay_json((int) $fileRes['status'], ['ok' => false, 'error' => $fileRes['error']]);
    }

    $bytes = (string) $fileRes['bytes'];
    $binRes = ib_validate_ibr2_binary($bytes, (int) $quotas['maxUploadBytes'], (int) $quotas['maxRawBytes']);
    if (!$binRes['ok']) {
        ib_replay_json((int) $binRes['status'], ['ok' => false, 'error' => $binRes['error']]);
    }

    $stored = ib_store_replay($pdo, $dataDir, $binRes['parsed'], $fieldsRes['fields'], $bytes, $quotas);
    if (!$stored['ok']) {
        ib_replay_json((int) $stored['status'], ['ok' => false, 'error' => $stored['error']]);
    }

    $row = $stored['row'];
    ib_replay_json((int) $stored['status'], [
        'ok' => true,
        'created' => (bool) $stored['created'],
        'deduped_blob' => (bool) $stored['deduped_blob'],
        'replay' => ib_format_replay_row($row, false),
    ]);
}

function ib_handle_replay_delete(PDO $pdo, string $dataDir): void {
    $auth = ib_resolve_admin_auth($pdo, $dataDir);
    if (!$auth['authed']) {
        ib_replay_json(401, ['ok' => false, 'error' => 'unauthorized']);
    }
    $postedCsrf = (string) ($_POST['csrf'] ?? '');
    if ($postedCsrf === '' || !hash_equals((string) $auth['csrf'], $postedCsrf)) {
        ib_replay_json(403, ['ok' => false, 'error' => 'invalid_csrf']);
    }
    $id = ib_normalize_replay_id(is_string($_POST['id'] ?? null) ? $_POST['id'] : null);
    if ($id === null) {
        ib_replay_json(400, ['ok' => false, 'error' => 'invalid_id']);
    }
    $deleted = ib_delete_replay($pdo, $dataDir, $id);
    if (!$deleted) {
        ib_replay_json(404, ['ok' => false, 'error' => 'not_found']);
    }
    ib_replay_json(200, ['ok' => true, 'deleted' => true, 'id' => $id]);
}

function ib_handle_replay_player_delete(PDO $pdo, string $dataDir): void {
    if (!ib_is_same_origin_request()) {
        ib_replay_json(403, ['ok' => false, 'error' => 'forbidden_origin']);
    }
    if (!ib_check_rate_limit($pdo, $dataDir . '|replay_read', 120, 600)) {
        header('Retry-After: 600');
        ib_replay_json(429, ['ok' => false, 'error' => 'rate_limited']);
    }
    $playerToken = ib_read_player_token_header()
        ?? ib_normalize_player_token(is_string($_POST['player_token'] ?? null) ? $_POST['player_token'] : null);
    if ($playerToken === null) {
        ib_replay_json(401, ['ok' => false, 'error' => 'missing_player_token']);
    }
    $id = ib_normalize_replay_id(is_string($_POST['id'] ?? null) ? $_POST['id'] : null);
    if ($id === null) {
        ib_replay_json(400, ['ok' => false, 'error' => 'invalid_id']);
    }
    $res = ib_soft_delete_replay_for_player($pdo, $id, ib_hash_player_token($playerToken));
    if (!$res['ok']) {
        ib_replay_json((int) $res['status'], ['ok' => false, 'error' => $res['error']]);
    }
    ib_replay_json(200, [
        'ok' => true,
        'deleted' => true,
        'soft_deleted' => true,
        'id' => $id,
        'player_deleted_at' => $res['player_deleted_at'],
    ]);
}

function ib_handle_replay_list(PDO $pdo, string $dataDir): void {
    $scope = strtolower(trim((string) ($_GET['scope'] ?? 'player')));
    $auth = ib_resolve_admin_auth($pdo, $dataDir);

    if ($scope === 'admin') {
        if (!$auth['authed']) {
            ib_replay_json(401, ['ok' => false, 'error' => 'unauthorized']);
        }
        $filters = [
            'sim_version' => $_GET['sim_version'] ?? null,
            'app_version' => $_GET['app_version'] ?? '',
            'outcome' => $_GET['outcome'] ?? '',
            'device_type' => $_GET['device_type'] ?? '',
            'gpu_profile' => $_GET['gpu_profile'] ?? '',
            'session_id' => $_GET['session_id'] ?? '',
            'sector_id' => $_GET['sector_id'] ?? null,
            'min_score' => $_GET['min_score'] ?? null,
            'days' => $_GET['days'] ?? null,
            'q' => $_GET['q'] ?? '',
            'player_prefix' => $_GET['player'] ?? '',
            'visibility' => $_GET['visibility'] ?? '',
            'sort' => $_GET['sort'] ?? 'newest',
        ];
        $limit = ib_clamp_int($_GET['limit'] ?? 50, 1, 200, 50);
        $offset = ib_clamp_int($_GET['offset'] ?? 0, 0, 100000, 0);
        $res = ib_list_replays($pdo, $filters, $limit, $offset, true);
        ib_replay_json(200, ['ok' => true, 'scope' => 'admin'] + $res);
    }

    $playerToken = ib_read_player_token_header();
    if ($playerToken === null) {
        ib_replay_json(401, ['ok' => false, 'error' => 'missing_player_token']);
    }
    $limit = ib_clamp_int($_GET['limit'] ?? IB_REPLAY_DEFAULT_MAX_PER_PLAYER, 1, IB_REPLAY_DEFAULT_MAX_PER_PLAYER, IB_REPLAY_DEFAULT_MAX_PER_PLAYER);
    $offset = ib_clamp_int($_GET['offset'] ?? 0, 0, 200, 0);
    $res = ib_list_replays($pdo, ['player_hash' => ib_hash_player_token($playerToken)], $limit, $offset, false);
    ib_replay_json(200, ['ok' => true, 'scope' => 'player'] + $res);
}

function ib_handle_replay_download(PDO $pdo, string $dataDir): void {
    $id = ib_normalize_replay_id(is_string($_GET['id'] ?? null) ? $_GET['id'] : null);
    if ($id === null) {
        ib_replay_json(400, ['ok' => false, 'error' => 'invalid_id']);
    }

    $auth = ib_resolve_admin_auth($pdo, $dataDir);
    $playerToken = ib_read_player_token_header();

    if (!$auth['authed'] && $playerToken === null) {
        ib_replay_json(401, ['ok' => false, 'error' => 'unauthorized']);
    }

    $row = ib_get_replay_by_id($pdo, $id);
    if ($row === null) {
        ib_replay_json(404, ['ok' => false, 'error' => 'not_found']);
    }

    if (!$auth['authed']) {
        $callerHash = ib_hash_player_token((string) $playerToken);
        if (!hash_equals((string) $row['player_hash'], $callerHash)) {
            ib_replay_json(403, ['ok' => false, 'error' => 'forbidden']);
        }
        if (!empty($row['player_deleted_at'])) {
            ib_replay_json(404, ['ok' => false, 'error' => 'not_found']);
        }
    }

    $sha256 = (string) $row['sha256'];
    $blobInfo = ib_resolve_readable_replay_blob($dataDir, $sha256);
    if ($blobInfo === null) {
        ib_replay_json(404, ['ok' => false, 'error' => 'blob_missing']);
    }

    $safeId = ib_replay_safe_hex((string) $row['id'], 'replay');
    $safeSha = ib_replay_safe_hex($sha256);
    $simVer = (int) ($row['sim_version'] ?? 1);

    http_response_code(200);
    header('Content-Type: application/octet-stream');
    header('Content-Disposition: attachment; filename="iron-bastion-' . $safeId . '.ibr2"');
    header('Content-Length: ' . $blobInfo['size']);
    header('X-IB-Replay-Sim-Version: ' . $simVer);
    header('X-IB-Replay-Sha256: ' . $safeSha);
    ib_stream_replay_blob($dataDir, $sha256);
    exit;
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}
if ($method !== 'POST' && $method !== 'GET') {
    http_response_code(405);
    header('Allow: GET, POST, OPTIONS');
    exit;
}

try {
    $dataDir = ib_resolve_data_dir();
    $pdo = ib_open_db($dataDir);
    $quotas = ib_replay_quotas();

    if ($method === 'POST') {
        $postAction = strtolower(trim((string) ($_POST['action'] ?? 'upload')));
        if ($postAction === 'delete') {
            ib_handle_replay_delete($pdo, $dataDir);
        }
        if ($postAction === 'player_delete') {
            ib_handle_replay_player_delete($pdo, $dataDir);
        }
        ib_handle_replay_upload($pdo, $dataDir, $quotas);
    }

    if (!ib_check_rate_limit($pdo, $dataDir . '|replay_read', 120, 600)) {
        header('Retry-After: 600');
        ib_replay_json(429, ['ok' => false, 'error' => 'rate_limited']);
    }

    $action = strtolower(trim((string) ($_GET['action'] ?? '')));
    if ($action === 'list') {
        ib_handle_replay_list($pdo, $dataDir);
    }
    if ($action === 'download') {
        ib_handle_replay_download($pdo, $dataDir);
    }
    if ($action === 'stats') {
        $auth = ib_resolve_admin_auth($pdo, $dataDir);
        if (!$auth['authed']) {
            ib_replay_json(401, ['ok' => false, 'error' => 'unauthorized']);
        }
        ib_replay_json(200, [
            'ok' => true,
            'stats' => ib_replay_storage_stats($pdo),
            'quotas' => $quotas,
        ]);
    }

    // Fail-closed default for unauthenticated probes (e.g. deploy smoke check GET /api/replays.php -> 401)
    ib_replay_json(401, ['ok' => false, 'error' => 'unauthorized']);
} catch (Throwable $e) {
    ib_log_error('replays', $e);
    ib_replay_json(500, ['ok' => false, 'error' => 'internal_error']);
}
