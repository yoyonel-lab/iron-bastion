import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { base64ToCheckpointBytes } from '../src/core/sectorCheckpoint.js';
import { findLatestBrowserReplay, findLatestDownloadedReplay, unpackIbr2Bytes } from './lib/leveldb_ibr2.mjs';
import { analyzeIbr2Replay } from './lib/ibr2_domain_analysis.mjs';
import {
  renderAnatomyView,
  renderCheckpointsView,
  renderDomainTree,
  renderTimelineView,
  runInteractiveTui,
  shouldUseColor,
} from './lib/ibr2_tui.mjs';

const IBR2_KSY = path.resolve('docs/specs/ibr2.ksy');
const CP_KSY = path.resolve('docs/specs/ibr2_sector_checkpoint.ksy');

const VALID_VIEWS = new Set([
  'auto',
  'tui',
  'domain',
  'summary',
  'timeline',
  'checkpoints',
  'anatomy',
  'ksv',
  'dump',
  'json',
  'checkpoint',
  'none',
]);

export function parseArgs(argv) {
  const opts = {
    file: '',
    source: 'auto', // 'auto' | 'browser' | 'downloads'
    view: 'auto', // 'auto' | 'tui' | 'domain' | 'summary' | 'timeline' | 'checkpoints' | 'ksv' | 'dump' | 'json' | 'checkpoint' | 'none'
    outDir: '/tmp/iron-bastion-inspect',
    sector: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--file' && argv[i + 1]) opts.file = argv[++i];
    else if (arg === '--source' && argv[i + 1]) opts.source = argv[++i];
    else if (arg === '--view' && argv[i + 1]) opts.view = argv[++i];
    else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg === '--sector' && argv[i + 1]) opts.sector = argv[++i];
    else if (!arg.startsWith('-') && !opts.file) opts.file = arg;
  }
  return opts;
}

export function resolveViewMode(requestedView, { isInteractiveTty }) {
  const view = String(requestedView || 'auto').toLowerCase();
  if (!VALID_VIEWS.has(view)) {
    throw new Error(`VIEW inconnu "${requestedView}". Valeurs valides : ${[...VALID_VIEWS].join(', ')}`);
  }
  if (view === 'auto') return isInteractiveTty ? 'tui' : 'domain';
  if (view === 'summary') return 'domain';
  if (view === 'tui' && !isInteractiveTty) return 'domain';
  return view;
}

function formatDisplayPath(absPath) {
  const rel = path.relative(process.cwd(), absPath);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : absPath;
}

function loadReplayCandidate(opts) {
  if (opts.file) {
    const abs = path.resolve(opts.file);
    const packed = fs.readFileSync(abs);
    return {
      ...unpackIbr2Bytes(packed),
      packedBytes: packed.byteLength,
      source: 'file',
      sourcePath: formatDisplayPath(abs),
    };
  }
  if (opts.source === 'downloads') return findLatestDownloadedReplay();
  const fromBrowser = findLatestBrowserReplay();
  if (fromBrowser || opts.source === 'browser') return fromBrowser;
  return findLatestDownloadedReplay();
}

export function writeUnpackedArtifacts(candidate, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const rawPath = path.join(outDir, 'last_replay.raw.ibr2');
  fs.writeFileSync(rawPath, candidate.raw);

  const cpFiles = {};
  const cpMap = candidate.decoded.meta?.sectorCheckpoints || {};
  for (const [lvl, b64] of Object.entries(cpMap)) {
    const cpBytes = base64ToCheckpointBytes(b64);
    const cpPath = path.join(outDir, `checkpoint_s${lvl}.bin`);
    fs.writeFileSync(cpPath, cpBytes);
    cpFiles[lvl] = cpPath;
  }
  return { rawPath, cpFiles };
}

function printSummary(candidate, rawPath, cpFiles) {
  const d = candidate.decoded;
  const durSec = (d.totalTicks / d.tickHz).toFixed(2);
  const cpKeys = Object.keys(cpFiles);
  console.log('=== Iron Bastion IBR2 Inspector ===');
  console.log(`Source      : ${candidate.source} (${candidate.sourcePath})`);
  console.log(
    `Payload     : ${candidate.packedBytes} B packed -> ${candidate.raw.byteLength} B raw IBR2 (${candidate.wasGzip ? 'gzip' : 'raw'})`
  );
  console.log(
    `Run         : seed=${d.seed} | S${d.startLevel} | ${d.totalTicks} ticks (${durSec}s @ ${d.tickHz}Hz) | score=${d.meta?.finalScore ?? 'n/a'} | end=${d.meta?.endFsm ?? 'n/a'}`
  );
  console.log(
    `Build/Date  : v${d.meta?.buildVersion ?? '?'} (${d.meta?.commitShort || 'dev'}) | ${d.meta?.recordedAt ?? 'n/a'} | input=${d.meta?.inputDevice ?? 'n/a'}`
  );
  console.log(`Unpacked    : ${rawPath}`);
  if (cpKeys.length > 0) {
    console.log(`Checkpoints : ${cpKeys.map((k) => `S${k}=${cpFiles[k]}`).join(', ')}`);
  }
}

