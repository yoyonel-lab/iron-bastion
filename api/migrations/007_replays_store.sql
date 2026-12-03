-- Migration 007: Centralized IBR2 binary replay storage metadata, SHA-256 deduplication,
-- per-player opaque identity isolation (zero raw IP), sim_version compatibility, and TTL/quota indexes.

CREATE TABLE IF NOT EXISTS replays (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL UNIQUE,
    session_id TEXT NOT NULL DEFAULT '',
    player_hash TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    file_relpath TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    raw_bytes INTEGER NOT NULL DEFAULT 0,
    is_gzip INTEGER NOT NULL DEFAULT 1,
    app_version TEXT NOT NULL DEFAULT '',
    git_sha TEXT NOT NULL DEFAULT '',
    sim_version INTEGER NOT NULL DEFAULT 1,
    build_hash INTEGER NOT NULL DEFAULT 0,
    seed INTEGER NOT NULL DEFAULT 0,
    sector_id INTEGER NOT NULL DEFAULT 1,
    tick_hz INTEGER NOT NULL DEFAULT 60,
    total_ticks INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    score INTEGER NOT NULL DEFAULT 0,
    outcome TEXT NOT NULL DEFAULT 'UNKNOWN',
    debris_mode TEXT NOT NULL DEFAULT 'desktop',
    device_type TEXT NOT NULL DEFAULT '',
    gpu_profile TEXT NOT NULL DEFAULT '',
    checkpoint_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_replays_player_created ON replays(player_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_replays_created ON replays(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_replays_expires ON replays(expires_at ASC);
CREATE INDEX IF NOT EXISTS idx_replays_sha256 ON replays(sha256);
CREATE INDEX IF NOT EXISTS idx_replays_session ON replays(session_id);
CREATE INDEX IF NOT EXISTS idx_replays_sim_ver ON replays(sim_version, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_replays_outcome ON replays(outcome, created_at DESC);
