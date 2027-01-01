import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  S4_ISLAND_META,
  buildS4IslandDemoLevel,
  buildS4IslandMeta,
  resolveS4IslandScale,
} from '../src/core/s4IslandDemoLevel.js';
import { validateLevelDefinition } from '../src/core/levelSchema.js';
import { buildCoverageMipmapChain, upgradeTextureWithCoverageMipmaps } from '../src/graphics/coverageMipmaps.js';
import {
  buildCanopyClusterGeo,
  buildCirqueCanopyGeo,
  buildCoastalBushGeo,
  buildCoconutBarkTextures,
  buildDuneGrassGeo,
  buildPalmGeometries,
  buildS4FoliageSystem,
  isInFlightCorridor,
  scatterCirqueCanopy,
  scatterCoastalBushes,
  scatterCoconutPalms,
  scatterDuneGrass,
} from '../src/graphics/s4FoliageAssets.js';
import {
  S4_CANOPY_CLUSTER_CELL_M,
  buildCanopyClusters,
  partitionCanopyClusters,
} from '../src/graphics/s4FoliageCluster.js';
import {
  S4_FAST_IBL_FRAG_GLSL,
  S4_SCREEN_IGN_GLSL,
  S4_BUSH_IMPOSTOR_SPEC,
  S4_CANOPY_CLUSTER_SPEC,
  S4_CANOPY_IMPOSTOR_SPEC,
  S4_PALM_IMPOSTOR_SPEC,
  buildFoliageImpostorGeo,
  buildFoliageImpostorMaterial,
  buildS4FadeFragmentGlsl,
  buildS4FogFragmentGlsl,
} from '../src/graphics/s4FoliageImpostor.js';
import {
  assertProtocolValidity,
  buildInterleavedSchedule,
  summarizeInterleavedAB,
  summarizeMultiRun,
} from '../scripts/perf_s4_walkthrough.mjs';
import { resolveCappedMaxDims, resolveEffectivePostFxCosts } from '../src/core/gpuBudgets.js';
import { syncOceanMeshDetail } from '../src/graphics/environmentWater.js';
import { S4_SILHOUETTE_LAYER, createS4SilhouetteOverlay } from '../src/graphics/s4SilhouetteDebug.js';
import {
  FOLIAGE_QT_CELLS,
  FOLIAGE_QT_NODES,
  buildFoliageSpatialLayer,
  compactLayerToInstancedMesh,
  createLayerBitmask,
  resolveFoliageGridSize,
  selectFoliageCells,
} from '../src/graphics/s4FoliageQuadtree.js';
import { computeOscFlipFromFrames } from '../scripts/measure_video_shimmer.mjs';
import {
  S4_CLIPMAP_BASE_TEXEL_M,
  S4_CLIPMAP_BLEND_START,
  S4_CLIPMAP_BLEND_END,
  resolveS4ClipmapSpec,
  evalS4MicroDetailHeight,
  createS4ClipmapHeightSampler,
  createS4TerrainClipmap,
} from '../src/graphics/s4TerrainClipmap.js';
import { estimateTextureBytes } from '../src/graphics/vramEstimate.js';
import {
  S4_TERRAIN_HALF_X,
  S4_TERRAIN_HALF_Z,
  S4_TERRAIN_SIZE_X,
  S4_TERRAIN_SIZE_Z,
  DEFAULT_S4_TERRAIN_BOUNDS,
  CDLOD_MAX_DEPTH,
  CDLOD_MAX_INSTANCES,
  CDLOD_MORPH_START_RATIO,
  CDLOD_LOD_RANGES,
  CDLOD_PATCH_GRID,
  CDLOD_PATCH_TRIS,
  bakeS4MacroAlbedoPixels,
  buildCdlodLodRanges,
  computeS4HeightTexelSpacingM,
  decodeHeightGridFromRgba,
  decodeS4HeightBytes,
  createHeightSampler,
  buildQuadtreeFromHeightGrid,
  createQuadtreeStats,
  resolveCdlodMaxDepth,
  resolveS4ViewRanges,
  selectQuadtreeNodes,
  stampContactAoIntoMask,
} from '../src/graphics/s4TerrainQuadtree.js';

function makeSyntheticGrid(size = 65) {
  const grid = new Float32Array(size * size);
  for (let iz = 0; iz < size; iz++) {
    const z = -S4_TERRAIN_HALF_Z + (iz / (size - 1)) * S4_TERRAIN_SIZE_Z;
    for (let ix = 0; ix < size; ix++) {
      const x = -S4_TERRAIN_HALF_X + (ix / (size - 1)) * S4_TERRAIN_SIZE_X;
      // Cone massif peaking near (0, -200) and gentle beach sloping near z = +650
      const dPeak = Math.hypot(x, z + 200);
      const peak = 580 * (1 - dPeak / 950);
      const beach = z > 520 && Math.abs(x) < 420 ? Math.max(-2, (680 - z) * 0.05) : -8;
      grid[iz * size + ix] = Math.max(peak, beach);
    }
  }
  return { grid, size };
}

test('decodeS4HeightBytes matches exact [-32, +620] 16-bit lossless range', () => {
  assert.equal(decodeS4HeightBytes(0, 0), -32);
  assert.equal(decodeS4HeightBytes(255, 255), 620);
  const mid = decodeS4HeightBytes(128, 0);
  assert.ok(mid > 294 && mid < 296, `expected midpoint near 295.28 m, got ${mid}`);
});

test('createHeightSampler interpolates smoothly and rejects out-of-bounds', () => {
  const { grid, size } = makeSyntheticGrid(65);
  const sample = createHeightSampler(grid, size);
  assert.equal(sample(-2000, 0), null);
  assert.equal(sample(0, 2000), null);
  const p = sample(0, -200);
  assert.ok(p && p.y > 550 && p.y <= 581, `expected peak height near 580 m, got ${p?.y}`);
  assert.ok(p.ny > 0 && p.ny <= 1);
});

test('buildQuadtreeFromHeightGrid produces exact bottom-up AABBs and full domain coverage', () => {
  const { grid, size } = makeSyntheticGrid(65);
  const tree = buildQuadtreeFromHeightGrid(grid, size, CDLOD_MAX_DEPTH);
  assert.equal(tree.nodes.length, 1 + 4 + 16 + 64 + 256 + 1024);
  const root = tree.nodes[0];
  assert.equal(root.lod, CDLOD_MAX_DEPTH);
  assert.ok(root.maxY > 560 && root.minY <= -6, `unexpected root Y bounds [${root.minY}, ${root.maxY}]`);
  assert.equal(root.subtreeCount, tree.totalNodes);
});

test('selectQuadtreeNodes enforces continuous non-overlapping domain coverage without frustum', () => {
  const { grid, size } = makeSyntheticGrid(65);
  const tree = buildQuadtreeFromHeightGrid(grid, size, CDLOD_MAX_DEPTH);
  const out = [];
  const stats = createQuadtreeStats();
  const count = selectQuadtreeNodes(tree, 0, 15, 650, null, out, stats);
  assert.ok(count > 1 && count <= CDLOD_MAX_INSTANCES, `expected sensible node count, got ${count}`);
  assert.equal(stats.tris, count * CDLOD_PATCH_TRIS);
  assert.equal(stats.culledSubtrees, 0);

  let coveredArea = 0;
  const fullArea = S4_TERRAIN_SIZE_X * S4_TERRAIN_SIZE_Z;
  for (let i = 0; i < count; i++) {
    const n = out[i];
    coveredArea += n.sizeX * n.sizeZ;
    assert.ok(n.morphStart < n.morphEnd, `morphStart >= morphEnd for LOD ${n.lod}`);
    assert.ok(n.morphEnd <= CDLOD_LOD_RANGES[n.lod], `morphEnd exceeds range for LOD ${n.lod}`);
    for (let j = i + 1; j < count; j++) {
      const m = out[j];
      const ox = Math.min(n.minX + n.sizeX, m.minX + m.sizeX) - Math.max(n.minX, m.minX);
      const oz = Math.min(n.minZ + n.sizeZ, m.minZ + m.sizeZ) - Math.max(n.minZ, m.minZ);
      assert.ok(ox <= 1e-6 || oz <= 1e-6, `overlapping nodes ${i} and ${j}`);
    }
  }
  assert.ok(Math.abs(coveredArea - fullArea) < 1e-3, `area mismatch: ${coveredArea} vs ${fullArea}`);
});

test('selectQuadtreeNodes progresses from coarse far LODs to close beach LOD 0/1 and culls behind-camera subtrees', () => {
  const { grid, size } = makeSyntheticGrid(65);
  const tree = buildQuadtreeFromHeightGrid(grid, size, CDLOD_MAX_DEPTH);
  const out = [];
  const stats = createQuadtreeStats();

  // Far camera (z = 3500 looking north -Z)
  const farCount = selectQuadtreeNodes(tree, 0, 80, 3500, null, out, stats);
  assert.ok(farCount <= 16, `expected <= 16 far nodes, got ${farCount}`);
  assert.equal(stats.byLod[0], 0);
  assert.equal(stats.byLod[1], 0);

  // Close beach camera looking north (-Z) -> splits into LOD 0/1 and culls behind camera (+Z)
  const cam = new THREE.PerspectiveCamera(58, 16 / 9, 0.45, 6400);
  cam.position.set(0, 15, 650);
  cam.lookAt(0, 12, -200);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  const frustum = new THREE.Frustum();
  const mvp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  frustum.setFromProjectionMatrix(mvp);

  const closeCount = selectQuadtreeNodes(tree, 0, 15, 650, frustum, out, stats);
  assert.ok(closeCount > 0 && closeCount <= 64, `expected <= 64 close beach nodes, got ${closeCount}`);
  assert.ok(stats.byLod[0] + stats.byLod[1] > 0, `expected LOD 0/1 near beach, got ${Array.from(stats.byLod)}`);
  assert.ok(stats.culledSubtrees > 0 && stats.culledNodes > 0, 'expected behind-camera subtrees culled');
  assert.ok(closeCount < tree.totalNodes, 'expected active count far below total nodes');
});

test('Filip Strugar CDLOD non-overlap morph invariant holds across every LOD level', () => {
  assert.equal(CDLOD_PATCH_TRIS, CDLOD_PATCH_GRID * CDLOD_PATCH_GRID * 2 + CDLOD_PATCH_GRID * 4 * 2);
  for (let k = 0; k < CDLOD_MAX_DEPTH; k++) {
    const childLod = k + 1;
    const div = 2 ** (CDLOD_MAX_DEPTH - childLod);
    const nodeDiag = Math.hypot(S4_TERRAIN_SIZE_X / div, S4_TERRAIN_SIZE_Z / div);
    const maxSplitDist = CDLOD_LOD_RANGES[k] + nodeDiag;
    const morphStart = CDLOD_LOD_RANGES[childLod] * CDLOD_MORPH_START_RATIO;
    assert.ok(
      morphStart > maxSplitDist,
      `LOD ${k}->${childLod} overlaps: morphStart=${morphStart.toFixed(2)} <= range+diag=${maxSplitDist.toFixed(2)}`
    );
  }
});

test('S4 palm trunk LOD0 & LOD1 geometries have 100% outward-facing CCW triangle winding', () => {
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const faceN = new THREE.Vector3();
  const vertN = new THREE.Vector3();
  const na = new THREE.Vector3();
  const nb = new THREE.Vector3();
  const nc = new THREE.Vector3();
  for (const highDetail of [true, false]) {
    const { trunkGeo } = buildPalmGeometries(highDetail);
    const pos = trunkGeo.attributes.position;
    const nrm = trunkGeo.attributes.normal;
    const idx = trunkGeo.index;
    assert.ok(idx && idx.count > 0, 'trunkGeo must be indexed');
    for (let i = 0; i < idx.count; i += 3) {
      const ia = idx.getX(i);
      const ib = idx.getX(i + 1);
      const ic = idx.getX(i + 2);
      a.fromBufferAttribute(pos, ia);
      b.fromBufferAttribute(pos, ib);
      c.fromBufferAttribute(pos, ic);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      faceN.crossVectors(ab, ac);
      na.fromBufferAttribute(nrm, ia);
      nb.fromBufferAttribute(nrm, ib);
      nc.fromBufferAttribute(nrm, ic);
      vertN.copy(na).add(nb).add(nc);
      assert.ok(
        faceN.dot(vertN) > 0,
        `Inverted face in palm trunk (highDetail=${highDetail}) at tri ${i / 3}: dot=${faceN.dot(vertN)}`
      );
    }
    trunkGeo.dispose();
  }
});

test('buildFoliageSpatialLayer packs all items across 256 cells and 341 hierarchy nodes', () => {
  const items = [];
  for (let cz = 0; cz < 16; cz++) {
    for (let cx = 0; cx < 16; cx++) {
      const x = -S4_TERRAIN_HALF_X + (cx + 0.5) * (S4_TERRAIN_SIZE_X / 16);
      const z = -S4_TERRAIN_HALF_Z + (cz + 0.5) * (S4_TERRAIN_SIZE_Z / 16);
      const count = (cx + cz) % 3;
      for (let k = 0; k < count; k++) {
        items.push({ x: x + k * 5, y: 10 + k * 2, z: z - k * 4, id: items.length });
      }
    }
  }
  const writeItem = (it, matOut, matOff, colOut, colOff) => {
    matOut[matOff + 12] = it.x;
    matOut[matOff + 13] = it.y;
    matOut[matOff + 14] = it.z;
    matOut[matOff + 15] = 1;
    colOut[colOff] = it.id;
    colOut[colOff + 1] = 0.5;
    colOut[colOff + 2] = 0.25;
  };
  const layer = buildFoliageSpatialLayer(items, writeItem, 20, 10);
  assert.equal(FOLIAGE_QT_CELLS, 256);
  assert.equal(FOLIAGE_QT_NODES, 341);
  assert.equal(layer.totalNodes, FOLIAGE_QT_NODES);
  assert.equal(layer.cellCount.length, FOLIAGE_QT_CELLS);
  assert.equal(layer.nonEmptyMask.length, 8);
  let sum = 0;
  for (let c = 0; c < FOLIAGE_QT_CELLS; c++) sum += layer.cellCount[c];
  assert.equal(sum, items.length);
  assert.equal(layer.nodeTotalCount[0], items.length);
  assert.ok(layer.nonEmptyCells > 0 && layer.nonEmptyCells < FOLIAGE_QT_CELLS);
  assert.ok(layer.nodeMaxY[0] >= 32, 'expected vertical crown pad in root AABB');
});

