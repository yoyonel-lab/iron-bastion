-- Migration 007: Exhaustive gameplay session replay metadata index (opaque .replay.json.gz files stored
-- outside web root in sharded YYYY-MM/ subdirectories, 1 GiB default FIFO quota).

CREATE TABLE IF NOT EXISTS session_replays (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    run_index INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    git_sha TEXT NOT NULL DEFAULT '',
    app_version TEXT NOT NULL DEFAULT '',
    seed INTEGER NOT NULL DEFAULT 0,
    total_ticks INTEGER NOT NULL DEFAULT 0,
    keyframes INTEGER NOT NULL DEFAULT 0,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    encoding TEXT NOT NULL DEFAULT 'gzip',
    has_error INTEGER NOT NULL DEFAULT 0,
    outcome TEXT NOT NULL DEFAULT 'PARTIAL',
    rel_path TEXT NOT NULL,
    UNIQUE(session_id, run_index)
);

CREATE INDEX IF NOT EXISTS idx_replays_session ON session_replays(session_id, run_index);
CREATE INDEX IF NOT EXISTS idx_replays_evict ON session_replays(has_error ASC, updated_at ASC);
