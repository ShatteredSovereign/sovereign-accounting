/**
 * PLUG Case 04 re-test: multi-lot 1099-DA/1099-B realization reports must not
 * drop sibling lots or suppress activity-CSV cash, and on-chain DEX/wallet
 * ledger CSVs must parse signed USDC cash.
 */
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/index.ts';
import { parseBankCsv } from '../../src/intake/bank-csv/parse.ts';
import { onchainCashCents } from '../../src/intake/onchain-ledger.ts';
import { intake } from '../../src/intake/index.ts';
import { ingestUniversalFile } from '../../src/intake/universal.ts';
import { importUploadedFile } from '../../src/ui/api-import.ts';
import { counterClock, tempDir } from '../helpers.ts';

function books() {
  const dir = tempDir();
  const b = Books.create(join(dir, 'books.sqlite'), { name: 'PLUG Case 04 Co. (SYNTHETIC)' }, { clock: counterClock() });
  b.addActor({ handle: 'sam', kind: 'human', displayName: 'Sam Test' });
  b.addActor({ handle: 'bot', kind: 'agent', displayName: 'Intake agent' });
  b.addAccount({ number: '1200', name: 'Brokerage cash', class: 'A' }, 'sam');
  b.addAccount({ number: '9999', name: 'Suspense', class: 'X' }, 'sam');
  const drop = join(dir, 'drop');
  mkdirSync(drop);
  return { b, drop };
}

function proposedCashCents(b: Books): bigint {
  return b.proposals('open').reduce((sum, p) => {
    const line = p.entry.lines.find((l) => l.account === '1200');
    return sum + BigInt(line?.amountCents ?? '0');
  }, 0n);
}

function activityNetCents(csv: string): bigint {
  return BigInt(parseBankCsv(Buffer.from(csv)).checks.netCents);
}

const COINBASE_ACTIVITY_HEADER =
  'txn_id,date,txn_type,asset,quantity,spot_price_usd,gross_usd,fee_usd,net_usd_cash_change,counterparty_or_address,notes';
const KRAKEN_ACTIVITY_HEADER = COINBASE_ACTIVITY_HEADER;
const FIDELITY_ACTIVITY_HEADER =
  'txn_id,date,account,action,symbol,quantity,price_usd,commission_fees_usd,net_cash_change_usd,notes';
const FORM_1099DA_HEADER =
  'sale_txn_id,digital_asset,units_sold,date_acquired,date_sold,holding_period,basis_reported_to_irs,net_proceeds_box_1f,cost_basis_box_1g';
const FORM_1099B_HEADER =
  'sale_txn_id,symbol,quantity,date_acquired,date_sold,term,basis_reported_to_irs,proceeds_box_1d,cost_basis_box_1e,wash_sale_disallowed_box_1g';

const MULTILOT_1099DA = [
  FORM_1099DA_HEADER,
  'cb26_eth_0708_s,ETH,1.00000000,2025-01-01,2026-07-08,LONG,Y,6264.40,5000.00',
  'cb26_eth_0708_s,ETH,0.20000000,2025-02-01,2026-07-08,LONG,Y,1252.88,1000.00',
  'cb26_eth_0708_s,ETH,0.20000000,2025-03-01,2026-07-08,LONG,Y,1252.88,1100.00',
  'cb26_eth_0708_s,ETH,0.20000000,2025-04-01,2026-07-08,LONG,Y,1252.88,1200.00',
  'cb26_eth_0708_s,ETH,0.15000000,2025-05-01,2026-07-08,LONG,Y,939.66,900.00',
].join('\n');

const COINBASE_2026_ACTIVITY = [
  COINBASE_ACTIVITY_HEADER,
  'cb26_open,2026-01-03,DEPOSIT,USD,0,1.00,63404.27,0.00,63404.27,SYNTHETIC DESK,opening cash to tie 74366.97',
  'cb26_eth_0708_s,2026-07-08,SELL,ETH,1.75000000,6264.40,10962.70,0.00,10962.70,SYNTHETIC DESK,eth sale settled in cash',
].join('\n');

