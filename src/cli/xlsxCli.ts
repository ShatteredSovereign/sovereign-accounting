/**
 * CLI commands `sa xlsx-export --out FILE` and `sa xlsx-diff <edited.xlsx> [--as <handle>]`.
 */
import { resolve } from 'node:path';
import { diffXlsxEdits, exportBooksXlsx, importXlsxEdits } from '../xlsx/index.ts';
import { readBytesNoSymlink, writeBytesAtomic } from './atomicWriteCli.ts';
import { arg, money, need, opt, print, table, type Ctx } from './context.ts';

/** `sa xlsx-export --out FILE [--as-of DATE]`. */
export function xlsxExportCommand(c: Ctx): number {
  const outPath = resolve(need(c, 'out', '<workbook.xlsx>'));
  const asOf = opt(c, 'as-of');
  const bytes = exportBooksXlsx(c.books, asOf === undefined ? {} : { asOf });
  writeBytesAtomic(outPath, bytes);
  return print(c, { written: outPath, bytes: bytes.byteLength }, () =>
    `Wrote OOXML workbook (${String(bytes.byteLength)} bytes) to ${outPath}`,
  );
}

/** `sa xlsx-diff <edited.xlsx> [--as <handle>]` — diffs edits and, when --as is set, creates proposals. */
export function xlsxDiffCommand(c: Ctx): number {
  const filePath = resolve(arg(c, 0, 'edited.xlsx'));
  const bytes = readBytesNoSymlink(filePath);
  const actor = opt(c, 'as');
  if (actor !== undefined) {
    const res = importXlsxEdits(c.books, bytes, actor);
    return print(c, res, () =>
      `Created ${String(res.createdProposals.length)} proposal(s) from ${String(res.diff.changes.length)} edit(s)`,
    );
  }
  const diff = diffXlsxEdits(c.books, bytes);
  print(c, diff, () =>
    diff.refusedEdits.length > 0
      ? `REFUSED: ${diff.refusedEdits.map((r) => `${r.location}: ${r.reason}`).join('; ')}`
      : table(
          ['row', 'account', 'old amt', 'new amt', 'new memo'],
          diff.changes.map((ch) => [
            ch.rowKey,
            `${ch.oldAccount}->${ch.newAccount}`,
            money(ch.oldAmountCents),
            money(ch.newAmountCents),
            ch.newMemo,
          ]),
          [2, 3],
        ),
  );
  return diff.refusedEdits.length > 0 ? 1 : 0;
}
