/**
 * Live probes for normative documentation catalogs (BGM MIDI scores, 29 3D models, debris budgets).
 * Consumed by `scripts/st4d/extract_constants.mjs` to feed `docs/data/st4d.constants.json` (SSOT).
 */
import * as THREE from 'three';
import { PHASE1_BGM_SCORE } from '../../src/audio/phase1BgmData.js';
import { BOSS_BGM_BPM, BOSS_BGM_PPQ, BOSS_BGM_TRACKS } from '../../src/audio/bossBgmData.js';
import { LEVEL2_BGM_SCORE, BOSS2_BGM_SCORE } from '../../src/audio/level2BgmData.js';
import { LEVEL3_BGM_SCORE, BOSS3_BGM_SCORE } from '../../src/audio/level3BgmData.js';
import { resolveEnemyDebrisBudget } from '../../src/gameplay/enemyDamage.js';
import { createWaspMesh } from '../../src/entities/enemies.js';
import {
  createOffshoreOilRig,
  createRadarBastion,
  createSeaStack,
  createGRing,
} from '../../src/entities/scenery.js';
import { createCanyonBridge, createDesertButte, createRiverBoulder } from '../../src/entities/canyonScenery.js';
import {
  createJungleArch,
  createJungleBank,
  createFloodedSnags,
  createJungleIslet,
  createRiversideCarbet,
  createRiverRaft,
  createBossWaterfallBackdrop,
} from '../../src/entities/jungleScenery.js';

function dummyTexture() {
  const tex = new THREE.DataTexture(new Uint8Array(16 * 4).fill(200), 4, 4);
  tex.needsUpdate = true;
  return tex;
}

function materialProxy() {
  const cache = new Map();
  return new Proxy(
    {},
    {
      get(_t, key) {
        if (typeof key !== 'string') return undefined;
        if (!cache.has(key)) cache.set(key, new THREE.MeshBasicMaterial({ name: `catalog-${key}` }));
        return cache.get(key);
      },
    }
  );
}

function isEffectivelyVisible(obj, stopAt) {
  let cur = obj;
  while (cur && cur !== stopAt) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return Boolean(obj.visible);
}

function measureObject3D(root) {
  let totalMeshes = 0;
  let visibleMeshes = 0;
  let triangles = 0;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    totalMeshes++;
    if (!isEffectivelyVisible(obj, root)) return;
    visibleMeshes++;
    const geo = obj.geometry;
    triangles += geo.index ? geo.index.count / 3 : (geo.attributes.position?.count || 0) / 3;
  });
  return { visibleMeshes, totalMeshes, triangles: Math.round(triangles) };
}

