import * as THREE from 'three';
import { ST4D_VIEW, projectPoint, getObstacleBoxes } from './st4dModel.js';
import { buildPaddedSmoothedField, extractSurfaceNetsGeometry } from './st4dIsosurface.js';
import { buildGiProbesDraftLayer } from './st4dGiProbesDraft.js';
import { buildPvsVisibilityLayer } from './st4dVisibilityLayer.js';

const { timeUnitsPerSecond: TS, hw: HW, hh: HH, colors: COL } = ST4D_VIEW;

function applyAbDimming(mat, abUniforms, fresnelCfg = null) {
  if (!abUniforms && !fresnelCfg) return mat;
  mat.transparent = true;
  const cacheKey = `${abUniforms ? 'ab1' : 'ab0'}-${fresnelCfg ? 'fr1' : 'fr0'}-v3`;
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSt4dWorldPos;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 _st4dPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          _st4dPos = instanceMatrix * _st4dPos;
        #endif
        vSt4dWorldPos = (modelMatrix * _st4dPos).xyz;`
      );
    if (abUniforms) {
      shader.uniforms.uRangeMinZ = abUniforms.uRangeMinZ;
      shader.uniforms.uRangeMaxZ = abUniforms.uRangeMaxZ;
      shader.uniforms.uOutFactor = abUniforms.uOutFactor;
    }
    if (fresnelCfg) {
      shader.uniforms.uFresnelCore = { value: fresnelCfg.coreAlpha };
      shader.uniforms.uFresnelRim = { value: fresnelCfg.rimAlpha };
      shader.uniforms.uFresnelPow = { value: fresnelCfg.power };
      shader.uniforms.uContours = abUniforms?.uContours ?? { value: 1 };
      shader.uniforms.uContourStepZ = { value: fresnelCfg.stepZ ?? TS * 2.0 };
      shader.uniforms.uContourStepY = { value: fresnelCfg.stepY ?? 3.0 };
      shader.uniforms.uContourAlpha = { value: fresnelCfg.contourAlpha ?? 0.42 };
      shader.uniforms.uContourColor = { value: new THREE.Color(fresnelCfg.contourColor ?? 0xffffff) };
    }
    const abDecl = abUniforms
      ? 'uniform float uRangeMinZ;\nuniform float uRangeMaxZ;\nuniform float uOutFactor;\n'
      : '';
    const frDecl = fresnelCfg
      ? `uniform float uFresnelCore;\nuniform float uFresnelRim;\nuniform float uFresnelPow;
        uniform float uContours;\nuniform float uContourStepZ;\nuniform float uContourStepY;
        uniform float uContourAlpha;\nuniform vec3 uContourColor;\n`
      : '';
    const frFrag = fresnelCfg
      ? `float _st4dNdotV = clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
        gl_FragColor.a *= mix(uFresnelCore, uFresnelRim, pow(1.0 - _st4dNdotV, uFresnelPow));
        if (uContours > 0.5) {
          float _pz = vSt4dWorldPos.z / uContourStepZ;
          float _py = vSt4dWorldPos.y / uContourStepY;
          float _dz = abs(fract(_pz - 0.5) - 0.5) / max(fwidth(_pz), 1e-4);
          float _dy = abs(fract(_py - 0.5) - 0.5) / max(fwidth(_py), 1e-4);
          float _ribZ = 1.0 - smoothstep(0.0, 1.35, _dz);
          float _ribY = 1.0 - smoothstep(0.0, 1.15, _dy);
          float _sil = 1.0 - smoothstep(0.05, 0.24, _st4dNdotV);
          float _c = max(_sil * 0.92, max(_ribZ * 0.78, _ribY * 0.45));
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uContourColor, _c * 0.78);
          gl_FragColor.a = clamp(gl_FragColor.a + _c * uContourAlpha, 0.0, 0.92);
        }\n`
      : '';
    const abFrag = abUniforms
      ? `if (vSt4dWorldPos.z < uRangeMinZ || vSt4dWorldPos.z > uRangeMaxZ) {
          gl_FragColor.a *= uOutFactor;
          gl_FragColor.rgb *= mix(0.28, 1.0, uOutFactor);
        }\n`
      : '';
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSt4dWorldPos;\n${abDecl}${frDecl}`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>\n${frFrag}${abFrag}`);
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
      applyAbDimming(
        new THREE.LineBasicMaterial({
          color: 0xfbbf24,
          transparent: true,
          opacity: 0.75,
          clippingPlanes: clipPlanes,
        }),
        abUniforms
      )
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

function collectObstacleCrossings(frames, bindings) {
  const shipCz = bindings.shipObb?.cz ?? -0.97;
  const shipHz = bindings.shipObb?.hz ?? 2.77;
  const active = new Map();
  const crossings = [];
  for (const fr of frames) {
    const seenKeys = new Set();
    for (const o of fr.obstacles || []) {
      for (const box of getObstacleBoxes(o, bindings)) {
        if (Math.abs(box.cz - shipCz) > box.hz + shipHz) continue;
        const key = `${o.kind}:${o.x.toFixed(1)}:${box.part}:${(box.cx - o.x).toFixed(1)}:${(box.cz - o.z).toFixed(1)}`;
        seenKeys.add(key);
        const cur = active.get(key);
        if (cur && fr.t - cur.tEnd <= 0.25) {
          cur.tEnd = fr.t;
          if (Math.abs(box.cz - shipCz) < Math.abs(cur.bestBox.cz - shipCz)) {
            cur.bestFr = fr;
            cur.bestBox = box;
          }
        } else {
          if (cur) crossings.push(cur);
          active.set(key, { tStart: fr.t, tEnd: fr.t, bestFr: fr, bestBox: box });
        }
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
  const crossings = collectObstacleCrossings(frames, bindings);
  const boxes = [];

  for (const c of crossings) {
    const fr = c.bestFr;
    const b = c.bestBox;
    const zProj = repere === 'ndc' ? Math.min(-0.8, b.cz) : b.cz;
    const sz = Math.max(0.55, (c.tEnd - c.tStart + 0.05) * TS);
    const zc = ((c.tStart + c.tEnd) / 2) * TS;

    const pMin = projectPoint(b.cx - b.hx, b.cy - b.hy, zProj, fr, repere, bindings);
    const pMax = projectPoint(b.cx + b.hx, b.cy + b.hy, zProj, fr, repere, bindings);
    if (!pMin || !pMax) continue;
    const sx = Math.max(0.8, Math.abs(pMax.nx - pMin.nx) * HW);
    const sy = Math.max(0.6, Math.abs(pMax.ny - pMin.ny) * HH);
    const cx = ((pMin.nx + pMax.nx) / 2) * HW;
    const cy = ((pMin.ny + pMax.ny) / 2) * HH;
    boxes.push({ x: cx, y: cy, z: zc, sx, sy, sz });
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

function makeIsoMaterial(colorHex, emissiveHex, emissiveIntensity, clipPlanes, abUniforms, fresnelCfg) {
  return applyAbDimming(
    new THREE.MeshStandardMaterial({
      color: colorHex,
      emissive: emissiveHex,
      emissiveIntensity,
      roughness: 0.36,
      metalness: 0.08,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      side: THREE.FrontSide,
      clippingPlanes: clipPlanes,
    }),
    abUniforms,
    fresnelCfg
  );
}

function buildVoxelsLayer(grid, threshold, clipPlanes, abUniforms = null) {
  const g = new THREE.Group();
  g.name = 'voxels';
  const { dens, Rx, Ry, Rt, cellT } = grid;
  const padded = buildPaddedSmoothedField(dens, Rx, Ry, Rt, 1, 2, 'max');
  const bounds = { rx: Rx, ry: Ry, rt: Rt, hw: HW, hh: HH, cellT, ts: TS };
  const isoOuter = Math.max(0.45, threshold * 0.55);
  const isoInner = Math.max(isoOuter + 0.85, isoOuter * 2.1);

  const outerGeo = extractSurfaceNetsGeometry(padded, isoOuter, bounds, 1);
  if (outerGeo) {
    const outerMat = makeIsoMaterial(0xf59e0b, 0xd97706, 0.34, clipPlanes, abUniforms, {
      coreAlpha: 0.14,
      rimAlpha: 0.58,
      power: 1.5,
      stepZ: TS * 1.5,
      stepY: 2.5,
      contourAlpha: 0.42,
      contourColor: 0xfde68a,
    });
    const outerMesh = new THREE.Mesh(outerGeo, outerMat);
    outerMesh.renderOrder = 2;
    g.add(outerMesh);
  }

  const innerGeo = extractSurfaceNetsGeometry(padded, isoInner, bounds, 1);
  if (innerGeo) {
    const innerMat = makeIsoMaterial(0xef4444, 0xdc2626, 0.48, clipPlanes, abUniforms, {
      coreAlpha: 0.4,
      rimAlpha: 0.86,
      power: 1.3,
      stepZ: TS * 1.5,
      stepY: 2.5,
      contourAlpha: 0.36,
      contourColor: 0xfca5a5,
    });
    const innerMesh = new THREE.Mesh(innerGeo, innerMat);
    innerMesh.renderOrder = 3;
    g.add(innerMesh);
  }
  return g;
}

function buildSafesLayer(grid, clipPlanes, abUniforms = null) {
  const g = new THREE.Group();
  g.name = 'safes';
  if (!grid.safeField) return g;
  const { safeField, Rx, Ry, Rt, cellT } = grid;
  const padded = buildPaddedSmoothedField(safeField, Rx, Ry, Rt, 1, 2, 'min');
  const bounds = { rx: Rx, ry: Ry, rt: Rt, hw: HW, hh: HH, cellT, ts: TS };
  const geo = extractSurfaceNetsGeometry(padded, 0.5, bounds, 1);
  if (!geo) return g;

  const mat = makeIsoMaterial(COL.safe, 0x15803d, 0.28, clipPlanes, abUniforms, {
    coreAlpha: 0.03,
    rimAlpha: 0.46,
    power: 2.2,
    stepZ: TS * 2.0,
    stepY: 3.0,
    contourAlpha: 0.44,
    contourColor: 0x86efac,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 1;
  g.add(mesh);
  return g;
}

/** Builds all ST4D named layer groups inside a root group with shared GPU clipping planes. */
export function buildSt4dSceneGroup({
  level = 1,
  frames,
  grid,
  repere,
  bindings,
  threshold,
  clipPlanes,
  hiddenKinds,
  abUniforms = null,
  includePvs = false,
}) {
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
  const { group: tubesGroup, kindLegend } = buildEnemyTubesLayer(
    frames,
    coord,
    clipPlanes,
    hiddenKinds,
    abUniforms
  );
  const giDraft = buildGiProbesDraftLayer({
    level,
    frames,
    repere,
    bindings,
    clipPlanes,
    abUniforms,
    applyAbDimming,
  });
  let pvsGroup;
  let pvsCounts = { useful: 0, secondary: 0, dead: 0, totalEntities: 0, wastedTris: 0, totalTris: 0 };
  if (includePvs) {
    const builtPvs = buildPvsVisibilityLayer({
      level,
      frames,
      repere,
      bindings,
      clipPlanes,
      abUniforms,
      applyAbDimming,
    });
    pvsGroup = builtPvs.group;
    pvsCounts = builtPvs.counts;
  } else {
    pvsGroup = new THREE.Group();
    pvsGroup.name = 'pvsVisibility';
  }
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
    giProbes: giDraft.group,
    giBvhDebug: giDraft.bvhDebugGroup,
    pvsVisibility: pvsGroup,
  };
  Object.values(layers).forEach((l) => root.add(l));
  return { root, layers, kindLegend, giProbeCounts: giDraft.counts, pvsCounts };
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
    o.dispose?.();
  });
}
