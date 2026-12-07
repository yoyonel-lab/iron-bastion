import { isCoarsePointer, isGeckoEngine } from './device.js';

/**
 * Pure GPU architecture classifier & runtime policy table (zero Three.js, zero DOM mutation).
 * Distinguishes Mobile TBDR (Mali/Adreno/PowerVR/Brave-masked Android), Desktop iGPU (Intel Iris Xe,
 * Radeon Vega/RDNA iGPU, Apple base M-series), Discrete dGPU (NVIDIA RTX/GTX, AMD RX, Apple Pro/Max),
 * and Software rasterizers (SwiftShader/llvmpipe) to drive hardware-optimal rendering paths.
 */

export const GPU_PROFILE = Object.freeze({
  TBDR_MOBILE: 'TBDR_MOBILE',
  IGPU_LEGACY: 'IGPU_LEGACY',
  IGPU_DESKTOP: 'IGPU_DESKTOP',
  DGPU_DESKTOP: 'DGPU_DESKTOP',
  SOFTWARE: 'SOFTWARE',
});

const OVERRIDE_ALIASES = Object.freeze({
  tbdr: GPU_PROFILE.TBDR_MOBILE,
  tbdr_mobile: GPU_PROFILE.TBDR_MOBILE,
  mobile: GPU_PROFILE.TBDR_MOBILE,
  mali: GPU_PROFILE.TBDR_MOBILE,
  legacy: GPU_PROFILE.IGPU_LEGACY,
  igpu_legacy: GPU_PROFILE.IGPU_LEGACY,
  hd3000: GPU_PROFILE.IGPU_LEGACY,
  retro: GPU_PROFILE.IGPU_LEGACY,
  igpu: GPU_PROFILE.IGPU_DESKTOP,
  igpu_desktop: GPU_PROFILE.IGPU_DESKTOP,
  iris: GPU_PROFILE.IGPU_DESKTOP,
  dgpu: GPU_PROFILE.DGPU_DESKTOP,
  dgpu_desktop: GPU_PROFILE.DGPU_DESKTOP,
  desktop: GPU_PROFILE.DGPU_DESKTOP,
  software: GPU_PROFILE.SOFTWARE,
  sw: GPU_PROFILE.SOFTWARE,
});

export const GPU_PROFILE_POLICIES = Object.freeze({
  [GPU_PROFILE.TBDR_MOBILE]: Object.freeze({
    id: GPU_PROFILE.TBDR_MOBILE,
    architecture: 'tbdr',
    label: 'Mobile TBDR',
    defaultPreset: 'MOBILE',
    bloomPolicy: 'kawase-non-ultra',
    maxAnisotropy: 1,
    pmremSize: 64,
    allowHdrMsaaWithoutRTT: false,
    waterReflectionHalfRateNonUltra: true,
    preferredHighAa: Object.freeze({ msaa: 0, fxaa: true, specularAA: true }),
  }),
  [GPU_PROFILE.IGPU_LEGACY]: Object.freeze({
    id: GPU_PROFILE.IGPU_LEGACY,
    architecture: 'imr',
    label: 'Legacy iGPU',
    defaultPreset: 'LEGACY',
    bloomPolicy: 'kawase-non-ultra',
    directBackbuffer: false,
    minDrsScale: 55,
    maxInternalHeight: 504,
    maxAnisotropy: 1,
    pmremSize: 64,
    allowHdrMsaaWithoutRTT: false,
    waterReflectionHalfRateNonUltra: true,
    preferredHighAa: Object.freeze({ msaa: 0, fxaa: true, specularAA: true }),
  }),
  [GPU_PROFILE.IGPU_DESKTOP]: Object.freeze({
    id: GPU_PROFILE.IGPU_DESKTOP,
    architecture: 'imr',
    label: 'Desktop iGPU',
    defaultPreset: 'HIGH',
    bloomPolicy: 'unreal',
    maxAnisotropy: 8,
    pmremSize: 256,
    allowHdrMsaaWithoutRTT: true,
    waterReflectionHalfRateNonUltra: true,
    preferredHighAa: Object.freeze({ msaa: 0, fxaa: true, specularAA: true }),
  }),
  [GPU_PROFILE.DGPU_DESKTOP]: Object.freeze({
    id: GPU_PROFILE.DGPU_DESKTOP,
    architecture: 'imr',
    label: 'Desktop dGPU',
    defaultPreset: 'ULTRA',
    bloomPolicy: 'unreal',
    maxAnisotropy: 16,
    pmremSize: 256,
    allowHdrMsaaWithoutRTT: true,
    waterReflectionHalfRateNonUltra: false,
    preferredHighAa: Object.freeze({ msaa: 4, fxaa: false, specularAA: true }),
  }),
  [GPU_PROFILE.SOFTWARE]: Object.freeze({
    id: GPU_PROFILE.SOFTWARE,
    architecture: 'software',
    label: 'Software Rasterizer',
    defaultPreset: 'PERFORMANCE',
    bloomPolicy: 'fast',
    maxAnisotropy: 1,
    pmremSize: 64,
    allowHdrMsaaWithoutRTT: false,
    waterReflectionHalfRateNonUltra: false,
    preferredHighAa: Object.freeze({ msaa: 0, fxaa: false, specularAA: true }),
  }),
});

