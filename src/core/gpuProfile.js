// @ts-check
import { isCoarsePointer, isGeckoEngine } from './device.js';

/**
 * @typedef {'TBDR_MOBILE' | 'IGPU_DESKTOP' | 'DGPU_DESKTOP' | 'SOFTWARE'} GpuProfileId
 */

/**
 * @typedef {Object} AaPreset
 * @property {number} msaa MSAA sample count (`0`, `2`, or `4`).
 * @property {boolean} fxaa Whether post-process FXAA is enabled.
 * @property {boolean} specularAA Whether shader specular anti-aliasing is enabled.
 */

/**
 * @typedef {Object} GpuProfilePolicy
 * @property {GpuProfileId} id Canonical hardware profile ID.
 * @property {'tbdr' | 'imr' | 'software'} architecture Rasterization architecture class.
 * @property {string} label Human-readable hardware class label.
 * @property {import('./types.js').QualityPreset} defaultPreset Recommended quality preset.
 * @property {'kawase-non-ultra' | 'unreal' | 'fast'} bloomPolicy Default bloom pipeline policy.
 * @property {number} maxAnisotropy Default maximum texture anisotropy cap.
 * @property {number} pmremSize Environment PMREM cubemap resolution in pixels.
 * @property {boolean} allowHdrMsaaWithoutRTT Whether HDR MSAA is permitted without `WEBGL_multisampled_render_to_texture`.
 * @property {boolean} waterReflectionHalfRateNonUltra Whether planar water reflections run half-rate on non-ULTRA presets.
 * @property {number} maxRecommendedResScale Maximum recommended resolution scale percentage (%) for DRS and advice.
 * @property {AaPreset} preferredHighAa Recommended anti-aliasing tuple for high-quality / software overrides.
 */

/**
 * @typedef {Object} GpuSettingsAdvice
 * @property {'ok' | 'warn'} level Diagnostic severity level.
 * @property {string} gpuName Concise display name of the detected GPU.
 * @property {string} summary Compact single-line summary of active Bloom, AA, Anisotropy, and PMREM settings.
 * @property {string} message Localized (French) recommendation or warning message for the UI.
 * @property {string} recommendedPreset Recommended quality preset key.
 */

/**
 * Canonical GPU hardware profile identifiers used for budget and policy selection.
 * @type {Readonly<{ TBDR_MOBILE: 'TBDR_MOBILE', IGPU_DESKTOP: 'IGPU_DESKTOP', DGPU_DESKTOP: 'DGPU_DESKTOP', SOFTWARE: 'SOFTWARE' }>}
 */
export const GPU_PROFILE = Object.freeze({
  TBDR_MOBILE: 'TBDR_MOBILE',
  IGPU_DESKTOP: 'IGPU_DESKTOP',
  DGPU_DESKTOP: 'DGPU_DESKTOP',
  SOFTWARE: 'SOFTWARE',
});
/**
 * @typedef {import('./types.js').GpuProfile & {
 *   samplesRGBA16F?: readonly number[],
 *   hasMultisampledRTT?: boolean,
 *   hasTimerQuery?: boolean,
 *   maxSamples?: number,
 *   renderer?: string,
 *   label?: string,
 * }} DetectedGpuProfile
 */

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
  'id,architecture,label,defaultPreset,bloomPolicy,maxAnisotropy,pmremSize,allowHdrMsaaWithoutRTT,waterReflectionHalfRateNonUltra,maxRecommendedResScale,preferredHighAa'.split(
    ','
  );
/** @type {(...vals: any[]) => GpuProfilePolicy} */
const mkPol = (...vals) =>
  /** @type {any} */ (Object.freeze(Object.fromEntries(POL_KEYS.map((k, i) => [k, vals[i]]))));

/**
 * Per-profile hardware rendering policies (anisotropy, PMREM resolution, bloom, and HDR MSAA rules).
 * @type {Readonly<Record<GpuProfileId, GpuProfilePolicy>>}
 */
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
    100,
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
    100,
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
    125,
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
    100,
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

/**
 * Normalizes a `?gpuProfile=` URL query or override token into a canonical `GPU_PROFILE` ID.
 * Returns `null` for empty, `'auto'`, or unrecognized strings.
 * @param {unknown} raw Raw override string (e.g. `'mali'`, `'iris'`, `'desktop'`, `'sw'`).
 * @returns {GpuProfileId | null} Canonical profile ID or `null`.
 */
