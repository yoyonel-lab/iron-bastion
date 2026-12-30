<?php
declare(strict_types=1);

/**
 * Ensures the persistent off-webroot replays root directory exists (`0700`).
 *
 * @psalm-taint-escape file
 */
function ib_resolve_replays_dir(string $dataDir): string {
    return ib_mkdir_private(rtrim($dataDir, '/') . '/replays', 'Unable to create replays storage directory');
}

function ib_replay_relpath(string $sha256): string {
    if (!preg_match('/^[a-f0-9]{64}$/', $sha256)) throw new InvalidArgumentException('Invalid replay SHA-256 digest');
    return 'replays/' . substr($sha256, 0, 2) . '/' . $sha256 . '.ibr2';
}

/**
 * Resolves the absolute filesystem path for a validated SHA-256 replay blob.
 *
 * @psalm-taint-escape file
 * @psalm-taint-escape ssrf
 */
function ib_replay_abs_path(string $dataDir, string $sha256): string {
    return rtrim($dataDir, '/') . '/' . ib_replay_relpath($sha256);
}

function ib_realpath_in_replays(string $replaysDir, string $targetPath): ?string {
    $realRoot = realpath($replaysDir);
    $realTarget = realpath($targetPath);
    return ($realRoot !== false && $realTarget !== false && str_starts_with($realTarget, rtrim($realRoot, '/') . '/') && is_file($realTarget)) ? $realTarget : null;
}

function ib_safe_unlink_in_replays(string $replaysDir, string $targetPath): bool {
    if (($real = ib_realpath_in_replays($replaysDir, $targetPath)) === null) return false;
    // nosemgrep: php.lang.security.unlink-use
    return @unlink($real);
}

function ib_write_replay_blob_atomic(string $dataDir, string $sha256, string $bytes): array {
    $relpath = ib_replay_relpath($sha256);
    $replaysDir = ib_resolve_replays_dir($dataDir);
    $shardDir = $replaysDir . '/' . substr($sha256, 0, 2);
    $finalPath = ib_replay_abs_path($dataDir, $sha256);
    if (is_file($finalPath)) return ['path' => $finalPath, 'relpath' => $relpath, 'createdBlob' => false];

    $prev = umask(0077);
    try {
        ib_mkdir_private($shardDir, 'Unable to create replay shard directory');
        $tmpPath = $shardDir . '/.tmp_' . bin2hex(random_bytes(8));
        if (@file_put_contents($tmpPath, $bytes, LOCK_EX) !== strlen($bytes)) {
            ib_safe_unlink_in_replays($replaysDir, $tmpPath);
            throw new RuntimeException('Incomplete atomic replay write');
        }
        @chmod($tmpPath, 0600);
        if (is_file($finalPath) || !@rename($tmpPath, $finalPath)) {
            ib_safe_unlink_in_replays($replaysDir, $tmpPath);
            if (is_file($finalPath)) return ['path' => $finalPath, 'relpath' => $relpath, 'createdBlob' => false];
            throw new RuntimeException('Unable to commit atomic replay blob');
        }
    } finally {
        umask($prev);
    }
    return ['path' => $finalPath, 'relpath' => $relpath, 'createdBlob' => true];
}

function ib_resolve_readable_replay_blob(string $dataDir, string $sha256): ?array {
    $real = ib_realpath_in_replays(ib_resolve_replays_dir($dataDir), ib_replay_abs_path($dataDir, $sha256));
    if ($real === null || !is_readable($real)) return null;
    $size = @filesize($real);
    return (is_int($size) && $size > 0) ? ['path' => $real, 'size' => $size] : null;
}

function ib_stream_replay_blob(string $dataDir, string $sha256): bool {
    return ib_resolve_readable_replay_blob($dataDir, $sha256) !== null && readfile(ib_replay_abs_path($dataDir, $sha256)) !== false;
}

