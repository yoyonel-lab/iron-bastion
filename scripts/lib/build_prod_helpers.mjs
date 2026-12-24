import crypto from 'node:crypto';
import zlib from 'node:zlib';

const IMPORTMAP_RE = /\s*<script\s+type="importmap">[\s\S]*?<\/script>/g;
const MODULEPRELOAD_RE = /\s*<link\s+rel="modulepreload"[^>]*\/>/g;
const DEV_STYLES_RE =
  /[ \t]*<link\s+rel="stylesheet"\s+href="styles\/tokens\.css"\s*\/>\s*<link\s+rel="stylesheet"\s+href="styles\/components\.css"\s*\/>\s*<link\s+rel="stylesheet"\s+href="styles\/main\.css"\s*\/>/;
const MAIN_SCRIPT_RE = /<script\s+type="module"\s+src="src\/main\.js"><\/script>/;
const BOOT_PREFETCH_SCRIPT_RE = /<script\s+type="module"\s+src="src\/app\/bootPrefetch\.js"><\/script>/;
const BGM_INLINE_MODULE_RE = /<script\s+type="module">([\s\S]*?)<\/script>/;
const CSP_HEADER_RE = /(Header\s+always\s+set\s+Content-Security-Policy\s+")([^"]+)(")/g;
const SCRIPT_SRC_DIRECTIVE_RE = /(script-src\s+[^;]+)/;
const CSP_SHA256_TOKEN_RE = /\s+'sha256-[A-Za-z0-9+/=]+'/g;

export function computeScriptSha256(scriptBody) {
  return `sha256-${crypto.createHash('sha256').update(scriptBody, 'utf8').digest('base64')}`;
}

/** Extracts the `script-src` directive value from a raw `Content-Security-Policy` header string. */
export function extractCspScriptSrc(cspPolicy) {
  return (String(cspPolicy || '').match(SCRIPT_SRC_DIRECTIVE_RE)?.[1] || '').replace(/^script-src\s+/, '').trim();
}

/** Extracts the `script-src` directive value from an Apache `Content-Security-Policy` header block. */
export function extractHtaccessScriptSrc(htaccess) {
  const cspHeader = htaccess.match(/Header\s+always\s+set\s+Content-Security-Policy\s+"([^"]+)"/)?.[1] || '';
  return extractCspScriptSrc(cspHeader);
}

/** Strips dev-only importmap SHA-256 hashes from `script-src` for production `dist/.htaccess` (`script-src 'self'`). */
export function hardenProdHtaccess(htaccess) {
  return htaccess.replace(CSP_HEADER_RE, (_m, pre, policy, post) => {
    const hardened = policy.replace(SCRIPT_SRC_DIRECTIVE_RE, (dir) => dir.replace(CSP_SHA256_TOKEN_RE, ''));
    return `${pre}${hardened}${post}`;
  });
}

export function contentHash(buf, len = 8) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, len);
}

export function minifyCss(css) {
  const preserved = [];
  const stash = (match) => {
    const idx = preserved.length;
    preserved.push(match);
    return `__CSS_STR_${idx}__`;
  };
  // Single-pass lexical scan: strip comments before quotes (so apostrophes like `doesn't` in comments
  // never start a string literal) while protecting url(...) and quoted strings from whitespace rules.
  const safe = css.replace(
    /\/\*[\s\S]*?\*\/|url\(\s*(?:'[^']*'|"[^"]*"|[^)'"]*)\s*\)|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g,
    (match) => (match.startsWith('/*') ? '' : stash(match))
  );

  const minified = safe
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,>~])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .replace(/;}/g, '}')
    .replace(/@media\s*\(/g, '@media (')
    .replace(/and\(/g, 'and (')
    .trim();

  return minified.replace(/__CSS_STR_(\d+)__/g, (_m, i) => preserved[Number(i)]);
}

export function rewriteIndexHtml(html, { mainFile, preloadFiles = [], cssFile, bootPrefetchFile = null }) {
  let out = html.replace(IMPORTMAP_RE, '').replace(MODULEPRELOAD_RE, '');

  const preloadTags = preloadFiles.map((file) => `    <link rel="modulepreload" href="./${file}" />`).join('\n');

  if (preloadTags) {
    out = out.replace(/(<\/title>)/, `$1\n${preloadTags}`);
  }

  if (!DEV_STYLES_RE.test(out)) {
    throw new Error('Could not locate dev stylesheet links in index.html');
  }
  out = out.replace(DEV_STYLES_RE, `    <link rel="stylesheet" href="./${cssFile}" />`);

  if (bootPrefetchFile) {
    if (!BOOT_PREFETCH_SCRIPT_RE.test(out)) {
      throw new Error('Could not locate <script type="module" src="src/app/bootPrefetch.js"> in index.html');
    }
    out = out.replace(BOOT_PREFETCH_SCRIPT_RE, `<script type="module" src="./${bootPrefetchFile}"></script>`);
  } else if (BOOT_PREFETCH_SCRIPT_RE.test(out)) {
    throw new Error('index.html references src/app/bootPrefetch.js but bootPrefetchFile was not provided');
  }

  if (!MAIN_SCRIPT_RE.test(out)) {
    throw new Error('Could not locate <script type="module" src="src/main.js"> in index.html');
  }
  out = out.replace(MAIN_SCRIPT_RE, `<script type="module" src="./${mainFile}"></script>`);
  return out;
}

export function extractBgmInlineModule(bgmHtml) {
  const match = bgmHtml.match(BGM_INLINE_MODULE_RE);
  if (!match) {
    throw new Error('Could not locate inline <script type="module"> in bgm.html');
  }
  return match[1];
}

export function rewriteBgmHtml(bgmHtml, { bgmFile, preloadFiles = [] }) {
  let out = bgmHtml.replace(IMPORTMAP_RE, '');
  const preloadTags = preloadFiles.map((file) => `    <link rel="modulepreload" href="./${file}" />`).join('\n');

  if (preloadTags) {
    out = out.replace(/(<\/title>)/, `$1\n${preloadTags}`);
  }

  if (!BGM_INLINE_MODULE_RE.test(out)) {
    throw new Error('Could not locate inline <script type="module"> in bgm.html');
  }
  out = out.replace(BGM_INLINE_MODULE_RE, `<script type="module" src="./${bgmFile}"></script>`);
  return out;
}

export function compressBuffer(buf) {
  const gz = zlib.gzipSync(buf, { level: 9 });
  const br = zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });
  return { gz, br };
}

export function isCompressiblePath(filePath) {
  return /\.(js|mjs|css|html|json|bin|glb|svg|mid)$/i.test(filePath);
}
