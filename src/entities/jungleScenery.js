// @ts-check
import * as THREE from 'three';
import { getBuiltinLevel } from '../core/levelsBuiltin.js';
import { createRadialCollarGeometry } from '../graphics/waterCollar.js';
import {
  applyMetricBoxUvs,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  addM,
  mergeStaticGeometry,
  sym2,
  makeScenerySlot,
  pushInstancedSlot,
  attachLodApi,
  RENDER_ORDER,
  box,
  cyl,
  ico,
} from './loft.js';
import {
  createWaterfallMaterial,
  createWaterfallMistMaterial,
  buildChute,
  buildGpuMistInstanced,
  buildCorridorMistSpecs,
  buildBossMistSpecs,
  buildBossTepuiRockGeos,
  buildBossWaterfallChutesGeo,
  createGorgeBackdropMesh,
} from './jungleWaterfall.js';
import { createSceneryLodSystem } from './sceneryLod.js';
import {
  RX_NEG,
  addTagged,
  finalizeAoGeos,
  perturbCanopy,
  bakeJungleAO,
  getJungleBankBakedAoGeometries,
  createJungleBank,
  createJungleBankReflectionProxy,
  getFloodedSnagsBakedAoGeometries,
  createFloodedSnags,
  getJungleIsletBakedAoGeometries,
  createJungleIslet,
  createJungleIsletReflectionProxy,
} from './jungleFlora.js';
import {
  buildBossBasinFoliageGeo,
  createJungleFoliageWall,
  createJungleFoliageCanopy,
  createJungleFoliageReflectionProxy,
} from './jungleFoliageCards.js';
import {
  getRiversideCarbetBakedAoGeometries,
  createRiversideCarbet,
  createJungleTreehouse,
  createFloatingLilyPatch,
  getRiverRaftBakedAoGeometries,
  createRiverRaft,
  getJungleArchBakedAoGeometries,
  createJungleArch,
} from './jungleStructures.js';

/** Re-exported Sector 3 flora, foliage-card, and structure builders for the unified jungle scenery barrel. */
export {
  getJungleBankBakedAoGeometries,
  createJungleBank,
  createJungleBankReflectionProxy,
  createJungleFoliageWall,
  createJungleFoliageCanopy,
  createJungleFoliageReflectionProxy,
  getFloodedSnagsBakedAoGeometries,
  createFloodedSnags,
  getJungleIsletBakedAoGeometries,
  createJungleIslet,
  createJungleIsletReflectionProxy,
  getRiversideCarbetBakedAoGeometries,
  createRiversideCarbet,
  createJungleTreehouse,
  createFloatingLilyPatch,
  getRiverRaftBakedAoGeometries,
  createRiverRaft,
  getJungleArchBakedAoGeometries,
  createJungleArch,
};

/**
 * @typedef {import('./loft.js').StaticPartEntry} StaticPartEntry
 * @typedef {import('./sceneryLod.js').ScenerySlot} ScenerySlot
 * @typedef {import('./sceneryLod.js').LodBatch} LodBatch
 * @typedef {import('./jungleFlora.js').JungleFloraMaterials & import('./jungleStructures.js').JungleStructureMaterials & {
 *   waterfallRockMat?: THREE.Material,
 *   waterfallCanopyDeepMat?: THREE.Material,
 *   waterfallCanopyMidMat?: THREE.Material,
 *   waterfallCanopySunMat?: THREE.Material,
 *   jungleFoliageCardMat: THREE.Material
 * }} JungleSceneryMaterials
 */

const WATERFALL_PLATEAU_HEIGHT_M = 14;
const WATERFALL_CORRIDOR_Z = -1480;
const BOSS_BACKDROP_Z = -148;

/** @type {THREE.BufferGeometry[] | null} */
let cachedWaterfallPlateauGeos = null;

/**
 * Returns the 4 process-cached baked-AO geometries (`[rockG, deepG, midG, sunG]`) for `s3_waterfall_plateau`.
 * @returns {THREE.BufferGeometry[]}
 */