function ib_verify_replay_session_write_key(PDO $pdo, string $sessionId, string $writeKey): bool {
    if ($sessionId === '') return true;
    $stmt = $pdo->prepare('SELECT write_key_hash FROM sessions WHERE session_id = ? LIMIT 1');
    $stmt->execute([$sessionId]);
    $existing = $stmt->fetchColumn();
    return (!is_string($existing) || $existing === '') || ($writeKey !== '' && hash_equals($existing, hash('sha256', $writeKey)));
}

function ib_unlink_unreferenced_blobs(PDO $pdo, string $dataDir, array $candidateSha256s): int {
    $unique = array_values(array_unique(array_filter($candidateSha256s, static fn($h): bool => is_string($h) && (bool) preg_match('/^[a-f0-9]{64}$/', $h))));
    if ($unique === []) return 0;
    $replaysDir = ib_resolve_replays_dir($dataDir);
    $check = $pdo->prepare('SELECT COUNT(*) FROM replays WHERE sha256 = ?');
    $removed = 0;
    foreach ($unique as $sha) {
        $check->execute([$sha]);
        if ((int) $check->fetchColumn() === 0 && ib_safe_unlink_in_replays($replaysDir, ib_replay_abs_path($dataDir, $sha))) $removed++;
    }
    return $removed;
}

function ib_prune_replays_in_tx(PDO $pdo, string $dataDir, array $quotas, string $playerHash = '', ?int $now = null): array {
    $nowTs = $now ?? time();
    $candidateShas = [];
    $deletedRows = 0;
    $delOne = $pdo->prepare('DELETE FROM replays WHERE id = ?');
    $deleteRows = static function (array $rows, int $keep = 0, ?int &$rem = null) use ($delOne, &$candidateShas, &$deletedRows): void {
        foreach ($rows as $r) {
            if ($rem !== null && $rem <= $keep) break;
            $delOne->execute([(string) $r['id']]);
            $candidateShas[] = (string) $r['sha256'];
            $deletedRows++;
            if ($rem !== null) $rem--;
        }
    };

    $expSel = $pdo->prepare('SELECT id, sha256 FROM replays WHERE expires_at <= ?');
    $expSel->execute([$nowTs]);
    if (($expRows = $expSel->fetchAll()) !== []) {
        $pdo->prepare('DELETE FROM replays WHERE expires_at <= ?')->execute([$nowTs]);
        $deletedRows += count($expRows);
        array_push($candidateShas, ...array_column($expRows, 'sha256'));
    }

    if ($playerHash !== '') {
        $pSel = $pdo->prepare('SELECT id, sha256 FROM replays WHERE player_hash = ? AND player_deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?');
        $pSel->bindValue(1, $playerHash, PDO::PARAM_STR);
        $pSel->bindValue(2, max(1, (int) ($quotas['maxPerPlayer'] ?? IB_REPLAY_DEFAULT_MAX_PER_PLAYER)), PDO::PARAM_INT);
        $pSel->execute();
        $deleteRows($pSel->fetchAll());
    }

    $maxFiles = max(2, (int) ($quotas['maxFiles'] ?? IB_REPLAY_DEFAULT_MAX_FILES));
    if ((int) $pdo->query('SELECT COUNT(*) FROM replays')->fetchColumn() > $maxFiles) {
        $gSel = $pdo->prepare('SELECT id, sha256 FROM replays ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?');
        $gSel->bindValue(1, $maxFiles, PDO::PARAM_INT);
        $gSel->execute();
        $deleteRows($gSel->fetchAll());
    }

    $maxBytes = max(32768, (int) ($quotas['maxTotalBytes'] ?? IB_REPLAY_DEFAULT_MAX_TOTAL_BYTES));
    $sumSql = 'SELECT COALESCE(SUM(size_bytes), 0) FROM (SELECT DISTINCT sha256, size_bytes FROM replays)';
    for ($i = 0; $i < 200 && (int) $pdo->query($sumSql)->fetchColumn() > $maxBytes; $i++) {
        $oldest = $pdo->query('SELECT id, sha256 FROM replays ORDER BY created_at ASC, id ASC LIMIT 25')->fetchAll();
        $rem = (int) $pdo->query('SELECT COUNT(*) FROM replays')->fetchColumn();
        if ($oldest === [] || $rem <= 1) break;
        $deleteRows($oldest, 1, $rem);
    }

    return ['deletedRows' => $deletedRows, 'unlinkedBlobs' => ib_unlink_unreferenced_blobs($pdo, $dataDir, $candidateShas)];
}

