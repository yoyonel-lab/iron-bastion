// @ts-check
import * as THREE from 'three';
import { SURFACE_HEX } from '../graphics/palette.js';
import { applyAmbientOcclusion } from '../graphics/aoLightingShader.js';
import { applyHorizonDissolve } from '../graphics/surfaceFxShader.js';
import {
  buildLoftedHull as loft,
  buildSweptAirfoil as foil,
  mergeColoredGeometry,
  disposeAll,
  box,
  cyl,
  oct,
  tor,
  sph,
} from './loft.js';

/**
 * @typedef {import('./loft.js').Vec3Tuple} Vec3Tuple
 * @typedef {import('./loft.js').ColoredPartEntry} ColoredPartEntry
 * @typedef {Object} EnemyDamageBinding
 * @property {THREE.Mesh} mesh
 * @property {THREE.Material} baseMat
 * @property {THREE.Material} dmgMat
 *
 * @typedef {Object} EnemyDamageRig
 * @property {{ value: number }} uPartMask
 * @property {{ value: number }} uScorch
 * @property {{ value: number }} uHitFlash
 * @property {EnemyDamageBinding[]} bindings
 * @property {Record<string, THREE.Object3D | null> | null} nodeMap
 * @property {boolean} usingDamagedMats
 */

const SHARED_ZERO = Object.freeze({ value: 0 });
/** @type {Vec3Tuple} */
const RY_PI = [0, Math.PI, 0];
/** @type {Vec3Tuple} */
const RX_H = [Math.PI / 2, 0, 0];
const CRITICAL_SCORCH_THRESHOLD = 0.62;
const DEBRIS_HIT_FLASH_DURATION_SEC = 0.1;
const DEBRIS_HIT_FLASH_EPS = 0.01;

/**
 * Injects zero-draw-call GPU bitmask part hiding (`aPartId`), arcade impact flash (`uHitFlash`),
 * and critical ember fissures (`uScorch > 0.62`), then wraps with AO and horizon dissolve.
 * @template {THREE.Material} T
 * @param {T} mat
 * @param {{ value: number } | null} [uPartMask]
 * @param {{ value: number } | null} [uScorch]
 * @param {string} [_keySuffix='']
 * @param {{ value: number } | null} [uHitFlash=null]
 * @param {Record<string, THREE.IUniform> | null} [sharedBakedAoUniforms=null]
 * @returns {T}
 */
export function applyEnemyDamageShader(
  mat,
  uPartMask,
  uScorch,
  _keySuffix = '',
  uHitFlash = null,
  sharedBakedAoUniforms = null
) {
  const [mU, sU, fU] = [uPartMask || SHARED_ZERO, uScorch || SHARED_ZERO, uHitFlash || SHARED_ZERO];
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uPartMask: mU, uScorch: sU, uHitFlash: fU });
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aPartId;\nuniform float uPartMask;\nvarying float vPartHidden;\nvarying vec3 vLocalPos;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvLocalPos = position;\nfloat _pbit = floor(aPartId + 0.5);\nvPartHidden = _pbit > 0.5 ? floor(mod(uPartMask / exp2(_pbit), 2.0)) : 0.0;'
      )
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nif (vPartHidden > 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }'
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uScorch;\nuniform float uHitFlash;\nvarying float vPartHidden;\nvarying vec3 vLocalPos;'
      )
      .replace(
        '#include <opaque_fragment>',
        'if (vPartHidden > 0.5) discard;\nfloat _crit = smoothstep(0.62, 1.0, uScorch);\nif (_crit > 0.01) {\n  outgoingLight *= mix(1.0, 0.44, _crit * 0.72);\n  float _w = sin(vLocalPos.x * 3.1 + sin(vLocalPos.z * 2.4) * 1.6) + 0.65 * cos(vLocalPos.y * 4.2 - vLocalPos.z * 2.7);\n  float _crack = 1.0 - smoothstep(0.0, 0.16, abs(_w));\n  outgoingLight += vec3(1.8, 0.42, 0.07) * _crit * _crack * 0.9;\n}\nif (uHitFlash > 0.01) {\n  outgoingLight = mix(outgoingLight, vec3(1.85, 1.72, 1.48), uHitFlash * 0.58);\n}\n#include <opaque_fragment>'
      );
  };
  mat.customProgramCacheKey = () => 'enemy-part-dmg-v3';
  return applyHorizonDissolve(
    applyAmbientOcclusion(mat, sharedBakedAoUniforms ? { sharedBakedAoUniforms } : undefined)
  );
}

