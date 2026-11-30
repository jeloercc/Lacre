---
paths:
  - "contracts/**"
---

# Rules for Lacre's contracts

Base: the official kit's `Checkout.sol` and its tooling. Full decisions in `docs/context/decisions.md`.

## Compiler and network

- Solidity 0.8.24 and `evm_version = "shanghai"`. `make build` must pass `tools/check-shanghai.mjs`.
- No Cancun opcodes and no OpenZeppelin `*Transient` contracts.
- anvil tests always run with `--hardfork shanghai`.
- tUSD8 has **6 decimals**.

## Key registry (decision 2)

- Each account registers its own key with a transaction: X-Wing (encryption) or ML-DSA-65 (invoice signing).
- The full key goes only in the event. Storage keeps hash, block and a revoked flag per version.
- Rotation creates a new active version and revokes nothing. `revokeKey(kind, version)` revokes any of the caller's own versions, including older ones. Both emit events.
- A published key is 1 to `MAX_PUBLIC_KEY_BYTES = 4096` bytes.

## Invoices (decisions 1 and 5)

- `createInvoice` can only be called by the account that owns a registered ML-DSA-65 key, using its currently active, non-revoked version. It stores that version.
- `cancelInvoice(id)`: only the invoice's merchant, only while Open. Status `Cancelled`, event `InvoiceCancelled`, still 3 slots. Tests: non-merchant can't cancel; paid can't be cancelled; cancelled can't be paid; cancelling twice reverts.
- Per-invoice storage in 3 slots: (merchant + creation block + status + key version), (payer + amount) and ciphertext hash.
- The ciphertext (padded to 1 KB blocks) and the signature go **only in the event**.
- Size limits (decision 1, same values as `lacre-crypto`): signature exactly `SIGNATURE_BYTES = 3309`; ciphertext between `MIN_CIPHERTEXT_BYTES = 2174` and `MAX_CIPHERTEXT_BYTES = 17534` (range only; the 1,150 + 1,024 × blocks shape is checked by `lacre-crypto`). Tests for empty, truncated and oversized inputs.
- Invoice id = `keccak256(merchant, salt)`, with a random 32-byte salt from the merchant's client. Reject an id that already exists.
- The payer is required (reject the zero address) and is covered by the signature. Each invoice has one recipient: the payer's registered X-Wing key.
- No ML-DSA verifier in Solidity and **no `pq_` prefix** in any name.

## Payment (decision 3)

- `payWithAuthorization` with tUSD8's `receiveWithAuthorization` only. **No `approve` + `pay` function.**
- Reject if: `msg.sender != from` (the payer submits their own transaction; no relayer), the amount is not the stored amount, the payer is not the designated payer, the invoice doesn't exist or is already paid or cancelled, the signing key version stored on the invoice has been revoked (rotation alone must not block), or `validBefore` is later than `block.timestamp + 1 hours`.
- Authorization nonce bound to the invoice (like the kit's `authorizationNonce`).
- Tokens pass through the contract (`receiveWithAuthorization` pays the caller) and go to the merchant in the same transaction, like the kit's `Checkout.sol`. **The contract's balance is zero after every call:** enforce it with an invariant test.
- `InvoicePaid` event as the receipt.

## Agent mandate (decision 4)

- The mandate is keyed by the agent's address and set by its owner: per-invoice cap, daily cap, allowed merchants and expiry. The payer on an invoice the agent pays is the agent's own address.
- If the payer has a mandate, the contract enforces it on every payment and rejects anything outside it.
- Revocation takes effect immediately.
- **Two-step binding:** the agent address calls `acceptOwner(owner)` from its own wallet first; only that owner can then set its mandate. Tests: setting a mandate without acceptance reverts, and a stranger can't block someone else's address.
- Once an address has accepted an owner it is an agent: every payment from it needs an active mandate. **The binding is permanent:** `acceptOwner` works once per address; a different owner needs a new agent address (confirmed, decision 4). Test: a second `acceptOwner` reverts.
- **A revoked or expired mandate keeps blocking every payment from that agent address.** Revoking must never turn the agent back into an ordinary payer. Test: after revocation, and after expiry, a payment from the agent address to an invoice addressed to it is rejected.
- **Revocation is permanent** for that address: setting a new mandate after revocation reverts (test).
- **Expiry can be renewed** by the same owner: an expired agent can't pay; after renewal it can (test).
- Daily cap = fixed UTC day, `block.timestamp / 1 days`. Document it in NatSpec and the README. Changing or renewing a mandate keeps today's spending.
- Outside Lacre, the agent's only real cap is its wallet balance: document it.

## Quality and security

- Custom errors, CEI ordering, an event for every state change.
- **One test per rejection case**, plus fuzz tests for amounts and ids.
- Tests against the real tUSD8 in `test/fork/`.
- `script/DeployLacre.s.sol` deploys only on Aevum testnet (44005) or `make fork` (440050), always against the real tUSD8 address, with no mock-token path (tests in `test/lacre/DeployLacre.t.sol` and `test/fork/DeployLacre.t.sol`). Fork deploys use a throwaway impersonated address. After changing the ABI, run `make abi`; `make build` fails if `packages/aevum/src/lacre.ts` is stale.
- Before closing the step: `/ecc:security-review` and the `security-reviewer` agent.
