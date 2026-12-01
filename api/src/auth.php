<?php
declare(strict_types=1);

/**
 * Fail-closed token authentication, revocable server-side dashboard sessions,
 * per-session CSRF tokens, and strict same-origin verification.
 */

const IB_DASH_COOKIE = 'ib_dash_auth';
const IB_DASH_TOKEN_MIN_LEN = 32;
const IB_DASH_SESSION_TTL_SEC = 86400 * 14;

function ib_load_dashboard_token(?string $dataDir = null): ?string {
    $envTok = getenv('IB_DASHBOARD_TOKEN');
    if (is_string($envTok) && strlen(trim($envTok)) >= IB_DASH_TOKEN_MIN_LEN) {
        return trim($envTok);
    }
    $dir = $dataDir ?? ib_resolve_data_dir();
    $path = $dir . '/dashboard.token';
    if (!is_file($path) || !is_readable($path)) {
        return null;
    }
    $tok = trim((string) file_get_contents($path));
    return strlen($tok) >= IB_DASH_TOKEN_MIN_LEN ? $tok : null;
}

function ib_is_local_host(?string $host = null): bool {
    $h = strtolower($host ?? (string) ($_SERVER['HTTP_HOST'] ?? ''));
    return (bool) preg_match('/^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/', $h);
}

function ib_is_https_request(): bool {
    if (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off') {
        return true;
    }
    if (strtolower((string) ($_SERVER['REQUEST_SCHEME'] ?? '')) === 'https') {
        return true;
    }
    if ((string) ($_SERVER['SERVER_PORT'] ?? '') === '443') {
        return true;
    }
    $trustProxy = getenv('IB_TRUST_PROXY_HEADERS') === '1';
    if ($trustProxy && strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https') {
        return true;
    }
    return false;
}

