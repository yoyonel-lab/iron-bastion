// @ts-check
/**
 * Runtime feature flags decoupling UI/replay gating from persistence and unlock rules.
 * @module core/featureFlags
 */

/**
 * Feature flag gating Arwing livery & PBR finish locks in live UI (disabled; unlock engine preserved).
 * Prerequisite before flipping to `true`: fix `.is-locked::after` CSS overlap on `METALLIC`
 * and add visible click feedback/toast on locked buttons.
 */
export const COSMETIC_LOCKS_ENABLED = false;

/**
 * Feature flag gating Ghost Challenge UI and URL entrypoints (`?replay=<hexId>`, `?mode=ghost`).
 * Disabled pending Issue `#333` overhaul; engine and lean Fresnel Arwing Mk-IV LOD kept in reserve.
 */
export const GHOST_CHALLENGE_ENABLED = false;
