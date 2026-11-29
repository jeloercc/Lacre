import { pqc, type PublicKey, type SecretKey } from '@pqc-sdk/core';
import { invoiceId, keccak256 } from './hash.ts';
import type { Hex } from './hex.ts';
import { assertKey } from './keys.ts';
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

  const padded = pad(input.plaintext);
  let ciphertext: Uint8Array;
  try {
    ciphertext = await pqc.encrypt(padded, input.payerEncryptionKey);
  } finally {
    padded.fill(0);
  }
  const ciphertextHash = keccak256(ciphertext);
  const message = encodeSignedMessage({ ...fields, ciphertextHash });
  const signature = await pqc.sign(message, input.merchantSigningKey, { context: signatureContext() });
  return { invoiceId: id, ciphertext, ciphertextHash, signature };
}
