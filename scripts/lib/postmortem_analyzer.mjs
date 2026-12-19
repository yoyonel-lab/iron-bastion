/**
 * Pure zero-I/O Agent Efficiency & Session Post-Mortem Analyzer for Iron Bastion.
 * Parses Antigravity (`transcript.jsonl`) logs across 5 empirical axes:
 *   1. Feedback speed & actionability (`TTFF`, max silent gap, visible checkpoints)
 *   2. Context acquisition time broken down by engineering domain (`UI/UX`, `CORE/TECH`,
 *      `RENDERER`, `GAMEPLAY`, `AUDIO`, `DESIGN`, `REPLAY/CLI`, `CI/INFRA/ADB`, `DOCS`)
 *   3. Cold-start / ramp-up profile (batch parallelism, sliced vs full reads, premature QA)
 *   4. Error & recovery velocity (`MTTR`, recovery turns, user course-corrections)
 *   5. User prompting leverage score & concrete prompt-engineering recommendations
 */

export const DOMAINS = Object.freeze([
  'UI/UX',
  'CORE/TECH',
  'RENDERER',
  'GAMEPLAY',
  'AUDIO',
  'DESIGN',
  'REPLAY/CLI',
  'CI/INFRA/ADB',
  'DOCS',
]);

const DOMAIN_PATH_RULES = Object.freeze([
  ['UI/UX', /(?:^|\/)(?:src\/ui\/|styles\/|index\.html)/i],
  ['RENDERER', /(?:^|\/)(?:src\/graphics\/|src\/entities\/)/i],
  ['GAMEPLAY', /(?:^|\/)(?:src\/gameplay\/|src\/physics\/)/i],
  ['AUDIO', /(?:^|\/)(?:src\/audio\/|bgm\.html)/i],
  ['CORE/TECH', /(?:^|\/)(?:src\/core\/|src\/app\/|src\/input\/|src\/main\.js)/i],
  ['DESIGN', /(?:^|\/)(?:docs\/design\/|scripts\/st4d\/)/i],
  ['REPLAY/CLI', /(?:^|\/)(?:replays\/|scripts\/(?:inspect_ibr2|lib\/ibr2|verify_replay|verify_live_replay))/i],
  ['CI/INFRA/ADB', /(?:^|\/)(?:\.github\/|Taskfile\.yml|scripts\/(?:adb|build_prod|deploy|serve|ci))/i],
  ['DOCS', /(?:^|\/)(?:docs\/|README\.md|GEMINI\.md)/i],
]);

const DOMAIN_PROMPT_RULES = Object.freeze([
  [
    'UI/UX',
    /\b(ui|ux|hud|menu|sous[- ]?menu|escape|bouton|transparen|opacit|player|replay\s*bar|mobile|modal)\b/i,
  ],
  ['RENDERER', /\b(shader|glsl|webgl|shadow|ombre|bloom|gi|ao|eau|water|msaa|fxaa|render|postfx|vram|gpu)\b/i],
  ['GAMEPLAY', /\b(gameplay|physic|obb|hitbox|boss|collision|camera|caméra|arwing|roll|lock|homing)\b/i],
  ['AUDIO', /\b(audio|bgm|sfx|midi|dsp|son|sound|latence\s*audio)\b/i],
  ['DESIGN', /\b(game\s*design|design\s*system|mockup|token|contrast|wcag|équilibr|feasibility|st4d)\b/i],
  [
    'CORE/TECH',
    /\b(fsm|commandbus|settings|store|arch|refactor|core|perf|benchmark|a\/b|memory|gc|post[- ]?mortem)\b/i,
  ],
  ['REPLAY/CLI', /\b(ibr2|tui|ksv|replay\s*format|checkpoint|codec)\b/i],
  [
    'CI/INFRA/ADB',
    /\b(adb|redmi|brave|ci\/cd|pr|pull\s*request|commit|push|github|action|deploy|o2switch|taskfile)\b/i,
  ],
  ['DOCS', /\b(doc|vitepress|di[aá]taxis|readme|adr|changelog)\b/i],
]);

