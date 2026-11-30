import { pqc, type PublicKey, type SecretKey } from '@pqc-sdk/core';
import { LacreCryptoError } from './errors.ts';
import { invoiceId, keccak256 } from './hash.ts';
import type { Hex } from './hex.ts';
import { assertKey } from './keys.ts';
import { assertCiphertextLength, assertSignatureLength } from './limits.ts';
import {
  encodeMessagePrefix,
  encodeSignedMessage,
  signatureContext,
  type InvoiceFieldsWithoutHash,
} from './message.ts';
import { pad } from './pad.ts';

export interface SealInput {
  readonly plaintext: Uint8Array;
  readonly chainId: bigint;
  readonly contract: string;
  readonly merchant: string;
  /** Random 32-byte salt from `randomSalt()`. */
  readonly salt: string;
  readonly payer: string;
  /** tUSD8 base units (6 decimals). */
  readonly amount: bigint;
  /** The payer's registered X-Wing key, parsed with `parseEncryptionPublicKey`. */
  readonly payerEncryptionKey: PublicKey<'x-wing'>;
  readonly merchantSigningKey: SecretKey<'ml-dsa-65'>;
}

/** What the merchant passes to `Lacre.createInvoice(salt, payer, amount, ciphertext, signature)`. */
export interface SealedInvoice {
  readonly invoiceId: Hex;
  readonly ciphertext: Uint8Array;
  readonly ciphertextHash: Hex;
  readonly signature: Uint8Array;
}

/**
 * Pad to 1 KB blocks, encrypt to the payer's X-Wing key, then sign the fixed 184-byte message
 * (which includes keccak256 of the ciphertext) with ML-DSA-65. All fields are validated first.
 */
export async function seal(input: SealInput): Promise<SealedInvoice> {
  const id = invoiceId(input.merchant, input.salt);
  const fields: InvoiceFieldsWithoutHash = {
    chainId: input.chainId,
    contract: input.contract,
    invoiceId: id,
    payer: input.payer,
    amount: input.amount,
  };
  encodeMessagePrefix(fields); // validates every field before any cryptography
  assertKey(input.payerEncryptionKey, 'x-wing', 'public', 'payerEncryptionKey');
  assertKey(input.merchantSigningKey, 'ml-dsa-65', 'secret', 'merchantSigningKey');

  const ciphertext = await encryptPadded(input.plaintext, input.payerEncryptionKey);
  assertCiphertextLength(ciphertext);
  const ciphertextHash = keccak256(ciphertext);
  const message = encodeSignedMessage({ ...fields, ciphertextHash });
  const signature = await signOrThrow(message, input.merchantSigningKey);
  assertSignatureLength(signature);
  return { invoiceId: id, ciphertext, ciphertextHash, signature };
}

/** The padded plaintext is zeroed whether encryption succeeds or fails. */
async function encryptPadded(plaintext: Uint8Array, key: PublicKey<'x-wing'>): Promise<Uint8Array> {
  const padded = pad(plaintext);
  try {
    return await pqc.encrypt(padded, key);
  } catch (error: unknown) {
    throw new LacreCryptoError('ENCRYPTION_FAILED', 'invoice could not be encrypted to the payer key', { cause: error });
  } finally {
    padded.fill(0);
  }
}

async function signOrThrow(message: Uint8Array, key: SecretKey<'ml-dsa-65'>): Promise<Uint8Array> {
  try {
    return await pqc.sign(message, key, { context: signatureContext() });
  } catch (error: unknown) {
    throw new LacreCryptoError('SIGNING_FAILED', 'invoice could not be signed with the merchant key', { cause: error });
  }
}
