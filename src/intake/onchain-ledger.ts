/**
 * On-chain DEX and wallet ledger CSVs. Cash is the signed USDC movement after
 * swap principal, LP fees, and paymaster gas; coin quantity stays in the memo.
 */
import { fail } from '../core/errors.ts';
import { parseBankAmount } from './bank-csv/amount.ts';

const ONCHAIN_MARKERS = [
  'onchain action', 'swap principal usdc', 'dex lp fee usdc', 'paymaster gas fee usdc',
] as const;

/** True when headers are an on-chain wallet or DEX ledger export. */
export function looksLikeOnchainHeaders(names: readonly string[]): boolean {
  return ONCHAIN_MARKERS.every((m) => names.includes(m));
}

function centsOrZero(cell: string): bigint {
  const parsed = parseBankAmount(cell);
  if (parsed === null) return 0n;
  return parsed < 0n ? -parsed : parsed;
}

function actionKey(action: string): string {
  return action.trim().toUpperCase();
}

function isInbound(action: string): boolean {
  return action.includes('INBOUND');
}

function isOutflow(action: string): boolean {
  return action.includes('OUTBOUND') || action.includes('SWAP_OUT') || action.includes('BUY');
}

function isInflow(action: string): boolean {
  return action.includes('SWAP_IN') || action.includes('SELL');
}

/**
 * Signed USDC cents for one on-chain row. Positive is money into the wallet.
 * Zero-USDC transfers (cold-storage BTC, for example) return 0 so the CSV
 * reader can skip them without treating the file as unreadable.
 */
export function onchainCashCents(
  action: string,
  principalCell: string,
  lpFeeCell: string,
  gasFeeCell: string,
): bigint {
  const key = actionKey(action);
  if (key === '') fail('INVALID_INPUT', 'on-chain row has no action');
  const principal = centsOrZero(principalCell);
  const lpFee = centsOrZero(lpFeeCell);
  const gasFee = centsOrZero(gasFeeCell);
  if (isInbound(key)) return principal;
  if (isOutflow(key)) return -(principal + lpFee + gasFee);
  if (isInflow(key)) return principal - lpFee - gasFee;
  return fail('INVALID_INPUT', 'unknown on-chain action ' + JSON.stringify(action.trim()));
}
