import { LacreCryptoError } from './errors.ts';
import { concatBytes, parseAddress, parseBytes32, uint256 } from './hex.ts';

/**
 * The bytes the merchant signs with ML-DSA-65 (decision 1). Fixed width, no variable-length fields,
 * so the encoding can't be ambiguous. Version 1 layout, 184 bytes, in this order:
 *
 * | offset | size | field                                       |
 * | ------ | ---- | ------------------------------------------- |
 * | 0      | 16   | version tag, ASCII "lacre-invoice-v1"       |
 * | 16     | 32   | chain id, uint256 big-endian                |
 * | 48     | 20   | Lacre contract address                      |
 * | 68     | 32   | invoice id = keccak256(abi.encode(merchant, salt)) |
 * | 100    | 20   | payer address                               |
 * | 120    | 32   | amount in tUSD8 base units (6 decimals), uint256 big-endian, 1..2^96-1 |
 * | 152    | 32   | keccak256 of the ciphertext                 |
 *
 * The signature also uses the ML-DSA context `signatureContext()` ("lacre-invoice-v1").
 */
const VERSION_TAG_TEXT = 'lacre-invoice-v1';
/** Intentionally the same text as the version tag: a new layout changes both together. */
const CONTEXT_TEXT = VERSION_TAG_TEXT;
export const MESSAGE_LENGTH = 184;
/** The contract stores amounts as uint96. */
export const MAX_AMOUNT = 2n ** 96n - 1n;
const MAX_CHAIN_ID = 2n ** 256n - 1n;

/** The on-chain fields covered by the signature. Hex strings are validated strictly. */
export interface InvoiceFields {
  readonly chainId: bigint;
  readonly contract: string;
  readonly invoiceId: string;
  readonly payer: string;
  readonly amount: bigint;
  readonly ciphertextHash: string;
}

export type InvoiceFieldsWithoutHash = Omit<InvoiceFields, 'ciphertextHash'>;

/** A fresh copy every call, so no caller can change the context used by seal and open. */
export function signatureContext(): Uint8Array {
  return new TextEncoder().encode(CONTEXT_TEXT);
}

/** The full 184-byte message. Throws `LacreCryptoError` on any invalid field. */
export function encodeSignedMessage(fields: InvoiceFields): Uint8Array {
  const message = concatBytes(
    encodeMessagePrefix(fields),
    parseBytes32(fields.ciphertextHash, 'ciphertextHash'),
  );
  // Defense in depth: every field is fixed-width, so any other length means validation was bypassed.
  if (message.length !== MESSAGE_LENGTH) throw new Error(`signed message must be ${MESSAGE_LENGTH} bytes`);
  return message;
}

/** Every field except the ciphertext hash, validated. Lets `seal` fail before doing any cryptography. */
export function encodeMessagePrefix(fields: InvoiceFieldsWithoutHash): Uint8Array {
  if (typeof fields.chainId !== 'bigint' || fields.chainId <= 0n || fields.chainId > MAX_CHAIN_ID) {
    throw new LacreCryptoError('INVALID_CHAIN_ID', 'chainId must be a positive bigint that fits in 32 bytes');
  }
  if (typeof fields.amount !== 'bigint' || fields.amount <= 0n || fields.amount > MAX_AMOUNT) {
    throw new LacreCryptoError('INVALID_AMOUNT', 'amount must be a bigint between 1 and 2^96 - 1 base units');
  }
  return concatBytes(
    new TextEncoder().encode(VERSION_TAG_TEXT),
    uint256(fields.chainId),
    parseAddress(fields.contract, 'contract'),
    parseBytes32(fields.invoiceId, 'invoiceId'),
    parseAddress(fields.payer, 'payer'),
    uint256(fields.amount),
  );
}
