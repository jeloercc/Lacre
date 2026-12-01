# Step 6 plan: static web app

Approved by the user on 2026-11-30. `docs/context/decisions.md` stays authoritative; any conflict is reported to the user, not decided here.

## Decisions taken with the user

1. **No wagmi.** `wagmi` 2.19.5 always installs `@wagmi/connectors` 6.2.0 (MetaMask SDK, WalletConnect, Coinbase, Porto, Safe), which brings the `decode-uri-component`, `zod` 3.22.4 and `uuid` 8.3.2 alerts. The app uses `viem` directly with EIP-6963 discovery plus a `window.ethereum` fallback. `wagmi` and `@tanstack/react-query` are removed.
2. **Argon2id minimum:** 19 MiB, t=2, p=1. Measured on Safari and in a mobile wallet browser; final values are proposed to the user and approved before `decisions.md` changes.
3. **Playwright:** `@playwright/test` 1.65.1, dev only. Ask the user before the browser download runs.

## Requirements

1. Static export only; no server routes (`api/relay` removed); no RainbowKit or WalletConnect.
2. PQ secret keys generated in the browser, never stored or sent in plaintext; at rest AES-256-GCM with a key from passkey PRF (main) or Argon2id (fallback); non-extractable WebCrypto keys where possible.
3. Mandatory encrypted backup before on-chain registration. Auto-lock on inactivity zeroes decrypted key bytes.
4. Decrypted invoice content rendered as plain text only; it is data, never instructions.
5. Review-then-pay: Pay is enabled only after `open()` succeeds against the on-chain record and registry key, the connected account is the payer, and the amount shown comes from the chain.
6. EIP-3009 `receiveWithAuthorization` only, signed in the injected wallet; EIP-712 domain built like the step 5 e2e and checked against the token's `DOMAIN_SEPARATOR()` before signing; window and nonce as the contract requires; legacy transactions.
7. Strict CSP as a Vercel header (see below).
8. No third-party scripts, fonts, analytics or CDNs; exact versions; every new dependency justified.
9. Resolve the Dependabot alerts in the web dependencies; list any that remain.

### Additions (user, 2026-11-30)

- **A. Wallet chain check:** before every signature and transaction, the wallet's `eth_chainId` must equal the app's chain. Otherwise refuse and offer `wallet_switchEthereumChain`; never sign on the wrong chain.
- **B. Startup check:** the RPC's `eth_chainId` matches the config, and there is contract code at the Lacre and tUSD8 addresses. Otherwise show an error and disable every action.
- **C. Secret keys as bytes:** confirmed in task 0 (below). Secret keys are never serialized to a string.
- **D. Vault:** a fresh random 12-byte IV for every AES-GCM encryption, never reused. Vault and backup passwords: at least 15 characters (NIST SP 800-63B-4, single-factor), counted as Unicode code points, no other composition rules.
- **E. EIP-6963 announcements are untrusted:** the wallet name is shown as plain text; icons are not rendered (they are `data:` URIs and `img-src` stays `'self'`).
- **F. Untrusted input:** the `/pay` id must be exactly 32 bytes of hex or the page refuses it. The plaintext schema rejects control and bidi characters and caps field sizes so the padded plaintext always fits. The pay screen shows on-chain verified fields (amount, payer, merchant) apart from the merchant's text, which is labeled as written by the merchant.
- **G. Test wallet:** holds no private key. It forwards `eth_sendTransaction` and `eth_signTypedData_v4` to anvil's unlocked dev accounts over RPC, lives only under `web/e2e`, and is injected by the test. A check fails if anything from it appears in `web/out`.
- **H. Playwright serving:** `web/out` is served with the generated security headers by a small `node:http` server (no new dependency). The test build may add the fork URL to `connect-src`. The test fails on any CSP violation or console error. The CSP test fails if the production headers contain `localhost` or `127.0.0.1`.
- **I.** No `interest-cohort` in `Permissions-Policy`.
- **J.** A passkey PRF key is bound to the site's domain: keys locked on localhost won't unlock on the Vercel domain. The Keys screen says that the backup file is how keys move.

