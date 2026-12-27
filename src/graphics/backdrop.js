// @ts-check
import * as THREE from 'three';
import { clamp, lerp, SUN_DIR } from '../core/math.js';
import { resolveAltitudeFrame } from '../core/altitudeContract.js';

const TAU = Math.PI * 2;
const SUN_AZ = Math.atan2(SUN_DIR.x, -SUN_DIR.z);
const DEFAULT_HORIZON_WIDTH_PX = 1024;
const DEFAULT_HORIZON_STRIP_HEIGHT_PX = 128;
const DEFAULT_VISTA_RING_RADIUS_M = 368;
const _px = /* @__PURE__ */ new Float32Array(4);
const byte255 = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));

const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function harmonic(az, terms) {
  let s = 0;
  for (let i = 0; i < terms.length; i += 3) s += Math.sin(az * terms[i] + terms[i + 1]) * terms[i + 2];
  return s;
}

const sunLit = (az, slope) =>
  clamp(
    0.32 +
      (Math.cos(az - SUN_AZ) * 0.5 + 0.5) * 0.42 +
      clamp(0.5 - slope * 0.45 * Math.sin(az - SUN_AZ), 0, 1) * 0.26,
    0,
    1
  );

const quantizeMesa = (h, step) => {
  const q = Math.floor(h / step) * step;
  return q + smoothstep(0.32, 0.68, (h - q) / step) * step;
};

function overRgb(r, g, b, a) {
  _px[0] += (r - _px[0]) * a;
  _px[1] += (g - _px[1]) * a;
  _px[2] += (b - _px[2]) * a;
  _px[3] += a * (1 - _px[3]);
}

function overGrad(cA, cB, t, a, first = false) {
  const r = cA[0] + (cB[0] - cA[0]) * t;
  const g = cA[1] + (cB[1] - cA[1]) * t;
  const b = cA[2] + (cB[2] - cA[2]) * t;
  if (first) {
    _px[0] = r * a;
    _px[1] = g * a;
    _px[2] = b * a;
    _px[3] = a;
  } else overRgb(r, g, b, a);
}

function finishPx(data, idx, mC, mist, str) {
  const mt = mist * str;
  data[idx] = byte255(_px[0] + (mC[0] - _px[0]) * mt);
  data[idx + 1] = byte255(_px[1] + (mC[1] - _px[1]) * mt);
  data[idx + 2] = byte255(_px[2] + (mC[2] - _px[2]) * mt);
  data[idx + 3] = byte255(Math.max(mist * 0.92, _px[3]));
}

const parseNumMap = (str) =>
  Object.fromEntries(
    str
      .trim()
      .split(/\s+/)
      .map((e) => {
        const [k, v] = e.split(':');
        return [k, v.split(',').map(Number)];
      })
  );

const T = parseNumMap(`
  oF:2,.4,.09,5,1.7,.055,9,-.8,.028,17,2.2,.012 oM:3,2.1,.075,7,-1.2,.045,13,.9,.02
  cF:3,.2,.11,6,1.4,.065,11,-.6,.03 cM:4,1.9,.09,8,-.9,.05,15,.5,.022
  aT:3,.7,.12,5,-1.1,.06,11,2.3,.025 aH:4,-.4,.075,9,1.5,.04,19,.2,.018
`);

const P = parseNumMap(`
  oFA:.36,.46,.6 oFB:.56,.63,.74 oMA:.22,.31,.43 oMB:.44,.5,.58 oB:.98,.66,.26 oT:.16,.23,.33 oMs:.58,.66,.77
  cFA:.64,.42,.31 cFB:.86,.62,.44 cMA:.48,.25,.16 cMB:.78,.48,.29 cNA:.36,.18,.11 cNB:.62,.34,.2 cH:.8,.6,.45
  aTA:.22,.45,.56 aTB:.46,.7,.8 aW:.86,.95,.99 aHA:.11,.36,.23 aHB:.28,.58,.32 aCA:.07,.27,.13 aCB:.24,.52,.19 aMs:.46,.76,.95
`);

