<?php
declare(strict_types=1);

function ib_clean_str($val, int $maxLen = 120): string {
    if (!is_string($val)) return '';
    return mb_substr(trim(preg_replace('/[\x00-\x1F\x7F]+/', ' ', $val) ?? ''), 0, $maxLen, 'UTF-8');
}

function ib_clamp_int($val, int $min, int $max, int $fallback = 0): int {
    return is_numeric($val) ? max($min, min($max, (int) round((float) $val))) : $fallback;
}

function ib_clamp_float($val, float $min, float $max, ?float $fallback = 0.0): ?float {
    if ($val === null || !is_numeric($val)) return $fallback;
    $f = (float) $val;
    return is_finite($f) ? round(max($min, min($max, $f)), 2) : $fallback;
}

function ib_parse_bool($val): int {
    if (is_bool($val)) return $val ? 1 : 0;
    if (is_int($val) || is_float($val)) return $val != 0 ? 1 : 0;
    return is_string($val) && filter_var(trim($val), FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) === true ? 1 : 0;
}

/** Declarative schema grouped by payload section: `section => [col => [key, type, ...args]]`. */
function ib_payload_field_specs(): array {
    $groups = [
        'build' => ['app_version' => ['appVersion', 'str', 32], 'git_sha' => ['gitSha', 'str', 16], 'release_id' => ['releaseId', 'str', 32]],
        'hardware' => [
            'device_type' => ['deviceType', 'str', 16], 'platform' => ['platform', 'str', 40], 'platform_version' => ['platformVersion', 'str', 24],
            'device_model' => ['deviceModel', 'str', 64], 'browser' => ['browser', 'str', 24], 'browser_version' => ['browserVersion', 'str', 20],
            'cpu_arch' => ['cpuArch', 'str', 20], 'gpu_vendor' => ['gpuVendor', 'str', 80], 'gpu_renderer' => ['gpuRenderer', 'str', 120],
            'gpu_profile_id' => ['gpuProfileId', 'str', 24], 'gpu_profile_arch' => ['gpuProfileArch', 'str', 16], 'gpu_profile_source' => ['gpuProfileSource', 'str', 16],
            'has_multisampled_rtt' => ['hasMultisampledRtt', 'bool'], 'has_gpu_timer' => ['hasGpuTimer', 'bool'], 'has_parallel_compile' => ['hasParallelCompile', 'bool'],
            'max_texture_size' => ['maxTextureSize', 'int', 0, 65536, 0], 'gl_max_samples' => ['glMaxSamples', 'int', 0, 64, 0], 'gl_aniso_max' => ['glAnisoMax', 'int', 0, 64, 0],
            'gl_float_rt' => ['glFloatRt', 'bool'], 'screen_w' => ['screenW', 'int', 0, 16384, 0], 'screen_h' => ['screenH', 'int', 0, 16384, 0],
            'viewport_w' => ['viewportW', 'int', 0, 16384, 0], 'viewport_h' => ['viewportH', 'int', 0, 16384, 0], 'dpr' => ['dpr', 'float', 0.25, 8.0, 1.0],
            'fbo_w' => ['fboW', 'int', 0, 16384, 0], 'fbo_h' => ['fboH', 'int', 0, 16384, 0], 'orientation' => ['orientation', 'str', 16],
            'cpu_cores' => ['cpuCores', 'int', 0, 256, 0], 'device_memory_gb' => ['deviceMemoryGb', 'float', 0.25, 512.0, null], 'coarse_pointer' => ['coarsePointer', 'bool'],
            'net_type' => ['netType', 'str', 12], 'net_rtt_ms' => ['netRttMs', 'opt_int', 0, 60000, null], 'battery_pct' => ['batteryPct', 'opt_int', 0, 100, null],
            'battery_charging' => ['batteryCharging', 'opt_bool'], 'js_heap_mb' => ['jsHeapMb', 'float', 0.0, 32768.0, null],
        ],
        'config' => [
            'preset_init' => ['presetInit', 'str', 24], 'preset_current' => ['presetCurrent', 'str', 24],
            'res_scale_init' => ['resScaleInit', 'int', 25, 200, 100], 'res_scale_current' => ['resScaleCurrent', 'int', 25, 200, 100],
            'res_scale_min' => ['resScaleMin', 'int', 25, 200, 100], 'res_scale_drops' => ['resScaleDrops', 'int', 0, 10000, 0],
            'dpr_cap' => ['dprCap', 'str', 8], 'msaa' => ['msaa', 'int', 0, 16, 0], 'effective_msaa' => ['effectiveMsaa', 'int', 0, 16, 0],
            'fxaa' => ['fxaa', 'bool'], 'specular_aa' => ['specularAA', 'bool'], 'bloom_mode' => ['bloomMode', 'str', 16],
            'aniso_active' => ['anisoActive', 'int', 1, 16, 1], 'gi_mode' => ['giMode', 'int', 0, 2, 0], 'water_refl_mode' => ['waterReflMode', 'int', 0, 2, 0],
            'static_shadow_mode' => ['staticShadowMode', 'int', 0, 4, 0], 'fps_floor' => ['fpsFloor', 'int', 0, 240, 0], 'auto_fire' => ['autoFire', 'bool'],
        ],
        'boot' => [
            'boot_gfx_ms' => ['gfxMs', 'float', 0.0, 120000.0, null], 'boot_world_ms' => ['worldMs', 'float', 0.0, 120000.0, null],
            'boot_menu_ms' => ['menuRevealedMs', 'float', 0.0, 120000.0, null], 'boot_wave2_ms' => ['wave2CompileEndMs', 'float', 0.0, 300000.0, null],
            'boot_first_play_ms' => ['firstPlayClickMs', 'float', 0.0, 3600000.0, null],
        ],
        'perf' => [
            'frames' => ['frames', 'int', 0, 10000000, 0], 'fps_avg' => ['fpsAvg', 'float', 0.0, 500.0, 0.0], 'fps_median' => ['fpsMedian', 'float', 0.0, 500.0, 0.0],
            'fps_low1' => ['fpsLow1', 'float', 0.0, 500.0, 0.0], 'fps_low01' => ['fpsLow01', 'float', 0.0, 500.0, 0.0],
            'avg_dt_ms' => ['avgDtMs', 'float', 0.0, 5000.0, 0.0], 'max_dt_ms' => ['maxDtMs', 'float', 0.0, 10000.0, 0.0],
            'spikes_50ms' => ['spikes50ms', 'int', 0, 1000000, 0], 'spikes_100ms' => ['spikes100ms', 'int', 0, 1000000, 0],
            'cpu_sim_avg_ms' => ['cpuSimAvgMs', 'float', 0.0, 1000.0, 0.0], 'cpu_sim_max_ms' => ['cpuSimMaxMs', 'float', 0.0, 5000.0, 0.0],
            'cpu_prep_avg_ms' => ['cpuPrepAvgMs', 'float', 0.0, 1000.0, 0.0], 'cpu_sub_avg_ms' => ['cpuSubAvgMs', 'float', 0.0, 1000.0, 0.0],
            'gpu_avg_ms' => ['gpuAvgMs', 'float', 0.0, 1000.0, null], 'gpu_max_ms' => ['gpuMaxMs', 'float', 0.0, 5000.0, null],
            'draw_calls_avg' => ['drawCallsAvg', 'float', 0.0, 10000.0, 0.0], 'triangles_avg' => ['trianglesAvg', 'int', 0, 50000000, 0],
        ],
        'session' => [
            'page_sec' => ['pageSec', 'float', 0.0, 86400.0, 0.0], 'playing_sec' => ['playingSec', 'float', 0.0, 86400.0, 0.0],
            'runs_started' => ['runsStarted', 'int', 0, 10000, 0], 'retries' => ['retries', 'int', 0, 10000, 0],
            'max_level' => ['maxLevel', 'int', 0, 10, 0], 'max_phase' => ['maxPhase', 'int', 0, 10, 0], 'max_fsm_state' => ['maxFsmState', 'str', 24],
            'best_score' => ['bestScore', 'int', 0, 99999999, 0], 'last_score' => ['lastScore', 'int', 0, 99999999, 0], 'last_outcome' => ['lastOutcome', 'str', 24],
            'photo_opened' => ['photoOpened', 'int', 0, 10000, 0], 'settings_opened' => ['settingsOpened', 'int', 0, 10000, 0],
            'enemies_killed' => ['enemiesKilled', 'int', 0, 100000, 0], 'bosses_defeated' => ['bossesDefeated', 'int', 0, 1000, 0], 'deaths' => ['deaths', 'int', 0, 10000, 0],
            'transition_masks' => ['transitionMasks', 'str', 16], 'transition_anomalies' => ['transitionAnomalies', 'int', 0, 10000, 0],
            'skipped_transitions' => ['skippedTransitions', 'int', 0, 10000, 0], 'last_transition_anomaly' => ['lastTransitionAnomaly', 'str', 32],
        ],
        'audio' => [
            'audio_state' => ['state', 'str', 24], 'audio_sample_rate' => ['sampleRate', 'int', 0, 384000, 0],
            'audio_latency_ms' => ['latencyMs', 'float', 0.0, 5000.0, 0.0], 'audio_peak_voices' => ['peakVoices', 'int', 0, 256, 0],
            'audio_dropped_voices' => ['droppedVoices', 'int', 0, 100000, 0],
        ],
        'errors' => ['js_errors' => ['jsErrors', 'int', 0, 10000, 0], 'webgl_context_lost' => ['webglContextLost', 'int', 0, 1000, 0], 'last_error' => ['lastError', 'str', 160]],
    ];
    $flat = [];
    foreach ($groups as $sec => $cols) {
        foreach ($cols as $col => $def) $flat[$col] = [$sec, ...$def];
    }
    return $flat;
}

