#!/usr/bin/env node
// @ts-check
/**
 * Procedural -> GLB Seed Exporter for Iron Bastion Studio (100% of 31 3D entities:
 * Player, 9 Enemies, 3 Bosses, 18 S1-S3 Scenery assets).
 * Preserves UV0, UV1 (Baked AO R8 `UVMap_AO`), vertex colors, Float32 `_ib_*` attrs,
 * identity local mesh transforms (via pivot parents so re-export never double-transforms),
 * and named Empties for anchors, RCS ports, weakpoints, and animated pivots.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { ARWING_LIVERIES } from '../src/core/arwingLiveries.js';
import { STUDIO_ENTITY_SPECS } from '../src/core/studioContracts.js';
import { ARWING_ANCHORS, RCS_JET_SPECS } from '../src/core/worldSpecs.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import {
  createCanyonBridge,
  createCanyonCliff,
  createDesertButte,
  createRiverBoulder,
} from '../src/entities/canyonScenery.js';
import {
  createCaymanMesh,
  createCrawlerMesh,
  createFrigateMesh,
  createGunshipMesh,
  createHydroSkimmerMesh,
  createInterceptorMesh,
  createPiranhaMesh,
  createWaspMesh,
  createXFoilMesh,
} from '../src/entities/enemies.js';
import {
  createBossWaterfallBackdrop,
  createFloatingLilyPatch,
  createFloodedSnags,
  createJungleArch,
  createJungleBank,
  createJungleIslet,
  createJungleTreehouse,
  createRiverRaft,
  createRiversideCarbet,
  createWaterfallPlateau,
} from '../src/entities/jungleScenery.js';
import { resolveEntityMeshTargetName } from '../src/entities/meshOverrideLoader.js';
import { createGRing, createOffshoreOilRig, createRadarBastion, createSeaStack } from '../src/entities/scenery.js';
import { createJungleWildlife } from '../src/graphics/jungleWildlife.js';
import {
  createMaterialLibrary,
  createNullTextures,
  getMatKeysByPack,
  getMatKeysBySector,
} from '../src/graphics/materials.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, '.cache/studio/seeds');

/** Minimal Node `FileReader` polyfill required by Three.js `GLTFExporter` in headless Node. */
function installNodeFileReaderPolyfill() {
  if (typeof globalThis.FileReader !== 'undefined') return;
  globalThis.FileReader = class NodeFileReader {
    readAsArrayBuffer(blob) {
      blob
        .arrayBuffer()
        .then((buf) => {
          this.result = buf;
          this.onloadend?.();
        })
        .catch((err) => this.onerror?.(err));
    }
    readAsDataURL(blob) {
      blob
        .arrayBuffer()
        .then((buf) => {
          this.result = `data:application/octet-stream;base64,${Buffer.from(buf).toString('base64')}`;
          this.onloadend?.();
        })
        .catch((err) => this.onerror?.(err));
    }
  };
}

/** Minimal headless DOM canvas stub for procedural builders referencing `document.createElement('canvas')`. */
function ensureHeadlessDom() {
  if (typeof globalThis.document !== 'undefined') return;
  const noop = () => {};
  const ctx = new Proxy(
    {
      canvas: { width: 64, height: 64 },
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      measureText: () => ({ width: 8 }),
    },
    { get: (t, k) => (k in t ? t[k] : noop) }
  );
  /** @type {any} */ (globalThis).document = {
    createElement: () => ({ width: 64, height: 64, getContext: () => ctx }),
  };
}

function toFloat1Attr(attr) {
  const out = new Float32Array(attr.count);
  for (let i = 0; i < attr.count; i++) out[i] = attr.getX(i);
  return new THREE.BufferAttribute(out, 1);
}

function cloneGeoForGltf(srcGeo) {
  const geo = srcGeo.clone();
  if (geo.attributes.aAoUv) {
    geo.setAttribute('uv1', geo.attributes.aAoUv.clone());
    geo.deleteAttribute('aAoUv');
  }
  if (geo.attributes.aPartId) {
    geo.setAttribute('_ib_part_id', toFloat1Attr(geo.attributes.aPartId));
    geo.deleteAttribute('aPartId');
  }
  if (geo.attributes.aAoOcc) {
    geo.setAttribute('_ib_ao_occ', toFloat1Attr(geo.attributes.aAoOcc));
    geo.deleteAttribute('aAoOcc');
  }
  if (geo.attributes.aNozzleMask) {
    geo.setAttribute('_ib_nozzle_mask', toFloat1Attr(geo.attributes.aNozzleMask));
    geo.deleteAttribute('aNozzleMask');
  }
  return geo;
}

const PBR_PACK_NAMES = [
  'rock_s1',
  'rock_s1_dark',
  'oilrig_s1',
  'rock_s2',
  'bridge_s2',
  'bark_s3',
  'mossrock_s3',
  'wood_s3',
  'tinroof_s3',
];
const TEX_SET_NAMES = [
  'rock',
  'armor',
  'armorPainted',
  'radome',
  'armorNoRough',
  'foliage',
  'foliageNoRough',
  'bark',
  'barkNoRough',
  'boa',
];

