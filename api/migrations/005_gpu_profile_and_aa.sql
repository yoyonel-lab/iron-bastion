-- Migration 005: Track classified GPU architecture profile and active AA/Bloom/GI/Water config per session.

ALTER TABLE sessions ADD COLUMN gpu_profile_id TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN gpu_profile_arch TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN gpu_profile_source TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN has_multisampled_rtt INTEGER NOT NULL DEFAULT 0;

ALTER TABLE sessions ADD COLUMN effective_msaa INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN fxaa INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN specular_aa INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sessions ADD COLUMN bloom_mode TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN aniso_active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sessions ADD COLUMN gi_mode INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN water_refl_mode INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_sessions_gpu_profile ON sessions(gpu_profile_id, preset_current);
