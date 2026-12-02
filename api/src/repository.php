<?php
declare(strict_types=1);

/**
 * Isolated prepared-statement data access layer for telemetry sessions, atomic rate limiting,
 * true SQL pagination, SQLite aggregation, and incremental space reclamation.
 */

/**
 * Atomic per-scope rate limiter using IMMEDIATE SQLite transaction + ON CONFLICT upsert.
 * Eliminates TOCTOU PK collisions and UTC midnight window resets.
 */
function ib_check_rate_limit(PDO $pdo, string $saltScope, int $maxHits = 90, int $windowSec = 600): bool {
    $now = time();
    $expiresAt = $now + max(1, $windowSec);
    $remote = (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $ipHash = hash('sha256', $saltScope . '|' . $remote);

    $txOpen = false;
    try {
        $pdo->exec('BEGIN IMMEDIATE');
        $txOpen = true;

        $pdo->prepare(
            'INSERT INTO rate_limit (ip_hash, window_start, hits, expires_at)
             VALUES (:h, :now, 1, :exp)
             ON CONFLICT(ip_hash) DO UPDATE SET
                 hits = CASE
                     WHEN (rate_limit.expires_at > 0 AND rate_limit.expires_at <= :now)
                       OR (rate_limit.expires_at = 0 AND rate_limit.window_start <= :legacy_cutoff)
                     THEN 1
                     ELSE rate_limit.hits + 1
                 END,
                 window_start = CASE
                     WHEN (rate_limit.expires_at > 0 AND rate_limit.expires_at <= :now)
                       OR (rate_limit.expires_at = 0 AND rate_limit.window_start <= :legacy_cutoff)
                     THEN :now
                     ELSE rate_limit.window_start
                 END,
                 expires_at = CASE
                     WHEN (rate_limit.expires_at > 0 AND rate_limit.expires_at <= :now)
                       OR (rate_limit.expires_at = 0 AND rate_limit.window_start <= :legacy_cutoff)
                     THEN :exp
                     ELSE rate_limit.expires_at
                 END'
        )->execute([
            ':h' => $ipHash,
            ':now' => $now,
            ':exp' => $expiresAt,
            ':legacy_cutoff' => $now - $windowSec,
        ]);

        $stmt = $pdo->prepare('SELECT hits FROM rate_limit WHERE ip_hash = ?');
        $stmt->execute([$ipHash]);
        $hits = (int) $stmt->fetchColumn();

        if (random_int(1, 50) === 1) {
            $pdo->prepare(
                'DELETE FROM rate_limit WHERE (expires_at > 0 AND expires_at <= ?) OR (expires_at = 0 AND window_start < ?)'
            )->execute([$now, $now - 3600]);
        }

        $pdo->exec('COMMIT');
        $txOpen = false;
        return $hits <= $maxHits;
    } catch (Throwable $e) {
        if ($txOpen) {
            try {
                $pdo->exec('ROLLBACK');
            } catch (Throwable $_) {
                // Ignore secondary rollback errors
            }
        }
        throw $e;
    }
}

/**
 * Upserts a validated telemetry session.
 * Enforces write-key ownership: if the existing session has a non-empty `write_key_hash`,
 * callers with a mismatched or missing write key are rejected (returns false -> HTTP 403).
 */
function ib_upsert_session(PDO $pdo, array $row): bool {
    $nowIso = gmdate('Y-m-d\TH:i:s\Z');
    $incomingKey = (string) ($row['write_key_hash'] ?? '');

    $check = $pdo->prepare('SELECT write_key_hash FROM sessions WHERE session_id = ? LIMIT 1');
    $check->execute([$row['session_id']]);
    $existingKey = $check->fetchColumn();
    if ($existingKey !== false && is_string($existingKey) && $existingKey !== '') {
        if ($incomingKey === '' || !hash_equals($existingKey, $incomingKey)) {
            return false;
        }
    }

    $cols = [];
    foreach (array_keys($row) as $col) {
        if (!is_string($col) || !preg_match('/^[a-z][a-z0-9_]{0,63}$/', $col)) {
            throw new InvalidArgumentException('Invalid telemetry column identifier');
        }
        $cols[] = $col;
    }
    $insertCols = array_merge(['first_seen_at', 'last_seen_at', 'beacons'], $cols);
    $binds = array_merge([':first_seen_at', ':last_seen_at', '1'], array_map(fn($c) => ':' . $c, $cols));

    /** @psalm-suppress TaintedSql Column identifiers are strictly validated via /^[a-z][a-z0-9_]{0,63}$/ and all values are bound via PDO parameters. */
    $sql = 'INSERT INTO sessions (' . implode(', ', $insertCols) . ') VALUES (' . implode(', ', $binds) . ')
    ON CONFLICT(session_id) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        beacons = sessions.beacons + 1,
        write_key_hash = CASE WHEN sessions.write_key_hash != "" THEN sessions.write_key_hash ELSE excluded.write_key_hash END,
        last_reason = excluded.last_reason,
        ref = CASE WHEN excluded.ref != "" THEN excluded.ref ELSE sessions.ref END,
        app_version = CASE WHEN excluded.app_version != "" THEN excluded.app_version ELSE sessions.app_version END,
        git_sha = CASE WHEN excluded.git_sha != "" THEN excluded.git_sha ELSE sessions.git_sha END,
        release_id = CASE WHEN excluded.release_id != "" THEN excluded.release_id ELSE sessions.release_id END,
        device_type = excluded.device_type,
        platform = CASE WHEN excluded.platform != "" THEN excluded.platform ELSE sessions.platform END,
        platform_version = CASE WHEN excluded.platform_version != "" THEN excluded.platform_version ELSE sessions.platform_version END,
        device_model = CASE WHEN excluded.device_model != "" THEN excluded.device_model ELSE sessions.device_model END,
        browser = excluded.browser,
        browser_version = CASE WHEN excluded.browser_version != "" THEN excluded.browser_version ELSE sessions.browser_version END,
        cpu_arch = CASE WHEN excluded.cpu_arch != "" THEN excluded.cpu_arch ELSE sessions.cpu_arch END,
        gpu_vendor = CASE WHEN excluded.gpu_vendor != "" THEN excluded.gpu_vendor ELSE sessions.gpu_vendor END,
        gpu_renderer = CASE WHEN excluded.gpu_renderer != "" THEN excluded.gpu_renderer ELSE sessions.gpu_renderer END,
        gpu_profile_id = CASE WHEN excluded.gpu_profile_id != "" THEN excluded.gpu_profile_id ELSE sessions.gpu_profile_id END,
        gpu_profile_arch = CASE WHEN excluded.gpu_profile_arch != "" THEN excluded.gpu_profile_arch ELSE sessions.gpu_profile_arch END,
        gpu_profile_source = CASE WHEN excluded.gpu_profile_source != "" THEN excluded.gpu_profile_source ELSE sessions.gpu_profile_source END,
        has_multisampled_rtt = MAX(sessions.has_multisampled_rtt, excluded.has_multisampled_rtt),
        has_gpu_timer = MAX(sessions.has_gpu_timer, excluded.has_gpu_timer),
        has_parallel_compile = MAX(sessions.has_parallel_compile, excluded.has_parallel_compile),
        max_texture_size = MAX(sessions.max_texture_size, excluded.max_texture_size),
        gl_max_samples = MAX(sessions.gl_max_samples, excluded.gl_max_samples),
        gl_aniso_max = MAX(sessions.gl_aniso_max, excluded.gl_aniso_max),
        gl_float_rt = MAX(sessions.gl_float_rt, excluded.gl_float_rt),
        screen_w = excluded.screen_w,
        screen_h = excluded.screen_h,
        viewport_w = excluded.viewport_w,
        viewport_h = excluded.viewport_h,
        dpr = excluded.dpr,
        fbo_w = excluded.fbo_w,
        fbo_h = excluded.fbo_h,
        orientation = excluded.orientation,
        cpu_cores = excluded.cpu_cores,
        device_memory_gb = COALESCE(excluded.device_memory_gb, sessions.device_memory_gb),
        coarse_pointer = excluded.coarse_pointer,
        net_type = CASE WHEN excluded.net_type != "" THEN excluded.net_type ELSE sessions.net_type END,
        net_rtt_ms = COALESCE(excluded.net_rtt_ms, sessions.net_rtt_ms),
        battery_pct = COALESCE(excluded.battery_pct, sessions.battery_pct),
        battery_charging = COALESCE(excluded.battery_charging, sessions.battery_charging),
        js_heap_mb = COALESCE(excluded.js_heap_mb, sessions.js_heap_mb),
        preset_current = excluded.preset_current,
        res_scale_current = excluded.res_scale_current,
        res_scale_min = MIN(sessions.res_scale_min, excluded.res_scale_min),
        res_scale_drops = MAX(sessions.res_scale_drops, excluded.res_scale_drops),
        dpr_cap = excluded.dpr_cap,
        msaa = excluded.msaa,
        effective_msaa = excluded.effective_msaa,
        fxaa = excluded.fxaa,
        specular_aa = excluded.specular_aa,
        bloom_mode = CASE WHEN excluded.bloom_mode != "" THEN excluded.bloom_mode ELSE sessions.bloom_mode END,
        aniso_active = excluded.aniso_active,
        gi_mode = excluded.gi_mode,
        water_refl_mode = excluded.water_refl_mode,
        static_shadow_mode = excluded.static_shadow_mode,
        fps_floor = excluded.fps_floor,
        auto_fire = excluded.auto_fire,
        boot_gfx_ms = COALESCE(excluded.boot_gfx_ms, sessions.boot_gfx_ms),
        boot_world_ms = COALESCE(excluded.boot_world_ms, sessions.boot_world_ms),
        boot_menu_ms = COALESCE(excluded.boot_menu_ms, sessions.boot_menu_ms),
        boot_wave2_ms = COALESCE(excluded.boot_wave2_ms, sessions.boot_wave2_ms),
        boot_first_play_ms = COALESCE(excluded.boot_first_play_ms, sessions.boot_first_play_ms),
        perf_scope = CASE WHEN excluded.perf_scope = "gameplay" THEN "gameplay" ELSE sessions.perf_scope END,
        frames = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN MAX(sessions.frames, excluded.frames) ELSE sessions.frames END,
        fps_avg = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.fps_avg ELSE sessions.fps_avg END,
        fps_median = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.fps_median ELSE sessions.fps_median END,
        fps_low1 = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.fps_low1 ELSE sessions.fps_low1 END,
        fps_low01 = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.fps_low01 ELSE sessions.fps_low01 END,
        avg_dt_ms = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.avg_dt_ms ELSE sessions.avg_dt_ms END,
        max_dt_ms = MAX(sessions.max_dt_ms, excluded.max_dt_ms),
        spikes_50ms = MAX(sessions.spikes_50ms, excluded.spikes_50ms),
        spikes_100ms = MAX(sessions.spikes_100ms, excluded.spikes_100ms),
        cpu_sim_avg_ms = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.cpu_sim_avg_ms ELSE sessions.cpu_sim_avg_ms END,
        cpu_sim_max_ms = MAX(sessions.cpu_sim_max_ms, excluded.cpu_sim_max_ms),
        cpu_prep_avg_ms = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.cpu_prep_avg_ms ELSE sessions.cpu_prep_avg_ms END,
        cpu_sub_avg_ms = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.cpu_sub_avg_ms ELSE sessions.cpu_sub_avg_ms END,
        gpu_avg_ms = COALESCE(excluded.gpu_avg_ms, sessions.gpu_avg_ms),
        gpu_max_ms = COALESCE(excluded.gpu_max_ms, sessions.gpu_max_ms),
        draw_calls_avg = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.draw_calls_avg ELSE sessions.draw_calls_avg END,
        triangles_avg = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.triangles_avg ELSE sessions.triangles_avg END,
        buckets_json = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.buckets_json ELSE sessions.buckets_json END,
        page_sec = MAX(sessions.page_sec, excluded.page_sec),
        playing_sec = MAX(sessions.playing_sec, excluded.playing_sec),
        runs_started = MAX(sessions.runs_started, excluded.runs_started),
        retries = MAX(sessions.retries, excluded.retries),
        max_level = MAX(sessions.max_level, excluded.max_level),
        max_phase = CASE
            WHEN excluded.max_level > sessions.max_level THEN excluded.max_phase
            WHEN excluded.max_level = sessions.max_level THEN MAX(sessions.max_phase, excluded.max_phase)
            ELSE sessions.max_phase
        END,
        max_fsm_state = excluded.max_fsm_state,
        best_score = MAX(sessions.best_score, excluded.best_score),
        last_score = excluded.last_score,
        last_outcome = CASE WHEN excluded.last_outcome != "ATTRACT_ONLY" THEN excluded.last_outcome ELSE sessions.last_outcome END,
        inputs_csv = CASE WHEN excluded.inputs_csv != "" THEN excluded.inputs_csv ELSE sessions.inputs_csv END,
        photo_opened = MAX(sessions.photo_opened, excluded.photo_opened),
        settings_opened = MAX(sessions.settings_opened, excluded.settings_opened),
        enemies_killed = MAX(sessions.enemies_killed, excluded.enemies_killed),
        bosses_defeated = MAX(sessions.bosses_defeated, excluded.bosses_defeated),
        deaths = MAX(sessions.deaths, excluded.deaths),
        audio_state = CASE WHEN excluded.audio_state != "" THEN excluded.audio_state ELSE sessions.audio_state END,
        audio_sample_rate = MAX(sessions.audio_sample_rate, excluded.audio_sample_rate),
        audio_latency_ms = excluded.audio_latency_ms,
        audio_peak_voices = MAX(sessions.audio_peak_voices, excluded.audio_peak_voices),
        audio_dropped_voices = MAX(sessions.audio_dropped_voices, excluded.audio_dropped_voices),
        js_errors = MAX(sessions.js_errors, excluded.js_errors),
        webgl_context_lost = MAX(sessions.webgl_context_lost, excluded.webgl_context_lost),
        last_error = CASE WHEN excluded.last_error != "" THEN excluded.last_error ELSE sessions.last_error END';

    $params = [':first_seen_at' => $nowIso, ':last_seen_at' => $nowIso];
    foreach ($row as $k => $v) {
        $params[':' . $k] = $v;
    }
    $pdo->prepare($sql)->execute($params);
    return true;
}

function ib_escape_like(string $raw): string {
    return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $raw);
}

