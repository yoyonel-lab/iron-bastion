<?php
declare(strict_types=1);

/**
 * Isolated prepared-statement repository and content-addressed atomic filesystem store
 * for centralized IBR2 binary replays (ADR-0012).
 *
 * Security invariants:
 * - All binary blobs live outside webroot under `<dataDir>/replays/<sha256[0..1]>/<sha256>.ibr2`.
 * - Permissions enforced via `umask(0077)` (`0700` dirs, `0600` blobs).
 * - Deduplication via SHA-256 with refcount-checked unlinking on delete/prune.
 * - Zero raw IP persisted in `replays` table (player isolation via opaque `player_hash`).
 */

/**
 * Ensures the persistent off-webroot replays root directory exists (`0700`).
 *
 * @psalm-taint-escape file
 */
function ib_resolve_replays_dir(string $dataDir): string {
    $dir = rtrim($dataDir, '/') . '/replays';
    if (!is_dir($dir)) {
        $prevUmask = umask(0077);
        try {
            if (!@mkdir($dir, 0700, true) && !is_dir($dir)) {
                throw new RuntimeException('Unable to create replays storage directory');
            }
        } finally {
            umask($prevUmask);
        }
    }
    return $dir;
}

/**
 * Returns the relative storage path (`replays/<aa>/<sha256>.ibr2`) for a validated SHA-256 digest.
 */
function ib_replay_relpath(string $sha256): string {
    if (!preg_match('/^[a-f0-9]{64}$/', $sha256)) {
        throw new InvalidArgumentException('Invalid replay SHA-256 digest');
    }
    return 'replays/' . substr($sha256, 0, 2) . '/' . $sha256 . '.ibr2';
}

/**
 * Resolves the absolute filesystem path for a validated SHA-256 replay blob.
 * Strictly guards against path traversal by verifying 64 lowercase hex chars.
 *
 * @psalm-taint-escape file
 * @psalm-taint-escape ssrf
 */
function ib_replay_abs_path(string $dataDir, string $sha256): string {
    $rel = ib_replay_relpath($sha256);
    return rtrim($dataDir, '/') . '/' . $rel;
}

/**
 * Safe internal unlink helper: refuses any path outside `<dataDir>/replays/`.
 */
function ib_safe_unlink_in_replays(string $replaysDir, string $targetPath): bool {
    $realRoot = realpath($replaysDir);
    $realTarget = realpath($targetPath);
    if ($realRoot === false || $realTarget === false) {
        return false;
    }
    $prefix = rtrim($realRoot, '/') . '/';
    if (!str_starts_with($realTarget, $prefix) || !is_file($realTarget)) {
        return false;
    }
    // nosemgrep: php.lang.security.unlink-use
    return @unlink($realTarget);
}

/**
 * Writes a replay blob atomically (`tmp + chmod 0600 + rename`) under `<dataDir>/replays/<aa>/`.
 * Deduplicates automatically when the content-addressed target already exists.
 * Returns `['path' => string, 'relpath' => string, 'createdBlob' => bool]`.
 */
function ib_write_replay_blob_atomic(string $dataDir, string $sha256, string $bytes): array {
    $relpath = ib_replay_relpath($sha256);
    $replaysDir = ib_resolve_replays_dir($dataDir);
    $shardDir = $replaysDir . '/' . substr($sha256, 0, 2);
    $finalPath = ib_replay_abs_path($dataDir, $sha256);

    if (is_file($finalPath)) {
        return ['path' => $finalPath, 'relpath' => $relpath, 'createdBlob' => false];
    }

    $prevUmask = umask(0077);
    try {
        if (!is_dir($shardDir) && !@mkdir($shardDir, 0700, true) && !is_dir($shardDir)) {
            throw new RuntimeException('Unable to create replay shard directory');
        }
        $tmpPath = $shardDir . '/.tmp_' . bin2hex(random_bytes(8));
        $written = @file_put_contents($tmpPath, $bytes, LOCK_EX);
        if ($written !== strlen($bytes)) {
            ib_safe_unlink_in_replays($replaysDir, $tmpPath);
            throw new RuntimeException('Incomplete atomic replay write');
        }
        @chmod($tmpPath, 0600);
        if (is_file($finalPath)) {
            ib_safe_unlink_in_replays($replaysDir, $tmpPath);
            return ['path' => $finalPath, 'relpath' => $relpath, 'createdBlob' => false];
        }
        if (!@rename($tmpPath, $finalPath)) {
            ib_safe_unlink_in_replays($replaysDir, $tmpPath);
            if (is_file($finalPath)) {
                return ['path' => $finalPath, 'relpath' => $relpath, 'createdBlob' => false];
            }
            throw new RuntimeException('Unable to commit atomic replay blob');
        }
    } finally {
        umask($prevUmask);
    }

    return ['path' => $finalPath, 'relpath' => $relpath, 'createdBlob' => true];
}

