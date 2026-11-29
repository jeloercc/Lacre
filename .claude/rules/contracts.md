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
- The full key goes only in the event. Storage keeps hash, version and block.
- Rotation creates a new version; revocation invalidates the active version. Both emit events.

## Invoices (decisions 1 and 5)

- `createInvoice` can only be called by the account that owns a registered, non-revoked ML-DSA-65 key. It stores that key's version.
- Per-invoice storage in 3 slots: (merchant + creation block + status + key version), (payer + amount) and ciphertext hash.
- The ciphertext (padded to 1 KB blocks) and the signature go **only in the event**.
- Invoice ids must not be guessable.
- No ML-DSA verifier in Solidity and **no `pq_` prefix** in any name.

## Payment (decision 3)

- `payWithAuthorization` with tUSD8's `receiveWithAuthorization` only. **No `approve` + `pay` function.**
- Reject if: the amount is not the stored amount, the payer is not the designated payer (when one is set), the invoice doesn't exist or is already paid, or `validBefore` is later than `block.timestamp + 1 hours`.
- Authorization nonce bound to the invoice (like the kit's `authorizationNonce`).
- Funds go straight to the merchant in the same transaction. **The contract never holds a balance.**
- `InvoicePaid` event as the receipt.

## Agent mandate (decision 4)

- The owner creates, changes or revokes the mandate of an agent address: per-invoice cap, daily cap, allowed merchants and expiry.
- If the payer has a mandate, the contract enforces it on every payment and rejects anything outside it.
- Revocation takes effect immediately.
- Outside Lacre, the agent's only real cap is its wallet balance: document it.

## Quality and security

- Custom errors, CEI ordering, an event for every state change.
- **One test per rejection case**, plus fuzz tests for amounts and ids.
- Tests against the real tUSD8 in `test/fork/`.
- Before closing the step: `/ecc:security-review` and the `security-reviewer` agent.
