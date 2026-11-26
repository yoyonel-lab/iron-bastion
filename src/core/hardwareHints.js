/**
 * Pure browser, OS, Apple model inference, and Client Hints parsers for anonymous telemetry.
 * Zero DOM/WebGL side effects; safe to import in core, app, and Node unit tests.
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

const BROWSER_REGEXES = Object.freeze([
  ['Edge', /(?:EdgA?|EdgiOS)\/(\d+(?:\.\d+)?)/i],
  ['Opera', /(?:OPR|Opera)\/(\d+(?:\.\d+)?)/i],
  ['Firefox', /(?:Firefox|FxiOS)\/(\d+(?:\.\d+)?)/i],
  ['Samsung', /SamsungBrowser\/(\d+(?:\.\d+)?)/i],
  ['Chrome', /(?:CriOS|Chrome)\/(\d+(?:\.\d+)?)/i],
  ['Safari', /Version\/(\d+(?:\.\d+)?).*Safari/i],
]);

/** Detects browser name and version, explicitly distinguishing Brave (Shields) from Chrome. */
export function parseBrowserInfo(ua, nav = null, gpuRenderer = '') {
  const s = typeof ua === 'string' ? ua : '';
  const isBrave = Boolean(nav?.brave) || gpuRenderer === 'Brave';
  for (const [name, re] of BROWSER_REGEXES) {
    const m = re.exec(s);
    if (m) {
      return {
        browser: isBrave && name === 'Chrome' ? 'Brave' : name,
        browserVersion: m[1] || '',
      };
    }
  }
  if (/Safari/i.test(s)) return { browser: 'Safari', browserVersion: '' };
  if (isBrave) return { browser: 'Brave', browserVersion: '' };
  return { browser: s ? 'Other' : 'unknown', browserVersion: '' };
}

/** Parses fallback OS platform & version from User-Agent when Client Hints are absent. */
export function parsePlatformInfo(ua) {
  const s = typeof ua === 'string' ? ua : '';
  if (!s) return { platform: 'unknown', platformVersion: '' };
  const android = /Android\s+([\d.]+)/i.exec(s);
  if (android) return { platform: 'Android', platformVersion: android[1] };
  if (/Android/i.test(s)) return { platform: 'Android', platformVersion: '' };
  const ios = /(?:iPhone|CPU(?:\s+iPhone)?)\s+OS\s+([\d_]+)/i.exec(s);
  if (ios) return { platform: 'iOS', platformVersion: ios[1].replaceAll('_', '.') };
  if (/iPhone|iPad|iPod/i.test(s)) return { platform: 'iOS', platformVersion: '' };
  if (/Windows/i.test(s)) return { platform: 'Windows', platformVersion: '' };
  const mac = /Mac OS X\s+([\d_]+)/i.exec(s);
  if (mac) return { platform: 'macOS', platformVersion: mac[1].replaceAll('_', '.') };
  if (/Macintosh/i.test(s)) return { platform: 'macOS', platformVersion: '' };
  if (/Linux/i.test(s)) return { platform: 'Linux', platformVersion: '' };
  return { platform: 'Other', platformVersion: '' };
}

/** Infers approximate Apple mobile/tablet family from logical screen geometry + DPR (Safari hides model). */
export function inferAppleDeviceModel(screenW, screenH, dpr, platform) {
  if (platform !== 'iOS') return '';
  const lo = Math.round(Math.min(screenW || 0, screenH || 0));
  const hi = Math.round(Math.max(screenW || 0, screenH || 0));
  const scale = Math.round(dpr || 1);
  if (lo <= 0 || hi <= 0) return '';
  const exact = IOS_MODEL_MAP[`${lo}x${hi}@${scale}`];
  if (exact) return exact;
  return lo >= 744 ? `iPad (${lo}x${hi}@${scale}x)` : `iPhone (${lo}x${hi}@${scale}x)`;
}

/** Formats CPU architecture + bitness from Chromium Client Hints (e.g. `arm64`, `x86_64`). */
export function formatCpuArch(arch, bitness) {
  const a = typeof arch === 'string' ? arch.trim().toLowerCase() : '';
  const b = typeof bitness === 'string' ? bitness.trim() : '';
  if (!a) return '';
  if (a === 'arm' && b === '64') return 'arm64';
  if (a === 'x86' && b === '64') return 'x86_64';
  return b ? `${a}_${b}` : a;
}