function ib_should_upgrade_replay(array $existing, array $parsedBinary): bool {
    if ((int) ($existing['sector_id'] ?? 0) !== (int) ($parsedBinary['sector_id'] ?? 0)) return false;
    if ((int) ($existing['sim_version'] ?? 0) !== (int) ($parsedBinary['sim_version'] ?? 0)) return false;
    if ((int) ($existing['seed'] ?? 0) !== (int) ($parsedBinary['seed'] ?? 0)) return false;
    $oldOutcome = strtoupper((string) ($existing['outcome'] ?? ''));
    $newOutcome = strtoupper((string) ($parsedBinary['outcome'] ?? ''));
    if (!in_array($newOutcome, ['VICTORY', 'GAME_OVER', 'ABORT', 'INTERRUPTED'], true)) return false;
    if ($oldOutcome === 'GAME_OVER') {
        return (int) ($parsedBinary['total_ticks'] ?? 0) > (int) ($existing['total_ticks'] ?? 0);
    }
    if ($oldOutcome !== 'INTERRUPTED') return false;
    if (in_array($newOutcome, ['VICTORY', 'GAME_OVER', 'ABORT'], true)) return true;
    return (int) ($parsedBinary['total_ticks'] ?? 0) > (int) ($existing['total_ticks'] ?? 0);
}

