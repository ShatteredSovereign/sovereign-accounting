/**
 * CLI command `sa view [--port N] [--as-of DATE] [--out FILE]`.
 * Writes a static offline HTML file when --out is given, or starts a 127.0.0.1 read-only server.
 */
import { resolve } from 'node:path';
import { buildStaticViewerHtml, startLoopbackViewer, type ViewerServerHandle } from '../viewer/index.ts';
import { writeTextAtomic } from './atomicWriteCli.ts';
import { opt, print, UsageError, type Ctx } from './context.ts';

function parsePort(raw: string | undefined): number {
  if (raw === undefined) return 0;
  if (!/^[0-9]{1,5}$/.test(raw)) throw new UsageError('--port must be an integer between 0 and 65535');
  return Number(raw);
}

function waitForStop(handle: ViewerServerHandle, stopSignal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolveStop) => {
    const stop = (): void => {
      void handle.close().finally(resolveStop);
    };
    if (stopSignal === undefined) {
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      return;
    }
    if (stopSignal.aborted) stop();
    else stopSignal.addEventListener('abort', stop, { once: true });
  });
}

/** `sa view [--port N] [--as-of DATE] [--out FILE]`. */
export async function viewCommand(c: Ctx, stopSignal?: AbortSignal): Promise<number> {
  const asOf = opt(c, 'as-of');
  const outPath = opt(c, 'out');
  if (outPath !== undefined) {
    const html = buildStaticViewerHtml(c.books, asOf === undefined ? {} : { asOf });
    const abs = resolve(outPath);
    writeTextAtomic(abs, html);
    return print(c, { written: abs, bytes: Buffer.byteLength(html, 'utf8') }, () =>
      `Wrote offline HTML viewer to ${abs}`,
    );
  }
  const port = parsePort(opt(c, 'port'));
  const handle = await startLoopbackViewer(c.books, { port, ...(asOf === undefined ? {} : { asOf }) });
  c.io.out(`Read-only viewer listening on ${handle.url}`);
  await waitForStop(handle, stopSignal);
  return 0;
}
