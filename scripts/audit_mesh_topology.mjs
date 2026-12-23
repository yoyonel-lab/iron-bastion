#!/usr/bin/env node
/**
 * Global Watertight (Closed 2-Manifold) & BVH Self-Intersection Auditor for 100% of Iron Bastion meshes.
 *
 * Headless Node execution (0 browser, < 4s). Instantiates player, 3 bosses, 10 enemy variants, debris,
 * S1/S2/S3 scenery, reflection/shadow proxies, and environment sheets via `createDomMock` + real material library.
 *
 * Usage:
 *   node scripts/audit_mesh_topology.mjs [--fast] [--json] [--markdown] [--write-baseline] [--report-only] [--filter <tok1|tok2>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { analyzeMeshTopology, evaluateTopologyPolicy, TOPOLOGY_CLASS } from '../src/core/meshTopology.js';
import { createDomMock } from '../tests/helpers/mocks.mjs';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createArwingDebrisGeometries } from '../src/entities/arwingGeometry.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import {
  createXFoilMesh,
  createFrigateMesh,
  createHydroSkimmerMesh,
  createCrawlerMesh,
  createInterceptorMesh,
  createGunshipMesh,
  createWaspMesh,
  createPiranhaMesh,
  createCaymanMesh,
} from '../src/entities/enemies.js';
import { createEnemyDebrisGeometries } from '../src/entities/enemyDebris.js';
import { createOffshoreOilRig, createRadarBastion, createSeaStack, createGRing } from '../src/entities/scenery.js';
import {
  createCanyonCliff,
  createDesertButte,
  createCanyonBridge,
  createRiverBoulder,
} from '../src/entities/canyonScenery.js';
import {
  createJungleArch,
  createJungleBank,
  createJungleBankReflectionProxy,
  createJungleFoliageWall,
  createJungleFoliageCanopy,
  createJungleFoliageReflectionProxy,
  createFloodedSnags,
  createJungleIslet,
  createJungleIsletReflectionProxy,
  createRiversideCarbet,
  createJungleTreehouse,
  createFloatingLilyPatch,
  createRiverRaft,
  createWaterfallPlateau,
  createBossWaterfallBackdrop,
} from '../src/entities/jungleScenery.js';
import { createGorgeBackdropMesh } from '../src/entities/jungleWaterfall.js';
import {
  buildIronBastionShadowProxyGeometry,
  buildGoliathShadowProxyGeometry,
  buildBoaShadowProxyGeometry,
} from '../src/graphics/bossShadows.js';
import { buildOceanSurfaceGeometry } from '../src/graphics/environmentWater.js';
import { createBiomeParallaxCurtains } from '../src/graphics/parallaxCurtains.js';
import { createBiomeVistaRings } from '../src/graphics/backdrop.js';
import { createPyroOctagonGeometry } from '../src/graphics/pyroVfx.js';
import { createRadialCollarGeometry } from '../src/graphics/waterCollar.js';
import { buildMergedReflectionGeometry } from '../src/graphics/waterReflectionProxies.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = path.join(ROOT_DIR, 'scripts', 'lib', 'mesh_topology_baseline.json');

const { STRICT_CLOSED_2_MANIFOLD, TERRAIN_SKIRT_OPEN_BOTTOM, OPEN_MANIFOLD_SHEET } = TOPOLOGY_CLASS;

/** Material keys from `createMaterialLibrary` representing explicitly open 2D/sheet surfaces. */
const EXPLICIT_SHEET_MAT_KEYS = new Set([
  'jungleWaterFoamMat',
  'jungleFoliageCardMat',
  'waterFoamMat',
  'laserGlowMat',
  'shieldMat',
  'flameMat',
]);

/** Material name / shader patterns corresponding to intentional open sheets (waterfalls, mist, sky, glow). */
const EXPLICIT_SHEET_MAT_NAMES =
  /(?:waterfallMat|chute|mist|foam|foliage|gorge|curtain|vista|ocean|water|glow|beam|flame|shield|exhaust)/i;
const EXPLICIT_SOLID_MAT_NAMES =
  /(?:Rock|Canopy|Earth|Grass|Trunk|Snag|Bark|Wood|Stone|Hull|Deck|Plank|Thatch|Metal|Armor|Flower)/i;

