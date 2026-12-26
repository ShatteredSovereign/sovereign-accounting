/**
 * Firm-Layer Human-Reviewed Promotion store (ADR 0016 §6).
 * Enforces strict de-identification (no SSN/EIN/account numbers/PII/client refs) before
 * reusable policies, findings, or templates can be promoted from a client KG to kg-firm.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import { KgAuthoredStore } from './authored.ts';
import { sanitizeKgText, validateFirmPromotionText } from './sanitize.ts';
import type {
  FirmPromotionProposal,
  FirmPromotionStatus,
  KgChainVerification,
  KgNodeRecord,
  KgNodeType,
} from './types.ts';

const DISALLOWED_REVIEWERS = new Set(['agent', 'bot', 'system', 'ai', 'llm']);

const PROPOSALS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS firm_proposals (
  proposal_id TEXT PRIMARY KEY,
  source_client_hash TEXT NOT NULL,
  source_node_id TEXT NOT NULL,
  node_type TEXT NOT NULL,
  title TEXT NOT NULL,
  sanitized_body TEXT NOT NULL,
  rationale TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  proposed_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewer TEXT,
  decision_at TEXT,
  decision_notes TEXT,
  firm_node_id TEXT
) STRICT;
`;

interface ProposalRow {
  readonly proposal_id: string;
  readonly source_client_hash: string;
  readonly source_node_id: string;
  readonly node_type: KgNodeType;
  readonly title: string;
  readonly sanitized_body: string;
  readonly rationale: string;
  readonly proposed_by: string;
  readonly proposed_at: string;
  readonly status: FirmPromotionStatus;
  readonly reviewer: string | null;
  readonly decision_at: string | null;
  readonly decision_notes: string | null;
  readonly firm_node_id: string | null;
}

/** Input for proposing a client node for de-identified promotion into kg-firm. */
export interface ProposeFirmPromotionInput {
  readonly sourceStore: KgAuthoredStore;
  readonly clientNodeId: string;
  readonly rationale: string;
  readonly proposedBy: string;
  readonly sanitizedTitle?: string;
  readonly sanitizedBody?: string;
  readonly clientHints?: readonly string[];
}

function preparePromotionDraft(
  input: ProposeFirmPromotionInput,
  node: KgNodeRecord,
): { readonly title: string; readonly sanitizedBody: string; readonly rationale: string; readonly proposedBy: string } {
  const proposedBy = input.proposedBy.trim();
  if (proposedBy === '') fail('INVALID_INPUT', 'proposedBy must be non-empty');
  const title = sanitizeKgText(input.sanitizedTitle ?? node.title).cleanText;
  const sanitizedBody = sanitizeKgText(input.sanitizedBody ?? node.body).cleanText;
  const rationale = sanitizeKgText(input.rationale).cleanText;
  if (title === '' || rationale === '') fail('INVALID_INPUT', 'title and rationale must be non-empty');
  const hints = [input.sourceStore.clientId, ...(input.clientHints ?? [])];
  const check = validateFirmPromotionText(`${title}\n${sanitizedBody}\n${rationale}`, hints);
  if (!check.ok) fail('NOT_ALLOWED', `firm promotion rejected (client-identifying data): ${check.reasons.join(', ')}`);
  return { title, sanitizedBody, rationale, proposedBy };
}

function assertHumanReviewer(reviewer: string): string {
  const clean = reviewer.trim();
  if (clean === '') fail('INVALID_INPUT', 'human reviewer handle is required');
  if (DISALLOWED_REVIEWERS.has(clean.toLowerCase())) {
    fail('NOT_ALLOWED', `firm promotion requires a human reviewer, refusing "${clean}"`);
  }
  return clean;
}

function colStr(v: unknown, fb = ''): string {
  return typeof v === 'string' ? v : fb;
}