const ARWING_PART_TEX = Object.freeze({
  arwing_whiteMat: {
    procOrmh: 'arwingWhiteOrmhMap',
    procNormal: 'arwingWhiteNormalMap',
    liverySlot: 'primary',
    clearcoat: 0.9,
    clearcoatRoughness: 0.05,
  },
  arwing_blueMat: {
    procOrmh: 'arwingBlueOrmhMap',
    procNormal: 'arwingBlueNormalMap',
    liverySlot: 'secondary',
    clearcoat: 0.9,
    clearcoatRoughness: 0.05,
  },
  arwing_slateMat: { pbrPack: 'arwing_slate', metallicMap: true, repeat: 2 },
  arwing_frameMat: { pbrPack: 'arwing_frame', metallicMap: true, repeat: 2 },
  arwing_yellowTipMat: { liverySlot: 'accent' },
  arwing_redTrimMat: { liverySlot: 'trim' },
  arwing_pilotVisor: { liverySlot: 'trim' },
  arwing_glassMat: { liverySlot: 'canopy', isGlass: true, opacity: 0.52 },
  arwing_rudder_L: { liverySlot: 'secondary', procOrmh: 'arwingBlueOrmhMap' },
  arwing_rudder_R: { liverySlot: 'secondary', procOrmh: 'arwingBlueOrmhMap' },
  arwing_aileron_L: {},
  arwing_aileron_R: {},
  arwing_hdrCyanMat: { factionEnergy: 'arwingEngine' },
});

/** Extra structural children `[7..12]` of `rollSpinPivot` (kept anonymous in `ArwingRig.js` for topology baseline parity). */
export const ARWING_EXTRA_STRUCTURAL_NAMES = Object.freeze([
  'arwing_pilotVisor',
  'arwing_glassMat',
  'arwing_rudder_L',
  'arwing_rudder_R',
  'arwing_aileron_L',
  'arwing_aileron_R',
]);

/** Builds a reverse WeakMap from live `THREE.Material` instance -> Studio PBR texture/pack metadata. */
function buildMaterialMetaLookup(mats) {
  const map = new WeakMap();
  const packByMatKey = new Map();
  for (const pack of PBR_PACK_NAMES) {
    for (const mk of getMatKeysByPack(pack)) packByMatKey.set(mk, pack);
  }
  const texSetByMatKey = new Map();
  for (const sec of [1, 2, 3]) {
    for (const ts of TEX_SET_NAMES) {
      for (const mk of getMatKeysBySector(sec, ts)) texSetByMatKey.set(mk, ts);
    }
  }
  for (const [matKey, mat] of Object.entries(mats || {})) {
    if (!mat || typeof mat !== 'object') continue;
    map.set(mat, {
      matKey,
      pbrPack: packByMatKey.get(matKey) || null,
      texSet: texSetByMatKey.get(matKey) || null,
    });
  }
  return map;
}

function extractEmissiveMeta(srcMat, col, isHdrBasic, isHdrShader, maxRgb) {
  if (isHdrShader) {
    return {
      emissiveRgb: [+col.r.toFixed(4), +col.g.toFixed(4), +col.b.toFixed(4)],
      emissiveIntensity: +Math.min(4.0, Math.max(0.0, maxRgb)).toFixed(3),
    };
  }
  if (isHdrBasic) {
    return {
      emissiveRgb: [+col.r.toFixed(4), +col.g.toFixed(4), +col.b.toFixed(4)],
      emissiveIntensity: +Math.max(1.2, maxRgb).toFixed(3),
    };
  }
  const emCol = srcMat?.emissive?.isColor ? srcMat.emissive : null;
  if (emCol && emCol.r + emCol.g + emCol.b > 1e-4) {
    const eMax = Math.max(1, emCol.r, emCol.g, emCol.b);
    const rawInt = Number.isFinite(srcMat?.emissiveIntensity) ? srcMat.emissiveIntensity : 1.0;
    return {
      emissiveRgb: [+(emCol.r / eMax).toFixed(4), +(emCol.g / eMax).toFixed(4), +(emCol.b / eMax).toFixed(4)],
      emissiveIntensity: +(rawInt * eMax).toFixed(3),
    };
  }
  if (srcMat?.isMeshBasicMaterial) {
    return { emissiveRgb: [+col.r.toFixed(4), +col.g.toFixed(4), +col.b.toFixed(4)], emissiveIntensity: 1.0 };
  }
  return { emissiveRgb: null, emissiveIntensity: 0 };
}

function resolveExportOpacity(arwingMeta, srcMat, isShaderOrAdditive, isHdrShader) {
  if (arwingMeta.opacity !== undefined) return arwingMeta.opacity;
  if (isHdrShader) return 0.42;
  if (isShaderOrAdditive) return 0.35;
  return Number.isFinite(srcMat?.opacity) ? +srcMat.opacity.toFixed(3) : 1.0;
}

