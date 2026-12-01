// Vault record format, version 1 (docs/plans/step-6-web.md, task 5 design, section 2): the fixed 150-byte
// AAD, and strict parsers for what is read back from IndexedDB or a backup file (both untrusted).
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { assertArgon2idParams, registryKeyHash, type Argon2idParams } from "@lacre/crypto";
import { VaultError } from "./errors.ts";

export const MAGIC = "LACREVLT";
export const FORMAT_VERSION = 1;
export const AAD_BYTES = 150;
export const IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;
export const SALT_BYTES = 16;
export const HASH_BYTES = 32;
export const MAX_KEY_VERSION = 2 ** 24 - 1;
const MAX_PUBLIC_KEY_CHARS = 8_192;

export type Purpose = "vault" | "backup" | "verifier";
export type KeyAlgorithm = "x-wing" | "ml-dsa-65";

const PURPOSE_BYTE: Readonly<Record<Purpose, number>> = { vault: 1, backup: 2, verifier: 3 };
const ALGORITHM_BYTE: Readonly<Record<KeyAlgorithm, number>> = { "x-wing": 1, "ml-dsa-65": 2 };
const USE_SECRET = 1;

/** Measured with @pqc-sdk/core 0.12.0 (design, "Measured facts"). */
export const SECRET_KEY_BYTES: Readonly<Record<KeyAlgorithm, number>> = { "x-wing": 32, "ml-dsa-65": 4032 };

export type Kdf =
  | { readonly type: "prf"; readonly salt: Uint8Array }
  | ({ readonly type: "argon2id"; readonly salt: Uint8Array } & Argon2idParams);

/** Everything the AAD binds. The verifier has no key, so its key fields are null and zero. */
export interface AadHeader {
  readonly purpose: Purpose;
  readonly kdf: Kdf;
  readonly credentialIdHash: Uint8Array;
  readonly chainId: bigint;
  readonly contract: Address;
  readonly account: Address;
  readonly algorithm: KeyAlgorithm | null;
  readonly keyVersion: number;
  readonly publicKeyHash: Hex;
}

const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const ZERO_HASH: Hex = `0x${"00".repeat(32)}`;

function hexBytes(hex: string, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = Number.parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16);
  return out;
}

/** The fixed-width AAD: magic, format, purpose, KDF and its parameters, salt, chain, contract, account, key. */
export function encodeAad(header: AadHeader): Uint8Array {
  const aad = new Uint8Array(AAD_BYTES);
  const view = new DataView(aad.buffer);
  aad.set(new TextEncoder().encode(MAGIC), 0);
  aad[8] = FORMAT_VERSION;
  aad[9] = PURPOSE_BYTE[header.purpose];
  const { kdf } = header;
  aad[10] = kdf.type === "prf" ? 1 : 2;
  if (kdf.type === "argon2id") {
    view.setUint32(11, kdf.m);
    aad[15] = kdf.t;
    aad[16] = kdf.p;
  }
  aad.set(kdf.salt, 17);
  view.setBigUint64(33, header.chainId);
  aad.set(hexBytes(header.contract, 20), 41);
  aad.set(hexBytes(header.account, 20), 61);
  aad[81] = header.algorithm ? ALGORITHM_BYTE[header.algorithm] : 0;
  aad[82] = header.algorithm ? USE_SECRET : 0;
  aad[83] = (header.keyVersion >>> 16) & 0xff;
  aad[84] = (header.keyVersion >>> 8) & 0xff;
  aad[85] = header.keyVersion & 0xff;
  aad.set(hexBytes(header.publicKeyHash, 32), 86);
  aad.set(header.credentialIdHash, 118);
  return aad;
}

/** The verifier's AAD: same layout, no key. */
export function verifierAad(kdf: Kdf, credentialIdHash: Uint8Array): Uint8Array {
  return encodeAad({
    purpose: "verifier",
    kdf,
    credentialIdHash,
    chainId: 0n,
    contract: ZERO_ADDRESS,
    account: ZERO_ADDRESS,
    algorithm: null,
    keyVersion: 0,
    publicKeyHash: ZERO_HASH,
  });
}

// ---------- base64url ----------

const BASE64URL = /^[A-Za-z0-9_-]*$/;

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Strict: base64url alphabet only, canonical (re-encodes to the same text), and the expected length. */
export function fromBase64Url(text: unknown, length?: number): Uint8Array {
  if (typeof text !== "string" || !BASE64URL.test(text)) throw new VaultError("TAMPERED");
  let binary: string;
  try {
    binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    throw new VaultError("TAMPERED");
  }
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  if (toBase64Url(bytes) !== text || (length !== undefined && bytes.length !== length)) throw new VaultError("TAMPERED");
  return bytes;
}

