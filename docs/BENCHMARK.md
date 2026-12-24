# Benchmark

Reproducible performance measurements for `sovereign-accounting` client bookkeeping-software exporters and `TaxSummaryJson` v1.0 integrity hashing.

## Environment

- Runtime: Node.js `v24.24.0` (`linux/x64`)
- Workload: `1,000` balanced Adjusting Journal Entries (2,000 posting lines) + `200`-account balanced Trial Balance
- Dependencies: `0` runtime dependencies (Node 24 built-ins only)
- Peak RSS: `75.8 MiB`

## Results

| Operation | Records | Elapsed (ms) | Throughput (entries/sec) |
| --- | ---: | ---: | ---: |
| QuickBooks Online (CSV) AJE export | 1,000 | 5.42 ms | 184,574 |
| Xero Manual Journals (CSV) AJE export | 1,000 | 6.10 ms | 164,026 |
| Generic Balanced GL (CSV) AJE export | 1,000 | 6.82 ms | 146,570 |
| QuickBooks Desktop (.iif) AJE export | 1,000 | 12.55 ms | 79,665 |
| TaxSummaryJson v1.0 build + SHA-256 verify | 1,000 | 20.01 ms | 49,978 |

## Reproduce

```bash
npm run build
node scripts/benchmark.mjs
```
