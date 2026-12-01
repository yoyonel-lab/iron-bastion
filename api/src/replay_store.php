<?php
declare(strict_types=1);

/**
 * Hardened opaque file storage & SQLite metadata index for gameplay session replays.
 * - Verifies per-session `writeKey` against `sessions.write_key_hash` (fail-closed)
 * - Never decompresses untrusted gzip payloads server-side (Zip-Bomb immune)
 * - Shards files into `replays/YYYY-MM/` to avoid ext4 directory inode pressure
 * - Enforces configurable disk quota (default 1 GiB) with FIFO eviction preserving error runs
 */

const IB_REPLAY_MAX_UPLOAD_BYTES = 65536;
const IB_REPLAY_DEFAULT_QUOTA_BYTES = 1073741824; // 1 GiB (~175,000 runs @ 6 KB gzip)
const IB_REPLAY_MAX_RUN_INDEX = 19;

function ib_replays_root_dir(string $dataDir): string {
    $dir = rtrim($dataDir, '/') . '/replays';
    if (!is_dir($dir)) {
        $prev = umask(0077);
        try {
            if (!@mkdir($dir, 0700, true) && !is_dir($dir)) {
                throw new RuntimeException('Unable to create replays storage directory');
            }
        } finally {
            umask($prev);
        }
    }
    return $dir;
}

function ib_replay_quota_bytes(): int {
    $env = getenv('IB_REPLAY_MAX_BYTES');
    if (is_string($env) && is_numeric(trim($env))) {
        $v = (int) trim($env);
        return max(1024 * 64, min(10 * 1073741824, $v));
    }
    return IB_REPLAY_DEFAULT_QUOTA_BYTES;
}

function ib_is_valid_replay_rel_path(string $relPath): bool {
    return (bool) preg_match('#^[0-9]{4}-[0-9]{2}/[a-zA-Z0-9_-]{8,64}_r[0-9]{1,2}\.replay\.json(\.gz)?$#', $relPath);
}

/**
 * Validates raw bytes against declared encoding without inflating gzip streams.
 */
function ib_validate_replay_blob(string $rawBytes, string $encoding): bool {
    $len = strlen($rawBytes);
    if ($len < 2 || $len > IB_REPLAY_MAX_UPLOAD_BYTES) {
        return false;
    }
    if ($encoding === 'gzip') {
        return $rawBytes[0] === "\x1f" && $rawBytes[1] === "\x8b";
    }
    if ($encoding === 'json') {
        $trimmed = ltrim($rawBytes);
        return $trimmed !== '' && $trimmed[0] === '{';
    }
    return false;
}

function ib_prune_replay_quota(PDO $pdo, string $replaysRoot, int $quotaBytes): int {
    $total = (int) $pdo->query('SELECT COALESCE(SUM(size_bytes), 0) FROM session_replays')->fetchColumn();
    if ($total <= $quotaBytes) {
        return 0;
    }
    $removed = 0;
    $stmt = $pdo->query(
        'SELECT id, size_bytes, rel_path FROM session_replays ORDER BY has_error ASC, updated_at ASC LIMIT 250'
    );
    $rows = $stmt ? $stmt->fetchAll() : [];
    $del = $pdo->prepare('DELETE FROM session_replays WHERE id = ?');
    $rootReal = realpath($replaysRoot);

    foreach ($rows as $r) {
        if ($total <= $quotaBytes) {
            break;
        }
        $rel = (string) $r['rel_path'];
        if ($rootReal !== false && ib_is_valid_replay_rel_path($rel)) {
            $abs = realpath($rootReal . '/' . $rel);
            if ($abs !== false && strpos($abs, $rootReal . '/') === 0 && is_file($abs)) {
                @unlink($abs);
            }
        }
        $del->execute([(int) $r['id']]);
        $total -= (int) $r['size_bytes'];
        $removed++;
    }
    return $removed;
}

/**
 * Stores a validated opaque session replay file and upserts its SQLite metadata row.
 * Returns false if session does not exist or `writeKey` does not match `sessions.write_key_hash`.
 */
