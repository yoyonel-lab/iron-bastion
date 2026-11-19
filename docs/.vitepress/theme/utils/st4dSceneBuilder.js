import * as THREE from 'three';
import { ST4D_VIEW, projectPoint } from './st4dModel.js';

const { timeUnitsPerSecond: TS, hw: HW, hh: HH, colors: COL } = ST4D_VIEW;

function applyAbDimming(mat, abUniforms) {
  if (!abUniforms) return mat;
  mat.transparent = true;
  mat.customProgramCacheKey = () => 'st4d-ab-dim-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRangeMinZ = abUniforms.uRangeMinZ;
    shader.uniforms.uRangeMaxZ = abUniforms.uRangeMaxZ;
    shader.uniforms.uOutFactor = abUniforms.uOutFactor;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vSt4dWorldZ;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 _st4dPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          _st4dPos = instanceMatrix * _st4dPos;
        #endif
        vSt4dWorldZ = (modelMatrix * _st4dPos).z;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying float vSt4dWorldZ;\nuniform float uRangeMinZ;\nuniform float uRangeMaxZ;\nuniform float uOutFactor;'
      )
      .replace(
        '#include <opaque_fragment>',
        `#include <opaque_fragment>
        if (vSt4dWorldZ < uRangeMinZ || vSt4dWorldZ > uRangeMaxZ) {
          gl_FragColor.a *= uOutFactor;
          gl_FragColor.rgb *= mix(0.28, 1.0, uOutFactor);
        }`
      );
  };
  return mat;
}

function makeLabelSprite(text, colorHex) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 40;
  const ctx = c.getContext('2d');
  ctx.font = '600 20px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = '#' + colorHex.toString(16).padStart(6, '0');
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 4, 20);
  const tex = new THREE.CanvasTexture(c);
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  spr.scale.set(26, 4, 1);
  return spr;
}

export function buildEnvelopeGroup(runT, bindings, clipPlanes, p2StartT = null, abUniforms = null) {
  const g = new THREE.Group();
  g.name = 'envelope';
  const L = runT * TS;
  const geo = new THREE.BoxGeometry(HW * 2, HH * 2, L);
  const wire = new THREE.LineSegments(
    new THREE.EdgesGeometry(geo),
    new THREE.LineBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.5, clippingPlanes: clipPlanes })
  );
  wire.position.z = L / 2;
  g.add(wire);

  const faces = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      color: 0x0b1226,
      transparent: true,
      opacity: 0.16,
      side: THREE.BackSide,
      depthWrite: false,
      clippingPlanes: clipPlanes,
    })
  );
  faces.position.z = L / 2;
  g.add(faces);

  const pts = [];
  for (let t = 0; t <= runT + 1e-6; t += 5) {
    const z = t * TS;
    pts.push(-HW, -HH, z, HW, -HH, z);
  }
  const tickGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  g.add(
    new THREE.LineSegments(
      tickGeo,
      new THREE.LineBasicMaterial({ color: 0x274a7a, transparent: true, opacity: 0.8, clippingPlanes: clipPlanes })
    )
  );
  for (let t = 0; t <= runT + 1e-6; t += 10) {
    const spr = makeLabelSprite(`t = ${t} s`, 0x7fb0ff);
    spr.position.set(-HW - 6, -HH - 2, t * TS);
    g.add(spr);
  }
  if (p2StartT !== null) {
    const pz = p2StartT * TS;
    const sepGeo = new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-HW, -HH, pz, HW, -HH, pz], 3)
    );
    const sepTick = new THREE.LineSegments(
      sepGeo,
      applyAbDimming(new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.75, clippingPlanes: clipPlanes }), abUniforms)
    );
    const sepLbl = makeLabelSprite(`P1 | P2 (t=${p2StartT.toFixed(1)}s)`, 0xfbbf24);
    sepLbl.position.set(0, HH + 3.5, pz);
    g.add(sepTick, sepLbl);
  }
  const lblX = makeLabelSprite(`x ∈ [${bindings.bx.min}, ${bindings.bx.max}] u`, 0x9fc4ff);
  lblX.position.set(0, HH + 3, 0);
  const lblY = makeLabelSprite(`y ∈ [${bindings.by.min}, ${bindings.by.max}] u (floor+)`, 0x9fc4ff);
  lblY.position.set(-HW - 14, 2, 0);
  g.add(lblX, lblY);
  return g;
}

