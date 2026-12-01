import { test } from 'node:test';
import assert from 'node:assert/strict';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import {
  ARGON2ID_CEILING,
  ARGON2ID_FLOOR,
  assertArgon2idParams,
  derivePasswordSecret,
  LacreCryptoError,
  normalizePassword,
  PASSWORD_MAX_CODE_POINTS,
  PASSWORD_MIN_CODE_POINTS,
} from '../src/index.ts';

const isCode = (code: string) => (error: unknown) => error instanceof LacreCryptoError && error.code === code;
const SALT = new Uint8Array(16).fill(7);
const GOOD = 'correct horse battery staple';

test('the floor is the approved minimum and the ceiling bounds the work', () => {
  assert.deepEqual(ARGON2ID_FLOOR, { m: 19_456, t: 2, p: 1 });
  assert.deepEqual(ARGON2ID_CEILING, { m: 262_144, t: 10, p: 1 });
  assert.equal(PASSWORD_MIN_CODE_POINTS, 15);
  assert.equal(PASSWORD_MAX_CODE_POINTS, 256);
});

test('passwords are NFKC-normalized, then UTF-8 encoded', () => {
  const composed = 'contraseña muy larga';
  const decomposed = 'contraseña muy larga';
  assert.notEqual(composed, decomposed);
  assert.deepEqual(normalizePassword(decomposed), normalizePassword(composed));
  // NFKC also folds compatibility forms: full-width letters become ASCII.
  assert.deepEqual(normalizePassword('ｆｕｌｌｗｉｄｔｈ ｐａｓｓｗｏｒｄ'), new TextEncoder().encode('fullwidth password'));
});

test('length is counted in code points after normalization: 15 to 256', () => {
  assert.throws(() => normalizePassword('🦊'.repeat(14)), isCode('PASSWORD_TOO_SHORT'));
  assert.equal(normalizePassword('🦊'.repeat(15)).length, 60, '15 emoji are 15 code points (60 UTF-8 bytes)');
  assert.throws(() => normalizePassword('a'.repeat(14)), isCode('PASSWORD_TOO_SHORT'));
  assert.equal(normalizePassword('a'.repeat(256)).length, 256);
  assert.throws(() => normalizePassword('a'.repeat(257)), isCode('PASSWORD_TOO_LONG'));
});

test('a password that is not a well-formed string is refused', () => {
  assert.throws(() => normalizePassword(`${'a'.repeat(20)}\ud800`), isCode('INVALID_PASSWORD'));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  assert.throws(() => normalizePassword(42 as any), isCode('INVALID_PASSWORD'));
});

test('KDF parameters below the floor or above the ceiling are refused', () => {
  assertArgon2idParams(ARGON2ID_FLOOR);
  assertArgon2idParams(ARGON2ID_CEILING);
  for (const bad of [
    { m: 19_455, t: 2, p: 1 },
    { m: 19_456, t: 1, p: 1 },
    { m: 19_456, t: 2, p: 2 },
    { m: 262_145, t: 2, p: 1 },
    { m: 19_456, t: 11, p: 1 },
    { m: 19_456.5, t: 2, p: 1 },
    { m: 19_456, t: 2, p: 0 },
    { m: Number.NaN, t: 2, p: 1 },
  ]) {
    assert.throws(() => assertArgon2idParams(bad), isCode('KDF_OUT_OF_BOUNDS'), JSON.stringify(bad));
  }
});

test('derivePasswordSecret is Argon2id over the normalized password, 32 bytes', async () => {
  const secret = await derivePasswordSecret(GOOD, SALT, ARGON2ID_FLOOR);
  const expected = await argon2idAsync(new TextEncoder().encode(GOOD), SALT, { ...ARGON2ID_FLOOR, dkLen: 32 });
  assert.equal(secret.length, 32);
  assert.deepEqual(secret, expected);
  assert.notDeepEqual(await derivePasswordSecret(`${GOOD}!`, SALT, ARGON2ID_FLOOR), secret);
});

test('derivePasswordSecret refuses bad parameters and salts before running Argon2id', async () => {
  await assert.rejects(derivePasswordSecret(GOOD, SALT, { m: 1024, t: 1, p: 1 }), isCode('KDF_OUT_OF_BOUNDS'));
  await assert.rejects(derivePasswordSecret(GOOD, new Uint8Array(15), ARGON2ID_FLOOR), isCode('INVALID_SALT'));
  await assert.rejects(derivePasswordSecret('short', SALT, ARGON2ID_FLOOR), isCode('PASSWORD_TOO_SHORT'));
});
