import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  compressBuffer,
  contentHash,
  extractBgmInlineModule,
  isCompressiblePath,
  minifyCss,
  rewriteBgmHtml,
  rewriteIndexHtml,
} from '../scripts/lib/build_prod_helpers.mjs';
import { buildProd } from '../scripts/build_prod.mjs';
import { auditBootBudgets } from '../scripts/check_boot_budgets.mjs';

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
    assert.ok(indexHtml.includes(manifest.entries.css));
    assert.ok(indexHtml.includes('__GI_PREBAKED_PROMISE__'));
    assert.ok(indexHtml.includes('__CAMPAIGN_REPLAY_PROMISE__'));

    const bgmHtml = fs.readFileSync(path.join(distDir, 'bgm.html'), 'utf8');
    assert.ok(!bgmHtml.includes('importmap'));
    assert.ok(bgmHtml.includes(manifest.entries.bgmJs));

    for (const rel of [manifest.entries.mainJs, manifest.entries.css, 'assets/gi/sectors.gi.bin']) {
      assert.ok(fs.existsSync(path.join(distDir, rel)), `Missing ${rel}`);
      assert.ok(fs.existsSync(path.join(distDir, `${rel}.br`)), `Missing ${rel}.br`);
      assert.ok(fs.existsSync(path.join(distDir, `${rel}.gz`)), `Missing ${rel}.gz`);
    }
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

    const budgetAudit = auditBootBudgets({ checkDist: true });
    assert.equal(budgetAudit.ok, true, `Boot budget gate failed: ${budgetAudit.failures.join('; ')}`);
  });
});
