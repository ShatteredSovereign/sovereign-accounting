/**
 * Proforma-driven Annual Client Organizer (sovereign.client-organizer.v1).
 * Auto-populates from sovereign.proforma.v1 so clients confirm changes and check off
 * missing documents rather than filling out a blank 40-page packet.
 */
import { canonicalize, type Json } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import type { WorkspaceTier } from '../templates/coa-templates.ts';
import { verifyProformaIntegrity, type ProformaPackage } from './proforma.ts';

/** Versioned schema identifier for client organizer packets. */
export const ORGANIZER_SCHEMA_VERSION = 'sovereign.client-organizer.v1' as const;

/** Tracking state for an expected annual client tax/source document. */
export type OrganizerDocStatus = 'missing' | 'received' | 'not-applicable';

/** Client response state for a structured organizer confirmation question. */
export type OrganizerAnswer = 'yes' | 'no' | 'unsure' | null;

/** One expected annual source document seeded from prior-year proforma shells. */
export interface OrganizerDocumentItem {
  readonly id: string;
  readonly formType: string;
  readonly payerName: string;
  readonly priorReference: string;
  readonly status: OrganizerDocStatus;
  readonly receivedAt: string | null;
  readonly notes: string;
}

/** One structured annual confirmation question for the client. */
export interface OrganizerQuestion {
  readonly id: string;
  readonly section: 'profile' | 'accounts' | 'assets' | 'compliance' | 'planning';
  readonly prompt: string;
  readonly priorContext: string;
  readonly answer: OrganizerAnswer;
  readonly notes: string;
}

/** Complete portable Annual Client Organizer packet with canonical SHA-256 digest. */
export interface ClientOrganizerPacket {
  readonly schemaVersion: typeof ORGANIZER_SCHEMA_VERSION;
  readonly clientId: string;
  readonly clientName: string;
  readonly tier: WorkspaceTier;
  readonly priorYear: number;
  readonly taxYear: number;
  readonly generatedAt: string;
  readonly proformaSha256: string;
  readonly priorAccountCount: number;
  readonly documents: readonly OrganizerDocumentItem[];
  readonly questions: readonly OrganizerQuestion[];
  readonly organizerSha256: string;
}

/** Readiness summary computed from a ClientOrganizerPacket. */
export interface OrganizerStatusSummary {
  readonly clientName: string;
  readonly taxYear: number;
  readonly totalDocs: number;
  readonly receivedDocs: number;
  readonly missingDocs: number;
  readonly naDocs: number;
  readonly answeredQuestions: number;
  readonly totalQuestions: number;
  readonly readyForPrep: boolean;
}

const VALID_DOC_STATUSES: ReadonlySet<string> = new Set(['missing', 'received', 'not-applicable']);

function computeOrganizerDigest(body: Omit<ClientOrganizerPacket, 'organizerSha256'>): string {
  const payload = JSON.parse(JSON.stringify(body)) as Json;
  return toHex(sha256(canonicalize(payload)));
}

function buildDocumentsFromProforma(proforma: ProformaPackage): readonly OrganizerDocumentItem[] {
  const expectedShells = proforma.payerShells.filter((s) => s.expectedInCurrentYear);
  const docs: OrganizerDocumentItem[] = expectedShells.map((shell, idx) => ({
    id: `DOC-${String(idx + 1).padStart(3, '0')}`,
    formType: shell.kind,
    payerName: shell.payerName,
    priorReference:
      shell.tinLast4 === null || shell.tinLast4 === ''
        ? `Prior year ${String(proforma.priorYear)} (${shell.priorAmount})`
        : `TIN ***-${shell.tinLast4} (${shell.priorAmount})`,
    status: 'missing',
    receivedAt: null,
    notes: '',
  }));
  for (const cf of proforma.carryforwardSchedules) {
    docs.push({
      id: `DOC-${String(docs.length + 1).padStart(3, '0')}`,
      formType: `Carryforward (${cf.kind})`,
      payerName: cf.scheduleId,
      priorReference: `Prior ending: ${cf.priorEnding}`,
      status: 'missing',
      receivedAt: null,
      notes: cf.description,
    });
  }
  return docs;
}

function makeQuestion(
  id: string,
  section: OrganizerQuestion['section'],
  prompt: string,
  priorContext: string,
): OrganizerQuestion {
  return { id, section, prompt, priorContext, answer: null, notes: '' };
}

