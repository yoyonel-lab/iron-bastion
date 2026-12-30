#!/usr/bin/env node
/**
 * Read-only Taskfile.yml audit & rationalization CLI for Iron Bastion (Phase 1, #275).
 * Pure ESM (node:* builtins only, zero npm deps, zero mutation of Taskfile.yml).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'coverage',
  'vendor',
  'tools/target',
  'docs/.vitepress',
  '.telemetry',
  'benchmarks',
  '.cache',
  '__pycache__',
]);

const SKIP_EXTS = new Set([
  '.png',
  '.webp',
  '.jpg',
  '.jpeg',
  '.gif',
  '.ico',
  '.bmp',
  '.mp4',
  '.webm',
  '.wav',
  '.mp3',
  '.ogg',
  '.mid',
  '.sf2',
  '.bin',
  '.ibr2',
  '.ibtx',
  '.blend',
  '.blend1',
  '.glb',
  '.gltf',
  '.cast',
  '.pdf',
  '.zip',
  '.gz',
  '.br',
  '.zst',
  '.tar',
  '.sqlite',
  '.db',
  '.woff',
  '.woff2',
  '.ttf',
  '.pyc',
  '.lock',
]);

const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
const TASK_NAME_RE = /^ {2}([a-zA-Z0-9:_-]+):\s*$/;
const TASK_CMD_RE = /\btask\s+([a-zA-Z0-9:_-]+)/g;
const DOC_TABLE_TASK_RE = /`task\s+([a-zA-Z0-9:_-]+)(?:[^`]*)`/g;
const SCRIPT_REF_RE = /scripts\/[a-zA-Z0-9_./-]+/g;
const SHELL_LOGIC_RE = /(?:^|[;&|(]\s*)(?:if|for|while|case)\s+|\bset\s+-[a-zA-Z]/;
const MULTILINE_RE = /^\s+(?:-\s*(?:cmd:\s*)?[|>]|cmd:\s*[|>])/;
const DYNAMIC_SH_RE = /(?:^|\s|-\s*)sh:\s*/;

