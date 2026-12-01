<?php
declare(strict_types=1);

/**
 * Declarative schema-driven payload validator and sanitizer for Iron Bastion telemetry.
 * Every persisted column is explicitly whitelisted, type-coerced, and range-clamped.
 */

function ib_clean_str($val, int $maxLen = 120): string {
    if (!is_string($val)) {
        return '';
    }
    $clean = preg_replace('/[\x00-\x1F\x7F]+/', ' ', $val) ?? '';
    return mb_substr(trim($clean), 0, $maxLen, 'UTF-8');
}

function ib_clamp_int($val, int $min, int $max, int $fallback = 0): int {
    if (!is_numeric($val)) {
        return $fallback;
    }
    $n = (int) round((float) $val);
    return max($min, min($max, $n));
}

function ib_clamp_float($val, float $min, float $max, ?float $fallback = 0.0): ?float {
    if ($val === null || !is_numeric($val)) {
        return $fallback;
    }
    $f = (float) $val;
    if (!is_finite($f)) {
        return $fallback;
    }
    return round(max($min, min($max, $f)), 2);
}

function ib_parse_bool($val): int {
    if (is_bool($val)) {
        return $val ? 1 : 0;
    }
    if (is_int($val) || is_float($val)) {
        return $val != 0 ? 1 : 0;
    }
    if (is_string($val)) {
        $parsed = filter_var(trim($val), FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
        return $parsed === true ? 1 : 0;
    }
    return 0;
}

/**
 * Declarative field specification:
 *   db_column => [section, key, type, arg1, arg2, fallback]
 */
function ib_payload_field_specs(): array {
    return [
        // Build & release
        'app_version'          => ['build', 'appVersion', 'str', 32],
        'git_sha'              => ['build', 'gitSha', 'str', 16],
        'release_id'           => ['build', 'releaseId', 'str', 32],

        // Hardware
        'device_type'          => ['hardware', 'deviceType', 'str', 16],
        'platform'             => ['hardware', 'platform', 'str', 40],
        'platform_version'     => ['hardware', 'platformVersion', 'str', 24],
        'device_model'         => ['hardware', 'deviceModel', 'str', 64],
        'browser'              => ['hardware', 'browser', 'str', 24],
        'browser_version'      => ['hardware', 'browserVersion', 'str', 20],
        'cpu_arch'             => ['hardware', 'cpuArch', 'str', 20],
        'gpu_vendor'           => ['hardware', 'gpuVendor', 'str', 80],
        'gpu_renderer'         => ['hardware', 'gpuRenderer', 'str', 120],
        'gpu_profile_id'       => ['hardware', 'gpuProfileId', 'str', 24],
        'gpu_profile_arch'     => ['hardware', 'gpuProfileArch', 'str', 16],
        'gpu_profile_source'   => ['hardware', 'gpuProfileSource', 'str', 16],
        'has_multisampled_rtt' => ['hardware', 'hasMultisampledRtt', 'bool'],
        'has_gpu_timer'        => ['hardware', 'hasGpuTimer', 'bool'],
        'has_parallel_compile' => ['hardware', 'hasParallelCompile', 'bool'],
        'max_texture_size'     => ['hardware', 'maxTextureSize', 'int', 0, 65536, 0],
        'gl_max_samples'       => ['hardware', 'glMaxSamples', 'int', 0, 64, 0],
        'gl_aniso_max'         => ['hardware', 'glAnisoMax', 'int', 0, 64, 0],
        'gl_float_rt'          => ['hardware', 'glFloatRt', 'bool'],
        'screen_w'             => ['hardware', 'screenW', 'int', 0, 16384, 0],
        'screen_h'             => ['hardware', 'screenH', 'int', 0, 16384, 0],
        'viewport_w'           => ['hardware', 'viewportW', 'int', 0, 16384, 0],
        'viewport_h'           => ['hardware', 'viewportH', 'int', 0, 16384, 0],
        'dpr'                  => ['hardware', 'dpr', 'float', 0.25, 8.0, 1.0],
        'fbo_w'                => ['hardware', 'fboW', 'int', 0, 16384, 0],
        'fbo_h'                => ['hardware', 'fboH', 'int', 0, 16384, 0],
        'orientation'          => ['hardware', 'orientation', 'str', 16],
        'cpu_cores'            => ['hardware', 'cpuCores', 'int', 0, 256, 0],
        'device_memory_gb'     => ['hardware', 'deviceMemoryGb', 'float', 0.25, 512.0, null],
        'coarse_pointer'       => ['hardware', 'coarsePointer', 'bool'],
        'net_type'             => ['hardware', 'netType', 'str', 12],
        'net_rtt_ms'           => ['hardware', 'netRttMs', 'opt_int', 0, 60000, null],
        'battery_pct'          => ['hardware', 'batteryPct', 'opt_int', 0, 100, null],
        'battery_charging'     => ['hardware', 'batteryCharging', 'opt_bool'],
        'js_heap_mb'           => ['hardware', 'jsHeapMb', 'float', 0.0, 32768.0, null],

        // Engine config
        'preset_init'          => ['config', 'presetInit', 'str', 24],
        'preset_current'       => ['config', 'presetCurrent', 'str', 24],
        'res_scale_init'       => ['config', 'resScaleInit', 'int', 25, 200, 100],
        'res_scale_current'    => ['config', 'resScaleCurrent', 'int', 25, 200, 100],
        'res_scale_min'        => ['config', 'resScaleMin', 'int', 25, 200, 100],
        'res_scale_drops'      => ['config', 'resScaleDrops', 'int', 0, 10000, 0],
        'dpr_cap'              => ['config', 'dprCap', 'str', 8],
        'msaa'                 => ['config', 'msaa', 'int', 0, 16, 0],
        'effective_msaa'       => ['config', 'effectiveMsaa', 'int', 0, 16, 0],
        'fxaa'                 => ['config', 'fxaa', 'bool'],
        'specular_aa'          => ['config', 'specularAA', 'bool'],
        'bloom_mode'           => ['config', 'bloomMode', 'str', 16],
        'aniso_active'         => ['config', 'anisoActive', 'int', 1, 16, 1],
        'gi_mode'              => ['config', 'giMode', 'int', 0, 2, 0],
        'water_refl_mode'      => ['config', 'waterReflMode', 'int', 0, 2, 0],
        'static_shadow_mode'   => ['config', 'staticShadowMode', 'int', 0, 4, 0],
        'fps_floor'            => ['config', 'fpsFloor', 'int', 0, 240, 0],
        'auto_fire'            => ['config', 'autoFire', 'bool'],

        // Boot timings
        'boot_gfx_ms'          => ['boot', 'gfxMs', 'float', 0.0, 120000.0, null],
        'boot_world_ms'        => ['boot', 'worldMs', 'float', 0.0, 120000.0, null],
        'boot_menu_ms'         => ['boot', 'menuRevealedMs', 'float', 0.0, 120000.0, null],
        'boot_wave2_ms'        => ['boot', 'wave2CompileEndMs', 'float', 0.0, 300000.0, null],
        'boot_first_play_ms'   => ['boot', 'firstPlayClickMs', 'float', 0.0, 3600000.0, null],

        // Performance summary
        'frames'               => ['perf', 'frames', 'int', 0, 10000000, 0],
        'fps_avg'              => ['perf', 'fpsAvg', 'float', 0.0, 500.0, 0.0],
        'fps_median'           => ['perf', 'fpsMedian', 'float', 0.0, 500.0, 0.0],
        'fps_low1'             => ['perf', 'fpsLow1', 'float', 0.0, 500.0, 0.0],
        'fps_low01'            => ['perf', 'fpsLow01', 'float', 0.0, 500.0, 0.0],
        'avg_dt_ms'            => ['perf', 'avgDtMs', 'float', 0.0, 5000.0, 0.0],
        'max_dt_ms'            => ['perf', 'maxDtMs', 'float', 0.0, 10000.0, 0.0],
        'spikes_50ms'          => ['perf', 'spikes50ms', 'int', 0, 1000000, 0],
        'spikes_100ms'         => ['perf', 'spikes100ms', 'int', 0, 1000000, 0],
        'cpu_sim_avg_ms'       => ['perf', 'cpuSimAvgMs', 'float', 0.0, 1000.0, 0.0],
        'cpu_sim_max_ms'       => ['perf', 'cpuSimMaxMs', 'float', 0.0, 5000.0, 0.0],
        'cpu_prep_avg_ms'      => ['perf', 'cpuPrepAvgMs', 'float', 0.0, 1000.0, 0.0],
        'cpu_sub_avg_ms'       => ['perf', 'cpuSubAvgMs', 'float', 0.0, 1000.0, 0.0],
        'gpu_avg_ms'           => ['perf', 'gpuAvgMs', 'float', 0.0, 1000.0, null],
        'gpu_max_ms'           => ['perf', 'gpuMaxMs', 'float', 0.0, 5000.0, null],
        'draw_calls_avg'       => ['perf', 'drawCallsAvg', 'float', 0.0, 10000.0, 0.0],
        'triangles_avg'        => ['perf', 'trianglesAvg', 'int', 0, 50000000, 0],

        // Session & gameplay
        'page_sec'             => ['session', 'pageSec', 'float', 0.0, 86400.0, 0.0],
        'playing_sec'          => ['session', 'playingSec', 'float', 0.0, 86400.0, 0.0],
        'runs_started'         => ['session', 'runsStarted', 'int', 0, 10000, 0],
        'retries'              => ['session', 'retries', 'int', 0, 10000, 0],
        'max_level'            => ['session', 'maxLevel', 'int', 0, 10, 0],
        'max_phase'            => ['session', 'maxPhase', 'int', 0, 10, 0],
        'max_fsm_state'        => ['session', 'maxFsmState', 'str', 24],
        'best_score'           => ['session', 'bestScore', 'int', 0, 99999999, 0],
        'last_score'           => ['session', 'lastScore', 'int', 0, 99999999, 0],
        'last_outcome'         => ['session', 'lastOutcome', 'str', 24],
        'photo_opened'         => ['session', 'photoOpened', 'int', 0, 10000, 0],
        'settings_opened'      => ['session', 'settingsOpened', 'int', 0, 10000, 0],
        'enemies_killed'       => ['session', 'enemiesKilled', 'int', 0, 100000, 0],
        'bosses_defeated'      => ['session', 'bossesDefeated', 'int', 0, 1000, 0],
        'deaths'               => ['session', 'deaths', 'int', 0, 10000, 0],

        // Audio
        'audio_state'          => ['audio', 'state', 'str', 24],
        'audio_sample_rate'    => ['audio', 'sampleRate', 'int', 0, 384000, 0],
        'audio_latency_ms'     => ['audio', 'latencyMs', 'float', 0.0, 5000.0, 0.0],
        'audio_peak_voices'    => ['audio', 'peakVoices', 'int', 0, 256, 0],
        'audio_dropped_voices' => ['audio', 'droppedVoices', 'int', 0, 100000, 0],

        // Errors
        'js_errors'            => ['errors', 'jsErrors', 'int', 0, 10000, 0],
        'webgl_context_lost'   => ['errors', 'webglContextLost', 'int', 0, 1000, 0],
        'last_error'           => ['errors', 'lastError', 'str', 160],
    ];
}

function ib_apply_field_spec($rawVal, array $spec) {
    $type = $spec[2];
    if ($type === 'str') {
        return ib_clean_str($rawVal ?? '', (int) $spec[3]);
    }
    if ($type === 'int') {
        return ib_clamp_int($rawVal ?? null, (int) $spec[3], (int) $spec[4], (int) $spec[5]);
    }
    if ($type === 'opt_int') {
        return ($rawVal === null || !is_numeric($rawVal))
            ? null
            : ib_clamp_int($rawVal, (int) $spec[3], (int) $spec[4], 0);
    }
    if ($type === 'float') {
        return ib_clamp_float($rawVal ?? null, (float) $spec[3], (float) $spec[4], $spec[5]);
    }
    if ($type === 'opt_bool') {
        return $rawVal === null ? null : ib_parse_bool($rawVal);
    }
    return ib_parse_bool($rawVal);
}

function ib_validate_and_normalize_payload(array $data): ?array {
    $sessionId = ib_clean_str($data['sessionId'] ?? '', 64);
    if (!preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $sessionId)) {
        return null;
    }

    $writeKey = ib_clean_str($data['writeKey'] ?? '', 64);
    if ($writeKey !== '' && !preg_match('/^[a-zA-Z0-9_-]{16,64}$/', $writeKey)) {
        return null;
    }
    $writeKeyHash = $writeKey !== '' ? hash('sha256', $writeKey) : '';

    $ref = ib_clean_str($data['ref'] ?? '', 24);
    if (!preg_match('/^[a-zA-Z0-9_-]*$/', $ref)) {
        $ref = '';
    }

    $sections = [];
    foreach (['build', 'hardware', 'config', 'boot', 'perf', 'session', 'audio', 'errors'] as $sec) {
        $sections[$sec] = is_array($data[$sec] ?? null) ? $data[$sec] : [];
    }

    $row = [
        'session_id' => $sessionId,
        'write_key_hash' => $writeKeyHash,
        'last_reason' => ib_clean_str($data['reason'] ?? 'update', 24) ?: 'update',
        'ref' => $ref,
        'perf_scope' => ($sections['perf']['scope'] ?? '') === 'gameplay' ? 'gameplay' : 'attract',
    ];

    foreach (ib_payload_field_specs() as $col => $spec) {
        $rawVal = $sections[$spec[0]][$spec[1]] ?? null;
        $row[$col] = ib_apply_field_spec($rawVal, $spec);
    }

    if ($row['last_outcome'] === '') {
        $row['last_outcome'] = 'ATTRACT_ONLY';
    }

    $rawBuckets = is_array($sections['perf']['buckets'] ?? null) ? $sections['perf']['buckets'] : [];
    $buckets = [];
    for ($i = 0; $i < 12; $i++) {
        $buckets[] = ib_clamp_int($rawBuckets[$i] ?? 0, 0, 10000000, 0);
    }
    $row['buckets_json'] = json_encode($buckets, JSON_UNESCAPED_SLASHES) ?: '[]';

    $rawInputs = is_array($sections['session']['inputs'] ?? null) ? $sections['session']['inputs'] : [];
    $allowedInputs = ['touch', 'keyboard', 'gamepad'];
    $inputs = [];
    foreach ($rawInputs as $inp) {
        if (is_string($inp) && in_array($inp, $allowedInputs, true) && !in_array($inp, $inputs, true)) {
            $inputs[] = $inp;
        }
    }
    $row['inputs_csv'] = implode(',', $inputs);

    return $row;
}