function splitTubeSegments(pts) {
  const segs = [];
  let cur = [];
  for (const p of pts) {
    if (!p) {
      if (cur.length > 1) segs.push(cur);
      cur = [];
    } else {
      cur.push(p);
    }
  }
  if (cur.length > 1) segs.push(cur);
  return segs;
}

function addStartEndMarkers(group, startTips, endTips, clipPlanes, abUniforms) {
  if (!startTips.length) return;
  const sGeo = new THREE.SphereGeometry(0.95, 10, 10);
  const sMat = applyAbDimming(new THREE.MeshBasicMaterial({ clippingPlanes: clipPlanes }), abUniforms);
  const sInst = new THREE.InstancedMesh(sGeo, sMat, startTips.length);
  const eGeo = new THREE.ConeGeometry(0.85, 2.0, 8);
  eGeo.rotateX(Math.PI / 2);
  const eMat = applyAbDimming(
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, clippingPlanes: clipPlanes }),
    abUniforms
  );
  const eInst = new THREE.InstancedMesh(eGeo, eMat, endTips.length);

  const m4 = new THREE.Matrix4();
  const c = new THREE.Color();
  startTips.forEach((tip, i) => {
    m4.makeTranslation(tip.pos.x, tip.pos.y, tip.pos.z);
    sInst.setMatrixAt(i, m4);
    sInst.setColorAt(i, c.setHex(tip.color));
  });
  endTips.forEach((tip, i) => {
    m4.makeTranslation(tip.pos.x, tip.pos.y, tip.pos.z);
    eInst.setMatrixAt(i, m4);
    eInst.setColorAt(i, c.setHex(tip.color).multiplyScalar(0.65));
  });
  sInst.instanceMatrix.needsUpdate = true;
  if (sInst.instanceColor) sInst.instanceColor.needsUpdate = true;
  eInst.instanceMatrix.needsUpdate = true;
  if (eInst.instanceColor) eInst.instanceColor.needsUpdate = true;
  group.add(sInst, eInst);
}

