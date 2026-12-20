// @ts-check
import { isCoarsePointer, isGeckoEngine } from './device.js';

export const GPU_PROFILE = Object.freeze({
  TBDR_MOBILE: 'TBDR_MOBILE',
  IGPU_DESKTOP: 'IGPU_DESKTOP',
  DGPU_DESKTOP: 'DGPU_DESKTOP',
  SOFTWARE: 'SOFTWARE',
});
const G = GPU_PROFILE;
const OVERRIDE_ALIASES = Object.freeze(
  Object.fromEntries(
    [
      ['tbdr,tbdr_mobile,mobile,mali', G.TBDR_MOBILE],
      ['igpu,igpu_desktop,iris', G.IGPU_DESKTOP],
      ['dgpu,dgpu_desktop,desktop', G.DGPU_DESKTOP],
      ['software,sw', G.SOFTWARE],
    ].flatMap(([ks, v]) => ks.split(',').map((k) => [k, v]))
  )
);
const aa = (msaa, fxaa, specularAA) => Object.freeze({ msaa, fxaa, specularAA });
const POL_KEYS =
  'id,architecture,label,defaultPreset,bloomPolicy,maxAnisotropy,pmremSize,allowHdrMsaaWithoutRTT,waterReflectionHalfRateNonUltra,preferredHighAa'.split(
    ','
  );
const mkPol = (...vals) => Object.freeze(Object.fromEntries(POL_KEYS.map((k, i) => [k, vals[i]])));

export const GPU_PROFILE_POLICIES = Object.freeze({
  [G.TBDR_MOBILE]: mkPol(
    G.TBDR_MOBILE,
    'tbdr',
    'Mobile TBDR',
    'MOBILE',
    'kawase-non-ultra',
    1,
    64,
    false,
    true,
    aa(0, true, true)
  ),
  [G.IGPU_DESKTOP]: mkPol(
    G.IGPU_DESKTOP,
    'imr',
    'Desktop iGPU',
    'HIGH',
    'kawase-non-ultra',
    8,
    64,
    true,
    true,
    aa(0, true, true)
  ),
  [G.DGPU_DESKTOP]: mkPol(
    G.DGPU_DESKTOP,
    'imr',
    'Desktop dGPU',
    'ULTRA',
    'unreal',
    16,
    256,
    true,
    false,
    aa(4, false, true)
  ),
  [G.SOFTWARE]: mkPol(
    G.SOFTWARE,
    'software',
    'Software Rasterizer',
    'PERFORMANCE',
    'fast',
    1,
    64,
    false,
    false,
    aa(0, false, true)
  ),
});

/** @type {readonly [RegExp, string, string, string][]} */
const RENDERER_RULES = [
  [
    /swiftshader|llvmpipe|softpipe|microsoft basic render|software rasterizer/i,
    G.SOFTWARE,
    'software',
    'software',
  ],
  [/\b(mali|immortalis)\b/i, G.TBDR_MOBILE, 'tbdr', 'mali'],
  [/\badreno\b/i, G.TBDR_MOBILE, 'tbdr', 'adreno'],
  [/\bpowervr\b/i, G.TBDR_MOBILE, 'tbdr', 'powervr'],
  [/\b(maleoon|xclipse|tegra)\b|apple gpu/i, G.TBDR_MOBILE, 'tbdr', 'mobile-tbdr'],
  [/\bapple\s+m\d+\s+(pro|max|ultra)\b/i, G.DGPU_DESKTOP, 'tbdr', 'apple-silicon'],
  [/\bapple\s+m\d/i, G.IGPU_DESKTOP, 'tbdr', 'apple-silicon'],
  [/\b(nvidia|geforce|rtx|gtx|quadro)\b/i, G.DGPU_DESKTOP, 'imr', 'nvidia'],
  [/\barc(?:\s*\(tm\))?\s+[ab]\d{3}\b/i, G.DGPU_DESKTOP, 'imr', 'intel-arc'],
  [/\b(radeon\s+rx|radeon\s+pro|firepro)\b/i, G.DGPU_DESKTOP, 'imr', 'amd-dgpu'],
  [/\b(intel|iris|uhd|hd\s+graphics)\b/i, G.IGPU_DESKTOP, 'imr', 'intel-igpu'],
  [/\b(radeon\s*\(tm\)\s*graphics|radeon\s+\d{3}m|vega\s*\d+)\b/i, G.IGPU_DESKTOP, 'imr', 'amd-igpu'],
];
const AA_URL_MAP = Object.freeze({
  off: aa(0, false, false),
  none: aa(0, false, false),
  spec: aa(0, false, true),
  fxaa: aa(0, true, true),
  msaa2: aa(2, false, true),
  msaa4: aa(4, false, true),
});
const BLOOM_LABELS = { kawase: 'Kawase 2-RT', unreal: 'Unreal 5-Mip', fast: 'Fast 0-RT' };
const posInt = (v) => Math.max(0, Number.parseInt(v, 10) || 0);

