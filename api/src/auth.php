<?php
declare(strict_types=1);

/**
 * Fail-closed token authentication, HMAC cookie management, and CSRF helpers for dashboard.php.
 */

const IB_DASH_COOKIE = 'ib_dash_auth';

function ib_load_dashboard_token(?string $dataDir = null): ?string {
    $envTok = getenv('IB_DASHBOARD_TOKEN');
    if (is_string($envTok) && strlen(trim($envTok)) >= 16) {
        return trim($envTok);
    }
    $dir = $dataDir ?? ib_resolve_data_dir();
    $path = $dir . '/dashboard.token';
    if (!is_file($path) || !is_readable($path)) {
        return null;
    }
    $tok = trim((string) file_get_contents($path));
    return strlen($tok) >= 16 ? $tok : null;
}

function ib_dashboard_cookie_value(string $token): string {
    return hash_hmac('sha256', 'ib-dash-v1', $token);
}

function ib_dashboard_csrf_token(string $token): string {
    return hash_hmac('sha256', 'ib-dash-csrf-v1', $token);
}

function ib_is_https_request(): bool {
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
}

function ib_set_dashboard_cookie(string $value, int $ttlSeconds): void {
    setcookie(IB_DASH_COOKIE, $value, [
        'expires' => time() + $ttlSeconds,
        'path' => dirname((string) ($_SERVER['SCRIPT_NAME'] ?? '/')),
        'secure' => ib_is_https_request(),
        'httponly' => true,
        'samesite' => 'Strict',
    ]);
}

function ib_read_authorization_header(): string {
    $hdr = (string) ($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
    if ($hdr !== '') {
        return $hdr;
    }
    if (function_exists('getallheaders')) {
        foreach (getallheaders() as $k => $v) {
            if (strcasecmp((string) $k, 'Authorization') === 0) {
                return (string) $v;
            }
        }
    }
    return '';
}

function ib_is_dashboard_authed(string $token): bool {
    $authHdr = ib_read_authorization_header();
    if (stripos($authHdr, 'Bearer ') === 0) {
        $bearer = trim(substr($authHdr, 7));
        if (hash_equals($token, $bearer)) {
            return true;
        }
    }
    $cookieVal = (string) ($_COOKIE[IB_DASH_COOKIE] ?? '');
    return $cookieVal !== '' && hash_equals(ib_dashboard_cookie_value($token), $cookieVal);
}

function ib_is_same_origin_request(): bool {
    $origin = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
    $host = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ''));
    if ($origin === '' || $host === '') {
        return true;
    }
    $originHost = strtolower((string) (parse_url($origin, PHP_URL_HOST) ?? ''));
    $originPort = parse_url($origin, PHP_URL_PORT);
    $originAuthority = $originPort ? ($originHost . ':' . $originPort) : $originHost;
    return $originHost === $host || $originAuthority === $host;
}