/** Probes all 6 MIDI BGM scores directly from `src/audio/`. */
export function probeBgmScores() {
  const specs = [
    {
      id: 'sector1_corridor',
      label: 'Sector 01 — Corridor',
      symbol: 'PHASE1_BGM_SCORE',
      file: 'src/audio/phase1BgmData.js',
      bpm: PHASE1_BGM_SCORE.bpm,
      ppq: PHASE1_BGM_SCORE.ppq,
      tracks: PHASE1_BGM_SCORE.tracks.length,
    },
    {
      id: 'sector1_boss',
      label: 'Sector 01 — Boss Iron Bastion',
      symbol: 'BOSS_BGM_BPM / BOSS_BGM_PPQ / BOSS_BGM_TRACKS',
      file: 'src/audio/bossBgmData.js',
      bpm: BOSS_BGM_BPM,
      ppq: BOSS_BGM_PPQ,
      tracks: BOSS_BGM_TRACKS.length,
    },
    {
      id: 'sector2_corridor',
      label: 'Sector 02 — Corridor Red Canyon',
      symbol: 'LEVEL2_BGM_SCORE',
      file: 'src/audio/level2BgmData.js',
      bpm: LEVEL2_BGM_SCORE.bpm,
      ppq: LEVEL2_BGM_SCORE.ppq,
      tracks: LEVEL2_BGM_SCORE.tracks.length,
    },
    {
      id: 'sector2_boss',
      label: 'Sector 02 — Boss Canyon Goliath',
      symbol: 'BOSS2_BGM_SCORE',
      file: 'src/audio/level2BgmData.js',
      bpm: BOSS2_BGM_SCORE.bpm,
      ppq: BOSS2_BGM_SCORE.ppq,
      tracks: BOSS2_BGM_SCORE.tracks.length,
    },
    {
      id: 'sector3_corridor',
      label: 'Sector 03 — Corridor Guiana Amazon',
      symbol: 'LEVEL3_BGM_SCORE',
      file: 'src/audio/level3BgmData.js',
      bpm: LEVEL3_BGM_SCORE.bpm,
      ppq: LEVEL3_BGM_SCORE.ppq,
      tracks: LEVEL3_BGM_SCORE.tracks.length,
    },
    {
      id: 'sector3_boss',
      label: 'Sector 03 — Boss Mecha-Boa',
      symbol: 'BOSS3_BGM_SCORE',
      file: 'src/audio/level3BgmData.js',
      bpm: BOSS3_BGM_SCORE.bpm,
      ppq: BOSS3_BGM_SCORE.ppq,
      tracks: BOSS3_BGM_SCORE.tracks.length,
    },
  ];
  return specs.map((s) => ({ ...s, provenance: 'probe' }));
}

/** Probes unified debris pool capacity and adaptive active caps. */
export function probeDebrisPool(arenas) {
  const mob = resolveEnemyDebrisBudget('MOBILE', true);
  const desk = resolveEnemyDebrisBudget('HIGH', false);
  return {
    capacity: arenas.debrisPool.capacity,
    activeCapMobile: mob.maxEnemyActive,
    activeCapDesktop: desk.maxEnemyActive,
    provenance: 'probe',
    src: { file: 'src/entities/worldArenas.js', symbol: 'debrisPool' },
  };
}

function buildEnemyEntry(id, name, sector, sourceFile, root, notes) {
  const prevVis = root.visible;
  root.visible = true;
  const stats = measureObject3D(root);
  root.visible = prevVis;
  return {
    id,
    name,
    category: 'enemy',
    sector,
    sourceFile,
    batching: 'Fusionné (aPartId)',
    ...stats,
    notes,
    provenance: 'probe',
  };
}

function buildBossEntry(id, name, sector, sourceFile, root, batching, notes) {
  const prevVis = root.visible;
  root.visible = true;
  const stats = measureObject3D(root);
  root.visible = prevVis;
  return {
    id,
    name,
    category: 'boss',
    sector,
    sourceFile,
    batching,
    ...stats,
    notes,
    provenance: 'probe',
  };
}

function buildSceneryEntry(id, name, sector, sourceFile, root, batching, notes) {
  root.visible = true;
  const stats = measureObject3D(root);
  return {
    id,
    name,
    category: 'scenery',
    sector,
    sourceFile,
    batching,
    ...stats,
    notes,
    provenance: 'probe',
  };
}

