/**
 * `sa tax-handoff` — write canonical sovereign.tax-handoff.v1 JSON for Tax Prep and Workpapers.
 */
import { exportBooksTaxHandoff } from '../export/books-handoff.ts';
import { writeTextAtomic } from './atomicWriteCli.ts';
import { json, need, opt, UsageError, type Ctx } from './context.ts';

function parseTaxYear(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[0-9]{4}$/.test(raw)) throw new UsageError('--tax-year must be a four-digit year');
  return Number(raw);
}

function handoffOptions(c: Ctx): { taxYear?: number; entityProfilePath?: string } {
  const taxYear = parseTaxYear(opt(c, 'tax-year'));
  const entityProfilePath = opt(c, 'entity-profile');
  return {
    ...(taxYear === undefined ? {} : { taxYear }),
    ...(entityProfilePath === undefined ? {} : { entityProfilePath }),
  };
}

function taxYearEnd(c: Ctx): string | undefined {
  const taxYear = parseTaxYear(opt(c, 'tax-year'));
  return taxYear === undefined ? undefined : `${String(taxYear)}-12-31`;
}

function maybeLockAfterHandoff(c: Ctx): void {
  const yearEnd = taxYearEnd(c);
  if (yearEnd === undefined) return;
  const closed = c.books.periodLock().closedThrough;
  if (closed !== null && closed >= yearEnd) return;
  if (c.opts.lock === true) {
    c.books.closePeriod({ throughDate: yearEnd, reason: opt(c, 'reason') ?? `tax-handoff lock through ${yearEnd}` }, need(c, 'as', '<human handle>'));
    return;
  }
  c.io.err(`Period is not locked through ${yearEnd}. After CPA/tax filing, run: sa close-year --through ${yearEnd} --as <human> --reason "..." or sa lock --through ${yearEnd} --as <human> --reason "..."`);
}

/** Handles `sa tax-handoff [--tax-year YYYY] [--out FILE] [--entity-profile PATH] [--json]`. */
export function taxHandoffCommand(c: Ctx): number {
  const result = exportBooksTaxHandoff(c.books, handoffOptions(c));
  const outPath = opt(c, 'out');
  if (outPath !== undefined) writeTextAtomic(outPath, result.content);
  if (c.opts.json) {
    c.io.out(json({ schemaVersion: 'sovereign.tax-handoff.v1', recordCount: result.recordCount, ...(outPath === undefined ? { content: result.content } : { outPath }) }));
    maybeLockAfterHandoff(c);
    return 0;
  }
  if (outPath !== undefined) {
    c.io.out(`Wrote sovereign.tax-handoff.v1 (${String(result.recordCount)} accounts) to ${outPath}`);
    maybeLockAfterHandoff(c);
    return 0;
  }
  c.io.out(result.content.replace(/\n$/, ''));
  maybeLockAfterHandoff(c);
  return 0;
}
