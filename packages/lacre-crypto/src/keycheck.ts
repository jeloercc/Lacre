import { pqc, type SecretKey } from '@pqc-sdk/core';
import { LacreCryptoError } from './errors.ts';
import { assertKey, parseEncryptionPublicKey, parseSigningPublicKey } from './keys.ts';

/**
 * ML-DSA context for the key check, different from the invoice context (`lacre-invoice-v1`), so a
 * check signature can never pass as an invoice signature (addition B in docs/plans/step-6-web.md).
 */
export const KEYCHECK_CONTEXT: Uint8Array = new TextEncoder().encode('lacre-keycheck-v1');
const PROBE_BYTES = 32;

function mismatch(cause?: unknown): LacreCryptoError {
  return new LacreCryptoError('KEY_PAIR_MISMATCH', 'the secret key does not belong to this public key', { cause });
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/**
 * Proves `secretKey` belongs to the registered public key, with a real operation on 32 random bytes:
 * X-Wing encrypts to the public key and decrypts with the secret; ML-DSA-65 signs with the secret under
 * `KEYCHECK_CONTEXT` and verifies with the public key. Throws KEY_PAIR_MISMATCH otherwise. The probe and
 * the decrypted copy are zeroed; nothing is kept, stored or sent. `secretKey` is not modified.
 */
export async function checkKeyPair(
  serializedPublicKey: string,
  expectedHash: string,
  secretKey: SecretKey<'x-wing'> | SecretKey<'ml-dsa-65'>,
): Promise<void> {
  const algorithm = secretKey.algorithm === 'ml-dsa-65' ? 'ml-dsa-65' : 'x-wing';
  assertKey(secretKey, algorithm, 'secret', 'secretKey');
  const probe = crypto.getRandomValues(new Uint8Array(PROBE_BYTES));
  try {
    if (algorithm === 'x-wing') {
      const publicKey = parseEncryptionPublicKey(serializedPublicKey, expectedHash);
      await checkEncryption(probe, publicKey, secretKey as SecretKey<'x-wing'>);
    } else {
      const publicKey = parseSigningPublicKey(serializedPublicKey, expectedHash);
      await checkSigning(probe, publicKey, secretKey as SecretKey<'ml-dsa-65'>);
    }
  } finally {
    probe.fill(0);
  }
}

async function checkEncryption(
  probe: Uint8Array,
  publicKey: Parameters<typeof pqc.encrypt>[1],
  secretKey: SecretKey<'x-wing'>,
): Promise<void> {
  let decrypted: Uint8Array;
  try {
    const ciphertext = await pqc.encrypt(probe, publicKey);
    decrypted = await pqc.decrypt(ciphertext, secretKey);
  } catch (error: unknown) {
    throw mismatch(error);
  }
  try {
    if (!sameBytes(decrypted, probe)) throw mismatch();
  } finally {
    decrypted.fill(0);
  }
}

async function checkSigning(
  probe: Uint8Array,
  publicKey: Parameters<typeof pqc.verify>[2],
  secretKey: SecretKey<'ml-dsa-65'>,
): Promise<void> {
  let valid = false;
  try {
    const signature = await pqc.sign(probe, secretKey, { context: KEYCHECK_CONTEXT });
    valid = await pqc.verify(probe, signature, publicKey, { context: KEYCHECK_CONTEXT });
  } catch (error: unknown) {
    throw mismatch(error);
  }
  if (!valid) throw mismatch();
}
