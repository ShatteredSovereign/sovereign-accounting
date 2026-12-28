/** Public API of the deterministic zero-LLM categorization and split-transaction rules engine. */
export {
  FULL_SPLIT_BPS,
  allocateSplitCents,
  categorizeTransaction,
  validateCategorizationRule,
  type AllocatedLeg,
  type CategorizationResult,
  type CategorizationRule,
  type CategorizeTxInput,
  type FlowDirection,
  type SplitLegSpec,
} from './categorization.ts';
export { BANK_IMPORT_FALLBACK_ACCOUNT, FIXED_ASSET_CAPITALIZATION_CENTS, buildBankImportRules, ensureBankImportFallback } from './bank-import-rules.ts';