test('selectFoliageCells culls behind-camera cells and enforces strict LOD0/LOD1 + dirty-skip', () => {
  const items = [
    // Close near beach (+Z = 650)
    { x: -20, y: 5, z: 650, v: 1 },
    { x: 25, y: 6, z: 640, v: 2 },
    // Mid-far slope (Z = 0, ~650 m away from beach cam)
    { x: 0, y: 40, z: 0, v: 3 },
    // Behind beach cam (Z = 1050)
    { x: 0, y: 2, z: 1050, v: 4 },
  ];
  const writeItem = (it, matOut, matOff, colOut, colOff, colAltOut, colAltOff) => {
    matOut[matOff] = 1;
    matOut[matOff + 5] = 1;
    matOut[matOff + 10] = 1;
    matOut[matOff + 12] = it.x;
    matOut[matOff + 13] = it.y;
    matOut[matOff + 14] = it.z;
    matOut[matOff + 15] = 1;
    colOut[colOff] = it.v;
    if (colAltOut) colAltOut[colAltOff] = it.v * 10;
  };
  const layer = buildFoliageSpatialLayer(items, writeItem, 10, 5, true);
  const visIndices = new Int32Array(FOLIAGE_QT_CELLS);
  const visDMin = new Float32Array(FOLIAGE_QT_CELLS);
  const visDMax = new Float32Array(FOLIAGE_QT_CELLS);

  const cam = new THREE.PerspectiveCamera(58, 16 / 9, 0.45, 6400);
  cam.position.set(0, 15, 700);
  cam.lookAt(0, 15, -200);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  const frustum = new THREE.Frustum();
  frustum.setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
  );

  const sel = selectFoliageCells(layer, 0, 15, 700, frustum, visIndices, visDMin, visDMax);
  assert.equal(
    sel.visibleCells,
    3,
    'expected 2 beach cells (straddling x=0) + 1 slope cell visible, behind-camera culled'
  );
  assert.ok(sel.culledCells >= 1 && sel.culledSubtrees >= 1);

  const makeInst = () => {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial();
    const inst = new THREE.InstancedMesh(geo, mat, items.length);
    inst.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(items.length * 3), 3);
    return inst;
  };
  const lod0A = makeInst();
  const lod0B = makeInst();
  const lod1A = makeInst();
  const mask0 = createLayerBitmask();
  const mask1 = createLayerBitmask();

  const r0 = compactLayerToInstancedMesh(
    layer,
    visIndices,
    visDMin,
    visDMax,
    sel.visibleCells,
    0,
    495,
    [lod0A, lod0B],
    mask0
  );
  assert.equal(r0.uploaded, true);
  assert.equal(r0.activeCount, 2);
  assert.equal(lod0A.count, 2);
  assert.equal(lod0B.count, 2);
  assert.equal(lod0A.frustumCulled, false);
  assert.ok(lod0A.instanceColor.array[0] === 1 || lod0A.instanceColor.array[0] === 2);
  assert.ok(lod0B.instanceColor.array[0] === 10 || lod0B.instanceColor.array[0] === 20);

  // Repeated identical frame must dirty-skip GPU upload completely
  const r0Repeat = compactLayerToInstancedMesh(
    layer,
    visIndices,
    visDMin,
    visDMax,
    sel.visibleCells,
    0,
    495,
    [lod0A, lod0B],
    mask0
  );
  assert.equal(r0Repeat.uploaded, false);
  assert.equal(r0Repeat.activeCount, 2);

  // LOD1 strictly excludes beach-only close cell and includes Z=0 cell
  const r1 = compactLayerToInstancedMesh(
    layer,
    visIndices,
    visDMin,
    visDMax,
    sel.visibleCells,
    325,
    1880,
    [lod1A],
    mask1
  );
  assert.equal(r1.activeCount, 1);
  assert.equal(lod1A.instanceColor.array[0], 3);

  // Far horizon camera (z = 2600): LOD0 & grass [0..460] must be strictly 0
  const farSel = selectFoliageCells(layer, 0, 80, 2600, null, visIndices, visDMin, visDMax);
  const farL0 = compactLayerToInstancedMesh(
    layer,
    visIndices,
    visDMin,
    visDMax,
    farSel.visibleCells,
    0,
    495,
    [lod0A, lod0B],
    mask0
  );
  assert.equal(farL0.activeCount, 0);
  assert.equal(lod0A.visible, false);
  assert.equal(lod0B.visible, false);

  for (const m of [lod0A, lod0B, lod1A]) {
    m.geometry.dispose();
    m.material.dispose();
  }
});

test('createS4SilhouetteOverlay stays zero-alloc when disabled, binds layer 11 cleanly, and disposes', () => {
  const stageRoot = new THREE.Group();
  const islandGroup = new THREE.Group();
  const terrain = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  terrain.name = 'S4_CDLOD_Terrain';
  const collar = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  collar.name = 'S4_Shoreline_WaterCollar';
  const ao = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  ao.name = 'S4_Contact_AO_Decals';
  const boulder = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  boulder.name = 'S4_Coastal_Boulders';
  islandGroup.add(terrain, collar, ao, boulder);
  stageRoot.add(islandGroup);

  const ov = createS4SilhouetteOverlay(stageRoot, islandGroup, false);
  assert.equal(ov.isEnabled(), false);
  assert.equal(stageRoot.children.length, 1, 'no overlay mesh added when OFF');
  assert.equal(terrain.layers.isEnabled(S4_SILHOUETTE_LAYER), false, 'layer untouched when OFF');
  ov.update(null, null, null);
  assert.equal(stageRoot.children.length, 1, 'zero-alloc update when OFF');

  assert.equal(ov.toggle(), true);
  assert.equal(terrain.layers.isEnabled(S4_SILHOUETTE_LAYER), true);
  assert.equal(boulder.layers.isEnabled(S4_SILHOUETTE_LAYER), true);
  assert.equal(terrain.layers.isEnabled(0), true, 'layer 0 preserved');
  assert.equal(collar.layers.isEnabled(S4_SILHOUETTE_LAYER), false, 'water collar excluded');
  assert.equal(ao.layers.isEnabled(S4_SILHOUETTE_LAYER), false, 'contact AO excluded');

  assert.equal(ov.toggle(), false);
  assert.equal(ov.isEnabled(), false);

  // Live RT allocation, layer-11 mask render pass, resize clamping, and cleanup
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x112233);
  scene.fog = new THREE.Fog(0x445566, 10, 500);
  const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 2000);
  let rt = null;
  let clearAlpha = 1;
  const clearColor = new THREE.Color(0x223344);
  let bufW = 1280;
  let bufH = 720;
  const seenMasks = [];
  const calls = { setRT: 0, clear: 0, render: 0, setClearColor: 0 };
  const mockRenderer = {
    autoClear: true,
    getDrawingBufferSize: (target) => target.set(bufW, bufH),
    getRenderTarget: () => rt,
    setRenderTarget: (next) => {
      calls.setRT++;
      rt = next;
    },
    getClearColor: (target) => target.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (c, a) => {
      calls.setClearColor++;
      clearColor.set(c);
      clearAlpha = a;
    },
    setClearAlpha: (a) => {
      clearAlpha = a;
    },
    clear: () => {
      calls.clear++;
    },
    render: (s, c) => {
      calls.render++;
      seenMasks.push(c.layers.mask);
      assert.equal(s.background, null);
      assert.equal(s.fog, null);
      assert.equal(mockRenderer.autoClear, false);
    },
  };

  assert.equal(ov.toggle(), true);
  const origCamMask = cam.layers.mask;
  ov.update(mockRenderer, scene, cam);
  assert.equal(stageRoot.children.length, 2, 'overlay mesh lazily attached on first enabled update');
  const overlayMesh = stageRoot.getObjectByName('S4_Silhouette_Overlay_Debug');
  assert.ok(overlayMesh && overlayMesh.visible === true);
  assert.equal(calls.render, 1);
  assert.equal(calls.clear, 1);
  assert.equal(seenMasks[0], 1 << S4_SILHOUETTE_LAYER);
  assert.equal(cam.layers.mask, origCamMask, 'camera layers restored');
  assert.equal(mockRenderer.autoClear, true, 'autoClear restored');
  assert.ok(scene.background && scene.fog, 'scene background & fog restored');
  assert.equal(rt, null, 'render target restored');

  // Resize above 1920x1080 triggers RT resize clamped to MAX_MASK_W/H
  bufW = 2560;
  bufH = 1440;
  ov.update(mockRenderer, scene, cam);
  assert.equal(calls.render, 2);
  assert.equal(overlayMesh.material.uniforms.uMaskTex.value.image.width, 1920);
  assert.equal(overlayMesh.material.uniforms.uMaskTex.value.image.height, 1080);

  // Calling with initialEnabled=true exercises bind-on-ensureResources path
  const ov2 = createS4SilhouetteOverlay(stageRoot, islandGroup, true);
  bufW = 0;
  bufH = 0;
  ov2.update(mockRenderer, scene, cam);
  ov2.dispose();
  ov2.dispose();

  // Toggling off hides overlay and skips render pass
  const rendersBeforeDisable = calls.render;
  assert.equal(ov.toggle(), false);
  assert.equal(overlayMesh.visible, false);
  ov.update(mockRenderer, scene, cam);
  assert.equal(calls.render, rendersBeforeDisable, 'no render when disabled');

  ov.dispose();
  assert.equal(stageRoot.children.length, 1, 'overlay mesh removed on dispose');
  assert.equal(ov.setEnabled(true), false, 'cannot re-enable after dispose');
  for (const m of [terrain, collar, ao, boulder]) {
    m.geometry.dispose();
    m.material.dispose();
  }
});

test('s4FoliageImpostor builds 2-tri quad and scale-invariant Lambert shaders matching canopy, palm & bush specs', () => {
  const geo = buildFoliageImpostorGeo();
  assert.equal(geo.index.count, 6, 'impostor quad must be exactly 2 triangles');
  assert.equal(geo.attributes.position.count, 4);
  assert.equal(geo.attributes.uv.count, 4);

  const canopyGeo = buildCirqueCanopyGeo();
  assert.equal(canopyGeo.index.count / 3, 20, 'legacy canopy geo stays 20 tris');
  const bushGeo = buildCoastalBushGeo();
  assert.equal(bushGeo.index.count / 3, 16, 'legacy bush geo stays 16 tris');

  const albedoTex = new THREE.DataTexture(new Uint8Array([0, 128, 0, 255]), 1, 1);
  const normalTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 128]), 1, 1);
  const camLocalPosUniform = { value: new THREE.Vector3(0, 50, 900) };
  const fogColorUniform = { value: new THREE.Color(0xbce9f2) };
  const sunDirUniform = { value: new THREE.Vector3(0.6, 0.6, -0.5) };
  const mat = buildFoliageImpostorMaterial({
    albedoTex,
    normalTex,
    camLocalPosUniform,
    fogColorUniform,
    sunDirUniform,
    fadeInRange: S4_CANOPY_IMPOSTOR_SPEC.fadeRange,
    fadeOutRange: [-1, -1],
  });
  const palmMat = buildFoliageImpostorMaterial({
    albedoTex,
    normalTex,
    camLocalPosUniform,
    fogColorUniform,
    sunDirUniform,
    fadeInRange: S4_PALM_IMPOSTOR_SPEC.lod2FadeIn,
    fadeOutRange: [-1, -1],
    spec: S4_PALM_IMPOSTOR_SPEC,
    cacheTag: 'palm-v1',
  });
  const bushMat = buildFoliageImpostorMaterial({
    albedoTex,
    normalTex,
    camLocalPosUniform,
    fogColorUniform,
    sunDirUniform,
    fadeInRange: S4_BUSH_IMPOSTOR_SPEC.lod1FadeIn,
    fadeOutRange: S4_BUSH_IMPOSTOR_SPEC.lod1FadeOut,
    spec: S4_BUSH_IMPOSTOR_SPEC,
    cacheTag: 'bush-v1',
  });
  assert.equal(mat.type, 'MeshLambertMaterial');
  assert.equal(mat.customProgramCacheKey(), 's4-foliage-impostor-v5-smooth');
  const canopyCut = buildFoliageImpostorGeo(S4_CANOPY_IMPOSTOR_SPEC.cutout);
  const palmCut = buildFoliageImpostorGeo(S4_PALM_IMPOSTOR_SPEC.cutout);
  const bushCut = buildFoliageImpostorGeo(S4_BUSH_IMPOSTOR_SPEC.cutout);
  assert.equal(canopyCut.index.count / 3, 6, 'canopy octagon cutout is 6 tris');
  assert.equal(palmCut.index.count / 3, 8, 'palm T-cutout is 8 tris (2 trunk + 6 crown)');
  assert.equal(bushCut.index.count / 3, 6, 'bush octagon cutout is 6 tris');
  canopyCut.dispose();
  palmCut.dispose();
  bushCut.dispose();
  assert.equal(palmMat.customProgramCacheKey(), 's4-foliage-impostor-v5-smooth');
  assert.equal(bushMat.customProgramCacheKey(), 's4-foliage-impostor-v5-smooth');

  const mockShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <project_vertex>\n#include <worldpos_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <normal_fragment_maps>\n#include <lights_fragment_maps>\n#include <envmap_fragment>\n#include <lights_fragment_end>\n#include <fog_fragment>',
  };
  mat.onBeforeCompile(mockShader, /** @type {any} */ (null));
  assert.ok(mockShader.uniforms.uImpostorNormal.value === normalTex);
  assert.ok(mockShader.uniforms.uTime && mockShader.uniforms.uWindAmp);
  assert.ok(mockShader.uniforms.uCrownTintStart);
  assert.equal(mockShader.uniforms.uWindAmp.value, S4_CANOPY_IMPOSTOR_SPEC.windAmp);
  assert.ok(mockShader.vertexShader.includes('uCamLocalPos'));
  assert.ok(mockShader.vertexShader.includes('vec2 _cs = normalize('));
  assert.ok(mockShader.vertexShader.includes('vImpU01'));
  assert.ok(mockShader.vertexShader.includes('vImpAzBlend'));
  assert.ok(mockShader.vertexShader.includes('vImpLocalUvY'));
  assert.ok(!mockShader.vertexShader.includes('vImpFadeCoord'), 'no blocky UV/world fade varying');
  assert.ok(!mockShader.vertexShader.includes('_instHash'), 'no binary vertex _instHash popping');
  assert.ok(!mockShader.vertexShader.includes('s4InstHash'), 'no binary vertex s4InstHash popping');
  assert.ok(mockShader.vertexShader.includes('_outRange'), 'conservative vertex range cull kept');
  assert.ok(mockShader.vertexShader.includes('_cullPad'), 'conservative vertex cull pad kept');
  assert.ok(S4_SCREEN_IGN_GLSL.includes('float s4ScreenIgn(vec2 p)'));
  assert.ok(buildS4FadeFragmentGlsl('vImpDist').includes('s4ScreenIgn(gl_FragCoord.xy)'));
  assert.ok(mockShader.vertexShader.includes('uWindAmp'));
  assert.ok(mockShader.vertexShader.includes('min(_dist * _dist * 2.2e-7, 14.0)'));
  assert.ok(
    mockShader.fragmentShader.includes('s4ScreenIgn(gl_FragCoord.xy)'),
    'fragment shader uses smooth s4ScreenIgn(gl_FragCoord.xy)'
  );
  assert.ok(mockShader.fragmentShader.includes('uCrownTintStart'));
  assert.ok(mockShader.fragmentShader.includes('vImpLocalUvY'));
  assert.ok(mockShader.fragmentShader.includes('_tintMask'));
  assert.ok(mockShader.fragmentShader.includes('sampleImp2x2'));
  assert.ok(mockShader.fragmentShader.includes('uImpGeom.w'));
  assert.ok(mockShader.fragmentShader.includes('vBbRightView'));
  assert.equal(S4_CANOPY_IMPOSTOR_SPEC.crownTintStart, 0.0);
  assert.equal(S4_CANOPY_CLUSTER_SPEC.crownTintStart, 0.0);
  assert.equal(S4_BUSH_IMPOSTOR_SPEC.crownTintStart, 0.0);
  assert.equal(S4_PALM_IMPOSTOR_SPEC.crownTintStart, 0.38);
  assert.ok(buildS4FogFragmentGlsl('vX', 'vY', 'vP').includes('smoothstep(1350.0, 5600.0, vX)'));
  assert.deepEqual(S4_CANOPY_IMPOSTOR_SPEC.fadeRange, [460, 560]);
  assert.equal(S4_CANOPY_IMPOSTOR_SPEC.lod0MaxStreamDist, 580);
  assert.deepEqual(S4_CANOPY_IMPOSTOR_SPEC.lod1FadeOut, [2500, 2750]);
  assert.deepEqual(S4_CANOPY_IMPOSTOR_SPEC.lod1StreamRange, [440, 2790]);
  assert.ok(S4_CANOPY_IMPOSTOR_SPEC.lod1StreamRange[1] > S4_CANOPY_IMPOSTOR_SPEC.lod0MaxStreamDist);
  assert.deepEqual(S4_CANOPY_CLUSTER_SPEC.fadeInRange, [2500, 2750]);
  assert.deepEqual(S4_CANOPY_CLUSTER_SPEC.streamRange, [2460, 5600]);
  assert.equal(S4_CANOPY_CLUSTER_SPEC.centerY, 0.3);
  assert.equal(S4_CANOPY_CLUSTER_SPEC.orthoRadius, 1.28);
  assert.equal(S4_CANOPY_IMPOSTOR_SPEC.windAmp, 0.26);
  assert.equal(S4_CANOPY_CLUSTER_SPEC.windAmp, 0.22);
  assert.equal(S4_PALM_IMPOSTOR_SPEC.windAmp, 0.28);
  assert.equal(S4_BUSH_IMPOSTOR_SPEC.windAmp, 0.18);
  assert.ok(mockShader.fragmentShader.includes('_s4IblWn'), 'impostor uses fast hemisphere IBL');
  assert.ok(S4_FAST_IBL_FRAG_GLSL.includes('#ifdef USE_ENVMAP'), 'fast IBL guards envMapIntensity');
  assert.ok(!mockShader.fragmentShader.includes('#include <lights_fragment_maps>'));
  assert.ok(!mockShader.fragmentShader.includes('#include <envmap_fragment>'));
  const clusterCut = buildFoliageImpostorGeo(S4_CANOPY_CLUSTER_SPEC.cutout);
  assert.equal(clusterCut.index.count / 3, 6, 'cluster octagon cutout is 6 tris');
  clusterCut.dispose();
  const clusterMat = buildFoliageImpostorMaterial({
    albedoTex,
    normalTex,
    camLocalPosUniform,
    fogColorUniform,
    sunDirUniform,
    fadeInRange: S4_CANOPY_CLUSTER_SPEC.fadeInRange,
    fadeOutRange: [-1, -1],
    spec: S4_CANOPY_CLUSTER_SPEC,
  });
  assert.equal(clusterMat.customProgramCacheKey(), 's4-foliage-impostor-v5-smooth');
  clusterMat.dispose();
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.albedoTint, [1, 1, 1]);
  assert.equal(S4_PALM_IMPOSTOR_SPEC.centerY, 0.61);
  assert.equal(S4_PALM_IMPOSTOR_SPEC.orthoRadius, 0.78);
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.lod0FadeOut, [185, 245]);
  assert.equal(S4_PALM_IMPOSTOR_SPEC.lod0StreamMax, 260);
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.lod0FadeOut, S4_PALM_IMPOSTOR_SPEC.lod1FadeIn);
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.lod1FadeOut, [365, 445]);
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.lod1StreamRange, [175, 460]);
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.lod1FadeOut, S4_PALM_IMPOSTOR_SPEC.lod2FadeIn);
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.lod2FadeOut, [3200, 3600]);
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.lod2StreamRange, [355, 3600]);
  assert.deepEqual(S4_BUSH_IMPOSTOR_SPEC.albedoTint, [0.32, 0.48, 0.22]);
  assert.equal(S4_BUSH_IMPOSTOR_SPEC.centerY, 0.54);
  assert.equal(S4_BUSH_IMPOSTOR_SPEC.orthoRadius, 1.32);
  assert.deepEqual(S4_BUSH_IMPOSTOR_SPEC.lod0FadeOut, [205, 265]);
  assert.equal(S4_BUSH_IMPOSTOR_SPEC.lod0StreamMax, 280);
  assert.deepEqual(S4_BUSH_IMPOSTOR_SPEC.lod0FadeOut, S4_BUSH_IMPOSTOR_SPEC.lod1FadeIn);
  assert.deepEqual(S4_BUSH_IMPOSTOR_SPEC.lod1StreamRange, [195, 1600]);

  geo.dispose();
  canopyGeo.dispose();
  bushGeo.dispose();
  mat.dispose();
  palmMat.dispose();
  bushMat.dispose();
  albedoTex.dispose();
  normalTex.dispose();
});

