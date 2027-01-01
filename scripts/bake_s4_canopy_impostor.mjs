#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import {
  getFreePort,
  openSession,
  resolveDefaultGpu,
  startStaticServerReady,
  waitProcessExit,
} from './lib/cdp.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEX_DIR = path.join(REPO_ROOT, 'assets/studio/textures');

const TARGETS = {
  canopy: {
    name: 'canopy',
    albedoOut: path.join(TEX_DIR, 's4_canopy_impostor_albedo.webp'),
    normalOut: path.join(TEX_DIR, 's4_canopy_impostor_normal.webp'),
    centerY: 0.58,
    orthoRadius: 1.38,
    dilateRadius: 6,
    erodeRadius: 5,
    trunkDilateRadius: 0,
    speckMinRatio: 0.015,
    useTotalArea: false,
    blurPasses: 3,
    isPalm: false,
  },
  palm: {
    name: 'palm',
    albedoOut: path.join(TEX_DIR, 's4_palm_impostor_albedo.webp'),
    normalOut: path.join(TEX_DIR, 's4_palm_impostor_normal.webp'),
    centerY: 0.61,
    orthoRadius: 0.78,
    dilateRadius: 7,
    erodeRadius: 5,
    trunkDilateRadius: 1,
    speckMinRatio: 0.005,
    useTotalArea: true,
    blurPasses: 2,
    isPalm: true,
  },
  bush: {
    name: 'bush',
    albedoOut: path.join(TEX_DIR, 's4_bush_impostor_albedo.webp'),
    normalOut: path.join(TEX_DIR, 's4_bush_impostor_normal.webp'),
    centerY: 0.54,
    orthoRadius: 1.32,
    dilateRadius: 6,
    erodeRadius: 5,
    trunkDilateRadius: 0,
    speckMinRatio: 0.015,
    useTotalArea: false,
    blurPasses: 3,
    isPalm: false,
  },
  cluster: {
    name: 'cluster',
    albedoOut: path.join(TEX_DIR, 's4_canopy_cluster_albedo.webp'),
    normalOut: path.join(TEX_DIR, 's4_canopy_cluster_normal.webp'),
    centerY: 0.3,
    orthoRadius: 1.28,
    dilateRadius: 6,
    erodeRadius: 5,
    trunkDilateRadius: 0,
    speckMinRatio: 0.015,
    useTotalArea: false,
    blurPasses: 3,
    isPalm: false,
  },
};

const AZ_COUNT = 8;
const ELEVATIONS_DEG = [15, 45];
const CELL_HI = 512;
const CELL_LO = 128;
const ATLAS_W = CELL_LO * AZ_COUNT;
const ATLAS_H = CELL_LO * ELEVATIONS_DEG.length;
const CAM_DIST = 6.0;

function parseTargets(argv) {
  let targetArg = 'all';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target' && argv[i + 1]) targetArg = argv[++i];
    else if (a.startsWith('--target=')) targetArg = a.slice('--target='.length);
  }
  if (targetArg === 'all') return ['canopy', 'palm', 'bush', 'cluster'];
  if (TARGETS[targetArg]) return [targetArg];
  throw new Error(`Invalid --target "${targetArg}" (expected canopy|palm|bush|cluster|all)`);
}

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([tag, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowBytes = width * 4;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (rowBytes + 1)] = 0;
    const srcOff = y * rowBytes;
    raw.set(rgba.subarray(srcOff, srcOff + rowBytes), y * (rowBytes + 1) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildDiskOffsets(radius) {
  const offsets = [];
  const r2 = radius * radius;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy <= r2) offsets.push([dx, dy]);
    }
  }
  return offsets;
}

const DISK_CACHE = new Map();
function getDiskOffsets(radius) {
  let cached = DISK_CACHE.get(radius);
  if (!cached) {
    cached = buildDiskOffsets(radius);
    DISK_CACHE.set(radius, cached);
  }
  return cached;
}

function isBoundaryPixel(mask, x, y, w, h, targetVal) {
  if (x === 0 || x === w - 1 || y === 0 || y === h - 1) return true;
  const i = y * w + x;
  return (
    mask[i - 1] !== targetVal ||
    mask[i + 1] !== targetVal ||
    mask[i - w] !== targetVal ||
    mask[i + w] !== targetVal
  );
}

function stampDisk(out, mask, x, y, w, h, offsets, targetVal, srcVal) {
  for (let k = 0; k < offsets.length; k++) {
    const nx = x + offsets[k][0];
    const ny = y + offsets[k][1];
    if (nx >= 0 && nx < w && ny >= 0 && ny < h && mask[ny * w + nx] === srcVal) {
      out[ny * w + nx] = targetVal;
    }
  }
}