/** Builds parameterized WHERE clause and ORDER BY fragment from validated dashboard filters. */
function ib_build_session_filter_sql(
    int $days,
    string $deviceFilter,
    string $refFilter,
    string $versionFilter = '',
    array $extra = []
): array {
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
    if ($refFilter !== '') {
        $where[] = 'ref = ?';
        $params[] = $refFilter;
    }
    if ($versionFilter !== '') {
        $where[] = 'app_version = ?';
        $params[] = $versionFilter;
    }
    $commitFilter = (string) ($extra['commit'] ?? '');
    if ($commitFilter !== '') {
        $where[] = 'git_sha = ?';
        $params[] = $commitFilter;
    }
    $presetFilter = (string) ($extra['preset'] ?? '');
    if ($presetFilter !== '') {
        $where[] = 'preset_current = ?';
        $params[] = $presetFilter;
    }
    $outcomeFilter = (string) ($extra['outcome'] ?? '');
    if ($outcomeFilter === 'played') {
        $where[] = 'last_outcome != "ATTRACT_ONLY"';
    } elseif (in_array($outcomeFilter, ['VICTORY', 'GAME_OVER', 'ATTRACT_ONLY'], true)) {
        $where[] = 'last_outcome = ?';
        $params[] = $outcomeFilter;
    }
    $errorsFilter = (string) ($extra['errors'] ?? '');
    if ($errorsFilter === 'only') {
        $where[] = '(js_errors > 0 OR webgl_context_lost > 0)';
    } elseif ($errorsFilter === 'clean') {
        $where[] = '(js_errors = 0 AND webgl_context_lost = 0)';
    }
    $search = trim((string) ($extra['q'] ?? ''));
    if ($search !== '') {
        $like = '%' . ib_escape_like($search) . '%';
        $where[] = '(gpu_renderer LIKE ? ESCAPE \'\\\' OR device_model LIKE ? ESCAPE \'\\\' OR browser LIKE ? ESCAPE \'\\\' OR platform LIKE ? ESCAPE \'\\\' OR git_sha LIKE ? ESCAPE \'\\\' OR ref LIKE ? ESCAPE \'\\\' OR session_id LIKE ? ESCAPE \'\\\' OR last_error LIKE ? ESCAPE \'\\\')';
        for ($i = 0; $i < 8; $i++) {
            $params[] = $like;
        }
    }

    $sortMap = [
        'newest' => 'last_seen_at DESC',
        'fps_asc' => 'CASE WHEN fps_avg > 0 THEN 0 ELSE 1 END ASC, fps_avg ASC, last_seen_at DESC',
        'fps_desc' => 'fps_avg DESC, last_seen_at DESC',
        'spikes_desc' => 'spikes_50ms DESC, last_seen_at DESC',
        'play_desc' => 'playing_sec DESC, last_seen_at DESC',
        'errors_desc' => '(js_errors + webgl_context_lost) DESC, last_seen_at DESC',
    ];
    $sortKey = (string) ($extra['sort'] ?? 'newest');
    $orderSql = $sortMap[$sortKey] ?? $sortMap['newest'];
    $whereSql = $where ? (' WHERE ' . implode(' AND ', $where)) : '';

    return [$whereSql, $params, $orderSql];
}

