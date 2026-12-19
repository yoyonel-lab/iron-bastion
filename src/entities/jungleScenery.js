import * as THREE from 'three';
import { createRadialCollarGeometry } from '../graphics/waterCollar.js';
import {
  applyMetricBoxUvs,
  makeIndexedGeo,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  addMerged,
  addM,
  mergeStaticGeometry,
  sym2,
  mkShaderMat,
  makeScenerySlot,
  pushInstancedSlot,
  attachLodApi,
  box,
  cyl,
  ico,
} from './loft.js';
import { createSceneryLodSystem } from './sceneryLod.js';
import {
  RX_NEG,
  addTagged,
  finalizeAoGeos,
  perturbCanopy,
  bakeJungleAO,
  getJungleBankBakedAoGeometries,
  createJungleBank,
  createJungleBankReflectionProxy,
  getFloodedSnagsBakedAoGeometries,
  createFloodedSnags,
  getJungleIsletBakedAoGeometries,
  createJungleIslet,
  createJungleIsletReflectionProxy,
} from './jungleFlora.js';
import {
  getRiversideCarbetBakedAoGeometries,
  createRiversideCarbet,
  getRiverRaftBakedAoGeometries,
  createRiverRaft,
  getJungleArchBakedAoGeometries,
  createJungleArch,
} from './jungleStructures.js';

export {
  getJungleBankBakedAoGeometries,
  createJungleBank,
  createJungleBankReflectionProxy,
  getFloodedSnagsBakedAoGeometries,
  createFloodedSnags,
  getJungleIsletBakedAoGeometries,
  createJungleIslet,
  createJungleIsletReflectionProxy,
  getRiversideCarbetBakedAoGeometries,
  createRiversideCarbet,
  getRiverRaftBakedAoGeometries,
  createRiverRaft,
  getJungleArchBakedAoGeometries,
  createJungleArch,
};

const WF_V = /* glsl */ `varying vec2 vUv; varying vec3 vNorm; varying float vHorizonDist; void main(){ vUv = uv; vNorm = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vHorizonDist = length(mv.xyz); gl_Position = projectionMatrix * mv; }`;
const WF_F = /* glsl */ `
  uniform float uTime; varying vec2 vUv; varying vec3 vNorm; varying float vHorizonDist;
  float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
  void main() {
    float hFade = 1.0 - smoothstep(240.0, 306.0, vHorizonDist); if (hFade <= 0.002) discard;
    float fall = 1.0 - vUv.y, av = fall * (0.62 + 0.58 * fall), t = uTime;
    float w = vn(vec2(vUv.x * 7.5, av * 3.2 - t * 0.9)) * 0.16;
    float n1 = vn(vec2((vUv.x + w) * 14.0, av * 5.5 - t * 1.95)), n2 = vn(vec2((vUv.x - w * 0.6) * 29.0, av * 11.5 - t * 3.1));
    float rg = smoothstep(0.28, 0.86, n1 * 0.52 + n2 * 0.33 + vn(vec2(vUv.x * 52.0 + n1 * 1.4, av * 19.0 - t * 4.4)) * 0.15);
    float ej = (n1 - 0.5) * 0.08, eF = smoothstep(0.0, 0.11, vUv.x + ej) * (1.0 - smoothstep(0.89, 1.0, vUv.x + ej));
    float aer = clamp(rg * (0.55 + 0.35 * fall) + smoothstep(0.76, 1.0, vUv.y) * (0.48 + 0.36 * n2) + (1.0 - smoothstep(0.0, 0.32, vUv.y)) * (0.58 + 0.42 * n1), 0.0, 1.0);
    float sun = 0.64 + 0.36 * max(dot(normalize(vNorm), normalize(vec3(0.45, 0.72, 0.52))), 0.0);
    vec3 wb = mix(mix(vec3(0.14, 0.44, 0.54), vec3(0.32, 0.72, 0.74), smoothstep(0.2, 0.9, vUv.y) * 0.7 + n1 * 0.3), vec3(0.68, 0.68, 0.56), (1.0 - eF) * 0.25 + n2 * 0.14);
    gl_FragColor = vec4(mix(wb * sun, vec3(0.95, 0.99, 1.0) * (0.86 + 0.14 * sun), aer), clamp((0.56 + aer * 0.40 + n1 * 0.12) * eF, 0.0, 0.95) * hFade);
  }
`;
const createWaterfallMaterial = () =>
  mkShaderMat(WF_V, WF_F, { uTime: { value: 0 } }, 's3-waterfall-chute-v1', {
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

function buildChute(width = 36, height = 14.2, forwardDrop = 22, segX = 12, segY = 10) {
  const [pos, uvs, idx] = [[], [], []];
  for (let iy = 0; iy <= segY; iy++) {
    const [v, t] = [iy / segY, 1 - iy / segY];
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      pos.push(
        (u - 0.5) * width,
        height * (1 - t * t) - 0.3,
        -forwardDrop * t + Math.sin(u * Math.PI * 5) * 0.45 * t
      );
      uvs.push(u, v);
    }
  }
  for (let iy = 0; iy < segY; iy++)
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * (segX + 1) + ix;
      idx.push(a, a + segX + 1, a + 1, a + 1, a + segX + 1, a + segX + 2);
    }
  return makeIndexedGeo(pos, uvs, idx);
}

