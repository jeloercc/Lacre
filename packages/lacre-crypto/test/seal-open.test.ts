import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { pqc } from '@pqc-sdk/core';
import { encodeSignedMessage, open, seal, signatureContext, type SecretKey } from '../src/index.ts';
import {
  AMOUNT,
  CHAIN_ID,
  CONTRACT,
  makeFixture,
  MERCHANT,
  onChainInvoice,
  openInput,
  OTHER_MERCHANT,
  PAYER,
  PLAINTEXT,
  registryOf,
  rejectsWith,
  sealInput,
  signingRecord,
  type Fixture,
} from './fixtures.ts';

let f: Fixture;
before(async () => {
  f = await makeFixture();
});

// ---------- round trip ----------

test('open returns the original plaintext, looking up the merchant key for the stored version', async () => {
  const input = openInput(f);
  assert.deepEqual(await open(input), PLAINTEXT);
  assert.deepEqual((input.registry as ReturnType<typeof registryOf>).calls, [`${MERCHANT}#1`]);
});

test('the signature covers the fixed 184-byte message for the on-chain fields', async () => {
  const message = encodeSignedMessage({
    chainId: CHAIN_ID,
    contract: CONTRACT,
    invoiceId: f.sealed.invoiceId,
    payer: PAYER,
    amount: AMOUNT,
    ciphertextHash: f.sealed.ciphertextHash,
  });
  assert.equal(await pqc.verify(message, f.sealed.signature, f.merchantKeys.publicKey, { context: signatureContext() }), true);
});

// ---------- the key comes from the registry, for the stored merchant and version ----------

test('a registry record for a different merchant is rejected', async () => {
  const lying = registryOf([]);
  lying.signingKey = async () => signingRecord(OTHER_MERCHANT, 1, f.otherMerchantKeys);
  await rejectsWith('REGISTRY_KEY_MISMATCH', open(openInput(f, { registry: lying })));
});

test('a registry record for a different version is rejected', async () => {
  const lying = registryOf([]);
  lying.signingKey = async () => signingRecord(MERCHANT, 2, f.merchantKeys);
  await rejectsWith('REGISTRY_KEY_MISMATCH', open(openInput(f, { registry: lying })));
});

test('a revoked signing key version is rejected', async () => {
  const registry = registryOf([signingRecord(MERCHANT, 1, f.merchantKeys, true)]);
  await rejectsWith('KEY_REVOKED', open(openInput(f, { registry })));
});

test('a key whose bytes do not match the registry hash is rejected', async () => {
  const forged = { ...signingRecord(MERCHANT, 1, f.otherMerchantKeys), keyHash: signingRecord(MERCHANT, 1, f.merchantKeys).keyHash };
  await rejectsWith('REGISTRY_KEY_MISMATCH', open(openInput(f, { registry: registryOf([forged]) })));
});

test('another merchant registering its own key cannot make our invoice verify', async () => {
  const registry = registryOf([signingRecord(MERCHANT, 1, f.otherMerchantKeys)]);
  await rejectsWith('INVALID_SIGNATURE', open(openInput(f, { registry })));
});

test('an invoice that names a later version (after rotation) does not verify with the old signature', async () => {
  const registry = registryOf([signingRecord(MERCHANT, 1, f.merchantKeys), signingRecord(MERCHANT, 2, f.otherMerchantKeys)]);
  const invoice = onChainInvoice(f, { signingKeyVersion: 2 });
  await rejectsWith('INVALID_SIGNATURE', open(openInput(f, { registry, invoice })));
});

// ---------- the signature is checked before any decryption ----------

/** A real X-Wing secret key whose `bytes` getter records every read (decryption needs them). */
function trackedSecretKey(key: SecretKey<'x-wing'>): { key: SecretKey<'x-wing'>; reads: () => number } {
  let reads = 0;
  const tracked = Object.freeze({
    algorithm: key.algorithm,
    use: key.use,
    get bytes() {
      reads++;
      return key.bytes;
    },
  }) as SecretKey<'x-wing'>;
  return { key: tracked, reads: () => reads };
}

