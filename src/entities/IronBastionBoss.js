import * as THREE from 'three';
import { BOSS_AUTO_HITBOXES } from '../physics/entityHitboxes.js';
import { FACTION_ENERGY, hdrColor } from '../graphics/palette.js';
import { applyHorizonDissolve } from '../graphics/materials.js';
import { bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { createRadialCollarGeometry } from '../graphics/waterShaders.js';
import { buildLoftedHull, mergeStaticGeometry, mergeStaticParts, freezeStaticMatrices } from './loft.js';

/**
 * Phase 2 Dreadnought Carrier "IRON BASTION" at Z = -58, yawed 22 deg.
 * Sub-phase A: 3 Shield Generators in Fresnel domes + 4 recoiling AA barbettes.
 * Sub-phase B: Bridge Core shutters slide open -> chain-reaction sinking.
 */
export function createIronBastionBoss(mats) {
  const { darkDeckMat, reliefArmorMat, yellowModuleMat, foamCollarMat } = mats;
  const root = new THREE.Group();
  root.position.set(0, 0, -58);
  root.rotation.y = THREE.MathUtils.degToRad(22);
  root.visible = false;

  const carrierHull = new THREE.Group();
  root.add(carrierHull);

  const hullGeo = buildLoftedHull([
    { z: -27, hw: 1.2, topY: 7.0, chineY: 4.2, botY: -0.6, deckFrac: 0.6, keelFrac: 0.35 },
    { z: -15, hw: 8.6, topY: 8.4, chineY: 4.8, botY: -0.8, deckFrac: 0.84, keelFrac: 0.62 },
    { z: 0, hw: 10.6, topY: 9.0, chineY: 5.0, botY: -0.8, deckFrac: 0.9, keelFrac: 0.7 },
    { z: 18, hw: 9.8, topY: 8.8, chineY: 4.8, botY: -0.8, deckFrac: 0.88, keelFrac: 0.68 },
    { z: 26, hw: 6.2, topY: 8.0, chineY: 4.4, botY: -0.6, deckFrac: 0.8, keelFrac: 0.52 },
  ]);
  carrierHull.add(new THREE.Mesh(hullGeo, darkDeckMat));

  if (foamCollarMat) {
    const hullCollar = new THREE.Mesh(createRadialCollarGeometry(8.5, 16.5, 28, 2), foamCollarMat);
    hullCollar.rotation.x = -Math.PI / 2;
    hullCollar.scale.set(1.06, 2.28, 1);
    hullCollar.position.set(0, 0.12, 1.5);
    carrierHull.add(hullCollar);
  }

  const genPositions = [
    new THREE.Vector3(-4.4, 9.0, -9.5),
    new THREE.Vector3(4.4, 9.0, -9.5),
    new THREE.Vector3(-1.5, 9.2, 2.5),
  ];

  const towerGeo = buildLoftedHull([
    { z: 11, hw: 2.6, topY: 13.8, chineY: 11.2, botY: 8.6, deckFrac: 0.78 },
    { z: 21, hw: 3.1, topY: 14.2, chineY: 11.4, botY: 8.6, deckFrac: 0.78 },
    { z: 24, hw: 2.0, topY: 12.6, chineY: 10.6, botY: 8.6, deckFrac: 0.75 },
  ]);
  const mastGeo = new THREE.CylinderGeometry(0.16, 0.42, 6.0, 8);
  const pedestalGeo = new THREE.CylinderGeometry(2.1, 2.6, 1.1, 12);
  carrierHull.add(
    mergeStaticParts(
      [
        [towerGeo, [3.2, 0, 0]],
        [mastGeo, [3.2, 20.6, 17.0]],
        ...genPositions.map((p) => [pedestalGeo, [p.x, p.y + 0.55, p.z]]),
      ],
      reliefArmorMat
    )
  );

  const bridgeTop = new THREE.Mesh(
    buildLoftedHull([
      { z: 12.5, hw: 1.9, topY: 17.6, chineY: 15.8, botY: 13.6, deckFrac: 0.82 },
      { z: 19.5, hw: 2.2, topY: 17.8, chineY: 15.9, botY: 13.6, deckFrac: 0.82 },
    ]),
    yellowModuleMat
  );
  bridgeTop.position.x = 3.2;
  carrierHull.add(bridgeTop);

  const bridgeVisor = new THREE.Mesh(
    new THREE.BoxGeometry(3.5, 0.7, 0.4),
    applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.3, 3.2) }))
  );
  bridgeVisor.position.set(3.2, 16.4, 12.4);
  carrierHull.add(bridgeVisor);

  const fresnelDomeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: { uColor: { value: new THREE.Color(0.38, 1.95, 2.95) } },
    vertexShader: `
      varying vec3 vN;
      varying vec3 vV;
      varying float vHorizonDist;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        vHorizonDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying vec3 vN;
      varying vec3 vV;
      varying float vHorizonDist;
      float horizonIgn(vec2 p) {
        return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
      }
      void main() {
        if (vHorizonDist > 240.0) {
          float hFade = 1.0 - smoothstep(240.0, 306.0, vHorizonDist);
          if (hFade <= horizonIgn(gl_FragCoord.xy)) discard;
        }
        float distFade = 1.0 - smoothstep(140.0, 306.0, vHorizonDist);
        float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.6);
        float alpha = clamp(0.10 + fres * 0.82, 0.08, 0.92) * distFade;
        gl_FragColor = vec4(uColor * (0.45 + fres * 1.15), alpha);
      }
    `,
  });
  fresnelDomeMat.customProgramCacheKey = () => 'boss1-fresnel-dome-v1';

  const coreOctGeo = new THREE.OctahedronGeometry(1.15, 0);
  const coreOctMat = applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.5, 3.2) }));
  const ringTorusGeo = new THREE.TorusGeometry(1.55, 0.14, 8, 18);
  const domeSphereGeo = new THREE.SphereGeometry(2.45, 22, 16, 0, Math.PI * 2, 0, Math.PI * 0.62);

  const shieldGens = genPositions.map((pos, idx) => {
    const genGroup = new THREE.Group();
    genGroup.position.copy(pos);

    const rotor = new THREE.Group();
    rotor.position.y = 2.2;
    const core = new THREE.Mesh(coreOctGeo, coreOctMat);
    const ringA = new THREE.Mesh(ringTorusGeo, yellowModuleMat);
    const ringB = new THREE.Mesh(ringTorusGeo, reliefArmorMat);
    ringB.rotation.x = Math.PI / 2;
    rotor.add(core, ringA, ringB);
    freezeStaticMatrices(rotor);
    genGroup.add(rotor);

    const dome = new THREE.Mesh(domeSphereGeo, fresnelDomeMat);
    dome.position.y = 0.85;
    genGroup.add(dome);
    freezeStaticMatrices(genGroup, [rotor]);

    carrierHull.add(genGroup);
    return { id: idx, group: genGroup, rotor, dome, hp: 100, maxHp: 100, alive: true };
  });

  const barbettePositions = [
    new THREE.Vector3(-8.2, 9.0, -3.5),
    new THREE.Vector3(8.2, 9.0, -3.5),
    new THREE.Vector3(-7.6, 9.1, 12.5),
    new THREE.Vector3(7.6, 9.1, 12.5),
  ];
  const turretBaseGeo = new THREE.CylinderGeometry(1.3, 1.75, 1.4, 10);
  const singleBarrelGeo = new THREE.CylinderGeometry(0.16, 0.22, 3.2, 8);
  const twinBarrelGeo = mergeStaticGeometry([
    [singleBarrelGeo, [-0.42, 0, -1.5], [Math.PI / 2, 0, 0]],
    [singleBarrelGeo, [0.42, 0, -1.5], [Math.PI / 2, 0, 0]],
  ]);
  singleBarrelGeo.dispose();
  const barbMuzzleGeo = new THREE.SphereGeometry(0.46, 8, 8);
  const barbMuzzleMat = new THREE.MeshBasicMaterial({
    color: hdrColor(FACTION_ENERGY.bossMuzzle),
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const barbettes = barbettePositions.map((pos, idx) => {
    const bGroup = new THREE.Group();
    bGroup.position.copy(pos);
    const turret = new THREE.Mesh(turretBaseGeo, reliefArmorMat);
    turret.position.y = 0.7;
    turret.matrixAutoUpdate = false;
    turret.updateMatrix();
    bGroup.add(turret);

    const barrelPivot = new THREE.Group();
    barrelPivot.position.y = 1.1;
    const barrels = new THREE.Mesh(twinBarrelGeo, darkDeckMat);
    barrels.matrixAutoUpdate = false;
    barrels.updateMatrix();
    const muzzle = new THREE.Mesh(barbMuzzleGeo, barbMuzzleMat);
    muzzle.position.set(0, 0.08, -2.9);
    muzzle.visible = false;
    barrelPivot.add(barrels, muzzle);
    bGroup.add(barrelPivot);

    carrierHull.add(bGroup);
    return {
      id: idx,
      group: bGroup,
      barrelPivot,
      muzzle,
      recoil: 0,
      fireCooldown: 1.4 + idx * 0.55,
      hp: 75,
      alive: true,
    };
  });

  const bridgeCoreGroup = new THREE.Group();
  bridgeCoreGroup.position.set(0, 13.5, 9.2);
  const coreSphere = new THREE.Mesh(
    new THREE.IcosahedronGeometry(2.0, 1),
    new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.bossCoreCrimson) })
  );
  coreSphere.visible = false;
  const shutterL = new THREE.Mesh(new THREE.BoxGeometry(2.4, 4.6, 0.8), yellowModuleMat);
  shutterL.position.set(-1.2, 0, -2.2);
  const shutterR = shutterL.clone();
  shutterR.position.x = 1.2;
  bridgeCoreGroup.add(coreSphere, shutterL, shutterR);
  carrierHull.add(bridgeCoreGroup);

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

  const boss = {
    root,
    carrierHull,
    shieldGens,
    barbettes,
    bridgeCoreGroup,
    coreSphere,
    shutterL,
    shutterR,
    subPhase: 'A',
    coreHp: 260,
    coreMaxHp: 260,
    coreFireTimer: 1.5,
    sinkTimer: 0,
    autoHitboxes: BOSS_AUTO_HITBOXES.ironBastion,
  };
  return boss;
}
