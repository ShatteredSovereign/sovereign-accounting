/**
 * Root package export (`import "sovereign-accounting"`).
 * Re-exports the zero-dependency core bookkeeping API and the Portable Exchange surface.
 */
export { Books } from './core/books.ts';
export type { Account, Actor, BooksOptions, EntryDraft, Extraction, PostedEntry, Proposal, Signoff, SourceDoc } from './core/books.ts';
export { SaError, type ErrorCode } from './core/errors.ts';
export { formatMoney, MAX_ABS_CENTS, parseMoney } from './core/money.ts';
export {
  FORM_1099_MISC_BOX10_THRESHOLD_CENTS,
  FORM_1099_THRESHOLD_CENTS_TY2025,
  FORM_1099_THRESHOLD_CENTS_TY2026,
  backupWithholdingCentsFor,
  corpExemptionApplies,
  evaluate1099Filing,
  evaluate1099FromPayments,
  classifyPaymentRail,
  is1099kPaymentRail,
  partition1099Payments,
  form1099MiscBox10ThresholdCents,
  form1099MiscGeneralThresholdCents,
  form1099NecThresholdCents,
  meets1099Threshold,
  type Form1099EntityType,
  type Form1099FilingInput,
  type Form1099FilingResult,
  type Form1099PaymentCategory,
  type Form1099PaymentRail,
  type Form1099PaymentLine,
  type Form1099PaymentsInput,
} from './core/form-1099.ts';
export {
  FORM_1099_DIV_THRESHOLD_CENTS,
  evaluate1099DivAep,
  type Form1099DivAepInput,
  type Form1099DivAepResult,
} from './core/form-1099-div.ts';
export { evaluate1099Compliance, type Vendor1099ComplianceRow, type VendorProfile } from './core/subledgers.ts';
export { periodTrialBalance } from './core/reports.ts';
export {
  EXCHANGE_FORMAT,
  EXCHANGE_PRODUCER_APP,
  EXCHANGE_SCHEMA_MAJOR,
  EXCHANGE_SCHEMA_MINOR,
  MAX_EXCHANGE_CHARS,
  booksToExchangeInput,
  computeIntegrity,
  exportClientBooksHandoff,
  exportCpaAjeReturn,
  importClientBooksHandoff,
  importCpaAjeReturn,
  serializeExchange,
  type BooksExchangeInput,
  type ClientBooksHandoffInput,
  type CpaAjeReturnInput,
  type ExchangeAccount,
  type ExchangeAccountClass,
  type ExchangeAccountInput,
  type ExchangeCore,
  type ExchangeHeaderInput,
  type ExchangeJournalEntry,
  type ExchangeJournalEntryInput,
  type ExchangeJson,
  type ExchangeKind,
  type ExchangeLine,
  type ExchangeLineInput,
  type ExchangeNormalSide,
  type ExchangeTrialBalance,
  type ExchangeTrialBalanceRow,
  type ExchangeUnknownFields,
  type ImportAjeOptions,
  type ImportHandoffOptions,
  type ImportedAjeReturn,
  type ImportedHandoff,
  type PriorYearLock,
  type SovereignExchangeEnvelope,
} from './exchange/index.ts';
