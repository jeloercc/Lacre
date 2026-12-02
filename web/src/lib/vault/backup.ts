// The backup file (task 5 design, section 5). Always protected by a password through Argon2id, never by
// the passkey, so it opens on any device and domain. It holds public keys, encrypted secrets and KDF
// parameters only. Read back, it is untrusted: size cap, strict schema, KDF bounds, and every entry's AAD
// rebuilt from the file's own fields.
import type { Address } from "viem";
import { ARGON2ID_FLOOR, checkKeyPair, derivePasswordSecret, type Argon2idParams, type SecretKey } from "@lacre/crypto";
import { HKDF_INFO, deriveAesKey, sameBytes, seal, unseal } from "./aes.ts";
import { VaultError } from "./errors.ts";
import {
  HASH_BYTES,
  KEY_FIELDS,
  SALT_BYTES,
  SECRET_KEY_BYTES,
  assertKeys,
  encodeAad,
  isPlainObject,
  kdfToJson,
  keyFieldsToJson,
  parseAddress,
  parseChainId,
  parseKdf,
  parseKeyFields,
  type Kdf,
  type SealedKeyFields,
} from "./format.ts";
import { asVaultError, defaultYieldToRender, recordId, type PasswordOptions, type Vault } from "./vault.ts";

export const BACKUP_FORMAT = "lacre-backup";
export const BACKUP_VERSION = 1;
export const BACKUP_MAX_BYTES = 1024 * 1024;
export const BACKUP_MAX_ENTRIES = 64;
/**
 * What this app writes for backups (decision 6, 2026-12-01): the floor's memory (19 MiB) with one more
 * pass (t=3). Safari on the Mac: median 1.1 s. Same memory as the vault, so no extra memory risk on phones.
 */
export const BACKUP_KDF_PARAMS: Argon2idParams = Object.freeze({ m: ARGON2ID_FLOOR.m, t: 3, p: 1 });
/**
 * The most Argon2id work an imported backup may ask for: what the app writes plus a small margin, well
 * under the general ceiling, so a crafted file can't freeze the tab (security review 4).
 */
export const BACKUP_IMPORT_CEILING: Argon2idParams = Object.freeze({ m: 32_768, t: 3, p: 1 });
const NO_CREDENTIAL = new Uint8Array(HASH_BYTES);

/** Which keys a backup covers: one account's keys on one Lacre contract on one chain. */
export interface BackupScope {
  readonly chainId: bigint;
  readonly contract: Address;
  readonly account: Address;
}

interface ParsedBackup {
  readonly kdf: Kdf & { readonly type: "argon2id" };
  readonly scope: BackupScope;
  readonly entries: readonly SealedKeyFields[];
}

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const inScope = (key: BackupScope, scope: BackupScope): boolean =>
  key.chainId === scope.chainId && sameAddress(key.contract, scope.contract) && sameAddress(key.account, scope.account);

function entryAad(backup: Pick<ParsedBackup, "kdf" | "scope">, entry: Omit<SealedKeyFields, "iv" | "ciphertext">): Uint8Array {
  return encodeAad({
    purpose: "backup",
    kdf: backup.kdf,
    credentialIdHash: NO_CREDENTIAL,
    ...backup.scope,
    algorithm: entry.algorithm,
    keyVersion: entry.keyVersion,
    publicKeyHash: entry.publicKeyHash,
  });
}

