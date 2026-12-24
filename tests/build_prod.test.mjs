import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  compressBuffer,
  computeScriptSha256,
  contentHash,
  extractBgmInlineModule,
  extractCspScriptSrc,
  extractHtaccessScriptSrc,
  hardenProdHtaccess,
  isCompressiblePath,
  minifyCss,
  rewriteBgmHtml,
  rewriteIndexHtml,
} from '../scripts/lib/build_prod_helpers.mjs';
import { buildProd } from '../scripts/build_prod.mjs';
import { auditBootBudgets } from '../scripts/check_boot_budgets.mjs';
import { BOOT_PREFETCH_SPEC, prefetchBootAssets, resolvePrefetchCloudPanoUrl } from '../src/app/bootPrefetch.js';
import { STORAGE_KEY } from '../src/core/settings.js';

describe('build_prod_helpers', () => {
  it('computes deterministic short SHA-256 content hashes', () => {
    const h1 = contentHash('iron-bastion');
    const h2 = contentHash('iron-bastion');
    const h3 = contentHash('iron-bastion-v2');
    assert.equal(h1.length, 8);
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
    assert.equal(contentHash('iron-bastion', 12).length, 12);
  });

  it('minifies CSS while preserving media query spacing', () => {
    const css = `
      /* Header comment: Safari doesn't choke on apostrophes */
      body {
        margin: 0;
        color: #fff;
      }
      @media (max-width: 600px) and (orientation: portrait) {
        .hud > .bar { padding: 4px 8px; }
        wa-page :is(*, *:after) { box-sizing: border-box; mask: url('data:image/svg+xml;utf8,<svg><path d="M 1 2"/></svg>'); }
      }
    `;
    const min = minifyCss(css);
    assert.ok(!min.includes('/*'));
    assert.ok(min.includes('body{margin:0;color:#fff}'));
    assert.ok(min.includes('@media (max-width:600px) and (orientation:portrait)'));
    assert.ok(min.includes('.hud>.bar{padding:4px 8px}'));
    assert.ok(min.includes('wa-page :is(*,*:after)'), 'Descendant space before :is() must be preserved');
    assert.ok(
      min.includes('data:image/svg+xml;utf8,<svg><path d="M 1 2"/></svg>'),
      'data URI must not be mangled'
    );
  });

  it('rewrites index.html removing importmap and dev preloads and injecting hashed assets', () => {
    const html = `<!doctype html><html><head><title>IB</title>
    <script type="importmap">{"imports":{"three":"./vendor/three/build/three.module.js"}}</script>
    <link rel="modulepreload" href="./src/main.js" />
    <link rel="stylesheet" href="styles/tokens.css" />
    <link rel="stylesheet" href="styles/components.css" />
    <link rel="stylesheet" href="styles/main.css" />
    </head><body><script type="module" src="src/main.js"></script></body></html>`;

    const out = rewriteIndexHtml(html, {
      mainFile: 'assets/main-12345678.js',
      preloadFiles: ['assets/vendor-three-abcdef12.js'],
      cssFile: 'assets/app-99887766.css',
    });

    assert.ok(!out.includes('importmap'));
    assert.ok(!out.includes('src/main.js'));
    assert.ok(out.includes('<link rel="modulepreload" href="./assets/vendor-three-abcdef12.js" />'));
    assert.ok(out.includes('<link rel="stylesheet" href="./assets/app-99887766.css" />'));
    assert.ok(out.includes('<script type="module" src="./assets/main-12345678.js"></script>'));
  });

  it('throws clear errors when index.html markers are missing', () => {
    assert.throws(
      () =>
        rewriteIndexHtml('<title>x</title><script type="module" src="src/main.js"></script>', {
          mainFile: 'a.js',
          cssFile: 'a.css',
        }),
      /dev stylesheet links/
    );
    assert.throws(
      () =>
        rewriteIndexHtml(
          '<link rel="stylesheet" href="styles/tokens.css" /><link rel="stylesheet" href="styles/components.css" /><link rel="stylesheet" href="styles/main.css" />',
          { mainFile: 'a.js', cssFile: 'a.css' }
        ),
      /src\/main\.js/
    );
    assert.throws(
      () =>
        rewriteIndexHtml(
          '<link rel="stylesheet" href="styles/tokens.css" /><link rel="stylesheet" href="styles/components.css" /><link rel="stylesheet" href="styles/main.css" /><script type="module" src="src/main.js"></script>',
          { mainFile: 'a.js', cssFile: 'a.css', bootPrefetchFile: 'assets/boot-prefetch-12345678.js' }
        ),
      /bootPrefetch\.js/
    );
    assert.throws(
      () =>
        rewriteIndexHtml(
          '<link rel="stylesheet" href="styles/tokens.css" /><link rel="stylesheet" href="styles/components.css" /><link rel="stylesheet" href="styles/main.css" /><script type="module" src="src/app/bootPrefetch.js"></script><script type="module" src="src/main.js"></script>',
          { mainFile: 'a.js', cssFile: 'a.css' }
        ),
      /bootPrefetchFile was not provided/
    );
    assert.equal(
      extractCspScriptSrc("default-src 'self'; script-src 'self' 'sha256-abc='; object-src 'none'"),
      "'self' 'sha256-abc='"
    );
    assert.equal(extractCspScriptSrc(''), '');
  });

  it('strips dev importmap CSP hashes in dist/.htaccess while keeping dev hashes aligned with HTML', () => {
    const devHtaccess = fs.readFileSync(path.resolve('.htaccess'), 'utf8');
    const scriptSrc = extractHtaccessScriptSrc(devHtaccess);
    assert.ok(scriptSrc.includes("'self'"), '.htaccess must allow script-src self');
    assert.ok(!scriptSrc.includes('unsafe-inline'), '.htaccess script-src must forbid unsafe-inline');

    const indexRaw = fs.readFileSync(path.resolve('index.html'), 'utf8');
    const bgmRaw = fs.readFileSync(path.resolve('bgm.html'), 'utf8');
    const indexMap = indexRaw.match(/<script\s+type="importmap">([\s\S]*?)<\/script>/)?.[1];
    const bgmMap = bgmRaw.match(/<script\s+type="importmap">([\s\S]*?)<\/script>/)?.[1];
    assert.ok(indexMap && bgmMap, 'Dev entrypoints must define importmaps');
    assert.ok(
      scriptSrc.includes(`'${computeScriptSha256(indexMap)}'`),
      '.htaccess must match index.html importmap sha256'
    );
    assert.ok(
      scriptSrc.includes(`'${computeScriptSha256(bgmMap)}'`),
      '.htaccess must match bgm.html importmap sha256'
    );

    const prodHtaccess = hardenProdHtaccess(devHtaccess);
    const prodScriptSrc = extractHtaccessScriptSrc(prodHtaccess);
    assert.equal(prodScriptSrc, "'self'", 'Production dist/.htaccess must enforce pure script-src self');
  });

  it('prefetchBootAssets preloads GI, conditional campaign replay, and Google Fonts without inline JS', async () => {
    const calls = [];
    const appended = [];
    const fakeBuf = new ArrayBuffer(8);
    const fakeFetch = async (url) => {
      calls.push(url);
      return url.includes('gi') ? { ok: true, arrayBuffer: async () => fakeBuf } : { ok: false };
    };
    const fakeDoc = {
      head: { appendChild: (el) => appended.push(el) },
      createElement: (tag) => ({ tag, rel: '', href: '' }),
    };

    const winNormal = { location: { search: '' } };
    prefetchBootAssets(winNormal, fakeDoc, fakeFetch);
    assert.equal(winNormal.__THREE_SOURCE__, BOOT_PREFETCH_SPEC.threeSource);
    assert.equal(await winNormal.__GI_PREBAKED_PROMISE__, fakeBuf);
    assert.equal(await winNormal.__PHASE1_MIDI_PROMISE__, null);
    assert.equal(await winNormal.__CAMPAIGN_REPLAY_PROMISE__, null);
    assert.deepEqual(calls, [
      BOOT_PREFETCH_SPEC.giBinUrl,
      BOOT_PREFETCH_SPEC.aoUv2BinUrl,
      BOOT_PREFETCH_SPEC.aoBentBinUrl,
      BOOT_PREFETCH_SPEC.phase1MidiUrl,
      BOOT_PREFETCH_SPEC.campaignReplayUrl,
    ]);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].href, BOOT_PREFETCH_SPEC.googleFontsUrl);

    calls.length = 0;
    const winCapture = { location: { search: '?capture=1' } };
    const failingFetch = async (url) => {
      calls.push(url);
      throw new Error('offline');
    };
    prefetchBootAssets(winCapture, fakeDoc, failingFetch);
    assert.equal(await winCapture.__GI_PREBAKED_PROMISE__, null);
    assert.equal(await winCapture.__PHASE1_MIDI_PROMISE__, null);
    assert.equal(winCapture.__CAMPAIGN_REPLAY_PROMISE__, undefined);
    assert.deepEqual(calls, [
      BOOT_PREFETCH_SPEC.giBinUrl,
      BOOT_PREFETCH_SPEC.aoUv2BinUrl,
      BOOT_PREFETCH_SPEC.aoBentBinUrl,
      BOOT_PREFETCH_SPEC.phase1MidiUrl,
    ]);

    // Cover campaign replay ok + error branches and missing fetch/head gracefully
    const winOk = { location: {} };
    const replayOkFetch = async (url) =>
      url.includes('gi') ? { ok: false } : { ok: true, arrayBuffer: async () => fakeBuf };
    prefetchBootAssets(winOk, fakeDoc, replayOkFetch);
    assert.equal(await winOk.__GI_PREBAKED_PROMISE__, null);
    assert.equal(await winOk.__CAMPAIGN_REPLAY_PROMISE__, fakeBuf);

    const winRejectAll = { location: { search: '' } };
    prefetchBootAssets(winRejectAll, { head: null }, failingFetch);
    assert.equal(await winRejectAll.__GI_PREBAKED_PROMISE__, null);
    assert.equal(await winRejectAll.__CAMPAIGN_REPLAY_PROMISE__, null);

    // Safe no-op when win/doc or fetch missing
    prefetchBootAssets({ location: { search: '' } }, { head: null }, null);
    prefetchBootAssets(null, null, fakeFetch);
  });

  it('extracts and rewrites bgm.html inline module cleanly', () => {
    const html = `<html><head><title>BGM</title></head><body>
      <script type="importmap">{"imports":{"three":"./vendor/three/build/three.module.js"}}</script>
      <script type="module">import { SoundEngine } from './src/audio/SoundEngine.js';</script>
    </body></html>`;
    const src = extractBgmInlineModule(html);
    assert.ok(src.includes('SoundEngine'));

    const out = rewriteBgmHtml(html, {
      bgmFile: 'assets/bgm-11223344.js',
      preloadFiles: ['assets/SoundEngine-55667788.js'],
    });
    assert.ok(!out.includes('importmap'));
    assert.ok(out.includes('<link rel="modulepreload" href="./assets/SoundEngine-55667788.js" />'));
    assert.ok(out.includes('<script type="module" src="./assets/bgm-11223344.js"></script>'));

    assert.throws(() => extractBgmInlineModule('<html></html>'), /inline <script type="module">/);
    assert.throws(() => rewriteBgmHtml('<html></html>', { bgmFile: 'b.js' }), /inline <script type="module">/);
  });

  it('compresses buffers with gzip and brotli round-trip and detects compressible paths', () => {
    const payload = Buffer.from('Iron Bastion Three.js WebGL2 '.repeat(200), 'utf8');
    const { gz, br } = compressBuffer(payload);
    assert.ok(gz.length < payload.length);
    assert.ok(br.length < gz.length);
    assert.deepEqual(zlib.gunzipSync(gz), payload);
    assert.deepEqual(zlib.brotliDecompressSync(br), payload);

    assert.equal(isCompressiblePath('assets/main-12345678.js'), true);
    assert.equal(isCompressiblePath('assets/gi/sectors.gi.bin'), true);
    assert.equal(isCompressiblePath('assets/studio/arwing_mk4.glb'), true);
    assert.equal(isCompressiblePath('assets/bgm/level1.mid'), true);
    assert.equal(isCompressiblePath('replays/campaign.ibr2'), false);
    assert.equal(isCompressiblePath('assets/icon.png'), false);
    assert.equal(isCompressiblePath('api/telemetry.php'), false);
  });
});

