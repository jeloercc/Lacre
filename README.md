# Lacre

**Post-quantum encrypted and signed invoices, paid in tUSD8 on QDay's Aevum testnet, with an AI agent that can only pay within limits set on-chain.**

Built for Aevum Builder Challenge #1 (DoraHacks), track **Invoice Payments**, with an agent component.

| | |
| --- | --- |
| Network | Aevum testnet, chain `44005`, RPC `https://rpc-test.qday.info`, explorer https://explorer-test.qday.info |
| Payment token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-3009) |
| Lacre contract on Aevum | **Pending.** Not deployed yet: waiting for test funds (see [Status](#status)) |
| Transactions on Aevum | **Pending:** added here after the first end-to-end run on Aevum |
| Live web app | https://lacre-psi.vercel.app. **It shows as disabled until the Lacre contract is deployed on Aevum.** Use only this hostname: passkeys are bound to the exact hostname they were created on, so a key locked here won't unlock under any other Vercel URL. |

## Contents

- [The problem, and why post-quantum](#the-problem-and-why-post-quantum)
- [What Lacre does](#what-lacre-does)
- [Architecture](#architecture)
- [Core workflows](#core-workflows)
- [Security model and honest limits](#security-model-and-honest-limits)
- [Run it locally (judges)](#run-it-locally-judges)
- [The payment agent (MCP)](#the-payment-agent-mcp)
- [Verify the deployed contract](#verify-the-deployed-contract)
- [Configuration](#configuration)
- [How Aevum is used](#how-aevum-is-used)
- [Tests](#tests)
- [Known constraints](#known-constraints)
- [Roadmap](#roadmap)
- [Status](#status)
- [Technologies](#technologies)
- [Attribution and license](#attribution-and-license)

## The problem, and why post-quantum

An invoice says who is owed what, for what, and by when. On a public chain it is usually either off-chain (a PDF and a server that can lose or alter it) or public (anyone can read it). Signatures on it are ECDSA or RSA, which a large quantum computer breaks; encrypted data recorded today can be stored and decrypted later ("harvest now, decrypt later"). An invoice on a permanent ledger must stay private and authentic for its whole life, not only until quantum computers arrive.

Lacre keeps the invoice on Aevum, but readable only by its payer and provably written by its merchant, with post-quantum algorithms:

- **Encryption:** X-Wing (X25519 + ML-KEM-768 hybrid) to the payer's registered key.
- **Signature:** ML-DSA-65 (FIPS 204) by the merchant, over the chain, contract, invoice id, payer, amount and ciphertext hash.

Honest scope: the invoice's content and authorship are post-quantum today. The paying wallet is still an ECDSA account, as on every EVM chain, until QDay's Phase 2 brings native post-quantum accounts.

## What Lacre does

1. **Keys:** each person creates an X-Wing key (to receive invoices) and, if they sell, an ML-DSA-65 key (to sign them), and publishes the public keys in Lacre's on-chain registry, with versions, rotation and revocation.
2. **Merchant:** writes an invoice, which is padded to 1 KB blocks, encrypted to the payer's key, signed, and published in a contract event. The contract stores only 3 storage slots per invoice.
3. **Customer:** opens the invoice, sees it verified against the merchant's registered key, reviews merchant, amount and due date, and pays with one EIP-3009 signature. The contract moves exactly the stored amount to the merchant in the same transaction.
4. **Agent:** an MCP server lets an AI assistant pay invoices addressed to its own wallet, only within a mandate its owner sets on-chain: allowed merchants, a per-invoice cap, a daily cap, an expiry and permanent revocation. The model only chooses an invoice id; it never sees the invoice's text.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Web app (static, no server)"]
    UI[4 screens: Keys, Merchant, Pay, Receipts]
    Vault[Vault: passkey PRF or Argon2id, AES-256-GCM]
    Crypto1[lacre-crypto: seal / open]
  end
  subgraph Agent["lacre-mcp (stdio, on the owner's machine)"]
    Tool[lacre_pay_invoice]
    Crypto2[lacre-crypto: open]
    Cast[Foundry cast: signs and sends]
  end
  Wallet[Injected wallet]
  Claude[Claude Desktop]
  subgraph Aevum["Aevum testnet (chain 44005)"]
    Lacre[Lacre contract: key registry, invoices, payments, mandates]
    TUSD8[tUSD8, EIP-3009]
  end
  UI --> Vault --> Crypto1
  UI -->|sign / send, legacy tx| Wallet --> Lacre
  Claude -->|invoice id only| Tool --> Crypto2
  Tool --> Cast --> Lacre
  Lacre -->|receiveWithAuthorization| TUSD8
  UI -.->|reads via RPC| Lacre
  Tool -.->|reads via RPC| Lacre
```

| Part | Path | What it is |
| --- | --- | --- |
| Contract | `contracts/src/lacre/` | `Lacre.sol` (invoices and payment), `LacreKeyRegistry.sol`, `LacreMandates.sol`, `LacreTypes.sol`. Foundry, Shanghai EVM. |
| Crypto package | `packages/lacre-crypto/` | `seal` and `open` on top of `@pqc-sdk/core`: padding, X-Wing, ML-DSA-65, the 184-byte signed message, registry checks, the invoice text schema, the Argon2id parameters. |
| Chain package | `packages/aevum/` | From the kit: chain config, ABIs, EIP-3009 types, chunked log reads. Lacre adds its generated ABI, the registry and invoice readers, and the payment steps shared by the web app and the agent. |
| Web app | `web/` | Static Next.js export with a hash-based CSP sent as an HTTP header (`web/vercel.json`). Injected wallets only (EIP-6963), through `viem`. |
| Agent | `agent/` | `lacre-mcp`, a stdio MCP server with one tool. See [The payment agent](#the-payment-agent-mcp). |
| Scripts | `examples/`, `tools/` | The end-to-end script (`lacre-e2e.ts`, every signature through `cast`), the Shanghai opcode check, the ABI export, the Argon2id benchmark. |

Design decisions, with what was rejected and why: [`docs/context/decisions.md`](docs/context/decisions.md).

## Core workflows

```mermaid
sequenceDiagram
  participant M as Merchant (browser)
  participant L as Lacre contract
  participant C as Customer (browser) or agent
  participant T as tUSD8
  M->>L: read the payer's X-Wing key (registry)
  M->>M: pad, encrypt to the payer, sign with ML-DSA-65
  M->>L: createInvoice(salt, payer, amount, ciphertext, signature)
  L-->>L: store merchant, payer, amount, hash, block; emit the ciphertext and signature
  C->>L: read the invoice and its event (one query, at the stored block)
  C->>C: verify against the registry key, decrypt, check the text schema
  C->>C: sign ReceiveWithAuthorization for exactly the stored amount, to Lacre
  C->>L: payWithAuthorization(id, validAfter, validBefore, v, r, s)
  L->>T: receiveWithAuthorization(payer → Lacre)
  L->>T: transfer(Lacre → merchant)
  L-->>C: InvoicePaid (contract balance back to zero)
```

- **Payment rules (contract):** the caller must be the payer; the amount and payer come from storage; the authorization expires at most 1 hour after the payment block; the tokens pass through the contract to the merchant in the same transaction. No `approve` path and no relayer.
- **Agent mandate (contract):** the agent address first accepts an owner (`acceptOwner`, one time, permanent); only then can that owner call `setMandate`, `setMerchantAllowed` and `revokeMandate`. Every payment from an agent address is checked against it; a revoked or expired mandate keeps blocking.
- **Cancel:** only the merchant, only while open. Statuses: Open → Paid or Open → Cancelled.

## Security model and honest limits

What protects what, and what doesn't. Full threat models: the vault in [`docs/plans/step-6-web.md`](docs/plans/step-6-web.md) (task 5, section 1) and the agent in [`docs/plans/step-7-agent.md`](docs/plans/step-7-agent.md).

**Invoices**
- Only the payer's X-Wing key decrypts an invoice; only the merchant's registered ML-DSA-65 key produces a valid signature, bound to this chain, contract, id, payer, amount and ciphertext. Tampering, a wrong key or a wrong context is rejected (tested in `packages/lacre-crypto`).
- Padding to 1 KB blocks hides the exact length of the text: an observer learns only how many 1 KB blocks it uses. There is no compression.
- **Limit:** if a payer's key leaks, their past invoices stay readable forever. Rotation protects future invoices only.

**Payments**
- The signed EIP-3009 authorization is for exactly the stored amount, to the Lacre contract, with a nonce bound to the invoice, so it can't be replayed or redirected. The contract's balance is zero after every call (invariant test).
- **Limit:** the app trusts one RPC. It cross-checks events against storage, and the receipt's `InvoicePaid` log must match what was shown, but an RPC that lies consistently could show a fabricated invoice text. It still can't raise the amount or redirect the funds. The pay screen links the invoice's block on the explorer for an independent check.

**Keys in the browser**
- Secret keys are encrypted at rest with AES-256-GCM. The main path is a passkey with the WebAuthn PRF extension; the fallback is a password with Argon2id (19 MiB, t=2). An encrypted backup file (Argon2id 19 MiB, t=3; by default a generated 120-bit password) is mandatory when keys are created. The vault auto-locks and wipes keys from memory.
- Strict CSP (sha256 hashes, no `unsafe-inline` or `unsafe-eval`), no third-party scripts, injected wallets only, chain and account checked before every signature.
- **Limits:** while unlocked, a malicious extension or an XSS could use the keys; a compromised device can take them; JavaScript can't guarantee memory is wiped; a weak user-chosen password is limited only by Argon2id's cost. The Argon2id parameters were measured only on Safari on a Mac, not on a phone (see decision 6).

**The agent**
- A prompt-injected model can only call `lacre_pay_invoice` with some invoice id. That invoice must be addressed to the agent, signed by a merchant the mandate allows, within the per-invoice and daily caps, before the expiry, and not revoked. Each is checked in code before signing and again by the contract, and each has a test on the fork. The amount and merchant come from the contract; the invoice's text never reaches the model.
- The agent's EVM key never enters Node: Foundry `cast` signs with a keystore and a password file. A gas price cap bounds what a lying RPC can make it spend on fees.
- **Limits:** at rest the agent's keys are protected about as well as the owner's file permissions (plus FileVault). **The mandate limits only payments through Lacre:** whoever holds the agent's EVM key can move its tokens directly, so the agent's balance is the hard limit. An agent that never accepted an owner has no on-chain limits; the agent refuses to pay in that state. The agent's X-Wing key file has no backup.

**Dependencies**
- `@pqc-sdk/core` is the author's own SDK, built on the `@noble` libraries. It has no external audit and is not FIPS 140-3 validated.

## Run it locally (judges)

Everything runs on **`make fork`**: a local anvil copy of Aevum (chain `440050` on `127.0.0.1:8555`) with the real tUSD8 contract. No funds, accounts or keys are needed.

Requirements: [Foundry](https://getfoundry.sh) (tested with 1.10.1), Node 26 (`.node-version`), pnpm 10, `openssl`, git.

```sh
git clone --recursive https://github.com/jeloercc/Lacre.git lacre && cd lacre
make install                 # Solidity libraries and JS packages
make check                   # build, Shanghai check, unit tests, tests against the real tUSD8

# terminal 1
make fork                    # local copy of Aevum on 127.0.0.1:8555 (chain 440050)

# terminal 2
make deploy-lacre-fork       # prints "Lacre 0x…"
make e2e-fork LACRE=0x…      # full flow with two throwaway keystores: keys, invoice, verify, decrypt, pay
```

The end-to-end script publishes the merchant's and customer's post-quantum keys, creates a sealed invoice, opens and verifies it, pays it with EIP-3009, and checks the merchant received exactly the amount. Every signature goes through `cast`.

**The web app on the fork:**

```sh
cast block-number --rpc-url http://127.0.0.1:8555   # note it before deploying: the app reads events from there
make deploy-lacre-fork                               # prints "Lacre 0x…"
LACRE_FORK_LACRE=0x… LACRE_FORK_DEPLOY_BLOCK=<block> pnpm dev   # http://localhost:3000
make deal TO=<your wallet address> AMOUNT=50         # tUSD8 and tQDAY for gas, fork only
```

Add the network to your wallet (chain `440050`, RPC `http://127.0.0.1:8555`). The Playwright suite runs the same four screens automatically: `pnpm --filter web e2e` (with `make fork` running).

**The agent on the fork:** `pnpm --filter @lacre/agent test:fork` (with `make fork` running) deploys a fresh Lacre and runs every payment and refusal case, including the real stdio server.

## The payment agent (MCP)

`lacre-mcp` exposes one tool:

```json
// input: the only field
{ "invoiceId": "0x…64 hex…" }

// output (structuredContent), when paid
{
  "outcome": "paid",
  "invoiceId": "0x…",
  "merchant": "0x…",
  "amount": { "units": "2000000", "tusd8": "2" },
  "dueDate": "2026-12-31",
  "reason": null,
  "transactionHash": "0x…",
  "explorerUrl": "https://explorer-test.qday.info/tx/0x…"
}
```

When refused, `outcome` is `"refused"` and `reason` is one fixed code, such as `NOT_ADDRESSED_TO_AGENT`, `MERCHANT_NOT_ALLOWED`, `OVER_INVOICE_CAP`, `OVER_DAILY_CAP`, `MANDATE_EXPIRED`, `MANDATE_REVOKED`, `INVOICE_INVALID` or `GAS_PRICE_TOO_HIGH`. The invoice's description, raw errors, keys and paths are never returned.

Setup, in short (full guide: [`agent/README.md`](agent/README.md)):

1. `agent/scripts/setup.sh --network fork --owner 0x… --lacre 0x…` creates the agent's keystore, password file, X-Wing key and config in `~/.lacre/` (folder 0700, files 0600) and prints the exact `cast send` commands for the next step. It sends nothing.
2. Run the printed commands from the agent's address: `publishKey` (its X-Wing key) and `acceptOwner` (permanent).
3. The owner sets the mandate and the allowed merchants on the web app's Receipts screen.
4. Add the server to Claude Desktop (`command`: the absolute path to `node`; `args`: the absolute path to `agent/src/index.ts`).

## Verify the deployed contract

The challenge asks for verified source code, and the Aevum explorer doesn't verify contracts yet. Anyone can check that a deployed Lacre runs exactly this repository's code:

```sh
make verify-lacre LACRE=0x… RPC=https://rpc-test.qday.info   # without RPC=, it checks make fork
```

It is read-only (`tools/verify-lacre.mjs`):

1. Rebuilds with the pinned compiler and settings from `contracts/foundry.toml` (solc 0.8.24, EVM Shanghai, optimizer 200 runs), and refuses an artifact built otherwise.
2. Reads the on-chain runtime code with `cast code` and requires the same length as the build's `deployedBytecode`.
3. **Immutables:** the build leaves their bytes as zeros and the deployed code holds the constructor's values. Those byte ranges (from the artifact's `immutableReferences`) are compared as zeros, and Lacre's only immutable, `token`, must hold tUSD8.
4. **Metadata:** the trailing CBOR metadata holds the hash of the exact sources and settings. The code and the metadata are compared separately, so a mismatch says which differs.

It prints `MATCH` only if everything is identical, and `MISMATCH` with the reason otherwise.

| Where | Result |
| --- | --- |
| `make fork` (2026-12-02) | `MATCH`: 9,787 bytes of code and 53 bytes of metadata identical; token is tUSD8. Checked against wrong inputs too: tUSD8's address gives a length mismatch, an empty address "no code", and a source changed only in a comment "the code is identical but the metadata hash differs". |
| Aevum | **Pending:** run after the deployment. |

## Configuration

There are no `NEXT_PUBLIC_*` variables and no secrets in environment variables.

| Where | Name | Meaning |
| --- | --- | --- |
| Production network values | `web/src/config/network.ts` | Chain, RPC, explorer, tUSD8, Lacre address and deploy block. Committed code, covered by the build id; a production build ignores environment overrides. The Lacre address stays empty until the Aevum deployment, and the app stays disabled until then. |
| Web app, `pnpm dev` or test builds only | `LACRE_FORK_LACRE` | The Lacre address on `make fork`. |
| | `LACRE_FORK_DEPLOY_BLOCK` | The block it was deployed in (event scans start there). |
| | `LACRE_BUILD=test` | The Playwright build (`pnpm --filter web build:test`, run by `pnpm --filter web e2e`). |
| Agent | `~/.lacre/agent.json` | `network`, `account`, `lacre` (fork only; on Aevum the address comes from `network.ts`), and the paths of the three key files. |
| `make verify-lacre` | `LACRE`, optional `RPC` | The address to check, and the RPC to read it from (default `make fork`). |
| `make e2e-aevum` (owner only) | `LACRE`, `MERCHANT_ADDRESS`, `CUSTOMER_ADDRESS` | Addresses only; every signature uses `cast --account <keystore>`, which asks for the password. |

## How Aevum is used

- **tUSD8 with EIP-3009** (`receiveWithAuthorization`): one signature, submitted by the payer, no `approve`. The token's EIP-712 domain is checked against its own `DOMAIN_SEPARATOR()` before anything is signed.
- **Shanghai EVM:** the build fails if the bytecode uses a newer opcode (`tools/check-shanghai.mjs`).
- **Legacy (type 0) transactions** everywhere, with an explicit chain id and gas price.
- **`eth_getLogs` limited to 1,000 blocks:** the contract stores each invoice's block, so its event is read with one query.
- **Measured on `make fork`:** `createInvoice` with a 1-block invoice used 239,233 gas (0.80% of Aevum's 30,000,000 block gas limit); publishing an ML-DSA-65 key 157,552; an X-Wing key 133,353; a payment 114,605.
- **ERC-8004:** QDay's registry is not open for this challenge, so Lacre has its own key registry (decision 2).

## Tests

| Command | What it covers |
| --- | --- |
| `make test` | Contract unit tests, one per rejection case, plus a zero-balance invariant. |
| `make test-fork` | The contracts against the real tUSD8, on a fork of Aevum. |
| `pnpm -r test` | `lacre-crypto` (round trip, tampering, wrong key, wrong context, registry checks), the chain package, the web app's logic (vault, backup, pay, CSP) and the agent's pure tests. |
| `pnpm --filter @lacre/agent test:fork` | The agent on `make fork`: one valid payment and every refusal in its threat model. |
| `pnpm --filter web e2e` | Playwright on `make fork`: the four screens with a virtual passkey. |

CI runs every command above except the Playwright suite, on every push. The fork tests run when the Aevum RPC answers, and a failure then fails CI; if the RPC doesn't answer, CI shows a warning instead.

## Known constraints

- The Lacre contract is not on Aevum yet (see [Status](#status)).
- One recipient per invoice: an owner and their agent can't both read the same invoice.
- The paying wallet is ECDSA until QDay's Phase 2; Lacre doesn't use QDay's `pq_` function convention because its signature format is not published (decision 5).
- The agent runs on the owner's machine (stdio); it is not a hosted service.
- Daily caps use the fixed UTC day: an agent can spend up to twice its daily cap within minutes across 00:00 UTC (accepted).
- The worst-case invoice (16 blocks, about 21 KB of calldata, roughly 600,000 gas) is estimated, not measured.

## Roadmap

- Deploy to Aevum and record the end-to-end run's transactions here.
- Multi-recipient encryption, so an owner and their agent can both read an invoice.
- Migrate to QDay's `pq_` convention once its Phase 2 signature format is published.
- Post-quantum wallets for payers and agents when Aevum supports them.

## Status

| Step | State |
| --- | --- |
| Contracts, crypto package, web app, agent | Built and tested on `make fork`. |
| Deployment to Aevum | **Pending.** Neither faucet works for our accounts (the Discord faucet requires a 30-day-old account; the web faucet requires mainnet holdings); test funds were requested from the QDay team on 2026-11-30. |
| Live app | Deployed at https://lacre-psi.vercel.app (a prebuilt static export; `tools/check-live-headers.mjs` confirmed its headers and files match this build). Disabled until the Aevum deployment. |
| End-to-end run on Aevum, the live app's full flow, agent test from Claude Desktop | **Pending**, after the deployment. |

## Technologies

Solidity and Foundry (Shanghai EVM), OpenZeppelin Contracts, TypeScript on Node 26, `viem`, `@pqc-sdk/core` (X-Wing, ML-DSA-65) and `@noble/hashes` (Argon2id, HKDF), Next.js 16 static export, React 19, WebAuthn PRF and WebCrypto, the Model Context Protocol TypeScript SDK, Playwright, GitHub Actions, Vercel.

## Attribution and license

- **Aevum Starter Kit:** Lacre starts from the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, © 2026 PQA Labs) at commit `e87bcff`, with its git history kept; Lacre's work is in the commits after it. From the kit: the Foundry and pnpm setup, `packages/aevum` (chain config, EIP-3009 helpers, chunked logs), the Shanghai check and the Next.js base. The kit's `Checkout` example contract and scripts are still in the repository but are not part of Lacre.
- **Build window:** all of Lacre's code was written during the build window (registration opened on 2026-11-16), as the git history after the kit's commit shows.
- **pqc-sdk:** [`@pqc-sdk/core`](https://github.com/jeloercc/pqc-sdk), the author's own SDK, is a pre-existing, published dependency (first npm release on 2026-06-12), used like any other library. The agent's structure follows that repository's MCP server; no code was copied from it.
- **Third-party notices:** [`NOTICE.md`](NOTICE.md) lists every dependency Lacre adds, with its version and license.
- **License:** MIT, see [`LICENSE`](LICENSE) (the kit's license, kept unchanged).
