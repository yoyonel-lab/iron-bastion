import * as THREE from 'three';
import { clipTrianglesByPlaneY, fitMultiObbFromTriangles } from '../core/obbFitter.js';
import { CORRIDOR_MAX_REACH_Y } from '../physics/sceneryHitboxSpecs.js';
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
import { collectMeshTriangles, filterTris, fitTriBox, roundN } from './hitboxExtractUtils.js';

const NON_SOLID_MAT_RE = /foam|flare|strobe|mist|lantern|water(?!fall(?:Rock|Canopy))/i;

function isSolidSceneryMesh(obj) {
  if (!obj.isMesh || !obj.geometry?.attributes?.position || obj.material?.blending === THREE.AdditiveBlending)
    return false;
  if (NON_SOLID_MAT_RE.test(String(obj.material?.name || ''))) return false;
  return Boolean(obj.material?.name || !obj.position || obj.position.y <= 25);
}

function collectSolidTriangles(root, filterFn = null) {
  const tris = [];
  collectMeshTriangles(
    root,
    (o) => isSolidSceneryMesh(o) && (!filterFn || filterFn(o)),
    (t) => tris.push(t)
  );
  return tris;
}

const toBox = (o, dmg, obsClass) =>
  Object.freeze({
    cx: roundN(o.cx, 100),
    cy: roundN(o.cy, 100),
    cz: roundN(o.cz, 100),
    hx: roundN(o.hx, 100),
    hy: roundN(o.hy, 100),
    hz: roundN(o.hz, 100),
    dmg,
    obsClass,
  });
const fitOne = (tris, dmg, cls, minHalf = 0.25) =>
  tris?.length ? toBox(fitTriBox(tris, { fitYaw: false, fitRoll: false, minHalf }), dmg, cls) : null;
const fitPred = (tris, pred, dmg, cls, minHalf = 0.25) => fitOne(filterTris(tris, pred), dmg, cls, minHalf);
const compact = (...list) => list.filter(Boolean);

function fitOilRig(mesh) {
  const [tris, deckY, legZMin] = [
    collectSolidTriangles(mesh),
    mesh.userData?.deckY || 12.5,
    (mesh.userData?.legSpanZ || 7.5) * 0.5,
  ];
  const [deckClip] = clipTrianglesByPlaneY(tris, deckY + 3.4);
  const boxes = compact(
    fitPred(deckClip, (_x, y) => y >= deckY - 0.1 && y <= deckY + 2.8, 16, 'heavy_structure', 0.8)
  );
  const [belowDeck] = clipTrianglesByPlaneY(tris, deckY - 0.05);
  const [, legClip] = clipTrianglesByPlaneY(belowDeck, 0);
  const [legBase, legShaft] = clipTrianglesByPlaneY(legClip, 2.4);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const inQ = (tri) => tri.every((v) => v[0] * sx > 4 && v[2] * sz > legZMin);
      boxes.push(
        ...compact(
          fitOne(legBase.filter(inQ), 18, 'heavy_structure', 0.5),
          fitOne(legShaft.filter(inQ), 18, 'heavy_structure', 0.5)
        )
      );
    }
  }
  return boxes;
}

function fitPortalBridge(mesh, cls) {
  const [tris, deckY, isRock] = [
    collectSolidTriangles(mesh),
    mesh.userData?.deckY || 14.5,
    cls === 'rock_terrain',
  ];
  const [deckMaxY, minH] = [deckY + (isRock ? 2.4 : 1.65), isRock ? 0.8 : 1];
  const [belowDeck] = clipTrianglesByPlaneY(tris, deckY - 0.1);
  const bands = isRock ? clipTrianglesByPlaneY(belowDeck, deckY * 0.52) : [belowDeck];
  const boxes = compact(
    fitPred(tris, (x, y) => Math.abs(x) <= 26.5 && y >= deckY - 0.15 && y <= deckMaxY, 16, cls, 0.7),
    ...bands.flatMap((b) => [fitPred(b, (x) => x < -4, 18, cls, minH), fitPred(b, (x) => x > 4, 18, cls, minH)]),
    fitPred(
      tris,
      (x, y) => x < -10 && x >= -26.5 && y > deckMaxY - 0.2 && y <= CORRIDOR_MAX_REACH_Y + 2,
      16,
      cls,
      0.6
    ),
    fitPred(
      tris,
      (x, y) => x > 10 && x <= 26.5 && y > deckMaxY - 0.2 && y <= CORRIDOR_MAX_REACH_Y + 2,
      16,
      cls,
      0.6
    )
  );
  if (isRock) {
    const canopy = collectSolidTriangles(mesh, (o) => String(o.material?.name || '').includes('Canopy'));
    const [clipped] = clipTrianglesByPlaneY(
      clipTrianglesByPlaneY(canopy, deckY + 0.5)[1],
      CORRIDOR_MAX_REACH_Y + 1
    );
    boxes.push(...compact(fitPred(clipped, (x) => Math.abs(x) <= 24, 4, 'foliage_canopy', 0.6)));
  }
  return boxes;
}