export const normalizeGpuProfileOverride = (raw) => {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return !key || key === 'auto' ? null : OVERRIDE_ALIASES[key] || null;
};

function resolveMatch(renderer, overrideId, coarse, maxSamples, hasTimerQuery) {
  if (overrideId)
    return {
      match: { id: overrideId, architecture: GPU_PROFILE_POLICIES[overrideId].architecture, family: 'override' },
      source: 'override',
    };
  const r = typeof renderer === 'string' ? renderer.trim() : '';
  if (r && r.toLowerCase() !== 'brave') {
    for (const [re, id, architecture, family] of RENDERER_RULES)
      if (re.test(r)) return { match: { id, architecture, family }, source: 'renderer' };
  }
  const mobile = coarse || (maxSamples > 0 && maxSamples <= 4 && !hasTimerQuery);
  return {
    match: mobile
      ? { id: G.TBDR_MOBILE, architecture: 'tbdr', family: 'masked-mobile' }
      : { id: G.IGPU_DESKTOP, architecture: 'imr', family: 'generic-desktop' },
    source: 'heuristic',
  };
}

export function detectGpuProfile(caps = {}) {
  const renderer = typeof caps.renderer === 'string' ? caps.renderer : '';
  const maxSamples = Math.max(0, Number(caps.maxSamples) | 0);
  const samplesRGBA16F =
    Array.isArray(caps.samplesRGBA16F) && caps.samplesRGBA16F.length
      ? Object.freeze(
          [...new Set(caps.samplesRGBA16F.map((n) => Number(n) | 0).filter((n) => n > 0))].sort((a, b) => b - a)
        )
      : Object.freeze(maxSamples >= 4 ? [4] : []);
  const hasMultisampledRTT = Boolean(caps.hasMultisampledRTT);
  const hasTimerQuery = Boolean(caps.hasTimerQuery);
  const { match, source } = resolveMatch(
    renderer,
    normalizeGpuProfileOverride(caps.override),
    Boolean(caps.isCoarsePointer),
    maxSamples,
    hasTimerQuery
  );
  const policy = GPU_PROFILE_POLICIES[match.id];
  const out = { ...match, source, label: policy.label, renderer, maxSamples, samplesRGBA16F };
  return Object.freeze(Object.assign(out, { hasMultisampledRTT, hasTimerQuery, policy }));
}

export function resolveSupportedMsaaSamples(requested, gpuProfile = null) {
  const req = posInt(requested);
  const list = gpuProfile?.samplesRGBA16F;
  if (req <= 0 || !Array.isArray(list) || !list.length || list.includes(req)) return req;
  const asc = [...list].sort((a, b) => a - b);
  return asc.find((s) => s >= req) ?? asc[asc.length - 1];
}

export function resolveEffectiveMsaaSamples(settings, gpuProfile = null) {
  const req = posInt(settings?.msaa);
  return req <= 0 || (gpuProfile?.policy?.allowHdrMsaaWithoutRTT === false && !gpuProfile.hasMultisampledRTT)
    ? 0
    : resolveSupportedMsaaSamples(req, gpuProfile);
}

export const shouldFallbackFxaaForMsaa = (s, gp = null) =>
  posInt(s?.msaa) > 0 && resolveEffectiveMsaaSamples(s, gp) === 0;
/**
 * Resolves effective texture anisotropy for a GPU profile and optional quality preset.
 * On TBDR_MOBILE, caps to 1x by default (`MOBILE`/`PERFORMANCE`/`BALANCED`) and allows up to 4x on `HIGH`/`ULTRA`.
 * @param {any} gp
 * @param {number} [hw=8]
 * @param {string | null} [preset=null]
 */
export function resolveAnisotropyForProfile(gp, hw = 8, preset = null) {
  const hwCap = Math.max(1, Number(hw) | 0);
  const id = gp?.id || gp?.policy?.id;
  const p = typeof preset === 'string' ? preset.trim().toUpperCase() : '';
  const polMax = id === G.TBDR_MOBILE && (p === 'HIGH' || p === 'ULTRA') ? 4 : (gp?.policy?.maxAnisotropy ?? 8);
  return Math.max(1, Math.min(polMax, hwCap));
}
export const parseAaUrlOverride = (raw) =>
  typeof raw === 'string' ? AA_URL_MAP[raw.trim().toLowerCase()] || null : null;

function extractBalancedParen(str, openIdx) {
  let depth = 1;
  let end = openIdx + 1;
  while (end < str.length && depth > 0) {
    if (str[end] === '(') depth++;
    else if (str[end] === ')') depth--;
    end++;
  }
  return str.slice(openIdx + 1, end - 1);
}

