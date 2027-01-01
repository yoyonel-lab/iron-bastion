// @ts-check
/**
 * Alpha-coverage-preserving mipmap generator for cutout foliage impostor atlases.
 * Prevents distant mip levels from eroding thin crowns/fronds by bisecting per-cell
 * alpha scale so the fraction of texels passing `alphaCutoff` matches level 0.
 * @module graphics/coverageMipmaps
 */
import * as THREE from 'three';

/**
 * Validates input dimensions and buffer length for coverage mipmap generation.
 * @param {Uint8Array | Uint8ClampedArray | null | undefined} rgba
 * @param {number} width
 * @param {number} height
 */
function assertValidRgbaInput(rgba, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Invalid mipmap dimensions: ${width}x${height}`);
  }
  const needed = width * height * 4;
  if (!rgba || rgba.length < needed) {
    throw new RangeError(`RGBA buffer too short: got ${rgba?.length ?? 0}, need ${needed}`);
  }
}

/**
 * Computes alpha cutoff coverage fraction inside one rectangular cell on level 0.
 * @param {Uint8Array} rgba
 * @param {number} width
 * @param {number} x0
 * @param {number} x1
 * @param {number} y0
 * @param {number} y1
 * @param {number} cutoffByte
 */
function computeSingleCellCoverage(rgba, width, x0, x1, y0, y1, cutoffByte) {
  let pass = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    let idx = (y * width + x0) * 4 + 3;
    for (let x = x0; x < x1; x++, idx += 4) {
      total++;
      if (rgba[idx] >= cutoffByte) pass++;
    }
  }
  return total > 0 ? pass / total : 0;
}

/**
 * Computes per-cell alpha cutoff coverage fractions on level 0.
 * @param {Uint8Array} rgba
 * @param {number} width
 * @param {number} height
 * @param {number} cols
 * @param {number} rows
 * @param {number} cutoffByte
 */
function computeCellTargetCoverages(rgba, width, height, cols, rows, cutoffByte) {
  const targets = new Float32Array(cols * rows);
  for (let cy = 0; cy < rows; cy++) {
    const y0 = Math.floor((cy * height) / rows);
    const y1 = Math.floor(((cy + 1) * height) / rows);
    for (let cx = 0; cx < cols; cx++) {
      const x0 = Math.floor((cx * width) / cols);
      const x1 = Math.floor(((cx + 1) * width) / cols);
      targets[cy * cols + cx] = computeSingleCellCoverage(rgba, width, x0, x1, y0, y1, cutoffByte);
    }
  }
  return targets;
}

/**
 * Computes a single 2×2 alpha-weighted RGBA downsample texel without crossing cell borders.
 * @param {Uint8Array} src
 * @param {number} w
 * @param {number} sx0
 * @param {number} sx1
 * @param {number} sy0
 * @param {number} sy1
 * @param {Uint8Array} dst
 * @param {number} dstOff
 * @param {Float32Array} rawAlpha
 * @param {number} rawIdx
 */
function downsampleTexel2x2(src, w, sx0, sx1, sy0, sy1, dst, dstOff, rawAlpha, rawIdx) {
  const i00 = (sy0 * w + sx0) * 4;
  const i10 = (sy0 * w + sx1) * 4;
  const i01 = (sy1 * w + sx0) * 4;
  const i11 = (sy1 * w + sx1) * 4;
  const a00 = src[i00 + 3];
  const a10 = src[i10 + 3];
  const a01 = src[i01 + 3];
  const a11 = src[i11 + 3];
  const sumA = a00 + a10 + a01 + a11;
  if (sumA > 0) {
    const invA = 1 / sumA;
    dst[dstOff] = Math.round((src[i00] * a00 + src[i10] * a10 + src[i01] * a01 + src[i11] * a11) * invA);
    dst[dstOff + 1] = Math.round(
      (src[i00 + 1] * a00 + src[i10 + 1] * a10 + src[i01 + 1] * a01 + src[i11 + 1] * a11) * invA
    );
    dst[dstOff + 2] = Math.round(
      (src[i00 + 2] * a00 + src[i10 + 2] * a10 + src[i01 + 2] * a01 + src[i11 + 2] * a11) * invA
    );
  } else {
    dst[dstOff] = Math.round((src[i00] + src[i10] + src[i01] + src[i11]) * 0.25);
    dst[dstOff + 1] = Math.round((src[i00 + 1] + src[i10 + 1] + src[i01 + 1] + src[i11 + 1]) * 0.25);
    dst[dstOff + 2] = Math.round((src[i00 + 2] + src[i10 + 2] + src[i01 + 2] + src[i11 + 2]) * 0.25);
  }
  const avgA = sumA * 0.25;
  rawAlpha[rawIdx] = avgA;
  dst[dstOff + 3] = Math.min(255, Math.round(avgA));
}

/**
 * Evaluates coverage fraction inside a cell rectangle for a candidate alpha scale.
 * @param {Float32Array} rawAlpha
 * @param {number} nw
 * @param {number} x0
 * @param {number} x1
 * @param {number} y0
 * @param {number} y1
 * @param {number} scale
 * @param {number} cutoffByte
 */
function measureScaledCoverage(rawAlpha, nw, x0, x1, y0, y1, scale, cutoffByte) {
  let pass = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    let idx = y * nw + x0;
    for (let x = x0; x < x1; x++, idx++) {
      total++;
      if (Math.min(255, Math.round(rawAlpha[idx] * scale)) >= cutoffByte) pass++;
    }
  }
  return total > 0 ? pass / total : 0;
}

/**
 * Bisects alpha scale in `[0.5, 4.0]` over 10 steps for one cell and writes scaled alpha bytes.
 * @param {Uint8Array} dst
 * @param {Float32Array} rawAlpha
 * @param {number} nw
 * @param {number} x0
 * @param {number} x1
 * @param {number} y0
 * @param {number} y1
 * @param {number} targetCov
 * @param {number} cutoffByte
 */
function rescaleSingleCell(dst, rawAlpha, nw, x0, x1, y0, y1, targetCov, cutoffByte) {
  let lo = 0.5;
  let hi = 4.0;
  for (let step = 0; step < 10; step++) {
    const mid = (lo + hi) * 0.5;
    if (measureScaledCoverage(rawAlpha, nw, x0, x1, y0, y1, mid, cutoffByte) < targetCov) lo = mid;
    else hi = mid;
  }
  const scale = (lo + hi) * 0.5;
  for (let y = y0; y < y1; y++) {
    let idx = y * nw + x0;
    for (let x = x0; x < x1; x++, idx++) {
      dst[idx * 4 + 3] = Math.min(255, Math.round(rawAlpha[idx] * scale));
    }
  }
}

/**
 * Runs 10-step bisection on scale in `[0.5, 4.0]` for each cell to preserve level-0 alpha coverage.
 * @param {Uint8Array} dst
 * @param {Float32Array} rawAlpha
 * @param {number} nw
 * @param {number} nh
 * @param {number} cols
 * @param {number} rows
 * @param {Float32Array} targets
 * @param {number} cutoffByte
 */
function rescaleCellAlphas(dst, rawAlpha, nw, nh, cols, rows, targets, cutoffByte) {
  for (let cy = 0; cy < rows; cy++) {
    const y0 = Math.floor((cy * nh) / rows);
    const y1 = Math.floor(((cy + 1) * nh) / rows);
    for (let cx = 0; cx < cols; cx++) {
      const targetCov = targets[cy * cols + cx];
      if (targetCov <= 0) continue;
      const x0 = Math.floor((cx * nw) / cols);
      const x1 = Math.floor(((cx + 1) * nw) / cols);
      rescaleSingleCell(dst, rawAlpha, nw, x0, x1, y0, y1, targetCov, cutoffByte);
    }
  }
}

/**
 * Downsamples one mip level with alpha-weighted RGB and cell-clamped 2×2 sampling.
 * @param {Uint8Array} src
 * @param {number} w
 * @param {number} h
 * @param {number} cols
 * @param {number} rows
 * @param {Float32Array} targets
 * @param {number} cutoffByte
 */
function buildNextMipLevel(src, w, h, cols, rows, targets, cutoffByte) {
  const nw = Math.max(1, w >> 1);
  const nh = Math.max(1, h >> 1);
  const dst = new Uint8Array(nw * nh * 4);
  const rawAlpha = new Float32Array(nw * nh);
  const stayInCells = w / cols >= 2 && h / rows >= 2;
  const cellW = w / cols;
  const cellH = h / rows;

  for (let oy = 0; oy < nh; oy++) {
    const sy0 = Math.min(h - 1, oy * 2);
    const maxSy = stayInCells ? Math.floor((Math.floor(sy0 / cellH) + 1) * cellH) - 1 : h - 1;
    const sy1 = Math.min(Math.max(sy0, maxSy), sy0 + 1);
    for (let ox = 0; ox < nw; ox++) {
      const sx0 = Math.min(w - 1, ox * 2);
      const maxSx = stayInCells ? Math.floor((Math.floor(sx0 / cellW) + 1) * cellW) - 1 : w - 1;
      const sx1 = Math.min(Math.max(sx0, maxSx), sx0 + 1);
      const rawIdx = oy * nw + ox;
      downsampleTexel2x2(src, w, sx0, sx1, sy0, sy1, dst, rawIdx * 4, rawAlpha, rawIdx);
    }
  }

  if (stayInCells) {
    rescaleCellAlphas(dst, rawAlpha, nw, nh, cols, rows, targets, cutoffByte);
  }
  return { data: dst, width: nw, height: nh };
}

/**
 * Builds a complete alpha-coverage-preserving RGBA mipmap chain down to `1×1`.
 *
 * @param {Uint8Array | Uint8ClampedArray} rgba Source RGBA bytes (row-major, 4 bytes per pixel).
 * @param {number} width Texture width in pixels (`>= 1`).
 * @param {number} height Texture height in pixels (`>= 1`).
 * @param {{ alphaCutoff?: number, cols?: number, rows?: number }} [opts]
 * @returns {Array<{ data: Uint8Array, width: number, height: number }>}
 */
export function buildCoverageMipmapChain(rgba, width, height, opts = {}) {
  assertValidRgbaInput(rgba, width, height);
  const alphaCutoff = opts.alphaCutoff ?? 0.45;
  const cols = Math.max(1, (opts.cols ?? 1) | 0);
  const rows = Math.max(1, (opts.rows ?? 1) | 0);
  const cutoffByte = Math.max(0, Math.min(255, Math.round(alphaCutoff * 255)));

  const level0 = new Uint8Array(rgba.subarray(0, width * height * 4));
  const targets = computeCellTargetCoverages(level0, width, height, cols, rows, cutoffByte);
  /** @type {Array<{ data: Uint8Array, width: number, height: number }>} */
  const chain = [{ data: level0, width, height }];

  let cur = chain[0];
  while (cur.width > 1 || cur.height > 1) {
    cur = buildNextMipLevel(cur.data, cur.width, cur.height, cols, rows, targets, cutoffByte);
    chain.push(cur);
  }
  return chain;
}

/**
 * Extracts RGBA pixel data from an image via `OffscreenCanvas` or `document.createElement('canvas')`.
 * @param {any} img
 * @param {number} width
 * @param {number} height
 * @returns {Uint8ClampedArray | null}
 */
function defaultExtractRgba(img, width, height) {
  let canvas = null;
  if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(width, height);
  } else if (typeof document !== 'undefined') {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  }
  if (!canvas) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

/**
 * Upgrades a source `THREE.Texture` into a `THREE.DataTexture` with explicit
 * alpha-coverage-preserving mipmaps. Returns `null` when no image/canvas API is available.
 *
 * @param {THREE.Texture | null | undefined} srcTex
 * @param {{
 *   alphaCutoff?: number,
 *   cols?: number,
 *   rows?: number,
 *   extractRgba?: (img: any, width: number, height: number) => Uint8Array | Uint8ClampedArray | null,
 * }} [opts]
 * @returns {THREE.DataTexture | null}
 */
export function upgradeTextureWithCoverageMipmaps(srcTex, opts = {}) {
  const img = srcTex?.image;
  if (!img) return null;
  const width = img.naturalWidth || img.width || 0;
  const height = img.naturalHeight || img.height || 0;
  if (!(width >= 1 && height >= 1)) return null;

  const extractor = opts.extractRgba ?? defaultExtractRgba;
  const rgba = extractor(img, width, height);
  if (!rgba) return null;

  const mips = buildCoverageMipmapChain(rgba, width, height, opts);
  const tex = new THREE.DataTexture(mips[0].data, width, height, THREE.RGBAFormat);
  tex.mipmaps = mips;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.colorSpace = srcTex.colorSpace;
  tex.wrapS = srcTex.wrapS;
  tex.wrapT = srcTex.wrapT;
  tex.minFilter = srcTex.minFilter;
  tex.magFilter = srcTex.magFilter;
  tex.anisotropy = srcTex.anisotropy;
  tex.needsUpdate = true;
  return tex;
}
