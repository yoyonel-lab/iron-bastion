import * as THREE from 'three';
import { clipTrianglesByPlaneY, fitMultiObbFromTriangles, fitObbFromPoints } from '../core/obbFitter.js';
import { CORRIDOR_MAX_REACH_Y } from '../physics/geometry.js';
import { createOffshoreOilRig } from './scenery.js';
import { createCanyonBridge, createDesertButte, createRiverBoulder } from './canyonScenery.js';
import {
  createJungleArch,
  createRiverRaft,
  createFloodedSnags,
  createJungleIslet,
  createRiversideCarbet,
  createWaterfallPlateau,
} from './jungleScenery.js';

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _mRel = new THREE.Matrix4();

const CORRIDOR_MAX_Y = CORRIDOR_MAX_REACH_Y;

function round2(v) {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function isNonSolidSceneryMesh(obj) {
  if (!obj.isMesh || !obj.geometry?.attributes?.position) return true;
  if (obj.material?.blending === THREE.AdditiveBlending) return true;
  const matName = String(obj.material?.name || '').toLowerCase();
  if (
    matName.includes('foam') ||
    matName.includes('flare') ||
    matName.includes('strobe') ||
    matName.includes('mist') ||
    matName.includes('water') ||
    matName.includes('lantern')
  ) {
    return true;
  }
  // Oilrig smoke puffs sit above y = 26 with unnamed MeshBasicMaterial/StandardMaterial
  if (!obj.material?.name && obj.position && obj.position.y > 25) return true;
  return false;
}

function collectSolidTriangles(root, filterFn = null) {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const tris = [];
  root.traverse((obj) => {
    if (isNonSolidSceneryMesh(obj)) return;
    if (filterFn && !filterFn(obj)) return;
    const pos = obj.geometry.attributes.position;
    const idx = obj.geometry.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    _mRel.copy(invRoot).multiply(obj.matrixWorld);
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      _vA.fromBufferAttribute(pos, i0).applyMatrix4(_mRel);
      _vB.fromBufferAttribute(pos, i1).applyMatrix4(_mRel);
      _vC.fromBufferAttribute(pos, i2).applyMatrix4(_mRel);
      tris.push([
        [_vA.x, _vA.y, _vA.z],
        [_vB.x, _vB.y, _vB.z],
        [_vC.x, _vC.y, _vC.z],
      ]);
    }
  });
  return tris;
}

function flattenTris(tris) {
  const pts = new Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    pts[i * 3] = tris[i][0];
    pts[i * 3 + 1] = tris[i][1];
    pts[i * 3 + 2] = tris[i][2];
  }
  return pts;
}

function filterTris(tris, pred) {
  const out = [];
  for (let i = 0; i < tris.length; i++) {
    const tri = tris[i];
    const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
    const cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
    const cz = (tri[0][2] + tri[1][2] + tri[2][2]) / 3;
    if (pred(cx, cy, cz)) out.push(tri);
  }
  return out;
}

function toBox(obb, dmg, obsClass) {
  return Object.freeze({
    cx: round2(obb.cx),
    cy: round2(obb.cy),
    cz: round2(obb.cz),
    hx: round2(obb.hx),
    hy: round2(obb.hy),
    hz: round2(obb.hz),
    dmg,
    obsClass,
  });
}

function fitOneBox(tris, dmg, obsClass, minHalf = 0.25) {
  if (!tris || tris.length === 0) return null;
  const o = fitObbFromPoints(flattenTris(tris), { fitYaw: false, fitRoll: false, minHalf });
  return toBox(o, dmg, obsClass);
}

