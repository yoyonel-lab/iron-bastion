import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  buildCanopyClusterGeo,
  buildCirqueCanopyGeo,
  buildCoastalBushGeo,
  buildPalmGeometries,
  buildS4FoliageSystem,
} from '../src/graphics/s4FoliageAssets.js';
import { S4_CANOPY_CLUSTER_CELL_M, buildCanopyClusters } from '../src/graphics/s4FoliageCluster.js';
import {
  S4_BUSH_IMPOSTOR_SPEC,
  S4_CANOPY_CLUSTER_SPEC,
  S4_CANOPY_IMPOSTOR_SPEC,
  S4_PALM_IMPOSTOR_SPEC,
  buildFoliageImpostorGeo,
  buildFoliageImpostorMaterial,
} from '../src/graphics/s4FoliageImpostor.js';
import { S4_SILHOUETTE_LAYER, createS4SilhouetteOverlay } from '../src/graphics/s4SilhouetteDebug.js';
import {
  FOLIAGE_QT_CELLS,
  FOLIAGE_QT_NODES,
  buildFoliageSpatialLayer,
  compactLayerToInstancedMesh,
  createLayerBitmask,
  selectFoliageCells,
} from '../src/graphics/s4FoliageQuadtree.js';
import {
  S4_TERRAIN_HALF_X,
  S4_TERRAIN_HALF_Z,
  S4_TERRAIN_SIZE_X,
  S4_TERRAIN_SIZE_Z,
  CDLOD_MAX_DEPTH,
  CDLOD_MAX_INSTANCES,
  CDLOD_MORPH_START_RATIO,
  CDLOD_LOD_RANGES,
  CDLOD_PATCH_GRID,
  CDLOD_PATCH_TRIS,
  decodeS4HeightBytes,
  createHeightSampler,
  buildQuadtreeFromHeightGrid,
  createQuadtreeStats,
  selectQuadtreeNodes,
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
  assert.equal(mat.customProgramCacheKey(), 's4-foliage-impostor-v2-canopy-v1-650--1');
  const canopyCut = buildFoliageImpostorGeo(S4_CANOPY_IMPOSTOR_SPEC.cutout);
  const palmCut = buildFoliageImpostorGeo(S4_PALM_IMPOSTOR_SPEC.cutout);
  const bushCut = buildFoliageImpostorGeo(S4_BUSH_IMPOSTOR_SPEC.cutout);
  assert.equal(canopyCut.index.count / 3, 6, 'canopy octagon cutout is 6 tris');
  assert.equal(palmCut.index.count / 3, 8, 'palm T-cutout is 8 tris (2 trunk + 6 crown)');
  assert.equal(bushCut.index.count / 3, 6, 'bush octagon cutout is 6 tris');
  canopyCut.dispose();
  palmCut.dispose();
  bushCut.dispose();
  assert.equal(palmMat.customProgramCacheKey(), 's4-foliage-impostor-v2-palm-v1-360--1');
  assert.equal(bushMat.customProgramCacheKey(), 's4-foliage-impostor-v2-bush-v1-200-1350');

  const mockShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <project_vertex>\n#include <worldpos_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <normal_fragment_maps>\n#include <lights_fragment_end>\n#include <fog_fragment>',
  };
  mat.onBeforeCompile(mockShader, /** @type {any} */ (null));
  assert.ok(mockShader.uniforms.uImpostorNormal.value === normalTex);
  assert.ok(mockShader.vertexShader.includes('uCamLocalPos'));
  assert.ok(mockShader.vertexShader.includes('vec2 _cs = normalize('));
  assert.ok(mockShader.fragmentShader.includes('uImpGeom.w'));
  assert.ok(mockShader.fragmentShader.includes('vBbRightView'));
  assert.equal(S4_CANOPY_IMPOSTOR_SPEC.fadeRange[0], 650);
  assert.deepEqual(S4_CANOPY_IMPOSTOR_SPEC.lod1FadeOut, [1520, 1750]);
  assert.deepEqual(S4_CANOPY_IMPOSTOR_SPEC.lod1StreamRange, [630, 1780]);
  assert.ok(S4_CANOPY_IMPOSTOR_SPEC.lod1StreamRange[1] > S4_CANOPY_IMPOSTOR_SPEC.lod0MaxStreamDist);
  assert.deepEqual(S4_CANOPY_CLUSTER_SPEC.fadeInRange, S4_CANOPY_IMPOSTOR_SPEC.lod1FadeOut);
  assert.deepEqual(S4_CANOPY_CLUSTER_SPEC.streamRange, [1490, 5600]);
  assert.equal(S4_CANOPY_CLUSTER_SPEC.centerY, 0.3);
  assert.equal(S4_CANOPY_CLUSTER_SPEC.orthoRadius, 1.28);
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
    cacheTag: 'canopy-cluster-v1',
  });
  assert.equal(clusterMat.customProgramCacheKey(), 's4-foliage-impostor-v2-canopy-cluster-v1-1520--1');
  clusterMat.dispose();
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.albedoTint, [1, 1, 1]);
  assert.equal(S4_PALM_IMPOSTOR_SPEC.centerY, 0.61);
  assert.equal(S4_PALM_IMPOSTOR_SPEC.orthoRadius, 0.78);
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.lod0FadeOut, S4_PALM_IMPOSTOR_SPEC.lod1FadeIn);
  assert.deepEqual(S4_PALM_IMPOSTOR_SPEC.lod1FadeOut, S4_PALM_IMPOSTOR_SPEC.lod2FadeIn);
  assert.deepEqual(S4_BUSH_IMPOSTOR_SPEC.albedoTint, [0.32, 0.48, 0.22]);
  assert.equal(S4_BUSH_IMPOSTOR_SPEC.centerY, 0.54);
  assert.equal(S4_BUSH_IMPOSTOR_SPEC.orthoRadius, 1.32);
  assert.deepEqual(S4_BUSH_IMPOSTOR_SPEC.lod0FadeOut, S4_BUSH_IMPOSTOR_SPEC.lod1FadeIn);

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
  assert.ok(baseOpts.contactAoCollector.length > 0, 'contact AO entries collected');

  // Exercise onBeforeCompile + customProgramCacheKey on bark & foliage materials
  const mockShaderFor = () => ({
    uniforms: {},
    vertexShader:
      '#include <common>\n#include <begin_vertex>\n#include <project_vertex>\n#include <worldpos_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <normal_fragment_maps>\n#include <lights_fragment_end>\n#include <fog_fragment>',
  });
  for (const name of ['S4_Palms_Trunk_LOD0', 'S4_Palms_Fronds_LOD0', 'S4_Coastal_Bushes_3D']) {
    const mesh = sys.group.getObjectByName(name);
    assert.ok(mesh && mesh.material, `missing mesh ${name}`);
    const key = mesh.material.customProgramCacheKey();
    assert.ok(typeof key === 'string' && key.length > 0);
    const shader = mockShaderFor();
    mesh.material.onBeforeCompile(shader, /** @type {any} */ (null));
    assert.ok(shader.uniforms.uTime && shader.uniforms.uS4FogColor);
    assert.ok(shader.vertexShader.includes('aWindWeight'));
    assert.ok(shader.fragmentShader.includes('_ign'));
  }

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