const ONCHAIN_LEDGER = [
  'txn_id,date,onchain_action,asset,quantity,quote_currency,swap_principal_usdc,dex_lp_fee_usdc,paymaster_gas_fee_usdc,protocol_or_route,notes',
  'ldg25_01,2025-03-19,INBOUND_TRANSFER,BTC,0.4000,USD_PAR,0.00,0.00,0.00,"From Coinbase *CB01 -> bc1q74a9...",tx cold storage deposit',
  'ldg25_02,2025-04-02,INBOUND_TRANSFER,USDC,15000.0000,1.00,15000.00,0.00,0.00,From Coinbase *CB01,Seed Ledger USDC balance',
  'ldg25_dex_01_b,2025-04-15,UNISWAP_V3_BUY,LINK,300.0000,USDC,4260.00,12.78,1.42,Uniswap v3 Router (0x74a9...e31b),Total USDC spent incl fees = 4274.20',
  'ldg25_dex_01_s,2025-05-28,UNISWAP_V3_SELL,LINK,300.0000,USDC,4794.00,14.38,1.57,Uniswap v3 Router (0x74a9...e31b),Net USDC received after fees = 4778.05',
  'ldg25_out,2025-06-01,OUTBOUND_TRANSFER,USDC,100.0000,USDC,100.00,0.00,1.10,To Coinbase *CB01,wallet send',
  'ldg25_swap_out,2025-06-02,SWAP_OUT,UNI,10.0000,USDC,50.00,0.15,0.20,Uniswap v3 Router,swap out',
  'ldg25_swap_in,2025-06-03,SWAP_IN,USDC,40.0000,USDC,40.00,0.12,0.18,Uniswap v3 Router,swap in',
].join('\n');

function pairCsv(activityHeader: string, activityRows: readonly string[], formHeader: string, formRows: readonly string[]) {
  return {
    activity: [activityHeader, ...activityRows].join('\n'),
    form: [formHeader, ...formRows].join('\n'),
  };
}

describe('multi-lot 1099-DA lots stay distinct and do not suppress Coinbase cash', () => {
  it('keeps every tax lot that shares one sale id', () => {
    const st = parseBankCsv(Buffer.from(MULTILOT_1099DA));
    assert.equal(st.realization, true);
    assert.equal(st.rows.length, 5);
    assert.equal(new Set(st.rows.map((r) => r.externalId)).size, 5);
    assert.equal(st.rows.reduce((sum, r) => sum + r.amountCents, 0n), 1_096_270n);
    assert.equal(st.rows[0]?.amountCents, 626_440n);
  });

  it('ingesting the 1099-DA first still proposes the full $10,962.70 activity sale and ties Coinbase 2026 cash', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'coinbase_1099da_2026.csv'), MULTILOT_1099DA);
    writeFileSync(join(drop, 'coinbase_2026_activity.csv'), COINBASE_2026_ACTIVITY);
    const items = intake(b, drop, { by: 'bot', bankAccount: '1200', offsetAccount: '9999' });
    const lots = items.find((item) => item.path === 'coinbase_1099da_2026.csv');
    const cashFile = items.find((item) => item.path === 'coinbase_2026_activity.csv');
    assert.equal(lots?.statement?.rows.length, 5);
    assert.equal(lots?.proposals, null);
    assert.match(lots?.notes.join('\n') ?? '', /tax lot/);
    assert.equal(cashFile?.statement?.rows.length, 2);
    assert.equal(b.proposals('open').some((p) => p.entry.memo.includes('eth sale settled')), true);
    const sale = b.proposals('open').find((p) => p.entry.memo.includes('eth sale settled'));
    assert.equal(sale?.entry.lines.find((l) => l.account === '1200')?.amountCents, '1096270');
    assert.equal(proposedCashCents(b), 7_436_697n);
    assert.equal(proposedCashCents(b) - activityNetCents(COINBASE_2026_ACTIVITY), 0n);
  });

  it('ingesting the activity CSV first still keeps the $10,962.70 sale after the 1099-DA', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'a_coinbase_2026_activity.csv'), COINBASE_2026_ACTIVITY);
    writeFileSync(join(drop, 'z_coinbase_1099da_2026.csv'), MULTILOT_1099DA);
    intake(b, drop, { by: 'bot', bankAccount: '1200', offsetAccount: '9999' });
    assert.equal(proposedCashCents(b), 7_436_697n);
    assert.equal(b.proposals('open').length, 2);
  });
});