export const normalizeGpuProfileOverride = (raw) => {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return /** @type {GpuProfileId | null} */ (!key || key === 'auto' ? null : OVERRIDE_ALIASES[key] || null);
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

/**
 * Pure GPU hardware classifier mapping raw WebGL2 capability probe inputs into a frozen `GpuProfile`.
 * Resolution precedence: URL/manual `override` > `renderer` regex table > coarse-pointer/MS-count heuristic.
 * @param {Object} [caps={}] Raw WebGL2 capability probe fields.
 * @param {string} [caps.renderer] Masked or unmasked WebGL `RENDERER` string.
 * @param {number} [caps.maxSamples] `gl.MAX_SAMPLES` integer capability.
 * @param {number[]} [caps.samplesRGBA16F] Supported internal MSAA sample counts for `RGBA16F` renderbuffers.
 * @param {boolean} [caps.hasMultisampledRTT] Presence of `WEBGL_multisampled_render_to_texture`.
 * @param {boolean} [caps.hasTimerQuery] Presence of `EXT_disjoint_timer_query_webgl2`.
 * @param {boolean} [caps.isCoarsePointer] True on coarse-pointer (touch) viewports.
 * @param {number | null} [caps.deviceMemory] Optional `navigator.deviceMemory` GiB hint (currently forwarded by probe).
 * @param {string | null} [caps.override] Optional `?gpuProfile=` override string.
 */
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

/**
 * Snaps a requested MSAA sample count to the lowest supported `RGBA16F` sample count `>= requested`
 * (or the highest available sample count if none reach `requested`).
 * @param {unknown} requested Requested MSAA sample count.
 * @param {DetectedGpuProfile | null} [gpuProfile=null] Detected hardware GPU profile.
 * @returns {number} Supported MSAA sample count (`0` when disabled).
 */
export function resolveSupportedMsaaSamples(requested, gpuProfile = null) {
  const req = posInt(requested);
  const list = gpuProfile?.samplesRGBA16F;
  if (req <= 0 || !Array.isArray(list) || !list.length || list.includes(req)) return req;
  const asc = [...list].sort((a, b) => a - b);
  return asc.find((s) => s >= req) ?? asc[asc.length - 1];
}

/**
 * Resolves the effective HDR MSAA sample count for `settings` and `gpuProfile`.
 * Forces `0` on TBDR profiles lacking `WEBGL_multisampled_render_to_texture` to avoid costly off-tile resolves.
 * @param {(Partial<import('./types.js').Settings> & { msaa?: number }) | null | undefined} settings User settings.
 * @param {DetectedGpuProfile | null} [gpuProfile=null] Detected hardware GPU profile.
 * @returns {number} Effective MSAA sample count (`0`, `2`, `4`, ...).
 */
export function resolveEffectiveMsaaSamples(settings, gpuProfile = null) {
  const req = posInt(settings?.msaa);
  return req <= 0 || (gpuProfile?.policy?.allowHdrMsaaWithoutRTT === false && !gpuProfile.hasMultisampledRTT)
    ? 0
    : resolveSupportedMsaaSamples(req, gpuProfile);
}

/**
 * Returns `true` when MSAA was requested (`> 0`) in settings but resolved to `0` on the active GPU profile.
 * @param {(Partial<import('./types.js').Settings> & { msaa?: number }) | null | undefined} s User settings.
 * @param {DetectedGpuProfile | null} [gp=null] Detected hardware GPU profile.
 * @returns {boolean} True if FXAA fallback should be activated.
 */
export const shouldFallbackFxaaForMsaa = (s, gp = null) =>
  posInt(s?.msaa) > 0 && resolveEffectiveMsaaSamples(s, gp) === 0;
/**
 * Resolves the effective DRS upscale ceiling, capping supersampling to the GPU profile's
 * recommended maximum when dynamic resolution (`fpsFloor > 0`) is enabled.
 * @param {(Partial<import('./types.js').Settings> & { resCeiling?: number, resScale?: number, fpsFloor?: number }) | null | undefined} settings Active settings.
 * @param {DetectedGpuProfile | null} [gpuProfile=null] Detected hardware GPU profile.
 * @returns {number} Effective resolution scale ceiling percentage.
 */
export function resolveDrsResCeiling(settings, gpuProfile = null) {
  const raw = Number(settings?.resCeiling ?? settings?.resScale) || 100;
  const cap = gpuProfile?.policy?.maxRecommendedResScale;
  return (Number(settings?.fpsFloor) || 0) > 0 && Number.isFinite(cap) ? Math.min(raw, cap) : raw;
}
/**
 * Resolves effective texture anisotropy for a GPU profile and optional quality preset.
 * On TBDR_MOBILE, caps to 1x by default (`MOBILE`/`PERFORMANCE`/`BALANCED`) and allows up to 4x on `HIGH`/`ULTRA`.
 * @param {any} gp Detected GPU profile or policy wrapper.
 * @param {number} [hw=8] Hardware `MAX_TEXTURE_MAX_ANISOTROPY_EXT` cap.
 * @param {string | null} [preset=null] Active quality preset name.
 * @returns {number} Effective anisotropic filtering level (`>= 1`).
 */
export function resolveAnisotropyForProfile(gp, hw = 8, preset = null) {
  const hwCap = Math.max(1, Number(hw) | 0);
  const id = gp?.id || gp?.policy?.id;
  const p = typeof preset === 'string' ? preset.trim().toUpperCase() : '';
  const polMax = id === G.TBDR_MOBILE && (p === 'HIGH' || p === 'ULTRA') ? 4 : (gp?.policy?.maxAnisotropy ?? 8);
  return Math.max(1, Math.min(polMax, hwCap));
}
/**
 * Parses an `?aa=` URL override token (`off`, `none`, `spec`, `fxaa`, `msaa2`, `msaa4`) into an `AaPreset`.
 * @param {unknown} raw Query parameter value.
 * @returns {AaPreset | null} Parsed AA tuple, or `null` if unrecognized.
 */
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

/**
 * Strips ANGLE, Vulkan, trademark, and PCI-ID boilerplate from `gpuProfile.renderer` into a concise UI label.
 * Handles Brave privacy masking and `?gpuProfile=` overrides.
 * @param {Partial<import('./types.js').GpuProfile> & { renderer?: string, label?: string } | null | undefined} gpuProfile GPU profile object.
 * @returns {string} Short GPU display name.
 */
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
  const resPct = Math.round(Number(settings?.resScale) || 100);
  const maxRes = gp.policy?.maxRecommendedResScale ?? 125;
  const pxDelta = Math.round(((resPct / 100) ** 2 - 1) * 100);
  /** @type {readonly [boolean, string][]} */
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
      resPct > maxRes,
      `Supersampling ${resPct}% coûteux sur ${gp.policy.label} (+${pxDelta}% pixels) — ${maxRes}% recommandé`,
    ],
    [
      req === 0 && !settings?.fxaa && settings?.specularAA === false,
      'Anti-aliasing désactivé — active FXAA ou Specular AA contre le shimmer',
    ],
  ];
  return checks.find(([cond]) => cond)?.[1] || null;
}