function resolveExportClearcoat(arwingMeta, srcMat) {
  if (arwingMeta.clearcoat !== undefined) return arwingMeta.clearcoat;
  return srcMat?.isMeshPhysicalMaterial ? (srcMat.clearcoat ?? 0) : 0;
}

function resolveExportSourceColor(srcMat, name) {
  const uCol = srcMat?.isShaderMaterial ? srcMat.uniforms?.uColor?.value : null;
  const isHdrShader = Boolean(uCol?.isColor);
  const rawCol = srcMat?.color?.isColor ? srcMat.color : isHdrShader ? uCol : new THREE.Color(0xc8d4e0);
  const maxRgb = Math.max(rawCol.r, rawCol.g, rawCol.b);
  const isHdrBasic = Boolean(srcMat?.isMeshBasicMaterial) && (maxRgb > 1.05 || name.includes('hdr'));
  const normalize = (isHdrBasic || isHdrShader) && maxRgb > 1.0;
  const col = normalize
    ? new THREE.Color(rawCol.r / maxRgb, rawCol.g / maxRgb, rawCol.b / maxRgb)
    : new THREE.Color(Math.min(1, rawCol.r), Math.min(1, rawCol.g), Math.min(1, rawCol.b));
  return { col, maxRgb, isHdrBasic, isHdrShader };
}

function toExportMat(srcMat, name, metaLookup = null, targetName = '', entityId = '') {
  const { col, maxRgb, isHdrBasic, isHdrShader } = resolveExportSourceColor(srcMat, name);
  const { emissiveRgb, emissiveIntensity } = extractEmissiveMeta(srcMat, col, isHdrBasic, isHdrShader, maxRgb);

  const libMeta = metaLookup?.get?.(srcMat) || {};
  const arwingMeta = entityId === 'arwing_mk4' ? ARWING_PART_TEX[targetName] || {} : {};
  const isEnemy =
    STUDIO_ENTITY_SPECS[entityId]?.category === 'enemies' && !isHdrBasic && !srcMat?.isMeshBasicMaterial;
  const isShaderOrAdditive = Boolean(srcMat?.isShaderMaterial || srcMat?.blending === THREE.AdditiveBlending);
  const pbrMeta = {
    matKey: libMeta.matKey || targetName || name,
    pbrPack: arwingMeta.pbrPack || libMeta.pbrPack || (entityId === 'gring' ? 'gring_gold' : null),
    texSet: libMeta.texSet || (isEnemy ? 'venom' : null),
    procOrmh: arwingMeta.procOrmh || null,
    procNormal: arwingMeta.procNormal || null,
    repeat: arwingMeta.repeat ?? null,
    liverySlot: arwingMeta.liverySlot || null,
    metallicMap: Boolean(arwingMeta.metallicMap),
    clearcoat: resolveExportClearcoat(arwingMeta, srcMat),
    clearcoatRoughness: arwingMeta.clearcoatRoughness ?? srcMat?.clearcoatRoughness ?? 0.05,
    isGlass: Boolean(arwingMeta.isGlass || (srcMat?.transparent && (srcMat?.opacity ?? 1) < 0.95)),
    isVfxOverlay: isShaderOrAdditive,
    opacity: resolveExportOpacity(arwingMeta, srcMat, isShaderOrAdditive, isHdrShader),
    baseColor: [+col.r.toFixed(4), +col.g.toFixed(4), +col.b.toFixed(4)],
    roughness: Number.isFinite(srcMat?.roughness) ? +srcMat.roughness.toFixed(3) : 0.5,
    metalness: Number.isFinite(srcMat?.metalness) ? +srcMat.metalness.toFixed(3) : 0.2,
    normalScale: +Number(srcMat?.normalScale?.x ?? 1.0).toFixed(3),
    aoIntensity: Number.isFinite(srcMat?.aoMapIntensity) ? +srcMat.aoMapIntensity.toFixed(3) : 0.85,
    vertexColors: Boolean(srcMat?.vertexColors),
    emissiveRgb,
    emissiveIntensity,
  };

  const outMat = new THREE.MeshStandardMaterial({
    name,
    color: col,
    roughness: pbrMeta.roughness,
    metalness: pbrMeta.metalness,
    vertexColors: pbrMeta.vertexColors,
    ...(emissiveRgb ? { emissive: new THREE.Color(...emissiveRgb), emissiveIntensity } : {}),
  });
  outMat.userData = { ibPbrJson: JSON.stringify(pbrMeta) };
  return outMat;
}

function addAnchorEmpty(parent, name, pos, extra = {}) {
  const emp = new THREE.Object3D();
  emp.name = name;
  emp.position.set(pos[0] || 0, pos[1] || 0, pos[2] || 0);
  emp.userData = { ibAnchor: true, ...extra };
  parent.add(emp);
}

