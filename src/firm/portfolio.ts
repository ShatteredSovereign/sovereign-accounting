/**
 * Multi-client firm portfolio discovery and CPA workpaper/tickmark/review-note schema.
 * Enforces symlink-safe path containment (FM-008, FM-031) and blocks engagement close
 * while open review notes remain unresolved.
 */
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';

/** Cell-to-source provenance pointer linking a workpaper claim to an immutable source file. */
export interface ProvenancePointer {
  readonly source: string;
  readonly sha256: string;
  readonly page?: number;
  readonly line?: number;
}

/** Standard CPA audit/review tickmark attached to a workpaper item. */
export interface WorkpaperTickmark {
  readonly symbol: string;
  readonly meaning: string;
  readonly by: string;
  readonly at: string;
  readonly provenance?: ProvenancePointer;
}

/** Reviewer note requiring explicit resolution before engagement sign-off. */
export interface ReviewNote {
  readonly id: string;
  readonly workpaperRef: string;
  readonly author: string;
  readonly message: string;
  readonly status: 'open' | 'resolved';
  readonly resolvedBy?: string;
  readonly resolvedAt?: string;
}

/** One structured CPA workpaper record bound to source provenance and review notes. */
export interface WorkpaperRecord {
  readonly ref: string;
  readonly title: string;
  readonly preparer: string;
  readonly reviewer: string | null;
  readonly tickmarks: readonly WorkpaperTickmark[];
  readonly notes: readonly ReviewNote[];
}

/** Summary of one client engagement discovered inside a multi-client practice folder. */
export interface EngagementSummary {
  readonly client: string;
  readonly engagement: string;
  readonly booksPath: string;
  readonly name: string;
  readonly headHash: string;
  readonly openProposals: number;
  readonly entries: number;
  readonly sources: number;
}

function listSubdirsSafe(dirPath: string): string[] {
  const entries = readdirSync(dirPath).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const out: string[] = [];
  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const full = join(dirPath, name);
    const st = lstatSync(full);
    if (!st.isSymbolicLink() && st.isDirectory()) out.push(name);
  }
  return out;
}

function inspectEngagement(
  practiceReal: string,
  client: string,
  engagement: string,
): EngagementSummary | null {
  const booksPath = join(practiceReal, client, engagement, 'books.sqlite');
  let st;
  try {
    st = lstatSync(booksPath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) return null;
  const real = realpathSync(booksPath);
  if (!real.startsWith(practiceReal + sep)) return null;
  const books = Books.open(real);
  try {
    const s = books.status();
    return {
      client,
      engagement,
      booksPath: real,
      name: s.name,
      headHash: s.head.hash,
      openProposals: s.openProposals,
      entries: s.entries,
      sources: s.sources,
    };
  } finally {
    books.close();
  }
}

/**
 * Discover all client engagements under a multi-client practice directory
 * (`<practiceDir>/<client>/<engagement>/books.sqlite`), skipping symlinks and hidden folders.
 */
export function discoverPracticePortfolio(practiceDir: string): readonly EngagementSummary[] {
  const st = lstatSync(practiceDir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    fail('NOT_ALLOWED', 'practiceDir must be a real directory, not a symlink');
  }
  const practiceReal = realpathSync(practiceDir);
  const results: EngagementSummary[] = [];
  for (const client of listSubdirsSafe(practiceReal)) {
    const clientDir = join(practiceReal, client);
    for (const engagement of listSubdirsSafe(clientDir)) {
      const summary = inspectEngagement(practiceReal, client, engagement);
      if (summary !== null) results.push(summary);
    }
  }
  return results;
}

/** Return true only when every review note across all workpapers is resolved and a reviewer is assigned. */
export function checkWorkpapersReadyForSignoff(workpapers: readonly WorkpaperRecord[]): {
  readonly ready: boolean;
  readonly openNoteIds: readonly string[];
  readonly unreviewedRefs: readonly string[];
} {
  const openNoteIds: string[] = [];
  const unreviewedRefs: string[] = [];
  for (const wp of workpapers) {
    if (wp.reviewer === null || wp.reviewer.trim() === '') unreviewedRefs.push(wp.ref);
    for (const note of wp.notes) {
      if (note.status === 'open') openNoteIds.push(note.id);
    }
  }
  return {
    ready: openNoteIds.length === 0 && unreviewedRefs.length === 0,
    openNoteIds,
    unreviewedRefs,
  };
}