export function getWaterfallPlateauBakedAoGeometries() {
  if (cachedWaterfallPlateauGeos) return cachedWaterfallPlateauGeos;
  const h = WATERFALL_PLATEAU_HEIGHT_M;
  const buttress = perturbCanopy(cyl(4.5, 7.8, h + 1.4, 7, 2), 0.18, 0.5);
  const crown = perturbCanopy(ico(6.4, 1), 0.24, 0.72).scale(1.45, 0.52, 1.35);
  const [cliffWall, cliffBack] = [box(180, h + 1, 22), box(44, h + 0.2, 4)];
  const wfRock = mergeStaticGeometry([
    ...sym2(cliffWall, [108, h * 0.5 - 0.5, -8.5]),
    [cliffBack, [0, h * 0.5 - 0.5, 2]],
    ...sym2(buttress, [21, h * 0.5 - 0.4, -14]),
    ...sym2(buttress, [31, h * 0.5 - 0.6, -18.5]),
  ]);
  applyMetricBoxUvs(wfRock, 9.0, 0.04);
  const geos = [
    wfRock,
    mergeStaticGeometry([
      ...sym2(crown, [24, h + 2.8, -3.5]),
      ...sym2(crown, [40, h + 3.8, -6]),
      ...sym2(crown, [28, 6.2, -19.5]),
    ]),
    mergeStaticGeometry(sym2(crown, [30, h + 4.8, -2.5])),
    mergeStaticGeometry(sym2(crown, [27, h + 5.9, -3.2])),
  ];
  [buttress, crown, cliffWall, cliffBack].forEach((x) => x.dispose());
  cachedWaterfallPlateauGeos = finalizeAoGeos(
    geos,
    { radius: 7.5, strength: 1.4, hemiWeight: 0.44, groundY: 0, groundHeight: 3.8, groundStrength: 0.44 },
    256,
    3,
    's3_waterfall_plateau'
  );
  return cachedWaterfallPlateauGeos;
}

/**
 * Builds the Kaieteur-style Guiana plateau escarpment, animated multi-sheet waterfall chutes, GPU mist, and upper river plane (`y = 14 m`).
 * @param {JungleSceneryMaterials} m
 * @param {THREE.Material | null} [oceanMat=null]
 * @param {THREE.Material | null} [sharedWfMat=null]
 * @param {THREE.Material | null} [sharedMistMat=null]
 * @returns {THREE.Group}
 */
export function createWaterfallPlateau(m, oceanMat = null, sharedWfMat = null, sharedMistMat = null) {
  const [g, h] = [new THREE.Group(), WATERFALL_PLATEAU_HEIGHT_M];
  const upperRiverMesh = freezeOne(
    addPart(
      g,
      new THREE.PlaneGeometry(520, 1750, 1, 1),
      oceanMat || new THREE.MeshBasicMaterial({ color: 0x266c8e, side: THREE.DoubleSide }),
      [0, h, 875],
      RX_NEG
    )
  );
  upperRiverMesh.frustumCulled = false;
  const [rockG, deepG, midG, sunG] = getWaterfallPlateauBakedAoGeometries();
  const id = 's3_waterfall_plateau';
  addTagged(g, rockG, m.waterfallRockMat || m.jungleMossRockMat, id);
  addTagged(g, deepG, m.waterfallCanopyDeepMat || m.jungleCanopyDeepMat, id);
  addTagged(g, midG, m.waterfallCanopyMidMat || m.jungleCanopyMidMat, id);
  addTagged(g, sunG, m.waterfallCanopySunMat || m.jungleCanopySunMat, id);
  const waterfallMat = sharedWfMat || createWaterfallMaterial();
  const chutesMesh = addM(
    g,
    waterfallMat,
    [buildChute(36, h + 0.2, 22)],
    ...sym2(buildChute(14, h + 0.2, 19, 8, 8), [10, 0, -0.5])
  );
  chutesMesh.renderOrder = RENDER_ORDER.WATERFALL_CHUTES; // renderOrder contract: gorge(-3) < chutes(-2) < mist(-1) < default(0..10) < additiveFX(11+)
  addM(
    g,
    m.jungleWaterFoamMat,
    [createRadialCollarGeometry(5, 29, 26, 2).scale(1.25, 0.65, 1), [0, 0.16, -22], RX_NEG],
    [new THREE.PlaneGeometry(38, 5.5), [0, h + 0.14, 1.2], RX_NEG]
  );
  const mistMat = sharedMistMat || createWaterfallMistMaterial();
  const mistInst = buildGpuMistInstanced(buildCorridorMistSpecs(), mistMat);
  g.add(mistInst);
  g.userData = { type: 'waterfall', plateauHeight: h, waterfallMat, mistInst, mistMat, upperRiverMesh };
  freezeStaticMatrices(g);
  return g;
}