function isMatrixIdentity(mat) {
  const e = mat.elements;
  for (let i = 0; i < 16; i++) {
    if (Math.abs(e[i] - (i % 5 === 0 ? 1 : 0)) > 1e-5) return false;
  }
  return true;
}

function getWorldPosTuple(obj) {
  if (!obj) return [0, 0, 0];
  const v = new THREE.Vector3();
  obj.getWorldPosition?.(v);
  return [+v.x.toFixed(4), +v.y.toFixed(4), +v.z.toFixed(4)];
}

/**
 * Packs procedural meshes from `srcRoot` into a clean export Group with deterministic target names.
 * Non-identity mesh world transforms are lifted onto a parent pivot Group so mesh local matrix stays
 * identity — guaranteeing 0 double-transform on Blender -> GLB -> runtime hot-swap.
 */
function packGenericEntity(
  entityId,
  srcRoot,
  { skipFn = null, extraEmpties = null, rootExtras = {}, metaLookup = null } = {}
) {
  const spec = /** @type {any} */ (STUDIO_ENTITY_SPECS[entityId]);
  const root = new THREE.Group();
  root.name = entityId;
  root.userData = { ibEntityId: entityId, ibVersion: 1, ...rootExtras };

  srcRoot.updateMatrixWorld(true);
  const rootInv = srcRoot.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  let idx = 0;
  let totalTris = 0;

  srcRoot.traverse((obj) => {
    const m = /** @type {any} */ (obj);
    if (!m.isMesh || !m.geometry) return;
    if (skipFn && skipFn(m)) return;
    let restVisible = true;
    for (let p = m; p && p !== srcRoot; p = p.parent) {
      if (p.visible === false) {
        restVisible = false;
        break;
      }
    }
    const targetName = resolveEntityMeshTargetName(m, spec.meshPrefix, idx);
    idx += 1;
    const geo = cloneGeoForGltf(m.geometry);
    totalTris += geo.index
      ? Math.floor(geo.index.count / 3)
      : Math.floor((geo.attributes.position?.count || 0) / 3);
    const mesh = new THREE.Mesh(
      geo,
      toExportMat(m.material, `mat_${targetName}`, metaLookup, targetName, entityId)
    );
    mesh.name = targetName;
    mesh.userData = {
      ibTargetName: targetName,
      ibEntityId: entityId,
      ...(restVisible ? {} : { ibHiddenRest: true }),
    };
    relMat.multiplyMatrices(rootInv, m.matrixWorld);
    if (isMatrixIdentity(relMat)) {
      root.add(mesh);
    } else {
      const piv = new THREE.Group();
      piv.name = `piv_${targetName}`;
      relMat.decompose(piv.position, piv.quaternion, piv.scale);
      piv.add(mesh);
      root.add(piv);
    }
  });

  if (extraEmpties) extraEmpties(root);
  return { root, totalTris, meshCount: idx };
}

/** Builds an exportable Three.js scene for `arwing_mk4` matching live rig names & attributes. */
export function buildArwingExportScene() {
  ensureHeadlessDom();
  const rig = createArwingRig({}, { preset: 'HIGH' });
  const root = new THREE.Group();
  root.name = 'arwing_mk4';
  root.userData = {
    ibEntityId: 'arwing_mk4',
    ibVersion: 1,
    ibLiveries: Object.keys(ARWING_LIVERIES),
  };

  let totalTris = 0;
  let meshCount = 0;
  rig.rollSpinPivot.updateMatrixWorld(true);
  const rootInv = rig.rollSpinPivot.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();

  const appendPart = (child, targetName) => {
    if (!child?.isMesh || !child.geometry) return;
    const geo = cloneGeoForGltf(child.geometry);
    totalTris += geo.index
      ? Math.floor(geo.index.count / 3)
      : Math.floor((geo.attributes.position?.count || 0) / 3);
    meshCount += 1;
    const mesh = new THREE.Mesh(
      geo,
      toExportMat(child.material, `mat_${targetName}`, null, targetName, 'arwing_mk4')
    );
    mesh.name = targetName;
    mesh.userData = { ibTargetName: targetName, ibEntityId: 'arwing_mk4' };
    relMat.multiplyMatrices(rootInv, child.matrixWorld);
    if (isMatrixIdentity(relMat)) {
      root.add(mesh);
    } else {
      const piv = new THREE.Group();
      piv.name = `piv_${targetName}`;
      relMat.decompose(piv.position, piv.quaternion, piv.scale);
      piv.add(mesh);
      root.add(piv);
    }
  };

  for (const child of rig.rollSpinPivot.children) {
    if (child?.isMesh && child.name?.startsWith('arwing_')) appendPart(child, child.name);
  }
  for (let i = 0; i < ARWING_EXTRA_STRUCTURAL_NAMES.length; i++) {
    const node = rig.rollSpinPivot.children[7 + i];
    const meshNode = node?.isMesh ? node : node?.children?.find?.((c) => c?.isMesh);
    appendPart(meshNode, ARWING_EXTRA_STRUCTURAL_NAMES[i]);
  }
  for (const [k, pos] of Object.entries(ARWING_ANCHORS)) {
    addAnchorEmpty(root, `anchor_${k}`, pos, { anchorKey: k });
  }
  for (const rcs of RCS_JET_SPECS) {
    addAnchorEmpty(root, `rcs_${rcs.id}`, rcs.origin, { rcsId: rcs.id, dir: rcs.dir, wingPart: rcs.wingPart });
  }
  return { root, totalTris, meshCount };
}