const EXTERNAL_DEP_RULES = [
  ['ANDROID_PROFILER_DIR', /\b(?:ANDROID_PROFILER_DIR|SKILL_DIR)\b/],
  ['$HOME', /\$HOME\b|\$\{HOME\}|~\//],
  ['RPI4_HOST', /\bRPI4_HOST\b/],
  ['O2SWITCH', /O2SWITCH/],
  ['flatpak', /\bflatpak\b/],
  ['obs', /\bobs\b/],
];

const DOMAIN_TARGET_FILES = {
  dev: 'taskfiles/dev.yml',
  qa: 'taskfiles/qa.yml',
  graphics: 'taskfiles/graphics.yml',
  replays: 'taskfiles/replays.yml',
  perf: 'taskfiles/perf.yml',
  probes: 'taskfiles/probes.yml',
  blender: 'taskfiles/blender.yml',
  docs: 'taskfiles/docs.yml',
  ops: 'taskfiles/ops.yml',
};

const PREFIX_DOMAIN_MAP = {
  default: 'dev',
  serve: 'dev',
  qr: 'dev',
  play: 'dev',
  bgm: 'dev',
  presentation: 'dev',
  adb: 'dev',
  obs: 'dev',
  record: 'dev',
  check: 'qa',
  format: 'qa',
  lint: 'qa',
  typecheck: 'qa',
  cognitive: 'qa',
  cve: 'qa',
  test: 'qa',
  qa: 'qa',
  verify: 'qa',
  security: 'qa',
  audit: 'qa',
  coherence: 'qa',
  deps: 'qa',
  hooks: 'qa',
  ui: 'qa',
  ao: 'graphics',
  gi: 'graphics',
  tex: 'graphics',
  textures: 'graphics',
  bake: 'graphics',
  clouds: 'graphics',
  parallax: 'graphics',
  waterfall: 'graphics',
  boot: 'graphics',
  st4d: 'graphics',
  hitboxes: 'graphics',
  replay: 'replays',
  perf: 'perf',
  probe: 'probes',
  blender: 'blender',
  doc: 'docs',
  build: 'ops',
  o2switch: 'ops',
  rpi4: 'ops',
  release: 'ops',
  version: 'ops',
  tools: 'ops',
  telemetry: 'ops',
  postmortem: 'ops',
  review: 'ops',
  repo: 'ops',
};

const KEEP_PUBLIC_TASKS = new Set([
  'default',
  'play',
  'play:static',
  'play:debug',
  'play:v2',
  'play:prod',
  'serve',
  'serve:lan',
  'hooks:install',
  'check',
  'format',
  'format:check',
  'lint',
  'typecheck',
  'cve',
  'test:unit',
  'test:e2e',
  'test:e2e:ui',
  'test:e2e:touch',
  'test:e2e:controls',
  'test:e2e:docs',
  'qa',
  'qa:fast',
  'qa:rust',
  'verify',
  'security:all',
  'coherence:check',
  'coherence:diff',
  'audit:taskfile',
  'audit:visibility:check',
  'audit:topology',
  'ui:detect',
  'bake:check',
  'replay:watch',
  'replay:check',
  'replay:inspect',
  'replay:last',
  'replay:youtube',
  'perf:matrix',
  'perf:matrix:desktop',
  'perf:boot',
  'blender:studio',
  'blender:workbench',
  'blender:check',
  'blender:biome',
  'doc',
  'doc:build',
  'doc:check',
  'build:prod',
  'o2switch:dry-run',
  'o2switch:deploy',
  'o2switch:rollback',
  'o2switch:status',
  'release:preview',
  'release:bump',
  'version',
  'tools:build',
]);

const GROUP_PARAM_PLAY_DEBUG = new Set([
  'play:ao',
  'play:aa',
  'play:shadows',
  'play:water-reflections',
  'play:ship-reflections',
  'play:clouds',
  'play:water-shadows',
  'play:water-penetration',
  'play:shadow-debug',
  'play:gi',
  'play:gi-debug',
  'play:reveal',
  'play:v2:debug',
]);

const GROUP_PARAM_GRAPHICS_PREFIXES = new Set([
  'ao',
  'gi',
  'tex',
  'textures',
  'bake',
  'clouds',
  'parallax',
  'waterfall',
]);

const DEPRECATE_ALIAS_MAP = {
  'audit:gpu': { proposedName: 'audit:vram', reason: 'Wrapper redondant de audit:vram (à conserver en alias).' },
  'doc:serve': { proposedName: 'doc', reason: 'Entrée dupliquée de doc (alias canonique doc).' },
  'play:static': { proposedName: 'play', reason: 'Conserver public.' },
  'serve:prod': {
    proposedName: 'play:prod',
    reason: 'Proche de play:prod ; garder alias léger ou fusionner avec OPEN=0.',
  },
};

const INTERNAL_EXACT_TASKS = new Set([
  'deps:sync',
  'verify:ci',
  'verify:cool',
  'test:unit:fast',
  'check:fast',
  'coherence:snap:pre',
  'coherence:history:build',
  'coherence:context',
  'coherence:report',
  'coherence:diff:svg',
  'blender:install-ext',
  'blender:bridge',
  'blender:textures:sync',
  'blender:seed:all',
  'blender:export:all',
  'blender:compile:meshes',
  'blender:levels:compile',
  'blender:levels:check',
  'blender:biomes:compile',
  'blender:biomes:check',
  'blender:vfx:compile',
  'blender:vfx:check',
  'telemetry:migrate',
  'telemetry:migrate:status',
  'telemetry:init-token',
  'version:prod',
  'boot:preload:sync',
  'boot:preload:check',
  'boot:budget',
  'st4d:extract',
  'st4d:replay',
  'st4d:sync',
  'hitboxes:sync',
  'hitboxes:check',
  'audit:topology:fast',
]);

const SUPERSEDED_REMOVE_TASKS = new Set([
  'blender:seed:spike',
  'blender:export:spike',
  'blender:spike:verify',
  'probe:shadow-transitions',
  'probe:shadow-curve',
  'probe:shadow-fill',
  'probe:shadows:rt',
  'probe:shadows:rt-campaign',
  'probe:shadows:hero',
]);

function normalizeSlashes(relPath) {
  return relPath.replaceAll(path.sep, '/');
}

function unquoteYaml(raw) {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseListValue(rest) {
  const inner = rest.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((item) => unquoteYaml(item))
    .filter(Boolean);
}

function extractInlineOrBlockList(lines, startIdx, key) {
  const prefix = `    ${key}:`;
  const line = lines[startIdx];
  if (!line.startsWith(prefix)) return [];
  const rest = line.slice(prefix.length).trim();
  if (rest.startsWith('[')) return parseListValue(rest);
  if (rest) return [unquoteYaml(rest)];
  const items = [];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (/^ {4}[a-zA-Z0-9_-]+:/.test(l) || /^ {2}[a-zA-Z0-9:_-]+:$/.test(l)) break;
    const itemMatch = l.match(/^\s+-\s+(?:task:\s*)?['"]?([a-zA-Z0-9:_-]+)/);
    if (itemMatch) items.push(itemMatch[1]);
  }
  return items;
}

function collectExternalDeps(cmdLines) {
  const joined = cmdLines.join('\n');
  const found = [];
  for (const [label, regex] of EXTERNAL_DEP_RULES) {
    if (regex.test(joined)) found.push(label);
  }
  return found;
}

function stepCmdScanState(state, line, indent) {
  if (state.inMultiline && indent > state.multilineIndent) return 'append';
  state.inMultiline = false;
  if (/^ {4}cmds:\s*$/.test(line)) {
    state.inCmds = true;
    return 'skip';
  }
  if (state.inCmds && indent <= 4 && /^ {4}[a-zA-Z0-9_-]+:/.test(line)) {
    state.inCmds = false;
    return 'skip';
  }
  if (!state.inCmds) return 'skip';
  if (MULTILINE_RE.test(line)) {
    state.inMultiline = true;
    state.multilineIndent = indent;
  }
  return 'append';
}

function collectCmdLines(blockLines) {
  const cmdLines = [];
  const state = { inCmds: false, inMultiline: false, multilineIndent: 0 };
  for (let i = 1; i < blockLines.length; i += 1) {
    const l = blockLines[i];
    if (!l.trim()) continue;
    const flowCmds = !state.inMultiline ? l.match(/^ {4}cmds:\s*(\[.*\])\s*$/) : null;
    if (flowCmds) {
      for (const item of parseListValue(flowCmds[1])) cmdLines.push(`      - ${item}`);
      continue;
    }
    if (stepCmdScanState(state, l, l.search(/\S/)) === 'append') cmdLines.push(l);
  }
  return cmdLines;
}

function addCmdMatches(trimmed, shellTaskCalls, scriptRefs) {
  for (const m of trimmed.matchAll(TASK_CMD_RE)) {
    if (!m[1].startsWith('-')) shellTaskCalls.add(m[1]);
  }
  for (const m of trimmed.matchAll(SCRIPT_REF_RE)) {
    const cleaned = m[0].replace(/[.,;:'")]+$/, '');
    if (cleaned && !cleaned.endsWith('/')) scriptRefs.add(cleaned);
  }
}

function scanCmdMetadata(cmdLines) {
  const shellTaskCalls = new Set();
  const yamlTaskCalls = new Set();
  const scriptRefs = new Set();
  let hasMultilineBlock = false;
  let hasInlineShellLogic = false;

  for (const l of cmdLines) {
    if (MULTILINE_RE.test(l)) hasMultilineBlock = true;
    const yamlCall = l.match(/^\s+(?:-\s+)?task:\s*['"]?([a-zA-Z0-9:_-]+)/);
    if (yamlCall) yamlTaskCalls.add(yamlCall[1]);
    const trimmed = l.trim().replace(/^-\s+/, '');
    if (trimmed.startsWith('#')) continue;
    if (SHELL_LOGIC_RE.test(trimmed)) hasInlineShellLogic = true;
    addCmdMatches(trimmed, shellTaskCalls, scriptRefs);
  }
  return {
    shellTaskCalls: [...shellTaskCalls],
    yamlTaskCalls: [...yamlTaskCalls],
    scriptRefs: [...scriptRefs],
    hasMultilineBlock,
    hasInlineShellLogic,
  };
}

function collectGuardScriptRefs(blockLines) {
  const refs = new Set();
  let inGuard = false;
  for (let i = 1; i < blockLines.length; i += 1) {
    const l = blockLines[i];
    if (!l.trim()) continue;
    if (/^ {4}(?:status|preconditions):\s*$/.test(l)) {
      inGuard = true;
      continue;
    }
    if (inGuard && /^ {4}[a-zA-Z0-9_-]+:/.test(l)) {
      inGuard = false;
      continue;
    }
    if (!inGuard) continue;
    const trimmed = l.trim().replace(/^-\s+/, '');
    if (trimmed.startsWith('#')) continue;
    addCmdMatches(trimmed, new Set(), refs);
  }
  return refs;
}

function hasDynamicShInSections(blockLines) {
  let inShSection = false;
  for (let i = 1; i < blockLines.length; i += 1) {
    const l = blockLines[i];
    if (!l.trim() || /^\s*#/.test(l)) continue;
    if (/^ {4}(?:vars|preconditions):\s*$/.test(l)) {
      inShSection = true;
      continue;
    }
    if (/^ {4}preconditions:\s*\[.*\bsh:\s*/.test(l) || /^ {4}vars:\s*\{.*\bsh:\s*/.test(l)) return true;
    if (/^ {4}[a-zA-Z0-9_-]+:/.test(l)) {
      inShSection = false;
      continue;
    }
    if (inShSection && DYNAMIC_SH_RE.test(l)) return true;
  }
  return false;
}

function buildParsedTask(name, startLine, endLine, blockLines) {
  let desc = '';
  let hasSummary = false;
  let isInternal = false;
  const aliases = [];
  const deps = [];

  for (let i = 1; i < blockLines.length; i += 1) {
    const l = blockLines[i];
    const descMatch = l.match(/^ {4}desc:\s*(.*)$/);
    if (descMatch) desc = unquoteYaml(descMatch[1]);
    if (/^ {4}summary:/.test(l)) hasSummary = true;
    if (/^ {4}internal:\s*true\b/.test(l)) isInternal = true;
    if (/^ {4}aliases:/.test(l)) aliases.push(...extractInlineOrBlockList(blockLines, i, 'aliases'));
    if (/^ {4}deps:/.test(l)) deps.push(...extractInlineOrBlockList(blockLines, i, 'deps'));
  }

  const hasDynamicShVar = hasDynamicShInSections(blockLines);

  const cmdLines = collectCmdLines(blockLines);
  const cmdMeta = scanCmdMetadata(cmdLines);
  const guardScriptRefs = collectGuardScriptRefs(blockLines);
  const externalDeps = collectExternalDeps(cmdLines);
  const scriptRefs = [...new Set([...cmdMeta.scriptRefs, ...guardScriptRefs])];

  return {
    name,
    startLine,
    endLine,
    loc: endLine - startLine + 1,
    desc,
    descLen: desc.length,
    hasSummary,
    isInternal,
    aliases: [...new Set(aliases)],
    deps: [...new Set(deps)],
    yamlTaskCalls: cmdMeta.yamlTaskCalls,
    shellTaskCalls: cmdMeta.shellTaskCalls,
    hasMultilineBlock: cmdMeta.hasMultilineBlock,
    hasInlineShellLogic: cmdMeta.hasInlineShellLogic,
    scriptRefs,
    externalDeps,
    hasDynamicShVar,
  };
}

function trimTrailingBlankIndex(lines, fromIdx, toIdx) {
  let end = toIdx;
  while (end > fromIdx && lines[end].trim() === '') end -= 1;
  return end;
}

function findTaskHeaders(lines) {
  const headers = [];
  let inTasks = false;
  let tasksEndIdx = lines.length - 1;
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (!inTasks) {
      if (/^tasks:\s*$/.test(l)) inTasks = true;
      continue;
    }
    if (/^\S/.test(l) && !l.startsWith('#')) {
      tasksEndIdx = i - 1;
      break;
    }
    const m = l.match(TASK_NAME_RE);
    if (m) headers.push({ name: m[1], idx: i });
  }
  return { headers, tasksEndIdx };
}

function parseIncludeLine(line) {
  const mapped = line.match(/^\s+taskfile:\s*(.+)$/);
  if (mapped) return normalizeSlashes(unquoteYaml(mapped[1]).replace(/^\.\//, ''));
  const shortForm = line.match(/^ {2}[a-zA-Z0-9:_-]+:\s*(\S.+\.ya?ml['"]?)\s*$/);
  if (shortForm) return normalizeSlashes(unquoteYaml(shortForm[1]).replace(/^\.\//, ''));
  return null;
}

/**
 * Extract included taskfile paths from a root Taskfile.yml string.
 * @param {string} yamlText
 */
export function parseTaskfileIncludes(yamlText) {
  const includes = new Set();
  let inIncludes = false;
  for (const l of yamlText.split(/\r?\n/)) {
    if (!inIncludes) {
      if (/^includes:\s*$/.test(l)) inIncludes = true;
      continue;
    }
    if (/^\S/.test(l) && !l.startsWith('#')) break;
    const target = parseIncludeLine(l);
    if (target) includes.add(target);
  }
  return [...includes];
}

function detectDuplicates(tasks) {
  const seenTasks = new Map();
  const duplicateTasks = [];
  for (const t of tasks) {
    const first = seenTasks.get(t.name);
    if (first) duplicateTasks.push(`${t.name} (${first} & ${t.sourceFile})`);
    else seenTasks.set(t.name, t.sourceFile);
  }
  const seenAliases = new Map();
  const duplicateAliases = [];
  for (const t of tasks) {
    for (const alias of t.aliases) {
      if (seenTasks.has(alias)) {
        duplicateAliases.push(`${alias} (alias of ${t.name} collides with task in ${seenTasks.get(alias)})`);
      } else if (seenAliases.has(alias)) {
        duplicateAliases.push(`${alias} (${seenAliases.get(alias)} & ${t.name})`);
      } else {
        seenAliases.set(alias, t.name);
      }
    }
  }
  return { duplicateTasks, duplicateAliases };
}

/**
 * Load root Taskfile.yml and all confined included taskfiles with integrity diagnostics.
 * @param {string} rootDir
 */
export function loadTaskfileBundle(rootDir) {
  const rootResolved = path.resolve(rootDir);
  const rootReal = fs.realpathSync(rootResolved);
  const rootPath = path.join(rootResolved, 'Taskfile.yml');
  const rootText = fs.readFileSync(rootPath, 'utf8');
  const rootParsed = parseTaskfileSource(rootText);
  const includes = parseTaskfileIncludes(rootText);
  const tasks = rootParsed.tasks.map((t) => ({ ...t, sourceFile: 'Taskfile.yml' }));
  const aliasToTask = { ...rootParsed.aliasToTask };
  const loadedModules = [];
  const missingIncludes = [];
  const escapedIncludes = [];

  for (const rel of includes) {
    const abs = path.resolve(rootResolved, rel);
    if (!abs.startsWith(rootResolved + path.sep)) {
      escapedIncludes.push(rel);
      continue;
    }
    if (!fs.existsSync(abs)) {
      missingIncludes.push(rel);
      continue;
    }
    const absReal = fs.realpathSync(abs);
    if (!absReal.startsWith(rootReal + path.sep)) {
      escapedIncludes.push(rel);
      continue;
    }
    const modParsed = parseTaskfileSource(fs.readFileSync(absReal, 'utf8'));
    loadedModules.push(rel);
    for (const t of modParsed.tasks) tasks.push({ ...t, sourceFile: rel });
    Object.assign(aliasToTask, modParsed.aliasToTask);
  }

  const { duplicateTasks, duplicateAliases } = detectDuplicates(tasks);
  return {
    tasks,
    aliasToTask,
    rootTaskfileLines: rootParsed.totalLines,
    moduleFilesCount: loadedModules.length,
    definitionFiles: new Set(['Taskfile.yml', ...loadedModules]),
    missingIncludes,
    escapedIncludes,
    duplicateTasks,
    duplicateAliases,
  };
}

/**
 * Parse a Taskfile.yml source string into structured task metadata.
 * @param {string} yamlText
 */
export function parseTaskfileSource(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const { headers, tasksEndIdx } = findTaskHeaders(lines);
  const tasks = [];
  const aliasToTask = {};
  for (let i = 0; i < headers.length; i += 1) {
    const startIdx = headers[i].idx;
    const rawEndIdx = i + 1 < headers.length ? headers[i + 1].idx - 1 : tasksEndIdx;
    const endIdx = trimTrailingBlankIndex(lines, startIdx, rawEndIdx);
    const task = buildParsedTask(headers[i].name, startIdx + 1, endIdx + 1, lines.slice(startIdx, endIdx + 1));
    tasks.push(task);
    for (const alias of task.aliases) aliasToTask[alias] = task.name;
  }

  return { tasks, aliasToTask, totalLines: lines.length };
}

function shouldSkipDir(relPath, entryName) {
  return SKIP_DIRS.has(entryName) || SKIP_DIRS.has(relPath);
}

function walkFiles(rootDir, currentDir = rootDir, out = []) {
  if (!fs.existsSync(currentDir)) return out;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const abs = path.join(currentDir, entry.name);
    const rel = normalizeSlashes(path.relative(rootDir, abs));
    if (entry.isDirectory()) {
      if (!shouldSkipDir(rel, entry.name)) walkFiles(rootDir, abs, out);
      continue;
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (SKIP_EXTS.has(ext)) continue;
    out.push(rel);
  }
  return out;
}

function bucketForFile(relPath) {
  if (relPath.startsWith('.github/workflows/')) return 'ci';
  if (relPath.startsWith('scripts/')) return 'scripts';
  if (relPath.startsWith('docs/')) return 'docs';
  if (relPath.startsWith('.agents/') || relPath === 'GEMINI.md' || relPath === 'AGENTS.md') return 'agents';
  if (relPath === 'README.md') return 'readme';
  return 'other';
}

function recordDocTableRow(trimmed, taskSet, aliasToTask, documented, ghosts) {
  for (const m of trimmed.matchAll(DOC_TABLE_TASK_RE)) {
    const token = m[1];
    if (token.startsWith('-')) continue;
    if (taskSet.has(token)) documented.add(token);
    else if (aliasToTask[token]) documented.add(aliasToTask[token]);
    else ghosts.add(token);
  }
  const firstCell = trimmed.split('|')[1] || '';
  for (const m of firstCell.matchAll(/`([a-zA-Z0-9:_-]+)`/g)) {
    const token = m[1];
    if (taskSet.has(token)) documented.add(token);
    else if (aliasToTask[token]) documented.add(aliasToTask[token]);
  }
  if (taskSet.has('default') && /`task`/.test(firstCell)) documented.add('default');
}

function parseDocTaskParity(rootDir, taskSet, aliasToTask) {
  const docPath = path.join(rootDir, 'docs', 'reference', 'commandes-taskfile.md');
  if (!fs.existsSync(docPath)) {
    return { documented: [], undocumentedTasks: [...taskSet].sort(), ghostDocTasks: [] };
  }
  const content = fs.readFileSync(docPath, 'utf8');
  const documented = new Set();
  const ghosts = new Set();

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) continue;
    recordDocTableRow(trimmed, taskSet, aliasToTask, documented, ghosts);
  }

  const undocumentedTasks = [...taskSet].filter((name) => !documented.has(name)).sort();
  return {
    documented: [...documented].sort(),
    undocumentedTasks,
    ghostDocTasks: [...ghosts].sort(),
  };
}

function emptyRefEntry() {
  return { total: 0, ci: 0, scripts: 0, docs: 0, agents: 0, readme: 0, other: 0, ciFiles: [] };
}

function recordTaskRef(entry, bucket, relPath) {
  entry.total += 1;
  entry[bucket] += 1;
  if (bucket === 'ci' && !entry.ciFiles.includes(relPath)) entry.ciFiles.push(relPath);
}

function readTextFileSafe(absPath) {
  const stat = fs.statSync(absPath);
  if (stat.size > MAX_SCAN_FILE_BYTES) return null;
  const content = fs.readFileSync(absPath, 'utf8');
  return content.includes('\0') ? null : content;
}

function scanSingleFileRefs(content, bucket, rel, taskSet, aliasToTask, refs) {
  const matchedInFile = new Set();
  for (const m of content.matchAll(TASK_CMD_RE)) {
    const token = m[1];
    if (token.startsWith('-')) continue;
    const canonical = taskSet.has(token) ? token : aliasToTask[token];
    if (!canonical) continue;
    recordTaskRef(refs[canonical], bucket, rel);
    matchedInFile.add(canonical);
  }
  return matchedInFile;
}

/**
 * Scan repository files for references to Taskfile tasks and check doc parity.
 * @param {string} rootDir
 * @param {string[]} taskNames
 * @param {Record<string, string>} [aliasToTask]
 * @param {Set<string>} [definitionFiles]
 */
export function scanRepoTaskReferences(
  rootDir,
  taskNames,
  aliasToTask = {},
  definitionFiles = new Set(['Taskfile.yml'])
) {
  const taskSet = new Set(taskNames);
  const refs = {};
  for (const name of taskNames) refs[name] = emptyRefEntry();
  const ciByFile = {};

  for (const rel of walkFiles(rootDir)) {
    if (definitionFiles.has(rel)) continue;
    const content = readTextFileSafe(path.join(rootDir, rel));
    if (content === null) continue;
    const bucket = bucketForFile(rel);
    const matched = scanSingleFileRefs(content, bucket, rel, taskSet, aliasToTask, refs);
    if (bucket === 'ci' && matched.size > 0) ciByFile[rel] = [...matched].sort();
  }

  const docParity = parseDocTaskParity(rootDir, taskSet, aliasToTask);
  for (const name of docParity.documented) {
    if (refs[name] && refs[name].docs === 0)
      recordTaskRef(refs[name], 'docs', 'docs/reference/commandes-taskfile.md');
  }
  return { refs, ciByFile, docParity };
}

function touchCommitTask(touchSet, name, taskSet) {
  if (name && taskSet.has(name)) touchSet.add(name);
}

function flushCommitTouches(history, commitDate, touchSet) {
  for (const name of touchSet) {
    const entry = history[name];
    entry.commitTouches += 1;
    if (!entry.firstSeen || commitDate < entry.firstSeen) entry.firstSeen = commitDate;
    if (!entry.lastTouched || commitDate > entry.lastTouched) entry.lastTouched = commitDate;
  }
}

function processPatchLine(line, state, taskSet) {
  if (line.startsWith('+++') || line.startsWith('---')) return;
  const headerMatch = line.match(/^@@ .* @@\s+ {2}([a-zA-Z0-9:_-]+):$/);
  if (headerMatch) {
    state.currentTask = headerMatch[1];
    return;
  }
  if (line.startsWith(' ') || line.startsWith('+') || line.startsWith('-')) {
    const body = line.slice(1);
    const taskMatch = body.match(TASK_NAME_RE);
    if (taskMatch) {
      state.currentTask = taskMatch[1];
      if (!line.startsWith(' ')) touchCommitTask(state.touches, taskMatch[1], taskSet);
      return;
    }
    if (!line.startsWith(' ')) touchCommitTask(state.touches, state.currentTask, taskSet);
  }
}

/**
 * Parse a single `git log --format='===COMMIT %H %cs===' -p -- Taskfile.yml` stream.
 * @param {string} gitLogPatchText
 * @param {string[]} taskNames
 */
export function parseGitTaskHistory(gitLogPatchText, taskNames) {
  const taskSet = new Set(taskNames);
  const history = {};
  for (const name of taskNames) history[name] = { firstSeen: null, lastTouched: null, commitTouches: 0 };

  const state = { commitDate: null, currentTask: null, touches: new Set() };
  for (const line of gitLogPatchText.split(/\r?\n/)) {
    const commitMatch = line.match(/^===COMMIT [0-9a-f]+ (\d{4}-\d{2}-\d{2})===$/);
    if (commitMatch) {
      if (state.commitDate) flushCommitTouches(history, state.commitDate, state.touches);
      state.commitDate = commitMatch[1];
      state.currentTask = null;
      state.touches = new Set();
      continue;
    }
    if (state.commitDate) processPatchLine(line, state, taskSet);
  }
  if (state.commitDate) flushCommitTouches(history, state.commitDate, state.touches);
  return history;
}

function collectCallerFiles(rootDir) {
  const roots = ['scripts', 'tests', '.github', 'docs', '.agents'];
  const singles = ['package.json', 'GEMINI.md'];
  const files = [];

  for (const rel of singles) {
    if (fs.existsSync(path.join(rootDir, rel))) files.push(rel);
  }
  for (const sub of roots) {
    const absSub = path.join(rootDir, sub);
    for (const rel of walkFiles(absSub)) {
      files.push(normalizeSlashes(path.join(sub, rel)));
    }
  }
  return files;
}

function listScriptCandidates(rootDir) {
  const scriptsDir = path.join(rootDir, 'scripts');
  if (!fs.existsSync(scriptsDir)) return [];
  return walkFiles(scriptsDir)
    .map((rel) => normalizeSlashes(path.join('scripts', rel)))
    .filter((rel) => !rel.startsWith('scripts/lib/') && !rel.startsWith('scripts/assets/'))
    .sort();
}

/**
 * Audit scripts under `scripts/` not referenced directly in `Taskfile.yml`.
 * @param {string} rootDir
 * @param {Iterable<string>} referencedScripts
 */
export function auditUnreferencedScripts(rootDir, referencedScripts) {
  const refSet = new Set([...referencedScripts].map((s) => normalizeSlashes(s.replace(/^\.\//, ''))));
  const candidates = listScriptCandidates(rootDir).filter((rel) => !refSet.has(rel));
  const callerFiles = collectCallerFiles(rootDir).map((rel) => {
    const abs = path.join(rootDir, rel);
    const stat = fs.statSync(abs);
    if (stat.size > MAX_SCAN_FILE_BYTES) return { rel, text: '' };
    const text = fs.readFileSync(abs, 'utf8');
    return { rel, text: text.includes('\0') ? '' : text };
  });

  const results = [];
  for (const rel of candidates) {
    const base = path.posix.basename(rel);
    const callers = [];
    for (const file of callerFiles) {
      if (file.rel === rel || !file.text) continue;
      if (file.text.includes(rel) || file.text.includes(base)) {
        callers.push(file.rel);
        if (callers.length >= 5) break;
      }
    }
    results.push({
      script: rel,
      status: callers.length > 0 ? 'helper-referenced' : 'potentially-orphan',
      callers,
    });
  }
  return results;
}

function resolveDomain(taskName) {
  if (taskName === 'play:prod') return 'ops';
  const prefix = taskName.split(':')[0];
  return PREFIX_DOMAIN_MAP[prefix] || 'ops';
}

function classifyGraphicsGroup(task) {
  const prefix = task.name.split(':')[0];
  if (!GROUP_PARAM_GRAPHICS_PREFIXES.has(prefix)) return null;
  const isCheck = task.name.endsWith(':check');
  const proposedName = isCheck ? `bake:check ASSET=${prefix}` : `bake ASSET=${prefix}`;
  return {
    action: 'group-param',
    proposedName,
    needsAlias: true,
    reason: `Préfixe graphique fragmenté (${prefix}:*) à regrouper sous bake:*.`,
  };
}

function classifyVariantGroup(task) {
  if (GROUP_PARAM_PLAY_DEBUG.has(task.name)) {
    const mode = task.name.replace(/^play:/, '');
    return {
      action: 'group-param',
      proposedName: `play:debug MODE=${mode}`,
      needsAlias: false,
      reason: 'Lanceur debug répétitif à paramétrer via play:debug MODE=...',
    };
  }
  if (/^blender:biome:s[123]$/.test(task.name)) {
    return {
      action: 'group-param',
      proposedName: `blender:biome SECTOR=${task.name.at(-1)}`,
      needsAlias: false,
      reason: 'Variante secteur répétitive à unifier sous blender:biome SECTOR=1|2|3.',
    };
  }
  if (task.name === 'blender:biomes:view') {
    return {
      action: 'group-param',
      proposedName: 'blender:biome MODE=view',
      needsAlias: false,
      reason: 'Vue Biome Studio récente (2026-12-26) à unifier sous blender:biome.',
    };
  }
  if (/^probe:shadow/.test(task.name) && !SUPERSEDED_REMOVE_TASKS.has(task.name)) {
    return {
      action: 'group-param',
      proposedName: `probe:shadow MODE=${task.name.replace(/^probe:shadow[s:]?/, '') || 'base'}`,
      needsAlias: false,
      reason: 'Sonde ombres à regrouper sous une commande paramétrée.',
    };
  }
  return classifyGraphicsGroup(task);
}

function classifyRemovalOrAlias(task, refs, history, internalCallers) {
  const depInfo = DEPRECATE_ALIAS_MAP[task.name];
  if (depInfo && task.name !== 'play:static') {
    return {
      action: 'deprecate-alias',
      proposedName: depInfo.proposedName,
      needsAlias: (refs?.total ?? 0) > 0,
      reason: depInfo.reason,
    };
  }
  if (SUPERSEDED_REMOVE_TASKS.has(task.name) && (refs?.ci ?? 0) === 0) {
    return {
      action: 'remove',
      proposedName: '',
      needsAlias: false,
      reason: 'Sonde/spike ponctuel dépassé sans référence CI.',
    };
  }
  const zeroCoreRefs = (refs?.ci ?? 0) === 0 && (refs?.scripts ?? 0) === 0 && (refs?.docs ?? 0) === 0;
  const hasInternalCaller = (internalCallers?.length ?? 0) > 0;
  const untouchedAndUnused =
    zeroCoreRefs &&
    !hasInternalCaller &&
    !INTERNAL_EXACT_TASKS.has(task.name) &&
    task.name !== 'blender:biomes:view' &&
    (refs?.agents ?? 0) === 0 &&
    (refs?.readme ?? 0) === 0 &&
    (history?.commitTouches ?? 1) <= 1 &&
    !KEEP_PUBLIC_TASKS.has(task.name);
  if (untouchedAndUnused) {
    return {
      action: 'remove',
      proposedName: '',
      needsAlias: false,
      reason: 'Aucune référence dépôt (CI/docs/scripts/agents/Taskfile) et ≤ 1 commit.',
    };
  }
  return null;
}

/**
 * Classify a task into a modular domain and 5-way rationalization action.
 * @param {object} task
 * @param {object} [refs]
 * @param {object} [history]
 * @param {string[]} [internalCallers]
 */
export function classifyTask(task, refs = emptyRefEntry(), history = null, internalCallers = []) {
  const domain = resolveDomain(task.name);
  const targetFile = DOMAIN_TARGET_FILES[domain];

  if (KEEP_PUBLIC_TASKS.has(task.name)) {
    return {
      domain,
      targetFile,
      action: 'keep-public',
      proposedName: task.name,
      needsAlias: false,
      reason: 'Point d’entrée quotidien / CI / doc à exposer en racine.',
    };
  }

  const removalOrAlias = classifyRemovalOrAlias(task, refs, history, internalCallers);
  if (removalOrAlias) return { domain, targetFile, ...removalOrAlias };

  const grouped = classifyVariantGroup(task);
  if (grouped) return { domain, targetFile, ...grouped };

  if (INTERNAL_EXACT_TASKS.has(task.name) || task.name.startsWith('probe:') || task.name.startsWith('security:')) {
    return {
      domain,
      targetFile,
      action: 'mark-internal',
      proposedName: task.name,
      needsAlias: (refs?.ci ?? 0) > 0,
      reason: 'Sous-tâche technique / plomberie à masquer via internal: true ou sous-namespace.',
    };
  }

  return {
    domain,
    targetFile,
    action: 'mark-internal',
    proposedName: task.name,
    needsAlias: (refs?.ci ?? 0) > 0,
    reason: 'Tâche spécialisée à déplacer dans le module de domaine hors vitrine racine.',
  };
}

function buildDomainSummary(entries) {
  const byDomain = {};
  for (const d of Object.keys(DOMAIN_TARGET_FILES)) {
    byDomain[d] = {
      domain: d,
      targetFile: DOMAIN_TARGET_FILES[d],
      total: 0,
      loc: 0,
      'keep-public': 0,
      'group-param': 0,
      'mark-internal': 0,
      'deprecate-alias': 0,
      remove: 0,
    };
  }
  for (const e of entries) {
    const row = byDomain[e.domain];
    row.total += 1;
    row.loc += e.loc;
    if (e.action) row[e.action] += 1;
  }
  return Object.values(byDomain).sort((a, b) => b.total - a.total);
}

function renderActionTable(summary) {
  const actions = summary.actions;
  return [
    '| Métrique | Valeur |',
    '| :--- | ---: |',
    `| Tâches parsées | ${summary.totalTasks} |`,
    `| Tâches runtime \`task --list-all\` | ${summary.runtimeTasks ?? 'N/A'} |`,
    `| Parité parse ↔ runtime | ${summary.parseRuntimeMatch ? 'OK' : 'DIFF'} |`,
    `| Lignes \`Taskfile.yml\` racine | ${summary.rootTaskfileLines ?? 'N/A'} |`,
    `| Modules \`taskfiles/*.yml\` | ${summary.moduleFilesCount ?? 0} |`,
    `| Tâches publiques (\`task --list\`) | ${summary.publicListCount ?? 'N/A'} |`,
    `| Tâches masquées appelables (\`summary:\`) | ${summary.hiddenCallableCount ?? 'N/A'} |`,
    `| \`keep-public\` (cible racine) | ${actions ? actions['keep-public'] : 'N/A'} |`,
    `| \`group-param\` | ${actions ? actions['group-param'] : 'N/A'} |`,
    `| \`mark-internal\` | ${actions ? actions['mark-internal'] : 'N/A'} |`,
    `| \`deprecate-alias\` | ${actions ? actions['deprecate-alias'] : 'N/A'} |`,
    `| \`remove\` | ${actions ? actions.remove : 'N/A'} |`,
    `| Cibles CI (\`.github/workflows/\`) | ${summary.ciTargetsCount} |`,
    `| Blocs shell multilignes | ${summary.multilineBlocksCount} |`,
    `| Appels shell récursifs \`task ...\` | ${summary.shellRecursiveCount ?? 0} |`,
    `| Scripts non référencés dans Taskfile | ${summary.unreferencedScriptsCount} |`,
    `| Tâches documentées (\`commandes-taskfile.md\`) | ${summary.documentedCount} |`,
    `| Tâches non documentées | ${summary.undocumentedCount} |`,
    `| Commandes fantômes en doc | ${summary.ghostDocCount} |`,
  ].join('\n');
}

function renderDomainTable(domains) {
  const rows = domains.map(
    (d) =>
      `| \`${d.domain}\` | \`${d.targetFile}\` | ${d.total} | ${d.loc} | ${d['keep-public']} | ${d['group-param']} | ${d['mark-internal']} | ${d['deprecate-alias']} | ${d.remove} |`
  );
  return [
    '| Domaine | Cible | Total | LOC | keep-public | group-param | mark-internal | deprecate-alias | remove |',
    '| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...rows,
  ].join('\n');
}

function renderCiTable(ciTargets) {
  if (ciTargets.length === 0) return '_Aucune référence CI détectée._';
  const rows = ciTargets.map(
    (t) => `| \`${t.task}\` | ${t.refs} | ${t.files.map((f) => `\`${f}\``).join(', ')} |`
  );
  return ['| Tâche CI | Refs | Workflows |', '| :--- | ---: | :--- |', ...rows].join('\n');
}

function renderMultilineTable(multilineTasks) {
  if (multilineTasks.length === 0) return '_Aucun bloc multiligne détecté._';
  const rows = multilineTasks.map(
    (t) =>
      `| \`${t.name}\` | ${t.loc} | ${t.hasInlineShellLogic ? 'oui' : 'non'} | ${t.externalDeps.join(', ') || '-'} |`
  );
  return ['| Tâche | LOC | Logique shell | Déps externes |', '| :--- | ---: | :---: | :--- |', ...rows].join('\n');
}

function renderUnrefScriptsTable(scripts) {
  if (scripts.length === 0) return '_Aucun script non référencé._';
  const rows = scripts.map(
    (s) =>
      `| \`${s.script}\` | \`${s.status}\` | ${s.callers.length > 0 ? s.callers.map((c) => `\`${c}\``).join(', ') : '-'} |`
  );
  return ['| Script | Statut | Appelants |', '| :--- | :--- | :--- |', ...rows].join('\n');
}

function renderMatrixTable(entries) {
  const rows = entries.map((e) => {
    const refStr = `CI:${e.refs.ci} S:${e.refs.scripts} D:${e.refs.docs} A:${e.refs.agents}`;
    return `| \`${e.name}\` | \`${e.domain}\` | ${e.loc} | ${refStr} | \`${e.action}\` | \`${e.proposedName || '-'}\` | ${e.needsAlias ? 'oui' : 'non'} | \`${e.targetFile}\` | ${e.reason} |`;
  });
  return [
    '| Tâche | Domaine | LOC | Refs | Action | Cible proposée | Alias | Fichier cible | Raison |',
    '| :--- | :--- | ---: | :--- | :--- | :--- | :---: | :--- | :--- |',
    ...rows,
  ].join('\n');
}

/**
 * Render the structured French Markdown audit report.
 * @param {object} report
 */
export function renderMarkdownReport(report) {
  const docParity = report.docParity || { documented: [], undocumentedTasks: [], ghostDocTasks: [] };
  const undocList = docParity.undocumentedTasks.map((t) => `\`${t}\``).join(', ') || '_aucune_';
  const ghostList = docParity.ghostDocTasks.map((t) => `\`${t}\``).join(', ') || '_aucune_';

  return [
    '# Audit & Rationalisation `Taskfile.yml` (Phase 1 — #275)',
    '',
    '## 1. Synthèse globale',
    '',
    renderActionTable(report.summary),
    '',
    '## 2. Répartition par domaine cible',
    '',
    renderDomainTable(report.domains),
    '',
    `## 3. Cibles CI (${report.ciTargets.length})`,
    '',
    renderCiTable(report.ciTargets),
    '',
    `## 4. Blocs inline multilignes (${report.multilineTasks.length})`,
    '',
    renderMultilineTable(report.multilineTasks),
    '',
    `## 5. Scripts non référencés (${report.unreferencedScripts.length})`,
    '',
    renderUnrefScriptsTable(report.unreferencedScripts),
    '',
    '## 6. Parité documentation (`docs/reference/commandes-taskfile.md`)',
    '',
    `- **Tâches documentées** : ${docParity.documented.length}`,
    `- **Non documentées (${docParity.undocumentedTasks.length})** : ${undocList}`,
    `- **Commandes fantômes (${docParity.ghostDocTasks.length})** : ${ghostList}`,
    '',
    `## 7. Matrice de rationalisation (${report.tasks.length}/${report.tasks.length})`,
    '',
    renderMatrixTable(report.tasks),
    '',
  ].join('\n');
}

function runDryProbe(taskName, cwd) {
  return new Promise((resolve) => {
    execFile('task', ['--dry', '--silent', taskName], { cwd, timeout: 5000 }, (err) => {
      resolve({ name: taskName, status: err ? 'fail' : 'ok', error: err ? err.message.split('\n')[0] : null });
    });
  });
}

async function runDryChecks(tasks, cwd) {
  const results = {};
  const queue = [];
  for (const t of tasks) {
    if (t.hasDynamicShVar) {
      results[t.name] = { name: t.name, status: 'skipped-dynamic-sh', error: null };
    } else {
      queue.push(t.name);
    }
  }
  const batchSize = 8;
  for (let i = 0; i < queue.length; i += batchSize) {
    const batch = queue.slice(i, i + batchSize);
    const settled = await Promise.all(batch.map((name) => runDryProbe(name, cwd)));
    for (const item of settled) results[item.name] = item;
  }
  return results;
}

const DEFAULT_CHECK_THRESHOLDS = {
  maxRootLines: 180,
  maxPublicList: 65,
  maxDescLen: 110,
  maxMultilineBlocks: 0,
  maxShellRecursive: 0,
  maxUndocumented: 0,
  maxGhostDoc: 0,
  requireRuntimeMatch: true,
};

function collectThresholdFailures(stats, limits) {
  const checks = [
    ['rootTaskfileLines', stats.rootLines, limits.maxRootLines],
    ['publicListCount', stats.publicList, limits.maxPublicList],
    ['multilineBlocksCount', stats.inlines, limits.maxMultilineBlocks],
    ['shellRecursiveCount', stats.shellRecursive, limits.maxShellRecursive],
    ['undocumentedCount', stats.undocumented, limits.maxUndocumented],
    ['ghostDocCount', stats.ghostDoc, limits.maxGhostDoc],
  ];
  const failures = [];
  for (const [label, actual, max] of checks) {
    if (actual > max) failures.push(`${label}=${actual} > ${max}`);
  }
  return failures;
}

function collectIntegrityFailures(summary, limits) {
  const checks = [
    ['missingIncludes', summary.missingIncludes],
    ['escapedIncludes', summary.escapedIncludes],
    ['duplicateTasks', summary.duplicateTasks],
    ['duplicateAliases', summary.duplicateAliases],
  ];
  const failures = [];
  for (const [label, list] of checks) {
    if (Array.isArray(list) && list.length > 0) failures.push(`${label}=[${list.join(', ')}]`);
  }
  if (summary.runtimeCheckStatus === 'error') {
    failures.push(`runtimeCheckStatus=error (${summary.runtimeCheckError || 'task failed'})`);
  } else if (limits.requireRuntimeMatch && summary.runtimeCheckStatus === 'missing-binary' && process.env.CI) {
    failures.push('runtimeCheckStatus=missing-binary (task binary required in CI)');
  }
  return failures;
}

/**
 * Evaluate deterministic CI anti-drift parity gate thresholds against an audit report.
 * Skips runtime parity gracefully only when `task` binary is missing (`ENOENT`) outside CI.
 * @param {object} report
 * @param {Partial<typeof DEFAULT_CHECK_THRESHOLDS>} [thresholds]
 */
export function evaluateTaskfileCheckGate(report, thresholds = {}) {
  const limits = { ...DEFAULT_CHECK_THRESHOLDS, ...thresholds };
  const s = report?.summary || {};
  const tasks = Array.isArray(report?.tasks) ? report.tasks : [];
  const total = s.totalTasks ?? tasks.length;
  const documented = s.documentedCount ?? 0;
  const stats = {
    rootLines: s.rootTaskfileLines ?? 0,
    modules: s.moduleFilesCount ?? 0,
    publicList: s.publicListCount ?? 0,
    total,
    docPct: total > 0 ? Math.round((documented / total) * 100) : 100,
    inlines: s.multilineBlocksCount ?? 0,
    shellRecursive: s.shellRecursiveCount ?? 0,
    undocumented: s.undocumentedCount ?? 0,
    ghostDoc: s.ghostDocCount ?? 0,
  };
  const failures = [...collectIntegrityFailures(s, limits), ...collectThresholdFailures(stats, limits)];
  if (limits.requireRuntimeMatch && s.runtimeCheckStatus !== 'error' && s.parseRuntimeMatch === false) {
    const missing = Array.isArray(s.runtimeMissingTasks) ? s.runtimeMissingTasks : [];
    const extra = Array.isArray(s.runtimeExtraTasks) ? s.runtimeExtraTasks : [];
    const detail =
      missing.length > 0 || extra.length > 0
        ? `missing=[${missing.slice(0, 5).join(', ')}], extra=[${extra.slice(0, 5).join(', ')}]`
        : `parsed=${total}, runtime=${s.runtimeTasks}`;
    failures.push(`parseRuntimeMatch=false (${detail})`);
  }
  for (const t of tasks) {
    const len = t.descLen ?? (t.desc ? t.desc.length : 0);
    if (len > limits.maxDescLen) failures.push(`descLen(${t.name})=${len} > ${limits.maxDescLen}`);
  }
  const line = `[taskfile:parity] OK (root=${stats.rootLines}L, modules=${stats.modules}, public=${stats.publicList}, total=${stats.total}, doc=${stats.docPct}%, inlines=${stats.inlines})`;
  return { ok: failures.length === 0, failures, stats, line };
}

function parseCliArgs(argv) {
  const opts = { json: false, markdown: false, check: false, out: null, withGit: false, withDry: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--markdown') opts.markdown = true;
    else if (arg === '--check') opts.check = true;
    else if (arg === '--with-git') opts.withGit = true;
    else if (arg === '--with-dry') opts.withDry = true;
    else if (arg === '--out' && argv[i + 1]) {
      opts.out = argv[i + 1];
      i += 1;
    }
  }
  return opts;
}

function getRuntimeTaskNames(cwd) {
  try {
    const raw = execFileSync('task', ['--list-all', '--json'], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
    const parsed = JSON.parse(raw);
    const names = Array.isArray(parsed.tasks) ? parsed.tasks.map((t) => t.name) : [];
    return { status: 'ok', names, error: null };
  } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'missing-binary', names: null, error: null };
    const error = err?.message ? String(err.message).split('\n')[0] : String(err);
    return { status: 'error', names: null, error };
  }
}

function loadGitHistory(cwd, taskNames, definitionFiles = ['Taskfile.yml']) {
  const raw = execFileSync('git', ['log', '--format====COMMIT %H %cs===', '-p', '--', ...definitionFiles], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return parseGitTaskHistory(raw, taskNames);
}

function buildInternalCallersMap(tasks, aliasToTask) {
  const taskSet = new Set(tasks.map((t) => t.name));
  const map = {};
  for (const t of tasks) map[t.name] = new Set();
  for (const t of tasks) {
    const called = [...t.deps, ...t.yamlTaskCalls, ...t.shellTaskCalls];
    for (const raw of called) {
      const target = taskSet.has(raw) ? raw : aliasToTask[raw];
      if (target && target !== t.name) map[target].add(t.name);
    }
  }
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, [...v].sort()]));
}

function buildFastDocScan(rootDir, taskNames, aliasToTask) {
  const refs = {};
  for (const name of taskNames) refs[name] = emptyRefEntry();
  const docParity = parseDocTaskParity(rootDir, new Set(taskNames), aliasToTask);
  return { refs, ciByFile: {}, docParity };
}

/**
 * Execute full read-only Taskfile audit on a repository directory.
 * @param {string} rootDir
 * @param {{ withGit?: boolean, withDry?: boolean, withRefs?: boolean }} [options]
 */
export async function buildAuditReport(rootDir, options = {}) {
  const withRefs = options.withRefs !== false;
  const parsed = loadTaskfileBundle(rootDir);
  const taskNames = parsed.tasks.map((t) => t.name);
  const runtime = getRuntimeTaskNames(rootDir);
  const scan = withRefs
    ? scanRepoTaskReferences(rootDir, taskNames, parsed.aliasToTask, parsed.definitionFiles)
    : buildFastDocScan(rootDir, taskNames, parsed.aliasToTask);
  const history = options.withGit ? loadGitHistory(rootDir, taskNames, [...parsed.definitionFiles]) : {};
  const dryChecks = options.withDry ? await runDryChecks(parsed.tasks, rootDir) : null;
  const callersMap = buildInternalCallersMap(parsed.tasks, parsed.aliasToTask);

  const allScriptRefs = new Set();
  for (const t of parsed.tasks) for (const s of t.scriptRefs) allScriptRefs.add(s);
  const unreferencedScripts = withRefs ? auditUnreferencedScripts(rootDir, allScriptRefs) : [];

  const actions = withRefs
    ? { 'keep-public': 0, 'group-param': 0, 'mark-internal': 0, 'deprecate-alias': 0, remove: 0 }
    : null;
  const enrichedTasks = parsed.tasks.map((t) => {
    const refs = scan.refs[t.name];
    const hist = history[t.name] || null;
    const internalCallers = callersMap[t.name] || [];
    const cls = withRefs
      ? classifyTask(t, refs, hist, internalCallers)
      : { domain: resolveDomain(t.name), targetFile: DOMAIN_TARGET_FILES[resolveDomain(t.name)], action: null };
    if (actions && cls.action) actions[cls.action] += 1;
    return {
      ...t,
      refs,
      internalCallers,
      history: hist,
      ...cls,
      dryCheck: dryChecks ? dryChecks[t.name] : null,
    };
  });

  const ciTargets = enrichedTasks
    .filter((t) => t.refs.ci > 0)
    .map((t) => ({ task: t.name, refs: t.refs.ci, files: t.refs.ciFiles }))
    .sort((a, b) => b.refs - a.refs || a.task.localeCompare(b.task));
  const multilineTasks = enrichedTasks.filter((t) => t.hasMultilineBlock);
  const publicListCount = parsed.tasks.filter((t) => t.descLen > 0 && !t.isInternal).length;
  const hiddenCallableCount = parsed.tasks.filter((t) => t.descLen === 0 && !t.isInternal).length;
  const shellRecursiveCount = parsed.tasks.reduce((acc, t) => acc + t.shellTaskCalls.length, 0);

  const runtimeTasks = runtime.names ? runtime.names.length : null;
  let runtimeMissingTasks = [];
  let runtimeExtraTasks = [];
  let parseRuntimeMatch = null;
  if (runtime.names !== null) {
    const parsedSet = new Set(taskNames);
    const runtimeSet = new Set(runtime.names);
    runtimeMissingTasks = [...parsedSet].filter((name) => !runtimeSet.has(name)).sort();
    runtimeExtraTasks = [...runtimeSet].filter((name) => !parsedSet.has(name)).sort();
    parseRuntimeMatch = runtimeMissingTasks.length === 0 && runtimeExtraTasks.length === 0;
  }
  return {
    summary: {
      totalTasks: parsed.tasks.length,
      runtimeTasks,
      runtimeCheckStatus: runtime.status,
      runtimeCheckError: runtime.error,
      parseRuntimeMatch,
      runtimeMissingTasks,
      runtimeExtraTasks,
      rootTaskfileLines: parsed.rootTaskfileLines,
      moduleFilesCount: parsed.moduleFilesCount,
      missingIncludes: parsed.missingIncludes,
      escapedIncludes: parsed.escapedIncludes,
      duplicateTasks: parsed.duplicateTasks,
      duplicateAliases: parsed.duplicateAliases,
      publicListCount,
      hiddenCallableCount,
      actions,
      ciTargetsCount: ciTargets.length,
      multilineBlocksCount: multilineTasks.length,
      shellRecursiveCount,
      unreferencedScriptsCount: unreferencedScripts.length,
      documentedCount: scan.docParity.documented.length,
      undocumentedCount: scan.docParity.undocumentedTasks.length,
      ghostDocCount: scan.docParity.ghostDocTasks.length,
    },
    domains: buildDomainSummary(enrichedTasks),
    ciTargets,
    ciByFile: scan.ciByFile,
    multilineTasks,
    unreferencedScripts,
    docParity: scan.docParity,
    tasks: enrichedTasks,
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.check) {
    const report = await buildAuditReport(process.cwd(), { withGit: false, withDry: false, withRefs: false });
    const gate = evaluateTaskfileCheckGate(report);
    if (gate.ok) {
      process.stdout.write(`${gate.line}\n`);
      return;
    }
    const detail = gate.failures.map((f) => `  - ${f}`).join('\n');
    process.stderr.write(`[taskfile:parity] FAIL (${gate.failures.length})\n${detail}\n`);
    process.exitCode = 1;
    return;
  }
  const report = await buildAuditReport(process.cwd(), { withGit: opts.withGit, withDry: opts.withDry });
  const output = opts.markdown && !opts.json ? renderMarkdownReport(report) : JSON.stringify(report, null, 2);

  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, `${output}\n`, 'utf8');
  } else {
    process.stdout.write(`${output}\n`);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  await main();
}
