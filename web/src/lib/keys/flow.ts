// The Keys screen's steps (task 6): generate the two key pairs in the browser, back them up and pass the
// re-import check, then register each on-chain from the key's own account. The version the registry
// assigned is read on the app's own RPC before the vault re-encrypts the key with it.
import { encodeFunctionData, stringToHex, type Address, type Hex, type PublicClient } from "viem";
import { LACRE_KEY_KIND, lacreAbi } from "@aevum-kit/aevum";
import { generateEncryptionKeyPair, generateSigningKeyPair, serializePublicKey } from "@lacre/crypto";
import type { BackupScope } from "../vault/backup.ts";
import { VaultError } from "../vault/errors.ts";
import type { KeyAlgorithm } from "../vault/format.ts";
import { findPublishedKey } from "../vault/registration.ts";
import type { KeyInfo, Vault } from "../vault/vault.ts";

export type KeysStep = "generate" | "backup" | "register" | "done";

const KIND: Readonly<Record<KeyAlgorithm, number>> = { "x-wing": LACRE_KEY_KIND.encryption, "ml-dsa-65": LACRE_KEY_KIND.signing };
const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The keys of one account on one Lacre contract on one chain. */
export function keysForScope(keys: readonly KeyInfo[], scope: BackupScope): readonly KeyInfo[] {
  return keys.filter((k) => k.chainId === scope.chainId && sameAddress(k.contract, scope.contract) && sameAddress(k.account, scope.account));
}

/** Next step for this account: no keys → generate; unregistered keys → back up (and check), then register. */
export function keysStep(keys: readonly KeyInfo[]): KeysStep {
  if (keys.length === 0) return "generate";
  const pending = keys.filter((k) => k.keyVersion === 0);
  if (pending.some((k) => !k.backupVerified)) return "backup";
  if (pending.length > 0) return "register";
  return "done";
}

/** An X-Wing and an ML-DSA-65 pair, made in this browser and stored only encrypted (addKey zeroes the secrets). */
export async function generateKeys(vault: Vault, scope: BackupScope): Promise<readonly string[]> {
  const [encryption, signing] = await Promise.all([generateEncryptionKeyPair(), generateSigningKeyPair()]);
  return [
    await vault.addKey({ ...scope, publicKey: serializePublicKey(encryption.publicKey), secretKey: encryption.secretKey }),
    await vault.addKey({ ...scope, publicKey: serializePublicKey(signing.publicKey), secretKey: signing.secretKey }),
  ];
}

/** `publishKey(kind, bytes)`: the registry stores keccak256 of the UTF-8 bytes of the serialized key. */
export function publishKeyRequest(lacre: Address, key: Pick<KeyInfo, "algorithm" | "publicKey">): { to: Address; data: Hex } {
  return {
    to: lacre,
    data: encodeFunctionData({ abi: lacreAbi, functionName: "publishKey", args: [KIND[key.algorithm], stringToHex(key.publicKey)] }),
  };
}

export interface RegisterDeps {
  readonly vault: Vault;
  /** Sends through the guarded wallet and returns the receipt read on the app's RPC. */
  readonly send: (tx: { to: Address; data: Hex }) => Promise<{ readonly blockNumber: bigint }>;
  readonly rpc: Pick<PublicClient, "getContractEvents" | "readContract">;
  readonly lacre: Address;
  /** The connected account: the registry keys the record by msg.sender. */
  readonly sender: Address;
  readonly key: KeyInfo;
}

/**
 * Publishes one version-0 key, then re-encrypts it in the vault with the version from its KeyPublished
 * event. Right before sending it re-reads the vault (another tab may have registered the key already:
 * CONFLICT, nothing sent) and the registry (if this account's active key of that kind already has this
 * public key, e.g. the same backup restored on another device, that version is adopted, nothing sent).
 */
export async function registerKey({ vault, send, rpc, lacre, sender, key }: RegisterDeps): Promise<number> {
  if (!vault.canRegister(key.id)) throw new VaultError("BACKUP_REQUIRED");
  if (key.keyVersion !== 0 || !sameAddress(sender, key.account) || !sameAddress(lacre, key.contract)) {
    throw new VaultError("REGISTRATION_MISMATCH");
  }
  const current = (await vault.listKeys()).find((k) => k.id === key.id);
  if (!current) throw new VaultError("NOT_FOUND");
  if (current.keyVersion !== 0) throw new VaultError("CONFLICT");

  const kind = KIND[key.algorithm];
  const read = { address: lacre, abi: lacreAbi } as const;
  const [active] = await rpc.readContract({ ...read, functionName: "activeKey", args: [key.account, kind] });
  if (active > 0) {
    const stored = await rpc.readContract({ ...read, functionName: "keyVersion", args: [key.account, kind, active] });
    if (stored.keyHash.toLowerCase() === key.publicKeyHash.toLowerCase()) {
      await vault.confirmRegistration(key.id, { account: key.account, algorithm: key.algorithm, keyHash: key.publicKeyHash, version: active });
      return active;
    }
  }

  const receipt = await send(publishKeyRequest(lacre, key));
  const published = await findPublishedKey(rpc, lacre, {
    account: key.account,
    algorithm: key.algorithm,
    keyHash: key.publicKeyHash,
    blockNumber: receipt.blockNumber,
  });
  await vault.confirmRegistration(key.id, published);
  return published.version;
}

/**
 * The version under which `keyHash` is registered for `account`, read from registry storage (newest
 * first), or undefined. Used after a restore: a backup made before registration still says version 0.
 */
export async function findRegisteredVersion(
  client: Pick<PublicClient, "readContract">,
  lacre: Address,
  query: { readonly account: Address; readonly algorithm: KeyAlgorithm; readonly keyHash: Hex },
): Promise<number | undefined> {
  const kind = KIND[query.algorithm];
  const read = { address: lacre, abi: lacreAbi } as const;
  const [active] = await client.readContract({ ...read, functionName: "activeKey", args: [query.account, kind] });
  for (let version = active; version >= 1; version--) {
    const stored = await client.readContract({ ...read, functionName: "keyVersion", args: [query.account, kind, version] });
    if (stored.keyHash.toLowerCase() === query.keyHash.toLowerCase()) return version;
  }
  return undefined;
}

/** After importing a backup: gives every restored version-0 key of `scope` its registered version. Returns how many. */
export async function reconcileRestoredKeys(
  vault: Vault,
  client: Pick<PublicClient, "readContract">,
  lacre: Address,
  scope: BackupScope,
): Promise<number> {
  let updated = 0;
  for (const key of keysForScope(await vault.listKeys(), scope)) {
    if (key.keyVersion !== 0) continue;
    const version = await findRegisteredVersion(client, lacre, { account: key.account, algorithm: key.algorithm, keyHash: key.publicKeyHash });
    if (version === undefined) continue;
    await vault.confirmRegistration(key.id, { account: key.account, algorithm: key.algorithm, keyHash: key.publicKeyHash, version });
    updated++;
  }
  return updated;
}

/** `lacre-backup-0x1234-abcd-2026-12-01.json`: a short account and the date, nothing else. */
export function backupFileName(account: Address, date: Date): string {
  return `lacre-backup-${account.slice(0, 6)}-${account.slice(-4)}-${date.toISOString().slice(0, 10)}.json`;
}