/** Builds an exportable Three.js scene for S1 `radar_bastion` matching live mesh names & attributes. */
export function buildRadarBastionExportScene(mats = null, metaLookup = null) {
  ensureHeadlessDom();
  const mLib = mats || createMaterialLibrary(createNullTextures());
  const lookup = metaLookup || buildMaterialMetaLookup(mLib);
  const bastion = createRadarBastion(mLib);
  const root = new THREE.Group();
  root.name = 'radar_bastion';
  root.userData = { ibEntityId: 'radar_bastion', ibVersion: 1 };

  let totalTris = 0;
  let meshCount = 0;
  bastion.traverse((obj) => {
    const m = /** @type {any} */ (obj);
    if (!m.isMesh || !m.name?.startsWith('bastion_')) return;
    const geo = cloneGeoForGltf(m.geometry);
    totalTris += Math.floor((geo.attributes.position?.count || 0) / 3);
    meshCount += 1;
    const mesh = new THREE.Mesh(geo, toExportMat(m.material, `mat_${m.name}`, lookup, m.name, 'radar_bastion'));
    mesh.name = m.name;
    mesh.userData = { ibTargetName: m.name, ibEntityId: 'radar_bastion' };
    if (m.name === 'bastion_dish' && bastion.userData?.radarDish) {
      const piv = new THREE.Group();
      piv.name = 'bastion_dish_pivot';
      piv.position.copy(bastion.userData.radarDish.position);
      piv.add(mesh);
      root.add(piv);
    } else {
      root.add(mesh);
    }
  });
  return { root, totalTris, meshCount };
}

function addBossEmpties(root, boss, primaryKey, primaryObj) {
  boss.root.updateMatrixWorld(true);
  addAnchorEmpty(root, primaryKey, getWorldPosTuple(primaryObj), { weakpoint: primaryKey });
  (boss.shieldGens || []).forEach((g, i) =>
    addAnchorEmpty(root, `wp_shieldGen_${i}`, getWorldPosTuple(g?.group || g?.mesh || g), {
      weakpoint: 'shieldGen',
      idx: i,
    })
  );
  (boss.barbettes || []).forEach((b, i) =>
    addAnchorEmpty(root, `wp_barbette_${i}`, getWorldPosTuple(b?.group || b?.pivot || b), {
      weakpoint: 'barbette',
      idx: i,
    })
  );
}

function oilrigSkipVfx(rig) {
  const { flareFlame, strobe, puffs } = rig.userData || {};
  const puffParent = puffs?.[0]?.parent;
  return (o) => {
    let p = o;
    while (p) {
      if (p === flareFlame || p === strobe || (puffParent && p === puffParent)) return true;
      p = p.parent;
    }
    return false;
  };
}

const BOA_SPINE_PART_KEYS = Object.freeze(['body', 'saddle', 'belly', 'conduit']);

function countGeoTris(geo) {
  return geo.index ? Math.floor(geo.index.count / 3) : Math.floor((geo.attributes.position?.count || 0) / 3);
}

function appendSubtreeMeshes(srcSubtree, refInv, parentGroup, entityId, spec, metaLookup, stats) {
  const relMat = new THREE.Matrix4();
  srcSubtree.traverse((obj) => {
    const m = /** @type {any} */ (obj);
    if (!m.isMesh || m.isInstancedMesh || !m.geometry) return;
    let restVisible = true;
    for (let p = m; p && p !== srcSubtree; p = p.parent) {
      if (p.visible === false) {
        restVisible = false;
        break;
      }
    }
    const targetName = resolveEntityMeshTargetName(m, spec.meshPrefix, stats.idx);
    stats.idx += 1;
    const geo = cloneGeoForGltf(m.geometry);
    stats.totalTris += countGeoTris(geo);
    const mesh = new THREE.Mesh(
      geo,
      toExportMat(m.material, `mat_${targetName}`, metaLookup, targetName, entityId)
    );
    mesh.name = targetName;
    mesh.userData = {
      ibTargetName: targetName,
      ibEntityId: entityId,
      ...(restVisible ? {} : { ibHiddenRest: true }),
    };
    relMat.multiplyMatrices(refInv, m.matrixWorld);
    if (isMatrixIdentity(relMat)) {
      parentGroup.add(mesh);
    } else {
      const piv = new THREE.Group();
      piv.name = `piv_${targetName}`;
      relMat.decompose(piv.position, piv.quaternion, piv.scale);
      piv.add(mesh);
      parentGroup.add(piv);
    }
  });
}

