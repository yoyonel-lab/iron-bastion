-- Migration 004: Track game build version, Git commit SHA, and deployment release ID per session.

ALTER TABLE sessions ADD COLUMN app_version TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN git_sha TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN release_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_sessions_app_version ON sessions(app_version, git_sha);
