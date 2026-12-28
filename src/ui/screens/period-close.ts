/**
 * Period Close screen: CPA-selected lock and reopen, with the prior-period
 * exception report run automatically before a period can be locked.
 * Close never runs on a calendar tick.
 */
import type { Books } from '../../core/books.ts';
import { formatMoney } from '../../core/money.ts';
import { buildPeriodCloseReview, type PeriodCloseReview } from '../../workpapers/period-close-review.ts';
import { activeSeatFromSession } from '../api-acl.ts';
import { escapeHtml, renderBadge, renderBanner, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function moneyCell(cents: string): string {
  return escapeHtml(formatMoney(BigInt(cents)));
}

function recordedDateCell(recordedAt: string): string {
  return `<td class="sov-date" title="${escapeHtml(recordedAt)}">${escapeHtml(recordedAt.slice(0, 10))}</td>`;
}

function lockBadge(review: PeriodCloseReview): string {
  if (review.lock.closedThrough === null) return renderBadge('OPEN', 'ok');
  return renderBadge(`LOCKED THROUGH ${review.lock.closedThrough}`, 'warn');
}

function renderPeriodPicker(review: PeriodCloseReview): string {
  const options = review.periods
    .map((period) => {
      const selected = period.throughDate === review.selectedThrough ? ' selected' : '';
      const status = period.status === 'locked' ? 'locked' : 'open';
      return `<option value="${escapeHtml(period.throughDate)}"${selected}>${escapeHtml(period.label)} · ${status}</option>`;
    })
    .join('');
  return [
    '<div class="sov-stack-sm">',
    '<label>Accounting period to review',
    `<select id="sov-period-through" data-testid="period-close-period-select" class="sov-select">${options}</select>`,
    '</label>',
    '<label>Or enter any through-date (YYYY-MM-DD)',
    `<input id="sov-period-through-custom" data-testid="period-close-through-input" class="sov-input" value="${escapeHtml(review.selectedThrough)}"/>`,
    '</label>',
    '<div class="sov-row"><button type="button" class="sov-btn" data-testid="btn-period-review" data-action="period-close-review">Refresh exception report</button></div>',
    '</div>',
  ].join('');
}

function renderLateTable(review: PeriodCloseReview): string {
  const rows = review.exceptions.lateBackdatedEntries.filter((row) => row.effectiveDate <= review.selectedThrough);
  if (rows.length === 0) {
    return '<p class="sov-metric-sub" data-testid="period-close-late-empty">No late backdated entries for this period.</p>';
  }
  const body = rows.map((row) =>
    `<tr data-testid="period-close-late-row"><td class="sov-num">${escapeHtml(String(row.entryId))}</td><td class="sov-date">${escapeHtml(row.effectiveDate)}</td>${recordedDateCell(row.recordedAt)}<td>${escapeHtml(row.actor)}</td><td>${escapeHtml(row.memo)}</td><td class="sov-num">${moneyCell(row.amountCents)}</td></tr>`,
  ).join('');
  return `<div class="sov-table-wrap"><table class="sov-table" data-testid="period-close-late-table"><thead><tr><th>Entry</th><th>Transaction date</th><th>Recorded at</th><th>Actor</th><th>Memo</th><th class="sov-num">Amount</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderForensicList(review: PeriodCloseReview): string {
  if (review.forensicFindings.length === 0) {
    return '<p class="sov-metric-sub" data-testid="period-close-forensic-empty">No unresolved forensic findings.</p>';
  }
  const items = review.forensicFindings
    .map((finding) => `<li data-testid="period-close-forensic-row">${escapeHtml(finding.kind)} · ${escapeHtml(finding.account)} · ${escapeHtml(finding.summary)} · ${escapeHtml(finding.varianceLabel)}</li>`)
    .join('');
  return `<ul class="sov-list" data-testid="period-close-forensic-list">${items}</ul>`;
}

function renderRoundingList(review: PeriodCloseReview): string {
  if (review.rounding.length === 0) {
    return '<p class="sov-metric-sub" data-testid="period-close-rounding-empty">Rounding checks tied, or no unresolved variance.</p>';
  }
  const items = review.rounding
    .map((row) => `<li data-testid="period-close-rounding-row">${escapeHtml(row.tag)} · ${escapeHtml(row.auditNote)}</li>`)
    .join('');
  return `<ul class="sov-list" data-testid="period-close-rounding-list">${items}</ul>`;
}

function renderBlockers(review: PeriodCloseReview): string {
  if (review.blockerCount === 0) {
    return renderBanner({ tone: 'ok', message: 'No close blockers. You can lock this period after entering a reason.' });
  }
  const items = review.blockers.map((text) => `<li>${escapeHtml(text)}</li>`).join('');
  const noun = review.blockerCount === 1 ? 'close blocker needs' : 'close blockers need';
  return [
    renderBanner({ tone: 'danger', message: `${String(review.blockerCount)} ${noun} a CPA look before locking.` }),
    `<ul class="sov-list" data-testid="period-close-blockers">${items}</ul>`,
    '<label class="sov-row sov-mt-sm"><input type="checkbox" id="sov-period-ack" data-testid="period-close-ack"/> <span>I reviewed these exceptions and still want to lock this period.</span></label>',
  ].join('');
}

function renderHistory(review: PeriodCloseReview): string {
  if (review.lock.history.length === 0) {
    return '<p class="sov-metric-sub" data-testid="period-close-history-empty">No lock or reopen events yet.</p>';
  }
  const rows = review.lock.history.map((event) =>
    `<tr data-testid="period-close-history-row"><td>${escapeHtml(event.action)}</td><td class="sov-date">${escapeHtml(event.throughDate)}</td><td>${escapeHtml(event.by)}</td><td>${escapeHtml(event.seatId ?? '—')}</td><td>${escapeHtml(event.reason)}</td><td class="sov-date">${escapeHtml(event.at)}</td></tr>`,
  ).join('');
  return `<div class="sov-table-wrap"><table class="sov-table" data-testid="period-close-history"><thead><tr><th>Action</th><th>Through</th><th>Actor</th><th>Seat</th><th>Reason</th><th>Timestamp</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function firstHumanHandle(books: Books): string {
  return books.actors().find((actor) => actor.kind === 'human')?.handle ?? 'owner';
}

function reviewInput(session: UiWorkspaceSession, throughDate?: string): { taxYear: number; throughDate?: string } {
  const taxYear = session.contextBus.getState().taxYear;
  if (throughDate === undefined || throughDate.trim() === '') return { taxYear };
  return { taxYear, throughDate };
}

function statusLineFor(review: PeriodCloseReview): string {
  if (review.lock.closedThrough === null) {
    return 'Books are open. Pick any period and close it when you are ready. Nothing closes automatically on January 1.';
  }
  return `Books are locked through ${review.lock.closedThrough}. Ordinary entries on or before that date are refused.`;
}

function renderExceptionCard(review: PeriodCloseReview): string {
  const clear = review.blockerCount === 0;
  return renderCard({
    title: 'Prior-period exception report',
    actionsHtml: renderBadge(clear ? 'CLEAR' : `${String(review.blockerCount)} BLOCKERS`, clear ? 'ok' : 'danger'),
    bodyHtml: [
      `<p class="sov-metric-sub">Ran automatically for activity through ${escapeHtml(review.selectedThrough)}. Transaction date is compared with the immutable recorded-at timestamp.</p>`,
      renderBlockers(review),
      '<h3 class="sov-h2">Late backdates across month-end or year-end</h3>',
      renderLateTable(review),
      '<h3 class="sov-h2">Unresolved forensic findings</h3>',
      renderForensicList(review),
      '<h3 class="sov-h2">Rounding exceptions</h3>',
      renderRoundingList(review),
      `<p class="sov-mt-sm"><a class="sov-btn" data-testid="period-close-export-csv" href="/api/period-close/exceptions.csv?through=${encodeURIComponent(review.selectedThrough)}">Download exception CSV</a></p>`,
    ].join(''),
  });
}

function renderLockCard(review: PeriodCloseReview): string {
  return renderCard({
    title: 'Lock this period',
    bodyHtml: [
      '<div class="sov-stack-sm">',
      `<p class="sov-metric-sub">Lock through <strong data-testid="period-close-lock-through">${escapeHtml(review.selectedThrough)}</strong>. A reason memo is required. The actor, seat, and timestamp go on the immutable audit trail.</p>`,
      '<label>Reason memo<textarea id="sov-period-lock-reason" data-testid="period-close-lock-reason" class="sov-input" rows="3" placeholder="Why this period is closed"></textarea></label>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-period-lock" data-action="period-close-lock">Lock period</button>',
      '<div id="sov-period-lock-status" data-testid="period-close-lock-status" class="sov-metric-sub" role="status"></div>',
      '</div>',
    ].join(''),
  });
}

function renderReopenCard(): string {
  return renderCard({
    title: 'Reopen a locked period',
    bodyHtml: [
      '<div class="sov-stack-sm">',
      '<p class="sov-metric-sub">Reopening is explicit. Leave the new through-date blank to open all periods. A reason memo is required.</p>',
      '<label>New closed-through date (blank = fully open)<input id="sov-period-reopen-through" data-testid="period-close-reopen-through" class="sov-input" placeholder="YYYY-MM-DD"/></label>',
      '<label>Reason memo<textarea id="sov-period-reopen-reason" data-testid="period-close-reopen-reason" class="sov-input" rows="3" placeholder="Why this period is reopened"></textarea></label>',
      '<button type="button" class="sov-btn" data-testid="btn-period-reopen" data-action="period-close-reopen">Reopen period</button>',
      '<div id="sov-period-reopen-status" data-testid="period-close-reopen-status" class="sov-metric-sub" role="status"></div>',
      '</div>',
    ].join(''),
  });
}

function renderPeriodCloseBody(session: UiWorkspaceSession, books: Books, review: PeriodCloseReview): string {
  const seat = activeSeatFromSession(session);
  const actor = firstHumanHandle(books);
  const statusLine = statusLineFor(review);
  const lockState = review.lock.closedThrough === null ? 'open' : 'locked';
  return [
    `<div data-testid="period-close-screen" data-lock-state="${lockState}" data-blocker-count="${String(review.blockerCount)}">`,
    '<h1 class="sov-h1">Period Close</h1>',
    `<p class="sov-metric-sub">${escapeHtml(statusLine)}</p>`,
    renderCard({
      title: 'Current lock',
      actionsHtml: lockBadge(review),
      bodyHtml: `<p data-testid="period-close-status">${escapeHtml(statusLine)}</p><p class="sov-metric-sub">Acting as <strong>${escapeHtml(actor)}</strong> · seat <strong>${escapeHtml(seat.seatId)}</strong> (${escapeHtml(seat.displayName)})</p>`,
    }),
    renderCard({ title: 'Choose a period', bodyHtml: renderPeriodPicker(review) }),
    renderExceptionCard(review),
    renderLockCard(review),
    renderReopenCard(),
    renderCard({ title: 'Lock and reopen audit trail', bodyHtml: renderHistory(review) }),
    '</div>',
  ].join('\n');
}

/** Renders the Period Close workspace screen. */
export function renderPeriodCloseScreen(
  session: UiWorkspaceSession,
  books: Books,
  throughDate?: string,
): string {
  try {
    return renderPeriodCloseBody(session, books, buildPeriodCloseReview(books, reviewInput(session, throughDate)));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `<div data-testid="period-close-screen"><h1 class="sov-h1">Period Close</h1>${renderBanner({ tone: 'danger', message })}</div>`;
  }
}