describe('buildProd end-to-end', () => {
  it('produces dist/ with hashed bundles, pre-compressed .br/.gz, and excludes debug traces', async () => {
    const manifest = await buildProd({ silent: true });
    const distDir = path.resolve('dist');

    assert.ok(manifest.entries.mainJs.startsWith('assets/main-'));
    assert.ok(manifest.entries.bootPrefetchJs.startsWith('assets/boot-prefetch-'));
    assert.ok(manifest.entries.bgmJs.startsWith('assets/bgm-'));
    assert.ok(manifest.entries.css.startsWith('assets/app-'));
    assert.ok(manifest.entries.mainPreloads.some((f) => f.includes('vendor-three-')));
    const replayBarChunk = manifest.chunks.find((c) => c.name === 'replayBar');
    assert.ok(replayBarChunk, 'replayBar must emit a dedicated lazy chunk');
    assert.equal(replayBarChunk.isDynamicEntry, true);
    assert.equal(manifest.entries.mainPreloads.includes(replayBarChunk.file), false);

    const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    assert.ok(!indexHtml.includes('importmap'));
    assert.ok(indexHtml.includes(manifest.entries.mainJs));
    assert.ok(indexHtml.includes(manifest.entries.bootPrefetchJs));
    assert.ok(indexHtml.includes(manifest.entries.css));
    assert.equal(
      /<script(?![^>]*\bsrc=)[^>]*>/i.test(indexHtml),
      false,
      'Production dist/index.html must contain zero inline <script> tags'
    );
    const bootPrefetchBundle = fs.readFileSync(path.join(distDir, manifest.entries.bootPrefetchJs), 'utf8');
    assert.ok(bootPrefetchBundle.includes('__GI_PREBAKED_PROMISE__'));
    assert.ok(bootPrefetchBundle.includes('__PHASE1_MIDI_PROMISE__'));
    assert.ok(bootPrefetchBundle.includes('__CAMPAIGN_REPLAY_PROMISE__'));

    const bgmHtml = fs.readFileSync(path.join(distDir, 'bgm.html'), 'utf8');
    assert.ok(!bgmHtml.includes('importmap'));
    assert.ok(bgmHtml.includes(manifest.entries.bgmJs));
    assert.equal(
      /<script(?![^>]*\bsrc=)[^>]*>/i.test(bgmHtml),
      false,
      'Production dist/bgm.html must contain zero inline <script> tags'
    );

    for (const rel of [
      manifest.entries.mainJs,
      manifest.entries.css,
      'assets/gi/sectors.gi.bin',
      'assets/audio/bgm-bank.ibsf.bin',
      'assets/bgm/level1.mid',
      'assets/bgm/boss1.mid',
      'assets/bgm/level2.mid',
      'assets/bgm/boss2.mid',
      'assets/bgm/level3.mid',
      'assets/bgm/boss3.mid',
    ]) {
      assert.ok(fs.existsSync(path.join(distDir, rel)), `Missing ${rel}`);
      assert.ok(fs.existsSync(path.join(distDir, `${rel}.br`)), `Missing ${rel}.br`);
      assert.ok(fs.existsSync(path.join(distDir, `${rel}.gz`)), `Missing ${rel}.gz`);
    }
    assert.ok(
      fs.existsSync(path.join(distDir, 'assets/audio/FluidR3_GM.LICENSE.txt')),
      'Missing FluidR3_GM MIT license notice in dist/assets/audio/'
    );
    assert.ok(fs.existsSync(path.join(distDir, 'replays/campaign.ibr2')), 'Missing replays/campaign.ibr2');
    assert.equal(
      fs.existsSync(path.join(distDir, 'replays/campaign.ibr2.gz')),
      false,
      'Already-gzipped .ibr2 must not be double-compressed'
    );

    for (const rel of [
      'api/dashboard.php',
      'api/assets/dashboard.js',
      'api/assets/dashboard.js.br',
      'api/assets/dashboard.css',
      'api/assets/dashboard.css.br',
      'vendor/webawesome/styles/webawesome.css',
      'vendor/webawesome/styles/webawesome.css.br',
    ]) {
      assert.ok(fs.existsSync(path.join(distDir, rel)), `Missing ${rel}`);
    }
    const bundledDashJs = fs.readFileSync(path.join(distDir, 'api/assets/dashboard.js'), 'utf8');
    assert.ok(!bundledDashJs.includes('../../vendor/webawesome'), 'dashboard.js must inline Web Awesome chunks');
    const bundledWaCss = fs.readFileSync(path.join(distDir, 'vendor/webawesome/styles/webawesome.css'), 'utf8');
    assert.ok(!bundledWaCss.includes('@import'), 'webawesome.css must inline @import stylesheets');

    const replayFiles = fs.readdirSync(path.join(distDir, 'replays'));
    assert.ok(replayFiles.some((f) => f.endsWith('.ibr2')));
    assert.ok(!replayFiles.some((f) => f.endsWith('.replay.json')));
    assert.ok(!replayFiles.some((f) => f.endsWith('.trace.json') || f.endsWith('.trace.bin')));

    const htaccess = fs.readFileSync(path.join(distDir, '.htaccess'), 'utf8');
    assert.ok(htaccess.includes('max-age=31536000, immutable'));
    assert.ok(htaccess.includes('AddEncoding br .br'));
    assert.ok(
      htaccess.includes('RewriteCond %{REQUEST_FILENAME}.br -f'),
      'dist/.htaccess must not escape dot in REQUEST_FILENAME.br file existence check (breaks LiteSpeed/Apache)'
    );
    assert.ok(
      htaccess.includes('RewriteCond %{REQUEST_FILENAME}.gz -f'),
      'dist/.htaccess must not escape dot in REQUEST_FILENAME.gz file existence check'
    );
    assert.ok(
      !/%\{REQUEST_FILENAME\}\\\.(?:br|gz)/.test(htaccess),
      'dist/.htaccess must never escape dots in RewriteCond TestString (breaks LiteSpeed -f)'
    );
    assert.ok(
      htaccess.includes('RewriteCond %{HTTPS}:%{HTTP:Accept-Encoding}:%{HTTP:Sec-Fetch-Dest} ^on::.+$ [NC,OR]'),
      'dist/.htaccess must include o2switch-PowerBoost-v3 HTTPS empty-Accept-Encoding browser .br fallback'
    );
    assert.ok(
      htaccess.includes('RewriteRule ^(.+\\.(?:js|mjs|css|bin|glb|svg|mid))$ $1.br [L,E=no-gzip:1,E=no-brotli:1]'),
      'PowerBoost empty-Accept-Encoding .br fallback must stay scoped to static code/binary assets (excluding html/json)'
    );
    assert.equal(extractHtaccessScriptSrc(htaccess), "'self'", 'dist/.htaccess must enforce pure script-src self');
    assert.ok(htaccess.includes('env=!IS_DOCS'), 'dist/.htaccess must exclude docs/ from game CSP');

    const budgetAudit = auditBootBudgets({ checkDist: true });
    assert.equal(budgetAudit.ok, true, `Boot budget gate failed: ${budgetAudit.failures.join('; ')}`);
  });

  it('resolvePrefetchCloudPanoUrl honors URL override, saved settings, and coarse pointer', () => {
    assert.equal(
      BOOT_PREFETCH_SPEC.settingsStorageKey,
      STORAGE_KEY,
      'BOOT_PREFETCH_SPEC.settingsStorageKey must match src/core/settings.js STORAGE_KEY'
    );
    assert.equal(resolvePrefetchCloudPanoUrl(null), BOOT_PREFETCH_SPEC.cloudPanoUrl);
    assert.equal(resolvePrefetchCloudPanoUrl({ location: { search: '?cloudMode=0' } }), '');
    assert.equal(
      resolvePrefetchCloudPanoUrl({ location: { search: '?cloudMode=1' } }),
      BOOT_PREFETCH_SPEC.cloudPanoLiteUrl
    );
    assert.equal(
      resolvePrefetchCloudPanoUrl({ location: { search: '?cloudMode=2' } }),
      BOOT_PREFETCH_SPEC.cloudPanoUrl
    );
    const withSaved = (val) => ({
      location: { search: '' },
      localStorage: { getItem: () => val },
      matchMedia: () => ({ matches: false }),
    });
    assert.equal(resolvePrefetchCloudPanoUrl(withSaved(JSON.stringify({ cloudMode: 0 }))), '');
    assert.equal(
      resolvePrefetchCloudPanoUrl(withSaved(JSON.stringify({ cloudMode: 1 }))),
      BOOT_PREFETCH_SPEC.cloudPanoLiteUrl
    );
    assert.equal(
      resolvePrefetchCloudPanoUrl(withSaved(JSON.stringify({ cloudMode: 3 }))),
      BOOT_PREFETCH_SPEC.cloudPanoUrl
    );
    assert.equal(
      resolvePrefetchCloudPanoUrl(withSaved(JSON.stringify({ preset: 'MOBILE' }))),
      BOOT_PREFETCH_SPEC.cloudPanoLiteUrl
    );
    assert.equal(
      resolvePrefetchCloudPanoUrl(withSaved(JSON.stringify({ preset: 'HIGH' }))),
      BOOT_PREFETCH_SPEC.cloudPanoUrl
    );
    assert.equal(resolvePrefetchCloudPanoUrl(withSaved('{bad-json')), BOOT_PREFETCH_SPEC.cloudPanoUrl);
    assert.equal(
      resolvePrefetchCloudPanoUrl({
        location: { search: '' },
        matchMedia: () => ({ matches: true }),
      }),
      BOOT_PREFETCH_SPEC.cloudPanoLiteUrl
    );
  });

  it('prefetchBootAssets preloads cloud panorama via Image without duplicate fetch', async () => {
    let createdImg = null;
    class FakeImage {
      constructor() {
        createdImg = this;
      }
      set src(v) {
        this._src = v;
        queueMicrotask(() => this.onload?.());
      }
      get src() {
        return this._src;
      }
    }
    const win = {
      location: { search: '' },
      Image: FakeImage,
      matchMedia: () => ({ matches: false }),
    };
    const doc = { head: { appendChild: () => {} }, createElement: () => ({}) };
    prefetchBootAssets(win, doc, () =>
      Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)) })
    );
    assert.equal(win.__CLOUD_PANO_PRELOAD__.url, BOOT_PREFETCH_SPEC.cloudPanoUrl);
    const loaded = await win.__CLOUD_PANO_PRELOAD__.promise;
    assert.equal(loaded, createdImg);
  });
});
