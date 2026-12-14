<?php
declare(strict_types=1);

function ib_check_rate_limit(PDO $pdo, string $saltScope, int $maxHits = 90, int $windowSec = 600): bool {
    $now = time();
    $exp = $now + max(1, $windowSec);
    $ipHash = hash('sha256', $saltScope . '|' . (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown'));
    $expired = '(rate_limit.expires_at > 0 AND rate_limit.expires_at <= :now) OR (rate_limit.expires_at = 0 AND rate_limit.window_start <= :legacy_cutoff)';
    return ib_tx($pdo, static function () use ($pdo, $ipHash, $now, $exp, $windowSec, $maxHits, $expired): bool {
        $pdo->prepare(
            "INSERT INTO rate_limit (ip_hash, window_start, hits, expires_at) VALUES (:h, :now, 1, :exp)
             ON CONFLICT(ip_hash) DO UPDATE SET
                 hits = CASE WHEN {$expired} THEN 1 ELSE rate_limit.hits + 1 END,
                 window_start = CASE WHEN {$expired} THEN :now ELSE rate_limit.window_start END,
                 expires_at = CASE WHEN {$expired} THEN :exp ELSE rate_limit.expires_at END"
        )->execute([':h' => $ipHash, ':now' => $now, ':exp' => $exp, ':legacy_cutoff' => $now - $windowSec]);
        $stmt = $pdo->prepare('SELECT hits FROM rate_limit WHERE ip_hash = ?');
        $stmt->execute([$ipHash]);
        $hits = (int) $stmt->fetchColumn();
        if (random_int(1, 50) === 1) {
            $pdo->prepare('DELETE FROM rate_limit WHERE (expires_at > 0 AND expires_at <= ?) OR (expires_at = 0 AND window_start < ?)')->execute([$now, $now - 3600]);
        }
        return $hits <= $maxHits;
    });
}

/** @psalm-taint-escape sql */
function ib_safe_sql_col(string $col): string {
    if (!preg_match('/^[a-z][a-z0-9_]{0,63}$/', $col)) throw new InvalidArgumentException('Invalid telemetry column identifier');
    return $col;
}

function ib_upsert_session(PDO $pdo, array $row): bool {
    $nowIso = gmdate('Y-m-d\TH:i:s\Z');
    $incomingKey = (string) ($row['write_key_hash'] ?? '');
    $cols = array_map(static fn($c): string => ib_safe_sql_col(is_string($c) ? $c : ''), array_keys($row));
    $overwrite = ['last_reason', 'device_type', 'browser', 'screen_w', 'screen_h', 'viewport_w', 'viewport_h', 'dpr', 'fbo_w', 'fbo_h', 'orientation', 'cpu_cores', 'coarse_pointer', 'preset_current', 'res_scale_current', 'dpr_cap', 'msaa', 'effective_msaa', 'fxaa', 'specular_aa', 'aniso_active', 'gi_mode', 'water_refl_mode', 'static_shadow_mode', 'fps_floor', 'auto_fire', 'max_fsm_state', 'last_score', 'audio_latency_ms'];
    $nonEmpty = ['ref', 'app_version', 'git_sha', 'release_id', 'platform', 'platform_version', 'device_model', 'browser_version', 'cpu_arch', 'gpu_vendor', 'gpu_renderer', 'gpu_profile_id', 'gpu_profile_arch', 'gpu_profile_source', 'net_type', 'bloom_mode', 'inputs_csv', 'last_transition_anomaly', 'audio_state', 'last_error'];
    $maxCols = ['has_multisampled_rtt', 'has_gpu_timer', 'has_parallel_compile', 'max_texture_size', 'gl_max_samples', 'gl_aniso_max', 'gl_float_rt', 'res_scale_drops', 'max_dt_ms', 'spikes_50ms', 'spikes_100ms', 'cpu_sim_max_ms', 'page_sec', 'playing_sec', 'runs_started', 'retries', 'max_level', 'best_score', 'photo_opened', 'settings_opened', 'enemies_killed', 'bosses_defeated', 'deaths', 'transition_anomalies', 'skipped_transitions', 'audio_sample_rate', 'audio_peak_voices', 'audio_dropped_voices', 'js_errors', 'webgl_context_lost'];
    $coalesce = ['device_memory_gb', 'net_rtt_ms', 'battery_pct', 'battery_charging', 'js_heap_mb', 'boot_gfx_ms', 'boot_world_ms', 'boot_menu_ms', 'boot_wave2_ms', 'boot_first_play_ms', 'gpu_avg_ms', 'gpu_max_ms'];
    $perfCols = ['fps_avg', 'fps_median', 'fps_low1', 'fps_low01', 'avg_dt_ms', 'cpu_sim_avg_ms', 'cpu_prep_avg_ms', 'cpu_sub_avg_ms', 'draw_calls_avg', 'triangles_avg', 'buckets_json'];
    $perfCond = 'excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay"';
    $updates = array_merge(
        [
            'last_seen_at = excluded.last_seen_at',
            'beacons = sessions.beacons + 1',
            'write_key_hash = CASE WHEN sessions.write_key_hash != "" THEN sessions.write_key_hash ELSE excluded.write_key_hash END',
            'res_scale_min = MIN(sessions.res_scale_min, excluded.res_scale_min)',
            'perf_scope = CASE WHEN excluded.perf_scope = "gameplay" THEN "gameplay" ELSE sessions.perf_scope END',
            "frames = CASE WHEN {$perfCond} THEN MAX(sessions.frames, excluded.frames) ELSE sessions.frames END",
            'max_phase = CASE WHEN excluded.max_level > sessions.max_level THEN excluded.max_phase WHEN excluded.max_level = sessions.max_level THEN MAX(sessions.max_phase, excluded.max_phase) ELSE sessions.max_phase END',
            'last_outcome = CASE WHEN excluded.last_outcome != "ATTRACT_ONLY" THEN excluded.last_outcome ELSE sessions.last_outcome END',
            'transition_masks = CASE WHEN excluded.transition_masks != "" AND excluded.transition_masks != "000-000-000" THEN excluded.transition_masks ELSE sessions.transition_masks END',
        ],
        array_map(static fn(string $c): string => "{$c} = excluded.{$c}", $overwrite),
        array_map(static fn(string $c): string => "{$c} = CASE WHEN excluded.{$c} != \"\" THEN excluded.{$c} ELSE sessions.{$c} END", $nonEmpty),
        array_map(static fn(string $c): string => "{$c} = MAX(sessions.{$c}, excluded.{$c})", $maxCols),
        array_map(static fn(string $c): string => "{$c} = COALESCE(excluded.{$c}, sessions.{$c})", $coalesce),
        array_map(static fn(string $c): string => "{$c} = CASE WHEN {$perfCond} THEN excluded.{$c} ELSE sessions.{$c} END", $perfCols)
    );

    $insertCols = array_merge(['first_seen_at', 'last_seen_at', 'beacons'], $cols);
    $binds = array_merge([':first_seen_at', ':last_seen_at', '1'], array_map(static fn(string $c): string => ':' . $c, $cols));
    $sql = 'INSERT INTO sessions (' . implode(', ', $insertCols) . ') VALUES (' . implode(', ', $binds) . ') ON CONFLICT(session_id) DO UPDATE SET ' . implode(', ', $updates);
    $params = [':first_seen_at' => $nowIso, ':last_seen_at' => $nowIso];
    foreach ($row as $k => $v) $params[':' . $k] = $v;

    return ib_tx($pdo, static function () use ($pdo, $row, $incomingKey, $sql, $params): bool {
        $check = $pdo->prepare('SELECT write_key_hash FROM sessions WHERE session_id = ? LIMIT 1');
        $check->execute([$row['session_id']]);
        $existingKey = $check->fetchColumn();
        if (is_string($existingKey) && $existingKey !== '' && ($incomingKey === '' || !hash_equals($existingKey, $incomingKey))) {
            return false;
        }
        /** @psalm-suppress TaintedSql Column identifiers are strictly validated via /^[a-z][a-z0-9_]{0,63}$/ and all values are bound via PDO parameters. */
        $pdo->prepare($sql)->execute($params);
        return true;
    });
}

function ib_escape_like(string $raw): string {
    return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $raw);
}

function ib_build_session_filter_sql(int $days, string $deviceFilter, string $refFilter, string $versionFilter = '', array $extra = []): array {
    $where = [];
    $params = [];
    if ($days > 0) {
        $where[] = 'last_seen_at >= ?';
        $params[] = gmdate('Y-m-d\TH:i:s\Z', time() - $days * 86400);
    }
    if (in_array($deviceFilter, ['mobile', 'tablet', 'desktop'], true)) {
        $where[] = 'device_type = ?';
        $params[] = $deviceFilter;
    }
    foreach (['ref' => $refFilter, 'app_version' => $versionFilter, 'git_sha' => (string) ($extra['commit'] ?? ''), 'preset_current' => (string) ($extra['preset'] ?? '')] as $col => $val) {
        if ($val !== '') {
            $where[] = $col . ' = ?';
            $params[] = $val;
        }
    }
    $outcome = (string) ($extra['outcome'] ?? '');
    if ($outcome === 'played') {
        $where[] = 'last_outcome != "ATTRACT_ONLY"';
    } elseif (in_array($outcome, ['VICTORY', 'GAME_OVER', 'ATTRACT_ONLY'], true)) {
        $where[] = 'last_outcome = ?';
        $params[] = $outcome;
    }
    $errors = (string) ($extra['errors'] ?? '');
    if ($errors === 'only') $where[] = '(js_errors > 0 OR webgl_context_lost > 0)';
    elseif ($errors === 'clean') $where[] = '(js_errors = 0 AND webgl_context_lost = 0)';

    $search = trim((string) ($extra['q'] ?? ''));
    if ($search !== '') {
        $likeCols = ['gpu_renderer', 'device_model', 'browser', 'platform', 'git_sha', 'ref', 'session_id', 'last_error'];
        $where[] = '(' . implode(' OR ', array_map(static fn(string $c): string => "{$c} LIKE ? ESCAPE '\\'", $likeCols)) . ')';
        array_push($params, ...array_fill(0, count($likeCols), '%' . ib_escape_like($search) . '%'));
    }

    $sortMap = [
        'newest' => 'last_seen_at DESC',
        'fps_asc' => 'CASE WHEN fps_avg > 0 THEN 0 ELSE 1 END ASC, fps_avg ASC, last_seen_at DESC',
        'fps_desc' => 'fps_avg DESC, last_seen_at DESC',
        'spikes_desc' => 'spikes_50ms DESC, last_seen_at DESC',
        'play_desc' => 'playing_sec DESC, last_seen_at DESC',
        'errors_desc' => '(js_errors + webgl_context_lost) DESC, last_seen_at DESC',
    ];
    $orderSql = $sortMap[(string) ($extra['sort'] ?? 'newest')] ?? $sortMap['newest'];
    return [$where ? (' WHERE ' . implode(' AND ', $where)) : '', $params, $orderSql];
}

function ib_strip_internal_session_fields(array $rows): array {
    foreach ($rows as &$r) unset($r['write_key_hash']);
    unset($r);
    return $rows;
}

function ib_count_sessions(PDO $pdo, int $days, string $deviceFilter, string $refFilter, string $versionFilter = '', array $extra = []): int {
    [$whereSql, $params] = ib_build_session_filter_sql($days, $deviceFilter, $refFilter, $versionFilter, $extra);
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM sessions' . $whereSql);
    $stmt->execute($params);
    return (int) $stmt->fetchColumn();
}

function ib_query_sessions_page(PDO $pdo, int $days, string $deviceFilter, string $refFilter, int $limit = 20, int $offset = 0, string $versionFilter = '', array $extra = []): array {
    [$whereSql, $params, $orderSql] = ib_build_session_filter_sql($days, $deviceFilter, $refFilter, $versionFilter, $extra);
    $stmt = $pdo->prepare('SELECT * FROM sessions' . $whereSql . ' ORDER BY ' . $orderSql . ' LIMIT ' . max(1, min(5000, $limit)) . ' OFFSET ' . max(0, $offset));
    $stmt->execute($params);
    return ib_strip_internal_session_fields($stmt->fetchAll());
}

function ib_query_sessions(PDO $pdo, int $days, string $deviceFilter, string $refFilter, int $limit = 5000, string $versionFilter = '', array $extra = []): array {
    return ib_query_sessions_page($pdo, $days, $deviceFilter, $refFilter, $limit, 0, $versionFilter, $extra);
}

function ib_query_dashboard_summary(PDO $pdo, int $days, string $deviceFilter, string $refFilter, string $versionFilter = '', array $extra = [], bool $splitHwByPreset = false): array {
    [$whereSql, $params] = ib_build_session_filter_sql($days, $deviceFilter, $refFilter, $versionFilter, $extra);
    $fpsGate = 'frames >= 20 AND fps_avg > 0';

    $kpiStmt = $pdo->prepare(
        'SELECT COUNT(*) AS total_sessions,
            COALESCE(SUM(CASE WHEN runs_started > 0 OR playing_sec > 0 THEN 1 ELSE 0 END), 0) AS play_sessions,
            COALESCE(SUM(CASE WHEN device_type = "mobile" THEN 1 ELSE 0 END), 0) AS mobile_count,
            COALESCE(SUM(CASE WHEN device_type = "tablet" THEN 1 ELSE 0 END), 0) AS tablet_count,
            COALESCE(SUM(CASE WHEN device_type = "desktop" THEN 1 ELSE 0 END), 0) AS desktop_count,
            COALESCE(SUM(playing_sec), 0.0) AS total_play_sec,
            COALESCE(SUM(CASE WHEN js_errors > 0 OR webgl_context_lost > 0 THEN 1 ELSE 0 END), 0) AS err_sessions,
            COALESCE(SUM(CASE WHEN transition_anomalies > 0 OR skipped_transitions > 0 THEN 1 ELSE 0 END), 0) AS fsm_anom_sessions,
            COALESCE(SUM(CASE WHEN js_errors > 0 OR webgl_context_lost > 0 OR transition_anomalies > 0 OR skipped_transitions > 0 THEN 1 ELSE 0 END), 0) AS any_issue_sessions
         FROM sessions' . $whereSql
    );
    $kpiStmt->execute($params);
    $kRow = $kpiStmt->fetch() ?: [];

    $medStmt = $pdo->prepare('SELECT frames, fps_avg, fps_low1, boot_menu_ms FROM sessions' . $whereSql);
    $medStmt->execute($params);
    $fpsVals = $low1Vals = $bootVals = [];
    while ($r = $medStmt->fetch()) {
        if ((int) $r['frames'] >= 20 && (float) $r['fps_avg'] > 0) {
            $fpsVals[] = (float) $r['fps_avg'];
            $low1Vals[] = (float) $r['fps_low1'];
        }
        if ($r['boot_menu_ms'] !== null && (float) $r['boot_menu_ms'] > 0) $bootVals[] = (float) $r['boot_menu_ms'];
    }

    $hwStmt = $pdo->prepare(
        "SELECT CASE WHEN gpu_renderer != \"\" THEN gpu_renderer ELSE \"Unknown GPU\" END AS gpu,
            CASE WHEN device_model != \"\" THEN device_model ELSE TRIM(platform || \" \" || device_type) END AS model,
            device_type, preset_current AS preset, COUNT(*) AS count,
            COALESCE(SUM(CASE WHEN {$fpsGate} THEN fps_avg ELSE 0.0 END), 0.0) AS fps_sum,
            COALESCE(SUM(CASE WHEN {$fpsGate} THEN 1 ELSE 0 END), 0) AS fps_n,
            COALESCE(SUM(CASE WHEN {$fpsGate} THEN fps_low1 ELSE 0.0 END), 0.0) AS low1_sum,
            COALESCE(SUM(spikes_50ms), 0) AS spikes,
            COALESCE(SUM(CASE WHEN boot_menu_ms IS NOT NULL AND boot_menu_ms > 0 THEN boot_menu_ms ELSE 0.0 END), 0.0) AS boot_sum,
            COALESCE(SUM(CASE WHEN boot_menu_ms IS NOT NULL AND boot_menu_ms > 0 THEN 1 ELSE 0 END), 0) AS boot_n,
            COALESCE(MIN(res_scale_min), 100) AS res_min, COALESCE(SUM(audio_dropped_voices), 0) AS aud_drop, COALESCE(SUM(playing_sec), 0.0) AS play_sec
         FROM sessions{$whereSql} GROUP BY gpu, model, device_type, preset ORDER BY count DESC, play_sec DESC"
    );
    $hwStmt->execute($params);
    $hwSplitGroups = array_map(static fn(array $r): array => [
        'gpu' => (string) $r['gpu'], 'model' => (string) $r['model'], 'device_type' => (string) ($r['device_type'] ?? ''),
        'preset' => (string) $r['preset'], 'presets' => (string) $r['preset'] !== '' ? [(string) $r['preset']] : [],
        'count' => (int) $r['count'], 'fps_sum' => (float) $r['fps_sum'], 'fps_n' => (int) $r['fps_n'],
        'low1_sum' => (float) $r['low1_sum'], 'spikes' => (int) $r['spikes'], 'boot_sum' => (float) $r['boot_sum'],
        'boot_n' => (int) $r['boot_n'], 'res_min' => (int) $r['res_min'], 'aud_drop' => (int) $r['aud_drop'], 'play_sec' => (float) $r['play_sec'],
    ], $hwStmt->fetchAll());
    $byDevice = [];
    foreach ($hwSplitGroups as $g) {
        $k = $g['gpu'] . "\0" . $g['model'] . "\0" . $g['device_type'];
        if (!isset($byDevice[$k])) {
            $byDevice[$k] = $g;
            $byDevice[$k]['preset'] = '';
        } else {
            $byDevice[$k]['count'] += $g['count'];
            $byDevice[$k]['fps_sum'] += $g['fps_sum'];
            $byDevice[$k]['fps_n'] += $g['fps_n'];
            $byDevice[$k]['low1_sum'] += $g['low1_sum'];
            $byDevice[$k]['spikes'] += $g['spikes'];
            $byDevice[$k]['boot_sum'] += $g['boot_sum'];
            $byDevice[$k]['boot_n'] += $g['boot_n'];
            $byDevice[$k]['res_min'] = min($byDevice[$k]['res_min'], $g['res_min']);
            $byDevice[$k]['aud_drop'] += $g['aud_drop'];
            $byDevice[$k]['play_sec'] += $g['play_sec'];
            if ($g['preset'] !== '' && !in_array($g['preset'], $byDevice[$k]['presets'], true)) $byDevice[$k]['presets'][] = $g['preset'];
        }
    }
    $hwDeviceGroups = array_values($byDevice);
    usort($hwDeviceGroups, static fn(array $a, array $b): int => ($b['count'] <=> $a['count']) ?: ($b['play_sec'] <=> $a['play_sec']));
    $hwGroups = $splitHwByPreset ? $hwSplitGroups : $hwDeviceGroups;

    $verWhere = ($whereSql !== '' ? ($whereSql . ' AND ') : ' WHERE ') . '(app_version != "" OR git_sha != "")';
    $verStmt = $pdo->prepare(
        "SELECT CASE WHEN app_version != \"\" THEN app_version ELSE \"unknown\" END AS version,
            git_sha AS sha, MAX(release_id) AS release_id, COUNT(*) AS count,
            COALESCE(SUM(CASE WHEN {$fpsGate} THEN fps_avg ELSE 0.0 END), 0.0) AS fps_sum,
            COALESCE(SUM(CASE WHEN {$fpsGate} THEN 1 ELSE 0 END), 0) AS fps_n,
            COALESCE(SUM(CASE WHEN {$fpsGate} THEN fps_low1 ELSE 0.0 END), 0.0) AS low1_sum,
            COALESCE(SUM(CASE WHEN js_errors > 0 OR webgl_context_lost > 0 THEN 1 ELSE 0 END), 0) AS err_count,
            COALESCE(SUM(playing_sec), 0.0) AS play_sec
         FROM sessions{$verWhere} GROUP BY version, sha"
    );
    $verStmt->execute($params);
    $versionGroups = array_map(static fn(array $r): array => [
        'version' => (string) $r['version'], 'sha' => (string) $r['sha'], 'release_id' => (string) ($r['release_id'] ?? ''),
        'count' => (int) $r['count'], 'fps_sum' => (float) $r['fps_sum'], 'fps_n' => (int) $r['fps_n'],
        'low1_sum' => (float) $r['low1_sum'], 'err_count' => (int) $r['err_count'], 'play_sec' => (float) $r['play_sec'],
    ], $verStmt->fetchAll());
    usort($versionGroups, static fn(array $a, array $b): int => version_compare($b['version'], $a['version']) ?: ($b['count'] <=> $a['count']));

    return [
        'kpis' => [
            'totalSessions' => (int) ($kRow['total_sessions'] ?? 0), 'playSessions' => (int) ($kRow['play_sessions'] ?? 0),
            'mobileCount' => (int) ($kRow['mobile_count'] ?? 0), 'tabletCount' => (int) ($kRow['tablet_count'] ?? 0),
            'desktopCount' => (int) ($kRow['desktop_count'] ?? 0), 'medFps' => ib_median($fpsVals),
            'medLow1' => ib_median($low1Vals), 'medBoot' => ib_median($bootVals),
            'totalPlaySec' => (float) ($kRow['total_play_sec'] ?? 0.0), 'errSessions' => (int) ($kRow['err_sessions'] ?? 0),
            'fsmAnomSessions' => (int) ($kRow['fsm_anom_sessions'] ?? 0),
            'anyIssueSessions' => (int) ($kRow['any_issue_sessions'] ?? 0),
        ],
        'hwGroups' => $hwGroups,
        'hwDeviceCount' => count($hwDeviceGroups),
        'hwSplitCount' => count($hwSplitGroups),
        'versionGroups' => $versionGroups,
    ];
}

function ib_count_fsm_invalid_replays(PDO $pdo, int $days): int {
    $where = ['expires_at > ?', 'transition_valid = 0'];
    $params = [time()];
    if ($days > 0) {
        $where[] = 'created_at >= ?';
        $params[] = gmdate('Y-m-d\TH:i:s\Z', time() - ($days * 86400));
    }
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM replays WHERE ' . implode(' AND ', $where));
    $stmt->execute($params);
    return (int) $stmt->fetchColumn();
}

function ib_query_error_diagnostics(PDO $pdo, int $days, string $deviceFilter, string $refFilter, string $versionFilter = '', array $extra = [], int $limit = 50): array {
    $cap = max(1, min(200, $limit));
    $fetch = $cap + 1;
    [$whereSql, $params] = ib_build_session_filter_sql($days, $deviceFilter, $refFilter, $versionFilter, $extra);
    $and = $whereSql !== '' ? ($whereSql . ' AND ') : ' WHERE ';

    $sigStmt = $pdo->prepare(
        'SELECT CASE WHEN last_error != "" THEN last_error WHEN webgl_context_lost > 0 THEN "webglcontextlost" ELSE "Unknown JS error" END AS error_msg,
            COUNT(*) AS sessions, COALESCE(SUM(js_errors), 0) AS js_hits, COALESCE(SUM(webgl_context_lost), 0) AS gl_hits,
            GROUP_CONCAT(DISTINCT CASE WHEN app_version != "" THEN app_version END) AS versions,
            GROUP_CONCAT(DISTINCT CASE WHEN device_model != "" THEN device_model ELSE TRIM(platform || " " || device_type) END) AS devices,
            MAX(last_seen_at) AS last_seen_at
         FROM sessions' . $and . '(js_errors > 0 OR webgl_context_lost > 0)
         GROUP BY error_msg ORDER BY sessions DESC, last_seen_at DESC LIMIT ' . $fetch
    );
    $sigStmt->execute($params);
    $sigRows = $sigStmt->fetchAll();
    $runtimeGroupsTruncated = count($sigRows) > $cap;
    $runtimeGroups = array_map(static fn(array $r): array => [
        'error_msg' => (string) $r['error_msg'], 'sessions' => (int) $r['sessions'],
        'js_hits' => (int) $r['js_hits'], 'gl_hits' => (int) $r['gl_hits'],
        'versions' => array_values(array_filter(explode(',', (string) ($r['versions'] ?? '')))),
        'devices' => array_values(array_filter(explode(',', (string) ($r['devices'] ?? '')))),
        'last_seen_at' => (string) ($r['last_seen_at'] ?? ''),
    ], array_slice($sigRows, 0, $cap));

    $errSessStmt = $pdo->prepare('SELECT * FROM sessions' . $and . '(js_errors > 0 OR webgl_context_lost > 0) ORDER BY last_seen_at DESC LIMIT ' . $fetch);
    $errSessStmt->execute($params);
    $errSessRows = $errSessStmt->fetchAll();
    $runtimeSessionsTruncated = count($errSessRows) > $cap;
    $runtimeSessions = ib_strip_internal_session_fields(array_slice($errSessRows, 0, $cap));

    $fsmSessStmt = $pdo->prepare('SELECT * FROM sessions' . $and . '(transition_anomalies > 0 OR skipped_transitions > 0) ORDER BY last_seen_at DESC LIMIT ' . $fetch);
    $fsmSessStmt->execute($params);
    $fsmSessRows = $fsmSessStmt->fetchAll();
    $fsmSessionsTruncated = count($fsmSessRows) > $cap;
    $fsmSessions = ib_strip_internal_session_fields(array_slice($fsmSessRows, 0, $cap));

    $repWhere = ['expires_at > ?', 'transition_valid = 0'];
    $repParams = [time()];
    if ($days > 0) {
        $repWhere[] = 'created_at >= ?';
        $repParams[] = gmdate('Y-m-d\TH:i:s\Z', time() - ($days * 86400));
    }
    $fsmRepStmt = $pdo->prepare('SELECT * FROM replays WHERE ' . implode(' AND ', $repWhere) . ' ORDER BY created_at DESC LIMIT ' . $fetch);
    $fsmRepStmt->execute($repParams);
    $fsmRepRows = $fsmRepStmt->fetchAll();
    $fsmReplaysTruncated = count($fsmRepRows) > $cap;
    $fsmReplays = array_map(static fn(array $row): array => ib_format_replay_row($row, true), array_slice($fsmRepRows, 0, $cap));

    return [
        'limit' => $cap,
        'runtimeGroups' => $runtimeGroups,
        'runtimeGroupsTruncated' => $runtimeGroupsTruncated,
        'runtimeSessions' => $runtimeSessions,
        'runtimeSessionsTruncated' => $runtimeSessionsTruncated,
        'fsmSessions' => $fsmSessions,
        'fsmSessionsTruncated' => $fsmSessionsTruncated,
        'fsmReplays' => $fsmReplays,
        'fsmReplaysTruncated' => $fsmReplaysTruncated,
    ];
}

function ib_query_col(PDO $pdo, string $sql): array {
    $stmt = $pdo->query($sql);
    return $stmt ? $stmt->fetchAll(PDO::FETCH_COLUMN) : [];
}

function ib_list_commits(PDO $pdo): array { return ib_query_col($pdo, 'SELECT git_sha FROM sessions WHERE git_sha != "" GROUP BY git_sha ORDER BY MAX(last_seen_at) DESC LIMIT 40'); }
function ib_list_presets(PDO $pdo): array { return ib_query_col($pdo, 'SELECT DISTINCT preset_current FROM sessions WHERE preset_current != "" ORDER BY preset_current ASC'); }
function ib_list_refs(PDO $pdo): array { return ib_query_col($pdo, 'SELECT DISTINCT ref FROM sessions WHERE ref != "" ORDER BY ref ASC'); }

function ib_list_versions(PDO $pdo): array {
    $vers = ib_query_col($pdo, 'SELECT DISTINCT app_version FROM sessions WHERE app_version != ""');
    usort($vers, static fn($a, $b) => version_compare((string) $b, (string) $a));
    return $vers;
}

function ib_delete_session(PDO $pdo, string $sessionId): void {
    if ($sessionId !== '') $pdo->prepare('DELETE FROM sessions WHERE session_id = ?')->execute([$sessionId]);
}

function ib_prune_old_sessions(PDO $pdo, int $maxRows = 5000): int {
    $cap = max(10, min(50000, $maxRows));
    if ((int) $pdo->query('SELECT COUNT(*) FROM sessions')->fetchColumn() <= $cap) return 0;
    $deleted = ib_tx($pdo, static function () use ($pdo, $cap): int {
        $stmt = $pdo->prepare('DELETE FROM sessions WHERE session_id NOT IN (SELECT session_id FROM sessions ORDER BY last_seen_at DESC LIMIT ?)');
        $stmt->bindValue(1, $cap, PDO::PARAM_INT);
        $stmt->execute();
        return $stmt->rowCount();
    });
    if ($deleted > 0) $pdo->exec('PRAGMA incremental_vacuum(200);');
    return $deleted;
}

function ib_ensure_db_storage_quota(PDO $pdo, string $dbPath, int $maxBytes): bool {
    if (ib_db_total_bytes($dbPath) <= (int) ($maxBytes * 0.85)) return true;
    $pdo->exec('PRAGMA incremental_vacuum(500); PRAGMA wal_checkpoint(TRUNCATE);');
    return ib_db_total_bytes($dbPath) <= $maxBytes;
}