function parseArgs(argv) {
  const opts = {
    fast: false,
    json: false,
    markdown: false,
    writeBaseline: false,
    reportOnly: false,
    filter: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') continue;
    if (a === '--fast') opts.fast = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--markdown') opts.markdown = true;
    else if (a === '--write-baseline') opts.writeBaseline = true;
    else if (a === '--report-only') opts.reportOnly = true;
    else if (a === '--filter') {
      const val = argv[++i];
      if (!val || val.startsWith('--')) {
        console.error(
          '[audit:topology] --filter requires a pipe-delimited substring token (e.g. --filter arwing|boa).'
        );
        process.exit(1);
      }
      opts.filter = val
        .toLowerCase()
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean);
    } else {
      console.warn(`[audit:topology] WARN: ignoring unknown argument "${a}"`);
    }
  }
  return opts;
}

/**
 * Deterministic PRNG seed for repeatable procedural scenery instantiation.
 */
function installSeededRandom(seed = 0xc0ffee) {
  let s = seed >>> 0;
  Math.random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Transforms a mesh's BufferGeometry into root-relative world space (accounting for negative-det mirrors).
 * Note: for `THREE.InstancedMesh`, audits the prototype geometry only (`instanceMatrix` placements are not
 * expanded, so inter-instance overlaps are out of scope for the generator topology audit).
 * @param {THREE.Mesh} mesh
 * @param {THREE.Matrix4} invRoot
 */
function extractRootSpaceGeometry(mesh, invRoot) {
  const geo = mesh.geometry;
  const posAttr = geo.attributes?.position;
  if (!posAttr) return { positions: new Float32Array(0), indices: null };

  const mat = new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld);
  const flipWinding = mat.determinant() < 0;
  const count = posAttr.count;
  const positions = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mat);
    positions[i * 3] = v.x;
    positions[i * 3 + 1] = v.y;
    positions[i * 3 + 2] = v.z;
  }

  let indices = null;
  if (geo.index) {
    const src = geo.index.array;
    indices = new Uint32Array(src.length);
    for (let i = 0; i < src.length; i += 3) {
      indices[i] = src[i];
      indices[i + 1] = flipWinding ? src[i + 2] : src[i + 1];
      indices[i + 2] = flipWinding ? src[i + 1] : src[i + 2];
    }
  } else if (flipWinding) {
    indices = new Uint32Array(count);
    for (let i = 0; i < count; i += 3) {
      indices[i] = i;
      indices[i + 1] = i + 2;
      indices[i + 2] = i + 1;
    }
  }
  return { positions, indices };
}

/**
 * Identifies the semantic material key of a mesh using the library reverse map or material name/type.
 */
function resolveMaterialTag(mesh, matKeyByObj) {
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!mat) return 'noMat';
  const key = matKeyByObj.get(mat);
  if (key) return key;
  if (mat.name) return mat.name;
  if (mat.isShaderMaterial) return mat.transparent ? 'shaderTransparent' : 'shaderOpaque';
  return mat.type || 'unknownMat';
}

/**
 * Classifies a child mesh into one of the 3 declarative topology classes.
 */
function resolveMeshPolicy(spec, mesh, matTag) {
  if (spec.classifyMesh) {
    const custom = spec.classifyMesh(mesh, matTag);
    if (custom) return custom;
  }
  if (spec.assetClass === OPEN_MANIFOLD_SHEET) {
    return { assetClass: OPEN_MANIFOLD_SHEET, groundCutoff: null };
  }
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  const isAdditiveVfx = Boolean(mat?.blending === THREE.AdditiveBlending);
  const isBasicSheet = Boolean(mat?.isMeshBasicMaterial && (mat.transparent || mat.side === THREE.DoubleSide));
  const isSheetName = EXPLICIT_SHEET_MAT_NAMES.test(matTag) && !EXPLICIT_SOLID_MAT_NAMES.test(matTag);
  const isSheetMat =
    EXPLICIT_SHEET_MAT_KEYS.has(matTag) ||
    isSheetName ||
    isAdditiveVfx ||
    isBasicSheet ||
    Boolean(mesh.isInstancedMesh && mat?.transparent) ||
    Boolean(mat?.isShaderMaterial && mat?.transparent);
  if (isSheetMat) {
    return { assetClass: OPEN_MANIFOLD_SHEET, groundCutoff: null };
  }
  return {
    assetClass: spec.assetClass,
    groundCutoff: spec.groundCutoff ?? null,
  };
}

/**
 * Builds an Object3D wrapper for standalone BufferGeometry or geometry dictionary factories.
 */
function wrapGeometries(geoOrMap) {
  const group = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ name: 'solidGeo' });
  if (geoOrMap?.isBufferGeometry) {
    const m = new THREE.Mesh(geoOrMap, mat);
    m.name = 'geo';
    group.add(m);
    return group;
  }
  for (const [key, geo] of Object.entries(geoOrMap || {})) {
    if (!geo?.isBufferGeometry) continue;
    const m = new THREE.Mesh(geo, mat);
    m.name = key;
    group.add(m);
  }
  return group;
}