function morphOp(mask, w, h, offsets, targetVal) {
  const out = new Uint8Array(mask);
  const srcVal = targetVal ? 0 : 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[row + x] !== targetVal || !isBoundaryPixel(mask, x, y, w, h, targetVal)) continue;
      stampDisk(out, mask, x, y, w, h, offsets, targetVal, srcVal);
    }
  }
  return out;
}

function floodComponent(mask, visited, queue, start, w, h) {
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  visited[start] = 1;
  while (head < tail) {
    const cur = queue[head++];
    const x = cur % w;
    const y = (cur - x) / w;
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(h - 1, y + 1);
    const x0 = Math.max(0, x - 1);
    const x1 = Math.min(w - 1, x + 1);
    for (let ny = y0; ny <= y1; ny++) {
      const row = ny * w;
      for (let nx = x0; nx <= x1; nx++) {
        const ni = row + nx;
        if (mask[ni] && !visited[ni]) {
          visited[ni] = 1;
          queue[tail++] = ni;
        }
      }
    }
  }
  return queue.slice(0, tail);
}

function removeSmallComponents(mask, w, h, minRatio = 0.015, useTotalArea = false) {
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const comps = [];
  let maxArea = 0;
  let totalArea = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || visited[i]) continue;
    const pixels = floodComponent(mask, visited, queue, i, w, h);
    comps.push(pixels);
    totalArea += pixels.length;
    if (pixels.length > maxArea) maxArea = pixels.length;
  }
  const minArea = (useTotalArea ? totalArea : maxArea) * minRatio;
  const out = new Uint8Array(mask);
  let removed = 0;
  for (const pixels of comps) {
    if (pixels.length >= minArea) continue;
    removed++;
    for (let k = 0; k < pixels.length; k++) out[pixels[k]] = 0;
  }
  return { mask: out, removed, kept: comps.length - removed };
}

function blurPass1D(src, dst, w, h, radius, horizontal) {
  const inv = 1 / (radius * 2 + 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        const sx = horizontal ? Math.max(0, Math.min(w - 1, x + k)) : x;
        const sy = horizontal ? y : Math.max(0, Math.min(h - 1, y + k));
        sum += src[sy * w + sx];
      }
      dst[y * w + x] = sum * inv;
    }
  }
}

function boxBlurAlpha(mask, w, h, radius = 2, passes = 3) {
  let src = new Float32Array(w * h);
  for (let i = 0; i < src.length; i++) src[i] = mask[i] * 255;
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  for (let p = 0; p < passes; p++) {
    blurPass1D(src, tmp, w, h, radius, true);
    blurPass1D(tmp, dst, w, h, radius, false);
    src.set(dst);
  }
  return src;
}

function toDilateFloatBuf(rgba, pixelCount, isNormal) {
  const buf = new Float32Array(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    buf[o] = isNormal ? (rgba[o] / 255) * 2 - 1 : rgba[o];
    buf[o + 1] = isNormal ? (rgba[o + 1] / 255) * 2 - 1 : rgba[o + 1];
    buf[o + 2] = isNormal ? (rgba[o + 2] / 255) * 2 - 1 : rgba[o + 2];
    buf[o + 3] = rgba[o + 3];
  }
  return buf;
}

function gatherNeighborSum(buf, valid, x, y, w, h, isNormal, nextBuf, outOffset) {
  const i = y * w + x;
  let cnt = 0;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  const add = (ni) => {
    const no = ni * 4;
    s0 += buf[no];
    s1 += buf[no + 1];
    s2 += buf[no + 2];
    s3 += buf[no + 3];
    cnt++;
  };
  if (x > 0 && valid[i - 1]) add(i - 1);
  if (x < w - 1 && valid[i + 1]) add(i + 1);
  if (y > 0 && valid[i - w]) add(i - w);
  if (y < h - 1 && valid[i + w]) add(i + w);
  if (cnt === 0) return false;
  const scale = isNormal ? 1 / (Math.hypot(s0, s1, s2) || 1) : 1 / cnt;
  nextBuf[outOffset] = s0 * scale;
  nextBuf[outOffset + 1] = s1 * scale;
  nextBuf[outOffset + 2] = s2 * scale;
  nextBuf[outOffset + 3] = s3 / cnt;
  return true;
}

function runDilatePass(buf, valid, nextValid, w, h, isNormal) {
  const nextBuf = new Float32Array(buf);
  let filledAny = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (valid[i]) continue;
      if (gatherNeighborSum(buf, valid, x, y, w, h, isNormal, nextBuf, i * 4)) {
        nextValid[i] = 1;
        filledAny = true;
      }
    }
  }
  buf.set(nextBuf);
  valid.set(nextValid);
  return filledAny;
}

