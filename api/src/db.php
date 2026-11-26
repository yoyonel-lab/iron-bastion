<?php
declare(strict_types=1);

@ini_set('serialize_precision', '-1');

require_once __DIR__ . '/migrator.php';

/**
 * Resolves persistent telemetry storage directory outside web root (`public_html`).
 * Supports explicit override via `IB_TELEMETRY_DATA_DIR` (used by Docker/local tests).
 */
function ib_resolve_data_dir(): string {
    $envDir = getenv('IB_TELEMETRY_DATA_DIR');
    if (is_string($envDir) && $envDir !== '') {
        $dir = rtrim($envDir, '/');
    } else {
        $cursor = realpath(__DIR__) ?: __DIR__;
        $foundParent = null;
        for ($i = 0; $i < 8; $i++) {
            if (basename($cursor) === 'public_html') {
                $foundParent = dirname($cursor);
                break;
            }
            $next = dirname($cursor);
            if ($next === $cursor) {
                break;
            }
            $cursor = $next;
        }
        $base = $foundParent ?? sys_get_temp_dir();
        $dir = rtrim($base, '/') . '/iron-bastion-data';
    }

    if (!is_dir($dir)) {
        @mkdir($dir, 0700, true);
    }
    return $dir;
}

/** Opens SQLite PDO connection in WAL mode without running pending migrations (for CLI status/backup). */
function ib_open_raw_db(?string $dataDir = null): PDO {
    $dir = $dataDir ?? ib_resolve_data_dir();
    $dbPath = $dir . '/telemetry.sqlite';
    $isNew = !file_exists($dbPath);

    $pdo = new PDO('sqlite:' . $dbPath, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    if ($isNew) {
        @chmod($dbPath, 0600);
    }

    $pdo->exec('PRAGMA busy_timeout = 3000;');
    $pdo->exec('PRAGMA journal_mode = WAL;');
    $pdo->exec('PRAGMA synchronous = NORMAL;');
    return $pdo;
}

/** Opens SQLite PDO connection and ensures all versioned migrations are applied. */
function ib_open_db(?string $dataDir = null): PDO {
    $pdo = ib_open_raw_db($dataDir);
    ib_ensure_migrated($pdo);
    return $pdo;
}