function packMechaBoa(b, metaLookup) {
  const entityId = 'mecha_boa';
  const spec = /** @type {any} */ (STUDIO_ENTITY_SPECS[entityId]);
  const root = new THREE.Group();
  root.name = entityId;
  root.userData = { ibEntityId: entityId, ibVersion: 1 };

  b.root.updateMatrixWorld(true);
  const rootInv = b.root.matrixWorld.clone().invert();
  const stats = { idx: 0, totalTris: 0 };

  // Articulated head pivot matching `boaBoss.headGroup` relative to `boaBoss.root`
  const headPivot = new THREE.Group();
  headPivot.name = 'boa_head';
  new THREE.Matrix4()
    .multiplyMatrices(rootInv, b.headGroup.matrixWorld)
    .decompose(headPivot.position, headPivot.quaternion, headPivot.scale);
  const headInv = b.headGroup.matrixWorld.clone().invert();
  appendSubtreeMeshes(b.headGroup, headInv, headPivot, entityId, spec, metaLookup, stats);
  root.add(headPivot);

  // Share the 4 instanced spine geometries/materials across 16 articulated segment pivots.
  // Keep `boa_seg_XX` at unit scale so attached coil pods/barbettes stay undistorted;
  // apply `(girth, girth, 1)` on child `boa_seg_XX_girth` matching `syncBoaSpineInstances`.
  const spineInsts = b.spineInsts || [];
  const spineGeos = spineInsts.map((inst) => cloneGeoForGltf(inst.geometry));
  const spineMats = spineInsts.map((inst, k) =>
    toExportMat(
      inst.material,
      `mat_boa_spine_${BOA_SPINE_PART_KEYS[k]}`,
      metaLookup,
      `boa_spine_${BOA_SPINE_PART_KEYS[k]}`,
      entityId
    )
  );
  const segTris = spineGeos.reduce((sum, g) => sum + countGeoTris(g), 0);

  for (let i = 0; i < b.spineSegments.length; i++) {
    const { group: segGrp, girth } = b.spineSegments[i];
    const segName = `boa_seg_${String(i).padStart(2, '0')}`;
    const segPivot = new THREE.Group();
    segPivot.name = segName;
    new THREE.Matrix4()
      .multiplyMatrices(rootInv, segGrp.matrixWorld)
      .decompose(segPivot.position, segPivot.quaternion, segPivot.scale);
    segPivot.scale.set(1, 1, 1);

    const girthPivot = new THREE.Group();
    girthPivot.name = `${segName}_girth`;
    girthPivot.scale.set(girth, girth, 1);
    for (let k = 0; k < spineGeos.length; k++) {
      const partName = `${segName}_${BOA_SPINE_PART_KEYS[k]}`;
      const mesh = new THREE.Mesh(spineGeos[k], spineMats[k]);
      mesh.name = partName;
      mesh.userData = { ibTargetName: partName, ibEntityId: entityId };
      girthPivot.add(mesh);
      stats.idx += 1;
    }
    stats.totalTris += segTris;
    segPivot.add(girthPivot);

    const segInv = segGrp.matrixWorld.clone().invert();
    appendSubtreeMeshes(segGrp, segInv, segPivot, entityId, spec, metaLookup, stats);
    root.add(segPivot);
  }

  addBossEmpties(root, b, 'wp_head', b.headGroup);
  return { root, totalTris: stats.totalTris, meshCount: stats.idx };
}