describe('1099-B realization reports coexist with Fidelity activity cash', () => {
  const fidelity = pairCsv(
    FIDELITY_ACTIVITY_HEADER,
    [
      'fd_tax_buy,2026-01-03,TAXABLE,BUY,SYN,10,12.50,0.00,-125.00,synthetic fidelity buy',
      'fd_tax_sale,2026-01-07,TAXABLE,SELL,SYN,4,13.00,0.00,52.00,synthetic fidelity sell',
    ],
    FORM_1099B_HEADER,
    [
      'fd_tax_sale,SYN,2,2025-02-01,2026-01-07,SHORT,Y,26.00,25.00,0.00',
      'fd_tax_sale,SYN,2,2025-06-01,2026-01-07,SHORT,Y,26.00,24.00,0.00',
    ],
  );

  it('keeps both 1099-B lots and the Fidelity sale cash row', () => {
    const lots = parseBankCsv(Buffer.from(fidelity.form));
    assert.equal(lots.rows.length, 2);
    assert.equal(new Set(lots.rows.map((r) => r.externalId)).size, 2);
    const { b, drop } = books();
    writeFileSync(join(drop, 'fidelity_1099b.csv'), fidelity.form);
    writeFileSync(join(drop, 'fidelity_taxable_activity.csv'), fidelity.activity);
    intake(b, drop, { by: 'bot', bankAccount: '1200', offsetAccount: '9999' });
    assert.equal(b.proposals('open').length, 2);
    assert.equal(proposedCashCents(b), activityNetCents(fidelity.activity));
    assert.equal(proposedCashCents(b) - activityNetCents(fidelity.activity), 0n);
  });
});

