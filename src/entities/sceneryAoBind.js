// @ts-check
import * as THREE from 'three';
import { applyAmbientOcclusion } from '../graphics/aoLightingShader.js';
import { applyHorizonDissolve } from '../graphics/surfaceFxShader.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData, copyAoUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';

/** @typedef {NonNullable<Parameters<typeof bakeAssemblyVertexAO>[1]>} VertexAoOptions */

/** Baked vertex/atlas AO settings for S1 offshore oil rigs (`s1_oil_rig`). */
export const OILRIG_AO_OPTS = Object.freeze({
  radius: 5.2,
  strength: 1.85,
  minAo: 0.18,
  hemiWeight: 0.44,
  groundY: 0,
  groundHeight: 2.6,
  groundStrength: 0.4,
  maxOccluders: 512,
});

/** Baked vertex/atlas AO settings for S1 SBX-1 radar bastions (`s1_radar_bastion`). */
export const RADAR_BASTION_AO_OPTS = Object.freeze({
  radius: 5.6,
  strength: 2.1,
  minAo: 0.18,
  hemiWeight: 0.46,
  groundY: 0,
  groundHeight: 2.8,
  groundStrength: 0.44,
  maxOccluders: 512,
});

/** Baked vertex AO settings for S1 coastal sea stacks (`s1_sea_stacks`). */
export const SEA_STACK_AO_OPTS = Object.freeze({
  radius: 4.5,
  strength: 1.45,
  hemiWeight: 0.44,
  groundY: 0,
  groundHeight: 3.6,
  groundStrength: 0.48,
});

const MODULE_AO_OPTS = Object.freeze({
  radius: 4.5,
  strength: 1.35,
  hemiWeight: 0.42,
  groundY: 0,
  groundHeight: 2.2,
  groundStrength: 0.35,
});

const GRING_AO_OPTS = Object.freeze({ radius: 1.6, strength: 0.95, hemiWeight: 0.38 });
const GRING_ROUGHNESS = 0.16;

/**
 * Bakes self/ground vertex AO (`aAoOcc`) onto a standalone static scenery module geometry.
 * @param {THREE.BufferGeometry} geo Target geometry (mutated in place).
 * @returns {THREE.BufferGeometry} Same geometry with computed bounding box.
 */
export function bakeModuleVertexAo(geo) {
  bakeAssemblyVertexAO([geo], MODULE_AO_OPTS);
  geo.computeBoundingBox();
  return geo;
}

/**
 * Bakes assembly vertex AO across oil rig hull + derrick and unwraps UV2 atlas on the hull.
 * @param {THREE.BufferGeometry} hullGeo Main rig hull geometry.
 * @param {THREE.BufferGeometry} derrickGeo Upper derrick geometry.
 * @returns {Readonly<VertexAoOptions>} Applied AO options.
 */
export function bakeAndUnwrapOilRig(hullGeo, derrickGeo) {
  bakeAssemblyVertexAO([hullGeo, derrickGeo], OILRIG_AO_OPTS);
  unwrapAoAtlasGeometries([hullGeo], getAoEntityUnwrapOpts('s1_oil_rig'));
  tagAoEntityUserData(hullGeo, 's1_oil_rig');
  hullGeo.computeBoundingBox();
  derrickGeo.computeBoundingBox();
  return OILRIG_AO_OPTS;
}

/**
 * Bakes assembly vertex AO across radar bastion hull + radome and unwraps UV2 atlas on both.
 * @param {THREE.BufferGeometry} hullGeo Bastion hull geometry.
 * @param {THREE.BufferGeometry} radomeGeo Radome geometry.
 * @returns {Readonly<VertexAoOptions>} Applied AO options.
 */
export function bakeAndUnwrapRadarBastion(hullGeo, radomeGeo) {
  bakeAssemblyVertexAO([hullGeo, radomeGeo], RADAR_BASTION_AO_OPTS);
  unwrapAoAtlasGeometries([hullGeo, radomeGeo], getAoEntityUnwrapOpts('s1_radar_bastion'));
  hullGeo.computeBoundingBox();
  radomeGeo.computeBoundingBox();
  return RADAR_BASTION_AO_OPTS;
}

/**
 * Bakes coastal rock vertex AO and tags `s1_sea_stacks` atlas metadata onto `stackGeo`.
 * @param {THREE.BufferGeometry} stackGeo
 * @returns {THREE.BufferGeometry}
 */
export function bakeSeaStackRockAo(stackGeo) {
  bakeAssemblyVertexAO([stackGeo], SEA_STACK_AO_OPTS);
  tagAoEntityUserData(stackGeo, 's1_sea_stacks');
  return stackGeo;
}

/**
 * Unwraps UV2 atlas coordinates for one or two sea-stack geometry variants under `s1_sea_stacks`.
 * @param {THREE.BufferGeometry | THREE.BufferGeometry[]} geosOrTall Single geometry array or tall stack geometry.
 * @param {THREE.BufferGeometry | null} [maybeShort=null] Optional short stack geometry when first arg is not an array.
 * @returns {void}
 */
export function unwrapSeaStackAtlas(geosOrTall, maybeShort = null) {
  const geos = Array.isArray(geosOrTall) ? geosOrTall : [geosOrTall, maybeShort].filter(Boolean);
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts('s1_sea_stacks'));
}

/**
 * Tags a scenery mesh with baked AO `entityId`, or copies AO userData from `fallbackGeo`.
 * @template {THREE.Object3D} T
 * @param {T} mesh
 * @param {string | null | undefined} entityId
 * @param {THREE.Object3D | THREE.BufferGeometry | null} [fallbackGeo=null]
 * @returns {T}
 */
export function tagSceneryAoMesh(mesh, entityId, fallbackGeo = null) {
  if (entityId) tagAoEntityUserData(mesh, entityId);
  else if (fallbackGeo) copyAoUserData(mesh, fallbackGeo);
  return mesh;
}

/**
 * Bakes vertex AO onto a G-Ring torus geometry.
 * @param {THREE.BufferGeometry} torusGeo
 * @returns {void}
 */
export function bakeGRingTorusAo(torusGeo) {
  bakeAssemblyVertexAO([torusGeo], GRING_AO_OPTS);
}

/**
 * Creates a standard PBR material patched with vertex/baked AO and horizon dissolve for G-Rings.
 * @param {THREE.ColorRepresentation} color Base albedo color.
 * @param {THREE.ColorRepresentation} emissive Emissive color.
 * @param {number} emissiveIntensity Emissive intensity scalar.
 * @param {number} metalness Metallic factor `[0, 1]`.
 * @param {number} envMapIntensity Environment IBL reflection multiplier.
 * @returns {THREE.MeshStandardMaterial}
 */
export function buildGRingPbrMaterial(color, emissive, emissiveIntensity, metalness, envMapIntensity) {
  return applyHorizonDissolve(
    applyAmbientOcclusion(
      new THREE.MeshStandardMaterial({
        color,
        emissive,
        emissiveIntensity,
        roughness: GRING_ROUGHNESS,
        metalness,
        envMapIntensity,
      })
    )
  );
}