function fitOilRig(mesh) {
  const tris = collectSolidTriangles(mesh);
  const deckY = mesh.userData?.deckY || 12.5;
  const boxes = [];
  // Index 0: Main horizontal deck slab (deckY .. deckY + 2.8, scaled 1.32x -> top ~20.06u)
  const deckTris = filterTris(tris, (_x, y) => y >= deckY - 0.1 && y <= deckY + 2.8);
  const deckBox = fitOneBox(deckTris, 16, 'heavy_structure', 0.8);
  if (deckBox) boxes.push(deckBox);

  // Indices 1..4: 4 cylindrical portal legs at (±legSpanX, ±legSpanZ), clipped to [0, deckY] via Sutherland-Hodgman
  // (1-segment leg cylinders only have vertices at y=-0.5 and y=12.7) and restricted to each leg's Z quadrant
  // so diagonal cross-braces spanning between front/back legs never inflate hz.
  const legZMin = (mesh.userData?.legSpanZ || 7.5) * 0.5;
  const [belowDeck] = clipTrianglesByPlaneY(tris, deckY - 0.05);
  const [, legClip] = clipTrianglesByPlaneY(belowDeck, 0.0);
  const [legBaseClip, legShaftClip] = clipTrianglesByPlaneY(legClip, 2.4);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const inQuad = (tri) => tri.every((v) => v[0] * sx > 4.0 && v[2] * sz > legZMin);
      const baseBox = fitOneBox(legBaseClip.filter(inQuad), 18, 'heavy_structure', 0.5);
      const shaftBox = fitOneBox(legShaftClip.filter(inQuad), 18, 'heavy_structure', 0.5);
      if (baseBox) boxes.push(baseBox);
      if (shaftBox) boxes.push(shaftBox);
    }
  }
  return boxes;
}

function pushPortalPiers(boxes, belowDeck, deckY, cls) {
  const bands = cls === 'rock_terrain' ? clipTrianglesByPlaneY(belowDeck, deckY * 0.52) : [belowDeck];
  const minHalf = cls === 'rock_terrain' ? 0.8 : 1.0;
  for (const band of bands) {
    const pL = fitOneBox(
      filterTris(band, (x) => x < -4),
      18,
      cls,
      minHalf
    );
    const pR = fitOneBox(
      filterTris(band, (x) => x > 4),
      18,
      cls,
      minHalf
    );
    if (pL) boxes.push(pL);
    if (pR) boxes.push(pR);
  }
}

function fitPortalBridge(mesh, cls) {
  const tris = collectSolidTriangles(mesh);
  const deckY = mesh.userData?.deckY || 14.5;
  const boxes = [];

  // Index 0: Overhead span / deck (clamped to playable corridor width |x| <= 26, strictly deck slab height)
  const deckMaxY = cls === 'rock_terrain' ? deckY + 2.4 : deckY + 1.65;
  const deckTris = filterTris(tris, (x, y) => Math.abs(x) <= 26.5 && y >= deckY - 0.15 && y <= deckMaxY);
  const deckBox = fitOneBox(deckTris, 16, cls, 0.7);
  if (deckBox) boxes.push(deckBox);

  // Indices 1..2+: Left & right piers (y < deckY) preserving wide central under-bridge portal
  const [belowDeck] = clipTrianglesByPlaneY(tris, deckY - 0.1);
  pushPortalPiers(boxes, belowDeck, deckY, cls);

  // Indices 3+: Upper flanking pylons / rock shoulders above deck (keeps central over-deck clearance open)
  const upL = fitOneBox(
    filterTris(tris, (x, y) => x < -10 && x >= -26.5 && y > deckMaxY - 0.2 && y <= CORRIDOR_MAX_Y + 2),
    16,
    cls,
    0.6
  );
  const upR = fitOneBox(
    filterTris(tris, (x, y) => x > 10 && x <= 26.5 && y > deckMaxY - 0.2 && y <= CORRIDOR_MAX_Y + 2),
    16,
    cls,
    0.6
  );
  if (upL) boxes.push(upL);
  if (upR) boxes.push(upR);

  // Optional center foliage canopy on junglearch (strictly clipped above deck so under-arch portal stays clear)
  if (cls === 'rock_terrain') {
    const canopyTris = collectSolidTriangles(mesh, (o) => String(o.material?.name || '').includes('Canopy'));
    const [, canopyAbove] = clipTrianglesByPlaneY(canopyTris, deckY + 0.5);
    const [canopyClipped] = clipTrianglesByPlaneY(canopyAbove, CORRIDOR_MAX_Y + 1);
    const midCanopy = fitOneBox(
      filterTris(canopyClipped, (x) => Math.abs(x) <= 24),
      4,
      'foliage_canopy',
      0.6
    );
    if (midCanopy) boxes.push(midCanopy);
  }
  return boxes;
}