function dilateChannels(rgba, validMask, w, h, passes, isNormal) {
  const buf = toDilateFloatBuf(rgba, w * h, isNormal);
  const valid = new Uint8Array(validMask);
  const nextValid = new Uint8Array(validMask);
  for (let pass = 0; pass < passes; pass++) {
    if (!runDilatePass(buf, valid, nextValid, w, h, isNormal)) break;
  }
  return { buf, valid };
}

function flipVerticalRgba(src, w, h) {
  const out = new Uint8Array(w * h * 4);
  const rowBytes = w * 4;
  for (let y = 0; y < h; y++) {
    const srcOff = (h - 1 - y) * rowBytes;
    const dstOff = y * rowBytes;
    out.set(src.subarray(srcOff, srcOff + rowBytes), dstOff);
  }
  return out;
}

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function countEdgeClip(cleaned, size) {
  let clipped = 0;
  for (let k = 0; k < size; k++) {
    if (cleaned[k] || cleaned[(size - 1) * size + k]) clipped++;
    if (cleaned[k * size] || cleaned[k * size + size - 1]) clipped++;
  }
  return clipped;
}

function downsampleBlock(albBled, nrmBled, smoothA, dx, dy, step) {
  let ar = 0;
  let ag = 0;
  let ab = 0;
  let aa = 0;
  let ac = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let ns = 0;
  let nc = 0;
  for (let sy = 0; sy < step; sy++) {
    const row = (dy * step + sy) * CELL_HI;
    for (let sx = 0; sx < step; sx++) {
      const i = row + dx * step + sx;
      const o = i * 4;
      aa += smoothA[i];
      if (albBled.valid[i]) {
        ar += albBled.buf[o];
        ag += albBled.buf[o + 1];
        ab += albBled.buf[o + 2];
        ac++;
      }
      if (nrmBled.valid[i]) {
        nx += nrmBled.buf[o];
        ny += nrmBled.buf[o + 1];
        nz += nrmBled.buf[o + 2];
        ns += nrmBled.buf[o + 3];
        nc++;
      }
    }
  }
  const alb =
    ac > 0
      ? [clampByte(ar / ac), clampByte(ag / ac), clampByte(ab / ac), clampByte(aa / (step * step))]
      : [0, 0, 0, clampByte(aa / (step * step))];
  const len = Math.hypot(nx, ny, nz) || 1;
  const nrm =
    nc > 0
      ? [
          clampByte(((nx / len) * 0.5 + 0.5) * 255),
          clampByte(((ny / len) * 0.5 + 0.5) * 255),
          clampByte(((nz / len) * 0.5 + 0.5) * 255),
          clampByte(ns / nc),
        ]
      : [128, 128, 255, 0];
  return { alb, nrm };
}

function buildCleanMask(hiAlb, rawMask, cfg) {
  if (!cfg.isPalm) {
    const dilated = morphOp(rawMask, CELL_HI, CELL_HI, getDiskOffsets(cfg.dilateRadius), 1);
    const closed = morphOp(dilated, CELL_HI, CELL_HI, getDiskOffsets(cfg.erodeRadius), 0);
    return removeSmallComponents(closed, CELL_HI, CELL_HI, cfg.speckMinRatio, cfg.useTotalArea);
  }
  const trunkMask = new Uint8Array(CELL_HI * CELL_HI);
  const frondMask = new Uint8Array(CELL_HI * CELL_HI);
  for (let i = 0; i < rawMask.length; i++) {
    const a = hiAlb[i * 4 + 3];
    if (a >= 230) trunkMask[i] = 1;
    else if (a > 127) frondMask[i] = 1;
  }
  const trunkDilated = morphOp(trunkMask, CELL_HI, CELL_HI, getDiskOffsets(cfg.trunkDilateRadius), 1);
  const frondDilated = morphOp(frondMask, CELL_HI, CELL_HI, getDiskOffsets(cfg.dilateRadius), 1);
  const frondClosed = morphOp(frondDilated, CELL_HI, CELL_HI, getDiskOffsets(cfg.erodeRadius), 0);
  const unionMask = new Uint8Array(CELL_HI * CELL_HI);
  for (let i = 0; i < unionMask.length; i++) unionMask[i] = trunkDilated[i] | frondClosed[i];
  return removeSmallComponents(unionMask, CELL_HI, CELL_HI, cfg.speckMinRatio, cfg.useTotalArea);
}

