// @ts-check
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { projectBoxCornersLight } from '../core/shadowFrustumObb.js';

const BOSS_HORIZON_FADE_START_M = 240;
const BOSS_HORIZON_FADE_SPAN_M = 66;
const BOA_MAX_INSTANCES = 20;
const [_tmpMat4, _localMat4, _basisMat4, _heroBaseMat4, _heroTransMat4] = [
  /* @__PURE__ */ new THREE.Matrix4(),
  /* @__PURE__ */ new THREE.Matrix4(),
  /* @__PURE__ */ new THREE.Matrix4(),
  /* @__PURE__ */ new THREE.Matrix4(),
  /* @__PURE__ */ new THREE.Matrix4(),
];
const [_scaleVec, _posVec, _quat, _euler] = [
  /* @__PURE__ */ new THREE.Vector3(),
  /* @__PURE__ */ new THREE.Vector3(),
  /* @__PURE__ */ new THREE.Quaternion(),
  /* @__PURE__ */ new THREE.Euler(),
];
const MAT_KEY_IDX = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14];
const triCount = (g) => Math.round((g.index ? g.index.count : g.attributes.position.count) / 3);

/**
 * Computes smooth cubic horizon fade `[0, 1]` for distant bosses beyond `240 m` (`-worldZ`).
 * @param {number} worldZ - Boss world Z coordinate (`m`).
 * @returns {number} Shadow opacity fade multiplier in `[0, 1]`.
 */