function fitLayeredColumn(mesh, bands) {
  const tris = collectSolidTriangles(mesh);
  const boxes = [];
  for (let i = 0; i < bands.length; i++) {
    const [yMin, yMax, dmg, cls] = bands[i];
    const sub = filterTris(tris, (_x, y) => y >= yMin && y <= yMax);
    const b = fitOneBox(sub, dmg, cls, 0.35);
    if (b) boxes.push(b);
  }
  return boxes;
}

function fitRaftOrPirogue(mesh, isPirogue) {
  const tris = collectSolidTriangles(mesh);
  const dmg = isPirogue ? 7 : 8;
  const [hullClip, upperClip] = clipTrianglesByPlaneY(tris, isPirogue ? 0.85 : 1.05);
  const hull = fitOneBox(hullClip, dmg, 'floating_vessel', 0.25);
  const upper = fitOneBox(upperClip, dmg, 'floating_vessel', 0.25);
  const out = [];
  if (hull) out.push(hull);
  if (upper) out.push(upper);
  return out;
}

function fitSnag(mesh) {
  const tris = collectSolidTriangles(mesh);
  const obbs = fitMultiObbFromTriangles(tris, {
    fitYaw: false,
    fitRoll: false,
    splitAxis: 1,
    maxBoxes: 4,
    targetFillRatio: 0.82,
    minGain: 0.05,
    minHalf: 0.3,
  });
  return obbs.map((o) => toBox(o, 12, 'timber_structure'));
}

function fitIslet(mesh) {
  const rockTris = collectSolidTriangles(mesh, (o) => {
    const n = String(o.material?.name || '');
    return n.includes('Earth') || n.includes('Grass');
  });
  const trunkTris = collectSolidTriangles(mesh, (o) => String(o.material?.name || '').includes('Trunk'));
  const canopyTris = collectSolidTriangles(mesh, (o) => String(o.material?.name || '').includes('Canopy'));
  const out = [];
  const mound = fitOneBox(rockTris, 16, 'rock_terrain', 0.5);
  const [clippedTrunk] = clipTrianglesByPlaneY(trunkTris, 8.2);
  const [, clippedCrown] = clipTrianglesByPlaneY(canopyTris, 8.0);
  const trunk = fitOneBox(clippedTrunk, 12, 'timber_structure', 0.45);
  const crown = fitOneBox(clippedCrown, 4, 'foliage_canopy', 0.6);
  if (mound) out.push(mound);
  if (trunk) out.push(trunk);
  if (crown) out.push(crown);
  return out;
}

function fitCarbet(mesh) {
  const tris = collectSolidTriangles(mesh);
  const [moundClip, aboveMound] = clipTrianglesByPlaneY(tris, 1.8);
  const [midClip, peakClip] = clipTrianglesByPlaneY(aboveMound, 3.8);
  const out = [];
  const mound = fitOneBox(moundClip, 13, 'timber_structure', 0.45);
  const mid = fitOneBox(midClip, 13, 'timber_structure', 0.45);
  const peak = fitOneBox(peakClip, 10, 'timber_structure', 0.4);
  if (mound) out.push(mound);
  if (mid) out.push(mid);
  if (peak) out.push(peak);
  return out;
}