/** Parse errors become BACKUP_INVALID, except a format or KDF problem, which keep their own code. */
function parseBackup(text: unknown): ParsedBackup {
  try {
    if (typeof text !== "string" || text.length > BACKUP_MAX_BYTES || new TextEncoder().encode(text).length > BACKUP_MAX_BYTES) {
      throw new VaultError("BACKUP_INVALID");
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new VaultError("BACKUP_INVALID");
    }
    if (!isPlainObject(value)) throw new VaultError("BACKUP_INVALID");
    if (value.format !== BACKUP_FORMAT || value.version !== BACKUP_VERSION) throw new VaultError("UNSUPPORTED_FORMAT");
    assertKeys(value, ["format", "version", "kdf", "chainId", "contract", "account", "entries"]);
    const kdf = parseKdf(value.kdf);
    if (kdf.type !== "argon2id") throw new VaultError("BACKUP_INVALID");
    if (kdf.m > BACKUP_IMPORT_CEILING.m || kdf.t > BACKUP_IMPORT_CEILING.t || kdf.p > BACKUP_IMPORT_CEILING.p) {
      throw new VaultError("KDF_OUT_OF_BOUNDS");
    }
    const { entries } = value;
    if (!Array.isArray(entries) || entries.length === 0 || entries.length > BACKUP_MAX_ENTRIES) throw new VaultError("BACKUP_INVALID");
    const parsed = entries.map((entry: unknown) => {
      if (!isPlainObject(entry)) throw new VaultError("BACKUP_INVALID");
      assertKeys(entry, KEY_FIELDS);
      return parseKeyFields(entry);
    });
    if (new Set(parsed.map((e) => `${e.algorithm}/${e.publicKeyHash}`)).size !== parsed.length) throw new VaultError("BACKUP_INVALID");
    return {
      kdf,
      scope: { chainId: parseChainId(value.chainId), contract: parseAddress(value.contract), account: parseAddress(value.account) },
      entries: parsed,
    };
  } catch (error: unknown) {
    if (error instanceof VaultError && (error.code === "UNSUPPORTED_FORMAT" || error.code === "KDF_OUT_OF_BOUNDS")) throw error;
    throw new VaultError("BACKUP_INVALID");
  }
}

async function backupKey(password: string, kdf: Kdf & { type: "argon2id" }, onWorking?: () => void): Promise<CryptoKey> {
  try {
    onWorking?.();
    await defaultYieldToRender();
    const ikm = await derivePasswordSecret(password, kdf.salt, kdf);
    return await deriveAesKey(ikm, kdf.salt, HKDF_INFO.backup);
  } catch (error: unknown) {
    throw asVaultError(error);
  }
}

/** Decrypts every entry (all or nothing) and proves each secret against its public key. Caller zeroes. */
async function openEntries(backup: ParsedBackup, password: string, onWorking?: () => void): Promise<Uint8Array[]> {
  const key = await backupKey(password, backup.kdf, onWorking);
  const secrets: Uint8Array[] = [];
  try {
    for (const entry of backup.entries) {
      const secret = await unseal(key, entryAad(backup, entry), entry.iv, entry.ciphertext);
      secrets.push(secret);
      if (secret.length !== SECRET_KEY_BYTES[entry.algorithm]) throw new VaultError("BACKUP_INVALID");
      try {
        await checkKeyPair(entry.publicKey, entry.publicKeyHash, { algorithm: entry.algorithm, use: "secret", bytes: secret } as SecretKey<"x-wing">);
      } catch {
        throw new VaultError("BACKUP_MISMATCH");
      }
    }
    return secrets;
  } catch (error: unknown) {
    for (const secret of secrets) secret.fill(0);
    throw error;
  }
}