export function computeBossHorizonFade(worldZ) {
  const t = clamp((Math.max(0, -worldZ) - BOSS_HORIZON_FADE_START_M) / BOSS_HORIZON_FADE_SPAN_M, 0, 1);
  return 1.0 - t * t * (3 - 2 * t);
}
function appendGeo(geo, pos, idx, p, r, vOff) {
  if (r) _localMat4.makeRotationFromEuler(_euler.set(r[0], r[1], r[2]));
  else _localMat4.identity();
  if (p) _localMat4.setPosition(p[0], p[1], p[2]);
  const pa = geo.attributes.position;
  for (let i = 0; i < pa.count; i++) {
    _posVec.fromBufferAttribute(pa, i).applyMatrix4(_localMat4);
    pos.push(_posVec.x, _posVec.y, _posVec.z);
  }
  for (let i = 0; i < geo.index.count; i++) idx.push(geo.index.getX(i) + vOff);
  const next = vOff + pa.count;
  geo.dispose();
  return next;
}
function buildProxyGeo(pos, idx) {
  const geo = new THREE.BufferGeometry().setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(pos), 3)
  );
  geo.setIndex(new THREE.BufferAttribute(new Uint16Array(idx), 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}
/**
 * Builds an inset merged box proxy `BufferGeometry` from `autoHitboxes.armor` for fast shadow-map casting.
 * @param {any} autoHitboxes - Boss hitbox descriptor (`armor` boxes).
 * @param {string | null | undefined} nodeKey - Optional bone/node filter (`'carrierHull'`, `'hullRig'`, etc.).
 * @param {number} [inset=0.9] - Half-extent scale inset to avoid shadow self-acne.
 * @returns {THREE.BufferGeometry | null} Merged proxy geometry or `null` if no matching boxes exist.
 */
export function buildShadowProxyFromAutoHitboxes(autoHitboxes, nodeKey, inset = 0.9) {
  const boxes = (autoHitboxes?.armor || []).filter((b) => !nodeKey || b.nodeKey === nodeKey);
  if (!boxes.length) return null;
  const [pos, idx] = [[], []];
  let v = 0;
  for (const b of boxes) {
    const g = new THREE.BoxGeometry(
      Math.max(0.2, b.hx * 2 * inset),
      Math.max(0.2, b.hy * 2 * inset),
      Math.max(0.2, b.hz * 2 * inset)
    );
    v = appendGeo(g, pos, idx, [b.lx, b.ly, b.lz], b.rotZ ? [0, 0, b.rotZ] : null, v);
  }
  return buildProxyGeo(pos, idx);
}
const IRON_BOXES = [
  17.4, 8, 34, 0, 4, 2, 9.2, 6.6, 12.5, 0, 3.5, -19.5, 5, 5.2, 12, 3.2, 11.1, 16.5, 3.6, 3.8, 6.4, 3.2, 15.6, 16,
];
/**
 * Builds the Sector 1 Iron Bastion carrier shadow proxy geometry (prefers `autoHitboxes`, falls back to `IRON_BOXES`).
 * @param {any} [boss=null] - Optional Iron Bastion boss instance.
 * @returns {THREE.BufferGeometry} Merged shadow caster geometry.
 */
export function buildIronBastionShadowProxyGeometry(boss = null) {
  const auto = buildShadowProxyFromAutoHitboxes(boss?.autoHitboxes, 'carrierHull', 0.9);
  if (auto) return auto;
  const [pos, idx] = [[], []];
  let v = 0;
  for (let i = 0; i < IRON_BOXES.length; i += 6) {
    const b = IRON_BOXES;
    v = appendGeo(
      new THREE.BoxGeometry(b[i], b[i + 1], b[i + 2]),
      pos,
      idx,
      [b[i + 3], b[i + 4], b[i + 5]],
      null,
      v
    );
  }
  appendGeo(new THREE.CylinderGeometry(0.22, 0.44, 5.6, 6, 1, false), pos, idx, [3.2, 20.4, 17], null, v);
  return buildProxyGeo(pos, idx);
}
const GOLIATH_BOXES = [8.6, 7.6, 13.8, 0, 0, 1.5, 20.5, 1.9, 2.9, 0, 0, 0, 1.9, 16.6, 2.9, 0, 0, 0];
const GOLIATH_PODS = [-9.5, 0, 9.5, 0, 0, 7.2, 0, -5.8];
/**
 * Builds the Sector 2 Goliath gunship shadow proxy geometry (prefers `autoHitboxes`, falls back to `GOLIATH_BOXES`/`GOLIATH_PODS`).
 * @param {any} [boss=null] - Optional Goliath boss instance.
 * @returns {THREE.BufferGeometry} Merged shadow caster geometry.
 */
export function buildGoliathShadowProxyGeometry(boss = null) {
  const auto = buildShadowProxyFromAutoHitboxes(boss?.autoHitboxes, 'hullRig', 0.9);
  if (auto) return auto;
  const [pos, idx] = [[], []];
  let v = 0;
  for (let i = 0; i < GOLIATH_BOXES.length; i += 6) {
    const b = GOLIATH_BOXES;
    v = appendGeo(
      new THREE.BoxGeometry(b[i], b[i + 1], b[i + 2]),
      pos,
      idx,
      [b[i + 3], b[i + 4], b[i + 5]],
      null,
      v
    );
  }
  for (const s of [0.25, 0.75, -0.25, -0.75]) {
    const a = Math.PI * s;
    v = appendGeo(
      new THREE.BoxGeometry(10.2, 0.75, 2.6),
      pos,
      idx,
      [Math.cos(a) * 7.6, Math.sin(a) * 7.6, 0.1],
      [0, 0, a],
      v
    );
  }
  for (let i = 0; i < GOLIATH_PODS.length; i += 2) {
    const g = new THREE.CylinderGeometry(2.05, 2.35, 3.9, 6, 1, false);
    v = appendGeo(g, pos, idx, [GOLIATH_PODS[i], GOLIATH_PODS[i + 1], 0], [Math.PI / 2, 0, 0], v);
  }
  return buildProxyGeo(pos, idx);
}
/**
 * Builds a unit Z-aligned 8-sided cylinder proxy geometry instanced for Sector 3 Mecha-Boa head/spine segments.
 * @returns {THREE.BufferGeometry} Reusable segment proxy geometry.
 */
export function buildBoaShadowProxyGeometry() {
  const geo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, false).rotateX(Math.PI / 2);
  const clean = new THREE.BufferGeometry().setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(geo.attributes.position.array), 3)
  );
  if (geo.index) clean.setIndex(new THREE.BufferAttribute(new Uint16Array(geo.index.array), 1));
  geo.dispose();
  clean.computeBoundingSphere();
  return clean;
}
function fitBossOrthoCamera(cam, basis, p, plateauY, spanU, spanV, mapSize) {
  const [texelU, texelV, camZ] = [spanU / Math.max(1, mapSize), spanV / Math.max(1, mapSize), p.zMax + 2.5];
  const [uM, vM] = [(p.uMin + p.uMax) * 0.5, (p.vMin + p.vMax) * 0.5];
  const rayDrop = Math.max(4, p.maxY - plateauY) / Math.max(0.25, basis.zBack.y);
  cam.position.set(0, 0, 0).addScaledVector(basis.uRight, Math.floor(uM / texelU) * texelU);
  cam.position.addScaledVector(basis.vUp, Math.floor(vM / texelV) * texelV).addScaledVector(basis.zBack, camZ);
  cam.quaternion.setFromRotationMatrix(_basisMat4.makeBasis(basis.uRight, basis.vUp, basis.zBack));
  Object.assign(cam, { left: -spanU * 0.5, right: spanU * 0.5, top: spanV * 0.5, bottom: -spanV * 0.5 });
  cam.near = 1;
  cam.far = Math.max(24, camZ - (p.zMin - rayDrop - 3));
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return { texelU, texelV };
}
function composeBoaHead(parts) {
  const sk = parts?.skull;
  if (sk) {
    const [ju, jl] = [parts.upperJaw || sk, parts.lowerJaw || sk];
    const [mnZ, mxZ] = [
      Math.min(sk.lz - sk.hz, ju.lz - ju.hz, jl.lz - jl.hz),
      Math.max(sk.lz + sk.hz, ju.lz + ju.hz, jl.lz + jl.hz),
    ];
    _posVec.set(sk.lx, sk.ly, (mnZ + mxZ) * 0.5);
    _scaleVec.set(
      Math.max(sk.hx, ju.hx, jl.hx) * 0.9,
      Math.max(sk.hy, ju.hy, jl.hy) * 0.9,
      Math.max(1, (mxZ - mnZ) * 0.9)
    );
  } else {
    _posVec.set(0, 0.2, 1.45);
    _scaleVec.set(2.55, 1.65, 7.2);
  }
  _localMat4.compose(_posVec, _quat.identity(), _scaleVec);
  return Math.max(_scaleVec.x, _scaleVec.z * 0.5) + 0.25;
}
function updateBoaProxyInstances(boaBoss, boaInst, basis, plateauY = 0) {
  boaBoss.root.updateWorldMatrix(true, false, true);
  const maxC = boaInst.instanceMatrix.count;
  /** @type {{ uMin: number, uMax: number, vMin: number, vMax: number, zMin: number, zMax: number, maxY?: number, minWorldZ?: number, above?: number }} */
  const st = { uMin: Infinity, uMax: -Infinity, vMin: Infinity, vMax: -Infinity, zMin: Infinity, zMax: -Infinity };
  Object.assign(st, { maxY: plateauY + 4, minWorldZ: 0, above: 0 });
  let count = 0;
  const track = (mat, pad) => {
    _posVec.setFromMatrixPosition(mat);
    if (_posVec.y + pad < plateauY - 0.5) return;
    if (++st.above === 1 || _posVec.z < st.minWorldZ) st.minWorldZ = _posVec.z;
    if (_posVec.y + pad > st.maxY) st.maxY = _posVec.y + pad;
    const [u, v, z] = [_posVec.dot(basis.uRight), _posVec.dot(basis.vUp), _posVec.dot(basis.zBack)];
    [st.uMin, st.uMax] = [Math.min(st.uMin, u - pad), Math.max(st.uMax, u + pad)];
    [st.vMin, st.vMax] = [Math.min(st.vMin, v - pad), Math.max(st.vMax, v + pad)];
    [st.zMin, st.zMax] = [Math.min(st.zMin, z - pad), Math.max(st.zMax, z + pad)];
  };
  if (boaBoss.headGroup && count < maxC) {
    boaBoss.headGroup.updateWorldMatrix(true, false, true);
    const pad = composeBoaHead(boaBoss.autoHitboxes?.boaParts);
    boaInst.setMatrixAt(count++, _tmpMat4.multiplyMatrices(boaBoss.headGroup.matrixWorld, _localMat4));
    track(_tmpMat4, pad);
  }
  const sp = boaBoss.autoHitboxes?.boaParts?.spineProto || {
    hx: 2.05 / 0.9,
    hy: 1.9 / 0.9,
    hz: 5.1 / 1.8,
    ly: 0.05,
  };
  for (const seg of boaBoss.spineSegments || []) {
    if (count >= maxC || !seg?.group) continue;
    seg.group.updateWorldMatrix(true, false, true);
    const gRad = Math.max(0.46, seg.girth ?? 0.85);
    const [sx, sy] = [sp.hx * 0.9 * gRad, sp.hy * 0.9 * gRad];
    _localMat4.compose(_posVec.set(0, sp.ly * gRad, 0), _quat.identity(), _scaleVec.set(sx, sy, sp.hz * 1.8));
    boaInst.setMatrixAt(count++, _tmpMat4.multiplyMatrices(seg.group.matrixWorld, _localMat4));
    track(_tmpMat4, Math.max(sx, sy, sp.hz * 0.55) * 0.85 + 0.25);
  }
  boaInst.count = st.above > 0 ? count : 0;
  boaInst.visible = boaInst.count > 0;
  if (boaInst.count > 0) {
    boaInst.instanceMatrix.clearUpdateRanges?.();
    boaInst.instanceMatrix.addUpdateRange?.(0, boaInst.count * 16);
    boaInst.instanceMatrix.needsUpdate = true;
  }
  return { count: boaInst.count, ...st };
}
const cacheKeyFor = (lvl, sz, py, fit, m) =>
  m && fit
    ? `${lvl}|${sz}|${Math.round(py * 100)}|${Math.round(fit.texelU * 1000)}|${Math.round(fit.texelV * 1000)}|${MAT_KEY_IDX.map((k) => Math.round(m.elements[k] * 100)).join(',')}`
    : null;

