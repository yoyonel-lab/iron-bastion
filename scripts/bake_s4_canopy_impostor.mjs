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
const OUT_ALBEDO_WEBP = path.join(REPO_ROOT, 'assets/studio/textures/s4_canopy_impostor_albedo.webp');
const OUT_NORMAL_WEBP = path.join(REPO_ROOT, 'assets/studio/textures/s4_canopy_impostor_normal.webp');

const AZ_COUNT = 8;
const ELEVATIONS_DEG = [15, 45];
const CELL_HI = 512;
const CELL_LO = 128;
const ATLAS_W = CELL_LO * AZ_COUNT;
const ATLAS_H = CELL_LO * ELEVATIONS_DEG.length;
const ORTHO_R = 1.38;
const CENTER_Y = 0.58;
const CAM_DIST = 6.0;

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

const DILATE_OFFSETS = buildDiskOffsets(6);
const ERODE_OFFSETS = buildDiskOffsets(5);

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

function removeSmallComponents(mask, w, h, minRatio = 0.015) {
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const comps = [];
  let maxArea = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || visited[i]) continue;
    const pixels = floodComponent(mask, visited, queue, i, w, h);
    comps.push(pixels);
    if (pixels.length > maxArea) maxArea = pixels.length;
  }
  const minArea = maxArea * minRatio;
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

