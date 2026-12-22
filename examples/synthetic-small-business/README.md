# Synthetic small business

One quarter (2026-01-01 to 2026-03-31) for "Pelican Demo Fabrication LLC (SYNTHETIC)", a shop that does not exist. Every name, amount and file here is invented. There is no real person, company, account number or tax identifier in it.

| Path | What it does |
|---|---|
| `run.mjs` | Runs the whole pipeline through the real `sa` command and prints every step |
| `generate-data.mjs` | Rebuilds `data/` from a fixed seed (a test checks the committed files match) |
| `sign-in-terminal.py` | Pseudo-terminal that types the sign-off confirmation, because `sa sign` refuses to run from a script |
| `render-gif.py` | Renders `docs/demo.gif` from the captured output of `run.mjs` |
| `data/` | Two statements (Chase-style checking and card), two notes, a chart of accounts, and the text rules the categorisation script uses |

```sh
npm run build
node examples/synthetic-small-business/run.mjs [folder] [--force]
```

Walkthrough with the captured output: [docs/demo/2026-12-21-synthetic-walkthrough.md](../../docs/demo/2026-12-21-synthetic-walkthrough.md).
