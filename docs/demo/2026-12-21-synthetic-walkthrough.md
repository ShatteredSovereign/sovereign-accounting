# Synthetic walkthrough: one quarter of books for a made-up shop

Date: 2026-12-21. Tool: `sovereign-accounting` (`sa`) at this commit. Data: 100% synthetic.

Everything below is the captured output of one real run of [`examples/synthetic-small-business/run.mjs`](../../examples/synthetic-small-business/run.mjs). The business, "Pelican Demo Fabrication LLC (SYNTHETIC)", does not exist. No real person, company, account number or tax identifier is in the data, and `npm run data-guard` plus a test check that on every build. Nothing was edited by hand after the run; the numbers are what the books produced.

![Terminal demo](../demo.gif)

## Run it yourself

```sh
git clone https://github.com/ShatteredSovereign/sovereign-accounting.git
cd sovereign-accounting
npm ci
npm run build
node examples/synthetic-small-business/run.mjs
```

It needs Node 24+ and Python 3 (Python only supplies the pseudo-terminal that stands in for a person typing the sign-off). It takes about 25 seconds and writes the books to a temp folder, or to the folder you pass. Figures and totals are the same every time. The chain head hash changes, because every journal row carries a timestamp.

## The data

| File | What it is |
|---|---|
| `data/statements/checking-2026-q1.csv` | 41 rows, Chase checking layout, newest first, with a running balance |
| `data/statements/card-2026-q1.csv` | 29 rows, Chase credit-card layout |
| `data/notes/opening-balances.txt` | The owner's note of opening balances at 2026-01-01 |
| `data/notes/loan-notice.txt` | The lender's note of how the monthly payment splits |
| `data/chart-of-accounts.csv` | 17 accounts |
| `data/categories.csv` | 15 text rules the categorisation script uses |

`generate-data.mjs` builds all of it from a fixed seed, and a test checks the committed files match byte for byte. The bank layouts are synthetic look-alikes, as the main README says.

## 1. Intake: store and check the statements

```text
$ sa intake data/statements --as rules-bot
added      card-2026-q1.csv  -> S-0001  (bank_csv)
           Chase credit card: 29 rows 2026-01-03 to 2026-03-27, in 2,300.48, out 3,182.43; no running balance to tie; 1 possible duplicate group(s): lines 15+16
           note: 29 rows read; run intake again with --bank-account and --offset-account to propose entries
added      checking-2026-q1.csv  -> S-0002  (bank_csv)
           Chase checking or savings: 41 rows 2026-01-01 to 2026-03-28, in 85,266.54, out 35,247.89; running balance ties
           note: 41 rows read; run intake again with --bank-account and --offset-account to propose entries

2 added, 0 duplicate, 0 skipped.
```

Both files are stored read-only under `sources/`, named by SHA-256. The checking file's running balance ties row by row. Intake also flagged two identical card rows on the same day (lines 15 and 16). They are both real, two fuel purchases of the same amount, so they stay in. That is what the flag is for: a person looks, the tool does not guess.

## 2. A script proposes one entry per statement row

The tool does not categorise yet, and a proposal cannot be withdrawn yet. So this demo does not use intake's suspense-account proposals. A small categorisation script (`rules-bot`, registered as kind `code`) reads each row, matches the description against `categories.csv`, and proposes an entry that cites the exact file, line and quote. It produced 69 proposals for 70 statement rows: one opening-balance entry, 41 checking rows, and 27 card rows. Card payments appear in both files, so each is booked once, from the checking row, citing both lines.

## 3. What the checks refuse

```text
$ sa propose unbalanced.json --as rules-bot
refused: debits and credits differ by 1.00; an entry must balance to the cent
$ sa propose wrong-quote.json --as rules-bot
refused: citation 1: the quote does not appear on line 2 of the source
$ sa propose no-citation.json --as rules-bot
refused: an entry must cite at least one source document
$ sa sign proposal:1 --as rules-bot --role approver --statement looks fine
refused: rules-bot is registered as code, not human; only humans sign
$ sa sign proposal:1 --as jordan --role approver --statement looks fine
refused: signing must be typed by a person in a terminal; it cannot be run from a script or by an agent
$ sa post 1 --as jordan
refused: proposal:1 has no human approver sign-off; sign it first
```

An unbalanced entry, a quote that is not on the cited line, an entry with no citation, an agent or script trying to sign, and an unsigned post are all refused by code.

## 4. The owner signs and posts

`sa sign` only runs in a real terminal, so the demo drives it through a pseudo-terminal that types the 8-character confirmation. In your own books you read the entry and type it yourself. This is the first of 69 sign-offs:

```text
$ sa sign proposal:1 --as jordan --role approver --statement Checked against the cited statement line.
proposal:1  2026-01-01  opening  proposed by rules-bot  (not posted)
memo: Opening balances
#  account      debit     credit  memo
-  -------  ---------  ---------  ----
1  1000     18,420.00
2  1500      9,500.00
3  2500                 6,000.00
4  3000                21,920.00
cites:
  S-0003 line 2 "18420.00" (quote checked)
  S-0003 line 3 "9500.00" (quote checked)
  S-0003 line 4 "6000.00" (quote checked)
  S-0003 line 5 "21920.00" (quote checked)
content hash: 9504458e7b1df644b507af9868b7a69deccd93f60d9cd91124295869358de4f4

You are signing proposal:1 as approver: "Checked against the cited statement line."
content hash 9504458e7b1df644b507af9868b7a69deccd93f60d9cd91124295869358de4f4
Type the first 8 characters of the content hash (9504458e) to sign as jordan, or press Enter to cancel: 9504458e
Signed: sig:1 approver on proposal:1 by jordan
$ sa post 1 --as jordan
Posted JE-0001 (je:1) from proposal:1: 2026-01-01 Opening balances, 27,920.00
```