function processAndDownsampleCell(albedoGl, normalGl) {
  const hiAlb = flipVerticalRgba(albedoGl, CELL_HI, CELL_HI);
  const hiNrm = flipVerticalRgba(normalGl, CELL_HI, CELL_HI);
  const rawMask = new Uint8Array(CELL_HI * CELL_HI);
  let rawCount = 0;
  for (let i = 0; i < rawMask.length; i++) {
    const v = hiAlb[i * 4 + 3] > 127 ? 1 : 0;
    rawMask[i] = v;
    rawCount += v;
  }
  const dilated = morphOp(rawMask, CELL_HI, CELL_HI, DILATE_OFFSETS, 1);
  const closed = morphOp(dilated, CELL_HI, CELL_HI, ERODE_OFFSETS, 0);
  const { mask: cleaned, removed } = removeSmallComponents(closed, CELL_HI, CELL_HI, 0.015);
  const smoothA = boxBlurAlpha(cleaned, CELL_HI, CELL_HI, 2, 3);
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
    const { buildCirqueCanopyGeo } = await import('/src/graphics/s4FoliageAssets.js');

    const CELL_HI = ${CELL_HI};
    const ORTHO_R = ${ORTHO_R};
    const CENTER_Y = ${CENTER_Y};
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
    albedoTex.flipY = false;
    albedoTex.colorSpace = THREE.SRGBColorSpace;
    albedoTex.wrapS = albedoTex.wrapT = THREE.ClampToEdgeWrapping;
    albedoTex.minFilter = THREE.LinearFilter;
    albedoTex.magFilter = THREE.LinearFilter;
    normalTex.flipY = false;
    normalTex.colorSpace = THREE.NoColorSpace;
    normalTex.wrapS = normalTex.wrapT = THREE.ClampToEdgeWrapping;
    normalTex.minFilter = THREE.LinearFilter;
    normalTex.magFilter = THREE.LinearFilter;

    const geo = buildCirqueCanopyGeo();
    geo.computeBoundingBox();
    const bb = geo.boundingBox;

    const passAMat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      uniforms: { uFoliageAlbedo: { value: albedoTex } },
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
        varying vec2 vUv;
        varying vec3 vVertColor;
        vec3 linearToSrgb(vec3 c) {
          c = clamp(c, 0.0, 1.0);
          return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
        }
        void main() {
          vec4 texel = texture2D(uFoliageAlbedo, vUv);
          if (texel.a < 0.42) discard;
          vec3 lin = texel.rgb * vVertColor;
          gl_FragColor = vec4(linearToSrgb(lin), 1.0);
        }\`,
    });

    const passBMat = new THREE.ShaderMaterial({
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

    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(geo, passAMat);
    scene.add(mesh);

    const cam = new THREE.OrthographicCamera(-ORTHO_R, ORTHO_R, ORTHO_R, -ORTHO_R, 0.1, 20);
    cam.up.set(0, 1, 0);
    const rt = new THREE.WebGLRenderTarget(CELL_HI, CELL_HI, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    const px = new Uint8Array(CELL_HI * CELL_HI * 4);

    const u8ToB64 = (arr) => {
      const parts = [];
      for (let i = 0; i < arr.length; i += 0x8000) {
        parts.push(String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000)));
      }
      return btoa(parts.join(''));
    };

    window.__S4_BAKE__ = {
      bbox: { min: bb.min.toArray(), max: bb.max.toArray() },
      renderCell(azDeg, elDeg) {
        const az = (azDeg * Math.PI) / 180;
        const el = (elDeg * Math.PI) / 180;
        const ce = Math.cos(el);
        cam.position.set(Math.cos(az) * ce * CAM_DIST, CENTER_Y + Math.sin(el) * CAM_DIST, Math.sin(az) * ce * CAM_DIST);
        cam.lookAt(0, CENTER_Y, 0);
        cam.updateMatrixWorld(true);

        renderer.setRenderTarget(rt);
        mesh.material = passAMat;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        renderer.render(scene, cam);
        renderer.readRenderTargetPixels(rt, 0, 0, CELL_HI, CELL_HI, px);
        const albB64 = u8ToB64(px);

        mesh.material = passBMat;
        gl.clearColor(0.5, 0.5, 1.0, 0.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        renderer.render(scene, cam);
        renderer.readRenderTargetPixels(rt, 0, 0, CELL_HI, CELL_HI, px);
        const nrmB64 = u8ToB64(px);
        return { albB64, nrmB64 };
      },
      dispose() {
        rt.dispose();
        geo.dispose();
        passAMat.dispose();
        passBMat.dispose();
        albedoTex.dispose();
        normalTex.dispose();
        renderer.dispose();
      },
    };
    return window.__S4_BAKE__.bbox;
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

async function main() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}/`;
  const serverProc = await startStaticServerReady(port, REPO_ROOT);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's4-canopy-impostor-'));
  let session = null;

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

    const bbox = await session.evalJS(buildInPageBakeScript(), { awaitPromise: true, throwOnException: true });
    console.log(
      `[bake] buildCirqueCanopyGeo bbox min=${JSON.stringify(bbox.min.map((v) => +v.toFixed(3)))} max=${JSON.stringify(bbox.max.map((v) => +v.toFixed(3)))}`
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
        const res = processAndDownsampleCell(albBuf, nrmBuf);
        blitCell(atlasAlbedo, col, row, res.loAlb);
        blitCell(atlasNormal, col, row, res.loNrm);
        minCov = Math.min(minCov, res.coveragePct);
        maxCov = Math.max(maxCov, res.coveragePct);
        totalRemoved += res.removed;
        maxClip = Math.max(maxClip, res.clippedEdge);
      }
    }
    await session.evalJS('window.__S4_BAKE__.dispose()');

    const albPng = path.join(tmpDir, 'albedo.png');
    const nrmPng = path.join(tmpDir, 'normal.png');
    fs.writeFileSync(albPng, encodeRgbaPng(ATLAS_W, ATLAS_H, atlasAlbedo));
    fs.writeFileSync(nrmPng, encodeRgbaPng(ATLAS_W, ATLAS_H, atlasNormal));

    const albBytes = encodeWebpWithFallback(albPng, OUT_ALBEDO_WEBP, ['-q', '94', '-alpha_q', '100', '-exact']);
    let nrmBytes = encodeWebpWithFallback(nrmPng, OUT_NORMAL_WEBP, ['-lossless', '-exact']);
    let nrmMode = 'lossless';
    if (nrmBytes >= 80 * 1024) {
      nrmBytes = encodeWebpWithFallback(nrmPng, OUT_NORMAL_WEBP, ['-q', '94', '-alpha_q', '100', '-exact']);
      nrmMode = 'q94';
    }
    if (nrmBytes >= 80 * 1024) {
      nrmBytes = encodeWebpWithFallback(nrmPng, OUT_NORMAL_WEBP, ['-q', '90', '-alpha_q', '100', '-exact']);
      nrmMode = 'q90';
    }

    console.log(
      `[bake] atlas ${ATLAS_W}x${ATLAS_H} | cov=${minCov.toFixed(1)}%..${maxCov.toFixed(1)}% | specksRemoved=${totalRemoved} | maxEdgeClip=${maxClip}px`
    );
    console.log(`[bake] albedo=${OUT_ALBEDO_WEBP} (${(albBytes / 1024).toFixed(1)} KB, q94/alpha100/exact)`);
    console.log(`[bake] normal=${OUT_NORMAL_WEBP} (${(nrmBytes / 1024).toFixed(1)} KB, ${nrmMode})`);
  } finally {
    if (session) await session.close();
    serverProc.kill('SIGTERM');
    await waitProcessExit(serverProc);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('[bake] FAILED:', err);
    process.exitCode = 1;
  });
}