/**
 * Attaches a lazy-swap damage rig to an enemy root `Group`, cloning `baseMat` into `dmgMat` variants.
 * @template {THREE.Object3D} T
 * @param {T} root
 * @param {Array<[THREE.Mesh, THREE.Material, string]>} entries `[mesh, baseMat, keySuffix]` bindings.
 * @param {Record<string, THREE.Object3D | null> | null} [nodeMap=null] Optional bit-index-to-child-node visibility map.
 * @returns {T}
 */
export function attachEnemyDamageRig(root, entries, nodeMap = null) {
  const [uPartMask, uScorch, uHitFlash] = [{ value: 0 }, { value: 0 }, { value: 0 }];
  const bindings = entries.map(([mesh, baseMat, key]) => ({
    mesh,
    baseMat,
    dmgMat: applyEnemyDamageShader(
      baseMat.clone(),
      uPartMask,
      uScorch,
      key,
      uHitFlash,
      baseMat.userData?.bakedAoUniforms || null
    ),
  }));
  /** @type {EnemyDamageRig} */
  const damageRig = {
    uPartMask,
    uScorch,
    uHitFlash,
    bindings,
    nodeMap: nodeMap || null,
    usingDamagedMats: false,
  };
  root.userData.damageRig = damageRig;
  return root;
}

function syncRigNodes(nodeMap, mask) {
  if (!nodeMap) return;
  for (const [b, node] of Object.entries(nodeMap)) if (node) node.visible = (mask & (1 << Number(b))) === 0;
}

/**
 * Synchronizes GPU bitmask, hit flash, critical scorch uniform, lazy material swap, and limb visibility for an enemy entity.
 * @param {{
 *   mesh?: THREE.Object3D | null,
 *   detachedMask?: number,
 *   scorch?: number,
 *   hitFlash?: number,
 *   _hadHitFlash?: boolean,
 *   dmgVisualDirty?: boolean
 * } | null | undefined} e
 * @returns {void}
 */
export function syncEnemyDamageVisuals(e) {
  const rig = /** @type {EnemyDamageRig | undefined} */ (e?.mesh?.userData?.damageRig);
  if (!rig) {
    if (e) e.dmgVisualDirty = false;
    return;
  }
  const src = /** @type {NonNullable<typeof e>} */ (e);
  const [mask, scorch, flash] = [
    src.detachedMask || 0,
    src.scorch || 0,
    (src.hitFlash ?? 0) > 0
      ? Math.min(1, /** @type {number} */ (src.hitFlash) / DEBRIS_HIT_FLASH_DURATION_SEC)
      : 0,
  ];
  const needDmg = mask !== 0 || scorch > CRITICAL_SCORCH_THRESHOLD || flash > DEBRIS_HIT_FLASH_EPS;
  rig.uPartMask.value = mask;
  rig.uScorch.value = scorch;
  rig.uHitFlash.value = flash;
  src._hadHitFlash = flash > DEBRIS_HIT_FLASH_EPS;
  if (needDmg !== rig.usingDamagedMats) {
    rig.usingDamagedMats = needDmg;
    for (const b of rig.bindings) b.mesh.material = needDmg ? b.dmgMat : b.baseMat;
  }
  syncRigNodes(rig.nodeMap, mask);
  src.dmgVisualDirty = false;
}

/** @param {...ColoredPartEntry} parts */
function md(...parts) {
  const out = mergeColoredGeometry(parts);
  for (const g of new Set(parts.map((p) => p[0]))) g.dispose();
  return out;
}
/**
 * @param {string} spec
 * @param {number} hex
 * @param {Vec3Tuple | null} [pos]
 * @param {Vec3Tuple | null} [rot]
 */
const l1 = (spec, hex, pos, rot) => md([loft(spec), hex, pos || undefined, rot || undefined]);