/**
 * Resolves and validates a readable replay blob strictly inside `<dataDir>/replays/`.
 * Returns `['path' => string, 'size' => int]` or `null` if absent/unreadable.
 */
function ib_resolve_readable_replay_blob(string $dataDir, string $sha256): ?array {
    $replaysDir = ib_resolve_replays_dir($dataDir);
    $candidate = ib_replay_abs_path($dataDir, $sha256);
    $realRoot = realpath($replaysDir);
    $realBlob = realpath($candidate);
    if ($realRoot === false || $realBlob === false) {
        return null;
    }
    if (!str_starts_with($realBlob, rtrim($realRoot, '/') . '/')) {
        return null;
    }
    if (!is_file($realBlob) || !is_readable($realBlob)) {
        return null;
    }
    $size = @filesize($realBlob);
    if (!is_int($size) || $size <= 0) {
        return null;
    }
    return ['path' => $realBlob, 'size' => $size];
}

/**
 * Streams a validated off-webroot replay blob to HTTP output.
 */
function ib_stream_replay_blob(string $dataDir, string $sha256): bool {
    $info = ib_resolve_readable_replay_blob($dataDir, $sha256);
    if ($info === null) {
        return false;
    }
    $blobPath = ib_replay_abs_path($dataDir, $sha256);
    return readfile($blobPath) !== false;
}

/**
 * Verifies cross-session write-key ownership when an upload links to an existing telemetry `session_id`.
 * If the referenced session has a non-empty `write_key_hash`, callers must supply the matching `write_key`.
 */
function ib_verify_replay_session_write_key(PDO $pdo, string $sessionId, string $writeKey): bool {
    if ($sessionId === '') {
        return true;
    }
    $stmt = $pdo->prepare('SELECT write_key_hash FROM sessions WHERE session_id = ? LIMIT 1');
    $stmt->execute([$sessionId]);
    $existingHash = $stmt->fetchColumn();
    if ($existingHash === false || !is_string($existingHash) || $existingHash === '') {
        return true;
    }
    if ($writeKey === '') {
        return false;
    }
    return hash_equals($existingHash, hash('sha256', $writeKey));
}

/**
 * Unlinks candidate SHA-256 blobs from disk when no remaining SQLite row references them.
 */
function ib_unlink_unreferenced_blobs(PDO $pdo, string $dataDir, array $candidateSha256s): int {
    $unique = array_values(array_unique(array_filter(
        $candidateSha256s,
        static fn($h): bool => is_string($h) && (bool) preg_match('/^[a-f0-9]{64}$/', $h)
    )));
    if ($unique === []) {
        return 0;
    }
    $replaysDir = ib_resolve_replays_dir($dataDir);
    $check = $pdo->prepare('SELECT COUNT(*) FROM replays WHERE sha256 = ?');
    $removed = 0;
    foreach ($unique as $sha) {
        $check->execute([$sha]);
        if ((int) $check->fetchColumn() === 0) {
            $path = ib_replay_abs_path($dataDir, $sha);
            if (ib_safe_unlink_in_replays($replaysDir, $path)) {
                $removed++;
            }
        }
    }
    return $removed;
}

/**
 * Enforces TTL expiry, per-player cap, global file cap, and global disk byte quota (FIFO).
 * Must be invoked inside an active `BEGIN IMMEDIATE` transaction.
 */
