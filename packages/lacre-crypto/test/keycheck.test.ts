import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { pqc } from '@pqc-sdk/core';
import {
  checkKeyPair,
  KEYCHECK_CONTEXT,
  LacreCryptoError,
  registryKeyHash,
  serializePublicKey,
  signatureContext,
} from '../src/index.ts';
import { makeFixture, type Fixture } from './fixtures.ts';

let f: Fixture;
before(async () => {
  f = await makeFixture();
});

const isCode = (code: string) => (error: unknown) => error instanceof LacreCryptoError && error.code === code;
const published = (key: Parameters<typeof serializePublicKey>[0]) => {
  const serialized = serializePublicKey(key);
  return { serialized, hash: registryKeyHash(serialized) };
};

test('a matching X-Wing pair and a matching ML-DSA-65 pair pass', async () => {
  const xwing = published(f.payerKeys.publicKey);
  const mldsa = published(f.merchantKeys.publicKey);
  await checkKeyPair(xwing.serialized, xwing.hash, f.payerKeys.secretKey);
  await checkKeyPair(mldsa.serialized, mldsa.hash, f.merchantKeys.secretKey);
});

test('a secret from another pair fails with KEY_PAIR_MISMATCH', async () => {
  const xwing = published(f.payerKeys.publicKey);
  const mldsa = published(f.merchantKeys.publicKey);
  await assert.rejects(checkKeyPair(xwing.serialized, xwing.hash, f.otherPayerKeys.secretKey), isCode('KEY_PAIR_MISMATCH'));
  await assert.rejects(checkKeyPair(mldsa.serialized, mldsa.hash, f.otherMerchantKeys.secretKey), isCode('KEY_PAIR_MISMATCH'));
});

test('a public key that does not match its registry hash is refused before any check', async () => {
  const xwing = published(f.payerKeys.publicKey);
  const other = published(f.otherPayerKeys.publicKey);
  await assert.rejects(checkKeyPair(xwing.serialized, other.hash, f.payerKeys.secretKey), isCode('REGISTRY_KEY_MISMATCH'));
});

test('a secret of one algorithm with a public key of the other is refused', async () => {
  const xwing = published(f.payerKeys.publicKey);
  await assert.rejects(checkKeyPair(xwing.serialized, xwing.hash, f.merchantKeys.secretKey), isCode('WRONG_KEY'));
});

test('a public key passed as the secret is refused', async () => {
  const xwing = published(f.payerKeys.publicKey);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await assert.rejects(checkKeyPair(xwing.serialized, xwing.hash, f.payerKeys.publicKey as any), isCode('WRONG_KEY'));
});

// Addition B: the check signs random bytes under its own context, never the invoice context.
// `pqc`'s methods are typed read-only but are plain properties; the spy swaps them for one test.
const sdk = pqc as { -readonly [K in keyof typeof pqc]: (typeof pqc)[K] };
const realSign = pqc.sign;
const realVerify = pqc.verify;
after(() => {
  sdk.sign = realSign;
  sdk.verify = realVerify;
});

test('the ML-DSA check signs 32 random bytes with context lacre-keycheck-v1, never lacre-invoice-v1', async () => {
  const calls: { message: Uint8Array; context: string }[] = [];
  const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
  sdk.sign = (async (message: Uint8Array, key: never, options?: { context?: Uint8Array }) => {
    calls.push({ message: message.slice(), context: decode(options?.context) });
    return realSign(message, key, options as never);
  }) as typeof pqc.sign;
  sdk.verify = (async (message: Uint8Array, signature: Uint8Array, key: never, options?: { context?: Uint8Array }) => {
    calls.push({ message: message.slice(), context: decode(options?.context) });
    return realVerify(message, signature, key, options as never);
  }) as typeof pqc.verify;
  try {
    const mldsa = published(f.merchantKeys.publicKey);
    await checkKeyPair(mldsa.serialized, mldsa.hash, f.merchantKeys.secretKey);
    await checkKeyPair(mldsa.serialized, mldsa.hash, f.merchantKeys.secretKey);
  } finally {
    sdk.sign = realSign;
    sdk.verify = realVerify;
  }
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(call.context, 'lacre-keycheck-v1');
    assert.equal(call.message.length, 32);
  }
  assert.notDeepEqual(calls[0]?.message, calls[2]?.message, 'a fresh random probe each time');
});

test('a key-check signature does not verify as an invoice signature', async () => {
  assert.equal(new TextDecoder().decode(KEYCHECK_CONTEXT), 'lacre-keycheck-v1');
  assert.notDeepEqual(KEYCHECK_CONTEXT, signatureContext());
  const probe = crypto.getRandomValues(new Uint8Array(32));
  const signature = await pqc.sign(probe, f.merchantKeys.secretKey, { context: KEYCHECK_CONTEXT });
  assert.equal(await pqc.verify(probe, signature, f.merchantKeys.publicKey, { context: KEYCHECK_CONTEXT }), true);
  assert.equal(await pqc.verify(probe, signature, f.merchantKeys.publicKey, { context: signatureContext() }), false);
});

test('the secret key bytes are left untouched by the check', async () => {
  const xwing = published(f.payerKeys.publicKey);
  const before = f.payerKeys.secretKey.bytes.slice();
  await checkKeyPair(xwing.serialized, xwing.hash, f.payerKeys.secretKey);
  assert.deepEqual(f.payerKeys.secretKey.bytes, before);
});