function fitWaterfall(mesh) {
  // Fit ONLY the left & right flanking cliff walls (|x| in [16..30], z in [-24..8]), keeping the central water chute 100% open!
  const tris = collectSolidTriangles(mesh, (o) => {
    const n = String(o.material?.name || '');
    return n.includes('Rock') || n.includes('Earth') || n.includes('Cliff');
  });
  const wallL = fitOneBox(
    filterTris(tris, (x, y, z) => x <= -16.5 && x >= -30 && z >= -24 && z <= 6 && y <= CORRIDOR_MAX_Y + 0.5),
    18,
    'rock_terrain',
    1.5
  );
  const wallR = fitOneBox(
    filterTris(tris, (x, y, z) => x >= 16.5 && x <= 30 && z >= -24 && z <= 6 && y <= CORRIDOR_MAX_Y + 0.5),
    18,
    'rock_terrain',
    1.5
  );
  const out = [];
  if (wallL) out.push(wallL);
  if (wallR) out.push(wallR);
  return out;
}

function computeBroadFromBoxes(boxes, maxScale = 1.45) {
  let rx = 4;
  let rz = 4;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const ex = (Math.abs(b.cx) + b.hx) * maxScale;
    const ez = (Math.abs(b.cz) + b.hz) * maxScale;
    if (ex > rx) rx = ex;
    if (ez > rz) rz = ez;
  }
  return Object.freeze({ rx: Math.ceil(rx + 2), rz: Math.ceil(rz + 2) });
}

/**
 * Derives geometry-fitted local multi-OBB profiles + exact broadphase radii for all 12
 * collidable scenery prototypes across Sectors 1, 2, and 3 (zero hand-guessed dimensions).
 */
export function computeAllSceneryHitboxProfiles() {
  const mats = new Proxy({}, { get: (_t, k) => new THREE.MeshBasicMaterial({ name: String(k) }) });
  const profiles = {
    oilrig: Object.freeze(fitOilRig(createOffshoreOilRig(mats))),
    bridge: Object.freeze(fitPortalBridge(createCanyonBridge(mats), 'heavy_structure')),
    junglearch: Object.freeze(fitPortalBridge(createJungleArch(mats), 'rock_terrain')),
    butte_tall: Object.freeze(
      fitLayeredColumn(createDesertButte(mats, true), [
        [0, 3.2, 18, 'rock_terrain'],
        [3.0, 12.5, 18, 'rock_terrain'],
        [12.2, 23.0, 18, 'rock_terrain'],
      ])
    ),
    butte_short: Object.freeze(
      fitLayeredColumn(createDesertButte(mats, false), [
        [0, 3.0, 18, 'rock_terrain'],
        [2.8, 8.2, 18, 'rock_terrain'],
        [8.0, 13.5, 18, 'rock_terrain'],
      ])
    ),
    boulder: Object.freeze(fitLayeredColumn(createRiverBoulder(mats), [[0, 4.0, 14, 'rock_terrain']])),
    raft: Object.freeze(fitRaftOrPirogue(createRiverRaft(mats, 0), false)),
    pirogue: Object.freeze(fitRaftOrPirogue(createRiverRaft(mats, 1), true)),
    snag: Object.freeze(fitSnag(createFloodedSnags(mats, 0))),
    islet: Object.freeze(fitIslet(createJungleIslet(mats, 0))),
    carbet: Object.freeze(fitCarbet(createRiversideCarbet(mats, 0))),
    waterfall: Object.freeze(fitWaterfall(createWaterfallPlateau(mats))),
  };

  const broadphase = {
    oilrig: computeBroadFromBoxes(profiles.oilrig, 1.45),
    bridge: computeBroadFromBoxes(profiles.bridge, 1.1),
    butte: computeBroadFromBoxes([...profiles.butte_tall, ...profiles.butte_short], 1.5),
    boulder: computeBroadFromBoxes(profiles.boulder, 1.55),
    junglearch: computeBroadFromBoxes(profiles.junglearch, 1.1),
    raft: computeBroadFromBoxes([...profiles.raft, ...profiles.pirogue], 1.45),
    snag: computeBroadFromBoxes(profiles.snag, 1.4),
    islet: computeBroadFromBoxes(profiles.islet, 1.35),
    carbet: computeBroadFromBoxes(profiles.carbet, 1.35),
    waterfall: computeBroadFromBoxes(profiles.waterfall, 1.1),
  };

  return Object.freeze({
    profiles: Object.freeze(profiles),
    broadphase: Object.freeze(broadphase),
  });
}
