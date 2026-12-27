// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  HUD_LAYOUT_TOKEN_KEYS,
  THEME_TOKEN_KEYS,
  UI_HIGH_CONTRAST_KEYS,
  evaluateThemeContrast,
  validateHudLayout,
  validateUiScreens,
  validateUiTheme,
} from '../src/core/uiSchema.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const DEFAULT_UI_DIR = path.join(ROOT_DIR, 'assets', 'studio', 'ui');
const DEFAULT_OUT_CSS = path.join(ROOT_DIR, 'styles', 'tokens.css');

function sha256Short(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

function readJsonStrict(filePath) {
  const raw = fs.readFileSync(filePath);
  return { raw, data: JSON.parse(raw.toString('utf8')) };
}

/**
 * Loads and validates `theme.json`, `hud_layout.json`, and `screens.json` from `uiDir`.
 * @param {string} [uiDir] Directory containing Studio UI SSOT JSON files.
 */
export function loadAndValidateStudioUi(uiDir = DEFAULT_UI_DIR) {
  const themeRead = readJsonStrict(path.join(uiDir, 'theme.json'));
  const hudRead = readJsonStrict(path.join(uiDir, 'hud_layout.json'));
  const screensRead = readJsonStrict(path.join(uiDir, 'screens.json'));

  const themeRes = validateUiTheme(themeRead.data);
  if (!themeRes.ok) throw new Error(`Invalid theme.json: ${themeRes.errors.join('; ')}`);

  const hudRes = validateHudLayout(hudRead.data);
  if (!hudRes.ok) throw new Error(`Invalid hud_layout.json: ${hudRes.errors.join('; ')}`);

  const screensRes = validateUiScreens(screensRead.data);
  if (!screensRes.ok) throw new Error(`Invalid screens.json: ${screensRes.errors.join('; ')}`);

  const wcag = evaluateThemeContrast(themeRes.value);
  if (!wcag.passAA) {
    const fails = wcag.pairs
      .filter((p) => !p.aa)
      .map((p) => `${p.id}=${p.ratio}`)
      .join(', ');
    throw new Error(`theme.json fails WCAG AA contrast: ${fails}`);
  }
  const wcagHc = evaluateThemeContrast(themeRes.value, { useHighContrast: true });
  if (!wcagHc.passAA) {
    const fails = wcagHc.pairs
      .filter((p) => !p.aa)
      .map((p) => `${p.id}=${p.ratio}`)
      .join(', ');
    throw new Error(`theme.json highContrast fails WCAG AA contrast: ${fails}`);
  }

  return {
    theme: themeRes.value,
    hudLayout: hudRes.value,
    screens: screensRes.value,
    wcag,
    wcagHighContrast: wcagHc,
    hashes: {
      theme: sha256Short(themeRead.raw),
      hudLayout: sha256Short(hudRead.raw),
      screens: sha256Short(screensRead.raw),
    },
  };
}

function formatDeclBlock(keys, source, indent = '  ') {
  const lines = [];
  for (const key of keys) {
    if (Object.hasOwn(source, key)) lines.push(`${indent}${key}: ${source[key]};`);
  }
  return lines;
}

/**
 * Generates deterministic `styles/tokens.css` content from validated theme & HUD layout docs.
 * @param {{ theme: any, hudLayout: any, hashes?: { theme?: string, hudLayout?: string } }} opts
 * @returns {string}
 */
export function generateTokensCss({ theme, hudLayout, hashes = {} }) {
  const hashLine =
    hashes.theme || hashes.hudLayout
      ? `   Hashes: theme=${hashes.theme || 'n/a'} hud_layout=${hashes.hudLayout || 'n/a'}`
      : '   Hashes: deterministic';
  const rootLines = [
    ...formatDeclBlock(THEME_TOKEN_KEYS, theme.tokens, '  '),
    '',
    '  /* HUD layout defaults (SSOT: assets/studio/ui/hud_layout.json) */',
    ...formatDeclBlock(HUD_LAYOUT_TOKEN_KEYS, hudLayout.cssVars, '  '),
  ];
  const hcLines = formatDeclBlock(UI_HIGH_CONTRAST_KEYS, theme.highContrast, '    ');
  return [
    '/* ============================================================',
    '   IRON BASTION — Design Tokens (GENERATED — DO NOT EDIT DIRECTLY)',
    '   Source: assets/studio/ui/theme.json + hud_layout.json',
    hashLine,
    '   Rebuild: node scripts/compile_ui_tokens.mjs',
    '   ============================================================ */',
    '',
    ':root {',
    ...rootLines,
    '}',
    '',
    '@media (prefers-contrast: more) {',
    '  :root {',
    ...hcLines,
    '  }',
    '}',
    '',
  ].join('\n');
}

/**
 * Compiles Studio UI JSON SSOT into `styles/tokens.css` (or verifies byte-exact parity with `--check`).
 * @param {{ uiDir?: string, outCssPath?: string, check?: boolean }} [opts]
 */
export function compileUiTokens({ uiDir = DEFAULT_UI_DIR, outCssPath = DEFAULT_OUT_CSS, check = false } = {}) {
  const loaded = loadAndValidateStudioUi(uiDir);
  const css = generateTokensCss(loaded);
  if (check) {
    const existing = fs.existsSync(outCssPath) ? fs.readFileSync(outCssPath, 'utf8') : '';
    if (existing !== css) {
      throw new Error(`${path.relative(ROOT_DIR, outCssPath)} is out of sync with assets/studio/ui/*.json`);
    }
    return { ok: true, checked: true, outCssPath, hashes: loaded.hashes, wcag: loaded.wcag };
  }
  fs.mkdirSync(path.dirname(outCssPath), { recursive: true });
  try {
    const lst = fs.lstatSync(outCssPath);
    if (lst.isSymbolicLink()) throw new Error(`Refusing symlink target: ${outCssPath}`);
  } catch (err) {
    if (err && /** @type {any} */ (err).code !== 'ENOENT') throw err;
  }
  const tmpPath = path.join(
    path.dirname(outCssPath),
    `.${path.basename(outCssPath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  try {
    fs.writeFileSync(tmpPath, css, 'utf8');
    fs.renameSync(tmpPath, outCssPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    throw err;
  }
  return { ok: true, checked: false, outCssPath, hashes: loaded.hashes, wcag: loaded.wcag };
}

function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== '--check');
  if (unknown.length > 0) {
    process.stderr.write(`[ui-tokens] Unknown flag(s): ${unknown.join(', ')}\n`);
    process.exit(1);
  }
  const check = args.includes('--check');
  const res = compileUiTokens({ check });
  const label = check ? 'check OK' : 'compiled';
  process.stdout.write(
    `[ui-tokens] ${label}: theme=${res.hashes.theme} hud=${res.hashes.hudLayout} wcagWorst=${res.wcag.worstRatio}:1\n`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