## Task 0 findings (2026-11-30)

- **WebAssembly:** none in `@pqc-sdk/core` 0.12.0, any `@noble/*`, `viem` 2.57.12, `@wagmi/core` or `@wagmi/connectors` (no `WebAssembly.` in their installed code). No `'wasm-unsafe-eval'`.
- **Inline scripts:** a build of the kit's `/docs` page has 24 inline scripts (Turbopack bootstrap and `self.__next_f.push(...)` page data) and one inline `<style>`; they differ per page. Next 16's bundled CSP guide (`next/dist/docs/01-app/02-guides/content-security-policy.md`) says nonces need dynamic rendering, and its experimental SRI only covers external files. So the CSP uses per-route sha256 hashes computed from `web/out` after the build.
- **Vercel headers:** Vercel's docs don't say whether a `vercel.json` written during the build is read. They do document per-path headers in the Build Output API (`.vercel/output/config.json`, `version: 3`, `routes` entries with `headers`) and `vercel deploy --prebuilt` uploading `.vercel/output`. Chosen path, which keeps decision 7 ("the CSP is an HTTP header set in `vercel.json`"): make the build deterministic, commit the generated `vercel.json`, and add a test that rebuilds and fails if any hash differs from the committed file. If the build is not deterministic, stop and ask the user; the fallback is the Build Output API with `--prebuilt`, which changes how decision 7 is worded. Confirm the headers on the first preview deploy.
- **Chrome test authenticator:** the DevTools protocol's `WebAuthn.VirtualAuthenticatorOptions` has `hasPrf` ("If set to true, the authenticator will support the prf extension"), not marked experimental (`ChromeDevTools/devtools-protocol`, `json/browser_protocol.json`). The Playwright test can cover both the PRF path and the password path.
- **Secret keys as bytes (C):** in `@pqc-sdk/core` 0.12.0 a key is a plain object `{ algorithm, use, bytes: Uint8Array }`. `generate` returns that object; `sign` and `decrypt` call `requireKey`, which checks only the shape (`isBytes`), kind, use and length, and then use `key.bytes` directly. So the vault encrypts `secretKey.bytes` and rebuilds `{ algorithm, use: 'secret', bytes }`; `pqc.keys.serialize` is never called on a secret key. Limit: noble may make internal copies during a call that the app can't zero.

## Deploy note: same toolchain as the local build

The Vercel build must use the same Node and pnpm versions as the local build (Node 26.13, pnpm 10.8.1, see `CLAUDE.local.md` and `packageManager` in `package.json`). The inline scripts the CSP hashes depend on the toolchain: on 2026-12-01 the CI `web` job on Node 22 produced different inline scripts from Node 26 and failed the `vercel.json` check, while the `packages` job on Node 26 matched. Because `pnpm build` runs `node ../tools/csp-headers.mjs --check`, any mismatch fails the deploy instead of shipping pages whose scripts the CSP blocks.

Node is pinned in `.node-version` (26.13.1, read by every CI job) and `engines.node` is `26.x`. Vercel offers Node 26.x but only guarantees the major version and rolls out minor and patch updates itself, so a build on Vercel can drift from ours and the check would then fail the deploy. **Preferred deploy:** build locally with the pinned toolchain, run the tests, then `vercel deploy --prebuilt`, so the shipped files are exactly the ones the tests checked. The final choice is made with the user at deploy time.

## Network config (user decision, 2026-12-01)

Public network values (chain ID, RPC URL, explorer URL, tUSD8, Lacre address and deploy block) live in one committed file, `web/src/config/network.ts`, not in `.env`. The production build reads only that file and ignores environment overrides, so the addresses are reviewed in git, covered by the build ID and identical on every machine. Only `next dev` and test builds (`LACRE_BUILD=test`) may point the app at the fork through `LACRE_FORK_LACRE` and `LACRE_FORK_DEPLOY_BLOCK` (`web/build-env.ts`). `tools/csp-headers.mjs` refuses an export that references a local RPC, and a test rebuilds with hostile environment values and requires identical output. The Lacre address stays empty until the Aevum deploy; the startup check keeps the app disabled until then.