function applyTubeTemporalGradient(geo, baseHex, tubularSegs, radialSegs, endDarkFactor = 0.34) {
  const posCount = geo.attributes.position.count;
  const cols = new Float32Array(posCount * 3);
  const base = new THREE.Color(baseHex);
  const startCol = base.clone().lerp(new THREE.Color(0xffffff), 0.45);
  const endCol = base.clone().multiplyScalar(endDarkFactor);
  const tmp = new THREE.Color();
  const ringStride = radialSegs + 1;

  for (let i = 0; i <= tubularSegs; i++) {
    const u = tubularSegs > 0 ? i / tubularSegs : 0;
    if (u < 0.45) tmp.copy(startCol).lerp(base, u / 0.45);
    else tmp.copy(base).lerp(endCol, (u - 0.45) / 0.55);
    for (let j = 0; j < ringStride; j++) {
      const vi = (i * ringStride + j) * 3;
      if (vi + 2 >= cols.length) break;
      cols[vi] = tmp.r;
      cols[vi + 1] = tmp.g;
      cols[vi + 2] = tmp.b;
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return geo;
}

function buildEnemyTubesLayer(frames, coord, clipPlanes, hiddenKinds = new Set(), abUniforms = null) {
  const group = new THREE.Group();
  group.name = 'tubes';
  const trajMap = new Map();
  const bossPts = [];
  for (const fr of frames) {
    for (const e of fr.enemies) {
      const key = `${e.kind}:${e.id}`;
      if (!trajMap.has(key)) trajMap.set(key, { kind: e.kind, pts: [], lastT: fr.t });
      const rec = trajMap.get(key);
      if (fr.t - rec.lastT > 0.25) rec.pts.push(null);
      rec.lastT = fr.t;
      rec.pts.push(coord(e.x, e.y, e.z, fr));
    }
    if (fr.boss) bossPts.push(coord(fr.boss.x, fr.boss.y, fr.boss.z, fr));
  }
  if (bossPts.length > 1) {
    trajMap.set('__boss__', { kind: 'boss', pts: bossPts, lastT: 0 });
  }

  const kindCounts = new Map();
  const startTips = [];
  const endTips = [];

  for (const [, rec] of trajMap) {
    const segs = splitTubeSegments(rec.pts);
    if (!segs.length) continue;
    kindCounts.set(rec.kind, (kindCounts.get(rec.kind) || 0) + segs.length);
    if (hiddenKinds.has(rec.kind)) continue;
    const col = COL[rec.kind] ?? COL.enemy;
    const isBoss = rec.kind === 'boss';
    const radius = isBoss ? 1.35 : rec.kind === 'frigate' ? 1.45 : 0.75;
    for (const pts of segs) {
      let cpts = pts.length > 100 ? pts.filter((_, i) => i % 2 === 0) : pts;
      if (cpts[cpts.length - 1] !== pts[pts.length - 1]) cpts = [...cpts, pts[pts.length - 1]];
      if (cpts.length < 2) continue;
      const tubSegs = Math.min(220, Math.max(12, Math.floor(cpts.length / 2)));
      const radSegs = 7;
      const geo = applyTubeTemporalGradient(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cpts), tubSegs, radius, radSegs, false),
        col,
        tubSegs,
        radSegs
      );
      const tube = new THREE.Mesh(
        geo,
        applyAbDimming(
          new THREE.MeshStandardMaterial({
            color: 0xffffff,
            vertexColors: true,
            emissive: col,
            emissiveIntensity: isBoss ? 0.22 : 0.14,
            roughness: 0.42,
            metalness: 0.12,
            transparent: true,
            opacity: isBoss ? 0.88 : 0.82,
            clippingPlanes: clipPlanes,
          }),
          abUniforms
        )
      );
      group.add(tube);
      startTips.push({ pos: cpts[0], color: col });
      endTips.push({ pos: cpts[cpts.length - 1], color: col });
    }
  }
  addStartEndMarkers(group, startTips, endTips, clipPlanes, abUniforms);
  const kindLegend = [...kindCounts.entries()].map(([kind, count]) => ({
    kind,
    count,
    color: '#' + (COL[kind] ?? COL.enemy).toString(16).padStart(6, '0'),
  }));
  return { group, kindLegend };
}

function buildNeedlesLayer(frames, coord, clipPlanes, abUniforms = null) {
  const group = new THREE.Group();
  group.name = 'needles';
  const byId = new Map();
  for (const fr of frames) {
    for (const b of fr.bolts) {
      if (b.fp) continue;
      if (!byId.has(b.id)) byId.set(b.id, { pts: [], life: -1 });
      const rec = byId.get(b.id);
      if (b.life < rec.life - 0.2) rec.pts.push(null);
      rec.life = b.life;
      rec.pts.push(coord(b.x, b.y, b.z, fr));
    }
  }
  const vts = [];
  for (const [, rec] of byId) {
    let cur = [];
    const flush = () => {
      for (let i = 1; i < cur.length; i++) {
        vts.push(cur[i - 1].x, cur[i - 1].y, cur[i - 1].z, cur[i].x, cur[i].y, cur[i].z);
      }
      cur = [];
    };
    for (const p of rec.pts) {
      if (!p) flush();
      else cur.push(p);
    }
    flush();
  }
  if (vts.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(vts, 3));
    group.add(
      new THREE.LineSegments(
        geo,
        applyAbDimming(
          new THREE.LineBasicMaterial({
            color: COL.bolt,
            transparent: true,
            opacity: 0.85,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            clippingPlanes: clipPlanes,
          }),
          abUniforms
        )
      )
    );
  }
  return group;
}

