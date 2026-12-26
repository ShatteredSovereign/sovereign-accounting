/**
 * Indexed, print-ready HTML engagement binder builder with cover sheet,
 * Table of Contents, period headers, Ed25519 sign-off stamps, and @media print page breaks.
 */
import { formatCentsDecimal } from '../export/sanitize.ts';
import type { BinderReportBundle, BinderSignOffStamp } from './types.ts';

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtMoney(cents: bigint): string {
  return `$${formatCentsDecimal(cents)}`;
}

function renderSignOffTable(stamps: readonly BinderSignOffStamp[]): string {
  if (stamps.length === 0) {
    return '<p class="muted">No Ed25519 preparer/reviewer sign-off ledger attached for this binder.</p>';
  }
  const rows = stamps
    .map((s) => {
      const status = s.signed ? '<span class="stamp ok">VERIFIED</span>' : '<span class="stamp pending">PENDING</span>';
      return `<tr><td>${esc(s.milestone)}</td><td>${status}</td><td>${esc(s.signerName || '—')}</td><td>${esc(s.signedAt || '—')}</td><td><code>${esc(s.keyId || '—')}</code></td></tr>`;
    })
    .join('');
  return `<table><thead><tr><th>Milestone</th><th>Status</th><th>Signer</th><th>Signed At</th><th>Key ID</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderTrialBalanceSection(bundle: BinderReportBundle): string {
  const rows = bundle.tb.rows
    .map(
      (r) =>
        `<tr><td>${esc(r.account)}</td><td>${esc(r.name)}</td><td>${esc(r.class)}</td><td class="num">${fmtMoney(r.debitCents)}</td><td class="num">${fmtMoney(r.creditCents)}</td></tr>`,
    )
    .join('');
  return `<section id="sec-tb" class="page-break"><h2>1. Trial Balance — ${esc(bundle.periodLabel)}</h2><table><thead><tr><th>Account</th><th>Name</th><th>Class</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead><tbody>${rows}<tr class="total"><td colspan="3">TOTAL</td><td class="num">${fmtMoney(bundle.tb.totalDebitCents)}</td><td class="num">${fmtMoney(bundle.tb.totalCreditCents)}</td></tr></tbody></table></section>`;
}

function renderBalanceSheetSection(bundle: BinderReportBundle): string {
  const lines = [
    ...bundle.bs.assets.map((l) => `<tr><td>Assets</td><td>${esc(l.account)} ${esc(l.name)}</td><td class="num">${fmtMoney(l.amountCents)}</td></tr>`),
    `<tr class="total"><td colspan="2">Total Assets</td><td class="num">${fmtMoney(bundle.bs.totalAssetsCents)}</td></tr>`,
    ...bundle.bs.liabilities.map((l) => `<tr><td>Liabilities</td><td>${esc(l.account)} ${esc(l.name)}</td><td class="num">${fmtMoney(l.amountCents)}</td></tr>`),
    ...bundle.bs.equity.map((l) => `<tr><td>Equity</td><td>${esc(l.account)} ${esc(l.name)}</td><td class="num">${fmtMoney(l.amountCents)}</td></tr>`),
    `<tr><td>Equity</td><td>Current Net Income</td><td class="num">${fmtMoney(bundle.bs.currentNetIncomeCents)}</td></tr>`,
    `<tr class="total"><td colspan="2">Total Liabilities &amp; Equity</td><td class="num">${fmtMoney(bundle.bs.totalLiabilitiesAndEquityCents)}</td></tr>`,
  ].join('');
  return `<section id="sec-bs" class="page-break"><h2>2. Balance Sheet — ${esc(bundle.periodLabel)}</h2><table><thead><tr><th>Section</th><th>Account</th><th class="num">Balance</th></tr></thead><tbody>${lines}</tbody></table></section>`;
}

function renderIncomeStatementSection(bundle: BinderReportBundle): string {
  const lines = [
    ...bundle.pnl.revenue.map((l) => `<tr><td>Revenue</td><td>${esc(l.account)} ${esc(l.name)}</td><td class="num">${fmtMoney(l.amountCents)}</td></tr>`),
    `<tr class="total"><td colspan="2">Total Revenue</td><td class="num">${fmtMoney(bundle.pnl.totalRevenueCents)}</td></tr>`,
    ...bundle.pnl.expenses.map((l) => `<tr><td>Expenses</td><td>${esc(l.account)} ${esc(l.name)}</td><td class="num">${fmtMoney(l.amountCents)}</td></tr>`),
    `<tr class="total"><td colspan="2">Total Expenses</td><td class="num">${fmtMoney(bundle.pnl.totalExpenseCents)}</td></tr>`,
    `<tr class="total"><td colspan="2">Net Income</td><td class="num">${fmtMoney(bundle.pnl.netIncomeCents)}</td></tr>`,
  ].join('');
  return `<section id="sec-is" class="page-break"><h2>3. Income Statement (P&amp;L) — ${esc(bundle.periodLabel)}</h2><table><thead><tr><th>Section</th><th>Account</th><th class="num">Amount</th></tr></thead><tbody>${lines}</tbody></table></section>`;
}

function renderGlLineRow(acctLabel: string, line: BinderReportBundle['gl'][number]['lines'][number]): string {
  const debit = line.amountCents > 0n ? fmtMoney(line.amountCents) : '';
  const credit = line.amountCents < 0n ? fmtMoney(-line.amountCents) : '';
  return `<tr><td>${acctLabel}</td><td>${esc(line.date)}</td><td>#${line.entry}</td><td>${esc(line.memo)}</td><td class="num">${debit}</td><td class="num">${credit}</td><td class="num">${fmtMoney(line.balanceCents)}</td></tr>`;
}