## 5. Trial balance as of 2026-03-31

```text
$ sa tb --as-of 2026-03-31
Pelican Demo Fabrication LLC (SYNTHETIC)
Trial balance as of 2026-03-31
account  name                                    debit      credit
-------  ---------------------------------  ----------  ----------
1000     Operating checking (ending 0000)    68,438.65
1500     Shop equipment                      13,700.00
2100     Business credit card                               881.95
2500     Equipment loan                                   4,755.00
3000     Owner equity                                    21,920.00
3100     Owner draws                          6,000.00
4000     Fabrication sales                               85,266.54
5000     Materials (steel and consumables)   14,874.49
6100     Shop rent                            4,950.00
6200     Utilities                            1,306.70
6300     Software subscriptions                 267.00
6400     Tools and supplies                     872.51
6500     Bank fees                               45.00
6600     Insurance                              937.20
6700     Loan interest                          105.00
6800     Fuel and vehicle                     1,172.78
6900     Meals                                  154.16
         Total                              112,823.49  112,823.49
Debits equal credits.
```

The card ledger (account 2100) after the two monthly payments:

```text
$ sa gl --account 2100
2100 Business credit card  (opening 0.00, closing 881.95, shown credit-positive)
date        entry  memo                              amount (debit +)   balance
----------  -----  --------------------------------  ----------------  --------
2026-01-03  je:43  sample fuel stop #7                        -108.21    108.21
2026-01-06  je:44  sample cad software subscription            -89.00    197.21
2026-01-09  je:45  example tool outlet                        -254.47    451.68
2026-01-11  je:46  sample fuel stop #7                        -114.24    565.92
2026-01-16  je:47  placeholder welding gas and gear           -245.44    811.36
2026-01-19  je:48  sample fuel stop #7                         -69.44    880.80
2026-01-21  je:49  example diner lunch meeting                 -56.56    937.36
2026-01-27  je:50  sample fuel stop #7                         -72.02  1,009.38
2026-02-03  je:51  sample fuel stop #7                         -56.97  1,066.35
2026-02-05  je:18  online payment to business card           1,009.38     56.97
...
```

## 6. Profit and loss, balance sheet and reconciliation

`sa` has `tb` and `gl` today. It does not have a profit and loss or reconciliation command yet. This section is computed by `run.mjs` from the `--json` output of `sa tb`, `sa gl` and `sa proposals list`, and from the statement files. It is a check on the books, not a feature of the tool.

```text
Profit and loss, 2026-01-01 to 2026-03-31

  4000  Fabrication sales                          85,266.54
        Total revenue                              85,266.54
  5000  Materials (steel and consumables)          14,874.49
  6100  Shop rent                                   4,950.00
  6200  Utilities                                   1,306.70
  6300  Software subscriptions                        267.00
  6400  Tools and supplies                            872.51
  6500  Bank fees                                      45.00
  6600  Insurance                                     937.20
  6700  Loan interest                                 105.00
  6800  Fuel and vehicle                            1,172.78
  6900  Meals                                         154.16
        Total expenses                             24,684.84
        Net income                                 60,581.70

Balance sheet, 2026-03-31

  Total assets                                     82,138.65
  Total liabilities                                 5,636.95
  Owner equity after draws                         15,920.00
  Net income for the quarter                       60,581.70
  Assets minus (liabilities + equity + net income)        0.00

Reconciliation to the statements

  Checking, statement closing balance              68,438.65
  Checking, ledger 1000 at 2026-03-31              68,438.65
  Difference                                            0.00
  Checking, statement opening vs opening note          18,420.00 / 18,420.00
  Card, statement balance owed                        881.95
  Card, ledger 2100 at 2026-03-31                     881.95
  Difference                                            0.00

  Statement rows                                          70
  Rows cited by exactly one posted entry                  70
  Rows never booked, or booked twice                       0
```

All 70 statement rows are cited by exactly one posted entry. Both ledger balances equal the statement balances to the cent, and assets equal liabilities plus equity plus net income.

## 7. Verify, then tamper

```text
$ sa verify
OK: 232 journal rows check out.
head c648fadae6f0326e98f3947a756138c4fe49163ab329db41c620f8f28ec9c5f6
Keep a copy of the head somewhere else; "sa verify --head <that hash>" later proves history up to it was not rewritten.
```

Then the demo copies the books, changes one byte of a stored statement in the copy, and verifies again:

```text
$ sa verify --books tampered/books.sqlite
FAILED: 1 problem(s).
  SOURCE_CHANGED: src:S-0003 file no longer matches the hash recorded when it was received
head c648fadae6f0326e98f3947a756138c4fe49163ab329db41c620f8f28ec9c5f6
Keep a copy of the head somewhere else; "sa verify --head <that hash>" later proves history up to it was not rewritten.
(exit code 1)
```

`verify` exits with code 1 and names the file. The ledger itself was untouched; the evidence behind it was not, and the tool says so.

## What this run found

- No bug in `sa`. Intake, the citation checks, signing, posting, the trial balance, the ledger and `verify` all behaved as documented on this data.
- Two gaps the demo had to work around, both already on the roadmap: no categorisation in intake, and no withdrawing a wrong proposal. There is also no built-in profit and loss or reconciliation, so those come from the demo script.
- A cash-basis shop with one loan and one card is the easy case. Payroll, sales tax, inventory and accruals are not shown and are not claimed.
- Pre-alpha still applies. Do not use it for real books yet.