function buildBeamMeshForWindow(winFrames, beamIdx, repere, bindings, isFire, clipPlanes, abUniforms = null) {
  const pos = [];
  const idx = [];
  let n = 0;
  for (const fr of winFrames) {
    const bm = fr.beams[beamIdx];
    if (!bm) continue;
    const s = projectPoint(bm.ox, bm.oy, bm.oz, fr, repere, bindings);
    const e = projectPoint(bm.tx, bm.ty, bm.tz, fr, repere, bindings);
    if (!s || !e) continue;
    pos.push(s.nx * HW, s.ny * HH, fr.t * TS, e.nx * HW, e.ny * HH, fr.t * TS);
    n += 2;
  }
  if (n < 4) return null;
  for (let r = 0; r < n / 2 - 1; r++) {
    const a = r * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  return new THREE.Mesh(
    geo,
    applyAbDimming(
      new THREE.MeshBasicMaterial({
        color: isFire ? COL.beam : COL.tele,
        transparent: true,
        opacity: isFire ? 0.42 : 0.16,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: isFire ? THREE.AdditiveBlending : THREE.NormalBlending,
        clippingPlanes: clipPlanes,
      }),
      abUniforms
    )
  );
}

function buildBeamsLayers(frames, repere, bindings, clipPlanes, abUniforms = null) {
  const veilsGroup = new THREE.Group();
  veilsGroup.name = 'veils';
  const teleGroup = new THREE.Group();
  teleGroup.name = 'tele';

  const windows = [];
  let cur = null;
  for (const fr of frames) {
    if (fr.beamCode > 0) {
      if (!cur || cur.code !== fr.beamCode) {
        if (cur) windows.push(cur);
        cur = { code: fr.beamCode, frames: [] };
      }
      cur.frames.push(fr);
    } else if (cur) {
      windows.push(cur);
      cur = null;
    }
  }
  if (cur) windows.push(cur);

  for (const win of windows) {
    const isFire = win.code === 2;
    const maxBeams = Math.max(...win.frames.map((f) => f.beams.length), 0);
    for (let bi = 0; bi < maxBeams; bi++) {
      const mesh = buildBeamMeshForWindow(win.frames, bi, repere, bindings, isFire, clipPlanes, abUniforms);
      if (mesh) (isFire ? veilsGroup : teleGroup).add(mesh);
    }
  }
  return { veilsGroup, teleGroup };
}

function buildShipRibbonLayer(frames, coord, clipPlanes, abUniforms = null) {
  const g = new THREE.Group();
  g.name = 'ship';
  const pts = frames.map((fr) => coord(fr.ship.x, fr.ship.y, fr.ship.z, fr)).filter(Boolean);
  if (pts.length > 1) {
    const tubSegs = Math.min(400, pts.length);
    const radSegs = 6;
    const geo = applyTubeTemporalGradient(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), tubSegs, 0.5, radSegs, false),
      COL.ship,
      tubSegs,
      radSegs,
      0.4
    );
    g.add(
      new THREE.Mesh(
        geo,
        applyAbDimming(
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            vertexColors: true,
            transparent: true,
            opacity: 0.9,
            clippingPlanes: clipPlanes,
          }),
          abUniforms
        )
      )
    );
  }
  return g;
}

function collectObstacleCrossings(frames, obsCfg) {
  const active = new Map();
  const crossings = [];
  for (const fr of frames) {
    const seenKeys = new Set();
    for (const o of fr.obstacles || []) {
      const isRig = o.kind === 'oilrig';
      const zTol = isRig ? obsCfg.oilrigSpanMargin?.marginZ ?? 1.4 : obsCfg.bridgeHalfZMargin?.value ?? 1.2;
      if (Math.abs(o.z) > o.halfZ + zTol) continue;
      const key = `${o.kind}:${o.x.toFixed(1)}`;
      seenKeys.add(key);
      const cur = active.get(key);
      if (cur && fr.t - cur.tEnd <= 0.25) {
        cur.tEnd = fr.t;
        if (Math.abs(o.z) < Math.abs(cur.bestObs.z)) {
          cur.bestFr = fr;
          cur.bestObs = o;
        }
      } else {
        if (cur) crossings.push(cur);
        active.set(key, { tStart: fr.t, tEnd: fr.t, bestFr: fr, bestObs: o });
      }
    }
    for (const [key, rec] of active) {
      if (!seenKeys.has(key) && fr.t - rec.tEnd > 0.25) {
        crossings.push(rec);
        active.delete(key);
      }
    }
  }
  for (const rec of active.values()) crossings.push(rec);
  return crossings;
}

