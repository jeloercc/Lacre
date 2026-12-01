import { pqc, type PublicKey } from '@pqc-sdk/core';
import { LacreCryptoError } from './errors.ts';
import { assertKey } from './keys.ts';
import { assertSignatureLength } from './limits.ts';
import { encodeSignedMessage, signatureContext } from './message.ts';

export interface VerifyInvoiceSignatureInput {
  readonly chainId: bigint;
  readonly contract: string;
  readonly invoiceId: string;
  readonly payer: string;
  readonly amount: bigint;
  readonly ciphertextHash: string;
  readonly signature: Uint8Array;
  /** The merchant's registered ML-DSA-65 public key (from the registry, hash checked). */
  readonly merchantSigningKey: PublicKey<'ml-dsa-65'>;
}

/**
 * Checks a sealed invoice's ML-DSA-65 signature over the fixed 184-byte message, the same check `open()`
 * makes. The merchant runs it before sending createInvoice, so a key zeroed mid-signature (a lock) or a
 * wrong key can't publish an invoice the payer would refuse. Fails closed.
 */
export async function verifyInvoiceSignature(input: VerifyInvoiceSignatureInput): Promise<void> {
  const message = encodeSignedMessage({
    chainId: input.chainId,
    contract: input.contract,
    invoiceId: input.invoiceId,
    payer: input.payer,
    amount: input.amount,
    ciphertextHash: input.ciphertextHash,
  });
  assertSignatureLength(input.signature);
  assertKey(input.merchantSigningKey, 'ml-dsa-65', 'public', 'merchantSigningKey');
  let valid: unknown;
  try {
    valid = await pqc.verify(message, input.signature, input.merchantSigningKey, { context: signatureContext() });
  } catch (error: unknown) {
    throw new LacreCryptoError('INVALID_SIGNATURE', 'the invoice signature could not be verified', { cause: error });
  }
  if (valid !== true) throw new LacreCryptoError('INVALID_SIGNATURE', 'the invoice signature is not valid for this key');
}