test('buildCanopyClusterGeo composes 7 canopy copies matching vertex attributes', () => {
  const single = buildCirqueCanopyGeo();
  const cluster = buildCanopyClusterGeo();
  assert.equal(cluster.index.count, single.index.count * 7);
  for (const attr of ['position', 'normal', 'aSoftNormal', 'uv', 'color', 'aWindWeight']) {
    assert.ok(cluster.attributes[attr], `missing attribute ${attr}`);
    assert.equal(cluster.attributes[attr].count, single.attributes[attr].count * 7);
  }
  const pos = cluster.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    assert.ok(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)));
  }
  assert.ok(cluster.boundingBox.min.x >= -1.2 && cluster.boundingBox.max.x <= 1.2);
  assert.ok(cluster.boundingBox.min.z >= -1.2 && cluster.boundingBox.max.z <= 1.2);
  assert.ok(cluster.boundingBox.min.y >= -0.1 && cluster.boundingBox.max.y <= 0.75);
  single.dispose();
  cluster.dispose();
});

test('buildCanopyClusters is deterministic and scale-invariant across 2800x2400 and 8400x7200 islands', () => {
  assert.throws(() => buildCanopyClusters([], 0), RangeError);
  assert.throws(() => buildCanopyClusters([], Number.NaN), RangeError);
  assert.equal(S4_CANOPY_CLUSTER_CELL_M, 85);
  const makeGridTrees = (halfX, halfZ, sp) => {
    const trees = [];
    let i = 0;
    for (let z = -halfZ + sp * 0.5; z <= halfZ - sp * 0.5; z += sp) {
      for (let x = -halfX + sp * 0.5; x <= halfX - sp * 0.5; x += sp) {
        i++;
        trees.push({
          x,
          y: 25 + ((i * 13) % 40),
          z,
          sx: 22,
          sy: 18,
          sz: 22,
          ry: 0,
          tint: (i % 10) / 10,
        });
      }
    }
    return trees;
  };

  // Single-tree bucket preserves footprint with exact scale factors
  const solo = buildCanopyClusters([{ x: 10, y: 20, z: 30, sx: 20, sy: 15, sz: 18, ry: 0, tint: 0.4 }]);
  assert.equal(solo.length, 1);
  assert.equal(solo[0].count, 1);
  assert.equal(solo[0].y, 20);
  assert.ok(Math.abs(solo[0].sx - 23) < 1e-6);
  assert.ok(Math.abs(solo[0].sy - 21.75) < 1e-6);
  assert.ok(Math.abs(solo[0].sz - 20.7) < 1e-6);

  // 2800x2400 vs 3x scaled 8400x7200 at identical physical spacing (cellSizeM = 85 m)
  const smallTrees = makeGridTrees(1400, 1200, 26);
  const largeTrees = makeGridTrees(4200, 3600, 26);
  const cSmall = buildCanopyClusters(smallTrees, S4_CANOPY_CLUSTER_CELL_M);
  const cSmallAgain = buildCanopyClusters(smallTrees, S4_CANOPY_CLUSTER_CELL_M);
  const cLarge = buildCanopyClusters(largeTrees, S4_CANOPY_CLUSTER_CELL_M);
  assert.deepEqual(cSmall, cSmallAgain, 'clusters must be strictly deterministic');
  assert.ok(cSmall.length > 0 && cLarge.length > cSmall.length * 8);
  const ratioSmall = smallTrees.length / cSmall.length;
  const ratioLarge = largeTrees.length / cLarge.length;
  assert.ok(
    Math.abs(ratioSmall - ratioLarge) < 0.25,
    `expected scale-invariant trees/cluster ratio (${ratioSmall.toFixed(2)} vs ${ratioLarge.toFixed(2)})`
  );
  // Every cluster has bounded physical scale
  for (const cl of cLarge) {
    assert.ok(cl.sx > 0 && cl.sx <= S4_CANOPY_CLUSTER_CELL_M * 0.68 + 1e-6);
    assert.ok(cl.sz > 0 && cl.sz <= S4_CANOPY_CLUSTER_CELL_M * 0.68 + 1e-6);
    assert.ok(cl.sy > 0 && cl.sy <= Math.max(cl.sx, cl.sz) * 1.15 + 1e-6);
    assert.ok(cl.ry >= 0 && cl.ry < Math.PI * 2);
  }
  const sumCounts = cLarge.reduce((acc, cl) => acc + cl.count, 0);
  assert.equal(sumCounts, largeTrees.length);
});

test('partitionCanopyClusters splits sparse cells to soloTrees and scales dense clusters by densityFactor', () => {
  assert.throws(() => partitionCanopyClusters([], 0), RangeError);
  const mk = (x, z, id) => ({ x, y: 20, z, sx: 22, sy: 18, sz: 22, ry: 0, tint: (id % 5) * 0.2 });
  const trees = [
    // Cell (0,0): 1 tree -> solo
    mk(10, 10, 1),
    // Cell (1,0): 2 trees -> solo
    mk(100, 10, 2),
    mk(120, 20, 3),
    // Cell (2,0): 3 trees -> cluster with densityFactor = sqrt(3/7)
    mk(190, 10, 4),
    mk(210, 25, 5),
    mk(225, 45, 6),
    // Cell (3,0): 12 trees -> cluster clamped to densityFactor = 1.18
    ...Array.from({ length: 12 }, (_, i) => mk(270 + (i % 4) * 18, 10 + Math.floor(i / 4) * 20, 10 + i)),
  ];
  const { clusters, soloTrees } = partitionCanopyClusters(trees, 85, 3);
  assert.equal(soloTrees.length, 3, '1-tree and 2-tree cells must go to soloTrees');
  assert.equal(clusters.length, 2, 'only cells with >= 3 trees form clusters');
  const c3 = clusters.find((c) => c.count === 3);
  const c12 = clusters.find((c) => c.count === 12);
  assert.ok(c3 && Math.abs(c3.densityFactor - Math.sqrt(3 / 7)) < 1e-6);
  assert.ok(c12 && Math.abs(c12.densityFactor - 1.18) < 1e-6);
  assert.ok(c12.sx > c3.sx && c12.sz > c3.sz);
  // Compare against unscaled buildCanopyClusters for exact factor verification
  const rawC3 = buildCanopyClusters(
    trees.filter((t) => t.x >= 170 && t.x < 255),
    85
  )[0];
  assert.ok(Math.abs(c3.sx / rawC3.sx - c3.densityFactor) < 1e-6);
  assert.ok(Math.abs(c3.sy / rawC3.sy - (0.82 + 0.18 * c3.densityFactor)) < 1e-6);
  assert.deepEqual(partitionCanopyClusters(trees, 85, 3), { clusters, soloTrees });
});

test('buildFoliageSpatialLayer supports custom scale-invariant island bounds (8400x7200)', () => {
  const bigBounds = { halfX: 4200, halfZ: 3600, sizeX: 8400, sizeZ: 7200 };
  const items = [
    { x: -3900, y: 10, z: -3400 },
    { x: -1800, y: 12, z: -1500 },
    { x: 1800, y: 14, z: 1500 },
    { x: 3900, y: 16, z: 3400 },
  ];
  const writeItem = (it, matOut, matOff, colOut, colOff) => {
    matOut[matOff + 12] = it.x;
    matOut[matOff + 13] = it.y;
    matOut[matOff + 14] = it.z;
    matOut[matOff + 15] = 1;
    colOut[colOff] = 1;
  };
  const layer = buildFoliageSpatialLayer(items, writeItem, 20, 10, false, bigBounds);
  assert.equal(layer.nonEmptyCells, 4, 'all 4 far-apart items must map to distinct cells under 3x bounds');
  assert.equal(layer.nodeTotalCount[0], 4);
  // Under default 2800x2400 bounds, (-3900,-3400) and (-1800,-1500) both clamp into corner cell (0,0)
  const clamped = buildFoliageSpatialLayer(items, writeItem, 20, 10);
  assert.equal(clamped.nonEmptyCells, 2, 'default bounds clamp out-of-range coordinates into 2 corners');
});

function assertFoliageMaterialShader(group, name) {
  const mesh = group.getObjectByName(name);
  assert.ok(mesh && mesh.material, `missing mesh ${name}`);
  const progId = mesh.material.customProgramCacheKey();
  assert.ok(typeof progId === 'string' && progId.length > 0);
  const shader = {
    uniforms: {},
    vertexShader:
      '#include <common>\n#include <begin_vertex>\n#include <project_vertex>\n#include <worldpos_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <normal_fragment_maps>\n#include <lights_fragment_maps>\n#include <envmap_fragment>\n#include <lights_fragment_end>\n#include <fog_fragment>',
  };
  mesh.material.onBeforeCompile(shader, /** @type {any} */ (null));
  assert.ok(shader.fragmentShader.includes('_s4IblWn'), `${name} uses fast hemisphere IBL`);
  assert.ok(!shader.fragmentShader.includes('#include <lights_fragment_maps>'), `${name} strips PMREM IBL`);
  assert.ok(!shader.fragmentShader.includes('#include <envmap_fragment>'), `${name} strips envmap fetch`);
  assert.ok(shader.uniforms.uTime && shader.uniforms.uS4FogColor);
  assert.ok(shader.vertexShader.includes('aWindWeight'));
  assert.ok(!shader.vertexShader.includes('vFolFadeCoord'), `${name} has no blocky world-space fade varying`);
  assert.ok(!shader.vertexShader.includes('_instHash'), `${name} has no binary vertex _instHash popping`);
  assert.ok(!shader.vertexShader.includes('s4InstHash'), `${name} has no binary vertex s4InstHash popping`);
  assert.ok(shader.vertexShader.includes('_cullPad'), `${name} keeps conservative vertex cull pad`);
  assert.ok(
    shader.fragmentShader.includes('s4ScreenIgn(gl_FragCoord.xy)'),
    `${name} uses smooth s4ScreenIgn(gl_FragCoord.xy)`
  );
  if (name === 'S4_Palms_Trunk_LOD0' || name === 'S4_Palms_Trunk_LOD1') {
    assert.equal(progId, 's4-bark-v7-smooth');
  }
  if (name === 'S4_Palms_Fronds_LOD0') {
    assert.ok(shader.vertexShader.includes('vFolTanView') && shader.vertexShader.includes('vFolBitanView'));
    assert.ok(shader.fragmentShader.includes('vFolTanView') && shader.fragmentShader.includes('uFoliageNormal'));
    assert.equal(mesh.material.side, THREE.DoubleSide);
    assert.equal(progId, 's4-foliage-v7-double');
  }
  if (name === 'S4_Palms_Fronds_LOD1') {
    assert.equal(mesh.material.side, THREE.FrontSide);
    assert.equal(progId, 's4-foliage-opaque-v3-front');
    assert.equal(mesh.material.alphaTest, 0);
    assert.equal(mesh.material.map, null);
    assert.ok(!shader.fragmentShader.includes('uFoliageNormal'), 'opaque LOD1 skips normal map fetch');
    assert.ok(!shader.vertexShader.includes('vFolTanView'), 'opaque LOD1 skips tangent varying');
    assert.equal(mesh.renderOrder, 9);
    assert.equal(mesh.geometry.index.count / 3, 54, '9 tapered-ribbon palm fronds x 3 segs x 2 tris');
  }
  if (name === 'S4_Coastal_Grass_3D') {
    assert.equal(mesh.material.side, THREE.FrontSide);
    assert.equal(progId, 's4-foliage-v7-front');
    assert.equal(mesh.geometry.index.count / 3, 20, 'dune grass must be 5 radial outward cards x 4 tris');
  }
}