export function formatMissingCheckpointHint(candidate, cpFiles, requestedSector) {
  const avail = Object.keys(cpFiles);
  const d = candidate.decoded;
  const dur = (d.totalTicks / d.tickHz).toFixed(1);
  if (avail.length > 0) {
    return [
      `Checkpoint S${requestedSector} absent de ce replay (disponibles : S${avail.join(', S')}).`,
      `-> Essaie : task replay:inspect VIEW=checkpoint SECTOR=${avail[0]}`,
    ].join('\n');
  }
  const lines = [
    `Aucun mini-checkpoint secteur (192 o) dans ce replay (S${d.startLevel}, ${dur}s, ${d.meta?.endFsm || 'en cours'}).`,
    'Raison : les checkpoints sont capturés uniquement aux franchissements de frontière S1 -> S2 et S2 -> S3.',
    '-> Pour inspecter ce replay complet : task replay:inspect',
  ];
  const dl = findLatestDownloadedReplay();
  const dlCps = Object.keys(dl?.decoded?.meta?.sectorCheckpoints || {});
  if (dl && dlCps.length > 0) {
    lines.push(
      `-> Un replay exporté avec checkpoints (S${dlCps.join(', S')}) est disponible : task replay:inspect FILE="${dl.sourcePath}" VIEW=checkpoint SECTOR=${dlCps[0]}`
    );
  }
  return lines.join('\n');
}

function hasBinary(bin) {
  return spawnSync('which', [bin], { stdio: 'ignore' }).status === 0;
}

function runExternalKaitai(bin, args) {
  if (!hasBinary(bin)) {
    return {
      ok: false,
      status: 1,
      message: `Outil CLI '${bin}' introuvable (brew install kaitai-struct-compiler && gem install --user-install kaitai-struct-visualizer).`,
    };
  }
  const res = spawnSync(bin, args, { stdio: 'inherit' });
  const code = res.status ?? 0;
  return { ok: code === 0, status: code, message: `Retour depuis ${bin} (exit ${code})` };
}

function resolveKaitaiTarget(mode, opts, candidate, rawPath, cpFiles) {
  if (mode === 'checkpoint') {
    const sector = opts.sector || Object.keys(cpFiles)[0];
    if (!sector || !cpFiles[sector]) {
      console.error(`\n${formatMissingCheckpointHint(candidate, cpFiles, opts.sector || '?')}`);
      process.exit(1);
    }
    return { bin: process.stdout.isTTY ? 'ksv' : 'ksdump', args: [cpFiles[sector], CP_KSY] };
  }
  if (mode === 'dump') return { bin: 'ksdump', args: [rawPath, IBR2_KSY] };
  if (mode === 'json') return { bin: 'ksdump', args: ['-f', 'json', rawPath, IBR2_KSY] };
  return { bin: 'ksv', args: [rawPath, IBR2_KSY] };
}

function renderNonInteractiveDomainMode(mode, analysis, { color, rawPath, cpFiles }) {
  if (mode === 'timeline') {
    const pageSize = Math.max(20, analysis.timeline.length);
    console.log(renderTimelineView(analysis, { color, pageSize }));
    return;
  }
  if (mode === 'checkpoints') {
    console.log(renderCheckpointsView(analysis, { color }));
    return;
  }
  if (mode === 'anatomy') {
    console.log(renderAnatomyView(analysis, { color }));
    return;
  }
  console.log(renderDomainTree(analysis, { color, rawPath, cpFiles }));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const isInteractiveTty = Boolean(process.stdout.isTTY && process.stdin.isTTY);
  const mode = resolveViewMode(opts.view, { isInteractiveTty });
  const candidate = loadReplayCandidate(opts);
  if (!candidate) {
    console.error('Aucun replay IBR2 trouvé (ni dans le navigateur Local Storage, ni dans ~/Downloads).');
    console.error(
      '-> Lance une partie via `task play`, mets en pause ou termine la sortie, puis relance `task replay:inspect`.'
    );
    process.exit(1);
  }
  const { rawPath, cpFiles } = writeUnpackedArtifacts(candidate, opts.outDir);

  if (mode === 'none') {
    printSummary(candidate, rawPath, cpFiles);
    return;
  }

  if (mode === 'domain' || mode === 'timeline' || mode === 'checkpoints' || mode === 'anatomy') {
    const analysis = analyzeIbr2Replay(candidate);
    const color = shouldUseColor({ isTTY: Boolean(process.stdout.isTTY), env: process.env });
    renderNonInteractiveDomainMode(mode, analysis, { color, rawPath, cpFiles });
    return;
  }

  if (mode === 'tui') {
    const analysis = analyzeIbr2Replay(candidate);
    await runInteractiveTui(analysis, {
      rawPath,
      cpFiles,
      initialSector: opts.sector,
      onPivotKsv: () => runExternalKaitai('ksv', [rawPath, IBR2_KSY]),
      onPivotCheckpoint: (sector) =>
        cpFiles[sector]
          ? runExternalKaitai('ksv', [cpFiles[sector], CP_KSY])
          : { ok: false, message: `Checkpoint S${sector} introuvable.` },
    });
    return;
  }

  printSummary(candidate, rawPath, cpFiles);
  const target = resolveKaitaiTarget(mode, opts, candidate, rawPath, cpFiles);
  const res = runExternalKaitai(target.bin, target.args);
  if (!res.ok && res.message && !hasBinary(target.bin)) {
    console.error(`\n${res.message}`);
  }
  process.exit(res.status);
}

const isDirectEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectEntry) {
  main().catch((err) => {
    console.error(`\nErreur IBR2 Inspector : ${err?.message || String(err)}`);
    process.exit(1);
  });
}
