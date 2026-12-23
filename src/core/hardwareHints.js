// @ts-check
/**
 * @typedef {{ browser: string, browserVersion: string }} BrowserInfo
 * @typedef {{ platform: string, platformVersion: string }} PlatformInfo
 */

const IOS_MODEL_MAP = Object.freeze({
  '440x956@3': 'iPhone 16 Pro Max',
  '402x874@3': 'iPhone 16 Pro',
  '430x932@3': 'iPhone 14/15/16 Pro Max/Plus',
  '393x852@3': 'iPhone 14 Pro/15/16',
  '428x926@3': 'iPhone 12/13/14 Pro Max/Plus',
  '390x844@3': 'iPhone 12/13/14',
  '414x896@3': 'iPhone XS Max/11 Pro Max',
  '414x896@2': 'iPhone XR/11',
  '375x812@3': 'iPhone X/XS/11 Pro/mini',
  '375x667@2': 'iPhone SE/8',
});

/** @type {readonly [string, RegExp][]} */
const BROWSER_REGEXES = Object.freeze([
  ['Edge', /(?:EdgA?|EdgiOS)\/(\d+(?:\.\d+)?)/i],
  ['Opera', /(?:OPR|Opera)\/(\d+(?:\.\d+)?)/i],
  ['Firefox', /(?:Firefox|FxiOS)\/(\d+(?:\.\d+)?)/i],
  ['Samsung', /SamsungBrowser\/(\d+(?:\.\d+)?)/i],
  ['Chrome', /(?:CriOS|Chrome)\/(\d+(?:\.\d+)?)/i],
  ['Safari', /Version\/(\d+(?:\.\d+)?).*Safari/i],
]);

/**
 * Extracts browser name and major.minor version from a User-Agent string.
 * Disambiguates Brave from Chrome via `nav.brave` or masked `'Brave'` WebGL renderer string.
 * @param {unknown} ua `navigator.userAgent` string.
 * @param {import('./types.js').NavigatorExtended | null} [nav=null] Optional Navigator object for `nav.brave` check.
 * @param {string} [gpuRenderer=''] Optional unmasked/masked WebGL `RENDERER` string.
 * @returns {BrowserInfo} Detected browser name (`'unknown'` when `ua` is empty) and version string.
 */
export function parseBrowserInfo(ua, nav = null, gpuRenderer = '') {
  const s = typeof ua === 'string' ? ua : '';
  const isBrave = Boolean(nav?.brave) || gpuRenderer === 'Brave';
  for (const [name, re] of BROWSER_REGEXES) {
    const m = re.exec(s);
    if (m) return { browser: isBrave && name === 'Chrome' ? 'Brave' : name, browserVersion: m[1] || '' };
  }
  if (/Safari/i.test(s)) return { browser: 'Safari', browserVersion: '' };
  if (isBrave) return { browser: 'Brave', browserVersion: '' };
  return { browser: s ? 'Other' : 'unknown', browserVersion: '' };
}

/** @type {readonly [string, RegExp | null, RegExp, boolean][]} */
const PLATFORM_RULES = [
  ['Android', /Android\s+([\d.]+)/i, /Android/i, false],
  ['iOS', /(?:iPhone|CPU(?:\s+iPhone)?)\s+OS\s+([\d_]+)/i, /iPhone|iPad|iPod/i, true],
  ['Windows', null, /Windows/i, false],
  ['macOS', /Mac OS X\s+([\d_]+)/i, /Macintosh/i, true],
  ['Linux', null, /Linux/i, false],
];

/**
 * Extracts OS platform name and normalized dot-separated version from a User-Agent string.
 * @param {unknown} ua `navigator.userAgent` string.
 * @returns {PlatformInfo} OS name (`Android`, `iOS`, `Windows`, `macOS`, `Linux`, `Other`, or `unknown`) and version.
 */
export function parsePlatformInfo(ua) {
  const s = typeof ua === 'string' ? ua : '';
  if (!s) return { platform: 'unknown', platformVersion: '' };
  for (const [platform, verRe, bareRe, us] of PLATFORM_RULES) {
    const m = verRe?.exec(s);
    if (m) return { platform, platformVersion: us ? m[1].replaceAll('_', '.') : m[1] };
    if (bareRe.test(s)) return { platform, platformVersion: '' };
  }
  return { platform: 'Other', platformVersion: '' };
}

/**
 * Infers an approximate Apple iOS device model from CSS logical screen dimensions and DPR.
 * Orientation-independent (`min x max`); returns `''` on non-iOS platforms or non-positive sizes.
 * @param {number} screenW `screen.width` in CSS pixels.
 * @param {number} screenH `screen.height` in CSS pixels.
 * @param {number} dpr `window.devicePixelRatio`.
 * @param {string} platform Parsed OS platform name (only `'iOS'` is matched).
 * @returns {string} Known iPhone model label, generic `'iPad'/'iPhone (WxH@Nx)'` string, or `''`.
 */
export function inferAppleDeviceModel(screenW, screenH, dpr, platform) {
  if (platform !== 'iOS') return '';
  const lo = Math.round(Math.min(screenW || 0, screenH || 0));
  const hi = Math.round(Math.max(screenW || 0, screenH || 0));
  const sc = Math.round(dpr || 1);
  if (lo <= 0 || hi <= 0) return '';
  return IOS_MODEL_MAP[`${lo}x${hi}@${sc}`] || `${lo >= 744 ? 'iPad' : 'iPhone'} (${lo}x${hi}@${sc}x)`;
}

/**
 * Formats User-Agent Client Hints CPU architecture and bitness into canonical tokens
 * (`'arm64'`, `'x86_64'`, or `'<arch>_<bitness>'`).
 * @param {unknown} arch Client Hints `architecture` value (e.g. `'arm'`, `'x86'`).
 * @param {unknown} bitness Client Hints `bitness` value (e.g. `'64'`, `'32'`).
 * @returns {string} Normalized architecture string, or `''` when `arch` is empty.
 */
export function formatCpuArch(arch, bitness) {
  const a = typeof arch === 'string' ? arch.trim().toLowerCase() : '';
  const b = typeof bitness === 'string' ? bitness.trim() : '';
  if (!a) return '';
  if (a === 'arm' && b === '64') return 'arm64';
  if (a === 'x86' && b === '64') return 'x86_64';
  return b ? `${a}_${b}` : a;
}
