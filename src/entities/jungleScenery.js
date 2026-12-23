// @ts-check
import * as THREE from 'three';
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

const HARD_STRUCTURE_EXCLUSIONS = Object.freeze([
  ...S3_HERO_LAYOUT.carbets.map((c) => Object.freeze([c.z, c.side, c.padZ])),
  ...S3_HERO_LAYOUT.treehouses.map((t) => Object.freeze([t.z, t.side, t.padZ])),
  ...S3_HERO_LAYOUT.arches.flatMap((a) =>
    Object.freeze([Object.freeze([a.z, -1, a.padZ]), Object.freeze([a.z, 1, a.padZ])])
  ),
]);
/**
 * @param {number} s
 * @param {number} z
 * @param {number} [pad]
 * @returns {boolean}
 */
const isNearJungleHero = (s, z, pad) =>
  HARD_STRUCTURE_EXCLUSIONS.some(([hz, hs, ez]) => hs === s && Math.abs(z - hz) < (pad ?? ez));

function populateJungleDecor(pushInst, b, side, tau) {
  // Single full-corridor mesh per cluster (ZERO geometry LOD swap, ZERO z-cut popping: smooth IGN dissolve 240-306m!)
  for (let i = 0; i < 36; i++) {
    const s = side(i);
    const z = Math.max(
      -358,
      Math.min(-4, -6 - (i / 36) * 354 + Math.sin(i * 2.3 + 0.7) * 2.2 + Math.cos(i * 5.7) * 1.45)
    );
    const nearHard = isNearJungleHero(s, z);
    const v = (i * 7 + (i >> 2)) % 3;
    const x = s * (nearHard ? 37.5 + (i % 3) * 1.1 : 17.6 + ((i * 5) % 4) * 0.65);
    const rotY = (s > 0 ? 0 : Math.PI) + ((i % 7) - 3) * 0.14;
    const sc = (nearHard ? 1.24 : 1.12) + ((i * 3) % 5) * 0.08;
    pushInst(b.foliageWall[v], x, z, 'junglebank', sc, rotY, { type: 'junglebank' });
  }
  for (let i = 0; i < 24; i++) {
    const s = side(i);
    const z = -11 - (i / 24) * 350 + Math.cos(i * 1.9) * 2.8;
    const nearHard = isNearJungleHero(s, z, 16.0);
    const v = (i * 5 + (i >> 1)) % 3;
    const x = s * (nearHard ? 38.5 + (i % 3) * 1.2 : 21.4 + ((i * 7) % 4) * 0.9);
    const rotY = (i * 2.39996) % tau;
    const sc = 1.08 + ((i * 3) % 4) * 0.09;
    pushInst(b.foliageCanopy[v], x, z, 'junglebank', sc, rotY, { type: 'junglebank' });
  }
  for (let i = 0; i < S3_HERO_LAYOUT.treehouses.length; i++) {
    const th = S3_HERO_LAYOUT.treehouses[i];
    pushInst(b.treehouse, th.x, th.z, 'junglebank', 1.05, th.rotY, {
      type: 'junglebank',
    });
  }
  for (let i = 0; i < 28; i++) {
    const s = side(i);
    pushInst(
      b.lilies,
      s * (9.2 + (i % 4) * 1.05),
      -18 - i * 11.8,
      'lilies',
      0.9 + (i % 3) * 0.16,
      (i * 1.45) % tau,
      {
        type: 'lilies',
      }
    );
  }
}

/**
 * Populates the Level 3 Guiana/Amazonia corridor using instanced full-corridor batches (0 LOD swap),
 * attaching the waterfall plateau rig (`list.waterfallRig`) and boss backdrop (`list.bossBackdrop`).
 * @param {THREE.Group} worldPropsGroup
 * @param {JungleSceneryMaterials} mats
 * @param {THREE.Material | null} [oceanMat=null]
 * @param {{ getOrCreateMaterial?: (key: string, factory: () => THREE.Material, meta?: any) => THREE.Material } | null} [gpuManager=null]
 */