Transactions: every `eth_sendTransaction` carries `chainId` and an explicit `gasPrice` (legacy), and the receipt is read on the app's own RPC, not the wallet's. If our RPC never sees the transaction, the user is told it did not land on this network.

## The 4 screens

1. **Keys (`/keys`):** generate X-Wing and ML-DSA-65 pairs in the browser; lock them with passkey PRF (checked at creation, then two `get()` calls must return identical output) or a password; mandatory backup file (Argon2id + AES-256-GCM), re-selected and decrypted before "Register on-chain" unlocks; `publishKey`; note J.
2. **Merchant (`/merchant`):** payer, amount, description, due date; the payer's active X-Wing key from the registry, hash checked; 32-byte salt from `crypto.getRandomValues`; `seal`; `createInvoice`; shows the `/pay?id=` link.
3. **Customer (`/pay?id=`):** id check (F); `invoiceOf(id)` and the event at the stored block; `open()`; strict schema; on-chain fields shown apart from the merchant's text, all as plain text; Pay enabled only per requirement 5.
4. **Receipts and control (`/receipts`):** the account's events via `getLogsChunked`; rotate and revoke key versions; cancel invoices; `setMandate`, `setMerchantAllowed`, `revokeMandate`, including the state before the agent's `acceptOwner`.

Every screen: auto-lock after 5 minutes of inactivity and on manual lock, zeroing key bytes; checks A and B.

## CSP and headers (every route)

```
Content-Security-Policy:
  default-src 'none'; script-src 'self' 'sha256-…' (per route, generated);
  style-src 'self' ['sha256-…' if any]; img-src 'self'; font-src 'self';
  connect-src 'self' https://rpc-test.qday.info [test build only: http://127.0.0.1:8555];
  manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none';
  object-src 'none'; upgrade-insecure-requests
Permissions-Policy: publickey-credentials-create=(self), publickey-credentials-get=(self),
  camera=(), microphone=(), geolocation=(), payment=(), usb=()
Strict-Transport-Security: max-age=63072000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
X-Frame-Options: DENY
```

## Dependencies

- Remove: `@rainbow-me/rainbowkit` 2.2.11, `wagmi` 2.19.5, `@tanstack/react-query` 5.90.2.
- Upgrade: `next` 16.4.3 → 16.4.6 (released 2026-11-09; the 7 Next.js advisories are fixed from 16.4.5).
- Pin exactly: `@types/node`, `@types/react`, `@types/react-dom`.
- Add: `@lacre/crypto` (`workspace:*`); `@playwright/test` 1.65.1 (dev).

## Order of work (one commit per task, `/verify` before each, ask before every push)

0. Research (this document).
1. Dependencies.
2. Static shell: `output: "export"`, kit pages and `api/relay` deleted, system fonts.
3. CSP generator, `vercel.json`, determinism and CSP tests.
4. Wallet layer (EIP-6963, A, E), startup check (B), `packages/aevum/src/lacre-invoice.ts`.
5. Vault, test first (C, D).
6. Keys screen; measure Argon2id.
7. Merchant screen.
8. Customer screen and `pay.ts`, test first (F).
9. Receipts and control screen.
10. Playwright on the fork (G, H), accessibility review, security review, `/verify`.

## Minimum tests

1. `web/test` (`node:test`): the vault rejects a wrong password, changed AAD and tampered ciphertext; IVs never repeat; lock zeroes key bytes; password length counted in code points; `pay.ts` refuses a mismatched domain, wrong signer, wrong account or wrong chain; the `/pay` id check; the plaintext schema limits.
2. CSP test after the build: every inline script and style is hashed; no `unsafe-*`; no `style=` attributes; no `/api` route; no `localhost` or `127.0.0.1` in production headers; nothing from `web/e2e` in `web/out`; the committed `vercel.json` matches a fresh build.
3. One Playwright test on `make fork`: Keys (PRF and password), backup, registration, merchant creates, customer opens and pays, receipt shown; a tampered invoice keeps Pay disabled; fails on any CSP violation or console error.