function ib_store_replay(PDO $pdo, string $dataDir, array $parsedBinary, array $uploadFields, string $rawUploadBytes, array $quotas): array {
    $sha256 = (string) $parsedBinary['sha256'];
    $playerHash = (string) $uploadFields['player_hash'];
    $runId = (string) $uploadFields['run_id'];
    if (!ib_verify_replay_session_write_key($pdo, (string) $uploadFields['session_id'], (string) $uploadFields['write_key'])) {
        return ib_replay_err(403, 'invalid_session_write_key');
    }

    $blob = ib_write_replay_blob_atomic($dataDir, $sha256, $rawUploadBytes);
    $now = time();
    $expiresAt = $now + (max(1, (int) ($quotas['ttlDays'] ?? IB_REPLAY_DEFAULT_TTL_DAYS)) * 86400);
    $gpuProfile = $uploadFields['gpu_profile'] !== '' ? (string) $uploadFields['gpu_profile'] : (string) ($parsedBinary['gpu_profile_meta'] ?? '');

    try {
        $result = ib_tx($pdo, static function () use ($pdo, $dataDir, $parsedBinary, $uploadFields, $quotas, $sha256, $playerHash, $runId, $blob, $now, $expiresAt, $gpuProfile): array {
            $sel = $pdo->prepare('SELECT * FROM replays WHERE run_id = ? LIMIT 1');
            $sel->execute([$runId]);
            if (is_array($existing = $sel->fetch())) {
                if (!hash_equals((string) $existing['player_hash'], $playerHash)) {
                    if ($blob['createdBlob']) ib_unlink_unreferenced_blobs($pdo, $dataDir, [$sha256]);
                    return ib_replay_err(403, 'run_id_conflict');
                }
                if (ib_should_upgrade_replay($existing, $parsedBinary)) {
                    $oldSha = (string) ($existing['sha256'] ?? '');
                    $updFields = [
                        'session_id' => (string) ($uploadFields['session_id'] !== '' ? $uploadFields['session_id'] : ($existing['session_id'] ?? '')),
                        'sha256' => $sha256, 'file_relpath' => $blob['relpath'],
                        'size_bytes' => (int) $parsedBinary['size_bytes'], 'raw_bytes' => (int) $parsedBinary['raw_bytes'], 'is_gzip' => (int) $parsedBinary['is_gzip'],
                        'total_ticks' => (int) $parsedBinary['total_ticks'], 'duration_ms' => (int) $parsedBinary['duration_ms'],
                        'score' => (int) $parsedBinary['score'], 'outcome' => (string) $parsedBinary['outcome'],
                        'device_type' => (string) ($uploadFields['device_type'] !== '' ? $uploadFields['device_type'] : ($existing['device_type'] ?? '')),
                        'gpu_profile' => $gpuProfile !== '' ? $gpuProfile : (string) ($existing['gpu_profile'] ?? ''),
                        'checkpoint_count' => (int) $parsedBinary['checkpoint_count'],
                        'run_mode' => (string) ($parsedBinary['run_mode'] ?? 'campaign'),
                        'transition_valid' => (int) ($parsedBinary['transition_valid'] ?? 1),
                        'transition_masks' => (string) ($parsedBinary['transition_masks'] ?? ''),
                        'skipped_ticks' => (int) ($parsedBinary['skipped_ticks'] ?? 0),
                        'retry_ticks' => (int) ($parsedBinary['retry_ticks'] ?? 0),
                        'debug_jump_ticks' => (int) ($parsedBinary['debug_jump_ticks'] ?? 0),
                        'transition_anomalies' => (int) ($parsedBinary['transition_anomalies'] ?? 0),
                        'tuning_hash' => (string) ($parsedBinary['tuning_hash'] ?? ''),
                        'level_hash' => (string) ($parsedBinary['level_hash'] ?? ''),
                        'season' => (string) ($parsedBinary['season'] ?? ''),
                        'trust_level' => (string) ($parsedBinary['trust_level'] ?? IB_REPLAY_TRUST_ARCHIVE),
                        'trust_reasons' => json_encode($parsedBinary['trust_reasons'] ?? [], JSON_UNESCAPED_SLASHES) ?: '[]',
                        'certified' => (int) ($parsedBinary['certified'] ?? 0),
                        'expires_at' => $expiresAt,
                    ];
                    $setSql = implode(', ', array_map(static fn(string $c): string => "{$c} = :{$c}", array_keys($updFields)));
                    /** @psalm-suppress TaintedSql Column names come from static literal array keys above; values are PDO-bound. */
                    $upd = $pdo->prepare('UPDATE replays SET ' . $setSql . ' WHERE id = :id');
                    $params = [':id' => (string) $existing['id']];
                    foreach ($updFields as $k => $v) $params[':' . $k] = $v;
                    $upd->execute($params);
                    $staleBlobs = ($oldSha !== '' && $oldSha !== $sha256) ? [$oldSha] : [];
                    $updatedRow = array_merge($existing, $updFields);
                    return ['ok' => true, 'status' => 200, 'created' => false, 'upgraded' => true, 'deduped_blob' => !$blob['createdBlob'], 'row' => $updatedRow, 'staleBlobs' => $staleBlobs, 'pruned' => ['deletedRows' => 0, 'unlinkedBlobs' => 0]];
                }
                $staleBlobs = ($blob['createdBlob'] && $sha256 !== (string) ($existing['sha256'] ?? '')) ? [$sha256] : [];
                return ['ok' => true, 'status' => 200, 'created' => false, 'upgraded' => false, 'deduped_blob' => !$blob['createdBlob'], 'row' => $existing, 'staleBlobs' => $staleBlobs, 'pruned' => ['deletedRows' => 0, 'unlinkedBlobs' => 0]];
            }
            $row = [
                'id' => bin2hex(random_bytes(12)), 'run_id' => $runId, 'session_id' => (string) $uploadFields['session_id'],
                'player_hash' => $playerHash, 'sha256' => $sha256, 'file_relpath' => $blob['relpath'],
                'size_bytes' => (int) $parsedBinary['size_bytes'], 'raw_bytes' => (int) $parsedBinary['raw_bytes'], 'is_gzip' => (int) $parsedBinary['is_gzip'],
                'app_version' => (string) $parsedBinary['app_version'], 'git_sha' => (string) $parsedBinary['git_sha'], 'sim_version' => (int) $parsedBinary['sim_version'],
                'build_hash' => (int) $parsedBinary['build_hash'], 'seed' => (int) $parsedBinary['seed'], 'sector_id' => (int) $parsedBinary['sector_id'],
                'tick_hz' => (int) $parsedBinary['tick_hz'], 'total_ticks' => (int) $parsedBinary['total_ticks'], 'duration_ms' => (int) $parsedBinary['duration_ms'],
                'score' => (int) $parsedBinary['score'], 'outcome' => (string) $parsedBinary['outcome'], 'debris_mode' => (string) $parsedBinary['debris_mode'],
                'device_type' => (string) $uploadFields['device_type'], 'gpu_profile' => $gpuProfile, 'checkpoint_count' => (int) $parsedBinary['checkpoint_count'],
                'run_mode' => (string) ($parsedBinary['run_mode'] ?? 'campaign'), 'transition_valid' => (int) ($parsedBinary['transition_valid'] ?? 1),
                'transition_masks' => (string) ($parsedBinary['transition_masks'] ?? ''), 'skipped_ticks' => (int) ($parsedBinary['skipped_ticks'] ?? 0),
                'retry_ticks' => (int) ($parsedBinary['retry_ticks'] ?? 0),
                'debug_jump_ticks' => (int) ($parsedBinary['debug_jump_ticks'] ?? 0), 'transition_anomalies' => (int) ($parsedBinary['transition_anomalies'] ?? 0),
                'tuning_hash' => (string) ($parsedBinary['tuning_hash'] ?? ''), 'level_hash' => (string) ($parsedBinary['level_hash'] ?? ''),
                'season' => (string) ($parsedBinary['season'] ?? ''),
                'trust_level' => (string) ($parsedBinary['trust_level'] ?? IB_REPLAY_TRUST_ARCHIVE),
                'trust_reasons' => json_encode($parsedBinary['trust_reasons'] ?? [], JSON_UNESCAPED_SLASHES) ?: '[]',
                'certified' => (int) ($parsedBinary['certified'] ?? 0),
                'created_at' => gmdate('Y-m-d\TH:i:s\Z', $now), 'expires_at' => $expiresAt,
            ];
            $cols = array_keys($row);
            /** @psalm-suppress TaintedSql Column names come from static literal array keys above; values are PDO-bound. */
            $ins = $pdo->prepare('INSERT INTO replays (' . implode(', ', $cols) . ') VALUES (:' . implode(', :', $cols) . ')');
            $params = [];
            foreach ($row as $k => $v) $params[':' . $k] = $v;
            $ins->execute($params);
            $pruned = ib_prune_replays_in_tx($pdo, $dataDir, $quotas, $playerHash, $now);
            return ['ok' => true, 'status' => 201, 'created' => true, 'upgraded' => false, 'deduped_blob' => !$blob['createdBlob'], 'row' => $row, 'pruned' => $pruned];
        });
    } catch (Throwable $e) {
        if ($blob['createdBlob']) ib_unlink_unreferenced_blobs($pdo, $dataDir, [$sha256]);
        throw $e;
    }
    if (!empty($result['staleBlobs'])) {
        $unlinked = ib_unlink_unreferenced_blobs($pdo, $dataDir, $result['staleBlobs']);
        if (isset($result['pruned']['unlinkedBlobs'])) $result['pruned']['unlinkedBlobs'] += $unlinked;
    }
    if (!empty($result['pruned']['deletedRows'])) $pdo->exec('PRAGMA incremental_vacuum(100);');
    return $result;
}

