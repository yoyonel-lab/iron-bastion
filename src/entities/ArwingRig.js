import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from '../graphics/palette.js';
import { resolveArwingLivery } from '../core/arwingLiveries.js';
import { applyAmbientOcclusion } from '../graphics/materials.js';
import { bindBakedAoAtlasToMaterials } from '../graphics/aoTextures.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../graphics/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import { bakeAssemblyVertexAO, bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { SHIP_EXPLO_LIGHT_FRAG_PARS, bindShipExploLightUniforms } from '../graphics/pyroVfx.js';
import {
  buildLoftedHull as loft,
  buildSweptAirfoil as foil,
  mergeColoredGeometry,
  mergeStaticParts,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  mkAdditiveMat,
  mkShaderMat,
  disposeAll,
  U,
  cyl,
  ico,
  oct,
} from './loft.js';

/** Matches `SHIP_PART_SPECS[id].shaderIdx` for zero-draw-call GPU part masking & scorch shading. */
export const ARWING_PART_INDEX = Object.freeze({
  core: 0,
  gdiff_l: 1,
  gdiff_r: 2,
  wing_inner_l: 3,
  wing_inner_r: 4,
  wing_tip_l: 5,
  wing_tip_r: 6,
});

const STUB_PARENTS = Object.freeze({
  gdiff_l: 'core',
  gdiff_r: 'core',
  wing_inner_l: 'gdiff_l',
  wing_inner_r: 'gdiff_r',
  wing_tip_l: 'wing_inner_l',
  wing_tip_r: 'wing_inner_r',
});

const toLathe = (flat, seg) => {
  const pts = [];
  for (let i = 0; i < flat.length; i += 2) pts.push(new THREE.Vector2(flat[i], flat[i + 1]));
  return new THREE.LatheGeometry(pts, seg).rotateX(Math.PI / 2);
};
const setFloatAttrs = (geo, list) => (
  list.forEach(([k, a, sz]) => geo.setAttribute(k, new THREE.Float32BufferAttribute(a, sz))),
  geo
);
const pushGeoVerts = (acc, src, onVert) => {
  const g = src.index ? src.toNonIndexed() : src;
  const { position: p, normal: n, uv } = g.attributes;
  for (let i = 0; i < p.count; i++) {
    acc.pos.push(p.array[i * 3], p.array[i * 3 + 1], p.array[i * 3 + 2]);
    acc.norm.push(n.array[i * 3], n.array[i * 3 + 1], n.array[i * 3 + 2]);
    acc.uv.push(uv.array[i * 2], uv.array[i * 2 + 1]);
    onVert(acc);
  }
  if (g !== src) g.dispose();
};

function applyArwingDamageShader(mat, uPartHealth) {
  const prev = Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile') ? mat.onBeforeCompile : null;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(mat, sh, r);
    sh.uniforms.uPartHealth = uPartHealth;
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aPartId;\nuniform float uPartHealth[7];\nvarying float vPartHealth;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nint _pid = int(aPartId + 0.5);\nvPartHealth = uPartHealth[_pid];'
      )
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nif (vPartHealth < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }'
      );
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vPartHealth;')
      .replace(
        '#include <opaque_fragment>',
        'if (vPartHealth < 0.0) discard;\nfloat _dmg = clamp(1.0 - vPartHealth, 0.0, 1.0);\nif (_dmg > 0.01) {\n  outgoingLight *= mix(1.0, 0.30, _dmg * 0.85);\n  float _ember = smoothstep(0.50, 0.95, _dmg);\n  outgoingLight += vec3(1.15, 0.34, 0.06) * _ember * 0.45;\n}\n#include <opaque_fragment>'
      );
  };
  mat.customProgramCacheKey = () => 'arwing-part-dmg-v1';
  return mat;
}

function applyShipHullExploReflection(mat, cacheKey) {
  const prev = Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile') ? mat.onBeforeCompile : null;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(mat, sh, r);
    bindShipExploLightUniforms(sh.uniforms);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${SHIP_EXPLO_LIGHT_FRAG_PARS}`)
      .replace(
        'vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;',
        'reflectedLight.directSpecular += evalShipExploPbrLight(vStaticShadowPos, normalize(vStaticShadowNorm), normalize(cameraPosition - vStaticShadowPos), material.diffuseColor, material.metalness, material.roughness, ambientOcclusion);\nvec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;'
      );
  };
  mat.customProgramCacheKey = () => cacheKey;
  return mat;
}

function applyCanopyExploReflection(mat) {
  mat.onBeforeCompile = (sh) => {
    bindShipExploLightUniforms(sh.uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCanopyWPos;\nvarying vec3 vCanopyWN;')
      .replace(
        '#include <beginnormal_vertex>',
        '#include <beginnormal_vertex>\nvCanopyWN = normalize(mat3(modelMatrix) * objectNormal);'
      )
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvCanopyWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vCanopyWPos;\nvarying vec3 vCanopyWN;\n${SHIP_EXPLO_LIGHT_FRAG_PARS}`
      )
      .replace(
        '#include <opaque_fragment>',
        'outgoingLight += evalShipExploPbrLight(vCanopyWPos, normalize(vCanopyWN), normalize(cameraPosition - vCanopyWPos), vec3(0.06), 0.18, 0.06, 1.0) * 1.15;\n#include <opaque_fragment>'
      );
  };
  mat.customProgramCacheKey = () => 'arwing-canopy-explo-v1';
  return mat;
}

function createArwingDepthMaterial(uPartHealth) {
  const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depthMat.onBeforeCompile = (sh) => {
    sh.uniforms.uPartHealth = uPartHealth;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPartId;\nuniform float uPartHealth[7];')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nif (uPartHealth[int(aPartId + 0.5)] < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }'
      );
  };
  depthMat.customProgramCacheKey = () => 'arwing-part-depth-v1';
  return depthMat;
}

const isLowPreset = (preset) => preset === 'MOBILE' || preset === 'PERFORMANCE';
const CLEARCOAT_BY_FINISH = Object.freeze({
  MATTE: Object.freeze([0, 0.45]),
  SATIN: Object.freeze([0.9, 0.05]),
  METALLIC: Object.freeze([1.0, 0.03]),
});
// Coupled to rig geometry: nozzle lathe (z=1.96) + thruster petals (z=2.44), excluding swept wing RCS (|x|=2.86).
export const ARWING_NOZZLE_MASK = Object.freeze({
  Z_MIN: 1.92,
  Z_MAX: 2.52,
  R_MIN: 0.46,
  R_MAX: 0.66,
  OX_Z_MIN: 2.05,
  OX_Z_MAX: 2.55,
  LIP_Z_MIN: 2.14,
  LIP_Z_MAX: 2.64,
});