/**
 * Wraps a scene-mutating factory (e.g. parallax curtains, vista rings) into a root Object3D.
 */
function captureSceneFactory(factory) {
  const scene = new THREE.Scene();
  factory(scene);
  return scene;
}

/**
 * Declarative registry covering 100% of Iron Bastion procedural 3D assets across S1/S2/S3 + proxies + sheets.
 */
function buildEntityRegistry(textures, mats) {
  const bastion = createIronBastionBoss(mats);
  const goliath = createCanyonGoliathBoss(mats);
  const boa = createAmazonBoaBoss(mats);
  const oilRigV0 = createOffshoreOilRig(mats, 0);
  const bossWaterfall = createBossWaterfallBackdrop(mats);

  return [
    // --- Player ---
    {
      id: 'arwing',
      sector: 'S1-S3',
      category: 'player',
      sourceFile: 'src/entities/ArwingRig.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createArwingRig(textures).shipRoot,
    },
    {
      id: 'arwing_debris',
      sector: 'S1-S3',
      category: 'player',
      sourceFile: 'src/entities/arwingGeometry.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => wrapGeometries(createArwingDebrisGeometries()),
    },

    // --- Bosses (3) + Boss Shadow Proxies ---
    {
      id: 'boss_bastion',
      sector: 'S1',
      category: 'boss',
      sourceFile: 'src/entities/IronBastionBoss.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => bastion.root,
    },
    {
      id: 'boss_goliath',
      sector: 'S2',
      category: 'boss',
      sourceFile: 'src/entities/CanyonGoliathBoss.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => goliath.root,
    },
    {
      id: 'boss_boa',
      sector: 'S3',
      category: 'boss',
      sourceFile: 'src/entities/AmazonBoaBoss.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => boa.root,
    },
    {
      id: 'proxy_shadow_bosses',
      sector: 'S1-S3',
      category: 'proxy',
      sourceFile: 'src/graphics/bossShadows.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () =>
        wrapGeometries({
          bastion: buildIronBastionShadowProxyGeometry(bastion),
          goliath: buildGoliathShadowProxyGeometry(goliath),
          boa: buildBoaShadowProxyGeometry(),
        }),
    },

    // --- Enemies (10 variants) + Enemy Debris ---
    {
      id: 'enemy_xfoil',
      sector: 'S1',
      category: 'enemy',
      sourceFile: 'src/entities/enemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createXFoilMesh(textures),
    },
    {
      id: 'enemy_frigate',
      sector: 'S1',
      category: 'enemy',
      sourceFile: 'src/entities/enemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      classifyMesh: (mesh) =>
        mesh.material?.isMeshBasicMaterial ? { assetClass: OPEN_MANIFOLD_SHEET, groundCutoff: null } : null,
      root: () => createFrigateMesh(textures),
    },
    {
      id: 'enemy_skimmer',
      sector: 'S1',
      category: 'enemy',
      sourceFile: 'src/entities/enemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createHydroSkimmerMesh(textures),
    },
    {
      id: 'enemy_interceptor',
      sector: 'S2',
      category: 'enemy',
      sourceFile: 'src/entities/enemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createInterceptorMesh(textures),
    },
    {
      id: 'enemy_crawler',
      sector: 'S2',
      category: 'enemy',
      sourceFile: 'src/entities/enemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createCrawlerMesh(textures),
    },
    {
      id: 'enemy_gunship',
      sector: 'S2',
      category: 'enemy',
      sourceFile: 'src/entities/enemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createGunshipMesh(textures),
    },
    {
      id: 'enemy_wasp_v0',
      sector: 'S3',
      category: 'enemy',
      sourceFile: 'src/entities/amazonEnemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => {
        const w = createWaspMesh(textures, 0);
        return w.root || w;
      },
    },
    {
      id: 'enemy_wasp_v1',
      sector: 'S3',
      category: 'enemy',
      sourceFile: 'src/entities/amazonEnemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => {
        const w = createWaspMesh(textures, 1);
        return w.root || w;
      },
    },
    {
      id: 'enemy_piranha',
      sector: 'S3',
      category: 'enemy',
      sourceFile: 'src/entities/amazonEnemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createPiranhaMesh(textures),
    },
    {
      id: 'enemy_cayman',
      sector: 'S3',
      category: 'enemy',
      sourceFile: 'src/entities/amazonEnemies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createCaymanMesh(textures),
    },
    {
      id: 'enemy_debris',
      sector: 'S1-S3',
      category: 'enemy',
      sourceFile: 'src/entities/enemyDebris.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      classifyMesh: (mesh) =>
        mesh.name === 'gunship_rotor' ? { assetClass: OPEN_MANIFOLD_SHEET, groundCutoff: null } : null,
      root: () => wrapGeometries(createEnemyDebrisGeometries()),
    },

    // --- Sector 1 Scenery ---
    {
      id: 's1_oilrig_v0',
      sector: 'S1',
      category: 'scenery',
      sourceFile: 'src/entities/sceneryProps.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => oilRigV0,
    },
    {
      id: 's1_oilrig_v1',
      sector: 'S1',
      category: 'scenery',
      sourceFile: 'src/entities/sceneryProps.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createOffshoreOilRig(mats, 1),
    },
    {
      id: 's1_radar',
      sector: 'S1',
      category: 'scenery',
      sourceFile: 'src/entities/scenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createRadarBastion(mats),
    },
    {
      id: 's1_seastack_tall',
      sector: 'S1',
      category: 'scenery',
      sourceFile: 'src/entities/seaStackScenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createSeaStack(mats, true, 0),
    },
    {
      id: 's1_seastack_short',
      sector: 'S1',
      category: 'scenery',
      sourceFile: 'src/entities/seaStackScenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createSeaStack(mats, false, 1),
    },
    {
      id: 's1_gring',
      sector: 'S1-S3',
      category: 'scenery',
      sourceFile: 'src/entities/scenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => {
        const g = new THREE.Group();
        g.add(createGRing(false), createGRing(true));
        return g;
      },
    },

    // --- Sector 2 Scenery ---
    {
      id: 's2_cliff_v0',
      sector: 'S2',
      category: 'scenery',
      sourceFile: 'src/entities/canyonScenery.js',
      assetClass: TERRAIN_SKIRT_OPEN_BOTTOM,
      groundCutoff: -0.5,
      root: () => createCanyonCliff(mats, 0),
    },
    {
      id: 's2_cliff_v1',
      sector: 'S2',
      category: 'scenery',
      sourceFile: 'src/entities/canyonScenery.js',
      assetClass: TERRAIN_SKIRT_OPEN_BOTTOM,
      groundCutoff: -0.5,
      root: () => createCanyonCliff(mats, 1),
    },
    {
      id: 's2_butte_tall',
      sector: 'S2',
      category: 'scenery',
      sourceFile: 'src/entities/canyonScenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createDesertButte(mats, true),
    },
    {
      id: 's2_butte_short',
      sector: 'S2',
      category: 'scenery',
      sourceFile: 'src/entities/canyonScenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createDesertButte(mats, false),
    },
    {
      id: 's2_bridge',
      sector: 'S2',
      category: 'scenery',
      sourceFile: 'src/entities/canyonScenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createCanyonBridge(mats),
    },
    {
      id: 's2_boulder',
      sector: 'S2',
      category: 'scenery',
      sourceFile: 'src/entities/canyonScenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createRiverBoulder(mats),
    },

    // --- Sector 3 Scenery ---
    {
      id: 's3_jungle_arch',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleStructures.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createJungleArch(mats),
    },
    {
      id: 's3_jungle_bank_v0',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleFlora.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      classifyMesh: (_mesh, matTag) =>
        matTag === 'jungleEarthMat' ? { assetClass: TERRAIN_SKIRT_OPEN_BOTTOM, groundCutoff: -0.5 } : null,
      root: () => createJungleBank(mats, 0, false),
    },
    {
      id: 's3_jungle_bank_outer',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleFlora.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      classifyMesh: (_mesh, matTag) =>
        matTag === 'jungleEarthMat' ? { assetClass: TERRAIN_SKIRT_OPEN_BOTTOM, groundCutoff: -0.5 } : null,
      root: () => createJungleBank(mats, 1, true),
    },
    {
      id: 's3_jungle_bank_proxy',
      sector: 'S3',
      category: 'proxy',
      sourceFile: 'src/entities/jungleFlora.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      classifyMesh: (_mesh, matTag) =>
        matTag === 'jungleEarthMat' ? { assetClass: TERRAIN_SKIRT_OPEN_BOTTOM, groundCutoff: -0.5 } : null,
      root: () => createJungleBankReflectionProxy(mats, 0, false),
    },
    {
      id: 's3_foliage_wall',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleFoliageCards.js',
      assetClass: OPEN_MANIFOLD_SHEET,
      root: () => createJungleFoliageWall(mats, 0),
    },
    {
      id: 's3_foliage_canopy',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleFoliageCards.js',
      assetClass: OPEN_MANIFOLD_SHEET,
      root: () => createJungleFoliageCanopy(mats, 0),
    },
    {
      id: 's3_foliage_proxy',
      sector: 'S3',
      category: 'proxy',
      sourceFile: 'src/entities/jungleFoliageCards.js',
      assetClass: OPEN_MANIFOLD_SHEET,
      root: () => createJungleFoliageReflectionProxy(mats),
    },
    {
      id: 's3_flooded_snags_v0',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleFlora.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createFloodedSnags(mats, 0),
    },
    {
      id: 's3_flooded_snags_v1',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleFlora.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createFloodedSnags(mats, 1),
    },
    {
      id: 's3_jungle_islet_v0',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleFlora.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createJungleIslet(mats, 0),
    },
    {
      id: 's3_jungle_islet_v1',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleFlora.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createJungleIslet(mats, 1),
    },
    {
      id: 's3_jungle_islet_proxy',
      sector: 'S3',
      category: 'proxy',
      sourceFile: 'src/entities/jungleFlora.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createJungleIsletReflectionProxy(mats, 0),
    },
    {
      id: 's3_carbet_v0',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleStructures.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createRiversideCarbet(mats, 0),
    },
    {
      id: 's3_carbet_v1',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleStructures.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createRiversideCarbet(mats, 1),
    },
    {
      id: 's3_treehouse',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleStructures.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createJungleTreehouse(mats),
    },
    {
      id: 's3_lily_patch',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleStructures.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createFloatingLilyPatch(mats, 0),
    },
    {
      id: 's3_raft',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleStructures.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createRiverRaft(mats, 0),
    },
    {
      id: 's3_pirogue',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleStructures.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => createRiverRaft(mats, 1),
    },
    {
      id: 's3_waterfall_plateau',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleScenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      classifyMesh: (mesh, matTag) => {
        if (mesh.geometry?.type === 'PlaneGeometry' || matTag === 'MeshBasicMaterial') {
          return { assetClass: OPEN_MANIFOLD_SHEET, groundCutoff: null };
        }
        return null;
      },
      root: () => createWaterfallPlateau(mats),
    },
    {
      id: 's3_boss_waterfall',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleScenery.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      classifyMesh: (mesh, matTag) => {
        if (matTag === 'shaderOpaque' && mesh.renderOrder === 1) {
          return { assetClass: OPEN_MANIFOLD_SHEET, groundCutoff: null };
        }
        return null;
      },
      root: () => bossWaterfall,
    },
    {
      id: 's3_gorge_backdrop',
      sector: 'S3',
      category: 'scenery',
      sourceFile: 'src/entities/jungleWaterfall.js',
      assetClass: OPEN_MANIFOLD_SHEET,
      root: () => createGorgeBackdropMesh(),
    },

    // --- Reflection Proxies & Environment Sheets ---
    {
      id: 'proxy_reflection_oilrig',
      sector: 'S1',
      category: 'proxy',
      sourceFile: 'src/graphics/waterReflectionProxies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => wrapGeometries(buildMergedReflectionGeometry(oilRigV0)),
    },
    {
      id: 'proxy_reflection_boss_wf',
      sector: 'S3',
      category: 'proxy',
      sourceFile: 'src/graphics/waterReflectionProxies.js',
      assetClass: STRICT_CLOSED_2_MANIFOLD,
      root: () => wrapGeometries(buildMergedReflectionGeometry(bossWaterfall)),
    },
    {
      id: 'env_ocean_surface',
      sector: 'S1-S3',
      category: 'environment',
      sourceFile: 'src/graphics/environmentWater.js',
      assetClass: OPEN_MANIFOLD_SHEET,
      root: () => wrapGeometries(buildOceanSurfaceGeometry('HIGH')),
    },
    {
      id: 'env_parallax_curtains',
      sector: 'S1-S3',
      category: 'environment',
      sourceFile: 'src/graphics/parallaxCurtains.js',
      assetClass: OPEN_MANIFOLD_SHEET,
      root: () => captureSceneFactory((sc) => createBiomeParallaxCurtains(sc)),
    },
    {
      id: 'env_vista_rings',
      sector: 'S1-S3',
      category: 'environment',
      sourceFile: 'src/graphics/backdrop.js',
      assetClass: OPEN_MANIFOLD_SHEET,
      root: () => captureSceneFactory((sc) => createBiomeVistaRings(sc)),
    },
    {
      id: 'env_vfx_sheets',
      sector: 'S1-S3',
      category: 'environment',
      sourceFile: 'src/graphics/pyroVfx.js',
      assetClass: OPEN_MANIFOLD_SHEET,
      root: () =>
        wrapGeometries({
          pyroOctagon: createPyroOctagonGeometry(),
          radialCollar: createRadialCollarGeometry(5, 29, 26, 2),
        }),
    },
  ];
}

