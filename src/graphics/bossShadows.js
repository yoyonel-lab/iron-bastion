import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { projectBoxCornersLight } from '../core/shadowFrustumObb.js';

const _tmpMat4 = new THREE.Matrix4();
const _localMat4 = new THREE.Matrix4();
const _scaleVec = new THREE.Vector3();
const _posVec = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _basisMat4 = new THREE.Matrix4();

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Matches `applyHorizonDissolve` (`240..306 m`) so approaching boss shadows fade in smoothly with zero pop. */
export function computeBossHorizonFade(worldZ) {
  const dist = Math.max(0, -worldZ);
  return 1.0 - smoothstep(240, 306, dist);
}

function appendTransformedBox(positions, indices, size, pos, rotEuler, vertOffset) {
  const geo = new THREE.BoxGeometry(size[0], size[1], size[2]);
  if (rotEuler) {
    _localMat4.makeRotationFromEuler(new THREE.Euler(rotEuler[0], rotEuler[1], rotEuler[2]));
  } else {
    _localMat4.identity();
  }
  if (pos) _localMat4.setPosition(pos[0], pos[1], pos[2]);
  const pAttr = geo.attributes.position;
  for (let i = 0; i < pAttr.count; i++) {
    _posVec.fromBufferAttribute(pAttr, i).applyMatrix4(_localMat4);
    positions.push(_posVec.x, _posVec.y, _posVec.z);
  }
  const idx = geo.index;
  for (let i = 0; i < idx.count; i++) indices.push(idx.getX(i) + vertOffset);
  const nextOffset = vertOffset + pAttr.count;
  geo.dispose();
  return nextOffset;
}

function appendTransformedCyl(positions, indices, rTop, rBot, h, segs, pos, rotEuler, vertOffset) {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, segs, 1, false);
  if (rotEuler) {
    _localMat4.makeRotationFromEuler(new THREE.Euler(rotEuler[0], rotEuler[1], rotEuler[2]));
  } else {
    _localMat4.identity();
  }
  if (pos) _localMat4.setPosition(pos[0], pos[1], pos[2]);
  const pAttr = geo.attributes.position;
  for (let i = 0; i < pAttr.count; i++) {
    _posVec.fromBufferAttribute(pAttr, i).applyMatrix4(_localMat4);
    positions.push(_posVec.x, _posVec.y, _posVec.z);
  }
  const idx = geo.index;
  for (let i = 0; i < idx.count; i++) indices.push(idx.getX(i) + vertOffset);
  const nextOffset = vertOffset + pAttr.count;
  geo.dispose();
  return nextOffset;
}

/**
 * Low-poly temporary 1-DC shadow proxy for S1 Iron Bastion during its 5s anchored approach
 * (`BOSS_APPROACH` + `BOSS_REVEAL`). Hands off to 0-DC static bake once moored in `BOSS_COMBAT`.
 */
