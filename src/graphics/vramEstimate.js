// @ts-check
/**
 * GPU VRAM texture and render target memory estimation helpers.
 *
 * @module graphics/vramEstimate
 */

import * as THREE from 'three';

function textureBpp(tex) {
  if (tex.format === THREE.DepthFormat) return tex.type === THREE.UnsignedShortType ? 2 : 4;
  if (tex.format === THREE.DepthStencilFormat) return tex.type === THREE.FloatType ? 8 : 4;
  if (tex.type === THREE.UnsignedInt101111Type || tex.internalFormat === 'R11F_G11F_B10F') return 4;
  return channelCount(tex.format) * bytesPerChannel(tex.type);
}

function extractImageDims(img) {
  const w =
    img?.naturalWidth ||
    img?.width ||
    img?.videoWidth ||
    (Array.isArray(img) ? img[0]?.naturalWidth || img[0]?.width : 0) ||
    0;
  const h =
    img?.naturalHeight ||
    img?.height ||
    img?.videoHeight ||
    (Array.isArray(img) ? img[0]?.naturalHeight || img[0]?.height : 0) ||
    0;
  return [w, h];
}

/**
 * Returns the GPU byte width per pixel channel for a Three.js texture data type.
 *
 * @param {number} type - Three.js texture data type constant.
 * @returns {number} Bytes per channel (`1`, `2`, or `4`).
 */
export function bytesPerChannel(type) {
  if (type === THREE.FloatType || type === THREE.UnsignedIntType || type === THREE.IntType) return 4;
  return type === THREE.HalfFloatType || type === THREE.UnsignedShortType || type === THREE.ShortType ? 2 : 1;
}

/**
 * Returns the number of pixel channels for a Three.js texture pixel format.
 *
 * @param {number} format - Three.js texture format constant.
 * @returns {number} Channel count (`1`, `2`, `3`, or `4`).
 */
export function channelCount(format) {
  if (format === THREE.RedFormat || format === THREE.AlphaFormat || format === THREE.DepthFormat) return 1;
  if (format === THREE.RGFormat || format === THREE.DepthStencilFormat) return 2;
  return format === THREE.RGBFormat ? 3 : 4;
}

function sumManualMipPixels(mipmaps, defaultDepth) {
  if (!Array.isArray(mipmaps) || mipmaps.length === 0) return 0;
  let total = 0;
  for (const m of mipmaps) {
    const [mw, mh] = [m?.width || 0, m?.height || 0];
    if (mw > 0 && mh > 0) total += mw * mh * Math.max(1, m?.depth || defaultDepth);
  }
  return total;
}

/**
 * Estimates GPU texture memory footprint (`bytes`) accounting for pixel format, channel type,
 * manual mip storage vs `generateMipmaps` 4/3 factor, 3D depth, and cubemap 6 faces.
 * Supports `img?.naturalWidth` and `img?.naturalHeight` fallbacks.
 *
 * @param {(THREE.Texture & Record<string, any>) | null | undefined} tex - Three.js texture.
 * @returns {number} Estimated VRAM size in bytes (`bytes`).
 */
export function estimateTextureBytes(tex) {
  if (!tex) return 0;
  const [w, h] = extractImageDims(tex.image);
  if (w <= 0 || h <= 0) return 0;
  const bpp = textureBpp(tex);
  const depth = Math.max(1, tex.image?.depth || 1);
  const faces = tex.isCubeTexture ? 6 : 1;
  const hasManualMipStorage =
    (tex.isDataTexture || tex.isCompressedTexture) && Array.isArray(tex.mipmaps) && tex.mipmaps.length > 0;
  const mipPx = hasManualMipStorage ? sumManualMipPixels(tex.mipmaps, depth) : 0;
  if (mipPx > 0) return Math.round(mipPx * bpp * faces);
  return Math.round(w * h * depth * bpp * faces * (tex.generateMipmaps ? 4 / 3 : 1));
}

function estimateRtColorBytes(rt, px, msaa) {
  const textures = Array.isArray(rt.textures) ? rt.textures : rt.texture ? [rt.texture] : [];
  const sampleMul = msaa > 1 ? msaa + 1 : 1;
  let color = 0;
  for (const tex of textures) {
    if (!tex) continue;
    color += Math.round(px * textureBpp(tex) * sampleMul * (tex.generateMipmaps ? 4 / 3 : 1));
  }
  return color;
}

/**
 * Estimates GPU render-target memory footprint (`bytes`) across color, MSAA resolve, mipmaps, and depth buffers.
 *
 * @param {(THREE.WebGLRenderTarget & Record<string, any>) | null | undefined} rt - Three.js render target (2D or cubemap).
 * @returns {{ total: number, color: number, depth: number }} Byte breakdown (`bytes`).
 */
export function estimateRenderTargetBytes(rt) {
  if (!rt || rt.width <= 0 || rt.height <= 0) return { total: 0, color: 0, depth: 0 };
  const px = rt.width * rt.height * (rt.isWebGLCubeRenderTarget ? 6 : 1);
  const msaa = Math.max(1, rt.samples || 0);
  const color = estimateRtColorBytes(rt, px, msaa);
  const dBpp = rt.depthTexture ? textureBpp(rt.depthTexture) : rt.depthBuffer ? 4 : 0;
  const depthMul = rt.depthTexture ? (msaa > 1 ? msaa + 1 : 1) : msaa;
  const depth = Math.round(px * dBpp * depthMul);
  return { total: color + depth, color, depth };
}