function ib_prune_replays_in_tx(PDO $pdo, string $dataDir, array $quotas, string $playerHash = '', ?int $now = null): array {
    $nowTs = $now ?? time();
    $candidateShas = [];
    $deletedRows = 0;

    // 1. Expired by TTL
    $expSel = $pdo->prepare('SELECT id, sha256 FROM replays WHERE expires_at <= ?');
    $expSel->execute([$nowTs]);
    $expRows = $expSel->fetchAll();
    if ($expRows !== []) {
        $pdo->prepare('DELETE FROM replays WHERE expires_at <= ?')->execute([$nowTs]);
        $deletedRows += count($expRows);
        foreach ($expRows as $r) {
            $candidateShas[] = (string) $r['sha256'];
        }
    }

    // 2. Per-player FIFO cap (default 20 visible runs/player; soft-deleted runs remain preserved for Admin)
    $maxPerPlayer = max(1, (int) ($quotas['maxPerPlayer'] ?? IB_REPLAY_DEFAULT_MAX_PER_PLAYER));
    if ($playerHash !== '') {
        $pSel = $pdo->prepare(
            'SELECT id, sha256 FROM replays
             WHERE player_hash = ? AND player_deleted_at IS NULL
             ORDER BY created_at DESC, id DESC
             LIMIT -1 OFFSET ?'
        );
        $pSel->bindValue(1, $playerHash, PDO::PARAM_STR);
        $pSel->bindValue(2, $maxPerPlayer, PDO::PARAM_INT);
        $pSel->execute();
        $excessPlayer = $pSel->fetchAll();
        if ($excessPlayer !== []) {
            $delOne = $pdo->prepare('DELETE FROM replays WHERE id = ?');
            foreach ($excessPlayer as $r) {
                $delOne->execute([(string) $r['id']]);
                $candidateShas[] = (string) $r['sha256'];
                $deletedRows++;
            }
        }
    }

    // 3. Global row cap (default 5 000 files/entries)
    $maxFiles = max(2, (int) ($quotas['maxFiles'] ?? IB_REPLAY_DEFAULT_MAX_FILES));
    $totalCount = (int) $pdo->query('SELECT COUNT(*) FROM replays')->fetchColumn();
    if ($totalCount > $maxFiles) {
        $gSel = $pdo->prepare(
            'SELECT id, sha256 FROM replays
             ORDER BY created_at DESC, id DESC
             LIMIT -1 OFFSET ?'
        );
        $gSel->bindValue(1, $maxFiles, PDO::PARAM_INT);
        $gSel->execute();
        $excessGlobal = $gSel->fetchAll();
        if ($excessGlobal !== []) {
            $delOne = $pdo->prepare('DELETE FROM replays WHERE id = ?');
            foreach ($excessGlobal as $r) {
                $delOne->execute([(string) $r['id']]);
                $candidateShas[] = (string) $r['sha256'];
                $deletedRows++;
            }
        }
    }

    // 4. Global unique-blob disk byte quota (default 250 MiB, FIFO oldest first)
    $maxTotalBytes = max(32768, (int) ($quotas['maxTotalBytes'] ?? IB_REPLAY_DEFAULT_MAX_TOTAL_BYTES));
    $sumSql = 'SELECT COALESCE(SUM(size_bytes), 0) FROM (SELECT DISTINCT sha256, size_bytes FROM replays)';
    $delOne = $pdo->prepare('DELETE FROM replays WHERE id = ?');
    $guard = 0;
    while ($guard < 200) {
        $guard++;
        $usedBytes = (int) $pdo->query($sumSql)->fetchColumn();
        if ($usedBytes <= $maxTotalBytes) {
            break;
        }
        $oldest = $pdo->query(
            'SELECT id, sha256 FROM replays ORDER BY created_at ASC, id ASC LIMIT 25'
        )->fetchAll();
        if ($oldest === []) {
            break;
        }
        // Keep at least the newest single replay if it alone fits maxUploadBytes
        $remaining = (int) $pdo->query('SELECT COUNT(*) FROM replays')->fetchColumn();
        if ($remaining <= 1) {
            break;
        }
        foreach ($oldest as $r) {
            if ($remaining <= 1) {
                break;
            }
            $delOne->execute([(string) $r['id']]);
            $candidateShas[] = (string) $r['sha256'];
            $deletedRows++;
            $remaining--;
        }
    }

    $unlinked = ib_unlink_unreferenced_blobs($pdo, $dataDir, $candidateShas);
    return ['deletedRows' => $deletedRows, 'unlinkedBlobs' => $unlinked];
}

