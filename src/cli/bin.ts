#!/usr/bin/env node
/** Executable entry point for the `sovereign-accounting` (`sa`) CLI. */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { feedbackMain, realProcess } from '../feedback/feedbackSystem.ts';
import { processTerminalFacts, showStarLinks } from './cliStarLinks.ts';
import { runUpdateCli } from './update-command.ts';
import { buildAgeHintLine, TOOL_RELEASE_DATE } from './update-notice.ts';
import { main } from './main.ts';
import { installBrokenPipeHandler, isVersionRequest, packageVersion } from './context.ts';
import { trySupportOrBillingCommand } from './support-info-cli.ts';

installBrokenPipeHandler();

const args = process.argv.slice(2);

if (isVersionRequest(args)) {
  // Answered before check-update, feedback or the books, so it works offline and without a books file.
  process.stdout.write(packageVersion() + '\n');
  process.exitCode = 0;
} else if (args[0] === 'check-update' || args[0] === 'update') {
  // Never opens the books, and is the only command that contacts the network.
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { name: string; version: string };
  process.exitCode = await runUpdateCli(
    args[0],
    args.slice(1),
    {
      out: (t) => process.stdout.write(t),
      err: (t) => process.stderr.write(t),
    },
    {
      pkg,
      command: 'sa',
      ...(process.argv[1] !== undefined ? { scriptPath: process.argv[1] } : {}),
      env: process.env,
    },
  );
} else if (trySupportOrBillingCommand(args, { appSlug: 'accounting', taxPackVersion: 'n/a' }) !== null) {
  // Support Info & License/Billing never open the books and never contact the network.
  const out = trySupportOrBillingCommand(args, { appSlug: 'accounting', taxPackVersion: 'n/a' }) ?? '';
  process.stdout.write(`${out}\n`);
  process.exitCode = 0;
} else if (args[0] === 'feedback') {
  // Feedback never opens the books: it only drafts text from what the user types or attaches.
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { name: string; version: string };
  process.exitCode = await feedbackMain(args.slice(1), { pkg, command: 'sa' }, realProcess());
} else {
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  process.exitCode = await main(args, {
    out: (t) => process.stdout.write(t + '\n'),
    err: (t) => process.stderr.write(t + '\n'),
    interactive,
    // Links only for a person at a terminal, never in CI or when output is piped or --json is given (cliStarLinks.ts).
    starLinks: showStarLinks(processTerminalFacts(args)),
    prompt: async (q) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(q);
      } finally {
        rl.close();
      }
    },
  });
}

// Offline build-age hint: stderr only, interactive terminals only, zero network calls.
const ageHint = buildAgeHintLine({
  toolName: 'sovereign-accounting',
  version: packageVersion(),
  releaseDate: TOOL_RELEASE_DATE,
  now: new Date(),
  isStderrTty: process.stderr.isTTY,
  argv: args,
  env: process.env,
});
if (ageHint !== null) process.stderr.write(ageHint + '\n');
