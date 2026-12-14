-- Migration 009: Transition lifecycle audit columns for centralized IBR2 replays and remote telemetry sessions.
-- Enables server-side verification of canonical S1..S3 scene transitions, binary lifecycle flag scans
-- (skip_ticks, debug_jump_ticks), and production anomaly observability (Policy 1A + 2A + 3A).

ALTER TABLE replays ADD COLUMN run_mode TEXT NOT NULL DEFAULT 'campaign';
ALTER TABLE replays ADD COLUMN transition_valid INTEGER NOT NULL DEFAULT 1;
ALTER TABLE replays ADD COLUMN transition_masks TEXT NOT NULL DEFAULT '';
ALTER TABLE replays ADD COLUMN skipped_ticks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE replays ADD COLUMN debug_jump_ticks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE replays ADD COLUMN transition_anomalies INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_replays_transition_valid ON replays(transition_valid, created_at DESC);

ALTER TABLE sessions ADD COLUMN transition_masks TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN transition_anomalies INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN skipped_transitions INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN last_transition_anomaly TEXT NOT NULL DEFAULT '';
