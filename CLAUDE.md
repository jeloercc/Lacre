# Lacre

Post-quantum encrypted and signed invoices, paid in tUSD8 on QDay's Aevum testnet (chain 44005). Built for Aevum Builder Challenge #1 (DoraHacks). Submissions close 2026-12-11 08:00 UTC (02:00 Chicago time).

## Ground rules

1. **Verify, don't assume.** If a fact is not in `docs/context/` or in the code, look it up in the official source or ask the user. Never invent addresses, versions, APIs, commands or numbers.
2. **Maximum security first, then optimization.** When they conflict, security wins.
3. **One step at a time.** A step is done only when its "done when" commands pass. If something fails, do not mark it done.
4. **Never read, print or ask for** private keys, keystores, `.env` files, seed phrases or passwords. Scripts read secrets from environment variables and never print or log them.
5. **Local first.** Everything is tested on `make fork` (local copy of Aevum, chain 440050). Nothing is sent to the real Aevum testnet without the user's approval.
6. **Language.** Code, comments, docs, README, `NOTICE` and commit messages in English. Reply to the user in the language they write in.
7. **Small, frequent commits.** They show the work was done during the build window.
8. **Security rules live in tests.** This file is guidance; every important constraint needs a test that fails if it breaks.

## Reference context

Read the matching file before working on that area:

- `docs/context/hackathon.md`: official rules, deliverables and judging criteria.
- `docs/context/decisions.md`: the 7 design decisions, why, and what was rejected.
- `docs/context/aevum.md`: network, tUSD8, faucet, known pitfalls and verified results.
- `docs/context/pqc-sdk.md`: the `@pqc-sdk/core` API we use, measured sizes and limits.
- `docs/context/qday.md`: what matters from the QDay whitepaper.
- `docs/context/ecc.md`: which ECC skills and agents to use in each step.

Area rules load automatically when you touch those files: `.claude/rules/contracts.md`, `.claude/rules/web.md` and `.claude/rules/agent.md`.

## The 7 decisions (summary)

| # | Topic | Decision |
| --- | --- | --- |
| 1 | Where the encrypted invoice lives | In a contract event. Padded to 1 KB blocks, no compression. The contract stores 3 slots per invoice, including the block number. |
| 2 | Customer's encryption key | Key registry in our own contract, with versions, rotation and revocation. It also holds the merchant's ML-DSA-65 key. |
| 3 | Payment | EIP-3009 only (`receiveWithAuthorization`), submitted by the payer. No `approve` path and no relayer. Amount and payer fixed by the contract; authorization valid for 1 hour or less. The contract never holds funds. |
| 4 | Agent | Our own MCP server. Mandate enforced in the contract (per-invoice cap, daily cap, allowed merchants, expiry, revocation). Its own wallet with limited funds. One tool decides in code; the model never sees decrypted text. |
| 5 | Signature verification | Off-chain, with `@pqc-sdk/core`. The contract requires the invoice creator to own the registered key and stores the key version. No `pq_` prefix. |
| 6 | Customer and merchant secret keys | Passkey with PRF as the main path; password with Argon2id and AES-256-GCM as fallback. Mandatory encrypted backup, auto-lock, strict CSP. |
| 7 | App | Static web app, no server, 4 screens. Injected browser wallets only; no RainbowKit or WalletConnect. |

## Repo layout (proposed; confirm with the user before creating it)

```
contracts/               Foundry (copied from the official kit and adapted)
packages/aevum/          from the kit: chain config, ABIs, EIP-3009, getLogsChunked
packages/lacre-crypto/   seal/open on top of @pqc-sdk/core
web/                     static Next.js app
agent/                   lacre-mcp MCP server
docs/context/            reference context (this project)
```

## Steps and their "done when"

Steps 1 and 2 are done by the user. You work on steps 3 to 8, except items marked **[user]**.

3. **Contracts:** key registry, invoices, payment and agent mandate.
   Done when: `make build`, `make test` and `make test-fork` pass, with one test per rejection case.
4. **Crypto package** (in parallel with 3): `seal` and `open`.
   Done when: round-trip, tampering, wrong-key and wrong-context tests pass.
5. **Deployment:** first on `make fork`; **[user]** deploys to Aevum with their keystore; then an end-to-end script on Aevum.
   Done when: the transaction hashes are visible on https://explorer-test.qday.info.
6. **Static web app.**
   Done when: `pnpm -r typecheck` and the static build pass, and the full flow works on Aevum on desktop and inside a mobile wallet browser.
7. **MCP agent** (in parallel with 6).
   Done when: on Aevum it pays a valid invoice and refuses all others (tampered, merchant not allowed, over the cap, revoked mandate, injected instructions). **[user]** tests it from Claude Desktop.
8. **Submission:** README and `NOTICE` as required by `docs/context/hackathon.md`. **[user]** records the video and submits on DoraHacks.

## Commands

- Run every check: `/verify`
- From the kit: `make build`, `make test`, `make test-fork`, `make check`, `make fork`, `make deploy-fork`, `make deal TO=<address>`.
- Real deployment (user only): `make deploy-aevum ACCOUNT=aevum-deployer`.

## Still to measure (do not assume the result)

- Whether a transaction of about 6 KB fits in an Aevum block (measured by the user). If it does not fit, decision 1 is revisited.
- Whether PRF works on the machine used to record the demo.
- QDay team answers about criteria weights, video length and ERC-8004.