const RENDERER_RULES = Object.freeze([
  {
    re: /swiftshader|llvmpipe|softpipe|microsoft basic render|software rasterizer/i,
    id: GPU_PROFILE.SOFTWARE,
    architecture: 'software',
    family: 'software',
  },
  { re: /\b(mali|immortalis)\b/i, id: GPU_PROFILE.TBDR_MOBILE, architecture: 'tbdr', family: 'mali' },
  { re: /\badreno\b/i, id: GPU_PROFILE.TBDR_MOBILE, architecture: 'tbdr', family: 'adreno' },
  { re: /\bpowervr\b/i, id: GPU_PROFILE.TBDR_MOBILE, architecture: 'tbdr', family: 'powervr' },
  {
    re: /\b(maleoon|xclipse|tegra)\b|apple gpu/i,
    id: GPU_PROFILE.TBDR_MOBILE,
    architecture: 'tbdr',
    family: 'mobile-tbdr',
  },
  {
    re: /\bapple\s+m\d+\s+(pro|max|ultra)\b/i,
    id: GPU_PROFILE.DGPU_DESKTOP,
    architecture: 'tbdr',
    family: 'apple-silicon',
  },
  { re: /\bapple\s+m\d/i, id: GPU_PROFILE.IGPU_DESKTOP, architecture: 'tbdr', family: 'apple-silicon' },
  {
    re: /\b(nvidia|geforce|rtx|gtx|quadro)\b/i,
    id: GPU_PROFILE.DGPU_DESKTOP,
    architecture: 'imr',
    family: 'nvidia',
  },
  {
    re: /\barc(?:\s*\(tm\))?\s+[ab]\d{3}\b/i,
    id: GPU_PROFILE.DGPU_DESKTOP,
    architecture: 'imr',
    family: 'intel-arc',
  },
  {
    re: /\b(radeon\s+rx|radeon\s+pro|firepro)\b/i,
    id: GPU_PROFILE.DGPU_DESKTOP,
    architecture: 'imr',
    family: 'amd-dgpu',
  },
  {
    re: /\b(?:intel(?:\(r\))?\s+hd\s+graphics\b.*\b(?:snb|ivb|hsw|bdw|byt|chv)\b|intel(?:\(r\))?\s+hd\s+graphics\s+(?:2000|2500|3000|4000|4200|4400|4600|5000|5100|5200|5300|5500|5600|p3000|p4000|p4600)\b|intel(?:\(r\))?\s+gma\b)/i,
    id: GPU_PROFILE.IGPU_LEGACY,
    architecture: 'imr',
    family: 'intel-legacy-igpu',
  },
  {
    re: /\b(intel|iris|uhd|hd\s+graphics)\b/i,
    id: GPU_PROFILE.IGPU_DESKTOP,
    architecture: 'imr',
    family: 'intel-igpu',
  },
  {
    re: /\b(radeon\s*\(tm\)\s*graphics|radeon\s+\d{3}m|vega\s*\d+)\b/i,
    id: GPU_PROFILE.IGPU_DESKTOP,
    architecture: 'imr',
    family: 'amd-igpu',
  },
]);

const AA_URL_MAP = Object.freeze({
  off: Object.freeze({ msaa: 0, fxaa: false, specularAA: false }),
  none: Object.freeze({ msaa: 0, fxaa: false, specularAA: false }),
  spec: Object.freeze({ msaa: 0, fxaa: false, specularAA: true }),
  fxaa: Object.freeze({ msaa: 0, fxaa: true, specularAA: true }),
  msaa2: Object.freeze({ msaa: 2, fxaa: false, specularAA: true }),
  msaa4: Object.freeze({ msaa: 4, fxaa: false, specularAA: true }),
});