function processAndDownsampleCell(albedoGl, normalGl, cfg) {
  const hiAlb = flipVerticalRgba(albedoGl, CELL_HI, CELL_HI);
  const hiNrm = flipVerticalRgba(normalGl, CELL_HI, CELL_HI);
  const rawMask = new Uint8Array(CELL_HI * CELL_HI);
  let rawCount = 0;
  for (let i = 0; i < rawMask.length; i++) {
    const v = hiAlb[i * 4 + 3] > 127 ? 1 : 0;
    rawMask[i] = v;
    rawCount += v;
  }
  const { mask: cleaned, removed } = buildCleanMask(hiAlb, rawMask, cfg);
  const smoothA = boxBlurAlpha(cleaned, CELL_HI, CELL_HI, 2, cfg.blurPasses);
  const albBled = dilateChannels(hiAlb, rawMask, CELL_HI, CELL_HI, 16, false);
  const nrmBled = dilateChannels(hiNrm, rawMask, CELL_HI, CELL_HI, 16, true);

  const loAlb = new Uint8Array(CELL_LO * CELL_LO * 4);
  const loNrm = new Uint8Array(CELL_LO * CELL_LO * 4);
  const step = CELL_HI / CELL_LO;
  for (let dy = 0; dy < CELL_LO; dy++) {
    for (let dx = 0; dx < CELL_LO; dx++) {
      const { alb, nrm } = downsampleBlock(albBled, nrmBled, smoothA, dx, dy, step);
      const outO = (dy * CELL_LO + dx) * 4;
      loAlb.set(alb, outO);
      loNrm.set(nrm, outO);
    }
  }
  return {
    loAlb,
    loNrm,
    coveragePct: (rawCount / (CELL_HI * CELL_HI)) * 100,
    removed,
    clippedEdge: countEdgeClip(cleaned, CELL_HI),
  };
}

function blitCell(atlas, col, row, cell) {
  const dstX = col * CELL_LO;
  const dstY = row * CELL_LO;
  const rowBytes = CELL_LO * 4;
  for (let y = 0; y < CELL_LO; y++) {
    const srcOff = y * rowBytes;
    const dstOff = ((dstY + y) * ATLAS_W + dstX) * 4;
    atlas.set(cell.subarray(srcOff, srcOff + rowBytes), dstOff);
  }
}

