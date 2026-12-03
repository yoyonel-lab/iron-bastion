<?php
declare(strict_types=1);

require_once __DIR__ . '/bootstrap.php';
require_once __DIR__ . '/migrator.php';

/**
 * Resolves persistent telemetry storage directory outside web root (`public_html` or `iron-bastion-releases`).
 * Supports explicit override via `IB_TELEMETRY_DATA_DIR` (used by Docker/local tests).
 * Fails closed (throws RuntimeException) instead of falling back to shared `/tmp`.
 *
 * @psalm-taint-escape file
 * @psalm-taint-escape ssrf
 * @psalm-taint-escape url_component
 * @psalm-taint-escape url_path
 */
function ib_resolve_data_dir(): string {
    $envDir = getenv('IB_TELEMETRY_DATA_DIR');
    if (is_string($envDir) && trim($envDir) !== '') {
        $dir = rtrim(trim($envDir), '/');
    } else {
        $cursor = realpath(__DIR__) ?: __DIR__;
        $foundParent = null;
        for ($i = 0; $i < 8; $i++) {
            $base = basename($cursor);
            if ($base === 'public_html' || $base === 'iron-bastion-releases') {
                $foundParent = dirname($cursor);
                break;
            }
            $next = dirname($cursor);
            if ($next === $cursor) {
                break;
            }
            $cursor = $next;
        }
        if ($foundParent === null) {
            throw new RuntimeException('Cannot resolve telemetry data dir: set IB_TELEMETRY_DATA_DIR or deploy under public_html / iron-bastion-releases');
        }
        $dir = rtrim($foundParent, '/') . '/iron-bastion-data';
    }

    if (!is_dir($dir)) {
        $prevUmask = umask(0077);
        try {
            if (!@mkdir($dir, 0700, true) && !is_dir($dir)) {
                throw new RuntimeException('Unable to create telemetry data directory');
            }
        } finally {
            umask($prevUmask);
        }
    }
    return $dir;
}

/** Returns total bytes occupied by SQLite database plus active WAL/SHM siblings. */
function ib_db_total_bytes(string $dbPath): int {
    clearstatcache(true, $dbPath);
    $total = is_file($dbPath) ? (int) (filesize($dbPath) ?: 0) : 0;
    foreach (['-wal', '-shm'] as $suffix) {
        $sib = $dbPath . $suffix;
        clearstatcache(true, $sib);
        if (is_file($sib)) {
            $total += (int) (filesize($sib) ?: 0);
        }
    }
    return $total;
}

/**
 * Enables INCREMENTAL auto-vacuum on legacy databases (auto_vacuum = 0) so deleted rows
 * can reclaim disk pages via `PRAGMA incremental_vacuum`. Must run outside transactions.
 */
function ib_ensure_incremental_vacuum(PDO $pdo): bool {
    $mode = (int) $pdo->query('PRAGMA auto_vacuum')->fetchColumn();
    if ($mode === 2) {
        return false;
    }
    $pdo->exec('PRAGMA auto_vacuum = INCREMENTAL;');
    $pdo->exec('VACUUM;');
    $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE);');
    return true;
}

/** Opens SQLite PDO connection in WAL mode without running pending migrations (for CLI status/backup). */
function ib_open_raw_db(?string $dataDir = null): PDO {
    $dir = $dataDir ?? ib_resolve_data_dir();
    $dbPath = $dir . '/telemetry.sqlite';
    $isNew = !file_exists($dbPath);

    $prevUmask = umask(0077);
    try {
        $pdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        if ($isNew) {
            @chmod($dbPath, 0600);
            $pdo->exec('PRAGMA auto_vacuum = INCREMENTAL;');
        }
        $pdo->exec('PRAGMA busy_timeout = 3000;');
        $pdo->exec('PRAGMA journal_mode = WAL;');
        $pdo->exec('PRAGMA synchronous = NORMAL;');
        foreach (['', '-wal', '-shm'] as $suffix) {
            $f = $dbPath . $suffix;
            if (is_file($f)) {
                @chmod($f, 0600);
            }
        }
    } finally {
        umask($prevUmask);
    }

    return $pdo;
}

/** Opens SQLite PDO connection and ensures all versioned migrations are applied. */
function ib_open_db(?string $dataDir = null): PDO {
    $pdo = ib_open_raw_db($dataDir);
    ib_ensure_migrated($pdo);
    return $pdo;
}
