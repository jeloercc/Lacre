# Lacre design decisions

Made with the user on 2026-11-26. Guiding rule: **maximum security first, then optimization.** If an implementation forces a change to any of these, ask the user before changing it.

## 1. Where the encrypted invoice lives

**Chosen:** in a contract event.

- The invoice plaintext is padded to 1 KB blocks before encryption, so its size does not reveal how much it contains.
- No compression before encryption: compression can leak information through size.
- The ML-DSA-65 signature covers chain, contract, invoice id, payer, amount and the hash of the ciphertext. Nobody can move the invoice to another contract or reuse it.
- The contract stores only 3 slots per invoice: (merchant + creation block + status + key version), (payer + amount) and the ciphertext hash.
- Ciphertext and signature go only in the event, never in contract storage.
- The stored block number lets clients read the event with a single query, because Aevum limits `eth_getLogs` to 1,000 blocks.

**Rejected:** storing the invoice off-chain with only its hash on-chain. It depends on a server or IPFS, adds a part that can fail and moves evidence off Aevum.
**Accepted risk:** if a customer's key leaks, their past invoices stay readable forever. Mitigated by key rotation (decision 2).
**Pending:** measure that a transaction of about 6 KB fits in an Aevum block. If it does not, revisit this decision with the user.

## 2. How the merchant gets the customer's encryption key

**Chosen:** a key registry in our own contract. QDay's ERC-8004 registry is not open for this challenge.

- Each account publishes its key with a transaction from its own wallet: the X-Wing key of a customer or agent to receive invoices, and the merchant's ML-DSA-65 key to sign them.
- The full key goes in an event. The contract stores only its hash, version and block.
- Keys can be rotated (new version) and revoked.

**Rejected:**
- A link or QR code shared by the customer: someone could swap the key in transit and the merchant would encrypt for the attacker.
- Deriving the X-Wing key from a wallet signature: anyone who breaks the ECDSA key with a quantum computer could recompute that signature, recover the X-Wing key and decrypt everything. It defeats Lacre's promise.

## 3. How payment works

**Chosen:** EIP-3009 only (tUSD8's `receiveWithAuthorization`), with the transaction submitted by the payer.

- No `approve` + `pay` path: no spending allowance is ever left open.
- No relayer: no server and no hot key paying gas.
- The contract rejects the payment if the amount is not the stored amount, if the payer is not the designated payer, or if the authorization is valid for more than 1 hour.
- The authorization nonce is bound to the invoice, like `authorizationNonce` in the kit's `Checkout.sol`.
- Funds go straight to the merchant in the same transaction. The contract never holds funds.

**Accepted cost:** the payer needs a little tQDAY for gas.

## 4. Agent that pays invoices

**Chosen:** yes, with all of these pieces:

- **Limits in the contract:** a mandate the owner gives the agent, with a per-invoice cap, a daily cap, allowed merchants, expiry and immediate revocation. If someone takes over the agent's machine, the limits still hold.
- **The agent's own wallet** holding only what it may spend. Outside Lacre, that balance is the real cap.
- **The model never sees decrypted text.** It only receives validated fields: merchant, amount and due date.
- **One tool decides in code:** `lacre_pay_invoice` opens the invoice, verifies the signature against the registry key, checks the mandate and pays. The model only picks which invoice.
- **Runs over MCP**, following the structure of the user's `@pqc-sdk/mcp-server`, with its keys in a keystore with 0600 permissions.

**Rejected:** LangChain. It would add another model's API key and another process to secure.

## 5. Where the ML-DSA-65 signature is verified

**Chosen:** off-chain, with `@pqc-sdk/core` (tested against official NIST vectors, according to its README). The contract adds low-cost bindings:

- Only the owner of the registered ML-DSA key can create invoices.
- Each invoice stores the version of the key it was signed with.
- Amount and merchant are fixed by the contract, not by the signature.
- The signature stays in the event, so anyone can re-verify it later.

**Rejected:** an ML-DSA-65 verifier in Solidity. None is ready to use, writing one means implementing cryptography from scratch, and its gas cost is unknown. SealPay verifies ML-DSA-44, a lower security level.
**No `pq_` prefix:** according to QDay's whitepaper, in Phase 2 their nodes will automatically verify `pq_` functions using QDay's signature format, which is not ML-DSA-65 and is not published. Using that name today could break the contract. It is documented as a migration path instead.

## 6. Where customer and merchant secret keys are stored

**Chosen:** passkey plus password.

1. **Main path:** passkey with the WebAuthn PRF extension. The secret that encrypts the key comes from the device authenticator.
2. **Fallback** where PRF is not available: password with Argon2id (included in `@noble/hashes` 2.4.0) and AES-256-GCM.
3. **Mandatory encrypted backup** when the key is created, so access to invoices is never lost.
4. **Auto-lock:** the decrypted key lives only in memory and is wiped after a period of inactivity.
5. **Strict CSP** with no third-party scripts: while a session is unlocked, the biggest risk is an injected script.

**Rejected:** unencrypted keys in the browser, and server-side custody.
**Pending:** confirm PRF on the demo machine. Final Argon2id parameters are chosen by measuring on the target browsers (see `docs/context/pqc-sdk.md`).

## 7. Web app scope

**Chosen:** static web app, no server, 4 screens:

1. **Keys:** create the key with a passkey, make the encrypted backup and register it in the contract.
2. **Merchant:** create the invoice, encrypt it, sign it and publish it.
3. **Customer:** open the invoice, verify the signature and review merchant, amount and due date before signing the payment.
4. **Receipts and control:** view payments, rotate or revoke keys, and create or revoke the agent's mandate.

**Change from the official kit:** injected browser wallets only; RainbowKit and WalletConnect are removed (external servers and more dependencies).
**Accepted cost:** on mobile, users open the app inside their wallet's browser.