/**
 * Audits every child Mesh under an entity spec root.
 */
function auditEntitySpec(spec, matKeyByObj, checkSelfIntersections) {
  const root = spec.root();
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const entries = [];
  const tagCounts = new Map();

  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    const matTag = resolveMaterialTag(obj, matKeyByObj);
    const baseTag = obj.name ? `${obj.name}:${matTag}` : matTag;
    const seen = tagCounts.get(baseTag) || 0;
    tagCounts.set(baseTag, seen + 1);
    const meshTag = seen === 0 ? baseTag : `${baseTag}#${seen}`;
    const key = `${spec.id}::${meshTag}`;
    const policy = resolveMeshPolicy(spec, obj, matTag);
    const meshData = extractRootSpaceGeometry(obj, invRoot);
    const report = analyzeMeshTopology(meshData, {
      checkSelfIntersections,
      groundCutoff: policy.groundCutoff,
    });
    const verdict = evaluateTopologyPolicy(report, policy);
    const topLoop = report.boundaryLoops[0] || null;

    entries.push({
      key,
      entityId: spec.id,
      meshTag,
      sector: spec.sector,
      category: spec.category,
      sourceFile: spec.sourceFile,
      assetClass: policy.assetClass,
      groundCutoff: policy.groundCutoff,
      rawTris: report.rawTris,
      validTris: report.validTris,
      degenerateTris: report.degenerateTris,
      weldedVertices: report.weldedVertices,
      boundaryEdges: report.boundaryEdges,
      boundaryEdgesAboveCutoff: report.boundaryEdgesAboveCutoff,
      maxBoundaryY: report.maxBoundaryY,
      boundaryLoopCount: report.boundaryLoops.length,
      topBoundaryLoop: topLoop
        ? {
            edgeCount: topLoop.edgeCount,
            minY: Number(topLoop.minY.toFixed(3)),
            maxY: Number(topLoop.maxY.toFixed(3)),
            centroid: topLoop.centroid.map((c) => Number(c.toFixed(2))),
          }
        : null,
      nonManifoldEdges: report.nonManifoldEdges,
      pinchVertices: report.pinchVertices,
      windingConflicts: report.windingConflicts,
      shellCount: report.shellCount,
      euler: report.euler,
      genus: report.genus,
      signedVolume: Number(report.signedVolume.toFixed(3)),
      invertedShells: report.invertedShells,
      zeroVolumeShells: report.zeroVolumeShells,
      isWatertight: report.isWatertight,
      selfIntersectionChecked: report.selfIntersectionChecked,
      selfIntersectingPairs: report.selfIntersectingPairs,
      selfIntersectionCrossingPairs: report.selfIntersectionCrossingPairs,
      selfIntersectionCoplanarPairs: report.selfIntersectionCoplanarPairs,
      selfIntersectingTris: report.selfIntersectingTris,
      topologicalPass: verdict.topologicalPass,
      geometricPass: verdict.geometricPass,
      pass: verdict.pass,
      violations: verdict.violations,
    });
  });

  return entries;
}