/** Normalizes a URL or settings override string to a valid GPU_PROFILE id, or null if auto/invalid. */
export function normalizeGpuProfileOverride(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  if (!key || key === 'auto') return null;
  return OVERRIDE_ALIASES[key] || null;
}

function classifyByRendererString(renderer) {
  const r = typeof renderer === 'string' ? renderer.trim() : '';
  if (!r || r.toLowerCase() === 'brave') return null;
  for (let i = 0; i < RENDERER_RULES.length; i++) {
    const rule = RENDERER_RULES[i];
    if (rule.re.test(r)) return { id: rule.id, architecture: rule.architecture, family: rule.family };
  }
  return null;
}

function normalizeSampleList(samplesRGBA16F, maxSamples) {
  if (Array.isArray(samplesRGBA16F) && samplesRGBA16F.length > 0) {
    return Object.freeze(
      [...new Set(samplesRGBA16F.map((n) => Number(n) | 0).filter((n) => n > 0))].sort((a, b) => b - a)
    );
  }
  return (Number(maxSamples) | 0) >= 4 ? Object.freeze([4]) : Object.freeze([]);
}

function resolveMatch(renderer, overrideId, coarse, maxSamples, hasTimerQuery) {
  if (overrideId) {
    return {
      match: { id: overrideId, architecture: GPU_PROFILE_POLICIES[overrideId].architecture, family: 'override' },
      source: 'override',
    };
  }
  const byRenderer = classifyByRendererString(renderer);
  if (byRenderer) return { match: byRenderer, source: 'renderer' };
  const isMaskedMobile = coarse || (maxSamples > 0 && maxSamples <= 4 && !hasTimerQuery);
  return {
    match: isMaskedMobile
      ? { id: GPU_PROFILE.TBDR_MOBILE, architecture: 'tbdr', family: 'masked-mobile' }
      : { id: GPU_PROFILE.IGPU_DESKTOP, architecture: 'imr', family: 'generic-desktop' },
    source: 'heuristic',
  };
}

/**
 * Classifies runtime GPU architecture from WebGL2 capabilities + optional override.
 * Resilient to Brave Shields renderer masking via capability heuristics (MAX_SAMPLES, coarse pointer).
 */
export function detectGpuProfile(caps = {}) {
  const overrideId = normalizeGpuProfileOverride(caps.override);
  const renderer = typeof caps.renderer === 'string' ? caps.renderer : '';
  const maxSamples = Math.max(0, Number(caps.maxSamples) | 0);
  const samplesRGBA16F = normalizeSampleList(caps.samplesRGBA16F, maxSamples);
  const hasMultisampledRTT = Boolean(caps.hasMultisampledRTT);
  const hasTimerQuery = Boolean(caps.hasTimerQuery);
  const { match, source } = resolveMatch(
    renderer,
    overrideId,
    Boolean(caps.isCoarsePointer),
    maxSamples,
    hasTimerQuery
  );
  const policy = GPU_PROFILE_POLICIES[match.id];

  return Object.freeze({
    id: match.id,
    architecture: match.architecture,
    family: match.family,
    source,
    label: policy.label,
    renderer,
    maxSamples,
    samplesRGBA16F,
    hasMultisampledRTT,
    hasTimerQuery,
    policy,
  });
}

/**
 * Snaps a requested HDR MSAA sample count to a sample count natively supported by the GPU's
 * `RGBA16F` renderbuffer (e.g., requesting 2x on Mali-G610 `[4]` snaps to 4x; on Iris Xe `[16,8,4,2]` stays 2x).
 */
export function resolveSupportedMsaaSamples(requestedSamples, gpuProfile = null) {
  const req = Math.max(0, Number.parseInt(requestedSamples, 10) || 0);
  if (req <= 0) return 0;
  const list = gpuProfile?.samplesRGBA16F;
  if (!Array.isArray(list) || list.length === 0 || list.includes(req)) return req;
  const ascending = [...list].sort((a, b) => a - b);
  return ascending.find((s) => s >= req) ?? ascending[ascending.length - 1];
}

/**
 * Resolves effective HDR MSAA samples after GPU architecture policy enforcement:
 * coerces off-tile MSAA to 0 on TBDR/Software GPUs lacking `WEBGL_multisampled_render_to_texture`
 * so ULTRA presets stay zero-reallocation DRS and avoid mobile bandwidth collapse.
 */
