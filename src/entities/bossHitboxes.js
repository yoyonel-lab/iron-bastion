import * as THREE from 'three';
import { clipTrianglesByPlaneY, fitMultiObbFromTriangles, fitObbFromPoints } from '../core/obbFitter.js';

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _mRel = new THREE.Matrix4();

function round3(v) {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function buildBossVfxExcludeSet(boss) {
  return new Set(
    [
      boss.beamGroup,
      boss.beamTelegraphPivot,
      boss.beamChargeOrb,
      ...(boss.eyeBeams || []),
      ...(boss.eyeTelegraphs || []),
      ...(boss.eyeChargeOrbs || []),
    ].filter(Boolean)
  );
}

function appendMeshLocalTriangles(obj, invRoot, tris) {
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
}

function isSolidBossMesh(obj, opts = {}) {
  if (!obj?.isMesh || (!opts.allowHidden && !obj.visible) || !obj.geometry?.attributes?.position) return false;
  const mat = obj.material;
  if (!mat) return false;
  if (mat.isShaderMaterial) return false;
  if (!opts.allowAdditive && mat.blending === THREE.AdditiveBlending) return false;
  return true;
}

function collectLocalTriangles(rootNode, excludeSet, opts = {}) {
  const tris = [];
  if (!rootNode) return tris;
  rootNode.updateMatrixWorld(true);
  const invRoot = rootNode.matrixWorld.clone().invert();

  function walk(obj) {
    if (!obj || excludeSet.has(obj)) return;
    if (isSolidBossMesh(obj, opts)) {
      appendMeshLocalTriangles(obj, invRoot, tris);
    }
    const children = obj.children || [];
    for (let i = 0; i < children.length; i++) walk(children[i]);
  }
  walk(rootNode);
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

function fitNodeBox(node, excludeSet, options = {}) {
  let tris = collectLocalTriangles(node, excludeSet, {
    allowHidden: Boolean(options.allowHidden),
    allowAdditive: Boolean(options.allowAdditive),
  });
  if (Number.isFinite(options.minY)) tris = clipTrianglesByPlaneY(tris, options.minY)[1];
  if (Number.isFinite(options.maxY)) tris = clipTrianglesByPlaneY(tris, options.maxY)[0];
  if (tris.length === 0) return null;
  const obb = fitObbFromPoints(flattenTris(tris), { fitYaw: false, fitRoll: false, ...options });
  const rSpin = options.spinSweepY ? Math.max(obb.hx, obb.hz) : null;
  const scX = options.insetX ?? 1;
  const scY = options.insetY ?? 1;
  return Object.freeze({
    lx: round3(obb.cx),
    ly: round3(obb.cy),
    lz: round3(obb.cz),
    hx: round3((rSpin ?? obb.hx) * scX),
    hy: round3((options.spinSweepY ? Math.max(obb.hy, rSpin) : obb.hy) * scY),
    hz: round3((rSpin ?? obb.hz) * scX),
    rotZ: round3(obb.rz || 0),
  });
}

function collectLocalPoints(rootNode, excludeSet) {
  const pts = [];
  if (!rootNode) return pts;
  rootNode.updateMatrixWorld(true);
  const invRoot = rootNode.matrixWorld.clone().invert();

  function walk(obj) {
    if (!obj || !obj.visible || excludeSet.has(obj)) return;
    if (isSolidBossMesh(obj)) {
      const pos = obj.geometry.attributes.position;
      _mRel.copy(invRoot).multiply(obj.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        _vA.fromBufferAttribute(pos, i).applyMatrix4(_mRel);
        pts.push([_vA.x, _vA.y, _vA.z]);
      }
    }
    const children = obj.children || [];
    for (let i = 0; i < children.length; i++) walk(children[i]);
  }
  walk(rootNode);
  return pts;
}

function fitIronBastionArmor(boss, exclSub) {
  const hullTris = collectLocalTriangles(boss.carrierHull, exclSub);
  // Keep bridge core opening clear so open shutters expose bridgeCoreGroup cleanly
  const corePos = new THREE.Vector3();
  let hasCore = false;
  if (boss.bridgeCoreGroup) {
    boss.carrierHull.updateMatrixWorld(true);
    boss.bridgeCoreGroup.updateMatrixWorld(true);
    const invHull = boss.carrierHull.matrixWorld.clone().invert();
    corePos.set(0, 0, 0).applyMatrix4(boss.bridgeCoreGroup.matrixWorld).applyMatrix4(invHull);
    hasCore = true;
  }
  const notInCoreFront = (x, y, z) =>
    !hasCore || Math.abs(x - corePos.x) > 3.2 || Math.abs(y - corePos.y) > 2.6 || z > corePos.z + 2.4;

  // Split strictly at the flight deck plane (y = 8.95) via Sutherland-Hodgman so the steel hull
  // never rises into the y = 9.0 deck shield generators or barbettes, and only the aft island sits above deck.
  const [belowDeck, aboveDeck] = clipTrianglesByPlaneY(hullTris, 8.95);
  const lowerTris = filterTris(belowDeck, (x, y, z) => notInCoreFront(x, y, z));
  const upperTris = filterTris(aboveDeck, (x, y, z) => z >= 9.5 && notInCoreFront(x, y, z));

  const lowerObbs = fitMultiObbFromTriangles(lowerTris, {
    fitYaw: false,
    fitRoll: false,
    splitAxis: 2,
    maxBoxes: 3,
    targetFillRatio: 0.9,
    minGain: 0.04,
  });
  const upperObbs = fitMultiObbFromTriangles(upperTris, {
    fitYaw: false,
    fitRoll: false,
    splitAxis: 2,
    maxBoxes: 2,
    targetFillRatio: 0.95,
    minGain: 0.02,
  });

  const armor = [];
  for (let i = 0; i < lowerObbs.length; i++) {
    const o = lowerObbs[i];
    armor.push(
      Object.freeze({
        nodeKey: 'carrierHull',
        id: `hull_${i}`,
        lx: o.cx,
        ly: o.cy,
        lz: o.cz,
        hx: o.hx,
        hy: o.hy,
        hz: o.hz,
        rotZ: 0,
      })
    );
  }
  for (let i = 0; i < upperObbs.length; i++) {
    const o = upperObbs[i];
    // Beveled lofted superstructure (deckFrac/keelFrac=0.78, tapered stern z=21..24) uses 0.92 equal-area width inset
    // so oblique shots past the chamfered tower flanks reach aft barbette_3 cleanly.
    armor.push(
      Object.freeze({
        nodeKey: 'carrierHull',
        id: `superstructure_${i}`,
        lx: o.cx,
        ly: o.cy,
        lz: o.cz,
        hx: round3(o.hx * 0.92),
        hy: o.hy,
        hz: round3(o.hz * 0.96),
        rotZ: 0,
      })
    );
  }
  return armor;
}

function fitGoliathArmor(boss, exclSub) {
  // Vertex-level partitioning avoids long blade/arm triangles bloating the central core hub
  const pts = collectLocalPoints(boss.hullRig, exclSub);
  const armor = [];
  const pushBox = (id, subPts, fitRoll = false) => {
    if (subPts.length < 4) return;
    const o = fitObbFromPoints(subPts, { fitYaw: false, fitRoll, minHalf: 0.5 });
    armor.push(
      Object.freeze({
        nodeKey: 'hullRig',
        id,
        lx: o.cx,
        ly: o.cy,
        lz: o.cz,
        hx: o.hx,
        hy: o.hy,
        hz: o.hz,
        rotZ: round3(o.rz || 0),
      })
    );
  };

  // Central reactor hub behind frontal core bay (z >= -2.5 keeps front bridgeCoreGroup unobstructed!)
  pushBox(
    'core_hull',
    pts.filter(([x, y, z]) => Math.abs(x) <= 5.0 && Math.abs(y) <= 4.3 && z >= -2.4)
  );
  // 4 cardinal arms
  pushBox(
    'arm_l',
    pts.filter(([x, y]) => x < -4.2 && Math.abs(y) <= 1.6)
  );
  pushBox(
    'arm_r',
    pts.filter(([x, y]) => x > 4.2 && Math.abs(y) <= 1.6)
  );
  pushBox(
    'arm_top',
    pts.filter(([x, y]) => Math.abs(x) <= 1.8 && y > 2.8)
  );
  pushBox(
    'arm_bot',
    pts.filter(([x, y]) => Math.abs(x) <= 1.8 && y < -2.1)
  );
  // 4 diagonal blades in diagonal cones (excluding cardinal pod housings) with automatic XY roll discovery
  const isDiag = (x, y) => Math.abs(Math.abs(x) - Math.abs(y)) < 2.2 && Math.hypot(x, y) > 4.2;
  const quadrants = [
    ['blade_0', ([x, y]) => x > 2.5 && y > 2.5 && isDiag(x, y)],
    ['blade_1', ([x, y]) => x < -2.5 && y > 2.5 && isDiag(x, y)],
    ['blade_2', ([x, y]) => x < -2.5 && y < -2.5 && isDiag(x, y)],
    ['blade_3', ([x, y]) => x > 2.5 && y < -2.5 && isDiag(x, y)],
  ];
  for (let i = 0; i < quadrants.length; i++) {
    pushBox(quadrants[i][0], pts.filter(quadrants[i][1]), true);
  }
  return armor;
}

function fitBoaSpinePrototype(boss) {
  // Fit primary armored torso cylinder (`spineInsts[0]`), excluding decorative dorsal spike fin (`spineInsts[1]`)
  // so rear dorsal reactor coils remain unobstructed in Tier 1.
  const primary = boss.spineInsts?.[0];
  const pos = primary?.geometry?.attributes?.position;
  if (!pos) return Object.freeze({ lx: 0, ly: 0.1, lz: 0, hx: 2.05, hy: 1.78, hz: 1.95, rotZ: 0 });
  const pts = [];
  for (let k = 0; k < pos.count; k++) {
    const py = pos.getY(k);
    if (py <= 1.85) pts.push([pos.getX(k), py, pos.getZ(k)]);
  }
  if (pts.length === 0) return Object.freeze({ lx: 0, ly: 0.1, lz: 0, hx: 2.05, hy: 1.78, hz: 1.95, rotZ: 0 });
  const o = fitObbFromPoints(pts, { fitYaw: false, fitRoll: false });
  // Equal-area square cross-section factor sqrt(pi/4) ~= 0.886 avoids empty AABB corners around the cylindrical
  // snake body catching shots grazing cleanly past the curved scales toward rear dorsal coils.
  const cylInset = 0.86;
  return Object.freeze({
    lx: o.cx,
    ly: o.cy,
    lz: o.cz,
    hx: round3(o.hx * cylInset),
    hy: round3(o.hy * cylInset),
    hz: o.hz,
    rotZ: 0,
  });
}

/**
 * Dynamically derives node-local OBBs for a boss rig (`IronBastion`, `CanyonGoliath`, or
 * `AmazonBoa`) directly from its live Three.js `BufferGeometry` children (excluding beams/VFX)
 * and attaches the frozen descriptor as `boss.autoHitboxes`.
 */
export function attachBossAutoHitboxes(boss) {
  if (!boss?.root) return null;
  boss.root.updateMatrixWorld(true);
  const exclVfx = buildBossVfxExcludeSet(boss);
  const exclSub = new Set(
    [
      ...exclVfx,
      boss.bridgeCoreGroup,
      boss.shutterL,
      boss.shutterR,
      ...(boss.shieldGens || []).map((g) => g.group),
      ...(boss.barbettes || []).map((b) => b.group),
    ].filter(Boolean)
  );

  const shieldGens = (boss.shieldGens || []).map((g) =>
    fitNodeBox(g.group, exclVfx, { minHalf: 0.8, allowAdditive: true, spinSweepY: Boolean(boss.isSerpentine) })
  );
  const barbettes = (boss.barbettes || []).map((b) => fitNodeBox(b.group, exclVfx, { minHalf: 0.6 }));
  const coreNode = boss.isSerpentine
    ? boss.bridgeCoreGroup || boss.coreSphere
    : boss.coreSphere || boss.bridgeCoreGroup;
  const coreInset = boss.isSerpentine ? 1 : 0.92;
  const core = fitNodeBox(coreNode, new Set([...exclVfx, boss.shutterL, boss.shutterR].filter(Boolean)), {
    minHalf: 1.2,
    allowHidden: true,
    allowAdditive: Boolean(boss.isSerpentine),
    insetX: coreInset,
    insetY: coreInset,
  });
  const shutterL = fitNodeBox(boss.shutterL, exclVfx, { minHalf: 0.35 });
  const shutterR = fitNodeBox(boss.shutterR, exclVfx, { minHalf: 0.35 });

  let armor = [];
  let boaParts = null;
  if (boss.isSerpentine) {
    const headExcl = new Set([...exclVfx, boss.upperJaw, boss.lowerJaw, boss.bridgeCoreGroup].filter(Boolean));
    boaParts = Object.freeze({
      skull: fitNodeBox(boss.headGroup, headExcl, { minHalf: 1.0, maxY: 1.85, insetX: 0.82 }),
      upperJaw: fitNodeBox(boss.upperJaw, exclVfx, {
        minHalf: 0.5,
        minY: -0.1,
        maxY: 1.75,
        insetX: 0.72,
        insetY: 0.85,
      }),
      lowerJaw: fitNodeBox(boss.lowerJaw, exclVfx, { minHalf: 0.4, insetX: 0.72, insetY: 0.65 }),
      spineProto: fitBoaSpinePrototype(boss),
    });
  } else if (boss.isAerial) {
    armor = fitGoliathArmor(boss, exclSub);
  } else {
    armor = fitIronBastionArmor(boss, exclSub);
  }

  const autoHitboxes = Object.freeze({
    shieldGens: Object.freeze(shieldGens),
    barbettes: Object.freeze(barbettes),
    core,
    shutterL,
    shutterR,
    armor: Object.freeze(armor),
    boaParts,
  });
  boss.autoHitboxes = autoHitboxes;
  return autoHitboxes;
}
