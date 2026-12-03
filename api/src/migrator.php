<?php
declare(strict_types=1);

/**
 * Forward-only versioned SQLite migration engine (zero external deps, SQLite 3.26+ compatible).
 * Discovers `api/migrations/NNN_*.sql`, tracks applied versions in `schema_migrations`,
 * executes each pending migration inside an atomic IMMEDIATE transaction with guaranteed rollback,
 * and caches the latest version in `PRAGMA user_version` for O(1) fast-path checks on hot HTTP requests.
 */

const IB_LATEST_SCHEMA_VERSION = 8;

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

function ib_latest_migration_version(?string $dir = null): int {
    $max = 0;
    foreach (ib_discover_migrations($dir) as $m) {
        if ($m['version'] > $max) {
            $max = $m['version'];
        }
    }
    return $max;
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
 * Adopts pre-existing databases created before `schema_migrations` existed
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
    if (isset($byVer[4]) && isset($cols['app_version'])) {
        $ins->execute([4, $byVer[4], $now]);
    }
    if (isset($byVer[5]) && isset($cols['gpu_profile_id'])) {
        $ins->execute([5, $byVer[5], $now]);
    }
    if (isset($byVer[6]) && isset($cols['write_key_hash']) && ib_table_exists($pdo, 'dash_sessions')) {
        $ins->execute([6, $byVer[6], $now]);
    }
    if (isset($byVer[7]) && ib_table_exists($pdo, 'replays')) {
        $ins->execute([7, $byVer[7], $now]);
    }
    if (isset($byVer[8]) && ib_table_exists($pdo, 'replays')) {
        $rCols = ib_table_columns($pdo, 'replays');
        if (isset($rCols['player_deleted_at'])) {
            $ins->execute([8, $byVer[8], $now]);
        }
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
            'applied_name' => $applied[$v]['name'] ?? null,
            'applied_at' => $applied[$v]['applied_at'] ?? null,
        ];
    }
    return [
        'sqlite_version' => (string) $pdo->query('SELECT sqlite_version()')->fetchColumn(),
        'user_version' => (int) $pdo->query('PRAGMA user_version')->fetchColumn(),
        'latest_const' => IB_LATEST_SCHEMA_VERSION,
        'migrations' => $entries,
    ];
}

/**
 * Executes all pending SQL migrations in order, each wrapped in an atomic IMMEDIATE transaction.
 * Explicitly tracks transaction state (PDO::inTransaction() is false for raw `BEGIN IMMEDIATE`).
 * Returns the list of newly applied migration names.
 */
function ib_run_migrations(PDO $pdo, ?string $dir = null): array {
    $migrations = ib_discover_migrations($dir);
    ib_ensure_migrations_table($pdo);
    ib_bootstrap_legacy_migrations($pdo, $migrations);
    $applied = ib_applied_migration_versions($pdo);

    $newlyApplied = [];
    $highestApplied = 0;
    foreach ($migrations as $m) {
        $v = $m['version'];
        if (isset($applied[$v])) {
            if ($v > $highestApplied) {
                $highestApplied = $v;
            }
            continue;
        }
        $sql = file_get_contents($m['path']);
        if (!is_string($sql) || trim($sql) === '') {
            throw new RuntimeException('Empty migration file: ' . $m['name']);
        }
        $txOpen = false;
        $appliedNow = false;
        try {
            $pdo->exec('BEGIN IMMEDIATE');
            $txOpen = true;
            $checkStmt = $pdo->prepare('SELECT 1 FROM schema_migrations WHERE version = ? LIMIT 1');
            $checkStmt->execute([$v]);
            if ($checkStmt->fetchColumn() === false) {
                $pdo->exec($sql);
                $stmt = $pdo->prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)');
                $stmt->execute([$v, $m['name'], gmdate('Y-m-d\TH:i:s\Z')]);
                $pdo->exec('PRAGMA user_version = ' . $v);
                $appliedNow = true;
            }
            $pdo->exec('COMMIT');
            $txOpen = false;
        } catch (Throwable $e) {
            if ($txOpen) {
                try {
                    $pdo->exec('ROLLBACK');
                } catch (Throwable $_) {
                    // Best-effort rollback if SQLite already aborted transaction
                }
            }
            throw $e;
        }
        $highestApplied = $v;
        if ($appliedNow) {
            $newlyApplied[] = $m['name'];
        }
    }

    if ($highestApplied > 0 && (int) $pdo->query('PRAGMA user_version')->fetchColumn() < $highestApplied) {
        $pdo->exec('PRAGMA user_version = ' . $highestApplied);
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
