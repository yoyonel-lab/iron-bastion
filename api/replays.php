<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';
require_once __DIR__ . '/src/db.php';
require_once __DIR__ . '/src/validator.php';
require_once __DIR__ . '/src/repository.php';
require_once __DIR__ . '/src/auth.php';
require_once __DIR__ . '/src/replay_validator.php';
require_once __DIR__ . '/src/replay_repository.php';

ib_send_security_headers();

/**
 * Encodes an API payload as XSS-safe JSON (`<`, `>`, `&`, `'`, `"` hex-escaped).
 *
 * @psalm-taint-escape html
 * @psalm-taint-escape has_quotes
 */
function ib_replay_encode_json(array $payload): string {
    return json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?: '{"ok":false}';
}

function ib_replay_json(int $status, array $payload): never {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo ib_replay_encode_json($payload);
    exit;
}

function ib_replay_fail(int $status, string $error): never {
    ib_replay_json($status, ['ok' => false, 'error' => $error]);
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
    return ib_normalize_player_token(ib_read_header('HTTP_X_IB_PLAYER_TOKEN', 'X-IB-Player-Token'));
}

function ib_read_uploaded_replay_file(array $files, int $maxUploadBytes): array {
    if (!isset($files['replay']) || !is_array($files['replay'])) return ib_replay_err(400, 'missing_replay_file');
    $entry = $files['replay'];
    $err = (int) ($entry['error'] ?? UPLOAD_ERR_NO_FILE);
    if ($err === UPLOAD_ERR_INI_SIZE || $err === UPLOAD_ERR_FORM_SIZE) return ib_replay_err(413, 'payload_too_large');
    if ($err !== UPLOAD_ERR_OK) return ib_replay_err(400, 'upload_failed');
    $tmpPath = (string) ($entry['tmp_name'] ?? '');
    if ($tmpPath === '' || !is_uploaded_file($tmpPath)) return ib_replay_err(400, 'invalid_upload_source');
    $size = @filesize($tmpPath);
    if (!is_int($size) || $size < IB_REPLAY_HEADER_BYTES) return ib_replay_err(422, 'payload_too_short');
    if ($size > $maxUploadBytes) return ib_replay_err(413, 'payload_too_large');
    /** @psalm-suppress TaintedFile Path is strictly verified via is_uploaded_file() (PHP-managed upload_tmp_dir). */
    $bytes = @file_get_contents($tmpPath, false, null, 0, $maxUploadBytes + 1);
    if (!is_string($bytes) || $bytes === '') return ib_replay_err(400, 'read_failed');
    return strlen($bytes) > $maxUploadBytes ? ib_replay_err(413, 'payload_too_large') : ['ok' => true, 'bytes' => $bytes];
}

function ib_resolve_admin_auth(PDO $pdo, string $dataDir): array {
    if (($dashToken = ib_load_dashboard_token($dataDir)) === null) return ['authed' => false, 'attempted' => false, 'csrf' => '', 'configured' => false];
    $auth = ib_authenticate_dashboard($pdo, $dashToken);
    if ($auth['attempted'] && !$auth['authed'] && !ib_check_rate_limit($pdo, $dataDir . '|auth', 15, 900)) {
        header('Retry-After: 900');
        ib_replay_fail(429, 'auth_rate_limited');
    }
    return $auth + ['configured' => true];
}

function ib_handle_replay_upload(PDO $pdo, string $dataDir, array $quotas): never {
    if (!ib_is_same_origin_request()) ib_replay_fail(403, 'forbidden_origin');
    if (!ib_check_rate_limit($pdo, $dataDir . '|replay_upload', (int) $quotas['uploadRateMax'], (int) $quotas['uploadRateWindowSec'])) {
        header('Retry-After: ' . (int) $quotas['uploadRateWindowSec']);
        ib_replay_fail(429, 'rate_limited');
    }
    if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > ((int) $quotas['maxUploadBytes'] + 65536)) ib_replay_fail(413, 'payload_too_large');
    if (!($fieldsRes = ib_validate_replay_upload_fields($_POST))['ok']) ib_replay_fail((int) $fieldsRes['status'], (string) $fieldsRes['error']);
    if (!($fileRes = ib_read_uploaded_replay_file($_FILES, (int) $quotas['maxUploadBytes']))['ok']) ib_replay_fail((int) $fileRes['status'], (string) $fileRes['error']);
    $bytes = (string) $fileRes['bytes'];
    if (!($binRes = ib_validate_ibr2_binary($bytes, (int) $quotas['maxUploadBytes'], (int) $quotas['maxRawBytes']))['ok']) ib_replay_fail((int) $binRes['status'], (string) $binRes['error']);
    if (!($stored = ib_store_replay($pdo, $dataDir, $binRes['parsed'], $fieldsRes['fields'], $bytes, $quotas))['ok']) ib_replay_fail((int) $stored['status'], (string) $stored['error']);
    ib_replay_json((int) $stored['status'], ['ok' => true, 'created' => (bool) $stored['created'], 'upgraded' => (bool) ($stored['upgraded'] ?? false), 'deduped_blob' => (bool) $stored['deduped_blob'], 'replay' => ib_format_replay_row($stored['row'], false)]);
}