/**
 * Extracts compact ratchet metrics stored in `mesh_topology_baseline.json`.
 */
function toBaselineEntry(e) {
  return {
    assetClass: e.assetClass,
    degenerateTris: e.degenerateTris,
    boundaryEdges: e.assetClass === STRICT_CLOSED_2_MANIFOLD ? e.boundaryEdges : 0,
    boundaryEdgesAboveCutoff: e.assetClass === TERRAIN_SKIRT_OPEN_BOTTOM ? e.boundaryEdgesAboveCutoff : 0,
    nonManifoldEdges: e.nonManifoldEdges,
    pinchVertices: e.pinchVertices,
    windingConflicts: e.windingConflicts,
    invertedShells: e.invertedShells,
    zeroVolumeShells: e.zeroVolumeShells,
    selfIntersectingPairs: e.selfIntersectingPairs,
  };
}

/**
 * Checks a single audited mesh against its ratchet baseline cap (or zero-debt for new meshes).
 */
function checkRatchetEntry(entry, baselineMap, fast) {
  const base = baselineMap ? baselineMap[entry.key] : null;
  const metrics = [
    ['degenerateTris', entry.degenerateTris],
    ['boundaryEdges', entry.assetClass === STRICT_CLOSED_2_MANIFOLD ? entry.boundaryEdges : 0],
    [
      'boundaryEdgesAboveCutoff',
      entry.assetClass === TERRAIN_SKIRT_OPEN_BOTTOM ? entry.boundaryEdgesAboveCutoff : 0,
    ],
    ['nonManifoldEdges', entry.nonManifoldEdges],
    ['pinchVertices', entry.pinchVertices],
    ['windingConflicts', entry.windingConflicts],
    ['invertedShells', entry.invertedShells],
    ['zeroVolumeShells', entry.zeroVolumeShells],
  ];
  if (!fast) metrics.push(['selfIntersectingPairs', entry.selfIntersectingPairs]);

  const regressions = [];
  const improvements = [];
  for (const [field, cur] of metrics) {
    const cap = base ? (base[field] ?? 0) : 0;
    if (cur > cap) regressions.push(`${field}: ${cur} > cap ${cap}`);
    else if (base && cur < cap) improvements.push(`${field}: ${cur} < cap ${cap}`);
  }
  return { isNew: !base, regressions, improvements };
}

