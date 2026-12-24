/**
 * Converts Node 24's native LCOV coverage output (coverage/lcov.info) into
 * Istanbul-compatible coverage/coverage-summary.json for per-file coverage checks.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const lcovPath = resolve('coverage/lcov.info');
const outPath = resolve('coverage/coverage-summary.json');
const text = readFileSync(lcovPath, 'utf8');

const summary = {};
let current = null;
let lf = 0; let lh = 0; let fnf = 0; let fnh = 0; let brf = 0; let brh = 0;

function flush() {
  if (current === null) return;
  const pct = (hit, found) => (found === 0 ? 100 : Number(((hit / found) * 100).toFixed(2)));
  summary[current] = {
    lines: { total: lf, covered: lh, skipped: 0, pct: pct(lh, lf) },
    functions: { total: fnf, covered: fnh, skipped: 0, pct: pct(fnh, fnf) },
    branches: { total: brf, covered: brh, skipped: 0, pct: pct(brh, brf) },
    statements: { total: lf, covered: lh, skipped: 0, pct: pct(lh, lf) },
  };
  current = null;
  lf = lh = fnf = fnh = brf = brh = 0;
}

for (const line of text.split(/\r?\n/)) {
  if (line.startsWith('SF:')) {
    flush();
    const raw = line.slice(3).trim();
    current = relative(process.cwd(), raw).replaceAll('\\', '/');
  } else if (line.startsWith('LF:')) lf = Number(line.slice(3));
  else if (line.startsWith('LH:')) lh = Number(line.slice(3));
  else if (line.startsWith('FNF:')) fnf = Number(line.slice(4));
  else if (line.startsWith('FNH:')) fnh = Number(line.slice(4));
  else if (line.startsWith('BRF:')) brf = Number(line.slice(4));
  else if (line.startsWith('BRH:')) brh = Number(line.slice(4));
  else if (line === 'end_of_record') flush();
}
flush();

writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