// ---------- strict parsing ----------

type Json = Record<string, unknown>;

export function isPlainObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/** Exactly these keys (optional ones may be missing), or TAMPERED. */
export function assertKeys(value: Json, required: readonly string[], optional: readonly string[] = []): void {
  const allowed = new Set([...required, ...optional]);
  if (required.some((k) => !(k in value)) || Object.keys(value).some((k) => !allowed.has(k))) throw new VaultError("TAMPERED");
}

/** The format field is checked first, so an old or future record is refused as such, before anything else. */
export function assertFormat(value: unknown): asserts value is Json {
  if (!isPlainObject(value) || value.format !== FORMAT_VERSION) throw new VaultError("UNSUPPORTED_FORMAT");
}

export function parseAddress(value: unknown): Address {
  if (typeof value !== "string" || !isAddress(value)) throw new VaultError("TAMPERED");
  return getAddress(value);
}

export function parseChainId(value: unknown): bigint {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,19}$/.test(value)) throw new VaultError("TAMPERED");
  const chainId = BigInt(value);
  if (chainId >= 2n ** 64n) throw new VaultError("TAMPERED");
  return chainId;
}

export function parseKeyVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_KEY_VERSION) throw new VaultError("TAMPERED");
  return value;
}

export function parseAlgorithm(value: unknown): KeyAlgorithm {
  if (value !== "x-wing" && value !== "ml-dsa-65") throw new VaultError("TAMPERED");
  return value;
}

/** Argon2id or PRF; Argon2id parameters must lie between the floor and the ceiling. */
export function parseKdf(value: unknown): Kdf {
  if (!isPlainObject(value)) throw new VaultError("TAMPERED");
  if (value.type === "prf") {
    assertKeys(value, ["type", "salt"]);
    return { type: "prf", salt: fromBase64Url(value.salt, SALT_BYTES) };
  }
  if (value.type !== "argon2id") throw new VaultError("TAMPERED");
  assertKeys(value, ["type", "m", "t", "p", "salt"]);
  const params = { m: value.m as number, t: value.t as number, p: value.p as number };
  try {
    assertArgon2idParams(params);
  } catch {
    throw new VaultError("KDF_OUT_OF_BOUNDS");
  }
  return { type: "argon2id", ...params, salt: fromBase64Url(value.salt, SALT_BYTES) };
}

export function kdfToJson(kdf: Kdf): Json {
  return kdf.type === "prf"
    ? { type: "prf", salt: toBase64Url(kdf.salt) }
    : { type: "argon2id", m: kdf.m, t: kdf.t, p: kdf.p, salt: toBase64Url(kdf.salt) };
}

/** The key fields shared by vault records and backup entries. */
export interface SealedKeyFields {
  readonly algorithm: KeyAlgorithm;
  readonly keyVersion: number;
  readonly publicKey: string;
  readonly publicKeyHash: Hex;
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
}

export const KEY_FIELDS = ["algorithm", "use", "keyVersion", "publicKey", "publicKeyHash", "iv", "ciphertext"] as const;

export function parseKeyFields(value: Json): SealedKeyFields {
  const algorithm = parseAlgorithm(value.algorithm);
  if (value.use !== "secret") throw new VaultError("TAMPERED");
  const { publicKey, publicKeyHash } = value;
  if (typeof publicKey !== "string" || publicKey.length === 0 || publicKey.length > MAX_PUBLIC_KEY_CHARS) throw new VaultError("TAMPERED");
  if (typeof publicKeyHash !== "string" || publicKeyHash !== registryKeyHash(publicKey)) throw new VaultError("TAMPERED");
  return {
    algorithm,
    keyVersion: parseKeyVersion(value.keyVersion),
    publicKey,
    publicKeyHash: publicKeyHash as Hex,
    iv: fromBase64Url(value.iv, IV_BYTES),
    ciphertext: fromBase64Url(value.ciphertext, SECRET_KEY_BYTES[algorithm] + GCM_TAG_BYTES),
  };
}

export function keyFieldsToJson(fields: SealedKeyFields): Json {
  return {
    algorithm: fields.algorithm,
    use: "secret",
    keyVersion: fields.keyVersion,
    publicKey: fields.publicKey,
    publicKeyHash: fields.publicKeyHash,
    iv: toBase64Url(fields.iv),
    ciphertext: toBase64Url(fields.ciphertext),
  };
}
