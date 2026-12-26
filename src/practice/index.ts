/** Public entry point for CPA Firm Practice Management: Deadlines, Extensions, Missing Docs & Portable E-Sign. */
export {
  PRACTICE_DEADLINES_SCHEMA,
  ESIGN_ENVELOPE_SCHEMA,
  ESIGN_STORE_SCHEMA,
  type EntityReturnType,
  type ExtensionFormType,
  type ReturnWorkflowStatus,
  type MissingDocumentItem,
  type ClientReturnDeadline,
  type PracticeDeadlinesState,
  type EsignDocumentKind,
  type EsignSignerRole,
  type EsignDocumentPacket,
  type EsignAttestation,
  type EsignEnvelope,
  type EsignVerifyResult,
  type EsignStoreState,
} from './types.ts';
export {
  isEntityReturnType,
  isReturnWorkflowStatus,
  isEsignDocumentKind,
  isEsignSignerRole,
  assertValidTaxYear,
  assertIsoDate,
  normalizeStateCode,
  computeStatutoryDates,
  type StatutoryDeadlineDates,
} from './statutory.ts';
export {
  loadPracticeDeadlines,
  listPermittedDeadlines,
  upsertClientDeadline,
  updateDeadlineStatus,
  addMissingDocument,
  markMissingDocumentReceived,
} from './deadlines.ts';
export {
  generateEsignKeyPair,
  loadEsignStore,
  listPermittedEsignEnvelopes,
  getPermittedEsignEnvelope,
  signEsignPacket,
  verifyEsignEnvelope,
} from './esign.ts';
export type {
  UpsertClientDeadlineInput,
  UpdateDeadlineStatusInput,
  AddMissingDocumentInput,
  MarkMissingDocumentInput,
  DeadlineMutationResult,
  PortableEsignKeyPair,
  SignEsignPacketInput,
  SignEsignPacketResult,
} from './inputs.ts';