test('buildS4FoliageSystem populates all layers, wires shaders, streams LODs, and disposes cleanly', () => {
  const makeTex = () => new THREE.DataTexture(new Uint8Array([120, 160, 100, 255]), 1, 1);
  const textures = {
    albedoTex: makeTex(),
    normalTex: makeTex(),
    canopyImpostorAlbedoTex: makeTex(),
    canopyImpostorNormalTex: makeTex(),
    canopyClusterAlbedoTex: makeTex(),
    canopyClusterNormalTex: makeTex(),
    palmImpostorAlbedoTex: makeTex(),
    palmImpostorNormalTex: makeTex(),
    bushImpostorAlbedoTex: makeTex(),
    bushImpostorNormalTex: makeTex(),
  };
  const baseOpts = {
    ...textures,
    camLocalPosUniform: { value: new THREE.Vector3(0, 20, 580) },
    fogColorUniform: { value: new THREE.Color(0xbce9f2) },
    sunDirUniform: { value: new THREE.Vector3(0.5, 0.7, -0.5) },
    contactAoCollector: [],
    rockAnchors: [
      { x: -65, y: 7.2, z: 545, sx: 4.0 },
      { x: 72, y: 8.1, z: 530, sx: 5.2 },
      { x: -110, y: 6.4, z: 555, sx: 3.5 },
    ],
    rng: (() => {
      let s = 123456789;
      return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
      };
    })(),
  };

  const parent = new THREE.Group();
  const sampleHeight = (x, z) => {
    if (x < -500 || x > 500 || z < -200 || z > 650) return null;
    const t = (650 - z) / 850;
    return { y: 3.0 + Math.pow(t, 1.8) * 177, ny: 0.88 };
  };

  // Fail-loud validation on missing required texture or uniform
  assert.throws(
    () => buildS4FoliageSystem(parent, sampleHeight, { ...baseOpts, palmImpostorAlbedoTex: null }),
    /palmImpostorAlbedoTex/
  );
  assert.throws(
    () => buildS4FoliageSystem(parent, sampleHeight, { ...baseOpts, camLocalPosUniform: null }),
    /camLocalPosUniform/
  );

  const sys = buildS4FoliageSystem(parent, sampleHeight, baseOpts);
  assert.ok(sys.stats.palmCount > 0, 'palms populated');
  assert.ok(sys.stats.bushCount > 0, 'bushes populated');
  assert.ok(sys.stats.grassCount > 0, 'grass populated');
  assert.ok(sys.stats.canopyCount > 0, 'canopy populated');
  assert.ok(sys.stats.canopyClusterCount > 0, 'canopy clusters populated');
  assert.ok(typeof sys.stats.canopySoloCount === 'number', 'canopySoloCount reported');
  assert.ok(baseOpts.contactAoCollector.length > 0, 'contact AO entries collected');

  // Exercise onBeforeCompile + customProgramCacheKey on bark, alpha-tested & opaque foliage materials
  for (const name of [
    'S4_Palms_Trunk_LOD0',
    'S4_Palms_Trunk_LOD1',
    'S4_Palms_Fronds_LOD0',
    'S4_Palms_Fronds_LOD1',
    'S4_Coastal_Bushes_3D',
    'S4_Coastal_Grass_3D',
  ]) {
    assertFoliageMaterialShader(sys.group, name);
  }
  const cImpMesh = sys.group.getObjectByName('S4_Cirque_Canopy_Impostor_LOD1');
  const cSoloMesh = sys.group.getObjectByName('S4_Cirque_Canopy_Solo_Impostor_LOD1');
  assert.ok(cImpMesh && cSoloMesh && cImpMesh.geometry === cSoloMesh.geometry, 'solo shares canopyImpGeo');

  // Stream updates at near (z=580), mid (z=1200), far (z=2800), and hidden reset path
  const makeFrustum = (z) => {
    const cam = new THREE.PerspectiveCamera(58, 16 / 9, 0.45, 6400);
    cam.position.set(0, 60, z);
    cam.lookAt(0, 40, 100);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    const f = new THREE.Frustum();
    return f.setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    );
  };

  sys.update(1.5, new THREE.Vector3(0, 20, 580), makeFrustum(580), false);
  const near = sys.getQuadtreeStats();
  assert.ok(near.activePalmL0 > 0, `expected near palms LOD0, got ${near.activePalmL0}`);
  assert.ok(near.activeBushes > 0, `expected near bushes, got ${near.activeBushes}`);
  assert.ok(near.activeTris > 0 && near.activeDrawCalls > 0);

  sys.update(2.0, new THREE.Vector3(0, 80, 1200), makeFrustum(1200), false);
  const mid = sys.getQuadtreeStats();
  assert.ok(
    mid.activePalmL1 + mid.activePalmL2 > 0,
    `expected mid palms LOD1/L2, got L1=${mid.activePalmL1}, L2=${mid.activePalmL2}`
  );
  assert.ok(mid.activeCanopy > 0 && mid.activeTris > 0 && mid.activeDrawCalls > 0);

  sys.update(3.0, new THREE.Vector3(0, 160, 2800), makeFrustum(2800), false);
  const far = sys.getQuadtreeStats();
  assert.equal(far.activePalmL0, 0, 'far view has zero LOD0 palms');
  assert.ok(far.activeCanopyCluster > 0, `expected far canopy clusters, got ${far.activeCanopyCluster}`);
  assert.ok(far.activeDrawCalls > 0);

  // Hidden / null-camera reset path
  sys.update(4.0, null, null, true);
  const hidden = sys.getQuadtreeStats();
  assert.equal(sys.group.visible, false);
  assert.equal(hidden.activeTris, 0);
  assert.equal(hidden.activeDrawCalls, 0);
  assert.equal(hidden.activePalmL0, 0);
  assert.equal(hidden.activeCanopyCluster, 0);

  sys.dispose();
  assert.equal(parent.children.length, 0, 'foliage group removed on dispose');
  for (const t of Object.values(textures)) t.dispose();
});

test('buildS4FoliageSystem.dispose calls dispose() on all 12 InstancedMeshes', () => {
  const makeTex = () => new THREE.DataTexture(new Uint8Array([120, 160, 100, 255]), 1, 1);
  const textures = {
    albedoTex: makeTex(),
    normalTex: makeTex(),
    canopyImpostorAlbedoTex: makeTex(),
    canopyImpostorNormalTex: makeTex(),
    canopyClusterAlbedoTex: makeTex(),
    canopyClusterNormalTex: makeTex(),
    palmImpostorAlbedoTex: makeTex(),
    palmImpostorNormalTex: makeTex(),
    bushImpostorAlbedoTex: makeTex(),
    bushImpostorNormalTex: makeTex(),
  };
  const parent = new THREE.Group();
  const sys = buildS4FoliageSystem(
    parent,
    (x, z) => (Math.abs(x) < 180 && z > 420 && z < 600 ? { y: 12, ny: 0.9 } : null),
    {
      ...textures,
      camLocalPosUniform: { value: new THREE.Vector3(0, 20, 580) },
      fogColorUniform: { value: new THREE.Color(0xbce9f2) },
      sunDirUniform: { value: new THREE.Vector3(0.5, 0.7, -0.5) },
      contactAoCollector: [],
      rng: (() => {
        let s = 42;
        return () => {
          s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
          return s / 4294967296;
        };
      })(),
    }
  );
  const disposed = [];
  const meshes = sys.group.children.filter((c) => c instanceof THREE.InstancedMesh);
  assert.equal(meshes.length, 12);
  for (const m of meshes) {
    const orig = m.dispose.bind(m);
    m.dispose = () => {
      disposed.push(m.name);
      orig();
    };
  }
  const cacheKeys = new Set(meshes.map((m) => m.material.customProgramCacheKey()));
  assert.deepEqual([...cacheKeys].sort(), [
    's4-bark-v7-smooth',
    's4-foliage-impostor-v5-smooth',
    's4-foliage-opaque-v3-front',
    's4-foliage-v7-double',
    's4-foliage-v7-front',
  ]);
  sys.dispose();
  assert.equal(disposed.length, 12, 'every InstancedMesh must be disposed');
  assert.ok(disposed.includes('S4_Cirque_Canopy_Solo_Impostor_LOD1'));
  for (const t of Object.values(textures)) t.dispose();
});

function countClippedInCell(rgba, w, col, row, cw, ch, thr, cutout, inPoly) {
  let clipped = 0;
  for (let dy = 0; dy < ch; dy++) {
    const v = 1 - (dy + 0.5) / ch;
    for (let dx = 0; dx < cw; dx++) {
      const idx = ((row * ch + dy) * w + (col * cw + dx)) * 4 + 3;
      if (rgba[idx] < thr) continue;
      const u = (dx + 0.5) / cw;
      if (!cutout.some((p) => inPoly(p, u, v))) clipped++;
    }
  }
  return clipped;
}

function countClippedOpaquePixels(rgba, w, h, spec, inPoly) {
  const cw = w / spec.cols;
  const ch = h / spec.rows;
  const thr = spec.alphaCutoff * 255;
  let clipped = 0;
  for (let row = 0; row < spec.rows; row++) {
    for (let col = 0; col < spec.cols; col++) {
      clipped += countClippedInCell(rgba, w, col, row, cw, ch, thr, spec.cutout, inPoly);
    }
  }
  return clipped;
}

test('committed S4 impostor normal WebPs are lossless VP8L and albedo atlases have 0 clipped pixels', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const path = await import('node:path');
  const texDir = fileURLToPath(new URL('../assets/studio/textures', import.meta.url));
  const targets = [
    {
      alb: 's4_canopy_impostor_albedo.webp',
      nrm: 's4_canopy_impostor_normal.webp',
      spec: S4_CANOPY_IMPOSTOR_SPEC,
    },
    { alb: 's4_canopy_cluster_albedo.webp', nrm: 's4_canopy_cluster_normal.webp', spec: S4_CANOPY_CLUSTER_SPEC },
    { alb: 's4_palm_impostor_albedo.webp', nrm: 's4_palm_impostor_normal.webp', spec: S4_PALM_IMPOSTOR_SPEC },
    { alb: 's4_bush_impostor_albedo.webp', nrm: 's4_bush_impostor_normal.webp', spec: S4_BUSH_IMPOSTOR_SPEC },
  ];
  for (const t of targets) {
    const nrmBuf = readFileSync(path.join(texDir, t.nrm));
    assert.equal(nrmBuf.subarray(0, 4).toString('ascii'), 'RIFF', `${t.nrm} must start with RIFF`);
    assert.equal(nrmBuf.subarray(8, 12).toString('ascii'), 'WEBP', `${t.nrm} must be WEBP`);
    assert.equal(nrmBuf.subarray(12, 16).toString('ascii'), 'VP8L', `${t.nrm} must be lossless VP8L`);
  }
  const inPoly = (poly, u, v) => {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if ((b[0] - a[0]) * (v - a[1]) - (b[1] - a[1]) * (u - a[0]) < -1e-6) return false;
    }
    return true;
  };
  const decodeWebpRgba = (filePath) => {
    const errs = [];
    const tryCmd = (cmd, args, parse) => {
      try {
        const out = execFileSync(cmd, args, { maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
        return parse ? parse(out) : out;
      } catch (err) {
        errs.push(`${cmd}: ${err.code || String(err.message || err).split('\n')[0]}`);
        return null;
      }
    };
    const buf =
      tryCmd('dwebp', ['-quiet', '-pam', filePath, '-o', '-'], (out) => {
        const idx = out.indexOf(Buffer.from('ENDHDR\n'));
        return idx >= 0 ? out.subarray(idx + 7) : null;
      }) ||
      tryCmd('ffmpeg', ['-v', 'error', '-i', filePath, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']) ||
      tryCmd('magick', [filePath, 'rgba:-']) ||
      tryCmd('convert', [filePath, 'rgba:-']) ||
      tryCmd('python3', [
        '-c',
        'import sys; from PIL import Image; sys.stdout.buffer.write(Image.open(sys.argv[1]).convert("RGBA").tobytes())',
        filePath,
      ]);
    assert.ok(buf, `${filePath} must decode to RGBA (tried: ${errs.join('; ')})`);
    return buf;
  };
  for (const t of targets) {
    const rgba = decodeWebpRgba(path.join(texDir, t.alb));
    const w = 1024;
    const h = 256;
    assert.equal(rgba.length, w * h * 4, `${t.alb} must decode to ${w}x${h} RGBA`);
    const clipped = countClippedOpaquePixels(rgba, w, h, t.spec, inPoly);
    assert.equal(clipped, 0, `${t.alb} has ${clipped} opaque pixel(s) outside runtime cutout`);
  }
});

function countPassingAlphaInRect(data, stride, x0, y0, size, cutoffByte) {
  let pass = 0;
  for (let y = y0; y < y0 + size; y++) {
    for (let x = x0; x < x0 + size; x++) {
      if (data[(y * stride + x) * 4 + 3] >= cutoffByte) pass++;
    }
  }
  return pass;
}

function makeSparseTwoCellAtlas(w, h) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < 4; x++) {
      if ((x + y) % 2 !== 0) continue;
      const i = (y * w + x) * 4;
      rgba[i] = 40;
      rgba[i + 1] = 180;
      rgba[i + 2] = 60;
      rgba[i + 3] = 220;
    }
  }
  return rgba;
}

test('coverageMipmaps preserves per-cell alpha coverage and upgrades textures cleanly', () => {
  assert.throws(() => buildCoverageMipmapChain(new Uint8Array(16), 0, 4), RangeError);
  assert.throws(() => buildCoverageMipmapChain(new Uint8Array(4), 4, 4), RangeError);

  const w = 8;
  const h = 4;
  const rgba = makeSparseTwoCellAtlas(w, h);
  const cutoff = 0.45;
  const cutoffByte = Math.round(cutoff * 255);
  const mips = buildCoverageMipmapChain(rgba, w, h, { alphaCutoff: cutoff, cols: 2, rows: 1 });
  assert.equal(mips.length, 4); // 8×4 -> 4×2 -> 2×1 -> 1×1
  // Level 1 (4×2): left cell (2×2) keeps coverage while right cell stays strictly 0
  assert.equal(countPassingAlphaInRect(mips[1].data, 4, 0, 0, 2, cutoffByte), 4);
  assert.equal(countPassingAlphaInRect(mips[1].data, 4, 2, 0, 2, cutoffByte), 0);
  // Level 0 copy does not alias caller input
  rgba[3] = 9;
  assert.equal(mips[0].data[3], 220);

  // upgradeTextureWithCoverageMipmaps null fallbacks + mock extractRgba + dispose
  assert.equal(upgradeTextureWithCoverageMipmaps(null), null);
  const noImgTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  noImgTex.image = null;
  assert.equal(upgradeTextureWithCoverageMipmaps(noImgTex), null);
  const badDimTex = new THREE.Texture({ width: 0, height: 0 });
  assert.equal(upgradeTextureWithCoverageMipmaps(badDimTex), null);

  const srcTex = new THREE.Texture({ width: w, height: h });
  srcTex.colorSpace = THREE.SRGBColorSpace;
  srcTex.minFilter = THREE.LinearMipmapLinearFilter;
  assert.equal(upgradeTextureWithCoverageMipmaps(srcTex, { extractRgba: () => null }), null);
  const upgraded = upgradeTextureWithCoverageMipmaps(srcTex, {
    alphaCutoff: cutoff,
    cols: 2,
    rows: 1,
    extractRgba: () => mips[0].data,
  });
  assert.ok(upgraded instanceof THREE.DataTexture);
  assert.equal(upgraded.generateMipmaps, false);
  assert.equal(upgraded.flipY, false);
  assert.equal(upgraded.colorSpace, THREE.SRGBColorSpace);
  assert.equal(upgraded.mipmaps.length, mips.length);

  // Impostor material upgrades via OffscreenCanvas and disposes covTex without disposing caller srcTex
  const prevOffscreen = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    getContext() {
      return { drawImage() {}, getImageData: () => ({ data: mips[0].data }) };
    }
  };
  let srcDisposed = false;
  srcTex.dispose = () => {
    srcDisposed = true;
  };
  const norm = new THREE.DataTexture(new Uint8Array([128, 128, 255, 128]), 1, 1);
  try {
    const impMat = buildFoliageImpostorMaterial({
      albedoTex: srcTex,
      normalTex: norm,
      camLocalPosUniform: { value: new THREE.Vector3() },
      fogColorUniform: { value: new THREE.Color() },
      sunDirUniform: { value: new THREE.Vector3(0, 1, 0) },
      fadeInRange: [-1, -1],
      fadeOutRange: [-1, -1],
    });
    assert.ok(impMat.map instanceof THREE.DataTexture && impMat.map !== srcTex);
    let covDisposed = false;
    const origCovDispose = impMat.map.dispose.bind(impMat.map);
    impMat.map.dispose = () => {
      covDisposed = true;
      origCovDispose();
    };
    impMat.dispose();
    impMat.dispose();
    assert.equal(covDisposed, true);
    assert.equal(srcDisposed, false);
  } finally {
    globalThis.OffscreenCanvas = prevOffscreen;
  }
  upgraded.dispose();
  norm.dispose();
});

test('resolveFoliageGridSize and 5x (14000x12000) dynamic foliage quadtree stream cleanly', () => {
  assert.equal(resolveFoliageGridSize(2800, 2400), 16);
  assert.equal(resolveFoliageGridSize(5600, 4800), 32);
  assert.equal(resolveFoliageGridSize(8400, 7200), 64);
  assert.equal(resolveFoliageGridSize(14000, 12000), 64);

  const bounds5x = { halfX: 7000, halfZ: 6000, sizeX: 14000, sizeZ: 12000 };
  const items = [
    { x: -6500, y: 10, z: -5500 },
    { x: 0, y: 20, z: 0 },
    { x: 6500, y: 15, z: 5500 },
  ];
  const writeItem = (it, matOut, matOff, colOut, colOff) => {
    matOut[matOff] = 1;
    matOut[matOff + 5] = 1;
    matOut[matOff + 10] = 1;
    matOut[matOff + 12] = it.x;
    matOut[matOff + 13] = it.y;
    matOut[matOff + 14] = it.z;
    matOut[matOff + 15] = 1;
    colOut[colOff] = 1;
  };
  const layer = buildFoliageSpatialLayer(items, writeItem, 10, 5, false, bounds5x);
  assert.equal(layer.gridSize, 64);
  assert.equal(layer.cellTotal, 4096);
  assert.equal(layer.maskWords, 128);
  assert.equal(layer.totalNodes, 5461);
  assert.equal(layer.nonEmptyCells, 3);

  const visIdx = new Int32Array(layer.cellTotal);
  const visDMin = new Float32Array(layer.cellTotal);
  const visDMax = new Float32Array(layer.cellTotal);
  const sel = selectFoliageCells(layer, 0, 20, 0, null, visIdx, visDMin, visDMax);
  assert.equal(sel.visibleCells, 3);

  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 3);
  inst.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(9), 3);
  const mask = createLayerBitmask(layer.maskWords);
  const r1 = compactLayerToInstancedMesh(layer, visIdx, visDMin, visDMax, sel.visibleCells, 0, 500, [inst], mask);
  assert.equal(r1.uploaded, true);
  assert.equal(r1.activeCount, 1);
  const r2 = compactLayerToInstancedMesh(layer, visIdx, visDMin, visDMax, sel.visibleCells, 0, 500, [inst], mask);
  assert.equal(r2.uploaded, false);
  inst.geometry.dispose();
  inst.material.dispose();
});