function buildSector1Debris(g) {
  g.xfoil_core = md(
    [loft('-2 .08 .06 0 -.06; -.7 .42 .32 .02 -.26; .9 .36 .28 .02 -.22; 1.9 .16 .14 0 -.14'), 0x3b4456],
    [oct(0.16, 0), 0xff5a2a, [0, 0.06, -2.18]]
  );
  g.xfoil_spar = md(
    [foil([0.25, 0, -0.35], 0.95, 0.1, [2.75, 0, 0.55], 0.32, 0.05), 0x3b4456, [-1.45, 0, -0.15]],
    [box(1.7, 0.06, 0.42), 0xff6b2b, [0.05, 0.12, 0.72]]
  );
  g.skimmer_bridge = md(
    [foil([-0.9, 0, -0.4], 1.6, 0.22, [0.9, 0, -0.4], 1.6, 0.22), SURFACE_HEX.skimmerSlate],
    [oct(0.28, 0), 0x38d9ff, [0, 0.42, 0.1]]
  );
  g.skimmer_pontoon = l1(
    '-2.2 .06 .12 0 -.15; -.4 .36 .38 .06 -.18; 1.9 .3 .3 .04 -.16',
    SURFACE_HEX.skimmerSlate
  );
  g.frigate_hull_f = l1('-2.6 1.5 .35 0 -.35; 0 4.1 .9 .05 -.76; 2 3.6 .82 .04 -.68', SURFACE_HEX.frigateCrimson);
  g.frigate_hull_r = l1('-2 3.7 .84 .05 -.7; 2.4 1.7 .45 0 -.45', SURFACE_HEX.frigateCrimson);
  g.frigate_dorsal = l1('-1.6 .52 .15 0 -.15; 0 .68 1.95 .55 -.35; 1.7 .34 .55 .15 -.25', SURFACE_HEX.frigateDark);
  g.frigate_ventral = l1('-1.3 .44 .2 0 -.2; 0 .58 .35 -.55 -1.55; 1.3 .3 .2 -.2 -.5', SURFACE_HEX.frigateDark);
  g.frigate_pod = l1('-1.6 .48 .42 0 -.42; 1.6 .44 .38 0 -.38', SURFACE_HEX.frigateDark);
}

function buildSector2Debris(g) {
  const [bar, vis, tur, half] = [
    cyl(0.11, 0.13, 1.56, 6),
    box(0.84, 0.2, 0.22),
    loft('-1 .65 .32 .02 -.22; 1.1 .82 .26 0 -.22'),
    loft('-2.2 .55 .42 .12 -.25; -.2 .92 .78 .26 -.34; 2 .78 .66 .18 -.3'),
  ];
  g.crawler_turret = mergeColoredGeometry([
    [tur, SURFACE_HEX.crawlerDark],
    [bar, SURFACE_HEX.crawlerDark, [-0.32, 0.02, -1.82], RX_H],
    [bar, SURFACE_HEX.crawlerDark, [0.32, 0.02, -1.82], RX_H],
    [vis, 0xffae2b, [0, 0.44, -0.82]],
  ]);
  g.crawler_hull_l = mergeColoredGeometry([[half, SURFACE_HEX.crawlerSand]]);
  g.crawler_hull_r = mergeColoredGeometry([[half, SURFACE_HEX.crawlerSand]]);
  g.gunship_hull = md(
    [
      loft('-3.5 .45 .4 .05 -.38; -1 1.42 1.08 .15 -.7; 1.8 1.12 .86 .1 -.56; 3.6 .35 .4 .05 -.28'),
      SURFACE_HEX.gunshipHull,
    ],
    [vis, 0xffae2b, [0, 0.85, -2.5]]
  );
  disposeAll(bar, tur, half);
  g.gunship_wing_l = md([
    foil([-0.8, 0.25, -0.8], 1.8, 0.18, [-3.8, 0.45, -0.2], 1.1, 0.14),
    SURFACE_HEX.gunshipHull,
    [2.35, -0.35, 0.45],
  ]);
  g.gunship_wing_r = md([
    foil([0.8, 0.25, -0.8], 1.8, 0.18, [3.8, 0.45, -0.2], 1.1, 0.14),
    SURFACE_HEX.gunshipHull,
    [-2.35, -0.35, 0.45],
  ]);
  g.gunship_nacelle = md([cyl(0.68, 0.72, 1.5, 10), SURFACE_HEX.crawlerDark]);
  /** @type {Vec3Tuple} */
  const rxN = [-Math.PI / 2, 0, 0];
  g.gunship_rotor = md(
    [new THREE.RingGeometry(0.55, 1.25, 12), 0xff6b2b, undefined, rxN],
    [box(2.35, 0.16, 0.05), 0xff8c3a, [0, 0.04, 0], rxN],
    [box(0.16, 2.35, 0.05), 0xff8c3a, [0, -0.04, 0], rxN]
  );
  g.interceptor_core = l1(
    '-2.3 .06 .06 0 -.06; -.4 .52 .34 .04 -.22; 1.8 .36 .26 .02 -.18',
    SURFACE_HEX.interceptorOrange
  );
  g.interceptor_wing_l = md([
    foil([-0.32, 0.02, 0.9], 1.45, 0.09, [-2.4, -0.18, -1.15], 0.38, 0.04),
    SURFACE_HEX.interceptorOrange,
    [1.35, 0.05, 0],
  ]);
  g.interceptor_wing_r = md([
    foil([0.32, 0.02, 0.9], 1.45, 0.09, [2.4, -0.18, -1.15], 0.38, 0.04),
    SURFACE_HEX.interceptorOrange,
    [-1.35, 0.05, 0],
  ]);
}