function ib_store_session_replay(PDO $pdo, string $dataDir, array $meta, string $rawBytes): bool {
    $sessionId = (string) ($meta['session_id'] ?? '');
    $writeKey = (string) ($meta['write_key'] ?? '');
    if (
        !preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $sessionId)
        || !preg_match('/^[a-zA-Z0-9_-]{16,64}$/', $writeKey)
    ) {
        return false;
    }

    $chk = $pdo->prepare('SELECT write_key_hash FROM sessions WHERE session_id = ? LIMIT 1');
    $chk->execute([$sessionId]);
    $storedHash = $chk->fetchColumn();
    if (!is_string($storedHash) || $storedHash === '') {
        return false;
    }
    if (!hash_equals($storedHash, hash('sha256', $writeKey))) {
        return false;
    }

    $encoding = ($meta['encoding'] ?? 'gzip') === 'json' ? 'json' : 'gzip';
    if (!ib_validate_replay_blob($rawBytes, $encoding)) {
        return false;
    }

    $runIndex = max(0, min(IB_REPLAY_MAX_RUN_INDEX, (int) ($meta['run_index'] ?? 0)));
    $replaysRoot = ib_replays_root_dir($dataDir);
    $monthShard = gmdate('Y-m');
    $ext = $encoding === 'gzip' ? '.replay.json.gz' : '.replay.json';
    $fileName = $sessionId . '_r' . $runIndex . $ext;
    $relPath = $monthShard . '/' . $fileName;

    // Remove previous file if encoding or shard changed for the same (session_id, run_index)
    $prevStmt = $pdo->prepare('SELECT rel_path FROM session_replays WHERE session_id = ? AND run_index = ? LIMIT 1');
    $prevStmt->execute([$sessionId, $runIndex]);
    $prevRel = $prevStmt->fetchColumn();
    if (is_string($prevRel) && $prevRel !== '' && $prevRel !== $relPath && ib_is_valid_replay_rel_path($prevRel)) {
        $oldAbs = $replaysRoot . '/' . $prevRel;
        if (is_file($oldAbs)) {
            @unlink($oldAbs);
        }
    }

    $shardDir = $replaysRoot . '/' . $monthShard;
    $prevUmask = umask(0077);
    try {
        if (!is_dir($shardDir) && !@mkdir($shardDir, 0700, true) && !is_dir($shardDir)) {
            throw new RuntimeException('Unable to create replay shard directory');
        }
        $targetPath = $shardDir . '/' . $fileName;
        $tmpPath = $shardDir . '/.tmp_' . bin2hex(random_bytes(8));
        if (file_put_contents($tmpPath, $rawBytes, LOCK_EX) === false) {
            @unlink($tmpPath);
            throw new RuntimeException('Failed to write replay blob');
        }
        @chmod($tmpPath, 0600);
        if (!@rename($tmpPath, $targetPath)) {
            @unlink($tmpPath);
            throw new RuntimeException('Failed to commit replay blob');
        }
    } finally {
        umask($prevUmask);
    }

    $nowIso = gmdate('Y-m-d\TH:i:s\Z');
    $sizeBytes = strlen($rawBytes);
    $pdo->prepare(
        'INSERT INTO session_replays (
            session_id, run_index, created_at, updated_at, git_sha, app_version,
            seed, total_ticks, keyframes, size_bytes, encoding, has_error, outcome, rel_path
         ) VALUES (
            :sid, :ridx, :now, :now, :sha, :ver,
            :seed, :ticks, :kf, :sz, :enc, :err, :out, :rel
         )
         ON CONFLICT(session_id, run_index) DO UPDATE SET
            updated_at = excluded.updated_at,
            git_sha = CASE WHEN excluded.git_sha != "" THEN excluded.git_sha ELSE session_replays.git_sha END,
            app_version = CASE WHEN excluded.app_version != "" THEN excluded.app_version ELSE session_replays.app_version END,
            seed = excluded.seed,
            total_ticks = MAX(session_replays.total_ticks, excluded.total_ticks),
            keyframes = excluded.keyframes,
            size_bytes = excluded.size_bytes,
            encoding = excluded.encoding,
            has_error = MAX(session_replays.has_error, excluded.has_error),
            outcome = excluded.outcome,
            rel_path = excluded.rel_path'
    )->execute([
        ':sid' => $sessionId,
        ':ridx' => $runIndex,
        ':now' => $nowIso,
        ':sha' => ib_clean_str($meta['git_sha'] ?? '', 16),
        ':ver' => ib_clean_str($meta['app_version'] ?? '', 32),
        ':seed' => max(0, (int) ($meta['seed'] ?? 0)),
        ':ticks' => max(0, min(10000000, (int) ($meta['total_ticks'] ?? 0))),
        ':kf' => max(0, min(100000, (int) ($meta['keyframes'] ?? 0))),
        ':sz' => $sizeBytes,
        ':enc' => $encoding,
        ':err' => !empty($meta['has_error']) ? 1 : 0,
        ':out' => ib_clean_str($meta['outcome'] ?? 'PARTIAL', 24) ?: 'PARTIAL',
        ':rel' => $relPath,
    ]);

    ib_prune_replay_quota($pdo, $replaysRoot, ib_replay_quota_bytes());
    return true;
}