test('computeOscFlipFromFrames detects temporal oscillation deterministically', () => {
  const mk = (v) => new Uint8Array([v, v, v, v]);
  const osc = computeOscFlipFromFrames([mk(10), mk(50), mk(10), mk(50)], 2, 2, [
    { name: 'patch', x: 0, y: 0, w: 2, h: 2 },
  ]);
  assert.equal(osc.oscFlipPct, 100);
  assert.equal(osc.temporalMad, 40);
  const mono = computeOscFlipFromFrames([mk(10), mk(20), mk(30), mk(40)], 2, 2);
  assert.equal(mono.oscFlipPct, 0);
  assert.equal(mono.temporalMad, 10);
});

test('Q3/Q4 contracts: S4 ocean lock, S1 water parity, near plane, and shoreline AA GLSL', async () => {
  const { readFileSync } = await import('node:fs');
  const stageSrc = readFileSync(new URL('../src/graphics/s4IslandStage.js', import.meta.url), 'utf8');
  const envWaterSrc = readFileSync(new URL('../src/graphics/environmentWater.js', import.meta.url), 'utf8');
  const levelSrc = readFileSync(new URL('../src/core/s4IslandDemoLevel.js', import.meta.url), 'utf8');

  assert.match(stageSrc, /const S4_CAMERA_NEAR = 1\.8;/);
  assert.match(stageSrc, /const S4_OCEAN_INNER_SEGS = 104;/);
  assert.match(
    stageSrc,
    /const S4_OCEAN_OUTER_RINGS = \[620, 860, 1180, 1580, 2050, 2600, 3250, 4050, 5000, 6200\];/
  );
  assert.match(stageSrc, /extOceanGeo\.userData\.lockedByStage = 's4-island';/);
  assert.doesNotMatch(stageSrc, /\.setSuspended\s*\(/);
  assert.match(envWaterSrc, /float wA=uWaterNormalAmp;/);
  assert.doesNotMatch(levelSrc, /baseColor:\s*0x0c4a66/);
  const { buildS4IslandDemoLevel, buildS4TropicalBiomeSpec } = await import('../src/core/s4IslandDemoLevel.js');
  const { BUILTIN_BIOMES } = await import('../src/core/biomesBuiltin.js');
  assert.deepEqual(buildS4TropicalBiomeSpec().water, BUILTIN_BIOMES[0].water);
  const demoLevel = buildS4IslandDemoLevel();
  assert.equal(demoLevel.schemaVersion, 2);
  assert.ok(demoLevel.corridorSpline.points.length >= 4);
  assert.match(stageSrc, /_rockSurf/);
  assert.match(stageSrc, /_shoreAaBand/);
  assert.match(stageSrc, /_hAmtShore/);
  assert.match(stageSrc, /loadS4HeightAsset\(HEIGHT_URL, 1024, !useClipmap\)/);
  assert.match(stageSrc, /resolveCdlodMaxDepth/);
  assert.match(stageSrc, /resolveS4ViewRanges/);
});

test('s4FoliageGeometries exports dune grass and seamless bark textures', () => {
  const grassGeo = buildDuneGrassGeo();
  assert.equal(grassGeo.index.count / 3, 20, 'dune grass must be 5 radial outward cards x 4 tris');
  grassGeo.dispose();

  const { barkMap, barkNormalMap } = buildCoconutBarkTextures();
  assert.equal(barkMap.image.width, 128);
  assert.equal(barkMap.image.height, 256);
  assert.equal(barkMap.colorSpace, THREE.SRGBColorSpace);
  assert.equal(barkNormalMap.colorSpace, THREE.NoColorSpace);
  barkMap.dispose();
  barkNormalMap.dispose();
});

test('resolveCdlodMaxDepth, buildCdlodLodRanges, resolveS4ViewRanges & 5x CDLOD quadtree scale cleanly', () => {
  assert.equal(resolveCdlodMaxDepth(2800, 2400), 5);
  assert.equal(resolveCdlodMaxDepth(14000, 12000), 7);
  assert.equal(resolveCdlodMaxDepth(100, 100), 5);
  assert.equal(resolveCdlodMaxDepth(100000, 100000), 8);

  const ranges5 = buildCdlodLodRanges(5);
  assert.deepEqual(ranges5, Array.from(CDLOD_LOD_RANGES));
  const ranges7 = buildCdlodLodRanges(7);
  assert.deepEqual(ranges7, [240, 740, 1740, 3800, 8200, 18000, 38000, 80000]);
  const ranges9 = buildCdlodLodRanges(9);
  assert.equal(ranges9.length, 10);
  assert.equal(ranges9[8], 165000);
  assert.ok(ranges9[9] > ranges9[8]);

  const vr1 = resolveS4ViewRanges(DEFAULT_S4_TERRAIN_BOUNDS);
  assert.equal(vr1.scale, 1);
  assert.equal(vr1.cameraFar, 6400);
  assert.equal(vr1.fogNear, 680);
  assert.equal(vr1.fogFar, 5600);
  assert.equal(vr1.skyScale, 9.5);
  assert.equal(vr1.clusterStreamMax, 5600);
  assert.deepEqual(vr1.oceanOuterRings, [620, 860, 1180, 1580, 2050, 2600, 3250, 4050, 5000, 6200]);

  const bounds5x = { halfX: 7000, halfZ: 6000, sizeX: 14000, sizeZ: 12000 };
  const vr5 = resolveS4ViewRanges(bounds5x);
  assert.equal(vr5.scale, 5);
  assert.ok(vr5.cameraFar > 25000, `5x cameraFar=${vr5.cameraFar} must exceed 25000`);
  assert.ok(
    vr5.cameraFar > Math.hypot(bounds5x.halfX, bounds5x.halfZ),
    '5x cameraFar must enclose full half-diagonal'
  );
  assert.equal(vr5.fogFar, 28000);
  assert.equal(vr5.clusterStreamMax, 28000);

  // Decode height grid helper parity
  const rgba = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i++) {
    rgba[i * 4] = 128;
    rgba[i * 4 + 1] = 0;
  }
  const decoded = decodeHeightGridFromRgba(rgba, 16, 16, 16);
  assert.equal(decoded.size, 16);
  assert.ok(Math.abs(decoded.grid[0] - decodeS4HeightBytes(128, 0)) < 1e-4);

  // Build & select 5x depth=7 quadtree
  const size5x = 65;
  const grid5x = new Float32Array(size5x * size5x);
  for (let iz = 0; iz < size5x; iz++) {
    const z = -bounds5x.halfZ + (iz / (size5x - 1)) * bounds5x.sizeZ;
    for (let ix = 0; ix < size5x; ix++) {
      const x = -bounds5x.halfX + (ix / (size5x - 1)) * bounds5x.sizeX;
      grid5x[iz * size5x + ix] = Math.max(-8, 560 * (1 - Math.hypot(x, z) / 5200));
    }
  }
  const sampler5x = createHeightSampler(grid5x, size5x, bounds5x);
  assert.ok((sampler5x(0, 0)?.y ?? 0) > 500);
  assert.equal(sampler5x(-7500, 0), null);

  const tree5x = buildQuadtreeFromHeightGrid(grid5x, size5x, 7, bounds5x);
  assert.equal(tree5x.maxDepth, 7);
  assert.equal(tree5x.lodRanges.length, 8);
  assert.equal(tree5x.nodes.length, 21845);
  const out = [];
  const stats = createQuadtreeStats(7);
  const active = selectQuadtreeNodes(tree5x, 0, 50, 3200, null, out, stats);
  assert.ok(active > 0 && active <= CDLOD_MAX_INSTANCES);
  assert.equal(stats.tris, active * CDLOD_PATCH_TRIS);
  let area = 0;
  for (let i = 0; i < active; i++) area += out[i].sizeX * out[i].sizeZ;
  assert.ok(Math.abs(area - bounds5x.sizeX * bounds5x.sizeZ) < 1e-1);
});

test('all 4 S4 foliage scatterers are deterministic, finite, and scale past legacy caps at 5x', () => {
  const makeRng = (seed = 1337) => {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  };
  const makeIslandSampler = (bounds, scale) => {
    const rMax = 780 * scale;
    const zCenter = 0;
    return (x, z) => {
      if (Math.abs(x) > bounds.halfX || Math.abs(z) > bounds.halfZ) return null;
      const d = Math.hypot(x, z - zCenter);
      if (d > rMax + 80 * scale) return { y: -4, ny: 1 };
      const t = Math.max(0, 1 - d / rMax);
      const y = 3.0 + Math.pow(t, 1.8) * 180;
      return { y, ny: 0.85 };
    };
  };
  const assertFiniteAll = (list, label) => {
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      assert.ok(
        Number.isFinite(it.x) && Number.isFinite(it.y) && Number.isFinite(it.z) && Number.isFinite(it.sx),
        `non-finite ${label}[${i}]`
      );
    }
  };

  // Proportional flight corridor scaling
  const b1 = DEFAULT_S4_TERRAIN_BOUNDS;
  const b5 = { halfX: 7000, halfZ: 6000, sizeX: 14000, sizeZ: 12000 };
  assert.equal(isInFlightCorridor(0, 500, 18, 30, b1), true);
  assert.equal(isInFlightCorridor(25, 500, 18, 30, b1), false);
  assert.equal(isInFlightCorridor(25, 2500, 18, 30, b5), false);
  assert.equal(isInFlightCorridor(25, 1000, 18, 30, b5), true);
  assert.equal(isInFlightCorridor(0, 0, 18, 30, b5), false);

  const runAll = (bounds, scale) => {
    const sample = makeIslandSampler(bounds, scale);
    const rng = makeRng(2026);
    const ao = [];
    const rocks = [{ x: -60 * scale, y: 7.5, z: 520 * scale, sx: 4.5 }];
    const palms = scatterCoconutPalms(sample, rng, ao, bounds);
    const bushes = scatterCoastalBushes(sample, rng, palms, rocks, ao, bounds);
    const grass = scatterDuneGrass(sample, rng, [...palms, ...bushes, ...rocks]);
    const canopy = scatterCirqueCanopy(sample, rng, bounds);
    return { palms, bushes, grass, canopy, ao };
  };

  const s1a = runAll(b1, 1);
  const s1b = runAll(b1, 1);
  assert.deepEqual(s1a.palms, s1b.palms, 'scatterCoconutPalms must be deterministic');
  assert.deepEqual(s1a.bushes, s1b.bushes, 'scatterCoastalBushes must be deterministic');
  assert.deepEqual(s1a.grass, s1b.grass, 'scatterDuneGrass must be deterministic');
  assert.deepEqual(s1a.canopy, s1b.canopy, 'scatterCirqueCanopy must be deterministic');

  const s5 = runAll(b5, 5);
  assertFiniteAll(s5.palms, 'palms');
  assertFiniteAll(s5.bushes, 'bushes');
  assertFiniteAll(s5.grass, 'grass');
  assertFiniteAll(s5.canopy, 'canopy');
  const canopyRatio = s5.canopy.length / s1a.canopy.length;
  const palmRatio = s5.palms.length / s1a.palms.length;
  const bushRatio = s5.bushes.length / s1a.bushes.length;
  assert.ok(canopyRatio >= 18 && canopyRatio <= 30, `canopy 5x ratio ${canopyRatio.toFixed(2)} not in [18, 30]`);
  assert.ok(palmRatio >= 12 && palmRatio <= 32, `palm 5x ratio ${palmRatio.toFixed(2)} not in [12, 32]`);
  assert.ok(bushRatio >= 12 && bushRatio <= 32, `bush 5x ratio ${bushRatio.toFixed(2)} not in [12, 32]`);
  assert.ok(s5.grass.length > 540, `expected > 540 grass at 5x, got ${s5.grass.length}`);
});

test('selectQuadtreeNodes culls submerged seafloor subtrees when minMaxY=-2.5', () => {
  const size = 65;
  const grid = new Float32Array(size * size);
  for (let iz = 0; iz < size; iz++) {
    for (let ix = 0; ix < size; ix++) {
      // West half deep seafloor (-18 m), east half island (+10..+80 m)
      grid[iz * size + ix] = ix < size / 2 ? -18 : 10 + ix;
    }
  }
  const tree = buildQuadtreeFromHeightGrid(grid, size, 4, DEFAULT_S4_TERRAIN_BOUNDS);
  const fullOut = [];
  const fullStats = createQuadtreeStats(4);
  const fullCount = selectQuadtreeNodes(tree, 0, 50, 0, null, fullOut, fullStats);

  const culledOut = [];
  const culledStats = createQuadtreeStats(4);
  const culledCount = selectQuadtreeNodes(tree, 0, 50, 0, null, culledOut, culledStats, CDLOD_MAX_INSTANCES, -2.5);
  assert.ok(culledStats.culledSubtrees > 0 && culledStats.culledNodes > 0, 'submerged subtrees culled');
  assert.ok(culledCount < fullCount, `expected fewer nodes (${culledCount} < ${fullCount})`);
  for (let i = 0; i < culledCount; i++) {
    assert.ok(culledOut[i].maxY >= -2.5, `kept node maxY=${culledOut[i].maxY} must be >= -2.5`);
  }
});

test('compactLayerToInstancedMesh sorts matched cells front-to-back only when dirty (insertion + heapsort)', () => {
  const items = [];
  for (let i = 0; i < 40; i++) {
    const dist = (i + 1) * 30;
    const ang = i * 0.7;
    items.push({ x: Math.cos(ang) * dist, y: 10, z: Math.sin(ang) * dist, id: i });
  }
  const writeItem = (it, matOut, matOff, colOut, colOff) => {
    matOut[matOff] = 1;
    matOut[matOff + 5] = 1;
    matOut[matOff + 10] = 1;
    matOut[matOff + 12] = it.x;
    matOut[matOff + 13] = it.y;
    matOut[matOff + 14] = it.z;
    matOut[matOff + 15] = 1;
    colOut[colOff] = it.id;
  };
  const layer = buildFoliageSpatialLayer(items, writeItem, 10, 5, false);
  const visIdx = new Int32Array(layer.cellTotal);
  const visDMin = new Float32Array(layer.cellTotal);
  const visDMax = new Float32Array(layer.cellTotal);
  const sel = selectFoliageCells(layer, 0, 15, 0, null, visIdx, visDMin, visDMax);
  assert.ok(sel.visibleCells > 32, `expected >32 cells to exercise heapsort, got ${sel.visibleCells}`);

  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 40);
  inst.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(40 * 3), 3);
  const mask = createLayerBitmask(layer.maskWords);

  // Heapsort path (> 32 matched cells)
  const r1 = compactLayerToInstancedMesh(layer, visIdx, visDMin, visDMax, sel.visibleCells, 0, 5000, [inst], mask);
  assert.equal(r1.uploaded, true);
  assert.equal(r1.activeCount, 40);
  const distOfInst = (k) =>
    Math.hypot(inst.instanceMatrix.array[k * 16 + 12], inst.instanceMatrix.array[k * 16 + 14]);
  for (let i = 1; i < r1.activeCount; i++) {
    assert.ok(distOfInst(i) + 180 >= distOfInst(i - 1), `out-of-order heap instance ${i}`);
  }

  // Clean frame skips work completely
  const rClean = compactLayerToInstancedMesh(
    layer,
    visIdx,
    visDMin,
    visDMax,
    sel.visibleCells,
    0,
    5000,
    [inst],
    mask
  );
  assert.equal(rClean.uploaded, false);

  // Insertion sort path (<= 32 matched cells)
  const rNear = compactLayerToInstancedMesh(
    layer,
    visIdx,
    visDMin,
    visDMax,
    sel.visibleCells,
    0,
    320,
    [inst],
    mask
  );
  assert.equal(rNear.uploaded, true);
  assert.ok(rNear.activeCount > 1 && rNear.activeCount <= 32);
  for (let i = 1; i < rNear.activeCount; i++) {
    assert.ok(distOfInst(i) + 180 >= distOfInst(i - 1), `out-of-order insertion instance ${i}`);
  }
  inst.geometry.dispose();
  inst.material.dispose();
});

