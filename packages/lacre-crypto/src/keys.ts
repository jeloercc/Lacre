import { pqc, PqcError, type KeyPair, type PublicKey, type SecretKey } from '@pqc-sdk/core';
import { LacreCryptoError } from './errors.ts';
import { keccak256 } from './hash.ts';
import { parseBytes32, type Hex } from './hex.ts';

/** X-Wing pair to receive invoices. The algorithm is always explicit: the SDK's default is inconsistent. */
export function generateEncryptionKeyPair(): Promise<KeyPair<'x-wing'>> {
  return pqc.keys.generate({ algorithm: 'x-wing' });
}

/** ML-DSA-65 pair to sign invoices. */
export function generateSigningKeyPair(): Promise<KeyPair<'ml-dsa-65'>> {
  return pqc.keys.generate({ algorithm: 'ml-dsa-65' });
}

/** The string published to the registry (as UTF-8 bytes). Refuses secret keys. */
export function serializePublicKey(key: PublicKey<'x-wing'> | PublicKey<'ml-dsa-65'>): string {
  if (key.use !== 'public') throw new LacreCryptoError('WRONG_KEY', 'only a public key can be published: it must be a public key');
  return pqc.keys.serialize(key);
}

/**
 * Keys are published to the Lacre registry as the UTF-8 bytes of `pqc.keys.serialize(publicKey)`.
 * The contract stores keccak256 of those bytes; this is the same hash.
 */
export function registryKeyHash(serialized: string): Hex {
  return keccak256(new TextEncoder().encode(serialized));
}

/** A payer's X-Wing public key from the registry: checks the hash, then the algorithm and use. */
export function parseEncryptionPublicKey(serialized: string, expectedHash: string): PublicKey<'x-wing'> {
  assertRegistryHash(serialized, expectedHash);
  return deserializeExpected(serialized, 'x-wing');
}

/** A merchant's ML-DSA-65 public key from the registry: checks the hash, then the algorithm and use. */
export function parseSigningPublicKey(serialized: string, expectedHash: string): PublicKey<'ml-dsa-65'> {
  assertRegistryHash(serialized, expectedHash);
  return deserializeExpected(serialized, 'ml-dsa-65');
}

/** Runtime guard: TypeScript types can be bypassed, so the algorithm and use are checked again here. */
export function assertKey(
  key: PublicKey | SecretKey,
  algorithm: 'x-wing' | 'ml-dsa-65',
  use: 'public' | 'secret',
  field: string,
): void {
  if (key.algorithm !== algorithm || key.use !== use) {
    throw new LacreCryptoError('WRONG_KEY', `${field} must be an ${algorithm} ${use} key`);
  }
}

function assertRegistryHash(serialized: string, expectedHash: string): void {
  parseBytes32(expectedHash, 'expectedHash');
  if (registryKeyHash(serialized) !== expectedHash.toLowerCase()) {
    throw new LacreCryptoError('REGISTRY_KEY_MISMATCH', 'key does not match the hash stored in the registry');
  }
}

function deserializeExpected<A extends 'x-wing' | 'ml-dsa-65'>(serialized: string, algorithm: A): PublicKey<A> {
  try {
    return pqc.keys.deserialize(serialized, { algorithm, use: 'public' });
  } catch (error: unknown) {
    if (error instanceof PqcError) {
      throw new LacreCryptoError('WRONG_KEY', `registry key is not a valid ${algorithm} public key (${error.code})`, {
        cause: error,
      });
    }
    throw error;
  }
}