function ib_strip_internal_session_fields(array $rows): array {
    foreach ($rows as &$r) {
        unset($r['write_key_hash']);
    }
    unset($r);
    return $rows;
}

function ib_count_sessions(
    PDO $pdo,
    int $days,
    string $deviceFilter,
    string $refFilter,
    string $versionFilter = '',
    array $extra = []
): int {
    [$whereSql, $params] = ib_build_session_filter_sql($days, $deviceFilter, $refFilter, $versionFilter, $extra);
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM sessions' . $whereSql);
    $stmt->execute($params);
    return (int) $stmt->fetchColumn();
}

function ib_query_sessions_page(
    PDO $pdo,
    int $days,
    string $deviceFilter,
    string $refFilter,
    int $limit = 20,
    int $offset = 0,
    string $versionFilter = '',
    array $extra = []
): array {
    [$whereSql, $params, $orderSql] = ib_build_session_filter_sql($days, $deviceFilter, $refFilter, $versionFilter, $extra);
    $safeLimit = max(1, min(5000, $limit));
    $safeOffset = max(0, $offset);
    $stmt = $pdo->prepare(
        'SELECT * FROM sessions' . $whereSql . ' ORDER BY ' . $orderSql . ' LIMIT ' . $safeLimit . ' OFFSET ' . $safeOffset
    );
    $stmt->execute($params);
    return ib_strip_internal_session_fields($stmt->fetchAll());
}