/**
 * Creates the dynamic boss & Phase 1 hero-scenery shadow-map pass (`uBossShadowMap`, `uBossShadowMatrix`).
 * Alternates between active boss proxy rendering (S1/S2 rigid hulls, S3 instanced Boa) and Z-scrolling
 * hero landmark focus (`updateHeroFocus`) using texel-snapped orthographic light frustums.
 * @param {{
 *   renderer: THREE.WebGLRenderer,
 *   depthMat: THREE.Material,
 *   basis: { uRight: THREE.Vector3, vUp: THREE.Vector3, zBack: THREE.Vector3 },
 *   fallbackTex: THREE.Texture,
 *   uniforms: Record<string, { value: any }>,
 *   createRenderTarget: (w: number, h: number, mips: boolean) => THREE.WebGLRenderTarget,
 *   buildMergedGeometry?: ((node: THREE.Object3D) => THREE.BufferGeometry | null) | null,
 * }} opts - Shadow pass dependencies.
 * @returns {{
 *   update: (cfg: Record<string, any>) => Record<string, any>,
 *   updateHeroFocus: (cfg: Record<string, any>) => Record<string, any>,
 *   fadeOutHeroFocus: (currentZ?: number, currentX?: number, currentY?: number) => Record<string, any>,
 *   deactivate: () => Record<string, any>,
 *   getHeroSlot: () => any,
 *   dispose: () => void,
 *   syncSize: (size: number) => void,
 *   getDebugState: () => Record<string, any>,
 * }} Boss/hero shadow pass controller.
 */