/**
 * Persists a validated IBR2 replay atomically with SHA-256 deduplication, `run_id` idempotency,
 * cross-session `write_key` guard, and automatic quota/TTL pruning.
 */
function ib_store_replay(
    PDO $pdo,
    string $dataDir,
    array $parsedBinary,
    array $uploadFields,
    string $rawUploadBytes,
    array $quotas
): array {
    $sha256 = (string) $parsedBinary['sha256'];
    $playerHash = (string) $uploadFields['player_hash'];
    $runId = (string) $uploadFields['run_id'];
    $sessionId = (string) $uploadFields['session_id'];
    $writeKey = (string) $uploadFields['write_key'];

    if (!ib_verify_replay_session_write_key($pdo, $sessionId, $writeKey)) {
        return ['ok' => false, 'status' => 403, 'error' => 'invalid_session_write_key'];
    }

    // Write content-addressed blob atomically before acquiring SQLite write lock
    $blob = ib_write_replay_blob_atomic($dataDir, $sha256, $rawUploadBytes);

    $now = time();
    $nowIso = gmdate('Y-m-d\TH:i:s\Z', $now);
    $ttlDays = max(1, (int) ($quotas['ttlDays'] ?? IB_REPLAY_DEFAULT_TTL_DAYS));
    $expiresAt = $now + ($ttlDays * 86400);

    $gpuProfile = $uploadFields['gpu_profile'] !== ''
        ? (string) $uploadFields['gpu_profile']
        : (string) ($parsedBinary['gpu_profile_meta'] ?? '');

    $txOpen = false;
    try {
        $pdo->exec('BEGIN IMMEDIATE');
        $txOpen = true;

        $existingStmt = $pdo->prepare('SELECT * FROM replays WHERE run_id = ? LIMIT 1');
        $existingStmt->execute([$runId]);
        $existing = $existingStmt->fetch();
        if (is_array($existing)) {
            $pdo->exec('COMMIT');
            $txOpen = false;
            if (!hash_equals((string) $existing['player_hash'], $playerHash)) {
                return ['ok' => false, 'status' => 403, 'error' => 'run_id_conflict'];
            }
            return [
                'ok' => true,
                'status' => 200,
                'created' => false,
                'deduped_blob' => !$blob['createdBlob'],
                'row' => $existing,
                'pruned' => ['deletedRows' => 0, 'unlinkedBlobs' => 0],
            ];
        }

        $id = bin2hex(random_bytes(12));
        $ins = $pdo->prepare(
            'INSERT INTO replays (
                id, run_id, session_id, player_hash, sha256, file_relpath,
                size_bytes, raw_bytes, is_gzip, app_version, git_sha, sim_version,
                build_hash, seed, sector_id, tick_hz, total_ticks, duration_ms,
                score, outcome, debris_mode, device_type, gpu_profile,
                checkpoint_count, created_at, expires_at
            ) VALUES (
                :id, :run_id, :session_id, :player_hash, :sha256, :file_relpath,
                :size_bytes, :raw_bytes, :is_gzip, :app_version, :git_sha, :sim_version,
                :build_hash, :seed, :sector_id, :tick_hz, :total_ticks, :duration_ms,
                :score, :outcome, :debris_mode, :device_type, :gpu_profile,
                :checkpoint_count, :created_at, :expires_at
            )'
        );
        $row = [
            'id' => $id,
            'run_id' => $runId,
            'session_id' => $sessionId,
            'player_hash' => $playerHash,
            'sha256' => $sha256,
            'file_relpath' => $blob['relpath'],
            'size_bytes' => (int) $parsedBinary['size_bytes'],
            'raw_bytes' => (int) $parsedBinary['raw_bytes'],
            'is_gzip' => (int) $parsedBinary['is_gzip'],
            'app_version' => (string) $parsedBinary['app_version'],
            'git_sha' => (string) $parsedBinary['git_sha'],
            'sim_version' => (int) $parsedBinary['sim_version'],
            'build_hash' => (int) $parsedBinary['build_hash'],
            'seed' => (int) $parsedBinary['seed'],
            'sector_id' => (int) $parsedBinary['sector_id'],
            'tick_hz' => (int) $parsedBinary['tick_hz'],
            'total_ticks' => (int) $parsedBinary['total_ticks'],
            'duration_ms' => (int) $parsedBinary['duration_ms'],
            'score' => (int) $parsedBinary['score'],
            'outcome' => (string) $parsedBinary['outcome'],
            'debris_mode' => (string) $parsedBinary['debris_mode'],
            'device_type' => (string) $uploadFields['device_type'],
            'gpu_profile' => $gpuProfile,
            'checkpoint_count' => (int) $parsedBinary['checkpoint_count'],
            'created_at' => $nowIso,
            'expires_at' => $expiresAt,
        ];
        $params = [];
        foreach ($row as $k => $v) {
            $params[':' . $k] = $v;
        }
        $ins->execute($params);

        $pruned = ib_prune_replays_in_tx($pdo, $dataDir, $quotas, $playerHash, $now);

        $pdo->exec('COMMIT');
        $txOpen = false;

        if ($pruned['deletedRows'] > 0) {
            $pdo->exec('PRAGMA incremental_vacuum(100);');
        }

        return [
            'ok' => true,
            'status' => 201,
            'created' => true,
            'deduped_blob' => !$blob['createdBlob'],
            'row' => $row,
            'pruned' => $pruned,
        ];
    } catch (Throwable $e) {
        if ($txOpen) {
            try {
                $pdo->exec('ROLLBACK');
            } catch (Throwable $_) {
                // Ignore secondary rollback error
            }
        }
        if ($blob['createdBlob']) {
            ib_unlink_unreferenced_blobs($pdo, $dataDir, [$sha256]);
        }
        throw $e;
    }
}

