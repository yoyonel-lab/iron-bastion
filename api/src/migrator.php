<?php
declare(strict_types=1);

const IB_LATEST_SCHEMA_VERSION = 10;

function ib_migrations_dir(): string {
    return dirname(__DIR__) . '/migrations';
}

function ib_discover_migrations(?string $dir = null): array {
    $files = glob(($dir ?? ib_migrations_dir()) . '/*.sql') ?: [];
    sort($files, SORT_STRING);
    $list = [];
    foreach ($files as $file) {
        $base = basename($file);
        if (preg_match('/^(\d{3})_([a-z0-9_]+)\.sql$/', $base, $m)) {
            $list[] = ['version' => (int) $m[1], 'name' => $base, 'path' => $file];
        }
    }
    usort($list, static fn($a, $b) => $a['version'] <=> $b['version']);
    return $list;
}

function ib_table_exists(PDO $pdo, string $table): bool {
    $stmt = $pdo->prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1");
    $stmt->execute([$table]);
    return $stmt->fetchColumn() !== false;
}

function ib_table_columns(PDO $pdo, string $table): array {
    if (!preg_match('/^[a-zA-Z0-9_]+$/', $table)) return [];
    $cols = [];
    foreach ($pdo->query('PRAGMA table_info(' . $table . ')')->fetchAll() as $row) {
        $cols[(string) $row['name']] = true;
    }
    return $cols;
}

function ib_ensure_migrations_table(PDO $pdo): void {
    $pdo->exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
}

function ib_bootstrap_legacy_migrations(PDO $pdo, array $migrations): void {
    if ((int) $pdo->query('SELECT COUNT(*) FROM schema_migrations')->fetchColumn() > 0 || !ib_table_exists($pdo, 'sessions')) {
        return;
    }
    $cols = ib_table_columns($pdo, 'sessions');
    $hasReplays = ib_table_exists($pdo, 'replays');
    $rCols = $hasReplays ? ib_table_columns($pdo, 'replays') : [];
    $byVer = array_column($migrations, 'name', 'version');
    $checks = [
        1 => true,
        2 => isset($cols['browser_version']),
        3 => isset($cols['browser_version']) && !isset($cols['raw_json']),
        4 => isset($cols['app_version']),
        5 => isset($cols['gpu_profile_id']),
        6 => isset($cols['write_key_hash']) && ib_table_exists($pdo, 'dash_sessions'),
        7 => $hasReplays,
        8 => isset($rCols['player_deleted_at']),
    ];
    $now = gmdate('Y-m-d\TH:i:s\Z');
    $ins = $pdo->prepare('INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)');
    foreach ($checks as $v => $ok) {
        if ($ok && isset($byVer[$v])) $ins->execute([$v, $byVer[$v], $now]);
    }
}

function ib_applied_migration_versions(PDO $pdo): array {
    ib_ensure_migrations_table($pdo);
    $map = [];
    foreach ($pdo->query('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')->fetchAll() as $r) {
        $map[(int) $r['version']] = $r;
    }
    return $map;
}

function ib_migration_status(PDO $pdo, ?string $dir = null): array {
    $migrations = ib_discover_migrations($dir);
    ib_ensure_migrations_table($pdo);
    ib_bootstrap_legacy_migrations($pdo, $migrations);
    $applied = ib_applied_migration_versions($pdo);
    $entries = array_map(static fn(array $m): array => [
        'version' => $m['version'],
        'name' => $m['name'],
        'applied' => isset($applied[$m['version']]),
        'applied_name' => $applied[$m['version']]['name'] ?? null,
        'applied_at' => $applied[$m['version']]['applied_at'] ?? null,
    ], $migrations);
    return [
        'sqlite_version' => (string) $pdo->query('SELECT sqlite_version()')->fetchColumn(),
        'user_version' => (int) $pdo->query('PRAGMA user_version')->fetchColumn(),
        'latest_const' => IB_LATEST_SCHEMA_VERSION,
        'migrations' => $entries,
    ];
}

function ib_run_migrations(PDO $pdo, ?string $dir = null): array {
    $migrations = ib_discover_migrations($dir);
    ib_ensure_migrations_table($pdo);
    ib_bootstrap_legacy_migrations($pdo, $migrations);
    $applied = ib_applied_migration_versions($pdo);
    $newlyApplied = [];
    $highest = 0;

    foreach ($migrations as $m) {
        $v = $m['version'];
        if (isset($applied[$v])) {
            $highest = max($highest, $v);
            continue;
        }
        $sql = file_get_contents($m['path']);
        if (!is_string($sql) || trim($sql) === '') {
            throw new RuntimeException('Empty migration file: ' . $m['name']);
        }
        $didApply = ib_tx($pdo, static function () use ($pdo, $v, $m, $sql): bool {
            $chk = $pdo->prepare('SELECT 1 FROM schema_migrations WHERE version = ? LIMIT 1');
            $chk->execute([$v]);
            if ($chk->fetchColumn() !== false) return false;
            $pdo->exec($sql);
            $pdo->prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')->execute([$v, $m['name'], gmdate('Y-m-d\TH:i:s\Z')]);
            $pdo->exec('PRAGMA user_version = ' . $v);
            return true;
        });
        $highest = $v;
        if ($didApply) $newlyApplied[] = $m['name'];
    }

    if ($highest > 0 && (int) $pdo->query('PRAGMA user_version')->fetchColumn() < $highest) {
        $pdo->exec('PRAGMA user_version = ' . $highest);
    }
    return $newlyApplied;
}

function ib_ensure_migrated(PDO $pdo): void {
    if ((int) $pdo->query('PRAGMA user_version')->fetchColumn() >= IB_LATEST_SCHEMA_VERSION && ib_table_exists($pdo, 'schema_migrations')) {
        return;
    }
    ib_run_migrations($pdo);
}
