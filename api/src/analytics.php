<?php
declare(strict_types=1);

/**
 * Pure dashboard aggregation, median math, HTML/CSV escaping helpers.
 */

function ib_h($v): string {
    return htmlspecialchars((string) $v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/** Neutralizes spreadsheet formula injection including leading whitespace/control chars. */
function ib_csv_cell($v): string {
    $s = (string) $v;
    if ($s !== '' && preg_match('/^[\s\x00-\x1F]*[=+\-@\t\r]/', $s)) {
        $s = "'" . $s;
    }
    return $s;
}

function ib_median(array $arr): float {
    $n = count($arr);
    if ($n === 0) {
        return 0.0;
    }
    sort($arr);
    $mid = intdiv($n, 2);
    return ($n % 2 === 1) ? $arr[$mid] : (($arr[$mid - 1] + $arr[$mid]) / 2.0);
}

function ib_fps_variant(float $fps): string {
    if ($fps >= 55.0) {
        return 'success';
    }
    if ($fps >= 38.0) {
        return 'warning';
    }
    return 'danger';
}

function ib_format_bytes(int $bytes): string {
    $b = max(0, $bytes);
    if ($b >= 1048576) {
        return number_format($b / 1048576.0, 2) . ' MB';
    }
    if ($b >= 1024) {
        return number_format($b / 1024.0, 1) . ' KB';
    }
    return $b . ' B';
}

function ib_format_duration_ms(int $ms): string {
    $totalSec = max(0.0, $ms / 1000.0);
    $mins = (int) floor($totalSec / 60.0);
    $secs = $totalSec - ($mins * 60.0);
    return sprintf('%02d:%04.1f', $mins, $secs);
}

function ib_replay_sector_label(int $sectorId): string {
    return match ($sectorId) {
        1 => 'S1 · Orbital',
        2 => 'S2 · Canyon',
        3 => 'S3 · Amazon',
        default => 'S' . max(1, $sectorId),
    };
}

/**
 * Mirrors JS `checkSimVersionCompat()` (src/core/replayFormat.js) for Admin Dashboard badges.
 */
function ib_replay_sim_compat(int $simVersion, int $currentSimVersion = 1): array {
    $cur = $currentSimVersion > 0 ? $currentSimVersion : 1;
    $ver = $simVersion > 0 ? $simVersion : 1;
    $compatible = $ver === $cur;
    return [
        'compatible' => $compatible,
        'replaySimVersion' => $ver,
        'currentSimVersion' => $cur,
        'badge' => $compatible ? ('SIM v' . $ver) : ('SIM v' . $ver . ' ⚠'),
        'warning' => $compatible ? '' : ('SIM v' . $ver . ' ≠ v' . $cur . ' — DESYNC POSSIBLE'),
    ];
}

function ib_aggregate_dashboard(array $sessions): array {
    $mobileCount = 0;
    $tabletCount = 0;
    $desktopCount = 0;
    $playSessions = 0;
    $totalPlaySec = 0.0;
    $errSessions = 0;
    $fpsVals = [];
    $low1Vals = [];
    $bootVals = [];
    $hwGroups = [];
    $versionGroups = [];

    foreach ($sessions as $s) {
        $dt = (string) ($s['device_type'] ?? '');
        if ($dt === 'desktop') {
            $desktopCount++;
        } elseif ($dt === 'tablet') {
            $tabletCount++;
        } elseif ($dt === 'mobile') {
            $mobileCount++;
        }
        $pSec = (float) ($s['playing_sec'] ?? 0);
        $totalPlaySec += $pSec;
        if ((int) ($s['runs_started'] ?? 0) > 0 || $pSec > 0) {
            $playSessions++;
        }
        if ((int) ($s['js_errors'] ?? 0) > 0 || (int) ($s['webgl_context_lost'] ?? 0) > 0) {
            $errSessions++;
        }
        if ((int) ($s['frames'] ?? 0) >= 20 && (float) ($s['fps_avg'] ?? 0) > 0) {
            $fpsVals[] = (float) $s['fps_avg'];
            $low1Vals[] = (float) $s['fps_low1'];
        }
        if ($s['boot_menu_ms'] !== null && (float) $s['boot_menu_ms'] > 0) {
            $bootVals[] = (float) $s['boot_menu_ms'];
        }

        $gpu = ($s['gpu_renderer'] ?? '') !== '' ? (string) $s['gpu_renderer'] : 'Unknown GPU';
        $model = ($s['device_model'] ?? '') !== ''
            ? (string) $s['device_model']
            : trim(((string) ($s['platform'] ?? '')) . ' ' . ((string) ($s['device_type'] ?? '')));
        $preset = (string) ($s['preset_current'] ?? '');
        $key = $gpu . '||' . $model . '||' . $preset;

        if (!isset($hwGroups[$key])) {
            $hwGroups[$key] = [
                'gpu' => $gpu,
                'model' => $model,
                'preset' => $preset,
                'count' => 0,
                'fps_sum' => 0.0,
                'fps_n' => 0,
                'low1_sum' => 0.0,
                'spikes' => 0,
                'boot_sum' => 0.0,
                'boot_n' => 0,
                'res_min' => 200,
                'aud_drop' => 0,
                'play_sec' => 0.0,
            ];
        }
        $g =& $hwGroups[$key];
        $g['count']++;
        $g['play_sec'] += $pSec;
        $g['spikes'] += (int) ($s['spikes_50ms'] ?? 0);
        $g['aud_drop'] += (int) ($s['audio_dropped_voices'] ?? 0);
        $g['res_min'] = min($g['res_min'], (int) ($s['res_scale_min'] ?? 100));
        if ((int) ($s['frames'] ?? 0) >= 20 && (float) ($s['fps_avg'] ?? 0) > 0) {
            $g['fps_sum'] += (float) $s['fps_avg'];
            $g['low1_sum'] += (float) $s['fps_low1'];
            $g['fps_n']++;
        }
        if ($s['boot_menu_ms'] !== null && (float) $s['boot_menu_ms'] > 0) {
            $g['boot_sum'] += (float) $s['boot_menu_ms'];
            $g['boot_n']++;
        }
        unset($g);

        $appVer = (string) ($s['app_version'] ?? '');
        $gitSha = (string) ($s['git_sha'] ?? '');
        $relId = (string) ($s['release_id'] ?? '');
        if ($appVer !== '' || $gitSha !== '') {
            $vKey = $appVer . '||' . $gitSha;
            if (!isset($versionGroups[$vKey])) {
                $versionGroups[$vKey] = [
                    'version' => $appVer ?: 'unknown',
                    'sha' => $gitSha,
                    'release_id' => $relId,
                    'count' => 0,
                    'fps_sum' => 0.0,
                    'fps_n' => 0,
                    'low1_sum' => 0.0,
                    'err_count' => 0,
                    'play_sec' => 0.0,
                ];
            }
            $vg =& $versionGroups[$vKey];
            $vg['count']++;
            $vg['play_sec'] += $pSec;
            if ($vg['release_id'] === '' && $relId !== '') {
                $vg['release_id'] = $relId;
            }
            if ((int) ($s['js_errors'] ?? 0) > 0 || (int) ($s['webgl_context_lost'] ?? 0) > 0) {
                $vg['err_count']++;
            }
            if ((int) ($s['frames'] ?? 0) >= 20 && (float) ($s['fps_avg'] ?? 0) > 0) {
                $vg['fps_sum'] += (float) $s['fps_avg'];
                $vg['low1_sum'] += (float) $s['fps_low1'];
                $vg['fps_n']++;
            }
            unset($vg);
        }
    }

    usort($hwGroups, fn($a, $b) => $b['count'] <=> $a['count']);
    usort($versionGroups, function ($a, $b) {
        $cmp = version_compare($b['version'], $a['version']);
        return $cmp !== 0 ? $cmp : ($b['count'] <=> $a['count']);
    });

    return [
        'kpis' => [
            'totalSessions' => count($sessions),
            'playSessions' => $playSessions,
            'mobileCount' => $mobileCount,
            'tabletCount' => $tabletCount,
            'desktopCount' => $desktopCount,
            'medFps' => ib_median($fpsVals),
            'medLow1' => ib_median($low1Vals),
            'medBoot' => ib_median($bootVals),
            'totalPlaySec' => $totalPlaySec,
            'errSessions' => $errSessions,
        ],
        'hwGroups' => $hwGroups,
        'versionGroups' => $versionGroups,
    ];
}

function ib_export_sessions_json(array $sessions, ?int $totalMatching = null): void {
    header('Content-Type: application/json; charset=utf-8');
    $count = count($sessions);
    $total = $totalMatching ?? $count;
    $truncated = $total > $count;
    if ($truncated) {
        header('X-Export-Truncated: true');
    }
    $flags = JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT;
    $out = fopen('php://output', 'w');
    if ($out !== false) {
        fwrite($out, (string) json_encode([
            'count' => $count,
            'total' => $total,
            'truncated' => $truncated,
            'sessions' => $sessions,
        ], $flags));
        fclose($out);
    }
}

function ib_export_sessions_csv(array $sessions, ?int $totalMatching = null): void {
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="iron-bastion-telemetry.csv"');
    if ($totalMatching !== null && $totalMatching > count($sessions)) {
        header('X-Export-Truncated: true');
    }
    $out = fopen('php://output', 'w');
    if ($out === false) {
        return;
    }
    $cols = [
        'last_seen_at', 'session_id', 'ref', 'app_version', 'git_sha', 'release_id',
        'device_type', 'platform', 'platform_version', 'device_model',
        'cpu_arch', 'browser', 'browser_version', 'gpu_renderer', 'gl_max_samples', 'gl_aniso_max',
        'net_type', 'net_rtt_ms', 'battery_pct', 'battery_charging', 'js_heap_mb',
        'gpu_profile_id', 'gpu_profile_arch', 'gpu_profile_source', 'has_multisampled_rtt',
        'preset_init', 'preset_current', 'effective_msaa', 'fxaa', 'specular_aa', 'bloom_mode', 'aniso_active',
        'gi_mode', 'water_refl_mode', 'viewport_w', 'viewport_h', 'dpr', 'fbo_w', 'fbo_h',
        'boot_menu_ms', 'boot_wave2_ms', 'perf_scope', 'frames', 'fps_avg', 'fps_median', 'fps_low1',
        'spikes_50ms', 'cpu_sim_avg_ms', 'gpu_avg_ms', 'res_scale_min', 'res_scale_drops',
        'playing_sec', 'runs_started', 'max_level', 'best_score', 'last_outcome', 'inputs_csv',
        'audio_dropped_voices', 'js_errors', 'webgl_context_lost', 'last_error',
    ];
    fputcsv($out, $cols, ',', '"', '');
    foreach ($sessions as $s) {
        fputcsv($out, array_map(fn($c) => ib_csv_cell($s[$c] ?? ''), $cols), ',', '"', '');
    }
    fclose($out);
}