test('s4FoliageImpostor shader uses smooth 2x2 blended normal fetch, fast IBL, and world-space wind sway', () => {
  const tex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  const mat = buildFoliageImpostorMaterial({
    albedoTex: tex,
    normalTex: tex,
    camLocalPosUniform: { value: new THREE.Vector3() },
    fogColorUniform: { value: new THREE.Color() },
    sunDirUniform: { value: new THREE.Vector3(0, 1, 0) },
    fadeInRange: [-1, -1],
    fadeOutRange: [-1, -1],
  });
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <project_vertex>\n#include <worldpos_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <normal_fragment_maps>\n#include <lights_fragment_maps>\n#include <envmap_fragment>\n#include <lights_fragment_end>\n#include <fog_fragment>',
  };
  mat.onBeforeCompile(shader, /** @type {any} */ (null));
  assert.ok(shader.uniforms.uWindAmp.value >= 0.15 && shader.uniforms.uWindAmp.value <= 0.35);
  assert.ok(shader.vertexShader.includes('uWindAmp * (_wMask * _wMask);'));
  assert.ok(!shader.vertexShader.includes('uWindAmp * (_wMask * _wMask) * _sxz'));
  for (const spec of [
    S4_CANOPY_IMPOSTOR_SPEC,
    S4_CANOPY_CLUSTER_SPEC,
    S4_PALM_IMPOSTOR_SPEC,
    S4_BUSH_IMPOSTOR_SPEC,
  ]) {
    assert.ok(spec.windAmp >= 0.15 && spec.windAmp <= 0.35, `windAmp=${spec.windAmp} out of [0.15, 0.35]`);
  }
  assert.ok(S4_FAST_IBL_FRAG_GLSL.includes('transformNormalByInverseViewMatrix'));
  assert.ok(shader.fragmentShader.includes('_s4IblWn'));
  assert.ok(!shader.fragmentShader.includes('#include <lights_fragment_maps>'));
  assert.ok(!shader.fragmentShader.includes('#include <envmap_fragment>'));
  assert.ok(shader.fragmentShader.includes('sampleImp2x2(uImpostorNormal)'));
  assert.ok(!shader.fragmentShader.includes('texture2D(uImpostorNormal, _nUv)'));
  assert.ok(shader.vertexShader.includes('smoothstep(0.18, 0.82, fract(_colF))'));
  assert.ok(shader.fragmentShader.includes('vImpElBlend <= 0.01'));
  assert.ok(shader.fragmentShader.includes('vImpElBlend >= 0.99'));
  mat.dispose();
  tex.dispose();
});

test('syncOceanMeshDetail honors lockedByStage=s4-island behaviorally', () => {
  const extGeo = new THREE.BufferGeometry();
  extGeo.userData.lockedByStage = 's4-island';
  extGeo.userData.swellTier = 'MOBILE';
  const oceanMesh = new THREE.Mesh(extGeo, new THREE.MeshBasicMaterial());
  assert.equal(syncOceanMeshDetail(oceanMesh, 'HIGH'), false);
  assert.equal(oceanMesh.geometry, extGeo);
  extGeo.dispose();
  oceanMesh.material.dispose();
});

test('stampContactAoIntoMask darkens alpha in-place without mutating RGB or distant texels', () => {
  const w = 64;
  const h = 64;
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 10;
    data[i * 4 + 1] = 200;
    data[i * 4 + 2] = 50;
    data[i * 4 + 3] = 255;
  }
  const bounds = { halfX: 100, halfZ: 100, sizeX: 200, sizeZ: 200 };
  assert.equal(stampContactAoIntoMask(data, w, h, [], bounds), 0);
  assert.equal(stampContactAoIntoMask(data, w, h, [{ x: 0, z: 0, r: 0 }], bounds), 1);
  assert.equal(data[(32 * w + 32) * 4 + 3], 255);
  assert.equal(stampContactAoIntoMask(data, w, h, [{ x: 0, z: 0, r: 30 }], bounds), 1);
  const centerIdx = (32 * w + 32) * 4;
  assert.ok(data[centerIdx + 3] < 150, `expected darkened center alpha, got ${data[centerIdx + 3]}`);
  assert.equal(data[centerIdx], 10);
  assert.equal(data[centerIdx + 1], 200);
  assert.equal(data[centerIdx + 2], 50);
  // Distant corner remains untouched
  assert.equal(data[3], 255);
  assert.equal(data[((h - 1) * w + (w - 1)) * 4 + 3], 255);
});

test('resolveEffectivePostFxCosts and resolveCappedMaxDims tune iGPU/mobile non-ULTRA cleanly', () => {
  assert.deepEqual(
    resolveEffectivePostFxCosts({ preset: 'HIGH', grain: 0.04, ca: 0.002 }, { id: 'IGPU_DESKTOP' }),
    {
      grain: 0,
      ca: 0,
    }
  );
  assert.deepEqual(
    resolveEffectivePostFxCosts({ preset: 'BALANCED', grain: 0.04, ca: 0.002 }, { id: 'TBDR_MOBILE' }),
    {
      grain: 0,
      ca: 0,
    }
  );
  assert.deepEqual(
    resolveEffectivePostFxCosts({ preset: 'ULTRA', grain: 0.04, ca: 0.002 }, { id: 'IGPU_DESKTOP' }),
    {
      grain: 0.04,
      ca: 0.002,
    }
  );
  assert.deepEqual(
    resolveEffectivePostFxCosts({ preset: 'HIGH', grain: 0.04, ca: 0.002 }, { id: 'DGPU_DESKTOP' }),
    {
      grain: 0.04,
      ca: 0.002,
    }
  );
  assert.deepEqual(resolveEffectivePostFxCosts({ preset: 'HIGH', grain: 0.04, ca: 0.002 }, null), {
    grain: 0.04,
    ca: 0.002,
  });

  const capped = resolveCappedMaxDims(2347, 1488, { preset: 'HIGH' }, { id: 'IGPU_DESKTOP' });
  assert.ok(
    capped.width * capped.height <= 1920 * 1080 + 2000,
    `expected ~2.07MP, got ${capped.width}x${capped.height}`
  );
  assert.ok(capped.width < 2347 && capped.height < 1488);
  assert.deepEqual(resolveCappedMaxDims(1920, 1080, { preset: 'HIGH' }, { id: 'IGPU_DESKTOP' }), {
    width: 1920,
    height: 1080,
  });
  assert.deepEqual(resolveCappedMaxDims(2347, 1488, { preset: 'ULTRA' }, { id: 'IGPU_DESKTOP' }), {
    width: 2347,
    height: 1488,
  });
  assert.deepEqual(resolveCappedMaxDims(2347, 1488, { preset: 'HIGH' }, { id: 'DGPU_DESKTOP' }), {
    width: 2347,
    height: 1488,
  });
});

test('S4 scatterer physical density per km2 is scale-invariant (1x vs 5x) and cell size <= 250 m', () => {
  const makeRng = (seed = 2026) => {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  };
  const makeSampler = (bounds, scale) => {
    const rMax = 780 * scale;
    return (x, z) => {
      if (Math.abs(x) > bounds.halfX || Math.abs(z) > bounds.halfZ) return null;
      const d = Math.hypot(x, z);
      if (d > rMax + 80 * scale) return { y: -4, ny: 1 };
      return { y: 3.0 + Math.pow(Math.max(0, 1 - d / rMax), 1.8) * 180, ny: 0.85 };
    };
  };
  const measure = (bounds, scale) => {
    const sample = makeSampler(bounds, scale);
    const rng = makeRng(2026);
    const ao = [];
    const rocks = [{ x: -60 * scale, y: 7.5, z: 520 * scale, sx: 4.5 }];
    const palms = scatterCoconutPalms(sample, rng, ao, bounds);
    const bushes = scatterCoastalBushes(sample, rng, palms, rocks, ao, bounds);
    const grass = scatterDuneGrass(sample, rng, [...palms, ...bushes, ...rocks]);
    const canopy = scatterCirqueCanopy(sample, rng, bounds);
    const areaKm2 = (bounds.sizeX * bounds.sizeZ) / 1e6;
    return {
      canopy: canopy.length / areaKm2,
      palms: palms.length / areaKm2,
      bushes: bushes.length / areaKm2,
      grass: grass.length / areaKm2,
    };
  };

  const b1 = DEFAULT_S4_TERRAIN_BOUNDS;
  const b3 = { halfX: 4200, halfZ: 3600, sizeX: 8400, sizeZ: 7200 };
  const b5 = { halfX: 7000, halfZ: 6000, sizeX: 14000, sizeZ: 12000 };
  const d1 = measure(b1, 1);
  const d5 = measure(b5, 5);
  for (const key of ['canopy', 'palms', 'bushes', 'grass']) {
    const ratio = d5[key] / d1[key];
    assert.ok(
      ratio >= 0.65 && ratio <= 1.35,
      `${key} density5x/density1x=${ratio.toFixed(3)} (${d5[key].toFixed(1)} vs ${d1[key].toFixed(1)} /km²)`
    );
  }
  for (const [label, b] of [
    ['1x', b1],
    ['3x', b3],
    ['5x', b5],
  ]) {
    const grid = resolveFoliageGridSize(b.sizeX, b.sizeZ);
    const cellWidthM = b.sizeX / grid;
    const cellDepthM = b.sizeZ / grid;
    assert.ok(cellWidthM <= 250, `${label} cellWidthM=${cellWidthM.toFixed(1)} > 250`);
    assert.ok(cellDepthM <= 250, `${label} cellDepthM=${cellDepthM.toFixed(1)} > 250`);
  }
});

test('computeS4HeightTexelSpacingM enforces 1x resolution and 5x single-texture clipmap guardrail', () => {
  const s1 = computeS4HeightTexelSpacingM(DEFAULT_S4_TERRAIN_BOUNDS, 1024);
  assert.ok(s1.heightTexelX < 3.0, `1x heightTexelX=${s1.heightTexelX}`);
  assert.ok(s1.leafVertexX < 6.0, `1x leafVertexX=${s1.leafVertexX}`);
  assert.equal(s1.maxDepth, 5);

  const b5 = { halfX: 7000, halfZ: 6000, sizeX: 14000, sizeZ: 12000 };
  const s5 = computeS4HeightTexelSpacingM(b5, 1024);
  assert.ok(s5.heightTexelX > 10.0, `5x heightTexelX=${s5.heightTexelX}`);
  assert.ok(s5.leafVertexX <= 7.0, `5x leafVertexX=${s5.leafVertexX}`);
  assert.equal(s5.maxDepth, 7);
});

function sampleMacroCell(x, v, s) {
  // North steep volcanic cliff (elev 300..520 m, slopeUp < 0.64), mid rainforest (elev 60..220 m), south beach/swash
  if (v < 0.34) return { h: 300 + ((x % 2) * 140 + (0.34 - v) * 650), mg: 0, mb: 0, ma: x >= s / 2 ? 72 : 255 };
  if (v < 0.72) return { h: 60 + (0.72 - v) * 420, mg: 0, mb: 0, ma: x >= s / 2 ? 72 : 255 };
  return { h: 0.5 + ((1 - v) / 0.28) * 4.5, mg: 255, mb: v > 0.92 ? 255 : 0, ma: x >= s / 2 ? 72 : 255 };
}

function buildSyntheticMacroInputs(s = 32) {
  const grid = new Float32Array(s * s);
  const mask = new Uint8Array(s * s * 4);
  const det = new Uint8Array(16 * 16 * 4);
  for (let z = 0; z < s; z++) {
    const v = z / (s - 1);
    for (let x = 0; x < s; x++) {
      const i = z * s + x;
      const cell = sampleMacroCell(x, v, s);
      grid[i] = cell.h;
      mask[i * 4 + 1] = cell.mg;
      mask[i * 4 + 2] = cell.mb;
      mask[i * 4 + 3] = cell.ma;
    }
  }
  for (let i = 0; i < 16 * 16; i++) {
    det[i * 4] = (i * 37) % 256;
    det[i * 4 + 1] = (i * 73) % 256;
    det[i * 4 + 2] = (i * 113) % 256;
    det[i * 4 + 3] = 255;
  }
  return { grid, mask, det, s };
}

test('bakeS4MacroAlbedoPixels produces deterministic cliff/forest/beach/swash tint and contact AO', () => {
  const { grid, mask, det, s } = buildSyntheticMacroInputs(32);
  const outSize = 32;
  const pxA = bakeS4MacroAlbedoPixels(grid, s, mask, s, s, det, 16, DEFAULT_S4_TERRAIN_BOUNDS, outSize);
  const pxB = bakeS4MacroAlbedoPixels(grid, s, mask, s, s, det, 16, DEFAULT_S4_TERRAIN_BOUNDS, outSize);
  assert.ok(pxA instanceof Uint8Array);
  assert.equal(pxA.length, outSize * outSize * 4);
  assert.deepEqual(pxA, pxB, 'macro albedo bake must be deterministic');
  for (let i = 3; i < pxA.length; i += 4) assert.equal(pxA[i], 255);

  const lum = (x, y) => {
    const p = (y * outSize + x) * 4;
    return 0.2126 * pxA[p] + 0.7152 * pxA[p + 1] + 0.0722 * pxA[p + 2];
  };
  const greenRatio = (x, y) => {
    const p = (y * outSize + x) * 4;
    return pxA[p + 1] / Math.max(1, pxA[p] + pxA[p + 1] + pxA[p + 2]);
  };

  // Non-zero variance across steep volcanic cliff band (y in [2..8], x in [2..12])
  const cliffLums = [];
  for (let y = 2; y <= 8; y++) {
    for (let x = 2; x <= 12; x++) cliffLums.push(lum(x, y));
  }
  const meanCliff = cliffLums.reduce((a, b) => a + b, 0) / cliffLums.length;
  const varCliff = cliffLums.reduce((a, b) => a + (b - meanCliff) ** 2, 0) / cliffLums.length;
  assert.ok(Math.sqrt(varCliff) > 0, 'cliff pixels must have non-zero variance');

  assert.ok(
    greenRatio(6, 16) > greenRatio(6, 4),
    `rainforest green ratio (${greenRatio(6, 16).toFixed(3)}) must exceed volcanic cliff (${greenRatio(6, 4).toFixed(3)})`
  );
  const pBeach = (26 * outSize + 6) * 4;
  const pCliff = (4 * outSize + 6) * 4;
  assert.ok(pxA[pBeach] > pxA[pCliff], 'beach sand must be warmer/brighter in red than dark basalt cliff');
  assert.ok(lum(6, 26) > lum(6, 4), 'beach must be brighter than dark volcanic cliff');
  assert.ok(lum(24, 16) < lum(6, 16), 'stamped mask.a contact AO half must darken luminance');
  // Wet swash row differs from dry beach row
  assert.ok(lum(6, 30) <= lum(6, 26), 'wet swash must not brighten dry beach');
});

test('buildDuneGrassGeo and buildPalmGeometries(false) have outward/upward FrontSide CCW winding', () => {
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const faceN = new THREE.Vector3();
  const cent = new THREE.Vector3();
  const rad = new THREE.Vector3();

  const grass = buildDuneGrassGeo();
  const gPos = grass.attributes.position;
  const gIdx = grass.index;
  assert.equal(gIdx.count / 3, 20);
  for (let i = 0; i < gIdx.count; i += 3) {
    a.fromBufferAttribute(gPos, gIdx.getX(i));
    b.fromBufferAttribute(gPos, gIdx.getX(i + 1));
    c.fromBufferAttribute(gPos, gIdx.getX(i + 2));
    faceN.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
    cent
      .copy(a)
      .add(b)
      .add(c)
      .multiplyScalar(1 / 3);
    rad.set(cent.x, 0, cent.z);
    assert.ok(faceN.dot(rad) > 0, `grass tri ${i / 3} faces inward (dot=${faceN.dot(rad)})`);
  }
  grass.dispose();

  const { trunkGeo, frondsGeo } = buildPalmGeometries(false);
  const fPos = frondsGeo.attributes.position;
  const fIdx = frondsGeo.index;
  assert.equal(fIdx.count / 3, 54);
  let upward = 0;
  for (let i = 0; i < fIdx.count; i += 3) {
    a.fromBufferAttribute(fPos, fIdx.getX(i));
    b.fromBufferAttribute(fPos, fIdx.getX(i + 1));
    c.fromBufferAttribute(fPos, fIdx.getX(i + 2));
    faceN.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
    if (faceN.length() < 1e-8) continue; // Degenerate tapered tip/base triangles where ribbon width == 0
    assert.ok(faceN.y > 0, `palm LOD1 frond tri ${i / 3} faces downward (ny=${faceN.y})`);
    upward++;
  }
  assert.equal(upward, 36, 'all 36 non-degenerate palm LOD1 frond tris must face upward');
  trunkGeo.dispose();
  frondsGeo.dispose();
});

