/**
 * First-run "Welcome — Here's What Sovereign Can Do" checklist.
 * Plain-English steps, auto-checked from real workspace progress, dismissible and reopenable.
 */
import { join } from 'node:path';
import { Books } from '../core/books.ts';
import { readIngestedIndex } from '../ingestion/index.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { escapeHtml, renderBadge, renderCard } from './design-system/index.ts';

/** Persisted guide flags for one local workspace. */
export interface FeatureGuideState {
  readonly schemaVersion: '1.0.0';
  dismissed: boolean;
  askedAssistant: boolean;
  visitedReconcile: boolean;
  visitedReports: boolean;
  visitedModules: boolean;
}

/** One checklist row shown on Home. */
export interface FeatureGuideStep {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly href: string;
  readonly actionLabel: string;
  readonly done: boolean;
  readonly openAssistant?: boolean;
}

const ROUTE_FLAGS: Readonly<Record<string, FeatureGuideFlag>> = {
  reconcile: 'visitedReconcile',
  reports: 'visitedReports',
  modules: 'visitedModules',
};

function guidePath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'feature-guide.json');
}

function defaultState(): FeatureGuideState {
  return {
    schemaVersion: '1.0.0',
    dismissed: false,
    askedAssistant: false,
    visitedReconcile: false,
    visitedReports: false,
    visitedModules: false,
  };
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Loads persisted guide state, defaulting to a fresh undismissed checklist. */
export function loadFeatureGuideState(dataDir: string): FeatureGuideState {
  const raw = readJsonFileOrNull(guidePath(dataDir));
  if (raw === null || typeof raw !== 'object') return defaultState();
  const rec = raw as Record<string, unknown>;
  return {
    schemaVersion: '1.0.0',
    dismissed: asBool(rec['dismissed'], false),
    askedAssistant: asBool(rec['askedAssistant'], false),
    visitedReconcile: asBool(rec['visitedReconcile'], false),
    visitedReports: asBool(rec['visitedReports'], false),
    visitedModules: asBool(rec['visitedModules'], false),
  };
}

function saveFeatureGuideState(dataDir: string, state: FeatureGuideState): void {
  writeJsonAtomic(guidePath(dataDir), state);
}

type FeatureGuideFlag = 'dismissed' | 'askedAssistant' | 'visitedReconcile' | 'visitedReports' | 'visitedModules';

/** Marks a boolean guide flag and writes it to disk. */
export function markFeatureGuideFlag(dataDir: string, flag: FeatureGuideFlag, value: boolean): FeatureGuideState {
  const next = { ...loadFeatureGuideState(dataDir), [flag]: value };
  saveFeatureGuideState(dataDir, next);
  return next;
}

function booksProgress(booksPath: string | null): { readonly imported: boolean; readonly approved: boolean } {
  if (booksPath === null) return { imported: false, approved: false };
  const books = Books.open(booksPath);
  try {
    return { imported: books.sources().length > 0, approved: books.status().entries > 0 };
  } finally {
    books.close();
  }
}

/** Records page visits and Assistant questions so Home can auto-check completed steps. */
export function noteFeatureGuideVisit(dataDir: string, routeId: string): void {
  const flag = ROUTE_FLAGS[routeId];
  if (flag === undefined) return;
  const current = loadFeatureGuideState(dataDir);
  if (current[flag]) return;
  markFeatureGuideFlag(dataDir, flag, true);
}

function stepDone(
  id: string,
  doneById: Readonly<Record<string, boolean>>,
): boolean {
  return doneById[id] === true;
}

/** Builds the seven plain-English guide steps with live completion flags. */
export function buildFeatureGuideSteps(dataDir: string, booksPath: string | null): readonly FeatureGuideStep[] {
  const flags = loadFeatureGuideState(dataDir);
  const books = booksProgress(booksPath);
  const progress = { ...books, scanned: readIngestedIndex(dataDir).length > 0 };
  const doneById: Readonly<Record<string, boolean>> = {
    import: progress.imported,
    folder: progress.scanned,
    approve: progress.approved,
    assistant: flags.askedAssistant,
    reconcile: flags.visitedReconcile,
    reports: flags.visitedReports,
    modules: flags.visitedModules,
  };
  const rows: readonly Omit<FeatureGuideStep, 'done'>[] = [
    { id: 'import', title: 'Bring in your bank and receipts', body: 'Drop a CSV, OFX, QBO, PDF, or receipt picture into the Intake Tray or Universal Ingest.', href: '/transactions', actionLabel: 'Open Transactions' },
    { id: 'folder', title: 'Scan a folder on your computer', body: 'Point Legacy Ingestion at a folder of old files. Sovereign reads them and keeps a list.', href: '/ingestion', actionLabel: 'Open Legacy Ingestion' },
    { id: 'approve', title: 'Review and approve transactions', body: 'Sovereign sorts each line and skips copies. You still approve before anything hits your books.', href: '/transactions', actionLabel: 'Open Review Queue' },
    { id: 'assistant', title: 'Ask the built-in Assistant', body: 'Open the Assistant and tap a starter question, like cash balance or net income.', href: '/', actionLabel: 'Open Assistant', openAssistant: true },
    { id: 'reconcile', title: 'Match the bank and close the month', body: 'Check off cleared items, then lock the month so old numbers stay put.', href: '/reconcile', actionLabel: 'Open Reconcile' },
    { id: 'reports', title: 'Run reports and export to Excel', body: 'See profit, what you own, the live Trial Balance, and the CPA tax packet.', href: '/reports', actionLabel: 'Open Reports' },
    { id: 'modules', title: 'See modules and optional AI', body: 'Turn extra tools on or off. You can also add your own AI key later.', href: '/modules', actionLabel: 'Open Modules' },
  ];
  return rows.map((row) => ({ ...row, done: stepDone(row.id, doneById) }));
}

function renderStep(step: FeatureGuideStep): string {
  const mark = step.done ? renderBadge('Done', 'ok') : renderBadge('To do', 'warn');
  const action = step.openAssistant === true
    ? `<button type="button" class="sov-btn sov-btn-primary" data-open-drawer="sov-ai-drawer" data-testid="guide-action-${escapeHtml(step.id)}">${escapeHtml(step.actionLabel)}</button>`
    : `<a class="sov-btn sov-btn-primary" data-testid="guide-action-${escapeHtml(step.id)}" href="${escapeHtml(step.href)}">${escapeHtml(step.actionLabel)}</a>`;
  return `<li class="sov-guide-step" data-testid="guide-step-${escapeHtml(step.id)}">${mark} <strong>${escapeHtml(step.title)}</strong><p class="sov-metric-sub">${escapeHtml(step.body)}</p>${action}</li>`;
}

/** Renders the Home welcome checklist, or an empty string when the user dismissed it. */
export function renderFeatureGuideCard(dataDir: string, booksPath: string | null): string {
  const state = loadFeatureGuideState(dataDir);
  if (state.dismissed) return '';
  const steps = buildFeatureGuideSteps(dataDir, booksPath);
  const doneCount = steps.filter((s) => s.done).length;
  const body = [
    '<p class="sov-metric-sub">This is your private books app. Try these jobs one at a time. You can hide this list and open it again later.</p>',
    `<p class="sov-metric-sub" data-testid="guide-progress">${String(doneCount)} of ${String(steps.length)} done</p>`,
    `<ol class="sov-guide-list">${steps.map(renderStep).join('')}</ol>`,
    '<button type="button" class="sov-btn" data-testid="btn-guide-dismiss" data-action="guide-dismiss">Hide this guide</button>',
  ].join('');
  return renderCard({ title: "Welcome — Here's What Sovereign Can Do", bodyHtml: body });
}