function ib_handle_replay_delete(PDO $pdo, string $dataDir): never {
    $auth = ib_resolve_admin_auth($pdo, $dataDir);
    if (!$auth['authed']) ib_replay_fail(401, 'unauthorized');
    $postedCsrf = (string) ($_POST['csrf'] ?? '');
    if ($postedCsrf === '' || !hash_equals((string) $auth['csrf'], $postedCsrf)) ib_replay_fail(403, 'invalid_csrf');
    if (($id = ib_normalize_replay_id(is_string($_POST['id'] ?? null) ? $_POST['id'] : null)) === null) ib_replay_fail(400, 'invalid_id');
    if (!ib_delete_replay($pdo, $dataDir, $id)) ib_replay_fail(404, 'not_found');
    ib_replay_json(200, ['ok' => true, 'deleted' => true, 'id' => $id]);
}

function ib_handle_replay_player_delete(PDO $pdo, string $dataDir): never {
    if (!ib_is_same_origin_request()) ib_replay_fail(403, 'forbidden_origin');
    if (!ib_check_rate_limit($pdo, $dataDir . '|replay_read', 120, 600)) { header('Retry-After: 600'); ib_replay_fail(429, 'rate_limited'); }
    $tok = ib_read_player_token_header() ?? ib_normalize_player_token(is_string($_POST['player_token'] ?? null) ? $_POST['player_token'] : null);
    if ($tok === null) ib_replay_fail(401, 'missing_player_token');
    if (($id = ib_normalize_replay_id(is_string($_POST['id'] ?? null) ? $_POST['id'] : null)) === null) ib_replay_fail(400, 'invalid_id');
    if (!($res = ib_soft_delete_replay_for_player($pdo, $id, ib_hash_player_token($tok)))['ok']) ib_replay_fail((int) $res['status'], (string) $res['error']);
    ib_replay_json(200, ['ok' => true, 'deleted' => true, 'soft_deleted' => true, 'id' => $id, 'player_deleted_at' => $res['player_deleted_at']]);
}

function ib_handle_replay_list(PDO $pdo, string $dataDir): never {
    $scope = strtolower(trim((string) ($_GET['scope'] ?? 'player')));
    $auth = ib_resolve_admin_auth($pdo, $dataDir);
    if ($scope === 'admin') {
        if (!$auth['authed']) ib_replay_fail(401, 'unauthorized');
        $filters = [
            'sim_version' => $_GET['sim_version'] ?? null, 'app_version' => $_GET['app_version'] ?? '', 'outcome' => $_GET['outcome'] ?? '',
            'device_type' => $_GET['device_type'] ?? '', 'gpu_profile' => $_GET['gpu_profile'] ?? '', 'session_id' => $_GET['session_id'] ?? '',
            'sector_id' => $_GET['sector_id'] ?? null, 'min_score' => $_GET['min_score'] ?? null, 'days' => $_GET['days'] ?? null,
            'q' => $_GET['q'] ?? '', 'player_prefix' => $_GET['player'] ?? '', 'visibility' => $_GET['visibility'] ?? '', 'sort' => $_GET['sort'] ?? 'newest',
        ];
        ib_replay_json(200, ['ok' => true, 'scope' => 'admin'] + ib_list_replays($pdo, $filters, ib_clamp_int($_GET['limit'] ?? 50, 1, 200, 50), ib_clamp_int($_GET['offset'] ?? 0, 0, 100000, 0), true));
    }
    if (($tok = ib_read_player_token_header()) === null) ib_replay_fail(401, 'missing_player_token');
    $lim = ib_clamp_int($_GET['limit'] ?? IB_REPLAY_DEFAULT_MAX_PER_PLAYER, 1, IB_REPLAY_DEFAULT_MAX_PER_PLAYER, IB_REPLAY_DEFAULT_MAX_PER_PLAYER);
    ib_replay_json(200, ['ok' => true, 'scope' => 'player'] + ib_list_replays($pdo, ['player_hash' => ib_hash_player_token($tok)], $lim, ib_clamp_int($_GET['offset'] ?? 0, 0, 200, 0), false));
}