function ib_apply_field_spec($rawVal, array $spec) {
    return match ($spec[2]) {
        'str' => ib_clean_str($rawVal ?? '', (int) $spec[3]),
        'int' => ib_clamp_int($rawVal ?? null, (int) $spec[3], (int) $spec[4], (int) $spec[5]),
        'opt_int' => ($rawVal === null || !is_numeric($rawVal)) ? null : ib_clamp_int($rawVal, (int) $spec[3], (int) $spec[4], 0),
        'float' => ib_clamp_float($rawVal ?? null, (float) $spec[3], (float) $spec[4], $spec[5]),
        'opt_bool' => $rawVal === null ? null : ib_parse_bool($rawVal),
        default => ib_parse_bool($rawVal),
    };
}

function ib_validate_and_normalize_payload(array $data): ?array {
    $sessionId = ib_clean_str($data['sessionId'] ?? '', 64);
    if (!preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $sessionId)) return null;
    $writeKey = ib_clean_str($data['writeKey'] ?? '', 64);
    if ($writeKey !== '' && !preg_match('/^[a-zA-Z0-9_-]{16,64}$/', $writeKey)) return null;
    $ref = ib_clean_str($data['ref'] ?? '', 24);
    if (!preg_match('/^[a-zA-Z0-9_-]*$/', $ref)) $ref = '';

    $sections = [];
    foreach (['build', 'hardware', 'config', 'boot', 'perf', 'session', 'audio', 'errors'] as $sec) {
        $sections[$sec] = is_array($data[$sec] ?? null) ? $data[$sec] : [];
    }
    $row = [
        'session_id' => $sessionId,
        'write_key_hash' => $writeKey !== '' ? hash('sha256', $writeKey) : '',
        'last_reason' => ib_clean_str($data['reason'] ?? 'update', 24) ?: 'update',
        'ref' => $ref,
        'perf_scope' => ($sections['perf']['scope'] ?? '') === 'gameplay' ? 'gameplay' : 'attract',
    ];
    foreach (ib_payload_field_specs() as $col => $spec) {
        $row[$col] = ib_apply_field_spec($sections[$spec[0]][$spec[1]] ?? null, $spec);
    }
    if ($row['last_outcome'] === '') $row['last_outcome'] = 'ATTRACT_ONLY';

    $rawBuckets = is_array($sections['perf']['buckets'] ?? null) ? $sections['perf']['buckets'] : [];
    $buckets = [];
    for ($i = 0; $i < 12; $i++) $buckets[] = ib_clamp_int($rawBuckets[$i] ?? 0, 0, 10000000, 0);
    $row['buckets_json'] = json_encode($buckets, JSON_UNESCAPED_SLASHES) ?: '[]';

    $rawInputs = is_array($sections['session']['inputs'] ?? null) ? $sections['session']['inputs'] : [];
    $inputs = array_values(array_unique(array_filter(
        $rawInputs,
        static fn($v): bool => is_string($v) && in_array($v, ['touch', 'keyboard', 'gamepad'], true)
    )));
    $row['inputs_csv'] = implode(',', $inputs);
    return $row;
}