const STRIP_WRITERS = [
  (data, w, sh, yb, x, az, invH) => {
    const farH = clamp(0.24 + harmonic(az, T.oF), 0.1, 0.54);
    const midH = clamp(0.14 + harmonic(az, T.oM), 0.06, 0.34);
    const nav = ((az + Math.PI) / TAU) * 6;
    const nf = nav - Math.floor(nav);
    const hasT = nf > 0.44 && nf < 0.56;
    const tH = hasT ? 0.22 + (Math.floor(nav) % 2) * 0.07 : 0;
    const lit = sunLit(az, Math.cos(az * 5 + 1.7));
    const bX = hasT && Math.abs(nf - 0.5) < 0.012;
    for (let yl = 0; yl < sh; yl++) {
      const lv = yl * invH;
      _px.fill(0);
      const fA = (1 - smoothstep(farH - 0.018, farH + 0.018, lv)) * 0.92;
      if (fA > 0.001) overGrad(P.oFA, P.oFB, lit * 0.65 + (1 - lv) * 0.35, fA, true);
      const mA = (1 - smoothstep(midH - 0.014, midH + 0.014, lv)) * 0.96;
      if (mA > 0.001) overGrad(P.oMA, P.oMB, lit * 0.72, mA);
      if (hasT && lv < tH) {
        const tc = bX && Math.abs(lv - (tH - 0.02)) < 0.016 ? P.oB : P.oT;
        overRgb(tc[0], tc[1], tc[2], 0.94);
      }
      finishPx(data, ((yb + yl) * w + x) * 4, P.oMs, 1 - smoothstep(0.02, 0.2, lv), 0.78);
    }
  },
  (data, w, sh, yb, x, az, invH) => {
    const fl = 0.09 * Math.abs(Math.sin(az));
    const farH = clamp(quantizeMesa(0.32 + fl + harmonic(az, T.cF), 0.09), 0.16, 0.68);
    const midH = clamp(quantizeMesa(0.2 + fl * 0.7 + harmonic(az, T.cM), 0.075), 0.1, 0.52);
    const nearH = clamp(0.11 + fl * 0.5 + Math.sin(az * 7 - 0.4) * 0.035, 0.06, 0.3);
    const lit = sunLit(az, Math.cos(az * 6 + 1.4));
    const sp = Math.sin(az * 5) * 1.4;
    for (let yl = 0; yl < sh; yl++) {
      const lv = yl * invH;
      const st = Math.sin(lv * 44 + sp) * 0.5 + 0.5;
      _px.fill(0);
      const fA = (1 - smoothstep(farH - 0.016, farH + 0.016, lv)) * 0.94;
      if (fA > 0.001) overGrad(P.cFA, P.cFB, lit * 0.65 + st * 0.16, fA, true);
      const mA = (1 - smoothstep(midH - 0.014, midH + 0.014, lv)) * 0.98;
      if (mA > 0.001) overGrad(P.cMA, P.cMB, lit * 0.72 + st * 0.2, mA);
      const nA = 1 - smoothstep(nearH - 0.012, nearH + 0.012, lv);
      if (nA > 0.001) overGrad(P.cNA, P.cNB, lit * 0.6 + st * 0.18, nA);
      finishPx(data, ((yb + yl) * w + x) * 4, P.cH, 1 - smoothstep(0.02, 0.18, lv), 0.72);
    }
  },
  (data, w, sh, yb, x, az, invH) => {
    const tH = clamp(quantizeMesa(0.3 + harmonic(az, T.aT), 0.12), 0.14, 0.64);
    const hH = clamp(0.2 + harmonic(az, T.aH), 0.1, 0.42);
    const cH = clamp(0.11 + Math.sin(az * 23) * 0.018 + Math.cos(az * 41) * 0.012, 0.06, 0.22);
    const lit = sunLit(az, Math.cos(az * 5 - 1.1));
    const wf = ((az + Math.PI) / TAU) * 4;
    const isWf = Math.abs(wf - Math.floor(wf) - 0.5) < 0.009;
    for (let yl = 0; yl < sh; yl++) {
      const lv = yl * invH;
      _px.fill(0);
      const tA = (1 - smoothstep(tH - 0.015, tH + 0.015, lv)) * 0.92;
      if (tA > 0.001) {
        overGrad(P.aTA, P.aTB, lit * 0.65 + (1 - lv) * 0.25, tA, true);
        if (isWf && lv < tH - 0.02 && lv > hH) {
          _px[0] = lerp(_px[0], P.aW[0] * tA, 0.72);
          _px[1] = lerp(_px[1], P.aW[1] * tA, 0.72);
          _px[2] = lerp(_px[2], P.aW[2] * tA, 0.72);
        }
      }
      const hA = (1 - smoothstep(hH - 0.015, hH + 0.015, lv)) * 0.96;
      if (hA > 0.001) overGrad(P.aHA, P.aHB, lit * 0.72, hA);
      const cA = 1 - smoothstep(cH - 0.012, cH + 0.012, lv);
      if (cA > 0.001) overGrad(P.aCA, P.aCB, lit * 0.75, cA);
      finishPx(data, ((yb + yl) * w + x) * 4, P.aMs, 1 - smoothstep(0.01, 0.16, lv), 0.74);
    }
  },
];

