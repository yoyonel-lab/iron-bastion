import * as THREE from 'three';
import { clipTrianglesByPlaneY, fitMultiObbFromTriangles } from '../core/obbFitter.js';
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
import { collectMeshTriangles, filterTris, fitTriBox, roundN } from './hitboxExtractUtils.js';

const NON_SOLID_MAT_RE = /foam|flare|strobe|mist|water|lantern/i;

function isSolidSceneryMesh(obj) {
  if (!obj.isMesh || !obj.geometry?.attributes?.position) return false;
  if (obj.material?.blending === THREE.AdditiveBlending) return false;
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

const fitOneBox = (tris, dmg, obsClass, minHalf = 0.25) =>
  tris?.length ? toBox(fitTriBox(tris, { fitYaw: false, fitRoll: false, minHalf }), dmg, obsClass) : null;

const pushBoxes = (...list) => list.filter(Boolean);

function fitOilRig(mesh) {
  const tris = collectSolidTriangles(mesh);
  const deckY = mesh.userData?.deckY || 12.5;
  const boxes = pushBoxes(
    fitOneBox(
      filterTris(tris, (_x, y) => y >= deckY - 0.1 && y <= deckY + 2.8),
      16,
      'heavy_structure',
      0.8
    )
  );
  const legZMin = (mesh.userData?.legSpanZ || 7.5) * 0.5;
  const [belowDeck] = clipTrianglesByPlaneY(tris, deckY - 0.05);
  const [, legClip] = clipTrianglesByPlaneY(belowDeck, 0.0);
  const [legBase, legShaft] = clipTrianglesByPlaneY(legClip, 2.4);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const inQ = (tri) => tri.every((v) => v[0] * sx > 4.0 && v[2] * sz > legZMin);
      boxes.push(
        ...pushBoxes(
          fitOneBox(legBase.filter(inQ), 18, 'heavy_structure', 0.5),
          fitOneBox(legShaft.filter(inQ), 18, 'heavy_structure', 0.5)
        )
      );
    }
  }
  return boxes;
}

function fitPortalBridge(mesh, cls) {
  const tris = collectSolidTriangles(mesh);
  const deckY = mesh.userData?.deckY || 14.5;
  const isRock = cls === 'rock_terrain';
  const deckMaxY = deckY + (isRock ? 2.4 : 1.65);
  const [belowDeck] = clipTrianglesByPlaneY(tris, deckY - 0.1);
  const bands = isRock ? clipTrianglesByPlaneY(belowDeck, deckY * 0.52) : [belowDeck];
  const minH = isRock ? 0.8 : 1.0;
  const boxes = pushBoxes(
    fitOneBox(
      filterTris(tris, (x, y) => Math.abs(x) <= 26.5 && y >= deckY - 0.15 && y <= deckMaxY),
      16,
      cls,
      0.7
    ),
    ...bands.flatMap((b) => [
      fitOneBox(
        filterTris(b, (x) => x < -4),
        18,
        cls,
        minH
      ),
      fitOneBox(
        filterTris(b, (x) => x > 4),
        18,
        cls,
        minH
      ),
    ]),
    fitOneBox(
      filterTris(tris, (x, y) => x < -10 && x >= -26.5 && y > deckMaxY - 0.2 && y <= CORRIDOR_MAX_REACH_Y + 2),
      16,
      cls,
      0.6
    ),
    fitOneBox(
      filterTris(tris, (x, y) => x > 10 && x <= 26.5 && y > deckMaxY - 0.2 && y <= CORRIDOR_MAX_REACH_Y + 2),
      16,
      cls,
      0.6
    )
  );
  if (isRock) {
    const canopy = collectSolidTriangles(mesh, (o) => String(o.material?.name || '').includes('Canopy'));
    const [, above] = clipTrianglesByPlaneY(canopy, deckY + 0.5);
    const [clipped] = clipTrianglesByPlaneY(above, CORRIDOR_MAX_REACH_Y + 1);
    boxes.push(
      ...pushBoxes(
        fitOneBox(
          filterTris(clipped, (x) => Math.abs(x) <= 24),
          4,
          'foliage_canopy',
          0.6
        )
      )
    );
  }
  return boxes;
}