function buildSector3BirdsDebris(g) {
  g.toucan_body = md(
    [
      loft('-.88 .22 .48 .1 -.32; .2 .72 .62 .08 -.52; 1.8 .42 .35 0 -.3; 3 .16 .16 0 -.14'),
      0x2a3140,
      undefined,
      RY_PI,
    ],
    [loft('-3.1 .22 .24 0 -.18; -2 .36 .52 .12 -.14; -1.16 .42 .56 .16 -.12'), 0xff7c18, undefined, RY_PI],
    [loft('-1.12 .48 .42 .05 -.45; -.91 .52 .36 -.05 -.54'), 0xf4f8ff, undefined, RY_PI]
  );
  /** @type {Array<[string, number]>} */
  const toucanWings = [
    ['toucan_wing_l', 1],
    ['toucan_wing_r', -1],
  ];
  for (const [k, s] of toucanWings) {
    g[k] = md(
      [foil([0, 0, 0], 1.35, 0.12, [s * 2.85, 0.34, 0.85], 0.36, 0.05), 0x2a3140, [s * 1.4, -0.16, 0.4], RY_PI],
      [box(1.15, 0.08, 0.36), 0x38b6ff, [0, 0.14, -0.05], [0, s * 0.28, -s * 0.14]]
    );
  }
  g.macaw_body = md(
    [loft('-1.5 .28 .42 .12 -.2; -.1 .66 .56 .08 -.42; 1.7 .36 .32 .02 -.24'), 0xff4234, undefined, RY_PI],
    [loft('-1.1 .36 -.44 -.52 -.6; .4 .42 -.44 -.54 -.62'), 0xffbc28, undefined, RY_PI]
  );
  /** @type {Array<[string, number]>} */
  const macawWings = [
    ['macaw_wing_l', 1],
    ['macaw_wing_r', -1],
  ];
  for (const [k, s] of macawWings) {
    /** @type {Vec3Tuple} */
    const off = [s * 1.75, 0.05, 0.6];
    g[k] = md(
      [foil([0, 0, 0], 1.35, 0.11, [s * 1.5, 0.2, 0.45], 1.15, 0.09), 0xff4234, off, RY_PI],
      [foil([s * 1.52, 0.2, 0.45], 1.15, 0.09, [s * 2.4, 0.04, 0.75], 0.85, 0.07), 0x4ee048, off, RY_PI],
      [foil([s * 2.42, 0.04, 0.75], 0.85, 0.07, [s * 3.7, -0.52, 1.55], 0.22, 0.04), 0x2c86ff, off, RY_PI]
    );
  }
}

/**
 * @param {Record<string, THREE.BufferGeometry>} g
 * @param {string} pfx
 * @param {[ConstructorParameters<typeof THREE.TorusGeometry>, number]} rSpec
 * @param {[ConstructorParameters<typeof THREE.TorusGeometry> | number, ...any[]]} oSpec
 * @param {[ConstructorParameters<typeof THREE.OctahedronGeometry>, number]} cSpec
 * @param {[ConstructorParameters<typeof THREE.CylinderGeometry>, number, Vec3Tuple?]} tSpec
 * @param {[ConstructorParameters<typeof THREE.CylinderGeometry>, number, Vec3Tuple]} bSpec
 */
function addBossDebris(g, pfx, rSpec, oSpec, cSpec, tSpec, bSpec) {
  const ring = tor(...rSpec[0]);
  const outer = Array.isArray(oSpec[0]) ? tor(...oSpec[0]) : ring;
  const bar = cyl(...bSpec[0]);
  const [bx, by, bz] = bSpec[2];
  g[`${pfx}_gen_ring`] = md([ring, rSpec[1]], [outer, oSpec[1], undefined, oSpec[2]]);
  g[`${pfx}_gen_core`] = md([oct(...cSpec[0]), cSpec[1]]);
  g[`${pfx}_barbette`] = md(
    [cyl(...tSpec[0]), tSpec[1], tSpec[2]],
    [bar, bSpec[1], [-bx, by, bz], RX_H],
    [bar, bSpec[1], [bx, by, bz], RX_H]
  );
}