function shortClassLabel(assetClass) {
  if (assetClass === STRICT_CLOSED_2_MANIFOLD) return 'STRICT';
  return assetClass === TERRAIN_SKIRT_OPEN_BOTTOM ? 'SKIRT' : 'SHEET';
}

function formatMarkdownRows(failing) {
  const rows = [
    '\n| Mesh | Sector | Class | Tris | Deg | Bnd | Bnd>Cut | NM | Pinch | Wind | InvV | Self(X/C) | Topo |',
    '| :--- | :---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |',
  ];
  for (const r of failing) {
    const selfStr = r.selfIntersectionChecked
      ? `${r.selfIntersectionCrossingPairs}/${r.selfIntersectionCoplanarPairs}`
      : 'skip';
    rows.push(
      `| \`${r.key}\` | ${r.sector} | ${shortClassLabel(r.assetClass)} | ${r.rawTris} | ${r.degenerateTris} | ${r.boundaryEdges} | ${r.boundaryEdgesAboveCutoff} | ${r.nonManifoldEdges} | ${r.pinchVertices} | ${r.windingConflicts} | ${r.invertedShells + r.zeroVolumeShells} | ${selfStr} | ${r.topologicalPass ? 'OK' : 'FAIL'} |`
    );
  }
  return rows;
}