function ib_format_replay_row(array $row, bool $isAdmin): array {
    $trustLevel = (string) ($row['trust_level'] ?? IB_REPLAY_TRUST_ARCHIVE);
    $certifiedInt = (int) ($row['certified'] ?? 0) === 1 ? 1 : 0;
    $out = [
        'id' => (string) $row['id'], 'run_id' => (string) $row['run_id'], 'session_id' => (string) ($row['session_id'] ?? ''),
        'sha256' => (string) $row['sha256'], 'size_bytes' => (int) $row['size_bytes'], 'raw_bytes' => (int) ($row['raw_bytes'] ?? 0),
        'is_gzip' => (int) ($row['is_gzip'] ?? 1) === 1, 'app_version' => (string) ($row['app_version'] ?? ''),
        'git_sha' => (string) ($row['git_sha'] ?? ''), 'sim_version' => (int) ($row['sim_version'] ?? 1),
        'build_hash' => (int) ($row['build_hash'] ?? 0), 'seed' => (int) ($row['seed'] ?? 0), 'sector_id' => (int) ($row['sector_id'] ?? 1),
        'tick_hz' => (int) ($row['tick_hz'] ?? 60), 'total_ticks' => (int) ($row['total_ticks'] ?? 0),
        'duration_ms' => (int) ($row['duration_ms'] ?? 0), 'score' => (int) ($row['score'] ?? 0),
        'outcome' => (string) ($row['outcome'] ?? 'UNKNOWN'), 'debris_mode' => (string) ($row['debris_mode'] ?? 'desktop'),
        'device_type' => (string) ($row['device_type'] ?? ''), 'gpu_profile' => (string) ($row['gpu_profile'] ?? ''),
        'checkpoint_count' => (int) ($row['checkpoint_count'] ?? 0),
        'run_mode' => (string) ($row['run_mode'] ?? 'campaign'), 'transition_valid' => (int) ($row['transition_valid'] ?? 1) === 1,
        'transition_masks' => (string) ($row['transition_masks'] ?? ''), 'skipped_ticks' => (int) ($row['skipped_ticks'] ?? 0),
        'retry_ticks' => (int) ($row['retry_ticks'] ?? 0),
        'debug_jump_ticks' => (int) ($row['debug_jump_ticks'] ?? 0), 'transition_anomalies' => (int) ($row['transition_anomalies'] ?? 0),
        'tuning_hash' => (string) ($row['tuning_hash'] ?? ''), 'level_hash' => (string) ($row['level_hash'] ?? ''),
        'season' => (string) ($row['season'] ?? ''), 'trust_level' => $trustLevel,
        'trust_reasons' => (static function (mixed $raw): array {
            if (is_array($raw)) return array_values(array_map('strval', $raw));
            $decoded = is_string($raw) && $raw !== '' ? json_decode($raw, true) : null;
            return is_array($decoded) ? array_values(array_map('strval', $decoded)) : [];
        })($row['trust_reasons'] ?? ''),
        'certified' => $certifiedInt === 1,
        'certification_badge' => ib_replay_certification_badge($trustLevel, $certifiedInt),
        'created_at' => (string) $row['created_at'], 'expires_at' => (int) ($row['expires_at'] ?? 0),
    ];
    if ($isAdmin) {
        $delAt = $row['player_deleted_at'] ?? null;
        $out += ['player_id_short' => substr((string) ($row['player_hash'] ?? ''), 0, 10), 'file_relpath' => (string) ($row['file_relpath'] ?? ''), 'player_deleted_at' => (is_string($delAt) && $delAt !== '') ? $delAt : null];
    }
    return $out;
}

