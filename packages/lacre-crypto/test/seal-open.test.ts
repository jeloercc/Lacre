import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { pqc, type KeyPair } from '@pqc-sdk/core';
import {
  encodeSignedMessage,
  keccak256,
  LacreCryptoError,
  open,
  parseEncryptionPublicKey,
  parseSigningPublicKey,
  registryKeyHash,
  seal,
  signatureContext,
  type InvoiceFields,
  type SealedInvoice,
  type SealInput,
} from '../src/index.ts';

const CHAIN_ID = 44005n;
const CONTRACT = '0x3333333333333333333333333333333333333333';
const MERCHANT = '0x1111111111111111111111111111111111111111';
const PAYER = '0x5555555555555555555555555555555555555555';
const SALT = '0x2222222222222222222222222222222222222222222222222222222222222222';
const AMOUNT = 10_000n;
const PLAINTEXT = new TextEncoder().encode('{"items":[{"desc":"Design work","qty":1}],"due":"2026-12-31"}');

let payerKeys: KeyPair<'x-wing'>;
let otherPayerKeys: KeyPair<'x-wing'>;
let merchantKeys: KeyPair<'ml-dsa-65'>;
let otherMerchantKeys: KeyPair<'ml-dsa-65'>;
let sealed: SealedInvoice;

function sealInput(): SealInput {
  return {
    plaintext: PLAINTEXT,
    chainId: CHAIN_ID,
    contract: CONTRACT,
    merchant: MERCHANT,
    salt: SALT,
    payer: PAYER,
    amount: AMOUNT,
    payerEncryptionKey: payerKeys.publicKey,
    merchantSigningKey: merchantKeys.secretKey,
  };
}

/** What a client reads from the contract and the InvoiceCreated event. */
function onChainFields(overrides: Partial<InvoiceFields> = {}): InvoiceFields {
  return {
    chainId: CHAIN_ID,
    contract: CONTRACT,
    invoiceId: sealed.invoiceId,
    payer: PAYER,
    amount: AMOUNT,
    ciphertextHash: sealed.ciphertextHash,
    ...overrides,
  };
}

async function rejectsWith(code: string, promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => error instanceof LacreCryptoError && error.code === code);
}

before(async () => {
  payerKeys = await pqc.keys.generate({ algorithm: 'x-wing' });
  otherPayerKeys = await pqc.keys.generate({ algorithm: 'x-wing' });
  merchantKeys = await pqc.keys.generate({ algorithm: 'ml-dsa-65' });
  otherMerchantKeys = await pqc.keys.generate({ algorithm: 'ml-dsa-65' });
  sealed = await seal(sealInput());
});

// ---------- round trip ----------

test('seal then open returns the original plaintext', async () => {
  const plaintext = await open({
    ciphertext: sealed.ciphertext,
    signature: sealed.signature,
    fields: onChainFields(),
    merchantSigningKey: merchantKeys.publicKey,
    payerSecretKey: payerKeys.secretKey,
  });
  assert.deepEqual(plaintext, PLAINTEXT);
});

test('seal returns the invoice id, hash and an ML-DSA-65 signature over the fixed message', async () => {
  assert.equal(sealed.ciphertextHash, keccak256(sealed.ciphertext));
  assert.equal(sealed.signature.length, 3309);
  const message = encodeSignedMessage(onChainFields());
  const valid = await pqc.verify(message, sealed.signature, merchantKeys.publicKey, { context: signatureContext() });
  assert.equal(valid, true);
});

test('ciphertext size does not reveal the plaintext length within a 1 KB block', async () => {
  const short = await seal({ ...sealInput(), plaintext: new Uint8Array(1) });
  const long = await seal({ ...sealInput(), plaintext: new Uint8Array(1000) });
  assert.equal(short.ciphertext.length, long.ciphertext.length);
});

// ---------- tampering ----------

test('a tampered ciphertext is rejected before decryption (hash mismatch)', async () => {
  const tampered = Uint8Array.from(sealed.ciphertext);
  tampered[100] = (tampered[100] ?? 0) ^ 1;
  await rejectsWith(
    'CIPHERTEXT_HASH_MISMATCH',
    open({
      ciphertext: tampered,
      signature: sealed.signature,
      fields: onChainFields(),
      merchantSigningKey: merchantKeys.publicKey,
      payerSecretKey: payerKeys.secretKey,
    }),
  );
});

test('a swapped ciphertext with a matching hash is rejected by the signature', async () => {
  const other = await seal({ ...sealInput(), plaintext: new TextEncoder().encode('pay someone else') });
  await rejectsWith(
    'INVALID_SIGNATURE',
    open({
      ciphertext: other.ciphertext,
      signature: sealed.signature,
      fields: onChainFields({ ciphertextHash: other.ciphertextHash }),
      merchantSigningKey: merchantKeys.publicKey,
      payerSecretKey: payerKeys.secretKey,
    }),
  );
});

test('a tampered signature is rejected', async () => {
  const signature = Uint8Array.from(sealed.signature);
  signature[10] = (signature[10] ?? 0) ^ 1;
  await rejectsWith(
    'INVALID_SIGNATURE',
    open({
      ciphertext: sealed.ciphertext,
      signature,
      fields: onChainFields(),
      merchantSigningKey: merchantKeys.publicKey,
      payerSecretKey: payerKeys.secretKey,
    }),
  );
});

