// @ts-check
import * as THREE from 'three';
import { SURFACE_HEX } from '../graphics/palette.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import {
  buildLoftedHull as loft,
  buildSweptAirfoil as foil,
  buildSweptAirfoilStrip as foilStrip,
  mergeColoredGeometry,
  mergeStaticParts,
  freezeOne,
  addPart,
  addGroup,
  disposeAll,
  RENDER_ORDER,
  cyl,
  oct,
} from './loft.js';

export { RENDER_ORDER };

/**
 * @typedef {import('./loft.js').StaticPartEntry} StaticPartEntry
 * @typedef {Object} GeoVertAcc
 * @property {number[]} pos
 * @property {number[]} norm
 * @property {number[]} uv
 */

/** Default world scale converting unscaled Arwing meters to corridor units. */
export const DEFAULT_WORLD_SCALE = 0.68;

/** @type {ReadonlyArray<[number, number, number, number, number]>} `[x, y, z, radius, length]` nozzle origins in unscaled Arwing space. */
export const ARWING_CORE_NOZZLE_ORIGINS = Object.freeze([
  [0, 0.03, 2.34, 0.28, 1.75],
  [-0.88, -0.02, 2.3, 0.2, 1.25],
  [0.88, -0.02, 2.3, 0.2, 1.25],
]);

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

/** Parent assembly mapping used to show charred fracture stubs only on the outermost detached link. */
export const STUB_PARENTS = Object.freeze({
  gdiff_l: 'core',
  gdiff_r: 'core',
  wing_inner_l: 'gdiff_l',
  wing_inner_r: 'gdiff_r',
  wing_tip_l: 'wing_inner_l',
  wing_tip_r: 'wing_inner_r',
});

/** Local-space mask coupled to rig geometry: nozzle lathe (`z=1.96 m`) + thruster petals (`z=2.44 m`), excluding swept wing RCS (`|x|=2.86 m`). */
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

/**
 * Returns true when triangle `(a, b, c)` has near-zero cross-product area (degenerate crease strip at Arwing meter scale).
 * @param {number[]} pos Flat XYZ vertex positions.
 * @param {number} a
 * @param {number} b
 * @param {number} c
 * @returns {boolean}
 */
const isZeroAreaTri = (pos, a, b, c) => {
  const [ax, ay, az] = [pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]];
  const [ux, uy, uz] = [pos[b * 3] - ax, pos[b * 3 + 1] - ay, pos[b * 3 + 2] - az];
  const [vx, vy, vz] = [pos[c * 3] - ax, pos[c * 3 + 1] - ay, pos[c * 3 + 2] - az];
  const [cx, cy, cz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  return cx * cx + cy * cy + cz * cz < 1e-14;
};

/**
 * Splits sharp profile corners (`dot < 0.7`, i.e. `> 45.6°`) into duplicated vertices so machined rims keep crisp normals.
 * @param {number[]} flat Interleaved `[radius, y]` pairs.
 * @returns {THREE.Vector2[]}
 */
const splitSharpLathePts = (flat) => {
  const raw = [];
  for (let i = 0; i < flat.length; i += 2) raw.push(new THREE.Vector2(flat[i], flat[i + 1]));
  const pts = [raw[0]];
  for (let i = 1; i < raw.length - 1; i++) {
    const [p0, p1, p2] = [raw[i - 1], raw[i], raw[i + 1]];
    const [ax, ay, bx, by] = [p1.x - p0.x, p1.y - p0.y, p2.x - p1.x, p2.y - p1.y];
    const dot = (ax * bx + ay * by) / Math.max(1e-8, Math.hypot(ax, ay) * Math.hypot(bx, by));
    pts.push(p1);
    if (dot < 0.7) pts.push(p1.clone());
  }
  if (raw.length > 1) pts.push(raw[raw.length - 1]);
  return pts;
};

/**
 * Builds a watertight Z-aligned `LatheGeometry` with closed end-caps (when endpoint radius `> 1e-6`) from interleaved `[radius, y, ...]` pairs.
 * @param {number[]} flat Interleaved `[radius, y]` points rotated around Z after `+90°` X rotation.
 * @param {number} seg Radial segments.
 * @returns {THREE.BufferGeometry}
 */