/**
 * Builds the distant monumental Guiana waterfall backdrop and riverbank amphitheater framing the Level 3 Boss arena (`Z = -148 m`).
 * @param {JungleSceneryMaterials} m
 * @param {THREE.Material | null} [sharedWfMat=null]
 * @param {THREE.Material | null} [sharedMistMat=null]
 * @returns {THREE.Group}
 */
export function createBossWaterfallBackdrop(m, sharedWfMat = null, sharedMistMat = null) {
  const g = addGroup(null, [0, 0, BOSS_BACKDROP_Z]);
  g.visible = false;
  const shoreRock = perturbCanopy(ico(3.2, 0), 0.28, 0.35).scale(1.4, 0.68, 1.6);
  const driftLog = cyl(0.26, 0.42, 6.2, 5, 1);
  /** @type {StaticPartEntry[]} */
  const shoreRocks = [];
  /** @type {StaticPartEntry[]} */
  const shoreLogs = [];
  /** @type {StaticPartEntry[]} */
  const shoreLilies = [];
  /** @type {StaticPartEntry[]} */
  const shoreFlowers = [];
  const lilyPad = cyl(1.3, 1.2, 0.08, 7, 1);
  const lotus = ico(0.3, 0).scale(1.1, 0.65, 1.1);
  for (let i = 0; i < 12; i++) {
    const s = i % 2 === 0 ? -1 : 1;
    const z = 14 + i * 10.6;
    const rx = s * (21.5 + (i % 3) * 2.4);
    shoreRocks.push([shoreRock, [rx, 0.45 + (i % 2) * 0.4, z], [0, i * 1.1, 0]]);
    if (i % 2 === 0) {
      shoreLogs.push([driftLog, [s * 18.8, 0.42, z + 3.2], [Math.PI * 0.46, i * 0.7, s * 0.35]]);
    }
    const lx = s * (12.8 + (i % 4) * 1.35);
    const lz = z - 2.0 + (i % 3) * 2.4;
    shoreLilies.push([lilyPad, [lx, 0.09, lz]], [lilyPad, [lx + s * 1.8, 0.09, lz + 1.6]]);
    if (i % 2 === 0) shoreFlowers.push([lotus, [lx + s * 0.7, 0.27, lz + 0.5]]);
  }
  // Weathered stilt hut & wooden jetty tucked into right basin cove (z_world ~ -60, zero hitbox)
  const hutPost = cyl(0.18, 0.22, 3.8, 5, 1);
  const hutDeck = applyMetricBoxUvs(box(6.8, 0.3, 5.4), 1.8);
  const hutWall = applyMetricBoxUvs(box(4.8, 2.3, 4.2), 1.8);
  const hutRoof = applyMetricBoxUvs(box(6.8, 0.24, 5.8), 1.85);
  const pirogueHull = applyMetricBoxUvs(box(1.5, 0.45, 5.2), 1.8);
  const [hx, hz] = [23.2, 88];
  const shoreMound = perturbCanopy(ico(6.2, 0), 0.24, 0.35).scale(1.65, 0.28, 2.35);
  /** @type {StaticPartEntry[]} */
  const shoreMounds = [];
  for (let i = 0; i < 10; i++) {
    const s = i % 2 === 0 ? -1 : 1;
    shoreMounds.push([shoreMound, [s * (26.5 + (i % 3) * 3.5), -0.45, 18 + i * 12.2], [0, i * 0.8, 0]]);
  }
  const { mainGeo, detailGeo } = buildBossTepuiRockGeos(shoreRocks);
  addPart(g, mainGeo, m.jungleMossRockMat);
  const detailRockMesh = addPart(g, detailGeo, m.jungleMossRockMat);
  detailRockMesh.userData.reflectionExclude = true;
  const logsMesh = addM(g, m.jungleTrunkMat, ...shoreLogs);
  addM(
    g,
    m.jungleTrunkMat,
    [hutPost, [hx - 2.4, 1.8, hz - 2.0]],
    [hutPost, [hx + 2.4, 1.8, hz - 2.0]],
    [hutPost, [hx - 2.4, 1.8, hz + 2.0]],
    [hutPost, [hx + 2.4, 1.8, hz + 2.0]]
  );
  addM(
    g,
    /** @type {THREE.Material} */ (m.woodPlankMat),
    [hutDeck, [hx - 0.6, 2.15, hz]],
    [hutWall, [hx + 0.4, 3.45, hz]],
    [pirogueHull, [-16.2, 0.22, 104], [0, 0.26, 0]]
  );
  addM(g, /** @type {THREE.Material} */ (m.thatchRoofMat), [hutRoof, [hx + 0.2, 4.95, hz], [0, 0, -0.18]]);
  for (const lowMesh of [
    logsMesh,
    addM(g, /** @type {THREE.Material} */ (m.jungleEarthMat), ...shoreMounds),
    addM(g, /** @type {THREE.Material} */ (m.jungleGrassMat), ...shoreLilies),
    addM(g, /** @type {THREE.Material} */ (m.tropicalFlowerMat), ...shoreFlowers),
  ])
    lowMesh.userData.reflectionExclude = true;
  const waterfallMat = sharedWfMat || createWaterfallMaterial();
  const chutesMesh = addPart(g, buildBossWaterfallChutesGeo(), waterfallMat);
  chutesMesh.renderOrder = RENDER_ORDER.WATERFALL_CHUTES; // renderOrder contract: gorge(-3) < chutes(-2) < mist(-1) < default(0..10) < additiveFX(11+)
  chutesMesh.userData.reflectionExclude = true;
  addPart(
    g,
    createRadialCollarGeometry(7, 30, 22, 2),
    m.jungleWaterFoamMat,
    [0, 0.16, 11.5],
    RX_NEG,
    [1.2, 0.5, 1]
  );
  const mistMat = sharedMistMat || createWaterfallMistMaterial();
  const mistInst = buildGpuMistInstanced(buildBossMistSpecs(), mistMat);
  g.add(mistInst);
  bakeJungleAO(g, 8.5, 1.35, 0.42, 4.0, 0.42);
  const gorgeMesh = createGorgeBackdropMesh();
  g.add(gorgeMesh);
  const basinFoliage = addPart(g, buildBossBasinFoliageGeo(1337), m.jungleFoliageCardMat);
  basinFoliage.userData.shadowCaster = false;
  basinFoliage.userData.reflectionExclude = true;
  basinFoliage.frustumCulled = false;
  g.userData = { type: 'bossbackdrop', waterfallMat, mistInst, mistMat, gorgeMesh };
  freezeStaticMatrices(g);
  [shoreRock, shoreMound, driftLog, lilyPad, lotus, hutPost, hutDeck, hutWall, hutRoof, pirogueHull].forEach((x) =>
    x.dispose()
  );
  return g;
}

