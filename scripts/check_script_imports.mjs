#!/usr/bin/env node
/**
 * Static ESM named-import verifier across all `scripts/**\/*.mjs` files.
 * Catches broken relative imports (e.g. removed helper exports in `scripts/lib/*.mjs`)
 * that `node --check` syntax checks miss, without executing any script.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS_DIR = path.join(ROOT, 'scripts');

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function walkMjs(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkMjs(full));
    else if (ent.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function parseExportedNames(filePath, visited = new Set()) {
  const abs = path.resolve(filePath);
  if (visited.has(abs) || !fs.existsSync(abs)) return new Set();
  visited.add(abs);
  const src = stripComments(fs.readFileSync(abs, 'utf8'));
  const names = new Set();

  for (const m of src.matchAll(/\bexport\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) {
    names.add(m[1]);
  }
  for (const m of src.matchAll(/\bexport\s*\{([^}]+)\}(?:\s*from\s*['"]([^'"]+)['"])?/g)) {
    for (const part of m[1].split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const asParts = trimmed.split(/\s+as\s+/);
      names.add((asParts[1] || asParts[0]).trim());
    }
  }
  for (const m of src.matchAll(/\bexport\s+\*\s+from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const target = path.resolve(path.dirname(abs), spec);
      for (const n of parseExportedNames(target, visited)) names.add(n);
    }
  }
  return names;
}

const exportCache = new Map();
function getExports(absPath) {
  if (!exportCache.has(absPath)) exportCache.set(absPath, parseExportedNames(absPath));
  return exportCache.get(absPath);
}

function checkFileImports(filePath) {
  const src = stripComments(fs.readFileSync(filePath, 'utf8'));
  const errors = [];
  const importRe = /\bimport\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g;
  for (const m of src.matchAll(importRe)) {
    const spec = m[2];
    if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
    const target = path.resolve(path.dirname(filePath), spec);
    const relSrc = path.relative(ROOT, filePath);
    if (!fs.existsSync(target)) {
      errors.push(`${relSrc}: missing module '${spec}'`);
      continue;
    }
    const exportsSet = getExports(target);
    for (const part of m[1].split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const importedName = trimmed.split(/\s+as\s+/)[0].trim();
      if (!exportsSet.has(importedName)) {
        errors.push(`${relSrc}: '${spec}' does not export '${importedName}'`);
      }
    }
  }
  return errors;
}

const files = walkMjs(SCRIPTS_DIR);
const allErrors = files.flatMap(checkFileImports);
if (allErrors.length) {
  console.error('[scripts:imports] FAIL:');
  for (const e of allErrors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`[scripts:imports] OK (${files.length} scripts checked, 0 broken relative exports).`);
