<?php
declare(strict_types=1);

require_once __DIR__ . '/bootstrap.php';
require_once __DIR__ . '/migrator.php';

/**
 * Resolves persistent telemetry storage directory outside web root (fails closed, never `/tmp`).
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
            if (in_array(basename($cursor), ['public_html', 'iron-bastion-releases'], true)) {
                $foundParent = dirname($cursor);
                break;
            }
            $next = dirname($cursor);
            if ($next === $cursor) break;
            $cursor = $next;
        }
        if ($foundParent === null) {
            throw new RuntimeException('Cannot resolve telemetry data dir: set IB_TELEMETRY_DATA_DIR or deploy under public_html / iron-bastion-releases');
        }
        $dir = rtrim($foundParent, '/') . '/iron-bastion-data';
    }
    if (!is_dir($dir)) {
        $prev = umask(0077);
        try {
            if (!@mkdir($dir, 0700, true) && !is_dir($dir)) throw new RuntimeException('Unable to create telemetry data directory');
        } finally {
            umask($prev);
        }
    }
    return $dir;
}

function ib_db_total_bytes(string $dbPath): int {
    $total = 0;
    foreach (['', '-wal', '-shm'] as $suffix) {
        $f = $dbPath . $suffix;
        clearstatcache(true, $f);
        if (is_file($f)) $total += (int) (filesize($f) ?: 0);
    }
    return $total;
}

function ib_ensure_incremental_vacuum(PDO $pdo): bool {
    if ((int) $pdo->query('PRAGMA auto_vacuum')->fetchColumn() === 2) return false;
    $pdo->exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
    return true;
}

function ib_open_raw_db(?string $dataDir = null): PDO {
    $dbPath = ($dataDir ?? ib_resolve_data_dir()) . '/telemetry.sqlite';
    $isNew = !file_exists($dbPath);
    $prev = umask(0077);
    try {
        $pdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_TIMEOUT => 5,
        ]);
        $pdo->exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
        if ($isNew) {
            @chmod($dbPath, 0600);
            $pdo->exec('PRAGMA auto_vacuum = INCREMENTAL;');
        }
        if ($isNew || strtolower((string) $pdo->query('PRAGMA journal_mode')->fetchColumn()) !== 'wal') {
            $pdo->exec('PRAGMA journal_mode = WAL;');
        }
        foreach (['', '-wal', '-shm'] as $s) {
            if (is_file($dbPath . $s)) @chmod($dbPath . $s, 0600);
        }
    } finally {
        umask($prev);
    }
    return $pdo;
}

function ib_open_db(?string $dataDir = null): PDO {
    $pdo = ib_open_raw_db($dataDir);
    ib_ensure_migrated($pdo);
    return $pdo;
}