function ib_query_sessions(
    PDO $pdo,
    int $days,
    string $deviceFilter,
    string $refFilter,
    int $limit = 5000,
    string $versionFilter = '',
    array $extra = []
): array {
    return ib_query_sessions_page($pdo, $days, $deviceFilter, $refFilter, $limit, 0, $versionFilter, $extra);
}

/**
 * Computes exact KPIs, hardware groups, and build groups in SQL across ALL matching sessions
 * (eliminates silent 1,000-row truncation and reduces PHP memory usage by ~10x).
 */
function ib_query_dashboard_summary(
    PDO $pdo,
    int $days,
    string $deviceFilter,
    string $refFilter,
    string $versionFilter = '',
    array $extra = []
): array {
    [$whereSql, $params] = ib_build_session_filter_sql($days, $deviceFilter, $refFilter, $versionFilter, $extra);

    $kpiStmt = $pdo->prepare(
        'SELECT
            COUNT(*) AS total_sessions,
            COALESCE(SUM(CASE WHEN runs_started > 0 OR playing_sec > 0 THEN 1 ELSE 0 END), 0) AS play_sessions,
            COALESCE(SUM(CASE WHEN device_type = "mobile" THEN 1 ELSE 0 END), 0) AS mobile_count,
            COALESCE(SUM(CASE WHEN device_type = "tablet" THEN 1 ELSE 0 END), 0) AS tablet_count,
            COALESCE(SUM(CASE WHEN device_type = "desktop" THEN 1 ELSE 0 END), 0) AS desktop_count,
            COALESCE(SUM(playing_sec), 0.0) AS total_play_sec,
            COALESCE(SUM(CASE WHEN js_errors > 0 OR webgl_context_lost > 0 THEN 1 ELSE 0 END), 0) AS err_sessions
         FROM sessions' . $whereSql
    );
    $kpiStmt->execute($params);
    $kRow = $kpiStmt->fetch() ?: [];

    // Lightweight 4-column projection for exact medians (uses frames >= 20 parity with CLI report)
    $medStmt = $pdo->prepare('SELECT frames, fps_avg, fps_low1, boot_menu_ms FROM sessions' . $whereSql);
    $medStmt->execute($params);
    $fpsVals = [];
    $low1Vals = [];
    $bootVals = [];
    while ($r = $medStmt->fetch()) {
        if ((int) $r['frames'] >= 20 && (float) $r['fps_avg'] > 0) {
            $fpsVals[] = (float) $r['fps_avg'];
            $low1Vals[] = (float) $r['fps_low1'];
        }
        if ($r['boot_menu_ms'] !== null && (float) $r['boot_menu_ms'] > 0) {
            $bootVals[] = (float) $r['boot_menu_ms'];
        }
    }

    $hwStmt = $pdo->prepare(
        'SELECT
            CASE WHEN gpu_renderer != "" THEN gpu_renderer ELSE "Unknown GPU" END AS gpu,
            CASE WHEN device_model != "" THEN device_model ELSE TRIM(platform || " " || device_type) END AS model,
            preset_current AS preset,
            COUNT(*) AS count,
            COALESCE(SUM(CASE WHEN frames >= 20 AND fps_avg > 0 THEN fps_avg ELSE 0.0 END), 0.0) AS fps_sum,
            COALESCE(SUM(CASE WHEN frames >= 20 AND fps_avg > 0 THEN 1 ELSE 0 END), 0) AS fps_n,
            COALESCE(SUM(CASE WHEN frames >= 20 AND fps_avg > 0 THEN fps_low1 ELSE 0.0 END), 0.0) AS low1_sum,
            COALESCE(SUM(spikes_50ms), 0) AS spikes,
            COALESCE(SUM(CASE WHEN boot_menu_ms IS NOT NULL AND boot_menu_ms > 0 THEN boot_menu_ms ELSE 0.0 END), 0.0) AS boot_sum,
            COALESCE(SUM(CASE WHEN boot_menu_ms IS NOT NULL AND boot_menu_ms > 0 THEN 1 ELSE 0 END), 0) AS boot_n,
            COALESCE(MIN(res_scale_min), 100) AS res_min,
            COALESCE(SUM(audio_dropped_voices), 0) AS aud_drop,
            COALESCE(SUM(playing_sec), 0.0) AS play_sec
         FROM sessions' . $whereSql . '
         GROUP BY gpu, model, preset
         ORDER BY count DESC, play_sec DESC'
    );
    $hwStmt->execute($params);
    $hwGroups = array_map(static function (array $r): array {
        return [
            'gpu' => (string) $r['gpu'],
            'model' => (string) $r['model'],
            'preset' => (string) $r['preset'],
            'count' => (int) $r['count'],
            'fps_sum' => (float) $r['fps_sum'],
            'fps_n' => (int) $r['fps_n'],
            'low1_sum' => (float) $r['low1_sum'],
            'spikes' => (int) $r['spikes'],
            'boot_sum' => (float) $r['boot_sum'],
            'boot_n' => (int) $r['boot_n'],
            'res_min' => (int) $r['res_min'],
            'aud_drop' => (int) $r['aud_drop'],
            'play_sec' => (float) $r['play_sec'],
        ];
    }, $hwStmt->fetchAll());

    $verWhere = $whereSql !== ''
        ? ($whereSql . ' AND (app_version != "" OR git_sha != "")')
        : ' WHERE (app_version != "" OR git_sha != "")';
    $verStmt = $pdo->prepare(
        'SELECT
            CASE WHEN app_version != "" THEN app_version ELSE "unknown" END AS version,
            git_sha AS sha,
            MAX(release_id) AS release_id,
            COUNT(*) AS count,
            COALESCE(SUM(CASE WHEN frames >= 20 AND fps_avg > 0 THEN fps_avg ELSE 0.0 END), 0.0) AS fps_sum,
            COALESCE(SUM(CASE WHEN frames >= 20 AND fps_avg > 0 THEN 1 ELSE 0 END), 0) AS fps_n,
            COALESCE(SUM(CASE WHEN frames >= 20 AND fps_avg > 0 THEN fps_low1 ELSE 0.0 END), 0.0) AS low1_sum,
            COALESCE(SUM(CASE WHEN js_errors > 0 OR webgl_context_lost > 0 THEN 1 ELSE 0 END), 0) AS err_count,
            COALESCE(SUM(playing_sec), 0.0) AS play_sec
         FROM sessions' . $verWhere . '
         GROUP BY version, sha'
    );
    $verStmt->execute($params);
    $versionGroups = array_map(static function (array $r): array {
        return [
            'version' => (string) $r['version'],
            'sha' => (string) $r['sha'],
            'release_id' => (string) ($r['release_id'] ?? ''),
            'count' => (int) $r['count'],
            'fps_sum' => (float) $r['fps_sum'],
            'fps_n' => (int) $r['fps_n'],
            'low1_sum' => (float) $r['low1_sum'],
            'err_count' => (int) $r['err_count'],
            'play_sec' => (float) $r['play_sec'],
        ];
    }, $verStmt->fetchAll());

    usort($versionGroups, static function (array $a, array $b): int {
        $cmp = version_compare($b['version'], $a['version']);
        return $cmp !== 0 ? $cmp : ($b['count'] <=> $a['count']);
    });

    return [
        'kpis' => [
            'totalSessions' => (int) ($kRow['total_sessions'] ?? 0),
            'playSessions' => (int) ($kRow['play_sessions'] ?? 0),
            'mobileCount' => (int) ($kRow['mobile_count'] ?? 0),
            'tabletCount' => (int) ($kRow['tablet_count'] ?? 0),
            'desktopCount' => (int) ($kRow['desktop_count'] ?? 0),
            'medFps' => ib_median($fpsVals),
            'medLow1' => ib_median($low1Vals),
            'medBoot' => ib_median($bootVals),
            'totalPlaySec' => (float) ($kRow['total_play_sec'] ?? 0.0),
            'errSessions' => (int) ($kRow['err_sessions'] ?? 0),
        ],
        'hwGroups' => $hwGroups,
        'versionGroups' => $versionGroups,
    ];
}

