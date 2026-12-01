// AES-256-GCM under a key derived with HKDF-SHA-256 (design, sections 3 and 4). The derived key is a
// non-extractable WebCrypto key: its bytes are never visible to JavaScript.
import { VaultError } from "./errors.ts";
import { IV_BYTES } from "./format.ts";

export const HKDF_INFO = {
  prf: "lacre/vault/v1/aes-256-gcm/prf",
  password: "lacre/vault/v1/aes-256-gcm/password",
  backup: "lacre/backup/v1/aes-256-gcm",
} as const;

// WebCrypto takes BufferSource; a Uint8Array view over an ArrayBuffer is one.
const source = (bytes: Uint8Array): BufferSource => bytes as Uint8Array<ArrayBuffer>;

/** HKDF-SHA-256(ikm, salt, info) → non-extractable AES-256-GCM key. `ikm` is zeroed, even on error. */
export async function deriveAesKey(ikm: Uint8Array, salt: Uint8Array, info: string): Promise<CryptoKey> {
  try {
    const base = await crypto.subtle.importKey("raw", source(ikm), "HKDF", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: source(salt), info: source(new TextEncoder().encode(info)) },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    ikm.fill(0);
  }
}

/** Encrypts under a fresh random 12-byte IV, never reused. */
export async function seal(key: CryptoKey, aad: Uint8Array, plaintext: Uint8Array): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: source(iv), additionalData: source(aad) }, key, source(plaintext));
  return { iv, ciphertext: new Uint8Array(ciphertext) };
}

/** Decrypts, or WRONG_SECRET: a wrong key and changed data look the same to AES-GCM, and the app doesn't guess. */
export async function unseal(key: CryptoKey, aad: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array): Promise<Uint8Array> {
  try {
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: source(iv), additionalData: source(aad) }, key, source(ciphertext));
    return new Uint8Array(plaintext);
  } catch {
    throw new VaultError("WRONG_SECRET");
  }
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", source(bytes)));
}

/** Compares without an early exit. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