test('with an invalid signature the secret key is never touched (no decryption is attempted)', async () => {
  const tracked = trackedSecretKey(f.payerKeys.secretKey);
  const signature = Uint8Array.from(f.sealed.signature);
  signature[0] = (signature[0] ?? 0) ^ 1;
  await rejectsWith('INVALID_SIGNATURE', open(openInput(f, { signature, payerSecretKey: tracked.key })));
  assert.equal(tracked.reads(), 0);
});

test('the tracking key is read when the signature is valid (so the previous test can fail)', async () => {
  const tracked = trackedSecretKey(f.payerKeys.secretKey);
  assert.deepEqual(await open(openInput(f, { payerSecretKey: tracked.key })), PLAINTEXT);
  assert.ok(tracked.reads() > 0);
});

// ---------- tampering ----------

test('a tampered ciphertext is rejected by the hash check, before any registry lookup', async () => {
  const ciphertext = Uint8Array.from(f.sealed.ciphertext);
  ciphertext[100] = (ciphertext[100] ?? 0) ^ 1;
  const input = openInput(f, { ciphertext });
  await rejectsWith('CIPHERTEXT_HASH_MISMATCH', open(input));
  assert.deepEqual((input.registry as ReturnType<typeof registryOf>).calls, []);
});

test('a swapped ciphertext with a matching hash is rejected by the signature', async () => {
  const other = await seal({ ...sealInput(f), plaintext: new TextEncoder().encode('pay someone else') });
  const invoice = onChainInvoice(f, { ciphertextHash: other.ciphertextHash });
  await rejectsWith('INVALID_SIGNATURE', open(openInput(f, { ciphertext: other.ciphertext, invoice })));
});

test('changing any signed on-chain field makes the signature invalid', async () => {
  const variants = [
    { chainId: 440050n },
    { contract: '0x3333333333333333333333333333333333333334' },
    { invoice: onChainInvoice(f, { invoiceId: '0x' + '44'.repeat(32) }) },
    { invoice: onChainInvoice(f, { payer: '0x5555555555555555555555555555555555555556' }) },
    { invoice: onChainInvoice(f, { amount: AMOUNT + 1n }) },
  ];
  for (const variant of variants) {
    await rejectsWith('INVALID_SIGNATURE', open(openInput(f, variant)));
  }
});

// ---------- wrong decryption key and wrong context ----------

test('the wrong decryption key cannot open the invoice', async () => {
  await rejectsWith('DECRYPTION_FAILED', open(openInput(f, { payerSecretKey: f.otherPayerKeys.secretKey })));
});

test('a signature made with a different context, or none, is rejected', async () => {
  const message = encodeSignedMessage({
    chainId: CHAIN_ID,
    contract: CONTRACT,
    invoiceId: f.sealed.invoiceId,
    payer: PAYER,
    amount: AMOUNT,
    ciphertextHash: f.sealed.ciphertextHash,
  });
  const wrongContext = await pqc.sign(message, f.merchantKeys.secretKey, {
    context: new TextEncoder().encode('lacre-invoice-v0'),
  });
  const noContext = await pqc.sign(message, f.merchantKeys.secretKey);
  await rejectsWith('INVALID_SIGNATURE', open(openInput(f, { signature: wrongContext })));
  await rejectsWith('INVALID_SIGNATURE', open(openInput(f, { signature: noContext })));
});

test('open rejects keys of the wrong algorithm or use before decrypting', async () => {
  await rejectsWith('WRONG_KEY', open(openInput(f, { payerSecretKey: f.payerKeys.publicKey as never })));
  await rejectsWith('WRONG_KEY', open(openInput(f, { payerSecretKey: f.merchantKeys.secretKey as never })));
});
