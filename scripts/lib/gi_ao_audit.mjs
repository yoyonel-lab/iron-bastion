/**
 * Empirical 2×2 factorial GI × AO double-occlusion analyzer (`m7` / `scripts/probe_gi.mjs`).
 * Extracts PBR cavity masks directly from the `uAoDebug=1` grayscale pass (rejecting sky/water/HUD)
 * and quantifies dark-tail crush, chroma preservation, and multiplicative double-occlusion ratios
 * across `(GI Off/2B) × (AO Off/Full)`.
 */

export const GI_AO_AUDIT_SPEC = Object.freeze({
  aoGrayNeutralTolerance: 6,
  aoCavityGrayMax: 195,
  aoDeepCavityGrayMax: 155,
  aoFloorGrayMin: 20,
  crushedBlackLuma: 15,
  maxCrushedBlackDeltaPp: 5.0,
  minCavityP10Luma: 14.0,
  p10SingleDropFactor: 0.85,
  minDoubleOccRatio: 0.72,
  minMaskPixels: 50,
  p10Quantile: 0.1,
});

function lumaAt(rgba, idx) {
  const o = idx * 4;
  return 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2];
}

function chromaAt(rgba, idx) {
  const o = idx * 4;
  const r = rgba[o];
  const g = rgba[o + 1];
  const b = rgba[o + 2];
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function isNeutralPbrAoPixel(aoDebugRgba, idx) {
  const o = idx * 4;
  const r = aoDebugRgba[o];
  const g = aoDebugRgba[o + 1];
  const b = aoDebugRgba[o + 2];
  const tol = GI_AO_AUDIT_SPEC.aoGrayNeutralTolerance;
  if (Math.abs(r - g) > tol || Math.abs(g - b) > tol || Math.abs(r - b) > tol) return -1;
  return (r + g + b) / 3;
}

function collectMaskIndices(aoDebugRgba, pixelCount, maxGray) {
  const indices = [];
  for (let i = 0; i < pixelCount; i++) {
    const gray = isNeutralPbrAoPixel(aoDebugRgba, i);
    if (gray >= GI_AO_AUDIT_SPEC.aoFloorGrayMin && gray <= maxGray) indices.push(i);
  }
  return indices;
}

function summarizeRegion(rgba, indices) {
  const n = indices.length;
  if (n === 0) return { meanLuma: 0, p10Luma: 0, crushedBlackPct: 0, meanChroma: 0 };
  const lumas = new Float32Array(n);
  let sumL = 0;
  let sumC = 0;
  let crushed = 0;
  for (let k = 0; k < n; k++) {
    const idx = indices[k];
    const l = lumaAt(rgba, idx);
    lumas[k] = l;
    sumL += l;
    sumC += chromaAt(rgba, idx);
    if (l < GI_AO_AUDIT_SPEC.crushedBlackLuma) crushed++;
  }
  lumas.sort();
  const p10 = lumas[Math.min(n - 1, Math.floor(n * GI_AO_AUDIT_SPEC.p10Quantile))];
  return {
    meanLuma: +(sumL / n).toFixed(2),
    p10Luma: +p10.toFixed(2),
    crushedBlackPct: +((crushed / n) * 100).toFixed(2),
    meanChroma: +(sumC / n).toFixed(2),
  };
}

function buildZoneMetrics(quad, indices, totalPixels) {
  const off = summarizeRegion(quad.off, indices);
  const aoOnly = summarizeRegion(quad.aoOnly, indices);
  const giOnly = summarizeRegion(quad.giOnly, indices);
  const giAo = summarizeRegion(quad.giAo, indices);

  const safeDiv = (num, den) => (den > 1e-3 ? +(num / den).toFixed(3) : 1.0);
  const aoAtten = safeDiv(aoOnly.meanLuma, off.meanLuma);
  const giAtten = safeDiv(giOnly.meanLuma, off.meanLuma);
  const jointAtten = safeDiv(giAo.meanLuma, off.meanLuma);
  const minSingleLuma = Math.min(aoOnly.meanLuma, giOnly.meanLuma);
  const doubleOcclusionRatio = safeDiv(giAo.meanLuma, minSingleLuma);
  const crushedDeltaVsAoPp = +(giAo.crushedBlackPct - aoOnly.crushedBlackPct).toFixed(2);
  const crushedDeltaVsGiPp = +(giAo.crushedBlackPct - giOnly.crushedBlackPct).toFixed(2);

  const hasEnough = indices.length >= GI_AO_AUDIT_SPEC.minMaskPixels;
  const crushedBreach =
    crushedDeltaVsAoPp > GI_AO_AUDIT_SPEC.maxCrushedBlackDeltaPp &&
    crushedDeltaVsGiPp > GI_AO_AUDIT_SPEC.maxCrushedBlackDeltaPp;
  const p10Breach =
    giAo.p10Luma < GI_AO_AUDIT_SPEC.minCavityP10Luma &&
    giAo.p10Luma < Math.min(aoOnly.p10Luma, giOnly.p10Luma) * GI_AO_AUDIT_SPEC.p10SingleDropFactor;
  const ratioBreach = doubleOcclusionRatio < GI_AO_AUDIT_SPEC.minDoubleOccRatio;
  const excessDoubleOcclusion = hasEnough && (crushedBreach || p10Breach || ratioBreach);

  return {
    pixelCount: indices.length,
    coveragePct: +((indices.length / Math.max(1, totalPixels)) * 100).toFixed(2),
    meanLuma: { off: off.meanLuma, aoOnly: aoOnly.meanLuma, giOnly: giOnly.meanLuma, giAo: giAo.meanLuma },
    p10Luma: { off: off.p10Luma, aoOnly: aoOnly.p10Luma, giOnly: giOnly.p10Luma, giAo: giAo.p10Luma },
    crushedBlackPct: {
      off: off.crushedBlackPct,
      aoOnly: aoOnly.crushedBlackPct,
      giOnly: giOnly.crushedBlackPct,
      giAo: giAo.crushedBlackPct,
      deltaVsAoOnlyPp: crushedDeltaVsAoPp,
      deltaVsGiOnlyPp: crushedDeltaVsGiPp,
    },
    meanChroma: {
      off: off.meanChroma,
      aoOnly: aoOnly.meanChroma,
      giOnly: giOnly.meanChroma,
      giAo: giAo.meanChroma,
    },
    attenuation: { aoAtten, giAtten, jointAtten, doubleOcclusionRatio },
    breaches: { crushedBreach, p10Breach, ratioBreach },
    excessDoubleOcclusion,
  };
}

/**
 * Evaluates a 2×2 factorial capture quad (`off`, `aoOnly`, `giOnly`, `giAo`) masked by `aoDebug`
 * across cavity (`AO < 0.76`), deep cavity (`AO < 0.61`), and full-frame regions.
 */
export function analyzeGiAoQuad({ off, aoOnly, giOnly, giAo, aoDebug, width, height }) {
  const totalPixels = width * height;
  const allIndices = Array.from({ length: totalPixels }, (_, i) => i);
  const cavityIndices = collectMaskIndices(aoDebug, totalPixels, GI_AO_AUDIT_SPEC.aoCavityGrayMax);
  const deepCavityIndices = collectMaskIndices(aoDebug, totalPixels, GI_AO_AUDIT_SPEC.aoDeepCavityGrayMax);

  const quad = { off, aoOnly, giOnly, giAo };
  const cavity = buildZoneMetrics(quad, cavityIndices, totalPixels);
  const deepCavity = buildZoneMetrics(quad, deepCavityIndices, totalPixels);
  const fullFrame = buildZoneMetrics(quad, allIndices, totalPixels);

  return {
    cavity,
    deepCavity,
    fullFrame,
    excessDoubleOcclusion: cavity.excessDoubleOcclusion,
  };
}
