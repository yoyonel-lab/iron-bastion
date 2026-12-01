<?php
declare(strict_types=1);

/**
 * Shared runtime hardening bootstrap for Iron Bastion PHP endpoints.
 * Ensures zero error leakage to HTTP responses, clean JSON float serialization,
 * safe script-path derivation, and static asset cache-busting helpers.
 */

@ini_set('display_errors', '0');
@ini_set('display_startup_errors', '0');
@ini_set('html_errors', '0');
@ini_set('serialize_precision', '-1');

function ib_log_error(string $scope, Throwable $e): void {
    $msg = preg_replace('/[\r\n\t]+/', ' ', $e->getMessage()) ?? '';
    $msg = substr(trim($msg), 0, 240);
    error_log('[iron-bastion:' . $scope . '] ' . get_class($e) . ': ' . $msg);
}

/**
 * Returns a safe, local-only script path derived from SCRIPT_NAME (never REQUEST_URI),
 * preventing protocol-relative or host-injected open redirects.
 */
function ib_safe_script_path(string $fallback = 'dashboard.php'): string {
    $script = (string) ($_SERVER['SCRIPT_NAME'] ?? '');
    if ($script !== '' && preg_match('#^/[a-zA-Z0-9/_.-]+\.php$#', $script) && strpos($script, '//') === false) {
        return $script;
    }
    return $fallback;
}

/**
 * Appends a deterministic content/mtime cache-busting query string to a relative dashboard asset URL.
 */
function ib_asset_url(string $href, string $apiRootDir): string {
    $resolved = realpath($apiRootDir . '/' . $href);
    if ($resolved !== false && is_file($resolved)) {
        $mtime = @filemtime($resolved);
        $size = @filesize($resolved);
        if ($mtime !== false && $size !== false) {
            return $href . '?v=' . substr(hash('sha256', $mtime . ':' . $size), 0, 8);
        }
    }
    return $href;
}