function applyNozzleThermalShader(mat, uBoostHeat) {
  const prev = Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile') ? mat.onBeforeCompile : null;
  const { Z_MIN, Z_MAX, R_MIN, R_MAX, OX_Z_MIN, OX_Z_MAX, LIP_Z_MIN, LIP_Z_MAX } = ARWING_NOZZLE_MASK;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(mat, sh, r);
    sh.uniforms.uBoostHeat = uBoostHeat;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vNozzlePos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNozzlePos = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uBoostHeat;\nvarying vec3 vNozzlePos;')
      .replace(
        '#include <opaque_fragment>',
        `float _nz = smoothstep(${Z_MIN}, ${Z_MAX}, vNozzlePos.z) * (1.0 - smoothstep(${R_MIN}, ${R_MAX}, length(vNozzlePos.xy)));\nif (_nz > 0.001) {\n  float _ox = smoothstep(${OX_Z_MIN}, ${OX_Z_MAX}, vNozzlePos.z) * (1.0 - smoothstep(${R_MIN}, ${R_MAX}, length(vNozzlePos.xy)));\n  outgoingLight += mix(vec3(0.28, 0.44, 0.88), vec3(0.74, 0.42, 0.16), _ox) * _ox * 0.22;\n  float _heat = _nz * clamp(uBoostHeat, 0.0, 1.0);\n  float _lip = smoothstep(${LIP_Z_MIN}, ${LIP_Z_MAX}, vNozzlePos.z);\n  outgoingLight += mix(vec3(1.25, 0.36, 0.05), vec3(2.2, 0.92, 0.32), _lip) * _heat * _heat * 1.25;\n}\n#include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 'arwing-part-dmg-v2-explo-v1-nozzle-v1';
  return mat;
}

let neutralNormalTex = null;
let neutralOrmhTex = null;
function getNeutralMetalDefaults() {
  if (!neutralNormalTex) {
    neutralNormalTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
    neutralNormalTex.needsUpdate = true;
  }
  if (!neutralOrmhTex) {
    neutralOrmhTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    neutralOrmhTex.needsUpdate = true;
  }
  return [neutralNormalTex, neutralOrmhTex];
}

function buildArwingHullMaterial(spec, uPartHealth, usePhysicalHull) {
  const [color, roughness, metalness, em, env, map, ormh, ao, norm, nSc, phys, metalMap] = spec;
  const usePhys = Boolean(phys && usePhysicalHull);
  const o = { color, roughness, metalness };
  if (em != null) o.emissive = em;
  if (env != null) o.envMapIntensity = env;
  if (map) o.map = map;
  if (ormh || ao) Object.assign(o, { aoMap: ormh, roughnessMap: ormh, aoMapIntensity: ao });
  if (metalMap) o.metalnessMap = metalMap;
  if (norm) Object.assign(o, { normalMap: norm, normalScale: new THREE.Vector2(nSc, nSc) });
  if (usePhys) Object.assign(o, { clearcoat: 0.9, clearcoatRoughness: 0.05 });
  const mat = usePhys ? new THREE.MeshPhysicalMaterial(o) : new THREE.MeshStandardMaterial(o);
  return applyShipHullExploReflection(
    applyAmbientOcclusion(applyArwingDamageShader(mat, uPartHealth)),
    usePhys ? 'arwing-part-dmg-v2-explo-v1-phys' : 'arwing-part-dmg-v2-explo-v1'
  );
}

function createArwingMaterials(tex = {}, uPartHealth, { usePhysicalHull = true, uBoostHeat = null } = {}) {
  const [wMap, bMap, wOrmh, bOrmh, wNorm, bNorm] = [
    tex.arwingWhiteMap || null,
    tex.arwingBlueMap || null,
    tex.arwingWhiteOrmhMap || null,
    tex.arwingBlueOrmhMap || null,
    tex.arwingWhiteNormalMap || null,
    tex.arwingBlueNormalMap || null,
  ];
  const [nNormPh, nOrmhPh] = getNeutralMetalDefaults();
  const [fNorm, fOrmh] = [tex.arwingFrameNormalMap || nNormPh, tex.arwingFrameOrmhMap || nOrmhPh];
  const [sNorm, sOrmh] = [tex.arwingSlateNormalMap || nNormPh, tex.arwingSlateOrmhMap || nOrmhPh];
  const mats = {};
  for (const [k, ...spec] of [
    ['whiteMat', 0xeef3fa, 0.34, 0.24, null, 1.15, wMap, wOrmh, 0.78, wNorm, 0.78, true],
    ['blueMat', 0x1640c4, 0.32, 0.78, 0x05144a, 1.1, bMap, bOrmh, 0.88, bNorm, 0.85, true],
    ['slateMat', 0x738298, 0.36, 0.8, null, 1.1, null, sOrmh, 0.4, sNorm, 0.35, false, sOrmh],
    ['yellowTipMat', SURFACE_HEX.arwingYellow, 0.24, 0.18, 0x553c00],
    ['redTrimMat', SURFACE_HEX.arwingRed, 0.28, 0.2, SURFACE_HEX.arwingRedEmissive],
    ['frameMat', 0x2c3442, 0.36, 0.92, null, 1.25, null, fOrmh, 0.45, fNorm, 0.35, false, fOrmh],
    ['plainSlateMat', SURFACE_HEX.arwingSlate, 0.36, 0.42],
    [
      'plainBlueMat',
      SURFACE_HEX.arwingCobalt,
      0.42,
      0.72,
      SURFACE_HEX.arwingCobaltEmissive,
      0.56,
      bMap,
      bOrmh,
      0.9,
    ],
    ['plainRedMat', SURFACE_HEX.arwingRed, 0.3, 0.14, SURFACE_HEX.arwingRedEmissive],
  ]) {
    mats[k] = buildArwingHullMaterial(spec, uPartHealth, usePhysicalHull);
  }
  if (uBoostHeat) applyNozzleThermalShader(mats.frameMat, uBoostHeat);
  const engCol = hdrColor(FACTION_ENERGY.arwingEngine);
  return Object.assign(mats, {
    charredStubMat: applyAmbientOcclusion(
      new THREE.MeshStandardMaterial({ color: 0x161b24, emissive: 0x3b1204, roughness: 0.85, metalness: 0.55 })
    ),
    stubEmberMat: new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.fbCore) }),
    glassMat: applyCanopyExploReflection(
      new THREE.MeshPhysicalMaterial({
        color: SURFACE_HEX.arwingGlass,
        roughness: 0.05,
        metalness: usePhysicalHull ? 0.48 : 0.14,
        clearcoat: 1,
        clearcoatRoughness: 0.03,
        iridescence: usePhysicalHull ? 1.0 : 0,
        iridescenceIOR: 1.62,
        iridescenceThicknessMinimum: 240,
        iridescenceThicknessMaximum: 520,
        envMapIntensity: usePhysicalHull ? 2.35 : 1.6,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      })
    ),
    hdrCyanMat: applyArwingDamageShader(new THREE.MeshBasicMaterial({ color: engCol }), uPartHealth),
    plainCyanMat: new THREE.MeshBasicMaterial({ color: engCol }),
    hdrMachMat: mkAdditiveMat(hdrColor(FACTION_ENERGY.arwingMach), 0.86, { side: THREE.DoubleSide }),
  });
}

function appendThrusterPetals(frameParts, slateParts, cx, cy, zStart, r, len, count, pid) {
  const w = (Math.PI * r) / count;
  const petal = loft(
    `0 ${w * 0.82} .032 .012 -.022 .72; ${len * 0.55} ${w * 0.72} .024 .008 -.018 .68; ${len} ${w * 0.46} .012 0 -.012 .6`
  );
  slateParts.push([
    cyl(r * 1.08, r * 1.15, 0.14, Math.max(14, count * 2), 1, false).rotateX(Math.PI / 2),
    [cx, cy, zStart - 0.05],
    null,
    pid,
  ]);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    frameParts.push([
      petal,
      [cx + Math.cos(a) * r, cy + Math.sin(a) * r, zStart],
      [0.11, 0, a - Math.PI / 2],
      pid,
    ]);
  }
}

function buildFuselageAndCanopy(B, mats) {
  const [W, , S, Y, R, F, C] = B;
  for (const [b, spec] of [
    [
      S,
      '-6.05 .01 -.05 -.06 -.07 .34 .34; -5.45 .085 0 -.04 -.08 .36 .38; -4.85 .17 .06 -.02 -.1 .38 .42; -4.3 .25 .13 0 -.13 .4 .44',
    ],
    [
      W,
      '-4.3 .25 .13 0 -.13 .4 .44; -3.55 .36 .2 .02 -.17 .4 .46; -2.7 .48 .29 .05 -.22 .42 .48; -1.85 .6 .38 .07 -.27 .42 .5; -1.05 .69 .45 .09 -.31 .44 .52; -.25 .72 .48 .1 -.33 .46 .52; .55 .68 .46 .08 -.31 .46 .5; 1.25 .62 .42 .06 -.29 .48 .48; 1.85 .53 .37 .05 -.26 .5 .48; 2.32 .42 .31 .04 -.22 .52 .5',
    ],
    [W, '-4.3 .055 .17 .14 .1 .52; -3.05 .125 .31 .26 .2 .52; -1.82 .175 .43 .38 .32 .52'],
    [S, '-4.15 .03 .185 .17 .15; -1.9 .056 .445 .42 .39'],
    [
      W,
      '.25 .38 .84 .59 .38 .38; .72 .43 .88 .61 .39 .36; 1.28 .41 .82 .58 .36 .38; 1.88 .34 .66 .48 .32 .42; 2.38 .24 .44 .35 .27 .48',
    ],
    [F, '1.25 .11 .82 .76 .68 .75; 1.98 .12 .66 .58 .48 .75; 2.42 .095 .46 .4 .32 .72'],
    [F, '-3.55 .07 -.12 -.22 -.3; -.8 .24 -.26 -.39 -.48; 1.95 .22 -.2 -.31 -.38'],
    [S, '1.72 .48 .38 .05 -.26 .52 .5; 2.36 .41 .32 .04 -.23 .54 .52'],
    [F, '-1.92 .028 .42 .39 .36; -1.05 .032 .77 .74 .71; -.12 .032 .87 .84 .81; .44 .028 .85 .82 .79'],
    [W, '-.68 .13 .62 .52 .42; -.44 .16 .67 .55 .4; -.2 .12 .6 .5 .4'],
  ])
    b.push([loft(spec)]);
  const sideSpecs = [
    [
      W,
      '.25 .16 .54 .44 .26 .55; 1.15 .22 .58 .45 .22 .5; 2.05 .18 .44 .32 .14 .48; 2.46 .1 .26 .18 .08 .45',
      0.44,
      0,
      -0.34,
    ],
    [F, '.65 .09 .36 .28 .18; 1.95 .11 .3 .22 .12', 0.58, 0.04, -0.28],
    [R, '.52 .04 .67 .63 .6; 1.15 .055 .69 .64 .59; 1.72 .035 .57 .53 .5', 0.34, 0, -0.28],
    [Y, '-1.65 .045 .26 .23 .2; -1.1 .075 .32 .28 .24', 0.46, 0, -0.22],
  ];
  for (const s of [-1, 1])
    for (const [b, spec, x, y, rz] of sideSpecs) b.push([loft(spec), [s * x, y, 0], [0, 0, s * rz]]);
  for (const cz of [-1.05, -0.15, 0.38])
    F.push([loft(`${cz - 0.032} .43 .84 .56 .34 .42; ${cz + 0.032} .43 .84 .56 .34 .42`)]);
  C.push([new THREE.PlaneGeometry(0.25, 0.12), [0, 0.54, -0.88], [-0.36, 0, 0]]);
  return {
    canopyMesh: new THREE.Mesh(
      loft(
        '-1.9 .2 .4 .34 .29 .46; -1.35 .34 .62 .46 .33 .44; -.75 .42 .79 .55 .35 .42; -.1 .43 .85 .59 .36 .4; .42 .38 .83 .58 .38 .38'
      ),
      mats.glassMat
    ),
    pilotVisor: new THREE.Mesh(loft('-.7 .11 .6 .55 .49; -.55 .14 .61 .55 .49'), mats.plainRedMat),
  };
}

function buildGDiffuserBlades(rollSpinPivot, B, mats) {
  const [, BL, SL, , , FR, CY] = B;
  const gBlade = loft(
    '-3.75 .014 -.02 -.05 -.08 .24 .24; -2.75 .125 .32 .01 -.24 .22 .28; -1.65 .21 .72 .05 -.42 .2 .26; -.5 .25 1.16 .08 -.54 .18 .24; .5 .24 1.56 .1 -.56 .18 .24; 1.32 .2 1.9 .12 -.46 .16 .26; 1.95 .13 2.02 .14 -.28 .15 .28; 2.34 .048 .5 .06 -.12 .24 .34'
  );
  const gFlange = loft('-1.9 .055 .42 .22 .04; .6 .082 .86 .48 .06; 1.75 .068 .82 .42 .02');
  const gTrench = loft('-2.65 .042 .26 .16 .06; -.85 .072 .56 .42 .26; 1.35 .062 .78 .64 .46');
  const muzzle = loft('-3.2 .046 .046 0 -.046; -2.65 .068 .068 0 -.068');
  const ventShroud = loft(
    '.75 .26 -.1 -.24 -.36 .65 .38; 1.55 .29 -.08 -.25 -.39 .62 .34; 2.25 .25 -.14 -.29 -.43 .5 .26; 2.95 .14 -.24 -.36 -.48 .34 .18; 3.62 .018 -.36 -.42 -.48 .2 .16'
  );
  const upperRib = loft('.85 .18 .34 .24 .14 .55; 1.85 .2 .32 .22 .12 .52; 2.42 .14 .22 .15 .08 .46');
  const cyanStrip = loft('-2.2 .024 .3 .25 .2; 1.15 .026 .74 .68 .62');
  const rudderGeo = loft('-.16 .035 .38 0 -.32; .16 .012 .26 0 -.22');
  const barrel = cyl(0.042, 0.058, 2.45, 10).rotateX(Math.PI / 2);
  const turbine = toLathe(
    [0.16, 0, 0.32, 0.22, 0.35, 0.72, 0.33, 1.32, 0.28, 1.62, 0.24, 1.72, 0.18, 1.72, 0.18, 1.25],
    18
  );
  const sideCollar = cyl(0.068, 0.088, 0.09, 10);

  return [-1, 1].map((s) => {
    const [sx, sy, nx, ny, cant, pid] = [
      s * 1.02,
      0.06,
      s * 0.88,
      -0.02,
      -s * 0.24,
      s < 0 ? ARWING_PART_INDEX.gdiff_l : ARWING_PART_INDEX.gdiff_r,
    ];
    FR.push(
      [foil([s * 0.48, 0.02, -0.45], 2.15, 0.22, [sx, sy, -0.15], 2.25, 0.26), null, null, ARWING_PART_INDEX.core],
      [gFlange, [sx - s * 0.13, sy + 0.04, 0], [0, 0, cant], pid],
      [gTrench, [sx + s * 0.17, sy, 0], [0, 0, cant], pid],
      [barrel, [sx + s * 0.21, sy + 0.14, -1.85], null, pid],
      [turbine, [nx, ny, 0.72], null, pid],
      [sideCollar, [sx + s * 0.28, sy + 0.09, 0.45], [0, 0, -s * (Math.PI / 2)], pid]
    );
    BL.push(
      [gBlade, [sx, sy, 0], [0, 0, cant], pid],
      [ventShroud, [nx + s * 0.05, ny, 0], [0, 0, cant * 0.55], pid]
    );
    SL.push([muzzle, [sx + s * 0.21, sy + 0.14, 0], null, pid], [upperRib, [nx, ny, 0], null, pid]);
    CY.push([cyanStrip, [sx + s * 0.19, sy, 0], [0, 0, cant], pid]);
    appendThrusterPetals(FR, SL, nx, ny, 2.36, 0.23, 0.28, 10, pid);
    const piv = addGroup(rollSpinPivot, [sx + s * 0.12, sy + 0.55, 2.12]);
    freezeOne(addPart(piv, rudderGeo, mats.plainBlueMat, null, [0, 0, cant]));
    return piv;
  });
}

function buildCrankedMainWings(rollSpinPivot, B, mats) {
  const [W, , S, Y, , F] = B;
  const [rcsC, brkC] = [cyl(0.062, 0.08, 0.052, 10), cyl(0.058, 0.08, 0.11, 10)];
  const strakeGeo = loft('1.05 .03 -.08 -.18 -.26 .45; 2.05 .02 -.09 -.2 -.3 .35; 2.58 .01 -.12 -.19 -.24 .3');
  const foils = [
    [W, 1.04, 0.06, -0.15, 2.58, 0.23, 1.72, -0.04, 0.42, 2.04, 0.18, 0],
    [W, 1.72, -0.04, 0.42, 2.04, 0.18, 2.38, -0.08, 1.08, 1.44, 0.125, 0],
    [W, 2.38, -0.08, 1.08, 1.44, 0.125, 2.92, 0.04, 1.78, 0.94, 0.08, 0],
    [F, 1.32, -0.14, 0.65, 1.42, 0.15, 2.18, -0.18, 1.38, 1.04, 0.11, 0],
    [S, 1.46, -0.19, 1.02, 0.86, 0.07, 2.08, -0.22, 1.6, 0.62, 0.052, 0],
    [S, 1.3, 0.07, 0.74, 0.9, 0.03, 2.02, -0.025, 1.24, 0.72, 0.024, 0],
    [S, 2.02, -0.025, 1.24, 0.72, 0.024, 2.58, 0.03, 1.72, 0.48, 0.018, 0],
    [F, 1.38, 0.032, 1.56, 0.2, 0.036, 2.02, -0.04, 1.9, 0.16, 0.028, 0],
    [F, 2.02, -0.04, 1.9, 0.16, 0.028, 2.64, 0.024, 2.26, 0.13, 0.022, 0],
    [Y, 2.88, 0.05, 1.76, 0.96, 0.082, 3.85, 0.36, 3.52, 0.16, 0.024, 1],
  ];
  const strakes = [
    [1.36, 0.01, 0.12, 1.54, -0.014, 0.28, 0.32, 0.052],
    [1.76, -0.044, 0.48, 1.94, -0.056, 0.66, 0.28, 0.045],
    [2.26, -0.068, 0.98, 2.44, -0.052, 1.18, 0.22, 0.036],
  ];
  return [-1, 1].map((s) => {
    const [inId, tipId] =
      s < 0
        ? [ARWING_PART_INDEX.wing_inner_l, ARWING_PART_INDEX.wing_tip_l]
        : [ARWING_PART_INDEX.wing_inner_r, ARWING_PART_INDEX.wing_tip_r];
    for (const [b, x0, y0, z0, rc, rt, x1, y1, z1, tc, tt, isTip] of foils)
      b.push([foil([s * x0, y0, z0], rc, rt, [s * x1, y1, z1], tc, tt), null, null, isTip ? tipId : inId]);
    for (const [x0, y0, z0, x1, y1, z1, ch, th] of strakes)
      S.push([
        foil([s * x0, y0, z0 - 0.07], ch, th, [s * x1, y1, z1 - 0.04], ch * 0.72, th * 0.75),
        null,
        null,
        inId,
      ]);
    F.push(
      [strakeGeo, [s * 2.18, 0, 0], [0, 0, s * 0.24], inId],
      [rcsC, [s * 2.86, 0.072, 2.08], null, inId],
      [rcsC, [s * 2.86, -0.015, 2.08], [Math.PI, 0, 0], inId],
      [brkC, [s * 1.62, -0.025, 0.32], [-Math.PI / 2, -s * 0.62, 0], inId]
    );
    const piv = addGroup(rollSpinPivot, [s * 2, -0.025, 1.92]);
    freezeOne(
      addPart(
        piv,
        foil([-s * 0.68, 0.04, -0.44], 0.34, 0.056, [s * 0.68, 0.06, 0.44], 0.24, 0.04),
        mats.plainSlateMat
      )
    );
    return piv;
  });
}

function buildFractureStubs(rollSpinPivot, mats) {
  const [stubs, stubGeo, emberGeo] = [{}, new THREE.DodecahedronGeometry(0.18, 0), oct(0.095, 0)];
  for (const [id, x, y, z, sx, sy, sz] of [
    ['gdiff', 0.94, 0.04, 0.35, 1.05, 0.95, 2.4],
    ['wing_inner', 1.22, 0.04, 0.65, 0.8, 0.62, 2.1],
    ['wing_tip', 2.88, 0.06, 2.08, 0.6, 0.4, 1.35],
  ]) {
    for (const s of [-1, 1]) {
      const grp = addGroup(rollSpinPivot, [s * x, y, z]);
      freezeOne(addPart(grp, stubGeo, mats.charredStubMat, null, null, [sx, sy, sz]));
      freezeOne(addPart(grp, emberGeo, mats.stubEmberMat, null, null, [sx * 0.72, sy * 0.72, sz * 0.65]));
      grp.visible = false;
      stubs[`${id}_${s < 0 ? 'l' : 'r'}`] = freezeOne(grp);
    }
  }
  return stubs;
}

/** Builds pre-centered, world-scaled (0.68x) vertex-colored BufferGeometries for the 6 detachable Arwing assemblies. */
export function createArwingDebrisGeometries(worldScale = 0.68) {
  const gBlade = loft(
    '-3.65 .015 -.02 -.05 -.08 .25 .25; -2.45 .16 .34 .02 -.26 .22 .28; -.95 .25 .82 .06 -.5 .2 .24; .55 .24 1.34 .1 -.64 .18 .22; 1.88 .16 1.78 .16 -.34 .16 .24; 2.38 .05 .34 .02 -.1 .25 .35'
  );
  const barrel = cyl(0.042, 0.058, 2.45, 8).rotateX(Math.PI / 2);
  const geos = {};
  const mk = (parts) => mergeColoredGeometry(parts).scale(worldScale, worldScale, worldScale);
  for (const s of [-1, 1]) {
    const [suf, off] = [s < 0 ? 'l' : 'r', [-s * 1.95, 0, -0.85]];
    geos[`gdiff_${suf}`] = mk([
      [gBlade, SURFACE_HEX.arwingCobalt, [0, 0, 0], [0, 0, -s * 0.22]],
      [barrel, SURFACE_HEX.arwingDark, [s * 0.24, 0.14, -1.75]],
    ]);
    geos[`wing_inner_${suf}`] = mk([
      [
        foil([s * 1.04, 0.06, -0.15], 2.58, 0.23, [s * 2.02, -0.06, 0.72], 1.72, 0.15),
        SURFACE_HEX.arwingWhite,
        off,
      ],
      [
        foil([s * 2.02, -0.06, 0.72], 1.72, 0.15, [s * 2.92, 0.04, 1.78], 0.94, 0.08),
        SURFACE_HEX.arwingWhite,
        off,
      ],
      [
        foil([s * 1.3, 0.07, 0.74], 0.9, 0.03, [s * 2.02, -0.025, 1.24], 0.72, 0.024),
        SURFACE_HEX.arwingSlate,
        off,
      ],
      [
        foil([s * 2.02, -0.025, 1.24], 0.72, 0.024, [s * 2.58, 0.03, 1.72], 0.48, 0.018),
        SURFACE_HEX.arwingSlate,
        off,
      ],
    ]);
    geos[`wing_tip_${suf}`] = mk([
      [
        foil([s * 2.88, 0.05, 1.76], 0.96, 0.082, [s * 3.85, 0.36, 3.52], 0.16, 0.024),
        SURFACE_HEX.arwingYellow,
        [-s * 3.35, -0.2, -2.55],
      ],
    ]);
  }
  disposeAll(gBlade, barrel);
  for (const geo of Object.values(geos))
    bakeAssemblyVertexAO([geo], { radius: 1.6, strength: 1.35, hemiWeight: 0.25 });
  return geos;
}

const ROLL_DISC_V = /* glsl */ `varying vec2 vLocalPos; void main(){ vLocalPos = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ROLL_DISC_F = /* glsl */ `
  uniform float uTime, uProgress, uOpacity, uRollDir, uDeflectFlash; uniform vec3 uColorInner, uColorOuter; varying vec2 vLocalPos;
  void main() {
    float rn = clamp((length(vLocalPos) - 0.95) / 4.35, 0.0, 1.0); if (rn <= 0.001 || rn >= 0.999) discard;
    float ang = atan(vLocalPos.y, vLocalPos.x), spin = uTime * 19.0 * uRollDir + uProgress * 12.56637 * uRollDir;
    float wb = 0.52 + 0.48 * cos((ang - spin) * 2.0), am = mix(wb, wb * (0.55 + 0.45 * sin((ang - spin * 1.45 + rn * 2.6 * uRollDir) * 3.0 + sin(rn * 12.0))), 0.55);
    float r = exp(-pow((rn - 0.30) / 0.065, 2.0)) * 0.42 + exp(-pow((rn - 0.62) / 0.075, 2.0)) * 0.68 + exp(-pow((rn - 0.86) / 0.055, 2.0)) * 0.92;
    float d = (r * (0.28 + 0.72 * am) + exp(-pow((rn - 0.93) / 0.028, 2.0)) * 0.65 * (0.35 + 0.65 * wb)) * smoothstep(0.0, 0.14, rn) * (1.0 - smoothstep(0.88, 1.0, rn));
    vec3 col = mix(uColorInner, uColorOuter, smoothstep(0.18, 0.86, rn)) + vec3(0.75, 0.95, 1.0) * (uDeflectFlash * 1.65);
    float a = clamp(d * (0.44 + uDeflectFlash * 0.56) * uOpacity, 0.0, 1.0); if (a < 0.008) discard; gl_FragColor = vec4(col * a, a);
  }
`;
const ROLL_SHROUD_V = /* glsl */ `varying vec2 vUv; varying vec3 vNormalView, vViewPos; void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewPos = -mv.xyz; vNormalView = normalize(normalMatrix * normal); gl_Position = projectionMatrix * mv; }`;
const ROLL_SHROUD_F = /* glsl */ `
  uniform float uTime, uProgress, uOpacity, uRollDir, uDeflectFlash, uPhaseMode; uniform vec3 uColorInner, uColorOuter; varying vec2 vUv; varying vec3 vNormalView, vViewPos;
  void main() {
    float fr = pow(1.0 - abs(dot(normalize(vNormalView), normalize(vViewPos))), 1.55), ax = smoothstep(0.0, 0.22, vUv.y) * (1.0 - smoothstep(0.76, 1.0, vUv.y));
    float b = smoothstep(0.32, 0.94, 0.5 + 0.5 * sin(vUv.x * 12.5663706 - vUv.y * 5.2 * uRollDir - uTime * 18.0 * uRollDir - uProgress * 9.0 * uRollDir));
    float rm = (0.06 + 0.42 * b * (0.45 + 0.55 * sin(vUv.x * 37.6991118 + vUv.y * 8.0 * uRollDir - uTime * 24.0 * uRollDir)) + 0.52 * fr) * ax;
    float pm = (0.14 + 0.28 * (0.5 + 0.5 * sin(vUv.x * 37.6991118 + uTime * 2.2) * sin(vUv.y * 18.85)) + 0.55 * fr) * ax;
    vec3 col = mix(uColorOuter, uColorInner, clamp(fr + uDeflectFlash * 0.6, 0.0, 1.0)) + vec3(0.65, 0.92, 1.0) * (uDeflectFlash * 1.45);
    float a = clamp(mix(rm, pm, uPhaseMode) * (0.38 + uDeflectFlash * 0.52) * uOpacity, 0.0, 1.0); if (a < 0.008) discard; gl_FragColor = vec4(col * a, a);
  }
`;
const ADD_DBL = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide };

function buildBarrelRollVortex(attitudePivot) {
  const uniforms = {
    uTime: U(0),
    uProgress: U(0),
    uOpacity: U(0),
    uRollDir: U(1),
    uDeflectFlash: U(0),
    uPhaseMode: U(0),
    uColorInner: U(new THREE.Color(0.55, 0.88, 1)),
    uColorOuter: U(new THREE.Color(0.24, 0.74, 0.98)),
  };
  const discMat = mkShaderMat(ROLL_DISC_V, ROLL_DISC_F, uniforms, 'arwing-roll-vortex-disc-v1', ADD_DBL);
  const shroudMat = mkShaderMat(ROLL_SHROUD_V, ROLL_SHROUD_F, uniforms, 'arwing-roll-vortex-shroud-v1', ADD_DBL);
  const group = addGroup(attitudePivot);
  group.visible = false;
  const disc = addPart(group, new THREE.RingGeometry(0.95, 5.3, 36, 1), discMat, [0, 0.05, 0.72]);
  const shroud = addPart(group, cyl(3.45, 4.35, 6.2, 28, 1, true).rotateX(Math.PI / 2), shroudMat, [0, 0.04, 0.6]);
  return { group, disc, shroud, discMat, shroudMat, uniforms };
}

const SHELL_V = /* glsl */ `
  attribute float aPartId; uniform float uPartHealth[7]; varying vec3 vNormalView, vViewPos, vLocalPos; varying float vPartHealth;
  void main() {
    vPartHealth = uPartHealth[int(aPartId + 0.5)]; vLocalPos = position;
    vec4 mv = modelViewMatrix * vec4(position + normal * 0.062, 1.0); vViewPos = -mv.xyz; vNormalView = normalize(normalMatrix * normal);
    gl_Position = vPartHealth < 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
  }
`;
const SHELL_F = /* glsl */ `
  uniform float uTime, uProgress, uIntensity; uniform vec3 uColorInner, uColorOuter; varying vec3 vNormalView, vViewPos, vLocalPos; varying float vPartHealth;
  void main() {
    if (vPartHealth < 0.0) discard;
    float ndv = 1.0 - abs(dot(normalize(vNormalView), normalize(vViewPos))), fr = ndv * ndv;
    float dz = clamp(1.0 - abs(clamp((vLocalPos.z + 4.4) * 0.125, 0.0, 1.0) - uProgress) * 3.2, 0.0, 1.0);
    float b0 = 1.0 - min(abs(sin(vLocalPos.x * 9.5 + vLocalPos.z * 6.5 - uTime * 26.0)), abs(sin(vLocalPos.y * 12.0 - vLocalPos.z * 11.0 + uTime * 31.0))), bolt = (b0 * b0) * (b0 * b0);
    vec3 col = mix(uColorOuter, uColorInner, clamp(fr * 0.65 + bolt * 0.85 + dz * dz * 0.5, 0.0, 1.0));
    float a = clamp((fr * 0.92 + dz * dz * 0.85 + bolt * 1.15) * uIntensity, 0.0, 1.0); if (a < 0.01) discard; gl_FragColor = vec4(col * (1.2 + uIntensity * 1.15) * a, a);
  }
`;

function mergeConformalShellGeometries(geos) {
  const valid = geos.filter((g) => g?.attributes?.position && g.attributes.normal);
  const tv = valid.reduce((s, g) => s + g.attributes.position.count, 0);
  const ti = valid.reduce((s, g) => s + (g.index ? g.index.count : g.attributes.position.count), 0);
  const [pos, norm, pid, idx] = [
    new Float32Array(tv * 3),
    new Float32Array(tv * 3),
    new Float32Array(tv),
    new Uint32Array(ti),
  ];
  let [vOff, iOff] = [0, 0];
  for (const g of valid) {
    pos.set(g.attributes.position.array, vOff * 3);
    norm.set(g.attributes.normal.array, vOff * 3);
    if (g.attributes.aPartId) pid.set(g.attributes.aPartId.array, vOff);
    const len = g.index ? g.index.count : g.attributes.position.count;
    for (let k = 0; k < len; k++) idx[iOff + k] = (g.index ? g.index.array[k] : k) + vOff;
    iOff += len;
    vOff += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('aPartId', new THREE.BufferAttribute(pid, 1));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

function buildArwingEnergyShell(rollSpinPivot, sourceMeshes, uPartHealth) {
  const uniforms = {
    uPartHealth,
    uTime: U(0),
    uProgress: U(0),
    uIntensity: U(0),
    uColorInner: U(new THREE.Color(2.4, 1.85, 0.55)),
    uColorOuter: U(new THREE.Color(1.45, 0.92, 0.16)),
  };
  const mat = mkShaderMat(SHELL_V, SHELL_F, uniforms, 'arwing-energy-shell-v1', {
    ...ADD_DBL,
    side: THREE.FrontSide,
  });
  const mesh = addPart(rollSpinPivot, mergeConformalShellGeometries(sourceMeshes.map((m) => m.geometry)), mat);
  Object.assign(mesh, {
    visible: false,
    castShadow: false,
    receiveShadow: false,
    renderOrder: 4,
    userData: { isEnergyShell: true },
  });
  return { mesh, mat, uniforms };
}

/** SSOT 6-DOF RCS propulsion ports in `rollSpinPivot` local space. */
export const RCS_JET_SPECS = Object.freeze(
  [
    ...[-1, 1].flatMap((s) =>
      [1, -1].map((d) => [
        `${s < 0 ? 'L' : 'R'}_${d > 0 ? 'UP' : 'DN'}`,
        [s * 2.86, d > 0 ? 0.095 : -0.025, 2.08],
        [0, d, 0],
        `wing_inner_${s < 0 ? 'l' : 'r'}`,
        1.25,
        1.22,
      ])
    ),
    ...[
      ['SIDE', 1.3, 0.15, 0.45, 1, 0, 0, 'gdiff', 1.45, 1.28],
      ['BRAKE', 1.62, -0.025, 0.28, 0.58, 0.08, -0.81, 'wing_inner', 1.85, 1.32],
      ['BOOST', 1.22, 0.06, 2.38, 0.22, 0, 0.975, 'gdiff', 2.05, 1.35],
    ].flatMap(([k, x, y, z, dx, dy, dz, wp, lm, rm]) =>
      [-1, 1].map((s) => [
        `${k}_${s < 0 ? 'L' : 'R'}`,
        [s * x, y, z],
        [s * dx, dy, dz],
        `${wp}_${s < 0 ? 'l' : 'r'}`,
        lm,
        rm,
      ])
    ),
  ].map(([id, origin, dir, wingPart, lenMul, radMul]) =>
    Object.freeze({ id, origin, dir, wingPart, lenMul, radMul })
  )
);

const RCS_V = /* glsl */ `
  attribute float aJetIdx, aJetLayer; attribute vec3 aJetOrigin, aJetAxis; uniform float uJetPower[10], uTime;
  varying vec2 vUv; varying float vPower, vLayer; varying vec3 vNormalView, vViewPos;
  float pickJetPower(float i) {
    if (i < 0.5) return uJetPower[0]; if (i < 1.5) return uJetPower[1]; if (i < 2.5) return uJetPower[2];
    if (i < 3.5) return uJetPower[3]; if (i < 4.5) return uJetPower[4]; if (i < 5.5) return uJetPower[5];
    if (i < 6.5) return uJetPower[6]; if (i < 7.5) return uJetPower[7]; if (i < 8.5) return uJetPower[8]; return uJetPower[9];
  }
  void main() {
    vUv = uv; vLayer = aJetLayer; float pwr = pickJetPower(aJetIdx); vPower = pwr; vec3 lo = position - aJetOrigin, pos = aJetOrigin;
    if (pwr > 0.005) {
      float fl = 1.0 + 0.09 * sin(uTime * 86.0 + aJetIdx * 2.3 + uv.y * 5.0), ax = dot(lo, aJetAxis);
      pos += aJetAxis * (ax * (0.58 + pwr * 1.95) * fl) + (lo - aJetAxis * ax) * (0.72 + pwr * 0.48) * (1.0 + 0.04 * (fl - 1.0));
    }
    vec4 mv = modelViewMatrix * vec4(pos, 1.0); vViewPos = -mv.xyz; vNormalView = normalize(normalMatrix * normal); gl_Position = projectionMatrix * mv;
  }
`;
const RCS_F = /* glsl */ `
  uniform float uTime; varying vec2 vUv; varying float vPower, vLayer; varying vec3 vNormalView, vViewPos;
  void main() {
    if (vPower <= 0.005) discard;
    float f = pow(clamp(abs(dot(normalize(vNormalView), normalize(vViewPos))), 0.0, 1.0), 0.72), y = vUv.y;
    float fade = smoothstep(0.0, 0.09, y) * (1.0 - smoothstep(0.32, 1.0, y));
    float st = 0.62 + 0.38 * sin(vUv.x * 18.849556 + sin(y * 10.0) * 0.9 - uTime * 34.0), mc = 0.68 + 0.32 * cos(y * 25.1327 - uTime * 62.0);
    vec3 col = mix(mix(vec3(0.58, 0.90, 1.0), vec3(0.18, 0.68, 0.98), smoothstep(0.08, 0.78, y)), vec3(0.92, 0.98, 1.0), clamp(vLayer * 0.85 + (1.0 - smoothstep(0.0, 0.28, y)) * 0.65, 0.0, 1.0));
    float a = clamp(mix(st * 0.62, mc * 1.05, vLayer) * fade * mix(f, mix(0.48, 1.0, f), vLayer) * (0.58 + vPower * 0.62) * vPower, 0.0, 1.0);
    if (a < 0.01) discard; gl_FragColor = vec4(col * a * (1.05 + vLayer * 0.42), a);
  }
`;

const [_rcsUp, _rcsFlip, _rcsDir, _rcsQuat, _rcsMat] = [
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(),
  new THREE.Quaternion(),
  new THREE.Matrix4(),
];

function appendRcsCone(acc, coneGeo, spec, jetIdx, layerVal) {
  const g = coneGeo.clone().scale(spec.radMul || 1, spec.lenMul || 1, spec.radMul || 1);
  _rcsDir.set(...spec.dir).normalize();
  if (_rcsDir.y < -0.999) _rcsQuat.setFromAxisAngle(_rcsFlip, Math.PI);
  else _rcsQuat.setFromUnitVectors(_rcsUp, _rcsDir);
  g.applyMatrix4(_rcsMat.makeRotationFromQuaternion(_rcsQuat)).translate(...spec.origin);
  pushGeoVerts(acc, g, (a) => {
    a.jetIdx.push(jetIdx);
    a.jetOrigin.push(...spec.origin);
    a.jetAxis.push(_rcsDir.x, _rcsDir.y, _rcsDir.z);
    a.jetLayer.push(layerVal);
  });
  g.dispose();
}

function buildWingRcsThrusters(rollSpinPivot) {
  const outer = cyl(0.26, 0.042, 1, 10, 1, true).translate(0, 0.5, 0);
  const inner = cyl(0.088, 0.028, 0.54, 8, 1, true).translate(0, 0.27, 0);
  const acc = { pos: [], norm: [], uv: [], jetIdx: [], jetOrigin: [], jetAxis: [], jetLayer: [] };
  RCS_JET_SPECS.forEach((s, i) => (appendRcsCone(acc, outer, s, i, 0), appendRcsCone(acc, inner, s, i, 1)));
  disposeAll(outer, inner);
  const geo = setFloatAttrs(new THREE.BufferGeometry(), [
    ['position', acc.pos, 3],
    ['normal', acc.norm, 3],
    ['uv', acc.uv, 2],
    ['aJetIdx', acc.jetIdx, 1],
    ['aJetOrigin', acc.jetOrigin, 3],
    ['aJetAxis', acc.jetAxis, 3],
    ['aJetLayer', acc.jetLayer, 1],
  ]);
  geo.computeBoundingSphere();
  const powerArr = new Float32Array(RCS_JET_SPECS.length);
  const uniforms = { uJetPower: U(powerArr), uTime: U(0) };
  const mat = mkShaderMat(RCS_V, RCS_F, uniforms, 'arwing-wing-rcs-jets-v2', ADD_DBL);
  const mesh = addPart(rollSpinPivot, geo, mat);
  mesh.visible = mesh.frustumCulled = false;
  return { mesh, mat, uniforms, powerArr, specs: RCS_JET_SPECS };
}

const PLUME_V = /* glsl */ `
  attribute float aPlumePart, aPlumeLayer; attribute vec3 aPlumeOrigin;
  uniform float uTime, uThrust, uBoostMix, uBrakeMix, uHoverMix, uPartHealth[7];
  varying vec2 vUv; varying float vLayer, vFacing, vAlive;
  void main() {
    vUv = uv; vLayer = aPlumeLayer; vAlive = uPartHealth[int(aPlumePart + 0.5)] >= 0.0 ? 1.0 : 0.0;
    vec3 lo = position - aPlumeOrigin, pos = aPlumeOrigin;
    if (vAlive > 0.5) {
      float hp = 1.0 + uHoverMix * 0.085 * sin(uTime * 7.5 + aPlumePart * 1.7);
      float fl = 1.0 + (0.055 + uBoostMix * 0.055) * sin(uTime * (64.0 + uBoostMix * 38.0) + aPlumePart * 2.3 + uv.y * 7.0);
      float bLen = mix(mix(mix(0.88 + uThrust * 0.42, (0.88 + uThrust * 0.42) * 1.48, uBoostMix), 0.48, uBrakeMix), 0.76 * hp, uHoverMix * (1.0 - uBoostMix) * (1.0 - uBrakeMix));
      float rS = (0.92 + uThrust * 0.14 + uBoostMix * 0.18 - uBrakeMix * 0.14) * hp;
      pos += vec3(lo.x * rS, lo.y * rS - lo.z * 0.085, lo.z * bLen * fl);
    }
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    vFacing = pow(clamp(abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz))), 0.0, 1.0), 0.65); gl_Position = projectionMatrix * mv;
  }
`;
const PLUME_F = /* glsl */ `
  uniform float uTime, uThrust, uBoostMix, uBrakeMix, uHoverMix; varying vec2 vUv; varying float vLayer, vFacing, vAlive;
  vec3 rCol(vec3 c, vec3 bo, vec3 br, vec3 hv, float brK, float hvK, float hEff) { return mix(mix(mix(c, bo, uBoostMix), br, uBrakeMix * brK), hv, hEff * hvK); }
  void main() {
    if (vAlive < 0.5) discard;
    float y = vUv.y, nIn = smoothstep(0.0, 0.07, y), tOut = pow(clamp(1.0 - smoothstep(0.14, 1.0, y), 0.0, 1.0), 1.25);
    float mc = (0.76 - uBoostMix * 0.08) + (0.24 + uBoostMix * 0.18) * cos(y * mix(28.0, 42.0, uBoostMix) - uTime * mix(68.0, 112.0, uBoostMix));
    float st = 0.74 + 0.26 * sin(vUv.x * 25.1327 - uTime * (36.0 + uBoostMix * 28.0) + sin(y * 10.0));
    float hEff = uHoverMix * (1.0 - uBoostMix) * (1.0 - uBrakeMix);
    vec3 hC = rCol(vec3(3.4, 2.85, 3.2), vec3(3.7, 3.9, 4.4), vec3(2.35, 1.45, 0.95), vec3(2.4, 3.6, 3.2), 0.72, 0.68, hEff);
    vec3 mP = rCol(vec3(2.2, 0.75, 2.55), vec3(2.6, 0.65, 3.65), vec3(1.45, 0.68, 0.92), vec3(0.45, 2.25, 2.45), 0.75, 0.78, hEff);
    vec3 mB = rCol(vec3(0.32, 0.65, 3.45), vec3(0.28, 1.15, 4.15), vec3(0.26, 0.34, 1.45), vec3(0.16, 1.95, 2.15), 0.78, 0.82, hEff);
    vec3 tC = rCol(vec3(0.14, 1.65, 3.35), vec3(0.38, 2.45, 4.25), vec3(0.24, 0.42, 1.25), vec3(0.18, 2.35, 1.75), 0.80, 0.85, hEff);
    float iSc = 1.0 + uBoostMix * 0.32 - uBrakeMix * 0.34 + hEff * 0.06 * sin(uTime * 7.5); vec3 col; float a;
    if (vLayer > 1.5) { col = mix(mP * 1.15, hC, 1.0 - smoothstep(0.0, 0.48, y)); a = clamp(nIn * pow(clamp(1.0 - smoothstep(0.0, 0.85, y), 0.0, 1.0), 1.4) * mix(0.65, 1.0, vFacing) * 0.96 * iSc, 0.0, 1.0); }
    else if (vLayer > 0.5) { col = mix(mix(mP, mB, smoothstep(0.05, 0.34, y)), tC, smoothstep(0.32, 0.80, y)); a = clamp(nIn * tOut * mc * mix(0.55, 1.0, vFacing) * (0.76 + uThrust * 0.24) * iSc, 0.0, 0.98); }
    else { col = mix(mix(mP * 0.75, mB * 0.82, smoothstep(0.06, 0.42, y)), tC * 0.75, smoothstep(0.42, 0.92, y)); a = clamp(nIn * tOut * st * vFacing * (0.48 + uThrust * 0.22) * iSc, 0.0, 0.82); }
    if (a < 0.01) discard; gl_FragColor = vec4(col * a, a);
  }
`;

function buildTriPlumeAssembly(rollSpinPivot, uPartHealth, uBoostMix = U(0)) {
  const acc = { pos: [], norm: [], uv: [], part: [], layer: [], origin: [] };
  const cz = (rt, rb, l, seg, tz) =>
    cyl(rt, rb, l, seg, 1, true)
      .rotateX(Math.PI / 2)
      .translate(0, 0, tz);
  for (const [origin, pid, r, l] of [
    [[0, 0.03, 2.34], ARWING_PART_INDEX.core, 0.3, 3.35],
    [[-0.88, -0.02, 2.3], ARWING_PART_INDEX.gdiff_l, 0.23, 2.95],
    [[0.88, -0.02, 2.3], ARWING_PART_INDEX.gdiff_r, 0.23, 2.95],
  ]) {
    for (const [g, lv] of [
      [cz(r * 0.03, r * 1.32, l, 16, l * 0.5), 0],
      [cz(r * 0.02, r * 0.86, l * 0.84, 16, l * 0.42), 1],
      [cz(r * 0.02, r * 0.64, l * 0.44, 14, l * 0.22), 2],
      [
        ico(r * 0.56, 1)
          .scale(1, 1, 1.65)
          .translate(0, 0, r * 0.55),
        2,
      ],
    ]) {
      g.translate(...origin);
      pushGeoVerts(acc, g, (a) => (a.part.push(pid), a.layer.push(lv), a.origin.push(...origin)));
      g.dispose();
    }
  }
  const geo = setFloatAttrs(new THREE.BufferGeometry(), [
    ['position', acc.pos, 3],
    ['normal', acc.norm, 3],
    ['uv', acc.uv, 2],
    ['aPlumePart', acc.part, 1],
    ['aPlumeLayer', acc.layer, 1],
    ['aPlumeOrigin', acc.origin, 3],
  ]);
  geo.computeBoundingSphere();
  const uniforms = {
    uTime: U(0),
    uThrust: U(0.5),
    uBoostMix,
    uBrakeMix: U(0),
    uHoverMix: U(0),
    uPartHealth,
  };
  const plumeGroup = addGroup(rollSpinPivot);
  addPart(plumeGroup, geo, mkShaderMat(PLUME_V, PLUME_F, uniforms, 'arwing-tri-plume-v2', ADD_DBL)).frustumCulled =
    false;
  const shockDiamond = new THREE.Object3D();
  plumeGroup.add(shockDiamond);
  return { plumeGroup, shockDiamond, uniforms };
}

const PBR_KEYS =
  'roughness metalness envMapIntensity aoMapIntensity map roughnessMap metalnessMap normalMap clearcoat iridescence transparent opacity'.split(
    ' '
  );
const REFL_MAT_KEYS =
  'whiteMat blueMat slateMat yellowTipMat redTrimMat frameMat plainSlateMat plainBlueMat plainRedMat charredStubMat glassMat'.split(
    ' '
  );
const CHROME_PROPS = {
  roughness: 0,
  metalness: 1,
  envMapIntensity: 1.45,
  aoMapIntensity: 0,
  map: null,
  roughnessMap: null,
  metalnessMap: null,
  normalMap: null,
  clearcoat: 0,
  iridescence: 0,
  transparent: false,
  opacity: 1,
};

function createPbrController(mats, { lowPreset = false, uBoostMix = null } = {}) {
  const reflMats = REFL_MAT_KEYS.map((k) => mats[k]);
  let [curEnv, curLod, dbg, saved, low, lastFinishKey] = [null, -1, false, null, Boolean(lowPreset), 'SATIN'];
  const syncPhysicalQuality = () => {
    const [cc, ccr] = low ? [0, 0.45] : CLEARCOAT_BY_FINISH[lastFinishKey] || CLEARCOAT_BY_FINISH.SATIN;
    // Hull material class (MeshStandard vs MeshPhysical) is frozen at boot to keep MOBILE program count low.
    for (const m of [mats.whiteMat, mats.blueMat]) {
      if (!m?.isMeshPhysicalMaterial) continue;
      m.clearcoat = cc;
      m.clearcoatRoughness = ccr;
    }
    if (mats.glassMat?.isMeshPhysicalMaterial) {
      const nextIr = low ? 0 : 1.0;
      const irFlipped = mats.glassMat.iridescence > 0 !== nextIr > 0;
      mats.glassMat.iridescence = nextIr;
      mats.glassMat.metalness = low ? 0.14 : 0.48;
      mats.glassMat.envMapIntensity = low ? 1.6 : 2.35;
      if (irFlipped) mats.glassMat.needsUpdate = true;
    }
  };
  const capture = () =>
    reflMats.map((m) =>
      Object.assign(
        { color: m.color.getHex(), emissive: m.emissive ? m.emissive.getHex() : 0 },
        ...PBR_KEYS.map((k) => ({ [k]: m[k] }))
      )
    );
  const chrome = () =>
    reflMats.forEach((m) => {
      const c = Boolean(m.map || m.roughnessMap || m.metalnessMap || m.normalMap);
      m.color.setHex(0xffffff);
      if (m.emissive) m.emissive.setHex(0);
      Object.assign(m, CHROME_PROPS);
      if (c) m.needsUpdate = true;
    });
  const restore = () => {
    if (!saved) return;
    reflMats.forEach((m, i) => {
      const s = saved[i];
      const c =
        m.map !== s.map ||
        m.roughnessMap !== s.roughnessMap ||
        m.metalnessMap !== s.metalnessMap ||
        m.normalMap !== s.normalMap;
      m.color.setHex(s.color);
      if (m.emissive) m.emissive.setHex(s.emissive);
      for (const k of PBR_KEYS) m[k] = s[k];
      if (c) m.needsUpdate = true;
    });
    saved = null;
  };
  const applyCore = (inLiv) => {
    const liv = inLiv?.finish ? inLiv : resolveArwingLivery(inLiv);
    const f = liv.finish;
    lastFinishKey = liv.finishKey || 'SATIN';
    for (const [m, c, em, r, mt, env] of [
      [
        mats.whiteMat,
        liv.primary,
        0,
        Math.min(0.85, f.whiteRoughness * (low ? 1 : 1.32)),
        f.whiteMetalness,
        f.envMul * 1.2,
      ],
      [
        mats.blueMat,
        liv.secondary,
        0.18,
        Math.min(0.85, f.blueRoughness * (low ? 1 : 1.22)),
        f.blueMetalness,
        f.envMul * 1.12,
      ],
      [
        mats.plainBlueMat,
        liv.secondary,
        0.18,
        Math.min(0.85, f.blueRoughness + 0.12),
        f.blueMetalness * 0.92,
        f.envMul * 0.62,
      ],
      [mats.yellowTipMat, liv.accent, 0.26, f.accentRoughness, f.accentMetalness],
      [mats.redTrimMat, liv.trim, 0.2, f.accentRoughness + 0.03, f.accentMetalness],
      [mats.glassMat, liv.canopy, 0.35],
    ]) {
      m.color.set(c);
      if (em) m.emissive.set(c).multiplyScalar(em);
      if (r !== undefined) m.roughness = r;
      if (mt !== undefined) m.metalness = mt;
      if (env !== undefined) m.envMapIntensity = env;
    }
    syncPhysicalQuality();
    return liv;
  };
  return {
    applyLivery(inLiv) {
      if (dbg) restore();
      const liv = applyCore(inLiv);
      if (dbg) {
        saved = capture();
        chrome();
      }
      return liv;
    },
    setQualityPreset(preset) {
      const nextLow = isLowPreset(preset);
      if (nextLow === low) return;
      low = nextLow;
      if (dbg) restore();
      syncPhysicalQuality();
      if (dbg) {
        saved = capture();
        chrome();
      }
    },
    setMechanicalPbr({ frameNormal = null, frameOrmh = null, slateNormal = null, slateOrmh = null } = {}) {
      if (dbg) restore();
      if (frameNormal && frameOrmh) {
        const had = Boolean(mats.frameMat.normalMap && mats.frameMat.roughnessMap && mats.frameMat.metalnessMap);
        Object.assign(mats.frameMat, {
          normalMap: frameNormal,
          aoMap: frameOrmh,
          roughnessMap: frameOrmh,
          metalnessMap: frameOrmh,
          aoMapIntensity: 0.45,
          roughness: 0.36,
          metalness: 0.92,
          envMapIntensity: 1.25,
        });
        mats.frameMat.normalScale.set(0.35, 0.35);
        if (!had) mats.frameMat.needsUpdate = true;
      }
      if (slateNormal && slateOrmh) {
        const had = Boolean(mats.slateMat.normalMap && mats.slateMat.roughnessMap && mats.slateMat.metalnessMap);
        Object.assign(mats.slateMat, {
          normalMap: slateNormal,
          aoMap: slateOrmh,
          roughnessMap: slateOrmh,
          metalnessMap: slateOrmh,
          aoMapIntensity: 0.4,
          roughness: 0.36,
          metalness: 0.8,
          envMapIntensity: 1.1,
        });
        mats.slateMat.normalScale.set(0.35, 0.35);
        if (!had) mats.slateMat.needsUpdate = true;
      }
      if (dbg) {
        saved = capture();
        chrome();
      }
    },
    setBoostHeat(v) {
      if (uBoostMix) uBoostMix.value = Math.max(0, Math.min(1, Number(v) || 0));
    },
    setReflectionDebug(enabled) {
      const w = Boolean(enabled);
      if (w === dbg) return;
      dbg = w;
      if (w) {
        saved = capture();
        chrome();
      } else restore();
    },
    setEnvMap(envTex, maxLod = 0) {
      const [nt, nl] = [envTex || null, envTex ? maxLod : -1];
      if (nt === curEnv && nl === curLod) return;
      const chg = Boolean(nt) !== Boolean(curEnv) || nl !== curLod;
      [curEnv, curLod] = [nt, nl];
      for (const m of reflMats) {
        m.envMap = nt;
        if (chg) m.needsUpdate = true;
      }
    },
    setBakedAoAtlas(atlasTex) {
      return bindBakedAoAtlasToMaterials(
        ARWING_BAKED_AO_MAT_KEYS.map((k) => mats[k]),
        atlasTex
      );
    },
  };
}

const ARWING_BAKED_AO_MAT_KEYS = Object.freeze([
  'whiteMat',
  'blueMat',
  'slateMat',
  'yellowTipMat',
  'redTrimMat',
  'frameMat',
]);

/** Shared read-only Float32Array UV2 cache across Arwing rig instances (do not mutate in-place). */
let arwingAoUvCache = null;

function applyArwingBakedAoUvs(hullMeshes) {
  const hullGeos = hullMeshes.map((m) => m.geometry);
  if (!arwingAoUvCache) {
    unwrapAoAtlasGeometries(hullGeos, getAoEntityUnwrapOpts('arwing_mk4'));
    arwingAoUvCache = hullGeos.map((g) => g.attributes.aAoUv.array);
  } else {
    for (let i = 0; i < hullGeos.length; i++) {
      hullGeos[i].setAttribute('aAoUv', new THREE.Float32BufferAttribute(arwingAoUvCache[i], 2));
    }
  }
  for (const m of hullMeshes) tagAoEntityUserData(m, 'arwing_mk4');
}

/** 3-tier hierarchical Star Fox Arwing MK-IV rig: shipRoot -> attitudePivot -> rollSpinPivot. */
export function createArwingRig(textures = {}, opts = {}) {
  const shipRoot = new THREE.Group();
  const attitudePivot = addGroup(shipRoot);
  const rollSpinPivot = addGroup(attitudePivot);
  const partHealthArr = new Float32Array([1, 1, 1, 1, 1, 1, 1]);
  const uHP = { value: partHealthArr };
  const uBoostMix = U(0);
  const lowPreset = isLowPreset(opts.preset);
  const usePhysicalHull = opts.usePhysicalHull ?? !lowPreset;
  const partDepthMat = createArwingDepthMaterial(uHP);
  const mats = createArwingMaterials(textures, uHP, { usePhysicalHull, uBoostHeat: uBoostMix });
  const buckets = Array.from({ length: 7 }, () => []);

  const { canopyMesh, pilotVisor } = buildFuselageAndCanopy(buckets, mats);
  const rudders = buildGDiffuserBlades(rollSpinPivot, buckets, mats);
  const ailerons = buildCrankedMainWings(rollSpinPivot, buckets, mats);
  const nozzle = toLathe([0.24, 0, 0.41, 0.14, 0.43, 0.44, 0.34, 0.62, 0.28, 0.62, 0.26, 0.18], 20);
  buckets[5].push([nozzle, [0, 0.03, 1.96], null, ARWING_PART_INDEX.core]);
  appendThrusterPetals(buckets[5], buckets[2], 0, 0.03, 2.44, 0.31, 0.32, 12, ARWING_PART_INDEX.core);

  // Preserve exact first-9 child order [white..cyan, pilotVisor, canopyMesh] for ThreeArwingInspector CAD explode
  for (const ch of [...rudders, ...ailerons]) rollSpinPivot.remove(ch);
  const matKeys = [...ARWING_BAKED_AO_MAT_KEYS, 'hdrCyanMat'];
  const bakedAoHullMeshes = [];
  matKeys.forEach((mk, i) => {
    const mesh = mergeStaticParts(buckets[i], mats[mk], { withPartId: true });
    mesh.name = `arwing_${mk}`;
    mesh.customDepthMaterial = partDepthMat;
    if (i < ARWING_BAKED_AO_MAT_KEYS.length) bakedAoHullMeshes.push(mesh);
    rollSpinPivot.add(mesh);
  });
  rollSpinPivot.add(pilotVisor, canopyMesh, ...rudders, ...ailerons);
  bakeGroupVertexAO(rollSpinPivot, { radius: 2.2, strength: 1.6, minAo: 0.3, hemiWeight: 0.35 });
  applyArwingBakedAoUvs(bakedAoHullMeshes);

  const fractureStubs = buildFractureStubs(rollSpinPivot, mats);
  const {
    plumeGroup,
    shockDiamond,
    uniforms: triPlumeUniforms,
  } = buildTriPlumeAssembly(rollSpinPivot, uHP, uBoostMix);
  const contrailMat = mkAdditiveMat(SURFACE_HEX.arwingVapor, 0.14, { side: THREE.DoubleSide });
  const contrailGeo = new THREE.PlaneGeometry(0.05, 4.6).rotateX(-Math.PI / 2).translate(0, 0, 2.3);
  const contrails = [-1, 1].map((s) => addPart(rollSpinPivot, contrailGeo, contrailMat, [s * 3.82, 0.35, 3.52]));
  const rcsThrusters = buildWingRcsThrusters(rollSpinPivot);
  const rollVortex = buildBarrelRollVortex(attitudePivot);
  const energyShell = buildArwingEnergyShell(
    rollSpinPivot,
    [0, 1, 3].map((i) => rollSpinPivot.children[i]),
    uHP
  );
  freezeStaticMatrices(rollSpinPivot, [
    ...rudders,
    ...ailerons,
    plumeGroup,
    ...contrails,
    rcsThrusters.mesh,
    energyShell.mesh,
  ]);

  const syncDamageVisuals = (shipDamage) => {
    const parts = shipDamage?.parts;
    if (!parts) {
      partHealthArr.fill(1);
      for (let i = 0; i < 2; i++) ailerons[i].visible = rudders[i].visible = contrails[i].visible = true;
      for (const stub of Object.values(fractureStubs)) stub.visible = false;
      return;
    }
    for (const [id, idx] of Object.entries(ARWING_PART_INDEX)) {
      const rec = parts[id];
      partHealthArr[idx] = !rec ? 1 : rec.detached ? -1 : Math.max(0, Math.min(1, rec.hp / rec.maxHp));
    }
    [ailerons[0].visible, ailerons[1].visible] = [!parts.wing_inner_l?.detached, !parts.wing_inner_r?.detached];
    [rudders[0].visible, rudders[1].visible] = [!parts.gdiff_l?.detached, !parts.gdiff_r?.detached];
    [contrails[0].visible, contrails[1].visible] = [!parts.wing_tip_l?.detached, !parts.wing_tip_r?.detached];
    for (const [id, stub] of Object.entries(fractureStubs)) {
      const pid = STUB_PARENTS[id];
      stub.visible = Boolean(parts[id]?.detached && (!pid || !parts[pid]?.detached));
    }
  };
  const [reticleNear, reticleFar] = [new THREE.Object3D(), new THREE.Object3D()];
  shipRoot.add(reticleNear, reticleFar);

  const pbrCtrl = createPbrController(mats, { lowPreset, uBoostMix });
  if (textures?.arwingAoMap) pbrCtrl.setBakedAoAtlas(textures.arwingAoMap);
  if (textures?.arwingFrameNormalMap || textures?.arwingSlateNormalMap) {
    pbrCtrl.setMechanicalPbr({
      frameNormal: textures.arwingFrameNormalMap,
      frameOrmh: textures.arwingFrameOrmhMap,
      slateNormal: textures.arwingSlateNormalMap,
      slateOrmh: textures.arwingSlateOrmhMap,
    });
  }
  return {
    shipRoot,
    attitudePivot,
    rollSpinPivot,
    ailerons,
    rudders,
    plumeGroup,
    shockDiamond,
    triPlumeUniforms,
    contrails,
    contrailMat,
    rollRibbon: rollVortex.group,
    rollVortex,
    energyShell,
    rcsThrusters,
    hexMat: rollVortex.shroudMat,
    reticleNear,
    reticleFar,
    partHealthArr,
    fractureStubs,
    syncDamageVisuals,
    getBakedAoGeometries: () => bakedAoHullMeshes.map((m) => m.geometry),
    ...pbrCtrl,
  };
}
