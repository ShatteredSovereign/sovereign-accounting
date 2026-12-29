/**
 * Pure HTML section renderers for the P2 read-only local viewer (ADR 0010).
 * Every account, entry, proposal, and source citation renders as a relative hash link.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Books, Proposal, SourceDoc } from '../core/books.ts';
import {
  buildBalanceSheet,
  buildIncomeStatement,
  buildSixColumnTrialBalance,
  type AdjustmentLine,
} from '../core/financial-statements.ts';
import { formatMoney } from '../core/money.ts';
import { buildReviewQueue } from '../mcp/server.ts';
import { escapeHtml, hashLink, htmlTable, safeAnchorToken } from './html.ts';

const MAX_SOURCE_PREVIEW_BYTES = 256 * 1024;
const MAX_SOURCE_PREVIEW_LINES = 500;

function moneyCell(cents: bigint): string {
  return `<span class="num">${escapeHtml(formatMoney(cents, { grouping: true }))}</span>`;
}

function acctLink(account: string): string {
  return hashLink(`acct-${safeAnchorToken(account)}`, `A-${account}`);
}

function citeLink(source: string, line: number | null): string {
  const base = `src-${safeAnchorToken(source)}`;
  if (line !== null) return hashLink(`${base}-l${String(line)}`, `${source}#l${String(line)}`);
  return hashLink(base, source);
}

/** Renders the Dashboard overview section. */
export function renderDashboardSection(books: Books): string {
  const s = books.status();
  const rows = [
    ['Business', escapeHtml(s.name)],
    ['Accounts', escapeHtml(String(s.accounts))],
    ['Posted Entries', escapeHtml(String(s.entries))],
    ['Open Proposals', escapeHtml(String(s.openProposals))],
    ['Source Documents', escapeHtml(String(s.sources))],
    ['Latest journal entry', `<code>#${escapeHtml(String(s.head.seq))} ${escapeHtml(s.head.hash.slice(0, 16))}</code>`],
  ];
  return `<section id="dashboard"><h2>Dashboard</h2>${htmlTable(['Metric', 'Value'], rows)}</section>`;
}

function collectAjeLines(books: Books): readonly AdjustmentLine[] {
  const out: AdjustmentLine[] = [];
  for (const p of books.proposals('posted')) {
    if (p.entry.kind !== 'adjusting') continue;
    for (const l of p.entry.lines) {
      out.push({ account: l.account, layer: 'aje', amountCents: BigInt(l.amountCents) });
    }
  }
  return out;
}

/** Renders the Trial Balance & 6-Column CPA Trial Balance section. */
export function renderTrialBalanceSection(books: Books, asOf?: string): string {
  const tb = books.trialBalance(asOf === undefined ? {} : { asOf });
  const six = buildSixColumnTrialBalance(tb, collectAjeLines(books));
  const badge = tb.balanced
    ? '<span class="badge ok">Balanced</span>'
    : '<span class="badge high">Unbalanced</span>';
  const seen = new Set(six.rows.map((r) => r.account));
  const extraAnchors = books
    .accounts()
    .filter((a) => !seen.has(a.number))
    .map((a) => `<span id="acct-${escapeHtml(safeAnchorToken(a.number))}"></span>`)
    .join('');
  const rows = six.rows.map((r) => [
    `<span id="acct-${escapeHtml(safeAnchorToken(r.account))}">${acctLink(r.account)}</span>`,
    escapeHtml(r.name),
    escapeHtml(r.class),
    moneyCell(r.unadjustedCents),
    moneyCell(r.ajeCents),
    moneyCell(r.adjustedCents),
    moneyCell(r.taxCents),
  ]);
  return `<section id="tb"><h2>Trial Balance (6-Column CPA) ${badge}</h2>${extraAnchors}${htmlTable(
    ['Account', 'Name', 'Class', 'Unadjusted', 'AJE', 'Adjusted', 'Tax'],
    rows,
  )}</section>`;
}

/** Renders Income Statement and Balance Sheet with accounting-equation tie-out. */
export function renderStatementsSection(books: Books, asOf?: string): string {
  const tb = books.trialBalance(asOf === undefined ? {} : { asOf });
  const inc = buildIncomeStatement(tb);
  const bs = buildBalanceSheet(tb);
  const incRows = [
    ...inc.revenue.map((l) => [acctLink(l.account), escapeHtml(l.name), 'Revenue', moneyCell(l.amountCents)]),
    ...inc.expenses.map((l) => [acctLink(l.account), escapeHtml(l.name), 'Expense', moneyCell(l.amountCents)]),
    ['', '<strong>Net Income</strong>', '', moneyCell(inc.netIncomeCents)],
  ];
  const bsRows = [
    ...bs.assets.map((l) => [acctLink(l.account), escapeHtml(l.name), 'Asset', moneyCell(l.amountCents)]),
    ...bs.liabilities.map((l) => [acctLink(l.account), escapeHtml(l.name), 'Liability', moneyCell(l.amountCents)]),
    ...bs.equity.map((l) => [acctLink(l.account), escapeHtml(l.name), 'Equity', moneyCell(l.amountCents)]),
    ['', '<strong>Total Assets</strong>', '', moneyCell(bs.totalAssetsCents)],
    ['', '<strong>Total Liabilities + Equity</strong>', '', moneyCell(bs.totalLiabilitiesAndEquityCents)],
  ];
  const tieBadge = bs.balanced
    ? '<span class="badge ok">A = L + E Tied</span>'
    : '<span class="badge high">Out of Balance</span>';
  return [
    '<section id="statements">',
    `<h2>Financial Statements ${tieBadge}</h2>`,
    '<h3>Income Statement</h3>',
    htmlTable(['Account', 'Name', 'Section', 'Amount'], incRows),
    '<h3>Balance Sheet</h3>',
    htmlTable(['Account', 'Name', 'Section', 'Amount'], bsRows),
    '</section>',
  ].join('\n');
}