const USER_REDIRECT_RE =
  /(qu['’]est[- ]ce que tu fais|pourquoi ça prend|trop long|tu fais quoi|il ne faut pas|attends|stop|non[, !]|faux|pas comme ça|wrong|why is this taking)/i;

const EDIT_TOOLS = new Set(['edit_file', 'write_file', 'replace_symbol_source', 'add_field_to_model']);
const PREMATURE_FULL_QA_RE = /\btask\s+(?:qa(?::fast)?|verify|test:unit)\b/;

/** Unwraps JSON-stringified tool arguments emitted by AGY compact transcripts. */
export function unwrapArg(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

const LOCAL_HOME_RE = new RegExp(`(?:file:${'//'})?${['', 'home', ''].join('/')}[^/\\s"'\`]+`, 'g');

/** Strips machine-local home directory prefixes from paths for privacy-safe reports. */
export function redactLocalPaths(text) {
  if (typeof text !== 'string') return '';
  return text.replace(LOCAL_HOME_RE, (m) => (m.startsWith('file:') ? 'file:~' : '~'));
}

function parseTsMs(iso) {
  const ms = Date.parse(iso || '');
  return Number.isFinite(ms) ? ms : null;
}

function extractUserText(rawContent) {
  if (typeof rawContent !== 'string') return '';
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(rawContent);
  return (match ? match[1] : rawContent).trim();
}

/** Classifies a cycle's engineering domains from touched file paths and prompt keywords. */
export function classifyDomains(filePaths = [], promptText = '') {
  const scores = new Map();
  const bump = (dom, w) => scores.set(dom, (scores.get(dom) || 0) + w);

  for (let i = 0; i < filePaths.length; i++) {
    const fp = String(filePaths[i] || '');
    for (let j = 0; j < DOMAIN_PATH_RULES.length; j++) {
      const [dom, re] = DOMAIN_PATH_RULES[j];
      if (re.test(fp)) bump(dom, 3);
    }
  }
  for (let j = 0; j < DOMAIN_PROMPT_RULES.length; j++) {
    const [dom, re] = DOMAIN_PROMPT_RULES[j];
    if (re.test(promptText || '')) bump(dom, 2);
  }
  if (scores.size === 0) return ['CORE/TECH'];
  return [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([dom]) => dom);
}

/** Evaluates user prompt clarity & leverage signals (0–100) without subjective fluff. */
export function scoreUserPrompt(promptText, mediaCount = 0) {
  const text = String(promptText || '').trim();
  const proseOnly = text.replace(/```[\s\S]*?```/g, ' ').trim();
  const signals = {
    hasVisual: mediaCount > 0,
    hasNumberedList: /(?:^|\n)\s*(?:\d+[.)]|[-*])\s+\S/.test(proseOnly),
    hasExplicitDomain: DOMAIN_PROMPT_RULES.some(([, re]) => re.test(proseOnly)),
    hasConstraintsOrEnv:
      /(?:\d{1,3}(?:\.\d{1,3}){3}:\d+|redmi|mobile|desktop|brave|120\s*hz|haptiq|sans\s+|par\s+défaut|défaut|timeout|preset)/i.test(
        proseOnly
      ),
    hasActionScope: /\b(commit|push|pr|ci\/cd|label|screenshot|fix|corrig|vérifi|test|go\b)/i.test(proseOnly),
  };
  let score = 20;
  if (signals.hasVisual) score += 25;
  if (signals.hasNumberedList) score += 20;
  if (signals.hasExplicitDomain) score += 15;
  if (signals.hasConstraintsOrEnv) score += 10;
  if (signals.hasActionScope) score += 10;
  const wordCount = proseOnly ? proseOnly.split(/\s+/).filter(Boolean).length : 0;
  return {
    score: Math.min(100, score),
    wordCount,
    mediaCount,
    signals,
    isRedirect: USER_REDIRECT_RE.test(proseOnly),
  };
}

function detectFailureInStep(step) {
  if (step.source === 'USER_EXPLICIT') return null;
  const txt = typeof step.content === 'string' ? step.content : '';
  if (step.error) return { kind: 'tool_error', detail: String(step.error).slice(0, 120) };
  if (/Encountered error in tool execution/i.test(txt)) {
    return { kind: 'tool_error', detail: txt.slice(0, 120) };
  }
  if (/\[FAIL\] Failed:\s*[1-9]/i.test(txt) || /Failed checks:/i.test(txt)) {
    return { kind: 'ci_fail', detail: 'CI check failed' };
  }
  const exitMatch = /Command exited with code (\d+)/.exec(txt);
  if (exitMatch && Number(exitMatch[1]) !== 0) {
    return { kind: 'cmd_fail', detail: `exit code ${exitMatch[1]}` };
  }
  if (/failed to connect to|ERR_MODULE_NOT_FOUND|TypeError:|AssertionError/i.test(txt)) {
    return { kind: 'cmd_fail', detail: txt.slice(0, 120) };
  }
  return null;
}

function isSuccessOutput(step) {
  if (step.source === 'USER_EXPLICIT' || step.type === 'PLANNER_RESPONSE') return false;
  const txt = typeof step.content === 'string' ? step.content : '';
  if (step.error || /Encountered error/i.test(txt)) return false;
  return (
    /Command exited with code 0/.test(txt) ||
    /Applied \d+ edit|Made 1 replacement|Created file/.test(txt) ||
    /\[FAIL\] Failed:\s*0/.test(txt)
  );
}

function trackReadTool(args, tracker) {
  const isSliced = args.StartLine !== undefined || args.EndLine !== undefined;
  if (tracker.firstEditMs === null) {
    tracker.preEditReads++;
    if (isSliced) tracker.preEditSlicedReads++;
    else tracker.preEditFullReads++;
  }
  if (isSliced) tracker.slicedReads++;
  else tracker.fullReads++;
}

function trackRunCommand(args, tracker) {
  if (tracker.firstEditMs !== null) return;
  tracker.preEditCommands++;
  const cmd = String(unwrapArg(args.CommandLine || '') || '');
  if (PREMATURE_FULL_QA_RE.test(cmd)) tracker.prematureFullQa = true;
}

function inspectToolCall(tc, tracker) {
  const name = tc?.name || '';
  const args = tc?.args || {};
  tracker.totalTools++;
  const pathArg = unwrapArg(args.Path || args.path || '');
  if (typeof pathArg === 'string' && pathArg) tracker.touchedPaths.push(redactLocalPaths(pathArg));

  if (EDIT_TOOLS.has(name)) {
    if (tracker.firstEditMs === null) tracker.firstEditMs = tracker.stepMs;
    tracker.edits++;
  } else if (name === 'read_file') {
    trackReadTool(args, tracker);
  } else if (name === 'run_command') {
    trackRunCommand(args, tracker);
  }
}

function finalizeCycle(cycle) {
  const startMs = cycle.startMs;
  const endMs = cycle.lastModelMs ?? startMs;
  const activeSec = Math.max(0, (endMs - startMs) / 1000);
  const ttffSec = cycle.firstVisibleMs !== null ? Math.max(0, (cycle.firstVisibleMs - startMs) / 1000) : activeSec;
  const timeToFirstEditSec = cycle.firstEditMs !== null ? Math.max(0, (cycle.firstEditMs - startMs) / 1000) : null;

  const avgFirst3Parallel =
    cycle.first3ToolCounts.length > 0
      ? +(cycle.first3ToolCounts.reduce((s, n) => s + n, 0) / cycle.first3ToolCounts.length).toFixed(2)
      : 0;
  const totalReads = cycle.fullReads + cycle.slicedReads;
  const readEfficiencyPct = totalReads > 0 ? Math.round((cycle.slicedReads / totalReads) * 100) : 100;

  const antiPatterns = [];
  if (cycle.prematureFullQa) antiPatterns.push('PREMATURE_FULL_QA');
  if (cycle.preEditFullReads >= 5) antiPatterns.push('EXCESSIVE_FULL_READS');
  if (cycle.first3ToolCounts.length >= 2 && avgFirst3Parallel < 1.8) antiPatterns.push('SERIAL_DISCOVERY');
  if (ttffSec > 90) antiPatterns.push('LONG_SILENCE_BEFORE_FEEDBACK');

  const domains = classifyDomains(cycle.touchedPaths, cycle.promptText);
  const recovered = cycle.failures.filter((f) => f.recoverySec !== null);
  const mttrSec =
    recovered.length > 0
      ? +(recovered.reduce((s, f) => s + f.recoverySec, 0) / recovered.length).toFixed(1)
      : null;

  return {
    cycleIndex: cycle.cycleIndex,
    startedAt: cycle.startedAt,
    promptPreview: redactLocalPaths(cycle.promptText).replace(/\s+/g, ' ').slice(0, 110),
    promptEval: cycle.promptEval,
    primaryDomain: domains[0],
    domains,
    activeSec: +activeSec.toFixed(1),
    ttffSec: +ttffSec.toFixed(1),
    longestSilentGapSec: +cycle.longestSilentGapSec.toFixed(1),
    visibleReplies: cycle.visibleReplies,
    timeToFirstEditSec: timeToFirstEditSec !== null ? +timeToFirstEditSec.toFixed(1) : null,
    edits: cycle.edits,
    totalTools: cycle.totalTools,
    plannerSteps: cycle.plannerSteps,
    preEditReads: cycle.preEditReads,
    preEditFullReads: cycle.preEditFullReads,
    preEditSlicedReads: cycle.preEditSlicedReads,
    preEditCommands: cycle.preEditCommands,
    first3Parallelism: avgFirst3Parallel,
    readEfficiencyPct,
    antiPatterns,
    failures: cycle.failures,
    mttrSec,
    tokens: {
      input: cycle.inputTokens,
      cacheRead: cycle.cacheReadTokens,
      output: cycle.outputTokens,
      cacheHitPct:
        cycle.inputTokens + cycle.cacheReadTokens > 0
          ? +((cycle.cacheReadTokens / (cycle.inputTokens + cycle.cacheReadTokens)) * 100).toFixed(1)
          : 0,
    },
  };
}

function createCycleTracker(step, cycleIndex) {
  const promptText = extractUserText(step.content);
  const mediaCount = Array.isArray(step.media) ? step.media.length : 0;
  const startMs = parseTsMs(step.created_at) ?? 0;
  return {
    cycleIndex,
    startedAt: step.created_at || '',
    startMs,
    lastModelMs: startMs,
    lastVisibleMs: startMs,
    firstVisibleMs: null,
    longestSilentGapSec: 0,
    visibleReplies: 0,
    firstEditMs: null,
    edits: 0,
    totalTools: 0,
    plannerSteps: 0,
    first3ToolCounts: [],
    preEditReads: 0,
    preEditFullReads: 0,
    preEditSlicedReads: 0,
    fullReads: 0,
    slicedReads: 0,
    preEditCommands: 0,
    prematureFullQa: false,
    touchedPaths: [],
    failures: [],
    openFailure: null,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    promptText,
    promptEval: scoreUserPrompt(promptText, mediaCount),
    stepMs: startMs,
  };
}

function recordPlannerStep(step, cur, tsMs) {
  cur.plannerSteps++;
  cur.inputTokens += Number(step.input_tokens) || 0;
  cur.cacheReadTokens += Number(step.cache_read_tokens) || 0;
  cur.outputTokens += Number(step.output_tokens) || 0;
  const tcs = Array.isArray(step.tool_calls) ? step.tool_calls : [];
  if (cur.first3ToolCounts.length < 3 && tcs.length > 0) cur.first3ToolCounts.push(tcs.length);
  for (let j = 0; j < tcs.length; j++) inspectToolCall(tcs[j], cur);

  if (typeof step.content === 'string' && step.content.trim().length > 0) {
    const gapSec = Math.max(0, (tsMs - cur.lastVisibleMs) / 1000);
    if (gapSec > cur.longestSilentGapSec) cur.longestSilentGapSec = gapSec;
    if (cur.firstVisibleMs === null) cur.firstVisibleMs = tsMs;
    cur.lastVisibleMs = tsMs;
    cur.visibleReplies++;
  }
  if (cur.openFailure) cur.openFailure.recoverySteps++;
}

function processStepInCycle(step, cur) {
  const tsMs = parseTsMs(step.created_at) ?? cur.lastModelMs;
  cur.stepMs = tsMs;
  if (tsMs > cur.lastModelMs) cur.lastModelMs = tsMs;

  if (step.type === 'PLANNER_RESPONSE') {
    recordPlannerStep(step, cur, tsMs);
    return;
  }

  const fail = detectFailureInStep(step);
  if (fail) {
    const entry = {
      kind: fail.kind,
      detail: redactLocalPaths(fail.detail),
      atMs: tsMs,
      recoverySec: null,
      recoverySteps: 0,
    };
    cur.failures.push(entry);
    cur.openFailure = entry;
    return;
  }
  if (cur.openFailure && isSuccessOutput(step)) {
    cur.openFailure.recoverySec = +Math.max(0, (tsMs - cur.openFailure.atMs) / 1000).toFixed(1);
    cur.openFailure = null;
  }
}

function aggregateByDomain(cycles) {
  const map = new Map();
  for (let i = 0; i < cycles.length; i++) {
    const c = cycles[i];
    const dom = c.primaryDomain;
    let bucket = map.get(dom);
    if (!bucket) {
      bucket = {
        domain: dom,
        cycles: 0,
        ttffSum: 0,
        editCycles: 0,
        ttfeSum: 0,
        activeSum: 0,
        edits: 0,
        tools: 0,
        failures: 0,
      };
      map.set(dom, bucket);
    }
    bucket.cycles++;
    bucket.ttffSum += c.ttffSec;
    bucket.activeSum += c.activeSec;
    bucket.edits += c.edits;
    bucket.tools += c.totalTools;
    bucket.failures += c.failures.length;
    if (c.timeToFirstEditSec !== null) {
      bucket.editCycles++;
      bucket.ttfeSum += c.timeToFirstEditSec;
    }
  }
  return [...map.values()].map((b) => ({
    domain: b.domain,
    cycles: b.cycles,
    avgTtffSec: +(b.ttffSum / b.cycles).toFixed(1),
    avgTimeToFirstEditSec: b.editCycles > 0 ? +(b.ttfeSum / b.editCycles).toFixed(1) : null,
    avgActiveSec: +(b.activeSum / b.cycles).toFixed(1),
    edits: b.edits,
    tools: b.tools,
    failures: b.failures,
  }));
}

function buildRecommendations(summary, cycles) {
  const agentTips = [];
  const userTips = [];
  const antiSet = new Set(cycles.flatMap((c) => c.antiPatterns));

  if (antiSet.has('PREMATURE_FULL_QA')) {
    agentTips.push(
      'Ne jamais lancer `task qa:fast` / `task verify` complet avant le 1er edit : cibler `node --test <fichier>` (< 2 s) en boucle interne.'
    );
  }
  if (antiSet.has('EXCESSIVE_FULL_READS')) {
    agentTips.push(
      'Remplacer les lectures complètes de gros fichiers (`read_file` sans bornes) par `rg -n` + tranches `StartLine/EndLine` (cible ≥ 60 % lectures ciblées).'
    );
  }
  if (summary.maxSilentGapSec > 90) {
    agentTips.push(
      `SLA Feedback dépassé (silence max ${summary.maxSilentGapSec}s > 90s) : envoyer un point d’étape factuel dès 45–60 s avant de lancer un job long.`
    );
  }
  if (summary.mttrSec !== null && summary.mttrSec > 45) {
    agentTips.push(
      `MTTR élevé (${summary.mttrSec}s) : vérifier la signature exacte des helpers (` +
        '`rg` 1 s) avant d’exécuter des sondes CDP/ADB.'
    );
  }
  if (agentTips.length === 0) {
    agentTips.push('Cadence, parallélisme et récupération dans les cibles optimales.');
  }

  const promptScores = cycles.map((c) => c.promptEval);
  const missingVisual = promptScores.filter((p) => !p.signals.hasVisual).length;
  const missingScope = promptScores.filter((p) => !p.signals.hasActionScope).length;
  const missingEnv = promptScores.filter((p) => !p.signals.hasConstraintsOrEnv).length;
  if (missingVisual > 0 && cycles.some((c) => c.primaryDomain === 'UI/UX' || c.primaryDomain === 'RENDERER')) {
    userTips.push(
      'Joindre 1 capture annotée (flèches/zones rouges) dès le 1er message UI/3D — réduit drastiquement le temps de diagnostic.'
    );
  }
  if (missingEnv > 0) {
    userTips.push(
      'Préciser dès le prompt initial les contraintes terrain (ex. `Redmi ADB IP:PORT`, `haptics OFF`, viewport cible, preset `MINIMAL`/`HIGH`).'
    );
  }
  if (missingScope > 0) {
    userTips.push(
      'Indiquer le niveau d’autonomie voulu en 1 ligne (ex. `diag seul`, `code + tests ciblés`, ou `code + commits SoC + PR + suivi CI`).'
    );
  }
  userTips.push(
    'Mentionner le domaine (`[UI/UX]`, `[RENDERER]`, `[GAMEPLAY]`, `[CORE]`, `[ADB]`) + critère de sortie mesurable pour couper la phase d’exploration à < 30 s.'
  );
  return { agentTips, userTips };
}

function avgOf(values, digits = 1) {
  if (!values.length) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  return digits === 0 ? Math.round(sum / values.length) : +(sum / values.length).toFixed(digits);
}

function buildSessionSummary(sessionId, cycles) {
  const editTimes = cycles.map((c) => c.timeToFirstEditSec).filter((v) => v !== null);
  const allFailures = cycles.flatMap((c) => c.failures);
  const recovered = allFailures.filter((f) => f.recoverySec !== null);
  const totalIn = cycles.reduce((s, c) => s + c.tokens.input, 0);
  const totalCache = cycles.reduce((s, c) => s + c.tokens.cacheRead, 0);
  const totalOut = cycles.reduce((s, c) => s + c.tokens.output, 0);
  const totalEdits = cycles.reduce((s, c) => s + c.edits, 0);

  return {
    sessionId,
    cycleCount: cycles.length,
    redirectCount: cycles.filter((c) => c.promptEval.isRedirect).length,
    totalActiveSec: +cycles.reduce((s, c) => s + c.activeSec, 0).toFixed(1),
    avgTtffSec:
      avgOf(
        cycles.map((c) => c.ttffSec),
        1
      ) ?? 0,
    maxSilentGapSec: cycles.length ? +Math.max(...cycles.map((c) => c.longestSilentGapSec)).toFixed(1) : 0,
    avgTimeToFirstEditSec: avgOf(editTimes, 1),
    avgFirst3Parallelism:
      avgOf(
        cycles.map((c) => c.first3Parallelism),
        2
      ) ?? 0,
    avgReadEfficiencyPct:
      avgOf(
        cycles.map((c) => c.readEfficiencyPct),
        0
      ) ?? 100,
    totalEdits,
    totalTools: cycles.reduce((s, c) => s + c.totalTools, 0),
    failureCount: allFailures.length,
    recoveredCount: recovered.length,
    mttrSec: avgOf(
      recovered.map((f) => f.recoverySec),
      1
    ),
    avgRecoverySteps: avgOf(
      recovered.map((f) => f.recoverySteps),
      1
    ),
    avgPromptLeverageScore:
      avgOf(
        cycles.map((c) => c.promptEval.score),
        0
      ) ?? 0,
    tokens: {
      input: totalIn,
      cacheRead: totalCache,
      output: totalOut,
      cacheHitPct: totalIn + totalCache > 0 ? +((totalCache / (totalIn + totalCache)) * 100).toFixed(1) : 0,
      outputPerEdit: totalEdits > 0 ? Math.round(totalOut / totalEdits) : null,
    },
  };
}

/**
 * Crosses session velocity (`summary`) with a topological coherence diff (`diffGraphs`).
 * Flags "vitesse empruntée à la décohérence" whenever `deltaCStruct < -0.02`.
 */
export function buildCoherenceCoupling(coherenceDiff, summary = {}) {
  if (!coherenceDiff) return null;
  const byName = new Map((coherenceDiff.metrics || []).map((m) => [m.name, m]));
  const cMetric = byName.get('C_struct');
  const sccMetric = byName.get('Cycles_SCC');
  const dagMetric = byName.get('DAG_Violations');
  const deltaCStruct = Number((coherenceDiff.deltaCStruct ?? cMetric?.delta ?? 0).toFixed(4));
  const cBefore = cMetric?.before ?? null;
  const cAfter = cMetric?.after ?? null;
  const deltaWalk = Number((coherenceDiff.deltaWalkCostTouched ?? 0).toFixed(3));
  const sccAfter = sccMetric?.after ?? 0;
  const dagAfter = dagMetric?.after ?? 0;
  const borrowedSpeedAlert = deltaCStruct < -0.02;
  let status = 'topologie stable';
  let verdictLabel = 'Neutre (=)';
  if (borrowedSpeedAlert) {
    status = 'vitesse empruntée à la décohérence';
    verdictLabel = 'Régression (-)';
  } else if (deltaCStruct > 0.005) {
    status = 'vélocité cohérente';
    verdictLabel = 'Progression (+)';
  }
  return {
    cBefore,
    cAfter,
    deltaCStruct,
    deltaWalkCostTouched: deltaWalk,
    sccAfter,
    dagAfter,
    touchedCount: coherenceDiff.touchedCount ?? 0,
    totalEdits: summary.totalEdits ?? 0,
    avgTimeToFirstEditSec: summary.avgTimeToFirstEditSec ?? null,
    borrowedSpeedAlert,
    status,
    verdict: verdictLabel,
  };
}

/**
 * Analyzes an array of parsed JSONL transcript records into a full 5-axis post-mortem report
 * (with optional topological coherence coupling when `coherenceDiff` is provided).
 */
export function analyzeTranscript(records, { sessionId = 'unknown', coherenceDiff = null } = {}) {
  const cyclesRaw = [];
  let cur = null;

  for (let i = 0; i < records.length; i++) {
    const step = records[i];
    if (!step || typeof step !== 'object') continue;
    if (step.source === 'USER_EXPLICIT' && step.type === 'USER_INPUT') {
      if (cur) cyclesRaw.push(cur);
      cur = createCycleTracker(step, cyclesRaw.length + 1);
      continue;
    }
    if (cur) processStepInCycle(step, cur);
  }
  if (cur) cyclesRaw.push(cur);

  const cycles = cyclesRaw.map(finalizeCycle);
  const summary = buildSessionSummary(sessionId, cycles);
  const domainBreakdown = aggregateByDomain(cycles);
  const recommendations = buildRecommendations(summary, cycles);
  const coherence = buildCoherenceCoupling(coherenceDiff, summary);
  if (coherence?.borrowedSpeedAlert) {
    recommendations.agentTips.push(
      `Alerte « vitesse empruntée à la décohérence » (ΔC_struct = ${coherence.deltaCStruct}) : lancer \`task coherence:diff:svg\` pour résorber les hubs \`deg > 7\` ou arêtes cross-paradigme ajoutées.`
    );
  }
  return coherence
    ? { summary, domainBreakdown, cycles, recommendations, coherence }
    : { summary, domainBreakdown, cycles, recommendations };
}

/** Aggregates multiple session post-mortems to compare efficiency across domains over time. */
export function aggregateSessions(reports) {
  const activeReports = reports.filter((r) => (r?.summary?.cycleCount || 0) > 0);
  const allCycles = activeReports.flatMap((r) => r.cycles || []);
  const domainBreakdown = aggregateByDomain(allCycles);
  const validTtff = activeReports.map((r) => r.summary.avgTtffSec).filter(Number.isFinite);
  const validMttr = activeReports.map((r) => r.summary.mttrSec).filter((v) => v !== null && Number.isFinite(v));
  const validTtfe = activeReports
    .map((r) => r.summary.avgTimeToFirstEditSec)
    .filter((v) => v !== null && Number.isFinite(v));

  return {
    sessionCount: activeReports.length,
    totalCycles: allCycles.length,
    avgTtffSec: validTtff.length ? +(validTtff.reduce((a, b) => a + b, 0) / validTtff.length).toFixed(1) : 0,
    avgTimeToFirstEditSec: validTtfe.length
      ? +(validTtfe.reduce((a, b) => a + b, 0) / validTtfe.length).toFixed(1)
      : null,
    avgMttrSec: validMttr.length ? +(validMttr.reduce((a, b) => a + b, 0) / validMttr.length).toFixed(1) : null,
    domainBreakdown,
  };
}

function verdict(val, goodThreshold, lowerIsBetter = true) {
  if (val === null || val === undefined) return 'Neutre (=)';
  const ok = lowerIsBetter ? val <= goodThreshold : val >= goodThreshold;
  return ok ? 'Progression (+)' : 'Régression (-)';
}

/** Formats a single-session post-mortem report as concise GitHub-Flavored Markdown. */
export function formatPostmortemMarkdown(report) {
  const { summary: s, domainBreakdown, cycles, recommendations } = report;
  const lines = [
    `# Post-Mortem Efficacité Agent — Session \`${s.sessionId}\``,
    '',
    '## 1. Synthèse KPI (5 axes)',
    '',
    '| Métrique | Direction | Mesure | Cible | Verdict |',
    '| :--- | :---: | :---: | :---: | :---: |',
    `| Temps avant 1er feedback utile (\`TTFF\` moyen) | ↓ | \`${s.avgTtffSec}s\` | \`≤ 60s\` | **${verdict(s.avgTtffSec, 60, true)}** |`,
    `| Plus long silence sans retour utilisateur | ↓ | \`${s.maxSilentGapSec}s\` | \`≤ 90s\` | **${verdict(s.maxSilentGapSec, 90, true)}** |`,
    `| Temps compréhension → 1er edit (\`TTFE\` moyen) | ↓ | \`${s.avgTimeToFirstEditSec ?? 'N/A'}s\` | \`≤ 60s\` | **${verdict(s.avgTimeToFirstEditSec, 60, true)}** |`,
    `| Parallélisme démarrage (tools/step, 3 premiers tours) | ↑ | \`${s.avgFirst3Parallelism}\` | \`≥ 2.0\` | **${verdict(s.avgFirst3Parallelism, 2.0, false)}** |`,
    `| Lectures ciblées vs fichiers entiers | ↑ | \`${s.avgReadEfficiencyPct}%\` | \`≥ 60%\` | **${verdict(s.avgReadEfficiencyPct, 60, false)}** |`,
    `| Vitesse récupération après incident (\`MTTR\`) | ↓ | \`${s.mttrSec ?? '0'}s\` (${s.recoveredCount}/${s.failureCount} récup., \`${s.avgRecoverySteps ?? 0}\` tours) | \`≤ 45s\` | **${verdict(s.mttrSec ?? 0, 45, true)}** |`,
    `| Recadrages utilisateur détectés | ↓ | \`${s.redirectCount}\` | \`0\` | **${verdict(s.redirectCount, 0, true)}** |`,
    `| Score levier des prompts utilisateur | ↑ | \`${s.avgPromptLeverageScore}/100\` | \`≥ 70\` | **${verdict(s.avgPromptLeverageScore, 70, false)}** |`,
    `| Taux de cache prompt (efficience tokens) | ↑ | \`${s.tokens.cacheHitPct}%\` (\`${s.tokens.output}\` out / \`${s.totalEdits}\` edits) | \`≥ 80%\` | **${verdict(s.tokens.cacheHitPct, 80, false)}** |`,
    '',
    '## 2. Temps de compréhension & exécution par domaine',
    '',
    '| Domaine | Cycles | TTFF moy. (↓) | 1er Edit moy. (↓) | Temps actif moy. (↓) | Edits | Tools | Incidents (↓) |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    ...domainBreakdown.map(
      (d) =>
        `| **${d.domain}** | ${d.cycles} | \`${d.avgTtffSec}s\` | \`${d.avgTimeToFirstEditSec !== null ? `${d.avgTimeToFirstEditSec}s` : '—'}\` | \`${d.avgActiveSec}s\` | ${d.edits} | ${d.tools} | ${d.failures} |`
    ),
    '',
    '## 3. Chronologie par tour utilisateur (Démarrage, Feedback, Récupération)',
    '',
    '| # | Domaine | TTFF (↓) | 1er Edit (↓) | Actif | Parallel | Reads (ciblés/pleins) | Incidents / MTTR | Prompt Score | Anti-patterns |',
    '| :-: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |',
    ...cycles.map(
      (c) =>
        `| ${c.cycleIndex} | ${c.primaryDomain} | \`${c.ttffSec}s\` | \`${c.timeToFirstEditSec !== null ? `${c.timeToFirstEditSec}s` : '—'}\` | \`${c.activeSec}s\` | ${c.first3Parallelism} | ${c.preEditSlicedReads}/${c.preEditFullReads} | ${c.failures.length} / ${c.mttrSec !== null ? `\`${c.mttrSec}s\`` : '—'} | \`${c.promptEval.score}\`${c.promptEval.isRedirect ? ' ⚠' : ''} | ${c.antiPatterns.length ? c.antiPatterns.join(', ') : '—'} |`
    ),
    '',
    '## 4. Actions concrètes — Côté Agent',
    ...recommendations.agentTips.map((t) => `- ${t}`),
    '',
    '## 5. Actions concrètes — Mieux prompter / requêter (Côté Utilisateur)',
    ...recommendations.userTips.map((t) => `- ${t}`),
    '',
  ];
  if (report.coherence) {
    const co = report.coherence;
    const sign = co.deltaCStruct >= 0 ? '+' : '';
    const wSign = co.deltaWalkCostTouched >= 0 ? '+' : '';
    lines.push(
      '## 6. Cohérence Topologique (Vélocité ↔ ΔC_struct)',
      '',
      '| Métrique | Direction | Mesure | Verdict |',
      '| :--- | :---: | :---: | :---: |',
      `| \`C_struct\` (Avant → Après) | ↑ | \`${co.cBefore ?? '—'} → ${co.cAfter ?? '—'}\` (\`${sign}${co.deltaCStruct}\`) | **${co.verdict}** |`,
      `| \`ΔWalkCost_touched\` (\`${co.touchedCount}\` modules) | ↓ | \`${wSign}${co.deltaWalkCostTouched}\` | **${verdict(co.deltaWalkCostTouched, 0.05, true)}** |`,
      `| Cycles SCC / Fuites DAG | ↓ | \`${co.sccAfter}\` SCC · \`${co.dagAfter}\` DAG | **${co.sccAfter === 0 && co.dagAfter === 0 ? 'Progression (+)' : 'Régression (-)'}** |`,
      `| Croisement Vélocité (\`${co.totalEdits}\` edits) | — | **${co.status}** | **${co.verdict}** |`,
      ''
    );
    if (co.borrowedSpeedAlert) {
      lines.push(
        `> **Alerte** : vitesse empruntée à la décohérence (\`ΔC_struct = ${co.deltaCStruct} < -0.02\`). Vérifier \`task coherence:diff:svg\` avant commit.`,
        ''
      );
    }
  }
  return lines.join('\n');
}
