# Performance

Measured with `npm run stress` (`scripts/stress.mjs`): 100,000 entries, each proposed by an agent, approved and posted by a person, written in batches of 2,000 per transaction. Every entry is three journal rows (proposal, sign-off, posting).

Linux x64, Node 24.22.3, Dec 12, 2026:

| Measure | Result |
|---|---|
| Entries | 100,000 (300,014 journal rows) |
| Propose, sign and post all of them | 28.8 s (about 3,500 entries per second) |
| Rate in the first batch vs the last batch | 3,842 vs 3,423 entries per second (no quadratic slowdown) |
| Trial balance | 0.31 s |
| General ledger for one account (20,000 lines) | 0.05 s |
| Full `verify` (chain, replay, every rule) | 31.0 s |
| Books file size | 214 MB |
| Peak memory (RSS) | 614 MB |

## Intake (`npm run stress:intake`)

Synthetic Chase-layout CSVs taken in with accounts, so every row becomes a proposed entry with a citation (half with a checked quote). Linux x64, Node 24.22.3, Dec 12, 2026:

| Rows in the file | File | Parse only | Intake (store, parse, propose, record) |
|---|---|---|---|
| 5,000 | 0.3 MB | 47 ms | 0.47 s (10,616 proposals per second) |
| 25,000 | 1.8 MB | 172 ms | 2.4 s (10,513 per second) |
| 50,000 (the limit) | 3.5 MB | 305 ms | 4.6 s (10,931 per second) |

The rate is flat as files grow, so nothing is quadratic. Re-running intake on the same folder took 9 ms (all duplicates). `verify` on the resulting 80,000 proposals took 7.7 s; peak memory 485 MB; books file 91 MB.

Notes:
- Peak memory is mostly `verify`'s scratch replay database, which is held in memory. Replaying into a temporary file instead would trade memory for disk; that is planned for P1.
- The file is larger than a plain ledger because every fact is stored twice: once in the journal and once in its table. That duplication is what lets `verify` catch a changed row.
- `synchronous = FULL` is on, so every commit is flushed to disk. Batching writes (`books.batch()`) matters a lot for bulk loads.
