import * as THREE from 'three';
import { clamp } from '../core/math.js';

const _tmpMat4 = new THREE.Matrix4();
const _localMat4 = new THREE.Matrix4();
const _scaleVec = new THREE.Vector3();
const _posVec = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _basisMat4 = new THREE.Matrix4();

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

  const camZ = zMax + 10.0;
  const rayDrop = Math.max(4.0, maxCasterY - plateauY) / Math.max(0.25, basis.zBack.y);
  const farZ = Math.max(38.0, camZ - (zMin - rayDrop - 10.0));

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

function updateBoaProxyInstances(boaBoss, boaInst, basis) {
  boaBoss.root.updateMatrixWorld(true);
  const segs = boaBoss.spineSegments || [];
  const maxCount = boaInst.instanceMatrix.count;

  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;
  let maxY = 4.0;
  let count = 0;

  const trackPoint = (mat, pad) => {
    _posVec.setFromMatrixPosition(mat);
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
    _posVec.set(0, 0.2, 1.45);
    _quat.identity();
    _scaleVec.set(2.55, 1.55, 7.0);
    _localMat4.compose(_posVec, _quat, _scaleVec);
    _tmpMat4.multiplyMatrices(boaBoss.headGroup.matrixWorld, _localMat4);
    boaInst.setMatrixAt(count++, _tmpMat4);
    trackPoint(_tmpMat4, 4.2);
  }

  for (let i = 0; i < segs.length && count < maxCount; i++) {
    const seg = segs[i];
    if (!seg?.group) continue;
    const g = seg.girth ?? 0.85;
    _posVec.set(0, 0.05, 0);
    _quat.identity();
    _scaleVec.set(2.05 * g, 1.9 * g, 4.05);
    _localMat4.compose(_posVec, _quat, _scaleVec);
    _tmpMat4.multiplyMatrices(seg.group.matrixWorld, _localMat4);
    boaInst.setMatrixAt(count++, _tmpMat4);
    trackPoint(_tmpMat4, 2.8 * g + 1.0);
  }

  boaInst.count = count;
  boaInst.visible = count > 0;
  if (count > 0) {
    boaInst.instanceMatrix.clearUpdateRanges?.();
    boaInst.instanceMatrix.addUpdateRange?.(0, count * 16);
    boaInst.instanceMatrix.needsUpdate = true;
  }
  return { count, uMin, uMax, vMin, vMax, zMin, zMax, maxY };
}

/**
 * Dynamic 1-draw-call low-poly shadow caster pass for mobile aerial/serpentine bosses
 * (S2 Canyon Goliath & S3 Amazon Mecha-Boa). Inactive (0 DC, 0 VRAM allocation) outside Phase 2 S2/S3.
 */
export function createBossShadowPass({ renderer, depthMat, basis, fallbackTex, uniforms, createRenderTarget }) {
  const bossScene = new THREE.Scene();
  bossScene.overrideMaterial = depthMat;
  const bossCamera = new THREE.OrthographicCamera(-30, 30, 30, -30, 1, 100);

  const goliathGeo = buildGoliathShadowProxyGeometry();
  const goliathMesh = new THREE.Mesh(goliathGeo, depthMat);
  goliathMesh.visible = false;
  goliathMesh.frustumCulled = false;
  goliathMesh.matrixAutoUpdate = false;
  const goliathTris = Math.round(
    (goliathGeo.index ? goliathGeo.index.count : goliathGeo.attributes.position.count) / 3
  );

  const boaGeo = buildBoaShadowProxyGeometry();
  const boaInst = new THREE.InstancedMesh(boaGeo, depthMat, 20);
  boaInst.count = 0;
  boaInst.visible = false;
  boaInst.frustumCulled = false;
  const boaSegTris = Math.round((boaGeo.index ? boaGeo.index.count : boaGeo.attributes.position.count) / 3);

  bossScene.add(goliathMesh, boaInst);

  let renderTarget = null;
  let targetSize = 0;

  function deactivate() {
    uniforms.uBossShadowParams.value.x = 0.0;
    uniforms.uBossShadowMap.value = fallbackTex;
    goliathMesh.visible = false;
    boaInst.visible = false;
    return { active: false, drawCalls: 0, triangles: 0, mapSize: targetSize, ms: 0 };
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

  function renderBossDepth(rt, fit) {
    uniforms.uBossShadowMatrix.value.multiplyMatrices(bossCamera.projectionMatrix, bossCamera.matrixWorldInverse);
    uniforms.uBossShadowMap.value = rt.depthTexture;
    uniforms.uBossShadowTexelSize.value.set(1 / targetSize, 1 / targetSize);
    const maxTexel = Math.max(fit.texelU, fit.texelV);
    uniforms.uBossShadowParams.value.set(1.0, clamp(maxTexel * 1.65, 0.16, 0.36), 0.0022);

    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget?.(rt);
    renderer.clear?.(false, true, false);
    renderer.render?.(bossScene, bossCamera);
    renderer.setRenderTarget?.(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  function update({ enabled, mapSize, level, phase, canyonBoss, boaBoss, plateauY = 0 }) {
    if (!enabled || mapSize <= 0 || phase !== 2) return deactivate();

    const isGoliath = level === 2 && Boolean(canyonBoss?.root?.visible) && Boolean(canyonBoss?.hullRig);
    const isBoa = level === 3 && Boolean(boaBoss?.root?.visible);
    if (!isGoliath && !isBoa) return deactivate();

    const rt = ensureTarget(mapSize);
    if (!rt) return deactivate();

    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    let triangles = 0;
    let fit = null;

    if (isGoliath) {
      canyonBoss.hullRig.updateMatrixWorld(true);
      goliathMesh.matrix.copy(canyonBoss.hullRig.matrixWorld);
      goliathMesh.matrixWorld.copy(canyonBoss.hullRig.matrixWorld);
      goliathMesh.visible = true;
      boaInst.visible = false;
      _posVec.setFromMatrixPosition(canyonBoss.hullRig.matrixWorld);
      const p = projectPointLight(_posVec, basis);
      fit = fitBossOrthoCamera(bossCamera, basis, {
        uMid: p.u,
        vMid: p.v,
        zMin: p.z - 14,
        zMax: p.z + 14,
        maxCasterY: _posVec.y + 12,
        plateauY,
        spanU: 40,
        spanV: 40,
        mapSize: targetSize,
      });
      triangles = goliathTris;
    } else {
      goliathMesh.visible = false;
      const boa = updateBoaProxyInstances(boaBoss, boaInst, basis);
      if (boa.count === 0) return deactivate();
      const spanU = Math.max(58, Math.ceil((boa.uMax - boa.uMin + 10) / 8) * 8);
      const spanV = Math.max(66, Math.ceil((boa.vMax - boa.vMin + 10) / 8) * 8);
      fit = fitBossOrthoCamera(bossCamera, basis, {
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
      triangles = boa.count * boaSegTris;
    }

    renderBossDepth(rt, fit);
    const ms = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return { active: true, drawCalls: 1, triangles, mapSize: targetSize, ms };
  }

  function dispose() {
    deactivate();
    bossScene.remove(goliathMesh, boaInst);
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
    dispose,
    syncSize: (size) => {
      if (size <= 0) {
        ensureTarget(0);
        deactivate();
      } else if (renderTarget && targetSize !== size) {
        ensureTarget(size);
      }
    },
    getDebugState: () => ({ bossScene, bossCamera, renderTarget, goliathMesh, boaInst }),
  };
}
