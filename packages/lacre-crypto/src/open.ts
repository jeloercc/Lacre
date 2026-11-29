import { pqc, PqcError, type PublicKey, type SecretKey } from '@pqc-sdk/core';
import { LacreCryptoError } from './errors.ts';
import { keccak256 } from './hash.ts';
import { assertKey } from './keys.ts';
import { encodeSignedMessage, signatureContext, type InvoiceFields } from './message.ts';
import { unpad } from './pad.ts';

export interface OpenInput {
  /** From the `InvoiceCreated` event. */
  readonly ciphertext: Uint8Array;
  /** From the `InvoiceCreated` event. */
  readonly signature: Uint8Array;
  /** From contract storage (`invoiceOf`), plus the chain id and contract address the client uses. */
  readonly fields: InvoiceFields;
  /** The merchant's registered ML-DSA-65 key for the invoice's stored key version. */
  readonly merchantSigningKey: PublicKey<'ml-dsa-65'>;
  readonly payerSecretKey: SecretKey<'x-wing'>;
}

/**
 * Verify, then decrypt. In this order, and nothing is decrypted unless every check passes:
 * 1. the event's ciphertext hashes to the hash stored on-chain;
 * 2. the ML-DSA-65 signature covers the fixed message for these on-chain fields;
 * 3. X-Wing decryption succeeds, and the padding is exactly what `pad` produces.
 */
export async function open(input: OpenInput): Promise<Uint8Array> {
  const message = encodeSignedMessage(input.fields);
  if (keccak256(input.ciphertext) !== input.fields.ciphertextHash.toLowerCase()) {
    throw new LacreCryptoError('CIPHERTEXT_HASH_MISMATCH', 'ciphertext does not match the hash stored on-chain');
  }
  assertKey(input.merchantSigningKey, 'ml-dsa-65', 'public', 'merchantSigningKey');
  assertKey(input.payerSecretKey, 'x-wing', 'secret', 'payerSecretKey');

  const valid = await pqc.verify(message, input.signature, input.merchantSigningKey, {
    context: signatureContext(),
  });
  if (!valid) throw new LacreCryptoError('INVALID_SIGNATURE', 'merchant signature is not valid for this invoice');

  const padded = await decryptOrThrow(input.ciphertext, input.payerSecretKey);
  try {
    return unpad(padded);
  } finally {
    padded.fill(0);
  }
}

async function decryptOrThrow(ciphertext: Uint8Array, secretKey: SecretKey<'x-wing'>): Promise<Uint8Array> {
  try {
    return await pqc.decrypt(ciphertext, secretKey);
  } catch (error: unknown) {
    if (error instanceof PqcError) {
      throw new LacreCryptoError('DECRYPTION_FAILED', 'invoice could not be decrypted with this key');
    }
    throw error;
  }
}