function formatTextRows(failing) {
  const rows = [`  Pathologies (${failing.length} meshes with topo or self-intersection findings):`];
  for (const r of failing) {
    const loopInfo =
      r.topBoundaryLoop && r.assetClass !== OPEN_MANIFOLD_SHEET
        ? ` topLoop(e=${r.topBoundaryLoop.edgeCount}, y=[${r.topBoundaryLoop.minY}..${r.topBoundaryLoop.maxY}])`
        : '';
    rows.push(
      `    - ${r.key} [${r.assetClass}] tris=${r.rawTris} deg=${r.degenerateTris} bnd=${r.boundaryEdges} nm=${r.nonManifoldEdges} pinch=${r.pinchVertices} wind=${r.windingConflicts} inv=${r.invertedShells}/${r.zeroVolumeShells} self=${r.selfIntersectionCrossingPairs}x+${r.selfIntersectionCoplanarPairs}c${loopInfo}`
    );
  }
  return rows;
}

/**
 * Formats a concise human-readable terminal report (or Markdown table).
 */
function formatSummary(results, summary, elapsedMs, opts, ratchet) {
  const lines = [
    `[audit:topology] ${results.length} meshes (${summary.entities} entities, ${summary.totalTris} tris) in ${elapsedMs.toFixed(0)} ms (mode=${opts.fast ? 'fast' : 'full'})`,
    `  Classes: STRICT=${summary.byClass.STRICT_CLOSED_2_MANIFOLD} | SKIRT=${summary.byClass.TERRAIN_SKIRT_OPEN_BOTTOM} | SHEET=${summary.byClass.OPEN_MANIFOLD_SHEET}`,
    `  Pass: topo=${summary.topoPass}/${results.length}, geo=${summary.geoPass}/${results.length}, full=${summary.fullPass}/${results.length}`,
  ];

  const failing = results.filter((r) => !r.pass);
  if (opts.markdown) lines.push(...formatMarkdownRows(failing));
  else if (failing.length > 0) lines.push(...formatTextRows(failing));

  if (ratchet.regressions.length > 0) {
    lines.push(`\n[ratchet] FAIL (${ratchet.regressions.length} regressions):`);
    for (const reg of ratchet.regressions) lines.push(`  ! ${reg.key}: ${reg.details.join(', ')}`);
  } else if (ratchet.hasBaseline) {
    lines.push(`[ratchet] OK (0 regressions vs baseline; ${ratchet.improvements.length} improvements)`);
  }
  if (ratchet.staleKeys.length > 0) {
    const sample = ratchet.staleKeys.slice(0, 5).join(', ');
    lines.push(`[ratchet] WARN (${ratchet.staleKeys.length} stale baseline keys absent from audit): ${sample}`);
  }
  return lines.join('\n');
}