export function buildIronBastionShadowProxyGeometry() {
  const positions = [];
  const indices = [];
  let v = 0;

  // Main flight deck hull + tapered bow + island tower + bridge + mast (~72 tris)
  v = appendTransformedBox(positions, indices, [17.4, 8.0, 34.0], [0, 4.0, 2.0], null, v);
  v = appendTransformedBox(positions, indices, [9.2, 6.6, 12.5], [0, 3.5, -19.5], null, v);
  v = appendTransformedBox(positions, indices, [5.0, 5.2, 12.0], [3.2, 11.1, 16.5], null, v);
  v = appendTransformedBox(positions, indices, [3.6, 3.8, 6.4], [3.2, 15.6, 16.0], null, v);
  appendTransformedCyl(positions, indices, 0.22, 0.44, 5.6, 6, [3.2, 20.4, 17.0], null, v);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint16Array(indices), 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Low-poly inner-hull shadow proxy for S2 Canyon Goliath (1 draw call, ~180 triangles).
 * Slightly inset (~0.88x) vs high-poly armor so sunlit faces receive zero proxy self-shadow acne.
 */
export function buildGoliathShadowProxyGeometry() {
  const positions = [];
  const indices = [];
  let v = 0;

  // Central octagonal hull + cross beams
  v = appendTransformedBox(positions, indices, [8.6, 7.6, 13.8], [0, 0, 1.5], null, v);
  v = appendTransformedBox(positions, indices, [20.5, 1.9, 2.9], [0, 0, 0], null, v);
  v = appendTransformedBox(positions, indices, [1.9, 16.6, 2.9], [0, 0, 0], null, v);

  // 4 diagonal swept blades
  const finAngles = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.25, -Math.PI * 0.75];
  for (let i = 0; i < finAngles.length; i++) {
    const a = finAngles[i];
    v = appendTransformedBox(
      positions,
      indices,
      [10.2, 0.75, 2.6],
      [Math.cos(a) * 7.6, Math.sin(a) * 7.6, 0.1],
      [0, 0, a],
      v
    );
  }

  // 4 radial thruster pods (6-sided cylinders)
  const podCoords = [
    [-9.5, 0],
    [9.5, 0],
    [0, 7.2],
    [0, -5.8],
  ];
  for (let i = 0; i < podCoords.length; i++) {
    v = appendTransformedCyl(
      positions,
      indices,
      2.05,
      2.35,
      3.9,
      6,
      [podCoords[i][0], podCoords[i][1], 0],
      [Math.PI / 2, 0, 0],
      v
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint16Array(indices), 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Low-poly 8-sided Z-aligned capsule barrel for S3 Mecha-Boa instanced shadow proxy
 * (32 triangles per instance x 17 instances = 544 triangles, 1 draw call).
 */
export function buildBoaShadowProxyGeometry() {
  const geo = new THREE.CylinderGeometry(1.0, 1.0, 1.0, 8, 1, false);
  geo.rotateX(Math.PI / 2);
  const pos = geo.attributes.position;
  const idx = geo.index;
  const clean = new THREE.BufferGeometry();
  clean.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos.array), 3));
  if (idx) clean.setIndex(new THREE.BufferAttribute(new Uint16Array(idx.array), 1));
  geo.dispose();
  clean.computeBoundingSphere();
  return clean;
}

function fitBossOrthoCamera(
  camera,
  basis,
  { uMid, vMid, zMin, zMax, maxCasterY, plateauY, spanU, spanV, mapSize }
) {
  const texelU = spanU / Math.max(1, mapSize);
  const texelV = spanV / Math.max(1, mapSize);
  const snappedU = Math.floor(uMid / texelU) * texelU;
  const snappedV = Math.floor(vMid / texelV) * texelV;

  const camZ = zMax + 2.5;
  const rayDrop = Math.max(4.0, maxCasterY - plateauY) / Math.max(0.25, basis.zBack.y);
  const farZ = Math.max(24.0, camZ - (zMin - rayDrop - 3.0));

  camera.position
    .set(0, 0, 0)
    .addScaledVector(basis.uRight, snappedU)
    .addScaledVector(basis.vUp, snappedV)
    .addScaledVector(basis.zBack, camZ);

  _basisMat4.makeBasis(basis.uRight, basis.vUp, basis.zBack);
  camera.quaternion.setFromRotationMatrix(_basisMat4);
  camera.left = -spanU * 0.5;
  camera.right = spanU * 0.5;
  camera.top = spanV * 0.5;
  camera.bottom = -spanV * 0.5;
  camera.near = 1.0;
  camera.far = farZ;
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { texelU, texelV };
}

function projectPointLight(pt, basis) {
  return {
    u: pt.x * basis.uRight.x + pt.y * basis.uRight.y + pt.z * basis.uRight.z,
    v: pt.x * basis.vUp.x + pt.y * basis.vUp.y + pt.z * basis.vUp.z,
    z: pt.x * basis.zBack.x + pt.y * basis.zBack.y + pt.z * basis.zBack.z,
  };
}