/**
 * Formats a replay SQLite row for JSON responses without leaking raw `player_hash`.
 */
function ib_format_replay_row(array $row, bool $isAdmin): array {
    $out = [
        'id' => (string) $row['id'],
        'run_id' => (string) $row['run_id'],
        'session_id' => (string) ($row['session_id'] ?? ''),
        'sha256' => (string) $row['sha256'],
        'size_bytes' => (int) $row['size_bytes'],
        'raw_bytes' => (int) ($row['raw_bytes'] ?? 0),
        'is_gzip' => (int) ($row['is_gzip'] ?? 1) === 1,
        'app_version' => (string) ($row['app_version'] ?? ''),
        'git_sha' => (string) ($row['git_sha'] ?? ''),
        'sim_version' => (int) ($row['sim_version'] ?? 1),
        'build_hash' => (int) ($row['build_hash'] ?? 0),
        'seed' => (int) ($row['seed'] ?? 0),
        'sector_id' => (int) ($row['sector_id'] ?? 1),
        'tick_hz' => (int) ($row['tick_hz'] ?? 60),
        'total_ticks' => (int) ($row['total_ticks'] ?? 0),
        'duration_ms' => (int) ($row['duration_ms'] ?? 0),
        'score' => (int) ($row['score'] ?? 0),
        'outcome' => (string) ($row['outcome'] ?? 'UNKNOWN'),
        'debris_mode' => (string) ($row['debris_mode'] ?? 'desktop'),
        'device_type' => (string) ($row['device_type'] ?? ''),
        'gpu_profile' => (string) ($row['gpu_profile'] ?? ''),
        'checkpoint_count' => (int) ($row['checkpoint_count'] ?? 0),
        'created_at' => (string) $row['created_at'],
        'expires_at' => (int) ($row['expires_at'] ?? 0),
    ];
    if ($isAdmin) {
        $out['player_id_short'] = substr((string) ($row['player_hash'] ?? ''), 0, 10);
        $out['file_relpath'] = (string) ($row['file_relpath'] ?? '');
        $out['player_deleted_at'] = isset($row['player_deleted_at']) && $row['player_deleted_at'] !== null && $row['player_deleted_at'] !== ''
            ? (string) $row['player_deleted_at']
            : null;
    }
    return $out;
}