function renderGeneralLedgerSection(bundle: BinderReportBundle): string {
  const rows = bundle.gl.flatMap((acct) => {
    const label = `${esc(acct.account)} ${esc(acct.name)}`;
    return acct.lines.map((line) => renderGlLineRow(label, line));
  });
  const body = rows.length > 0 ? rows.join('') : '<tr><td colspan="7" class="muted">No posted entries in period.</td></tr>';
  return `<section id="sec-gl" class="page-break"><h2>4. General Ledger Detail — ${esc(bundle.periodLabel)}</h2><table><thead><tr><th>Account</th><th>Date</th><th>Entry</th><th>Memo</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead><tbody>${body}</tbody></table></section>`;
}

const BINDER_CSS = [
  'body{font-family:system-ui,-apple-system,sans-serif;color:#111;margin:24px;line-height:1.45;}',
  'h1,h2{margin:0 0 8px 0;} .cover{border:2px solid #1e293b;padding:24px;border-radius:6px;margin-bottom:24px;}',
  'table{width:100%;border-collapse:collapse;margin:12px 0 24px 0;font-size:13px;}',
  'th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;} th{background:#f1f5f9;}',
  '.num{text-align:right;font-variant-numeric:tabular-nums;} .total td{font-weight:700;background:#f8fafc;}',
  '.stamp{display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;}',
  '.stamp.ok{background:#dcfce7;color:#166534;} .stamp.pending{background:#fef3c7;color:#92400e;}',
  '.muted{color:#64748b;} .toc a{color:#0f172a;text-decoration:none;} .toc li{margin:4px 0;}',
  '@media print{body{margin:0;} .page-break{page-break-before:always;break-before:page;}}',
].join('');

/** Builds the complete print-ready indexed HTML engagement binder. */
export function buildBinderHtml(bundle: BinderReportBundle): string {
  const tieOutBadge = bundle.tb.balanced
    ? '<span class="stamp ok">TRIAL BALANCE TIED OUT</span>'
    : '<span class="stamp pending">OUT OF BALANCE</span>';
  return [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="utf-8"/>',
    `<title>Engagement Binder — ${esc(bundle.clientName)} (${esc(bundle.periodLabel)})</title>`,
    `<style>${BINDER_CSS}</style></head><body>`,
    '<div class="cover">',
    `<h1>Engagement Workpaper Binder</h1>`,
    `<p><strong>Client:</strong> ${esc(bundle.clientName)} (${esc(bundle.clientId)}) &nbsp;|&nbsp; <strong>Period:</strong> ${esc(bundle.periodLabel)}</p>`,
    `<p><strong>Preset:</strong> ${esc(bundle.presetLabel)} &nbsp;|&nbsp; <strong>Basis:</strong> ${esc(bundle.basis)} &nbsp;|&nbsp; <strong>Generated:</strong> ${esc(bundle.exportedAt)}</p>`,
    `<p>${tieOutBadge} &nbsp; Net Income: <strong>${fmtMoney(bundle.pnl.netIncomeCents)}</strong></p>`,
    '</div>',
    '<nav class="toc"><h2>Table of Contents</h2><ol>',
    '<li><a href="#sec-tb">Trial Balance</a></li>',
    '<li><a href="#sec-bs">Balance Sheet</a></li>',
    '<li><a href="#sec-is">Income Statement (P&amp;L)</a></li>',
    '<li><a href="#sec-gl">General Ledger Detail</a></li>',
    '<li><a href="#sec-signoffs">Ed25519 Preparer &amp; Reviewer Sign-Off Stamps</a></li>',
    '</ol></nav>',
    renderTrialBalanceSection(bundle),
    renderBalanceSheetSection(bundle),
    renderIncomeStatementSection(bundle),
    renderGeneralLedgerSection(bundle),
    `<section id="sec-signoffs" class="page-break"><h2>5. Ed25519 Sign-Off Stamps</h2>${renderSignOffTable(bundle.signOffStamps)}</section>`,
    '</body></html>',
  ].join('\n');
}