function updateBoaProxyInstances(boaBoss, boaInst, basis, plateauY = 0) {
  boaBoss.root.updateWorldMatrix(true, false);
  const segs = boaBoss.spineSegments || [];
  const maxCount = boaInst.instanceMatrix.count;

  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;
  let maxY = plateauY + 4.0;
  let minWorldZ = 0;
  let count = 0;
  let aboveWaterCount = 0;

  const trackPoint = (mat, pad) => {
    _posVec.setFromMatrixPosition(mat);
    if (_posVec.y + pad < plateauY - 0.5) return;
    aboveWaterCount++;
    if (_posVec.z < minWorldZ || aboveWaterCount === 1) minWorldZ = _posVec.z;
    if (_posVec.y + pad > maxY) maxY = _posVec.y + pad;
    const p = projectPointLight(_posVec, basis);
    if (p.u - pad < uMin) uMin = p.u - pad;
    if (p.u + pad > uMax) uMax = p.u + pad;
    if (p.v - pad < vMin) vMin = p.v - pad;
    if (p.v + pad > vMax) vMax = p.v + pad;
    if (p.z - pad < zMin) zMin = p.z - pad;
    if (p.z + pad > zMax) zMax = p.z + pad;
  };

  if (boaBoss.headGroup && count < maxCount) {
    boaBoss.headGroup.updateWorldMatrix(true, false);
    _posVec.set(0, 0.2, 1.45);
    _quat.identity();
    _scaleVec.set(2.55, 1.65, 7.2);
    _localMat4.compose(_posVec, _quat, _scaleVec);
    _tmpMat4.multiplyMatrices(boaBoss.headGroup.matrixWorld, _localMat4);
    boaInst.setMatrixAt(count++, _tmpMat4);
    trackPoint(_tmpMat4, 4.2);
  }

  for (let i = 0; i < segs.length && count < maxCount; i++) {
    const seg = segs[i];
    if (!seg?.group) continue;
    seg.group.updateWorldMatrix(true, false);
    const g = seg.girth ?? 0.85;
    const gRad = Math.max(0.46, g);
    _posVec.set(0, 0.05, 0);
    _quat.identity();
    _scaleVec.set(2.05 * gRad, 1.9 * gRad, 5.1);
    _localMat4.compose(_posVec, _quat, _scaleVec);
    _tmpMat4.multiplyMatrices(seg.group.matrixWorld, _localMat4);
    boaInst.setMatrixAt(count++, _tmpMat4);
    trackPoint(_tmpMat4, 2.8 * gRad + 1.0);
  }

  boaInst.count = aboveWaterCount > 0 ? count : 0;
  boaInst.visible = boaInst.count > 0;
  if (boaInst.count > 0) {
    boaInst.instanceMatrix.clearUpdateRanges?.();
    boaInst.instanceMatrix.addUpdateRange?.(0, boaInst.count * 16);
    boaInst.instanceMatrix.needsUpdate = true;
  }
  return { count: boaInst.count, aboveWaterCount, minWorldZ, uMin, uMax, vMin, vMax, zMin, zMax, maxY };
}

/**
 * Dynamic 1-draw-call low-poly shadow caster pass for mobile/approaching bosses:
 * - S1 Iron Bastion: active ONLY during 5s approach/reveal (`isScrolling`), 0 DC in `BOSS_COMBAT`
 * - S2 Canyon Goliath: active during `BOSS_APPROACH`, `BOSS_REVEAL`, and `BOSS_COMBAT` with horizon fade
 * - S3 Amazon Mecha-Boa: active during `BOSS_REVEAL` (above-water clamp) and `BOSS_COMBAT` with continuous tail
 */
