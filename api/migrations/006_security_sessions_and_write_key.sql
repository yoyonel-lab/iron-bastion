-- Migration 006: Revocable server-side dashboard sessions, per-session telemetry write-key guard,
-- atomic per-scope rate-limit expiry, and filter indexes.

ALTER TABLE sessions ADD COLUMN write_key_hash TEXT NOT NULL DEFAULT '';

ALTER TABLE rate_limit ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS dash_sessions (
    id_hash TEXT PRIMARY KEY,
    csrf_token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dash_sessions_expires ON dash_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_outcome ON sessions(last_outcome, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_preset ON sessions(preset_current, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_git_sha ON sessions(git_sha, last_seen_at DESC);
