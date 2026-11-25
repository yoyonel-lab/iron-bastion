<?php
declare(strict_types=1);

@ini_set('serialize_precision', '-1');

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

function ib_schema_initialized(PDO $pdo): bool {
    $stmt = $pdo->query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions' LIMIT 1");
    return $stmt !== false && $stmt->fetchColumn() !== false;
}

/**
 * Opens SQLite PDO connection in WAL mode and bootstraps `api/schema.sql` once if needed.
 */
function ib_open_db(?string $dataDir = null): PDO {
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
    if ($isNew || !ib_schema_initialized($pdo)) {
        $pdo->exec('PRAGMA journal_mode = WAL;');
        $pdo->exec('PRAGMA synchronous = NORMAL;');
        $schemaPath = dirname(__DIR__) . '/schema.sql';
        $ddl = file_get_contents($schemaPath);
        if (!is_string($ddl) || $ddl === '') {
            throw new RuntimeException('Missing telemetry schema.sql');
        }
        $pdo->exec($ddl);
    }

    return $pdo;
}
