// The vault (docs/plans/step-6-web.md, task 5 design). Unlocked means: the vault holds one non-extractable
// AES-GCM key. A secret key is decrypted only for the one operation that needs it and zeroed right after;
// lock() drops the key and zeroes any secret still in use. Nothing secret is logged, returned as a
// string, or put in an error.
import { type Address, type Hex } from "viem";
import {
  ARGON2ID_FLOOR,
  LacreCryptoError,
  assertArgon2idParams,
  derivePasswordSecret,
  normalizePassword,
  registryKeyHash,
  type Argon2idParams,
  type SecretKey,
} from "@lacre/crypto";
import { HKDF_INFO, deriveAesKey, sameBytes, seal, sha256, unseal } from "./aes.ts";
import { VaultError, type VaultErrorCode } from "./errors.ts";
import {
  FORMAT_VERSION,
  GCM_TAG_BYTES,
  HASH_BYTES,
  IV_BYTES,
  KEY_FIELDS,
  MAX_KEY_VERSION,
  SALT_BYTES,
  SECRET_KEY_BYTES,
  assertFormat,
  assertKeys,
  encodeAad,
  fromBase64Url,
  kdfToJson,
  keyFieldsToJson,
  parseAddress,
  parseChainId,
  parseKdf,
  parseKeyFields,
  toBase64Url,
  verifierAad,
  type AadHeader,
  type Kdf,
  type KeyAlgorithm,
  type Purpose,
  type SealedKeyFields,
} from "./format.ts";
import { userVerified, type PasskeyAssertion, type PasskeySetup } from "./passkey.ts";
import type { VaultStore } from "./store.ts";

export { VaultError, type VaultErrorCode } from "./errors.ts";

/** The vault's Argon2id parameters (decision 6, 2026-12-01): the floor, 19 MiB, t=2, p=1. Safari on the Mac: median 0.7 s. */
export const VAULT_KDF_PARAMS: Argon2idParams = ARGON2ID_FLOOR;

export type VaultState = "empty" | "locked" | "unlocked";
/** decrypt: open invoices (X-Wing, registered). sign: the active ML-DSA-65 version only. check: backup checks. */
export type KeyUse = "decrypt" | "sign" | "check";

export interface NewKey {
  readonly chainId: bigint;
  readonly contract: Address;
  readonly account: Address;
  /** Serialized public key, as published to the registry. */
  readonly publicKey: string;
  /** Zeroed by addKey. */
  readonly secretKey: SecretKey<"x-wing"> | SecretKey<"ml-dsa-65">;
  /** 0 until registered (default); a backup import passes the version it recorded. */
  readonly keyVersion?: number;
}

/** Public data only. */
export interface KeyInfo {
  readonly id: string;
  readonly chainId: bigint;
  readonly contract: Address;
  readonly account: Address;
  readonly algorithm: KeyAlgorithm;
  readonly keyVersion: number;
  readonly publicKey: string;
  readonly publicKeyHash: Hex;
  readonly backupVerified: boolean;
}

/** A `KeyPublished` event read on the app's RPC (see registration.ts). */
export interface PublishedKey {
  readonly account: Address;
  readonly algorithm: KeyAlgorithm;
  readonly keyHash: Hex;
  readonly version: number;
}

export interface PasswordOptions {
  readonly params?: Argon2idParams;
  /** Called before Argon2id starts, so the UI can show a "working" state (addition C). */
  readonly onWorking?: () => void;
}

interface Meta {
  readonly kdf: Kdf;
  readonly credentialId: Uint8Array | undefined;
  readonly verifier: { readonly iv: Uint8Array; readonly ciphertext: Uint8Array };
}

interface Unlocked {
  readonly key: CryptoKey;
  readonly kdf: Kdf;
  readonly credentialIdHash: Uint8Array;
}

/** A vault record: the key fields plus the chain, contract and account they belong to. */
interface ParsedRecord extends SealedKeyFields {
  readonly chainId: bigint;
  readonly contract: Address;
  readonly account: Address;
}

const VERIFIER_PLAINTEXT_BYTES = 32;
const NO_CREDENTIAL = new Uint8Array(HASH_BYTES);

