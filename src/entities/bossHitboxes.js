import * as THREE from 'three';
import { clipTrianglesByPlaneY, fitMultiObbFromTriangles, fitObbFromPoints } from '../core/obbFitter.js';
import { appendMeshTriangles, filterTris, fitTriBox, getNodeLocalPos, roundN } from './hitboxExtractUtils.js';

const _vA = new THREE.Vector3();
const _mRel = new THREE.Matrix4();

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

function isSolidBossMesh(obj, opts = {}) {
  if (!obj?.isMesh || (!opts.allowHidden && !obj.visible) || !obj.geometry?.attributes?.position) return false;
  const mat = obj.material;
  return Boolean(mat && !mat.isShaderMaterial && (opts.allowAdditive || mat.blending !== THREE.AdditiveBlending));
}

function walkBossMeshes(rootNode, excludeSet, opts, onMesh) {
  if (!rootNode) return;
  rootNode.updateMatrixWorld(true);
  const invRoot = rootNode.matrixWorld.clone().invert();
  const walk = (obj) => {
    if (!obj || excludeSet.has(obj) || (opts.requireVisibleNode && !obj.visible)) return;
    if (isSolidBossMesh(obj, opts)) {
      _mRel.copy(invRoot).multiply(obj.matrixWorld);
      onMesh(obj, _mRel);
    }
    const ch = obj.children || [];
    for (let i = 0; i < ch.length; i++) walk(ch[i]);
  };
  walk(rootNode);
}

function collectLocalTriangles(rootNode, excludeSet, opts = {}) {
  const tris = [];
  walkBossMeshes(rootNode, excludeSet, opts, (obj, rel) => appendMeshTriangles(obj, rel, (t) => tris.push(t)));
  return tris;
}

function collectLocalPoints(rootNode, excludeSet) {
  const pts = [];
  walkBossMeshes(rootNode, excludeSet, { requireVisibleNode: true }, (obj, rel) => {
    const pos = obj.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      _vA.fromBufferAttribute(pos, i).applyMatrix4(rel);
      pts.push([_vA.x, _vA.y, _vA.z]);
    }
  });
  return pts;
}

const makeArmor = (nodeKey, id, o, hx = o.hx, hz = o.hz, rotZ = 0) =>
  Object.freeze({ nodeKey, id, lx: o.cx, ly: o.cy, lz: o.cz, hx, hy: o.hy, hz, rotZ });

function fitNodeBox(node, excludeSet, options = {}) {
  let tris = collectLocalTriangles(node, excludeSet, {
    allowHidden: Boolean(options.allowHidden),
    allowAdditive: Boolean(options.allowAdditive),
  });
  if (Number.isFinite(options.minY)) tris = clipTrianglesByPlaneY(tris, options.minY)[1];
  if (Number.isFinite(options.maxY)) tris = clipTrianglesByPlaneY(tris, options.maxY)[0];
  if (!tris.length) return null;
  const obb = fitTriBox(tris, { fitYaw: false, fitRoll: false, ...options });
  const rSpin = options.spinSweepY ? Math.max(obb.hx, obb.hz) : null;
  const scX = options.insetX ?? 1;
  const scY = options.insetY ?? 1;
  return Object.freeze({
    lx: roundN(obb.cx),
    ly: roundN(obb.cy),
    lz: roundN(obb.cz),
    hx: roundN((rSpin ?? obb.hx) * scX),
    hy: roundN((options.spinSweepY ? Math.max(obb.hy, rSpin) : obb.hy) * scY),
    hz: roundN((rSpin ?? obb.hz) * scX),
    rotZ: roundN(obb.rz || 0),
  });
}

function fitIronBastionArmor(boss, exclSub) {
  const hullTris = collectLocalTriangles(boss.carrierHull, exclSub);
  const hasCore = Boolean(boss.bridgeCoreGroup);
  const [cx, cy, cz] = hasCore ? getNodeLocalPos(boss.carrierHull, boss.bridgeCoreGroup, 1e9) : [0, 0, 0];
  const notInCoreFront = (x, y, z) => !hasCore || Math.abs(x - cx) > 3.2 || Math.abs(y - cy) > 2.6 || z > cz + 2.4;
  const [belowDeck, aboveDeck] = clipTrianglesByPlaneY(hullTris, 8.95);
  const lower = fitMultiObbFromTriangles(filterTris(belowDeck, notInCoreFront), {
    fitYaw: false,
    fitRoll: false,
    splitAxis: 2,
    maxBoxes: 3,
    targetFillRatio: 0.9,
    minGain: 0.04,
  });
  const upper = fitMultiObbFromTriangles(
    filterTris(aboveDeck, (x, y, z) => z >= 9.5 && notInCoreFront(x, y, z)),
    { fitYaw: false, fitRoll: false, splitAxis: 2, maxBoxes: 2, targetFillRatio: 0.95, minGain: 0.02 }
  );
  return [
    ...lower.map((o, i) => makeArmor('carrierHull', `hull_${i}`, o)),
    ...upper.map((o, i) =>
      makeArmor('carrierHull', `superstructure_${i}`, o, roundN(o.hx * 0.92), roundN(o.hz * 0.96))
    ),
  ];
}