/**
 * Queries replays with strict SQL pagination and parameterized filters.
 * When `$isAdmin === false`, `$filters['player_hash']` is mandatory to guarantee player isolation.
 */
function ib_list_replays(
    PDO $pdo,
    array $filters,
    int $limit = 50,
    int $offset = 0,
    bool $isAdmin = false
): array {
    $where = ['expires_at > ?'];
    $params = [time()];

    if (!$isAdmin) {
        $pHash = (string) ($filters['player_hash'] ?? '');
        if (!preg_match('/^[a-f0-9]{64}$/', $pHash)) {
            return ['replays' => [], 'total' => 0, 'limit' => $limit, 'offset' => $offset];
        }
        $where[] = 'player_hash = ?';
        $params[] = $pHash;
        $where[] = 'player_deleted_at IS NULL';
        $cap = max(1, min(IB_REPLAY_DEFAULT_MAX_PER_PLAYER, $limit));
    } else {
        $cap = max(1, min(200, $limit));
        $rawPlayerPrefix = strtolower(trim((string) ($filters['player_prefix'] ?? '')));
        if ($rawPlayerPrefix !== '' && preg_match('/^[a-f0-9]{2,64}$/', $rawPlayerPrefix)) {
            $where[] = "player_hash LIKE ? ESCAPE '\\'";
            $params[] = ib_escape_like($rawPlayerPrefix) . '%';
        }
        $vis = strtolower(trim((string) ($filters['visibility'] ?? '')));
        if ($vis === 'active') {
            $where[] = 'player_deleted_at IS NULL';
        } elseif ($vis === 'hidden') {
            $where[] = 'player_deleted_at IS NOT NULL';
        }
    }

    if (isset($filters['sim_version']) && is_numeric($filters['sim_version'])) {
        $sv = (int) $filters['sim_version'];
        if ($sv > 0) {
            $where[] = 'sim_version = ?';
            $params[] = $sv;
        }
    }
    if (!empty($filters['app_version'])) {
        $where[] = 'app_version = ?';
        $params[] = ib_clean_str((string) $filters['app_version'], 32);
    }
    if (!empty($filters['outcome'])) {
        $out = strtoupper(ib_clean_str((string) $filters['outcome'], 24));
        if (preg_match('/^[A-Z0-9_]{1,24}$/', $out)) {
            $where[] = 'outcome = ?';
            $params[] = $out;
        }
    }
    if (!empty($filters['device_type']) && in_array($filters['device_type'], ['mobile', 'tablet', 'desktop'], true)) {
        $where[] = 'device_type = ?';
        $params[] = (string) $filters['device_type'];
    }
    if (!empty($filters['gpu_profile'])) {
        $where[] = 'gpu_profile = ?';
        $params[] = ib_clean_str((string) $filters['gpu_profile'], 24);
    }
    if (!empty($filters['session_id'])) {
        $where[] = 'session_id = ?';
        $params[] = ib_clean_str((string) $filters['session_id'], 64);
    }
    if (isset($filters['sector_id']) && is_numeric($filters['sector_id'])) {
        $sec = (int) $filters['sector_id'];
        if ($sec >= 1 && $sec <= 3) {
            $where[] = 'sector_id = ?';
            $params[] = $sec;
        }
    }
    if (isset($filters['min_score']) && is_numeric($filters['min_score'])) {
        $minScore = (int) $filters['min_score'];
        if ($minScore > 0) {
            $where[] = 'score >= ?';
            $params[] = $minScore;
        }
    }
    if (isset($filters['days']) && is_numeric($filters['days']) && (int) $filters['days'] > 0) {
        $days = min(365, (int) $filters['days']);
        $where[] = 'created_at >= ?';
        $params[] = gmdate('Y-m-d\TH:i:s\Z', time() - $days * 86400);
    }
    if (!empty($filters['q'])) {
        $like = '%' . ib_escape_like(ib_clean_str((string) $filters['q'], 64)) . '%';
        $where[] = "(id LIKE ? ESCAPE '\\' OR run_id LIKE ? ESCAPE '\\' OR session_id LIKE ? ESCAPE '\\' OR git_sha LIKE ? ESCAPE '\\' OR gpu_profile LIKE ? ESCAPE '\\' OR app_version LIKE ? ESCAPE '\\')";
        array_push($params, $like, $like, $like, $like, $like, $like);
    }

    $whereSql = ' WHERE ' . implode(' AND ', $where);
    $safeOffset = max(0, $offset);

    $sortKey = strtolower(trim((string) ($filters['sort'] ?? 'newest')));
    $orderSql = match ($sortKey) {
        'oldest' => 'created_at ASC, id ASC',
        'score_desc' => 'score DESC, created_at DESC, id DESC',
        'duration_desc' => 'duration_ms DESC, created_at DESC, id DESC',
        'size_desc' => 'size_bytes DESC, created_at DESC, id DESC',
        default => 'created_at DESC, id DESC',
    };

    $cntStmt = $pdo->prepare('SELECT COUNT(*) FROM replays' . $whereSql);
    $cntStmt->execute($params);
    $total = (int) $cntStmt->fetchColumn();

    $sql = 'SELECT * FROM replays' . $whereSql . ' ORDER BY ' . $orderSql . ' LIMIT ? OFFSET ?';
    $stmt = $pdo->prepare($sql);
    $idx = 1;
    foreach ($params as $p) {
        $stmt->bindValue($idx++, $p);
    }
    $stmt->bindValue($idx++, $cap, PDO::PARAM_INT);
    $stmt->bindValue($idx, $safeOffset, PDO::PARAM_INT);
    $stmt->execute();

    $rows = array_map(
        static fn(array $r): array => ib_format_replay_row($r, $isAdmin),
        $stmt->fetchAll()
    );

    return [
        'replays' => $rows,
        'total' => $total,
        'limit' => $cap,
        'offset' => $safeOffset,
    ];
}

