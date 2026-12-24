#!/usr/bin/env node
/**
 * Fast zero-dep guard verifying that `node_modules/` matches `package-lock.json`.
 * Exits 0 when all declared root dependencies/devDependencies exist on disk at the
 * exact locked version; exits 1 otherwise so Go-Task `deps:sync` runs `npm ci`.
 */
import fs from 'node:fs';
import path from 'node:path';

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function isSynced(rootDir = process.cwd()) {
  const lock = readJsonSafe(path.join(rootDir, 'package-lock.json'));
  const installed = readJsonSafe(path.join(rootDir, 'node_modules', '.package-lock.json'));
  if (!lock?.packages || !installed?.packages) return false;

  const rootPkg = lock.packages[''] || {};
  const names = [...Object.keys(rootPkg.dependencies || {}), ...Object.keys(rootPkg.devDependencies || {})];

  for (const name of names) {
    const key = `node_modules/${name}`;
    const wantVer = lock.packages[key]?.version;
    const gotVer = installed.packages[key]?.version;
    if (!wantVer || wantVer !== gotVer) return false;
    if (!fs.existsSync(path.join(rootDir, key, 'package.json'))) return false;
  }
  const srcGltf = path.join(rootDir, 'node_modules/three/examples/jsm/loaders/GLTFLoader.js');
  const vendGltf = path.join(rootDir, 'vendor/three/examples/jsm/loaders/GLTFLoader.js');
  if (fs.existsSync(srcGltf)) {
    if (!fs.existsSync(vendGltf)) return false;
    if (!fs.readFileSync(srcGltf).equals(fs.readFileSync(vendGltf))) return false;
  }
  return true;
}

process.exit(isSynced() ? 0 : 1);
