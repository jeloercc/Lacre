import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  parseEncryptionPublicKey,
  parseSigningPublicKey,
  registryKeyHash,
  serializePublicKey,
} from '../src/index.ts';

test('generateEncryptionKeyPair always returns an X-Wing pair (never the SDK default)', async () => {
  const pair = await generateEncryptionKeyPair();
  assert.equal(pair.publicKey.algorithm, 'x-wing');
  assert.equal(pair.publicKey.use, 'public');
  assert.equal(pair.secretKey.algorithm, 'x-wing');
  assert.equal(pair.secretKey.use, 'secret');
});

test('generateSigningKeyPair always returns an ML-DSA-65 pair', async () => {
  const pair = await generateSigningKeyPair();
  assert.equal(pair.publicKey.algorithm, 'ml-dsa-65');
  assert.equal(pair.secretKey.use, 'secret');
});

test('a serialized public key round-trips through the registry hash check', async () => {
  const encryption = await generateEncryptionKeyPair();
  const signing = await generateSigningKeyPair();
  const xwing = serializePublicKey(encryption.publicKey);
  const mldsa = serializePublicKey(signing.publicKey);

  assert.deepEqual(parseEncryptionPublicKey(xwing, registryKeyHash(xwing)).bytes, encryption.publicKey.bytes);
  assert.deepEqual(parseSigningPublicKey(mldsa, registryKeyHash(mldsa)).bytes, signing.publicKey.bytes);
});

test('serializePublicKey refuses a secret key, so it can never be published by mistake', async () => {
  const pair = await generateEncryptionKeyPair();
  assert.throws(() => serializePublicKey(pair.secretKey as never), /must be a public key/);
});
