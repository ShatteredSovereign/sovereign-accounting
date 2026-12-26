/**
 * Merchant Payout Gross-Up (Stripe / Square / Shopify) engine.
 * Verifies gross - fee - refund - chargeback === netDeposit and emits balanced JEs
 * so gross receipts are never understated by net-deposit posting.
 */
import { fail } from '../core/errors.ts';
import { assertCents } from '../core/money.ts';
import type {
  MerchantAccountMap,
  MerchantGrossUpInput,
  MerchantGrossUpResult,
  MerchantPayoutRow,
  MerchantProvider,
  ScheduleJeLine,
  ScheduleJeProposal,
} from './types.ts';
import {
  assertIsoDate,
  assertNonEmptyStr,
  assertNonNegCents,
  buildBalancedJe,
  parseCentsInput,
} from './validate.ts';

const VALID_PROVIDERS = new Set<string>(['stripe', 'square', 'shopify', 'other']);
const CSV_MIN_LINES = 2;
const CSV_EXPECTED_COLS = 7;

interface ResolvedAccounts {
  readonly clearing: string;
  readonly revenue: string;
  readonly fee: string;
  readonly refund: string;
  readonly chargeback: string;
}

function resolveAccounts(map: MerchantAccountMap | undefined): ResolvedAccounts {
  return {
    clearing: map?.clearingAccount ?? '1050',
    revenue: map?.revenueAccount ?? '4000',
    fee: map?.feeAccount ?? '6150',
    refund: map?.refundAccount ?? '4090',
    chargeback: map?.chargebackAccount ?? '6160',
  };
}

function validateAndBuildRowJe(
  provider: MerchantProvider,
  row: MerchantPayoutRow,
  accts: ResolvedAccounts,
): ScheduleJeProposal {
  const id = assertNonEmptyStr(row.id, 'row.id');
  const payoutDate = assertIsoDate(row.payoutDate, 'row.payoutDate');
  const gross = assertNonNegCents(row.grossCents, 'row.grossCents');
  const fee = assertNonNegCents(row.feeCents, 'row.feeCents');
  const refund = assertNonNegCents(row.refundCents, 'row.refundCents');
  const chargeback = assertNonNegCents(row.chargebackCents, 'row.chargebackCents');
  const net = assertCents(row.netDepositCents, 'row.netDepositCents');

  const expectedNet = gross - fee - refund - chargeback;
  if (expectedNet !== net) {
    fail(
      'UNBALANCED',
      `Merchant payout ${id} out of balance: expected netDeposit ${expectedNet}, got ${net}`,
    );
  }
  const lines: ScheduleJeLine[] = [
    { account: accts.clearing, amountCents: net, memo: `${provider} net payout ${id}` },
    { account: accts.fee, amountCents: fee, memo: `${provider} processing fee ${id}` },
    { account: accts.refund, amountCents: refund, memo: `${provider} refunds ${id}` },
    { account: accts.chargeback, amountCents: chargeback, memo: `${provider} chargebacks ${id}` },
    { account: accts.revenue, amountCents: -gross, memo: `${provider} gross sales ${id}` },
  ];
  const memo = row.memo ?? `Merchant payout gross-up (${provider} ${id})`;
  return buildBalancedJe(memo, payoutDate, lines);
}

/** Validates merchant payout rows and generates balanced gross-up JE proposals. */
export function computeMerchantGrossUp(input: MerchantGrossUpInput): MerchantGrossUpResult {
  if (!VALID_PROVIDERS.has(input.provider)) {
    fail('INVALID_INPUT', `Unsupported merchant provider: ${String(input.provider)}`);
  }
  if (input.rows.length === 0) {
    fail('INVALID_INPUT', 'Merchant gross-up requires at least one payout row');
  }
  const accts = resolveAccounts(input.accounts);
  let totalGross = 0n;
  let totalFee = 0n;
  let totalRefund = 0n;
  let totalChargeback = 0n;
  let totalNet = 0n;
  const proposals: ScheduleJeProposal[] = [];

  for (const row of input.rows) {
    proposals.push(validateAndBuildRowJe(input.provider, row, accts));
    totalGross += row.grossCents;
    totalFee += row.feeCents;
    totalRefund += row.refundCents;
    totalChargeback += row.chargebackCents;
    totalNet += row.netDepositCents;
  }

  return {
    provider: input.provider,
    rowCount: input.rows.length,
    totalGrossCents: totalGross,
    totalFeeCents: totalFee,
    totalRefundCents: totalRefund,
    totalChargebackCents: totalChargeback,
    totalNetDepositCents: totalNet,
    proposals,
  };
}

/** Parses simple CSV rows (id,payoutDate,grossCents,feeCents,refundCents,chargebackCents,netDepositCents). */
export function parseMerchantPayoutCsv(csvText: string): MerchantPayoutRow[] {
  const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length < CSV_MIN_LINES) {
    fail('INVALID_INPUT', 'Merchant payout CSV must include header and at least one row');
  }
  const rows: MerchantPayoutRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const cols = line.split(',').map((c) => c.trim());
    if (cols.length < CSV_EXPECTED_COLS) {
      fail('INVALID_INPUT', `CSV line ${i + 1} expected 7 columns`);
    }
    rows.push({
      id: cols[0] ?? '',
      payoutDate: cols[1] ?? '',
      grossCents: parseCentsInput(cols[2], 'grossCents'),
      feeCents: parseCentsInput(cols[3], 'feeCents'),
      refundCents: parseCentsInput(cols[4], 'refundCents'),
      chargebackCents: parseCentsInput(cols[5], 'chargebackCents'),
      netDepositCents: parseCentsInput(cols[6], 'netDepositCents'),
    });
  }
  return rows;
}