function ib_list_commits(PDO $pdo): array {
    $stmt = $pdo->query('SELECT git_sha FROM sessions WHERE git_sha != "" GROUP BY git_sha ORDER BY MAX(last_seen_at) DESC LIMIT 40');
    return $stmt ? $stmt->fetchAll(PDO::FETCH_COLUMN) : [];
}

function ib_list_presets(PDO $pdo): array {
    $stmt = $pdo->query('SELECT DISTINCT preset_current FROM sessions WHERE preset_current != "" ORDER BY preset_current ASC');
    return $stmt ? $stmt->fetchAll(PDO::FETCH_COLUMN) : [];
}

function ib_list_refs(PDO $pdo): array {
    $stmt = $pdo->query('SELECT DISTINCT ref FROM sessions WHERE ref != "" ORDER BY ref ASC');
    return $stmt ? $stmt->fetchAll(PDO::FETCH_COLUMN) : [];
}

function ib_list_versions(PDO $pdo): array {
    $stmt = $pdo->query('SELECT DISTINCT app_version FROM sessions WHERE app_version != ""');
    $vers = $stmt ? $stmt->fetchAll(PDO::FETCH_COLUMN) : [];
    usort($vers, fn($a, $b) => version_compare((string) $b, (string) $a));
    return $vers;
}