function recToProposal(rec: Record<string, unknown>): FirmPromotionProposal {
  return rowToProposal({
    proposal_id: colStr(rec['proposal_id']),
    source_client_hash: colStr(rec['source_client_hash']),
    source_node_id: colStr(rec['source_node_id']),
    node_type: colStr(rec['node_type'], 'policy') as KgNodeType,
    title: colStr(rec['title']),
    sanitized_body: colStr(rec['sanitized_body']),
    rationale: colStr(rec['rationale']),
    proposed_by: colStr(rec['proposed_by']),
    proposed_at: colStr(rec['proposed_at']),
    status: colStr(rec['status'], 'pending') as FirmPromotionStatus,
    reviewer: typeof rec['reviewer'] === 'string' ? rec['reviewer'] : null,
    decision_at: typeof rec['decision_at'] === 'string' ? rec['decision_at'] : null,
    decision_notes: typeof rec['decision_notes'] === 'string' ? rec['decision_notes'] : null,
    firm_node_id: typeof rec['firm_node_id'] === 'string' ? rec['firm_node_id'] : null,
  });
}

function rowToProposal(row: ProposalRow): FirmPromotionProposal {
  return {
    proposalId: row.proposal_id,
    sourceClientHash: row.source_client_hash,
    sourceNodeId: row.source_node_id,
    nodeType: row.node_type,
    title: row.title,
    sanitizedBody: row.sanitized_body,
    rationale: row.rationale,
    proposedBy: row.proposed_by,
    proposedAt: row.proposed_at,
    status: row.status,
    ...(row.reviewer !== null ? { reviewer: row.reviewer } : {}),
    ...(row.decision_at !== null ? { decisionAt: row.decision_at } : {}),
    ...(row.decision_notes !== null ? { decisionNotes: row.decision_notes } : {}),
    ...(row.firm_node_id !== null ? { firmNodeId: row.firm_node_id } : {}),
  };
}

function authoredPathForFirm(firmDbPath: string): string {
  return firmDbPath.endsWith('.sqlite')
    ? firmDbPath.replace(/\.sqlite$/, '.authored.sqlite')
    : `${firmDbPath}.authored.sqlite`;
}

/** Practice-level firm knowledge graph with human-reviewed promotion queue. */
export class FirmKnowledgeStore {
  readonly path: string;
  private readonly db: DatabaseSync;
  private readonly firmAuthored: KgAuthoredStore;

  private constructor(firmDbPath: string, db: DatabaseSync, firmAuthored: KgAuthoredStore) {
    this.path = firmDbPath;
    this.db = db;
    this.firmAuthored = firmAuthored;
  }

  /** Opens or creates the practice-level kg-firm store and its hash-chained node log. */
  static open(firmDbPath: string): FirmKnowledgeStore {
    if (existsSync(firmDbPath) && lstatSync(firmDbPath).isSymbolicLink()) {
      fail('NOT_ALLOWED', `refusing symlink kg-firm path: ${firmDbPath}`);
    }
    mkdirSync(dirname(firmDbPath), { recursive: true });
    const db = new DatabaseSync(firmDbPath);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    db.exec(PROPOSALS_SCHEMA_SQL);
    const firmAuthored = KgAuthoredStore.open(authoredPathForFirm(firmDbPath), 'firm');
    return new FirmKnowledgeStore(firmDbPath, db, firmAuthored);
  }

  /** Closes the underlying SQLite connections. */
  close(): void {
    this.firmAuthored.close();
    this.db.close();
  }

  /**
   * Proposes a client KG node for promotion to kg-firm after deterministic sanitization
   * and strict PII/client-identifying data rejection.
   */
  proposeFirmPromotion(input: ProposeFirmPromotionInput): FirmPromotionProposal {
    const node = input.sourceStore.getNode(input.clientNodeId);
    if (node === null) fail('NOT_FOUND', `client node not found: "${input.clientNodeId}"`);
    const draft = preparePromotionDraft(input, node);
    const proposal: FirmPromotionProposal = {
      proposalId: `prom:${randomUUID()}`,
      sourceClientHash: toHex(sha256(input.sourceStore.clientId)),
      sourceNodeId: node.id,
      nodeType: node.nodeType,
      ...draft,
      proposedAt: new Date().toISOString(),
      status: 'pending',
    };
    this.insertProposal(proposal);
    return proposal;
  }