export function resolveEffectiveMsaaSamples(settings, gpuProfile = null) {
  const req = Math.max(0, Number.parseInt(settings?.msaa, 10) || 0);
  if (req <= 0) return 0;
  if (gpuProfile?.policy?.allowHdrMsaaWithoutRTT === false && !gpuProfile.hasMultisampledRTT) {
    return 0;
  }
  return resolveSupportedMsaaSamples(req, gpuProfile);
}

/** Returns true when requested MSAA was coerced to 0 by GPU policy and FXAA should automatically compensate. */
export function shouldFallbackFxaaForMsaa(settings, gpuProfile = null) {
  const req = Math.max(0, Number.parseInt(settings?.msaa, 10) || 0);
  return req > 0 && resolveEffectiveMsaaSamples(settings, gpuProfile) === 0;
}

/** Resolves the effective texture anisotropy cap for the active GPU profile and hardware limit. */
export function resolveAnisotropyForProfile(gpuProfile, hwMaxAnisotropy = 8) {
  const cap = gpuProfile?.policy?.maxAnisotropy ?? 8;
  const hw = Math.max(1, Number(hwMaxAnisotropy) | 0);
  return Math.max(1, Math.min(cap, hw));
}

/** Parses an explicit `?aa=` URL override (`off`, `fxaa`, `msaa2`, `msaa4`, `spec`). */
export function parseAaUrlOverride(raw) {
  if (typeof raw !== 'string') return null;
  return AA_URL_MAP[raw.trim().toLowerCase()] || null;
}

function safeCall(fn, fallback) {
  try {
    return fn();
  } catch (_) {
    return fallback;
  }
}

function readRendererString(gl, nav) {
  if (isGeckoEngine({ navigator: nav })) {
    return String(gl.getParameter?.(gl.RENDERER) || '');
  }
  const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
  return String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '' : gl.getParameter?.(gl.RENDERER) || '');
}

function readRgba16fSamples(gl) {
  if (typeof gl.getInternalformatParameter !== 'function' || !gl.RENDERBUFFER || !gl.RGBA16F || !gl.SAMPLES) {
    return [];
  }
  const arr = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
  return arr && arr.length > 0 ? Array.from(arr) : [];
}

function readGpuOverrideFromUrl(win) {
  const search = win?.location?.search || '';
  return search ? new URLSearchParams(search).get('gpuProfile') : null;
}