function fitGoliathArmor(boss, exclSub) {
  const pts = collectLocalPoints(boss.hullRig, exclSub);
  const isDiag = (x, y) => Math.abs(Math.abs(x) - Math.abs(y)) < 2.2 && Math.hypot(x, y) > 4.2;
  const specs = [
    ['core_hull', ([x, y, z]) => Math.abs(x) <= 5.0 && Math.abs(y) <= 4.3 && z >= -2.4, false],
    ['arm_l', ([x, y]) => x < -4.2 && Math.abs(y) <= 1.6, false],
    ['arm_r', ([x, y]) => x > 4.2 && Math.abs(y) <= 1.6, false],
    ['arm_top', ([x, y]) => Math.abs(x) <= 1.8 && y > 2.8, false],
    ['arm_bot', ([x, y]) => Math.abs(x) <= 1.8 && y < -2.1, false],
    ['blade_0', ([x, y]) => x > 2.5 && y > 2.5 && isDiag(x, y), true],
    ['blade_1', ([x, y]) => x < -2.5 && y > 2.5 && isDiag(x, y), true],
    ['blade_2', ([x, y]) => x < -2.5 && y < -2.5 && isDiag(x, y), true],
    ['blade_3', ([x, y]) => x > 2.5 && y < -2.5 && isDiag(x, y), true],
  ];
  const armor = [];
  for (const [id, pred, fitRoll] of specs) {
    const sub = pts.filter(pred);
    if (sub.length < 4) continue;
    const o = fitObbFromPoints(sub, { fitYaw: false, fitRoll, minHalf: 0.5 });
    armor.push(makeArmor('hullRig', id, o, o.hx, o.hz, roundN(o.rz || 0)));
  }
  return armor;
}

function fitBoaSpinePrototype(boss) {
  const pos = boss.spineInsts?.[0]?.geometry?.attributes?.position;
  const pts = [];
  if (pos) {
    for (let k = 0; k < pos.count; k++) {
      const py = pos.getY(k);
      if (py <= 1.85) pts.push([pos.getX(k), py, pos.getZ(k)]);
    }
  }
  if (!pts.length) return Object.freeze({ lx: 0, ly: 0.1, lz: 0, hx: 2.05, hy: 1.78, hz: 1.95, rotZ: 0 });
  const o = fitObbFromPoints(pts, { fitYaw: false, fitRoll: false });
  return Object.freeze({
    lx: o.cx,
    ly: o.cy,
    lz: o.cz,
    hx: roundN(o.hx * 0.86),
    hy: roundN(o.hy * 0.86),
    hz: o.hz,
    rotZ: 0,
  });
}

/** Derives node-local OBBs for a boss rig from live Three.js geometry and attaches `boss.autoHitboxes`. */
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
  const coreNode = boss.isSerpentine
    ? boss.bridgeCoreGroup || boss.coreSphere
    : boss.coreSphere || boss.bridgeCoreGroup;
  const coreInset = boss.isSerpentine ? 1 : 0.92;
  const headExcl = new Set([...exclVfx, boss.upperJaw, boss.lowerJaw, boss.bridgeCoreGroup].filter(Boolean));
  const autoHitboxes = Object.freeze({
    shieldGens: Object.freeze(
      (boss.shieldGens || []).map((g) =>
        fitNodeBox(g.group, exclVfx, { minHalf: 0.8, allowAdditive: true, spinSweepY: Boolean(boss.isSerpentine) })
      )
    ),
    barbettes: Object.freeze((boss.barbettes || []).map((b) => fitNodeBox(b.group, exclVfx, { minHalf: 0.6 }))),
    core: fitNodeBox(coreNode, new Set([...exclVfx, boss.shutterL, boss.shutterR].filter(Boolean)), {
      minHalf: 1.2,
      allowHidden: true,
      allowAdditive: Boolean(boss.isSerpentine),
      insetX: coreInset,
      insetY: coreInset,
    }),
    shutterL: fitNodeBox(boss.shutterL, exclVfx, { minHalf: 0.35 }),
    shutterR: fitNodeBox(boss.shutterR, exclVfx, { minHalf: 0.35 }),
    armor: Object.freeze(
      boss.isSerpentine ? [] : boss.isAerial ? fitGoliathArmor(boss, exclSub) : fitIronBastionArmor(boss, exclSub)
    ),
    boaParts: boss.isSerpentine
      ? Object.freeze({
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
        })
      : null,
  });
  boss.autoHitboxes = autoHitboxes;
  return autoHitboxes;
}
