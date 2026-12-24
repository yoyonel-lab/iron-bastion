#!/usr/bin/env node
// @ts-check
/**
 * One-Shot Procedural -> GLB Seed Exporter for Iron Bastion Phase 0.5 Spike (`arwing_mk4`, `radar_bastion`).
 * Preserves UV0, UV1 (Baked AO R8 `UVMap_AO`), vertex colors, `_ib_part_id`, `_ib_ao_occ`, `_ib_nozzle_mask`,
 * plus named Empties for `ARWING_ANCHORS` and `RCS_JET_SPECS`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { ARWING_ANCHORS, RCS_JET_SPECS } from '../src/core/worldSpecs.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createRadarBastion } from '../src/entities/scenery.js';
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, '.cache/studio/seeds');

/** Minimal Node `FileReader` polyfill required by Three.js `GLTFExporter` in headless Node. */
function installNodeFileReaderPolyfill() {
  if (typeof globalThis.FileReader !== 'undefined') return;
  globalThis.FileReader = class NodeFileReader {
    readAsArrayBuffer(blob) {
      blob
        .arrayBuffer()
        .then((buf) => {
          this.result = buf;
          this.onloadend?.();
        })
        .catch((err) => this.onerror?.(err));
    }
    readAsDataURL(blob) {
      blob
        .arrayBuffer()
        .then((buf) => {
          this.result = `data:application/octet-stream;base64,${Buffer.from(buf).toString('base64')}`;
          this.onloadend?.();
        })
        .catch((err) => this.onerror?.(err));
    }
  };
}

function toFloat1Attr(attr) {
  return new THREE.BufferAttribute(new Float32Array(attr.array), 1);
}

function cloneGeoForGltf(srcGeo) {
  const geo = srcGeo.clone();
  if (geo.attributes.aAoUv) {
    geo.setAttribute('uv1', geo.attributes.aAoUv.clone());
    geo.deleteAttribute('aAoUv');
  }
  if (geo.attributes.aPartId) {
    geo.setAttribute('_ib_part_id', toFloat1Attr(geo.attributes.aPartId));
    geo.deleteAttribute('aPartId');
  }
  if (geo.attributes.aAoOcc) {
    geo.setAttribute('_ib_ao_occ', toFloat1Attr(geo.attributes.aAoOcc));
    geo.deleteAttribute('aAoOcc');
  }
  if (geo.attributes.aNozzleMask) {
    geo.setAttribute('_ib_nozzle_mask', toFloat1Attr(geo.attributes.aNozzleMask));
    geo.deleteAttribute('aNozzleMask');
  }
  return geo;
}

function toExportMat(srcMat, name) {
  const col = srcMat?.color ? srcMat.color.clone() : new THREE.Color(0xc8d4e0);
  const mat = new THREE.MeshStandardMaterial({
    name,
    color: col,
    roughness: Number.isFinite(srcMat?.roughness) ? srcMat.roughness : 0.5,
    metalness: Number.isFinite(srcMat?.metalness) ? srcMat.metalness : 0.2,
    vertexColors: Boolean(srcMat?.vertexColors),
  });
  return mat;
}

function addAnchorEmpty(parent, name, pos, extra = {}) {
  const emp = new THREE.Object3D();
  emp.name = name;
  emp.position.set(pos[0], pos[1], pos[2]);
  emp.userData = { ibAnchor: true, ...extra };
  parent.add(emp);
}

/** Builds an exportable Three.js scene for `arwing_mk4` matching live rig names & attributes. */
export function buildArwingExportScene() {
  const rig = createArwingRig({}, { preset: 'HIGH' });
  const root = new THREE.Group();
  root.name = 'arwing_mk4';
  root.userData = { ibEntityId: 'arwing_mk4', ibVersion: 1 };

  let totalTris = 0;
  for (const child of rig.rollSpinPivot.children) {
    if (!child?.isMesh || !child.name?.startsWith('arwing_')) continue;
    const geo = cloneGeoForGltf(child.geometry);
    totalTris += Math.floor((geo.attributes.position?.count || 0) / 3);
    const mesh = new THREE.Mesh(geo, toExportMat(child.material, `mat_${child.name}`));
    mesh.name = child.name;
    mesh.userData = { ibTargetName: child.name, ibEntityId: 'arwing_mk4' };
    root.add(mesh);
  }

  for (const [k, pos] of Object.entries(ARWING_ANCHORS)) {
    addAnchorEmpty(root, `anchor_${k}`, pos, { anchorKey: k });
  }
  for (const rcs of RCS_JET_SPECS) {
    addAnchorEmpty(root, `rcs_${rcs.id}`, rcs.origin, {
      rcsId: rcs.id,
      dir: rcs.dir,
      wingPart: rcs.wingPart,
    });
  }
  return { root, totalTris };
}

/** Builds an exportable Three.js scene for S1 `radar_bastion` matching live mesh names & attributes. */
export function buildRadarBastionExportScene() {
  const mats = createMaterialLibrary(createNullTextures());
  const bastion = createRadarBastion(mats);
  const root = new THREE.Group();
  root.name = 'radar_bastion';
  root.userData = { ibEntityId: 'radar_bastion', ibVersion: 1 };

  let totalTris = 0;
  bastion.traverse((obj) => {
    const m = /** @type {any} */ (obj);
    if (!m.isMesh || !m.name?.startsWith('bastion_')) return;
    const geo = cloneGeoForGltf(m.geometry);
    totalTris += Math.floor((geo.attributes.position?.count || 0) / 3);
    const mesh = new THREE.Mesh(geo, toExportMat(m.material, `mat_${m.name}`));
    mesh.name = m.name;
    mesh.userData = { ibTargetName: m.name, ibEntityId: 'radar_bastion' };
    if (m.name === 'bastion_dish' && bastion.userData?.radarDish) {
      const piv = new THREE.Group();
      piv.name = 'bastion_dish_pivot';
      piv.position.copy(bastion.userData.radarDish.position);
      piv.add(mesh);
      root.add(piv);
    } else {
      root.add(mesh);
    }
  });
  return { root, totalTris };
}

/** Exports a Three.js Object3D to binary `.glb` buffer. */
export async function exportSceneToGlbBuffer(root) {
  installNodeFileReaderPolyfill();
  const exporter = new GLTFExporter();
  const arrayBuffer = await new Promise((resolve, reject) => {
    exporter.parse(root, resolve, reject, { binary: true, includeCustomExtensions: false });
  });
  return Buffer.from(/** @type {ArrayBuffer} */ (arrayBuffer));
}

export async function exportSpikeSeeds(outDir = DEFAULT_OUT_DIR) {
  fs.mkdirSync(outDir, { recursive: true });
  const specs = [
    ['arwing_mk4', buildArwingExportScene],
    ['radar_bastion', buildRadarBastionExportScene],
  ];
  const results = [];
  for (const [id, builder] of specs) {
    const { root, totalTris } = builder();
    const buf = await exportSceneToGlbBuffer(root);
    const outPath = path.join(outDir, `${id}.glb`);
    fs.writeFileSync(outPath, buf);
    results.push({ id, outPath, bytes: buf.length, totalTris });
  }
  return results;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const outIdx = process.argv.indexOf('--out-dir');
  const outDir =
    outIdx >= 0 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]) : DEFAULT_OUT_DIR;
  const rows = await exportSpikeSeeds(outDir);
  for (const r of rows) {
    console.log(`[seed-glb] ${r.id}: ${r.totalTris} tris, ${(r.bytes / 1024).toFixed(1)} KB -> ${r.outPath}`);
  }
}
