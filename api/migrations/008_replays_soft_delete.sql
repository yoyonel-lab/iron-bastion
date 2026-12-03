-- Migration 008: Player-side soft-delete (`player_deleted_at`) so user deletions hide runs
-- from their own My Replays list while preserving every uploaded IBR2 binary for Admin observability.

ALTER TABLE replays ADD COLUMN player_deleted_at TEXT DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_replays_player_visible
    ON replays(player_hash, player_deleted_at, created_at DESC);
