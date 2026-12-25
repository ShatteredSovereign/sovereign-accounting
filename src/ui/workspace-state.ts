/**
 * Workspace & multi-client portfolio manager for `sa ui`.
 * Handles symlink-safe discovery, instant client switching, and First-Run Guided Setup Wizard.
 */
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { discoverPracticePortfolio, type EngagementSummary } from '../firm/portfolio.ts';
import { applyCoaTemplate, getCoaTemplate, type CoaTemplateId, type WorkspaceTier } from '../templates/coa-templates.ts';

/** Mutable in-memory session state held by one local `sa ui` server instance. */
export interface UiWorkspaceSession {
  readonly rootDir: string;
  activeBooksPath: string | null;
  activeTier: WorkspaceTier;
  theme: 'light' | 'dark';
}

const VALID_TIERS: ReadonlySet<string> = new Set(['personal', 'business', 'firm']);

/** Validates that a workspace directory is a real directory (not a symlink, FM-031). */
export function ensureWorkspaceRoot(dirPath: string): string {
  const abs = resolve(dirPath);
  if (!existsSync(abs)) {
    mkdirSync(abs, { recursive: true });
  }
  const st = lstatSync(abs);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    fail('NOT_ALLOWED', `workspace root must be a real directory (not a symlink): "${abs}"`);
  }
  return realpathSync(abs);
}

/** Lists all client engagements inside the workspace root plus any direct root books.sqlite. */
export function listWorkspaceClients(rootDir: string): readonly EngagementSummary[] {
  const found = [...discoverPracticePortfolio(rootDir)];
  const directPath = join(rootDir, 'books.sqlite');
  if (existsSync(directPath) && !lstatSync(directPath).isSymbolicLink()) {
    const books = Books.open(directPath);
    try {
      const s = books.status();
      found.unshift({
        client: 'default',
        engagement: 'current',
        booksPath: directPath,
        name: s.name,
        headHash: s.head.hash,
        openProposals: s.openProposals,
        entries: s.entries,
        sources: s.sources,
      });
    } finally {
      books.close();
    }
  }
  return found;
}

/** Initializes a UiWorkspaceSession from a root directory and optional initial books path. */
export function createWorkspaceSession(rootDir: string, initialBooksPath?: string): UiWorkspaceSession {
  const realRoot = ensureWorkspaceRoot(rootDir);
  let activeBooksPath: string | null;
  if (initialBooksPath !== undefined && existsSync(resolve(initialBooksPath))) {
    const abs = resolve(initialBooksPath);
    if (lstatSync(abs).isSymbolicLink()) fail('NOT_ALLOWED', 'refusing symlinked books file');
    activeBooksPath = abs;
  } else {
    const clients = listWorkspaceClients(realRoot);
    activeBooksPath = clients[0]?.booksPath ?? null;
  }
  return { rootDir: realRoot, activeBooksPath, activeTier: 'business', theme: 'dark' };
}

function sanitizeClientSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').split('-').filter(Boolean).join('-');
  return slug === '' ? 'my-books' : slug;
}

/** Runs the First-Run Guided Setup Wizard: creates Books, registers owner, and seeds COA template. */
export function runGuidedSetup(
  session: UiWorkspaceSession,
  input: {
    readonly tier: string;
    readonly name: string;
    readonly ownerHandle: string;
    readonly ownerName: string;
    readonly templateId: string;
  },
): { readonly booksPath: string; readonly booksName: string; readonly addedAccounts: number } {
  if (!VALID_TIERS.has(input.tier)) fail('INVALID_INPUT', 'tier must be personal, business, or firm');
  const trimmedName = input.name.trim();
  if (trimmedName === '') fail('INVALID_INPUT', 'business or workspace name is required');
  getCoaTemplate(input.templateId);

  const slug = sanitizeClientSlug(trimmedName);
  const targetDir = resolve(session.rootDir, slug, String(new Date().getUTCFullYear()));
  const prefix = session.rootDir.endsWith(sep) ? session.rootDir : session.rootDir + sep;
  if (!targetDir.startsWith(prefix)) fail('NOT_ALLOWED', 'setup folder escapes workspace root');
  mkdirSync(targetDir, { recursive: true });
  const booksPath = join(targetDir, 'books.sqlite');
  if (existsSync(booksPath)) fail('DUPLICATE', `books already exist for "${trimmedName}"`);

  const handle = input.ownerHandle.trim() || 'owner';
  const displayName = input.ownerName.trim() || handle;
  const books = Books.create(booksPath, { name: trimmedName });
  try {
    books.addActor({ handle, kind: 'human', displayName });
    const applied = applyCoaTemplate(books, input.templateId as CoaTemplateId, handle);
    session.activeBooksPath = booksPath;
    session.activeTier = input.tier as WorkspaceTier;
    return { booksPath, booksName: trimmedName, addedAccounts: applied.added.length };
  } finally {
    books.close();
  }
}

/** Switches the active client books path after verifying containment inside the workspace. */
export function switchActiveClient(session: UiWorkspaceSession, clientId: string): EngagementSummary {
  const clients = listWorkspaceClients(session.rootDir);
  const match = clients.find((c) => c.client === clientId);
  if (match === undefined) fail('NOT_FOUND', `client not found in workspace: "${clientId}"`);
  const realDir = realpathSync(dirname(match.booksPath));
  const prefix = session.rootDir.endsWith(sep) ? session.rootDir : session.rootDir + sep;
  if (realDir !== session.rootDir && !realDir.startsWith(prefix)) {
    fail('NOT_ALLOWED', 'client path escapes workspace root');
  }
  session.activeBooksPath = match.booksPath;
  return match;
}
