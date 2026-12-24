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
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';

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

function toExportMat(srcMat, name) {
  const col = srcMat?.color?.isColor ? srcMat.color.clone() : new THREE.Color(0xc8d4e0);
  return new THREE.MeshStandardMaterial({
    name,
    color: col,
    roughness: Number.isFinite(srcMat?.roughness) ? srcMat.roughness : 0.5,
    metalness: Number.isFinite(srcMat?.metalness) ? srcMat.metalness : 0.2,
    vertexColors: Boolean(srcMat?.vertexColors),
  });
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
function packGenericEntity(entityId, srcRoot, { skipFn = null, extraEmpties = null, rootExtras = {} } = {}) {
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
    const targetName = resolveEntityMeshTargetName(m, spec.meshPrefix, idx);
    idx += 1;
    const geo = cloneGeoForGltf(m.geometry);
    totalTris += geo.index
      ? Math.floor(geo.index.count / 3)
      : Math.floor((geo.attributes.position?.count || 0) / 3);
    const mesh = new THREE.Mesh(geo, toExportMat(m.material, `mat_${targetName}`));
    mesh.name = targetName;
    mesh.userData = { ibTargetName: targetName, ibEntityId: entityId };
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
  for (const child of rig.rollSpinPivot.children) {
    if (!child?.isMesh || !child.name?.startsWith('arwing_')) continue;
    const geo = cloneGeoForGltf(child.geometry);
    totalTris += Math.floor((geo.attributes.position?.count || 0) / 3);
    meshCount += 1;
    const mesh = new THREE.Mesh(geo, toExportMat(child.material, `mat_${child.name}`));
    mesh.name = child.name;
    mesh.userData = { ibTargetName: child.name, ibEntityId: 'arwing_mk4' };
    root.add(mesh);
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
export function buildRadarBastionExportScene(mats = null) {
  ensureHeadlessDom();
  const mLib = mats || createMaterialLibrary(createNullTextures());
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
    const mesh = new THREE.Mesh(geo, toExportMat(m.material, `mat_${m.name}`));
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

function createEntityBuilders(tex, mats) {
  const enemy =
    (id, fn, hasAnim = false) =>
    () => {
      const grp = fn();
      return packGenericEntity(id, grp, {
        extraEmpties: hasAnim
          ? (r) => addAnchorEmpty(r, 'pivot_anim', [0, 0, 0], { animKeys: Object.keys(grp.userData?.anim || {}) })
          : null,
      });
    };
  const boss = (id, fn, primaryKey, getPrimary) => () => {
    const b = fn();
    return packGenericEntity(id, b.root, {
      extraEmpties: (r) => addBossEmpties(r, b, primaryKey, getPrimary(b)),
    });
  };
  const scenery =
    (id, fn, extra = {}) =>
    () => {
      const grp = fn();
      return packGenericEntity(id, grp, extra);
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
    mecha_boa: boss(
      'mecha_boa',
      () => createAmazonBoaBoss(mats),
      'wp_head',
      (b) => b.headGroup
    ),
    oilrig: () => {
      const rig = createOffshoreOilRig(mats, 0);
      const { legSpanX = 10, legSpanZ = 10, deckY = 12 } = rig.userData || {};
      return packGenericEntity('oilrig', rig, {
        skipFn: oilrigSkipVfx(rig),
        extraEmpties: (r) => {
          addAnchorEmpty(r, 'anchor_deckY', [0, deckY, 0], { deckY });
          addAnchorEmpty(r, 'anchor_legSpan', [legSpanX, 0, legSpanZ], { legSpanX, legSpanZ });
        },
      });
    },
    radar_bastion: () => buildRadarBastionExportScene(mats),
    sea_stack: scenery('sea_stack', () => createSeaStack(mats, true, 0)),
    gring: scenery('gring', () => createGRing(false)),
    canyon_cliff: scenery('canyon_cliff', () => createCanyonCliff(mats, 0)),
    canyon_butte: scenery('canyon_butte', () => createDesertButte(mats, true)),
    canyon_bridge: () => {
      const br = createCanyonBridge(mats);
      const { deckY = 14, pierSpanX = 18, deckHalfZ = 6 } = br.userData || {};
      return packGenericEntity('canyon_bridge', br, {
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
        extraEmpties: (r) => addAnchorEmpty(r, 'anchor_deckY', [0, deckY, 0], { deckY, pierSpanX, deckHalfZ }),
      });
    },
    waterfall: () => {
      const wf = createWaterfallPlateau(mats);
      const plateauHeight = wf.userData?.plateauHeight ?? 14;
      return packGenericEntity('waterfall', wf, {
        extraEmpties: (r) => addAnchorEmpty(r, 'anchor_plateauY', [0, plateauHeight, 0], { plateauHeight }),
      });
    },
    boss_backdrop: scenery('boss_backdrop', () => createBossWaterfallBackdrop(mats)),
  };
}

/** Builds an exportable Three.js scene for any of the 31 registered Studio entities. */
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