function buildInstancedMist(mistSpecs, mistMat, radius) {
  const inst = new THREE.InstancedMesh(ico(radius, 1), mistMat, mistSpecs.length);
  const [mat4, pos, quat, sc] = [
    new THREE.Matrix4(),
    new THREE.Vector3(),
    new THREE.Quaternion(),
    new THREE.Vector3(),
  ];
  mistSpecs.forEach((sp, i) =>
    inst.setMatrixAt(
      i,
      mat4.compose(
        pos.set(sp.x, sp.y, sp.z),
        quat,
        sc.set((sp.scale || 1) * 1.35, (sp.scale || 1) * 0.72, (sp.scale || 1) * 1.15)
      )
    )
  );
  inst.instanceMatrix.needsUpdate = true;
  inst.frustumCulled = false;
  return inst;
}

let cachedWaterfallPlateauGeos = null;
export function getWaterfallPlateauBakedAoGeometries() {
  if (cachedWaterfallPlateauGeos) return cachedWaterfallPlateauGeos;
  const h = 14;
  const buttress = perturbCanopy(cyl(4.5, 7.8, h + 1.4, 7, 2), 0.18, 0.5);
  const crown = perturbCanopy(ico(6.4, 1), 0.24, 0.72).scale(1.45, 0.52, 1.35);
  const [cliffWall, cliffBack] = [box(180, h + 1, 22), box(44, h + 0.2, 4)];
  const wfRock = mergeStaticGeometry([
    ...sym2(cliffWall, [108, h * 0.5 - 0.5, -8.5]),
    [cliffBack, [0, h * 0.5 - 0.5, 2]],
    ...sym2(buttress, [21, h * 0.5 - 0.4, -14]),
    ...sym2(buttress, [31, h * 0.5 - 0.6, -18.5]),
  ]);
  applyMetricBoxUvs(wfRock, 9.0, 0.04);
  const geos = [
    wfRock,
    mergeStaticGeometry([
      ...sym2(crown, [24, h + 2.8, -3.5]),
      ...sym2(crown, [40, h + 3.8, -6]),
      ...sym2(crown, [28, 6.2, -19.5]),
    ]),
    mergeStaticGeometry(sym2(crown, [30, h + 4.8, -2.5])),
    mergeStaticGeometry(sym2(crown, [27, h + 5.9, -3.2])),
  ];
  [buttress, crown, cliffWall, cliffBack].forEach((x) => x.dispose());
  cachedWaterfallPlateauGeos = finalizeAoGeos(
    geos,
    { radius: 7.5, strength: 1.4, hemiWeight: 0.44, groundY: 0, groundHeight: 3.8, groundStrength: 0.44 },
    256,
    3,
    's3_waterfall_plateau'
  );
  return cachedWaterfallPlateauGeos;
}