describe('Case 04 cash accounts tie to $0.00 with activity CSVs plus 1099 reports', () => {
  const cases = [
    {
      name: 'Fidelity taxable 2025',
      expected: 8_060_923n,
      files: pairCsv(
        FIDELITY_ACTIVITY_HEADER,
        [
          'fd_tx_25_in,2025-03-01,TAXABLE,DEPOSIT,USD,0,1.00,0.00,80557.23,synthetic taxable deposit',
          'fd_tx_25_s,2025-06-15,TAXABLE,SELL,SYN,4,13.00,0.00,52.00,synthetic taxable sale',
        ],
        FORM_1099B_HEADER,
        ['fd_tx_25_s,SYN,4,2024-02-01,2025-06-15,LONG,Y,52.00,50.00,0.00'],
      ),
    },
    {
      name: 'Fidelity taxable 2026',
      expected: 12_677_159n,
      files: pairCsv(
        FIDELITY_ACTIVITY_HEADER,
        [
          'fd_tx_26_in,2026-02-01,TAXABLE,DEPOSIT,USD,0,1.00,0.00,126719.59,synthetic taxable deposit',
          'fd_tx_26_s,2026-08-01,TAXABLE,SELL,SYN,4,13.00,0.00,52.00,synthetic taxable sale',
        ],
        FORM_1099B_HEADER,
        [
          'fd_tx_26_s,SYN,2,2025-01-01,2026-08-01,LONG,Y,26.00,20.00,0.00',
          'fd_tx_26_s,SYN,2,2025-07-01,2026-08-01,LONG,Y,26.00,21.00,0.00',
        ],
      ),
    },
    {
      name: 'Fidelity Roth 2025',
      expected: 204_839n,
      files: pairCsv(
        FIDELITY_ACTIVITY_HEADER,
        [
          'fd_roth_25_in,2025-04-01,ROTH,DEPOSIT,USD,0,1.00,0.00,1996.39,synthetic roth deposit',
          'fd_roth_25_s,2025-09-01,ROTH,SELL,SYN,4,13.00,0.00,52.00,synthetic roth sale',
        ],
        FORM_1099B_HEADER,
        ['fd_roth_25_s,SYN,4,2024-03-01,2025-09-01,LONG,Y,52.00,48.00,0.00'],
      ),
    },
    {
      name: 'Fidelity Roth 2026',
      expected: 277_358n,
      files: pairCsv(
        FIDELITY_ACTIVITY_HEADER,
        [
          'fd_roth_26_in,2026-04-01,ROTH,DEPOSIT,USD,0,1.00,0.00,2721.58,synthetic roth deposit',
          'fd_roth_26_s,2026-09-01,ROTH,SELL,SYN,4,13.00,0.00,52.00,synthetic roth sale',
        ],
        FORM_1099B_HEADER,
        ['fd_roth_26_s,SYN,4,2025-03-01,2026-09-01,LONG,Y,52.00,48.00,0.00'],
      ),
    },
    {
      name: 'Kraken 2025',
      expected: 1_101_755n,
      files: pairCsv(
        KRAKEN_ACTIVITY_HEADER,
        [
          'kr25_in,2025-02-01,DEPOSIT,USD,0,1.00,10833.55,0.00,10833.55,SYNTHETIC DESK,synthetic kraken deposit',
          'kr25_s,2025-11-02,SELL,ETH,0.10000000,1840.00,184.00,0.00,184.00,SYNTHETIC DESK,synthetic kraken sale',
        ],
        FORM_1099DA_HEADER,
        ['kr25_s,ETH,0.10000000,2024-05-01,2025-11-02,LONG,Y,184.00,150.00'],
      ),
    },
    {
      name: 'Kraken 2026',
      expected: 2_720_194n,
      files: pairCsv(
        KRAKEN_ACTIVITY_HEADER,
        [
          'kr26_in,2026-02-01,DEPOSIT,USD,0,1.00,27017.94,0.00,27017.94,SYNTHETIC DESK,synthetic kraken deposit',
          'kr26_s,2026-11-02,SELL,ETH,0.10000000,1840.00,184.00,0.00,184.00,SYNTHETIC DESK,synthetic kraken sale',
        ],
        FORM_1099DA_HEADER,
        [
          'kr26_s,ETH,0.04000000,2025-01-01,2026-11-02,LONG,Y,73.60,60.00',
          'kr26_s,ETH,0.06000000,2025-08-01,2026-11-02,LONG,Y,110.40,90.00',
        ],
      ),
    },
    {
      name: 'Coinbase 2025',
      expected: 3_993_557n,
      files: pairCsv(
        COINBASE_ACTIVITY_HEADER,
        [
          'cb25_in,2025-02-01,DEPOSIT,USD,0,1.00,39752.37,0.00,39752.37,SYNTHETIC DESK,synthetic coinbase deposit',
          'cb25_s,2025-10-10,SELL,BTC,0.00400000,45800.00,183.20,0.00,183.20,SYNTHETIC DESK,synthetic coinbase sale',
        ],
        FORM_1099DA_HEADER,
        ['cb25_s,BTC,0.00400000,2024-06-01,2025-10-10,LONG,Y,183.20,180.00'],
      ),
    },
    {
      name: 'Coinbase 2026',
      expected: 7_436_697n,
      files: { activity: COINBASE_2026_ACTIVITY, form: MULTILOT_1099DA },
    },
  ] as const;

  for (const row of cases) {
    it(`${row.name} activity cash plus 1099 lots ties to $0.00`, () => {
      assert.equal(activityNetCents(row.files.activity), row.expected);
      const { b, drop } = books();
      writeFileSync(join(drop, 'activity.csv'), row.files.activity);
      writeFileSync(join(drop, 'realization.csv'), row.files.form);
      intake(b, drop, { by: 'bot', bankAccount: '1200', offsetAccount: '9999' });
      assert.equal(proposedCashCents(b), row.expected);
      assert.equal(proposedCashCents(b) - row.expected, 0n);
    });
  }
});