function renderProposalRow(p: Proposal): readonly string[] {
  const refId = p.postedAs === null ? `prop-${String(p.id)}` : `je-${String(p.postedAs)}`;
  const refLabel = p.postedAs === null ? `P-${String(p.id)}` : `E-${String(p.postedAs)}`;
  const linesHtml = p.entry.lines
    .map((l) => `${acctLink(l.account)} ${moneyCell(BigInt(l.amountCents))}`)
    .join('<br>');
  const citesHtml = p.entry.cites.map((c) => citeLink(c.source, c.line)).join(', ');
  const anchor = p.postedAs === null
    ? `<span id="${escapeHtml(refId)}">${hashLink(refId, refLabel)}</span>`
    : `<span id="${escapeHtml(refId)}"><span id="prop-${String(p.id)}">${hashLink(refId, refLabel)}</span></span>`;
  return [anchor, escapeHtml(p.entry.date), escapeHtml(p.entry.kind), escapeHtml(p.entry.memo), linesHtml, citesHtml];
}

/** Renders the General Ledger & Proposals section with E-/P-/A-/S- cross-links. */
export function renderGeneralLedgerSection(books: Books): string {
  const all = books.proposals('all');
  const rows = all.map(renderProposalRow);
  return `<section id="gl"><h2>General Ledger &amp; Proposals</h2>${htmlTable(
    ['Ref', 'Date', 'Kind', 'Memo', 'Lines', 'Citations'],
    rows,
  )}</section>`;
}

/** Renders the risk-triaged Review Queue section linking to open proposals. */
export function renderReviewQueueSection(books: Books): string {
  const items = buildReviewQueue(books);
  const rows = items.map((it) => [
    hashLink(`prop-${String(it.proposalId)}`, `P-${String(it.proposalId)}`),
    escapeHtml(it.date),
    `<span class="badge ${it.riskLevel === 'high' ? 'high' : 'warn'}">${escapeHtml(it.riskLevel)}</span>`,
    moneyCell(it.maxAbsLineCents),
    escapeHtml(it.reasons.join(', ') || 'routine'),
    escapeHtml(it.memo),
  ]);
  return `<section id="review-queue"><h2>Review Queue</h2>${htmlTable(
    ['Proposal', 'Date', 'Risk', 'Max Line', 'Flags', 'Memo'],
    rows,
  )}</section>`;
}

function recordCitedLine(map: Map<string, Set<number>>, source: string, line: number | null): void {
  if (line === null) return;
  const set = map.get(source) ?? new Set<number>();
  set.add(line);
  map.set(source, set);
}

function collectCitedLines(books: Books): ReadonlyMap<string, ReadonlySet<number>> {
  const map = new Map<string, Set<number>>();
  for (const p of books.proposals('all')) {
    for (const c of p.entry.cites) recordCitedLine(map, c.source, c.line);
  }
  return map;
}

function readSourceLinesSafe(booksDir: string, doc: SourceDoc): readonly string[] | null {
  if (!doc.mediaType.startsWith('text/') && doc.mediaType !== 'application/json') return null;
  const fullPath = join(booksDir, doc.storedPath);
  try {
    const st = lstatSync(fullPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_SOURCE_PREVIEW_BYTES) return null;
    return readFileSync(fullPath, 'utf8').split(/\r?\n/).slice(0, MAX_SOURCE_PREVIEW_LINES);
  } catch {
    // intentional-fallback: unreadable source preview degrades to metadata card without crashing viewer
    return null;
  }
}

function renderOneSource(booksDir: string, doc: SourceDoc, cited: ReadonlySet<number>): string {
  const baseId = `src-${safeAnchorToken(doc.displayNo)}`;
  const lines = readSourceLinesSafe(booksDir, doc);
  const head = `<div class="src-head">${escapeHtml(doc.displayNo)} · ${escapeHtml(doc.originalName)} · ${escapeHtml(doc.mediaType)} · sha256 ${escapeHtml(doc.sha256.slice(0, 16))}</div>`;
  if (lines === null) {
    const citedMarkers = [...cited]
      .map((n) => `<div id="${escapeHtml(baseId)}-l${String(n)}" class="src-line cited">Line ${String(n)} (cited)</div>`)
      .join('');
    return `<div id="${escapeHtml(baseId)}" class="src-doc">${head}<div class="src-line muted">Binary or oversized file (${String(doc.bytes)} bytes)</div>${citedMarkers}</div>`;
  }
  const body = lines
    .map((text, idx) => {
      const lineNo = idx + 1;
      const cls = cited.has(lineNo) ? 'src-line cited' : 'src-line';
      return `<div id="${escapeHtml(baseId)}-l${String(lineNo)}" class="${cls}">${String(lineNo).padStart(4, ' ')} | ${escapeHtml(text)}</div>`;
    })
    .join('');
  return `<div id="${escapeHtml(baseId)}" class="src-doc">${head}${body}</div>`;
}

/** Renders the Source Document Viewer section with line-level citation highlights. */
export function renderSourcesSection(books: Books): string {
  const citedMap = collectCitedLines(books);
  const docs = books.sources();
  const body = docs.length === 0
    ? '<p class="muted">No source documents attached.</p>'
    : docs.map((d) => renderOneSource(books.dir, d, citedMap.get(d.displayNo) ?? new Set())).join('\n');
  return `<section id="sources"><h2>Source Documents</h2>${body}</section>`;
}
