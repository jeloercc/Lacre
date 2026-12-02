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

## Task 5 design: the vault (approved by the user on 2026-12-01)

Measured facts this design relies on (`@pqc-sdk/core` 0.12.0, `@noble/hashes` 2.4.0, 2026-12-01): an X-Wing secret key is 32 bytes and an ML-DSA-65 secret key is 4,032 bytes, both plain `Uint8Array`s (task 0, finding C). `@noble/hashes` has `argon2idAsync` (pure JS, no WebAssembly, so no CSP change), with `m` in KiB and a `maxmem` cap. The registry assigns a key's version only when `publishKey` runs (`active + 1`) and stores `keyHash = keccak256(serialized public key)`.

### 1. Threat model

**The vault protects** secret keys at rest: the records in IndexedDB and the backup file. Someone who copies the browser profile, the IndexedDB files or the backup file gets only AES-256-GCM ciphertext. To read it they need the passkey (and the user's verification on the authenticator that holds it) or the password, which they can only guess offline at Argon2id cost. Any change to a record or a backup entry (a field, the ciphertext or the IV) is detected and refused.

**The vault cannot protect:**

- **While unlocked**, any script running in the page (a malicious or compromised extension with access to the page, or an XSS despite the CSP) can call the same functions the app calls, read secret bytes during an operation and read what the user types, including the password. The strict CSP, no third-party scripts and auto-lock reduce this risk; they do not remove it.
- **A compromised device or browser** (malware, a keylogger, a modified browser) can take the keys or the password. No browser code can defend against that.
- **Memory is not fully controllable in JavaScript.** The vault zeroes every `Uint8Array` it owns, but the engine, WebCrypto and `@noble` may keep internal copies the app can't reach, and a password typed as a JS string can't be zeroed at all (strings are immutable). Zeroing shortens how long secrets stay in memory; it doesn't guarantee they are gone.
- **A weak password chosen by the user** is limited only by Argon2id's cost; offline guessing has no rate limit.
- **Losing both the passkey and the backup** (or its password) loses the keys. That is why the backup is mandatory.
- **A single RPC (security review 1):** every read the app trusts (invoices, events, the registry, the token's DOMAIN_SEPARATOR, receipts) comes from one HTTPS endpoint, the configured Aevum RPC. The app cross-checks events against storage and the contract address, which catches an inconsistent RPC, not one that lies consistently. A compromised RPC or a TLS-intercepting network could show a fabricated invoice text while the payer pays the real invoice id. Limits: the amount can't be inflated (the token checks the signed value against the stored amount), only the payer's own invoice can be paid, and the funds go to the real merchant. Mitigations: before paying, the pay screen shows the invoice number and its block with an explorer link to check independently; after paying, the receipt's InvoicePaid log must name the invoice, payer, merchant and amount that were shown.
- **The passkey checks (security review 5):** the vault does not verify the assertion's signature (it stores no public key), so the UV flag and the credential ID are read from what the browser reports. The real protection is the PRF output: only the authenticator can produce it, and only the right output decrypts the vault's verifier. The UV and credential checks are defence in depth.
- **CI toolchain (security review 6):** every GitHub Action is pinned to a full commit SHA and Foundry to v1.10.1, but the Foundry binary that `foundry-toolchain` downloads is not checked against a checksum in our workflow. A compromised release download could change what CI builds and tests; it does not reach the web app, which is built locally (deploy note). Recorded, no change now.
- **Evicted storage:** the browser may clear IndexedDB. The app asks for `navigator.storage.persist()`, and the backup is the recovery path.

### 2. Record format (vault records in IndexedDB, entries in the backup file)

One record per secret key version: `(chainId, Lacre contract, account, algorithm, keyVersion)`. Each record is encrypted on its own with AES-256-GCM, with a fresh 12-byte IV from `crypto.getRandomValues` for every encryption, including each re-encryption. IVs are never derived or counted, and an IV is never reused with the same key.

The **additional data (AAD)** is a fixed-width binary header, built by one function from the stored fields and checked on every decrypt. It is not JSON, so there is no ambiguity. Format version 1, 150 bytes, big-endian:

| Offset | Bytes | Field |
| --- | --- | --- |
| 0 | 8 | Magic `LACREVLT` (ASCII) |
| 8 | 1 | Format version = `1` |
| 9 | 1 | Purpose: `1` vault record, `2` backup entry, `3` vault verifier (domain separation: none can be passed off as another) |
| 10 | 1 | KDF type: `1` passkey PRF + HKDF, `2` Argon2id + HKDF |
| 11 | 4 | Argon2id `m` in KiB (`0` for PRF) |
| 15 | 1 | Argon2id `t` (`0` for PRF) |
| 16 | 1 | Argon2id `p` (`0` for PRF) |
| 17 | 16 | KDF salt (16 random bytes) |
| 33 | 8 | Chain ID |
| 41 | 20 | Lacre contract address |
| 61 | 20 | Account (the EVM address that owns the key) |
| 81 | 1 | Key algorithm: `1` X-Wing, `2` ML-DSA-65 |
| 82 | 1 | Key use: `1` secret |
| 83 | 3 | Key version (`uint24`, as on-chain; `0` = generated but not registered yet) |
| 86 | 32 | `keccak256` of the serialized public key (the registry's `keyHash`): binds the secret to its public key |
| 118 | 32 | SHA-256 of the passkey credential ID (zeros for the password path): binds a record to its credential |

Chain ID, contract, public key hash and credential ID hash were added to the fields first asked for, and the user kept all four. Key versions only mean something on one contract on one chain, and the public key hash stops a record from being paired with a different public key. **Backup entries never depend on the passkey:** their credential ID hash is always zeros and their KDF is always Argon2id, so a backup opens on any device and domain with the password alone (user decision).

The stored record holds the same fields in readable form, plus `iv`, `ciphertext` and the serialized public key. On read, the AAD is rebuilt from the stored fields, so changing any of them makes decryption fail. The checks run in this order, and each runs only after the previous one passed:

1. strict shape and type check (unknown fields or wrong types are refused);
2. format version: anything other than `1` is refused with `UNSUPPORTED_FORMAT`, before any decryption, and the record is left untouched;
3. KDF parameters within bounds (section 4);
4. AES-GCM decrypt;
5. the decrypted length is exactly 32 bytes (X-Wing) or 4,032 bytes (ML-DSA-65).

**Verifier (added during implementation):** with no key stored yet, nothing would prove an unlock used the right password, and new keys would then be encrypted under a wrong key. So the vault's metadata also holds 32 zero bytes encrypted under the vault key, with purpose `3` and the key fields of the AAD set to zero. Unlock must decrypt it, or it fails with `WRONG_SECRET`.

**Unregistered keys (version 0):** a key is generated and backed up before it is registered, so its record and backup entry carry version `0` and the public key hash. After the `publishKey` receipt (read on our RPC), the vault reads the assigned version from the `KeyPublished` event, requires `keyHash` to match, re-encrypts the record with the real version and a new IV, and replaces it in one IndexedDB transaction. Importing a version-0 backup entry later does the same lookup by `keyHash`. If the key was never registered, it stays version 0 and can't be used for invoices.

### 3. Passkey path (main)

- **Creation:** `navigator.credentials.create` with `rp.id` = the page's domain, `authenticatorSelection: { residentKey: "required", userVerification: "required" }` and `extensions: { prf: {} }`. Continue only if `getClientExtensionResults().prf.enabled === true`; otherwise offer the password path.
- **Every unlock:** `navigator.credentials.get` with `allowCredentials: [stored credential ID]`, `userVerification: "required"` and `extensions: { prf: { eval: { first: PRF_INPUT } } }`.
  - The vault also reads the UV flag (bit 2 of the flags byte in `authenticatorData`) and refuses if it is not set. The browser's `required` is not trusted alone.
- **PRF input:** fixed and app-specific, `PRF_INPUT = SHA-256("lacre/vault/prf-input/v1")` (32 bytes, a constant in code). The browser also prefixes it with `"WebAuthn PRF\0"` before the authenticator sees it.
- **Key derivation:** `HKDF-SHA-256(ikm = PRF output (32 bytes), salt = the vault's 16-byte random salt, info = "lacre/vault/v1/aes-256-gcm/prf")`. The result is imported straight into WebCrypto as a **non-extractable** AES-GCM `CryptoKey` (`importKey("raw", ikm, "HKDF", false, ["deriveKey"])`, then `deriveKey(..., extractable: false, ["encrypt", "decrypt"])`).
- **Zeroing:** the PRF output buffer and every copy of the HKDF input are zeroed with `fill(0)` right after `importKey`, including when an error occurs.
- **Stored:** the credential ID (public), the vault salt and the records. The PRF output and the derived key are never stored, sent or logged.
- **At setup** (approved plan): after creation, two `get()` calls must return identical PRF output before any key is encrypted under it. Otherwise refuse and offer the password path.
- **Note J:** the credential is bound to the domain, so a vault locked on localhost won't unlock on the Vercel domain. The backup file is how keys move between domains and devices.

### 4. Password path (fallback, and always for the backup)

- **Normalization:** `password.normalize("NFKC")` before anything else, so the same password typed on any device or keyboard gives the same bytes. Length is counted in Unicode code points (`[...normalized].length`) after normalization.
  - Minimum 15 code points (NIST SP 800-63B-4, single factor) and maximum 256, which bounds the work; no other composition rules.
  - Then UTF-8 encode. The byte array is zeroed after use; the original string can't be (section 1).
- **Argon2id:** `argon2idAsync(passwordBytes, salt, { m, t, p, dkLen: 32, maxmem })` with a 16-byte random salt per vault or backup. It runs on the main thread (no Worker, see section 9), so **the app shows a "working" state and lets it render before the computation starts (addition C)**. Measured in Node 26 at the floor: about 0.4 s per run.
  - Floor: the approved `m = 19,456 KiB (19 MiB)`, `t = 2`, `p = 1`. Final values are measured in task 6 and approved before `decisions.md` changes.
  - Every record and backup stores its own `m, t, p`. The vault **refuses parameters below the floor** (a downgraded record or backup) **and above a ceiling** (`m ≤ 262,144 KiB (256 MiB)`, `t ≤ 10`, `p = 1`), so a crafted backup can't hang or crash the tab. `maxmem` is set to the ceiling.
- **Key derivation:** the Argon2id output is the HKDF input, with info `"lacre/vault/v1/aes-256-gcm/password"` (backup: `"lacre/backup/v1/aes-256-gcm"`). Same non-extractable import and zeroing as section 3.

### 5. Backup file

- **Format:** JSON, `application/json`, named `lacre-backup-<account short>-<date>.json`. Structure: `{ "format": "lacre-backup", "version": 1, "kdf": { "type": "argon2id", "m", "t", "p", "salt" }, "chainId", "contract", "account", "entries": [ { "algorithm", "use": "secret", "keyVersion", "publicKey", "publicKeyHash", "iv", "ciphertext" } ] }`. Binary fields are base64url.
- **Contents:** only public keys, encrypted secret keys and KDF parameters. Never a plaintext secret, the password, a PRF output or the passkey credential.
  - It is always protected by a backup password through Argon2id (purpose byte `2`), even when the vault itself uses a passkey, because a passkey can't move between domains (note J).
  - The backup password follows the same rules as section 4 and may equal the vault password (different salt, different HKDF info).
- **Reading (untrusted file):**
  - size cap 1 MiB;
  - strict schema: unknown fields, duplicates and wrong types are refused, and at most 64 entries;
  - KDF bounds from section 4;
  - every entry's AAD is rebuilt from the file's fields;
  - `publicKeyHash` must equal `keccak256(publicKey)`.
- **Re-import check before registration (mandatory):** after saving, the user must select the file again and enter the backup password. For each entry the vault then:
  1. decrypts it;
  2. checks that the bytes equal the in-memory key it just made;
  3. checks that the secret matches its public key with a real operation through `@lacre/crypto`: for X-Wing, encrypt a random 32-byte probe to the public key and decrypt it with the secret; for ML-DSA-65, sign a random probe with context `lacre-backup-check-v1` and verify it.
  4. zeroes everything.

  "Register on-chain" unlocks only after every entry passes. A new helper, `checkKeyPair`, goes into `packages/lacre-crypto`, because components never call `@pqc-sdk/core` directly.
- **Domain separation in `checkKeyPair` (addition B):** the ML-DSA-65 check signs 32 random bytes with its own context `lacre-keycheck-v1`, never `lacre-invoice-v1`, so a check signature can never pass as an invoice signature. The probe and its signature or ciphertext are zeroed or dropped right after; the result is never stored or sent.
- **Rotation and import:** a new backup is required after every rotation (it contains every retained version). Importing a backup adds the missing records to the vault (re-encrypted under the vault's own KDF) and never overwrites an existing record with different content.

### 6. Lock and memory

- **Unlocked means** the vault holds only the non-extractable AES `CryptoKey` (its bytes are never exposed to JS) in a module-level variable, not in React state.
  - A secret key is decrypted only for the one operation that needs it (`open`, `seal`, a key check), passed to `@lacre/crypto`, and zeroed in a `finally` block right after, on both success and error.
  - No decrypted key stays in memory between operations.
- **Zeroed:** every decrypted secret `Uint8Array`, the PRF output, the Argon2id output, the password bytes and every HKDF input buffer.
- **Lock** drops the `CryptoKey` reference and zeroes anything still held. It happens:
  - when the user clicks Lock;
  - after 5 minutes without input;
  - on `pagehide` and on `freeze` (user decision): not on `visibilitychange`, so switching tabs does not lock. A page restored from the back/forward cache comes back locked: `pagehide` already locked it, and `pageshow` with `persisted` locks again as a safeguard;
  - when the wallet's account or chain changes;
  - when the startup check fails.

  The password field is cleared after every attempt.
- **Never logged or shown:** secret bytes, passwords, PRF output and KDF output never reach `console.*`, error messages or `error.cause`, React state or props as strings, URLs, `localStorage`/`sessionStorage`, or analytics (there are none).
  - Vault errors carry a code and a fixed message only (`WRONG_SECRET`, `TAMPERED`, `UNSUPPORTED_FORMAT`, `KDF_OUT_OF_BOUNDS`, `UV_MISSING`, `PRF_UNAVAILABLE`, `BACKUP_MISMATCH`).
  - Tampered data and a wrong password both show "Could not unlock: wrong password, wrong passkey or damaged data". AES-GCM can't tell them apart, and the app doesn't guess.
- **Test enforcement:**
  - one test fails if the vault modules call `console` at all;
  - one test runs every vault operation, including failures, with `console` captured, and fails if any secret byte appears in hex or base64 in the output or in an error's `message` or `cause`.

### 7. Key rotation and old versions

- Rotation generates a new pair, backs it up (all versions), re-imports it, then publishes it (version `n+1`). Earlier versions stay in the vault.
- **X-Wing (encryption) secrets are kept for every version, revoked ones included,** because an invoice stores `payerKeyVersion` and `open()` needs the secret for exactly that version. To read an old invoice, the vault decrypts the record for `(account, X-Wing, payerKeyVersion)`.
- **ML-DSA-65 (signing) secrets of old versions are deleted** once the new version is confirmed on our RPC and the user confirms: old signatures verify with public keys from the registry, so an old signing secret is only a liability. The user is told that **older backup files still contain them**; the next backup no longer does.
- **A rotation needs a new backup (addition A):** a new key version is not in the old backup file, so the rule for first registration applies. The user exports a new backup and passes the re-import check before the new version can be published.
- A revoked or replaced key is never used to seal or sign a new invoice. The vault refuses to return the secret of a non-active version for signing.

### 8. Tests (written first, `node:test` in `web/test` plus `packages/lacre-crypto` for `checkKeyPair`)

1. A wrong password fails with `WRONG_SECRET`, and nothing is returned.
2. Tampering is detected: changing each AAD field (every byte of the header, via each stored field), one ciphertext byte, the GCM tag or one IV byte each fails.
3. A wrong PRF output (different 32 bytes) fails, and a missing UV flag fails with `UV_MISSING`.
4. IVs: 1,000 encryptions give 1,000 distinct IVs, and re-encryption after registration uses a new IV.
5. Zeroing: after `lock()`, and after every operation (success and error), every buffer the vault handed out or derived is all zeros; the vault holds no `CryptoKey` after lock.
6. Password rules: NFKC (the same password composed and decomposed unlocks the same record), counted in code points (14 emoji refused, 15 accepted), maximum 256.
7. KDF bounds: parameters below the floor or above the ceiling are refused before Argon2id runs.
8. Backup: a round trip (export, import, identical keys); the re-import check passes for a good file and fails with `BACKUP_MISMATCH` for a file from another key; oversized, malformed or unknown-field files are refused; no plaintext secret appears anywhere in the file.
9. Old or unknown format: a record or backup with version `0` or `2`, or a wrong magic, fails with `UNSUPPORTED_FORMAT` without trying to decrypt, and the stored data is unchanged.
10. Domain separation: a vault record can't be decrypted as a backup entry, nor the reverse.
11. Version 0 to registered: re-encryption requires the `keyHash` to match the `KeyPublished` event.
12. No secrets in output: the console and error-message checks from section 6.

The browser-only parts (WebAuthn, IndexedDB, `pagehide`) are covered by the Playwright test in task 10 with a virtual authenticator (`hasPrf`). The unit tests inject the PRF output and an in-memory store.

### 9. Security review of this design (`/ecc:security-review`, 2026-12-01)

Checklist areas that don't apply to a serverless vault: SQL, CSRF, cookies and server rate limiting. Findings from the areas that do apply, now part of the design:

1. **Authentication (passkey):** besides the UV flag, the assertion's `rawId` must equal the stored credential ID. Otherwise refuse: a different credential's PRF output must never be fed to HKDF.
2. **Blockchain (version 0 to registered):** the `KeyPublished` lookup goes through our RPC, filtered by the record's own account, kind and `keyHash`, from the `publishKey` receipt's block. The event's `account` must equal the record's account. Anyone can publish a copy of someone else's public key, so matching on `keyHash` alone is not enough.
3. **Input validation (backup file):** each export gets a fresh 16-byte salt, and so a fresh key. File type is judged by parsing the content, never by name or MIME type. The 1 MiB cap is checked on `file.size` before reading.
4. **Input validation (IndexedDB):** stored records are parsed with the same strict schema as the backup. A page script could have written them, so they are untrusted data too.
5. **CSP:** Argon2id runs with `argon2idAsync` on the main thread, yielding to the UI. A Web Worker would need `worker-src 'self'` (the CSP is `default-src 'none'`), so none is used. Changing that later would be a CSP change, decided with the user.
6. **Sensitive data:**
   - The backup download uses a `Blob` URL that is revoked right after the click.
   - Secrets are never copied to the clipboard.
   - The error codes from section 6 are the only thing that error boundaries and the Next.js error page can show.
7. **Concurrency (two tabs):**
   - Writes are a compare-and-set in one IndexedDB transaction: a record is replaced only if its stored ciphertext is still the one that was read; otherwise the operation stops and asks the user to reload.
   - Each tab unlocks and auto-locks on its own.
8. **Dependencies:** no new dependency. The Argon2id wrapper and `checkKeyPair` go in `packages/lacre-crypto`, which already pins `@noble/hashes` 2.4.0. Checked in its source (`argon2.js`, 2.4.0, 2026-12-01). `@noble/hashes` zeroes with `clean()` (`fill(0)`):
   - the 19 MiB working matrix `B` and `B_final` as soon as the output exists;
   - on an aborted async run, `B` and the address block;
   - the initial hash `H0`, its input buffer `BUF`, the per-block scratch `A2_BUF`, the inner hash's `V`/`T`, and any inputs it converted from strings;
   - the BLAKE2 state, which it destroys after the initial hash.

   It does not zero its 32-byte output (the caller's; the vault zeroes it after HKDF), and its own comment calls the cleanup best-effort, because the JS engine may keep copies (already a limit in section 1). No new limit.

Known, accepted risks: offline guessing of the backup password (bounded by Argon2id cost and the 15-code-point minimum), and replay of an older encrypted record by someone who can write to IndexedDB. A replayed record decrypts only to a key the account already had, and the vault refuses to sign with a non-active version.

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
6. Keys screen (done). Argon2id measurement moved after task 10 (see below).
7. Merchant screen.
8. Customer screen and `pay.ts`, test first (F).
9. Receipts and control screen.
10. Playwright on the fork (G, H), accessibility review, security review, `/verify`.

### After task 10: measure Argon2id (approved in principle by the user, 2026-12-01)

The current values (19 MiB, t=2, p=1) already meet the approved floor; the benchmark refines them later.

**Outcome (2026-12-01):** only Safari on the Mac produced usable results (median 0.7 s at 19 MiB, t=2; 1.1 s at 19 MiB, t=3); the phone runs did not reach the server and the user stopped the benchmark. Decided: vault 19 MiB, t=2, p=1; backup 19 MiB, t=3, p=1; import ceiling unchanged at 32 MiB, t=3. Recorded with the reasoning in `docs/context/decisions.md` (decision 6).

- **Targets:** Safari on the Mac, the MetaMask in-app browser on the user's phone, and that phone's default browser. Don't assume the phone's platform.
- **Tool:** a standalone page in `tools/argon2-bench/`, outside `web/`, so the production build, its build ID and `vercel.json` don't change. It is bundled from the same pinned `@noble/hashes` 2.4.0 with `esbuild`, added as an explicit dev dependency at the exact version already in the lockfile (0.28.2) instead of relying on the transitive copy. The bundle output is git-ignored.
- **Server:** a small `node:http` server that serves only the benchmark's own files. It runs only while the user measures and is stopped right after.
- **Measured:** `m` of 19, 32, 46 and 64 MiB × `t` of 2 and 3, with `p = 1`. The page shows the median and worst time and any out-of-memory failure, for the user to copy; it sends nothing anywhere.
- **Choosing the values:** the largest setting that stays under about 1 to 1.5 s on the slowest target, never below the floor. The user approves it; then `decisions.md` and the vault default change together.

### Task 10: browser-only parts the Playwright run must cover

The vault's unit tests run in Node with an in-memory store and injected PRF output. These parts run only in a browser and are covered in the Playwright run on `make fork` (Chromium):

1. **Passkey prompts** with a CDP virtual authenticator (`hasPrf: true`, `hasUserVerification: true`, `isUserVerified: true`): creation with PRF enabled, the two setup `get()` calls, unlock, and refusal when user verification fails (`isUserVerified: false`) or PRF is unavailable (`hasPrf: false`, so the screen offers the password path).
2. **IndexedDB persistence across a reload:** create the vault and keys, reload, unlock again (passkey and password), and the keys are still there and still open.
3. **A stale second-tab write is refused:** two pages on the same origin; tab B changes a record (for example confirms a registration); tab A's write based on its earlier read fails with `CONFLICT` and the screen asks to reload. Nothing is overwritten.
4. **Back/forward cache restore comes back locked:** unlock, navigate away, go back (`page.goBack()`, with bfcache-eligible pages); the vault is locked and asks to unlock again. Also: switching tabs does not lock, and 5 idle minutes do (with Playwright's clock control).

## Minimum tests

1. `web/test` (`node:test`): the vault rejects a wrong password, changed AAD and tampered ciphertext; IVs never repeat; lock zeroes key bytes; password length counted in code points; `pay.ts` refuses a mismatched domain, wrong signer, wrong account or wrong chain; the `/pay` id check; the plaintext schema limits.
2. CSP test after the build: every inline script and style is hashed; no `unsafe-*`; no `style=` attributes; no `/api` route; no `localhost` or `127.0.0.1` in production headers; nothing from `web/e2e` in `web/out`; the committed `vercel.json` matches a fresh build.
3. One Playwright test on `make fork`: Keys (PRF and password), backup, registration, merchant creates, customer opens and pays, receipt shown; a tampered invoice keeps Pay disabled; fails on any CSP violation or console error.
