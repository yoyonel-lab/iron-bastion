<?php
declare(strict_types=1);

/**
 * Forward-only versioned SQLite migration engine (zero external deps, SQLite 3.26+ compatible).
 * Discovers `api/migrations/NNN_*.sql`, tracks applied versions in `schema_migrations`,
 * executes each pending migration inside an atomic transaction, and caches the latest version
 * in `PRAGMA user_version` for O(1) fast-path checks on hot HTTP requests.
 */

const IB_LATEST_SCHEMA_VERSION = 3;

function ib_migrations_dir(): string {
    return dirname(__DIR__) . '/migrations';
}

function ib_discover_migrations(?string $dir = null): array {
    $path = $dir ?? ib_migrations_dir();
    $files = glob($path . '/*.sql') ?: [];
    sort($files, SORT_STRING);
    $list = [];
    foreach ($files as $file) {
        $base = basename($file);
        if (!preg_match('/^(\d{3})_([a-z0-9_]+)\.sql$/', $base, $m)) {
            continue;
        }
        $list[] = [
            'version' => (int) $m[1],
            'name' => $base,
            'path' => $file,
        ];
    }
    usort($list, fn($a, $b) => $a['version'] <=> $b['version']);
    return $list;
}

function ib_table_exists(PDO $pdo, string $table): bool {
    $stmt = $pdo->prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1");
    $stmt->execute([$table]);
    return $stmt->fetchColumn() !== false;
}

function ib_table_columns(PDO $pdo, string $table): array {
    if (!preg_match('/^[a-zA-Z0-9_]+$/', $table)) {
        return [];
    }
    $cols = [];
    foreach ($pdo->query('PRAGMA table_info(' . $table . ')')->fetchAll() as $row) {
        $cols[(string) $row['name']] = true;
    }
    return $cols;
}

function ib_ensure_migrations_table(PDO $pdo): void {
    $pdo->exec(
        'CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        )'
    );
}

/**
 * Adopts pre-existing databases created before `schema_migrations` existed (v1 or v2)
 * without re-running already-applied DDL statements.
 */
function ib_bootstrap_legacy_migrations(PDO $pdo, array $migrations): void {
    $count = (int) $pdo->query('SELECT COUNT(*) FROM schema_migrations')->fetchColumn();
    if ($count > 0 || !ib_table_exists($pdo, 'sessions')) {
        return;
    }
    $cols = ib_table_columns($pdo, 'sessions');
    $now = gmdate('Y-m-d\TH:i:s\Z');
    $ins = $pdo->prepare('INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)');
    $byVer = [];
    foreach ($migrations as $m) {
        $byVer[$m['version']] = $m['name'];
    }
    if (isset($byVer[1])) {
        $ins->execute([1, $byVer[1], $now]);
    }
    if (isset($byVer[2]) && isset($cols['browser_version'])) {
        $ins->execute([2, $byVer[2], $now]);
    }
    if (isset($byVer[3]) && isset($cols['browser_version']) && !isset($cols['raw_json'])) {
        $ins->execute([3, $byVer[3], $now]);
    }
}

function ib_applied_migration_versions(PDO $pdo): array {
    ib_ensure_migrations_table($pdo);
    $rows = $pdo->query('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')->fetchAll();
    $map = [];
    foreach ($rows as $r) {
        $map[(int) $r['version']] = $r;
    }
    return $map;
}

function ib_migration_status(PDO $pdo, ?string $dir = null): array {
    $migrations = ib_discover_migrations($dir);
    ib_ensure_migrations_table($pdo);
    ib_bootstrap_legacy_migrations($pdo, $migrations);
    $applied = ib_applied_migration_versions($pdo);

    $entries = [];
    foreach ($migrations as $m) {
        $v = $m['version'];
        $entries[] = [
            'version' => $v,
            'name' => $m['name'],
            'applied' => isset($applied[$v]),
            'applied_at' => $applied[$v]['applied_at'] ?? null,
        ];
    }
    return [
        'sqlite_version' => (string) $pdo->query('SELECT sqlite_version()')->fetchColumn(),
        'user_version' => (int) $pdo->query('PRAGMA user_version')->fetchColumn(),
        'migrations' => $entries,
    ];
}

/**
 * Executes all pending SQL migrations in order, each wrapped in an atomic IMMEDIATE transaction.
 * Returns the list of newly applied migration names.
 */
function ib_run_migrations(PDO $pdo, ?string $dir = null): array {
    $migrations = ib_discover_migrations($dir);
    ib_ensure_migrations_table($pdo);
    ib_bootstrap_legacy_migrations($pdo, $migrations);
    $applied = ib_applied_migration_versions($pdo);

    $newlyApplied = [];
    $maxVersion = 0;
    foreach ($migrations as $m) {
        $v = $m['version'];
        if ($v > $maxVersion) {
            $maxVersion = $v;
        }
        if (isset($applied[$v])) {
            continue;
        }
        $sql = file_get_contents($m['path']);
        if (!is_string($sql) || trim($sql) === '') {
            throw new RuntimeException('Empty migration file: ' . $m['name']);
        }
        $pdo->exec('BEGIN IMMEDIATE');
        try {
            $pdo->exec($sql);
            $stmt = $pdo->prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)');
            $stmt->execute([$v, $m['name'], gmdate('Y-m-d\TH:i:s\Z')]);
            $pdo->exec('COMMIT');
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->exec('ROLLBACK');
            }
            throw $e;
        }
        $newlyApplied[] = $m['name'];
    }

    if ($maxVersion > 0) {
        $pdo->exec('PRAGMA user_version = ' . $maxVersion);
    }
    return $newlyApplied;
}

/**
 * Fast-path runtime guard called by `ib_open_db()`: skips filesystem discovery when already at latest version.
 */
function ib_ensure_migrated(PDO $pdo): void {
    $ver = (int) $pdo->query('PRAGMA user_version')->fetchColumn();
    if ($ver >= IB_LATEST_SCHEMA_VERSION && ib_table_exists($pdo, 'schema_migrations')) {
        return;
    }
    ib_run_migrations($pdo);
}
