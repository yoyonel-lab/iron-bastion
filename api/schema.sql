-- Iron Bastion anonymous telemetry SQLite schema (WAL mode).
-- Loaded once when initializing a new database (not executed on every request).

CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    beacons INTEGER NOT NULL DEFAULT 1,
    last_reason TEXT NOT NULL DEFAULT '',
    ref TEXT NOT NULL DEFAULT '',

    device_type TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL DEFAULT '',
    platform_version TEXT NOT NULL DEFAULT '',
    device_model TEXT NOT NULL DEFAULT '',
    browser TEXT NOT NULL DEFAULT '',
    gpu_vendor TEXT NOT NULL DEFAULT '',
    gpu_renderer TEXT NOT NULL DEFAULT '',
    has_gpu_timer INTEGER NOT NULL DEFAULT 0,
    has_parallel_compile INTEGER NOT NULL DEFAULT 0,
    max_texture_size INTEGER NOT NULL DEFAULT 0,
    screen_w INTEGER NOT NULL DEFAULT 0,
    screen_h INTEGER NOT NULL DEFAULT 0,
    viewport_w INTEGER NOT NULL DEFAULT 0,
    viewport_h INTEGER NOT NULL DEFAULT 0,
    dpr REAL NOT NULL DEFAULT 1,
    fbo_w INTEGER NOT NULL DEFAULT 0,
    fbo_h INTEGER NOT NULL DEFAULT 0,
    orientation TEXT NOT NULL DEFAULT '',
    cpu_cores INTEGER NOT NULL DEFAULT 0,
    device_memory_gb REAL,
    coarse_pointer INTEGER NOT NULL DEFAULT 0,

    preset_init TEXT NOT NULL DEFAULT '',
    preset_current TEXT NOT NULL DEFAULT '',
    res_scale_init INTEGER NOT NULL DEFAULT 100,
    res_scale_current INTEGER NOT NULL DEFAULT 100,
    res_scale_min INTEGER NOT NULL DEFAULT 100,
    res_scale_drops INTEGER NOT NULL DEFAULT 0,
    dpr_cap TEXT NOT NULL DEFAULT '',
    msaa INTEGER NOT NULL DEFAULT 0,
    static_shadow_mode INTEGER NOT NULL DEFAULT 0,
    fps_floor INTEGER NOT NULL DEFAULT 0,
    auto_fire INTEGER NOT NULL DEFAULT 0,

    boot_gfx_ms REAL,
    boot_world_ms REAL,
    boot_menu_ms REAL,
    boot_wave2_ms REAL,
    boot_first_play_ms REAL,

    perf_scope TEXT NOT NULL DEFAULT 'attract',
    frames INTEGER NOT NULL DEFAULT 0,
    fps_avg REAL NOT NULL DEFAULT 0,
    fps_median REAL NOT NULL DEFAULT 0,
    fps_low1 REAL NOT NULL DEFAULT 0,
    fps_low01 REAL NOT NULL DEFAULT 0,
    avg_dt_ms REAL NOT NULL DEFAULT 0,
    max_dt_ms REAL NOT NULL DEFAULT 0,
    spikes_50ms INTEGER NOT NULL DEFAULT 0,
    spikes_100ms INTEGER NOT NULL DEFAULT 0,
    cpu_sim_avg_ms REAL NOT NULL DEFAULT 0,
    cpu_sim_max_ms REAL NOT NULL DEFAULT 0,
    cpu_prep_avg_ms REAL NOT NULL DEFAULT 0,
    cpu_sub_avg_ms REAL NOT NULL DEFAULT 0,
    gpu_avg_ms REAL,
    gpu_max_ms REAL,
    draw_calls_avg REAL NOT NULL DEFAULT 0,
    triangles_avg INTEGER NOT NULL DEFAULT 0,
    buckets_json TEXT NOT NULL DEFAULT '[]',

    page_sec REAL NOT NULL DEFAULT 0,
    playing_sec REAL NOT NULL DEFAULT 0,
    runs_started INTEGER NOT NULL DEFAULT 0,
    retries INTEGER NOT NULL DEFAULT 0,
    max_level INTEGER NOT NULL DEFAULT 0,
    max_phase INTEGER NOT NULL DEFAULT 0,
    max_fsm_state TEXT NOT NULL DEFAULT '',
    best_score INTEGER NOT NULL DEFAULT 0,
    last_score INTEGER NOT NULL DEFAULT 0,
    last_outcome TEXT NOT NULL DEFAULT 'ATTRACT_ONLY',
    inputs_csv TEXT NOT NULL DEFAULT '',
    photo_opened INTEGER NOT NULL DEFAULT 0,
    settings_opened INTEGER NOT NULL DEFAULT 0,
    enemies_killed INTEGER NOT NULL DEFAULT 0,
    bosses_defeated INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,

    audio_state TEXT NOT NULL DEFAULT '',
    audio_sample_rate INTEGER NOT NULL DEFAULT 0,
    audio_latency_ms REAL NOT NULL DEFAULT 0,
    audio_peak_voices INTEGER NOT NULL DEFAULT 0,
    audio_dropped_voices INTEGER NOT NULL DEFAULT 0,

    js_errors INTEGER NOT NULL DEFAULT 0,
    webgl_context_lost INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    raw_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_sessions_last_seen ON sessions(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_device ON sessions(device_type, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_ref ON sessions(ref);
CREATE INDEX IF NOT EXISTS idx_sessions_gpu ON sessions(gpu_renderer);

CREATE TABLE IF NOT EXISTS rate_limit (
    ip_hash TEXT PRIMARY KEY,
    window_start INTEGER NOT NULL,
    hits INTEGER NOT NULL DEFAULT 1
);