/**
 * Returns distinct non-expired replay filter option values for the Admin Dashboard.
 */
function ib_list_replay_filter_options(PDO $pdo): array {
    $now = time();

    $verStmt = $pdo->prepare('SELECT DISTINCT app_version FROM replays WHERE expires_at > ? AND app_version != ""');
    $verStmt->execute([$now]);
    $appVersions = array_values(array_map('strval', $verStmt->fetchAll(PDO::FETCH_COLUMN)));
    usort($appVersions, static fn(string $a, string $b): int => version_compare($b, $a));

    $simStmt = $pdo->prepare('SELECT DISTINCT sim_version FROM replays WHERE expires_at > ? ORDER BY sim_version DESC');
    $simStmt->execute([$now]);
    $simVersions = array_values(array_map('intval', $simStmt->fetchAll(PDO::FETCH_COLUMN)));

    $gpuStmt = $pdo->prepare('SELECT DISTINCT gpu_profile FROM replays WHERE expires_at > ? AND gpu_profile != "" ORDER BY gpu_profile ASC');
    $gpuStmt->execute([$now]);
    $gpuProfiles = array_values(array_map('strval', $gpuStmt->fetchAll(PDO::FETCH_COLUMN)));

    $outStmt = $pdo->prepare('SELECT DISTINCT outcome FROM replays WHERE expires_at > ? AND outcome != "" ORDER BY outcome ASC');
    $outStmt->execute([$now]);
    $outcomes = array_values(array_map('strval', $outStmt->fetchAll(PDO::FETCH_COLUMN)));

    return [
        'app_versions' => $appVersions,
        'sim_versions' => $simVersions,
        'gpu_profiles' => $gpuProfiles,
        'outcomes' => $outcomes,
    ];
}