export const toLathe = (flat, seg) => {
  const pts = splitSharpLathePts(flat);
  const base = new THREE.LatheGeometry(pts, seg);
  const pos = [...base.attributes.position.array];
  const uv = [...base.attributes.uv.array];
  const rawIdx = /** @type {THREE.BufferAttribute} */ (base.index).array;
  const idx = [];
  for (let i = 0; i < rawIdx.length; i += 3) {
    if (!isZeroAreaTri(pos, rawIdx[i], rawIdx[i + 1], rawIdx[i + 2])) {
      idx.push(rawIdx[i], rawIdx[i + 1], rawIdx[i + 2]);
    }
  }
  const nPts = pts.length;
  // Duplicate rim vertices per cap so cap fans get flat axial normals (0° lip softening) while staying position-watertight.
  const addCap = (ptIdx, flip) => {
    const [r, y] = [pts[ptIdx].x, pts[ptIdx].y];
    if (r <= 1e-6) return;
    const cIdx = pos.length / 3;
    pos.push(0, y, 0);
    uv.push(0.5, 0.5);
    const ringBase = pos.length / 3;
    for (let i = 0; i <= seg; i++) {
      const s = (i * nPts + ptIdx) * 3;
      pos.push(pos[s], pos[s + 1], pos[s + 2]);
      uv.push(0.5 + 0.5 * Math.cos((i / seg) * Math.PI * 2), 0.5 + 0.5 * Math.sin((i / seg) * Math.PI * 2));
    }
    for (let i = 0; i < seg; i++) {
      const [a, b] = [ringBase + i, ringBase + i + 1];
      idx.push(cIdx, flip ? b : a, flip ? a : b);
    }
  };
  addCap(0, true);
  addCap(nPts - 1, false);
  base.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo.rotateX(Math.PI / 2);
};

/**
 * Attaches multiple `Float32BufferAttribute` entries onto `geo`.
 * @param {THREE.BufferGeometry} geo
 * @param {Array<[string, number[], number]>} list `[attributeName, flatValues, itemSize]` tuples.
 * @returns {THREE.BufferGeometry}
 */
export const setFloatAttrs = (geo, list) => (
  list.forEach(([k, a, sz]) => geo.setAttribute(k, new THREE.Float32BufferAttribute(a, sz))),
  geo
);

/**
 * Appends non-indexed `position`, `normal`, and `uv` vertices of `src` into accumulator `acc`, invoking `onVert(acc)` per vertex.
 * @template {GeoVertAcc} T
 * @param {T} acc
 * @param {THREE.BufferGeometry} src
 * @param {(acc: T) => void} onVert
 * @returns {void}
 */
