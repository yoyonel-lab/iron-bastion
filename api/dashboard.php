<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';
require_once __DIR__ . '/src/db.php';
require_once __DIR__ . '/src/validator.php';
require_once __DIR__ . '/src/repository.php';
require_once __DIR__ . '/src/replay_validator.php';
require_once __DIR__ . '/src/replay_repository.php';
require_once __DIR__ . '/src/analytics.php';
require_once __DIR__ . '/src/auth.php';

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Robots-Tag: noindex, nofollow');
header('X-Frame-Options: DENY');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header("Content-Security-Policy: default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");

$selfPath = ib_safe_script_path('dashboard.php');
$apiRootDir = __DIR__;
$dashCssUrl = ib_asset_url('assets/dashboard.css', $apiRootDir);
$dashJsUrl = ib_asset_url('assets/dashboard.js', $apiRootDir);
$waCssUrl = ib_asset_url('../vendor/webawesome/styles/webawesome.css', $apiRootDir);

try {
    $dataDir = ib_resolve_data_dir();
    $token = ib_load_dashboard_token($dataDir);
    if ($token === null) {
        http_response_code(503);
        header('Content-Type: text/plain; charset=utf-8');
        echo "Telemetry dashboard unavailable (access token not initialized).\n";
        exit;
    }

    $pdo = ib_open_db($dataDir);
    $loginError = '';
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $action = $method === 'POST' ? (string) ($_POST['action'] ?? '') : '';

    if ($method === 'POST' && $action === 'login') {
        if (!ib_check_rate_limit($pdo, $dataDir . '|dash_auth', 15, 600)) {
            http_response_code(429);
            header('Retry-After: 600');
            header('Content-Type: text/html; charset=utf-8');
            $loginError = 'Too many login attempts. Try again later.';
            require __DIR__ . '/views/login.php';
            exit;
        }
        $submitted = trim((string) ($_POST['token'] ?? ''));
        if ($submitted !== '' && hash_equals($token, $submitted)) {
            $sess = ib_create_dashboard_session($pdo, IB_DASH_SESSION_TTL_SEC);
            ib_set_dashboard_cookie($sess['rawId'], IB_DASH_SESSION_TTL_SEC);
            header('Location: ' . $selfPath);
            exit;
        }
        usleep(250000);
        http_response_code(401);
        header('Content-Type: text/html; charset=utf-8');
        $loginError = 'Invalid access token.';
        require __DIR__ . '/views/login.php';
        exit;
    }

    $auth = ib_authenticate_dashboard($pdo, $token);

    if ($method === 'POST' && $action === 'logout') {
        if ($auth['authed']) {
            $postedCsrf = (string) ($_POST['csrf'] ?? '');
            if (!hash_equals($auth['csrf'], $postedCsrf)) {
                http_response_code(403);
                header('Content-Type: text/plain; charset=utf-8');
                echo "Forbidden (invalid CSRF token).\n";
                exit;
            }
            ib_revoke_dashboard_session($pdo, $auth['sessionHash']);
        }
        ib_set_dashboard_cookie('', -3600);
        header('Location: ' . $selfPath);
        exit;
    }

    if (!$auth['authed']) {
        if ($auth['attempted']) {
            if (!empty($_COOKIE[IB_DASH_COOKIE])) {
                ib_set_dashboard_cookie('', -3600);
            }
            if (!ib_check_rate_limit($pdo, $dataDir . '|dash_auth', 15, 600)) {
                http_response_code(429);
                header('Retry-After: 600');
                header('Content-Type: text/html; charset=utf-8');
                $loginError = 'Too many authentication attempts. Try again later.';
                require __DIR__ . '/views/login.php';
                exit;
            }
            usleep(150000);
        }
        http_response_code(401);
        header('Content-Type: text/html; charset=utf-8');
        require __DIR__ . '/views/login.php';
        exit;
    }

    $csrfToken = $auth['csrf'];

    $days = ib_clamp_int($_GET['days'] ?? 30, 0, 3650, 30);
    $deviceFilter = ib_clean_str($_GET['device'] ?? 'all', 16);
    $refFilter = ib_clean_str($_GET['ref'] ?? '', 24);
    $versionFilter = ib_clean_str($_GET['ver'] ?? '', 32);
    $commitFilter = ib_clean_str($_GET['commit'] ?? '', 16);
    $presetFilter = ib_clean_str($_GET['preset'] ?? '', 24);
    $outcomeFilter = ib_clean_str($_GET['outcome'] ?? '', 24);
    $errorsFilter = ib_clean_str($_GET['errors'] ?? '', 16);
    $searchQuery = ib_clean_str($_GET['q'] ?? '', 80);
    $sortKey = ib_clean_str($_GET['sort'] ?? 'newest', 24);
    $allowedPerPage = [10, 20, 50, 100];
    $perPageRaw = ib_clamp_int($_GET['per_page'] ?? 20, 10, 100, 20);
    $perPage = in_array($perPageRaw, $allowedPerPage, true) ? $perPageRaw : 20;
    $page = ib_clamp_int($_GET['page'] ?? 1, 1, 500, 1);
    $format = ib_clean_str($_GET['format'] ?? 'html', 10);

    $allowedTabs = ['sessions', 'replays', 'builds', 'hardware'];
    $rawTab = strtolower(ib_clean_str($_GET['tab'] ?? '', 16));
    $activeTab = in_array($rawTab, $allowedTabs, true) ? $rawTab : '';

    $rSector = ib_clamp_int($_GET['r_sector'] ?? 0, 0, 3, 0);
    $rMinScore = ib_clamp_int($_GET['r_min_score'] ?? 0, 0, 99999999, 0);
    $rAppVer = ib_clean_str($_GET['r_ver'] ?? '', 32);
    $rSimVer = ib_clamp_int($_GET['r_sim'] ?? 0, 0, 999, 0);
    $rGpu = ib_clean_str($_GET['r_gpu'] ?? '', 24);
    $rPlayerRaw = strtolower(trim((string) ($_GET['r_player'] ?? '')));
    $rPlayer = substr(preg_replace('/[^a-f0-9]/', '', $rPlayerRaw) ?? '', 0, 64);
    $rOutcome = strtoupper(ib_clean_str($_GET['r_outcome'] ?? '', 24));
    if (!preg_match('/^[A-Z0-9_]{1,24}$/', $rOutcome)) {
        $rOutcome = '';
    }
    $rVisRaw = strtolower(ib_clean_str($_GET['r_vis'] ?? '', 12));
    $rVis = in_array($rVisRaw, ['active', 'hidden'], true) ? $rVisRaw : '';
    $rQuery = ib_clean_str($_GET['r_q'] ?? '', 64);
    $allowedRSorts = ['newest', 'score_desc', 'duration_desc', 'size_desc', 'oldest'];
    $rSortRaw = strtolower(ib_clean_str($_GET['r_sort'] ?? 'newest', 24));
    $rSort = in_array($rSortRaw, $allowedRSorts, true) ? $rSortRaw : 'newest';
    $rPerPageRaw = ib_clamp_int($_GET['r_per_page'] ?? 20, 10, 100, 20);
    $rPerPage = in_array($rPerPageRaw, $allowedPerPage, true) ? $rPerPageRaw : 20;
    $rPage = ib_clamp_int($_GET['r_page'] ?? 1, 1, 500, 1);

    $filterParams = array_filter([
        'days' => (string) $days,
        'device' => $deviceFilter,
        'ref' => $refFilter,
        'ver' => $versionFilter,
        'commit' => $commitFilter,
        'preset' => $presetFilter,
        'outcome' => $outcomeFilter,
        'errors' => $errorsFilter,
        'q' => $searchQuery,
        'sort' => $sortKey !== 'newest' ? $sortKey : '',
        'per_page' => $perPage !== 20 ? (string) $perPage : '',
    ], static fn($v) => $v !== '');
    $qsBase = http_build_query($filterParams);

    $replayFilterParams = array_filter([
        'days' => (string) $days,
        'tab' => 'replays',
        'r_sector' => $rSector > 0 ? (string) $rSector : '',
        'r_min_score' => $rMinScore > 0 ? (string) $rMinScore : '',
        'r_ver' => $rAppVer,
        'r_sim' => $rSimVer > 0 ? (string) $rSimVer : '',
        'r_gpu' => $rGpu,
        'r_player' => $rPlayer,
        'r_outcome' => $rOutcome,
        'r_vis' => $rVis,
        'r_q' => $rQuery,
        'r_sort' => $rSort !== 'newest' ? $rSort : '',
        'r_per_page' => $rPerPage !== 20 ? (string) $rPerPage : '',
    ], static fn($v) => $v !== '');

    if ($method === 'POST' && $action === 'delete') {
        $postedCsrf = (string) ($_POST['csrf'] ?? '');
        $delId = ib_clean_str($_POST['session_id'] ?? '', 64);
        if (!hash_equals($csrfToken, $postedCsrf)) {
            http_response_code(403);
            header('Content-Type: text/plain; charset=utf-8');
            echo "Forbidden (invalid CSRF token).\n";
            exit;
        }
        if ($delId !== '') {
            ib_delete_session($pdo, $delId);
        }
        $returnParams = $filterParams;
        if ($page > 1) {
            $returnParams['page'] = (string) $page;
        }
        $returnQs = http_build_query($returnParams);
        $safeTarget = $selfPath . ($returnQs !== '' ? ('?' . $returnQs) : '');
        if (!str_starts_with($safeTarget, '/') || str_starts_with($safeTarget, '//')) {
            $safeTarget = '/api/dashboard.php';
        }
        header('Location: ' . $safeTarget);
        exit;
    }

    if ($method === 'POST' && $action === 'delete_replay') {
        $postedCsrf = (string) ($_POST['csrf'] ?? '');
        if (!hash_equals($csrfToken, $postedCsrf)) {
            http_response_code(403);
            header('Content-Type: text/plain; charset=utf-8');
            echo "Forbidden (invalid CSRF token).\n";
            exit;
        }
        $delReplayId = ib_normalize_replay_id(is_string($_POST['replay_id'] ?? null) ? $_POST['replay_id'] : null);
        if ($delReplayId !== null) {
            ib_delete_replay($pdo, $dataDir, $delReplayId);
        }
        $returnParams = $replayFilterParams;
        if ($rPage > 1) {
            $returnParams['r_page'] = (string) $rPage;
        }
        $returnQs = http_build_query($returnParams);
        $safeTarget = $selfPath . ($returnQs !== '' ? ('?' . $returnQs) : '') . '#replays';
        if (!str_starts_with($safeTarget, '/') || str_starts_with($safeTarget, '//')) {
            $safeTarget = '/api/dashboard.php?tab=replays#replays';
        }
        header('Location: ' . $safeTarget);
        exit;
    }

    $extraFilters = [
        'commit' => $commitFilter,
        'preset' => $presetFilter,
        'outcome' => $outcomeFilter,
        'errors' => $errorsFilter,
        'q' => $searchQuery,
        'sort' => $sortKey,
    ];

    if ($format === 'json' || $format === 'csv') {
        $totalMatching = ib_count_sessions($pdo, $days, $deviceFilter, $refFilter, $versionFilter, $extraFilters);
        $exportSessions = ib_query_sessions($pdo, $days, $deviceFilter, $refFilter, 5000, $versionFilter, $extraFilters);
        if ($format === 'json') {
            ib_export_sessions_json($exportSessions, $totalMatching);
            exit;
        }
        ib_export_sessions_csv($exportSessions, $totalMatching);
        exit;
    }

    $allRefs = ib_list_refs($pdo);
    $allVersions = ib_list_versions($pdo);
    $allCommits = ib_list_commits($pdo);
    $allPresets = ib_list_presets($pdo);

    $agg = ib_query_dashboard_summary($pdo, $days, $deviceFilter, $refFilter, $versionFilter, $extraFilters);
    $kpis = $agg['kpis'];
    $hwGroups = $agg['hwGroups'];
    $versionGroups = $agg['versionGroups'];

    $totalSessions = (int) $kpis['totalSessions'];
    $totalPages = max(1, (int) ceil($totalSessions / $perPage));
    $page = min($page, $totalPages);
    $offset = ($page - 1) * $perPage;
    $pagedSessions = ib_query_sessions_page(
        $pdo,
        $days,
        $deviceFilter,
        $refFilter,
        $perPage,
        $offset,
        $versionFilter,
        $extraFilters
    );

    $hasActiveFilters = $days !== 30
        || $deviceFilter !== 'all'
        || $refFilter !== ''
        || $versionFilter !== ''
        || $commitFilter !== ''
        || $presetFilter !== ''
        || $outcomeFilter !== ''
        || $errorsFilter !== ''
        || $searchQuery !== ''
        || $sortKey !== 'newest';

    $replayQuotas = ib_replay_quotas();
    $replayStats = ib_replay_storage_stats($pdo);
    $replayOptions = ib_list_replay_filter_options($pdo);
    $replayFilters = [
        'days' => $days > 0 ? $days : null,
        'sector_id' => $rSector > 0 ? $rSector : null,
        'min_score' => $rMinScore > 0 ? $rMinScore : null,
        'app_version' => $rAppVer,
        'sim_version' => $rSimVer > 0 ? $rSimVer : null,
        'gpu_profile' => $rGpu,
        'player_prefix' => $rPlayer,
        'outcome' => $rOutcome,
        'visibility' => $rVis,
        'q' => $rQuery,
        'sort' => $rSort,
    ];
    $replayOffset = ($rPage - 1) * $rPerPage;
    $replayListRes = ib_list_replays($pdo, $replayFilters, $rPerPage, $replayOffset, true);
    $totalReplays = (int) $replayListRes['total'];
    $rTotalPages = max(1, (int) ceil($totalReplays / $rPerPage));
    if ($rPage > $rTotalPages) {
        $rPage = $rTotalPages;
        $replayOffset = ($rPage - 1) * $rPerPage;
        $replayListRes = ib_list_replays($pdo, $replayFilters, $rPerPage, $replayOffset, true);
    }
    $pagedReplays = $replayListRes['replays'];
    $hasActiveReplayFilters = $rSector > 0
        || $rMinScore > 0
        || $rAppVer !== ''
        || $rSimVer > 0
        || $rGpu !== ''
        || $rPlayer !== ''
        || $rOutcome !== ''
        || $rVis !== ''
        || $rQuery !== ''
        || $rSort !== 'newest'
        || $rPerPage !== 20;

    if ($activeTab === '' && $hasActiveReplayFilters) {
        $activeTab = 'replays';
    }

    header('Content-Type: text/html; charset=utf-8');
    require __DIR__ . '/views/dashboard.php';
} catch (Throwable $e) {
    ib_log_error('dashboard', $e);
    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    echo "Telemetry dashboard encountered an internal error.\n";
    exit;
}
