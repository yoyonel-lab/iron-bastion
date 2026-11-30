<?php
declare(strict_types=1);

/**
 * Isolated prepared-statement data access layer for telemetry sessions and rate limiting.
 */

function ib_check_rate_limit(PDO $pdo, string $saltScope, int $maxHits = 90, int $windowSec = 600): bool {
    $now = time();
    $remote = (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $ipHash = hash('sha256', gmdate('Y-m-d') . '|' . $saltScope . '|' . $remote);

    $pdo->prepare('DELETE FROM rate_limit WHERE window_start < ?')->execute([$now - $windowSec]);
    $stmt = $pdo->prepare('SELECT hits FROM rate_limit WHERE ip_hash = ?');
    $stmt->execute([$ipHash]);
    $row = $stmt->fetch();

    if (!$row) {
        $pdo->prepare('INSERT INTO rate_limit (ip_hash, window_start, hits) VALUES (?, ?, 1)')
            ->execute([$ipHash, $now]);
        return true;
    }
    if ((int) $row['hits'] >= $maxHits) {
        return false;
    }
    $pdo->prepare('UPDATE rate_limit SET hits = hits + 1 WHERE ip_hash = ?')->execute([$ipHash]);
    return true;
}

function ib_upsert_session(PDO $pdo, array $row): void {
    $nowIso = gmdate('Y-m-d\TH:i:s\Z');
    $cols = array_keys($row);
    $insertCols = array_merge(['first_seen_at', 'last_seen_at', 'beacons'], $cols);
    $binds = array_merge([':first_seen_at', ':last_seen_at', '1'], array_map(fn($c) => ':' . $c, $cols));

    $sql = 'INSERT INTO sessions (' . implode(', ', $insertCols) . ') VALUES (' . implode(', ', $binds) . ')
    ON CONFLICT(session_id) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        beacons = sessions.beacons + 1,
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
        cpu_sim_avg_ms = excluded.cpu_sim_avg_ms,
        cpu_sim_max_ms = MAX(sessions.cpu_sim_max_ms, excluded.cpu_sim_max_ms),
        cpu_prep_avg_ms = excluded.cpu_prep_avg_ms,
        cpu_sub_avg_ms = excluded.cpu_sub_avg_ms,
        gpu_avg_ms = COALESCE(excluded.gpu_avg_ms, sessions.gpu_avg_ms),
        gpu_max_ms = COALESCE(excluded.gpu_max_ms, sessions.gpu_max_ms),
        draw_calls_avg = excluded.draw_calls_avg,
        triangles_avg = excluded.triangles_avg,
        buckets_json = CASE WHEN excluded.perf_scope = "gameplay" OR sessions.perf_scope != "gameplay" THEN excluded.buckets_json ELSE sessions.buckets_json END,
        page_sec = MAX(sessions.page_sec, excluded.page_sec),
        playing_sec = MAX(sessions.playing_sec, excluded.playing_sec),
        runs_started = MAX(sessions.runs_started, excluded.runs_started),
        retries = MAX(sessions.retries, excluded.retries),
        max_level = MAX(sessions.max_level, excluded.max_level),
        max_phase = CASE WHEN excluded.max_level > sessions.max_level THEN excluded.max_phase ELSE MAX(sessions.max_phase, excluded.max_phase) END,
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
}

function ib_query_sessions(
    PDO $pdo,
    int $days,
    string $deviceFilter,
    string $refFilter,
    int $limit = 500,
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
        $like = '%' . $search . '%';
        $where[] = '(gpu_renderer LIKE ? OR device_model LIKE ? OR browser LIKE ? OR platform LIKE ? OR git_sha LIKE ? OR ref LIKE ? OR session_id LIKE ? OR last_error LIKE ?)';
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
    $safeLimit = max(1, min(2000, $limit));
    $stmt = $pdo->prepare('SELECT * FROM sessions' . $whereSql . ' ORDER BY ' . $orderSql . ' LIMIT ' . $safeLimit);
    $stmt->execute($params);
    return $stmt->fetchAll();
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
    return $stmt->rowCount();
}