test('changing any signed on-chain field makes the signature invalid', async () => {
  const changes: Partial<InvoiceFields>[] = [
    { chainId: 440050n },
    { contract: '0x3333333333333333333333333333333333333334' },
    { invoiceId: '0x' + '44'.repeat(32) },
    { payer: '0x5555555555555555555555555555555555555556' },
    { amount: AMOUNT + 1n },
  ];
  for (const change of changes) {
    await rejectsWith(
      'INVALID_SIGNATURE',
      open({
        ciphertext: sealed.ciphertext,
        signature: sealed.signature,
        fields: onChainFields(change),
        merchantSigningKey: merchantKeys.publicKey,
        payerSecretKey: payerKeys.secretKey,
      }),
    );
  }
});

// ---------- wrong keys and wrong context ----------

test('a signature checked against another merchant key is rejected', async () => {
  await rejectsWith(
    'INVALID_SIGNATURE',
    open({
      ciphertext: sealed.ciphertext,
      signature: sealed.signature,
      fields: onChainFields(),
      merchantSigningKey: otherMerchantKeys.publicKey,
      payerSecretKey: payerKeys.secretKey,
    }),
  );
});

test('the wrong decryption key cannot open the invoice', async () => {
  await rejectsWith(
    'DECRYPTION_FAILED',
    open({
      ciphertext: sealed.ciphertext,
      signature: sealed.signature,
      fields: onChainFields(),
      merchantSigningKey: merchantKeys.publicKey,
      payerSecretKey: otherPayerKeys.secretKey,
    }),
  );
});

test('a signature made with a different context is rejected', async () => {
  const message = encodeSignedMessage(onChainFields());
  const wrongContext = await pqc.sign(message, merchantKeys.secretKey, {
    context: new TextEncoder().encode('lacre-invoice-v0'),
  });
  await rejectsWith(
    'INVALID_SIGNATURE',
    open({
      ciphertext: sealed.ciphertext,
      signature: wrongContext,
      fields: onChainFields(),
      merchantSigningKey: merchantKeys.publicKey,
      payerSecretKey: payerKeys.secretKey,
    }),
  );
});

test('a signature with no context is rejected', async () => {
  const message = encodeSignedMessage(onChainFields());
  const noContext = await pqc.sign(message, merchantKeys.secretKey);
  await rejectsWith(
    'INVALID_SIGNATURE',
    open({
      ciphertext: sealed.ciphertext,
      signature: noContext,
      fields: onChainFields(),
      merchantSigningKey: merchantKeys.publicKey,
      payerSecretKey: payerKeys.secretKey,
    }),
  );
});

test('seal validates addresses before doing any cryptography', async () => {
  await rejectsWith('INVALID_ADDRESS', seal({ ...sealInput(), payer: '0x1234' }));
  await rejectsWith('INVALID_ADDRESS', seal({ ...sealInput(), merchant: 'not an address' }));
  await rejectsWith('INVALID_BYTES32', seal({ ...sealInput(), salt: '0x12' }));
});

// ---------- keys from the registry ----------

test('registry keys are accepted only with the expected algorithm, use and hash', () => {
  const xwing = pqc.keys.serialize(payerKeys.publicKey);
  const mldsa = pqc.keys.serialize(merchantKeys.publicKey);

  assert.deepEqual(parseEncryptionPublicKey(xwing, registryKeyHash(xwing)).bytes, payerKeys.publicKey.bytes);
  assert.deepEqual(parseSigningPublicKey(mldsa, registryKeyHash(mldsa)).bytes, merchantKeys.publicKey.bytes);
});

test('a signing key passed as an encryption key (or the reverse) is rejected', () => {
  const xwing = pqc.keys.serialize(payerKeys.publicKey);
  const mldsa = pqc.keys.serialize(merchantKeys.publicKey);
  const isWrongKey = (error: unknown) => error instanceof LacreCryptoError && error.code === 'WRONG_KEY';

  assert.throws(() => parseEncryptionPublicKey(mldsa, registryKeyHash(mldsa)), isWrongKey);
  assert.throws(() => parseSigningPublicKey(xwing, registryKeyHash(xwing)), isWrongKey);
});

test('a secret key is never accepted where a public key is expected', () => {
  const secret = pqc.keys.serialize(payerKeys.secretKey);
  assert.throws(
    () => parseEncryptionPublicKey(secret, registryKeyHash(secret)),
    (error: unknown) => error instanceof LacreCryptoError && error.code === 'WRONG_KEY',
  );
});

test('a key whose hash does not match the registry is rejected', () => {
  const xwing = pqc.keys.serialize(payerKeys.publicKey);
  const otherHash = registryKeyHash(pqc.keys.serialize(otherPayerKeys.publicKey));
  assert.throws(
    () => parseEncryptionPublicKey(xwing, otherHash),
    (error: unknown) => error instanceof LacreCryptoError && error.code === 'REGISTRY_KEY_MISMATCH',
  );
});

// ---------- runtime key guards (TypeScript types can be bypassed) ----------

test('seal rejects keys of the wrong algorithm or use', async () => {
  const merchantPublicAsSecret = merchantKeys.publicKey as never;
  const signingKeyAsEncryption = merchantKeys.publicKey as never;
  await rejectsWith('WRONG_KEY', seal({ ...sealInput(), merchantSigningKey: merchantPublicAsSecret }));
  await rejectsWith('WRONG_KEY', seal({ ...sealInput(), payerEncryptionKey: signingKeyAsEncryption }));
});

test('open rejects keys of the wrong algorithm or use before decrypting', async () => {
  const base = {
    ciphertext: sealed.ciphertext,
    signature: sealed.signature,
    fields: onChainFields(),
    merchantSigningKey: merchantKeys.publicKey,
    payerSecretKey: payerKeys.secretKey,
  };
  await rejectsWith('WRONG_KEY', open({ ...base, merchantSigningKey: merchantKeys.secretKey as never }));
  await rejectsWith('WRONG_KEY', open({ ...base, payerSecretKey: payerKeys.publicKey as never }));
});