/** Deterministic S3 hero structure placements (`carbets`, `treehouses`, `arches`) used for bank exclusion zones. */
export const S3_HERO_LAYOUT = Object.freeze({
  carbets: Object.freeze(
    Array.from({ length: 6 }, (_, i) => {
      const s = i % 2 === 0 ? -1 : 1;
      return Object.freeze({
        x: s * (21 + (i % 2) * 1.8),
        z: -40 - i * 54,
        side: s,
        rotY: s < 0 ? 0.22 : Math.PI - 0.22,
        padZ: 15.5,
      });
    })
  ),
  treehouses: Object.freeze(
    [-92, -206, -312].map((z, i) => {
      const s = i % 2 === 0 ? -1 : 1;
      return Object.freeze({ x: s * 23.5, z, side: s, rotY: s < 0 ? 0.25 : Math.PI - 0.25, padZ: 14.5 });
    })
  ),
  arches: Object.freeze([-115, -265].map((z) => Object.freeze({ z, padZ: 12.0 }))),
});

function resolveJungleBatchKey(p) {
  if (p.kind === 'junglebank') return typeof p.variant === 'string' ? p.variant : 'inner_0';
  if (p.kind === 'raft') return `raft_${Number(p.variant) === 1 ? 1 : 0}`;
  return p.kind;
}

