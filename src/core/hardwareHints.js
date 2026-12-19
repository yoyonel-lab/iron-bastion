// @ts-check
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

export function inferAppleDeviceModel(screenW, screenH, dpr, platform) {
  if (platform !== 'iOS') return '';
  const lo = Math.round(Math.min(screenW || 0, screenH || 0));
  const hi = Math.round(Math.max(screenW || 0, screenH || 0));
  const sc = Math.round(dpr || 1);
  if (lo <= 0 || hi <= 0) return '';
  return IOS_MODEL_MAP[`${lo}x${hi}@${sc}`] || `${lo >= 744 ? 'iPad' : 'iPhone'} (${lo}x${hi}@${sc}x)`;
}

export function formatCpuArch(arch, bitness) {
  const a = typeof arch === 'string' ? arch.trim().toLowerCase() : '';
  const b = typeof bitness === 'string' ? bitness.trim() : '';
  if (!a) return '';
  if (a === 'arm' && b === '64') return 'arm64';
  if (a === 'x86' && b === '64') return 'x86_64';
  return b ? `${a}_${b}` : a;
}
