// @ts-check
/**
 * Iron Bastion — Local Studio Bridge UI/UX HTTP handlers (strict loopback + sessionToken + confinement).
 * Handles `/studio/ui/state`, `/studio/ui/save`, `/studio/ui/rollback`, and `/studio/ui/hud-snapshot`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  UI_ALLOWED_FILES,
  UI_ASPECT_PRESETS,
  UI_SCREEN_STATES,
  evaluateThemeContrast,
  validateHudLayout,
  validateUiPatchPayload,
  validateUiScreens,
  validateUiTheme,
} from '../../src/core/uiSchema.js';
import { STUDIO_MSG_TYPE, STUDIO_ROLE, createStudioMessage } from '../../src/core/studioContracts.js';
import { compileUiTokens } from '../compile_ui_tokens.mjs';
import { createStudioUiRenderer } from './studio_ui_renderer.mjs';

const MAX_UI_SAVE_BODY_BYTES = 64 * 1024;
const MAX_HUD_SNAPSHOT_BODY_BYTES = 2_800_000;
const MAX_HUD_SNAPSHOT_PNG_BYTES = 2 * 1024 * 1024;
const MAX_HUD_SNAPSHOT_DIM = 4096;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const ALLOWED_SET = new Set(UI_ALLOWED_FILES);
const ASPECT_SET = new Set(UI_ASPECT_PRESETS);
const STATE_SET = new Set(UI_SCREEN_STATES);

function jsonRes(res, status, obj, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(JSON.stringify(obj));
}

function assertNotSymlink(targetPath) {
  try {
    const lst = fs.lstatSync(targetPath);
    if (lst.isSymbolicLink()) throw new Error('symlink_forbidden');
  } catch (err) {
    if (err && /** @type {any} */ (err).code !== 'ENOENT') throw err;
  }
}

function assertConfinedSubdir(repoRoot, subDir) {
  const realRepo = fs.realpathSync(repoRoot);
  const rel = path.relative(path.resolve(repoRoot), path.resolve(subDir));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('subdir_outside_repo');
  let cur = realRepo;
  for (const seg of rel.split(path.sep)) {
    cur = path.join(cur, seg);
    assertNotSymlink(cur);
  }
  if (fs.existsSync(cur) && fs.realpathSync(cur) !== cur) {
    throw new Error('subdir_confinement_failed');
  }
  return cur;
}