function createJungleBatches(lodSys, mats, counts) {
  const withRefl = (tpl, cap, refl) =>
    Object.assign(lodSys.registerInstancedGroup(tpl, Math.max(1, cap)), { reflectionTemplateGroup: refl });
  const c = (k) => Math.max(1, counts[k] || 0);
  const batches = {
    inner_0: withRefl(
      createJungleBank(mats, 0, false),
      c('inner_0'),
      createJungleBankReflectionProxy(mats, 0, false)
    ),
    inner_1: withRefl(
      createJungleBank(mats, 1, false),
      c('inner_1'),
      createJungleBankReflectionProxy(mats, 1, false)
    ),
    outer_0: withRefl(
      createJungleBank(mats, 1, true),
      c('outer_0'),
      createJungleBankReflectionProxy(mats, 1, true)
    ),
    outer_1: withRefl(
      createJungleBank(mats, 2, true),
      c('outer_1'),
      createJungleBankReflectionProxy(mats, 2, true)
    ),
    foliageWall_0: withRefl(
      createJungleFoliageWall(mats, 0),
      c('foliageWall_0'),
      createJungleFoliageReflectionProxy(mats)
    ),
    foliageWall_1: withRefl(
      createJungleFoliageWall(mats, 1),
      c('foliageWall_1'),
      createJungleFoliageReflectionProxy(mats)
    ),
    foliageWall_2: withRefl(
      createJungleFoliageWall(mats, 2),
      c('foliageWall_2'),
      createJungleFoliageReflectionProxy(mats)
    ),
    foliageCanopy_0: lodSys.registerInstancedGroup(createJungleFoliageCanopy(mats, 0), c('foliageCanopy_0')),
    foliageCanopy_1: lodSys.registerInstancedGroup(createJungleFoliageCanopy(mats, 1), c('foliageCanopy_1')),
    foliageCanopy_2: lodSys.registerInstancedGroup(createJungleFoliageCanopy(mats, 2), c('foliageCanopy_2')),
    carbet: lodSys.registerInstancedGroup(createRiversideCarbet(mats, 0), c('carbet')),
    raft_0: lodSys.registerInstancedGroup(createRiverRaft(mats, 0), c('raft_0')),
    raft_1: lodSys.registerInstancedGroup(createRiverRaft(mats, 1), c('raft_1')),
    islet: withRefl(createJungleIslet(mats, 0), c('islet'), createJungleIsletReflectionProxy(mats, 0)),
    snag: lodSys.registerInstancedGroup(createFloodedSnags(mats, 0), c('snag')),
    treehouse: lodSys.registerInstancedGroup(createJungleTreehouse(mats), c('treehouse')),
    lilies: withRefl(
      createFloatingLilyPatch(mats, 0),
      c('lilies'),
      freezeStaticMatrices(
        addM(new THREE.Group(), /** @type {THREE.Material} */ (mats.jungleGrassMat), [
          ico(1.6, 0).scale(1.1, 0.08, 1.1),
          [0, 0.08, 0],
        ])
      )
    ),
    arch: lodSys.registerInstancedGroup(createJungleArch(mats), c('junglearch')),
  };
  for (const [k, b] of Object.entries(batches)) {
    if (b) b.batchKind = k;
  }
  return batches;
}

function resolveWaterfallMaterials(gpuManager) {
  const wfMat = gpuManager?.getOrCreateMaterial
    ? gpuManager.getOrCreateMaterial('s3-waterfall-chute-v2', createWaterfallMaterial, {
        owner: 'sceneryS3',
        scope: 'sector-3',
      })
    : createWaterfallMaterial();
  const mistMat = gpuManager?.getOrCreateMaterial
    ? gpuManager.getOrCreateMaterial('s3-waterfall-mist-v1', createWaterfallMistMaterial, {
        owner: 'sceneryS3',
        scope: 'sector-3',
      })
    : createWaterfallMistMaterial();
  return { wfMat, mistMat };
}

