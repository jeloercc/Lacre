import { pqc, type PublicKey, type SecretKey } from '@pqc-sdk/core';
import { LacreCryptoError } from './errors.ts';
import { keccak256 } from './hash.ts';
import { assertKey, parseSigningPublicKey } from './keys.ts';
import { assertCiphertextLength, assertSignatureLength } from './limits.ts';
import { encodeSignedMessage, signatureContext } from './message.ts';
import { unpad } from './pad.ts';

/** The invoice exactly as `Lacre.invoiceOf(id)` returns it (plus its id). */
export interface OnChainInvoice {
  readonly invoiceId: string;
  readonly merchant: string;
  readonly payer: string;
  readonly amount: bigint;
  readonly signingKeyVersion: number;
  readonly ciphertextHash: string;
}

/** A signing key version as the Lacre registry stores it, with the full key from `KeyPublished`. */
export interface RegistryKeyRecord {
  readonly account: string;
  readonly version: number;
  readonly serialized: string;
  readonly keyHash: string;
  readonly revoked: boolean;
}

/**
 * Reads the Lacre key registry. Must read from the chain (see `lacreRegistry` in @aevum-kit/aevum);
 * `open` still checks every record it returns.
 */
export interface KeyRegistryReader {
  signingKey(account: string, version: number): Promise<RegistryKeyRecord>;
}

export interface OpenInput {
  /** Pinned by the client (the chain it is configured for), not read from user input. */
  readonly chainId: bigint;
  /** Pinned by the client (the deployed Lacre address), not read from user input. */
  readonly contract: string;
  readonly invoice: OnChainInvoice;
  /** From the `InvoiceCreated` event at `invoice.createdBlock`. */
  readonly ciphertext: Uint8Array;
  /** From the `InvoiceCreated` event at `invoice.createdBlock`. */
  readonly signature: Uint8Array;
  readonly registry: KeyRegistryReader;
  readonly payerSecretKey: SecretKey<'x-wing'>;
}

/**
 * Verify, then decrypt. Each step runs only if every earlier one passed:
 * 1. fixed sizes: the signature is exactly 3,309 bytes and the ciphertext is a valid padded size;
 * 2. the event's ciphertext hashes to the hash stored on-chain;
 * 3. the merchant's key for the invoice's stored version comes from the registry, for that exact
 *    account and version, not revoked and matching the registry hash;
 * 4. the ML-DSA-65 signature covers the fixed 184-byte message for these on-chain fields;
 * 5. X-Wing decryption succeeds and the padding is exactly what `pad` produces.
 */
export async function open(input: OpenInput): Promise<Uint8Array> {
  const { invoice } = input;
  const message = encodeSignedMessage({
    chainId: input.chainId,
    contract: input.contract,
    invoiceId: invoice.invoiceId,
    payer: invoice.payer,
    amount: invoice.amount,
    ciphertextHash: invoice.ciphertextHash,
  });
  assertSignatureLength(input.signature);
  assertCiphertextLength(input.ciphertext);
  // Safe to lowercase: encodeSignedMessage above validated ciphertextHash as strict 32-byte hex.
  if (keccak256(input.ciphertext) !== invoice.ciphertextHash.toLowerCase()) {
    throw new LacreCryptoError('CIPHERTEXT_HASH_MISMATCH', 'ciphertext does not match the hash stored on-chain');
  }
  assertKey(input.payerSecretKey, 'x-wing', 'secret', 'payerSecretKey');

  const merchantKey = await registrySigningKey(input.registry, invoice.merchant, invoice.signingKeyVersion);
  await verifyOrThrow(message, input.signature, merchantKey);

  const padded = await decryptOrThrow(input.ciphertext, input.payerSecretKey);
  try {
    return unpad(padded);
  } finally {
    padded.fill(0);
  }
}

async function registrySigningKey(
  registry: KeyRegistryReader,
  merchant: string,
  version: number,
): Promise<PublicKey<'ml-dsa-65'>> {
  if (!Number.isInteger(version) || version < 1) {
    throw new LacreCryptoError('INVALID_KEY_VERSION', 'signingKeyVersion must be a positive integer');
  }
  const record: unknown = await registry.signingKey(merchant, version);
  assertRegistryRecord(record);
  if (record.account.toLowerCase() !== merchant.toLowerCase() || record.version !== version) {
    throw new LacreCryptoError('REGISTRY_KEY_MISMATCH', 'registry returned a key for another account or version');
  }
  // Strict: only the boolean `false` means "not revoked". assertRegistryRecord already rejected non-booleans.
  if (record.revoked !== false) throw new LacreCryptoError('KEY_REVOKED', 'the merchant revoked the key that signed this invoice');
  return parseSigningPublicKey(record.serialized, record.keyHash);
}

/** The reader is outside this package: any record that isn't exactly the expected shape rejects the key. */
function assertRegistryRecord(record: unknown): asserts record is RegistryKeyRecord {
  const r = record as Partial<Record<keyof RegistryKeyRecord, unknown>> | null;
  const valid =
    typeof record === 'object' &&
    r !== null &&
    typeof r.account === 'string' &&
    typeof r.version === 'number' &&
    typeof r.serialized === 'string' &&
    typeof r.keyHash === 'string' &&
    typeof r.revoked === 'boolean';
  if (!valid) {
    throw new LacreCryptoError('INVALID_REGISTRY_RECORD', 'registry returned a malformed key record; the key is rejected');
  }
}

/** Fails closed: an SDK error, or any result other than exactly `true`, is an invalid signature. */
async function verifyOrThrow(message: Uint8Array, signature: Uint8Array, key: PublicKey<'ml-dsa-65'>): Promise<void> {
  let valid: unknown;
  try {
    valid = await pqc.verify(message, signature, key, { context: signatureContext() });
  } catch (error: unknown) {
    throw new LacreCryptoError('INVALID_SIGNATURE', 'merchant signature could not be verified', { cause: error });
  }
  if (valid !== true) throw new LacreCryptoError('INVALID_SIGNATURE', 'merchant signature is not valid for this invoice');
}

async function decryptOrThrow(ciphertext: Uint8Array, secretKey: SecretKey<'x-wing'>): Promise<Uint8Array> {
  try {
    return await pqc.decrypt(ciphertext, secretKey);
  } catch (error: unknown) {
    throw new LacreCryptoError('DECRYPTION_FAILED', 'invoice could not be decrypted with this key', { cause: error });
  }
}