function ib_list_session_replays(PDO $pdo, string $sessionId = '', int $limit = 200): array {
    $safeLimit = max(1, min(1000, $limit));
    if ($sessionId !== '') {
        $stmt = $pdo->prepare(
            'SELECT id, session_id, run_index, created_at, updated_at, git_sha, app_version,
                    seed, total_ticks, keyframes, size_bytes, encoding, has_error, outcome
             FROM session_replays WHERE session_id = ? ORDER BY run_index ASC LIMIT ' . $safeLimit
        );
        $stmt->execute([$sessionId]);
        return $stmt->fetchAll();
    }
    $stmt = $pdo->query(
        'SELECT id, session_id, run_index, created_at, updated_at, git_sha, app_version,
                seed, total_ticks, keyframes, size_bytes, encoding, has_error, outcome
         FROM session_replays ORDER BY updated_at DESC LIMIT ' . $safeLimit
    );
    return $stmt ? $stmt->fetchAll() : [];
}

/** Batch-fetches replay metadata for a list of session IDs (single query, zero N+1). */
function ib_list_replays_for_sessions(PDO $pdo, array $sessionIds): array {
    $clean = array_values(array_unique(array_filter($sessionIds, fn($s) => is_string($s) && $s !== '')));
    if (!$clean) {
        return [];
    }
    $placeholders = implode(',', array_fill(0, count($clean), '?'));
    $stmt = $pdo->prepare(
        'SELECT id, session_id, run_index, updated_at, git_sha, app_version,
                seed, total_ticks, keyframes, size_bytes, encoding, has_error, outcome
         FROM session_replays WHERE session_id IN (' . $placeholders . ') ORDER BY run_index ASC'
    );
    $stmt->execute($clean);
    $grouped = [];
    foreach ($stmt->fetchAll() as $r) {
        $grouped[(string) $r['session_id']][] = $r;
    }
    return $grouped;
}

function ib_replay_storage_summary(PDO $pdo): array {
    $row = $pdo->query(
        'SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total_bytes FROM session_replays'
    )->fetch();
    return [
        'count' => (int) ($row['cnt'] ?? 0),
        'total_bytes' => (int) ($row['total_bytes'] ?? 0),
    ];
}

/**
 * Resolves a replay record and validated absolute path inside `replays/` for authenticated download.
 */
function ib_resolve_replay_download(PDO $pdo, string $dataDir, int $replayId): ?array {
    if ($replayId <= 0) {
        return null;
    }
    $stmt = $pdo->prepare(
        'SELECT id, session_id, run_index, encoding, size_bytes, rel_path FROM session_replays WHERE id = ? LIMIT 1'
    );
    $stmt->execute([$replayId]);
    $row = $stmt->fetch();
    if (!$row) {
        return null;
    }
    $rel = (string) $row['rel_path'];
    if (!ib_is_valid_replay_rel_path($rel)) {
        return null;
    }
    $rootReal = realpath(rtrim($dataDir, '/') . '/replays');
    if ($rootReal === false) {
        return null;
    }
    $abs = realpath($rootReal . '/' . $rel);
    if ($abs === false || strpos($abs, $rootReal . '/') !== 0 || !is_file($abs) || !is_readable($abs)) {
        return null;
    }
    return [
        'abs_path' => $abs,
        'download_name' => basename($rel),
        'encoding' => (string) $row['encoding'],
        'size_bytes' => (int) filesize($abs),
    ];
}

function ib_stream_replay_download(PDO $pdo, string $dataDir, int $replayId): bool {
    $dl = ib_resolve_replay_download($pdo, $dataDir, $replayId);
    if ($dl === null) {
        return false;
    }
    $fp = fopen($dl['abs_path'], 'rb');
    if ($fp === false) {
        return false;
    }
    $mime = $dl['encoding'] === 'gzip' ? 'application/gzip' : 'application/json; charset=utf-8';
    header('Content-Type: ' . $mime);
    header('Content-Disposition: attachment; filename="' . $dl['download_name'] . '"');
    header('Content-Length: ' . (string) $dl['size_bytes']);
    fpassthru($fp);
    fclose($fp);
    return true;
}

function ib_export_replays_json(array $replays): void {
    header('Content-Type: application/json; charset=utf-8');
    $flags = JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT;
    $out = fopen('php://output', 'w');
    if ($out !== false) {
        fwrite($out, (string) json_encode(['count' => count($replays), 'replays' => $replays], $flags));
        fclose($out);
    }
}
