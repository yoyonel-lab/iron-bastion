<?php
declare(strict_types=1);

/**
 * CLI-only SQLite migration runner for Iron Bastion telemetry.
 * Usage:
 *   php api/migrate.php status
 *   php api/migrate.php up [--no-backup]
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit;
}

require_once __DIR__ . '/src/db.php';

$cmd = $argv[1] ?? 'status';
$noBackup = in_array('--no-backup', $argv, true);
$dataDir = ib_resolve_data_dir();
$dbPath = $dataDir . '/telemetry.sqlite';

if ($cmd === 'status') {
    $pdo = ib_open_raw_db($dataDir);
    $status = ib_migration_status($pdo);
    $autoVac = (int) $pdo->query('PRAGMA auto_vacuum')->fetchColumn();
    echo "SQLite {$status['sqlite_version']} | user_version={$status['user_version']} | auto_vacuum={$autoVac} | db={$dbPath}\n";
    foreach ($status['migrations'] as $m) {
        if ($m['applied']) {
            $appliedName = (string) ($m['applied_name'] ?? $m['name']);
            $label = $appliedName !== $m['name'] ? '[APPLIED as ' . $appliedName . ']' : '[APPLIED]';
            $mark = $label . ' ' . $m['applied_at'];
        } else {
            $mark = '[PENDING]';
        }
        echo sprintf("  %03d  %-38s  %s\n", $m['version'], $m['name'], $mark);
    }
    exit(0);
}

if ($cmd === 'up') {
    $pdo = ib_open_raw_db($dataDir);
    $before = ib_migration_status($pdo);
    $pending = array_filter($before['migrations'], fn($m) => !$m['applied']);

    if ($pending && !$noBackup && is_file($dbPath) && filesize($dbPath) > 0) {
        $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE);');
        $bakPath = $dataDir . '/telemetry.pre-migrate-' . gmdate('Ymd\THis\Z') . '.sqlite.bak';
        $prevUmask = umask(0077);
        try {
            if (@copy($dbPath, $bakPath)) {
                @chmod($bakPath, 0600);
                echo "Backup created: {$bakPath}\n";
            }
        } finally {
            umask($prevUmask);
        }
    }

    $applied = $pending ? ib_run_migrations($pdo) : [];
    $vacUpgraded = ib_ensure_incremental_vacuum($pdo);

    if (!$applied && !$vacUpgraded) {
        echo "Up to date (user_version={$before['user_version']}, SQLite {$before['sqlite_version']}).\n";
        exit(0);
    }
    if ($applied) {
        echo 'Applied ' . count($applied) . ' migration(s): ' . implode(', ', $applied) . "\n";
    }
    if ($vacUpgraded) {
        echo "Upgraded SQLite auto_vacuum to INCREMENTAL.\n";
    }
    exit(0);
}

fwrite(STDERR, "Usage: php api/migrate.php {status|up [--no-backup]}\n");
exit(1);