const fitLayeredColumn = (mesh, bands) => {
  const tris = collectSolidTriangles(mesh);
  return compact(
    ...bands.map(([y0, y1, dmg, cls]) => fitPred(tris, (_x, y) => y >= y0 && y <= y1, dmg, cls, 0.35))
  );
};
const fitRaftOrPirogue = (mesh, isP) => {
  const [hull, upper] = clipTrianglesByPlaneY(collectSolidTriangles(mesh), isP ? 0.85 : 1.05);
  return compact(
    fitOne(hull, isP ? 7 : 8, 'floating_vessel', 0.25),
    fitOne(upper, isP ? 7 : 8, 'floating_vessel', 0.25)
  );
};
const fitSnag = (mesh) =>
  fitMultiObbFromTriangles(collectSolidTriangles(mesh), {
    fitYaw: false,
    fitRoll: false,
    splitAxis: 1,
    maxBoxes: 4,
    targetFillRatio: 0.82,
    minGain: 0.05,
    minHalf: 0.3,
  }).map((o) => toBox(o, 12, 'timber_structure'));

function fitIslet(mesh) {
  const byMat = (re) => collectSolidTriangles(mesh, (o) => re.test(String(o.material?.name || '')));
  return compact(
    fitOne(byMat(/Earth|Grass/), 16, 'rock_terrain', 0.5),
    fitOne(clipTrianglesByPlaneY(byMat(/Trunk/), 8.2)[0], 12, 'timber_structure', 0.45),
    fitOne(clipTrianglesByPlaneY(byMat(/Canopy/), 8)[1], 4, 'foliage_canopy', 0.6)
  );
}

function fitCarbet(mesh) {
  const [mound, above] = clipTrianglesByPlaneY(collectSolidTriangles(mesh), 1.8);
  const [mid, peak] = clipTrianglesByPlaneY(above, 3.8);
  return compact(
    fitOne(mound, 13, 'timber_structure', 0.45),
    fitOne(mid, 13, 'timber_structure', 0.45),
    fitOne(peak, 10, 'timber_structure', 0.4)
  );
}

function fitWaterfall(mesh) {
  const tris = collectSolidTriangles(mesh, (o) => /Rock|Earth|Cliff/.test(String(o.material?.name || '')));
  const inZ = (y, z) => z >= -24 && z <= 6 && y <= CORRIDOR_MAX_REACH_Y + 0.5;
  return compact(
    fitPred(tris, (x, y, z) => x <= -16.5 && x >= -30 && inZ(y, z), 18, 'rock_terrain', 1.5),
    fitPred(tris, (x, y, z) => x >= 16.5 && x <= 30 && inZ(y, z), 18, 'rock_terrain', 1.5)
  );
}

function computeBroadFromBoxes(boxes, maxScale = 1.45) {
  let [rx, rz] = [4, 4];
  for (const b of boxes) {
    rx = Math.max(rx, (Math.abs(b.cx) + b.hx) * maxScale);
    rz = Math.max(rz, (Math.abs(b.cz) + b.hz) * maxScale);
  }
  return Object.freeze({ rx: Math.ceil(rx + 2), rz: Math.ceil(rz + 2) });
}

/** Derives geometry-fitted local multi-OBB profiles + broadphase radii for all 12 collidable scenery prototypes. */
export function computeAllSceneryHitboxProfiles() {
  const mats = new Proxy({}, { get: (_t, k) => new THREE.MeshBasicMaterial({ name: String(k) }) });
  const p = {
    oilrig: Object.freeze(fitOilRig(createOffshoreOilRig(mats))),
    bridge: Object.freeze(fitPortalBridge(createCanyonBridge(mats), 'heavy_structure')),
    junglearch: Object.freeze(fitPortalBridge(createJungleArch(mats), 'rock_terrain')),
    butte_tall: Object.freeze(
      fitLayeredColumn(createDesertButte(mats, true), [
        [0, 3.2, 18, 'rock_terrain'],
        [3, 12.5, 18, 'rock_terrain'],
        [12.2, 23, 18, 'rock_terrain'],
      ])
    ),
    butte_short: Object.freeze(
      fitLayeredColumn(createDesertButte(mats, false), [
        [0, 3, 18, 'rock_terrain'],
        [2.8, 8.2, 18, 'rock_terrain'],
        [8, 13.5, 18, 'rock_terrain'],
      ])
    ),
    boulder: Object.freeze(fitLayeredColumn(createRiverBoulder(mats), [[0, 4, 14, 'rock_terrain']])),
    raft: Object.freeze(fitRaftOrPirogue(createRiverRaft(mats, 0), false)),
    pirogue: Object.freeze(fitRaftOrPirogue(createRiverRaft(mats, 1), true)),
    snag: Object.freeze(fitSnag(createFloodedSnags(mats, 0))),
    islet: Object.freeze(fitIslet(createJungleIslet(mats, 0))),
    carbet: Object.freeze(fitCarbet(createRiversideCarbet(mats, 0))),
    waterfall: Object.freeze(fitWaterfall(createWaterfallPlateau(mats))),
  };
  const bpSpecs = [
    ['oilrig', p.oilrig, 1.45],
    ['bridge', p.bridge, 1.1],
    ['butte', [...p.butte_tall, ...p.butte_short], 1.5],
    ['boulder', p.boulder, 1.55],
    ['junglearch', p.junglearch, 1.1],
    ['raft', [...p.raft, ...p.pirogue], 1.45],
    ['snag', p.snag, 1.4],
    ['islet', p.islet, 1.35],
    ['carbet', p.carbet, 1.35],
    ['waterfall', p.waterfall, 1.1],
  ];
  const broadphase = Object.fromEntries(bpSpecs.map(([k, bx, sc]) => [k, computeBroadFromBoxes(bx, sc)]));
  return Object.freeze({ profiles: Object.freeze(p), broadphase: Object.freeze(broadphase) });
}