function fillHorizonStrip(data, width, stripHeight, strip) {
  const writer = STRIP_WRITERS[strip];
  const yBase = strip * stripHeight;
  const invH = 1 / Math.max(1, stripHeight - 1);
  for (let x = 0; x < width; x++) writer(data, width, stripHeight, yBase, x, (x / width - 0.5) * TAU, invH);
}

/**
 * Generates the 3-biome 360° horizon panorama `RGBA8` `DataTexture` (Ocean, Red Canyon, Guiana Amazon stacked strips).
 * When `deferBiomeStrips` is true, only Strip 0 (Ocean) is rasterized at boot and `userData.hydrateStrip(1|2)`
 * rasterizes S2/S3 on demand.
 * @param {number} [width=DEFAULT_HORIZON_WIDTH_PX] - Panorama width in texels (`px`).
 * @param {number} [stripHeight=DEFAULT_HORIZON_STRIP_HEIGHT_PX] - Single biome strip height in texels (`px`; total height = `3 * stripHeight`).
 * @param {{ deferBiomeStrips?: boolean }} [opts] - Deferred S2/S3 strip rasterization toggle.
 * @returns {THREE.DataTexture} Repeating horizontal / clamped vertical `RGBA8` panorama texture.
 */
export function buildHorizonPanoramaTexture(
  width = DEFAULT_HORIZON_WIDTH_PX,
  stripHeight = DEFAULT_HORIZON_STRIP_HEIGHT_PX,
  { deferBiomeStrips = false } = {}
) {
  const data = new Uint8Array(width * stripHeight * 12);
  fillHorizonStrip(data, width, stripHeight, 0);
  const hydrated = [true, !deferBiomeStrips, !deferBiomeStrips];
  if (!deferBiomeStrips) {
    fillHorizonStrip(data, width, stripHeight, 1);
    fillHorizonStrip(data, width, stripHeight, 2);
  }
  const tex = new THREE.DataTexture(data, width, stripHeight * 3, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  tex.userData.hydrateStrip = (strip) => {
    if ((strip !== 1 && strip !== 2) || hydrated[strip]) return false;
    hydrated[strip] = true;
    fillHorizonStrip(data, width, stripHeight, strip);
    tex.needsUpdate = true;
    return true;
  };
  tex.userData.hydrateStrips = () => Boolean(tex.userData.hydrateStrip(1) | tex.userData.hydrateStrip(2));
  return tex;
}

function appendGradGeo(buffers, geo, x, y, z, h, rotY, topHex, botHex, smooth = false) {
  geo.rotateY(rotY);
  geo.translate(x, y, z);
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  const pos = nonIdx.attributes.position;
  const cTop = new THREE.Color(topHex);
  const cBot = new THREE.Color(botHex);
  const minY = y - h * 0.5;
  const invH = 1 / Math.max(0.01, h);
  for (let i = 0; i < pos.count; i++) {
    const py = pos.getY(i);
    const raw = clamp((py - minY) * invH, 0, 1);
    const t = smooth ? smoothstep(0.08, 0.96, raw) : raw;
    buffers.pos.push(pos.getX(i), py, pos.getZ(i));
    buffers.col.push(lerp(cBot.r, cTop.r, t), lerp(cBot.g, cTop.g, t), lerp(cBot.b, cTop.b, t));
  }
  geo.dispose();
  if (nonIdx !== geo) nonIdx.dispose();
}

function appendCone(buffers, x, y, z, rTop, rBot, h, rotY, topHex, botHex, cragAmp) {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, 7, 2, false);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const px = p.getX(i);
    const py = p.getY(i);
    const pz = p.getZ(i);
    const n = 1 + Math.sin(px * 0.17 + py * 0.23 + pz * 0.13 + rotY) * cragAmp;
    p.setXYZ(i, px * n, py, pz * n);
  }
  appendGradGeo(buffers, geo, x, y, z, h, rotY, topHex, botHex, true);
}