test('perf_s4_walkthrough schedule and strict DVFS protocol drift gates behave deterministically', () => {
  assert.deepEqual(buildInterleavedSchedule(1), ['A', 'B', 'B', 'A']);
  assert.deepEqual(buildInterleavedSchedule(2), ['A', 'B', 'B', 'A', 'A', 'B', 'B', 'A']);
  assert.deepEqual(buildInterleavedSchedule(0), []);

  const okRuns = [
    { gpuSceneP50: 10.0, gpuGradeP50: 2.0, gpuTotalP50: 14.0 },
    { gpuSceneP50: 10.2, gpuGradeP50: 2.04, gpuTotalP50: 14.2 },
  ];
  const ok = summarizeMultiRun(okRuns, 3.0);
  assert.equal(ok.protocolValid, true);
  assert.equal(ok.dvfsDriftWarning, false);
  assert.ok(ok.gradeDriftPct <= 3.0);

  const driftedRuns = [
    { gpuSceneP50: 10.0, gpuGradeP50: 2.0, gpuTotalP50: 14.0 },
    { gpuSceneP50: 10.8, gpuGradeP50: 2.2, gpuTotalP50: 15.0 },
  ];
  const bad = summarizeMultiRun(driftedRuns, 3.0);
  assert.equal(bad.protocolValid, false);
  assert.equal(bad.dvfsDriftWarning, true);
  assert.ok(bad.gradeDriftPct > 3.0);

  const ab = summarizeInterleavedAB(
    [
      { summary: { gpuSceneP50: 10.0, gpuGradeP50: 2.0, gpuTotalP50: 14.0 } },
      { summary: { gpuSceneP50: 10.0, gpuGradeP50: 2.0, gpuTotalP50: 14.0 } },
    ],
    [
      { summary: { gpuSceneP50: 8.0, gpuGradeP50: 2.02, gpuTotalP50: 12.0 } },
      { summary: { gpuSceneP50: 8.0, gpuGradeP50: 2.02, gpuTotalP50: 12.0 } },
    ],
    buildInterleavedSchedule(1),
    { urlA: 'http://a', urlB: 'http://b' },
    3.0
  );
  assert.equal(ab.deltaSceneMs, -2.0);
  assert.equal(ab.deltaScenePct, -20.0);
  assert.equal(ab.gradeDriftPct, 1.0);
  assert.equal(ab.protocolValid, true);

  // Unrounded drift 3.04% rounds to 3.0% for display but MUST fail the strict > 3.0% gate.
  const borderline = summarizeMultiRun(
    [
      { gpuSceneP50: 10.0, gpuGradeP50: 2.0, gpuTotalP50: 14.0 },
      { gpuSceneP50: 10.0, gpuGradeP50: 2.0, gpuTotalP50: 14.0 },
      { gpuSceneP50: 10.1, gpuGradeP50: 2.0608, gpuTotalP50: 14.1 },
    ],
    3.0
  );
  assert.equal(borderline.gradeDriftPct, 3.0);
  assert.equal(borderline.dvfsDriftWarning, true);
  assert.equal(borderline.protocolValid, false);
  assert.match(String(borderline.protocolReason), /3\.04%/);

  // Missing grade samples keep protocolValid=false truthfully in JSON; allowDrift only skips throwing.
  const missingMulti = summarizeMultiRun(
    [
      { gpuSceneP50: 10.0, gpuGradeP50: null, gpuTotalP50: 14.0 },
      { gpuSceneP50: 10.1, gpuGradeP50: null, gpuTotalP50: 14.1 },
    ],
    3.0
  );
  assert.equal(missingMulti.protocolValid, false);
  assert.match(String(missingMulti.protocolReason), /missing gpuGradeP50 samples \(0\/2 finite\)/);
  assert.throws(
    () => assertProtocolValidity({ runs: 2, maxGradeDriftPct: 3.0, allowDrift: false }, missingMulti, null),
    /PROTOCOL INVALID.*missing gpuGradeP50/
  );
  assert.doesNotThrow(() =>
    assertProtocolValidity({ runs: 2, maxGradeDriftPct: 3.0, allowDrift: true }, missingMulti, null)
  );
  assert.equal(missingMulti.protocolValid, false);

  // Partial missing grade samples on N=3 must also invalidate multi-run protocols.
  const partialMissing = summarizeMultiRun(
    [
      { gpuSceneP50: 10.0, gpuGradeP50: 2.0, gpuTotalP50: 14.0 },
      { gpuSceneP50: 10.1, gpuGradeP50: 2.02, gpuTotalP50: 14.1 },
      { gpuSceneP50: 10.2, gpuGradeP50: null, gpuTotalP50: 14.2 },
    ],
    3.0
  );
  assert.equal(partialMissing.protocolValid, false);
  assert.match(String(partialMissing.protocolReason), /missing gpuGradeP50 samples \(2\/3 finite\)/);
  assert.throws(
    () => assertProtocolValidity({ runs: 3, maxGradeDriftPct: 3.0, allowDrift: false }, partialMissing, null),
    /PROTOCOL INVALID.*missing gpuGradeP50/
  );
  assert.doesNotThrow(() =>
    assertProtocolValidity({ runs: 3, maxGradeDriftPct: 3.0, allowDrift: true }, partialMissing, null)
  );
  assert.equal(partialMissing.protocolValid, false);

  const missingSingle = summarizeMultiRun([{ gpuSceneP50: 10.0, gpuGradeP50: null, gpuTotalP50: 14.0 }], 3.0);
  assert.equal(missingSingle.protocolValid, true);
});

test('CI Lock: S4 foliage shaders forbid binary vertex LOD popping and keep cluster swap >= 2500m', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const bannedTokens = [
    's4InstHash',
    '_instHash',
    '_fadeInCull',
    '_fadeOutCull',
    'mix(uFadeInRange',
    'mix(uFadeOutRange',
  ];
  for (const rel of [
    '../src/graphics/s4FoliageImpostor.js',
    '../src/graphics/s4FoliageMaterials.js',
    '../src/graphics/s4FoliageAssets.js',
  ]) {
    const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
    for (const banned of bannedTokens) {
      assert.ok(!src.includes(banned), `${rel} MUST NOT re-introduce binary vertex popping token: ${banned}`);
    }
    if (!rel.endsWith('s4FoliageAssets.js')) {
      assert.ok(
        src.includes('S4_SCREEN_IGN_GLSL') && src.includes('buildS4FadeFragmentGlsl'),
        `${rel} must retain continuous S4_SCREEN_IGN_GLSL / buildS4FadeFragmentGlsl cross-fade`
      );
    }
    if (rel.endsWith('s4FoliageMaterials.js')) {
      const fadeCalls = (src.match(/buildS4FadeFragmentGlsl\(/g) || []).length;
      assert.ok(
        fadeCalls >= 3,
        `${rel} must invoke buildS4FadeFragmentGlsl in all 3 material builders (got ${fadeCalls})`
      );
    }
  }
  assert.ok(S4_CANOPY_IMPOSTOR_SPEC.lod1FadeOut[0] >= 2500, 'canopy cluster swap must stay >= 2500m');
  assert.ok(S4_CANOPY_CLUSTER_SPEC.fadeInRange[0] >= 2500, 'cluster fadeInRange must stay >= 2500m');
});

function createMockWebGl2Renderer(clipmap) {
  const calls = [];
  let align = 4;
  let boundArr = { id: 'prev-bound-array' };
  let flipY = true;
  let premult = true;
  let csConv = 0x9244;
  const gl = {
    TEXTURE_2D_ARRAY: 0x8c1a,
    TEXTURE_BINDING_2D_ARRAY: 0x8c1d,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243,
    NONE: 0,
    RED: 0x1903,
    RG: 0x8227,
    HALF_FLOAT: 0x140b,
    UNSIGNED_BYTE: 0x1401,
    getParameter(p) {
      if (p === gl.UNPACK_ALIGNMENT) return align;
      if (p === gl.TEXTURE_BINDING_2D_ARRAY) return boundArr;
      if (p === gl.UNPACK_FLIP_Y_WEBGL) return flipY;
      if (p === gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) return premult;
      if (p === gl.UNPACK_COLORSPACE_CONVERSION_WEBGL) return csConv;
      return 0;
    },
    bindTexture(t, h) {
      if (t === gl.TEXTURE_2D_ARRAY) boundArr = h;
    },
    pixelStorei(p, v) {
      if (p === gl.UNPACK_ALIGNMENT) align = v;
      else if (p === gl.UNPACK_FLIP_Y_WEBGL) flipY = v;
      else if (p === gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) premult = v;
      else if (p === gl.UNPACK_COLORSPACE_CONVERSION_WEBGL) csConv = v;
    },
    texSubImage3D(target, level, xOff, yOff, zOff, w, h, d, fmt, type, data) {
      const ch = fmt === gl.RG ? 2 : 1;
      const bpc = type === gl.HALF_FLOAT ? 2 : 1;
      assert.equal(align, 1, 'UNPACK_ALIGNMENT must be 1 before texSubImage3D');
      assert.equal(flipY, false, 'UNPACK_FLIP_Y_WEBGL must be false before texSubImage3D');
      assert.equal(premult, false, 'UNPACK_PREMULTIPLY_ALPHA_WEBGL must be false before texSubImage3D');
      assert.equal(csConv, 0, 'UNPACK_COLORSPACE_CONVERSION_WEBGL must be NONE before texSubImage3D');
      assert.ok(w > 0 && h > 0 && d === 1, `invalid dims ${w}x${h}x${d}`);
      assert.ok(xOff >= 0 && yOff >= 0 && xOff + w <= clipmap.spec.ringSize && yOff + h <= clipmap.spec.ringSize);
      assert.equal(data.byteLength, w * h * ch * bpc, 'subImage payload byteLength mismatch');
      calls.push({ xOff, yOff, zOff, w, h, fmt, type, align, byteLength: data.byteLength });
    },
  };
  const props = new Map();
  props.set(clipmap.heightTex, { __webglTexture: { id: 'h' } });
  props.set(clipmap.normalTex, { __webglTexture: { id: 'n' } });
  props.set(clipmap.aoTex, { __webglTexture: { id: 'a' } });
  return {
    calls,
    getAlign: () => align,
    getState: () => ({ align, boundId: boundArr?.id ?? null, flipY, premult, csConv }),
    renderer: {
      getContext: () => gl,
      properties: { get: (t) => props.get(t) },
    },
  };
}

test('resolveS4ClipmapSpec and computeS4HeightTexelSpacingM enforce 1x-5x texel and VRAM budgets', () => {
  assert.ok(S4_CLIPMAP_BASE_TEXEL_M <= 3.0);
  assert.ok(
    S4_CLIPMAP_BLEND_START > 0.7 && S4_CLIPMAP_BLEND_START < S4_CLIPMAP_BLEND_END && S4_CLIPMAP_BLEND_END < 1.0
  );

  const s1 = resolveS4ClipmapSpec(DEFAULT_S4_TERRAIN_BOUNDS, 'HIGH');
  assert.equal(s1.enabled, false);
  assert.equal(s1.scale, 1);
  assert.equal(s1.ringCount, 1);
  assert.equal(s1.estimatedVramBytes, 0);

  const sp1 = computeS4HeightTexelSpacingM(DEFAULT_S4_TERRAIN_BOUNDS, 1024, undefined, s1);
  assert.equal(sp1.clipmapEnabled, false);
  assert.equal(sp1.effectiveTexelX, sp1.heightTexelX);
  assert.equal(sp1.effectiveTexelZ, sp1.heightTexelZ);

  const b3 = { halfX: 4200, halfZ: 3600, sizeX: 8400, sizeZ: 7200 };
  const s3d = resolveS4ClipmapSpec(b3, 'HIGH');
  assert.equal(s3d.enabled, true);
  assert.equal(s3d.ringSize, 1024);
  assert.ok(s3d.l0TexelM <= 3.0);

  const b5 = { halfX: 7000, halfZ: 6000, sizeX: 14000, sizeZ: 12000 };
  const s5d = resolveS4ClipmapSpec(b5, 'ULTRA');
  assert.equal(s5d.enabled, true);
  assert.equal(s5d.ringSize, 1024);
  assert.equal(s5d.ringCount, 3);
  assert.equal(s5d.frustumBiasRatio, 0);
  assert.equal(s5d.estimatedVramBytes, 13 * 1024 * 1024);
  assert.ok(s5d.l0TexelM <= 3.0);
  assert.equal(s5d.l1TexelM, s5d.l0TexelM * 2);

  const s5mPreset = resolveS4ClipmapSpec(b5, 'MOBILE');
  const s5mProfile = resolveS4ClipmapSpec(b5, 'HIGH', { id: 'TBDR_MOBILE' });
  for (const sm of [s5mPreset, s5mProfile]) {
    assert.equal(sm.enabled, true);
    assert.equal(sm.ringSize, 512);
    assert.equal(sm.frustumBiasRatio, 0.35);
    assert.equal(sm.estimatedVramBytes, 3.25 * 1024 * 1024);
    assert.ok(sm.l0TexelM <= 3.0);
  }

  const sp5 = computeS4HeightTexelSpacingM(b5, 1024, undefined, s5d);
  assert.equal(sp5.clipmapEnabled, true);
  assert.equal(sp5.effectiveTexelX, s5d.l0TexelM);
  assert.equal(sp5.effectiveTexelZ, s5d.l0TexelM);
  assert.ok(sp5.heightTexelX > 10.0);
});

test('evalS4MicroDetailHeight and createS4ClipmapHeightSampler guarantee 0 ULP determinism and 1x parity', () => {
  const { grid, size } = makeSyntheticGrid(33);
  const baseSampler = createHeightSampler(grid, size, DEFAULT_S4_TERRAIN_BOUNDS);
  const c1Sampler = createS4ClipmapHeightSampler(grid, size, DEFAULT_S4_TERRAIN_BOUNDS);

  for (const [x, z] of [
    [0, 0],
    [-420, 310],
    [777, -612],
    [1390, 1190],
    [2000, 0],
  ]) {
    assert.deepEqual(c1Sampler.sampleHeight(x, z), baseSampler(x, z));
  }

  // Shoreline stays exact (0.0 m <= 1.2 m)
  assert.equal(evalS4MicroDetailHeight(123.4, -567.8, -5.0, 8.5, S4_CLIPMAP_BASE_TEXEL_M), 0);
  assert.equal(evalS4MicroDetailHeight(123.4, -567.8, 1.2, 8.5, S4_CLIPMAP_BASE_TEXEL_M), 0);
  assert.equal(evalS4MicroDetailHeight(123.4, -567.8, 150.0, 0, S4_CLIPMAP_BASE_TEXEL_M), 0);

  // Determinism + Nyquist attenuation (coarse nyquist removes high-frequency octaves cleanly)
  const dA = evalS4MicroDetailHeight(512.25, -248.75, 180.0, 8.5, S4_CLIPMAP_BASE_TEXEL_M);
  const dB = evalS4MicroDetailHeight(512.25, -248.75, 180.0, 8.5, S4_CLIPMAP_BASE_TEXEL_M);
  assert.equal(Object.is(dA, dB), true);
  assert.equal(evalS4MicroDetailHeight(512.25, -248.75, 180.0, 8.5, 40.0), 0);

  const b5 = { halfX: 7000, halfZ: 6000, sizeX: 14000, sizeZ: 12000 };
  const c5Sampler = createS4ClipmapHeightSampler(grid, 33, b5);
  const out = { y: 0, nx: 0, ny: 0, nz: 0 };
  const res = c5Sampler.evalHeightAndNormal(800, -400, S4_CLIPMAP_BASE_TEXEL_M, out);
  assert.equal(res, out);
  const nLen = Math.hypot(out.nx, out.ny, out.nz);
  assert.ok(Math.abs(nLen - 1) < 1e-4, `unit normal expected, got ${nLen}`);
  assert.ok(out.ny > 0);
  const s = c5Sampler.sampleHeight(800, -400);
  assert.ok(s !== null && Object.is(s.y, out.y) && Object.is(s.ny, out.ny));

  // Disabled 1x clipmap allocates zero textures
  const cm1 = createS4TerrainClipmap({ heightGrid: grid, gridSize: 33, bounds: DEFAULT_S4_TERRAIN_BOUNDS });
  assert.equal(cm1.heightTex, null);
  assert.equal(cm1.normalTex, null);
  assert.equal(cm1.aoTex, null);
  cm1.update(10, 20);
  assert.equal(cm1.uniforms.uClipEnabled.value, 0);
  cm1.dispose();
});

