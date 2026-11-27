/**
 * Declarative Single Source of Truth (SSOT) for Shadow Mapping & L3 Contact AO roles
 * across every entity, prop, VFX, environment surface, and debug overlay in Iron Bastion.
 *
 * Verified strictly against the live instantiated scene in `tests/shadow_policy.test.mjs`
 * so no new material or mesh can silently drift out of policy.
 */
export const SHADOW_POLICY_MATRIX = Object.freeze([
  // 1. Player (Arwing MK-IV)
  Object.freeze({
    id: 'arwing_hull',
    category: 'player',
    label: 'Arwing MK-IV (coque, ailes, G-Diffusers, gouvernes, fractureStubs)',
    castStatic: false,
    castBoss: false,
    castContactAo: true,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'arwing_fx',
    category: 'player',
    label: 'Arwing VFX (verrière, tuyères, contrails, rollVortex, rcsThrusters, hexMat, réticules)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),

  // 2. Bosses (S1 / S2 / S3)
  Object.freeze({
    id: 'boss1_hull',
    category: 'boss',
    label: 'Boss S1 Iron Bastion (coque, pont, tourelles, volets)',
    castStatic: true,
    castBoss: true,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'boss1_collar',
    category: 'boss',
    label: 'Boss S1 collier écume coque',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'boss2_hull',
    category: 'boss',
    label: 'Boss S2 Canyon Goliath (blindage, châssis, barbettes, volets)',
    castStatic: false,
    castBoss: true,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'boss3_hull',
    category: 'boss',
    label: 'Boss S3 Mecha-Boa (tête, mâchoires, 16 segments, barbettes, volets)',
    castStatic: false,
    castBoss: true,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'boss_energy_beams',
    category: 'boss',
    label: 'Boss S1/S2/S3 FX (dômes Fresnel, cœurs, yeux, télégraphes, faisceaux beamGroup/eyeBeams)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),

  // 3. Enemies & Collectibles
  Object.freeze({
    id: 'enemies_hull',
    category: 'enemy',
    label: '9 classes ennemies (blindages/corps MeshStandardMaterial)',
    castStatic: false,
    castBoss: false,
    castContactAo: true,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'enemies_emissive',
    category: 'enemy',
    label: '9 classes ennemies (yeux, visières, réacteurs MeshBasicMaterial)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),
  Object.freeze({
    id: 'grings_hull',
    category: 'collectible',
    label: 'G-Rings standard/upgrade (anneau métallique)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'grings_core',
    category: 'collectible',
    label: 'G-Rings (cœur lumineux interne)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),
  Object.freeze({
    id: 'debris_chunks',
    category: 'vfx',
    label: 'Débris arrachés Arwing/Ennemis/Boss (debrisPool)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: true,
  }),

  // 4. Projectiles, Explosions & VFX
  Object.freeze({
    id: 'projectiles',
    category: 'vfx',
    label: 'Tirs & munitions (single, hyper, homing, enemy, ricochet)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),
  Object.freeze({
    id: 'fireballs',
    category: 'vfx',
    label: 'Explosions, ondes de choc & ricochets (fbCore, fbShock, fbPuff)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),
  Object.freeze({
    id: 'water_vfx_dynamic',
    category: 'vfx',
    label: 'VFX Eau dynamiques (V-wake Arwing, sillages ennemis, embruns, gerbes & anneaux splash)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'speed_lines',
    category: 'vfx',
    label: 'Speed Lines & L3 Contact AO blobs',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),

  // 5. Environment & Sector Scenery
  Object.freeze({
    id: 'ocean_surface',
    category: 'environment',
    label: 'Océan / Rivière GGX (oceanMesh, oceanMat)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'sky_and_vista',
    category: 'environment',
    label: 'Dôme Ciel 360° (skyDome) & Anneaux Vista Horizon (vistaRings)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),
  Object.freeze({
    id: 'scenery_opaque',
    category: 'scenery',
    label:
      'Décors S1 (oilrig/bastion/seastack), S2 (cliff/butte/boulder/bridge), S3 (bank/carbet/raft/islet/snag/arch)',
    castStatic: true,
    castBoss: false,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'scenery_foam_collars',
    category: 'scenery',
    label: 'Colliers écume statiques S1/S2/S3 (foamCollarMat, riverFoamMat, jungleWaterFoamMat)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 'scenery_emissive_mist',
    category: 'scenery',
    label: 'Décors FX (fumées S1, flares/strobes, lanternes S3, brumes jungleMistMat)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),
  Object.freeze({
    id: 's3_waterfall_rig',
    category: 'scenery',
    label: 'S3 Cascade transition (waterfallRig : exclu du bake, fondu waterfallFade -> 0)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: true,
  }),
  Object.freeze({
    id: 's3_waterfall_chutes',
    category: 'scenery',
    label: 'S3 Chutes eau animées (waterfallMat sur waterfallRig & bossBackdrop)',
    castStatic: false,
    castBoss: false,
    castContactAo: false,
    receiveShadow: false,
  }),
  Object.freeze({
    id: 's3_boss_backdrop_rock',
    category: 'scenery',
    label: 'S3 Cascade de fond Boss (bossBackdrop : falaises + canopée opaques uniquement)',
    castStatic: true,
    castBoss: false,
    castContactAo: false,
    receiveShadow: true,
  }),
]);

export const SHADOW_POLICY_BY_ID = Object.freeze(
  Object.fromEntries(SHADOW_POLICY_MATRIX.map((entry) => [entry.id, entry]))
);

/**
 * Checks whether a Three.js mesh/material qualifies as an opaque static shadow caster
 * respecting explicit `userData.shadowCaster === false` overrides.
 */
export function isOpaqueCasterMaterial(mesh, skipMaterials = null) {
  if (!mesh?.isMesh || !mesh.geometry?.attributes?.position) return false;
  if (mesh.userData?.shadowCaster === false) return false;
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!mat || mat.userData?.shadowCaster === false) return false;
  if (mat.isMeshBasicMaterial || mat.isShaderMaterial) return false;
  if (mat.transparent || (mat.opacity !== undefined && mat.opacity < 0.99)) return false;
  if (skipMaterials && skipMaterials.has(mat)) return false;
  return true;
}
