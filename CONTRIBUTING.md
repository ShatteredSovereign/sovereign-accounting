# Contributing

Bug reports and feature requests are welcome. You do not need to write up a whole report yourself.

## Reporting a bug or requesting a feature

Run the feedback command from a folder where sovereign-accounting is installed:

```sh
npx sa feedback
```

It asks a few short questions, or takes them as options (`sa feedback --help`). It then drafts the report and opens a pre-filled GitHub issue form in your browser. Nothing is sent by the tool: you read the draft, edit it if you like, and submit it yourself from your own GitHub account.

Before showing you the draft, the command removes:

- your home folder (shown as `~`), e-mail addresses, API keys, tokens and environment-variable values;
- bank and card statement rows and headers, account, routing, card and tax-id numbers, and amounts of money;
- the folders your books live in, which are often named after a client.

It never opens your books and never attaches files unless you attach one yourself with `--error-file`. The removal is pattern based and can miss something unusual, so please read the draft before submitting. Never paste real client or personal financial data into an issue. Use made-up rows instead.

If the link is too long for GitHub, the draft says so and prints the full text, which you can paste into the issue.

Security problems should go through the private vulnerability reporting link on the repository's Security tab, not a public issue. See [SECURITY.md](SECURITY.md).

## Changing the code

Development requires Node.js 24+ (for the built-in `node:sqlite` module, which keeps the core at zero runtime dependencies). See [AGENTS.md](AGENTS.md) for how changes are made and checked in this repository.