function buildObstaclesLayer(frames, repere, bindings, clipPlanes, abUniforms = null) {
  const g = new THREE.Group();
  g.name = 'obstacles';
  const obsCfg = bindings.obstacles || {};
  const crossings = collectObstacleCrossings(frames, obsCfg);
  const boxes = [];

  for (const c of crossings) {
    const fr = c.bestFr;
    const o = c.bestObs;
    const isRig = o.kind === 'oilrig';
    const zProj = repere === 'ndc' ? Math.min(-0.8, o.z) : o.z;
    const sz = Math.max(0.55, (c.tEnd - c.tStart + 0.05) * TS);
    const zc = ((c.tStart + c.tEnd) / 2) * TS;

    const deckSpan = isRig ? o.spanX + (obsCfg.oilrigSpanMargin?.marginX ?? 1.4) : bindings.w2;
    const pL = projectPoint(o.x - deckSpan, o.y + o.deckY, zProj, fr, repere, bindings);
    const pR = projectPoint(o.x + deckSpan, o.y + o.deckY, zProj, fr, repere, bindings);
    const deckH = 1.4;
    let deckBot = null;
    if (pL && pR) {
      const w = Math.max(1, Math.abs(pR.nx - pL.nx) * HW);
      const cx = ((pL.nx + pR.nx) / 2) * HW;
      const cy = pL.ny * HH;
      deckBot = cy - deckH * 0.5;
      boxes.push({ x: cx, y: cy, z: zc, sx: w, sy: deckH, sz });
    }
    for (const side of [-1, 1]) {
      const px = o.x + side * o.spanX;
      const pBot = projectPoint(px, o.y + bindings.by.min, zProj, fr, repere, bindings);
      const pTop = projectPoint(px, o.y + o.deckY, zProj, fr, repere, bindings);
      if (!pBot || !pTop) continue;
      const yBot = pBot.ny * HH;
      const yTop = deckBot !== null ? deckBot - 0.02 : pTop.ny * HH;
      const h = Math.max(0.6, yTop - yBot);
      const colW = isRig ? 1.8 : 2.1;
      boxes.push({ x: pTop.nx * HW, y: yBot + h * 0.5, z: zc, sx: colW, sy: h, sz });
    }
  }
  if (!boxes.length) return g;
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mat = applyAbDimming(
    new THREE.MeshStandardMaterial({
      color: COL.obstacle,
      emissive: COL.obstacle,
      emissiveIntensity: 0.25,
      roughness: 0.45,
      transparent: true,
      opacity: 0.72,
      clippingPlanes: clipPlanes,
    }),
    abUniforms
  );
  const inst = new THREE.InstancedMesh(geo, mat, boxes.length);
  const m4 = new THREE.Matrix4();
  boxes.forEach((b, idx) => {
    m4.makeScale(b.sx, b.sy, b.sz);
    m4.setPosition(b.x, b.y, b.z);
    inst.setMatrixAt(idx, m4);
  });
  inst.instanceMatrix.needsUpdate = true;
  g.add(inst);
  return g;
}

function lerpRGB(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function buildVoxelsLayer(grid, threshold, clipPlanes, abUniforms = null) {
  const g = new THREE.Group();
  g.name = 'voxels';
  const { dens, Rx, Ry, Rt, cellT } = grid;
  const list = [];
  for (let k = 0; k < Rt; k++) {
    for (let j = 0; j < Ry; j++) {
      for (let i = 0; i < Rx; i++) {
        const d = dens[(k * Ry + j) * Rx + i];
        if (d >= threshold) list.push({ i, j, k, d });
      }
    }
  }
  if (!list.length) return g;
  list.sort((a, b) => b.d - a.d);
  const kept = list.slice(0, ST4D_VIEW.maxVoxelInstances);
  const geo = new THREE.BoxGeometry(((2 * HW) / Rx) * 0.92, ((2 * HH) / Ry) * 0.92, cellT * TS * 0.92);
  const mat = applyAbDimming(
    new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      clippingPlanes: clipPlanes,
    }),
    abUniforms
  );
  const inst = new THREE.InstancedMesh(geo, mat, kept.length);
  const m4 = new THREE.Matrix4();
  const col = new THREE.Color();
  const ramp = [
    [0.16, 0.78, 0.35],
    [0.95, 0.75, 0.16],
    [0.92, 0.3, 0.18],
  ];
  const maxD = kept[0].d || 1;
  kept.forEach((v, idx) => {
    const nx = -1 + ((v.i + 0.5) / Rx) * 2;
    const ny = -1 + ((v.j + 0.5) / Ry) * 2;
    m4.makeTranslation(nx * HW, ny * HH, (v.k + 0.5) * cellT * TS);
    inst.setMatrixAt(idx, m4);
    const u = Math.min(1, (v.d - threshold) / Math.max(1, maxD - threshold));
    const c = u < 0.5 ? lerpRGB(ramp[0], ramp[1], u * 2) : lerpRGB(ramp[1], ramp[2], (u - 0.5) * 2);
    inst.setColorAt(idx, col.setRGB(c[0], c[1], c[2]));
  });
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  g.add(inst);
  return g;
}