function ib_list_replays(PDO $pdo, array $filters, int $limit = 50, int $offset = 0, bool $isAdmin = false): array {
    $where = ['expires_at > ?'];
    $params = [time()];
    if (!$isAdmin) {
        $pHash = (string) ($filters['player_hash'] ?? '');
        if (!preg_match('/^[a-f0-9]{64}$/', $pHash)) return ['replays' => [], 'total' => 0, 'limit' => $limit, 'offset' => $offset];
        array_push($where, 'player_hash = ?', 'player_deleted_at IS NULL');
        $params[] = $pHash;
        $cap = max(1, min(IB_REPLAY_DEFAULT_MAX_PER_PLAYER, $limit));
    } else {
        $cap = max(1, min(200, $limit));
        $pfx = strtolower(trim((string) ($filters['player_prefix'] ?? '')));
        if ($pfx !== '' && preg_match('/^[a-f0-9]{2,64}$/', $pfx)) { $where[] = "player_hash LIKE ? ESCAPE '\\'"; $params[] = ib_escape_like($pfx) . '%'; }
        $vis = strtolower(trim((string) ($filters['visibility'] ?? '')));
        if ($vis === 'active') $where[] = 'player_deleted_at IS NULL';
        elseif ($vis === 'hidden') $where[] = 'player_deleted_at IS NOT NULL';
    }

    foreach (['app_version' => 32, 'gpu_profile' => 24, 'session_id' => 64] as $col => $maxLen) {
        if (!empty($filters[$col])) { $where[] = $col . ' = ?'; $params[] = ib_clean_str((string) $filters[$col], $maxLen); }
    }
    if (!empty($filters['outcome']) && preg_match('/^[A-Z0-9_]{1,24}$/', $out = strtoupper(ib_clean_str((string) $filters['outcome'], 24)))) { $where[] = 'outcome = ?'; $params[] = $out; }
    if (!empty($filters['device_type']) && in_array($filters['device_type'], ['mobile', 'tablet', 'desktop'], true)) { $where[] = 'device_type = ?'; $params[] = (string) $filters['device_type']; }
    foreach ([['sim_version', 'sim_version = ?', 1, 9999], ['sector_id', 'sector_id = ?', 1, IB_REPLAY_MAX_SECTOR_ID], ['min_score', 'score >= ?', 1, PHP_INT_MAX]] as [$k, $clause, $min, $max]) {
        if (isset($filters[$k]) && is_numeric($filters[$k]) && ($v = (int) $filters[$k]) >= $min && $v <= $max) { $where[] = $clause; $params[] = $v; }
    }
    if (isset($filters['days']) && is_numeric($filters['days']) && (int) $filters['days'] > 0) {
        $where[] = 'created_at >= ?';
        $params[] = gmdate('Y-m-d\TH:i:s\Z', time() - min(365, (int) $filters['days']) * 86400);
    }
    if (!empty($filters['q'])) {
        $qCols = ['id', 'run_id', 'session_id', 'git_sha', 'gpu_profile', 'app_version'];
        $where[] = '(' . implode(' OR ', array_map(static fn(string $c): string => "{$c} LIKE ? ESCAPE '\\'", $qCols)) . ')';
        array_push($params, ...array_fill(0, count($qCols), '%' . ib_escape_like(ib_clean_str((string) $filters['q'], 64)) . '%'));
    }

    $whereSql = ' WHERE ' . implode(' AND ', $where);
    $safeOffset = max(0, $offset);
    $orderSql = match (strtolower(trim((string) ($filters['sort'] ?? 'newest')))) {
        'oldest' => 'created_at ASC, id ASC',
        'score_desc' => 'score DESC, created_at DESC, id DESC',
        'duration_desc' => 'duration_ms DESC, created_at DESC, id DESC',
        'size_desc' => 'size_bytes DESC, created_at DESC, id DESC',
        default => 'created_at DESC, id DESC',
    };
    $cntStmt = $pdo->prepare('SELECT COUNT(*) FROM replays' . $whereSql);
    $cntStmt->execute($params);
    $total = (int) $cntStmt->fetchColumn();

    $stmt = $pdo->prepare('SELECT * FROM replays' . $whereSql . ' ORDER BY ' . $orderSql . ' LIMIT ? OFFSET ?');
    foreach ($params as $i => $p) $stmt->bindValue($i + 1, $p);
    $stmt->bindValue(count($params) + 1, $cap, PDO::PARAM_INT);
    $stmt->bindValue(count($params) + 2, $safeOffset, PDO::PARAM_INT);
    $stmt->execute();
    return ['replays' => array_map(static fn(array $r): array => ib_format_replay_row($r, $isAdmin), $stmt->fetchAll()), 'total' => $total, 'limit' => $cap, 'offset' => $safeOffset];
}