function probeEnemyModels(gPool, textures) {
  const ep = gPool.arenas.enemyPools;
  const waspV0 = createWaspMesh(textures, 0);
  const waspV1 = createWaspMesh(textures, 1);
  return [
    buildEnemyEntry(
      'xfoil',
      'Venom X-Foil',
      'S1',
      'src/entities/enemies.js',
      ep.xfoil.slots[0].mesh,
      '4 ailes en X + membranes cyan/violet'
    ),
    buildEnemyEntry(
      'frigate',
      'Crimson Spire Frigate',
      'S1',
      'src/entities/enemies.js',
      ep.frigate.slots[0].mesh,
      'Frégate lourde à double flèche + nacelles'
    ),
    buildEnemyEntry(
      'skimmer',
      'Hydro-Skimmer',
      'S1',
      'src/entities/enemies.js',
      ep.skimmer.slots[0].mesh,
      'Catamaran rasant la surface océanique'
    ),
    buildEnemyEntry(
      'interceptor',
      'Canyon Interceptor',
      'S2',
      'src/entities/enemies.js',
      ep.interceptor.slots[0].mesh,
      'Chasseur léger à flèche inversée'
    ),
    buildEnemyEntry(
      'crawler',
      'River Crawler',
      'S2',
      'src/entities/enemies.js',
      ep.crawler.slots[0].mesh,
      'Barge amphibie + tourelle double canon'
    ),
    buildEnemyEntry(
      'gunship',
      'Canyon Gunship',
      'S2',
      'src/entities/enemies.js',
      ep.gunship.slots[0].mesh,
      'Canonnière bimoteur à rotors animés'
    ),
    buildEnemyEntry(
      'wasp',
      'Mecha-Toucan (v0)',
      'S3',
      'src/entities/amazonEnemies.js',
      waspV0.root || waspV0,
      'Intercepteur canopée articulé, variante Toucan'
    ),
    buildEnemyEntry(
      'wasp_macaw',
      'Mecha-Ara Macaw (v1)',
      'S3',
      'src/entities/amazonEnemies.js',
      waspV1.root || waspV1,
      'Intercepteur canopée articulé, variante Ara Macaw'
    ),
    buildEnemyEntry(
      'piranha',
      'Mecha-Caiman Skimmer',
      'S3',
      'src/entities/amazonEnemies.js',
      ep.piranha.slots[0].mesh,
      'Hydroglisseur caïman blindé à mâchoires animées'
    ),
    buildEnemyEntry(
      'cayman',
      'Mecha-Mygale Spider-Robot',
      'S3',
      'src/entities/amazonEnemies.js',
      ep.cayman.slots[0].mesh,
      'Araignée-robot 4 pattes articulées (11 OBBs)'
    ),
  ];
}

