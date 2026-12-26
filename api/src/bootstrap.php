<?php
declare(strict_types=1);

@ini_set('display_errors', '0');
@ini_set('display_startup_errors', '0');
@ini_set('html_errors', '0');
@ini_set('serialize_precision', '-1');

function ib_log_error(string $scope, Throwable $e): void {
    $msg = substr(trim(preg_replace('/[\r\n\t]+/', ' ', $e->getMessage()) ?? ''), 0, 240);
    error_log('[iron-bastion:' . $scope . '] ' . get_class($e) . ': ' . $msg);
}

function ib_safe_script_path(string $fallback = 'dashboard.php'): string {
    $s = (string) ($_SERVER['SCRIPT_NAME'] ?? '');
    return ($s !== '' && preg_match('#^/[a-zA-Z0-9/_.-]+\.php$#', $s) && !str_contains($s, '//')) ? $s : $fallback;
}

function ib_asset_url(string $href, string $apiRootDir): string {
    $p = realpath($apiRootDir . '/' . $href);
    if ($p !== false && is_file($p) && ($m = @filemtime($p)) !== false && ($sz = @filesize($p)) !== false) {
        return $href . '?v=' . substr(hash('sha256', $m . ':' . $sz), 0, 8);
    }
    return $href;
}

function ib_send_security_headers(bool $htmlCsp = false): void {
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('X-Robots-Tag: noindex, nofollow');
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: no-referrer');
    if ($htmlCsp) {
        header('X-Frame-Options: DENY');
        header("Content-Security-Policy: default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    }
}

function ib_read_header(string $serverKey, string $headerName, ?string $fallbackKey = null): string {
    $val = (string) ($_SERVER[$serverKey] ?? ($fallbackKey !== null ? ($_SERVER[$fallbackKey] ?? '') : ''));
    if ($val !== '' || !function_exists('getallheaders')) return $val;
    foreach (getallheaders() as $k => $v) {
        if (strcasecmp((string) $k, $headerName) === 0) return (string) $v;
    }
    return '';
}

function ib_mkdir_private(string $dir, string $errMsg): string {
    if (is_dir($dir)) return $dir;
    $prev = umask(0077);
    try {
        if (!@mkdir($dir, 0700, true) && !is_dir($dir)) throw new RuntimeException($errMsg);
    } finally {
        umask($prev);
    }
    return $dir;
}

/** Runs `$fn` inside an atomic SQLite `BEGIN IMMEDIATE` transaction relying on native C `busy_timeout` with guaranteed rollback on error. */
function ib_tx(PDO $pdo, callable $fn) {
    $configuredBusyTimeout = false;
    while (true) {
        $open = false;
        try {
            $pdo->exec('BEGIN IMMEDIATE');
            $open = true;
            $res = $fn();
            $pdo->exec('COMMIT');
            $open = false;
            return $res;
        } catch (Throwable $e) {
            if ($open) {
                try { $pdo->exec('ROLLBACK'); } catch (Throwable $_) {}
            }
            $msg = strtolower($e->getMessage());
            if (!$configuredBusyTimeout && $e instanceof PDOException && (str_contains($msg, 'locked') || str_contains($msg, 'busy'))) {
                $configuredBusyTimeout = true;
                $currentTimeout = 0;
                try {
                    $currentTimeout = (int) $pdo->query('PRAGMA busy_timeout')->fetchColumn();
                } catch (Throwable $_) {}
                if ($currentTimeout < 5000) {
                    $pdo->exec('PRAGMA busy_timeout = 5000;');
                    continue;
                }
            }
            throw $e;
        }
    }
}