/** Giant Kaieteur-style Guiana plateau escarpment + animated multi-sheet waterfall and Upper Plateau surface. */
export function createWaterfallPlateau(m, oceanMat = null, sharedWfMat = null) {
  const [g, h] = [new THREE.Group(), 14];
  const upperRiverMesh = freezeOne(
    addPart(
      g,
      new THREE.PlaneGeometry(520, 1750, 1, 1),
      oceanMat || new THREE.MeshBasicMaterial({ color: 0x266c8e, side: THREE.DoubleSide }),
      [0, h, 875],
      RX_NEG
    )
  );
  upperRiverMesh.frustumCulled = false;
  const [rockG, deepG, midG, sunG] = getWaterfallPlateauBakedAoGeometries();
  const id = 's3_waterfall_plateau';
  addTagged(g, rockG, m.waterfallRockMat || m.jungleMossRockMat, id);
  addTagged(g, deepG, m.waterfallCanopyDeepMat || m.jungleCanopyDeepMat, id);
  addTagged(g, midG, m.waterfallCanopyMidMat || m.jungleCanopyMidMat, id);
  addTagged(g, sunG, m.waterfallCanopySunMat || m.jungleCanopySunMat, id);
  const waterfallMat = sharedWfMat || createWaterfallMaterial();
  addM(g, waterfallMat, [buildChute(36, h + 0.2, 22)], ...sym2(buildChute(14, h + 0.2, 19, 8, 8), [10, 0, -0.5]));
  addM(
    g,
    m.jungleWaterFoamMat,
    [createRadialCollarGeometry(5, 29, 26, 2).scale(1.25, 0.65, 1), [0, 0.16, -22], RX_NEG],
    [new THREE.PlaneGeometry(38, 5.5), [0, h + 0.14, 1.2], RX_NEG]
  );
  const mistSpecs = Array.from({ length: 8 }, (_, i) => ({
    x: -17 + (i / 7) * 34,
    y: 2 + (i % 3) * 0.9,
    z: -21.5 - (i % 2) * 1.8,
    scale: 0.95 + (i % 3) * 0.14,
  }));
  const mistInst = buildInstancedMist(mistSpecs, m.jungleMistMat, 4.4);
  g.add(mistInst);
  g.userData = { type: 'waterfall', plateauHeight: h, waterfallMat, mistInst, mistSpecs, upperRiverMesh };
  freezeStaticMatrices(g, [mistInst]);
  return g;
}

/** Distant monumental Guiana waterfall backdrop framing the Level 3 Mecha-Boa Boss arena. */
export function createBossWaterfallBackdrop(m, sharedWfMat = null) {
  const g = addGroup(null, [0, 0, -148]);
  g.visible = false;
  const h = 34;
  const buttress = perturbCanopy(cyl(7.5, 12.5, h + 1.5, 7, 2), 0.22, 0.35);
  const ledge = perturbCanopy(box(28, 11, 14, 3, 2, 2), 0.18, 0.4);
  const crown = perturbCanopy(ico(7.2, 1), 0.24, 0.65).scale(1.5, 0.48, 1.35);
  addM(
    g,
    m.jungleMossRockMat,
    ...sym2(box(120, h, 14), [82, h * 0.5 - 1, 0]),
    [box(58, h, 8), [0, h * 0.5 - 1, -2]],
    ...sym2(buttress, [25, h * 0.5 - 1, 6.2]),
    ...sym2(buttress, [46, h * 0.46, 8.5]),
    [ledge, [-35, 16, 8.2]],
    [ledge, [35, 14, 8.2]]
  );
  addM(
    g,
    m.jungleCanopyDeepMat,
    ...sym2(crown, [34, h + 2.5, 2]),
    ...sym2(crown, [56, h + 3.5, 1]),
    [crown, [-34, 21.5, 9.5]],
    [crown, [34, 19.5, 9.5]]
  );
  addMerged(g, sym2(crown, [38, h + 4.8, 2.5]), m.jungleCanopySunMat);
  const waterfallMat = sharedWfMat || createWaterfallMaterial();
  addM(
    g,
    waterfallMat,
    [buildChute(44, h + 0.4, -9.5), [0, 0, 2]],
    ...sym2(buildChute(15, h * 0.86, -7.2, 8, 8), [16, 0, 3.8])
  );
  addPart(
    g,
    createRadialCollarGeometry(7, 30, 22, 2),
    m.jungleWaterFoamMat,
    [0, 0.16, 11.5],
    RX_NEG,
    [1.2, 0.5, 1]
  );
  const mistSpecs = Array.from({ length: 6 }, (_, i) => ({
    x: -17 + (i / 5) * 34,
    y: 2.2 + (i % 2) * 1.1,
    z: 11.4 + (i % 2) * 1.4,
    scale: 1 + (i % 3) * 0.16,
  }));
  const mistInst = buildInstancedMist(mistSpecs, m.jungleMistMat, 5);
  g.add(mistInst);
  g.userData = { type: 'bossbackdrop', waterfallMat, mistInst, mistSpecs };
  freezeStaticMatrices(g, [mistInst]);
  bakeJungleAO(g, 8.5, 1.35, 0.42, 4.0, 0.42);
  return g;
}

