-- Migration 010: IBR2 season compatibility hashes, RETRY_SECTOR tick scan, and 3-level trust classification.
-- Adds retry_ticks, tuning_hash, level_hash, season, trust_level, and certified columns to replays
-- along with a composite leaderboard index on (season, trust_level, score DESC).

ALTER TABLE replays ADD COLUMN retry_ticks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE replays ADD COLUMN tuning_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE replays ADD COLUMN level_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE replays ADD COLUMN season TEXT NOT NULL DEFAULT '';
ALTER TABLE replays ADD COLUMN trust_level TEXT NOT NULL DEFAULT 'archive_ghost';
ALTER TABLE replays ADD COLUMN trust_reasons TEXT NOT NULL DEFAULT '';
ALTER TABLE replays ADD COLUMN certified INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_replays_season_trust_score ON replays(season, trust_level, score DESC);
