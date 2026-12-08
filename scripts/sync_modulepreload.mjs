#!/usr/bin/env node
/**
 * Auto-syncs `<link rel="modulepreload" ... />` tags in `index.html` from the exact static
 * ES module dependency graph rooted at `src/main.js` (strictly excluding dynamic `import()` chunks).
 *
 * Usage:
 *   node scripts/sync_modulepreload.mjs          # update index.html in place
 *   node scripts/sync_modulepreload.mjs --check  # exit 1 if index.html drifted
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX_HTML_PATH = path.join(ROOT, 'index.html');
const ENTRY_REL = 'src/main.js';
const CHECK_ONLY = process.argv.includes('--check');

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

export function extractStaticSpecifiers(src) {
  const clean = stripComments(src);
  const out = [];
  const staticRe = /(?:^|\n)\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  for (const m of clean.matchAll(staticRe)) {
    const spec = m[1];
    if (spec) out.push(spec);
  }
  return out;
}

export function resolveModuleRelPath(spec, importerRel) {
  if (spec === 'three') return 'vendor/three/build/three.module.js';
  if (spec.startsWith('three/addons/')) {
    return `vendor/three/examples/jsm/${spec.slice('three/addons/'.length)}`;
  }
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  const abs = path.resolve(ROOT, path.dirname(importerRel), spec);
  return path.relative(ROOT, abs).replace(/\\/g, '/');
}

export function collectStaticBootModules(entryRel = ENTRY_REL) {
  const visited = new Set();
  const queue = [entryRel];
  while (queue.length > 0) {
    const rel = queue.shift();
    if (visited.has(rel)) continue;
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    visited.add(rel);
    const src = fs.readFileSync(abs, 'utf8');
    for (const spec of extractStaticSpecifiers(src)) {
      const target = resolveModuleRelPath(spec, rel);
      if (target && !visited.has(target)) queue.push(target);
    }
  }
  const vendor = [...visited].filter((f) => f.startsWith('vendor/')).sort();
  const app = [...visited].filter((f) => !f.startsWith('vendor/')).sort();
  return [...vendor, ...app];
}

export function extractExistingPreloads(html) {
  const matches = [];
  const re = /<link\s+rel="modulepreload"\s+href="\.\/([^"]+)"\s*\/>/g;
  for (const m of html.matchAll(re)) matches.push(m[1]);
  return matches;
}

function replacePreloadBlock(html, modules) {
  const block = modules.map((m) => `    <link rel="modulepreload" href="./${m}" />`).join('\n');
  const blockRe = /([ \t]*<link\s+rel="modulepreload"\s+href="\.\/[^"]+"\s*\/>\n?)+/;
  if (!blockRe.test(html)) {
    throw new Error('Could not locate existing `<link rel="modulepreload">` block in index.html');
  }
  return html.replace(blockRe, `${block}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const expected = collectStaticBootModules(ENTRY_REL);
  const actual = extractExistingPreloads(html);
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const missing = expected.filter((m) => !actualSet.has(m));
  const extra = actual.filter((m) => !expectedSet.has(m));

  if (CHECK_ONLY) {
    if (missing.length || extra.length) {
      console.error(
        `[modulepreload:check] DRIFT DETECTED (missing=${missing.length}, extra=${extra.length}) — run \`task boot:preload:sync\`.`
      );
      if (missing.length) console.error('  Missing:', missing.slice(0, 12).join(', '));
      if (extra.length) console.error('  Extra:', extra.slice(0, 12).join(', '));
      process.exit(1);
    }
    console.log(`[modulepreload:check] OK (${expected.length} static boot modules preloaded in index.html).`);
    process.exit(0);
  }

  const nextHtml = replacePreloadBlock(html, expected);
  if (nextHtml !== html) fs.writeFileSync(INDEX_HTML_PATH, nextHtml, 'utf8');
  console.log(
    `[modulepreload:sync] Synced ${expected.length} static boot modules in index.html (added=${missing.length}, removed=${extra.length}).`
  );
}
