/**
 * Source-document and extraction writes for Books. Kept beside the ledger class
 * so books.ts stays within the repository file-size ratchet.
 */
import type { Json } from './canonical.ts';
import { storeSourceFile, validateExtractionInput } from './books-draft.ts';
import { formatSourceNo, readExtractionRow } from './books-queries.ts';
import type { Actor, Extraction, Proposal, SourceDoc } from './books-types.ts';
import { fail } from './errors.ts';
import { EXTRACTION_FORMAT, HASH_SHA256, toHex } from './hash.ts';
import { nextId, type EventType, type ExtractionPayload, type Provenance, type SourcePayload } from './events.ts';
import { str, type Store } from './store.ts';

/** Host surface used by source and extraction writes. */
export interface SourceHost {
  readonly store: Store;
  readonly dir: string;
  actor(handle: string): Actor;
  source(displayNo: string): SourceDoc;
  proposal(id: number): Proposal;
  record(actorId: number, type: EventType, ref: string, payload: Json): void;
  tx<T>(fn: () => T): T;
}

/** Copy a file into sources/ as a read-only, content-addressed source document. */
export function addSourceOnBooks(
  host: SourceHost,
  input: { path: string; provenance?: Provenance; mediaType?: string },
  by: string,
): SourceDoc {
  const provenance = input.provenance ?? 'client';
  if (!['client', 'firm', 'third_party', 'agent_derived'].includes(provenance)) fail('INVALID_INPUT', 'provenance must be client, firm, third_party or agent_derived');
  const actor = host.actor(by);
  const stored = storeSourceFile(host.dir, input.path, input.mediaType);
  return host.tx(() => {
    const dup = host.store.get('SELECT display_no FROM source_docs WHERE sha256 = ?', stored.sha256);
    if (dup) fail('DUPLICATE', `this file is already source ${str(dup.display_no)}`);
    const id = nextId(host.store, 'source_docs');
    const p: SourcePayload = {
      id, displayNo: formatSourceNo(id), sha256: toHex(stored.sha256), bytes: stored.bytes, mediaType: stored.mediaType,
      originalName: stored.originalName, storedPath: stored.storedPath, provenance, receivedBy: actor.id,
    };
    host.record(actor.id, 'source.received', `src:${p.displayNo}`, p);
    return host.source(p.displayNo);
  });
}

/** Record what an extractor read from a source and which proposals it made. */
export function recordExtractionOnBooks(
  host: SourceHost,
  input: {
    source: string; extractor: string; profile: string; rowCount: number;
    proposals: { first: number; last: number } | null; checks: Json;
  },
  by: string,
): Extraction {
  const valid = validateExtractionInput(input);
  return host.tx(() => {
    const actor = host.actor(by);
    const src = host.source(input.source);
    if (valid.first !== null && valid.last !== null) {
      for (const id of [valid.first, valid.last]) host.proposal(id);
    }
    const p: ExtractionPayload = {
      id: nextId(host.store, 'extractions'), sourceDocId: src.id, extractor: valid.extractor, profile: valid.profile, rowCount: input.rowCount,
      firstProposalId: valid.first, lastProposalId: valid.last, checks: input.checks, recordedBy: actor.id,
      extractionVer: EXTRACTION_FORMAT, hashAlg: HASH_SHA256, sourceHash: src.sha256,
    };
    host.record(actor.id, 'extraction.recorded', `src:${src.displayNo}`, p);
    return readExtractionRow(host.store, p.id);
  });
}