const RING_BUILDERS = [
  {
    name: 'vista-ring-ocean',
    n: 22,
    ph: 0.14,
    step: 16,
    add(buf, i, az, x, z) {
      const gap = Math.abs(Math.sin(az)) < 0.22 && Math.cos(az) < 0;
      const h = (gap ? 20 : 28 + (i % 4) * 9) * (i % 5 === 0 ? 1.15 : 1);
      const rB = 46 + (i % 3) * 16;
      appendCone(
        buf,
        x,
        h * 0.5 - 8,
        z,
        rB * (i % 2 === 0 ? 0.08 : 0.16),
        rB,
        h,
        az + i * 0.5,
        i % 2 === 0 ? 0x768ba6 : 0x677c96,
        0x98a6be,
        0.18
      );
      if (i % 6 === 2)
        appendGradGeo(buf, new THREE.BoxGeometry(18, 26, 12), x * 0.97, 12, z * 0.97, 26, -az, 0x556982, 0x90a0b8);
    },
  },
  {
    name: 'vista-ring-canyon',
    n: 24,
    ph: 0.08,
    step: 14,
    add(buf, i, az, x, z) {
      const h = (38 + (i % 4) * 12) * (0.68 + 0.55 * Math.abs(Math.sin(az)));
      const w = 58 + (i % 3) * 16;
      appendCone(
        buf,
        x,
        h * 0.5 - 8,
        z,
        w * 0.52,
        w * 0.88,
        h,
        az + i * 0.3,
        i % 2 === 0 ? 0xc07a52 : 0xb26b46,
        0xc49470,
        0.12
      );
    },
  },
  {
    name: 'vista-ring-amazon',
    n: 24,
    ph: 0.1,
    step: 14,
    add(buf, i, az, x, z) {
      const tp = i % 4 === 1;
      const h = tp ? 58 + (i % 3) * 10 : 28 + (i % 3) * 8;
      const w = tp ? 48 : 62 + (i % 2) * 14;
      appendCone(
        buf,
        x,
        h * 0.5 - 8,
        z,
        w * (tp ? 0.68 : 0.22),
        w * 0.92,
        h,
        az + i * 0.4,
        tp ? 0x528ea3 : 0x34824d,
        0x7ac3ef,
        tp ? 0.08 : 0.16
      );
    },
  },
];

function buildVistaRing(idx, radius = DEFAULT_VISTA_RING_RADIUS_M) {
  const b = RING_BUILDERS[idx];
  const buf = { pos: [], col: [] };
  for (let i = 0; i < b.n; i++) {
    const az = (i / b.n) * TAU + b.ph;
    const r = radius + (i % 3) * b.step;
    b.add(buf, i, az, Math.sin(az) * r, Math.cos(az) * r);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(buf.col, 3));
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      fog: false,
      transparent: false,
      opacity: 1,
      depthWrite: true,
    })
  );
  mesh.name = b.name;
  mesh.renderOrder = 40;
  mesh.frustumCulled = mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
  mesh.updateMatrix();
  mesh.updateMatrixWorld(true);
  return mesh;
}