/**
 * Evaluates current graphics settings against hardware capabilities to produce a UI status badge and advice string.
 * @param {(Partial<import('./types.js').Settings> & { msaa?: number }) | null | undefined} settings Active user settings.
 * @param {import('./types.js').GpuProfile | null | undefined} gpuProfile Detected hardware GPU profile.
 * @param {Object} [options] Optional pre-resolved pipeline state.
 * @param {number | null} [options.effectiveMsaa=null] Pre-computed effective MSAA sample count.
 * @param {string} [options.bloomMode=''] Active resolved bloom pipeline (`'kawase' | 'unreal' | 'fast' | 'off'`).
 * @returns {GpuSettingsAdvice} Diagnostic status level, concise summary, and recommendation message.
 */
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
 * Queries a live `WebGL2RenderingContext` (safely swallowing driver/sandbox errors) and detects its `GpuProfile`.
 * Avoids `WEBGL_debug_renderer_info` on Gecko/Firefox where unmasked queries are deprecated/masked.
 * @param {WebGL2RenderingContext | null} gl Active WebGL2 context (or `null` for heuristic fallback).
 * @param {Window & typeof globalThis} [win] Browser window for pointer & `?gpuProfile=` URL inspection.
 * @param {import('./types.js').NavigatorExtended} [nav] Navigator for UA/Gecko and `deviceMemory` hints.
 * @returns {ReturnType<typeof detectGpuProfile>} Frozen detected GPU profile with attached `policy`.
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
