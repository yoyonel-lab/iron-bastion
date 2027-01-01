// @ts-check
/**
 * Sector 04 Far Cry 6 real 3D insular vegetation orchestrator (1× through 5×+).
 * Composes procedural geometries, Lambert shaders, scale-invariant scatterers,
 * multi-angle impostors, HLOD clusters, and hierarchical quadtree streaming.
 * @module graphics/s4FoliageAssets
 */
import * as THREE from 'three';
import { S4_CANOPY_CLUSTER_CELL_M, partitionCanopyClusters } from './s4FoliageCluster.js';
import {
  buildCanopyClusterGeo,
  buildCirqueCanopyGeo,
  buildCoastalBushGeo,
  buildCoconutBarkTextures,
  buildDuneGrassGeo,
  buildPalmGeometries,
} from './s4FoliageGeometries.js';
import {
  S4_BUSH_IMPOSTOR_SPEC as B_SPEC,
  S4_CANOPY_CLUSTER_SPEC as CL_SPEC,
  S4_CANOPY_IMPOSTOR_SPEC as C_SPEC,
  S4_PALM_IMPOSTOR_SPEC as P_SPEC,
  buildFoliageImpostorGeo,
  buildFoliageImpostorMaterial,
} from './s4FoliageImpostor.js';
import { buildBarkMaterial, buildFoliageMaterial, buildOpaqueFoliageMaterial } from './s4FoliageMaterials.js';
import {
  buildFoliageSpatialLayer,
  compactLayerToInstancedMesh,
  countMaskBits,
  createLayerBitmask,
  selectFoliageCells,
} from './s4FoliageQuadtree.js';
import {
  isInFlightCorridor,
  scatterCirqueCanopy,
  scatterCoastalBushes,
  scatterCoconutPalms,
  scatterDuneGrass,
} from './s4FoliageScatter.js';
import { DEFAULT_S4_TERRAIN_BOUNDS } from './s4TerrainQuadtree.js';

export {
  buildCanopyClusterGeo,
  buildCirqueCanopyGeo,
  buildCoastalBushGeo,
  buildCoconutBarkTextures,
  buildDuneGrassGeo,
  buildPalmGeometries,
  isInFlightCorridor,
  scatterCirqueCanopy,
  scatterCoastalBushes,
  scatterDuneGrass,
  scatterCoconutPalms,
};

const _dummyObj = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const REQUIRED_OPTS = [
  'canopyImpostorAlbedoTex',
  'canopyImpostorNormalTex',
  'canopyClusterAlbedoTex',
  'canopyClusterNormalTex',
  'palmImpostorAlbedoTex',
  'palmImpostorNormalTex',
  'bushImpostorAlbedoTex',
  'bushImpostorNormalTex',
  'camLocalPosUniform',
];

function initStreamedMesh(geo, mat, capacity, name, renderOrder) {
  const inst = new THREE.InstancedMesh(geo, mat, capacity);
  inst.name = name;
  inst.renderOrder = renderOrder;
  inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const colAttr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  colAttr.setUsage(THREE.DynamicDrawUsage);
  inst.instanceColor = colAttr;
  inst.count = Math.min(1, capacity); // count >= 1 so renderer.compile() precompiles all 3 shared programs
  inst.visible = true;
  inst.frustumCulled = false;
  return inst;
}

function writePalmInstance(p, matOut, matOff, trunkColOut, colOff, frondColOut, colAltOff) {
  _dummyObj.position.set(p.x, p.y, p.z);
  _dummyObj.rotation.set((p.tint - 0.5) * 0.04, p.ry, -p.lean);
  _dummyObj.scale.set(p.sx, p.sy, p.sz);
  _dummyObj.updateMatrix();
  matOut.set(_dummyObj.matrix.elements, matOff);
  const bShade = 0.72 + p.tint * 0.34;
  _tmpColor.setRGB(bShade, bShade * 0.96, bShade * 0.9);
  trunkColOut[colOff] = _tmpColor.r;
  trunkColOut[colOff + 1] = _tmpColor.g;
  trunkColOut[colOff + 2] = _tmpColor.b;
  if (frondColOut) {
    const f = p.tint;
    _tmpColor.setRGB(0.84 + f * 0.16, 0.82 + f * 0.14, 0.72 + (1 - f) * 0.14);
    frondColOut[colAltOff] = _tmpColor.r;
    frondColOut[colAltOff + 1] = _tmpColor.g;
    frondColOut[colAltOff + 2] = _tmpColor.b;
  }
}