export function createBossShadowPass({ renderer, depthMat, basis, fallbackTex, uniforms, createRenderTarget }) {
  const bossScene = new THREE.Scene();
  bossScene.overrideMaterial = depthMat;
  const bossCamera = new THREE.OrthographicCamera(-30, 30, 30, -30, 1, 100);

  const ironGeo = buildIronBastionShadowProxyGeometry();
  const ironMesh = new THREE.Mesh(ironGeo, depthMat);
  ironMesh.visible = false;
  ironMesh.frustumCulled = false;
  ironMesh.matrixAutoUpdate = false;
  const ironTris = Math.round((ironGeo.index ? ironGeo.index.count : ironGeo.attributes.position.count) / 3);
  const ironSpan = Math.ceil(ironGeo.boundingSphere.radius * 2 + 2.0);

  const goliathGeo = buildGoliathShadowProxyGeometry();
  const goliathMesh = new THREE.Mesh(goliathGeo, depthMat);
  goliathMesh.visible = false;
  goliathMesh.frustumCulled = false;
  goliathMesh.matrixAutoUpdate = false;
  const goliathTris = Math.round(
    (goliathGeo.index ? goliathGeo.index.count : goliathGeo.attributes.position.count) / 3
  );
  const goliathSpan = Math.ceil(goliathGeo.boundingSphere.radius * 2 + 2.0);

  const boaGeo = buildBoaShadowProxyGeometry();
  const boaInst = new THREE.InstancedMesh(boaGeo, depthMat, 20);
  boaInst.count = 0;
  boaInst.visible = false;
  boaInst.frustumCulled = false;
  const boaSegTris = Math.round((boaGeo.index ? boaGeo.index.count : boaGeo.attributes.position.count) / 3);

  bossScene.add(ironMesh, goliathMesh, boaInst);

  let renderTarget = null;
  let targetSize = 0;

  function deactivate() {
    uniforms.uBossShadowParams.value.x = 0.0;
    uniforms.uBossShadowMap.value = fallbackTex;
    ironMesh.visible = false;
    goliathMesh.visible = false;
    boaInst.visible = false;
    return { active: false, drawCalls: 0, triangles: 0, objects: 0, mapSize: targetSize, ms: 0 };
  }

  function ensureTarget(size) {
    if (size <= 0) {
      if (renderTarget) {
        renderTarget.depthTexture?.dispose?.();
        renderTarget.dispose();
        renderTarget = null;
      }
      targetSize = 0;
      return null;
    }
    if (renderTarget && targetSize === size) return renderTarget;
    if (renderTarget) {
      renderTarget.depthTexture?.dispose?.();
      renderTarget.dispose();
    }
    renderTarget = createRenderTarget(size, size, false);
    targetSize = size;
    return renderTarget;
  }

  function renderBossDepth(rt, fit, fade) {
    uniforms.uBossShadowMatrix.value.multiplyMatrices(bossCamera.projectionMatrix, bossCamera.matrixWorldInverse);
    uniforms.uBossShadowMap.value = rt.depthTexture;
    uniforms.uBossShadowTexelSize.value.set(1 / targetSize, 1 / targetSize);
    const maxTexel = Math.max(fit.texelU, fit.texelV);
    uniforms.uBossShadowParams.value.set(fade, clamp(maxTexel * 1.65, 0.16, 0.36), 0.0022);

    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget?.(rt);
    renderer.clear?.(false, true, false);
    renderer.render?.(bossScene, bossCamera);
    renderer.setRenderTarget?.(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  function prepareActiveBoss({ level, isScrolling, boss, canyonBoss, boaBoss, plateauY }) {
    ironMesh.visible = false;
    goliathMesh.visible = false;
    boaInst.visible = false;

    if (level === 1 && isScrolling && boss?.root?.visible && boss?.carrierHull) {
      boss.carrierHull.updateWorldMatrix(true, false);
      _posVec.setFromMatrixPosition(boss.carrierHull.matrixWorld);
      const fade = computeBossHorizonFade(_posVec.z + 25);
      if (fade <= 0.005) return null;
      ironMesh.matrix.copy(boss.carrierHull.matrixWorld);
      ironMesh.matrixWorld.copy(boss.carrierHull.matrixWorld);
      ironMesh.visible = true;
      const proj = projectBoxCornersLight(ironGeo.boundingBox, boss.carrierHull.matrixWorld, basis);
      const fit = fitBossOrthoCamera(bossCamera, basis, {
        uMid: (proj.uMin + proj.uMax) * 0.5,
        vMid: (proj.vMin + proj.vMax) * 0.5,
        zMin: proj.zMin,
        zMax: proj.zMax,
        maxCasterY: proj.maxY,
        plateauY,
        spanU: ironSpan,
        spanV: ironSpan,
        mapSize: targetSize,
      });
      return { fit, triangles: ironTris, objects: 1, fade };
    }

    if (level === 2 && canyonBoss?.root?.visible && canyonBoss?.hullRig) {
      canyonBoss.hullRig.updateWorldMatrix(true, false);
      _posVec.setFromMatrixPosition(canyonBoss.hullRig.matrixWorld);
      const fade = computeBossHorizonFade(_posVec.z + 12);
      if (fade <= 0.005) return null;
      goliathMesh.matrix.copy(canyonBoss.hullRig.matrixWorld);
      goliathMesh.matrixWorld.copy(canyonBoss.hullRig.matrixWorld);
      goliathMesh.visible = true;
      const proj = projectBoxCornersLight(goliathGeo.boundingBox, canyonBoss.hullRig.matrixWorld, basis);
      const fit = fitBossOrthoCamera(bossCamera, basis, {
        uMid: (proj.uMin + proj.uMax) * 0.5,
        vMid: (proj.vMin + proj.vMax) * 0.5,
        zMin: proj.zMin,
        zMax: proj.zMax,
        maxCasterY: proj.maxY,
        plateauY,
        spanU: goliathSpan,
        spanV: goliathSpan,
        mapSize: targetSize,
      });
      return { fit, triangles: goliathTris, objects: 1, fade };
    }

    if (level === 3 && boaBoss?.root?.visible) {
      const boa = updateBoaProxyInstances(boaBoss, boaInst, basis, plateauY);
      if (boa.count === 0) return null;
      const fade = computeBossHorizonFade(boa.minWorldZ);
      if (fade <= 0.005) return null;
      const spanU = Math.max(40, Math.ceil((boa.uMax - boa.uMin + 4) / 4) * 4);
      const spanV = Math.max(44, Math.ceil((boa.vMax - boa.vMin + 4) / 4) * 4);
      const fit = fitBossOrthoCamera(bossCamera, basis, {
        uMid: (boa.uMin + boa.uMax) * 0.5,
        vMid: (boa.vMin + boa.vMax) * 0.5,
        zMin: boa.zMin,
        zMax: boa.zMax,
        maxCasterY: boa.maxY,
        plateauY,
        spanU,
        spanV,
        mapSize: targetSize,
      });
      return { fit, triangles: boa.count * boaSegTris, objects: boa.count, fade };
    }

    return null;
  }

  function update({
    enabled,
    mapSize,
    level,
    isScrolling = false,
    boss = null,
    canyonBoss = null,
    boaBoss = null,
    plateauY = 0,
  }) {
    if (!enabled || mapSize <= 0) return deactivate();
    const canActivate =
      (level === 1 && isScrolling && Boolean(boss?.root?.visible) && Boolean(boss?.carrierHull)) ||
      (level === 2 && Boolean(canyonBoss?.root?.visible) && Boolean(canyonBoss?.hullRig)) ||
      (level === 3 && Boolean(boaBoss?.root?.visible));
    if (!canActivate) return deactivate();

    const rt = ensureTarget(mapSize);
    if (!rt) return deactivate();

    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const prepared = prepareActiveBoss({ level, isScrolling, boss, canyonBoss, boaBoss, plateauY });
    if (!prepared) return deactivate();

    renderBossDepth(rt, prepared.fit, prepared.fade);
    const ms = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return {
      active: true,
      drawCalls: 1,
      triangles: prepared.triangles,
      objects: prepared.objects,
      mapSize: targetSize,
      ms,
    };
  }

  function dispose() {
    deactivate();
    bossScene.remove(ironMesh, goliathMesh, boaInst);
    ironGeo.dispose();
    goliathGeo.dispose();
    boaGeo.dispose();
    if (renderTarget) {
      renderTarget.depthTexture?.dispose?.();
      renderTarget.dispose();
      renderTarget = null;
    }
    targetSize = 0;
  }

  return {
    update,
    deactivate,
    dispose,
    syncSize: (size) => {
      if (size <= 0) {
        ensureTarget(0);
        deactivate();
      } else if (renderTarget && targetSize !== size) {
        ensureTarget(size);
      }
    },
    getDebugState: () => ({ bossScene, bossCamera, renderTarget, ironMesh, goliathMesh, boaInst }),
  };
}