test('createS4TerrainClipmap toroidal L-strips match fresh refill bit-for-bit and respect upload budgets', () => {
  const b5 = { halfX: 7000, halfZ: 6000, sizeX: 14000, sizeZ: 12000 };
  const { grid, size } = makeSyntheticGrid(33);
  const maskSize = 32;
  const mask = new Uint8Array(maskSize * maskSize * 4);
  for (let i = 0; i < maskSize * maskSize; i++) mask[i * 4 + 3] = 220;
  const aoEntries = [
    { x: 0, z: 0, r: 18 },
    { x: 64, z: -48, r: 24 },
  ];

  // Mobile 512 keeps Node parity test fast while validating real production ring sizes & AO
  const cm = createS4TerrainClipmap({
    heightGrid: grid,
    gridSize: size,
    maskData: mask,
    maskWidth: maskSize,
    maskHeight: maskSize,
    aoEntries,
    bounds: b5,
    preset: 'MOBILE',
  });
  const step = cm.spec.l0TexelM;
  const N = cm.spec.ringSize;
  const mock = createMockWebGl2Renderer(cm);

  // Initial fill at (0, 0)
  cm.update(0, 0, mock.renderer);
  assert.equal(cm.getStats().fullRefills, 2);
  assert.equal(mock.getAlign(), 4, 'UNPACK_ALIGNMENT must be restored');

  // Verify Contact AO stamped darker bytes near (0, 0) in Ring 0
  const aoBuf = cm._debugCpuBuffers.aoData;
  assert.ok(aoBuf[0] < 220, `expected Contact AO darkening at (0,0), got ${aoBuf[0]}`);

  // 1-texel diagonal shift (-1,-1): Ring 0 shifts (-1,-1), Ring 1 stays snapped at (0,0) (Math.round(-0.5) === 0)
  mock.calls.length = 0;
  cm.update(-step, -step, mock.renderer);
  const dStats = cm.getStats();
  assert.equal(dStats.partialUpdates, 1);
  assert.ok(
    dStats.lastUploadBytes > 0 && dStats.lastUploadBytes <= 16384,
    `lastUploadBytes=${dStats.lastUploadBytes}`
  );
  assert.ok(mock.calls.length >= 4);
  assert.deepEqual(mock.getState(), {
    align: 4,
    boundId: 'prev-bound-array',
    flipY: true,
    premult: true,
    csConv: 0x9244,
  });

  // Small signed shift (+3, -2)
  cm.update(3 * step, -2 * step, mock.renderer);
  // Wrap cleanly past +N+7 using incremental steps (< stripCap = 64)
  for (let tx = 60; tx <= N + 7; tx += 60) {
    cm.update(tx * step, -2 * step, mock.renderer);
  }
  const finalX = (N + 7) * step;
  const finalZ = -2 * step;
  cm.update(finalX, finalZ, mock.renderer);
  assert.equal(cm.getStats().fullRefills, 2, 'wrap past +N+7 must stay incremental');

  const refWrap = createS4TerrainClipmap({
    heightGrid: grid,
    gridSize: size,
    maskData: mask,
    maskWidth: maskSize,
    maskHeight: maskSize,
    aoEntries,
    bounds: b5,
    preset: 'MOBILE',
  });
  refWrap.update(finalX, finalZ);
  assert.deepEqual(cm._debugCpuBuffers.heightData, refWrap._debugCpuBuffers.heightData);
  assert.deepEqual(cm._debugCpuBuffers.normalData, refWrap._debugCpuBuffers.normalData);
  assert.deepEqual(cm._debugCpuBuffers.aoData, refWrap._debugCpuBuffers.aoData);
  refWrap.dispose();

  // Teleport +5000 triggers full refill and matches fresh instance bit-for-bit
  cm.update(finalX + 5000, finalZ, mock.renderer);
  assert.ok(cm.getStats().fullRefills > 2, 'teleport +5000 must trigger full refill');
  const refTp = createS4TerrainClipmap({
    heightGrid: grid,
    gridSize: size,
    maskData: mask,
    maskWidth: maskSize,
    maskHeight: maskSize,
    aoEntries,
    bounds: b5,
    preset: 'MOBILE',
  });
  refTp.update(finalX + 5000, finalZ);
  assert.deepEqual(cm._debugCpuBuffers.heightData, refTp._debugCpuBuffers.heightData);
  assert.deepEqual(cm._debugCpuBuffers.normalData, refTp._debugCpuBuffers.normalData);
  assert.deepEqual(cm._debugCpuBuffers.aoData, refTp._debugCpuBuffers.aoData);
  refTp.dispose();

  // VRAM parity via estimateTextureBytes
  const estBytes =
    estimateTextureBytes(cm.heightTex) + estimateTextureBytes(cm.normalTex) + estimateTextureBytes(cm.aoTex);
  assert.equal(estBytes, cm.spec.estimatedVramBytes);
  assert.equal(estBytes, 3.25 * 1024 * 1024);

  // Desktop 1024x1024 spec & VRAM parity check without slow full wrap loop
  const cmD = createS4TerrainClipmap({ heightGrid: grid, gridSize: size, bounds: b5, preset: 'HIGH' });
  const estDesktop =
    estimateTextureBytes(cmD.heightTex) + estimateTextureBytes(cmD.normalTex) + estimateTextureBytes(cmD.aoTex);
  assert.equal(estDesktop, 13 * 1024 * 1024);
  assert.equal(estDesktop, cmD.spec.estimatedVramBytes);
  cmD.dispose();

  cm.dispose();
});

test('resolveS4IslandScale, buildS4IslandMeta, and buildS4IslandDemoLevel handle 1x and 5x validly', () => {
  assert.equal(resolveS4IslandScale(undefined), 1);
  assert.equal(resolveS4IslandScale('bad'), 1);
  assert.equal(resolveS4IslandScale('0.2'), 1);
  assert.equal(resolveS4IslandScale('3.5'), 3.5);
  assert.equal(resolveS4IslandScale('99'), 5);

  assert.equal(buildS4IslandMeta(1), S4_ISLAND_META);
  const m5 = buildS4IslandMeta(5);
  assert.equal(m5.scale, 5);
  assert.equal(m5.shorelineLocalZ, Math.round(698 * 5));
  assert.equal(m5.beachBackLocalZ, Math.round(525 * 5));
  assert.deepEqual(m5.anchorWorld, [0, 0, -(1900 + m5.shorelineLocalZ)]);
  assert.deepEqual(m5.uvBounds, { minX: -7000, maxX: 7000, minZ: -6000, maxZ: 6000 });

  const lvl1 = buildS4IslandDemoLevel(1);
  assert.equal(lvl1.s4IslandMeta, S4_ISLAND_META);
  assert.equal(validateLevelDefinition(lvl1).ok, true);

  const lvl5 = buildS4IslandDemoLevel(5);
  assert.equal(validateLevelDefinition(lvl5).ok, true);
  assert.deepEqual(lvl5.s4IslandMeta, m5);
  assert.equal(lvl5.corridorSpline.points.length, 7);
  assert.deepEqual(
    lvl5.corridorSpline.points.map((p) => p.co[1]),
    [0, 0, 0, 6, 36, 158, 238]
  );
  assert.ok(lvl5.bossArena.anchorS > lvl1.bossArena.anchorS);
});

test('compactLayerToInstancedMesh stops cleanly at InstancedMesh capacity', () => {
  const items = [];
  for (let i = 0; i < 40; i++) {
    items.push({ x: i * 10 - 200, y: 2, z: 0, sx: 1, sy: 1, sz: 1, ry: 0, col: [1, 1, 1] });
  }
  const writer = (it, matDst, mOff, colDst, cOff) => {
    matDst[mOff] = 1;
    matDst[mOff + 5] = 1;
    matDst[mOff + 10] = 1;
    matDst[mOff + 12] = it.x;
    matDst[mOff + 13] = it.y;
    matDst[mOff + 14] = it.z;
    matDst[mOff + 15] = 1;
    colDst[cOff] = 1;
    colDst[cOff + 1] = 1;
    colDst[cOff + 2] = 1;
  };
  const layer = buildFoliageSpatialLayer(items, writer, 4, 2, false, DEFAULT_S4_TERRAIN_BOUNDS);
  const visIdx = new Int32Array(layer.cellTotal);
  const visDMin = new Float32Array(layer.cellTotal);
  const visDMax = new Float32Array(layer.cellTotal);
  const allVisible = { intersectsBox: () => true };
  const sel = selectFoliageCells(layer, 0, 2, 0, allVisible, visIdx, visDMin, visDMax);
  const smallGeo = new THREE.BoxGeometry(1, 1, 1);
  const smallMat = new THREE.MeshBasicMaterial();
  const smallInst = new THREE.InstancedMesh(smallGeo, smallMat, 7);
  const state = createLayerBitmask(layer.maskWords);
  const res = compactLayerToInstancedMesh(
    layer,
    visIdx,
    visDMin,
    visDMax,
    sel.visibleCells,
    0,
    10000,
    [smallInst],
    state
  );
  assert.equal(res.activeCount, 7);
  assert.equal(smallInst.count, 7);
  assert.equal(res.uploaded, true);
  smallGeo.dispose();
  smallMat.dispose();
});

test('s4IslandStage GLSL enforces GLSL 300 es clipmap safety and preserves 1x v12 program key', () => {
  const src = fs.readFileSync(new URL('../src/graphics/s4IslandStage.js', import.meta.url), 'utf8');
  assert.match(src, /uniform highp sampler2DArray uClipHeight;/);
  assert.match(src, /uniform highp sampler2DArray uClipNormal;/);
  assert.match(src, /uniform highp sampler2DArray uClipAo;/);
  assert.match(src, /smoothstep\(0\.85, 0\.98, d0\)/);
  assert.match(src, /smoothstep\(0\.85, 0\.98, d1\)/);
  assert.match(src, /'s4-reunion-island-v12-lambert'/);
  assert.match(src, /'s4-reunion-island-v13-clipmap'/);
  assert.match(src, /#define S4_USE_CLIPMAP 1\\n/);
  assert.doesNotMatch(src, /texture2D\(\s*uClip/);
  assert.doesNotMatch(src, /uniform float uClipEnabled;/);
});

function sampleClipmapGlslBilinear(heightData, N, invSpan, wx, wz) {
  const halfToFloat = THREE.DataUtils.fromHalfFloat;
  const u = wx * invSpan + 0.5 / N;
  const v = wz * invSpan + 0.5 / N;
  const fu = (u - Math.floor(u)) * N - 0.5;
  const fv = (v - Math.floor(v)) * N - 0.5;
  const i0 = ((Math.floor(fu) % N) + N) % N;
  const j0 = ((Math.floor(fv) % N) + N) % N;
  const i1 = (i0 + 1) % N;
  const j1 = (j0 + 1) % N;
  const tx = fu - Math.floor(fu);
  const tz = fv - Math.floor(fv);
  const h00 = halfToFloat(heightData[j0 * N + i0]);
  const h10 = halfToFloat(heightData[j0 * N + i1]);
  const h01 = halfToFloat(heightData[j1 * N + i0]);
  const h11 = halfToFloat(heightData[j1 * N + i1]);
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}

function measureToroidalErrorsAtCamera(cm, cx, cz) {
  cm.update(cx, cz);
  const N = cm.spec.ringSize;
  const invSpan = 1 / cm.spec.l0SpanM;
  const texel = cm.spec.l0TexelM;
  const h = cm._debugCpuBuffers.heightData;
  const r0 = cm.uniforms.uClipRing0.value;
  const half = r0.z * 0.5;
  const midX = r0.x + half;
  const midZ = r0.y + half;
  const scratch = { y: 0, nx: 0, ny: 1, nz: 0 };
  let maxQuantCenterErr = 0;
  let maxRawCenterErr = 0;
  let maxSubTexelErr = 0;
  for (let kz = -6; kz <= 6; kz++) {
    for (let kx = -6; kx <= 6; kx++) {
      const wx = midX + (kx / 6) * half * 0.94;
      const wz = midZ + (kz / 6) * half * 0.94;
      cm.sampler.evalHeightAndNormal(wx, wz, texel, scratch);
      const err = Math.abs(sampleClipmapGlslBilinear(h, N, invSpan, wx, wz) - scratch.y);
      maxSubTexelErr = Math.max(maxSubTexelErr, err);
      const snapX = Math.round(wx / texel) * texel;
      const snapZ = Math.round(wz / texel) * texel;
      cm.sampler.evalHeightAndNormal(snapX, snapZ, texel, scratch);
      const gpuCenter = sampleClipmapGlslBilinear(h, N, invSpan, snapX, snapZ);
      const quantY = THREE.DataUtils.fromHalfFloat(THREE.DataUtils.toHalfFloat(scratch.y));
      maxQuantCenterErr = Math.max(maxQuantCenterErr, Math.abs(gpuCenter - quantY));
      maxRawCenterErr = Math.max(maxRawCenterErr, Math.abs(gpuCenter - scratch.y));
    }
  }
  return { maxQuantCenterErr, maxRawCenterErr, maxSubTexelErr };
}

test('toroidal Convention (A) CPU placement matches GLSL bilinear half-texel lookup & flags silent fallback', () => {
  // M3: Safety bound BLEND_END < 1 - 2/N for both Mobile (512) and Desktop (1024)
  for (const ringSize of [512, 1024]) {
    assert.ok(S4_CLIPMAP_BLEND_END < 1 - 2 / ringSize, `BLEND_END unsafe for ringSize=${ringSize}`);
  }
  const b5 = { halfX: 7000, halfZ: 6000, sizeX: 14000, sizeZ: 12000 };
  const size = 64;
  const grid = new Float32Array(size * size);
  for (let iz = 0; iz < size; iz++) {
    for (let ix = 0; ix < size; ix++) {
      const fx = (ix / (size - 1)) * 2 - 1;
      const fz = (iz / (size - 1)) * 2 - 1;
      grid[iz * size + ix] = Math.max(-10, 140 * Math.exp(-(fx * fx + fz * fz) * 2.5));
    }
  }
  const cm = createS4TerrainClipmap({ heightGrid: grid, gridSize: size, bounds: b5, preset: 'MOBILE' });
  let maxQuantCenterErr = 0;
  let maxRawCenterErr = 0;
  let maxSubTexelErr = 0;
  for (const [cx, cz] of [
    [0, 0],
    [1340, -890],
    [-2120, 1750],
  ]) {
    const res = measureToroidalErrorsAtCamera(cm, cx, cz);
    maxQuantCenterErr = Math.max(maxQuantCenterErr, res.maxQuantCenterErr);
    maxRawCenterErr = Math.max(maxRawCenterErr, res.maxRawCenterErr);
    maxSubTexelErr = Math.max(maxSubTexelErr, res.maxSubTexelErr);
  }
  assert.ok(
    maxQuantCenterErr < 1e-4,
    `Toroidal Convention (A) quantized texel-center maxErr=${maxQuantCenterErr.toFixed(6)}m exceeded 1e-4`
  );
  assert.ok(
    maxRawCenterErr <= 0.125,
    `Toroidal R16F truncation texel-center maxErr=${maxRawCenterErr.toFixed(4)}m exceeded 1 ULP (0.125m)`
  );
  assert.ok(maxSubTexelErr < 0.75, `Toroidal sub-texel ridge maxErr=${maxSubTexelErr.toFixed(4)}m exceeded 0.75m`);

  // M2: Verify eager initTexture runs once on first update with renderer, and silent fallback counter increments
  // when renderer lacks __webglTexture on incremental updates.
  const initTextures = [];
  const brokenRenderer = {
    initTexture: (tex) => initTextures.push(tex),
    getContext: () => ({}),
    properties: { get: () => ({}) },
  };
  const origWarn = console.warn;
  let warnCount = 0;
  console.warn = () => {
    warnCount++;
  };
  try {
    cm.update(-2120 + cm.spec.l0TexelM * 2, 1750, brokenRenderer);
    cm.update(-2120 + cm.spec.l0TexelM * 4, 1750, brokenRenderer);
  } finally {
    console.warn = origWarn;
  }
  assert.equal(initTextures.length, 3, 'must eagerly initTexture all 3 DataArrayTextures once');
  assert.ok(cm.getStats().needsUpdateFullUploads >= 2, 'must count fallback full uploads');
  assert.equal(warnCount, 1, 'must warn once on texSubImage3D handle fallback');
  cm.dispose();
});
