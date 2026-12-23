// @ts-check
/**
 * Shadow casting and receiving flags for a logical scene category.
 * @typedef {Object} ShadowPolicyEntry
 * @property {string} id Unique policy identifier.
 * @property {string} category Logical bucket (`player`, `boss`, `enemy`, `collectible`, `vfx`, `environment`, `scenery`).
 * @property {string} label Human-readable description of covered meshes/materials.
 * @property {boolean} castStatic Whether geometry contributes to static/baked shadow maps.
 * @property {boolean} castBoss Whether geometry casts dynamic boss shadow-map depth.
 * @property {boolean} castContactAo Whether entity projects ground/water contact AO blobs.
 * @property {boolean} receiveShadow Whether surfaces sample incoming shadow maps.
 */

// Format per line: "id|category|mask|label" where mask bits: 1=receiveShadow, 2=castContactAo, 4=castBoss, 8=castStatic
const RAW_POLICY = `
arwing_hull|player|3|Arwing MK-IV (coque, ailes, G-Diffusers, gouvernes, fractureStubs)
arwing_fx|player|0|Arwing VFX (verrière, tuyères, contrails, rollVortex, rcsThrusters, hexMat, réticules)
boss1_hull|boss|13|Boss S1 Iron Bastion (coque, pont, tourelles, volets)
boss1_collar|boss|1|Boss S1 collier écume coque
boss2_hull|boss|5|Boss S2 Canyon Goliath (blindage, châssis, barbettes, volets)
boss3_hull|boss|5|Boss S3 Mecha-Boa (tête, mâchoires, 16 segments, barbettes, volets)
boss_energy_beams|boss|0|Boss S1/S2/S3 FX (dômes Fresnel, cœurs, yeux, télégraphes, faisceaux beamGroup/eyeBeams)
enemies_hull|enemy|3|9 classes ennemies (blindages/corps MeshStandardMaterial)
enemies_emissive|enemy|0|9 classes ennemies (yeux, visières, réacteurs MeshBasicMaterial)
grings_hull|collectible|1|G-Rings standard/upgrade (anneau métallique)
grings_core|collectible|0|G-Rings (cœur lumineux interne)
debris_chunks|vfx|1|Débris arrachés Arwing/Ennemis/Boss (debrisPool)
projectiles|vfx|0|Tirs & munitions (single, hyper, homing, enemy, ricochet)
fireballs|vfx|0|Explosions, ondes de choc & ricochets (fbCore, fbShock, fbPuff)
water_vfx_dynamic|vfx|1|VFX Eau dynamiques (V-wake Arwing, sillages ennemis, embruns, gerbes & anneaux splash)
speed_lines|vfx|0|Speed Lines & L3 Contact AO blobs
ocean_surface|environment|1|Océan / Rivière GGX (oceanMesh, oceanMat)
sky_and_vista|environment|0|Dôme Ciel 360° (skyDome) & Anneaux Vista Horizon (vistaRings)
scenery_opaque|scenery|9|Décors S1 (oilrig/bastion/seastack), S2 (cliff/butte/boulder/bridge), S3 (bank/carbet/raft/islet/snag/arch)
scenery_foam_collars|scenery|1|Colliers écume statiques S1/S2/S3 (foamCollarMat, riverFoamMat, jungleWaterFoamMat)
scenery_emissive_mist|scenery|0|Décors FX (fumées S1, flares/strobes, lanternes S3, brumes jungleMistMat)
s3_waterfall_rig|scenery|1|S3 Cascade transition (waterfallRig : exclu du bake, ombres 3D multi-élévation continues)
s3_waterfall_chutes|scenery|0|S3 Chutes eau animées (waterfallMat sur waterfallRig & bossBackdrop)
s3_boss_backdrop_rock|scenery|9|S3 Cascade de fond Boss (bossBackdrop : falaises + canopée opaques uniquement)
`.trim();

/**
 * Authoritative frozen list of shadow-casting/receiving rules across all scene object categories.
 * @type {readonly ShadowPolicyEntry[]}
 */
export const SHADOW_POLICY_MATRIX = Object.freeze(
  RAW_POLICY.split('\n').map((line) => {
    const [id, category, m, label] = line.split('|');
    const b = Number(m);
    return Object.freeze({
      id,
      category,
      label,
      castStatic: Boolean(b & 8),
      castBoss: Boolean(b & 4),
      castContactAo: Boolean(b & 2),
      receiveShadow: Boolean(b & 1),
    });
  })
);

/**
 * Lookup dictionary mapping each shadow policy `id` to its frozen {@link ShadowPolicyEntry}.
 * @type {Readonly<Record<string, ShadowPolicyEntry>>}
 */
export const SHADOW_POLICY_BY_ID = Object.freeze(Object.fromEntries(SHADOW_POLICY_MATRIX.map((e) => [e.id, e])));

/**
 * Checks whether a Three.js mesh is an eligible opaque shadow caster.
 * Excludes non-meshes, missing positions, `userData.shadowCaster === false`, `MeshBasicMaterial`,
 * `ShaderMaterial`, transparent/translucent (`opacity < 0.99`) materials, and `skipMaterials`.
 * For multi-material meshes, only `mesh.material[0]` is inspected.
 * @param {any} mesh Candidate Three.js mesh or object.
 * @param {Set<any> | null} [skipMaterials=null] Optional set of excluded material instances.
 * @returns {boolean}
 */
export function isOpaqueCasterMaterial(mesh, skipMaterials = null) {
  if (!mesh?.isMesh || !mesh.geometry?.attributes?.position || mesh.userData?.shadowCaster === false) return false;
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!mat || mat.userData?.shadowCaster === false || mat.isMeshBasicMaterial || mat.isShaderMaterial)
    return false;
  return !mat.transparent && (mat.opacity === undefined || mat.opacity >= 0.99) && !skipMaterials?.has(mat);
}