function ib_list_replay_filter_options(PDO $pdo): array {
    $now = time();
    $q = static function (string $sql) use ($pdo, $now): array { $s = $pdo->prepare($sql); $s->execute([$now]); return $s->fetchAll(PDO::FETCH_COLUMN); };
    $appVersions = array_values(array_map('strval', $q('SELECT DISTINCT app_version FROM replays WHERE expires_at > ? AND app_version != ""')));
    usort($appVersions, static fn(string $a, string $b): int => version_compare($b, $a));
    return [
        'app_versions' => $appVersions,
        'sim_versions' => array_values(array_map('intval', $q('SELECT DISTINCT sim_version FROM replays WHERE expires_at > ? ORDER BY sim_version DESC'))),
        'gpu_profiles' => array_values(array_map('strval', $q('SELECT DISTINCT gpu_profile FROM replays WHERE expires_at > ? AND gpu_profile != "" ORDER BY gpu_profile ASC'))),
        'outcomes' => array_values(array_map('strval', $q('SELECT DISTINCT outcome FROM replays WHERE expires_at > ? AND outcome != "" ORDER BY outcome ASC'))),
    ];
}

function ib_get_replay_by_id(PDO $pdo, string $id): ?array {
    if (!preg_match('/^[a-f0-9]{16,32}$/', $id)) return null;
    $stmt = $pdo->prepare('SELECT * FROM replays WHERE id = ? LIMIT 1');
    $stmt->execute([$id]);
    return is_array($row = $stmt->fetch()) ? $row : null;
}