function makeFloraWriter(mode) {
  return (it, matOut, matOff, colOut, colOff) => {
    _dummyObj.position.set(it.x, it.y, it.z);
    _dummyObj.rotation.set(0, it.ry, 0);
    _dummyObj.scale.set(it.sx, it.sy, it.sz);
    _dummyObj.updateMatrix();
    matOut.set(_dummyObj.matrix.elements, matOff);
    const t = it.tint;
    if (mode === 1) _tmpColor.setRGB(0.72 + t * 0.24, 0.74 + t * 0.2, 0.52 + t * 0.18);
    else if (mode === 2) {
      const deep = t < 0.52 ? 0.56 + t * 0.3 : 0.72 + (t - 0.52) * 0.36;
      _tmpColor.setRGB(deep * (0.72 + t * 0.18), deep * (0.9 + t * 0.1), deep * 0.62);
    } else _tmpColor.setRGB(0.62 + t * 0.22, 0.74 + t * 0.18, 0.5 + (1 - t) * 0.14);
    colOut[colOff] = _tmpColor.r;
    colOut[colOff + 1] = _tmpColor.g;
    colOut[colOff + 2] = _tmpColor.b;
  };
}

function createFoliageMaterials(opts, timeU, fogFarU) {
  const { albedoTex, normalTex, camLocalPosUniform: camU, fogColorUniform: fogU, sunDirUniform: sunU } = opts;
  const { barkMap, barkNormalMap } = buildCoconutBarkTextures();
  const pF0 = /** @type {[number, number]} */ ([P_SPEC.lod0FadeOut[0], P_SPEC.lod0FadeOut[1]]);
  const pF1 = /** @type {[number, number]} */ ([P_SPEC.lod1FadeOut[0], P_SPEC.lod1FadeOut[1]]);
  const bF0 = /** @type {[number, number]} */ ([B_SPEC.lod0FadeOut[0], B_SPEC.lod0FadeOut[1]]);
  const cF0 = /** @type {[number, number]} */ ([C_SPEC.fadeRange[0], C_SPEC.fadeRange[1]]);
  const mkB = (fIn, fOut) => buildBarkMaterial(fogU, timeU, barkMap, barkNormalMap, fIn, fOut, fogFarU);
  const mkF = (fIn, fOut, w, s, rgb, /** @type {THREE.Side} */ side = THREE.DoubleSide) =>
    buildFoliageMaterial(albedoTex, normalTex, fogU, sunU, timeU, fIn, fOut, w, s, rgb, fogFarU, side);
  const mkI = (aKey, nKey, fIn, fOut, spec) =>
    buildFoliageImpostorMaterial({
      albedoTex: opts[aKey],
      normalTex: opts[nKey],
      camLocalPosUniform: camU,
      fogColorUniform: fogU,
      fogFarUniform: fogFarU,
      sunDirUniform: sunU,
      timeUniform: timeU,
      fadeInRange: fIn,
      fadeOutRange: fOut,
      spec,
    });
  return {
    barkMap,
    barkNormalMap,
    trunkMat0: mkB([-1, -1], pF0),
    trunkMat1: mkB(pF0, pF1),
    frondMat0: mkF([-1, -1], pF0, 0.028, 0.28, new THREE.Vector3(0.76, 0.78, 0.64)),
    frondMat1: buildOpaqueFoliageMaterial(
      fogU,
      sunU,
      timeU,
      pF0,
      pF1,
      0.02,
      0.22,
      new THREE.Vector3(0.76, 0.78, 0.64),
      fogFarU
    ),
    palmImpMat: mkI(
      'palmImpostorAlbedoTex',
      'palmImpostorNormalTex',
      P_SPEC.lod2FadeIn,
      P_SPEC.lod2FadeOut,
      P_SPEC
    ),
    bushMat: mkF([-1, -1], bF0, 0.065, 0.18, new THREE.Vector3(0.32, 0.48, 0.22)),
    bushImpMat: mkI(
      'bushImpostorAlbedoTex',
      'bushImpostorNormalTex',
      B_SPEC.lod1FadeIn,
      B_SPEC.lod1FadeOut,
      B_SPEC
    ),
    grassMat: mkF([-1, -1], [190, 280], 0.125, 0.18, new THREE.Vector3(0.42, 0.5, 0.24), THREE.FrontSide),
    canopyMat: mkF([-1, -1], cF0, 0.032, 0.08, new THREE.Vector3(0.2, 0.34, 0.14)),
    canopyImpMat: mkI(
      'canopyImpostorAlbedoTex',
      'canopyImpostorNormalTex',
      C_SPEC.fadeRange,
      C_SPEC.lod1FadeOut,
      C_SPEC
    ),
    canopySoloImpMat: mkI(
      'canopyImpostorAlbedoTex',
      'canopyImpostorNormalTex',
      C_SPEC.fadeRange,
      [-1, -1],
      C_SPEC
    ),
    canopyClusterMat: mkI(
      'canopyClusterAlbedoTex',
      'canopyClusterNormalTex',
      CL_SPEC.fadeInRange,
      [-1, -1],
      CL_SPEC
    ),
  };
}