export function formatGpuRendererShort(gpuProfile) {
  const raw = typeof gpuProfile?.renderer === 'string' ? gpuProfile.renderer.trim() : '';
  if (!raw || raw.toLowerCase() === 'brave')
    return gpuProfile?.source === 'override'
      ? `Override (${gpuProfile.label})`
      : `Masked GPU (${gpuProfile?.label || 'Auto'})`;
  const clean = raw.replace(/\(R\)|\(TM\)/gi, '').replace(/\s*\(0x[0-9a-f]+\)/gi, '');
  const vkIdx = clean.search(/Vulkan\s+[\d.]+\s+\(/i);
  let name = clean;
  if (vkIdx >= 0) name = extractBalancedParen(clean, clean.indexOf('(', vkIdx));
  else if (/^ANGLE\s*\(/i.test(clean)) {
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

function pickGpuWarning(settings, gp, effMsaa, bloomMode) {
  const req = posInt(settings?.msaa);
  const checks = [
    [
      gp.id === G.TBDR_MOBILE && req > 0 && !gp.hasMultisampledRTT,
      'MSAA HDR hors-tuile sur TBDR (+40–80 Mo VRAM) — FXAA + Specular AA recommandé',
    ],
    [
      gp.id === G.IGPU_DESKTOP && req > 0,
      'MSAA HDR coûteux sur iGPU (-30% FPS mesuré) — FXAA + Specular AA recommandé',
    ],
    [
      gp.id === G.SOFTWARE && (req > 0 || bloomMode === 'unreal'),
      'Rasterizer logiciel — preset PERFORMANCE + Bloom Fast 0-RT recommandé',
    ],
    [req > 0 && effMsaa > 0 && effMsaa !== req, `MSAA ${req}× non natif sur ce GPU → résolu en ${effMsaa}×`],
    [
      req === 0 && !settings?.fxaa && settings?.specularAA === false,
      'Anti-aliasing désactivé — active FXAA ou Specular AA contre le shimmer',
    ],
  ];
  return checks.find(([cond]) => cond)?.[1] || null;
}

export function evaluateGpuSettingsAdvice(settings, gpuProfile, { effectiveMsaa = null, bloomMode = '' } = {}) {
  if (!gpuProfile?.policy)
    return { level: 'ok', gpuName: 'WebGL2', summary: '', message: '', recommendedPreset: 'HIGH' };
  const effMsaa = effectiveMsaa ?? resolveSupportedMsaaSamples(posInt(settings?.msaa), gpuProfile);
  const p = gpuProfile.policy;
  const aaStr =
    [effMsaa > 0 && `MSAA ${effMsaa}×`, settings?.fxaa && 'FXAA', settings?.specularAA !== false && 'SpecAA']
      .filter(Boolean)
      .join(' + ') || 'Off';
  const warn = pickGpuWarning(settings, gpuProfile, effMsaa, bloomMode);
  const aniso = resolveAnisotropyForProfile(gpuProfile, 16, settings?.preset);
  return {
    level: warn ? 'warn' : 'ok',
    gpuName: formatGpuRendererShort(gpuProfile),
    summary: `Bloom: ${BLOOM_LABELS[bloomMode] || 'Off'} · AA: ${aaStr} · Aniso: ${aniso}× · PMREM: ${p.pmremSize}`,
    message: warn || `Optimal pour ${p.label} (preset recommandé : ${p.defaultPreset})`,
    recommendedPreset: p.defaultPreset,
  };
}

const safe = (fn, fb) => {
  try {
    return fn();
  } catch {
    return fb;
  }
};

function readRendererStr(gl, nav) {
  if (isGeckoEngine(/** @type {any} */ ({ navigator: nav }))) return String(gl.getParameter?.(gl.RENDERER) || '');
  const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
  return String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '' : gl.getParameter?.(gl.RENDERER) || '');
}

function readRgba16fSamples(gl) {
  if (typeof gl.getInternalformatParameter !== 'function' || !gl.RENDERBUFFER || !gl.RGBA16F || !gl.SAMPLES)
    return [];
  return Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) || []);
}

/**
 * @param {WebGL2RenderingContext | null} gl
 * @param {Window & typeof globalThis} [win]
 * @param {import('./types.js').NavigatorExtended} [nav]
 */
export function probeWebGLGpuProfile(gl, win = globalThis.window, nav = globalThis.navigator) {
  const g = (fn, fb) => (gl ? safe(fn, fb) : fb);
  return detectGpuProfile({
    renderer: g(() => readRendererStr(gl, nav), ''),
    maxSamples: g(() => Number(gl.getParameter?.(gl.MAX_SAMPLES)) || 0, 0),
    samplesRGBA16F: g(() => readRgba16fSamples(gl), []),
    hasMultisampledRTT: g(() => Boolean(gl.getExtension?.('WEBGL_multisampled_render_to_texture')), false),
    hasTimerQuery: g(() => Boolean(gl.getExtension?.('EXT_disjoint_timer_query_webgl2')), false),
    isCoarsePointer: isCoarsePointer(win),
    deviceMemory: nav?.deviceMemory ?? null,
    override: safe(
      () => (win?.location?.search ? new URLSearchParams(win.location.search).get('gpuProfile') : null),
      null
    ),
  });
}