function ib_delete_session(PDO $pdo, string $sessionId): void {
    if ($sessionId === '') {
        return;
    }
    $pdo->prepare('DELETE FROM sessions WHERE session_id = ?')->execute([$sessionId]);
}

/**
 * FIFO pruning with incremental SQLite page reclamation so DB file size shrinks after deletes.
 */
function ib_prune_old_sessions(PDO $pdo, int $maxRows = 5000): int {
    $cap = max(10, min(50000, $maxRows));
    $count = (int) $pdo->query('SELECT COUNT(*) FROM sessions')->fetchColumn();
    if ($count <= $cap) {
        return 0;
    }
    $stmt = $pdo->prepare(
        'DELETE FROM sessions WHERE session_id NOT IN (
            SELECT session_id FROM sessions ORDER BY last_seen_at DESC LIMIT ?
        )'
    );
    $stmt->bindValue(1, $cap, PDO::PARAM_INT);
    $stmt->execute();
    $deleted = $stmt->rowCount();
    if ($deleted > 0) {
        $pdo->exec('PRAGMA incremental_vacuum(200);');
    }
    return $deleted;
}

/**
 * Checks total SQLite + WAL footprint against `$maxBytes`; attempts checkpoint + incremental vacuum
 * before returning false so transient WAL growth or deleted pages never permanently brick ingestion.
 */
function ib_ensure_db_storage_quota(PDO $pdo, string $dbPath, int $maxBytes): bool {
    $bytes = ib_db_total_bytes($dbPath);
    if ($bytes <= (int) ($maxBytes * 0.85)) {
        return true;
    }
    $pdo->exec('PRAGMA incremental_vacuum(500);');
    $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE);');
    return ib_db_total_bytes($dbPath) <= $maxBytes;
}