/** A backup of every key `scope` has in the vault, under a fresh salt. Returns the file's text (JSON). */
export async function exportBackup(vault: Vault, scope: BackupScope, password: string, options: PasswordOptions = {}): Promise<string> {
  if (!vault.isUnlocked()) throw new VaultError("LOCKED");
  const keys = (await vault.listKeys()).filter((k) => inScope(k, scope));
  if (keys.length === 0) throw new VaultError("NOT_FOUND");
  const params = options.params ?? BACKUP_KDF_PARAMS;
  if (params.m > BACKUP_IMPORT_CEILING.m || params.t > BACKUP_IMPORT_CEILING.t || params.p > BACKUP_IMPORT_CEILING.p) {
    throw new VaultError("KDF_OUT_OF_BOUNDS"); // a file this app could not import again
  }
  const kdf = { type: "argon2id" as const, ...params, salt: crypto.getRandomValues(new Uint8Array(SALT_BYTES)) };
  const key = await backupKey(password, kdf, options.onWorking);
  const header = { kdf, scope };
  const entries = [];
  for (const info of keys) {
    const fields = { algorithm: info.algorithm, keyVersion: info.keyVersion, publicKey: info.publicKey, publicKeyHash: info.publicKeyHash };
    const sealed = await vault.withSecretKey(info.id, "check", (secret) => seal(key, entryAad(header, fields), secret.bytes));
    entries.push(keyFieldsToJson({ ...fields, ...sealed }));
  }
  return JSON.stringify(
    {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      kdf: kdfToJson(kdf),
      chainId: scope.chainId.toString(),
      contract: scope.contract,
      account: scope.account,
      entries,
    },
    null,
    2,
  );
}

/**
 * The re-import check before registration (first key or rotation): the file must decrypt with the
 * backup password, every key of `scope` in the vault must be in it with identical bytes, and every
 * secret must match its public key. On success the vault allows registering those keys.
 */
export async function checkBackup(
  vault: Vault,
  text: string,
  password: string,
  scope: BackupScope,
  options: Omit<PasswordOptions, "params"> = {},
): Promise<readonly string[]> {
  if (!vault.isUnlocked()) throw new VaultError("LOCKED");
  const backup = parseBackup(text);
  if (!inScope(backup.scope, scope)) throw new VaultError("BACKUP_MISMATCH");
  const keys = (await vault.listKeys()).filter((k) => inScope(k, scope));
  const secrets = await openEntries(backup, password, options.onWorking);
  try {
    for (const info of keys) {
      const index = backup.entries.findIndex((e) => e.algorithm === info.algorithm && e.publicKeyHash === info.publicKeyHash);
      const entry = backup.entries[index];
      const secret = secrets[index];
      if (!entry || !secret || (entry.keyVersion !== info.keyVersion && entry.keyVersion !== 0)) throw new VaultError("BACKUP_MISMATCH");
      const same = await vault.withSecretKey(info.id, "check", async (stored) => sameBytes(stored.bytes, secret));
      if (!same) throw new VaultError("BACKUP_MISMATCH");
    }
  } finally {
    for (const secret of secrets) secret.fill(0);
  }
  const ids = keys.map((k) => k.id);
  vault.markBackupVerified(ids);
  return ids;
}

/** Adds the backup's keys to this vault (re-encrypted under its own KDF). Existing keys are never overwritten. */
export async function importBackup(
  vault: Vault,
  text: string,
  password: string,
  options: Omit<PasswordOptions, "params"> = {},
): Promise<{ readonly added: readonly string[]; readonly skipped: readonly string[] }> {
  if (!vault.isUnlocked()) throw new VaultError("LOCKED");
  const backup = parseBackup(text);
  const secrets = await openEntries(backup, password, options.onWorking);
  const existing = new Set((await vault.listKeys()).map((k) => k.id));
  const added: string[] = [];
  const skipped: string[] = [];
  try {
    for (const [i, entry] of backup.entries.entries()) {
      const secret = secrets[i] as Uint8Array;
      const id = recordId(backup.scope.chainId, backup.scope.contract, backup.scope.account, entry.algorithm, entry.publicKeyHash);
      if (existing.has(id)) {
        skipped.push(id);
        continue;
      }
      added.push(
        await vault.addKey({
          ...backup.scope,
          publicKey: entry.publicKey,
          keyVersion: entry.keyVersion,
          secretKey: { algorithm: entry.algorithm, use: "secret", bytes: secret.slice() } as SecretKey<"x-wing">,
        }),
      );
    }
  } finally {
    for (const secret of secrets) secret.fill(0);
  }
  return { added, skipped };
}
