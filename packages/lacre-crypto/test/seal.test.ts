import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { PqcError } from '@pqc-sdk/core';
import { keccak256, LacreCryptoError, seal } from '../src/index.ts';
import { makeFixture, rejectsWith, sealInput, type Fixture } from './fixtures.ts';

let f: Fixture;
before(async () => {
  f = await makeFixture();
});

test('seal returns the id, the on-chain hash and a 3,309-byte signature', () => {
  assert.equal(f.sealed.ciphertextHash, keccak256(f.sealed.ciphertext));
  assert.equal(f.sealed.signature.length, 3309);
  assert.match(f.sealed.invoiceId, /^0x[0-9a-f]{64}$/);
});

test('ciphertext size does not reveal the plaintext length within a 1 KB block', async () => {
  const short = await seal({ ...sealInput(f), plaintext: new Uint8Array(1) });
  const long = await seal({ ...sealInput(f), plaintext: new Uint8Array(1000) });
  assert.equal(short.ciphertext.length, long.ciphertext.length);
});

test('seal validates addresses before doing any cryptography', async () => {
  await rejectsWith('INVALID_ADDRESS', seal({ ...sealInput(f), payer: '0x1234' }));
  await rejectsWith('INVALID_ADDRESS', seal({ ...sealInput(f), merchant: 'not an address' }));
  await rejectsWith('INVALID_BYTES32', seal({ ...sealInput(f), salt: '0x12' }));
});

test('seal rejects keys of the wrong algorithm or use', async () => {
  await rejectsWith('WRONG_KEY', seal({ ...sealInput(f), merchantSigningKey: f.merchantKeys.publicKey as never }));
  await rejectsWith('WRONG_KEY', seal({ ...sealInput(f), payerEncryptionKey: f.merchantKeys.publicKey as never }));
});

async function rejectsWrapping(code: string, promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof LacreCryptoError);
    assert.equal(error.code, code);
    assert.ok(error.cause instanceof PqcError, 'the original SDK error is kept as cause');
    return true;
  });
}

test('an SDK failure while encrypting becomes ENCRYPTION_FAILED with the original as cause', async () => {
  const brokenKey = { ...f.payerKeys.publicKey, bytes: new Uint8Array(10) };
  await rejectsWrapping('ENCRYPTION_FAILED', seal({ ...sealInput(f), payerEncryptionKey: brokenKey }));
});

test('an SDK failure while signing becomes SIGNING_FAILED with the original as cause', async () => {
  const brokenKey = { ...f.merchantKeys.secretKey, bytes: new Uint8Array(10) };
  await rejectsWrapping('SIGNING_FAILED', seal({ ...sealInput(f), merchantSigningKey: brokenKey }));
});