function buildStandardQuestions(proforma: ProformaPackage, taxYear: number): readonly OrganizerQuestion[] {
  const yr = String(taxYear);
  const py = String(proforma.priorYear);
  return [
    makeQuestion('Q-01', 'profile', `Did legal name, address, filing status, or ownership percentages change in ${yr}?`, `Prior year (${py}) entity: ${proforma.clientName} (${proforma.tier})`),
    makeQuestion('Q-02', 'accounts', `Did you open or close any bank, credit card, or brokerage accounts in ${yr}?`, `${String(proforma.accounts.length)} prior-year ledger accounts on file`),
    makeQuestion('Q-03', 'assets', `Did you buy, sell, or dispose of any equipment, vehicles, real estate, or investments in ${yr}?`, `Review prior carryforwards (${String(proforma.carryforwardSchedules.length)} on file)`),
    makeQuestion('Q-04', 'compliance', `Did you hold any foreign financial accounts (FBAR/Form 8938) or receive/dispose of digital assets in ${yr}?`, 'Annual mandatory federal compliance confirmation'),
    makeQuestion('Q-05', 'planning', `Did you make estimated tax payments, retirement (SEP/Solo 401k/IRA), or HSA contributions for ${yr}?`, 'Confirm dates and exact amounts for safe-harbor and deduction tie-out'),
  ];
}

/** Generates a deterministic, SHA-256 verified Annual Client Organizer from sovereign.proforma.v1. */
export function generateClientOrganizer(
  proforma: ProformaPackage,
  options: { readonly taxYear?: number; readonly generatedAt?: string } = {},
): ClientOrganizerPacket {
  if (!verifyProformaIntegrity(proforma)) {
    fail('CONFLICT', 'cannot generate client organizer: proforma package failed integrity verification');
  }
  const taxYear = options.taxYear ?? proforma.priorYear + 1;
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const body: Omit<ClientOrganizerPacket, 'organizerSha256'> = {
    schemaVersion: ORGANIZER_SCHEMA_VERSION,
    clientId: proforma.clientId,
    clientName: proforma.clientName,
    tier: proforma.tier,
    priorYear: proforma.priorYear,
    taxYear,
    generatedAt,
    proformaSha256: proforma.integrity.payloadSha256,
    priorAccountCount: proforma.accounts.length,
    documents: buildDocumentsFromProforma(proforma),
    questions: buildStandardQuestions(proforma, taxYear),
  };
  return { ...body, organizerSha256: computeOrganizerDigest(body) };
}

/** Verifies the canonical SHA-256 integrity digest of a ClientOrganizerPacket. */
export function verifyOrganizerIntegrity(packet: ClientOrganizerPacket): boolean {
  const { organizerSha256, ...body } = packet;
  return computeOrganizerDigest(body) === organizerSha256;
}

/** Input payload for updating a document's received/missing status in an organizer. */
export interface OrganizerDocUpdate {
  readonly docId: string;
  readonly status: OrganizerDocStatus;
  readonly notes?: string;
  readonly receivedAt?: string;
}

function applyDocUpdate(d: OrganizerDocumentItem, update: OrganizerDocUpdate): OrganizerDocumentItem {
  if (d.id !== update.docId) return d;
  const receivedAt = update.status === 'received' ? (update.receivedAt ?? new Date().toISOString()) : null;
  return { ...d, status: update.status, receivedAt, notes: update.notes ?? d.notes };
}

/** Returns a new ClientOrganizerPacket with one expected document's status updated. */
export function updateOrganizerDocumentStatus(
  packet: ClientOrganizerPacket,
  update: OrganizerDocUpdate,
): ClientOrganizerPacket {
  if (!VALID_DOC_STATUSES.has(update.status)) fail('INVALID_INPUT', `invalid organizer document status: "${update.status}"`);
  if (!packet.documents.some((d) => d.id === update.docId)) fail('NOT_FOUND', `organizer document not found: "${update.docId}"`);
  const documents = packet.documents.map((d) => applyDocUpdate(d, update));
  const body: Omit<ClientOrganizerPacket, 'organizerSha256'> = {
    schemaVersion: packet.schemaVersion,
    clientId: packet.clientId,
    clientName: packet.clientName,
    tier: packet.tier,
    priorYear: packet.priorYear,
    taxYear: packet.taxYear,
    generatedAt: packet.generatedAt,
    proformaSha256: packet.proformaSha256,
    priorAccountCount: packet.priorAccountCount,
    documents,
    questions: packet.questions,
  };
  return { ...body, organizerSha256: computeOrganizerDigest(body) };
}

/** Computes missing-document and questionnaire completion counts for a ClientOrganizerPacket. */
export function summarizeOrganizerStatus(packet: ClientOrganizerPacket): OrganizerStatusSummary {
  let receivedDocs = 0;
  let missingDocs = 0;
  let naDocs = 0;
  for (const d of packet.documents) {
    if (d.status === 'received') receivedDocs += 1;
    else if (d.status === 'not-applicable') naDocs += 1;
    else missingDocs += 1;
  }
  const answeredQuestions = packet.questions.filter((q) => q.answer !== null).length;
  return {
    clientName: packet.clientName,
    taxYear: packet.taxYear,
    totalDocs: packet.documents.length,
    receivedDocs,
    missingDocs,
    naDocs,
    answeredQuestions,
    totalQuestions: packet.questions.length,
    readyForPrep: missingDocs === 0 && answeredQuestions === packet.questions.length,
  };
}