function resetActiveStats(s) {
  s.visibleCells = s.culledSubtrees = s.activePalmL0 = s.activePalmL1 = s.activePalmL2 = 0;
  s.activeBushes = s.activeBushesL1 = s.activeGrass = s.activeCanopy = 0;
  s.activeCanopyL0 = s.activeCanopyL1 = s.activeCanopySolo = s.activeCanopyCluster = 0;
  s.activeTris = s.activeDrawCalls = 0;
  s.savedPct = 100;
  s.uploadedThisFrame = false;
}

function collectScatterSets(sampleHeight, rng, contactAoCollector, rockAnchors, bounds) {
  const palms = scatterCoconutPalms(sampleHeight, rng, contactAoCollector, bounds);
  const bushes = scatterCoastalBushes(sampleHeight, rng, palms, rockAnchors, contactAoCollector, bounds);
  /** @type {Array<{x:number,y:number,z:number}>} */
  const grassAnchors = [...palms];
  for (let i = 0; i < bushes.length; i += 2) grassAnchors.push(bushes[i]);
  for (let i = 0; i < rockAnchors.length; i++) grassAnchors.push(rockAnchors[i]);
  const grass = scatterDuneGrass(sampleHeight, rng, grassAnchors);
  const canopy = scatterCirqueCanopy(sampleHeight, rng, bounds);
  const { clusters: canopyClusters, soloTrees: canopySolo } = partitionCanopyClusters(
    canopy,
    S4_CANOPY_CLUSTER_CELL_M,
    3
  );
  const soloSet = new Set(canopySolo);
  const canopyDense = canopy.filter((t) => !soloSet.has(t));
  return { palms, bushes, grass, canopy, canopyDense, canopySolo, canopyClusters };
}

/**
 * Builds the complete Far Cry 6 real 3D vegetation system for Sector 04.
 * @param {THREE.Group} parent
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {{
 *   albedoTex: THREE.Texture,
 *   normalTex: THREE.Texture,
 *   canopyImpostorAlbedoTex: THREE.Texture,
 *   canopyImpostorNormalTex: THREE.Texture,
 *   canopyClusterAlbedoTex: THREE.Texture,
 *   canopyClusterNormalTex: THREE.Texture,
 *   palmImpostorAlbedoTex: THREE.Texture,
 *   palmImpostorNormalTex: THREE.Texture,
 *   bushImpostorAlbedoTex: THREE.Texture,
 *   bushImpostorNormalTex: THREE.Texture,
 *   camLocalPosUniform: { value: THREE.Vector3 },
 *   fogColorUniform: { value: THREE.Color },
 *   fogFarUniform?: { value: number },
 *   clusterStreamMax?: number,
 *   sunDirUniform: { value: THREE.Vector3 },
 *   contactAoCollector: Array<{x:number,y:number,z:number,r:number}>,
 *   rockAnchors?: Array<{x:number,y:number,z:number,sx:number}>,
 *   bounds?: { halfX: number, halfZ: number, sizeX: number, sizeZ: number },
 *   rng: () => number,
 * }} opts
 */
