# @pqc-sdk: what Lacre uses

`pqc-sdk` is the user's own project (https://github.com/jeloercc/pqc-sdk), created before the challenge. Lacre uses it **as an npm dependency**; its code is not copied into the Lacre repo (the challenge requires our own code to be written during the build window).

## Version and API (verified in the `@pqc-sdk/core` 0.12.0 type definitions)

- Encryption (KEM) algorithms: `'ml-kem-512' | 'ml-kem-768' | 'ml-kem-1024' | 'x-wing'`. X-Wing is the X25519 + ML-KEM-768 hybrid (draft-connolly-cfrg-xwing-kem) and is the default.
- Signature algorithms: `'ml-dsa-44' | 'ml-dsa-65' | 'ml-dsa-87'`. **Lacre uses ML-DSA-65.**
- The `pqc` object:
  - `pqc.keys.generate()` (X-Wing) and `pqc.keys.generate({ algorithm: 'ml-dsa-65' })`
  - `pqc.keys.serialize(key)` → string; `pqc.keys.deserialize(string, { algorithm, use })` checks the expected algorithm and use
  - `pqc.encrypt(data, publicKey)` and `pqc.decrypt(ciphertext, secretKey)`
  - `pqc.sign(data, secretKey, { context })` and `pqc.verify(data, signature, publicKey, { context })` → `boolean`
- **`context` must be a `Uint8Array`** of up to 255 bytes. Passing a string throws (tested). Lacre uses `new TextEncoder().encode('lacre-invoice-v1')`.
- When deserializing keys that come from the registry, always pass the expected algorithm and use.

## Real measurements (2026-11-26, headless Chrome 153)

| Measurement | Value |
| --- | --- |
| Small invoice padded to 1 KB and encrypted with X-Wing | 2,174 bytes |
| ML-DSA-65 signature | 3,309 bytes |
| Total per invoice in the event (approx.) | 5.5 KB, which is why a 6 KB transaction gets measured |
| Serialized X-Wing public key | 1,642 characters |
| Serialized ML-DSA-65 public key | 2,626 characters |
| Argon2id, 19 MiB and t=2 (`@noble/hashes` 2.4.0) | 188 ms in headless Chrome; 2,145 ms in the Claude app's file preview |

All 10 checks of the test page passed in Chrome and in the Claude app's file preview: X-Wing round trip, rejection of tampered ciphertext, valid signature, rejection of tampered ciphertext and of a different `context`, error on a string `context`, usable serialized keys, Argon2id and WebAuthn available. **Safari: not tested yet.**

The Argon2id parameters in the test are not final: they are chosen by measuring on the target browsers.

## MCP server structure used as the model

`packages/mcp-server/src/` in the user's repo: `index.ts`, `tools.ts`, `handlers.ts`, `keystore.ts` (plus their tests). According to `keystore.ts`, secret keys stay on disk and never enter the model's context: tools refer to them by id. Lacre's agent copies that structure, with credit, not the whole package.

## Limits stated by the repo itself

No external audit, and not FIPS 140-3 validated. Say so in Lacre's README.