/** Populates the Level 3 Guiana/Amazonia corridor using instanced LOD0/LOD1 batches. */
export function spawnJungleScenery(worldPropsGroup, mats, oceanMat = null, gpuManager = null) {
  const [list, lodSys] = [[], createSceneryLodSystem(worldPropsGroup)];
  const withRefl = (tpl, cap, refl) =>
    Object.assign(lodSys.registerInstancedGroup(tpl, cap), { reflectionTemplateGroup: refl });
  const b = {
    inner: [0, 1].map((v) =>
      withRefl(createJungleBank(mats, v, false), 12, createJungleBankReflectionProxy(mats, v, false))
    ),
    outer: [1, 2].map((v) =>
      withRefl(createJungleBank(mats, v, true), 6, createJungleBankReflectionProxy(mats, v, true))
    ),
    carbet: lodSys.registerInstancedGroup(createRiversideCarbet(mats, 0), 6),
    raft: [0, 1].map((v) => lodSys.registerInstancedGroup(createRiverRaft(mats, v), 3)),
    islet: withRefl(createJungleIslet(mats, 0), 5, createJungleIsletReflectionProxy(mats, 0)),
    snag: lodSys.registerInstancedGroup(createFloodedSnags(mats, 0), 5),
    arch: lodSys.registerHeroHorizonGroup(createJungleArch(mats), 2),
  };
  const pushInst = (batch, x, z, kind, sc, rotY, ud) =>
    pushInstancedSlot(list, batch, x, 14, z, kind, sc, rotY, ud);
  const pushHero = (mesh, y, z, kind, batch = null) => {
    mesh.position.set(0, y, z);
    mesh.visible = false;
    worldPropsGroup.add(mesh);
    const item = makeScenerySlot(mesh, kind);
    list.push(item);
    if (batch) batch.slots.push(item);
  };
  const [tau, side] = [Math.PI * 2, (i) => (i % 2 === 0 ? -1 : 1)];
  for (let i = 0; i < 24; i++)
    pushInst(b.inner[i % 2], side(i) * (30 + ((i * 5) % 9)), -18 - i * 14, 'junglebank', 1.3, (i * 0.85) % tau, {
      type: 'junglebank',
    });
  for (let i = 0; i < 12; i++)
    pushInst(b.outer[i % 2], side(i) * (56 + ((i * 7) % 14)), -25 - i * 28, 'junglebank', 1.68, (i * 1.3) % tau, {
      type: 'junglebank',
    });
  for (let i = 0; i < 6; i++) {
    const s = side(i);
    pushInst(b.carbet, s * (21 + (i % 2) * 1.8), -40 - i * 54, 'carbet', 1.2, s < 0 ? 0.22 : Math.PI - 0.22, {
      type: 'carbet',
      height: 6,
    });
  }
  for (let i = 0; i < 6; i++) {
    const [s, isPirogue] = [side(i), i % 2 === 1];
    pushInst(
      b.raft[i % 2],
      s * (7.2 + ((i * 3) % 5)),
      -28 - i * 54,
      'raft',
      1.32,
      s * 0.22 + ((i % 3) - 1) * 0.2,
      { type: 'raft', isPirogue, height: isPirogue ? 2.8 : 2.7 }
    );
  }
  for (let i = 0; i < 5; i++)
    pushInst(b.islet, side(i) * (16 + ((i * 4) % 7)), -58 - i * 62, 'islet', 1.18, (i * 1.2) % tau, {
      type: 'islet',
      height: 11.2,
    });
  for (let i = 0; i < 5; i++)
    pushInst(b.snag, side(i) * (13 + ((i * 3) % 6)), -74 - i * 58, 'snag', 1.16, (i * 0.95) % tau, {
      type: 'snag',
      height: 11 + (i % 3) * 3.5,
    });
  for (const az of [-115, -265]) pushHero(createJungleArch(mats), 14, az, 'junglearch', b.arch);
  const wfMat = gpuManager?.getOrCreateMaterial
    ? gpuManager.getOrCreateMaterial('s3-waterfall-chute-v1', createWaterfallMaterial, {
        owner: 'sceneryS3',
        scope: 'sector-3',
      })
    : createWaterfallMaterial();
  pushHero(createWaterfallPlateau(mats, oceanMat, wfMat), 0, -1480, 'waterfall');
  list.waterfallRig = list[list.length - 1];
  list.bossBackdrop = createBossWaterfallBackdrop(mats, wfMat);
  worldPropsGroup.add(list.bossBackdrop);
  return attachLodApi(list, lodSys);
}
