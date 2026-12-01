---
paths:
  - "web/**"
---

# Rules for Lacre's web app

Full decisions in `docs/context/decisions.md` (6 and 7).

## Architecture

- **Static, no server:** no API routes, no relayer and no database. Remove the kit's `src/app/api/relay`.
- **Injected browser wallets only**, through `viem` directly: EIP-6963 discovery plus a `window.ethereum` fallback for in-wallet mobile browsers. No wagmi (it always installs `@wagmi/connectors`, with WalletConnect, MetaMask SDK and Coinbase), no RainbowKit, no WalletConnect (user decision, 2026-11-30).
- EIP-6963 announcements are untrusted: show the wallet name as plain text and never render their icons.
- Before every signature and transaction, the wallet's `eth_chainId` must equal the app's chain; otherwise refuse and offer `wallet_switchEthereumChain`. Every `eth_sendTransaction` carries `chainId` and `gasPrice` (legacy), and its receipt is read on the app's own RPC, never the wallet's: if our RPC never sees it, tell the user it did not land on this network.
- **Network config is code, not environment:** chain ID, RPC, explorer, tUSD8, Lacre address and deploy block live in `web/src/config/network.ts` (committed, covered by the build ID). The production build ignores environment overrides; only `next dev` and `LACRE_BUILD=test` builds may take the fork's addresses from the environment (`web/build-env.ts`). Until Lacre is deployed to Aevum its address stays empty and the startup check keeps the app disabled.
- Network and reads through `@aevum-kit/aevum`: `getLogsChunked` and `type: "legacy"` transactions.
- Read each invoice using the block number the contract stored.
- All encryption and signing go through `packages/lacre-crypto`; components never call `@pqc-sdk/core` directly.

## The 4 screens

1. **Keys:** create with a passkey, mandatory encrypted backup, register in the contract.
2. **Merchant:** create, encrypt, sign and publish the invoice.
3. **Customer:** open, verify the signature and review merchant, amount and due date **before** signing the payment.
4. **Receipts and control:** payments, rotate or revoke keys, and create or revoke the agent's mandate.

## Secret keys (decision 6)

- Main path: passkey with WebAuthn PRF. Fallback: password with Argon2id and AES-256-GCM.
- The decrypted key lives only in memory and is wiped by the auto-lock.
- Never store unencrypted keys in `localStorage`, `IndexedDB`, cookies, logs or error messages.
- Argon2id parameters are chosen by measuring on the target browsers, not copied from memory.

## CSP and dependencies

- Hosted on Vercel as a static export. The CSP is an HTTP header in `vercel.json`.
- No third-party scripts. `connect-src` limited to `'self'` and the Aevum RPC.
- No `'unsafe-inline'` or `'unsafe-eval'`. Before writing the CSP, read the official Next.js docs on static export with a hash-based CSP.
- The merchant screen generates the invoice salt with `crypto.getRandomValues` (32 bytes) and encrypts only to the payer's registered X-Wing key.
- Every new dependency must be justified; versions pinned in the lockfile.

## Experience (challenge criteria)

- Works on desktop and inside a mobile wallet browser.
- Clear states (pending, confirmed, failed) and plain-language errors.
- Accessible: review with `/ecc:frontend-a11y`. End-to-end tests with `/ecc:e2e-testing`.