function fitLayeredColumn(mesh, bands) {
  const tris = collectSolidTriangles(mesh);
  return pushBoxes(
    ...bands.map(([y0, y1, dmg, cls]) =>
      fitOneBox(
        filterTris(tris, (_x, y) => y >= y0 && y <= y1),
        dmg,
        cls,
        0.35
      )
    )
  );
}

function fitRaftOrPirogue(mesh, isPirogue) {
  const [hull, upper] = clipTrianglesByPlaneY(collectSolidTriangles(mesh), isPirogue ? 0.85 : 1.05);
  const dmg = isPirogue ? 7 : 8;
  return pushBoxes(fitOneBox(hull, dmg, 'floating_vessel', 0.25), fitOneBox(upper, dmg, 'floating_vessel', 0.25));
}

function fitSnag(mesh) {
  return fitMultiObbFromTriangles(collectSolidTriangles(mesh), {
    fitYaw: false,
    fitRoll: false,
    splitAxis: 1,
    maxBoxes: 4,
    targetFillRatio: 0.82,
    minGain: 0.05,
    minHalf: 0.3,
  }).map((o) => toBox(o, 12, 'timber_structure'));
}

function fitIslet(mesh) {
  const byMat = (re) => collectSolidTriangles(mesh, (o) => re.test(String(o.material?.name || '')));
  const [trunk] = clipTrianglesByPlaneY(byMat(/Trunk/), 8.2);
  const [, crown] = clipTrianglesByPlaneY(byMat(/Canopy/), 8.0);
  return pushBoxes(
    fitOneBox(byMat(/Earth|Grass/), 16, 'rock_terrain', 0.5),
    fitOneBox(trunk, 12, 'timber_structure', 0.45),
    fitOneBox(crown, 4, 'foliage_canopy', 0.6)
  );
}

function fitCarbet(mesh) {
  const [mound, above] = clipTrianglesByPlaneY(collectSolidTriangles(mesh), 1.8);
  const [mid, peak] = clipTrianglesByPlaneY(above, 3.8);
  return pushBoxes(
    fitOneBox(mound, 13, 'timber_structure', 0.45),
    fitOneBox(mid, 13, 'timber_structure', 0.45),
    fitOneBox(peak, 10, 'timber_structure', 0.4)
  );
}

function fitWaterfall(mesh) {
  const tris = collectSolidTriangles(mesh, (o) => /Rock|Earth|Cliff/.test(String(o.material?.name || '')));
  return pushBoxes(
    fitOneBox(
      filterTris(
        tris,
        (x, y, z) => x <= -16.5 && x >= -30 && z >= -24 && z <= 6 && y <= CORRIDOR_MAX_REACH_Y + 0.5
      ),
      18,
      'rock_terrain',
      1.5
    ),
    fitOneBox(
      filterTris(tris, (x, y, z) => x >= 16.5 && x <= 30 && z >= -24 && z <= 6 && y <= CORRIDOR_MAX_REACH_Y + 0.5),
      18,
      'rock_terrain',
      1.5
    )
  );
}

function computeBroadFromBoxes(boxes, maxScale = 1.45) {
  let rx = 4,
    rz = 4;
  for (const b of boxes) {
    rx = Math.max(rx, (Math.abs(b.cx) + b.hx) * maxScale);
    rz = Math.max(rz, (Math.abs(b.cz) + b.hz) * maxScale);
  }
  return Object.freeze({ rx: Math.ceil(rx + 2), rz: Math.ceil(rz + 2) });
}

/** Derives geometry-fitted local multi-OBB profiles + broadphase radii for all 12 collidable scenery prototypes. */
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
  const bpSpecs = [
    ['oilrig', profiles.oilrig, 1.45],
    ['bridge', profiles.bridge, 1.1],
    ['butte', [...profiles.butte_tall, ...profiles.butte_short], 1.5],
    ['boulder', profiles.boulder, 1.55],
    ['junglearch', profiles.junglearch, 1.1],
    ['raft', [...profiles.raft, ...profiles.pirogue], 1.45],
    ['snag', profiles.snag, 1.4],
    ['islet', profiles.islet, 1.35],
    ['carbet', profiles.carbet, 1.35],
    ['waterfall', profiles.waterfall, 1.1],
  ];
  const broadphase = Object.fromEntries(bpSpecs.map(([k, bx, sc]) => [k, computeBroadFromBoxes(bx, sc)]));
  return Object.freeze({ profiles: Object.freeze(profiles), broadphase: Object.freeze(broadphase) });
}