/** Lets the browser paint (a "working" state) before a long computation on the main thread. */
export function defaultYieldToRender(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(resolve, 0));
    else setTimeout(resolve, 0);
  });
}

/** Password and KDF errors from @lacre/crypto, as vault errors (without the cause). */
export function asVaultError(error: unknown): unknown {
  if (!(error instanceof LacreCryptoError)) return error;
  const mapped: Partial<Record<string, VaultErrorCode>> = {
    INVALID_PASSWORD: "INVALID_PASSWORD",
    PASSWORD_TOO_SHORT: "PASSWORD_TOO_SHORT",
    PASSWORD_TOO_LONG: "PASSWORD_TOO_LONG",
    KDF_OUT_OF_BOUNDS: "KDF_OUT_OF_BOUNDS",
  };
  return new VaultError(mapped[error.code] ?? "TAMPERED");
}

export function recordId(chainId: bigint, contract: Address, account: Address, algorithm: KeyAlgorithm, publicKeyHash: Hex): string {
  return `${chainId}/${contract.toLowerCase()}/${account.toLowerCase()}/${algorithm}/${publicKeyHash}`;
}

function parseMeta(value: unknown): Meta {
  assertFormat(value);
  assertKeys(value, ["format", "kdf", "verifier"], ["credentialId"]);
  const kdf = parseKdf(value.kdf);
  const { verifier } = value;
  if (typeof verifier !== "object" || verifier === null) throw new VaultError("TAMPERED");
  const v = verifier as Record<string, unknown>;
  assertKeys(v, ["iv", "ciphertext"]);
  const credentialId = value.credentialId === undefined ? undefined : fromBase64Url(value.credentialId);
  if ((kdf.type === "prf") !== (credentialId !== undefined) || (credentialId && (credentialId.length < 1 || credentialId.length > 1023))) {
    throw new VaultError("TAMPERED");
  }
  return {
    kdf,
    credentialId,
    verifier: {
      iv: fromBase64Url(v.iv, IV_BYTES),
      ciphertext: fromBase64Url(v.ciphertext, VERIFIER_PLAINTEXT_BYTES + GCM_TAG_BYTES),
    },
  };
}

function parseRecord(value: unknown): ParsedRecord {
  assertFormat(value);
  assertKeys(value, ["format", "chainId", "contract", "account", ...KEY_FIELDS]);
  return {
    chainId: parseChainId(value.chainId),
    contract: parseAddress(value.contract),
    account: parseAddress(value.account),
    ...parseKeyFields(value),
  };
}

function recordToJson(record: ParsedRecord): Record<string, unknown> {
  return {
    format: FORMAT_VERSION,
    chainId: record.chainId.toString(),
    contract: record.contract,
    account: record.account,
    ...keyFieldsToJson(record),
  };
}

export class Vault {
  readonly #store: VaultStore;
  readonly #yieldToRender: () => Promise<void>;
  #unlocked: Unlocked | undefined;
  /** Secrets handed to an operation that has not finished: lock() zeroes them. */
  readonly #live = new Set<Uint8Array>();
  /** Keys whose backup passed the re-import check in this page (not stored: a reload asks again). */
  readonly #backupVerified = new Set<string>();
  /**
   * Bumped by every lock(). An unlock or key use records it when it starts and refuses (LOCKED) if a lock
   * happened meanwhile, so a lock during Argon2id, a passkey prompt or a decryption always wins.
   */
  #generation = 0;

  constructor(store: VaultStore, options: { readonly yieldToRender?: () => Promise<void> } = {}) {
    this.#store = store;
    this.#yieldToRender = options.yieldToRender ?? defaultYieldToRender;
  }

  async state(): Promise<VaultState> {
    const meta = await this.#store.getMeta();
    if (meta === undefined) return "empty";
    parseMeta(meta);
    return this.#unlocked ? "unlocked" : "locked";
  }

  isUnlocked(): boolean {
    return this.#unlocked !== undefined;
  }

