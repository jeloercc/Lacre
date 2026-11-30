import assert from 'node:assert/strict';
import {
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  LacreCryptoError,
  parseEncryptionPublicKey,
  registryKeyHash,
  seal,
  serializePublicKey,
  type KeyPair,
  type KeyRegistryReader,
  type OnChainInvoice,
  type OpenInput,
  type RegistryKeyRecord,
  type SealedInvoice,
  type SealInput,
} from '../src/index.ts';

export const CHAIN_ID = 44005n;
export const CONTRACT = '0x3333333333333333333333333333333333333333';
export const MERCHANT = '0x1111111111111111111111111111111111111111';
export const OTHER_MERCHANT = '0x7777777777777777777777777777777777777777';
export const PAYER = '0x5555555555555555555555555555555555555555';
export const SALT = '0x2222222222222222222222222222222222222222222222222222222222222222';
export const AMOUNT = 10_000n;
export const PLAINTEXT = new TextEncoder().encode('{"items":[{"desc":"Design work","qty":1}],"due":"2026-12-31"}');

export interface Fixture {
  readonly payerKeys: KeyPair<'x-wing'>;
  readonly otherPayerKeys: KeyPair<'x-wing'>;
  readonly merchantKeys: KeyPair<'ml-dsa-65'>;
  readonly otherMerchantKeys: KeyPair<'ml-dsa-65'>;
  readonly sealed: SealedInvoice;
}

type FixtureKeys = Omit<Fixture, 'sealed'>;

export async function makeFixture(): Promise<Fixture> {
  const keys: FixtureKeys = {
    payerKeys: await generateEncryptionKeyPair(),
    otherPayerKeys: await generateEncryptionKeyPair(),
    merchantKeys: await generateSigningKeyPair(),
    otherMerchantKeys: await generateSigningKeyPair(),
  };
  return { ...keys, sealed: await seal(sealInput(keys)) };
}

export function sealInput(keys: FixtureKeys): SealInput {
  const serialized = serializePublicKey(keys.payerKeys.publicKey);
  return {
    plaintext: PLAINTEXT,
    chainId: CHAIN_ID,
    contract: CONTRACT,
    merchant: MERCHANT,
    salt: SALT,
    payer: PAYER,
    amount: AMOUNT,
    payerEncryptionKey: parseEncryptionPublicKey(serialized, registryKeyHash(serialized)),
    merchantSigningKey: keys.merchantKeys.secretKey,
  };
}

/** A registry record as the contract would return it for `account`'s signing key `version`. */
export function signingRecord(
  account: string,
  version: number,
  keys: KeyPair<'ml-dsa-65'>,
  revoked = false,
): RegistryKeyRecord {
  const serialized = serializePublicKey(keys.publicKey);
  return { account, version, serialized, keyHash: registryKeyHash(serialized), revoked };
}

/** An honest in-memory registry. `calls` records every lookup, so tests can assert ordering. */
export function registryOf(records: readonly RegistryKeyRecord[]): KeyRegistryReader & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async signingKey(account: string, version: number): Promise<RegistryKeyRecord> {
      calls.push(`${account.toLowerCase()}#${version}`);
      const found = records.find((r) => r.account.toLowerCase() === account.toLowerCase() && r.version === version);
      if (!found) throw new Error(`no signing key ${account} v${version}`);
      return found;
    },
  };
}

/** What a client reads from `invoiceOf(id)` after `seal` + `createInvoice`. */
export function onChainInvoice(f: Fixture, overrides: Partial<OnChainInvoice> = {}): OnChainInvoice {
  return {
    invoiceId: f.sealed.invoiceId,
    merchant: MERCHANT,
    payer: PAYER,
    amount: AMOUNT,
    signingKeyVersion: 1,
    ciphertextHash: f.sealed.ciphertextHash,
    ...overrides,
  };
}

export function openInput(f: Fixture, overrides: Partial<OpenInput> = {}): OpenInput {
  return {
    chainId: CHAIN_ID,
    contract: CONTRACT,
    invoice: onChainInvoice(f),
    ciphertext: f.sealed.ciphertext,
    signature: f.sealed.signature,
    registry: registryOf([signingRecord(MERCHANT, 1, f.merchantKeys)]),
    payerSecretKey: f.payerKeys.secretKey,
    ...overrides,
  };
}

export async function rejectsWith(code: string, promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => error instanceof LacreCryptoError && error.code === code);
}