export function buildS4FoliageSystem(parent, sampleHeight, opts) {
  for (const key of REQUIRED_OPTS) {
    if (!opts[key])
      throw new Error(
        `buildS4FoliageSystem requires all impostor textures and camLocalPosUniform (missing ${key})`
      );
  }
  const {
    contactAoCollector,
    rockAnchors = [],
    bounds = DEFAULT_S4_TERRAIN_BOUNDS,
    fogFarUniform = { value: 5600 },
    clusterStreamMax = CL_SPEC.streamRange[1],
    rng,
  } = opts;
  const timeUniform = { value: 0 };
  const { palms, bushes, grass, canopy, canopyDense, canopySolo, canopyClusters } = collectScatterSets(
    sampleHeight,
    rng,
    contactAoCollector,
    rockAnchors,
    bounds
  );
  const lod0 = buildPalmGeometries(true);
  const lod1 = buildPalmGeometries(false);
  const bushGeo = buildCoastalBushGeo();
  const grassGeo = buildDuneGrassGeo();
  const canopyGeo = buildCirqueCanopyGeo();
  const palmImpGeo = buildFoliageImpostorGeo(P_SPEC.cutout);
  const bushImpGeo = buildFoliageImpostorGeo(B_SPEC.cutout);
  const canopyImpGeo = buildFoliageImpostorGeo(C_SPEC.cutout);
  const canopyClusterGeo = buildFoliageImpostorGeo(CL_SPEC.cutout);
  const mats = createFoliageMaterials(opts, timeUniform, fogFarUniform);

  const isScaled = bounds.sizeX > DEFAULT_S4_TERRAIN_BOUNDS.sizeX * 1.1;
  const [pCap, bCap, gCap, cCap, cdCap, csCap, clCap] = [
    palms,
    bushes,
    grass,
    canopy,
    canopyDense,
    canopySolo,
    canopyClusters,
  ].map((a) => Math.max(1, a.length));
  const pCap0 = isScaled ? Math.min(pCap, 2048) : pCap;
  const pCap1 = isScaled ? Math.min(pCap, 4096) : pCap;
  const bCap0 = isScaled ? Math.min(bCap, 4096) : bCap;
  const gCap0 = isScaled ? Math.min(gCap, 4096) : gCap;
  const cCap0 = isScaled ? Math.min(cCap, 4096) : cCap;
  const cdCap1 = isScaled ? Math.min(cdCap, 16384) : cdCap;
  const meshes = [
    initStreamedMesh(lod0.trunkGeo, mats.trunkMat0, pCap0, 'S4_Palms_Trunk_LOD0', 6),
    initStreamedMesh(lod0.frondsGeo, mats.frondMat0, pCap0, 'S4_Palms_Fronds_LOD0', 9),
    initStreamedMesh(lod1.trunkGeo, mats.trunkMat1, pCap1, 'S4_Palms_Trunk_LOD1', 6),
    initStreamedMesh(lod1.frondsGeo, mats.frondMat1, pCap1, 'S4_Palms_Fronds_LOD1', 9),
    initStreamedMesh(palmImpGeo, mats.palmImpMat, pCap, 'S4_Palms_Impostor_LOD2', 9),
    initStreamedMesh(bushGeo, mats.bushMat, bCap0, 'S4_Coastal_Bushes_3D', 9),
    initStreamedMesh(bushImpGeo, mats.bushImpMat, bCap, 'S4_Coastal_Bushes_Impostor_LOD1', 9),
    initStreamedMesh(grassGeo, mats.grassMat, gCap0, 'S4_Coastal_Grass_3D', 9),
    initStreamedMesh(canopyGeo, mats.canopyMat, cCap0, 'S4_Cirque_Canopy_3D', 9),
    initStreamedMesh(canopyImpGeo, mats.canopyImpMat, cdCap1, 'S4_Cirque_Canopy_Impostor_LOD1', 9),
    initStreamedMesh(canopyImpGeo, mats.canopySoloImpMat, csCap, 'S4_Cirque_Canopy_Solo_Impostor_LOD1', 9),
    initStreamedMesh(canopyClusterGeo, mats.canopyClusterMat, clCap, 'S4_Cirque_Canopy_Cluster_LOD2', 9),
  ];
  const [t0, f0, t1, f1, pI, b0, bI, g0, c0, cI, cSoloI, cl0] = meshes;
  const layers = [
    buildFoliageSpatialLayer(palms, writePalmInstance, 26, 12, true, bounds),
    buildFoliageSpatialLayer(bushes, makeFloraWriter(0), 8, 6, false, bounds),
    buildFoliageSpatialLayer(grass, makeFloraWriter(1), 4, 2.5, false, bounds),
    buildFoliageSpatialLayer(canopy, makeFloraWriter(2), 24, 22, false, bounds),
    buildFoliageSpatialLayer(canopyDense, makeFloraWriter(2), 24, 22, false, bounds),
    buildFoliageSpatialLayer(canopySolo, makeFloraWriter(2), 24, 22, false, bounds),
    buildFoliageSpatialLayer(canopyClusters, makeFloraWriter(2), 48, 55, false, bounds),
  ];
  const { maskWords, cellTotal } = layers[0];
  const totalNonEmptyMask = new Uint32Array(maskWords);
  const visMask = new Uint32Array(maskWords);
  for (let w = 0; w < maskWords; w++) {
    totalNonEmptyMask[w] = layers.reduce((acc, layer) => acc | layer.nonEmptyMask[w], 0);
  }
  const masks = Array.from({ length: 10 }, () => createLayerBitmask(maskWords));
  const visIndices = new Int32Array(cellTotal);
  const visDMin = new Float32Array(cellTotal);
  const visDMax = new Float32Array(cellTotal);
  const selStats = { visibleCells: 0, culledSubtrees: 0, culledCells: 0 };
  const palmPair0 = [t0, f0];
  const palmPair1 = [t1, f1];
  const palmImpColors = [layers[0].srcColorsAlt];
  const palmL2Max = Math.max(P_SPEC.lod2StreamRange[1], clusterStreamMax);
  const group = new THREE.Group();
  group.name = 'S4_FarCry6_Foliage_Group';
  for (const m of meshes) group.add(m);
  parent.add(group);

  const triOf = (geo) => Math.round(geo.index ? geo.index.count / 3 : 0);
  const allGeos = [
    lod0.trunkGeo,
    lod0.frondsGeo,
    lod1.trunkGeo,
    lod1.frondsGeo,
    palmImpGeo,
    bushGeo,
    bushImpGeo,
    grassGeo,
    canopyGeo,
    canopyImpGeo,
    canopyClusterGeo,
  ];
  const [tT0, tF0, tT1, tF1, tPI, tB, tBI, tG, tC, tCI, tCL] = allGeos.map(triOf);
  const tris = [tT0 + tF0, tT1 + tF1, tPI, tB, tBI, tG, tC, tCI, tCI, tCL];
  const totalFoliageTris =
    palms.length * tris[0] + bushes.length * tris[3] + grass.length * tris[5] + canopy.length * tris[6];
  const stats = {
    palmCount: palms.length,
    bushCount: bushes.length,
    grassCount: grass.length,
    canopyCount: canopy.length,
    canopySoloCount: canopySolo.length,
    canopyClusterCount: canopyClusters.length,
    drawCalls: meshes.length,
    palmLod0Tris: tris[0],
    palmLod1Tris: tris[1],
    totalFoliageTris,
  };
  const activeStats = {
    totalNonEmptyCells: countMaskBits(totalNonEmptyMask),
    totalPalms: palms.length,
    totalBushes: bushes.length,
    totalGrass: grass.length,
    totalCanopy: canopy.length,
    totalCanopySolo: canopySolo.length,
    totalCanopyClusters: canopyClusters.length,
    totalFoliageTris,
  };
  resetActiveStats(activeStats);
  const compactBand = (layer, sel, band) =>
    compactLayerToInstancedMesh(
      layer,
      visIndices,
      visDMin,
      visDMax,
      sel.visibleCells,
      band[0],
      band[1],
      band[2],
      band[3],
      band[4]
    );
  const streamPlan = [
    [
      0,
      [0, P_SPEC.lod0StreamMax, palmPair0, masks[0]],
      [P_SPEC.lod1StreamRange[0], P_SPEC.lod1StreamRange[1], palmPair1, masks[1]],
      [P_SPEC.lod2StreamRange[0], palmL2Max, [pI], masks[2], palmImpColors],
    ],
    [
      1,
      [0, B_SPEC.lod0StreamMax, [b0], masks[3]],
      [B_SPEC.lod1StreamRange[0], B_SPEC.lod1StreamRange[1], [bI], masks[4]],
    ],
    [2, [0, 290, [g0], masks[5]]],
    [3, [0, C_SPEC.lod0MaxStreamDist, [c0], masks[6]]],
    [4, [C_SPEC.lod1StreamRange[0], C_SPEC.lod1StreamRange[1], [cI], masks[7]]],
    [5, [C_SPEC.lod1StreamRange[0], clusterStreamMax, [cSoloI], masks[8]]],
    [6, [CL_SPEC.streamRange[0], clusterStreamMax, [cl0], masks[9]]],
  ];

  /** @param {number} shaderTime
   * @param {THREE.Vector3 | null} camLocalPos
   * @param {{ intersectsBox: (box: THREE.Box3) => boolean } | null} localFrustum
   * @param {boolean} hidden */
  function update(shaderTime, camLocalPos, localFrustum, hidden) {
    timeUniform.value = shaderTime;
    group.visible = !hidden;
    if (hidden || !camLocalPos) return resetActiveStats(activeStats);
    const { x: cx, y: cy, z: cz } = camLocalPos;
    visMask.fill(0);
    let culledSubtrees = 0;
    const res = [];
    for (const [li, ...bands] of streamPlan) {
      const layer = layers[/** @type {number} */ (li)];
      const sel = selectFoliageCells(layer, cx, cy, cz, localFrustum, visIndices, visDMin, visDMax, selStats);
      culledSubtrees += sel.culledSubtrees;
      for (const band of bands) res.push(compactBand(layer, sel, band));
    }
    let uploaded = false;
    let activeTris = 0;
    let activeDrawCalls = 0;
    for (let i = 0; i < res.length; i++) {
      const r = res[i];
      uploaded = uploaded || r.uploaded;
      activeTris += r.activeCount * tris[i];
      if (r.activeCount > 0) activeDrawCalls += i < 2 ? 2 : 1;
      for (let w = 0; w < maskWords; w++) visMask[w] |= r.words[w];
    }
    const [rP0, rP1, rP2, rB, rBI, rG, rC, rCI, rCSolo, rCL] = res;
    activeStats.visibleCells = countMaskBits(visMask);
    activeStats.culledSubtrees = culledSubtrees;
    activeStats.activePalmL0 = rP0.activeCount;
    activeStats.activePalmL1 = rP1.activeCount;
    activeStats.activePalmL2 = rP2.activeCount;
    activeStats.activeBushes = rB.activeCount + rBI.activeCount;
    activeStats.activeBushesL1 = rBI.activeCount;
    activeStats.activeGrass = rG.activeCount;
    activeStats.activeCanopyL0 = rC.activeCount;
    activeStats.activeCanopyL1 = rCI.activeCount + rCSolo.activeCount;
    activeStats.activeCanopySolo = rCSolo.activeCount;
    activeStats.activeCanopyCluster = rCL.activeCount;
    activeStats.activeCanopy = rC.activeCount + rCI.activeCount + rCSolo.activeCount + rCL.activeCount;
    activeStats.activeTris = activeTris;
    activeStats.savedPct =
      totalFoliageTris > 0 ? Math.round(((totalFoliageTris - activeTris) / totalFoliageTris) * 100) : 0;
    activeStats.activeDrawCalls = activeDrawCalls;
    activeStats.uploadedThisFrame = uploaded;
  }

  function dispose() {
    parent.remove(group);
    for (const m of meshes) m.dispose();
    for (const g of allGeos) g.dispose();
    for (const v of Object.values(mats)) v.dispose();
  }

  return { group, stats, update, getQuadtreeStats: () => activeStats, dispose };
}
