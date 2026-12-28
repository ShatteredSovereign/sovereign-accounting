/**
 * Workspace session state and multi-client portfolio discovery for `sa ui`.
 * Enforces symlink-safe workspace roots (FM-031), Guided/Standard/CPA view density,
 * and clean First-Run Guided Setup.
 */
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { Books, type SubledgerDoc, type VendorProfile } from '../core/index.ts';
import { kgPathsForBooks, ClientKnowledgeGraph } from '../kg/index.ts';
import { EMBEDDED_LICENSE_PUBLIC_KEY, type PreFilingAttestation } from '../compliance/index.ts';
import { resolveUserDataDir } from '../ingestion/index.ts';
import { SuiteContextBus } from '../modules/index.ts';
import { ByokChatService, type BinderDocumentInput, type ByokProviderAdapter } from '../suite/index.ts';
import { fail } from '../core/errors.ts';
import { discoverPracticePortfolio, type EngagementSummary } from '../firm/portfolio.ts';
import type { ChecklistEntityType, ChecklistSignoffAnswer } from '../firm/index.ts';
import { applyCoaTemplate, getCoaTemplate, type CoaTemplateId, type WorkspaceTier } from '../templates/coa-templates.ts';

/** UI presentation density: Guided (with helper subtitles), Standard (clean), or CPA (full firm workstation). */
export type UiViewDensity = 'guided' | 'standard' | 'cpa';

/** Recorded checklist sign-off entry stored in the live UI session. */
export interface UiChecklistSignoffRecord {
  readonly itemId: string;
  readonly answer: ChecklistSignoffAnswer;
  readonly signedBy: string;
  readonly note: string;
}

/** Mutable in-memory UI workspace session bound to a verified local root folder. */
export interface UiWorkspaceSession {
  readonly rootDir: string;
  readonly dataDir: string;
  readonly contextBus: SuiteContextBus;
  readonly byokService: ByokChatService;
  activeFirmToken: string | null;
  lastAttestation: PreFilingAttestation | null;
  activeBooksPath: string | null;
  activeTier: WorkspaceTier;
  viewDensity: UiViewDensity;
  theme: 'dark' | 'light';
  lastImportBatchId: string | null;
  lastImportProposalIds: number[];
  lastImportNotice: string | null;
  statementEndingCents: bigint;
  clearedEntryIds: Set<string>;
  arDocs: SubledgerDoc[];
  apDocs: SubledgerDoc[];
  vendors: VendorProfile[];
  checklistEntity: ChecklistEntityType;
  checklistSignoffs: Map<string, UiChecklistSignoffRecord>;
  lastBundleDir: string | null;
  binderDocs: BinderDocumentInput[];
  licensePublicKey: string;
  runtimeEnv: NodeJS.ProcessEnv;
  runtimePlatform: string;
  runtimeNodeVersion: string;
}

const VALID_TIERS: ReadonlySet<string> = new Set(['personal', 'business', 'firm']);
const VALID_DENSITIES: ReadonlySet<string> = new Set(['guided', 'standard', 'cpa']);

/** Returns the default UI view density for a given entity tier. */
export function defaultDensityForTier(tier: WorkspaceTier): UiViewDensity {
  if (tier === 'personal') return 'guided';
  if (tier === 'firm') return 'cpa';
  return 'standard';
}

/** Updates the active view density after validating against the allowlist. */
export function setViewDensity(session: UiWorkspaceSession, density: string): UiViewDensity {
  if (!VALID_DENSITIES.has(density)) fail('INVALID_INPUT', 'viewDensity must be guided, standard, or cpa');
  session.viewDensity = density as UiViewDensity;
  return session.viewDensity;
}

function assertSafeRootDir(rootDir: string): string {
  const abs = resolve(rootDir);
  if (existsSync(abs)) {
    if (lstatSync(abs).isSymbolicLink()) fail('NOT_ALLOWED', `refusing symlink workspace root: ${abs}`);
    return realpathSync(abs);
  }
  mkdirSync(abs, { recursive: true });
  return realpathSync(abs);
}

/** Lists all discovered client books inside the workspace root (plus a direct root books.sqlite if present). */
export function listWorkspaceClients(rootDir: string): readonly EngagementSummary[] {
  const clients: EngagementSummary[] = [...discoverPracticePortfolio(rootDir)];
  const direct = join(rootDir, 'books.sqlite');
  if (existsSync(direct) && !lstatSync(direct).isSymbolicLink()) {
    const b = Books.open(direct);
    try {
      const s = b.status();
      clients.unshift({
        client: 'default',
        engagement: 'current',
        booksPath: direct,
        name: s.name,
        headHash: s.head.hash,
        entries: s.entries,
        openProposals: s.openProposals,
        sources: s.sources,
      });
    } finally {
      b.close();
    }
  }
  return clients;
}