function createEntityBuilders(tex, mats) {
  const metaLookup = buildMaterialMetaLookup(mats);
  const enemy =
    (id, fn, hasAnim = false) =>
    () => {
      const grp = fn();
      return packGenericEntity(id, grp, {
        metaLookup,
        extraEmpties: hasAnim
          ? (r) => addAnchorEmpty(r, 'pivot_anim', [0, 0, 0], { animKeys: Object.keys(grp.userData?.anim || {}) })
          : null,
      });
    };
  const boss = (id, fn, primaryKey, getPrimary) => () => {
    const b = fn();
    return packGenericEntity(id, b.root, {
      metaLookup,
      extraEmpties: (r) => addBossEmpties(r, b, primaryKey, getPrimary(b)),
    });
  };
  const scenery =
    (id, fn, extra = {}) =>
    () => {
      const grp = fn();
      return packGenericEntity(id, grp, { metaLookup, ...extra });
    };
  return {
    arwing_mk4: () => buildArwingExportScene(),
    xfoil: enemy('xfoil', () => createXFoilMesh(tex)),
    frigate: enemy('frigate', () => createFrigateMesh(tex)),
    skimmer: enemy('skimmer', () => createHydroSkimmerMesh(tex)),
    crawler: enemy('crawler', () => createCrawlerMesh(tex)),
    interceptor: enemy('interceptor', () => createInterceptorMesh(tex)),
    gunship: enemy('gunship', () => createGunshipMesh(tex), true),
    wasp: enemy('wasp', () => createWaspMesh(tex, 0), true),
    piranha: enemy('piranha', () => createPiranhaMesh(tex), true),
    cayman: enemy('cayman', () => createCaymanMesh(tex), true),
    iron_bastion: boss(
      'iron_bastion',
      () => createIronBastionBoss(mats),
      'wp_core',
      (b) => b.coreSphere || b.bridgeCoreGroup
    ),
    canyon_goliath: boss(
      'canyon_goliath',
      () => createCanyonGoliathBoss(mats),
      'wp_core',
      (b) => b.coreSphere || b.bridgeCoreGroup
    ),
    mecha_boa: () => packMechaBoa(createAmazonBoaBoss(mats), metaLookup),
    oilrig: () => {
      const rig = createOffshoreOilRig(mats, 0);
      const { legSpanX = 10, legSpanZ = 10, deckY = 12 } = rig.userData || {};
      return packGenericEntity('oilrig', rig, {
        metaLookup,
        skipFn: oilrigSkipVfx(rig),
        extraEmpties: (r) => {
          addAnchorEmpty(r, 'anchor_deckY', [0, deckY, 0], { deckY });
          addAnchorEmpty(r, 'anchor_legSpan', [legSpanX, 0, legSpanZ], { legSpanX, legSpanZ });
        },
      });
    },
    radar_bastion: () => buildRadarBastionExportScene(mats, metaLookup),
    sea_stack: scenery('sea_stack', () => createSeaStack(mats, true, 0)),
    gring: scenery('gring', () => createGRing(false)),
    canyon_cliff: scenery('canyon_cliff', () => createCanyonCliff(mats, 0)),
    canyon_butte: scenery('canyon_butte', () => createDesertButte(mats, true)),
    canyon_bridge: () => {
      const br = createCanyonBridge(mats);
      const { deckY = 14, pierSpanX = 18, deckHalfZ = 6 } = br.userData || {};
      return packGenericEntity('canyon_bridge', br, {
        metaLookup,
        extraEmpties: (r) => addAnchorEmpty(r, 'anchor_deckY', [0, deckY, 0], { deckY, pierSpanX, deckHalfZ }),
      });
    },
    canyon_boulder: scenery('canyon_boulder', () => createRiverBoulder(mats)),
    jungle_bank: scenery('jungle_bank', () => createJungleBank(mats, 0, false)),
    jungle_islet: scenery('jungle_islet', () => createJungleIslet(mats, 0)),
    jungle_carbet: scenery('jungle_carbet', () => createRiversideCarbet(mats, 0)),
    jungle_raft: scenery('jungle_raft', () => createRiverRaft(mats, 0)),
    jungle_snags: scenery('jungle_snags', () => createFloodedSnags(mats, 0)),
    jungle_treehouse: scenery('jungle_treehouse', () => createJungleTreehouse(mats)),
    jungle_lily: scenery('jungle_lily', () => createFloatingLilyPatch(mats, 0)),
    jungle_arch: () => {
      const arch = createJungleArch(mats);
      const { deckY = 14, pierSpanX = 18, deckHalfZ = 6 } = arch.userData || {};
      return packGenericEntity('jungle_arch', arch, {
        metaLookup,
        extraEmpties: (r) => addAnchorEmpty(r, 'anchor_deckY', [0, deckY, 0], { deckY, pierSpanX, deckHalfZ }),
      });
    },
    waterfall: () => {
      const wf = createWaterfallPlateau(mats);
      const plateauHeight = wf.userData?.plateauHeight ?? 14;
      return packGenericEntity('waterfall', wf, {
        metaLookup,
        extraEmpties: (r) => addAnchorEmpty(r, 'anchor_plateauY', [0, plateauHeight, 0], { plateauHeight }),
      });
    },
    boss_backdrop: scenery('boss_backdrop', () => createBossWaterfallBackdrop(mats)),
    jungle_wildlife: scenery('jungle_wildlife', () => buildJungleWildlifeFlock()),
  };
}