function syncSingleRing(ring, weight, yOffset, yaw = 0) {
  ring.visible = weight > 0.01;
  if (!ring.visible) return;
  const needBlend = weight < 0.99;
  if (ring.material.transparent !== needBlend) {
    ring.material.transparent = needBlend;
    ring.material.depthWrite = !needBlend;
    ring.material.needsUpdate = true;
  }
  ring.material.opacity = weight;
  if (ring.position.y !== yOffset || ring.rotation.y !== yaw) {
    ring.position.y = yOffset;
    ring.rotation.y = yaw;
    ring.updateMatrix();
    const prevAuto = ring.matrixWorldAutoUpdate;
    ring.matrixWorldAutoUpdate = true;
    try {
      ring.updateMatrixWorld(true);
    } finally {
      ring.matrixWorldAutoUpdate = prevAuto;
    }
  }
}

/**
 * Builds and manages the 360° low-poly distant biome vista rings (`renderOrder = 40`, radius `368 m`)
 * with lazy S2/S3 geometry hydration and smooth cross-fade opacity/elevation updates.
 * @param {THREE.Scene} scene - Target Three.js scene.
 * @param {{ deferBiomeRings?: boolean }} [opts] - Defer building S2/S3 vista ring geometries until needed.
 * @returns {{
 *   rings: Array<THREE.Mesh | null>,
 *   hydrateRing: (idx: number) => boolean,
 *   hydrateRings: () => boolean,
 *   update: (canyonMix?: number, jungleMix?: number, altitudeOrY?: import('../core/altitudeContract.js').AltitudeFrame | number) => void,
 * }} Vista rings controller.
 */
export function createBiomeVistaRings(scene, { deferBiomeRings = false } = {}) {
  const oceanRing = buildVistaRing(0);
  scene.add(oceanRing);
  const rings = [oceanRing, null, null];
  const hydrateRing = (idx) => {
    if ((idx !== 1 && idx !== 2) || rings[idx]) return false;
    const built = buildVistaRing(idx);
    built.visible = false;
    scene.add(built);
    rings[idx] = built;
    return true;
  };
  const hydrateRings = () =>
    Boolean(
      /** @type {number} */ (/** @type {unknown} */ (hydrateRing(1))) |
      /** @type {number} */ (/** @type {unknown} */ (hydrateRing(2)))
    );
  if (!deferBiomeRings) hydrateRings();
  return {
    rings,
    hydrateRing,
    hydrateRings,
    update(canyonMix = 0, jungleMix = 0, altitudeOrY = 0, customBackdrop = null, headingYaw = 0) {
      if (customBackdrop?.panoUrl) {
        syncSingleRing(oceanRing, 0, 0, headingYaw);
        if (rings[1]) syncSingleRing(rings[1], 0, 0, headingYaw);
        if (rings[2]) syncSingleRing(rings[2], 0, 0, headingYaw);
        return;
      }
      const c = clamp(canyonMix, 0, 1);
      const j = clamp(jungleMix, 0, 1);
      if (c > 0 && !rings[1]) hydrateRing(1);
      if (j > 0 && !rings[2]) hydrateRing(2);
      const frame = resolveAltitudeFrame(altitudeOrY);
      const yaw = headingYaw || frame.headingYaw || 0;
      syncSingleRing(oceanRing, (1 - c) * (1 - j), 0, yaw);
      if (rings[1]) syncSingleRing(rings[1], c * (1 - j), 0, yaw);
      // World-anchored horizon: distant 368m Tepuis stay fixed on the Guiana basin floor (`lowerFloorY`),
      // eliminating vertical horizon sliding during the S3 waterfall plunge.
      if (rings[2]) syncSingleRing(rings[2], j, frame.lowerFloorY, yaw);
    },
  };
}
