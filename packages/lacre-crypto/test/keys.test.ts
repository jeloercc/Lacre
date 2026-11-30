import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { PqcError } from '@pqc-sdk/core';
import {
  LacreCryptoError,
  open,
  parseEncryptionPublicKey,
  parseSigningPublicKey,
  registryKeyHash,
  serializePublicKey,
} from '../src/index.ts';
import { makeFixture, onChainInvoice, openInput, rejectsWith, type Fixture } from './fixtures.ts';

let f: Fixture;
before(async () => {
  f = await makeFixture();
});

function isCode(code: string) {
  return (error: unknown): boolean => error instanceof LacreCryptoError && error.code === code;
}

test('registry keys are accepted only with the expected algorithm, use and hash', () => {
  const xwing = serializePublicKey(f.payerKeys.publicKey);
  const mldsa = serializePublicKey(f.merchantKeys.publicKey);
  assert.deepEqual(parseEncryptionPublicKey(xwing, registryKeyHash(xwing)).bytes, f.payerKeys.publicKey.bytes);
  assert.deepEqual(parseSigningPublicKey(mldsa, registryKeyHash(mldsa)).bytes, f.merchantKeys.publicKey.bytes);
});

test('a signing key passed as an encryption key (or the reverse) is rejected, keeping the SDK error as cause', () => {
  const xwing = serializePublicKey(f.payerKeys.publicKey);
  const mldsa = serializePublicKey(f.merchantKeys.publicKey);
  const wrongKeyWithCause = (error: unknown): boolean =>
    isCode('WRONG_KEY')(error) && (error as LacreCryptoError).cause instanceof PqcError;
  assert.throws(() => parseEncryptionPublicKey(mldsa, registryKeyHash(mldsa)), wrongKeyWithCause);
  assert.throws(() => parseSigningPublicKey(xwing, registryKeyHash(xwing)), wrongKeyWithCause);
});

test('a serialized secret key is never accepted where a public key is expected', () => {
  const secret = 'pqcv1.x-wing.secret.' + 'A'.repeat(10);
  assert.throws(() => parseEncryptionPublicKey(secret, registryKeyHash(secret)), isCode('WRONG_KEY'));
});

test('a key whose hash does not match the registry is rejected', () => {
  const xwing = serializePublicKey(f.payerKeys.publicKey);
  const otherHash = registryKeyHash(serializePublicKey(f.otherPayerKeys.publicKey));
  assert.throws(() => parseEncryptionPublicKey(xwing, otherHash), isCode('REGISTRY_KEY_MISMATCH'));
});

test('an invoice with an impossible key version is rejected before any registry lookup', async () => {
  for (const signingKeyVersion of [0, -1, 1.5]) {
    await rejectsWith('INVALID_KEY_VERSION', open(openInput(f, { invoice: onChainInvoice(f, { signingKeyVersion }) })));
  }
});