function ib_set_dashboard_cookie(string $value, int $ttlSeconds): void {
    $scriptPath = ib_safe_script_path('/api/dashboard.php');
    $cookiePath = rtrim(dirname($scriptPath), '/') ?: '/';
    $secure = ib_is_https_request() || !ib_is_local_host();
    setcookie(IB_DASH_COOKIE, $value, [
        'expires' => time() + $ttlSeconds,
        'path' => $cookiePath,
        'secure' => $secure,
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

/**
 * Creates a revocable, server-side expiring dashboard session with a dedicated CSRF token.
 */
function ib_create_dashboard_session(PDO $pdo, int $ttlSeconds = IB_DASH_SESSION_TTL_SEC): array {
    $now = time();
    $rawId = bin2hex(random_bytes(32));
    $idHash = hash('sha256', $rawId);
    $csrf = bin2hex(random_bytes(24));
    $expiresAt = $now + max(300, $ttlSeconds);

    $pdo->prepare('DELETE FROM dash_sessions WHERE expires_at <= ?')->execute([$now]);
    $pdo->prepare(
        'INSERT INTO dash_sessions (id_hash, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?)'
    )->execute([$idHash, $csrf, $now, $expiresAt]);

    // Bound total active sessions to avoid unbounded table growth
    $pdo->exec(
        'DELETE FROM dash_sessions WHERE id_hash NOT IN (
            SELECT id_hash FROM dash_sessions ORDER BY created_at DESC LIMIT 64
        )'
    );

    return ['rawId' => $rawId, 'idHash' => $idHash, 'csrf' => $csrf, 'expiresAt' => $expiresAt];
}

function ib_revoke_dashboard_session(PDO $pdo, ?string $sessionHash): void {
    if ($sessionHash === null || $sessionHash === '') {
        return;
    }
    $pdo->prepare('DELETE FROM dash_sessions WHERE id_hash = ?')->execute([$sessionHash]);
}

/**
 * Authenticates via Authorization Bearer token OR revocable `ib_dash_auth` session cookie.
 * Reports `attempted=true` when credentials were presented but invalid (for brute-force throttling).
 */
function ib_authenticate_dashboard(PDO $pdo, string $token): array {
    $attempted = false;
    $authHdr = ib_read_authorization_header();
    if ($authHdr !== '') {
        $attempted = true;
        if (stripos($authHdr, 'Bearer ') === 0) {
            $bearer = trim(substr($authHdr, 7));
            if ($bearer !== '' && hash_equals($token, $bearer)) {
                return [
                    'authed' => true,
                    'method' => 'bearer',
                    'attempted' => true,
                    'csrf' => hash_hmac('sha256', 'ib-dash-bearer-csrf-v1', $token),
                    'sessionHash' => null,
                ];
            }
        }
    }

    $cookieVal = (string) ($_COOKIE[IB_DASH_COOKIE] ?? '');
    if ($cookieVal !== '') {
        $attempted = true;
        if (preg_match('/^[a-f0-9]{64}$/', $cookieVal)) {
            $idHash = hash('sha256', $cookieVal);
            $stmt = $pdo->prepare('SELECT csrf_token, expires_at FROM dash_sessions WHERE id_hash = ? LIMIT 1');
            $stmt->execute([$idHash]);
            $row = $stmt->fetch();
            if ($row && (int) $row['expires_at'] > time()) {
                return [
                    'authed' => true,
                    'method' => 'cookie',
                    'attempted' => true,
                    'csrf' => (string) $row['csrf_token'],
                    'sessionHash' => $idHash,
                ];
            }
        }
    }

    return [
        'authed' => false,
        'method' => 'none',
        'attempted' => $attempted,
        'csrf' => '',
        'sessionHash' => null,
    ];
}

function ib_normalize_origin(string $url): ?string {
    $parts = parse_url(trim($url));
    if (!is_array($parts)) {
        return null;
    }
    $scheme = strtolower((string) ($parts['scheme'] ?? ''));
    $host = strtolower((string) ($parts['host'] ?? ''));
    if (($scheme !== 'http' && $scheme !== 'https') || $host === '') {
        return null;
    }
    $port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'https' ? 443 : 80);
    if ($port <= 0 || $port > 65535) {
        return null;
    }
    return $scheme . '://' . $host . ':' . $port;
}

function ib_expected_request_origin(): ?string {
    $rawHost = strtolower(trim((string) ($_SERVER['HTTP_HOST'] ?? '')));
    if ($rawHost === '' || !preg_match('/^[a-z0-9.-]+(?::[0-9]{1,5})?$/', $rawHost)) {
        return null;
    }
    $scheme = ib_is_https_request() ? 'https' : 'http';
    return ib_normalize_origin($scheme . '://' . $rawHost);
}

/**
 * Strict fail-closed same-origin verification for public telemetry POST ingestion.
 * Requires exact scheme + host + port match via `Origin` (or `Sec-Fetch-Site: same-origin`
 * with optional matching `Referer`). Rejects missing/mismatched origins.
 */
function ib_is_same_origin_request(): bool {
    $expected = ib_expected_request_origin();
    if ($expected === null) {
        return false;
    }

    $allowed = [$expected => true];
    $extraEnv = getenv('IB_TELEMETRY_ALLOWED_ORIGINS');
    if (is_string($extraEnv) && trim($extraEnv) !== '') {
        foreach (explode(',', $extraEnv) as $entry) {
            $norm = ib_normalize_origin($entry);
            if ($norm !== null) {
                $allowed[$norm] = true;
            }
        }
    }

    $origin = trim((string) ($_SERVER['HTTP_ORIGIN'] ?? ''));
    if ($origin !== '') {
        $normOrigin = ib_normalize_origin($origin);
        return $normOrigin !== null && isset($allowed[$normOrigin]);
    }

    $secFetchSite = strtolower(trim((string) ($_SERVER['HTTP_SEC_FETCH_SITE'] ?? '')));
    if ($secFetchSite === 'same-origin') {
        $referer = trim((string) ($_SERVER['HTTP_REFERER'] ?? ''));
        if ($referer === '') {
            return true;
        }
        $normRef = ib_normalize_origin($referer);
        return $normRef !== null && isset($allowed[$normRef]);
    }

    return false;
}
