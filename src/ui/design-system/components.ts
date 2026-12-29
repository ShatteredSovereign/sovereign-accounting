/**
 * Strict-escaped HTML data and feedback primitives for the Sovereign public UI kit.
 */
import { escapeHtml, sanitizeHref } from './escape.ts';

/** Semantic visual tone for badges and banners. */
export type SemanticTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'accent';

/** Renders a pill badge with strict HTML escaping. */
export function renderBadge(label: string, tone: SemanticTone = 'neutral'): string {
  return `<span class="sov-badge sov-badge-${tone}">${escapeHtml(label)}</span>`;
}

/** Renders a titled card container. `bodyHtml` must already be escaped/rendered HTML. */
export function renderCard(input: {
  readonly title: string;
  readonly actionsHtml?: string;
  readonly bodyHtml: string;
  readonly id?: string;
}): string {
  const idAttr = input.id === undefined ? '' : ` id="${escapeHtml(input.id)}"`;
  const actions = input.actionsHtml === undefined ? '' : `<div class="sov-card-actions">${input.actionsHtml}</div>`;
  return `<section class="sov-card"${idAttr}><div class="sov-card-head"><h2 class="sov-card-title">${escapeHtml(input.title)}</h2>${actions}</div>${input.bodyHtml}</section>`;
}

/** Renders a KPI metric tile with tabular numerals. */
export function renderMetricTile(input: {
  readonly label: string;
  readonly value: string;
  readonly subtitle?: string;
  readonly tone?: SemanticTone;
}): string {
  // Tone styles the tile; repeating the internal tone name adds no information for the user.
  const badge = '';
  const sub = input.subtitle === undefined ? '' : `<div class="sov-metric-sub">${escapeHtml(input.subtitle)}</div>`;
  return `<div class="sov-metric"><div class="sov-metric-label">${escapeHtml(input.label)}${badge}</div><div class="sov-metric-value">${escapeHtml(input.value)}</div>${sub}</div>`;
}

/** Column descriptor for renderDataTable. */
export interface DataTableColumn {
  readonly label: string;
  readonly numeric?: boolean;
}

/** One cell in renderDataTable (plain text escaped automatically, or optional safe href). */
export interface DataTableCell {
  readonly text: string;
  readonly href?: string;
  readonly numeric?: boolean;
  readonly tone?: SemanticTone;
}

function renderCellContent(cell: DataTableCell): string {
  if (cell.tone !== undefined) return renderBadge(cell.text, cell.tone);
  if (cell.href !== undefined) {
    return `<a href="${sanitizeHref(cell.href)}">${escapeHtml(cell.text)}</a>`;
  }
  return escapeHtml(cell.text);
}

/** Renders a sticky-header data table with right-aligned tabular numeric columns. */
export function renderDataTable(input: {
  readonly columns: readonly DataTableColumn[];
  readonly rows: readonly (readonly DataTableCell[])[];
  readonly emptyMessage?: string;
}): string {
  if (input.rows.length === 0) {
    return renderEmptyState({ title: input.emptyMessage ?? 'No records yet' });
  }
  const head = input.columns
    .map((c) => `<th${c.numeric === true ? ' class="sov-num"' : ''}>${escapeHtml(c.label)}</th>`)
    .join('');
  const body = input.rows
    .map((row) => {
      const tds = row
        .map((cell, idx) => {
          const isNum = cell.numeric ?? input.columns[idx]?.numeric ?? false;
          return `<td${isNum ? ' class="sov-num"' : ''}>${renderCellContent(cell)}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');
  return `<div class="sov-table-wrap"><table class="sov-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Renders an inline status/alert banner. */
export function renderBanner(input: {
  readonly tone: 'ok' | 'warn' | 'danger' | 'info';
  readonly message: string;
  readonly actionHtml?: string;
}): string {
  const act = input.actionHtml ?? '';
  return `<div class="sov-banner sov-banner-${input.tone}" role="status"><span>${escapeHtml(input.message)}</span>${act}</div>`;
}

/** Renders a friendly empty-state callout for non-technical users. */
export function renderEmptyState(input: {
  readonly title: string;
  readonly description?: string;
  readonly actionHtml?: string;
}): string {
  const desc = input.description === undefined ? '' : `<p>${escapeHtml(input.description)}</p>`;
  const act = input.actionHtml ?? '';
  return `<div class="sov-empty"><h3>${escapeHtml(input.title)}</h3>${desc}${act}</div>`;
}

/** Renders one engagement/close checklist item row. */
export function renderChecklistItem(input: {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly statusLabel: string;
  readonly tone?: SemanticTone;
  readonly controlsHtml?: string;
}): string {
  return [
    `<div class="sov-checklist-row" data-item-id="${escapeHtml(input.id)}">`,
    `<div><strong>${escapeHtml(input.title)}</strong> ${renderBadge(input.statusLabel, input.tone ?? 'neutral')}<div class="sov-metric-sub">${escapeHtml(input.detail)}</div></div>`,
    `<div>${input.controlsHtml ?? ''}</div>`,
    '</div>',
  ].join('');
}

/** Renders a guided wizard step container for non-technical onboarding. */
export function renderWizardStep(input: {
  readonly stepNumber: number;
  readonly totalSteps: number;
  readonly title: string;
  readonly description: string;
  readonly bodyHtml: string;
}): string {
  const stepBadge = renderBadge(`Step ${String(input.stepNumber)} of ${String(input.totalSteps)}`, 'accent');
  return [
    '<div class="sov-wizard-step">',
    `<div>${stepBadge}</div>`,
    `<h3>${escapeHtml(input.title)}</h3>`,
    `<p class="sov-metric-sub">${escapeHtml(input.description)}</p>`,
    input.bodyHtml,
    '</div>',
  ].join('');
}