export const pushGeoVerts = (acc, src, onVert) => {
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

/**
 * Appends a collar ring and radial thruster exhaust petals around `(cx, cy, zStart)` into `frameParts` and `slateParts`.
 * @param {StaticPartEntry[]} frameParts
 * @param {StaticPartEntry[]} slateParts
 * @param {number} cx Center X (m).
 * @param {number} cy Center Y (m).
 * @param {number} zStart Petal base Z (m).
 * @param {number} r Ring radius (m).
 * @param {number} len Petal length (m).
 * @param {number} count Petal count.
 * @param {number} pid `aPartId` value.
 * @param {number | null} [collarZ=zStart - 0.05] Collar ring center Z (m), or `null` when enclosed by an outer nozzle shell.
 * @returns {void}
 */
export function appendThrusterPetals(
  frameParts,
  slateParts,
  cx,
  cy,
  zStart,
  r,
  len,
  count,
  pid,
  collarZ = zStart - 0.05
) {
  const w = (Math.PI * r) / count;
  const petal = loft(
    `0 ${w * 0.82} .032 .012 -.022 .72; ${len * 0.55} ${w * 0.72} .024 .008 -.018 .68; ${len} ${w * 0.46} .012 0 -.012 .6`
  );
  if (collarZ !== null) {
    slateParts.push([
      cyl(r * 1.08, r * 1.15, 0.14, Math.max(14, count * 2), 1, false).rotateX(Math.PI / 2),
      [cx, cy, collarZ],
      null,
      pid,
    ]);
  }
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

/**
 * Populates the fuselage, nose, spine, intakes, cockpit canopy mesh, and pilot visor into material bucket arrays `B`.
 * @param {StaticPartEntry[][]} B 7 material bucket arrays matching `[white, blue, slate, yellow, red, frame, cyan]`.
 * @param {{ glassMat: THREE.Material, plainRedMat: THREE.Material }} mats
 * @returns {{ canopyMesh: THREE.Mesh, pilotVisor: THREE.Mesh }}
 */
export function buildFuselageAndCanopy(B, mats) {
  const [W, , S, Y, R, F, C] = B;
  /** @type {Array<[StaticPartEntry[], string]>} */
  const centerSpecs = [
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
  ];
  for (const [b, spec] of centerSpecs) b.push([loft(spec)]);
  /** @type {Array<[StaticPartEntry[], string, number, number, number]>} */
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
  C.push([new THREE.BoxGeometry(0.25, 0.12, 0.012), [0, 0.54, -0.88], [-0.36, 0, 0]]);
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

/**
 * Populates left/right G-Diffuser blades, laser cannons, side turbines, and animated rudder pivots.
 * @param {THREE.Group} rollSpinPivot
 * @param {StaticPartEntry[][]} B
 * @param {{ plainBlueMat: THREE.Material }} mats
 * @returns {THREE.Group[]} Left and right rudder control pivots.
 */
export function buildGDiffuserBlades(rollSpinPivot, B, mats) {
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
  const upperRib = loft('.85 .18 .34 .24 .14 .55; 1.75 .2 .32 .22 .12 .52; 2.23 .14 .22 .15 .08 .46');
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
    appendThrusterPetals(FR, SL, nx, ny, 2.445, 0.23, 0.195, 10, pid, 2.31);
    const piv = addGroup(rollSpinPivot, [sx + s * 0.12, sy + 0.55, 2.12]);
    freezeOne(addPart(piv, rudderGeo, mats.plainBlueMat, null, [0, 0, cant]));
    return piv;
  });
}

/**
 * Populates cranked main wings, strakes, RCS pods, wingtips, and animated aileron pivots.
 * @param {THREE.Group} rollSpinPivot
 * @param {StaticPartEntry[][]} B
 * @param {{ plainSlateMat: THREE.Material }} mats
 * @returns {THREE.Group[]} Left and right aileron control pivots.
 */
export function buildCrankedMainWings(rollSpinPivot, B, mats) {
  const [W, , S, Y, , F] = B;
  const [rcsC, brkC] = [cyl(0.062, 0.08, 0.052, 10), cyl(0.058, 0.08, 0.11, 10)];
  const strakeGeo = loft('1.05 .03 -.08 -.18 -.26 .45; 2.05 .02 -.09 -.2 -.3 .35; 2.58 .01 -.12 -.19 -.24 .3');
  /** @type {Array<[StaticPartEntry[], Array<[number, number, number, number, number]>, number]>} */
  const foilStrips = [
    [
      W,
      [
        [1.04, 0.06, -0.15, 2.58, 0.23],
        [1.72, -0.04, 0.42, 2.04, 0.18],
        [2.38, -0.08, 1.08, 1.44, 0.125],
        [2.92, 0.04, 1.78, 0.94, 0.08],
      ],
      0,
    ],
    [
      S,
      [
        [1.3, 0.07, 0.74, 0.9, 0.03],
        [2.02, -0.025, 1.24, 0.72, 0.024],
        [2.58, 0.03, 1.72, 0.48, 0.018],
      ],
      0,
    ],
    [
      F,
      [
        [1.38, 0.032, 1.56, 0.2, 0.036],
        [2.02, -0.04, 1.9, 0.16, 0.028],
        [2.64, 0.024, 2.26, 0.13, 0.022],
      ],
      0,
    ],
  ];
  /** @type {Array<[StaticPartEntry[], number, number, number, number, number, number, number, number, number, number, number]>} */
  const foils = [
    [F, 1.32, -0.14, 0.65, 1.42, 0.15, 2.18, -0.18, 1.38, 1.04, 0.11, 0],
    [S, 1.46, -0.19, 1.02, 0.86, 0.07, 2.08, -0.22, 1.6, 0.62, 0.052, 0],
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
    for (const [b, st, isTip] of foilStrips)
      b.push([foilStrip(st.map(([x, y, z, c, t]) => [[s * x, y, z], c, t])), null, null, isTip ? tipId : inId]);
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

/**
 * Builds hidden charred + glowing ember stubs shown at shear points when wings/G-diffusers detach.
 * @param {THREE.Group} rollSpinPivot
 * @param {{ charredStubMat: THREE.Material, stubEmberMat: THREE.Material }} mats
 * @returns {Record<string, THREE.Group>} Map keyed by part ID (`gdiff_l`, `wing_inner_r`, etc.).
 */
export function buildFractureStubs(rollSpinPivot, mats) {
  /** @type {Record<string, THREE.Group>} */
  const stubs = {};
  const stubGeo = new THREE.DodecahedronGeometry(0.18, 0);
  const emberGeo = oct(0.095, 0);
  /** @type {Array<[string, number, number, number, number, number, number]>} */
  const stubSpecs = [
    ['gdiff', 0.94, 0.04, 0.35, 1.05, 0.95, 2.4],
    ['wing_inner', 1.22, 0.04, 0.65, 0.8, 0.62, 2.1],
    ['wing_tip', 2.88, 0.06, 2.08, 0.6, 0.4, 1.35],
  ];
  for (const [id, x, y, z, sx, sy, sz] of stubSpecs) {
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

/**
 * Builds pre-centered, world-scaled (`0.68x` default) vertex-colored `BufferGeometry` debris chunks
 * with baked vertex AO for the 6 detachable Arwing assemblies.
 * @param {number} [worldScale=0.68]
 * @returns {Record<string, THREE.BufferGeometry>}
 */
export function createArwingDebrisGeometries(worldScale = DEFAULT_WORLD_SCALE) {
  const gBlade = loft(
    '-3.65 .015 -.02 -.05 -.08 .25 .25; -2.45 .16 .34 .02 -.26 .22 .28; -.95 .25 .82 .06 -.5 .2 .24; .55 .24 1.34 .1 -.64 .18 .22; 1.88 .16 1.78 .16 -.34 .16 .24; 2.38 .05 .34 .02 -.1 .25 .35'
  );
  const barrel = cyl(0.042, 0.058, 2.45, 8).rotateX(Math.PI / 2);
  /** @type {Record<string, THREE.BufferGeometry>} */
  const geos = {};
  /** @param {import('./loft.js').ColoredPartEntry[]} parts */
  const mk = (parts) => mergeColoredGeometry(parts).scale(worldScale, worldScale, worldScale);
  for (const s of [-1, 1]) {
    /** @type {[string, import('./loft.js').Vec3Tuple]} */
    const [suf, off] = [s < 0 ? 'l' : 'r', [-s * 1.95, 0, -0.85]];
    geos[`gdiff_${suf}`] = mk([
      [gBlade, SURFACE_HEX.arwingCobalt, [0, 0, 0], [0, 0, -s * 0.22]],
      [barrel, SURFACE_HEX.arwingDark, [s * 0.24, 0.14, -1.75]],
    ]);
    geos[`wing_inner_${suf}`] = mk([
      [
        foilStrip([
          [[s * 1.04, 0.06, -0.15], 2.58, 0.23],
          [[s * 2.02, -0.06, 0.72], 1.72, 0.15],
          [[s * 2.92, 0.04, 1.78], 0.94, 0.08],
        ]),
        SURFACE_HEX.arwingWhite,
        off,
      ],
      [
        foilStrip([
          [[s * 1.3, 0.07, 0.74], 0.9, 0.03],
          [[s * 2.02, -0.025, 1.24], 0.72, 0.024],
          [[s * 2.58, 0.03, 1.72], 0.48, 0.018],
        ]),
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

/**
 * Merges indexed or non-indexed Arwing hull geometries into a single indexed shell carrying `position`, `normal`, and `aPartId`.
 * @param {THREE.BufferGeometry[]} geos
 * @returns {THREE.BufferGeometry}
 */
export function mergeConformalShellGeometries(geos) {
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

/**
 * Appends the center main engine nozzle lathe shell and its 12 exhaust petals into `buckets`.
 * @param {StaticPartEntry[][]} buckets 7 material bucket arrays matching `[white, blue, slate, yellow, red, frame, cyan]`.
 * @returns {void}
 */
export function appendCoreNozzleAndPetals(buckets) {
  const nozzle = toLathe([0.24, 0, 0.41, 0.14, 0.43, 0.44, 0.34, 0.62, 0.28, 0.62, 0.26, 0.18], 18);
  buckets[5].push([nozzle, [0, 0.03, 1.96], null, ARWING_PART_INDEX.core]);
  appendThrusterPetals(buckets[5], buckets[2], 0, 0.03, 2.585, 0.31, 0.173, 12, ARWING_PART_INDEX.core, null);
}

/**
 * Builds a lean, world-scaled outer-silhouette Arwing Mk-IV LOD geometry (`position` + `normal` only,
 * non-indexed) for translucent Ghost Challenge hologram rendering without micro-trim or inner petals.
 * @param {number} [worldScale=DEFAULT_WORLD_SCALE]
 * @returns {THREE.BufferGeometry}
 */
export function createArwingGhostHullGeometry(worldScale = DEFAULT_WORLD_SCALE) {
  const pivot = new THREE.Group();
  const dummy = new THREE.MeshBasicMaterial();
  const mats = { glassMat: dummy, plainRedMat: dummy, plainBlueMat: dummy, plainSlateMat: dummy };
  const buckets = /** @type {StaticPartEntry[][]} */ (Array.from({ length: 7 }, () => []));
  const { canopyMesh, pilotVisor } = buildFuselageAndCanopy(buckets, mats);
  const rudders = buildGDiffuserBlades(pivot, buckets, mats);
  const ailerons = buildCrankedMainWings(pivot, buckets, mats);
  const mainNozzle = toLathe([0.24, 0, 0.41, 0.14, 0.43, 0.44, 0.34, 0.62, 0.28, 0.62], 10);
  const sideNozzle = toLathe([0.16, 0, 0.32, 0.22, 0.35, 0.72, 0.33, 1.32, 0.28, 1.62, 0.24, 1.72], 10);

  /** @type {StaticPartEntry[]} */
  const parts = [
    ...buckets[0],
    ...buckets[1],
    buckets[2][0],
    buckets[2][2],
    ...buckets[3],
    [canopyMesh.geometry],
    [pilotVisor.geometry],
    [mainNozzle, [0, 0.03, 1.96]],
    [sideNozzle, [-0.88, -0.02, 0.72]],
    [sideNozzle, [0.88, -0.02, 0.72]],
  ];
  pivot.updateMatrixWorld(true);
  /** @type {THREE.BufferGeometry[]} */
  const ctrlGeos = [];
  for (const grp of [...rudders, ...ailerons]) {
    for (const ch of grp.children) {
      const m = /** @type {THREE.Mesh} */ (ch);
      if (m.geometry) {
        parts.push([m.geometry, m.matrixWorld.clone()]);
        ctrlGeos.push(m.geometry);
      }
    }
  }
  const merged = mergeStaticParts(parts, dummy);
  const hull = merged.geometry;
  hull.deleteAttribute('uv');
  hull.deleteAttribute('aPartId');
  hull.scale(worldScale, worldScale, worldScale);
  hull.computeBoundingSphere();

  const tempGeos = new Set([canopyMesh.geometry, pilotVisor.geometry, mainNozzle, sideNozzle, ...ctrlGeos]);
  for (const [g] of buckets.flat()) tempGeos.add(g);
  for (const g of tempGeos) if (g !== hull) g.dispose();
  dummy.dispose();
  return hull;
}
