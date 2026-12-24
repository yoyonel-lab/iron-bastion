// @ts-check
import * as THREE from 'three';
import { BOSS_AUTO_HITBOXES } from '../physics/entityHitboxes.js';
import { FACTION_ENERGY, hdrColor } from '../graphics/palette.js';
import { applyHorizonDissolve } from '../graphics/surfaceFxShader.js';
import { bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { createRadialCollarGeometry } from '../graphics/waterCollar.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import {
  buildLoftedHull as loft,
  mergeStaticGeometry,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  sym2,
  mkAdditiveMat,
  mkShaderMat,
  RENDER_ORDER,
  box,
  cyl,
  ico,
  oct,
  tor,
  sph,
} from './loft.js';

/**
 * @typedef {import('./loft.js').Vec3Tuple} Vec3Tuple
 * @typedef {import('./loft.js').StaticPartEntry} StaticPartEntry
 * @typedef {{
 *   darkDeckMat: THREE.Material,
 *   reliefArmorMat: THREE.Material,
 *   yellowModuleMat: THREE.Material,
 *   foamCollarMat?: THREE.Material | null
 * }} IronBastionMaterials
 */

const IB_INIT_Z = -58;
const BOSS_INIT_YAW_DEG = 22;
const IB_SHIELD_GEN_MAX_HP = 100;
const IB_BARBETTE_MAX_HP = 75;
const IB_CORE_MAX_HP = 260;

/** @type {Vec3Tuple[]} */
const GEN_POSITIONS = [
  [-4.4, 9, -9.5],
  [4.4, 9, -9.5],
  [-1.5, 9.2, 2.5],
];
/** Process-lifetime cached static geometries (mirrors sharedOilRigGeos/sharedSeaStackGeos; never disposed between waves). */
/** @type {THREE.BufferGeometry[] | null} */
let sharedBossStaticGeos = null;

/**
 * Returns process-cached UV2-unwrapped geometries (`[hullGeo, armorGeo, yellowGeo]`) for `s1_boss_iron_bastion`.
 * @returns {THREE.BufferGeometry[]}
 */
export function getIronBastionBakedAoGeometries() {
  if (sharedBossStaticGeos) return sharedBossStaticGeos;
  const hullRaw = loft(
    '-27 1.2 7 4.2 -.6 .6 .35; -15 8.6 8.4 4.8 -.8 .84 .62; 0 10.6 9 5 -.8 .9 .7; 18 9.8 8.8 4.8 -.8 .88 .68; 26 6.2 8 4.4 -.6 .8 .52'
  );
  const armorRaw = loft('11 2.6 13.8 11.2 8.6 .78; 21 3.1 14.2 11.4 8.6 .78; 24 2 12.6 10.6 8.6 .75');
  const mastRaw = cyl(0.16, 0.42, 6, 8);
  const pedRaw = cyl(2.1, 2.6, 1.1, 12);
  const yellowRaw = loft('12.5 1.9 17.6 15.8 13.6 .82; 19.5 2.2 17.8 15.9 13.6 .82');

  const hullGeo = mergeStaticGeometry([[hullRaw]]);
  /** @type {StaticPartEntry[]} */
  const armorParts = [
    [armorRaw, [3.2, 0, 0]],
    [mastRaw, [3.2, 20.6, 17]],
    ...GEN_POSITIONS.map(([x, y, z]) => /** @type {StaticPartEntry} */ ([pedRaw, [x, y + 0.55, z]])),
  ];
  const armorGeo = mergeStaticGeometry(armorParts);
  const yellowGeo = mergeStaticGeometry([[yellowRaw, [3.2, 0, 0]]]);

  [hullRaw, armorRaw, mastRaw, pedRaw, yellowRaw].forEach((g) => g.dispose());

  const geos = [hullGeo, armorGeo, yellowGeo];
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts('s1_boss_iron_bastion'));
  geos.forEach((g) => {
    tagAoEntityUserData(g, 's1_boss_iron_bastion');
  });
  return (sharedBossStaticGeos = geos);
}

const FRESNEL_V = /* glsl */ `varying vec3 vN, vV; varying float vHorizonDist; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); vHorizonDist = length(mv.xyz); gl_Position = projectionMatrix * mv; }`;
const FRESNEL_F = /* glsl */ `
  uniform vec3 uColor; varying vec3 vN, vV; varying float vHorizonDist;
  float horizonIgn(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
  void main() {
    if (vHorizonDist > 240.0 && (1.0 - smoothstep(240.0, 306.0, vHorizonDist)) <= horizonIgn(gl_FragCoord.xy)) discard;
    float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.6);
    gl_FragColor = vec4(uColor * (0.45 + fres * 1.15), clamp(0.10 + fres * 0.82, 0.08, 0.92) * (1.0 - smoothstep(140.0, 306.0, vHorizonDist)));
  }
`;

/**
 * Builds the Phase 2 Dreadnought Carrier boss `"IRON BASTION"` at `Z = -58 m`, yawed `22 deg`,
 * with 3 shield generators, 4 twin-barrel barbettes, shuttered bridge core, and baked AO.
 * @param {IronBastionMaterials} m
 */