  async passkeyCredentialId(): Promise<Uint8Array | undefined> {
    return (await this.#meta()).credentialId?.slice();
  }

  // ---------- create and unlock ----------

  async createWithPassword(password: string, options: PasswordOptions = {}): Promise<void> {
    const params = options.params ?? VAULT_KDF_PARAMS;
    const generation = this.#generation;
    await this.#assertEmpty();
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    const kdf: Kdf = { type: "argon2id", ...params, salt };
    const ikm = await this.#passwordSecret(password, salt, params, options.onWorking);
    await this.#create(kdf, await deriveAesKey(ikm, salt, HKDF_INFO.password), undefined, NO_CREDENTIAL, generation);
  }

  async createWithPasskey(setup: PasskeySetup): Promise<void> {
    const [first, second] = setup.prfOutputs;
    const generation = this.#generation;
    try {
      await this.#assertEmpty();
      if (first.length !== 32 || second.length !== 32) throw new VaultError("PRF_UNAVAILABLE");
      if (!sameBytes(first, second)) throw new VaultError("PRF_UNSTABLE");
      const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
      const credentialIdHash = await sha256(setup.credentialId);
      const key = await deriveAesKey(first, salt, HKDF_INFO.prf);
      await this.#create({ type: "prf", salt }, key, setup.credentialId.slice(), credentialIdHash, generation);
    } finally {
      first.fill(0);
      second.fill(0);
    }
  }

  async unlockWithPassword(password: string, options: Omit<PasswordOptions, "params"> = {}): Promise<void> {
    const generation = this.#generation;
    const meta = await this.#meta();
    if (meta.kdf.type !== "argon2id") throw new VaultError("WRONG_METHOD");
    const ikm = await this.#passwordSecret(password, meta.kdf.salt, meta.kdf, options.onWorking);
    const key = await deriveAesKey(ikm, meta.kdf.salt, HKDF_INFO.password);
    await this.#unlock(meta, key, NO_CREDENTIAL, generation);
  }

  async unlockWithPasskey(assertion: PasskeyAssertion): Promise<void> {
    const generation = this.#generation;
    try {
      const meta = await this.#meta();
      if (meta.kdf.type !== "prf" || !meta.credentialId) throw new VaultError("WRONG_METHOD");
      if (!sameBytes(assertion.rawId, meta.credentialId)) throw new VaultError("CREDENTIAL_MISMATCH");
      if (!userVerified(assertion.authenticatorData)) throw new VaultError("UV_MISSING");
      if (assertion.prfOutput.length !== 32) throw new VaultError("PRF_UNAVAILABLE");
      const key = await deriveAesKey(assertion.prfOutput, meta.kdf.salt, HKDF_INFO.prf);
      await this.#unlock(meta, key, await sha256(meta.credentialId), generation);
    } finally {
      assertion.prfOutput.fill(0);
    }
  }

  /** Drops the key and zeroes every secret still in use. */
  lock(): void {
    for (const secret of this.#live) secret.fill(0);
    this.#live.clear();
    this.#unlocked = undefined;
    this.#generation++;
  }

  // ---------- keys ----------

  /** Encrypts and stores a new key (version 0 unless given). Zeroes `secretKey.bytes`, even on error. */
  async addKey(input: NewKey): Promise<string> {
    const { secretKey } = input;
    try {
      const unlocked = this.#requireUnlocked();
      const algorithm = secretKey.algorithm as KeyAlgorithm;
      if (secretKey.use !== "secret" || !(algorithm in SECRET_KEY_BYTES) || secretKey.bytes.length !== SECRET_KEY_BYTES[algorithm]) {
        throw new VaultError("TAMPERED");
      }
      const keyVersion = input.keyVersion ?? 0;
      if (!Number.isInteger(keyVersion) || keyVersion < 0 || keyVersion > MAX_KEY_VERSION) throw new VaultError("TAMPERED");
      const contract = parseAddress(input.contract);
      const account = parseAddress(input.account);
      const publicKeyHash = registryKeyHash(input.publicKey);
      const base = { chainId: input.chainId, contract, account, algorithm, keyVersion, publicKey: input.publicKey, publicKeyHash };
      const { iv, ciphertext } = await seal(unlocked.key, this.#aad("vault", unlocked, base), secretKey.bytes);
      const record: ParsedRecord = { ...base, iv, ciphertext };
      const id = recordId(input.chainId, contract, account, algorithm, publicKeyHash);
      await this.#store.putRecord(id, recordToJson(record), undefined);
      return id;
    } finally {
      secretKey.bytes.fill(0);
    }
  }

  /** Public data of every stored key. */
  async listKeys(): Promise<readonly KeyInfo[]> {
    const records = await this.#store.listRecords();
    return records.map(({ id, value }) => {
      const r = parseRecord(value);
      return {
        id,
        chainId: r.chainId,
        contract: r.contract,
        account: r.account,
        algorithm: r.algorithm,
        keyVersion: r.keyVersion,
        publicKey: r.publicKey,
        publicKeyHash: r.publicKeyHash,
        backupVerified: this.#backupVerified.has(id),
      };
    });
  }

  /**
   * Decrypts one key for `fn` and zeroes it when `fn` settles. `decrypt` needs a registered X-Wing key;
   * `sign` needs the ML-DSA-65 key whose version is `activeVersion` (read from the registry by the caller).
   */
  async withSecretKey<T>(
    id: string,
    use: KeyUse,
    fn: (key: SecretKey<"x-wing"> | SecretKey<"ml-dsa-65">) => Promise<T>,
    options: { readonly activeVersion?: number } = {},
  ): Promise<T> {
    const unlocked = this.#requireUnlocked();
    const generation = this.#generation;
    const record = await this.#readRecord(id);
    if (use === "decrypt" && record.algorithm !== "x-wing") throw new VaultError("WRONG_USE");
    if (use === "sign" && record.algorithm !== "ml-dsa-65") throw new VaultError("WRONG_USE");
    if (use === "decrypt" && record.keyVersion === 0) throw new VaultError("NOT_ACTIVE");
    if (use === "sign" && (record.keyVersion === 0 || record.keyVersion !== options.activeVersion)) throw new VaultError("NOT_ACTIVE");
    const secret = await this.#decrypt(unlocked, record, generation);
    this.#live.add(secret);
    try {
      return await fn({ algorithm: record.algorithm, use: "secret", bytes: secret } as SecretKey<"x-wing"> | SecretKey<"ml-dsa-65">);
    } finally {
      secret.fill(0);
      this.#live.delete(secret);
    }
  }

  /**
   * After `publishKey`: re-encrypts a version-0 key with its on-chain version and a new IV, only if the
   * event names this key's account, kind and hash. Compare-and-set, so a stale tab can't overwrite.
   */
  async confirmRegistration(id: string, published: PublishedKey): Promise<void> {
    const unlocked = this.#requireUnlocked();
    const generation = this.#generation;
    const raw = await this.#store.getRecord(id);
    if (raw === undefined) throw new VaultError("NOT_FOUND");
    const record = parseRecord(raw);
    const matches =
      record.keyVersion === 0 &&
      Number.isInteger(published.version) &&
      published.version >= 1 &&
      published.version <= MAX_KEY_VERSION &&
      published.algorithm === record.algorithm &&
      published.account.toLowerCase() === record.account.toLowerCase() &&
      published.keyHash.toLowerCase() === record.publicKeyHash;
    if (!matches) throw new VaultError("REGISTRATION_MISMATCH");
    const secret = await this.#decrypt(unlocked, record, generation);
    this.#live.add(secret);
    try {
      const updated = { ...record, keyVersion: published.version };
      const { iv, ciphertext } = await seal(unlocked.key, this.#aad("vault", unlocked, updated), secret);
      await this.#store.putRecord(id, recordToJson({ ...updated, iv, ciphertext }), raw);
    } finally {
      secret.fill(0);
      this.#live.delete(secret);
    }
  }

  async deleteKey(id: string): Promise<void> {
    this.#requireUnlocked();
    const raw = await this.#store.getRecord(id);
    if (raw === undefined) throw new VaultError("NOT_FOUND");
    await this.#store.deleteRecord(id, raw);
  }

  /** Registration (first key or rotation) is allowed only after the backup re-import check (addition A). */
  canRegister(id: string): boolean {
    return this.#backupVerified.has(id);
  }

  /** Called by backup.ts when the re-import check passed for these keys. */
  markBackupVerified(ids: readonly string[]): void {
    for (const id of ids) this.#backupVerified.add(id);
  }

  // ---------- internals ----------

  #requireUnlocked(): Unlocked {
    if (!this.#unlocked) throw new VaultError("LOCKED");
    return this.#unlocked;
  }

  async #meta(): Promise<Meta> {
    const raw = await this.#store.getMeta();
    if (raw === undefined) throw new VaultError("NO_VAULT");
    return parseMeta(raw);
  }

  async #assertEmpty(): Promise<void> {
    if ((await this.#store.getMeta()) !== undefined) throw new VaultError("ALREADY_EXISTS");
  }

  async #readRecord(id: string): Promise<ParsedRecord> {
    const raw = await this.#store.getRecord(id);
    if (raw === undefined) throw new VaultError("NOT_FOUND");
    return parseRecord(raw);
  }

  #aad(purpose: Purpose, unlocked: Unlocked, record: Omit<ParsedRecord, "iv" | "ciphertext">): Uint8Array {
    const header: AadHeader = {
      purpose,
      kdf: unlocked.kdf,
      credentialIdHash: unlocked.credentialIdHash,
      chainId: record.chainId,
      contract: record.contract,
      account: record.account,
      algorithm: record.algorithm,
      keyVersion: record.keyVersion,
      publicKeyHash: record.publicKeyHash,
    };
    return encodeAad(header);
  }

  async #decrypt(unlocked: Unlocked, record: ParsedRecord, generation: number): Promise<Uint8Array> {
    const secret = await unseal(unlocked.key, this.#aad("vault", unlocked, record), record.iv, record.ciphertext);
    if (generation !== this.#generation) {
      secret.fill(0);
      throw new VaultError("LOCKED");
    }
    if (secret.length !== SECRET_KEY_BYTES[record.algorithm]) {
      secret.fill(0);
      throw new VaultError("TAMPERED");
    }
    return secret;
  }

  async #passwordSecret(password: string, salt: Uint8Array, params: Argon2idParams, onWorking?: () => void): Promise<Uint8Array> {
    try {
      assertArgon2idParams(params);
      normalizePassword(password).fill(0); // fail fast on the password rules, before the slow part
      onWorking?.();
      await this.#yieldToRender();
      return await derivePasswordSecret(password, salt, params);
    } catch (error: unknown) {
      throw asVaultError(error);
    }
  }

  async #create(
    kdf: Kdf,
    key: CryptoKey,
    credentialId: Uint8Array | undefined,
    credentialIdHash: Uint8Array,
    generation: number,
  ): Promise<void> {
    const plaintext = new Uint8Array(VERIFIER_PLAINTEXT_BYTES);
    const verifier = await seal(key, verifierAad(kdf, credentialIdHash), plaintext);
    await this.#store.createMeta({
      format: FORMAT_VERSION,
      kdf: kdfToJson(kdf),
      ...(credentialId ? { credentialId: toBase64Url(credentialId) } : {}),
      verifier: { iv: toBase64Url(verifier.iv), ciphertext: toBase64Url(verifier.ciphertext) },
    });
    // The vault exists now either way; it just stays locked if a lock happened meanwhile.
    if (generation !== this.#generation) throw new VaultError("LOCKED");
    this.#unlocked = { key, kdf, credentialIdHash };
  }

  async #unlock(meta: Meta, key: CryptoKey, credentialIdHash: Uint8Array, generation: number): Promise<void> {
    const plaintext = await unseal(key, verifierAad(meta.kdf, credentialIdHash), meta.verifier.iv, meta.verifier.ciphertext);
    plaintext.fill(0);
    if (generation !== this.#generation) throw new VaultError("LOCKED");
    this.#unlocked = { key, kdf: meta.kdf, credentialIdHash };
  }
}
