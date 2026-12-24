#!/usr/bin/env node
/** Executable entry point for the `sovereign-accounting` (`sa`) CLI. */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { feedbackMain, realProcess } from '../feedback/feedbackSystem.ts';
import { processTerminalFacts, showStarLinks } from './cliStarLinks.ts';
import { runCheckUpdate } from './check-update.ts';
import { main } from './main.ts';
import { isVersionRequest, packageVersion } from './context.ts';

const args = process.argv.slice(2);

if (isVersionRequest(args)) {
  // Answered before check-update, feedback or the books, so it works offline and without a books file.
  process.stdout.write(packageVersion() + '\n');
  process.exitCode = 0;
} else if (args[0] === 'check-update') {
  // Never opens the books, and is the only command that contacts the network.
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { name: string; version: string };
  process.exitCode = await runCheckUpdate(args.slice(1), pkg, {
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
  }, { command: 'sa' });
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