function buildJungleWildlifeFlock() {
  const wildlife = createJungleWildlife(null);
  const srcGeo = wildlife.mesh.geometry;
  const tpl = new THREE.BufferGeometry();
  tpl.setAttribute('position', srcGeo.getAttribute('position').clone());
  tpl.setAttribute('normal', srcGeo.getAttribute('normal').clone());
  if (srcGeo.index) tpl.setIndex(srcGeo.index.clone());
  const nonIdx = tpl.index ? tpl.toNonIndexed() : tpl;
  const vCount = nonIdx.attributes.position.count;
  const flockDefs = [
    [0, 0.3, 0, 0.55, 0x169eff],
    [-1.9, 1.0, -0.5, 1.1, 0xd83224],
    [1.9, 1.15, -0.35, 1.05, 0xeab22a],
  ];
  const group = new THREE.Group();
  group.name = 'jungle_wildlife_root';
  const mat = new THREE.MeshStandardMaterial({
    name: 'jungle_wildlife_mat',
    vertexColors: true,
    roughness: 0.55,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  for (let i = 0; i < flockDefs.length; i++) {
    const [x, y, z, s, hex] = flockDefs[i];
    const g = nonIdx.clone();
    const col = new THREE.Color(hex);
    const cols = new Float32Array(vCount * 3);
    for (let v = 0; v < vCount; v++) {
      cols[v * 3] = col.r;
      cols[v * 3 + 1] = col.g;
      cols[v * 3 + 2] = col.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = `jungle_wildlife_m0${i}`;
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(s);
    group.add(mesh);
  }
  tpl.dispose();
  if (nonIdx !== tpl) nonIdx.dispose();
  wildlife.dispose();
  return group;
}

/** Builds an exportable Three.js scene for any of the 32 registered Studio entities. */
export function buildEntityExportScene(entityId, ctx = null) {
  ensureHeadlessDom();
  const tex = ctx?.tex || createNullTextures();
  const mats = ctx?.mats || createMaterialLibrary(tex);
  const builders = createEntityBuilders(tex, mats);
  const fn = /** @type {Record<string, () => { root: THREE.Group, totalTris: number, meshCount: number }>} */ (
    builders
  )[entityId];
  if (!fn) throw new Error(`Unknown studio entityId: ${entityId}`);
  return fn();
}

/** Exports a Three.js Object3D to binary `.glb` buffer. */
export async function exportSceneToGlbBuffer(root) {
  installNodeFileReaderPolyfill();
  const exporter = new GLTFExporter();
  const arrayBuffer = await new Promise((resolve, reject) => {
    exporter.parse(root, resolve, reject, { binary: true, includeCustomExtensions: false });
  });
  return Buffer.from(/** @type {ArrayBuffer} */ (arrayBuffer));
}

/** Exports selected (or all 31) registered entities to `.glb` seeds in `outDir`. */
export async function exportEntitySeeds(entityIds, outDir = DEFAULT_OUT_DIR) {
  ensureHeadlessDom();
  fs.mkdirSync(outDir, { recursive: true });
  const tex = createNullTextures();
  const mats = createMaterialLibrary(tex);
  const builders = createEntityBuilders(tex, mats);
  const results = [];
  for (const id of entityIds) {
    const fn = /** @type {Record<string, () => { root: THREE.Group, totalTris: number, meshCount: number }>} */ (
      builders
    )[id];
    if (!fn) throw new Error(`Unknown studio entityId: ${id}`);
    const { root, totalTris, meshCount } = fn();
    const buf = await exportSceneToGlbBuffer(root);
    const outPath = path.join(outDir, `${id}.glb`);
    fs.writeFileSync(outPath, buf);
    results.push({ id, outPath, bytes: buf.length, totalTris, meshCount });
  }
  return results;
}

export async function exportSpikeSeeds(outDir = DEFAULT_OUT_DIR) {
  return exportEntitySeeds(['arwing_mk4', 'radar_bastion'], outDir);
}

export async function exportAllSeeds(outDir = DEFAULT_OUT_DIR) {
  return exportEntitySeeds(Object.keys(STUDIO_ENTITY_SPECS), outDir);
}

function resolveCliEntities(argv) {
  const entIdx = argv.indexOf('--entity');
  if (entIdx >= 0 && argv[entIdx + 1]) {
    return argv[entIdx + 1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const catIdx = argv.indexOf('--category');
  if (catIdx >= 0 && argv[catIdx + 1]) {
    const cat = argv[catIdx + 1].trim();
    return Object.entries(STUDIO_ENTITY_SPECS)
      .filter(([, spec]) => spec.category === cat)
      .map(([id]) => id);
  }
  if (argv.includes('--all')) return Object.keys(STUDIO_ENTITY_SPECS);
  return ['arwing_mk4', 'radar_bastion'];
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const outIdx = process.argv.indexOf('--out-dir');
  const outDir =
    outIdx >= 0 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]) : DEFAULT_OUT_DIR;
  const ids = resolveCliEntities(process.argv);
  const rows = await exportEntitySeeds(ids, outDir);
  let totalBytes = 0;
  let totalTris = 0;
  for (const r of rows) {
    totalBytes += r.bytes;
    totalTris += r.totalTris;
    console.log(
      `[seed-glb] ${r.id.padEnd(18)} ${String(r.meshCount).padStart(2)} meshes, ${String(r.totalTris).padStart(5)} tris, ${(r.bytes / 1024).toFixed(1).padStart(6)} KB -> ${r.outPath}`
    );
  }
  console.log(
    `[seed-glb] TOTAL: ${rows.length} entities, ${totalTris} tris, ${(totalBytes / 1024).toFixed(1)} KB`
  );
}