function buildSafesLayer(grid, clipPlanes, abUniforms = null) {
  const g = new THREE.Group();
  g.name = 'safes';
  const top = grid.safes.slice(0, 40);
  if (!top.length) return g;
  const { Rx, Ry, cellT } = grid;
  const geo = new THREE.BoxGeometry(((2 * HW) / Rx) * 0.9, ((2 * HH) / Ry) * 0.9, 1);
  const mat = applyAbDimming(
    new THREE.MeshBasicMaterial({
      color: COL.safe,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      clippingPlanes: clipPlanes,
    }),
    abUniforms
  );
  const inst = new THREE.InstancedMesh(geo, mat, top.length);
  const m4 = new THREE.Matrix4();
  top.forEach((s, idx) => {
    const nx = -1 + ((s.i + 0.5) / Rx) * 2;
    const ny = -1 + ((s.j + 0.5) / Ry) * 2;
    const zc = ((s.k0 + s.k1) / 2) * cellT * TS;
    const len = Math.max(1, (s.k1 - s.k0) * cellT * TS);
    m4.makeScale(1, 1, len);
    m4.setPosition(nx * HW, ny * HH, zc);
    inst.setMatrixAt(idx, m4);
  });
  inst.instanceMatrix.needsUpdate = true;
  g.add(inst);
  return g;
}

/** Builds all ST4D named layer groups inside a root group with shared GPU clipping planes. */
export function buildSt4dSceneGroup({ frames, grid, repere, bindings, threshold, clipPlanes, hiddenKinds, abUniforms = null }) {
  const runT = frames[frames.length - 1]?.t || 1;
  const p2Frame = frames.find((f) => f.phase === 2);
  const root = new THREE.Group();
  const coord = (x, y, z, fr) => {
    const p = projectPoint(x, y, z, fr, repere, bindings);
    if (!p) return null;
    if (repere === 'ndc' && (Math.abs(p.nx) > 1.12 || Math.abs(p.ny) > 1.12)) return null;
    return new THREE.Vector3(p.nx * HW, p.ny * HH, fr.t * TS);
  };

  const { veilsGroup, teleGroup } = buildBeamsLayers(frames, repere, bindings, clipPlanes, abUniforms);
  const { group: tubesGroup, kindLegend } = buildEnemyTubesLayer(frames, coord, clipPlanes, hiddenKinds, abUniforms);
  const layers = {
    envelope: buildEnvelopeGroup(runT, bindings, clipPlanes, p2Frame ? p2Frame.t : null, abUniforms),
    tubes: tubesGroup,
    obstacles: buildObstaclesLayer(frames, repere, bindings, clipPlanes, abUniforms),
    needles: buildNeedlesLayer(frames, coord, clipPlanes, abUniforms),
    veils: veilsGroup,
    tele: teleGroup,
    voxels: buildVoxelsLayer(grid, threshold, clipPlanes, abUniforms),
    safes: buildSafesLayer(grid, clipPlanes, abUniforms),
    ship: buildShipRibbonLayer(frames, coord, clipPlanes, abUniforms),
  };
  Object.values(layers).forEach((l) => root.add(l));
  return { root, layers, kindLegend };
}

/** Disposes geometries, materials, and textures on a Three.js object subtree. */
export function disposeSubtree(obj) {
  if (!obj) return;
  obj.traverse((o) => {
    o.geometry?.dispose?.();
    if (o.material) {
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) {
        m.map?.dispose?.();
        m.dispose?.();
      }
    }
  });
}