function ib_handle_replay_download(PDO $pdo, string $dataDir): never {
    if (($id = ib_normalize_replay_id(is_string($_GET['id'] ?? null) ? $_GET['id'] : null)) === null) ib_replay_fail(400, 'invalid_id');
    $auth = ib_resolve_admin_auth($pdo, $dataDir);
    $tok = ib_read_player_token_header();
    if (!$auth['authed'] && $tok === null) ib_replay_fail(401, 'unauthorized');
    if (($row = ib_get_replay_by_id($pdo, $id)) === null) ib_replay_fail(404, 'not_found');
    if (!$auth['authed']) {
        if (!hash_equals((string) $row['player_hash'], ib_hash_player_token((string) $tok))) ib_replay_fail(403, 'forbidden');
        if (!empty($row['player_deleted_at'])) ib_replay_fail(404, 'not_found');
    }
    $sha256 = (string) $row['sha256'];
    if (($blobInfo = ib_resolve_readable_replay_blob($dataDir, $sha256)) === null) ib_replay_fail(404, 'blob_missing');
    http_response_code(200);
    header('Content-Type: application/octet-stream');
    header('Content-Disposition: attachment; filename="iron-bastion-' . ib_replay_safe_hex((string) $row['id'], 'replay') . '.ibr2"');
    header('Content-Length: ' . $blobInfo['size']);
    header('X-IB-Replay-Sim-Version: ' . (int) ($row['sim_version'] ?? 1));
    header('X-IB-Replay-Sha256: ' . ib_replay_safe_hex($sha256));
    ib_stream_replay_blob($dataDir, $sha256);
    exit;
}

function ib_handle_replay_ghost_download(PDO $pdo, string $dataDir): never {
    if (($id = ib_normalize_replay_id(is_string($_GET['id'] ?? null) ? $_GET['id'] : null)) === null) ib_replay_fail(400, 'invalid_id');
    if (($row = ib_get_replay_by_id($pdo, $id)) === null) ib_replay_fail(404, 'not_found');
    if ((int) ($row['expires_at'] ?? 0) <= time() || !empty($row['player_deleted_at'])) ib_replay_fail(404, 'not_found');
    $sha256 = (string) $row['sha256'];
    if (($blobInfo = ib_resolve_readable_replay_blob($dataDir, $sha256)) === null) ib_replay_fail(404, 'blob_missing');
    http_response_code(200);
    header('Content-Type: application/octet-stream');
    header('Content-Disposition: attachment; filename="iron-bastion-ghost-' . ib_replay_safe_hex((string) $row['id'], 'replay') . '.ibr2"');
    header('Content-Length: ' . $blobInfo['size']);
    header('Cache-Control: no-store');
    header('X-IB-Replay-Sim-Version: ' . (int) ($row['sim_version'] ?? 1));
    header('X-IB-Replay-Sha256: ' . ib_replay_safe_hex($sha256));
    ib_stream_replay_blob($dataDir, $sha256);
    exit;
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') { http_response_code(204); exit; }
if ($method !== 'POST' && $method !== 'GET') { http_response_code(405); header('Allow: GET, POST, OPTIONS'); exit; }

try {
    $dataDir = ib_resolve_data_dir();
    $pdo = ib_open_db($dataDir);
    $quotas = ib_replay_quotas();
    if ($method === 'POST') {
        match (strtolower(trim((string) ($_POST['action'] ?? 'upload')))) {
            'delete' => ib_handle_replay_delete($pdo, $dataDir),
            'player_delete' => ib_handle_replay_player_delete($pdo, $dataDir),
            default => ib_handle_replay_upload($pdo, $dataDir, $quotas),
        };
    }
    if (!ib_check_rate_limit($pdo, $dataDir . '|replay_read', 120, 600)) { header('Retry-After: 600'); ib_replay_fail(429, 'rate_limited'); }
    $action = strtolower(trim((string) ($_GET['action'] ?? '')));
    if ($action === 'list') ib_handle_replay_list($pdo, $dataDir);
    if ($action === 'download') ib_handle_replay_download($pdo, $dataDir);
    if ($action === 'ghost') ib_handle_replay_ghost_download($pdo, $dataDir);
    if ($action === 'stats') {
        if (!ib_resolve_admin_auth($pdo, $dataDir)['authed']) ib_replay_fail(401, 'unauthorized');
        ib_replay_json(200, ['ok' => true, 'stats' => ib_replay_storage_stats($pdo), 'quotas' => $quotas]);
    }
    ib_replay_fail(401, 'unauthorized');
} catch (Throwable $e) {
    ib_log_error('replays', $e);
    ib_replay_fail(500, 'internal_error');
}
