// @ts-check
/**
 * Frozen single source of truth (SSOT) for all client `localStorage` keys (zero dependencies).
 * Locked at the A2 key-freeze milestone to guarantee seamless migrations into Lot B (#313) & Lot C (#314).
 * @module core/storageKeys
 */

/** Persisted user graphics, audio, HUD, and control settings (`v6` schema). */
export const SETTINGS_STORAGE_KEY = 'iron_bastion_v6_settings';

/** Most recent base64-gzipped `IBR2` replay run saved locally. */
export const LAST_REPLAY_STORAGE_KEY = 'iron_bastion_last_replay_ibr2';

/** Legacy v1 progress snapshot (`lastRun`, `clearedSectors`) preserved for Lot B migration. */
export const LEGACY_PROGRESS_STORAGE_KEY = 'iron_bastion_progress_v1';

/** Per-sector local best scores, ranks, and run records (`Lot B #313`). */
export const RECORDS_STORAGE_KEY = 'iron_bastion_records_v1';

/** Unlocked liveries, PBR finishes, and mastery medals (`Lot B #313`). */
export const UNLOCKS_STORAGE_KEY = 'iron_bastion_unlocks_v1';

/** Anonymous 64-hex-char player identity token for cloud replay sync. */
export const PLAYER_TOKEN_STORAGE_KEY = 'ib_player_token';

/** Write-ahead JSON queue of pending `IBR2` cloud uploads. */
export const REPLAY_OUTBOX_STORAGE_KEY = 'ib_replay_outbox_v1';

/** Frozen catalog of every canonical `localStorage` key used by Iron Bastion. */
export const STORAGE_KEYS = Object.freeze({
  SETTINGS: SETTINGS_STORAGE_KEY,
  LAST_REPLAY: LAST_REPLAY_STORAGE_KEY,
  LEGACY_PROGRESS: LEGACY_PROGRESS_STORAGE_KEY,
  RECORDS: RECORDS_STORAGE_KEY,
  UNLOCKS: UNLOCKS_STORAGE_KEY,
  PLAYER_TOKEN: PLAYER_TOKEN_STORAGE_KEY,
  REPLAY_OUTBOX: REPLAY_OUTBOX_STORAGE_KEY,
});