function buildBakeHtml() {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <script type="importmap">
      {
        "imports": {
          "three": "./vendor/three/build/three.module.js",
          "three/addons/": "./vendor/three/examples/jsm/"
        }
      }
    </script>
  </head>
  <body style="margin:0;background:#000">
    <canvas id="bake" width="${CELL_HI}" height="${CELL_HI}"></canvas>
  </body>
</html>`;
}

function buildInPageBakeScript() {
  return `(async () => {
    const THREE = await import('three');
    const {
      buildCirqueCanopyGeo,
      buildCanopyClusterGeo,
      buildCoastalBushGeo,
      buildPalmGeometries,
      buildCoconutBarkTextures,
    } = await import('/src/graphics/s4FoliageAssets.js');

    const CELL_HI = ${CELL_HI};
    const CAM_DIST = ${CAM_DIST};

    const canvas = document.getElementById('bake');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(CELL_HI, CELL_HI, false);
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    const gl = renderer.getContext();

    const loader = new THREE.TextureLoader();
    const [albedoTex, normalTex] = await Promise.all([
      loader.loadAsync('/assets/studio/textures/s4_foliage_albedo.webp'),
      loader.loadAsync('/assets/studio/textures/s4_foliage_normal.webp'),
    ]);
    for (const tex of [albedoTex, normalTex]) {
      tex.flipY = false;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
    }
    albedoTex.colorSpace = THREE.SRGBColorSpace;
    normalTex.colorSpace = THREE.NoColorSpace;

    const { barkMap, barkNormalMap } = buildCoconutBarkTextures();

    const makeFoliagePassAMat = (tint, outAlpha) => new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      uniforms: {
        uFoliageAlbedo: { value: albedoTex },
        uTint: { value: new THREE.Vector3(tint[0], tint[1], tint[2]) },
        uOutAlpha: { value: outAlpha },
      },
      vertexShader: \`
        attribute vec3 color;
        varying vec2 vUv;
        varying vec3 vVertColor;
        void main() {
          vUv = uv;
          vVertColor = color;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }\`,
      fragmentShader: \`
        uniform sampler2D uFoliageAlbedo;
        uniform vec3 uTint;
        uniform float uOutAlpha;
        varying vec2 vUv;
        varying vec3 vVertColor;
        vec3 linearToSrgb(vec3 c) {
          c = clamp(c, 0.0, 1.0);
          return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
        }
        void main() {
          vec4 texel = texture2D(uFoliageAlbedo, vUv);
          if (texel.a < 0.42) discard;
          vec3 lin = texel.rgb * vVertColor * uTint;
          gl_FragColor = vec4(linearToSrgb(lin), uOutAlpha);
        }\`,
    });

    const frondPassBMat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      uniforms: {
        uFoliageAlbedo: { value: albedoTex },
        uFoliageNormal: { value: normalTex },
      },
      vertexShader: \`
        attribute vec3 aSoftNormal;
        varying vec2 vUv;
        varying vec3 vViewNormal;
        varying vec3 vSoftViewNormal;
        void main() {
          vUv = uv;
          vViewNormal = normalize(normalMatrix * normal);
          vSoftViewNormal = normalize(normalMatrix * aSoftNormal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }\`,
      fragmentShader: \`
        uniform sampler2D uFoliageAlbedo;
        uniform sampler2D uFoliageNormal;
        varying vec2 vUv;
        varying vec3 vViewNormal;
        varying vec3 vSoftViewNormal;
        void main() {
          vec4 albedo = texture2D(uFoliageAlbedo, vUv);
          if (albedo.a < 0.42) discard;
          vec3 gN = normalize(vViewNormal) * (gl_FrontFacing ? 1.0 : -1.0);
          vec3 fn = texture2D(uFoliageNormal, vUv).rgb;
          vec2 pert = (fn.rg * 2.0 - 1.0) * 0.34;
          vec3 blendN = normalize(mix(gN, normalize(vSoftViewNormal), 0.65) + vec3(pert.x, pert.y, 0.0));
          gl_FragColor = vec4(blendN * 0.5 + 0.5, fn.b);
        }\`,
    });

    const trunkPassAMat = new THREE.ShaderMaterial({
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      uniforms: { uBarkMap: { value: barkMap } },
      vertexShader: \`
        attribute vec3 color;
        varying vec2 vUv;
        varying vec3 vVertColor;
        void main() {
          vUv = uv;
          vVertColor = color;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }\`,
      fragmentShader: \`
        uniform sampler2D uBarkMap;
        varying vec2 vUv;
        varying vec3 vVertColor;
        vec3 linearToSrgb(vec3 c) {
          c = clamp(c, 0.0, 1.0);
          return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
        }
        void main() {
          vec4 texel = texture2D(uBarkMap, vUv);
          vec3 lin = texel.rgb * vVertColor;
          gl_FragColor = vec4(linearToSrgb(lin), 1.0);
        }\`,
    });

    const trunkPassBMat = new THREE.ShaderMaterial({
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      uniforms: { uBarkNormal: { value: barkNormalMap } },
      vertexShader: \`
        varying vec2 vUv;
        varying vec3 vViewNormal;
        varying vec3 vViewTangent;
        void main() {
          vUv = uv;
          vViewNormal = normalize(normalMatrix * normal);
          vec3 tRaw = vec3(-normal.z, 0.0, normal.x);
          vec3 tObj = length(tRaw) > 1e-4 ? normalize(tRaw) : vec3(1.0, 0.0, 0.0);
          vViewTangent = normalize(normalMatrix * tObj);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }\`,
      fragmentShader: \`
        uniform sampler2D uBarkNormal;
        varying vec2 vUv;
        varying vec3 vViewNormal;
        varying vec3 vViewTangent;
        void main() {
          vec3 vN = normalize(vViewNormal);
          vec3 vT = normalize(vViewTangent - vN * dot(vN, vViewTangent));
          vec3 vB = normalize(cross(vT, vN));
          vec3 bn = texture2D(uBarkNormal, vUv).rgb * 2.0 - 1.0;
          vec3 perturbed = normalize(vN + (vT * bn.x + vB * bn.y) * 0.25);
          gl_FragColor = vec4(perturbed * 0.5 + 0.5, 0.0);
        }\`,
    });

    const foliagePassAMat = makeFoliagePassAMat([1, 1, 1], 1.0);
    const palmFrondPassAMat = makeFoliagePassAMat([0.76, 0.78, 0.64], 0.75);

    const rt = new THREE.WebGLRenderTarget(CELL_HI, CELL_HI, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    const px = new Uint8Array(CELL_HI * CELL_HI * 4);
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
    cam.up.set(0, 1, 0);

    const u8ToB64 = (arr) => {
      const parts = [];
      for (let i = 0; i < arr.length; i += 0x8000) {
        parts.push(String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000)));
      }
      return btoa(parts.join(''));
    };

    let active = null;
    const disposeActive = () => {
      if (!active) return;
      for (const g of active.geos) g.dispose();
      active = null;
    };

    window.__S4_BAKE__ = {
      setup(name, centerY, orthoRadius) {
        disposeActive();
        const scene = new THREE.Scene();
        const entries = [];
        const geos = [];
        const bb = new THREE.Box3();
        if (name === 'palm') {
          const { trunkGeo, frondsGeo } = buildPalmGeometries(true);
          trunkGeo.computeBoundingBox();
          frondsGeo.computeBoundingBox();
          bb.union(trunkGeo.boundingBox).union(frondsGeo.boundingBox);
          geos.push(trunkGeo, frondsGeo);
          const trunkMesh = new THREE.Mesh(trunkGeo, trunkPassAMat);
          const frondMesh = new THREE.Mesh(frondsGeo, palmFrondPassAMat);
          scene.add(trunkMesh, frondMesh);
          entries.push(
            { mesh: trunkMesh, passA: trunkPassAMat, passB: trunkPassBMat },
            { mesh: frondMesh, passA: palmFrondPassAMat, passB: frondPassBMat }
          );
        } else {
          const geo =
            name === 'bush'
              ? buildCoastalBushGeo()
              : name === 'cluster'
                ? buildCanopyClusterGeo()
                : buildCirqueCanopyGeo();
          geo.computeBoundingBox();
          bb.copy(geo.boundingBox);
          geos.push(geo);
          const mesh = new THREE.Mesh(geo, foliagePassAMat);
          scene.add(mesh);
          entries.push({ mesh, passA: foliagePassAMat, passB: frondPassBMat });
        }
        cam.left = -orthoRadius;
        cam.right = orthoRadius;
        cam.top = orthoRadius;
        cam.bottom = -orthoRadius;
        cam.updateProjectionMatrix();
        active = { scene, entries, geos, centerY };
        return { min: bb.min.toArray(), max: bb.max.toArray() };
      },
      renderCell(azDeg, elDeg) {
        const az = (azDeg * Math.PI) / 180;
        const el = (elDeg * Math.PI) / 180;
        const ce = Math.cos(el);
        const cy = active.centerY;
        cam.position.set(Math.cos(az) * ce * CAM_DIST, cy + Math.sin(el) * CAM_DIST, Math.sin(az) * ce * CAM_DIST);
        cam.lookAt(0, cy, 0);
        cam.updateMatrixWorld(true);

        renderer.setRenderTarget(rt);
        for (const e of active.entries) e.mesh.material = e.passA;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        renderer.render(active.scene, cam);
        renderer.readRenderTargetPixels(rt, 0, 0, CELL_HI, CELL_HI, px);
        const albB64 = u8ToB64(px);

        for (const e of active.entries) e.mesh.material = e.passB;
        gl.clearColor(0.5, 0.5, 1.0, 0.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        renderer.render(active.scene, cam);
        renderer.readRenderTargetPixels(rt, 0, 0, CELL_HI, CELL_HI, px);
        const nrmB64 = u8ToB64(px);
        return { albB64, nrmB64 };
      },
      dispose() {
        disposeActive();
        rt.dispose();
        foliagePassAMat.dispose();
        palmFrondPassAMat.dispose();
        frondPassBMat.dispose();
        trunkPassAMat.dispose();
        trunkPassBMat.dispose();
        albedoTex.dispose();
        normalTex.dispose();
        barkMap.dispose();
        barkNormalMap.dispose();
        renderer.dispose();
      },
    };
    return true;
  })()`;
}

function encodeWebpWithFallback(pngPath, outPath, args) {
  execFileSync('cwebp', [...args, pngPath, '-o', outPath], { stdio: ['ignore', 'ignore', 'pipe'] });
  return fs.statSync(outPath).size;
}

async function openBakeSession(url) {
  const preferred = resolveDefaultGpu();
  const candidates = preferred === 'swiftshader' ? ['swiftshader'] : [preferred, 'swiftshader'];
  let lastErr;
  for (const gpu of candidates) {
    try {
      return await openSession(
        url,
        's4-canopy-impostor-baker',
        { width: 512, height: 512 },
        {
          urlMatch: 'package.json',
          gpu,
          headless: true,
          onConsole: (msg) => {
            if (msg.type === 'error') console.error('[page]', msg.text);
          },
        }
      );
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

function forEachOpaqueCellUv(atlasAlbedo, alphaThreshold, cb) {
  for (let row = 0; row < ELEVATIONS_DEG.length; row++) {
    for (let col = 0; col < AZ_COUNT; col++) {
      for (let dy = 0; dy < CELL_LO; dy++) {
        for (let dx = 0; dx < CELL_LO; dx++) {
          const px = col * CELL_LO + dx;
          const py = row * CELL_LO + dy;
          if (atlasAlbedo[(py * ATLAS_W + px) * 4 + 3] < alphaThreshold) continue;
          cb((dx + 0.5) / CELL_LO, 1 - (dy + 0.5) / CELL_LO);
        }
      }
    }
  }
}

function isInsideConvexPoly(poly, u, v) {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if ((b[0] - a[0]) * (v - a[1]) - (b[1] - a[1]) * (u - a[0]) < -1e-6) return false;
  }
  return true;
}

function computeTightOctagonCutout(atlasAlbedo, alphaThreshold = 90) {
  let uMin = 1;
  let uMax = 0;
  let vMin = 1;
  let vMax = 0;
  let sMin = 2;
  let sMax = 0;
  let dMin = 1;
  let dMax = -1;
  forEachOpaqueCellUv(atlasAlbedo, alphaThreshold, (u, v) => {
    uMin = Math.min(uMin, u);
    uMax = Math.max(uMax, u);
    vMin = Math.min(vMin, v);
    vMax = Math.max(vMax, v);
    sMin = Math.min(sMin, u + v);
    sMax = Math.max(sMax, u + v);
    dMin = Math.min(dMin, u - v);
    dMax = Math.max(dMax, u - v);
  });
  if (uMax < uMin || vMax < vMin) {
    throw new Error('computeTightOctagonCutout: atlas has zero opaque pixels above threshold');
  }
  const pad = 0.015;
  const f = (n) => Math.max(0, Math.min(1, Math.round(n * 100) / 100));
  const loU = Math.max(0, Math.floor((uMin - pad) * 100) / 100);
  const hiU = Math.min(1, Math.ceil((uMax + pad) * 100) / 100);
  const loV = Math.max(0, Math.floor((vMin - pad) * 100) / 100);
  const hiV = Math.min(1, Math.ceil((vMax + pad) * 100) / 100);
  const loS = Math.floor((sMin - pad * 1.42) * 100) / 100;
  const hiS = Math.ceil((sMax + pad * 1.42) * 100) / 100;
  const loD = Math.floor((dMin - pad * 1.42) * 100) / 100;
  const hiD = Math.ceil((dMax + pad * 1.42) * 100) / 100;
  // Exact CCW 8-vertex octagon intersections (v=0 bottom, v=1 top in shader UV space).
  const poly = [
    [f(Math.max(loU, loS - loV)), loV],
    [f(Math.min(hiU, hiD + loV)), loV],
    [hiU, f(Math.max(loV, hiU - hiD))],
    [hiU, f(Math.min(hiV, hiS - hiU))],
    [f(Math.min(hiU, hiS - hiV)), hiV],
    [f(Math.max(loU, loD + hiV)), hiV],
    [loU, f(Math.min(hiV, loU - loD))],
    [loU, f(Math.max(loV, loS - loU))],
  ];
  let clipped = 0;
  forEachOpaqueCellUv(atlasAlbedo, alphaThreshold, (u, v) => {
    if (!isInsideConvexPoly(poly, u, v)) clipped++;
  });
  const area =
    0.5 *
    Math.abs(
      poly.reduce((acc, p, i) => {
        const q = poly[(i + 1) % poly.length];
        return acc + (p[0] * q[1] - q[0] * p[1]);
      }, 0)
    );
  return { poly, clipped, areaPct: area * 100 };
}

async function bakeTargetAtlas(session, tmpDir, cfg) {
  const bbox = await session.evalJS(
    `window.__S4_BAKE__.setup(${JSON.stringify(cfg.name)}, ${cfg.centerY}, ${cfg.orthoRadius})`,
    { throwOnException: true }
  );
  console.log(
    `[bake:${cfg.name}] bbox min=${JSON.stringify(bbox.min.map((v) => +v.toFixed(3)))} max=${JSON.stringify(bbox.max.map((v) => +v.toFixed(3)))}`
  );

  const atlasAlbedo = new Uint8Array(ATLAS_W * ATLAS_H * 4);
  const atlasNormal = new Uint8Array(ATLAS_W * ATLAS_H * 4);
  let maxClip = 0;
  let totalRemoved = 0;
  let minCov = 100;
  let maxCov = 0;

  for (let row = 0; row < ELEVATIONS_DEG.length; row++) {
    const elDeg = ELEVATIONS_DEG[row];
    for (let col = 0; col < AZ_COUNT; col++) {
      const azDeg = (col * 360) / AZ_COUNT;
      const { albB64, nrmB64 } = await session.evalJS(`window.__S4_BAKE__.renderCell(${azDeg}, ${elDeg})`, {
        throwOnException: true,
      });
      const albBuf = new Uint8Array(Buffer.from(albB64, 'base64'));
      const nrmBuf = new Uint8Array(Buffer.from(nrmB64, 'base64'));
      const res = processAndDownsampleCell(albBuf, nrmBuf, cfg);
      blitCell(atlasAlbedo, col, row, res.loAlb);
      blitCell(atlasNormal, col, row, res.loNrm);
      minCov = Math.min(minCov, res.coveragePct);
      maxCov = Math.max(maxCov, res.coveragePct);
      totalRemoved += res.removed;
      maxClip = Math.max(maxClip, res.clippedEdge);
    }
  }

  const albPng = path.join(tmpDir, `${cfg.name}_albedo.png`);
  const nrmPng = path.join(tmpDir, `${cfg.name}_normal.png`);
  fs.writeFileSync(albPng, encodeRgbaPng(ATLAS_W, ATLAS_H, atlasAlbedo));
  fs.writeFileSync(nrmPng, encodeRgbaPng(ATLAS_W, ATLAS_H, atlasNormal));

  const albBytes = encodeWebpWithFallback(albPng, cfg.albedoOut, ['-q', '94', '-alpha_q', '100', '-exact']);
  let nrmBytes = encodeWebpWithFallback(nrmPng, cfg.normalOut, ['-lossless', '-exact']);
  let nrmMode = 'lossless';
  if (nrmBytes >= 80 * 1024) {
    nrmBytes = encodeWebpWithFallback(nrmPng, cfg.normalOut, ['-q', '94', '-alpha_q', '100', '-exact']);
    nrmMode = 'q94';
  }
  if (nrmBytes >= 80 * 1024) {
    nrmBytes = encodeWebpWithFallback(nrmPng, cfg.normalOut, ['-q', '90', '-alpha_q', '100', '-exact']);
    nrmMode = 'q90';
  }
  if (nrmBytes >= 80 * 1024) {
    console.warn(
      `[bake:${cfg.name}] normal exceeds 80 KB target (${(nrmBytes / 1024).toFixed(1)} KB, ${nrmMode})`
    );
  }

  console.log(
    `[bake:${cfg.name}] atlas ${ATLAS_W}x${ATLAS_H} | cov=${minCov.toFixed(1)}%..${maxCov.toFixed(1)}% | specksRemoved=${totalRemoved} | maxEdgeClip=${maxClip}px`
  );
  const oct = computeTightOctagonCutout(atlasAlbedo, 90);
  console.log(
    `[bake:${cfg.name}] cutout=${JSON.stringify(oct.poly)} | area=${oct.areaPct.toFixed(1)}% | clippedAlpha90=${oct.clipped}px`
  );
  if (oct.clipped > 0) {
    throw new Error(`[bake:${cfg.name}] cutout clipped ${oct.clipped} opaque pixel(s) (threshold 90)`);
  }
  console.log(
    `[bake:${cfg.name}] albedo=${cfg.albedoOut} (${(albBytes / 1024).toFixed(1)} KB, q94/alpha100/exact)`
  );
  console.log(`[bake:${cfg.name}] normal=${cfg.normalOut} (${(nrmBytes / 1024).toFixed(1)} KB, ${nrmMode})`);
}

async function main() {
  const targetNames = parseTargets(process.argv.slice(2));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}/`;
  const serverProc = await startStaticServerReady(port, REPO_ROOT);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's4-foliage-impostor-'));
  let session = null;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    try {
      if (session) await session.close();
    } catch {}
    try {
      serverProc.kill('SIGTERM');
      await waitProcessExit(serverProc);
    } catch {}
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  };
  const onSignal = (sig) => {
    cleanup().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    session = await openBakeSession(`${baseUrl}package.json`);
    const bakeUrl = `${baseUrl}__s4_bake__.html`;
    const bakeHtmlB64 = Buffer.from(buildBakeHtml(), 'utf8').toString('base64');
    await session.call('Fetch.enable', { patterns: [{ urlPattern: bakeUrl, requestStage: 'Request' }] });
    const onFetch = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === 'Fetch.requestPaused' && msg.params.request.url === bakeUrl) {
        session
          .call('Fetch.fulfillRequest', {
            requestId: msg.params.requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
            body: bakeHtmlB64,
          })
          .catch(() => {});
      }
    };
    session.ws.addEventListener('message', onFetch);
    const loadDone = new Promise((resolve) => {
      const onMsg = (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.method === 'Page.loadEventFired') {
          session.ws.removeEventListener('message', onMsg);
          resolve();
        }
      };
      session.ws.addEventListener('message', onMsg);
    });
    await session.call('Page.navigate', { url: bakeUrl });
    await loadDone;
    session.ws.removeEventListener('message', onFetch);
    await session.call('Fetch.disable');

    await session.evalJS(buildInPageBakeScript(), { awaitPromise: true, throwOnException: true });
    for (const name of targetNames) {
      await bakeTargetAtlas(session, tmpDir, TARGETS[name]);
    }
    await session.evalJS('window.__S4_BAKE__.dispose()');
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('[bake] FAILED:', err);
    process.exitCode = 1;
  });
}