describe('on-chain DEX and wallet ledger CSV intake', () => {
  it('computes signed USDC cash from principal and fees', () => {
    assert.equal(onchainCashCents('UNISWAP_V3_BUY', '4260.00', '12.78', '1.42'), -427_420n);
    assert.equal(onchainCashCents('UNISWAP_V3_SELL', '4794.00', '14.38', '1.57'), 477_805n);
    assert.equal(onchainCashCents('INBOUND_TRANSFER', '15000.00', '0.00', '0.00'), 1_500_000n);
    assert.equal(onchainCashCents('INBOUND_TRANSFER', '0.00', '0.00', '0.00'), 0n);
    assert.equal(onchainCashCents('OUTBOUND_TRANSFER', '100.00', '0.00', '1.10'), -10_110n);
    assert.equal(onchainCashCents('SWAP_OUT', '50.00', '0.15', '0.20'), -5_035n);
    assert.equal(onchainCashCents('SWAP_IN', '40.00', '0.12', '0.18'), 3_970n);
  });

  it('reads the Case 04 on-chain ledger and skips zero-USDC BTC transfers without crashing', () => {
    const st = parseBankCsv(Buffer.from(ONCHAIN_LEDGER));
    assert.equal(st.label, 'Generic on-chain CSV');
    assert.equal(st.errors.length, 0, JSON.stringify(st.errors));
    assert.equal(st.skipped.some((s) => s.message === 'zero amount'), true);
    assert.equal(st.rows.length, 6);
    assert.equal(st.rows[0]?.externalId, 'ldg25_02');
    assert.equal(st.rows[0]?.amountCents, 1_500_000n);
    assert.equal(st.rows[1]?.amountCents, -427_420n);
    assert.equal(st.rows[2]?.amountCents, 477_805n);
    assert.match(st.rows[1]?.description ?? '', /onchain action UNISWAP_V3_BUY/);
    assert.match(st.rows[1]?.description ?? '', /asset LINK/);
    assert.match(st.rows[1]?.description ?? '', /quantity 300.0000/);
    assert.match(st.rows[1]?.description ?? '', /protocol or route Uniswap v3 Router/);
    assert.match(st.rows[1]?.description ?? '', /Total USDC spent incl fees/);
  });

  it('sa intake proposes on-chain USDC rows and stores the BTC transfer as a skipped zero-cash line', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, '2025_2026_ledger_0x74a9_onchain.csv'), ONCHAIN_LEDGER);
    const [item] = intake(b, drop, { by: 'bot', bankAccount: '1200', offsetAccount: '9999' });
    assert.equal(item?.statement?.rows.length, 6);
    assert.equal(b.proposals('open').length, 6);
    assert.equal(proposedCashCents(b), 1_500_000n - 427_420n + 477_805n - 10_110n - 5_035n + 3_970n);
  });

  it('stores a 1099-DA without proposing cash when accounts are omitted', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'coinbase_1099da_2026.csv'), MULTILOT_1099DA);
    const [item] = intake(b, drop, { by: 'bot' });
    assert.equal(item?.statement?.rows.length, 5);
    assert.equal(item?.proposals, null);
    assert.match(item?.notes.join('\n') ?? '', /tax lot/);
    assert.equal(b.proposals('open').length, 0);
  });

  it('treats blank on-chain fee cells as zero and refuses a blank action', () => {
    assert.equal(onchainCashCents('BUY', '10.00', '', ''), -1_000n);
    assert.throws(() => onchainCashCents('  ', '10.00', '0.00', '0.00'), /no action/);
  });

  it('does not turn 1099-DA lots into UI or universal cash transactions', async () => {
    const uni = await ingestUniversalFile(new TextEncoder().encode(MULTILOT_1099DA), 'coinbase_1099da_2026.csv');
    assert.equal(uni.bankTransactions.length, 0);
    const { b, drop } = books();
    const imported = await importUploadedFile(b, {
      rootDir: drop,
      filename: 'coinbase_1099da_2026.csv',
      rawBytes: Buffer.from(MULTILOT_1099DA),
      bankAccount: '1200',
      kind: 'csv',
      booksPath: join(drop, '..', 'books.sqlite'),
    });
    assert.equal(imported.proposedIds.length, 0);
  });

  it('refuses an unknown on-chain action so a cash row cannot disappear quietly', () => {
    const csv = [
      'txn_id,date,onchain_action,asset,quantity,quote_currency,swap_principal_usdc,dex_lp_fee_usdc,paymaster_gas_fee_usdc,protocol_or_route,notes',
      'ldg_bad,2025-04-02,AIRDROP,USDC,1.0000,USDC,1.00,0.00,0.00,unknown,mystery',
    ].join('\n');
    const st = parseBankCsv(Buffer.from(csv));
    assert.equal(st.errorCount, 1);
    assert.match(st.errors[0]?.message ?? '', /unknown on-chain action/);
  });
});