export function spawnJungleScenery(worldPropsGroup, mats, oceanMat = null, gpuManager = null) {
  /** @type {ScenerySlot[] & { waterfallRig?: ScenerySlot, bossBackdrop?: THREE.Group }} */
  const list = [];
  const lodSys = createSceneryLodSystem(worldPropsGroup);
  /**
   * @param {THREE.Object3D} tpl
   * @param {number} cap
   * @param {THREE.Object3D} refl
   */
  const withRefl = (tpl, cap, refl) =>
    Object.assign(lodSys.registerInstancedGroup(tpl, cap), { reflectionTemplateGroup: refl });
  const b = {
    inner: [0, 1].map((v) =>
      withRefl(createJungleBank(mats, v, false), 16, createJungleBankReflectionProxy(mats, v, false))
    ),
    outer: [1, 2].map((v) =>
      withRefl(createJungleBank(mats, v, true), 10, createJungleBankReflectionProxy(mats, v, true))
    ),
    foliageWall: [0, 1, 2].map((v) =>
      withRefl(createJungleFoliageWall(mats, v), 14, createJungleFoliageReflectionProxy(mats))
    ),
    foliageCanopy: [0, 1, 2].map((v) => lodSys.registerInstancedGroup(createJungleFoliageCanopy(mats, v), 10)),
    carbet: lodSys.registerInstancedGroup(createRiversideCarbet(mats, 0), 6),
    raft: [0, 1].map((v) => lodSys.registerInstancedGroup(createRiverRaft(mats, v), 3)),
    islet: withRefl(createJungleIslet(mats, 0), 5, createJungleIsletReflectionProxy(mats, 0)),
    snag: lodSys.registerInstancedGroup(createFloodedSnags(mats, 0), 5),
    treehouse: lodSys.registerInstancedGroup(createJungleTreehouse(mats), 3),
    lilies: withRefl(
      createFloatingLilyPatch(mats, 0),
      28,
      freezeStaticMatrices(
        addM(new THREE.Group(), /** @type {THREE.Material} */ (mats.jungleGrassMat), [
          ico(1.6, 0).scale(1.1, 0.08, 1.1),
          [0, 0.08, 0],
        ])
      )
    ),
    arch: lodSys.registerHeroHorizonGroup(createJungleArch(mats), 2),
  };
  /**
   * @param {LodBatch} batch
   * @param {number} x
   * @param {number} z
   * @param {string} kind
   * @param {number} sc
   * @param {number} rotY
   * @param {Record<string, any>} ud
   */
  const pushInst = (batch, x, z, kind, sc, rotY, ud) =>
    pushInstancedSlot(list, batch, x, WATERFALL_PLATEAU_HEIGHT_M, z, kind, sc, rotY, ud);
  /**
   * @param {THREE.Object3D} mesh
   * @param {number} y
   * @param {number} z
   * @param {string} kind
   * @param {LodBatch | null} [batch=null]
   */
  const pushHero = (mesh, y, z, kind, batch = null) => {
    mesh.position.set(0, y, z);
    mesh.visible = false;
    worldPropsGroup.add(mesh);
    const item = makeScenerySlot(mesh, kind);
    list.push(item);
    if (batch) batch.slots.push(item);
  };
  const [tau, side] = [Math.PI * 2, /** @param {number} i */ (i) => (i % 2 === 0 ? -1 : 1)];
  for (let i = 0; i < 32; i++) {
    const [s, z] = [side(i), -14 - i * 10.8];
    pushInst(
      b.inner[i % 2],
      s * (26.5 + ((i * 5) % 7) + (isNearJungleHero(s, z, 14.5) ? 10.5 : 0)),
      z,
      'junglebank',
      1.32 + (i % 3) * 0.08,
      (i * 0.85) % tau,
      { type: 'junglebank' }
    );
  }
  for (let i = 0; i < 20; i++)
    pushInst(
      b.outer[i % 2],
      side(i) * (41 + ((i * 7) % 11)),
      -18 - i * 17.5,
      'junglebank',
      1.78 + (i % 3) * 0.12,
      (i * 1.3) % tau,
      { type: 'junglebank' }
    );
  for (let i = 0; i < S3_HERO_LAYOUT.carbets.length; i++) {
    const c = S3_HERO_LAYOUT.carbets[i];
    pushInst(b.carbet, c.x, c.z, 'carbet', 1.2, c.rotY, {
      type: 'carbet',
      height: 6,
    });
  }
  for (let i = 0; i < 6; i++) {
    const [s, isPirogue] = [side(i), i % 2 === 1];
    pushInst(
      b.raft[i % 2],
      s * (7.2 + ((i * 3) % 5)),
      -28 - i * 54,
      'raft',
      1.32,
      s * 0.22 + ((i % 3) - 1) * 0.2,
      { type: 'raft', isPirogue, height: isPirogue ? 2.8 : 2.7 }
    );
  }
  for (let i = 0; i < 5; i++)
    pushInst(b.islet, side(i) * (16 + ((i * 4) % 7)), -58 - i * 62, 'islet', 1.18, (i * 1.2) % tau, {
      type: 'islet',
      height: 11.2,
    });
  for (let i = 0; i < 5; i++)
    pushInst(b.snag, side(i) * (13 + ((i * 3) % 6)), -74 - i * 58, 'snag', 1.16, (i * 0.95) % tau, {
      type: 'snag',
      height: 11 + (i % 3) * 3.5,
    });
  populateJungleDecor(pushInst, b, side, tau);
  for (let i = 0; i < S3_HERO_LAYOUT.arches.length; i++) {
    pushHero(createJungleArch(mats), WATERFALL_PLATEAU_HEIGHT_M, S3_HERO_LAYOUT.arches[i].z, 'junglearch', b.arch);
  }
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
  pushHero(createWaterfallPlateau(mats, oceanMat, wfMat, mistMat), 0, WATERFALL_CORRIDOR_Z, 'waterfall');
  list.waterfallRig = list[list.length - 1];
  list.bossBackdrop = createBossWaterfallBackdrop(mats, wfMat, mistMat);
  worldPropsGroup.add(list.bossBackdrop);
  return attachLodApi(list, lodSys);
}