function resolveInitialBooksPath(realRoot: string, booksPath?: string): string | null {
  if (booksPath !== undefined) {
    const abs = resolve(booksPath);
    if (existsSync(abs) && lstatSync(abs).isSymbolicLink()) fail('NOT_ALLOWED', `refusing symlink books path: ${abs}`);
    if (existsSync(abs)) return realpathSync(abs);
  }
  return listWorkspaceClients(realRoot)[0]?.booksPath ?? null;
}

/** Creates an initial UI workspace session for the given root folder and optional direct books path. */
export function createWorkspaceSession(
  rootDir: string,
  booksPath?: string,
  dataDir?: string,
  byokAdapter?: ByokProviderAdapter,
): UiWorkspaceSession {
  const realRoot = assertSafeRootDir(rootDir);
  const activeBooksPath = resolveInitialBooksPath(realRoot, booksPath);
  const resolvedDataDir = resolveUserDataDir(dataDir, realRoot);
  const initialClient = listWorkspaceClients(realRoot).find((c) => c.booksPath === activeBooksPath);
  const contextBus = new SuiteContextBus({
    activeCompanyId: initialClient?.client ?? null,
    activeCompanyName: initialClient?.name ?? 'No Company Selected',
    activeBooksPath,
  });
  const byokService = new ByokChatService({
    dataDir: resolvedDataDir,
    ...(byokAdapter === undefined ? {} : { adapter: byokAdapter }),
  });
  return {
    rootDir: realRoot,
    dataDir: resolvedDataDir,
    contextBus,
    byokService,
    activeFirmToken: null,
    lastAttestation: null,
    activeBooksPath,
    activeTier: 'business',
    viewDensity: 'standard',
    theme: 'dark',
    lastImportBatchId: null,
    lastImportProposalIds: [],
    lastImportNotice: null,
    statementEndingCents: 0n,
    clearedEntryIds: new Set<string>(),
    arDocs: [],
    apDocs: [],
    vendors: [],
    checklistEntity: 'sole-prop-schedule-c',
    checklistSignoffs: new Map<string, UiChecklistSignoffRecord>(),
    lastBundleDir: null,
    binderDocs: hydrateBinderDocsFromKg(activeBooksPath),
    licensePublicKey: EMBEDDED_LICENSE_PUBLIC_KEY,
    ...blankRuntime(),
  };
}

function blankRuntime(): Pick<UiWorkspaceSession, 'runtimeEnv' | 'runtimePlatform' | 'runtimeNodeVersion'> {
  return { runtimeEnv: {}, runtimePlatform: 'unknown', runtimeNodeVersion: 'unknown' };
}

/** Loads durable binder documents persisted in a client engagement's kg-authored store. */
export function hydrateBinderDocsFromKg(booksPath: string | null): BinderDocumentInput[] {
  if (booksPath === null) return [];
  const paths = kgPathsForBooks(booksPath);
  if (!existsSync(paths.authoredPath)) return [];
  const kg = ClientKnowledgeGraph.open(booksPath);
  try {
    return kg.loadBinderDocuments();
  } finally {
    kg.close();
  }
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
  const displayName = input.ownerName.trim() || 'Owner';
  const books = Books.create(booksPath, { name: trimmedName });
  try {
    books.addActor({ handle, kind: 'human', displayName }, 'system');
    const applied = applyCoaTemplate(books, input.templateId as CoaTemplateId, handle);
    session.activeBooksPath = booksPath;
    session.activeTier = input.tier as WorkspaceTier;
    session.contextBus.update({ activeCompanyId: slug, activeCompanyName: trimmedName, activeBooksPath: booksPath });
    session.viewDensity = defaultDensityForTier(session.activeTier);
    return { booksPath, booksName: trimmedName, addedAccounts: applied.added.length };
  } finally {
    books.close();
  }
}

/** Switches the active client books in the workspace session by client slug or books path. */
export function switchActiveClient(session: UiWorkspaceSession, clientId: string): EngagementSummary {
  const clients = listWorkspaceClients(session.rootDir);
  const found = clients.find((c) => c.client === clientId || c.booksPath === clientId);
  if (found === undefined) fail('NOT_FOUND', `client workspace not found: "${clientId}"`);
  session.activeBooksPath = found.booksPath;
  session.binderDocs = hydrateBinderDocsFromKg(found.booksPath);
  session.contextBus.update({ activeCompanyId: found.client, activeCompanyName: found.name, activeBooksPath: found.booksPath });
  return found;
}