/** Extracts a concise human-readable GPU name from an ANGLE/WebGL renderer string. */
export function formatGpuRendererShort(gpuProfile) {
  const raw = typeof gpuProfile?.renderer === 'string' ? gpuProfile.renderer.trim() : '';
  if (!raw || raw.toLowerCase() === 'brave') {
    return gpuProfile?.source === 'override'
      ? `Override (${gpuProfile.label})`
      : `Masked GPU (${gpuProfile?.label || 'Auto'})`;
  }
  const clean = raw.replace(/\(R\)|\(TM\)/gi, '').replace(/\s*\(0x[0-9a-f]+\)/gi, '');
  const vkIdx = clean.search(/Vulkan\s+[\d.]+\s+\(/i);
  let name = clean;
  if (vkIdx >= 0) {
    const start = clean.indexOf('(', vkIdx) + 1;
    let depth = 1;
    let end = start;
    while (end < clean.length && depth > 0) {
      if (clean[end] === '(') depth++;
      else if (clean[end] === ')') depth--;
      end++;
    }
    name = clean.slice(start, end - 1);
  } else if (/^ANGLE\s*\(/i.test(clean)) {
    const parts = clean
      .replace(/^ANGLE\s*\(/i, '')
      .replace(/\)\s*$/, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    name = parts.length >= 2 ? `${parts[0]} ${parts[1]}` : parts[0] || clean;
  }
  return name.replace(/\s{2,}/g, ' ').trim();
}

function formatBloomShort(bloomMode) {
  if (bloomMode === 'kawase') return 'Kawase 2-RT';
  if (bloomMode === 'unreal') return 'Unreal 5-Mip';
  if (bloomMode === 'fast') return 'Fast 0-RT';
  return 'Off';
}

function formatAaShort(settings, effMsaa) {
  const parts = [];
  if (effMsaa > 0) parts.push(`MSAA ${effMsaa}×`);
  if (settings?.fxaa) parts.push('FXAA');
  if (settings?.specularAA !== false) parts.push('SpecAA');
  return parts.length > 0 ? parts.join(' + ') : 'Off';
}

function pickGpuWarning(settings, gpuProfile, effMsaa, bloomMode) {
  const reqMsaa = Math.max(0, Number.parseInt(settings?.msaa, 10) || 0);
  if (gpuProfile.id === GPU_PROFILE.TBDR_MOBILE && reqMsaa > 0 && !gpuProfile.hasMultisampledRTT) {
    return 'MSAA HDR hors-tuile sur TBDR (+40–80 Mo VRAM) — FXAA + Specular AA recommandé';
  }
  if (gpuProfile.id === GPU_PROFILE.IGPU_LEGACY) {
    if (reqMsaa > 0 || bloomMode === 'unreal' || settings?.preset === 'HIGH' || settings?.preset === 'ULTRA') {
      return 'iGPU Legacy détecté (Gen6–8) — preset LEGACY (Kawase 2-RT + DRS 40%) recommandé';
    }
    return null;
  }
  if (gpuProfile.id === GPU_PROFILE.IGPU_DESKTOP && reqMsaa > 0) {
    return 'MSAA HDR coûteux sur iGPU (-30% FPS mesuré) — FXAA + Specular AA recommandé';
  }
  if (gpuProfile.id === GPU_PROFILE.SOFTWARE && (reqMsaa > 0 || bloomMode === 'unreal')) {
    return 'Rasterizer logiciel — preset PERFORMANCE + Bloom Fast 0-RT recommandé';
  }
  if (reqMsaa > 0 && effMsaa > 0 && effMsaa !== reqMsaa) {
    return `MSAA ${reqMsaa}× non natif sur ce GPU → résolu en ${effMsaa}×`;
  }
  if (reqMsaa === 0 && !settings?.fxaa && settings?.specularAA === false) {
    return 'Anti-aliasing désactivé — active FXAA ou Specular AA contre le shimmer';
  }
  return null;
}

/**
 * Evaluates live settings against the detected GPU architecture policy for F3 → GRAPHICS UI.
 */
export function evaluateGpuSettingsAdvice(settings, gpuProfile, { effectiveMsaa = null, bloomMode = '' } = {}) {
  if (!gpuProfile?.policy) {
    return { level: 'ok', gpuName: 'WebGL2', summary: '', message: '', recommendedPreset: 'HIGH' };
  }
  const reqMsaa = Math.max(0, Number.parseInt(settings?.msaa, 10) || 0);
  const effMsaa = effectiveMsaa ?? resolveSupportedMsaaSamples(reqMsaa, gpuProfile);
  const pol = gpuProfile.policy;
  const gpuName = formatGpuRendererShort(gpuProfile);
  const summary = `Bloom: ${formatBloomShort(bloomMode)} · AA: ${formatAaShort(settings, effMsaa)} · Aniso: ${pol.maxAnisotropy}× · PMREM: ${pol.pmremSize}`;
  const warn = pickGpuWarning(settings, gpuProfile, effMsaa, bloomMode);
  return {
    level: warn ? 'warn' : 'ok',
    gpuName,
    summary,
    message: warn || `Optimal pour ${pol.label} (preset recommandé : ${pol.defaultPreset})`,
    recommendedPreset: pol.defaultPreset,
  };
}

/** Probes live WebGL2 capabilities from a context without throwing in headless/mocked environments. */
export function probeWebGLGpuProfile(gl, win = globalThis.window, nav = globalThis.navigator) {
  return detectGpuProfile({
    renderer: gl ? safeCall(() => readRendererString(gl, nav), '') : '',
    maxSamples: gl ? safeCall(() => Number(gl.getParameter?.(gl.MAX_SAMPLES)) || 0, 0) : 0,
    samplesRGBA16F: gl ? safeCall(() => readRgba16fSamples(gl), []) : [],
    hasMultisampledRTT: gl
      ? safeCall(() => Boolean(gl.getExtension?.('WEBGL_multisampled_render_to_texture')), false)
      : false,
    hasTimerQuery: gl
      ? safeCall(() => Boolean(gl.getExtension?.('EXT_disjoint_timer_query_webgl2')), false)
      : false,
    isCoarsePointer: isCoarsePointer(win),
    deviceMemory: nav?.deviceMemory ?? null,
    override: safeCall(() => readGpuOverrideFromUrl(win), null),
  });
}
