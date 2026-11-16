import path from 'node:path';
import { ESLint } from 'eslint';

const MAX_COGNITIVE = Number(process.env.MAX_COGNITIVE || 15);

function collectEntries(results) {
  const entries = [];
  for (const res of results) {
    const rel = path.relative(process.cwd(), res.filePath);
    for (const msg of res.messages) {
      if (msg.ruleId !== 'sonarjs/cognitive-complexity') continue;
      const match = /Cognitive Complexity from (\d+) to/i.exec(msg.message);
      entries.push({ file: rel, line: msg.line, score: match ? Number(match[1]) : 1 });
    }
  }
  entries.sort((a, b) => b.score - a.score);
  return entries;
}

function printReport(entries) {
  const total = entries.reduce((acc, e) => acc + e.score, 0);
  const maxScore = entries.length > 0 ? entries[0].score : 0;
  const avg = entries.length > 0 ? (total / entries.length).toFixed(1) : '0.0';
  console.log(
    `Cognitive Complexity Report (${entries.length} functions >0, total=${total}, avg=${avg}, max=${maxScore}, limit=${MAX_COGNITIVE})`
  );
  for (const e of entries.slice(0, 12)) {
    const flag = e.score > MAX_COGNITIVE ? ' [FAIL]' : '';
    console.log(`  ${String(e.score).padStart(3)}  ${e.file}:${e.line}${flag}`);
  }
}

async function main() {
  const eslint = new ESLint({
    overrideConfig: {
      rules: {
        'sonarjs/cognitive-complexity': ['warn', 0],
      },
    },
  });

  const results = await eslint.lintFiles(['src/**/*.js']);
  const entries = collectEntries(results);
  printReport(entries);

  const failures = entries.filter((e) => e.score > MAX_COGNITIVE);
  if (failures.length > 0) {
    console.error(`ERROR: ${failures.length} function(s) exceed cognitive complexity limit (${MAX_COGNITIVE}).`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
