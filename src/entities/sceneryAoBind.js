import * as THREE from 'three';
import { applyAmbientOcclusion } from '../graphics/aoLightingShader.js';
import { applyHorizonDissolve } from '../graphics/surfaceFxShader.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData, copyAoUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';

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

export const SEA_STACK_AO_OPTS = Object.freeze({
  radius: 4.5,
  strength: 1.45,
  hemiWeight: 0.44,
  groundY: 0,
  groundHeight: 3.6,
  groundStrength: 0.48,
});

export function bakeModuleVertexAo(geo) {
  bakeAssemblyVertexAO([geo], {
    radius: 4.5,
    strength: 1.35,
    hemiWeight: 0.42,
    groundY: 0,
    groundHeight: 2.2,
    groundStrength: 0.35,
  });
  geo.computeBoundingBox();
  return geo;
}

export function bakeAndUnwrapOilRig(hullGeo, derrickGeo) {
  bakeAssemblyVertexAO([hullGeo, derrickGeo], OILRIG_AO_OPTS);
  unwrapAoAtlasGeometries([hullGeo], getAoEntityUnwrapOpts('s1_oil_rig'));
  tagAoEntityUserData(hullGeo, 's1_oil_rig');
  hullGeo.computeBoundingBox();
  derrickGeo.computeBoundingBox();
  return OILRIG_AO_OPTS;
}

export function bakeAndUnwrapRadarBastion(hullGeo, radomeGeo) {
  bakeAssemblyVertexAO([hullGeo, radomeGeo], RADAR_BASTION_AO_OPTS);
  unwrapAoAtlasGeometries([hullGeo, radomeGeo], getAoEntityUnwrapOpts('s1_radar_bastion'));
  hullGeo.computeBoundingBox();
  radomeGeo.computeBoundingBox();
  return RADAR_BASTION_AO_OPTS;
}

export function bakeSeaStackRockAo(stackGeo) {
  bakeAssemblyVertexAO([stackGeo], SEA_STACK_AO_OPTS);
  tagAoEntityUserData(stackGeo, 's1_sea_stacks');
  return stackGeo;
}

export function unwrapSeaStackAtlas(geosOrTall, maybeShort = null) {
  const geos = Array.isArray(geosOrTall) ? geosOrTall : [geosOrTall, maybeShort].filter(Boolean);
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts('s1_sea_stacks'));
}

export function tagSceneryAoMesh(mesh, entityId, fallbackGeo = null) {
  if (entityId) tagAoEntityUserData(mesh, entityId);
  else if (fallbackGeo) copyAoUserData(mesh, fallbackGeo);
  return mesh;
}

export function bakeGRingTorusAo(torusGeo) {
  bakeAssemblyVertexAO([torusGeo], { radius: 1.6, strength: 0.95, hemiWeight: 0.38 });
}

export function buildGRingPbrMaterial(color, emissive, emissiveIntensity, metalness, envMapIntensity) {
  return applyHorizonDissolve(
    applyAmbientOcclusion(
      new THREE.MeshStandardMaterial({
        color,
        emissive,
        emissiveIntensity,
        roughness: 0.16,
        metalness,
        envMapIntensity,
      })
    )
  );
}
