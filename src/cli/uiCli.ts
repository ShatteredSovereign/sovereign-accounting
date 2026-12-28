/**
 * CLI entry for `sa ui` (local loopback workspace server).
 */

import { resolve } from 'node:path';
import { startSaUiServer } from '../ui/server.ts';
import { cliLicensePublicKey } from './licenseCli.ts';
import { json, UsageError, type Ctx, type Io } from './context.ts';

const DEFAULT_UI_PORT = 4173;
const MAX_TCP_PORT = 65535;

function parseUiPort(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_UI_PORT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_TCP_PORT) {
    throw new UsageError(`--port must be an integer between 0 and ${String(MAX_TCP_PORT)}`);
  }
  return parsed;
}

function readStringOpt(opts: Ctx['opts'], key: string): string | undefined {
  const val = opts[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function resolveDebugLogPath(opts: Ctx['opts']): string | undefined {
  const flagPath = readStringOpt(opts, 'debug-log');
  if (flagPath !== undefined) return flagPath;
  const envPath = process.env['SOVEREIGN_UI_DEBUG_LOG'];
  return envPath && envPath.trim().length > 0 ? envPath.trim() : undefined;
}

function buildUiServerOptions(opts: Ctx['opts']): Parameters<typeof startSaUiServer>[0] {
  const dataDirOpt = readStringOpt(opts, 'data-dir') ?? process.env['SOVEREIGN_DATA_DIR'];
  const booksOpt = readStringOpt(opts, 'books');
  const debugLogPath = resolveDebugLogPath(opts);
  const publicKeyFile = readStringOpt(opts, 'public-key-file');
  return {
    host: '127.0.0.1',
    port: parseUiPort(readStringOpt(opts, 'port')),
    dir: resolve(readStringOpt(opts, 'dir') ?? process.cwd()),
    ...(dataDirOpt && dataDirOpt.trim().length > 0 ? { dataDir: resolve(dataDirOpt) } : {}),
    ...(booksOpt === undefined ? {} : { booksPath: resolve(booksOpt) }),
    ...(debugLogPath === undefined ? {} : { debugLogPath }),
    licensePublicKey: cliLicensePublicKey(publicKeyFile),
    env: process.env,
    platform: process.platform,
    nodeVersion: process.version,
  };
}

/** `sa ui [--port <n>] [--dir <workspace>] [--data-dir <path>] [--debug-log <file.jsonl>] [--once]`. */
export async function uiNoBooksCommand(
  _args: readonly string[],
  opts: Ctx['opts'],
  io: Io,
): Promise<number> {
  const handle = await startSaUiServer(buildUiServerOptions(opts));

  if (opts.json) {
    io.out(json({ url: handle.url, host: handle.host, port: handle.port, debugLogPath: handle.debugLogPath }));
  } else {
    io.out(`Sovereign Accounting UI listening at ${handle.url} (127.0.0.1 loopback-only)`);
    if (handle.debugLogPath !== null) {
      io.out(`Debug JSONL log enabled: ${handle.debugLogPath}`);
    }
  }
  // Hidden desktop launchers and CI have no TTY. Stay up until SIGINT/SIGTERM unless --once.
  if (opts['once'] === true) {
    await handle.close();
    return 0;
  }

  await new Promise<void>((resolveWait) => {
    const shutdown = (): void => {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      void handle.close().finally(resolveWait);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
  return 0;
}
