-- Migration 002: Enriched browser, CPU arch, WebGL2 caps, network, battery, and JS heap columns.

ALTER TABLE sessions ADD COLUMN browser_version TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN cpu_arch TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN gl_max_samples INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN gl_aniso_max INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN gl_float_rt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN net_type TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN net_rtt_ms INTEGER;
ALTER TABLE sessions ADD COLUMN battery_pct INTEGER;
ALTER TABLE sessions ADD COLUMN battery_charging INTEGER;
ALTER TABLE sessions ADD COLUMN js_heap_mb REAL;