  private insertProposal(p: FirmPromotionProposal): void {
    this.db
      .prepare(
        `INSERT INTO firm_proposals
         (proposal_id, source_client_hash, source_node_id, node_type, title, sanitized_body, rationale, proposed_by, proposed_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.proposalId,
        p.sourceClientHash,
        p.sourceNodeId,
        p.nodeType,
        p.title,
        p.sanitizedBody,
        p.rationale,
        p.proposedBy,
        p.proposedAt,
        p.status,
      );
  }

  /** Approves a pending firm-promotion proposal and records the node in hash-chained kg-firm. */
  approveFirmPromotion(
    proposalId: string,
    reviewer: string,
    notes = 'Approved for firm library',
  ): { readonly proposal: FirmPromotionProposal; readonly firmNode: KgNodeRecord } {
    const cleanReviewer = assertHumanReviewer(reviewer);
    const existing = this.getProposal(proposalId);
    if (existing.status !== 'pending') {
      fail('INVALID_INPUT', `proposal "${proposalId}" is already ${existing.status}`);
    }
    const recheck = validateFirmPromotionText(`${existing.title}\n${existing.sanitizedBody}\n${existing.rationale}`);
    if (!recheck.ok) {
      fail('NOT_ALLOWED', `firm promotion blocked at approval: ${recheck.reasons.join(', ')}`);
    }
    const firmNode = this.firmAuthored.appendNode({
      clientId: 'firm',
      actor: cleanReviewer,
      nodeType: existing.nodeType,
      title: existing.title,
      body: existing.sanitizedBody,
      metadata: {
        promotedFromClientHash: existing.sourceClientHash,
        promotedFromNodeId: existing.sourceNodeId,
        proposalId: existing.proposalId,
        reviewer: cleanReviewer,
      },
    });
    const now = new Date().toISOString();
    const cleanNotes = sanitizeKgText(notes).cleanText;
    this.db
      .prepare(
        `UPDATE firm_proposals
         SET status = 'approved', reviewer = ?, decision_at = ?, decision_notes = ?, firm_node_id = ?
         WHERE proposal_id = ?`,
      )
      .run(cleanReviewer, now, cleanNotes, firmNode.id, proposalId);
    return { proposal: this.getProposal(proposalId), firmNode };
  }

  /** Rejects a pending firm-promotion proposal with reviewer attribution and notes. */
  rejectFirmPromotion(proposalId: string, reviewer: string, notes: string): FirmPromotionProposal {
    const cleanReviewer = assertHumanReviewer(reviewer);
    const cleanNotes = sanitizeKgText(notes).cleanText;
    if (cleanNotes === '') fail('INVALID_INPUT', 'rejection notes are required');
    const existing = this.getProposal(proposalId);
    if (existing.status !== 'pending') {
      fail('INVALID_INPUT', `proposal "${proposalId}" is already ${existing.status}`);
    }
    this.db
      .prepare(
        `UPDATE firm_proposals
         SET status = 'rejected', reviewer = ?, decision_at = ?, decision_notes = ?
         WHERE proposal_id = ?`,
      )
      .run(cleanReviewer, new Date().toISOString(), cleanNotes, proposalId);
    return this.getProposal(proposalId);
  }

  /** Looks up a proposal by ID or throws NOT_FOUND. */
  getProposal(proposalId: string): FirmPromotionProposal {
    const row = this.db
      .prepare('SELECT * FROM firm_proposals WHERE proposal_id = ?')
      .get(proposalId) as ProposalRow | undefined;
    if (row === undefined) fail('NOT_FOUND', `firm promotion proposal not found: "${proposalId}"`);
    return rowToProposal(row);
  }

  /** Lists firm-promotion proposals, optionally filtered by status. */
  listProposals(status?: FirmPromotionStatus): readonly FirmPromotionProposal[] {
    const rows =
      status === undefined
        ? this.db.prepare('SELECT * FROM firm_proposals ORDER BY proposed_at DESC').all()
        : this.db.prepare('SELECT * FROM firm_proposals WHERE status = ? ORDER BY proposed_at DESC').all(status);
    return rows.map(recToProposal);
  }

  /** Lists all promoted nodes stored in kg-firm. */
  listFirmNodes(): readonly KgNodeRecord[] {
    return this.firmAuthored.listNodes();
  }

  /** Verifies the SHA-256 hash chain of kg-firm. */
  verifyFirmChain(): KgChainVerification {
    return this.firmAuthored.verifyChain();
  }
}
