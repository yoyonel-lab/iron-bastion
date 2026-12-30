<?php
declare(strict_types=1);
require_once __DIR__ . '/replay_validator.php';

function ib_h($v): string {
    return htmlspecialchars((string) $v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/** Neutralizes spreadsheet formula injection including leading whitespace/control chars. */
function ib_csv_cell($v): string {
    $s = (string) $v;
    return ($s !== '' && preg_match('/^[\s\x00-\x1F]*[=+\-@\t\r]/', $s)) ? ("'" . $s) : $s;
}

function ib_median(array $arr): float {
    $n = count($arr);
    if ($n === 0) return 0.0;
    sort($arr);
    $mid = intdiv($n, 2);
    return ($n % 2 === 1) ? $arr[$mid] : (($arr[$mid - 1] + $arr[$mid]) / 2.0);
}

function ib_format_bytes(int $bytes): string {
    $b = max(0, $bytes);
    if ($b >= 1048576) return number_format($b / 1048576.0, 2) . ' MB';
    if ($b >= 1024) return number_format($b / 1024.0, 1) . ' KB';
    return $b . ' B';
}

function ib_format_duration_ms(int $ms): string {
    $sec = max(0.0, $ms / 1000.0);
    $mins = (int) floor($sec / 60.0);
    return sprintf('%02d:%04.1f', $mins, $sec - ($mins * 60.0));
}

function ib_replay_sector_label(int $sectorId): string {
    return match ($sectorId) {
        1 => 'S1 · Orbital',
        2 => 'S2 · Canyon',
        3 => 'S3 · Amazon',
        default => 'S' . max(1, $sectorId),
    };
}

/** Mirrors JS `checkSimVersionCompat()` (src/core/replayFormat.js) for Admin Dashboard badges. */
function ib_replay_sim_compat(int $simVersion, int $currentSimVersion = IB_REPLAY_CURRENT_SIM_VERSION): array {
    $cur = $currentSimVersion > 0 ? $currentSimVersion : 1;
    $ver = $simVersion > 0 ? $simVersion : 1;
    $ok = $ver === $cur;
    return [
        'compatible' => $ok,
        'replaySimVersion' => $ver,
        'currentSimVersion' => $cur,
        'badge' => $ok ? ('SIM v' . $ver) : ('SIM v' . $ver . ' ⚠'),
        'warning' => $ok ? '' : ('SIM v' . $ver . ' ≠ v' . $cur . ' — DESYNC POSSIBLE'),
    ];
}

function ib_export_sessions_json(array $sessions, ?int $totalMatching = null): void {
    header('Content-Type: application/json; charset=utf-8');
    $count = count($sessions);
    $total = $totalMatching ?? $count;
    $truncated = $total > $count;
    if ($truncated) header('X-Export-Truncated: true');
    $flags = JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT;
    if (($out = fopen('php://output', 'w')) !== false) {
        fwrite($out, (string) json_encode(['count' => $count, 'total' => $total, 'truncated' => $truncated, 'sessions' => $sessions], $flags));
        fclose($out);
    }
}

function ib_export_sessions_csv(array $sessions, ?int $totalMatching = null): void {
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="iron-bastion-telemetry.csv"');
    if ($totalMatching !== null && $totalMatching > count($sessions)) header('X-Export-Truncated: true');
    if (($out = fopen('php://output', 'w')) === false) return;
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
    foreach ($sessions as $s) fputcsv($out, array_map(static fn($c) => ib_csv_cell($s[$c] ?? ''), $cols), ',', '"', '');
    fclose($out);
}