function pushJungleHero(list, worldPropsGroup, mesh, x, y, z, kind, batch = null) {
  mesh.position.set(x, y, z);
  mesh.visible = false;
  worldPropsGroup.add(mesh);
  const item = makeScenerySlot(mesh, kind);
  list.push(item);
  if (batch) batch.slots.push(item);
}

function mountBossAndGorgeBackdrops(list, worldPropsGroup, mats, wfMat, mistMat) {
  list.bossBackdrop = createBossWaterfallBackdrop(mats, wfMat, mistMat);
  worldPropsGroup.add(list.bossBackdrop);
  // Keep the photorealistic 2.5D Guiana Tepui gorge visible across the full S3 corridor
  // (world-anchored at y=0, smoothly gliding into the boss arena during BOSS_APPROACH).
  const gorge = list.bossBackdrop.userData?.gorgeMesh;
  if (!gorge) return;
  worldPropsGroup.add(gorge);
  gorge.visible = false;
  gorge.position.set(0, 0, -252);
  gorge.scale.set(1.32, 1.32, 1);
  gorge.updateMatrix();
  gorge.updateMatrixWorld(true);
  list.gorgeBackdrop = gorge;
}

/**
 * Populates the Level 3 (or custom jungle biome) corridor from a JSON-First `levelDef` SSOT.
 * @param {THREE.Group} worldPropsGroup
 * @param {JungleSceneryMaterials} mats
 * @param {THREE.Material | null} [oceanMat=null]
 * @param {{ getOrCreateMaterial?: (key: string, factory: () => THREE.Material, meta?: any) => THREE.Material } | null} [gpuManager=null]
 * @param {Record<string, any> | null} [levelDef]
 */
export function spawnJungleScenery(
  worldPropsGroup,
  mats,
  oceanMat = null,
  gpuManager = null,
  levelDef = getBuiltinLevel(3)
) {
  /** @type {ScenerySlot[] & { waterfallRig?: ScenerySlot, bossBackdrop?: THREE.Group, gorgeBackdrop?: THREE.Mesh }} */
  const list = [];
  const props = levelDef?.scenery?.props || [];
  const plateauY = levelDef?.corridor?.plateauY ?? WATERFALL_PLATEAU_HEIGHT_M;
  const counts = /** @type {Record<string, number>} */ ({});
  for (const p of props) {
    const k = resolveJungleBatchKey(p);
    counts[k] = (counts[k] || 0) + 1;
  }
  const lodSys = createSceneryLodSystem(worldPropsGroup);
  const batches = createJungleBatches(lodSys, mats, counts);

  let wfProp = null;
  for (const p of props) {
    if (p.kind === 'waterfall') {
      wfProp = p;
    } else if (p.kind === 'junglearch') {
      pushInstancedSlot(
        list,
        batches.arch,
        p.x ?? 0,
        p.y ?? plateauY,
        p.z,
        'junglearch',
        p.scale ?? 1.0,
        p.rotY ?? 0,
        { type: 'junglearch', pierSpanX: 17.5, deckY: 14.5, deckHalfZ: 3.6 }
      );
    } else {
      const batch = batches[resolveJungleBatchKey(p)] || batches.inner_0;
      pushInstancedSlot(
        list,
        batch,
        p.x,
        p.y ?? plateauY,
        p.z,
        p.kind,
        p.scale ?? 1.0,
        p.rotY ?? 0,
        p.meta || { type: p.kind }
      );
    }
  }

  const { wfMat, mistMat } = resolveWaterfallMaterials(gpuManager);
  if (wfProp || levelDef?.waterfall) {
    const wfZ = wfProp?.z ?? levelDef?.waterfall?.startZ ?? WATERFALL_CORRIDOR_Z;
    pushJungleHero(
      list,
      worldPropsGroup,
      createWaterfallPlateau(mats, oceanMat, wfMat, mistMat),
      wfProp?.x ?? 0,
      wfProp?.y ?? 0,
      wfZ,
      'waterfall'
    );
    list.waterfallRig = list[list.length - 1];
  }
  if (levelDef?.bossArena?.hasBackdrop !== false) {
    mountBossAndGorgeBackdrops(list, worldPropsGroup, mats, wfMat, mistMat);
  }
  return attachLodApi(list, lodSys);
}
