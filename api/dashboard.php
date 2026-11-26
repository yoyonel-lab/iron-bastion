<?php
declare(strict_types=1);

require_once __DIR__ . '/src/db.php';
require_once __DIR__ . '/src/validator.php';
require_once __DIR__ . '/src/repository.php';
require_once __DIR__ . '/src/analytics.php';
require_once __DIR__ . '/src/auth.php';

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Robots-Tag: noindex, nofollow');
header('X-Frame-Options: DENY');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");

$token = ib_load_dashboard_token();
if ($token === null) {
    http_response_code(503);
    header('Content-Type: text/plain; charset=utf-8');
    echo "Telemetry dashboard not initialized. Run: task telemetry:init-token\n";
    exit;
}

$loginError = '';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$selfPath = strtok((string) ($_SERVER['REQUEST_URI'] ?? 'dashboard.php'), '?') ?: 'dashboard.php';
$dataDir = ib_resolve_data_dir();

if ($method === 'POST' && ($_POST['action'] ?? '') === 'login') {
    $pdoLogin = ib_open_db($dataDir);
    if (!ib_check_rate_limit($pdoLogin, $dataDir . '|dash_login', 15, 600)) {
        http_response_code(429);
        header('Retry-After: 600');
        header('Content-Type: text/html; charset=utf-8');
        $loginError = 'Too many login attempts. Try again later.';
        require __DIR__ . '/views/login.php';
        exit;
    }
    $submitted = trim((string) ($_POST['token'] ?? ''));
    if (hash_equals($token, $submitted)) {
        ib_set_dashboard_cookie(ib_dashboard_cookie_value($token), 86400 * 30);
        header('Location: ' . $selfPath);
        exit;
    }
    usleep(250000);
    $loginError = 'Invalid access token.';
}

if ($method === 'POST' && ($_POST['action'] ?? '') === 'logout') {
    ib_set_dashboard_cookie('', -3600);
    header('Location: ' . $selfPath);
    exit;
}

if (!ib_is_dashboard_authed($token)) {
    http_response_code(401);
    header('Content-Type: text/html; charset=utf-8');
    require __DIR__ . '/views/login.php';
    exit;
}

$pdo = ib_open_db();
$csrfToken = ib_dashboard_csrf_token($token);

if ($method === 'POST' && ($_POST['action'] ?? '') === 'delete') {
    $postedCsrf = (string) ($_POST['csrf'] ?? '');
    $delId = ib_clean_str($_POST['session_id'] ?? '', 64);
    if (hash_equals($csrfToken, $postedCsrf) && $delId !== '') {
        ib_delete_session($pdo, $delId);
    }
    header('Location: ' . ((string) ($_SERVER['REQUEST_URI'] ?? $selfPath)));
    exit;
}

$days = ib_clamp_int($_GET['days'] ?? 30, 0, 3650, 30);
$deviceFilter = ib_clean_str($_GET['device'] ?? 'all', 16);
$refFilter = ib_clean_str($_GET['ref'] ?? '', 24);
$versionFilter = ib_clean_str($_GET['ver'] ?? '', 32);
$format = ib_clean_str($_GET['format'] ?? 'html', 10);

$sessions = ib_query_sessions($pdo, $days, $deviceFilter, $refFilter, 500, $versionFilter);

if ($format === 'json') {
    ib_export_sessions_json($sessions);
    exit;
}

if ($format === 'csv') {
    ib_export_sessions_csv($sessions);
    exit;
}

$allRefs = ib_list_refs($pdo);
$allVersions = ib_list_versions($pdo);
$agg = ib_aggregate_dashboard($sessions);
$kpis = $agg['kpis'];
$hwGroups = $agg['hwGroups'];
$versionGroups = $agg['versionGroups'];
$qsBase = http_build_query([
    'days' => $days,
    'device' => $deviceFilter,
    'ref' => $refFilter,
    'ver' => $versionFilter,
]);

header('Content-Type: text/html; charset=utf-8');
require __DIR__ . '/views/dashboard.php';