function makeUniqueTmp(targetPath) {
  const dir = path.dirname(targetPath);
  return path.join(
    dir,
    `.${path.basename(targetPath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
}

function resolveConfinedFile(baseDir, filename, { mustExist = false } = {}) {
  if (typeof filename !== 'string' || !ALLOWED_SET.has(filename)) return null;
  const realBase = fs.realpathSync(baseDir);
  const full = path.join(realBase, filename);
  if (!full.startsWith(realBase + path.sep)) return null;
  try {
    const lst = fs.lstatSync(full);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
  } catch {
    if (mustExist) return null;
  }
  return full;
}

function writeAtomicJson(targetPath, obj) {
  assertNotSymlink(targetPath);
  const tmp = makeUniqueTmp(targetPath);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function writeAtomicBuffer(targetPath, buf) {
  assertNotSymlink(targetPath);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = makeUniqueTmp(targetPath);
  try {
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function loadUiDocs(uiDir) {
  const themePath = resolveConfinedFile(uiDir, 'theme.json', { mustExist: true });
  const hudPath = resolveConfinedFile(uiDir, 'hud_layout.json', { mustExist: true });
  const screensPath = resolveConfinedFile(uiDir, 'screens.json', { mustExist: true });
  if (!themePath || !hudPath || !screensPath) return null;
  return {
    theme: JSON.parse(fs.readFileSync(themePath, 'utf8')),
    hudLayout: JSON.parse(fs.readFileSync(hudPath, 'utf8')),
    screens: JSON.parse(fs.readFileSync(screensPath, 'utf8')),
  };
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        req.removeAllListeners('data');
        reject(Object.assign(new Error('body_too_large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks, total).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('invalid_json'), { status: 400 }));
      }
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error('read_error'), { status: 400 }));
    });
  });
}

function validateUiDocsBundle(body) {
  const tRes = validateUiTheme(body?.theme);
  if (!tRes.ok) return { ok: false, error: `invalid_theme: ${tRes.errors.join('; ')}` };
  const hRes = validateHudLayout(body?.hudLayout);
  if (!hRes.ok) return { ok: false, error: `invalid_hud_layout: ${hRes.errors.join('; ')}` };
  const sRes = validateUiScreens(body?.screens);
  if (!sRes.ok) return { ok: false, error: `invalid_screens: ${sRes.errors.join('; ')}` };
  return { ok: true, theme: tRes.value, hudLayout: hRes.value, screens: sRes.value };
}

/**
 * Creates the HTTP handler for `/studio/ui/*` endpoints on `studio_bridge.mjs`.
 * @param {object} deps Bridge dependencies.
 */
export function createStudioUiHttpHandler({
  repoRoot,
  cacheDir,
  liveDir,
  requiredToken,
  isAllowedOrigin,
  isLoopbackRemote,
  tokensMatch,
  broadcast,
}) {
  const uiDir = path.join(repoRoot, 'assets/studio/ui');
  const outCssPath = path.join(repoRoot, 'styles/tokens.css');
  const rollbackDir = path.join(cacheDir, 'ui_rollback');
  const uiRenderer = createStudioUiRenderer({ repoRoot });
  let snapshotRev = 0;
  /** @type {number[]} */
  const snapshotTimes = [];
  /** @type {number[]} */
  const renderTimes = [];

  function checkSecurity(req, res, rawUrl, allowedMethods) {
    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(origin)) {
      jsonRes(res, 403, { error: 'forbidden_origin' });
      return null;
    }
    const corsHeaders = origin
      ? {
          'Access-Control-Allow-Origin': String(origin),
          'Access-Control-Allow-Methods': `${allowedMethods.join(', ')}, OPTIONS`,
          'Access-Control-Allow-Headers': 'Content-Type, X-Studio-Token',
          Vary: 'Origin',
        }
      : {};
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return null;
    }
    if (!allowedMethods.includes(req.method)) {
      jsonRes(
        res,
        405,
        { error: 'method_not_allowed' },
        { Allow: `${allowedMethods.join(', ')}, OPTIONS`, ...corsHeaders }
      );
      return null;
    }
    if (!isLoopbackRemote(req)) {
      jsonRes(res, 403, { error: 'loopback_only' }, corsHeaders);
      return null;
    }
    if (!requiredToken) {
      jsonRes(res, 403, { error: 'session_token_required' }, corsHeaders);
      return null;
    }
    const parsedQuery = new URL(rawUrl, 'http://127.0.0.1').searchParams;
    const provided = String(req.headers['x-studio-token'] || parsedQuery.get('token') || '');
    if (!tokensMatch(requiredToken, provided)) {
      jsonRes(res, 401, { error: 'unauthorized' }, corsHeaders);
      return null;
    }
    return corsHeaders;
  }

  function handleState(req, res, rawUrl) {
    const cors = checkSecurity(req, res, rawUrl, ['GET']);
    if (!cors) return;
    try {
      assertConfinedSubdir(repoRoot, uiDir);
      const docs = fs.existsSync(uiDir) ? loadUiDocs(uiDir) : null;
      if (!docs) return jsonRes(res, 404, { error: 'ui_ssot_missing' }, cors);
      const hasRollback = fs.existsSync(path.join(rollbackDir, 'theme.json'));
      const wcag = evaluateThemeContrast(docs.theme);
      jsonRes(res, 200, { ok: true, ...docs, hasRollback, wcag }, cors);
    } catch (err) {
      jsonRes(res, 500, { error: err?.message || 'ui_state_load_failed' }, cors);
    }
  }

  function persistUiBundle(docs, { saveRollback = false } = {}) {
    assertConfinedSubdir(repoRoot, uiDir);
    assertConfinedSubdir(repoRoot, rollbackDir);
    assertConfinedSubdir(repoRoot, path.dirname(outCssPath));
    assertNotSymlink(outCssPath);
    const prev = fs.existsSync(uiDir) ? loadUiDocs(uiDir) : null;
    if (saveRollback && prev) {
      fs.mkdirSync(rollbackDir, { recursive: true });
      writeAtomicJson(path.join(rollbackDir, 'theme.json'), prev.theme);
      writeAtomicJson(path.join(rollbackDir, 'hud_layout.json'), prev.hudLayout);
      writeAtomicJson(path.join(rollbackDir, 'screens.json'), prev.screens);
    }
    const themePath = resolveConfinedFile(uiDir, 'theme.json');
    const hudPath = resolveConfinedFile(uiDir, 'hud_layout.json');
    const screensPath = resolveConfinedFile(uiDir, 'screens.json');
    if (!themePath || !hudPath || !screensPath) throw new Error('ui_path_confinement_failed');
    try {
      writeAtomicJson(themePath, docs.theme);
      writeAtomicJson(hudPath, docs.hudLayout);
      writeAtomicJson(screensPath, docs.screens);
      return compileUiTokens({ uiDir, outCssPath, check: false });
    } catch (err) {
      if (prev) {
        for (const [p, doc] of [
          [themePath, prev.theme],
          [hudPath, prev.hudLayout],
          [screensPath, prev.screens],
        ]) {
          try {
            writeAtomicJson(p, doc);
          } catch {
            /* preserve original error */
          }
        }
      }
      throw err;
    }
  }

  function sendBodyErr(req, res, err, fallbackCode, cors) {
    const status = Number(err?.status) || 400;
    const extra = status === 413 ? { Connection: 'close', ...cors } : cors;
    if (status === 413) res.once('finish', () => req.destroy());
    jsonRes(res, status, { error: err?.message || fallbackCode }, extra);
  }

  function broadcastUiDocsSync(checked) {
    broadcast(
      createStudioMessage(STUDIO_MSG_TYPE.UI_PATCH, STUDIO_ROLE.BRIDGE, {
        scope: 'theme',
        tokens: checked.theme.tokens,
        highContrast: checked.theme.highContrast,
      })
    );
    broadcast(
      createStudioMessage(STUDIO_MSG_TYPE.UI_PATCH, STUDIO_ROLE.BRIDGE, {
        scope: 'hud',
        cssVars: checked.hudLayout.cssVars,
      })
    );
  }

  function handleSave(req, res, rawUrl) {
    const cors = checkSecurity(req, res, rawUrl, ['POST']);
    if (!cors) return;
    readJsonBody(req, MAX_UI_SAVE_BODY_BYTES)
      .then((body) => {
        const checked = validateUiDocsBundle(body);
        if (!checked.ok) return jsonRes(res, 400, { error: checked.error }, cors);
        const wcag = evaluateThemeContrast(checked.theme);
        const wcagHc = evaluateThemeContrast(checked.theme, { useHighContrast: true });
        if (!wcag.passAA || !wcagHc.passAA) {
          return jsonRes(
            res,
            422,
            { error: 'wcag_aa_failed', worstRatio: Math.min(wcag.worstRatio, wcagHc.worstRatio), wcag, wcagHc },
            cors
          );
        }
        const compiled = persistUiBundle(checked, { saveRollback: true });
        broadcastUiDocsSync(checked);
        jsonRes(res, 200, { ok: true, compiled, wcag }, cors);
      })
      .catch((err) => sendBodyErr(req, res, err, 'save_failed', cors));
  }

  function handleRollback(req, res, rawUrl) {
    const cors = checkSecurity(req, res, rawUrl, ['POST']);
    if (!cors) return;
    readJsonBody(req, 4096)
      .then(() => {
        if (!fs.existsSync(path.join(rollbackDir, 'theme.json'))) {
          return jsonRes(res, 404, { error: 'no_rollback_snapshot' }, cors);
        }
        const prev = loadUiDocs(rollbackDir);
        const checked = validateUiDocsBundle(prev);
        if (!checked.ok) return jsonRes(res, 500, { error: checked.error }, cors);
        const compiled = persistUiBundle(checked, { saveRollback: false });
        broadcastUiDocsSync(checked);
        jsonRes(
          res,
          200,
          { ok: true, theme: checked.theme, hudLayout: checked.hudLayout, screens: checked.screens, compiled },
          cors
        );
      })
      .catch((err) => sendBodyErr(req, res, err, 'rollback_failed', cors));
  }

  function handleHudSnapshot(req, res, rawUrl) {
    const cors = checkSecurity(req, res, rawUrl, ['POST']);
    if (!cors) return;
    const now = Date.now();
    while (snapshotTimes.length > 0 && now - snapshotTimes[0] >= 1000) snapshotTimes.shift();
    if (snapshotTimes.length >= 6) return jsonRes(res, 429, { error: 'hud_snapshot_rate_limited' }, cors);
    snapshotTimes.push(now);

    readJsonBody(req, MAX_HUD_SNAPSHOT_BODY_BYTES)
      .then((body) => {
        const aspectPreset = String(body?.aspectPreset || '16:9');
        if (!ASPECT_SET.has(aspectPreset)) return jsonRes(res, 400, { error: 'invalid_aspect_preset' }, cors);
        const b64 = typeof body?.pngBase64 === 'string' ? body.pngBase64.trim() : '';
        if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64))
          return jsonRes(res, 400, { error: 'invalid_png_base64' }, cors);
        const pngBuf = Buffer.from(b64, 'base64');
        if (pngBuf.length < 33 || pngBuf.length > MAX_HUD_SNAPSHOT_PNG_BYTES) {
          return jsonRes(res, 400, { error: 'invalid_png_size' }, cors);
        }
        if (
          !pngBuf.subarray(0, 8).equals(PNG_MAGIC) ||
          pngBuf.readUInt32BE(8) !== 13 ||
          pngBuf.subarray(12, 16).toString('ascii') !== 'IHDR'
        ) {
          return jsonRes(res, 400, { error: 'invalid_png_magic' }, cors);
        }
        const width = pngBuf.readUInt32BE(16);
        const height = pngBuf.readUInt32BE(20);
        if (width < 1 || width > MAX_HUD_SNAPSHOT_DIM || height < 1 || height > MAX_HUD_SNAPSHOT_DIM) {
          return jsonRes(res, 400, { error: 'invalid_png_dimensions' }, cors);
        }
        if (!pngBuf.subarray(pngBuf.length - PNG_IEND.length).equals(PNG_IEND)) {
          return jsonRes(res, 400, { error: 'invalid_png_trailer' }, cors);
        }
        writeConfinedLiveBackdrop(pngBuf);
        snapshotRev += 1;
        const relPath = '.cache/studio/live/hud_snapshot.png';
        const sha16 = crypto.createHash('sha256').update(pngBuf).digest('hex').slice(0, 16);
        const payload = {
          scope: 'hud_snapshot_ready',
          aspectPreset,
          width,
          height,
          bytes: pngBuf.length,
          relPath,
          url: '/live/hud_snapshot.png',
          rev: snapshotRev,
          sha16,
        };
        broadcast(createStudioMessage(STUDIO_MSG_TYPE.UI_PATCH, STUDIO_ROLE.BRIDGE, payload));
        jsonRes(res, 200, { ok: true, ...payload }, cors);
      })
      .catch((err) => sendBodyErr(req, res, err, 'snapshot_failed', cors));
  }

  function mergeRenderInputs(docs, { tokens, highContrastMap, hudCssVars, previewState, aspectPreset }) {
    const mergedTheme = structuredClone(docs.theme);
    const mergedHud = structuredClone(docs.hudLayout);
    if (tokens) {
      const p = validateUiPatchPayload({ scope: 'theme', tokens, highContrast: highContrastMap || undefined });
      if (!p.ok) throw Object.assign(new Error(`invalid_theme_tokens: ${p.error}`), { status: 400 });
      Object.assign(mergedTheme.tokens, p.value.tokens || {});
      if (p.value.highContrast) Object.assign(mergedTheme.highContrast, p.value.highContrast);
    }
    if (hudCssVars) {
      const p = validateUiPatchPayload({ scope: 'hud', cssVars: hudCssVars });
      if (!p.ok) throw Object.assign(new Error(`invalid_hud_vars: ${p.error}`), { status: 400 });
      Object.assign(mergedHud.cssVars, p.value.cssVars || {});
    }
    const cleanState = STATE_SET.has(previewState) ? previewState : 'CORRIDOR';
    const fallbackAspect = cleanState === 'MOBILE' ? '20:9' : '16:9';
    const cleanAspect = ASPECT_SET.has(aspectPreset) ? aspectPreset : fallbackAspect;
    return { mergedTheme, mergedHud, cleanState, cleanAspect };
  }

  function writeConfinedLiveBackdrop(pngBuf) {
    assertConfinedSubdir(repoRoot, liveDir);
    fs.mkdirSync(liveDir, { recursive: true });
    const realLive = assertConfinedSubdir(repoRoot, liveDir);
    writeAtomicBuffer(path.join(realLive, 'hud_snapshot.png'), pngBuf);
  }

  function broadcastRenderedUiState({ tokens, hudCssVars, mergedTheme, mergedHud, rendered, readyPayload }) {
    if (tokens) {
      broadcast(
        createStudioMessage(STUDIO_MSG_TYPE.UI_PATCH, STUDIO_ROLE.BRIDGE, {
          scope: 'theme',
          tokens: mergedTheme.tokens,
          highContrast: mergedTheme.highContrast,
        })
      );
    }
    if (hudCssVars) {
      broadcast(
        createStudioMessage(STUDIO_MSG_TYPE.UI_PATCH, STUDIO_ROLE.BRIDGE, {
          scope: 'hud',
          cssVars: mergedHud.cssVars,
          aspectPreset: rendered.aspectPreset,
          widgets: rendered.measuredWidgets,
        })
      );
    }
    broadcast(createStudioMessage(STUDIO_MSG_TYPE.UI_PATCH, STUDIO_ROLE.BRIDGE, readyPayload));
  }

  async function renderAndPublishBackdrop({
    tokens = null,
    highContrastMap = null,
    hudCssVars = null,
    previewState = 'CORRIDOR',
    aspectPreset = '16:9',
    highContrast = false,
  } = {}) {
    const docs = fs.existsSync(uiDir) ? loadUiDocs(uiDir) : null;
    if (!docs) throw Object.assign(new Error('ui_ssot_missing'), { status: 404 });
    const { mergedTheme, mergedHud, cleanState, cleanAspect } = mergeRenderInputs(docs, {
      tokens,
      highContrastMap,
      hudCssVars,
      previewState,
      aspectPreset,
    });
    const wcag = evaluateThemeContrast(mergedTheme, { useHighContrast: Boolean(highContrast) });
    const rendered = await uiRenderer.renderBackdrop({
      theme: mergedTheme,
      hudLayout: mergedHud,
      previewState: cleanState,
      aspectPreset: cleanAspect,
      highContrast: Boolean(highContrast),
    });
    writeConfinedLiveBackdrop(rendered.pngBuf);
    snapshotRev += 1;
    const sha16 = crypto.createHash('sha256').update(rendered.pngBuf).digest('hex').slice(0, 16);
    const readyPayload = {
      scope: 'hud_snapshot_ready',
      aspectPreset: rendered.aspectPreset,
      previewState: rendered.previewState,
      width: rendered.width,
      height: rendered.height,
      bytes: rendered.pngBuf.length,
      renderMs: rendered.renderMs,
      relPath: '.cache/studio/live/hud_snapshot.png',
      url: '/live/hud_snapshot.png',
      rev: snapshotRev,
      sha16,
      measuredWidgets: rendered.measuredWidgets,
      wcagWorstRatio: wcag.worstRatio,
      wcagPassAA: wcag.passAA,
    };
    broadcastRenderedUiState({ tokens, hudCssVars, mergedTheme, mergedHud, rendered, readyPayload });
    return { ...readyPayload, wcag };
  }

  function tryConsumeRenderQuota() {
    const now = Date.now();
    while (renderTimes.length > 0 && now - renderTimes[0] >= 1000) renderTimes.shift();
    if (renderTimes.length >= 12) return false;
    renderTimes.push(now);
    return true;
  }

  function handleRender(req, res, rawUrl) {
    const cors = checkSecurity(req, res, rawUrl, ['POST']);
    if (!cors) return;
    if (!tryConsumeRenderQuota()) return jsonRes(res, 429, { error: 'ui_render_rate_limited' }, cors);

    readJsonBody(req, MAX_UI_SAVE_BODY_BYTES)
      .then((body) =>
        renderAndPublishBackdrop({
          tokens: body?.tokens || body?.theme?.tokens || null,
          highContrastMap: body?.highContrastMap || body?.theme?.highContrast || null,
          hudCssVars: body?.hudCssVars || body?.hudLayout?.cssVars || null,
          previewState: body?.previewState || 'CORRIDOR',
          aspectPreset: body?.aspectPreset || '16:9',
          highContrast: Boolean(body?.highContrast),
        })
      )
      .then((result) => jsonRes(res, 200, { ok: true, ...result }, cors))
      .catch((err) => sendBodyErr(req, res, err, 'render_failed', cors));
  }

  function handleUiRoute(req, res, rawUrl, urlPath) {
    if (urlPath === '/studio/ui/state') return (handleState(req, res, rawUrl), true);
    if (urlPath === '/studio/ui/save') return (handleSave(req, res, rawUrl), true);
    if (urlPath === '/studio/ui/rollback') return (handleRollback(req, res, rawUrl), true);
    if (urlPath === '/studio/ui/hud-snapshot') return (handleHudSnapshot(req, res, rawUrl), true);
    if (urlPath === '/studio/ui/render') return (handleRender(req, res, rawUrl), true);
    return false;
  }

  handleUiRoute.renderAndPublishBackdrop = renderAndPublishBackdrop;
  handleUiRoute.tryConsumeRenderQuota = tryConsumeRenderQuota;
  handleUiRoute.dispose = () => uiRenderer.dispose();
  return handleUiRoute;
}
