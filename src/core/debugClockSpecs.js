// @ts-check
/**
 * Supported deterministic simulation time-scale multipliers for the debug clock (`0.1x` slow-mo to `2x` fast-forward).
 */
export const DEBUG_CLOCK_SPEEDS = Object.freeze([0.1, 0.25, 0.5, 1, 2]);

/**
 * @typedef {Object} DebugScenePreset
 * @property {string} id Canonical preset identifier consumed by probe/capture tooling.
 * @property {string} label Human-readable preset label shown in the debug HUD.
 * @property {number} maxTicks Default deterministic capture budget in 60 Hz simulation ticks (`360` = 6 s).
 */

/**
 * Canonical Sector 1–3 scene presets used by headless WebGL probes, screenshot regression scripts, and the debug clock.
 * @type {readonly DebugScenePreset[]}
 */
export const DEBUG_SCENE_PRESETS = Object.freeze(
  (
    's1_corridor|S1 Corridor,s1_boss_entry|S1 Boss Entry,s2_corridor|S2 Canyon,s2_boss_entry|S2 Boss Entry,' +
    's2_boss_combat|S2 Boss Combat,s3_waterfall|S3 Waterfall,s3_boss_entry|S3 Boss Entry,s3_boss_combat|S3 Boss Combat'
  )
    .split(',')
    .map((s) => {
      const [id, label] = s.split('|');
      return { id, label, maxTicks: 360 };
    })
);
