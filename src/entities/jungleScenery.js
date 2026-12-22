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
  buildBossBasinFoliageGeo,
  createJungleFoliageWall,
  createJungleFoliageCanopy,
  createJungleFoliageReflectionProxy,
} from './jungleFoliageCards.js';
import {
  getRiversideCarbetBakedAoGeometries,
  createRiversideCarbet,
  createJungleTreehouse,
  createFloatingLilyPatch,
  getRiverRaftBakedAoGeometries,
  createRiverRaft,
  getJungleArchBakedAoGeometries,
  createJungleArch,
} from './jungleStructures.js';

export {
  getJungleBankBakedAoGeometries,
  createJungleBank,
  createJungleBankReflectionProxy,
  createJungleFoliageWall,
  createJungleFoliageCanopy,
  createJungleFoliageReflectionProxy,
  getFloodedSnagsBakedAoGeometries,
  createFloodedSnags,
  getJungleIsletBakedAoGeometries,
  createJungleIslet,
  createJungleIsletReflectionProxy,
  getRiversideCarbetBakedAoGeometries,
  createRiversideCarbet,
  createJungleTreehouse,
  createFloatingLilyPatch,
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

/** Distant monumental Guiana waterfall backdrop & lush riverbank amphitheater framing the Level 3 Boss arena. */
export function createBossWaterfallBackdrop(m, sharedWfMat = null) {
  const g = addGroup(null, [0, 0, -148]);
  g.visible = false;
  const h = 34;
  const buttress = perturbCanopy(cyl(7.5, 12.5, h + 1.5, 7, 2), 0.22, 0.35);
  const ledge = perturbCanopy(box(28, 11, 14, 3, 2, 2), 0.18, 0.4);
  const crown = perturbCanopy(ico(7.2, 1), 0.24, 0.65).scale(1.5, 0.48, 1.35);
  const shoreRock = perturbCanopy(ico(3.2, 0), 0.28, 0.35).scale(1.4, 0.68, 1.6);
  const driftLog = cyl(0.26, 0.42, 6.2, 5, 1);
  const shoreRocks = [];
  const shoreLogs = [];
  const shoreLilies = [];
  const shoreFlowers = [];
  const lilyPad = cyl(1.3, 1.2, 0.08, 7, 1);
  const lotus = ico(0.3, 0).scale(1.1, 0.65, 1.1);
  for (let i = 0; i < 12; i++) {
    const s = i % 2 === 0 ? -1 : 1;
    const z = 14 + i * 10.6;
    const rx = s * (21.5 + (i % 3) * 2.4);
    shoreRocks.push([shoreRock, [rx, 0.45 + (i % 2) * 0.4, z], [0, i * 1.1, 0]]);
    if (i % 2 === 0) {
      shoreLogs.push([driftLog, [s * 18.8, 0.42, z + 3.2], [Math.PI * 0.46, i * 0.7, s * 0.35]]);
    }
    const lx = s * (12.8 + (i % 4) * 1.35);
    const lz = z - 2.0 + (i % 3) * 2.4;
    shoreLilies.push([lilyPad, [lx, 0.09, lz]], [lilyPad, [lx + s * 1.8, 0.09, lz + 1.6]]);
    if (i % 2 === 0) shoreFlowers.push([lotus, [lx + s * 0.7, 0.27, lz + 0.5]]);
  }
  // Weathered stilt hut & wooden jetty tucked into right basin cove (z_world ~ -60, zero hitbox)
  const hutPost = cyl(0.18, 0.22, 3.8, 5, 1);
  const hutDeck = applyMetricBoxUvs(box(6.8, 0.3, 5.4), 1.8);
  const hutWall = applyMetricBoxUvs(box(4.8, 2.3, 4.2), 1.8);
  const hutRoof = applyMetricBoxUvs(box(6.8, 0.24, 5.8), 1.85);
  const pirogueHull = applyMetricBoxUvs(box(1.5, 0.45, 5.2), 1.8);
  const [hx, hz] = [23.2, 88];
  const shoreMound = perturbCanopy(ico(6.2, 0), 0.24, 0.35).scale(1.65, 0.28, 2.35);
  const shoreMounds = [];
  for (let i = 0; i < 10; i++) {
    const s = i % 2 === 0 ? -1 : 1;
    shoreMounds.push([shoreMound, [s * (26.5 + (i % 3) * 3.5), -0.45, 18 + i * 12.2], [0, i * 0.8, 0]]);
  }
  addM(
    g,
    m.jungleMossRockMat,
    ...sym2(box(120, h, 14), [82, h * 0.5 - 1, 0]),
    [box(58, h, 8), [0, h * 0.5 - 1, -2]],
    ...sym2(buttress, [25, h * 0.5 - 1, 6.2]),
    ...sym2(buttress, [46, h * 0.46, 8.5]),
    [ledge, [-35, 16, 8.2]],
    [ledge, [35, 14, 8.2]],
    ...shoreRocks
  );
  const logsMesh = addM(g, m.jungleTrunkMat, ...shoreLogs);
  addM(
    g,
    m.jungleTrunkMat,
    [hutPost, [hx - 2.4, 1.8, hz - 2.0]],
    [hutPost, [hx + 2.4, 1.8, hz - 2.0]],
    [hutPost, [hx - 2.4, 1.8, hz + 2.0]],
    [hutPost, [hx + 2.4, 1.8, hz + 2.0]]
  );
  addM(
    g,
    m.woodPlankMat,
    [hutDeck, [hx - 0.6, 2.15, hz]],
    [hutWall, [hx + 0.4, 3.45, hz]],
    [pirogueHull, [-16.2, 0.22, 104], [0, 0.26, 0]]
  );
  addM(g, m.thatchRoofMat, [hutRoof, [hx + 0.2, 4.95, hz], [0, 0, -0.18]]);
  for (const lowMesh of [
    logsMesh,
    addM(g, m.jungleEarthMat, ...shoreMounds),
    addM(g, m.jungleGrassMat, ...shoreLilies),
    addM(g, m.tropicalFlowerMat, ...shoreFlowers),
  ])
    lowMesh.userData.reflectionExclude = true;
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
  bakeJungleAO(g, 8.5, 1.35, 0.42, 4.0, 0.42);
  const basinFoliage = addPart(g, buildBossBasinFoliageGeo(1337), m.jungleFoliageCardMat);
  basinFoliage.userData.shadowCaster = false;
  basinFoliage.frustumCulled = false;
  freezeStaticMatrices(g, [mistInst]);
  [shoreRock, shoreMound, driftLog, lilyPad, lotus, hutPost, hutDeck, hutWall, hutRoof, pirogueHull].forEach((x) =>
    x.dispose()
  );
  return g;
}

export const S3_HERO_LAYOUT = Object.freeze({
  carbets: Object.freeze(
    Array.from({ length: 6 }, (_, i) => {
      const s = i % 2 === 0 ? -1 : 1;
      return Object.freeze({
        x: s * (21 + (i % 2) * 1.8),
        z: -40 - i * 54,
        side: s,
        rotY: s < 0 ? 0.22 : Math.PI - 0.22,
        padZ: 15.5,
      });
    })
  ),
  treehouses: Object.freeze(
    [-92, -206, -312].map((z, i) => {
      const s = i % 2 === 0 ? -1 : 1;
      return Object.freeze({ x: s * 23.5, z, side: s, rotY: s < 0 ? 0.25 : Math.PI - 0.25, padZ: 14.5 });
    })
  ),
  arches: Object.freeze([-115, -265].map((z) => Object.freeze({ z, padZ: 12.0 }))),
});

const HARD_STRUCTURE_EXCLUSIONS = Object.freeze([
  ...S3_HERO_LAYOUT.carbets.map((c) => Object.freeze([c.z, c.side, c.padZ])),
  ...S3_HERO_LAYOUT.treehouses.map((t) => Object.freeze([t.z, t.side, t.padZ])),
  ...S3_HERO_LAYOUT.arches.flatMap((a) =>
    Object.freeze([Object.freeze([a.z, -1, a.padZ]), Object.freeze([a.z, 1, a.padZ])])
  ),
]);
const isNearJungleHero = (s, z, pad) =>
  HARD_STRUCTURE_EXCLUSIONS.some(([hz, hs, ez]) => hs === s && Math.abs(z - hz) < (pad ?? ez));

function populateJungleDecor(pushInst, b, side, tau) {
  // Single full-corridor mesh per cluster (ZERO geometry LOD swap, ZERO z-cut popping: smooth IGN dissolve 240-306m!)
  for (let i = 0; i < 36; i++) {
    const s = side(i);
    const z = Math.max(
      -358,
      Math.min(-4, -6 - (i / 36) * 354 + Math.sin(i * 2.3 + 0.7) * 2.2 + Math.cos(i * 5.7) * 1.45)
    );
    const nearHard = isNearJungleHero(s, z);
    const v = (i * 7 + (i >> 2)) % 3;
    const x = s * (nearHard ? 37.5 + (i % 3) * 1.1 : 17.6 + ((i * 5) % 4) * 0.65);
    const rotY = (s > 0 ? 0 : Math.PI) + ((i % 7) - 3) * 0.14;
    const sc = (nearHard ? 1.24 : 1.12) + ((i * 3) % 5) * 0.08;
    pushInst(b.foliageWall[v], x, z, 'junglebank', sc, rotY, { type: 'junglebank' });
  }
  for (let i = 0; i < 24; i++) {
    const s = side(i);
    const z = -11 - (i / 24) * 350 + Math.cos(i * 1.9) * 2.8;
    const nearHard = isNearJungleHero(s, z, 16.0);
    const v = (i * 5 + (i >> 1)) % 3;
    const x = s * (nearHard ? 38.5 + (i % 3) * 1.2 : 21.4 + ((i * 7) % 4) * 0.9);
    const rotY = (i * 2.39996) % tau;
    const sc = 1.08 + ((i * 3) % 4) * 0.09;
    pushInst(b.foliageCanopy[v], x, z, 'junglebank', sc, rotY, { type: 'junglebank' });
  }
  for (let i = 0; i < S3_HERO_LAYOUT.treehouses.length; i++) {
    const th = S3_HERO_LAYOUT.treehouses[i];
    pushInst(b.treehouse, th.x, th.z, 'junglebank', 1.05, th.rotY, {
      type: 'junglebank',
    });
  }
  for (let i = 0; i < 28; i++) {
    const s = side(i);
    pushInst(
      b.lilies,
      s * (9.2 + (i % 4) * 1.05),
      -18 - i * 11.8,
      'lilies',
      0.9 + (i % 3) * 0.16,
      (i * 1.45) % tau,
      {
        type: 'lilies',
      }
    );
  }
}

/** Populates the Level 3 Guiana/Amazonia corridor using instanced full-corridor batches (0 LOD swap). */
export function spawnJungleScenery(worldPropsGroup, mats, oceanMat = null, gpuManager = null) {
  const [list, lodSys] = [[], createSceneryLodSystem(worldPropsGroup)];
  const withRefl = (tpl, cap, refl) =>
    Object.assign(lodSys.registerInstancedGroup(tpl, cap), { reflectionTemplateGroup: refl });
  const b = {
    inner: [0, 1].map((v) =>
      withRefl(createJungleBank(mats, v, false), 16, createJungleBankReflectionProxy(mats, v, false))
    ),
    outer: [1, 2].map((v) =>
      withRefl(createJungleBank(mats, v, true), 10, createJungleBankReflectionProxy(mats, v, true))
    ),
    foliageWall: [0, 1, 2].map((v) =>
      withRefl(createJungleFoliageWall(mats, v), 14, createJungleFoliageReflectionProxy(mats))
    ),
    foliageCanopy: [0, 1, 2].map((v) => lodSys.registerInstancedGroup(createJungleFoliageCanopy(mats, v), 10)),
    carbet: lodSys.registerInstancedGroup(createRiversideCarbet(mats, 0), 6),
    raft: [0, 1].map((v) => lodSys.registerInstancedGroup(createRiverRaft(mats, v), 3)),
    islet: withRefl(createJungleIslet(mats, 0), 5, createJungleIsletReflectionProxy(mats, 0)),
    snag: lodSys.registerInstancedGroup(createFloodedSnags(mats, 0), 5),
    treehouse: lodSys.registerInstancedGroup(createJungleTreehouse(mats), 3),
    lilies: withRefl(
      createFloatingLilyPatch(mats, 0),
      28,
      freezeStaticMatrices(
        addM(new THREE.Group(), mats.jungleGrassMat, [ico(1.6, 0).scale(1.1, 0.08, 1.1), [0, 0.08, 0]])
      )
    ),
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
  for (let i = 0; i < 32; i++) {
    const [s, z] = [side(i), -14 - i * 10.8];
    pushInst(
      b.inner[i % 2],
      s * (26.5 + ((i * 5) % 7) + (isNearJungleHero(s, z, 14.5) ? 10.5 : 0)),
      z,
      'junglebank',
      1.32 + (i % 3) * 0.08,
      (i * 0.85) % tau,
      { type: 'junglebank' }
    );
  }
  for (let i = 0; i < 20; i++)
    pushInst(
      b.outer[i % 2],
      side(i) * (41 + ((i * 7) % 11)),
      -18 - i * 17.5,
      'junglebank',
      1.78 + (i % 3) * 0.12,
      (i * 1.3) % tau,
      { type: 'junglebank' }
    );
  for (let i = 0; i < S3_HERO_LAYOUT.carbets.length; i++) {
    const c = S3_HERO_LAYOUT.carbets[i];
    pushInst(b.carbet, c.x, c.z, 'carbet', 1.2, c.rotY, {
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
  populateJungleDecor(pushInst, b, side, tau);
  for (let i = 0; i < S3_HERO_LAYOUT.arches.length; i++) {
    pushHero(createJungleArch(mats), 14, S3_HERO_LAYOUT.arches[i].z, 'junglearch', b.arch);
  }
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
