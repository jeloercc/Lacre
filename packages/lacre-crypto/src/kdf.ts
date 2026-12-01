import { argon2idAsync } from '@noble/hashes/argon2.js';
import { LacreCryptoError } from './errors.ts';

/** Argon2id parameters: `m` in KiB, `t` iterations, `p` lanes. */
export interface Argon2idParams {
  readonly m: number;
  readonly t: number;
  readonly p: number;
}

/** The approved minimum (docs/plans/step-6-web.md, decision 2). Final values are measured in task 6. */
export const ARGON2ID_FLOOR: Argon2idParams = Object.freeze({ m: 19_456, t: 2, p: 1 });
/** Upper bound for parameters read from a record or backup file, so a crafted one can't hang the tab. */
export const ARGON2ID_CEILING: Argon2idParams = Object.freeze({ m: 262_144, t: 10, p: 1 });
export const PASSWORD_MIN_CODE_POINTS = 15;
export const PASSWORD_MAX_CODE_POINTS = 256;
export const KDF_SALT_BYTES = 16;
export const KDF_OUTPUT_BYTES = 32;

// A lone UTF-16 surrogate: it can't be encoded as UTF-8 and would silently become U+FFFD.
const LONE_SURROGATE = /\p{Cs}/u;

const inRange = (value: number, min: number, max: number): boolean => Number.isInteger(value) && value >= min && value <= max;

/** Throws KDF_OUT_OF_BOUNDS unless `params` lie between the floor and the ceiling. */
export function assertArgon2idParams(params: Argon2idParams): void {
  const ok =
    inRange(params.m, ARGON2ID_FLOOR.m, ARGON2ID_CEILING.m) &&
    inRange(params.t, ARGON2ID_FLOOR.t, ARGON2ID_CEILING.t) &&
    inRange(params.p, ARGON2ID_FLOOR.p, ARGON2ID_CEILING.p);
  if (!ok) throw new LacreCryptoError('KDF_OUT_OF_BOUNDS', 'Argon2id parameters are outside the allowed range');
}

/**
 * NFKC, so the same password typed on any device gives the same bytes; then 15 to 256 code points,
 * counted after normalization; then UTF-8. The caller zeroes the returned bytes when done.
 */
export function normalizePassword(password: string): Uint8Array {
  if (typeof password !== 'string' || LONE_SURROGATE.test(password)) {
    throw new LacreCryptoError('INVALID_PASSWORD', 'the password is not valid text');
  }
  const normalized = password.normalize('NFKC');
  const codePoints = [...normalized].length;
  if (codePoints < PASSWORD_MIN_CODE_POINTS) {
    throw new LacreCryptoError('PASSWORD_TOO_SHORT', `the password needs at least ${PASSWORD_MIN_CODE_POINTS} characters`);
  }
  if (codePoints > PASSWORD_MAX_CODE_POINTS) {
    throw new LacreCryptoError('PASSWORD_TOO_LONG', `the password can have at most ${PASSWORD_MAX_CODE_POINTS} characters`);
  }
  return new TextEncoder().encode(normalized);
}

/**
 * Argon2id(normalized password, salt) → 32 bytes, the input for HKDF. Parameters and salt are checked
 * before any work. The password bytes are zeroed here; the caller zeroes the result after use.
 */
export async function derivePasswordSecret(password: string, salt: Uint8Array, params: Argon2idParams): Promise<Uint8Array> {
  assertArgon2idParams(params);
  if (!(salt instanceof Uint8Array) || salt.length !== KDF_SALT_BYTES) {
    throw new LacreCryptoError('INVALID_SALT', `the salt must be ${KDF_SALT_BYTES} bytes`);
  }
  const bytes = normalizePassword(password);
  try {
    return await argon2idAsync(bytes, salt, {
      m: params.m,
      t: params.t,
      p: params.p,
      dkLen: KDF_OUTPUT_BYTES,
      maxmem: ARGON2ID_CEILING.m * 1024 + 1024 * 1024,
    });
  } finally {
    bytes.fill(0);
  }
}