export function createBossShadowPass({
  renderer,
  depthMat,
  basis,
  fallbackTex,
  uniforms,
  createRenderTarget,
  buildMergedGeometry = null,
}) {
  const bossScene = Object.assign(new THREE.Scene(), {
    overrideMaterial: depthMat,
    matrixWorldAutoUpdate: false,
  });
  const bossCamera = new THREE.OrthographicCamera(-30, 30, 30, -30, 1, 100);
  const mkSlot = (geo) => {
    const mesh = Object.assign(new THREE.Mesh(geo, depthMat), {
      visible: false,
      frustumCulled: false,
      matrixAutoUpdate: false,
    });
    return { mesh, geo, tris: triCount(geo), span: Math.ceil(geo.boundingSphere.radius * 2 + 2), sourceRef: null };
  };
  const ironSlot = mkSlot(buildIronBastionShadowProxyGeometry());
  const goliathSlot = mkSlot(buildGoliathShadowProxyGeometry());
  const boaGeo = buildBoaShadowProxyGeometry();
  const boaInst = Object.assign(new THREE.InstancedMesh(boaGeo, depthMat, BOA_MAX_INSTANCES), {
    count: 0,
    visible: false,
    frustumCulled: false,
    matrixAutoUpdate: false,
  });
  boaInst.updateMatrixWorld(true);
  const boaSegTris = triCount(boaGeo);
  bossScene.add(ironSlot.mesh, goliathSlot.mesh, boaInst);

  let [renderTarget, targetSize, lastRenderKey] = [null, 0, ''];
  let [heroSlotRef, heroBakeX, heroBakeY, heroBakeZ, heroBakeKey, heroTexelU, heroTexelV, heroNOff, heroDBias] = [
    null,
    0,
    0,
    0,
    '',
    0,
    0,
    0.05,
    0.0005,
  ];
  let [heroSwitchBlend, heroLastTickMs, heroLastSpatialFade] = [1, 0, 1];
  const clearHeroCache = () => {
    [heroSlotRef, heroBakeKey, heroSwitchBlend, heroLastTickMs, heroLastSpatialFade] = [null, '', 1, 0, 1];
  };
  const disposeRt = () => {
    renderTarget?.depthTexture?.dispose?.();
    renderTarget?.dispose?.();
    renderTarget = null;
  };
  const deactivate = () => {
    lastRenderKey = '';
    clearHeroCache();
    uniforms.uBossShadowParams.value.x = 0;
    uniforms.uBossShadowMap.value = fallbackTex;
    ironSlot.mesh.visible = goliathSlot.mesh.visible = boaInst.visible = false;
    return { active: false, heroFocus: false, drawCalls: 0, triangles: 0, objects: 0, mapSize: targetSize, ms: 0 };
  };
  const ensureTarget = (size) => {
    if (size <= 0) {
      disposeRt();
      [targetSize, lastRenderKey] = [0, ''];
      clearHeroCache();
      return null;
    }
    if (renderTarget && targetSize === size) return renderTarget;
    disposeRt();
    [targetSize, lastRenderKey] = [size, ''];
    clearHeroCache();
    return (renderTarget = createRenderTarget(size, size, false));
  };
  function prepareRigid(slot, boss, nodeKey, fadeZ, lvl, py) {
    const node = boss[nodeKey];
    const useMerged = lvl <= 2 && Boolean(buildMergedGeometry);
    const sourceKey = useMerged ? node : boss.autoHitboxes;
    if (sourceKey && slot.sourceRef !== sourceKey) {
      const ag = useMerged
        ? buildMergedGeometry(node)
        : buildShadowProxyFromAutoHitboxes(boss.autoHitboxes, nodeKey, 0.9);
      if (ag) {
        ag.computeBoundingBox();
        ag.computeBoundingSphere();
        slot.geo?.dispose?.();
        slot.mesh.geometry = slot.geo = ag;
        [slot.tris, slot.span, slot.sourceRef, lastRenderKey] = [
          triCount(ag),
          Math.ceil((ag.boundingSphere?.radius || 20) * 2 + 2),
          sourceKey,
          '',
        ];
      }
    }
    node.updateWorldMatrix(true, false, true);
    const fade = computeBossHorizonFade(_posVec.setFromMatrixPosition(node.matrixWorld).z + fadeZ);
    if (fade <= 0.005) return null;
    slot.mesh.matrix.copy(node.matrixWorld);
    slot.mesh.matrixWorld.copy(node.matrixWorld);
    slot.mesh.visible = true;
    const p = projectGeoLight(slot.geo, node.matrixWorld, basis);
    const padUV = 1.4;
    const spanU = Math.max(12, Math.ceil((p.uMax - p.uMin + padUV * 2) / 2) * 2);
    const spanV = Math.max(12, Math.ceil((p.vMax - p.vMin + padUV * 2) / 2) * 2);
    const fit = fitBossOrthoCamera(bossCamera, basis, p, py, spanU, spanV, targetSize);
    return {
      fit,
      triangles: slot.tris,
      objects: 1,
      fade,
      cacheKey: cacheKeyFor(lvl, targetSize, py, fit, node.matrixWorld),
    };
  }
  function prepareActive({ level, boss, canyonBoss, boaBoss, plateauY }) {
    ironSlot.mesh.visible = goliathSlot.mesh.visible = boaInst.visible = false;
    if ((level === 1 || level >= 4) && boss?.root?.visible && boss?.carrierHull)
      return prepareRigid(ironSlot, boss, 'carrierHull', 25, 1, plateauY);
    if ((level === 2 || level >= 4) && canyonBoss?.root?.visible && canyonBoss?.hullRig)
      return prepareRigid(goliathSlot, canyonBoss, 'hullRig', 12, 2, plateauY);
    if ((level === 3 || level >= 4) && boaBoss?.root?.visible) {
      const b = updateBoaProxyInstances(boaBoss, boaInst, basis, plateauY);
      const fade = b.count > 0 ? computeBossHorizonFade(b.minWorldZ) : 0;
      if (fade <= 0.005) return null;
      const [su, sv] = [
        Math.max(12, Math.ceil((b.uMax - b.uMin + 1) / 2) * 2),
        Math.max(12, Math.ceil((b.vMax - b.vMin + 1) / 2) * 2),
      ];
      const fit = fitBossOrthoCamera(bossCamera, basis, b, plateauY, su, sv, targetSize);
      return { fit, triangles: b.count * boaSegTris, objects: b.count, fade };
    }
    return null;
  }
  const idleOrDeactivate = (preserve) =>
    preserve && heroSlotRef
      ? { active: false, heroFocus: false, drawCalls: 0, triangles: 0, objects: 0, mapSize: targetSize, ms: 0 }
      : deactivate();
  function update(cfg) {
    const { enabled, mapSize, level, boss = null, canyonBoss = null, boaBoss = null, plateauY = 0 } = cfg;
    const ok =
      enabled &&
      mapSize > 0 &&
      Boolean(
        ((level === 1 || level >= 4) && boss?.root?.visible && boss?.carrierHull) ||
        ((level === 2 || level >= 4) && canyonBoss?.root?.visible && canyonBoss?.hullRig) ||
        ((level === 3 || level >= 4) && boaBoss?.root?.visible)
      );
    if (!ok) return idleOrDeactivate(cfg.preserveHeroFocus);
    const rt = ensureTarget(mapSize);
    if (!rt) return deactivate();
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const prep = prepareActive({ level, boss, canyonBoss, boaBoss, plateauY });
    if (!prep) return idleOrDeactivate(cfg.preserveHeroFocus);
    clearHeroCache();
    if (prep.cacheKey && prep.cacheKey === lastRenderKey) {
      uniforms.uBossShadowMap.value = rt.depthTexture;
      uniforms.uBossShadowParams.value.x = prep.fade;
      return {
        active: true,
        cached: true,
        drawCalls: 0,
        triangles: 0,
        objects: prep.objects,
        mapSize: targetSize,
        ms: 0,
      };
    }
    uniforms.uBossShadowMatrix.value.multiplyMatrices(bossCamera.projectionMatrix, bossCamera.matrixWorldInverse);
    uniforms.uBossShadowMap.value = rt.depthTexture;
    uniforms.uBossShadowTexelSize.value.set(1 / targetSize, 1 / targetSize);
    const maxTexel = Math.max(prep.fit.texelU, prep.fit.texelV);
    uniforms.uBossShadowParams.value.set(
      prep.fade,
      clamp(maxTexel * 1.15, 0.06, 0.22),
      clamp(0.08 / Math.max(20, bossCamera.far), 0.0004, 0.0014)
    );
    const [prevT, prevAC, prevSc] = [
      renderer.getRenderTarget?.() ?? null,
      renderer.autoClear,
      renderer.getScissorTest?.() ?? false,
    ];
    try {
      renderer.autoClear = false;
      renderer.setScissorTest?.(false);
      renderer.setRenderTarget?.(rt);
      renderer.clear?.(false, true, false);
      renderer.render?.(bossScene, bossCamera);
    } finally {
      renderer.setRenderTarget?.(prevT);
      renderer.setScissorTest?.(prevSc);
      renderer.autoClear = prevAC;
    }
    lastRenderKey = prep.cacheKey || '';
    const ms = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return {
      active: true,
      cached: false,
      drawCalls: 1,
      triangles: prep.triangles,
      objects: prep.objects,
      mapSize: targetSize,
      ms,
    };
  }

  function projectGeoLight(geo, mat4, b) {
    const pa = geo?.attributes?.position;
    if (!pa?.count) return projectBoxCornersLight(geo.boundingBox, mat4, b);
    let [uMin, uMax, vMin, vMax, zMin, zMax, maxY] = [
      Infinity,
      -Infinity,
      Infinity,
      -Infinity,
      Infinity,
      -Infinity,
      -Infinity,
    ];
    const e = mat4.elements;
    const [ux, uy, uz] = [b.uRight.x, b.uRight.y, b.uRight.z];
    const [vx, vy, vz] = [b.vUp.x, b.vUp.y, b.vUp.z];
    const [zx, zy, zz] = [b.zBack.x, b.zBack.y, b.zBack.z];
    for (let i = 0; i < pa.count; i++) {
      const [lx, ly, lz] = [pa.getX(i), pa.getY(i), pa.getZ(i)];
      const wx = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
      const wy = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
      const wz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
      const [u, v, z] = [wx * ux + wy * uy + wz * uz, wx * vx + wy * vy + wz * vz, wx * zx + wy * zy + wz * zz];
      [uMin, uMax] = [Math.min(uMin, u), Math.max(uMax, u)];
      [vMin, vMax] = [Math.min(vMin, v), Math.max(vMax, v)];
      [zMin, zMax, maxY] = [Math.min(zMin, z), Math.max(zMax, z), Math.max(maxY, wy)];
    }
    return { uMin, uMax, vMin, vMax, zMin, zMax, maxY };
  }
  function fitHeroFocusCamera(p, plateauY, level, mapSize) {
    const padUV = 1.2;
    const spanU = Math.max(12, Math.ceil((p.uMax - p.uMin + padUV * 2) / 2) * 2);
    const spanV = Math.max(12, Math.ceil((p.vMax - p.vMin + padUV * 2) / 2) * 2);
    const [texelU, texelV] = [spanU / Math.max(1, mapSize), spanV / Math.max(1, mapSize)];
    const [uM, vM] = [(p.uMin + p.uMax) * 0.5, (p.vMin + p.vMax) * 0.5];
    const camZ = p.zMax + (level === 2 ? 105 : 70);
    const rayDrop = Math.max(4, p.maxY - plateauY) / Math.max(0.25, basis.zBack.y);
    bossCamera.position.set(0, 0, 0).addScaledVector(basis.uRight, Math.floor(uM / texelU) * texelU);
    bossCamera.position
      .addScaledVector(basis.vUp, Math.floor(vM / texelV) * texelV)
      .addScaledVector(basis.zBack, camZ);
    bossCamera.quaternion.setFromRotationMatrix(_basisMat4.makeBasis(basis.uRight, basis.vUp, basis.zBack));
    Object.assign(bossCamera, { left: -spanU * 0.5, right: spanU * 0.5, top: spanV * 0.5, bottom: -spanV * 0.5 });
    bossCamera.near = 1;
    bossCamera.far = Math.max(36, camZ - (p.zMin - rayDrop - 3));
    bossCamera.updateMatrixWorld(true);
    bossCamera.updateProjectionMatrix();
    return { texelU, texelV };
  }
  function countVisibleSceneDrawStats(scene) {
    let [drawCalls, triangles] = [0, 0];
    for (const ch of scene.children) {
      if (!ch.visible) continue;
      drawCalls++;
      const g = ch.geometry;
      const t = g ? Math.round((g.index ? g.index.count : g.attributes?.position?.count || 0) / 3) : 0;
      triangles += t * (ch.isInstancedMesh ? ch.count : 1);
    }
    return { drawCalls, triangles };
  }
  function bakeHeroFocusTarget(rt, heroSlot, heroBatch, instIdx, shadowScene, level, plateauY, nextKey) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    heroBatch.inst.getMatrixAt(instIdx, _tmpMat4);
    const p = projectGeoLight(heroBatch.inst.geometry, _tmpMat4, basis);
    const fit = fitHeroFocusCamera(p, plateauY, level, targetSize);
    _heroBaseMat4.multiplyMatrices(bossCamera.projectionMatrix, bossCamera.matrixWorldInverse);
    [heroTexelU, heroTexelV] = [fit.texelU, fit.texelV];
    heroNOff = clamp(Math.max(fit.texelU, fit.texelV) * 0.65, 0.025, 0.08);
    heroDBias = clamp(0.05 / Math.max(20, bossCamera.far), 0.00022, 0.00085);
    const [prevT, prevAC, prevSc] = [
      renderer.getRenderTarget?.() ?? null,
      renderer.autoClear,
      renderer.getScissorTest?.() ?? false,
    ];
    try {
      renderer.autoClear = false;
      renderer.setScissorTest?.(false);
      renderer.setRenderTarget?.(rt);
      renderer.clear?.(false, true, false);
      renderer.render?.(shadowScene, bossCamera);
    } finally {
      renderer.setRenderTarget?.(prevT);
      renderer.setScissorTest?.(prevSc);
      renderer.autoClear = prevAC;
    }
    heroSlotRef = heroSlot;
    heroBakeX = heroBatch.slotBakeX?.get(heroSlot) ?? _tmpMat4.elements[12];
    heroBakeY = heroBatch.slotBakeY?.get(heroSlot) ?? _tmpMat4.elements[13];
    heroBakeZ = heroBatch.slotBakeZ?.get(heroSlot) ?? _tmpMat4.elements[14];
    heroBakeKey = nextKey;
    lastRenderKey = '';
    const { drawCalls, triangles } = countVisibleSceneDrawStats(shadowScene);
    const ms = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return { drawCalls, triangles, ms, cached: false };
  }
  function updateHeroFocus(cfg) {
    const {
      enabled,
      mapSize,
      heroSlot,
      heroBatch,
      shadowScene,
      level,
      plateauY,
      currentX,
      currentY,
      currentZ,
      bakedKeyTag,
      spatialFade = 1,
      instant = false,
    } = cfg;
    const instIdx = enabled && mapSize > 0 ? heroBatch?.slotInstIdx?.get(heroSlot) : undefined;
    if (instIdx === undefined || !shadowScene) return deactivate();
    const rt = ensureTarget(mapSize);
    if (!rt) return deactivate();
    const nextKey = `${bakedKeyTag}|${level}|${mapSize}|${Math.round(plateauY * 10)}`;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    const switchingHero = heroSlotRef !== null && heroSlotRef !== heroSlot;
    const bake =
      heroSlotRef !== heroSlot || heroBakeKey !== nextKey
        ? bakeHeroFocusTarget(rt, heroSlot, heroBatch, instIdx, shadowScene, level, plateauY, nextKey)
        : { drawCalls: 0, triangles: 0, ms: 0, cached: true };
    if (instant) heroSwitchBlend = 1;
    else if (switchingHero) heroSwitchBlend = 0.08;
    else if (heroSwitchBlend < 1) {
      const dt = heroLastTickMs > 0 ? clamp((nowMs - heroLastTickMs) / 1000, 1 / 120, 0.05) : 1 / 60;
      heroSwitchBlend = Math.min(1, heroSwitchBlend + dt / 0.25);
    }
    heroLastTickMs = nowMs;
    heroLastSpatialFade = spatialFade;
    const heroFade = clamp(spatialFade * heroSwitchBlend, 0, 1);
    const dx = Number.isFinite(currentX) ? currentX - heroBakeX : 0;
    const dy = Number.isFinite(currentY) ? currentY - heroBakeY : 0;
    const dz = currentZ - heroBakeZ;
    _heroTransMat4.makeTranslation(-dx, -dy, -dz);
    uniforms.uBossShadowMatrix.value.multiplyMatrices(_heroBaseMat4, _heroTransMat4);
    uniforms.uBossShadowMap.value = rt.depthTexture;
    uniforms.uBossShadowTexelSize.value.set(1 / targetSize, 1 / targetSize);
    uniforms.uBossShadowParams.value.set(-heroFade, heroNOff, heroDBias);
    return {
      active: false,
      heroFocus: true,
      heroKind: heroSlot.kind || 'hero',
      heroTexelU,
      heroTexelV,
      heroFade,
      objects: 1,
      mapSize: targetSize,
      ...bake,
    };
  }
  function fadeOutHeroFocus(currentZ, currentX, currentY) {
    if (!heroSlotRef || !renderTarget) return deactivate();
    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    const dt = heroLastTickMs > 0 ? clamp((nowMs - heroLastTickMs) / 1000, 1 / 120, 0.05) : 1 / 60;
    heroLastTickMs = nowMs;
    heroSwitchBlend = Math.max(0, heroSwitchBlend - dt / 0.15);
    const heroFade = clamp(heroLastSpatialFade * heroSwitchBlend, 0, 1);
    if (heroFade <= 0.005) return deactivate();
    if (Number.isFinite(currentZ)) {
      const dx = Number.isFinite(currentX) ? currentX - heroBakeX : 0;
      const dy = Number.isFinite(currentY) ? currentY - heroBakeY : 0;
      _heroTransMat4.makeTranslation(-dx, -dy, -(currentZ - heroBakeZ));
      uniforms.uBossShadowMatrix.value.multiplyMatrices(_heroBaseMat4, _heroTransMat4);
    }
    uniforms.uBossShadowMap.value = renderTarget.depthTexture;
    uniforms.uBossShadowTexelSize.value.set(1 / targetSize, 1 / targetSize);
    uniforms.uBossShadowParams.value.set(-heroFade, heroNOff, heroDBias);
    return {
      active: false,
      heroFocus: true,
      heroKind: heroSlotRef.kind || 'hero',
      heroTexelU,
      heroTexelV,
      heroFade,
      drawCalls: 0,
      triangles: 0,
      objects: 1,
      mapSize: targetSize,
      ms: 0,
      cached: true,
    };
  }

  return {
    update,
    updateHeroFocus,
    fadeOutHeroFocus,
    deactivate,
    getHeroSlot: () => heroSlotRef,
    dispose() {
      deactivate();
      bossScene.remove(ironSlot.mesh, goliathSlot.mesh, boaInst);
      for (const g of [ironSlot.geo, goliathSlot.geo, boaGeo]) g.dispose();
      disposeRt();
      targetSize = 0;
    },
    syncSize(size) {
      if (size <= 0) {
        ensureTarget(0);
        deactivate();
      } else if (renderTarget && targetSize !== size) ensureTarget(size);
    },
    getDebugState: () => ({
      bossScene,
      bossCamera,
      renderTarget,
      ironMesh: ironSlot.mesh,
      goliathMesh: goliathSlot.mesh,
      boaInst,
    }),
  };
}