function probeSceneryModels(mats) {
  const gRingGroup = new THREE.Group();
  gRingGroup.add(createGRing(false), createGRing(true));
  return [
    buildSceneryEntry(
      'oilrig',
      'Offshore Oil Rig',
      'S1',
      'src/entities/scenery.js',
      createOffshoreOilRig(mats),
      'Instancié (partagé)',
      'Plateforme pétrolière (heavy_structure) + torchère'
    ),
    buildSceneryEntry(
      'radar',
      'Marine Radar Bastion',
      'S1',
      'src/entities/scenery.js',
      createRadarBastion(mats),
      'Instancié (partagé)',
      'Bastion radar offshore (heavy_structure)'
    ),
    buildSceneryEntry(
      'seastack',
      'Offshore Sea Stack',
      'S1',
      'src/entities/scenery.js',
      createSeaStack(mats, true),
      'Instancié (partagé)',
      'Pitons rocheux océaniques (rock_terrain)'
    ),
    buildSceneryEntry(
      'bridge',
      'Red Canyon Bridge',
      'S2',
      'src/entities/canyonScenery.js',
      createCanyonBridge(mats),
      'Instancié (partagé)',
      'Pont métallique de canyon (heavy_structure)'
    ),
    buildSceneryEntry(
      'butte',
      'Arizona Canyon Butte',
      'S2',
      'src/entities/canyonScenery.js',
      createDesertButte(mats, true),
      'Instancié (partagé)',
      'Butte grès rouge (rock_terrain)'
    ),
    buildSceneryEntry(
      'boulder',
      'River Canyon Boulder',
      'S2',
      'src/entities/canyonScenery.js',
      createRiverBoulder(mats),
      'Instancié (partagé)',
      'Rocher rivière canyon (rock_terrain)'
    ),
    buildSceneryEntry(
      'junglearch',
      'Guiana Mossy Arch',
      'S3',
      'src/entities/jungleScenery.js',
      createJungleArch(mats),
      'Instancié (partagé)',
      'Arche rocheuse moussue Guyane (rock_terrain)'
    ),
    buildSceneryEntry(
      'junglebank',
      'Amazon Rainforest Bank',
      'S3',
      'src/entities/jungleScenery.js',
      createJungleBank(mats, 0),
      'Instancié (partagé)',
      'Berge forêt amazonienne (visuel hors-couloir)'
    ),
    buildSceneryEntry(
      'snag',
      'Petit-Saut Flooded Snags',
      'S3',
      'src/entities/jungleScenery.js',
      createFloodedSnags(mats, 1),
      'Instancié (partagé)',
      'Troncs noyés Petit-Saut (timber_structure)'
    ),
    buildSceneryEntry(
      'islet',
      'Kourou River Islet',
      'S3',
      'src/entities/jungleScenery.js',
      createJungleIslet(mats, 0),
      'Instancié (partagé)',
      'Îlot rivière Kourou (roche + bois + feuillage)'
    ),
    buildSceneryEntry(
      'carbet',
      'Riverside Carbet Hut',
      'S3',
      'src/entities/jungleScenery.js',
      createRiversideCarbet(mats, 0),
      'Instancié (partagé)',
      'Carbet bois sur pilotis (timber_structure)'
    ),
    buildSceneryEntry(
      'raft',
      'Amazon River Raft',
      'S3',
      'src/entities/jungleScenery.js',
      createRiverRaft(mats, 0),
      'Instancié (partagé)',
      'Radeau fluvial (floating_vessel)'
    ),
    buildSceneryEntry(
      'pirogue',
      'Amazon River Pirogue',
      'S3',
      'src/entities/jungleScenery.js',
      createRiverRaft(mats, 1),
      'Instancié (partagé)',
      'Pirogue fluviale (floating_vessel)'
    ),
    buildSceneryEntry(
      'waterfall',
      'Guiana Plateau Waterfall',
      'S3',
      'src/entities/jungleScenery.js',
      createBossWaterfallBackdrop(mats),
      'Décor boss unique',
      'Cascade plateau Guyane + shader eau'
    ),
    buildSceneryEntry(
      'gring',
      'G-Rings (Gold & Hyper)',
      'S1–S3',
      'src/entities/scenery.js',
      gRingGroup,
      'Partagé (pool 10)',
      'Paire anneaux standard + upgrade (2 meshes/anneau)'
    ),
  ];
}

/** Probes all 29 3D models (1 player, 10 enemy variants, 3 bosses, 15 scenery/G-Rings). */
export function probeModelCatalog(gPool) {
  const mats = materialProxy();
  const textures = { venomMap: dummyTexture(), armorMap: dummyTexture() };
  const arwing = {
    id: 'arwing',
    name: 'Arwing MK-IV',
    category: 'player',
    sector: 'S1–S3',
    sourceFile: 'src/entities/ArwingRig.js',
    batching: 'Fusionné (aPartId)',
    ...measureObject3D(gPool.arwing.shipRoot),
    notes: 'G-Diffuser lofté (12.6°), 7 pièces dégradables GPU, 8 OBBs SSOT, tuyère octogonale',
    provenance: 'probe',
  };
  const bosses = [
    buildBossEntry(
      'bastion',
      'Iron Bastion Boss',
      'S1',
      'src/entities/IronBastionBoss.js',
      gPool.boss.root,
      'Fusionné',
      '3 dômes Fresnel + 4 barbettes + volets blindés'
    ),
    buildBossEntry(
      'goliath',
      'Canyon Goliath Boss',
      'S2',
      'src/entities/CanyonGoliathBoss.js',
      gPool.canyonBoss.root,
      'Fusionné',
      '4 nacelles + 4 lames + canon plasma central'
    ),
    buildBossEntry(
      'boa',
      'Mecha-Boa Boss',
      'S3',
      'src/entities/AmazonBoaBoss.js',
      gPool.boaBoss.root,
      'Multi-segments',
      'Écailles POM + 16 segments + 4 générateurs + 4 tourelles'
    ),
  ];
  return [arwing, ...probeEnemyModels(gPool, textures), ...bosses, ...probeSceneryModels(mats)];
}