function ib_get_replay_by_id(PDO $pdo, string $id): ?array {
    if (!preg_match('/^[a-f0-9]{16,32}$/', $id)) {
        return null;
    }
    $stmt = $pdo->prepare('SELECT * FROM replays WHERE id = ? LIMIT 1');
    $stmt->execute([$id]);
    $row = $stmt->fetch();
    return is_array($row) ? $row : null;
}

/**
 * Soft-deletes a replay from the owning player's view (`player_deleted_at = UTC ISO`),
 * preserving both the SQLite row and the off-webroot `.ibr2` blob for Admin observability.
 */
function ib_soft_delete_replay_for_player(PDO $pdo, string $id, string $playerHash): array {
    if (!preg_match('/^[a-f0-9]{16,32}$/', $id) || !preg_match('/^[a-f0-9]{64}$/', $playerHash)) {
        return ['ok' => false, 'status' => 400, 'error' => 'invalid_id'];
    }
    $row = ib_get_replay_by_id($pdo, $id);
    if ($row === null) {
        return ['ok' => false, 'status' => 404, 'error' => 'not_found'];
    }
    if (!hash_equals((string) $row['player_hash'], $playerHash)) {
        return ['ok' => false, 'status' => 403, 'error' => 'forbidden'];
    }
    $existingDel = $row['player_deleted_at'] ?? null;
    if (is_string($existingDel) && $existingDel !== '') {
        return ['ok' => true, 'status' => 200, 'id' => $id, 'player_deleted_at' => $existingDel];
    }
    $nowIso = gmdate('Y-m-d\TH:i:s\Z');
    $stmt = $pdo->prepare('UPDATE replays SET player_deleted_at = ? WHERE id = ? AND player_hash = ?');
    $stmt->execute([$nowIso, $id, $playerHash]);
    return ['ok' => true, 'status' => 200, 'id' => $id, 'player_deleted_at' => $nowIso];
}

/**
 * Deletes a replay row and unlinks its SHA-256 blob on disk if no other row references it.
 */
function ib_delete_replay(PDO $pdo, string $dataDir, string $id): bool {
    if (!preg_match('/^[a-f0-9]{16,32}$/', $id)) {
        return false;
    }
    $txOpen = false;
    try {
        $pdo->exec('BEGIN IMMEDIATE');
        $txOpen = true;
        $sel = $pdo->prepare('SELECT sha256 FROM replays WHERE id = ? LIMIT 1');
        $sel->execute([$id]);
        $sha = $sel->fetchColumn();
        if (!is_string($sha)) {
            $pdo->exec('COMMIT');
            $txOpen = false;
            return false;
        }
        $pdo->prepare('DELETE FROM replays WHERE id = ?')->execute([$id]);
        ib_unlink_unreferenced_blobs($pdo, $dataDir, [$sha]);
        $pdo->exec('COMMIT');
        $txOpen = false;
        return true;
    } catch (Throwable $e) {
        if ($txOpen) {
            try {
                $pdo->exec('ROLLBACK');
            } catch (Throwable $_) {
                // Ignore rollback error
            }
        }
        throw $e;
    }
}

/**
 * Returns aggregate replay storage metrics for admin observability and quota verification.
 */
function ib_replay_storage_stats(PDO $pdo): array {
    $totalRows = (int) $pdo->query('SELECT COUNT(*) FROM replays')->fetchColumn();
    $uniqueBlobs = (int) $pdo->query('SELECT COUNT(DISTINCT sha256) FROM replays')->fetchColumn();
    $uniqueBytes = (int) $pdo->query(
        'SELECT COALESCE(SUM(size_bytes), 0) FROM (SELECT DISTINCT sha256, size_bytes FROM replays)'
    )->fetchColumn();
    $avgBytes = $totalRows > 0
        ? (int) round((float) $pdo->query('SELECT COALESCE(AVG(size_bytes), 0) FROM replays')->fetchColumn())
        : 0;

    return [
        'total_replays' => $totalRows,
        'unique_blobs' => $uniqueBlobs,
        'unique_bytes' => $uniqueBytes,
        'avg_bytes' => $avgBytes,
    ];
}
