# ADR 0004: Agents never sign. Agents propose, code proves, humans sign.

Status: accepted, Dec 12, 2026

## Context
Professional standards (AU-C 230.09, AR-C 90.139) and the PCAOB staff spotlight on generative AI (July 2024) put responsibility for work and review on identified people. The rule here: agents never sign, and only code adds tickmarks.

## Decision
1. **Agents propose.** An agent can propose journal entries (and, in later phases, classifications and annotations). Each must cite a source document. Nothing an agent proposes changes the books.
2. **Code proves.** Code checks what can be checked: debits equal credits to the cent, the cited source exists, a quoted line really appears in a text source. Later phases add statement tie-outs and machine tickmarks, which only code writes, and only after the check ran.
3. **Humans sign.** A sign-off is a row with a human actor, a role, a statement, the sha-256 of the exact content signed, and the chain head at that moment. Posting an entry needs a human approver sign-off on that proposal's exact content. If the content changes, the sign-off no longer matches; it is never edited.
4. **Enforced in several places.**
   - Database: insert triggers refuse a sign-off or a posting by an actor that is not kind `human`; `entries.signoff_id` is NOT NULL.
   - Core API: `sign` and `post` refuse non-human actors and refuse a sign-off whose content hash is not the one the person was shown.
   - CLI: `sa sign` only works when a person types a confirmation in a terminal.
   - MCP server (P1): no sign, approve or post tool.
5. A person may register an ed25519 public key. Their sign-offs must then carry a signature over the content hash and chain head, made with a private key that never enters the books.

## Consequences
- Honest limit: the core does not authenticate people. Whoever runs the CLI as `--as pat` acts as pat. An agent with a shell in a person's terminal session could do the same. Key signing with a key the agent cannot read is the mitigation; see [security-model.md](../security-model.md).
- Tested in test/ledger.test.ts, test/schema.test.ts and test/tamper.test.ts.