function buildSector3GroundAndBossDebris(g) {
  g.piranha_torso = l1(
    '-3 .42 .48 .24 .1; -1.3 .96 .72 .32 .1; .8 1.18 .88 .28 -.18; 2.7 .52 .48 .15 -.15',
    0x68ad42,
    null,
    RY_PI
  );
  g.piranha_jaw = l1(
    '-3.6 .36 -.04 -.18 -.32; -1.9 .88 0 -.22 -.4; .15 1.02 -.08 -.28 -.44',
    0xbcc470,
    [0, 0.15, -1.7],
    RY_PI
  );
  g.piranha_fin_l = md([
    foil([0.9, 0.1, -0.1], 1.5, 0.14, [2.55, -0.05, 0.95], 0.55, 0.06),
    0x68ad42,
    [1.7, 0, 0.4],
    RY_PI,
  ]);
  g.piranha_fin_r = md([
    foil([-0.9, 0.1, -0.1], 1.5, 0.14, [-2.55, -0.05, 0.95], 0.55, 0.06),
    0x68ad42,
    [-1.7, 0, 0.4],
    RY_PI,
  ]);
  g.cayman_chassis = md(
    [loft('-2 .72 .72 .18 -.42; -.2 1.55 1.28 .25 -.62; 1.8 1.15 .96 .2 -.45'), 0xffde96, undefined, RY_PI],
    [cyl(1.15, 1.38, 0.62, 8), 0x2c74ff, [0, 1.62, 0.15]]
  );
  g.cayman_dome = md([sph(0.68, 10, 8), 0x45e8ff], [tor(0.88, 0.1, 6, 12), 0x2c74ff, [0, -0.05, 0], RX_H]);
  g.cayman_leg = md(
    [loft('-.42 .38 .42 0 -.36; .42 .34 .38 0 -.32'), 0xffde96, [-0.55, 0.55, 0]],
    [loft('-.5 .26 .5 .1 -.22; 0 .36 .42 .06 -.3; .5 .22 .22 0 -.22'), 0x2c74ff, [0.35, 0.78, 0]],
    [cyl(0.24, 0.12, 1.9, 6), 0xffde96, [0.95, -0.78, 0], [0, 0, 0.38]]
  );
  addBossDebris(
    g,
    'bastion',
    [[1.55, 0.14, 8, 16], 0xf2b73b],
    [[1.88, 0.11, 8, 16], 0x5c6b7e, RX_H],
    [[1.15, 0], 0x45e8ff],
    [[1.3, 1.75, 1.4, 10], 0x5c6b7e, [0, -0.2, 0]],
    [[0.16, 0.22, 1.55, 8], 0x262c36, [0.42, 0.2, -2.35]]
  );
  addBossDebris(
    g,
    'goliath',
    [[2.35, 0.26, 8, 18], 0xe038c4],
    [[3.15, 0.14, 8, 18], 0xb8299e, [0.45, 0.3, 0]],
    [[1.5, 1], 0xff6ee2],
    [[0.9, 1.15, 1.1, 8], 0xa84c28],
    [[0.22, 0.28, 1.4, 6], 0x2b303a, [0.36, 0.15, -1.8]]
  );
  addBossDebris(
    g,
    'boa',
    [[2.05, 0.22, 8, 16], 0x22d964],
    [[2.75, 0.13, 8, 18], 0xe8a825, [0.4, 0.35, 0]],
    [[1.3, 1], 0x4ef786],
    [[0.85, 1.05, 1, 8], 0x3f6a34],
    [[0.2, 0.26, 1.3, 6], 0xc49830, [0.34, 0.14, -1.65]]
  );
}

/**
 * Builds all pre-centered vertex-colored `BufferGeometry` debris chunks for the 9 enemy classes and 3 boss subpart fragments.
 * @returns {Record<string, THREE.BufferGeometry>}
 */
export function createEnemyDebrisGeometries() {
  /** @type {Record<string, THREE.BufferGeometry>} */
  const geos = {};
  buildSector1Debris(geos);
  buildSector2Debris(geos);
  buildSector3BirdsDebris(geos);
  buildSector3GroundAndBossDebris(geos);
  return geos;
}