function summarizeResults(results, entityCount) {
  const byClass = {
    STRICT_CLOSED_2_MANIFOLD: 0,
    TERRAIN_SKIRT_OPEN_BOTTOM: 0,
    OPEN_MANIFOLD_SHEET: 0,
  };
  let totalTris = 0;
  let topoPass = 0;
  let geoPass = 0;
  let fullPass = 0;
  for (const r of results) {
    byClass[r.assetClass] = (byClass[r.assetClass] || 0) + 1;
    totalTris += r.rawTris;
    if (r.topologicalPass) topoPass++;
    if (r.geometricPass) geoPass++;
    if (r.pass) fullPass++;
  }
  return { entities: entityCount, totalTris, byClass, topoPass, geoPass, fullPass };
}

function writeBaselineFile(results, opts) {
  if (opts.fast || opts.filter) {
    console.error('[audit:topology] --write-baseline requires full unfiltered run (omit --fast and --filter).');
    process.exit(1);
  }
  const baselineObj = {
    schemaVersion: 1,
    generatedBy: 'scripts/audit_mesh_topology.mjs',
    meshCount: results.length,
    meshes: Object.fromEntries(results.map((r) => [r.key, toBaselineEntry(r)])),
  };
  fs.mkdirSync(path.dirname(BASELINE_PATH), { recursive: true });
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(baselineObj, null, 2)}\n`);
  console.log(
    `[audit:topology] Wrote baseline (${results.length} meshes) -> ${path.relative(ROOT_DIR, BASELINE_PATH)}`
  );
}

function loadBaselineMeshes(opts) {
  if (!fs.existsSync(BASELINE_PATH)) {
    if (!opts.reportOnly) {
      console.error(
        `[ratchet] FAIL: baseline introuvable (${path.relative(ROOT_DIR, BASELINE_PATH)}). Le gate exige un baseline committé.`
      );
      process.exit(1);
    }
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  } catch (err) {
    console.error(`[ratchet] FAIL: baseline JSON illisible (${err.message})`);
    process.exit(1);
  }
  if (parsed?.schemaVersion !== 1 || !parsed?.meshes || typeof parsed.meshes !== 'object') {
    console.error(`[ratchet] FAIL: baseline invalide (schemaVersion=${parsed?.schemaVersion}, attendu=1).`);
    process.exit(1);
  }
  return parsed.meshes;
}

function evaluateRatchet(results, opts) {
  const baselineData = loadBaselineMeshes(opts);
  const ratchet = { hasBaseline: baselineData !== null, regressions: [], improvements: [], staleKeys: [] };
  if (!baselineData) return ratchet;
  const seenKeys = new Set();
  for (const r of results) {
    seenKeys.add(r.key);
    const chk = checkRatchetEntry(r, baselineData, opts.fast);
    if (chk.regressions.length > 0) ratchet.regressions.push({ key: r.key, details: chk.regressions });
    if (chk.improvements.length > 0) ratchet.improvements.push({ key: r.key, details: chk.improvements });
  }
  if (!opts.filter) {
    for (const key of Object.keys(baselineData)) {
      if (!seenKeys.has(key)) ratchet.staleKeys.push(key);
    }
  }
  return ratchet;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = performance.now();

  createDomMock();
  installSeededRandom(0xc0ffee);
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0.016 });
  const matKeyByObj = new Map(Object.entries(mats).map(([k, m]) => [m, k]));

  const registry = buildEntityRegistry(textures, mats).filter(
    (spec) => !opts.filter || opts.filter.some((tok) => spec.id.toLowerCase().includes(tok))
  );
  const results = [];
  for (const spec of registry) results.push(...auditEntitySpec(spec, matKeyByObj, !opts.fast));
  const elapsedMs = performance.now() - t0;
  const summary = summarizeResults(results, registry.length);

  if (opts.writeBaseline) {
    writeBaselineFile(results, opts);
    return;
  }

  const ratchet = evaluateRatchet(results, opts);
  if (opts.json) {
    console.log(JSON.stringify({ elapsedMs: Number(elapsedMs.toFixed(1)), summary, ratchet, results }, null, 2));
  } else {
    console.log(formatSummary(results, summary, elapsedMs, opts, ratchet));
  }
  if (!opts.reportOnly && ratchet.hasBaseline && ratchet.regressions.length > 0) process.exit(1);
}

main();