function ib_soft_delete_replay_for_player(PDO $pdo, string $id, string $playerHash): array {
    if (!preg_match('/^[a-f0-9]{16,32}$/', $id) || !preg_match('/^[a-f0-9]{64}$/', $playerHash)) return ib_replay_err(400, 'invalid_id');
    if (($row = ib_get_replay_by_id($pdo, $id)) === null) return ib_replay_err(404, 'not_found');
    if (!hash_equals((string) $row['player_hash'], $playerHash)) return ib_replay_err(403, 'forbidden');
    $existingDel = $row['player_deleted_at'] ?? null;
    if (is_string($existingDel) && $existingDel !== '') return ['ok' => true, 'status' => 200, 'id' => $id, 'player_deleted_at' => $existingDel];
    $nowIso = gmdate('Y-m-d\TH:i:s\Z');
    $pdo->prepare('UPDATE replays SET player_deleted_at = ? WHERE id = ? AND player_hash = ?')->execute([$nowIso, $id, $playerHash]);
    return ['ok' => true, 'status' => 200, 'id' => $id, 'player_deleted_at' => $nowIso];
}

function ib_delete_replay(PDO $pdo, string $dataDir, string $id): bool {
    if (!preg_match('/^[a-f0-9]{16,32}$/', $id)) return false;
    return ib_tx($pdo, static function () use ($pdo, $dataDir, $id): bool {
        $sel = $pdo->prepare('SELECT sha256 FROM replays WHERE id = ? LIMIT 1');
        $sel->execute([$id]);
        if (!is_string($sha = $sel->fetchColumn())) return false;
        $pdo->prepare('DELETE FROM replays WHERE id = ?')->execute([$id]);
        ib_unlink_unreferenced_blobs($pdo, $dataDir, [$sha]);
        return true;
    });
}

function ib_replay_storage_stats(PDO $pdo): array {
    $agg = $pdo->query('SELECT COUNT(*) AS n, COUNT(DISTINCT sha256) AS u, COALESCE(AVG(size_bytes), 0) AS avg_b FROM replays')->fetch() ?: [];
    $total = (int) ($agg['n'] ?? 0);
    return [
        'total_replays' => $total,
        'unique_blobs' => (int) ($agg['u'] ?? 0),
        'unique_bytes' => (int) $pdo->query('SELECT COALESCE(SUM(size_bytes), 0) FROM (SELECT DISTINCT sha256, size_bytes FROM replays)')->fetchColumn(),
        'avg_bytes' => $total > 0 ? (int) round((float) ($agg['avg_b'] ?? 0)) : 0,
    ];
}
