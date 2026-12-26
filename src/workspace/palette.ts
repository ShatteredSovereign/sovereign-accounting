/**
 * ACL-filtered Ctrl+K Command Palette search across clients, accounts,
 * built-in reports, saved custom reports, Help Wiki, and quick actions.
 */
import { searchHelpWiki } from '../help-wiki/index.ts';
import type { CommandPaletteItem, SavedCustomReport } from './types.ts';

/** Client metadata entry supplied to the command palette. */
export interface PaletteClientEntry {
  readonly clientId: string;
  readonly name: string;
}

/** Account metadata entry supplied to the command palette. */
export interface PaletteAccountEntry {
  readonly code: string;
  readonly name: string;
  readonly accountClass: string;
}

/** Input bundle for Command Palette search. */
export interface CommandPaletteSearchInput {
  readonly query: string;
  readonly clients: readonly PaletteClientEntry[];
  readonly accounts: readonly PaletteAccountEntry[];
  readonly customReports: readonly SavedCustomReport[];
  readonly canViewClient: (clientId: string) => boolean;
  readonly limit?: number;
}

const BUILTIN_REPORTS: readonly CommandPaletteItem[] = [
  {
    kind: 'report',
    id: 'rep-gl',
    title: 'General Ledger (Pop-Out)',
    subtitle: 'Pop out General Ledger in Follow mode',
    href: '/reports?popout=1&mode=follow&view=gl',
    popoutView: 'gl',
  },
  {
    kind: 'report',
    id: 'rep-tb',
    title: 'Trial Balance',
    subtitle: '6-Column CPA Trial Balance & tie-out',
    href: '/reports?popout=1&mode=follow&view=trial-balance',
    popoutView: 'trial-balance',
  },
  {
    kind: 'report',
    id: 'rep-bs',
    title: 'Balance Sheet',
    subtitle: 'Assets, Liabilities, and Equity',
    href: '/reports?popout=1&mode=pin&view=balance-sheet',
    popoutView: 'balance-sheet',
  },
  {
    kind: 'report',
    id: 'rep-pnl',
    title: 'Income Statement (P&L)',
    subtitle: 'Revenue, Expenses, and Net Income',
    href: '/reports?popout=1&mode=pin&view=pnl',
    popoutView: 'pnl',
  },
  {
    kind: 'report',
    id: 'rep-rec',
    title: 'Bank Reconciliation',
    subtitle: 'Reconcile bank statements & uncleared items',
    href: '/reconcile?popout=1&mode=follow&view=reconcile',
    popoutView: 'reconcile',
  },
];

const QUICK_ACTIONS: readonly CommandPaletteItem[] = [
  {
    kind: 'action',
    id: 'act-binder-export',
    title: 'Export Engagement Binder',
    subtitle: 'One-click XLSX + print-ready HTML binder + CSVs',
    href: '/reports#sov-binder-card',
  },
  {
    kind: 'action',
    id: 'act-owner-acl',
    title: 'Owner Permissions & Client ACLs',
    subtitle: 'Open inline permission drawer without separate login',
    href: '#open-acl-drawer',
  },
  {
    kind: 'action',
    id: 'act-nav-home',
    title: 'Home Dashboard',
    subtitle: 'Workspace overview',
    href: '/',
  },
  {
    kind: 'action',
    id: 'act-nav-tx',
    title: 'Transactions & Proposals',
    subtitle: 'Review and post entries',
    href: '/transactions',
  },
  {
    kind: 'action',
    id: 'act-nav-firm',
    title: 'Firm Binder & Sign-Offs',
    subtitle: 'Multi-client binder and Ed25519 sign-offs',
    href: '/firm',
  },
];


const PRACTICE_ACTIONS: readonly CommandPaletteItem[] = [
  {
    kind: 'action',
    id: 'act-practice-deadlines',
    title: 'Busy-Season Deadlines & Extensions',
    subtitle: 'Track Form 1040/1120/1120-S/1065 due dates, 4868/7004 extensions & missing docs',
    href: '/practice#sov-practice-deadlines',
  },
  {
    kind: 'action',
    id: 'act-practice-esign',
    title: 'Form 8879 & Engagement Letter E-Sign',
    subtitle: 'Portable Ed25519 cryptographic client e-signature & verification',
    href: '/practice#sov-practice-esign',
  },
  {
    kind: 'action',
    id: 'act-practice-drop',
    title: 'Encrypted Client Document Drop',
    subtitle: 'Issue SHA-256-hashed drop tokens & AES-256-GCM encrypted client intake',
    href: '/practice#sov-practice-drop',
  },
];