export function createIronBastionBoss(m) {
  const root = Object.assign(
    addGroup(null, [0, 0, IB_INIT_Z], [0, THREE.MathUtils.degToRad(BOSS_INIT_YAW_DEG), 0]),
    {
      visible: false,
    }
  );
  const carrierHull = addGroup(root);
  const [hullGeo, armorGeo, bridgeYellowGeo] = getIronBastionBakedAoGeometries();
  tagAoEntityUserData(addPart(carrierHull, hullGeo, m.darkDeckMat), 's1_boss_iron_bastion');
  if (m.foamCollarMat)
    addPart(
      carrierHull,
      createRadialCollarGeometry(8.5, 16.5, 28, 2),
      m.foamCollarMat,
      [0, 0.12, 1.5],
      [-Math.PI / 2, 0, 0],
      [1.06, 2.28, 1]
    );

  const genPositions = GEN_POSITIONS;
  tagAoEntityUserData(addPart(carrierHull, armorGeo, m.reliefArmorMat), 's1_boss_iron_bastion');
  tagAoEntityUserData(addPart(carrierHull, bridgeYellowGeo, m.yellowModuleMat), 's1_boss_iron_bastion');
  addPart(
    carrierHull,
    box(3.5, 0.7, 0.4),
    applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.3, 3.2) })),
    [3.2, 16.4, 12.4]
  );

  const fresnelDomeMat = mkShaderMat(
    FRESNEL_V,
    FRESNEL_F,
    { uColor: { value: new THREE.Color(0.38, 1.95, 2.95) } },
    'boss1-fresnel-dome-v1',
    { transparent: true, depthWrite: false, side: THREE.FrontSide }
  );
  const [coreGeo, coreMat, ringGeo, domeGeo] = [
    oct(1.15, 0),
    applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.5, 3.2) })),
    tor(1.55, 0.14, 8, 18),
    sph(2.45, 22, 16, 0, Math.PI * 2, 0, Math.PI * 0.62),
  ];
  const shieldGens = genPositions.map((pos, id) => {
    const group = addGroup(carrierHull, pos);
    const rotor = addGroup(group, [0, 2.2, 0]);
    addPart(rotor, coreGeo, coreMat);
    addPart(rotor, ringGeo, m.yellowModuleMat);
    addPart(rotor, ringGeo, m.reliefArmorMat, undefined, [Math.PI / 2, 0, 0]);
    freezeStaticMatrices(rotor);
    const dome = addPart(group, domeGeo, fresnelDomeMat, [0, 0.85, 0]);
    dome.renderOrder = RENDER_ORDER.ADDITIVE_ENERGY_FX;
    freezeStaticMatrices(group, [rotor]);
    return { id, group, rotor, dome, hp: IB_SHIELD_GEN_MAX_HP, maxHp: IB_SHIELD_GEN_MAX_HP, alive: true };
  });

  const [turGeo, singleBar, muzGeo, muzMat] = [
    cyl(1.3, 1.75, 1.4, 10),
    cyl(0.16, 0.22, 3.2, 8),
    sph(0.46, 8, 8),
    mkAdditiveMat(hdrColor(FACTION_ENERGY.bossMuzzle), 0.9),
  ];
  const twinBar = mergeStaticGeometry(sym2(singleBar, [0.42, 0, -1.5], [Math.PI / 2, 0, 0]));
  singleBar.dispose();
  /** @type {Vec3Tuple[]} */
  const barbettePositions = [
    [-8.2, 9, -3.5],
    [8.2, 9, -3.5],
    [-7.6, 9.1, 12.5],
    [7.6, 9.1, 12.5],
  ];
  const barbettes = barbettePositions.map((pos, id) => {
    const group = addGroup(carrierHull, pos);
    freezeOne(addPart(group, turGeo, m.reliefArmorMat, [0, 0.7, 0]));
    const barrelPivot = addGroup(group, [0, 1.1, 0]);
    freezeOne(addPart(barrelPivot, twinBar, m.darkDeckMat));
    const muzzle = Object.assign(addPart(barrelPivot, muzGeo, muzMat, [0, 0.08, -2.9]), { visible: false });
    return {
      id,
      group,
      barrelPivot,
      muzzle,
      recoil: 0,
      fireCooldown: 1.4 + id * 0.55,
      hp: IB_BARBETTE_MAX_HP,
      alive: true,
    };
  });

  const bridgeCoreGroup = addGroup(carrierHull, [0, 13.5, 9.2]);
  const coreSphere = Object.assign(
    addPart(
      bridgeCoreGroup,
      ico(2, 1),
      new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.bossCoreCrimson) })
    ),
    { visible: false }
  );
  const shGeo = box(2.4, 4.6, 0.8);
  const [shutterL, shutterR] = [
    addPart(bridgeCoreGroup, shGeo, m.yellowModuleMat, [-1.2, 0, -2.2]),
    addPart(bridgeCoreGroup, shGeo, m.yellowModuleMat, [1.2, 0, -2.2]),
  ];

  freezeStaticMatrices(carrierHull, [
    ...shieldGens.map((s) => s.group),
    ...barbettes.map((b) => b.group),
    bridgeCoreGroup,
  ]);
  bakeGroupVertexAO(carrierHull, {
    radius: 5.5,
    strength: 1.45,
    minAo: 0.28,
    hemiWeight: 0.4,
    groundY: 0,
    groundHeight: 3.2,
    groundStrength: 0.42,
  });

  return {
    root,
    carrierHull,
    shieldGens,
    barbettes,
    bridgeCoreGroup,
    coreSphere,
    shutterL,
    shutterR,
    subPhase: 'A',
    coreHp: IB_CORE_MAX_HP,
    coreMaxHp: IB_CORE_MAX_HP,
    coreFireTimer: 1.5,
    sinkTimer: 0,
    autoHitboxes: BOSS_AUTO_HITBOXES.ironBastion,
  };
}
