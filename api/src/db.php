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

const IB_SCHEMA_VERSION = 2;

function ib_migrate_schema(PDO $pdo): void {
    $ver = (int) $pdo->query('PRAGMA user_version')->fetchColumn();
    if ($ver >= IB_SCHEMA_VERSION) {
        return;
    }
    $existing = [];
    foreach ($pdo->query('PRAGMA table_info(sessions)')->fetchAll() as $col) {
        $existing[(string) $col['name']] = true;
    }
    $additions = [
        'browser_version'  => "TEXT NOT NULL DEFAULT ''",
        'cpu_arch'         => "TEXT NOT NULL DEFAULT ''",
        'gl_max_samples'   => 'INTEGER NOT NULL DEFAULT 0',
        'gl_aniso_max'     => 'INTEGER NOT NULL DEFAULT 0',
        'gl_float_rt'      => 'INTEGER NOT NULL DEFAULT 0',
        'net_type'         => "TEXT NOT NULL DEFAULT ''",
        'net_rtt_ms'       => 'INTEGER',
        'battery_pct'      => 'INTEGER',
        'battery_charging' => 'INTEGER',
        'js_heap_mb'       => 'REAL',
    ];
    foreach ($additions as $name => $ddlType) {
        if (!isset($existing[$name])) {
            $pdo->exec('ALTER TABLE sessions ADD COLUMN ' . $name . ' ' . $ddlType);
        }
    }
    $pdo->exec('PRAGMA user_version = ' . IB_SCHEMA_VERSION);
}

/**
 * Opens SQLite PDO connection in WAL mode, bootstraps `api/schema.sql`, and applies idempotent migrations.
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
        $pdo->exec('PRAGMA user_version = ' . IB_SCHEMA_VERSION);
    } else {
        ib_migrate_schema($pdo);
    }

    return $pdo;
}