function matchesQuery(needle: string, haystack: string): boolean {
  if (needle.length === 0) return true;
  return haystack.toLowerCase().includes(needle);
}

function collectClientItems(
  clients: readonly PaletteClientEntry[],
  canViewClient: (clientId: string) => boolean,
  needle: string,
): CommandPaletteItem[] {
  const out: CommandPaletteItem[] = [];
  for (const c of clients) {
    if (!canViewClient(c.clientId)) continue;
    if (!matchesQuery(needle, `${c.clientId} ${c.name}`)) continue;
    out.push({
      kind: 'client',
      id: `client-${c.clientId}`,
      title: c.name,
      subtitle: `Client · ${c.clientId}`,
      href: `/?client=${encodeURIComponent(c.clientId)}`,
      clientId: c.clientId,
    });
  }
  return out;
}

function collectAccountItems(
  accounts: readonly PaletteAccountEntry[],
  needle: string,
): CommandPaletteItem[] {
  const out: CommandPaletteItem[] = [];
  for (const a of accounts) {
    if (!matchesQuery(needle, `${a.code} ${a.name} ${a.accountClass}`)) continue;
    out.push({
      kind: 'account',
      id: `acct-${a.code}`,
      title: `${a.code} — ${a.name}`,
      subtitle: `Account · ${a.accountClass}`,
      href: `/reports?popout=1&mode=follow&view=gl&account=${encodeURIComponent(a.code)}`,
      popoutView: 'gl',
    });
  }
  return out;
}

function collectCustomReportItems(
  reports: readonly SavedCustomReport[],
  canViewClient: (clientId: string) => boolean,
  needle: string,
): CommandPaletteItem[] {
  const out: CommandPaletteItem[] = [];
  for (const r of reports) {
    if (r.scope === 'client' && r.clientId !== undefined && !canViewClient(r.clientId)) continue;
    if (!matchesQuery(needle, `${r.name} ${r.view} ${r.basis} ${r.scope}`)) continue;
    out.push({
      kind: 'custom_report',
      id: `crep-${r.reportId}`,
      title: r.name,
      subtitle: `Custom Report (${r.basis}, ${r.scope})`,
      href: `/reports?view=${encodeURIComponent(r.view)}&customReport=${encodeURIComponent(r.reportId)}`,
      ...(r.clientId === undefined ? {} : { clientId: r.clientId }),
      popoutView: r.view,
    });
  }
  return out;
}

function collectHelpItems(query: string): CommandPaletteItem[] {
  if (query.length === 0) return [];
  return searchHelpWiki(query, 4).hits.map((hit) => ({
    kind: 'help' as const,
    id: `help-${hit.article.id}`,
    title: hit.article.title,
    subtitle: `Help Wiki · ${hit.article.category}`,
    href: `/help#article-${encodeURIComponent(hit.article.id)}`,
  }));
}

/**
 * Searches clients, accounts, built-in reports, saved custom reports, Help Wiki, and actions.
 * Strictly enforces canViewClient (fail-closed) so unauthorized clients never leak.
 */
export function searchCommandPalette(input: CommandPaletteSearchInput): readonly CommandPaletteItem[] {
  const needle = input.query.trim().toLowerCase();
  const limit = input.limit !== undefined && Number.isFinite(input.limit) && input.limit > 0
    ? Math.min(Math.floor(input.limit), 50)
    : 20;

  const matchedReports = BUILTIN_REPORTS.filter((r) => matchesQuery(needle, `${r.title} ${r.subtitle}`));
  const hasPermittedClient = input.clients.length === 0 || input.clients.some((c) => input.canViewClient(c.clientId));
  const allActions = hasPermittedClient ? [...QUICK_ACTIONS, ...PRACTICE_ACTIONS] : QUICK_ACTIONS;
  const matchedActions = allActions.filter((a) => matchesQuery(needle, `${a.title} ${a.subtitle}`));
  const items: CommandPaletteItem[] = [
    ...collectClientItems(input.clients, input.canViewClient, needle),
    ...collectAccountItems(input.accounts, needle),
    ...collectCustomReportItems(input.customReports, input.canViewClient, needle),
    ...matchedReports,
    ...matchedActions,
    ...collectHelpItems(needle),
  ];
  return items.slice(0, limit);
}
